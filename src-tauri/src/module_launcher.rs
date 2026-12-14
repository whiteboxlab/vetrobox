use crate::host_platform;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use vetrobox_core::models::{
    ModuleHealthProbe, ModuleKind, ModuleLaunchConfig, ModuleRecord, ModuleSource,
};
use vetrobox_core::store::Store;

const DEFAULT_READY_TIMEOUT_MS: u64 = 12_000;
const MIN_READY_TIMEOUT_MS: u64 = 1_000;
const MAX_READY_TIMEOUT_MS: u64 = 30_000;
const POLL_INTERVAL_MS: u64 = 180;

#[derive(Debug, Clone, Serialize)]
pub struct ModuleLaunchResult {
    pub module_id: String,
    pub reachable: bool,
    pub managed: bool,
    pub started_now: bool,
    pub pid: Option<u32>,
    pub probe: ModuleHealthProbe,
    pub error: Option<String>,
    pub log_tail: Option<String>,
}

struct ManagedChild {
    child: Child,
    pid: u32,
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(lp_job_attributes: *mut c_void, lp_name: *const u16) -> isize;
        fn SetInformationJobObject(
            h_job: isize,
            info_class: u32,
            lp_info: *const c_void,
            cb_info_len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(h_job: isize, h_process: isize) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
    }

    pub struct KillOnCloseJob {
        handle: isize,
    }

    // Kernel job handle is thread-safe for AssignProcessToJobObject + CloseHandle on drop.
    unsafe impl Send for KillOnCloseJob {}
    unsafe impl Sync for KillOnCloseJob {}

    impl KillOnCloseJob {
        pub fn new() -> Option<Self> {
            unsafe {
                let h = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
                if h == 0 {
                    return None;
                }
                let mut info = JobObjectExtendedLimitInformation::default();
                info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    h,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    (&info as *const JobObjectExtendedLimitInformation).cast::<c_void>(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                );
                if ok == 0 {
                    CloseHandle(h);
                    return None;
                }
                Some(Self { handle: h })
            }
        }

        pub fn assign(&self, child: &Child) {
            unsafe {
                let proc_handle = child.as_raw_handle() as isize;
                let _ = AssignProcessToJobObject(self.handle, proc_handle);
            }
        }
    }

    impl Drop for KillOnCloseJob {
        fn drop(&mut self) {
            if self.handle != 0 {
                unsafe {
                    CloseHandle(self.handle);
                }
                self.handle = 0;
            }
        }
    }
}

/// Strip Windows `\\?\` verbatim prefix so Python/Node/uv working directories stay clean.
pub fn normalize_host_path(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

pub fn resolve_launch_paths(
    manifest_path: &str,
    launch: &ModuleLaunchConfig,
) -> std::result::Result<(PathBuf, PathBuf), String> {
    let manifest = normalize_host_path(Path::new(manifest_path));
    let root = manifest
        .parent()
        .ok_or_else(|| format!("无法确定模块目录：{}", manifest.display()))?
        .to_path_buf();

    let cwd_rel = launch.cwd.as_deref().map(str::trim).unwrap_or(".");
    let resolved_cwd = if cwd_rel.is_empty() || cwd_rel == "." {
        root.clone()
    } else {
        let joined = root.join(cwd_rel);
        if !joined.is_dir() {
            return Err(format!("启动工作目录不存在：{}", joined.display()));
        }
        joined
    };

    let prog_raw = launch.program.trim();
    if prog_raw.is_empty() {
        return Err("surface.launch.program 不能为空".to_string());
    }

    let resolved_prog = if prog_raw.contains('/') || prog_raw.contains('\\') {
        let p = Path::new(prog_raw);
        let candidate = if p.is_absolute() {
            p.to_path_buf()
        } else {
            root.join(prog_raw)
        };
        if !candidate.is_file() {
            return Err(format!("找不到启动程序：{}", candidate.display()));
        }
        candidate
    } else {
        PathBuf::from(prog_raw)
    };

    Ok((resolved_prog, resolved_cwd))
}

fn read_log_tail(log_path: &Path, max_lines: usize) -> Option<String> {
    let raw = fs::read_to_string(log_path).ok()?;
    let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return None;
    }
    let start = lines.len().saturating_sub(max_lines);
    let tail = lines[start..].join("\n");
    if tail.len() > 800 {
        Some(tail[tail.len() - 800..].to_string())
    } else {
        Some(tail)
    }
}

fn terminate_child(entry: &mut ManagedChild) {
    let _ = entry.child.kill();
    let _ = entry.child.wait();
}

pub struct ModuleProcessManager {
    data_dir: PathBuf,
    children: Mutex<HashMap<String, ManagedChild>>,
    starting: Mutex<HashSet<String>>,
    #[cfg(windows)]
    job: Option<win_job::KillOnCloseJob>,
}

impl ModuleProcessManager {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            children: Mutex::new(HashMap::new()),
            starting: Mutex::new(HashSet::new()),
            #[cfg(windows)]
            job: win_job::KillOnCloseJob::new(),
        }
    }

    fn log_path_for(&self, module_id: &str) -> PathBuf {
        let safe: String = module_id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        self.data_dir.join("logs").join(format!("mod-{safe}.log"))
    }

    pub fn is_managed_alive(&self, module_id: &str) -> Option<u32> {
        let mut guard = self.children.lock().ok()?;
        let alive_pid = match guard.get_mut(module_id) {
            Some(entry) => match entry.child.try_wait() {
                Ok(None) => Some(entry.pid),
                _ => None,
            },
            None => None,
        };
        if alive_pid.is_none() {
            guard.remove(module_id);
        }
        alive_pid
    }

    pub fn stop_module(&self, module_id: &str) -> bool {
        let removed = self
            .children
            .lock()
            .ok()
            .and_then(|mut m| m.remove(module_id));
        if let Some(mut entry) = removed {
            terminate_child(&mut entry);
            true
        } else {
            false
        }
    }

    pub fn stop_all(&self) {
        let drained: Vec<ManagedChild> = self
            .children
            .lock()
            .map(|mut m| m.drain().map(|(_, v)| v).collect())
            .unwrap_or_default();
        for mut entry in drained {
            terminate_child(&mut entry);
        }
    }

    pub async fn ensure_running(&self, rec: &ModuleRecord) -> ModuleLaunchResult {
        // 1. Fast path: if already reachable on loopback, reuse cleanly without duplicating processes.
        let initial_probe = host_platform::probe_loopback_module(rec).await;
        if initial_probe.reachable {
            let pid = self.is_managed_alive(&rec.id);
            return ModuleLaunchResult {
                module_id: rec.id.clone(),
                reachable: true,
                managed: pid.is_some(),
                started_now: false,
                pid,
                probe: initial_probe,
                error: None,
                log_tail: None,
            };
        }

        // 2. Security boundary: ONLY local-linked local_app modules with explicit surface.launch can be spawned.
        if rec.manifest.kind != ModuleKind::LocalApp {
            return ModuleLaunchResult {
                module_id: rec.id.clone(),
                reachable: false,
                managed: false,
                started_now: false,
                pid: None,
                probe: initial_probe,
                error: Some("该模块不是 local_app 本地服务类型".to_string()),
                log_tail: None,
            };
        }

        if rec.source != ModuleSource::LocalLink {
            return ModuleLaunchResult {
                module_id: rec.id.clone(),
                reachable: false,
                managed: false,
                started_now: false,
                pid: None,
                probe: initial_probe,
                error: Some("出于安全隔离，仅支持自动启动本机已链接（local_link）的子工作台".to_string()),
                log_tail: None,
            };
        }

        let Some(launch) = rec.manifest.surface.as_ref().and_then(|s| s.launch.as_ref()) else {
            return ModuleLaunchResult {
                module_id: rec.id.clone(),
                reachable: false,
                managed: false,
                started_now: false,
                pid: None,
                probe: initial_probe,
                error: Some("模块清单未声明 surface.launch，需手动启动本地服务".to_string()),
                log_tail: None,
            };
        };

        let Some(manifest_path) = rec.manifest_path.as_deref() else {
            return ModuleLaunchResult {
                module_id: rec.id.clone(),
                reachable: false,
                managed: false,
                started_now: false,
                pid: None,
                probe: initial_probe,
                error: Some("缺少模块清单路径，请重新执行 vb mod link".to_string()),
                log_tail: None,
            };
        };

        let timeout_ms = launch
            .ready_timeout_ms
            .unwrap_or(DEFAULT_READY_TIMEOUT_MS)
            .clamp(MIN_READY_TIMEOUT_MS, MAX_READY_TIMEOUT_MS);

        // 3. Single-flight gate: if another call is already launching this module, wait for its readiness.
        let acquired = {
            let mut s = match self.starting.lock() {
                Ok(g) => g,
                Err(_) => {
                    return ModuleLaunchResult {
                        module_id: rec.id.clone(),
                        reachable: false,
                        managed: false,
                        started_now: false,
                        pid: None,
                        probe: initial_probe,
                        error: Some("进程管理器状态锁异常".to_string()),
                        log_tail: None,
                    };
                }
            };
            s.insert(rec.id.clone())
        };

        if !acquired {
            let deadline = Instant::now() + Duration::from_millis(timeout_ms);
            let mut last_probe = initial_probe;
            while Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(POLL_INTERVAL_MS)).await;
                last_probe = host_platform::probe_loopback_module(rec).await;
                if last_probe.reachable {
                    let pid = self.is_managed_alive(&rec.id);
                    return ModuleLaunchResult {
                        module_id: rec.id.clone(),
                        reachable: true,
                        managed: pid.is_some(),
                        started_now: false,
                        pid,
                        probe: last_probe,
                        error: None,
                        log_tail: None,
                    };
                }
                let still_starting = self
                    .starting
                    .lock()
                    .map(|s| s.contains(&rec.id))
                    .unwrap_or(false);
                if !still_starting {
                    break;
                }
            }
            let pid = self.is_managed_alive(&rec.id);
            let tail = read_log_tail(&self.log_path_for(&rec.id), 12);
            return ModuleLaunchResult {
                module_id: rec.id.clone(),
                reachable: false,
                managed: pid.is_some(),
                started_now: false,
                pid,
                probe: last_probe,
                error: Some("等待本地服务启动超时".to_string()),
                log_tail: tail,
            };
        }

        // Release single-flight guard reliably on any exit path.
        struct StartingGuard<'a> {
            set: &'a Mutex<HashSet<String>>,
            id: String,
        }
        impl Drop for StartingGuard<'_> {
            fn drop(&mut self) {
                if let Ok(mut g) = self.set.lock() {
                    g.remove(&self.id);
                }
            }
        }
        let _guard = StartingGuard {
            set: &self.starting,
            id: rec.id.clone(),
        };

        // Re-check health after acquiring single-flight lock.
        let recheck = host_platform::probe_loopback_module(rec).await;
        if recheck.reachable {
            let pid = self.is_managed_alive(&rec.id);
            return ModuleLaunchResult {
                module_id: rec.id.clone(),
                reachable: true,
                managed: pid.is_some(),
                started_now: false,
                pid,
                probe: recheck,
                error: None,
                log_tail: None,
            };
        }

        // Clean any stale dead child before spawning a fresh one.
        let _ = self.is_managed_alive(&rec.id);
        let already_alive = self.is_managed_alive(&rec.id);

        let log_path = self.log_path_for(&rec.id);
        let spawned_pid = if let Some(pid) = already_alive {
            pid
        } else {
            let (program, cwd) = match resolve_launch_paths(manifest_path, launch) {
                Ok(pair) => pair,
                Err(msg) => {
                    return ModuleLaunchResult {
                        module_id: rec.id.clone(),
                        reachable: false,
                        managed: false,
                        started_now: false,
                        pid: None,
                        probe: recheck,
                        error: Some(msg),
                        log_tail: None,
                    };
                }
            };

            if let Some(parent) = log_path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let log_file = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&log_path);

            let mut cmd = Command::new(&program);
            cmd.args(&launch.args)
                .current_dir(&cwd)
                .stdin(Stdio::null());
            for (k, v) in &launch.env {
                if !k.trim().is_empty() {
                    cmd.env(k, v);
                }
            }
            match log_file {
                Ok(file) => {
                    if let Ok(err_file) = file.try_clone() {
                        cmd.stdout(Stdio::from(file)).stderr(Stdio::from(err_file));
                    } else {
                        cmd.stdout(Stdio::null()).stderr(Stdio::from(file));
                    }
                }
                Err(_) => {
                    cmd.stdout(Stdio::null()).stderr(Stdio::null());
                }
            }

            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            let child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    return ModuleLaunchResult {
                        module_id: rec.id.clone(),
                        reachable: false,
                        managed: false,
                        started_now: false,
                        pid: None,
                        probe: recheck,
                        error: Some(format!("拉起子工作台进程失败（{}）：{e}", program.display())),
                        log_tail: None,
                    };
                }
            };

            #[cfg(windows)]
            if let Some(ref job) = self.job {
                job.assign(&child);
            }

            let pid = child.id();
            if let Ok(mut map) = self.children.lock() {
                map.insert(
                    rec.id.clone(),
                    ManagedChild {
                        child,
                        pid,
                    },
                );
            }
            pid
        };

        // 4. Poll health_url until ready or process exits early.
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        let mut last_probe = recheck;
        while Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(POLL_INTERVAL_MS)).await;
            last_probe = host_platform::probe_loopback_module(rec).await;
            if last_probe.reachable {
                return ModuleLaunchResult {
                    module_id: rec.id.clone(),
                    reachable: true,
                    managed: true,
                    started_now: already_alive.is_none(),
                    pid: Some(spawned_pid),
                    probe: last_probe,
                    error: None,
                    log_tail: None,
                };
            }

            // Detect immediate crash so we don't stall the UI for 12s.
            let exited_status = self.children.lock().ok().and_then(|mut map| {
                let status = map
                    .get_mut(&rec.id)
                    .and_then(|entry| entry.child.try_wait().ok().flatten());
                if status.is_some() {
                    map.remove(&rec.id);
                }
                status
            });
            if let Some(status) = exited_status {
                let tail = read_log_tail(&log_path, 12);
                return ModuleLaunchResult {
                    module_id: rec.id.clone(),
                    reachable: false,
                    managed: false,
                    started_now: false,
                    pid: None,
                    probe: last_probe,
                    error: Some(format!("本地服务启动后立即退出（退出码 {:?}）", status.code())),
                    log_tail: tail,
                };
            }
        }

        let tail = read_log_tail(&log_path, 12);
        ModuleLaunchResult {
            module_id: rec.id.clone(),
            reachable: false,
            managed: self.is_managed_alive(&rec.id).is_some(),
            started_now: already_alive.is_none(),
            pid: self.is_managed_alive(&rec.id),
            probe: last_probe,
            error: Some(format!("等待本地服务就绪超时（{}s）", timeout_ms / 1000)),
            log_tail: tail,
        }
    }

    pub async fn restart_module(&self, rec: &ModuleRecord) -> ModuleLaunchResult {
        self.stop_module(&rec.id);
        tokio::time::sleep(Duration::from_millis(250)).await;
        self.ensure_running(rec).await
    }

    pub fn prewarm_auto_start_modules(self: &Arc<Self>, store: Arc<Mutex<Store>>) {
        let mgr = Arc::clone(self);
        std::thread::spawn(move || {
            let candidates: Vec<ModuleRecord> = store
                .lock()
                .ok()
                .and_then(|s| s.list_modules(false).ok())
                .unwrap_or_default()
                .into_iter()
                .filter(|m| {
                    m.enabled
                        && m.source == ModuleSource::LocalLink
                        && m.manifest.kind == ModuleKind::LocalApp
                        && m.manifest
                            .surface
                            .as_ref()
                            .and_then(|s| s.launch.as_ref())
                            .map(|l| l.auto_start)
                            .unwrap_or(false)
                })
                .collect();
            if candidates.is_empty() {
                return;
            }
            let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            else {
                return;
            };
            rt.block_on(async move {
                for rec in candidates {
                    let _ = mgr.ensure_running(&rec).await;
                }
            });
        });
    }
}

impl Drop for ModuleProcessManager {
    fn drop(&mut self) {
        self.stop_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vetrobox_core::models::{
        ModuleManifest, ModuleNavConfig, ModuleNotifyLevel, ModulePermissions, ModuleSurfaceConfig,
    };

    fn make_record(source: ModuleSource, manifest_path: Option<String>, launch: Option<ModuleLaunchConfig>) -> ModuleRecord {
        ModuleRecord {
            id: "test-mod".to_string(),
            source,
            manifest_path,
            manifest: ModuleManifest {
                schema_version: 1,
                id: "test-mod".to_string(),
                name: "Test Mod".to_string(),
                short_label: Some("TM".to_string()),
                version: "1.0.0".to_string(),
                description: String::new(),
                category: None,
                icon: None,
                kind: ModuleKind::LocalApp,
                nav: Some(ModuleNavConfig::default()),
                pulse: None,
                surface: Some(ModuleSurfaceConfig {
                    surface_type: "local_app".to_string(),
                    url: Some("http://127.0.0.1:59991".to_string()),
                    entry: None,
                    health_url: Some("http://127.0.0.1:59991/health".to_string()),
                    transparent: true,
                    start_hint: None,
                    mode: None,
                    launch,
                }),
                permissions: ModulePermissions::default(),
                ai_commands: Vec::new(),
                webhook: None,
            },
            enabled: true,
            nav_order: 20,
            notify_level: ModuleNotifyLevel::Pet,
            granted_perms: ModulePermissions::default(),
            installed_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn normalize_host_path_strips_windows_verbatim_prefix() {
        let p = normalize_host_path(Path::new(r"\\?\D:\study\x-studio\module.json"));
        assert_eq!(p, PathBuf::from(r"D:\study\x-studio\module.json"));
    }

    #[test]
    fn untrusted_zip_module_is_blocked_from_auto_launch() {
        let tmp = std::env::temp_dir().join(format!("vb_launcher_zip_{}", uuid::Uuid::now_v7()));
        let mgr = ModuleProcessManager::new(tmp.clone());
        let rec = make_record(
            ModuleSource::Zip,
            Some(tmp.join("module.json").display().to_string()),
            Some(ModuleLaunchConfig {
                program: "python".to_string(),
                args: vec!["--version".to_string()],
                cwd: None,
                env: Default::default(),
                auto_start: true,
                ready_timeout_ms: Some(1500),
            }),
        );
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let res = rt.block_on(mgr.ensure_running(&rec));
        assert!(!res.reachable);
        assert!(!res.managed);
        assert!(res.error.unwrap_or_default().contains("local_link"));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn missing_relative_program_returns_clear_error() {
        let tmp = std::env::temp_dir().join(format!("vb_launcher_miss_{}", uuid::Uuid::now_v7()));
        let _ = fs::create_dir_all(&tmp);
        let manifest = tmp.join("module.json");
        let launch = ModuleLaunchConfig {
            program: ".venv/Scripts/nonexistent.exe".to_string(),
            args: vec![],
            cwd: Some(".".to_string()),
            env: Default::default(),
            auto_start: true,
            ready_timeout_ms: Some(1500),
        };
        let err = resolve_launch_paths(&manifest.display().to_string(), &launch).unwrap_err();
        assert!(err.contains("找不到启动程序"));
        let _ = fs::remove_dir_all(&tmp);
    }
}
