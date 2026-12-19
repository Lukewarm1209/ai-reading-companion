//! Python backend sidecar lifecycle management for AI Reading Companion Desktop.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Resolved runtime paths for workspace scripts, library data, and PDFs.
#[derive(Clone, Debug)]
pub struct WorkspacePaths {
    pub root_dir: PathBuf,
    pub data_dir: PathBuf,
    pub pdfs_dir: PathBuf,
}

/// Manages an optional owned Python sidecar subprocess bound to loopback HTTP.
pub struct SidecarManager {
    pub port: u16,
    pub owned: bool,
    pub owned_pid: u32,
    child: Mutex<Option<Child>>,
    stopped: AtomicBool,
}

impl SidecarManager {
    /// Start or attach to the Python backend sidecar and return its manager plus health state.
    pub fn start(
        resource_dir: Option<PathBuf>,
        app_data_dir: Option<PathBuf>,
        quick_wait_ms: u64,
    ) -> Result<(Self, bool), String> {
        let paths = resolve_workspace_paths(resource_dir, app_data_dir)?;
        fs::create_dir_all(&paths.data_dir)
            .map_err(|e| format!("Failed to create data directory: {e}"))?;
        fs::create_dir_all(&paths.pdfs_dir)
            .map_err(|e| format!("Failed to create pdfs directory: {e}"))?;

        let preferred_port = std::env::var("AI_READER_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .filter(|&p| p > 0)
            .unwrap_or(8765);

        let force_new = std::env::var("AI_READER_FORCE_NEW_SIDECAR").as_deref() == Ok("1");
        let (port, existing_pid) = pick_port(preferred_port, force_new)?;

        if existing_pid.is_some() {
            return Ok((
                Self {
                    port,
                    owned: false,
                    owned_pid: 0,
                    child: Mutex::new(None),
                    stopped: AtomicBool::new(false),
                },
                true,
            ));
        }

        let python_exe = resolve_python_binary(&paths.root_dir)?;
        let mut child = spawn_sidecar(&python_exe, &paths, port)?;
        let child_pid = child.id();

        let deadline = Instant::now() + Duration::from_millis(quick_wait_ms);
        let mut ready = false;
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                // Another instance won the port race; attach non-owning if healthy.
                if probe_health(port).is_some() {
                    return Ok((
                        Self {
                            port,
                            owned: false,
                            owned_pid: 0,
                            child: Mutex::new(None),
                            stopped: AtomicBool::new(false),
                        },
                        true,
                    ));
                }
                return Err("Python sidecar exited immediately before becoming healthy".to_string());
            }
            if probe_health(port) == Some(child_pid) {
                ready = true;
                break;
            }
            thread::sleep(Duration::from_millis(40));
        }

        let manager = Self {
            port,
            owned: true,
            owned_pid: child_pid,
            child: Mutex::new(Some(child)),
            stopped: AtomicBool::new(false),
        };
        Ok((manager, ready))
    }

    /// Gracefully shut down the owned Python sidecar and guarantee no child survives.
    pub fn stop(&self) {
        if !self.owned || self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        let mut child_opt = self.child.lock().ok().and_then(|mut g| g.take());
        if let Some(ref mut child) = child_opt {
            if matches!(child.try_wait(), Ok(Some(_))) {
                // Child already exited; never send shutdown to an unrelated server on self.port.
                return;
            }
        } else {
            return;
        }

        if self.owned_pid > 0 && probe_health(self.port) == Some(self.owned_pid) {
            let _ = send_local_shutdown(self.port);
        }

        if let Some(mut child) = child_opt {
            let deadline = Instant::now() + Duration::from_millis(900);
            while Instant::now() < deadline {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => thread::sleep(Duration::from_millis(40)),
                    Err(_) => break,
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.stop();
    }
}

fn is_valid_project_root(dir: &Path) -> bool {
    dir.join("server.py").is_file() && dir.join("public").join("index.html").is_file()
}

fn is_dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".ai_reader_write_probe_{}.tmp", std::process::id()));
    match File::create(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Locate the project root containing server.py and resolve writable data/pdfs directories.
pub fn resolve_workspace_paths(
    resource_dir: Option<PathBuf>,
    app_data_dir: Option<PathBuf>,
) -> Result<WorkspacePaths, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(env_root) = std::env::var("AI_READER_ROOT") {
        let trimmed = env_root.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        let mut cur = exe_path.parent();
        for _ in 0..8 {
            if let Some(dir) = cur {
                candidates.push(dir.to_path_buf());
                cur = dir.parent();
            } else {
                break;
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let mut cur = Some(cwd.as_path());
        for _ in 0..5 {
            if let Some(dir) = cur {
                candidates.push(dir.to_path_buf());
                cur = dir.parent();
            } else {
                break;
            }
        }
    }
    if let Some(res) = resource_dir {
        candidates.push(res.clone());
        candidates.push(res.join("resources"));
    }

    let root_dir = candidates
        .into_iter()
        .find(|cand| is_valid_project_root(cand))
        .ok_or_else(|| "Could not locate AI Reading Companion server.py workspace".to_string())?;

    let env_data = std::env::var("AI_READER_DATA_DIR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let env_pdfs = std::env::var("AI_READER_PDFS_DIR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let (default_data, default_pdfs) =
        if root_dir.join("data").is_dir() || is_dir_writable(&root_dir) {
            (root_dir.join("data"), root_dir.join("pdfs"))
        } else if let Some(ad) = app_data_dir {
            (ad.join("data"), ad.join("pdfs"))
        } else {
            (root_dir.join("data"), root_dir.join("pdfs"))
        };

    Ok(WorkspacePaths {
        root_dir,
        data_dir: env_data.unwrap_or(default_data),
        pdfs_dir: env_pdfs.unwrap_or(default_pdfs),
    })
}

/// Probe http://127.0.0.1:<port>/api/health directly over TcpStream (bypassing any HTTP proxy).
pub fn probe_health(port: u16) -> Option<u32> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(220)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(450)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));

    let req = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;

    let mut raw = String::new();
    stream.read_to_string(&mut raw).ok()?;
    let body = raw.split_once("\r\n\r\n").map(|(_, b)| b).unwrap_or("");
    let val: serde_json::Value = serde_json::from_str(body.trim()).ok()?;
    if val.get("ok").and_then(|v| v.as_bool()) == Some(true)
        && val.get("antigravityMode").is_some()
    {
        return val.get("pid").and_then(|v| v.as_u64()).map(|p| p as u32);
    }
    None
}

/// Wait until the loopback Python server reports healthy, returning its PID.
pub fn wait_until_healthy(port: u16, timeout: Duration) -> Option<u32> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Some(pid) = probe_health(port) {
            return Some(pid);
        }
        thread::sleep(Duration::from_millis(40));
    }
    None
}

fn send_local_shutdown(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(350)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));
    let req = format!(
        "POST /api/shutdown HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut sink = [0u8; 256];
    let _ = stream.read(&mut sink);
    true
}

fn pick_port(preferred: u16, force_new: bool) -> Result<(u16, Option<u32>), String> {
    if !force_new {
        if let Some(pid) = probe_health(preferred) {
            return Ok((preferred, Some(pid)));
        }
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", preferred)) {
            drop(listener);
            return Ok((preferred, None));
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Failed to allocate local loopback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read allocated port: {e}"))?
        .port();
    drop(listener);
    Ok((port, None))
}

#[cfg(windows)]
fn resolve_python_binary(root: &Path) -> Result<PathBuf, String> {
    let portable = root.join(".runtime").join("python-win").join("python.exe");
    if portable.is_file() {
        return Ok(portable);
    }
    let bootstrap = root.join("scripts").join("ensure-python-win.ps1");
    if bootstrap.is_file() {
        let mut cmd = Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &bootstrap.to_string_lossy(),
            "-PrintPathOnly",
        ])
        .current_dir(root)
        .creation_flags(CREATE_NO_WINDOW);
        let output = cmd
            .output()
            .map_err(|e| format!("Failed to invoke Windows portable Python bootstrapper: {e}"))?;
        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if let Some(last) = stdout.lines().rev().find(|l| !l.trim().is_empty()) {
                let path = PathBuf::from(last.trim());
                if path.is_file() {
                    return Ok(path);
                }
            }
        }
    }
    Err("Portable Python 3.12 runtime could not be located or bootstrapped".to_string())
}

#[cfg(not(windows))]
fn resolve_python_binary(_root: &Path) -> Result<PathBuf, String> {
    for cand in [
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
    ] {
        let p = PathBuf::from(cand);
        if p.is_file() {
            return Ok(p);
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let cand = dir.join("python3");
            if cand.is_file() {
                return Ok(cand);
            }
        }
    }
    Err("python3 was not found on this machine".to_string())
}

fn spawn_sidecar(python_exe: &Path, paths: &WorkspacePaths, port: u16) -> Result<Child, String> {
    let server_script = paths.root_dir.join("server.py");
    let log_out = File::create(paths.data_dir.join("desktop-sidecar.log"))
        .map(Stdio::from)
        .unwrap_or_else(|_| Stdio::null());
    let log_err = File::create(paths.data_dir.join("desktop-sidecar.err.log"))
        .map(Stdio::from)
        .unwrap_or_else(|_| Stdio::null());

    let mut cmd = Command::new(python_exe);
    cmd.arg(&server_script)
        .arg("--port")
        .arg(port.to_string())
        .arg("--data-dir")
        .arg(&paths.data_dir)
        .arg("--pdfs-dir")
        .arg(&paths.pdfs_dir)
        .current_dir(&paths.root_dir)
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::null())
        .stdout(log_out)
        .stderr(log_err);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd.spawn()
        .map_err(|e| format!("Failed to spawn Python sidecar process: {e}"))
}
