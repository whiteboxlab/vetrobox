use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum VetroError {
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("item not found: {0}")]
    NotFound(String),
    #[error("invalid input: {0}")]
    Validation(String),
    #[error("nothing to undo")]
    NothingToUndo,
    #[error("conflict: {0}")]
    Conflict(String),
}

pub type Result<T> = std::result::Result<T, VetroError>;

/// 4-state time model mapped directly onto the timetable workbench.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimeKind {
    /// Exact scheduled block `[start_at, end_at)` rendered on the hourly grid.
    Fixed,
    /// Same-day open-ended block `[start_at, done)` anchored at start with gradient fade bottom edge.
    OpenDay,
    /// Cross-day ongoing / right-infinite `[start_at, ∞)` pinned above the timetable grid until finished.
    Ongoing,
    /// Unscheduled todo / DDL living in the inbox rail (optionally carrying `due_at`).
    Inbox,
}

impl TimeKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            TimeKind::Fixed => "fixed",
            TimeKind::OpenDay => "open_day",
            TimeKind::Ongoing => "ongoing",
            TimeKind::Inbox => "inbox",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "fixed" => Ok(TimeKind::Fixed),
            "open_day" | "open" => Ok(TimeKind::OpenDay),
            "ongoing" | "infinite" | "inf" => Ok(TimeKind::Ongoing),
            "inbox" | "todo" | "unscheduled" => Ok(TimeKind::Inbox),
            other => Err(VetroError::Validation(format!("unknown time_kind: {other}"))),
        }
    }
}

/// Lifecycle state for an item or daily occurrence. Nothing is ever silently dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemStatus {
    Pending,
    InProgress,
    Completed,
    Overdue,
    Unsettled,
    Missed,
    Skipped,
    Archived,
}

impl ItemStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            ItemStatus::Pending => "pending",
            ItemStatus::InProgress => "in_progress",
            ItemStatus::Completed => "completed",
            ItemStatus::Overdue => "overdue",
            ItemStatus::Unsettled => "unsettled",
            ItemStatus::Missed => "missed",
            ItemStatus::Skipped => "skipped",
            ItemStatus::Archived => "archived",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "pending" => Ok(ItemStatus::Pending),
            "in_progress" => Ok(ItemStatus::InProgress),
            "completed" | "done" => Ok(ItemStatus::Completed),
            "overdue" => Ok(ItemStatus::Overdue),
            "unsettled" => Ok(ItemStatus::Unsettled),
            "missed" => Ok(ItemStatus::Missed),
            "skipped" => Ok(ItemStatus::Skipped),
            "archived" => Ok(ItemStatus::Archived),
            other => Err(VetroError::Validation(format!("unknown status: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Low,
    Normal,
    High,
    Critical,
}

impl Priority {
    pub fn as_str(&self) -> &'static str {
        match self {
            Priority::Low => "low",
            Priority::Normal => "normal",
            Priority::High => "high",
            Priority::Critical => "critical",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "low" | "p3" => Ok(Priority::Low),
            "normal" | "medium" | "p2" => Ok(Priority::Normal),
            "high" | "p1" => Ok(Priority::High),
            "critical" | "urgent" | "p0" => Ok(Priority::Critical),
            other => Err(VetroError::Validation(format!("unknown priority: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReminderTier {
    None,
    /// Subtle pet speech bubble + soft sound chime.
    Bubble,
    /// Full-portrait Liquid Glass alert card for critical deadlines.
    PortraitCard,
}

impl ReminderTier {
    pub fn as_str(&self) -> &'static str {
        match self {
            ReminderTier::None => "none",
            ReminderTier::Bubble => "bubble",
            ReminderTier::PortraitCard => "portrait_card",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "none" => Ok(ReminderTier::None),
            "bubble" => Ok(ReminderTier::Bubble),
            "portrait_card" | "strong" | "card" => Ok(ReminderTier::PortraitCard),
            other => Err(VetroError::Validation(format!("unknown reminder_tier: {other}"))),
        }
    }
}

/// Optional rich Human Action Anchor step-by-step item.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChecklistStep {
    pub id: String,
    pub text: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AnchorLink {
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CopySnippet {
    pub label: String,
    pub content: String,
}

/// Optional rich playbook attached to any item created manually or by an AI session.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ActionPlaybook {
    #[serde(default)]
    pub summary_md: String,
    #[serde(default)]
    pub steps: Vec<ChecklistStep>,
    #[serde(default)]
    pub links: Vec<AnchorLink>,
    #[serde(default)]
    pub local_paths: Vec<String>,
    #[serde(default)]
    pub copy_snippets: Vec<CopySnippet>,
    #[serde(default)]
    pub cost_note: Option<String>,
    #[serde(default)]
    pub materials: Vec<String>,
}

impl ActionPlaybook {
    pub fn is_empty(&self) -> bool {
        self.summary_md.trim().is_empty()
            && self.steps.is_empty()
            && self.links.is_empty()
            && self.local_paths.is_empty()
            && self.copy_snippets.is_empty()
            && self.cost_note.as_deref().unwrap_or("").trim().is_empty()
            && self.materials.is_empty()
    }
}

/// Recurrence specification for daily/weekday/custom recurring routines.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecurrenceRule {
    /// Bitmask of ISO weekdays: bit 0 = Mon (1), bit 1 = Tue (2), ..., bit 6 = Sun (64). 127 = every day.
    pub weekday_mask: u8,
    /// Optional local HH:MM start time for daily fixed/open_day blocks.
    pub start_hhmm: Option<String>,
    /// Optional planned duration in minutes (only for `fixed` daily blocks).
    pub duration_min: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceAnchor {
    /// e.g. "manual", "claude", "gemini", "deepseek", "gpt", "codex", "antigravity"
    pub agent: String,
    pub session_id: Option<String>,
    pub workspace: Option<String>,
    pub project: Option<String>,
}

impl Default for SourceAnchor {
    fn default() -> Self {
        Self {
            agent: "manual".to_string(),
            session_id: None,
            workspace: None,
            project: None,
        }
    }
}

/// Core task / schedule / daily-routine entity. Sync-ready for Phase 2 mobile + MySQL.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub id: String,
    pub title: String,
    pub time_kind: TimeKind,
    pub status: ItemStatus,
    pub priority: Priority,
    pub color_tag: String,
    pub tags: Vec<String>,
    /// UTC epoch milliseconds (start of block / start of ongoing period).
    pub start_at: Option<i64>,
    /// UTC epoch milliseconds (end of `fixed` block; None for `open_day` / `ongoing` / `inbox`).
    pub end_at: Option<i64>,
    /// Optional deadline UTC epoch ms.
    pub due_at: Option<i64>,
    /// Planned duration in minutes (useful for open_day/inbox estimates & analytics).
    pub planned_min: Option<i64>,
    /// Actual recorded start/end timestamps (populated by focus timer or completion).
    pub actual_start_at: Option<i64>,
    pub actual_end_at: Option<i64>,
    pub completed_at: Option<i64>,
    /// Human feedback written when finishing/skipping, readable by any future AI session!
    pub completion_note: Option<String>,
    pub skip_reason: Option<String>,
    pub is_daily: bool,
    pub recurrence: Option<RecurrenceRule>,
    pub reminder_tier: ReminderTier,
    pub remind_before_min: i64,
    pub source: SourceAnchor,
    pub has_detail: bool,
    pub playbook: Option<ActionPlaybook>,
    pub version: i64,
    pub device_id: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

/// Per-logical-day instance of a `daily` item (using configurable `03:00` rollover boundary).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyOccurrence {
    pub id: String,
    pub item_id: String,
    /// Logical date string `YYYY-MM-DD` (relative to user's rollover hour, default 03:00).
    pub logical_date: String,
    pub status: ItemStatus,
    pub actual_start_at: Option<i64>,
    pub actual_end_at: Option<i64>,
    pub completed_at: Option<i64>,
    pub completion_note: Option<String>,
    pub skip_reason: Option<String>,
    pub settled_at: Option<i64>,
    pub version: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyItemView {
    pub item: Item,
    pub occurrence: DailyOccurrence,
    pub current_streak: i64,
    pub best_streak: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FocusSession {
    pub id: String,
    pub item_id: Option<String>,
    pub occurrence_id: Option<String>,
    pub mode: String, // "stopwatch" | "pomodoro"
    pub target_min: Option<i64>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub elapsed_sec: i64,
    pub completed: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEntry {
    pub tx_id: String,
    pub seq: i64,
    pub actor: String,
    pub session_id: Option<String>,
    pub action: String,
    pub entity_type: String,
    pub entity_id: String,
    pub summary: String,
    pub undone: bool,
    pub created_at: i64,
}

fn default_glass_blur() -> f64 {
    9.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    /// Hour of day when daily routines roll over (0..=12). Default: 3 (03:00).
    pub rollover_hour: u8,
    pub rollover_minute: u8,
    pub theme: String,            // "obsidian" | "daylight" | "system"
    pub glass_intensity: String,  // legacy preset key ("matte" | "subtle" | "liquid")
    #[serde(default = "default_glass_blur")]
    pub glass_blur: f64,          // continuous optical blur radius in px (0.0 ..= 24.0)
    pub breath_mode: String,      // "off" | "gentle" | "parallax"
    pub bg_opacity: f64,          // 0.15 ..= 0.95
    pub pure_mode: bool,
    pub show_portrait: bool,
    pub active_pack_id: String,   // "default-prism" or imported local pack id
    pub active_bg_id: Option<String>,
    pub autostart: bool,
    pub start_minimized_to_pet: bool,
    pub quick_hotkey: String,
    pub pet_x: i32,
    pub pet_y: i32,
    pub pet_scale: f64,
    pub evening_checkin_hhmm: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            rollover_hour: 3,
            rollover_minute: 0,
            theme: "obsidian".to_string(),
            glass_intensity: "subtle".to_string(),
            glass_blur: 9.0,
            breath_mode: "gentle".to_string(),
            bg_opacity: 0.72,
            pure_mode: false,
            show_portrait: false,
            active_pack_id: "default-prism".to_string(),
            active_bg_id: None,
            autostart: false,
            start_minimized_to_pet: false,
            quick_hotkey: "Alt+Space".to_string(),
            pet_x: -1,
            pet_y: -1,
            pet_scale: 1.0,
            evening_checkin_hhmm: "22:00".to_string(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateItemInput {
    pub title: String,
    pub time_kind: Option<TimeKind>,
    pub priority: Option<Priority>,
    pub color_tag: Option<String>,
    pub tags: Option<Vec<String>>,
    pub start_at: Option<i64>,
    pub end_at: Option<i64>,
    pub due_at: Option<i64>,
    pub planned_min: Option<i64>,
    pub is_daily: Option<bool>,
    pub recurrence: Option<RecurrenceRule>,
    pub reminder_tier: Option<ReminderTier>,
    pub remind_before_min: Option<i64>,
    pub source: Option<SourceAnchor>,
    pub playbook: Option<ActionPlaybook>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateItemInput {
    pub title: Option<String>,
    pub time_kind: Option<TimeKind>,
    pub status: Option<ItemStatus>,
    pub priority: Option<Priority>,
    pub color_tag: Option<String>,
    pub tags: Option<Vec<String>>,
    pub start_at: Option<Option<i64>>,
    pub end_at: Option<Option<i64>>,
    pub due_at: Option<Option<i64>>,
    pub planned_min: Option<Option<i64>>,
    pub completion_note: Option<Option<String>>,
    pub skip_reason: Option<Option<String>>,
    pub reminder_tier: Option<ReminderTier>,
    pub remind_before_min: Option<i64>,
    pub recurrence: Option<Option<RecurrenceRule>>,
    pub playbook: Option<Option<ActionPlaybook>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RolloverSummary {
    pub logical_today: String,
    pub spawned_count: usize,
    pub newly_unsettled_count: usize,
    pub newly_overdue_count: usize,
    pub unsettled_occurrences: Vec<UnsettledDaily>,
    pub overdue_items: Vec<Item>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnsettledDaily {
    pub occurrence: DailyOccurrence,
    pub item_title: String,
    pub color_tag: String,
    pub source_agent: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeatmapDay {
    pub date: String,
    pub completed: i64,
    pub missed: i64,
    pub skipped: i64,
    pub focus_min: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CountBucket {
    pub key: String,
    pub count: i64,
    pub completed: i64,
    pub minutes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalyticsReport {
    pub range_days: i64,
    pub generated_at: i64,
    pub logical_today: String,
    pub total_items: i64,
    pub completed_items: i64,
    pub overdue_items: i64,
    pub ongoing_items: i64,
    pub daily_completion_rate: f64,
    pub total_focus_min: i64,
    pub avg_planned_min: f64,
    pub avg_actual_min: f64,
    /// Positive means finished after deadline; negative means finished early.
    pub avg_procrastination_min: f64,
    pub best_active_streak: i64,
    pub heatmap: Vec<HeatmapDay>,
    pub by_agent: Vec<CountBucket>,
    pub by_tag: Vec<CountBucket>,
    pub by_weekday: Vec<CountBucket>,
    pub by_hour: Vec<CountBucket>,
    pub skip_reasons: Vec<CountBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DemoSeedResult {
    pub items_created: usize,
    pub occurrences_created: usize,
    pub focus_sessions_created: usize,
    pub cleared_previous: usize,
}

/// Ultra-compact summary line for LLM CLI queries (`--compact`) to minimize context token burn.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompactItem {
    pub id: String,
    pub title: String,
    pub kind: TimeKind,
    pub status: ItemStatus,
    pub priority: Priority,
    pub start_at: Option<i64>,
    pub end_at: Option<i64>,
    pub due_at: Option<i64>,
    pub agent: String,
    pub has_detail: bool,
    pub is_daily: bool,
    pub completion_note: Option<String>,
}

impl From<&Item> for CompactItem {
    fn from(it: &Item) -> Self {
        Self {
            id: it.id.clone(),
            title: it.title.clone(),
            kind: it.time_kind,
            status: it.status,
            priority: it.priority,
            start_at: it.start_at,
            end_at: it.end_at,
            due_at: it.due_at,
            agent: it.source.agent.clone(),
            has_detail: it.has_detail,
            is_daily: it.is_daily,
            completion_note: it.completion_note.clone(),
        }
    }
}
