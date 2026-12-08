pub const SCHEMA_SQL: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    time_kind TEXT NOT NULL CHECK (time_kind IN ('fixed','open_day','ongoing','inbox')),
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

CREATE INDEX IF NOT EXISTS idx_items_active_kind ON items(deleted_at, time_kind, status);
CREATE INDEX IF NOT EXISTS idx_items_start ON items(start_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_items_due ON items(due_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_items_agent ON items(source_agent) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS daily_occurrences (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL,
    logical_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','in_progress','completed','overdue','unsettled','missed','skipped','archived')),
    actual_start_at INTEGER,
    actual_end_at INTEGER,
    completed_at INTEGER,
    completion_note TEXT,
    skip_reason TEXT,
    settled_at INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    UNIQUE(item_id, logical_date),
    CONSTRAINT fk_occ_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_occ_date_status ON daily_occurrences(logical_date, status);
CREATE INDEX IF NOT EXISTS idx_occ_item_date ON daily_occurrences(item_id, logical_date);

CREATE TABLE IF NOT EXISTS focus_sessions (
    id TEXT PRIMARY KEY,
    item_id TEXT,
    occurrence_id TEXT,
    mode TEXT NOT NULL DEFAULT 'stopwatch',
    target_min INTEGER,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    elapsed_sec INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    CONSTRAINT fk_focus_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_focus_started ON focus_sessions(started_at);

-- Immutable event ledger + transactional before/after snapshots enabling instant Undo for CLI & GUI
CREATE TABLE IF NOT EXISTS audit_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    tx_id TEXT NOT NULL,
    actor TEXT NOT NULL,
    session_id TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    undone INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_tx ON audit_log(tx_id);
CREATE INDEX IF NOT EXISTS idx_audit_undone ON audit_log(undone, seq DESC);

-- Phase 2 mobile + MySQL 8 cloud sync outbox (append-only change journal)
CREATE TABLE IF NOT EXISTS sync_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op TEXT NOT NULL,
    version INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    synced_at INTEGER
);

CREATE TABLE IF NOT EXISTS reminder_dispatches (
    key TEXT PRIMARY KEY,
    dispatched_at INTEGER NOT NULL
);
"#;
