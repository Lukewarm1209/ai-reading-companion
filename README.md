<p align="center">
  <img src="assets/ai-reader-icon.png" width="120" alt="AI Reading Companion Icon" />
</p>

<h1 align="center">AI Reading Companion</h1>

<p align="center">
  <strong>A calm, multilingual AI reading studio for magazines, books, papers and the web.<br/>
  Native desktop app &middot; Free neural read-aloud &middot; Side-by-side PDF &middot; Streaming grammar tutor &middot; Dictation &amp; shadowing</strong>
</p>

<p align="center">
  <a href="https://github.com/Lukewarm1209/ai-reading-companion/releases/latest"><img src="https://img.shields.io/github/v/release/Lukewarm1209/ai-reading-companion?style=flat-square&color=1f5f4a&label=Download" alt="Latest Release" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS-475569?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Desktop-Tauri%20v2-0f766e?style=flat-square" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/Backend-Python%203.12%20(zero%20pip%20deps)-3b6ea5?style=flat-square" alt="Python Backend" />
  <img src="https://img.shields.io/badge/TTS-300%2B%20Edge%20Natural%20Voices-a0522d?style=flat-square" alt="Edge Neural TTS" />
  <img src="https://img.shields.io/badge/AI-Antigravity%20%7C%20Gemini%20API-1d4ed8?style=flat-square" alt="AI Engine" />
</p>

AI Reading Companion turns PDFs, EPUB e-books, web articles and pasted text in **any language** (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, Arabic and more) into sentence-by-sentence bilingual study guides. Read along with free natural-sounding neural voices, keep the original PDF page docked beside the text, tap any word for an instant contextual card, and ask a live AI tutor about grammar, meaning or your own spoken English.

It runs entirely on your machine as a lightweight **native desktop app** (or in any browser). No `pip` packages, no installer, no admin rights.

---

## Download

| Package | Best for |
| :--- | :--- |
| [**`AI-Reader-v2.1.0-Windows-x64-Portable.zip`**](https://github.com/Lukewarm1209/ai-reading-companion/releases/latest) | **Recommended for Windows.** Unzip anywhere, double-click `AI Reader.exe`. |
| [`AI-Reader-v2.1.0-Windows-x64.exe`](https://github.com/Lukewarm1209/ai-reading-companion/releases/latest) | Desktop binary only. Place it in the root of a cloned repository (next to `server.py`). |
| macOS `.dmg` (Apple Silicon / Intel) | Built in the cloud by GitHub Actions (see [Option C](#option-c-build-in-the-cloud-github-actions)), or locally with `./scripts/macos/build-desktop.sh --dmg`. |

> On first launch, the app downloads the official portable Python 3.12 runtime (~11 MB, SHA-256 verified) into `.runtime/`. The binary is not code-signed, so Windows SmartScreen may ask you to confirm: choose **More info -> Run anyway**.

---

## What's New in v2.1

- **Native desktop app (Tauri v2):** a 9 MB window with system tray, single-instance focus, native file downloads, and automatic backend lifecycle. Closing the window leaves zero background processes.
- **Unified Python backend:** about 6x faster cold start, about 70% lower idle memory, and 2x-60x faster API responses than v1.x.
- **Free Microsoft Edge "Online (Natural)" voices:** 300+ neural voices across 12+ languages, with MP3 disk caching and next-sentence prefetching for gap-free continuous reading. No API key required.
- **Gentler interface:** eye-friendly Soft Paper, Warm Sepia, Soft Sage and Warm Dark themes, steady sentence-level highlighting (no flashing word highlights), and a redesigned forest-green app icon.
- **Hardened and tested:** loopback CSRF/SSRF protection, port-conflict safety, and a 58-case automated test matrix including live AI and desktop smoke tests.

---

## Interface Preview

### 1. Three-pane reader: original PDF, bilingual text and AI tutor
> Keep the original page with its charts docked on the left, read verbatim sentences with translations and inline notes in the middle, and get structured grammar breakdowns from the streaming tutor on the right.

![Three-pane reader with docked original PDF, bilingual sentences and AI tutor](assets/screenshots/split-pdf-reader.png)

### 2. Multilingual bookshelf with AI difficulty ratings and reading progress
> Group articles by section or issue, triage them into Starred and Archive buckets, filter by language, difficulty, status and source, and jump straight back to where you left off.

![Multilingual categorized bookshelf](assets/screenshots/bookshelf-overview.png)

### 3. Compact list and one-second Quick Peek
> Scan 20+ articles per screen in the compact list, then press `Space` to preview the summary, key expressions and opening bilingual paragraph without leaving the shelf.

![Compact bookshelf list with Quick Peek preview](assets/screenshots/bookshelf-quick-peek.png)

### 4. Warm Dark reading mode
> A low-glare dark theme with softened contrast, muted highlight colors and the full tutor conversation alongside.

![Reader in Warm Dark mode](assets/screenshots/reader-dark-mode.png)

### 5. Blind-listening dictation in Warm Sepia
> Listen to a sentence, type what you hear and get instant word-level feedback with an accuracy score: green for hits, red for missed or misspelled words.

![Dictation trainer with word-level diff in Warm Sepia theme](assets/screenshots/sepia-dictation-studio.png)

### 6. Four-channel importer: PDF, web URL, EPUB and text
> Drop any PDF to auto-parse every page into the shelf, fetch a public web article with boilerplate removal, unpack EPUB chapters, or paste raw text.

![Multi-format importer](assets/screenshots/multi-format-importer.png)

---

## Key Features

1. **Read along with free natural voices**
   - **300+ Microsoft Edge `Online (Natural)` neural voices** served by a pure-stdlib Python engine, with per-language voice preferences, local MP3 caching (`data/audio/`), next-sentence prefetching and automatic offline fallback to OS voices.
   - Optional **Gemini native TTS** with paragraph batching to save quota.
   - Speed control, single-sentence loop, hands-free **shadowing silence gaps** (1.0x / 1.3x sentence length or a fixed 3 s), a multi-article **radio playlist**, and hardware media-key / Bluetooth headphone support.

2. **Understand every sentence**
   - **Instant word cards:** `Alt + Click` any word (or select a phrase) for phonetics, part of speech, base lemma (`workflows -> workflow`), contextual meaning and nuance, with one-click save.
   - **Streaming AI tutor:** one-click *Grammar breakdown*, *Meaning & background* and *Vocabulary & imitation* for the anchored sentence, or ask anything in free text. Explanations adapt to English/European languages, Japanese, Korean and Chinese. Structured study answers stay silent by default; replay any answer aloud on demand.
   - **Voice Q&A with spoken coaching (`Alt + V`):** pause reading, ask by microphone, and receive both the answer and feedback on your grammar, phrasing and pronunciation.

3. **Side-by-side original PDF and fast parsing**
   - Dock the original PDF page beside the text (or open it full-size) with paging and zoom, so charts and tables stay in view.
   - Digital PDFs extract multi-column text in reading order and parse across **3 concurrent pre-warmed AI workers**; scanned pages fall back to visual reconstruction automatically. Blank and ad pages are skipped.
   - Every imported article receives an **AI difficulty rating (1-5 stars)** with a short justification.

4. **Active practice**
   - **Dictation trainer:** full blind dictation or core-word cloze, with LCS word-level diff and weak-form listening hints.
   - **Shadowing studio:** record yourself and receive 1-5 star prosody and word-level coaching.
   - **Post-reading loop:** 3-question comprehension quizzes, AI-polished sentence writing with target vocabulary, SRS cloze flashcards, 3-color highlights and inline notes.
   - **Vocabulary that fades as you learn:** saved words are matched across inflected forms in every article, with highlight intensity fading over 4 SRS mastery tiers and a live coverage percentage per article.

5. **A library that scales to whole magazine issues**
   - **Triage buckets** (Main / Starred / Archive), a sidebar that switches between **sections** and **issues** (with per-issue progress, inline rename and one-click archive with Undo), and **Grouped / Grid / Compact list** layouts.
   - **Batch operations:** star, mark done, archive, re-categorize, retag, queue for playback, rate difficulty, export a combined bilingual anthology (`.md`), or **merge articles split across pages** while preserving notes and tutor history.
   - **Server-side full-text search** with sentence snippets, and **full-library `.zip` backup with smart incremental restore** across Windows and macOS.
   - Export **Anki (`.tsv`)** decks or single-article **bilingual study digests (`.md`)**.

6. **Comfortable for long sessions**
   - Four eye-care themes (**Soft Paper**, **Warm Sepia**, **Soft Sage**, **Warm Dark**), adjustable font size (15-26 px), line spacing, serif/sans typefaces and column width.
   - **Blur-to-peek translation mask** so you read the original first (hover, click or hold `Alt` to reveal).
   - **Zen focus mode** collapses the tutor pane; resizable panes remember their widths.

7. **Two AI engines, no lock-in**
   - **Antigravity** (recommended): uses your Antigravity plan through the local ConversationService or the standalone `agy` CLI with live streaming replies. No API key needed.
   - **Google Gemini API key:** stored only in your browser's `localStorage` and relayed to official HTTPS endpoints through the local loopback proxy.

---

## Keyboard Shortcuts

### Reader

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / pause continuous reading |
| `Left` / `Right` | Previous / next sentence |
| `R` | Replay the anchored sentence once |
| `B` | Toggle bilingual translations |
| `M` | Toggle the blur-to-peek translation mask (hold `Alt` to peek) |
| `D` | Open / close the dictation trainer |
| `S` | Open / close the shadowing studio |
| `F` | Toggle Zen focus mode (collapse the tutor pane) |
| `1` / `2` / `3` | Yellow / green / red highlight on the anchored sentence |
| `Alt + Click` word | Open the instant word card |
| `Alt + V` | Pause reading and start voice Q&A |

### Bookshelf

| Shortcut | Action |
| :--- | :--- |
| `Down` / `J`, `Up` / `K` | Move focus between articles (also inside Quick Peek) |
| `Space` | Open / close Quick Peek |
| `Enter` | Open the focused article in the reader |
| `S` | Toggle Starred |
| `E` | Archive / unarchive and advance to the next item |
| `X` / `Shift + Click` | Toggle / range-select for batch actions |
| `/` | Focus full-text search |

---

## Quick Start

### Option A: Download the portable app (Windows)

1. Download **`AI-Reader-v2.1.0-Windows-x64-Portable.zip`** from the [latest release](https://github.com/Lukewarm1209/ai-reading-companion/releases/latest).
2. Unzip it anywhere (for example `D:\Apps\AI-Reader`).
3. Double-click **`AI Reader.exe`**. The first launch fetches portable Python (internet required once); later launches open in about a second.
4. Sign in to AI once: install the [Antigravity CLI](https://antigravity.google) and run `agy login`, or open **Settings** in the app and paste a Gemini API key.

**Requirements:** Windows 10/11 x64 with Microsoft Edge WebView2 (preinstalled on Windows 11).

### Option B: Run from source

```bash
git clone https://github.com/Lukewarm1209/ai-reading-companion.git
cd ai-reading-companion
```

**Windows**

```powershell
# Build the native desktop app (zero-admin: bootstraps Rust, rust-lld, xwin SDK and portable LLVM if Visual Studio is absent)
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-desktop-win.ps1

# Create the custom-icon "AI Reader" shortcut in the project root
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\create-shortcut.ps1
```

Double-click **`AI Reader`**: it launches the native desktop app (or your browser if the app has not been built), downloads portable Python on first run, detects the Windows system proxy, and checks your Antigravity sign-in. Closing the window shuts down the backend and all AI workers.

Optional service commands:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action launch              # desktop app (default)
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action launch -BrowserMode  # force browser mode
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action status
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action restart
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action stop
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action interactive         # control panel
```

**macOS** (macOS 12+, Apple Silicon or Intel; requires `python3` from Xcode Command Line Tools: `xcode-select --install`)

```bash
chmod +x scripts/macos/*.sh server.py
./scripts/macos/build-desktop.sh --dmg   # builds .runtime/desktop/AI Reader.app (+ optional .dmg)
./scripts/macos/create-app.sh            # optional: Finder launcher with Retina icon
```

Double-click **`AI Reader`** in Finder. The launcher detects the macOS system proxy, makes sure the Antigravity CLI is signed in (opening Terminal only for the first sign-in), and opens the native app, falling back to Microsoft Edge or your default browser.

```bash
./scripts/macos/manage-reader.sh launch [--browser] [--port 8765]
./scripts/macos/manage-reader.sh status | restart | stop | setup | interactive
```

**Browser-only mode (any OS):** `python3 server.py --port 8765 --open-browser`, then visit `http://localhost:8765/`.

### Option C: Build in the cloud (GitHub Actions)

The workflow [`.github/workflows/release-desktop.yml`](.github/workflows/release-desktop.yml) compiles the desktop app on GitHub-hosted runners for **Windows x64**, **macOS Apple Silicon** and **macOS Intel**. Builds are free for public repositories.

| Trigger | How | Output |
| :--- | :--- | :--- |
| Manual test build | **Actions** tab -> *Build Desktop Releases* -> **Run workflow** (or `gh workflow run release-desktop.yml`) | Downloadable artifacts on the run page (kept 90 days) |
| Publish a release | `git tag v2.2.0` then `git push origin v2.2.0` | Windows `.exe`, Windows portable `.zip` and both macOS `.dmg` files attached to the GitHub Release |
| Add builds to an existing release | **Run workflow** with `release_tag` set (for example `v2.1.0`) | That tag is checked out, built, and its assets are uploaded to the release (same-name files are replaced) |

> macOS builds are ad-hoc signed but not notarized. On first launch, right-click the app and choose **Open**, or run `xattr -dr com.apple.quarantine "/Applications/AI Reader.app"`. The macOS app uses the system `python3` (install with `xcode-select --install`).

---

## Testing

The full 58-case verification matrix is documented in [tests/TEST_CASES.md](tests/TEST_CASES.md). It covers static integrity, the modular Python backend, loopback CSRF/SSRF/Host hardening, the Edge neural TTS engine and cache, the Tauri desktop app (including a live Windows `.exe` smoke test with zero stray processes), ES module contracts, multilingual CRUD, batch operations, full-text search, `.zip` backup/restore, PDF/EPUB parsing, auto-shutdown, and live AI. Windows and macOS run the same `tests/test_backend.py` suite against isolated temporary `data/` and `pdfs/` directories.

```powershell
# Windows
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run-tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run-tests.ps1 -IncludeLiveAI
```

```bash
# macOS / POSIX
./tests/run-tests.sh
./tests/run-tests.sh --live-ai
```

---

## Project Structure

```text
ai-reading-companion/
├── .github/workflows/        # GitHub Actions cloud builds for Windows and macOS desktop releases
├── server.py                 # Cross-platform Python HTTP server entry point (CLI, signals, watchdog)
├── server_mac.py             # Backward-compatible shim forwarding to server.py
├── backend/                  # Zero-dependency Python 3.10+ backend package
│   ├── config.py             # AppConfig, Windows/macOS proxy detection, browser launch
│   ├── utils.py              # Atomic writes, path sandboxing, MIME/ETag, SSRF guards, HTML extraction
│   ├── lifecycle.py          # Client heartbeat tracking and idle auto-shutdown
│   ├── storage.py            # Article CRUD, batch ops, shelf index cache, full-text search, audio cache
│   ├── backup.py             # Library .zip export and Zip-Slip-safe incremental restore
│   ├── importers.py          # PDF validation/rendering, EPUB spine parser, redirect-safe URL fetcher
│   ├── tts_local.py          # Offline OS TTS fallback (Windows System.Speech / macOS say)
│   ├── edge_tts_drm.py       # Edge Sec-MS-GEC token, clock-skew handling, voice catalogs and helpers
│   ├── edge_tts_client.py    # TLS WebSocket Edge neural TTS client with MP3 disk cache
│   ├── agy_prompts.py        # AI prompt and JSON schema builders for all task types
│   ├── agy_worker.py         # Antigravity CLI discovery, model routing, persistent stream-json worker
│   ├── agy_engine.py         # AI job orchestrator, auth cache, warm worker pool, cancellation
│   ├── http_context.py       # Dependency container, dual-stack servers, loopback Host/Origin guards
│   └── http_handler.py       # REST router, Edge TTS endpoints, Gemini proxy, static ETag server
├── src-tauri/                # Tauri v2 native desktop shell (Windows WebView2 / macOS WKWebView)
│   ├── src/main.rs           # Window, tray, single-instance activation, download handler
│   ├── src/sidecar.rs        # Python sidecar start/attach/stop with PID ownership checks
│   ├── tauri.conf.json       # Window, bundle and boot configuration
│   ├── Info.plist            # macOS microphone usage description
│   └── icons/                # Generated RGBA PNG, .ico and .icns icons
├── public/
│   ├── index.html            # Bookshelf, three-pane reader, tutor, word card, dictation, SRS and practice UIs
│   ├── styles.css            # Design tokens and four eye-care themes
│   ├── css/                  # Domain stylesheets (bookshelf, reader-tutor, modals)
│   ├── app.js                # ES module bootstrapper and event wiring
│   ├── modules/              # state, utils, bookshelf, vocab-srs, reader-audio, tutor-practice, importer-backup
│   ├── desktop-boot/         # Desktop splash shown while the backend starts
│   ├── gemini.js             # Streaming Antigravity and Gemini clients with backend-linked cancellation
│   ├── pdf-helper.js         # Lazy PDF.js/pdf-lib loaders, thumbnails and page slicing
│   ├── audio-recorder.js     # Microphone capture and 16 kHz WAV encoding
│   ├── sample-article.js     # Built-in copyright-free demo article
│   └── vendor/               # Bundled offline pdf-lib and PDF.js
├── scripts/
│   ├── build-desktop-win.ps1 # Zero-admin Windows desktop build
│   ├── ensure-python-win.ps1 # Portable Python 3.12 bootstrapper (pinned SHA-256)
│   ├── manage-reader.ps1     # Windows launcher and service manager
│   ├── create-shortcut.ps1   # Windows "AI Reader" shortcut generator
│   ├── launch-hidden.vbs     # Windows zero-flash hidden launcher
│   ├── generate-tauri-icons.py # Icon generator for Tauri bundles
│   ├── windows/              # WinRT PDF renderer and System.Speech helpers
│   └── macos/                # build-desktop.sh, manage-reader.sh, create-app.sh, PDFKit renderer
├── assets/                   # App icon (.png / .ico) and README screenshots
├── tests/                    # test_backend.py, run-tests.ps1, run-tests.sh, TEST_CASES.md (58 cases)
├── .runtime/                 # [gitignored] Portable Python, build caches and compiled desktop app
├── pdfs/                     # [gitignored] Your local source PDFs
└── data/                     # [gitignored] Parsed articles, audio cache and vocabulary notebook
```

---

## Privacy & Copyright

- This repository contains **no** copyrighted publications, personal article data, cached audio or API keys. All screenshots use synthetic, copyright-free demonstration content.
- `pdfs/` and `data/` are git-ignored. Only import documents you have lawfully obtained.
- Everything runs on `localhost`. Your Gemini API key (if used) is stored only in your browser's `localStorage`.
