#!/usr/bin/env python3
"""
Unified cross-platform automated test suite for AI Reading Companion (Windows & macOS/POSIX).
Runs against isolated temporary data/ and pdfs/ directories without touching user files.
"""

from __future__ import annotations

import importlib
import io
import json
import os
import py_compile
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
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

TEST_PORT = int(os.environ.get("AI_READER_TEST_PORT", "8769"))
INCLUDE_LIVE_AI = os.environ.get("AI_READER_TEST_LIVE_AI", "0") == "1"
BASE_URL = f"http://127.0.0.1:{TEST_PORT}"


def http_req(
    method: str,
    url: str,
    data: bytes | None = None,
    content_type: str = "",
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """Perform a proxy-bypassed HTTP request to localhost/127.0.0.1."""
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
    """Build a valid 3-chapter synthetic EPUB ZIP archive in memory."""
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


def read_all_frontend_app_js() -> str:
    """Concatenate public/app.js and all native ES modules under public/modules/."""
    files = [ROOT_DIR / "public" / "app.js"] + sorted((ROOT_DIR / "public" / "modules").glob("*.js"))
    return "\n".join(f.read_text(encoding="utf-8") for f in files)


def read_all_frontend_css() -> str:
    """Concatenate public/styles.css and all domain stylesheets under public/css/."""
    files = [ROOT_DIR / "public" / "styles.css"] + sorted((ROOT_DIR / "public" / "css").glob("*.css"))
    return "\n".join(f.read_text(encoding="utf-8") for f in files)


class StaticAndArchitectureContractTests(unittest.TestCase):
    """Suites 1 & 7: Static integrity, modularity, frontend/backend contracts, and portable helpers."""

    def test_tc003_posix_lf_line_endings(self) -> None:
        targets = [
            ROOT_DIR / "server.py",
            ROOT_DIR / "server_mac.py",
            ROOT_DIR / "scripts" / "generate-tauri-icons.py",
            ROOT_DIR / ".github" / "workflows" / "release-desktop.yml",
            ROOT_DIR / "tests" / "run-tests.sh",
            ROOT_DIR / "tests" / "test_backend.py",
            ROOT_DIR / "src-tauri" / "Cargo.toml",
            ROOT_DIR / "src-tauri" / "build.rs",
            *sorted((ROOT_DIR / "src-tauri" / "src").glob("*.rs")),
            *sorted((ROOT_DIR / "backend").glob("*.py")),
            *(p for p in (ROOT_DIR / "scripts" / "macos").glob("*") if p.is_file()),
        ]
        for path in targets:
            self.assertNotIn(b"\r\n", path.read_bytes(), f"CRLF detected in {path}")

    def test_tc004_required_assets_exist(self) -> None:
        required = [
            "server.py",
            "server_mac.py",
            "README.md",
            "backend/__init__.py",
            "backend/config.py",
            "backend/utils.py",
            "backend/lifecycle.py",
            "backend/storage.py",
            "backend/backup.py",
            "backend/importers.py",
            "backend/tts_local.py",
            "backend/edge_tts_drm.py",
            "backend/edge_tts_client.py",
            "backend/agy_prompts.py",
            "backend/agy_worker.py",
            "backend/agy_engine.py",
            "backend/http_context.py",
            "backend/http_handler.py",
            "scripts/ensure-python-win.ps1",
            "scripts/manage-reader.ps1",
            "scripts/launch-hidden.vbs",
            "scripts/generate-tauri-icons.py",
            "scripts/build-desktop-win.ps1",
            ".github/workflows/release-desktop.yml",
            "scripts/windows/render-pdf.ps1",
            "scripts/windows/local-tts.ps1",
            "scripts/macos/manage-reader.sh",
            "scripts/macos/build-desktop.sh",
            "scripts/macos/render-pdf.jxa",
            "src-tauri/Cargo.toml",
            "src-tauri/build.rs",
            "src-tauri/tauri.conf.json",
            "src-tauri/Info.plist",
            "src-tauri/capabilities/default.json",
            "src-tauri/src/main.rs",
            "src-tauri/src/sidecar.rs",
            "src-tauri/icons/32x32.png",
            "src-tauri/icons/128x128.png",
            "src-tauri/icons/128x128@2x.png",
            "src-tauri/icons/icon.png",
            "src-tauri/icons/icon.ico",
            "src-tauri/icons/icon.icns",
            "public/desktop-boot/index.html",
            "public/index.html",
            "public/styles.css",
            "public/app.js",
            "public/gemini.js",
            "public/pdf-helper.js",
            "public/audio-recorder.js",
            "public/sample-article.js",
            "public/modules/state.js",
            "public/modules/utils.js",
            "public/modules/bookshelf.js",
            "public/modules/vocab-srs.js",
            "public/modules/reader-audio.js",
            "public/modules/tutor-practice.js",
            "public/modules/importer-backup.js",
            "public/css/bookshelf.css",
            "public/css/reader-tutor.css",
            "public/css/modals.css",
            "public/vendor/pdf.min.js",
            "public/vendor/pdf.worker.min.js",
            "public/vendor/pdf-lib.min.js",
            "assets/ai-reader-icon.png",
            "assets/ai-reader.ico",
        ]
        for rel in required:
            p = ROOT_DIR / rel
            self.assertTrue(p.is_file() and p.stat().st_size > 0, f"Missing or empty asset: {rel}")

    def test_tc005_no_hardcoded_workspace_paths(self) -> None:
        pat = re.compile(r"[a-zA-Z]:\\+workspace", re.IGNORECASE)
        skip_parts = {".git", ".runtime", "__pycache__", "data", "pdfs", "assets", "vendor", "tests", "target"}
        for p in ROOT_DIR.rglob("*"):
            if not p.is_file() or any(part in skip_parts for part in p.parts):
                continue
            if p.suffix.lower() not in (".ps1", ".py", ".sh", ".vbs", ".js", ".html", ".css", ".jxa", ".rs", ".toml"):
                continue
            txt = p.read_text(encoding="utf-8", errors="replace")
            self.assertIsNone(pat.search(txt), f"Hardcoded workspace path in {p}")

    def test_tc006_english_only_docs_and_code_comments(self) -> None:
        cjk = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
        for doc in (ROOT_DIR / "README.md", ROOT_DIR / "tests" / "TEST_CASES.md"):
            self.assertIsNone(cjk.search(doc.read_text(encoding="utf-8")), f"CJK found in {doc.name}")

        for js in (ROOT_DIR / "public").rglob("*.js"):
            if "vendor" in js.parts:
                continue
            for idx, line in enumerate(js.read_text(encoding="utf-8").splitlines(), 1):
                if line.strip().startswith("//"):
                    self.assertIsNone(cjk.search(line), f"CJK comment in {js.name}:{idx}")

        for rs in sorted((ROOT_DIR / "src-tauri" / "src").glob("*.rs")):
            for idx, line in enumerate(rs.read_text(encoding="utf-8").splitlines(), 1):
                if line.strip().startswith("//"):
                    self.assertIsNone(cjk.search(line), f"CJK comment in {rs.name}:{idx}")

        py_targets = [
            ROOT_DIR / "server.py",
            ROOT_DIR / "server_mac.py",
            ROOT_DIR / "scripts" / "generate-tauri-icons.py",
            *sorted((ROOT_DIR / "backend").glob("*.py")),
        ]
        for pyf in py_targets:
            for idx, line in enumerate(pyf.read_text(encoding="utf-8").splitlines(), 1):
                if line.strip().startswith("#"):
                    self.assertIsNone(cjk.search(line), f"CJK comment in {pyf.name}:{idx}")

    def test_tc038_dom_id_contract(self) -> None:
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        app_js = read_all_frontend_app_js()
        known_ids = set(re.findall(r'\bid="([^"]+)"', html)) | set(re.findall(r'\bid="([^"]+)"', app_js))
        missing = [
            i for i in re.findall(r'document\.getElementById\("([^"]+)"\)', app_js)
            if i not in known_ids
        ]
        self.assertEqual(missing, [], f"Missing HTML IDs: {missing}")

    def test_tc039_no_blocking_pdf_vendor_scripts(self) -> None:
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        helper = (ROOT_DIR / "public" / "pdf-helper.js").read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"<script[^>]+/vendor/pdf", html))
        self.assertIn("ensurePdfJsLoaded", helper)
        self.assertIn("ensurePdfLibLoaded", helper)

    def test_tc045_study_modes_silent_by_default(self) -> None:
        app_js = read_all_frontend_app_js()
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

    def test_tc046_eye_friendly_themes_and_no_red_word_highlight(self) -> None:
        css = read_all_frontend_css()
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        app_js = read_all_frontend_app_js()
        self.assertIsNone(re.search(r"#e3120b|227,\s*18,\s*11", css, re.IGNORECASE))
        for tok in ("body.sage-mode", "body.sepia-mode", "body.dark-mode", "--accent-solid:", "--seg-active-bg:"):
            self.assertIn(tok, css)
        self.assertRegex(css, r"color-scheme:\s*dark")
        self.assertIn('data-theme-pick="sage"', html)
        self.assertIn('classList.toggle("sage-mode"', app_js)
        self.assertIsNone(re.search(r"activateKaraokeOnSentence|highlightKaraokeAtChar", app_js))
        self.assertIsNone(re.search(r"\.ed-karaoke-word\.speaking\s*\{[^}]*background:\s*var\(--econ-red\)", css))

    def test_tc047_ux_flow_polish_contracts(self) -> None:
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        app_js = read_all_frontend_app_js()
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

    def test_tc048_voice_oral_coaching_contract(self) -> None:
        prompts_py = (ROOT_DIR / "backend" / "agy_prompts.py").read_text(encoding="utf-8")
        gem_js = (ROOT_DIR / "public" / "gemini.js").read_text(encoding="utf-8")
        app_js = read_all_frontend_app_js()
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        for tok in (
            "speaking_feedback",
            "native_expression",
            "grammar_and_wording",
            "pronunciation_and_delivery",
        ):
            self.assertIn(tok, prompts_py)
            self.assertIn(tok, gem_js)
        self.assertIn('id="chkVoiceOralCoach"', html)
        self.assertIn("oral-coach-card", app_js)
        self.assertIn("data-speak-oral-idx", app_js)

    def test_tc050_bookshelf_management_contracts(self) -> None:
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        app_js = read_all_frontend_app_js()
        css = read_all_frontend_css()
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

    def test_tc053_esm_and_css_modular_linker_contract(self) -> None:
        html = (ROOT_DIR / "public" / "index.html").read_text(encoding="utf-8")
        self.assertRegex(html, r'<script\s+type="module"\s+src="/app\.js"')
        for sheet in ("/styles.css", "/css/bookshelf.css", "/css/reader-tutor.css", "/css/modals.css"):
            self.assertIn(f'href="{sheet}"', html)

        all_js = read_all_frontend_app_js()
        self.assertNotIn("hydrateFullSearchIndexInBackground", all_js)
        for fn in ("triggerServerFullTextSearch", "exportLibraryBackupZip", "importLibraryBackupZip"):
            self.assertIn(fn, all_js)

        mod_files = [ROOT_DIR / "public" / "app.js"] + sorted((ROOT_DIR / "public" / "modules").glob("*.js"))
        exports_by_file: dict[Path, set[str]] = {}
        decls_by_file: dict[Path, set[str]] = {}
        imports_by_file: dict[Path, list[tuple[Path, list[str]]]] = {}
        all_symbols: set[str] = set()

        for mf in mod_files:
            full = mf.resolve()
            raw = full.read_text(encoding="utf-8")
            self.assertLessEqual(len(raw.splitlines()), 2200, f"{mf.name} exceeds 2200-line budget")
            exp_set: set[str] = set()
            decl_set: set[str] = set()
            imp_list: list[tuple[Path, list[str]]] = []
            for m in re.finditer(r"^export\s+(?:async\s+function|function|const|let)\s+([a-zA-Z0-9_]+)", raw, re.M):
                sym = m.group(1)
                exp_set.add(sym)
                decl_set.add(sym)
                all_symbols.add(sym)
            for m in re.finditer(r"^(?:async\s+function|function|const|let)\s+([a-zA-Z0-9_]+)", raw, re.M):
                sym = m.group(1)
                decl_set.add(sym)
                all_symbols.add(sym)
            for m in re.finditer(r'import\s*\{([\s\S]*?)\}\s*from\s*"([^"]+)"', raw):
                names = [tok.strip() for tok in m.group(1).split(",") if tok.strip()]
                target = (full.parent / m.group(2)).resolve()
                imp_list.append((target, names))
            exports_by_file[full] = exp_set
            decls_by_file[full] = decl_set
            imports_by_file[full] = imp_list

        for mf in mod_files:
            full = mf.resolve()
            imported_here: set[str] = set()
            for target, names in imports_by_file[full]:
                self.assertIn(target, exports_by_file, f"[{mf.name}] missing import target {target}")
                for nm in names:
                    imported_here.add(nm)
                    self.assertIn(nm, exports_by_file[target], f"[{mf.name}] '{nm}' not exported by {target.name}")
            body = re.sub(r'import\s*\{[\s\S]*?\}\s*from\s*"[^"]+";?', "", full.read_text(encoding="utf-8"))
            body = re.sub(r"(?m)^\s*//.*$", "", body)
            for sym in all_symbols:
                if sym in decls_by_file[full] or sym in imported_here:
                    continue
                self.assertIsNone(
                    re.search(rf"(?<![\.\w]){re.escape(sym)}\b(?!\s*:)", body),
                    f"[{mf.name}] unimported project symbol '{sym}'",
                )

    def test_tc054_modular_python_backend_architecture(self) -> None:
        self.assertFalse((ROOT_DIR / "server.ps1").exists(), "Legacy server.ps1 should be retired")
        py_files = [ROOT_DIR / "server.py", ROOT_DIR / "server_mac.py"] + sorted((ROOT_DIR / "backend").glob("*.py"))
        for pf in py_files:
            py_compile.compile(str(pf), doraise=True)
            txt = pf.read_text(encoding="utf-8")
            self.assertIn("from __future__ import annotations", txt, f"{pf.name} missing future annotations")
            self.assertLessEqual(len(txt.splitlines()), 500, f"{pf.name} exceeds 500-line budget")

        for mod_name in (
            "backend",
            "backend.config",
            "backend.utils",
            "backend.lifecycle",
            "backend.storage",
            "backend.backup",
            "backend.importers",
            "backend.tts_local",
            "backend.edge_tts_drm",
            "backend.edge_tts_client",
            "backend.agy_prompts",
            "backend.agy_worker",
            "backend.agy_engine",
            "backend.http_context",
            "backend.http_handler",
            "server",
        ):
            importlib.import_module(mod_name)

        from backend.config import AppConfig
        from backend.http_handler import AppContext

        with tempfile.TemporaryDirectory(prefix="ai_reader_ctx_test_") as td:
            cfg = AppConfig.from_args(ROOT_DIR, port=0, data_dir=str(Path(td) / "d"), pdfs_dir=str(Path(td) / "p"))
            ctx = AppContext.create(cfg)
            self.assertTrue(ctx.config.vocab_file.is_file())
            self.assertEqual(ctx.backup.get_stats()["articleCount"], 0)

    @unittest.skipUnless(sys.platform == "win32", "Windows-only portable runtime and native helper tests")
    def test_tc055_windows_portable_runtime_and_helpers(self) -> None:
        proc = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(ROOT_DIR / "scripts" / "ensure-python-win.ps1"),
                "-PrintPathOnly",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        resolved = Path((proc.stdout or "").strip().splitlines()[-1].strip())
        self.assertTrue(resolved.is_file(), f"Resolved Python missing: {resolved}")

        pth = resolved.parent / "python312._pth"
        if pth.is_file():
            self.assertIn(r"..\..", pth.read_text(encoding="utf-8"))

        from backend.config import AppConfig
        from backend.tts_local import LocalTtsService

        cfg = AppConfig.from_args(ROOT_DIR)
        tts = LocalTtsService(cfg)
        try:
            wav = tts.synthesize_wav("Hello world.", "en-GB")
        finally:
            tts.shutdown()
        self.assertTrue(len(wav) > 100 and wav.startswith(b"RIFF"), "Windows local TTS did not produce valid RIFF WAV")

    def test_tc058_tauri_desktop_architecture_and_live_smoke(self) -> None:
        tauri_conf = json.loads((ROOT_DIR / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
        self.assertEqual(tauri_conf["productName"], "AI Reader")
        self.assertEqual(tauri_conf["build"]["frontendDist"], "../public/desktop-boot")

        cargo_txt = (ROOT_DIR / "src-tauri" / "Cargo.toml").read_text(encoding="utf-8")
        self.assertIn("tray-icon", cargo_txt)
        self.assertIn("image-png", cargo_txt)

        plist_txt = (ROOT_DIR / "src-tauri" / "Info.plist").read_text(encoding="utf-8")
        self.assertIn("NSMicrophoneUsageDescription", plist_txt)

        icon_png = (ROOT_DIR / "src-tauri" / "icons" / "icon.png").read_bytes()
        self.assertTrue(icon_png.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual((icon_png[24], icon_png[25]), (8, 6), "Tauri icon.png must be 8-bit RGBA (color_type=6)")

        icon_icns = (ROOT_DIR / "src-tauri" / "icons" / "icon.icns").read_bytes()
        self.assertTrue(icon_icns.startswith(b"icns"))

        # Verify P0 desktop download handler, single-instance guard, sidecar PID check, and macOS bundle staging
        main_rs = (ROOT_DIR / "src-tauri" / "src" / "main.rs").read_text(encoding="utf-8")
        sidecar_rs = (ROOT_DIR / "src-tauri" / "src" / "sidecar.rs").read_text(encoding="utf-8")
        mac_build_sh = (ROOT_DIR / "scripts" / "macos" / "build-desktop.sh").read_text(encoding="utf-8")
        self.assertIn(".on_download(", main_rs)
        self.assertIn("desktop-instance.port", main_rs)
        self.assertIn("owned_pid", sidecar_rs)
        self.assertIn("probe_health(self.port) == Some(self.owned_pid)", sidecar_rs)
        self.assertIn("Contents/Resources/server.py", mac_build_sh)
        self.assertIn("DMG_STAGE", mac_build_sh)
        self.assertIn("ln -s /Applications", mac_build_sh)

        # Verify frontend P0 TDZ fix (importSignal declared before use) and deferred blob revocation
        imp_js = (ROOT_DIR / "public" / "modules" / "importer-backup.js").read_text(encoding="utf-8")
        self.assertLess(
            imp_js.index("const importSignal = state.activeImportAbortCtrl.signal;"),
            imp_js.index("signal: importSignal"),
            "importSignal must be declared before warmAntigravityWorkers references it",
        )
        utils_js = (ROOT_DIR / "public" / "modules" / "utils.js").read_text(encoding="utf-8")
        self.assertIn("setTimeout(() => URL.revokeObjectURL(url)", utils_js)

        if sys.platform == "win32":
            desktop_exe = ROOT_DIR / ".runtime" / "desktop" / "AI Reader.exe"
            self.assertTrue(
                desktop_exe.is_file() and desktop_exe.stat().st_size > 2_000_000,
                f"Expected compiled Windows desktop app binary at {desktop_exe}",
            )
            with tempfile.TemporaryDirectory(prefix="ai_reader_desktop_smoke_") as td:
                td_path = Path(td)
                smoke_data = td_path / "data"
                smoke_pdfs = td_path / "pdfs"
                receipt_file = td_path / "smoke_receipt.json"
                env = os.environ.copy()
                env.update(
                    {
                        "AI_READER_DESKTOP_SMOKE_TEST": "1",
                        "AI_READER_FORCE_NEW_SIDECAR": "1",
                        "AI_READER_ROOT": str(ROOT_DIR),
                        "AI_READER_DATA_DIR": str(smoke_data),
                        "AI_READER_PDFS_DIR": str(smoke_pdfs),
                        "AI_READER_SMOKE_OUT": str(receipt_file),
                    }
                )
                proc = subprocess.run([str(desktop_exe)], cwd=str(ROOT_DIR), env=env, timeout=25)
                self.assertEqual(proc.returncode, 0, f"Desktop app smoke test exited with code {proc.returncode}")
                self.assertTrue(receipt_file.is_file(), "Desktop smoke test did not write receipt JSON")
                receipt = json.loads(receipt_file.read_text(encoding="utf-8"))
                self.assertTrue(receipt.get("ok"), f"Desktop smoke test failed: {receipt}")
                sidecar_pid = int(receipt.get("sidecarPid") or 0)
                self.assertGreater(sidecar_pid, 0)
                self.assertTrue(receipt.get("ownedSidecar"))

                # Verify the spawned Python sidecar terminated cleanly with zero stray processes
                deadline = time.monotonic() + 2.5
                still_alive = True
                while time.monotonic() < deadline:
                    chk = subprocess.run(
                        ["tasklist", "/FI", f"PID eq {sidecar_pid}", "/NH"],
                        capture_output=True,
                        text=True,
                        timeout=5,
                    )
                    if str(sidecar_pid) not in (chk.stdout or ""):
                        still_alive = False
                        break
                    time.sleep(0.1)
                self.assertFalse(still_alive, f"Desktop sidecar PID {sidecar_pid} leaked after app exit")


class UnifiedServerApiTests(unittest.TestCase):
    """Suites 2-6: Live HTTP contract tests against isolated temporary data/ and pdfs/ directories."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.temp_root = Path(tempfile.mkdtemp(prefix="ai_reader_backend_test_"))
        cls.data_dir = cls.temp_root / "data"
        cls.pdfs_dir = cls.temp_root / "pdfs"
        cls.data_dir.mkdir(parents=True, exist_ok=True)
        cls.pdfs_dir.mkdir(parents=True, exist_ok=True)
        cls.boot_started = time.monotonic()
        cls.proc = subprocess.Popen(
            [
                sys.executable,
                str(ROOT_DIR / "server.py"),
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
                    cls.boot_elapsed = time.monotonic() - cls.boot_started
                    break
            except Exception:
                time.sleep(0.05)
        if not ready:
            cls.tearDownClass()
            raise RuntimeError("server.py failed to start in time")

    @classmethod
    def tearDownClass(cls) -> None:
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

    def test_tc007_to_tc010_health_static_etag_and_immutable_cache(self) -> None:
        self.assertLess(self.boot_elapsed, 4.0, f"Cold boot too slow: {self.boot_elapsed:.2f}s")
        st, _, body = http_req("GET", f"{BASE_URL}/api/health")
        self.assertEqual(st, 200)
        health = json.loads(body.decode("utf-8"))
        self.assertTrue(health["ok"])
        self.assertEqual(health["port"], TEST_PORT)

        st_loc, _, _ = http_req("GET", f"http://localhost:{TEST_PORT}/api/health")
        self.assertEqual(st_loc, 200)

        st_idx, hdr_idx, idx_body = http_req("GET", f"{BASE_URL}/")
        self.assertEqual(st_idx, 200)
        self.assertIn("text/html", hdr_idx.get("Content-Type", ""))
        self.assertIn(b"AI Reading Companion", idx_body)

        st_js, hdr_js, _ = http_req("GET", f"{BASE_URL}/app.js")
        self.assertEqual(st_js, 200)
        etag = hdr_js.get("ETag")
        self.assertTrue(etag)
        st304, _, body304 = http_req("GET", f"{BASE_URL}/app.js", headers={"If-None-Match": etag})
        self.assertEqual(st304, 304)
        self.assertEqual(len(body304), 0)

        st_v, hdr_v, _ = http_req("GET", f"{BASE_URL}/vendor/pdf.min.js")
        self.assertEqual(st_v, 200)
        self.assertIn("immutable", hdr_v.get("Cache-Control", ""))

    def test_tc011_to_tc014_security_and_validation(self) -> None:
        st_tr, _, body_tr = http_req("GET", f"{BASE_URL}/%2e%2e/server.py")
        self.assertIn(st_tr, (400, 403, 404))
        self.assertNotIn(b"ReusableThreadingHTTPServer", body_tr)

        st_pdf_tr, _, _ = http_req("GET", f"{BASE_URL}/api/pdfs/..%2f..%2fserver.py")
        self.assertIn(st_pdf_tr, (400, 403, 404))

        for bad_url in (
            f"http://127.0.0.1:{TEST_PORT}/api/health",
            f"http://localhost:{TEST_PORT}/api/health",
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

        self.assertEqual(http_req("POST", f"{BASE_URL}/api/articles/bad", b"not-json", "application/json")[0], 400)
        self.assertEqual(http_req("POST", f"{BASE_URL}/api/vocab", b'{"bad":1}', "application/json")[0], 400)
        self.assertEqual(http_req("POST", f"{BASE_URL}/api/audio/short", b"1234", "audio/wav")[0], 400)

    def test_tc015_to_tc023_articles_index_vocab_audio(self) -> None:
        article = {
            "id": "art_uni_1",
            "lang": "ja-JP",
            "category": "Culture",
            "title": "静かな技術革新 · Écologie",
            "summary_zh": "多语种测试摘要",
            "difficulty": 4,
            "tags": ["Japanese", "Culture"],
            "studyStatus": "unread",
            "paragraphs": [{"sentences": [{"en": "精密なものづくり。", "zh": "精密制造。"}]}],
            "vocabulary": [{"word": "ものづくり", "meaning_zh": "制造"}],
            "annotations": {"0": {"color": "yellow", "note": "Note 0"}},
            "chatHistory": [{"role": "user", "text": "Q"}, {"role": "assistant", "text": "A"}],
        }
        st, _, _ = http_req(
            "POST",
            f"{BASE_URL}/api/articles/art_uni_1",
            json.dumps(article, ensure_ascii=False).encode("utf-8"),
            "application/json",
        )
        self.assertEqual(st, 200)

        st_get, _, get_body = http_req("GET", f"{BASE_URL}/api/articles/art_uni_1")
        self.assertEqual(st_get, 200)
        self.assertEqual(json.loads(get_body.decode("utf-8"))["title"], "静かな技術革新 · Écologie")

        st_sum, _, sum_body = http_req("GET", f"{BASE_URL}/api/articles?summary=1")
        self.assertEqual(st_sum, 200)
        hit = next(x for x in json.loads(sum_body.decode("utf-8")) if x["id"] == "art_uni_1")
        self.assertTrue(hit["_isSummary"])
        self.assertEqual(hit["_sentCount"], 1)
        self.assertEqual(hit["noteCount"], 2)
        self.assertNotIn("paragraphs", hit)
        self.assertTrue((self.data_dir / "shelf_index.json").is_file())

        # Verify cache invalidation on update
        article["studyStatus"] = "done"
        http_req(
            "POST",
            f"{BASE_URL}/api/articles/art_uni_1",
            json.dumps(article, ensure_ascii=False).encode("utf-8"),
            "application/json",
        )
        _, _, sum2 = http_req("GET", f"{BASE_URL}/api/articles?summary=1")
        hit2 = next(x for x in json.loads(sum2.decode("utf-8")) if x["id"] == "art_uni_1")
        self.assertEqual(hit2["studyStatus"], "done")

        # Audio round-trip & cascading delete
        wav_bytes = b"RIFF____WAVEfmt " + b"A" * 48
        self.assertEqual(http_req("POST", f"{BASE_URL}/api/audio/art_uni_1_s0.wav", wav_bytes, "audio/wav")[0], 200)
        st_aud, _, aud_back = http_req("GET", f"{BASE_URL}/api/audio/art_uni_1_s0.wav")
        self.assertEqual(st_aud, 200)
        self.assertEqual(aud_back, wav_bytes)

        self.assertEqual(http_req("DELETE", f"{BASE_URL}/api/articles/art_uni_1")[0], 200)
        self.assertEqual(http_req("GET", f"{BASE_URL}/api/articles/art_uni_1")[0], 404)
        self.assertEqual(http_req("GET", f"{BASE_URL}/api/audio/art_uni_1_s0.wav")[0], 404)
        self.assertEqual(http_req("GET", f"{BASE_URL}/api/articles/nonexistent_999")[0], 404)
        self.assertEqual(http_req("GET", f"{BASE_URL}/api/audio/missing_clip")[0], 404)

    def test_tc049_batch_patch_delete_and_v2_summary(self) -> None:
        for idx in (1, 2):
            art = {
                "id": f"uni_batch_{idx}",
                "lang": "en-GB",
                "category": "Briefing",
                "issueTitle": "Old Issue",
                "title": f"Batch Part {idx}",
                "tags": ["OldTag", "KeepTag"],
                "paragraphs": [
                    {"sentences": [{"en": f"Opening sentence {idx}.", "zh": f"Opening zh {idx}."}]}
                ],
            }
            self.assertEqual(
                http_req("POST", f"{BASE_URL}/api/articles/uni_batch_{idx}", json.dumps(art).encode("utf-8"), "application/json")[0],
                200,
            )

        wav_bytes = b"RIFF____WAVEfmt " + b"B" * 48
        self.assertEqual(http_req("POST", f"{BASE_URL}/api/audio/uni_batch_2_s0.wav", wav_bytes, "audio/wav")[0], 200)

        patch_payload = {
            "action": "patch",
            "ids": ["uni_batch_1", "uni_batch_2"],
            "patch": {
                "starred": True,
                "archived": True,
                "issueTitle": "Anthology 2026",
                "addTags": ["Priority"],
                "removeTags": ["OldTag"],
            },
        }
        st_p, _, p_body = http_req(
            "POST", f"{BASE_URL}/api/articles/batch", json.dumps(patch_payload).encode("utf-8"), "application/json"
        )
        self.assertEqual(st_p, 200)
        self.assertEqual(json.loads(p_body.decode("utf-8"))["updated"], 2)

        _, _, sum_body = http_req("GET", f"{BASE_URL}/api/articles?summary=1")
        s1 = next(x for x in json.loads(sum_body.decode("utf-8")) if x["id"] == "uni_batch_1")
        self.assertTrue(s1["starred"])
        self.assertTrue(s1["archived"])
        self.assertEqual(s1["issueTitle"], "Anthology 2026")
        self.assertIn("Priority", s1["tags"])
        self.assertNotIn("OldTag", s1["tags"])
        self.assertIn("Opening sentence 1.", s1["firstPreviewEn"])

        del_payload = {"action": "delete", "ids": ["uni_batch_1", "uni_batch_2"]}
        st_d, _, d_body = http_req(
            "POST", f"{BASE_URL}/api/articles/batch", json.dumps(del_payload).encode("utf-8"), "application/json"
        )
        self.assertEqual(st_d, 200)
        self.assertEqual(json.loads(d_body.decode("utf-8"))["deleted"], 2)
        self.assertEqual(http_req("GET", f"{BASE_URL}/api/articles/uni_batch_1")[0], 404)
        self.assertEqual(http_req("GET", f"{BASE_URL}/api/audio/uni_batch_2_s0.wav")[0], 404)

    def test_tc051_and_tc052_backup_restore_search_and_cancel(self) -> None:
        art = {
            "id": "uni_bkp_1",
            "lang": "en-GB",
            "category": "Science & technology",
            "title": "Microgrid Resilience",
            "starred": True,
            "studyStatus": "done",
            "progressPct": 100,
            "tags": ["BackupTag"],
            "paragraphs": [
                {"sentences": [{"en": "Intro sentence.", "zh": "导语。"}]},
                {"sentences": [{"en": "Hyperscale microgrids stabilize voltage.", "zh": "微网稳定电压。"}]},
            ],
            "vocabulary": [{"word": "dispatchable", "meaning_zh": "可调度的", "economist_usage": "dispatchable power"}],
            "annotations": {"0": {"color": "yellow", "note": "Note 0"}},
            "chatHistory": [{"role": "user", "text": "Q"}, {"role": "assistant", "text": "A"}],
        }
        self.assertEqual(
            http_req("POST", f"{BASE_URL}/api/articles/uni_bkp_1", json.dumps(art).encode("utf-8"), "application/json")[0],
            200,
        )
        self.assertEqual(
            http_req(
                "POST",
                f"{BASE_URL}/api/vocab",
                json.dumps([{"word": "resilience", "meaning_zh": "韧性", "srsLevel": 4, "reviewCount": 5}]).encode("utf-8"),
                "application/json",
            )[0],
            200,
        )
        pdf_bytes = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
        self.assertEqual(http_req("POST", f"{BASE_URL}/api/pdfs/Backup_Doc.pdf", pdf_bytes, "application/pdf")[0], 200)

        # TC-052: Server-side full-text search & idempotent cancel
        st_s, _, s_body = http_req("GET", f"{BASE_URL}/api/articles/search?q=microgrids")
        self.assertEqual(st_s, 200)
        hit = next(x for x in json.loads(s_body.decode("utf-8"))["matches"] if x["id"] == "uni_bkp_1")
        self.assertEqual(hit["matchZone"], "正文原句匹配")
        self.assertEqual(hit["sentIdx"], 1)

        _, _, v_body = http_req("GET", f"{BASE_URL}/api/articles/search?q=dispatchable")
        hit_v = next(x for x in json.loads(v_body.decode("utf-8"))["matches"] if x["id"] == "uni_bkp_1")
        self.assertEqual(hit_v["matchZone"], "核心词汇匹配")

        st_c, _, c_body = http_req("POST", f"{BASE_URL}/api/antigravity/cancel/no_such_job", b"{}", "application/json")
        self.assertEqual(st_c, 200)
        self.assertFalse(json.loads(c_body.decode("utf-8"))["cancelled"])

        # TC-051: Backup stats, ZIP export, Zip-Slip rejection, and smart merge restore
        st_st, _, st_body = http_req("GET", f"{BASE_URL}/api/backup/stats")
        self.assertEqual(st_st, 200)
        stats = json.loads(st_body.decode("utf-8"))
        self.assertTrue(stats["ok"] and stats["articleCount"] >= 1 and stats["pdfCount"] >= 1)

        st_exp, _, zip_bytes = http_req(
            "POST",
            f"{BASE_URL}/api/backup/export?includePdfs=1",
            json.dumps({"includePdfs": True, "clientSettings": {"typography": {"theme": "sage"}}}).encode("utf-8"),
            "application/json",
        )
        self.assertEqual(st_exp, 200)
        self.assertTrue(zip_bytes.startswith(b"PK"))

        evil_buf = io.BytesIO()
        with zipfile.ZipFile(evil_buf, "w") as zf:
            zf.writestr("../../evil.json", "{}")
        self.assertEqual(
            http_req("POST", f"{BASE_URL}/api/backup/import?mode=merge", evil_buf.getvalue(), "application/zip")[0],
            400,
        )

        (self.pdfs_dir / "Backup_Doc.pdf").unlink(missing_ok=True)
        art_local = dict(
            art,
            starred=False,
            studyStatus="unread",
            progressPct=15,
            tags=["LocalTag"],
            annotations={"1": {"note": "Note 1"}},
            chatHistory=[],
        )
        http_req("POST", f"{BASE_URL}/api/articles/uni_bkp_1", json.dumps(art_local).encode("utf-8"), "application/json")
        st_imp, _, imp_body = http_req("POST", f"{BASE_URL}/api/backup/import?mode=merge", zip_bytes, "application/zip")
        self.assertEqual(st_imp, 200)
        imp = json.loads(imp_body.decode("utf-8"))
        self.assertEqual(imp["articlesUpdated"], 1)
        self.assertEqual(imp["pdfsRestored"], 1)
        self.assertEqual(imp["clientSettings"]["typography"]["theme"], "sage")

        _, _, merged_raw = http_req("GET", f"{BASE_URL}/api/articles/uni_bkp_1")
        merged = json.loads(merged_raw.decode("utf-8"))
        self.assertTrue(merged["starred"])
        self.assertEqual(merged["progressPct"], 100)
        self.assertIn("BackupTag", merged["tags"])
        self.assertIn("LocalTag", merged["tags"])
        self.assertIn("0", merged["annotations"])
        self.assertIn("1", merged["annotations"])

    def test_tc024_to_tc029_pdf_and_epub(self) -> None:
        pdf_bytes = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
        self.assertEqual(http_req("POST", f"{BASE_URL}/api/pdfs/Sample.pdf", pdf_bytes, "application/pdf")[0], 200)
        st_dl, _, dl_bytes = http_req("GET", f"{BASE_URL}/api/pdfs/Sample.pdf")
        self.assertEqual(st_dl, 200)
        self.assertEqual(dl_bytes, pdf_bytes)
        self.assertEqual(http_req("POST", f"{BASE_URL}/api/pdfs/fake.pdf", b"not a pdf" * 8, "application/pdf")[0], 400)

        st_san, _, san_body = http_req("POST", f"{BASE_URL}/api/pdfs/bad%3Aname%2A.pdf", pdf_bytes, "application/pdf")
        self.assertEqual(st_san, 200)
        self.assertIsNone(re.search(r"[:*<>?]", json.loads(san_body.decode("utf-8"))["name"]))
        self.assertEqual(http_req("GET", f"{BASE_URL}/api/pdfs/missing_doc.pdf")[0], 404)

        st_ep, _, ep_body = http_req("POST", f"{BASE_URL}/api/parse-epub", make_synthetic_epub(), "application/epub+zip")
        self.assertEqual(st_ep, 200)
        ep = json.loads(ep_body.decode("utf-8"))
        self.assertTrue(ep["ok"])
        self.assertEqual(len(ep["chapters"]), 3)
        self.assertEqual(http_req("POST", f"{BASE_URL}/api/parse-epub", b"X" * 128, "application/epub+zip")[0], 400)

    def test_tc030_to_tc032_heartbeat_and_autoshutdown(self) -> None:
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
                str(ROOT_DIR / "server.py"),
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

    @unittest.skipUnless(INCLUDE_LIVE_AI, "Set --live-ai / -IncludeLiveAI to run live Antigravity AI integration tests")
    def test_tc034_to_tc037_live_ai(self) -> None:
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

    def test_tc056_security_and_memory_hardenings(self) -> None:
        # Cross-origin CSRF must be rejected on mutating endpoints
        st_csrf, _, _ = http_req(
            "POST",
            f"{BASE_URL}/api/vocab",
            b"[]",
            "application/json",
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(st_csrf, 403)

        # DNS-rebinding foreign Host header and malformed loopback Host suffixes must be rejected
        for bad_host in (
            f"evil.attacker.com:{TEST_PORT}",
            f"[::1].evil.com:{TEST_PORT}",
            f"127.0.0.1:{TEST_PORT}@evil.com",
            "127.0.0.1:notaport",
        ):
            st_host, _, _ = http_req("GET", f"{BASE_URL}/api/articles", headers={"Host": bad_host})
            self.assertEqual(st_host, 403, f"Malformed/foreign Host not blocked: {bad_host}")

        # Valid IPv6 bracketed loopback Host header must still succeed
        st_v6, _, _ = http_req("GET", f"{BASE_URL}/api/health", headers={"Host": f"[::1]:{TEST_PORT}"})
        self.assertEqual(st_v6, 200)

        # Windows HTTP server must disable SO_REUSEADDR so duplicate sidecars cannot dual-bind the same port
        from backend.http_context import ReusableThreadingHTTPServer

        if sys.platform == "win32":
            self.assertFalse(ReusableThreadingHTTPServer.allow_reuse_address)

        # Gemini proxy must enforce SsrfSafeRedirectHandler on redirects
        handler_py = (ROOT_DIR / "backend" / "http_handler.py").read_text(encoding="utf-8")
        self.assertIn("build_opener(SsrfSafeRedirectHandler())", handler_py)

        # Trusted Tauri desktop WebView origin must be allowed
        st_tauri, _, _ = http_req(
            "POST",
            f"{BASE_URL}/api/client/ping?clientId=tauri_smoke_1",
            b"",
            headers={"Origin": "http://tauri.localhost"},
        )
        self.assertEqual(st_tauri, 200)
        http_req("POST", f"{BASE_URL}/api/client/leave?clientId=tauri_smoke_1")

        # Gemini proxy must block loopback SSRF targets
        for bad_proxy_url in ("https://127.0.0.1/v1beta/models", "https://localhost/test"):
            st_gp, _, _ = http_req(
                "POST",
                f"{BASE_URL}/api/gemini-proxy",
                json.dumps({"url": bad_proxy_url, "method": "GET"}).encode("utf-8"),
                "application/json",
            )
            self.assertEqual(st_gp, 400, f"Gemini proxy did not block SSRF URL: {bad_proxy_url}")

        # Oversized Content-Length must be rejected with HTTP 413 without hanging
        import socket

        with socket.create_connection(("127.0.0.1", TEST_PORT), timeout=5) as sock:
            sock.sendall(
                (
                    f"POST /api/vocab HTTP/1.1\r\n"
                    f"Host: 127.0.0.1:{TEST_PORT}\r\n"
                    f"Content-Length: 999999999\r\n"
                    f"Connection: close\r\n\r\n"
                ).encode("ascii")
            )
            resp_head = sock.recv(1024).decode("latin-1", errors="replace")
            self.assertIn("413", resp_head.splitlines()[0])

        # Verify pinned official Python 3.12.10 SHA-256 hashes in Windows bootstrapper
        ensure_ps1 = (ROOT_DIR / "scripts" / "ensure-python-win.ps1").read_text(encoding="utf-8")
        self.assertIn("4ACBED6DD1C744B0376E3B1CF57CE906F9DC9E95E68824584C8099A63025A3C3", ensure_ps1)
        self.assertIn("3065EFC3D382D1CDA66757AC71ADE11904FA6E350F5A97EB74811ACD71BA5532", ensure_ps1)

    def test_tc057_edge_neural_tts_engine_and_cache(self) -> None:
        from backend.config import AppConfig
        from backend.edge_tts_client import EdgeTtsService, _WssHandshakeError
        from backend.edge_tts_drm import generate_sec_ms_gec_v2, short_to_ssml_voice

        gec = generate_sec_ms_gec_v2(1700000000.0)
        self.assertRegex(gec, r"^[0-9A-F]{16}-[0-9A-F]{64}$")

        # Verify BCP-47 script/regional subtag voices map accurately to SSML voice names
        self.assertEqual(
            short_to_ssml_voice("iu-Latn-CA-SiqiniqNeural"),
            "Microsoft Server Speech Text to Speech Voice (iu-Latn-CA, SiqiniqNeural)",
        )
        self.assertEqual(
            short_to_ssml_voice("zh-CN-liaoning-XiaobeiNeural"),
            "Microsoft Server Speech Text to Speech Voice (zh-CN-liaoning, XiaobeiNeural)",
        )

        # Verify _synthesize_over_wss never returns empty bytes on transient error -> HTTP 403 retry sequence
        from backend.edge_tts_drm import EdgeDrm

        svc = EdgeTtsService(
            AppConfig.from_args(ROOT_DIR, data_dir=str(self.data_dir), pdfs_dir=str(self.pdfs_dir))
        )
        seq_calls = {"n": 0}

        def _fake_chunk(_chunk: str, _voice: str) -> bytes:
            seq_calls["n"] += 1
            if seq_calls["n"] == 1:
                raise ConnectionError("transient reset")
            if seq_calls["n"] == 2:
                raise _WssHandshakeError(403, "Sat, 19 Dec 2026 12:00:00 GMT", "HTTP 403")
            return b"\xff\xf3" + b"A" * 128

        saved_skew = EdgeDrm._clock_skew_seconds
        try:
            svc._synthesize_chunk_wss = _fake_chunk  # type: ignore[method-assign]
            recovered = svc._synthesize_over_wss(
                "Test retry sequence", "Microsoft Server Speech Text to Speech Voice (en-GB, HollieNeural)"
            )
            self.assertGreater(len(recovered), 64)
            self.assertEqual(seq_calls["n"], 3)
        finally:
            EdgeDrm._clock_skew_seconds = saved_skew

        st_v, _, v_body = http_req("GET", f"{BASE_URL}/api/edge-tts/voices")
        self.assertEqual(st_v, 200)
        v_json = json.loads(v_body.decode("utf-8"))
        self.assertTrue(v_json.get("ok"))
        voices = v_json.get("voices") or []
        self.assertGreaterEqual(len(voices), 28)
        short_names = {v.get("shortName") for v in voices}
        self.assertTrue(any(str(sn).startswith("en-GB-") for sn in short_names))
        self.assertIn("en-US-EmmaMultilingualNeural", short_names)
        self.assertIn("ja-JP-NanamiNeural", short_names)

        # Verify frontend audio module exposes Edge voice loader, N+1 prefetcher, voice resolver & blob cleanup
        reader_audio_js = (ROOT_DIR / "public" / "modules" / "reader-audio.js").read_text(encoding="utf-8")
        self.assertIn("export async function ensureEdgeVoicesLoaded()", reader_audio_js)
        self.assertIn("export function prefetchEdgeSentence(", reader_audio_js)
        self.assertIn("function revokeOwnedBlobSrc(", reader_audio_js)
        self.assertIn("function resolveVoiceSelectionForLang(", reader_audio_js)

        # Synthesize live Edge neural MP3, verify disk cache speed, and verify article deletion cleans MP3
        payload = json.dumps(
            {
                "text": "Hello from Edge neural speech.",
                "voice": "en-GB-HollieNeural",
                "lang": "en-GB",
                "cacheKey": "edge_test_art_s0",
            }
        ).encode("utf-8")
        st_s, hdr_s, mp3_bytes = http_req("POST", f"{BASE_URL}/api/edge-tts/synthesize", payload, "application/json")
        if st_s == 200:
            self.assertIn("audio/mpeg", hdr_s.get("Content-Type", ""))
            self.assertGreater(len(mp3_bytes), 1000)
            cached_files = list((self.data_dir / "audio").glob("edge_test_art_s0_edge_*.mp3"))
            self.assertEqual(len(cached_files), 1)

            t0 = time.monotonic()
            st_s2, _, mp3_bytes2 = http_req("POST", f"{BASE_URL}/api/edge-tts/synthesize", payload, "application/json")
            dt_ms = (time.monotonic() - t0) * 1000.0
            self.assertEqual(st_s2, 200)
            self.assertEqual(mp3_bytes, mp3_bytes2)
            self.assertLess(dt_ms, 80.0, f"Cached Edge MP3 read too slow: {dt_ms:.1f}ms")

            # Deleting edge_test_art must cascade-delete cached Edge MP3s
            art = {"id": "edge_test_art", "title": "Edge Cache Cleanup", "paragraphs": []}
            http_req("POST", f"{BASE_URL}/api/articles/edge_test_art", json.dumps(art).encode("utf-8"), "application/json")
            http_req("DELETE", f"{BASE_URL}/api/articles/edge_test_art")
            self.assertEqual(list((self.data_dir / "audio").glob("edge_test_art_*.mp3")), [])
        else:
            # Offline environments cleanly return 502 so the frontend falls back to offline TTS
            self.assertEqual(st_s, 502)


if __name__ == "__main__":
    unittest.main(verbosity=2)
