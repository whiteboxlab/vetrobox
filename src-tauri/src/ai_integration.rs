//! Automatic local AI assistant & CLI integration manager (zero manual terminal commands).
//!
//! Delegates `SKILL.md` managed-block rendering, prompt-injection sanitization, and atomic file
//! writes to `vetrobox_core::skill_sync` so CLI and GUI share one authoritative sync path.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use vetrobox_core::agent_registry::{
    detect_legacy_skill_duplicates, orchestrator_agents, resolve_agent_skill_path,
    shared_pool_member_agents, SkillMode, SHARED_AGENTS_SKILL_REL,
};
use vetrobox_core::models::ModuleRecord;
use vetrobox_core::skill_sync::{
    find_skill_agent, is_skill_dir_up_to_date, remove_skill_directory, resolve_custom_skill_file,
    skill_capable_agents, user_home_dir, write_skill_directory,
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

pub fn cli_binary_names() -> (&'static str, &'static str) {
    if cfg!(target_os = "windows") {
        ("vetrobox.exe", "vb.exe")
    } else {
        ("vetrobox", "vb")
    }
}

#[derive(Debug, Clone, Default)]
pub struct CliDeployReport {
    pub main_updated: bool,
    pub alias_updated: bool,
    pub used_hard_link: bool,
    pub legacy_shims_removed: Vec<String>,
}

fn sha256_file(path: &Path) -> std::io::Result<[u8; 32]> {
    let mut f = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().into())
}

fn files_identical(a: &Path, b: &Path) -> bool {
    let (Ok(ma), Ok(mb)) = (std::fs::metadata(a), std::fs::metadata(b)) else {
        return false;
    };
    if !ma.is_file() || !mb.is_file() || ma.len() != mb.len() {
        return false;
    }
    match (sha256_file(a), sha256_file(b)) {
        (Ok(ha), Ok(hb)) => ha == hb,
        _ => false,
    }
}

fn clear_readonly_safely(path: &Path) {
    #[cfg(windows)]
    {
        if let Ok(meta) = std::fs::metadata(path) {
            let mut perms = meta.permissions();
            if perms.readonly() {
                #[allow(clippy::permissions_set_readonly_false)]
                perms.set_readonly(false);
                let _ = std::fs::set_permissions(path, perms);
            }
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(path) {
            let mode = meta.permissions().mode();
            if (mode & 0o200) == 0 {
                let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode | 0o200));
            }
        }
    }
}

fn remove_file_clearing_readonly(path: &Path) -> std::io::Result<()> {
    clear_readonly_safely(path);
    std::fs::remove_file(path)
}

fn cleanup_stale_cli_artifacts(bin_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(bin_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let is_managed_trash = (name.starts_with(".vetrobox-") || name.starts_with(".vb-"))
            && (name.ends_with(".old") || name.ends_with(".tmp"));
        if is_managed_trash {
            let _ = remove_file_clearing_readonly(&path);
        }
    }
}

/// Atomically replaces `dst` with `tmp_src`, safely stepping aside running/locked Windows `.exe`
/// files by renaming them to `.old` in the same directory before swapping in the new binary.
fn atomic_replace_binary(tmp_src: &Path, dst: &Path) -> std::result::Result<(), String> {
    if std::fs::rename(tmp_src, dst).is_ok() {
        return Ok(());
    }
    let Some(parent) = dst.parent() else {
        let _ = std::fs::remove_file(tmp_src);
        return Err("无效的目标 CLI 路径".to_string());
    };
    let stem = dst
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("vetrobox");
    let backup = parent.join(format!(".{stem}-{}.old", uuid::Uuid::now_v7()));
    let moved_old = if dst.exists() || dst.symlink_metadata().is_ok() {
        if std::fs::rename(dst, &backup).is_ok() {
            true
        } else {
            clear_readonly_safely(dst);
            if std::fs::rename(dst, &backup).is_ok() {
                true
            } else {
                // Fallback for non-running files where rename collided
                let _ = remove_file_clearing_readonly(dst);
                false
            }
        }
    } else {
        false
    };

    if let Err(err) = std::fs::rename(tmp_src, dst) {
        if moved_old {
            let _ = std::fs::rename(&backup, dst);
        }
        let _ = remove_file_clearing_readonly(tmp_src);
        return Err(format!("替换 {} 失败：{err}", dst.display()));
    }

    if moved_old {
        let _ = remove_file_clearing_readonly(&backup);
    }
    Ok(())
}

/// Deploy `vetrobox` + native `vb` alias into `bin_dir`, and purge legacy `vb.cmd` / `vb.bat`
/// batch shims that broke PowerShell arguments containing `|`, `&`, `>`, or `%VAR%`.
pub fn deploy_cli_binaries(
    src_cli: &Path,
    bin_dir: &Path,
) -> std::result::Result<CliDeployReport, String> {
    if !src_cli.is_file() {
        return Err(format!("找不到源 CLI 可执行文件：{}", src_cli.display()));
    }
    std::fs::create_dir_all(bin_dir).map_err(|e| e.to_string())?;
    cleanup_stale_cli_artifacts(bin_dir);

    let (main_name, alias_name) = cli_binary_names();
    let dst_main = bin_dir.join(main_name);
    let dst_alias = bin_dir.join(alias_name);
    let mut report = CliDeployReport::default();

    // 1. Deploy / hot-upgrade `vetrobox.exe` (or `vetrobox`)
    if !files_identical(src_cli, &dst_main) {
        let tmp_main = bin_dir.join(format!(".vetrobox-{}.tmp", uuid::Uuid::now_v7()));
        std::fs::copy(src_cli, &tmp_main)
            .map_err(|e| format!("复制 CLI 到临时文件失败：{e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp_main, std::fs::Permissions::from_mode(0o755));
        }
        atomic_replace_binary(&tmp_main, &dst_main)?;
        report.main_updated = true;
    }

    // 2. Deploy native `vb` alias (Windows: NTFS hard link -> copy fallback; Unix: relative symlink)
    #[cfg(target_os = "windows")]
    {
        if !files_identical(&dst_main, &dst_alias) {
            let tmp_alias = bin_dir.join(format!(".vb-{}.tmp", uuid::Uuid::now_v7()));
            if std::fs::hard_link(&dst_main, &tmp_alias).is_ok() {
                report.used_hard_link = true;
            } else {
                std::fs::copy(&dst_main, &tmp_alias)
                    .map_err(|e| format!("创建原生 vb.exe 快捷别名失败：{e}"))?;
            }
            atomic_replace_binary(&tmp_alias, &dst_alias)?;
            report.alias_updated = true;
        }
        for legacy in ["vb.cmd", "vb.bat"] {
            let p = bin_dir.join(legacy);
            if p.exists() || p.symlink_metadata().is_ok() {
                remove_file_clearing_readonly(&p)
                    .map_err(|e| format!("清理旧版 {legacy} 包装脚本失败：{e}"))?;
                report.legacy_shims_removed.push(legacy.to_string());
            }
        }
    }

    #[cfg(unix)]
    {
        let symlink_ok = std::fs::read_link(&dst_alias)
            .map(|target| target == Path::new(main_name))
            .unwrap_or(false);
        if !symlink_ok {
            let tmp_alias = bin_dir.join(format!(".vb-{}.tmp", uuid::Uuid::now_v7()));
            let _ = std::fs::remove_file(&tmp_alias);
            std::os::unix::fs::symlink(main_name, &tmp_alias)
                .map_err(|e| format!("创建 vb 符号链接失败：{e}"))?;
            atomic_replace_binary(&tmp_alias, &dst_alias)?;
            report.alias_updated = true;
        }
    }

    Ok(report)
}

pub fn is_cli_healthy(bin_dir: &Path) -> bool {
    let (main_name, alias_name) = cli_binary_names();
    let has_main = bin_dir.join(main_name).is_file();
    let has_alias = bin_dir.join(alias_name).is_file();
    #[cfg(target_os = "windows")]
    let has_legacy_cmd = bin_dir.join("vb.cmd").exists() || bin_dir.join("vb.bat").exists();
    #[cfg(not(target_os = "windows"))]
    let has_legacy_cmd = false;
    has_main && has_alias && !has_legacy_cmd
}

/// Quietly upgrades an already-installed user CLI and migrates away legacy `vb.cmd` shims
/// on desktop app startup (no-op if the user has never installed the CLI).
pub fn heal_installed_cli_if_needed_with_source(data_dir: &Path, src_cli: Option<&Path>) -> bool {
    let bin_dir = user_cli_bin_dir(data_dir);
    let (main_name, alias_name) = cli_binary_names();
    let any_installed = bin_dir.join(main_name).exists()
        || bin_dir.join(alias_name).exists()
        || bin_dir.join("vb.cmd").exists()
        || bin_dir.join("vb.bat").exists();
    if !any_installed {
        return false;
    }
    let Some(src) = src_cli else {
        return false;
    };
    if !src.is_file() {
        return false;
    }
    let needs_upgrade = !is_cli_healthy(&bin_dir) || !files_identical(src, &bin_dir.join(main_name));
    if !needs_upgrade {
        cleanup_stale_cli_artifacts(&bin_dir);
        return false;
    }
    deploy_cli_binaries(src, &bin_dir).is_ok()
}

pub fn heal_installed_cli_if_needed(data_dir: &Path) -> bool {
    let src = find_bundled_cli_exe();
    heal_installed_cli_if_needed_with_source(data_dir, src.as_deref())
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
    let cli_installed = is_cli_healthy(&bin_dir);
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
    let (shared_installed, shared_up_to_date) = if shared_skill_path.is_file() {
        (true, is_skill_dir_up_to_date(&shared_skill_path, modules))
    } else {
        (false, false)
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
        let (installed, up_to_date) = if skill_path.is_file() {
            (true, is_skill_dir_up_to_date(&skill_path, modules))
        } else {
            (false, false)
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
        let (installed, up_to_date) = if skill_path.is_file() {
            (true, is_skill_dir_up_to_date(&skill_path, modules))
        } else {
            (false, false)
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
            let report = deploy_cli_binaries(&src_cli, &bin_dir)?;
            if !report.legacy_shims_removed.is_empty() {
                notes.push(format!(
                    "已将旧版 {} 升级迁移为原生 vb 可执行别名，彻底修复含 | / & / % 参数截断问题",
                    report.legacy_shims_removed.join(" / ")
                ));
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
                write_skill_directory(&dst, modules)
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
            write_skill_directory(&dst, modules)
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
    remove_skill_directory(&dst).map_err(|e| e.to_string())?;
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

    #[test]
    fn deploy_cli_binaries_migrates_readonly_legacy_shims_to_native_vb_idempotently() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-cli-mig-{}", uuid::Uuid::now_v7()));
        let src_dir = tmp.join("src");
        let bin_dir = tmp.join("bin");
        std::fs::create_dir_all(&src_dir).unwrap();
        std::fs::create_dir_all(&bin_dir).unwrap();

        let (main_name, alias_name) = cli_binary_names();
        let src_v1 = src_dir.join("v1");
        let src_v2 = src_dir.join("v2");
        std::fs::write(&src_v1, b"MZ-vetrobox-cli-v1-payload-bytes").unwrap();
        std::fs::write(&src_v2, b"MZ-vetrobox-cli-v2-upgraded-payload-bytes").unwrap();

        // Simulate legacy v0.2.1 installation: old vetrobox.exe + read-only vb.cmd + vb.bat + stale .old
        std::fs::copy(&src_v1, bin_dir.join(main_name)).unwrap();
        let legacy_cmd = bin_dir.join("vb.cmd");
        let legacy_bat = bin_dir.join("vb.bat");
        let stale_old = bin_dir.join(".vetrobox-legacy.old");
        std::fs::write(&legacy_cmd, "@\"%~dp0vetrobox.exe\" %*\r\n").unwrap();
        std::fs::write(&legacy_bat, "@echo off\r\n").unwrap();
        std::fs::write(&stale_old, b"stale").unwrap();
        let mut ro = std::fs::metadata(&legacy_cmd).unwrap().permissions();
        ro.set_readonly(true);
        std::fs::set_permissions(&legacy_cmd, ro).unwrap();

        // Before migration, legacy vb.cmd without native vb.exe must NOT be reported healthy
        assert!(!is_cli_healthy(&bin_dir));

        let rep1 = deploy_cli_binaries(&src_v2, &bin_dir).unwrap();
        assert!(rep1.main_updated);
        assert!(rep1.alias_updated);
        assert!(is_cli_healthy(&bin_dir));
        assert!(!stale_old.exists());
        #[cfg(target_os = "windows")]
        {
            assert!(!legacy_cmd.exists());
            assert!(!legacy_bat.exists());
            assert!(rep1.legacy_shims_removed.contains(&"vb.cmd".to_string()));
            assert!(rep1.legacy_shims_removed.contains(&"vb.bat".to_string()));
        }
        assert_eq!(
            std::fs::read(bin_dir.join(main_name)).unwrap(),
            b"MZ-vetrobox-cli-v2-upgraded-payload-bytes"
        );
        assert_eq!(
            std::fs::read(bin_dir.join(alias_name)).unwrap(),
            b"MZ-vetrobox-cli-v2-upgraded-payload-bytes"
        );

        // Second deploy with identical source must be a zero-write idempotent no-op
        let rep2 = deploy_cli_binaries(&src_v2, &bin_dir).unwrap();
        assert!(!rep2.main_updated);
        assert!(!rep2.alias_updated);
        assert!(rep2.legacy_shims_removed.is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn startup_cli_heal_migrates_existing_install_and_skips_fresh_desktop_users() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-cli-heal-{}", uuid::Uuid::now_v7()));
        let fresh_data = tmp.join("fresh-data");
        let existing_data = tmp.join("existing-data");
        let bundled = tmp.join("bundled-vetrobox.exe");
        std::fs::create_dir_all(&fresh_data).unwrap();
        std::fs::create_dir_all(user_cli_bin_dir(&existing_data)).unwrap();
        std::fs::write(&bundled, b"MZ-new-bundled-cli-v022").unwrap();

        // Fresh desktop-only user (never installed CLI): heal MUST NOT touch bin dir
        assert!(!heal_installed_cli_if_needed_with_source(
            &fresh_data,
            Some(&bundled)
        ));
        assert!(!user_cli_bin_dir(&fresh_data).exists());

        // Existing user with only old vetrobox.exe + legacy vb.cmd: heal MUST auto-upgrade
        let ex_bin = user_cli_bin_dir(&existing_data);
        let (main_name, alias_name) = cli_binary_names();
        std::fs::write(ex_bin.join(main_name), b"MZ-old-cli-v010").unwrap();
        std::fs::write(ex_bin.join("vb.cmd"), "@\"%~dp0vetrobox.exe\" %*\r\n").unwrap();
        assert!(!is_cli_healthy(&ex_bin));

        assert!(heal_installed_cli_if_needed_with_source(
            &existing_data,
            Some(&bundled)
        ));
        assert!(is_cli_healthy(&ex_bin));
        assert_eq!(
            std::fs::read(ex_bin.join(main_name)).unwrap(),
            b"MZ-new-bundled-cli-v022"
        );
        assert_eq!(
            std::fs::read(ex_bin.join(alias_name)).unwrap(),
            b"MZ-new-bundled-cli-v022"
        );
        #[cfg(target_os = "windows")]
        assert!(!ex_bin.join("vb.cmd").exists());

        // Subsequent startup check is a no-op
        assert!(!heal_installed_cli_if_needed_with_source(
            &existing_data,
            Some(&bundled)
        ));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn deploy_cli_binaries_hot_replaces_even_when_old_file_is_open_for_read() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-cli-lock-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&tmp).unwrap();
        let bin_dir = tmp.join("bin");
        let src_v1 = tmp.join("v1.exe");
        let src_v2 = tmp.join("v2.exe");
        std::fs::write(&src_v1, b"MZ-version-one-binary").unwrap();
        std::fs::write(&src_v2, b"MZ-version-two-binary-longer").unwrap();

        deploy_cli_binaries(&src_v1, &bin_dir).unwrap();
        let (main_name, alias_name) = cli_binary_names();

        // Hold an open handle to both binaries (simulating concurrent CLI invocation during upgrade)
        let _hold_main = std::fs::File::open(bin_dir.join(main_name)).unwrap();
        let _hold_alias = std::fs::File::open(bin_dir.join(alias_name)).unwrap();

        let rep = deploy_cli_binaries(&src_v2, &bin_dir).unwrap();
        assert!(rep.main_updated);
        assert!(rep.alias_updated);
        assert_eq!(
            std::fs::read(bin_dir.join(main_name)).unwrap(),
            b"MZ-version-two-binary-longer"
        );
        assert_eq!(
            std::fs::read(bin_dir.join(alias_name)).unwrap(),
            b"MZ-version-two-binary-longer"
        );

        drop(_hold_main);
        drop(_hold_alias);
        cleanup_stale_cli_artifacts(&bin_dir);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
