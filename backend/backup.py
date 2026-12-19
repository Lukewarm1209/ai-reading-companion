"""Full library .zip backup export and Zip-Slip-safe smart incremental restore."""

from __future__ import annotations

import datetime
import io
import json
import os
import re
import sys
import zipfile
from typing import Any

from backend.config import AppConfig
from backend.storage import LibraryStore
from backend.utils import atomic_write_text, safe_id

_MAX_BACKUP_PDF_ENTRY_BYTES = 350 * 1024 * 1024
_MAX_BACKUP_JSON_ENTRY_BYTES = 35 * 1024 * 1024


class BackupService:
    """Handles portable library stats, ZIP archive export, and smart merge/overwrite restore."""

    def __init__(self, config: AppConfig, store: LibraryStore) -> None:
        self.config = config
        self.store = store

    def get_stats(self) -> dict[str, Any]:
        """Return counts of articles, vocabulary items, and PDFs with total PDF size in MB."""
        art_files = [f for f in self.config.articles_dir.glob("*.json") if f.is_file()]
        pdf_files = [f for f in self.config.pdfs_dir.glob("*.pdf") if f.is_file()]
        pdf_bytes = sum(pf.stat().st_size for pf in pdf_files)
        vocab_cnt = 0
        if self.config.vocab_file.is_file():
            try:
                va = json.loads(self.config.vocab_file.read_text(encoding="utf-8"))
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

    def export_zip_bytes(
        self,
        include_pdfs: bool = False,
        client_settings: dict[str, Any] | None = None,
    ) -> bytes:
        """Package articles, vocabulary, client preferences, and optional PDFs into a ZIP archive."""
        art_files = [f for f in self.config.articles_dir.glob("*.json") if f.is_file()]
        pdf_files = [f for f in self.config.pdfs_dir.glob("*.pdf") if f.is_file()] if include_pdfs else []
        vocab_raw = self.config.vocab_file.read_text(encoding="utf-8") if self.config.vocab_file.is_file() else "[]"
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

    def import_zip_bytes(self, zip_bytes: bytes, mode: str = "merge") -> dict[str, Any]:
        """Restore a backup ZIP archive with Zip-Slip protection and merge/overwrite semantics."""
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
        restored_client_settings: dict[str, Any] | None = None

        with zf:
            # First pass: validate all archive entries for Zip-Slip traversal and size caps before writing any files
            for info in zf.infolist():
                check_p = info.filename.replace("\\", "/").lstrip("/")
                if check_p and not check_p.endswith("/") and ".." in check_p.split("/"):
                    raise ValueError(f"Rejected unsafe path traversal entry in backup ZIP: {check_p}")
                if not check_p or check_p.endswith("/"):
                    continue
                is_pdf = check_p.lower().endswith(".pdf")
                limit = _MAX_BACKUP_PDF_ENTRY_BYTES if is_pdf else _MAX_BACKUP_JSON_ENTRY_BYTES
                if info.file_size > limit:
                    raise ValueError(f"Backup ZIP entry exceeds allowed size limit: {check_p}")

            for info in zf.infolist():
                norm_p = info.filename.replace("\\", "/").lstrip("/")
                if not norm_p or norm_p.endswith("/"):
                    continue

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
                        v_add, v_upd = self._restore_vocab(inc_arr, norm_mode)
                        vocab_added += v_add
                        vocab_updated += v_upd
                    continue

                m_art = re.match(r"^articles/([^/]+)\.json$", norm_p)
                if m_art:
                    art_txt = zf.read(info).decode("utf-8", errors="replace").strip()
                    if not art_txt.startswith("{"):
                        continue
                    inc_art = json.loads(art_txt)
                    if not isinstance(inc_art, dict):
                        continue
                    saw_valid = True
                    added, updated = self._restore_article(m_art.group(1), inc_art, norm_mode)
                    articles_added += added
                    articles_updated += updated
                    continue

                m_pdf = re.match(r"^pdfs/([^/]+\.pdf)$", norm_p, re.IGNORECASE)
                if m_pdf:
                    clean_pdf = re.sub(r'[\\/:*?"<>|]', "_", os.path.basename(m_pdf.group(1))).strip()
                    if not clean_pdf:
                        continue
                    pdf_b = zf.read(info)
                    if len(pdf_b) >= 32 and pdf_b.startswith(b"%PDF-"):
                        saw_valid = True
                        dest_pdf = self.config.pdfs_dir / clean_pdf
                        if norm_mode == "overwrite" or not dest_pdf.is_file():
                            dest_pdf.write_bytes(pdf_b)
                            pdfs_restored += 1
                    continue

        if not saw_valid:
            raise ValueError("ZIP archive does not contain any recognizable AI Reading Companion backup data")
        self.store.invalidate_caches()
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

    def _restore_vocab(self, inc_arr: list[Any], norm_mode: str) -> tuple[int, int]:
        if norm_mode == "overwrite":
            clean_list = [it for it in inc_arr if isinstance(it, dict) and str(it.get("word") or "").strip()]
            atomic_write_text(self.config.vocab_file, json.dumps(clean_list, ensure_ascii=False))
            return 0, len(clean_list)

        local_arr: list[Any] = []
        if self.config.vocab_file.is_file():
            try:
                loaded = json.loads(self.config.vocab_file.read_text(encoding="utf-8"))
                if isinstance(loaded, list):
                    local_arr = loaded
            except Exception:
                local_arr = []

        merged_v: list[dict[str, Any]] = []
        idx_map: dict[str, int] = {}
        for lv in local_arr:
            if not isinstance(lv, dict):
                continue
            wk = str(lv.get("word") or "").strip().lower()
            if wk:
                idx_map[wk] = len(merged_v)
                merged_v.append(lv)

        added = 0
        updated = 0
        for iv in inc_arr:
            if not isinstance(iv, dict):
                continue
            wk = str(iv.get("word") or "").strip().lower()
            if not wk:
                continue
            if wk not in idx_map:
                idx_map[wk] = len(merged_v)
                merged_v.append(iv)
                added += 1
                continue

            existing = merged_v[idx_map[wk]]
            changed = False
            if int(iv.get("srsLevel") or 0) > int(existing.get("srsLevel") or 0):
                existing["srsLevel"] = int(iv.get("srsLevel") or 0)
                if "nextReviewAt" in iv:
                    existing["nextReviewAt"] = iv["nextReviewAt"]
                changed = True
            if int(iv.get("reviewCount") or 0) > int(existing.get("reviewCount") or 0):
                existing["reviewCount"] = int(iv.get("reviewCount") or 0)
                changed = True
            if bool(iv.get("known")) and not bool(existing.get("known")):
                existing["known"] = True
                changed = True
            for fk in ("lemma", "phonetic", "source_sentence", "article_title"):
                if not str(existing.get(fk) or "").strip() and str(iv.get(fk) or "").strip():
                    existing[fk] = iv[fk]
                    changed = True
            if changed:
                updated += 1

        atomic_write_text(self.config.vocab_file, json.dumps(merged_v, ensure_ascii=False))
        return added, updated

    def _restore_article(self, raw_stem: str, inc_art: dict[str, Any], norm_mode: str) -> tuple[int, int]:
        stem_id = safe_id(raw_stem)
        safe_art_id = safe_id(str(inc_art.get("id") or stem_id))
        if not safe_art_id:
            return 0, 0
        inc_art["id"] = safe_art_id
        dest_fp = self.config.articles_dir / f"{safe_art_id}.json"

        if not dest_fp.is_file():
            atomic_write_text(dest_fp, json.dumps(inc_art, ensure_ascii=False))
            return 1, 0

        if norm_mode == "overwrite":
            atomic_write_text(dest_fp, json.dumps(inc_art, ensure_ascii=False))
            return 0, 1

        loc_art = json.loads(dest_fp.read_text(encoding="utf-8"))
        if not isinstance(loc_art, dict):
            return 0, 0

        changed = False
        if bool(inc_art.get("starred")) and not bool(loc_art.get("starred")):
            loc_art["starred"] = True
            changed = True
        if str(inc_art.get("studyStatus") or "") == "done" and str(loc_art.get("studyStatus") or "") != "done":
            loc_art["studyStatus"] = "done"
            changed = True
        if int(inc_art.get("progressPct") or 0) > int(loc_art.get("progressPct") or 0):
            loc_art["progressPct"] = int(inc_art.get("progressPct") or 0)
            changed = True
        if int(inc_art.get("lastSentenceIdx") or 0) > int(loc_art.get("lastSentenceIdx") or 0):
            loc_art["lastSentenceIdx"] = int(inc_art.get("lastSentenceIdx") or 0)
            changed = True

        cur_tags = [str(t) for t in (loc_art.get("tags") or []) if t]
        for itg in inc_art.get("tags") or []:
            ct = str(itg or "").strip()
            if ct and not any(x.lower() == ct.lower() for x in cur_tags):
                cur_tags.append(ct)
                changed = True
        loc_art["tags"] = cur_tags

        loc_ann = loc_art.get("annotations") if isinstance(loc_art.get("annotations"), dict) else {}
        inc_ann = inc_art.get("annotations") if isinstance(inc_art.get("annotations"), dict) else {}
        for ak, av in inc_ann.items():
            if ak not in loc_ann:
                loc_ann[ak] = av
                changed = True
        loc_art["annotations"] = loc_ann

        if len(inc_art.get("chatHistory") or []) > len(loc_art.get("chatHistory") or []):
            loc_art["chatHistory"] = inc_art["chatHistory"]
            changed = True

        if changed:
            atomic_write_text(dest_fp, json.dumps(loc_art, ensure_ascii=False))
            return 0, 1
        return 0, 0
