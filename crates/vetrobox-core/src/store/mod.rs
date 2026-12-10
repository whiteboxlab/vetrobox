use crate::agent_registry::{resolve_agent, sanitize_raw_actor_for_audit};
use crate::models::*;
use crate::schema::SCHEMA_SQL;
use crate::time_util::*;
use chrono::{Duration, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use uuid::Uuid;


mod analytics;
mod focus;
mod ideas;
mod modules;
mod seed;
pub use focus::{merge_intervals_ms, union_duration_ms};
pub struct Store {
    pub(crate) conn: Connection,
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
        Self::migrate_v4_parallel_focus_and_reminders(&mut conn)?;
        Self::migrate_v5_phrase_mood(&mut conn)?;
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

    /// Idempotent additive migration v4: parallel focus pause tracking (`paused_at`, `paused_total_ms`,
    /// `focus_segments`), hard demo-data isolation (`is_demo`), desktop pet reminder counters & phrase
    /// overrides, and lossless `source_agent` canonicalization.
    fn migrate_v4_parallel_focus_and_reminders(conn: &mut Connection) -> Result<()> {
        let table_has_col = |c: &Connection, table: &str, col: &str| -> Result<bool> {
            let mut stmt = c.prepare(&format!("PRAGMA table_info({table})"))?;
            let found = stmt
                .query_map([], |r| r.get::<_, String>(1))?
                .filter_map(|r| r.ok())
                .any(|name| name == col);
            Ok(found)
        };

        let cur_ver: i64 = conn
            .query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);

        if !table_has_col(conn, "focus_sessions", "paused_at")? {
            conn.execute("ALTER TABLE focus_sessions ADD COLUMN paused_at INTEGER", [])?;
        }
        if !table_has_col(conn, "focus_sessions", "paused_total_ms")? {
            conn.execute(
                "ALTER TABLE focus_sessions ADD COLUMN paused_total_ms INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        let added_item_demo = !table_has_col(conn, "items", "is_demo")?;
        if added_item_demo {
            conn.execute(
                "ALTER TABLE items ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        let added_idea_demo = !table_has_col(conn, "ideas", "is_demo")?;
        if added_idea_demo {
            conn.execute(
                "ALTER TABLE ideas ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        let added_focus_demo = !table_has_col(conn, "focus_sessions", "is_demo")?;
        if added_focus_demo {
            conn.execute(
                "ALTER TABLE focus_sessions ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }

        // One-time backfill of legacy demo rows when upgrading from pre-v4 databases
        if added_item_demo || added_idea_demo || added_focus_demo || cur_ver < 4 {
            conn.execute(
                "UPDATE items SET is_demo = 1
                 WHERE is_demo = 0
                   AND (source_session LIKE 'demo-%' OR tags_json LIKE '%\"demo\"%')",
                [],
            )?;
            conn.execute(
                "UPDATE ideas SET is_demo = 1
                 WHERE is_demo = 0 AND tags_json LIKE '%\"demo\"%'",
                [],
            )?;
            conn.execute(
                "UPDATE focus_sessions SET is_demo = 1
                 WHERE is_demo = 0
                   AND (note LIKE '[demo]%' OR item_id IN (SELECT id FROM items WHERE is_demo = 1))",
                [],
            )?;
        }

        // Lossless, idempotent canonicalization of existing `source_agent` values (one-time per upgrade)
        let agents_migrated: Option<String> = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'agent_registry_v1_migrated'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if agents_migrated.is_none() {
            let item_agents: Vec<(String, String)> = {
                let mut stmt = conn.prepare("SELECT id, source_agent FROM items")?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()?;
                rows
            };
            for (id, raw) in item_agents {
                let canonical = resolve_agent(&raw).slug;
                if canonical != raw {
                    conn.execute(
                        "UPDATE items SET source_agent = ?1 WHERE id = ?2",
                        params![canonical, id],
                    )?;
                }
            }
            let idea_agents: Vec<(String, String)> = {
                let mut stmt = conn.prepare("SELECT id, source_agent FROM ideas")?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()?;
                rows
            };
            for (id, raw) in idea_agents {
                let canonical = resolve_agent(&raw).slug;
                if canonical != raw {
                    conn.execute(
                        "UPDATE ideas SET source_agent = ?1 WHERE id = ?2",
                        params![canonical, id],
                    )?;
                }
            }
            conn.execute(
                "INSERT INTO meta(key, value) VALUES('agent_registry_v1_migrated', '1')
                 ON CONFLICT(key) DO UPDATE SET value = '1'",
                [],
            )?;
        }

        conn.execute_batch(
            r#"
            CREATE INDEX IF NOT EXISTS idx_focus_active ON focus_sessions(ended_at, item_id);
            CREATE TABLE IF NOT EXISTS focus_segments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                started_at INTEGER NOT NULL,
                ended_at INTEGER,
                CONSTRAINT fk_seg_session FOREIGN KEY (session_id) REFERENCES focus_sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_focus_seg_session ON focus_segments(session_id, ended_at);
            CREATE INDEX IF NOT EXISTS idx_focus_seg_started ON focus_segments(started_at);
            CREATE TABLE IF NOT EXISTS reminder_rule_counters (
                rule_id TEXT NOT NULL,
                logical_date TEXT NOT NULL,
                fire_count INTEGER NOT NULL DEFAULT 0,
                last_fired_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(rule_id, logical_date)
            );
            CREATE TABLE IF NOT EXISTS pet_phrase_overrides (
                id TEXT PRIMARY KEY,
                persona_id TEXT NOT NULL,
                category_id TEXT NOT NULL,
                text TEXT NOT NULL,
                is_custom INTEGER NOT NULL DEFAULT 0,
                deleted INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_phrase_persona_cat ON pet_phrase_overrides(persona_id, category_id);
            "#,
        )?;
        if cur_ver < 4 {
            conn.execute(
                "INSERT INTO meta(key, value) VALUES('schema_version', '4')
                 ON CONFLICT(key) DO UPDATE SET value = '4'",
                [],
            )?;
        }
        Ok(())
    }

    /// Idempotent lossless v5 migration: adds optional per-phrase `mood` column on
    /// `pet_phrase_overrides` so any phrase (default or custom) can target any pack state.
    fn migrate_v5_phrase_mood(conn: &mut Connection) -> Result<()> {
        let has_mood: bool = conn
            .prepare("PRAGMA table_info(pet_phrase_overrides)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .filter_map(|r| r.ok())
            .any(|name| name == "mood");
        if !has_mood {
            conn.execute("ALTER TABLE pet_phrase_overrides ADD COLUMN mood TEXT", [])?;
        }
        let cur_ver: i64 = conn
            .query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);
        if cur_ver < 5 {
            conn.execute(
                "INSERT INTO meta(key, value) VALUES('schema_version', '5')
                 ON CONFLICT(key) DO UPDATE SET value = '5'",
                [],
            )?;
        }
        Ok(())
    }

    pub fn packs_dir(&self) -> PathBuf {
        self.data_dir.join("packs")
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
            is_demo: row.get::<_, i64>("is_demo").unwrap_or(0) != 0,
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
                source_workspace, source_project, has_detail, playbook_json, is_demo,
                version, device_id, created_at, updated_at, deleted_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                ?9, ?10, ?11, ?12, ?13, ?14,
                ?15, ?16, ?17, ?18, ?19,
                ?20, ?21, ?22, ?23,
                ?24, ?25, ?26, ?27, ?28,
                ?29, ?30, ?31, ?32, ?33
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
                is_demo=excluded.is_demo,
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
                if it.is_demo { 1i64 } else { 0i64 },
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
        let raw_actor = sanitize_raw_actor_for_audit(&actor.actor);
        tx.execute(
            "INSERT INTO audit_log(tx_id, actor, session_id, action, entity_type, entity_id, summary, before_json, after_json, undone, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10)",
            params![
                tx_id,
                raw_actor,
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
            if raw_due.is_some() {
                return Err(VetroError::Validation(
                    "不限时任务不能设置截止时间（有截止请设为待办任务 todo）".to_string(),
                ));
            }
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
        let mut source = input.source.unwrap_or_else(|| SourceAnchor {
            agent: actor.actor.clone(),
            session_id: actor.session_id.clone(),
            workspace: None,
            project: None,
        });
        let raw_source_agent = source.agent.clone();
        source.agent = resolve_agent(&raw_source_agent).slug;
        let color_tag = input
            .color_tag
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| match source.agent.as_str() {
                "dsh" => "sapphire".to_string(),
                "gemini-cli" | "antigravity" => "violet".to_string(),
                "claude-code" => "amber".to_string(),
                "codex" => "amethyst".to_string(),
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
            is_demo: false,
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
        if matches!(
            after.status,
            ItemStatus::Completed | ItemStatus::Skipped | ItemStatus::Archived
        ) {
            let note = after
                .completion_note
                .as_deref()
                .or(after.skip_reason.as_deref());
            focus::settle_focus_for_item_in_tx(
                &tx,
                &after.id,
                after.status == ItemStatus::Completed,
                note,
                now,
            )?;
        }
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

    pub fn get_pet_sync_state(&self) -> Result<PetSyncState> {
        let settings = self.get_settings()?;
        let has_overdue: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM items WHERE deleted_at IS NULL AND is_daily = 0 AND status = 'overdue')",
            [],
            |r| r.get::<_, i64>(0),
        )? != 0;
        let has_active_focus: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM focus_sessions WHERE ended_at IS NULL AND paused_at IS NULL)",
            [],
            |r| r.get::<_, i64>(0),
        )? != 0;
        let modules = self.list_modules(true)?;
        Ok(PetSyncState {
            settings,
            has_overdue,
            has_active_focus,
            modules,
        })
    }

    /// Complete an item (idempotent: repeating on an already-completed item updates only note if given without inflating version).
    /// For recurring daily tasks (`is_daily = true`, e.g. from `daily_evening_wrap` pet reminder),
    /// settles today's logical-date occurrence to `Completed` without corrupting the template item's status.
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
        if cur.is_daily {
            let now = now_ms();
            let settings = self.get_settings()?;
            let today = logical_date_for_ms(now, settings.rollover_hour, settings.rollover_minute);
            let clean_note = note.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            let _ = self.settle_daily_occurrence(
                &id,
                &today,
                ItemStatus::Completed,
                clean_note,
                None,
                actor,
            )?;
            return self
                .get_item_exact(&id, false)?
                .ok_or_else(|| VetroError::NotFound(id));
        }
        if cur.status == ItemStatus::Completed && note.as_deref().unwrap_or("").trim().is_empty() {
            let now = now_ms();
            let tx = self.conn.transaction()?;
            focus::settle_focus_for_item_in_tx(&tx, &id, true, None, now)?;
            tx.commit()?;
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
        let now = now_ms();

        // Untimed or daily items carry no deadline — record an explicit reminder snooze window
        // instead of failing `Untimed` deadline validation.
        if cur.is_daily || cur.time_kind != TimeKind::Todo {
            let snooze_until = new_due_at
                .or(new_start_at)
                .filter(|&ts| ts > now)
                .unwrap_or(now + 15 * 60_000);
            self.set_item_reminder_snooze(&cur.id, snooze_until)?;
            return Ok(cur);
        }

        let mut patch = UpdateItemInput {
            status: Some(ItemStatus::Pending),
            ..Default::default()
        };
        let mut effective_due = cur.due_at;
        let mut effective_start = cur.start_at;

        if let Some(ns) = new_start_at {
            patch.start_at = Some(Some(ns));
            effective_start = Some(ns);
            if new_due_at.is_none() {
                if let Some(old_due) = cur.due_at {
                    if old_due <= ns {
                        let dur = match cur.start_at {
                            Some(s) if old_due > s => old_due - s,
                            _ => cur.planned_min.unwrap_or(60) * 60_000,
                        };
                        let shifted = ns + dur.max(30 * 60_000);
                        patch.due_at = Some(Some(shifted));
                        effective_due = Some(shifted);
                    }
                }
            }
        }
        if let Some(nd) = new_due_at {
            // Ensure snoozed deadline is always strictly in the future and strictly > start_at
            let safe_due = if nd <= now { now + 15 * 60_000 } else { nd };
            patch.due_at = Some(Some(safe_due));
            effective_due = Some(safe_due);
            if effective_start.is_some_and(|s| s >= safe_due) {
                let adj_start = (now.min(safe_due - 60_000)).min(safe_due - 3_600_000);
                patch.start_at = Some(Some(adj_start));
            }
        }

        let updated = self.update_item(&cur.id, patch, actor)?;

        // Anti-refire guard:
        // 1) If snoozed into the lead window (e.g. "推迟 15 分钟"), mute this item all the way
        //    until `nd` AND pre-mark `before_due:{date}:{id}:{nd}` so the next 15s tick NEVER
        //    immediately re-pops "只留 15 分钟余地了" in an infinite loop; at `at_ms >= nd`,
        //    `due_or_overdue` cleanly wakes once.
        // 2) If snoozed further out (e.g. "推迟 1 小时" / "明天"), apply a short quiet guard
        //    (up to 5m, capped before `nd - lead_min`) so it stays silent right after snooze and
        //    naturally alerts again at the new lead window.
        if let Some(nd) = effective_due {
            let lead_min = if updated.remind_before_min > 0 {
                updated.remind_before_min
            } else {
                self.get_reminder_settings()
                    .ok()
                    .and_then(|c| {
                        c.rules
                            .into_iter()
                            .find(|r| r.rule_id == "before_due")
                            .and_then(|r| r.threshold_min)
                    })
                    .unwrap_or(15)
            }
            .max(1);
            let lead_ms = lead_min * 60_000;
            if nd > now && nd - now <= lead_ms + 90_000 {
                let _ = self.set_item_reminder_snooze(&updated.id, nd);
                let cfg = self.get_settings()?;
                let logical_date =
                    logical_date_for_ms(now, cfg.rollover_hour, cfg.rollover_minute);
                let dk = format!("before_due:{logical_date}:{}:{nd}", updated.id);
                let _ = self.mark_reminder_dispatched_at(&dk, now);
                // Also cover crossing logical-day boundary right near rollover
                let logical_at_due =
                    logical_date_for_ms(nd, cfg.rollover_hour, cfg.rollover_minute);
                if logical_at_due != logical_date {
                    let dk2 = format!("before_due:{logical_at_due}:{}:{nd}", updated.id);
                    let _ = self.mark_reminder_dispatched_at(&dk2, now);
                }
            } else if nd > now {
                let mute_until = (now + 5 * 60_000).min(nd - lead_ms);
                if mute_until > now {
                    let _ = self.set_item_reminder_snooze(&updated.id, mute_until);
                }
            }
        }

        Ok(updated)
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
        focus::settle_focus_for_item_in_tx(&tx, &after.id, false, None, now)?;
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

    // Focus session methods live in `store::focus`.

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


    pub fn mark_reminder_dispatched(&mut self, key: &str) -> Result<bool> {
        let changed = self.conn.execute(
            "INSERT OR IGNORE INTO reminder_dispatches(key, dispatched_at) VALUES(?1, ?2)",
            params![key, now_ms()],
        )?;
        Ok(changed > 0)
    }

}
