#!/usr/bin/env python3
"""
Zero-dependency macOS (and POSIX) HTTP server for AI Reading Companion.
Mirrors the full REST API contract of server.ps1 using only Python 3 stdlib
plus native macOS tools (PDFKit via osascript JXA, say + afconvert, scutil).
"""

import argparse
import base64
import datetime
import html
import io
import json
import os
import posixpath
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
import zipfile
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = ROOT_DIR / "public"
PDFS_DIR = ROOT_DIR / "pdfs"
DATA_DIR = ROOT_DIR / "data"
ARTICLES_DIR = DATA_DIR / "articles"
AUDIO_DIR = DATA_DIR / "audio"
TMP_JOBS_DIR = DATA_DIR / "tmp_jobs"
VOCAB_FILE = DATA_DIR / "vocab.json"
PID_FILE = DATA_DIR / "server.pid"
AUTH_CACHE_FILE = DATA_DIR / "agy_auth_cache.json"
SHELF_INDEX_FILE = DATA_DIR / "shelf_index.json"
RENDER_JXA = ROOT_DIR / "scripts" / "macos" / "render-pdf.jxa"

for _d in (PUBLIC_DIR, PDFS_DIR, DATA_DIR, ARTICLES_DIR, AUDIO_DIR, TMP_JOBS_DIR):
    _d.mkdir(parents=True, exist_ok=True)

if not VOCAB_FILE.exists():
    VOCAB_FILE.write_text("[]", encoding="utf-8")

STATE_LOCK = threading.Lock()
ANTIGRAVITY_JOBS = {}
AGY_WORKER_POOL = []
AGY_STATUS_CACHE = {"checked_at": 0.0, "result": None}
AGY_AUTH_REFRESHING = False
SHELF_INDEX_CACHE = {"signature": "", "json": ""}
SEARCH_CORPUS_CACHE = {"signature": "", "docs": []}
CANCELLED_ANTIGRAVITY_JOBS = {}
MAC_VOICES_CACHE = None
ACTIVE_CLIENTS = {}
SAW_ANY_CLIENT = False
EMPTY_SINCE_MONO = None
STARTUP_MONO = time.monotonic()
AUTO_SHUTDOWN = False
IDLE_GRACE_SECONDS = 6
SERVER_PORT = 8765
HTTP_SERVER = None


def init_system_proxy_env():
    """Populate HTTP_PROXY/HTTPS_PROXY from macOS System Settings when unset."""
    if os.environ.get("HTTP_PROXY") or os.environ.get("HTTPS_PROXY"):
        return
    if sys.platform != "darwin":
        return
    try:
        out = subprocess.check_output(
            ["scutil", "--proxy"], text=True, timeout=5, stderr=subprocess.DEVNULL
        )
    except Exception:
        return

    kv = {}
    for line in out.splitlines():
        m = re.match(r"^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$", line)
        if m:
            kv[m.group(1)] = m.group(2)

    http_proxy = ""
    https_proxy = ""
    if kv.get("HTTPEnable") == "1" and kv.get("HTTPProxy") and kv.get("HTTPPort"):
        http_proxy = f"http://{kv['HTTPProxy']}:{kv['HTTPPort']}"
    if kv.get("HTTPSEnable") == "1" and kv.get("HTTPSProxy") and kv.get("HTTPSPort"):
        https_proxy = f"http://{kv['HTTPSProxy']}:{kv['HTTPSPort']}"
    if not http_proxy and https_proxy:
        http_proxy = https_proxy
    if not https_proxy and http_proxy:
        https_proxy = http_proxy
    if http_proxy:
        os.environ["HTTP_PROXY"] = http_proxy
    if https_proxy:
        os.environ["HTTPS_PROXY"] = https_proxy


def safe_id(raw: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_\-\.]", "_", str(raw or ""))


def is_within(base_dir: Path, candidate: Path) -> bool:
    try:
        candidate.resolve().relative_to(base_dir.resolve())
        return True
    except ValueError:
        return False


def extract_readable_html(raw_html: str) -> dict:
    if not raw_html or not raw_html.strip():
        return {"title": "", "text": ""}

    title = ""
    m_title = re.search(r"<title[^>]*>(.*?)</title>", raw_html, flags=re.IGNORECASE | re.DOTALL)
    if m_title:
        title = html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", m_title.group(1)))).strip()
    if not title:
        m_h1 = re.search(r"<h1[^>]*>(.*?)</h1>", raw_html, flags=re.IGNORECASE | re.DOTALL)
        if m_h1:
            title = html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", m_h1.group(1)))).strip()

    cleaned = re.sub(r"<!--.*?-->", " ", raw_html, flags=re.DOTALL)
    cleaned = re.sub(
        r"<(script|style|noscript|svg|iframe|form|nav|footer|aside)[^>]*>.*?</\1>",
        " ",
        cleaned,
        flags=re.IGNORECASE | re.DOTALL,
    )

    body_part = cleaned
    for tag in ("article", "main"):
        m_sec = re.search(rf"<{tag}[^>]*>(.*?)</{tag}>", cleaned, flags=re.IGNORECASE | re.DOTALL)
        if m_sec and len(re.sub(r"<[^>]+>", "", m_sec.group(1)).strip()) >= 260:
            body_part = m_sec.group(1)
            break
    else:
        m_body = re.search(r"<body[^>]*>(.*?)</body>", cleaned, flags=re.IGNORECASE | re.DOTALL)
        if m_body:
            body_part = m_body.group(1)

    with_breaks = re.sub(r"<\s*br\s*/?\s*>", "\n", body_part, flags=re.IGNORECASE)
    with_breaks = re.sub(
        r"</\s*(p|div|section|article|li|blockquote|h[1-6]|tr)\s*>",
        "\n\n",
        with_breaks,
        flags=re.IGNORECASE,
    )
    no_tags = re.sub(r"<[^>]+>", " ", with_breaks)
    decoded = html.unescape(no_tags)

    paras = []
    for raw_line in decoded.splitlines():
        line = re.sub(r"[\t ]+", " ", raw_line).strip()
        if len(line) >= 2:
            paras.append(line)
    return {"title": title, "text": "\n\n".join(paras).strip()}


def is_blocked_fetch_host(hostname: str) -> bool:
    h = (hostname or "").strip().lower().strip("[]")
    if not h or h in ("localhost", "0.0.0.0", "::1"):
        return True
    if re.match(r"^(127\.|10\.|192\.168\.|169\.254\.|0\.)", h):
        return True
    if re.match(r"^172\.(1[6-9]|2[0-9]|3[0-1])\.", h):
        return True
    if h.startswith(("fe80:", "fc00:", "fd00:")):
        return True
    return False


def parse_epub_archive_bytes(epub_bytes: bytes) -> dict:
    with zipfile.ZipFile(io.BytesIO(epub_bytes), "r") as zf:
        entry_map = {
            name.replace("\\", "/").lstrip("/").lower(): name
            for name in zf.namelist()
        }
        opf_path = ""
        if "meta-inf/container.xml" in entry_map:
            c_xml = zf.read(entry_map["meta-inf/container.xml"]).decode("utf-8", errors="replace")
            m_opf = re.search(r'full-path\s*=\s*"([^"]+\.opf)"', c_xml)
            if m_opf:
                opf_path = m_opf.group(1).replace("\\", "/").lstrip("/")
        if not opf_path:
            for name in zf.namelist():
                if name.lower().endswith(".opf"):
                    opf_path = name.replace("\\", "/").lstrip("/")
                    break
        if not opf_path or opf_path.lower() not in entry_map:
            raise ValueError("Invalid EPUB archive: package .opf manifest not found")

        opf_real = entry_map[opf_path.lower()]
        opf_text = zf.read(opf_real).decode("utf-8", errors="replace")
        opf_dir = posixpath.dirname(opf_path)

        root = ET.fromstring(opf_text)
        book_title = ""
        book_creator = ""
        book_lang = ""
        manifest_href = {}
        spine_ids = []

        for elem in root.iter():
            local = elem.tag.split("}")[-1].lower()
            if local == "title" and not book_title and (elem.text or "").strip():
                book_title = elem.text.strip()
            elif local == "creator" and not book_creator and (elem.text or "").strip():
                book_creator = elem.text.strip()
            elif local == "language" and not book_lang and (elem.text or "").strip():
                book_lang = elem.text.strip()
            elif local == "item":
                item_id = elem.attrib.get("id", "")
                href = elem.attrib.get("href", "")
                mtype = elem.attrib.get("media-type", "")
                if not item_id or not href:
                    continue
                clean_href = urllib.parse.unquote(href.split("#")[0])
                if ("html" in mtype or "xml" in mtype) or re.search(r"\.(xhtml|html|htm)$", clean_href, re.I):
                    joined = posixpath.normpath(posixpath.join(opf_dir, clean_href)).lstrip("/")
                    manifest_href[item_id] = joined
            elif local == "itemref":
                idref = elem.attrib.get("idref", "")
                if idref:
                    spine_ids.append(idref)

        ordered_paths = []
        for idref in spine_ids:
            p = manifest_href.get(idref)
            if p and p not in ordered_paths:
                ordered_paths.append(p)
        if not ordered_paths:
            for p in manifest_href.values():
                if p not in ordered_paths:
                    ordered_paths.append(p)

        chapters = []
        chap_idx = 1
        for rel_p in ordered_paths:
            real_name = entry_map.get(rel_p.lower())
            if not real_name:
                continue
            chap_html = zf.read(real_name).decode("utf-8", errors="replace")
            extracted = extract_readable_html(chap_html)
            txt = extracted["text"]
            if len(txt) < 40:
                continue
            c_title = extracted["title"]
            if not c_title or c_title == book_title:
                first_line = txt.splitlines()[0].strip()
                c_title = first_line if (0 < len(first_line) <= 80) else f"Chapter {chap_idx}"
            preview = txt[:140] + "..." if len(txt) > 140 else txt
            chapters.append(
                {
                    "index": chap_idx,
                    "title": c_title,
                    "charCount": len(txt),
                    "preview": preview,
                    "text": txt,
                }
            )
            chap_idx += 1
            if len(chapters) >= 80:
                break

        return {
            "ok": True,
            "bookTitle": book_title or "Imported EPUB",
            "creator": book_creator,
            "lang": book_lang,
            "chapters": chapters,
        }


def open_preferred_browser(url: str):
    """Prefer Microsoft Edge for rich free multilingual neural TTS voices."""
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
        subprocess.Popen(
            ["open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )
    else:
        opener = shutil.which("xdg-open")
        if opener:
            subprocess.Popen(
                [opener, url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
            )


def find_agy_bin() -> str:
    found = shutil.which("agy")
    if found and os.path.isfile(found):
        return found
    candidates = [
        Path.home() / ".local" / "bin" / "agy",
        Path("/opt/homebrew/bin/agy"),
        Path("/usr/local/bin/agy"),
    ]
    for cand in candidates:
        if cand.is_file():
            return str(cand)
    return ""


def is_conversation_service_available() -> bool:
    return bool(
        os.environ.get("ANTIGRAVITY_LS_ADDRESS")
        and os.environ.get("ANTIGRAVITY_CSRF_TOKEN")
    )


def read_agy_auth_cache(agy_path: str):
    if not agy_path or not AUTH_CACHE_FILE.is_file():
        return None
    try:
        obj = json.loads(AUTH_CACHE_FILE.read_text(encoding="utf-8"))
        if obj.get("agyPath") != agy_path:
            return None
        ts = str(obj.get("checkedAtUtc") or "").replace("Z", "+00:00")
        dt = datetime.datetime.fromisoformat(ts).astimezone(datetime.timezone.utc)
        age = (datetime.datetime.now(datetime.timezone.utc) - dt).total_seconds()
        if age < 86400:
            return {"signedIn": bool(obj.get("signedIn")), "ageSec": age}
    except Exception:
        pass
    return None


def write_agy_auth_cache(agy_path: str, signed_in: bool):
    try:
        payload = {
            "agyPath": agy_path,
            "signedIn": bool(signed_in),
            "checkedAtUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }
        AUTH_CACHE_FILE.write_text(json.dumps(payload), encoding="utf-8")
    except Exception:
        pass


def start_async_agy_auth_check(agy_path: str):
    global AGY_AUTH_REFRESHING
    if not agy_path:
        return
    with STATE_LOCK:
        if AGY_AUTH_REFRESHING:
            return
        AGY_AUTH_REFRESHING = True

    def _worker():
        global AGY_AUTH_REFRESHING
        signed_in = False
        try:
            proc = subprocess.run(
                [agy_path, "login", "--status"],
                capture_output=True,
                text=True,
                timeout=10,
            )
            if "Signed in" in (proc.stdout or "") or proc.returncode == 0:
                signed_in = True
        except Exception:
            signed_in = False
        res = {
            "available": signed_in,
            "mode": "agy_cli" if signed_in else "agy_cli_unauthenticated",
            "signedIn": signed_in,
            "agyPath": agy_path,
        }
        write_agy_auth_cache(agy_path, signed_in)
        with STATE_LOCK:
            AGY_STATUS_CACHE["checked_at"] = time.monotonic()
            AGY_STATUS_CACHE["result"] = res
            AGY_AUTH_REFRESHING = False

    threading.Thread(target=_worker, daemon=True).start()


def get_antigravity_backend_status(force_refresh: bool = False, non_blocking: bool = False) -> dict:
    agy_path = find_agy_bin()
    if is_conversation_service_available():
        return {
            "available": True,
            "mode": "conversation_service",
            "signedIn": True,
            "agyPath": agy_path,
        }
    if not agy_path:
        return {
            "available": False,
            "mode": "none",
            "signedIn": False,
            "agyPath": "",
        }
    now = time.monotonic()
    with STATE_LOCK:
        cached = AGY_STATUS_CACHE["result"]
        if not force_refresh and cached and (now - AGY_STATUS_CACHE["checked_at"] < 120.0):
            return dict(cached)

    if not force_refresh:
        disk_cache = read_agy_auth_cache(agy_path)
        if disk_cache is not None:
            res = {
                "available": disk_cache["signedIn"],
                "mode": "agy_cli" if disk_cache["signedIn"] else "agy_cli_unauthenticated",
                "signedIn": disk_cache["signedIn"],
                "agyPath": agy_path,
            }
            with STATE_LOCK:
                AGY_STATUS_CACHE["checked_at"] = now
                AGY_STATUS_CACHE["result"] = res
            if disk_cache["ageSec"] >= 300:
                start_async_agy_auth_check(agy_path)
            return dict(res)
        if non_blocking:
            start_async_agy_auth_check(agy_path)
            return {
                "available": True,
                "mode": "agy_cli",
                "signedIn": True,
                "agyPath": agy_path,
            }

    signed_in = False
    try:
        proc = subprocess.run(
            [agy_path, "login", "--status"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if "Signed in" in (proc.stdout or "") or proc.returncode == 0:
            signed_in = True
    except Exception:
        signed_in = False

    res = {
        "available": signed_in,
        "mode": "agy_cli" if signed_in else "agy_cli_unauthenticated",
        "signedIn": signed_in,
        "agyPath": agy_path,
    }
    write_agy_auth_cache(agy_path, signed_in)
    with STATE_LOCK:
        AGY_STATUS_CACHE["checked_at"] = now
        AGY_STATUS_CACHE["result"] = res
    return dict(res)


def resolve_agy_cli_model(model_name: str) -> str:
    m = (model_name or "").strip()
    lower = m.lower()
    if not lower or lower == "flash":
        return "gemini-helium-medium"
    if lower == "flash_lite":
        return "gemini-helium-low"
    if lower == "pro":
        return "gemini-4-neon-high"
    return m


def resolve_agy_cli_model_for_task(model_name: str, task_type: str, fast_mode: bool = True) -> str:
    resolved = resolve_agy_cli_model(model_name)
    if task_type in ("lookup_word", "rate_difficulty", "scan_toc"):
        return re.sub(r"-(xhigh|high|medium)$", "-low", resolved)
    if fast_mode and task_type in ("parse_pdf_text", "parse_text"):
        return re.sub(r"-(xhigh|high|medium)$", "-low", resolved)
    if fast_mode and task_type == "parse_pdf":
        return re.sub(r"-(xhigh|high)$", "-medium", resolved)
    return resolved


class AgyStreamWorker:
    """Persistent warm Antigravity CLI stream-json worker eliminating per-call cold start."""

    def __init__(self, agy_path: str, cli_model: str):
        self.id = uuid.uuid4().hex[:8]
        self.model = cli_model
        self.busy = False
        self.turns_used = 0
        self.last_used_mono = time.monotonic()
        self.lock = threading.Lock()
        self.active_job = None
        self.stderr_tail = ""
        self.proc = subprocess.Popen(
            [
                agy_path,
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--model",
                cli_model,
                "--disable-slash-commands",
                "--print-timeout",
                "180s",
            ],
            cwd=str(ROOT_DIR),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
        )
        threading.Thread(target=self._stdout_loop, daemon=True).start()
        threading.Thread(target=self._stderr_loop, daemon=True).start()

    def _stderr_loop(self):
        try:
            while self.proc.stderr:
                chunk = self.proc.stderr.read(4096)
                if not chunk:
                    break
                txt = chunk.decode("utf-8", errors="replace")
                with self.lock:
                    self.stderr_tail = (self.stderr_tail + txt)[-800:]
        except Exception:
            pass

    def _stdout_loop(self):
        try:
            for raw_line in iter(self.proc.stdout.readline, b""):
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                try:
                    ev = json.loads(line)
                except Exception:
                    continue
                ev_type = ev.get("event")
                with self.lock:
                    job = self.active_job
                    if not job:
                        continue
                    if ev_type == "step_update":
                        su = ev.get("step_update") or {}
                        if su.get("step_type") == "agent_response" and su.get("text_delta"):
                            job["partialParts"].append(str(su["text_delta"]))
                    elif ev_type == "result":
                        ro = ev.get("result") or {}
                        job["resultStatus"] = str(ro.get("status") or "")
                        job["reply"] = str(ro.get("response") or "")
                        job["cliError"] = str(ro.get("error") or "")
                        job["turnDone"] = True
        except Exception:
            pass
        finally:
            with self.lock:
                if self.active_job:
                    self.active_job["eof"] = True

    def is_alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def send_prompt(self, prompt_text: str, job_dict: dict):
        ndjson = (
            json.dumps(
                {"event": "user", "message": {"content": prompt_text}},
                ensure_ascii=False,
            )
            + "\n"
        ).encode("utf-8")
        with self.lock:
            self.active_job = job_dict
        self.proc.stdin.write(ndjson)
        self.proc.stdin.flush()

    def dispose(self):
        try:
            if self.proc and self.proc.stdin:
                self.proc.stdin.close()
        except Exception:
            pass
        try:
            if self.proc and self.proc.poll() is None:
                self.proc.kill()
        except Exception:
            pass
        with STATE_LOCK:
            if self in AGY_WORKER_POOL:
                AGY_WORKER_POOL.remove(self)


def ensure_standby_agy_workers(agy_path: str, cli_model: str, desired_idle: int = 1):
    if not agy_path or not cli_model:
        return
    capped = max(1, min(3, int(desired_idle or 1)))
    to_spawn = 0
    with STATE_LOCK:
        alive = []
        idle_for_model = 0
        for w in AGY_WORKER_POOL:
            if w.is_alive():
                alive.append(w)
                if not w.busy and w.model == cli_model:
                    idle_for_model += 1
        AGY_WORKER_POOL[:] = alive
        room = max(0, 4 - len(alive))
        to_spawn = min(room, max(0, capped - idle_for_model))

    for _ in range(to_spawn):
        try:
            w = AgyStreamWorker(agy_path, cli_model)
            with STATE_LOCK:
                AGY_WORKER_POOL.append(w)
        except Exception:
            break


def acquire_agy_worker(agy_path: str, cli_model: str, prefer_fresh: bool = False) -> AgyStreamWorker:
    chosen = None
    with STATE_LOCK:
        alive = []
        for w in AGY_WORKER_POOL:
            if w.is_alive():
                alive.append(w)
                if not w.busy and w.model == cli_model:
                    if prefer_fresh:
                        if w.turns_used == 0 and chosen is None:
                            chosen = w
                    elif chosen is None or w.turns_used < chosen.turns_used:
                        chosen = w
        AGY_WORKER_POOL[:] = alive
        if chosen is not None:
            chosen.busy = True
            chosen.last_used_mono = time.monotonic()
            return chosen

    fresh = AgyStreamWorker(agy_path, cli_model)
    fresh.busy = True
    fresh.last_used_mono = time.monotonic()
    with STATE_LOCK:
        AGY_WORKER_POOL.append(fresh)
    return fresh


def prune_idle_agy_workers():
    now = time.monotonic()
    to_dispose = []
    with STATE_LOCK:
        idle_kept = 0
        for w in list(AGY_WORKER_POOL):
            if not w.is_alive():
                to_dispose.append(w)
            elif not w.busy:
                idle_sec = now - w.last_used_mono
                if idle_sec > 360.0 or (idle_kept >= 2 and idle_sec > 90.0):
                    to_dispose.append(w)
                else:
                    idle_kept += 1
    for w in to_dispose:
        w.dispose()


def get_articles_dir_signature() -> str:
    files = [f for f in ARTICLES_DIR.glob("*.json") if f.is_file()]
    if not files:
        return "v2|0|0"
    max_ns = max(f.stat().st_mtime_ns for f in files)
    return f"v2|{len(files)}|{max_ns}"


def build_article_summary_record(obj: dict) -> dict:
    lang_code = str(obj.get("lang") or "")
    is_cjk = bool(re.match(r"^(ja|zh|ko)", lang_code, re.I))
    sent_count = 0
    word_count = 0
    preview_en = ""
    preview_zh = ""
    for p in obj.get("paragraphs") or []:
        for st in p.get("sentences") or []:
            sent_count += 1
            en_txt = str(st.get("en") or "").strip()
            zh_txt = str(st.get("zh") or "").strip()
            if en_txt:
                if len(preview_en) < 260:
                    preview_en = f"{preview_en} {en_txt}".strip() if preview_en else en_txt
                if zh_txt and len(preview_zh) < 180:
                    preview_zh = f"{preview_zh} {zh_txt}".strip() if preview_zh else zh_txt
                if is_cjk:
                    word_count += len(re.sub(r"\s+", "", en_txt))
                else:
                    word_count += len(en_txt.split())
    if len(preview_en) > 320:
        preview_en = preview_en[:320] + "…"
    if len(preview_zh) > 200:
        preview_zh = preview_zh[:200] + "…"
    chat_hist = obj.get("chatHistory") or []
    ann_obj = obj.get("annotations")
    inline_notes = 0
    if isinstance(ann_obj, dict):
        for av in ann_obj.values():
            if isinstance(av, dict) and str(av.get("note") or "").strip():
                inline_notes += 1
    vocab_words = [
        str(v.get("word") or "")
        for v in (obj.get("vocabulary") or [])[:6]
        if isinstance(v, dict) and v.get("word")
    ]
    return {
        "id": str(obj.get("id") or ""),
        "sourceFile": str(obj.get("sourceFile") or ""),
        "sourceUrl": str(obj.get("sourceUrl") or ""),
        "issueTitle": str(obj.get("issueTitle") or ""),
        "pageRange": str(obj.get("pageRange") or ""),
        "pageNumber": obj.get("pageNumber"),
        "createdAt": str(obj.get("createdAt") or ""),
        "lang": lang_code,
        "category": str(obj.get("category") or ""),
        "section": str(obj.get("section") or ""),
        "title": str(obj.get("title") or ""),
        "subtitle": str(obj.get("subtitle") or ""),
        "summary_zh": str(obj.get("summary_zh") or ""),
        "difficulty": int(obj.get("difficulty") or 0),
        "difficulty_reason": str(obj.get("difficulty_reason") or ""),
        "tags": [str(t) for t in (obj.get("tags") or []) if t],
        "starred": bool(obj.get("starred", False)),
        "archived": bool(obj.get("archived", False)),
        "studyStatus": str(obj.get("studyStatus") or ""),
        "progressPct": int(obj.get("progressPct") or 0),
        "lastSentenceIdx": int(obj.get("lastSentenceIdx") or 0),
        "noteCount": (len(chat_hist) // 2) + inline_notes,
        "vocabWords": vocab_words,
        "firstPreviewEn": preview_en,
        "firstPreviewZh": preview_zh,
        "_sentCount": sent_count,
        "_wordCount": word_count,
        "_isSummary": True,
    }


def get_shelf_index_json() -> str:
    sig = get_articles_dir_signature()
    with STATE_LOCK:
        if SHELF_INDEX_CACHE["signature"] == sig and SHELF_INDEX_CACHE["json"]:
            return SHELF_INDEX_CACHE["json"]

    if SHELF_INDEX_FILE.is_file():
        try:
            disk = json.loads(SHELF_INDEX_FILE.read_text(encoding="utf-8"))
            if isinstance(disk, dict) and disk.get("signature") == sig and isinstance(disk.get("items"), list):
                out_json = json.dumps(disk["items"], ensure_ascii=False)
                with STATE_LOCK:
                    SHELF_INDEX_CACHE["signature"] = sig
                    SHELF_INDEX_CACHE["json"] = out_json
                return out_json
        except Exception:
            pass

    files = sorted(
        (f for f in ARTICLES_DIR.glob("*.json") if f.is_file()),
        key=lambda f: f.stat().st_mtime,
        reverse=True,
    )
    summaries = []
    for f in files:
        try:
            txt = f.read_text(encoding="utf-8", errors="replace").strip()
            if txt.startswith("{"):
                summaries.append(build_article_summary_record(json.loads(txt)))
        except Exception:
            continue
    out_json = json.dumps(summaries, ensure_ascii=False)
    with STATE_LOCK:
        SHELF_INDEX_CACHE["signature"] = sig
        SHELF_INDEX_CACHE["json"] = out_json
    try:
        SHELF_INDEX_FILE.write_text(
            json.dumps({"signature": sig, "items": summaries}, ensure_ascii=False),
            encoding="utf-8",
        )
    except Exception:
        pass
    return out_json


def invalidate_article_caches():
    with STATE_LOCK:
        SHELF_INDEX_CACHE["signature"] = ""
        SEARCH_CORPUS_CACHE["signature"] = ""


def ensure_search_corpus_loaded() -> list:
    sig = get_articles_dir_signature()
    with STATE_LOCK:
        if SEARCH_CORPUS_CACHE["signature"] == sig and SEARCH_CORPUS_CACHE["docs"] is not None:
            return SEARCH_CORPUS_CACHE["docs"]

    files = sorted(
        (f for f in ARTICLES_DIR.glob("*.json") if f.is_file()),
        key=lambda f: f.stat().st_mtime,
        reverse=True,
    )
    docs = []
    for f in files:
        try:
            txt = f.read_text(encoding="utf-8", errors="replace").strip()
            if not txt.startswith("{"):
                continue
            obj = json.loads(txt)
            if not isinstance(obj, dict):
                continue
            art_id = str(obj.get("id") or f.stem)
            title_blob = f"{obj.get('title') or ''}\n{obj.get('subtitle') or ''}"
            tags_str = " ".join(str(t) for t in (obj.get("tags") or []) if t)
            meta_blob = "\n".join(
                [
                    str(obj.get("category") or ""),
                    str(obj.get("section") or ""),
                    str(obj.get("issueTitle") or ""),
                    tags_str,
                ]
            )
            summary_blob = str(obj.get("summary_zh") or "")
            vocab_lines = []
            for v in obj.get("vocabulary") or []:
                if not isinstance(v, dict):
                    continue
                vw = str(v.get("word") or "").strip()
                vm = str(v.get("meaning_zh") or "").strip()
                vu = str(v.get("economist_usage") or "").strip()
                if vw or vm or vu:
                    line = f"{vw} — {vm}" if vm else vw
                    if vu:
                        line = f"{line} ({vu})"
                    vocab_lines.append(line)
            note_lines = []
            ann_obj = obj.get("annotations")
            if isinstance(ann_obj, dict):
                for av in ann_obj.values():
                    if isinstance(av, dict):
                        nt = str(av.get("note") or "").strip()
                        if nt:
                            note_lines.append(nt)
            sentences = []
            s_idx = 0
            for p in obj.get("paragraphs") or []:
                if not isinstance(p, dict):
                    continue
                for st in p.get("sentences") or []:
                    if not isinstance(st, dict):
                        continue
                    sentences.append(
                        {
                            "idx": s_idx,
                            "en": str(st.get("en") or "").strip(),
                            "zh": str(st.get("zh") or "").strip(),
                        }
                    )
                    s_idx += 1
            docs.append(
                {
                    "id": art_id,
                    "titleBlob": title_blob,
                    "metaBlob": meta_blob,
                    "summaryBlob": summary_blob,
                    "vocabLines": vocab_lines,
                    "noteLines": note_lines,
                    "sentences": sentences,
                }
            )
        except Exception:
            continue

    with STATE_LOCK:
        SEARCH_CORPUS_CACHE["signature"] = sig
        SEARCH_CORPUS_CACHE["docs"] = docs
    return docs


def format_search_snippet(raw_text: str, max_len: int = 175) -> str:
    clean = re.sub(r"\s+", " ", str(raw_text or "")).strip()
    return clean if len(clean) <= max_len else (clean[:max_len] + "…")


def search_articles_full_text(query: str, limit: int = 300) -> dict:
    q_trim = str(query or "").strip()
    if not q_trim:
        return {"ok": True, "query": "", "matches": []}
    q_lower = q_trim.lower()
    docs = ensure_search_corpus_loaded()
    capped = max(1, min(1000, int(limit or 300)))
    matches = []

    for doc in docs:
        if q_lower in doc["titleBlob"].lower():
            matches.append({"id": doc["id"], "matchZone": "标题匹配", "snippet": "", "sentIdx": -1})
        elif q_lower in doc["metaBlob"].lower():
            matches.append({"id": doc["id"], "matchZone": "分类/标签匹配", "snippet": "", "sentIdx": -1})
        elif q_lower in doc["summaryBlob"].lower():
            matches.append(
                {
                    "id": doc["id"],
                    "matchZone": "导读匹配",
                    "snippet": format_search_snippet(doc["summaryBlob"], 160),
                    "sentIdx": -1,
                }
            )
        else:
            hit_vocab = next((vl for vl in doc["vocabLines"] if q_lower in vl.lower()), "")
            if hit_vocab:
                matches.append(
                    {
                        "id": doc["id"],
                        "matchZone": "核心词汇匹配",
                        "snippet": format_search_snippet(hit_vocab, 150),
                        "sentIdx": -1,
                    }
                )
            else:
                hit_note = next((nl for nl in doc["noteLines"] if q_lower in nl.lower()), "")
                if hit_note:
                    matches.append(
                        {
                            "id": doc["id"],
                            "matchZone": "个人批注匹配",
                            "snippet": format_search_snippet(hit_note, 150),
                            "sentIdx": -1,
                        }
                    )
                else:
                    for s in doc["sentences"]:
                        if q_lower in s["en"].lower() or q_lower in s["zh"].lower():
                            comb = f"[#{s['idx'] + 1}] {s['en']} — {s['zh']}" if s["zh"] else f"[#{s['idx'] + 1}] {s['en']}"
                            matches.append(
                                {
                                    "id": doc["id"],
                                    "matchZone": "正文原句匹配",
                                    "snippet": format_search_snippet(comb, 180),
                                    "sentIdx": s["idx"],
                                }
                            )
                            break
        if len(matches) >= capped:
            break

    return {"ok": True, "query": q_trim, "matches": matches}


def get_library_backup_stats() -> dict:
    art_files = [f for f in ARTICLES_DIR.glob("*.json") if f.is_file()]
    pdf_files = [f for f in PDFS_DIR.glob("*.pdf") if f.is_file()]
    pdf_bytes = sum(pf.stat().st_size for pf in pdf_files)
    vocab_cnt = 0
    if VOCAB_FILE.is_file():
        try:
            va = json.loads(VOCAB_FILE.read_text(encoding="utf-8"))
            if isinstance(va, list):
                vocab_cnt = len(va)
        except Exception:
            pass
    return {
        "ok": True,
        "articleCount": len(art_files),
        "vocabCount": vocab_cnt,
        "pdfCount": len(pdf_files),
        "pdfTotalMB": round(pdf_bytes / (1024 * 1024), 2),
    }


def export_library_backup_zip_bytes(include_pdfs: bool = False, client_settings=None) -> bytes:
    art_files = [f for f in ARTICLES_DIR.glob("*.json") if f.is_file()]
    pdf_files = [f for f in PDFS_DIR.glob("*.pdf") if f.is_file()] if include_pdfs else []
    vocab_raw = VOCAB_FILE.read_text(encoding="utf-8") if VOCAB_FILE.is_file() else "[]"
    vocab_cnt = 0
    try:
        va = json.loads(vocab_raw)
        if isinstance(va, list):
            vocab_cnt = len(va)
    except Exception:
        pass

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        manifest = {
            "format": "ai-reading-companion-backup",
            "version": 1,
            "exportedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "platform": sys.platform,
            "includePdfs": bool(include_pdfs),
            "articleCount": len(art_files),
            "vocabCount": vocab_cnt,
            "pdfCount": len(pdf_files),
        }
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False))
        zf.writestr("vocab.json", vocab_raw)
        cs_dict = client_settings if isinstance(client_settings, dict) else {}
        zf.writestr("client_settings.json", json.dumps(cs_dict, ensure_ascii=False))
        for af in art_files:
            txt = af.read_text(encoding="utf-8", errors="replace")
            if txt.strip().startswith("{"):
                zf.writestr(f"articles/{af.name}", txt)
        for pf in pdf_files:
            zf.writestr(f"pdfs/{pf.name}", pf.read_bytes())
    return buf.getvalue()


def import_library_backup_zip_bytes(zip_bytes: bytes, mode: str = "merge") -> dict:
    if not zip_bytes or len(zip_bytes) < 22 or not zip_bytes.startswith(b"PK"):
        raise ValueError("Uploaded file is not a valid ZIP backup archive")
    norm_mode = "overwrite" if str(mode or "").strip().lower() == "overwrite" else "merge"
    try:
        zf = zipfile.ZipFile(io.BytesIO(zip_bytes), "r")
    except Exception as exc:
        raise ValueError(f"Corrupted ZIP archive: {exc}") from exc

    saw_valid = False
    articles_added = 0
    articles_updated = 0
    vocab_added = 0
    vocab_updated = 0
    pdfs_restored = 0
    restored_client_settings = None

    with zf:
        for info in zf.infolist():
            norm_p = info.filename.replace("\\", "/").lstrip("/")
            if not norm_p or norm_p.endswith("/"):
                continue
            if ".." in norm_p.split("/"):
                raise ValueError(f"Rejected unsafe path traversal entry in backup ZIP: {norm_p}")

            if norm_p == "manifest.json":
                m_obj = json.loads(zf.read(info).decode("utf-8", errors="replace"))
                if isinstance(m_obj, dict):
                    saw_valid = True
                continue

            if norm_p == "client_settings.json":
                try:
                    cs_obj = json.loads(zf.read(info).decode("utf-8", errors="replace"))
                    if isinstance(cs_obj, dict):
                        restored_client_settings = cs_obj
                        saw_valid = True
                except Exception:
                    pass
                continue

            if norm_p == "vocab.json":
                inc_arr = json.loads(zf.read(info).decode("utf-8", errors="replace"))
                if isinstance(inc_arr, list):
                    saw_valid = True
                    if norm_mode == "overwrite":
                        clean_list = [it for it in inc_arr if isinstance(it, dict) and str(it.get("word") or "").strip()]
                        VOCAB_FILE.write_text(json.dumps(clean_list, ensure_ascii=False), encoding="utf-8")
                        vocab_updated = len(clean_list)
                    else:
                        local_arr = []
                        if VOCAB_FILE.is_file():
                            try:
                                local_arr = json.loads(VOCAB_FILE.read_text(encoding="utf-8"))
                            except Exception:
                                local_arr = []
                        merged_v = []
                        idx_map = {}
                        for lv in local_arr if isinstance(local_arr, list) else []:
                            if not isinstance(lv, dict):
                                continue
                            wk = str(lv.get("word") or "").strip().lower()
                            if wk:
                                idx_map[wk] = len(merged_v)
                                merged_v.append(lv)
                        for iv in inc_arr:
                            if not isinstance(iv, dict):
                                continue
                            wk = str(iv.get("word") or "").strip().lower()
                            if not wk:
                                continue
                            if wk not in idx_map:
                                idx_map[wk] = len(merged_v)
                                merged_v.append(iv)
                                vocab_added += 1
                            else:
                                ex = merged_v[idx_map[wk]]
                                changed = False
                                if int(iv.get("srsLevel") or 0) > int(ex.get("srsLevel") or 0):
                                    ex["srsLevel"] = int(iv.get("srsLevel") or 0)
                                    if "nextReviewAt" in iv:
                                        ex["nextReviewAt"] = iv["nextReviewAt"]
                                    changed = True
                                if int(iv.get("reviewCount") or 0) > int(ex.get("reviewCount") or 0):
                                    ex["reviewCount"] = int(iv.get("reviewCount") or 0)
                                    changed = True
                                if bool(iv.get("known")) and not bool(ex.get("known")):
                                    ex["known"] = True
                                    changed = True
                                for fk in ("lemma", "phonetic", "source_sentence", "article_title"):
                                    if not str(ex.get(fk) or "").strip() and str(iv.get(fk) or "").strip():
                                        ex[fk] = iv[fk]
                                        changed = True
                                if changed:
                                    vocab_updated += 1
                        VOCAB_FILE.write_text(json.dumps(merged_v, ensure_ascii=False), encoding="utf-8")
                continue

            m_art = re.match(r"^articles/([^/]+)\.json$", norm_p)
            if m_art:
                stem_id = safe_id(m_art.group(1))
                art_txt = zf.read(info).decode("utf-8", errors="replace").strip()
                if not art_txt.startswith("{"):
                    continue
                inc_art = json.loads(art_txt)
                if not isinstance(inc_art, dict):
                    continue
                saw_valid = True
                safe_art_id = safe_id(str(inc_art.get("id") or stem_id))
                if not safe_art_id:
                    continue
                inc_art["id"] = safe_art_id
                dest_fp = ARTICLES_DIR / f"{safe_art_id}.json"
                if not dest_fp.is_file():
                    dest_fp.write_text(json.dumps(inc_art, ensure_ascii=False), encoding="utf-8")
                    articles_added += 1
                elif norm_mode == "overwrite":
                    dest_fp.write_text(json.dumps(inc_art, ensure_ascii=False), encoding="utf-8")
                    articles_updated += 1
                else:
                    loc_art = json.loads(dest_fp.read_text(encoding="utf-8"))
                    if isinstance(loc_art, dict):
                        art_changed = False
                        if bool(inc_art.get("starred")) and not bool(loc_art.get("starred")):
                            loc_art["starred"] = True
                            art_changed = True
                        if str(inc_art.get("studyStatus") or "") == "done" and str(loc_art.get("studyStatus") or "") != "done":
                            loc_art["studyStatus"] = "done"
                            art_changed = True
                        if int(inc_art.get("progressPct") or 0) > int(loc_art.get("progressPct") or 0):
                            loc_art["progressPct"] = int(inc_art.get("progressPct") or 0)
                            art_changed = True
                        if int(inc_art.get("lastSentenceIdx") or 0) > int(loc_art.get("lastSentenceIdx") or 0):
                            loc_art["lastSentenceIdx"] = int(inc_art.get("lastSentenceIdx") or 0)
                            art_changed = True
                        cur_tags = [str(t) for t in (loc_art.get("tags") or []) if t]
                        for itg in inc_art.get("tags") or []:
                            ct = str(itg or "").strip()
                            if ct and not any(x.lower() == ct.lower() for x in cur_tags):
                                cur_tags.append(ct)
                                art_changed = True
                        loc_art["tags"] = cur_tags
                        loc_ann = loc_art.get("annotations") if isinstance(loc_art.get("annotations"), dict) else {}
                        inc_ann = inc_art.get("annotations") if isinstance(inc_art.get("annotations"), dict) else {}
                        for ak, av in inc_ann.items():
                            if ak not in loc_ann:
                                loc_ann[ak] = av
                                art_changed = True
                        loc_art["annotations"] = loc_ann
                        if len(inc_art.get("chatHistory") or []) > len(loc_art.get("chatHistory") or []):
                            loc_art["chatHistory"] = inc_art["chatHistory"]
                            art_changed = True
                        if art_changed:
                            dest_fp.write_text(json.dumps(loc_art, ensure_ascii=False), encoding="utf-8")
                            articles_updated += 1
                continue

            m_pdf = re.match(r"^pdfs/([^/]+\.pdf)$", norm_p, re.I)
            if m_pdf:
                clean_pdf = re.sub(r'[\\/:*?"<>|]', "_", os.path.basename(m_pdf.group(1))).strip()
                if not clean_pdf:
                    continue
                pdf_b = zf.read(info)
                if len(pdf_b) >= 32 and pdf_b.startswith(b"%PDF-"):
                    saw_valid = True
                    dest_pdf = PDFS_DIR / clean_pdf
                    if norm_mode == "overwrite" or not dest_pdf.is_file():
                        dest_pdf.write_bytes(pdf_b)
                        pdfs_restored += 1
                continue

    if not saw_valid:
        raise ValueError("ZIP archive does not contain any recognizable AI Reading Companion backup data")
    invalidate_article_caches()
    return {
        "ok": True,
        "mode": norm_mode,
        "articlesAdded": articles_added,
        "articlesUpdated": articles_updated,
        "vocabAdded": vocab_added,
        "vocabUpdated": vocab_updated,
        "pdfsRestored": pdfs_restored,
        "clientSettings": restored_client_settings,
    }


def invoke_antigravity_service(method_name: str, payload: dict) -> dict:
    addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "")
    token = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "")
    url = f"http://{addr}/product.v1.ConversationService/{method_name}"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": token,
        },
    )
    # Bypass HTTP proxy for loopback ConversationService calls
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=30) as resp:
            txt = resp.read().decode("utf-8", errors="replace").strip()
            return json.loads(txt) if txt else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace") or str(exc)
        raise RuntimeError(f"Antigravity ConversationService.{method_name} failed: {detail}")
    except Exception as exc:
        raise RuntimeError(f"Antigravity ConversationService.{method_name} failed: {exc}")


def get_antigravity_reply_text(conv_id: str) -> str:
    logs_dir = (
        Path.home()
        / ".gemini"
        / "antigravity"
        / "brain"
        / conv_id
        / ".system_generated"
        / "logs"
    )
    full_path = logs_dir / "transcript_full.jsonl"
    compact_path = logs_dir / "transcript.jsonl"
    target = full_path if full_path.is_file() else (compact_path if compact_path.is_file() else None)
    if not target:
        return ""
    try:
        lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
        for line in reversed(lines):
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
                if obj.get("type") == "PLANNER_RESPONSE":
                    content = str(obj.get("content") or "").strip()
                    if content:
                        return content
            except Exception:
                continue
    except Exception:
        pass
    return ""


def extract_json_payload(raw_text: str):
    if not raw_text or not raw_text.strip():
        return None
    t = raw_text.strip()
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", t, flags=re.DOTALL)
    if m:
        t = m.group(1).strip()
    first = t.find("{")
    last = t.rfind("}")
    if first < 0 or last <= first:
        return None
    candidate = t[first : last + 1]
    try:
        parsed = json.loads(candidate)
        if isinstance(parsed, dict):
            return candidate
    except Exception:
        pass
    return None


def render_pdf_pages_to_jpegs(pdf_path: Path, pages: list, out_dir: Path) -> list:
    out_dir.mkdir(parents=True, exist_ok=True)
    pages_csv = ",".join(str(int(p)) for p in pages if int(p) >= 1)

    # Primary: native macOS PDFKit + AppKit renderer via JXA (zero dependencies)
    if sys.platform == "darwin" and RENDER_JXA.is_file():
        proc = subprocess.run(
            [
                "osascript",
                "-l",
                "JavaScript",
                str(RENDER_JXA),
                str(pdf_path),
                str(out_dir),
                pages_csv,
                "1100",
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
        if proc.returncode == 0:
            raw = (proc.stdout or "").strip()
            try:
                paths = json.loads(raw)
                if isinstance(paths, list) and paths:
                    return paths
            except Exception:
                pass

    # Fallback: Poppler pdftoppm if installed
    pdftoppm = shutil.which("pdftoppm")
    if pdftoppm:
        target_pages = [int(p) for p in pages if int(p) >= 1] or [2, 3, 4, 5]
        rendered = []
        for p_num in target_pages:
            prefix = out_dir / f"raw_{p_num:02d}"
            res = subprocess.run(
                [
                    pdftoppm,
                    "-jpeg",
                    "-r",
                    "150",
                    "-f",
                    str(p_num),
                    "-l",
                    str(p_num),
                    "-singlefile",
                    str(pdf_path),
                    str(prefix),
                ],
                capture_output=True,
                text=True,
                timeout=60,
            )
            jpg = out_dir / f"raw_{p_num:02d}.jpg"
            if res.returncode == 0 and jpg.is_file():
                final_jpg = out_dir / f"page_{p_num:02d}.jpg"
                jpg.replace(final_jpg)
                rendered.append(str(final_jpg))
        if rendered:
            return rendered

    raise RuntimeError(
        "Failed to render PDF pages to JPEG. Ensure macOS PDFKit (osascript) or pdftoppm is available."
    )


def list_macos_voices() -> list:
    global MAC_VOICES_CACHE
    if MAC_VOICES_CACHE is not None:
        return MAC_VOICES_CACHE
    voices = []
    if shutil.which("say"):
        try:
            out = subprocess.check_output(
                ["say", "-v", "?"], text=True, timeout=10, stderr=subprocess.DEVNULL
            )
            for line in out.splitlines():
                m = re.match(r"^(.+?)\s+([a-z]{2,3}[_-][A-Za-z0-9]{2,4})\s+#", line)
                if m:
                    voices.append(
                        {
                            "name": m.group(1).strip(),
                            "locale": m.group(2).replace("_", "-"),
                        }
                    )
        except Exception:
            pass
    MAC_VOICES_CACHE = voices
    return voices


def synthesize_local_tts_wav(text: str, target_lang: str) -> bytes:
    if not shutil.which("say") or not shutil.which("afconvert"):
        raise RuntimeError("macOS 'say' or 'afconvert' tool is not available on this system")

    norm = (target_lang or "en-GB").strip().replace("_", "-")
    base = norm.split("-")[0].lower()
    voices = list_macos_voices()
    chosen_voice = ""
    for v in voices:
        if v["locale"].lower() == norm.lower():
            chosen_voice = v["name"]
            break
    if not chosen_voice and base:
        for v in voices:
            if v["locale"].split("-")[0].lower() == base:
                chosen_voice = v["name"]
                break
    if not chosen_voice:
        for v in voices:
            if v["locale"].lower().startswith("en"):
                chosen_voice = v["name"]
                break

    with tempfile.TemporaryDirectory(prefix="ai_reader_tts_") as td:
        txt_path = Path(td) / "input.txt"
        aiff_path = Path(td) / "out.aiff"
        wav_path = Path(td) / "out.wav"
        txt_path.write_text(text, encoding="utf-8")

        cmd = ["say"]
        if chosen_voice:
            cmd.extend(["-v", chosen_voice])
        cmd.extend(["-f", str(txt_path), "-o", str(aiff_path)])
        subprocess.run(cmd, check=True, timeout=60, capture_output=True)
        subprocess.run(
            ["afconvert", "-f", "WAVE", "-d", "LEI16@22050", str(aiff_path), str(wav_path)],
            check=True,
            timeout=60,
            capture_output=True,
        )
        return wav_path.read_bytes()


def mime_type_for(path: Path) -> str:
    ext = path.suffix.lower()
    return {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".ico": "image/x-icon",
        ".wav": "audio/wav",
        ".mp3": "audio/mpeg",
        ".pdf": "application/pdf",
        ".woff2": "font/woff2",
    }.get(ext, "application/octet-stream")


def build_antigravity_prompt(task_type: str, job_req: dict, read_tool_name: str, job_uid: str):
    guardrail = (
        "CRITICAL: Do NOT call write_file, edit_file, write_to_file, replace_file_content, "
        "multi_replace_file_content, run_command, exit_plan_mode, ask_question, or update_steps. "
        "Reply directly with ONLY a valid JSON object matching the schema below (no extra commentary)."
    )
    question_text = str(job_req.get("questionText") or "")
    conv_title = f"AI Reader · {task_type}"
    temp_dir = None

    if task_type in ("ask", "ask_voice"):
        article = job_req.get("article") or {}
        art_title = str(article.get("title") or "")
        art_section = str(article.get("section") or "General")
        art_subtitle = str(article.get("subtitle") or "")
        art_lang = str(article.get("lang") or "en-GB").strip() or "en-GB"
        paras = article.get("paragraphs") or []
        full_lines = []
        for idx, p in enumerate(paras, start=1):
            s_texts = [str(st.get("en") or "") for st in (p.get("sentences") or [])]
            full_lines.append(f"[Paragraph {idx}] " + " ".join(s_texts))
        full_text = "\n".join(full_lines).strip()

        anchor_para = str(job_req.get("anchorParagraphText") or "")
        anchor_sent = str(job_req.get("anchorSentence") or "")
        selected_text = str(job_req.get("selectedText") or "")
        mode = str(job_req.get("mode") or "auto")
        recent_history = (job_req.get("recentHistory") or [])[-6:]
        hist_lines = []
        for h in recent_history:
            h_role = str(h.get("role") or "user")
            h_text = str(h.get("text") or "")
            if len(h_text) > 600:
                h_text = h_text[:600] + "..."
            hist_lines.append(f"{h_role}: {h_text}")
        hist_block = "\n".join(hist_lines) if hist_lines else "(none)"

        tool_rule = f"{guardrail} Do NOT call any tools at all."
        oral_coach = bool(job_req.get("oralCoach", True))
        oral_schema_line = '  "speaking_feedback": null,'
        if task_type == "ask_voice":
            b64_audio = str(job_req.get("audioWavBase64") or "").strip()
            if not b64_audio:
                return None, None, None, None, ("Missing audioWavBase64 for ask_voice", 400)
            temp_dir = TMP_JOBS_DIR / job_uid
            temp_dir.mkdir(parents=True, exist_ok=True)
            wav_path = temp_dir / "question.wav"
            wav_path.write_bytes(base64.b64decode(b64_audio))
            tool_rule = f"{guardrail} Call ONLY {read_tool_name} on this exact audio file path: {wav_path}"
            if oral_coach:
                task_block = (
                    f"The learner recorded a spoken message/question (in {art_lang}, English, Chinese, or mixed language) "
                    f"in the WAV file at: {wav_path}\n"
                    '1. First transcribe their exact spoken words verbatim into "user_question_transcript" (keep any spoken grammar slips as-is for comparison).\n'
                    '2. Listen carefully as a supportive native speaking coach and populate "speaking_feedback":\n'
                    f'   - If they spoke in {art_lang} (or English / mixed Chinese + target language): diagnose any spoken grammar, tense, article/preposition, word-choice, or unnatural phrasing issues in "grammar_and_wording" (in Simplified Chinese), diagnose pronunciation, syllable stress, linking, ending consonants, or intonation heard directly from the WAV audio in "pronunciation_and_delivery" (in Simplified Chinese), provide the most natural native-speaker way to say what they meant in "native_expression" (in {art_lang}), and set "feedback_type" to "correction" (or "praise" if already natural). When "feedback_type" is "correction", gently mention the top 1 oral phrasing/pronunciation tip in 1 brief warm sentence at the start of "spoken_reply" before answering their article question.\n'
                    f'   - If they spoke 100% in Chinese while discussing a non-Chinese article: set "feedback_type" to "target_lang_demo", put an idiomatic {art_lang} spoken version of their exact question/comment into "native_expression", explain the key phrasing pattern in "grammar_and_wording" (in Simplified Chinese), and note key stress/linking tips for saying it aloud in "pronunciation_and_delivery" (in Simplified Chinese).\n'
                    '3. Thoroughly answer their question or respond to their opinion about the article in "answer_markdown" and "spoken_reply".'
                )
                oral_schema_line = '  "speaking_feedback": { "feedback_type": "correction | praise | target_lang_demo", "native_expression": "string (地道母语口语示范，用文章原语种)", "grammar_and_wording": "string (简体中文：口语语法、用词搭配或句式纠偏与解析)", "pronunciation_and_delivery": "string (简体中文：基于录音听感的重音、发音、连读或语调建议)" },'
            else:
                task_block = (
                    f"The learner recorded a spoken question (in Chinese, English, or the article's language: {art_lang}) "
                    f"in the WAV file at: {wav_path}\n"
                    'First transcribe their exact spoken question into "user_question_transcript", '
                    "then answer it thoroughly in context of the anchored sentence."
                )
            conv_title = f"AI Reader Voice QA · {art_title}"
        else:
            directive = question_text
            if not directive.strip():
                if mode == "grammar":
                    sel_part = f' focusing on "{selected_text}" and' if selected_text else ""
                    directive = f"请重点拆解{sel_part}当前句子的语法结构、核心成分与表达亮点（按文章语种 {art_lang} 适配分析）。"
                elif mode == "meaning":
                    directive = "请结合上下文解释这句话的深层含义、背景逻辑以及作者的态度。"
                elif mode == "vocab":
                    target_v = selected_text or anchor_sent
                    directive = f'请精讲 "{target_v}" 中的核心地道词汇、读音/词形变化、常见搭配与语境义，并给仿写例句。'
                else:
                    directive = "请详细解析这句话的语法结构、核心词汇和句意。"
            question_text = directive
            task_block = f"Learner's question: {directive}"
            conv_title = f"AI Reader QA · {art_title}"

        base_lang = re.split(r"[-_]", art_lang)[0].lower()
        if base_lang == "ja":
            lang_guide = "日语文章精讲重点：标注汉字读音（假名/振假名）、拆解助词作用、动词/形容词活用、敬语/礼貌等级与句型连接，并给 1-2 个自然仿写例句。"
        elif base_lang == "ko":
            lang_guide = "韩语文章精讲重点：拆解谚文词形、助词、词尾活用、敬语/半语等级与固定表达，并给 1-2 个自然仿写例句。"
        elif base_lang == "zh":
            lang_guide = "中文文章精讲重点：梳理核心论点与逻辑链、修辞手法、典故/术语与书面表达亮点，并给 1-2 个同类表达仿写例句。"
        else:
            lang_guide = f"外语文章（语种 {art_lang}）精讲重点：先提炼句子主干 (S-V-O / 核心谓语)，再逐层拆解从句、非谓语、倒装、变位/格变化、时态语态与习语/双关，并给 1-2 个地道仿写例句。"

        sel_line = f'\n- Selected phrase: "{selected_text}"' if selected_text else ""
        prompt_text = f"""{tool_rule}

你是一位精通多语种阅读、外刊学术写作与语法教学的资深双语精读导师（当前文章语种：{art_lang}）。

【当前文章】
- Language: {art_lang}
- Section: {art_section}
- Title: {art_title}
- Subtitle: {art_subtitle}
- Full text:
{full_text}

【当前锚定位置】
- Paragraph: {anchor_para}
- Anchored sentence: {anchor_sent}{sel_line}

【语言适配指令】
{lang_guide}

【最近对话上下文】
{hist_block}

【任务】
{task_block}

【输出 JSON Schema】
{{
  "user_question_transcript": "string (语音提问填写转写文本；文字提问原样回填)",
  "answer_markdown": "string (详尽的 Markdown 精讲：语法拆解按上方语言适配指令执行并附 1-2 个仿写例句；词汇讲读音/词形、本义 vs 语境引申义与搭配；内容讲清逻辑链与现实背景)",
  "spoken_reply": "string (100~200字的口语化中文+原文关键表达解答，不含任何星号/井号等 Markdown 符号，适合直接朗读)",
{oral_schema_line}
  "key_takeaway": {{ "word": "string", "meaning_zh": "string", "source_sentence": "string" }}
}}
"""
        return prompt_text, conv_title, temp_dir, question_text, None

    if task_type == "parse_text":
        raw_text = str(job_req.get("rawText") or "")
        custom_title = str(job_req.get("customTitle") or "")
        title_hint = f"Title hint: {custom_title}\n" if custom_title else ""
        conv_title = "AI Reader Parse Text"
        prompt_text = f"""{guardrail} Do NOT call any tools at all.

You are a multilingual editorial parser and reading tutor. The article below may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.).
1. Auto-detect the article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN", "it-IT", "pt-BR", "ru-RU").
2. Structure the article verbatim into paragraphs and individual sentences. Put each original verbatim sentence in "en" (regardless of language). Do NOT alter, translate, summarize, or omit any source sentence in "en".
3. Put an accurate Chinese translation into "zh". If the source language is already Chinese, put a concise plain-Chinese paraphrase or analytical note into "zh".
4. Provide a concise 2-3 sentence Chinese overview in "summary_zh", pick a fitting "category" (e.g. News & Magazines, Books & Essays, Academic & Papers, Tech & Engineering, Business, Finance & economics, Science & technology, Culture, or a matching publication section), 2-5 concise "tags", and 5-8 high-value "vocabulary" items (with "phonetic" containing IPA, kana/furigana, romanization, or pinyin as appropriate; "meaning_zh"; and "economist_usage" explaining stylistic/grammar nuance in context).
5. Rate the article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner/simple everyday sentences, 2=Elementary/clear general prose, 3=Intermediate/standard journalism or essays, 4=Advanced/dense analytical prose with idioms or complex clauses, 5=Expert/highly technical, financial, or literary prose with heavy allusions or intricate syntax) and write "difficulty_reason" STRICTLY in Simplified Chinese ONLY (<=22 chars, never English).
{title_hint}
Article text:
{raw_text}

Output JSON Schema:
{{
  "lang": "string",
  "category": "string",
  "section": "string",
  "title": "string",
  "subtitle": "string",
  "summary_zh": "string",
  "difficulty": 3,
  "difficulty_reason": "string",
  "tags": [ "string" ],
  "paragraphs": [ {{ "sentences": [ {{ "en": "string", "zh": "string" }} ] }} ],
  "vocabulary": [ {{ "word": "string", "phonetic": "string", "meaning_zh": "string", "economist_usage": "string" }} ]
}}
"""
        return prompt_text, conv_title, temp_dir, question_text, None

    if task_type == "rate_difficulty":
        article = job_req.get("article") or {}
        art_title = str(article.get("title") or "")
        art_section = str(article.get("section") or "General")
        art_lang = str(article.get("lang") or "en-GB")
        samples = []
        for p in article.get("paragraphs") or []:
            for st in p.get("sentences") or []:
                samples.append(str(st.get("en") or ""))
                if len(samples) >= 18:
                    break
            if len(samples) >= 18:
                break
        conv_title = f"AI Reader Rate Difficulty · {art_title}"
        prompt_text = f"""{guardrail} Do NOT call any tools at all.

You are a multilingual reading-level evaluator. Rate the reading difficulty of the article below on a 1 to 5 star integer scale:
- 1: Beginner (short simple sentences, basic high-frequency vocabulary)
- 2: Elementary (clear everyday news or narrative, light idioms)
- 3: Intermediate (standard quality journalism/essays, moderate clauses and vocabulary)
- 4: Advanced (dense analytical journalism, complex syntax, idioms/metaphors, domain terms)
- 5: Expert (highly technical academic/financial/literary prose, heavy allusions, intricate inversions)

Article metadata:
- Language: {art_lang}
- Section: {art_section}
- Title: {art_title}
- Excerpt:
{chr(10).join(samples).strip()}

Output JSON Schema:
{{
  "difficulty": 3,
  "difficulty_reason": "string (concise Chinese reason <= 22 chars)"
}}
"""
        return prompt_text, conv_title, temp_dir, question_text, None

    if task_type == "parse_pdf_text":
        pages_text = str(job_req.get("pagesText") or "").strip()
        page_range_label = str(job_req.get("pageRangeLabel") or "")
        if not pages_text:
            return None, None, None, None, ("Missing pagesText for parse_pdf_text", 400)
        conv_title = f"AI Reader Parse PDF Text ({page_range_label})"
        prompt_text = f"""{guardrail} Do NOT call any tools at all.

You are an expert multilingual editorial typesetter and reading tutor. The extracted PDF text below ({page_range_label}) may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.).
Extract ALL editorial articles/sections in exact reading order:
1. Auto-detect each article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN").
2. Rejoin any soft line-break hyphenation and fix minor PDF extraction line wraps faithfully without altering or omitting body sentences.
3. EXCLUDE advertisements, running page headers/footers, page numbers, subscription promos, and isolated chart axis labels. If the pages contain ONLY cover art, table of contents, or advertisements with no real editorial body prose, return {{"articles":[]}}.
4. Preserve every sentence of each article VERBATIM in its ORIGINAL language inside "en" (regardless of language).
5. Provide fluent, accurate Chinese sentence translations in "zh" (or a concise plain-Chinese note if already Chinese), a 2-3 sentence Chinese summary in "summary_zh", a fitting "category", 2-5 concise "tags", and 4-7 high-value "vocabulary" items ("phonetic", "meaning_zh", "economist_usage").
6. Rate each article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner..5=Expert) with "difficulty_reason" written STRICTLY in Simplified Chinese ONLY (<=22 chars, never English).

Extracted PDF pages ({page_range_label}):
{pages_text}

Output JSON Schema:
{{
  "articles": [
    {{
      "lang": "string",
      "category": "string",
      "section": "string",
      "title": "string",
      "subtitle": "string",
      "summary_zh": "string",
      "difficulty": 3,
      "difficulty_reason": "string",
      "tags": [ "string" ],
      "paragraphs": [ {{ "sentences": [ {{ "en": "string", "zh": "string" }} ] }} ],
      "vocabulary": [ {{ "word": "string", "phonetic": "string", "meaning_zh": "string", "economist_usage": "string" }} ]
    }}
  ]
}}
"""
        return prompt_text, conv_title, temp_dir, question_text, None

    if task_type in ("parse_pdf", "scan_toc"):
        pdf_name = str(job_req.get("pdfName") or "").strip()
        pdf_b64 = str(job_req.get("pdfBase64") or "").strip()
        temp_dir = TMP_JOBS_DIR / job_uid
        temp_dir.mkdir(parents=True, exist_ok=True)

        if pdf_name:
            cand = (PDFS_DIR / pdf_name).resolve()
            if not is_within(PDFS_DIR, cand) or not cand.is_file():
                shutil.rmtree(temp_dir, ignore_errors=True)
                return None, None, None, None, ("PDF file not found in local pdfs directory", 404)
            pdf_path = cand
        elif pdf_b64:
            pdf_path = temp_dir / "input.pdf"
            pdf_path.write_bytes(base64.b64decode(pdf_b64))
        else:
            shutil.rmtree(temp_dir, ignore_errors=True)
            return None, None, None, None, ("Missing pdfName or pdfBase64", 400)

        page_nums = [int(p) for p in (job_req.get("pages") or [])] if task_type == "parse_pdf" else []
        img_paths = render_pdf_pages_to_jpegs(pdf_path, page_nums, temp_dir)
        path_list_text = "\n".join(f"- {p}" for p in img_paths)

        if task_type == "scan_toc":
            conv_title = "AI Reader Scan TOC"
            prompt_text = f"""{guardrail} Call ONLY {read_tool_name} on these exact JPEG image paths:
{path_list_text}

Inspect these pages from a multilingual PDF publication (magazine, book, journal, or research paper — Table of Contents / Contents pages).
Auto-detect the primary BCP-47 language code ("lang") and extract all listed articles/chapters with section, title, and printed page number.

Output JSON Schema:
{{
  "issue_date_or_title": "string",
  "lang": "string",
  "items": [ {{ "section": "string", "title": "string", "printed_page": "string" }} ]
}}
"""
        else:
            page_range_label = str(job_req.get("pageRangeLabel") or "")
            conv_title = f"AI Reader Parse PDF ({page_range_label})"
            prompt_text = f"""{guardrail} Call ONLY {read_tool_name} on these exact JPEG image paths:
{path_list_text}

You are an expert multilingual editorial typesetter and reading tutor. The PDF may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.) and may be a magazine, book, journal, or paper.
Inspect these rendered PDF page images ({page_range_label}) and extract ALL editorial articles/sections in exact reading order:
1. Auto-detect each article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN", "it-IT", "pt-BR", "ru-RU").
2. Reconstruct 2-column / 3-column layouts faithfully without scrambling columns or breaking hyphenated words across line wraps.
3. EXCLUDE advertisements, running headers/footers, page numbers, subscription promos, and isolated chart axis numbers.
4. Preserve every sentence of the article body VERBATIM in its ORIGINAL language inside the field "en" (regardless of language). Do NOT translate, summarize, or skip body paragraphs in "en".
5. Provide fluent, accurate Chinese sentence translations in "zh" (if the source language is already Chinese, provide a concise plain-Chinese note/paraphrase). Provide a concise 2-3 sentence Chinese summary in "summary_zh", a fitting "category", 2-5 concise "tags", and 4-8 high-value "vocabulary" items ("phonetic" holds IPA, kana/furigana, romanization, or pinyin as appropriate; "meaning_zh"; and "economist_usage" explaining style/grammar nuance).
6. Rate each article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner, 2=Elementary, 3=Intermediate, 4=Advanced, 5=Expert) based on syntax complexity, vocabulary density, idioms/allusions, and domain knowledge, plus "difficulty_reason" written STRICTLY in Simplified Chinese ONLY (<=22 chars, never English).

Output JSON Schema:
{{
  "articles": [
    {{
      "lang": "string",
      "category": "string",
      "section": "string",
      "title": "string",
      "subtitle": "string",
      "summary_zh": "string",
      "difficulty": 3,
      "difficulty_reason": "string",
      "tags": [ "string" ],
      "paragraphs": [ {{ "sentences": [ {{ "en": "string", "zh": "string" }} ] }} ],
      "vocabulary": [ {{ "word": "string", "phonetic": "string", "meaning_zh": "string", "economist_usage": "string" }} ]
    }}
  ]
}}
"""
        return prompt_text, conv_title, temp_dir, question_text, None

    if task_type == "eval_pronunciation":
        target_sentence = str(job_req.get("targetSentence") or "").strip()
        art_lang = str(job_req.get("lang") or "en-GB").strip() or "en-GB"
        b64_audio = str(job_req.get("audioWavBase64") or "").strip()
        if not target_sentence or not b64_audio:
            return None, None, None, None, ("Missing targetSentence or audioWavBase64", 400)
        temp_dir = TMP_JOBS_DIR / job_uid
        temp_dir.mkdir(parents=True, exist_ok=True)
        wav_path = temp_dir / "shadowing.wav"
        wav_path.write_bytes(base64.b64decode(b64_audio))
        conv_title = "AI Reader Shadowing Eval"
        prompt_text = f"""{guardrail} Call ONLY {read_tool_name} on this exact audio file path: {wav_path}

You are a native-level multilingual pronunciation and prosody coach (target language: {art_lang}).
Listen carefully to the learner's recorded shadowing audio at {wav_path} and compare it against the target sentence below:

Target sentence ({art_lang}):
"{target_sentence}"

Evaluate:
1. "overall_score": integer 1 to 5 stars
2. "accuracy_pct": integer 0 to 100
3. "transcript_heard": what the learner actually said in the recording
4. "prosody_feedback_zh": concise Chinese coaching on rhythm, word stress, linking/liaison, pitch accent, or intonation
5. "word_tips": array of up to 4 specific words/phrases needing improvement (empty array if pronunciation was spot-on)
6. "encouragement_zh": warm 1-sentence Chinese encouragement

Output JSON Schema:
{{
  "overall_score": 4,
  "accuracy_pct": 88,
  "transcript_heard": "string",
  "prosody_feedback_zh": "string",
  "word_tips": [ {{ "word": "string", "issue_zh": "string", "tip_zh": "string" }} ],
  "encouragement_zh": "string"
}}
"""
        return prompt_text, conv_title, temp_dir, question_text, None

    if task_type == "generate_quiz":
        article = job_req.get("article") or {}
        art_title = str(article.get("title") or "")
        art_lang = str(article.get("lang") or "en-GB")
        full_lines = []
        for p in article.get("paragraphs") or []:
            full_lines.append(" ".join(str(st.get("en") or "") for st in (p.get("sentences") or [])))
        conv_title = f"AI Reader Quiz · {art_title}"
        prompt_text = f"""{guardrail} Do NOT call any tools at all.

You are an active-recall reading comprehension designer. Create 3 insightful multiple-choice questions (4 options each, 0-based "answer_index") for the article below (language: {art_lang}):
- Question 1: Core thesis / main argument
- Question 2: Implicit logic, author's tone, or cause-and-effect detail
- Question 3: Contextual meaning of a key phrase or syntactic nuance from the text

Write questions, options, and explanations clearly in Chinese (quoting target-language phrases where helpful).

Article Title: {art_title}
Article Text:
{chr(10).join(full_lines).strip()}

Output JSON Schema:
{{
  "questions": [
    {{
      "question_zh": "string",
      "options": [ "string", "string", "string", "string" ],
      "answer_index": 0,
      "explanation_zh": "string"
    }}
  ]
}}
"""
        return prompt_text, conv_title, temp_dir, question_text, None

    if task_type == "grade_writing":
        art_title = str(job_req.get("articleTitle") or "")
        art_lang = str(job_req.get("lang") or "en-GB")
        target_words = [str(w) for w in (job_req.get("targetWords") or [])]
        user_sentences = str(job_req.get("userSentences") or "")
        conv_title = "AI Reader Grade Writing"
        prompt_text = f"""{guardrail} Do NOT call any tools at all.

You are a native-level writing tutor for language {art_lang}. The learner just studied the article "{art_title}" and wrote the following practice sentence(s) attempting to use target expressions [{", ".join(target_words)}]:

Learner's writing:
"{user_sentences}"

Evaluate grammar, collocation accuracy, register, and target-word usage:
1. "score": integer 1 to 5 stars
2. "corrected_text": grammatically corrected version in {art_lang} (preserving the learner's intended meaning)
3. "native_polish": an elevated, idiomatic editorial-grade rewrite in {art_lang}
4. "feedback_markdown": concise Chinese Markdown explanation of strengths, corrections, and why the polished version sounds more idiomatic

Output JSON Schema:
{{
  "score": 4,
  "corrected_text": "string",
  "native_polish": "string",
  "feedback_markdown": "string"
}}
"""
        return prompt_text, conv_title, temp_dir, question_text, None

    if task_type == "lookup_word":
        target_word = str(job_req.get("word") or "").strip()
        context_sent = str(job_req.get("sentence") or "").strip()
        art_lang = str(job_req.get("lang") or "en-GB").strip() or "en-GB"
        if not target_word:
            return None, None, None, None, ("Missing word for lookup_word", 400)
        conv_title = f"AI Reader Word Card · {target_word}"
        prompt_text = f"""{guardrail} Do NOT call any tools at all.

You are an instant multilingual contextual dictionary (source language: {art_lang}).
Explain the target word or phrase strictly according to its exact role in the context sentence below:

Target word/phrase: "{target_word}"
Context sentence ({art_lang}): "{context_sent}"

Return concise, high-signal fields:
1. "word": exact target word/phrase
2. "lemma": dictionary base/lemma form (e.g. singular noun or infinitive verb, such as "vulnerability" for "vulnerabilities", "run" for "running")
3. "phonetic": IPA, kana/furigana, romanization, or pinyin as appropriate for {art_lang}
4. "pos": brief part of speech (e.g. "n.", "v.", "adj.", "adv.", "phrase")
5. "meaning_zh": crisp Chinese meaning in THIS exact context (<= 36 chars)
6. "nuance_zh": 1-sentence Chinese note on collocation, register, or literal vs figurative nuance (<= 65 chars)

Output JSON Schema:
{{
  "word": "string",
  "lemma": "string",
  "phonetic": "string",
  "pos": "string",
  "meaning_zh": "string",
  "nuance_zh": "string"
}}
"""
        return prompt_text, conv_title, temp_dir, question_text, None

    return None, None, None, None, ("Unsupported taskType", 400)


class ReaderRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        return

    def _read_body(self) -> bytes:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            return b""
        return self.rfile.read(length)

    def _send_bytes(
        self,
        data: bytes,
        content_type: str,
        status: int = 200,
        cache_control: str = "no-cache",
        etag: str = "",
        extra_headers: dict = None,
    ):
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

    def _send_json(self, obj_or_str, status: int = 200):
        txt = obj_or_str if isinstance(obj_or_str, str) else json.dumps(obj_or_str, ensure_ascii=False)
        self._send_bytes(txt.encode("utf-8"), "application/json; charset=utf-8", status)

    def _client_id_from_req(self, query_params: dict, body: bytes) -> str:
        cid = (query_params.get("clientId") or [""])[0].strip()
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

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def _dispatch(self, method: str):
        global SAW_ANY_CLIENT, EMPTY_SINCE_MONO
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        try:
            if path == "/api/open-browser" and method == "POST":
                open_preferred_browser(f"http://localhost:{SERVER_PORT}/")
                self._send_json({"ok": True})
                return

            if path == "/api/client/ping" and method == "POST":
                body = self._read_body()
                cid = self._client_id_from_req(query, body)
                with STATE_LOCK:
                    ACTIVE_CLIENTS[cid] = time.monotonic()
                    SAW_ANY_CLIENT = True
                    EMPTY_SINCE_MONO = None
                    cnt = len(ACTIVE_CLIENTS)
                self._send_json({"ok": True, "activeClients": cnt})
                return

            if path == "/api/client/leave" and method == "POST":
                body = self._read_body()
                cid = self._client_id_from_req(query, body)
                with STATE_LOCK:
                    ACTIVE_CLIENTS.pop(cid, None)
                    if not ACTIVE_CLIENTS and SAW_ANY_CLIENT:
                        EMPTY_SINCE_MONO = time.monotonic()
                    cnt = len(ACTIVE_CLIENTS)
                self._send_json({"ok": True, "activeClients": cnt})
                return

            if path == "/api/shutdown" and method == "POST":
                host = (self.client_address[0] or "") if self.client_address else ""
                if host not in ("127.0.0.1", "::1", "localhost"):
                    self._send_json({"ok": False, "error": "Forbidden"}, 403)
                    return
                self._send_json({"ok": True, "stopping": True})
                if HTTP_SERVER is not None:
                    threading.Thread(target=HTTP_SERVER.shutdown, daemon=True).start()
                return

            if path == "/api/health" and method == "GET":
                ag = get_antigravity_backend_status(non_blocking=True)
                with STATE_LOCK:
                    cnt = len(ACTIVE_CLIENTS)
                self._send_json(
                    {
                        "ok": True,
                        "port": SERVER_PORT,
                        "pid": os.getpid(),
                        "platform": sys.platform,
                        "dataDir": str(DATA_DIR),
                        "antigravityAvailable": ag["available"],
                        "antigravityMode": ag["mode"],
                        "autoShutdown": AUTO_SHUTDOWN,
                        "activeClients": cnt,
                    }
                )
                return

            if path == "/api/articles" and method == "GET":
                if (query.get("summary") or [""])[0] == "1":
                    self._send_json(get_shelf_index_json())
                    return
                files = sorted(
                    ARTICLES_DIR.glob("*.json"),
                    key=lambda f: f.stat().st_mtime,
                    reverse=True,
                )
                items = []
                for f in files:
                    txt = f.read_text(encoding="utf-8", errors="replace").strip()
                    if txt.startswith("{"):
                        items.append(txt)
                self._send_json("[" + ",".join(items) + "]")
                return

            if path == "/api/articles/search" and method == "GET":
                q_param = (query.get("q") or [""])[0]
                lim_raw = (query.get("limit") or ["300"])[0]
                lim_val = int(lim_raw) if str(lim_raw).isdigit() else 300
                self._send_json(search_articles_full_text(q_param, lim_val))
                return

            if path == "/api/backup/stats" and method == "GET":
                self._send_json(get_library_backup_stats())
                return

            if path == "/api/backup/export" and method in ("GET", "POST"):
                inc_pdfs = (query.get("includePdfs") or ["0"])[0] == "1"
                client_settings = None
                if method == "POST":
                    b_raw = self._read_body()
                    if b_raw:
                        try:
                            b_obj = json.loads(b_raw.decode("utf-8", errors="replace"))
                            if isinstance(b_obj, dict):
                                if "includePdfs" in b_obj:
                                    inc_pdfs = bool(b_obj["includePdfs"])
                                if "clientSettings" in b_obj:
                                    client_settings = b_obj["clientSettings"]
                        except Exception:
                            pass
                zip_bytes = export_library_backup_zip_bytes(inc_pdfs, client_settings)
                stamp = time.strftime("%Y%m%d")
                self._send_bytes(
                    zip_bytes,
                    "application/zip",
                    200,
                    extra_headers={"Content-Disposition": f'attachment; filename="AI_Reader_Backup_{stamp}.zip"'},
                )
                return

            if path == "/api/backup/import" and method == "POST":
                imp_mode = (query.get("mode") or ["merge"])[0]
                zip_payload = self._read_body()
                try:
                    self._send_json(import_library_backup_zip_bytes(zip_payload, imp_mode))
                except Exception as exc:
                    self._send_json({"ok": False, "error": str(exc)}, 400)
                return

            if path == "/api/articles/batch" and method == "POST":
                body_txt = self._read_body().decode("utf-8", errors="replace").strip()
                if not body_txt.startswith("{"):
                    self._send_json({"ok": False, "error": "Invalid JSON payload"}, 400)
                    return
                batch_req = json.loads(body_txt)
                action = str(batch_req.get("action") or "").lower()
                raw_ids = batch_req.get("ids") or []
                if not isinstance(raw_ids, list) or not raw_ids:
                    self._send_json({"ok": False, "error": "Missing ids array"}, 400)
                    return

                if action == "delete":
                    deleted = 0
                    for rid in raw_ids:
                        sid = safe_id(str(rid or ""))
                        if not sid:
                            continue
                        fp = ARTICLES_DIR / f"{sid}.json"
                        if fp.is_file():
                            fp.unlink(missing_ok=True)
                            deleted += 1
                        for wav in AUDIO_DIR.glob(f"{sid}_*.wav"):
                            wav.unlink(missing_ok=True)
                    invalidate_article_caches()
                    self._send_json({"ok": True, "deleted": deleted})
                    return

                if action == "patch":
                    patch_obj = batch_req.get("patch")
                    if not isinstance(patch_obj, dict):
                        self._send_json({"ok": False, "error": "Missing patch object"}, 400)
                        return
                    direct_fields = (
                        "starred",
                        "archived",
                        "studyStatus",
                        "category",
                        "issueTitle",
                        "title",
                        "subtitle",
                        "lang",
                        "difficulty",
                        "difficulty_reason",
                        "tags",
                    )
                    updated = 0
                    for rid in raw_ids:
                        sid = safe_id(str(rid or ""))
                        if not sid:
                            continue
                        fp = ARTICLES_DIR / f"{sid}.json"
                        if not fp.is_file():
                            continue
                        try:
                            art_obj = json.loads(fp.read_text(encoding="utf-8"))
                            if not isinstance(art_obj, dict):
                                continue
                            for k in direct_fields:
                                if k in patch_obj:
                                    art_obj[k] = patch_obj[k]
                            if patch_obj.get("studyStatus") == "done":
                                art_obj["progressPct"] = 100
                            if "addTags" in patch_obj or "removeTags" in patch_obj:
                                cur_tags = [str(t) for t in (art_obj.get("tags") or []) if t]
                                for add_t in patch_obj.get("addTags") or []:
                                    clean_t = str(add_t or "").strip()
                                    if clean_t and not any(ct.lower() == clean_t.lower() for ct in cur_tags):
                                        cur_tags.append(clean_t)
                                rem_set = {str(rt or "").strip().lower() for rt in (patch_obj.get("removeTags") or []) if str(rt or "").strip()}
                                if rem_set:
                                    cur_tags = [ct for ct in cur_tags if ct.lower() not in rem_set]
                                art_obj["tags"] = cur_tags
                            fp.write_text(json.dumps(art_obj, ensure_ascii=False), encoding="utf-8")
                            updated += 1
                        except Exception:
                            pass
                    invalidate_article_caches()
                    self._send_json({"ok": True, "updated": updated})
                    return

                self._send_json({"ok": False, "error": "Unsupported batch action"}, 400)
                return

            m = re.match(r"^/api/articles/([^/]+)$", path)
            if m:
                art_id = safe_id(urllib.parse.unquote(m.group(1)))
                fp = ARTICLES_DIR / f"{art_id}.json"
                if method == "GET":
                    if fp.is_file():
                        self._send_json(fp.read_text(encoding="utf-8"))
                    else:
                        self._send_json({"error": "Article not found"}, 404)
                    return
                if method in ("POST", "PUT"):
                    body_txt = self._read_body().decode("utf-8", errors="replace").strip()
                    if not body_txt.startswith("{"):
                        self._send_json({"error": "Invalid JSON object"}, 400)
                        return
                    fp.write_text(body_txt, encoding="utf-8")
                    invalidate_article_caches()
                    self._send_json({"ok": True})
                    return
                if method == "DELETE":
                    if fp.is_file():
                        fp.unlink(missing_ok=True)
                    for wav in AUDIO_DIR.glob(f"{art_id}_*.wav"):
                        wav.unlink(missing_ok=True)
                    invalidate_article_caches()
                    self._send_json({"ok": True})
                    return

            m = re.match(r"^/api/audio/([^/]+)$", path)
            if m:
                key = safe_id(urllib.parse.unquote(m.group(1)))
                if not key.endswith(".wav"):
                    key += ".wav"
                ap = AUDIO_DIR / key
                if method == "GET":
                    if ap.is_file():
                        self._send_bytes(ap.read_bytes(), "audio/wav", 200)
                    else:
                        self._send_json({"cached": False}, 404)
                    return
                if method in ("POST", "PUT"):
                    wav_bytes = self._read_body()
                    if len(wav_bytes) < 44:
                        self._send_json({"error": "Audio payload too short"}, 400)
                        return
                    ap.write_bytes(wav_bytes)
                    self._send_json({"ok": True})
                    return

            if path == "/api/pdfs" and method == "GET":
                pdfs = sorted(
                    PDFS_DIR.glob("*.pdf"),
                    key=lambda f: f.stat().st_mtime,
                    reverse=True,
                )
                out = [
                    {
                        "name": pf.name,
                        "sizeMB": str(round(pf.stat().st_size / (1024 * 1024), 2)),
                    }
                    for pf in pdfs
                    if pf.is_file()
                ]
                self._send_json(out)
                return

            m = re.match(r"^/api/pdfs/(.+)$", path)
            if m:
                raw_name = urllib.parse.unquote(m.group(1))
                if method == "GET":
                    cand = (PDFS_DIR / raw_name).resolve()
                    if not is_within(PDFS_DIR, cand):
                        self._send_json({"error": "Forbidden"}, 403)
                        return
                    if cand.is_file():
                        self._send_bytes(cand.read_bytes(), "application/pdf", 200)
                    else:
                        self._send_json({"error": "PDF not found"}, 404)
                    return
                if method in ("POST", "PUT"):
                    clean = os.path.basename(raw_name)
                    clean = re.sub(r'[\\/:*?"<>|]', "_", clean).strip()
                    if not clean:
                        clean = time.strftime("imported_%Y%m%d_%H%M%S.pdf")
                    if not clean.lower().endswith(".pdf"):
                        clean += ".pdf"
                    dest = (PDFS_DIR / clean).resolve()
                    if not is_within(PDFS_DIR, dest):
                        self._send_json({"ok": False, "error": "Forbidden filename"}, 403)
                        return
                    pdf_bytes = self._read_body()
                    if len(pdf_bytes) < 32:
                        self._send_json({"ok": False, "error": "Empty or invalid PDF payload"}, 400)
                        return
                    if not pdf_bytes.startswith(b"%PDF-"):
                        self._send_json(
                            {"ok": False, "error": "Uploaded file is not a valid PDF document"},
                            400,
                        )
                        return
                    dest.write_bytes(pdf_bytes)
                    size_mb = str(round(len(pdf_bytes) / (1024 * 1024), 2))
                    self._send_json({"ok": True, "name": clean, "sizeMB": size_mb})
                    return

            if path == "/api/antigravity/status" and method == "GET":
                force_ref = (query.get("refresh") or [""])[0] == "1"
                ag = get_antigravity_backend_status(force_refresh=force_ref, non_blocking=(not force_ref))
                self._send_json(
                    {
                        "available": ag["available"],
                        "mode": ag["mode"],
                        "signedIn": ag["signedIn"],
                    }
                )
                return

            if path == "/api/antigravity/warm" and method == "POST":
                ag = get_antigravity_backend_status(non_blocking=True)
                if ag["available"] and ag["mode"] == "agy_cli" and ag["agyPath"]:
                    body_raw = self._read_body().decode("utf-8", errors="replace") or "{}"
                    try:
                        w_req = json.loads(body_raw)
                    except Exception:
                        w_req = {}
                    w_model = str(w_req.get("model") or "flash")
                    w_task = str(w_req.get("taskType") or "parse_pdf_text")
                    w_fast = bool(w_req.get("fastParse", True))
                    w_count = int(w_req.get("count") or 2)
                    cli_m = resolve_agy_cli_model_for_task(w_model, w_task, w_fast)
                    threading.Thread(
                        target=ensure_standby_agy_workers,
                        args=(ag["agyPath"], cli_m, w_count),
                        daemon=True,
                    ).start()
                self._send_json({"ok": True})
                return

            if path == "/api/antigravity/start" and method == "POST":
                ag = get_antigravity_backend_status()
                if not ag["available"]:
                    err_msg = (
                        "Antigravity CLI is installed but not signed in. Please run 'agy login' or the setup script to sign in."
                        if ag["mode"] == "agy_cli_unauthenticated"
                        else "Antigravity service is unavailable. Please install Antigravity CLI (agy) or start from inside Antigravity."
                    )
                    self._send_json({"ok": False, "error": err_msg}, 503)
                    return

                read_tool = "view_file" if ag["mode"] == "agy_cli" else "read_file"
                job_req = json.loads(self._read_body().decode("utf-8", errors="replace") or "{}")
                task_type = str(job_req.get("taskType") or "ask")
                ag_model = str(job_req.get("model") or "flash").strip()
                if not ag_model or len(ag_model) > 80 or not re.match(r"^[a-zA-Z0-9_\-\.\(\) ]+$", ag_model):
                    ag_model = "flash"

                job_uid = uuid.uuid4().hex[:12]
                prompt_text, conv_title, temp_dir, question_text, err_pair = build_antigravity_prompt(
                    task_type, job_req, read_tool, job_uid
                )
                if err_pair:
                    self._send_json({"ok": False, "error": err_pair[0]}, err_pair[1])
                    return

                fast_mode = bool(job_req.get("fastParse", True))
                cli_model = resolve_agy_cli_model_for_task(ag_model, task_type, fast_mode)

                if ag["mode"] == "conversation_service":
                    create_payload = {
                        "title": conv_title,
                        "model": cli_model,
                        "tags": ["ai-reading-companion"],
                        "prompt": [{"text": prompt_text}],
                    }
                    proj_id = os.environ.get("ANTIGRAVITY_PROJECT_ID")
                    if proj_id:
                        create_payload["projectId"] = proj_id
                    create_res = invoke_antigravity_service("CreateConversation", create_payload)
                    conv_obj = create_res.get("conversation", create_res)
                    conv_id = str(conv_obj.get("id") or "")
                    if not conv_id:
                        if temp_dir and temp_dir.exists():
                            shutil.rmtree(temp_dir, ignore_errors=True)
                        self._send_json({"ok": False, "error": "CreateConversation did not return an id"}, 500)
                        return
                    with STATE_LOCK:
                        ANTIGRAVITY_JOBS[conv_id] = {
                            "backend": "conversation_service",
                            "taskType": task_type,
                            "tempDir": temp_dir,
                            "startedAt": time.monotonic(),
                            "sawRunning": False,
                            "questionText": question_text,
                        }
                    self._send_json({"ok": True, "jobId": conv_id})
                    return

                # Standalone Antigravity CLI (agy) warm persistent stream-json worker pool
                if task_type in ("lookup_word", "rate_difficulty", "scan_toc"):
                    max_turns = 8
                elif task_type in ("parse_pdf_text", "parse_text", "parse_pdf"):
                    max_turns = 3
                else:
                    max_turns = 1
                prefer_fresh = max_turns == 1
                worker = acquire_agy_worker(ag["agyPath"], cli_model, prefer_fresh=prefer_fresh)
                final_prompt = (
                    f"NEW INDEPENDENT TASK - completely ignore all previous turns and articles in this session.\n\n{prompt_text}"
                    if worker.turns_used > 0
                    else prompt_text
                )
                job_state = {
                    "backend": "agy_cli_pool",
                    "worker": worker,
                    "cliModel": cli_model,
                    "agyPath": ag["agyPath"],
                    "maxTurns": max_turns,
                    "partialParts": [],
                    "turnDone": False,
                    "eof": False,
                    "resultStatus": "",
                    "reply": "",
                    "cliError": "",
                    "taskType": task_type,
                    "tempDir": temp_dir,
                    "startedAt": time.monotonic(),
                    "questionText": question_text,
                }
                try:
                    worker.send_prompt(final_prompt, job_state)
                except Exception:
                    worker.dispose()
                    worker = acquire_agy_worker(ag["agyPath"], cli_model, prefer_fresh=True)
                    job_state["worker"] = worker
                    worker.send_prompt(prompt_text, job_state)

                with STATE_LOCK:
                    ANTIGRAVITY_JOBS[job_uid] = job_state
                self._send_json({"ok": True, "jobId": job_uid})
                return

            m_cancel = re.match(r"^/api/antigravity/cancel/([^/]+)$", path)
            if m_cancel and method == "POST":
                cancel_id = urllib.parse.unquote(m_cancel.group(1))
                with STATE_LOCK:
                    c_job = ANTIGRAVITY_JOBS.pop(cancel_id, None)
                    if c_job is not None:
                        if len(CANCELLED_ANTIGRAVITY_JOBS) > 200:
                            CANCELLED_ANTIGRAVITY_JOBS.clear()
                        CANCELLED_ANTIGRAVITY_JOBS[cancel_id] = time.monotonic()
                if c_job is None:
                    self._send_json({"ok": True, "cancelled": False, "reason": "not_found_or_completed"})
                    return
                if c_job.get("backend") == "agy_cli_pool":
                    w = c_job.get("worker")
                    rec_m = c_job.get("cliModel")
                    rec_a = c_job.get("agyPath")
                    if w:
                        w.dispose()
                    if rec_a and rec_m:
                        threading.Thread(
                            target=ensure_standby_agy_workers,
                            args=(rec_a, rec_m, 1),
                            daemon=True,
                        ).start()
                elif os.environ.get("ANTIGRAVITY_LS_ADDRESS"):
                    try:
                        invoke_antigravity_service(
                            "UpdateConversation",
                            {"conversationId": cancel_id, "annotations": {"archived": True}},
                        )
                    except Exception:
                        pass
                if c_job.get("tempDir") and Path(c_job["tempDir"]).exists():
                    shutil.rmtree(c_job["tempDir"], ignore_errors=True)
                self._send_json({"ok": True, "cancelled": True, "jobId": cancel_id})
                return

            m = re.match(r"^/api/antigravity/poll/([^/]+)$", path)
            if m and method == "GET":
                job_id = urllib.parse.unquote(m.group(1))
                with STATE_LOCK:
                    was_cancelled = job_id in CANCELLED_ANTIGRAVITY_JOBS
                    raw_job = ANTIGRAVITY_JOBS.get(job_id)
                if was_cancelled:
                    self._send_json({"done": True, "ok": False, "cancelled": True, "error": "Job cancelled by user"})
                    return
                if raw_job is None and not os.environ.get("ANTIGRAVITY_LS_ADDRESS"):
                    self._send_json({"done": True, "ok": False, "error": "Unknown or expired jobId"}, 404)
                    return
                job = raw_job or {
                    "backend": "conversation_service",
                    "taskType": "ask",
                    "tempDir": None,
                    "startedAt": time.monotonic(),
                    "sawRunning": False,
                    "questionText": "",
                }

                reply = ""
                cli_error = ""

                if job["backend"] == "agy_cli_pool":
                    worker = job["worker"]
                    elapsed = time.monotonic() - job["startedAt"]
                    with worker.lock:
                        turn_done = job["turnDone"]
                        eof = job["eof"]
                        partial_txt = "".join(job["partialParts"])
                        result_status = job["resultStatus"]
                        reply = job["reply"]
                        cli_error = job["cliError"]
                        stderr_tail = worker.stderr_tail

                    if not turn_done and not eof and worker.is_alive():
                        if elapsed > 190:
                            worker.dispose()
                            if job["tempDir"] and Path(job["tempDir"]).exists():
                                shutil.rmtree(job["tempDir"], ignore_errors=True)
                            with STATE_LOCK:
                                ANTIGRAVITY_JOBS.pop(job_id, None)
                            self._send_json({"done": True, "ok": False, "error": "Antigravity CLI timed out"})
                            return
                        self._send_json(
                            {
                                "done": False,
                                "state": "RUN_STATE_RUNNING",
                                "partialText": partial_txt,
                            }
                        )
                        return

                    if not cli_error and stderr_tail.strip():
                        cli_error = stderr_tail.strip()[:400]

                    with worker.lock:
                        worker.active_job = None
                    worker.turns_used += 1
                    worker.last_used_mono = time.monotonic()
                    if turn_done and result_status == "SUCCESS" and worker.is_alive() and worker.turns_used < job["maxTurns"]:
                        with STATE_LOCK:
                            worker.busy = False
                    else:
                        rec_model = job["cliModel"]
                        rec_agy = job["agyPath"]
                        worker.dispose()
                        if job["maxTurns"] == 1 or rec_model.endswith("-low"):
                            threading.Thread(
                                target=ensure_standby_agy_workers,
                                args=(rec_agy, rec_model, 1),
                                daemon=True,
                            ).start()

                    if job["tempDir"] and Path(job["tempDir"]).exists():
                        shutil.rmtree(job["tempDir"], ignore_errors=True)
                    with STATE_LOCK:
                        ANTIGRAVITY_JOBS.pop(job_id, None)

                    if result_status != "SUCCESS" and not reply.strip():
                        msg = (
                            f"Antigravity CLI failed: {cli_error}"
                            if cli_error
                            else f"Antigravity CLI returned status '{result_status}' with empty response"
                        )
                        self._send_json({"done": True, "ok": False, "error": msg})
                        return
                else:
                    conv_res = invoke_antigravity_service("GetConversation", {"conversationId": job_id})
                    conv_obj = conv_res.get("conversation", conv_res)
                    state_obj = conv_obj.get("state") or {}
                    run_state = str(state_obj.get("runState") or "RUN_STATE_IDLE")
                    if run_state == "RUN_STATE_RUNNING":
                        job["sawRunning"] = True
                    reply = get_antigravity_reply_text(job_id)
                    elapsed = time.monotonic() - job["startedAt"]
                    is_done = (run_state == "RUN_STATE_IDLE") and (
                        bool(reply.strip())
                        or (job["sawRunning"] and elapsed > 2)
                        or (elapsed > 25)
                    )
                    if not is_done:
                        self._send_json({"done": False, "state": run_state, "partialText": reply})
                        return
                    try:
                        invoke_antigravity_service(
                            "UpdateConversation",
                            {"conversationId": job_id, "annotations": {"archived": True}},
                        )
                    except Exception:
                        pass
                    if job["tempDir"] and Path(job["tempDir"]).exists():
                        shutil.rmtree(job["tempDir"], ignore_errors=True)
                    with STATE_LOCK:
                        ANTIGRAVITY_JOBS.pop(job_id, None)

                clean_json = extract_json_payload(reply)
                if clean_json:
                    self._send_json('{"done":true,"ok":true,"result":' + clean_json + "}")
                elif job["taskType"] in ("ask", "ask_voice") and reply.strip():
                    plain = re.sub(r"\s+", " ", re.sub(r"[#*`>\-_~]", "", reply)).strip()[:180]
                    wrapped = {
                        "user_question_transcript": job["questionText"] or "（提问）",
                        "answer_markdown": reply,
                        "spoken_reply": plain,
                        "key_takeaway": None,
                    }
                    self._send_json({"done": True, "ok": True, "result": wrapped})
                else:
                    self._send_json({"done": True, "ok": False, "error": "Antigravity returned no valid parsed result"})
                return

            if path == "/api/fetch-url" and method == "POST":
                req_obj = json.loads(self._read_body().decode("utf-8", errors="replace") or "{}")
                target_url = str(req_obj.get("url") or "").strip()
                parsed_u = urllib.parse.urlsplit(target_url)
                if parsed_u.scheme not in ("http", "https") or not parsed_u.hostname:
                    self._send_json({"ok": False, "error": "Invalid http/https URL"}, 400)
                    return
                if is_blocked_fetch_host(parsed_u.hostname):
                    self._send_json({"ok": False, "error": "Local or private network URLs are not allowed"}, 400)
                    return
                req = urllib.request.Request(
                    target_url,
                    method="GET",
                    headers={
                        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
                        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
                        "Accept-Encoding": "gzip, deflate",
                    },
                )
                try:
                    with urllib.request.urlopen(req, timeout=25) as resp:
                        raw_bytes = resp.read()
                        enc_hdr = (resp.headers.get("Content-Encoding") or "").lower()
                        if "gzip" in enc_hdr:
                            raw_bytes = zlib.decompress(raw_bytes, 16 + zlib.MAX_WBITS)
                        elif "deflate" in enc_hdr:
                            raw_bytes = zlib.decompress(raw_bytes)
                        charset = resp.headers.get_content_charset() or "utf-8"
                        raw_html = raw_bytes.decode(charset, errors="replace")
                    extracted = extract_readable_html(raw_html)
                    if len(extracted["text"]) < 60:
                        self._send_json(
                            {"ok": False, "error": "Could not extract sufficient article text from this web page"},
                            422,
                        )
                        return
                    self._send_json(
                        {
                            "ok": True,
                            "url": target_url,
                            "domain": parsed_u.hostname,
                            "title": extracted["title"],
                            "text": extracted["text"],
                        }
                    )
                except Exception as exc:
                    self._send_json({"ok": False, "error": f"Failed to fetch URL: {exc}"}, 502)
                return

            if path == "/api/parse-epub" and method == "POST":
                epub_bytes = self._read_body()
                if len(epub_bytes) < 64:
                    self._send_json({"ok": False, "error": "Empty or invalid EPUB payload"}, 400)
                    return
                try:
                    parsed_epub = parse_epub_archive_bytes(epub_bytes)
                    self._send_json(parsed_epub)
                except Exception as exc:
                    self._send_json({"ok": False, "error": f"Failed to parse EPUB: {exc}"}, 400)
                return

            if path == "/api/gemini-proxy" and method == "POST":
                proxy_obj = json.loads(self._read_body().decode("utf-8", errors="replace") or "{}")
                target_url = str(proxy_obj.get("url") or "")
                up_method = str(proxy_obj.get("method") or "POST").upper()
                up_body = str(proxy_obj.get("body") or "")

                parsed_target = urllib.parse.urlsplit(target_url)
                if parsed_target.scheme != "https":
                    self._send_json({"error": {"message": "Proxy only allows HTTPS Gemini endpoints"}}, 400)
                    return

                data_bytes = up_body.encode("utf-8") if up_method in ("POST", "PUT") else None
                headers = {"Content-Type": "application/json; charset=utf-8"} if data_bytes is not None else {}
                req = urllib.request.Request(target_url, data=data_bytes, method=up_method, headers=headers)
                try:
                    with urllib.request.urlopen(req, timeout=120) as up_res:
                        self._send_bytes(up_res.read(), "application/json; charset=utf-8", up_res.status)
                except urllib.error.HTTPError as exc:
                    self._send_bytes(exc.read(), "application/json; charset=utf-8", exc.code)
                except Exception as exc:
                    self._send_json(
                        {"error": {"message": f"Network error reaching Gemini API: {exc}"}}, 502
                    )
                return

            if path == "/api/local-tts" and method == "POST":
                tts_obj = json.loads(self._read_body().decode("utf-8", errors="replace") or "{}")
                speak_text = str(tts_obj.get("text") or "")
                prefer_zh = bool(tts_obj.get("preferChinese"))
                target_lang = str(tts_obj.get("lang") or "").strip() or ("zh-CN" if prefer_zh else "en-GB")
                wav_bytes = synthesize_local_tts_wav(speak_text, target_lang)
                self._send_bytes(wav_bytes, "audio/wav", 200)
                return

            if path == "/api/vocab":
                if method == "GET":
                    txt = VOCAB_FILE.read_text(encoding="utf-8") if VOCAB_FILE.is_file() else "[]"
                    self._send_json(txt)
                    return
                if method in ("POST", "PUT"):
                    body_txt = self._read_body().decode("utf-8", errors="replace").strip()
                    if not body_txt.startswith("["):
                        self._send_json({"error": "Expected JSON array"}, 400)
                        return
                    VOCAB_FILE.write_text(body_txt, encoding="utf-8")
                    self._send_json({"ok": True})
                    return

            # Static file serving from public/
            rel = "index.html" if path in ("", "/") else path.lstrip("/")
            candidate = (PUBLIC_DIR / rel).resolve()
            if not is_within(PUBLIC_DIR, candidate):
                self._send_json({"error": "Forbidden"}, 403)
                return
            if candidate.is_file():
                st = candidate.stat()
                etag = f'W/"{st.st_size}-{st.st_mtime_ns}"'
                is_immutable = rel.startswith("vendor/") or rel == "favicon.ico"
                cache_hdr = "public, max-age=604800, immutable" if is_immutable else "no-cache"
                if (self.headers.get("If-None-Match") or "").strip() == etag:
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", cache_hdr)
                    self.end_headers()
                    return
                self._send_bytes(
                    candidate.read_bytes(),
                    mime_type_for(candidate),
                    200,
                    cache_control=cache_hdr,
                    etag=etag,
                )
            else:
                self._send_json({"error": "Not found"}, 404)
        except Exception as exc:
            self._send_json({"error": str(exc)}, 500)


def watchdog_loop():
    """Prune idle workers and shut down cleanly after all Reader browser tabs close."""
    global EMPTY_SINCE_MONO
    tick = 0
    while True:
        time.sleep(1.0)
        tick += 1
        if tick % 15 == 0:
            prune_idle_agy_workers()
        if not AUTO_SHUTDOWN or HTTP_SERVER is None:
            continue
        now = time.monotonic()
        should_exit = False
        with STATE_LOCK:
            # Prune stale clients after 150s (safe for Chromium 60s background-tab throttling)
            stale = [cid for cid, ts in ACTIVE_CLIENTS.items() if (now - ts) > 150.0]
            for cid in stale:
                ACTIVE_CLIENTS.pop(cid, None)

            if ANTIGRAVITY_JOBS:
                EMPTY_SINCE_MONO = None
                continue

            if SAW_ANY_CLIENT:
                if not ACTIVE_CLIENTS:
                    if EMPTY_SINCE_MONO is None:
                        EMPTY_SINCE_MONO = now
                    elif (now - EMPTY_SINCE_MONO) >= IDLE_GRACE_SECONDS:
                        should_exit = True
                else:
                    EMPTY_SINCE_MONO = None
            elif (now - STARTUP_MONO) >= 60.0:
                should_exit = True

        if should_exit:
            print("No active Reader clients remaining. Shutting down automatically...", flush=True)
            HTTP_SERVER.shutdown()
            return


def cleanup_resources():
    with STATE_LOCK:
        workers = list(AGY_WORKER_POOL)
        jobs = list(ANTIGRAVITY_JOBS.values())
        ANTIGRAVITY_JOBS.clear()
    for w in workers:
        w.dispose()
    for job in jobs:
        td = job.get("tempDir")
        if td and Path(td).exists():
            shutil.rmtree(td, ignore_errors=True)
    if PID_FILE.is_file():
        try:
            if PID_FILE.read_text(encoding="utf-8").strip() == str(os.getpid()):
                PID_FILE.unlink(missing_ok=True)
        except Exception:
            pass


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    global AUTO_SHUTDOWN, IDLE_GRACE_SECONDS, SERVER_PORT, HTTP_SERVER
    global PDFS_DIR, DATA_DIR, ARTICLES_DIR, AUDIO_DIR, TMP_JOBS_DIR, VOCAB_FILE, PID_FILE
    global AUTH_CACHE_FILE, SHELF_INDEX_FILE
    parser = argparse.ArgumentParser(description="AI Reading Companion macOS/POSIX Server")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open-browser", action="store_true")
    parser.add_argument("--auto-shutdown", action="store_true")
    parser.add_argument("--idle-grace-seconds", type=int, default=6)
    parser.add_argument("--data-dir", type=str, default="")
    parser.add_argument("--pdfs-dir", type=str, default="")
    args = parser.parse_args()

    if args.pdfs_dir.strip():
        PDFS_DIR = Path(args.pdfs_dir).expanduser().resolve()
        PDFS_DIR.mkdir(parents=True, exist_ok=True)
    if args.data_dir.strip():
        DATA_DIR = Path(args.data_dir).expanduser().resolve()
        ARTICLES_DIR = DATA_DIR / "articles"
        AUDIO_DIR = DATA_DIR / "audio"
        TMP_JOBS_DIR = DATA_DIR / "tmp_jobs"
        VOCAB_FILE = DATA_DIR / "vocab.json"
        PID_FILE = DATA_DIR / "server.pid"
        AUTH_CACHE_FILE = DATA_DIR / "agy_auth_cache.json"
        SHELF_INDEX_FILE = DATA_DIR / "shelf_index.json"
        for _d in (DATA_DIR, ARTICLES_DIR, AUDIO_DIR, TMP_JOBS_DIR):
            _d.mkdir(parents=True, exist_ok=True)
        if not VOCAB_FILE.exists():
            VOCAB_FILE.write_text("[]", encoding="utf-8")

    SERVER_PORT = args.port
    AUTO_SHUTDOWN = args.auto_shutdown
    IDLE_GRACE_SECONDS = args.idle_grace_seconds

    init_system_proxy_env()
    HTTP_SERVER = ReusableThreadingHTTPServer(("127.0.0.1", SERVER_PORT), ReaderRequestHandler)
    PID_FILE.write_text(str(os.getpid()), encoding="utf-8")

    def _sig_handler(_signum, _frame):
        threading.Thread(target=HTTP_SERVER.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _sig_handler)
    signal.signal(signal.SIGINT, _sig_handler)

    threading.Thread(target=watchdog_loop, daemon=True).start()

    url = f"http://localhost:{SERVER_PORT}/"
    print("======================================================", flush=True)
    print("  AI Reading Companion started!", flush=True)
    print(f"  URL:      {url}", flush=True)
    print(f"  PID:      {os.getpid()}", flush=True)
    print(f"  AutoStop: {AUTO_SHUTDOWN}", flush=True)
    print(f"  Data Dir: {DATA_DIR}", flush=True)
    print("  Press Ctrl+C to stop the server.", flush=True)
    print("======================================================", flush=True)

    if args.open_browser:
        open_preferred_browser(url)

    # Pre-warm Antigravity CLI status check & 1 standby fast worker AFTER socket is bound and browser opened
    if not is_conversation_service_available():
        boot_agy = find_agy_bin()
        if boot_agy:
            boot_cache = read_agy_auth_cache(boot_agy)
            if boot_cache and boot_cache["signedIn"]:
                threading.Thread(
                    target=ensure_standby_agy_workers,
                    args=(boot_agy, "gemini-helium-low", 1),
                    daemon=True,
                ).start()
                if boot_cache["ageSec"] >= 300:
                    start_async_agy_auth_check(boot_agy)
            else:
                start_async_agy_auth_check(boot_agy)

    try:
        HTTP_SERVER.serve_forever()
    finally:
        HTTP_SERVER.server_close()
        cleanup_resources()


if __name__ == "__main__":
    main()
