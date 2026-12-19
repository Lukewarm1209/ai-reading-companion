# AI Reading Companion - Test Case Specification

This document defines the complete verification matrix (**58 test cases across 7 suites**) for **AI Reading Companion** powered by the unified modular Python backend (`server.py` + `backend/`), pure-stdlib Microsoft Edge `Online (Natural)` Neural TTS engine, and native **Tauri v2** desktop shell (`src-tauri/`) across Windows and macOS/POSIX.

All automated tests run against **isolated temporary `data/` and `pdfs/` directories** on an ephemeral port (`8769` by default) and never modify user library files.

## Quick Execution

- **Windows (fast offline suite, ~5-8s)**:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run-tests.ps1
  ```
- **Windows (including live Antigravity AI & warm worker pool tests)**:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run-tests.ps1 -IncludeLiveAI
  ```
- **macOS / POSIX (fast offline suite)**:
  ```bash
  ./tests/run-tests.sh
  ```
- **macOS / POSIX (including live Antigravity AI tests)**:
  ```bash
  ./tests/run-tests.sh --live-ai
  ```

---

## Suite 1: Static Integrity, Portability & Cross-Platform Compliance

| ID | Test Case | Automation | Steps / Verification | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-001** | PowerShell AST syntax validation | Auto (`run-tests.ps1`) | Parse `scripts/*.ps1`, `scripts/windows/*.ps1`, and `tests/*.ps1` with `System.Management.Automation.Language.Parser`. | `0` parser syntax errors across all `.ps1` files. |
| **TC-002** | macOS shell script syntax validation | Auto (`run-tests.ps1` / `run-tests.sh`) | Run `bash -n` against `scripts/macos/*.sh` and `tests/run-tests.sh`. | Exit code `0` for every shell script. |
| **TC-003** | POSIX LF line endings check | Auto (`test_backend.py`) | Inspect `server.py`, `server_mac.py`, `backend/*.py`, `scripts/macos/*`, `tests/run-tests.sh`, and `tests/test_backend.py` for `\r\n` bytes. | Zero CRLF bytes so cross-platform Python and POSIX shebang execution never fails. |
| **TC-004** | Required runtime & asset integrity | Auto (`run-tests.ps1` / `test_backend.py`) | Verify existence of `server.py`, `backend/*.py`, `scripts/ensure-python-win.ps1`, `scripts/windows/*.ps1`, `public/{index.html,styles.css,app.js,gemini.js,pdf-helper.js,audio-recorder.js,sample-article.js}`, `public/modules/*.js`, `public/css/*.css`, `public/vendor/*`, and `assets/{ai-reader-icon.png,ai-reader.ico}`. | All required files exist, are non-empty, and `.ico` frames decode cleanly. |
| **TC-005** | Portability (no hardcoded workspace paths) | Auto (`test_backend.py`) | Scan runtime source files (`server.py`, `backend/*`, `scripts/*`, `public/*`) for hardcoded `C:\workspace` literals. | `0` hardcoded workspace path occurrences. |
| **TC-006** | English-only README, docs & code comments | Auto (`test_backend.py`) | Verify `README.md`, `tests/TEST_CASES.md`, JS `//` comments, and Python `#` comments contain zero CJK characters. | `0` violations across documentation and code comments. |

---

## Suite 2: Server Boot, Health, Static Caching & Security Boundaries

| ID | Test Case | Automation | Steps / Verification | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-007** | Cold server boot & dual-host `/api/health` | Auto | Start server with isolated `-CustomDataDir`/`--data-dir`; request `GET /api/health` on both `localhost` and `127.0.0.1`. | Both return HTTP `200`, `ok: true`, valid `pid`, `antigravityMode`, and ready within `< 3000ms`. |
| **TC-008** | Static app file serving & MIME types | Auto | Request `/`, `/styles.css`, `/app.js`, `/favicon.ico`. | HTTP `200` with accurate `Content-Type` (`text/html`, `text/css`, `application/javascript`, `image/x-icon`). |
| **TC-009** | `ETag` & `304 Not Modified` revalidation | Auto | Request `/app.js`, capture `ETag` header, resend with `If-None-Match`. | Second response returns HTTP `304` with matching `ETag` and empty body. |
| **TC-010** | Immutable vendor long-term caching | Auto | Request `/vendor/pdf.min.js`. | HTTP `200` with `Cache-Control: public, max-age=604800, immutable`. |
| **TC-011** | Static directory path-traversal defense | Auto | Request `GET /../server.ps1` and `GET /%2e%2e/README.md`. | Blocked with HTTP `403` or `404`; never leaks files outside `public/`. |
| **TC-012** | PDF endpoint path-traversal defense | Auto | Request `GET /api/pdfs/../../server.ps1`. | Blocked with HTTP `403` or `404`. |
| **TC-013** | SSRF protection on `/api/fetch-url` | Auto | `POST /api/fetch-url` with `http://127.0.0.1:8769/`, `http://169.254.169.254/latest/meta-data/`, `http://192.168.1.1/`, `http://localhost:8769/`, and `file:///etc/passwd`. | Every private/loopback/non-HTTP URL is rejected with HTTP `400` and `ok: false`. |
| **TC-014** | Malformed request body validation | Auto | Send invalid JSON to `POST /api/articles/bad`, object instead of array to `POST /api/vocab`, and short audio `< 44` bytes to `POST /api/audio/bad.wav`. | All return HTTP `400` with JSON error payloads. |

---

## Suite 3: Multilingual Articles CRUD, Shelf Index Cache, Vocab & Audio Persistence

| ID | Test Case | Automation | Steps / Verification | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-015** | Multilingual article create & verbatim read | Auto | `POST /api/articles/art_multi_1` containing English, Japanese (kanji/kana), French (`ecologie`), German (`Stromnetze`), annotations, and `difficulty: 4`; read back via `GET /api/articles/art_multi_1`. | HTTP `200`; all UTF-8 characters, paragraphs, sentences, difficulty, and annotations round-trip verbatim. |
| **TC-016** | Full article listing (`GET /api/articles`) | Auto | Create 2 articles and request `GET /api/articles`. | Returns JSON array of length `2` with full `paragraphs` included. |
| **TC-017** | Lightweight shelf index (`GET /api/articles?summary=1`) | Auto | Request `GET /api/articles?summary=1`. | Returns compact records with `_isSummary: true`, accurate `_sentCount`, `_wordCount`, `noteCount`, `vocabWords`, and omits heavy `paragraphs`; writes `shelf_index.json`. |
| **TC-018** | Shelf index cache hit & automatic invalidation | Auto | Hit `?summary=1` twice (cached), then update article `studyStatus = "done"` via `POST /api/articles/:id`, then re-query `?summary=1`. | Updated `studyStatus` is immediately reflected without stale cache bleed. |
| **TC-019** | Article delete & associated WAV cache cleanup | Auto | Upload `art_del_s0.wav` to `/api/audio/art_del_s0.wav`, delete `/api/articles/art_del`, then query both endpoints and `?summary=1`. | Article returns `404`, associated WAV returns `404`, and article disappears from `?summary=1`. |
| **TC-020** | Missing article returns 404 | Auto | `GET /api/articles/does_not_exist`. | HTTP `404` JSON error. |
| **TC-021** | Vocabulary notebook & SRS state persistence | Auto | `POST /api/vocab` with entries containing `word`, `lemma`, `phonetic`, `srsLevel`, `known`, `nextReviewAt`; read back via `GET /api/vocab`. | Exact array persisted to `vocab.json` and returned identically. |
| **TC-022** | Audio WAV cache write & read round-trip | Auto | `POST /api/audio/sample_key` with valid 44+ byte RIFF WAV header + samples; retrieve via `GET /api/audio/sample_key`. | Returns HTTP `200`, `Content-Type: audio/wav`, byte-identical payload. |
| **TC-023** | Missing audio cache returns 404 | Auto | `GET /api/audio/nonexistent_clip`. | HTTP `404` with `{"cached":false}`. |

---

## Suite 4: PDF & EPUB Document Processing

| ID | Test Case | Automation | Steps / Verification | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-024** | Valid PDF upload, listing & binary download | Auto | Generate minimal valid `%PDF-1.4` bytes, `POST /api/pdfs/Test_Doc.pdf`, check `GET /api/pdfs` and `GET /api/pdfs/Test_Doc.pdf`. | Upload returns `ok: true`, listing includes `Test_Doc.pdf`, downloaded bytes match uploaded bytes exactly. |
| **TC-025** | Non-PDF magic header rejection | Auto | `POST /api/pdfs/fake.pdf` with plain text `"not a pdf file at all..."`. | Rejected with HTTP `400` (`not a valid PDF document`). |
| **TC-026** | Filename sanitization on PDF upload | Auto | `POST /api/pdfs/bad%3Aname%2Atest.pdf` with valid `%PDF-` bytes. | Filename sanitized safely into `pdfs/` without directory escape. |
| **TC-027** | Valid EPUB spine chapter extraction | Auto | Generate synthetic 3-chapter `.epub` ZIP (`mimetype`, `container.xml`, `content.opf`, `ch1-ch3.xhtml`), `POST /api/parse-epub`. | HTTP `200`, `ok: true`, extracts `bookTitle`, `creator`, `lang`, and all 3 chapters in spine order with HTML stripped. |
| **TC-028** | Corrupted / non-ZIP EPUB rejection | Auto | `POST /api/parse-epub` with random garbage bytes (> 64 bytes). | Rejected cleanly with HTTP `400` (`Failed to parse EPUB`). |
| **TC-029** | Missing PDF returns 404 | Auto | `GET /api/pdfs/no_such_file.pdf`. | HTTP `404`. |

---

## Suite 5: Client Presence Heartbeat, Auto-Shutdown & Worker Lifecycle

| ID | Test Case | Automation | Steps / Verification | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-030** | Client ping registration | Auto | `POST /api/client/ping?clientId=tab_a` then `POST /api/client/ping?clientId=tab_b`. | `activeClients` increments `1 -> 2`. |
| **TC-031** | Client leave beacon cleanup | Auto | `POST /api/client/leave?clientId=tab_a`, then `tab_b`. | `activeClients` decrements `2 -> 1 -> 0`. |
| **TC-032** | Auto-shutdown lifecycle & PID cleanup | Auto | Start a dedicated server with `-AutoShutdown -IdleGraceSeconds 2` / `--auto-shutdown --idle-grace-seconds 2`, send `ping`, verify running, send `leave`, wait up to 6s. | Server process exits automatically with code `0` and removes `server.pid`. |
| **TC-033** | Explicit `/api/shutdown` cleanup | Auto | Send `POST /api/shutdown` from loopback. | Returns `{"ok":true,"stopping":true}`, terminates server cleanly, leaves `0` stray `agy` processes. |

---

## Suite 6: Live AI Engine, Model Effort Routing & Parallel Text-Layer Parsing (`-IncludeLiveAI` / `--live-ai`)

| ID | Test Case | Automation | Steps / Verification | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-034** | Antigravity status & worker pre-warm | Opt-in Auto | `GET /api/antigravity/status` + `POST /api/antigravity/warm` (`taskType: "lookup_word"`, `count: 1`). | Returns `available: true` and warms standby worker without errors. |
| **TC-035** | Instant contextual word lookup (`lookup_word`) | Opt-in Auto | `POST /api/antigravity/start` with `taskType: "lookup_word"`, `model: "gemini-helium-medium"`, word `"bottleneck"`; poll until `done: true`. | Auto-routes to `-low`, returns valid JSON containing `word`, `lemma`, `phonetic`, `pos`, `meaning_zh`, `nuance_zh`. |
| **TC-036** | 2-way parallel text-layer PDF parsing (`parse_pdf_text`) | Opt-in Auto | Start 2 concurrent `parse_pdf_text` jobs simultaneously and poll both to completion. | Both succeed with `articles.length >= 1`, verbatim `en` sentences, Chinese `zh`, integer `difficulty` in `1..5`, and Simplified Chinese `difficulty_reason`. |
| **TC-037** | Streaming Tutor Q&A (`ask`, `gemini-helium-medium`) | Opt-in Auto | Pre-warm `taskType: "ask"`, submit grammar question, collect streamed `partialText` and final JSON. | Streams non-empty `partialText` deltas and completes with `answer_markdown` and `spoken_reply`; `0` stray `agy` processes after server shutdown. |

---

## Suite 7: Frontend UI Contract, Lazy Loading & Interactive Reader Workflows

| ID | Test Case | Automation | Steps / Verification | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-038** | HTML/JS DOM ID binding contract | Auto (`run-tests.ps1` / `test_server_mac.py`) | Parse every `document.getElementById("...")` call in `public/app.js` and verify the exact ID exists in `public/index.html` (or is dynamically rendered). | `0` broken static DOM ID references. |
| **TC-039** | Zero render-blocking PDF vendor scripts | Auto (`run-tests.ps1` / `test_server_mac.py`) | Verify `public/index.html` contains no static `<script src="/vendor/pdf*.js">` tags and `public/pdf-helper.js` exposes `ensurePdfJsLoaded` and `ensurePdfLibLoaded`. | Initial page load avoids downloading 845 KB of blocking PDF libraries. |
| **TC-040** | Bookshelf filtering, layout toggle & radio queue | Browser E2E | Filter by language, 1-5 star difficulty, status, search term; toggle Grouped/Grid; queue 2 cards. | Calm non-wrapping cards (`btn height <= 36px`), live category counts, `#playlistQueueChip` shows `2`. |
| **TC-041** | Single-row Reader bar & mutually exclusive popovers | Browser E2E | Open Reader and 3-column PDF Split-Screen at `1440x900`; open `🔊 1.0x`, `Aa`, and `⋯` popovers sequentially. | `.player-bar` stays single-row (`~48px`) with all 11 controls visible; opening one popover closes the others. |
| **TC-042** | `Alt + Click` Quick Word Card & 4-tier SRS highlighting | Browser E2E | `Alt + Click` word in Reader, save to vocab, mark as Known in hover popover. | Word card displays lemma/phonetic/meaning; saved word highlight updates across SRS tiers and coverage %. |
| **TC-043** | Warm Sepia, Blur-to-Peek & Blind Dictation LCS diff | Browser E2E | Switch to Sepia theme in `Aa`, enable the blur mask toggle, open the Dictation Trainer, submit partial sentence. | Translations blur until hovered/Alt-held; dictation diff highlights hits green and missed words red with accuracy %. |
| **TC-044** | Hybrid PDF text-layer import & EPUB chapter import | Browser E2E | Upload digital PDF (`#chkFastTextParse` checked) and `.epub` file in `#importModal`. | Digital PDF uses the fast text-layer channel and adds articles live; EPUB lists selectable chapters and imports concurrently. |
| **TC-045** | Silent default for Grammar / Meaning / Vocab analysis | Auto (`run-tests.ps1` / `test_server_mac.py`) | Verify `SILENT_STUDY_MODES` (`grammar`, `meaning`, `vocab`) in `submitTutorQuestion` and explicit `autoSpeak: false` across `.quick-chip`, `#selectionToolbar`, and `#btnQwAskTutor`, while preserving manual `[data-replay-idx]` playback. | None of the 3 study analysis workflows auto-speak by default; clicking the in-bubble speaker button still plays audio on demand. |
| **TC-046** | Eye-friendly palette, Sage theme & zero red word TTS highlight | Auto (`run-tests.ps1` / `test_server_mac.py`) | Verify `public/styles.css` contains no harsh `#e3120b` / `rgba(227,18,11)` tokens, defines `sepia-mode`/`sage-mode`/`dark-mode`, exposes `[data-theme-pick="sage"]`, and removes word-level red karaoke highlight hooks in `public/app.js`. | Calm low-glare reading themes across Light Paper, Warm Sepia, Soft Sage, and Warm Dark; TTS keeps steady sentence highlighting without red word flashing. |
| **TC-047** | UX & reading flow polish (P0-P2 interaction contracts) | Auto (`run-tests.ps1` / `test_server_mac.py`) | Verify zero blocking `prompt()`/`confirm()` calls, natural `dblclick` word-card lookup (`[data-play-sent]` superscript playback), non-fighting scroll (`#btnFollowSpeaking`), `AbortController` Tutor stop, inline note editor, undoable shelf delete, resizable splitters, per-paragraph translation toggle, bidirectional chat anchors, continue-reading bar, and `2px` scroll progress line. | All 8 reading flow and micro-interaction enhancements remain wired with zero native dialog interruptions or gesture conflicts. |
| **TC-048** | Voice Q&A spoken grammar & pronunciation coaching contract | Auto (`test_backend.py`) | Verify `speaking_feedback` (`native_expression`, `grammar_and_wording`, `pronunciation_and_delivery`) across `backend/agy_prompts.py` and `public/gemini.js`, plus `#chkVoiceOralCoach` and `.oral-coach-card` (`[data-speak-oral-idx]`) in `public/index.html` and `public/modules/*`. | Voice Q&A sessions diagnose spoken grammar, naturalness, and pronunciation with 1-click native audio demonstration and vocab saving. |
| **TC-049** | Atomic batch metadata patch, v2 summary fields & batch delete (`POST /api/articles/batch`) | Auto (`run-tests.ps1` / `test_server_mac.py`) | Seed 2 articles + cached WAV, patch `starred`, `archived`, `issueTitle`, `addTags`, and `removeTags` via `POST /api/articles/batch`, inspect `GET /api/articles?summary=1` (`firstPreviewEn`, `firstPreviewZh`), then batch-delete both articles. | `updated: 2` persisted without hydrating full prose on client; v2 shelf index reflects all fields; batch delete removes JSONs and cached WAVs (`404`). |
| **TC-050** | High-efficiency bookshelf management UI & workflow contracts | Auto (`run-tests.ps1` / `test_server_mac.py`) | Verify dual-dimension sidebar (`#btnDimCategory` / `#btnDimIssue`), compact list view (`#btnLayoutList`), `#quickPeekModal`, `#batchActionBar`, `#batchEditModal`, `mergeSelectedArticles`, `findExistingDuplicateArticle`, and zero native `prompt()`/`confirm()`. | All 4 bookshelf management modules and keyboard triage hooks are wired cleanly across HTML, CSS, and JS. |
| **TC-051** | Full library `.zip` backup export, cross-device smart merge restore & Zip-Slip protection | Auto (`run-tests.ps1` / `test_server_mac.py`) | Export full library + PDFs + client settings via `POST /api/backup/export`, verify `PK` ZIP payload, assert HTTP `400` on Zip-Slip (`../../evil.json`), mutate local state, and run `POST /api/backup/import?mode=merge`. | Missing PDFs restored, higher `progressPct` / `srsLevel` / `starred` / `chatHistory` preserved, tags & sentence annotations unioned non-destructively, and Zip-Slip blocked. |
| **TC-052** | Server-side millisecond full-text search & backend-linked AI cancel (`GET /api/articles/search`, `POST /api/antigravity/cancel/<jobId>`) | Auto (`run-tests.ps1` / `test_server_mac.py`) | Query `GET /api/articles/search?q=...` against deep unhydrated body sentences & vocabulary items, and verify `POST /api/antigravity/cancel/<jobId>` endpoint & frontend `AbortSignal` hook. | Returns matched article IDs, `matchZone`, sentence index, and contextual snippets without full-library browser hydration; cancel endpoint cleanly terminates/disposes in-flight workers. |
| **TC-053** | Native ES Module & Domain CSS modular architecture linker contract | Auto (`test_backend.py`) | Verify `<script type="module" src="/app.js">`, parallel domain CSS links (`/css/{bookshelf,reader-tutor,modals}.css`), per-module line budgets (`<= 2200` lines), zero `hydrateFullSearchIndexInBackground`, and static ES module `import`/`export` symbol resolution across all `public/modules/*.js`. | Zero unresolved imports or unimported cross-module symbols; every frontend JS and CSS module stays within maintainable domain boundaries. |
| **TC-054** | Modular Python backend architecture & maintainability contract | Auto (`test_backend.py`) | Verify legacy `server.ps1` is retired, every module in `backend/*.py` + `server.py` compiles cleanly (`py_compile`), declares `from __future__ import annotations`, stays `<= 500` lines, imports without circular dependencies, and constructs an isolated `AppContext`. | Clean single-responsibility Python package (`backend/`) with zero global state leakage and maintainable per-module size bounds. |
| **TC-055** | Windows portable Python 3.12 runtime & native helper bridge | Auto (`run-tests.ps1` / `test_backend.py`, Windows) | Verify `scripts/ensure-python-win.ps1` resolves `.runtime/python-win/python.exe` idempotently with patched `python312._pth` (`..\..`), and verify `LocalTtsService` generates valid RIFF WAV audio via `scripts/windows/local-tts.ps1`. | Zero-admin portable Python 3.12 runs out of the box without system Python installation, and Windows native TTS/PDF helpers succeed cleanly. |
| **TC-056** | Loopback CSRF, DNS-rebinding, SSRF, payload cap & SHA-256 hardening | Auto (`test_backend.py`) | Verify foreign `Origin` (`403`), foreign `Host` (`403`), trusted Tauri `http://tauri.localhost` origin (`200`), `/api/gemini-proxy` loopback SSRF rejection (`400`), oversized `Content-Length` rejection (`413`), and pinned official SHA-256 hashes in `scripts/ensure-python-win.ps1`. | All security boundaries enforce strict local-only access and deterministic integrity checks without blocking Tauri desktop WebView calls. |
| **TC-057** | Pure-stdlib Microsoft Edge `Online (Natural)` Neural TTS & cache lifecycle | Auto (`test_backend.py`) | Verify `Sec-MS-GEC` v2 token format, `GET /api/edge-tts/voices` (`>= 28` neural voices), live `POST /api/edge-tts/synthesize` MP3 generation & local disk cache hit (`< 80ms`), cascading `.mp3` deletion on article delete, and frontend `ensureEdgeVoicesLoaded` / `prefetchEdgeSentence` hooks. | Delivers all 300+ Edge natural multilingual voices inside standalone Tauri WebView2/WKWebView with local MP3 disk caching and `N+1` prefetching. |
| **TC-058** | Tauri v2 native desktop app architecture & live Windows `.exe` smoke test | Auto (`test_backend.py`) | Validate `src-tauri/` config, macOS `Info.plist` (`NSMicrophoneUsageDescription`), 8-bit RGBA PNG + `.icns` icons, Windows/macOS build scripts, and on Windows run `.runtime/desktop/AI Reader.exe` in `AI_READER_DESKTOP_SMOKE_TEST=1` mode against an isolated temp folder. | Native `.exe` launches its owned Python Sidecar, renders WebView2, writes verified receipt JSON, exits `0`, and terminates its Sidecar PID with `0` stray processes. |
