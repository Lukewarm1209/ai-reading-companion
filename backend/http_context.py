"""Application dependency container, dual-stack HTTP server classes, and loopback security guards."""

from __future__ import annotations

import socket
import sys
import threading
import urllib.parse
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from backend.agy_engine import AntigravityEngine
from backend.backup import BackupService
from backend.config import AppConfig
from backend.edge_tts_client import EdgeTtsService
from backend.importers import DocumentImporter
from backend.lifecycle import ClientLifecycleManager
from backend.storage import LibraryStore
from backend.tts_local import LocalTtsService

MAX_JSON_BODY_BYTES = 32 * 1024 * 1024
MAX_ARCHIVE_BODY_BYTES = 350 * 1024 * 1024

_TRUSTED_HOSTS = frozenset({"127.0.0.1", "localhost", "::1", "[::1]", "tauri.localhost"})


class PayloadTooLargeError(Exception):
    """Raised when an HTTP request Content-Length exceeds the route maximum."""


def _extract_host_without_port(raw_host: str) -> str:
    host = (raw_host or "").strip().lower()
    if not host:
        return ""
    if host.startswith("["):
        end = host.find("]")
        if end <= 1:
            return ""
        rest = host[end + 1 :]
        if rest and not (rest.startswith(":") and len(rest) > 1 and rest[1:].isdigit()):
            return ""
        return host[1:end]
    if ":" in host:
        name, port = host.split(":", 1)
        if not port or not port.isdigit():
            return ""
        return name
    return host


def _is_trusted_local_origin(origin_val: str) -> bool:
    raw = (origin_val or "").strip()
    if not raw or raw.lower() == "null":
        return False
    parsed = urllib.parse.urlsplit(raw)
    host = (parsed.hostname or "").lower()
    if parsed.scheme in ("http", "https") and host in ("127.0.0.1", "localhost", "::1", "tauri.localhost"):
        return True
    if parsed.scheme == "tauri" and host == "localhost":
        return True
    return False


def validate_loopback_request(method: str, headers: Any) -> tuple[bool, str]:
    """Validate Host, Origin, and Sec-Fetch-Site headers against DNS rebinding and cross-site CSRF."""
    host_hdr = str(headers.get("Host") or "").strip()
    if host_hdr:
        host_only = _extract_host_without_port(host_hdr)
        if host_only not in _TRUSTED_HOSTS:
            return False, "Forbidden Host header"

    if method.upper() in ("POST", "PUT", "DELETE"):
        origin_hdr = str(headers.get("Origin") or "").strip()
        if origin_hdr:
            if not _is_trusted_local_origin(origin_hdr):
                return False, "Cross-origin request blocked"
        fetch_site = str(headers.get("Sec-Fetch-Site") or "").strip().lower()
        if fetch_site == "cross-site" and not (origin_hdr and _is_trusted_local_origin(origin_hdr)):
            return False, "Cross-site fetch blocked"

    return True, ""


@dataclass
class AppContext:
    """Explicit dependency container injected into the HTTP server instance."""

    config: AppConfig
    store: LibraryStore
    backup: BackupService
    importer: DocumentImporter
    tts: LocalTtsService
    edge_tts: EdgeTtsService
    agy: AntigravityEngine
    lifecycle: ClientLifecycleManager
    http_server: ReusableThreadingHTTPServer | None = None
    aux_servers: list[ThreadingHTTPServer] = field(default_factory=list)
    static_cache_lock: threading.Lock = field(default_factory=threading.Lock)
    static_cache: dict[str, tuple[int, int, str, str, bytes]] = field(default_factory=dict)

    @classmethod
    def create(cls, config: AppConfig) -> AppContext:
        """Construct and wire all backend services for a given AppConfig."""
        config.ensure_directories()
        store = LibraryStore(config)
        importer = DocumentImporter(config)
        return cls(
            config=config,
            store=store,
            backup=BackupService(config, store),
            importer=importer,
            tts=LocalTtsService(config),
            edge_tts=EdgeTtsService(config),
            agy=AntigravityEngine(config, importer),
            lifecycle=ClientLifecycleManager(),
        )

    def shutdown_servers(self) -> None:
        """Shut down primary and auxiliary HTTP servers on daemon threads."""
        servers = ([self.http_server] if self.http_server is not None else []) + list(self.aux_servers)
        for srv in servers:
            threading.Thread(target=srv.shutdown, daemon=True).start()


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    """Multi-threaded HTTP server with port reuse, daemon threads, and typed AppContext."""

    # On Windows, SO_REUSEADDR allows dual-binding the same port; disable it so port conflicts fail fast
    allow_reuse_address = sys.platform != "win32"
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        ctx: AppContext,
        handler_cls: type[BaseHTTPRequestHandler] | None = None,
    ) -> None:
        self.ctx = ctx
        if handler_cls is None:
            from backend.http_handler import ReaderRequestHandler

            handler_cls = ReaderRequestHandler
        super().__init__(server_address, handler_cls)
        ctx.http_server = self


class ReusableThreadingHTTPServerV6(ReusableThreadingHTTPServer):
    """IPv6 loopback companion HTTP server registered in AppContext.aux_servers."""

    address_family = socket.AF_INET6

    def __init__(
        self,
        server_address: tuple[str, int],
        ctx: AppContext,
        handler_cls: type[BaseHTTPRequestHandler] | None = None,
    ) -> None:
        self.ctx = ctx
        if handler_cls is None:
            from backend.http_handler import ReaderRequestHandler

            handler_cls = ReaderRequestHandler
        ThreadingHTTPServer.__init__(self, server_address, handler_cls)
        ctx.aux_servers.append(self)
