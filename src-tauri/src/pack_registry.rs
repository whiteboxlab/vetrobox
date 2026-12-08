//! Open `VetroPack Registry` protocol + safe SHA-256 verified ZIP pack installer.
//!
//! Keeps the main MIT repository 100% free of third-party / fan-art assets while allowing users
//! to browse, download, verify, import (`.zip`), and remove community character packs cleanly
//! from independent repositories (e.g. `whiteboxlab/vetrobox-packs` under CC BY-NC-SA 4.0)
//! or any custom `registry.json` URL.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use zip::ZipArchive;

pub const DEFAULT_REGISTRY_URL: &str =
    "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/registry.json";

const MAX_EXTRACTED_BYTES: u64 = 280 * 1024 * 1024; // 280 MB hard ceiling against zip bombs
const MAX_ARCHIVE_FILES: usize = 128;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryPackEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default)]
    pub license: String,
    #[serde(default)]
    pub credit: String,
    #[serde(default)]
    pub source_url: Option<String>,
    #[serde(default)]
    pub size_mb: f64,
    #[serde(default)]
    pub sha256: String,
    pub download_url: String,
    #[serde(default)]
    pub preview_url: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub installed: bool,
}

fn default_version() -> String {
    "1.0.0".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryManifest {
    #[serde(default = "default_schema")]
    pub schema_version: u32,
    #[serde(default)]
    pub registry_name: String,
    #[serde(default)]
    pub license_notice: String,
    #[serde(default)]
    pub packs: Vec<RegistryPackEntry>,
}

fn default_schema() -> u32 {
    1
}

pub fn validate_pack_id(id: &str) -> std::result::Result<(), String> {
    let s = id.trim();
    if s.is_empty() || s.len() > 48 {
        return Err("形象包 ID 长度无效（需 1–48 个字符）".to_string());
    }
    if s == "default-prism" {
        return Err("不能覆盖或删除内置默认主题 default-prism".to_string());
    }
    if !s
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        return Err(format!("形象包 ID 包含非法字符：{s}"));
    }
    Ok(())
}

pub fn validate_remote_url(raw: &str) -> std::result::Result<String, String> {
    let url = raw.trim();
    if url.is_empty() || url.chars().any(|c| c == '\0' || c == '\r' || c == '\n') {
        return Err("下载地址格式无效".to_string());
    }
    let ok_https = url.starts_with("https://");
    let ok_local = url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost");
    if !ok_https && !ok_local {
        return Err("出于安全考虑，仅支持 https://（或本机 localhost）地址".to_string());
    }
    Ok(url.to_string())
}

fn run_curl_download(url: &str, out_file: &Path, timeout_secs: u64) -> std::result::Result<(), String> {
    let safe_url = validate_remote_url(url)?;
    let curl_bin = if cfg!(target_os = "windows") {
        "curl.exe"
    } else {
        "curl"
    };
    let mut cmd = std::process::Command::new(curl_bin);
    cmd.args([
        "-fsSL",
        "--max-time",
        &timeout_secs.to_string(),
        "--connect-timeout",
        "15",
        "-o",
        &out_file.to_string_lossy(),
        &safe_url,
    ]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("无法调用系统下载器 ({curl_bin})：{e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("下载失败（退出码 {:?}）", out.status.code())
        } else {
            format!("下载失败：{stderr}")
        });
    }
    Ok(())
}

pub fn compute_file_sha256(path: &Path) -> std::result::Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

pub fn fetch_registry(
    registry_url: Option<&str>,
    packs_root: &Path,
) -> std::result::Result<RegistryManifest, String> {
    let url = registry_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_REGISTRY_URL);
    let tmp_path = std::env::temp_dir().join(format!("vetrobox-reg-{}.json", uuid::Uuid::now_v7()));
    let dl = run_curl_download(url, &tmp_path, 20);
    if let Err(e) = dl {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e);
    }
    let text = std::fs::read_to_string(&tmp_path).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&tmp_path);
    let raw = text?;
    let mut manifest: RegistryManifest =
        serde_json::from_str(&raw).map_err(|e| format!("扩展包清单 JSON 格式无效：{e}"))?;
    for entry in &mut manifest.packs {
        entry.installed = packs_root.join(&entry.id).join("pack.json").is_file();
    }
    Ok(manifest)
}

/// Sanitize a ZIP entry path and enforce strict zero-traversal boundaries.
fn sanitize_zip_rel_path(name: &str) -> std::result::Result<Option<PathBuf>, String> {
    if name.contains('\0') {
        return Err("压缩包内含非法空字节路径".to_string());
    }
    let normalized = name.replace('\\', "/");
    if normalized.starts_with('/') || normalized.contains(':') {
        return Err(format!("压缩包包含绝对路径或盘符：{name}"));
    }
    let mut out = PathBuf::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(seg) => out.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("检测到压缩包路径穿越攻击：{name}"));
            }
        }
    }
    if out.as_os_str().is_empty() {
        return Ok(None);
    }
    Ok(Some(out))
}

/// Inspect archive to find where `pack.json` sits (root or single top-level folder) and read its `id`.
fn locate_manifest_prefix(
    archive: &mut ZipArchive<std::fs::File>,
) -> std::result::Result<(Option<String>, String), String> {
    let mut candidates: Vec<(usize, Option<String>, usize)> = Vec::new();
    for i in 0..archive.len() {
        let f = archive.by_index(i).map_err(|e| e.to_string())?;
        if f.is_dir() {
            continue;
        }
        let Some(rel) = sanitize_zip_rel_path(f.name())? else {
            continue;
        };
        let parts: Vec<String> = rel
            .components()
            .filter_map(|c| match c {
                Component::Normal(s) => Some(s.to_string_lossy().to_string()),
                _ => None,
            })
            .collect();
        if parts.len() == 1 && parts[0].eq_ignore_ascii_case("pack.json") {
            candidates.push((i, None, 0));
        } else if parts.len() == 2 && parts[1].eq_ignore_ascii_case("pack.json") {
            candidates.push((i, Some(parts[0].clone()), 1));
        }
    }
    candidates.sort_by_key(|c| c.2);
    let Some((idx, prefix, _)) = candidates.first().cloned() else {
        return Err("压缩包中缺少顶层 pack.json，无法识别为有效的 VetroPack 形象包".to_string());
    };
    let mut f = archive.by_index(idx).map_err(|e| e.to_string())?;
    let mut txt = String::new();
    f.read_to_string(&mut txt)
        .map_err(|e| format!("读取 pack.json 失败：{e}"))?;
    let val: serde_json::Value =
        serde_json::from_str(&txt).map_err(|e| format!("pack.json JSON 语法无效：{e}"))?;
    let id = val
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "pack.json 缺少有效的 id 字段".to_string())?
        .to_string();
    validate_pack_id(&id)?;
    Ok((prefix, id))
}

/// Atomically and safely extract a `.zip` pack into `packs_root/<pack_id>`.
pub fn extract_pack_zip_safely(
    zip_path: &Path,
    packs_root: &Path,
    expected_pack_id: Option<&str>,
) -> std::result::Result<String, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("无法打开压缩包：{e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 ZIP 压缩包：{e}"))?;
    if archive.len() > MAX_ARCHIVE_FILES {
        return Err(format!("压缩包文件数超过上限 ({MAX_ARCHIVE_FILES})"));
    }

    let (strip_prefix, manifest_id) = locate_manifest_prefix(&mut archive)?;
    if let Some(exp) = expected_pack_id {
        validate_pack_id(exp)?;
        if manifest_id != exp {
            return Err(format!(
                "压缩包内的 pack.json id ({manifest_id}) 与目标 ({exp}) 不一致"
            ));
        }
    }

    std::fs::create_dir_all(packs_root).map_err(|e| e.to_string())?;
    let stage_dir = packs_root.join(format!(".staging-{}-{}", manifest_id, uuid::Uuid::now_v7()));
    std::fs::create_dir_all(&stage_dir).map_err(|e| e.to_string())?;

    let extract_res = (|| -> std::result::Result<(), String> {
        let mut total_bytes = 0u64;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            if entry.is_dir() {
                continue;
            }
            let Some(rel) = sanitize_zip_rel_path(entry.name())? else {
                continue;
            };
            let rel_stripped = if let Some(ref pref) = strip_prefix {
                match rel.strip_prefix(pref) {
                    Ok(sub) => sub.to_path_buf(),
                    Err(_) => continue, // skip unrelated files outside pack root (e.g. __MACOSX)
                }
            } else {
                rel
            };
            if rel_stripped.as_os_str().is_empty() {
                continue;
            }
            let dest = stage_dir.join(&rel_stripped);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut out = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = entry.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                total_bytes += n as u64;
                if total_bytes > MAX_EXTRACTED_BYTES {
                    return Err("压缩包解压体积超过 280 MB 安全上限，已终止".to_string());
                }
                std::io::Write::write_all(&mut out, &buf[..n]).map_err(|e| e.to_string())?;
            }
        }
        if !stage_dir.join("pack.json").is_file() {
            return Err("解压后缺少 pack.json".to_string());
        }
        Ok(())
    })();

    if let Err(err) = extract_res {
        let _ = std::fs::remove_dir_all(&stage_dir);
        return Err(err);
    }

    let final_dir = packs_root.join(&manifest_id);
    if final_dir.exists() {
        std::fs::remove_dir_all(&final_dir).map_err(|e| {
            let _ = std::fs::remove_dir_all(&stage_dir);
            format!("替换旧版本形象包失败（可能正被占用）：{e}")
        })?;
    }
    std::fs::rename(&stage_dir, &final_dir).map_err(|e| {
        let _ = std::fs::remove_dir_all(&stage_dir);
        format!("写入形象包目录失败：{e}")
    })?;

    Ok(manifest_id)
}

pub fn install_pack_from_url(
    packs_root: &Path,
    pack_id: &str,
    download_url: &str,
    expected_sha256: Option<&str>,
) -> std::result::Result<String, String> {
    validate_pack_id(pack_id)?;
    let tmp_zip = std::env::temp_dir().join(format!("vetrobox-pack-{}-{}.zip", pack_id, uuid::Uuid::now_v7()));
    if let Err(e) = run_curl_download(download_url, &tmp_zip, 240) {
        let _ = std::fs::remove_file(&tmp_zip);
        return Err(e);
    }
    if let Some(exp) = expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
        let actual = compute_file_sha256(&tmp_zip)?;
        if !actual.eq_ignore_ascii_case(exp) {
            let _ = std::fs::remove_file(&tmp_zip);
            return Err(format!(
                "SHA-256 校验失败（期望 {}…，实得 {}…），已自动丢弃可疑文件",
                &exp[..exp.len().min(12)],
                &actual[..actual.len().min(12)]
            ));
        }
    }
    let res = extract_pack_zip_safely(&tmp_zip, packs_root, Some(pack_id));
    let _ = std::fs::remove_file(&tmp_zip);
    res
}

pub fn remove_local_pack(packs_root: &Path, pack_id: &str) -> std::result::Result<(), String> {
    validate_pack_id(pack_id)?;
    let target = packs_root.join(pack_id);
    if !target.exists() {
        return Ok(());
    }
    std::fs::remove_dir_all(&target).map_err(|e| format!("卸载形象包失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn make_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let f = std::fs::File::create(path).unwrap();
        let mut zw = zip::ZipWriter::new(f);
        let opts = SimpleFileOptions::default();
        for (name, data) in entries {
            zw.start_file(*name, opts).unwrap();
            zw.write_all(data).unwrap();
        }
        zw.finish().unwrap();
    }

    #[test]
    fn zip_slip_and_bad_pack_ids_are_blocked() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-pack-sec-{}", uuid::Uuid::now_v7()));
        let packs = tmp.join("packs");
        std::fs::create_dir_all(&packs).unwrap();

        assert!(validate_pack_id("default-prism").is_err());
        assert!(validate_pack_id("../escape").is_err());
        assert!(validate_pack_id("Good_Pack-1").is_err()); // uppercase rejected
        assert!(validate_pack_id("dafeiyu_2k").is_ok());

        // Malicious zip-slip archive
        let evil_zip = tmp.join("evil.zip");
        make_zip(
            &evil_zip,
            &[
                ("pack.json", br#"{"id":"evil","name":"Evil"}"#),
                ("../../pwned.txt", b"boom"),
            ],
        );
        assert!(extract_pack_zip_safely(&evil_zip, &packs, Some("evil")).is_err());
        assert!(!tmp.join("pwned.txt").exists());

        // Valid wrapped folder pack extracts cleanly and strips wrapper folder
        let good_zip = tmp.join("good.zip");
        make_zip(
            &good_zip,
            &[
                ("demo_pack/pack.json", br#"{"id":"demo_pack","name":"Demo"}"#),
                ("demo_pack/chibi.png", b"png-bytes"),
            ],
        );
        let installed_id = extract_pack_zip_safely(&good_zip, &packs, None).unwrap();
        assert_eq!(installed_id, "demo_pack");
        assert!(packs.join("demo_pack").join("pack.json").is_file());
        assert!(packs.join("demo_pack").join("chibi.png").is_file());

        // Remove cleanly works; removing default-prism rejected
        remove_local_pack(&packs, "demo_pack").unwrap();
        assert!(!packs.join("demo_pack").exists());
        assert!(remove_local_pack(&packs, "default-prism").is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn remote_url_guard_and_sha256_tamper_rejection() {
        assert!(validate_remote_url("http://evil.example.com/a.zip").is_err());
        assert!(validate_remote_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_remote_url("https://example.com/ok\r\nX-Injected: 1").is_err());
        assert!(validate_remote_url("https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/registry.json").is_ok());
        assert!(validate_remote_url("http://127.0.0.1:18888/registry.json").is_ok());

        // Spin up a tiny loopback HTTP server serving a real manifest + real pack ZIP
        let tmp = std::env::temp_dir().join(format!("vetrobox-pack-http-{}", uuid::Uuid::now_v7()));
        let packs = tmp.join("packs");
        std::fs::create_dir_all(&packs).unwrap();

        let pack_zip = tmp.join("sample-v1.0.0.zip");
        make_zip(
            &pack_zip,
            &[
                ("sample/pack.json", br#"{"id":"sample","name":"Sample","renderer":"video"}"#),
                ("sample/chibi.png", b"fake-png-bytes"),
            ],
        );
        let good_sha = compute_file_sha256(&pack_zip).unwrap();
        let zip_bytes = std::fs::read(&pack_zip).unwrap();

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let manifest_json = format!(
            r#"{{"schema_version":1,"registry_name":"Test","license_notice":"CC","packs":[{{"id":"sample","name":"Sample","version":"1.0.0","license":"CC BY-NC-SA 4.0","size_mb":0.01,"sha256":"{}","download_url":"http://{}/sample.zip","tags":["test"]}}]}}"#,
            good_sha, addr
        );

        let srv_manifest = manifest_json.into_bytes();
        let srv_zip = zip_bytes.clone();
        let handle = std::thread::spawn(move || {
            for _ in 0..3 {
                let Ok((mut stream, _)) = listener.accept() else { break };
                let mut req_buf = [0u8; 2048];
                let n = stream.read(&mut req_buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&req_buf[..n]);
                let (ct, body): (&str, &[u8]) = if req.contains("GET /registry.json") {
                    ("application/json", &srv_manifest)
                } else {
                    ("application/zip", &srv_zip)
                };
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(body);
                let _ = stream.flush();
            }
        });

        let reg_url = format!("http://{addr}/registry.json");
        let manifest = fetch_registry(Some(&reg_url), &packs).unwrap();
        assert_eq!(manifest.packs.len(), 1);
        assert_eq!(manifest.packs[0].id, "sample");
        assert!(!manifest.packs[0].installed);

        // Tampered SHA-256 MUST be rejected and leave packs dir untouched
        let bad_sha = "0".repeat(64);
        assert!(install_pack_from_url(&packs, "sample", &manifest.packs[0].download_url, Some(&bad_sha)).is_err());
        assert!(!packs.join("sample").exists());

        // Exact SHA-256 MUST install atomically
        let installed = install_pack_from_url(
            &packs,
            "sample",
            &manifest.packs[0].download_url,
            Some(&manifest.packs[0].sha256),
        )
        .unwrap();
        assert_eq!(installed, "sample");
        assert!(packs.join("sample").join("pack.json").is_file());
        assert!(packs.join("sample").join("chibi.png").is_file());

        let _ = handle.join();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
