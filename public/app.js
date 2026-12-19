// Main Application Controller & ES Module Bootstrapper for AI Reading Companion

import { state, el, THUMBS_PER_PAGE } from "./modules/state.js";
import {
  showToast,
  escapeHtml,
  openModal,
  closeModal,
  downloadBlobFile,
  requireApiKeyOrOpenSettings,
  updateApiStatusIndicator,
  saveArticleToDisk,
  saveVocabToDisk,
  getLanguageMeta,
  normalizeDifficulty,
  getDifficultyMeta,
  normalizeArticleRecord,
  batchPatchArticles,
  updateReaderMorePopoverActions,
  aiRateSingleArticle,
  closeAllStudioPopovers,
  toggleStudioPopover,
  syncAudioSpeedBadge,
  reloadArticlesFromServer,
} from "./modules/utils.js";
import {
  clearServerSearchState,
  triggerServerFullTextSearch,
  toggleShelfSelection,
  toggleShelfArticleStar,
  archiveShelfArticleAndAdvance,
  renderArticleShelf,
  bindIssueQuickActionButtons,
  openQuickPeekModal,
  getEffectiveShelfTargetId,
  stepShelfFocus,
  openBatchEditModal,
  mergeSelectedArticles,
  batchAiRateSelected,
  batchExportMarkdown,
  batchDeleteArticlesWithUndo,
  openCategoryEditorModal,
} from "./modules/bookshelf.js";
import {
  hideVocabHitPopover,
  hideQuickWordPopover,
  refreshSentenceVocabHighlights,
  updateSrsDueBadge,
  addVocabEntry,
  switchVocabModalMode,
  startSrsReviewSession,
  gradeCurrentSrsCard,
  renderVocabModal,
} from "./modules/vocab-srs.js";
import {
  switchMainView,
  updateReaderDoneButton,
  updatePdfOriginButtonVisibility,
  selectArticle,
  scrollSentenceComfortably,
  updateReaderScrollProgress,
  updateAnchorSentenceUI,
  openInSystemBrowser,
  ensureEdgeVoicesLoaded,
  saveVoicePrefForLang,
  populateBrowserVoicePicker,
  stopAllPlayback,
  playSentenceAt,
  speakSnippet,
  clearSelectedPhrase,
  initSelectionAndPopoverDismissal,
  toggleSentenceHighlightColor,
  renderPdfSplitPage,
  togglePdfSplitDrawer,
  openOriginalPdfViewer,
  renderOriginPdfPage,
  exportCurrentArticleStudyDigest,
  getTypographySettings,
  applyTypographySettings,
  updatePlaylistQueueUI,
  startPlaylistPlayback,
  syncDictationPanelToSentence,
  toggleDictationTrainer,
  checkCurrentDictation,
  initPaneResizers,
} from "./modules/reader-audio.js";
import {
  renderChatHistory,
  submitTutorQuestion,
  toggleVoiceInterruption,
  cancelVoiceRecording,
  toggleShadowRecording,
  runShadowPronunciationEval,
  switchPracticeTab,
  openPracticeModal,
  generateAndRenderQuiz,
  runSentenceWritingGrade,
} from "./modules/tutor-practice.js";
import {
  refreshLocalPdfsList,
  handlePdfFileSelected,
  renderThumbnailGrid,
  fileToBase64,
  runPdfParsing,
  requestStopPdfParse,
  runWebUrlImport,
  handleEpubFileSelected,
  runEpubSelectedImport,
  runRawTextImport,
  openBackupModal,
  exportLibraryBackupZip,
  importLibraryBackupZip,
} from "./modules/importer-backup.js";

export function syncSettingsModalVisibility() {
  const isAg = !el.selectAiProvider || el.selectAiProvider.value === "antigravity";
  if (el.agSettingsBox) el.agSettingsBox.classList.toggle("hidden", !isAg);
  if (el.geminiApiDetails) el.geminiApiDetails.open = !isAg;
}

// Settings Modal Population
export function populateSettingsForm() {
  const s = window.GeminiService.getSettings();
  if (el.selectAiProvider) el.selectAiProvider.value = s.aiProvider || "antigravity";
  if (el.selectAgModel) el.selectAgModel.value = s.antigravityModel || "gemini-helium-medium";
  el.inputApiKey.value = s.apiKey || "";
  el.inputBaseUrl.value = s.baseUrl || "https://generativelanguage.googleapis.com";
  el.selectParseModel.value = s.parseModel || "gemini-2.5-flash";
  el.selectQaModel.value = s.qaModel || "gemini-2.5-flash";
  el.inputTtsModel.value = s.ttsModel || "gemini-3.8-flash-lite-tts";
  el.selectTtsVoice.value = s.ttsVoice || "Kore";
  el.selectAccentMode.value = s.ttsAccentMode || "verbatim";
  el.chkAutoSpeakReply.checked = s.autoSpeakReply !== false;
  if (el.chkVoiceOralCoach) el.chkVoiceOralCoach.checked = s.voiceOralCoach !== false;
  el.settingsTestResult.textContent = "";
  syncSettingsModalVisibility();
}

export function readSettingsFormAndSave() {
  window.GeminiService.saveSettings({
    aiProvider: el.selectAiProvider ? el.selectAiProvider.value : "antigravity",
    antigravityModel: el.selectAgModel ? el.selectAgModel.value : "gemini-helium-medium",
    apiKey: el.inputApiKey.value,
    baseUrl: el.inputBaseUrl.value,
    parseModel: el.selectParseModel.value,
    qaModel: el.selectQaModel.value,
    ttsModel: el.inputTtsModel.value,
    ttsVoice: el.selectTtsVoice.value,
    ttsAccentMode: el.selectAccentMode.value,
    autoSpeakReply: el.chkAutoSpeakReply.checked,
    voiceOralCoach: el.chkVoiceOralCoach ? el.chkVoiceOralCoach.checked : true,
  });
  updateApiStatusIndicator();
  if (state.activeView === "reader") {
    window.GeminiService.warmAntigravityWorkers({ taskType: "ask", count: 1, fastParse: false });
  }
}

// Event Bindings
function bindEvents() {
  // Top View Navigation & Dedicated Shelf Events
  if (el.btnNavShelf) {
    el.btnNavShelf.addEventListener("click", () => switchMainView("shelf"));
  }
  if (el.btnNavReader) {
    el.btnNavReader.addEventListener("click", async () => {
      if (state.currentArticle && state.currentArticle._isSummary) {
        await selectArticle(state.currentArticle.id, true);
      } else {
        switchMainView("reader");
      }
    });
  }
  if (el.btnBackToShelf) {
    el.btnBackToShelf.addEventListener("click", () => switchMainView("shelf"));
  }
  if (el.btnRefreshShelf) {
    el.btnRefreshShelf.addEventListener("click", async () => {
      await reloadArticlesFromServer();
      showToast(`已刷新文章书架（当前共 ${state.articles.length} 篇）`);
    });
  }
  if (el.shelfSearchInput) {
    
    el.shelfSearchInput.addEventListener("input", () => {
      state.shelfSearchQuery = el.shelfSearchInput.value;
      triggerServerFullTextSearch(state.shelfSearchQuery); renderArticleShelf();
    });
  }
  if (el.btnClearSearch) {
    el.btnClearSearch.addEventListener("click", () => {
      state.shelfSearchQuery = "";
      if (el.shelfSearchInput) el.shelfSearchInput.value = ""; clearServerSearchState(); renderArticleShelf();
    });
  }
  if (el.shelfLangSelect) {
    el.shelfLangSelect.addEventListener("change", () => {
      state.shelfLangFilter = el.shelfLangSelect.value;
      renderArticleShelf();
    });
  }
  if (el.shelfDifficultySelect) {
    el.shelfDifficultySelect.addEventListener("change", () => {
      state.shelfDifficultyFilter = el.shelfDifficultySelect.value;
      renderArticleShelf();
    });
  }
  if (el.btnDimCategory) {
    el.btnDimCategory.addEventListener("click", () => {
      state.shelfSidebarDim = "category";
      state.isInlineRenamingIssue = false;
      renderArticleShelf();
    });
  }
  if (el.btnDimIssue) {
    el.btnDimIssue.addEventListener("click", () => {
      state.shelfSidebarDim = "issue";
      state.shelfCategoryFilter = "ALL";
      state.isInlineRenamingIssue = false;
      renderArticleShelf();
    });
  }
  bindIssueQuickActionButtons();

  if (el.shelfIssueSelect) {
    el.shelfIssueSelect.addEventListener("change", () => {
      state.isInlineRenamingIssue = false;
      state.shelfIssueFilter = el.shelfIssueSelect.value;
      renderArticleShelf();
    });
  }
  if (el.shelfStatusSelect) {
    el.shelfStatusSelect.addEventListener("change", () => {
      state.shelfStatusFilter = el.shelfStatusSelect.value;
      if (state.shelfStatusFilter === "starred") state.shelfSpecialBucket = "STARRED";
      else if (state.shelfStatusFilter === "archived") state.shelfSpecialBucket = "ARCHIVED";
      else if (state.shelfSpecialBucket === "STARRED" || state.shelfSpecialBucket === "ARCHIVED") {
        if (state.shelfStatusFilter === "ALL") state.shelfSpecialBucket = "MAIN";
      }
      renderArticleShelf();
    });
  }
  if (el.shelfSortSelect) {
    el.shelfSortSelect.addEventListener("change", () => {
      state.shelfSortOrder = el.shelfSortSelect.value;
      renderArticleShelf();
    });
  }
  if (el.btnLayoutGrouped) {
    el.btnLayoutGrouped.addEventListener("click", () => {
      state.shelfLayoutMode = "grouped";
      renderArticleShelf();
    });
  }
  if (el.btnLayoutGrid) {
    el.btnLayoutGrid.addEventListener("click", () => {
      state.shelfLayoutMode = "grid";
      renderArticleShelf();
    });
  }
  if (el.btnLayoutList) {
    el.btnLayoutList.addEventListener("click", () => {
      state.shelfLayoutMode = "list";
      renderArticleShelf();
    });
  }
  if (el.btnResetFilters) {
    el.btnResetFilters.addEventListener("click", () => {
      state.shelfSpecialBucket = "MAIN";
      state.shelfCategoryFilter = "ALL";
      state.shelfLangFilter = "ALL";
      state.shelfDifficultyFilter = "ALL";
      state.shelfIssueFilter = "ALL";
      state.shelfStatusFilter = "ALL";
      state.shelfSearchQuery = ""; clearServerSearchState(); state.isInlineRenamingIssue = false;
      if (el.shelfSearchInput) el.shelfSearchInput.value = "";
      if (el.shelfLangSelect) el.shelfLangSelect.value = "ALL";
      if (el.shelfDifficultySelect) el.shelfDifficultySelect.value = "ALL";
      if (el.shelfIssueSelect) el.shelfIssueSelect.value = "ALL";
      if (el.shelfStatusSelect) el.shelfStatusSelect.value = "ALL";
      renderArticleShelf();
    });
  }
  if (el.btnToggleBatchMode) {
    el.btnToggleBatchMode.addEventListener("click", () => {
      if (state.isBatchMode || state.selectedShelfIds.size > 0) {
        state.isBatchMode = false;
        state.selectedShelfIds.clear();
      } else {
        state.isBatchMode = true;
      }
      renderArticleShelf();
    });
  }
  el.btnBatchSelectAll?.addEventListener("click", () => {
    const allSelected =
      state.lastFilteredArticleIds.length > 0 && state.lastFilteredArticleIds.every((id) => state.selectedShelfIds.has(id));
    if (allSelected) {
      state.lastFilteredArticleIds.forEach((id) => state.selectedShelfIds.delete(id));
    } else {
      state.lastFilteredArticleIds.forEach((id) => state.selectedShelfIds.add(id));
      state.isBatchMode = true;
    }
    renderArticleShelf();
  });
  el.btnBatchClear?.addEventListener("click", () => {
    state.selectedShelfIds.clear();
    renderArticleShelf();
  });
  el.btnExitBatchMode?.addEventListener("click", () => {
    state.isBatchMode = false;
    state.selectedShelfIds.clear();
    renderArticleShelf();
  });
  el.btnBatchStar?.addEventListener("click", async () => {
    const ids = Array.from(state.selectedShelfIds);
    if (!ids.length) return;
    const allStarred = state.articles.filter((a) => state.selectedShelfIds.has(a.id)).every((a) => a.starred);
    const nextStar = !allStarred;
    await batchPatchArticles(ids, { starred: nextStar });
    showToast(nextStar ? `⭐ 已将 ${ids.length} 篇文章加入重点精读` : `已取消 ${ids.length} 篇文章的重点标记`);
  });
  el.btnBatchDone?.addEventListener("click", async () => {
    const ids = Array.from(state.selectedShelfIds);
    if (!ids.length) return;
    const allDone = state.articles.filter((a) => state.selectedShelfIds.has(a.id)).every((a) => a.studyStatus === "done");
    const nextStatus = allDone ? "unread" : "done";
    await batchPatchArticles(ids, { studyStatus: nextStatus });
    showToast(nextStatus === "done" ? `✓ 已批量标记 ${ids.length} 篇为已精读` : `已将 ${ids.length} 篇恢复为未读`);
  });
  el.btnBatchArchive?.addEventListener("click", async () => {
    const ids = Array.from(state.selectedShelfIds);
    if (!ids.length) return;
    const allArch = state.articles.filter((a) => state.selectedShelfIds.has(a.id)).every((a) => a.archived);
    const nextArch = !allArch;
    state.selectedShelfIds.clear();
    await batchPatchArticles(ids, { archived: nextArch });
    showToast(
      nextArch ? `📥 已批量归档 ${ids.length} 篇文章` : `↺ 已将 ${ids.length} 篇文章移回主书架`,
      4800,
      {
        label: "↩ 撤销",
        onAction: () => batchPatchArticles(ids, { archived: allArch }),
      }
    );
  });
  el.btnBatchEditMeta?.addEventListener("click", openBatchEditModal);
  el.btnApplyBatchEdit?.addEventListener("click", async () => {
    const ids = Array.from(state.selectedShelfIds);
    if (!ids.length) return;
    const patch = {};
    const customCat = String(el.inputBatchCustomCategory?.value || "").trim();
    const pickedCat = String(el.selectBatchCategory?.value || "").trim();
    if (customCat || pickedCat) {
      patch.category = customCat || pickedCat;
    }
    const nextIssue = String(el.inputBatchIssueTitle?.value || "").trim();
    if (nextIssue) {
      patch.issueTitle = nextIssue;
    }
    const splitTagInput = (raw) =>
      String(raw || "")
        .replace(/，/g, ",")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
    const addTags = splitTagInput(el.inputBatchAddTags?.value);
    const removeTags = splitTagInput(el.inputBatchRemoveTags?.value);
    if (addTags.length > 0) patch.addTags = addTags;
    if (removeTags.length > 0) patch.removeTags = removeTags;

    if (Object.keys(patch).length === 0) {
      showToast("请至少填写一项要批量修改的分类、刊期或标签");
      return;
    }
    closeModal("batchEditModal");
    await batchPatchArticles(ids, patch);
    showToast(`✅ 已批量更新 ${ids.length} 篇文章的分类/刊期/标签`);
  });
  el.btnBatchMerge?.addEventListener("click", mergeSelectedArticles);
  el.btnBatchQueue?.addEventListener("click", () => {
    const ordered = state.lastFilteredArticleIds.filter((id) => state.selectedShelfIds.has(id));
    const ids = ordered.length ? ordered : Array.from(state.selectedShelfIds);
    if (!ids.length) return;
    const seen = new Set(state.playlistQueue);
    let added = 0;
    for (const id of ids) {
      if (!seen.has(id)) {
        seen.add(id);
        state.playlistQueue.push(id);
        added++;
      }
    }
    updatePlaylistQueueUI();
    renderArticleShelf();
    showToast(`📻 已将 ${ids.length} 篇文章加入连播队列（当前共 ${state.playlistQueue.length} 篇）`, 4200, {
      label: "▶ 立即开播",
      onAction: startPlaylistPlayback,
    });
  });
  el.btnBatchAiRate?.addEventListener("click", batchAiRateSelected);
  el.btnBatchExportMd?.addEventListener("click", batchExportMarkdown);
  el.btnBatchDelete?.addEventListener("click", () => {
    batchDeleteArticlesWithUndo(Array.from(state.selectedShelfIds));
  });

  // Quick Peek Modal Actions
  el.btnQpStar?.addEventListener("click", () => {
    if (state.quickPeekArticleId) toggleShelfArticleStar(state.quickPeekArticleId);
  });
  el.btnQpArchive?.addEventListener("click", () => {
    if (state.quickPeekArticleId) archiveShelfArticleAndAdvance(state.quickPeekArticleId, true);
  });
  el.btnQpPrev?.addEventListener("click", () => stepShelfFocus(-1, true));
  el.btnQpNext?.addEventListener("click", () => stepShelfFocus(1, true));
  el.btnQpOpenReader?.addEventListener("click", () => {
    const targetId = state.quickPeekArticleId;
    closeModal("quickPeekModal");
    if (targetId) selectArticle(targetId, true);
  });
  if (el.btnStartFilteredRadio) {
    el.btnStartFilteredRadio.addEventListener("click", () => {
      if (!state.lastFilteredArticleIds.length) return showToast("当前列表没有可连播的文章");
      state.playlistQueue = state.lastFilteredArticleIds.slice(0, 25);
      updatePlaylistQueueUI();
      showToast(`📻 已将当前列表 ${state.playlistQueue.length} 篇文章载入连续听读队列！`);
      startPlaylistPlayback();
    });
  }
  if (el.btnPlayQueueNow) {
    el.btnPlayQueueNow.addEventListener("click", startPlaylistPlayback);
  }
  if (el.btnClearQueue) {
    el.btnClearQueue.addEventListener("click", () => {
      state.playlistQueue = [];
      updatePlaylistQueueUI();
      renderArticleShelf();
      showToast("已清空连播队列");
    });
  }
  if (el.btnAiRateInModal) {
    el.btnAiRateInModal.addEventListener("click", async () => {
      if (!state.editingCategoryArticleId) return;
      const rated = await aiRateSingleArticle(state.editingCategoryArticleId, el.btnAiRateInModal);
      if (rated) {
        if (el.selectEditDifficulty) el.selectEditDifficulty.value = String(rated.difficulty);
        if (el.inputEditDifficultyReason) el.inputEditDifficultyReason.value = rated.difficulty_reason || "";
      }
    });
  }
  if (el.btnSaveCategory) {
    el.btnSaveCategory.addEventListener("click", async () => {
      const art = state.articles.find((a) => a.id === state.editingCategoryArticleId);
      if (!art) return;
      const customCat = el.inputCustomCategory.value.trim();
      const nextTitle = String(el.inputEditTitle?.value || "").trim() || art.title;
      const nextSubtitle = el.inputEditSubtitle ? el.inputEditSubtitle.value.trim() : art.subtitle || "";
      const nextIssueTitle =
        String(el.inputEditIssueTitle?.value || "").trim() || art.issueTitle || "未命名来源";
      const patch = {
        title: nextTitle,
        subtitle: nextSubtitle,
        issueTitle: nextIssueTitle,
        category: customCat || el.selectEditCategory.value || "Demo / Custom",
        lang: el.selectEditLang && el.selectEditLang.value ? el.selectEditLang.value : art.lang,
        difficulty: el.selectEditDifficulty ? normalizeDifficulty(el.selectEditDifficulty.value) : art.difficulty,
        difficulty_reason: el.inputEditDifficultyReason ? el.inputEditDifficultyReason.value.trim() : art.difficulty_reason,
        tags: el.inputEditTags.value
          .replace(/，/g, ",")
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      };
      closeModal("categoryModal");
      await batchPatchArticles([art.id], patch);
      showToast(`✅ 已保存《${nextTitle}》的标题、刊期、分类与标签`);
    });
  }
  if (el.btnToggleCurrentStar) {
    el.btnToggleCurrentStar.addEventListener("click", async () => {
      closeAllStudioPopovers();
      if (!state.currentArticle) return;
      await toggleShelfArticleStar(state.currentArticle.id);
      updateReaderMorePopoverActions();
    });
  }
  if (el.btnToggleCurrentArchive) {
    el.btnToggleCurrentArchive.addEventListener("click", async () => {
      closeAllStudioPopovers();
      if (!state.currentArticle) return;
      const nextArch = !state.currentArticle.archived;
      await batchPatchArticles([state.currentArticle.id], { archived: nextArch });
      updateReaderMorePopoverActions();
      showToast(nextArch ? "📥 已移入归档箱" : "↺ 已移回主书架");
    });
  }
  if (el.btnToggleArticleDone) {
    el.btnToggleArticleDone.addEventListener("click", async () => {
      if (!state.currentArticle) return;
      state.currentArticle.studyStatus = state.currentArticle.studyStatus === "done" ? "unread" : "done";
      if (state.currentArticle.studyStatus === "done") {
        state.currentArticle.progressPct = 100;
      }
      await saveArticleToDisk(state.currentArticle);
      updateReaderDoneButton();
      showToast(
        state.currentArticle.studyStatus === "done"
          ? "✓ 已标记为已精读！可点击上方「🎯 读后巩固」自测理解与造句"
          : "已恢复为未读状态",
        4200
      );
    });
  }
  if (el.btnPrevArticle) {
    el.btnPrevArticle.addEventListener("click", () => {
      closeAllStudioPopovers();
      if (!state.currentArticle || !state.lastFilteredArticleIds.length) return;
      const pos = state.lastFilteredArticleIds.indexOf(state.currentArticle.id);
      const prevId = pos > 0 ? state.lastFilteredArticleIds[pos - 1] : state.lastFilteredArticleIds[state.lastFilteredArticleIds.length - 1];
      selectArticle(prevId, true);
    });
  }
  if (el.btnNextArticle) {
    el.btnNextArticle.addEventListener("click", () => {
      closeAllStudioPopovers();
      if (!state.currentArticle || !state.lastFilteredArticleIds.length) return;
      const pos = state.lastFilteredArticleIds.indexOf(state.currentArticle.id);
      const nextId = pos >= 0 && pos + 1 < state.lastFilteredArticleIds.length ? state.lastFilteredArticleIds[pos + 1] : state.lastFilteredArticleIds[0];
      selectArticle(nextId, true);
    });
  }
  if (el.btnEditCurrentArticleMeta) {
    el.btnEditCurrentArticleMeta.addEventListener("click", () => {
      closeAllStudioPopovers();
      if (state.currentArticle) openCategoryEditorModal(state.currentArticle.id);
    });
  }

  // Player Controls
  el.btnPlayPause.addEventListener("click", () => {
    if (state.isPlayingArticle) {
      stopAllPlayback();
      el.ttsStatusText.textContent = "已暂停";
    } else {
      playSentenceAt(state.currentSentenceIdx, true);
    }
  });

  el.btnPrevSent.addEventListener("click", () => {
    const prev = Math.max(0, state.currentSentenceIdx - 1);
    if (state.isPlayingArticle) playSentenceAt(prev, true);
    else updateAnchorSentenceUI(prev, true);
  });

  el.btnNextSent.addEventListener("click", () => {
    const next = Math.min(state.flatSentences.length - 1, state.currentSentenceIdx + 1);
    if (state.isPlayingArticle) playSentenceAt(next, true);
    else updateAnchorSentenceUI(next, true);
  });

  el.btnLoopSent.addEventListener("click", () => {
    state.isLoopingSentence = !state.isLoopingSentence;
    el.btnLoopSent.classList.toggle("active", state.isLoopingSentence);
    showToast(state.isLoopingSentence ? "已开启单句循环跟读 (Shadowing)" : "已切换为连续朗读");
  });

  el.selectSpeed.addEventListener("change", () => {
    state.articleAudio.playbackRate = parseFloat(el.selectSpeed.value) || 1.0;
    syncAudioSpeedBadge();
  });

  if (el.selectBrowserVoice) {
    el.selectBrowserVoice.addEventListener("change", () => {
      const lang = state.currentArticle?.lang || "en-GB";
      saveVoicePrefForLang(lang, el.selectBrowserVoice.value);
      showToast(
        el.selectBrowserVoice.value
          ? `🔊 已将 ${getLanguageMeta(lang).shortLabel} 声线设为：${el.selectBrowserVoice.value}`
          : `🔊 已恢复 ${getLanguageMeta(lang).shortLabel} 自动优选声线`
      );
    });
  }
  if (window.speechSynthesis && typeof window.speechSynthesis.addEventListener === "function") {
    window.speechSynthesis.addEventListener("voiceschanged", populateBrowserVoicePicker);
  }

  el.btnToggleZh.addEventListener("click", () => {
    const active = document.body.classList.toggle("show-bilingual");
    el.btnToggleZh.classList.toggle("active", active);
  });

  if (el.btnBlurZh) {
    el.btnBlurZh.addEventListener("click", () => {
      const cur = getTypographySettings();
      const nextBlur = !cur.blurZh;
      if (nextBlur && !document.body.classList.contains("show-bilingual")) {
        document.body.classList.add("show-bilingual");
        el.btnToggleZh.classList.add("active");
      }
      applyTypographySettings({ blurZh: nextBlur });
      showToast(
        nextBlur
          ? "👁️ 已开启译文防依赖遮罩（鼠标悬停或按住 Alt 键显影）"
          : "已关闭译文毛玻璃遮罩"
      );
    });
  }

  if (el.btnToggleDictation) {
    el.btnToggleDictation.addEventListener("click", () => toggleDictationTrainer());
  }
  document.querySelectorAll("[data-dict-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.dictationMode = btn.getAttribute("data-dict-mode") === "cloze" ? "cloze" : "full";
      document.querySelectorAll("[data-dict-mode]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-dict-mode") === state.dictationMode);
      });
      syncDictationPanelToSentence();
    });
  });
  el.btnDictPlay?.addEventListener("click", () => playSentenceAt(state.currentSentenceIdx, false));
  el.btnDictSlow?.addEventListener("click", () => playSentenceAt(state.currentSentenceIdx, false, 0.8));
  el.btnDictPeek?.addEventListener("click", () => {
    const activeBody = el.articleContainer?.querySelector(
      `.ed-sentence[data-sent-idx="${state.currentSentenceIdx}"] .ed-sent-body`
    );
    activeBody?.classList.toggle("dict-unmasked");
  });
  el.btnDictNext?.addEventListener("click", () => {
    const next = Math.min(state.flatSentences.length - 1, state.currentSentenceIdx + 1);
    updateAnchorSentenceUI(next, true);
    playSentenceAt(next, false);
  });
  el.btnDictClose?.addEventListener("click", () => toggleDictationTrainer(false));
  el.btnDictCheck?.addEventListener("click", checkCurrentDictation);
  el.dictationInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      checkCurrentDictation();
    }
  });

  if (el.btnAudioPopover) {
    el.btnAudioPopover.addEventListener("click", () => {
      toggleStudioPopover(el.audioSettingsPopover, el.btnAudioPopover);
    });
  }
  if (el.btnArticleMorePopover) {
    el.btnArticleMorePopover.addEventListener("click", () => {
      toggleStudioPopover(el.articleMorePopover, el.btnArticleMorePopover);
    });
  }
  if (el.btnTypographyPopover) {
    el.btnTypographyPopover.addEventListener("click", () => {
      toggleStudioPopover(el.typographyPopover, el.btnTypographyPopover);
    });
  }
  document.querySelectorAll("[data-theme-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyTypographySettings({ theme: btn.getAttribute("data-theme-pick") });
    });
  });
  el.btnFontSmaller?.addEventListener("click", () => {
    const cur = getTypographySettings();
    applyTypographySettings({ fontSize: cur.fontSize - 1 });
  });
  el.btnFontLarger?.addEventListener("click", () => {
    const cur = getTypographySettings();
    applyTypographySettings({ fontSize: cur.fontSize + 1 });
  });
  document.querySelectorAll("[data-lh-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyTypographySettings({ lineHeight: btn.getAttribute("data-lh-pick") });
    });
  });
  document.querySelectorAll("[data-font-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyTypographySettings({ fontStyle: btn.getAttribute("data-font-pick") });
    });
  });
  document.querySelectorAll("[data-width-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyTypographySettings({ maxWidth: btn.getAttribute("data-width-pick") });
    });
  });
  if (el.btnToggleTutorPane) {
    el.btnToggleTutorPane.addEventListener("click", () => {
      const cur = getTypographySettings();
      const nextCollapsed = !cur.tutorCollapsed;
      applyTypographySettings({ tutorCollapsed: nextCollapsed });
      showToast(nextCollapsed ? "🧘 已开启沉浸专注模式（折叠外教栏）" : "已展开右侧随身外教栏");
    });
  }

  if (el.btnTogglePdfOrigin) {
    el.btnTogglePdfOrigin.addEventListener("click", () => togglePdfSplitDrawer());
  }
  el.btnPdfSplitPrev?.addEventListener("click", () => {
    state.originPdfCurrentPage = Math.max(1, state.originPdfCurrentPage - 1);
    renderPdfSplitPage();
  });
  el.btnPdfSplitNext?.addEventListener("click", () => {
    if (!state.originPdfActiveDoc) return;
    state.originPdfCurrentPage = Math.min(state.originPdfActiveDoc.numPages, state.originPdfCurrentPage + 1);
    renderPdfSplitPage();
  });
  el.btnPdfSplitZoomOut?.addEventListener("click", () => {
    state.pdfSplitZoom = Math.max(0.65, Math.round((state.pdfSplitZoom - 0.15) * 100) / 100);
    renderPdfSplitPage();
  });
  el.btnPdfSplitZoomIn?.addEventListener("click", () => {
    state.pdfSplitZoom = Math.min(2.2, Math.round((state.pdfSplitZoom + 0.15) * 100) / 100);
    renderPdfSplitPage();
  });
  el.btnPdfSplitExpand?.addEventListener("click", () => openOriginalPdfViewer(true));
  el.btnPdfSplitClose?.addEventListener("click", () => togglePdfSplitDrawer(false));
  el.btnPdfModalToSplit?.addEventListener("click", async () => {
    closeModal("pdfOriginModal");
    state.isPdfSplitOpen = true;
    el.pdfSplitPane?.classList.remove("hidden");
    el.readerWorkspace?.classList.add("pdf-split-open");
    updatePdfOriginButtonVisibility();
    if (el.pdfSplitFileName && state.currentArticle) el.pdfSplitFileName.textContent = state.currentArticle.sourceFile;
    await renderPdfSplitPage();
  });
  if (el.btnPdfOriginPrev) {
    el.btnPdfOriginPrev.addEventListener("click", () => {
      state.originPdfCurrentPage = Math.max(1, state.originPdfCurrentPage - 1);
      renderOriginPdfPage();
    });
  }
  if (el.btnPdfOriginNext) {
    el.btnPdfOriginNext.addEventListener("click", () => {
      if (!state.originPdfActiveDoc) return;
      state.originPdfCurrentPage = Math.min(state.originPdfActiveDoc.numPages, state.originPdfCurrentPage + 1);
      renderOriginPdfPage();
    });
  }
  if (el.btnPdfOriginZoomOut) {
    el.btnPdfOriginZoomOut.addEventListener("click", () => {
      state.originPdfZoom = Math.max(0.7, Math.round((state.originPdfZoom - 0.2) * 10) / 10);
      renderOriginPdfPage();
    });
  }
  if (el.btnPdfOriginZoomIn) {
    el.btnPdfOriginZoomIn.addEventListener("click", () => {
      state.originPdfZoom = Math.min(2.5, Math.round((state.originPdfZoom + 0.2) * 10) / 10);
      renderOriginPdfPage();
    });
  }

  if (el.btnPracticeModal) {
    el.btnPracticeModal.addEventListener("click", () => openPracticeModal("quiz"));
  }
  document.querySelectorAll("[data-practice-tab]").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => switchPracticeTab(tabBtn.getAttribute("data-practice-tab")));
  });
  if (el.btnGenerateQuiz) {
    el.btnGenerateQuiz.addEventListener("click", generateAndRenderQuiz);
  }
  if (el.btnGradeWriting) {
    el.btnGradeWriting.addEventListener("click", runSentenceWritingGrade);
  }

  if (el.btnExportArticleGuide) {
    el.btnExportArticleGuide.addEventListener("click", () => {
      closeAllStudioPopovers();
      exportCurrentArticleStudyDigest();
    });
  }

  if (el.btnVocabPopSpeak) {
    el.btnVocabPopSpeak.addEventListener("click", () => {
      if (state.activePopoverVocabWord) speakSnippet(state.activePopoverVocabWord, false, el.btnVocabPopSpeak);
    });
  }
  if (el.btnVocabPopKnown) {
    el.btnVocabPopKnown.addEventListener("click", () => {
      const item = state.vocabList[state.activePopoverVocabIdx];
      if (!item) return;
      const currentlyKnown = Boolean(item.known || (item.srsLevel || 0) >= 5);
      item.known = !currentlyKnown;
      item.srsLevel = item.known ? 5 : 0;
      saveVocabToDisk();
      updateSrsDueBadge();
      refreshSentenceVocabHighlights();
      hideVocabHitPopover();
      showToast(
        item.known
          ? `✓ 已将「${item.word}」标为已熟知（正文中自动淡化底色）`
          : `↺ 已恢复「${item.word}」的重点生词高亮`
      );
    });
  }

  el.btnQwClose?.addEventListener("click", hideQuickWordPopover);
  el.btnQwSpeak?.addEventListener("click", () => {
    if (state.activeQuickWordData?.word) speakSnippet(state.activeQuickWordData.word, false, el.btnQwSpeak);
  });
  el.btnQwSave?.addEventListener("click", () => {
    if (!state.activeQuickWordData?.word) return;
    addVocabEntry({
      word: state.activeQuickWordData.word,
      lemma: state.activeQuickWordData.lemma || "",
      phonetic: state.activeQuickWordData.phonetic || "",
      meaning_zh: state.activeQuickWordData.meaning_zh || "",
      source_sentence: state.activeQuickWordData.sentence || state.flatSentences[state.currentSentenceIdx]?.en || "",
      article_title: state.currentArticle?.title || "",
    });
    hideQuickWordPopover();
  });
  el.btnQwAskTutor?.addEventListener("click", () => {
    if (!state.activeQuickWordData?.word) return;
    const w = state.activeQuickWordData.word;
    hideQuickWordPopover();
    if (getTypographySettings().tutorCollapsed) {
      applyTypographySettings({ tutorCollapsed: false });
    }
    submitTutorQuestion({
      questionText: `请结合当前句子深入讲解 "${w}" 的词源/本义与引申义、语法搭配以及 2 个地道外刊仿写例句。`,
      mode: "vocab",
      autoSpeak: false,
    });
  });

  el.btnPlayAnchor.addEventListener("click", () => {
    playSentenceAt(state.currentSentenceIdx, false);
  });

  // Shadowing & Pronunciation Evaluation Studio
  if (el.btnToggleShadowing) {
    el.btnToggleShadowing.addEventListener("click", () => {
      const hidden = el.shadowingPanel?.classList.toggle("hidden");
      el.btnToggleShadowing.classList.toggle("active", !hidden);
    });
  }
  if (el.btnShadowRecord) {
    el.btnShadowRecord.addEventListener("click", toggleShadowRecording);
  }
  if (el.btnShadowPlayOrig) {
    el.btnShadowPlayOrig.addEventListener("click", () => playSentenceAt(state.currentSentenceIdx, false));
  }
  if (el.btnShadowPlayMine) {
    el.btnShadowPlayMine.addEventListener("click", () => {
      if (!state.lastShadowBlobUrl) return;
      stopAllPlayback();
      state.tutorAudio.src = state.lastShadowBlobUrl;
      state.tutorAudio.playbackRate = 1.0;
      state.tutorAudio.play().catch((err) => showToast(err.message));
    });
  }
  if (el.btnShadowAiEval) {
    el.btnShadowAiEval.addEventListener("click", runShadowPronunciationEval);
  }

  // Quick Tutor Chips
  document.querySelectorAll(".quick-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const mode = chip.getAttribute("data-mode");
      const labels = {
        grammar: "请按当前文章语种拆解这句话的语法结构、核心成分与表达亮点。",
        meaning: "请结合全文背景解释这句话的深层含义与作者态度。",
        vocab: "请提炼这句话里的核心词汇/短语搭配与读音变化，并给仿写例句。",
      };
      submitTutorQuestion({ questionText: labels[mode], mode, autoSpeak: false });
    });
  });

  // Text Question Form & Stop Generation Trigger (P0-3)
  el.btnSendQuestion.addEventListener("click", (e) => {
    if (state.activeTutorAbortCtrl) {
      e.preventDefault();
      e.stopPropagation();
      state.activeTutorAbortCtrl.abort();
    }
  });

  el.questionForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (state.activeTutorAbortCtrl) {
      state.activeTutorAbortCtrl.abort();
      return;
    }
    const q = el.questionInput.value.trim();
    if (!q) return;
    el.questionInput.value = "";
    el.questionInput.style.height = "30px";
    submitTutorQuestion({ questionText: q });
  });

  el.chatMessages?.addEventListener(
    "scroll",
    () => {
      const dist = el.chatMessages.scrollHeight - el.chatMessages.scrollTop - el.chatMessages.clientHeight;
      state.tutorStreamAutoFollow = dist <= 56;
    },
    { passive: true }
  );

  el.readerPane?.addEventListener("scroll", updateReaderScrollProgress, { passive: true });
  el.btnFollowSpeaking?.addEventListener("click", () => {
    state.userDetachedScroll = false;
    el.btnFollowSpeaking.classList.add("hidden");
    const activeSpan = el.articleContainer?.querySelector(`.ed-sentence[data-sent-idx="${state.currentSentenceIdx}"]`);
    if (activeSpan) scrollSentenceComfortably(activeSpan, true);
  });

  el.questionInput.addEventListener("input", () => {
    el.questionInput.style.height = "30px";
    el.questionInput.style.height = `${Math.min(92, el.questionInput.scrollHeight)}px`;
  });

  el.questionInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      el.questionForm.requestSubmit();
    }
  });

  el.btnClearChat.addEventListener("click", async () => {
    if (!state.currentArticle) return;
    state.currentArticle.chatHistory = [];
    await saveArticleToDisk(state.currentArticle);
    renderChatHistory();
  });

  // Voice Interruption & Resume
  el.btnVoiceInterrupt.addEventListener("click", toggleVoiceInterruption);
  el.btnCancelRec.addEventListener("click", cancelVoiceRecording);
  el.btnResumeReading.addEventListener("click", () => {
    playSentenceAt(state.currentSentenceIdx, true);
  });

  // Global Keyboard Shortcuts, Layered Escape Dismissal & Hold-Alt Translation Peek
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const inlineEditor = el.articleContainer?.querySelector(".ed-inline-note-editor");
      if (inlineEditor) {
        e.preventDefault();
        inlineEditor.remove();
        return;
      }
      if (el.quickWordPopover && !el.quickWordPopover.classList.contains("hidden")) {
        e.preventDefault();
        hideQuickWordPopover();
        return;
      }
      if (el.vocabHitPopover && !el.vocabHitPopover.classList.contains("hidden")) {
        e.preventDefault();
        hideVocabHitPopover();
        return;
      }
      if (el.selectionToolbar && !el.selectionToolbar.classList.contains("hidden")) {
        e.preventDefault();
        clearSelectedPhrase();
        return;
      }
      if (document.querySelector(".studio-popover:not(.hidden)")) {
        e.preventDefault();
        closeAllStudioPopovers();
        return;
      }
      const openModals = Array.from(document.querySelectorAll(".modal-backdrop:not(.hidden)"));
      if (openModals.length > 0) {
        e.preventDefault();
        const topModal = openModals[openModals.length - 1];
        if (topModal.id) closeModal(topModal.id);
        return;
      }
    }

    if (e.key === "Alt") {
      document.body.classList.add("alt-peeking");
    }
    if (e.altKey && (e.key === "v" || e.key === "V")) {
      e.preventDefault();
      toggleVoiceInterruption();
      return;
    }
    const activeEl = document.activeElement;
    const tag = activeEl?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || activeEl?.isContentEditable) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const openModals = Array.from(document.querySelectorAll(".modal-backdrop:not(.hidden)"));
    const isQuickPeekOnlyOpen =
      openModals.length === 1 && openModals[0].id === "quickPeekModal";
    if (openModals.length > 0 && !isQuickPeekOnlyOpen) return;

    // Bookshelf & Quick-Peek Rapid Keyboard Triage
    if (isQuickPeekOnlyOpen || state.activeView === "shelf") {
      if (!isQuickPeekOnlyOpen && e.key === "/") {
        e.preventDefault();
        el.shelfSearchInput?.focus();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "j" || e.key === "J") {
        e.preventDefault();
        stepShelfFocus(1, isQuickPeekOnlyOpen);
        return;
      }
      if (e.key === "ArrowUp" || e.key === "k" || e.key === "K") {
        e.preventDefault();
        stepShelfFocus(-1, isQuickPeekOnlyOpen);
        return;
      }
      if (e.code === "Space" || e.key === " ") {
        if (!isQuickPeekOnlyOpen && (tag === "BUTTON" || tag === "A")) return;
        e.preventDefault();
        if (isQuickPeekOnlyOpen) {
          closeModal("quickPeekModal");
        } else {
          const targetId = getEffectiveShelfTargetId();
          if (targetId) openQuickPeekModal(targetId);
        }
        return;
      }
      if (e.key === "Enter") {
        if (!isQuickPeekOnlyOpen && (tag === "BUTTON" || tag === "A")) return;
        const targetId = isQuickPeekOnlyOpen ? state.quickPeekArticleId : state.shelfFocusedId;
        if (targetId) {
          e.preventDefault();
          closeModal("quickPeekModal");
          selectArticle(targetId, true);
        }
        return;
      }
      if (e.key === "s" || e.key === "S") {
        const targetId = isQuickPeekOnlyOpen ? state.quickPeekArticleId : getEffectiveShelfTargetId();
        if (targetId) {
          e.preventDefault();
          toggleShelfArticleStar(targetId);
        }
        return;
      }
      if (e.key === "e" || e.key === "E") {
        const targetId = isQuickPeekOnlyOpen ? state.quickPeekArticleId : getEffectiveShelfTargetId();
        if (targetId) {
          e.preventDefault();
          archiveShelfArticleAndAdvance(targetId, isQuickPeekOnlyOpen);
        }
        return;
      }
      if (!isQuickPeekOnlyOpen && (e.key === "x" || e.key === "X")) {
        const targetId = getEffectiveShelfTargetId();
        if (targetId) {
          e.preventDefault();
          toggleShelfSelection(targetId, false);
        }
        return;
      }
      return;
    }

    if (state.activeView !== "reader") return;

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      el.btnPrevSent.click();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      el.btnNextSent.click();
    } else if (e.code === "Space" || e.key === " ") {
      e.preventDefault();
      el.btnPlayPause.click();
    } else if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      playSentenceAt(state.currentSentenceIdx, false);
    } else if (e.key === "b" || e.key === "B") {
      e.preventDefault();
      el.btnToggleZh.click();
    } else if (e.key === "m" || e.key === "M") {
      e.preventDefault();
      el.btnBlurZh?.click();
    } else if (e.key === "d" || e.key === "D") {
      e.preventDefault();
      toggleDictationTrainer();
    } else if (e.key === "s" || e.key === "S") {
      e.preventDefault();
      el.btnToggleShadowing?.click();
    } else if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      el.btnToggleTutorPane?.click();
    } else if (e.key === "1") {
      e.preventDefault();
      toggleSentenceHighlightColor(state.currentSentenceIdx, "yellow");
    } else if (e.key === "2") {
      e.preventDefault();
      toggleSentenceHighlightColor(state.currentSentenceIdx, "green");
    } else if (e.key === "3") {
      e.preventDefault();
      toggleSentenceHighlightColor(state.currentSentenceIdx, "red");
    }
  });
  document.addEventListener("keyup", (e) => {
    if (e.key === "Alt") {
      document.body.classList.remove("alt-peeking");
    }
  });
  window.addEventListener("blur", () => {
    document.body.classList.remove("alt-peeking");
  });

  // Topbar 4-Way Eye-Care Theme Cycle (Soft Paper -> Warm Sepia -> Soft Sage -> Warm Dark -> Soft Paper)
  el.btnThemeToggle.addEventListener("click", () => {
    const cur = getTypographySettings().theme;
    const next =
      cur === "light" ? "sepia" : cur === "sepia" ? "sage" : cur === "sage" ? "dark" : "light";
    applyTypographySettings({ theme: next });
    const label =
      next === "sepia"
        ? "📜 暖羊皮纸护眼主题"
        : next === "sage"
        ? "🌿 柔豆沙绿护眼主题"
        : next === "dark"
        ? "🌙 柔和暗夜主题"
        : "☀️ 柔和米白纸质主题";
    showToast(`已切换至：${label}`);
  });

  // Modal Open / Close
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.getAttribute("data-close-modal")));
  });

  el.btnImportPdf.addEventListener("click", () => {
    openModal("importModal");
    refreshLocalPdfsList();
    // Pre-load PDF.js & warm an Antigravity worker while user chooses a document
    window.PdfHelper.ensurePdfJsLoaded().catch(() => {});
    window.GeminiService.warmAntigravityWorkers({ taskType: "parse_pdf_text", count: 2, fastParse: true });
  });
  if (el.btnOpenExternal) {
    el.btnOpenExternal.addEventListener("click", openInSystemBrowser);
  }
  if (el.btnOpenExternalBanner) {
    el.btnOpenExternalBanner.addEventListener("click", openInSystemBrowser);
  }
  document.getElementById("btnClosePreviewBanner")?.addEventListener("click", () => {
    el.idePreviewBanner?.classList.add("hidden");
  });
  el.btnSettings.addEventListener("click", () => {
    populateSettingsForm();
    openModal("settingsModal");
  });
  if (el.selectAiProvider) {
    el.selectAiProvider.addEventListener("change", syncSettingsModalVisibility);
  }
  el.btnVocabDrawer.addEventListener("click", () => {
    state.vocabViewMode = "list";
    renderVocabModal();
    openModal("vocabModal");
  });
  if (el.btnVocabModeList) {
    el.btnVocabModeList.addEventListener("click", () => switchVocabModalMode("list"));
  }
  if (el.btnVocabModeSrs) {
    el.btnVocabModeSrs.addEventListener("click", () => switchVocabModalMode("srs"));
  }
  if (el.btnSrsShowAnswer) {
    el.btnSrsShowAnswer.addEventListener("click", () => {
      el.srsAnswerReveal?.classList.remove("hidden");
      el.btnSrsShowAnswer.classList.add("hidden");
      el.srsGradeBtns?.classList.remove("hidden");
    });
  }
  if (el.btnSrsSpeak) {
    el.btnSrsSpeak.addEventListener("click", () => {
      if (!state.srsCurrentCard) return;
      speakSnippet(state.srsCurrentCard.source_sentence || state.srsCurrentCard.word, false);
    });
  }
  if (el.btnSrsPracticeAll) {
    el.btnSrsPracticeAll.addEventListener("click", () => startSrsReviewSession(true));
  }
  document.querySelectorAll("[data-srs-grade]").forEach((btn) => {
    btn.addEventListener("click", () => gradeCurrentSrsCard(btn.getAttribute("data-srs-grade")));
  });

  // Import Modal Tabs (PDF / Web URL / EPUB / Raw Text)
  const switchImportModalTab = (target) => {
    document.querySelectorAll("[data-import-tab]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-import-tab") === target);
    });
    document.getElementById("importTabPdf")?.classList.toggle("hidden", target !== "pdf");
    document.getElementById("importTabUrl")?.classList.toggle("hidden", target !== "url");
    document.getElementById("importTabEpub")?.classList.toggle("hidden", target !== "epub");
    document.getElementById("importTabText")?.classList.toggle("hidden", target !== "text");
  };
  document.querySelectorAll("[data-import-tab]").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      switchImportModalTab(tabBtn.getAttribute("data-import-tab"));
    });
  });

  // Web URL & EPUB Importer Events
  if (el.btnStartUrlImport) {
    el.btnStartUrlImport.addEventListener("click", runWebUrlImport);
  }
  if (el.urlImportInput) {
    el.urlImportInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runWebUrlImport();
      }
    });
  }
  if (el.epubDropZone && el.epubFileInput) {
    el.epubDropZone.addEventListener("click", () => el.epubFileInput.click());
    el.epubFileInput.addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (f) handleEpubFileSelected(f);
    });
    el.epubDropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      el.epubDropZone.classList.add("dragover");
    });
    el.epubDropZone.addEventListener("dragleave", () => el.epubDropZone.classList.remove("dragover"));
    el.epubDropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.epubDropZone.classList.remove("dragover");
      state.globalDragDepth = 0;
      el.globalPdfDropOverlay?.classList.add("hidden");
      const f = e.dataTransfer?.files?.[0];
      if (f) handleEpubFileSelected(f);
    });
  }
  if (el.btnEpubSelectAll) {
    el.btnEpubSelectAll.addEventListener("click", () => {
      el.epubChapterList?.querySelectorAll(".epub-ch-chk").forEach((c) => (c.checked = true));
    });
  }
  if (el.btnEpubSelectNone) {
    el.btnEpubSelectNone.addEventListener("click", () => {
      el.epubChapterList?.querySelectorAll(".epub-ch-chk").forEach((c) => (c.checked = false));
    });
  }
  if (el.btnStartEpubImport) {
    el.btnStartEpubImport.addEventListener("click", runEpubSelectedImport);
  }

  // PDF Drag & Drop + Input
  el.pdfDropZone.addEventListener("click", () => el.pdfFileInput.click());
  el.pdfFileInput.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) handlePdfFileSelected(f, "", { autoIfEnabled: true });
  });
  el.pdfDropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    el.pdfDropZone.classList.add("dragover");
  });
  el.pdfDropZone.addEventListener("dragleave", () => el.pdfDropZone.classList.remove("dragover"));
  el.pdfDropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.pdfDropZone.classList.remove("dragover");
    state.globalDragDepth = 0;
    if (el.globalPdfDropOverlay) el.globalPdfDropOverlay.classList.add("hidden");
    const file = e.dataTransfer?.files?.[0];
    if (file) handlePdfFileSelected(file, "", { autoIfEnabled: true });
  });

  // Global Window Drag & Drop so users can drop any PDF straight onto the Bookshelf
  const hasDraggedFiles = (ev) => Array.from(ev.dataTransfer?.types || []).includes("Files");
  window.addEventListener("dragenter", (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    state.globalDragDepth++;
    if (el.globalPdfDropOverlay) el.globalPdfDropOverlay.classList.remove("hidden");
  });
  window.addEventListener("dragover", (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
  });
  window.addEventListener("dragleave", (e) => {
    if (!hasDraggedFiles(e)) return;
    state.globalDragDepth = Math.max(0, state.globalDragDepth - 1);
    if (state.globalDragDepth === 0 && el.globalPdfDropOverlay) {
      el.globalPdfDropOverlay.classList.add("hidden");
    }
  });
  window.addEventListener("drop", (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    state.globalDragDepth = 0;
    if (el.globalPdfDropOverlay) el.globalPdfDropOverlay.classList.add("hidden");
    const files = Array.from(e.dataTransfer?.files || []);
    const epubFile = files.find((f) => /\.epub$/i.test(f.name || "") || f.type === "application/epub+zip");
    if (epubFile) {
      openModal("importModal");
      switchImportModalTab("epub");
      handleEpubFileSelected(epubFile);
      return;
    }
    const pdfFile = files.find((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name || ""));
    if (!pdfFile) {
      showToast("请拖入 .pdf 或 .epub 格式文档");
      return;
    }
    openModal("importModal");
    switchImportModalTab("pdf");
    handlePdfFileSelected(pdfFile, "", { autoIfEnabled: true });
  });

  if (el.btnSelectAllPages) {
    el.btnSelectAllPages.addEventListener("click", () => {
      if (!state.loadedPdfInfo) return;
      el.pageRangeInput.value = `1-${state.loadedPdfInfo.numPages}`;
      renderThumbnailGrid();
    });
  }
  if (el.btnParseFullPdf) {
    el.btnParseFullPdf.addEventListener("click", () => runPdfParsing({ fullBook: true }));
  }
  
  if (el.btnStopPdfParse) {
    el.btnStopPdfParse.addEventListener("click", requestStopPdfParse);
  }
  if (el.btnAutoImportStop) {
    el.btnAutoImportStop.addEventListener("click", requestStopPdfParse);
  }
  if (el.btnAutoImportDetail) {
    el.btnAutoImportDetail.addEventListener("click", () => openModal("importModal"));
  }

  el.btnThumbPrev.addEventListener("click", () => {
    state.thumbStartPage = Math.max(1, state.thumbStartPage - THUMBS_PER_PAGE);
    renderThumbnailGrid();
  });
  el.btnThumbNext.addEventListener("click", () => {
    if (!state.loadedPdfInfo) return;
    if (state.thumbStartPage + THUMBS_PER_PAGE <= state.loadedPdfInfo.numPages) {
      state.thumbStartPage += THUMBS_PER_PAGE;
      renderThumbnailGrid();
    }
  });
  el.pageRangeInput.addEventListener("change", () => renderThumbnailGrid());

  el.btnScanToc.addEventListener("click", async () => {
    if (!requireApiKeyOrOpenSettings() || !state.loadedPdfInfo) return;
    const usingAg = window.GeminiService.isUsingAntigravity();
    el.btnScanToc.disabled = true;
    el.tocResultBox.classList.remove("hidden");
    el.tocResultBox.textContent = usingAg
      ? "🔍 Antigravity Ultra 正在扫描前几页目录…"
      : "🔍 Gemini 正在扫描前几页目录…";
    try {
      let toc;
      if (usingAg) {
        let b64 = "";
        if (!state.loadedLocalPdfName && state.loadedPdfFileRef) {
          b64 = await fileToBase64(state.loadedPdfFileRef);
        }
        toc = await window.GeminiService.scanTocViaAntigravity({
          pdfName: state.loadedLocalPdfName,
          pdfBase64: b64,
        });
      } else {
        const tocPages = [];
        for (let p = 2; p <= Math.min(5, state.loadedPdfInfo.numPages); p++) tocPages.push(p);
        if (tocPages.length === 0) tocPages.push(1);
        const parts = await window.PdfHelper.extractPagesAsInlineParts(tocPages);
        toc = await window.GeminiService.scanTableOfContents(parts);
      }
      if (!toc.items || toc.items.length === 0) {
        el.tocResultBox.textContent = "未在第 2-5 页识别到目录条目，请直接在下方缩略图浏览选择页码。";
      } else {
        el.tocResultBox.innerHTML =
          `<strong>📑 识别到的目录（注意：印刷页码通常比 PDF 物理页码小 1~2 页）：</strong>` +
          toc.items
            .map(
              (it) =>
                `<div class="toc-row"><span><strong>[${escapeHtml(it.section)}]</strong> ${escapeHtml(
                  it.title
                )}</span><span>印刷页 p.${escapeHtml(it.printed_page)}</span></div>`
            )
            .join("");
      }
    } catch (err) {
      el.tocResultBox.textContent = "目录扫描失败: " + err.message;
    } finally {
      el.btnScanToc.disabled = false;
    }
  });

  el.btnStartPdfParse.addEventListener("click", () => runPdfParsing({ fullBook: false }));

  // Raw Text Parsing
  el.btnStartTextParse.addEventListener("click", runRawTextImport);

  // Settings Save & Test
  el.btnTestApi.addEventListener("click", async () => {
    readSettingsFormAndSave();
    el.settingsTestResult.style.color = "var(--text-secondary)";
    el.settingsTestResult.textContent = "正在连接 Gemini API 同时验证文本与语音模型…";
    try {
      const reply = await window.GeminiService.testConnection();
      populateSettingsForm();
      el.settingsTestResult.style.color = "#16a34a";
      el.settingsTestResult.textContent = `✅ ${reply}`;
    } catch (err) {
      el.settingsTestResult.style.color = "#dc2626";
      el.settingsTestResult.textContent = `❌ ${err.message}`;
    }
  });

  el.btnSaveSettings.addEventListener("click", () => {
    readSettingsFormAndSave();
    closeModal("settingsModal");
    showToast("✅ Gemini API 设置已保存");
  });

  // Vocab Export
  el.btnExportAnki.addEventListener("click", () => {
    if (!state.vocabList.length) return showToast("生词本为空");
    const tsv = state.vocabList
      .map((v) =>
        [v.word, v.meaning_zh, v.source_sentence, v.article_title]
          .map((col) => String(col || "").replace(/[\t\r\n]+/g, " "))
          .join("\t")
      )
      .join("\n");
    downloadBlobFile("reading_vocab_anki.tsv", tsv, "text/tab-separated-values;charset=utf-8");
  });

  el.btnExportMd.addEventListener("click", () => {
    if (!state.vocabList.length) return showToast("生词本为空");
    const md =
      "# 多语种精读生词与长难句笔记\n\n" +
      state.vocabList
        .map(
          (v, i) =>
            `### ${i + 1}. ${v.word}\n- **释义/用法**：${v.meaning_zh}\n- **原句**：*${v.source_sentence}*\n- **来源**：${v.article_title}\n`
        )
        .join("\n");
    downloadBlobFile("reading_vocab_notes.md", md, "text/markdown;charset=utf-8");
  });
    initSelectionAndPopoverDismissal();

    // Full Library .zip Backup & Cross-Device Seamless Migration Events
    el.btnOpenBackupSidebar?.addEventListener("click", openBackupModal);
    el.btnOpenBackupModal?.addEventListener("click", () => {
      closeModal("settingsModal");
      openBackupModal();
    });
    el.btnExportBackupZip?.addEventListener("click", exportLibraryBackupZip);
    if (el.backupDropZone && el.backupFileInput) {
      el.backupDropZone.addEventListener("click", () => el.backupFileInput.click());
      el.backupFileInput.addEventListener("change", (e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (f) importLibraryBackupZip(f);
      });
      el.backupDropZone.addEventListener("dragover", (e) => {
        e.preventDefault();
        el.backupDropZone.classList.add("dragover");
      });
      el.backupDropZone.addEventListener("dragleave", () => el.backupDropZone.classList.remove("dragover"));
      el.backupDropZone.addEventListener("drop", (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.backupDropZone.classList.remove("dragover");
        state.globalDragDepth = 0;
        el.globalPdfDropOverlay?.classList.add("hidden");
        const f = e.dataTransfer?.files?.[0];
        if (f) importLibraryBackupZip(f);
      });
    }
}

// Client Presence Heartbeat for Automatic Background Server Shutdown
function initClientPresenceHeartbeat() {
  const clientId =
    window.crypto && typeof window.crypto.randomUUID === "function"
      ? window.crypto.randomUUID()
      : "c_" + Date.now() + "_" + Math.random().toString(36).slice(2, 10);
  let hasSentLeave = false;

  const sendPing = () => {
    hasSentLeave = false;
    fetch(`/api/client/ping?clientId=${encodeURIComponent(clientId)}`, {
      method: "POST",
      keepalive: true,
    }).catch(() => {});
  };

  const sendLeave = () => {
    if (hasSentLeave) return;
    hasSentLeave = true;
    const leaveUrl = `/api/client/leave?clientId=${encodeURIComponent(clientId)}`;
    if (navigator.sendBeacon) {
      navigator.sendBeacon(leaveUrl);
    } else {
      fetch(leaveUrl, { method: "POST", keepalive: true }).catch(() => {});
    }
  };

  sendPing();
  setInterval(sendPing, 15000);
  window.addEventListener("pageshow", sendPing);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      sendPing();
    }
  });
  window.addEventListener("pagehide", sendLeave);
  window.addEventListener("beforeunload", sendLeave);
}

// Bootstrap Application
async function init() {
  initClientPresenceHeartbeat();
  initPaneResizers();
  applyTypographySettings();
  syncAudioSpeedBadge();

  const isDesktopApp =
    Boolean(window.__TAURI_INTERNALS__) || new URLSearchParams(window.location.search).get("desktop") === "1";
  document.body.classList.toggle("desktop-app-mode", isDesktopApp);

  if (navigator.webdriver === true) {
    el.idePreviewBanner?.classList.remove("hidden");
    el.btnOpenExternal?.classList.remove("hidden");
  }

  ensureEdgeVoicesLoaded();

  // Fire Antigravity status check in parallel so first-paint Bookshelf never blocks on backend auth checks
  updateApiStatusIndicator();
  window.GeminiService.checkAntigravityStatus()
    .then(() => updateApiStatusIndicator())
    .catch(() => {});
  bindEvents();

  try {
    const [artRes, vocRes] = await Promise.all([fetch("/api/articles?summary=1"), fetch("/api/vocab")]);
    if (artRes.ok) state.articles = await artRes.json();
    if (vocRes.ok) state.vocabList = await vocRes.json();
  } catch {
    state.articles = [];
    state.vocabList = [];
  }

  if (!Array.isArray(state.articles) || state.articles.length === 0) {
    const demo = structuredClone(window.SAMPLE_ECONOMIST_ARTICLE);
    state.articles = [demo];
    await saveArticleToDisk(demo);
  }

  state.articles.forEach(normalizeArticleRecord);
  el.vocabCountBadge.textContent = String(state.vocabList.length || 0);
  updateSrsDueBadge();
  populateBrowserVoicePicker();
  // Pre-select the first magazine article in cover-to-cover page order without blocking first paint
  const sortedByPage = state.articles.slice().sort((a, b) => a.pageNumber - b.pageNumber);
  selectArticle(sortedByPage[0].id, false);
  switchMainView("shelf");
}

init();
