<p align="center">
  <img src="assets/ai-reader-icon.png" width="112" alt="AI Reading Companion Icon" />
</p>

<h1 align="center">AI Reading Companion</h1>

<p align="center">
  <strong>Zero-Dependency Multilingual AI Reading Studio, Categorized Bookshelf, Side-by-Side PDF Companion, Dictation Trainer &amp; Streaming Grammar Tutor</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20%7C%20macOS%2012%2B-0f766e?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Dependencies-Zero%20(Built--in%20OS%20Runtime)-b24338?style=flat-square" alt="Zero Dependencies" />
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
   - **Multi-Article Radio Queue**: Queue multiple articles on the Bookshelf (or play the entire filtered list) for continuous cross-article listening, paired with **per-language neural voice selection**, **steady eye-friendly sentence highlighting**, and optional paragraph-batched **Gemini 3.8 Native TTS**.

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

> Zero external package installs on both **Windows** (built-in PowerShell + `.NET HttpListener` + WinRT PDF) and **macOS** (built-in `python3` stdlib + Apple PDFKit JXA + `say`/`afconvert`).

### Windows

1. **Create the custom-icon `AI Reader` shortcut** (one-time after cloning):
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\create-shortcut.ps1
   ```
   This creates an **`AI Reader`** shortcut in the project root with the bundled custom icon (`assets/ai-reader.ico`) and no visible `.bat` or `.lnk` suffix in Windows Explorer.
2. **Double-click `AI Reader`** to launch silently:
   - Runs PowerShell completely hidden via `wscript.exe` (`scripts/launch-hidden.vbs`) with zero console window flash.
   - Automatically detects the active Windows system proxy (if enabled) and ensures the official **Antigravity CLI (`agy`)** is installed and signed in.
   - Starts the local Reader server (`server.ps1 -AutoShutdown`) in the background on `http://localhost:8765/` and opens it in **Microsoft Edge** (falling back to your default browser if Edge is unavailable).
   - **Automatic cleanup on close**: Closing all Reader tabs triggers a leave beacon and exits the hidden PowerShell server automatically after a 6-second grace period (survives `F5` refreshes cleanly).
3. **Optional Windows CLI commands**:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action launch
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action status
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action restart
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action stop
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action setup
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\manage-reader.ps1 -Action interactive
   ```

### macOS

1. **Create the native `AI Reader.app` launcher** (one-time after cloning):
   ```bash
   chmod +x scripts/macos/*.sh server_mac.py
   ./scripts/macos/create-app.sh
   ```
   This builds a native **`AI Reader.app`** bundle in the project root with a multi-resolution Retina `.icns` icon (converted from `assets/ai-reader-icon.png` via `sips` + `iconutil`) and `LSUIElement = true` (zero Terminal window).
2. **Double-click `AI Reader` in Finder** (or drag it to your Dock):
   - Detects active macOS System Settings proxy via `scutil --proxy` automatically.
   - Ensures the official **Antigravity CLI (`agy`)** is installed and signed in (opens Terminal once only if initial sign-in is required).
   - Starts `server_mac.py --auto-shutdown` detached in the background on `http://localhost:8765/` and opens **Microsoft Edge** (if installed) or your default macOS browser.
   - **Automatic cleanup on close**: Closing all Reader tabs automatically stops `server_mac.py` after a 6-second grace period (survives page reloads cleanly).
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

See [tests/TEST_CASES.md](tests/TEST_CASES.md) for the full 53-case verification matrix (static integrity, ES module linker contracts, HTTP/ETag/SSRF/Zip-Slip security, multilingual CRUD, atomic batch patching, server-side full-text search, `.zip` backup/restore, PDF/EPUB parsing, auto-shutdown lifecycle, live AI warm worker pool & cancellation, and UI E2E workflows). All automated tests use isolated temporary `data/` and `pdfs/` directories.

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
├── server.ps1              # Windows zero-dependency HTTP server, WinRT PDF renderer, URL/EPUB parsers, word-card & streaming AI proxy, SAPI TTS & auto-shutdown
├── server_mac.py           # macOS/POSIX zero-dependency Python 3 server, PDFKit renderer, URL/EPUB parsers, word-card & streaming AI proxy, say/afconvert TTS & auto-shutdown
├── assets/
│   ├── ai-reader.ico       # Multi-resolution Windows app icon
│   ├── ai-reader-icon.png  # Rounded transparent app icon artwork (source for Windows .ico, macOS .icns & README header)
│   └── screenshots/        # Product UI screenshots (Bookshelf, Split-Screen PDF Reader, Sepia Dictation Studio, Multi-Format Importer)
├── scripts/
│   ├── launch-hidden.vbs   # Windows zero-flash hidden PowerShell launcher
│   ├── manage-reader.ps1   # Windows Antigravity CLI bootstrap & background server lifecycle manager
│   ├── create-shortcut.ps1 # Generates the local Windows AI Reader shortcut
│   └── macos/
│       ├── render-pdf.jxa  # Native macOS PDFKit + AppKit PDF-to-JPEG page renderer
│       ├── manage-reader.sh# macOS Antigravity CLI bootstrap & background server lifecycle manager
│       └── create-app.sh   # Generates the local macOS AI Reader.app bundle with Retina .icns icon
├── public/
│   ├── index.html          # Bookshelf + 3-pane split PDF/reader/tutor + quick word card, typography, dictation, SRS & practice UIs
│   ├── styles.css          # Soft Paper / Warm Sepia / Soft Sage / Warm Dark themes, blur-to-peek mask, 4-tier SRS highlights, dictation diff & responsive layout
│   ├── app.js              # Lemma stemming, quick word card, docked split PDF, typography/shortcuts, dictation LCS diff, shadowing gap & playlist queue
│   ├── gemini.js           # Streaming Antigravity & Gemini API clients, cached contextual word-card lookup, pronunciation/quiz/writing evaluators
│   ├── pdf-helper.js       # Client-side PDF thumbnail rendering & page range slicing
│   ├── audio-recorder.js   # Microphone capture & 16 kHz mono WAV encoding
│   ├── sample-article.js   # Built-in copyright-free demo article
│   └── vendor/             # Bundled offline pdf-lib and PDF.js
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
