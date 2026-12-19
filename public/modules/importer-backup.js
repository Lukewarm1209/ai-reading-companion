// 4-Channel Document Importer (PDF, Web URL, EPUB, Text), Cancellation & Full Library .zip Backup/Restore

import {
  state,
  el,
  THUMBS_PER_PAGE,
  PANE_WIDTHS_KEY,
  VOICE_PREF_STORAGE_KEY,
} from "./state.js";
import {
  showToast,
  escapeHtml,
  openModal,
  closeModal,
  requireApiKeyOrOpenSettings,
  updateApiStatusIndicator,
  saveArticleToDisk,
  getLanguageMeta,
  normalizeDifficulty,
  getDifficultyMeta,
  normalizeArticleRecord,
  batchPatchArticles,
} from "./utils.js";
import { renderArticleShelf } from "./bookshelf.js";
import { updateSrsDueBadge } from "./vocab-srs.js";
import {
  switchMainView,
  selectArticle,
  getTypographySettings,
  applyTypographySettings,
  populateBrowserVoicePicker,
} from "./reader-audio.js";
// PDF Importer & Auto-Parse Logic
export function setAutoImportProgress({ active, text = "", pct = 0 }) {
  const safePct = Math.max(0, Math.min(100, Math.round(pct)));
  if (el.parseProgressBox && active) {
    el.parseProgressBox.classList.remove("hidden");
  }
  if (el.parseProgressText && text) {
    el.parseProgressText.textContent = text;
  }
  if (el.parseProgressFill) {
    el.parseProgressFill.style.width = `${safePct}%`;
  }
  if (el.autoImportBanner) {
    el.autoImportBanner.classList.toggle("hidden", !active);
  }
  if (el.autoImportText && text) {
    el.autoImportText.textContent = text;
  }
  if (el.autoImportBarFill) {
    el.autoImportBarFill.style.width = `${safePct}%`;
  }
}

export function appendParseLog(line) {
  if (!el.parseBatchLog) return;
  el.parseBatchLog.classList.remove("hidden");
  const row = document.createElement("div");
  row.textContent = line;
  el.parseBatchLog.appendChild(row);
  el.parseBatchLog.scrollTop = el.parseBatchLog.scrollHeight;
}

export async function uploadPdfToLocalLibrary(file) {
  const res = await fetch(`/api/pdfs/${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/pdf" },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok || !data.name) {
    throw new Error(data.error || `上传 PDF 到本地失败 (HTTP ${res.status})`);
  }
  return data.name;
}

export function normalizeTitleKey(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

export function normalizeUrlKey(rawUrl) {
  const raw = String(rawUrl || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    for (const k of Array.from(u.searchParams.keys())) {
      if (/^(utm_|fbclid$|gclid$|ref$)/i.test(k)) {
        u.searchParams.delete(k);
      }
    }
    u.hash = "";
    return `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return raw.toLowerCase().replace(/#.*$/, "").replace(/\/+$/, "");
  }
}

export function findExistingDuplicateArticle({ sourceUrl = "", sourceFile = "", title = "" } = {}) {
  const uKey = normalizeUrlKey(sourceUrl);
  if (uKey) {
    const byUrl = state.articles.find((a) => a.sourceUrl && normalizeUrlKey(a.sourceUrl) === uKey);
    if (byUrl) return byUrl;
  }
  const tKey = normalizeTitleKey(title);
  if (tKey && sourceFile) {
    const bySrcAndTitle = state.articles.find(
      (a) => String(a.sourceFile || "") === String(sourceFile) && normalizeTitleKey(a.title) === tKey
    );
    if (bySrcAndTitle) return bySrcAndTitle;
  }
  return null;
}

export function isDuplicateParsedArticle(sourceFile, title) {
  return Boolean(findExistingDuplicateArticle({ sourceFile, title }));
}

export async function refreshLocalPdfsList() {
  if (!el.localPdfsBox) return;
  try {
    const res = await fetch("/api/pdfs");
    if (!res.ok) return;
    const list = await res.json();
    if (!Array.isArray(list) || list.length === 0) {
      el.localPdfsBox.classList.add("hidden");
      return;
    }
    el.localPdfsBox.classList.remove("hidden");
    el.localPdfsBox.innerHTML = `
      <div class="local-pdfs-title">📂 本地 pdfs/ 目录中的文档（点击预览选页，或点「⚡ 自动入架」直接整本解析）：</div>
      <div class="local-pdfs-list">
        ${list
          .map(
            (item, i) =>
              `<div class="local-pdf-group">
                 <button class="local-pdf-pill" data-local-pdf-idx="${i}">📰 ${escapeHtml(item.name)} <span class="muted-small">(${escapeHtml(
                item.sizeMB
              )} MB)</span></button>
                 <button class="local-pdf-auto-btn" data-local-pdf-auto="${i}" title="整本自动解析并实时加入书架">⚡ 自动入架</button>
               </div>`
          )
          .join("")}
      </div>
    `;

    const loadLocalPdfByIdx = async (idx, triggerBtn, forceAuto) => {
      const item = list[idx];
      if (!item) return;
      triggerBtn.disabled = true;
      const origHtml = triggerBtn.innerHTML;
      triggerBtn.textContent = "⏳ 读取中…";
      try {
        const pdfRes = await fetch(`/api/pdfs/${encodeURIComponent(item.name)}`);
        if (!pdfRes.ok) throw new Error("读取本地 PDF 失败");
        const blob = await pdfRes.blob();
        const fileObj = new File([blob], item.name, { type: "application/pdf" });
        await handlePdfFileSelected(fileObj, item.name, {
          forceAuto,
          autoIfEnabled: false,
        });
      } catch (err) {
        showToast(err.message);
      } finally {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = origHtml;
      }
    };

    el.localPdfsBox.querySelectorAll("[data-local-pdf-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        loadLocalPdfByIdx(parseInt(btn.getAttribute("data-local-pdf-idx"), 10), btn, false);
      });
    });

    el.localPdfsBox.querySelectorAll("[data-local-pdf-auto]").forEach((btn) => {
      btn.addEventListener("click", () => {
        loadLocalPdfByIdx(parseInt(btn.getAttribute("data-local-pdf-auto"), 10), btn, true);
      });
    });
  } catch {
    el.localPdfsBox.classList.add("hidden");
  }
}

export async function handlePdfFileSelected(file, localPdfName = "", options = {}) {
  if (!file) return;
  if (state.isPdfParsingActive) {
    showToast("当前已有 PDF 正在自动解析中，请先等待完成或点击「⏹ 停止」");
    return;
  }
  try {
    let resolvedLocalName = localPdfName || "";
    // Persist newly dropped/selected PDFs into local pdfs/ once to avoid heavy Base64 re-uploads
    if (!resolvedLocalName) {
      try {
        resolvedLocalName = await uploadPdfToLocalLibrary(file);
        refreshLocalPdfsList();
        showToast(`📂 已将 ${resolvedLocalName} 保存至本地 pdfs/ 目录`);
      } catch (uploadErr) {
        console.warn("Failed to archive PDF locally; falling back to in-memory upload:", uploadErr);
      }
    }

    state.loadedLocalPdfName = resolvedLocalName;
    state.loadedPdfFileRef = file;
    state.loadedPdfInfo = await window.PdfHelper.loadPdfFile(file);
    if (resolvedLocalName) {
      state.loadedPdfInfo.fileName = resolvedLocalName;
    }
    el.pdfWorkspace.classList.remove("hidden");
    el.tocResultBox.classList.add("hidden");
    el.parseProgressBox.classList.add("hidden");
    if (el.parseBatchLog) {
      el.parseBatchLog.innerHTML = "";
      el.parseBatchLog.classList.add("hidden");
    }
    el.pdfFileNameLabel.textContent = state.loadedPdfInfo.fileName;
    el.pdfMetaLabel.textContent = ` · 共 ${state.loadedPdfInfo.numPages} 页 (${state.loadedPdfInfo.sizeMB} MB)`;

    const shouldAuto =
      options.forceAuto === true ||
      (options.autoIfEnabled !== false && el.chkAutoParseOnDrop && el.chkAutoParseOnDrop.checked);

    // Select full PDF when auto-parsing or short document; otherwise keep quick preview range
    if (shouldAuto || state.loadedPdfInfo.numPages <= 6) {
      el.pageRangeInput.value = `1-${state.loadedPdfInfo.numPages}`;
      state.thumbStartPage = 1;
    } else {
      const suggestedEnd = Math.min(state.loadedPdfInfo.numPages, 11);
      const suggestedStart = Math.min(9, suggestedEnd);
      el.pageRangeInput.value = `${suggestedStart}-${suggestedEnd}`;
      state.thumbStartPage = 1;
    }

    if (shouldAuto) {
      // Render preview thumbnails asynchronously so auto-parsing starts immediately without blocking
      renderThumbnailGrid().catch(() => {});
      await runPdfParsing({ fullBook: true, isAutoTriggered: true });
    } else {
      await renderThumbnailGrid();
    }
  } catch (err) {
    showToast("加载 PDF 失败: " + err.message);
  }
}

export async function renderThumbnailGrid() {
  if (!state.loadedPdfInfo) return;
  const total = state.loadedPdfInfo.numPages;
  const endPage = Math.min(total, state.thumbStartPage + THUMBS_PER_PAGE - 1);
  el.thumbRangeLabel.textContent = `第 ${state.thumbStartPage}-${endPage} 页 / 共 ${total} 页`;
  el.btnThumbPrev.disabled = state.thumbStartPage <= 1;
  el.btnThumbNext.disabled = endPage >= total;

  const selectedSet = new Set(window.PdfHelper.parsePageRange(el.pageRangeInput.value, total));
  el.pdfThumbGrid.innerHTML = "";

  for (let p = state.thumbStartPage; p <= endPage; p++) {
    const card = document.createElement("div");
    card.className = "pdf-thumb-card" + (selectedSet.has(p) ? " selected" : "");
    card.innerHTML = `<canvas></canvas><div class="pdf-thumb-label">PDF 第 ${p} 页</div>`;
    card.addEventListener("click", () => {
      const currentSet = new Set(window.PdfHelper.parsePageRange(el.pageRangeInput.value, total));
      if (currentSet.has(p)) currentSet.delete(p);
      else currentSet.add(p);
      const sorted = Array.from(currentSet).sort((a, b) => a - b);
      el.pageRangeInput.value = sorted.join(", ");
      card.classList.toggle("selected", currentSet.has(p));
    });
    el.pdfThumbGrid.appendChild(card);
    const canvas = card.querySelector("canvas");
    window.PdfHelper.renderPageToCanvas(p, canvas, 0.34).catch(() => {});
  }
}

export async function fileToBase64(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function runPdfParsing(options = {}) {
  if (!requireApiKeyOrOpenSettings()) return;
  if (!state.loadedPdfInfo) {
    showToast("请先选择一个 PDF 文件");
    return;
  }
  if (state.isPdfParsingActive) {
    showToast("当前已有 PDF 正在解析中，可先点击停止再开始新任务");
    return;
  }

  if (options.fullBook && !options.isAutoTriggered) {
    el.pageRangeInput.value = `1-${state.loadedPdfInfo.numPages}`;
    renderThumbnailGrid().catch(() => {});
  }

  const pages = window.PdfHelper.parsePageRange(el.pageRangeInput.value, state.loadedPdfInfo.numPages);
  if (pages.length === 0) {
    showToast("请输入有效的页码范围，例如 1-3 或 9-12");
    return;
  }

  const usingAg = window.GeminiService.isUsingAntigravity();
  const fastMode = !el.chkFastTextParse || el.chkFastTextParse.checked;
  const isDigitalPdf = fastMode ? await window.PdfHelper.probeDocumentIsDigital(pages) : false;
  const batchSize = isDigitalPdf ? (usingAg ? 3 : 4) : usingAg ? 2 : 3;
  const concurrency = isDigitalPdf ? 3 : 2;
  const batches = window.PdfHelper.chunkArray(pages, batchSize);
  const fileLabel = state.loadedPdfInfo.fileName;
  const parseStartMs = Date.now();

  if (usingAg) {
    window.GeminiService.warmAntigravityWorkers({
      taskType: isDigitalPdf ? "parse_pdf_text" : "parse_pdf",
      count: Math.min(concurrency, batches.length),
      fastParse: fastMode,
                    signal: importSignal,
                  });
  }

  state.isPdfParsingActive = true;
    state.pdfParseCancelRequested = false;
    state.activeImportAbortCtrl = new AbortController();
    const importSignal = state.activeImportAbortCtrl.signal;
  el.btnStartPdfParse.disabled = true;
  if (el.btnParseFullPdf) el.btnParseFullPdf.disabled = true;
  if (el.btnStopPdfParse) el.btnStopPdfParse.classList.remove("hidden");
  if (el.parseBatchLog) {
    el.parseBatchLog.innerHTML = "";
    el.parseBatchLog.classList.add("hidden");
  }

  const modeHint = isDigitalPdf
    ? `⚡ 文字层极速直解 · ${Math.min(concurrency, batches.length)} 路并发`
    : `🖼️ 视觉多栏识别 · ${Math.min(concurrency, batches.length)} 路并发`;
  setAutoImportProgress({
    active: true,
    text: `正在解析《${fileLabel}》（共 ${pages.length} 页 · ${batches.length} 批 · ${modeHint}）…`,
    pct: 5,
  });
  appendParseLog(`🚀 开始解析《${fileLabel}》：共 ${pages.length} 页，分 ${batches.length} 批（${modeHint}）`);

  const newlyCreatedArticles = [];
  let skippedDuplicates = 0;
  let skippedEmptyBatches = 0;
  let failedBatches = 0;
  let completedBatches = 0;

  try {
    let cachedPdfBase64 = "";
    const ensurePdfBase64Once = async () => {
      if (!cachedPdfBase64 && !state.loadedLocalPdfName && state.loadedPdfFileRef) {
        cachedPdfBase64 = await fileToBase64(state.loadedPdfFileRef);
      }
      return cachedPdfBase64;
    };

    let nextBatchIdx = 0;
    const runBatchWorker = async () => {
      while (true) {
        if (state.pdfParseCancelRequested) break;
        const bIdx = nextBatchIdx++;
        if (bIdx >= batches.length) break;

        const batchPages = batches[bIdx];
        const label =
          batchPages.length === 1
            ? `p.${batchPages[0]}`
            : `pp.${batchPages[0]}-${batchPages[batchPages.length - 1]}`;

        let extractedArticles = [];
        let usedTextLayer = false;
        try {
          if (fastMode) {
            const layout = await window.PdfHelper.extractPagesTextLayout(batchPages);
            if (isDigitalPdf && layout.totalChars < 90) {
              skippedEmptyBatches++;
              completedBatches++;
              appendParseLog(`· [${label}] 自动跳过纯图/广告页（仅 ${layout.totalChars} 字）`);
              setAutoImportProgress({
                active: true,
                text: `${fileLabel} · 完成 ${completedBatches}/${batches.length} 批（已入架 ${newlyCreatedArticles.length} 篇）`,
                pct: Math.round((completedBatches / batches.length) * 100),
              });
              continue;
            }
            if (layout.hasTextLayer) {
              usedTextLayer = true;
              if (usingAg) {
                extractedArticles = await window.GeminiService.parsePdfTextViaAntigravity({
                  pagesText: layout.combinedText,
                  pageRangeLabel: label,
                  fastParse: fastMode,
                    signal: importSignal,
                  });
              } else {
                extractedArticles = await window.GeminiService.parseEconomistPagesText(layout.combinedText, label, { signal: importSignal });
              }
            }
          }

          if (!usedTextLayer) {
            if (fastMode) {
              appendParseLog(`🖼️ [${label}] 检测为扫描版/图表页，自动切换视觉识别…`);
            }
            if (usingAg) {
              const b64 = await ensurePdfBase64Once();
              extractedArticles = await window.GeminiService.parsePdfViaAntigravity({
                pdfName: state.loadedLocalPdfName,
                pdfBase64: b64,
                pages: batchPages,
                pageRangeLabel: label,
                fastParse: fastMode,
                    signal: importSignal,
                  });
            } else {
              const inlineParts = await window.PdfHelper.extractPagesAsInlineParts(batchPages);
              extractedArticles = await window.GeminiService.parseEconomistPages(inlineParts, label, { signal: importSignal });
            }
          }
        } catch (batchErr) {
            if (batchErr && batchErr.name === "AbortError") break;
          failedBatches++;
          completedBatches++;
          appendParseLog(`⚠️ [${label}] 本批跳过：${batchErr.message}`);
          continue;
        }

        let batchAdded = 0;
        for (const art of extractedArticles || []) {
          if (!art || !Array.isArray(art.paragraphs) || art.paragraphs.length === 0) continue;
          const artTitle = art.title || `Untitled (${label})`;
          if (isDuplicateParsedArticle(fileLabel, artTitle)) {
            skippedDuplicates++;
            appendParseLog(`↷ [${label}] 已存在同名文章，自动跳过：《${artTitle}》`);
            continue;
          }
          const record = {
            id: "doc_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
            sourceFile: fileLabel,
            pageRange: label,
            pageNumber: batchPages[0],
            createdAt: new Date().toISOString(),
            lang: art.lang || "",
            category: art.category || "",
            section: art.section || "Article",
            title: artTitle,
            subtitle: art.subtitle || "",
            summary_zh: art.summary_zh || "",
            difficulty: normalizeDifficulty(art.difficulty),
            difficulty_reason: String(art.difficulty_reason || "").trim(),
            tags: Array.isArray(art.tags) ? art.tags : [],
            paragraphs: art.paragraphs,
            vocabulary: art.vocabulary || [],
            chatHistory: [],
          };
          normalizeArticleRecord(record);
          await saveArticleToDisk(record);
          state.articles.unshift(record);
          newlyCreatedArticles.push(record);
          batchAdded++;
          const diffInfo = getDifficultyMeta(record.difficulty);
          appendParseLog(
            `✅ [${label}${usedTextLayer ? "·⚡" : "·🖼️"}] 已入架：《${record.title}》 (${record.category} · ${
              getLanguageMeta(record.lang).shortLabel
            }${diffInfo.level ? " · " + diffInfo.shortLabel : ""})`
          );
        }

        completedBatches++;
        if (batchAdded === 0) {
          appendParseLog(`· [${label}] 无新增正文（可能为封面/目录/广告页）`);
        } else {
          renderArticleShelf();
        }

        const elapsedSec = ((Date.now() - parseStartMs) / 1000).toFixed(1);
        setAutoImportProgress({
          active: true,
          text: `${fileLabel} · 完成 ${completedBatches}/${batches.length} 批（已入架 ${newlyCreatedArticles.length} 篇 · ${elapsedSec}s）`,
          pct: Math.round((completedBatches / batches.length) * 100),
        });
      }
    };

    const laneCount = Math.min(concurrency, batches.length);
    await Promise.all(Array.from({ length: laneCount }, () => runBatchWorker()));

    if (state.pdfParseCancelRequested) {
      appendParseLog("⏹ 已按你的要求停止剩余批次（此前解析的文章均已保存到书架）");
    }

    if (newlyCreatedArticles.length === 0) {
      if (skippedDuplicates > 0) {
        showToast(`书架中已包含该 PDF 的 ${skippedDuplicates} 篇文章，未重复添加。`, 4500);
      } else if (failedBatches > 0) {
        showToast(`解析未获得新文章（${failedBatches} 个批次失败），请检查上方进度日志。`, 5000);
      } else {
        showToast("所选页面未检测到正文文章（可能是纯封面或广告页），请尝试其他页码。");
      }
    } else {
      const elapsedTotal = ((Date.now() - parseStartMs) / 1000).toFixed(1);
      const stopHint = state.pdfParseCancelRequested ? "（已手动停止）" : "";
      const failHint = failedBatches > 0 ? `，${failedBatches} 批跳过` : "";
      const adHint = skippedEmptyBatches > 0 ? `，跳过 ${skippedEmptyBatches} 批广告/纯图页` : "";
      showToast(
        `🎉 ${stopHint}成功入架 ${newlyCreatedArticles.length} 篇文章（用时 ${elapsedTotal}s${adHint}${failHint}）！`,
        5500
      );
      if (!state.pdfParseCancelRequested) {
        closeModal("importModal");
        selectArticle(newlyCreatedArticles[0].id, false);
        switchMainView("shelf");
      } else {
        renderArticleShelf();
      }
    }
  } catch (err) {
    showToast("解析失败: " + err.message, 5000);
  } finally {
    state.isPdfParsingActive = false;
      state.pdfParseCancelRequested = false;
      state.activeImportAbortCtrl = null;
    el.btnStartPdfParse.disabled = false;
    if (el.btnParseFullPdf) el.btnParseFullPdf.disabled = false;
    if (el.btnStopPdfParse) el.btnStopPdfParse.classList.add("hidden");
    setAutoImportProgress({ active: false });
  }
}

// P1 #7: Web URL One-Click Importer & EPUB Chapter Importer
export async function runWebUrlImport() {
  if (!requireApiKeyOrOpenSettings()) return;
  let rawUrl = String(el.urlImportInput?.value || "").trim();
  if (!rawUrl) {
    showToast("请输入要导入的网页文章链接 URL");
    return;
  }
  if (!/^https?:\/\//i.test(rawUrl)) {
    rawUrl = "https://" + rawUrl;
  }
  const customTitle = String(el.urlTitleInput?.value || "").trim();
  const preDup = findExistingDuplicateArticle({ sourceUrl: rawUrl });
  if (preDup) {
    if (preDup.archived) await batchPatchArticles([preDup.id], { archived: false });
    if (el.urlImportInput) el.urlImportInput.value = "";
    if (el.urlTitleInput) el.urlTitleInput.value = "";
    if (el.urlImportStatus) el.urlImportStatus.textContent = "";
    closeModal("importModal");
    selectArticle(preDup.id, true);
    showToast(`⚡ 该网页链接已在书架中，已直接打开《${preDup.title}》`);
    return;
  }

  if (el.btnStartUrlImport) el.btnStartUrlImport.disabled = true;
  if (el.urlImportStatus) el.urlImportStatus.textContent = "🌐 正在抓取网页并净化广告与导航栏…";

  try {
    const fetchRes = await fetch("/api/fetch-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: rawUrl }),
    });
    const fetched = await fetchRes.json().catch(() => ({}));
    if (!fetchRes.ok || !fetched.ok || !fetched.text) {
      throw new Error(fetched.error || `抓取网页失败 (HTTP ${fetchRes.status})`);
    }

    const postFetchDup = findExistingDuplicateArticle({
      sourceUrl: fetched.url || rawUrl,
      sourceFile: fetched.domain || "Web URL",
      title: customTitle || fetched.title || "",
    });
    if (postFetchDup) {
      if (postFetchDup.archived) await batchPatchArticles([postFetchDup.id], { archived: false });
      if (el.urlImportInput) el.urlImportInput.value = "";
      if (el.urlTitleInput) el.urlTitleInput.value = "";
      if (el.urlImportStatus) el.urlImportStatus.textContent = "";
      closeModal("importModal");
      selectArticle(postFetchDup.id, true);
      showToast(`⚡ 书架已存在同源网页文章，已直接打开《${postFetchDup.title}》`);
      return;
    }

    if (el.urlImportStatus) {
      el.urlImportStatus.textContent = `✨ 已提取正文 (${fetched.text.length} 字符)，正在调用 AI 分句翻译与评级…`;
    }
    const art = await window.GeminiService.parseRawTextArticle(
      fetched.text,
      customTitle || fetched.title || ""
    );
    const record = {
      id: "doc_url_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      sourceFile: fetched.domain || "Web URL",
      sourceUrl: fetched.url || rawUrl,
      issueTitle: fetched.domain || "Web Articles",
      pageRange: "Web",
      createdAt: new Date().toISOString(),
      lang: art.lang || "",
      category: art.category || "News & Magazines",
      section: art.section || fetched.domain || "Web",
      title: art.title || customTitle || fetched.title || "Web Article",
      subtitle: art.subtitle || "",
      summary_zh: art.summary_zh || "",
      difficulty: normalizeDifficulty(art.difficulty),
      difficulty_reason: String(art.difficulty_reason || "").trim(),
      tags: Array.isArray(art.tags) ? art.tags : [],
      paragraphs: art.paragraphs || [],
      vocabulary: art.vocabulary || [],
      chatHistory: [],
    };
    normalizeArticleRecord(record);
    await saveArticleToDisk(record);
    state.articles.unshift(record);
    if (el.urlImportInput) el.urlImportInput.value = "";
    if (el.urlTitleInput) el.urlTitleInput.value = "";
    if (el.urlImportStatus) el.urlImportStatus.textContent = "";
    closeModal("importModal");
    selectArticle(record.id, true);
    showToast(`🎉 网页文章《${record.title}》已导入并完成分句精讲！`);
  } catch (err) {
    if (el.urlImportStatus) el.urlImportStatus.textContent = "❌ " + err.message;
    showToast(err.message, 4500);
  } finally {
    if (el.btnStartUrlImport) el.btnStartUrlImport.disabled = false;
  }
}

export async function handleEpubFileSelected(file) {
  if (!file) return;
  if (el.epubImportStatus) el.epubImportStatus.textContent = "📕 正在解包并提取 EPUB 章节结构…";
  try {
    const res = await fetch("/api/parse-epub", {
      method: "POST",
      headers: { "Content-Type": "application/epub+zip" },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !Array.isArray(data.chapters)) {
      throw new Error(data.error || `解析 EPUB 失败 (HTTP ${res.status})`);
    }
    state.loadedEpubData = {
      fileName: file.name || "book.epub",
      bookTitle: data.bookTitle || file.name.replace(/\.epub$/i, ""),
      creator: data.creator || "",
      lang: data.lang || "",
      chapters: data.chapters,
    };
    el.epubWorkspace?.classList.remove("hidden");
    if (el.epubBookTitleLabel) el.epubBookTitleLabel.textContent = state.loadedEpubData.bookTitle;
    if (el.epubMetaLabel) {
      el.epubMetaLabel.textContent = ` · 共 ${data.chapters.length} 个可读章节${
        state.loadedEpubData.creator ? " · " + state.loadedEpubData.creator : ""
      }`;
    }
    if (el.epubChapterList) {
      el.epubChapterList.innerHTML = data.chapters
        .map(
          (ch, idx) => `
        <label class="epub-chapter-item">
          <input type="checkbox" class="epub-ch-chk" data-ch-idx="${idx}" ${idx < 5 ? "checked" : ""} />
          <span class="badge-page">Ch.${ch.index}</span>
          <span class="epub-chapter-title">${escapeHtml(ch.title)}</span>
          <span class="muted-small">${ch.charCount} 字/词</span>
        </label>`
        )
        .join("");
    }
    if (el.epubImportStatus) {
      el.epubImportStatus.textContent = `已识别 ${data.chapters.length} 章（默认勾选前 ${Math.min(
        5,
        data.chapters.length
      )} 章，可自由调整后批量解析入架）`;
    }
  } catch (err) {
    if (el.epubImportStatus) el.epubImportStatus.textContent = "❌ " + err.message;
    showToast("读取 EPUB 失败: " + err.message, 4500);
  }
}

export async function runEpubSelectedImport() {
  if (!requireApiKeyOrOpenSettings()) return;
  if (!state.loadedEpubData || !Array.isArray(state.loadedEpubData.chapters)) {
    showToast("请先选择一个 .epub 电子书文件");
    return;
  }
  if (state.isPdfParsingActive) {
    showToast("当前已有批量导入任务正在运行，请先等待完成或停止");
    return;
  }
  const checkedIndices = Array.from(
    el.epubChapterList?.querySelectorAll(".epub-ch-chk:checked") || []
  ).map((chk) => parseInt(chk.getAttribute("data-ch-idx"), 10));

  if (checkedIndices.length === 0) {
    showToast("请至少勾选一个要导入的 EPUB 章节");
    return;
  }

  state.isPdfParsingActive = true;
    state.pdfParseCancelRequested = false;
    state.activeImportAbortCtrl = new AbortController();
    const importSignal = state.activeImportAbortCtrl.signal;
  if (el.btnStartEpubImport) el.btnStartEpubImport.disabled = true;
  let addedCount = 0;
  let doneCount = 0;
  const epubStartMs = Date.now();
  const chaptersToRun = checkedIndices
    .map((idx) => state.loadedEpubData.chapters[idx])
    .filter((ch) => ch && !isDuplicateParsedArticle(state.loadedEpubData.fileName, ch.title));
  const epubConcurrency = Math.min(3, Math.max(1, chaptersToRun.length));

  if (chaptersToRun.length > 0 && window.GeminiService.isUsingAntigravity()) {
    window.GeminiService.warmAntigravityWorkers({
      taskType: "parse_text",
      count: epubConcurrency,
      fastParse: true,
    });
  }

  try {
    let nextIdx = 0;
    const runEpubWorker = async () => {
      while (true) {
        if (state.pdfParseCancelRequested) break;
        const myPos = nextIdx++;
        if (myPos >= chaptersToRun.length) break;
        const ch = chaptersToRun[myPos];
        const msg = `EPUB《${state.loadedEpubData.bookTitle}》· ${epubConcurrency} 路并发（已完成 ${doneCount}/${chaptersToRun.length} 章）`;
        setAutoImportProgress({
          active: true,
          text: msg,
          pct: Math.max(5, Math.round((doneCount / chaptersToRun.length) * 100)),
        });
        if (el.epubImportStatus) el.epubImportStatus.textContent = `⚡ 正在并发解析《${ch.title}》…`;

        try {
          const art = await window.GeminiService.parseRawTextArticle(ch.text, ch.title, { fastParse: true, signal: importSignal });
          const record = {
            id: "doc_epub_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
            sourceFile: state.loadedEpubData.fileName,
            issueTitle: state.loadedEpubData.bookTitle,
            pageRange: `Ch.${ch.index}`,
            pageNumber: ch.index,
            createdAt: new Date().toISOString(),
            lang: art.lang || state.loadedEpubData.lang || "",
            category: art.category || "Books & Essays",
            section: state.loadedEpubData.bookTitle,
            title: art.title || ch.title,
            subtitle: art.subtitle || "",
            summary_zh: art.summary_zh || "",
            difficulty: normalizeDifficulty(art.difficulty),
            difficulty_reason: String(art.difficulty_reason || "").trim(),
            tags: Array.isArray(art.tags) ? art.tags : [],
            paragraphs: art.paragraphs || [],
            vocabulary: art.vocabulary || [],
            chatHistory: [],
          };
          normalizeArticleRecord(record);
          await saveArticleToDisk(record);
          state.articles.unshift(record);
          addedCount++;
          renderArticleShelf();
        } catch (chErr) {
            if (chErr && chErr.name === "AbortError") break;
          console.warn("EPUB chapter parse failed:", ch.title, chErr);
        } finally {
          doneCount++;
          const elapsedSec = ((Date.now() - epubStartMs) / 1000).toFixed(1);
          setAutoImportProgress({
            active: true,
            text: `EPUB《${state.loadedEpubData.bookTitle}》· 已完成 ${doneCount}/${chaptersToRun.length} 章（${elapsedSec}s）`,
            pct: Math.round((doneCount / chaptersToRun.length) * 100),
          });
        }
      }
    };

    if (chaptersToRun.length > 0) {
      await Promise.all(Array.from({ length: epubConcurrency }, () => runEpubWorker()));
    }

    if (addedCount > 0) {
      const elapsedTotal = ((Date.now() - epubStartMs) / 1000).toFixed(1);
      showToast(`🎉 成功并发导入《${state.loadedEpubData.bookTitle}》的 ${addedCount} 个章节（用时 ${elapsedTotal}s）！`, 5000);
      if (!state.pdfParseCancelRequested) {
        closeModal("importModal");
        switchMainView("shelf");
      }
    } else {
      showToast("所选章节已在书架中或未能提取新章节");
    }
  } finally {
    state.isPdfParsingActive = false;
      state.pdfParseCancelRequested = false;
      state.activeImportAbortCtrl = null;
    if (el.btnStartEpubImport) el.btnStartEpubImport.disabled = false;
    setAutoImportProgress({ active: false });
    if (el.epubImportStatus) {
      el.epubImportStatus.textContent = `导入完成（本次新增 ${addedCount} 章）`;
    }
  }
}
export function requestStopPdfParse() {
  if (!state.isPdfParsingActive) return;
  state.pdfParseCancelRequested = true;
  if (state.activeImportAbortCtrl) {
    state.activeImportAbortCtrl.abort();
  }
  showToast("⏹ 已立即中断后台 AI 解析任务，已入架文章均已完整保留", 3800);
}

export async function runRawTextImport() {
  if (!requireApiKeyOrOpenSettings()) return;
  const raw = el.rawTextInput.value.trim();
  if (raw.length < 30) {
    showToast("请粘贴至少一段文章正文");
    return;
  }
  el.btnStartTextParse.disabled = true;
  el.rawParseStatus.textContent = "正在自动识别语种、分句翻译并提炼核心词汇…";
  try {
    const art = await window.GeminiService.parseRawTextArticle(raw, el.rawTitleInput.value.trim());
    const resolvedTitle = art.title || el.rawTitleInput.value.trim() || "Custom Article";
    const existingDup = findExistingDuplicateArticle({
      sourceFile: "Pasted Text",
      title: resolvedTitle,
    });
    const record = {
      id: existingDup ? existingDup.id : "doc_txt_" + Date.now(),
      sourceFile: "Pasted Text",
      issueTitle: existingDup?.issueTitle || "Pasted Text",
      pageRange: "Text",
      createdAt: new Date().toISOString(),
      starred: Boolean(existingDup?.starred),
      archived: false,
      lang: art.lang || "",
      category: art.category || existingDup?.category || "",
      section: art.section || "Article",
      title: resolvedTitle,
      subtitle: art.subtitle || "",
      summary_zh: art.summary_zh || "",
      difficulty: normalizeDifficulty(art.difficulty),
      difficulty_reason: String(art.difficulty_reason || "").trim(),
      tags: Array.isArray(art.tags) ? art.tags : existingDup?.tags || [],
      paragraphs: art.paragraphs || [],
      vocabulary: art.vocabulary || [],
      annotations: existingDup?.annotations || {},
      chatHistory: existingDup?.chatHistory || [],
    };
    normalizeArticleRecord(record);
    await saveArticleToDisk(record);
    if (existingDup) {
      const dupIdx = state.articles.findIndex((a) => a.id === existingDup.id);
      if (dupIdx >= 0) state.articles[dupIdx] = record;
    } else {
      state.articles.unshift(record);
    }
    el.rawTextInput.value = "";
    el.rawTitleInput.value = "";
    el.rawParseStatus.textContent = "";
    closeModal("importModal");
    selectArticle(record.id, true);
    const txtDiff = getDifficultyMeta(record.difficulty);
    showToast(
      `🎉 文章解析完成！（${getLanguageMeta(record.lang).shortLabel}${txtDiff.level ? " · " + txtDiff.shortLabel : ""}）`
    );
  } catch (err) {
    el.rawParseStatus.textContent = "解析失败: " + err.message;
  } finally {
    el.btnStartTextParse.disabled = false;
  }
}

// ============================================================
// Full Library .zip Backup & Cross-Device Seamless Migration (P0)
// ============================================================
export function collectClientSettingsForBackup() {
  const safeGemini = { ...window.GeminiService.getSettings() };
  // Never export raw secret API keys into portable backup archives
  delete safeGemini.apiKey;
  let paneWidths = {};
  let voicePrefs = {};
  try {
    paneWidths = JSON.parse(localStorage.getItem(PANE_WIDTHS_KEY) || "{}");
  } catch {}
  try {
    voicePrefs = JSON.parse(localStorage.getItem(VOICE_PREF_STORAGE_KEY) || "{}");
  } catch {}
  return {
    typography: getTypographySettings(),
    paneWidths,
    voicePrefs,
    enginePrefs: safeGemini,
  };
}

export function applyRestoredClientSettings(cs) {
  if (!cs || typeof cs !== "object") return;
  if (cs.typography && typeof cs.typography === "object") {
    applyTypographySettings(cs.typography);
  }
  if (cs.paneWidths && typeof cs.paneWidths === "object") {
    localStorage.setItem(PANE_WIDTHS_KEY, JSON.stringify(cs.paneWidths));
  }
  if (cs.voicePrefs && typeof cs.voicePrefs === "object") {
    localStorage.setItem(VOICE_PREF_STORAGE_KEY, JSON.stringify(cs.voicePrefs));
    populateBrowserVoicePicker();
  }
  if (cs.enginePrefs && typeof cs.enginePrefs === "object") {
    const patch = { ...cs.enginePrefs };
    delete patch.apiKey;
    window.GeminiService.saveSettings(patch);
    updateApiStatusIndicator();
  }
}

export async function refreshBackupStats() {
  if (!el.backupStatsText) return;
  try {
    const res = await fetch("/api/backup/stats");
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error("Stats unavailable");
    el.backupStatsText.textContent =
      `📚 ${data.articleCount} 篇精读文章  ·  📓 ${data.vocabCount} 条生词 (含 SRS 进度)  ·  📄 ${data.pdfCount} 份本地 PDF (${data.pdfTotalMB} MB)`;
  } catch {
    el.backupStatsText.textContent =
      `📚 ${state.articles.length} 篇精读文章  ·  📓 ${state.vocabList.length} 条生词`;
  }
}

export function openBackupModal() {
  if (el.backupImportResult) {
    el.backupImportResult.classList.add("hidden");
    el.backupImportResult.textContent = "";
  }
  openModal("backupModal");
  refreshBackupStats();
}

export async function exportLibraryBackupZip() {
  const includePdfs = Boolean(el.chkBackupIncludePdfs?.checked);
  if (el.btnExportBackupZip) {
    el.btnExportBackupZip.disabled = true;
    el.btnExportBackupZip.textContent = "⏳ 正在打包备份…";
  }
  try {
    const res = await fetch(`/api/backup/export?includePdfs=${includePdfs ? "1" : "0"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        includePdfs,
        clientSettings: collectClientSettingsForBackup(),
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `导出备份失败 (HTTP ${res.status})`);
    }
    const blob = await res.blob();
    const dateStr = new Date().toISOString().slice(0, 10);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `AI_Reader_Backup_${dateStr}.zip`;
    a.click();
    URL.revokeObjectURL(url);
    const sizeLabel =
      blob.size >= 1024 * 1024
        ? `${(blob.size / (1024 * 1024)).toFixed(2)} MB`
        : `${Math.max(1, Math.round(blob.size / 1024))} KB`;
    showToast(`📦 备份包已生成并下载 (${sizeLabel})！`);
  } catch (err) {
    showToast("导出备份失败: " + err.message, 4500);
  } finally {
    if (el.btnExportBackupZip) {
      el.btnExportBackupZip.disabled = false;
      el.btnExportBackupZip.textContent = "📤 一键导出 .zip 备份包";
    }
  }
}

export async function importLibraryBackupZip(file) {
  if (!file) return;
  const mode = el.selectBackupImportMode ? el.selectBackupImportMode.value : "merge";
  if (el.backupImportResult) {
    el.backupImportResult.classList.remove("hidden");
    el.backupImportResult.textContent = `⏳ 正在校验并导入《${file.name}》…`;
  }
  try {
    const res = await fetch(`/api/backup/import?mode=${encodeURIComponent(mode)}`, {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `导入备份失败 (HTTP ${res.status})`);
    }

    if (data.clientSettings) {
      applyRestoredClientSettings(data.clientSettings);
    }

    const [artRes, vocRes] = await Promise.all([fetch("/api/articles?summary=1"), fetch("/api/vocab")]);
    if (artRes.ok) {
      const list = await artRes.json();
      if (Array.isArray(list) && list.length > 0) {
        state.articles = list.map(normalizeArticleRecord);
      }
    }
    if (vocRes.ok) {
      const vList = await vocRes.json();
      if (Array.isArray(vList)) {
        state.vocabList = vList;
      }
    }
    state.serverSearchMatches.clear();
    state.serverSearchQuery = "";
    if (el.vocabCountBadge) el.vocabCountBadge.textContent = String(state.vocabList.length || 0);
    updateSrsDueBadge();
    renderArticleShelf();
    refreshLocalPdfsList();
    refreshBackupStats();

    const summaryMsg =
      `✅ 备份恢复成功！新增文章 ${data.articlesAdded} 篇、合并更新 ${data.articlesUpdated} 篇；` +
      `新增生词 ${data.vocabAdded} 条、更新复习进度 ${data.vocabUpdated} 条` +
      (data.pdfsRestored > 0 ? `；恢复原刊 PDF ${data.pdfsRestored} 份` : "") +
      `。`;
    if (el.backupImportResult) {
      el.backupImportResult.textContent = summaryMsg;
    }
    showToast("🎉 学习数据备份已成功恢复并同步到书架！", 4800);
  } catch (err) {
    if (el.backupImportResult) {
      el.backupImportResult.textContent = "❌ 恢复失败: " + err.message;
    }
    showToast("恢复备份失败: " + err.message, 4800);
  }
}
