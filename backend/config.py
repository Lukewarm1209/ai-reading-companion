"""Application configuration, system proxy auto-detection, and preferred browser launch."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import webbrowser
from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class AppConfig:
    """Immutable runtime paths and server settings for an AI Reading Companion instance."""

    root_dir: Path
    public_dir: Path
    pdfs_dir: Path
    data_dir: Path
    articles_dir: Path
    audio_dir: Path
    tmp_jobs_dir: Path
    vocab_file: Path
    pid_file: Path
    auth_cache_file: Path
    shelf_index_file: Path
    win_render_ps1: Path
    win_tts_ps1: Path
    mac_render_jxa: Path
    port: int = 8765
    auto_shutdown: bool = False
    idle_grace_seconds: int = 6

    @classmethod
    def from_args(
        cls,
        root_dir: Path,
        port: int = 8765,
        auto_shutdown: bool = False,
        idle_grace_seconds: int = 6,
        data_dir: str = "",
        pdfs_dir: str = "",
    ) -> AppConfig:
        """Build an AppConfig from CLI options, resolving custom data/PDF directories."""
        root = root_dir.resolve()
        resolved_data = Path(data_dir).expanduser().resolve() if data_dir.strip() else (root / "data")
        resolved_pdfs = Path(pdfs_dir).expanduser().resolve() if pdfs_dir.strip() else (root / "pdfs")
        return cls(
            root_dir=root,
            public_dir=root / "public",
            pdfs_dir=resolved_pdfs,
            data_dir=resolved_data,
            articles_dir=resolved_data / "articles",
            audio_dir=resolved_data / "audio",
            tmp_jobs_dir=resolved_data / "tmp_jobs",
            vocab_file=resolved_data / "vocab.json",
            pid_file=resolved_data / "server.pid",
            auth_cache_file=resolved_data / "agy_auth_cache.json",
            shelf_index_file=resolved_data / "shelf_index.json",
            win_render_ps1=root / "scripts" / "windows" / "render-pdf.ps1",
            win_tts_ps1=root / "scripts" / "windows" / "local-tts.ps1",
            mac_render_jxa=root / "scripts" / "macos" / "render-pdf.jxa",
            port=int(port),
            auto_shutdown=bool(auto_shutdown),
            idle_grace_seconds=max(1, int(idle_grace_seconds)),
        )

    def ensure_directories(self) -> None:
        """Create required runtime directories and seed an empty vocab.json if absent."""
        for directory in (
            self.public_dir,
            self.pdfs_dir,
            self.data_dir,
            self.articles_dir,
            self.audio_dir,
            self.tmp_jobs_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)
        if not self.vocab_file.exists():
            self.vocab_file.write_text("[]", encoding="utf-8")


def subprocess_hidden_kwargs() -> dict[str, Any]:
    """Return platform kwargs that suppress console window flashes on Windows."""
    if sys.platform == "win32":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}
    return {}


def _ensure_loopback_no_proxy() -> None:
    """Ensure local loopback hosts bypass HTTP proxies in urllib and child processes."""
    required = ("127.0.0.1", "localhost", "::1")
    current = os.environ.get("NO_PROXY") or os.environ.get("no_proxy") or ""
    existing = [tok.strip() for tok in current.split(",") if tok.strip()]
    lower_set = {tok.lower() for tok in existing}
    for host in required:
        if host not in lower_set:
            existing.append(host)
    merged = ",".join(existing)
    os.environ["NO_PROXY"] = merged
    os.environ["no_proxy"] = merged


def _read_windows_system_proxy() -> tuple[str, str]:
    """Read active Windows Internet Settings HTTP/HTTPS proxy via stdlib winreg."""
    try:
        import winreg  # type: ignore[import-not-found]

        reg_path = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
            enabled, _ = winreg.QueryValueEx(key, "ProxyEnable")
            if int(enabled) != 1:
                return "", ""
            raw_server, _ = winreg.QueryValueEx(key, "ProxyServer")
    except Exception:
        return "", ""

    raw = str(raw_server or "").strip()
    if not raw:
        return "", ""

    http_proxy = ""
    https_proxy = ""
    if "=" in raw:
        for part in raw.split(";"):
            if "=" not in part:
                continue
            proto, val = part.split("=", 1)
            proto = proto.strip().lower()
            val = val.strip()
            if not val:
                continue
            if not re.match(r"^https?://", val, re.IGNORECASE):
                val = f"http://{val}"
            if proto == "http":
                http_proxy = val
            elif proto == "https":
                https_proxy = val
    else:
        normalized = raw if re.match(r"^https?://", raw, re.IGNORECASE) else f"http://{raw}"
        http_proxy = normalized
        https_proxy = normalized
    return http_proxy, https_proxy


def _read_macos_system_proxy() -> tuple[str, str]:
    """Read active macOS System Settings proxy via scutil --proxy."""
    try:
        out = subprocess.check_output(
            ["scutil", "--proxy"],
            text=True,
            timeout=5,
            stderr=subprocess.DEVNULL,
        )
    except Exception:
        return "", ""

    kv: dict[str, str] = {}
    for line in out.splitlines():
        match = re.match(r"^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$", line)
        if match:
            kv[match.group(1)] = match.group(2)

    http_proxy = ""
    https_proxy = ""
    if kv.get("HTTPEnable") == "1" and kv.get("HTTPProxy") and kv.get("HTTPPort"):
        http_proxy = f"http://{kv['HTTPProxy']}:{kv['HTTPPort']}"
    if kv.get("HTTPSEnable") == "1" and kv.get("HTTPSProxy") and kv.get("HTTPSPort"):
        https_proxy = f"http://{kv['HTTPSProxy']}:{kv['HTTPSPort']}"
    return http_proxy, https_proxy


def init_system_proxy_env() -> None:
    """Populate HTTP_PROXY/HTTPS_PROXY from OS settings when unset and protect loopback."""
    _ensure_loopback_no_proxy()
    if os.environ.get("HTTP_PROXY") or os.environ.get("HTTPS_PROXY"):
        return

    if sys.platform == "win32":
        http_proxy, https_proxy = _read_windows_system_proxy()
    elif sys.platform == "darwin":
        http_proxy, https_proxy = _read_macos_system_proxy()
    else:
        return

    if not http_proxy and https_proxy:
        http_proxy = https_proxy
    if not https_proxy and http_proxy:
        https_proxy = http_proxy
    if http_proxy:
        os.environ["HTTP_PROXY"] = http_proxy
    if https_proxy:
        os.environ["HTTPS_PROXY"] = https_proxy


def _find_windows_edge_exe() -> str:
    """Locate Microsoft Edge executable on Windows for rich free neural TTS voices."""
    candidates = [
        Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
    ]
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    if local_app_data:
        candidates.append(Path(local_app_data) / "Microsoft" / "Edge" / "Application" / "msedge.exe")

    for path in candidates:
        if path.is_file():
            return str(path)

    try:
        import winreg  # type: ignore[import-not-found]

        reg_path = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe"
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, reg_path) as key:
            val, _ = winreg.QueryValueEx(key, "")
            if val and Path(str(val)).is_file():
                return str(val)
    except Exception:
        pass

    found = shutil.which("msedge")
    return found or ""


def open_preferred_browser(url: str) -> None:
    """Open url in Microsoft Edge when available, falling back to the OS default browser."""
    if sys.platform == "win32":
        edge = _find_windows_edge_exe()
        if edge:
            subprocess.Popen(
                [edge, url],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                **subprocess_hidden_kwargs(),
            )
            return
        try:
            os.startfile(url)  # type: ignore[attr-defined]
            return
        except Exception:
            pass
        webbrowser.open(url)
        return

    if sys.platform == "darwin":
        edge_apps = [
            Path("/Applications/Microsoft Edge.app"),
            Path.home() / "Applications" / "Microsoft Edge.app",
        ]
        for app in edge_apps:
            if app.exists():
                subprocess.Popen(
                    ["open", "-a", str(app), url],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                return
        subprocess.Popen(["open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return

    opener = shutil.which("xdg-open")
    if opener:
        subprocess.Popen([opener, url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        webbrowser.open(url)
