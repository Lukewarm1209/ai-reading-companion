// PDF Helper: Lazy-loaded PDF.js & pdf-lib, column-aware text-layer extractor,
// thumbnail preview, page-range parsing, and sub-PDF/image vision fallback.

window.PdfHelper = (function () {
  let pdfJsLoadPromise = null;
  let pdfLibLoadPromise = null;

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        if (existing.getAttribute("data-loaded") === "1") return resolve();
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), { once: true });
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.addEventListener("load", () => {
        s.setAttribute("data-loaded", "1");
        resolve();
      });
      s.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)));
      document.head.appendChild(s);
    });
  }

  async function ensurePdfJsLoaded() {
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.js";
      return window.pdfjsLib;
    }
    if (!pdfJsLoadPromise) {
      pdfJsLoadPromise = loadScriptOnce("/vendor/pdf.min.js")
        .then(() => {
          if (!window.pdfjsLib) {
            throw new Error("PDF.js 未加载成功，请检查 public/vendor/pdf.min.js");
          }
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.js";
          return window.pdfjsLib;
        })
        .catch((err) => {
          pdfJsLoadPromise = null;
          throw err;
        });
    }
    return pdfJsLoadPromise;
  }

  async function ensurePdfLibLoaded() {
    if (window.PDFLib) return window.PDFLib;
    if (!pdfLibLoadPromise) {
      pdfLibLoadPromise = loadScriptOnce("/vendor/pdf-lib.min.js")
        .then(() => window.PDFLib || null)
        .catch(() => {
          pdfLibLoadPromise = null;
          return null;
        });
    }
    return pdfLibLoadPromise;
  }

  let currentArrayBuffer = null;
  let currentPdfJsDoc = null;
  let currentFileName = "";

  async function loadPdfFile(file) {
    currentFileName = file.name || "document.pdf";
    const [buf, pdfjsLib] = await Promise.all([file.arrayBuffer(), ensurePdfJsLoaded()]);
    currentArrayBuffer = buf;
    // Pass a copy because pdf.js worker may transfer the ArrayBuffer
    const copyForPdfJs = currentArrayBuffer.slice(0);
    currentPdfJsDoc = await pdfjsLib.getDocument({ data: copyForPdfJs }).promise;
    return {
      fileName: currentFileName,
      numPages: currentPdfJsDoc.numPages,
      sizeMB: (file.size / (1024 * 1024)).toFixed(2),
    };
  }

  function getNumPages() {
    return currentPdfJsDoc ? currentPdfJsDoc.numPages : 0;
  }

  async function renderPageToCanvas(pageNumber, canvas, scale = 0.42) {
    if (!currentPdfJsDoc) throw new Error("尚未加载 PDF 文件");
    const page = await currentPdfJsDoc.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const ctx = canvas.getContext("2d");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
  }

  function parsePageRange(rangeStr, maxPages) {
    const pages = new Set();
    const parts = (rangeStr || "")
      .replace(/，/g, ",")
      .replace(/～|~/g, "-")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    for (const part of parts) {
      if (part.includes("-")) {
        const [aStr, bStr] = part.split("-").map((s) => s.trim());
        const a = parseInt(aStr, 10);
        const b = parseInt(bStr, 10);
        if (Number.isNaN(a) || Number.isNaN(b)) continue;
        const start = Math.max(1, Math.min(a, b));
        const end = Math.min(maxPages, Math.max(a, b));
        for (let p = start; p <= end; p++) pages.add(p);
      } else {
        const p = parseInt(part, 10);
        if (!Number.isNaN(p) && p >= 1 && p <= maxPages) {
          pages.add(p);
        }
      }
    }
    return Array.from(pages).sort((x, y) => x - y);
  }

  function uint8ToBase64(uint8) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < uint8.length; i += chunkSize) {
      const sub = uint8.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, sub);
    }
    return btoa(binary);
  }

  // Group positioned text runs into clean reading-order lines
  function buildLinesText(items) {
    if (!items || items.length === 0) return "";
    const sorted = items.slice().sort((a, b) => {
      const yDiff = a.yTop - b.yTop;
      const tol = Math.max(3, Math.min(a.h, b.h) * 0.55);
      if (Math.abs(yDiff) > tol) return yDiff;
      return a.x - b.x;
    });

    const lines = [];
    for (const item of sorted) {
      const last = lines[lines.length - 1];
      const tol = Math.max(3, item.h * 0.55);
      if (last && Math.abs(item.yTop - last.yTop) <= tol) {
        last.items.push(item);
        last.yTop = (last.yTop + item.yTop) / 2;
        last.h = Math.max(last.h, item.h);
      } else {
        lines.push({ yTop: item.yTop, h: item.h, items: [item] });
      }
    }

    const outLines = [];
    let prevBottom = null;
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      let text = "";
      let prevRight = null;
      for (const it of line.items) {
        const str = it.str;
        if (!str) continue;
        if (prevRight !== null) {
          const gap = it.x - prevRight;
          const spaceThresh = Math.max(1.5, it.h * 0.16);
          if (gap > spaceThresh && !text.endsWith(" ") && !str.startsWith(" ")) {
            text += " ";
          }
        }
        text += str;
        prevRight = it.x + it.w;
      }
      text = text.replace(/\s+/g, " ").trim();
      if (!text) continue;
      if (prevBottom !== null && line.yTop - prevBottom > line.h * 1.15) {
        outLines.push("");
      }
      outLines.push(text);
      prevBottom = line.yTop + line.h;
    }

    // Rejoin soft line-break hyphenation (e.g. "inter-\nnational" -> "international")
    return outLines
      .join("\n")
      .replace(/([A-Za-zÀ-ÖØ-öø-ÿ]{2,})-\n([a-zà-öø-ÿ]{2,})/g, "$1$2")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // Extract layout-aware multi-column reading-order text from a single PDF.js page
  async function extractSinglePageText(pageNumber) {
    if (!currentPdfJsDoc) throw new Error("尚未加载 PDF 文件");
    const page = await currentPdfJsDoc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1.0 });
    const pageW = viewport.width || 612;
    const pageH = viewport.height || 792;
    const tc = await page.getTextContent();

    const items = [];
    for (const raw of tc.items || []) {
      const str = String(raw.str || "");
      if (!str.trim()) continue;
      const tr = raw.transform || [1, 0, 0, 1, 0, 0];
      const x = Number(tr[4]) || 0;
      const yBottom = Number(tr[5]) || 0;
      const h = Math.max(6, Math.abs(Number(raw.height) || Number(tr[3]) || Number(tr[0]) || 10));
      const w = Math.max(1, Number(raw.width) || str.length * h * 0.45);
      const yTop = Math.max(0, pageH - yBottom - h);

      // Ignore tiny running headers / page numbers in extreme top 3.8% or bottom 4.2% margins
      if ((yTop < pageH * 0.038 || yTop > pageH * 0.958) && str.trim().length <= 45) {
        continue;
      }
      items.push({ x, yTop, w, h, str });
    }

    if (items.length === 0) {
      return { pageNumber, text: "", charCount: 0 };
    }

    // Detect 2-column or 3-column vertical gutters using horizontal occupancy bins on body items
    const bins = 48;
    const occ = new Array(bins).fill(0);
    const narrowBodyItems = items.filter((it) => it.w < pageW * 0.44 && it.yTop > pageH * 0.1 && it.yTop < pageH * 0.92);
    for (const it of narrowBodyItems) {
      const b0 = Math.max(0, Math.min(bins - 1, Math.floor((it.x / pageW) * bins)));
      const b1 = Math.max(b0, Math.min(bins - 1, Math.floor(((it.x + it.w) / pageW) * bins)));
      for (let b = b0; b <= b1; b++) occ[b]++;
    }

    const findGutterX = (fracStart, fracEnd) => {
      const i0 = Math.floor(fracStart * bins);
      const i1 = Math.ceil(fracEnd * bins);
      let minCount = Infinity;
      let bestBin = -1;
      for (let b = i0; b <= i1; b++) {
        if (occ[b] < minCount) {
          minCount = occ[b];
          bestBin = b;
        }
      }
      if (bestBin < 0) return null;
      const leftPeak = Math.max(...occ.slice(Math.max(0, bestBin - 7), bestBin), 0);
      const rightPeak = Math.max(...occ.slice(bestBin + 1, Math.min(bins, bestBin + 8)), 0);
      const sideMin = Math.min(leftPeak, rightPeak);
      if (sideMin >= 6 && minCount <= Math.max(1, Math.floor(sideMin * 0.08))) {
        return ((bestBin + 0.5) / bins) * pageW;
      }
      return null;
    };

    const gMid = findGutterX(0.42, 0.58);
    const gLeft = findGutterX(0.28, 0.39);
    const gRight = findGutterX(0.61, 0.72);

    let splits = [];
    if (gLeft && gRight) {
      splits = [gLeft, gRight];
    } else if (gMid) {
      splits = [gMid];
    }

    let finalText = "";
    if (splits.length > 0) {
      const wideHeader = [];
      const columns = Array.from({ length: splits.length + 1 }, () => []);
      const colMaxW = pageW / (splits.length + 1) + 28;
      for (const it of items) {
        const cx = it.x + it.w * 0.5;
        const crossesSplit = splits.some((gx) => it.x < gx - 6 && it.x + it.w > gx + 6);
        if (crossesSplit || (it.w > colMaxW && it.yTop < pageH * 0.38)) {
          wideHeader.push(it);
        } else {
          let colIdx = splits.length;
          for (let s = 0; s < splits.length; s++) {
            if (cx < splits[s]) {
              colIdx = s;
              break;
            }
          }
          columns[colIdx].push(it);
        }
      }
      const sections = [];
      if (wideHeader.length) sections.push(buildLinesText(wideHeader));
      for (const col of columns) {
        if (col.length) sections.push(buildLinesText(col));
      }
      finalText = sections.filter(Boolean).join("\n\n");
    } else {
      finalText = buildLinesText(items);
    }

    const charCount = finalText.replace(/\s+/g, "").length;
    return { pageNumber, text: finalText, charCount };
  }

  async function extractPagesTextLayout(pageNumbers) {
    if (!currentPdfJsDoc) throw new Error("尚未加载 PDF 文件");
    const pages = await Promise.all((pageNumbers || []).map((p) => extractSinglePageText(p)));
    const totalChars = pages.reduce((acc, p) => acc + p.charCount, 0);
    const avgCharsPerPage = pages.length > 0 ? totalChars / pages.length : 0;
    const combinedText = pages
      .filter((p) => p.text)
      .map((p) => `=== [PDF Page ${p.pageNumber}] ===\n${p.text}`)
      .join("\n\n");
    return {
      pages,
      totalChars,
      avgCharsPerPage,
      combinedText,
      hasTextLayer: totalChars >= 220 && avgCharsPerPage >= 180,
    };
  }

  // Fast probe across up to 5 evenly spread pages to classify digital vs scanned PDFs
  async function probeDocumentIsDigital(pageNumbers) {
    if (!currentPdfJsDoc || !pageNumbers || pageNumbers.length === 0) return false;
    const count = pageNumbers.length;
    const sample = [];
    const step = Math.max(1, Math.floor(count / 5));
    for (let i = 0; i < count && sample.length < 5; i += step) {
      sample.push(pageNumbers[i]);
    }
    const res = await extractPagesTextLayout(sample);
    const richPages = res.pages.filter((p) => p.charCount >= 350).length;
    return richPages >= 1 && res.totalChars >= 500;
  }

  // Extract specific 1-based pages as Gemini inlineData parts.
  // Primary path: slice exact vector PDF pages via lazy-loaded pdf-lib (application/pdf).
  // Fallback path: render crisp page images via pdf.js (image/jpeg).
  async function extractPagesAsInlineParts(pageNumbers) {
    if (!currentArrayBuffer || !currentPdfJsDoc) {
      throw new Error("请先选择 PDF 文件");
    }
    if (!pageNumbers || pageNumbers.length === 0) {
      throw new Error("未选择有效的页码范围");
    }

    const pdfLib = await ensurePdfLibLoaded();
    if (pdfLib) {
      try {
        const srcDoc = await pdfLib.PDFDocument.load(currentArrayBuffer.slice(0), {
          ignoreEncryption: true,
        });
        const subDoc = await pdfLib.PDFDocument.create();
        const zeroBased = pageNumbers.map((p) => p - 1);
        const copied = await subDoc.copyPages(srcDoc, zeroBased);
        copied.forEach((p) => subDoc.addPage(p));
        const pdfBytes = await subDoc.save();
        // Keep under 18MB inline safety threshold
        if (pdfBytes.byteLength < 18 * 1024 * 1024) {
          return [
            {
              inlineData: {
                mimeType: "application/pdf",
                data: uint8ToBase64(pdfBytes),
              },
            },
          ];
        }
      } catch (err) {
        console.warn("pdf-lib slicing failed; falling back to JPEG page rendering:", err);
      }
    }

    // Fallback: Crisp JPEG rendering via PDF.js
    const imageParts = [];
    for (const pageNum of pageNumbers) {
      const canvas = document.createElement("canvas");
      await renderPageToCanvas(pageNum, canvas, 1.5);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      const base64 = dataUrl.split(",")[1];
      imageParts.push({
        inlineData: {
          mimeType: "image/jpeg",
          data: base64,
        },
      });
    }
    return imageParts;
  }

  function chunkArray(arr, size) {
    const chunks = [];
    for (let i = 0; i < arr.length; i += size) {
      chunks.push(arr.slice(i, i + size));
    }
    return chunks;
  }

  return {
    ensurePdfJsLoaded,
    ensurePdfLibLoaded,
    loadPdfFile,
    getNumPages,
    renderPageToCanvas,
    parsePageRange,
    extractPagesTextLayout,
    probeDocumentIsDigital,
    extractPagesAsInlineParts,
    chunkArray,
  };
})();
