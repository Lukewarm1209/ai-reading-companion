"""Pure-stdlib Microsoft Edge Online (Natural) Neural TTS client with caching and proxy support."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import socket
import ssl
import struct
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zlib
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape as xml_escape

from backend.config import AppConfig
from backend.edge_tts_drm import (
    DEFAULT_EDGE_VOICE,
    FALLBACK_NATURAL_VOICES,
    LANG_DEFAULT_VOICES,
    SEC_MS_GEC_VERSION,
    VOICE_HEADERS,
    VOICE_LIST_URL,
    VOICE_SHORT_RE,
    WSS_HEADERS,
    WSS_HOST,
    WSS_PATH,
    EdgeDrm,
    clean_tts_text,
    js_utc_timestamp,
    short_to_ssml_voice,
    split_escaped_utf8_chunks,
)
from backend.utils import atomic_write_text, safe_id

_short_to_ssml_voice = short_to_ssml_voice


def _send_ws_frame(sock: ssl.SSLSocket, opcode: int, payload: bytes) -> None:
    """Send a masked RFC 6455 client WebSocket frame."""
    mask = os.urandom(4)
    n = len(payload)
    hdr = bytearray([0x80 | (opcode & 0x0F)])
    if n < 126:
        hdr.append(0x80 | n)
    elif n < 65536:
        hdr.append(0x80 | 126)
        hdr.extend(struct.pack("!H", n))
    else:
        hdr.append(0x80 | 127)
        hdr.extend(struct.pack("!Q", n))
    hdr.extend(mask)
    masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
    sock.sendall(bytes(hdr) + masked)


def _open_tls_socket(host: str, port: int, timeout: float = 10.0) -> ssl.SSLSocket:
    """Open a TLS socket to host:port, tunneling via HTTP CONNECT when HTTPS_PROXY/HTTP_PROXY is set."""
    proxy_url = (
        os.environ.get("HTTPS_PROXY")
        or os.environ.get("https_proxy")
        or os.environ.get("HTTP_PROXY")
        or os.environ.get("http_proxy")
        or ""
    ).strip()
    if proxy_url:
        parsed = urllib.parse.urlsplit(proxy_url if "://" in proxy_url else f"http://{proxy_url}")
        p_host = parsed.hostname
        p_port = parsed.port or 8080
        if p_host:
            raw = socket.create_connection((p_host, p_port), timeout=timeout)
            connect_lines = [f"CONNECT {host}:{port} HTTP/1.1", f"Host: {host}:{port}"]
            if parsed.username:
                creds = f"{urllib.parse.unquote(parsed.username)}:{urllib.parse.unquote(parsed.password or '')}"
                token = base64.b64encode(creds.encode("utf-8")).decode("ascii")
                connect_lines.append(f"Proxy-Authorization: Basic {token}")
            raw.sendall(("\r\n".join(connect_lines) + "\r\n\r\n").encode("ascii"))
            buf = b""
            while b"\r\n\r\n" not in buf:
                chunk = raw.recv(4096)
                if not chunk:
                    raw.close()
                    raise ConnectionError("Proxy closed connection during CONNECT")
                buf += chunk
                if len(buf) > 16384:
                    raw.close()
                    raise ConnectionError("Oversized proxy CONNECT response")
            status_line = buf.split(b"\r\n", 1)[0]
            if b" 200 " not in status_line:
                raw.close()
                raise ConnectionError(f"Proxy CONNECT failed: {status_line.decode('latin-1', errors='replace')}")
            ctx = ssl.create_default_context()
            tls = ctx.wrap_socket(raw, server_hostname=host)
            tls.settimeout(25.0)
            return tls
    raw = socket.create_connection((host, port), timeout=timeout)
    ctx = ssl.create_default_context()
    tls = ctx.wrap_socket(raw, server_hostname=host)
    tls.settimeout(25.0)
    return tls


class _WssHandshakeError(RuntimeError):
    """Raised when the Edge WebSocket upgrade returns a non-101 HTTP status."""

    def __init__(self, status: int, date_header: str | None, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.date_header = date_header


class EdgeTtsService:
    """Provides 300+ Microsoft Edge Online (Natural) Neural TTS voices with local MP3 disk caching."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self._voices_cache_file: Path = config.data_dir / "edge_voices_cache.json"
        self._lock = threading.Lock()
        self._voices_cache: list[dict[str, str]] | None = None
        self._voices_fetched_at: float = 0.0
        self._friendly_to_short: dict[str, str] = {}
        self._inflight_locks: dict[str, threading.Lock] = {}
        self._snip_writes: int = 0
        self._rebuild_voice_lookup(list(FALLBACK_NATURAL_VOICES))

    def _rebuild_voice_lookup(self, voices: list[dict[str, str]]) -> None:
        mapping: dict[str, str] = {}
        for v in voices:
            sn = str(v.get("shortName") or "").strip()
            fn = str(v.get("friendlyName") or "").strip()
            if sn:
                mapping[sn.lower()] = sn
            if fn and sn:
                mapping[fn.lower()] = sn
        with self._lock:
            self._friendly_to_short.update(mapping)

    def _fetch_remote_voices_once(self) -> list[dict[str, str]]:
        gec = EdgeDrm.generate_sec_ms_gec()
        url = f"{VOICE_LIST_URL}&Sec-MS-GEC={gec}&Sec-MS-GEC-Version={SEC_MS_GEC_VERSION}"
        headers = dict(VOICE_HEADERS)
        headers["Cookie"] = f"muid={EdgeDrm.generate_muid()};"
        req = urllib.request.Request(url, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read()
            enc = (resp.headers.get("Content-Encoding") or "").lower()
            if "gzip" in enc:
                raw = zlib.decompress(raw, 16 + zlib.MAX_WBITS)
            elif "deflate" in enc:
                raw = zlib.decompress(raw)
        items = json.loads(raw.decode("utf-8"))
        normalized: list[dict[str, str]] = []
        for item in items:
            sn = str(item.get("ShortName") or "").strip()
            fn = str(item.get("FriendlyName") or "").strip()
            loc = str(item.get("Locale") or "").strip()
            if sn and fn and loc:
                normalized.append(
                    {
                        "shortName": sn,
                        "friendlyName": fn,
                        "locale": loc,
                        "gender": str(item.get("Gender") or ""),
                    }
                )
        return normalized

    def list_voices(self, force_refresh: bool = False) -> list[dict[str, str]]:
        """Return cached or freshly fetched Microsoft Edge Online (Natural) neural voices."""
        now = time.time()
        with self._lock:
            if not force_refresh and self._voices_cache and (now - self._voices_fetched_at) < 86400:
                return list(self._voices_cache)

        if not force_refresh and self._voices_cache_file.is_file():
            try:
                disk = json.loads(self._voices_cache_file.read_text(encoding="utf-8"))
                fetched_at = float(disk.get("fetchedAt") or 0.0)
                voices = disk.get("voices")
                if isinstance(voices, list) and len(voices) >= 20 and (now - fetched_at) < 86400:
                    self._rebuild_voice_lookup(voices)
                    with self._lock:
                        self._voices_cache = voices
                        self._voices_fetched_at = fetched_at
                    return list(voices)
            except Exception:
                pass

        try:
            try:
                voices = self._fetch_remote_voices_once()
            except urllib.error.HTTPError as exc:
                if exc.code == 403 and EdgeDrm.adjust_clock_skew_from_date(exc.headers.get("Date")):
                    voices = self._fetch_remote_voices_once()
                else:
                    raise
            if len(voices) >= 20:
                self._rebuild_voice_lookup(voices)
                with self._lock:
                    self._voices_cache = voices
                    self._voices_fetched_at = now
                try:
                    atomic_write_text(
                        self._voices_cache_file,
                        json.dumps({"fetchedAt": now, "voices": voices}, ensure_ascii=False),
                    )
                except Exception:
                    pass
                return list(voices)
        except Exception:
            pass

        with self._lock:
            if self._voices_cache:
                return list(self._voices_cache)
        return list(FALLBACK_NATURAL_VOICES)

    def resolve_voice(self, requested_voice: str, lang: str = "en-GB") -> tuple[str, str]:
        """Resolve a voice short name, friendly name, or language tag into (short_name, ssml_voice)."""
        req = str(requested_voice or "").strip()
        if req:
            if VOICE_SHORT_RE.fullmatch(req):
                return req, short_to_ssml_voice(req)
            with self._lock:
                found = self._friendly_to_short.get(req.lower())
            if found:
                return found, short_to_ssml_voice(found)
            if self._voices_cache is None and self._voices_cache_file.is_file():
                self.list_voices(force_refresh=False)
                with self._lock:
                    found = self._friendly_to_short.get(req.lower())
                if found:
                    return found, short_to_ssml_voice(found)
            m_friendly = re.search(r"Microsoft\s+([A-Za-z0-9\-]+)\s+Online", req, re.IGNORECASE)
            if m_friendly:
                short_cand = m_friendly.group(1).replace("-", "")
                with self._lock:
                    for sn in self._friendly_to_short.values():
                        if sn.lower().endswith(f"-{short_cand.lower()}neural"):
                            return sn, short_to_ssml_voice(sn)

        norm_lang = str(lang or "en-GB").replace("_", "-").strip().lower()
        base_lang = norm_lang.split("-", 1)[0]
        short_name = LANG_DEFAULT_VOICES.get(norm_lang) or LANG_DEFAULT_VOICES.get(base_lang) or DEFAULT_EDGE_VOICE
        return short_name, short_to_ssml_voice(short_name)

    def _synthesize_chunk_wss(self, escaped_chunk: str, ssml_voice: str) -> bytes:
        gec = EdgeDrm.generate_sec_ms_gec()
        muid = EdgeDrm.generate_muid()
        conn_id = uuid.uuid4().hex
        ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
        ws_path = f"{WSS_PATH}&ConnectionId={conn_id}&Sec-MS-GEC={gec}&Sec-MS-GEC-Version={SEC_MS_GEC_VERSION}"

        tls = _open_tls_socket(WSS_HOST, 443, timeout=10.0)
        try:
            handshake = (
                f"GET {ws_path} HTTP/1.1\r\n"
                f"Host: {WSS_HOST}\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {ws_key}\r\n"
                "Sec-WebSocket-Version: 13\r\n"
                f"Pragma: {WSS_HEADERS['Pragma']}\r\n"
                f"Cache-Control: {WSS_HEADERS['Cache-Control']}\r\n"
                f"Origin: {WSS_HEADERS['Origin']}\r\n"
                f"User-Agent: {WSS_HEADERS['User-Agent']}\r\n"
                f"Accept-Language: {WSS_HEADERS['Accept-Language']}\r\n"
                f"Cookie: muid={muid};\r\n\r\n"
            )
            tls.sendall(handshake.encode("utf-8"))

            resp_buf = b""
            while b"\r\n\r\n" not in resp_buf:
                part = tls.recv(4096)
                if not part:
                    raise ConnectionError("Edge TTS closed connection during WebSocket handshake")
                resp_buf += part
                if len(resp_buf) > 32768:
                    raise ConnectionError("Oversized WebSocket handshake response")

            hdr_bytes, rem = resp_buf.split(b"\r\n\r\n", 1)
            hdr_lines = hdr_bytes.decode("latin-1", errors="replace").split("\r\n")
            status_parts = hdr_lines[0].split(" ", 2)
            status_code = int(status_parts[1]) if len(status_parts) >= 2 and status_parts[1].isdigit() else 0
            if status_code != 101:
                date_hdr = None
                for ln in hdr_lines[1:]:
                    if ln.lower().startswith("date:"):
                        date_hdr = ln.split(":", 1)[1].strip()
                        break
                raise _WssHandshakeError(status_code, date_hdr, f"Edge TTS handshake failed: {hdr_lines[0]}")

            ts = js_utc_timestamp()
            cfg_msg = (
                f"X-Timestamp:{ts}\r\n"
                "Content-Type:application/json; charset=utf-8\r\n"
                "Path:speech.config\r\n\r\n"
                '{"context":{"synthesis":{"audio":{"metadataoptions":{'
                '"sentenceBoundaryEnabled":"true","wordBoundaryEnabled":"false"},'
                '"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n'
            )
            _send_ws_frame(tls, 0x1, cfg_msg.encode("utf-8"))

            ssml = (
                "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>"
                f"<voice name='{ssml_voice}'>"
                "<prosody pitch='+0Hz' rate='+0%' volume='+0%'>"
                f"{escaped_chunk}"
                "</prosody></voice></speak>"
            )
            ssml_msg = (
                f"X-RequestId:{uuid.uuid4().hex}\r\n"
                "Content-Type:application/ssml+xml\r\n"
                f"X-Timestamp:{ts}Z\r\n"
                "Path:ssml\r\n\r\n"
                f"{ssml}"
            )
            _send_ws_frame(tls, 0x1, ssml_msg.encode("utf-8"))

            def recv_exact(size: int) -> bytes:
                nonlocal rem
                while len(rem) < size:
                    chunk = tls.recv(16384)
                    if not chunk:
                        raise EOFError("Edge TTS WebSocket closed unexpectedly")
                    rem += chunk
                out, rem = rem[:size], rem[size:]
                return out

            audio_out = bytearray()
            frag_opcode = 0
            frag_buf = bytearray()
            turn_ended = False

            while True:
                b0, b1 = recv_exact(2)
                fin = (b0 & 0x80) != 0
                opcode = b0 & 0x0F
                masked = (b1 & 0x80) != 0
                plen = b1 & 0x7F
                if plen == 126:
                    plen = struct.unpack("!H", recv_exact(2))[0]
                elif plen == 127:
                    plen = struct.unpack("!Q", recv_exact(8))[0]
                mkey = recv_exact(4) if masked else b""
                pdata = recv_exact(plen)
                if masked:
                    pdata = bytes(b ^ mkey[i & 3] for i, b in enumerate(pdata))

                if opcode == 0x9:
                    _send_ws_frame(tls, 0xA, pdata)
                    continue
                if opcode == 0xA:
                    continue
                if opcode == 0x8:
                    break

                if opcode != 0x0:
                    frag_opcode = opcode
                    frag_buf.clear()
                frag_buf.extend(pdata)
                if not fin:
                    continue

                msg = bytes(frag_buf)
                frag_buf.clear()
                if frag_opcode == 0x1:
                    if b"Path:turn.end" in msg:
                        turn_ended = True
                        break
                elif frag_opcode == 0x2 and len(msg) >= 2:
                    hlen = int.from_bytes(msg[:2], "big")
                    if 2 + hlen <= len(msg):
                        hdr_part = msg[2 : 2 + hlen]
                        body_part = msg[2 + hlen :]
                        if b"Path:audio" in hdr_part and body_part:
                            audio_out.extend(body_part)

            if not turn_ended or len(audio_out) < 64:
                raise RuntimeError("Edge TTS stream ended without complete audio")
            return bytes(audio_out)
        finally:
            try:
                tls.close()
            except Exception:
                pass

    def _synthesize_over_wss(self, clean_text: str, ssml_voice: str) -> bytes:
        chunks = split_escaped_utf8_chunks(xml_escape(clean_text), 3800)
        if not chunks:
            raise ValueError("Empty text for TTS")
        parts: list[bytes] = []
        for chunk in chunks:
            drm_retried = False
            net_retries = 0
            chunk_audio: bytes | None = None
            while True:
                try:
                    chunk_audio = self._synthesize_chunk_wss(chunk, ssml_voice)
                    break
                except _WssHandshakeError as exc:
                    if exc.status == 403 and not drm_retried and EdgeDrm.adjust_clock_skew_from_date(exc.date_header):
                        drm_retried = True
                        continue
                    raise
                except Exception:
                    if net_retries < 1:
                        net_retries += 1
                        time.sleep(0.25)
                        continue
                    raise
            if not chunk_audio or len(chunk_audio) < 64:
                raise RuntimeError("Edge TTS returned empty audio chunk")
            parts.append(chunk_audio)
        out = b"".join(parts)
        if len(out) < 64:
            raise RuntimeError("Edge TTS produced empty audio output")
        return out

    def _prune_snippet_cache(self, max_files: int = 300) -> None:
        try:
            snips = sorted(
                (p for p in self.config.audio_dir.glob("edge_snip_*.mp3") if p.is_file()),
                key=lambda p: p.stat().st_mtime,
            )
            excess = len(snips) - max_files
            for stale in snips[: max(0, excess)]:
                stale.unlink(missing_ok=True)
        except Exception:
            pass

    def synthesize_mp3(self, text: str, voice: str = "", lang: str = "en-GB", cache_key: str = "") -> bytes:
        """Synthesize Edge Online (Natural) MP3 audio with deterministic disk caching and in-flight deduplication."""
        clean_text = clean_tts_text(text)
        if not clean_text:
            raise ValueError("Empty text for TTS")
        short_name, ssml_voice = self.resolve_voice(voice, lang)
        digest16 = hashlib.sha1(f"{short_name}|{clean_text}".encode("utf-8")).hexdigest()[:16]
        is_snippet = not cache_key.strip()
        if not is_snippet:
            fname = f"{safe_id(cache_key)}_edge_{safe_id(short_name)}_{digest16}.mp3"
        else:
            fname = f"edge_snip_{safe_id(short_name)}_{digest16}.mp3"
        cache_path = self.config.audio_dir / fname

        if cache_path.is_file() and cache_path.stat().st_size > 128:
            return cache_path.read_bytes()

        with self._lock:
            key_lock = self._inflight_locks.get(fname)
            if key_lock is None:
                if len(self._inflight_locks) > 256:
                    for k in [k for k, lk in self._inflight_locks.items() if not lk.locked()]:
                        self._inflight_locks.pop(k, None)
                key_lock = threading.Lock()
                self._inflight_locks[fname] = key_lock

        with key_lock:
            if cache_path.is_file() and cache_path.stat().st_size > 128:
                return cache_path.read_bytes()
            mp3_bytes = self._synthesize_over_wss(clean_text, ssml_voice)
            tmp_path = cache_path.parent / f".{cache_path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
            try:
                tmp_path.write_bytes(mp3_bytes)
                os.replace(tmp_path, cache_path)
            except Exception:
                try:
                    tmp_path.unlink(missing_ok=True)
                except Exception:
                    pass
            if is_snippet:
                should_prune = False
                with self._lock:
                    self._snip_writes += 1
                    if self._snip_writes % 20 == 0:
                        should_prune = True
                if should_prune:
                    self._prune_snippet_cache(300)
            return mp3_bytes
