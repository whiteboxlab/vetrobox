//! Open `VetroPack Registry` protocol + SHA-256 verified remote download bridge.
//!
//! Keeps the main MIT repository 100% free of third-party / fan-art assets while delegating
//! ALL pack ID validation, strict VetroPack v2 schema/cycle/zip-bomb checks, atomic backup-swap
//! installation, and pack removal directly to the single source of truth in `vetrobox_core::pack`.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;
use vetrobox_core::pack::{
    install_pack_from_path_with_expected_id, remove_installed_pack,
    validate_pack_id as core_validate_pack_id,
};

pub const DEFAULT_REGISTRY_URL: &str =
    "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/registry.json";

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
}
