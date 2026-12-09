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
    let codex_skill = env.install_fake_ai_skill(".codex/skills/vetrobox/SKILL.md", custom);
    // Create `.cursor` dir WITHOUT installing skill -> must stay untouched
    std::fs::create_dir_all(env.home_dir.join(".cursor")).unwrap();

    let hello_s = hello_module_manifest().to_string_lossy().to_string();
    let linked = env.run_json_ok(&["mod", "link", &hello_s, "--json"]);
    let synced: Vec<String> = linked["synced_clients"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert!(synced.contains(&"claude".to_string()));
    assert!(synced.contains(&"codex".to_string()));
    assert!(!synced.contains(&"cursor".to_string()));
    assert!(!env.home_dir.join(".cursor/skills/vetrobox/SKILL.md").exists());

    for p in [&claude_skill, &codex_skill] {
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
        "--kind",
        "inbox",
        "--priority",
        "high",
        "--step",
        "运行压测",
        "--json",
    ]);
    let id = created["id"].as_str().unwrap();

    let done = env.run_json_ok(&["done", &id[..8], "--note", "69/69 单测全绿", "--json"]);
    assert_eq!(done["status"], "completed");
    assert_eq!(done["completion_note"], "69/69 单测全绿");

    let shown = env.run_json_ok(&["show", &id[..8], "--json"]);
    assert_eq!(shown["completion_note"], "69/69 单测全绿");

    env.run_json_ok(&["undo", "--json"]);
    let reopened = env.run_json_ok(&["show", &id[..8], "--json"]);
    assert_eq!(reopened["status"], "pending");
}

#[test]
fn cli_e2e_signal_ask_wakes_immediately_on_approve_and_reject_across_processes() {
    let env = IsolatedEnv::new("ask-resume");
    let data_dir_for_thread = env.data_dir.clone();
    let home_dir_for_thread = env.home_dir.clone();

    // Thread A: Real `vetrobox.exe signal ask` waiting for human click (zero pre-linked module!)
    let waiter = std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let out = Command::new(IsolatedEnv::bin_path())
            .args([
                "--agent",
                "claude-code",
                "signal",
                "ask",
                "--title",
                "是否推送 3 个提交到远端？",
                "--summary",
                "全部测试已通过",
                "--timeout",
                "6",
                "--poll-ms",
                "30",
                "--wait-offline",
                "--json",
            ])
            .env("VETROBOX_DATA_DIR", &data_dir_for_thread)
            .env("USERPROFILE", &home_dir_for_thread)
            .env("HOME", &home_dir_for_thread)
            .output()
            .expect("failed to run signal ask");
        (out, started.elapsed())
    });

    // Main thread simulates Desktop Pet user clicking「确认放行」once the signal lands in SQLite WAL
    let mut target_sig_id = None;
    for _ in 0..80 {
        if let Ok(st) = vetrobox_core::Store::open_dir(&env.data_dir) {
            if let Ok(list) = st.list_signals(vetrobox_core::time_util::now_ms(), false) {
                if let Some(found) = list.into_iter().find(|s| s.module_id == "agent-gate") {
                    target_sig_id = Some(found.id);
                    break;
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    let sig_id = target_sig_id.expect("expected signal ask to create agent-gate signal in SQLite");

    // Simulate user clicking approve via second compiled CLI process (`vb signal act`)
    let acted = env.run_json_ok(&[
        "signal",
        "act",
        &sig_id[..8],
        "--type",
        "enqueue",
        "--action-id",
        "approve",
        "--json",
    ]);
    assert_eq!(acted["signal"]["status"], "resolved");

    let (ask_out, elapsed) = waiter.join().unwrap();
    assert!(
        ask_out.status.success(),
        "signal ask failed: stdout={} stderr={}",
        String::from_utf8_lossy(&ask_out.stdout),
        String::from_utf8_lossy(&ask_out.stderr)
    );
    let parsed: Value = serde_json::from_slice(&ask_out.stdout).unwrap();
    assert_eq!(parsed["ok"], true);
    assert_eq!(parsed["data"]["state"], "resolved");
    assert_eq!(parsed["data"]["approved"], true);
    assert_eq!(parsed["data"]["action_id"], "approve");
    assert_eq!(parsed["data"]["label"], "确认放行");
    assert!(
        elapsed < std::time::Duration::from_secs(3),
        "expected fast wakeup, took {:?}",
        elapsed
    );

    // Timeout with `--fail-on-timeout` exits 124 cleanly AND preserves unread signal in DB
    let to_out = env.run(&[
        "signal",
        "ask",
        "--title",
        "超时保留信号测试",
        "--timeout",
        "0",
        "--fail-on-timeout",
        "--json",
    ]);
    assert_eq!(to_out.status.code(), Some(124));
    let to_json: Value = serde_json::from_slice(&to_out.stdout).unwrap();
    assert_eq!(to_json["data"]["state"], "timeout");
    assert_eq!(to_json["data"]["approved"], false);
    let kept_id = to_json["data"]["signal_id"].as_str().unwrap();

    // Later async rejection via `vb signal act` + instant `vb signal wait` returns approved=false
    env.run_json_ok(&[
        "signal",
        "act",
        kept_id,
        "--type",
        "dismiss",
        "--action-id",
        "reject",
        "--json",
    ]);
    let waited = env.run_json_ok(&["signal", "wait", kept_id, "--timeout", "1", "--json"]);
    assert_eq!(waited["state"], "resolved");
    assert_eq!(waited["approved"], false);
    assert_eq!(waited["label"], "暂不执行");
}

#[test]
fn cli_e2e_signal_ask_returns_host_offline_immediately_when_desktop_not_running() {
    let env = IsolatedEnv::new("ask-offline");
    let started = std::time::Instant::now();
    // Even with --timeout 300, when VetroBox desktop isn't running it must return host_offline immediately!
    let data = env.run_json_ok(&[
        "--agent",
        "grok-build",
        "signal",
        "ask",
        "--title",
        "桌面端离线快返测试",
        "--timeout",
        "300",
        "--json",
    ]);
    let elapsed = started.elapsed();
    assert_eq!(data["state"], "host_offline");
    assert_eq!(data["approved"], false);
    assert!(
        elapsed < std::time::Duration::from_secs(2),
        "expected instant host_offline return, took {:?}",
        elapsed
    );

    // Signal MUST stay safely persisted as unread in SQLite so the user sees it upon next launch
    let sig_id = data["signal_id"].as_str().unwrap();
    let st = vetrobox_core::Store::open_dir(&env.data_dir).unwrap();
    let stored = st.get_signal(sig_id).unwrap();
    assert_eq!(stored.status, vetrobox_core::models::SignalStatus::Unread);
    assert_eq!(stored.title, "桌面端离线快返测试");
}
