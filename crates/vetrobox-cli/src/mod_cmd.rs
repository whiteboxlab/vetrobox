use crate::{Envelope, ModCmd};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration as StdDuration;
use vetrobox_core::skill_sync;
use vetrobox_core::*;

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
                launch: None,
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
                launch: None,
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

pub fn parse_dynamic_kv_args(tokens: &[String]) -> Result<(serde_json::Map<String, serde_json::Value>, bool)> {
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

pub fn handle_mod_cmd(cmd: ModCmd, store: &mut Store, data_dir: &Path, as_json: bool) -> Result<()> {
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

