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
    /// Show today's logical schedule (runs non-destructive rollover first)
    Today,
    /// Show 7-day timetable window
    Week {
        /// Optional anchor YYYY-MM-DD (defaults to logical today)
        #[arg(long)]
        from: Option<String>,
    },
    /// Show unscheduled inbox todos & DDLs
    Inbox {
        #[arg(long)]
        agent_filter: Option<String>,
    },
    /// Show overdue items and yesterday's unsettled daily occurrences
    Overdue,
    /// Show cross-day ongoing [start, ∞) items
    Ongoing,
    /// List items with optional filters
    List {
        #[arg(long)]
        status: Option<String>,
        #[arg(long)]
        kind: Option<String>,
        #[arg(long)]
        source: Option<String>,
        #[arg(long)]
        done_since_hours: Option<i64>,
        #[arg(long)]
        include_archived: bool,
    },
    /// Show full details (including Action Playbook & human completion_note!)
    Show { id: String },
    /// Create a new schedule block, daily routine, ongoing anchor, or inbox todo
    Add {
        title: String,
        /// fixed | open_day | ongoing | inbox
        #[arg(long)]
        kind: Option<String>,
        /// low | normal | high | critical
        #[arg(long)]
        priority: Option<String>,
        /// Start time: "YYYY-MM-DD HH:MM", "HH:MM" (today), "tomorrow HH:MM", or RFC3339
        #[arg(long)]
        start: Option<String>,
        /// End time (for fixed blocks)
        #[arg(long)]
        end: Option<String>,
        /// Optional deadline
        #[arg(long)]
        due: Option<String>,
        /// Planned duration in minutes
        #[arg(long)]
        minutes: Option<i64>,
        /// Mark as daily recurring routine (refreshes at rollover_hour, default 03:00)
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
    /// Push a lightweight reminder bubble to the running desktop pet
    Notify { message: String },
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
    /// Ask the human for a quick confirmation on the Desktop Pet and wait for instant resume
    Ask {
        /// Optional module ID (defaults to built-in `agent-gate`, zero module.json required)
        #[arg(long)]
        module: Option<String>,
        #[arg(long)]
        title: String,
        #[arg(long)]
        summary: Option<String>,
        /// info | warn | critical
        #[arg(long, default_value = "warn")]
        severity: String,
        #[arg(long)]
        dedup: Option<String>,
        /// Optional TTL in seconds before auto-expiring
        #[arg(long)]
        ttl: Option<i64>,
        /// Action button in "Label|type" form (defaults to "确认放行|enqueue" + "暂不执行|dismiss")
        #[arg(long = "action")]
        actions: Vec<String>,
        /// Maximum seconds to wait for a human click (0 = instant check, default 300)
        #[arg(long, default_value_t = 300)]
        timeout: u64,
        /// SQLite WAL poll interval in ms (default 150)
        #[arg(long, default_value_t = 150)]
        poll_ms: u64,
        /// Exit with code 124 on timeout (default: exit 0 with state="timeout")
        #[arg(long)]
        fail_on_timeout: bool,
        /// Keep waiting even if VetroBox desktop app is not running (default: return state="host_offline" immediately)
        #[arg(long)]
        wait_offline: bool,
    },
    /// Wait for the human's decision on an existing signal (zero-race via SQLite WAL)
    Wait {
        /// Signal ID or unambiguous prefix
        id: String,
        /// Maximum seconds to wait (0 = non-blocking status check, default 300)
        #[arg(long, default_value_t = 300)]
        timeout: u64,
        /// SQLite WAL poll interval in ms (default 150)
        #[arg(long, default_value_t = 150)]
        poll_ms: u64,
        /// Exit with code 124 on timeout (default: exit 0 with state="timeout")
        #[arg(long)]
        fail_on_timeout: bool,
    },
    /// Record a decision action on a signal (e.g. approve/dismiss/snooze)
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
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return Ok(dt.timestamp_millis());
    }
    if let Ok(ms) = s.parse::<i64>() {
        return Ok(ms);
    }
    let today = Local::now().date_naive();
    let lower = s.to_lowercase();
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
        "cannot parse datetime '{raw}' (expected HH:MM, 'YYYY-MM-DD HH:MM', 'tomorrow HH:MM', or RFC3339)"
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

fn print_item_line(it: &Item) {
    let sid = &it.id[..8.min(it.id.len())];
    let badge = match it.time_kind {
        TimeKind::Fixed => {
            let s = it.start_at.map(format_local_hm).unwrap_or_default();
            let e = it.end_at.map(|ms| {
                chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ms)
                    .map(|d| d.with_timezone(&Local).format("%H:%M").to_string())
                    .unwrap_or_default()
            }).unwrap_or_default();
            format!("{s}-{e}")
        }
        TimeKind::OpenDay => format!("{}~∞(当日)", it.start_at.map(format_local_hm).unwrap_or_default()),
        TimeKind::Ongoing => format!("{}→∞(长期)", it.start_at.map(format_local_hm).unwrap_or_default()),
        TimeKind::Inbox => it
            .due_at
            .map(|d| format!("DDL {}", format_local_hm(d)))
            .unwrap_or_else(|| "收集箱".to_string()),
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
            let (ds, de) = day_range_ms(&roll.logical_today, settings.rollover_hour, settings.rollover_minute)
                .unwrap_or((now - 43_200_000, now + 43_200_000));
            let all = store.list_items(false)?;
            let scheduled: Vec<Item> = all
                .iter()
                .filter(|i| !i.is_daily && i.start_at.map(|s| s >= ds && s < de).unwrap_or(false))
                .cloned()
                .collect();
            let ongoing: Vec<Item> = all
                .iter()
                .filter(|i| !i.is_daily && i.time_kind == TimeKind::Ongoing && i.status != ItemStatus::Completed)
                .cloned()
                .collect();
            let dailies = store.list_daily_views(&roll.logical_today)?;
            if cli.json {
                let payload = if cli.compact {
                    serde_json::json!({
                        "logical_today": roll.logical_today,
                        "scheduled": scheduled.iter().map(CompactItem::from).collect::<Vec<_>>(),
                        "ongoing": ongoing.iter().map(CompactItem::from).collect::<Vec<_>>(),
                        "dailies": dailies.iter().map(|d| serde_json::json!({
                            "id": d.item.id, "title": d.item.title, "status": d.occurrence.status,
                            "streak": d.current_streak, "has_detail": d.item.has_detail
                        })).collect::<Vec<_>>(),
                        "unsettled_count": roll.unsettled_occurrences.len(),
                        "overdue_count": roll.overdue_items.len(),
                    })
                } else {
                    serde_json::json!({
                        "logical_today": roll.logical_today,
                        "rollover": roll,
                        "scheduled": scheduled,
                        "ongoing": ongoing,
                        "dailies": dailies,
                    })
                };
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: payload })?);
            } else {
                println!("=== VetroBox 今日 ({}) · 刷新点 {:02}:{:02} ===", roll.logical_today, settings.rollover_hour, settings.rollover_minute);
                if !roll.unsettled_occurrences.is_empty() || !roll.overdue_items.is_empty() {
                    println!("! 待复盘：{} 条昨日未结算每日项，{} 条已逾期 DDL", roll.unsettled_occurrences.len(), roll.overdue_items.len());
                }
                if !ongoing.is_empty() {
                    println!("\n[长期进行中 ∞]");
                    for it in &ongoing { print_item_line(it); }
                }
                println!("\n[每日刷新 ({})]", dailies.len());
                for d in &dailies {
                    let sid = &d.item.id[..8.min(d.item.id.len())];
                    println!("{sid}  [{:<11}]  连胜 {:>2}天  {}", d.occurrence.status.as_str(), d.current_streak, d.item.title);
                }
                println!("\n[今日日程 ({})]", scheduled.len());
                for it in &scheduled { print_item_line(it); }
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
                    i.time_kind == TimeKind::Ongoing
                        || i.is_daily
                        || i.start_at.map(|s| s >= ws && s < we).unwrap_or(false)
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
                println!("=== VetroBox 7日日程 ({anchor} ~ {d7}) ===");
                for it in &items { print_item_line(it); }
            }
        }
        Cmd::Inbox { agent_filter } => {
            let items: Vec<Item> = store
                .list_items(false)?
                .into_iter()
                .filter(|i| !i.is_daily && i.time_kind == TimeKind::Inbox && i.status != ItemStatus::Completed)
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
                println!("=== 收集箱 ({}) ===", items.len());
                for it in &items { print_item_line(it); }
            }
        }
        Cmd::Overdue => {
            let roll = store.run_rollover(now)?;
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: roll })?);
            } else {
                println!("=== 昨日未结算每日项 ({}) ===", roll.unsettled_occurrences.len());
                for u in &roll.unsettled_occurrences {
                    println!("{}  {}  {}", &u.occurrence.item_id[..8], u.occurrence.logical_date, u.item_title);
                }
                println!("=== 逾期 DDL ({}) ===", roll.overdue_items.len());
                for it in &roll.overdue_items { print_item_line(it); }
            }
        }
        Cmd::Ongoing => {
            let items: Vec<Item> = store
                .list_items(false)?
                .into_iter()
                .filter(|i| i.time_kind == TimeKind::Ongoing && i.status != ItemStatus::Completed)
                .collect();
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: items })?);
            } else {
                for it in &items { print_item_line(it); }
            }
        }
        Cmd::List { status, kind, source, done_since_hours, include_archived } => {
            let st_f = status.as_deref().map(ItemStatus::parse).transpose()?;
            let k_f = kind.as_deref().map(TimeKind::parse).transpose()?;
            let cutoff = done_since_hours.map(|h| now - h * 3_600_000);
            let items: Vec<Item> = store
                .list_items(include_archived)?
                .into_iter()
                .filter(|i| st_f.map(|s| i.status == s).unwrap_or(true))
                .filter(|i| k_f.map(|k| i.time_kind == k).unwrap_or(true))
                .filter(|i| source.as_ref().map(|a| i.source.agent == *a).unwrap_or(true))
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
                println!("类型:   {} | 状态: {} | 优先级: {}", it.time_kind.as_str(), it.status.as_str(), it.priority.as_str());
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
                        for st in &pb.steps {
                            println!("  [{}] {}", if st.done { "x" } else { " " }, st.text);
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
        Cmd::Add {
            title, kind, priority, start, end, due, minutes, daily, weekdays, remind,
            remind_before, tags, project, workspace, detail, detail_file, detail_stdin,
            steps, links, paths, snippets, cost, materials,
        } => {
            let mut summary_md = detail.unwrap_or_default();
            if let Some(fp) = detail_file {
                summary_md = std::fs::read_to_string(fp)?;
            } else if detail_stdin {
                let mut buf = String::new();
                std::io::stdin().read_to_string(&mut buf)?;
                summary_md = buf;
            }
            let pb = ActionPlaybook {
                summary_md,
                steps: steps.into_iter().map(|t| ChecklistStep { id: new_id(), text: t, done: false }).collect(),
                links: links.into_iter().map(|raw| {
                    if let Some((l, u)) = raw.split_once('|') {
                        AnchorLink { label: l.trim().to_string(), url: u.trim().to_string() }
                    } else {
                        AnchorLink { label: raw.trim().to_string(), url: raw.trim().to_string() }
                    }
                }).collect(),
                local_paths: paths,
                copy_snippets: snippets.into_iter().map(|raw| {
                    if let Some((l, c)) = raw.split_once('|') {
                        CopySnippet { label: l.trim().to_string(), content: c.to_string() }
                    } else {
                        CopySnippet { label: "命令".to_string(), content: raw }
                    }
                }).collect(),
                cost_note: cost,
                materials,
            };
            let start_ms = start.as_deref().map(parse_flexible_dt).transpose()?;
            let end_ms = end.as_deref().map(parse_flexible_dt).transpose()?;
            let due_ms = due.as_deref().map(parse_flexible_dt).transpose()?;
            let rec = if daily || weekdays.is_some() {
                let mask = match weekdays.as_deref() {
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
                    duration_min: minutes,
                })
            } else {
                None
            };
            let ws = workspace.or_else(|| std::env::current_dir().ok().map(|p| p.display().to_string()));
            let created = store.create_item(
                CreateItemInput {
                    title,
                    time_kind: kind.as_deref().map(TimeKind::parse).transpose()?,
                    priority: priority.as_deref().map(Priority::parse).transpose()?,
                    tags: Some(tags),
                    start_at: start_ms,
                    end_at: end_ms,
                    due_at: due_ms,
                    planned_min: minutes,
                    is_daily: Some(daily || rec.is_some()),
                    recurrence: rec,
                    reminder_tier: remind.as_deref().map(ReminderTier::parse).transpose()?,
                    remind_before_min: remind_before,
                    source: Some(SourceAnchor {
                        agent: cli.agent.clone(),
                        session_id: cli.session.clone(),
                        workspace: ws,
                        project,
                    }),
                    playbook: if pb.is_empty() { None } else { Some(pb) },
                    ..Default::default()
                },
                &actor,
            )?;
            let msg = format!("@{} 新增：{}", created.source.agent, created.title);
            ipc::try_notify_gui(&data_dir, "db_changed", &cli.agent, Some(msg), Some(created.id.clone()));
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: created })?);
            } else {
                println!("已创建 {} · {}", &created.id[..8], created.title);
            }
        }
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
        Cmd::Notify { message } => {
            let sent = ipc::try_notify_gui(&data_dir, "notify", &cli.agent, Some(message.clone()), None);
            if cli.json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: serde_json::json!({"delivered": sent}) })?);
            } else if sent {
                println!("已推送气泡至 VetroBox 桌宠");
            } else {
                println!("VetroBox 桌面端未运行（已跳过气泡推送）");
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
            SignalCmd::Ask {
                module,
                title,
                summary,
                severity,
                dedup,
                ttl,
                actions,
                timeout,
                poll_ms,
                fail_on_timeout,
                wait_offline,
            } => {
                let eff_module = match module {
                    Some(m) if !m.trim().is_empty() => m.trim().to_string(),
                    _ => {
                        let rec = store.ensure_agent_gate_module()?;
                        rec.id
                    }
                };
                let parsed_actions = if actions.is_empty() {
                    vec![
                        SignalAction {
                            id: "approve".to_string(),
                            label: "确认放行".to_string(),
                            style: "primary".to_string(),
                            action_type: SignalActionType::Enqueue,
                            target: None,
                            minutes: None,
                            payload: None,
                        },
                        SignalAction {
                            id: "reject".to_string(),
                            label: "暂不执行".to_string(),
                            style: "subtle".to_string(),
                            action_type: SignalActionType::Dismiss,
                            target: None,
                            minutes: None,
                            payload: None,
                        },
                    ]
                } else {
                    parse_cli_signal_actions(&actions)?
                };
                let label_hint = if eff_module == "agent-gate" && cli.agent != "manual" {
                    Some(format!("AI · {}", cli.agent))
                } else {
                    None
                };
                let sig = store.push_signal(PushSignalInput {
                    module_id: eff_module,
                    module_label: label_hint,
                    dedup_key: dedup,
                    kind: Some(SignalKind::Decision),
                    severity: Some(SignalSeverity::parse(&severity)?),
                    route_hint: Some(SignalRouteHint::Pet),
                    title,
                    summary,
                    metric: None,
                    actions: Some(parsed_actions),
                    expires_at: None,
                    ttl_sec: ttl,
                })?;
                let delivered = ipc::try_notify_gui_with_payload(
                    &data_dir,
                    "signal_arrived",
                    &format!("mod:{}", sig.module_id),
                    None,
                    None,
                    serde_json::to_value(&sig).ok(),
                );
                if !delivered && !wait_offline && timeout > 0 {
                    let offline = SignalWaitResult {
                        state: "host_offline".to_string(),
                        approved: false,
                        signal_id: sig.id.clone(),
                        decision: None,
                        action_id: None,
                        label: None,
                        linked_item_id: None,
                        snoozed_until: None,
                        waited_ms: 0,
                        signal: sig,
                    };
                    if cli.json {
                        println!(
                            "{}",
                            serde_json::to_string(&Envelope {
                                ok: true,
                                data: offline
                            })?
                        );
                    } else {
                        println!(
                            "VetroBox 桌面端未运行（state=host_offline），信号 {} 已保留在库中等待下次打开处理",
                            &offline.signal_id[..8.min(offline.signal_id.len())]
                        );
                    }
                    return Ok(());
                }
                let waited =
                    store.wait_for_signal_decision(&sig.id, timeout.saturating_mul(1000), poll_ms)?;
                let timed_out = waited.state == "timeout";
                if cli.json {
                    println!(
                        "{}",
                        serde_json::to_string(&Envelope {
                            ok: true,
                            data: waited
                        })?
                    );
                } else {
                    println!(
                        "决策结果 [{}] approved={} label={} ({}ms)",
                        waited.state,
                        waited.approved,
                        waited.label.as_deref().unwrap_or("-"),
                        waited.waited_ms
                    );
                }
                if timed_out && fail_on_timeout {
                    std::process::exit(124);
                }
            }
            SignalCmd::Wait {
                id,
                timeout,
                poll_ms,
                fail_on_timeout,
            } => {
                let waited =
                    store.wait_for_signal_decision(&id, timeout.saturating_mul(1000), poll_ms)?;
                let timed_out = waited.state == "timeout";
                if cli.json {
                    println!(
                        "{}",
                        serde_json::to_string(&Envelope {
                            ok: true,
                            data: waited
                        })?
                    );
                } else {
                    println!(
                        "决策结果 [{}] approved={} label={} ({}ms)",
                        waited.state,
                        waited.approved,
                        waited.label.as_deref().unwrap_or("-"),
                        waited.waited_ms
                    );
                }
                if timed_out && fail_on_timeout {
                    std::process::exit(124);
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
