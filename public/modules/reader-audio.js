// Reader Stage, Bilingual Typography, Multi-Engine TTS, Docked PDF Split-Screen & Dictation Studio

import {
  state,
  el,
  LAST_OPENED_ART_KEY,
  PANE_WIDTHS_KEY,
  TYPO_STORAGE_KEY,
  SERIF_FONT_STACK,
  SANS_FONT_STACK,
  VOICE_PREF_STORAGE_KEY,
  NEURAL_VOICE_RE,
  SILENT_WAV_DATA_URI,
} from "./state.js";
import {
  showToast,
  escapeHtml,
  renderSimpleMarkdown,
  openModal,
  closeModal,
  downloadBlobFile,
  requireApiKeyOrOpenSettings,
  ensureFullArticleLoaded,
  saveArticleToDisk,
  buildFlatSentences,
  getLanguageMeta,
  getDifficultyMeta,
  normalizeArticleRecord,
  updateReaderMorePopoverActions,
  scheduleProgressSave,
  aiRateSingleArticle,
  closeAllStudioPopovers,
} from "./utils.js";
import { renderArticleShelf, commitPendingArticleDeletion } from "./bookshelf.js";
import {
  getSortedVocabMatchers,
  renderSentenceBodyWithVocab,
  computeArticleCoverageMeta,
  showVocabHitPopover,
  hideVocabHitPopover,
  hideQuickWordPopover,
  extractClickedWordAtPoint,
  openQuickWordCard,
  addVocabEntry,
} from "./vocab-srs.js";
import { renderChatHistory, submitTutorQuestion, resetShadowingRecordingState } from "./tutor-practice.js";
export function switchMainView(viewName) {
  state.activeView = viewName === "reader" ? "reader" : "shelf";
  closeAllStudioPopovers();
  if (state.activeView === "shelf") {
    stopAllPlayback();
  }
  if (el.shelfPage) el.shelfPage.classList.toggle("hidden", state.activeView !== "shelf");
  if (el.readerWorkspace) el.readerWorkspace.classList.toggle("hidden", state.activeView !== "reader");
  if (el.btnNavShelf) el.btnNavShelf.classList.toggle("active", state.activeView === "shelf");
  if (el.btnNavReader) el.btnNavReader.classList.toggle("active", state.activeView === "reader");
  if (state.activeView === "shelf") {
    renderArticleShelf();
  } else {
    // Pre-warm a standby Tutor worker matching the user's selected model so first Q&A streams with zero cold start
    window.GeminiService.warmAntigravityWorkers({ taskType: "ask", count: 1, fastParse: false });
  }
}

export function updateReaderDoneButton() {
  if (!el.btnToggleArticleDone || !state.currentArticle) return;
  const isDone = state.currentArticle.studyStatus === "done";
  el.btnToggleArticleDone.classList.toggle("active", isDone);
  el.btnToggleArticleDone.textContent = isDone ? "✓ 已精读" : "✓ 已学";
}

export function isCurrentArticleFromPdf() {
  return Boolean(state.currentArticle && /\.pdf$/i.test(String(state.currentArticle.sourceFile || "")));
}

export function updatePdfOriginButtonVisibility() {
  if (!el.btnTogglePdfOrigin) return;
  const hasPdf = isCurrentArticleFromPdf();
  el.btnTogglePdfOrigin.classList.toggle("hidden", !hasPdf);
  el.btnTogglePdfOrigin.classList.toggle("active", hasPdf && state.isPdfSplitOpen);
}

// Word-level red karaoke highlighting is disabled during TTS so sentence text stays steady and eye-friendly.
export function clearActiveKaraoke() {
  state.activeKaraokeSentIdx = -1;
}

export async function selectArticle(articleId, switchToReader = false) {
  stopAllPlayback();
  hideVocabHitPopover();
  hideQuickWordPopover();
  let found = state.articles.find((a) => a.id === articleId) || state.articles[0];
  if (!found) return;
  if (switchToReader && found._isSummary) {
    found = (await ensureFullArticleLoaded(found.id)) || found;
  }
  if (state.openParaZhArticleId !== found.id) {
    state.openParaZhArticleId = found.id;
    state.openParaZhSet.clear();
  }
  state.userDetachedScroll = false;
  el.btnFollowSpeaking?.classList.add("hidden");
  normalizeArticleRecord(found);
  state.currentArticle = found;
  if (switchToReader) {
    localStorage.setItem(LAST_OPENED_ART_KEY, state.currentArticle.id);
  }

  if (el.navReaderTitle) {
    el.navReaderTitle.textContent = state.currentArticle.title;
  }
  if (!switchToReader && state.currentArticle._isSummary) {
    // Lightweight pre-selection on initial shelf boot: skip rendering hidden reader DOM until user enters Reader
    if (state.activeView === "shelf") renderArticleShelf();
    return;
  }

  state.flatSentences = buildFlatSentences(state.currentArticle);
  const restoredIdx = Math.max(
    0,
    Math.min(Math.max(0, state.flatSentences.length - 1), state.currentArticle.lastSentenceIdx || 0)
  );
  state.currentSentenceIdx = restoredIdx;
  clearSelectedPhrase();

  updateReaderDoneButton();
  updateReaderMorePopoverActions();
  updatePdfOriginButtonVisibility();
  populateBrowserVoicePicker();
  renderCurrentArticleBody();
  renderChatHistory();
  syncMediaSessionMetadata();

  if (state.isPdfSplitOpen) {
    if (isCurrentArticleFromPdf()) {
      togglePdfSplitDrawer(true);
    } else {
      togglePdfSplitDrawer(false);
    }
  }

  if (switchToReader) {
    switchMainView("reader");
    updateAnchorSentenceUI(restoredIdx, restoredIdx > 0, false);
    requestAnimationFrame(() => updateReaderScrollProgress());
  } else {
    updateAnchorSentenceUI(restoredIdx, false, false);
    if (state.activeView === "shelf") {
      renderArticleShelf();
    }
  }
}

export function renderCurrentArticleBody() {
  if (!state.currentArticle) return;
  let globalCounter = 0;
  const vocabMatchers = getSortedVocabMatchers();
  const annotations = state.currentArticle.annotations || {};

  const paragraphsHtml = (state.currentArticle.paragraphs || [])
    .map((p, pIdx) => {
      const paraNotes = [];
      const sentencesHtml = (p.sentences || [])
        .map((s) => {
          const idx = globalCounter++;
          const ann = annotations[String(idx)] || {};
          const hlCls = ann.color ? ` hl-${escapeHtml(ann.color)}` : "";
          if (ann.note) {
            paraNotes.push({ idx, note: ann.note });
          }
          return `<span class="ed-sentence${hlCls}" data-sent-idx="${idx}"><sup class="ed-sentence-num" data-play-sent="${idx}" title="点击朗读本句（Shift+点击从本句连续朗读）">${idx + 1}</sup><span class="ed-sent-body">${renderSentenceBodyWithVocab(
            s.en,
            vocabMatchers
          )}</span></span> `;
        })
        .join("");

      const notesHtml = paraNotes
        .map(
          (n) => `
          <div class="ed-user-note" data-note-sent="${n.idx}">
            <div><strong>📝 句 #${n.idx + 1} 批注：</strong>${escapeHtml(n.note)}</div>
            <div class="ed-user-note-actions">
              <button type="button" class="btn-mini" data-edit-note="${n.idx}">编辑</button>
              <button type="button" class="btn-mini" data-del-note="${n.idx}">删除</button>
            </div>
          </div>`
        )
        .join("");

      const zhJoined = (p.sentences || [])
        .map((s) => escapeHtml(s.zh || ""))
        .filter(Boolean)
        .join(" ");

      const paraToggleBtn = zhJoined
        ? `<button type="button" class="ed-para-zh-btn" data-toggle-para-zh="${pIdx}" title="单独展开或收起本段中文译文">译</button>`
        : "";
      const openCls = state.openParaZhSet.has(pIdx) ? " para-zh-open" : "";

      return `
        <div class="ed-paragraph${openCls}" data-para-idx="${pIdx}">
          <div class="ed-en-block">${sentencesHtml}${paraToggleBtn}</div>
          ${notesHtml}
          ${zhJoined ? `<div class="ed-zh-block">${zhJoined}</div>` : ""}
        </div>
      `;
    })
    .join("");

  const vocabHtml =
    state.currentArticle.vocabulary && state.currentArticle.vocabulary.length > 0
      ? `
    <div class="ed-vocab-section">
      <div class="ed-vocab-heading">📌 AI 提炼的地道表达与句法亮点</div>
      <div class="vocab-cards-grid">
        ${state.currentArticle.vocabulary
          .map(
            (v, vIdx) => `
          <div class="vocab-card">
            <div class="vocab-card-top">
              <span class="vocab-word">${escapeHtml(v.word)}</span>
              <span class="vocab-phonetic">${escapeHtml(v.phonetic || "")}</span>
            </div>
            <div class="vocab-meaning">${escapeHtml(v.meaning_zh)}</div>
            <div class="vocab-note">${escapeHtml(v.economist_usage || "")}</div>
            <div class="vocab-card-actions">
              <button class="btn-mini" data-vocab-speak="${vIdx}">🔊 朗读</button>
              <button class="btn-mini" data-vocab-save="${vIdx}">⭐ 加入生词本</button>
            </div>
          </div>
        `
          )
          .join("")}
      </div>
    </div>
  `
      : "";

  const readerLangMeta = getLanguageMeta(state.currentArticle.lang);
  const readerDiffMeta = getDifficultyMeta(state.currentArticle.difficulty);
  const covMeta = computeArticleCoverageMeta(vocabMatchers);
  const coverageBadgeHtml = `<span class="badge-coverage" id="articleCoverageBadge" title="基于你生词本中的待掌握词条估算本文熟词覆盖度">📊 熟词覆盖 ${
    covMeta.coveragePct
  }%${covMeta.activeHits > 0 ? ` · 命中生词本 ${covMeta.activeHits} 词` : ""}</span>`;
  const readerDiffHtml = readerDiffMeta.level
    ? `<span class="badge-diff ${readerDiffMeta.cls}" title="${escapeHtml(
        state.currentArticle.difficulty_reason || readerDiffMeta.fullLabel
      )}">${escapeHtml(readerDiffMeta.fullLabel)}</span>` +
      (state.currentArticle.difficulty_reason
        ? `<span class="ed-diff-reason">${escapeHtml(state.currentArticle.difficulty_reason)}</span>`
        : "")
    : `<button class="badge-diff-btn" id="btnReaderAiRate">✨ AI 评定难度</button>`;
  el.articleContainer.innerHTML = `
    <div class="ed-top-rule"></div>
    <div class="ed-section">
      <span>${escapeHtml(state.currentArticle.section || state.currentArticle.category || "Article")}${
    state.currentArticle.pageRange ? ` · ${escapeHtml(state.currentArticle.pageRange)}` : ""
  }</span>
    </div>
    <h1 class="ed-title">${escapeHtml(state.currentArticle.title)}</h1>
    ${state.currentArticle.subtitle ? `<p class="ed-subtitle">${escapeHtml(state.currentArticle.subtitle)}</p>` : ""}
    <div class="ed-meta-row">
      <span class="badge-lang">${escapeHtml(readerLangMeta.flag)} ${escapeHtml(readerLangMeta.shortLabel)}</span>
      ${readerDiffHtml}
      ${coverageBadgeHtml}
    </div>
    ${
      state.currentArticle.summary_zh
        ? `<div class="ed-summary-box">
             <div class="ed-summary-title">📖 中文背景导读</div>
             <div>${escapeHtml(state.currentArticle.summary_zh)}</div>
           </div>`
        : ""
    }
    ${paragraphsHtml}
    ${vocabHtml}
  `;

  // Bind reader header AI difficulty rating button if article is unrated
  const readerRateBtn = document.getElementById("btnReaderAiRate");
  if (readerRateBtn) {
    readerRateBtn.addEventListener("click", () => {
      aiRateSingleArticle(state.currentArticle.id, readerRateBtn);
    });
  }

  // Bind sentence superscript number click for intentional playback (Shift+Click for continuous)
  el.articleContainer.querySelectorAll("[data-play-sent]").forEach((numEl) => {
    numEl.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const sIdx = parseInt(numEl.getAttribute("data-play-sent"), 10);
      if (Number.isNaN(sIdx)) return;
      updateAnchorSentenceUI(sIdx, false, true);
      playSentenceAt(sIdx, Boolean(ev.shiftKey));
    });
  });

  // Bind per-paragraph translation toggle in monolingual mode (P1-6)
  el.articleContainer.querySelectorAll("[data-toggle-para-zh]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const pIdx = parseInt(btn.getAttribute("data-toggle-para-zh"), 10);
      if (Number.isNaN(pIdx)) return;
      const paraEl = btn.closest(".ed-paragraph");
      if (!paraEl) return;
      const nowOpen = !paraEl.classList.contains("para-zh-open");
      paraEl.classList.toggle("para-zh-open", nowOpen);
      if (nowOpen) state.openParaZhSet.add(pIdx);
      else state.openParaZhSet.delete(pIdx);
    });
  });

  // Bind sentence click & natural double-click word lookup (P0-1)
  el.articleContainer.querySelectorAll(".ed-sentence").forEach((span) => {
    const idx = parseInt(span.getAttribute("data-sent-idx"), 10);
    span.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-play-sent]") || ev.target.closest("[data-toggle-para-zh]")) return;
      if (ev.altKey) {
        ev.preventDefault();
        ev.stopPropagation();
        updateAnchorSentenceUI(idx, false, true);
        const picked = extractClickedWordAtPoint(ev.clientX, ev.clientY);
        if (picked) {
          openQuickWordCard({
            word: picked.word,
            sentence: state.flatSentences[idx]?.en || "",
            anchorRect: picked.rect,
          });
        }
        return;
      }
      const vocabHit = ev.target.closest(".ed-vocab-hit");
      if (vocabHit) {
        ev.stopPropagation();
        const vIdx = parseInt(vocabHit.getAttribute("data-vocab-hit"), 10);
        showVocabHitPopover(vocabHit, vIdx);
        updateAnchorSentenceUI(idx, false, true);
        return;
      }
      // Don't override if user is dragging a text selection
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;
      updateAnchorSentenceUI(idx, false, true);
      if (state.isPlayingArticle) {
        playSentenceAt(idx, true);
      }
    });

    span.addEventListener("dblclick", (ev) => {
      if (ev.target.closest("[data-play-sent]") || ev.target.closest("[data-toggle-para-zh]")) return;
      const sel = window.getSelection();
      const rawSel = sel ? sel.toString().trim() : "";
      const cleanWord = rawSel.replace(/^['"“”‘’(\[{]+|['"“”‘’)\]}.,!?;:]+$/g, "").trim();
      if (cleanWord && cleanWord.length >= 2 && cleanWord.length <= 36 && !/\s/.test(cleanWord)) {
        state.lastDblClickLookupTs = Date.now();
        el.selectionToolbar.classList.add("hidden");
        updateAnchorSentenceUI(idx, false, true);
        const anchorRect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
        openQuickWordCard({
          word: cleanWord,
          sentence: state.flatSentences[idx]?.en || "",
          anchorRect,
        });
      }
    });
  });

  // Bind hover preview on in-text saved vocabulary highlights
  el.articleContainer.querySelectorAll(".ed-vocab-hit").forEach((markEl) => {
    markEl.addEventListener("mouseenter", () => {
      const vIdx = parseInt(markEl.getAttribute("data-vocab-hit"), 10);
      showVocabHitPopover(markEl, vIdx);
    });
  });

  // Bind click-to-toggle peek on blurred Chinese translation blocks
  el.articleContainer.querySelectorAll(".ed-zh-block").forEach((zhEl) => {
    zhEl.addEventListener("click", () => {
      if (document.body.classList.contains("blur-zh")) {
        zhEl.classList.toggle("peek-revealed");
      }
    });
  });

  // Bind personal sentence note edit/delete buttons
  el.articleContainer.querySelectorAll("[data-edit-note]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sIdx = parseInt(btn.getAttribute("data-edit-note"), 10);
      openInlineSentenceNoteEditor(sIdx);
    });
  });
  el.articleContainer.querySelectorAll("[data-del-note]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const sIdx = parseInt(btn.getAttribute("data-del-note"), 10);
      if (!state.currentArticle?.annotations?.[String(sIdx)]) return;
      delete state.currentArticle.annotations[String(sIdx)].note;
      if (!state.currentArticle.annotations[String(sIdx)].color) {
        delete state.currentArticle.annotations[String(sIdx)];
      }
      await saveArticleToDisk(state.currentArticle);
      renderCurrentArticleBody();
      updateAnchorSentenceUI(state.currentSentenceIdx, false, false);
      showToast("已删除该句批注");
    });
  });

  // Bind bottom vocab card actions
  el.articleContainer.querySelectorAll("[data-vocab-speak]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = state.currentArticle.vocabulary[parseInt(btn.getAttribute("data-vocab-speak"), 10)];
      if (v) speakSnippet(v.word, false, btn);
    });
  });

  el.articleContainer.querySelectorAll("[data-vocab-save]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = state.currentArticle.vocabulary[parseInt(btn.getAttribute("data-vocab-save"), 10)];
      if (v) {
        const wLower = String(v.word || "").toLowerCase();
        const hitSent = state.flatSentences.find((s) => String(s.en || "").toLowerCase().includes(wLower));
        addVocabEntry({
          word: v.word,
          meaning_zh: `${v.meaning_zh} (${v.economist_usage || ""})`,
          source_sentence: hitSent ? hitSent.en : state.currentArticle.subtitle || state.currentArticle.title,
          article_title: state.currentArticle.title,
        });
      }
    });
  });
}

export function scrollSentenceComfortably(span, forceCenter = false) {
  if (!span || !el.readerPane) return;
  const paneRect = el.readerPane.getBoundingClientRect();
  if (!paneRect.height) return;
  const spanRect = span.getBoundingClientRect();
  const topSafe = paneRect.top + 66;
  const bottomSafe = paneRect.bottom - Math.max(92, paneRect.height * 0.24);
  if (!forceCenter && spanRect.top >= topSafe && spanRect.bottom <= bottomSafe) {
    return;
  }
  const targetOffset = forceCenter ? paneRect.height * 0.36 : paneRect.height * 0.28;
  const delta = spanRect.top - (paneRect.top + targetOffset);
  state.programmaticScrollUntil = Date.now() + 580;
  el.readerPane.scrollTo({
    top: Math.max(0, el.readerPane.scrollTop + delta),
    behavior: "smooth",
  });
}

export function updateReaderScrollProgress() {
  if (!el.readerPane) return;
  const maxScroll = el.readerPane.scrollHeight - el.readerPane.clientHeight;
  const pct = maxScroll <= 2 ? 100 : Math.min(100, Math.max(0, (el.readerPane.scrollTop / maxScroll) * 100));
  if (el.readerScrollProgressFill) {
    el.readerScrollProgressFill.style.width = `${pct.toFixed(1)}%`;
  }

  if (!state.isPlayingArticle || Date.now() <= state.programmaticScrollUntil) return;
  const activeSpan = el.articleContainer?.querySelector(`.ed-sentence[data-sent-idx="${state.currentSentenceIdx}"]`);
  if (!activeSpan) return;
  const paneRect = el.readerPane.getBoundingClientRect();
  const sRect = activeSpan.getBoundingClientRect();
  const outOfView = sRect.bottom < paneRect.top + 56 || sRect.top > paneRect.bottom - 24;
  if (outOfView) {
    state.userDetachedScroll = true;
    if (el.btnFollowSpeaking) {
      el.btnFollowSpeaking.textContent = `📍 回到第 #${state.currentSentenceIdx + 1} 句`;
      el.btnFollowSpeaking.classList.remove("hidden");
    }
  } else if (state.userDetachedScroll) {
    state.userDetachedScroll = false;
    el.btnFollowSpeaking?.classList.add("hidden");
  }
}

export function jumpToSentenceAndFlash(targetIdx) {
  if (!state.flatSentences.length) return;
  const clamped = Math.max(0, Math.min(state.flatSentences.length - 1, targetIdx));
  state.userDetachedScroll = false;
  el.btnFollowSpeaking?.classList.add("hidden");
  updateAnchorSentenceUI(clamped, false, true);
  const span = el.articleContainer?.querySelector(`.ed-sentence[data-sent-idx="${clamped}"]`);
  if (span) {
    scrollSentenceComfortably(span, true);
    span.classList.remove("flash-locate");
    void span.offsetWidth;
    span.classList.add("flash-locate");
    setTimeout(() => span.classList.remove("flash-locate"), 1200);
  }
}

export function updateAnchorSentenceUI(idx, scrollIntoView = true, persistProgress = true) {
  if (!state.flatSentences.length) return;
  const clamped = Math.max(0, Math.min(state.flatSentences.length - 1, idx));
  const prevIdx = state.currentSentenceIdx;
  state.currentSentenceIdx = clamped;

  if (prevIdx !== clamped) {
    resetShadowingRecordingState();
  }

  let activeSpan = null;
  el.articleContainer.querySelectorAll(".ed-sentence").forEach((span) => {
    const sIdx = parseInt(span.getAttribute("data-sent-idx"), 10);
    const isAct = sIdx === clamped;
    span.classList.toggle("active", isAct);
    if (isAct) activeSpan = span;
  });

  if (activeSpan && scrollIntoView) {
    if (state.isPlayingArticle && state.userDetachedScroll) {
      if (el.btnFollowSpeaking) {
        el.btnFollowSpeaking.textContent = `📍 回到第 #${clamped + 1} 句`;
        el.btnFollowSpeaking.classList.remove("hidden");
      }
    } else {
      scrollSentenceComfortably(activeSpan, false);
    }
  }

  const sentObj = state.flatSentences[clamped];
  el.anchorIndexLabel.textContent = `#${clamped + 1} / ${state.flatSentences.length}`;
  el.anchorSentenceText.textContent = sentObj ? sentObj.en : "";

  if (state.isDictationActive) {
    syncDictationPanelToSentence();
  }

  if (persistProgress && state.currentArticle) {
    localStorage.setItem(LAST_OPENED_ART_KEY, state.currentArticle.id);
    scheduleProgressSave(state.currentArticle, clamped, state.flatSentences.length);
  }
}

// Gemini TTS Audio Queue & N+1 Prefetching
export function getSentenceCacheKey(articleId, sentIdx) {
  return `${articleId}_s${sentIdx}`;
}

function revokeOwnedBlobSrc(audioEl) {
  if (audioEl?._ownedBlobUrl) {
    try { URL.revokeObjectURL(audioEl._ownedBlobUrl); } catch {}
    audioEl._ownedBlobUrl = "";
  }
}

function assignOwnedBlobSrc(audioEl, blob) {
  revokeOwnedBlobSrc(audioEl);
  const url = URL.createObjectURL(blob);
  audioEl._ownedBlobUrl = url;
  audioEl.src = url;
  return url;
}

function resetAudioEl(audioEl) {
  if (!audioEl) return;
  audioEl.ontimeupdate = null;
  audioEl.onended = null;
  audioEl.onerror = null;
  audioEl.pause();
  revokeOwnedBlobSrc(audioEl);
}

export function unlockAudioElements() {
  if (state.audioGestureUnlocked) return;
  state.audioGestureUnlocked = true;
  for (const a of [state.articleAudio, state.tutorAudio]) {
    try {
      a.src = SILENT_WAV_DATA_URI;
      const p = a.play();
      if (p && typeof p.then === "function") {
        p.then(() => { if (a.src === SILENT_WAV_DATA_URI) a.pause(); }).catch(() => {});
      }
    } catch {}
  }
}

export function updatePlayButtonUI() {
  if (state.isPlayingArticle) {
    el.playBtnIcon.textContent = "⏸";
    el.playBtnLabel.textContent = "暂停";
  } else {
    el.playBtnIcon.textContent = "▶";
    el.playBtnLabel.textContent = "朗读";
  }
}

export function shouldUseBrowserTts() {
  const mode = el.selectTtsEngine ? el.selectTtsEngine.value : "auto";
  if (mode === "browser") return true;
  if (mode === "gemini") return false;
  const s = window.GeminiService.getSettings();
  return !s.apiKey;
}

export async function openInSystemBrowser() {
  showToast("正在用系统默认浏览器打开 http://localhost:8765/（支持真实声音与麦克风）…", 4500);
  try {
    const res = await fetch("/api/open-browser", { method: "POST" });
    if (!res.ok) throw new Error("HTTP " + res.status);
  } catch {
    showToast("请手动在 Chrome / Edge 地址栏打开 http://localhost:8765/", 5000);
  }
}

export function getSavedVoicePrefs() {
  try {
    return JSON.parse(localStorage.getItem(VOICE_PREF_STORAGE_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

export function saveVoicePrefForLang(langCode, voiceName) {
  const prefs = getSavedVoicePrefs();
  const key = String(langCode || "en-GB").toLowerCase();
  if (voiceName) {
    prefs[key] = voiceName;
  } else {
    delete prefs[key];
  }
  localStorage.setItem(VOICE_PREF_STORAGE_KEY, JSON.stringify(prefs));
  state.edgePrefetchedKeys.clear();
}

export async function ensureEdgeVoicesLoaded() {
  if (state.edgeVoicesLoaded || state.edgeVoicesLoading) return state.edgeNeuralVoices;
  state.edgeVoicesLoading = true;
  try {
    const res = await fetch("/api/edge-tts/voices");
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.voices) && data.voices.length > 0) {
        state.edgeNeuralVoices = data.voices.map((v) => ({
          name: String(v.friendlyName || v.shortName || ""),
          shortName: String(v.shortName || ""),
          lang: String(v.locale || "en-GB"),
          gender: String(v.gender || ""),
          isEdgeBackend: true,
        }));
        state.edgeVoicesLoaded = true;
      }
    }
  } catch {
    // Keep browser/offline voices available when network or backend catalog is unreachable
  } finally {
    state.edgeVoicesLoading = false;
    populateBrowserVoicePicker();
  }
  return state.edgeNeuralVoices;
}

function getMergedSpeechVoices() {
  const browserVoices = window.speechSynthesis ? window.speechSynthesis.getVoices() || [] : [];
  const merged = [];
  const seenNames = new Set();
  for (const v of state.edgeNeuralVoices || []) {
    if (!v || !v.name) continue;
    const key = v.name.toLowerCase();
    if (!seenNames.has(key)) {
      seenNames.add(key);
      merged.push(v);
    }
  }
  for (const bv of browserVoices) {
    if (!bv || !bv.name) continue;
    const key = bv.name.toLowerCase();
    if (!seenNames.has(key)) {
      seenNames.add(key);
      merged.push(bv);
    }
  }
  return merged;
}

export function populateBrowserVoicePicker() {
  if (!el.selectBrowserVoice) return;
  if (!state.edgeVoicesLoaded && !state.edgeVoicesLoading) {
    ensureEdgeVoicesLoaded();
  }
  const langCode = String(state.currentArticle?.lang || "en-GB").trim();
  const base = langCode.split(/[-_]/)[0].toLowerCase();
  const allVoices = getMergedSpeechVoices();
  const matching = allVoices.filter(
    (v) => String(v.lang || "").split(/[-_]/)[0].toLowerCase() === base
  );
  const pool = (matching.length > 0 ? matching : allVoices).slice().sort((a, b) => {
    const aExact = String(a.lang || "").replace("_", "-").toLowerCase() === langCode.toLowerCase() ? 0 : 1;
    const bExact = String(b.lang || "").replace("_", "-").toLowerCase() === langCode.toLowerCase() ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const aEdge = a.isEdgeBackend ? 0 : 1;
    const bEdge = b.isEdgeBackend ? 0 : 1;
    if (aEdge !== bEdge) return aEdge - bEdge;
    const aNeural = NEURAL_VOICE_RE.test(a.name) ? 0 : 1;
    const bNeural = NEURAL_VOICE_RE.test(b.name) ? 0 : 1;
    if (aNeural !== bNeural) return aNeural - bNeural;
    return String(a.name).localeCompare(String(b.name));
  });

  const prefs = getSavedVoicePrefs();
  const savedName = prefs[langCode.toLowerCase()] || prefs[base] || "";

  el.selectBrowserVoice.innerHTML =
    `<option value="">自动优选 (${escapeHtml(getLanguageMeta(langCode).shortLabel)})</option>` +
    pool
      .map((v) => {
        const cleanLabel = String(v.name || "")
          .replace(/^Microsoft\s+/i, "")
          .replace(/\s+Online\s*\(Natural\)\s*-\s*.+$/i, " (Natural)");
        return `<option value="${escapeHtml(v.name)}">${escapeHtml(cleanLabel)} [${escapeHtml(v.lang)}]</option>`;
      })
      .join("");

  const matchedSaved = pool.find((v) => v.name === savedName || (v.shortName && v.shortName === savedName));
  if (matchedSaved) {
    el.selectBrowserVoice.value = matchedSaved.name;
  } else {
    el.selectBrowserVoice.value = "";
  }
}

export function pickPreferredBrowserVoice(voices, targetLang) {
  if (!voices || !voices.length) return null;
  const norm = String(
    typeof targetLang === "boolean" ? (targetLang ? "zh-CN" : "en-GB") : targetLang || "en-GB"
  ).trim();
  const base = norm.split(/[-_]/)[0].toLowerCase();

  const prefs = getSavedVoicePrefs();
  const preferredName = prefs[norm.toLowerCase()] || prefs[base];
  if (preferredName) {
    const userChosen = voices.find((v) => v.name === preferredName || (v.shortName && v.shortName === preferredName));
    if (userChosen) return userChosen;
  }

  const exactMatch = (v) => String(v.lang || "").replace("_", "-").toLowerCase() === norm.toLowerCase();
  const baseMatch = (v) => String(v.lang || "").split(/[-_]/)[0].toLowerCase() === base;

  return (
    voices.find((v) => exactMatch(v) && v.isEdgeBackend) ||
    voices.find((v) => exactMatch(v) && NEURAL_VOICE_RE.test(v.name)) ||
    voices.find((v) => exactMatch(v)) ||
    voices.find((v) => baseMatch(v) && v.isEdgeBackend) ||
    voices.find((v) => baseMatch(v) && NEURAL_VOICE_RE.test(v.name)) ||
    voices.find((v) => baseMatch(v)) ||
    voices[0]
  );
}

function resolveVoiceSelectionForLang(langCode) {
  const norm = String(langCode || "en-GB").trim();
  const base = norm.split(/[-_]/)[0].toLowerCase();
  const prefs = getSavedVoicePrefs();
  const savedName = prefs[norm.toLowerCase()] || prefs[base] || "";
  if (!savedName) return { voiceId: "", localOsVoice: null };
  const merged = getMergedSpeechVoices();
  const matched = merged.find((v) => v.name === savedName || (v.shortName && v.shortName === savedName));
  if (matched?.isEdgeBackend) return { voiceId: matched.shortName || matched.name, localOsVoice: null };
  if (matched && !/Online\s*\(Natural\)|Neural/i.test(matched.name || "")) {
    return { voiceId: "", localOsVoice: matched };
  }
  return { voiceId: savedName, localOsVoice: null };
}

export function prefetchEdgeSentence(sentIdx) {
  if (!state.currentArticle || sentIdx < 0 || sentIdx >= state.flatSentences.length) return;
  const text = String(state.flatSentences[sentIdx]?.en || "").trim();
  if (!text) return;
  const langCode = String(state.currentArticle?.lang || "en-GB").trim();
  const { voiceId, localOsVoice } = resolveVoiceSelectionForLang(langCode);
  if (localOsVoice) return;
  const cacheKey = getSentenceCacheKey(state.currentArticle.id, sentIdx);
  const inflightKey = `${cacheKey}|${voiceId}`;
  if (state.edgePrefetchInFlight.has(inflightKey) || state.edgePrefetchedKeys.has(inflightKey)) return;

  state.edgePrefetchInFlight.add(inflightKey);
  fetch("/api/edge-tts/synthesize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice: voiceId, lang: langCode, cacheKey }),
  })
    .then((res) => {
      if (res.ok) { state.edgePrefetchedKeys.add(inflightKey); return res.arrayBuffer(); }
      return null;
    })
    .catch(() => {})
    .finally(() => { state.edgePrefetchInFlight.delete(inflightKey); });
}

function speakViaWebSpeechFallback(text, rate, langCode, chosenVoice, myToken, onEnded, onError) {
  window.speechSynthesis.cancel();
  // Keep steady sentence-level highlight without flashing word-level red highlights for eye comfort
  const utter = new SpeechSynthesisUtterance(text);
  if (chosenVoice && !chosenVoice.isEdgeBackend) {
    utter.voice = chosenVoice;
    utter.lang = chosenVoice.lang;
  } else {
    utter.lang = langCode;
  }
  utter.rate = rate || 1.0;
  utter.onend = () => {
    if (myToken !== undefined && myToken !== state.playbackSessionToken) return;
    clearActiveKaraoke();
    onEnded();
  };
  utter.onerror = (ev) => {
    if (ev.error === "canceled" || ev.error === "interrupted") return;
    if (myToken !== undefined && myToken !== state.playbackSessionToken) return;
    clearActiveKaraoke();
    onError(new Error("浏览器语音朗读出错: " + (ev.error || "unknown")));
  };
  window.speechSynthesis.speak(utter);
}

export async function speakViaLocalEngine(
  targetAudioEl,
  text,
  rate,
  targetLang,
  myToken,
  onEnded,
  onError,
  karaokeSentIdx = -1,
  cacheKey = ""
) {
  const langCode = String(
    typeof targetLang === "boolean" ? (targetLang ? "zh-CN" : "en-GB") : targetLang || "en-GB"
  ).trim();
  const browserVoices =
    !navigator.webdriver && window.speechSynthesis ? window.speechSynthesis.getVoices() || [] : [];
  const { voiceId, localOsVoice } = resolveVoiceSelectionForLang(langCode);

  // Honor explicit non-Edge OS voice choice only when user explicitly saved a local SpeechSynthesis voice
  if (localOsVoice && !navigator.webdriver) {
    speakViaWebSpeechFallback(text, rate, langCode, localOsVoice, myToken, onEnded, onError);
    return;
  }

  // Primary free engine: Microsoft Edge Online (Natural) Neural TTS via local Python sidecar with disk cache
  try {
    const res = await fetch("/api/edge-tts/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, voice: voiceId, lang: langCode, cacheKey }),
    });
    if (!res.ok) throw new Error("Edge 神经语音服务返回 HTTP " + res.status);
    const blob = await res.blob();
    if (myToken !== undefined && myToken !== state.playbackSessionToken) return;
    assignOwnedBlobSrc(targetAudioEl, blob);
    targetAudioEl.playbackRate = rate || 1.0;
    targetAudioEl.onerror = null;
    targetAudioEl.onended = () => {
      revokeOwnedBlobSrc(targetAudioEl);
      if (myToken !== undefined && myToken !== state.playbackSessionToken) return;
      clearActiveKaraoke();
      onEnded();
    };
    await targetAudioEl.play();
    targetAudioEl.onerror = () => {
      revokeOwnedBlobSrc(targetAudioEl);
      if (myToken !== undefined && myToken !== state.playbackSessionToken) return;
      clearActiveKaraoke();
      onError(new Error("音频解码播放失败"));
    };
    return;
  } catch {
    revokeOwnedBlobSrc(targetAudioEl);
    if (myToken !== undefined && myToken !== state.playbackSessionToken) return;
  }

  // Offline fallback 1: browser Web Speech API when voices are available
  if (browserVoices.length > 0 && !navigator.webdriver) {
    const fallbackVoice = pickPreferredBrowserVoice(browserVoices, langCode);
    speakViaWebSpeechFallback(text, rate, langCode, fallbackVoice, myToken, onEnded, onError);
    return;
  }

  // Offline fallback 2: OS local SAPI / macOS say WAV synthesis
  try {
    const res = await fetch("/api/local-tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, lang: langCode, preferChinese: langCode.toLowerCase().startsWith("zh") }),
    });
    if (!res.ok) throw new Error("本地语音服务返回 HTTP " + res.status);
    const blob = await res.blob();
    if (myToken !== undefined && myToken !== state.playbackSessionToken) return;
    assignOwnedBlobSrc(targetAudioEl, blob);
    targetAudioEl.playbackRate = rate || 1.0;
    targetAudioEl.onerror = null;
    targetAudioEl.onended = () => {
      revokeOwnedBlobSrc(targetAudioEl);
      if (myToken !== undefined && myToken !== state.playbackSessionToken) return;
      clearActiveKaraoke();
      onEnded();
    };
    await targetAudioEl.play();
  } catch (err) {
    revokeOwnedBlobSrc(targetAudioEl);
    if (myToken !== undefined && myToken !== state.playbackSessionToken) return;
    onError(err);
  }
}

export function stopAllPlayback() {
  state.playbackSessionToken++;
  state.isPlayingArticle = false;
  clearActiveKaraoke();
  resetAudioEl(state.articleAudio);
  resetAudioEl(state.tutorAudio);
  if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
  state.userDetachedScroll = false;
  el.btnFollowSpeaking?.classList.add("hidden");
  el.btnPlayPause?.classList.remove("is-synthesizing");
  updatePlayButtonUI();
}

export function pauseForInterruption() {
  if (state.isPlayingArticle) {
    state.wasPlayingBeforeInterrupt = true;
    el.btnResumeReading.classList.remove("hidden");
  }
  stopAllPlayback();
  el.ttsStatusText.textContent = "已暂停朗读 · 等待你提问";
}

export async function playSentenceAt(idx, continuous = true, rateOverride = null) {
  if (!state.currentArticle || !state.flatSentences[idx]) return;
  unlockAudioElements();
  const engineMode = el.selectTtsEngine ? el.selectTtsEngine.value : "auto";
  const useLocal = shouldUseBrowserTts();
  if (!useLocal && !requireApiKeyOrOpenSettings()) return;

  resetAudioEl(state.articleAudio);
  resetAudioEl(state.tutorAudio);
  if (window.speechSynthesis) window.speechSynthesis.cancel();

  const myToken = ++state.playbackSessionToken;
  state.isPlayingArticle = continuous;
  state.wasPlayingBeforeInterrupt = false;
  el.btnResumeReading.classList.add("hidden");
  updatePlayButtonUI();
  updateAnchorSentenceUI(idx, true);

  const sent = state.flatSentences[idx];
  const rate = typeof rateOverride === "number" && rateOverride > 0 ? rateOverride : parseFloat(el.selectSpeed.value) || 1.0;
  state.lastSentenceStartMs = Date.now();

  const handleArticleEndOrNextQueue = async () => {
    if (state.playlistQueue.length > 0 && state.playlistQueue[0] === state.currentArticle.id) {
      state.playlistQueue.shift();
    }
    updatePlaylistQueueUI();
    while (state.playlistQueue.length > 0) {
      const nextArtId = state.playlistQueue.shift();
      updatePlaylistQueueUI();
      if (state.articles.some((a) => a.id === nextArtId) && nextArtId !== state.currentArticle.id) {
        await selectArticle(nextArtId, true);
        showToast(`📻 连播下一篇：《${state.currentArticle.title}》`);
        playSentenceAt(0, true);
        return;
      }
    }
    state.isPlayingArticle = false;
    updatePlayButtonUI();
    el.ttsStatusText.textContent = "🎉 全文朗读完毕！";
  };

  const waitShadowingSilenceGap = async (elapsedMs) => {
    const gapMode = el.selectShadowGap ? el.selectShadowGap.value : "0";
    if (!gapMode || gapMode === "0") return true;
    let gapMs = 0;
    if (gapMode === "auto_1") gapMs = elapsedMs;
    else if (gapMode === "auto_1_3") gapMs = Math.round(elapsedMs * 1.3);
    else if (gapMode === "fixed_3") gapMs = 3000;
    gapMs = Math.max(1200, Math.min(18000, gapMs));

    const endAt = Date.now() + gapMs;
    while (Date.now() < endAt) {
      if (myToken !== state.playbackSessionToken) return false;
      const remainSec = Math.max(0, (endAt - Date.now()) / 1000);
      el.ttsStatusText.textContent = `🎙️ 跟读留白 ${remainSec.toFixed(1)}s… 请开口复述第 #${idx + 1} 句`;
      await new Promise((r) => setTimeout(r, 180));
    }
    return myToken === state.playbackSessionToken;
  };

  const handleSentenceFinished = async () => {
    if (myToken !== state.playbackSessionToken) return;
    state.articleAudio.ontimeupdate = null;
    const audioDurMs =
      Number.isFinite(state.articleAudio.duration) && state.articleAudio.duration > 0
        ? Math.round((state.articleAudio.duration * 1000) / Math.max(0.5, rate))
        : Date.now() - state.lastSentenceStartMs;
    state.lastSentenceDurationMs = Math.max(1400, Math.min(16000, audioDurMs));
    if (!continuous) {
      state.isPlayingArticle = false;
      updatePlayButtonUI();
      el.ttsStatusText.textContent = `第 ${idx + 1} 句朗读完毕`;
      return;
    }
    const stillValid = await waitShadowingSilenceGap(state.lastSentenceDurationMs);
    if (!stillValid) return;

    if (state.isLoopingSentence) {
      playSentenceAt(idx, true);
    } else if (idx + 1 < state.flatSentences.length) {
      playSentenceAt(idx + 1, true);
    } else {
      handleArticleEndOrNextQueue();
    }
  };

  const articleLang = state.currentArticle?.lang || "en-GB";
  const articleLangMeta = getLanguageMeta(articleLang);

  const sentCacheKey = getSentenceCacheKey(state.currentArticle.id, idx);

  if (useLocal) {
    el.ttsStatusText.textContent = `🔊 Edge 自然神经语音 (${articleLangMeta.shortLabel}) 第 ${idx + 1}/${state.flatSentences.length} 句`;
    if (continuous && !state.isLoopingSentence && idx + 1 < state.flatSentences.length) {
      prefetchEdgeSentence(idx + 1);
      if (idx === 0 && idx + 2 < state.flatSentences.length) {
        prefetchEdgeSentence(idx + 2);
      }
    }
    await speakViaLocalEngine(
      state.articleAudio,
      sent.en,
      rate,
      articleLang,
      myToken,
      handleSentenceFinished,
      (err) => {
        if (myToken !== state.playbackSessionToken) return;
        state.isPlayingArticle = false;
        updatePlayButtonUI();
        el.ttsStatusText.textContent = "本地语音出错: " + err.message;
        showToast(err.message);
      },
      idx,
      sentCacheKey
    );
    return;
  }

  if (engineMode === "auto" && Date.now() < state.geminiTtsCooldownUntil) {
    el.ttsStatusText.textContent = `🔊 Edge 神经语音续播 (${articleLangMeta.shortLabel}) 第 ${idx + 1}/${state.flatSentences.length} 句（Gemini 额度冷却中）`;
    if (continuous && !state.isLoopingSentence && idx + 1 < state.flatSentences.length) {
      prefetchEdgeSentence(idx + 1);
    }
    await speakViaLocalEngine(
      state.articleAudio,
      sent.en,
      rate,
      articleLang,
      myToken,
      handleSentenceFinished,
      (err) => {
        if (myToken !== state.playbackSessionToken) return;
        state.isPlayingArticle = false;
        updatePlayButtonUI();
        showToast(err.message);
      },
      idx,
      sentCacheKey
    );
    return;
  }

  const cacheKey = getSentenceCacheKey(state.currentArticle.id, idx);
  const s = window.GeminiService.getSettings();
  const voice = s.ttsVoice || "Kore";
  const accent = s.ttsAccentMode || "verbatim";
  const effectiveSentKey = `${cacheKey}_${voice}_${accent}`;

  try {
    // 1. Reuse already-cached single-sentence WAV on disk with 0 API calls
    let blobUrl = null;
    let cachedLocalBlob = null;
    let playedAsParagraph = false;
    let paraSentences = null;

    if (continuous && !state.isLoopingSentence) {
      try {
        const sentCacheRes = await fetch(`/api/audio/${encodeURIComponent(effectiveSentKey)}`);
        if (sentCacheRes.ok) {
          const cachedBlob = await sentCacheRes.blob();
          if (myToken !== state.playbackSessionToken) return;
          cachedLocalBlob = cachedBlob;
        }
      } catch {}
    }

    // 2. If not cached and starting a multi-sentence paragraph, batch the entire paragraph in ONE Gemini TTS call (~80% quota savings)
    if (!cachedLocalBlob && !blobUrl && continuous && !state.isLoopingSentence && sent.sIdx === 0) {
      const group = state.flatSentences.filter((item) => item.pIdx === sent.pIdx);
      if (group.length > 1) {
        paraSentences = group;
        playedAsParagraph = true;
        const paraText = group.map((item) => item.en).join(" ");
        const paraKey = `${state.currentArticle.id}_p${sent.pIdx}`;
        el.btnPlayPause?.classList.add("is-synthesizing");
        el.ttsStatusText.textContent = `正在由 Gemini TTS 整段合成第 ${sent.pIdx + 1} 段（共 ${group.length} 句，节省额度）…`;
        blobUrl = await window.GeminiService.synthesizeSpeech(paraText, paraKey);
      }
    }

    // 3. Single-sentence fallback (loop mode, single sentence play, or mid-paragraph start)
    if (!cachedLocalBlob && !blobUrl) {
      el.btnPlayPause?.classList.add("is-synthesizing");
      el.ttsStatusText.textContent = `正在由 Gemini TTS 合成第 ${idx + 1} 句…`;
      blobUrl = await window.GeminiService.synthesizeSpeech(sent.en, cacheKey);
    }

    if (myToken !== state.playbackSessionToken) return;

    if (cachedLocalBlob) {
      assignOwnedBlobSrc(state.articleAudio, cachedLocalBlob);
    } else {
      revokeOwnedBlobSrc(state.articleAudio);
      state.articleAudio.src = blobUrl;
    }
    state.articleAudio.playbackRate = rate;

    if (playedAsParagraph && paraSentences) {
      const lengths = paraSentences.map((item) => Math.max(1, (item.en || "").length));
      const totalLen = lengths.reduce((a, b) => a + b, 0);
      let lastHighlighted = idx;

      state.articleAudio.ontimeupdate = () => {
        if (myToken !== state.playbackSessionToken) return;
        const dur = state.articleAudio.duration;
        if (!dur || !Number.isFinite(dur) || dur <= 0) return;
        const ratio = Math.max(0, Math.min(0.999, state.articleAudio.currentTime / dur));
        let acc = 0;
        let targetIdx = paraSentences[0].globalIdx;
        for (let i = 0; i < paraSentences.length; i++) {
          acc += lengths[i] / totalLen;
          if (ratio <= acc) {
            targetIdx = paraSentences[i].globalIdx;
            break;
          }
        }
        if (targetIdx !== lastHighlighted) {
          lastHighlighted = targetIdx;
          updateAnchorSentenceUI(targetIdx, true);
          el.ttsStatusText.textContent = `🔊 Gemini 整段朗读中 · 第 ${targetIdx + 1}/${state.flatSentences.length} 句`;
        }
      };

      state.articleAudio.onended = () => {
        if (myToken !== state.playbackSessionToken) return;
        state.articleAudio.ontimeupdate = null;
        const nextGlobalIdx = paraSentences[paraSentences.length - 1].globalIdx + 1;
        if (nextGlobalIdx < state.flatSentences.length) {
          playSentenceAt(nextGlobalIdx, true);
        } else {
          handleArticleEndOrNextQueue();
        }
      };

      el.ttsStatusText.textContent = `🔊 Gemini 整段朗读中 · 第 ${idx + 1}/${state.flatSentences.length} 句（省80%额度）`;
    } else {
      el.ttsStatusText.textContent = `🔊 Gemini 正在朗读第 ${idx + 1}/${state.flatSentences.length} 句（点句首标号单句读）`;
      state.articleAudio.onended = handleSentenceFinished;
    }

    el.btnPlayPause?.classList.remove("is-synthesizing");
    await state.articleAudio.play();
  } catch (err) {
    el.btnPlayPause?.classList.remove("is-synthesizing");
    if (myToken !== state.playbackSessionToken) return;
    state.articleAudio.ontimeupdate = null;
    const isQuotaErr = err.status === 429 || /quota|rate|limit|exhausted/i.test(err.message || "");
    if (isQuotaErr) {
      state.geminiTtsCooldownUntil = Date.now() + 60000;
      showToast("Gemini TTS 免费层额度暂时受限，已自动切至免 Key 本地英音继续朗读", 5500);
    } else {
      showToast(err.message, 5500);
    }
    // In "auto" mode, seamlessly fall back to local WAV / browser multilingual TTS so reading continues
    if (engineMode === "auto") {
      el.ttsStatusText.textContent = isQuotaErr
        ? `⚠️ Gemini 额度受限，已自动切至免Key语音 (${articleLangMeta.shortLabel}) 读第 ${idx + 1} 句`
        : `⚠️ Gemini TTS 受限，已自动切至本地语音 (${articleLangMeta.shortLabel}) 读第 ${idx + 1} 句`;
      await speakViaLocalEngine(
        state.articleAudio,
        sent.en,
        rate,
        articleLang,
        myToken,
        handleSentenceFinished,
        () => {
          if (myToken !== state.playbackSessionToken) return;
          state.isPlayingArticle = false;
          updatePlayButtonUI();
        },
        idx,
        sentCacheKey
      );
    } else {
      state.isPlayingArticle = false;
      updatePlayButtonUI();
      el.ttsStatusText.textContent = "❌ " + err.message;
    }
  }
}

export async function speakSnippet(text, isTutorReply = false, triggerBtn = null) {
  unlockAudioElements();
  const engineMode = el.selectTtsEngine ? el.selectTtsEngine.value : "auto";
  const useLocal = shouldUseBrowserTts();
  if (!useLocal && !requireApiKeyOrOpenSettings()) return;
  const myToken = ++state.playbackSessionToken;
  resetAudioEl(state.articleAudio);
  resetAudioEl(state.tutorAudio);
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  state.isPlayingArticle = false;
  updatePlayButtonUI();

  const articleLang = state.currentArticle?.lang || "en-GB";
  const snippetLang = isTutorReply ? (/[\u4e00-\u9fa5]/.test(text) ? "zh-CN" : articleLang) : articleLang;
  const onSnippetDone = () => {
    el.ttsStatusText.textContent = state.wasPlayingBeforeInterrupt
      ? "答疑播报完毕 · 可点击「继续读原文」"
      : "语音播放完毕";
  };

  triggerBtn?.classList.add("is-synthesizing");
  try {
    if (useLocal) {
      el.ttsStatusText.textContent = isTutorReply
        ? "🎓 外教神经语音解答中…"
        : `🔊 Edge 神经语音 (${getLanguageMeta(snippetLang).shortLabel})…`;
      await speakViaLocalEngine(
        state.tutorAudio, text, 1.0, snippetLang, myToken, onSnippetDone,
        (err) => { if (myToken === state.playbackSessionToken) showToast(err.message); }
      );
      return;
    }

    el.ttsStatusText.textContent = isTutorReply ? "🎓 外教正在语音解答…" : "🔊 Gemini 正在朗读所选词句…";
    const url = await window.GeminiService.synthesizeSpeech(text, null, { isTutorReply });
    if (myToken !== state.playbackSessionToken) return;
    revokeOwnedBlobSrc(state.tutorAudio);
    state.tutorAudio.src = url;
    state.tutorAudio.playbackRate = 1.0;
    state.tutorAudio.onended = () => { if (myToken === state.playbackSessionToken) onSnippetDone(); };
    await state.tutorAudio.play();
  } catch (err) {
    if (myToken !== state.playbackSessionToken) return;
    showToast("Gemini 语音失败: " + err.message, 5000);
    if (engineMode === "auto") {
      await speakViaLocalEngine(state.tutorAudio, text, 1.0, snippetLang, myToken, onSnippetDone, () => {});
    }
  } finally {
    triggerBtn?.classList.remove("is-synthesizing");
  }
}

// Text Selection Floating Toolbar
export function clearSelectedPhrase() {
  state.selectedPhrase = "";
  el.selectedPhraseRow.classList.add("hidden");
  el.selectedPhraseText.textContent = "";
  el.selectionToolbar.classList.add("hidden");
}

export function initSelectionAndPopoverDismissal() {
document.addEventListener("mouseup", (e) => {
  if (e.target.closest("#selectionToolbar")) return;
  setTimeout(() => {
    if (Date.now() - state.lastDblClickLookupTs < 280) {
      el.selectionToolbar.classList.add("hidden");
      return;
    }
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : "";
    if (!text || text.length < 2 || text.length > 350 || !sel.rangeCount) {
      el.selectionToolbar.classList.add("hidden");
      return;
    }

    const range = sel.getRangeAt(0);
    const containerEl =
      range.commonAncestorContainer.nodeType === 1
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement;

    if (!containerEl || !el.articleContainer.contains(containerEl)) {
      el.selectionToolbar.classList.add("hidden");
      return;
    }

    // Anchor to the sentence containing the selection if found
    const sentSpan = containerEl.closest(".ed-sentence");
    if (sentSpan) {
      const idx = parseInt(sentSpan.getAttribute("data-sent-idx"), 10);
      if (!Number.isNaN(idx)) updateAnchorSentenceUI(idx, false);
    }

    state.selectedPhrase = text;
    el.selectedPhraseText.textContent = text.length > 48 ? text.slice(0, 48) + "…" : text;
    el.selectedPhraseRow.classList.remove("hidden");

    const rect = range.getBoundingClientRect();
    el.selectionToolbar.classList.remove("hidden");
    const tbWidth = el.selectionToolbar.offsetWidth || Math.min(460, window.innerWidth - 24);
    const tbHeight = el.selectionToolbar.offsetHeight || 38;
    const left = Math.max(12, Math.min(window.innerWidth - tbWidth - 12, rect.left + rect.width / 2 - tbWidth / 2));
    const top = rect.top - tbHeight - 10 < 58 ? Math.min(window.innerHeight - tbHeight - 12, rect.bottom + 10) : rect.top - tbHeight - 10;
    el.selectionToolbar.style.left = `${Math.round(left)}px`;
    el.selectionToolbar.style.top = `${Math.round(top)}px`;
  }, 10);
});

document.addEventListener("mousedown", (e) => {
  if (!e.altKey) {
    document.body.classList.remove("alt-peeking");
  }
  if (
    el.vocabHitPopover &&
    !el.vocabHitPopover.classList.contains("hidden") &&
    !e.target.closest("#vocabHitPopover") &&
    !e.target.closest(".ed-vocab-hit")
  ) {
    hideVocabHitPopover();
  }
  if (
    el.quickWordPopover &&
    !el.quickWordPopover.classList.contains("hidden") &&
    !e.target.closest("#quickWordPopover") &&
    !e.target.closest("#selectionToolbar")
  ) {
    hideQuickWordPopover();
  }
  if (
    el.typographyPopover &&
    !el.typographyPopover.classList.contains("hidden") &&
    !e.target.closest("#typographyPopover") &&
    !e.target.closest("#btnTypographyPopover")
  ) {
    el.typographyPopover.classList.add("hidden");
    el.btnTypographyPopover?.classList.remove("active");
  }
  if (
    el.audioSettingsPopover &&
    !el.audioSettingsPopover.classList.contains("hidden") &&
    !e.target.closest("#audioSettingsPopover") &&
    !e.target.closest("#btnAudioPopover")
  ) {
    el.audioSettingsPopover.classList.add("hidden");
    el.btnAudioPopover?.classList.remove("active");
  }
  if (
    el.articleMorePopover &&
    !el.articleMorePopover.classList.contains("hidden") &&
    !e.target.closest("#articleMorePopover") &&
    !e.target.closest("#btnArticleMorePopover")
  ) {
    el.articleMorePopover.classList.add("hidden");
    el.btnArticleMorePopover?.classList.remove("active");
  }
});

el.btnClearSelection.addEventListener("click", clearSelectedPhrase);

el.selectionToolbar.querySelectorAll("[data-sel-action]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const action = btn.getAttribute("data-sel-action");
    const phrase = state.selectedPhrase;
    el.selectionToolbar.classList.add("hidden");

    if (action === "hl-yellow" || action === "hl-green" || action === "hl-red") {
      toggleSentenceHighlightColor(state.currentSentenceIdx, action.replace("hl-", ""));
      return;
    }
    if (action === "note") {
      openInlineSentenceNoteEditor(state.currentSentenceIdx);
      return;
    }
    if (!phrase) return;

    if (action === "quickdict") {
      const sel = window.getSelection();
      const anchorRect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
      openQuickWordCard({
        word: phrase,
        sentence: state.flatSentences[state.currentSentenceIdx]?.en || "",
        anchorRect,
      });
    } else if (action === "grammar") {
      submitTutorQuestion({
        questionText: `请解析划选片段 "${phrase}" 在当前句子中的语法结构与作用，并顺带梳理整句主干。`,
        mode: "grammar",
        autoSpeak: false,
      });
    } else if (action === "vocab") {
      submitTutorQuestion({
        questionText: `请详细讲解 "${phrase}" 在当前语境中的精准含义、读音/词形变化、引申用法及常见搭配。`,
        mode: "vocab",
        autoSpeak: false,
      });
    } else if (action === "speak") {
      speakSnippet(phrase, false);
    } else if (action === "save") {
      const sent = state.flatSentences[state.currentSentenceIdx];
      addVocabEntry({
        word: phrase,
        meaning_zh: sent?.zh || "（点击外教提问可补充详细释义）",
        source_sentence: sent?.en || "",
        article_title: state.currentArticle?.title || "",
      });
    }
  });
});
}

// P2 #10: Inline multi-color sentence highlights & personal notes
export async function toggleSentenceHighlightColor(sentIdx, colorName) {
  if (!state.currentArticle || sentIdx < 0 || sentIdx >= state.flatSentences.length) return;
  if (!state.currentArticle.annotations || typeof state.currentArticle.annotations !== "object") {
    state.currentArticle.annotations = {};
  }
  const key = String(sentIdx);
  const cur = state.currentArticle.annotations[key] || {};
  if (cur.color === colorName) {
    delete cur.color;
  } else {
    cur.color = colorName;
  }
  if (!cur.color && !cur.note) {
    delete state.currentArticle.annotations[key];
  } else {
    state.currentArticle.annotations[key] = cur;
  }
  window.getSelection()?.removeAllRanges();
  clearSelectedPhrase();
  await saveArticleToDisk(state.currentArticle);
  renderCurrentArticleBody();
  updateAnchorSentenceUI(state.currentSentenceIdx, false, false);
}

export async function saveSentenceNoteValue(sentIdx, rawText) {
  if (!state.currentArticle || sentIdx < 0 || sentIdx >= state.flatSentences.length) return;
  if (!state.currentArticle.annotations || typeof state.currentArticle.annotations !== "object") {
    state.currentArticle.annotations = {};
  }
  const key = String(sentIdx);
  const cur = state.currentArticle.annotations[key] || {};
  const trimmed = String(rawText || "").trim();
  if (!trimmed) {
    delete cur.note;
  } else {
    cur.note = trimmed;
    if (!cur.color) cur.color = "yellow";
  }
  if (!cur.color && !cur.note) {
    delete state.currentArticle.annotations[key];
  } else {
    state.currentArticle.annotations[key] = cur;
  }
  window.getSelection()?.removeAllRanges();
  clearSelectedPhrase();
  await saveArticleToDisk(state.currentArticle);
  renderCurrentArticleBody();
  updateAnchorSentenceUI(state.currentSentenceIdx, false, false);
  showToast(trimmed ? "📝 已保存句子批注" : "已清除句子批注");
}

export function openInlineSentenceNoteEditor(sentIdx) {
  if (!state.currentArticle || !el.articleContainer || sentIdx < 0 || sentIdx >= state.flatSentences.length) return;
  el.articleContainer.querySelectorAll(".ed-inline-note-editor").forEach((n) => n.remove());

  const sentSpan = el.articleContainer.querySelector(`.ed-sentence[data-sent-idx="${sentIdx}"]`);
  const paraEl = sentSpan?.closest(".ed-paragraph");
  if (!paraEl) return;

  const existing = state.currentArticle.annotations?.[String(sentIdx)]?.note || "";
  const editor = document.createElement("div");
  editor.className = "ed-inline-note-editor";
  editor.setAttribute("data-editing-sent", String(sentIdx));
  editor.innerHTML = `
    <div class="ed-inline-note-head">
      <span>📝 第 #${sentIdx + 1} 句精读批注</span>
      <span class="muted-small">Enter 保存 · Shift+Enter 换行 · Esc 取消</span>
    </div>
    <textarea class="ed-inline-note-input" rows="2" placeholder="记录句法体会、词义辨析或个人批注（留空保存即可清除）…"></textarea>
    <div class="ed-inline-note-actions">
      <button type="button" class="btn btn-outline btn-sm" data-cancel-inline-note>取消</button>
      <button type="button" class="btn btn-primary btn-sm" data-save-inline-note>保存批注</button>
    </div>
  `;

  const existingNoteCard = paraEl.querySelector(`.ed-user-note[data-note-sent="${sentIdx}"]`);
  if (existingNoteCard) {
    existingNoteCard.insertAdjacentElement("afterend", editor);
  } else {
    const enBlock = paraEl.querySelector(".ed-en-block");
    if (enBlock) enBlock.insertAdjacentElement("afterend", editor);
    else paraEl.appendChild(editor);
  }

  window.getSelection()?.removeAllRanges();
  clearSelectedPhrase();

  const textarea = editor.querySelector(".ed-inline-note-input");
  if (textarea) {
    textarea.value = existing;
    textarea.focus();
    textarea.setSelectionRange(existing.length, existing.length);
    textarea.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        saveSentenceNoteValue(sentIdx, textarea.value);
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        editor.remove();
      }
    });
  }
  editor.querySelector("[data-save-inline-note]")?.addEventListener("click", () => {
    saveSentenceNoteValue(sentIdx, textarea ? textarea.value : "");
  });
  editor.querySelector("[data-cancel-inline-note]")?.addEventListener("click", () => {
    editor.remove();
  });
}

// P0 #3 & Round 2 P0 #2: Shared Original PDF Loader, Docked Split-Screen Companion & Full Modal Viewer
export async function ensureOriginPdfDocLoaded(pdfName) {
  const pdfjsLib = await window.PdfHelper.ensurePdfJsLoaded();
  let pdfDoc = state.originPdfDocCache.get(pdfName);
  if (!pdfDoc) {
    const res = await fetch(`/api/pdfs/${encodeURIComponent(pdfName)}`);
    if (!res.ok) {
      throw new Error(`本地 pdfs/ 目录中未找到 ${pdfName} (HTTP ${res.status})`);
    }
    const buf = await res.arrayBuffer();
    pdfDoc = await pdfjsLib.getDocument({ data: buf }).promise;
    state.originPdfDocCache.set(pdfName, pdfDoc);
  }
  state.originPdfActiveDoc = pdfDoc;
  state.originPdfActiveName = pdfName;
  return pdfDoc;
}

export async function renderPdfSplitPage() {
  if (!state.isPdfSplitOpen || !state.originPdfActiveDoc || !el.pdfSplitCanvas) return;
  const myRender = ++state.pdfSplitRenderToken;
  const total = state.originPdfActiveDoc.numPages;
  state.originPdfCurrentPage = Math.max(1, Math.min(total, state.originPdfCurrentPage));
  if (el.pdfSplitPageLabel) {
    el.pdfSplitPageLabel.textContent = `${state.originPdfCurrentPage} / ${total}`;
  }
  if (el.pdfSplitZoomLabel) {
    el.pdfSplitZoomLabel.textContent = `${Math.round(state.pdfSplitZoom * 100)}%`;
  }
  if (el.btnPdfSplitPrev) el.btnPdfSplitPrev.disabled = state.originPdfCurrentPage <= 1;
  if (el.btnPdfSplitNext) el.btnPdfSplitNext.disabled = state.originPdfCurrentPage >= total;
  if (el.pdfSplitLoading) {
    el.pdfSplitLoading.textContent = `正在渲染第 ${state.originPdfCurrentPage} 页…`;
    el.pdfSplitLoading.classList.remove("hidden");
  }
  try {
    const page = await state.originPdfActiveDoc.getPage(state.originPdfCurrentPage);
    if (myRender !== state.pdfSplitRenderToken) return;
    const viewport = page.getViewport({ scale: state.pdfSplitZoom });
    const ctx = el.pdfSplitCanvas.getContext("2d");
    el.pdfSplitCanvas.width = Math.floor(viewport.width);
    el.pdfSplitCanvas.height = Math.floor(viewport.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    if (myRender === state.pdfSplitRenderToken && el.pdfSplitLoading) {
      el.pdfSplitLoading.classList.add("hidden");
    }
  } catch (err) {
    if (el.pdfSplitLoading) {
      el.pdfSplitLoading.textContent = "渲染失败: " + err.message;
    }
  }
}

export async function togglePdfSplitDrawer(forceOpen = null) {
  if (!isCurrentArticleFromPdf()) {
    state.isPdfSplitOpen = false;
    el.pdfSplitPane?.classList.add("hidden");
    el.readerWorkspace?.classList.remove("pdf-split-open");
    updatePdfOriginButtonVisibility();
    if (forceOpen === true) showToast("当前文章并非来源于本地 PDF 文档");
    return;
  }
  state.isPdfSplitOpen = typeof forceOpen === "boolean" ? forceOpen : !state.isPdfSplitOpen;
  el.pdfSplitPane?.classList.toggle("hidden", !state.isPdfSplitOpen);
  el.readerWorkspace?.classList.toggle("pdf-split-open", state.isPdfSplitOpen);
  updatePdfOriginButtonVisibility();
  if (!state.isPdfSplitOpen) return;

  const pdfName = String(state.currentArticle.sourceFile || "").trim();
  if (el.pdfSplitFileName) el.pdfSplitFileName.textContent = pdfName;
  if (el.pdfSplitLoading) {
    el.pdfSplitLoading.textContent = `正在加载《${pdfName}》…`;
    el.pdfSplitLoading.classList.remove("hidden");
  }
  try {
    const pdfDoc = await ensureOriginPdfDocLoaded(pdfName);
    const startPage =
      state.currentArticle.pageNumber && state.currentArticle.pageNumber < 999 ? state.currentArticle.pageNumber : 1;
    state.originPdfCurrentPage = Math.max(1, Math.min(pdfDoc.numPages, startPage));
    await renderPdfSplitPage();
  } catch (err) {
    if (el.pdfSplitLoading) {
      el.pdfSplitLoading.textContent = "❌ " + err.message;
      el.pdfSplitLoading.classList.remove("hidden");
    }
    showToast(err.message, 4500);
  }
}

export async function openOriginalPdfViewer(preservePage = false) {
  if (!isCurrentArticleFromPdf()) {
    showToast("当前文章并非来源于本地 PDF 文档");
    return;
  }
  const pdfName = String(state.currentArticle.sourceFile || "").trim();
  if (el.pdfOriginFileName) el.pdfOriginFileName.textContent = pdfName;
  if (el.pdfOriginLoading) {
    el.pdfOriginLoading.textContent = `正在加载《${pdfName}》原刊版面…`;
    el.pdfOriginLoading.classList.remove("hidden");
  }
  openModal("pdfOriginModal");

  try {
    const pdfDoc = await ensureOriginPdfDocLoaded(pdfName);
    if (!preservePage) {
      const startPage =
        state.currentArticle.pageNumber && state.currentArticle.pageNumber < 999 ? state.currentArticle.pageNumber : 1;
      state.originPdfCurrentPage = Math.max(1, Math.min(pdfDoc.numPages, startPage));
    }
    await renderOriginPdfPage();
  } catch (err) {
    if (el.pdfOriginLoading) {
      el.pdfOriginLoading.textContent = "❌ " + err.message;
      el.pdfOriginLoading.classList.remove("hidden");
    }
    showToast(err.message, 4500);
  }
}

export async function renderOriginPdfPage() {
  if (!state.originPdfActiveDoc || !el.pdfOriginCanvas) return;
  const myRender = ++state.originPdfRenderToken;
  const total = state.originPdfActiveDoc.numPages;
  state.originPdfCurrentPage = Math.max(1, Math.min(total, state.originPdfCurrentPage));
  if (el.pdfOriginPageLabel) {
    el.pdfOriginPageLabel.textContent = `第 ${state.originPdfCurrentPage} / ${total} 页`;
  }
  if (el.pdfOriginZoomLabel) {
    el.pdfOriginZoomLabel.textContent = `${Math.round(state.originPdfZoom * 100)}%`;
  }
  if (el.btnPdfOriginPrev) el.btnPdfOriginPrev.disabled = state.originPdfCurrentPage <= 1;
  if (el.btnPdfOriginNext) el.btnPdfOriginNext.disabled = state.originPdfCurrentPage >= total;
  if (el.pdfOriginLoading) {
    el.pdfOriginLoading.textContent = `正在渲染第 ${state.originPdfCurrentPage} 页…`;
    el.pdfOriginLoading.classList.remove("hidden");
  }

  try {
    const page = await state.originPdfActiveDoc.getPage(state.originPdfCurrentPage);
    if (myRender !== state.originPdfRenderToken) return;
    const viewport = page.getViewport({ scale: state.originPdfZoom });
    const ctx = el.pdfOriginCanvas.getContext("2d");
    el.pdfOriginCanvas.width = Math.floor(viewport.width);
    el.pdfOriginCanvas.height = Math.floor(viewport.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    if (myRender === state.originPdfRenderToken && el.pdfOriginLoading) {
      el.pdfOriginLoading.classList.add("hidden");
    }
  } catch (err) {
    if (el.pdfOriginLoading) {
      el.pdfOriginLoading.textContent = "渲染失败: " + err.message;
    }
  }
}

// P2 #10: Export Single-Article Bilingual Study Digest (.md)
export function exportCurrentArticleStudyDigest() {
  if (!state.currentArticle) return;
  const langMeta = getLanguageMeta(state.currentArticle.lang);
  const diffMeta = getDifficultyMeta(state.currentArticle.difficulty);
  const lines = [];

  lines.push(`# ${state.currentArticle.title}`);
  if (state.currentArticle.subtitle) {
    lines.push(`> *${state.currentArticle.subtitle}*`);
  }
  lines.push("");
  lines.push(
    `- **栏目分类**：${state.currentArticle.category} (${state.currentArticle.section || "Article"})`
  );
  lines.push(`- **文章语种**：${langMeta.flag} ${langMeta.label} (\`${state.currentArticle.lang}\`)`);
  if (diffMeta.level) {
    lines.push(
      `- **难度评级**：${diffMeta.fullLabel}${
        state.currentArticle.difficulty_reason ? `（${state.currentArticle.difficulty_reason}）` : ""
      }`
    );
  }
  lines.push(
    `- **文献来源**：${state.currentArticle.issueTitle || state.currentArticle.sourceFile || "Custom"}${
      state.currentArticle.pageRange ? ` (${state.currentArticle.pageRange})` : ""
    }`
  );
  lines.push("");

  if (state.currentArticle.summary_zh) {
    lines.push("## 一、中文背景导读");
    lines.push(state.currentArticle.summary_zh);
    lines.push("");
  }

  lines.push("## 二、逐段双语精读与个人批注");
  let sCounter = 0;
  const annotations = state.currentArticle.annotations || {};
  (state.currentArticle.paragraphs || []).forEach((p, pIdx) => {
    lines.push(`### Paragraph ${pIdx + 1}`);
    (p.sentences || []).forEach((s) => {
      const idx = sCounter++;
      const ann = annotations[String(idx)] || {};
      const hlBadge =
        ann.color === "red"
          ? " 🔴"
          : ann.color === "green"
          ? " 🟢"
          : ann.color === "yellow"
          ? " 🟡"
          : "";
      lines.push(`- **[#${idx + 1}]${hlBadge}** ${s.en}`);
      if (s.zh) {
        lines.push(`  - 译：${s.zh}`);
      }
      if (ann.note) {
        lines.push(`  - 📝 **批注**：${ann.note}`);
      }
    });
    lines.push("");
  });

  if (Array.isArray(state.currentArticle.vocabulary) && state.currentArticle.vocabulary.length > 0) {
    lines.push("## 三、核心地道词汇与表达亮点");
    lines.push("| 词汇 / 表达 | 读音 | 语境释义 | 用法与句法解析 |");
    lines.push("|---|---|---|---|");
    for (const v of state.currentArticle.vocabulary) {
      const cols = [v.word, v.phonetic || "-", v.meaning_zh, v.economist_usage || "-"].map((c) =>
        String(c || "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ")
      );
      lines.push(`| **${cols[0]}** | ${cols[1]} | ${cols[2]} | ${cols[3]} |`);
    }
    lines.push("");
  }

  if (Array.isArray(state.currentArticle.chatHistory) && state.currentArticle.chatHistory.length > 0) {
    lines.push("## 四、外教问答精讲记录");
    for (const msg of state.currentArticle.chatHistory) {
      if (msg.role === "user") {
        lines.push(`### 🙋 提问${msg.anchorLabel ? `（${msg.anchorLabel}）` : ""}`);
        lines.push(msg.text || "");
        lines.push("");
      } else {
        lines.push("### 🎓 外教精讲");
        if (msg.speakingFeedback?.native_expression) {
          lines.push(`> 🗣️ **地道口语示范**：${msg.speakingFeedback.native_expression}`);
          if (msg.speakingFeedback.grammar_and_wording) {
            lines.push(`> - ✏️ **语法与用词**：${msg.speakingFeedback.grammar_and_wording}`);
          }
          if (msg.speakingFeedback.pronunciation_and_delivery) {
            lines.push(`> - 🎙️ **发音与语调**：${msg.speakingFeedback.pronunciation_and_delivery}`);
          }
          lines.push("");
        }
        lines.push(msg.markdown || msg.text || "");
        lines.push("");
      }
    }
  }

  const safeFileTitle =
    String(state.currentArticle.title || "study_digest")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .slice(0, 60)
      .trim() || "study_digest";
  downloadBlobFile(`${safeFileTitle}_双语精读讲义.md`, lines.join("\n"), "text/markdown;charset=utf-8");
  showToast("📤 已导出本文完整双语精读讲义 (.md)");
}

export function getTypographySettings() {
  const legacyDark = localStorage.getItem("econ_dark_mode") === "1";
  const defaults = {
    theme: legacyDark ? "dark" : "light",
    fontSize: 19,
    lineHeight: "1.88",
    fontStyle: "serif",
    maxWidth: "720px",
    blurZh: false,
    tutorCollapsed: false,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(TYPO_STORAGE_KEY) || "{}");
    const merged = { ...defaults, ...saved };
    // Normalize legacy line-height and measure presets cleanly onto the eye-friendly presets
    if (merged.lineHeight === "1.6") merged.lineHeight = "1.65";
    if (merged.lineHeight === "1.82") merged.lineHeight = "1.88";
    if (merged.lineHeight === "2.08") merged.lineHeight = "2.12";
    if (merged.maxWidth === "760px") merged.maxWidth = "720px";
    if (merged.maxWidth === "940px") merged.maxWidth = "920px";
    return merged;
  } catch {
    return defaults;
  }
}

export function applyTypographySettings(partial = {}) {
  const s = { ...getTypographySettings(), ...partial };
  s.fontSize = Math.max(15, Math.min(26, Number(s.fontSize) || 19));
  localStorage.setItem(TYPO_STORAGE_KEY, JSON.stringify(s));
  localStorage.setItem("econ_dark_mode", s.theme === "dark" ? "1" : "0");

  document.body.classList.toggle("dark-mode", s.theme === "dark");
  document.body.classList.toggle("sepia-mode", s.theme === "sepia");
  document.body.classList.toggle("sage-mode", s.theme === "sage");
  if (el.themeIcon) {
    el.themeIcon.textContent =
      s.theme === "dark" ? "☀️" : s.theme === "sage" ? "🌙" : s.theme === "sepia" ? "🌿" : "📜";
  }

  document.documentElement.style.setProperty("--reader-font-size", `${s.fontSize}px`);
  document.documentElement.style.setProperty("--reader-line-height", String(s.lineHeight));
  document.documentElement.style.setProperty("--reader-max-width", String(s.maxWidth));
  document.documentElement.style.setProperty(
    "--reader-font-family",
    s.fontStyle === "sans" ? SANS_FONT_STACK : SERIF_FONT_STACK
  );

  document.body.classList.toggle("blur-zh", Boolean(s.blurZh));
  el.btnBlurZh?.classList.toggle("active", Boolean(s.blurZh));

  el.readerWorkspace?.classList.toggle("tutor-collapsed", Boolean(s.tutorCollapsed));
  el.btnToggleTutorPane?.classList.toggle("active", Boolean(s.tutorCollapsed));

  if (el.typoFontSizeLabel) el.typoFontSizeLabel.textContent = `${s.fontSize}px`;
  document.querySelectorAll("[data-theme-pick]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-theme-pick") === s.theme);
  });
  document.querySelectorAll("[data-lh-pick]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-lh-pick") === String(s.lineHeight));
  });
  document.querySelectorAll("[data-font-pick]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-font-pick") === s.fontStyle);
  });
  document.querySelectorAll("[data-width-pick]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-width-pick") === s.maxWidth);
  });
  return s;
}

export function syncMediaSessionMetadata() {
  if (!("mediaSession" in navigator) || !state.currentArticle) return;
  try {
    if (typeof MediaMetadata !== "undefined") {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: state.currentArticle.title || "AI Reading Companion",
        artist: `${state.currentArticle.category || "Article"} · ${getLanguageMeta(state.currentArticle.lang).shortLabel}`,
        album: state.currentArticle.issueTitle || "AI Reading Companion",
        artwork: [{ src: "/favicon.ico", sizes: "64x64", type: "image/x-icon" }],
      });
    }
    navigator.mediaSession.setActionHandler("play", () => {
      if (!state.isPlayingArticle) playSentenceAt(state.currentSentenceIdx, true);
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      if (state.isPlayingArticle) stopAllPlayback();
    });
    navigator.mediaSession.setActionHandler("previoustrack", () => el.btnPrevSent?.click());
    navigator.mediaSession.setActionHandler("nexttrack", () => el.btnNextSent?.click());
  } catch {
    // Ignore unsupported MediaSession action handlers
  }
}

// Round 2 P0 #4: Blind-Listening & Sentence Dictation Trainer + Multi-Article Playlist Queue
export function updatePlaylistQueueUI() {
  if (el.playlistQueueChip && el.playlistQueueLabel) {
    el.playlistQueueChip.classList.toggle("hidden", state.playlistQueue.length === 0);
    el.playlistQueueLabel.textContent = `📻 队列 ${state.playlistQueue.length} 篇`;
  }
}

export function toggleArticleInPlaylist(articleId) {
  if (!articleId) return;
  const pos = state.playlistQueue.indexOf(articleId);
  if (pos >= 0) {
    state.playlistQueue.splice(pos, 1);
    showToast("已从连播队列移除");
  } else {
    state.playlistQueue.push(articleId);
    const art = state.articles.find((a) => a.id === articleId);
    showToast(`📻 已加入连播队列（共 ${state.playlistQueue.length} 篇）：《${art?.title || ""}》`);
  }
  updatePlaylistQueueUI();
  if (state.activeView === "shelf") renderArticleShelf();
}

export async function startPlaylistPlayback() {
  if (state.playlistQueue.length === 0) {
    showToast("连播队列为空，请先在卡片上点「＋队列」或点「📻 连播当前列表」");
    return;
  }
  const firstId = state.playlistQueue[0];
  await selectArticle(firstId, true);
  const resumeIdx =
    state.currentArticle.studyStatus === "done" ? 0 : Math.max(0, state.currentArticle.lastSentenceIdx || 0);
  playSentenceAt(resumeIdx, true);
}

export function buildClozeDictationHtml(sentenceText) {
  const words = String(sentenceText || "").split(/(\s+)/);
  let contentIdx = 0;
  return words
    .map((part) => {
      if (/^\s+$/.test(part) || !part) return escapeHtml(part);
      const clean = part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (clean.length >= 4) {
        contentIdx++;
        if (contentIdx % 2 === 1) {
          const lead = part.slice(0, part.indexOf(clean));
          const trail = part.slice(part.indexOf(clean) + clean.length);
          return `${escapeHtml(lead)}<span class="srs-cloze-blank">____</span>${escapeHtml(trail)}`;
        }
      }
      return escapeHtml(part);
    })
    .join("");
}

export function syncDictationPanelToSentence() {
  if (!state.isDictationActive || !state.flatSentences.length) return;
  el.articleContainer?.querySelectorAll(".ed-sent-body.dict-unmasked").forEach((n) => {
    n.classList.remove("dict-unmasked");
  });
  const sent = state.flatSentences[state.currentSentenceIdx];
  if (!sent) return;
  if (el.dictationSentBadge) {
    el.dictationSentBadge.textContent = `句 #${state.currentSentenceIdx + 1} / ${state.flatSentences.length}`;
  }
  if (el.dictationInput) el.dictationInput.value = "";
  if (el.dictationDiffBox) {
    el.dictationDiffBox.innerHTML = "";
    el.dictationDiffBox.classList.add("hidden");
  }
  document.body.classList.toggle("dictation-blind", state.dictationMode === "full");
  if (el.dictationClozePrompt) {
    if (state.dictationMode === "cloze") {
      el.dictationClozePrompt.innerHTML = buildClozeDictationHtml(sent.en);
      el.dictationClozePrompt.classList.remove("hidden");
    } else {
      el.dictationClozePrompt.classList.add("hidden");
    }
  }
}

export function toggleDictationTrainer(forceOpen = null) {
  state.isDictationActive = typeof forceOpen === "boolean" ? forceOpen : !state.isDictationActive;
  el.dictationPanel?.classList.toggle("hidden", !state.isDictationActive);
  el.btnToggleDictation?.classList.toggle("active", state.isDictationActive);
  if (!state.isDictationActive) {
    document.body.classList.remove("dictation-blind");
    return;
  }
  document.getElementById("readerPane")?.scrollTo({ top: 0, behavior: "smooth" });
  syncDictationPanelToSentence();
  el.dictationInput?.focus();
}

export function tokenizeForDictationDiff(rawStr, isCjk) {
  const str = String(rawStr || "").trim();
  if (!str) return [];
  if (isCjk) {
    const out = [];
    for (const ch of str) {
      if (/[\p{L}\p{N}]/u.test(ch)) {
        out.push({ raw: ch, norm: ch.toLowerCase() });
      }
    }
    return out;
  }
  return str
    .split(/\s+/)
    .map((tok) => ({
      raw: tok,
      norm: tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase(),
    }))
    .filter((t) => t.norm.length > 0);
}

export function checkCurrentDictation() {
  const sent = state.flatSentences[state.currentSentenceIdx];
  if (!sent || !el.dictationDiffBox) return;
  const isCjk = getLanguageMeta(state.currentArticle?.lang).isCjk;
  const targetToks = tokenizeForDictationDiff(sent.en, isCjk);
  const userToks = tokenizeForDictationDiff(el.dictationInput?.value || "", isCjk);

  if (userToks.length === 0) {
    showToast("请先听音频并在输入框写下你听到的词句");
    return;
  }

  // LCS dynamic programming alignment for word-level green/red diff
  const n = targetToks.length;
  const m = userToks.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (targetToks[i].norm === userToks[j].norm) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const diffParts = [];
  const missedWeakForms = [];
  const weakSet = new Set(["a", "an", "the", "of", "to", "in", "for", "on", "at", "and", "or", "as", "by"]);
  let i = 0;
  let j = 0;
  let matchedCount = 0;
  while (i < n && j < m) {
    if (targetToks[i].norm === userToks[j].norm) {
      matchedCount++;
      diffParts.push(`<span class="dict-word-ok">${escapeHtml(targetToks[i].raw)}</span>`);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      if (weakSet.has(targetToks[i].norm)) missedWeakForms.push(targetToks[i].norm);
      diffParts.push(`<span class="dict-word-miss" title="漏听或拼写差异">${escapeHtml(targetToks[i].raw)}</span>`);
      i++;
    } else {
      diffParts.push(`<span class="dict-word-extra" title="多输入的词">${escapeHtml(userToks[j].raw)}</span>`);
      j++;
    }
  }
  while (i < n) {
    if (weakSet.has(targetToks[i].norm)) missedWeakForms.push(targetToks[i].norm);
    diffParts.push(`<span class="dict-word-miss" title="漏听或拼写差异">${escapeHtml(targetToks[i].raw)}</span>`);
    i++;
  }
  while (j < m) {
    diffParts.push(`<span class="dict-word-extra" title="多输入的词">${escapeHtml(userToks[j].raw)}</span>`);
    j++;
  }

  const accPct = Math.round((matchedCount / Math.max(1, n)) * 100);
  const sep = isCjk ? "" : " ";
  const weakHint =
    missedWeakForms.length > 0
      ? `<div class="muted-small" style="margin-top:5px;">💡 精听提示：注意功能词 <strong>${escapeHtml(
          Array.from(new Set(missedWeakForms)).join(", ")
        )}</strong> 在自然语流中的弱读与连读现象。</div>`
      : "";

  el.dictationDiffBox.innerHTML = `
    <div class="shadow-score-row">
      <span>🎯 听写准确度：<strong>${accPct}%</strong>（命中 ${matchedCount}/${n}）</span>
      <span class="muted-small">绿色=正确 · 红底=漏听/拼错 · 删除线=多写</span>
    </div>
    <div>${diffParts.join(sep)}</div>
    ${weakHint}
  `;
  el.dictationDiffBox.classList.remove("hidden");

  const activeBody = el.articleContainer?.querySelector(
    `.ed-sentence[data-sent-idx="${state.currentSentenceIdx}"] .ed-sent-body`
  );
  activeBody?.classList.add("dict-unmasked");
}

// Draggable Resizable Pane Splitters with Persisted Widths (P1-5)
export function initPaneResizers() {
  const loadWidths = () => {
    try {
      return JSON.parse(localStorage.getItem(PANE_WIDTHS_KEY) || "{}");
    } catch {
      return {};
    }
  };
  const applySavedWidths = (w) => {
    if (!el.readerWorkspace) return;
    if (w.pdfWidth) el.readerWorkspace.style.setProperty("--pdf-pane-width", `${w.pdfWidth}px`);
    else el.readerWorkspace.style.removeProperty("--pdf-pane-width");
    if (w.tutorWidth) el.readerWorkspace.style.setProperty("--tutor-pane-width", `${w.tutorWidth}px`);
    else el.readerWorkspace.style.removeProperty("--tutor-pane-width");
    if (w.tutorSplitWidth) el.readerWorkspace.style.setProperty("--tutor-pane-split-width", `${w.tutorSplitWidth}px`);
    else el.readerWorkspace.style.removeProperty("--tutor-pane-split-width");
  };
  const saveWidths = (partial) => {
    const merged = { ...loadWidths(), ...partial };
    localStorage.setItem(PANE_WIDTHS_KEY, JSON.stringify(merged));
    applySavedWidths(merged);
  };

  applySavedWidths(loadWidths());

  if (el.pdfSplitResizer && el.pdfSplitPane) {
    el.pdfSplitResizer.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      el.pdfSplitResizer.classList.add("dragging");
      document.body.classList.add("is-resizing-panes");
      const onMove = (moveEv) => {
        const wsRect = el.readerWorkspace.getBoundingClientRect();
        const tutorW = el.readerWorkspace.classList.contains("tutor-collapsed")
          ? 0
          : el.tutorPane?.getBoundingClientRect().width || 340;
        const maxPdf = Math.max(290, wsRect.width - tutorW - 350);
        const nextW = Math.round(Math.max(270, Math.min(maxPdf, moveEv.clientX - wsRect.left)));
        el.readerWorkspace.style.setProperty("--pdf-pane-width", `${nextW}px`);
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        el.pdfSplitResizer.classList.remove("dragging");
        document.body.classList.remove("is-resizing-panes");
        const finalW = Math.round(el.pdfSplitPane.getBoundingClientRect().width);
        if (finalW >= 260) saveWidths({ pdfWidth: finalW });
        renderPdfSplitPage();
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
    el.pdfSplitResizer.addEventListener("dblclick", () => {
      saveWidths({ pdfWidth: null });
      renderPdfSplitPage();
      showToast("已恢复原刊分屏默认宽度", 2000);
    });
  }

  if (el.tutorPaneResizer && el.tutorPane) {
    el.tutorPaneResizer.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      el.tutorPaneResizer.classList.add("dragging");
      document.body.classList.add("is-resizing-panes");
      const isSplit = () => el.readerWorkspace.classList.contains("pdf-split-open");
      const propName = () => (isSplit() ? "--tutor-pane-split-width" : "--tutor-pane-width");
      const onMove = (moveEv) => {
        const wsRect = el.readerWorkspace.getBoundingClientRect();
        const pdfW = isSplit() ? el.pdfSplitPane?.getBoundingClientRect().width || 320 : 0;
        const maxTutor = Math.max(290, Math.min(640, wsRect.width - pdfW - 350));
        const nextW = Math.round(Math.max(280, Math.min(maxTutor, wsRect.right - moveEv.clientX)));
        el.readerWorkspace.style.setProperty(propName(), `${nextW}px`);
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        el.tutorPaneResizer.classList.remove("dragging");
        document.body.classList.remove("is-resizing-panes");
        const finalW = Math.round(el.tutorPane.getBoundingClientRect().width);
        if (finalW >= 270) {
          if (isSplit()) saveWidths({ tutorSplitWidth: finalW });
          else saveWidths({ tutorWidth: finalW });
        }
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
    el.tutorPaneResizer.addEventListener("dblclick", () => {
      if (el.readerWorkspace.classList.contains("pdf-split-open")) {
        saveWidths({ tutorSplitWidth: null });
      } else {
        saveWidths({ tutorWidth: null });
      }
      showToast("已恢复外教面板默认宽度", 2000);
    });
  }

  window.addEventListener("pagehide", () => commitPendingArticleDeletion(true));
}
