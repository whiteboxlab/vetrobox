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

/// Clean 2-state non-daily time model (daily routines live separately via `is_daily = true`):
/// - `Todo`: time-bounded task with `start_at` (defaults to now, or future for meetings/interviews/dependencies)
///   and mandatory `due_at > start_at`.
/// - `Untimed`: no-deadline task subdivided by `effort` (`short` quick errands vs `long` multi-step ongoing work).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimeKind {
    #[serde(alias = "fixed", alias = "open_day", alias = "open", alias = "timed", alias = "deadline")]
    Todo,
    #[serde(alias = "ongoing", alias = "inbox", alias = "infinite", alias = "unscheduled")]
    Untimed,
}

impl TimeKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            TimeKind::Todo => "todo",
            TimeKind::Untimed => "untimed",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "todo" | "timed" | "deadline" | "fixed" | "open_day" | "open" => Ok(TimeKind::Todo),
            "untimed" | "ongoing" | "infinite" | "inf" | "inbox" | "unscheduled" => {
                Ok(TimeKind::Untimed)
            }
            other => Err(VetroError::Validation(format!("unknown time_kind: {other}"))),
        }
    }
}

/// Sub-type for untimed tasks: quick single-shot errands (`short`, default for manual capture)
/// vs multi-step / cross-day efforts (`long`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskEffort {
    #[default]
    Short,
    Long,
}

impl TaskEffort {
    pub fn as_str(&self) -> &'static str {
        match self {
            TaskEffort::Short => "short",
            TaskEffort::Long => "long",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "short" | "quick" | "small" => Ok(TaskEffort::Short),
            "long" | "ongoing" | "deep" => Ok(TaskEffort::Long),
            other => Err(VetroError::Validation(format!(
                "unknown effort '{other}' (expected short | long)"
            ))),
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
    /// Optional local HH:MM start time for daily routines (sorted by rollover-adjusted clock).
    pub start_hhmm: Option<String>,
    /// Optional planned duration in minutes for daily routines.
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
    #[serde(default)]
    pub effort: TaskEffort,
    pub status: ItemStatus,
    pub priority: Priority,
    pub color_tag: String,
    pub tags: Vec<String>,
    /// UTC epoch milliseconds (start of todo window; defaults to creation time).
    pub start_at: Option<i64>,
    /// Legacy optional end timestamp (kept for schema compatibility; todo deadlines use `due_at`).
    pub end_at: Option<i64>,
    /// Deadline UTC epoch ms (required for `todo`, None for `untimed` / `daily`).
    pub due_at: Option<i64>,
    /// Planned duration in minutes (optional estimate for analytics & daily routines).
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
    #[serde(default)]
    pub is_demo: bool,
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
    #[serde(default)]
    pub paused_at: Option<i64>,
    #[serde(default)]
    pub paused_total_ms: i64,
    pub elapsed_sec: i64,
    pub completed: bool,
    pub note: Option<String>,
}

impl FocusSession {
    /// Authoritative active elapsed milliseconds at `at_ms`.
    pub fn active_elapsed_ms(&self, at_ms: i64) -> i64 {
        if self.ended_at.is_some() {
            return (self.elapsed_sec.max(0)).saturating_mul(1000);
        }
        let eff_end = self.paused_at.unwrap_or(at_ms);
        (eff_end - self.started_at - self.paused_total_ms).max(0)
    }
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

fn default_rollover_hour() -> u8 {
    3
}

fn default_theme() -> String {
    "obsidian".to_string()
}

fn default_glass_intensity() -> String {
    "subtle".to_string()
}

fn default_breath_mode() -> String {
    "gentle".to_string()
}

fn default_bg_opacity() -> f64 {
    0.72
}

fn default_active_pack_id() -> String {
    "default-prism".to_string()
}

fn default_quick_hotkey() -> String {
    "Alt+Space".to_string()
}

fn default_pet_coord() -> i32 {
    -1
}

fn default_pet_scale() -> f64 {
    1.0
}

fn default_evening_checkin_hhmm() -> String {
    "22:00".to_string()
}

fn default_close_action() -> String {
    "ask".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    /// Hour of day when daily routines roll over (0..=12). Default: 3 (03:00).
    #[serde(default = "default_rollover_hour")]
    pub rollover_hour: u8,
    #[serde(default)]
    pub rollover_minute: u8,
    #[serde(default = "default_theme")]
    pub theme: String,            // "obsidian" | "daylight" | "system"
    #[serde(default = "default_glass_intensity")]
    pub glass_intensity: String,  // legacy preset key ("matte" | "subtle" | "liquid")
    #[serde(default = "default_glass_blur")]
    pub glass_blur: f64,          // continuous optical blur radius in px (0.0 ..= 24.0)
    #[serde(default = "default_breath_mode")]
    pub breath_mode: String,      // "off" | "gentle" | "parallax"
    #[serde(default = "default_bg_opacity")]
    pub bg_opacity: f64,          // 0.15 ..= 0.95
    #[serde(default)]
    pub pure_mode: bool,
    #[serde(default)]
    pub show_portrait: bool,
    #[serde(default = "default_active_pack_id")]
    pub active_pack_id: String,   // "default-prism" or imported local pack id
    #[serde(default)]
    pub active_bg_id: Option<String>,
    #[serde(default)]
    pub autostart: bool,
    #[serde(default)]
    pub start_minimized_to_pet: bool,
    #[serde(default = "default_quick_hotkey")]
    pub quick_hotkey: String,
    #[serde(default = "default_pet_coord")]
    pub pet_x: i32,
    #[serde(default = "default_pet_coord")]
    pub pet_y: i32,
    #[serde(default = "default_pet_scale")]
    pub pet_scale: f64,
    #[serde(default = "default_evening_checkin_hhmm")]
    pub evening_checkin_hhmm: String,
    #[serde(default)]
    pub custom_skill_dirs: Vec<String>,
    /// Behavior when clicking main window `×`: "ask" | "pet" | "tray" | "quit"
    #[serde(default = "default_close_action")]
    pub close_action: String,
    /// True once the user finishes or skips the first-launch welcome onboarding card.
    #[serde(default)]
    pub onboarding_completed: bool,
}

/// Lightweight desktop-pet sync snapshot avoiding full 365-day analytics / rollover queries.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetSyncState {
    pub settings: AppSettings,
    pub has_overdue: bool,
    pub has_active_focus: bool,
    pub modules: Vec<ModuleRecord>,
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
            custom_skill_dirs: Vec::new(),
            close_action: default_close_action(),
            onboarding_completed: false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateItemInput {
    pub title: String,
    pub time_kind: Option<TimeKind>,
    pub effort: Option<TaskEffort>,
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
    pub effort: Option<TaskEffort>,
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
    #[serde(default)]
    pub today_focus_min: i64,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DemoPreview {
    pub demo_items: usize,
    pub demo_dailies: usize,
    pub demo_ideas: usize,
    pub demo_focus_sessions: usize,
    pub real_items: usize,
    pub real_ideas: usize,
    pub sample_demo_titles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DemoClearResult {
    pub removed_items: usize,
    pub removed_dailies: usize,
    pub removed_ideas: usize,
    pub removed_focus_sessions: usize,
    pub preserved_real_items: usize,
    pub preserved_real_ideas: usize,
}

/// Ultra-compact summary line for LLM CLI queries (`--compact`) to minimize context token burn.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompactItem {
    pub id: String,
    pub title: String,
    pub kind: TimeKind,
    pub effort: TaskEffort,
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
            effort: it.effort,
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

/// Lightweight fleeting thought / spark capture entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Idea {
    pub id: String,
    pub content: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub source_agent: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub is_demo: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateIdeaInput {
    pub content: String,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub source_agent: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateIdeaInput {
    pub content: Option<String>,
    pub tags: Option<Vec<String>>,
    pub pinned: Option<bool>,
}

/// Pure non-blocking ephemeral reminder pushed via `vb notify` (never persisted to SQLite).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransientNotice {
    pub id: String,
    pub agent: String,
    #[serde(default)]
    pub title: Option<String>,
    pub message: String,
    #[serde(default = "default_notice_level")]
    pub level: String, // "info" | "warn" | "critical"
    #[serde(default)]
    pub mood: Option<String>, // optional override: "idle" | "focus" | "remind" | "pout" | "sleep"
    #[serde(default)]
    pub raw_agent: Option<String>,
    pub created_at: i64,
}

fn default_notice_level() -> String {
    "info".to_string()
}

// ============================================================================
// VetroBox 2.0 Host Platform: Sub-Workbenches, Pulse Widgets, Signals & Outbox
// ============================================================================

fn default_true() -> bool {
    true
}

fn default_schema_version() -> u32 {
    1
}

fn default_mod_version() -> String {
    "0.1.0".to_string()
}

fn default_string_type() -> String {
    "string".to_string()
}

fn default_action_style() -> String {
    "subtle".to_string()
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModuleKind {
    #[default]
    Headless,
    Bundle,
    LocalApp,
}

impl ModuleKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ModuleKind::Headless => "headless",
            ModuleKind::Bundle => "bundle",
            ModuleKind::LocalApp => "local_app",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "headless" => Ok(ModuleKind::Headless),
            "bundle" => Ok(ModuleKind::Bundle),
            "local_app" => Ok(ModuleKind::LocalApp),
            other => Err(VetroError::Validation(format!("unknown module kind: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModuleSource {
    #[default]
    LocalLink,
    Zip,
    Registry,
}

impl ModuleSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            ModuleSource::LocalLink => "local_link",
            ModuleSource::Zip => "zip",
            ModuleSource::Registry => "registry",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "local_link" => Ok(ModuleSource::LocalLink),
            "zip" => Ok(ModuleSource::Zip),
            "registry" => Ok(ModuleSource::Registry),
            other => Err(VetroError::Validation(format!("unknown module source: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignalKind {
    Milestone,
    Window,
    #[default]
    Decision,
    Incident,
}

impl SignalKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            SignalKind::Milestone => "milestone",
            SignalKind::Window => "window",
            SignalKind::Decision => "decision",
            SignalKind::Incident => "incident",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "milestone" => Ok(SignalKind::Milestone),
            "window" => Ok(SignalKind::Window),
            "decision" => Ok(SignalKind::Decision),
            "incident" => Ok(SignalKind::Incident),
            other => Err(VetroError::Validation(format!("unknown signal kind: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignalSeverity {
    #[default]
    Info,
    Warn,
    Critical,
}

impl SignalSeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            SignalSeverity::Info => "info",
            SignalSeverity::Warn => "warn",
            SignalSeverity::Critical => "critical",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "info" => Ok(SignalSeverity::Info),
            "warn" | "warning" => Ok(SignalSeverity::Warn),
            "critical" | "error" => Ok(SignalSeverity::Critical),
            other => Err(VetroError::Validation(format!("unknown signal severity: {other}"))),
        }
    }
}

/// Strictly bounded external module routing intent.
/// External modules are permanently forbidden from triggering fullscreen `ReminderCard` / `portrait_card`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignalRouteHint {
    BentoOnly,
    #[default]
    Queue,
    Pet,
}

impl SignalRouteHint {
    pub fn as_str(&self) -> &'static str {
        match self {
            SignalRouteHint::BentoOnly => "bento_only",
            SignalRouteHint::Queue => "queue",
            SignalRouteHint::Pet => "pet",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "bento_only" | "bento" => Ok(SignalRouteHint::BentoOnly),
            "queue" => Ok(SignalRouteHint::Queue),
            "pet" => Ok(SignalRouteHint::Pet),
            other => Err(VetroError::Validation(format!(
                "invalid route_hint '{other}' (allowed: bento_only | queue | pet; fullscreen portrait_card is forbidden for external modules)"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignalStatus {
    #[default]
    Unread,
    Acked,
    Resolved,
    Expired,
}

impl SignalStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            SignalStatus::Unread => "unread",
            SignalStatus::Acked => "acked",
            SignalStatus::Resolved => "resolved",
            SignalStatus::Expired => "expired",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "unread" => Ok(SignalStatus::Unread),
            "acked" => Ok(SignalStatus::Acked),
            "resolved" => Ok(SignalStatus::Resolved),
            "expired" => Ok(SignalStatus::Expired),
            other => Err(VetroError::Validation(format!("unknown signal status: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PulseStatus {
    #[default]
    Ok,
    Warn,
    Critical,
    Idle,
}

impl PulseStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            PulseStatus::Ok => "ok",
            PulseStatus::Warn => "warn",
            PulseStatus::Critical => "critical",
            PulseStatus::Idle => "idle",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "ok" => Ok(PulseStatus::Ok),
            "warn" => Ok(PulseStatus::Warn),
            "critical" => Ok(PulseStatus::Critical),
            "idle" => Ok(PulseStatus::Idle),
            other => Err(VetroError::Validation(format!("unknown pulse status: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeltaTone {
    #[default]
    Neutral,
    Ok,
    Warn,
    Critical,
}

impl DeltaTone {
    pub fn as_str(&self) -> &'static str {
        match self {
            DeltaTone::Neutral => "neutral",
            DeltaTone::Ok => "ok",
            DeltaTone::Warn => "warn",
            DeltaTone::Critical => "critical",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "neutral" => Ok(DeltaTone::Neutral),
            "ok" => Ok(DeltaTone::Ok),
            "warn" => Ok(DeltaTone::Warn),
            "critical" => Ok(DeltaTone::Critical),
            other => Err(VetroError::Validation(format!("unknown delta_tone: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignalActionType {
    OpenUrl,
    PromoteToItem,
    Snooze,
    Dismiss,
    Enqueue,
    NavigateModule,
    Webhook,
    Ack,
}

impl SignalActionType {
    pub fn as_str(&self) -> &'static str {
        match self {
            SignalActionType::OpenUrl => "open_url",
            SignalActionType::PromoteToItem => "promote_to_item",
            SignalActionType::Snooze => "snooze",
            SignalActionType::Dismiss => "dismiss",
            SignalActionType::Enqueue => "enqueue",
            SignalActionType::NavigateModule => "navigate_module",
            SignalActionType::Webhook => "webhook",
            SignalActionType::Ack => "ack",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "open_url" => Ok(SignalActionType::OpenUrl),
            "promote_to_item" => Ok(SignalActionType::PromoteToItem),
            "snooze" => Ok(SignalActionType::Snooze),
            "dismiss" => Ok(SignalActionType::Dismiss),
            "enqueue" => Ok(SignalActionType::Enqueue),
            "navigate_module" => Ok(SignalActionType::NavigateModule),
            "webhook" => Ok(SignalActionType::Webhook),
            "ack" => Ok(SignalActionType::Ack),
            other => Err(VetroError::Validation(format!("unknown signal action type: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModuleNotifyLevel {
    Bento,
    Queue,
    #[default]
    Pet,
}

impl ModuleNotifyLevel {
    pub fn as_str(&self) -> &'static str {
        match self {
            ModuleNotifyLevel::Bento => "bento",
            ModuleNotifyLevel::Queue => "queue",
            ModuleNotifyLevel::Pet => "pet",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "bento" | "bento_only" => Ok(ModuleNotifyLevel::Bento),
            "queue" => Ok(ModuleNotifyLevel::Queue),
            "pet" => Ok(ModuleNotifyLevel::Pet),
            other => Err(VetroError::Validation(format!(
                "unknown notify_level: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModuleNavConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub order: i32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModulePulseConfig {
    #[serde(default)]
    pub default_pinned: bool,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModuleLaunchConfig {
    /// Executable path (relative to `module.json` directory when containing `/` or `\`, or program name on PATH).
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// Optional working directory relative to `module.json` directory (defaults to `.`).
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: std::collections::BTreeMap<String, String>,
    /// Whether VetroBox should automatically start this `local_app` service on launch / selection.
    #[serde(default = "default_true")]
    pub auto_start: bool,
    /// Startup health-check timeout in milliseconds (clamped 1000..=30000, default 12000).
    #[serde(default)]
    pub ready_timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModuleSurfaceConfig {
    #[serde(rename = "type", default)]
    pub surface_type: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub entry: Option<String>,
    #[serde(default)]
    pub health_url: Option<String>,
    #[serde(default = "default_true")]
    pub transparent: bool,
    #[serde(default)]
    pub start_hint: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub launch: Option<ModuleLaunchConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModulePermissions {
    #[serde(default = "default_true")]
    pub signals: bool,
    #[serde(default = "default_true")]
    pub pulse: bool,
    #[serde(default)]
    pub items_write: bool,
    #[serde(default)]
    pub pet_bubble: bool,
    #[serde(default)]
    pub kv_store: bool,
    #[serde(default)]
    pub network: Vec<String>,
}

impl Default for ModulePermissions {
    fn default() -> Self {
        Self {
            signals: true,
            pulse: true,
            items_write: false,
            pet_bubble: false,
            kv_store: false,
            network: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiCommandArg {
    pub name: String,
    #[serde(rename = "type", default = "default_string_type")]
    pub arg_type: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub desc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiCommandHandler {
    #[serde(rename = "type")]
    pub handler_type: String, // "http" | "host_action" | "local_exec"
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub argv: Vec<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiCommandSpec {
    pub name: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub args: Vec<AiCommandArg>,
    pub handler: AiCommandHandler,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModuleWebhookConfig {
    pub action_url: String,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleManifest {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub short_label: Option<String>,
    #[serde(default = "default_mod_version")]
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub kind: ModuleKind,
    #[serde(default)]
    pub nav: Option<ModuleNavConfig>,
    #[serde(default)]
    pub pulse: Option<ModulePulseConfig>,
    #[serde(default)]
    pub surface: Option<ModuleSurfaceConfig>,
    #[serde(default)]
    pub webhook: Option<ModuleWebhookConfig>,
    #[serde(default)]
    pub permissions: ModulePermissions,
    #[serde(default)]
    pub ai_commands: Vec<AiCommandSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleRecord {
    pub id: String,
    pub source: ModuleSource,
    pub manifest_path: Option<String>,
    pub manifest: ModuleManifest,
    pub enabled: bool,
    pub nav_order: i32,
    pub notify_level: ModuleNotifyLevel,
    pub granted_perms: ModulePermissions,
    pub installed_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PulseWidget {
    pub module_id: String,
    pub label: String,
    pub value: String,
    pub delta: Option<String>,
    pub delta_tone: Option<DeltaTone>,
    pub status: PulseStatus,
    pub footer_text: Option<String>,
    pub pending_count: i64,
    pub target_route: Option<String>,
    pub ttl_sec: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpsertPulseInput {
    #[serde(default)]
    pub module_id: String,
    pub label: String,
    pub value: String,
    #[serde(default)]
    pub delta: Option<String>,
    #[serde(default)]
    pub delta_tone: Option<DeltaTone>,
    #[serde(default)]
    pub status: Option<PulseStatus>,
    #[serde(default)]
    pub footer_text: Option<String>,
    #[serde(default)]
    pub pending_count: Option<i64>,
    #[serde(default)]
    pub target_route: Option<String>,
    #[serde(default)]
    pub ttl_sec: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignalMetric {
    pub value: String,
    #[serde(default)]
    pub delta: Option<String>,
    #[serde(default)]
    pub tone: Option<DeltaTone>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignalAction {
    pub id: String,
    pub label: String,
    #[serde(default = "default_action_style")]
    pub style: String, // "primary" | "subtle" | "ghost" | "danger"
    #[serde(rename = "type")]
    pub action_type: SignalActionType,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub minutes: Option<i64>,
    #[serde(default)]
    pub payload: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignalResolution {
    pub decision: SignalActionType,
    pub approved: bool,
    #[serde(default)]
    pub action_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub linked_item_id: Option<String>,
    #[serde(default)]
    pub snoozed_until: Option<i64>,
    #[serde(default)]
    pub outbox_seq: Option<i64>,
    pub resolved_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignalRecord {
    pub id: String,
    pub module_id: String,
    pub module_label: Option<String>,
    pub dedup_key: Option<String>,
    pub hit_count: i64,
    pub kind: SignalKind,
    pub severity: SignalSeverity,
    pub route_hint: SignalRouteHint,
    pub title: String,
    pub summary: Option<String>,
    pub metric: Option<SignalMetric>,
    pub actions: Vec<SignalAction>,
    pub linked_item_id: Option<String>,
    pub status: SignalStatus,
    pub snoozed_until: Option<i64>,
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub resolution: Option<SignalResolution>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PushSignalInput {
    pub module_id: String,
    #[serde(default)]
    pub module_label: Option<String>,
    #[serde(default)]
    pub dedup_key: Option<String>,
    #[serde(default)]
    pub kind: Option<SignalKind>,
    #[serde(default)]
    pub severity: Option<SignalSeverity>,
    #[serde(default)]
    pub route_hint: Option<SignalRouteHint>,
    pub title: String,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub metric: Option<SignalMetric>,
    #[serde(default)]
    pub actions: Option<Vec<SignalAction>>,
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub ttl_sec: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignalActResult {
    pub signal: SignalRecord,
    pub promoted_item: Option<Item>,
    pub navigate_module_id: Option<String>,
    pub navigate_route: Option<String>,
    pub opened_url: Option<String>,
    pub outbox_seq: Option<i64>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendTestSignalResult {
    pub module: ModuleRecord,
    pub widget: PulseWidget,
    pub signal: SignalRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleActionEvent {
    pub seq: i64,
    pub module_id: String,
    pub signal_id: Option<String>,
    pub action_id: String,
    pub payload: Option<serde_json::Value>,
    pub created_at: i64,
    pub consumed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleHealthProbe {
    pub module_id: String,
    pub reachable: bool,
    pub status_code: Option<u16>,
    pub latency_ms: Option<u64>,
    pub error: Option<String>,
    pub checked_at: i64,
}

pub const RESERVED_MODULE_IDS: &[&str] = &[
    "list", "link", "install", "upgrade", "enable", "disable", "remove", "poll", "sync-ai",
    "spec", "init", "validate", "secret", "run", "help", "core", "host", "home", "studio",
    "_sdk",
];

pub fn validate_module_id(id: &str) -> Result<()> {
    let s = id.trim();
    if s.is_empty() || s.len() > 32 {
        return Err(VetroError::Validation(
            "module id must be 1..=32 characters".to_string(),
        ));
    }
    let first = s.as_bytes()[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return Err(VetroError::Validation(format!(
            "module id '{s}' must start with a lowercase ASCII letter or digit"
        )));
    }
    if !s
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        return Err(VetroError::Validation(format!(
            "module id '{s}' may only contain a-z, 0-9, '-', '_'"
        )));
    }
    if RESERVED_MODULE_IDS.contains(&s) {
        return Err(VetroError::Validation(format!(
            "module id '{s}' is reserved by VetroBox host/CLI"
        )));
    }
    Ok(())
}

pub fn validate_command_name(name: &str) -> Result<()> {
    let s = name.trim();
    if s.is_empty() || s.len() > 32 {
        return Err(VetroError::Validation(
            "ai_command name must be 1..=32 characters".to_string(),
        ));
    }
    let first = s.as_bytes()[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return Err(VetroError::Validation(format!(
            "ai_command name '{s}' must start with a lowercase letter or digit"
        )));
    }
    if !s
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(VetroError::Validation(format!(
            "ai_command name '{s}' may only contain a-z, 0-9, '-'"
        )));
    }
    if s == "help" {
        return Err(VetroError::Validation(
            "ai_command name 'help' is reserved".to_string(),
        ));
    }
    Ok(())
}

/// Validates a strict local loopback URL (`http://127.0.0.1[:port][/path]` or `http://localhost[:port][/path]`).
/// Blocks userinfo spoofing (`http://127.0.0.1@evil.com`), non-loopback hosts, and control chars.
pub fn validate_loopback_url(raw: &str) -> Result<(String, u16, String)> {
    let u = raw.trim();
    if u.is_empty() || u.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(VetroError::Validation("invalid loopback URL".to_string()));
    }
    let rest = u.strip_prefix("http://").ok_or_else(|| {
        VetroError::Validation("local_app URL must start with http://127.0.0.1 or http://localhost".to_string())
    })?;
    let (authority, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if authority.contains('@') || authority.is_empty() {
        return Err(VetroError::Validation("URL authority must not contain userinfo".to_string()));
    }
    let (host, port) = match authority.split_once(':') {
        Some((h, p)) => {
            let parsed = p.parse::<u16>().map_err(|_| {
                VetroError::Validation(format!("invalid port in loopback URL: {u}"))
            })?;
            if parsed == 0 {
                return Err(VetroError::Validation("port cannot be 0".to_string()));
            }
            (h, parsed)
        }
        None => (authority, 80u16),
    };
    if host != "127.0.0.1" && host != "localhost" {
        return Err(VetroError::Validation(format!(
            "only 127.0.0.1 or localhost loopback hosts are allowed, got '{host}'"
        )));
    }
    Ok((host.to_string(), port, path.to_string()))
}

pub fn validate_safe_rel_path(rel: &str) -> Result<()> {
    let s = rel.trim();
    if s.is_empty()
        || s.contains("..")
        || s.starts_with('/')
        || s.starts_with('\\')
        || s.contains(':')
        || s.chars().any(|c| c.is_control())
    {
        return Err(VetroError::Validation(format!(
            "invalid relative bundle path: '{rel}'"
        )));
    }
    Ok(())
}

pub const FORBIDDEN_COMMUNITY_ARCHIVE_EXTS: &[&str] = &[
    ".exe", ".dll", ".ps1", ".bat", ".cmd", ".msi", ".vbs", ".scr", ".com", ".sh", ".lnk", ".hta",
    ".jar",
];

/// Validates a file path inside a community module ZIP archive: blocks path traversal,
/// NUL/control bytes, absolute/drive paths, and executable script/binary extensions.
pub fn validate_community_archive_entry(name: &str) -> Result<()> {
    if name.contains('\0') {
        return Err(VetroError::Validation("archive entry contains NUL byte".into()));
    }
    let normalized = name.replace('\\', "/");
    validate_safe_rel_path(&normalized)?;
    let lower = normalized.to_ascii_lowercase();
    for ext in FORBIDDEN_COMMUNITY_ARCHIVE_EXTS {
        if lower.ends_with(ext) {
            return Err(VetroError::Validation(format!(
                "security block: community module archive forbids executable file '{name}'"
            )));
        }
    }
    Ok(())
}

pub fn validate_module_manifest(manifest: &ModuleManifest, source: ModuleSource) -> Result<()> {
    if manifest.schema_version != 1 {
        return Err(VetroError::Validation(format!(
            "unsupported module schema_version {} (expected 1)",
            manifest.schema_version
        )));
    }
    validate_module_id(&manifest.id)?;
    let name = manifest.name.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(VetroError::Validation(
            "module name must be 1..=64 characters".to_string(),
        ));
    }

    match manifest.kind {
        ModuleKind::LocalApp => {
            let surf = manifest.surface.as_ref().ok_or_else(|| {
                VetroError::Validation("local_app module requires surface.url".to_string())
            })?;
            let url = surf.url.as_deref().ok_or_else(|| {
                VetroError::Validation("local_app module requires surface.url".to_string())
            })?;
            validate_loopback_url(url)?;
            if let Some(h) = surf.health_url.as_deref().filter(|s| !s.trim().is_empty()) {
                validate_loopback_url(h)?;
            }
            if let Some(launch) = &surf.launch {
                let prog = launch.program.trim();
                if prog.is_empty()
                    || prog.chars().count() > 260
                    || prog.chars().any(|c| c.is_control() || matches!(c, '|' | '&' | ';' | '>' | '<'))
                {
                    return Err(VetroError::Validation(
                        "surface.launch.program must be a clean executable path or command name".to_string(),
                    ));
                }
                if prog.split(['/', '\\']).any(|seg| seg == "..") {
                    return Err(VetroError::Validation(
                        "surface.launch.program cannot traverse above the module directory with '..'".to_string(),
                    ));
                }
                if let Some(cwd) = launch.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    if cwd != "." {
                        validate_safe_rel_path(cwd)?;
                    }
                }
                if launch.args.len() > 32 {
                    return Err(VetroError::Validation(
                        "surface.launch.args supports at most 32 arguments".to_string(),
                    ));
                }
            }
        }
        ModuleKind::Bundle => {
            let surf = manifest.surface.as_ref().ok_or_else(|| {
                VetroError::Validation("bundle module requires surface.entry".to_string())
            })?;
            let entry = surf.entry.as_deref().unwrap_or("dist/index.html");
            validate_safe_rel_path(entry)?;
        }
        ModuleKind::Headless => {}
    }

    if let Some(wh) = &manifest.webhook {
        validate_loopback_url(&wh.action_url)?;
    }

    for net in &manifest.permissions.network {
        let trimmed = net.trim();
        if trimmed.is_empty()
            || trimmed.chars().any(|c| c.is_control() || c.is_whitespace() || c == ';')
            || !(trimmed.starts_with("http://127.0.0.1")
                || trimmed.starts_with("http://localhost")
                || trimmed.starts_with("https://"))
        {
            return Err(VetroError::Validation(format!(
                "invalid permissions.network entry: '{net}'"
            )));
        }
    }

    let mut seen_cmds = std::collections::HashSet::new();
    for cmd in &manifest.ai_commands {
        validate_command_name(&cmd.name)?;
        if !seen_cmds.insert(cmd.name.clone()) {
            return Err(VetroError::Validation(format!(
                "duplicate ai_command name: '{}'",
                cmd.name
            )));
        }
        match cmd.handler.handler_type.as_str() {
            "http" => {
                let p = cmd.handler.path.as_deref().unwrap_or("");
                if !p.starts_with('/') || p.chars().any(|c| c.is_control() || c.is_whitespace()) {
                    return Err(VetroError::Validation(format!(
                        "ai_command '{}' http handler requires path starting with '/'",
                        cmd.name
                    )));
                }
                let base_url = manifest
                    .surface
                    .as_ref()
                    .and_then(|s| s.url.as_deref())
                    .ok_or_else(|| {
                        VetroError::Validation(format!(
                            "ai_command '{}' uses http handler but module has no loopback surface.url",
                            cmd.name
                        ))
                    })?;
                validate_loopback_url(base_url)?;
            }
            "host_action" => {
                let act = cmd.handler.action.as_deref().unwrap_or("enqueue");
                if !matches!(act, "enqueue" | "signal_push" | "pulse_update") {
                    return Err(VetroError::Validation(format!(
                        "ai_command '{}' unsupported host_action '{act}'",
                        cmd.name
                    )));
                }
            }
            "local_exec" => {
                if source != ModuleSource::LocalLink {
                    return Err(VetroError::Validation(format!(
                        "security block: community/zip module '{}' is forbidden from declaring local_exec command '{}'",
                        manifest.id, cmd.name
                    )));
                }
                if cmd.handler.argv.is_empty() || cmd.handler.argv[0].trim().is_empty() {
                    return Err(VetroError::Validation(format!(
                        "ai_command '{}' local_exec requires non-empty argv array",
                        cmd.name
                    )));
                }
                if cmd.handler.argv.iter().any(|a| a.contains('\0')) {
                    return Err(VetroError::Validation(format!(
                        "ai_command '{}' argv contains NUL byte",
                        cmd.name
                    )));
                }
                // Block direct shell wrapper invocation to prevent shell-string injection
                let bin_lower = cmd.handler.argv[0].trim().to_ascii_lowercase();
                let is_shell = matches!(
                    bin_lower.as_str(),
                    "cmd" | "cmd.exe" | "sh" | "/bin/sh" | "bash" | "/bin/bash" | "powershell" | "powershell.exe" | "pwsh" | "pwsh.exe"
                );
                let has_shell_exec_flag = cmd.handler.argv.iter().skip(1).any(|a| {
                    let al = a.to_ascii_lowercase();
                    al == "/c" || al == "-c" || al == "-command"
                });
                if is_shell && has_shell_exec_flag {
                    return Err(VetroError::Validation(format!(
                        "ai_command '{}' local_exec forbids shell command strings (invoke executable directly with argv array)",
                        cmd.name
                    )));
                }
            }
            other => {
                return Err(VetroError::Validation(format!(
                    "ai_command '{}' has unknown handler type '{other}'",
                    cmd.name
                )));
            }
        }
    }
    Ok(())
}
