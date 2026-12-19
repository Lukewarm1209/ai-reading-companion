# AI Reading Companion (`ai-reading-companion`)

A zero-dependency, locally hosted **multilingual AI reading companion, categorized bookshelf manager, read-along TTS studio, and interactive grammar tutor**. Import magazines, books, academic papers, or long-form articles in **any language** (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, Arabic, and more) via PDF or pasted text for multi-column layout reconstruction, bilingual sentence-by-sentence breakdown, natural read-along audio, and live Q&A.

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

2. **Dedicated Full-Page Categorized Bookshelf & Search**
   - Switch between **Bookshelf** and the spacious 2-column **Reader & Tutor Workspace** from the top bar.
   - Filter by **language**, **category/section**, **source issue**, and **study status** (`unread`, `done`, `with notes`).
   - Sort by page order, recent imports, or shortest/longest length, and toggle between **grouped-by-section** and **flat grid** views.
   - Search instantaneously across titles, subtitles, summaries, original sentences, translations, vocabulary notes, and topic tags. Edit each article's category, language, and tags at any time.

3. **Dual AI Engines (Antigravity Ultra / Gemini API Key)**
   - **Antigravity Local Engine (Recommended, No API Key)**: Connects to the local `ConversationService` using your active Antigravity plan, supporting **Gemini Helium (`Low` / `Medium` / `High` / `XHigh`)**, **Gemini Hydrogen**, **Gemini Neon**, **Gemini Carbon**, and `Flash` / `Pro` tiers.
   - **Google Gemini API Key Mode**: Direct BYO-key option routed through a same-origin `/api/gemini-proxy` with automatic model discovery (`gemini-2.5-*`, `gemini-4-*`, `gemini-3.8-flash-lite-tts`, `gemini-3.8-flash-tts`).

4. **Multilingual PDF Layout Reconstruction & TOC Scanning**
   - Load PDFs directly from the local `pdfs/` directory or drag-and-drop any PDF in the browser.
   - Built-in thumbnail page picker and **Table of Contents (TOC) scanner**.
   - Reconstructs 2-column and 3-column layouts in exact reading order while stripping advertisements, running headers/footers, and isolated chart noise.

5. **Zero-Key Multilingual Neural TTS + Gemini 3.8 TTS**
   - Defaults to **zero-key browser TTS** (`window.speechSynthesis`), automatically selecting the best exact-locale neural voice available in **Microsoft Edge / Chrome** (e.g., `Nanami`/`Keita` for `ja-JP`, `Denise`/`Henri` for `fr-FR`, `Katja`/`Conrad` for `de-DE`, `Elvira` for `es-ES`, `SunHi` for `ko-KR`, `Sonia`/`Ryan`/`Libby` for `en-GB`, `Xiaoxiao` for `zh-CN`), with a Windows `System.Speech` `/api/local-tts` fallback.
   - Optional **Gemini Native TTS** batches full paragraphs in a single request (~80% fewer API calls), caches `.wav` files locally under `data/audio/`, and gracefully falls back to local TTS during `429` cooldown windows.
   - Supports variable playback speeds (`0.8x–1.3x`), bilingual toggle, and single-sentence shadowing loops.

6. **Click-to-Ask, Selection Toolbar & Voice Interruption (`Alt + V`)**
   - Click any sentence to anchor context; quick analysis chips generate structured text breakdowns silently without interrupting quiet reading (click the speaker button whenever you want audio playback).
   - Select any word or phrase for an inline floating toolbar (grammar, vocabulary, pronounce, or save to notebook).
   - Press **`Alt + V`** or click the voice button to pause reading, record a spoken question in your microphone, and resume reading afterward.

7. **Vocabulary Notebook & Export**
   - All articles, study progress, Q&A transcripts, audio caches, and saved vocabulary persist locally under `data/`.
   - Export saved entries directly to **Anki flashcards (`.tsv`)** or **Markdown notes (`.md`)**.

---

## Quick Start

> Zero external runtime dependencies: built on Windows PowerShell and `.NET HttpListener` (no Python or Node.js required).

1. Clone the repository and double-click **`start.bat`**, or run from PowerShell:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\server.ps1 -Port 8765 -OpenBrowser
   ```
2. Open `http://localhost:8765/` in **Microsoft Edge** or **Google Chrome** (Edge is recommended for the broadest selection of free neural TTS voices across languages).
3. *(Optional)* Place legally obtained PDFs (magazines, books, journals, papers) into `pdfs/` in the repository root, then click **Import PDF** inside the web app to pick and parse pages.
4. *(Optional)* To use the **Antigravity engine** (no API key required), launch `server.ps1` from inside Antigravity so it inherits the local session environment variables. Otherwise, open **Settings** in the top-right corner, switch to **Google Gemini API Key**, and enter your key.

---

## Project Structure

```text
ai-reading-companion/
├── server.ps1              # Zero-dependency HTTP server, WinRT PDF renderer, Antigravity/Gemini proxy, local TTS & JSON persistence
├── start.bat               # One-click Windows launcher
├── public/
│   ├── index.html          # Full-page bookshelf view + 2-column reader & tutor workspace
│   ├── styles.css          # Light paper / dark themes, multilingual serif/CJK font stacks & responsive layout
│   ├── app.js              # Bookshelf filtering, language detection, TTS queue, selection toolbar & voice interruption
│   ├── gemini.js           # Antigravity & Gemini API clients, multilingual prompts & WAV caching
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
