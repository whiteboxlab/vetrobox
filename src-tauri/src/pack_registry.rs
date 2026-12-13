//! Open `VetroPack Registry` protocol + SHA-256 verified remote download bridge.
//!
//! Keeps the main MIT repository 100% free of third-party / fan-art assets while delegating
//! ALL pack ID validation, strict VetroPack v2 schema/cycle/zip-bomb checks, atomic backup-swap
//! installation, and pack removal directly to the single source of truth in `vetrobox_core::pack`.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use vetrobox_core::pack::{
    install_pack_from_path_with_expected_id, remove_installed_pack,
    validate_pack_id as core_validate_pack_id,
};

pub const DEFAULT_REGISTRY_URL: &str =
    "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/registry.json";

pub const OFFICIAL_PREVIEW_PACK_IDS: [&str; 4] = [
    "dafeiyu",
    "hajimi",
    "daxiaojie",
    "xiaobailong",
];

const MAX_REGISTRY_JSON_BYTES: usize = 2 * 1024 * 1024;
const MAX_PREVIEW_IMAGE_BYTES: usize = 2 * 1024 * 1024;

pub fn preview_cache_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("preview-cache")
}

/// Validates that downloaded preview bytes represent a genuine WebP/PNG/JPEG image within size limits,
/// preventing captive-portal HTML or 404/502 error pages from poisoning local preview cache.
pub fn is_valid_image_bytes(bytes: &[u8]) -> bool {
    if bytes.len() < 32 || bytes.len() > MAX_PREVIEW_IMAGE_BYTES {
        return false;
    }
    let is_webp = &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP";
    let is_png = &bytes[0..8] == b"\x89PNG\r\n\x1a\n";
    let is_jpeg = bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF;
    is_webp || is_png || is_jpeg
}

pub fn build_preview_race_urls(pack_id: &str) -> Vec<String> {
    if validate_pack_id(pack_id).is_err() {
        return Vec::new();
    }
    vec![
        format!(
            "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/previews/{pack_id}-thumb.webp"
        ),
        format!(
            "https://fastly.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/previews/{pack_id}-thumb.webp"
        ),
        format!(
            "https://gcore.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/previews/{pack_id}-thumb.webp"
        ),
    ]
}

pub fn list_cached_preview_ids(data_dir: &Path) -> Vec<String> {
    let dir = preview_cache_dir(data_dir);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(stem) = name.strip_suffix(".webp") else {
            continue;
        };
        if validate_pack_id(stem).is_err() {
            continue;
        }
        if entry.metadata().map(|m| m.len() >= 32).unwrap_or(false) {
            ids.push(stem.to_string());
        }
    }
    ids.sort();
    ids
}

fn run_curl_fetch_bytes_cancellable(
    url: &str,
    connect_timeout_secs: u64,
    max_time_secs: u64,
    max_bytes: usize,
    compressed: bool,
    cancel: Option<&AtomicBool>,
) -> std::result::Result<Vec<u8>, String> {
    if cancel.is_some_and(|c| c.load(Ordering::Acquire)) {
        return Err("已取消".to_string());
    }
    let safe_url = validate_remote_url(url)?;
    let curl_bin = if cfg!(target_os = "windows") {
        "curl.exe"
    } else {
        "curl"
    };
    let tmp_out = std::env::temp_dir().join(format!("vetrobox-curl-out-{}.tmp", uuid::Uuid::now_v7()));
    let tmp_err = std::env::temp_dir().join(format!("vetrobox-curl-err-{}.tmp", uuid::Uuid::now_v7()));
    let out_file = std::fs::File::create(&tmp_out).map_err(|e| e.to_string())?;
    let err_file = std::fs::File::create(&tmp_err).map_err(|e| e.to_string())?;

    let mut cmd = std::process::Command::new(curl_bin);
    cmd.args(["-fsSL", "--noproxy", "127.0.0.1,localhost"]);
    if compressed {
        cmd.arg("--compressed");
    }
    cmd.args([
        "--connect-timeout",
        &connect_timeout_secs.to_string(),
        "--max-time",
        &max_time_secs.to_string(),
        &safe_url,
    ])
    .stdout(Stdio::from(out_file))
    .stderr(Stdio::from(err_file));
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_out);
            let _ = std::fs::remove_file(&tmp_err);
            return Err(format!("无法调用系统下载器 ({curl_bin})：{e}"));
        }
    };

    let status = loop {
        if cancel.is_some_and(|c| c.load(Ordering::Acquire)) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = std::fs::remove_file(&tmp_out);
            let _ = std::fs::remove_file(&tmp_err);
            return Err("竞速已有更快源完成，已终止慢速请求".to_string());
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&tmp_out);
                let _ = std::fs::remove_file(&tmp_err);
                return Err(format!("等待下载器退出失败：{e}"));
            }
        }
    };

    let err_txt = std::fs::read_to_string(&tmp_err).unwrap_or_default();
    let _ = std::fs::remove_file(&tmp_err);

    if !status.success() {
        let _ = std::fs::remove_file(&tmp_out);
        let stderr = err_txt.trim().to_string();
        return Err(if stderr.is_empty() {
            format!("下载失败（退出码 {:?}）", status.code())
        } else {
            format!("下载失败：{stderr}")
        });
    }

    let len = std::fs::metadata(&tmp_out).map(|m| m.len()).unwrap_or(0);
    if len > max_bytes as u64 {
        let _ = std::fs::remove_file(&tmp_out);
        return Err("下载内容体积超过安全上限".to_string());
    }
    let bytes = std::fs::read(&tmp_out).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&tmp_out);
    bytes
}

/// Races multiple mirror URLs in parallel for a single preview thumbnail and atomically persists
/// the first verified image payload to `cache_dir/<pack_id>.webp`, immediately cancelling slower
/// losing `curl` subprocesses once a valid image wins.
pub fn download_preview_to_cache_race(
    pack_id: &str,
    candidates: &[String],
    cache_dir: &Path,
) -> std::result::Result<PathBuf, String> {
    validate_pack_id(pack_id)?;
    let final_path = cache_dir.join(format!("{pack_id}.webp"));
    if final_path
        .metadata()
        .map(|m| m.is_file() && m.len() >= 32)
        .unwrap_or(false)
    {
        return Ok(final_path);
    }
    if candidates.is_empty() {
        return Err("无可用预览图地址".to_string());
    }
    std::fs::create_dir_all(cache_dir).map_err(|e| e.to_string())?;

    let cancel = Arc::new(AtomicBool::new(false));
    let (tx, rx) = std::sync::mpsc::channel::<std::result::Result<Vec<u8>, String>>();
    let total = candidates.len();
    for url in candidates {
        let tx = tx.clone();
        let url = url.clone();
        let cancel_bg = cancel.clone();
        std::thread::spawn(move || {
            let res = run_curl_fetch_bytes_cancellable(
                &url,
                6,
                12,
                MAX_PREVIEW_IMAGE_BYTES,
                false,
                Some(&cancel_bg),
            )
            .and_then(|bytes| {
                if is_valid_image_bytes(&bytes) {
                    Ok(bytes)
                } else {
                    Err("响应不是有效图片格式".to_string())
                }
            });
            let _ = tx.send(res);
        });
    }
    drop(tx);

    let mut last_err = "预览图拉取失败".to_string();
    for _ in 0..total {
        match rx.recv() {
            Ok(Ok(bytes)) => {
                cancel.store(true, Ordering::Release);
                let tmp = cache_dir.join(format!(".{pack_id}-{}.tmp", uuid::Uuid::now_v7()));
                std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
                if let Err(e) = std::fs::rename(&tmp, &final_path) {
                    let _ = std::fs::remove_file(&tmp);
                    // Another concurrent winner may already have placed final_path
                    if final_path
                        .metadata()
                        .map(|m| m.is_file() && m.len() >= 32)
                        .unwrap_or(false)
                    {
                        return Ok(final_path);
                    }
                    return Err(e.to_string());
                }
                return Ok(final_path);
            }
            Ok(Err(e)) => last_err = e,
            Err(_) => break,
        }
    }
    cancel.store(true, Ordering::Release);
    Err(last_err)
}

/// Expand a GitHub `raw.githubusercontent.com` URL into fast multi-CDN race candidates
/// (Fastly / Gcore / jsDelivr main + original GitHub raw fallback).
/// Custom domains and localhost URLs are returned verbatim as a single entry.
pub fn build_registry_candidate_urls(raw_url: &str) -> Vec<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if let Some(rest) = trimmed.strip_prefix("https://raw.githubusercontent.com/") {
        let mut parts = rest.splitn(4, '/');
        if let (Some(owner), Some(repo), Some(git_ref), Some(file_path)) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        {
            if !owner.is_empty()
                && !repo.is_empty()
                && !git_ref.is_empty()
                && !file_path.is_empty()
            {
                return vec![
                    format!("https://fastly.jsdelivr.net/gh/{owner}/{repo}@{git_ref}/{file_path}"),
                    format!("https://gcore.jsdelivr.net/gh/{owner}/{repo}@{git_ref}/{file_path}"),
                    format!("https://cdn.jsdelivr.net/gh/{owner}/{repo}@{git_ref}/{file_path}"),
                    trimmed.to_string(),
                ];
            }
        }
    }
    vec![trimmed.to_string()]
}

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
    core_validate_pack_id(id)
        .map(|_| ())
        .map_err(|e| e.to_string())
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

fn run_curl_download(
    url: &str,
    out_file: &Path,
    timeout_secs: u64,
) -> std::result::Result<(), String> {
    let safe_url = validate_remote_url(url)?;
    let curl_bin = if cfg!(target_os = "windows") {
        "curl.exe"
    } else {
        "curl"
    };
    let mut cmd = std::process::Command::new(curl_bin);
    cmd.args([
        "-fsSL",
        "--noproxy",
        "127.0.0.1,localhost",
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

fn run_curl_fetch_text(
    url: &str,
    connect_timeout_secs: u64,
    max_time_secs: u64,
    cancel: Option<&AtomicBool>,
) -> std::result::Result<String, String> {
    let bytes = run_curl_fetch_bytes_cancellable(
        url,
        connect_timeout_secs,
        max_time_secs,
        MAX_REGISTRY_JSON_BYTES,
        true,
        cancel,
    )?;
    String::from_utf8(bytes).map_err(|e| format!("扩展包清单编码无效：{e}"))
}

fn parse_registry_manifest(
    raw: &str,
    packs_root: &Path,
) -> std::result::Result<RegistryManifest, String> {
    let mut manifest: RegistryManifest =
        serde_json::from_str(raw).map_err(|e| format!("扩展包清单 JSON 格式无效：{e}"))?;
    for entry in &mut manifest.packs {
        entry.installed = packs_root.join(&entry.id).join("pack.json").is_file();
    }
    Ok(manifest)
}

pub fn fetch_registry_from_candidates(
    candidates: &[String],
    packs_root: &Path,
) -> std::result::Result<RegistryManifest, String> {
    if candidates.is_empty() {
        return Err("下载地址格式无效".to_string());
    }
    if candidates.len() == 1 {
        let raw = run_curl_fetch_text(&candidates[0], 10, 18, None)?;
        return parse_registry_manifest(&raw, packs_root);
    }

    // Parallel multi-CDN race: the first endpoint returning a valid manifest JSON wins immediately,
    // and slower losing `curl` processes are killed promptly via the shared cancellation flag.
    let cancel = Arc::new(AtomicBool::new(false));
    let (tx, rx) = std::sync::mpsc::channel::<std::result::Result<RegistryManifest, String>>();
    let total = candidates.len();
    for url in candidates {
        let tx = tx.clone();
        let url = url.clone();
        let packs_dir = packs_root.to_path_buf();
        let cancel_bg = cancel.clone();
        std::thread::spawn(move || {
            let res = run_curl_fetch_text(&url, 6, 12, Some(&cancel_bg))
                .and_then(|raw| parse_registry_manifest(&raw, &packs_dir));
            let _ = tx.send(res);
        });
    }
    drop(tx);

    let mut last_err = "扩展包清单拉取失败".to_string();
    for _ in 0..total {
        match rx.recv() {
            Ok(Ok(manifest)) => {
                cancel.store(true, Ordering::Release);
                return Ok(manifest);
            }
            Ok(Err(e)) => last_err = e,
            Err(_) => break,
        }
    }
    cancel.store(true, Ordering::Release);
    Err(last_err)
}

pub fn fetch_registry(
    registry_url: Option<&str>,
    packs_root: &Path,
) -> std::result::Result<RegistryManifest, String> {
    let url = registry_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_REGISTRY_URL);
    let candidates = build_registry_candidate_urls(url);
    fetch_registry_from_candidates(&candidates, packs_root)
}

/// Atomically validate (VetroPack v2) and extract a `.zip` pack into `packs_root/<pack_id>`.
pub fn extract_pack_zip_safely(
    zip_path: &Path,
    packs_root: &Path,
    expected_pack_id: Option<&str>,
) -> std::result::Result<String, String> {
    install_pack_from_path_with_expected_id(zip_path, packs_root, expected_pack_id)
        .map(|m| m.id)
        .map_err(|e| e.to_string())
}

pub fn install_pack_from_url(
    packs_root: &Path,
    pack_id: &str,
    download_url: &str,
    expected_sha256: Option<&str>,
) -> std::result::Result<String, String> {
    validate_pack_id(pack_id)?;
    let tmp_zip =
        std::env::temp_dir().join(format!("vetrobox-pack-{}-{}.zip", pack_id, uuid::Uuid::now_v7()));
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
    remove_installed_pack(packs_root, pack_id)
        .map(|_| ())
        .map_err(|e| format!("卸载形象包失败：{e}"))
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
    fn zip_slip_missing_idle_and_bad_pack_ids_are_blocked() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-pack-sec-{}", uuid::Uuid::now_v7()));
        let packs = tmp.join("packs");
        std::fs::create_dir_all(&packs).unwrap();

        assert!(validate_pack_id("default-prism").is_err());
        assert!(validate_pack_id("../escape").is_err());
        assert!(validate_pack_id("Good_Pack-1").is_err());
        assert!(validate_pack_id("dafeiyu_2k").is_ok());

        // Malicious zip-slip archive rejected cleanly
        let evil_zip = tmp.join("evil.zip");
        make_zip(
            &evil_zip,
            &[
                ("pack.json", br#"{"id":"evil","name":"Evil","chibi":"chibi.png"}"#),
                ("chibi.png", b"png"),
                ("../../pwned.txt", b"boom"),
            ],
        );
        assert!(extract_pack_zip_safely(&evil_zip, &packs, Some("evil")).is_err());
        assert!(!tmp.join("pwned.txt").exists());

        // Broken pack missing idle media MUST be rejected by unified v2 validator (prevents silent prism fallback!)
        let broken_zip = tmp.join("broken.zip");
        make_zip(
            &broken_zip,
            &[("broken/pack.json", br#"{"schema_version":2,"id":"broken","name":"Broken"}"#)],
        );
        assert!(extract_pack_zip_safely(&broken_zip, &packs, Some("broken")).is_err());
        assert!(!packs.join("broken").exists());

        // Valid wrapped folder pack extracts cleanly and strips wrapper folder
        let good_zip = tmp.join("good.zip");
        make_zip(
            &good_zip,
            &[
                (
                    "demo_pack/pack.json",
                    br#"{"schema_version":2,"id":"demo_pack","name":"Demo","states":{"idle":{"image":"chibi.png"}}}"#,
                ),
                ("demo_pack/chibi.png", b"png-bytes"),
            ],
        );
        let installed_id = extract_pack_zip_safely(&good_zip, &packs, None).unwrap();
        assert_eq!(installed_id, "demo_pack");
        assert!(packs.join("demo_pack").join("pack.json").is_file());
        assert!(packs.join("demo_pack").join("chibi.png").is_file());

        // Mismatched expected_pack_id MUST be rejected before touching existing pack
        assert!(extract_pack_zip_safely(&good_zip, &packs, Some("other_pack")).is_err());
        assert!(!packs.join("other_pack").exists());
        assert!(packs.join("demo_pack").join("pack.json").is_file());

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
        assert!(validate_remote_url(
            "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/registry.json"
        )
        .is_ok());
        assert!(validate_remote_url("http://127.0.0.1:18888/registry.json").is_ok());

        let tmp = std::env::temp_dir().join(format!("vetrobox-pack-http-{}", uuid::Uuid::now_v7()));
        let packs = tmp.join("packs");
        std::fs::create_dir_all(&packs).unwrap();

        let pack_zip = tmp.join("sample-v2.0.0.zip");
        make_zip(
            &pack_zip,
            &[
                (
                    "sample/pack.json",
                    br#"{"schema_version":2,"id":"sample","name":"Sample","renderer":"image","states":{"idle":{"image":"chibi.png"}}}"#,
                ),
                ("sample/chibi.png", b"fake-png-bytes"),
            ],
        );
        let good_sha = compute_file_sha256(&pack_zip).unwrap();
        let zip_bytes = std::fs::read(&pack_zip).unwrap();

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let manifest_json = format!(
            r#"{{"schema_version":2,"registry_name":"Test","license_notice":"CC","packs":[{{"id":"sample","name":"Sample","version":"2.0.0","license":"CC BY-NC-SA 4.0","size_mb":0.01,"sha256":"{}","download_url":"http://{}/sample.zip","tags":["test"]}}]}}"#,
            good_sha, addr
        );

        let srv_manifest = manifest_json.into_bytes();
        let srv_zip = zip_bytes.clone();
        let handle = std::thread::spawn(move || {
            for _ in 0..3 {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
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
        assert!(install_pack_from_url(
            &packs,
            "sample",
            &manifest.packs[0].download_url,
            Some(&bad_sha)
        )
        .is_err());
        assert!(!packs.join("sample").exists());

        // Exact SHA-256 MUST install atomically with v2 validation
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

    #[test]
    fn registry_candidate_urls_expand_github_raw_and_keep_custom_verbatim() {
        let expanded = build_registry_candidate_urls(DEFAULT_REGISTRY_URL);
        assert_eq!(expanded.len(), 4);
        assert_eq!(
            expanded[0],
            "https://fastly.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/registry.json"
        );
        assert_eq!(
            expanded[1],
            "https://gcore.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/registry.json"
        );
        assert_eq!(
            expanded[2],
            "https://cdn.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/registry.json"
        );
        assert_eq!(expanded[3], DEFAULT_REGISTRY_URL);

        // Custom domains & localhost must NEVER be rewritten
        assert_eq!(
            build_registry_candidate_urls("https://packs.example.com/registry.json"),
            vec!["https://packs.example.com/registry.json".to_string()]
        );
        assert_eq!(
            build_registry_candidate_urls("http://127.0.0.1:18888/registry.json"),
            vec!["http://127.0.0.1:18888/registry.json".to_string()]
        );
        assert!(build_registry_candidate_urls("   ").is_empty());
    }

    #[test]
    fn multi_cdn_race_wins_immediately_when_other_endpoints_fail_or_stall() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-race-{}", uuid::Uuid::now_v7()));
        let packs = tmp.join("packs");
        std::fs::create_dir_all(&packs).unwrap();

        // Endpoint 1: returns HTTP 500 error immediately
        let l_err = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr_err = l_err.local_addr().unwrap();
        let h_err = std::thread::spawn(move || {
            if let Ok((mut s, _)) = l_err.accept() {
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf);
                let _ = s.write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 4\r\nConnection: close\r\n\r\nfail");
                let _ = s.flush();
            }
        });

        // Endpoint 2: stalls for 3 seconds before answering (simulating throttled GitHub raw)
        let l_slow = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr_slow = l_slow.local_addr().unwrap();
        let h_slow = std::thread::spawn(move || {
            if let Ok((mut s, _)) = l_slow.accept() {
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf);
                std::thread::sleep(std::time::Duration::from_secs(3));
                let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
                let _ = s.flush();
            }
        });

        // Endpoint 3: fast healthy CDN mirror returning valid manifest JSON immediately
        let l_fast = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr_fast = l_fast.local_addr().unwrap();
        let body = br#"{"schema_version":2,"registry_name":"FastMirror","license_notice":"CC","packs":[{"id":"dafeiyu","name":"dafeiyu","version":"2.0.0","download_url":"https://example.com/a.zip"}]}"#;
        let h_fast = std::thread::spawn(move || {
            if let Ok((mut s, _)) = l_fast.accept() {
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf);
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = s.write_all(header.as_bytes());
                let _ = s.write_all(body);
                let _ = s.flush();
            }
        });

        let candidates = vec![
            format!("http://{addr_err}/registry.json"),
            format!("http://{addr_slow}/registry.json"),
            format!("http://{addr_fast}/registry.json"),
        ];

        let t0 = std::time::Instant::now();
        let manifest = fetch_registry_from_candidates(&candidates, &packs).unwrap();
        let elapsed = t0.elapsed();

        assert_eq!(manifest.registry_name, "FastMirror");
        assert_eq!(manifest.packs.len(), 1);
        assert_eq!(manifest.packs[0].id, "dafeiyu");
        // Must NOT wait for the 3-second stalled endpoint!
        assert!(
            elapsed < std::time::Duration::from_millis(2000),
            "expected race to return immediately via fast endpoint, took {:?}",
            elapsed
        );

        let _ = h_err.join();
        let _ = h_fast.join();
        drop(h_slow);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn preview_image_magic_validator_blocks_html_and_short_payloads() {
        assert!(!is_valid_image_bytes(b""));
        assert!(!is_valid_image_bytes(b"<html><body>404 Not Found</body></html>"));
        assert!(!is_valid_image_bytes(b"RIFF\x00\x00\x00\x00WEBP")); // too short (<32 bytes)

        let mut webp = b"RIFF\x24\x00\x00\x00WEBPVP8 ".to_vec();
        webp.resize(64, 0xAB);
        assert!(is_valid_image_bytes(&webp));

        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.resize(64, 0x00);
        assert!(is_valid_image_bytes(&png));

        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0];
        jpg.resize(64, 0x11);
        assert!(is_valid_image_bytes(&jpg));
    }

    #[test]
    fn preview_cache_race_persists_first_valid_webp_ignoring_hijacked_html_and_slow_mirror() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-prev-race-{}", uuid::Uuid::now_v7()));
        let cache = preview_cache_dir(&tmp);

        // Mirror 1: HTTP 200 captive-portal HTML (must be rejected by magic check!)
        let l_html = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr_html = l_html.local_addr().unwrap();
        let h_html = std::thread::spawn(move || {
            if let Ok((mut s, _)) = l_html.accept() {
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf);
                let body = b"<html><body>ISP captive portal hijacked page</body></html>";
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = s.write_all(hdr.as_bytes());
                let _ = s.write_all(body);
                let _ = s.flush();
            }
        });

        // Mirror 2: stalls 3s
        let l_slow = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr_slow = l_slow.local_addr().unwrap();
        let h_slow = std::thread::spawn(move || {
            if let Ok((mut s, _)) = l_slow.accept() {
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf);
                std::thread::sleep(std::time::Duration::from_secs(3));
                let _ = s.write_all(b"HTTP/1.1 504 Timeout\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            }
        });

        // Mirror 3: fast valid WebP bytes
        let l_ok = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr_ok = l_ok.local_addr().unwrap();
        let mut good_webp = b"RIFF\x38\x00\x00\x00WEBPVP8 ".to_vec();
        good_webp.resize(96, 0x42);
        let serve_webp = good_webp.clone();
        let h_ok = std::thread::spawn(move || {
            if let Ok((mut s, _)) = l_ok.accept() {
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf);
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: image/webp\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    serve_webp.len()
                );
                let _ = s.write_all(hdr.as_bytes());
                let _ = s.write_all(&serve_webp);
                let _ = s.flush();
            }
        });

        let candidates = vec![
            format!("http://{addr_html}/dafeiyu-thumb.webp"),
            format!("http://{addr_slow}/dafeiyu-thumb.webp"),
            format!("http://{addr_ok}/dafeiyu-thumb.webp"),
        ];

        let t0 = std::time::Instant::now();
        let cached_path = download_preview_to_cache_race("dafeiyu", &candidates, &cache).unwrap();
        let elapsed = t0.elapsed();

        assert_eq!(std::fs::read(&cached_path).unwrap(), good_webp);
        assert_eq!(list_cached_preview_ids(&tmp), vec!["dafeiyu".to_string()]);
        assert!(
            elapsed < std::time::Duration::from_millis(2000),
            "preview race should win via fast valid mirror immediately, took {:?}",
            elapsed
        );

        let _ = h_html.join();
        let _ = h_ok.join();
        drop(h_slow);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn cancellable_curl_kills_stalled_loser_promptly() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let _srv = std::thread::spawn(move || {
            if let Ok((mut s, _)) = listener.accept() {
                let mut buf = [0u8; 256];
                let _ = s.read(&mut buf);
                std::thread::sleep(Duration::from_secs(8));
            }
        });

        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_trigger = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(180));
            cancel_trigger.store(true, Ordering::Release);
        });

        let t0 = std::time::Instant::now();
        let res = run_curl_fetch_bytes_cancellable(
            &format!("http://{addr}/slow.webp"),
            6,
            10,
            MAX_PREVIEW_IMAGE_BYTES,
            false,
            Some(&cancel),
        );
        let elapsed = t0.elapsed();
        assert!(res.is_err(), "cancelled stalled curl must return Err");
        assert!(
            elapsed < Duration::from_secs(2),
            "cancelled stalled curl must terminate promptly instead of waiting 8-10s, took {:?}",
            elapsed
        );
    }
}
