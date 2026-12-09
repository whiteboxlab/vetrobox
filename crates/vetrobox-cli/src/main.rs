use chrono::{Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use clap::{Parser, Subcommand};
use serde::Serialize;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration as StdDuration;
use vetrobox_core::skill_sync;
use vetrobox_core::time_util::{day_range_ms, format_local_hm, logical_date_for_ms, now_ms};
use vetrobox_core::*;

#[derive(Parser)]
#[command(
    name = "vetrobox",
    version,
    about = "VetroBox CLI — Cross-session human-action anchor & schedule ledger for AI agents and humans"
)]
struct Cli {
    /// Emit machine-readable JSON envelope (ideal for AI sessions)
    #[arg(long, global = true)]
    json: bool,

    /// Emit ultra-compact summary items to save LLM context tokens
    #[arg(long, global = true)]
    compact: bool,

    /// Override local data directory (defaults to VETROBOX_DATA_DIR or OS app data)
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,

    /// Caller identity (e.g. claude, gemini, deepseek, gpt, codex, antigravity, manual)
    #[arg(long, global = true, env = "VETROBOX_AGENT", default_value = "cli")]
    agent: String,

    /// Optional AI conversation/session ID recorded as task anchor
    #[arg(long, global = true, env = "VETROBOX_SESSION")]
    session: Option<String>,

    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
#[allow(clippy::large_enum_variant)]
enum Cmd {
    /// Show today's 3-workspace overview (todo, daily, untimed) + recent ideas
    Today,
    /// Show 7-day schedule window
    Week {
        /// Optional anchor YYYY-MM-DD (defaults to logical today)
        #[arg(long)]
        from: Option<String>,
    },
    /// Show untimed tasks (optionally filtered by --effort short|long)
    #[command(alias = "inbox", alias = "ongoing")]
    Untimed {
        /// short | long
        #[arg(long)]
        effort: Option<String>,
        #[arg(long)]
        agent_filter: Option<String>,
    },
    /// Show overdue todos and yesterday's unsettled daily tasks
    Overdue,
    /// List daily recurring tasks and unsettled check-ins
    Daily {
        /// Only show yesterday's unsettled daily occurrences
        #[arg(long)]
        unsettled: bool,
    },
    /// List tasks with rich filters (bucket, effort, status, source, tag, search)
    List {
        /// todo | daily | untimed
        #[arg(long)]
        bucket: Option<String>,
        /// short | long (for untimed tasks)
        #[arg(long)]
        effort: Option<String>,
        #[arg(long)]
        status: Option<String>,
        /// todo | untimed (alias for --bucket)
        #[arg(long)]
        kind: Option<String>,
        #[arg(long)]
        source: Option<String>,
        #[arg(long)]
        tag: Option<String>,
        #[arg(long)]
        search: Option<String>,
        #[arg(long)]
        done_since_hours: Option<i64>,
        #[arg(long)]
        include_archived: bool,
    },
    /// Show full details (including Action Playbook & human completion_note!)
    Show { id: String },
    /// Create a todo (with --due), daily task (--daily), or untimed task (--effort short|long)
    Add(Box<AddArgs>),
    /// Edit any field of an existing task (title, times, bucket, effort, priority, tags, detail, daily schedule)
    Edit(Box<EditArgs>),
    /// Add, check, uncheck, or remove checklist steps on an item (`vb step add|done|undone|rm <id> ...`)
    Step {
        #[command(subcommand)]
        cmd: StepCmd,
    },
    /// Capture, search, edit, remove, or promote fleeting ideas (`vb idea add|list|edit|rm|promote`)
    Idea {
        #[command(subcommand)]
        cmd: IdeaCmd,
    },
    /// Read or update VetroBox workspace settings (`vb config get|set`)
    Config {
        #[command(subcommand)]
        cmd: ConfigCmd,
    },
    /// Mark an item (or daily occurrence via --date) completed, with optional callback note for AI
    Done {
        id: String,
        #[arg(long)]
        note: Option<String>,
        #[arg(long)]
        date: Option<String>,
    },
    /// Skip an item or daily occurrence while preserving the reason in history
    Skip {
        id: String,
        #[arg(long)]
        reason: Option<String>,
        #[arg(long)]
        date: Option<String>,
    },
    /// Reschedule / defer an item to a new start or due time
    Defer {
        id: String,
        #[arg(long)]
        start: Option<String>,
        #[arg(long)]
        due: Option<String>,
    },
    /// Reopen a completed/skipped/overdue item back to pending
    Reopen {
        id: String,
        #[arg(long)]
        date: Option<String>,
    },
    /// Soft-delete an item (reversible via `vetrobox undo`)
    Rm { id: String },
    /// Start count-up stopwatch timer optionally bound to an item
    Start {
        id: Option<String>,
        #[arg(long, default_value = "stopwatch")]
        mode: String,
        #[arg(long)]
        minutes: Option<i64>,
    },
    /// Stop current focus session
    Stop {
        #[arg(long)]
        completed: bool,
        #[arg(long)]
        note: Option<String>,
    },
    /// Deterministic hard-coded analytics report
    Stats {
        #[arg(long, default_value_t = 7)]
        range: i64,
    },
    /// Compact structured review payload tailored for AI weekly/daily coaching
    Review {
        #[arg(long, default_value_t = 7)]
        range: i64,
    },
    /// Show recent AI & manual mutation audit log
    Audit {
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// Undo latest change (or explicit --tx id)
    Undo {
        #[arg(long)]
        tx: Option<String>,
    },
    /// Export schedule to RFC 5545 .ics
    ExportIcs {
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// Import .ics calendar file
    ImportIcs { file: PathBuf },
    /// Send a pure non-blocking ephemeral reminder to VetroBox (returns immediately, never persisted)
    Notify {
        message: String,
        /// Optional concise heading (e.g. "需要确认推送" or "长任务已跑完")
        #[arg(long)]
        title: Option<String>,
        /// info | warn | critical
        #[arg(long, default_value = "info")]
        level: String,
    },
    /// Print or inspect live universal SKILL.md (with synced sub-workbenches) for AI agents
    Skill,
    /// Push or manage sub-workbench signals (`vetrobox signal push ...`)
    Signal {
        #[command(subcommand)]
        cmd: SignalCmd,
    },
    /// Update a sub-workbench status card on the Home screen (`vetrobox widget update ...`)
    Widget {
        #[command(subcommand)]
        cmd: WidgetCmd,
    },
    /// Manage or invoke linked sub-workbenches (`vb mod list|link|spec|init|<id> <cmd>`)
    #[command(name = "mod", alias = "module")]
    Mod {
        #[command(subcommand)]
        cmd: ModCmd,
    },
}

#[derive(clap::Args)]
struct AddArgs {
    title: String,
    /// todo | untimed (inferred automatically from --due / --daily when omitted)
    #[arg(long)]
    kind: Option<String>,
    /// Untimed sub-type: short (default for quick errands) | long (multi-step / cross-day)
    #[arg(long)]
    effort: Option<String>,
    /// low | normal | high | critical
    #[arg(long)]
    priority: Option<String>,
    /// Start time: "now", "+2h", "HH:MM", "tomorrow HH:MM", "YYYY-MM-DD HH:MM", or RFC3339
    #[arg(long)]
    start: Option<String>,
    /// Alias for --due on time-bounded todos
    #[arg(long)]
    end: Option<String>,
    /// Deadline (required for time-bounded todos; supports "+3h", "+2d", "HH:MM", "tomorrow HH:MM", "YYYY-MM-DD HH:MM")
    #[arg(long)]
    due: Option<String>,
    /// Planned duration in minutes
    #[arg(long)]
    minutes: Option<i64>,
    /// Mark as daily recurring task (resets at configurable rollover_hour, default 03:00)
    #[arg(long)]
    daily: bool,
    /// Comma-separated weekdays (mon,tue,wed,thu,fri,sat,sun) or "weekdays"/"everyday"
    #[arg(long)]
    weekdays: Option<String>,
    /// Reminder tier: none | bubble | portrait_card
    #[arg(long)]
    remind: Option<String>,
    #[arg(long)]
    remind_before: Option<i64>,
    /// Tags (repeatable: --tag dev --tag finance)
    #[arg(long = "tag")]
    tags: Vec<String>,
    #[arg(long)]
    project: Option<String>,
    #[arg(long)]
    workspace: Option<String>,
    /// Inline Markdown context explaining what the human should do
    #[arg(long)]
    detail: Option<String>,
    /// Read Markdown detail from a file path
    #[arg(long)]
    detail_file: Option<PathBuf>,
    /// Read Markdown detail from stdin
    #[arg(long)]
    detail_stdin: bool,
    /// Action checklist step (repeatable)
    #[arg(long = "step")]
    steps: Vec<String>,
    /// Clickable reference link in "Label|https://..." or bare URL form (repeatable)
    #[arg(long = "link")]
    links: Vec<String>,
    /// Local file/folder path anchor (repeatable)
    #[arg(long = "path")]
    paths: Vec<String>,
    /// Copyable command/form snippet in "Label|content" form (repeatable)
    #[arg(long = "snippet")]
    snippets: Vec<String>,
    /// Fee / payment note (e.g. "¥120 工本费" or "$10 域名续费")
    #[arg(long)]
    cost: Option<String>,
    /// Required material tag (repeatable)
    #[arg(long = "material")]
    materials: Vec<String>,
}

#[derive(clap::Args)]
struct EditArgs {
    id: String,
    #[arg(long)]
    title: Option<String>,
    /// todo | untimed
    #[arg(long)]
    kind: Option<String>,
    /// short | long
    #[arg(long)]
    effort: Option<String>,
    /// pending | in_progress | completed | overdue | skipped | archived
    #[arg(long)]
    status: Option<String>,
    /// low | normal | high | critical
    #[arg(long)]
    priority: Option<String>,
    #[arg(long)]
    start: Option<String>,
    #[arg(long)]
    due: Option<String>,
    /// Clear deadline and convert todo into an untimed task
    #[arg(long)]
    clear_due: bool,
    #[arg(long)]
    minutes: Option<i64>,
    /// Update daily task start HH:MM (pass "none" to clear)
    #[arg(long)]
    daily_start: Option<String>,
    /// Update daily weekday mask ("everyday", "weekdays", "mon,wed,fri")
    #[arg(long)]
    weekdays: Option<String>,
    /// Replace tags (repeatable)
    #[arg(long = "tag")]
    tags: Vec<String>,
    /// Clear all tags
    #[arg(long)]
    clear_tags: bool,
    #[arg(long)]
    detail: Option<String>,
    #[arg(long)]
    detail_file: Option<PathBuf>,
    #[arg(long)]
    cost: Option<String>,
    #[arg(long)]
    note: Option<String>,
    /// none | bubble | portrait_card
    #[arg(long)]
    remind: Option<String>,
}

#[derive(Subcommand)]
enum StepCmd {
    /// Append a checklist step to an item
    Add { item_id: String, text: String },
    /// Mark a checklist step done (1-based index or step id prefix)
    Done { item_id: String, step: String },
    /// Mark a checklist step not done (1-based index or step id prefix)
    Undone { item_id: String, step: String },
    /// Remove a checklist step (1-based index or step id prefix)
    Rm { item_id: String, step: String },
}

#[derive(Subcommand)]
enum IdeaCmd {
    /// Record a fleeting idea
    Add {
        content: String,
        #[arg(long = "tag")]
        tags: Vec<String>,
        #[arg(long)]
        pin: bool,
    },
    /// List recorded ideas
    List {
        #[arg(long)]
        search: Option<String>,
        #[arg(long, default_value_t = 50)]
        limit: usize,
    },
    /// Edit an existing idea
    Edit {
        id: String,
        #[arg(long)]
        content: Option<String>,
        #[arg(long = "tag")]
        tags: Vec<String>,
        #[arg(long)]
        pin: Option<bool>,
    },
    /// Soft-delete an idea (reversible via `vb undo`)
    Rm { id: String },
    /// Convert an idea into an untimed task (default short) or time-bounded todo (--due)
    Promote {
        id: String,
        /// todo | untimed (inferred automatically if --due is provided)
        #[arg(long)]
        kind: Option<String>,
        /// short | long (for untimed target)
        #[arg(long)]
        effort: Option<String>,
        #[arg(long)]
        start: Option<String>,
        #[arg(long)]
        due: Option<String>,
    },
}

#[derive(Subcommand)]
enum ConfigCmd {
    /// Print current VetroBox workspace settings
    Get,
    /// Update one or more workspace settings
    Set {
        /// Logical day rollover hour (0..=12, default 3)
        #[arg(long)]
        rollover_hour: Option<u8>,
        /// Logical day rollover minute (0..=59, default 0)
        #[arg(long)]
        rollover_minute: Option<u8>,
        /// obsidian | daylight | system
        #[arg(long)]
        theme: Option<String>,
        /// ask | pet | tray | quit
        #[arg(long)]
        close_action: Option<String>,
        /// HH:MM evening check-in prompt time
        #[arg(long)]
        evening_checkin: Option<String>,
        /// Glass blur radius 0..=24
        #[arg(long)]
        glass_blur: Option<f64>,
        /// Background glass opacity 0.15..=0.95
        #[arg(long)]
        bg_opacity: Option<f64>,
    },
}

#[derive(Subcommand)]
enum SignalCmd {
    /// Push a signal/notification from a sub-workbench or script (offline-safe via SQLite WAL)
    Push {
        #[arg(long)]
        module: String,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        summary: Option<String>,
        /// milestone | window | decision | incident
        #[arg(long, default_value = "decision")]
        kind: String,
        /// info | warn | critical
        #[arg(long, default_value = "info")]
        severity: String,
        /// bento_only | queue | pet (portrait_card is forbidden for external modules)
        #[arg(long, default_value = "queue")]
        route_hint: String,
        /// Deduplication key: repeated pushes increment hit_count in place
        #[arg(long)]
        dedup: Option<String>,
        /// Optional TTL in seconds before auto-expiring
        #[arg(long)]
        ttl: Option<i64>,
        /// Action button in "Label|type" or "Label|type:target" form (repeatable)
        #[arg(long = "action")]
        actions: Vec<String>,
        /// Read full PushSignalInput JSON from stdin
        #[arg(long)]
        json_stdin: bool,
    },
    /// Record an action on a sub-workbench signal
    Act {
        /// Signal ID or unambiguous prefix
        id: String,
        /// dismiss | ack | snooze | promote_to_item | enqueue | webhook | open_url | navigate_module
        #[arg(long = "type")]
        action_type: String,
        #[arg(long)]
        action_id: Option<String>,
        /// Optional snooze duration in minutes
        #[arg(long)]
        minutes: Option<i64>,
    },
}

#[derive(Subcommand)]
enum WidgetCmd {
    /// Update the unified Pulse status card for a module
    Update {
        #[arg(long)]
        module: String,
        /// Inline JSON payload for UpsertPulseInput
        #[arg(long = "data", alias = "payload")]
        json_body: Option<String>,
        /// Read JSON payload from file
        #[arg(long)]
        file: Option<PathBuf>,
        /// Read JSON payload from stdin
        #[arg(long)]
        stdin: bool,
        #[arg(long)]
        label: Option<String>,
        #[arg(long)]
        value: Option<String>,
        #[arg(long)]
        delta: Option<String>,
        /// neutral | ok | warn | critical
        #[arg(long)]
        delta_tone: Option<String>,
        /// ok | warn | critical | idle
        #[arg(long)]
        status: Option<String>,
        #[arg(long)]
        footer: Option<String>,
        #[arg(long)]
        pending: Option<i64>,
        #[arg(long)]
        route: Option<String>,
        #[arg(long)]
        ttl: Option<i64>,
    },
}

#[derive(Subcommand)]
enum ModCmd {
    /// Print the authoritative live sub-workbench protocol spec (for AI self-bootstrapping)
    Spec,
    /// Scaffold a clean starter sub-workbench directory (`module.json` + push demo)
    Init {
        dir: PathBuf,
        #[arg(long)]
        id: String,
        #[arg(long)]
        name: String,
        /// headless | local_app | bundle
        #[arg(long, default_value = "headless")]
        kind: String,
        /// Loopback URL for local_app (e.g. http://127.0.0.1:3841)
        #[arg(long)]
        url: Option<String>,
    },
    /// Validate a module.json manifest against VetroBox 2.0 schema & security rules
    Validate {
        path: PathBuf,
        /// local_link | zip | registry
        #[arg(long, default_value = "local_link")]
        source: String,
    },
    /// Link a local module.json (or loopback URL) and auto-sync all installed AI clients
    Link { path_or_url: String },
    /// List linked sub-workbenches
    List {
        #[arg(long)]
        all: bool,
    },
    /// Print L2 on-demand command help schema for a specific module (shorthand: `vb mod <id> help --json`)
    Inspect { id: String },
    /// Enable a linked module (and optionally update notify level: bento|queue|pet)
    Enable {
        id: String,
        #[arg(long)]
        notify: Option<String>,
    },
    /// Disable a linked module and refresh AI client SKILL.md indexes
    Disable { id: String },
    /// Remove a linked module and refresh AI client SKILL.md indexes
    Remove { id: String },
    /// Poll pending action callbacks from the host outbox
    Poll {
        id: String,
        #[arg(long, default_value_t = 0)]
        since: i64,
        #[arg(long, default_value_t = 50)]
        limit: usize,
        /// Mark returned events as consumed immediately
        #[arg(long)]
        ack: bool,
    },
    /// Explicitly re-sync SKILL.md module indexes across all installed local AI clients
    SyncAi,
    /// Explicitly invoke a module-scoped command (`vb mod run <id> <cmd> [args...]`)
    Run {
        id: String,
        command: String,
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Shorthand namespaced dispatch: `vb mod <id> help` or `vb mod <id> <cmd> [args...]`
    #[command(external_subcommand)]
    Dynamic(Vec<String>),
}

#[derive(Serialize)]
struct Envelope<T: Serialize> {
    ok: bool,
    data: T,
}

#[derive(Serialize)]
struct ErrEnvelope {
    ok: bool,
    error: String,
}

fn parse_flexible_dt(raw: &str) -> Result<i64> {
    let s = raw.trim();
    let lower = s.to_lowercase();
    if lower == "now" || s == "现在" {
        return Ok(now_ms());
    }
    // Relative offsets: +30m, +3h, +2d
    if let Some(rest) = lower.strip_prefix('+') {
        if rest.len() >= 2 {
            let (num_s, unit) = rest.split_at(rest.len() - 1);
            if let Ok(n) = num_s.parse::<i64>() {
                let delta_ms = match unit {
                    "m" => Some(n * 60_000),
                    "h" => Some(n * 3_600_000),
                    "d" => Some(n * 86_400_000),
                    _ => None,
                };
                if let Some(d) = delta_ms {
                    return Ok(now_ms() + d);
                }
            }
        }
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return Ok(dt.timestamp_millis());
    }
    if let Ok(ms) = s.parse::<i64>() {
        return Ok(ms);
    }
    let today = Local::now().date_naive();
    if let Some(rest) = lower.strip_prefix("tomorrow ").or_else(|| s.strip_prefix("明天 ")) {
        let t = NaiveTime::parse_from_str(rest.trim(), "%H:%M")
            .map_err(|_| VetroError::Validation(format!("invalid time: {raw}")))?;
        let naive = (today + Duration::days(1)).and_time(t);
        return Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|d| d.timestamp_millis())
            .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
    }
    if let Some(rest) = lower.strip_prefix("today ").or_else(|| s.strip_prefix("今天 ")) {
        let t = NaiveTime::parse_from_str(rest.trim(), "%H:%M")
            .map_err(|_| VetroError::Validation(format!("invalid time: {raw}")))?;
        let naive = today.and_time(t);
        return Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|d| d.timestamp_millis())
            .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
    }
    if let Ok(t) = NaiveTime::parse_from_str(s, "%H:%M") {
        let naive = today.and_time(t);
        return Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|d| d.timestamp_millis())
            .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
    }
    for fmt in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M"] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(s, fmt) {
            return Local
                .from_local_datetime(&naive)
                .earliest()
                .map(|d| d.timestamp_millis())
                .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
        }
    }
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        let naive = d.and_hms_opt(23, 59, 0).unwrap();
        return Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|d| d.timestamp_millis())
            .ok_or_else(|| VetroError::Validation(format!("ambiguous local time: {raw}")));
    }
    Err(VetroError::Validation(format!(
        "cannot parse datetime '{raw}' (expected 'now', '+3h', '+2d', HH:MM, 'tomorrow HH:MM', 'YYYY-MM-DD HH:MM', or RFC3339)"
    )))
}

fn parse_weekday_mask(raw: &str) -> Result<u8> {
    let low = raw.trim().to_lowercase();
    if low == "everyday" || low == "daily" || low == "all" {
        return Ok(127);
    }
    if low == "weekdays" || low == "workdays" {
        return Ok(0b001_1111);
    }
    if low == "weekends" {
        return Ok(0b110_0000);
    }
    let mut mask = 0u8;
    for part in low.split(',') {
        let bit = match part.trim() {
            "mon" | "1" | "周一" => 1,
            "tue" | "2" | "周二" => 2,
            "wed" | "3" | "周三" => 4,
            "thu" | "4" | "周四" => 8,
            "fri" | "5" | "周五" => 16,
            "sat" | "6" | "周六" => 32,
            "sun" | "7" | "0" | "周日" => 64,
            other => {
                return Err(VetroError::Validation(format!("unknown weekday '{other}'")));
            }
        };
        mask |= bit;
    }
    if mask == 0 {
        return Err(VetroError::Validation("weekday mask cannot be empty".into()));
    }
    Ok(mask)
}

fn short_tail_id(id: &str) -> &str {
    let n = id.len();
    if n >= 8 {
        &id[n - 8..]
    } else {
        id
    }
}

fn print_item_line(it: &Item) {
    let sid = short_tail_id(&it.id);
    let badge = if it.is_daily {
        format!(
            "每日 {}",
            it.recurrence
                .as_ref()
                .and_then(|r| r.start_hhmm.as_deref())
                .unwrap_or("随时")
        )
    } else {
        match it.time_kind {
            TimeKind::Todo => {
                let s = it.start_at.map(format_local_hm).unwrap_or_default();
                let d = it.due_at.map(format_local_hm).unwrap_or_default();
                format!("{s}→{d}")
            }
            TimeKind::Untimed => match it.effort {
                TaskEffort::Long => "不限时·长期".to_string(),
                TaskEffort::Short => "不限时·短期".to_string(),
            },
        }
    };
    let detail_mark = if it.has_detail { " [详情]" } else { "" };
    println!(
        "{sid}  [{:<11}]  {:<18}  @{:<10}  {}{}",
        it.status.as_str(),
        badge,
        it.source.agent,
        it.title,
        detail_mark
    );
}

fn run(cli: Cli) -> Result<()> {
    let data_dir = cli.data_dir.unwrap_or_else(default_data_dir);
    let mut store = Store::open_dir(&data_dir)?;
    let actor = ActorContext {
        actor: cli.agent.clone(),
        session_id: cli.session.clone(),
    };
    let settings = store.get_settings()?;
    let now = now_ms();
    let logical_today = logical_date_for_ms(now, settings.rollover_hour, settings.rollover_minute);

    match cli.cmd {
        Cmd::Today => {
            let roll = store.run_rollover(now)?;
            let all = store.list_items(false)?;
            let mut started_todos: Vec<Item> = all
                .iter()
                .filter(|i| {
                    !i.is_daily
                        && i.time_kind == TimeKind::Todo
                        && !matches!(i.status, ItemStatus::Completed | ItemStatus::Skipped | ItemStatus::Archived)
                        && i.start_at.unwrap_or(i.created_at) <= now
                })
                .cloned()
                .collect();
            started_todos.sort_by_key(|i| i.due_at.unwrap_or(i64::MAX));
            let mut upcoming_todos: Vec<Item> = all
                .iter()
                .filter(|i| {
                    !i.is_daily
                        && i.time_kind == TimeKind::Todo
                        && !matches!(i.status, ItemStatus::Completed | ItemStatus::Skipped | ItemStatus::Archived)
                        && i.start_at.unwrap_or(i.created_at) > now
                })
                .cloned()
                .collect();
            upcoming_todos.sort_by_key(|i| i.start_at.unwrap_or(i64::MAX));
            let untimed: Vec<Item> = all
                .iter()
                .filter(|i| {
                    !i.is_daily
                        && i.time_kind == TimeKind::Untimed
                        && !matches!(i.status, ItemStatus::Completed | ItemStatus::Skipped | ItemStatus::Archived)
                })
                .cloned()
                .collect();
            let dailies = store.list_daily_views(&roll.logical_today)?;
            let ideas = store.list_ideas(None, 10)?;
            if cli.json {
                let payload = if cli.compact {
                    serde_json::json!({
                        "logical_today": roll.logical_today,
                        "todo_started": started_todos.iter().map(CompactItem::from).collect::<Vec<_>>(),
                        "todo_upcoming": upcoming_todos.iter().map(CompactItem::from).collect::<Vec<_>>(),
                        "untimed": untimed.iter().map(CompactItem::from).collect::<Vec<_>>(),
                        "dailies": dailies.iter().map(|d| serde_json::json!({
                            "id": d.item.id, "title": d.item.title,
                            "start_hhmm": d.item.recurrence.as_ref().and_then(|r| r.start_hhmm.as_deref()),
                            "status": d.occurrence.status,
                            "streak": d.current_streak, "has_detail": d.item.has_detail
                        })).collect::<Vec<_>>(),
                        "ideas": ideas.iter().map(|x| serde_json::json!({
                            "id": x.id, "content": x.content, "pinned": x.pinned
                        })).collect::<Vec<_>>(),
                        "unsettled_count": roll.unsettled_occurrences.len(),
                        "overdue_count": roll.overdue_items.len(),
                    })
                } else {
                    serde_json::json!({
                        "logical_today": roll.logical_today,
                        "rollover": roll,
                        "todo_started": started_todos,
                        "todo_upcoming": upcoming_todos,
                        "untimed": untimed,
                        "dailies": dailies,
                        "ideas": ideas,
                    })
                };
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: payload })?);
            } else {
                println!(
                    "=== VetroBox ({}) · 刷新点 {:02}:{:02} ===",
                    roll.logical_today, settings.rollover_hour, settings.rollover_minute
                );
                if !roll.unsettled_occurrences.is_empty() || !roll.overdue_items.is_empty() {
                    println!(
                        "! 昨日待确认每日 {} 项 · 已逾期待办 {} 项",
                        roll.unsettled_occurrences.len(),
                        roll.overdue_items.len()
                    );
                }
                println!("\n[待办 · 已开始 ({})]", started_todos.len());
                for it in &started_todos { print_item_line(it); }
                if !upcoming_todos.is_empty() {
                    println!("\n[待办 · 未开始 ({})]", upcoming_todos.len());
                    for it in &upcoming_todos { print_item_line(it); }
                }
                println!("\n[每日任务 ({})]", dailies.len());
                for d in &dailies {
                    let sid = short_tail_id(&d.item.id);
                    let hh = d.item.recurrence.as_ref().and_then(|r| r.start_hhmm.as_deref()).unwrap_or("随时");
                    println!("{sid}  [{:<11}]  {:<5}  连胜 {:>2}天  {}", d.occurrence.status.as_str(), hh, d.current_streak, d.item.title);
                }
                if !untimed.is_empty() {
                    println!("\n[不限时任务 ({})]", untimed.len());
                    for it in &untimed { print_item_line(it); }
                }
                if !ideas.is_empty() {
                    println!("\n[灵感 ({})]", ideas.len());
                    for x in ideas.iter().take(5) {
                        println!("{}  {}", short_tail_id(&x.id), x.content);
                    }
                }
            }
        }
        Cmd::Week { from } => {
            let anchor = from.unwrap_or_else(|| logical_today.clone());
            let d0 = vetrobox_core::time_util::parse_date(&anchor)
                .ok_or_else(|| VetroError::Validation(format!("bad date: {anchor}")))?;
            let (ws, _) = day_range_ms(&anchor, settings.rollover_hour, settings.rollover_minute).unwrap();
            let d7 = (d0 + Duration::days(7)).format("%Y-%m-%d").to_string();
            let (we, _) = day_range_ms(&d7, settings.rollover_hour, settings.rollover_minute).unwrap();
            let items: Vec<Item> = store
                .list_items(false)?
                .into_iter()
                .filter(|i| {
                    i.is_daily
                        || (i.time_kind == TimeKind::Todo
                            && (i.due_at.map(|d| d >= ws && d < we).unwrap_or(false)
                                || i.start_at.map(|s| s >= ws && s < we).unwrap_or(false)))
                })
                .collect();
            if cli.json {
                if cli.compact {
                    let c: Vec<CompactItem> = items.iter().map(CompactItem::from).collect();
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: c })?);
                } else {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: items })?);
                }
            } else {
                println!("=== VetroBox 7日排期 ({anchor} ~ {d7}) ===");
                for it in &items { print_item_line(it); }
            }
        }
        Cmd::Untimed { effort, agent_filter } => {
            let eff_f = effort.as_deref().map(TaskEffort::parse).transpose()?;
            let items: Vec<Item> = store
                .list_items(false)?
                .into_iter()
                .filter(|i| {
                    !i.is_daily
                        && i.time_kind == TimeKind::Untimed
                        && !matches!(i.status, ItemStatus::Completed | ItemStatus::Skipped | ItemStatus::Archived)
                })
                .filter(|i| eff_f.map(|e| i.effort == e).unwrap_or(true))
                .filter(|i| agent_filter.as_ref().map(|af| i.source.agent == *af).unwrap_or(true))
                .collect();
            if cli.json {
                if cli.compact {
                    let c: Vec<CompactItem> = items.iter().map(CompactItem::from).collect();
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: c })?);
                } else {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: items })?);
                }
            } else {
                println!("=== 不限时任务 ({}) ===", items.len());
                for it in &items { print_item_line(it); }
            }
        }
        Cmd::Overdue => {
            let roll = store.run_rollover(now)?;
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: roll })?);
            } else {
                println!("=== 昨日待确认每日任务 ({}) ===", roll.unsettled_occurrences.len());
                for u in &roll.unsettled_occurrences {
                    println!("{}  {}  {}", short_tail_id(&u.occurrence.item_id), u.occurrence.logical_date, u.item_title);
                }
                println!("=== 已逾期待办 ({}) ===", roll.overdue_items.len());
                for it in &roll.overdue_items { print_item_line(it); }
            }
        }
        Cmd::Daily { unsettled } => {
            let roll = store.run_rollover(now)?;
            if unsettled {
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: roll.unsettled_occurrences })?);
                } else {
                    for u in &roll.unsettled_occurrences {
                        println!("{}  {}  {}", short_tail_id(&u.occurrence.item_id), u.occurrence.logical_date, u.item_title);
                    }
                }
            } else {
                let dailies = store.list_daily_views(&roll.logical_today)?;
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: dailies })?);
                } else {
                    println!("=== 每日任务 ({}) ===", roll.logical_today);
                    for d in &dailies {
                        let hh = d.item.recurrence.as_ref().and_then(|r| r.start_hhmm.as_deref()).unwrap_or("随时");
                        println!("{}  [{:<11}]  {:<5}  连胜 {:>2}天  {}", short_tail_id(&d.item.id), d.occurrence.status.as_str(), hh, d.current_streak, d.item.title);
                    }
                }
            }
        }
        Cmd::List {
            bucket,
            effort,
            status,
            kind,
            source,
            tag,
            search,
            done_since_hours,
            include_archived,
        } => {
            let st_f = status.as_deref().map(ItemStatus::parse).transpose()?;
            let k_f = kind.as_deref().map(TimeKind::parse).transpose()?;
            let eff_f = effort.as_deref().map(TaskEffort::parse).transpose()?;
            let cutoff = done_since_hours.map(|h| now - h * 3_600_000);
            let search_lc = search.as_deref().map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());
            let tag_lc = tag.as_deref().map(|s| s.trim().trim_start_matches('#').to_ascii_lowercase()).filter(|s| !s.is_empty());
            let items: Vec<Item> = store
                .list_items(include_archived)?
                .into_iter()
                .filter(|i| match bucket.as_deref().map(|b| b.to_ascii_lowercase()).as_deref() {
                    Some("todo") => !i.is_daily && i.time_kind == TimeKind::Todo,
                    Some("daily") => i.is_daily,
                    Some("untimed") => !i.is_daily && i.time_kind == TimeKind::Untimed,
                    Some(_) => false,
                    None => true,
                })
                .filter(|i| st_f.map(|s| i.status == s).unwrap_or(true))
                .filter(|i| k_f.map(|k| !i.is_daily && i.time_kind == k).unwrap_or(true))
                .filter(|i| eff_f.map(|e| !i.is_daily && i.time_kind == TimeKind::Untimed && i.effort == e).unwrap_or(true))
                .filter(|i| source.as_ref().map(|a| i.source.agent == *a).unwrap_or(true))
                .filter(|i| {
                    tag_lc
                        .as_ref()
                        .map(|tg| i.tags.iter().any(|t| t.eq_ignore_ascii_case(tg)))
                        .unwrap_or(true)
                })
                .filter(|i| {
                    search_lc
                        .as_ref()
                        .map(|kw| {
                            i.title.to_ascii_lowercase().contains(kw)
                                || i.playbook
                                    .as_ref()
                                    .map(|p| p.summary_md.to_ascii_lowercase().contains(kw))
                                    .unwrap_or(false)
                        })
                        .unwrap_or(true)
                })
                .filter(|i| cutoff.map(|c| i.completed_at.map(|t| t >= c).unwrap_or(false)).unwrap_or(true))
                .collect();
            if cli.json {
                if cli.compact {
                    let c: Vec<CompactItem> = items.iter().map(CompactItem::from).collect();
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: c })?);
                } else {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: items })?);
                }
            } else {
                for it in &items { print_item_line(it); }
            }
        }
        Cmd::Show { id } => {
            let it = store.get_item(&id)?;
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: it })?);
            } else {
                println!("ID:     {}", it.id);
                println!("标题:   {}", it.title);
                let bucket_lbl = if it.is_daily {
                    "每日任务".to_string()
                } else if it.time_kind == TimeKind::Todo {
                    "待办任务".to_string()
                } else {
                    format!("不限时({})", it.effort.as_str())
                };
                println!("板块:   {} | 状态: {} | 优先级: {}", bucket_lbl, it.status.as_str(), it.priority.as_str());
                println!("来源:   @{} (session={:?}, workspace={:?})", it.source.agent, it.source.session_id, it.source.workspace);
                if let Some(cn) = &it.completion_note {
                    println!("完成回填: {cn}");
                }
                if let Some(pb) = &it.playbook {
                    if !pb.summary_md.is_empty() {
                        println!("\n--- 执行说明 ---\n{}", pb.summary_md);
                    }
                    if !pb.steps.is_empty() {
                        println!("\n--- 分步清单 ---");
                        for (idx, st) in pb.steps.iter().enumerate() {
                            println!("  {}. [{}] {}", idx + 1, if st.done { "x" } else { " " }, st.text);
                        }
                    }
                    if !pb.links.is_empty() {
                        println!("\n--- 相关链接 ---");
                        for l in &pb.links { println!("  {} -> {}", l.label, l.url); }
                    }
                    if let Some(c) = &pb.cost_note {
                        println!("\n费用/预算: {c}");
                    }
                }
            }
        }
        Cmd::Add(args) => handle_add(*args, &mut store, &data_dir, &cli.agent, cli.session.clone(), &actor, cli.json)?,
        Cmd::Edit(args) => handle_edit(*args, &mut store, &data_dir, &cli.agent, &actor, cli.json)?,
        Cmd::Step { cmd } => {
            let updated = match cmd {
                StepCmd::Add { item_id, text } => {
                    store.mutate_item_step(&item_id, "add", None, Some(&text), &actor)?
                }
                StepCmd::Done { item_id, step } => {
                    store.mutate_item_step(&item_id, "done", Some(&step), None, &actor)?
                }
                StepCmd::Undone { item_id, step } => {
                    store.mutate_item_step(&item_id, "undone", Some(&step), None, &actor)?
                }
                StepCmd::Rm { item_id, step } => {
                    store.mutate_item_step(&item_id, "rm", Some(&step), None, &actor)?
                }
            };
            ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, Some(updated.id.clone()));
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: updated })?);
            } else {
                println!("已更新步骤 · {}", updated.title);
            }
        }
        Cmd::Idea { cmd } => match cmd {
            IdeaCmd::Add { content, tags, pin } => {
                let created = store.create_idea(
                    CreateIdeaInput {
                        content,
                        tags: if tags.is_empty() { None } else { Some(tags) },
                        pinned: Some(pin),
                        source_agent: Some(cli.agent.clone()),
                    },
                    &actor,
                )?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, None);
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: created })?);
                } else {
                    println!("已记录灵感 {} · {}", short_tail_id(&created.id), created.content);
                }
            }
            IdeaCmd::List { search, limit } => {
                let list = store.list_ideas(search.as_deref(), limit)?;
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: list })?);
                } else {
                    for x in &list {
                        let pin_mark = if x.pinned { "*" } else { " " };
                        println!("{} {}  {}", short_tail_id(&x.id), pin_mark, x.content);
                    }
                }
            }
            IdeaCmd::Edit { id, content, tags, pin } => {
                let up = store.update_idea(
                    &id,
                    UpdateIdeaInput {
                        content,
                        tags: if tags.is_empty() { None } else { Some(tags) },
                        pinned: pin,
                    },
                    &actor,
                )?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, None);
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: up })?);
                } else {
                    println!("已更新灵感 {} · {}", short_tail_id(&up.id), up.content);
                }
            }
            IdeaCmd::Rm { id } => {
                let rm = store.delete_idea(&id, &actor)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, None);
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: rm })?);
                } else {
                    println!("已删除灵感 {}（可用 vb undo 撤回）", short_tail_id(&rm.id));
                }
            }
            IdeaCmd::Promote { id, kind, effort, start, due } => {
                let start_ms = start.as_deref().map(parse_flexible_dt).transpose()?;
                let due_ms = due.as_deref().map(parse_flexible_dt).transpose()?;
                let target_kind = match kind.as_deref() {
                    Some(k) => TimeKind::parse(k)?,
                    None if due_ms.is_some() => TimeKind::Todo,
                    None => TimeKind::Untimed,
                };
                let eff = effort.as_deref().map(TaskEffort::parse).transpose()?;
                let created = store.promote_idea(&id, target_kind, eff, start_ms, due_ms, &actor)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, Some(created.id.clone()));
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: created })?);
                } else {
                    println!("已将灵感转为任务 {} · {}", short_tail_id(&created.id), created.title);
                }
            }
        },
        Cmd::Config { cmd } => match cmd {
            ConfigCmd::Get => {
                let cfg = store.get_settings()?;
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: cfg })?);
                } else {
                    println!(
                        "刷新点: {:02}:{:02} | 主题: {} | 关闭动作: {} | 晚间提醒: {}",
                        cfg.rollover_hour, cfg.rollover_minute, cfg.theme, cfg.close_action, cfg.evening_checkin_hhmm
                    );
                }
            }
            ConfigCmd::Set {
                rollover_hour,
                rollover_minute,
                theme,
                close_action,
                evening_checkin,
                glass_blur,
                bg_opacity,
            } => {
                let mut cfg = store.get_settings()?;
                if let Some(h) = rollover_hour { cfg.rollover_hour = h; }
                if let Some(m) = rollover_minute { cfg.rollover_minute = m; }
                if let Some(t) = theme { cfg.theme = t; }
                if let Some(ca) = close_action {
                    if !matches!(ca.as_str(), "ask" | "pet" | "tray" | "quit") {
                        return Err(VetroError::Validation(format!(
                            "invalid close_action '{ca}' (expected ask|pet|tray|quit)"
                        )));
                    }
                    cfg.close_action = ca;
                }
                if let Some(ev) = evening_checkin { cfg.evening_checkin_hhmm = ev; }
                if let Some(gb) = glass_blur { cfg.glass_blur = gb; }
                if let Some(bo) = bg_opacity { cfg.bg_opacity = bo; }
                let saved = store.update_settings(cfg)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, None);
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: saved })?);
                } else {
                    println!("已更新配置（刷新点 {:02}:{:02} · 主题 {} · 关闭动作 {}）", saved.rollover_hour, saved.rollover_minute, saved.theme, saved.close_action);
                }
            }
        },
        Cmd::Done { id, note, date } => {
            let target = store.get_item(&id)?;
            if target.is_daily {
                let ld = date.unwrap_or_else(|| logical_today.clone());
                let occ = store.settle_daily_occurrence(&target.id, &ld, ItemStatus::Completed, note, None, &actor)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, Some(format!("打卡完成：{}", target.title)), Some(target.id.clone()));
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: occ })?);
                } else {
                    println!("已完成每日项 {} ({ld})", target.title);
                }
            } else {
                let done = store.complete_item(&target.id, note, &actor)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, Some(format!("已完成：{}", done.title)), Some(done.id.clone()));
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: done })?);
                } else {
                    println!("已完成 {} · {}", &done.id[..8], done.title);
                }
            }
        }
        Cmd::Skip { id, reason, date } => {
            let target = store.get_item(&id)?;
            if target.is_daily {
                let ld = date.unwrap_or_else(|| logical_today.clone());
                let occ = store.settle_daily_occurrence(&target.id, &ld, ItemStatus::Skipped, None, reason, &actor)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, Some(target.id.clone()));
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: occ })?);
                } else {
                    println!("已跳过每日项 {} ({ld})", target.title);
                }
            } else {
                let sk = store.skip_item(&target.id, reason, &actor)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, Some(sk.id.clone()));
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: sk })?);
                } else {
                    println!("已跳过 {} · {}", &sk.id[..8], sk.title);
                }
            }
        }
        Cmd::Defer { id, start, due } => {
            let ns = start.as_deref().map(parse_flexible_dt).transpose()?;
            let nd = due.as_deref().map(parse_flexible_dt).transpose()?;
            let up = store.defer_item(&id, ns, nd, &actor)?;
            ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, Some(up.id.clone()));
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: up })?);
            } else {
                println!("已顺延 {} · {}", &up.id[..8], up.title);
            }
        }
        Cmd::Reopen { id, date } => {
            let target = store.get_item(&id)?;
            if target.is_daily {
                let ld = date.unwrap_or_else(|| logical_today.clone());
                let occ = store.settle_daily_occurrence(&target.id, &ld, ItemStatus::Pending, None, None, &actor)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, Some(target.id.clone()));
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: occ })?);
                } else {
                    println!("已重开每日项 {} ({ld})", target.title);
                }
            } else {
                let up = store.update_item(&target.id, UpdateItemInput { status: Some(ItemStatus::Pending), ..Default::default() }, &actor)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, Some(up.id.clone()));
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: up })?);
                } else {
                    println!("已重开 {} · {}", &up.id[..8], up.title);
                }
            }
        }
        Cmd::Rm { id } => {
            let rm = store.delete_item(&id, &actor)?;
            ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, Some(rm.id.clone()));
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: rm })?);
            } else {
                println!("已删除 {}（可用 vetrobox undo 撤回）", rm.title);
            }
        }
        Cmd::Start { id, mode, minutes } => {
            let fs = store.start_focus(id.as_deref(), &mode, minutes)?;
            ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, Some("专注计时已开始".into()), fs.item_id.clone());
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: fs })?);
            } else {
                println!("专注开始 ({})", fs.mode);
            }
        }
        Cmd::Stop { completed, note } => {
            let fs = store.stop_focus(completed, note, None)?;
            ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, Some("专注计时已结束".into()), None);
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: fs })?);
            } else if let Some(s) = fs {
                println!("专注结束 · 耗时 {} 分 {} 秒", s.elapsed_sec / 60, s.elapsed_sec % 60);
            } else {
                println!("当前没有进行中的专注会话");
            }
        }
        Cmd::Stats { range } => {
            let rep = store.analytics(range, None)?;
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: rep })?);
            } else {
                println!("=== VetroBox 近 {range} 天统计 (截至 {}) ===", rep.logical_today);
                println!("完成任务: {}/{} | 逾期: {} | 长期进行中: {}", rep.completed_items, rep.total_items, rep.overdue_items, rep.ongoing_items);
                println!("每日打卡完成率: {:.1}% | 当前最高连胜: {} 天 | 专注总计: {} 分钟", rep.daily_completion_rate, rep.best_active_streak, rep.total_focus_min);
                println!("平均计划/实际耗时: {:.1} / {:.1} 分钟 | 平均拖延偏移: {:+.1} 分钟", rep.avg_planned_min, rep.avg_actual_min, rep.avg_procrastination_min);
            }
        }
        Cmd::Review { range } => {
            let rep = store.analytics(range, None)?;
            let roll = store.run_rollover(now)?;
            let review = serde_json::json!({
                "range_days": rep.range_days,
                "logical_today": rep.logical_today,
                "completed_vs_total": [rep.completed_items, rep.total_items],
                "daily_completion_rate_pct": rep.daily_completion_rate,
                "best_active_streak_days": rep.best_active_streak,
                "total_focus_min": rep.total_focus_min,
                "avg_planned_vs_actual_min": [rep.avg_planned_min, rep.avg_actual_min],
                "avg_procrastination_min": rep.avg_procrastination_min,
                "by_agent": rep.by_agent,
                "skip_reasons": rep.skip_reasons,
                "unsettled_daily_count": roll.unsettled_occurrences.len(),
                "overdue_titles": roll.overdue_items.iter().map(|i| &i.title).collect::<Vec<_>>(),
            });
            println!("{}", serde_json::to_string_pretty(&Envelope { ok: true, data: review })?);
        }
        Cmd::Audit { limit } => {
            let rows = store.list_audit(limit)?;
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: rows })?);
            } else {
                for r in rows {
                    let mark = if r.undone { "[已撤回]" } else { "        " };
                    println!("{}  {}  @{:<10}  {}", &r.tx_id[..8], mark, r.actor, r.summary);
                }
            }
        }
        Cmd::Undo { tx } => {
            let undone = store.undo(tx.as_deref())?;
            ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, Some(format!("已撤回：{}", undone.summary)), Some(undone.entity_id.clone()));
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: undone })?);
            } else {
                println!("已撤回：{}", undone.summary);
            }
        }
        Cmd::ExportIcs { out } => {
            let items = store.list_items(false)?;
            let content = ics::export_ics(&items);
            if let Some(p) = out {
                std::fs::write(&p, content)?;
                println!("已导出 {} 条至 {}", items.len(), p.display());
            } else {
                print!("{content}");
            }
        }
        Cmd::ImportIcs { file } => {
            let raw = std::fs::read_to_string(file)?;
            let parsed = ics::parse_ics(&raw)?;
            let mut count = 0usize;
            for inp in parsed {
                store.create_item(inp, &actor)?;
                count += 1;
            }
            ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, Some(format!("导入 {count} 条 ICS 日程")), None);
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: serde_json::json!({"imported": count}) })?);
            } else {
                println!("已导入 {count} 条日程");
            }
        }
        Cmd::Notify { message, title, level } => {
            let clean_level = match level.trim().to_ascii_lowercase().as_str() {
                "warn" | "warning" => "warn",
                "critical" | "error" => "critical",
                _ => "info",
            };
            let notice = TransientNotice {
                id: new_id(),
                agent: cli.agent.clone(),
                title: title.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()),
                message: message.trim().to_string(),
                level: clean_level.to_string(),
                created_at: now,
            };
            let sent = ipc::try_notify_gui_with_payload(
                &data_dir,
                "notify",
                &cli.agent,
                Some(notice.message.clone()),
                None,
                serde_json::to_value(&notice).ok(),
            );
            if cli.json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({
                            "delivered": sent,
                            "notice": notice,
                        })
                    })?
                );
            } else if sent {
                println!("已发送非阻塞提醒至 VetroBox");
            } else {
                println!("VetroBox 桌面端未运行（已跳过即时提醒，不持久化）");
            }
        }
        Cmd::Skill => {
            let mods = store.list_modules(true)?;
            let (rendered, _) = skill_sync::render_skill_md(None, &mods);
            print!("{rendered}");
        }
        Cmd::Signal { cmd } => match cmd {
            SignalCmd::Push {
                module,
                title,
                summary,
                kind,
                severity,
                route_hint,
                dedup,
                ttl,
                actions,
                json_stdin,
            } => {
                let input: PushSignalInput = if json_stdin {
                    let mut buf = String::new();
                    std::io::stdin().read_to_string(&mut buf)?;
                    let mut parsed: PushSignalInput = serde_json::from_str(&buf)?;
                    if parsed.module_id.trim().is_empty() {
                        parsed.module_id = module;
                    }
                    parsed
                } else {
                    let t = title.ok_or_else(|| {
                        VetroError::Validation("--title is required unless --json-stdin is set".into())
                    })?;
                    let parsed_actions = parse_cli_signal_actions(&actions)?;
                    PushSignalInput {
                        module_id: module,
                        module_label: None,
                        dedup_key: dedup,
                        kind: Some(SignalKind::parse(&kind)?),
                        severity: Some(SignalSeverity::parse(&severity)?),
                        route_hint: Some(SignalRouteHint::parse(&route_hint)?),
                        title: t,
                        summary,
                        metric: None,
                        actions: if parsed_actions.is_empty() {
                            None
                        } else {
                            Some(parsed_actions)
                        },
                        expires_at: None,
                        ttl_sec: ttl,
                    }
                };
                let sig = store.push_signal(input)?;
                let wake_pet = sig.route_hint == SignalRouteHint::Pet
                    || sig.severity == SignalSeverity::Critical;
                if wake_pet {
                    ipc::try_notify_gui_with_payload(
                        &data_dir,
                        "signal_arrived",
                        &format!("mod:{}", sig.module_id),
                        None,
                        None,
                        serde_json::to_value(&sig).ok(),
                    );
                } else {
                    ipc::try_notify_gui(
                        &data_dir,
                        "db_changed",
                        &format!("mod:{}", sig.module_id),
                        None,
                        None,
                    );
                }
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: sig })?);
                } else {
                    println!(
                        "已推送信号 {} [{} · ×{}] {}",
                        &sig.id[..8.min(sig.id.len())],
                        sig.severity.as_str(),
                        sig.hit_count,
                        sig.title
                    );
                }
            }
            SignalCmd::Act {
                id,
                action_type,
                action_id,
                minutes,
            } => {
                let exact_id = store.resolve_signal_id(&id)?;
                let parsed_type = SignalActionType::parse(&action_type)?;
                let payload = minutes.map(|m| serde_json::json!({ "minutes": m }));
                let res = store.act_signal(&exact_id, parsed_type, action_id.as_deref(), payload)?;
                ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, None, None);
                if cli.json {
                    println!(
                        "{}",
                        serde_json::to_string(&Envelope {
                            ok: true,
                            data: res
                        })?
                    );
                } else {
                    println!(
                        "{}",
                        res.message
                            .unwrap_or_else(|| format!("已更新信号 {}", &exact_id[..8.min(exact_id.len())]))
                    );
                }
            }
        },
        Cmd::Widget { cmd } => match cmd {
            WidgetCmd::Update {
                module,
                json_body,
                file,
                stdin,
                label,
                value,
                delta,
                delta_tone,
                status,
                footer,
                pending,
                route,
                ttl,
            } => {
                let mut input: UpsertPulseInput = if let Some(raw) = json_body {
                    serde_json::from_str(&raw)?
                } else if let Some(fp) = file {
                    let raw = std::fs::read_to_string(fp)?;
                    serde_json::from_str(&raw)?
                } else if stdin {
                    let mut buf = String::new();
                    std::io::stdin().read_to_string(&mut buf)?;
                    serde_json::from_str(&buf)?
                } else {
                    UpsertPulseInput {
                        module_id: module.clone(),
                        label: label.ok_or_else(|| {
                            VetroError::Validation("--label or --data/--stdin is required".into())
                        })?,
                        value: value.ok_or_else(|| {
                            VetroError::Validation("--value or --data/--stdin is required".into())
                        })?,
                        delta,
                        delta_tone: delta_tone.as_deref().map(DeltaTone::parse).transpose()?,
                        status: status.as_deref().map(PulseStatus::parse).transpose()?,
                        footer_text: footer,
                        pending_count: pending,
                        target_route: route,
                        ttl_sec: ttl,
                    }
                };
                input.module_id = module.clone();
                let widget = store.upsert_pulse_widget(&module, input)?;
                ipc::try_notify_gui(&data_dir, "widgets_changed", &format!("mod:{module}"), None, None);
                if cli.json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: widget })?);
                } else {
                    println!(
                        "已更新卡片 [{}] {} = {} ({})",
                        widget.module_id,
                        widget.label,
                        widget.value,
                        widget.status.as_str()
                    );
                }
            }
        },
        Cmd::Mod { cmd } => handle_mod_cmd(cmd, &mut store, &data_dir, cli.json)?,
    }
    Ok(())
}

fn handle_add(
    args: AddArgs,
    store: &mut Store,
    data_dir: &Path,
    agent: &str,
    session: Option<String>,
    actor: &ActorContext,
    as_json: bool,
) -> Result<()> {
    let mut summary_md = args.detail.unwrap_or_default();
    if let Some(fp) = args.detail_file {
        summary_md = std::fs::read_to_string(fp)?;
    } else if args.detail_stdin {
        let mut buf = String::new();
        std::io::stdin().read_to_string(&mut buf)?;
        summary_md = buf;
    }
    let pb = ActionPlaybook {
        summary_md,
        steps: args
            .steps
            .into_iter()
            .map(|t| ChecklistStep { id: new_id(), text: t, done: false })
            .collect(),
        links: args
            .links
            .into_iter()
            .map(|raw| {
                if let Some((l, u)) = raw.split_once('|') {
                    AnchorLink { label: l.trim().to_string(), url: u.trim().to_string() }
                } else {
                    AnchorLink { label: raw.trim().to_string(), url: raw.trim().to_string() }
                }
            })
            .collect(),
        local_paths: args.paths,
        copy_snippets: args
            .snippets
            .into_iter()
            .map(|raw| {
                if let Some((l, c)) = raw.split_once('|') {
                    CopySnippet { label: l.trim().to_string(), content: c.to_string() }
                } else {
                    CopySnippet { label: "命令".to_string(), content: raw }
                }
            })
            .collect(),
        cost_note: args.cost,
        materials: args.materials,
    };
    let start_ms = args.start.as_deref().map(parse_flexible_dt).transpose()?;
    let end_ms = args.end.as_deref().map(parse_flexible_dt).transpose()?;
    let due_ms = args.due.as_deref().map(parse_flexible_dt).transpose()?;
    let raw_kind_lower = args.kind.as_deref().map(|s| s.trim().to_ascii_lowercase());
    let parsed_kind = args.kind.as_deref().map(TimeKind::parse).transpose()?;
    let parsed_effort = match args.effort.as_deref() {
        Some(e) => Some(TaskEffort::parse(e)?),
        None if raw_kind_lower.as_deref() == Some("ongoing") => Some(TaskEffort::Long),
        None => None,
    };
    let rec = if args.daily || args.weekdays.is_some() {
        let mask = match args.weekdays.as_deref() {
            Some(w) => parse_weekday_mask(w)?,
            None => 127,
        };
        let hhmm = start_ms.map(|ms| {
            chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ms)
                .unwrap()
                .with_timezone(&Local)
                .format("%H:%M")
                .to_string()
        });
        Some(RecurrenceRule {
            weekday_mask: mask,
            start_hhmm: hhmm,
            duration_min: args.minutes,
        })
    } else {
        None
    };
    let ws = args
        .workspace
        .or_else(|| std::env::current_dir().ok().map(|p| p.display().to_string()));
    let created = store.create_item(
        CreateItemInput {
            title: args.title,
            time_kind: parsed_kind,
            effort: parsed_effort,
            priority: args.priority.as_deref().map(Priority::parse).transpose()?,
            tags: Some(args.tags),
            start_at: start_ms,
            end_at: end_ms,
            due_at: due_ms,
            planned_min: args.minutes,
            is_daily: Some(args.daily || rec.is_some()),
            recurrence: rec,
            reminder_tier: args.remind.as_deref().map(ReminderTier::parse).transpose()?,
            remind_before_min: args.remind_before,
            source: Some(SourceAnchor {
                agent: agent.to_string(),
                session_id: session,
                workspace: ws,
                project: args.project,
            }),
            playbook: if pb.is_empty() { None } else { Some(pb) },
            ..Default::default()
        },
        actor,
    )?;
    let msg = format!("@{} 新增：{}", created.source.agent, created.title);
    ipc::try_notify_gui(data_dir, "db_changed", agent, Some(msg), Some(created.id.clone()));
    if as_json {
        println!("{}", serde_json::to_string(&Envelope { ok: true, data: created })?);
    } else {
        println!("已创建 {} · {}", short_tail_id(&created.id), created.title);
    }
    Ok(())
}

fn handle_edit(
    args: EditArgs,
    store: &mut Store,
    data_dir: &Path,
    agent: &str,
    actor: &ActorContext,
    as_json: bool,
) -> Result<()> {
    let cur = store.get_item(&args.id)?;
    let mut patch = UpdateItemInput {
        title: args.title,
        time_kind: args.kind.as_deref().map(TimeKind::parse).transpose()?,
        effort: args.effort.as_deref().map(TaskEffort::parse).transpose()?,
        status: args.status.as_deref().map(ItemStatus::parse).transpose()?,
        priority: args.priority.as_deref().map(Priority::parse).transpose()?,
        start_at: args.start.as_deref().map(parse_flexible_dt).transpose()?.map(Some),
        due_at: if args.clear_due {
            Some(None)
        } else {
            args.due.as_deref().map(parse_flexible_dt).transpose()?.map(Some)
        },
        planned_min: args.minutes.map(Some),
        completion_note: args.note.map(Some),
        reminder_tier: args.remind.as_deref().map(ReminderTier::parse).transpose()?,
        ..Default::default()
    };
    if args.clear_tags {
        patch.tags = Some(Vec::new());
    } else if !args.tags.is_empty() {
        patch.tags = Some(args.tags);
    }
    if args.daily_start.is_some() || args.weekdays.is_some() {
        let mut rec = cur.recurrence.clone().unwrap_or(RecurrenceRule {
            weekday_mask: 127,
            start_hhmm: None,
            duration_min: cur.planned_min,
        });
        if let Some(ds) = args.daily_start {
            let trimmed = ds.trim();
            if trimmed.eq_ignore_ascii_case("none") || trimmed.is_empty() {
                rec.start_hhmm = None;
            } else {
                rec.start_hhmm = Some(trimmed.to_string());
            }
        }
        if let Some(wd) = args.weekdays {
            rec.weekday_mask = parse_weekday_mask(&wd)?;
        }
        patch.recurrence = Some(Some(rec));
    }
    if args.detail.is_some() || args.detail_file.is_some() || args.cost.is_some() {
        let mut pb = cur.playbook.clone().unwrap_or_default();
        if let Some(fp) = args.detail_file {
            pb.summary_md = std::fs::read_to_string(fp)?;
        } else if let Some(d) = args.detail {
            pb.summary_md = d;
        }
        if let Some(c) = args.cost {
            pb.cost_note = if c.trim().is_empty() { None } else { Some(c) };
        }
        patch.playbook = Some(if pb.is_empty() { None } else { Some(pb) });
    }
    let up = store.update_item(&cur.id, patch, actor)?;
    ipc::try_notify_gui(data_dir, "db_changed", agent, None, Some(up.id.clone()));
    if as_json {
        println!("{}", serde_json::to_string(&Envelope { ok: true, data: up })?);
    } else {
        println!("已更新 {} · {}", short_tail_id(&up.id), up.title);
    }
    Ok(())
}

fn parse_cli_signal_actions(raw_list: &[String]) -> Result<Vec<SignalAction>> {
    let mut out = Vec::new();
    for (idx, item) in raw_list.iter().enumerate() {
        let Some((label, spec)) = item.split_once('|') else {
            return Err(VetroError::Validation(format!(
                "invalid --action '{item}' (expected 'Label|type' or 'Label|type:target')"
            )));
        };
        let (type_s, target_opt) = match spec.split_once(':') {
            Some((t, tgt)) => (t.trim(), Some(tgt.trim().to_string())),
            None => (spec.trim(), None),
        };
        let action_type = SignalActionType::parse(type_s)?;
        let minutes = if action_type == SignalActionType::Snooze {
            target_opt.as_deref().and_then(|s| s.parse::<i64>().ok())
        } else {
            None
        };
        out.push(SignalAction {
            id: format!("act-{}", idx + 1),
            label: label.trim().to_string(),
            style: if idx == 0 { "primary" } else { "subtle" }.to_string(),
            action_type,
            target: if action_type == SignalActionType::Snooze {
                None
            } else {
                target_opt
            },
            minutes,
            payload: None,
        });
    }
    Ok(out)
}

fn scaffold_module(dir: &Path, id: &str, name: &str, kind: ModuleKind, url: Option<String>) -> Result<PathBuf> {
    validate_module_id(id)?;
    if name.trim().is_empty() {
        return Err(VetroError::Validation("module --name cannot be empty".into()));
    }
    std::fs::create_dir_all(dir)?;
    let surface = match kind {
        ModuleKind::Headless => None,
        ModuleKind::LocalApp => {
            let u = url.unwrap_or_else(|| "http://127.0.0.1:3841".to_string());
            validate_loopback_url(&u)?;
            Some(ModuleSurfaceConfig {
                surface_type: "local_app".to_string(),
                url: Some(u.clone()),
                entry: None,
                health_url: Some(format!("{}/health", u.trim_end_matches('/'))),
                transparent: true,
                start_hint: Some("python -m http.server 3841".to_string()),
                mode: Some("auto".to_string()),
            })
        }
        ModuleKind::Bundle => {
            let dist = dir.join("dist");
            std::fs::create_dir_all(&dist)?;
            let html = format!(
                r#"<!doctype html>
<html lang="zh-CN" data-theme="obsidian">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{name}</title>
  <style>
    html, body {{ margin: 0; padding: 24px; background: transparent; color: var(--text-primary, #f4f5f7); font-family: var(--font-sans, Inter, sans-serif); }}
    .card {{ background: var(--glass-card-bg, rgba(255,255,255,0.05)); border: 1px solid var(--hairline, rgba(255,255,255,0.08)); border-radius: 14px; padding: 18px; max-width: 560px; }}
  </style>
  <script src="/_sdk/bridge.js"></script>
</head>
<body>
  <div class="card">
    <h2 style="margin:0 0 8px 0;font-size:18px;">{name}</h2>
    <p style="margin:0;color:var(--text-secondary, rgba(238,240,244,0.85));font-size:13px;">已挂载到 VetroBox 透明玻璃舞台，自动同步暗色黑曜与亮色白瓷主题。</p>
  </div>
</body>
</html>
"#
            );
            std::fs::write(dist.join("index.html"), html)?;
            Some(ModuleSurfaceConfig {
                surface_type: "bundle".to_string(),
                url: None,
                entry: Some("dist/index.html".to_string()),
                health_url: None,
                transparent: true,
                start_hint: None,
                mode: Some("bridged".to_string()),
            })
        }
    };

    let manifest = ModuleManifest {
        schema_version: 1,
        id: id.to_string(),
        name: name.trim().to_string(),
        short_label: Some(name.trim().chars().take(4).collect()),
        version: "0.1.0".to_string(),
        description: format!("{name} 子工作台"),
        category: Some("dev".to_string()),
        icon: Some("layers".to_string()),
        kind,
        nav: Some(ModuleNavConfig {
            enabled: kind != ModuleKind::Headless,
            label: name.trim().to_string(),
            order: 50,
        }),
        pulse: Some(ModulePulseConfig {
            default_pinned: true,
            label: Some(name.trim().to_string()),
        }),
        surface,
        webhook: None,
        permissions: ModulePermissions {
            signals: true,
            pulse: true,
            items_write: true,
            pet_bubble: true,
            kv_store: false,
            network: Vec::new(),
        },
        ai_commands: vec![AiCommandSpec {
            name: "ping".to_string(),
            summary: "记录一条测试巡检事件".to_string(),
            args: vec![AiCommandArg {
                name: "note".to_string(),
                arg_type: "string".to_string(),
                required: false,
                desc: "可选备注".to_string(),
            }],
            handler: AiCommandHandler {
                handler_type: "host_action".to_string(),
                method: None,
                path: None,
                action: Some("enqueue".to_string()),
                argv: Vec::new(),
                timeout_ms: None,
            },
        }],
    };
    let manifest_path = dir.join("module.json");
    std::fs::write(&manifest_path, serde_json::to_string_pretty(&manifest)?)?;
    Ok(manifest_path)
}

fn parse_dynamic_kv_args(tokens: &[String]) -> Result<(serde_json::Map<String, serde_json::Value>, bool)> {
    let mut map = serde_json::Map::new();
    let mut want_json = false;
    let mut read_stdin = false;
    let mut i = 0;
    while i < tokens.len() {
        let tok = &tokens[i];
        if tok == "--json" {
            want_json = true;
            i += 1;
            continue;
        }
        if tok == "--json-stdin" {
            read_stdin = true;
            i += 1;
            continue;
        }
        if let Some(rest) = tok.strip_prefix("--") {
            if let Some((k, v)) = rest.split_once('=') {
                map.insert(k.to_string(), serde_json::Value::String(v.to_string()));
                i += 1;
            } else if i + 1 < tokens.len() && !tokens[i + 1].starts_with("--") {
                map.insert(rest.to_string(), serde_json::Value::String(tokens[i + 1].clone()));
                i += 2;
            } else {
                map.insert(rest.to_string(), serde_json::Value::Bool(true));
                i += 1;
            }
        } else {
            i += 1;
        }
    }
    if read_stdin {
        let mut buf = String::new();
        std::io::stdin().read_to_string(&mut buf)?;
        if let serde_json::Value::Object(obj) = serde_json::from_str(&buf)? {
            for (k, v) in obj {
                map.insert(k, v);
            }
        }
    }
    Ok((map, want_json))
}

fn invoke_loopback_http_command(
    base_url: &str,
    method: &str,
    path: &str,
    timeout_ms: u64,
    body_json: &serde_json::Value,
    start_hint: Option<&str>,
) -> std::result::Result<serde_json::Value, serde_json::Value> {
    let (host, port, _) = validate_loopback_url(base_url).map_err(|e| {
        serde_json::json!({ "ok": false, "code": "INVALID_URL", "error": e.to_string() })
    })?;
    let addr = format!("{host}:{port}");
    let mut stream = TcpStream::connect(&addr).map_err(|e| {
        serde_json::json!({
            "ok": false,
            "code": "MODULE_OFFLINE",
            "error": format!("无法连接本机子工作台 {addr}：{e}"),
            "start_hint": start_hint,
        })
    })?;
    let timeout = StdDuration::from_millis(timeout_ms.clamp(500, 30_000));
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let body = serde_json::to_vec(body_json).unwrap_or_default();
    let verb = method.to_ascii_uppercase();
    let req = format!(
        "{verb} {path} HTTP/1.1\r\nHost: {host}:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    if stream.write_all(req.as_bytes()).is_err() || stream.write_all(&body).is_err() {
        return Err(serde_json::json!({ "ok": false, "code": "HTTP_WRITE_FAILED", "error": "写入请求失败" }));
    }
    let mut resp_bytes = Vec::new();
    let _ = stream.read_to_end(&mut resp_bytes);
    let resp_text = String::from_utf8_lossy(&resp_bytes);
    let body_part = resp_text
        .split_once("\r\n\r\n")
        .map(|(_, b)| b)
        .unwrap_or(&resp_text)
        .trim();
    Ok(serde_json::from_str(body_part).unwrap_or_else(|_| serde_json::json!({ "raw": body_part })))
}

fn execute_module_command(
    store: &mut Store,
    data_dir: &Path,
    module_id: &str,
    cmd_name: &str,
    raw_args: &[String],
    global_json: bool,
) -> Result<()> {
    let (args_map, local_json) = parse_dynamic_kv_args(raw_args)?;
    let as_json = global_json || local_json;

    if cmd_name == "help" {
        let rec = store.get_module(module_id)?;
        let help = skill_sync::build_module_help_json(&rec);
        if as_json {
            println!("{}", serde_json::to_string(&Envelope { ok: true, data: help })?);
        } else {
            println!("{}", serde_json::to_string_pretty(&help)?);
        }
        return Ok(());
    }

    let Ok(rec) = store.get_module(module_id) else {
        let avail: Vec<String> = store
            .list_modules(false)
            .unwrap_or_default()
            .into_iter()
            .map(|m| m.id)
            .collect();
        let err_json = serde_json::json!({
            "ok": false,
            "code": "UNKNOWN_MODULE",
            "error": format!("module '{module_id}' is not linked"),
            "available_modules": avail,
            "hint": "Run `vb mod list --json` to inspect linked sub-workbenches."
        });
        if as_json {
            println!("{}", serde_json::to_string(&err_json)?);
            std::process::exit(1);
        }
        return Err(VetroError::NotFound(format!(
            "module '{module_id}' (available: {:?})",
            avail
        )));
    };
    if !rec.enabled {
        return Err(VetroError::Validation(format!(
            "module '{}' is currently disabled",
            rec.id
        )));
    }

    let Some(spec) = rec.manifest.ai_commands.iter().find(|c| c.name == cmd_name) else {
        let avail: Vec<&str> = rec
            .manifest
            .ai_commands
            .iter()
            .map(|c| c.name.as_str())
            .collect();
        let err_json = serde_json::json!({
            "ok": false,
            "code": "UNKNOWN_MODULE_COMMAND",
            "error": format!("{} has no command '{}'", rec.id, cmd_name),
            "available_commands": avail,
            "hint": format!("Run `vb mod {} help --json` to inspect current schemas.", rec.id)
        });
        if as_json {
            println!("{}", serde_json::to_string(&err_json)?);
            std::process::exit(1);
        }
        return Err(VetroError::Validation(format!(
            "{} has no command '{}' (available: {:?}; run `vb mod {} help --json`)",
            rec.id, cmd_name, avail, rec.id
        )));
    };

    for arg in &spec.args {
        if arg.required && !args_map.contains_key(&arg.name) {
            return Err(VetroError::Validation(format!(
                "missing required argument --{} for `vb mod {} {}`",
                arg.name, rec.id, spec.name
            )));
        }
    }

    let args_val = serde_json::Value::Object(args_map);
    match spec.handler.handler_type.as_str() {
        "http" => {
            let base = rec
                .manifest
                .surface
                .as_ref()
                .and_then(|s| s.url.as_deref())
                .ok_or_else(|| VetroError::Validation("module has no loopback surface.url".into()))?;
            let method = spec.handler.method.as_deref().unwrap_or("POST");
            let path = spec.handler.path.as_deref().unwrap_or("/");
            let timeout = spec.handler.timeout_ms.unwrap_or(8000);
            let hint = rec
                .manifest
                .surface
                .as_ref()
                .and_then(|s| s.start_hint.as_deref());
            match invoke_loopback_http_command(base, method, path, timeout, &args_val, hint) {
                Ok(data) => {
                    if as_json {
                        println!("{}", serde_json::to_string(&Envelope { ok: true, data })?);
                    } else {
                        println!("{}", serde_json::to_string_pretty(&data)?);
                    }
                }
                Err(err_obj) => {
                    if as_json {
                        println!("{}", serde_json::to_string(&err_obj)?);
                        std::process::exit(1);
                    }
                    return Err(VetroError::Validation(err_obj.to_string()));
                }
            }
        }
        "host_action" => {
            let act = spec.handler.action.as_deref().unwrap_or("enqueue");
            match act {
                "enqueue" => {
                    let seq = store.enqueue_module_action(&rec.id, None, &spec.name, Some(args_val))?;
                    ipc::try_notify_gui(data_dir, "db_changed", &format!("mod:{}", rec.id), None, None);
                    let data = serde_json::json!({ "enqueued": true, "seq": seq, "command": spec.name });
                    if as_json {
                        println!("{}", serde_json::to_string(&Envelope { ok: true, data })?);
                    } else {
                        println!("已入队 {} :: {} (seq={seq})", rec.id, spec.name);
                    }
                }
                "signal_push" => {
                    let mut input: PushSignalInput = serde_json::from_value(args_val)?;
                    input.module_id = rec.id.clone();
                    let sig = store.push_signal(input)?;
                    let wake_pet = sig.route_hint == SignalRouteHint::Pet
                        || sig.severity == SignalSeverity::Critical;
                    if wake_pet {
                        ipc::try_notify_gui_with_payload(
                            data_dir,
                            "signal_arrived",
                            &format!("mod:{}", rec.id),
                            None,
                            None,
                            serde_json::to_value(&sig).ok(),
                        );
                    } else {
                        ipc::try_notify_gui(
                            data_dir,
                            "db_changed",
                            &format!("mod:{}", rec.id),
                            None,
                            None,
                        );
                    }
                    if as_json {
                        println!("{}", serde_json::to_string(&Envelope { ok: true, data: sig })?);
                    } else {
                        println!("已推送信号：{}", sig.title);
                    }
                }
                "pulse_update" => {
                    let mut input: UpsertPulseInput = serde_json::from_value(args_val)?;
                    input.module_id = rec.id.clone();
                    let w = store.upsert_pulse_widget(&rec.id, input)?;
                    ipc::try_notify_gui(data_dir, "widgets_changed", &format!("mod:{}", rec.id), None, None);
                    if as_json {
                        println!("{}", serde_json::to_string(&Envelope { ok: true, data: w })?);
                    } else {
                        println!("已更新卡片：{} = {}", w.label, w.value);
                    }
                }
                other => {
                    return Err(VetroError::Validation(format!(
                        "unsupported host_action '{other}'"
                    )));
                }
            }
        }
        "local_exec" => {
            if rec.source != ModuleSource::LocalLink {
                return Err(VetroError::Validation(
                    "security block: local_exec is only permitted for local_link modules".into(),
                ));
            }
            let bin = &spec.handler.argv[0];
            let mut cmd = Command::new(bin);
            cmd.args(&spec.handler.argv[1..])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            if let Some(mp) = &rec.manifest_path {
                if let Some(parent) = Path::new(mp).parent() {
                    cmd.current_dir(parent);
                }
            }
            let mut child = cmd.spawn()?;
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(serde_json::to_string(&args_val)?.as_bytes());
            }
            let output = child.wait_with_output()?;
            if !output.status.success() {
                let err_s = String::from_utf8_lossy(&output.stderr).trim().to_string();
                return Err(VetroError::Validation(format!(
                    "local_exec failed ({:?}): {err_s}",
                    output.status.code()
                )));
            }
            let stdout_s = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let parsed = serde_json::from_str::<serde_json::Value>(&stdout_s)
                .unwrap_or_else(|_| serde_json::json!({ "output": stdout_s }));
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: parsed })?);
            } else {
                println!("{}", serde_json::to_string_pretty(&parsed)?);
            }
        }
        other => {
            return Err(VetroError::Validation(format!(
                "unsupported handler type '{other}'"
            )));
        }
    }
    Ok(())
}

fn handle_mod_cmd(cmd: ModCmd, store: &mut Store, data_dir: &Path, as_json: bool) -> Result<()> {
    match cmd {
        ModCmd::Spec => {
            println!("{}", skill_sync::build_module_spec(as_json));
        }
        ModCmd::Init { dir, id, name, kind, url } => {
            let k = ModuleKind::parse(&kind)?;
            let manifest_path = scaffold_module(&dir, &id, &name, k, url)?;
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({
                            "id": id,
                            "manifest_path": manifest_path.display().to_string(),
                            "next": format!("vb mod link \"{}\"", manifest_path.display())
                        })
                    })?
                );
            } else {
                println!("已生成子工作台骨架：{}", manifest_path.display());
                println!("下一步：vb mod link \"{}\"", manifest_path.display());
            }
        }
        ModCmd::Validate { path, source } => {
            let target = if path.is_dir() {
                path.join("module.json")
            } else {
                path
            };
            let raw = std::fs::read_to_string(&target)?;
            let manifest: ModuleManifest = serde_json::from_str(&raw)?;
            let src = ModuleSource::parse(&source)?;
            validate_module_manifest(&manifest, src)?;
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({
                            "valid": true,
                            "id": manifest.id,
                            "kind": manifest.kind.as_str(),
                            "commands": manifest.ai_commands.iter().map(|c| &c.name).collect::<Vec<_>>()
                        })
                    })?
                );
            } else {
                println!(
                    "校验通过：{} ({}, {} 条 AI 命令)",
                    manifest.id,
                    manifest.kind.as_str(),
                    manifest.ai_commands.len()
                );
            }
        }
        ModCmd::Link { path_or_url } => {
            let rec = store.link_module_from_path_or_url(&path_or_url)?;
            let all_mods = store.list_modules(true)?;
            let custom_dirs = store.get_settings().map(|s| s.custom_skill_dirs).unwrap_or_default();
            let sync_report = skill_sync::sync_all_installed_clients_with_custom(&all_mods, None, &custom_dirs);
            let gui_notified = ipc::try_notify_gui(
                data_dir,
                "modules_changed",
                "cli",
                Some(format!("已挂载子工作台「{}」", rec.manifest.name)),
                None,
            );
            let cmd_names: Vec<&str> = rec
                .manifest
                .ai_commands
                .iter()
                .map(|c| c.name.as_str())
                .collect();
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({
                            "module": rec,
                            "gui_notified": gui_notified,
                            "synced_clients": sync_report.synced_clients,
                            "sync_warnings": sync_report.warnings,
                            "exposed_commands": cmd_names,
                        })
                    })?
                );
            } else {
                println!("已挂载子工作台 {} ({})", rec.id, rec.manifest.name);
                println!("已自动同步 AI 客户端：{:?}", sync_report.synced_clients);
                if !cmd_names.is_empty() {
                    println!("新增 AI 命令：{:?}", cmd_names);
                }
            }
        }
        ModCmd::List { all } => {
            let mods = store.list_modules(all)?;
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: mods })?);
            } else if mods.is_empty() {
                println!("当前未挂载任何子工作台（运行 `vb mod spec` 查看 30 行接入指南）");
            } else {
                for m in mods {
                    let st = if m.enabled { "启用" } else { "停用" };
                    let cmds: Vec<&str> = m.manifest.ai_commands.iter().map(|c| c.name.as_str()).collect();
                    println!(
                        "{:<18} [{}]  {:<10}  {}  cmds={:?}",
                        m.id,
                        st,
                        m.manifest.kind.as_str(),
                        m.manifest.name,
                        cmds
                    );
                }
            }
        }
        ModCmd::Inspect { id } => {
            let rec = store.get_module(&id)?;
            let help = skill_sync::build_module_help_json(&rec);
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: help })?);
            } else {
                println!("{}", serde_json::to_string_pretty(&help)?);
            }
        }
        ModCmd::Enable { id, notify } => {
            let nl = notify.as_deref().map(ModuleNotifyLevel::parse).transpose()?;
            let rec = store.set_module_enabled(&id, true, nl)?;
            let all_mods = store.list_modules(true)?;
            let sync = skill_sync::sync_all_installed_clients(&all_mods, None);
            ipc::try_notify_gui(data_dir, "modules_changed", "cli", None, None);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "module": rec, "synced_clients": sync.synced_clients })
                    })?
                );
            } else {
                println!("已启用 {}（已同步 AI 客户端：{:?}）", rec.id, sync.synced_clients);
            }
        }
        ModCmd::Disable { id } => {
            let rec = store.set_module_enabled(&id, false, None)?;
            let all_mods = store.list_modules(true)?;
            let sync = skill_sync::sync_all_installed_clients(&all_mods, None);
            ipc::try_notify_gui(data_dir, "modules_changed", "cli", None, None);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "module": rec, "synced_clients": sync.synced_clients })
                    })?
                );
            } else {
                println!("已停用 {}（已同步 AI 客户端：{:?}）", rec.id, sync.synced_clients);
            }
        }
        ModCmd::Remove { id } => {
            store.remove_module(&id)?;
            let all_mods = store.list_modules(true)?;
            let sync = skill_sync::sync_all_installed_clients(&all_mods, None);
            ipc::try_notify_gui(data_dir, "modules_changed", "cli", None, None);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "removed": id, "synced_clients": sync.synced_clients })
                    })?
                );
            } else {
                println!("已移除 {id}（已同步 AI 客户端：{:?}）", sync.synced_clients);
            }
        }
        ModCmd::Poll { id, since, limit, ack } => {
            let events = store.poll_module_events(&id, since, limit)?;
            if ack {
                for ev in &events {
                    let _ = store.ack_module_event(&id, ev.seq);
                }
            }
            let last_seq = events.last().map(|e| e.seq).unwrap_or(since);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "events": events, "last_seq": last_seq, "acked": ack })
                    })?
                );
            } else if events.is_empty() {
                println!("暂无待消费动作事件 ({id})");
            } else {
                for ev in &events {
                    println!("#{}  {}  payload={:?}", ev.seq, ev.action_id, ev.payload);
                }
            }
        }
        ModCmd::SyncAi => {
            let all_mods = store.list_modules(true)?;
            let report = skill_sync::sync_all_installed_clients(&all_mods, None);
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: report })?);
            } else {
                println!(
                    "AI 技能热同步完成（hash={}）：已更新 {:?}，未安装跳过 {:?}",
                    report.modules_hash, report.synced_clients, report.skipped_clients
                );
            }
        }
        ModCmd::Run { id, command, args } => {
            execute_module_command(store, data_dir, &id, &command, &args, as_json)?;
        }
        ModCmd::Dynamic(tokens) => {
            if tokens.len() < 2 {
                return Err(VetroError::Validation(
                    "usage: `vb mod <module_id> help --json` or `vb mod <module_id> <cmd> [--arg val]`".into(),
                ));
            }
            execute_module_command(store, data_dir, &tokens[0], &tokens[1], &tokens[2..], as_json)?;
        }
    }
    Ok(())
}

fn main() {
    let cli = Cli::parse();
    let as_json = cli.json;
    if let Err(e) = run(cli) {
        if as_json {
            let out = serde_json::to_string(&ErrEnvelope {
                ok: false,
                error: e.to_string(),
            })
            .unwrap_or_else(|_| r#"{"ok":false,"error":"internal error"}"#.to_string());
            println!("{out}");
        } else {
            eprintln!("vetrobox error: {e}");
        }
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    #[test]
    fn cli_command_tree_has_zero_clap_conflicts() {
        Cli::command().debug_assert();
    }
}
