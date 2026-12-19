<p align="center">
  <img src="assets/ai-reader-icon.png" width="112" alt="AI Reading Companion Icon" />
</p>

<h1 align="center">AI Reading Companion</h1>

<p align="center">
  <strong>Zero-Dependency Multilingual AI Reading Studio, Categorized Bookshelf, Side-by-Side PDF Companion, Dictation Trainer &amp; Streaming Grammar Tutor</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Desktop-Tauri%20v2%20(WebView2%20%7C%20WKWebView)-0f766e?style=flat-square" alt="Desktop" />
  <img src="https://img.shields.io/badge/TTS-300%2B%20Edge%20Online%20Natural%20Neural%20Voices-b24338?style=flat-square" alt="Edge Neural TTS" />
  <img src="https://img.shields.io/badge/AI%20Engine-Antigravity%20Ultra%20%7C%20Gemini%20API-1d4ed8?style=flat-square" alt="AI Engine" />
  <img src="https://img.shields.io/badge/Formats-PDF%20%7C%20EPUB%20%7C%20Web%20URL%20%7C%20Text-b45309?style=flat-square" alt="Formats" />
</p>

A zero-dependency, locally hosted **multilingual AI reading companion** for magazines, books, academic papers, web articles, and e-books in **any language** (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, Arabic, and more). Reconstruct multi-column layouts into verbatim sentence-by-sentence bilingual study guides with side-by-side original PDF chart inspection, instant contextual word cards, calm sentence-level read-along audio, blind-listening dictation, pronunciation coaching, and live streaming Q&A.

---

## Interface Preview

### 1. Side-by-Side Original PDF Split-Screen, Lemma Highlighting & Instant Word Card
> Inspect original PDF charts and figures alongside interactive bilingual sentences, `Alt + Click` any word for an instant contextual lemma card, and chat with the streaming AI grammar tutor.

![Side-by-Side PDF Split-Screen & Instant Word Card](assets/screenshots/split-pdf-reader.png)

### 2. Multilingual Categorized Bookshelf, AI Difficulty Ratings & Radio Playlist Queue
> Organize articles across languages with `1-5 star` AI difficulty badges, automatic reading progress bars, full-text search, and a multi-article continuous listening queue.

![Multilingual Categorized Bookshelf](assets/screenshots/bookshelf-overview.png)

### 3. Warm Sepia Typography Studio, Blur-to-Peek Translation Mask & Blind Dictation Diff
> Practice active listening with word-level dictation diffing, mask translations behind hover-to-reveal frosted glass to prevent translation crutching, and customize fonts, themes, and keyboard shortcuts.

![Warm Sepia Theme, Typography Studio & Blind Dictation Diff](assets/screenshots/sepia-dictation-studio.png)

### 4. 4-Channel Multi-Format Importer (PDF, Web URL, EPUB Spine Chapters & Raw Text)
> Drag and drop PDFs or `.epub` e-books directly onto the window, or fetch public web URLs with built-in boilerplate removal and SSRF protection.

![4-Channel Multi-Format Importer](assets/screenshots/multi-format-importer.png)

---

## Key Features

1. **Instant Contextual Word Cards, Inflection Stemming & 4-Tier SRS Fading**
   - **Zero-Friction Inline Word Card**: `Alt + Click` any word (or select a phrase and click **Quick Word Card**) to open a compact floating dictionary card right above the text with phonetics, part of speech, base **lemma** (`workflows -> workflow`), exact contextual meaning, nuance note, pronunciation, 1-click save, and local persistent caching.
   - **Morphology / Inflection Matching & Mastery Fading**: Saved vocabulary automatically matches plural and conjugated surface forms across articles, dynamically fading highlight intensity across **4 SRS mastery tiers** (`Tier 1` bright amber -> `Tier 4` mastered transparent underline) while displaying a live **Vocabulary Coverage %** badge on every article.

2. **Side-by-Side Original PDF Split-Screen Companion & 4-Channel Importer**
   - **Docked Split-Screen PDF Drawer**: Dock the original PDF page beside your bilingual prose (or expand it to a full-size modal) with page navigation and zoom controls so charts, maps, and tables stay in view while you listen and ask questions.
   - **Hybrid Fast PDF Parsing & Auto-Vision Fallback**: Drag and drop any PDF onto the window; digital PDFs extract multi-column reading-order text directly in the browser and parse across **3 concurrent pre-warmed AI worker lanes** (skipping blank/ad pages automatically), while scanned or image-heavy pages seamlessly fall back to visual OCR reconstruction.
   - **Web URL & Concurrent EPUB Chapter Importers**: Strip ads/navigation from public web articles (`POST /api/fetch-url`) or unpack `.epub` spine chapters (`POST /api/parse-epub`) for parallel batch parsing.
   - **Fast Cold Boot, Server-Side Full-Text Search & Native Modular Architecture**: Uses a cached lightweight bookshelf index (`GET /api/articles?summary=1`), millisecond server-side full-text search with contextual sentence snippets (`GET /api/articles/search`), ETag/`304` revalidation, lazy-loaded PDF vendor libraries, zero-build native ES Modules (`public/modules/*.js`) + domain CSS stylesheets (`public/css/*.css`), and a pre-warmed persistent `agy` stream-json worker pool with instant backend-linked task cancellation (`POST /api/antigravity/cancel/<jobId>`).

3. **Anti-Crutch Blur-to-Peek Mask, Warm Sepia Typography Studio & Full Keyboard / Media Controls**
   - **Blur-to-Peek Translation Mask**: Blur Chinese translations behind frosted glass so your brain processes the original language first; hover any paragraph, click it, or hold `Alt` to peek instantaneously.
   - **Typography & Zen Focus Studio (`Aa`)**: Switch between **Soft Paper**, **Warm Sepia**, **Soft Sage Eye-Care**, and **Warm Dark** themes, tune font size (`15px-26px`), line spacing, serif vs sans-serif typefaces, and standard/wide column widths, or collapse the Tutor sidebar for distraction-free reading.
   - **Hardware Media Keys & Bluetooth Headphones**: Integrated with `navigator.mediaSession` plus single-key reader shortcuts.

4. **Blind-Listening Dictation Trainer, Auto-Pause Shadowing Gaps & Commute Radio Playlist**
   - **Sentence Dictation Studio**: Mask the active sentence (full blind dictation or core-word Cloze blanks), type what you hear, and get instant **LCS word-level diff feedback** (accuracy %, green exact hits, red missed/misspelled words, and weak-form linking hints).
   - **Hands-Free Shadowing Silence Gaps**: Insert automatic post-sentence silence (`1.0x` or `1.3x` sentence duration, or fixed `3s`) with a live countdown so you can repeat every sentence aloud hands-free.
   - **Multi-Article Radio Queue & Built-in 300+ Microsoft Edge `Online (Natural)` Neural Voices**: Works identically inside the standalone **Tauri v2 Desktop App** (Windows `WebView2` and macOS `WKWebView`) and any browser via the pure-stdlib Python neural speech engine (`GET /api/edge-tts/voices`, `POST /api/edge-tts/synthesize`), featuring automatic local MP3 disk caching (`data/audio/`), zero-gap `N+1` next-sentence background prefetching, automatic offline OS fallback, **steady eye-friendly sentence highlighting**, and optional paragraph-batched **Gemini 3.8 Native TTS**.

5. **High-Efficiency Library & Issue Management (Triage Buckets, Compact List, Quick Peek, Batch Ops & Cross-Page Merge)**
   - **Workflow Triage & Dual-Dimension Sidebar**: Triage large magazine or book imports across **Main Shelf**, **Starred Priority Queue**, and **Archive** (keeping skipped articles out of sight without deleting them), and toggle the left navigation rail between **Section Categories** and **Issues / Collections** (with per-issue completion progress bars, inline issue renaming, and 1-click whole-issue archiving with Undo).
   - **3 Shelf Layouts & 1-Second Spacebar Quick Peek**: Switch between **Grouped**, **Grid**, and a high-density **Compact List View** (18-22 articles per screen with word count and estimated reading minutes `~Xm`), or press `Space` / click the preview icon on any item to inspect its Chinese summary, core vocabulary chips, and opening bilingual paragraph instantaneously.
   - **Multi-Select Batch Bar, Cross-Page Merge, Smart Deduplication & Cross-Device `.zip` Backup**: `Shift + Click` (or enter Batch Mode / press `X`) to batch-star, mark done, archive, re-categorize, re-assign issues/tags, queue for radio playback, run 3-lane concurrent AI difficulty ratings, export a combined **Bilingual Study Anthology (`.md`)**, or **merge multi-page split articles** into one seamless long read (preserving and shifting sentence-anchored notes and tutor Q&A offsets automatically), while 1-click **Full Library `.zip` Backup & Smart Incremental Restore** (`/api/backup/export` & `/api/backup/import`) keeps articles, annotations, SRS vocabulary progress, preferences, and optional PDFs portable across Windows and macOS.

6. **Multilingual Adaptive Grammar Tutor, AI Pronunciation Coaching & Post-Reading Output Loop**
   - **Dual AI Engines with Live Streaming**: Run key-free on **Antigravity Ultra** (via local `ConversationService` or standalone **Antigravity CLI `agy`** NDJSON streaming for real-time typewriter replies across **Gemini Helium / Hydrogen / Neon / Carbon**), or connect your own **Google Gemini API Key**.
   - **Language-Adaptive Explanations & Voice Interruption with Spoken Coaching (`Alt + V`)**: Tailors grammatical breakdowns automatically for English/European languages, Japanese (`ja`), Korean (`ko`), and Chinese (`zh`), with 1-click microphone barge-in conversation that simultaneously answers your article questions and coaches your spoken grammar, natural phrasing, and pronunciation with 1-click native audio demonstrations.
   - **AI Shadowing Studio, Post-Reading Quiz/Writing & SRS Flashcards**: Record `16 kHz` shadowing audio for 1-5 star prosody/word coaching, take 3-question comprehension quizzes, get AI native editorial polish on target-vocabulary sentence writing, review **SRS Cloze flashcards**, add **3-color highlights & inline notes**, and export **Anki (`.tsv`)** or single-article **Bilingual Study Digests (`.md`)**.

---

## Reader Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause continuous article reading |
| `Left` / `Right` | Jump to previous / next sentence |
| `R` | Replay current anchored sentence once |
| `B` | Toggle bilingual Chinese translations |
| `M` | Toggle Blur-to-Peek frosted translation mask (hold `Alt` to peek all) |
| `D` | Open / close Blind-Listening & Dictation Trainer |
| `S` | Open / close AI Shadowing & Pronunciation Studio |
| `F` | Toggle Zen Focus Mode (collapse / expand right Tutor pane) |
| `1` / `2` / `3` | Apply Yellow / Green / Red highlight to anchored sentence |
| `Alt + Click Word` | Open instant contextual Quick Word Card |
| `Alt + V` | Pause reading & start microphone Voice Interruption Q&A |

## Bookshelf Triage Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Down` / `J` & `Up` / `K` | Move focus across articles (also steps live inside Quick Peek) |
| `Space` | Open / close 1-second Quick Peek modal (summary, vocab & opening paragraph) |
| `Enter` | Open focused or Quick-Peeked article in full Reader |
| `S` | Toggle Starred Priority Queue status |
| `E` | Archive / unarchive article and auto-advance focus to next item |
| `X` (`Shift + Click`) | Toggle multi-select batch checkbox (range-select with `Shift + Click`) |
| `/` | Focus bookshelf full-text search box |

---

## Quick Start

> Runs either as a **Standalone Native Desktop App (`Tauri v2` + Python Sidecar)** with zero browser tabs and built-in **300+ Microsoft Edge `Online (Natural)` Neural Voices** on **Windows & macOS**, or in browser mode (`-BrowserMode` / `--browser`). Zero `pip` packages required on either OS.

### Native Desktop App Mode (Tauri v2, Recommended)

- **Windows (zero-admin native build — automatically bootstraps user-space Rust + `lld-link` + `xwin` SDK if Visual Studio is not installed)**:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-desktop-win.ps1
  ```
  Builds `.runtime\desktop\AI Reader.exe` (~5-8 MB native WebView2 app with custom icon, system tray, and automatic Sidecar lifecycle). Once built, double-clicking **`AI Reader`** launches the native Desktop App directly, and closing the window shuts down the Python Sidecar and all `agy` workers immediately with zero stray processes.
- **macOS (Apple Silicon & Intel native `.app` / `.dmg`)**:
  ```bash
  ./scripts/macos/build-desktop.sh --dmg
  ```
  Assembles `.runtime/desktop/AI Reader.app` (with Retina `.icns`, `NSMicrophoneUsageDescription` for Voice Q&A & Shadowing, and ad-hoc code signing) plus an optional `.dmg` installer. Double-clicking `AI Reader` automatically launches the native desktop app when present.

### Windows (Quick Shortcut & CLI)

1. **Create the custom-icon `AI Reader` shortcut** (one-time after cloning):
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\create-shortcut.ps1
   ```
   This creates an **`AI Reader`** shortcut in the project root with the bundled custom icon (`assets/ai-reader.ico`) and no visible `.bat` or `.lnk` suffix in Windows Explorer.
2. **Double-click `AI Reader`** to launch silently:
   - Launches the native **Tauri v2 Desktop App** automatically when built (pass `-BrowserMode` to force external Edge browser mode).
   - On first launch, `scripts/ensure-python-win.ps1` automatically downloads the official zero-admin portable **Python 3.12 Embeddable Runtime** (~11 MB, verified against pinned SHA-256 hashes) into `.runtime/python-win/` and configures `python312._pth` without touching system `PATH` or registry.
   - Runs hidden with zero console window flash, detects the active Windows system proxy (via `winreg`), and ensures the official **Antigravity CLI (`agy`)** is installed and signed in.
   - **Automatic cleanup on close**: Closing the Desktop App window (or all browser tabs) cleanly terminates the Python Sidecar and all warm `agy` child workers.
3. **Optional Windows CLI commands**:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action launch
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action launch -BrowserMode
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action status
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action restart
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action stop
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action setup
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action interactive
   ```

### macOS

1. **Create the native `AI Reader.app` launcher** (one-time after cloning):
   ```bash
   chmod +x scripts/macos/*.sh server.py server_mac.py
   ./scripts/macos/create-app.sh
   ```
   This builds a native **`AI Reader.app`** bundle in the project root with a multi-resolution Retina `.icns` icon (converted from `assets/ai-reader-icon.png` via `sips` + `iconutil`) and `LSUIElement = true` (zero Terminal window).
2. **Double-click `AI Reader` in Finder** (or drag it to your Dock):
   - Detects active macOS System Settings proxy via `scutil --proxy` automatically.
   - Ensures the official **Antigravity CLI (`agy`)** is installed and signed in (opens Terminal once only if initial sign-in is required).
   - Starts `server.py --auto-shutdown` detached in the background on `http://localhost:8765/` and opens **Microsoft Edge** (if installed) or your default macOS browser.
   - **Automatic cleanup on close**: Closing all Reader tabs automatically stops `server.py` after a 6-second grace period (survives page reloads cleanly).
3. **Optional macOS CLI commands**:
   ```bash
   ./scripts/macos/manage-reader.sh launch
   ./scripts/macos/manage-reader.sh status
   ./scripts/macos/manage-reader.sh restart
   ./scripts/macos/manage-reader.sh stop
   ./scripts/macos/manage-reader.sh setup
   ./scripts/macos/manage-reader.sh interactive
   ```
   *(Requirement: macOS 12+ with `python3` from Xcode Command Line Tools — run `xcode-select --install` if `python3` is not yet installed.)*

---

## Testing

See [tests/TEST_CASES.md](tests/TEST_CASES.md) for the full 58-case verification matrix (static integrity, modular Python backend, loopback CSRF/SSRF/SHA-256 security hardenings, pure-stdlib Edge Neural TTS engine & cache, Tauri v2 desktop app & live Windows `.exe` smoke test, ES module linker contracts, multilingual CRUD, atomic batch patching, server-side full-text search, `.zip` backup/restore, PDF/EPUB parsing, auto-shutdown lifecycle, and live AI warm worker pool). Both Windows and macOS execute the same unified `tests/test_backend.py` suite against isolated temporary `data/` and `pdfs/` directories.

- **Windows**:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run-tests.ps1
  # Optional: include live Antigravity AI & parallel text-layer parsing tests
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run-tests.ps1 -IncludeLiveAI
  ```
- **macOS / POSIX**:
  ```bash
  ./tests/run-tests.sh
  # Optional: include live Antigravity AI integration tests
  ./tests/run-tests.sh --live-ai
  ```

---

## Project Structure

```text
ai-reading-companion/
├── AI Reader.lnk           # [gitignored, Windows] Generated custom-icon shortcut
├── AI Reader.app/          # [gitignored, macOS] Generated native macOS app bundle
├── .runtime/               # [gitignored] Portable Python 3.12 runtime, xwin SDK cache & compiled desktop app binary
├── src-tauri/              # Cross-platform Tauri v2 native desktop app shell (Windows WebView2 & macOS WKWebView)
│   ├── Cargo.toml          # Minimal Rust dependencies (tauri v2 + tray-icon + serde; zero C/OpenSSL deps)
│   ├── tauri.conf.json     # Window, bundle & boot splash configuration
│   ├── Info.plist          # macOS NSMicrophoneUsageDescription for Voice Q&A & Shadowing
│   ├── icons/              # Generated 8-bit RGBA PNG, Windows .ico & macOS .icns icons
│   └── src/                # Rust entry point (main.rs) & Python Sidecar lifecycle manager (sidecar.rs)
├── server.py               # Unified cross-platform Python HTTP server entry point (CLI, signals & watchdog)
├── server_mac.py           # Backward-compatible forwarding shim delegating directly to server.py
├── backend/                # Modular zero-dependency Python 3.10+ backend package
│   ├── config.py           # AppConfig dataclass, Win(winreg)/Mac(scutil) proxy detection & Edge browser launch
│   ├── utils.py            # Atomic JSON writes, path sandboxing, MIME/ETag helpers, DNS/IP SSRF guards & HTML extractor
│   ├── lifecycle.py        # Browser tab heartbeat tracking & idle auto-shutdown manager
│   ├── storage.py          # Articles CRUD, atomic batch ops, v2 shelf index cache, full-text search & WAV/MP3 audio cache
│   ├── backup.py           # Full library .zip export, Zip-Slip & size-cap protection & smart incremental merge restore
│   ├── importers.py        # PDF validation/rendering adapter, stdlib EPUB spine parser & redirect-safe URL fetcher
│   ├── tts_local.py        # Cross-platform offline WAV TTS fallback (Windows System.Speech / macOS say)
│   ├── edge_tts_drm.py     # Pure-stdlib Microsoft Edge Sec-MS-GEC v2 token & clock-skew handler
│   ├── edge_tts_client.py  # Pure-stdlib TLS WebSocket Edge Online (Natural) Neural TTS client with MP3 disk caching
│   ├── agy_prompts.py      # Dedicated AI prompt & JSON schema builders for all 9 task types
│   ├── agy_worker.py       # Antigravity CLI discovery, model routing, persistent stream-json worker & RPC client
│   ├── agy_engine.py       # Antigravity job orchestrator, 24h auth cache, warm worker pool, reaper & /cancel disposal
│   ├── http_context.py     # AppContext DI container, dual-stack HTTP servers & loopback Host/Origin/CSRF guards
│   └── http_handler.py     # Declarative REST router, Edge TTS endpoints, Gemini HTTPS proxy & static ETag server
├── assets/
│   ├── ai-reader.ico       # Multi-resolution Windows app icon
│   ├── ai-reader-icon.png  # Rounded transparent app icon artwork (source for Windows .ico, macOS .icns & README header)
│   └── screenshots/        # Product UI screenshots (Bookshelf, Split-Screen PDF Reader, Sepia Dictation Studio, Multi-Format Importer)
├── scripts/
│   ├── ensure-python-win.ps1 # Windows zero-admin portable Python 3.12 auto-bootstrapper
│   ├── launch-hidden.vbs   # Windows zero-flash hidden launcher
│   ├── manage-reader.ps1   # Windows Python & Antigravity CLI bootstrap + background server lifecycle manager
│   ├── create-shortcut.ps1 # Generates the local Windows AI Reader shortcut
│   ├── windows/
│   │   ├── render-pdf.ps1  # Native Windows WinRT PDF-to-JPEG page renderer helper
│   │   └── local-tts.ps1   # Native Windows System.Speech offline WAV synthesizer helper
│   └── macos/
│       ├── render-pdf.jxa  # Native macOS PDFKit + AppKit PDF-to-JPEG page renderer
│       ├── manage-reader.sh# macOS Antigravity CLI bootstrap & background server lifecycle manager
│       └── create-app.sh   # Generates the local macOS AI Reader.app bundle with Retina .icns icon
├── public/
│   ├── index.html          # Bookshelf + 3-pane split PDF/reader/tutor + quick word card, typography, dictation, SRS & practice UIs
│   ├── styles.css          # Base design tokens & 4 eye-care themes (Soft Paper, Warm Sepia, Soft Sage, Warm Dark)
│   ├── css/                # Parallel domain stylesheets (bookshelf.css, reader-tutor.css, modals.css)
│   ├── app.js              # Native ES Module application bootstrapper & event wiring
│   ├── modules/            # Modular ES frontend (state, utils, bookshelf, vocab-srs, reader-audio, tutor-practice, importer-backup)
│   ├── gemini.js           # Streaming Antigravity & Gemini API clients with AbortSignal backend-linked cancellation
│   ├── pdf-helper.js       # Lazy PDF.js/pdf-lib loaders, thumbnail rendering & page range slicing
│   ├── audio-recorder.js   # Microphone capture & 16 kHz mono WAV encoding
│   ├── sample-article.js   # Built-in copyright-free demo article
│   └── vendor/             # Bundled offline pdf-lib and PDF.js
├── tests/
│   ├── test_backend.py     # Unified cross-platform Python unittest suite (55 test cases)
│   ├── run-tests.ps1       # Windows automated test runner (AST, .ico, portable Python bootstrap + test_backend.py)
│   ├── run-tests.sh        # macOS/POSIX automated test runner (bash -n + test_backend.py)
│   └── TEST_CASES.md       # Full 55-case verification matrix
├── pdfs/                   # [gitignored] Local source PDFs
└── data/                   # [gitignored] Parsed article JSON, WAV cache & vocabulary notebook
```

---

## Privacy & Copyright

- This repository does **not** include any copyrighted publications, personal parsed article data, cached audio, or personal API keys. All showcase screenshots use synthetic, copyright-free demonstration content.
- `.gitignore` excludes `pdfs/` and `data/` by default. Only import documents you have lawfully obtained.
- When using Gemini API Key mode, your key is stored solely in your browser's `localStorage` and relayed to official HTTPS Gemini endpoints via the local loopback proxy.

---

## Common Git Commands

```powershell
git status                  # Inspect working tree changes
git add -A                  # Stage source edits (pdfs/ and data/ stay ignored)
git commit -m "feat: ..."   # Commit changes locally
git push                    # Push commits to GitHub
git pull                    # Pull remote updates
```
