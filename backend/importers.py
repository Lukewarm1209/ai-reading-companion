"""Multi-source document importers: PDF storage/rendering, pure-stdlib EPUB parser, and SSRF-safe URL fetcher."""

from __future__ import annotations

import io
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
import zlib
from pathlib import Path
from typing import Any

from backend.config import AppConfig, subprocess_hidden_kwargs
from backend.utils import extract_readable_html, is_blocked_fetch_host, is_within

_MAX_FETCH_RAW_BYTES = 10 * 1024 * 1024
_MAX_FETCH_DECOMPRESSED_BYTES = 15 * 1024 * 1024
_MAX_EPUB_ENTRY_BYTES = 25 * 1024 * 1024


class SsrfSafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Validate every HTTP redirect target against SSRF rules before following it."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        parsed = urllib.parse.urlsplit(newurl)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            raise urllib.error.URLError("Blocked unsafe redirect target")
        if is_blocked_fetch_host(parsed.hostname, resolve_dns=True):
            raise urllib.error.URLError("Blocked unsafe redirect target")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_SsrfSafeRedirectHandler = SsrfSafeRedirectHandler


class DocumentImporter:
    """Handles PDF files, cross-platform PDF-to-JPEG rendering, EPUB parsing, and web article fetching."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config

    def list_pdfs(self) -> list[dict[str, str]]:
        """List local PDF documents sorted by modification time descending."""
        pdfs = sorted(
            (f for f in self.config.pdfs_dir.glob("*.pdf") if f.is_file()),
            key=lambda f: f.stat().st_mtime,
            reverse=True,
        )
        return [
            {
                "name": pf.name,
                "sizeMB": str(round(pf.stat().st_size / (1024 * 1024), 2)),
            }
            for pf in pdfs
        ]

    def get_pdf_bytes(self, raw_name: str) -> tuple[bytes | None, int]:
        """Read a PDF file inside pdfs_dir with path-traversal enforcement."""
        cand = (self.config.pdfs_dir / raw_name).resolve()
        if not is_within(self.config.pdfs_dir, cand):
            return None, 403
        if not cand.is_file():
            return None, 404
        return cand.read_bytes(), 200

    def save_pdf_bytes(self, raw_name: str, pdf_bytes: bytes) -> tuple[dict[str, Any], int]:
        """Sanitize filename, verify %PDF- magic header, and save PDF bytes into pdfs_dir."""
        clean = os.path.basename(raw_name)
        clean = re.sub(r'[\\/:*?"<>|]', "_", clean).strip()
        if not clean:
            clean = time.strftime("imported_%Y%m%d_%H%M%S.pdf")
        if not clean.lower().endswith(".pdf"):
            clean += ".pdf"

        dest = (self.config.pdfs_dir / clean).resolve()
        if not is_within(self.config.pdfs_dir, dest):
            return {"ok": False, "error": "Forbidden filename"}, 403
        if len(pdf_bytes) < 32:
            return {"ok": False, "error": "Empty or invalid PDF payload"}, 400
        if not pdf_bytes.startswith(b"%PDF-"):
            return {"ok": False, "error": "Uploaded file is not a valid PDF document"}, 400

        dest.write_bytes(pdf_bytes)
        size_mb = str(round(len(pdf_bytes) / (1024 * 1024), 2))
        return {"ok": True, "name": clean, "sizeMB": size_mb}, 200

    def render_pdf_pages_to_jpegs(self, pdf_path: Path, pages: list[int], out_dir: Path) -> list[str]:
        """Render requested 1-based PDF pages to JPEG images using native OS helpers or pdftoppm."""
        out_dir.mkdir(parents=True, exist_ok=True)
        pages_csv = ",".join(str(int(p)) for p in pages if int(p) >= 1)

        # Windows native renderer: WinRT Windows.Data.Pdf via PowerShell helper
        if sys.platform == "win32" and self.config.win_render_ps1.is_file():
            cmd = [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(self.config.win_render_ps1),
                "-PdfPath",
                str(pdf_path),
                "-OutDir",
                str(out_dir),
                "-PagesCsv",
                pages_csv,
                "-Width",
                "1100",
            ]
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=120,
                **subprocess_hidden_kwargs(),
            )
            if proc.returncode == 0:
                raw = (proc.stdout or "").strip()
                try:
                    paths = json.loads(raw)
                    if isinstance(paths, list) and paths:
                        return [str(p) for p in paths]
                except Exception:
                    pass

        # macOS native renderer: Apple PDFKit + AppKit via JXA osascript
        if sys.platform == "darwin" and self.config.mac_render_jxa.is_file():
            proc = subprocess.run(
                [
                    "osascript",
                    "-l",
                    "JavaScript",
                    str(self.config.mac_render_jxa),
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
                        return [str(p) for p in paths]
                except Exception:
                    pass

        # Cross-platform fallback: Poppler pdftoppm if present on PATH
        pdftoppm = shutil.which("pdftoppm")
        if pdftoppm:
            target_pages = [int(p) for p in pages if int(p) >= 1] or [2, 3, 4, 5]
            rendered: list[str] = []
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
                    **subprocess_hidden_kwargs(),
                )
                jpg = out_dir / f"raw_{p_num:02d}.jpg"
                if res.returncode == 0 and jpg.is_file():
                    final_jpg = out_dir / f"page_{p_num:02d}.jpg"
                    jpg.replace(final_jpg)
                    rendered.append(str(final_jpg))
            if rendered:
                return rendered

        raise RuntimeError(
            "Failed to render PDF pages to JPEG. Ensure Windows WinRT PDF, macOS PDFKit, or pdftoppm is available."
        )

    @staticmethod
    def parse_epub_bytes(epub_bytes: bytes) -> dict[str, Any]:
        """Parse an EPUB archive using Python stdlib zipfile and ElementTree into ordered chapters."""
        with zipfile.ZipFile(io.BytesIO(epub_bytes), "r") as zf:
            entry_map = {
                name.replace("\\", "/").lstrip("/").lower(): name
                for name in zf.namelist()
            }
            def _read_bounded_entry(member_name: str) -> str:
                info = zf.getinfo(member_name)
                if info.file_size > _MAX_EPUB_ENTRY_BYTES:
                    raise ValueError(f"EPUB entry exceeds 25 MB size limit: {member_name}")
                return zf.read(info).decode("utf-8", errors="replace")

            opf_path = ""
            if "meta-inf/container.xml" in entry_map:
                c_xml = _read_bounded_entry(entry_map["meta-inf/container.xml"])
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
            opf_text = _read_bounded_entry(opf_real)
            opf_dir = posixpath.dirname(opf_path)

            root = ET.fromstring(opf_text)
            book_title = ""
            book_creator = ""
            book_lang = ""
            manifest_href: dict[str, str] = {}
            spine_ids: list[str] = []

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
                    if ("html" in mtype or "xml" in mtype) or re.search(
                        r"\.(xhtml|html|htm)$", clean_href, re.IGNORECASE
                    ):
                        joined = posixpath.normpath(posixpath.join(opf_dir, clean_href)).lstrip("/")
                        manifest_href[item_id] = joined
                elif local == "itemref":
                    idref = elem.attrib.get("idref", "")
                    if idref:
                        spine_ids.append(idref)

            ordered_paths: list[str] = []
            for idref in spine_ids:
                p = manifest_href.get(idref)
                if p and p not in ordered_paths:
                    ordered_paths.append(p)
            if not ordered_paths:
                for p in manifest_href.values():
                    if p not in ordered_paths:
                        ordered_paths.append(p)

            chapters: list[dict[str, Any]] = []
            chap_idx = 1
            for rel_p in ordered_paths:
                real_name = entry_map.get(rel_p.lower())
                if not real_name:
                    continue
                chap_html = _read_bounded_entry(real_name)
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

    @staticmethod
    def fetch_url_article(target_url: str) -> tuple[dict[str, Any], int]:
        """Fetch a public HTTP/HTTPS article URL with SSRF protection and boilerplate removal."""
        parsed_u = urllib.parse.urlsplit(target_url)
        if parsed_u.scheme not in ("http", "https") or not parsed_u.hostname:
            return {"ok": False, "error": "Invalid http/https URL"}, 400
        if is_blocked_fetch_host(parsed_u.hostname, resolve_dns=True):
            return {"ok": False, "error": "Local or private network URLs are not allowed"}, 400

        req = urllib.request.Request(
            target_url,
            method="GET",
            headers={
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
                ),
                "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
                "Accept-Encoding": "gzip, deflate",
            },
        )
        opener = urllib.request.build_opener(_SsrfSafeRedirectHandler())
        try:
            with opener.open(req, timeout=25) as resp:
                raw_bytes = resp.read(_MAX_FETCH_RAW_BYTES + 1)
                if len(raw_bytes) > _MAX_FETCH_RAW_BYTES:
                    return {"ok": False, "error": "Remote page exceeds 10 MB size limit"}, 413
                enc_hdr = (resp.headers.get("Content-Encoding") or "").lower()
                if "gzip" in enc_hdr or "deflate" in enc_hdr:
                    wbits = (16 + zlib.MAX_WBITS) if "gzip" in enc_hdr else zlib.MAX_WBITS
                    decomp = zlib.decompressobj(wbits)
                    raw_bytes = decomp.decompress(raw_bytes, _MAX_FETCH_DECOMPRESSED_BYTES)
                    if decomp.unconsumed_tail:
                        raise ValueError("Decompressed response exceeds 15 MB limit")
                    raw_bytes += decomp.flush()
                    if len(raw_bytes) > _MAX_FETCH_DECOMPRESSED_BYTES:
                        raise ValueError("Decompressed response exceeds 15 MB limit")
                charset = resp.headers.get_content_charset() or "utf-8"
                raw_html = raw_bytes.decode(charset, errors="replace")
            extracted = extract_readable_html(raw_html)
            if len(extracted["text"]) < 60:
                return (
                    {"ok": False, "error": "Could not extract sufficient article text from this web page"},
                    422,
                )
            return (
                {
                    "ok": True,
                    "url": target_url,
                    "domain": parsed_u.hostname,
                    "title": extracted["title"],
                    "text": extracted["text"],
                },
                200,
            )
        except Exception as exc:
            return {"ok": False, "error": f"Failed to fetch URL: {exc}"}, 502
