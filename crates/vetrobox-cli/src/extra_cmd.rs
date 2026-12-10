use clap::Subcommand;
use serde::Serialize;
use std::path::Path;
use vetrobox_core::time_util::now_ms;
use vetrobox_core::*;

#[derive(Serialize)]
struct Envelope<T: Serialize> {
    ok: bool,
    data: T,
}

#[derive(Subcommand)]
pub(crate) enum FocusCmd {
    /// Start a parallel focus timer (idempotent for the same item)
    Start {
        id: Option<String>,
        #[arg(long, default_value = "stopwatch")]
        mode: String,
        #[arg(long)]
        minutes: Option<i64>,
    },
    /// Pause an active focus session (by session ID or item ID prefix)
    Pause { id: String },
    /// Resume a paused focus session (by session ID or item ID prefix)
    Resume { id: String },
    /// Stop an active focus session (by session/item ID, or latest if omitted)
    Stop {
        id: Option<String>,
        #[arg(long)]
        completed: bool,
        #[arg(long)]
        note: Option<String>,
    },
    /// List all active (running & paused) focus sessions
    List,
}

#[derive(Subcommand)]
pub(crate) enum PetCmd {
    /// Send a casual speech bubble directly to the desktop pet (`vb pet say "..."`)
    Say {
        text: String,
        /// idle | focus | remind | pout | sleep
        #[arg(long, default_value = "idle")]
        mood: String,
        #[arg(long)]
        title: Option<String>,
        /// info | warn | critical
        #[arg(long, default_value = "info")]
        level: String,
    },
    /// Pick a random phrase from the pet phrase library and optionally pop it on the pet
    Random {
        /// Category ID (default: idle_chatter; e.g. poke, easter_egg, soothe, pet_say_reply)
        #[arg(long, default_value = "idle_chatter")]
        category: String,
        /// Persona ID (defaults to active pack)
        #[arg(long)]
        persona: Option<String>,
    },
}

#[derive(clap::Args)]
pub(crate) struct ReminderSetArgs {
    /// Optional rule_id (omit to update global settings)
    pub(crate) rule_id: Option<String>,
    /// Global intensity: quiet | moderate | lively
    #[arg(long)]
    pub(crate) intensity: Option<String>,
    /// Global quiet hours switch (true|false)
    #[arg(long)]
    pub(crate) quiet_enabled: Option<bool>,
    /// Global quiet hours start (HH:MM)
    #[arg(long)]
    pub(crate) quiet_start: Option<String>,
    /// Global quiet hours end (HH:MM)
    #[arg(long)]
    pub(crate) quiet_end: Option<String>,
    /// Global allow critical alerts during quiet hours (true|false)
    #[arg(long)]
    pub(crate) quiet_allow_critical: Option<bool>,
    /// Global one-click pause all automatic reminders (true|false)
    #[arg(long)]
    pub(crate) pause: Option<bool>,
    /// Global suppress ambient rules while focusing (true|false)
    #[arg(long)]
    pub(crate) focus_suppress: Option<bool>,
    /// Global max aggregated summary items (1..=20)
    #[arg(long)]
    pub(crate) max_aggregate: Option<u32>,
    /// Rule enabled switch (true|false)
    #[arg(long)]
    pub(crate) enabled: Option<bool>,
    /// Rule trigger time (HH:MM)
    #[arg(long)]
    pub(crate) time: Option<String>,
    /// Rule minute threshold (1..=1440)
    #[arg(long)]
    pub(crate) threshold_min: Option<i64>,
    /// Rule count threshold (1..=100)
    #[arg(long)]
    pub(crate) threshold_count: Option<i64>,
    /// Rule stale days threshold (1..=365)
    #[arg(long)]
    pub(crate) threshold_days: Option<i64>,
    /// Rule cooldown minutes (0..=1440)
    #[arg(long)]
    pub(crate) cooldown: Option<i64>,
    /// Rule daily cap (1..=100)
    #[arg(long)]
    pub(crate) daily_cap: Option<i64>,
    /// Rule priority (1..=4, 1 highest)
    #[arg(long)]
    pub(crate) priority: Option<u8>,
}

#[derive(Subcommand)]
pub(crate) enum ReminderCmd {
    /// List global reminder settings and all reminder rules
    List,
    /// Update global settings (omit rule_id) or a specific rule (`vb reminder set <rule_id> ...`)
    Set(Box<ReminderSetArgs>),
    /// Fire a live preview of a reminder rule on the desktop pet
    Test {
        rule_id: String,
        #[arg(long)]
        persona: Option<String>,
    },
    /// Reset global reminder settings and all rules back to defaults
    Reset,
}

#[derive(Subcommand)]
pub(crate) enum PhraseCmd {
    /// List merged pet phrases (defaults + SQLite overrides)
    List {
        #[arg(long)]
        persona: Option<String>,
        #[arg(long)]
        category: Option<String>,
    },
    /// Add a custom phrase (allowed ONLY for general categories like idle_chatter/poke/easter_egg)
    Add {
        text: String,
        #[arg(long)]
        category: String,
        #[arg(long)]
        persona: Option<String>,
        /// Optional state/mood key for this phrase (supports core + custom pack states)
        #[arg(long)]
        mood: Option<String>,
    },
    /// Edit an existing phrase by ID (validates template placeholders)
    Edit {
        id: String,
        text: String,
        /// Optional state/mood key override for this phrase
        #[arg(long)]
        mood: Option<String>,
    },
    /// Delete a phrase by ID (allowed ONLY for general categories)
    Rm { id: String },
    /// Reset overridden/custom phrases back to embedded defaults
    Reset {
        #[arg(long)]
        persona: Option<String>,
        #[arg(long)]
        category: Option<String>,
        #[arg(long)]
        id: Option<String>,
    },
}

pub(crate) fn handle_focus_cmd(
    store: &mut Store,
    data_dir: &Path,
    agent: &str,
    as_json: bool,
    cmd: FocusCmd,
) -> Result<()> {
    match cmd {
        FocusCmd::Start { id, mode, minutes } => {
            let fs = store.start_focus(id.as_deref(), &mode, minutes)?;
            ipc::try_notify_gui(
                data_dir,
                "db_changed",
                agent,
                Some("专注计时已开始".into()),
                fs.item_id.clone(),
            );
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: fs })?);
            } else {
                println!("开始计时 [{}] ({})", &fs.id[..8.min(fs.id.len())], fs.mode);
            }
        }
        FocusCmd::Pause { id } => {
            let fs = store.pause_focus(&id)?;
            ipc::try_notify_gui(
                data_dir,
                "db_changed",
                agent,
                Some("专注计时已暂停".into()),
                fs.item_id.clone(),
            );
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: fs })?);
            } else {
                println!(
                    "已暂停计时 [{}] · 累计 {} 分 {} 秒",
                    &fs.id[..8.min(fs.id.len())],
                    fs.elapsed_sec / 60,
                    fs.elapsed_sec % 60
                );
            }
        }
        FocusCmd::Resume { id } => {
            let fs = store.resume_focus(&id)?;
            ipc::try_notify_gui(
                data_dir,
                "db_changed",
                agent,
                Some("专注计时已继续".into()),
                fs.item_id.clone(),
            );
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: fs })?);
            } else {
                println!("已继续计时 [{}]", &fs.id[..8.min(fs.id.len())]);
            }
        }
        FocusCmd::Stop {
            id,
            completed,
            note,
        } => {
            let fs = store.stop_focus_by_id(id.as_deref(), completed, note, None)?;
            ipc::try_notify_gui(
                data_dir,
                "db_changed",
                agent,
                Some("专注计时已结束".into()),
                fs.as_ref().and_then(|s| s.item_id.clone()),
            );
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: fs })?);
            } else if let Some(s) = fs {
                println!(
                    "计时结束 [{}] · 耗时 {} 分 {} 秒",
                    &s.id[..8.min(s.id.len())],
                    s.elapsed_sec / 60,
                    s.elapsed_sec % 60
                );
            } else {
                println!("当前没有进行中的专注会话");
            }
        }
        FocusCmd::List => {
            let list = store.list_active_focus()?;
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: list })?);
            } else if list.is_empty() {
                println!("当前没有进行中的专注计时");
            } else {
                for s in list {
                    let st = if s.paused_at.is_some() { "暂停" } else { "进行中" };
                    let item_lbl = s
                        .item_id
                        .as_deref()
                        .map(|x| &x[..8.min(x.len())])
                        .unwrap_or("自由计时");
                    println!(
                        "{}  [{st}]  item={item_lbl}  {:02}:{:02}  ({})",
                        &s.id[..8.min(s.id.len())],
                        s.elapsed_sec / 60,
                        s.elapsed_sec % 60,
                        s.mode
                    );
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn handle_agents_cmd(
    category: Option<String>,
    resolve: Option<String>,
    as_json: bool,
) -> Result<()> {
    if let Some(raw) = resolve {
        let res = resolve_agent(&raw);
        if as_json {
            println!("{}", serde_json::to_string(&Envelope { ok: true, data: res })?);
        } else {
            println!(
                "{} -> {} ({}, {}, matched_by={})",
                res.raw,
                res.slug,
                res.name,
                if res.known { "known" } else { "custom" },
                res.matched_by
            );
        }
        return Ok(());
    }
    let mut list = list_agent_registry_dtos();
    if let Some(cat) = category.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let lc = cat.to_ascii_lowercase();
        list.retain(|a| a.category == lc);
    }
    if as_json {
        println!("{}", serde_json::to_string(&Envelope { ok: true, data: list })?);
    } else {
        for a in list {
            let skill = a.skill_rel.as_deref().unwrap_or("(仅 AGENTS.md / 来源标识)");
            println!(
                "{:<16} {:<20} {:<9} {:<12} {}",
                a.slug, a.name, a.short_label, a.category, skill
            );
        }
    }
    Ok(())
}

pub(crate) fn handle_pet_cmd(
    store: &Store,
    data_dir: &Path,
    raw_agent: &str,
    as_json: bool,
    cmd: PetCmd,
) -> Result<()> {
    match cmd {
        PetCmd::Say {
            text,
            mood,
            title,
            level,
        } => {
            let clean_text = text.trim().to_string();
            if clean_text.is_empty() {
                return Err(VetroError::Validation("text cannot be empty".into()));
            }
            let clean_mood = validate_state_key(&mood)?;
            let clean_level = match level.trim().to_ascii_lowercase().as_str() {
                "warn" | "warning" => "warn",
                "critical" | "error" => "critical",
                "info" => "info",
                other => {
                    return Err(VetroError::Validation(format!(
                        "invalid level '{other}' (expected info|warn|critical)"
                    )))
                }
            };
            let resolved = resolve_agent(raw_agent);
            let notice = TransientNotice {
                id: new_id(),
                agent: resolved.slug.clone(),
                title: title.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()),
                message: clean_text,
                level: clean_level.to_string(),
                mood: Some(clean_mood),
                raw_agent: if resolved.slug != raw_agent.trim() {
                    Some(sanitize_raw_actor_for_audit(raw_agent))
                } else {
                    None
                },
                created_at: now_ms(),
            };
            let sent = ipc::try_notify_gui_with_payload(
                data_dir,
                "pet_say",
                &resolved.slug,
                Some(notice.message.clone()),
                None,
                serde_json::to_value(&notice).ok(),
            );
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "delivered": sent, "notice": notice }),
                    })?
                );
            } else if sent {
                println!("桌宠已开口：{}", notice.message);
            } else {
                println!("桌面端未运行 · 台词预览：{}", notice.message);
            }
        }
        PetCmd::Random { category, persona } => {
            let settings = store.get_settings()?;
            let target_persona = persona
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&settings.active_pack_id);
            let cat = find_category_meta(&category)
                .ok_or_else(|| VetroError::NotFound(format!("phrase category '{category}'")))?;
            let seed = (now_ms() as u64) ^ (std::process::id() as u64).rotate_left(13);
            let entry = store.pick_phrase(target_persona, &cat.id, seed)?;
            let rendered = render_phrase_template(&entry.text, &sample_vars_for_category(&cat.id));
            let notice = TransientNotice {
                id: new_id(),
                agent: "vetrobox".to_string(),
                title: None,
                message: rendered.clone(),
                level: "info".to_string(),
                mood: Some(cat.mood.clone()),
                raw_agent: None,
                created_at: now_ms(),
            };
            let sent = ipc::try_notify_gui_with_payload(
                data_dir,
                "pet_say",
                "vetrobox",
                Some(rendered.clone()),
                None,
                serde_json::to_value(&notice).ok(),
            );
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({
                            "delivered": sent,
                            "persona_id": target_persona,
                            "category_id": cat.id,
                            "mood": cat.mood,
                            "phrase": entry,
                            "rendered": rendered,
                        }),
                    })?
                );
            } else {
                println!("[{} / {}] {}", target_persona, cat.label, rendered);
            }
        }
    }
    Ok(())
}

pub(crate) fn handle_reminder_cmd(
    store: &mut Store,
    data_dir: &Path,
    agent: &str,
    as_json: bool,
    cmd: ReminderCmd,
) -> Result<()> {
    match cmd {
        ReminderCmd::List => {
            let cfg = store.get_reminder_settings()?;
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: cfg })?);
            } else {
                println!(
                    "全局：强度={} | 勿扰={}({}-{}) | 全部暂停={} | 专注屏蔽闲聊={}",
                    cfg.global.intensity.as_str(),
                    if cfg.global.quiet_hours_enabled { "开" } else { "关" },
                    cfg.global.quiet_hours_start,
                    cfg.global.quiet_hours_end,
                    cfg.global.paused_all,
                    cfg.global.focus_suppress_ambient
                );
                for r in cfg.rules {
                    let st = if r.enabled { "开" } else { "关" };
                    println!(
                        "{:<20} [{st}] P{} 冷却={}m 上限={}/天 {}",
                        r.rule_id, r.priority, r.cooldown_min, r.daily_cap, r.label
                    );
                }
            }
        }
        ReminderCmd::Set(args) => {
            let ReminderSetArgs {
                rule_id,
                intensity,
                quiet_enabled,
                quiet_start,
                quiet_end,
                quiet_allow_critical,
                pause,
                focus_suppress,
                max_aggregate,
                enabled,
                time,
                threshold_min,
                threshold_count,
                threshold_days,
                cooldown,
                daily_cap,
                priority,
            } = *args;
            if let Some(rid) = rule_id {
                let patch = ReminderRulePatch {
                    enabled,
                    priority,
                    time_hhmm: time.map(Some),
                    threshold_min: threshold_min.map(Some),
                    threshold_count: threshold_count.map(Some),
                    threshold_days: threshold_days.map(Some),
                    cooldown_min: cooldown,
                    daily_cap,
                };
                if patch.enabled.is_none()
                    && patch.priority.is_none()
                    && patch.time_hhmm.is_none()
                    && patch.threshold_min.is_none()
                    && patch.threshold_count.is_none()
                    && patch.threshold_days.is_none()
                    && patch.cooldown_min.is_none()
                    && patch.daily_cap.is_none()
                {
                    return Err(VetroError::Validation(
                        "请至少提供一个规则参数（如 --enabled / --time / --cooldown / --daily-cap）".into(),
                    ));
                }
                let updated = store.update_reminder_rule(&rid, patch)?;
                ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
                if as_json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: updated })?);
                } else {
                    println!("已更新规则 {}（{}）", updated.rule_id, updated.label);
                }
            } else {
                let mut g = store.get_reminder_settings()?.global;
                let mut touched = false;
                if let Some(v) = intensity {
                    g.intensity = ReminderIntensity::parse(&v)?;
                    touched = true;
                }
                if let Some(v) = quiet_enabled {
                    g.quiet_hours_enabled = v;
                    touched = true;
                }
                if let Some(v) = quiet_start {
                    g.quiet_hours_start = v;
                    touched = true;
                }
                if let Some(v) = quiet_end {
                    g.quiet_hours_end = v;
                    touched = true;
                }
                if let Some(v) = quiet_allow_critical {
                    g.quiet_hours_allow_critical = v;
                    touched = true;
                }
                if let Some(v) = pause {
                    g.paused_all = v;
                    touched = true;
                }
                if let Some(v) = focus_suppress {
                    g.focus_suppress_ambient = v;
                    touched = true;
                }
                if let Some(v) = max_aggregate {
                    g.max_aggregate_items = v;
                    touched = true;
                }
                if !touched {
                    return Err(VetroError::Validation(
                        "请指定 rule_id 或全局参数（如 --intensity / --pause / --quiet-start）".into(),
                    ));
                }
                let saved = store.update_reminder_global(g)?;
                ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
                if as_json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: saved })?);
                } else {
                    println!(
                        "已更新提醒全局配置：强度={} 勿扰={}({}-{}) 暂停={}",
                        saved.intensity.as_str(),
                        saved.quiet_hours_enabled,
                        saved.quiet_hours_start,
                        saved.quiet_hours_end,
                        saved.paused_all
                    );
                }
            }
        }
        ReminderCmd::Test { rule_id, persona } => {
            let payload = store.build_test_reminder(&rule_id, persona.as_deref())?;
            let sent = ipc::try_notify_gui_with_payload(
                data_dir,
                "reminder_preview",
                agent,
                Some(payload.subtitle.clone()),
                None,
                serde_json::to_value(&payload).ok(),
            );
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "delivered": sent, "reminder": payload }),
                    })?
                );
            } else {
                println!("[测试 {}] {} — {}", payload.rule_id, payload.title, payload.subtitle);
            }
        }
        ReminderCmd::Reset => {
            let cfg = store.reset_reminder_settings()?;
            ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: cfg })?);
            } else {
                println!("已恢复默认提醒配置");
            }
        }
    }
    Ok(())
}

pub(crate) fn handle_phrase_cmd(
    store: &mut Store,
    data_dir: &Path,
    agent: &str,
    as_json: bool,
    cmd: PhraseCmd,
) -> Result<()> {
    match cmd {
        PhraseCmd::List { persona, category } => {
            let catalog = store.list_pet_phrases(persona.as_deref(), category.as_deref())?;
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: catalog })?);
            } else {
                for p in catalog.phrases {
                    let tag = if p.is_custom {
                        "[自建]"
                    } else if p.is_modified {
                        "[已改]"
                    } else {
                        "[默认]"
                    };
                    println!("{}  {tag}  {}", p.id, p.text);
                }
            }
        }
        PhraseCmd::Add {
            text,
            category,
            persona,
            mood,
        } => {
            let settings = store.get_settings()?;
            let target_persona = persona
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&settings.active_pack_id);
            let entry = store.add_pet_phrase_with_mood(
                target_persona,
                &category,
                &text,
                mood.as_deref(),
            )?;
            ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: entry })?);
            } else {
                println!("已新增语句 {} [{}]：{}", entry.id, entry.mood, entry.text);
            }
        }
        PhraseCmd::Edit { id, text, mood } => {
            let entry = store.update_pet_phrase_with_mood(&id, &text, mood.as_deref())?;
            ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: entry })?);
            } else {
                println!("已更新语句 {} [{}]：{}", entry.id, entry.mood, entry.text);
            }
        }
        PhraseCmd::Rm { id } => {
            let deleted = store.delete_pet_phrase(&id)?;
            ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "deleted": deleted, "id": id }),
                    })?
                );
            } else {
                println!("已删除语句 {id}");
            }
        }
        PhraseCmd::Reset {
            persona,
            category,
            id,
        } => {
            let count = store.reset_pet_phrases(
                persona.as_deref(),
                category.as_deref(),
                id.as_deref(),
            )?;
            ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "restored": count }),
                    })?
                );
            } else {
                println!("已恢复 {count} 条默认语句");
            }
        }
    }
    Ok(())
}
