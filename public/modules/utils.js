// Core Shared Utilities, Metadata Normalization & Atomic Disk Persistence

import {
  state,
  el,
  SUPPORTED_LANGUAGES,
  CANONICAL_CATEGORIES,
  DIFFICULTY_LABELS,
} from "./state.js";
import { populateSettingsForm } from "../app.js";
import { renderArticleShelf, populateQuickPeekContent } from "./bookshelf.js";
import { renderCurrentArticleBody, updateReaderDoneButton } from "./reader-audio.js";
// Utility Helpers
export function showToast(msg, durationMs = 3200, actionOpt = null) {
  const div = document.createElement("div");
  div.className = "toast";
  const span = document.createElement("span");
  span.textContent = msg;
  div.appendChild(span);

  let removed = false;
  const dismiss = () => {
    if (removed) return;
    removed = true;
    div.remove();
  };

  if (actionOpt && actionOpt.label && typeof actionOpt.onAction === "function") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-action-btn";
    btn.textContent = actionOpt.label;
    btn.addEventListener("click", () => {
      if (removed) return;
      dismiss();
      actionOpt.onAction();
    });
    div.appendChild(btn);
  }

  el.toastContainer.appendChild(div);
  setTimeout(dismiss, durationMs);
  return dismiss;
}

export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderSimpleMarkdown(md) {
  const escaped = escapeHtml(md || "");
  const lines = escaped.split(/\r?\n/);
  const htmlLines = [];
  let inList = false;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const formatted = line
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*(.+?)\*/g, "<em>$1</em>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");

    if (/^#{1,4}\s+/.test(formatted)) {
      if (inList) {
        htmlLines.push("</ul>");
        inList = false;
      }
      const titleTxt = formatted.replace(/^#{1,4}\s+/, "");
      htmlLines.push(`<h4>${titleTxt}</h4>`);
    } else if (/^[-*•]\s+/.test(formatted) || /^\d+\.\s+/.test(formatted)) {
      if (!inList) {
        htmlLines.push("<ul>");
        inList = true;
      }
      const itemTxt = formatted.replace(/^([-*•]|\d+\.)\s+/, "");
      htmlLines.push(`<li>${itemTxt}</li>`);
    } else if (formatted.trim() === "") {
      if (inList) {
        htmlLines.push("</ul>");
        inList = false;
      }
    } else {
      if (inList) {
        htmlLines.push("</ul>");
        inList = false;
      }
      htmlLines.push(`<p>${formatted}</p>`);
    }
  }
  if (inList) htmlLines.push("</ul>");
  return htmlLines.join("");
}

export function openModal(id) {
  document.getElementById(id)?.classList.remove("hidden");
}

export function closeModal(id) {
  document.getElementById(id)?.classList.add("hidden");
}

export function requireApiKeyOrOpenSettings() {
  if (window.GeminiService.isUsingAntigravity()) {
    return true;
  }
  const s = window.GeminiService.getSettings();
  if (!s.apiKey) {
    populateSettingsForm();
    openModal("settingsModal");
    showToast("请先切换到 Antigravity 引擎（免 Key）或填写 Gemini API Key");
    return false;
  }
  return true;
}

export function updateApiStatusIndicator() {
  const s = window.GeminiService.getSettings();
  const agMode = window.GeminiService.getAntigravityMode ? window.GeminiService.getAntigravityMode() : "none";
  if (window.GeminiService.isUsingAntigravity()) {
    el.apiStatusDot.classList.add("ready");
    if (el.apiStatusLabel) {
      el.apiStatusLabel.textContent = "Antigravity Ultra";
      el.apiStatusLabel.title = agMode === "agy_cli" ? "Antigravity CLI standalone backend" : "Antigravity Session backend";
    }
  } else if (s.aiProvider === "antigravity" && agMode === "agy_cli_unauthenticated") {
    el.apiStatusDot.classList.remove("ready");
    if (el.apiStatusLabel) el.apiStatusLabel.textContent = "Antigravity 未登录";
  } else if (s.apiKey) {
    el.apiStatusDot.classList.add("ready");
    if (el.apiStatusLabel) el.apiStatusLabel.textContent = "API 已配置";
  } else {
    el.apiStatusDot.classList.remove("ready");
    if (el.apiStatusLabel) el.apiStatusLabel.textContent = "引擎设置";
  }
}

export async function ensureFullArticleLoaded(articleId) {
  const idx = state.articles.findIndex((a) => a.id === articleId);
  if (idx < 0) return null;
  const art = state.articles[idx];
  if (!art._isSummary && Array.isArray(art.paragraphs) && art.paragraphs.length > 0) {
    return art;
  }
  if (state.inflightArticleLoads.has(articleId)) {
    return state.inflightArticleLoads.get(articleId);
  }
  const p = fetch(`/api/articles/${encodeURIComponent(articleId)}`)
    .then(async (res) => {
      if (!res.ok) return art;
      const full = await res.json();
      if (full && typeof full === "object") {
        delete art._isSummary;
        Object.assign(art, full);
        art._isSummary = false;
        normalizeArticleRecord(art);
      }
      return art;
    })
    .catch(() => art)
    .finally(() => {
      state.inflightArticleLoads.delete(articleId);
    });
  state.inflightArticleLoads.set(articleId, p);
  return p;
}

// Persistence Calls to local backend server
export async function saveArticleToDisk(article) {
  if (!article || !article.id) return;
  // Safety guard: never overwrite a full article file on disk with an unhydrated summary record
  if (article._isSummary && (!Array.isArray(article.paragraphs) || article.paragraphs.length === 0)) {
    console.warn("Blocked saving unhydrated summary article:", article.id);
    return;
  }
  try {
    const payload = { ...article };
    delete payload._isSummary;
    delete payload._sentCount;
    delete payload._wordCount;
    delete payload._lengthLabel;
    delete payload._estMinutes;
    delete payload._noteCount;
    delete payload.noteCount;
    delete payload.vocabWords;
    delete payload.firstPreviewEn;
    delete payload.firstPreviewZh;
    await fetch(`/api/articles/${encodeURIComponent(article.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.warn("Failed to save article to disk:", err);
  }
}

export async function saveVocabToDisk() {
  el.vocabCountBadge.textContent = String(state.vocabList.length);
  try {
    await fetch("/api/vocab", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state.vocabList),
    });
  } catch (err) {
    console.warn("保存生词本失败:", err);
  }
}

// Flatten Sentences & Render Article
export function buildFlatSentences(article) {
  const list = [];
  (article.paragraphs || []).forEach((p, pIdx) => {
    const pText = (p.sentences || []).map((s) => s.en).join(" ");
    (p.sentences || []).forEach((s, sIdx) => {
      list.push({
        globalIdx: list.length,
        pIdx,
        sIdx,
        en: s.en,
        zh: s.zh || "",
        paragraphText: pText,
      });
    });
  });
  return list;
}

export function getCategoryMeta(catName) {
  const found = CANONICAL_CATEGORIES.find((c) => c.id.toLowerCase() === String(catName || "").toLowerCase());
  return found || { id: catName || "Demo / Custom", zh: "自定义栏目", order: 50 };
}

export function inferCanonicalCategory(art) {
  if (art.category && String(art.category).trim()) {
    const exact = CANONICAL_CATEGORIES.find((c) => c.id.toLowerCase() === String(art.category).trim().toLowerCase());
    return exact ? exact.id : String(art.category).trim();
  }
  if (art.id === "sample_economist_ai_productivity" || /Demo/i.test(art.sourceFile || "")) {
    return "Demo / Custom";
  }
  const raw = String(art.section || "");
  for (const c of CANONICAL_CATEGORIES) {
    if (c.id !== "Demo / Custom" && raw.toLowerCase().startsWith(c.id.toLowerCase())) {
      return c.id;
    }
  }
  if (/world this week/i.test(raw)) return "The world this week";
  if (/leader/i.test(raw)) return "Leaders";
  if (/letter/i.test(raw)) return "Letters";
  if (/invitation/i.test(raw)) return "By Invitation";
  if (/briefing/i.test(raw)) return "Briefing";
  if (/britain|bagehot/i.test(raw)) return "Britain";
  if (/europe|charlemagne/i.test(raw)) return "Europe";
  if (/united states|lexington/i.test(raw)) return "United States";
  if (/americas/i.test(raw)) return "The Americas";
  if (/middle east|africa/i.test(raw)) return "Middle East & Africa";
  if (/china|chaguan/i.test(raw)) return "China";
  if (/asia|ashoka/i.test(raw)) return "Asia";
  if (/international|telegram/i.test(raw)) return "International";
  if (/business|bartleby|schumpeter/i.test(raw)) return "Business";
  if (/finance|economics|buttonwood|free exchange/i.test(raw)) return "Finance & economics";
  if (/science|technology|well informed/i.test(raw)) return "Science & technology";
  if (/culture|books|arts/i.test(raw)) return "Culture";
  if (/obituary/i.test(raw)) return "Obituary";
  return raw.trim() || "Demo / Custom";
}

export function inferPageNumber(art) {
  if (typeof art.pageNumber === "number" && Number.isFinite(art.pageNumber)) {
    return art.pageNumber;
  }
  const m = /(\d+)/.exec(String(art.pageRange || ""));
  if (m && !/Demo/i.test(art.pageRange || "")) {
    return parseInt(m[1], 10);
  }
  const idMatch = /_p(\d+)_/i.exec(String(art.id || ""));
  if (idMatch) {
    return parseInt(idMatch[1], 10);
  }
  return 999;
}

export function inferIssueLabel(art) {
  if (art.issueTitle && String(art.issueTitle).trim()) return String(art.issueTitle).trim();
  const src = String(art.sourceFile || "");
  if (/5_December_2026/i.test(src)) return "The Economist · Dec 5th–11th 2026";
  if (/Demo|Built-in/i.test(src)) return "内置精读示范文章";
  return src || "未命名来源";
}

export function getLanguageMeta(langCode) {
  const raw = String(langCode || "en-GB").trim();
  const exact = SUPPORTED_LANGUAGES.find((l) => l.code.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  const base = raw.split(/[-_]/)[0].toLowerCase();
  const byBase = SUPPORTED_LANGUAGES.find((l) => l.code.split("-")[0].toLowerCase() === base);
  if (byBase) return byBase;
  return { code: raw || "en-GB", shortLabel: (base || "EN").toUpperCase(), label: raw || "Unknown", flag: "🌐", isCjk: false };
}

export function inferLanguageCode(art) {
  if (art && art.lang && String(art.lang).trim()) {
    const cleaned = String(art.lang).trim();
    const matched = SUPPORTED_LANGUAGES.find((l) => l.code.toLowerCase() === cleaned.toLowerCase());
    return matched ? matched.code : cleaned;
  }
  const samples = [String(art?.title || ""), String(art?.subtitle || "")];
  let collected = 0;
  for (const p of art?.paragraphs || []) {
    for (const s of p.sentences || []) {
      samples.push(String(s.en || ""));
      collected++;
      if (collected >= 12) break;
    }
    if (collected >= 12) break;
  }
  const text = samples.join(" ").trim();
  if (!text) return "en-GB";
  // Check scripts in unambiguous order
  if (/[\u3040-\u30ff]/.test(text)) return "ja-JP";
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(text)) return "ko-KR";
  if (/[\u0400-\u04ff]/.test(text)) return "ru-RU";
  if (/[\u0600-\u06ff]/.test(text)) return "ar-SA";
  const cjkChars = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const compactLen = text.replace(/\s+/g, "").length || 1;
  if (cjkChars / compactLen > 0.25) return "zh-CN";
  // Score common function words & diacritics so English proper nouns (e.g. "de", "El Niño", "die") never trigger false positives
  const countHits = (re) => (text.match(re) || []).length;
  const enScore = countHits(/\b(the|and|of|to|in|that|is|for|with|was|are|have|from|this|but|they|which|their|will|would)\b/gi);
  const deScore = countHits(/\b(der|das|und|ist|nicht|ein|eine|sich|mit|für|von|auf|den|dem|zu|auch|als)\b/gi) + (/[äöüß]/.test(text) ? 1 : 0);
  const esScore = countHits(/\b(el|la|los|las|que|por|con|para|una|del|en|es|se|como|más|pero|sus)\b/gi) + (/[ñ¿¡]/.test(text) ? 2 : 0);
  const frScore = countHits(/\b(le|les|des|est|une|dans|pour|pas|que|qui|sur|avec|plus|par|son|aux|ces)\b/gi) + (/[œæçêëîïôùûàè]/.test(text) ? 1 : 0);
  const candidates = [
    { code: "de-DE", score: deScore },
    { code: "es-ES", score: esScore },
    { code: "fr-FR", score: frScore },
  ].sort((a, b) => b.score - a.score);
  if (candidates[0].score >= 3 && candidates[0].score > enScore) {
    return candidates[0].code;
  }
  return "en-GB";
}

export function getArticleStats(art, langCode) {
  const meta = getLanguageMeta(langCode || art?.lang);
  let sentCount = 0;
  let unitCount = 0;
  for (const p of art.paragraphs || []) {
    for (const s of p.sentences || []) {
      sentCount++;
      const txt = String(s.en || "").trim();
      if (meta.isCjk) {
        unitCount += txt.replace(/[\s\p{P}\p{S}]/gu, "").length;
      } else {
        unitCount += txt.split(/\s+/).filter(Boolean).length;
      }
    }
  }
  const lengthLabel = meta.isCjk ? `~${unitCount} 字` : `~${unitCount} 词`;
  return { sentCount, wordCount: unitCount, lengthLabel };
}

export function normalizeDifficulty(val) {
  const n = Math.round(Number(val));
  if (Number.isFinite(n) && n >= 1 && n <= 5) return n;
  return 0;
}

export function getDifficultyMeta(level) {
  const n = normalizeDifficulty(level);
  if (!n) {
    return { level: 0, stars: "", shortLabel: "未评级", fullLabel: "未评级", cls: "" };
  }
  const stars = "★".repeat(n) + "☆".repeat(5 - n);
  const zh = DIFFICULTY_LABELS[n] || "";
  return {
    level: n,
    stars,
    shortLabel: `${stars} ${zh}`,
    fullLabel: `${stars} ${n}星 · ${zh}`,
    cls: `diff-${n}`,
  };
}

export function normalizeArticleRecord(art) {
  art.lang = inferLanguageCode(art);
  art.category = inferCanonicalCategory(art);
  art.pageNumber = inferPageNumber(art);
  art.issueTitle = inferIssueLabel(art);
  art.difficulty = normalizeDifficulty(art.difficulty);
  art.difficulty_reason = String(art.difficulty_reason || "").trim();
  art.starred = Boolean(art.starred);
  art.archived = Boolean(art.archived);
  if (!Array.isArray(art.tags)) art.tags = [];
  if (!Array.isArray(art.chatHistory)) art.chatHistory = [];
  if (!art.annotations || typeof art.annotations !== "object" || Array.isArray(art.annotations)) {
    art.annotations = {};
  }
  art.lastSentenceIdx =
    Number.isInteger(art.lastSentenceIdx) && art.lastSentenceIdx >= 0 ? art.lastSentenceIdx : 0;
  art.progressPct =
    typeof art.progressPct === "number" && Number.isFinite(art.progressPct)
      ? Math.max(0, Math.min(100, Math.round(art.progressPct)))
      : art.studyStatus === "done"
      ? 100
      : 0;
  const langMeta = getLanguageMeta(art.lang);
  if (art._isSummary && (!Array.isArray(art.paragraphs) || art.paragraphs.length === 0)) {
    const sCnt = Number(art._sentCount) || 0;
    const wCnt = Number(art._wordCount) || 0;
    art._sentCount = sCnt;
    art._wordCount = wCnt;
    art._lengthLabel = langMeta.isCjk ? `~${wCnt} 字` : `~${wCnt} 词`;
    art._noteCount = Number(art.noteCount) || 0;
  } else {
    const stats = getArticleStats(art, art.lang);
    art._sentCount = stats.sentCount;
    art._wordCount = stats.wordCount;
    art._lengthLabel = stats.lengthLabel;
    const inlineNoteCnt = Object.values(art.annotations || {}).filter(
      (ann) => ann && String(ann.note || "").trim()
    ).length;
    art._noteCount = Math.floor((art.chatHistory?.length || 0) / 2) + inlineNoteCnt;
    if (Array.isArray(art.paragraphs) && art.paragraphs.length > 0) {
      const firstSents = (art.paragraphs[0]?.sentences || []).slice(0, 2);
      art.firstPreviewEn = firstSents
        .map((s) => String(s?.en || "").trim())
        .filter(Boolean)
        .join(" ")
        .slice(0, 360);
      art.firstPreviewZh = firstSents
        .map((s) => String(s?.zh || "").trim())
        .filter(Boolean)
        .join(" ")
        .slice(0, 260);
    }
  }
  art._estMinutes = Math.max(1, Math.round((art._wordCount || 0) / (langMeta.isCjk ? 360 : 210)));
  return art;
}

// Atomic batch metadata patch that persists directly on disk without requiring full prose hydration
export async function batchPatchArticles(ids, patch) {
  const cleanIds = Array.from(new Set((ids || []).map((x) => String(x || "").trim()).filter(Boolean)));
  if (cleanIds.length === 0 || !patch || typeof patch !== "object") return 0;

  const idSet = new Set(cleanIds);
  let touchedCurrent = false;

  for (const art of state.articles) {
    if (!idSet.has(art.id)) continue;
    if (Object.prototype.hasOwnProperty.call(patch, "starred")) art.starred = Boolean(patch.starred);
    if (Object.prototype.hasOwnProperty.call(patch, "archived")) art.archived = Boolean(patch.archived);
    if (Object.prototype.hasOwnProperty.call(patch, "studyStatus")) {
      art.studyStatus = String(patch.studyStatus || "unread");
      if (art.studyStatus === "done") art.progressPct = 100;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "category") && String(patch.category || "").trim()) {
      art.category = String(patch.category).trim();
    }
    if (Object.prototype.hasOwnProperty.call(patch, "issueTitle") && String(patch.issueTitle || "").trim()) {
      art.issueTitle = String(patch.issueTitle).trim();
    }
    if (Object.prototype.hasOwnProperty.call(patch, "title") && String(patch.title || "").trim()) {
      art.title = String(patch.title).trim();
    }
    if (Object.prototype.hasOwnProperty.call(patch, "subtitle")) {
      art.subtitle = String(patch.subtitle || "");
    }
    if (Object.prototype.hasOwnProperty.call(patch, "lang") && String(patch.lang || "").trim()) {
      art.lang = String(patch.lang).trim();
    }
    if (Object.prototype.hasOwnProperty.call(patch, "difficulty")) {
      art.difficulty = normalizeDifficulty(patch.difficulty);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "difficulty_reason")) {
      art.difficulty_reason = String(patch.difficulty_reason || "").trim();
    }
    if (Array.isArray(patch.tags)) {
      art.tags = patch.tags.map((t) => String(t || "").trim()).filter(Boolean);
    }
    if (Array.isArray(patch.addTags) && patch.addTags.length > 0) {
      const seen = new Set((art.tags || []).map((t) => String(t).toLowerCase()));
      for (const t of patch.addTags) {
        const clean = String(t || "").trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          art.tags.push(clean);
        }
      }
    }
    if (Array.isArray(patch.removeTags) && patch.removeTags.length > 0) {
      const rmSet = new Set(patch.removeTags.map((t) => String(t || "").trim().toLowerCase()).filter(Boolean));
      art.tags = (art.tags || []).filter((t) => !rmSet.has(String(t || "").toLowerCase()));
    }
    normalizeArticleRecord(art);
    if (state.currentArticle && state.currentArticle.id === art.id) touchedCurrent = true;
  }

  if (touchedCurrent && state.currentArticle) {
    if (el.navReaderTitle) el.navReaderTitle.textContent = state.currentArticle.title;
    updateReaderDoneButton();
    updateReaderMorePopoverActions();
    if (!state.currentArticle._isSummary && state.activeView === "reader") {
      renderCurrentArticleBody();
    }
  }
  if (state.quickPeekArticleId && idSet.has(state.quickPeekArticleId) && el.quickPeekModal && !el.quickPeekModal.classList.contains("hidden")) {
    populateQuickPeekContent(state.quickPeekArticleId);
  }
  renderArticleShelf();

  try {
    await fetch("/api/articles/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "patch", ids: cleanIds, patch }),
    });
  } catch (err) {
    console.warn("Failed to patch batch metadata:", err);
  }
  return cleanIds.length;
}

export function populateExistingIssuesDatalist() {
  if (!el.existingIssuesDatalist) return;
  const issues = Array.from(
    new Set(state.articles.map((a) => String(a.issueTitle || "").trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));
  el.existingIssuesDatalist.innerHTML = issues
    .map((iss) => `<option value="${escapeHtml(iss)}"></option>`)
    .join("");
}

export function updateReaderMorePopoverActions() {
  if (!state.currentArticle) return;
  if (el.btnToggleCurrentStar) {
    el.btnToggleCurrentStar.textContent = state.currentArticle.starred ? "★ 已在重点精读（点击取消）" : "⭐ 加入重点精读";
  }
  if (el.btnToggleCurrentArchive) {
    el.btnToggleCurrentArchive.textContent = state.currentArticle.archived ? "↺ 移回主书架" : "📥 移入归档箱";
  }
}

// Debounced reading & listening progress persistence (P0 #1)
export function scheduleProgressSave(art, sentIdx, totalSents) {
  if (!art || totalSents <= 0) return;
  art.lastSentenceIdx = Math.max(0, Math.min(totalSents - 1, sentIdx));
  const computedPct = Math.round(((art.lastSentenceIdx + 1) / totalSents) * 100);
  art.progressPct = art.studyStatus === "done" ? 100 : Math.max(1, Math.min(100, computedPct));
  if (state.progressSaveTimer) clearTimeout(state.progressSaveTimer);
  state.progressSaveTimer = setTimeout(() => {
    saveArticleToDisk(art);
  }, 800);
}

export async function aiRateSingleArticle(articleId, triggerBtn = null) {
  if (!requireApiKeyOrOpenSettings()) return null;
  const art = await ensureFullArticleLoaded(articleId);
  if (!art) return null;
  const origText = triggerBtn ? triggerBtn.textContent : "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = "⏳ AI评级中…";
  }
  try {
    const res = await window.GeminiService.rateArticleDifficulty(art);
    const lvl = normalizeDifficulty(res?.difficulty);
    if (!lvl) throw new Error("AI 未返回有效星级 (1~5)");
    art.difficulty = lvl;
    art.difficulty_reason = String(res?.difficulty_reason || "").trim();
    normalizeArticleRecord(art);
    await saveArticleToDisk(art);
    renderArticleShelf();
    if (state.currentArticle && state.currentArticle.id === art.id) {
      renderCurrentArticleBody();
    }
    const meta = getDifficultyMeta(lvl);
    showToast(`✨ AI 评级完成：《${art.title}》 → ${meta.fullLabel}`);
    return { difficulty: art.difficulty, difficulty_reason: art.difficulty_reason };
  } catch (err) {
    showToast("AI 评级失败: " + err.message, 4500);
    return null;
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = origText;
    }
  }
}

export function closeAllStudioPopovers(exceptEl = null) {
  const pairs = [
    [el.audioSettingsPopover, el.btnAudioPopover],
    [el.typographyPopover, el.btnTypographyPopover],
    [el.articleMorePopover, el.btnArticleMorePopover],
  ];
  for (const [pop, btn] of pairs) {
    if (!pop || pop === exceptEl) continue;
    pop.classList.add("hidden");
    btn?.classList.remove("active");
  }
}

export function toggleStudioPopover(popEl, triggerBtn) {
  if (!popEl) return;
  const willOpen = popEl.classList.contains("hidden");
  closeAllStudioPopovers(popEl);
  if (!willOpen) {
    popEl.classList.add("hidden");
    triggerBtn?.classList.remove("active");
    return;
  }
  popEl.classList.remove("hidden");
  triggerBtn?.classList.add("active");
  if (triggerBtn) {
    const r = triggerBtn.getBoundingClientRect();
    const popW = popEl.offsetWidth || 312;
    const popH = popEl.offsetHeight || 240;
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, r.right - popW));
    const top = Math.max(58, Math.min(window.innerHeight - popH - 12, r.bottom + 8));
    popEl.style.right = "auto";
    popEl.style.left = `${Math.round(left)}px`;
    popEl.style.top = `${Math.round(top)}px`;
  }
}

export function syncAudioSpeedBadge() {
  if (!el.audioSpeedBadge || !el.selectSpeed) return;
  const v = parseFloat(el.selectSpeed.value) || 1;
  el.audioSpeedBadge.textContent = `${Number.isInteger(v) ? v.toFixed(1) : v}x`;
}

export function downloadBlobFile(filename, content, mimeType) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Defer revocation so Chromium WebView2 / macOS WKWebView downloads finish reading the blob
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function reloadArticlesFromServer() {
  try {
    const artRes = await fetch("/api/articles?summary=1");
    if (artRes.ok) {
      const list = await artRes.json();
      if (Array.isArray(list) && list.length > 0) {
        state.articles = list.map(normalizeArticleRecord);
        state.fullSearchHydrationStarted = false; state.serverSearchMatches.clear(); state.serverSearchQuery = "";
        renderArticleShelf();
      }
    }
  } catch {}
}
