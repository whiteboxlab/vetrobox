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
    is_demo INTEGER NOT NULL DEFAULT 0,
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
    paused_at INTEGER,
    paused_total_ms INTEGER NOT NULL DEFAULT 0,
    elapsed_sec INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    is_demo INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    CONSTRAINT fk_focus_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_focus_started ON focus_sessions(started_at);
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
    mood TEXT,
    is_custom INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_phrase_persona_cat ON pet_phrase_overrides(persona_id, category_id);

-- VetroBox 2.0 Host Platform: linked/installed sub-workbenches, unified Pulse tiles, signals & action outbox
CREATE TABLE IF NOT EXISTS modules (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('local_link','zip','registry')),
    manifest_path TEXT,
    manifest_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    nav_order INTEGER NOT NULL DEFAULT 100,
    notify_level TEXT NOT NULL DEFAULT 'pet' CHECK (notify_level IN ('bento','queue','pet')),
    granted_perms_json TEXT NOT NULL DEFAULT '{}',
    installed_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS module_widgets (
    module_id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    value TEXT NOT NULL,
    delta TEXT,
    delta_tone TEXT CHECK (delta_tone IS NULL OR delta_tone IN ('neutral','ok','warn','critical')),
    status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','warn','critical','idle')),
    footer_text TEXT,
    pending_count INTEGER NOT NULL DEFAULT 0,
    target_route TEXT,
    ttl_sec INTEGER,
    updated_at INTEGER NOT NULL,
    CONSTRAINT fk_widget_module FOREIGN KEY (module_id) REFERENCES modules(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS signals (
    id TEXT PRIMARY KEY,
    module_id TEXT NOT NULL,
    module_label TEXT,
    dedup_key TEXT,
    hit_count INTEGER NOT NULL DEFAULT 1,
    kind TEXT NOT NULL DEFAULT 'decision' CHECK (kind IN ('milestone','window','decision','incident')),
    severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warn','critical')),
    route_hint TEXT NOT NULL DEFAULT 'queue' CHECK (route_hint IN ('bento_only','queue','pet')),
    title TEXT NOT NULL,
    summary TEXT,
    metric_json TEXT,
    actions_json TEXT NOT NULL DEFAULT '[]',
    linked_item_id TEXT,
    status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','acked','resolved','expired')),
    snoozed_until INTEGER,
    expires_at INTEGER,
    resolution_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CONSTRAINT fk_signal_module FOREIGN KEY (module_id) REFERENCES modules(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_signals_active_dedup
    ON signals(module_id, dedup_key)
    WHERE dedup_key IS NOT NULL AND status IN ('unread', 'acked');
CREATE INDEX IF NOT EXISTS idx_signals_status_updated ON signals(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_module ON signals(module_id, status);

CREATE TABLE IF NOT EXISTS module_actions_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    module_id TEXT NOT NULL,
    signal_id TEXT,
    action_id TEXT NOT NULL,
    payload_json TEXT,
    created_at INTEGER NOT NULL,
    consumed_at INTEGER,
    CONSTRAINT fk_outbox_module FOREIGN KEY (module_id) REFERENCES modules(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_outbox_module_seq ON module_actions_outbox(module_id, seq);

CREATE TABLE IF NOT EXISTS ideas (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    source_agent TEXT NOT NULL DEFAULT 'manual',
    pinned INTEGER NOT NULL DEFAULT 0,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_ideas_active ON ideas(deleted_at, pinned DESC, created_at DESC);
"#;
