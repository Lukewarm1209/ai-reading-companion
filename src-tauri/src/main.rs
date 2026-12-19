//! Native Tauri v2 desktop entry point for AI Reading Companion.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod sidecar;

use sidecar::{resolve_workspace_paths, wait_until_healthy, SidecarManager};
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::DownloadEvent;
use tauri::window::Color;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn prepare_platform_env() {
    #[cfg(windows)]
    {
        if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
            std::env::set_var(
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                "--autoplay-policy=no-user-gesture-required",
            );
        }
    }

    #[cfg(not(windows))]
    {
        let home = std::env::var("HOME").unwrap_or_default();
        let existing = std::env::var("PATH").unwrap_or_default();
        let augmented = format!(
            "{home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:{existing}"
        );
        std::env::set_var("PATH", augmented);
    }
}

fn open_external_url(url: &str) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", url])
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}

fn is_allowed_webview_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "blob" | "data" => true,
        "http" | "https" => matches!(
            url.host_str(),
            Some("127.0.0.1" | "localhost" | "[::1]" | "::1" | "tauri.localhost")
        ),
        _ => false,
    }
}

fn focus_main_window(app_handle: &AppHandle) {
    if let Some(win) = app_handle.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn try_activate_existing_instance(lock_file: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(lock_file) else {
        return false;
    };
    let Ok(port) = raw.trim().parse::<u16>() else {
        return false;
    };
    if port == 0 {
        return false;
    }
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(220)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(350)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));
    if stream.write_all(b"SHOW_AI_READER\n").is_err() {
        return false;
    }
    let mut ack = [0u8; 16];
    matches!(stream.read(&mut ack), Ok(n) if n >= 2 && &ack[..2] == b"OK")
}

fn start_single_instance_listener(lock_file: &Path, app_handle: AppHandle) -> Option<PathBuf> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).ok()?;
    let port = listener.local_addr().ok()?.port();
    if let Some(parent) = lock_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(lock_file, port.to_string()).ok()?;
    thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(mut stream) = conn else { continue };
            let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
            let mut buf = [0u8; 64];
            if let Ok(n) = stream.read(&mut buf) {
                if buf[..n].starts_with(b"SHOW_AI_READER") {
                    let _ = stream.write_all(b"OK\n");
                    focus_main_window(&app_handle);
                }
            }
        }
    });
    Some(lock_file.to_path_buf())
}

fn deduplicate_download_path(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("download");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    for idx in 1..1000u32 {
        let name = if ext.is_empty() {
            format!("{stem} ({idx})")
        } else {
            format!("{stem} ({idx}).{ext}")
        };
        let cand = parent.join(name);
        if !cand.exists() {
            return cand;
        }
    }
    path.to_path_buf()
}

fn resolve_download_destination(app_handle: &AppHandle, destination: &mut PathBuf) {
    let target = if destination.is_absolute() {
        destination.clone()
    } else {
        let dl_dir = app_handle
            .path()
            .download_dir()
            .ok()
            .or_else(|| app_handle.path().desktop_dir().ok())
            .unwrap_or_else(std::env::temp_dir);
        let fname = destination
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| !n.is_empty())
            .unwrap_or("AI_Reader_Download");
        dl_dir.join(fname)
    };
    if let Some(parent) = target.parent() {
        let _ = fs::create_dir_all(parent);
    }
    *destination = deduplicate_download_path(&target);
}

fn main() {
    prepare_platform_env();

    let sidecar_holder: Arc<std::sync::Mutex<Option<Arc<SidecarManager>>>> =
        Arc::new(std::sync::Mutex::new(None));
    let instance_lock_holder: Arc<std::sync::Mutex<Option<PathBuf>>> =
        Arc::new(std::sync::Mutex::new(None));
    let holder_setup = Arc::clone(&sidecar_holder);
    let holder_exit = Arc::clone(&sidecar_holder);
    let lock_setup = Arc::clone(&instance_lock_holder);
    let lock_exit = Arc::clone(&instance_lock_holder);

    let app = tauri::Builder::default()
        .setup(move |app| {
            let smoke_mode = std::env::var("AI_READER_DESKTOP_SMOKE_TEST").as_deref() == Ok("1");
            let res_dir = app.path().resource_dir().ok();
            let data_dir = app.path().app_local_data_dir().ok();

            if !smoke_mode {
                if let Ok(paths) = resolve_workspace_paths(res_dir.clone(), data_dir.clone()) {
                    let lock_file = paths.data_dir.join("desktop-instance.port");
                    if try_activate_existing_instance(&lock_file) {
                        std::process::exit(0);
                    }
                    if let Some(owned_lock) =
                        start_single_instance_listener(&lock_file, app.handle().clone())
                    {
                        if let Ok(mut slot) = lock_setup.lock() {
                            *slot = Some(owned_lock);
                        }
                    }
                }
            }

            let (mgr, ready_now) = SidecarManager::start(res_dir, data_dir, 1400)
                .map_err(|msg| std::io::Error::new(std::io::ErrorKind::Other, msg))?;
            let port = mgr.port;
            let owned = mgr.owned;
            let mgr_arc = Arc::new(mgr);
            if let Ok(mut slot) = holder_setup.lock() {
                *slot = Some(Arc::clone(&mgr_arc));
            }

            let target_url: Url = format!("http://127.0.0.1:{port}/?desktop=1")
                .parse()
                .expect("valid loopback reader URL");

            let initial_url = if ready_now {
                WebviewUrl::External(target_url.clone())
            } else {
                WebviewUrl::App("index.html".into())
            };

            let mut win_builder = WebviewWindowBuilder::new(app, "main", initial_url)
                .title("AI Reading Companion")
                .inner_size(1440.0, 920.0)
                .min_inner_size(960.0, 640.0)
                .background_color(Color(0xF6, 0xF3, 0xEC, 0xFF))
                .center()
                .visible(!smoke_mode)
                .on_navigation(|url| {
                    if is_allowed_webview_url(url) {
                        true
                    } else {
                        if matches!(url.scheme(), "http" | "https") {
                            open_external_url(url.as_str());
                        }
                        false
                    }
                })
                .on_download(|webview, event| {
                    if let DownloadEvent::Requested { destination, .. } = event {
                        resolve_download_destination(webview.app_handle(), destination);
                    }
                    true
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                win_builder = win_builder.icon(icon)?;
            }

            let main_win = win_builder.build()?;

            // Build native system tray menu (Show / Quit)
            let show_item = MenuItem::with_id(app, "show", "Show AI Reader", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit AI Reader", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .tooltip("AI Reading Companion")
                .on_menu_event(|app_handle, event| match event.id.as_ref() {
                    "show" => {
                        focus_main_window(app_handle);
                    }
                    "quit" => {
                        app_handle.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        focus_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _tray = tray_builder.build(app)?;

            // If sidecar took longer than quick_wait_ms, navigate automatically once ready
            if !ready_now {
                let win_bg = main_win.clone();
                let url_bg = target_url.clone();
                thread::spawn(move || {
                    if wait_until_healthy(port, Duration::from_secs(20)).is_some() {
                        let _ = win_bg.navigate(url_bg);
                    }
                });
            }

            // Deterministic automated smoke-test hook for CI and test_backend.py (TC-058)
            if smoke_mode {
                let app_handle = app.handle().clone();
                let receipt_path = std::env::var("AI_READER_SMOKE_OUT").unwrap_or_default();
                thread::spawn(move || {
                    let pid = wait_until_healthy(port, Duration::from_secs(12)).unwrap_or(0);
                    thread::sleep(Duration::from_millis(800));
                    if !receipt_path.is_empty() {
                        let payload = serde_json::json!({
                            "ok": pid > 0,
                            "port": port,
                            "sidecarPid": pid,
                            "ownedSidecar": owned,
                            "webviewCreated": true
                        });
                        let _ = fs::write(&receipt_path, payload.to_string());
                    }
                    app_handle.exit(0);
                });
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed to initialize AI Reading Companion Tauri runtime");

    app.run(move |_app_handle, event| match event {
        RunEvent::ExitRequested { .. } | RunEvent::Exit => {
            if let Ok(mut slot) = lock_exit.lock() {
                if let Some(lock_path) = slot.take() {
                    let _ = fs::remove_file(lock_path);
                }
            }
            if let Ok(slot) = holder_exit.lock() {
                if let Some(mgr) = slot.as_ref() {
                    mgr.stop();
                }
            }
        }
        _ => {}
    });
}
