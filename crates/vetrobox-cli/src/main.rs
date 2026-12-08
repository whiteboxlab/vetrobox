use chrono::{Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use clap::{Parser, Subcommand};
use serde::Serialize;
use std::io::Read;
use std::path::PathBuf;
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
    /// Print or inspect bundled universal SKILL.md for AI agents
    Skill,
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
            print!("{}", include_str!("../../../skills/vetrobox/SKILL.md"));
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
