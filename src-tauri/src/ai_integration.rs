//! Automatic local AI assistant & CLI integration manager (zero manual terminal commands).
//!
//! Delegates `SKILL.md` managed-block rendering, prompt-injection sanitization, and atomic file
//! writes to `vetrobox_core::skill_sync` so CLI and GUI share one authoritative sync path.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use vetrobox_core::agent_registry::{
    detect_legacy_skill_duplicates, orchestrator_agents, resolve_agent_skill_path,
    shared_pool_member_agents, SkillMode, SHARED_AGENTS_SKILL_REL,
};
use vetrobox_core::models::ModuleRecord;
use vetrobox_core::skill_sync::{
    atomic_write_file, find_skill_agent, is_skill_up_to_date, render_skill_md,
    resolve_custom_skill_file, skill_capable_agents, user_home_dir,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiClientStatus {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub short_label: String,
    #[serde(default)]
    pub icon_key: String,
    #[serde(default)]
    pub vendor: String,
    #[serde(default)]
    pub rules_path: Option<String>,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub skill_mode: Option<SkillMode>,
    #[serde(default)]
    pub custom: bool,
    pub detected: bool,
    pub installed: bool,
    pub up_to_date: bool,
    pub skill_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedPoolMember {
    pub slug: String,
    pub name: String,
    pub short_label: String,
    pub icon_key: String,
    pub category: String,
    pub vendor: String,
    pub detected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedPoolStatus {
    pub id: String,
    pub skill_path: String,
    pub installed: bool,
    pub up_to_date: bool,
    pub detected_count: usize,
    pub total_count: usize,
    pub members: Vec<SharedPoolMember>,
    pub legacy_duplicates: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrchestratorSummary {
    pub slug: String,
    pub name: String,
    pub short_label: String,
    pub icon_key: String,
    pub vendor: String,
    pub detected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiIntegrationStatus {
    pub cli_bin_dir: String,
    pub cli_installed: bool,
    pub cli_in_path: bool,
    pub cli_source_available: bool,
    pub shared_pool: SharedPoolStatus,
    pub orchestrators: Vec<OrchestratorSummary>,
    /// Unique physical skill targets (`agents` shared pool + 10 dedicated tools + custom dirs).
    pub clients: Vec<AiClientStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiInstallResult {
    pub cli_installed_now: bool,
    pub path_updated: bool,
    pub installed_clients: Vec<String>,
    pub notes: Vec<String>,
    pub status: AiIntegrationStatus,
}

pub fn user_cli_bin_dir(data_dir: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        data_dir.join("bin")
    }
    #[cfg(not(target_os = "windows"))]
    {
        user_home_dir()
            .map(|h| h.join(".local").join("bin"))
            .unwrap_or_else(|| data_dir.join("bin"))
    }
}

fn find_bundled_cli_exe() -> Option<PathBuf> {
    let bin_name = if cfg!(target_os = "windows") {
        "vetrobox.exe"
    } else {
        "vetrobox"
    };
    if let Ok(cur) = std::env::current_exe() {
        if let Some(dir) = cur.parent() {
            let direct = dir.join(bin_name);
            if direct.is_file() {
                return Some(direct);
            }
            let sidecar = dir.join("binaries").join(bin_name);
            if sidecar.is_file() {
                return Some(sidecar);
            }
            if let Some(parent) = dir.parent() {
                let dbg = parent.join("debug").join(bin_name);
                if dbg.is_file() {
                    return Some(dbg);
                }
            }
        }
    }
    None
}

fn normalize_path_entry(s: &str) -> String {
    let trimmed = s.trim().trim_end_matches(['\\', '/']);
    #[cfg(target_os = "windows")]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        trimmed.to_string()
    }
}

fn is_dir_in_user_path(bin_dir: &Path) -> bool {
    let target = normalize_path_entry(&bin_dir.to_string_lossy());
    if target.is_empty() {
        return false;
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Ok(out) = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Environment]::GetEnvironmentVariable('Path','User')",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if out.status.success() {
                let user_path = String::from_utf8_lossy(&out.stdout);
                if user_path
                    .split(';')
                    .any(|p| normalize_path_entry(p) == target)
                {
                    return true;
                }
            }
        }
    }

    if let Ok(env_path) = std::env::var("PATH") {
        let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
        return env_path
            .split(sep)
            .any(|p| normalize_path_entry(p) == target);
    }
    false
}

fn ensure_dir_in_user_path(bin_dir: &Path) -> std::result::Result<bool, String> {
    if is_dir_in_user_path(bin_dir) {
        return Ok(false);
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let dir_str = bin_dir.to_string_lossy().replace('\'', "''");
        let script = format!(
            "$d = '{dir_str}'; \
             $cur = [Environment]::GetEnvironmentVariable('Path', 'User'); \
             $parts = @(); if ($cur) {{ $parts = $cur -split ';' | Where-Object {{ $_.Trim() -ne '' }} }}; \
             if (-not ($parts | Where-Object {{ $_.Trim().TrimEnd('\\') -ieq $d.TrimEnd('\\') }})) {{ \
               $next = (@($parts) + $d) -join ';'; \
               [Environment]::SetEnvironmentVariable('Path', $next, 'User') \
             }}"
        );
        let out = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(true)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = bin_dir;
        Ok(false)
    }
}

#[cfg(test)]
pub fn inspect_status_in(
    home: Option<&Path>,
    data_dir: &Path,
    modules: &[ModuleRecord],
) -> AiIntegrationStatus {
    inspect_status_with_custom_in(home, data_dir, modules, &[])
}

pub fn inspect_status_with_custom_in(
    home: Option<&Path>,
    data_dir: &Path,
    modules: &[ModuleRecord],
    custom_dirs: &[String],
) -> AiIntegrationStatus {
    let bin_dir = user_cli_bin_dir(data_dir);
    let bin_name = if cfg!(target_os = "windows") {
        "vetrobox.exe"
    } else {
        "vetrobox"
    };
    let cli_installed = bin_dir.join(bin_name).is_file();
    let cli_in_path = is_dir_in_user_path(&bin_dir);
    let cli_source_available = find_bundled_cli_exe().is_some();

    // 1. Inspect shared `~/.agents/skills/` pool & its 28 native members
    let mut shared_members: Vec<SharedPoolMember> = shared_pool_member_agents()
        .map(|spec| {
            let det = home
                .map(|h| spec.probe_dirs.iter().any(|rel| h.join(rel).exists()))
                .unwrap_or(false);
            SharedPoolMember {
                slug: spec.slug.to_string(),
                name: spec.name.to_string(),
                short_label: spec.short_label.to_string(),
                icon_key: spec.icon_key.to_string(),
                category: spec.category.to_string(),
                vendor: spec.vendor.to_string(),
                detected: det,
            }
        })
        .collect();
    // Sort detected members first, preserving registry order within each tier
    shared_members.sort_by_key(|m| !m.detected);
    let shared_detected_count = shared_members.iter().filter(|m| m.detected).count();
    let shared_skill_path = home
        .map(|h| h.join(SHARED_AGENTS_SKILL_REL))
        .unwrap_or_else(|| PathBuf::from(SHARED_AGENTS_SKILL_REL));
    let (shared_installed, shared_up_to_date) = match std::fs::read_to_string(&shared_skill_path) {
        Ok(existing) => (true, is_skill_up_to_date(&existing, modules)),
        Err(_) => (false, false),
    };
    let legacy_duplicates: Vec<String> = home
        .map(|h| {
            detect_legacy_skill_duplicates(h)
                .into_iter()
                .map(|p| p.display().to_string())
                .collect()
        })
        .unwrap_or_default();
    let shared_pool = SharedPoolStatus {
        id: "agents".to_string(),
        skill_path: shared_skill_path.display().to_string(),
        installed: shared_installed,
        up_to_date: shared_up_to_date,
        detected_count: shared_detected_count,
        total_count: shared_members.len(),
        members: shared_members,
        legacy_duplicates,
    };

    // 2. Inspect ADE orchestrators (attribution & icon only)
    let mut orchestrators: Vec<OrchestratorSummary> = orchestrator_agents()
        .map(|spec| {
            let det = home
                .map(|h| spec.probe_dirs.iter().any(|rel| h.join(rel).exists()))
                .unwrap_or(false);
            OrchestratorSummary {
                slug: spec.slug.to_string(),
                name: spec.name.to_string(),
                short_label: spec.short_label.to_string(),
                icon_key: spec.icon_key.to_string(),
                vendor: spec.vendor.to_string(),
                detected: det,
            }
        })
        .collect();
    orchestrators.sort_by_key(|o| !o.detected);

    // 3. Unique physical skill targets (`agents` shared pool + 10 dedicated tools + custom dirs)
    let skill_specs: Vec<_> = skill_capable_agents().collect();
    let mut clients = Vec::with_capacity(skill_specs.len() + custom_dirs.len());
    for spec in skill_specs {
        let Some(primary_rel) = spec.skill_rel else {
            continue;
        };
        let (detected, skill_path, rules_path) = if let Some(h) = home {
            let det = if spec.skill_mode == SkillMode::Universal {
                shared_detected_count > 0 || spec.probe_dirs.iter().any(|rel| h.join(rel).exists())
            } else {
                spec.probe_dirs.iter().any(|rel| h.join(rel).exists())
            };
            let sp = resolve_agent_skill_path(spec, h).unwrap_or_else(|| h.join(primary_rel));
            let rp = spec.rules_rel.map(|r| h.join(r).display().to_string());
            (det, sp, rp)
        } else {
            (
                false,
                PathBuf::from(primary_rel),
                spec.rules_rel.map(str::to_string),
            )
        };
        let (installed, up_to_date) = match std::fs::read_to_string(&skill_path) {
            Ok(existing) => (true, is_skill_up_to_date(&existing, modules)),
            Err(_) => (false, false),
        };
        clients.push(AiClientStatus {
            id: spec.slug.to_string(),
            name: spec.name.to_string(),
            short_label: spec.short_label.to_string(),
            icon_key: spec.icon_key.to_string(),
            vendor: spec.vendor.to_string(),
            rules_path,
            category: spec.category.to_string(),
            skill_mode: Some(spec.skill_mode),
            custom: false,
            detected,
            installed,
            up_to_date,
            skill_path: skill_path.display().to_string(),
        });
    }

    for raw_dir in custom_dirs {
        let Ok(skill_path) = resolve_custom_skill_file(raw_dir) else {
            continue;
        };
        let (installed, up_to_date) = match std::fs::read_to_string(&skill_path) {
            Ok(existing) => (true, is_skill_up_to_date(&existing, modules)),
            Err(_) => (false, false),
        };
        let folder_label = Path::new(raw_dir.trim())
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("自定义目录");
        clients.push(AiClientStatus {
            id: format!("custom:{raw_dir}"),
            name: format!("自定义 · {folder_label}"),
            short_label: folder_label.chars().take(8).collect(),
            icon_key: String::new(),
            vendor: "Custom".to_string(),
            rules_path: None,
            category: "custom".to_string(),
            skill_mode: Some(SkillMode::Dedicated),
            custom: true,
            detected: true,
            installed,
            up_to_date,
            skill_path: skill_path.display().to_string(),
        });
    }

    AiIntegrationStatus {
        cli_bin_dir: bin_dir.display().to_string(),
        cli_installed,
        cli_in_path,
        cli_source_available,
        shared_pool,
        orchestrators,
        clients,
    }
}

pub fn get_status(
    data_dir: &Path,
    modules: &[ModuleRecord],
    custom_dirs: &[String],
) -> AiIntegrationStatus {
    let home = user_home_dir();
    inspect_status_with_custom_in(home.as_deref(), data_dir, modules, custom_dirs)
}

#[cfg(test)]
pub fn install_integration_in(
    home: Option<&Path>,
    data_dir: &Path,
    targets: &[String],
    install_cli: bool,
    modules: &[ModuleRecord],
) -> std::result::Result<AiInstallResult, String> {
    install_integration_with_custom_in(home, data_dir, targets, install_cli, modules, &[])
}

pub fn install_integration_with_custom_in(
    home: Option<&Path>,
    data_dir: &Path,
    targets: &[String],
    install_cli: bool,
    modules: &[ModuleRecord],
    custom_dirs: &[String],
) -> std::result::Result<AiInstallResult, String> {
    let Some(home_dir) = home else {
        return Err("无法定位当前用户主目录".to_string());
    };

    let mut cli_installed_now = false;
    let mut path_updated = false;
    let mut notes = Vec::new();

    if install_cli {
        let bin_dir = user_cli_bin_dir(data_dir);
        std::fs::create_dir_all(&bin_dir).map_err(|e| e.to_string())?;
        if let Some(src_cli) = find_bundled_cli_exe() {
            let dst_cli = bin_dir.join(if cfg!(target_os = "windows") {
                "vetrobox.exe"
            } else {
                "vetrobox"
            });
            std::fs::copy(&src_cli, &dst_cli).map_err(|e| format!("复制 CLI 失败：{e}"))?;
            #[cfg(target_os = "windows")]
            {
                let vb_cmd = bin_dir.join("vb.cmd");
                std::fs::write(&vb_cmd, "@\"%~dp0vetrobox.exe\" %*\r\n")
                    .map_err(|e| format!("写入 vb 快捷别名失败：{e}"))?;
            }
            cli_installed_now = true;
            match ensure_dir_in_user_path(&bin_dir) {
                Ok(changed) => path_updated = changed,
                Err(err) => notes.push(format!("写入用户 PATH 未生效：{err}")),
            }
        } else {
            notes.push("当前开发构建未检测到同目录 vetrobox CLI，已先完成 AI 技能文件写入".to_string());
        }
    }

    let effective_ids: Vec<String> = if targets.is_empty() {
        let mut chosen = Vec::new();
        let any_shared = shared_pool_member_agents()
            .any(|s| s.probe_dirs.iter().any(|p| home_dir.join(p).exists()))
            || home_dir.join(".agents").exists();
        if any_shared {
            chosen.push("agents".to_string());
        }
        for spec in skill_capable_agents() {
            if spec.skill_mode == SkillMode::Dedicated
                && spec.probe_dirs.iter().any(|p| home_dir.join(p).exists())
            {
                chosen.push(spec.slug.to_string());
            }
        }
        if chosen.is_empty() {
            chosen.push("agents".to_string());
        }
        chosen
    } else {
        targets.to_vec()
    };

    let mut installed_clients = Vec::new();
    let mut written_paths: BTreeSet<PathBuf> = BTreeSet::new();
    for id in &effective_ids {
        if let Some(raw_custom) = id.strip_prefix("custom:") {
            let dst = resolve_custom_skill_file(raw_custom)?;
            if written_paths.insert(dst.clone()) {
                let existing = std::fs::read_to_string(&dst).ok();
                let (rendered, _) = render_skill_md(existing.as_deref(), modules);
                atomic_write_file(&dst, &rendered)
                    .map_err(|e| format!("写入自定义目录技能失败：{e}"))?;
                installed_clients.push(id.clone());
            }
            continue;
        }
        let Some(spec) = find_skill_agent(id) else {
            return Err(format!("不支持的 AI 客户端目标：{id}"));
        };
        let Some(dst) = resolve_agent_skill_path(spec, home_dir) else {
            return Err(format!("{} 不支持全局 SKILL.md 目录", spec.name));
        };
        if written_paths.insert(dst.clone()) {
            let existing = std::fs::read_to_string(&dst).ok();
            let (rendered, _) = render_skill_md(existing.as_deref(), modules);
            atomic_write_file(&dst, &rendered)
                .map_err(|e| format!("写入 {} 技能失败：{e}", spec.name))?;
            installed_clients.push(spec.slug.to_string());
        }
    }

    let status = inspect_status_with_custom_in(Some(home_dir), data_dir, modules, custom_dirs);
    Ok(AiInstallResult {
        cli_installed_now,
        path_updated,
        installed_clients,
        notes,
        status,
    })
}

pub fn install_integration(
    data_dir: &Path,
    targets: &[String],
    modules: &[ModuleRecord],
    custom_dirs: &[String],
) -> std::result::Result<AiInstallResult, String> {
    let home = user_home_dir();
    install_integration_with_custom_in(home.as_deref(), data_dir, targets, true, modules, custom_dirs)
}

#[cfg(test)]
pub fn uninstall_client_skill_in(
    home: Option<&Path>,
    data_dir: &Path,
    target_id: &str,
    modules: &[ModuleRecord],
) -> std::result::Result<AiIntegrationStatus, String> {
    uninstall_client_skill_with_custom_in(home, data_dir, target_id, modules, &[])
}

pub fn uninstall_client_skill_with_custom_in(
    home: Option<&Path>,
    data_dir: &Path,
    target_id: &str,
    modules: &[ModuleRecord],
    custom_dirs: &[String],
) -> std::result::Result<AiIntegrationStatus, String> {
    let Some(home_dir) = home else {
        return Err("无法定位当前用户主目录".to_string());
    };
    let dst = if let Some(raw_custom) = target_id.strip_prefix("custom:") {
        resolve_custom_skill_file(raw_custom)?
    } else {
        let Some(spec) = find_skill_agent(target_id) else {
            return Err(format!("未知的 AI 客户端目标：{target_id}"));
        };
        resolve_agent_skill_path(spec, home_dir)
            .ok_or_else(|| format!("{} 不支持全局 SKILL.md 目录", spec.name))?
    };
    if dst.exists() {
        std::fs::remove_file(&dst).map_err(|e| e.to_string())?;
    }
    if let Some(parent) = dst.parent() {
        let _ = std::fs::remove_dir(parent);
    }
    Ok(inspect_status_with_custom_in(
        Some(home_dir),
        data_dir,
        modules,
        custom_dirs,
    ))
}

pub fn uninstall_client_skill(
    data_dir: &Path,
    target_id: &str,
    modules: &[ModuleRecord],
    custom_dirs: &[String],
) -> std::result::Result<AiIntegrationStatus, String> {
    let home = user_home_dir();
    uninstall_client_skill_with_custom_in(home.as_deref(), data_dir, target_id, modules, custom_dirs)
}

/// Remove stale duplicate `vetrobox/SKILL.md` files from old per-tool directories whose tools
/// now natively read `~/.agents/skills/` (never touches `~/.agents/skills/vetrobox/SKILL.md`
/// or any non-VetroBox skill).
pub fn cleanup_legacy_duplicates_in(
    home: Option<&Path>,
    data_dir: &Path,
    modules: &[ModuleRecord],
    custom_dirs: &[String],
) -> std::result::Result<(usize, AiIntegrationStatus), String> {
    let Some(home_dir) = home else {
        return Err("无法定位当前用户主目录".to_string());
    };
    let dups = detect_legacy_skill_duplicates(home_dir);
    let mut removed = 0usize;
    for path in dups {
        if path.is_file() {
            std::fs::remove_file(&path)
                .map_err(|e| format!("清理旧副本失败（{}）：{e}", path.display()))?;
            if let Some(parent) = path.parent() {
                let _ = std::fs::remove_dir(parent);
            }
            removed += 1;
        }
    }
    let status = inspect_status_with_custom_in(Some(home_dir), data_dir, modules, custom_dirs);
    Ok((removed, status))
}

pub fn cleanup_legacy_duplicates(
    data_dir: &Path,
    modules: &[ModuleRecord],
    custom_dirs: &[String],
) -> std::result::Result<(usize, AiIntegrationStatus), String> {
    let home = user_home_dir();
    cleanup_legacy_duplicates_in(home.as_deref(), data_dir, modules, custom_dirs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skill_install_and_uninstall_is_idempotent_and_rejects_unknown_targets() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-ai-int-{}", uuid::Uuid::now_v7()));
        let home = tmp.join("home");
        let data = tmp.join("data");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(&data).unwrap();

        let st0 = inspect_status_in(Some(&home), &data, &[]);
        assert!(st0.clients.iter().find(|c| c.id == "claude-code").unwrap().detected);
        assert!(!st0.clients.iter().find(|c| c.id == "claude-code").unwrap().installed);
        // Orchestrators without independent global SKILL.md dirs are excluded from installer list
        assert!(st0.clients.iter().all(|c| c.id != "orca" && c.id != "t3-code"));

        let res = install_integration_in(Some(&home), &data, &[], false, &[]).unwrap();
        assert_eq!(res.installed_clients, vec!["claude-code".to_string()]);
        let cl = res.status.clients.iter().find(|c| c.id == "claude-code").unwrap();
        assert!(cl.installed && cl.up_to_date);

        assert!(install_integration_in(Some(&home), &data, &["../evil".into()], false, &[]).is_err());

        // Legacy alias "claude" resolves cleanly on uninstall too
        let st2 = uninstall_client_skill_in(Some(&home), &data, "claude", &[]).unwrap();
        assert!(!st2.clients.iter().find(|c| c.id == "claude-code").unwrap().installed);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn supports_2026_global_and_domestic_clients_including_grok_build_and_custom_dirs() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-ai-2026-{}", uuid::Uuid::now_v7()));
        let home = tmp.join("home");
        let data = tmp.join("data");
        let custom_dir = tmp.join("my-custom-agent-skills");
        std::fs::create_dir_all(home.join(".grok")).unwrap();
        std::fs::create_dir_all(home.join(".trae")).unwrap();
        std::fs::create_dir_all(home.join(".workbuddy")).unwrap();
        std::fs::create_dir_all(home.join(".openclaw")).unwrap();
        std::fs::create_dir_all(home.join(".lingma")).unwrap();
        std::fs::create_dir_all(home.join(".dsh")).unwrap();
        std::fs::create_dir_all(&data).unwrap();

        let custom_s = custom_dir.display().to_string();
        let st0 = inspect_status_with_custom_in(
            Some(&home),
            &data,
            &[],
            std::slice::from_ref(&custom_s),
        );
        // 1 universal shared pool + 10 dedicated tools + 1 custom dir = 12 unique physical targets (zero duplicate cards)
        assert_eq!(st0.clients.len(), 12);
        assert_eq!(st0.shared_pool.total_count, 28);
        assert_eq!(st0.orchestrators.len(), 6);
        // Grok Build, OpenClaw, Qoder CN, DSH detected inside shared pool members; TRAE & WorkBuddy detected as dedicated
        assert!(st0.shared_pool.members.iter().find(|m| m.slug == "grok-build").unwrap().detected);
        assert!(st0.shared_pool.members.iter().find(|m| m.slug == "openclaw").unwrap().detected);
        assert!(st0.shared_pool.members.iter().find(|m| m.slug == "qoder-cn").unwrap().detected);
        assert!(st0.shared_pool.members.iter().find(|m| m.slug == "dsh").unwrap().detected);
        assert!(st0.clients.iter().find(|c| c.id == "agents").unwrap().detected);
        assert!(st0.clients.iter().find(|c| c.id == "trae").unwrap().detected);
        assert!(st0.clients.iter().find(|c| c.id == "workbuddy").unwrap().detected);

        // Installing shared-pool aliases ("cursor", "lingma", "dsh") deduplicates cleanly into ONE canonical ~/.agents/skills/vetrobox/SKILL.md!
        let res = install_integration_with_custom_in(
            Some(&home),
            &data,
            &[
                "cursor".to_string(),
                "trae".to_string(),
                "lingma".to_string(),
                "dsh".to_string(),
                format!("custom:{custom_s}"),
            ],
            false,
            &[],
            std::slice::from_ref(&custom_s),
        )
        .unwrap();
        assert_eq!(
            res.installed_clients.iter().filter(|id| id.as_str() == "agents").count(),
            1,
            "shared-pool aliases must deduplicate to a single canonical write"
        );
        assert!(res.installed_clients.contains(&"trae".to_string()));
        assert!(home.join(".agents/skills/vetrobox/SKILL.md").is_file());
        assert!(!home.join(".codex/skills/vetrobox/SKILL.md").exists());
        assert!(!home.join(".dsh/skills/vetrobox/SKILL.md").exists());
        assert!(home.join(".trae/skills/vetrobox/SKILL.md").is_file());
        let shared_md = std::fs::read_to_string(home.join(".agents/skills/vetrobox/SKILL.md")).unwrap();
        assert!(
            shared_md.lines().any(|l| l.starts_with("description: \"") && l.ends_with('"')),
            "SKILL.md frontmatter description must be double-quoted for DSH YAML safety"
        );
        assert!(custom_dir.join("vetrobox/SKILL.md").is_file());

        // Legacy duplicate detection & cleanup (e.g., old ~/.codex/skills/vetrobox & ~/.gemini/skills/vetrobox)
        std::fs::create_dir_all(home.join(".codex/skills/vetrobox")).unwrap();
        std::fs::write(home.join(".codex/skills/vetrobox/SKILL.md"), "old").unwrap();
        std::fs::create_dir_all(home.join(".gemini/skills/vetrobox")).unwrap();
        std::fs::write(home.join(".gemini/skills/vetrobox/SKILL.md"), "old").unwrap();
        let st_dup = inspect_status_in(Some(&home), &data, &[]);
        assert_eq!(st_dup.shared_pool.legacy_duplicates.len(), 2);
        let (removed, st_clean) = cleanup_legacy_duplicates_in(Some(&home), &data, &[], &[]).unwrap();
        assert_eq!(removed, 2);
        assert!(st_clean.shared_pool.legacy_duplicates.is_empty());
        assert!(home.join(".agents/skills/vetrobox/SKILL.md").is_file());

        // Path traversal & relative paths strictly blocked on custom skill dir
        assert!(resolve_custom_skill_file("relative/path").is_err());
        assert!(resolve_custom_skill_file("/tmp/../etc/skills").is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
