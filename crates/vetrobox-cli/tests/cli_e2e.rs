//! Real compiled binary (`CARGO_BIN_EXE_vetrobox`) End-to-End Integration Tests.
//!
//! Every test runs inside its own isolated temp directory with overridden `VETROBOX_DATA_DIR`,
//! `USERPROFILE`, and `HOME` so it NEVER touches the user's real database or AI client skills.

use serde_json::Value;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

struct IsolatedEnv {
    root: PathBuf,
    data_dir: PathBuf,
    home_dir: PathBuf,
}

impl IsolatedEnv {
    fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "vb-cli-e2e-{}-{}",
            tag,
            vetrobox_core::new_id()
        ));
        let data_dir = root.join("data");
        let home_dir = root.join("home");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::create_dir_all(&home_dir).unwrap();
        Self {
            root,
            data_dir,
            home_dir,
        }
    }

    fn bin_path() -> &'static str {
        env!("CARGO_BIN_EXE_vetrobox")
    }

    fn run(&self, args: &[&str]) -> Output {
        Command::new(Self::bin_path())
            .args(args)
            .env("VETROBOX_DATA_DIR", &self.data_dir)
            .env("USERPROFILE", &self.home_dir)
            .env("HOME", &self.home_dir)
            .output()
            .expect("failed to execute vetrobox binary")
    }

    fn run_with_stdin(&self, args: &[&str], stdin_data: &str) -> Output {
        let mut child = Command::new(Self::bin_path())
            .args(args)
            .env("VETROBOX_DATA_DIR", &self.data_dir)
            .env("USERPROFILE", &self.home_dir)
            .env("HOME", &self.home_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("failed to spawn vetrobox binary");
        if let Some(mut sin) = child.stdin.take() {
            sin.write_all(stdin_data.as_bytes()).unwrap();
        }
        child.wait_with_output().unwrap()
    }

    fn run_json_ok(&self, args: &[&str]) -> Value {
        let out = self.run(args);
        let stdout = String::from_utf8_lossy(&out.stdout).to_string();
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        assert!(
            out.status.success(),
            "command {:?} failed ({:?})\nstdout: {stdout}\nstderr: {stderr}",
            args,
            out.status.code()
        );
        let parsed: Value = serde_json::from_str(stdout.trim()).unwrap_or_else(|e| {
            panic!("command {:?} emitted invalid JSON: {e}\nraw: {stdout}", args)
        });
        assert_eq!(parsed["ok"], true, "expected ok=true in {parsed}");
        parsed["data"].clone()
    }

    fn install_fake_ai_skill(&self, rel: &str, custom_footer: &str) -> PathBuf {
        let p = self.home_dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let out = self.run(&["skill"]);
        assert!(out.status.success());
        let base = String::from_utf8_lossy(&out.stdout);
        std::fs::write(&p, format!("{base}\n{custom_footer}")).unwrap();
        p
    }

    fn scaffold_and_link(&self, id: &str, name: &str, kind: &str) -> PathBuf {
        let mod_dir = self.root.join(format!("mod-{id}"));
        let mod_dir_s = mod_dir.to_string_lossy().to_string();
        self.run_json_ok(&[
            "mod", "init", &mod_dir_s, "--id", id, "--name", name, "--kind", kind, "--json",
        ]);
        let manifest = mod_dir.join("module.json");
        let manifest_s = manifest.to_string_lossy().to_string();
        self.run_json_ok(&["mod", "link", &manifest_s, "--json"]);
        manifest
    }
}

impl Drop for IsolatedEnv {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn hello_module_manifest() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("examples")
        .join("hello-module")
        .join("module.json")
}

#[test]
fn cli_e2e_spec_init_and_validate_rejects_reserved_and_bad_ids() {
    let env = IsolatedEnv::new("spec-init");

    // 1. `vb mod spec --json` returns live schema
    let spec_out = env.run(&["mod", "spec", "--json"]);
    assert!(spec_out.status.success());
    let spec: Value = serde_json::from_slice(&spec_out.stdout).unwrap();
    assert_eq!(spec["schema_version"], 1);
    assert!(spec["http_endpoints"].as_array().unwrap().len() >= 6);

    // 2. `vb mod init` rejects reserved CLI verbs & illegal IDs
    let bad_dir = env.root.join("bad");
    let bad_dir_s = bad_dir.to_string_lossy().to_string();
    for bad_id in ["list", "link", "spec", "_sdk", "BadUpper", "../evil"] {
        let res = env.run(&["mod", "init", &bad_dir_s, "--id", bad_id, "--name", "非法", "--json"]);
        assert!(!res.status.success(), "init must reject bad id '{bad_id}'");
    }

    // 3. Valid bundle scaffold passes `vb mod validate`
    let good_dir = env.root.join("good-bundle");
    let good_dir_s = good_dir.to_string_lossy().to_string();
    let created = env.run_json_ok(&[
        "mod", "init", &good_dir_s, "--id", "good-ui", "--name", "示例面", "--kind", "bundle", "--json",
    ]);
    let mp = created["manifest_path"].as_str().unwrap();
    assert!(good_dir.join("dist").join("index.html").is_file());
    let validated = env.run_json_ok(&["mod", "validate", mp, "--json"]);
    assert_eq!(validated["valid"], true);
    assert_eq!(validated["id"], "good-ui");
}

#[test]
fn cli_e2e_link_syncs_fake_ai_clients_and_preserves_custom_notes() {
    let env = IsolatedEnv::new("link-sync");
    let custom = "## My Custom Rules\nKeep replies concise.\n";
    let claude_skill = env.install_fake_ai_skill(".claude/skills/vetrobox/SKILL.md", custom);
    let shared_skill = env.install_fake_ai_skill(".agents/skills/vetrobox/SKILL.md", custom);
    // Create `.kiro` dir WITHOUT installing skill -> must stay untouched
    std::fs::create_dir_all(env.home_dir.join(".kiro")).unwrap();

    let hello_s = hello_module_manifest().to_string_lossy().to_string();
    let linked = env.run_json_ok(&["mod", "link", &hello_s, "--json"]);
    let synced: Vec<String> = linked["synced_clients"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert!(synced.contains(&"claude-code".to_string()));
    assert!(synced.contains(&"agents".to_string()));
    assert!(!synced.contains(&"kiro".to_string()));
    assert!(!env.home_dir.join(".kiro/skills/vetrobox/SKILL.md").exists());

    for p in [&claude_skill, &shared_skill] {
        let txt = std::fs::read_to_string(p).unwrap();
        assert!(txt.contains("[linked: hello-monitor]"));
        assert!(txt.contains("| `hello-monitor` |"));
        assert!(txt.contains("`ping-status`"));
        assert!(txt.contains("Keep replies concise."));
    }
}

#[test]
fn cli_e2e_list_and_dynamic_help_json_roundtrip() {
    let env = IsolatedEnv::new("list-help");
    let hello_s = hello_module_manifest().to_string_lossy().to_string();
    env.run_json_ok(&["mod", "link", &hello_s, "--json"]);

    let list = env.run_json_ok(&["mod", "list", "--json"]);
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], "hello-monitor");

    // Shorthand `vb mod <id> help --json`
    let help = env.run_json_ok(&["mod", "hello-monitor", "help", "--json"]);
    assert_eq!(help["id"], "hello-monitor");
    assert_eq!(help["trust"], "local");
    assert_eq!(help["commands"][0]["name"], "ping-status");
}

#[test]
fn cli_e2e_widget_update_inline_stdin_and_file() {
    let env = IsolatedEnv::new("widget-upd");
    env.scaffold_and_link("ops-dash", "应用监控", "headless");

    // Inline --data
    let w1 = env.run_json_ok(&[
        "widget",
        "update",
        "--module",
        "ops-dash",
        "--data",
        r#"{"label":"应用监控","value":"$1,280","delta":"+$79","delta_tone":"ok","status":"ok"}"#,
        "--json",
    ]);
    assert_eq!(w1["value"], "$1,280");
    assert_eq!(w1["status"], "ok");

    // Stdin --stdin
    let out = env.run_with_stdin(
        &["widget", "update", "--module", "ops-dash", "--stdin", "--json"],
        r#"{"label":"应用监控","value":"$1,399","status":"warn","footer_text":"1 条待回复"}"#,
    );
    assert!(out.status.success());
    let w2: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(w2["data"]["value"], "$1,399");
    assert_eq!(w2["data"]["status"], "warn");

    // File --file
    let fpath = env.root.join("pulse.json");
    std::fs::write(&fpath, r#"{"label":"应用监控","value":"$1,500","status":"critical"}"#).unwrap();
    let fpath_s = fpath.to_string_lossy().to_string();
    let w3 = env.run_json_ok(&["widget", "update", "--module", "ops-dash", "--file", &fpath_s, "--json"]);
    assert_eq!(w3["value"], "$1,500");
    assert_eq!(w3["status"], "critical");
}

#[test]
fn cli_e2e_signal_push_3x_same_dedup_folds_to_hit_count_3_preserving_actions() {
    let env = IsolatedEnv::new("sig-3x");
    env.scaffold_and_link("content-ops", "内容运营", "headless");

    let s1 = env.run_json_ok(&[
        "signal",
        "push",
        "--module",
        "content-ops",
        "--dedup",
        "draft-99",
        "--kind",
        "decision",
        "--severity",
        "warn",
        "--route-hint",
        "pet",
        "--title",
        "长文终稿待确认",
        "--summary",
        "已去 AI 味",
        "--action",
        "加入今天|promote_to_item",
        "--json",
    ]);
    assert_eq!(s1["hit_count"], 1);
    assert_eq!(s1["actions"].as_array().unwrap().len(), 1);

    let s2 = env.run_json_ok(&[
        "signal",
        "push",
        "--module",
        "content-ops",
        "--dedup",
        "draft-99",
        "--severity",
        "warn",
        "--title",
        "长文终稿待确认",
        "--json",
    ]);
    assert_eq!(s2["id"], s1["id"]);
    assert_eq!(s2["hit_count"], 2);
    // Actions & summary from push #1 MUST be preserved!
    assert_eq!(s2["actions"].as_array().unwrap().len(), 1);
    assert_eq!(s2["summary"], "已去 AI 味");

    let s3 = env.run_json_ok(&[
        "signal",
        "push",
        "--module",
        "content-ops",
        "--dedup",
        "draft-99",
        "--severity",
        "critical",
        "--title",
        "长文终稿待确认（急）",
        "--json",
    ]);
    assert_eq!(s3["id"], s1["id"]);
    assert_eq!(s3["hit_count"], 3);
    assert_eq!(s3["severity"], "critical");

    // External module forbidden from requesting portrait_card
    let bad = env.run(&[
        "signal",
        "push",
        "--module",
        "content-ops",
        "--route-hint",
        "portrait_card",
        "--title",
        "越权弹窗",
        "--json",
    ]);
    assert!(!bad.status.success());
}

#[test]
fn cli_e2e_unknown_command_returns_self_healing_available_commands_json() {
    let env = IsolatedEnv::new("self-heal");
    let hello_s = hello_module_manifest().to_string_lossy().to_string();
    env.run_json_ok(&["mod", "link", &hello_s, "--json"]);

    let out = env.run(&["mod", "hello-monitor", "nonexistent-cmd", "--json"]);
    assert!(!out.status.success());
    let parsed: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(parsed["ok"], false);
    assert_eq!(parsed["code"], "UNKNOWN_MODULE_COMMAND");
    assert_eq!(parsed["available_commands"][0], "ping-status");
    assert!(parsed["hint"].as_str().unwrap().contains("vb mod hello-monitor help --json"));
}

#[test]
fn cli_e2e_dynamic_host_action_enqueues_and_poll_ack_consumes() {
    let env = IsolatedEnv::new("dyn-poll");
    let hello_s = hello_module_manifest().to_string_lossy().to_string();
    env.run_json_ok(&["mod", "link", &hello_s, "--json"]);

    let res = env.run_json_ok(&["mod", "hello-monitor", "ping-status", "--note", "夜间巡检", "--json"]);
    assert_eq!(res["enqueued"], true);
    let seq = res["seq"].as_i64().unwrap();

    let polled = env.run_json_ok(&["mod", "poll", "hello-monitor", "--ack", "--json"]);
    assert_eq!(polled["events"].as_array().unwrap().len(), 1);
    assert_eq!(polled["events"][0]["seq"], seq);
    assert_eq!(polled["events"][0]["payload"]["note"], "夜间巡检");

    // Second poll MUST be empty after --ack
    let polled2 = env.run_json_ok(&["mod", "poll", "hello-monitor", "--json"]);
    assert!(polled2["events"].as_array().unwrap().is_empty());
}

#[test]
fn cli_e2e_disable_enable_and_remove_cleans_ai_skill_back_to_zero_modules() {
    let env = IsolatedEnv::new("lifecycle-sync");
    let claude = env.install_fake_ai_skill(".claude/skills/vetrobox/SKILL.md", "## Keep Me\n");
    env.scaffold_and_link("content-ops", "内容运营", "headless");
    assert!(std::fs::read_to_string(&claude).unwrap().contains("| `content-ops` |"));

    // Disable -> immediately removed from SKILL.md
    env.run_json_ok(&["mod", "disable", "content-ops", "--json"]);
    let txt_dis = std::fs::read_to_string(&claude).unwrap();
    assert!(!txt_dis.contains("| `content-ops` |"));
    assert!(txt_dis.contains("## Keep Me"));

    // Re-enable -> restored into SKILL.md
    env.run_json_ok(&["mod", "enable", "content-ops", "--notify", "queue", "--json"]);
    let txt_en = std::fs::read_to_string(&claude).unwrap();
    assert!(txt_en.contains("| `content-ops` |"));

    // Remove -> SKILL.md cleanly returns to 0-module placeholder while keeping user note!
    env.run_json_ok(&["mod", "remove", "content-ops", "--json"]);
    let txt_rm = std::fs::read_to_string(&claude).unwrap();
    assert!(!txt_rm.contains("content-ops"));
    assert!(!txt_rm.contains("[linked:"));
    assert!(txt_rm.contains("No sub-workbenches linked yet."));
    assert!(txt_rm.contains("## Keep Me"));
}

#[test]
fn cli_e2e_community_validate_rejects_local_exec_and_shell_wrapper() {
    let env = IsolatedEnv::new("comm-val");
    let m_exec = env.root.join("exec-mod.json");
    std::fs::write(
        &m_exec,
        r#"{"schema_version":1,"id":"comm-x","name":"社区包","version":"0.1.0","kind":"headless","ai_commands":[{"name":"run","summary":"x","handler":{"type":"local_exec","argv":["python","a.py"]}}]}"#,
    )
    .unwrap();
    let p_s = m_exec.to_string_lossy().to_string();

    // Valid as local_link, REJECTED as registry/zip!
    let ok_local = env.run(&["mod", "validate", &p_s, "--source", "local_link", "--json"]);
    assert!(ok_local.status.success());
    let bad_reg = env.run(&["mod", "validate", &p_s, "--source", "registry", "--json"]);
    assert!(!bad_reg.status.success());

    // Shell wrapper `cmd.exe /c` rejected even for local_link!
    let m_shell = env.root.join("shell-mod.json");
    std::fs::write(
        &m_shell,
        r#"{"schema_version":1,"id":"shell-x","name":"坏包","version":"0.1.0","kind":"headless","ai_commands":[{"name":"run","summary":"x","handler":{"type":"local_exec","argv":["cmd.exe","/c","echo hi"]}}]}"#,
    )
    .unwrap();
    let s_s = m_shell.to_string_lossy().to_string();
    assert!(!env.run(&["mod", "validate", &s_s, "--source", "local_link", "--json"]).status.success());
}

#[test]
fn cli_e2e_task_add_show_done_undo_with_completion_note_roundtrip() {
    let env = IsolatedEnv::new("task-flow");
    let created = env.run_json_ok(&[
        "--agent",
        "claude",
        "add",
        "核对 Webhook 异步队列",
        "--due",
        "+6h",
        "--priority",
        "high",
        "--step",
        "运行压测",
        "--json",
    ]);
    let id = created["id"].as_str().unwrap();
    let tail = &id[id.len() - 8..];

    let done = env.run_json_ok(&["done", tail, "--note", "69/69 单测全绿", "--json"]);
    assert_eq!(done["status"], "completed");
    assert_eq!(done["completion_note"], "69/69 单测全绿");

    let shown = env.run_json_ok(&["show", tail, "--json"]);
    assert_eq!(shown["completion_note"], "69/69 单测全绿");

    env.run_json_ok(&["undo", "--json"]);
    let reopened = env.run_json_ok(&["show", tail, "--json"]);
    assert_eq!(reopened["status"], "pending");
}

#[test]
fn cli_e2e_full_authority_edit_step_idea_daily_config_and_nonblocking_notify() {
    let env = IsolatedEnv::new("full-auth");

    // 1. Create untimed short task, upgrade to long, edit title/tags/detail, then add due -> todo
    let u = env.run_json_ok(&[
        "--agent",
        "claude-code",
        "add",
        "选购人体工学椅腰靠垫",
        "--kind",
        "untimed",
        "--effort",
        "short",
        "--json",
    ]);
    assert_eq!(u["time_kind"], "untimed");
    assert_eq!(u["effort"], "short");
    let uid = u["id"].as_str().unwrap();
    let utail = &uid[uid.len() - 8..];

    let edited = env.run_json_ok(&[
        "--agent",
        "claude-code",
        "edit",
        utail,
        "--title",
        "调研并选购人体工学椅腰靠垫",
        "--effort",
        "long",
        "--priority",
        "high",
        "--tag",
        "home",
        "--detail",
        "先对比两款支撑曲线",
        "--json",
    ]);
    assert_eq!(edited["title"], "调研并选购人体工学椅腰靠垫");
    assert_eq!(edited["effort"], "long");
    assert_eq!(edited["priority"], "high");

    // 2. Step mutations via `vb step add|done|rm`
    let s1 = env.run_json_ok(&["step", "add", utail, "量好椅背宽度", "--json"]);
    assert_eq!(s1["playbook"]["steps"].as_array().unwrap().len(), 1);
    let s2 = env.run_json_ok(&["step", "done", utail, "1", "--json"]);
    assert_eq!(s2["playbook"]["steps"][0]["done"], true);
    let s3 = env.run_json_ok(&["step", "rm", utail, "1", "--json"]);
    assert_eq!(s3["playbook"]["steps"].as_array().unwrap().len(), 0);

    // 3. Filter via `vb list --bucket untimed --effort long --search 调研`
    let filtered = env.run_json_ok(&[
        "list",
        "--bucket",
        "untimed",
        "--effort",
        "long",
        "--search",
        "调研",
        "--json",
        "--compact",
    ]);
    assert_eq!(filtered.as_array().unwrap().len(), 1);

    // 4. Daily tasks sorted by rollover-relative offset across midnight
    env.run_json_ok(&["add", "睡前复盘", "--daily", "--start", "00:30", "--json"]);
    env.run_json_ok(&["add", "晨间听力", "--daily", "--start", "08:00", "--json"]);
    env.run_json_ok(&["add", "多喝水", "--daily", "--json"]);
    let dailies = env.run_json_ok(&["daily", "--json"]);
    let titles: Vec<&str> = dailies
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["item"]["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, vec!["晨间听力", "睡前复盘", "多喝水"]);

    // 5. Fleeting ideas full CRUD + promote to time-bounded todo
    let idea = env.run_json_ok(&[
        "--agent",
        "codex",
        "idea",
        "add",
        "给工作台加一个静默灵感快捷键",
        "--tag",
        "ux",
        "--pin",
        "--json",
    ]);
    let iid = idea["id"].as_str().unwrap();
    let itail = &iid[iid.len() - 8..];
    let ideas = env.run_json_ok(&["idea", "list", "--search", "快捷键", "--json"]);
    assert_eq!(ideas.as_array().unwrap().len(), 1);
    let promoted = env.run_json_ok(&["idea", "promote", itail, "--due", "+12h", "--json"]);
    assert_eq!(promoted["time_kind"], "todo");
    assert!(promoted["due_at"].as_i64().is_some());
    assert!(env.run_json_ok(&["idea", "list", "--json"]).as_array().unwrap().is_empty());

    // 6. Config get & set (rollover hour + close action)
    let cfg = env.run_json_ok(&[
        "config",
        "set",
        "--rollover-hour",
        "4",
        "--close-action",
        "pet",
        "--json",
    ]);
    assert_eq!(cfg["rollover_hour"], 4);
    assert_eq!(cfg["close_action"], "pet");

    // 7. Pure non-blocking `vb notify` returns immediately (<1s) with zero DB persistence
    let started = std::time::Instant::now();
    let note = env.run_json_ok(&[
        "--agent",
        "claude-code",
        "notify",
        "全量测试跑完了，请回终端确认",
        "--title",
        "需要你确认",
        "--level",
        "warn",
        "--json",
    ]);
    assert!(started.elapsed() < std::time::Duration::from_secs(2));
    assert_eq!(note["delivered"], false);
    assert_eq!(note["notice"]["title"], "需要你确认");
    assert_eq!(note["notice"]["level"], "warn");
    // Verify zero signals or pseudo-modules persisted in DB
    let st = vetrobox_core::Store::open_dir(&env.data_dir).unwrap();
    assert!(st.list_signals(vetrobox_core::time_util::now_ms(), true).unwrap().is_empty());
    assert!(st.list_modules(true).unwrap().is_empty());
}

#[test]
fn cli_e2e_rejects_malformed_inputs_and_supports_edit_undo_chain() {
    let env = IsolatedEnv::new("adversarial-undo");

    let assert_json_err = |args: &[&str]| {
        let out = env.run(args);
        assert!(
            !out.status.success(),
            "expected non-zero exit for args {:?}, got stdout={}",
            args,
            String::from_utf8_lossy(&out.stdout)
        );
        let stdout = String::from_utf8_lossy(&out.stdout);
        let v: Value = serde_json::from_str(stdout.trim()).unwrap_or_else(|e| {
            panic!("expected JSON error envelope for {:?}, got '{}': {e}", args, stdout)
        });
        assert_eq!(v["ok"], false, "expected ok=false for {:?}", args);
        assert!(
            !v["error"].as_str().unwrap_or("").is_empty(),
            "expected non-empty error message for {:?}",
            args
        );
    };

    // 1. Reject every invalid task/config/idea command cleanly with structured JSON error
    assert_json_err(&["add", "缺截止待办", "--kind", "todo", "--json"]);
    assert_json_err(&[
        "add",
        "时间倒挂待办",
        "--kind",
        "todo",
        "--start",
        "2026-12-20 18:00",
        "--due",
        "2026-12-20 12:00",
        "--json",
    ]);
    assert_json_err(&["add", "非法精力值", "--kind", "untimed", "--effort", "mega", "--json"]);
    assert_json_err(&["config", "set", "--rollover-hour", "25", "--json"]);
    assert_json_err(&["config", "set", "--close-action", "explode", "--json"]);
    assert_json_err(&["idea", "add", "   ", "--json"]);

    // 2. Create valid todo, reject bad step index, convert todo -> untimed via edit --clear-due, then undo!
    let created = env.run_json_ok(&[
        "add",
        "可回滚待办",
        "--kind",
        "todo",
        "--due",
        "+8h",
        "--step",
        "第一步",
        "--json",
    ]);
    let id = created["id"].as_str().unwrap();
    let tail = &id[id.len() - 8..];

    assert_json_err(&["step", "done", tail, "99", "--json"]);

    let converted = env.run_json_ok(&[
        "edit",
        tail,
        "--kind",
        "untimed",
        "--clear-due",
        "--effort",
        "long",
        "--json",
    ]);
    assert_eq!(converted["time_kind"], "untimed");
    assert_eq!(converted["effort"], "long");
    assert!(converted["due_at"].is_null());

    // Undo brings it straight back to time-bounded todo with original deadline
    env.run_json_ok(&["undo", "--json"]);
    let restored = env.run_json_ok(&["show", tail, "--json"]);
    assert_eq!(restored["time_kind"], "todo");
    assert!(restored["due_at"].as_i64().is_some());
}

#[test]
fn cli_v22_parallel_focus_agents_pet_reminder_and_phrase_full_e2e_with_error_envelopes() {
    let env = IsolatedEnv::new("v22-full");

    let assert_json_err = |args: &[&str]| {
        let out = env.run(args);
        assert!(
            !out.status.success(),
            "expected non-zero exit for {:?}, got stdout={}",
            args,
            String::from_utf8_lossy(&out.stdout)
        );
        let stdout = String::from_utf8_lossy(&out.stdout);
        let v: Value = serde_json::from_str(stdout.trim()).unwrap_or_else(|e| {
            panic!("expected JSON error envelope for {:?}, got '{}': {e}", args, stdout)
        });
        assert_eq!(v["ok"], false, "expected ok=false for {:?}", args);
        assert!(!v["error"].as_str().unwrap_or("").is_empty());
    };

    // 1. Unified Agent Registry (`vb agents`) & write-path normalization + raw audit retention
    let agents = env.run_json_ok(&["agents", "--json"]);
    let agents_arr = agents.as_array().unwrap();
    assert_eq!(agents_arr.len(), 45);
    assert!(agents_arr.iter().any(|a| a["slug"] == "codex" && a["name"] == "Codex"));
    assert!(agents_arr.iter().any(|a| a["slug"] == "dsh" && a["short_label"] == "DSH"));
    assert!(agents_arr.iter().any(|a| a["slug"] == "mira" && a["skill_mode"] == "orchestrator"));

    let resolved = env.run_json_ok(&["agents", "--resolve", "deepseek-r1", "--json"]);
    assert_eq!(resolved["slug"], "dsh");
    assert_eq!(resolved["known"], true);

    let created_a = env.run_json_ok(&[
        "--agent",
        "Claude-3.7-Sonnet",
        "add",
        "并行专注甲",
        "--kind",
        "untimed",
        "--json",
    ]);
    assert_eq!(created_a["source"]["agent"], "claude-code");
    let id_a = created_a["id"].as_str().unwrap();

    let created_b = env.run_json_ok(&[
        "--agent",
        "gpt-5",
        "add",
        "并行专注乙",
        "--kind",
        "untimed",
        "--json",
    ]);
    assert_eq!(created_b["source"]["agent"], "codex");
    let id_b = created_b["id"].as_str().unwrap();

    let audits = env.run_json_ok(&["audit", "--limit", "10", "--json"]);
    assert!(audits
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["entity_id"] == id_a && e["actor"] == "Claude-3.7-Sonnet"));

    // 2. Parallel focus timer (`vb focus start|list|pause|resume|stop` + auto-settle on done)
    let f_a = env.run_json_ok(&["focus", "start", id_a, "--json"]);
    let f_a_dup = env.run_json_ok(&["focus", "start", id_a, "--json"]);
    assert_eq!(f_a["id"], f_a_dup["id"], "starting same item twice must be idempotent");
    let f_b = env.run_json_ok(&["focus", "start", id_b, "--mode", "pomodoro", "--minutes", "25", "--json"]);
    let sid_a = f_a["id"].as_str().unwrap();
    let sid_b = f_b["id"].as_str().unwrap();

    let active_list = env.run_json_ok(&["focus", "list", "--json"]);
    assert_eq!(active_list.as_array().unwrap().len(), 2);

    let paused_a = env.run_json_ok(&["focus", "pause", sid_a, "--json"]);
    assert!(paused_a["paused_at"].as_i64().is_some());
    let resumed_a = env.run_json_ok(&["focus", "resume", sid_a, "--json"]);
    assert!(resumed_a["paused_at"].is_null());

    // Stop B by session id, auto-settle A via `vb done`
    let stopped_b = env.run_json_ok(&["focus", "stop", sid_b, "--completed", "--json"]);
    assert!(stopped_b["ended_at"].as_i64().is_some());
    assert_eq!(env.run_json_ok(&["focus", "list", "--json"]).as_array().unwrap().len(), 1);
    env.run_json_ok(&["done", id_a, "--note", "自动结算测试", "--json"]);
    assert_eq!(env.run_json_ok(&["focus", "list", "--json"]).as_array().unwrap().len(), 0);
    assert_json_err(&["focus", "pause", "nonexistent-session", "--json"]);

    // 3. `vb pet say` & `vb pet random`
    let say_ok = env.run_json_ok(&[
        "--agent",
        "deepseek",
        "pet",
        "say",
        "编译全绿啦",
        "--mood",
        "pout",
        "--title",
        "好消息",
        "--level",
        "warn",
        "--json",
    ]);
    assert_eq!(say_ok["notice"]["agent"], "dsh");
    assert_eq!(say_ok["notice"]["mood"], "pout");
    // Custom states (`celebrate`, `coffee`) are now allowed; malformed keys must still fail
    let say_custom = env.run_json_ok(&[
        "pet",
        "say",
        "庆祝构建全绿",
        "--mood",
        "celebrate",
        "--json",
    ]);
    assert_eq!(say_custom["notice"]["mood"], "celebrate");
    assert_json_err(&["pet", "say", "坏情绪", "--mood", "../bad mood!", "--json"]);
    assert_json_err(&["pet", "say", "   ", "--json"]);

    let rand_ok = env.run_json_ok(&[
        "pet",
        "random",
        "--category",
        "poke",
        "--persona",
        "demo-cat",
        "--json",
    ]);
    assert_eq!(rand_ok["persona_id"], "demo-cat");
    assert!(!rand_ok["rendered"].as_str().unwrap_or("").is_empty());
    assert_json_err(&["pet", "random", "--category", "no_such_cat", "--json"]);

    // 4. `vb reminder list|set|test|reset`
    let rem_list = env.run_json_ok(&["reminder", "list", "--json"]);
    assert_eq!(rem_list["rules"].as_array().unwrap().len(), 14);

    let g_set = env.run_json_ok(&[
        "reminder",
        "set",
        "--intensity",
        "lively",
        "--quiet-start",
        "23:30",
        "--quiet-end",
        "07:30",
        "--pause",
        "true",
        "--json",
    ]);
    assert_eq!(g_set["intensity"], "lively");
    assert_eq!(g_set["paused_all"], true);

    let r_set = env.run_json_ok(&[
        "reminder",
        "set",
        "before_due",
        "--threshold-min",
        "20",
        "--cooldown",
        "10",
        "--daily-cap",
        "15",
        "--json",
    ]);
    assert_eq!(r_set["threshold_min"], 20);
    assert_eq!(r_set["cooldown_min"], 10);

    let r_test = env.run_json_ok(&["reminder", "test", "before_due", "--persona", "demo-fox", "--json"]);
    assert_eq!(r_test["reminder"]["rule_id"], "before_due");
    assert_eq!(r_test["reminder"]["is_test"], true);

    assert_json_err(&["reminder", "set", "--quiet-start", "25:99", "--json"]);
    assert_json_err(&["reminder", "set", "before_due", "--priority", "9", "--json"]);
    assert_json_err(&["reminder", "set", "unknown_rule", "--enabled", "false", "--json"]);
    assert_json_err(&["reminder", "test", "unknown_rule", "--json"]);

    // 5. `vb phrase list|add|edit|rm|reset` (enforces conditional vs general permissions!)
    let ph_list = env.run_json_ok(&[
        "phrase",
        "list",
        "--persona",
        "demo-cat",
        "--category",
        "before_due",
        "--json",
    ]);
    assert!(!ph_list["phrases"].as_array().unwrap().is_empty());

    // Conditional rule MUST reject add & rm & missing required var!
    assert_json_err(&[
        "phrase",
        "add",
        "--persona",
        "demo-cat",
        "--category",
        "before_due",
        "「{title}」不能新增",
        "--json",
    ]);
    assert_json_err(&["phrase", "rm", "demo-cat:before_due:1", "--json"]);
    assert_json_err(&[
        "phrase",
        "edit",
        "demo-cat:before_due:1",
        "漏了标题变量 {minutes}",
        "--json",
    ]);

    // Conditional rule edit & general category add/edit/rm/reset succeed
    let ph_edit = env.run_json_ok(&[
        "phrase",
        "edit",
        "demo-cat:before_due:1",
        "快看「{title}」，还剩 {minutes} 分！",
        "--json",
    ]);
    assert_eq!(ph_edit["is_modified"], true);

    let ph_add = env.run_json_ok(&[
        "phrase",
        "add",
        "--persona",
        "demo-cat",
        "--category",
        "idle_chatter",
        "--mood",
        "coffee",
        "去倒杯水歇一会",
        "--json",
    ]);
    assert_eq!(ph_add["mood"], "coffee");
    let added_id = ph_add["id"].as_str().unwrap();
    let ph_rm = env.run_json_ok(&["phrase", "rm", added_id, "--json"]);
    assert_eq!(ph_rm["deleted"], true);

    let ph_reset = env.run_json_ok(&["phrase", "reset", "--persona", "demo-cat", "--json"]);
    assert!(ph_reset["restored"].as_u64().unwrap() >= 1);
}

#[test]
fn cli_e2e_vetropack_v2_full_ai_authoring_lifecycle_init_validate_install_export_rm() {
    let env = IsolatedEnv::new("pack-v2-e2e");
    let work = env.root.join("work");
    std::fs::create_dir_all(&work).unwrap();

    // 1. `vb pack init` scaffolds valid v2 structure
    let init_res = env.run_json_ok(&[
        "pack",
        "init",
        "orange-cat",
        "--name",
        "橘总",
        "--subtitle",
        "毒舌橘猫",
        "--accent",
        "#F59E0B",
        "--dir",
        work.to_str().unwrap(),
        "--json",
    ]);
    let pack_dir = PathBuf::from(init_res["dir"].as_str().unwrap());
    assert!(pack_dir.join("pack.json").is_file());
    assert!(pack_dir.join("phrases.json").is_file());

    // Add idle + custom coffee images and extend pack.json & phrases.json
    std::fs::write(pack_dir.join("chibi_idle.png"), b"\x89PNG\r\n\x1a\nidle").unwrap();
    std::fs::write(pack_dir.join("chibi_coffee.png"), b"\x89PNG\r\n\x1a\ncoffee").unwrap();
    let mut cfg: Value =
        serde_json::from_str(&std::fs::read_to_string(pack_dir.join("pack.json")).unwrap())
            .unwrap();
    cfg["states"]["coffee"] = serde_json::json!({
        "label": "端咖啡",
        "image": "chibi_coffee.png",
        "fallback": "idle"
    });
    cfg["event_moods"]["focus_too_long"] = serde_json::json!("coffee");
    std::fs::write(
        pack_dir.join("pack.json"),
        serde_json::to_string_pretty(&cfg).unwrap(),
    )
    .unwrap();
    std::fs::write(
        pack_dir.join("phrases.json"),
        serde_json::json!({
            "schema_version": 2,
            "categories": {
                "idle_chatter": [
                    { "id": "1", "text": "端起美式看看今天的待办吧。", "mood": "coffee" }
                ]
            }
        })
        .to_string(),
    )
    .unwrap();

    // 2. `vb pack validate --strict` passes with custom state detected
    let val = env.run_json_ok(&[
        "pack",
        "validate",
        pack_dir.to_str().unwrap(),
        "--strict",
        "--json",
    ]);
    assert_eq!(val["ok"], true);
    assert_eq!(val["summary"]["custom_state_keys"], serde_json::json!(["coffee"]));

    // 3. `vb pack install --activate` installs atomically and activates
    let inst = env.run_json_ok(&[
        "pack",
        "install",
        pack_dir.to_str().unwrap(),
        "--activate",
        "--json",
    ]);
    assert_eq!(inst["activated"], true);
    assert_eq!(inst["installed"]["id"], "orange-cat");

    // 4. `vb pack list` & `vb pack show` expose full v2 metadata
    let list = env.run_json_ok(&["pack", "list", "--json"]);
    assert_eq!(list["active_pack_id"], "orange-cat");
    assert!(list["packs"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["id"] == "orange-cat" && p["active"] == true && p["has_phrases"] == true));

    let shown = env.run_json_ok(&["pack", "show", "orange-cat", "--json"]);
    assert_eq!(shown["manifest"]["id"], "orange-cat");
    assert_eq!(shown["manifest"]["event_moods"]["focus_too_long"], "coffee");

    // 5. Phrases reflect Layer 1 pack phrases.json + custom mood `coffee`
    let ph = env.run_json_ok(&[
        "phrase",
        "list",
        "--persona",
        "orange-cat",
        "--category",
        "idle_chatter",
        "--json",
    ]);
    let arr = ph["phrases"].as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["source"], "pack");
    assert_eq!(arr[0]["mood"], "coffee");

    // 6. `vb pack export` creates a clean shareable ZIP that passes `vb pack validate --strict`
    let out_zip = work.join("orange-cat-v2.zip");
    let exp = env.run_json_ok(&[
        "pack",
        "export",
        "orange-cat",
        "--out",
        out_zip.to_str().unwrap(),
        "--json",
    ]);
    assert!(exp["file_count"].as_u64().unwrap() >= 4);
    let val_zip = env.run_json_ok(&[
        "pack",
        "validate",
        out_zip.to_str().unwrap(),
        "--strict",
        "--json",
    ]);
    assert_eq!(val_zip["ok"], true);

    // 7. `vb pack rm` removes pack and falls back active_pack_id to default-prism
    let rm = env.run_json_ok(&["pack", "rm", "orange-cat", "--json"]);
    assert_eq!(rm["removed"], true);
    let list_after = env.run_json_ok(&["pack", "list", "--json"]);
    assert_eq!(list_after["active_pack_id"], "default-prism");
}

#[test]
fn cli_native_vb_alias_preserves_pipes_ampersands_env_vars_urls_and_cjk_across_shells() {
    let env = IsolatedEnv::new("vb-native-alias");
    let bin_dir = env.root.join("bin");
    std::fs::create_dir_all(&bin_dir).unwrap();

    let src_exe = Path::new(IsolatedEnv::bin_path());
    let main_name = if cfg!(windows) { "vetrobox.exe" } else { "vetrobox" };
    let alias_name = if cfg!(windows) { "vb.exe" } else { "vb" };
    let dst_main = bin_dir.join(main_name);
    let dst_alias = bin_dir.join(alias_name);

    std::fs::copy(src_exe, &dst_main).unwrap();
    #[cfg(windows)]
    {
        if std::fs::hard_link(&dst_main, &dst_alias).is_err() {
            std::fs::copy(&dst_main, &dst_alias).unwrap();
        }
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(main_name, &dst_alias).unwrap();
    }

    let orig_path = std::env::var_os("PATH").unwrap_or_default();
    let sep = if cfg!(windows) { ";" } else { ":" };
    let test_path = format!("{}{}{}", bin_dir.display(), sep, orig_path.to_string_lossy());

    // Register a linked test module so `vb signal push --action "查看详情|navigate_module"` runs end-to-end
    let mod_dir = env.root.join("demo-mod");
    env.run_json_ok(&[
        "mod",
        "init",
        "--id",
        "demo",
        "--name",
        "Demo",
        mod_dir.to_str().unwrap(),
        "--json",
    ]);
    env.run_json_ok(&[
        "mod",
        "link",
        mod_dir.join("module.json").to_str().unwrap(),
        "--json",
    ]);

    #[cfg(windows)]
    {
        // Prefer pwsh if present, and ALWAYS test Windows PowerShell 5.1 (`powershell.exe`) as well
        let mut shells: Vec<(&str, Vec<&str>)> = vec![(
            "powershell.exe",
            vec!["-NoProfile", "-NonInteractive", "-Command"],
        )];
        if Command::new("pwsh").arg("--version").output().is_ok() {
            shells.push(("pwsh", vec!["-NoProfile", "-NonInteractive", "-Command"]));
        }

        for (shell_bin, prefix_args) in shells {
            // 1. `vb add` with unspaced `|`, `&`, `%USERNAME%`, `%LOCALAPPDATA%`, `>`, `^`, CJK, bare URL with `|`
            //    Force UTF-8 output encoding so Windows PowerShell 5.1 captures CJK JSON cleanly.
            let ps_add = concat!(
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ",
                "vb --agent opencode add '测试管道与中文' ",
                "--link 'Docs|https://example.com/a?x=1&y=2' ",
                "--link '中文文档|https://example.com/%E4%B8%AD%E6%96%87?a=1&b=2' ",
                "--link 'https://fonts.googleapis.com/css?family=Inter|Roboto' ",
                "--snippet 'Env|echo %USERNAME% %LOCALAPPDATA% & dir > NUL ^ ok' ",
                "--snippet 'NoSpace|foo|bar&baz' ",
                "--json"
            );
            let mut cmd = Command::new(shell_bin);
            cmd.args(&prefix_args)
                .arg(ps_add)
                .env("PATH", &test_path)
                .env("VETROBOX_DATA_DIR", &env.data_dir)
                .env("USERPROFILE", &env.home_dir)
                .env("HOME", &env.home_dir);
            let out = cmd.output().expect("spawn PowerShell");
            let stdout = String::from_utf8_lossy(&out.stdout);
            let stderr = String::from_utf8_lossy(&out.stderr);
            assert!(
                out.status.success(),
                "{shell_bin} `vb add` failed (code={:?})\nstdout={stdout}\nstderr={stderr}",
                out.status.code()
            );
            let parsed: Value = serde_json::from_str(stdout.trim())
                .unwrap_or_else(|e| panic!("{shell_bin} non-JSON stdout: {stdout} ({e})"));
            assert_eq!(parsed["ok"], true);
            let item = &parsed["data"];
            assert_eq!(item["title"], "测试管道与中文");
            let links = item["playbook"]["links"].as_array().unwrap();
            assert_eq!(links.len(), 3);
            assert_eq!(links[0]["label"], "Docs");
            assert_eq!(links[0]["url"], "https://example.com/a?x=1&y=2");
            assert_eq!(links[1]["label"], "中文文档");
            assert_eq!(links[1]["url"], "https://example.com/%E4%B8%AD%E6%96%87?a=1&b=2");
            assert_eq!(
                links[2]["url"],
                "https://fonts.googleapis.com/css?family=Inter|Roboto"
            );

            let snippets = item["playbook"]["copy_snippets"].as_array().unwrap();
            assert_eq!(snippets.len(), 2);
            assert_eq!(snippets[0]["label"], "Env");
            // CRITICAL: `%USERNAME%` & `%LOCALAPPDATA%` MUST stay literal, never expanded by cmd.exe!
            assert_eq!(
                snippets[0]["content"],
                "echo %USERNAME% %LOCALAPPDATA% & dir > NUL ^ ok"
            );
            assert_eq!(snippets[1]["label"], "NoSpace");
            assert_eq!(snippets[1]["content"], "foo|bar&baz");

            // Verify persisted DB via `vb show`
            let id = item["id"].as_str().unwrap();
            let tail = &id[id.len() - 8..];
            let shown = env.run_json_ok(&["show", tail, "--json"]);
            assert_eq!(
                shown["playbook"]["links"][0]["url"],
                "https://example.com/a?x=1&y=2"
            );
            assert_eq!(
                shown["playbook"]["copy_snippets"][0]["content"],
                "echo %USERNAME% %LOCALAPPDATA% & dir > NUL ^ ok"
            );

            // 2. `vb signal push --action "查看详情|navigate_module"` (also uses unspaced `|`)
            let ps_sig = concat!(
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ",
                "vb signal push --module demo --title '信号|测试' --action '查看详情|navigate_module' --json"
            );
            let out_sig = Command::new(shell_bin)
                .args(&prefix_args)
                .arg(ps_sig)
                .env("PATH", &test_path)
                .env("VETROBOX_DATA_DIR", &env.data_dir)
                .env("USERPROFILE", &env.home_dir)
                .env("HOME", &env.home_dir)
                .output()
                .expect("spawn PowerShell for signal push");
            let sig_out = String::from_utf8_lossy(&out_sig.stdout);
            let sig_err = String::from_utf8_lossy(&out_sig.stderr);
            assert!(
                out_sig.status.success(),
                "{shell_bin} `vb signal push --action` failed: stdout={sig_out} stderr={sig_err}"
            );
            let sig_json: Value = serde_json::from_str(sig_out.trim()).unwrap();
            assert_eq!(sig_json["ok"], true);
            assert_eq!(sig_json["data"]["title"], "信号|测试");
            assert_eq!(sig_json["data"]["actions"][0]["label"], "查看详情");
            assert_eq!(sig_json["data"]["actions"][0]["type"], "navigate_module");
        }

        // 3. Also verify `cmd.exe` invoking native `vb.exe` with quoted `|` / `&` / CJK
        use std::os::windows::process::CommandExt;
        let cmd_out = Command::new("cmd.exe")
            .arg("/d")
            .arg("/c")
            .raw_arg(r#"vb --agent opencode add "cmd-native" --link "Docs|https://example.com/a?x=1&y=2" --json"#)
            .env("PATH", &test_path)
            .env("VETROBOX_DATA_DIR", &env.data_dir)
            .env("USERPROFILE", &env.home_dir)
            .env("HOME", &env.home_dir)
            .output()
            .expect("spawn cmd.exe");
        let cmd_stdout = String::from_utf8_lossy(&cmd_out.stdout);
        assert!(
            cmd_out.status.success(),
            "cmd.exe native vb failed: stdout={cmd_stdout} stderr={}",
            String::from_utf8_lossy(&cmd_out.stderr)
        );
        let cmd_json: Value = serde_json::from_str(cmd_stdout.trim()).unwrap();
        assert_eq!(cmd_json["ok"], true);
        assert_eq!(
            cmd_json["data"]["playbook"]["links"][0]["url"],
            "https://example.com/a?x=1&y=2"
        );
    }

    #[cfg(not(windows))]
    {
        let out = Command::new(&dst_alias)
            .args([
                "--agent",
                "opencode",
                "add",
                "测试管道与中文",
                "--link",
                "Docs|https://example.com/a?x=1&y=2",
                "--snippet",
                "Env|echo %USERNAME% & dir > /dev/null",
                "--json",
            ])
            .env("PATH", &test_path)
            .env("VETROBOX_DATA_DIR", &env.data_dir)
            .env("HOME", &env.home_dir)
            .output()
            .expect("spawn vb alias");
        assert!(out.status.success());
        let parsed: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["data"]["playbook"]["links"][0]["url"], "https://example.com/a?x=1&y=2");
    }
}
