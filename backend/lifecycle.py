"""Browser client presence tracking and automatic idle-shutdown watchdog logic."""

from __future__ import annotations

import threading
import time


class ClientLifecycleManager:
    """Tracks active browser tab heartbeats and decides when auto-shutdown should trigger."""

    def __init__(self, stale_client_seconds: float = 150.0, initial_connect_timeout: float = 60.0) -> None:
        self._lock = threading.Lock()
        self._active_clients: dict[str, float] = {}
        self._saw_any_client = False
        self._empty_since_mono: float | None = None
        self._startup_mono = time.monotonic()
        self._stale_client_seconds = stale_client_seconds
        self._initial_connect_timeout = initial_connect_timeout

    def ping(self, client_id: str) -> int:
        """Register or refresh a browser tab heartbeat and return active client count."""
        cid = (client_id or "default").strip() or "default"
        now = time.monotonic()
        with self._lock:
            self._active_clients[cid] = now
            self._saw_any_client = True
            self._empty_since_mono = None
            return len(self._active_clients)

    def leave(self, client_id: str) -> int:
        """Mark a browser tab as closed and start the idle grace timer if none remain."""
        cid = (client_id or "default").strip() or "default"
        now = time.monotonic()
        with self._lock:
            self._active_clients.pop(cid, None)
            if not self._active_clients and self._saw_any_client:
                self._empty_since_mono = now
            return len(self._active_clients)

    def active_count(self) -> int:
        """Return the number of currently tracked browser clients."""
        with self._lock:
            return len(self._active_clients)

    def should_auto_shutdown(
        self,
        auto_shutdown: bool,
        idle_grace_seconds: int,
        has_active_ai_jobs: bool,
    ) -> bool:
        """Evaluate whether all tabs have closed past the grace period with no active AI jobs."""
        if not auto_shutdown:
            return False

        now = time.monotonic()
        with self._lock:
            # Prune stale clients after 150s (safe for Chromium 60s background-tab throttling)
            stale_ids = [
                cid
                for cid, last_seen in self._active_clients.items()
                if (now - last_seen) > self._stale_client_seconds
            ]
            for cid in stale_ids:
                self._active_clients.pop(cid, None)

            if has_active_ai_jobs:
                self._empty_since_mono = None
                return False

            if self._saw_any_client:
                if not self._active_clients:
                    if self._empty_since_mono is None:
                        self._empty_since_mono = now
                        return False
                    return (now - self._empty_since_mono) >= float(idle_grace_seconds)
                self._empty_since_mono = None
                return False

            return (now - self._startup_mono) >= self._initial_connect_timeout
