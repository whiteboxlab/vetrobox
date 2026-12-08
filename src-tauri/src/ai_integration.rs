//! Automatic local AI assistant & CLI integration manager (zero manual terminal commands).
//!
//! Scans known local AI coding/agent skill directories (Antigravity, Claude Code, Codex, Cursor),
//! installs the bundled `vetrobox` CLI + `vb` shim into user-local bin (adding to HKCU User PATH
//! safely via PowerShell .NET API without `setx` 1024-char truncation), and writes `SKILL.md`.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const EMBEDDED_SKILL_MD: &str = include_str!("../../skills/vetrobox/SKILL.md");

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiClientStatus {
    pub id: String,
    pub name: String,
    pub detected: bool,
    pub installed: bool,
    pub up_to_date: bool,
    pub skill_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiIntegrationStatus {
    pub cli_bin_dir: String,
    pub cli_installed: bool,
    pub cli_in_path: bool,
    pub cli_source_available: bool,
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

struct ClientSpec {
    id: &'static str,
    name: &'static str,
    /// Relative probe directories under user home that indicate this client is installed
    probe_dirs: &'static [&'static str],
    /// Relative path to `skills/vetrobox/SKILL.md` under user home
    skill_rel: &'static str,
}

const CLIENT_SPECS: &[ClientSpec] = &[
    ClientSpec {
        id: "antigravity",
        name: "Antigravity / 通用 Agent",
        probe_dirs: &[".agents", ".gemini"],
        skill_rel: ".agents/skills/vetrobox/SKILL.md",
    },
    ClientSpec {
        id: "claude",
        name: "Claude Code",
        probe_dirs: &[".claude"],
        skill_rel: ".claude/skills/vetrobox/SKILL.md",
    },
    ClientSpec {
        id: "codex",
        name: "Codex",
        probe_dirs: &[".codex"],
        skill_rel: ".codex/skills/vetrobox/SKILL.md",
    },
    ClientSpec {
        id: "cursor",
        name: "Cursor",
        probe_dirs: &[".cursor"],
        skill_rel: ".cursor/skills/vetrobox/SKILL.md",
    },
];

fn user_home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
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
            // In `cargo tauri dev` with custom CARGO_TARGET_DIR, vetrobox.exe sits in the same debug/ folder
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
        // Uses .NET SetEnvironmentVariable('Path', ..., 'User') — avoids `setx` 1024-char truncation!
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
        return Ok(true);
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = bin_dir;
        Ok(false)
    }
}

pub fn inspect_status_in(home: Option<&Path>, data_dir: &Path) -> AiIntegrationStatus {
    let bin_dir = user_cli_bin_dir(data_dir);
    let bin_name = if cfg!(target_os = "windows") {
        "vetrobox.exe"
    } else {
        "vetrobox"
    };
    let cli_installed = bin_dir.join(bin_name).is_file();
    let cli_in_path = is_dir_in_user_path(&bin_dir);
    let cli_source_available = find_bundled_cli_exe().is_some();

    let mut clients = Vec::with_capacity(CLIENT_SPECS.len());
    for spec in CLIENT_SPECS {
        let (detected, skill_path) = if let Some(h) = home {
            let det = spec.probe_dirs.iter().any(|rel| h.join(rel).exists());
            (det, h.join(spec.skill_rel))
        } else {
            (false, PathBuf::from(spec.skill_rel))
        };
        let (installed, up_to_date) = match std::fs::read_to_string(&skill_path) {
            Ok(existing) => (true, existing.trim() == EMBEDDED_SKILL_MD.trim()),
            Err(_) => (false, false),
        };
        clients.push(AiClientStatus {
            id: spec.id.to_string(),
            name: spec.name.to_string(),
            detected,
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
        clients,
    }
}

pub fn get_status(data_dir: &Path) -> AiIntegrationStatus {
    let home = user_home_dir();
    inspect_status_in(home.as_deref(), data_dir)
}

pub fn install_integration_in(
    home: Option<&Path>,
    data_dir: &Path,
    targets: &[String],
    install_cli: bool,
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

    // If caller passed empty targets, install for all detected clients (plus Antigravity universal fallback)
    let effective_ids: Vec<String> = if targets.is_empty() {
        let detected: Vec<String> = CLIENT_SPECS
            .iter()
            .filter(|s| s.probe_dirs.iter().any(|p| home_dir.join(p).exists()))
            .map(|s| s.id.to_string())
            .collect();
        if detected.is_empty() {
            vec!["antigravity".to_string()]
        } else {
            detected
        }
    } else {
        targets.to_vec()
    };

    let mut installed_clients = Vec::new();
    for id in &effective_ids {
        let Some(spec) = CLIENT_SPECS.iter().find(|s| s.id == id.as_str()) else {
            return Err(format!("不支持的 AI 客户端目标：{id}"));
        };
        let dst = home_dir.join(spec.skill_rel);
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&dst, EMBEDDED_SKILL_MD).map_err(|e| format!("写入 {} 技能失败：{e}", spec.name))?;
        installed_clients.push(spec.id.to_string());
    }

    let status = inspect_status_in(Some(home_dir), data_dir);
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
) -> std::result::Result<AiInstallResult, String> {
    let home = user_home_dir();
    install_integration_in(home.as_deref(), data_dir, targets, true)
}

pub fn uninstall_client_skill_in(
    home: Option<&Path>,
    data_dir: &Path,
    target_id: &str,
) -> std::result::Result<AiIntegrationStatus, String> {
    let Some(home_dir) = home else {
        return Err("无法定位当前用户主目录".to_string());
    };
    let Some(spec) = CLIENT_SPECS.iter().find(|s| s.id == target_id) else {
        return Err(format!("未知的 AI 客户端目标：{target_id}"));
    };
    let dst = home_dir.join(spec.skill_rel);
    if dst.exists() {
        std::fs::remove_file(&dst).map_err(|e| e.to_string())?;
    }
    if let Some(parent) = dst.parent() {
        let _ = std::fs::remove_dir(parent); // removes only if empty
    }
    Ok(inspect_status_in(Some(home_dir), data_dir))
}

pub fn uninstall_client_skill(
    data_dir: &Path,
    target_id: &str,
) -> std::result::Result<AiIntegrationStatus, String> {
    let home = user_home_dir();
    uninstall_client_skill_in(home.as_deref(), data_dir, target_id)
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

        let st0 = inspect_status_in(Some(&home), &data);
        assert!(st0.clients.iter().find(|c| c.id == "claude").unwrap().detected);
        assert!(!st0.clients.iter().find(|c| c.id == "claude").unwrap().installed);

        let res = install_integration_in(Some(&home), &data, &[], false).unwrap();
        assert_eq!(res.installed_clients, vec!["claude".to_string()]);
        let cl = res.status.clients.iter().find(|c| c.id == "claude").unwrap();
        assert!(cl.installed && cl.up_to_date);

        // Unknown target must fail cleanly
        assert!(install_integration_in(Some(&home), &data, &["../evil".into()], false).is_err());

        let st2 = uninstall_client_skill_in(Some(&home), &data, "claude").unwrap();
        assert!(!st2.clients.iter().find(|c| c.id == "claude").unwrap().installed);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
