// Vocabulary Stemming, 4-Tier SRS Fading, Inline Quick Word Card & Cloze Flashcard Engine

import { state, el } from "./state.js";
import { showToast, escapeHtml, requireApiKeyOrOpenSettings, saveVocabToDisk } from "./utils.js";
import { speakSnippet } from "./reader-audio.js";
// Round 2 P0 #1: Inflection/lemma stemmer, 4-tier SRS mastery fading & quick inline word card
export function normalizeLatinStem(rawToken) {
  const w = String(rawToken || "").trim().toLowerCase();
  if (w.length < 4 || !/^[a-zà-öø-ÿ]+$/.test(w)) return w;
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("ied") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("ves") && w.length > 4) return w.slice(0, -3) + "f";
  if (w.endsWith("ing") && w.length > 5) {
    let base = w.slice(0, -3);
    if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
      base = base.slice(0, -1);
    }
    return base;
  }
  if (w.endsWith("ed") && w.length > 4) {
    let base = w.slice(0, -2);
    if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
      base = base.slice(0, -1);
    }
    return base;
  }
  if (w.endsWith("es") && w.length > 4 && /(s|x|z|ch|sh|o)es$/.test(w)) {
    return w.slice(0, -2);
  }
  if (w.endsWith("s") && w.length > 3 && !/(ss|us|is)$/.test(w)) {
    return w.slice(0, -1);
  }
  return w;
}

export function getVocabSrsTier(vocabItem) {
  const lvl = Number(vocabItem?.srsLevel) || 0;
  if (vocabItem?.known || lvl >= 5) return 4;
  if (lvl === 4) return 3;
  if (lvl >= 2) return 2;
  return 1;
}

export function getSortedVocabMatchers() {
  const seenPhrase = new Set();
  const phraseMatchers = [];
  const stemMap = new Map();

  for (let i = 0; i < state.vocabList.length && i < 500; i++) {
    const item = state.vocabList[i];
    const rawW = String(item?.word || "").trim();
    if (rawW.length < 2) continue;
    const lower = rawW.toLowerCase();
    const srsTier = getVocabSrsTier(item);
    const isCjkTerm = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(rawW);
    const isSingleLatinWord = !isCjkTerm && /^[a-zà-öø-ÿ'\-]+$/i.test(rawW) && !rawW.includes(" ");

    if (isSingleLatinWord) {
      const variants = [
        lower,
        normalizeLatinStem(lower),
        lower.endsWith("e") ? lower.slice(0, -1) : "",
      ];
      if (item.lemma) {
        const lem = String(item.lemma).trim().toLowerCase();
        variants.push(lem, normalizeLatinStem(lem), lem.endsWith("e") ? lem.slice(0, -1) : "");
      }
      for (const key of variants) {
        if (key && key.length >= 3 && !stemMap.has(key)) {
          stemMap.set(key, { vocabIdx: i, srsTier });
        }
      }
    }

    if (!seenPhrase.has(lower)) {
      seenPhrase.add(lower);
      const isWordBounded = /^[\p{L}\p{N}'\- ]+$/u.test(rawW) && !isCjkTerm;
      phraseMatchers.push({ word: rawW, lower, vocabIdx: i, isWordBounded, srsTier });
    }
  }

  phraseMatchers.sort((a, b) => b.lower.length - a.lower.length);
  return { phraseMatchers, stemMap };
}

export function findVocabHitsInText(rawText, matcherBundle = null) {
  const text = String(rawText || "");
  if (!text) return [];
  const bundle = matcherBundle || getSortedVocabMatchers();
  const { phraseMatchers, stemMap } = bundle;
  if (!phraseMatchers.length && !stemMap.size) return [];

  const lowerText = text.toLowerCase();
  const hits = [];
  const isWordChar = (ch) => Boolean(ch && /[\p{L}\p{N}]/u.test(ch));

  for (const m of phraseMatchers) {
    let fromIdx = 0;
    while (fromIdx < lowerText.length) {
      const pos = lowerText.indexOf(m.lower, fromIdx);
      if (pos === -1) break;
      const end = pos + m.lower.length;
      let boundaryOk = true;
      if (m.isWordBounded) {
        const prevCh = pos > 0 ? text[pos - 1] : "";
        const nextCh = end < text.length ? text[end] : "";
        if (isWordChar(prevCh) || isWordChar(nextCh)) boundaryOk = false;
      }
      if (boundaryOk) {
        const overlaps = hits.some((h) => !(end <= h.start || pos >= h.end));
        if (!overlaps) {
          hits.push({ start: pos, end, vocabIdx: m.vocabIdx, srsTier: m.srsTier });
        }
      }
      fromIdx = pos + Math.max(1, m.lower.length);
    }
  }

  if (stemMap.size > 0) {
    const wordRe = /[A-Za-zÀ-ÖØ-öø-ÿ]{3,}/g;
    let wm;
    while ((wm = wordRe.exec(text)) !== null) {
      const pos = wm.index;
      const end = pos + wm[0].length;
      if (hits.some((h) => !(end <= h.start || pos >= h.end))) continue;
      const tokLower = wm[0].toLowerCase();
      const stem = normalizeLatinStem(tokLower);
      const match = stemMap.get(tokLower) || stemMap.get(stem);
      if (match) {
        hits.push({ start: pos, end, vocabIdx: match.vocabIdx, srsTier: match.srsTier });
      }
    }
  }

  hits.sort((a, b) => a.start - b.start);
  return hits;
}

export function renderSentenceBodyWithVocab(rawText, matcherBundle = null) {
  const text = String(rawText || "");
  if (!text) return "";
  const hits = findVocabHitsInText(text, matcherBundle);
  if (!hits.length) return escapeHtml(text);

  let out = "";
  let cursor = 0;
  for (const h of hits) {
    if (h.start > cursor) {
      out += escapeHtml(text.slice(cursor, h.start));
    }
    out += `<mark class="ed-vocab-hit srs-tier-${h.srsTier || 1}" data-vocab-hit="${h.vocabIdx}">${escapeHtml(
      text.slice(h.start, h.end)
    )}</mark>`;
    cursor = h.end;
  }
  if (cursor < text.length) {
    out += escapeHtml(text.slice(cursor));
  }
  return out;
}

export function computeArticleCoverageMeta(matcherBundle = null) {
  if (!state.currentArticle || !state.flatSentences.length) return { coveragePct: 100, activeHits: 0 };
  const bundle = matcherBundle || getSortedVocabMatchers();
  const matchedVocabIndices = new Set();
  let learningVocabHits = 0;
  const seenLearning = new Set();

  for (const s of state.flatSentences) {
    const hits = findVocabHitsInText(s.en, bundle);
    for (const h of hits) {
      matchedVocabIndices.add(h.vocabIdx);
      if ((h.srsTier || 1) <= 3 && !seenLearning.has(h.vocabIdx)) {
        seenLearning.add(h.vocabIdx);
        learningVocabHits++;
      }
    }
  }
  const denom = Math.max(20, state.currentArticle._wordCount || state.flatSentences.length * 14);
  const coveragePct = Math.max(70, Math.min(100, Math.round(((denom - learningVocabHits) / denom) * 100)));
  return { coveragePct, activeHits: matchedVocabIndices.size, learningHits: learningVocabHits };
}

export function refreshSentenceVocabHighlights() {
  if (!state.currentArticle || !el.articleContainer) return;
  const bundle = getSortedVocabMatchers();
  el.articleContainer.querySelectorAll(".ed-sentence").forEach((span) => {
    const idx = parseInt(span.getAttribute("data-sent-idx"), 10);
    if (idx === state.activeKaraokeSentIdx) return;
    const bodySpan = span.querySelector(".ed-sent-body");
    const sentObj = state.flatSentences[idx];
    if (bodySpan && sentObj) {
      bodySpan.innerHTML = renderSentenceBodyWithVocab(sentObj.en, bundle);
    }
  });
  el.articleContainer.querySelectorAll(".ed-vocab-hit").forEach((markEl) => {
    markEl.addEventListener("mouseenter", () => {
      const vIdx = parseInt(markEl.getAttribute("data-vocab-hit"), 10);
      showVocabHitPopover(markEl, vIdx);
    });
  });
  const covBadge = document.getElementById("articleCoverageBadge");
  if (covBadge) {
    const cov = computeArticleCoverageMeta(bundle);
    covBadge.textContent = `📊 熟词覆盖 ${cov.coveragePct}%${
      cov.activeHits > 0 ? ` · 命中生词本 ${cov.activeHits} 词` : ""
    }`;
  }
}

export function showVocabHitPopover(markEl, vocabIdx) {
  const item = state.vocabList[vocabIdx];
  if (!item || !el.vocabHitPopover) return;
  hideQuickWordPopover();
  state.activePopoverVocabIdx = vocabIdx;
  state.activePopoverVocabWord = item.word || "";
  el.vocabPopWord.textContent = item.word || "";
  el.vocabPopMeaning.textContent = item.meaning_zh || "（已收藏词条）";
  if (item.source_sentence) {
    el.vocabPopSource.textContent = `收藏原句：${item.source_sentence}`;
    el.vocabPopSource.classList.remove("hidden");
  } else {
    el.vocabPopSource.classList.add("hidden");
  }
  const lvl = Number(item.srsLevel) || 0;
  const isKnown = Boolean(item.known || lvl >= 5);
  if (el.vocabPopSrsBadge) {
    el.vocabPopSrsBadge.textContent = isKnown ? "✓ 已熟知 (Lv.5)" : `SRS Lv.${lvl}/5`;
  }
  if (el.btnVocabPopKnown) {
    el.btnVocabPopKnown.textContent = isKnown ? "↺ 恢复重点高亮" : "✓ 标为已熟知";
  }
  el.vocabHitPopover.classList.remove("hidden");
  const rect = markEl.getBoundingClientRect();
  const popWidth = el.vocabHitPopover.offsetWidth || 300;
  const popHeight = el.vocabHitPopover.offsetHeight || 155;
  const left = Math.max(12, Math.min(window.innerWidth - popWidth - 12, rect.left + rect.width / 2 - popWidth / 2));
  const top =
    rect.bottom + 8 + popHeight > window.innerHeight - 12
      ? Math.max(58, rect.top - popHeight - 8)
      : rect.bottom + 8;
  el.vocabHitPopover.style.left = `${Math.round(left)}px`;
  el.vocabHitPopover.style.top = `${Math.round(top)}px`;
}

export function hideVocabHitPopover() {
  if (el.vocabHitPopover) el.vocabHitPopover.classList.add("hidden");
}

export function hideQuickWordPopover() {
  state.quickWordReqToken++;
  if (el.quickWordPopover) el.quickWordPopover.classList.add("hidden");
}

export function extractClickedWordAtPoint(clientX, clientY) {
  let range = null;
  if (document.caretRangeFromPoint) {
    range = document.caretRangeFromPoint(clientX, clientY);
  } else if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(clientX, clientY);
    if (pos && pos.offsetNode) {
      range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
      range.collapse(true);
    }
  }
  if (!range || !range.startContainer || range.startContainer.nodeType !== Node.TEXT_NODE) {
    return null;
  }
  const text = range.startContainer.textContent || "";
  const offset = range.startOffset;
  const isWordCh = (c) => Boolean(c && /[\p{L}\p{N}'\-]/u.test(c));
  let start = offset;
  let end = offset;
  if (start > 0 && !isWordCh(text[start]) && isWordCh(text[start - 1])) {
    start--;
    end--;
  }
  while (start > 0 && isWordCh(text[start - 1])) start--;
  while (end < text.length && isWordCh(text[end])) end++;
  const word = text.slice(start, end).replace(/^['\-]+|['\-]+$/g, "").trim();
  if (word.length < 2) return null;
  const wordRange = document.createRange();
  wordRange.setStart(range.startContainer, start);
  wordRange.setEnd(range.startContainer, end);
  return { word, rect: wordRange.getBoundingClientRect() };
}

export function findInstantLocalWordMatch(rawWord) {
  const clean = String(rawWord || "").trim();
  const lower = clean.toLowerCase();
  const stem = normalizeLatinStem(lower);

  for (const v of state.currentArticle?.vocabulary || []) {
    const vw = String(v.word || "").trim().toLowerCase();
    if (vw === lower || (vw.length >= 3 && normalizeLatinStem(vw) === stem)) {
      return {
        word: clean,
        lemma: v.word,
        phonetic: v.phonetic || "",
        pos: "本文核心词",
        meaning_zh: v.meaning_zh || "",
        nuance_zh: v.economist_usage || "",
      };
    }
  }

  for (const v of state.vocabList) {
    const vw = String(v.word || "").trim().toLowerCase();
    const vl = String(v.lemma || "").trim().toLowerCase();
    if (vw === lower || vl === lower || (vw.length >= 3 && normalizeLatinStem(vw) === stem)) {
      return {
        word: clean,
        lemma: v.lemma || v.word,
        phonetic: v.phonetic || "",
        pos: "生词本已存",
        meaning_zh: v.meaning_zh || "",
        nuance_zh: v.source_sentence ? `收藏原句：${v.source_sentence}` : "",
      };
    }
  }
  return null;
}

export async function openQuickWordCard({ word, sentence = "", anchorRect = null }) {
  const cleanWord = String(word || "").trim();
  if (!cleanWord || !el.quickWordPopover) return;
  hideVocabHitPopover();
  const myReq = ++state.quickWordReqToken;

  const positionPopover = () => {
    const popWidth = el.quickWordPopover.offsetWidth || 330;
    const popHeight = el.quickWordPopover.offsetHeight || 185;
    const r = anchorRect || { left: window.innerWidth / 2 - 40, width: 80, top: 180, bottom: 205 };
    const left = Math.max(12, Math.min(window.innerWidth - popWidth - 12, r.left + r.width / 2 - popWidth / 2));
    const top =
      r.bottom + 10 + popHeight > window.innerHeight - 12
        ? Math.max(58, r.top - popHeight - 10)
        : r.bottom + 10;
    el.quickWordPopover.style.left = `${Math.round(left)}px`;
    el.quickWordPopover.style.top = `${Math.round(top)}px`;
  };

  const applyCardData = (data) => {
    state.activeQuickWordData = {
      word: data.word || cleanWord,
      lemma: data.lemma || "",
      phonetic: data.phonetic || "",
      pos: data.pos || "",
      meaning_zh: data.meaning_zh || "",
      nuance_zh: data.nuance_zh || "",
      sentence: sentence || state.flatSentences[state.currentSentenceIdx]?.en || "",
    };
    el.qwWord.textContent = state.activeQuickWordData.word;
    el.qwPhonetic.textContent = state.activeQuickWordData.phonetic ? `/${state.activeQuickWordData.phonetic.replace(/^\/|\/$/g, "")}/` : "";
    el.qwPos.textContent = state.activeQuickWordData.pos || "词条";
    el.qwPos.classList.toggle("hidden", !state.activeQuickWordData.pos);
    const showLemma =
      state.activeQuickWordData.lemma &&
      state.activeQuickWordData.lemma.toLowerCase() !== state.activeQuickWordData.word.toLowerCase();
    if (showLemma) {
      el.qwLemmaRow.textContent = `词根原形 (Lemma)：${state.activeQuickWordData.lemma}`;
      el.qwLemmaRow.classList.remove("hidden");
    } else {
      el.qwLemmaRow.classList.add("hidden");
    }
    el.qwMeaning.textContent = state.activeQuickWordData.meaning_zh;
    el.qwNuance.textContent = state.activeQuickWordData.nuance_zh;
    el.qwNuance.classList.toggle("hidden", !state.activeQuickWordData.nuance_zh);
  };

  const localMatch = findInstantLocalWordMatch(cleanWord);
  if (localMatch) {
    applyCardData(localMatch);
    el.quickWordPopover.classList.remove("hidden");
    positionPopover();
    return;
  }

  if (!requireApiKeyOrOpenSettings()) return;

  applyCardData({
    word: cleanWord,
    lemma: "",
    phonetic: "",
    pos: "速查中",
    meaning_zh: "⏳ 正在结合本句语境速查精准词义…",
    nuance_zh: "",
  });
  el.quickWordPopover.classList.remove("hidden");
  positionPopover();

  try {
    const res = await window.GeminiService.lookupWordCard({
      word: cleanWord,
      sentence: sentence || state.flatSentences[state.currentSentenceIdx]?.en || "",
      lang: state.currentArticle?.lang || "en-GB",
    });
    if (myReq !== state.quickWordReqToken) return;
    applyCardData(res || { word: cleanWord, meaning_zh: "未查到释义" });
    positionPopover();
  } catch (err) {
    if (myReq !== state.quickWordReqToken) return;
    el.qwPos.textContent = "提示";
    el.qwMeaning.textContent = "速查失败：" + err.message;
  }
}

// Vocabulary Notebook, Spaced Repetition (SRS) Cloze Flashcards & Anki/Markdown Export
export function getDueSrsCards(includeAll = false) {
  const nowMs = Date.now();
  return state.vocabList.filter((v) => {
    if (includeAll) return true;
    if (!v.nextReviewAt) return true;
    const dueMs = Date.parse(v.nextReviewAt);
    return Number.isNaN(dueMs) || dueMs <= nowMs;
  });
}

export function updateSrsDueBadge() {
  if (!el.srsDueBadge) return;
  const dueCount = getDueSrsCards(false).length;
  el.srsDueBadge.textContent = String(dueCount);
}

export function addVocabEntry(entry) {
  const exists = state.vocabList.some(
    (v) => v.word.toLowerCase() === entry.word.toLowerCase() && v.source_sentence === entry.source_sentence
  );
  if (exists) {
    showToast(`「${entry.word}」已在生词本中`);
    return;
  }
  state.vocabList.unshift({
    id: "v_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    word: entry.word,
    lemma: entry.lemma || "",
    phonetic: entry.phonetic || "",
    meaning_zh: entry.meaning_zh || "",
    source_sentence: entry.source_sentence || "",
    article_title: entry.article_title || "",
    addedAt: new Date().toISOString(),
    srsLevel: 0,
    reviewCount: 0,
    nextReviewAt: new Date().toISOString(),
  });
  saveVocabToDisk();
  updateSrsDueBadge();
  refreshSentenceVocabHighlights();
  showToast(`⭐ 已加入生词本：${entry.word}`);
}

export function switchVocabModalMode(mode) {
  state.vocabViewMode = mode === "srs" ? "srs" : "list";
  el.btnVocabModeList?.classList.toggle("active", state.vocabViewMode === "list");
  el.btnVocabModeSrs?.classList.toggle("active", state.vocabViewMode === "srs");
  el.vocabListContainer?.classList.toggle("hidden", state.vocabViewMode !== "list");
  el.vocabSrsContainer?.classList.toggle("hidden", state.vocabViewMode !== "srs");
  if (state.vocabViewMode === "srs") {
    startSrsReviewSession(false);
  } else {
    renderVocabListItems();
  }
}

export function buildClozeSentenceHtml(sentence, targetWord) {
  const rawSent = String(sentence || "").trim();
  const rawWord = String(targetWord || "").trim();
  if (!rawSent || !rawWord) {
    return `<span class="srs-cloze-blank">______</span>`;
  }
  const lowerSent = rawSent.toLowerCase();
  const lowerWord = rawWord.toLowerCase();
  const pos = lowerSent.indexOf(lowerWord);
  if (pos === -1) {
    return `${escapeHtml(rawSent)} <br/><span class="srs-cloze-blank">______</span>`;
  }
  const before = escapeHtml(rawSent.slice(0, pos));
  const after = escapeHtml(rawSent.slice(pos + rawWord.length));
  return `${before}<span class="srs-cloze-blank">______</span>${after}`;
}

export function startSrsReviewSession(practiceAll = false) {
  state.srsPracticeAllMode = practiceAll;
  state.srsQueue = getDueSrsCards(practiceAll).slice();
  renderNextSrsCard();
}

export function renderNextSrsCard() {
  updateSrsDueBadge();
  if (!el.srsCardBox) return;
  if (state.vocabList.length === 0) {
    el.srsProgressText.textContent = "生词本暂无词条";
    el.btnSrsPracticeAll?.classList.add("hidden");
    el.srsClozeSentence.textContent = "生词本暂无词条";
    el.srsMeaningHint.textContent = "在精读文章时划选生词或收藏外教提炼词条后，即可开启语境填空闪卡复习！";
    el.srsAnswerReveal?.classList.add("hidden");
    el.btnSrsShowAnswer?.classList.add("hidden");
    el.srsGradeBtns?.classList.add("hidden");
    return;
  }

  if (state.srsQueue.length === 0) {
    el.srsProgressText.textContent = "🎉 今日待复习词卡已全部完成！";
    el.btnSrsPracticeAll?.classList.remove("hidden");
    el.srsClozeSentence.innerHTML = "🎉 今日记忆队列已清空！";
    el.srsMeaningHint.textContent = "间隔重复算法已为你安排好下次最佳复习时间，也可点击右上角提前练习全部词卡。";
    el.srsAnswerReveal?.classList.add("hidden");
    el.btnSrsShowAnswer?.classList.add("hidden");
    el.srsGradeBtns?.classList.add("hidden");
    return;
  }

  el.btnSrsPracticeAll?.classList.add("hidden");
  state.srsCurrentCard = state.srsQueue[0];
  const lvl = state.srsCurrentCard.srsLevel || 0;
  el.srsProgressText.textContent = `${state.srsPracticeAllMode ? "全量练习" : "今日待复习"}剩余 ${state.srsQueue.length} 张 · 当前熟练度 Lv.${lvl}/5`;
  el.srsClozeSentence.innerHTML = buildClozeSentenceHtml(
    state.srsCurrentCard.source_sentence,
    state.srsCurrentCard.word
  );
  el.srsMeaningHint.textContent = `💡 释义提示：${state.srsCurrentCard.meaning_zh || "回忆原句中的核心表达"}`;
  el.srsAnswerWord.textContent = state.srsCurrentCard.word || "";
  el.srsFullSentence.textContent = state.srsCurrentCard.source_sentence
    ? `原句：${state.srsCurrentCard.source_sentence}`
    : state.srsCurrentCard.article_title
    ? `来源：《${state.srsCurrentCard.article_title}》`
    : "";
  el.srsAnswerReveal?.classList.add("hidden");
  el.btnSrsShowAnswer?.classList.remove("hidden");
  el.srsGradeBtns?.classList.add("hidden");
}

export function gradeCurrentSrsCard(grade) {
  if (!state.srsCurrentCard) return;
  const card = state.srsQueue.shift();
  if (!card) return;
  const now = Date.now();
  card.reviewCount = (card.reviewCount || 0) + 1;

  if (grade === "again") {
    card.srsLevel = 0;
    card.nextReviewAt = new Date(now + 60 * 1000).toISOString();
    state.srsQueue.push(card);
  } else if (grade === "hard") {
    card.srsLevel = Math.max(1, card.srsLevel || 1);
    card.nextReviewAt = new Date(now + 12 * 3600 * 1000).toISOString();
  } else {
    const intervalsDays = [1, 3, 7, 15, 30, 60];
    const nextLvl = Math.min(5, (card.srsLevel || 0) + 1);
    card.srsLevel = nextLvl;
    card.nextReviewAt = new Date(now + intervalsDays[nextLvl - 1] * 86400 * 1000).toISOString();
  }

  saveVocabToDisk();
  renderNextSrsCard();
}

export function renderVocabListItems() {
  el.vocabTotalInfo.textContent = `共 ${state.vocabList.length} 条收藏`;
  updateSrsDueBadge();
  if (state.vocabList.length === 0) {
    el.vocabListContainer.innerHTML = `<div class="chat-empty">暂无收藏词句。在文章中划选词组或点击外教答复下的「⭐ 收藏」即可添加。</div>`;
    return;
  }

  el.vocabListContainer.innerHTML = state.vocabList
    .map((v, idx) => {
      const lvl = v.srsLevel || 0;
      const srsTag = lvl > 0 ? `<span class="badge-done">SRS Lv.${lvl}</span>` : `<span class="badge-page">待复习</span>`;
      return `
    <div class="vocab-row-card">
      <div class="vocab-card-top">
        <div>
          <span class="vocab-word">${escapeHtml(v.word)}</span>
          ${srsTag}
        </div>
        <div>
          <button class="btn-mini" data-vlist-speak="${idx}">🔊 发音</button>
          <button class="btn-mini" data-vlist-del="${idx}">删除</button>
        </div>
      </div>
      <div class="vocab-meaning">${escapeHtml(v.meaning_zh)}</div>
      ${v.source_sentence ? `<div class="vocab-note">原句：<em>${escapeHtml(v.source_sentence)}</em></div>` : ""}
    </div>
  `;
    })
    .join("");

  el.vocabListContainer.querySelectorAll("[data-vlist-speak]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = state.vocabList[parseInt(btn.getAttribute("data-vlist-speak"), 10)];
      if (item) speakSnippet(item.word, false);
    });
  });

  el.vocabListContainer.querySelectorAll("[data-vlist-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.getAttribute("data-vlist-del"), 10);
      state.vocabList.splice(idx, 1);
      saveVocabToDisk();
      updateSrsDueBadge();
      refreshSentenceVocabHighlights();
      renderVocabListItems();
    });
  });
}

export function renderVocabModal() {
  el.vocabTotalInfo.textContent = `共 ${state.vocabList.length} 条收藏`;
  updateSrsDueBadge();
  if (state.vocabViewMode === "srs") {
    switchVocabModalMode("srs");
  } else {
    switchVocabModalMode("list");
  }
}
