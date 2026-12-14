mod ai_integration;
mod host_platform;
mod module_launcher;
mod pack_registry;

use base64::Engine as _;
use chrono::{Local, Timelike};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State, Theme};
use vetrobox_core::ipc::remove_ipc_endpoint;
use vetrobox_core::skill_sync;
use vetrobox_core::time_util::{logical_date_for_ms, now_ms};
use vetrobox_core::*;

const MAX_MISSED_NOTICES: usize = 10;
const PET_POS_DEBOUNCE_MS: u64 = 350;
const MIN_VALID_PET_COORD: i32 = -10_000;

fn is_valid_pet_coord(x: i32, y: i32) -> bool {
    x >= MIN_VALID_PET_COORD && y >= MIN_VALID_PET_COORD
}

#[derive(Debug, PartialEq, Eq)]
enum PetPosWorkerAction {
    Wait(Duration),
    Flush((i32, i32)),
    Stop,
}

/// Coalesces high-frequency 60–144Hz Windows `WindowEvent::Moved` events into a single
/// debounced SQLite write (zero SQLite lock contention while dragging) while guaranteeing
/// immediate flush on drop / expand / hide / quit.
#[derive(Debug, Default)]
struct PetPositionTracker {
    pending: Option<(i32, i32)>,
    last_persisted: Option<(i32, i32)>,
    last_moved_at: Option<Instant>,
    worker_running: bool,
}

impl PetPositionTracker {
    fn with_initial(x: i32, y: i32) -> Self {
        let initial = if is_valid_pet_coord(x, y) && !(x == -1 && y == -1) {
            Some((x, y))
        } else {
            None
        };
        Self {
            pending: None,
            last_persisted: initial,
            last_moved_at: None,
            worker_running: false,
        }
    }

    /// Record a window move in memory only. Returns `true` iff the caller should spawn the
    /// single-flight debounce worker thread.
    fn record_move(&mut self, x: i32, y: i32, now: Instant) -> bool {
        if !is_valid_pet_coord(x, y) {
            return false;
        }
        let pos = (x, y);
        if self.pending == Some(pos) || (self.pending.is_none() && self.last_persisted == Some(pos))
        {
            return false;
        }
        self.pending = Some(pos);
        self.last_moved_at = Some(now);
        if !self.worker_running {
            self.worker_running = true;
            true
        } else {
            false
        }
    }

    fn next_worker_action(&mut self, now: Instant, debounce: Duration) -> PetPosWorkerAction {
        let Some(pos) = self.pending else {
            self.worker_running = false;
            return PetPosWorkerAction::Stop;
        };
        if self.last_persisted == Some(pos) {
            self.pending = None;
            self.worker_running = false;
            return PetPosWorkerAction::Stop;
        }
        let elapsed = self
            .last_moved_at
            .map(|t| now.saturating_duration_since(t))
            .unwrap_or(debounce);
        if elapsed < debounce {
            return PetPosWorkerAction::Wait(debounce - elapsed);
        }
        PetPosWorkerAction::Flush(pos)
    }

    fn complete_worker_flush(&mut self, flushed: (i32, i32), ok: bool) -> bool {
        if ok {
            self.last_persisted = Some(flushed);
            if self.pending == Some(flushed) {
                self.pending = None;
            }
        } else if self.pending == Some(flushed) {
            // Avoid infinite hot-retry loop on persistent IO error; next move/save will retry.
            self.pending = None;
        }
        if self.pending.is_some() {
            true
        } else {
            self.worker_running = false;
            false
        }
    }

    /// Immediately claim the latest valid coordinate for synchronous flush (e.g. drag end,
    /// expand to main, hide to tray, or quit). Clears `pending` so the debounce worker won't
    /// issue a duplicate SQLite write.
    fn take_immediate_flush(&mut self, observed: Option<(i32, i32)>) -> Option<(i32, i32)> {
        let candidate = observed
            .filter(|&(x, y)| is_valid_pet_coord(x, y))
            .or(self.pending)?;
        if self.last_persisted == Some(candidate) {
            if self.pending == Some(candidate) {
                self.pending = None;
            }
            return None;
        }
        self.pending = None;
        Some(candidate)
    }

    fn mark_persisted(&mut self, pos: (i32, i32)) {
        self.last_persisted = Some(pos);
        if self.pending == Some(pos) {
            self.pending = None;
        }
    }
}

/// Push an ephemeral `vb notify` into the tray in-memory ring buffer, evicting oldest entries
/// strictly above `cap` and returning the resulting queue length.
fn push_missed_notice(
    queue: &mut VecDeque<TransientNotice>,
    notice: TransientNotice,
    cap: usize,
) -> usize {
    if cap == 0 {
        queue.clear();
        return 0;
    }
    while queue.len() >= cap {
        queue.pop_front();
    }
    queue.push_back(notice);
    queue.len()
}

struct AppState {
    store: Arc<Mutex<Store>>,
    data_dir: PathBuf,
    /// Pure in-memory ring buffer of ephemeral `vb notify` reminders received while minimized to tray.
    /// Never written to SQLite; cleared on read or app exit. Zero native Windows notifications.
    missed_notices: Arc<Mutex<VecDeque<TransientNotice>>>,
    /// Gates frontend cold-start reveal (`reveal_main_if_allowed`) so `--minimized` /
    /// `start_minimized_to_pet` startups NEVER flash open the main window on cached first-frame paint.
    allow_initial_reveal: AtomicBool,
    /// Debounced in-memory tracker preventing 60–144Hz SQLite write storms during pet drags.
    pet_pos: Arc<Mutex<PetPositionTracker>>,
    /// Zero-orphan lifecycle manager for local-linked `local_app` sub-workbench servers.
    module_launcher: Arc<module_launcher::ModuleProcessManager>,
}

#[cfg(target_os = "windows")]
fn system_prefers_light_theme() -> bool {
    const HKEY_CURRENT_USER: isize = -2147483647; // 0x8000_0001
    const RRF_RT_REG_DWORD: u32 = 0x0000_0010;
    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(
            hkey: isize,
            subkey: *const u16,
            value: *const u16,
            flags: u32,
            pdw_type: *mut u32,
            pv_data: *mut u8,
            pcb_data: *mut u32,
        ) -> i32;
    }
    let subkey: Vec<u16> =
        "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\0"
            .encode_utf16()
            .collect();
    let val_name: Vec<u16> = "AppsUseLightTheme\0".encode_utf16().collect();
    let mut data: u32 = 0;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;
    // SAFETY: All pointers are valid, null-terminated UTF-16 / properly sized u32 out buffer.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            val_name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut data as *mut u32).cast::<u8>(),
            &mut size,
        )
    };
    status == 0 && data != 0
}

#[cfg(not(target_os = "windows"))]
fn system_prefers_light_theme() -> bool {
    false
}

/// Map UI theme (`"obsidian"` | `"daylight"` | `"system"`) to the exact Win32 HWND + WebView2
/// `DefaultBackgroundColor` and Windows DWM dark/light frame mode so hiding/showing the main
/// window NEVER flashes white (in dark mode) or black (in light mode).
fn theme_to_window_style_with_system(theme: &str, system_is_light: bool) -> (Color, Theme) {
    match theme.trim().to_ascii_lowercase().as_str() {
        "daylight" | "light" => (Color(244, 244, 246, 255), Theme::Light), // #f4f4f6
        "system" if system_is_light => (Color(244, 244, 246, 255), Theme::Light),
        _ => (Color(11, 12, 14, 255), Theme::Dark),                         // #0b0c0e
    }
}

fn theme_to_window_style(theme: &str) -> (Color, Theme) {
    let sys_light = if theme.trim().eq_ignore_ascii_case("system") {
        system_prefers_light_theme()
    } else {
        false
    };
    theme_to_window_style_with_system(theme, sys_light)
}

fn apply_main_window_theme(win: &tauri::WebviewWindow, theme: &str) {
    let (bg, dwm_theme) = theme_to_window_style(theme);
    let _ = win.set_background_color(Some(bg));
    let _ = win.set_theme(Some(dwm_theme));
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WallpaperInfo {
    pub path: Option<String>,
    pub data_url: Option<String>,
}

fn packs_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("packs")
}

fn err_str<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn emit_db_changed(app: &AppHandle, actor: &str, message: Option<String>, item_id: Option<String>) {
    let _ = app.emit(
        "vetrobox://db-changed",
        serde_json::json!({
            "actor": actor,
            "message": message,
            "item_id": item_id,
            "ts": now_ms(),
        }),
    );
}

#[cfg(target_os = "windows")]
fn apply_windows_autostart(enabled: bool, minimized: bool) -> std::result::Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    if !enabled {
        let _ = Command::new("reg")
            .args(["delete", key, "/v", "VetroBox", "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(err_str)?;
    let cmd_val = if minimized {
        format!("\"{}\" --minimized", exe.display())
    } else {
        format!("\"{}\"", exe.display())
    };
    let out = Command::new("reg")
        .args(["add", key, "/v", "VetroBox", "/t", "REG_SZ", "/d", &cmd_val, "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(err_str)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).to_string());
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn apply_windows_autostart(_enabled: bool, _minimized: bool) -> std::result::Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn read_windows_wallpaper() -> WallpaperInfo {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = Command::new("reg")
        .args(["query", r"HKCU\Control Panel\Desktop", "/v", "WallPaper"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(o) = out else {
        return WallpaperInfo { path: None, data_url: None };
    };
    let txt = String::from_utf8_lossy(&o.stdout);
    let found = txt.lines().find_map(|line| {
        let idx = line.find("REG_SZ")?;
        let val = line[idx + 6..].trim();
        if !val.is_empty() && Path::new(val).exists() {
            Some(val.to_string())
        } else {
            None
        }
    });
    let Some(wp_path) = found else {
        return WallpaperInfo { path: None, data_url: None };
    };
    // Skip very large (>8 MB) raw BMPs to stay snappy
    let meta_ok = std::fs::metadata(&wp_path)
        .map(|m| m.len() <= 8 * 1024 * 1024)
        .unwrap_or(false);
    if !meta_ok {
        return WallpaperInfo { path: Some(wp_path), data_url: None };
    }
    let lower = wp_path.to_lowercase();
    let mime = if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else {
        "image/jpeg"
    };
    let data_url = std::fs::read(&wp_path).ok().map(|bytes| {
        format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
    });
    WallpaperInfo { path: Some(wp_path), data_url }
}

#[cfg(not(target_os = "windows"))]
fn read_windows_wallpaper() -> WallpaperInfo {
    WallpaperInfo { path: None, data_url: None }
}

#[tauri::command]
fn get_bootstrap(state: State<'_, AppState>) -> std::result::Result<serde_json::Value, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let now = now_ms();
    let rollover = s.run_rollover(now).map_err(err_str)?;
    let settings = s.get_settings().map_err(err_str)?;
    let items = s.list_items(false).map_err(err_str)?;
    let dailies = s.list_daily_views(&rollover.logical_today).map_err(err_str)?;
    let today_d = vetrobox_core::time_util::parse_date(&rollover.logical_today)
        .unwrap_or_else(|| chrono::Local::now().date_naive());
    let from_d = (today_d - chrono::Duration::days(13)).format("%Y-%m-%d").to_string();
    let occurrences = s.list_occurrences_range(&from_d, &rollover.logical_today).map_err(err_str)?;
    let focus = s.get_active_focus_at(now).map_err(err_str)?;
    let active_focus_sessions = s.list_active_focus_at(now).map_err(err_str)?;
    let (today_win_start, today_win_end) = vetrobox_core::time_util::day_range_ms(
        &rollover.logical_today,
        settings.rollover_hour,
        settings.rollover_minute,
    )
    .unwrap_or((now - 86_400_000, now + 1));
    let today_focus_sec = s
        .focus_union_ms_in_window(today_win_start, today_win_end, now)
        .unwrap_or(0)
        / 1000;
    let item_focus_sec = s.item_focus_totals_at(now).unwrap_or_default();
    let audit = s.list_audit(40).map_err(err_str)?;
    let analytics = s.analytics(7, Some(now)).map_err(err_str)?;
    let _ = s.expire_stale_signals(now);
    let modules = s.list_modules(true).map_err(err_str)?;
    let pulse_widgets = s.list_pulse_widgets(now).map_err(err_str)?;
    let signals = s.list_signals(now, false).map_err(err_str)?;
    let ideas = s.list_ideas(None, 200).map_err(err_str)?;
    let missed_notices: Vec<TransientNotice> = state
        .missed_notices
        .lock()
        .map(|q| q.iter().cloned().collect())
        .unwrap_or_default();
    Ok(serde_json::json!({
        "settings": settings,
        "rollover": rollover,
        "items": items,
        "dailies": dailies,
        "occurrences": occurrences,
        "active_focus": focus,
        "active_focus_sessions": active_focus_sessions,
        "today_focus_sec": today_focus_sec,
        "item_focus_sec": item_focus_sec,
        "audit": audit,
        "analytics": analytics,
        "packs_dir": packs_dir(&state.data_dir).display().to_string(),
        "data_dir": state.data_dir.display().to_string(),
        "modules": modules,
        "pulse_widgets": pulse_widgets,
        "signals": signals,
        "ideas": ideas,
        "missed_notices": missed_notices,
    }))
}

#[tauri::command]
fn get_pet_sync_state(state: State<'_, AppState>) -> std::result::Result<PetSyncState, String> {
    let s = state.store.lock().map_err(err_str)?;
    s.get_pet_sync_state().map_err(err_str)
}

#[tauri::command]
fn sync_window_theme(app: AppHandle, theme: String) -> std::result::Result<(), String> {
    if let Some(mw) = app.get_webview_window("main") {
        apply_main_window_theme(&mw, &theme);
    }
    Ok(())
}

#[tauri::command]
fn reveal_main_if_allowed(
    app: AppHandle,
    state: State<'_, AppState>,
) -> std::result::Result<bool, String> {
    if !state.allow_initial_reveal.swap(false, Ordering::AcqRel) {
        return Ok(false);
    }
    if let Some(mw) = app.get_webview_window("main") {
        let _ = mw.emit("vetrobox://main-visible", true);
        let _ = mw.show();
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
fn create_idea(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateIdeaInput,
) -> std::result::Result<Idea, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let idea = s.create_idea(input, &ActorContext::default()).map_err(err_str)?;
    emit_db_changed(&app, "manual", None, None);
    Ok(idea)
}

#[tauri::command]
fn update_idea(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    patch: UpdateIdeaInput,
) -> std::result::Result<Idea, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let idea = s.update_idea(&id, patch, &ActorContext::default()).map_err(err_str)?;
    emit_db_changed(&app, "manual", None, None);
    Ok(idea)
}

#[tauri::command]
fn delete_idea(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> std::result::Result<Idea, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let idea = s.delete_idea(&id, &ActorContext::default()).map_err(err_str)?;
    emit_db_changed(&app, "manual", None, None);
    Ok(idea)
}

#[tauri::command]
fn promote_idea(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    target_kind: TimeKind,
    effort: Option<TaskEffort>,
    start_at: Option<i64>,
    due_at: Option<i64>,
) -> std::result::Result<Item, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let it = s
        .promote_idea(&id, target_kind, effort, start_at, due_at, &ActorContext::default())
        .map_err(err_str)?;
    emit_db_changed(&app, "manual", Some(format!("灵感转为任务：{}", it.title)), Some(it.id.clone()));
    Ok(it)
}

#[tauri::command]
fn drain_missed_notices(state: State<'_, AppState>) -> std::result::Result<Vec<TransientNotice>, String> {
    let mut q = state.missed_notices.lock().map_err(err_str)?;
    let out: Vec<TransientNotice> = q.drain(..).collect();
    Ok(out)
}

#[tauri::command]
fn create_item(app: AppHandle, state: State<'_, AppState>, input: CreateItemInput) -> std::result::Result<Item, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let actor = ActorContext {
        actor: input.source.as_ref().map(|x| x.agent.clone()).unwrap_or_else(|| "manual".into()),
        session_id: input.source.as_ref().and_then(|x| x.session_id.clone()),
    };
    let it = s.create_item(input, &actor).map_err(err_str)?;
    emit_db_changed(&app, &actor.actor, Some(format!("新增：{}", it.title)), Some(it.id.clone()));
    Ok(it)
}

#[tauri::command]
fn update_item(app: AppHandle, state: State<'_, AppState>, id: String, patch: UpdateItemInput) -> std::result::Result<Item, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let it = s.update_item(&id, patch, &ActorContext::default()).map_err(err_str)?;
    emit_db_changed(&app, "manual", None, Some(it.id.clone()));
    Ok(it)
}

#[tauri::command]
fn complete_item(app: AppHandle, state: State<'_, AppState>, id: String, note: Option<String>) -> std::result::Result<Item, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let it = s.complete_item(&id, note, &ActorContext::default()).map_err(err_str)?;
    emit_db_changed(&app, "manual", Some(format!("完成：{}", it.title)), Some(it.id.clone()));
    Ok(it)
}

#[tauri::command]
fn skip_item(app: AppHandle, state: State<'_, AppState>, id: String, reason: Option<String>) -> std::result::Result<Item, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let it = s.skip_item(&id, reason, &ActorContext::default()).map_err(err_str)?;
    emit_db_changed(&app, "manual", None, Some(it.id.clone()));
    Ok(it)
}

#[tauri::command]
fn defer_item(app: AppHandle, state: State<'_, AppState>, id: String, start_at: Option<i64>, due_at: Option<i64>) -> std::result::Result<Item, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let it = s.defer_item(&id, start_at, due_at, &ActorContext::default()).map_err(err_str)?;
    emit_db_changed(&app, "manual", None, Some(it.id.clone()));
    Ok(it)
}

#[tauri::command]
fn delete_item(app: AppHandle, state: State<'_, AppState>, id: String) -> std::result::Result<Item, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let it = s.delete_item(&id, &ActorContext::default()).map_err(err_str)?;
    emit_db_changed(&app, "manual", Some(format!("已删除：{}", it.title)), Some(it.id.clone()));
    Ok(it)
}

#[tauri::command]
fn settle_daily(
    app: AppHandle,
    state: State<'_, AppState>,
    item_id: String,
    logical_date: String,
    status: ItemStatus,
    note: Option<String>,
    skip_reason: Option<String>,
) -> std::result::Result<DailyOccurrence, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let occ = s
        .settle_daily_occurrence(&item_id, &logical_date, status, note, skip_reason, &ActorContext::default())
        .map_err(err_str)?;
    emit_db_changed(&app, "manual", None, Some(item_id));
    Ok(occ)
}

#[tauri::command]
fn start_focus(app: AppHandle, state: State<'_, AppState>, item_id: Option<String>, mode: String, target_min: Option<i64>) -> std::result::Result<FocusSession, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let fs = s.start_focus(item_id.as_deref(), &mode, target_min).map_err(err_str)?;
    emit_db_changed(&app, "manual", Some("开始计时".into()), fs.item_id.clone());
    Ok(fs)
}

#[tauri::command]
fn pause_focus(app: AppHandle, state: State<'_, AppState>, session_id: String) -> std::result::Result<FocusSession, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let fs = s.pause_focus(&session_id).map_err(err_str)?;
    emit_db_changed(&app, "manual", Some("暂停计时".into()), fs.item_id.clone());
    Ok(fs)
}

#[tauri::command]
fn resume_focus(app: AppHandle, state: State<'_, AppState>, session_id: String) -> std::result::Result<FocusSession, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let fs = s.resume_focus(&session_id).map_err(err_str)?;
    emit_db_changed(&app, "manual", Some("继续计时".into()), fs.item_id.clone());
    Ok(fs)
}

#[tauri::command]
fn list_active_focus(state: State<'_, AppState>) -> std::result::Result<Vec<FocusSession>, String> {
    let s = state.store.lock().map_err(err_str)?;
    s.list_active_focus().map_err(err_str)
}

#[tauri::command]
fn stop_focus(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: Option<String>,
    completed: bool,
    note: Option<String>,
    elapsed_sec: Option<i64>,
) -> std::result::Result<Option<FocusSession>, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let fs = s
        .stop_focus_by_id(session_id.as_deref(), completed, note, elapsed_sec.map(|v| v.max(0)))
        .map_err(err_str)?;
    emit_db_changed(&app, "manual", Some("计时结束".into()), fs.as_ref().and_then(|x| x.item_id.clone()));
    Ok(fs)
}

// ---- Desktop Pet Reminder Engine, Phrase Studio & Unified Agent Registry ----

fn dispatch_reminder_payload(
    app: &AppHandle,
    missed: &Arc<Mutex<VecDeque<TransientNotice>>>,
    payload: &ReminderPayload,
) {
    let pet_vis = app
        .get_webview_window("pet")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let main_vis = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if payload.is_test {
        // Test pops from Phrase Studio / Reminder Center:
        // - If desktop pet is currently visible, pop directly on the real desktop pet.
        // - If main window is visible (pet hidden), ReminderCenterView renders the returned
        //   ReminderPayload inside its live floating Pet Preview Stage — ZERO duplicate toasts!
        if pet_vis {
            let _ = app.emit_to("pet", "vetrobox://reminder", payload);
        }
        return;
    }
    if pet_vis {
        // Strictly single-channel delivery: when pet is visible, emit ONLY to `pet` window.
        let _ = app.emit_to("pet", "vetrobox://reminder", payload);
    } else if main_vis {
        let _ = app.emit_to("main", "vetrobox://reminder", payload);
    } else if let Ok(mut q) = missed.lock() {
        // Minimized to tray: strictly ZERO Windows native notifications; RAM ring buffer only
        let notice = TransientNotice {
            id: new_id(),
            agent: payload.agent.clone(),
            title: if payload.title.is_empty() { None } else { Some(payload.title.clone()) },
            message: payload.subtitle.clone(),
            level: if payload.level.is_empty() { "info".to_string() } else { payload.level.clone() },
            mood: if payload.mood.is_empty() { None } else { Some(payload.mood.clone()) },
            raw_agent: None,
            created_at: now_ms(),
        };
        let count = push_missed_notice(&mut q, notice, MAX_MISSED_NOTICES);
        let _ = app.emit("vetrobox://missed-notices-updated", count);
    }
}

#[tauri::command]
fn get_reminder_settings(state: State<'_, AppState>) -> std::result::Result<ReminderSettingsPayload, String> {
    let s = state.store.lock().map_err(err_str)?;
    s.get_reminder_settings().map_err(err_str)
}

#[tauri::command]
fn update_reminder_global(
    app: AppHandle,
    state: State<'_, AppState>,
    config: ReminderGlobalConfig,
) -> std::result::Result<ReminderGlobalConfig, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let saved = s.update_reminder_global(config).map_err(err_str)?;
    let _ = app.emit("vetrobox://settings-changed", &saved);
    Ok(saved)
}

#[tauri::command]
fn update_reminder_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
    patch: ReminderRulePatch,
) -> std::result::Result<ReminderRuleConfig, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let saved = s.update_reminder_rule(&rule_id, patch).map_err(err_str)?;
    let _ = app.emit("vetrobox://settings-changed", &saved);
    Ok(saved)
}

#[tauri::command]
fn reset_reminder_settings(
    app: AppHandle,
    state: State<'_, AppState>,
) -> std::result::Result<ReminderSettingsPayload, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let saved = s.reset_reminder_settings().map_err(err_str)?;
    let _ = app.emit("vetrobox://settings-changed", &saved);
    Ok(saved)
}

#[tauri::command]
fn test_reminder_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
    persona_id: Option<String>,
) -> std::result::Result<ReminderPayload, String> {
    let s = state.store.lock().map_err(err_str)?;
    let payload = s
        .build_test_reminder(&rule_id, persona_id.as_deref())
        .map_err(err_str)?;
    drop(s);
    dispatch_reminder_payload(&app, &state.missed_notices, &payload);
    Ok(payload)
}

#[tauri::command]
fn list_pet_phrases(
    state: State<'_, AppState>,
    persona_id: Option<String>,
    category_id: Option<String>,
) -> std::result::Result<PhraseCatalogPayload, String> {
    let s = state.store.lock().map_err(err_str)?;
    s.list_pet_phrases(persona_id.as_deref(), category_id.as_deref())
        .map_err(err_str)
}

#[tauri::command]
fn add_pet_phrase(
    app: AppHandle,
    state: State<'_, AppState>,
    persona_id: String,
    category_id: String,
    text: String,
    mood: Option<String>,
) -> std::result::Result<PhraseEntry, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let entry = s
        .add_pet_phrase_with_mood(&persona_id, &category_id, &text, mood.as_deref())
        .map_err(err_str)?;
    let _ = app.emit("vetrobox://settings-changed", &entry);
    Ok(entry)
}

#[tauri::command]
fn update_pet_phrase(
    app: AppHandle,
    state: State<'_, AppState>,
    phrase_id: String,
    text: String,
    mood: Option<String>,
) -> std::result::Result<PhraseEntry, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let entry = s
        .update_pet_phrase_with_mood(&phrase_id, &text, mood.as_deref())
        .map_err(err_str)?;
    let _ = app.emit("vetrobox://settings-changed", &entry);
    Ok(entry)
}

#[tauri::command]
fn delete_pet_phrase(
    app: AppHandle,
    state: State<'_, AppState>,
    phrase_id: String,
) -> std::result::Result<bool, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let ok = s.delete_pet_phrase(&phrase_id).map_err(err_str)?;
    let _ = app.emit("vetrobox://settings-changed", ok);
    Ok(ok)
}

#[tauri::command]
fn reset_pet_phrases(
    app: AppHandle,
    state: State<'_, AppState>,
    persona_id: Option<String>,
    category_id: Option<String>,
    phrase_id: Option<String>,
) -> std::result::Result<usize, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let count = s
        .reset_pet_phrases(persona_id.as_deref(), category_id.as_deref(), phrase_id.as_deref())
        .map_err(err_str)?;
    let _ = app.emit("vetrobox://settings-changed", count);
    Ok(count)
}

#[tauri::command]
fn test_pet_phrase(
    app: AppHandle,
    state: State<'_, AppState>,
    phrase_id: Option<String>,
    text: Option<String>,
    category_id: Option<String>,
    mood: Option<String>,
) -> std::result::Result<ReminderPayload, String> {
    let s = state.store.lock().map_err(err_str)?;
    let payload = s
        .build_test_phrase_reminder(
            phrase_id.as_deref(),
            text.as_deref(),
            category_id.as_deref(),
            mood.as_deref(),
        )
        .map_err(err_str)?;
    drop(s);
    dispatch_reminder_payload(&app, &state.missed_notices, &payload);
    Ok(payload)
}

#[tauri::command]
fn pet_say(
    app: AppHandle,
    state: State<'_, AppState>,
    message: String,
    mood: Option<String>,
    title: Option<String>,
    level: Option<String>,
) -> std::result::Result<TransientNotice, String> {
    let msg = message.trim().to_string();
    if msg.is_empty() {
        return Err("message cannot be empty".to_string());
    }
    let clean_mood = match mood.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(m) => Some(validate_state_key(m).map_err(err_str)?),
        None => Some("idle".to_string()),
    };
    let clean_level = match level.as_deref().map(str::trim).unwrap_or("info") {
        "warn" => "warn",
        "critical" => "critical",
        _ => "info",
    };
    let notice = TransientNotice {
        id: new_id(),
        agent: "vetrobox".to_string(),
        title: title.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()),
        message: msg,
        level: clean_level.to_string(),
        mood: clean_mood,
        raw_agent: None,
        created_at: now_ms(),
    };
    let pet_vis = app
        .get_webview_window("pet")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let main_vis = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if pet_vis {
        let _ = app.emit("vetrobox://pet-notice", &notice);
    } else if main_vis {
        let _ = app.emit("vetrobox://in-app-notice", &notice);
    } else if let Ok(mut q) = state.missed_notices.lock() {
        let count = push_missed_notice(&mut q, notice.clone(), MAX_MISSED_NOTICES);
        let _ = app.emit("vetrobox://missed-notices-updated", count);
    }
    Ok(notice)
}

#[tauri::command]
fn list_agent_registry() -> Vec<AgentSpecDto> {
    list_agent_registry_dtos()
}

#[tauri::command]
fn get_analytics(state: State<'_, AppState>, range_days: i64) -> std::result::Result<AnalyticsReport, String> {
    let s = state.store.lock().map_err(err_str)?;
    s.analytics(range_days, None).map_err(err_str)
}

#[tauri::command]
fn undo_action(app: AppHandle, state: State<'_, AppState>, tx_id: Option<String>) -> std::result::Result<AuditEntry, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let e = s.undo(tx_id.as_deref()).map_err(err_str)?;
    emit_db_changed(&app, "manual", Some(format!("已撤回：{}", e.summary)), Some(e.entity_id.clone()));
    Ok(e)
}

#[tauri::command]
fn update_settings(app: AppHandle, state: State<'_, AppState>, mut settings: AppSettings) -> std::result::Result<AppSettings, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let prev = s.get_settings().map_err(err_str)?;
    // Preserve authoritative fields written by dedicated handlers so main-window settings never clobber them
    settings.pet_x = prev.pet_x;
    settings.pet_y = prev.pet_y;
    settings.custom_skill_dirs = prev.custom_skill_dirs;
    if prev.autostart != settings.autostart
        || prev.start_minimized_to_pet != settings.start_minimized_to_pet
    {
        apply_windows_autostart(settings.autostart, settings.start_minimized_to_pet)?;
    }
    let saved = s.update_settings(settings).map_err(err_str)?;
    drop(s);
    if matches!(saved.theme.as_str(), "obsidian" | "daylight" | "system") {
        if let Some(mw) = app.get_webview_window("main") {
            apply_main_window_theme(&mw, &saved.theme);
        }
    }
    let _ = app.emit("vetrobox://settings-changed", &saved);
    Ok(saved)
}

#[tauri::command]
fn export_ics_text(state: State<'_, AppState>) -> std::result::Result<String, String> {
    let s = state.store.lock().map_err(err_str)?;
    let items = s.list_items(false).map_err(err_str)?;
    Ok(vetrobox_core::ics::export_ics(&items))
}

#[tauri::command]
fn get_skill_md(state: State<'_, AppState>) -> String {
    let modules = state
        .store
        .lock()
        .ok()
        .and_then(|s| s.list_modules(true).ok())
        .unwrap_or_default();
    skill_sync::render_skill_md(None, &modules).0
}

fn load_modules_and_custom_dirs(
    store: &Arc<Mutex<Store>>,
) -> std::result::Result<(Vec<ModuleRecord>, Vec<String>), String> {
    let s = store.lock().map_err(err_str)?;
    let modules = s.list_modules(true).map_err(err_str)?;
    let custom_dirs = s
        .get_settings()
        .map(|cfg| cfg.custom_skill_dirs)
        .unwrap_or_default();
    Ok((modules, custom_dirs))
}

#[tauri::command]
fn get_ai_integration_status(
    state: State<'_, AppState>,
) -> std::result::Result<ai_integration::AiIntegrationStatus, String> {
    let (modules, custom_dirs) = load_modules_and_custom_dirs(&state.store)?;
    Ok(ai_integration::get_status(
        &state.data_dir,
        &modules,
        &custom_dirs,
    ))
}

#[tauri::command]
async fn install_ai_integration(
    state: State<'_, AppState>,
    targets: Vec<String>,
) -> std::result::Result<ai_integration::AiInstallResult, String> {
    let data_dir = state.data_dir.clone();
    let (modules, custom_dirs) = load_modules_and_custom_dirs(&state.store)?;
    tauri::async_runtime::spawn_blocking(move || {
        ai_integration::install_integration(&data_dir, &targets, &modules, &custom_dirs)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn uninstall_ai_skill(
    state: State<'_, AppState>,
    target_id: String,
) -> std::result::Result<ai_integration::AiIntegrationStatus, String> {
    let (modules, custom_dirs) = load_modules_and_custom_dirs(&state.store)?;
    ai_integration::uninstall_client_skill(&state.data_dir, &target_id, &modules, &custom_dirs)
}

#[tauri::command]
fn sync_ai_skills(
    state: State<'_, AppState>,
) -> std::result::Result<skill_sync::SkillSyncReport, String> {
    let (modules, custom_dirs) = load_modules_and_custom_dirs(&state.store)?;
    Ok(skill_sync::sync_all_installed_clients_with_custom(
        &modules,
        None,
        &custom_dirs,
    ))
}

#[tauri::command]
fn cleanup_legacy_skill_duplicates(
    state: State<'_, AppState>,
) -> std::result::Result<serde_json::Value, String> {
    let (modules, custom_dirs) = load_modules_and_custom_dirs(&state.store)?;
    let (removed, status) =
        ai_integration::cleanup_legacy_duplicates(&state.data_dir, &modules, &custom_dirs)?;
    Ok(serde_json::json!({ "removed": removed, "status": status }))
}

#[tauri::command]
fn add_custom_ai_skill_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    dir_path: String,
) -> std::result::Result<ai_integration::AiIntegrationStatus, String> {
    let cleaned = dir_path.trim().to_string();
    let skill_file = skill_sync::resolve_custom_skill_file(&cleaned)?;
    let (modules, custom_dirs, saved_cfg) = {
        let mut s = state.store.lock().map_err(err_str)?;
        let mut cfg = s.get_settings().map_err(err_str)?;
        let mut changed = false;
        if !cfg
            .custom_skill_dirs
            .iter()
            .any(|d| d.eq_ignore_ascii_case(&cleaned))
        {
            cfg.custom_skill_dirs.push(cleaned.clone());
            cfg = s.update_settings(cfg).map_err(err_str)?;
            changed = true;
        }
        let mods = s.list_modules(true).map_err(err_str)?;
        let dirs = cfg.custom_skill_dirs.clone();
        (mods, dirs, changed.then_some(cfg))
    };
    if let Some(cfg) = saved_cfg {
        let _ = app.emit("vetrobox://settings-changed", &cfg);
    }
    let existing = std::fs::read_to_string(&skill_file).ok();
    let (rendered, _) = skill_sync::render_skill_md(existing.as_deref(), &modules);
    skill_sync::atomic_write_file(&skill_file, &rendered)
        .map_err(|e| format!("写入自定义目录技能失败：{e}"))?;
    Ok(ai_integration::get_status(
        &state.data_dir,
        &modules,
        &custom_dirs,
    ))
}

#[tauri::command]
fn remove_custom_ai_skill_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    dir_path: String,
) -> std::result::Result<ai_integration::AiIntegrationStatus, String> {
    let cleaned = dir_path.trim();
    if let Ok(skill_file) = skill_sync::resolve_custom_skill_file(cleaned) {
        if skill_file.exists() {
            let _ = std::fs::remove_file(&skill_file);
        }
        if let Some(parent) = skill_file.parent() {
            let _ = std::fs::remove_dir(parent);
        }
    }
    let (modules, custom_dirs, saved_cfg) = {
        let mut s = state.store.lock().map_err(err_str)?;
        let mut cfg = s.get_settings().map_err(err_str)?;
        cfg.custom_skill_dirs
            .retain(|d| !d.eq_ignore_ascii_case(cleaned));
        let saved = s.update_settings(cfg).map_err(err_str)?;
        let mods = s.list_modules(true).map_err(err_str)?;
        let dirs = saved.custom_skill_dirs.clone();
        (mods, dirs, saved)
    };
    let _ = app.emit("vetrobox://settings-changed", &saved_cfg);
    Ok(ai_integration::get_status(
        &state.data_dir,
        &modules,
        &custom_dirs,
    ))
}

// ============================================================================
// VetroBox 2.0 Host Platform Commands: Sub-Workbenches, Pulse & Signals
// ============================================================================

#[tauri::command]
fn list_modules(state: State<'_, AppState>) -> std::result::Result<Vec<ModuleRecord>, String> {
    let s = state.store.lock().map_err(err_str)?;
    s.list_modules(true).map_err(err_str)
}

#[tauri::command]
fn link_module(
    app: AppHandle,
    state: State<'_, AppState>,
    manifest_path: String,
) -> std::result::Result<ModuleRecord, String> {
    let trimmed = manifest_path.trim();
    let (rec, all_mods) = if trimmed.to_ascii_lowercase().ends_with(".zip") {
        let zip_p = Path::new(trimmed);
        let manifest = host_platform::validate_community_module_zip(zip_p)?;
        let extracted_manifest =
            host_platform::extract_community_module_zip(zip_p, &state.data_dir, &manifest)?;
        let mut s = state.store.lock().map_err(err_str)?;
        let rec = s
            .link_module(
                Some(&extracted_manifest.display().to_string()),
                ModuleSource::Zip,
                manifest,
            )
            .map_err(err_str)?;
        let all = s.list_modules(true).map_err(err_str)?;
        (rec, all)
    } else {
        let mut s = state.store.lock().map_err(err_str)?;
        let rec = s.link_module_from_path_or_url(trimmed).map_err(err_str)?;
        let all = s.list_modules(true).map_err(err_str)?;
        (rec, all)
    };
    if let Ok((mods, custom_dirs)) = load_modules_and_custom_dirs(&state.store) {
        let _ = skill_sync::sync_all_installed_clients_with_custom(&mods, None, &custom_dirs);
    }
    let _ = all_mods;
    emit_db_changed(&app, "manual", Some(format!("已接入子工作台「{}」", rec.manifest.name)), None);
    Ok(rec)
}

#[tauri::command]
fn set_module_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    module_id: String,
    enabled: bool,
    notify_level: Option<ModuleNotifyLevel>,
) -> std::result::Result<ModuleRecord, String> {
    let (rec, all_mods) = {
        let mut s = state.store.lock().map_err(err_str)?;
        let rec = s
            .set_module_enabled(&module_id, enabled, notify_level)
            .map_err(err_str)?;
        let all = s.list_modules(true).map_err(err_str)?;
        (rec, all)
    };
    if !enabled {
        state.module_launcher.stop_module(&module_id);
    }
    if let Ok((mods, custom_dirs)) = load_modules_and_custom_dirs(&state.store) {
        let _ = skill_sync::sync_all_installed_clients_with_custom(&mods, None, &custom_dirs);
    }
    let _ = all_mods;
    emit_db_changed(&app, "manual", None, None);
    Ok(rec)
}

#[tauri::command]
fn remove_module(
    app: AppHandle,
    state: State<'_, AppState>,
    module_id: String,
) -> std::result::Result<(), String> {
    state.module_launcher.stop_module(&module_id);
    let all_mods = {
        let mut s = state.store.lock().map_err(err_str)?;
        s.remove_module(&module_id).map_err(err_str)?;
        s.list_modules(true).map_err(err_str)?
    };
    if let Ok((mods, custom_dirs)) = load_modules_and_custom_dirs(&state.store) {
        let _ = skill_sync::sync_all_installed_clients_with_custom(&mods, None, &custom_dirs);
    }
    let _ = all_mods;
    emit_db_changed(&app, "manual", Some(format!("已移除模块 {module_id}")), None);
    Ok(())
}

#[tauri::command]
fn upsert_pulse_widget(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpsertPulseInput,
) -> std::result::Result<PulseWidget, String> {
    let mod_id = input.module_id.clone();
    let mut s = state.store.lock().map_err(err_str)?;
    let w = s.upsert_pulse_widget(&mod_id, input).map_err(err_str)?;
    emit_db_changed(&app, &format!("mod:{mod_id}"), None, None);
    Ok(w)
}

#[tauri::command]
fn push_signal(
    app: AppHandle,
    state: State<'_, AppState>,
    input: PushSignalInput,
) -> std::result::Result<SignalRecord, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let sig = s.push_signal(input).map_err(err_str)?;
    emit_db_changed(&app, &format!("mod:{}", sig.module_id), None, None);
    if sig.route_hint == SignalRouteHint::Pet || sig.severity == SignalSeverity::Critical {
        let _ = app.emit("vetrobox://signal-arrived", &sig);
    }
    Ok(sig)
}

#[tauri::command]
fn act_signal(
    app: AppHandle,
    state: State<'_, AppState>,
    signal_id: String,
    action_type: SignalActionType,
    action_id: Option<String>,
    payload: Option<serde_json::Value>,
) -> std::result::Result<SignalActResult, String> {
    let res = {
        let mut s = state.store.lock().map_err(err_str)?;
        s.act_signal(&signal_id, action_type, action_id.as_deref(), payload)
            .map_err(err_str)?
    };
    if let Some(ref url) = res.opened_url {
        let _ = open_external_safe(url.clone());
    }
    emit_db_changed(&app, "manual", res.message.clone(), res.promoted_item.as_ref().map(|i| i.id.clone()));
    Ok(res)
}

#[tauri::command]
fn send_test_signal(
    app: AppHandle,
    state: State<'_, AppState>,
) -> std::result::Result<SendTestSignalResult, String> {
    let (res, all_mods) = {
        let mut s = state.store.lock().map_err(err_str)?;
        let r = s.send_test_signal().map_err(err_str)?;
        let all = s.list_modules(true).map_err(err_str)?;
        (r, all)
    };
    if let Ok((mods, custom_dirs)) = load_modules_and_custom_dirs(&state.store) {
        let _ = skill_sync::sync_all_installed_clients_with_custom(&mods, None, &custom_dirs);
    }
    let _ = all_mods;
    emit_db_changed(&app, "mod:demo-feed", Some("已发送一条测试通知".into()), None);
    let _ = app.emit("vetrobox://signal-arrived", &res.signal);
    Ok(res)
}

#[tauri::command]
async fn probe_module_health(
    state: State<'_, AppState>,
    module_id: String,
) -> std::result::Result<ModuleHealthProbe, String> {
    let rec = state
        .store
        .lock()
        .map_err(err_str)?
        .get_module(&module_id)
        .map_err(err_str)?;
    Ok(host_platform::probe_loopback_module(&rec).await)
}

#[tauri::command]
async fn ensure_module_running(
    state: State<'_, AppState>,
    module_id: String,
) -> std::result::Result<module_launcher::ModuleLaunchResult, String> {
    let rec = state
        .store
        .lock()
        .map_err(err_str)?
        .get_module(&module_id)
        .map_err(err_str)?;
    let launcher = Arc::clone(&state.module_launcher);
    Ok(launcher.ensure_running(&rec).await)
}

#[tauri::command]
async fn restart_module_service(
    state: State<'_, AppState>,
    module_id: String,
) -> std::result::Result<module_launcher::ModuleLaunchResult, String> {
    let rec = state
        .store
        .lock()
        .map_err(err_str)?
        .get_module(&module_id)
        .map_err(err_str)?;
    let launcher = Arc::clone(&state.module_launcher);
    Ok(launcher.restart_module(&rec).await)
}

#[tauri::command]
fn stop_module_service(
    state: State<'_, AppState>,
    module_id: String,
) -> std::result::Result<bool, String> {
    Ok(state.module_launcher.stop_module(&module_id))
}

#[tauri::command]
fn list_cached_previews(state: State<'_, AppState>) -> Vec<String> {
    pack_registry::list_cached_preview_ids(&state.data_dir)
}

fn has_any_installed_custom_pack(data_dir: &Path) -> bool {
    let root = packs_dir(data_dir);
    let Ok(entries) = std::fs::read_dir(&root) else {
        return false;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() && p.join("pack.json").is_file() {
            return true;
        }
    }
    false
}

fn spawn_onboarding_preview_prefetch(app: AppHandle, data_dir: PathBuf) {
    let cache_dir = pack_registry::preview_cache_dir(&data_dir);
    for pack_id in pack_registry::OFFICIAL_PREVIEW_PACK_IDS {
        let app_clone = app.clone();
        let cache_clone = cache_dir.clone();
        std::thread::spawn(move || {
            let candidates = pack_registry::build_preview_race_urls(pack_id);
            if pack_registry::download_preview_to_cache_race(pack_id, &candidates, &cache_clone)
                .is_ok()
            {
                let _ = app_clone.emit(
                    "vetrobox://preview-cached",
                    serde_json::json!({ "id": pack_id }),
                );
            }
        });
    }
}

#[tauri::command]
async fn fetch_pack_registry(
    state: State<'_, AppState>,
    registry_url: Option<String>,
) -> std::result::Result<pack_registry::RegistryManifest, String> {
    let root = packs_dir(&state.data_dir);
    tauri::async_runtime::spawn_blocking(move || {
        pack_registry::fetch_registry(registry_url.as_deref(), &root)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn install_pack_from_url(
    app: AppHandle,
    state: State<'_, AppState>,
    pack_id: String,
    download_url: String,
    expected_sha256: Option<String>,
) -> std::result::Result<String, String> {
    let root = packs_dir(&state.data_dir);
    let installed = tauri::async_runtime::spawn_blocking(move || {
        pack_registry::install_pack_from_url(
            &root,
            &pack_id,
            &download_url,
            expected_sha256.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("vetrobox://packs-changed", &installed);
    Ok(installed)
}

#[tauri::command]
async fn install_pack_from_zip(
    app: AppHandle,
    state: State<'_, AppState>,
    zip_path: String,
) -> std::result::Result<String, String> {
    let root = packs_dir(&state.data_dir);
    let installed = tauri::async_runtime::spawn_blocking(move || {
        pack_registry::extract_pack_zip_safely(Path::new(&zip_path), &root, None)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("vetrobox://packs-changed", &installed);
    Ok(installed)
}

#[tauri::command]
fn remove_local_pack(
    app: AppHandle,
    state: State<'_, AppState>,
    pack_id: String,
) -> std::result::Result<(), String> {
    let root = packs_dir(&state.data_dir);
    pack_registry::remove_local_pack(&root, &pack_id)?;
    let mut s = state.store.lock().map_err(err_str)?;
    let mut cfg = s.get_settings().map_err(err_str)?;
    if cfg.active_pack_id == pack_id {
        cfg.active_pack_id = "default-prism".to_string();
        cfg.active_bg_id = None;
        let saved = s.update_settings(cfg).map_err(err_str)?;
        let _ = app.emit("vetrobox://settings-changed", &saved);
    }
    let _ = app.emit("vetrobox://packs-changed", &pack_id);
    Ok(())
}

#[tauri::command]
fn seed_demo_data(app: AppHandle, state: State<'_, AppState>) -> std::result::Result<DemoSeedResult, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let res = s.seed_demo_data().map_err(err_str)?;
    emit_db_changed(&app, "manual", Some(format!("已载入 {} 条示例数据", res.items_created)), None);
    Ok(res)
}

#[tauri::command]
fn preview_demo_data(state: State<'_, AppState>) -> std::result::Result<DemoPreview, String> {
    let s = state.store.lock().map_err(err_str)?;
    s.preview_demo_data().map_err(err_str)
}

#[tauri::command]
fn clear_demo_data_detailed(app: AppHandle, state: State<'_, AppState>) -> std::result::Result<DemoClearResult, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let rep = s.clear_demo_data_report().map_err(err_str)?;
    let total = rep.removed_items + rep.removed_dailies + rep.removed_ideas;
    emit_db_changed(&app, "manual", Some(format!("已清空 {} 条示例数据", total)), None);
    Ok(rep)
}

#[tauri::command]
fn clear_demo_data(app: AppHandle, state: State<'_, AppState>) -> std::result::Result<usize, String> {
    let mut s = state.store.lock().map_err(err_str)?;
    let rep = s.clear_demo_data_report().map_err(err_str)?;
    let removed = rep.removed_items + rep.removed_dailies + rep.removed_ideas;
    emit_db_changed(&app, "manual", Some(format!("已清空 {} 条示例数据", removed)), None);
    Ok(removed)
}

#[tauri::command]
fn get_wallpaper() -> WallpaperInfo {
    read_windows_wallpaper()
}

/// List open-format local pet packs in `%LOCALAPPDATA%\VetroBox\packs\<id>\pack.json`.
#[tauri::command]
fn list_local_packs(state: State<'_, AppState>) -> std::result::Result<Vec<PetPackManifest>, String> {
    let root = packs_dir(&state.data_dir);
    let _ = std::fs::create_dir_all(&root);
    Ok(load_installed_packs(&root))
}

fn mime_for_pack_path(rel_path: &str) -> &'static str {
    let lower = rel_path.to_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webm") {
        "video/webm"
    } else if lower.ends_with(".mp4") || lower.ends_with(".m4v") {
        "video/mp4"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else {
        "image/jpeg"
    }
}

fn percent_decode_segment(input: &str) -> std::result::Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("malformed percent encoding".into());
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|_| "invalid utf8 escape")?;
            let val = u8::from_str_radix(hex, 16).map_err(|_| "invalid hex escape")?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "non-utf8 asset path".into())
}

fn resolve_safe_pack_file(data_dir: &Path, pack_id: &str, rel_path: &str) -> std::result::Result<PathBuf, String> {
    if pack_id.is_empty()
        || rel_path.is_empty()
        || pack_id.contains("..")
        || pack_id.contains('/')
        || pack_id.contains('\\')
        || pack_id.contains(':')
        || rel_path.contains("..")
        || rel_path.starts_with('/')
        || rel_path.starts_with('\\')
        || rel_path.contains(':')
        || pack_id.chars().any(|c| c.is_control())
        || rel_path.chars().any(|c| c.is_control())
    {
        return Err("invalid asset path".into());
    }
    let root = if pack_id == "_preview_cache" {
        if rel_path.contains('/') || rel_path.contains('\\') {
            return Err("invalid preview cache path".into());
        }
        pack_registry::preview_cache_dir(data_dir)
    } else {
        packs_dir(data_dir).join(pack_id)
    };
    let target = root.join(rel_path);
    let canon_root = std::fs::canonicalize(&root).map_err(err_str)?;
    let canon_target = std::fs::canonicalize(&target).map_err(err_str)?;
    if !canon_target.starts_with(&canon_root) || !canon_target.is_file() {
        return Err("path escapes pack directory".into());
    }
    Ok(canon_target)
}

fn parse_byte_range(header: &str, total_len: u64) -> Option<(u64, u64)> {
    if total_len == 0 {
        return None;
    }
    let rest = header.trim().strip_prefix("bytes=")?;
    let first = rest.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_s.is_empty() {
        (start + 16 * 1024 * 1024 - 1).min(total_len - 1)
    } else {
        end_s.parse::<u64>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn serve_vetropack_request(
    data_dir: &Path,
    req: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let err_resp = |status: u16, msg: &str| {
        tauri::http::Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .header("Access-Control-Allow-Origin", "*")
            .body(msg.as_bytes().to_vec())
            .unwrap_or_default()
    };
    let raw_path = req.uri().path().trim_start_matches('/');
    let Some((raw_pack, raw_rel)) = raw_path.split_once('/') else {
        return err_resp(400, "missing pack asset path");
    };
    let Ok(pack_id) = percent_decode_segment(raw_pack) else {
        return err_resp(400, "invalid pack id encoding");
    };
    let Ok(rel_path) = percent_decode_segment(raw_rel) else {
        return err_resp(400, "invalid asset path encoding");
    };
    let Ok(file_path) = resolve_safe_pack_file(data_dir, &pack_id, &rel_path) else {
        return err_resp(404, "pack asset not found");
    };
    let Ok(mut file) = std::fs::File::open(&file_path) else {
        return err_resp(404, "unable to open pack asset");
    };
    let Ok(meta) = file.metadata() else {
        return err_resp(500, "unable to stat pack asset");
    };
    let total_len = meta.len();
    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let etag = format!("\"{total_len:x}-{mtime_secs:x}\"");
    let mime = mime_for_pack_path(&rel_path);

    if req.headers().get("if-none-match").and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
        return tauri::http::Response::builder()
            .status(304)
            .header("ETag", &etag)
            .header("Cache-Control", "no-cache")
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap_or_default();
    }

    if let Some(range_hdr) = req.headers().get("range").and_then(|v| v.to_str().ok()) {
        if let Some((start, end)) = parse_byte_range(range_hdr, total_len) {
            let chunk_len = (end - start + 1) as usize;
            let mut buf = vec![0u8; chunk_len];
            if file.seek(SeekFrom::Start(start)).is_ok() && file.read_exact(&mut buf).is_ok() {
                return tauri::http::Response::builder()
                    .status(206)
                    .header("Content-Type", mime)
                    .header("Accept-Ranges", "bytes")
                    .header("Content-Range", format!("bytes {start}-{end}/{total_len}"))
                    .header("Content-Length", chunk_len.to_string())
                    .header("ETag", &etag)
                    .header("Cache-Control", "no-cache")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(buf)
                    .unwrap_or_default();
            }
        }
        return tauri::http::Response::builder()
            .status(416)
            .header("Content-Range", format!("bytes */{total_len}"))
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap_or_default();
    }

    let mut full = Vec::with_capacity(total_len.min(64 * 1024 * 1024) as usize);
    if file.read_to_end(&mut full).is_err() {
        return err_resp(500, "unable to read pack asset");
    }
    tauri::http::Response::builder()
        .status(200)
        .header("Content-Type", mime)
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", full.len().to_string())
        .header("ETag", &etag)
        .header("Cache-Control", "no-cache")
        .header("Access-Control-Allow-Origin", "*")
        .body(full)
        .unwrap_or_default()
}

/// Safe open for http/https links or existing local files/directories (for Human Action Anchors).
#[tauri::command]
fn open_external_safe(target: String) -> std::result::Result<(), String> {
    let t = target.trim();
    if t.is_empty() || t.chars().any(|c| c == '\0' || c == '\r' || c == '\n') {
        return Err("invalid target string".into());
    }
    let is_web = t.starts_with("https://") || t.starts_with("http://");
    let is_local = !is_web && Path::new(t).exists();
    if !is_web && !is_local {
        return Err("only http/https URLs or existing local paths can be opened".into());
    }
    #[cfg(target_os = "windows")]
    {
        if is_web {
            std::process::Command::new("rundll32")
                .args(["url.dll,FileProtocolHandler", t])
                .spawn()
                .map_err(err_str)?;
        } else {
            std::process::Command::new("explorer")
                .arg(t)
                .spawn()
                .map_err(err_str)?;
        }
    }
    Ok(())
}

fn write_pet_coords_to_store(store: &Arc<Mutex<Store>>, x: i32, y: i32) -> bool {
    if !is_valid_pet_coord(x, y) {
        return false;
    }
    if let Ok(mut s) = store.lock() {
        if let Ok(mut cfg) = s.get_settings() {
            if cfg.pet_x != x || cfg.pet_y != y {
                cfg.pet_x = x;
                cfg.pet_y = y;
                return s.update_settings(cfg).is_ok();
            }
            return true;
        }
    }
    false
}

fn schedule_pet_position_save(
    tracker: &Arc<Mutex<PetPositionTracker>>,
    store: &Arc<Mutex<Store>>,
    x: i32,
    y: i32,
) {
    let should_spawn = tracker
        .lock()
        .map(|mut t| t.record_move(x, y, Instant::now()))
        .unwrap_or(false);
    if !should_spawn {
        return;
    }
    let tracker_bg = tracker.clone();
    let store_bg = store.clone();
    let debounce = Duration::from_millis(PET_POS_DEBOUNCE_MS);
    std::thread::spawn(move || loop {
        let action = match tracker_bg.lock() {
            Ok(mut t) => t.next_worker_action(Instant::now(), debounce),
            Err(_) => return,
        };
        match action {
            PetPosWorkerAction::Wait(wait) => std::thread::sleep(wait),
            PetPosWorkerAction::Stop => return,
            PetPosWorkerAction::Flush((fx, fy)) => {
                let ok = write_pet_coords_to_store(&store_bg, fx, fy);
                let keep_going = tracker_bg
                    .lock()
                    .map(|mut t| t.complete_worker_flush((fx, fy), ok))
                    .unwrap_or(false);
                if !keep_going {
                    return;
                }
            }
        }
    });
}

fn persist_pet_outer_position(
    pet_win: &tauri::WebviewWindow,
    tracker: &Arc<Mutex<PetPositionTracker>>,
    store: &Arc<Mutex<Store>>,
) {
    let observed = pet_win
        .outer_position()
        .ok()
        .map(|pos| (pos.x, pos.y))
        .filter(|&(x, y)| is_valid_pet_coord(x, y));
    let target = tracker
        .lock()
        .ok()
        .and_then(|mut t| t.take_immediate_flush(observed));
    let Some((tx, ty)) = target else { return };
    if write_pet_coords_to_store(store, tx, ty) {
        if let Ok(mut t) = tracker.lock() {
            t.mark_persisted((tx, ty));
        }
    }
}

fn position_pet_window(pet_win: &tauri::WebviewWindow, store: &Arc<Mutex<Store>>) {
    let Ok(s) = store.lock() else { return };
    let Ok(cfg) = s.get_settings() else { return };
    let scale = pet_win.scale_factor().unwrap_or(1.0).max(0.5);
    let (win_w, win_h) = pet_win
        .outer_size()
        .map(|sz| (sz.width as i32, sz.height as i32))
        .unwrap_or(((440.0 * scale) as i32, (380.0 * scale) as i32));

    // 1. Restore saved position verbatim whenever the companion body sits on ANY connected monitor
    if cfg.pet_x >= -8000 && cfg.pet_y >= -8000 && !(cfg.pet_x == -1 && cfg.pet_y == -1) {
        let anchor_x = cfg.pet_x + win_w - (82.0 * scale) as i32;
        let anchor_y = cfg.pet_y + win_h - (80.0 * scale) as i32;
        let on_any_monitor = pet_win
            .available_monitors()
            .ok()
            .map(|mons| {
                mons.iter().any(|m| {
                    let wa = m.work_area();
                    anchor_x >= wa.position.x
                        && anchor_x <= wa.position.x + wa.size.width as i32
                        && anchor_y >= wa.position.y
                        && anchor_y <= wa.position.y + wa.size.height as i32
                })
            })
            .unwrap_or(true);
        if on_any_monitor {
            let _ = pet_win.set_position(PhysicalPosition::new(cfg.pet_x, cfg.pet_y));
            return;
        }
    }

    // 2. Default position: true bottom-right corner resting cleanly above the Windows taskbar
    //    Pet sits in the bottom-right of the 440x380 transparent window; bubble rises upper-left (zero right clip!)
    if let Ok(Some(mon)) = pet_win.primary_monitor() {
        let wa = mon.work_area();
        let x = (wa.position.x + wa.size.width as i32 - win_w - (6.0 * scale) as i32).max(wa.position.x);
        let y = (wa.position.y + wa.size.height as i32 - win_h - (2.0 * scale) as i32).max(wa.position.y);
        let _ = pet_win.set_position(PhysicalPosition::new(x, y));
    }
}

/// Instantly switch from desktop pet window back to main workbench (zero white flash).
/// Persists the pet window's exact position before hiding and notifies main to resume rendering
/// before mapping the HWND onto DWM.
#[tauri::command]
fn expand_from_pet(
    app: AppHandle,
    state: State<'_, AppState>,
    item_id: Option<String>,
    module_id: Option<String>,
) -> std::result::Result<(), String> {
    state.allow_initial_reveal.store(false, Ordering::Release);
    let main_win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window missing".to_string())?;
    // Wake main WebGL2 / glass compositor BEFORE mapping the window to eliminate flash frames
    let _ = main_win.emit("vetrobox://main-visible", true);
    if let Some(pet_win) = app.get_webview_window("pet") {
        if pet_win.is_visible().unwrap_or(false) {
            persist_pet_outer_position(&pet_win, &state.pet_pos, &state.store);
        }
        let _ = pet_win.hide();
        let _ = pet_win.emit("vetrobox://pet-visible", false);
    }
    let _ = main_win.unminimize();
    let _ = main_win.show();
    let _ = main_win.set_focus();
    if let Some(mid) = module_id.filter(|s| !s.trim().is_empty()) {
        let _ = main_win.emit(
            "vetrobox://focus-module",
            serde_json::json!({ "moduleId": mid, "route": null, "signalId": null }),
        );
    } else if let Some(iid) = item_id.filter(|s| !s.trim().is_empty()) {
        if let Some(mid) = iid.strip_prefix("mod:") {
            let _ = main_win.emit(
                "vetrobox://focus-module",
                serde_json::json!({ "moduleId": mid, "route": null, "signalId": null }),
            );
        } else {
            let _ = main_win.emit("vetrobox://focus-item", iid);
        }
    }
    Ok(())
}

/// Instantly switch from main workbench to desktop pet window (zero transition delay).
#[tauri::command]
fn collapse_to_pet(app: AppHandle, state: State<'_, AppState>) -> std::result::Result<(), String> {
    state.allow_initial_reveal.store(false, Ordering::Release);
    let pet_win = app
        .get_webview_window("pet")
        .ok_or_else(|| "pet window missing".to_string())?;
    let _ = pet_win.set_background_color(Some(Color(0, 0, 0, 0)));
    let _ = pet_win.set_shadow(false);
    position_pet_window(&pet_win, &state.store);
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.emit("vetrobox://main-visible", false);
        let _ = main_win.hide();
    }
    let _ = pet_win.emit("vetrobox://pet-visible", true);
    let _ = pet_win.show();
    Ok(())
}

#[tauri::command]
fn save_pet_position(app: AppHandle, state: State<'_, AppState>) -> std::result::Result<(), String> {
    if let Some(pet_win) = app.get_webview_window("pet") {
        persist_pet_outer_position(&pet_win, &state.pet_pos, &state.store);
    }
    Ok(())
}

/// Quietly hide main & pet windows to the system tray (zero native OS notifications).
#[tauri::command]
fn hide_to_tray(app: AppHandle, state: State<'_, AppState>) -> std::result::Result<(), String> {
    if let Some(pet_win) = app.get_webview_window("pet") {
        if pet_win.is_visible().unwrap_or(false) {
            persist_pet_outer_position(&pet_win, &state.pet_pos, &state.store);
        }
        let _ = pet_win.hide();
        let _ = pet_win.emit("vetrobox://pet-visible", false);
    }
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.emit("vetrobox://main-visible", false);
        let _ = main_win.hide();
    }
    Ok(())
}

/// Cleanly exit VetroBox and remove ipc.json so CLI immediately sees desktop offline.
#[tauri::command]
fn quit_app(app: AppHandle, state: State<'_, AppState>) -> std::result::Result<(), String> {
    if let Some(pet_win) = app.get_webview_window("pet") {
        if pet_win.is_visible().unwrap_or(false) {
            persist_pet_outer_position(&pet_win, &state.pet_pos, &state.store);
        }
    }
    state.module_launcher.stop_all();
    remove_ipc_endpoint(&state.data_dir);
    app.exit(0);
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct PetCursorLocal {
    pub inside: bool,
    pub x: f64,
    pub y: f64,
}

#[tauri::command]
fn set_pet_passthrough(app: AppHandle, ignore: bool) -> std::result::Result<(), String> {
    if let Some(pet_win) = app.get_webview_window("pet") {
        pet_win.set_ignore_cursor_events(ignore).map_err(err_str)?;
    }
    Ok(())
}

/// Returns cursor coordinates in logical CSS pixels relative to the pet window's top-left corner,
/// working even while `set_ignore_cursor_events(true)` is active so per-pixel alpha hit-testing
/// never deadlocks on Windows `WS_EX_TRANSPARENT`.
#[tauri::command]
fn get_pet_cursor_local(app: AppHandle) -> std::result::Result<PetCursorLocal, String> {
    let Some(pet_win) = app.get_webview_window("pet") else {
        return Ok(PetCursorLocal { inside: false, x: -1.0, y: -1.0 });
    };
    if !pet_win.is_visible().unwrap_or(false) {
        return Ok(PetCursorLocal { inside: false, x: -1.0, y: -1.0 });
    }
    let cursor = app.cursor_position().map_err(err_str)?;
    let pos = pet_win.inner_position().map_err(err_str)?;
    let size = pet_win.inner_size().map_err(err_str)?;
    let scale = pet_win.scale_factor().unwrap_or(1.0).max(0.5);
    let lx = (cursor.x - pos.x as f64) / scale;
    let ly = (cursor.y - pos.y as f64) / scale;
    let lw = size.width as f64 / scale;
    let lh = size.height as f64 / scale;
    let inside = lx >= 0.0 && ly >= 0.0 && lx < lw && ly < lh;
    Ok(PetCursorLocal { inside, x: lx, y: ly })
}

fn spawn_ipc_server(
    app: AppHandle,
    data_dir: PathBuf,
    store: Arc<Mutex<Store>>,
    missed_notices: Arc<Mutex<VecDeque<TransientNotice>>>,
) {
    let app_cb = app.clone();
    let missed_cb = missed_notices.clone();
    let store_cb = store.clone();
    let cb: host_platform::NotifyCallback = Arc::new(move |ev| match ev {
        host_platform::HostNotify::DbChanged {
            actor,
            message,
            item_id,
        } => emit_db_changed(&app_cb, &actor, message, item_id),
        host_platform::HostNotify::Notice(notice) => {
            let is_pet_say = notice.mood.is_some();
            let allow_live = if is_pet_say {
                true
            } else {
                let loc = Local::now();
                store_cb
                    .lock()
                    .map(|s| {
                        s.should_deliver_external_alert(
                            "external_notify",
                            &notice.level,
                            loc.hour() as u8,
                            loc.minute() as u8,
                        )
                    })
                    .unwrap_or(true)
            };
            let pet_vis = app_cb
                .get_webview_window("pet")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(false);
            let main_vis = app_cb
                .get_webview_window("main")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(false);
            if allow_live && pet_vis {
                let _ = app_cb.emit("vetrobox://pet-notice", &notice);
            } else if allow_live && main_vis {
                let _ = app_cb.emit("vetrobox://in-app-notice", &notice);
            } else {
                // Minimized to tray or quiet-hours buffered: strictly ZERO Windows native OS notifications; RAM only
                if let Ok(mut q) = missed_cb.lock() {
                    let count = push_missed_notice(&mut q, notice, MAX_MISSED_NOTICES);
                    let _ = app_cb.emit("vetrobox://missed-notices-updated", count);
                }
            }
        }
        host_platform::HostNotify::ReminderPreview(rem) => {
            dispatch_reminder_payload(&app_cb, &missed_cb, rem.as_ref());
        }
        host_platform::HostNotify::ShowMain => {
            if let Some(st) = app_cb.try_state::<AppState>() {
                let _ = expand_from_pet(app_cb.clone(), st, None, None);
            }
        }
        host_platform::HostNotify::SignalArrived(sig) => {
            let loc = Local::now();
            let allow = store_cb
                .lock()
                .map(|s| {
                    s.should_deliver_external_alert(
                        "module_signal",
                        sig.severity.as_str(),
                        loc.hour() as u8,
                        loc.minute() as u8,
                    )
                })
                .unwrap_or(true);
            if allow {
                let _ = app_cb.emit("vetrobox://signal-arrived", sig.as_ref());
            }
        }
        host_platform::HostNotify::PacksChanged { pack_id, message } => {
            let _ = app_cb.emit("vetrobox://packs-changed", &pack_id);
            if let Some(msg) = message {
                emit_db_changed(&app_cb, "pack", Some(msg), pack_id);
            }
        }
    });
    tauri::async_runtime::spawn(async move {
        let _ = host_platform::start_dual_ipc_server(data_dir, store, cb).await;
    });
}

fn spawn_reminder_scheduler(
    app: AppHandle,
    store: Arc<Mutex<Store>>,
    missed_notices: Arc<Mutex<VecDeque<TransientNotice>>>,
) {
    std::thread::spawn(move || {
        let mut last_logical_day = String::new();
        let mut last_tick_ms: Option<i64> = None;
        loop {
            std::thread::sleep(Duration::from_secs(15));
            let now = now_ms();
            let mut pending_alerts: Vec<ReminderPayload> = Vec::new();
            let mut rolled = false;
            if let Ok(mut s) = store.lock() {
                if let Ok(cfg) = s.get_settings() {
                    let today = logical_date_for_ms(now, cfg.rollover_hour, cfg.rollover_minute);
                    if today != last_logical_day {
                        if let Ok(r) = s.run_rollover(now) {
                            last_logical_day = r.logical_today;
                            if r.spawned_count > 0 || r.newly_unsettled_count > 0 || r.newly_overdue_count > 0 {
                                rolled = true;
                            }
                        }
                    }
                }
                if let Ok(alerts) = s.evaluate_reminders(last_tick_ms) {
                    pending_alerts = alerts;
                }
            }
            last_tick_ms = Some(now);
            if rolled {
                emit_db_changed(&app, "system", Some("已刷新今日习惯".into()), None);
            }
            for alert in pending_alerts {
                dispatch_reminder_payload(&app, &missed_notices, &alert);
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let data_dir = default_data_dir();
    let store = Store::open_dir(&data_dir).expect("failed to open VetroBox SQLite WAL database");
    let start_min_flag = std::env::args().any(|a| a == "--minimized");
    let init_settings = store.get_settings().unwrap_or_default();
    let start_min_cfg = init_settings.start_minimized_to_pet;
    let initial_theme = init_settings.theme.clone();
    let allow_initial_reveal = !(start_min_flag || start_min_cfg);
    let shared_store = Arc::new(Mutex::new(store));
    let missed_notices: Arc<Mutex<VecDeque<TransientNotice>>> =
        Arc::new(Mutex::new(VecDeque::with_capacity(MAX_MISSED_NOTICES)));
    let cleanup_dir = data_dir.clone();

    let proto_data_dir = data_dir.clone();
    let mod_proto_data_dir = data_dir.clone();
    let mod_proto_store = shared_store.clone();
    let ipc_missed = missed_notices.clone();

    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("vetropack", move |_ctx, req, responder| {
            let dir = proto_data_dir.clone();
            std::thread::spawn(move || {
                responder.respond(serve_vetropack_request(&dir, req));
            });
        })
        .register_asynchronous_uri_scheme_protocol("vetromod", move |_ctx, req, responder| {
            let dir = mod_proto_data_dir.clone();
            let st = mod_proto_store.clone();
            std::thread::spawn(move || {
                responder.respond(host_platform::serve_vetromod_request(&dir, &st, req));
            });
        })
        .manage(AppState {
            store: shared_store.clone(),
            data_dir: data_dir.clone(),
            missed_notices,
            allow_initial_reveal: AtomicBool::new(allow_initial_reveal),
            pet_pos: Arc::new(Mutex::new(PetPositionTracker::with_initial(
                init_settings.pet_x,
                init_settings.pet_y,
            ))),
            module_launcher: Arc::new(module_launcher::ModuleProcessManager::new(data_dir.clone())),
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            // Tray icon menu
            let show_i = MenuItem::with_id(app, "show", "打开 VetroBox", true, None::<&str>)?;
            let pet_i = MenuItem::with_id(app, "pet", "收起为桌宠", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &pet_i, &quit_i])?;
            let tray_icon = tauri::include_image!("icons/128x128.png");
            let tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("VetroBox")
                .icon(tray_icon);
            let _tray = tray_builder
                .on_menu_event(|app, ev| match ev.id.as_ref() {
                    "show" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            let _ = expand_from_pet(app.clone(), st, None, None);
                        }
                    }
                    "pet" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            let _ = collapse_to_pet(app.clone(), st);
                        }
                    }
                    "quit" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            if let Some(pet_win) = app.get_webview_window("pet") {
                                if pet_win.is_visible().unwrap_or(false) {
                                    persist_pet_outer_position(&pet_win, &st.pet_pos, &st.store);
                                }
                            }
                            st.module_launcher.stop_all();
                            remove_ipc_endpoint(&st.data_dir);
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        if let Some(st) = tray.app_handle().try_state::<AppState>() {
                            let _ = expand_from_pet(tray.app_handle().clone(), st, None, None);
                        }
                    }
                })
                .build(app)?;

            spawn_ipc_server(handle.clone(), data_dir.clone(), shared_store.clone(), ipc_missed.clone());
            spawn_reminder_scheduler(handle.clone(), shared_store.clone(), ipc_missed.clone());
            if let Some(st) = handle.try_state::<AppState>() {
                st.module_launcher.prewarm_auto_start_modules(shared_store.clone());
            }

            // For clean first-launch users, immediately start racing lightweight ~30KB WebP
            // previews into local preview-cache during WebView2 init (0 network traffic for existing users).
            if !init_settings.onboarding_completed && !has_any_installed_custom_pack(&data_dir) {
                spawn_onboarding_preview_prefetch(handle.clone(), data_dir.clone());
            }

            // Quietly heal installed AI clients' SKILL.md index and installed CLI/vb alias on startup
            let heal_store = shared_store.clone();
            let heal_data_dir = data_dir.clone();
            std::thread::spawn(move || {
                let _ = ai_integration::heal_installed_cli_if_needed(&heal_data_dir);
                if let Ok((mods, custom_dirs)) = load_modules_and_custom_dirs(&heal_store) {
                    let _ = skill_sync::sync_all_installed_clients_with_custom(
                        &mods,
                        None,
                        &custom_dirs,
                    );
                }
            });

            if let Some(mw) = app.get_webview_window("main") {
                let _ = mw.set_icon(tauri::include_image!("icons/128x128@2x.png"));
                apply_main_window_theme(&mw, &initial_theme);
            }
            if let Some(pw) = app.get_webview_window("pet") {
                let _ = pw.set_background_color(Some(Color(0, 0, 0, 0)));
                let _ = pw.set_shadow(false);
            }

            if start_min_flag || start_min_cfg {
                if let Some(mw) = app.get_webview_window("main") {
                    let _ = mw.hide();
                    let _ = mw.emit("vetrobox://main-visible", false);
                }
                if let Some(pw) = app.get_webview_window("pet") {
                    position_pet_window(&pw, &shared_store);
                    let _ = pw.emit("vetrobox://pet-visible", true);
                    let _ = pw.show();
                }
            } else {
                if let Some(pw) = app.get_webview_window("pet") {
                    let _ = pw.emit("vetrobox://pet-visible", false);
                }
                // Safety fallback: frontend reveals `main` right after first wallpaper paint;
                // ensure window never remains hidden if WebView2 init takes unusually long.
                let app_fallback = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    if let Some(st) = app_fallback.try_state::<AppState>() {
                        if st.allow_initial_reveal.swap(false, Ordering::AcqRel) {
                            if let Some(mw) = app_fallback.get_webview_window("main") {
                                if !mw.is_visible().unwrap_or(true) {
                                    let _ = mw.emit("vetrobox://main-visible", true);
                                    let _ = mw.show();
                                }
                            }
                        }
                    }
                });
            }
            Ok(())
        })
        .on_window_event(move |win, ev| {
            if win.label() == "main" {
                if let tauri::WindowEvent::Destroyed = ev {
                    if let Some(st) = win.app_handle().try_state::<AppState>() {
                        st.module_launcher.stop_all();
                    }
                    remove_ipc_endpoint(&cleanup_dir);
                }
            } else if win.label() == "pet" {
                if let tauri::WindowEvent::Moved(pos) = ev {
                    if win.is_visible().unwrap_or(false) && is_valid_pet_coord(pos.x, pos.y) {
                        if let Some(st) = win.app_handle().try_state::<AppState>() {
                            schedule_pet_position_save(&st.pet_pos, &st.store, pos.x, pos.y);
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap,
            get_pet_sync_state,
            sync_window_theme,
            reveal_main_if_allowed,
            create_idea,
            update_idea,
            delete_idea,
            promote_idea,
            drain_missed_notices,
            create_item,
            update_item,
            complete_item,
            skip_item,
            defer_item,
            delete_item,
            settle_daily,
            start_focus,
            pause_focus,
            resume_focus,
            list_active_focus,
            stop_focus,
            get_reminder_settings,
            update_reminder_global,
            update_reminder_rule,
            reset_reminder_settings,
            test_reminder_rule,
            list_pet_phrases,
            add_pet_phrase,
            update_pet_phrase,
            delete_pet_phrase,
            reset_pet_phrases,
            test_pet_phrase,
            pet_say,
            list_agent_registry,
            get_analytics,
            undo_action,
            update_settings,
            export_ics_text,
            get_skill_md,
            get_ai_integration_status,
            install_ai_integration,
            uninstall_ai_skill,
            sync_ai_skills,
            cleanup_legacy_skill_duplicates,
            add_custom_ai_skill_dir,
            remove_custom_ai_skill_dir,
            list_modules,
            link_module,
            set_module_enabled,
            remove_module,
            upsert_pulse_widget,
            push_signal,
            act_signal,
            send_test_signal,
            probe_module_health,
            ensure_module_running,
            restart_module_service,
            stop_module_service,
            list_cached_previews,
            fetch_pack_registry,
            install_pack_from_url,
            install_pack_from_zip,
            remove_local_pack,
            seed_demo_data,
            preview_demo_data,
            clear_demo_data_detailed,
            clear_demo_data,
            get_wallpaper,
            list_local_packs,
            open_external_safe,
            expand_from_pet,
            collapse_to_pet,
            hide_to_tray,
            quit_app,
            save_pet_position,
            set_pet_passthrough,
            get_pet_cursor_local,
        ])
        .run(tauri::generate_context!())
        .expect("error while running VetroBox");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pack_path_traversal_and_byte_ranges_are_safe() {
        let tmp = std::env::temp_dir().join(format!("vb-pack-test-{}", uuid::Uuid::now_v7()));
        let pack_dir = tmp.join("packs").join("demo");
        std::fs::create_dir_all(&pack_dir).unwrap();
        let file = pack_dir.join("bg.mp4");
        std::fs::write(&file, b"0123456789").unwrap();

        assert!(resolve_safe_pack_file(&tmp, "demo", "bg.mp4").is_ok());
        assert!(resolve_safe_pack_file(&tmp, "..", "bg.mp4").is_err());
        assert!(resolve_safe_pack_file(&tmp, "demo/sub", "bg.mp4").is_err());
        assert!(resolve_safe_pack_file(&tmp, "demo", "../demo/bg.mp4").is_err());
        assert!(resolve_safe_pack_file(&tmp, "demo", "/etc/passwd").is_err());
        assert!(resolve_safe_pack_file(&tmp, "demo", "C:\\Windows\\win.ini").is_err());

        // Preview cache virtual pack allows single-level cached files and blocks traversal
        let cache_dir = pack_registry::preview_cache_dir(&tmp);
        std::fs::create_dir_all(&cache_dir).unwrap();
        std::fs::write(cache_dir.join("dafeiyu.webp"), b"RIFF0000WEBP").unwrap();
        assert!(resolve_safe_pack_file(&tmp, "_preview_cache", "dafeiyu.webp").is_ok());
        assert!(resolve_safe_pack_file(&tmp, "_preview_cache", "../packs/demo/bg.mp4").is_err());
        assert!(resolve_safe_pack_file(&tmp, "_preview_cache", "sub/dafeiyu.webp").is_err());
        assert_eq!(mime_for_pack_path("loop.mp4"), "video/mp4");
        assert_eq!(mime_for_pack_path("pet.webm"), "video/webm");
        assert_eq!(parse_byte_range("bytes=0-3", 10), Some((0, 3)));
        assert_eq!(parse_byte_range("bytes=-4", 10), Some((6, 9)));
        assert_eq!(parse_byte_range("bytes=10-12", 10), None);
        assert_eq!(parse_byte_range("bytes=5-2", 10), None);
        assert_eq!(percent_decode_segment("bg%20v4.mp4").unwrap(), "bg v4.mp4");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn missed_notices_ring_buffer_evicts_oldest_strictly_at_cap_10_and_handles_zero_cap() {
        let mut q: VecDeque<TransientNotice> = VecDeque::new();
        for i in 1..=25 {
            let n = TransientNotice {
                id: format!("n-{i}"),
                agent: "claude-code".to_string(),
                title: Some(format!("提醒 #{i}")),
                message: format!("消息体 {i}"),
                level: if i % 5 == 0 { "warn" } else { "info" }.to_string(),
                mood: None,
                raw_agent: None,
                created_at: i as i64 * 1000,
            };
            let len = push_missed_notice(&mut q, n, MAX_MISSED_NOTICES);
            assert_eq!(len, i.min(MAX_MISSED_NOTICES));
        }
        assert_eq!(q.len(), 10);
        let ids: Vec<String> = q.drain(..).map(|n| n.id).collect();
        let expected: Vec<String> = (16..=25).map(|i| format!("n-{i}")).collect();
        assert_eq!(ids, expected);
        assert!(q.is_empty());

        // Zero cap never retains any notice
        let len0 = push_missed_notice(
            &mut q,
            TransientNotice {
                id: "n-zero".to_string(),
                agent: "codex".to_string(),
                title: None,
                message: "drop".to_string(),
                level: "info".to_string(),
                mood: None,
                raw_agent: None,
                created_at: 1,
            },
            0,
        );
        assert_eq!(len0, 0);
        assert!(q.is_empty());
    }

    #[test]
    fn window_theme_style_eliminates_white_flash_defaults() {
        let (dark_bg, dark_theme) = theme_to_window_style_with_system("obsidian", true);
        assert_eq!(dark_bg, Color(11, 12, 14, 255));
        assert_eq!(dark_theme, Theme::Dark);

        let (light_bg, light_theme) = theme_to_window_style_with_system("daylight", false);
        assert_eq!(light_bg, Color(244, 244, 246, 255));
        assert_eq!(light_theme, Theme::Light);

        let (light_alias_bg, light_alias_theme) =
            theme_to_window_style_with_system(" LIGHT ", false);
        assert_eq!(light_alias_bg, Color(244, 244, 246, 255));
        assert_eq!(light_alias_theme, Theme::Light);

        // "system" MUST follow OS light/dark preference at cold start (never flash black on light OS or white on dark OS)
        let (sys_dark_bg, sys_dark_theme) = theme_to_window_style_with_system("system", false);
        assert_eq!(sys_dark_bg, Color(11, 12, 14, 255));
        assert_eq!(sys_dark_theme, Theme::Dark);

        let (sys_light_bg, sys_light_theme) = theme_to_window_style_with_system("system", true);
        assert_eq!(sys_light_bg, Color(244, 244, 246, 255));
        assert_eq!(sys_light_theme, Theme::Light);

        let (empty_bg, empty_theme) = theme_to_window_style_with_system("", true);
        assert_eq!(empty_bg, Color(11, 12, 14, 255));
        assert_eq!(empty_theme, Theme::Dark);

        // Smoke-check live OS query (must never panic and always return valid style)
        let (_live_bg, _live_theme) = theme_to_window_style("system");
    }

    #[test]
    fn pet_position_tracker_coalesces_144hz_drag_into_single_write_and_blocks_minimized_coords() {
        let debounce = Duration::from_millis(PET_POS_DEBOUNCE_MS);
        let t0 = Instant::now();
        let mut tracker = PetPositionTracker::with_initial(1200, 600);

        // 1) 150 rapid 144Hz move events spawn at most ONE worker and never trigger premature flush
        let mut spawn_count = 0usize;
        for i in 1..=150 {
            let now = t0 + Duration::from_millis(i * 7);
            if tracker.record_move(1200 + i as i32, 600 - (i as i32 / 2), now) {
                spawn_count += 1;
            }
        }
        assert_eq!(spawn_count, 1, "144Hz drag must spawn strictly 1 single-flight debounce worker");

        // Win32 minimized bogus coords (-32000, -32000) MUST be ignored
        assert!(!tracker.record_move(-32000, -32000, t0 + Duration::from_millis(1060)));

        // Still inside debounce window -> Wait, zero writes
        let act_mid = tracker.next_worker_action(t0 + Duration::from_millis(1200), debounce);
        assert!(matches!(act_mid, PetPosWorkerAction::Wait(_)));

        // After 350ms idle -> exactly 1 Flush carrying the final dragged coordinate
        let act_flush = tracker.next_worker_action(t0 + Duration::from_millis(1500), debounce);
        assert_eq!(act_flush, PetPosWorkerAction::Flush((1350, 525)));
        assert!(!tracker.complete_worker_flush((1350, 525), true));
        assert_eq!(
            tracker.next_worker_action(t0 + Duration::from_millis(2000), debounce),
            PetPosWorkerAction::Stop
        );

        // 2) Drag + immediate release flush (save_pet_position / expand_from_pet) cancels duplicate debounce write
        assert!(tracker.record_move(-1280, 420, t0 + Duration::from_millis(2100))); // valid negative secondary monitor!
        let imm = tracker.take_immediate_flush(Some((-1280, 420)));
        assert_eq!(imm, Some((-1280, 420)));
        tracker.mark_persisted((-1280, 420));
        assert_eq!(
            tracker.next_worker_action(t0 + Duration::from_millis(3000), debounce),
            PetPosWorkerAction::Stop
        );
        // Repeating immediate flush at same coord is a 0-write no-op
        assert_eq!(tracker.take_immediate_flush(Some((-1280, 420))), None);

        // 3) If a new drag arrives while flush is in-flight, worker continues and never drops final coordinate
        assert!(tracker.record_move(900, 400, t0 + Duration::from_millis(3100)));
        assert_eq!(
            tracker.next_worker_action(t0 + Duration::from_millis(3500), debounce),
            PetPosWorkerAction::Flush((900, 400))
        );
        // New move happens while (900, 400) is writing to SQLite
        assert!(!tracker.record_move(912, 408, t0 + Duration::from_millis(3510)));
        assert!(
            tracker.complete_worker_flush((900, 400), true),
            "must keep worker running to flush coordinate recorded mid-write"
        );
        assert_eq!(
            tracker.next_worker_action(t0 + Duration::from_millis(3900), debounce),
            PetPosWorkerAction::Flush((912, 408))
        );
        assert!(!tracker.complete_worker_flush((912, 408), true));
    }

    #[test]
    fn pet_position_end_to_end_persists_final_drag_to_real_sqlite_store() {
        let tmp = std::env::temp_dir().join(format!("vetrobox-petpos-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&tmp).unwrap();
        let store = Arc::new(Mutex::new(Store::open_dir(&tmp).unwrap()));
        let tracker = Arc::new(Mutex::new(PetPositionTracker::with_initial(-1, -1)));

        // Simulate 100 rapid moves in <10ms
        for i in 0..100 {
            schedule_pet_position_save(&tracker, &store, 800 + i, 500 + i);
        }
        // Immediately during drag, SQLite still holds untouched (-1, -1) -> zero mid-drag lock contention
        let mid_cfg = store.lock().unwrap().get_settings().unwrap();
        assert_eq!((mid_cfg.pet_x, mid_cfg.pet_y), (-1, -1));

        // Wait slightly past debounce window (350ms) and verify exact final coordinate persisted
        std::thread::sleep(Duration::from_millis(PET_POS_DEBOUNCE_MS + 180));
        let final_cfg = store.lock().unwrap().get_settings().unwrap();
        assert_eq!((final_cfg.pet_x, final_cfg.pet_y), (899, 599));

        drop(store);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn initial_reveal_gate_is_one_shot_and_blocks_minimized_start() {
        let minimized_gate = AtomicBool::new(false);
        assert!(!minimized_gate.swap(false, Ordering::AcqRel));

        let normal_gate = AtomicBool::new(true);
        assert!(normal_gate.swap(false, Ordering::AcqRel));
        assert!(!normal_gate.swap(false, Ordering::AcqRel));
    }
}
