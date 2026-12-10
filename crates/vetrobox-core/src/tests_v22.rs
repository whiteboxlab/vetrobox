//! Adversarial tests for VetroBox 2.2:
//! - Task A: Parallel focus sessions, pause/resume persistence across restart, auto-settlement,
//!   interval-union math, cross-rollover splitting, v3 -> v4 idempotent migration, concurrency
//! - Task B: Desktop pet reminder engine (all rules, dedup across restart, sleep/wake coalescing,
//!   cross-midnight quiet hours, intensity presets, focus shielding, rollover boundary, aggregation,
//!   deleted/completed exclusion) & Phrase Library permission/template enforcement
//! - Task C: 38-agent unified registry, multi-strength normalization, audit raw retention, DSH YAML quoting
//! - Task E: Demo data `is_demo` hard isolation & `preview_demo_data` / `clear_demo_data_report`

use crate::*;
use std::collections::HashSet;
use std::sync::{Arc, Barrier};
use std::thread;

fn actor(name: &str) -> ActorContext {
    ActorContext {
        actor: name.to_string(),
        session_id: Some(format!("sess-{name}")),
    }
}

fn temp_db_dir(tag: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("vb-v22-{tag}-{}", new_id()))
}

// ============================================================================
// Task A: Parallel Focus Sessions, Interval Union Math & Migration v4
// ============================================================================

#[test]
fn parallel_focus_idempotent_pause_resume_survives_restart_and_auto_settles() {
    let dir = temp_db_dir("focus-restart");
    let mut s = Store::open_dir(&dir).unwrap();
    let a = actor("claude-code");
    let base = 1_796_900_000_000i64; // fixed deterministic epoch ms

    let t1 = s
        .create_item(
            CreateItemInput {
                title: "并发任务 A".into(),
                time_kind: Some(TimeKind::Untimed),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    let t2 = s
        .create_item(
            CreateItemInput {
                title: "并发任务 B".into(),
                time_kind: Some(TimeKind::Untimed),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    let t3 = s
        .create_item(
            CreateItemInput {
                title: "并发任务 C".into(),
                time_kind: Some(TimeKind::Untimed),
                ..Default::default()
            },
            &a,
        )
        .unwrap();

    // Start 3 sessions in parallel — NONE auto-closes the others
    let f1 = s.start_focus_at(Some(&t1.id), "stopwatch", None, base).unwrap();
    let f2 = s
        .start_focus_at(Some(&t2.id), "pomodoro", Some(25), base + 10_000)
        .unwrap();
    let f3 = s
        .start_focus_at(Some(&t3.id), "stopwatch", None, base + 20_000)
        .unwrap();
    assert_eq!(s.list_active_focus_at(base + 30_000).unwrap().len(), 3);

    // Starting again on same item is strictly idempotent (returns existing session ID)
    let f1_dup = s
        .start_focus_at(Some(&t1.id), "stopwatch", None, base + 30_000)
        .unwrap();
    assert_eq!(f1_dup.id, f1.id);
    assert_eq!(s.list_active_focus_at(base + 30_000).unwrap().len(), 3);

    // Pause f1 after 60s active; double-pause is idempotent
    let p1 = s.pause_focus_at(&f1.id, base + 60_000).unwrap();
    assert_eq!(p1.paused_at, Some(base + 60_000));
    assert_eq!(p1.elapsed_sec, 60);
    let p1_again = s.pause_focus_at(&f1.id, base + 120_000).unwrap();
    assert_eq!(p1_again.paused_at, Some(base + 60_000));
    assert_eq!(p1_again.elapsed_sec, 60);

    // Simulate app restart: close Store and reopen from disk!
    drop(s);
    let mut s = Store::open_dir(&dir).unwrap();
    let active_after_restart = s.list_active_focus_at(base + 300_000).unwrap();
    assert_eq!(active_after_restart.len(), 3);
    let f1_re = active_after_restart.iter().find(|x| x.id == f1.id).unwrap();
    assert_eq!(f1_re.paused_at, Some(base + 60_000));
    assert_eq!(f1_re.elapsed_sec, 60, "paused session must stay frozen across restart");

    // Resume f1 at +300s (paused 240s), then run 40s more -> total active = 100s
    let r1 = s.resume_focus_at(&f1.id, base + 300_000).unwrap();
    assert_eq!(r1.paused_at, None);
    assert_eq!(r1.paused_total_ms, 240_000);
    // Double-resume is idempotent
    let r1_again = s.resume_focus_at(&f1.id, base + 310_000).unwrap();
    assert_eq!(r1_again.paused_total_ms, 240_000);

    let stopped1 = s
        .stop_focus_by_id_at(Some(&f1.id), true, Some("完成一段".into()), None, base + 340_000)
        .unwrap()
        .unwrap();
    assert_eq!(stopped1.elapsed_sec, 100);
    assert_eq!(stopped1.paused_total_ms, 240_000);
    assert!(stopped1.completed);

    // Pause f2, then complete_item(t2) must auto-settle f2 without touching f3!
    s.pause_focus_at(&f2.id, base + 130_000).unwrap();
    s.complete_item(&t2.id, Some("搞定".into()), &a).unwrap();
    let rem = s.list_active_focus_at(base + 350_000).unwrap();
    assert_eq!(rem.len(), 1);
    assert_eq!(rem[0].id, f3.id);

    // delete_item(t3) must auto-settle f3!
    s.delete_item(&t3.id, &a).unwrap();
    assert!(s.list_active_focus_at(base + 360_000).unwrap().is_empty());

    // skip_item also auto-settles active focus
    let t4 = s
        .create_item(
            CreateItemInput {
                title: "跳过自动结算".into(),
                time_kind: Some(TimeKind::Untimed),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    s.start_focus_at(Some(&t4.id), "stopwatch", None, base + 400_000)
        .unwrap();
    assert_eq!(s.list_active_focus_at(base + 410_000).unwrap().len(), 1);
    s.skip_item(&t4.id, Some("改期".into()), &a).unwrap();
    assert!(s.list_active_focus_at(base + 420_000).unwrap().is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn interval_union_math_and_parallel_analytics_deoverlap_exact() {
    // Pure math edge cases: empty, inverted, nested, contiguous, multi-overlap
    assert_eq!(union_duration_ms(&[]), 0);
    assert_eq!(union_duration_ms(&[(100, 100), (200, 100)]), 0);
    assert_eq!(
        union_duration_ms(&[(0, 3_600_000), (0, 3_600_000), (0, 3_600_000)]),
        3_600_000
    );
    assert_eq!(
        union_duration_ms(&[(1000, 5000), (2000, 3000), (5000, 7000), (9000, 10000)]),
        7000
    );

    // End-to-end Store analytics: 3 parallel tasks each run 60 min in the same hour ->
    // today_focus_min == 60, total_focus_min == 60, while EACH item individually has 3600s!
    let mut s = Store::open_in_memory().unwrap();
    let a = actor("codex");
    let now = time_util::now_ms();
    let settings = s.get_settings().unwrap();
    let today = time_util::logical_date_for_ms(now, settings.rollover_hour, settings.rollover_minute);
    let (day_start, _) =
        time_util::day_range_ms(&today, settings.rollover_hour, settings.rollover_minute).unwrap();
    let t0 = day_start + 3_600_000; // 1 hour after rollover (guaranteed inside today)

    let mut ids = Vec::new();
    for i in 0..3 {
        let it = s
            .create_item(
                CreateItemInput {
                    title: format!("并行任务 {i}"),
                    time_kind: Some(TimeKind::Untimed),
                    ..Default::default()
                },
                &a,
            )
            .unwrap();
        let sess = s.start_focus_at(Some(&it.id), "stopwatch", None, t0).unwrap();
        s.stop_focus_by_id_at(Some(&sess.id), true, None, None, t0 + 3_600_000)
            .unwrap();
        ids.push(it.id);
    }

    // Add a 4th session with a pause gap: runs [t0 + 2h, t0 + 2h20m], paused 20m, runs [t0 + 2h40m, t0 + 3h] -> 40 min active
    let it4 = s
        .create_item(
            CreateItemInput {
                title: "带暂停任务".into(),
                time_kind: Some(TimeKind::Untimed),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    let f4 = s
        .start_focus_at(Some(&it4.id), "stopwatch", None, t0 + 7_200_000)
        .unwrap();
    s.pause_focus_at(&f4.id, t0 + 8_400_000).unwrap();
    s.resume_focus_at(&f4.id, t0 + 9_600_000).unwrap();
    s.stop_focus_by_id_at(Some(&f4.id), true, None, None, t0 + 10_800_000)
        .unwrap();

    // Eval at t0 + 4h (still inside logical today)
    let eval_at = t0 + 14_400_000;
    let rep = s.analytics(7, Some(eval_at)).unwrap();
    assert_eq!(rep.today_focus_min, 100, "60m union of 3 parallel + 40m net paused = 100m");
    assert_eq!(rep.total_focus_min, 100);
    let today_heat = rep.heatmap.iter().find(|h| h.date == today).unwrap();
    assert_eq!(today_heat.focus_min, 100);

    // Per-item totals are strictly independent!
    let totals = s.item_focus_totals_at(eval_at).unwrap();
    for id in &ids {
        assert_eq!(totals.get(id).copied(), Some(3600));
    }
    assert_eq!(totals.get(&it4.id).copied(), Some(2400));
}

#[test]
fn v4_migration_from_legacy_v3_db_is_lossless_normalizes_agents_and_is_triple_idempotent() {
    let dir = temp_db_dir("mig-v4");
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("vetrobox.db");
    let now = time_util::now_ms();

    // Hand-craft a genuine v3 SQLite DB (missing paused_at, paused_total_ms, is_demo, focus_segments,
    // reminder_rule_counters, pet_phrase_overrides) with legacy aliases & demo/real items
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            INSERT INTO meta(key, value) VALUES('schema_version', '3');
            CREATE TABLE items (
                id TEXT PRIMARY KEY, title TEXT NOT NULL,
                time_kind TEXT NOT NULL CHECK (time_kind IN ('todo','untimed')),
                effort TEXT NOT NULL DEFAULT 'short' CHECK (effort IN ('short','long')),
                status TEXT NOT NULL CHECK (status IN ('pending','in_progress','completed','overdue','unsettled','missed','skipped','archived')),
                priority TEXT NOT NULL DEFAULT 'normal',
                color_tag TEXT NOT NULL DEFAULT 'sapphire',
                tags_json TEXT NOT NULL DEFAULT '[]',
                start_at INTEGER, end_at INTEGER, due_at INTEGER, planned_min INTEGER,
                actual_start_at INTEGER, actual_end_at INTEGER, completed_at INTEGER,
                completion_note TEXT, skip_reason TEXT, is_daily INTEGER NOT NULL DEFAULT 0,
                recurrence_json TEXT, reminder_tier TEXT NOT NULL DEFAULT 'bubble',
                remind_before_min INTEGER NOT NULL DEFAULT 15,
                source_agent TEXT NOT NULL DEFAULT 'manual',
                source_session TEXT, source_workspace TEXT, source_project TEXT,
                has_detail INTEGER NOT NULL DEFAULT 0, playbook_json TEXT,
                version INTEGER NOT NULL DEFAULT 1, device_id TEXT NOT NULL,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
            );
            CREATE TABLE focus_sessions (
                id TEXT PRIMARY KEY, item_id TEXT, occurrence_id TEXT,
                mode TEXT NOT NULL DEFAULT 'stopwatch', target_min INTEGER,
                started_at INTEGER NOT NULL, ended_at INTEGER,
                elapsed_sec INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0, note TEXT
            );
            CREATE TABLE ideas (
                id TEXT PRIMARY KEY, content TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]',
                source_agent TEXT NOT NULL DEFAULT 'manual', pinned INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
            );
            "#,
        )
        .unwrap();
        conn.execute(
            "INSERT INTO items(id,title,time_kind,effort,status,tags_json,source_agent,source_session,device_id,created_at,updated_at)
             VALUES('legacy-real','真实任务','untimed','short','pending','[\"work\"]','deepseek','s1','dev1',?1,?1)",
            rusqlite::params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO items(id,title,time_kind,effort,status,tags_json,source_agent,source_session,device_id,created_at,updated_at)
             VALUES('legacy-demo','旧示例','untimed','short','pending','[\"demo\"]','claude','demo-01','dev1',?1,?1)",
            rusqlite::params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO ideas(id,content,tags_json,source_agent,pinned,created_at,updated_at)
             VALUES('idea-1','老灵感','[]','cursor',0,?1,?1)",
            rusqlite::params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO focus_sessions(id,item_id,started_at,ended_at,elapsed_sec,completed,note)
             VALUES('fs-legacy','legacy-real',?1,?2,600,1,'ok')",
            rusqlite::params![now - 600_000, now],
        )
        .unwrap();
    }

    // Open 1st time: migrates v3 -> v4
    {
        let mut s = Store::open_dir(&dir).unwrap();
        let real = s.get_item("legacy-real").unwrap();
        assert_eq!(real.source.agent, "dsh");
        assert!(!real.is_demo);

        let demo = s.get_item("legacy-demo").unwrap();
        assert_eq!(demo.source.agent, "claude-code");
        assert!(demo.is_demo);

        let idea = s.get_idea("idea-1").unwrap();
        assert_eq!(idea.source_agent, "grok-build");
        assert!(!idea.is_demo);

        // Now create a NEW real item tagged #demo after v4 migration
        let real_with_demo_tag = s
            .create_item(
                CreateItemInput {
                    title: "用户真任务带demo标签".into(),
                    time_kind: Some(TimeKind::Untimed),
                    tags: Some(vec!["demo".into()]),
                    ..Default::default()
                },
                &actor("codex"),
            )
            .unwrap();
        assert!(!real_with_demo_tag.is_demo);
    }

    // Reopen 2nd & 3rd time: strictly idempotent and must NEVER mark post-v4 #demo real task as is_demo!
    for _ in 0..2 {
        let s = Store::open_dir(&dir).unwrap();
        let all = s.list_items(false).unwrap();
        let user_demo_tag = all
            .iter()
            .find(|i| i.title == "用户真任务带demo标签")
            .unwrap();
        assert!(
            !user_demo_tag.is_demo,
            "re-opening v4 DB must never retroactively mark real #demo-tagged item as is_demo!"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn concurrent_6_threads_parallel_focus_and_settlement_zero_corruption() {
    let dir = temp_db_dir("focus-conc");
    let item_ids: Vec<String> = {
        let mut s = Store::open_dir(&dir).unwrap();
        let a = actor("codex");
        (0..6)
            .map(|i| {
                s.create_item(
                    CreateItemInput {
                        title: format!("多线程计时任务 {i}"),
                        time_kind: Some(TimeKind::Untimed),
                        ..Default::default()
                    },
                    &a,
                )
                .unwrap()
                .id
            })
            .collect()
    };

    let barrier = Arc::new(Barrier::new(6));
    let mut handles = Vec::new();
    for (idx, iid) in item_ids.iter().cloned().enumerate() {
        let dir_c = dir.clone();
        let bar = barrier.clone();
        handles.push(thread::spawn(move || {
            let mut s = Store::open_dir(&dir_c).unwrap();
            bar.wait();
            let sess = s.start_focus(Some(&iid), "stopwatch", None).unwrap();
            let sess_dup = s.start_focus(Some(&iid), "stopwatch", None).unwrap();
            assert_eq!(sess.id, sess_dup.id);
            let _ = s.pause_focus(&sess.id).unwrap();
            let _ = s.resume_focus(&sess.id).unwrap();
            if idx % 2 == 0 {
                s.complete_item(&iid, Some("并发完成".into()), &actor("codex"))
                    .unwrap();
            } else {
                s.stop_focus_by_id(Some(&sess.id), true, None, None).unwrap();
            }
        }));
    }
    for h in handles {
        h.join().unwrap();
    }
    let s = Store::open_dir(&dir).unwrap();
    assert!(s.list_active_focus().unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

// ============================================================================
// Task B: Reminder Engine & Phrase Library Adversarial Tests
// ============================================================================

#[test]
fn embedded_pet_phrases_json_is_pure_mit_default_prism_19_categories_and_60_plus_phrases() {
    let schema = default_phrase_schema();
    assert_eq!(schema.schema_version, 1);
    // Open-source MIT main repo MUST embed ONLY the neutral `default-prism` fallback (zero third-party personas!)
    assert_eq!(schema.personas, vec!["default-prism".to_string()]);
    assert_eq!(schema.phrases.len(), 1);
    assert_eq!(schema.categories.len(), 19);

    let mut all_ids = HashSet::new();
    for persona in &schema.personas {
        let pmap = schema
            .phrases
            .get(persona)
            .unwrap_or_else(|| panic!("missing persona {persona} in pet_phrases.json"));
        let mut total_for_persona = 0usize;
        for cat in &schema.categories {
            let list = pmap.get(&cat.id).unwrap_or_else(|| {
                panic!("missing category {} for persona {persona}", cat.id)
            });
            assert!(
                !list.is_empty(),
                "empty phrase list for {persona}/{}",
                cat.id
            );
            for item in list {
                assert!(
                    all_ids.insert(item.id.clone()),
                    "duplicate phrase id {}",
                    item.id
                );
                assert!(
                    item.id.starts_with(&format!("{persona}:{}:", cat.id)),
                    "bad phrase id format {}",
                    item.id
                );
                validate_phrase_template(&item.text, cat).unwrap_or_else(|e| {
                    panic!("invalid embedded phrase {} ({}): {e}", item.id, item.text)
                });
                total_for_persona += 1;
            }
        }
        assert!(
            total_for_persona >= 60,
            "persona {persona} must have >= 60 phrases, got {total_for_persona}"
        );
    }
}

#[test]
fn phrase_library_enforces_conditional_vs_general_permissions_and_template_validation() {
    let dir = temp_db_dir("phrases");
    let mut s = Store::open_dir(&dir).unwrap();

    // Conditional rule `before_due`: add & delete MUST be rejected!
    assert!(s
        .add_pet_phrase("demo-cat", "before_due", "「{title}」快到了")
        .is_err());
    assert!(s.delete_pet_phrase("demo-cat:before_due:1").is_err());

    // Template validation rejects missing required var, unknown var, unclosed brace, control chars
    assert!(s
        .update_pet_phrase("demo-cat:before_due:1", "还有 {minutes} 分钟")
        .is_err());
    assert!(s
        .update_pet_phrase("demo-cat:before_due:1", "「{title}」{unknown_var}")
        .is_err());
    assert!(s
        .update_pet_phrase("demo-cat:before_due:1", "「{title}」未闭合 {minutes")
        .is_err());
    assert!(s
        .update_pet_phrase("demo-cat:before_due:1", "「{title}」\n换行禁止")
        .is_err());

    // Valid edit on conditional rule persists across restart & resets cleanly
    let edited = s
        .update_pet_phrase("demo-cat:before_due:1", "自定义提醒：「{title}」剩 {minutes} 分！")
        .unwrap();
    assert!(edited.is_modified);
    assert!(!edited.is_custom);

    // General category `idle_chatter`: add, edit, delete custom, delete default tombstone, reset!
    let added = s
        .add_pet_phrase("demo-cat", "idle_chatter", "记得喝口温水呀")
        .unwrap();
    assert!(added.is_custom);
    let added_edit = s
        .update_pet_phrase(&added.id, "记得喝口温水并眨眨眼")
        .unwrap();
    assert_eq!(added_edit.text, "记得喝口温水并眨眨眼");

    // Tombstone a default general phrase
    assert!(s.delete_pet_phrase("demo-cat:idle_chatter:1").unwrap());

    drop(s);
    let mut s = Store::open_dir(&dir).unwrap();
    let cat_before = s
        .list_pet_phrases(Some("demo-cat"), Some("before_due"))
        .unwrap();
    assert!(cat_before
        .phrases
        .iter()
        .any(|p| p.id == "demo-cat:before_due:1" && p.text.contains("自定义提醒") && p.is_modified));

    let cat_idle = s
        .list_pet_phrases(Some("demo-cat"), Some("idle_chatter"))
        .unwrap();
    assert!(!cat_idle.phrases.iter().any(|p| p.id == "demo-cat:idle_chatter:1"));
    assert!(cat_idle.phrases.iter().any(|p| p.id == added.id));

    // Delete custom phrase
    assert!(s.delete_pet_phrase(&added.id).unwrap());

    // Reset all overrides restores both modified conditional and tombstoned general default
    let restored = s.reset_pet_phrases(Some("demo-cat"), None, None).unwrap();
    assert!(restored >= 2);
    let cat_idle_after = s
        .list_pet_phrases(Some("demo-cat"), Some("idle_chatter"))
        .unwrap();
    assert!(cat_idle_after
        .phrases
        .iter()
        .any(|p| p.id == "demo-cat:idle_chatter:1"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reminder_engine_dedup_across_restart_quiet_hours_intensity_focus_shield_and_aggregation() {
    let dir = temp_db_dir("rem-engine");
    let mut s = Store::open_dir(&dir).unwrap();
    let a = actor("claude-code");

    // Pick a deterministic midday timestamp inside today's logical day
    let now = time_util::now_ms();
    let cfg = s.get_settings().unwrap();
    let today = time_util::logical_date_for_ms(now, cfg.rollover_hour, cfg.rollover_minute);
    let (day_start, _) =
        time_util::day_range_ms(&today, cfg.rollover_hour, cfg.rollover_minute).unwrap();
    let t_midday = day_start + 9 * 3_600_000; // 12:00 local if rollover is 03:00

    // Create 4 overdue todos, 1 completed overdue todo, 1 deleted overdue todo, and 5 short untimed tasks
    for i in 0..4 {
        s.create_item(
            CreateItemInput {
                title: format!("逾期任务 #{i}"),
                time_kind: Some(TimeKind::Todo),
                start_at: Some(t_midday - 7_200_000),
                due_at: Some(t_midday - 1_800_000 + i * 60_000),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    }
    let done_it = s
        .create_item(
            CreateItemInput {
                title: "已完成不应提醒".into(),
                time_kind: Some(TimeKind::Todo),
                start_at: Some(t_midday - 7_200_000),
                due_at: Some(t_midday - 600_000),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    s.complete_item(&done_it.id, None, &a).unwrap();

    let del_it = s
        .create_item(
            CreateItemInput {
                title: "已删除不应提醒".into(),
                time_kind: Some(TimeKind::Todo),
                start_at: Some(t_midday - 7_200_000),
                due_at: Some(t_midday - 600_000),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    s.delete_item(&del_it.id, &a).unwrap();

    for i in 0..5 {
        s.create_item(
            CreateItemInput {
                title: format!("短积压 #{i}"),
                time_kind: Some(TimeKind::Untimed),
                effort: Some(TaskEffort::Short),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    }

    // 1. Quiet hours (cross-midnight 23:30 - 07:30) blocks EVERYTHING at 02:00 and 23:45
    assert!(is_in_quiet_hours(23 * 60 + 45, "23:30", "07:30"));
    assert!(is_in_quiet_hours(2 * 60, "23:30", "07:30"));
    assert!(!is_in_quiet_hours(12 * 60, "23:30", "07:30"));
    let mut g = s.get_reminder_settings().unwrap().global;
    g.quiet_hours_start = "23:30".into();
    g.quiet_hours_end = "07:30".into();
    s.update_reminder_global(g.clone()).unwrap();
    assert!(s
        .evaluate_reminders_at(t_midday, 2, 0, Some(t_midday - 15_000))
        .unwrap()
        .is_empty());

    // 2. Global pause blocks everything
    g.paused_all = true;
    s.update_reminder_global(g.clone()).unwrap();
    assert!(s
        .evaluate_reminders_at(t_midday, 12, 0, Some(t_midday - 15_000))
        .unwrap()
        .is_empty());
    g.paused_all = false;
    s.update_reminder_global(g.clone()).unwrap();

    // 3. Running focus suppresses `untimed_backlog` & `morning_briefing`, while `due_or_overdue` STILL fires & aggregates all 4 into 1!
    let focus = s.start_focus_at(None, "stopwatch", None, t_midday - 60_000).unwrap();
    let fired = s
        .evaluate_reminders_at(t_midday, 12, 0, Some(t_midday - 15_000))
        .unwrap();
    assert_eq!(fired.len(), 1);
    assert_eq!(fired[0].rule_id, "due_or_overdue");
    assert_eq!(fired[0].count, Some(4), "4 overdue items must aggregate into 1 reminder, excluding completed & deleted");
    assert!(!fired[0].subtitle.contains("已完成不应提醒"));
    assert!(!fired[0].subtitle.contains("已删除不应提醒"));

    // 4. Restart DB: same tick MUST NOT re-fire `due_or_overdue` (dedup persisted!)
    drop(s);
    let mut s = Store::open_dir(&dir).unwrap();
    let fired_again = s
        .evaluate_reminders_at(t_midday + 30_000, 12, 1, Some(t_midday))
        .unwrap();
    assert!(
        fired_again.iter().all(|r| r.rule_id != "due_or_overdue"),
        "overdue reminder must not re-fire after restart on same logical day"
    );

    // 5. Pause focus -> focus shield lifts; quiet intensity STILL suppresses P3 `untimed_backlog`, moderate allows it!
    s.pause_focus_at(&focus.id, t_midday + 30_000).unwrap();
    g.intensity = ReminderIntensity::Quiet;
    s.update_reminder_global(g.clone()).unwrap();
    let quiet_out = s
        .evaluate_reminders_at(t_midday + 45_000, 12, 1, Some(t_midday + 30_000))
        .unwrap();
    assert!(quiet_out.iter().all(|r| r.rule_id != "untimed_backlog"));

    g.intensity = ReminderIntensity::Moderate;
    s.update_reminder_global(g).unwrap();
    // 60s after `due_or_overdue` (t_midday), 90s inter-alert pacing MUST keep non-P1 alerts quiet!
    let paced_out = s
        .evaluate_reminders_at(t_midday + 60_000, 12, 1, Some(t_midday + 45_000))
        .unwrap();
    assert!(
        paced_out.is_empty(),
        "90s inter-alert pacing must suppress immediate follow-up bursts"
    );

    // After 90s gap (+120s), highest-priority pending rule (`morning_briefing`, P2) fires strictly 1-at-a-time
    let step1 = s
        .evaluate_reminders_at(t_midday + 120_000, 12, 2, Some(t_midday + 105_000))
        .unwrap();
    assert_eq!(step1.len(), 1);
    assert_eq!(step1[0].rule_id, "morning_briefing");

    // After another 90s gap (+240s), `untimed_backlog` (P3) fires cleanly!
    let step2 = s
        .evaluate_reminders_at(t_midday + 240_000, 12, 4, Some(t_midday + 225_000))
        .unwrap();
    assert_eq!(step2.len(), 1);
    assert_eq!(step2[0].rule_id, "untimed_backlog");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reminder_engine_sleep_wake_coalescing_rollover_boundary_and_focus_too_long() {
    let mut s = Store::open_in_memory().unwrap();
    let a = actor("codex");
    // Disable quiet hours so we can test 00:45 vs 03:00 rollover directly
    let mut g = s.get_reminder_settings().unwrap().global;
    g.quiet_hours_enabled = false;
    s.update_reminder_global(g).unwrap();

    let now = time_util::now_ms();
    let cfg = s.get_settings().unwrap();
    let today = time_util::logical_date_for_ms(now, cfg.rollover_hour, cfg.rollover_minute);
    let (day_start, day_end) =
        time_util::day_range_ms(&today, cfg.rollover_hour, cfg.rollover_minute).unwrap();

    // Add 1 daily task (pending) + 1 due-soon todo + 1 overdue todo
    s.create_item(
        CreateItemInput {
            title: "每日打卡".into(),
            is_daily: Some(true),
            ..Default::default()
        },
        &a,
    )
    .unwrap();
    let due_time = day_start + 18 * 3_600_000;
    s.create_item(
        CreateItemInput {
            title: "晚间发布".into(),
            time_kind: Some(TimeKind::Todo),
            start_at: Some(due_time - 3_600_000),
            due_at: Some(due_time),
            ..Default::default()
        },
        &a,
    )
    .unwrap();

    // Sleep/Wake jump (+3 hours): multiple rules (due_or_overdue + morning_briefing + daily_evening_wrap + bedtime_gentle)
    // collapse into ONE single `sleep_wake_digest`!
    let wake_ts = due_time + 3_600_000;
    let wake_out = s
        .evaluate_reminders_at(wake_ts, 22, 45, Some(wake_ts - 3 * 3_600_000))
        .unwrap();
    assert_eq!(wake_out.len(), 1, "sleep/wake must coalesce missed reminders into 1 digest");
    assert_eq!(wake_out[0].rule_id, "sleep_wake_digest");
    assert!(wake_out[0].count.unwrap_or(0) >= 2);

    // Next normal tick 15s later emits 0 duplicates (absorbed dedup keys were persisted!)
    let next_out = s
        .evaluate_reminders_at(wake_ts + 15_000, 22, 46, Some(wake_ts))
        .unwrap();
    assert!(next_out.is_empty(), "absorbed reminders must not re-fire after wake digest");

    // Rollover boundary test:
    // At 00:45 (still same logical day before 03:00 rollover), `bedtime_firm` (23:30) fires!
    let late_same_day = day_end - 2 * 3_600_000;
    let firm_out = s
        .evaluate_reminders_at(late_same_day, 0, 45, Some(late_same_day - 15_000))
        .unwrap();
    assert!(firm_out.iter().any(|r| r.rule_id == "bedtime_firm"));

    // At 03:00 (new logical day!), `bedtime_firm` MUST NOT fire because logical offset is 0 < 23:30!
    let new_day_0300 = day_end + 1_000;
    let fresh_out = s
        .evaluate_reminders_at(new_day_0300, 3, 0, Some(new_day_0300 - 15_000))
        .unwrap();
    assert!(fresh_out.iter().all(|r| r.rule_id != "bedtime_firm"));

    // Focus too long: start focus, advance 55 min -> triggers `focus_too_long` even during focus!
    let t_focus = new_day_0300 + 3_600_000;
    let _f = s.start_focus_at(None, "stopwatch", None, t_focus).unwrap();
    let long_out = s
        .evaluate_reminders_at(t_focus + 55 * 60_000, 4, 55, Some(t_focus + 54 * 60_000))
        .unwrap();
    assert!(long_out.iter().any(|r| r.rule_id == "focus_too_long"));
}

// ============================================================================
// Task C: 38-Agent Unified Registry & Multi-Strength Resolver
// ============================================================================

#[test]
fn agent_registry_integrity_multi_strength_resolution_and_raw_audit_retention() {
    let all = list_agent_registry_dtos();
    assert_eq!(all.len(), 45, "unified registry must have 45 curated 2026-12 entries");

    let mut slugs = HashSet::new();
    for a in &all {
        assert!(slugs.insert(a.slug.clone()), "duplicate slug {}", a.slug);
        assert!(
            a.short_label.chars().count() <= 9,
            "short_label '{}' exceeds 9 chars for {}",
            a.short_label,
            a.slug
        );
        assert_eq!(a.icon_key, a.slug);
    }

    // Verify 3-tier SkillMode split: 1 Universal + 28 SharedAgents + 10 Dedicated + 6 Orchestrators
    assert_eq!(unique_skill_target_agents().count(), 11);
    assert_eq!(shared_pool_member_agents().count(), 28);
    assert_eq!(orchestrator_agents().count(), 6);

    // Specific naming & orchestrator rules
    let codex = all.iter().find(|a| a.slug == "codex").unwrap();
    assert_eq!(codex.name, "Codex");
    assert_eq!(codex.short_label, "Codex");
    assert_eq!(codex.skill_mode, SkillMode::SharedAgents);
    let dsh = all.iter().find(|a| a.slug == "dsh").unwrap();
    assert_eq!(dsh.name, "DeepSeek Harness");
    assert_eq!(dsh.short_label, "DSH");
    assert_eq!(dsh.skill_mode, SkillMode::SharedAgents);
    let agy = all.iter().find(|a| a.slug == "antigravity").unwrap();
    assert_eq!(agy.name, "Antigravity");
    assert_eq!(agy.short_label, "AGY");
    assert_eq!(agy.skill_mode, SkillMode::SharedAgents);
    for ade in ["orca", "t3-code", "mira", "conductor", "paradev", "vibe-kanban"] {
        let entry = all.iter().find(|a| a.slug == ade).unwrap();
        assert!(!entry.supports_skill, "ADE {ade} must not expose fake skill write dir");
        assert_eq!(entry.skill_mode, SkillMode::Orchestrator);
    }

    // Multi-strength normalization cases
    let cases = [
        ("claude-code", "claude-code", true),
        ("Claude_Code", "claude-code", true),
        ("claude-3.7-sonnet", "claude-code", true),
        ("opus-4.5", "claude-code", true),
        ("codex-cli", "codex", true),
        ("GPT-5.2", "codex", true),
        ("o3-mini", "codex", true),
        ("agy", "antigravity", true),
        ("agy-1.5.24", "antigravity", true),
        ("cursor", "grok-build", true),
        ("windsurf", "devin", true),
        ("roo-code", "kilo-code", true),
        ("deepseek", "dsh", true),
        ("deepseek-r1", "dsh", true),
        ("DeepSeek Harness", "dsh", true),
        ("通义灵码", "qoder-cn", true),
        ("qoderwork", "qoder", true),
        ("marscode", "trae-cn", true),
        ("mcode", "minimax-code", true),
        ("kimi-k2", "kimi-code", true),
        ("glm-4.7", "zcode", true),
        ("qwen3-coder", "qwen-code", true),
        ("gemini-2.5-pro", "gemini-cli", true),
        ("doubao", "doubao", true),
        ("T3 Code", "t3-code", true),
        ("Orca", "orca", true),
        ("mirasim", "mira", true),
        ("superset", "paradev", true),
        ("Conductor", "conductor", true),
        ("Vibe Kanban", "vibe-kanban", true),
        ("hermes-agent", "hermes", true),
        ("mod:billing-sync", "mod:billing-sync", false),
        ("", "manual", false),
        ("   \u{200B}  ", "manual", false),
    ];
    for (raw, expected_slug, expected_known) in cases {
        let res = resolve_agent(raw);
        assert_eq!(res.slug, expected_slug, "resolve_agent('{raw}')");
        assert_eq!(res.known, expected_known, "known flag for '{raw}'");
    }

    // Injection & path traversal inputs sanitize safely without panicking or erroring
    let xss = resolve_agent("<script>alert(1)</script>");
    assert!(!xss.slug.contains('<') && !xss.slug.contains("script") && !xss.slug.contains("alert"));
    assert_eq!(xss.slug, "manual");
    let trav = resolve_agent("../../../evil");
    assert!(!trav.slug.contains("..") && !trav.slug.contains('/'));

    // Write path stores canonical slug while audit log preserves raw value!
    let mut s = Store::open_in_memory().unwrap();
    let raw_actor = actor("Claude-3.7-Sonnet");
    let it = s
        .create_item(
            CreateItemInput {
                title: "归一测试任务".into(),
                time_kind: Some(TimeKind::Untimed),
                ..Default::default()
            },
            &raw_actor,
        )
        .unwrap();
    assert_eq!(it.source.agent, "claude-code");
    let idea = s
        .create_idea(
            CreateIdeaInput {
                content: "归一测试灵感".into(),
                ..Default::default()
            },
            &actor("deepseek-r1"),
        )
        .unwrap();
    assert_eq!(idea.source_agent, "dsh");

    let audits = s.list_audit(10).unwrap();
    assert!(audits.iter().any(|e| e.entity_id == it.id && e.actor == "Claude-3.7-Sonnet"));
    assert!(audits.iter().any(|e| e.entity_id == idea.id && e.actor == "deepseek-r1"));
}

// ============================================================================
// Task E: Demo Data Hard Isolation & Clear Preview
// ============================================================================

#[test]
fn demo_data_hard_isolation_ignores_tags_and_preview_counts_exact() {
    let mut s = Store::open_in_memory().unwrap();
    let a = actor("codex");

    // Create real user item & real idea explicitly tagged `#demo`!
    let real_tagged = s
        .create_item(
            CreateItemInput {
                title: "我的真实项目演示".into(),
                time_kind: Some(TimeKind::Untimed),
                tags: Some(vec!["demo".into(), "launch".into()]),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    assert!(!real_tagged.is_demo);

    let real_idea = s
        .create_idea(
            CreateIdeaInput {
                content: "真实灵感也带 demo 标签".into(),
                tags: Some(vec!["demo".into()]),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    assert!(!real_idea.is_demo);

    // Seed demo data
    let seeded = s.seed_demo_data().unwrap();
    assert!(seeded.items_created > 0);

    // Strip the `#demo` tag off a seeded demo item — `is_demo` MUST remain true!
    let demo_item = s
        .list_items(false)
        .unwrap()
        .into_iter()
        .find(|i| i.is_demo && !i.is_daily)
        .unwrap();
    let stripped = s
        .update_item(
            &demo_item.id,
            UpdateItemInput {
                tags: Some(vec!["renamed-by-user".into()]),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    assert!(stripped.is_demo, "editing tags must never flip internal is_demo flag");
    assert!(!stripped.tags.iter().any(|t| t == "demo"));

    // Preview reports accurate separation
    let prev = s.preview_demo_data().unwrap();
    assert!(prev.demo_items > 0);
    assert_eq!(prev.demo_dailies, 4);
    assert_eq!(prev.demo_ideas, 3);
    assert_eq!(prev.demo_focus_sessions, 4);
    assert_eq!(prev.real_items, 1);
    assert_eq!(prev.real_ideas, 1);
    assert!(!prev.sample_demo_titles.is_empty());

    // Clear demo data: removes ALL demo items (even tag-stripped one!) & keeps 100% of real `#demo` rows!
    let rep = s.clear_demo_data_report().unwrap();
    assert_eq!(rep.removed_items, prev.demo_items);
    assert_eq!(rep.removed_dailies, 4);
    assert_eq!(rep.removed_ideas, 3);
    assert_eq!(rep.removed_focus_sessions, 4);
    assert_eq!(rep.preserved_real_items, 1);
    assert_eq!(rep.preserved_real_ideas, 1);

    assert!(s.get_item(&demo_item.id).is_err(), "tag-stripped demo item must be completely cleared");
    assert!(s.get_item(&real_tagged.id).is_ok(), "real item tagged #demo must be 100% preserved");
    assert!(s.get_idea(&real_idea.id).is_ok(), "real idea tagged #demo must be 100% preserved");

    // Second preview & clear are cleanly zero
    let prev2 = s.preview_demo_data().unwrap();
    assert_eq!(prev2.demo_items + prev2.demo_dailies + prev2.demo_ideas + prev2.demo_focus_sessions, 0);
    assert_eq!(prev2.real_items, 1);
    assert_eq!(prev2.real_ideas, 1);
}

// ============================================================================
// Task E (Round B): Snooze Crash Prevention, Anti-Refire Loop & Anti-Spam Pacing
// ============================================================================

#[test]
fn snooze_15m_never_fails_and_never_refires_before_due_loop() {
    let mut s = Store::open_in_memory().unwrap();
    let a = actor("manual");
    let mut g = s.get_reminder_settings().unwrap().global;
    g.quiet_hours_enabled = false;
    s.update_reminder_global(g).unwrap();

    // Even if an upgraded legacy DB still has `before_due.cooldown_min = 0`, snoozing 15m MUST NOT loop!
    s.update_reminder_rule(
        "before_due",
        ReminderRulePatch {
            cooldown_min: Some(0),
            ..Default::default()
        },
    )
    .unwrap();
    // Silence unrelated briefing rules so we strictly inspect before_due & due_or_overdue
    s.update_reminder_rule(
        "morning_briefing",
        ReminderRulePatch {
            enabled: Some(false),
            ..Default::default()
        },
    )
    .unwrap();

    let now = time_util::now_ms();
    // Adversarial case: Todo whose `start_at` is in the future relative to snooze target,
    // AND already overdue/due-soon — previously `PetApp` passed start_at == due_at and crashed!
    let item = s
        .create_item(
            CreateItemInput {
                title: "Webhook 幂等队列与超时复核".into(),
                time_kind: Some(TimeKind::Todo),
                start_at: Some(now - 2 * 3_600_000),
                due_at: Some(now + 10 * 60_000),
                remind_before_min: Some(15),
                ..Default::default()
            },
            &a,
        )
        .unwrap();

    // Initial `before_due` fires once
    let first = s
        .evaluate_reminders_at(now, 14, 0, Some(now - 15_000))
        .unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].rule_id, "before_due");

    // User clicks "推迟 15 分钟" -> MUST succeed with start_at < due_at and status == Pending
    let target_15m = now + 15 * 60_000;
    let snoozed = s.defer_item(&item.id, None, Some(target_15m), &a).unwrap();
    assert_eq!(snoozed.status, ItemStatus::Pending);
    assert!(
        snoozed.start_at.unwrap() < snoozed.due_at.unwrap(),
        "defer_item must always maintain start_at < due_at"
    );

    // Every tick during the 15-minute snooze window MUST stay completely silent (ZERO before_due re-fire!)
    for offset_sec in [15i64, 60, 120, 300, 600, 880] {
        let t = now + offset_sec * 1_000;
        let out = s.evaluate_reminders_at(t, 14, 5, Some(t - 15_000)).unwrap();
        assert!(
            out.is_empty(),
            "snooze +15m must NOT re-fire at +{offset_sec}s, got {:?}",
            out.iter().map(|r| &r.rule_id).collect::<Vec<_>>()
        );
    }

    // Once the 15m snooze deadline actually arrives, `due_or_overdue` fires strictly ONCE
    let at_due = target_15m + 5_000;
    let fired_due = s
        .evaluate_reminders_at(at_due, 14, 15, Some(at_due - 15_000))
        .unwrap();
    assert_eq!(fired_due.len(), 1);
    assert_eq!(fired_due[0].rule_id, "due_or_overdue");

    // Very next tick 15s later MUST emit 0 duplicates
    let after_due = s
        .evaluate_reminders_at(at_due + 15_000, 14, 15, Some(at_due))
        .unwrap();
    assert!(after_due.is_empty());

    // Now snooze by +1 hour from `at_due` (testing future-start clamping + lead window wake-up)
    let target_1h = at_due + 60 * 60_000;
    let snoozed_1h = s.defer_item(&item.id, None, Some(target_1h), &a).unwrap();
    assert!(snoozed_1h.start_at.unwrap() < snoozed_1h.due_at.unwrap());
    // Quiet at +10m
    assert!(s
        .evaluate_reminders_at(at_due + 10 * 60_000, 14, 25, Some(at_due + 10 * 60_000 - 15_000))
        .unwrap()
        .is_empty());
    // Gently wakes via `before_due` at T-10m (50m after snooze)
    let wake_before = s
        .evaluate_reminders_at(target_1h - 10 * 60_000, 15, 5, Some(target_1h - 10 * 60_000 - 15_000))
        .unwrap();
    assert_eq!(wake_before.len(), 1);
    assert_eq!(wake_before[0].rule_id, "before_due");
}

#[test]
fn defer_item_on_untimed_and_daily_never_fails_and_mutes_reminders() {
    let mut s = Store::open_in_memory().unwrap();
    let a = actor("manual");
    let mut g = s.get_reminder_settings().unwrap().global;
    g.quiet_hours_enabled = false;
    s.update_reminder_global(g).unwrap();
    for rid in ["morning_briefing", "bedtime_gentle", "bedtime_firm"] {
        s.update_reminder_rule(
            rid,
            ReminderRulePatch {
                enabled: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
    }

    let now = time_util::now_ms();
    let long_task = s
        .create_item(
            CreateItemInput {
                title: "重构离线缓存引擎".into(),
                time_kind: Some(TimeKind::Untimed),
                effort: Some(TaskEffort::Long),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    let daily_task = s
        .create_item(
            CreateItemInput {
                title: "每日听力精听".into(),
                is_daily: Some(true),
                ..Default::default()
            },
            &a,
        )
        .unwrap();

    // Snoozing Untimed & Daily items via `defer_item` MUST succeed (no deadline validation crash!)
    let until = now + 60 * 60_000;
    assert!(s.defer_item(&long_task.id, None, Some(until), &a).is_ok());
    assert!(s.defer_item(&daily_task.id, None, Some(until), &a).is_ok());
    assert!(s.is_item_snoozed(&long_task.id, now + 60_000).unwrap());
    assert!(s.is_item_snoozed(&daily_task.id, now + 60_000).unwrap());

    // Even at 21:30 evening (when daily_evening_wrap would trigger), snoozed daily stays quiet!
    let evening = now + 5 * 60_000;
    let out = s
        .evaluate_reminders_at(evening, 21, 30, Some(evening - 15_000))
        .unwrap();
    assert!(
        out.iter().all(|r| r.rule_id != "daily_evening_wrap" && r.rule_id != "long_task_stale"),
        "snoozed untimed/daily reminders must remain muted during snooze window"
    );
}

#[test]
fn multi_rule_burst_paces_strictly_one_per_tick_and_respects_90s_gap() {
    let mut s = Store::open_in_memory().unwrap();
    let a = actor("codex");
    let mut g = s.get_reminder_settings().unwrap().global;
    g.quiet_hours_enabled = false;
    s.update_reminder_global(g).unwrap();

    let now = time_util::now_ms();
    // Set up simultaneous triggers: due_or_overdue (P1) + morning_briefing (P2) + untimed_backlog (P3)
    s.create_item(
        CreateItemInput {
            title: "已逾期关键发布".into(),
            time_kind: Some(TimeKind::Todo),
            start_at: Some(now - 3 * 3_600_000),
            due_at: Some(now - 30 * 60_000),
            ..Default::default()
        },
        &a,
    )
    .unwrap();
    for i in 0..6 {
        s.create_item(
            CreateItemInput {
                title: format!("积压小任务 {i}"),
                time_kind: Some(TimeKind::Untimed),
                effort: Some(TaskEffort::Short),
                ..Default::default()
            },
            &a,
        )
        .unwrap();
    }

    // Normal tick at 12:00: multiple rules qualify, MUST emit strictly 1 (highest priority P1)
    let tick1 = s
        .evaluate_reminders_at(now, 12, 0, Some(now - 15_000))
        .unwrap();
    assert_eq!(tick1.len(), 1, "normal tick must emit at most 1 reminder");
    assert_eq!(tick1[0].rule_id, "due_or_overdue");

    // Ticks at +15s and +60s MUST emit 0 due to 90s inter-alert pacing
    assert!(s
        .evaluate_reminders_at(now + 15_000, 12, 0, Some(now))
        .unwrap()
        .is_empty());
    assert!(s
        .evaluate_reminders_at(now + 60_000, 12, 1, Some(now + 45_000))
        .unwrap()
        .is_empty());

    // Tick at +120s emits strictly 1 (`morning_briefing`), NOT both briefing & backlog!
    let tick4 = s
        .evaluate_reminders_at(now + 120_000, 12, 2, Some(now + 105_000))
        .unwrap();
    assert_eq!(tick4.len(), 1);
    assert_eq!(tick4[0].rule_id, "morning_briefing");
}

// ============================================================================
// VetroPack v2 Decoupling, 3-Layer Phrase Overlay & Progressive Skill Tests
// ============================================================================

#[test]
fn vetropack_v2_minimal_one_image_and_v1_legacy_compat() {
    let tmp = temp_db_dir("pack-v2-min");
    let src_min = tmp.join("minimal-cat");
    std::fs::create_dir_all(&src_min).unwrap();
    std::fs::write(src_min.join("chibi_idle.png"), b"\x89PNG\r\n\x1a\nfake").unwrap();
    std::fs::write(
        src_min.join("pack.json"),
        serde_json::json!({
            "schema_version": 2,
            "id": "minimal-cat",
            "name": "极简猫",
            "states": {
                "idle": { "label": "待机", "image": "chibi_idle.png" }
            }
        })
        .to_string(),
    )
    .unwrap();

    let rep = validate_pack_path(&src_min, true);
    assert!(rep.ok, "1-image minimal pack must pass strict validation: {:?}", rep);
    assert!(rep.errors.is_empty());
    assert!(rep.warnings.is_empty());

    let packs_root = tmp.join("packs");
    let installed = install_pack_from_path(&src_min, &packs_root).unwrap();
    assert_eq!(installed.id, "minimal-cat");
    assert_eq!(installed.resolve_state_key("focus"), "idle");
    assert_eq!(installed.resolve_state_key("nonexistent"), "idle");

    // Legacy v1 flat pack.json auto-normalizes into states
    let src_v1 = tmp.join("legacy-fox");
    std::fs::create_dir_all(&src_v1).unwrap();
    std::fs::write(src_v1.join("chibi.png"), b"\x89PNG\r\n\x1a\n1").unwrap();
    std::fs::write(src_v1.join("chibi_pout.png"), b"\x89PNG\r\n\x1a\n2").unwrap();
    std::fs::write(
        src_v1.join("pack.json"),
        serde_json::json!({
            "id": "legacy-fox",
            "name": "旧版小狐狸",
            "chibi": "chibi.png",
            "chibi_pout": "chibi_pout.png"
        })
        .to_string(),
    )
    .unwrap();
    let rep_v1 = validate_pack_path(&src_v1, true);
    assert!(rep_v1.ok, "v1 flat pack must still validate cleanly: {:?}", rep_v1);
    let v1_inst = install_pack_from_path(&src_v1, &packs_root).unwrap();
    assert_eq!(v1_inst.resolve_state_key("pout"), "pout");
    assert_eq!(v1_inst.resolve_state_key("sleep"), "idle");

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn vetropack_v2_custom_states_event_moods_three_layer_overlay_and_upgrade_preservation() {
    let dir = temp_db_dir("pack-v2-overlay");
    let mut s = Store::open_dir(&dir).unwrap();
    let pack_src = dir.join("src-orange-cat");
    std::fs::create_dir_all(&pack_src).unwrap();
    for f in ["idle.png", "remind.png", "coffee.png", "celebrate.png"] {
        std::fs::write(pack_src.join(f), b"\x89PNG\r\n\x1a\nimg").unwrap();
    }
    std::fs::write(
        pack_src.join("pack.json"),
        serde_json::json!({
            "schema_version": 2,
            "id": "orange-cat",
            "name": "橘总",
            "subtitle": "毒舌橘猫架构师",
            "accent": "#F59E0B",
            "states": {
                "idle": { "label": "待机", "image": "idle.png" },
                "remind": { "label": "提醒", "image": "remind.png", "fallback": "idle" },
                "coffee": { "label": "端咖啡", "image": "coffee.png", "fallback": "idle" },
                "celebrate": { "label": "撒花庆祝", "image": "celebrate.png", "fallback": "remind" }
            },
            "event_moods": {
                "all_clear_celebrate": "celebrate",
                "due_or_overdue": "coffee"
            },
            "phrases_file": "phrases.json"
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        pack_src.join("phrases.json"),
        serde_json::json!({
            "schema_version": 2,
            "categories": {
                "before_due": [
                    { "id": "1", "text": "喵，「{title}」还剩 {minutes} 分钟，别磨蹭。", "mood": "remind" }
                ],
                "idle_chatter": [
                    { "id": "1", "text": "去倒杯美式再写代码吧。", "mood": "coffee" },
                    "趴在键盘边替你盯进度呢。"
                ]
            }
        })
        .to_string(),
    )
    .unwrap();

    let v_rep = validate_pack_path(&pack_src, true);
    assert!(v_rep.ok, "valid custom-state v2 pack failed: {:?}", v_rep);
    assert_eq!(v_rep.summary.custom_state_keys, vec!["celebrate", "coffee"]);

    install_pack_from_path(&pack_src, &s.packs_dir()).unwrap();

    // Dynamic persona discovery includes orange-cat alongside default-prism
    let all_cat = s.list_pet_phrases(None, Some("before_due")).unwrap();
    assert!(all_cat.personas.contains(&"default-prism".to_string()));
    assert!(all_cat.personas.contains(&"orange-cat".to_string()));

    // Layer 1 (pack phrases.json) overrides before_due & idle_chatter with custom mood
    let bd = s
        .list_pet_phrases(Some("orange-cat"), Some("before_due"))
        .unwrap();
    assert_eq!(bd.phrases.len(), 1);
    assert_eq!(bd.phrases[0].source, "pack");
    assert!(bd.phrases[0].text.contains("喵，"));

    let ic = s
        .list_pet_phrases(Some("orange-cat"), Some("idle_chatter"))
        .unwrap();
    assert_eq!(ic.phrases.len(), 2);
    assert_eq!(ic.phrases[0].mood, "coffee");
    assert_eq!(ic.phrases[1].mood, "idle");

    // Unspecified category (all_clear_celebrate) inherits Layer 0 text + pack event_moods (`celebrate`)!
    let acc = s
        .list_pet_phrases(Some("orange-cat"), Some("all_clear_celebrate"))
        .unwrap();
    assert!(!acc.phrases.is_empty());
    assert_eq!(acc.phrases[0].source, "system");
    assert_eq!(acc.phrases[0].mood, "celebrate");

    // Test reminder picks up custom pack mood (`celebrate` & `coffee`)
    let test_acc = s
        .build_test_reminder("all_clear_celebrate", Some("orange-cat"))
        .unwrap();
    assert_eq!(test_acc.mood, "celebrate");
    let test_ov = s
        .build_test_reminder("due_or_overdue", Some("orange-cat"))
        .unwrap();
    assert_eq!(test_ov.mood, "coffee");

    // Layer 2 (user SQLite edit with custom mood) overrides Layer 1 and SURVIVES pack upgrade!
    let edited = s
        .update_pet_phrase_with_mood(
            "orange-cat:before_due:1",
            "主人手改：「{title}」还有 {minutes} 分钟！",
            Some("celebrate"),
        )
        .unwrap();
    assert_eq!(edited.source, "user");
    assert_eq!(edited.mood, "celebrate");
    assert!(edited.is_modified);

    // Upgrade pack v2.1 phrases.json on disk -> user's edit MUST remain intact!
    std::fs::write(
        s.packs_dir().join("orange-cat").join("phrases.json"),
        serde_json::json!({
            "schema_version": 2,
            "categories": {
                "before_due": [
                    { "id": "1", "text": "v2.1 官改：「{title}」剩 {minutes} 分。", "mood": "remind" }
                ]
            }
        })
        .to_string(),
    )
    .unwrap();
    let after_upgrade = s
        .list_pet_phrases(Some("orange-cat"), Some("before_due"))
        .unwrap();
    assert_eq!(after_upgrade.phrases[0].text, "主人手改：「{title}」还有 {minutes} 分钟！");
    assert_eq!(after_upgrade.phrases[0].mood, "celebrate");

    // Reset reverts to upgraded Layer 1 pack phrases.json (NOT default-prism!)
    s.reset_pet_phrases(Some("orange-cat"), Some("before_due"), None)
        .unwrap();
    let after_reset = s
        .list_pet_phrases(Some("orange-cat"), Some("before_due"))
        .unwrap();
    assert_eq!(after_reset.phrases[0].text, "v2.1 官改：「{title}」剩 {minutes} 分。");
    assert_eq!(after_reset.phrases[0].mood, "remind");
    assert_eq!(after_reset.phrases[0].source, "pack");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn vetropack_v2_adversarial_validator_rejects_cycles_zip_slip_missing_files_and_bad_vars() {
    let tmp = temp_db_dir("pack-v2-adv");

    // 1. Cycle in state fallback (`a -> b -> a`) + missing asset + bad phrase template var
    let bad_dir = tmp.join("bad-pack");
    std::fs::create_dir_all(&bad_dir).unwrap();
    std::fs::write(bad_dir.join("idle.png"), b"png").unwrap();
    std::fs::write(
        bad_dir.join("pack.json"),
        serde_json::json!({
            "schema_version": 2,
            "id": "bad-pack",
            "name": "坏包",
            "states": {
                "idle": { "image": "idle.png" },
                "a": { "fallback": "b" },
                "b": { "fallback": "a" },
                "ghost": { "image": "does_not_exist.png" }
            },
            "phrases_file": "phrases.json"
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        bad_dir.join("phrases.json"),
        serde_json::json!({
            "schema_version": 2,
            "categories": {
                "before_due": ["漏掉了必填标题 {minutes}"],
                "idle_chatter": ["非法变量 {nope}"]
            }
        })
        .to_string(),
    )
    .unwrap();
    let rep = validate_pack_path(&bad_dir, false);
    assert!(!rep.ok);
    let codes: HashSet<&str> = rep.errors.iter().map(|e| e.code.as_str()).collect();
    assert!(codes.contains("FALLBACK_CYCLE"), "expected FALLBACK_CYCLE in {codes:?}");
    assert!(codes.contains("MISSING_ASSET_FILE"), "expected MISSING_ASSET_FILE in {codes:?}");
    assert!(codes.contains("INVALID_PHRASE_TEMPLATE"), "expected INVALID_PHRASE_TEMPLATE in {codes:?}");

    // Runtime resolve_state_key MUST terminate cleanly at "idle" even on cyclic pack!
    let mut m: PetPackManifest =
        serde_json::from_str(&std::fs::read_to_string(bad_dir.join("pack.json")).unwrap()).unwrap();
    m.normalize();
    assert_eq!(m.resolve_state_key("a"), "idle");

    // 2. Malicious Zip-Slip archive MUST be blocked by validator AND installer
    let evil_zip = tmp.join("evil.zip");
    {
        let f = std::fs::File::create(&evil_zip).unwrap();
        let mut zw = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("../escape.txt", opts).unwrap();
        std::io::Write::write_all(&mut zw, b"pwn").unwrap();
        zw.finish().unwrap();
    }
    let zip_rep = validate_pack_path(&evil_zip, false);
    assert!(!zip_rep.ok);
    assert!(zip_rep.errors.iter().any(|e| e.code == "ZIP_PATH_TRAVERSAL"));
    assert!(install_pack_from_path(&evil_zip, &tmp.join("packs")).is_err());

    // 3. Reserved pack ID `default-prism` rejected
    assert!(validate_pack_id("default-prism").is_err());
    assert!(validate_pack_id("../evil").is_err());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn progressive_multi_file_skill_sync_writes_references_detects_drift_and_cleans_up() {
    let tmp = temp_db_dir("skill-multi");
    let skill_md = tmp.join(".agents").join("skills").join("vetrobox").join("SKILL.md");

    crate::skill_sync::write_skill_directory(&skill_md, &[]).unwrap();
    assert!(skill_md.is_file());
    assert!(skill_md.parent().unwrap().join("references/cli-reference.md").is_file());
    assert!(skill_md.parent().unwrap().join("references/pack-authoring.md").is_file());
    assert!(skill_md.parent().unwrap().join("references/pack-schema.json").is_file());
    assert!(crate::skill_sync::is_skill_dir_up_to_date(&skill_md, &[]));

    // Deleting or tampering with a companion reference file MUST mark directory out-of-date
    let pack_doc = skill_md.parent().unwrap().join("references/pack-authoring.md");
    std::fs::remove_file(&pack_doc).unwrap();
    assert!(!crate::skill_sync::is_skill_dir_up_to_date(&skill_md, &[]));

    // Re-sync restores missing reference cleanly
    crate::skill_sync::write_skill_directory(&skill_md, &[]).unwrap();
    assert!(pack_doc.is_file());
    assert!(crate::skill_sync::is_skill_dir_up_to_date(&skill_md, &[]));

    // Uninstall removes SKILL.md, all managed references, and empty directories
    crate::skill_sync::remove_skill_directory(&skill_md).unwrap();
    assert!(!skill_md.exists());
    assert!(!skill_md.parent().unwrap().exists());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn sqlite_v4_to_v5_lossless_migration_adds_mood_column_preserving_overrides() {
    let tmp = temp_db_dir("mig-v5");
    std::fs::create_dir_all(&tmp).unwrap();
    let db_path = tmp.join("vetrobox.db");
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO meta(key, value) VALUES('schema_version', '4');
             CREATE TABLE pet_phrase_overrides (
                 id TEXT PRIMARY KEY,
                 persona_id TEXT NOT NULL,
                 category_id TEXT NOT NULL,
                 text TEXT NOT NULL,
                 is_custom INTEGER NOT NULL DEFAULT 0,
                 deleted INTEGER NOT NULL DEFAULT 0,
                 updated_at INTEGER NOT NULL
             );
             INSERT INTO pet_phrase_overrides(id, persona_id, category_id, text, is_custom, deleted, updated_at)
             VALUES('default-prism:idle_chatter:custom-old', 'default-prism', 'idle_chatter', '保留旧自定义台词', 1, 0, 1000);",
        )
        .unwrap();
    }

    let s = Store::open_dir(&tmp).unwrap();
    let list = s
        .list_pet_phrases(Some("default-prism"), Some("idle_chatter"))
        .unwrap();
    assert!(list
        .phrases
        .iter()
        .any(|p| p.id == "default-prism:idle_chatter:custom-old" && p.text == "保留旧自定义台词"));

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn app_settings_partial_json_preserves_active_pack_id_without_prism_reset() {
    let tmp = temp_db_dir("settings-partial-json");
    {
        let s = Store::open_dir(&tmp).unwrap();
        drop(s);
    }
    let db_path = tmp.join("vetrobox.db");
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        // Simulate an older/partial JSON payload missing multiple fields; active_pack_id MUST survive!
        conn.execute(
            "INSERT OR REPLACE INTO meta(key, value) VALUES('settings', ?1)",
            rusqlite::params![r#"{"active_pack_id":"xiaobailong","theme":"daylight"}"#],
        )
        .unwrap();
    }
    let s = Store::open_dir(&tmp).unwrap();
    let cfg = s.get_settings().unwrap();
    assert_eq!(cfg.active_pack_id, "xiaobailong");
    assert_eq!(cfg.theme, "daylight");
    assert_eq!(cfg.rollover_hour, 3);
    assert_eq!(cfg.glass_blur, 9.0);
    assert_eq!(cfg.close_action, "ask");
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn daily_evening_wrap_complete_item_settles_today_occurrence_idempotently() {
    let tmp = temp_db_dir("daily-wrap-complete");
    let mut s = Store::open_dir(&tmp).unwrap();
    let actor = ActorContext::default();

    let daily = s
        .create_item(
            CreateItemInput {
                title: "背20个单词".to_string(),
                time_kind: Some(TimeKind::Untimed),
                is_daily: Some(true),
                recurrence: Some(RecurrenceRule {
                    weekday_mask: 127,
                    start_hhmm: Some("20:00".to_string()),
                    duration_min: Some(25),
                }),
                ..Default::default()
            },
            &actor,
        )
        .unwrap();

    // Clicking "已完成" on a daily_evening_wrap pet bubble calls `complete_item(daily.id)`
    let after1 = s
        .complete_item(&daily.id, Some("通过桌宠气泡完成".to_string()), &actor)
        .unwrap();
    assert_eq!(
        after1.status,
        ItemStatus::Pending,
        "daily template status must remain Pending, not Completed"
    );

    let today = crate::time_util::logical_date_for_ms(crate::time_util::now_ms(), 3, 0);
    let views1 = s.list_daily_views(&today).unwrap();
    let dv1 = views1.iter().find(|v| v.item.id == daily.id).unwrap();
    assert_eq!(dv1.occurrence.status, ItemStatus::Completed);
    assert_eq!(dv1.current_streak, 1);

    // Repeating complete_item on the same daily item is idempotent
    let after2 = s.complete_item(&daily.id, None, &actor).unwrap();
    assert_eq!(after2.status, ItemStatus::Pending);
    let views2 = s.list_daily_views(&today).unwrap();
    let dv2 = views2.iter().find(|v| v.item.id == daily.id).unwrap();
    assert_eq!(dv2.occurrence.status, ItemStatus::Completed);
    assert_eq!(dv2.current_streak, 1);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn pet_sync_state_tracks_overdue_parallel_paused_focus_and_active_pack_chain() {
    let tmp = temp_db_dir("pet-sync-chain");
    let mut s = Store::open_dir(&tmp).unwrap();
    let actor = ActorContext::default();
    let now = crate::time_util::now_ms();

    let mut cfg = s.get_settings().unwrap();
    cfg.active_pack_id = "dafeiyu".to_string();
    s.update_settings(cfg).unwrap();

    let st0 = s.get_pet_sync_state().unwrap();
    assert_eq!(st0.settings.active_pack_id, "dafeiyu");
    assert!(!st0.has_overdue);
    assert!(!st0.has_active_focus);

    // Create an already-overdue todo
    let ov = s
        .create_item(
            CreateItemInput {
                title: "紧急回归验收".to_string(),
                time_kind: Some(TimeKind::Todo),
                start_at: Some(now - 7_200_000),
                due_at: Some(now - 60_000),
                ..Default::default()
            },
            &actor,
        )
        .unwrap();
    let st1 = s.get_pet_sync_state().unwrap();
    assert!(st1.has_overdue);
    assert!(!st1.has_active_focus);

    // Start focus -> pause -> start 2nd parallel focus -> stop 2nd -> resume 1st -> complete overdue
    let f1 = s.start_focus(Some(&ov.id), "stopwatch", None).unwrap();
    assert!(s.get_pet_sync_state().unwrap().has_active_focus);

    s.pause_focus(&f1.id).unwrap();
    assert!(!s.get_pet_sync_state().unwrap().has_active_focus);

    let other = s
        .create_item(
            CreateItemInput {
                title: "并行子任务".to_string(),
                time_kind: Some(TimeKind::Untimed),
                ..Default::default()
            },
            &actor,
        )
        .unwrap();
    let f2 = s.start_focus(Some(&other.id), "stopwatch", None).unwrap();
    assert!(s.get_pet_sync_state().unwrap().has_active_focus);

    s.stop_focus_by_id(Some(&f2.id), true, None, None).unwrap();
    assert!(!s.get_pet_sync_state().unwrap().has_active_focus);

    s.resume_focus(&f1.id).unwrap();
    assert!(s.get_pet_sync_state().unwrap().has_active_focus);

    // Completing overdue item auto-settles its running focus session too
    s.complete_item(&ov.id, None, &actor).unwrap();
    let st_end = s.get_pet_sync_state().unwrap();
    assert!(!st_end.has_overdue);
    assert!(!st_end.has_active_focus);
    assert_eq!(st_end.settings.active_pack_id, "dafeiyu");

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn pack_install_with_expected_id_root_precedence_and_atomic_rollback() {
    let tmp = temp_db_dir("pack-install-atomic");
    let packs_root = tmp.join("packs");
    std::fs::create_dir_all(&packs_root).unwrap();

    let make_zip = |path: &std::path::Path, entries: &[(&str, &[u8])]| {
        let f = std::fs::File::create(path).unwrap();
        let mut zw = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default();
        for (name, data) in entries {
            zw.start_file(*name, opts).unwrap();
            std::io::Write::write_all(&mut zw, data).unwrap();
        }
        zw.finish().unwrap();
    };

    // 1. Install valid v2 pack with BOTH root pack.json and decoy nested folder pack.json -> root wins
    let good_zip = tmp.join("hero-v2.zip");
    make_zip(
        &good_zip,
        &[
            (
                "pack.json",
                br#"{"schema_version":2,"id":"hero","name":"Hero V2","states":{"idle":{"image":"idle.png"}}}"#,
            ),
            ("idle.png", b"real-idle-v2"),
            ("decoy/pack.json", br#"{"schema_version":2,"id":"decoy","name":"Decoy"}"#),
        ],
    );
    let inst = install_pack_from_path_with_expected_id(&good_zip, &packs_root, Some("hero")).unwrap();
    assert_eq!(inst.id, "hero");
    assert_eq!(inst.name, "Hero V2");
    assert_eq!(std::fs::read(packs_root.join("hero").join("idle.png")).unwrap(), b"real-idle-v2");

    // 2. Mismatched expected_pack_id rejected BEFORE touching installed pack
    assert!(install_pack_from_path_with_expected_id(&good_zip, &packs_root, Some("villain")).is_err());
    assert!(!packs_root.join("villain").exists());

    // 3. Broken upgrade zip (missing idle media + cycle fallback) MUST reject & preserve existing `hero` intact!
    let broken_upgrade = tmp.join("hero-broken.zip");
    make_zip(
        &broken_upgrade,
        &[(
            "hero/pack.json",
            br#"{"schema_version":2,"id":"hero","name":"Broken","states":{"a":{"fallback":"b"},"b":{"fallback":"a"}}}"#,
        )],
    );
    assert!(install_pack_from_path_with_expected_id(&broken_upgrade, &packs_root, Some("hero")).is_err());
    assert_eq!(std::fs::read(packs_root.join("hero").join("idle.png")).unwrap(), b"real-idle-v2");
    // No leftover .stage- or .bak- directories
    let leftovers: Vec<String> = std::fs::read_dir(&packs_root)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.starts_with('.'))
        .collect();
    assert!(leftovers.is_empty(), "leftover staging/backup dirs: {leftovers:?}");

    let _ = std::fs::remove_dir_all(&tmp);
}
