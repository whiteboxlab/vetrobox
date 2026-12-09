use crate::models::*;
use crate::schema::SCHEMA_SQL;
use crate::time_util::*;
use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone, Timelike, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub struct Store {
    conn: Connection,
    data_dir: PathBuf,
    device_id: String,
}

#[derive(Debug, Clone)]
pub struct ActorContext {
    pub actor: String,
    pub session_id: Option<String>,
}

impl Default for ActorContext {
    fn default() -> Self {
        Self {
            actor: "manual".to_string(),
            session_id: None,
        }
    }
}

pub fn default_data_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("VETROBOX_DATA_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Some(proj) = directories::ProjectDirs::from("dev", "whiteboxlab", "VetroBox") {
        return proj.data_local_dir().to_path_buf();
    }
    PathBuf::from(".vetrobox")
}

pub fn new_id() -> String {
    Uuid::now_v7().to_string()
}

impl Store {
    pub fn open_default() -> Result<Self> {
        Self::open_dir(default_data_dir())
    }

    pub fn open_dir(dir: impl AsRef<Path>) -> Result<Self> {
        let data_dir = dir.as_ref().to_path_buf();
        std::fs::create_dir_all(&data_dir)?;
        let db_path = data_dir.join("vetrobox.db");
        let conn = Connection::open(&db_path)?;
        Self::init_conn(conn, data_dir)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        Self::init_conn(conn, PathBuf::from(":memory:"))
    }

    fn init_conn(mut conn: Connection, data_dir: PathBuf) -> Result<Self> {
        conn.execute_batch(SCHEMA_SQL)?;
        // Lossless additive migration for existing v2.0 databases lacking signals.resolution_json
        let has_res_col: bool = conn
            .prepare("PRAGMA table_info(signals)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .filter_map(|r| r.ok())
            .any(|name| name == "resolution_json");
        if !has_res_col {
            let _ = conn.execute("ALTER TABLE signals ADD COLUMN resolution_json TEXT", []);
        }
        Self::migrate_v3_workspace_model(&mut conn)?;
        let device_id: String = match conn
            .query_row("SELECT value FROM meta WHERE key = 'device_id'", [], |r| r.get(0))
            .optional()?
        {
            Some(id) => id,
            None => {
                let id = new_id();
                conn.execute(
                    "INSERT INTO meta(key, value) VALUES('device_id', ?1)",
                    params![id],
                )?;
                id
            }
        };
        let has_settings: Option<String> = conn
            .query_row("SELECT value FROM meta WHERE key = 'settings'", [], |r| r.get(0))
            .optional()?;
        if has_settings.is_none() {
            let s = serde_json::to_string(&AppSettings::default())?;
            conn.execute(
                "INSERT INTO meta(key, value) VALUES('settings', ?1)",
                params![s],
            )?;
        }
        Ok(Self {
            conn,
            data_dir,
            device_id,
        })
    }

    /// Idempotent, transaction-safe SQLite table migration from legacy 4-state (`fixed/open_day/ongoing/inbox`)
    /// to clean 3-workspace model (`todo` + `untimed(short|long)` + `is_daily`) plus `ideas`.
    /// Uses SQLite's official 12-step table-rebuild pattern with `PRAGMA foreign_key_check`.
    fn migrate_v3_workspace_model(conn: &mut Connection) -> Result<()> {
        let has_effort: bool = conn
            .prepare("PRAGMA table_info(items)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .filter_map(|r| r.ok())
            .any(|name| name == "effort");
        let table_sql: String = conn
            .query_row(
                "SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'items'",
                [],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_default();
        let needs_rebuild = !has_effort || table_sql.contains("'fixed'") || table_sql.contains("'inbox'");

        if needs_rebuild {
            conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
            let tx_res: Result<()> = (|| {
                let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                tx.execute_batch(
                    r#"
                    CREATE TABLE items_v3 (
                        id TEXT PRIMARY KEY,
                        title TEXT NOT NULL,
                        time_kind TEXT NOT NULL CHECK (time_kind IN ('todo','untimed')),
                        effort TEXT NOT NULL DEFAULT 'short' CHECK (effort IN ('short','long')),
                        status TEXT NOT NULL CHECK (status IN ('pending','in_progress','completed','overdue','unsettled','missed','skipped','archived')),
                        priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
                        color_tag TEXT NOT NULL DEFAULT 'sapphire',
                        tags_json TEXT NOT NULL DEFAULT '[]',
                        start_at INTEGER,
                        end_at INTEGER,
                        due_at INTEGER,
                        planned_min INTEGER,
                        actual_start_at INTEGER,
                        actual_end_at INTEGER,
                        completed_at INTEGER,
                        completion_note TEXT,
                        skip_reason TEXT,
                        is_daily INTEGER NOT NULL DEFAULT 0,
                        recurrence_json TEXT,
                        reminder_tier TEXT NOT NULL DEFAULT 'bubble' CHECK (reminder_tier IN ('none','bubble','portrait_card')),
                        remind_before_min INTEGER NOT NULL DEFAULT 15,
                        source_agent TEXT NOT NULL DEFAULT 'manual',
                        source_session TEXT,
                        source_workspace TEXT,
                        source_project TEXT,
                        has_detail INTEGER NOT NULL DEFAULT 0,
                        playbook_json TEXT,
                        version INTEGER NOT NULL DEFAULT 1,
                        device_id TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL,
                        deleted_at INTEGER
                    );

                    INSERT INTO items_v3 (
                        id, title, time_kind, effort, status, priority, color_tag, tags_json,
                        start_at, end_at, due_at, planned_min, actual_start_at, actual_end_at,
                        completed_at, completion_note, skip_reason, is_daily, recurrence_json,
                        reminder_tier, remind_before_min, source_agent, source_session,
                        source_workspace, source_project, has_detail, playbook_json,
                        version, device_id, created_at, updated_at, deleted_at
                    )
                    SELECT
                        id,
                        title,
                        CASE
                            WHEN is_daily = 1 THEN 'untimed'
                            WHEN time_kind = 'ongoing' THEN 'untimed'
                            WHEN time_kind = 'inbox' AND due_at IS NULL THEN 'untimed'
                            ELSE 'todo'
                        END AS new_kind,
                        CASE
                            WHEN is_daily = 0 AND time_kind = 'ongoing' THEN 'long'
                            ELSE 'short'
                        END AS new_effort,
                        CASE
                            WHEN is_daily = 0 AND (time_kind = 'ongoing' OR (time_kind = 'inbox' AND due_at IS NULL)) AND status = 'overdue' THEN 'pending'
                            ELSE status
                        END AS new_status,
                        priority,
                        color_tag,
                        tags_json,
                        CASE
                            WHEN is_daily = 1 THEN NULL
                            WHEN time_kind = 'ongoing' THEN COALESCE(start_at, created_at)
                            WHEN time_kind = 'inbox' AND due_at IS NULL THEN NULL
                            ELSE CASE
                                WHEN COALESCE(start_at, created_at) >= COALESCE(due_at, end_at, COALESCE(start_at, created_at) + COALESCE(planned_min, 60) * 60000)
                                    THEN COALESCE(due_at, end_at, COALESCE(start_at, created_at) + COALESCE(planned_min, 60) * 60000) - 3600000
                                ELSE COALESCE(start_at, created_at)
                            END
                        END AS new_start_at,
                        NULL AS new_end_at,
                        CASE
                            WHEN is_daily = 1 THEN NULL
                            WHEN time_kind = 'ongoing' THEN NULL
                            WHEN time_kind = 'inbox' AND due_at IS NULL THEN NULL
                            ELSE COALESCE(due_at, end_at, COALESCE(start_at, created_at) + COALESCE(planned_min, 60) * 60000)
                        END AS new_due_at,
                        planned_min,
                        actual_start_at,
                        actual_end_at,
                        completed_at,
                        completion_note,
                        skip_reason,
                        is_daily,
                        recurrence_json,
                        reminder_tier,
                        remind_before_min,
                        source_agent,
                        source_session,
                        source_workspace,
                        source_project,
                        has_detail,
                        playbook_json,
                        version,
                        device_id,
                        created_at,
                        updated_at,
                        deleted_at
                    FROM items;

                    DROP TABLE items;
                    ALTER TABLE items_v3 RENAME TO items;

                    CREATE INDEX IF NOT EXISTS idx_items_active_kind ON items(deleted_at, time_kind, status);
                    CREATE INDEX IF NOT EXISTS idx_items_start ON items(start_at) WHERE deleted_at IS NULL;
                    CREATE INDEX IF NOT EXISTS idx_items_due ON items(due_at) WHERE deleted_at IS NULL;
                    CREATE INDEX IF NOT EXISTS idx_items_agent ON items(source_agent) WHERE deleted_at IS NULL;
                    "#,
                )?;
                let fk_issues: i64 = tx
                    .prepare("PRAGMA foreign_key_check")?
                    .query_map([], |_| Ok(1i64))?
                    .count() as i64;
                if fk_issues > 0 {
                    return Err(VetroError::Validation(format!(
                        "schema v3 migration aborted: {fk_issues} foreign key violations"
                    )));
                }
                // Remove obsolete auto-generated blocking `agent-gate` pseudo-module if present
                let _ = tx.execute("DELETE FROM modules WHERE id = 'agent-gate'", []);
                tx.execute(
                    "INSERT INTO meta(key, value) VALUES('schema_version', '3')
                     ON CONFLICT(key) DO UPDATE SET value = '3'",
                    [],
                )?;
                tx.commit()?;
                Ok(())
            })();
            let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");
            tx_res?;
        } else {
            let _ = conn.execute("DELETE FROM modules WHERE id = 'agent-gate'", []);
            let _ = conn.execute(
                "INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', '3')",
                [],
            );
        }
        Ok(())
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    pub fn get_settings(&self) -> Result<AppSettings> {
        let raw: Option<String> = self
            .conn
            .query_row("SELECT value FROM meta WHERE key = 'settings'", [], |r| r.get(0))
            .optional()?;
        match raw {
            Some(s) => Ok(serde_json::from_str::<AppSettings>(&s).unwrap_or_default()),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn update_settings(&mut self, mut settings: AppSettings) -> Result<AppSettings> {
        if settings.rollover_hour > 12 {
            return Err(VetroError::Validation(
                "rollover_hour must be between 0 and 12".to_string(),
            ));
        }
        if settings.rollover_minute > 59 {
            return Err(VetroError::Validation(
                "rollover_minute must be between 0 and 59".to_string(),
            ));
        }
        settings.bg_opacity = settings.bg_opacity.clamp(0.10, 1.0);
        settings.glass_blur = if settings.glass_blur.is_finite() {
            settings.glass_blur.clamp(0.0, 24.0)
        } else {
            9.0
        };
        settings.pet_scale = settings.pet_scale.clamp(0.5, 2.0);
        if !matches!(settings.theme.as_str(), "obsidian" | "daylight" | "system") {
            return Err(VetroError::Validation("invalid theme".to_string()));
        }
        if !matches!(settings.glass_intensity.as_str(), "matte" | "subtle" | "liquid") {
            return Err(VetroError::Validation("invalid glass_intensity".to_string()));
        }
        if !matches!(settings.breath_mode.as_str(), "off" | "gentle" | "parallax") {
            return Err(VetroError::Validation("invalid breath_mode".to_string()));
        }
        if !validate_hhmm(&settings.evening_checkin_hhmm) {
            return Err(VetroError::Validation(
                "evening_checkin_hhmm must be HH:MM".to_string(),
            ));
        }
        let body = serde_json::to_string(&settings)?;
        self.conn.execute(
            "INSERT INTO meta(key, value) VALUES('settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![body],
        )?;
        Ok(settings)
    }

    fn row_to_item(row: &Row<'_>) -> rusqlite::Result<Item> {
        let kind_s: String = row.get("time_kind")?;
        let effort_s: String = row.get("effort").unwrap_or_else(|_| "short".to_string());
        let status_s: String = row.get("status")?;
        let prio_s: String = row.get("priority")?;
        let tier_s: String = row.get("reminder_tier")?;
        let tags_s: String = row.get("tags_json")?;
        let rec_s: Option<String> = row.get("recurrence_json")?;
        let pb_s: Option<String> = row.get("playbook_json")?;
        let is_daily_i: i64 = row.get("is_daily")?;
        let has_detail_i: i64 = row.get("has_detail")?;

        Ok(Item {
            id: row.get("id")?,
            title: row.get("title")?,
            time_kind: TimeKind::parse(&kind_s).unwrap_or(TimeKind::Untimed),
            effort: TaskEffort::parse(&effort_s).unwrap_or(TaskEffort::Short),
            status: ItemStatus::parse(&status_s).unwrap_or(ItemStatus::Pending),
            priority: Priority::parse(&prio_s).unwrap_or(Priority::Normal),
            color_tag: row.get("color_tag")?,
            tags: serde_json::from_str(&tags_s).unwrap_or_default(),
            start_at: row.get("start_at")?,
            end_at: row.get("end_at")?,
            due_at: row.get("due_at")?,
            planned_min: row.get("planned_min")?,
            actual_start_at: row.get("actual_start_at")?,
            actual_end_at: row.get("actual_end_at")?,
            completed_at: row.get("completed_at")?,
            completion_note: row.get("completion_note")?,
            skip_reason: row.get("skip_reason")?,
            is_daily: is_daily_i != 0,
            recurrence: rec_s.and_then(|s| serde_json::from_str(&s).ok()),
            reminder_tier: ReminderTier::parse(&tier_s).unwrap_or(ReminderTier::Bubble),
            remind_before_min: row.get("remind_before_min")?,
            source: SourceAnchor {
                agent: row.get("source_agent")?,
                session_id: row.get("source_session")?,
                workspace: row.get("source_workspace")?,
                project: row.get("source_project")?,
            },
            has_detail: has_detail_i != 0,
            playbook: pb_s.and_then(|s| serde_json::from_str(&s).ok()),
            version: row.get("version")?,
            device_id: row.get("device_id")?,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
            deleted_at: row.get("deleted_at")?,
        })
    }

    fn row_to_occ(row: &Row<'_>) -> rusqlite::Result<DailyOccurrence> {
        let status_s: String = row.get("status")?;
        Ok(DailyOccurrence {
            id: row.get("id")?,
            item_id: row.get("item_id")?,
            logical_date: row.get("logical_date")?,
            status: ItemStatus::parse(&status_s).unwrap_or(ItemStatus::Pending),
            actual_start_at: row.get("actual_start_at")?,
            actual_end_at: row.get("actual_end_at")?,
            completed_at: row.get("completed_at")?,
            completion_note: row.get("completion_note")?,
            skip_reason: row.get("skip_reason")?,
            settled_at: row.get("settled_at")?,
            version: row.get("version")?,
            updated_at: row.get("updated_at")?,
        })
    }

    /// Resolve either full UUID or unambiguous prefix (min 4 chars) for ergonomic CLI usage.
    pub fn resolve_item_id(&self, id_or_prefix: &str) -> Result<String> {
        let q = id_or_prefix.trim();
        if q.is_empty() {
            return Err(VetroError::Validation("empty item id".to_string()));
        }
        if let Some(exact) = self
            .conn
            .query_row(
                "SELECT id FROM items WHERE id = ?1 AND deleted_at IS NULL",
                params![q],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(exact);
        }
        if q.len() < 4 {
            return Err(VetroError::NotFound(q.to_string()));
        }
        let escaped = q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
        let like_pat = format!("{escaped}%");
        let mut stmt = self.conn.prepare(
            "SELECT id FROM items WHERE id LIKE ?1 ESCAPE '\\' AND deleted_at IS NULL LIMIT 3",
        )?;
        let matches: Vec<String> = stmt
            .query_map(params![like_pat], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        if matches.len() == 1 {
            return Ok(matches.into_iter().next().unwrap());
        }
        if matches.len() > 1 {
            return Err(VetroError::Conflict(format!(
                "ambiguous id prefix '{q}', please provide more characters"
            )));
        }
        if q.len() >= 6 {
            let suffix_pat = format!("%{escaped}");
            let mut sstmt = self.conn.prepare(
                "SELECT id FROM items WHERE id LIKE ?1 ESCAPE '\\' AND deleted_at IS NULL LIMIT 3",
            )?;
            let smatches: Vec<String> = sstmt
                .query_map(params![suffix_pat], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            return match smatches.len() {
                0 => Err(VetroError::NotFound(q.to_string())),
                1 => Ok(smatches.into_iter().next().unwrap()),
                _ => Err(VetroError::Conflict(format!(
                    "ambiguous id suffix '{q}', please provide more characters"
                ))),
            };
        }
        Err(VetroError::NotFound(q.to_string()))
    }

    pub fn get_item(&self, id_or_prefix: &str) -> Result<Item> {
        let id = self.resolve_item_id(id_or_prefix)?;
        self.get_item_exact(&id, false)?
            .ok_or_else(|| VetroError::NotFound(id))
    }

    fn get_item_exact(&self, id: &str, include_deleted: bool) -> Result<Option<Item>> {
        let sql = if include_deleted {
            "SELECT * FROM items WHERE id = ?1"
        } else {
            "SELECT * FROM items WHERE id = ?1 AND deleted_at IS NULL"
        };
        Ok(self.conn.query_row(sql, params![id], Self::row_to_item).optional()?)
    }

    fn upsert_item_row(tx: &Connection, it: &Item) -> Result<()> {
        let tags_json = serde_json::to_string(&it.tags)?;
        let rec_json = it
            .recurrence
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let pb_json = it
            .playbook
            .as_ref()
            .filter(|p| !p.is_empty())
            .map(serde_json::to_string)
            .transpose()?;
        let has_detail = if pb_json.is_some() { 1i64 } else { 0i64 };
        tx.execute(
            "INSERT INTO items(
                id, title, time_kind, effort, status, priority, color_tag, tags_json,
                start_at, end_at, due_at, planned_min, actual_start_at, actual_end_at,
                completed_at, completion_note, skip_reason, is_daily, recurrence_json,
                reminder_tier, remind_before_min, source_agent, source_session,
                source_workspace, source_project, has_detail, playbook_json,
                version, device_id, created_at, updated_at, deleted_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                ?9, ?10, ?11, ?12, ?13, ?14,
                ?15, ?16, ?17, ?18, ?19,
                ?20, ?21, ?22, ?23,
                ?24, ?25, ?26, ?27,
                ?28, ?29, ?30, ?31, ?32
            )
            ON CONFLICT(id) DO UPDATE SET
                title=excluded.title, time_kind=excluded.time_kind, effort=excluded.effort, status=excluded.status,
                priority=excluded.priority, color_tag=excluded.color_tag, tags_json=excluded.tags_json,
                start_at=excluded.start_at, end_at=excluded.end_at, due_at=excluded.due_at,
                planned_min=excluded.planned_min, actual_start_at=excluded.actual_start_at,
                actual_end_at=excluded.actual_end_at, completed_at=excluded.completed_at,
                completion_note=excluded.completion_note, skip_reason=excluded.skip_reason,
                is_daily=excluded.is_daily, recurrence_json=excluded.recurrence_json,
                reminder_tier=excluded.reminder_tier, remind_before_min=excluded.remind_before_min,
                source_agent=excluded.source_agent, source_session=excluded.source_session,
                source_workspace=excluded.source_workspace, source_project=excluded.source_project,
                has_detail=excluded.has_detail, playbook_json=excluded.playbook_json,
                version=excluded.version, device_id=excluded.device_id,
                updated_at=excluded.updated_at, deleted_at=excluded.deleted_at",
            params![
                it.id,
                it.title,
                it.time_kind.as_str(),
                it.effort.as_str(),
                it.status.as_str(),
                it.priority.as_str(),
                it.color_tag,
                tags_json,
                it.start_at,
                it.end_at,
                it.due_at,
                it.planned_min,
                it.actual_start_at,
                it.actual_end_at,
                it.completed_at,
                it.completion_note,
                it.skip_reason,
                if it.is_daily { 1i64 } else { 0i64 },
                rec_json,
                it.reminder_tier.as_str(),
                it.remind_before_min,
                it.source.agent,
                it.source.session_id,
                it.source.workspace,
                it.source.project,
                has_detail,
                pb_json,
                it.version,
                it.device_id,
                it.created_at,
                it.updated_at,
                it.deleted_at,
            ],
        )?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn write_audit(
        tx: &Connection,
        tx_id: &str,
        actor: &ActorContext,
        action: &str,
        entity_type: &str,
        entity_id: &str,
        summary: &str,
        before_json: Option<String>,
        after_json: Option<String>,
        ts: i64,
    ) -> Result<()> {
        tx.execute(
            "INSERT INTO audit_log(tx_id, actor, session_id, action, entity_type, entity_id, summary, before_json, after_json, undone, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10)",
            params![
                tx_id,
                actor.actor,
                actor.session_id,
                action,
                entity_type,
                entity_id,
                summary,
                before_json,
                after_json,
                ts,
            ],
        )?;
        Ok(())
    }

    fn write_outbox(
        tx: &Connection,
        entity_type: &str,
        entity_id: &str,
        op: &str,
        version: i64,
        payload_json: &str,
        ts: i64,
    ) -> Result<()> {
        tx.execute(
            "INSERT INTO sync_outbox(entity_type, entity_id, op, version, payload_json, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![entity_type, entity_id, op, version, payload_json, ts],
        )?;
        Ok(())
    }

    fn validate_item_times(
        kind: TimeKind,
        start_at: Option<i64>,
        due_at: Option<i64>,
        is_daily: bool,
        recurrence: &Option<RecurrenceRule>,
    ) -> Result<()> {
        if !is_daily && kind == TimeKind::Todo {
            let (Some(s), Some(d)) = (start_at, due_at) else {
                return Err(VetroError::Validation(
                    "待办任务必须包含开始时间与截止时间（无截止请设为不限时任务）".to_string(),
                ));
            };
            if d <= s {
                return Err(VetroError::Validation(
                    "截止时间必须晚于开始时间".to_string(),
                ));
            }
        }
        if is_daily {
            if let Some(rec) = recurrence {
                if rec.weekday_mask == 0 || rec.weekday_mask > 127 {
                    return Err(VetroError::Validation(
                        "weekday_mask must be between 1 and 127".to_string(),
                    ));
                }
                if let Some(hhmm) = &rec.start_hhmm {
                    if !validate_hhmm(hhmm) {
                        return Err(VetroError::Validation(format!(
                            "invalid recurrence start_hhmm '{hhmm}', expected HH:MM"
                        )));
                    }
                }
                if let Some(dur) = rec.duration_min {
                    if dur <= 0 || dur > 1440 {
                        return Err(VetroError::Validation(
                            "recurrence duration_min must be in 1..=1440".to_string(),
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    pub fn create_item(&mut self, input: CreateItemInput, actor: &ActorContext) -> Result<Item> {
        let title = input.title.trim().to_string();
        if title.is_empty() {
            return Err(VetroError::Validation("title cannot be empty".to_string()));
        }
        if title.chars().count() > 240 {
            return Err(VetroError::Validation(
                "title cannot exceed 240 characters".to_string(),
            ));
        }
        let now = now_ms();
        let is_daily = input.is_daily.unwrap_or(false) || input.recurrence.is_some();
        let raw_due = input.due_at.or(input.end_at);
        let kind = if is_daily {
            TimeKind::Untimed
        } else {
            input.time_kind.unwrap_or_else(|| {
                if raw_due.is_some() {
                    TimeKind::Todo
                } else {
                    TimeKind::Untimed
                }
            })
        };
        let effort = if is_daily || kind == TimeKind::Todo {
            TaskEffort::Short
        } else {
            input.effort.unwrap_or(TaskEffort::Short)
        };
        let (start_at, due_at) = if is_daily {
            (None, None)
        } else if kind == TimeKind::Todo {
            let eff_due = raw_due;
            let eff_start = match (input.start_at, eff_due) {
                (Some(s), _) => Some(s),
                // Default start_at = now; if caller intentionally created an already-past deadline, anchor before due
                (None, Some(d)) if d <= now => Some(d - 3_600_000),
                (None, _) => Some(now),
            };
            (eff_start, eff_due)
        } else {
            // Untimed: never carries a deadline; `long` records start_at for elapsed-days readout
            let st = if effort == TaskEffort::Long {
                Some(input.start_at.unwrap_or(now))
            } else {
                None
            };
            (st, None)
        };
        let end_at: Option<i64> = None;
        let recurrence = if is_daily {
            Some(input.recurrence.unwrap_or(RecurrenceRule {
                weekday_mask: 127,
                start_hhmm: None,
                duration_min: input.planned_min,
            }))
        } else {
            None
        };
        Self::validate_item_times(kind, start_at, due_at, is_daily, &recurrence)?;

        let planned_min = input.planned_min.or_else(|| match (start_at, due_at) {
            (Some(s), Some(d)) if d > s && d - s <= 12 * 3_600_000 => Some(((d - s) / 60_000).max(1)),
            _ => recurrence.as_ref().and_then(|r| r.duration_min),
        });

        let playbook = input.playbook.filter(|p| !p.is_empty());
        let has_detail = playbook.is_some();
        let source = input.source.unwrap_or_else(|| SourceAnchor {
            agent: actor.actor.clone(),
            session_id: actor.session_id.clone(),
            workspace: None,
            project: None,
        });
        let color_tag = input
            .color_tag
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| match source.agent.as_str() {
                "deepseek" => "sapphire".to_string(),
                "gemini" => "violet".to_string(),
                "claude" => "amber".to_string(),
                "gpt" | "codex" => "amethyst".to_string(),
                _ => "glacier".to_string(),
            });
        let tags: Vec<String> = input
            .tags
            .unwrap_or_default()
            .into_iter()
            .map(|t| t.trim().trim_start_matches('#').to_string())
            .filter(|t| !t.is_empty())
            .collect();

        let initial_status = if !is_daily && kind == TimeKind::Todo && due_at.is_some_and(|d| d < now) {
            ItemStatus::Overdue
        } else {
            ItemStatus::Pending
        };

        let item = Item {
            id: new_id(),
            title,
            time_kind: kind,
            effort,
            status: initial_status,
            priority: input.priority.unwrap_or(Priority::Normal),
            color_tag,
            tags,
            start_at,
            end_at,
            due_at,
            planned_min,
            actual_start_at: None,
            actual_end_at: None,
            completed_at: None,
            completion_note: None,
            skip_reason: None,
            is_daily,
            recurrence,
            reminder_tier: input.reminder_tier.unwrap_or(ReminderTier::Bubble),
            remind_before_min: input.remind_before_min.unwrap_or(15).clamp(0, 10_080),
            source,
            has_detail,
            playbook,
            version: 1,
            device_id: self.device_id.clone(),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };

        let settings = self.get_settings()?;
        let today = logical_date_for_ms(now, settings.rollover_hour, settings.rollover_minute);
        let tx_id = new_id();
        let after_json = serde_json::to_string(&item)?;

        let tx = self.conn.transaction()?;
        Self::upsert_item_row(&tx, &item)?;
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "create",
            "item",
            &item.id,
            &format!("创建「{}」({})", item.title, item.time_kind.as_str()),
            None,
            Some(after_json.clone()),
            now,
        )?;
        Self::write_outbox(&tx, "item", &item.id, "upsert", item.version, &after_json, now)?;

        // Immediately spawn today's daily occurrence if it matches today's weekday mask
        if item.is_daily {
            if let Some(d) = parse_date(&today) {
                let mask = item.recurrence.as_ref().map(|r| r.weekday_mask).unwrap_or(127);
                if (mask & weekday_bit(d)) != 0 {
                    let occ_id = new_id();
                    tx.execute(
                        "INSERT OR IGNORE INTO daily_occurrences(id, item_id, logical_date, status, version, updated_at)
                         VALUES(?1, ?2, ?3, 'pending', 1, ?4)",
                        params![occ_id, item.id, today, now],
                    )?;
                }
            }
        }
        tx.commit()?;
        Ok(item)
    }

    pub fn update_item(
        &mut self,
        id_or_prefix: &str,
        patch: UpdateItemInput,
        actor: &ActorContext,
    ) -> Result<Item> {
        let id = self.resolve_item_id(id_or_prefix)?;
        let before = self
            .get_item_exact(&id, false)?
            .ok_or_else(|| VetroError::NotFound(id.clone()))?;
        let mut after = before.clone();
        let now = now_ms();

        if let Some(t) = patch.title {
            let trimmed = t.trim().to_string();
            if trimmed.is_empty() {
                return Err(VetroError::Validation("title cannot be empty".to_string()));
            }
            if trimmed.chars().count() > 240 {
                return Err(VetroError::Validation(
                    "title cannot exceed 240 characters".to_string(),
                ));
            }
            after.title = trimmed;
        }
        if let Some(k) = patch.time_kind {
            after.time_kind = k;
        }
        if let Some(eff) = patch.effort {
            after.effort = eff;
        }
        if let Some(st) = patch.status {
            after.status = st;
            if st == ItemStatus::Completed {
                after.completed_at = Some(after.completed_at.unwrap_or(now));
                after.actual_end_at = Some(after.actual_end_at.unwrap_or(now));
            } else if matches!(st, ItemStatus::Pending | ItemStatus::InProgress) {
                after.completed_at = None;
                after.skip_reason = None;
            }
            if st == ItemStatus::InProgress && after.actual_start_at.is_none() {
                after.actual_start_at = Some(now);
            }
        }
        if let Some(p) = patch.priority {
            after.priority = p;
        }
        if let Some(c) = patch.color_tag {
            after.color_tag = c;
        }
        if let Some(tags) = patch.tags {
            after.tags = tags
                .into_iter()
                .map(|t| t.trim().trim_start_matches('#').to_string())
                .filter(|t| !t.is_empty())
                .collect();
        }
        if let Some(sa) = patch.start_at {
            after.start_at = sa;
        }
        if let Some(ea) = patch.end_at {
            if ea.is_some() && patch.due_at.is_none() && after.time_kind == TimeKind::Todo {
                after.due_at = ea;
            }
            after.end_at = None;
        }
        if let Some(da) = patch.due_at {
            after.due_at = da;
            if !after.is_daily && patch.time_kind.is_none() {
                if da.is_some() {
                    after.time_kind = TimeKind::Todo;
                } else {
                    after.time_kind = TimeKind::Untimed;
                }
            }
        }
        if let Some(pm) = patch.planned_min {
            after.planned_min = pm;
        }
        if let Some(cn) = patch.completion_note {
            after.completion_note = cn.filter(|s| !s.trim().is_empty());
        }
        if let Some(sr) = patch.skip_reason {
            after.skip_reason = sr.filter(|s| !s.trim().is_empty());
        }
        if let Some(rt) = patch.reminder_tier {
            after.reminder_tier = rt;
        }
        if let Some(rb) = patch.remind_before_min {
            after.remind_before_min = rb.clamp(0, 10_080);
        }
        if let Some(rec) = patch.recurrence {
            after.is_daily = rec.is_some();
            after.recurrence = rec;
        }
        if let Some(pb) = patch.playbook {
            after.playbook = pb.filter(|p| !p.is_empty());
            after.has_detail = after.playbook.is_some();
        }

        // Normalize cross-field invariants cleanly
        if after.is_daily {
            after.time_kind = TimeKind::Untimed;
            after.effort = TaskEffort::Short;
            after.start_at = None;
            after.end_at = None;
            after.due_at = None;
        } else if after.time_kind == TimeKind::Todo {
            after.effort = TaskEffort::Short;
            after.end_at = None;
            if after.start_at.is_none() {
                after.start_at = Some(match after.due_at {
                    Some(d) if d <= now => d - 3_600_000,
                    _ => now,
                });
            }
            if after.status == ItemStatus::Overdue && after.due_at.is_some_and(|d| d > now) {
                after.status = ItemStatus::Pending;
            }
        } else {
            after.due_at = None;
            after.end_at = None;
            if after.effort == TaskEffort::Long && after.start_at.is_none() {
                after.start_at = Some(now);
            }
            if after.status == ItemStatus::Overdue {
                after.status = ItemStatus::Pending;
            }
        }

        Self::validate_item_times(
            after.time_kind,
            after.start_at,
            after.due_at,
            after.is_daily,
            &after.recurrence,
        )?;

        after.version = before.version + 1;
        after.updated_at = now;

        let before_json = serde_json::to_string(&before)?;
        let after_json = serde_json::to_string(&after)?;
        let tx_id = new_id();
        let tx = self.conn.transaction()?;
        Self::upsert_item_row(&tx, &after)?;
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "update",
            "item",
            &after.id,
            &format!("更新「{}」", after.title),
            Some(before_json),
            Some(after_json.clone()),
            now,
        )?;
        Self::write_outbox(&tx, "item", &after.id, "upsert", after.version, &after_json, now)?;
        tx.commit()?;
        Ok(after)
    }

    /// Complete an item (idempotent: repeating on an already-completed item updates only note if given without inflating version).
    pub fn complete_item(
        &mut self,
        id_or_prefix: &str,
        note: Option<String>,
        actor: &ActorContext,
    ) -> Result<Item> {
        let id = self.resolve_item_id(id_or_prefix)?;
        let cur = self
            .get_item_exact(&id, false)?
            .ok_or_else(|| VetroError::NotFound(id.clone()))?;
        if cur.status == ItemStatus::Completed && note.as_deref().unwrap_or("").trim().is_empty() {
            return Ok(cur);
        }
        let clean_note = note.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        self.update_item(
            &id,
            UpdateItemInput {
                status: Some(ItemStatus::Completed),
                completion_note: if clean_note.is_some() {
                    Some(clean_note)
                } else {
                    None
                },
                ..Default::default()
            },
            actor,
        )
    }

    pub fn skip_item(
        &mut self,
        id_or_prefix: &str,
        reason: Option<String>,
        actor: &ActorContext,
    ) -> Result<Item> {
        let clean = reason
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "主动跳过".to_string());
        self.update_item(
            id_or_prefix,
            UpdateItemInput {
                status: Some(ItemStatus::Skipped),
                skip_reason: Some(Some(clean)),
                ..Default::default()
            },
            actor,
        )
    }

    pub fn defer_item(
        &mut self,
        id_or_prefix: &str,
        new_start_at: Option<i64>,
        new_due_at: Option<i64>,
        actor: &ActorContext,
    ) -> Result<Item> {
        let cur = self.get_item(id_or_prefix)?;
        let mut patch = UpdateItemInput {
            status: Some(ItemStatus::Pending),
            ..Default::default()
        };
        if let Some(ns) = new_start_at {
            patch.start_at = Some(Some(ns));
            if cur.time_kind == TimeKind::Todo && new_due_at.is_none() {
                if let Some(old_due) = cur.due_at {
                    if old_due <= ns {
                        let dur = match cur.start_at {
                            Some(s) if old_due > s => old_due - s,
                            _ => cur.planned_min.unwrap_or(60) * 60_000,
                        };
                        patch.due_at = Some(Some(ns + dur.max(30 * 60_000)));
                    }
                }
            }
        }
        if let Some(nd) = new_due_at {
            patch.due_at = Some(Some(nd));
            if new_start_at.is_none() && cur.start_at.is_some_and(|s| s >= nd) {
                patch.start_at = Some(Some(nd - 3_600_000));
            }
        }
        self.update_item(&cur.id, patch, actor)
    }

    /// Add, toggle, or remove a checklist step inside an item's ActionPlaybook (with full Audit/Undo).
    pub fn mutate_item_step(
        &mut self,
        id_or_prefix: &str,
        op: &str,
        step_ref: Option<&str>,
        text: Option<&str>,
        actor: &ActorContext,
    ) -> Result<Item> {
        let cur = self.get_item(id_or_prefix)?;
        let mut pb = cur.playbook.clone().unwrap_or_default();
        let find_idx = |steps: &[ChecklistStep], r: &str| -> Result<usize> {
            let trimmed = r.trim();
            if let Ok(one_based) = trimmed.parse::<usize>() {
                if one_based >= 1 && one_based <= steps.len() {
                    return Ok(one_based - 1);
                }
                return Err(VetroError::NotFound(format!(
                    "step index #{one_based} out of range (1..={})",
                    steps.len()
                )));
            }
            steps
                .iter()
                .position(|s| s.id == trimmed || s.id.starts_with(trimmed))
                .ok_or_else(|| VetroError::NotFound(format!("step '{trimmed}'")))
        };

        match op {
            "add" => {
                let clean = text.unwrap_or("").trim();
                if clean.is_empty() {
                    return Err(VetroError::Validation("step text cannot be empty".to_string()));
                }
                pb.steps.push(ChecklistStep {
                    id: new_id(),
                    text: clean.to_string(),
                    done: false,
                });
            }
            "done" => {
                let r = step_ref.ok_or_else(|| VetroError::Validation("missing step index or id".into()))?;
                let idx = find_idx(&pb.steps, r)?;
                pb.steps[idx].done = true;
            }
            "undone" => {
                let r = step_ref.ok_or_else(|| VetroError::Validation("missing step index or id".into()))?;
                let idx = find_idx(&pb.steps, r)?;
                pb.steps[idx].done = false;
            }
            "rm" | "remove" => {
                let r = step_ref.ok_or_else(|| VetroError::Validation("missing step index or id".into()))?;
                let idx = find_idx(&pb.steps, r)?;
                pb.steps.remove(idx);
            }
            other => {
                return Err(VetroError::Validation(format!(
                    "unknown step op '{other}' (expected add|done|undone|rm)"
                )));
            }
        }

        self.update_item(
            &cur.id,
            UpdateItemInput {
                playbook: Some(if pb.is_empty() { None } else { Some(pb) }),
                ..Default::default()
            },
            actor,
        )
    }

    /// Soft-delete (tombstone) so Undo & Phase 2 mobile cloud sync remain intact.
    pub fn delete_item(&mut self, id_or_prefix: &str, actor: &ActorContext) -> Result<Item> {
        let id = self.resolve_item_id(id_or_prefix)?;
        let before = self
            .get_item_exact(&id, false)?
            .ok_or_else(|| VetroError::NotFound(id.clone()))?;
        let now = now_ms();
        let mut after = before.clone();
        after.deleted_at = Some(now);
        after.version = before.version + 1;
        after.updated_at = now;

        let before_json = serde_json::to_string(&before)?;
        let after_json = serde_json::to_string(&after)?;
        let tx_id = new_id();
        let tx = self.conn.transaction()?;
        Self::upsert_item_row(&tx, &after)?;
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "delete",
            "item",
            &after.id,
            &format!("删除「{}」", after.title),
            Some(before_json),
            Some(after_json.clone()),
            now,
        )?;
        Self::write_outbox(&tx, "item", &after.id, "delete", after.version, &after_json, now)?;
        tx.commit()?;
        Ok(after)
    }

    pub fn list_items(&self, include_archived: bool) -> Result<Vec<Item>> {
        let sql = if include_archived {
            "SELECT * FROM items WHERE deleted_at IS NULL ORDER BY COALESCE(start_at, due_at, created_at) ASC"
        } else {
            "SELECT * FROM items WHERE deleted_at IS NULL AND status != 'archived' ORDER BY COALESCE(start_at, due_at, created_at) ASC"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt
            .query_map([], Self::row_to_item)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Non-destructive rollover at configurable boundary (default 03:00 local).
    /// - Yesterday's unfinished daily occurrences move from `pending`/`in_progress` -> `unsettled` (NEVER deleted!).
    /// - Today's matching daily routines spawn a fresh `pending` occurrence (idempotent via UNIQUE index).
    /// - Past-due non-daily items with `due_at < now` move from `pending` -> `overdue`.
    pub fn run_rollover(&mut self, at_ms: i64) -> Result<RolloverSummary> {
        let settings = self.get_settings()?;
        let logical_today =
            logical_date_for_ms(at_ms, settings.rollover_hour, settings.rollover_minute);
        self.run_rollover_for_date(at_ms, &logical_today)
    }

    pub fn run_rollover_for_date(
        &mut self,
        at_ms: i64,
        logical_today: &str,
    ) -> Result<RolloverSummary> {
        let today_date = parse_date(logical_today)
            .ok_or_else(|| VetroError::Validation(format!("bad date: {logical_today}")))?;
        let today_bit = weekday_bit(today_date);

        let tx = self.conn.transaction()?;
        let newly_unsettled = tx.execute(
            "UPDATE daily_occurrences
             SET status = 'unsettled', version = version + 1, updated_at = ?1
             WHERE logical_date < ?2 AND status IN ('pending', 'in_progress')",
            params![at_ms, logical_today],
        )?;

        // Spawn today's occurrence for every active daily item scheduled on today's weekday
        let mut stmt = tx.prepare(
            "SELECT id, recurrence_json FROM items
             WHERE deleted_at IS NULL AND is_daily = 1 AND status NOT IN ('archived')",
        )?;
        let dailies: Vec<(String, Option<String>)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        drop(stmt);

        let mut spawned = 0usize;
        for (item_id, rec_s) in dailies {
            let mask = rec_s
                .and_then(|s| serde_json::from_str::<RecurrenceRule>(&s).ok())
                .map(|r| r.weekday_mask)
                .unwrap_or(127);
            if (mask & today_bit) != 0 {
                let occ_id = new_id();
                let changed = tx.execute(
                    "INSERT OR IGNORE INTO daily_occurrences(id, item_id, logical_date, status, version, updated_at)
                     VALUES(?1, ?2, ?3, 'pending', 1, ?4)",
                    params![occ_id, item_id, logical_today, at_ms],
                )?;
                spawned += changed;
            }
        }

        // Transition past-due non-daily items -> overdue (non-destructive)
        let newly_overdue = tx.execute(
            "UPDATE items
             SET status = 'overdue', version = version + 1, updated_at = ?1
             WHERE deleted_at IS NULL AND is_daily = 0
               AND status IN ('pending')
               AND due_at IS NOT NULL AND due_at < ?1",
            params![at_ms],
        )?;

        tx.commit()?;

        let unsettled_occurrences = self.list_unsettled_occurrences()?;
        let overdue_items = self.list_overdue_items()?;
        Ok(RolloverSummary {
            logical_today: logical_today.to_string(),
            spawned_count: spawned,
            newly_unsettled_count: newly_unsettled,
            newly_overdue_count: newly_overdue,
            unsettled_occurrences,
            overdue_items,
        })
    }

    pub fn list_unsettled_occurrences(&self) -> Result<Vec<UnsettledDaily>> {
        let mut stmt = self.conn.prepare(
            "SELECT o.*, i.title AS item_title, i.color_tag AS color_tag, i.source_agent AS source_agent
             FROM daily_occurrences o
             JOIN items i ON i.id = o.item_id
             WHERE i.deleted_at IS NULL AND o.status = 'unsettled'
             ORDER BY o.logical_date DESC, i.title ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(UnsettledDaily {
                    occurrence: Self::row_to_occ(r)?,
                    item_title: r.get("item_title")?,
                    color_tag: r.get("color_tag")?,
                    source_agent: r.get("source_agent")?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    pub fn list_overdue_items(&self) -> Result<Vec<Item>> {
        let mut stmt = self.conn.prepare(
            "SELECT * FROM items
             WHERE deleted_at IS NULL AND is_daily = 0 AND status = 'overdue'
             ORDER BY due_at ASC",
        )?;
        let rows = stmt
            .query_map([], Self::row_to_item)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// Settle (retro check-in / complete / skip / mark missed / reset) any daily occurrence with full Undo support.
    pub fn settle_daily_occurrence(
        &mut self,
        item_id_or_prefix: &str,
        logical_date: &str,
        new_status: ItemStatus,
        note: Option<String>,
        skip_reason: Option<String>,
        actor: &ActorContext,
    ) -> Result<DailyOccurrence> {
        if parse_date(logical_date).is_none() {
            return Err(VetroError::Validation(format!(
                "invalid logical_date '{logical_date}', expected YYYY-MM-DD"
            )));
        }
        let item_id = self.resolve_item_id(item_id_or_prefix)?;
        let item = self
            .get_item_exact(&item_id, false)?
            .ok_or_else(|| VetroError::NotFound(item_id.clone()))?;
        let now = now_ms();

        let existing: Option<DailyOccurrence> = self
            .conn
            .query_row(
                "SELECT * FROM daily_occurrences WHERE item_id = ?1 AND logical_date = ?2",
                params![item_id, logical_date],
                Self::row_to_occ,
            )
            .optional()?;

        let before_json = existing
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;

        let mut after = existing.unwrap_or(DailyOccurrence {
            id: new_id(),
            item_id: item_id.clone(),
            logical_date: logical_date.to_string(),
            status: ItemStatus::Pending,
            actual_start_at: None,
            actual_end_at: None,
            completed_at: None,
            completion_note: None,
            skip_reason: None,
            settled_at: None,
            version: 0,
            updated_at: now,
        });

        after.status = new_status;
        after.version += 1;
        after.updated_at = now;
        match new_status {
            ItemStatus::Completed => {
                after.completed_at = Some(now);
                after.actual_end_at = Some(now);
                after.settled_at = Some(now);
                after.skip_reason = None;
                if let Some(n) = note.filter(|s| !s.trim().is_empty()) {
                    after.completion_note = Some(n.trim().to_string());
                }
            }
            ItemStatus::Skipped => {
                after.completed_at = None;
                after.settled_at = Some(now);
                after.skip_reason = Some(
                    skip_reason
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| "主动跳过".to_string()),
                );
            }
            ItemStatus::Missed => {
                after.completed_at = None;
                after.settled_at = Some(now);
            }
            ItemStatus::Pending | ItemStatus::InProgress => {
                after.completed_at = None;
                after.settled_at = None;
                after.skip_reason = None;
                if new_status == ItemStatus::InProgress && after.actual_start_at.is_none() {
                    after.actual_start_at = Some(now);
                }
            }
            _ => {}
        }

        let after_json = serde_json::to_string(&after)?;
        let tx_id = new_id();
        let tx = self.conn.transaction()?;
        Self::upsert_occ_row(&tx, &after)?;
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "settle_daily",
            "daily_occurrence",
            &after.id,
            &format!(
                "每日项「{}」({logical_date}) -> {}",
                item.title,
                new_status.as_str()
            ),
            before_json,
            Some(after_json.clone()),
            now,
        )?;
        Self::write_outbox(
            &tx,
            "daily_occurrence",
            &after.id,
            "upsert",
            after.version,
            &after_json,
            now,
        )?;
        tx.commit()?;
        Ok(after)
    }

    fn upsert_occ_row(tx: &Connection, o: &DailyOccurrence) -> Result<()> {
        tx.execute(
            "INSERT INTO daily_occurrences(
                id, item_id, logical_date, status, actual_start_at, actual_end_at,
                completed_at, completion_note, skip_reason, settled_at, version, updated_at
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
             ON CONFLICT(item_id, logical_date) DO UPDATE SET
                status=excluded.status, actual_start_at=excluded.actual_start_at,
                actual_end_at=excluded.actual_end_at, completed_at=excluded.completed_at,
                completion_note=excluded.completion_note, skip_reason=excluded.skip_reason,
                settled_at=excluded.settled_at, version=excluded.version,
                updated_at=excluded.updated_at",
            params![
                o.id,
                o.item_id,
                o.logical_date,
                o.status.as_str(),
                o.actual_start_at,
                o.actual_end_at,
                o.completed_at,
                o.completion_note,
                o.skip_reason,
                o.settled_at,
                o.version,
                o.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn list_occurrences_range(
        &self,
        from_date: &str,
        to_date: &str,
    ) -> Result<Vec<DailyOccurrence>> {
        let mut stmt = self.conn.prepare(
            "SELECT o.* FROM daily_occurrences o
             JOIN items i ON i.id = o.item_id
             WHERE i.deleted_at IS NULL AND o.logical_date >= ?1 AND o.logical_date <= ?2
             ORDER BY o.logical_date ASC",
        )?;
        let rows = stmt
            .query_map(params![from_date, to_date], Self::row_to_occ)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    pub fn compute_streaks(&self, item_id: &str, logical_today: &str) -> Result<(i64, i64)> {
        let mut stmt = self.conn.prepare(
            "SELECT logical_date, status FROM daily_occurrences
             WHERE item_id = ?1 AND logical_date <= ?2 ORDER BY logical_date ASC",
        )?;
        let rows: Vec<(String, String)> = stmt
            .query_map(params![item_id, logical_today], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut best = 0i64;
        let mut run = 0i64;
        let mut prev_date: Option<NaiveDate> = None;
        let mut map: HashMap<String, String> = HashMap::new();
        for (ds, st) in rows {
            map.insert(ds.clone(), st.clone());
            let Some(d) = parse_date(&ds) else { continue };
            if st == "completed" {
                let contiguous = prev_date
                    .map(|p| (d - p).num_days() == 1)
                    .unwrap_or(false);
                run = if contiguous { run + 1 } else { 1 };
                if run > best {
                    best = run;
                }
                prev_date = Some(d);
            } else if st == "skipped" {
                // Skipped day preserves an active contiguous streak without incrementing count
                if let Some(p) = prev_date {
                    if (d - p).num_days() == 1 {
                        prev_date = Some(d);
                    } else {
                        run = 0;
                        prev_date = None;
                    }
                }
            } else {
                run = 0;
                prev_date = None;
            }
        }
        // Current streak ending today (or yesterday if today is still pending)
        let mut current = 0i64;
        if let Some(mut cursor) = parse_date(logical_today) {
            let today_st = map.get(logical_today).map(String::as_str);
            if matches!(today_st, None | Some("pending") | Some("in_progress")) {
                cursor -= Duration::days(1);
            }
            loop {
                let key = cursor.format("%Y-%m-%d").to_string();
                match map.get(&key).map(String::as_str) {
                    Some("completed") => {
                        current += 1;
                        cursor -= Duration::days(1);
                    }
                    Some("skipped") => {
                        cursor -= Duration::days(1);
                    }
                    _ => break,
                }
            }
        }
        if current > best {
            best = current;
        }
        Ok((current, best))
    }

    pub fn list_daily_views(&self, logical_date: &str) -> Result<Vec<DailyItemView>> {
        let mut stmt = self.conn.prepare(
            "SELECT * FROM items WHERE deleted_at IS NULL AND is_daily = 1 AND status != 'archived'
             ORDER BY created_at ASC",
        )?;
        let items: Vec<Item> = stmt
            .query_map([], Self::row_to_item)?
            .collect::<rusqlite::Result<_>>()?;
        let mut out = Vec::with_capacity(items.len());
        for it in items {
            let occ = self
                .conn
                .query_row(
                    "SELECT * FROM daily_occurrences WHERE item_id = ?1 AND logical_date = ?2",
                    params![it.id, logical_date],
                    Self::row_to_occ,
                )
                .optional()?
                .unwrap_or(DailyOccurrence {
                    id: format!("virtual-{}-{}", it.id, logical_date),
                    item_id: it.id.clone(),
                    logical_date: logical_date.to_string(),
                    status: ItemStatus::Pending,
                    actual_start_at: None,
                    actual_end_at: None,
                    completed_at: None,
                    completion_note: None,
                    skip_reason: None,
                    settled_at: None,
                    version: 0,
                    updated_at: 0,
                });
            let (cur, best) = self.compute_streaks(&it.id, logical_date)?;
            out.push(DailyItemView {
                item: it,
                occurrence: occ,
                current_streak: cur,
                best_streak: best,
            });
        }
        let settings = self.get_settings().unwrap_or_default();
        let rollover_min =
            (settings.rollover_hour as i64) * 60 + (settings.rollover_minute as i64);
        let hhmm_offset = |hhmm: Option<&str>| -> (u8, i64) {
            let Some(raw) = hhmm.map(str::trim).filter(|s| !s.is_empty()) else {
                return (1, 0);
            };
            let mut parts = raw.split(':');
            let (Some(h), Some(m)) = (
                parts.next().and_then(|s| s.parse::<i64>().ok()),
                parts.next().and_then(|s| s.parse::<i64>().ok()),
            ) else {
                return (1, 0);
            };
            if !(0..=23).contains(&h) || !(0..=59).contains(&m) {
                return (1, 0);
            }
            (0, (h * 60 + m - rollover_min).rem_euclid(1440))
        };
        out.sort_by(|a, b| {
            let ka = hhmm_offset(a.item.recurrence.as_ref().and_then(|r| r.start_hhmm.as_deref()));
            let kb = hhmm_offset(b.item.recurrence.as_ref().and_then(|r| r.start_hhmm.as_deref()));
            ka.cmp(&kb)
                .then_with(|| a.item.created_at.cmp(&b.item.created_at))
                .then_with(|| a.item.id.cmp(&b.item.id))
        });
        Ok(out)
    }

    // ---- Fleeting Ideas / Sparks ----
    fn row_to_idea(row: &Row<'_>) -> rusqlite::Result<Idea> {
        let tags_s: String = row.get("tags_json")?;
        let pinned_i: i64 = row.get("pinned")?;
        Ok(Idea {
            id: row.get("id")?,
            content: row.get("content")?,
            tags: serde_json::from_str(&tags_s).unwrap_or_default(),
            source_agent: row.get("source_agent")?,
            pinned: pinned_i != 0,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
            deleted_at: row.get("deleted_at")?,
        })
    }

    fn upsert_idea_row(tx: &Connection, idea: &Idea) -> Result<()> {
        let tags_json = serde_json::to_string(&idea.tags)?;
        tx.execute(
            "INSERT INTO ideas(id, content, tags_json, source_agent, pinned, created_at, updated_at, deleted_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                content = excluded.content,
                tags_json = excluded.tags_json,
                source_agent = excluded.source_agent,
                pinned = excluded.pinned,
                updated_at = excluded.updated_at,
                deleted_at = excluded.deleted_at",
            params![
                idea.id,
                idea.content,
                tags_json,
                idea.source_agent,
                if idea.pinned { 1i64 } else { 0i64 },
                idea.created_at,
                idea.updated_at,
                idea.deleted_at,
            ],
        )?;
        Ok(())
    }

    pub fn resolve_idea_id(&self, id_or_prefix: &str) -> Result<String> {
        let q = id_or_prefix.trim();
        if q.is_empty() {
            return Err(VetroError::Validation("empty idea id".to_string()));
        }
        if let Some(exact) = self
            .conn
            .query_row(
                "SELECT id FROM ideas WHERE id = ?1 AND deleted_at IS NULL",
                params![q],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(exact);
        }
        if q.len() < 4 {
            return Err(VetroError::NotFound(format!("idea '{q}'")));
        }
        let escaped = q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
        let prefix_pat = format!("{escaped}%");
        let mut stmt = self.conn.prepare(
            "SELECT id FROM ideas WHERE id LIKE ?1 ESCAPE '\\' AND deleted_at IS NULL LIMIT 3",
        )?;
        let matches: Vec<String> = stmt
            .query_map(params![prefix_pat], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        if matches.len() == 1 {
            return Ok(matches.into_iter().next().unwrap());
        }
        if matches.len() > 1 {
            return Err(VetroError::Conflict(format!("ambiguous idea id prefix '{q}'")));
        }
        if q.len() >= 6 {
            let suffix_pat = format!("%{escaped}");
            let mut sstmt = self.conn.prepare(
                "SELECT id FROM ideas WHERE id LIKE ?1 ESCAPE '\\' AND deleted_at IS NULL LIMIT 3",
            )?;
            let smatches: Vec<String> = sstmt
                .query_map(params![suffix_pat], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            return match smatches.len() {
                0 => Err(VetroError::NotFound(format!("idea '{q}'"))),
                1 => Ok(smatches.into_iter().next().unwrap()),
                _ => Err(VetroError::Conflict(format!("ambiguous idea id suffix '{q}'"))),
            };
        }
        Err(VetroError::NotFound(format!("idea '{q}'")))
    }

    pub fn get_idea(&self, id_or_prefix: &str) -> Result<Idea> {
        let id = self.resolve_idea_id(id_or_prefix)?;
        self.conn
            .query_row(
                "SELECT * FROM ideas WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                Self::row_to_idea,
            )
            .optional()?
            .ok_or_else(|| VetroError::NotFound(format!("idea '{id_or_prefix}'")))
    }

    pub fn create_idea(&mut self, input: CreateIdeaInput, actor: &ActorContext) -> Result<Idea> {
        let content = input.content.trim().to_string();
        if content.is_empty() {
            return Err(VetroError::Validation("灵感内容不能为空".to_string()));
        }
        if content.chars().count() > 600 {
            return Err(VetroError::Validation("灵感内容不能超过 600 字".to_string()));
        }
        let now = now_ms();
        let tags: Vec<String> = input
            .tags
            .unwrap_or_default()
            .into_iter()
            .map(|t| t.trim().trim_start_matches('#').to_string())
            .filter(|t| !t.is_empty())
            .collect();
        let idea = Idea {
            id: new_id(),
            content,
            tags,
            source_agent: input
                .source_agent
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| actor.actor.clone()),
            pinned: input.pinned.unwrap_or(false),
            created_at: now,
            updated_at: now,
            deleted_at: None,
        };
        let after_json = serde_json::to_string(&idea)?;
        let tx_id = new_id();
        let tx = self.conn.transaction()?;
        Self::upsert_idea_row(&tx, &idea)?;
        let preview: String = idea.content.chars().take(28).collect();
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "create",
            "idea",
            &idea.id,
            &format!("记录灵感「{preview}」"),
            None,
            Some(after_json),
            now,
        )?;
        tx.commit()?;
        Ok(idea)
    }

    pub fn list_ideas(&self, search: Option<&str>, limit: usize) -> Result<Vec<Idea>> {
        let cap = limit.clamp(1, 500) as i64;
        let mut stmt = self.conn.prepare(
            "SELECT * FROM ideas WHERE deleted_at IS NULL
             ORDER BY pinned DESC, created_at DESC LIMIT ?1",
        )?;
        let rows: Vec<Idea> = stmt
            .query_map(params![cap], Self::row_to_idea)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if let Some(q) = search.map(str::trim).filter(|s| !s.is_empty()) {
            let needle = q.to_ascii_lowercase();
            Ok(rows
                .into_iter()
                .filter(|i| {
                    i.content.to_ascii_lowercase().contains(&needle)
                        || i.tags.iter().any(|t| t.to_ascii_lowercase().contains(&needle))
                })
                .collect())
        } else {
            Ok(rows)
        }
    }

    pub fn update_idea(
        &mut self,
        id_or_prefix: &str,
        patch: UpdateIdeaInput,
        actor: &ActorContext,
    ) -> Result<Idea> {
        let before = self.get_idea(id_or_prefix)?;
        let mut after = before.clone();
        if let Some(c) = patch.content {
            let clean = c.trim().to_string();
            if clean.is_empty() {
                return Err(VetroError::Validation("灵感内容不能为空".to_string()));
            }
            if clean.chars().count() > 600 {
                return Err(VetroError::Validation("灵感内容不能超过 600 字".to_string()));
            }
            after.content = clean;
        }
        if let Some(tags) = patch.tags {
            after.tags = tags
                .into_iter()
                .map(|t| t.trim().trim_start_matches('#').to_string())
                .filter(|t| !t.is_empty())
                .collect();
        }
        if let Some(p) = patch.pinned {
            after.pinned = p;
        }
        let now = now_ms();
        after.updated_at = now;
        let before_json = serde_json::to_string(&before)?;
        let after_json = serde_json::to_string(&after)?;
        let tx_id = new_id();
        let tx = self.conn.transaction()?;
        Self::upsert_idea_row(&tx, &after)?;
        let preview: String = after.content.chars().take(28).collect();
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "update",
            "idea",
            &after.id,
            &format!("更新灵感「{preview}」"),
            Some(before_json),
            Some(after_json),
            now,
        )?;
        tx.commit()?;
        Ok(after)
    }

    pub fn delete_idea(&mut self, id_or_prefix: &str, actor: &ActorContext) -> Result<Idea> {
        let before = self.get_idea(id_or_prefix)?;
        let now = now_ms();
        let mut after = before.clone();
        after.deleted_at = Some(now);
        after.updated_at = now;
        let before_json = serde_json::to_string(&before)?;
        let after_json = serde_json::to_string(&after)?;
        let tx_id = new_id();
        let tx = self.conn.transaction()?;
        Self::upsert_idea_row(&tx, &after)?;
        let preview: String = after.content.chars().take(28).collect();
        Self::write_audit(
            &tx,
            &tx_id,
            actor,
            "delete",
            "idea",
            &after.id,
            &format!("删除灵感「{preview}」"),
            Some(before_json),
            Some(after_json),
            now,
        )?;
        tx.commit()?;
        Ok(after)
    }

    /// Promote a fleeting idea into a real task (untimed short/long or time-bounded todo) and soft-delete the idea.
    pub fn promote_idea(
        &mut self,
        id_or_prefix: &str,
        target_kind: TimeKind,
        effort: Option<TaskEffort>,
        start_at: Option<i64>,
        due_at: Option<i64>,
        actor: &ActorContext,
    ) -> Result<Item> {
        let idea = self.get_idea(id_or_prefix)?;
        let title: String = idea.content.chars().take(220).collect();
        let created = self.create_item(
            CreateItemInput {
                title,
                time_kind: Some(target_kind),
                effort,
                tags: if idea.tags.is_empty() {
                    None
                } else {
                    Some(idea.tags.clone())
                },
                start_at,
                due_at,
                source: Some(SourceAnchor {
                    agent: idea.source_agent.clone(),
                    session_id: actor.session_id.clone(),
                    workspace: None,
                    project: None,
                }),
                ..Default::default()
            },
            actor,
        )?;
        let _ = self.delete_idea(&idea.id, actor)?;
        Ok(created)
    }

    // ---- Focus Timer Sessions ----
    pub fn start_focus(
        &mut self,
        item_id_or_prefix: Option<&str>,
        mode: &str,
        target_min: Option<i64>,
    ) -> Result<FocusSession> {
        let now = now_ms();
        // Close any lingering active focus session cleanly first
        self.conn.execute(
            "UPDATE focus_sessions
             SET ended_at = ?1, elapsed_sec = MAX(0, (?1 - started_at) / 1000)
             WHERE ended_at IS NULL",
            params![now],
        )?;
        let resolved_item = match item_id_or_prefix {
            Some(p) if !p.trim().is_empty() => Some(self.resolve_item_id(p)?),
            _ => None,
        };
        if let Some(ref iid) = resolved_item {
            self.conn.execute(
                "UPDATE items SET status = CASE WHEN status = 'pending' THEN 'in_progress' ELSE status END,
                 actual_start_at = COALESCE(actual_start_at, ?1), updated_at = ?1
                 WHERE id = ?2 AND deleted_at IS NULL",
                params![now, iid],
            )?;
        }
        let session = FocusSession {
            id: new_id(),
            item_id: resolved_item,
            occurrence_id: None,
            mode: if mode == "pomodoro" {
                "pomodoro".to_string()
            } else {
                "stopwatch".to_string()
            },
            target_min,
            started_at: now,
            ended_at: None,
            elapsed_sec: 0,
            completed: false,
            note: None,
        };
        self.conn.execute(
            "INSERT INTO focus_sessions(id, item_id, occurrence_id, mode, target_min, started_at, ended_at, elapsed_sec, completed, note)
             VALUES(?1,?2,?3,?4,?5,?6,NULL,0,0,NULL)",
            params![
                session.id,
                session.item_id,
                session.occurrence_id,
                session.mode,
                session.target_min,
                session.started_at,
            ],
        )?;
        Ok(session)
    }

    pub fn stop_focus(
        &mut self,
        completed: bool,
        note: Option<String>,
        override_elapsed_sec: Option<i64>,
    ) -> Result<Option<FocusSession>> {
        let active: Option<FocusSession> = self
            .conn
            .query_row(
                "SELECT * FROM focus_sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
                [],
                |r| {
                    Ok(FocusSession {
                        id: r.get("id")?,
                        item_id: r.get("item_id")?,
                        occurrence_id: r.get("occurrence_id")?,
                        mode: r.get("mode")?,
                        target_min: r.get("target_min")?,
                        started_at: r.get("started_at")?,
                        ended_at: r.get("ended_at")?,
                        elapsed_sec: r.get("elapsed_sec")?,
                        completed: r.get::<_, i64>("completed")? != 0,
                        note: r.get("note")?,
                    })
                },
            )
            .optional()?;
        let Some(mut s) = active else {
            return Ok(None);
        };
        let now = now_ms();
        let elapsed = override_elapsed_sec
            .unwrap_or_else(|| ((now - s.started_at) / 1000).max(0));
        s.ended_at = Some(now);
        s.elapsed_sec = elapsed;
        s.completed = completed;
        s.note = note.filter(|x| !x.trim().is_empty());
        self.conn.execute(
            "UPDATE focus_sessions SET ended_at = ?1, elapsed_sec = ?2, completed = ?3, note = ?4 WHERE id = ?5",
            params![s.ended_at, s.elapsed_sec, if completed { 1i64 } else { 0i64 }, s.note, s.id],
        )?;
        if let Some(ref iid) = s.item_id {
            self.conn.execute(
                "UPDATE items SET actual_end_at = ?1, updated_at = ?1 WHERE id = ?2",
                params![now, iid],
            )?;
        }
        Ok(Some(s))
    }

    pub fn get_active_focus(&self) -> Result<Option<FocusSession>> {
        Ok(self
            .conn
            .query_row(
                "SELECT * FROM focus_sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
                [],
                |r| {
                    Ok(FocusSession {
                        id: r.get("id")?,
                        item_id: r.get("item_id")?,
                        occurrence_id: r.get("occurrence_id")?,
                        mode: r.get("mode")?,
                        target_min: r.get("target_min")?,
                        started_at: r.get("started_at")?,
                        ended_at: r.get("ended_at")?,
                        elapsed_sec: r.get("elapsed_sec")?,
                        completed: r.get::<_, i64>("completed")? != 0,
                        note: r.get("note")?,
                    })
                },
            )
            .optional()?)
    }

    // ---- Audit Trail & Transactional Undo ----
    pub fn list_audit(&self, limit: usize) -> Result<Vec<AuditEntry>> {
        let cap = limit.clamp(1, 500) as i64;
        let mut stmt = self.conn.prepare(
            "SELECT tx_id, seq, actor, session_id, action, entity_type, entity_id, summary, undone, created_at
             FROM audit_log ORDER BY seq DESC LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![cap], |r| {
                Ok(AuditEntry {
                    tx_id: r.get("tx_id")?,
                    seq: r.get("seq")?,
                    actor: r.get("actor")?,
                    session_id: r.get("session_id")?,
                    action: r.get("action")?,
                    entity_type: r.get("entity_type")?,
                    entity_id: r.get("entity_id")?,
                    summary: r.get("summary")?,
                    undone: r.get::<_, i64>("undone")? != 0,
                    created_at: r.get("created_at")?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// Undo either a specific `tx_id` or the latest non-undone audit entry.
    #[allow(clippy::type_complexity)]
    pub fn undo(&mut self, tx_id_opt: Option<&str>) -> Result<AuditEntry> {
        let row: Option<(i64, String, String, Option<String>, String, String, String, String, Option<String>, i64)> =
            match tx_id_opt {
                Some(tid) => self
                    .conn
                    .query_row(
                        "SELECT seq, tx_id, actor, session_id, action, entity_type, entity_id, summary, before_json, created_at
                         FROM audit_log WHERE tx_id = ?1 AND undone = 0 ORDER BY seq DESC LIMIT 1",
                        params![tid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?)),
                    )
                    .optional()?,
                None => self
                    .conn
                    .query_row(
                        "SELECT seq, tx_id, actor, session_id, action, entity_type, entity_id, summary, before_json, created_at
                         FROM audit_log WHERE undone = 0 ORDER BY seq DESC LIMIT 1",
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?)),
                    )
                    .optional()?,
            };
        let Some((seq, tx_id, actor, session_id, action, entity_type, entity_id, summary, before_json, created_at)) = row else {
            return Err(VetroError::NothingToUndo);
        };
        let now = now_ms();
        let tx = self.conn.transaction()?;
        match entity_type.as_str() {
            "item" => {
                if let Some(bj) = before_json {
                    let mut restored: Item = serde_json::from_str(&bj)?;
                    // Bump version monotonically so sync never regresses
                    let cur_ver: i64 = tx
                        .query_row(
                            "SELECT COALESCE(version, 0) FROM items WHERE id = ?1",
                            params![restored.id],
                            |r| r.get(0),
                        )
                        .optional()?
                        .unwrap_or(restored.version);
                    restored.version = cur_ver + 1;
                    restored.updated_at = now;
                    Self::upsert_item_row(&tx, &restored)?;
                    let payload = serde_json::to_string(&restored)?;
                    Self::write_outbox(&tx, "item", &restored.id, "upsert", restored.version, &payload, now)?;
                } else {
                    // Undo a `create` -> soft-delete tombstone
                    tx.execute(
                        "UPDATE items SET deleted_at = ?1, version = version + 1, updated_at = ?1 WHERE id = ?2",
                        params![now, entity_id],
                    )?;
                }
            }
            "daily_occurrence" => {
                if let Some(bj) = before_json {
                    let mut restored: DailyOccurrence = serde_json::from_str(&bj)?;
                    restored.version += 1;
                    restored.updated_at = now;
                    Self::upsert_occ_row(&tx, &restored)?;
                } else {
                    tx.execute("DELETE FROM daily_occurrences WHERE id = ?1", params![entity_id])?;
                }
            }
            "idea" => {
                if let Some(bj) = before_json {
                    let mut restored: Idea = serde_json::from_str(&bj)?;
                    restored.updated_at = now;
                    Self::upsert_idea_row(&tx, &restored)?;
                } else {
                    tx.execute(
                        "UPDATE ideas SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
                        params![now, entity_id],
                    )?;
                }
            }
            _ => {}
        }
        tx.execute("UPDATE audit_log SET undone = 1 WHERE seq = ?1", params![seq])?;
        tx.commit()?;

        Ok(AuditEntry {
            tx_id,
            seq,
            actor,
            session_id,
            action,
            entity_type,
            entity_id,
            summary,
            undone: true,
            created_at,
        })
    }

    // ---- Deterministic Hard-Coded Analytics Engine ----
    pub fn analytics(&self, range_days: i64, at_ms: Option<i64>) -> Result<AnalyticsReport> {
        let range = range_days.clamp(1, 365);
        let now = at_ms.unwrap_or_else(now_ms);
        let settings = self.get_settings()?;
        let logical_today =
            logical_date_for_ms(now, settings.rollover_hour, settings.rollover_minute);
        let today_d = parse_date(&logical_today).unwrap_or_else(|| Local::now().date_naive());
        let start_d = today_d - Duration::days(range - 1);
        let start_str = start_d.format("%Y-%m-%d").to_string();
        let heatmap_start_d = today_d - Duration::days(range.max(90) - 1);
        let heatmap_start_str = heatmap_start_d.format("%Y-%m-%d").to_string();
        let cutoff_ms = now - range * 86_400_000;

        let items = self.list_items(true)?;
        let mut total_items = 0i64;
        let mut completed_items = 0i64;
        let mut overdue_items = 0i64;
        let mut ongoing_items = 0i64;

        let mut planned_sum = 0.0f64;
        let mut planned_cnt = 0i64;
        let mut actual_sum = 0.0f64;
        let mut actual_cnt = 0i64;
        let mut proc_sum = 0.0f64;
        let mut proc_cnt = 0i64;

        let mut by_agent: BTreeMap<String, (i64, i64, i64)> = BTreeMap::new();
        let mut by_tag: BTreeMap<String, (i64, i64, i64)> = BTreeMap::new();
        let mut by_weekday: BTreeMap<String, (i64, i64, i64)> = BTreeMap::new();
        let wd_labels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
        for l in wd_labels {
            by_weekday.insert(l.to_string(), (0, 0, 0));
        }
        let mut by_hour: BTreeMap<String, (i64, i64, i64)> = BTreeMap::new();
        for h in 0..24 {
            by_hour.insert(format!("{h:02}:00"), (0, 0, 0));
        }
        let mut skip_reasons: BTreeMap<String, i64> = BTreeMap::new();
        let mut heat: BTreeMap<String, (i64, i64, i64, i64)> = BTreeMap::new();

        // Populate heatmap date skeleton
        let mut cur_d = heatmap_start_d;
        while cur_d <= today_d {
            heat.insert(cur_d.format("%Y-%m-%d").to_string(), (0, 0, 0, 0));
            cur_d += Duration::days(1);
        }

        for it in &items {
            if !it.is_daily
                && it.time_kind == TimeKind::Untimed
                && it.effort == TaskEffort::Long
                && !matches!(it.status, ItemStatus::Completed | ItemStatus::Archived)
            {
                ongoing_items += 1;
            }
            if it.status == ItemStatus::Overdue {
                overdue_items += 1;
            }
            if it.is_daily {
                continue;
            }
            let ref_ts = it.completed_at.or(it.start_at).or(it.due_at).unwrap_or(it.created_at);
            if ref_ts >= cutoff_ms {
                total_items += 1;
                let is_done = it.status == ItemStatus::Completed;
                if is_done {
                    completed_items += 1;
                }
                let mins = match (it.actual_start_at, it.actual_end_at) {
                    (Some(s), Some(e)) if e > s => (e - s) / 60_000,
                    _ => it.planned_min.unwrap_or(0),
                };
                let ae = by_agent.entry(it.source.agent.clone()).or_default();
                ae.0 += 1;
                if is_done {
                    ae.1 += 1;
                }
                ae.2 += mins;

                for tag in &it.tags {
                    let te = by_tag.entry(tag.clone()).or_default();
                    te.0 += 1;
                    if is_done {
                        te.1 += 1;
                    }
                    te.2 += mins;
                }
                if let Some(pm) = it.planned_min {
                    planned_sum += pm as f64;
                    planned_cnt += 1;
                }
                if let (Some(s), Some(e)) = (it.actual_start_at, it.actual_end_at) {
                    if e > s {
                        actual_sum += (e - s) as f64 / 60_000.0;
                        actual_cnt += 1;
                    }
                }
                if let (Some(comp), Some(due)) = (it.completed_at, it.due_at) {
                    proc_sum += (comp - due) as f64 / 60_000.0;
                    proc_cnt += 1;
                }
                if it.status == ItemStatus::Skipped {
                    let r = it.skip_reason.clone().unwrap_or_else(|| "未填原因".to_string());
                    *skip_reasons.entry(r).or_default() += 1;
                }
                if let Some(comp) = it.completed_at {
                    let ldt = chrono::DateTime::<Utc>::from_timestamp_millis(comp)
                        .unwrap_or_else(Utc::now)
                        .with_timezone(&Local);
                    let wd = wd_labels[ldt.weekday().num_days_from_monday() as usize];
                    let we = by_weekday.entry(wd.to_string()).or_default();
                    we.0 += 1;
                    we.1 += 1;
                    we.2 += mins;
                    let hk = format!("{:02}:00", ldt.hour());
                    let he = by_hour.entry(hk).or_default();
                    he.0 += 1;
                    he.1 += 1;
                    he.2 += mins;
                }
            }
            if let Some(comp) = it.completed_at {
                let ld = logical_date_for_ms(comp, settings.rollover_hour, settings.rollover_minute);
                if let Some(he) = heat.get_mut(&ld) {
                    he.0 += 1;
                }
            }
        }

        // Daily occurrences in range & heatmap
        let occs_heat = self.list_occurrences_range(&heatmap_start_str, &logical_today)?;
        let mut daily_total = 0i64;
        let mut daily_done = 0i64;
        for o in &occs_heat {
            if let Some(he) = heat.get_mut(&o.logical_date) {
                match o.status {
                    ItemStatus::Completed => he.0 += 1,
                    ItemStatus::Missed | ItemStatus::Unsettled => he.1 += 1,
                    ItemStatus::Skipped => he.2 += 1,
                    _ => {}
                }
            }
            if o.logical_date >= start_str && o.logical_date <= logical_today {
                if matches!(
                    o.status,
                    ItemStatus::Completed | ItemStatus::Missed | ItemStatus::Unsettled | ItemStatus::Pending | ItemStatus::InProgress
                ) {
                    daily_total += 1;
                    if o.status == ItemStatus::Completed {
                        daily_done += 1;
                    }
                }
                if o.status == ItemStatus::Skipped {
                    let r = o.skip_reason.clone().unwrap_or_else(|| "未填原因".to_string());
                    *skip_reasons.entry(r).or_default() += 1;
                }
                if o.status == ItemStatus::Completed {
                    if let Some(d) = parse_date(&o.logical_date) {
                        let wd = wd_labels[d.weekday().num_days_from_monday() as usize];
                        let we = by_weekday.entry(wd.to_string()).or_default();
                        we.0 += 1;
                        we.1 += 1;
                    }
                }
            }
        }

        // Focus sessions
        let mut fstmt = self.conn.prepare(
            "SELECT started_at, elapsed_sec FROM focus_sessions WHERE started_at >= ?1",
        )?;
        let heat_cutoff = Local
            .from_local_datetime(&heatmap_start_d.and_hms_opt(0, 0, 0).unwrap())
            .earliest()
            .map(|d| d.timestamp_millis())
            .unwrap_or(0);
        let frows: Vec<(i64, i64)> = fstmt
            .query_map(params![heat_cutoff], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut total_focus_sec = 0i64;
        for (st, sec) in frows {
            let ld = logical_date_for_ms(st, settings.rollover_hour, settings.rollover_minute);
            if let Some(he) = heat.get_mut(&ld) {
                he.3 += sec / 60;
            }
            if st >= cutoff_ms {
                total_focus_sec += sec;
            }
        }

        let mut best_active_streak = 0i64;
        for it in items.iter().filter(|i| i.is_daily) {
            let (cur, _best) = self.compute_streaks(&it.id, &logical_today)?;
            if cur > best_active_streak {
                best_active_streak = cur;
            }
        }

        let to_buckets = |m: BTreeMap<String, (i64, i64, i64)>| -> Vec<CountBucket> {
            m.into_iter()
                .map(|(key, (count, completed, minutes))| CountBucket {
                    key,
                    count,
                    completed,
                    minutes,
                })
                .collect()
        };
        let ordered_wd = wd_labels
            .iter()
            .map(|l| {
                let (c, d, m) = by_weekday.get(*l).copied().unwrap_or_default();
                CountBucket {
                    key: (*l).to_string(),
                    count: c,
                    completed: d,
                    minutes: m,
                }
            })
            .collect();

        let daily_completion_rate = if daily_total > 0 {
            ((daily_done as f64 / daily_total as f64) * 1000.0).round() / 10.0
        } else {
            0.0
        };

        Ok(AnalyticsReport {
            range_days: range,
            generated_at: now,
            logical_today,
            total_items,
            completed_items,
            overdue_items,
            ongoing_items,
            daily_completion_rate,
            total_focus_min: total_focus_sec / 60,
            avg_planned_min: if planned_cnt > 0 {
                ((planned_sum / planned_cnt as f64) * 10.0).round() / 10.0
            } else {
                0.0
            },
            avg_actual_min: if actual_cnt > 0 {
                ((actual_sum / actual_cnt as f64) * 10.0).round() / 10.0
            } else {
                0.0
            },
            avg_procrastination_min: if proc_cnt > 0 {
                ((proc_sum / proc_cnt as f64) * 10.0).round() / 10.0
            } else {
                0.0
            },
            best_active_streak,
            heatmap: heat
                .into_iter()
                .map(|(date, (completed, missed, skipped, focus_min))| HeatmapDay {
                    date,
                    completed,
                    missed,
                    skipped,
                    focus_min,
                })
                .collect(),
            by_agent: to_buckets(by_agent),
            by_tag: to_buckets(by_tag),
            by_weekday: ordered_wd,
            by_hour: to_buckets(by_hour),
            skip_reasons: skip_reasons
                .into_iter()
                .map(|(key, count)| CountBucket {
                    key,
                    count,
                    completed: 0,
                    minutes: 0,
                })
                .collect(),
        })
    }

    pub fn mark_reminder_dispatched(&mut self, key: &str) -> Result<bool> {
        let changed = self.conn.execute(
            "INSERT OR IGNORE INTO reminder_dispatches(key, dispatched_at) VALUES(?1, ?2)",
            params![key, now_ms()],
        )?;
        Ok(changed > 0)
    }

    /// Remove ONLY items tagged with `"demo"` along with their occurrences, focus sessions,
    /// audit rows, and outbox rows. Never touches real user items.
    pub fn clear_demo_data(&mut self) -> Result<usize> {
        let mut stmt = self.conn.prepare("SELECT id, tags_json FROM items")?;
        let demo_ids: Vec<String> = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .filter_map(|(id, tags_json)| {
                let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                if tags.iter().any(|t| t.eq_ignore_ascii_case("demo")) {
                    Some(id)
                } else {
                    None
                }
            })
            .collect();
        drop(stmt);

        let tx = self.conn.transaction()?;
        let mut occ_ids: Vec<String> = Vec::new();
        {
            let mut ostmt = tx.prepare("SELECT id FROM daily_occurrences WHERE item_id = ?1")?;
            for iid in &demo_ids {
                let rows = ostmt
                    .query_map(params![iid], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                occ_ids.extend(rows);
            }
        }

        for oid in &occ_ids {
            tx.execute("DELETE FROM audit_log WHERE entity_id = ?1", params![oid])?;
            tx.execute("DELETE FROM sync_outbox WHERE entity_id = ?1", params![oid])?;
        }
        for iid in &demo_ids {
            tx.execute("DELETE FROM focus_sessions WHERE item_id = ?1", params![iid])?;
            tx.execute("DELETE FROM audit_log WHERE entity_id = ?1", params![iid])?;
            tx.execute("DELETE FROM sync_outbox WHERE entity_id = ?1", params![iid])?;
            tx.execute(
                "DELETE FROM reminder_dispatches WHERE key LIKE ?1 OR key LIKE ?2",
                params![format!("lead:{iid}:%"), format!("due:{iid}:%")],
            )?;
            tx.execute("DELETE FROM daily_occurrences WHERE item_id = ?1", params![iid])?;
            tx.execute("DELETE FROM items WHERE id = ?1", params![iid])?;
        }
        // Clean any orphaned demo focus sessions / demo audit entries / demo ideas
        tx.execute("DELETE FROM focus_sessions WHERE note LIKE '[demo]%'", [])?;
        tx.execute("DELETE FROM audit_log WHERE session_id LIKE 'demo-%'", [])?;
        tx.execute("DELETE FROM ideas WHERE tags_json LIKE '%\"demo\"%'", [])?;
        tx.commit()?;
        Ok(demo_ids.len())
    }

    /// Idempotently populate realistic Chinese AI-workbench demo items covering all 4 time models,
    /// 4 daily habits with 14 days of occurrences (including yesterday `unsettled` rows),
    /// completed focus sessions, and AI audit entries. Every item carries tag `"demo"`.
    pub fn seed_demo_data(&mut self) -> Result<DemoSeedResult> {
        let cleared_previous = self.clear_demo_data()?;
        let now = now_ms();
        let settings = self.get_settings()?;
        let logical_today =
            logical_date_for_ms(now, settings.rollover_hour, settings.rollover_minute);
        let today_d = parse_date(&logical_today).unwrap_or_else(|| Local::now().date_naive());
        let today_wd = today_d.weekday().num_days_from_monday() as i64;
        let monday_d = today_d - Duration::days(today_wd);
        let clamp_wd = |offset: i64| (today_wd + offset).clamp(0, 6);

        let local_ms = |date: NaiveDate, h: u32, m: u32| -> i64 {
            let naive = date.and_hms_opt(h, m, 0).unwrap_or_else(|| date.and_hms_opt(9, 0, 0).unwrap());
            Local
                .from_local_datetime(&naive)
                .earliest()
                .map(|dt| dt.timestamp_millis())
                .unwrap_or(now)
        };
        let week_slot = |wd_idx: i64, h: u32, m: u32| -> i64 {
            local_ms(monday_d + Duration::days(wd_idx), h, m)
        };
        let dev_id = self.device_id.clone();

        let make_item = |title: &str,
                         time_kind: TimeKind,
                         effort: TaskEffort,
                         status: ItemStatus,
                         priority: Priority,
                         color_tag: &str,
                         extra_tags: &[&str],
                         agent: &str,
                         session: Option<&str>,
                         project: Option<&str>|
         -> Item {
            let mut tags = Vec::with_capacity(extra_tags.len() + 1);
            tags.push("demo".to_string());
            for t in extra_tags {
                tags.push((*t).to_string());
            }
            Item {
                id: new_id(),
                title: title.to_string(),
                time_kind,
                effort,
                status,
                priority,
                color_tag: color_tag.to_string(),
                tags,
                start_at: None,
                end_at: None,
                due_at: None,
                planned_min: None,
                actual_start_at: None,
                actual_end_at: None,
                completed_at: None,
                completion_note: None,
                skip_reason: None,
                is_daily: false,
                recurrence: None,
                reminder_tier: ReminderTier::Bubble,
                remind_before_min: 15,
                source: SourceAnchor {
                    agent: agent.to_string(),
                    session_id: session.map(|s| s.to_string()),
                    workspace: None,
                    project: project.map(|s| s.to_string()),
                },
                has_detail: false,
                playbook: None,
                version: 1,
                device_id: dev_id.clone(),
                created_at: now - 3_600_000,
                updated_at: now - 1_800_000,
                deleted_at: None,
            }
        };

        let mut items: Vec<Item> = Vec::with_capacity(20);

        // 1-2: Untimed Long tasks
        let mut og1 = make_item(
            "护照办理与出入境预约跟进",
            TimeKind::Untimed,
            TaskEffort::Long,
            ItemStatus::InProgress,
            Priority::High,
            "violet",
            &["life", "travel"],
            "gemini",
            Some("demo-travel-09"),
            Some("个人证件"),
        );
        og1.start_at = Some(now - 3 * 86_400_000);
        og1.actual_start_at = Some(now - 3 * 86_400_000);
        og1.created_at = now - 3 * 86_400_000;
        og1.has_detail = true;
        og1.playbook = Some(ActionPlaybook {
            summary_md: "提前在出入境小程序预约工作日早间号源，现场拍照与指纹采集约 20 分钟完成。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "准备有效期 6 个月以上身份证原件".into(), done: true },
                ChecklistStep { id: new_id(), text: "移民局 12367 小程序预约出入境大厅时段".into(), done: true },
                ChecklistStep { id: new_id(), text: "现场办理并缴费，选择 EMS 邮寄到家".into(), done: false },
                ChecklistStep { id: new_id(), text: "拿到受理单号后回填到备注给 AI".into(), done: false },
            ],
            links: vec![AnchorLink { label: "国家移民管理局政务平台".into(), url: "https://s.nia.gov.cn".into() }],
            local_paths: vec![],
            copy_snippets: vec![CopySnippet { label: "回填模板".into(), content: "已预约出入境大厅 09:30，受理单号：".into() }],
            cost_note: Some("¥120 工本费 + ¥18 邮寄".into()),
            materials: vec!["身份证原件".into(), "深色有领上衣".into()],
        });
        let og1_id = og1.id.clone();
        items.push(og1);

        let mut og2 = make_item(
            "云服务 OAuth2 沙箱密钥审核",
            TimeKind::Untimed,
            TaskEffort::Long,
            ItemStatus::Pending,
            Priority::Normal,
            "amber",
            &["backend", "oauth"],
            "claude",
            Some("demo-api-sprint1"),
            Some("SyncService"),
        );
        og2.start_at = Some(now - 86_400_000);
        og2.created_at = now - 86_400_000;
        og2.has_detail = true;
        og2.playbook = Some(ActionPlaybook {
            summary_md: "申请开发者沙箱获取 OAuth2 测试凭据，写入本地 `.env` 供联调。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "登录开发者控制台创建 OAuth2 测试应用".into(), done: true },
                ChecklistStep { id: new_id(), text: "配置回调 URI 并勾选只读同步权限".into(), done: false },
                ChecklistStep { id: new_id(), text: "记录凭据存放路径至完成备注（勿贴明文）".into(), done: false },
            ],
            links: vec![AnchorLink { label: "OAuth2 开发者文档".into(), url: "https://oauth.net/2/".into() }],
            local_paths: vec![],
            copy_snippets: vec![CopySnippet { label: "本地回调 URI".into(), content: "http://127.0.0.1:3000/api/oauth/callback".into() }],
            cost_note: Some("免费（开发者沙箱）".into()),
            materials: vec!["开发者邮箱".into()],
        });
        items.push(og2);

        // 3-6: Completed & Active Todo items (time-bounded)
        let mut f1 = make_item(
            "英语精听与影子跟读",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::Normal,
            "glacier",
            &["english"],
            "manual",
            None,
            None,
        );
        f1.start_at = Some(local_ms(today_d, 8, 30));
        f1.due_at = Some(local_ms(today_d, 9, 30));
        f1.planned_min = Some(45);
        f1.actual_start_at = Some(local_ms(today_d, 8, 32));
        f1.actual_end_at = Some(local_ms(today_d, 9, 14));
        f1.completed_at = Some(local_ms(today_d, 9, 14));
        f1.completion_note = Some("完成 1 集无字幕精听，生词已整理导入 Anki。".into());
        let f1_id = f1.id.clone();
        items.push(f1);

        let mut f2 = make_item(
            "核对核心数据库并发测试",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::High,
            "sapphire",
            &["rust", "vetrobox"],
            "deepseek",
            Some("demo-ds-core-02"),
            Some("VetroBox"),
        );
        f2.start_at = Some(local_ms(today_d, 10, 0));
        f2.due_at = Some(local_ms(today_d, 12, 15));
        f2.planned_min = Some(120);
        f2.actual_start_at = Some(local_ms(today_d, 10, 4));
        f2.actual_end_at = Some(local_ms(today_d, 11, 52));
        f2.completed_at = Some(local_ms(today_d, 11, 52));
        f2.completion_note = Some("SQLite WAL 6 线程并发写 + 03:00 边界 + Undo 全绿。".into());
        f2.has_detail = true;
        f2.playbook = Some(ActionPlaybook {
            summary_md: "验证 02:59:59 与 03:00:00 逻辑日切换、幂等打卡、前缀通配符注入拦截与多线程 WAL 写入。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "运行 cargo test -p vetrobox-core".into(), done: true },
                ChecklistStep { id: new_id(), text: "检查 ICS 折叠与中文标题反转义".into(), done: true },
            ],
            links: vec![],
            local_paths: vec![],
            copy_snippets: vec![CopySnippet { label: "运行全量单测".into(), content: "cargo test --workspace".into() }],
            cost_note: None,
            materials: vec![],
        });
        let f2_id = f2.id.clone();
        items.push(f2);

        let mut f3 = make_item(
            "Webhook 幂等队列与超时复核",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::High,
            "amber",
            &["backend", "queue"],
            "claude",
            Some("demo-api-review-18"),
            Some("SyncService"),
        );
        f3.start_at = Some(now - 90 * 60_000);
        f3.due_at = Some(now + 3 * 3_600_000);
        f3.planned_min = Some(90);
        f3.reminder_tier = ReminderTier::PortraitCard;
        f3.has_detail = true;
        f3.playbook = Some(ActionPlaybook {
            summary_md: "抽查 FIFO 幂等锁与 40 秒超时兜底逻辑，确认推送前无残留调试日志。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "核对 HMAC 验签失败返回 401".into(), done: true },
                ChecklistStep { id: new_id(), text: "复核并发重放幂等键去重".into(), done: false },
                ChecklistStep { id: new_id(), text: "确认提交记录干净后推送远端".into(), done: false },
            ],
            links: vec![],
            local_paths: vec![],
            copy_snippets: vec![CopySnippet { label: "查看待推送提交".into(), content: "git log origin/main..HEAD --oneline".into() }],
            cost_note: None,
            materials: vec![],
        });
        items.push(f3);

        let mut op1 = make_item(
            "周度技术复盘与下周排期",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::High,
            "sapphire",
            &["review", "vetrobox"],
            "gemini",
            Some("demo-vb-ui-01"),
            Some("VetroBox"),
        );
        // Future start (upcoming)
        op1.start_at = Some(now + 2 * 3_600_000);
        op1.due_at = Some(now + 4 * 3_600_000);
        op1.planned_min = Some(120);
        op1.has_detail = true;
        op1.playbook = Some(ActionPlaybook {
            summary_md: "整理本周核心产出、排查下周阻塞项并更新里程碑排期。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "拉取本周完成与专注时长汇总".into(), done: true },
                ChecklistStep { id: new_id(), text: "确认下周核心优先级".into(), done: false },
            ],
            links: vec![],
            local_paths: vec![],
            copy_snippets: vec![],
            cost_note: None,
            materials: vec![],
        });
        let op1_id = op1.id.clone();
        items.push(op1);

        // 7-10: Neighboring week blocks (completed & upcoming)
        let d_m2 = if today_wd >= 2 { clamp_wd(-2) } else { 4 };
        let mut w1 = make_item(
            "架构设计评审与技术债清点",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::Normal,
            "amethyst",
            &["arch"],
            "gpt",
            Some("demo-arch-03"),
            Some("架构"),
        );
        w1.start_at = Some(week_slot(d_m2, 10, 0));
        w1.due_at = Some(week_slot(d_m2, 11, 30));
        w1.planned_min = Some(90);
        w1.actual_start_at = Some(week_slot(d_m2, 10, 0));
        w1.actual_end_at = Some(week_slot(d_m2, 11, 20));
        w1.completed_at = Some(local_ms(today_d - Duration::days(2), 11, 20));
        let w1_id = w1.id.clone();
        items.push(w1);

        let d_m1 = if today_wd >= 1 { clamp_wd(-1) } else { 5 };
        let mut w2 = make_item(
            "力量训练 · 上肢推拉",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::Normal,
            "glacier",
            &["health"],
            "manual",
            None,
            None,
        );
        w2.start_at = Some(week_slot(d_m1, 18, 0));
        w2.due_at = Some(week_slot(d_m1, 19, 15));
        w2.planned_min = Some(75);
        w2.actual_start_at = Some(week_slot(d_m1, 18, 5));
        w2.actual_end_at = Some(week_slot(d_m1, 19, 12));
        w2.completed_at = Some(local_ms(today_d - Duration::days(1), 19, 12));
        items.push(w2);

        let mut w3 = make_item(
            "录制 VetroBox 开源演示短片脚本",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Normal,
            "violet",
            &["whitebox", "video"],
            "gemini",
            Some("demo-wb-video"),
            Some("WhiteBox"),
        );
        w3.start_at = Some(local_ms(today_d + Duration::days(1), 13, 30));
        w3.due_at = Some(local_ms(today_d + Duration::days(1), 15, 0));
        w3.planned_min = Some(90);
        items.push(w3);

        let mut w4 = make_item(
            "后端工程师一面（线上会议）",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::High,
            "amethyst",
            &["interview"],
            "gpt",
            Some("demo-review-01"),
            Some("面试"),
        );
        w4.start_at = Some(local_ms(today_d + Duration::days(2), 10, 0));
        w4.due_at = Some(local_ms(today_d + Duration::days(2), 11, 0));
        w4.planned_min = Some(60);
        items.push(w4);

        let d_alt1 = if today_wd == 0 { 3 } else { 0 };
        let mut w5 = make_item(
            "Pond 浏览器桥接回归核验",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::Normal,
            "sapphire",
            &["pond", "rust"],
            "deepseek",
            Some("demo-pond-reg"),
            Some("Pond"),
        );
        w5.start_at = Some(week_slot(d_alt1, 15, 0));
        w5.due_at = Some(week_slot(d_alt1, 16, 30));
        w5.planned_min = Some(90);
        w5.actual_start_at = Some(week_slot(d_alt1, 15, 0));
        w5.actual_end_at = Some(week_slot(d_alt1, 16, 18));
        w5.completed_at = Some(local_ms(today_d - Duration::days(3), 16, 18));
        items.push(w5);

        // 12-14: Started deadline todos (incl. overdue)
        let mut ib1 = make_item(
            "续费个人域名与 DNS 解析核对",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Critical,
            "amber",
            &["infra", "dns"],
            "claude",
            Some("demo-infra-ops-04"),
            Some("基础设施"),
        );
        ib1.start_at = Some(now - 2 * 3_600_000);
        ib1.due_at = Some(now + 20 * 3_600_000);
        ib1.planned_min = Some(20);
        ib1.reminder_tier = ReminderTier::PortraitCard;
        ib1.remind_before_min = 60;
        ib1.has_detail = true;
        ib1.playbook = Some(ActionPlaybook {
            summary_md: "主域名即将到期，登录注册商完成 1 年续费并确认 Cloudflare HTTPS 证书自动签发正常。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "登录域名注册商检查到期时间".into(), done: false },
                ChecklistStep { id: new_id(), text: "完成年度续费并关闭多余增值项".into(), done: false },
                ChecklistStep { id: new_id(), text: "确认 A / CNAME 解析与 TLS 证书有效".into(), done: false },
            ],
            links: vec![AnchorLink { label: "Cloudflare Dashboard".into(), url: "https://dash.cloudflare.com".into() }],
            local_paths: vec![],
            copy_snippets: vec![],
            cost_note: Some("约 $10 / 年".into()),
            materials: vec!["注册商账号".into(), "两步验证器".into()],
        });
        let ib1_id = ib1.id.clone();
        items.push(ib1);

        let mut ib2 = make_item(
            "检查测试环境 TLS 证书自动续期",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Overdue,
            Priority::High,
            "sapphire",
            &["infra", "ops"],
            "deepseek",
            Some("demo-ops-cert-11"),
            Some("运维巡检"),
        );
        ib2.start_at = Some(now - 24 * 3_600_000);
        ib2.due_at = Some(now - 5 * 3_600_000);
        ib2.planned_min = Some(10);
        ib2.remind_before_min = 30;
        ib2.created_at = now - 28 * 3_600_000;
        ib2.has_detail = true;
        ib2.playbook = Some(ActionPlaybook {
            summary_md: "确认 Caddy / Certbot 定时续期任务正常触发，避免测试站点证书过期导致回调失败。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "核对证书剩余天数 >= 30 天".into(), done: false },
                ChecklistStep { id: new_id(), text: "检查 443 端口与自动跳转规则".into(), done: true },
            ],
            links: vec![],
            local_paths: vec![],
            copy_snippets: vec![],
            cost_note: Some("免费（Let's Encrypt）".into()),
            materials: vec![],
        });
        items.push(ib2);

        let mut ib3 = make_item(
            "补齐开源仓库英文 README 截图",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Normal,
            "amethyst",
            &["docs", "whitebox"],
            "gpt",
            Some("demo-docs-en-07"),
            Some("VetroBox"),
        );
        ib3.start_at = Some(now - 6 * 3_600_000);
        ib3.due_at = Some(now + 3 * 86_400_000);
        ib3.planned_min = Some(30);
        let ib3_id = ib3.id.clone();
        items.push(ib3);

        // Untimed Short tasks (errands / quick reads)
        let mut ib4 = make_item(
            "选购人体工学椅腰靠垫",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Low,
            "glacier",
            &["life"],
            "manual",
            None,
            None,
        );
        ib4.reminder_tier = ReminderTier::None;
        ib4.remind_before_min = 0;
        items.push(ib4);

        let mut ib5 = make_item(
            "看那篇 SQLite WAL 并发锁剖析文章",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Low,
            "glacier",
            &["reading"],
            "manual",
            None,
            None,
        );
        ib5.reminder_tier = ReminderTier::None;
        ib5.remind_before_min = 0;
        items.push(ib5);

        // 16-19: 4 daily recurring tasks (timed sorted by rollover offset + 1 untimed)
        let mut dm1 = make_item(
            "英语听力冲刺 30 分钟",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::High,
            "sapphire",
            &["english", "daily"],
            "manual",
            None,
            None,
        );
        dm1.is_daily = true;
        dm1.planned_min = Some(30);
        dm1.recurrence = Some(RecurrenceRule {
            weekday_mask: 127,
            start_hhmm: Some("08:00".into()),
            duration_min: Some(30),
        });
        dm1.created_at = now - 20 * 86_400_000;
        dm1.has_detail = true;
        dm1.playbook = Some(ActionPlaybook {
            summary_md: "先无字幕盲听 15 分钟记关键词，再精听跟读连读弱读段落 15 分钟。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "盲听 15 分钟记关键词".into(), done: false },
                ChecklistStep { id: new_id(), text: "跟读难句段落 15 分钟".into(), done: false },
            ],
            ..Default::default()
        });

        let mut dm2 = make_item(
            "整理当日未完成待办",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Normal,
            "violet",
            &["workflow", "daily"],
            "gemini",
            Some("demo-daily-wf"),
            None,
        );
        dm2.is_daily = true;
        dm2.planned_min = Some(15);
        dm2.recurrence = Some(RecurrenceRule {
            weekday_mask: 127,
            start_hhmm: Some("21:30".into()),
            duration_min: Some(15),
        });
        dm2.created_at = now - 16 * 86_400_000;

        let mut dm3 = make_item(
            "颈椎拉伸与饮水 2L 打卡",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Normal,
            "glacier",
            &["health", "daily"],
            "manual",
            None,
            None,
        );
        dm3.is_daily = true;
        dm3.planned_min = Some(10);
        dm3.recurrence = Some(RecurrenceRule {
            weekday_mask: 127,
            start_hhmm: None,
            duration_min: Some(10),
        });
        dm3.created_at = now - 24 * 86_400_000;

        let mut dm4 = make_item(
            "GitHub / AI 行业动态速览",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Low,
            "amber",
            &["reading", "daily"],
            "claude",
            Some("demo-daily-read"),
            None,
        );
        dm4.is_daily = true;
        dm4.planned_min = Some(20);
        dm4.reminder_tier = ReminderTier::None;
        dm4.recurrence = Some(RecurrenceRule {
            weekday_mask: 127,
            start_hhmm: Some("12:30".into()),
            duration_min: Some(20),
        });
        dm4.created_at = now - 14 * 86_400_000;

        let daily_ids = [dm1.id.clone(), dm2.id.clone(), dm3.id.clone(), dm4.id.clone()];
        items.push(dm1);
        items.push(dm2);
        items.push(dm3);
        items.push(dm4);

        let items_created = items.len();
        let mut occurrences_created = 0usize;

        let tx = self.conn.transaction()?;
        for it in &items {
            Self::upsert_item_row(&tx, it)?;
        }

        // 14 days of realistic past occurrences (13 days ago .. logical_today)
        for d_off in (0..=13i64).rev() {
            let d = today_d - Duration::days(d_off);
            let ds = d.format("%Y-%m-%d").to_string();
            let day_done_ms = local_ms(d, 10, 15);
            let day_settle_ms = local_ms(d, 22, 0);
            for (idx, did) in daily_ids.iter().enumerate() {
                let (st, reason): (ItemStatus, Option<String>) = if d_off == 0 {
                    if idx == 0 {
                        (ItemStatus::Completed, None)
                    } else {
                        (ItemStatus::Pending, None)
                    }
                } else if d_off == 1 && (idx == 1 || idx == 2) {
                    // 2 yesterday unsettled rows so the 03:00 rollover triage pill shines!
                    (ItemStatus::Unsettled, None)
                } else if (d_off + (idx as i64) * 3) % 7 == 0 && idx != 0 {
                    let r = match idx {
                        1 => "临时加班",
                        2 => "外出安排",
                        _ => "优先级调整",
                    };
                    (ItemStatus::Skipped, Some(r.to_string()))
                } else if d_off == 9 && idx == 3 {
                    (ItemStatus::Missed, None)
                } else {
                    (ItemStatus::Completed, None)
                };

                let occ = DailyOccurrence {
                    id: new_id(),
                    item_id: did.clone(),
                    logical_date: ds.clone(),
                    status: st,
                    actual_start_at: if st == ItemStatus::Completed { Some(day_done_ms - 1_500_000) } else { None },
                    actual_end_at: if st == ItemStatus::Completed { Some(day_done_ms) } else { None },
                    completed_at: if st == ItemStatus::Completed { Some(day_done_ms) } else { None },
                    completion_note: None,
                    skip_reason: reason,
                    settled_at: if matches!(st, ItemStatus::Pending | ItemStatus::Unsettled) {
                        None
                    } else {
                        Some(day_settle_ms)
                    },
                    version: 1,
                    updated_at: day_settle_ms.min(now),
                };
                Self::upsert_occ_row(&tx, &occ)?;
                occurrences_created += 1;
            }
        }

        // 4 completed focus sessions across recent days (tagged with "[demo]" note)
        let focus_specs: Vec<(String, i64, i64, &str)> = vec![
            (f1_id, local_ms(today_d, 8, 32), 42 * 60, "[demo] 英语精听"),
            (f2_id.clone(), local_ms(today_d, 10, 4), 108 * 60, "[demo] 数据库并发单测"),
            (w1_id, local_ms(today_d - Duration::days(2), 10, 0), 80 * 60, "[demo] 架构设计评审"),
            (op1_id.clone(), local_ms(today_d - Duration::days(1), 15, 0), 55 * 60, "[demo] 界面细节调整"),
        ];
        for (iid, started, elapsed_sec, note) in &focus_specs {
            let ended = started + elapsed_sec * 1000;
            tx.execute(
                "INSERT INTO focus_sessions(id, item_id, occurrence_id, mode, target_min, started_at, ended_at, elapsed_sec, completed, note)
                 VALUES(?1, ?2, NULL, 'stopwatch', NULL, ?3, ?4, ?5, 1, ?6)",
                params![new_id(), iid, started, ended, elapsed_sec, note],
            )?;
        }

        // Compact curated audit entries so the Activity view immediately demonstrates traceability
        let audit_specs: Vec<(&str, &str, &str, &str, &str, i64)> = vec![
            ("gemini", "demo-travel-09", "create", &og1_id, "创建「护照办理与出入境预约跟进」", now - 3 * 86_400_000),
            ("gpt", "demo-docs-en-07", "create", &ib3_id, "创建「补齐开源仓库英文 README 截图」", now - 260 * 60_000),
            ("deepseek", "demo-ds-core-02", "update", &f2_id, "完成「核对核心数据库并发测试」", now - 190 * 60_000),
            ("gemini", "demo-vb-ui-01", "create", &op1_id, "创建「优化桌面端界面细节与动效」", now - 110 * 60_000),
            ("claude", "demo-infra-ops-04", "create", &ib1_id, "创建「续费个人域名与 DNS 解析核对」", now - 42 * 60_000),
        ];
        for (actor_name, sess, action, eid, summary, ts) in audit_specs {
            let act = ActorContext {
                actor: actor_name.to_string(),
                session_id: Some(sess.to_string()),
            };
            Self::write_audit(&tx, &new_id(), &act, action, "item", eid, summary, None, None, ts)?;
        }

        // 3 curated demo fleeting ideas
        let demo_ideas = [
            ("给桌宠加一个静默专注时钟皮肤", now - 25 * 60_000),
            ("对比不同本地 SQLite WAL 写入批量大小对锁竞争的影响", now - 2 * 3_600_000),
            ("下期开源演示聚焦多 AI 会话协作防断档", now - 5 * 3_600_000),
        ];
        for (content, ts) in demo_ideas {
            let idea = Idea {
                id: new_id(),
                content: content.to_string(),
                tags: vec!["demo".to_string()],
                source_agent: "manual".to_string(),
                pinned: false,
                created_at: ts,
                updated_at: ts,
                deleted_at: None,
            };
            Self::upsert_idea_row(&tx, &idea)?;
        }

        tx.commit()?;
        Ok(DemoSeedResult {
            items_created,
            occurrences_created,
            focus_sessions_created: focus_specs.len(),
            cleared_previous,
        })
    }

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
