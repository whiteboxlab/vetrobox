pub mod ics;
pub mod ipc;
pub mod models;
pub mod schema;
pub mod store;
pub mod time_util;

pub use models::*;
pub use store::{default_data_dir, new_id, ActorContext, Store};

#[cfg(test)]
mod adversarial_tests {
    use super::*;
    use crate::time_util::{logical_date_for_ms_offset, validate_hhmm};
    use chrono::{TimeZone, Utc};
    use std::sync::{Arc, Barrier};
    use std::thread;

    fn agent(name: &str) -> ActorContext {
        ActorContext {
            actor: name.to_string(),
            session_id: Some(format!("sess-{name}")),
        }
    }

    #[test]
    fn rollover_boundary_025959_vs_030000_exact() {
        // UTC+8 (28800s): 2026-12-06 02:59:59 is 2026-12-05 18:59:59 UTC
        let before = Utc.with_ymd_and_hms(2026, 12, 5, 18, 59, 59).unwrap().timestamp_millis();
        let exact = Utc.with_ymd_and_hms(2026, 12, 5, 19, 0, 0).unwrap().timestamp_millis();
        assert_eq!(logical_date_for_ms_offset(before, 28_800, 3, 0), "2026-12-05");
        assert_eq!(logical_date_for_ms_offset(exact, 28_800, 3, 0), "2026-12-06");
        // Custom 04:30 rollover
        let b2 = Utc.with_ymd_and_hms(2026, 12, 5, 20, 29, 59).unwrap().timestamp_millis();
        let e2 = Utc.with_ymd_and_hms(2026, 12, 5, 20, 30, 0).unwrap().timestamp_millis();
        assert_eq!(logical_date_for_ms_offset(b2, 28_800, 4, 30), "2026-12-05");
        assert_eq!(logical_date_for_ms_offset(e2, 28_800, 4, 30), "2026-12-06");
        // Year-end rollover: 2027-01-01 01:15 local -> 2026-12-31
        let nye = Utc.with_ymd_and_hms(2026, 12, 31, 17, 15, 0).unwrap().timestamp_millis();
        assert_eq!(logical_date_for_ms_offset(nye, 28_800, 3, 0), "2026-12-31");
    }

    #[test]
    fn rejects_malformed_inputs_and_inverted_intervals() {
        let mut s = Store::open_in_memory().unwrap();
        let a = agent("claude");
        // Empty / whitespace title
        assert!(s.create_item(CreateItemInput { title: "   ".into(), ..Default::default() }, &a).is_err());
        // Over-length title (>240 chars)
        assert!(s.create_item(CreateItemInput { title: "x".repeat(241), ..Default::default() }, &a).is_err());
        // Fixed with end <= start
        assert!(s.create_item(CreateItemInput {
            title: "bad".into(),
            time_kind: Some(TimeKind::Fixed),
            start_at: Some(2000),
            end_at: Some(2000),
            ..Default::default()
        }, &a).is_err());
        assert!(s.create_item(CreateItemInput {
            title: "bad2".into(),
            time_kind: Some(TimeKind::Fixed),
            start_at: Some(5000),
            end_at: Some(4000),
            ..Default::default()
        }, &a).is_err());
        // OpenDay missing start_at
        assert!(s.create_item(CreateItemInput {
            title: "open missing start".into(),
            time_kind: Some(TimeKind::OpenDay),
            ..Default::default()
        }, &a).is_err());
        // Invalid recurrence weekday_mask = 0 or >127 or bad HH:MM
        assert!(s.create_item(CreateItemInput {
            title: "bad daily".into(),
            is_daily: Some(true),
            recurrence: Some(RecurrenceRule { weekday_mask: 0, start_hhmm: None, duration_min: None }),
            ..Default::default()
        }, &a).is_err());
        assert!(s.create_item(CreateItemInput {
            title: "bad hhmm".into(),
            is_daily: Some(true),
            recurrence: Some(RecurrenceRule { weekday_mask: 127, start_hhmm: Some("25:00".into()), duration_min: None }),
            ..Default::default()
        }, &a).is_err());
        assert!(!validate_hhmm("9:00"));
        assert!(!validate_hhmm("24:00"));
        assert!(validate_hhmm("03:00"));
        // Invalid rollover_hour > 12
        let mut bad_set = s.get_settings().unwrap();
        bad_set.rollover_hour = 19;
        assert!(s.update_settings(bad_set).is_err());
    }

    #[test]
    fn non_destructive_daily_rollover_is_idempotent_and_tracks_streaks() {
        let mut s = Store::open_in_memory().unwrap();
        let a = agent("manual");
        let it = s.create_item(CreateItemInput {
            title: "英语听力 30 分钟".into(),
            is_daily: Some(true),
            recurrence: Some(RecurrenceRule {
                weekday_mask: 127,
                start_hhmm: Some("08:00".into()),
                duration_min: Some(30),
            }),
            ..Default::default()
        }, &a).unwrap();

        // Day 1 & Day 2 completed, Day 3 skipped (does not break streak), Day 4 left pending -> rolls over to unsettled!
        s.settle_daily_occurrence(&it.id, "2026-12-01", ItemStatus::Completed, None, None, &a).unwrap();
        s.settle_daily_occurrence(&it.id, "2026-12-02", ItemStatus::Completed, None, None, &a).unwrap();
        s.settle_daily_occurrence(&it.id, "2026-12-03", ItemStatus::Skipped, None, Some("出差".into()), &a).unwrap();
        s.settle_daily_occurrence(&it.id, "2026-12-04", ItemStatus::Pending, None, None, &a).unwrap();

        let r1 = s.run_rollover_for_date(1_796_500_000_000, "2026-12-05").unwrap();
        assert_eq!(r1.newly_unsettled_count, 1);
        assert_eq!(r1.unsettled_occurrences.len(), 1);
        assert_eq!(r1.unsettled_occurrences[0].occurrence.logical_date, "2026-12-04");
        assert_eq!(r1.unsettled_occurrences[0].occurrence.status, ItemStatus::Unsettled);

        // Running rollover a second time on same day MUST be strictly idempotent
        let r2 = s.run_rollover_for_date(1_796_500_005_000, "2026-12-05").unwrap();
        assert_eq!(r2.newly_unsettled_count, 0);
        assert_eq!(r2.spawned_count, 0);

        // Retro check-in Day 4 -> streak climbs cleanly to 3 across skipped Day 3
        s.settle_daily_occurrence(&it.id, "2026-12-04", ItemStatus::Completed, Some("昨晚补听完了".into()), None, &a).unwrap();
        let (cur, _best) = s.compute_streaks(&it.id, "2026-12-05").unwrap();
        assert_eq!(cur, 3);
        assert!(s.list_unsettled_occurrences().unwrap().is_empty());
    }

    #[test]
    fn overdue_deadline_preserved_and_procrastination_sign_exact() {
        let mut s = Store::open_in_memory().unwrap();
        let a = agent("gemini");
        let now = time_util::now_ms();
        let due_past = now - 3_600_000; // 60 min ago
        let it = s.create_item(CreateItemInput {
            title: "办理护照预约".into(),
            time_kind: Some(TimeKind::Inbox),
            due_at: Some(due_past),
            priority: Some(Priority::High),
            reminder_tier: Some(ReminderTier::PortraitCard),
            playbook: Some(ActionPlaybook {
                summary_md: "带身份证原件到出入境大厅".into(),
                steps: vec![ChecklistStep { id: "s1".into(), text: "小程序预约".into(), done: false }],
                links: vec![AnchorLink { label: "政务服务".into(), url: "https://example.org".into() }],
                local_paths: vec![],
                copy_snippets: vec![],
                cost_note: Some("¥120 护照工本费".into()),
                materials: vec!["身份证".into()],
            }),
            ..Default::default()
        }, &a).unwrap();
        assert!(it.has_detail);

        let roll = s.run_rollover(now).unwrap();
        assert_eq!(roll.newly_overdue_count, 1);
        assert_eq!(s.get_item(&it.id).unwrap().status, ItemStatus::Overdue);

        // Completing with human callback note preserves note for future AI sessions
        let done = s.complete_item(&it.id, Some("已预约 12-10 09:30，单号 P20261206".into()), &agent("manual")).unwrap();
        assert_eq!(done.status, ItemStatus::Completed);
        assert_eq!(done.completion_note.as_deref(), Some("已预约 12-10 09:30，单号 P20261206"));

        // Procrastination delta should be ~ +60 min (finished after due_at)
        let rep = s.analytics(7, Some(now + 1000)).unwrap();
        assert!(rep.avg_procrastination_min >= 59.0 && rep.avg_procrastination_min <= 62.0);
    }

    #[test]
    fn complete_idempotent_and_multi_step_undo_integrity() {
        let mut s = Store::open_in_memory().unwrap();
        let a = agent("deepseek");
        let it = s.create_item(CreateItemInput {
            title: "申请云服务 OAuth2 测试密钥".into(),
            time_kind: Some(TimeKind::Ongoing),
            ..Default::default()
        }, &a).unwrap();
        assert_eq!(it.version, 1);
        assert!(it.start_at.is_some());
        assert!(it.end_at.is_none());

        let c1 = s.complete_item(&it.id, None, &a).unwrap();
        assert_eq!(c1.version, 2);
        // Repeating complete with no new note MUST NOT bump version or pollute audit
        let c2 = s.complete_item(&it.id, None, &a).unwrap();
        assert_eq!(c2.version, 2);

        // Soft delete then Undo delete -> item returns with monotonically increasing version
        s.delete_item(&it.id, &a).unwrap();
        assert!(s.get_item(&it.id).is_err());
        s.undo(None).unwrap();
        let restored = s.get_item(&it.id).unwrap();
        assert_eq!(restored.status, ItemStatus::Completed);
        assert!(restored.version >= 4);

        // Undo complete -> back to Pending
        s.undo(None).unwrap();
        assert_eq!(s.get_item(&it.id).unwrap().status, ItemStatus::Pending);

        // Undo create -> soft-deleted
        s.undo(None).unwrap();
        assert!(s.get_item(&it.id).is_err());

        // Nothing left to undo -> typed error
        assert!(matches!(s.undo(None), Err(VetroError::NothingToUndo)));
    }

    #[test]
    fn short_prefix_resolution_and_sql_wildcard_injection_safe() {
        let mut s = Store::open_in_memory().unwrap();
        let a = agent("gpt");
        let it = s.create_item(CreateItemInput {
            title: "'; DROP TABLE items; --".into(),
            ..Default::default()
        }, &a).unwrap();
        // Wildcard injection like "%%%%" MUST NOT match arbitrary rows!
        assert!(s.resolve_item_id("%%%%").is_err());
        assert!(s.resolve_item_id("____").is_err());
        // Full id & unique prefix resolve cleanly
        assert_eq!(s.resolve_item_id(&it.id).unwrap(), it.id);
        assert_eq!(s.resolve_item_id(&it.id[..12]).unwrap(), it.id);
        assert_eq!(s.get_item(&it.id).unwrap().title, "'; DROP TABLE items; --");
    }

    #[test]
    fn concurrent_multi_agent_wal_writers_zero_data_loss() {
        let dir = std::env::temp_dir().join(format!("vetrobox-wal-test-{}", new_id()));
        // Pre-init schema once
        {
            let _ = Store::open_dir(&dir).unwrap();
        }
        let threads = 6usize;
        let per_thread = 15usize;
        let barrier = Arc::new(Barrier::new(threads));
        let mut handles = Vec::new();
        for t in 0..threads {
            let d = dir.clone();
            let b = barrier.clone();
            handles.push(thread::spawn(move || {
                let mut st = Store::open_dir(&d).unwrap();
                let act = agent(&format!("agent-{t}"));
                b.wait();
                for i in 0..per_thread {
                    st.create_item(
                        CreateItemInput {
                            title: format!("task-{t}-{i}"),
                            ..Default::default()
                        },
                        &act,
                    )
                    .unwrap();
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        let check = Store::open_dir(&dir).unwrap();
        let all = check.list_items(true).unwrap();
        assert_eq!(all.len(), threads * per_thread);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ics_roundtrip_utf8_folding_and_escaping() {
        let mut s = Store::open_in_memory().unwrap();
        let a = agent("claude");
        let start = Utc.with_ymd_and_hms(2026, 12, 7, 6, 0, 0).unwrap().timestamp_millis();
        let end = start + 90 * 60_000;
        let it = s.create_item(CreateItemInput {
            title: "超长中文日程测试：含逗号,分号;反斜杠\\与架构评审会议第一阶段全员对齐".into(),
            time_kind: Some(TimeKind::Fixed),
            start_at: Some(start),
            end_at: Some(end),
            tags: Some(vec!["dev".into(), "arch".into()]),
            playbook: Some(ActionPlaybook {
                summary_md: "第一行说明\n第二行，带;分号".into(),
                ..Default::default()
            }),
            ..Default::default()
        }, &a).unwrap();

        let exported = ics::export_ics(&[it.clone()]);
        let parsed = ics::parse_ics(&exported).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].title, it.title);
        assert_eq!(parsed[0].start_at, Some(start));
        assert_eq!(parsed[0].end_at, Some(end));
        assert_eq!(
            parsed[0].playbook.as_ref().unwrap().summary_md,
            "第一行说明\n第二行，带;分号"
        );
        // Reject garbage input
        assert!(ics::parse_ics("not an ics file at all").is_err());
    }

    #[test]
    fn focus_session_auto_closes_previous_and_aggregates_minutes() {
        let mut s = Store::open_in_memory().unwrap();
        let a = agent("manual");
        let it = s.create_item(CreateItemInput {
            title: "开发液态玻璃折射引擎".into(),
            time_kind: Some(TimeKind::OpenDay),
            start_at: Some(time_util::now_ms()),
            ..Default::default()
        }, &a).unwrap();
        let f1 = s.start_focus(Some(&it.id), "pomodoro", Some(25)).unwrap();
        assert_eq!(f1.mode, "pomodoro");
        assert_eq!(s.get_item(&it.id).unwrap().status, ItemStatus::InProgress);
        let stopped = s.stop_focus(true, Some("完成 SDF 透镜".into()), Some(1500)).unwrap().unwrap();
        assert_eq!(stopped.elapsed_sec, 1500);
        let rep = s.analytics(7, None).unwrap();
        assert_eq!(rep.total_focus_min, 25);
    }

    #[test]
    fn seed_and_clear_demo_data_idempotent_and_preserves_user_items() {
        let mut s = Store::open_in_memory().unwrap();
        let a = agent("manual");
        let real = s
            .create_item(
                CreateItemInput {
                    title: "我的真实任务不能被清空".into(),
                    time_kind: Some(TimeKind::Inbox),
                    tags: Some(vec!["real".into()]),
                    ..Default::default()
                },
                &a,
            )
            .unwrap();

        let r1 = s.seed_demo_data().unwrap();
        assert!(r1.items_created >= 16);
        assert_eq!(r1.occurrences_created, 4 * 14);
        assert_eq!(r1.focus_sessions_created, 4);
        assert_eq!(r1.cleared_previous, 0);
        assert_eq!(s.list_items(true).unwrap().len(), r1.items_created + 1);

        // Verify all 4 time models + rollover unsettled & overdue exist
        let roll = s.run_rollover(time_util::now_ms()).unwrap();
        assert_eq!(roll.unsettled_occurrences.len(), 2);
        assert_eq!(roll.overdue_items.len(), 1);
        let rep = s.analytics(7, None).unwrap();
        assert!(rep.total_focus_min >= 200);
        assert!(rep.best_active_streak >= 10);

        // Every seeded daily habit must strictly satisfy best_streak >= current_streak
        let views = s.list_daily_views(&roll.logical_today).unwrap();
        assert_eq!(views.len(), 4);
        for v in &views {
            assert!(
                v.best_streak >= v.current_streak,
                "habit '{}' had current_streak {} > best_streak {}",
                v.item.title,
                v.current_streak,
                v.best_streak
            );
        }

        // Re-seeding replaces old demo data without duplicating items or losing user item
        let r2 = s.seed_demo_data().unwrap();
        assert_eq!(r2.cleared_previous, r1.items_created);
        assert_eq!(r2.items_created, r1.items_created);
        assert_eq!(s.list_items(true).unwrap().len(), r1.items_created + 1);
        assert_eq!(s.get_item(&real.id).unwrap().title, "我的真实任务不能被清空");

        // Clearing removes ONLY demo items + demo focus sessions, preserving user's real item
        let removed = s.clear_demo_data().unwrap();
        assert_eq!(removed, r1.items_created);
        let remaining = s.list_items(true).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, real.id);
        assert_eq!(s.analytics(7, None).unwrap().total_focus_min, 0);
        assert_eq!(s.clear_demo_data().unwrap(), 0);
    }

    #[test]
    fn streak_bridges_skipped_days_for_both_current_and_best() {
        let mut s = Store::open_in_memory().unwrap();
        let a = agent("manual");
        let it = s
            .create_item(
                CreateItemInput {
                    title: "每日阅读".into(),
                    is_daily: Some(true),
                    ..Default::default()
                },
                &a,
            )
            .unwrap();
        // 3 completed -> 1 skipped -> 4 completed -> today pending => current = 7, best = 7 (never 7 / 4!)
        let seq = [
            ("2026-11-29", ItemStatus::Completed),
            ("2026-11-30", ItemStatus::Completed),
            ("2026-12-01", ItemStatus::Completed),
            ("2026-12-02", ItemStatus::Skipped),
            ("2026-12-03", ItemStatus::Completed),
            ("2026-12-04", ItemStatus::Completed),
            ("2026-12-05", ItemStatus::Completed),
            ("2026-12-06", ItemStatus::Completed),
            ("2026-12-07", ItemStatus::Pending),
        ];
        for (d, st) in seq {
            s.settle_daily_occurrence(&it.id, d, st, None, None, &a).unwrap();
        }
        let (cur, best) = s.compute_streaks(&it.id, "2026-12-07").unwrap();
        assert_eq!(cur, 7);
        assert_eq!(best, 7);
    }

    #[test]
    fn settings_glass_blur_defaults_and_clamps() {
        let mut s = Store::open_in_memory().unwrap();
        let def = s.get_settings().unwrap();
        assert!((def.glass_blur - 9.0).abs() < 1e-6);

        let mut high = def.clone();
        high.glass_blur = 99.0;
        let saved = s.update_settings(high).unwrap();
        assert!((saved.glass_blur - 24.0).abs() < 1e-6);

        let mut low = saved;
        low.glass_blur = -5.0;
        let saved2 = s.update_settings(low).unwrap();
        assert!((saved2.glass_blur - 0.0).abs() < 1e-6);
    }
}
