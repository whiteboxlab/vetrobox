use super::{new_id, ActorContext, Store};
use crate::models::*;
use crate::time_util::*;
use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone};
use rusqlite::params;

impl Store {
    /// Dry-run preview for safe UI confirmation before seeding or clearing demo data.
    /// Uses the immutable `is_demo = 1` column exclusively — completely immune to user `#demo` tags.
    pub fn preview_demo_data(&self) -> Result<DemoPreview> {
        let demo_items: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM items WHERE is_demo = 1 AND is_daily = 0 AND deleted_at IS NULL",
            [],
            |r| r.get::<_, i64>(0),
        )? as usize;
        let demo_dailies: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM items WHERE is_demo = 1 AND is_daily = 1 AND deleted_at IS NULL",
            [],
            |r| r.get::<_, i64>(0),
        )? as usize;
        let demo_ideas: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM ideas WHERE is_demo = 1 AND deleted_at IS NULL",
            [],
            |r| r.get::<_, i64>(0),
        )? as usize;
        let demo_focus_sessions: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM focus_sessions WHERE is_demo = 1 OR item_id IN (SELECT id FROM items WHERE is_demo = 1)",
            [],
            |r| r.get::<_, i64>(0),
        )? as usize;
        let real_items: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM items WHERE is_demo = 0 AND deleted_at IS NULL",
            [],
            |r| r.get::<_, i64>(0),
        )? as usize;
        let real_ideas: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM ideas WHERE is_demo = 0 AND deleted_at IS NULL",
            [],
            |r| r.get::<_, i64>(0),
        )? as usize;

        let mut stmt = self.conn.prepare(
            "SELECT title FROM items WHERE is_demo = 1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 6",
        )?;
        let mut sample_demo_titles: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<_>>()?;
        if sample_demo_titles.len() < 6 {
            let need = (6 - sample_demo_titles.len()) as i64;
            let mut istmt = self.conn.prepare(
                "SELECT content FROM ideas WHERE is_demo = 1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ?1",
            )?;
            let idea_samples: Vec<String> = istmt
                .query_map(params![need], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<_>>()?;
            for s in idea_samples {
                sample_demo_titles.push(s.chars().take(36).collect());
            }
        }

        Ok(DemoPreview {
            demo_items,
            demo_dailies,
            demo_ideas,
            demo_focus_sessions,
            real_items,
            real_ideas,
            sample_demo_titles,
        })
    }

    /// Remove ONLY rows strictly marked with internal `is_demo = 1` along with their occurrences,
    /// focus sessions/segments, audit rows, outbox rows, and reminder dispatches.
    /// Real user rows (`is_demo = 0`) are NEVER touched, even if the user tagged them `#demo`.
    pub fn clear_demo_data_report(&mut self) -> Result<DemoClearResult> {
        let mut stmt = self.conn.prepare("SELECT id, is_daily FROM items WHERE is_demo = 1")?;
        let demo_item_rows: Vec<(String, i64)> = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);

        let removed_dailies = demo_item_rows.iter().filter(|(_, d)| *d != 0).count();
        let removed_items = demo_item_rows.len() - removed_dailies;

        let mut istmt = self.conn.prepare("SELECT id FROM ideas WHERE is_demo = 1")?;
        let demo_idea_ids: Vec<String> = istmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(istmt);
        let removed_ideas = demo_idea_ids.len();

        let tx = self.conn.transaction()?;
        let mut occ_ids: Vec<String> = Vec::new();
        {
            let mut ostmt = tx.prepare("SELECT id FROM daily_occurrences WHERE item_id = ?1")?;
            for (iid, _) in &demo_item_rows {
                let rows = ostmt
                    .query_map(params![iid], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                occ_ids.extend(rows);
            }
        }

        for oid in &occ_ids {
            tx.execute("DELETE FROM audit_log WHERE entity_id = ?1", params![oid])?;
            tx.execute("DELETE FROM sync_outbox WHERE entity_id = ?1", params![oid])?;
        }
        let mut removed_focus_sessions = 0usize;
        for (iid, _) in &demo_item_rows {
            tx.execute(
                "DELETE FROM focus_segments WHERE session_id IN (SELECT id FROM focus_sessions WHERE item_id = ?1)",
                params![iid],
            )?;
            removed_focus_sessions += tx.execute("DELETE FROM focus_sessions WHERE item_id = ?1", params![iid])?;
            tx.execute("DELETE FROM audit_log WHERE entity_id = ?1", params![iid])?;
            tx.execute("DELETE FROM sync_outbox WHERE entity_id = ?1", params![iid])?;
            tx.execute(
                "DELETE FROM reminder_dispatches WHERE key LIKE ?1 OR key LIKE ?2 OR key LIKE ?3",
                params![
                    format!("%:{iid}:%"),
                    format!("lead:{iid}:%"),
                    format!("due:{iid}:%"),
                ],
            )?;
            tx.execute("DELETE FROM daily_occurrences WHERE item_id = ?1", params![iid])?;
            tx.execute("DELETE FROM items WHERE id = ?1", params![iid])?;
        }

        tx.execute(
            "DELETE FROM focus_segments WHERE session_id IN (SELECT id FROM focus_sessions WHERE is_demo = 1)",
            [],
        )?;
        removed_focus_sessions += tx.execute("DELETE FROM focus_sessions WHERE is_demo = 1", [])?;
        for idea_id in &demo_idea_ids {
            tx.execute("DELETE FROM audit_log WHERE entity_id = ?1", params![idea_id])?;
            tx.execute("DELETE FROM ideas WHERE id = ?1", params![idea_id])?;
        }
        tx.execute("DELETE FROM audit_log WHERE session_id LIKE 'demo-%'", [])?;
        tx.commit()?;

        let preserved_real_items: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM items WHERE is_demo = 0 AND deleted_at IS NULL",
            [],
            |r| r.get::<_, i64>(0),
        )? as usize;
        let preserved_real_ideas: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM ideas WHERE is_demo = 0 AND deleted_at IS NULL",
            [],
            |r| r.get::<_, i64>(0),
        )? as usize;

        Ok(DemoClearResult {
            removed_items,
            removed_dailies,
            removed_ideas,
            removed_focus_sessions,
            preserved_real_items,
            preserved_real_ideas,
        })
    }

    pub fn clear_demo_data(&mut self) -> Result<usize> {
        let rep = self.clear_demo_data_report()?;
        Ok(rep.removed_items + rep.removed_dailies)
    }

    /// Idempotently populate realistic Chinese AI-workbench demo items covering all 4 time models,
    /// 4 daily habits with 14 days of occurrences (including yesterday `unsettled` rows),
    /// completed focus sessions, and AI audit entries. Every item carries tag `"demo"`.
    pub fn seed_demo_data(&mut self) -> Result<DemoSeedResult> {
        let cleared_previous = self.clear_demo_data()?;
        let now = now_ms();
        let settings = self.get_settings()?;
        let logical_today =
            logical_date_for_ms(now, settings.rollover_hour, settings.rollover_minute);
        let today_d = parse_date(&logical_today).unwrap_or_else(|| Local::now().date_naive());
        let today_wd = today_d.weekday().num_days_from_monday() as i64;
        let monday_d = today_d - Duration::days(today_wd);
        let clamp_wd = |offset: i64| (today_wd + offset).clamp(0, 6);

        let local_ms = |date: NaiveDate, h: u32, m: u32| -> i64 {
            let naive = date.and_hms_opt(h, m, 0).unwrap_or_else(|| date.and_hms_opt(9, 0, 0).unwrap());
            Local
                .from_local_datetime(&naive)
                .earliest()
                .map(|dt| dt.timestamp_millis())
                .unwrap_or(now)
        };
        let week_slot = |wd_idx: i64, h: u32, m: u32| -> i64 {
            local_ms(monday_d + Duration::days(wd_idx), h, m)
        };
        let dev_id = self.device_id.clone();

        let make_item = |title: &str,
                         time_kind: TimeKind,
                         effort: TaskEffort,
                         status: ItemStatus,
                         priority: Priority,
                         color_tag: &str,
                         extra_tags: &[&str],
                         agent: &str,
                         session: Option<&str>,
                         project: Option<&str>|
         -> Item {
            let mut tags = Vec::with_capacity(extra_tags.len() + 1);
            tags.push("demo".to_string());
            for t in extra_tags {
                tags.push((*t).to_string());
            }
            Item {
                id: new_id(),
                title: title.to_string(),
                time_kind,
                effort,
                status,
                priority,
                color_tag: color_tag.to_string(),
                tags,
                start_at: None,
                end_at: None,
                due_at: None,
                planned_min: None,
                actual_start_at: None,
                actual_end_at: None,
                completed_at: None,
                completion_note: None,
                skip_reason: None,
                is_daily: false,
                recurrence: None,
                reminder_tier: ReminderTier::Bubble,
                remind_before_min: 15,
                source: SourceAnchor {
                    agent: crate::agent_registry::resolve_agent(agent).slug,
                    session_id: session.map(|s| s.to_string()),
                    workspace: None,
                    project: project.map(|s| s.to_string()),
                },
                has_detail: false,
                playbook: None,
                is_demo: true,
                version: 1,
                device_id: dev_id.clone(),
                created_at: now - 3_600_000,
                updated_at: now - 1_800_000,
                deleted_at: None,
            }
        };

        let mut items: Vec<Item> = Vec::with_capacity(20);

        // 1-2: Untimed Long tasks
        let mut og1 = make_item(
            "护照办理与出入境预约跟进",
            TimeKind::Untimed,
            TaskEffort::Long,
            ItemStatus::InProgress,
            Priority::High,
            "violet",
            &["life", "travel"],
            "gemini",
            Some("demo-travel-09"),
            Some("个人证件"),
        );
        og1.start_at = Some(now - 3 * 86_400_000);
        og1.actual_start_at = Some(now - 3 * 86_400_000);
        og1.created_at = now - 3 * 86_400_000;
        og1.has_detail = true;
        og1.playbook = Some(ActionPlaybook {
            summary_md: "提前在出入境小程序预约工作日早间号源，现场拍照与指纹采集约 20 分钟完成。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "准备有效期 6 个月以上身份证原件".into(), done: true },
                ChecklistStep { id: new_id(), text: "移民局 12367 小程序预约出入境大厅时段".into(), done: true },
                ChecklistStep { id: new_id(), text: "现场办理并缴费，选择 EMS 邮寄到家".into(), done: false },
                ChecklistStep { id: new_id(), text: "拿到受理单号后回填到备注给 AI".into(), done: false },
            ],
            links: vec![AnchorLink { label: "国家移民管理局政务平台".into(), url: "https://s.nia.gov.cn".into() }],
            local_paths: vec![],
            copy_snippets: vec![CopySnippet { label: "回填模板".into(), content: "已预约出入境大厅 09:30，受理单号：".into() }],
            cost_note: Some("¥120 工本费 + ¥18 邮寄".into()),
            materials: vec!["身份证原件".into(), "深色有领上衣".into()],
        });
        let og1_id = og1.id.clone();
        items.push(og1);

        let mut og2 = make_item(
            "云服务 OAuth2 沙箱密钥审核",
            TimeKind::Untimed,
            TaskEffort::Long,
            ItemStatus::Pending,
            Priority::Normal,
            "amber",
            &["backend", "oauth"],
            "claude",
            Some("demo-api-sprint1"),
            Some("SyncService"),
        );
        og2.start_at = Some(now - 86_400_000);
        og2.created_at = now - 86_400_000;
        og2.has_detail = true;
        og2.playbook = Some(ActionPlaybook {
            summary_md: "申请开发者沙箱获取 OAuth2 测试凭据，写入本地 `.env` 供联调。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "登录开发者控制台创建 OAuth2 测试应用".into(), done: true },
                ChecklistStep { id: new_id(), text: "配置回调 URI 并勾选只读同步权限".into(), done: false },
                ChecklistStep { id: new_id(), text: "记录凭据存放路径至完成备注（勿贴明文）".into(), done: false },
            ],
            links: vec![AnchorLink { label: "OAuth2 开发者文档".into(), url: "https://oauth.net/2/".into() }],
            local_paths: vec![],
            copy_snippets: vec![CopySnippet { label: "本地回调 URI".into(), content: "http://127.0.0.1:3000/api/oauth/callback".into() }],
            cost_note: Some("免费（开发者沙箱）".into()),
            materials: vec!["开发者邮箱".into()],
        });
        items.push(og2);

        // 3-6: Completed & Active Todo items (time-bounded)
        let mut f1 = make_item(
            "英语精听与影子跟读",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::Normal,
            "glacier",
            &["english"],
            "manual",
            None,
            None,
        );
        f1.start_at = Some(local_ms(today_d, 8, 30));
        f1.due_at = Some(local_ms(today_d, 9, 30));
        f1.planned_min = Some(45);
        f1.actual_start_at = Some(local_ms(today_d, 8, 32));
        f1.actual_end_at = Some(local_ms(today_d, 9, 14));
        f1.completed_at = Some(local_ms(today_d, 9, 14));
        f1.completion_note = Some("完成 1 集无字幕精听，生词已整理导入 Anki。".into());
        let f1_id = f1.id.clone();
        items.push(f1);

        let mut f2 = make_item(
            "核对核心数据库并发测试",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::High,
            "sapphire",
            &["rust", "vetrobox"],
            "deepseek",
            Some("demo-ds-core-02"),
            Some("VetroBox"),
        );
        f2.start_at = Some(local_ms(today_d, 10, 0));
        f2.due_at = Some(local_ms(today_d, 12, 15));
        f2.planned_min = Some(120);
        f2.actual_start_at = Some(local_ms(today_d, 10, 4));
        f2.actual_end_at = Some(local_ms(today_d, 11, 52));
        f2.completed_at = Some(local_ms(today_d, 11, 52));
        f2.completion_note = Some("SQLite WAL 6 线程并发写 + 03:00 边界 + Undo 全绿。".into());
        f2.has_detail = true;
        f2.playbook = Some(ActionPlaybook {
            summary_md: "验证 02:59:59 与 03:00:00 逻辑日切换、幂等打卡、前缀通配符注入拦截与多线程 WAL 写入。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "运行 cargo test -p vetrobox-core".into(), done: true },
                ChecklistStep { id: new_id(), text: "检查 ICS 折叠与中文标题反转义".into(), done: true },
            ],
            links: vec![],
            local_paths: vec![],
            copy_snippets: vec![CopySnippet { label: "运行全量单测".into(), content: "cargo test --workspace".into() }],
            cost_note: None,
            materials: vec![],
        });
        let f2_id = f2.id.clone();
        items.push(f2);

        let mut f3 = make_item(
            "Webhook 幂等队列与超时复核",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::High,
            "amber",
            &["backend", "queue"],
            "claude",
            Some("demo-api-review-18"),
            Some("SyncService"),
        );
        f3.start_at = Some(now - 90 * 60_000);
        f3.due_at = Some(now + 3 * 3_600_000);
        f3.planned_min = Some(90);
        f3.reminder_tier = ReminderTier::PortraitCard;
        f3.has_detail = true;
        f3.playbook = Some(ActionPlaybook {
            summary_md: "抽查 FIFO 幂等锁与 40 秒超时兜底逻辑，确认推送前无残留调试日志。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "核对 HMAC 验签失败返回 401".into(), done: true },
                ChecklistStep { id: new_id(), text: "复核并发重放幂等键去重".into(), done: false },
                ChecklistStep { id: new_id(), text: "确认提交记录干净后推送远端".into(), done: false },
            ],
            links: vec![],
            local_paths: vec![],
            copy_snippets: vec![CopySnippet { label: "查看待推送提交".into(), content: "git log origin/main..HEAD --oneline".into() }],
            cost_note: None,
            materials: vec![],
        });
        items.push(f3);

        let mut op1 = make_item(
            "周度技术复盘与下周排期",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::High,
            "sapphire",
            &["review", "vetrobox"],
            "gemini",
            Some("demo-vb-ui-01"),
            Some("VetroBox"),
        );
        // Future start (upcoming)
        op1.start_at = Some(now + 2 * 3_600_000);
        op1.due_at = Some(now + 4 * 3_600_000);
        op1.planned_min = Some(120);
        op1.has_detail = true;
        op1.playbook = Some(ActionPlaybook {
            summary_md: "整理本周核心产出、排查下周阻塞项并更新里程碑排期。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "拉取本周完成与专注时长汇总".into(), done: true },
                ChecklistStep { id: new_id(), text: "确认下周核心优先级".into(), done: false },
            ],
            links: vec![],
            local_paths: vec![],
            copy_snippets: vec![],
            cost_note: None,
            materials: vec![],
        });
        let op1_id = op1.id.clone();
        items.push(op1);

        // 7-10: Neighboring week blocks (completed & upcoming)
        let d_m2 = if today_wd >= 2 { clamp_wd(-2) } else { 4 };
        let mut w1 = make_item(
            "架构设计评审与技术债清点",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::Normal,
            "amethyst",
            &["arch"],
            "gpt",
            Some("demo-arch-03"),
            Some("架构"),
        );
        w1.start_at = Some(week_slot(d_m2, 10, 0));
        w1.due_at = Some(week_slot(d_m2, 11, 30));
        w1.planned_min = Some(90);
        w1.actual_start_at = Some(week_slot(d_m2, 10, 0));
        w1.actual_end_at = Some(week_slot(d_m2, 11, 20));
        w1.completed_at = Some(local_ms(today_d - Duration::days(2), 11, 20));
        let w1_id = w1.id.clone();
        items.push(w1);

        let d_m1 = if today_wd >= 1 { clamp_wd(-1) } else { 5 };
        let mut w2 = make_item(
            "力量训练 · 上肢推拉",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::Normal,
            "glacier",
            &["health"],
            "manual",
            None,
            None,
        );
        w2.start_at = Some(week_slot(d_m1, 18, 0));
        w2.due_at = Some(week_slot(d_m1, 19, 15));
        w2.planned_min = Some(75);
        w2.actual_start_at = Some(week_slot(d_m1, 18, 5));
        w2.actual_end_at = Some(week_slot(d_m1, 19, 12));
        w2.completed_at = Some(local_ms(today_d - Duration::days(1), 19, 12));
        items.push(w2);

        let mut w3 = make_item(
            "录制 VetroBox 开源演示短片脚本",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Normal,
            "violet",
            &["whitebox", "video"],
            "gemini",
            Some("demo-wb-video"),
            Some("WhiteBox"),
        );
        w3.start_at = Some(local_ms(today_d + Duration::days(1), 13, 30));
        w3.due_at = Some(local_ms(today_d + Duration::days(1), 15, 0));
        w3.planned_min = Some(90);
        items.push(w3);

        let mut w4 = make_item(
            "后端工程师一面（线上会议）",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::High,
            "amethyst",
            &["interview"],
            "gpt",
            Some("demo-review-01"),
            Some("面试"),
        );
        w4.start_at = Some(local_ms(today_d + Duration::days(2), 10, 0));
        w4.due_at = Some(local_ms(today_d + Duration::days(2), 11, 0));
        w4.planned_min = Some(60);
        items.push(w4);

        let d_alt1 = if today_wd == 0 { 3 } else { 0 };
        let mut w5 = make_item(
            "Pond 浏览器桥接回归核验",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Completed,
            Priority::Normal,
            "sapphire",
            &["pond", "rust"],
            "deepseek",
            Some("demo-pond-reg"),
            Some("Pond"),
        );
        w5.start_at = Some(week_slot(d_alt1, 15, 0));
        w5.due_at = Some(week_slot(d_alt1, 16, 30));
        w5.planned_min = Some(90);
        w5.actual_start_at = Some(week_slot(d_alt1, 15, 0));
        w5.actual_end_at = Some(week_slot(d_alt1, 16, 18));
        w5.completed_at = Some(local_ms(today_d - Duration::days(3), 16, 18));
        items.push(w5);

        // 12-14: Started deadline todos (incl. overdue)
        let mut ib1 = make_item(
            "续费个人域名与 DNS 解析核对",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Critical,
            "amber",
            &["infra", "dns"],
            "claude",
            Some("demo-infra-ops-04"),
            Some("基础设施"),
        );
        ib1.start_at = Some(now - 2 * 3_600_000);
        ib1.due_at = Some(now + 20 * 3_600_000);
        ib1.planned_min = Some(20);
        ib1.reminder_tier = ReminderTier::PortraitCard;
        ib1.remind_before_min = 60;
        ib1.has_detail = true;
        ib1.playbook = Some(ActionPlaybook {
            summary_md: "主域名即将到期，登录注册商完成 1 年续费并确认 Cloudflare HTTPS 证书自动签发正常。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "登录域名注册商检查到期时间".into(), done: false },
                ChecklistStep { id: new_id(), text: "完成年度续费并关闭多余增值项".into(), done: false },
                ChecklistStep { id: new_id(), text: "确认 A / CNAME 解析与 TLS 证书有效".into(), done: false },
            ],
            links: vec![AnchorLink { label: "Cloudflare Dashboard".into(), url: "https://dash.cloudflare.com".into() }],
            local_paths: vec![],
            copy_snippets: vec![],
            cost_note: Some("约 $10 / 年".into()),
            materials: vec!["注册商账号".into(), "两步验证器".into()],
        });
        let ib1_id = ib1.id.clone();
        items.push(ib1);

        let mut ib2 = make_item(
            "检查测试环境 TLS 证书自动续期",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Overdue,
            Priority::High,
            "sapphire",
            &["infra", "ops"],
            "deepseek",
            Some("demo-ops-cert-11"),
            Some("运维巡检"),
        );
        ib2.start_at = Some(now - 24 * 3_600_000);
        ib2.due_at = Some(now - 5 * 3_600_000);
        ib2.planned_min = Some(10);
        ib2.remind_before_min = 30;
        ib2.created_at = now - 28 * 3_600_000;
        ib2.has_detail = true;
        ib2.playbook = Some(ActionPlaybook {
            summary_md: "确认 Caddy / Certbot 定时续期任务正常触发，避免测试站点证书过期导致回调失败。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "核对证书剩余天数 >= 30 天".into(), done: false },
                ChecklistStep { id: new_id(), text: "检查 443 端口与自动跳转规则".into(), done: true },
            ],
            links: vec![],
            local_paths: vec![],
            copy_snippets: vec![],
            cost_note: Some("免费（Let's Encrypt）".into()),
            materials: vec![],
        });
        items.push(ib2);

        let mut ib3 = make_item(
            "补齐开源仓库英文 README 截图",
            TimeKind::Todo,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Normal,
            "amethyst",
            &["docs", "whitebox"],
            "gpt",
            Some("demo-docs-en-07"),
            Some("VetroBox"),
        );
        ib3.start_at = Some(now - 6 * 3_600_000);
        ib3.due_at = Some(now + 3 * 86_400_000);
        ib3.planned_min = Some(30);
        let ib3_id = ib3.id.clone();
        items.push(ib3);

        // Untimed Short tasks (errands / quick reads)
        let mut ib4 = make_item(
            "选购人体工学椅腰靠垫",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Low,
            "glacier",
            &["life"],
            "manual",
            None,
            None,
        );
        ib4.reminder_tier = ReminderTier::None;
        ib4.remind_before_min = 0;
        items.push(ib4);

        let mut ib5 = make_item(
            "看那篇 SQLite WAL 并发锁剖析文章",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Low,
            "glacier",
            &["reading"],
            "manual",
            None,
            None,
        );
        ib5.reminder_tier = ReminderTier::None;
        ib5.remind_before_min = 0;
        items.push(ib5);

        // 16-19: 4 daily recurring tasks (timed sorted by rollover offset + 1 untimed)
        let mut dm1 = make_item(
            "英语听力冲刺 30 分钟",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::High,
            "sapphire",
            &["english", "daily"],
            "manual",
            None,
            None,
        );
        dm1.is_daily = true;
        dm1.planned_min = Some(30);
        dm1.recurrence = Some(RecurrenceRule {
            weekday_mask: 127,
            start_hhmm: Some("08:00".into()),
            duration_min: Some(30),
        });
        dm1.created_at = now - 20 * 86_400_000;
        dm1.has_detail = true;
        dm1.playbook = Some(ActionPlaybook {
            summary_md: "先无字幕盲听 15 分钟记关键词，再精听跟读连读弱读段落 15 分钟。".into(),
            steps: vec![
                ChecklistStep { id: new_id(), text: "盲听 15 分钟记关键词".into(), done: false },
                ChecklistStep { id: new_id(), text: "跟读难句段落 15 分钟".into(), done: false },
            ],
            ..Default::default()
        });

        let mut dm2 = make_item(
            "整理当日未完成待办",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Normal,
            "violet",
            &["workflow", "daily"],
            "gemini",
            Some("demo-daily-wf"),
            None,
        );
        dm2.is_daily = true;
        dm2.planned_min = Some(15);
        dm2.recurrence = Some(RecurrenceRule {
            weekday_mask: 127,
            start_hhmm: Some("21:30".into()),
            duration_min: Some(15),
        });
        dm2.created_at = now - 16 * 86_400_000;

        let mut dm3 = make_item(
            "颈椎拉伸与饮水 2L 打卡",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Normal,
            "glacier",
            &["health", "daily"],
            "manual",
            None,
            None,
        );
        dm3.is_daily = true;
        dm3.planned_min = Some(10);
        dm3.recurrence = Some(RecurrenceRule {
            weekday_mask: 127,
            start_hhmm: None,
            duration_min: Some(10),
        });
        dm3.created_at = now - 24 * 86_400_000;

        let mut dm4 = make_item(
            "GitHub / AI 行业动态速览",
            TimeKind::Untimed,
            TaskEffort::Short,
            ItemStatus::Pending,
            Priority::Low,
            "amber",
            &["reading", "daily"],
            "claude",
            Some("demo-daily-read"),
            None,
        );
        dm4.is_daily = true;
        dm4.planned_min = Some(20);
        dm4.reminder_tier = ReminderTier::None;
        dm4.recurrence = Some(RecurrenceRule {
            weekday_mask: 127,
            start_hhmm: Some("12:30".into()),
            duration_min: Some(20),
        });
        dm4.created_at = now - 14 * 86_400_000;

        let daily_ids = [dm1.id.clone(), dm2.id.clone(), dm3.id.clone(), dm4.id.clone()];
        items.push(dm1);
        items.push(dm2);
        items.push(dm3);
        items.push(dm4);

        let items_created = items.len();
        let mut occurrences_created = 0usize;

        let tx = self.conn.transaction()?;
        for it in &items {
            Self::upsert_item_row(&tx, it)?;
        }

        // 14 days of realistic past occurrences (13 days ago .. logical_today)
        for d_off in (0..=13i64).rev() {
            let d = today_d - Duration::days(d_off);
            let ds = d.format("%Y-%m-%d").to_string();
            let day_done_ms = local_ms(d, 10, 15);
            let day_settle_ms = local_ms(d, 22, 0);
            for (idx, did) in daily_ids.iter().enumerate() {
                let (st, reason): (ItemStatus, Option<String>) = if d_off == 0 {
                    if idx == 0 {
                        (ItemStatus::Completed, None)
                    } else {
                        (ItemStatus::Pending, None)
                    }
                } else if d_off == 1 && (idx == 1 || idx == 2) {
                    // 2 yesterday unsettled rows so the 03:00 rollover triage pill shines!
                    (ItemStatus::Unsettled, None)
                } else if (d_off + (idx as i64) * 3) % 7 == 0 && idx != 0 {
                    let r = match idx {
                        1 => "临时加班",
                        2 => "外出安排",
                        _ => "优先级调整",
                    };
                    (ItemStatus::Skipped, Some(r.to_string()))
                } else if d_off == 9 && idx == 3 {
                    (ItemStatus::Missed, None)
                } else {
                    (ItemStatus::Completed, None)
                };

                let occ = DailyOccurrence {
                    id: new_id(),
                    item_id: did.clone(),
                    logical_date: ds.clone(),
                    status: st,
                    actual_start_at: if st == ItemStatus::Completed { Some(day_done_ms - 1_500_000) } else { None },
                    actual_end_at: if st == ItemStatus::Completed { Some(day_done_ms) } else { None },
                    completed_at: if st == ItemStatus::Completed { Some(day_done_ms) } else { None },
                    completion_note: None,
                    skip_reason: reason,
                    settled_at: if matches!(st, ItemStatus::Pending | ItemStatus::Unsettled) {
                        None
                    } else {
                        Some(day_settle_ms)
                    },
                    version: 1,
                    updated_at: day_settle_ms.min(now),
                };
                Self::upsert_occ_row(&tx, &occ)?;
                occurrences_created += 1;
            }
        }

        // 4 completed focus sessions across recent days (tagged with "[demo]" note)
        let focus_specs: Vec<(String, i64, i64, &str)> = vec![
            (f1_id, local_ms(today_d, 8, 32), 42 * 60, "[demo] 英语精听"),
            (f2_id.clone(), local_ms(today_d, 10, 4), 108 * 60, "[demo] 数据库并发单测"),
            (w1_id, local_ms(today_d - Duration::days(2), 10, 0), 80 * 60, "[demo] 架构设计评审"),
            (op1_id.clone(), local_ms(today_d - Duration::days(1), 15, 0), 55 * 60, "[demo] 界面细节调整"),
        ];
        for (iid, started, elapsed_sec, note) in &focus_specs {
            let sid = new_id();
            let ended = started + elapsed_sec * 1000;
            tx.execute(
                "INSERT INTO focus_sessions(id, item_id, occurrence_id, mode, target_min, started_at, ended_at, paused_at, paused_total_ms, elapsed_sec, completed, is_demo, note)
                 VALUES(?1, ?2, NULL, 'stopwatch', NULL, ?3, ?4, NULL, 0, ?5, 1, 1, ?6)",
                params![sid, iid, started, ended, elapsed_sec, note],
            )?;
            tx.execute(
                "INSERT INTO focus_segments(session_id, started_at, ended_at) VALUES(?1, ?2, ?3)",
                params![sid, started, ended],
            )?;
        }

        // Compact curated audit entries so the Activity view immediately demonstrates traceability
        let audit_specs: Vec<(&str, &str, &str, &str, &str, i64)> = vec![
            ("gemini", "demo-travel-09", "create", &og1_id, "创建「护照办理与出入境预约跟进」", now - 3 * 86_400_000),
            ("gpt", "demo-docs-en-07", "create", &ib3_id, "创建「补齐开源仓库英文 README 截图」", now - 260 * 60_000),
            ("deepseek", "demo-ds-core-02", "update", &f2_id, "完成「核对核心数据库并发测试」", now - 190 * 60_000),
            ("gemini", "demo-vb-ui-01", "create", &op1_id, "创建「优化桌面端界面细节与动效」", now - 110 * 60_000),
            ("claude", "demo-infra-ops-04", "create", &ib1_id, "创建「续费个人域名与 DNS 解析核对」", now - 42 * 60_000),
        ];
        for (actor_name, sess, action, eid, summary, ts) in audit_specs {
            let act = ActorContext {
                actor: actor_name.to_string(),
                session_id: Some(sess.to_string()),
            };
            Self::write_audit(&tx, &new_id(), &act, action, "item", eid, summary, None, None, ts)?;
        }

        // 3 curated demo fleeting ideas
        let demo_ideas = [
            ("给桌宠加一个静默专注时钟皮肤", now - 25 * 60_000),
            ("对比不同本地 SQLite WAL 写入批量大小对锁竞争的影响", now - 2 * 3_600_000),
            ("下期开源演示聚焦多 AI 会话协作防断档", now - 5 * 3_600_000),
        ];
        for (content, ts) in demo_ideas {
            let idea = Idea {
                id: new_id(),
                content: content.to_string(),
                tags: vec!["demo".to_string()],
                source_agent: "manual".to_string(),
                pinned: false,
                is_demo: true,
                created_at: ts,
                updated_at: ts,
                deleted_at: None,
            };
            Self::upsert_idea_row(&tx, &idea)?;
        }

        tx.commit()?;
        Ok(DemoSeedResult {
            items_created,
            occurrences_created,
            focus_sessions_created: focus_specs.len(),
            cleared_previous,
        })
    }

}
