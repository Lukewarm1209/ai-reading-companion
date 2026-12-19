// Dedicated Bookshelf Management, Server-Side Full-Text Search, Quick Peek & Batch Operations

import {
  state,
  el,
  SUPPORTED_LANGUAGES,
  CANONICAL_CATEGORIES,
  LAST_OPENED_ART_KEY,
} from "./state.js";
import {
  showToast,
  escapeHtml,
  openModal,
  closeModal,
  downloadBlobFile,
  requireApiKeyOrOpenSettings,
  ensureFullArticleLoaded,
  saveArticleToDisk,
  getCategoryMeta,
  getLanguageMeta,
  inferLanguageCode,
  normalizeDifficulty,
  getDifficultyMeta,
  normalizeArticleRecord,
  batchPatchArticles,
  populateExistingIssuesDatalist,
  aiRateSingleArticle,
} from "./utils.js";
import { selectArticle, toggleArticleInPlaylist } from "./reader-audio.js";
export function populateLangSelectOptions() {
  if (!el.shelfLangSelect) return;
  const langs = Array.from(new Set(state.articles.map((a) => a.lang || "en-GB")));
  const prev = state.shelfLangFilter;
  el.shelfLangSelect.innerHTML =
    `<option value="ALL">全部语种</option>` +
    langs
      .map((code) => {
        const meta = getLanguageMeta(code);
        const cnt = state.articles.filter((a) => (a.lang || "en-GB") === code).length;
        return `<option value="${escapeHtml(code)}">${escapeHtml(meta.flag)} ${escapeHtml(meta.shortLabel)} · ${escapeHtml(meta.label.split(" (")[0])} (${cnt})</option>`;
      })
      .join("");
  if (langs.includes(prev)) {
    el.shelfLangSelect.value = prev;
  } else {
    state.shelfLangFilter = "ALL";
    el.shelfLangSelect.value = "ALL";
  }
}

export function populateIssueSelectOptions() {
  if (!el.shelfIssueSelect) return;
  const issues = Array.from(new Set(state.articles.map((a) => a.issueTitle || "未命名来源")));
  const prev = state.shelfIssueFilter;
  el.shelfIssueSelect.innerHTML =
    `<option value="ALL">全部来源</option>` +
    issues
      .map((iss) => {
        const cnt = state.articles.filter((a) => a.issueTitle === iss).length;
        return `<option value="${escapeHtml(iss)}">${escapeHtml(iss)} (${cnt})</option>`;
      })
      .join("");
  if (issues.includes(prev)) {
    el.shelfIssueSelect.value = prev;
  } else {
    state.shelfIssueFilter = "ALL";
    el.shelfIssueSelect.value = "ALL";
  }
}

export function clearServerSearchState() {
  if (state.serverSearchTimer) {
    clearTimeout(state.serverSearchTimer);
    state.serverSearchTimer = null;
  }
  if (state.serverSearchAbortCtrl) {
    state.serverSearchAbortCtrl.abort();
    state.serverSearchAbortCtrl = null;
  }
  state.serverSearchMatches.clear();
  state.serverSearchQuery = "";
}

export function triggerServerFullTextSearch(rawQuery) {
  const qTrim = String(rawQuery || "").trim();
  if (state.serverSearchTimer) {
    clearTimeout(state.serverSearchTimer);
    state.serverSearchTimer = null;
  }
  if (state.serverSearchAbortCtrl) {
    state.serverSearchAbortCtrl.abort();
    state.serverSearchAbortCtrl = null;
  }
  if (!qTrim) {
    state.serverSearchMatches.clear();
    state.serverSearchQuery = "";
    return;
  }

  state.serverSearchTimer = setTimeout(async () => {
    const ctrl = new AbortController();
    state.serverSearchAbortCtrl = ctrl;
    try {
      const res = await fetch(`/api/articles/search?q=${encodeURIComponent(qTrim)}&limit=400`, {
        signal: ctrl.signal,
      });
      if (!res.ok) return;
      const data = await res.json();
      if (ctrl.signal.aborted || String(state.shelfSearchQuery || "").trim() !== qTrim) return;
      state.serverSearchMatches.clear();
      state.serverSearchQuery = qTrim.toLowerCase();
      for (const hit of data.matches || []) {
        if (hit && hit.id) {
          state.serverSearchMatches.set(hit.id, {
            matchZone: hit.matchZone || "全文匹配",
            snippet: hit.snippet || "",
            sentIdx: typeof hit.sentIdx === "number" ? hit.sentIdx : -1,
          });
        }
      }
      if (state.activeView === "shelf") {
        renderArticleShelf();
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
    } finally {
      if (state.serverSearchAbortCtrl === ctrl) {
        state.serverSearchAbortCtrl = null;
      }
    }
  }, 120);
}

export function matchArticleSearch(art, qLower) {
  if (!qLower) return { matched: true, matchZone: "", snippet: "" };
  const srvHit =
    state.serverSearchQuery === qLower ? state.serverSearchMatches.get(art.id) || null : null;

  if (
    String(art.title || "").toLowerCase().includes(qLower) ||
    String(art.subtitle || "").toLowerCase().includes(qLower)
  ) {
    return { matched: true, matchZone: "标题匹配", snippet: "" };
  }
  if (
    String(art.category || "").toLowerCase().includes(qLower) ||
    String(art.section || "").toLowerCase().includes(qLower) ||
    String(art.issueTitle || "").toLowerCase().includes(qLower) ||
    (art.tags || []).some((t) => String(t).toLowerCase().includes(qLower))
  ) {
    return { matched: true, matchZone: "分类/标签匹配", snippet: "" };
  }
  if (String(art.summary_zh || "").toLowerCase().includes(qLower)) {
    return { matched: true, matchZone: "导读匹配", snippet: srvHit?.snippet || "" };
  }
  if (
    (art.vocabWords || []).some((w) => String(w || "").toLowerCase().includes(qLower)) ||
    (art.vocabulary || []).some(
      (v) =>
        String(v.word || "").toLowerCase().includes(qLower) ||
        String(v.meaning_zh || "").toLowerCase().includes(qLower) ||
        String(v.economist_usage || "").toLowerCase().includes(qLower)
    )
  ) {
    return { matched: true, matchZone: "核心词汇匹配", snippet: srvHit?.snippet || "" };
  }
  if (
    String(art.firstPreviewEn || "").toLowerCase().includes(qLower) ||
    String(art.firstPreviewZh || "").toLowerCase().includes(qLower)
  ) {
    return {
      matched: true,
      matchZone: "正文原句匹配",
      snippet: srvHit?.snippet || String(art.firstPreviewEn || "").slice(0, 165),
    };
  }
  for (const p of art.paragraphs || []) {
    for (const s of p.sentences || []) {
      if (
        String(s.en || "").toLowerCase().includes(qLower) ||
        String(s.zh || "").toLowerCase().includes(qLower)
      ) {
        const snip = (s.en + (s.zh ? " — " + s.zh : "")).slice(0, 175);
        return { matched: true, matchZone: "正文原句匹配", snippet: srvHit?.snippet || snip };
      }
    }
  }
  if (srvHit) {
    return {
      matched: true,
      matchZone: srvHit.matchZone || "正文原句匹配",
      snippet: srvHit.snippet || "",
    };
  }
  return { matched: false, matchZone: "", snippet: "" };
}

export function isViewingArchivedBucket() {
  return state.shelfSpecialBucket === "ARCHIVED" || state.shelfStatusFilter === "archived";
}

export function isViewingStarredBucket() {
  return state.shelfSpecialBucket === "STARRED" || state.shelfStatusFilter === "starred";
}

export function syncBatchActionBarUI() {
  const validIds = new Set(state.articles.map((a) => a.id));
  for (const id of Array.from(state.selectedShelfIds)) {
    if (!validIds.has(id)) state.selectedShelfIds.delete(id);
  }
  const selCount = state.selectedShelfIds.size;
  const showBar = state.isBatchMode || selCount > 0;
  if (el.batchActionBar) el.batchActionBar.classList.toggle("hidden", !showBar);
  if (el.btnToggleBatchMode) el.btnToggleBatchMode.classList.toggle("active", showBar);
  if (el.batchSelectedCount) el.batchSelectedCount.textContent = String(selCount);

  const selectedArts = state.articles.filter((a) => state.selectedShelfIds.has(a.id));
  const allStarred = selCount > 0 && selectedArts.every((a) => a.starred);
  const allDone = selCount > 0 && selectedArts.every((a) => a.studyStatus === "done");
  const allArchived = selCount > 0 && selectedArts.every((a) => a.archived);

  if (el.btnBatchStar) {
    el.btnBatchStar.disabled = selCount === 0;
    el.btnBatchStar.textContent = allStarred ? "☆ 取消重点" : "⭐ 重点";
  }
  if (el.btnBatchDone) {
    el.btnBatchDone.disabled = selCount === 0;
    el.btnBatchDone.textContent = allDone ? "↺ 标未读" : "✓ 已学";
  }
  if (el.btnBatchArchive) {
    el.btnBatchArchive.disabled = selCount === 0;
    el.btnBatchArchive.textContent = allArchived ? "↺ 移回书架" : "📥 归档";
  }
  if (el.btnBatchEditMeta) el.btnBatchEditMeta.disabled = selCount === 0;
  if (el.btnBatchMerge) el.btnBatchMerge.disabled = selCount < 2;
  if (el.btnBatchQueue) el.btnBatchQueue.disabled = selCount === 0;
  if (el.btnBatchAiRate) el.btnBatchAiRate.disabled = selCount === 0;
  if (el.btnBatchExportMd) el.btnBatchExportMd.disabled = selCount === 0;
  if (el.btnBatchDelete) el.btnBatchDelete.disabled = selCount === 0;
  if (el.btnBatchSelectAll) {
    const allVisSelected =
      state.lastFilteredArticleIds.length > 0 && state.lastFilteredArticleIds.every((id) => state.selectedShelfIds.has(id));
    el.btnBatchSelectAll.textContent = allVisSelected ? "取消全选" : "全选当前";
  }
}

export function toggleShelfSelection(articleId, shiftKey = false) {
  if (!articleId) return;
  if (
    shiftKey &&
    state.lastClickedShelfId &&
    state.lastFilteredArticleIds.includes(state.lastClickedShelfId) &&
    state.lastFilteredArticleIds.includes(articleId)
  ) {
    const aIdx = state.lastFilteredArticleIds.indexOf(state.lastClickedShelfId);
    const bIdx = state.lastFilteredArticleIds.indexOf(articleId);
    const [from, to] = aIdx <= bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
    const shouldSelect = !state.selectedShelfIds.has(articleId);
    for (let i = from; i <= to; i++) {
      const id = state.lastFilteredArticleIds[i];
      if (shouldSelect) state.selectedShelfIds.add(id);
      else state.selectedShelfIds.delete(id);
    }
    state.isBatchMode = true;
  } else {
    if (state.selectedShelfIds.has(articleId)) state.selectedShelfIds.delete(articleId);
    else state.selectedShelfIds.add(articleId);
  }
  state.lastClickedShelfId = articleId;
  state.shelfFocusedId = articleId;
  renderArticleShelf();
}

export async function toggleShelfArticleStar(articleId) {
  const art = state.articles.find((a) => a.id === articleId);
  if (!art) return;
  const nextStar = !art.starred;
  await batchPatchArticles([art.id], { starred: nextStar });
  showToast(nextStar ? `⭐ 已加入重点精读：《${art.title}》` : `已取消重点标记：《${art.title}》`, 2200);
}

export async function archiveShelfArticleAndAdvance(articleId, inQuickPeek = false) {
  const art = state.articles.find((a) => a.id === articleId);
  if (!art) return;
  const prevArchived = Boolean(art.archived);
  const nextArchived = !prevArchived;

  // Determine next focus target before item leaves the current list
  const curPos = state.lastFilteredArticleIds.indexOf(articleId);
  let nextFocusId = "";
  if (curPos >= 0 && state.lastFilteredArticleIds.length > 1) {
    nextFocusId =
      curPos + 1 < state.lastFilteredArticleIds.length
        ? state.lastFilteredArticleIds[curPos + 1]
        : state.lastFilteredArticleIds[curPos - 1];
  }

  state.selectedShelfIds.delete(articleId);
  await batchPatchArticles([articleId], { archived: nextArchived });

  if (nextFocusId && state.lastFilteredArticleIds.includes(nextFocusId)) {
    state.shelfFocusedId = nextFocusId;
    if (inQuickPeek) {
      openQuickPeekModal(nextFocusId);
    } else {
      renderArticleShelf();
    }
  } else if (inQuickPeek) {
    closeModal("quickPeekModal");
  }

  const shortTitle = art.title && art.title.length > 24 ? art.title.slice(0, 24) + "…" : art.title;
  showToast(
    nextArchived ? `📥 已归档《${shortTitle}》` : `↺ 已移回主书架《${shortTitle}》`,
    4200,
    {
      label: "↩ 撤销",
      onAction: () => {
        batchPatchArticles([articleId], { archived: prevArchived });
      },
    }
  );
}

export function renderArticleShelf() {
  state.articles.forEach(normalizeArticleRecord);
  const activeMainArticles = state.articles.filter((a) => !a.archived);
  const starredCount = state.articles.filter((a) => a.starred && !a.archived).length;
  const archivedCount = state.articles.filter((a) => a.archived).length;
  if (el.navShelfCount) el.navShelfCount.textContent = String(activeMainArticles.length);

  if (el.btnDimCategory) el.btnDimCategory.classList.toggle("active", state.shelfSidebarDim === "category");
  if (el.btnDimIssue) el.btnDimIssue.classList.toggle("active", state.shelfSidebarDim === "issue");
  if (el.btnLayoutGrouped) el.btnLayoutGrouped.classList.toggle("active", state.shelfLayoutMode === "grouped");
  if (el.btnLayoutGrid) el.btnLayoutGrid.classList.toggle("active", state.shelfLayoutMode === "grid");
  if (el.btnLayoutList) el.btnLayoutList.classList.toggle("active", state.shelfLayoutMode === "list");

  populateLangSelectOptions();
  populateIssueSelectOptions();

  const qLower = state.shelfSearchQuery.trim().toLowerCase();
  if (el.btnClearSearch) {
    el.btnClearSearch.classList.toggle("hidden", !qLower);
  }

  const viewingArchived = isViewingArchivedBucket();
  const viewingStarred = isViewingStarredBucket();

  // 1. Pre-filter by Workflow Bucket, Language, Difficulty, Issue, Status, and Search Query
  const baseFiltered = [];
  const matchZones = new Map();
    const matchSnippets = new Map();

  for (const art of state.articles) {
    if (viewingArchived) {
      if (!art.archived) continue;
    } else {
      if (art.archived) continue;
    }
    if (viewingStarred && !art.starred) continue;

    if (state.shelfLangFilter !== "ALL" && (art.lang || "en-GB") !== state.shelfLangFilter) continue;
    if (state.shelfDifficultyFilter === "unrated" && art.difficulty > 0) continue;
    if (
      state.shelfDifficultyFilter !== "ALL" &&
      state.shelfDifficultyFilter !== "unrated" &&
      String(art.difficulty || 0) !== state.shelfDifficultyFilter
    ) {
      continue;
    }
    if (state.shelfIssueFilter !== "ALL" && art.issueTitle !== state.shelfIssueFilter) continue;
    if (state.shelfStatusFilter === "unread" && art.studyStatus === "done") continue;
    if (
      state.shelfStatusFilter === "reading" &&
      (art.studyStatus === "done" || !((art.progressPct || 0) > 0 || (art.lastSentenceIdx || 0) > 0))
    ) {
      continue;
    }
    if (state.shelfStatusFilter === "done" && art.studyStatus !== "done") continue;
    if (
      state.shelfStatusFilter === "notes" &&
      !((art.chatHistory && art.chatHistory.length > 0) || (art._noteCount || 0) > 0)
    ) {
      continue;
    }

    const m = matchArticleSearch(art, qLower);
    if (!m.matched) continue;
    if (m.matchZone && qLower) matchZones.set(art.id, m.matchZone);
      if (m.snippet && qLower) matchSnippets.set(art.id, m.snippet);
    baseFiltered.push(art);
  }

  // 2. Build Left Navigation Rail: Smart Workflow Buckets + Dual Dimension (Category vs Issue)
  const bucketPool = viewingArchived ? state.articles.filter((a) => a.archived) : activeMainArticles;
  const catCounts = new Map();
  for (const art of baseFiltered) {
    catCounts.set(art.category, (catCounts.get(art.category) || 0) + 1);
  }

  const allKnownCats = new Set([
    ...CANONICAL_CATEGORIES.map((c) => c.id),
    ...bucketPool.map((a) => a.category),
  ]);
  const orderedCats = Array.from(allKnownCats)
    .filter((catId) => bucketPool.some((a) => a.category === catId))
    .sort((a, b) => getCategoryMeta(a).order - getCategoryMeta(b).order);

  if (state.shelfCategoryFilter !== "ALL" && !orderedCats.includes(state.shelfCategoryFilter)) {
    state.shelfCategoryFilter = "ALL";
  }

  if (el.shelfCategoryList) {
    const isMainAllActive =
      !viewingArchived &&
      !viewingStarred &&
      state.shelfCategoryFilter === "ALL" &&
      (state.shelfSidebarDim !== "issue" || state.shelfIssueFilter === "ALL");

    const bucketsHtml = `
      <button class="shelf-cat-btn ${isMainAllActive ? "active" : ""}" data-bucket-id="MAIN">
        <div class="shelf-cat-name">
          <span class="shelf-cat-en">📚 全部主书架</span>
          <span class="shelf-cat-zh">待读与在读文章</span>
        </div>
        <span class="pill-count">${activeMainArticles.length}</span>
      </button>
      <button class="shelf-cat-btn ${viewingStarred ? "active" : ""}" data-bucket-id="STARRED">
        <div class="shelf-cat-name">
          <span class="shelf-cat-en">⭐ 重点精读</span>
          <span class="shelf-cat-zh">高优精选必读队列</span>
        </div>
        <span class="pill-count">${starredCount}</span>
      </button>
      <button class="shelf-cat-btn ${viewingArchived ? "active" : ""}" data-bucket-id="ARCHIVED">
        <div class="shelf-cat-name">
          <span class="shelf-cat-en">📥 归档箱</span>
          <span class="shelf-cat-zh">已跳过或历史封存</span>
        </div>
        <span class="pill-count">${archivedCount}</span>
      </button>
      <div class="shelf-nav-divider"></div>
    `;

    let dimItemsHtml = "";
    if (state.shelfSidebarDim === "issue") {
      const issueStatsMap = new Map();
      for (const art of bucketPool) {
        if (viewingStarred && !art.starred) continue;
        const iss = art.issueTitle || "未命名来源";
        if (!issueStatsMap.has(iss)) {
          issueStatsMap.set(iss, { total: 0, done: 0, latestAt: "" });
        }
        const st = issueStatsMap.get(iss);
        st.total++;
        if (art.studyStatus === "done") st.done++;
        const ts = String(art.createdAt || "");
        if (ts > st.latestAt) st.latestAt = ts;
      }
      const orderedIssues = Array.from(issueStatsMap.keys()).sort((a, b) => {
        const sa = issueStatsMap.get(a);
        const sb = issueStatsMap.get(b);
        if (sb.latestAt !== sa.latestAt) return sb.latestAt.localeCompare(sa.latestAt);
        return sb.total - sa.total;
      });
      dimItemsHtml = orderedIssues
        .map((iss) => {
          const st = issueStatsMap.get(iss);
          const pct = st.total > 0 ? Math.round((st.done / st.total) * 100) : 0;
          const isAct = state.shelfIssueFilter === iss;
          return `
            <button class="shelf-cat-btn ${isAct ? "active" : ""}" data-issue-nav="${escapeHtml(iss)}">
              <div class="shelf-cat-name" style="min-width:0;flex:1;">
                <span class="shelf-cat-en" title="${escapeHtml(iss)}">${escapeHtml(iss)}</span>
                <span class="shelf-cat-zh">已精读 ${st.done}/${st.total} 篇 (${pct}%)</span>
                <div class="shelf-issue-prog"><div class="shelf-issue-prog-fill" style="width:${pct}%"></div></div>
              </div>
              <span class="pill-count">${st.total}</span>
            </button>
          `;
        })
        .join("");
    } else {
      dimItemsHtml = orderedCats
        .map((catId) => {
          const meta = getCategoryMeta(catId);
          const cnt = catCounts.get(catId) || 0;
          return `
            <button class="shelf-cat-btn ${state.shelfCategoryFilter === catId ? "active" : ""}" data-cat-id="${escapeHtml(catId)}">
              <div class="shelf-cat-name">
                <span class="shelf-cat-en">${escapeHtml(catId)}</span>
                <span class="shelf-cat-zh">${escapeHtml(meta.zh)}</span>
              </div>
              <span class="pill-count">${cnt}</span>
            </button>
          `;
        })
        .join("");
    }

    el.shelfCategoryList.innerHTML = bucketsHtml + dimItemsHtml;

    el.shelfCategoryList.querySelectorAll("[data-bucket-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bId = btn.getAttribute("data-bucket-id") || "MAIN";
        state.shelfSpecialBucket = bId;
        state.isInlineRenamingIssue = false;
        if (bId === "MAIN") {
          state.shelfCategoryFilter = "ALL";
          if (state.shelfSidebarDim === "issue") {
            state.shelfIssueFilter = "ALL";
            if (el.shelfIssueSelect) el.shelfIssueSelect.value = "ALL";
          }
          if (state.shelfStatusFilter === "starred" || state.shelfStatusFilter === "archived") {
            state.shelfStatusFilter = "ALL";
            if (el.shelfStatusSelect) el.shelfStatusSelect.value = "ALL";
          }
        } else if (bId === "STARRED") {
          if (state.shelfStatusFilter === "archived") {
            state.shelfStatusFilter = "ALL";
            if (el.shelfStatusSelect) el.shelfStatusSelect.value = "ALL";
          }
        } else if (bId === "ARCHIVED") {
          if (state.shelfStatusFilter === "starred") {
            state.shelfStatusFilter = "ALL";
            if (el.shelfStatusSelect) el.shelfStatusSelect.value = "ALL";
          }
        }
        renderArticleShelf();
      });
    });

    el.shelfCategoryList.querySelectorAll("[data-cat-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pickedCat = btn.getAttribute("data-cat-id");
        state.shelfCategoryFilter = state.shelfCategoryFilter === pickedCat ? "ALL" : pickedCat;
        renderArticleShelf();
      });
    });

    el.shelfCategoryList.querySelectorAll("[data-issue-nav]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pickedIss = btn.getAttribute("data-issue-nav") || "ALL";
        state.isInlineRenamingIssue = false;
        state.shelfIssueFilter = state.shelfIssueFilter === pickedIss ? "ALL" : pickedIss;
        if (el.shelfIssueSelect) el.shelfIssueSelect.value = state.shelfIssueFilter;
        renderArticleShelf();
      });
    });
  }

  // 3. Apply Category Filter & Sort
  let finalArticles =
    state.shelfCategoryFilter === "ALL"
      ? baseFiltered.slice()
      : baseFiltered.filter((a) => a.category === state.shelfCategoryFilter);

  finalArticles.sort((a, b) => {
    if (state.shelfSortOrder === "page_asc") {
      if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
      return String(a.title || "").localeCompare(String(b.title || ""));
    }
    if (state.shelfSortOrder === "diff_asc") {
      const da = a.difficulty || 99;
      const db = b.difficulty || 99;
      if (da !== db) return da - db;
      return a.pageNumber - b.pageNumber;
    }
    if (state.shelfSortOrder === "diff_desc") {
      const da = a.difficulty || 0;
      const db = b.difficulty || 0;
      if (da !== db) return db - da;
      return a.pageNumber - b.pageNumber;
    }
    if (state.shelfSortOrder === "short_first") {
      return (a._wordCount || 0) - (b._wordCount || 0);
    }
    if (state.shelfSortOrder === "long_first") {
      return (b._wordCount || 0) - (a._wordCount || 0);
    }
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  });

  state.lastFilteredArticleIds = finalArticles.map((a) => a.id);
  if (state.shelfFocusedId && !state.lastFilteredArticleIds.includes(state.shelfFocusedId)) {
    state.shelfFocusedId = "";
  }

  // 4. Stats Bar & Whole-Issue Quick Actions
  const totalDone = activeMainArticles.filter((a) => a.studyStatus === "done").length;
  const hasFilter =
    state.shelfSpecialBucket !== "MAIN" ||
    state.shelfCategoryFilter !== "ALL" ||
    state.shelfLangFilter !== "ALL" ||
    state.shelfDifficultyFilter !== "ALL" ||
    state.shelfIssueFilter !== "ALL" ||
    state.shelfStatusFilter !== "ALL" ||
    Boolean(qLower);

  if (el.shelfStatsSummary) {
    const langMeta = state.shelfLangFilter !== "ALL" ? getLanguageMeta(state.shelfLangFilter) : null;
    const diffFilterLabel =
      state.shelfDifficultyFilter === "unrated"
        ? "未评级"
        : state.shelfDifficultyFilter !== "ALL"
        ? getDifficultyMeta(state.shelfDifficultyFilter).shortLabel
        : "";
    const bucketLabel = viewingArchived ? "📥 归档箱 · " : viewingStarred ? "⭐ 重点精读 · " : "";
    const totalEstMins = finalArticles.reduce((acc, a) => acc + (a._estMinutes || 1), 0);
    el.shelfStatsSummary.innerHTML =
      `${bucketLabel}共 <strong>${finalArticles.length}</strong>${
        hasFilter ? ` / ${activeMainArticles.length}` : ""
      } 篇` +
      ` <span class="muted-small">· 约 ${totalEstMins} 分钟 · 已精读 ${totalDone} 篇</span>` +
      (langMeta ? ` · <strong>${escapeHtml(langMeta.flag)} ${escapeHtml(langMeta.shortLabel)}</strong>` : "") +
      (diffFilterLabel ? ` · <strong>${escapeHtml(diffFilterLabel)}</strong>` : "") +
      (state.shelfIssueFilter !== "ALL" ? ` · <strong>${escapeHtml(state.shelfIssueFilter)}</strong>` : "") +
      (state.shelfCategoryFilter !== "ALL" ? ` · <strong>${escapeHtml(state.shelfCategoryFilter)}</strong>` : "") +
      (qLower ? ` · 搜寻 <strong>"${escapeHtml(state.shelfSearchQuery.trim())}"</strong>` : "");
  }

  if (el.issueQuickActions) {
    const showIssueOps = state.shelfIssueFilter !== "ALL";
    el.issueQuickActions.classList.toggle("hidden", !showIssueOps);
    if (showIssueOps) {
      if (state.isInlineRenamingIssue) {
        el.issueQuickActions.innerHTML = `
          <span class="inline-rename-bar">
            <input type="text" id="inlineIssueRenameInput" class="inline-rename-input" value="${escapeHtml(
              state.shelfIssueFilter
            )}" placeholder="输入新刊期或合集名称" />
            <button type="button" id="btnConfirmIssueRename" class="btn btn-primary btn-sm">保存</button>
            <button type="button" id="btnCancelIssueRename" class="btn btn-ghost btn-sm">取消</button>
          </span>
        `;
        const renInput = document.getElementById("inlineIssueRenameInput");
        const doSaveRename = async () => {
          const nextName = String(renInput?.value || "").trim();
          const oldName = state.shelfIssueFilter;
          state.isInlineRenamingIssue = false;
          if (!nextName || nextName === oldName) {
            restoreIssueQuickActionsDom();
            renderArticleShelf();
            return;
          }
          const targetIds = state.articles.filter((a) => a.issueTitle === oldName).map((a) => a.id);
          restoreIssueQuickActionsDom();
          state.shelfIssueFilter = nextName;
          await batchPatchArticles(targetIds, { issueTitle: nextName });
          showToast(`✅ 已将刊期重命名为「${nextName}」（共 ${targetIds.length} 篇）`);
        };
        document.getElementById("btnConfirmIssueRename")?.addEventListener("click", doSaveRename);
        document.getElementById("btnCancelIssueRename")?.addEventListener("click", () => {
          state.isInlineRenamingIssue = false;
          restoreIssueQuickActionsDom();
          renderArticleShelf();
        });
        renInput?.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            doSaveRename();
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            state.isInlineRenamingIssue = false;
            restoreIssueQuickActionsDom();
            renderArticleShelf();
          }
        });
        requestAnimationFrame(() => {
          renInput?.focus();
          renInput?.select();
        });
      } else {
        restoreIssueQuickActionsDom();
        if (el.btnArchiveIssue) {
          el.btnArchiveIssue.textContent = viewingArchived ? "↺ 整期移回主书架" : "📥 整期归档";
        }
      }
    }
  }

  if (el.btnResetFilters) {
    el.btnResetFilters.classList.toggle("hidden", !hasFilter);
  }

  syncBatchActionBarUI();

  // 4b. Continue-Reading Top Strip (P2-7)
  if (el.continueReadingBar) {
    const lastOpenedId = localStorage.getItem(LAST_OPENED_ART_KEY) || "";
    const isInProgress = (a) =>
      a &&
      !a.archived &&
      a.studyStatus !== "done" &&
      ((a.progressPct || 0) > 0 || (a.lastSentenceIdx || 0) > 0);
    let resumeCandidate = lastOpenedId ? state.articles.find((a) => a.id === lastOpenedId && isInProgress(a)) : null;
    if (!resumeCandidate) {
      resumeCandidate =
        state.articles
          .filter(isInProgress)
          .slice()
          .sort((a, b) => (b.progressPct || 0) - (a.progressPct || 0))[0] || null;
    }

    if (resumeCandidate && !qLower && !viewingArchived && resumeCandidate.id !== state.dismissedContinueId) {
      const sentPos = Math.min(resumeCandidate._sentCount || 1, (resumeCandidate.lastSentenceIdx || 0) + 1);
      const totalSents = resumeCandidate._sentCount || 1;
      const pct = resumeCandidate.progressPct || Math.max(2, Math.round((sentPos / totalSents) * 100));
      el.continueReadingBar.innerHTML = `
        <div class="continue-reading-info">
          <span>📖 上次读到：</span>
          <span class="continue-reading-title">${escapeHtml(resumeCandidate.title)}</span>
          <span class="continue-reading-meta">· 第 ${sentPos}/${totalSents} 句 (${pct}%)</span>
        </div>
        <div class="continue-reading-actions">
          <button type="button" class="btn btn-primary btn-sm" data-continue-read="${escapeHtml(
            resumeCandidate.id
          )}">▶ 继续精读</button>
          <button type="button" class="icon-action-btn" data-dismiss-continue="${escapeHtml(
            resumeCandidate.id
          )}" title="暂时收起">×</button>
        </div>
      `;
      el.continueReadingBar.classList.remove("hidden");
      el.continueReadingBar.querySelector("[data-continue-read]")?.addEventListener("click", () => {
        selectArticle(resumeCandidate.id, true);
      });
      el.continueReadingBar.querySelector("[data-dismiss-continue]")?.addEventListener("click", () => {
        state.dismissedContinueId = resumeCandidate.id;
        el.continueReadingBar.classList.add("hidden");
      });
    } else {
      el.continueReadingBar.classList.add("hidden");
    }
  }

  // 5. Render Shelf Content (Grouped / Flat Grid / High-Density Compact List)
  if (!el.shelfCardsContainer) return;
  if (finalArticles.length === 0) {
    const emptyHint = viewingArchived
      ? "📥 归档箱目前是空的。不打算精读的文章可按 <kbd>E</kbd> 或点「📥」归档到这里，保持主书架清爽。"
      : viewingStarred
      ? "⭐ 重点精读队列为空。在任意文章上点击「☆」或按快捷键 <kbd>S</kbd> 即可加入重点精读。"
      : "🔎 没有找到符合当前筛选条件的文章。<br/><br/>试试清空搜寻词或点击上方「重置筛选」。";
    el.shelfCardsContainer.innerHTML = `<div class="chat-empty">${emptyHint}</div>`;
    return;
  }

  const showCheckboxesOnCards = state.isBatchMode || state.selectedShelfIds.size > 0;

  function renderCardHtml(art) {
    const isCurrent = state.currentArticle && state.currentArticle.id === art.id;
    const isDone = art.studyStatus === "done";
    const isSelected = state.selectedShelfIds.has(art.id);
    const isFocused = state.shelfFocusedId === art.id;
    const noteTurns = art._noteCount || 0;
    const matchBadge = matchZones.get(art.id);
      const matchSnippet = matchSnippets.get(art.id) || "";
    const vocabTagFallback = art._isSummary
      ? (art.vocabWords || []).slice(0, 2)
      : (art.vocabulary || []).slice(0, 2).map((v) => v.word);
    const tagList = [...(art.tags || []).slice(0, 3), ...vocabTagFallback].filter(Boolean);

    const langMeta = getLanguageMeta(art.lang);
    const diffMeta = getDifficultyMeta(art.difficulty);
    const diffBadgeHtml = diffMeta.level
      ? `<span class="badge-diff ${diffMeta.cls}" title="${escapeHtml(
          art.difficulty_reason ? `${diffMeta.fullLabel}：${art.difficulty_reason}` : diffMeta.fullLabel
        )}">${escapeHtml(diffMeta.stars)}</span>`
      : `<button class="badge-diff-btn" data-ai-rate="${escapeHtml(art.id)}" title="点击调用 AI 评定本文阅读难度（1~5星）">✨ 评级</button>`;
    const dispPct = isDone ? 100 : art.progressPct || 0;
    const hasProgress = isDone || dispPct > 0 || (art.lastSentenceIdx || 0) > 0;
    const progressRowHtml = hasProgress
      ? `<div class="shelf-progress-row" title="上次读到第 ${(art.lastSentenceIdx || 0) + 1} / ${art._sentCount} 句">
           <div class="shelf-progress-track"><div class="shelf-progress-fill" style="width:${Math.max(4, dispPct)}%"></div></div>
           <span class="shelf-progress-label">${isDone ? "已完读" : `${dispPct}%`}</span>
         </div>`
      : "";
    const readBtnLabel = isDone ? "重读" : (art.lastSentenceIdx || 0) > 0 ? "继续" : "精读";
    const inQueue = state.playlistQueue.includes(art.id);
    const kickerText = `${art.category}${art.pageRange ? ` · ${art.pageRange}` : ""}`;
    const digestHtml = art.summary_zh
      ? `<div class="shelf-card-summary">${escapeHtml(art.summary_zh)}</div>`
      : art.subtitle
      ? `<div class="shelf-card-subtitle">${escapeHtml(art.subtitle)}</div>`
      : "";
    return `
      <div class="shelf-card ${isCurrent ? "active-reading" : ""} ${isDone ? "is-done" : ""} ${
      isSelected ? "is-selected" : ""
    } ${isFocused ? "shelf-focused" : ""}" data-card-id="${escapeHtml(art.id)}">
        <div class="shelf-card-top">
          <div style="display:inline-flex;align-items:center;gap:5px;min-width:0;">
            ${
              showCheckboxesOnCards
                ? `<input type="checkbox" class="card-select-chk" data-select-art="${escapeHtml(art.id)}" ${
                    isSelected ? "checked" : ""
                  } title="勾选批量操作（Shift+点击连选）" />`
                : ""
            }
            <button type="button" class="star-toggle-btn ${art.starred ? "is-starred" : ""}" data-star-art="${escapeHtml(
      art.id
    )}" title="${art.starred ? "取消重点精读 (S)" : "加入重点精读 (S)"}">${art.starred ? "★" : "☆"}</button>
            <span class="card-kicker" title="${escapeHtml(
              `${art.issueTitle || ""} · ${kickerText}`
            )}">${escapeHtml(kickerText)}</span>
          </div>
          <div class="card-top-right">
            ${matchBadge ? `<span class="badge-match">${escapeHtml(matchBadge)}</span>` : ""}
            ${diffBadgeHtml}
            <span class="badge-lang">${escapeHtml(langMeta.flag)} ${escapeHtml(langMeta.shortLabel)}</span>
          </div>
        </div>
        <h3 class="shelf-card-title" data-open-read="${escapeHtml(art.id)}">${escapeHtml(art.title)}</h3>
        ${digestHtml}
          ${matchSnippet ? `<div class="shelf-search-snippet">🔎 ${escapeHtml(matchSnippet)}</div>` : ""}
        ${
          tagList.length
            ? `<div class="shelf-card-tags">${tagList
                .slice(0, 3)
                .map((t) => `<span class="shelf-tag" data-filter-tag="${escapeHtml(t)}">#${escapeHtml(t.slice(0, 22))}</span>`)
                .join("")}</div>`
            : ""
        }
        ${progressRowHtml}
        <div class="shelf-card-footer">
          <span class="shelf-card-meta">${art._sentCount} 句 · ${escapeHtml(
      art._lengthLabel || `~${art._wordCount} 词`
    )} · ~${art._estMinutes}m${noteTurns > 0 ? ` · 💬 ${noteTurns}` : ""}</span>
          <div class="shelf-card-actions">
            <div class="card-hover-actions">
              <button class="icon-action-btn" data-peek-art="${escapeHtml(
                art.id
              )}" title="1秒速览导读与开篇双语 (Space)">👁</button>
              <button class="icon-action-btn" data-archive-art="${escapeHtml(art.id)}" title="${
      art.archived ? "移回主书架 (E)" : "归档跳过 (E)"
    }">${art.archived ? "↺" : "📥"}</button>
              <button class="icon-action-btn ${inQueue ? "in-queue" : ""}" data-queue-art="${escapeHtml(art.id)}" title="${
      inQueue ? "移出连播队列" : "加入连续听读队列"
    }">${inQueue ? "📻✓" : "📻"}</button>
              <button class="icon-action-btn" data-edit-cat="${escapeHtml(art.id)}" title="修改标题、刊期、分类与难度">🏷️</button>
              <button class="icon-action-btn" data-toggle-done="${escapeHtml(art.id)}" title="${
      isDone ? "恢复为未读" : "标记为已精读"
    }">${isDone ? "✓✓" : "✓"}</button>
              <button class="icon-action-btn" data-del-art="${escapeHtml(art.id)}" title="从书架删除">🗑</button>
            </div>
            <button class="btn btn-primary btn-sm" data-open-read="${escapeHtml(art.id)}">${readBtnLabel}</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderListRowHtml(art) {
    const isCurrent = state.currentArticle && state.currentArticle.id === art.id;
    const isDone = art.studyStatus === "done";
    const isSelected = state.selectedShelfIds.has(art.id);
    const isFocused = state.shelfFocusedId === art.id;
    const matchBadge = matchZones.get(art.id);
      const matchSnippet = matchSnippets.get(art.id) || "";
    const langMeta = getLanguageMeta(art.lang);
    const diffMeta = getDifficultyMeta(art.difficulty);
    const diffColHtml = diffMeta.level
      ? `<span class="badge-diff ${diffMeta.cls}" title="${escapeHtml(diffMeta.fullLabel)}">${escapeHtml(
          diffMeta.stars
        )}</span>`
      : `<button class="badge-diff-btn" data-ai-rate="${escapeHtml(art.id)}" title="AI 评级">✨ 评级</button>`;
    const dispPct = isDone ? 100 : art.progressPct || 0;
    const subDigest = art.summary_zh || art.subtitle || "";
    const catLabel = `${art.category}${art.pageRange ? ` · ${art.pageRange}` : ""}`;
    return `
      <div class="shelf-list-row ${isCurrent ? "active-reading" : ""} ${isDone ? "is-done" : ""} ${
      isSelected ? "is-selected" : ""
    } ${isFocused ? "shelf-focused" : ""}" data-card-id="${escapeHtml(art.id)}">
        <div>
          <input type="checkbox" class="card-select-chk" data-select-art="${escapeHtml(art.id)}" ${
      isSelected ? "checked" : ""
    } title="勾选批量操作（Shift+点击连选）" />
        </div>
        <div>
          <button type="button" class="star-toggle-btn ${art.starred ? "is-starred" : ""}" data-star-art="${escapeHtml(
      art.id
    )}" title="${art.starred ? "取消重点精读 (S)" : "加入重点精读 (S)"}">${art.starred ? "★" : "☆"}</button>
        </div>
        <div class="list-col-title-wrap">
          <span class="badge-lang" title="${escapeHtml(langMeta.label)}">${escapeHtml(langMeta.flag)}</span>
          <span class="list-col-title" data-open-read="${escapeHtml(art.id)}" title="${escapeHtml(art.title)}">${escapeHtml(
      art.title
    )}</span>
          ${matchBadge ? `<span class="badge-match">${escapeHtml(matchBadge)}</span>` : ""}
          ${matchSnippet ? `<span class="list-search-snippet" title="${escapeHtml(matchSnippet)}">🔎 ${escapeHtml(matchSnippet)}</span>` : subDigest ? `<span class="list-col-sub">${escapeHtml(subDigest)}</span>` : ""}
        </div>
        <div class="list-col-cat" title="${escapeHtml(`${art.issueTitle} · ${catLabel}`)}">${escapeHtml(catLabel)}</div>
        <div>${diffColHtml}</div>
        <div class="list-col-len">${escapeHtml(art._lengthLabel || `~${art._wordCount}词`)} · ~${art._estMinutes}m</div>
        <div class="list-col-prog">
          <div class="list-mini-track"><div class="list-mini-fill" style="width:${dispPct}%"></div></div>
          <span>${isDone ? "✓ 已读" : dispPct > 0 ? `${dispPct}%` : "未读"}</span>
        </div>
        <div class="list-col-actions">
          <button class="icon-action-btn" data-peek-art="${escapeHtml(art.id)}" title="1秒速览 (Space)">👁</button>
          <button class="icon-action-btn" data-archive-art="${escapeHtml(art.id)}" title="${
      art.archived ? "移回主书架 (E)" : "归档跳过 (E)"
    }">${art.archived ? "↺" : "📥"}</button>
          <button class="icon-action-btn" data-edit-cat="${escapeHtml(art.id)}" title="编辑元数据">🏷️</button>
          <button class="icon-action-btn" data-del-art="${escapeHtml(art.id)}" title="删除">🗑</button>
        </div>
      </div>
    `;
  }

  if (state.shelfLayoutMode === "list") {
    const allVisSelected =
      finalArticles.length > 0 && finalArticles.every((a) => state.selectedShelfIds.has(a.id));
    el.shelfCardsContainer.innerHTML = `
      <div class="shelf-list-wrap">
        <div class="shelf-list-head">
          <div><input type="checkbox" id="chkListSelectAll" class="card-select-chk" ${
            allVisSelected ? "checked" : ""
          } title="全选/清空当前列表" /></div>
          <div>重点</div>
          <div>标题与中文导读摘要（空格键速览 · 回车键精读）</div>
          <div>栏目 · 页码</div>
          <div>难度星级</div>
          <div class="list-col-len">篇幅 · 耗时</div>
          <div class="list-col-prog">学习进度</div>
          <div style="text-align:right;">快捷操作</div>
        </div>
        ${finalArticles.map(renderListRowHtml).join("")}
      </div>
    `;
    document.getElementById("chkListSelectAll")?.addEventListener("change", (ev) => {
      const checked = Boolean(ev.target.checked);
      if (checked) {
        finalArticles.forEach((a) => state.selectedShelfIds.add(a.id));
        state.isBatchMode = true;
      } else {
        finalArticles.forEach((a) => state.selectedShelfIds.delete(a.id));
      }
      renderArticleShelf();
    });
  } else if (state.shelfLayoutMode === "grouped" && state.shelfSidebarDim === "issue" && state.shelfIssueFilter === "ALL") {
    const groupsMap = new Map();
    for (const art of finalArticles) {
      const iss = art.issueTitle || "未命名来源";
      if (!groupsMap.has(iss)) groupsMap.set(iss, []);
      groupsMap.get(iss).push(art);
    }
    el.shelfCardsContainer.innerHTML = Array.from(groupsMap.keys())
      .map((iss) => {
        const list = groupsMap.get(iss);
        const doneCnt = list.filter((a) => a.studyStatus === "done").length;
        return `
          <div class="shelf-category-group">
            <div class="shelf-group-header">
              <span class="shelf-group-redbar"></span>
              <span class="shelf-group-title">${escapeHtml(iss)}</span>
              <span class="shelf-group-count">${list.length} 篇文章 · 已精读 ${doneCnt} 篇</span>
            </div>
            <div class="shelf-cards-grid">
              ${list.map(renderCardHtml).join("")}
            </div>
          </div>
        `;
      })
      .join("");
  } else if (state.shelfLayoutMode === "grouped" && state.shelfCategoryFilter === "ALL") {
    const groupsMap = new Map();
    for (const art of finalArticles) {
      if (!groupsMap.has(art.category)) groupsMap.set(art.category, []);
      groupsMap.get(art.category).push(art);
    }
    const groupCats = Array.from(groupsMap.keys()).sort(
      (a, b) => getCategoryMeta(a).order - getCategoryMeta(b).order
    );
    el.shelfCardsContainer.innerHTML = groupCats
      .map((catId) => {
        const meta = getCategoryMeta(catId);
        const list = groupsMap.get(catId);
        return `
          <div class="shelf-category-group">
            <div class="shelf-group-header">
              <span class="shelf-group-redbar"></span>
              <span class="shelf-group-title">${escapeHtml(catId)}</span>
              <span class="shelf-group-zh">${escapeHtml(meta.zh)}</span>
              <span class="shelf-group-count">${list.length} 篇文章</span>
            </div>
            <div class="shelf-cards-grid">
              ${list.map(renderCardHtml).join("")}
            </div>
          </div>
        `;
      })
      .join("");
  } else {
    el.shelfCardsContainer.innerHTML = `
      <div class="shelf-cards-grid">
        ${finalArticles.map(renderCardHtml).join("")}
      </div>
    `;
  }

  // Bind Card & List Row Interactions
  el.shelfCardsContainer.querySelectorAll("[data-card-id]").forEach((cardEl) => {
    cardEl.addEventListener("click", (ev) => {
      const id = cardEl.getAttribute("data-card-id");
      if (!id) return;
      state.shelfFocusedId = id;
      if (
        ev.target.closest("button") ||
        ev.target.closest("input") ||
        ev.target.closest("[data-open-read]") ||
        ev.target.closest("[data-filter-tag]")
      ) {
        return;
      }
      if (ev.shiftKey || state.isBatchMode) {
        ev.preventDefault();
        toggleShelfSelection(id, Boolean(ev.shiftKey));
      } else {
        el.shelfCardsContainer.querySelectorAll(".shelf-focused").forEach((n) => n.classList.remove("shelf-focused"));
        cardEl.classList.add("shelf-focused");
      }
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-select-art]").forEach((chk) => {
    chk.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const id = chk.getAttribute("data-select-art");
      toggleShelfSelection(id, Boolean(ev.shiftKey));
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-star-art]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleShelfArticleStar(btn.getAttribute("data-star-art"));
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-peek-art]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openQuickPeekModal(btn.getAttribute("data-peek-art"));
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-archive-art]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      archiveShelfArticleAndAdvance(btn.getAttribute("data-archive-art"), false);
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-open-read]").forEach((node) => {
    node.addEventListener("click", (ev) => {
      const id = node.getAttribute("data-open-read");
      if (ev.shiftKey) {
        ev.preventDefault();
        toggleShelfSelection(id, true);
        return;
      }
      selectArticle(id, true);
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-queue-art]").forEach((btn) => {
    btn.addEventListener("click", () => {
      toggleArticleInPlaylist(btn.getAttribute("data-queue-art"));
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-filter-tag]").forEach((tagEl) => {
    tagEl.addEventListener("click", () => {
      const tagTxt = tagEl.getAttribute("data-filter-tag") || "";
      state.shelfSearchQuery = tagTxt;
        if (el.shelfSearchInput) el.shelfSearchInput.value = tagTxt;
        triggerServerFullTextSearch(tagTxt);
        renderArticleShelf();
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-toggle-done]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-toggle-done");
      const art = state.articles.find((a) => a.id === id);
      if (!art) return;
      const nextStatus = art.studyStatus === "done" ? "unread" : "done";
      await batchPatchArticles([id], { studyStatus: nextStatus });
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-edit-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openCategoryEditorModal(btn.getAttribute("data-edit-cat"));
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-ai-rate]").forEach((btn) => {
    btn.addEventListener("click", () => {
      aiRateSingleArticle(btn.getAttribute("data-ai-rate"), btn);
    });
  });

  el.shelfCardsContainer.querySelectorAll("[data-del-art]").forEach((btn) => {
    btn.addEventListener("click", () => {
      deleteArticleWithUndo(btn.getAttribute("data-del-art"));
    });
  });
}

export function restoreIssueQuickActionsDom() {
  if (!el.issueQuickActions) return;
  if (el.issueQuickActions.querySelector("#btnRenameIssue")) return;
  el.issueQuickActions.innerHTML = `
    <button type="button" id="btnRenameIssue" class="btn-mini" title="统一重命名当前刊期/合集名称">✏️ 改刊期名</button>
    <button type="button" id="btnArchiveIssue" class="btn-mini" title="将当前刊期全部文章移入归档箱">📥 整期归档</button>
  `;
  el.btnRenameIssue = document.getElementById("btnRenameIssue");
  el.btnArchiveIssue = document.getElementById("btnArchiveIssue");
  bindIssueQuickActionButtons();
}

export function bindIssueQuickActionButtons() {
  if (el.btnRenameIssue && !el.btnRenameIssue._bound) {
    el.btnRenameIssue._bound = true;
    el.btnRenameIssue.addEventListener("click", () => {
      if (state.shelfIssueFilter === "ALL") return;
      state.isInlineRenamingIssue = true;
      renderArticleShelf();
    });
  }
  if (el.btnArchiveIssue && !el.btnArchiveIssue._bound) {
    el.btnArchiveIssue._bound = true;
    el.btnArchiveIssue.addEventListener("click", async () => {
      if (state.shelfIssueFilter === "ALL") return;
      const targetIssue = state.shelfIssueFilter;
      const viewingArch = isViewingArchivedBucket();
      const nextArch = !viewingArch;
      const targetIds = state.articles
        .filter((a) => a.issueTitle === targetIssue && Boolean(a.archived) === viewingArch)
        .map((a) => a.id);
      if (targetIds.length === 0) return;
      state.shelfIssueFilter = "ALL";
      if (el.shelfIssueSelect) el.shelfIssueSelect.value = "ALL";
      await batchPatchArticles(targetIds, { archived: nextArch });
      showToast(
        nextArch
          ? `📥 已将「${targetIssue}」整期 ${targetIds.length} 篇文章移入归档箱`
          : `↺ 已将「${targetIssue}」整期 ${targetIds.length} 篇文章移回主书架`,
        5500,
        {
          label: "↩ 撤销",
          onAction: async () => {
            state.shelfIssueFilter = targetIssue;
            await batchPatchArticles(targetIds, { archived: viewingArch });
          },
        }
      );
    });
  }
}

// 1-Second Spacebar Quick Peek & Rapid Triage Modal
export function populateQuickPeekContent(articleId) {
  const art = state.articles.find((a) => a.id === articleId);
  if (!art) return;
  const langMeta = getLanguageMeta(art.lang);
  const diffMeta = getDifficultyMeta(art.difficulty);
  if (el.qpKicker) {
    el.qpKicker.textContent = `${art.issueTitle || "未命名来源"} · ${art.category}${
      art.pageRange ? ` · ${art.pageRange}` : ""
    }`;
  }
  if (el.qpBadges) {
    el.qpBadges.innerHTML =
      `<span class="badge-lang">${escapeHtml(langMeta.flag)} ${escapeHtml(langMeta.shortLabel)}</span>` +
      (diffMeta.level ? `<span class="badge-diff ${diffMeta.cls}">${escapeHtml(diffMeta.fullLabel)}</span>` : "") +
      `<span class="muted-small">${art._sentCount} 句 · ${escapeHtml(
        art._lengthLabel || `~${art._wordCount} 词`
      )} · 约 ${art._estMinutes} 分钟</span>`;
  }
  if (el.qpTitle) el.qpTitle.textContent = art.title || "";
  if (el.qpSubtitle) {
    el.qpSubtitle.textContent = art.subtitle || "";
    el.qpSubtitle.classList.toggle("hidden", !art.subtitle);
  }
  if (el.qpSummaryBox) {
    if (art.summary_zh) {
      el.qpSummaryBox.innerHTML = `<div class="ed-summary-title">📖 中文核心导读</div><div>${escapeHtml(
        art.summary_zh
      )}</div>`;
      el.qpSummaryBox.classList.remove("hidden");
    } else {
      el.qpSummaryBox.classList.add("hidden");
    }
  }
  const vocabItems =
    Array.isArray(art.vocabulary) && art.vocabulary.length > 0
      ? art.vocabulary.slice(0, 6).map((v) => `${v.word}${v.meaning_zh ? ` (${v.meaning_zh})` : ""}`)
      : (art.vocabWords || []).slice(0, 6);
  if (el.qpVocabRow) {
    if (vocabItems.length > 0) {
      el.qpVocabRow.innerHTML =
        `<span class="muted-small">📌 核心表达：</span>` +
        vocabItems.map((w) => `<span class="shelf-tag">${escapeHtml(w)}</span>`).join("");
      el.qpVocabRow.classList.remove("hidden");
    } else {
      el.qpVocabRow.classList.add("hidden");
    }
  }
  if (el.qpFirstEn) {
    el.qpFirstEn.textContent = art.firstPreviewEn || "正在加载开篇原文预览…";
  }
  if (el.qpFirstZh) {
    el.qpFirstZh.textContent = art.firstPreviewZh || "";
    el.qpFirstZh.classList.toggle("hidden", !art.firstPreviewZh);
  }
  if (el.btnQpStar) {
    el.btnQpStar.textContent = art.starred ? "★ 已标重点 (S)" : "⭐ 重点精读 (S)";
    el.btnQpStar.classList.toggle("active", Boolean(art.starred));
  }
  if (el.btnQpArchive) {
    el.btnQpArchive.textContent = art.archived ? "↺ 移回主书架 (E)" : "📥 归档跳过 (E)";
  }
  const pos = state.lastFilteredArticleIds.indexOf(art.id);
  if (el.btnQpPrev) el.btnQpPrev.disabled = pos <= 0;
  if (el.btnQpNext) el.btnQpNext.disabled = pos < 0 || pos >= state.lastFilteredArticleIds.length - 1;
}

export function openQuickPeekModal(articleId) {
  const art = state.articles.find((a) => a.id === articleId);
  if (!art) return;
  state.quickPeekArticleId = art.id;
  state.shelfFocusedId = art.id;
  populateQuickPeekContent(art.id);
  openModal("quickPeekModal");
  if (art._isSummary && !art.firstPreviewEn) {
    ensureFullArticleLoaded(art.id).then((loaded) => {
      if (loaded && state.quickPeekArticleId === art.id) {
        populateQuickPeekContent(art.id);
      }
    });
  }
}

export function getEffectiveShelfTargetId() {
  if (state.shelfFocusedId && state.lastFilteredArticleIds.includes(state.shelfFocusedId)) return state.shelfFocusedId;
  if (state.currentArticle && state.lastFilteredArticleIds.includes(state.currentArticle.id)) return state.currentArticle.id;
  return state.lastFilteredArticleIds[0] || "";
}

export function stepShelfFocus(delta, syncQuickPeek = false) {
  if (!state.lastFilteredArticleIds.length) return;
  const curId = syncQuickPeek && state.quickPeekArticleId ? state.quickPeekArticleId : state.shelfFocusedId;
  const curIdx = curId ? state.lastFilteredArticleIds.indexOf(curId) : -1;
  const nextIdx =
    curIdx < 0
      ? 0
      : Math.max(0, Math.min(state.lastFilteredArticleIds.length - 1, curIdx + delta));
  const nextId = state.lastFilteredArticleIds[nextIdx];
  if (!nextId) return;
  state.shelfFocusedId = nextId;

  el.shelfCardsContainer?.querySelectorAll(".shelf-focused").forEach((n) => n.classList.remove("shelf-focused"));
  const targetNode = el.shelfCardsContainer?.querySelector(`[data-card-id="${CSS.escape(nextId)}"]`);
  if (targetNode) {
    targetNode.classList.add("shelf-focused");
    targetNode.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  if (syncQuickPeek) {
    openQuickPeekModal(nextId);
  }
}

// Batch Metadata Editor, Cross-Page Article Merge, Batch AI Rating, Anthology Export & Undoable Batch Delete
export function openBatchEditModal() {
  if (state.selectedShelfIds.size === 0) return;
  populateExistingIssuesDatalist();
  if (el.batchEditModalTitle) {
    el.batchEditModalTitle.textContent = `🏷️ 批量整理所选 ${state.selectedShelfIds.size} 篇文章`;
  }
  if (el.selectBatchCategory) {
    el.selectBatchCategory.innerHTML =
      `<option value="">— 不修改各篇原有栏目分类 —</option>` +
      CANONICAL_CATEGORIES.map(
        (c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.id)} · ${escapeHtml(c.zh)}</option>`
      ).join("");
    el.selectBatchCategory.value = "";
  }
  if (el.inputBatchCustomCategory) el.inputBatchCustomCategory.value = "";
  if (el.inputBatchIssueTitle) el.inputBatchIssueTitle.value = "";
  if (el.inputBatchAddTags) el.inputBatchAddTags.value = "";
  if (el.inputBatchRemoveTags) el.inputBatchRemoveTags.value = "";
  openModal("batchEditModal");
}

export async function mergeSelectedArticles() {
  if (state.selectedShelfIds.size < 2) {
    showToast("请至少勾选 2 篇需要合并的跨页文章");
    return;
  }
  const ids = Array.from(state.selectedShelfIds);
  if (el.btnBatchMerge) {
    el.btnBatchMerge.disabled = true;
    el.btnBatchMerge.textContent = "⏳ 正在合并…";
  }
  try {
    const hydrated = (await Promise.all(ids.map((id) => ensureFullArticleLoaded(id)))).filter(Boolean);
    if (hydrated.length < 2) throw new Error("未能读取所选文章完整正文");

    hydrated.sort((a, b) => {
      const pa = Number.isFinite(a.pageNumber) ? a.pageNumber : 999;
      const pb = Number.isFinite(b.pageNumber) ? b.pageNumber : 999;
      if (pa !== pb) return pa - pb;
      return state.lastFilteredArticleIds.indexOf(a.id) - state.lastFilteredArticleIds.indexOf(b.id);
    });

    const primary = hydrated[0];
    const absorbed = hydrated.slice(1);
    const countSentences = (paras) =>
      (paras || []).reduce((acc, p) => acc + ((p && Array.isArray(p.sentences) ? p.sentences.length : 0)), 0);

    let cumSentences = countSentences(primary.paragraphs);
    if (!primary.annotations || typeof primary.annotations !== "object") primary.annotations = {};
    if (!Array.isArray(primary.chatHistory)) primary.chatHistory = [];
    if (!Array.isArray(primary.vocabulary)) primary.vocabulary = [];
    if (!Array.isArray(primary.tags)) primary.tags = [];

    const seenTags = new Set(primary.tags.map((t) => String(t).toLowerCase()));
    const seenVocab = new Set(primary.vocabulary.map((v) => String(v?.word || "").toLowerCase()).filter(Boolean));
    const pageNums = [];
    const pageLabels = [];
    for (const item of hydrated) {
      if (Number.isFinite(item.pageNumber) && item.pageNumber < 999) pageNums.push(item.pageNumber);
      const matches = String(item.pageRange || "").match(/\d+/g);
      if (matches) {
        matches.forEach((m) => pageNums.push(parseInt(m, 10)));
      } else if (item.pageRange) {
        pageLabels.push(item.pageRange);
      }
    }

    for (const sec of absorbed) {
      const secParas = Array.isArray(sec.paragraphs) ? structuredClone(sec.paragraphs) : [];
      const secSentCount = countSentences(secParas);
      primary.paragraphs = (primary.paragraphs || []).concat(secParas);

      for (const [k, annVal] of Object.entries(sec.annotations || {})) {
        const oldIdx = parseInt(k, 10);
        if (!Number.isNaN(oldIdx) && annVal) {
          primary.annotations[String(oldIdx + cumSentences)] = structuredClone(annVal);
        }
      }
      for (const turn of sec.chatHistory || []) {
        const cloned = structuredClone(turn);
        if (Number.isInteger(cloned.anchorSentenceIdx)) {
          cloned.anchorSentenceIdx += cumSentences;
        }
        for (const strKey of ["content", "text", "anchorLabel"]) {
          if (typeof cloned[strKey] === "string") {
            cloned[strKey] = cloned[strKey].replace(
              /#(\d+)/g,
              (_, n) => `#${parseInt(n, 10) + cumSentences}`
            );
          }
        }
        primary.chatHistory.push(cloned);
      }
      for (const t of sec.tags || []) {
        const clean = String(t || "").trim();
        if (clean && !seenTags.has(clean.toLowerCase())) {
          seenTags.add(clean.toLowerCase());
          primary.tags.push(clean);
        }
      }
      for (const v of sec.vocabulary || []) {
        const wKey = String(v?.word || "").trim().toLowerCase();
        if (wKey && !seenVocab.has(wKey)) {
          seenVocab.add(wKey);
          primary.vocabulary.push(structuredClone(v));
        }
      }
      if (!primary.summary_zh && sec.summary_zh) {
        primary.summary_zh = sec.summary_zh;
      }
      if (sec.starred) primary.starred = true;
      cumSentences += secSentCount;
    }

    if (pageNums.length > 0) {
      const minP = Math.min(...pageNums);
      const maxP = Math.max(...pageNums);
      primary.pageNumber = minP;
      primary.pageRange = minP === maxP ? `p.${minP}` : `pp.${minP}-${maxP}`;
    } else if (pageLabels.length > 0) {
      primary.pageRange = Array.from(new Set(pageLabels)).join(" · ");
    }

    primary._isSummary = false;
    normalizeArticleRecord(primary);
    await saveArticleToDisk(primary);

    const absorbedIds = absorbed.map((a) => a.id);
    await fetch("/api/articles/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete", ids: absorbedIds }),
    });

    const absorbedSet = new Set(absorbedIds);
    state.articles = state.articles.filter((a) => !absorbedSet.has(a.id));
    state.selectedShelfIds.clear();
    state.isBatchMode = false;

    if (state.currentArticle && (state.currentArticle.id === primary.id || absorbedSet.has(state.currentArticle.id))) {
      await selectArticle(primary.id, state.activeView === "reader");
    } else {
      renderArticleShelf();
    }
    showToast(`🔗 已将 ${hydrated.length} 篇文章合并为完整长文《${primary.title}》（共 ${primary._sentCount} 句）`, 4800);
  } catch (err) {
    showToast("合并文章失败: " + err.message, 4500);
  } finally {
    if (el.btnBatchMerge) {
      el.btnBatchMerge.textContent = "🔗 合并长文";
      syncBatchActionBarUI();
    }
  }
}

export async function batchAiRateSelected() {
  if (!requireApiKeyOrOpenSettings()) return;
  const ids = state.lastFilteredArticleIds.filter((id) => state.selectedShelfIds.has(id));
  const targets = ids.length ? ids : Array.from(state.selectedShelfIds);
  if (targets.length === 0) return;

  const origText = el.btnBatchAiRate ? el.btnBatchAiRate.textContent : "✨ 批量评级";
  let done = 0;
  let succeeded = 0;
  if (el.btnBatchAiRate) {
    el.btnBatchAiRate.disabled = true;
    el.btnBatchAiRate.textContent = `⏳ 评级中 (0/${targets.length})…`;
  }

  let nextIdx = 0;
  const concurrency = Math.min(3, targets.length);
  const worker = async () => {
    while (true) {
      const i = nextIdx++;
      if (i >= targets.length) break;
      const art = await ensureFullArticleLoaded(targets[i]);
      if (art) {
        try {
          const res = await window.GeminiService.rateArticleDifficulty(art);
          const lvl = normalizeDifficulty(res?.difficulty);
          if (lvl) {
            art.difficulty = lvl;
            art.difficulty_reason = String(res?.difficulty_reason || "").trim();
            normalizeArticleRecord(art);
            await saveArticleToDisk(art);
            succeeded++;
          }
        } catch {}
      }
      done++;
      if (el.btnBatchAiRate) {
        el.btnBatchAiRate.textContent = `⏳ 评级中 (${done}/${targets.length})…`;
      }
      renderArticleShelf();
    }
  };

  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    showToast(`✨ 批量 AI 难度评级完成：成功更新 ${succeeded}/${targets.length} 篇`);
  } finally {
    if (el.btnBatchAiRate) {
      el.btnBatchAiRate.textContent = origText;
      syncBatchActionBarUI();
    }
  }
}

export async function batchExportMarkdown() {
  const orderedIds = state.lastFilteredArticleIds.filter((id) => state.selectedShelfIds.has(id));
  const ids = orderedIds.length ? orderedIds : Array.from(state.selectedShelfIds);
  if (ids.length === 0) return;

  if (el.btnBatchExportMd) {
    el.btnBatchExportMd.disabled = true;
    el.btnBatchExportMd.textContent = "⏳ 正在生成…";
  }
  try {
    const hydrated = (await Promise.all(ids.map((id) => ensureFullArticleLoaded(id)))).filter(Boolean);
    const dateStr = new Date().toISOString().slice(0, 10);
    const lines = [
      `# AI Reading Companion · 双语精读合集讲义 (${hydrated.length} 篇)`,
      `> 导出日期：${dateStr}`,
      "",
      "## 目录 (Table of Contents)",
    ];
    hydrated.forEach((art, idx) => {
      lines.push(`${idx + 1}. **${art.title}** — *${art.category}${art.pageRange ? ` (${art.pageRange})` : ""}*`);
    });
    lines.push("", "---", "");

    hydrated.forEach((art, aIdx) => {
      const langMeta = getLanguageMeta(art.lang);
      const diffMeta = getDifficultyMeta(art.difficulty);
      lines.push(`# ${aIdx + 1}. ${art.title}`);
      if (art.subtitle) lines.push(`> *${art.subtitle}*`);
      lines.push("");
      lines.push(`- **所属刊期**：${art.issueTitle || art.sourceFile || "Custom"}`);
      lines.push(`- **栏目与页码**：${art.category}${art.pageRange ? ` · ${art.pageRange}` : ""}`);
      lines.push(`- **语种与难度**：${langMeta.flag} ${langMeta.shortLabel}${diffMeta.level ? ` · ${diffMeta.fullLabel}` : ""}`);
      lines.push("");
      if (art.summary_zh) {
        lines.push("### 中文导读");
        lines.push(art.summary_zh, "");
      }
      lines.push("### 双语正文与批注");
      let sCounter = 0;
      const annotations = art.annotations || {};
      for (const p of art.paragraphs || []) {
        for (const s of p.sentences || []) {
          const idx = sCounter++;
          const ann = annotations[String(idx)] || {};
          lines.push(`- **[#${idx + 1}]** ${s.en}`);
          if (s.zh) lines.push(`  - 译：${s.zh}`);
          if (ann.note) lines.push(`  - 📝 **批注**：${ann.note}`);
        }
        lines.push("");
      }
      if (Array.isArray(art.vocabulary) && art.vocabulary.length > 0) {
        lines.push("### 核心地道表达");
        lines.push("| 词汇 / 表达 | 语境释义 | 用法解析 |");
        lines.push("|---|---|---|");
        for (const v of art.vocabulary) {
          const cols = [v.word, v.meaning_zh, v.economist_usage || "-"].map((c) =>
            String(c || "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ")
          );
          lines.push(`| **${cols[0]}** | ${cols[1]} | ${cols[2]} |`);
        }
        lines.push("");
      }
      lines.push("---", "");
    });

    downloadBlobFile(`AI_Reader_Anthology_${dateStr}.md`, lines.join("\n"), "text/markdown;charset=utf-8");
    showToast(`📤 已导出 ${hydrated.length} 篇文章的双语合集讲义 (.md)`);
  } finally {
    if (el.btnBatchExportMd) {
      el.btnBatchExportMd.textContent = "📤 导出合集";
      syncBatchActionBarUI();
    }
  }
}

export function commitPendingBatchDeletion(keepalive = false) {
  if (!state.pendingBatchDeletion) return;
  const { removedItems, timerId, insertedFallbackDemo } = state.pendingBatchDeletion;
  state.pendingBatchDeletion = null;
  clearTimeout(timerId);
  const ids = removedItems.map((it) => it.article.id);
  fetch("/api/articles/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "delete", ids }),
    keepalive,
  }).catch(() => {});
  if (insertedFallbackDemo && state.articles.length === 1 && state.articles[0].id === insertedFallbackDemo.id) {
    saveArticleToDisk(insertedFallbackDemo);
  }
}

export function batchDeleteArticlesWithUndo(ids) {
  const idSet = new Set((ids || []).filter(Boolean));
  if (idSet.size === 0) return;
  commitPendingArticleDeletion(false);
  commitPendingBatchDeletion(false);

  const removedItems = [];
  for (let i = state.articles.length - 1; i >= 0; i--) {
    if (idSet.has(state.articles[i].id)) {
      removedItems.unshift({ article: state.articles[i], index: i });
      state.articles.splice(i, 1);
    }
  }
  if (removedItems.length === 0) return;

  for (const id of idSet) state.selectedShelfIds.delete(id);
  let insertedFallbackDemo = null;
  if (state.articles.length === 0) {
    insertedFallbackDemo = normalizeArticleRecord(structuredClone(window.SAMPLE_ECONOMIST_ARTICLE));
    state.articles = [insertedFallbackDemo];
  }
  if (state.currentArticle && idSet.has(state.currentArticle.id)) {
    selectArticle(state.articles[0].id, false);
  }
  renderArticleShelf();

  const timerId = setTimeout(() => {
    commitPendingBatchDeletion(false);
  }, 5500);
  state.pendingBatchDeletion = { removedItems, timerId, insertedFallbackDemo };

  showToast(`🗑 已批量移出 ${removedItems.length} 篇文章`, 5500, {
    label: "↩ 撤销",
    onAction: () => {
      if (!state.pendingBatchDeletion) return;
      clearTimeout(state.pendingBatchDeletion.timerId);
      if (insertedFallbackDemo) {
        state.articles = state.articles.filter((a) => a.id !== insertedFallbackDemo.id);
      }
      for (const item of removedItems) {
        const pos = Math.min(state.articles.length, Math.max(0, item.index));
        state.articles.splice(pos, 0, item.article);
        state.selectedShelfIds.add(item.article.id);
      }
      state.pendingBatchDeletion = null;
      renderArticleShelf();
      showToast(`已恢复全部 ${removedItems.length} 篇文章`, 2400);
    },
  });
}

export function commitPendingArticleDeletion(keepalive = false) {
  commitPendingBatchDeletion(keepalive);
  if (!state.pendingArticleDeletion) return;
  const { article, timerId, insertedFallbackDemo } = state.pendingArticleDeletion;
  state.pendingArticleDeletion = null;
  clearTimeout(timerId);
  fetch(`/api/articles/${encodeURIComponent(article.id)}`, { method: "DELETE", keepalive }).catch(() => {});
  if (insertedFallbackDemo && state.articles.length === 1 && state.articles[0].id === insertedFallbackDemo.id) {
    saveArticleToDisk(insertedFallbackDemo);
  }
}

export function deleteArticleWithUndo(articleId) {
  const idx = state.articles.findIndex((a) => a.id === articleId);
  if (idx < 0) return;
  // Commit any previous pending deletion before staging a new one
  commitPendingArticleDeletion(false);

  const removedArt = state.articles[idx];
  state.articles.splice(idx, 1);
  state.selectedShelfIds.delete(articleId);

  let insertedFallbackDemo = null;
  if (state.articles.length === 0) {
    insertedFallbackDemo = normalizeArticleRecord(structuredClone(window.SAMPLE_ECONOMIST_ARTICLE));
    state.articles = [insertedFallbackDemo];
  }
  if (state.currentArticle && state.currentArticle.id === removedArt.id) {
    selectArticle(state.articles[0].id, false);
  }
  renderArticleShelf();

  const shortTitle =
    removedArt.title && removedArt.title.length > 26 ? removedArt.title.slice(0, 26) + "…" : removedArt.title;
  const timerId = setTimeout(() => {
    commitPendingArticleDeletion(false);
  }, 5200);

  state.pendingArticleDeletion = { article: removedArt, index: idx, timerId, insertedFallbackDemo };

  showToast(`已移出《${shortTitle}》`, 5200, {
    label: "↩ 撤销",
    onAction: () => {
      if (!state.pendingArticleDeletion || state.pendingArticleDeletion.article.id !== removedArt.id) return;
      clearTimeout(state.pendingArticleDeletion.timerId);
      if (insertedFallbackDemo) {
        state.articles = state.articles.filter((a) => a.id !== insertedFallbackDemo.id);
      }
      const restoreAt = Math.min(state.articles.length, Math.max(0, idx));
      state.articles.splice(restoreAt, 0, removedArt);
      state.pendingArticleDeletion = null;
      renderArticleShelf();
      showToast("已恢复文章至书架", 2200);
    },
  });
}

export function openCategoryEditorModal(articleId) {
  const art = state.articles.find((a) => a.id === articleId);
  if (!art) return;
  state.editingCategoryArticleId = art.id;
  populateExistingIssuesDatalist();
  el.catModalArticleTitle.textContent = `来源：${art.sourceFile || "Custom"}${art.pageRange ? ` · ${art.pageRange}` : ""}`;
  if (el.inputEditTitle) el.inputEditTitle.value = art.title || "";
  if (el.inputEditSubtitle) el.inputEditSubtitle.value = art.subtitle || "";
  if (el.inputEditIssueTitle) el.inputEditIssueTitle.value = art.issueTitle || "";
  el.selectEditCategory.innerHTML = CANONICAL_CATEGORIES.map(
    (c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.id)} · ${escapeHtml(c.zh)}</option>`
  ).join("");

  const isKnown = CANONICAL_CATEGORIES.some((c) => c.id === art.category);
  if (isKnown) {
    el.selectEditCategory.value = art.category;
    el.inputCustomCategory.value = "";
  } else {
    el.selectEditCategory.value = "Demo / Custom";
    el.inputCustomCategory.value = art.category || "";
  }
  if (el.selectEditLang) {
    const currentLang = art.lang || inferLanguageCode(art);
    const hasPreset = SUPPORTED_LANGUAGES.some((l) => l.code === currentLang);
    const optionsHtml = SUPPORTED_LANGUAGES.map(
      (l) => `<option value="${escapeHtml(l.code)}">${escapeHtml(l.flag)} ${escapeHtml(l.label)}</option>`
    ).join("");
    el.selectEditLang.innerHTML = hasPreset
      ? optionsHtml
      : `<option value="${escapeHtml(currentLang)}">🌐 ${escapeHtml(currentLang)}</option>` + optionsHtml;
    el.selectEditLang.value = currentLang;
  }
  if (el.selectEditDifficulty) {
    el.selectEditDifficulty.value = String(normalizeDifficulty(art.difficulty));
  }
  if (el.inputEditDifficultyReason) {
    el.inputEditDifficultyReason.value = art.difficulty_reason || "";
  }
  el.inputEditTags.value = (art.tags || []).join(", ");
  openModal("categoryModal");
}
