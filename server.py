#!/usr/bin/env python3
"""Unified cross-platform HTTP server entry point for AI Reading Companion."""

from __future__ import annotations

import argparse
import os
import signal
import sys
import threading
import time
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend.config import AppConfig, init_system_proxy_env, open_preferred_browser  # noqa: E402
from backend.http_handler import AppContext, ReusableThreadingHTTPServer, ReusableThreadingHTTPServerV6  # noqa: E402


def _configure_stdio() -> None:
    """Guard stdout/stderr for UTF-8 logs and windowless pythonw execution on Windows."""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    elif hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")
    elif hasattr(sys.stderr, "reconfigure"):
        try:
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def _watchdog_loop(ctx: AppContext, stop_event: threading.Event) -> None:
    """Prune idle agy workers periodically and trigger clean auto-shutdown when all tabs close."""
    tick = 0
    while not stop_event.wait(1.0):
        tick += 1
        if tick % 15 == 0:
            ctx.agy.prune_idle_workers()
        if ctx.http_server is None:
            continue
        if ctx.lifecycle.should_auto_shutdown(
            auto_shutdown=ctx.config.auto_shutdown,
            idle_grace_seconds=ctx.config.idle_grace_seconds,
            has_active_ai_jobs=ctx.agy.has_active_jobs(),
        ):
            print("No active Reader clients remaining. Shutting down automatically...", flush=True)
            ctx.shutdown_servers()
            return


def _cleanup_pid_file(pid_file: Path) -> None:
    if pid_file.is_file():
        try:
            if pid_file.read_text(encoding="utf-8").strip() == str(os.getpid()):
                pid_file.unlink(missing_ok=True)
        except Exception:
            pass


def build_arg_parser() -> argparse.ArgumentParser:
    """Create the CLI argument parser for server.py."""
    parser = argparse.ArgumentParser(description="AI Reading Companion Cross-Platform Server")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open-browser", action="store_true")
    parser.add_argument("--auto-shutdown", action="store_true")
    parser.add_argument("--idle-grace-seconds", type=int, default=6)
    parser.add_argument("--data-dir", type=str, default="")
    parser.add_argument("--pdfs-dir", type=str, default="")
    return parser


def main(argv: list[str] | None = None) -> None:
    """Start the local HTTP server, lifecycle watchdog, and Antigravity pre-warming."""
    _configure_stdio()
    args = build_arg_parser().parse_args(argv)

    config = AppConfig.from_args(
        root_dir=ROOT_DIR,
        port=args.port,
        auto_shutdown=args.auto_shutdown,
        idle_grace_seconds=args.idle_grace_seconds,
        data_dir=args.data_dir,
        pdfs_dir=args.pdfs_dir,
    )
    init_system_proxy_env()
    ctx = AppContext.create(config)
    http_server = ReusableThreadingHTTPServer(("127.0.0.1", config.port), ctx)
    try:
        v6_server = ReusableThreadingHTTPServerV6(("::1", config.port), ctx)
        threading.Thread(target=v6_server.serve_forever, daemon=True).start()
    except OSError:
        pass
    config.pid_file.write_text(str(os.getpid()), encoding="utf-8")

    def _sig_handler(_signum: int, _frame: object) -> None:
        ctx.shutdown_servers()

    signal.signal(signal.SIGINT, _sig_handler)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _sig_handler)

    stop_event = threading.Event()
    threading.Thread(target=_watchdog_loop, args=(ctx, stop_event), daemon=True).start()

    url = f"http://localhost:{config.port}/"
    print("======================================================", flush=True)
    print("  AI Reading Companion started!", flush=True)
    print(f"  URL:      {url}", flush=True)
    print(f"  PID:      {os.getpid()}", flush=True)
    print(f"  Platform: {sys.platform}", flush=True)
    print(f"  AutoStop: {config.auto_shutdown}", flush=True)
    print(f"  Data Dir: {config.data_dir}", flush=True)
    print("  Press Ctrl+C to stop the server.", flush=True)
    print("======================================================", flush=True)

    if args.open_browser:
        open_preferred_browser(url)

    ctx.agy.prewarm_on_boot()

    try:
        http_server.serve_forever()
    finally:
        stop_event.set()
        http_server.server_close()
        for srv in ctx.aux_servers:
            srv.server_close()
        ctx.agy.shutdown_all()
        if hasattr(ctx.tts, "shutdown"):
            ctx.tts.shutdown()
        _cleanup_pid_file(config.pid_file)


if __name__ == "__main__":
    main()
