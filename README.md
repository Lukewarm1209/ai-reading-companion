# AI Reading Companion (`ai-reading-companion`)

A zero-dependency, locally hosted **multilingual AI reading companion, categorized bookshelf manager, read-along & shadowing TTS studio, active-recall practice suite, and interactive streaming grammar tutor**. Import magazines, books, academic papers, web articles, or e-books in **any language** (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, Arabic, and more) via **PDF, Web URL, EPUB, or pasted text** for layout reconstruction, bilingual sentence-by-sentence breakdown, karaoke read-along audio, pronunciation coaching, and live Q&A.

---

## Key Features

1. **Multilingual Auto-Detection & Adaptive Grammar Tutoring**
   - Automatically detects each document's BCP-47 language code (`en-GB`, `en-US`, `ja-JP`, `fr-FR`, `de-DE`, `es-ES`, `ko-KR`, `zh-CN`, `it-IT`, `pt-BR`, `ru-RU`, `ar-SA`, etc.) during PDF/text parsing, or via script/diacritic heuristics for legacy records.
   - Preserves every sentence **verbatim** in its original language, paired with accurate Chinese study translations, concise summaries, topic tags, and contextual vocabulary cards (IPA, kana/furigana, romanization, or pinyin as appropriate).
   - Adapts tutor explanations automatically by language:
     - **English & European languages**: core S-V-O structure, clauses, inversions, conjugations/agreements, idioms, and stylistic nuances.
     - **Japanese (`ja`)**: kanji readings (kana/furigana), particles, verb/adjective conjugations, and politeness/keigo registers.
     - **Korean (`ko`)**: Hangul breakdown, particles, verb endings, and honorific levels.
     - **Chinese (`zh`)**: argumentation structure, rhetoric, allusions, and precise written phrasing.
   - Includes a CJK-aware word/character length counter and multilingual serif/CJK font fallbacks.

2. **Dedicated Full-Page Categorized Bookshelf, Progress Memory & Search**
   - Switch between **Bookshelf** and the spacious 2-column **Reader & Tutor Workspace** from the top bar.
   - Automatically remembers your **last read/listened sentence and completion percentage** per article, renders a visual progress bar on Bookshelf cards, and scrolls directly back to your last sentence when resuming.
   - Filter by **language**, **AI difficulty rating (`1-5 stars`)**, **category/section**, **source issue/book**, and **study status** (`unread`, `in progress`, `done`, `with notes`).
   - Sort by page/chapter order, difficulty (`1 -> 5` or `5 -> 1`), recent imports, or shortest/longest length, and toggle between **grouped-by-section** and **flat grid** views.
   - Search instantaneously across titles, subtitles, summaries, original sentences, translations, vocabulary notes, and topic tags. Edit each article's category, language, difficulty rating, and tags at any time (or re-run AI difficulty evaluation in one click).

3. **Dual AI Engines with Real-Time Streaming (Antigravity Ultra / Gemini API Key)**
   - **Antigravity Local Engine (Recommended, No API Key)**: Automatically uses the local `ConversationService` when started inside Antigravity, **or** the official standalone **Antigravity CLI (`agy`)** headless streaming backend (`--input-format stream-json --output-format stream-json`) when launched via the **`AI Reader`** shortcut/app outside Antigravity. Streams live `text_delta` tokens for **real-time typewriter Tutor Q&A responses**. Supports **Gemini Helium (`Low` / `Medium` / `High` / `XHigh`)**, **Gemini Hydrogen**, **Gemini Neon**, **Gemini Carbon**, and `Flash` / `Pro` tiers.
   - **Google Gemini API Key Mode**: Direct BYO-key option routed through a same-origin `/api/gemini-proxy` with automatic model discovery (`gemini-2.5-*`, `gemini-4-*`, `gemini-3.8-flash-lite-tts`, `gemini-3.8-flash-tts`).

4. **4-Channel Multi-Format Importer (PDF + Web URL + EPUB + Raw Text) & Original PDF Layout Viewer**
   - **PDF Visual Reconstruction**: Drag and drop any PDF directly onto the Bookshelf window (or click **Import**). Uploaded PDFs are archived locally in `pdfs/`, batch-parsed across all pages, rated on a **1-5 star AI difficulty scale**, deduplicated by title, and streamed live into the Bookshelf with background progress and cancellation.
   - **Original PDF Page & Chart Viewer**: For any PDF-sourced article, click **Original PDF Page** in the Reader bar to inspect the exact magazine/paper page, charts, tables, and illustrations via offline PDF.js with page navigation and zoom controls.
   - **Web URL One-Click Importer**: Paste any public article URL (`POST /api/fetch-url`, SSRF-guarded) to strip ads/navigation boilerplate and auto-parse clean prose into bilingual sentences on your Bookshelf.
   - **EPUB E-Book Chapter Importer**: Drop or select any `.epub` e-book (`POST /api/parse-epub`) to inspect its spine chapters and batch-import selected chapters directly into your categorized Bookshelf.
   - **Raw Text Importer**: Paste prose in any language for instant language detection, sentence splitting, translation, and vocabulary extraction.

5. **Per-Language Voice Picker, Word-by-Word Karaoke Highlighting & Gemini 3.8 TTS**
   - Defaults to **zero-key browser TTS** (`window.speechSynthesis`) with an interactive **per-language voice selector** (remembered per language in `localStorage`) and **live word-by-word karaoke highlighting** (`onboundary`) synchronized with speech, plus native OS fallback via `/api/local-tts` (Windows `System.Speech` or macOS `say` + `afconvert`).
   - Optional **Gemini Native TTS** batches full paragraphs in a single request (~80% fewer API calls), caches `.wav` files locally under `data/audio/`, and gracefully falls back to local TTS during `429` cooldown windows.
   - Supports variable playback speeds (`0.8x-1.3x`), bilingual toggle, and single-sentence shadowing loops.

6. **AI Shadowing & Pronunciation Studio + Streaming Voice/Text Tutor (`Alt + V`)**
   - **Shadowing & Pronunciation Evaluation**: Record yourself reading the anchored sentence (`16 kHz` mono WAV), compare **Original Audio** vs **My Recording** side by side, and run **AI Pronunciation Coaching** for a 1-5 star score, accuracy percentage, heard transcript, prosody/linking advice, and word-level tips.
   - **Click-to-Ask & Streaming Q&A**: Click any sentence or quick analysis chip for live typewriter Markdown grammar/context breakdowns; press **`Alt + V`** to interrupt reading with a spoken microphone question and resume seamlessly.

7. **LingQ-Style In-Text Vocabulary Popover, SRS Cloze Flashcards, Active Output Practice & Digest Export**
   - **In-Text Saved Vocabulary Highlighting**: Words and phrases saved in your Vocabulary Notebook are automatically highlighted across all articles with an instant hover/click popover showing contextual meaning, source sentence, and 1-click pronunciation.
   - **Built-In Spaced Repetition (SRS) Cloze Flashcards**: Switch your Vocabulary Notebook into **Daily SRS Flashcard Review** for fill-in-the-blank Cloze recall scheduled automatically across mastery intervals (`Again` / `Hard +12h` / `Good +1d..60d`).
   - **Post-Reading Active Output Loop**: Open **Post-Reading Practice** on any article for a **3-question AI Reading Comprehension Quiz** (instant grading & explanations) and **Target-Vocabulary Sentence Writing** graded 1-5 stars with grammatical corrections and native editorial polish.
   - **Multi-Color Highlights, Personal Notes & Study Digest Export**: Highlight sentences in **Yellow / Green / Red**, attach personal reading notes inline, export your global vocabulary to **Anki (`.tsv`)** or **Markdown (`.md`)**, or export a **complete single-article Bilingual Study Digest (`.md`)** combining metadata, summary, bilingual sentences, personal annotations, vocabulary table, and Tutor Q&A transcript.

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

### Optional Tips (Both Platforms)

- Drag and drop any legally obtained PDF directly onto the Bookshelf window, or place files in `pdfs/` and click **Import PDF**.
- To use **Google Gemini API Key** mode instead of Antigravity, open **Settings** in the top-right corner, switch to **Google Gemini API Key**, and enter your key.

---

## Project Structure

```text
ai-reading-companion/
├── AI Reader.lnk           # [gitignored, Windows] Generated custom-icon shortcut
├── AI Reader.app/          # [gitignored, macOS] Generated native macOS app bundle
├── server.ps1              # Windows zero-dependency HTTP server, WinRT PDF renderer, URL/EPUB parsers, streaming Antigravity/Gemini proxy, SAPI TTS & auto-shutdown
├── server_mac.py           # macOS/POSIX zero-dependency Python 3 server, PDFKit renderer, URL/EPUB parsers, streaming Antigravity/Gemini proxy, say/afconvert TTS & auto-shutdown
├── assets/
│   ├── ai-reader.ico       # Multi-resolution Windows app icon
│   └── ai-reader-icon.png  # Rounded transparent app icon artwork (source for Windows .ico & macOS .icns)
├── scripts/
│   ├── launch-hidden.vbs   # Windows zero-flash hidden PowerShell launcher
│   ├── manage-reader.ps1   # Windows Antigravity CLI bootstrap & background server lifecycle manager
│   ├── create-shortcut.ps1 # Generates the local Windows AI Reader shortcut
│   └── macos/
│       ├── render-pdf.jxa  # Native macOS PDFKit + AppKit PDF-to-JPEG page renderer
│       ├── manage-reader.sh# macOS Antigravity CLI bootstrap & background server lifecycle manager
│       └── create-app.sh   # Generates the local macOS AI Reader.app bundle with Retina .icns icon
├── public/
│   ├── index.html          # Full-page bookshelf + 2-column reader/tutor + PDF viewer, URL/EPUB importer, SRS & practice modals
│   ├── styles.css          # Light paper / dark themes, karaoke & vocab highlights, SRS flashcards, quiz & annotation styles
│   ├── app.js              # Progress memory, LingQ-style vocab popover, karaoke TTS, shadowing, URL/EPUB import, quiz/writing, SRS & digest export
│   ├── gemini.js           # Streaming Antigravity & Gemini API clients, pronunciation/quiz/writing evaluators & WAV caching
│   ├── pdf-helper.js       # Client-side PDF thumbnail rendering & page range slicing
│   ├── audio-recorder.js   # Microphone capture & 16 kHz mono WAV encoding
│   ├── sample-article.js   # Built-in copyright-free demo article
│   └── vendor/             # Bundled offline pdf-lib and PDF.js
├── pdfs/                   # [gitignored] Local source PDFs
└── data/                   # [gitignored] Parsed article JSON, WAV cache & vocabulary notebook
```

---

## Privacy & Copyright

- This repository does **not** include any copyrighted publications, parsed article text, cached audio, or personal API keys.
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
