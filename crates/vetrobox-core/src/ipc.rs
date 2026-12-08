use serde::{Deserialize, Serialize};
use std::io::Write;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IpcEndpoint {
    pub port: u16,
    pub token: String,
    pub pid: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IpcEvent {
    pub token: String,
    pub event: String, // "db_changed" | "notify" | "show_main" | "toggle_pet"
    pub actor: String,
    pub message: Option<String>,
    pub item_id: Option<String>,
}

pub fn ipc_file_path(data_dir: &Path) -> PathBuf {
    data_dir.join("ipc.json")
}

pub fn write_ipc_endpoint(data_dir: &Path, endpoint: &IpcEndpoint) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    let path = ipc_file_path(data_dir);
    let tmp = data_dir.join("ipc.json.tmp");
    let body = serde_json::to_string(endpoint).unwrap_or_default();
    std::fs::write(&tmp, body)?;
    std::fs::rename(tmp, path)?;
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
    let path = ipc_file_path(data_dir);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return false;
    };
    let Ok(ep) = serde_json::from_str::<IpcEndpoint>(&raw) else {
        return false;
    };
    let addr: SocketAddr = ([127, 0, 0, 1], ep.port).into();
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(80)) else {
        return false;
    };
    let _ = stream.set_write_timeout(Some(Duration::from_millis(80)));
    let payload = IpcEvent {
        token: ep.token,
        event: event.to_string(),
        actor: actor.to_string(),
        message,
        item_id,
    };
    let Ok(line) = serde_json::to_string(&payload) else {
        return false;
    };
    stream.write_all(line.as_bytes()).is_ok() && stream.write_all(b"\n").is_ok()
}
