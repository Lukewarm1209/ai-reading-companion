"""Declarative HTTP routing layer and static ETag file server for AI Reading Companion."""

from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler
from typing import Any

from backend.config import open_preferred_browser
from backend.http_context import (
    MAX_ARCHIVE_BODY_BYTES,
    MAX_JSON_BODY_BYTES,
    AppContext,
    PayloadTooLargeError,
    ReusableThreadingHTTPServer,
    ReusableThreadingHTTPServerV6,
    validate_loopback_request,
)
from backend.importers import SsrfSafeRedirectHandler
from backend.utils import compute_weak_etag, is_blocked_fetch_host, is_within, mime_type_for

__all__ = [
    "AppContext",
    "PayloadTooLargeError",
    "ReaderRequestHandler",
    "ReusableThreadingHTTPServer",
    "ReusableThreadingHTTPServerV6",
]

_RE_ARTICLE_ITEM = re.compile(r"^/api/articles/([^/]+)$")
_RE_AUDIO_ITEM = re.compile(r"^/api/audio/([^/]+)$")
_RE_PDF_ITEM = re.compile(r"^/api/pdfs/(.+)$")
_RE_AGY_CANCEL = re.compile(r"^/api/antigravity/cancel/([^/]+)$")
_RE_AGY_POLL = re.compile(r"^/api/antigravity/poll/([^/]+)$")


class ReaderRequestHandler(BaseHTTPRequestHandler):
    """Handles REST API requests, Edge Neural TTS endpoints, and ETag-cached static assets."""

    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True
    wbufsize = -1
    timeout = 30
    server: ReusableThreadingHTTPServer

    def log_message(self, format: str, *args: Any) -> None:
        return

    @property
    def ctx(self) -> AppContext:
        return self.server.ctx

    def _read_body(self, max_bytes: int = MAX_JSON_BODY_BYTES) -> bytes:
        raw_len = (self.headers.get("Content-Length") or "0").strip()
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValueError("Invalid Content-Length") from exc
        if length < 0:
            raise ValueError("Invalid Content-Length")
        if length > max_bytes:
            raise PayloadTooLargeError(f"Request payload exceeds {max_bytes // (1024 * 1024)} MB limit")
        return self.rfile.read(length) if length > 0 else b""

    def _read_json_dict(self, max_bytes: int = MAX_JSON_BODY_BYTES) -> dict[str, Any]:
        raw = self._read_body(max_bytes=max_bytes).decode("utf-8", errors="replace").strip()
        if not raw:
            return {}
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            raise ValueError("Expected JSON object")
        return parsed

    def _send_bytes(
        self, data: bytes, content_type: str, status: int = 200,
        cache_control: str = "no-cache", etag: str = "", extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", cache_control)
        if etag:
            self.send_header("ETag", etag)
        if extra_headers:
            for hk, hv in extra_headers.items():
                self.send_header(hk, hv)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if data:
            self.wfile.write(data)

    def _send_json(self, obj_or_str: Any, status: int = 200) -> None:
        txt = obj_or_str if isinstance(obj_or_str, str) else json.dumps(obj_or_str, ensure_ascii=False)
        self._send_bytes(txt.encode("utf-8"), "application/json; charset=utf-8", status)

    def _extract_client_id(self, query: dict[str, list[str]], body: bytes) -> str:
        cid = (query.get("clientId") or [""])[0].strip()
        if cid:
            return cid
        if body:
            try:
                obj = json.loads(body.decode("utf-8", errors="replace"))
                if isinstance(obj, dict) and str(obj.get("clientId") or "").strip():
                    return str(obj["clientId"]).strip()
            except Exception:
                pass
        return "default"

    def do_GET(self) -> None:
        self._dispatch("GET")

    def do_POST(self) -> None:
        self._dispatch("POST")

    def do_PUT(self) -> None:
        self._dispatch("PUT")

    def do_DELETE(self) -> None:
        self._dispatch("DELETE")

    def _dispatch(self, method: str) -> None:
        ok_req, err_req = validate_loopback_request(method, self.headers)
        if not ok_req:
            self.close_connection = True
            self._send_json({"ok": False, "error": err_req}, 403)
            return

        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        exact_routes: dict[tuple[str, str], Callable[[dict[str, list[str]]], None]] = {
            ("POST", "/api/open-browser"): self._handle_open_browser,
            ("POST", "/api/client/ping"): self._handle_client_ping,
            ("POST", "/api/client/leave"): self._handle_client_leave,
            ("POST", "/api/shutdown"): self._handle_shutdown,
            ("GET", "/api/health"): self._handle_health,
            ("GET", "/api/articles"): self._handle_articles_list,
            ("GET", "/api/articles/search"): self._handle_articles_search,
            ("POST", "/api/articles/batch"): self._handle_articles_batch,
            ("GET", "/api/backup/stats"): self._handle_backup_stats,
            ("GET", "/api/backup/export"): lambda q: self._handle_backup_export("GET", q),
            ("POST", "/api/backup/export"): lambda q: self._handle_backup_export("POST", q),
            ("POST", "/api/backup/import"): self._handle_backup_import,
            ("GET", "/api/pdfs"): self._handle_pdfs_list,
            ("GET", "/api/antigravity/status"): self._handle_agy_status,
            ("POST", "/api/antigravity/warm"): self._handle_agy_warm,
            ("POST", "/api/antigravity/start"): self._handle_agy_start,
            ("POST", "/api/fetch-url"): self._handle_fetch_url,
            ("POST", "/api/parse-epub"): self._handle_parse_epub,
            ("POST", "/api/gemini-proxy"): self._handle_gemini_proxy,
            ("POST", "/api/local-tts"): self._handle_local_tts,
            ("GET", "/api/edge-tts/voices"): self._handle_edge_tts_voices,
            ("POST", "/api/edge-tts/synthesize"): self._handle_edge_tts_synthesize,
            ("GET", "/api/vocab"): lambda q: self._handle_vocab("GET", q),
            ("POST", "/api/vocab"): lambda q: self._handle_vocab("POST", q),
            ("PUT", "/api/vocab"): lambda q: self._handle_vocab("PUT", q),
        }

        try:
            exact_handler = exact_routes.get((method, path))
            if exact_handler is not None:
                exact_handler(query)
                return

            m = _RE_ARTICLE_ITEM.match(path)
            if m and method in ("GET", "POST", "PUT", "DELETE"):
                self._handle_article_item(method, urllib.parse.unquote(m.group(1)))
                return

            m = _RE_AUDIO_ITEM.match(path)
            if m and method in ("GET", "POST", "PUT"):
                self._handle_audio_item(method, urllib.parse.unquote(m.group(1)))
                return

            m = _RE_PDF_ITEM.match(path)
            if m and method in ("GET", "POST", "PUT"):
                self._handle_pdf_item(method, urllib.parse.unquote(m.group(1)))
                return

            m = _RE_AGY_CANCEL.match(path)
            if m and method == "POST":
                payload, status = self.ctx.agy.cancel_job(urllib.parse.unquote(m.group(1)))
                self._send_json(payload, status)
                return

            m = _RE_AGY_POLL.match(path)
            if m and method == "GET":
                payload, status = self.ctx.agy.poll_job(urllib.parse.unquote(m.group(1)))
                self._send_json(payload, status)
                return

            self._handle_static_file(path)
        except PayloadTooLargeError as exc:
            self.close_connection = True
            self._send_json({"ok": False, "error": str(exc)}, 413)
        except (json.JSONDecodeError, ValueError) as exc:
            self._send_json({"ok": False, "error": str(exc)}, 400)
        except Exception as exc:
            self._send_json({"error": str(exc)}, 500)

    def _handle_open_browser(self, _query: dict[str, list[str]]) -> None:
        open_preferred_browser(f"http://localhost:{self.ctx.config.port}/")
        self._send_json({"ok": True})

    def _handle_client_ping(self, query: dict[str, list[str]]) -> None:
        cid = self._extract_client_id(query, self._read_body())
        cnt = self.ctx.lifecycle.ping(cid)
        self._send_json({"ok": True, "activeClients": cnt})

    def _handle_client_leave(self, query: dict[str, list[str]]) -> None:
        cid = self._extract_client_id(query, self._read_body())
        cnt = self.ctx.lifecycle.leave(cid)
        self._send_json({"ok": True, "activeClients": cnt})

    def _handle_shutdown(self, _query: dict[str, list[str]]) -> None:
        host = (self.client_address[0] or "") if self.client_address else ""
        if host not in ("127.0.0.1", "::1", "localhost"):
            self._send_json({"ok": False, "error": "Forbidden"}, 403)
            return
        self._send_json({"ok": True, "stopping": True})
        self.ctx.shutdown_servers()

    def _handle_health(self, _query: dict[str, list[str]]) -> None:
        ag = self.ctx.agy.get_status(non_blocking=True)
        self._send_json({
            "ok": True, "port": self.ctx.config.port, "pid": os.getpid(), "platform": sys.platform,
            "dataDir": str(self.ctx.config.data_dir), "antigravityAvailable": ag["available"],
            "antigravityMode": ag["mode"], "autoShutdown": self.ctx.config.auto_shutdown,
            "activeClients": self.ctx.lifecycle.active_count(), "edgeNeuralTts": True,
        })

    def _handle_articles_list(self, query: dict[str, list[str]]) -> None:
        if (query.get("summary") or [""])[0] == "1":
            self._send_json(self.ctx.store.get_shelf_index_json())
        else:
            self._send_json(self.ctx.store.list_full_articles_json())

    def _handle_articles_search(self, query: dict[str, list[str]]) -> None:
        q_param = (query.get("q") or [""])[0]
        lim_raw = (query.get("limit") or ["300"])[0]
        lim_val = int(lim_raw) if str(lim_raw).isdigit() else 300
        self._send_json(self.ctx.store.search_full_text(q_param, lim_val))

    def _handle_articles_batch(self, _query: dict[str, list[str]]) -> None:
        body_txt = self._read_body().decode("utf-8", errors="replace").strip()
        if not body_txt.startswith("{"):
            self._send_json({"ok": False, "error": "Invalid JSON payload"}, 400)
            return
        try:
            batch_req = json.loads(body_txt)
        except Exception:
            self._send_json({"ok": False, "error": "Invalid JSON payload"}, 400)
            return
        payload, status = self.ctx.store.batch_modify(batch_req)
        self._send_json(payload, status)

    def _handle_article_item(self, method: str, raw_id: str) -> None:
        if method == "GET":
            txt = self.ctx.store.get_article_json(raw_id)
            if txt is not None:
                self._send_json(txt)
            else:
                self._send_json({"error": "Article not found"}, 404)
            return
        if method in ("POST", "PUT"):
            raw_bytes = self._read_body()
            body_txt = raw_bytes.decode("utf-8", errors="replace")
            try:
                self.ctx.store.save_article_json(raw_id, body_txt)
                self._send_json({"ok": True})
            except Exception:
                self._send_json({"error": "Invalid JSON object"}, 400)
            return
        if method == "DELETE":
            self.ctx.store.delete_article(raw_id)
            self._send_json({"ok": True})

    def _handle_backup_stats(self, _query: dict[str, list[str]]) -> None:
        self._send_json(self.ctx.backup.get_stats())

    def _handle_backup_export(self, method: str, query: dict[str, list[str]]) -> None:
        inc_pdfs = (query.get("includePdfs") or ["0"])[0] == "1"
        client_settings = None
        if method == "POST":
            raw = self._read_body()
            if raw:
                try:
                    body_obj = json.loads(raw.decode("utf-8", errors="replace"))
                    if isinstance(body_obj, dict):
                        if "includePdfs" in body_obj:
                            inc_pdfs = bool(body_obj["includePdfs"])
                        if "clientSettings" in body_obj:
                            client_settings = body_obj["clientSettings"]
                except Exception:
                    pass
        zip_bytes = self.ctx.backup.export_zip_bytes(inc_pdfs, client_settings)
        stamp = time.strftime("%Y%m%d")
        self._send_bytes(
            zip_bytes,
            "application/zip",
            200,
            extra_headers={"Content-Disposition": f'attachment; filename="AI_Reader_Backup_{stamp}.zip"'},
        )

    def _handle_backup_import(self, query: dict[str, list[str]]) -> None:
        imp_mode = (query.get("mode") or ["merge"])[0]
        raw_zip = self._read_body(max_bytes=MAX_ARCHIVE_BODY_BYTES)
        try:
            result = self.ctx.backup.import_zip_bytes(raw_zip, imp_mode)
            self._send_json(result)
        except Exception as exc:
            self._send_json({"ok": False, "error": str(exc)}, 400)

    def _handle_audio_item(self, method: str, raw_key: str) -> None:
        if method == "GET":
            entry = self.ctx.store.get_audio_entry(raw_key)
            if entry is not None:
                self._send_bytes(entry[0], entry[1], 200)
            else:
                self._send_json({"cached": False}, 404)
            return
        raw_audio = self._read_body()
        try:
            self.ctx.store.save_audio_bytes(raw_key, raw_audio)
            self._send_json({"ok": True})
        except ValueError as exc:
            self._send_json({"error": str(exc)}, 400)

    def _handle_pdfs_list(self, _query: dict[str, list[str]]) -> None:
        self._send_json(self.ctx.importer.list_pdfs())

    def _handle_pdf_item(self, method: str, raw_name: str) -> None:
        if method == "GET":
            data, status = self.ctx.importer.get_pdf_bytes(raw_name)
            if status == 200 and data is not None:
                self._send_bytes(data, "application/pdf", 200)
            elif status == 403:
                self._send_json({"error": "Forbidden"}, 403)
            else:
                self._send_json({"error": "PDF not found"}, 404)
            return
        payload, status = self.ctx.importer.save_pdf_bytes(
            raw_name, self._read_body(max_bytes=MAX_ARCHIVE_BODY_BYTES)
        )
        self._send_json(payload, status)

    def _handle_agy_status(self, query: dict[str, list[str]]) -> None:
        force_ref = (query.get("refresh") or [""])[0] == "1"
        ag = self.ctx.agy.get_status(force_refresh=force_ref, non_blocking=(not force_ref))
        self._send_json({"available": ag["available"], "mode": ag["mode"], "signedIn": ag["signedIn"]})

    def _handle_agy_warm(self, _query: dict[str, list[str]]) -> None:
        try:
            req_body = self._read_json_dict()
        except Exception:
            req_body = {}
        self.ctx.agy.warm_workers(req_body)
        self._send_json({"ok": True})

    def _handle_agy_start(self, _query: dict[str, list[str]]) -> None:
        job_req = self._read_json_dict()
        payload, status = self.ctx.agy.start_job(job_req)
        self._send_json(payload, status)

    def _handle_fetch_url(self, _query: dict[str, list[str]]) -> None:
        req_obj = self._read_json_dict()
        target_url = str(req_obj.get("url") or "").strip()
        payload, status = self.ctx.importer.fetch_url_article(target_url)
        self._send_json(payload, status)

    def _handle_parse_epub(self, _query: dict[str, list[str]]) -> None:
        epub_bytes = self._read_body(max_bytes=MAX_ARCHIVE_BODY_BYTES)
        if len(epub_bytes) < 64:
            self._send_json({"ok": False, "error": "Empty or invalid EPUB payload"}, 400)
            return
        try:
            self._send_json(self.ctx.importer.parse_epub_bytes(epub_bytes))
        except Exception as exc:
            self._send_json({"ok": False, "error": f"Failed to parse EPUB: {exc}"}, 400)

    def _handle_gemini_proxy(self, _query: dict[str, list[str]]) -> None:
        proxy_obj = self._read_json_dict()
        target_url = str(proxy_obj.get("url") or "")
        up_method = str(proxy_obj.get("method") or "POST").upper()
        up_body = str(proxy_obj.get("body") or "")

        parsed_target = urllib.parse.urlsplit(target_url)
        if parsed_target.scheme != "https":
            self._send_json({"error": {"message": "Proxy only allows HTTPS Gemini endpoints"}}, 400)
            return
        if not parsed_target.hostname or is_blocked_fetch_host(parsed_target.hostname, resolve_dns=True):
            self._send_json({"error": {"message": "Blocked proxy target host"}}, 400)
            return

        data_bytes = up_body.encode("utf-8") if up_method in ("POST", "PUT") else None
        headers = {"Content-Type": "application/json; charset=utf-8"} if data_bytes is not None else {}
        req = urllib.request.Request(target_url, data=data_bytes, method=up_method, headers=headers)
        opener = urllib.request.build_opener(SsrfSafeRedirectHandler())
        try:
            with opener.open(req, timeout=120) as up_res:
                self._send_bytes(up_res.read(), "application/json; charset=utf-8", up_res.status)
        except urllib.error.HTTPError as exc:
            self._send_bytes(exc.read(), "application/json; charset=utf-8", exc.code)
        except Exception as exc:
            self._send_json({"error": {"message": f"Network error reaching Gemini API: {exc}"}}, 502)

    def _handle_local_tts(self, _query: dict[str, list[str]]) -> None:
        tts_obj = self._read_json_dict()
        speak_text = str(tts_obj.get("text") or "")
        prefer_zh = bool(tts_obj.get("preferChinese"))
        target_lang = str(tts_obj.get("lang") or "").strip() or ("zh-CN" if prefer_zh else "en-GB")
        wav_bytes = self.ctx.tts.synthesize_wav(speak_text, target_lang)
        self._send_bytes(wav_bytes, "audio/wav", 200)

    def _handle_edge_tts_voices(self, query: dict[str, list[str]]) -> None:
        force_ref = (query.get("refresh") or [""])[0] == "1"
        voices = self.ctx.edge_tts.list_voices(force_refresh=force_ref)
        self._send_json({"ok": True, "voices": voices})

    def _handle_edge_tts_synthesize(self, _query: dict[str, list[str]]) -> None:
        tts_obj = self._read_json_dict()
        speak_text = str(tts_obj.get("text") or "").strip()
        if not speak_text:
            self._send_json({"ok": False, "error": "Missing text for Edge TTS"}, 400)
            return
        voice = str(tts_obj.get("voice") or "").strip()
        lang = str(tts_obj.get("lang") or "en-GB").strip() or "en-GB"
        cache_key = str(tts_obj.get("cacheKey") or "").strip()
        try:
            mp3_bytes = self.ctx.edge_tts.synthesize_mp3(speak_text, voice=voice, lang=lang, cache_key=cache_key)
            self._send_bytes(mp3_bytes, "audio/mpeg", 200)
        except ValueError as exc:
            self._send_json({"ok": False, "error": str(exc)}, 400)
        except Exception as exc:
            self._send_json({"ok": False, "error": f"Edge neural TTS unavailable: {exc}"}, 502)

    def _handle_vocab(self, method: str, _query: dict[str, list[str]]) -> None:
        if method == "GET":
            self._send_json(self.ctx.store.get_vocab_json())
            return
        raw_vocab = self._read_body().decode("utf-8", errors="replace")
        try:
            self.ctx.store.save_vocab_json(raw_vocab)
            self._send_json({"ok": True})
        except Exception:
            self._send_json({"error": "Expected JSON array"}, 400)

    def _handle_static_file(self, path: str) -> None:
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        candidate = (self.ctx.config.public_dir / rel).resolve()
        if not is_within(self.ctx.config.public_dir, candidate):
            self._send_json({"error": "Forbidden"}, 403)
            return
        if not candidate.is_file():
            self._send_json({"error": "Not found"}, 404)
            return

        st = candidate.stat()
        etag = compute_weak_etag(st)
        is_immutable = rel.startswith("vendor/") or rel == "favicon.ico"
        cache_hdr = "public, max-age=604800, immutable" if is_immutable else "no-cache"
        if (self.headers.get("If-None-Match") or "").strip() == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_hdr)
            self.end_headers()
            return
        if st.st_size <= 524288:
            cache_key = str(candidate)
            with self.ctx.static_cache_lock:
                cached = self.ctx.static_cache.get(cache_key)
            if cached is not None and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
                etag, mime, data = cached[2], cached[3], cached[4]
            else:
                mime, data = mime_type_for(candidate), candidate.read_bytes()
                with self.ctx.static_cache_lock:
                    if len(self.ctx.static_cache) > 128:
                        self.ctx.static_cache.clear()
                    self.ctx.static_cache[cache_key] = (st.st_mtime_ns, st.st_size, etag, mime, data)
        else:
            mime, data = mime_type_for(candidate), candidate.read_bytes()
        self._send_bytes(data, mime, 200, cache_control=cache_hdr, etag=etag)
