use clap::Subcommand;
use serde::Serialize;
use std::path::{Path, PathBuf};
use vetrobox_core::*;

#[derive(Serialize)]
struct Envelope<T: Serialize> {
    ok: bool,
    data: T,
}

#[derive(Subcommand)]
pub(crate) enum PackCmd {
    /// Print local VetroPack installation directory path
    Path,
    /// List installed character packs (including built-in default-prism)
    List,
    /// Show full resolved manifest, states, event_moods, and phrase coverage for a pack
    Show { id: String },
    /// Scaffold a clean VetroPack v2 starter directory (`pack.json` + 19-category `phrases.json`)
    Init {
        id: String,
        #[arg(long)]
        name: String,
        #[arg(long)]
        subtitle: Option<String>,
        #[arg(long)]
        accent: Option<String>,
        #[arg(long)]
        dir: Option<PathBuf>,
    },
    /// Validate a VetroPack directory or `.zip` archive (machine-readable JSON for AI self-healing)
    Validate {
        path: PathBuf,
        /// Treat warnings as errors
        #[arg(long)]
        strict: bool,
    },
    /// Validate and atomically install a VetroPack directory or `.zip`, hot-reloading running GUI
    Install {
        path: PathBuf,
        /// Immediately switch VetroBox active character to this pack after installation
        #[arg(long)]
        activate: bool,
    },
    /// Switch active VetroBox character pack and notify running GUI
    Use { id: String },
    /// Export an installed character pack into a clean shareable `.zip`
    Export {
        id: String,
        #[arg(long)]
        out: PathBuf,
    },
    /// Remove an installed local character pack (cannot remove default-prism)
    Rm { id: String },
}

pub(crate) fn handle_pack_cmd(
    store: &mut Store,
    data_dir: &Path,
    agent: &str,
    as_json: bool,
    cmd: PackCmd,
) -> Result<()> {
    let packs_root = store.packs_dir();
    match cmd {
        PackCmd::Path => {
            let _ = std::fs::create_dir_all(&packs_root);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "packs_dir": packs_root.display().to_string() }),
                    })?
                );
            } else {
                println!("{}", packs_root.display());
            }
        }
        PackCmd::List => {
            let active_id = store
                .get_settings()
                .map(|s| s.active_pack_id)
                .unwrap_or_else(|_| DEFAULT_PERSONA_ID.to_string());
            let installed = load_installed_packs(&packs_root);
            let mut rows: Vec<serde_json::Value> = vec![serde_json::json!({
                "id": DEFAULT_PERSONA_ID,
                "name": "光学棱镜",
                "subtitle": "内置几何极简默认形象",
                "schema_version": 2,
                "builtin": true,
                "active": active_id == DEFAULT_PERSONA_ID,
                "states": ["idle", "focus", "remind", "pout", "sleep"],
                "custom_states": [],
                "backgrounds": 0,
                "has_phrases": true,
                "phrase_count": default_phrase_schema()
                    .phrases
                    .get(DEFAULT_PERSONA_ID)
                    .map(|m| m.values().map(Vec::len).sum::<usize>())
                    .unwrap_or(0),
                "root_dir": null,
            })];
            let core_keys = ["idle", "focus", "remind", "pout", "sleep"];
            for p in installed {
                let state_keys: Vec<String> = p.states.keys().cloned().collect();
                let custom_keys: Vec<String> = state_keys
                    .iter()
                    .filter(|k| !core_keys.contains(&k.as_str()))
                    .cloned()
                    .collect();
                rows.push(serde_json::json!({
                    "id": p.id,
                    "name": p.name,
                    "subtitle": p.subtitle,
                    "schema_version": p.schema_version,
                    "builtin": false,
                    "active": active_id == p.id,
                    "states": state_keys,
                    "custom_states": custom_keys,
                    "backgrounds": p.backgrounds.len(),
                    "has_phrases": p.has_phrases,
                    "phrase_count": p.phrase_count,
                    "root_dir": p.root_dir,
                }));
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({
                            "packs_dir": packs_root.display().to_string(),
                            "active_pack_id": active_id,
                            "packs": rows,
                        }),
                    })?
                );
            } else {
                println!("角色包目录：{}", packs_root.display());
                for r in &rows {
                    let active_mark = if r["active"].as_bool().unwrap_or(false) {
                        "*"
                    } else {
                        " "
                    };
                    println!(
                        "{active_mark} {:<16} {:<12} v{}  states={}  phrases={}",
                        r["id"].as_str().unwrap_or(""),
                        r["name"].as_str().unwrap_or(""),
                        r["schema_version"].as_u64().unwrap_or(1),
                        r["states"].as_array().map(Vec::len).unwrap_or(0),
                        r["phrase_count"].as_u64().unwrap_or(0),
                    );
                }
            }
        }
        PackCmd::Show { id } => {
            let clean = id.trim();
            if clean == DEFAULT_PERSONA_ID {
                let catalog = store.list_pet_phrases(Some(DEFAULT_PERSONA_ID), None)?;
                let payload = serde_json::json!({
                    "id": DEFAULT_PERSONA_ID,
                    "name": "光学棱镜",
                    "builtin": true,
                    "schema_version": 2,
                    "states": CORE_STATE_META.iter().map(|(k, l)| (k.to_string(), serde_json::json!({"label": l}))).collect::<serde_json::Map<String, serde_json::Value>>(),
                    "event_moods": {},
                    "phrase_count": catalog.phrases.len(),
                });
                if as_json {
                    println!("{}", serde_json::to_string(&Envelope { ok: true, data: payload })?);
                } else {
                    println!("内置默认形象：光学棱镜 (default-prism)，{} 条兜底台词", catalog.phrases.len());
                }
                return Ok(());
            }
            let manifest = load_pack_by_id(&packs_root, clean)
                .ok_or_else(|| VetroError::NotFound(format!("未找到已安装的角色包 '{clean}'")))?;
            let phrases = load_pack_phrases(&packs_root, &manifest.id);
            let phrase_cats: Vec<String> = phrases
                .as_ref()
                .map(|pf| pf.categories.keys().cloned().collect())
                .unwrap_or_default();
            let payload = serde_json::json!({
                "manifest": manifest,
                "phrase_categories": phrase_cats,
                "phrases": phrases,
            });
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: payload })?);
            } else {
                println!(
                    "{} ({}) · v{} · {} 个状态 · {} 张壁纸 · {} 条包内台词",
                    manifest.name,
                    manifest.id,
                    manifest.schema_version,
                    manifest.states.len(),
                    manifest.backgrounds.len(),
                    manifest.phrase_count,
                );
                if let Some(dir) = &manifest.root_dir {
                    println!("目录：{dir}");
                }
            }
        }
        PackCmd::Init {
            id,
            name,
            subtitle,
            accent,
            dir,
        } => {
            let base = dir.unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
            let created = scaffold_pack(
                &base,
                &id,
                &name,
                subtitle.as_deref(),
                accent.as_deref(),
            )?;
            let payload = serde_json::json!({
                "id": id.trim(),
                "dir": created.display().to_string(),
                "pack_json": created.join("pack.json").display().to_string(),
                "phrases_json": created.join("phrases.json").display().to_string(),
            });
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: payload })?);
            } else {
                println!("已生成 VetroPack v2 骨架：{}", created.display());
            }
        }
        PackCmd::Validate { path, strict } => {
            let report = validate_pack_path(&path, strict);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: report.ok,
                        data: &report,
                    })?
                );
            } else if report.ok {
                println!(
                    "校验通过：{} ({}) · v{} · 状态 {:?} · 台词 {} 条（警告 {}）",
                    report.summary.name.as_deref().unwrap_or("?"),
                    report.summary.pack_id.as_deref().unwrap_or("?"),
                    report.summary.schema_version,
                    report.summary.state_keys,
                    report.summary.phrase_count,
                    report.warnings.len(),
                );
            } else {
                eprintln!(
                    "校验未通过：{} 项错误，{} 项警告",
                    report.errors.len(),
                    report.warnings.len()
                );
                for err in &report.errors {
                    eprintln!("  [ERROR {}] {}: {}", err.code, err.path, err.message);
                }
                for w in &report.warnings {
                    eprintln!("  [WARN  {}] {}: {}", w.code, w.path, w.message);
                }
            }
            if !report.ok {
                std::process::exit(2);
            }
        }
        PackCmd::Install { path, activate } => {
            let installed = install_pack_from_path(&path, &packs_root)?;
            if activate {
                let mut cfg = store.get_settings()?;
                cfg.active_pack_id = installed.id.clone();
                cfg.active_bg_id = installed.backgrounds.first().map(|b| b.id.clone());
                store.update_settings(cfg)?;
            }
            ipc::try_notify_gui(
                data_dir,
                "packs_changed",
                agent,
                Some(format!("已安装角色包「{}」", installed.name)),
                Some(installed.id.clone()),
            );
            if activate {
                ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
            }
            let payload = serde_json::json!({
                "installed": installed,
                "activated": activate,
            });
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: payload })?);
            } else {
                println!(
                    "已安装角色包「{}」({}){}",
                    installed.name,
                    installed.id,
                    if activate { " 并切换为当前生效角色" } else { "" }
                );
            }
        }
        PackCmd::Use { id } => {
            let clean = id.trim();
            let next_bg = if clean == DEFAULT_PERSONA_ID {
                None
            } else {
                let m = load_pack_by_id(&packs_root, clean)
                    .ok_or_else(|| VetroError::NotFound(format!("未找到已安装的角色包 '{clean}'")))?;
                m.backgrounds.first().map(|b| b.id.clone())
            };
            let mut cfg = store.get_settings()?;
            cfg.active_pack_id = clean.to_string();
            cfg.active_bg_id = next_bg;
            let saved = store.update_settings(cfg)?;
            ipc::try_notify_gui(data_dir, "packs_changed", agent, None, Some(clean.to_string()));
            ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({
                            "active_pack_id": saved.active_pack_id,
                            "active_bg_id": saved.active_bg_id,
                        }),
                    })?
                );
            } else {
                println!("已切换当前角色为：{}", saved.active_pack_id);
            }
        }
        PackCmd::Export { id, out } => {
            let report = export_pack_to_zip(&packs_root, &id, &out)?;
            if as_json {
                println!("{}", serde_json::to_string(&Envelope { ok: true, data: report })?);
            } else {
                println!(
                    "已导出角色包 {} -> {}（{} 个文件，{} 字节）",
                    report.pack_id, report.output_zip, report.file_count, report.size_bytes
                );
            }
        }
        PackCmd::Rm { id } => {
            let removed = remove_installed_pack(&packs_root, &id)?;
            if removed {
                let mut cfg = store.get_settings()?;
                if cfg.active_pack_id == id.trim() {
                    cfg.active_pack_id = DEFAULT_PERSONA_ID.to_string();
                    cfg.active_bg_id = None;
                    store.update_settings(cfg)?;
                }
                ipc::try_notify_gui(data_dir, "packs_changed", agent, None, Some(id.trim().to_string()));
                ipc::try_notify_gui(data_dir, "db_changed", agent, None, None);
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string(&Envelope {
                        ok: true,
                        data: serde_json::json!({ "removed": removed, "id": id.trim() }),
                    })?
                );
            } else if removed {
                println!("已卸载角色包：{}", id.trim());
            } else {
                println!("未找到已安装的角色包：{}", id.trim());
            }
        }
    }
    Ok(())
}
