"""Pure stateless helpers for ID sanitization, path sandboxing, SSRF guards, and text extraction."""

from __future__ import annotations

import html
import ipaddress
import json
import os
import re
import socket
import threading
from functools import lru_cache
from pathlib import Path

_MIME_TYPES: dict[str, str] = {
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
}


def safe_id(raw: str) -> str:
    """Sanitize an identifier so it cannot escape a directory or inject special filename characters."""
    return re.sub(r"[^a-zA-Z0-9_\-\.]", "_", str(raw or ""))


@lru_cache(maxsize=16)
def _norm_base_dir(base_str: str) -> str:
    return os.path.normcase(str(Path(base_str).resolve()))


def is_within(base_dir: Path, candidate: Path) -> bool:
    """Return True if candidate resolves inside base_dir (case-normalized on Windows)."""
    try:
        base_resolved = _norm_base_dir(str(base_dir))
        cand_resolved = os.path.normcase(str(candidate.resolve()))
        return os.path.commonpath([base_resolved, cand_resolved]) == base_resolved
    except ValueError:
        return False


def mime_type_for(path: Path) -> str:
    """Return the HTTP Content-Type header value for a static asset path."""
    return _MIME_TYPES.get(path.suffix.lower(), "application/octet-stream")


def compute_weak_etag(stat_result: os.stat_result) -> str:
    """Compute a weak HTTP ETag from file size and nanosecond modification timestamp."""
    return f'W/"{stat_result.st_size}-{stat_result.st_mtime_ns}"'


def extract_json_payload(raw_text: str) -> str | None:
    """Extract a valid JSON object string from raw or markdown-fenced LLM output."""
    if not raw_text or not raw_text.strip():
        return None
    text = raw_text.strip()
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, flags=re.DOTALL)
    if fenced:
        text = fenced.group(1).strip()
    first = text.find("{")
    last = text.rfind("}")
    if first < 0 or last <= first:
        return None
    candidate = text[first : last + 1]
    try:
        parsed = json.loads(candidate)
        if isinstance(parsed, dict):
            return candidate
    except Exception:
        pass
    return None


def atomic_write_text(dest: Path, content: str) -> None:
    """Atomically write UTF-8 text via a sibling temporary file and os.replace."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest.parent / f".{dest.name}.{os.getpid()}.{threading.get_ident()}.tmp"
    try:
        with open(tmp_path, "wb") as handle:
            handle.write(content.encode("utf-8"))
            handle.flush()
        os.replace(tmp_path, dest)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise


def _is_disallowed_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address, allow_benchmark: bool = False) -> bool:
    """Return True if an IP address targets loopback, private, link-local, reserved, or unspecified space."""
    if (
        ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_unspecified
    ):
        return True
    if isinstance(ip_obj, ipaddress.IPv4Address):
        # Optionally allow RFC 2544 benchmarking block (198.18.0.0/15) used by local Fake-IP TUN proxies
        if allow_benchmark and ip_obj in ipaddress.IPv4Network("198.18.0.0/15"):
            return False
    return ip_obj.is_private or ip_obj.is_reserved


def is_blocked_fetch_host(hostname: str, resolve_dns: bool = False) -> bool:
    """Block loopback, private, link-local, reserved, obfuscated IP, and DNS-rebound hosts to prevent SSRF."""
    host = (hostname or "").strip().lower().strip("[]")
    if not host or host in ("localhost", "0.0.0.0", "::1"):
        return True
    if host.endswith(".localhost") or host.endswith(".local"):
        return True

    # Fast literal IP validation using Python stdlib ipaddress
    try:
        ip_obj = ipaddress.ip_address(host.split("%")[0])
        if _is_disallowed_ip(ip_obj):
            return True
    except ValueError:
        pass

    # Catch obfuscated decimal, hex, or octal IPv4 literals such as 2130706433 or 0x7f000001
    if re.fullmatch(r"(?:0x[0-9a-f]+|[0-9]+(?:\.[0-9]+){0,3})", host):
        try:
            packed = socket.inet_aton(host)
            if _is_disallowed_ip(ipaddress.IPv4Address(packed)):
                return True
        except OSError:
            pass

    if re.match(r"^(127\.|10\.|192\.168\.|169\.254\.|0\.)", host):
        return True
    if re.match(r"^172\.(1[6-9]|2[0-9]|3[0-1])\.", host):
        return True
    if host.startswith(("fe80:", "fc00:", "fd00:")):
        return True

    # Optional DNS resolution check when direct outbound DNS is used (no HTTP/HTTPS proxy handling DNS remotely)
    if resolve_dns and not (os.environ.get("HTTP_PROXY") or os.environ.get("HTTPS_PROXY")):
        try:
            infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
            if not infos:
                return True
            for info in infos:
                addr_str = str(info[4][0]).split("%")[0]
                if _is_disallowed_ip(ipaddress.ip_address(addr_str), allow_benchmark=True):
                    return True
        except Exception:
            return True
    return False


def extract_readable_html(raw_html: str) -> dict[str, str]:
    """Extract clean article title and paragraph text from raw HTML without external packages."""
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

    paragraphs: list[str] = []
    for raw_line in decoded.splitlines():
        line = re.sub(r"[\t ]+", " ", raw_line).strip()
        if len(line) >= 2:
            paragraphs.append(line)
    return {"title": title, "text": "\n\n".join(paragraphs).strip()}
