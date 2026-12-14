use super::{new_id, ActorContext, Store};
use crate::models::*;
use crate::time_util::*;
use rusqlite::{params, OptionalExtension, Row};
use std::path::Path;

impl Store {
    // ========================================================================
    // VetroBox 2.0: Sub-Workbench Modules, Unified Pulse Tiles, Signals & Outbox
    // ========================================================================

    fn row_to_module(row: &Row<'_>) -> rusqlite::Result<ModuleRecord> {
        let source_s: String = row.get("source")?;
        let manifest_s: String = row.get("manifest_json")?;
        let enabled_i: i64 = row.get("enabled")?;
        let notify_s: String = row.get("notify_level")?;
        let perms_s: String = row.get("granted_perms_json")?;

        let manifest: ModuleManifest = serde_json::from_str(&manifest_s).unwrap_or_else(|_| {
            ModuleManifest {
                schema_version: 1,
                id: row.get("id").unwrap_or_default(),
                name: row.get("id").unwrap_or_default(),
                short_label: None,
                version: "0.1.0".to_string(),
                description: String::new(),
                category: None,
                icon: None,
                kind: ModuleKind::Headless,
                nav: None,
                pulse: None,
                surface: None,
                webhook: None,
                permissions: ModulePermissions::default(),
                ai_commands: Vec::new(),
            }
        });
        let granted_perms: ModulePermissions =
            serde_json::from_str(&perms_s).unwrap_or_else(|_| manifest.permissions.clone());

        Ok(ModuleRecord {
            id: row.get("id")?,
            source: ModuleSource::parse(&source_s).unwrap_or(ModuleSource::LocalLink),
            manifest_path: row.get("manifest_path")?,
            manifest,
            enabled: enabled_i != 0,
            nav_order: row.get("nav_order")?,
            notify_level: ModuleNotifyLevel::parse(&notify_s).unwrap_or(ModuleNotifyLevel::Pet),
            granted_perms,
            installed_at: row.get("installed_at")?,
            updated_at: row.get("updated_at")?,
        })
    }

    fn row_to_pulse(row: &Row<'_>) -> rusqlite::Result<PulseWidget> {
        let tone_s: Option<String> = row.get("delta_tone")?;
        let status_s: String = row.get("status")?;
        Ok(PulseWidget {
            module_id: row.get("module_id")?,
            label: row.get("label")?,
            value: row.get("value")?,
            delta: row.get("delta")?,
            delta_tone: tone_s.as_deref().and_then(|s| DeltaTone::parse(s).ok()),
            status: PulseStatus::parse(&status_s).unwrap_or(PulseStatus::Ok),
            footer_text: row.get("footer_text")?,
            pending_count: row.get("pending_count")?,
            target_route: row.get("target_route")?,
            ttl_sec: row.get("ttl_sec")?,
            updated_at: row.get("updated_at")?,
        })
    }

    fn row_to_signal(row: &Row<'_>) -> rusqlite::Result<SignalRecord> {
        let kind_s: String = row.get("kind")?;
        let sev_s: String = row.get("severity")?;
        let rh_s: String = row.get("route_hint")?;
        let st_s: String = row.get("status")?;
        let metric_s: Option<String> = row.get("metric_json")?;
        let actions_s: String = row.get("actions_json")?;
        let res_s: Option<String> = row.get("resolution_json").ok().flatten();
        Ok(SignalRecord {
            id: row.get("id")?,
            module_id: row.get("module_id")?,
            module_label: row.get("module_label")?,
            dedup_key: row.get("dedup_key")?,
            hit_count: row.get("hit_count")?,
            kind: SignalKind::parse(&kind_s).unwrap_or(SignalKind::Decision),
            severity: SignalSeverity::parse(&sev_s).unwrap_or(SignalSeverity::Info),
            route_hint: SignalRouteHint::parse(&rh_s).unwrap_or(SignalRouteHint::Queue),
            title: row.get("title")?,
            summary: row.get("summary")?,
            metric: metric_s.and_then(|s| serde_json::from_str(&s).ok()),
            actions: serde_json::from_str(&actions_s).unwrap_or_default(),
            linked_item_id: row.get("linked_item_id")?,
            status: SignalStatus::parse(&st_s).unwrap_or(SignalStatus::Unread),
            snoozed_until: row.get("snoozed_until")?,
            expires_at: row.get("expires_at")?,
            resolution: res_s.and_then(|s| serde_json::from_str(&s).ok()),
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
        })
    }

    pub fn link_module(
        &mut self,
        manifest_path: Option<&str>,
        source: ModuleSource,
        manifest: ModuleManifest,
    ) -> Result<ModuleRecord> {
        validate_module_manifest(&manifest, source)?;
        let now = now_ms();
        let existing = self.get_module(&manifest.id).ok();
        let enabled = existing.as_ref().map(|m| m.enabled).unwrap_or(true);
        let notify_level = existing.as_ref().map(|m| m.notify_level).unwrap_or_else(|| {
            if manifest.permissions.pet_bubble {
                ModuleNotifyLevel::Pet
            } else if manifest.permissions.signals {
                ModuleNotifyLevel::Queue
            } else {
                ModuleNotifyLevel::Bento
            }
        });
        let nav_order = manifest
            .nav
            .as_ref()
            .map(|n| n.order)
            .unwrap_or_else(|| existing.as_ref().map(|m| m.nav_order).unwrap_or(100));
        let installed_at = existing.as_ref().map(|m| m.installed_at).unwrap_or(now);
        let manifest_json = serde_json::to_string(&manifest)?;
        let perms_json = serde_json::to_string(&manifest.permissions)?;

        self.conn.execute(
            "INSERT INTO modules(id, source, manifest_path, manifest_json, enabled, nav_order, notify_level, granted_perms_json, installed_at, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
               source = excluded.source,
               manifest_path = excluded.manifest_path,
               manifest_json = excluded.manifest_json,
               enabled = excluded.enabled,
               nav_order = excluded.nav_order,
               notify_level = excluded.notify_level,
               granted_perms_json = excluded.granted_perms_json,
               updated_at = excluded.updated_at",
            params![
                manifest.id,
                source.as_str(),
                manifest_path,
                manifest_json,
                if enabled { 1 } else { 0 },
                nav_order,
                notify_level.as_str(),
                perms_json,
                installed_at,
                now
            ],
        )?;
        self.get_module(&manifest.id)
    }

    /// Link a module from a local `module.json` file/directory path or a loopback URL (`http://127.0.0.1:<port>`).
    pub fn link_module_from_path_or_url(&mut self, raw_input: &str) -> Result<ModuleRecord> {
        let trimmed = raw_input.trim();
        if trimmed.is_empty() {
            return Err(VetroError::Validation(
                "请输入 module.json 路径或本机回环地址".to_string(),
            ));
        }

        if trimmed.starts_with("http://127.0.0.1") || trimmed.starts_with("http://localhost") {
            let (_host, port, _path) = validate_loopback_url(trimmed)?;
            let id = format!("local-{port}");
            let label = format!("本地服务 {port}");
            let manifest = ModuleManifest {
                schema_version: 1,
                id: id.clone(),
                name: label.clone(),
                short_label: Some(port.to_string()),
                version: "0.1.0".to_string(),
                description: "本机回环子工作台".to_string(),
                category: Some("dev".to_string()),
                icon: Some("layers".to_string()),
                kind: ModuleKind::LocalApp,
                nav: Some(ModuleNavConfig {
                    enabled: true,
                    label: label.clone(),
                    order: 50,
                }),
                pulse: Some(ModulePulseConfig {
                    default_pinned: true,
                    label: Some(label),
                }),
                surface: Some(ModuleSurfaceConfig {
                    surface_type: "local_app".to_string(),
                    url: Some(trimmed.to_string()),
                    entry: None,
                    health_url: Some(trimmed.to_string()),
                    transparent: true,
                    start_hint: None,
                    mode: Some("auto".to_string()),
                    launch: None,
                }),
                webhook: None,
                permissions: ModulePermissions {
                    signals: true,
                    pulse: true,
                    items_write: true,
                    pet_bubble: true,
                    kv_store: false,
                    network: vec![trimmed.to_string()],
                },
                ai_commands: Vec::new(),
            };
            return self.link_module(Some(trimmed), ModuleSource::LocalLink, manifest);
        }

        let input_path = Path::new(trimmed);
        let manifest_file = if input_path.is_dir() {
            input_path.join("module.json")
        } else {
            input_path.to_path_buf()
        };
        if !manifest_file.is_file() {
            return Err(VetroError::NotFound(format!(
                "找不到模块清单文件：{}",
                manifest_file.display()
            )));
        }
        let raw = std::fs::read_to_string(&manifest_file)?;
        let manifest: ModuleManifest = serde_json::from_str(&raw).map_err(|e| {
            VetroError::Validation(format!("module.json 格式无效：{e}"))
        })?;
        let canon = std::fs::canonicalize(&manifest_file).unwrap_or(manifest_file);
        let path_str = canon.display().to_string();
        self.link_module(Some(&path_str), ModuleSource::LocalLink, manifest)
    }

    pub fn get_module(&self, id: &str) -> Result<ModuleRecord> {
        self.conn
            .query_row("SELECT * FROM modules WHERE id = ?1", params![id], Self::row_to_module)
            .optional()?
            .ok_or_else(|| VetroError::NotFound(format!("module '{id}'")))
    }

    pub fn list_modules(&self, include_disabled: bool) -> Result<Vec<ModuleRecord>> {
        let sql = if include_disabled {
            "SELECT * FROM modules ORDER BY nav_order ASC, id ASC"
        } else {
            "SELECT * FROM modules WHERE enabled = 1 ORDER BY nav_order ASC, id ASC"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt
            .query_map([], Self::row_to_module)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn set_module_enabled(
        &mut self,
        id: &str,
        enabled: bool,
        notify_level: Option<ModuleNotifyLevel>,
    ) -> Result<ModuleRecord> {
        let cur = self.get_module(id)?;
        let next_notify = notify_level.unwrap_or(cur.notify_level);
        let now = now_ms();
        self.conn.execute(
            "UPDATE modules SET enabled = ?1, notify_level = ?2, updated_at = ?3 WHERE id = ?4",
            params![if enabled { 1 } else { 0 }, next_notify.as_str(), now, id],
        )?;
        self.get_module(id)
    }

    pub fn remove_module(&mut self, id: &str) -> Result<()> {
        let _ = self.get_module(id)?;
        self.conn
            .execute("DELETE FROM modules WHERE id = ?1", params![id])?;
        Ok(())
    }

    fn refresh_widget_pending_count(&self, module_id: &str, now: i64) -> Result<()> {
        let pending: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM signals
             WHERE module_id = ?1
               AND status IN ('unread', 'acked')
               AND (expires_at IS NULL OR expires_at > ?2)
               AND (snoozed_until IS NULL OR snoozed_until <= ?2)",
            params![module_id, now],
            |r| r.get(0),
        )?;
        self.conn.execute(
            "UPDATE module_widgets SET pending_count = ?1 WHERE module_id = ?2",
            params![pending, module_id],
        )?;
        Ok(())
    }

    pub fn upsert_pulse_widget(
        &mut self,
        module_id: &str,
        input: UpsertPulseInput,
    ) -> Result<PulseWidget> {
        let mod_rec = self.get_module(module_id)?;
        if !mod_rec.enabled {
            return Err(VetroError::Validation(format!(
                "module '{module_id}' is disabled"
            )));
        }
        if !mod_rec.granted_perms.pulse {
            return Err(VetroError::Validation(format!(
                "module '{module_id}' does not have pulse permission"
            )));
        }
        let label = input.label.trim();
        let value = input.value.trim();
        if label.is_empty() || label.chars().count() > 64 {
            return Err(VetroError::Validation(
                "pulse label must be 1..=64 chars".to_string(),
            ));
        }
        if value.is_empty() || value.chars().count() > 64 {
            return Err(VetroError::Validation(
                "pulse value must be 1..=64 chars".to_string(),
            ));
        }
        let now = now_ms();
        let status = input.status.unwrap_or(PulseStatus::Ok);
        let pending_count = match input.pending_count {
            Some(c) => c.max(0),
            None => self.conn.query_row(
                "SELECT COUNT(*) FROM signals
                 WHERE module_id = ?1 AND status IN ('unread', 'acked')
                   AND (expires_at IS NULL OR expires_at > ?2)",
                params![module_id, now],
                |r| r.get(0),
            )?,
        };
        let ttl_sec = input.ttl_sec.map(|t| t.max(5));

        self.conn.execute(
            "INSERT INTO module_widgets(module_id, label, value, delta, delta_tone, status, footer_text, pending_count, target_route, ttl_sec, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(module_id) DO UPDATE SET
               label = excluded.label,
               value = excluded.value,
               delta = excluded.delta,
               delta_tone = excluded.delta_tone,
               status = excluded.status,
               footer_text = excluded.footer_text,
               pending_count = excluded.pending_count,
               target_route = excluded.target_route,
               ttl_sec = excluded.ttl_sec,
               updated_at = excluded.updated_at",
            params![
                module_id,
                label,
                value,
                input.delta.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                input.delta_tone.map(|t| t.as_str()),
                status.as_str(),
                input.footer_text.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                pending_count,
                input.target_route.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                ttl_sec,
                now
            ],
        )?;

        self.conn
            .query_row(
                "SELECT * FROM module_widgets WHERE module_id = ?1",
                params![module_id],
                Self::row_to_pulse,
            )
            .map_err(VetroError::from)
    }

    pub fn list_pulse_widgets(&self, now_ms_val: i64) -> Result<Vec<PulseWidget>> {
        let mut stmt = self.conn.prepare(
            "SELECT w.* FROM module_widgets w
             INNER JOIN modules m ON m.id = w.module_id
             WHERE m.enabled = 1
               AND (w.ttl_sec IS NULL OR (w.updated_at + w.ttl_sec * 1000) > ?1)
             ORDER BY
               CASE w.status WHEN 'critical' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END,
               m.nav_order ASC,
               w.updated_at DESC",
        )?;
        let rows = stmt
            .query_map(params![now_ms_val], Self::row_to_pulse)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn expire_stale_signals(&mut self, now_ms_val: i64) -> Result<usize> {
        let count = self.conn.execute(
            "UPDATE signals SET status = 'expired', updated_at = ?1
             WHERE status IN ('unread', 'acked')
               AND expires_at IS NOT NULL
               AND expires_at <= ?1",
            params![now_ms_val],
        )?;
        Ok(count)
    }

    pub fn push_signal(&mut self, input: PushSignalInput) -> Result<SignalRecord> {
        let mod_rec = self.get_module(&input.module_id)?;
        if !mod_rec.enabled {
            return Err(VetroError::Validation(format!(
                "module '{}' is disabled",
                input.module_id
            )));
        }
        if !mod_rec.granted_perms.signals {
            return Err(VetroError::Validation(format!(
                "module '{}' does not have signals permission",
                input.module_id
            )));
        }
        let title = input.title.trim();
        if title.is_empty() || title.chars().count() > 160 {
            return Err(VetroError::Validation(
                "signal title must be 1..=160 chars".to_string(),
            ));
        }

        let now = now_ms();
        let kind = input.kind.unwrap_or(SignalKind::Decision);
        let severity = input.severity.unwrap_or(SignalSeverity::Info);
        let requested_route = input.route_hint.unwrap_or(SignalRouteHint::Queue);

        // Enforce host notify_level and granted pet_bubble ceiling
        let effective_route = match mod_rec.notify_level {
            ModuleNotifyLevel::Bento => SignalRouteHint::BentoOnly,
            ModuleNotifyLevel::Queue => match requested_route {
                SignalRouteHint::Pet => SignalRouteHint::Queue,
                other => other,
            },
            ModuleNotifyLevel::Pet => {
                if requested_route == SignalRouteHint::Pet && !mod_rec.granted_perms.pet_bubble {
                    SignalRouteHint::Queue
                } else {
                    requested_route
                }
            }
        };

        let module_label = input
            .module_label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                mod_rec
                    .manifest
                    .nav
                    .as_ref()
                    .map(|n| n.label.trim().to_string())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| mod_rec.manifest.name.clone());

        let dedup_key = input
            .dedup_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(96).collect::<String>());
        let summary = input
            .summary
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(400).collect::<String>());
        let metric_json = input
            .metric
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let actions_opt_json = input
            .actions
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let actions_insert_json = actions_opt_json.as_deref().unwrap_or("[]");
        let expires_at = input
            .expires_at
            .or_else(|| input.ttl_sec.map(|s| now + s.max(10) * 1000));

        // Use BEGIN IMMEDIATE with transient SQLITE_BUSY retry + atomic ON CONFLICT so high-concurrency
        // multi-thread WAL writers pushing the exact same (module_id, dedup_key) never race or lose increments.
        let mut last_db_err = None;
        let mut final_signal_id: Option<String> = None;
        for attempt in 0..10u64 {
            let tx_res = self
                .conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate);
            let tx = match tx_res {
                Ok(t) => t,
                Err(e) => {
                    let is_busy = matches!(
                        e,
                        rusqlite::Error::SqliteFailure(ref f, _)
                            if f.code == rusqlite::ErrorCode::DatabaseBusy
                                || f.code == rusqlite::ErrorCode::DatabaseLocked
                    );
                    if is_busy && attempt < 9 {
                        last_db_err = Some(e);
                        std::thread::sleep(std::time::Duration::from_millis(12 * (attempt + 1)));
                        continue;
                    }
                    return Err(VetroError::Db(e));
                }
            };

            // Atomically expire stale rows BEFORE dedup check so expired signals are NEVER resurrected
            tx.execute(
                "UPDATE signals SET status = 'expired', updated_at = ?1
                 WHERE status IN ('unread', 'acked')
                   AND expires_at IS NOT NULL
                   AND expires_at <= ?1",
                params![now],
            )?;

            let sid = if let Some(ref dk) = dedup_key {
                let candidate_id = new_id();
                tx.execute(
                    "INSERT INTO signals(id, module_id, module_label, dedup_key, hit_count, kind, severity, route_hint, title, summary, metric_json, actions_json, linked_item_id, status, snoozed_until, expires_at, created_at, updated_at)
                     VALUES(?1, ?2, ?3, ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL, 'unread', NULL, ?12, ?13, ?13)
                     ON CONFLICT(module_id, dedup_key) WHERE dedup_key IS NOT NULL AND status IN ('unread', 'acked')
                     DO UPDATE SET
                        module_label = excluded.module_label,
                        hit_count = signals.hit_count + 1,
                        kind = excluded.kind,
                        severity = excluded.severity,
                        route_hint = excluded.route_hint,
                        title = excluded.title,
                        summary = COALESCE(excluded.summary, signals.summary),
                        metric_json = COALESCE(excluded.metric_json, signals.metric_json),
                        actions_json = COALESCE(?14, signals.actions_json),
                        status = 'unread',
                        snoozed_until = NULL,
                        expires_at = COALESCE(excluded.expires_at, signals.expires_at),
                        updated_at = excluded.updated_at",
                    params![
                        candidate_id,
                        input.module_id,
                        module_label,
                        dk,
                        kind.as_str(),
                        severity.as_str(),
                        effective_route.as_str(),
                        title,
                        summary,
                        metric_json,
                        actions_insert_json,
                        expires_at,
                        now,
                        actions_opt_json
                    ],
                )?;
                tx.query_row(
                    "SELECT id FROM signals
                     WHERE module_id = ?1 AND dedup_key = ?2 AND status IN ('unread', 'acked')
                     ORDER BY updated_at DESC LIMIT 1",
                    params![input.module_id, dk],
                    |r| r.get::<_, String>(0),
                )?
            } else {
                let id = new_id();
                tx.execute(
                    "INSERT INTO signals(id, module_id, module_label, dedup_key, hit_count, kind, severity, route_hint, title, summary, metric_json, actions_json, linked_item_id, status, snoozed_until, expires_at, created_at, updated_at)
                     VALUES(?1, ?2, ?3, NULL, 1, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, 'unread', NULL, ?11, ?12, ?12)",
                    params![
                        id,
                        input.module_id,
                        module_label,
                        kind.as_str(),
                        severity.as_str(),
                        effective_route.as_str(),
                        title,
                        summary,
                        metric_json,
                        actions_insert_json,
                        expires_at,
                        now
                    ],
                )?;
                id
            };

            let pending: i64 = tx.query_row(
                "SELECT COUNT(*) FROM signals
                 WHERE module_id = ?1
                   AND status IN ('unread', 'acked')
                   AND (expires_at IS NULL OR expires_at > ?2)
                   AND (snoozed_until IS NULL OR snoozed_until <= ?2)",
                params![input.module_id, now],
                |r| r.get(0),
            )?;
            tx.execute(
                "UPDATE module_widgets SET pending_count = ?1 WHERE module_id = ?2",
                params![pending, input.module_id],
            )?;
            tx.commit()?;
            final_signal_id = Some(sid);
            break;
        }

        let Some(signal_id) = final_signal_id else {
            return Err(VetroError::Db(last_db_err.unwrap_or(
                rusqlite::Error::ExecuteReturnedResults,
            )));
        };
        self.get_signal(&signal_id)
    }

    pub fn get_signal(&self, signal_id: &str) -> Result<SignalRecord> {
        self.conn
            .query_row(
                "SELECT * FROM signals WHERE id = ?1",
                params![signal_id],
                Self::row_to_signal,
            )
            .optional()?
            .ok_or_else(|| VetroError::NotFound(format!("signal '{signal_id}'")))
    }

    pub fn list_signals(
        &self,
        now_ms_val: i64,
        include_resolved: bool,
    ) -> Result<Vec<SignalRecord>> {
        let sql = if include_resolved {
            "SELECT s.* FROM signals s
             INNER JOIN modules m ON m.id = s.module_id
             WHERE m.enabled = 1
             ORDER BY
               CASE s.severity WHEN 'critical' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END,
               s.updated_at DESC"
        } else {
            "SELECT s.* FROM signals s
             INNER JOIN modules m ON m.id = s.module_id
             WHERE m.enabled = 1
               AND s.status IN ('unread', 'acked')
               AND (s.expires_at IS NULL OR s.expires_at > ?1)
               AND (s.snoozed_until IS NULL OR s.snoozed_until <= ?1)
             ORDER BY
               CASE s.severity WHEN 'critical' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END,
               s.updated_at DESC"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let rows = if include_resolved {
            stmt.query_map([], Self::row_to_signal)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        } else {
            stmt.query_map(params![now_ms_val], Self::row_to_signal)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        Ok(rows)
    }

    pub fn act_signal(
        &mut self,
        signal_id: &str,
        action_type: SignalActionType,
        action_id: Option<&str>,
        payload: Option<serde_json::Value>,
    ) -> Result<SignalActResult> {
        let sig = self.get_signal(signal_id)?;
        let matched = action_id.and_then(|aid| sig.actions.iter().find(|a| a.id == aid).cloned());
        let now = now_ms();

        let mut promoted_item: Option<Item> = None;
        let mut navigate_module_id: Option<String> = None;
        let mut navigate_route: Option<String> = None;
        let mut opened_url: Option<String> = None;
        let mut outbox_seq: Option<i64> = None;
        let message: Option<String>;

        let resolved_action_id = action_id
            .map(ToString::to_string)
            .or_else(|| matched.as_ref().map(|m| m.id.clone()));
        let resolved_label = matched.as_ref().map(|m| m.label.clone());

        match action_type {
            SignalActionType::Dismiss => {
                let res = SignalResolution {
                    decision: SignalActionType::Dismiss,
                    approved: false,
                    action_id: resolved_action_id.clone(),
                    label: resolved_label.clone(),
                    linked_item_id: None,
                    snoozed_until: None,
                    outbox_seq: None,
                    resolved_at: now,
                };
                let res_s = serde_json::to_string(&res)?;
                self.conn.execute(
                    "UPDATE signals SET status = 'resolved', resolution_json = ?1, updated_at = ?2 WHERE id = ?3",
                    params![res_s, now, sig.id],
                )?;
                message = Some(format!("已处理「{}」", sig.title));
            }
            SignalActionType::Ack => {
                let res = SignalResolution {
                    decision: SignalActionType::Ack,
                    approved: true,
                    action_id: resolved_action_id.clone(),
                    label: resolved_label.clone(),
                    linked_item_id: None,
                    snoozed_until: None,
                    outbox_seq: None,
                    resolved_at: now,
                };
                let res_s = serde_json::to_string(&res)?;
                self.conn.execute(
                    "UPDATE signals SET status = 'acked', resolution_json = ?1, updated_at = ?2 WHERE id = ?3",
                    params![res_s, now, sig.id],
                )?;
                message = Some(format!("已确认「{}」", sig.title));
            }
            SignalActionType::Snooze => {
                let mins = payload
                    .as_ref()
                    .and_then(|p| p.get("minutes"))
                    .and_then(|v| v.as_i64())
                    .or_else(|| matched.as_ref().and_then(|m| m.minutes))
                    .unwrap_or(30)
                    .clamp(1, 1440);
                let until = now + mins * 60_000;
                let res = SignalResolution {
                    decision: SignalActionType::Snooze,
                    approved: false,
                    action_id: resolved_action_id.clone(),
                    label: resolved_label.clone(),
                    linked_item_id: None,
                    snoozed_until: Some(until),
                    outbox_seq: None,
                    resolved_at: now,
                };
                let res_s = serde_json::to_string(&res)?;
                self.conn.execute(
                    "UPDATE signals SET status = 'acked', snoozed_until = ?1, resolution_json = ?2, updated_at = ?3 WHERE id = ?4",
                    params![until, res_s, now, sig.id],
                )?;
                message = Some(format!("已延后 {mins} 分钟提醒"));
            }
            SignalActionType::PromoteToItem => {
                // Strictly idempotent: repeated promote_to_item calls MUST NEVER duplicate Items
                if let Some(ref existing_item_id) = sig.linked_item_id {
                    if let Ok(existing_item) = self.get_item(existing_item_id) {
                        return Ok(SignalActResult {
                            signal: sig,
                            promoted_item: Some(existing_item),
                            navigate_module_id: None,
                            navigate_route: None,
                            opened_url: None,
                            outbox_seq: None,
                            message: Some("该信号已加入今天任务".to_string()),
                        });
                    }
                }
                let actor = ActorContext {
                    actor: format!("mod:{}", sig.module_id),
                    session_id: None,
                };
                let prio = match sig.severity {
                    SignalSeverity::Critical => Priority::Critical,
                    SignalSeverity::Warn => Priority::High,
                    SignalSeverity::Info => Priority::Normal,
                };
                let mut links = Vec::new();
                for a in &sig.actions {
                    if a.action_type == SignalActionType::OpenUrl {
                        if let Some(u) = a.target.as_deref().filter(|s| s.starts_with("http")) {
                            links.push(AnchorLink {
                                label: a.label.clone(),
                                url: u.to_string(),
                            });
                        }
                    }
                }
                let pb = ActionPlaybook {
                    summary_md: sig.summary.clone().unwrap_or_default(),
                    links,
                    ..Default::default()
                };
                let created = self.create_item(
                    CreateItemInput {
                        title: sig.title.clone(),
                        time_kind: Some(TimeKind::Todo),
                        priority: Some(prio),
                        color_tag: Some(if sig.severity == SignalSeverity::Critical {
                            "vermilion".to_string()
                        } else {
                            "amber".to_string()
                        }),
                        tags: Some(vec![sig.module_id.clone()]),
                        start_at: Some(now),
                        due_at: Some(now + 4 * 3_600_000),
                        reminder_tier: Some(ReminderTier::Bubble),
                        source: Some(SourceAnchor {
                            agent: format!("mod:{}", sig.module_id),
                            session_id: None,
                            workspace: None,
                            project: sig.module_label.clone(),
                        }),
                        playbook: if pb.is_empty() { None } else { Some(pb) },
                        ..Default::default()
                    },
                    &actor,
                )?;
                let res = SignalResolution {
                    decision: SignalActionType::PromoteToItem,
                    approved: true,
                    action_id: resolved_action_id.clone(),
                    label: resolved_label.clone(),
                    linked_item_id: Some(created.id.clone()),
                    snoozed_until: None,
                    outbox_seq: None,
                    resolved_at: now,
                };
                let res_s = serde_json::to_string(&res)?;
                self.conn.execute(
                    "UPDATE signals SET status = 'resolved', linked_item_id = ?1, resolution_json = ?2, updated_at = ?3 WHERE id = ?4",
                    params![created.id, res_s, now, sig.id],
                )?;
                message = Some(format!("已加入今天任务「{}」", sig.title));
                promoted_item = Some(created);
            }
            SignalActionType::Enqueue | SignalActionType::Webhook => {
                let eff_action_id = action_id
                    .or_else(|| matched.as_ref().map(|m| m.id.as_str()))
                    .unwrap_or("action");
                let merged_payload = payload.or_else(|| matched.as_ref().and_then(|m| m.payload.clone()));
                let payload_s = merged_payload.as_ref().map(serde_json::to_string).transpose()?;
                self.conn.execute(
                    "INSERT INTO module_actions_outbox(module_id, signal_id, action_id, payload_json, created_at, consumed_at)
                     VALUES(?1, ?2, ?3, ?4, ?5, NULL)",
                    params![sig.module_id, sig.id, eff_action_id, payload_s, now],
                )?;
                let seq = self.conn.last_insert_rowid();
                outbox_seq = Some(seq);
                let next_status = if action_type == SignalActionType::Enqueue {
                    "resolved"
                } else {
                    "acked"
                };
                let res = SignalResolution {
                    decision: action_type,
                    approved: true,
                    action_id: Some(eff_action_id.to_string()),
                    label: resolved_label.clone(),
                    linked_item_id: None,
                    snoozed_until: None,
                    outbox_seq: Some(seq),
                    resolved_at: now,
                };
                let res_s = serde_json::to_string(&res)?;
                self.conn.execute(
                    "UPDATE signals SET status = ?1, resolution_json = ?2, updated_at = ?3 WHERE id = ?4",
                    params![next_status, res_s, now, sig.id],
                )?;
                let label = sig.module_label.as_deref().unwrap_or(&sig.module_id);
                message = Some(format!("已写入「{label}」待执行动作队列"));
            }
            SignalActionType::OpenUrl => {
                let target = payload
                    .as_ref()
                    .and_then(|p| p.get("target"))
                    .and_then(|v| v.as_str())
                    .or_else(|| matched.as_ref().and_then(|m| m.target.as_deref()))
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(url) = target {
                    if url.chars().any(|c| c.is_control() || c.is_whitespace())
                        || !(url.starts_with("https://") || url.starts_with("http://"))
                    {
                        return Err(VetroError::Validation(
                            "open_url target must be a clean http:// or https:// URL".to_string(),
                        ));
                    }
                    opened_url = Some(url.to_string());
                }
                let res = SignalResolution {
                    decision: SignalActionType::OpenUrl,
                    approved: true,
                    action_id: resolved_action_id.clone(),
                    label: resolved_label.clone(),
                    linked_item_id: None,
                    snoozed_until: None,
                    outbox_seq: None,
                    resolved_at: now,
                };
                let res_s = serde_json::to_string(&res)?;
                self.conn.execute(
                    "UPDATE signals SET status = 'acked', resolution_json = ?1, updated_at = ?2 WHERE id = ?3",
                    params![res_s, now, sig.id],
                )?;
                message = None;
            }
            SignalActionType::NavigateModule => {
                let route = payload
                    .as_ref()
                    .and_then(|p| p.get("target"))
                    .and_then(|v| v.as_str())
                    .or_else(|| matched.as_ref().and_then(|m| m.target.as_deref()))
                    .unwrap_or("")
                    .to_string();
                navigate_module_id = Some(sig.module_id.clone());
                navigate_route = Some(route);
                let res = SignalResolution {
                    decision: SignalActionType::NavigateModule,
                    approved: true,
                    action_id: resolved_action_id.clone(),
                    label: resolved_label.clone(),
                    linked_item_id: None,
                    snoozed_until: None,
                    outbox_seq: None,
                    resolved_at: now,
                };
                let res_s = serde_json::to_string(&res)?;
                self.conn.execute(
                    "UPDATE signals SET status = 'acked', resolution_json = ?1, updated_at = ?2 WHERE id = ?3",
                    params![res_s, now, sig.id],
                )?;
                message = None;
            }
        }

        let _ = self.refresh_widget_pending_count(&sig.module_id, now);
        let updated = self.get_signal(&sig.id)?;
        Ok(SignalActResult {
            signal: updated,
            promoted_item,
            navigate_module_id,
            navigate_route,
            opened_url,
            outbox_seq,
            message,
        })
    }

    /// Resolve a signal by exact ID or unambiguous prefix (min 4 chars).
    pub fn resolve_signal_id(&self, id_or_prefix: &str) -> Result<String> {
        let trimmed = id_or_prefix.trim();
        if trimmed.is_empty() {
            return Err(VetroError::Validation("signal id cannot be empty".to_string()));
        }
        if self.get_signal(trimmed).is_ok() {
            return Ok(trimmed.to_string());
        }
        if trimmed.len() < 4 {
            return Err(VetroError::NotFound(format!("signal '{trimmed}'")));
        }
        let escaped = trimmed
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("{escaped}%");
        let mut stmt = self
            .conn
            .prepare("SELECT id FROM signals WHERE id LIKE ?1 ESCAPE '\\' LIMIT 2")?;
        let matches: Vec<String> = stmt
            .query_map(params![pattern], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        match matches.len() {
            0 => Err(VetroError::NotFound(format!("signal '{trimmed}'"))),
            1 => Ok(matches.into_iter().next().unwrap()),
            _ => Err(VetroError::Validation(format!(
                "ambiguous signal prefix '{trimmed}'"
            ))),
        }
    }

    pub fn enqueue_module_action(
        &mut self,
        module_id: &str,
        signal_id: Option<&str>,
        action_id: &str,
        payload: Option<serde_json::Value>,
    ) -> Result<i64> {
        let _ = self.get_module(module_id)?;
        let now = now_ms();
        let payload_s = payload.as_ref().map(serde_json::to_string).transpose()?;
        self.conn.execute(
            "INSERT INTO module_actions_outbox(module_id, signal_id, action_id, payload_json, created_at, consumed_at)
             VALUES(?1, ?2, ?3, ?4, ?5, NULL)",
            params![module_id, signal_id, action_id, payload_s, now],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn poll_module_events(
        &self,
        module_id: &str,
        since_seq: i64,
        limit: usize,
    ) -> Result<Vec<ModuleActionEvent>> {
        let cap = limit.clamp(1, 200) as i64;
        let mut stmt = self.conn.prepare(
            "SELECT seq, module_id, signal_id, action_id, payload_json, created_at, consumed_at
             FROM module_actions_outbox
             WHERE module_id = ?1 AND seq > ?2 AND consumed_at IS NULL
             ORDER BY seq ASC
             LIMIT ?3",
        )?;
        let rows = stmt
            .query_map(params![module_id, since_seq, cap], |r| {
                let payload_s: Option<String> = r.get(4)?;
                Ok(ModuleActionEvent {
                    seq: r.get(0)?,
                    module_id: r.get(1)?,
                    signal_id: r.get(2)?,
                    action_id: r.get(3)?,
                    payload: payload_s.and_then(|s| serde_json::from_str(&s).ok()),
                    created_at: r.get(5)?,
                    consumed_at: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn ack_module_event(&mut self, module_id: &str, seq: i64) -> Result<bool> {
        let now = now_ms();
        let n = self.conn.execute(
            "UPDATE module_actions_outbox SET consumed_at = ?1
             WHERE module_id = ?2 AND seq = ?3 AND consumed_at IS NULL",
            params![now, module_id, seq],
        )?;
        Ok(n > 0)
    }

    /// Creates/refreshes a clean MIT demo module + Pulse widget + live signal for 1-click onboarding verification.
    pub fn send_test_signal(&mut self) -> Result<SendTestSignalResult> {
        let manifest = ModuleManifest {
            schema_version: 1,
            id: "demo-feed".to_string(),
            name: "示例连接".to_string(),
            short_label: Some("示例".to_string()),
            version: "0.1.0".to_string(),
            description: "用于验证首页卡片、任务队列与桌宠气泡实时联动的示例模块".to_string(),
            category: Some("dev".to_string()),
            icon: Some("radio".to_string()),
            kind: ModuleKind::Headless,
            nav: Some(ModuleNavConfig {
                enabled: false,
                label: "示例连接".to_string(),
                order: 90,
            }),
            pulse: Some(ModulePulseConfig {
                default_pinned: true,
                label: Some("示例连接".to_string()),
            }),
            surface: None,
            webhook: None,
            permissions: ModulePermissions {
                signals: true,
                pulse: true,
                items_write: true,
                pet_bubble: true,
                kv_store: false,
                network: Vec::new(),
            },
            ai_commands: Vec::new(),
        };
        let module = self.link_module(None, ModuleSource::LocalLink, manifest)?;
        let widget = self.upsert_pulse_widget(
            &module.id,
            UpsertPulseInput {
                module_id: module.id.clone(),
                label: "示例连接".to_string(),
                value: "1 条待确认".to_string(),
                delta: Some("链路正常".to_string()),
                delta_tone: Some(DeltaTone::Ok),
                status: Some(PulseStatus::Warn),
                footer_text: Some("点击下方即可测试 1 键操作".to_string()),
                pending_count: Some(1),
                target_route: None,
                ttl_sec: None,
            },
        )?;
        let signal = self.push_signal(PushSignalInput {
            module_id: module.id.clone(),
            module_label: Some("示例连接".to_string()),
            dedup_key: Some("demo-feed-verify".to_string()),
            kind: Some(SignalKind::Decision),
            severity: Some(SignalSeverity::Warn),
            route_hint: Some(SignalRouteHint::Pet),
            title: "示例工作台发来 1 条测试提醒".to_string(),
            summary: Some("已打通首页状态卡片、今日清单与桌宠气泡，可直接点按钮测试动作回写。".to_string()),
            metric: Some(SignalMetric {
                value: "1 条".to_string(),
                delta: Some("刚刚".to_string()),
                tone: Some(DeltaTone::Warn),
            }),
            actions: Some(vec![
                SignalAction {
                    id: "promote".to_string(),
                    label: "加入今天".to_string(),
                    style: "primary".to_string(),
                    action_type: SignalActionType::PromoteToItem,
                    target: None,
                    minutes: None,
                    payload: None,
                },
                SignalAction {
                    id: "snooze".to_string(),
                    label: "延后 30 分钟".to_string(),
                    style: "subtle".to_string(),
                    action_type: SignalActionType::Snooze,
                    target: None,
                    minutes: Some(30),
                    payload: None,
                },
                SignalAction {
                    id: "dismiss".to_string(),
                    label: "知道了".to_string(),
                    style: "ghost".to_string(),
                    action_type: SignalActionType::Dismiss,
                    target: None,
                    minutes: None,
                    payload: None,
                },
            ]),
            expires_at: None,
            ttl_sec: Some(24 * 3600),
        })?;
        // Reload widget with exact synced pending_count
        let widget = self
            .list_pulse_widgets(now_ms())?
            .into_iter()
            .find(|w| w.module_id == module.id)
            .unwrap_or(widget);
        Ok(SendTestSignalResult {
            module,
            widget,
            signal,
        })
    }
}
