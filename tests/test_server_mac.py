#!/usr/bin/env python3
"""
Zero-dependency automated test suite for server_mac.py and shared frontend/project contracts.
Runs against isolated temporary data/ and pdfs/ directories without touching user files.
"""

import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
TEST_PORT = int(os.environ.get("AI_READER_TEST_PORT", "8769"))
INCLUDE_LIVE_AI = os.environ.get("AI_READER_TEST_LIVE_AI", "0") == "1"
BASE_URL = f"http://127.0.0.1:{TEST_PORT}"


def http_req(method: str, url: str, data: bytes = None, content_type: str = "", headers: dict = None):
    hdrs = dict(headers or {})
    if content_type:
        hdrs["Content-Type"] = content_type
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=15) as resp:
            raw = resp.read()
            return resp.status, dict(resp.headers), raw
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()


def make_synthetic_epub() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("mimetype", "application/epub+zip")
        zf.writestr(
            "META-INF/container.xml",
            '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        )
        zf.writestr(
            "OEBPS/content.opf",
            '<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/opf/2007" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Test Multilingual Reader Book</dc:title><dc:creator>QA Press</dc:creator><dc:language>en-GB</dc:language></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/><item id="c3" href="ch3.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine></package>',
        )
        zf.writestr(
            "OEBPS/ch1.xhtml",
            "<html><head><title>Chapter 1: Foundations</title></head><body><h1>Chapter 1: Foundations</h1><p>Modern reading tools combine structured text extraction with rapid contextual lookup for language learners.</p></body></html>",
        )
        zf.writestr(
            "OEBPS/ch2.xhtml",
            "<html><head><title>Chapter 2: Listening</title></head><body><h1>Chapter 2: Listening</h1><p>Active shadowing with automatic pause intervals reinforces natural prosody and rhythm.</p></body></html>",
        )
        zf.writestr(
            "OEBPS/ch3.xhtml",
            "<html><head><title>Chapter 3: Retention</title></head><body><h1>Chapter 3: Retention</h1><p>Spaced repetition cloze cards turn passive reading encounters into durable active vocabulary.</p></body></html>",
        )
    return buf.getvalue()


class StaticAndFrontendContractTests(unittest.TestCase):
    def test_tc003_posix_lf_line_endings(self):
        targets = [
            ROOT_DIR / "server_mac.py",
            ROOT_DIR / "tests" / "run-tests.sh",
            ROOT_DIR / "tests" / "test_server_mac.py",
            *(p for p in (ROOT_DIR / "scripts" / "macos").glob("*") if p.is_file()),
        ]
        for path in targets:
            self.assertNotIn(b"\r\n", path.read_bytes(), f"CRLF detected in {path}")

    def test_tc004_required_assets_exist(self):
        required = [
            "server.ps1",
            "server_mac.py",
            "README.md",
            "public/index.html",
            "public/styles.css",
            "public/app.js",
            "public/gemini.js",
            "public/pdf-helper.js",
            "public/audio-recorder.js",
            "public/sample-article.js",
            "public/vendor/pdf.min.js",
            "public/vendor/pdf.worker.min.js",
            "public/vendor/pdf-lib.min.js",
            "assets/ai-reader-icon.png",
            "assets/ai-reader.ico",
        ]
        for rel in required:
            p = ROOT_DIR / rel
            self.assertTrue(p.is_file() and p.stat().st_size > 0, f"Missing asset: {rel}")

    def test_tc005_no_hardcoded_workspace_paths(self):
        pat = re.compile(r"[a-zA-Z]:\\+workspace", re.IGNORECASE)
        for p in ROOT_DIR.rglob("*"):
            if not p.is_file():
                continue
            if any(part in (".git", "data", "pdfs", "assets", "vendor", "tests") for part in p.parts):
                continue
            if p.suffix.lower() not in (".ps1", ".py", ".sh", ".vbs", ".js", ".html", ".css", ".jxa"):
                continue
            txt = p.read_text(encoding="utf-8", errors="replace")
            self.assertIsNone(pat.search(txt), f"Hardcoded workspace path in {p}")

    def test_tc006_english_only_readme_and_js_comments(self):
        cjk = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
        readme = (ROOT_DIR / "README.md").read_text(encoding="utf-8")
        self.assertIsNone(cjk.search(readme), "CJK characters found in README.md")
        for js in (ROOT_DIR / "public").glob("*.js"):
            for i, line in enumerate(js.read_text(encoding="utf-8").splitlines(), 1):
                if line.strip().startswith("//"):
                    self.assertIsNone(cjk.search(line), f"CJK comment in {js.name}:{i}")

    def test_tc038_dom_id_contract(self):
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        app_js = (ROOT_DIR / "public" / "app.js").read_text(encoding="utf-8")
        known_ids = set(re.findall(r'\bid="([^"]+)"', html)) | set(re.findall(r'\bid="([^"]+)"', app_js))
        missing = [
            i for i in re.findall(r'document\.getElementById\("([^"]+)"\)', app_js)
            if i not in known_ids
        ]
        self.assertEqual(missing, [], f"Missing HTML IDs: {missing}")

    def test_tc039_no_blocking_pdf_vendor_scripts(self):
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        helper = (ROOT_DIR / "public" / "pdf-helper.js").read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"<script[^>]+/vendor/pdf", html))
        self.assertIn("ensurePdfJsLoaded", helper)
        self.assertIn("ensurePdfLibLoaded", helper)

    def test_tc045_study_modes_silent_by_default(self):
        app_js = (ROOT_DIR / "public" / "app.js").read_text(encoding="utf-8")
        self.assertRegex(
            app_js,
            r'SILENT_STUDY_MODES\s*=\s*new Set\(\["grammar",\s*"meaning",\s*"vocab"\]\)',
        )
        self.assertIn("!SILENT_STUDY_MODES.has(mode)", app_js)
        for m in re.finditer(r"submitTutorQuestion\(\{[\s\S]*?\}\)", app_js):
            call = m.group(0)
            if re.search(r'mode:\s*"(grammar|meaning|vocab)"', call) or "labels[mode]" in call:
                self.assertRegex(call, r"autoSpeak:\s*false", f"Missing autoSpeak: false in {call}")
        self.assertRegex(app_js, r"data-replay-idx[\s\S]*?speakSnippet\(msg\.spokenReply,\s*true(?:,\s*btn)?\)")

    def test_tc046_eye_friendly_themes_and_no_red_word_highlight(self):
        css = (ROOT_DIR / "public" / "styles.css").read_text(encoding="utf-8")
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        app_js = (ROOT_DIR / "public" / "app.js").read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"#e3120b|227,\s*18,\s*11", css, re.IGNORECASE))
        self.assertIn("body.sage-mode", css)
        self.assertIn("body.sepia-mode", css)
        self.assertIn("body.dark-mode", css)
        self.assertRegex(css, r"color-scheme:\s*dark")
        self.assertIn("--accent-solid:", css)
        self.assertIn("--seg-active-bg:", css)
        self.assertIn('data-theme-pick="sage"', html)
        self.assertIn('classList.toggle("sage-mode"', app_js)
        self.assertIsNone(re.search(r"activateKaraokeOnSentence|highlightKaraokeAtChar", app_js))
        self.assertIsNone(re.search(r"\.ed-karaoke-word\.speaking\s*\{[^}]*background:\s*var\(--econ-red\)", css))

    def test_tc047_ux_flow_polish_contracts(self):
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        app_js = (ROOT_DIR / "public" / "app.js").read_text(encoding="utf-8")
        gem_js = (ROOT_DIR / "public" / "gemini.js").read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"\b(?:window\.)?(?:prompt|confirm)\s*\(", app_js))
        self.assertIsNone(re.search(r'dblclick",\s*\(\)\s*=>\s*\{\s*playSentenceAt', app_js))
        for hook in (
            "openInlineSentenceNoteEditor",
            "deleteArticleWithUndo",
            "initPaneResizers",
            "AbortController",
            "data-jump-sent",
            "data-toggle-para-zh",
            "data-play-sent",
        ):
            self.assertIn(hook, app_js)
        for dom_id in (
            "continueReadingBar",
            "readerScrollProgressFill",
            "btnFollowSpeaking",
            "pdfSplitResizer",
            "tutorPaneResizer",
        ):
            self.assertIn(f'id="{dom_id}"', html)
        self.assertIn("AbortError", gem_js)

    def test_tc048_voice_oral_coaching_contract(self):
        win_srv = (ROOT_DIR / "server.ps1").read_text(encoding="utf-8")
        mac_srv = (ROOT_DIR / "server_mac.py").read_text(encoding="utf-8")
        gem_js = (ROOT_DIR / "public" / "gemini.js").read_text(encoding="utf-8")
        app_js = (ROOT_DIR / "public" / "app.js").read_text(encoding="utf-8")
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        for tok in (
            "speaking_feedback",
            "native_expression",
            "grammar_and_wording",
            "pronunciation_and_delivery",
        ):
            self.assertIn(tok, win_srv)
            self.assertIn(tok, mac_srv)
            self.assertIn(tok, gem_js)
        self.assertIn('id="chkVoiceOralCoach"', html)
        self.assertIn("oral-coach-card", app_js)
        self.assertIn("data-speak-oral-idx", app_js)

    def test_tc050_bookshelf_management_contracts(self):
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        app_js = (ROOT_DIR / "public" / "app.js").read_text(encoding="utf-8")
        css = (ROOT_DIR / "public" / "styles.css").read_text(encoding="utf-8")
        for dom_id in (
            "btnDimCategory",
            "btnDimIssue",
            "btnLayoutList",
            "issueQuickActions",
            "btnToggleBatchMode",
            "batchActionBar",
            "btnBatchMerge",
            "btnBatchEditMeta",
            "quickPeekModal",
            "batchEditModal",
            "inputEditTitle",
            "inputEditIssueTitle",
            "btnToggleCurrentStar",
            "btnToggleCurrentArchive",
        ):
            self.assertIn(f'id="{dom_id}"', html)
        for fn in (
            "batchPatchArticles",
            "mergeSelectedArticles",
            "openQuickPeekModal",
            "openBatchEditModal",
            "batchDeleteArticlesWithUndo",
            "batchExportMarkdown",
            "findExistingDuplicateArticle",
        ):
            self.assertIn(fn, app_js)
        for cls_sel in (".shelf-list-wrap", ".batch-action-bar", ".quick-peek-modal", ".star-toggle-btn"):
            self.assertIn(cls_sel, css)
        self.assertIsNone(re.search(r"\b(?:window\.)?(?:prompt|confirm)\s*\(", app_js))


class ServerMacApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_root = Path(tempfile.mkdtemp(prefix="ai_reader_mac_test_"))
        cls.data_dir = cls.temp_root / "data"
        cls.pdfs_dir = cls.temp_root / "pdfs"
        cls.data_dir.mkdir(parents=True, exist_ok=True)
        cls.pdfs_dir.mkdir(parents=True, exist_ok=True)
        cls.proc = subprocess.Popen(
            [
                sys.executable,
                str(ROOT_DIR / "server_mac.py"),
                "--port",
                str(TEST_PORT),
                "--data-dir",
                str(cls.data_dir),
                "--pdfs-dir",
                str(cls.pdfs_dir),
            ],
            cwd=str(ROOT_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        deadline = time.monotonic() + 8.0
        ready = False
        while time.monotonic() < deadline:
            try:
                status, _, body = http_req("GET", f"{BASE_URL}/api/health")
                if status == 200 and json.loads(body.decode("utf-8")).get("ok") is True:
                    ready = True
                    break
            except Exception:
                time.sleep(0.05)
        if not ready:
            cls.tearDownClass()
            raise RuntimeError("server_mac.py failed to start in time")

    @classmethod
    def tearDownClass(cls):
        try:
            http_req("POST", f"{BASE_URL}/api/shutdown")
        except Exception:
            pass
        if getattr(cls, "proc", None):
            try:
                cls.proc.wait(timeout=4)
            except Exception:
                cls.proc.kill()
        if getattr(cls, "temp_root", None) and cls.temp_root.exists():
            shutil.rmtree(cls.temp_root, ignore_errors=True)

    def test_tc007_health_and_static_caching(self):
        st, hdrs, body = http_req("GET", f"{BASE_URL}/api/health")
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(body.decode("utf-8"))["ok"])

        st, hdrs, _ = http_req("GET", f"{BASE_URL}/app.js")
        self.assertEqual(st, 200)
        etag = hdrs.get("ETag")
        self.assertTrue(etag)
        st304, _, body304 = http_req("GET", f"{BASE_URL}/app.js", headers={"If-None-Match": etag})
        self.assertEqual(st304, 304)
        self.assertEqual(len(body304), 0)

        st_v, hdrs_v, _ = http_req("GET", f"{BASE_URL}/vendor/pdf.min.js")
        self.assertEqual(st_v, 200)
        self.assertIn("immutable", hdrs_v.get("Cache-Control", ""))

    def test_tc011_to_tc014_security_and_validation(self):
        st_tr, _, body_tr = http_req("GET", f"{BASE_URL}/%2e%2e/server_mac.py")
        self.assertIn(st_tr, (400, 403, 404))
        self.assertNotIn(b"ThreadingHTTPServer", body_tr)

        for bad_url in (
            f"http://127.0.0.1:{TEST_PORT}/api/health",
            "http://169.254.169.254/latest/meta-data/",
            "http://192.168.1.1/",
            "file:///etc/passwd",
        ):
            st_u, _, _ = http_req(
                "POST",
                f"{BASE_URL}/api/fetch-url",
                json.dumps({"url": bad_url}).encode("utf-8"),
                "application/json",
            )
            self.assertEqual(st_u, 400, f"SSRF not blocked for {bad_url}")

        st_a, _, _ = http_req("POST", f"{BASE_URL}/api/articles/bad", b"not-json", "application/json")
        self.assertEqual(st_a, 400)
        st_v, _, _ = http_req("POST", f"{BASE_URL}/api/vocab", b'{"bad":1}', "application/json")
        self.assertEqual(st_v, 400)

    def test_tc015_to_tc023_articles_index_vocab_audio(self):
        article = {
            "id": "art_mac_1",
            "lang": "ja-JP",
            "category": "Culture",
            "title": "静かな技術革新 · Écologie",
            "summary_zh": "多语种测试摘要",
            "difficulty": 4,
            "tags": ["Japanese", "Culture"],
            "studyStatus": "unread",
            "paragraphs": [{"sentences": [{"en": "精密なものづくり。", "zh": "精密制造。"}]}],
            "vocabulary": [{"word": "ものづくり", "meaning_zh": "制造"}],
            "chatHistory": [{"role": "user", "text": "Q"}, {"role": "assistant", "text": "A"}],
        }
        st, _, _ = http_req(
            "POST",
            f"{BASE_URL}/api/articles/art_mac_1",
            json.dumps(article, ensure_ascii=False).encode("utf-8"),
            "application/json",
        )
        self.assertEqual(st, 200)

        st, _, sum_body = http_req("GET", f"{BASE_URL}/api/articles?summary=1")
        self.assertEqual(st, 200)
        items = json.loads(sum_body.decode("utf-8"))
        self.assertEqual(len(items), 1)
        self.assertTrue(items[0]["_isSummary"])
        self.assertEqual(items[0]["_sentCount"], 1)
        self.assertEqual(items[0]["noteCount"], 1)
        self.assertNotIn("paragraphs", items[0])

        wav_bytes = b"RIFF____WAVEfmt " + b"A" * 48
        st_w, _, _ = http_req("POST", f"{BASE_URL}/api/audio/art_mac_1_s0.wav", wav_bytes, "audio/wav")
        self.assertEqual(st_w, 200)
        st_d, _, _ = http_req("DELETE", f"{BASE_URL}/api/articles/art_mac_1")
        self.assertEqual(st_d, 200)
        st_gone, _, _ = http_req("GET", f"{BASE_URL}/api/audio/art_mac_1_s0.wav")
        self.assertEqual(st_gone, 404)

    def test_tc049_batch_patch_delete_and_v2_summary(self):
        for idx in (1, 2):
            art = {
                "id": f"mac_batch_{idx}",
                "lang": "en-GB",
                "category": "Briefing",
                "issueTitle": "Old Issue",
                "title": f"Batch Part {idx}",
                "tags": ["OldTag", "KeepTag"],
                "paragraphs": [
                    {"sentences": [{"en": f"Opening sentence {idx}.", "zh": f"Opening zh {idx}."}]}
                ],
            }
            st, _, _ = http_req(
                "POST",
                f"{BASE_URL}/api/articles/mac_batch_{idx}",
                json.dumps(art).encode("utf-8"),
                "application/json",
            )
            self.assertEqual(st, 200)

        wav_bytes = b"RIFF____WAVEfmt " + b"B" * 48
        st_w, _, _ = http_req("POST", f"{BASE_URL}/api/audio/mac_batch_2_s0.wav", wav_bytes, "audio/wav")
        self.assertEqual(st_w, 200)

        patch_payload = {
            "action": "patch",
            "ids": ["mac_batch_1", "mac_batch_2"],
            "patch": {
                "starred": True,
                "archived": True,
                "issueTitle": "Anthology 2026",
                "addTags": ["Priority"],
                "removeTags": ["OldTag"],
            },
        }
        st_p, _, p_body = http_req(
            "POST",
            f"{BASE_URL}/api/articles/batch",
            json.dumps(patch_payload).encode("utf-8"),
            "application/json",
        )
        self.assertEqual(st_p, 200)
        self.assertEqual(json.loads(p_body.decode("utf-8"))["updated"], 2)

        _, _, sum_body = http_req("GET", f"{BASE_URL}/api/articles?summary=1")
        s1 = next(x for x in json.loads(sum_body.decode("utf-8")) if x["id"] == "mac_batch_1")
        self.assertTrue(s1["starred"])
        self.assertTrue(s1["archived"])
        self.assertEqual(s1["issueTitle"], "Anthology 2026")
        self.assertIn("Priority", s1["tags"])
        self.assertNotIn("OldTag", s1["tags"])
        self.assertIn("Opening sentence 1.", s1["firstPreviewEn"])

        del_payload = {"action": "delete", "ids": ["mac_batch_1", "mac_batch_2"]}
        st_d, _, d_body = http_req(
            "POST",
            f"{BASE_URL}/api/articles/batch",
            json.dumps(del_payload).encode("utf-8"),
            "application/json",
        )
        self.assertEqual(st_d, 200)
        self.assertEqual(json.loads(d_body.decode("utf-8"))["deleted"], 2)
        self.assertEqual(http_req("GET", f"{BASE_URL}/api/articles/mac_batch_1")[0], 404)
        self.assertEqual(http_req("GET", f"{BASE_URL}/api/audio/mac_batch_2_s0.wav")[0], 404)

    def test_tc024_to_tc028_pdf_and_epub(self):
        pdf_bytes = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
        st_p, _, _ = http_req("POST", f"{BASE_URL}/api/pdfs/Sample.pdf", pdf_bytes, "application/pdf")
        self.assertEqual(st_p, 200)
        st_dl, _, dl_bytes = http_req("GET", f"{BASE_URL}/api/pdfs/Sample.pdf")
        self.assertEqual(st_dl, 200)
        self.assertEqual(dl_bytes, pdf_bytes)

        st_bad_pdf, _, _ = http_req("POST", f"{BASE_URL}/api/pdfs/fake.pdf", b"not a pdf" * 8, "application/pdf")
        self.assertEqual(st_bad_pdf, 400)

        st_ep, _, ep_body = http_req("POST", f"{BASE_URL}/api/parse-epub", make_synthetic_epub(), "application/epub+zip")
        self.assertEqual(st_ep, 200)
        ep = json.loads(ep_body.decode("utf-8"))
        self.assertTrue(ep["ok"])
        self.assertEqual(len(ep["chapters"]), 3)

        st_bad_ep, _, _ = http_req("POST", f"{BASE_URL}/api/parse-epub", b"X" * 128, "application/epub+zip")
        self.assertEqual(st_bad_ep, 400)

    def test_tc030_to_tc032_heartbeat_and_autoshutdown(self):
        _, _, b1 = http_req("POST", f"{BASE_URL}/api/client/ping?clientId=t1")
        self.assertEqual(json.loads(b1.decode("utf-8"))["activeClients"], 1)
        _, _, b2 = http_req("POST", f"{BASE_URL}/api/client/leave?clientId=t1")
        self.assertEqual(json.loads(b2.decode("utf-8"))["activeClients"], 0)

        auto_port = TEST_PORT + 1
        auto_dir = self.temp_root / "auto_data"
        auto_dir.mkdir(parents=True, exist_ok=True)
        p = subprocess.Popen(
            [
                sys.executable,
                str(ROOT_DIR / "server_mac.py"),
                "--port",
                str(auto_port),
                "--auto-shutdown",
                "--idle-grace-seconds",
                "2",
                "--data-dir",
                str(auto_dir),
            ],
            cwd=str(ROOT_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            for _ in range(80):
                try:
                    st, _, _ = http_req("GET", f"http://127.0.0.1:{auto_port}/api/health")
                    if st == 200:
                        break
                except Exception:
                    time.sleep(0.05)
            http_req("POST", f"http://127.0.0.1:{auto_port}/api/client/ping?clientId=sole")
            http_req("POST", f"http://127.0.0.1:{auto_port}/api/client/leave?clientId=sole")
            p.wait(timeout=7)
            self.assertFalse((auto_dir / "server.pid").exists())
        finally:
            if p.poll() is None:
                p.kill()

    @unittest.skipUnless(INCLUDE_LIVE_AI, "Set --live-ai to run live Antigravity AI integration tests")
    def test_tc034_to_tc036_live_ai(self):
        st, _, body = http_req("GET", f"{BASE_URL}/api/antigravity/status")
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(body.decode("utf-8"))["available"])

        req_payload = {
            "taskType": "lookup_word",
            "model": "gemini-helium-medium",
            "word": "bottleneck",
            "sentence": "Modern teams face a similar bottleneck today.",
            "lang": "en-GB",
        }
        st, _, s_body = http_req(
            "POST",
            f"{BASE_URL}/api/antigravity/start",
            json.dumps(req_payload).encode("utf-8"),
            "application/json",
        )
        self.assertEqual(st, 200)
        job_id = json.loads(s_body.decode("utf-8"))["jobId"]
        deadline = time.monotonic() + 45.0
        result = None
        while time.monotonic() < deadline:
            time.sleep(0.22)
            _, _, p_body = http_req("GET", f"{BASE_URL}/api/antigravity/poll/{job_id}")
            po = json.loads(p_body.decode("utf-8"))
            if po.get("done"):
                result = po
                break
        self.assertIsNotNone(result)
        self.assertTrue(result.get("ok"))
        self.assertTrue(result.get("result", {}).get("meaning_zh"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
