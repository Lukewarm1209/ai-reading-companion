"""Thread-safe local library storage: articles, v2 shelf index cache, full-text search, vocab, and audio."""

from __future__ import annotations

import json
import os
import re
import threading
from typing import Any

from backend.config import AppConfig
from backend.utils import atomic_write_text, safe_id

_DIRECT_PATCH_FIELDS: tuple[str, ...] = (
    "starred", "archived", "studyStatus", "category", "issueTitle",
    "title", "subtitle", "lang", "difficulty", "difficulty_reason", "tags",
)


def format_search_snippet(raw_text: str, max_len: int = 175) -> str:
    """Normalize whitespace and truncate a search match snippet cleanly."""
    clean = re.sub(r"\s+", " ", str(raw_text or "")).strip()
    return clean if len(clean) <= max_len else (clean[:max_len] + "…")


def build_article_summary_record(obj: dict[str, Any]) -> dict[str, Any]:
    """Extract lightweight v2 bookshelf summary metadata from a full parsed article dict."""
    lang_code = str(obj.get("lang") or "")
    is_cjk = bool(re.match(r"^(ja|zh|ko)", lang_code, re.IGNORECASE))
    sent_count = 0
    word_count = 0
    preview_en = ""
    preview_zh = ""

    for paragraph in obj.get("paragraphs") or []:
        if not isinstance(paragraph, dict):
            continue
        for sent in paragraph.get("sentences") or []:
            if not isinstance(sent, dict):
                continue
            sent_count += 1
            en_txt = str(sent.get("en") or "").strip()
            zh_txt = str(sent.get("zh") or "").strip()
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
        for ann_val in ann_obj.values():
            if isinstance(ann_val, dict) and str(ann_val.get("note") or "").strip():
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


class LibraryStore:
    """Encapsulates disk persistence and signature-cached indexes for articles, vocab, and WAV audio."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self._lock = threading.RLock()
        self._shelf_cache_sig = ""
        self._shelf_cache_json = ""
        self._search_cache_sig = ""
        self._search_cache_docs: list[dict[str, Any]] = []

    def invalidate_caches(self) -> None:
        """Invalidate both in-memory shelf summary and full-text search corpus caches."""
        with self._lock:
            self._shelf_cache_sig = ""
            self._search_cache_sig = ""

    def get_articles_dir_signature(self) -> str:
        """Return a fast v2 directory signature based on file count and newest mtime_ns."""
        count = 0
        max_ns = 0
        try:
            with os.scandir(self.config.articles_dir) as it:
                for entry in it:
                    if entry.name.endswith(".json") and entry.is_file(follow_symlinks=False):
                        count += 1
                        max_ns = max(max_ns, entry.stat(follow_symlinks=False).st_mtime_ns)
        except FileNotFoundError:
            return "v2|0|0"
        return "v2|0|0" if count == 0 else f"v2|{count}|{max_ns}"

    def get_shelf_index_json(self) -> str:
        """Return JSON array of lightweight v2 article summaries using memory and disk caches."""
        sig = self.get_articles_dir_signature()
        with self._lock:
            if self._shelf_cache_sig == sig and self._shelf_cache_json:
                return self._shelf_cache_json

        if self.config.shelf_index_file.is_file():
            try:
                disk = json.loads(self.config.shelf_index_file.read_text(encoding="utf-8"))
                if (
                    isinstance(disk, dict)
                    and disk.get("signature") == sig
                    and isinstance(disk.get("items"), list)
                ):
                    out_json = json.dumps(disk["items"], ensure_ascii=False)
                    with self._lock:
                        self._shelf_cache_sig = sig
                        self._shelf_cache_json = out_json
                    return out_json
            except Exception:
                pass

        files = sorted(
            (f for f in self.config.articles_dir.glob("*.json") if f.is_file()),
            key=lambda f: f.stat().st_mtime,
            reverse=True,
        )
        summaries: list[dict[str, Any]] = []
        for art_file in files:
            try:
                txt = art_file.read_text(encoding="utf-8", errors="replace").strip()
                if txt.startswith("{"):
                    parsed = json.loads(txt)
                    if isinstance(parsed, dict):
                        summaries.append(build_article_summary_record(parsed))
            except Exception:
                continue

        out_json = json.dumps(summaries, ensure_ascii=False)
        with self._lock:
            self._shelf_cache_sig = sig
            self._shelf_cache_json = out_json
        try:
            atomic_write_text(
                self.config.shelf_index_file,
                json.dumps({"signature": sig, "items": summaries}, ensure_ascii=False),
            )
        except Exception:
            pass
        return out_json

    def list_full_articles_json(self) -> str:
        """Return a JSON array string of all full article JSON payloads sorted by mtime desc."""
        files = sorted(
            (f for f in self.config.articles_dir.glob("*.json") if f.is_file()),
            key=lambda f: f.stat().st_mtime,
            reverse=True,
        )
        items: list[str] = []
        for art_file in files:
            txt = art_file.read_text(encoding="utf-8", errors="replace").strip()
            if txt.startswith("{"):
                items.append(txt)
        return "[" + ",".join(items) + "]"

    def get_article_json(self, raw_id: str) -> str | None:
        """Read a single article JSON document by ID, or return None if absent."""
        art_id = safe_id(raw_id)
        fp = self.config.articles_dir / f"{art_id}.json"
        if not fp.is_file():
            return None
        return fp.read_text(encoding="utf-8")

    def save_article_json(self, raw_id: str, body_txt: str) -> None:
        """Validate and atomically write a single article JSON document and invalidate caches."""
        trimmed = (body_txt or "").strip()
        if not trimmed.startswith("{"):
            raise ValueError("Invalid JSON object")
        parsed = json.loads(trimmed)
        if not isinstance(parsed, dict):
            raise ValueError("Invalid JSON object")
        art_id = safe_id(raw_id)
        fp = self.config.articles_dir / f"{art_id}.json"
        with self._lock:
            atomic_write_text(fp, trimmed)
            self._shelf_cache_sig = ""
            self._search_cache_sig = ""

    def delete_article(self, raw_id: str) -> bool:
        """Delete an article JSON and any associated cached WAV or MP3 audio files."""
        art_id = safe_id(raw_id)
        fp = self.config.articles_dir / f"{art_id}.json"
        with self._lock:
            existed = fp.is_file()
            if existed:
                fp.unlink(missing_ok=True)
            for pattern in (f"{art_id}_*.wav", f"{art_id}_*.mp3"):
                for audio_fp in self.config.audio_dir.glob(pattern):
                    audio_fp.unlink(missing_ok=True)
            self._shelf_cache_sig = ""
            self._search_cache_sig = ""
        return existed

    def batch_modify(self, batch_req: dict[str, Any]) -> tuple[dict[str, Any], int]:
        """Execute atomic batch delete or metadata patch operations over article IDs."""
        action = str(batch_req.get("action") or "").lower()
        raw_ids = batch_req.get("ids") or []
        if not isinstance(raw_ids, list) or not raw_ids:
            return {"ok": False, "error": "Missing ids array"}, 400

        if action == "delete":
            deleted = 0
            for rid in raw_ids:
                sid = safe_id(str(rid or ""))
                if not sid:
                    continue
                fp = self.config.articles_dir / f"{sid}.json"
                if fp.is_file():
                    fp.unlink(missing_ok=True)
                    deleted += 1
                for pattern in (f"{sid}_*.wav", f"{sid}_*.mp3"):
                    for audio_fp in self.config.audio_dir.glob(pattern):
                        audio_fp.unlink(missing_ok=True)
            self.invalidate_caches()
            return {"ok": True, "deleted": deleted}, 200

        if action == "patch":
            patch_obj = batch_req.get("patch")
            if not isinstance(patch_obj, dict):
                return {"ok": False, "error": "Missing patch object"}, 400
            updated = 0
            for rid in raw_ids:
                sid = safe_id(str(rid or ""))
                if not sid:
                    continue
                fp = self.config.articles_dir / f"{sid}.json"
                if not fp.is_file():
                    continue
                try:
                    art_obj = json.loads(fp.read_text(encoding="utf-8"))
                    if not isinstance(art_obj, dict):
                        continue
                    for key in _DIRECT_PATCH_FIELDS:
                        if key in patch_obj:
                            art_obj[key] = patch_obj[key]
                    if patch_obj.get("studyStatus") == "done":
                        art_obj["progressPct"] = 100
                    if "addTags" in patch_obj or "removeTags" in patch_obj:
                        cur_tags = [str(t) for t in (art_obj.get("tags") or []) if t]
                        for add_t in patch_obj.get("addTags") or []:
                            clean_t = str(add_t or "").strip()
                            if clean_t and not any(ct.lower() == clean_t.lower() for ct in cur_tags):
                                cur_tags.append(clean_t)
                        rem_set = {
                            str(rt or "").strip().lower()
                            for rt in (patch_obj.get("removeTags") or [])
                            if str(rt or "").strip()
                        }
                        if rem_set:
                            cur_tags = [ct for ct in cur_tags if ct.lower() not in rem_set]
                        art_obj["tags"] = cur_tags
                    with self._lock:
                        atomic_write_text(fp, json.dumps(art_obj, ensure_ascii=False))
                    updated += 1
                except Exception:
                    continue
            self.invalidate_caches()
            return {"ok": True, "updated": updated}, 200

        return {"ok": False, "error": "Unsupported batch action"}, 400

    def _ensure_search_corpus_loaded(self) -> list[dict[str, Any]]:
        sig = self.get_articles_dir_signature()
        with self._lock:
            if self._search_cache_sig == sig and self._search_cache_docs is not None:
                return self._search_cache_docs

        files = sorted(
            (f for f in self.config.articles_dir.glob("*.json") if f.is_file()),
            key=lambda f: f.stat().st_mtime,
            reverse=True,
        )
        docs: list[dict[str, Any]] = []
        for art_file in files:
            try:
                txt = art_file.read_text(encoding="utf-8", errors="replace").strip()
                if not txt.startswith("{"):
                    continue
                obj = json.loads(txt)
                if not isinstance(obj, dict):
                    continue
                art_id = str(obj.get("id") or art_file.stem)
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
                vocab_lines: list[str] = []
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

                note_lines: list[str] = []
                ann_obj = obj.get("annotations")
                if isinstance(ann_obj, dict):
                    for av in ann_obj.values():
                        if isinstance(av, dict):
                            nt = str(av.get("note") or "").strip()
                            if nt:
                                note_lines.append(nt)

                sentences: list[dict[str, Any]] = []
                s_idx = 0
                for paragraph in obj.get("paragraphs") or []:
                    if not isinstance(paragraph, dict):
                        continue
                    for st in paragraph.get("sentences") or []:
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

        with self._lock:
            self._search_cache_sig = sig
            self._search_cache_docs = docs
        return docs

    def search_full_text(self, query: str, limit: int = 300) -> dict[str, Any]:
        """Run millisecond full-text search across titles, metadata, summaries, vocab, notes, and sentences."""
        q_trim = str(query or "").strip()
        if not q_trim:
            return {"ok": True, "query": "", "matches": []}

        q_lower = q_trim.lower()
        docs = self._ensure_search_corpus_loaded()
        capped = max(1, min(1000, int(limit or 300)))
        matches: list[dict[str, Any]] = []

        for doc in docs:
            if q_lower in doc["titleBlob"].lower():
                matches.append({"id": doc["id"], "matchZone": "标题匹配", "snippet": "", "sentIdx": -1})
            elif q_lower in doc["metaBlob"].lower():
                matches.append({"id": doc["id"], "matchZone": "分类/标签匹配", "snippet": "", "sentIdx": -1})
            elif q_lower in doc["summaryBlob"].lower():
                matches.append({"id": doc["id"], "matchZone": "导读匹配", "snippet": format_search_snippet(doc["summaryBlob"], 160), "sentIdx": -1})
            else:
                hit_vocab = next((vl for vl in doc["vocabLines"] if q_lower in vl.lower()), "")
                hit_note = "" if hit_vocab else next((nl for nl in doc["noteLines"] if q_lower in nl.lower()), "")
                if hit_vocab:
                    matches.append({"id": doc["id"], "matchZone": "核心词汇匹配", "snippet": format_search_snippet(hit_vocab, 150), "sentIdx": -1})
                elif hit_note:
                    matches.append({"id": doc["id"], "matchZone": "个人批注匹配", "snippet": format_search_snippet(hit_note, 150), "sentIdx": -1})
                else:
                    for sent in doc["sentences"]:
                        if q_lower in sent["en"].lower() or q_lower in sent["zh"].lower():
                            comb = f"[#{sent['idx'] + 1}] {sent['en']} — {sent['zh']}" if sent["zh"] else f"[#{sent['idx'] + 1}] {sent['en']}"
                            matches.append({"id": doc["id"], "matchZone": "正文原句匹配", "snippet": format_search_snippet(comb, 180), "sentIdx": sent["idx"]})
                            break
            if len(matches) >= capped:
                break

        return {"ok": True, "query": q_trim, "matches": matches}

    def get_vocab_json(self) -> str:
        """Return the raw JSON array text of saved vocabulary items."""
        if self.config.vocab_file.is_file():
            return self.config.vocab_file.read_text(encoding="utf-8")
        return "[]"

    def save_vocab_json(self, body_txt: str) -> None:
        """Validate and atomically persist the vocabulary JSON array."""
        trimmed = (body_txt or "").strip()
        if not trimmed.startswith("["):
            raise ValueError("Expected JSON array")
        parsed = json.loads(trimmed)
        if not isinstance(parsed, list):
            raise ValueError("Expected JSON array")
        with self._lock:
            atomic_write_text(self.config.vocab_file, trimmed)

    def get_audio_entry(self, raw_key: str) -> tuple[bytes, str] | None:
        """Read cached WAV or MP3 audio bytes and MIME type by key, or return None if absent."""
        key = safe_id(raw_key)
        candidates: list[tuple[str, str]]
        if key.lower().endswith(".mp3"):
            candidates = [(key, "audio/mpeg")]
        elif key.lower().endswith(".wav"):
            candidates = [(key, "audio/wav")]
        else:
            candidates = [(f"{key}.wav", "audio/wav"), (f"{key}.mp3", "audio/mpeg")]
        for fname, mime in candidates:
            ap = self.config.audio_dir / fname
            if ap.is_file():
                return ap.read_bytes(), mime
        return None

    def get_audio_bytes(self, raw_key: str) -> bytes | None:
        """Read cached WAV audio bytes by key, or return None if not cached."""
        entry = self.get_audio_entry(raw_key)
        return entry[0] if entry is not None else None

    def save_audio_bytes(self, raw_key: str, wav_bytes: bytes) -> None:
        """Validate minimum WAV header length and persist audio cache bytes."""
        if len(wav_bytes) < 44:
            raise ValueError("Audio payload too short")
        key = safe_id(raw_key)
        if not key.endswith(".wav"):
            key += ".wav"
        ap = self.config.audio_dir / key
        ap.write_bytes(wav_bytes)
