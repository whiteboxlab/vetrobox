use serde::{Deserialize, Serialize};
use std::io::Write;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

fn default_ipc_version() -> u32 {
    2
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IpcEndpoint {
    #[serde(default = "default_ipc_version")]
    pub version: u32,
    pub port: u16,
    #[serde(default)]
    pub base_url: String,
    pub token: String,
    pub pid: u32,
}

impl IpcEndpoint {
    pub fn effective_base_url(&self) -> String {
        if self.base_url.trim().is_empty() {
            format!("http://127.0.0.1:{}", self.port)
        } else {
            self.base_url.trim_end_matches('/').to_string()
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IpcEvent {
    pub token: String,
    pub event: String, // "db_changed" | "notify" | "show_main" | "toggle_pet" | "signal_arrived" | "modules_changed"
    pub actor: String,
    pub message: Option<String>,
    pub item_id: Option<String>,
    #[serde(default)]
    pub payload: Option<serde_json::Value>,
}

pub fn ipc_file_path(data_dir: &Path) -> PathBuf {
    data_dir.join("ipc.json")
}

pub fn read_ipc_endpoint(data_dir: &Path) -> Option<IpcEndpoint> {
    let raw = std::fs::read_to_string(ipc_file_path(data_dir)).ok()?;
    serde_json::from_str::<IpcEndpoint>(&raw).ok()
}

pub fn write_ipc_endpoint(data_dir: &Path, endpoint: &IpcEndpoint) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    let path = ipc_file_path(data_dir);
    let tmp = data_dir.join(format!("ipc.json.tmp.{}", uuid::Uuid::now_v7()));
    let body = serde_json::to_string(endpoint).unwrap_or_default();
    std::fs::write(&tmp, body)?;
    if std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::copy(&tmp, &path);
        let _ = std::fs::remove_file(&tmp);
    }
    Ok(())
}

pub fn remove_ipc_endpoint(data_dir: &Path) {
    let _ = std::fs::remove_file(ipc_file_path(data_dir));
}

/// Best-effort ultra-fast loopback notify from `vetrobox` CLI to the running Tauri desktop app.
/// Never fails CLI execution if the GUI is closed or stale.
pub fn try_notify_gui(
    data_dir: &Path,
    event: &str,
    actor: &str,
    message: Option<String>,
    item_id: Option<String>,
) -> bool {
    try_notify_gui_with_payload(data_dir, event, actor, message, item_id, None)
}

pub fn try_notify_gui_with_payload(
    data_dir: &Path,
    event: &str,
    actor: &str,
    message: Option<String>,
    item_id: Option<String>,
    payload: Option<serde_json::Value>,
) -> bool {
    let Some(ep) = read_ipc_endpoint(data_dir) else {
        return false;
    };
    let addr: SocketAddr = ([127, 0, 0, 1], ep.port).into();
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(80)) else {
        return false;
    };
    let _ = stream.set_write_timeout(Some(Duration::from_millis(120)));
    let ev = IpcEvent {
        token: ep.token,
        event: event.to_string(),
        actor: actor.to_string(),
        message,
        item_id,
        payload,
    };
    let Ok(line) = serde_json::to_string(&ev) else {
        return false;
    };
    stream.write_all(line.as_bytes()).is_ok() && stream.write_all(b"\n").is_ok()
}
