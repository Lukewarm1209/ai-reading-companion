// PDF Helper: Page thumbnail preview, page-range parsing, and sub-PDF extraction with image fallback

window.PdfHelper = (function () {
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.js";
  }

  let currentArrayBuffer = null;
  let currentPdfJsDoc = null;
  let currentFileName = "";

  async function loadPdfFile(file) {
    currentFileName = file.name || "economist.pdf";
    currentArrayBuffer = await file.arrayBuffer();
    if (!window.pdfjsLib) {
      throw new Error("PDF.js 未加载成功，请检查 public/vendor/pdf.min.js");
    }
    // Pass a copy because pdf.js worker may transfer the ArrayBuffer
    const copyForPdfJs = currentArrayBuffer.slice(0);
    currentPdfJsDoc = await window.pdfjsLib.getDocument({ data: copyForPdfJs }).promise;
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

  // Extract specific 1-based pages as Gemini inlineData parts.
  // Primary path: slice exact vector PDF pages via pdf-lib (application/pdf).
  // Fallback path: render high-resolution page images via pdf.js (image/jpeg).
  async function extractPagesAsInlineParts(pageNumbers) {
    if (!currentArrayBuffer || !currentPdfJsDoc) {
      throw new Error("请先选择 PDF 文件");
    }
    if (!pageNumbers || pageNumbers.length === 0) {
      throw new Error("未选择有效的页码范围");
    }

    if (window.PDFLib) {
      try {
        const srcDoc = await window.PDFLib.PDFDocument.load(currentArrayBuffer.slice(0), {
          ignoreEncryption: true,
        });
        const subDoc = await window.PDFLib.PDFDocument.create();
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
        console.warn("pdf-lib 切片回退到高清页面渲染模式:", err);
      }
    }

    // Fallback: High-res JPEG rendering via PDF.js
    const imageParts = [];
    for (const pageNum of pageNumbers) {
      const canvas = document.createElement("canvas");
      await renderPageToCanvas(pageNum, canvas, 1.85);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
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
    loadPdfFile,
    getNumPages,
    renderPageToCanvas,
    parsePageRange,
    extractPagesAsInlineParts,
    chunkArray,
  };
})();
