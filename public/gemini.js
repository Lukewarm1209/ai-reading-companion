// AI Client:
// 1. Multilingual PDF Layout & Sentence Parser (Antigravity Ultra / Gemini API)
// 2. Table of Contents (TOC) Scanner for full issues/books/papers
// 3. Gemini Native TTS (gemini-3.8-flash-lite-tts / 3.8-flash-tts) with PCM->WAV wrapping & local disk cache
// 4. Context-Aware Multilingual Text & Voice Interruption Q&A (Grammar + Content + Spoken Tutor Reply)

window.GeminiService = (function () {
  const STORAGE_KEY = "economist_gemini_settings_v1";

  const DEFAULT_SETTINGS = {
    aiProvider: "antigravity", // "antigravity" | "gemini_api"
    antigravityModel: "gemini-helium-medium",
    apiKey: "",
    baseUrl: "https://generativelanguage.googleapis.com",
    parseModel: "gemini-2.5-flash",
    qaModel: "gemini-2.5-flash",
    ttsModel: "gemini-3.8-flash-lite-tts",
    ttsVoice: "Kore",
    ttsAccentMode: "verbatim",
    autoSpeakReply: true,
    voiceOralCoach: true,
    autoResumeAfterVoiceQA: false,
  };

  let antigravityAvailable = false;
  let antigravityMode = "none";

  const DEPRECATED_TTS_MODELS = new Set([
    "gemini-2.5-flash-preview-tts",
    "gemini-2.5-pro-preview-tts",
    "gemini-3.1-flash-tts-preview",
  ]);

  // In-memory audio blob URL cache for instant replay & N+1 prefetching
  const memoryAudioCache = new Map();
  const inflightAudioPromises = new Map();
  let cachedDiscoveredModels = null;

  function getSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      const merged = { ...DEFAULT_SETTINGS, ...saved };
      // Auto-migrate deprecated preview TTS model IDs saved in older sessions
      if (!merged.ttsModel || DEPRECATED_TTS_MODELS.has(merged.ttsModel)) {
        merged.ttsModel = DEFAULT_SETTINGS.ttsModel;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      }
      return merged;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(partial) {
    const merged = { ...getSettings(), ...partial };
    merged.baseUrl = (merged.baseUrl || DEFAULT_SETTINGS.baseUrl).trim().replace(/\/+$/, "");
    merged.apiKey = (merged.apiKey || "").trim();
    if (!merged.ttsModel || DEPRECATED_TTS_MODELS.has(merged.ttsModel)) {
      merged.ttsModel = DEFAULT_SETTINGS.ttsModel;
    }
    cachedDiscoveredModels = null;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    return merged;
  }

  function ensureApiKey() {
    const s = getSettings();
    if (!s.apiKey) {
      throw new Error("尚未配置 Gemini API Key，请点击右上角「引擎设置」填写密钥或切换至 Antigravity 引擎。");
    }
    return s;
  }

  async function checkAntigravityStatus(forceRefresh = false) {
    try {
      const url = forceRefresh ? "/api/antigravity/status?refresh=1" : "/api/antigravity/status";
      const res = await fetch(url);
      if (!res.ok) {
        antigravityAvailable = false;
        antigravityMode = "none";
        return false;
      }
      const data = await res.json();
      antigravityAvailable = Boolean(data && data.available);
      antigravityMode = (data && data.mode) || (antigravityAvailable ? "conversation_service" : "none");
      return antigravityAvailable;
    } catch {
      antigravityAvailable = false;
      antigravityMode = "none";
      return false;
    }
  }

  function getAntigravityMode() {
    return antigravityMode;
  }

  function isUsingAntigravity() {
    return getSettings().aiProvider === "antigravity" && antigravityAvailable;
  }

  // Extract live in-progress "answer_markdown" string value from streaming JSON tokens
  function extractPartialAnswerMarkdown(rawPartial) {
    if (!rawPartial || typeof rawPartial !== "string") return "";
    let trimmed = rawPartial.trimStart();
    if (trimmed.startsWith("```")) {
      const nl = trimmed.indexOf("\n");
      if (nl === -1) return "";
      trimmed = trimmed.slice(nl + 1).trimStart();
    }
    if (!trimmed) return "";
    if (!trimmed.startsWith("{")) {
      return trimmed.replace(/```\s*$/, "");
    }

    const keyMatch = /"answer_markdown"\s*:\s*"/.exec(trimmed);
    if (!keyMatch) return "";

    let idx = keyMatch.index + keyMatch[0].length;
    let out = "";
    while (idx < trimmed.length) {
      const ch = trimmed[idx];
      if (ch === '"') {
        break;
      }
      if (ch === "\\") {
        if (idx + 1 >= trimmed.length) break;
        const next = trimmed[idx + 1];
        if (next === "n") {
          out += "\n";
          idx += 2;
        } else if (next === "r") {
          idx += 2;
        } else if (next === "t") {
          out += "\t";
          idx += 2;
        } else if (next === '"' || next === "\\" || next === "/") {
          out += next;
          idx += 2;
        } else if (next === "u") {
          if (idx + 6 > trimmed.length) break;
          const hex = trimmed.slice(idx + 2, idx + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            idx += 6;
          } else {
            idx += 2;
          }
        } else {
          out += next;
          idx += 2;
        }
      } else {
        out += ch;
        idx += 1;
      }
    }
    return out;
  }

  function makeAbortError() {
    const err = new Error("Tutor generation stopped");
    err.name = "AbortError";
    return err;
  }

  function cancelAntigravityJob(jobId) {
    if (!jobId) return Promise.resolve();
    return fetch(`/api/antigravity/cancel/${encodeURIComponent(jobId)}`, {
      method: "POST",
      keepalive: true,
    }).catch(() => {});
  }

  async function runAntigravityJob(payload, options = {}) {
    const signal = options.signal || null;
    if (signal && signal.aborted) {
      throw makeAbortError();
    }
    const startRes = await fetch("/api/antigravity/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    const startData = await startRes.json().catch(() => ({}));
    if (!startRes.ok || !startData.ok || !startData.jobId) {
      throw new Error(startData.error || `启动 Antigravity 解析失败 (HTTP ${startRes.status})`);
    }

    const jobId = startData.jobId;
    let cancelNotified = false;
    const notifyBackendCancel = () => {
      if (cancelNotified) return;
      cancelNotified = true;
      cancelAntigravityJob(jobId);
    };
    if (signal) {
      if (signal.aborted) {
        notifyBackendCancel();
        throw makeAbortError();
      }
      signal.addEventListener("abort", notifyBackendCancel, { once: true });
    }

    const pollMs =
      typeof options.pollIntervalMs === "number"
        ? options.pollIntervalMs
        : options.onStreamDelta
        ? 180
        : 250;
    let lastPartial = "";
    const deadline = Date.now() + 240000;
    try {
      while (Date.now() < deadline) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, pollMs);
          if (signal) {
            const onAbort = () => {
              clearTimeout(timer);
              notifyBackendCancel();
              reject(makeAbortError());
            };
            if (signal.aborted) {
              onAbort();
              return;
            }
            signal.addEventListener("abort", onAbort, { once: true });
          }
        });
        const pollRes = await fetch(`/api/antigravity/poll/${encodeURIComponent(jobId)}`, { signal });
        const pollData = await pollRes.json().catch(() => ({}));
        if (pollData && pollData.cancelled) {
          throw makeAbortError();
        }
        if (!pollRes.ok) {
          throw new Error(pollData.error || `轮询 Antigravity 状态失败 (HTTP ${pollRes.status})`);
        }
        if (!pollData.done && options.onStreamDelta && typeof pollData.partialText === "string") {
          if (pollData.partialText && pollData.partialText !== lastPartial) {
            lastPartial = pollData.partialText;
            try {
              options.onStreamDelta(pollData.partialText);
            } catch {
              // Ignore UI stream callback errors so polling continues cleanly
            }
          }
        }
        if (pollData.done) {
          if (!pollData.ok) {
            throw new Error(pollData.error || "Antigravity 解析失败");
          }
          return pollData.result;
        }
      }
      notifyBackendCancel();
      throw new Error("Antigravity 解析超时（超过 180 秒），请重试。");
    } catch (err) {
      if (err && err.name === "AbortError") {
        notifyBackendCancel();
      }
      throw err;
    } finally {
      if (signal) {
        signal.removeEventListener("abort", notifyBackendCancel);
      }
    }
  }

  // Relay through same-origin /api/gemini-proxy so built-in WebViews & system proxies always work
  async function geminiHttpRequest(targetUrl, method = "POST", payloadObj = null, signal = null) {
    let res;
    try {
      res = await fetch("/api/gemini-proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: targetUrl,
          method,
          body: payloadObj ? JSON.stringify(payloadObj) : "",
        }),
        signal,
      });
    } catch (err) {
      if (err && err.name === "AbortError") throw err;
      // Fallback to direct browser fetch if local proxy endpoint isn't present
      res = await fetch(targetUrl, {
        method,
        headers: payloadObj ? { "Content-Type": "application/json" } : undefined,
        body: payloadObj ? JSON.stringify(payloadObj) : undefined,
        signal,
      });
    }

    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async function discoverModels(forceRefresh = false) {
    if (cachedDiscoveredModels && !forceRefresh) {
      return cachedDiscoveredModels;
    }
    const s = ensureApiKey();
    const listUrl = `${s.baseUrl}/v1beta/models?pageSize=100&key=${encodeURIComponent(s.apiKey)}`;
    const { ok, data } = await geminiHttpRequest(listUrl, "GET");
    if (!ok || !Array.isArray(data.models)) {
      return { ttsModels: [], textModels: [] };
    }

    const allCapable = data.models
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => String(m.name || "").replace(/^models\//, ""))
      .filter(Boolean);

    const ttsModels = allCapable.filter((id) => /tts/i.test(id));
    const textModels = allCapable.filter((id) => /^gemini/i.test(id) && !/tts|image|embedding|veo|imagen/i.test(id));

    // Prioritize flagship 3.8 TTS models first
    ttsModels.sort((a, b) => {
      const score = (x) =>
        x === "gemini-3.8-flash-lite-tts" ? 0 : x === "gemini-3.8-flash-tts" ? 1 : x.includes("3.8") ? 2 : 3;
      return score(a) - score(b);
    });

    cachedDiscoveredModels = { ttsModels, textModels };
    return cachedDiscoveredModels;
  }

  async function callGenerateContent(model, payload, options = {}) {
    const s = ensureApiKey();
    const makeUrl = (m) =>
      `${s.baseUrl}/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(s.apiKey)}`;

    let activeModel = model;
    let { ok, status, data } = await geminiHttpRequest(makeUrl(activeModel), "POST", payload, options.signal || null);

    // Self-heal if model ID was deprecated or unavailable (404 / not found / not supported)
    const errMsg = data?.error?.message || "";
    if (!ok && (status === 404 || /not found|not supported|deprecated/i.test(errMsg))) {
      const discovered = await discoverModels(true);
      const pool = options.isTts ? discovered.ttsModels : discovered.textModels;
      const replacement = pool.find((m) => m !== activeModel);
      if (replacement) {
        if (options.isTts) {
          saveSettings({ ttsModel: replacement });
        }
        activeModel = replacement;
        const retry = await geminiHttpRequest(makeUrl(activeModel), "POST", payload, options.signal || null);
        ok = retry.ok;
        status = retry.status;
        data = retry.data;
      }
    }

    if (!ok) {
      const detail = data?.error?.message || `HTTP ${status}`;
      const err = new Error(`Gemini API (${activeModel}): ${detail}`);
      err.status = status;
      throw err;
    }
    return data;
  }

  function extractTextFromResponse(data) {
    const parts = data?.candidates?.[0]?.content?.parts || [];
    return parts.map((p) => p.text || "").join("").trim();
  }

  async function testConnection() {
    const s = getSettings();
    if (s.aiProvider === "antigravity") {
      const avail = await checkAntigravityStatus(true);
      if (!avail) {
        if (antigravityMode === "agy_cli_unauthenticated") {
          throw new Error("检测到已安装 Antigravity CLI，但尚未登录。请在终端执行 agy login 完成登录，也可切换为 Gemini API Key 模式。");
        }
        throw new Error("当前未检测到可用的 Antigravity 服务。请通过根目录 AI Reader 启动器自动配置 Antigravity CLI，或切换为 Gemini API Key 模式。");
      }
      const ping = await runAntigravityJob({
        taskType: "ask",
        model: s.antigravityModel || "flash",
        article: { section: "Ping", title: "Health Check", subtitle: "", paragraphs: [{ sentences: [{ en: "Ready." }] }] },
        anchorSentence: "Ready.",
        anchorParagraphText: "Ready.",
        questionText: "只回复：连接正常",
        mode: "auto",
        recentHistory: [],
      });
      const replyPreview = (ping?.spoken_reply || ping?.answer_markdown || "OK").slice(0, 40);
      const modeLabel = antigravityMode === "agy_cli" ? "Antigravity CLI" : "Antigravity Session";
      return `Antigravity Ultra 引擎连接成功！（通道: ${modeLabel} · 模型: ${s.antigravityModel || "flash"} · 免 API Key · 返回: ${replyPreview}）`;
    }
    ensureApiKey();
    const discovered = await discoverModels(true);
    let activeTts = s.ttsModel;
    if (discovered.ttsModels.length > 0 && !discovered.ttsModels.includes(activeTts)) {
      activeTts = discovered.ttsModels[0];
      saveSettings({ ttsModel: activeTts });
    }
    let activeText = s.parseModel;
    if (discovered.textModels.length > 0 && !discovered.textModels.includes(activeText)) {
      const preferred =
        discovered.textModels.find((m) => /flash/i.test(m)) || discovered.textModels[0];
      activeText = preferred;
      saveSettings({ parseModel: preferred, qaModel: preferred });
    }

    const textRes = await callGenerateContent(activeText, {
      contents: [{ role: "user", parts: [{ text: "Reply with OK." }] }],
      generationConfig: { maxOutputTokens: 16 },
    });
    const textReply = extractTextFromResponse(textRes) || "OK";

    // Also verify Gemini TTS audio generation!
    const ttsRes = await callGenerateContent(
      activeTts,
      {
        contents: [{ role: "user", parts: [{ text: "Hello from The Economist." }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: s.ttsVoice || "Kore" },
            },
          },
        },
      },
      { isTts: true }
    );
    const hasAudio = (ttsRes?.candidates?.[0]?.content?.parts || []).some((p) => p.inlineData?.data);
    if (!hasAudio) {
      throw new Error(`文本模型 (${activeText}) 可用，但语音模型 (${activeTts}) 未返回音频数据。`);
    }
    const finalSettings = getSettings();
    return `文本模型 (${activeText}: ${textReply}) 与语音模型 (${finalSettings.ttsModel}) 均测试成功！`;
  }

  // Scan Table of Contents from early PDF pages (any language)
  async function scanTableOfContents(inlineParts) {
    const s = ensureApiKey();
    const prompt = `You are inspecting pages from a multilingual PDF publication (magazine, book, journal, or paper — likely Table of Contents / Contents pages).
Auto-detect the primary BCP-47 language code ("lang", e.g. "en-GB", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN") and extract a clean JSON list of articles or chapters listed on these pages so the reader can pick which pages to parse.
If printed page numbers appear, return them accurately.`;

    const schema = {
      type: "OBJECT",
      properties: {
        issue_date_or_title: { type: "STRING" },
        lang: { type: "STRING" },
        items: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              section: { type: "STRING" },
              title: { type: "STRING" },
              printed_page: { type: "STRING" },
            },
            required: ["section", "title", "printed_page"],
          },
        },
      },
      required: ["items"],
    };

    const data = await callGenerateContent(s.parseModel, {
      contents: [{ role: "user", parts: [...inlineParts, { text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schema,
        temperature: 0.1,
      },
    });

    return JSON.parse(extractTextFromResponse(data));
  }

  // Parse multi-column PDF pages in any language into structured sentence-indexed articles
  // Function name retained for backward compatibility.
  async function parseEconomistPages(inlineParts, pageRangeLabel, options = {}) {
    const s = ensureApiKey();
    const systemPrompt = `You are an expert multilingual editorial typesetter and reading tutor. The PDF may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.) and may be a magazine, book, journal, or academic paper.
Carefully inspect the provided PDF page(s) (${pageRangeLabel}) and extract ALL editorial articles/sections in exact reading order:
1. Auto-detect each article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN", "it-IT", "pt-BR", "ru-RU").
2. Reconstruct multi-column layouts (2-column or 3-column) faithfully without scrambling columns or breaking hyphenated words across line wraps.
3. EXCLUDE full-page advertisements, running page headers/footers, page numbers, subscription promos, and isolated chart axis numbers. (Brief informative photo/chart captions may be omitted so the prose reads smoothly aloud.)
4. Preserve every sentence of the article body VERBATIM in its ORIGINAL language inside "en" (regardless of language). Do NOT translate, summarize, or skip body paragraphs!
5. Split each paragraph cleanly into individual sentences ("sentences"). For each sentence, provide:
   - "en": exact original source-language sentence from the document
   - "zh": fluent, accurate Chinese translation (or a concise plain-Chinese paraphrase/note if the source language is already Chinese)
6. Provide "category", 2-5 concise "tags", "summary_zh" (concise 2-3 sentence Chinese overview of background & core thesis), "difficulty" (integer 1 to 5 reading difficulty rating: 1=Beginner, 2=Elementary, 3=Intermediate, 4=Advanced, 5=Expert), "difficulty_reason" (concise Chinese rationale <= 22 chars), and 4-8 high-value "vocabulary" items ("phonetic" holds IPA, kana/furigana, romanization, or pinyin as appropriate; "meaning_zh" is the meaning in context; "economist_usage" explains grammar, style, or register nuance).`;

    const articleSchema = {
      type: "OBJECT",
      properties: {
        articles: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              lang: { type: "STRING", description: "BCP-47 language code e.g. en-GB, ja-JP, fr-FR, de-DE, es-ES, ko-KR, zh-CN" },
              category: { type: "STRING", description: "Section or broad category e.g. News & Magazines, Books & Essays, Academic & Papers, Tech & Engineering, Leaders, Business, Culture" },
              section: { type: "STRING", description: "Original publication section or chapter name" },
              title: { type: "STRING", description: "Main headline or heading of the article" },
              subtitle: { type: "STRING", description: "Rubric / sub-headline deck under the title, or empty string" },
              summary_zh: { type: "STRING", description: "2-3 sentence Chinese overview of background and core argument" },
              difficulty: { type: "INTEGER", description: "Reading difficulty rating from 1 (Beginner) to 5 (Expert)" },
              difficulty_reason: { type: "STRING", description: "Concise Chinese rationale (<= 22 chars) for the difficulty rating" },
              tags: {
                type: "ARRAY",
                items: { type: "STRING" },
                description: "2-5 concise topic tags for search and filtering",
              },
              paragraphs: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    sentences: {
                      type: "ARRAY",
                      items: {
                        type: "OBJECT",
                        properties: {
                          en: { type: "STRING" },
                          zh: { type: "STRING" },
                        },
                        required: ["en", "zh"],
                      },
                    },
                  },
                  required: ["sentences"],
                },
              },
              vocabulary: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    word: { type: "STRING" },
                    phonetic: { type: "STRING" },
                    meaning_zh: { type: "STRING" },
                    economist_usage: { type: "STRING" },
                  },
                  required: ["word", "phonetic", "meaning_zh", "economist_usage"],
                },
              },
            },
            required: ["lang", "category", "section", "title", "subtitle", "summary_zh", "difficulty", "difficulty_reason", "paragraphs", "vocabulary"],
          },
        },
      },
      required: ["articles"],
    };

    const data = await callGenerateContent(s.parseModel, {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [
        {
          role: "user",
          parts: [
            ...inlineParts,
            {
              text: `Parse all editorial articles/sections on PDF pages ${pageRangeLabel} into the required JSON schema. Keep every source-language sentence verbatim inside "en".`,
            },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: articleSchema,
        temperature: 0.15,
        maxOutputTokens: 32768,
      },
    }, { signal: options.signal || null });

    const rawText = extractTextFromResponse(data);
    const parsed = JSON.parse(rawText);
    return parsed.articles || [];
  }

  // Fast text-layer PDF page parser for Gemini API (zero image upload overhead)
  async function parseEconomistPagesText(pagesText, pageRangeLabel, options = {}) {
    const s = ensureApiKey();
    const systemPrompt = `You are an expert multilingual editorial typesetter and reading tutor. The extracted PDF text below (${pageRangeLabel}) may be in ANY language.
Extract ALL editorial articles/sections in exact reading order:
1. Auto-detect each article's BCP-47 language code into "lang".
2. Rejoin soft hyphenation and minor PDF line wraps without altering or skipping body sentences.
3. EXCLUDE advertisements, running headers/footers, page numbers, subscription promos, and isolated chart labels. If only cover/TOC/ads appear, return {"articles":[]}.
4. Preserve every sentence VERBATIM in its ORIGINAL language inside "en".
5. Provide fluent Chinese sentence translations in "zh", 2-3 sentence Chinese "summary_zh", "category", 2-5 "tags", "difficulty" (1-5), "difficulty_reason" (<=22 chars Chinese), and 4-7 key "vocabulary" items.`;

    const articleSchema = {
      type: "OBJECT",
      properties: {
        articles: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              lang: { type: "STRING" },
              category: { type: "STRING" },
              section: { type: "STRING" },
              title: { type: "STRING" },
              subtitle: { type: "STRING" },
              summary_zh: { type: "STRING" },
              difficulty: { type: "INTEGER" },
              difficulty_reason: { type: "STRING" },
              tags: { type: "ARRAY", items: { type: "STRING" } },
              paragraphs: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    sentences: {
                      type: "ARRAY",
                      items: {
                        type: "OBJECT",
                        properties: { en: { type: "STRING" }, zh: { type: "STRING" } },
                        required: ["en", "zh"],
                      },
                    },
                  },
                  required: ["sentences"],
                },
              },
              vocabulary: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    word: { type: "STRING" },
                    phonetic: { type: "STRING" },
                    meaning_zh: { type: "STRING" },
                    economist_usage: { type: "STRING" },
                  },
                  required: ["word", "phonetic", "meaning_zh", "economist_usage"],
                },
              },
            },
            required: ["lang", "category", "section", "title", "subtitle", "summary_zh", "difficulty", "difficulty_reason", "paragraphs", "vocabulary"],
          },
        },
      },
      required: ["articles"],
    };

    const data = await callGenerateContent(s.parseModel, {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [
        {
          role: "user",
          parts: [{ text: `Extracted PDF pages (${pageRangeLabel}):\n\n${pagesText}` }],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: articleSchema,
        temperature: 0.15,
        maxOutputTokens: 32768,
      },
    }, { signal: options.signal || null });
    const parsed = JSON.parse(extractTextFromResponse(data));
    return parsed.articles || [];
  }

  function warmAntigravityWorkers({ taskType = "parse_pdf_text", count = 2, fastParse = true } = {}) {
    if (!isUsingAntigravity()) return;
    const s = getSettings();
    fetch("/api/antigravity/warm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: s.antigravityModel || "flash",
        taskType,
        count,
        fastParse,
      }),
    }).catch(() => {});
  }

  async function parsePdfTextViaAntigravity({ pagesText, pageRangeLabel, fastParse = true, signal = null }) {
    const s = getSettings();
    const res = await runAntigravityJob(
      {
        taskType: "parse_pdf_text",
        model: s.antigravityModel || "flash",
        pagesText: pagesText || "",
        pageRangeLabel: pageRangeLabel || "",
        fastParse,
      },
      { signal }
    );
    return (res && res.articles) || [];
  }

  async function parsePdfViaAntigravity({ pdfName, pdfBase64, pages, pageRangeLabel, fastParse = true, signal = null }) {
    const s = getSettings();
    const res = await runAntigravityJob(
      {
        taskType: "parse_pdf",
        model: s.antigravityModel || "flash",
        pdfName: pdfName || "",
        pdfBase64: pdfBase64 || "",
        pages: pages || [],
        pageRangeLabel: pageRangeLabel || "",
        fastParse,
      },
      { signal }
    );
    return (res && res.articles) || [];
  }

  async function scanTocViaAntigravity({ pdfName, pdfBase64 }) {
    const s = getSettings();
    return runAntigravityJob({
      taskType: "scan_toc",
      model: s.antigravityModel || "flash",
      pdfName: pdfName || "",
      pdfBase64: pdfBase64 || "",
    });
  }

  // Parse raw plain text in any language pasted by user via Gemini or Antigravity
  async function parseRawTextArticle(rawText, customTitle = "", options = {}) {
    if (isUsingAntigravity()) {
      const s = getSettings();
      return runAntigravityJob(
        {
          taskType: "parse_text",
          model: s.antigravityModel || "flash",
          rawText,
          customTitle,
          fastParse: options.fastParse !== false,
        },
        { signal: options.signal || null }
      );
    }
    const s = ensureApiKey();
    const prompt = `You are a multilingual editorial parser and reading tutor. The article below may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.).
1. Auto-detect the BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN", "it-IT", "pt-BR", "ru-RU").
2. Structure the article verbatim into paragraphs and individual sentences. Put each original verbatim sentence into "en" (regardless of language). Do not alter, translate, summarize, or omit any source sentence in "en".
3. Put an accurate Chinese translation into "zh" (or a concise plain-Chinese paraphrase/note if the source is already Chinese).
4. Provide a fitting "category", 2-5 concise "tags", a concise Chinese overview ("summary_zh"), a reading difficulty rating ("difficulty": integer 1 to 5, where 1=Beginner, 2=Elementary, 3=Intermediate, 4=Advanced, 5=Expert) with a concise Chinese rationale ("difficulty_reason", <= 22 chars), and 5-8 key vocabulary/expression notes ("vocabulary", with "phonetic" containing IPA, kana/furigana, romanization, or pinyin as appropriate).

${customTitle ? "Title hint: " + customTitle + "\n\n" : ""}Article text:\n${rawText}`;

    const singleSchema = {
      type: "OBJECT",
      properties: {
        lang: { type: "STRING" },
        category: { type: "STRING" },
        section: { type: "STRING" },
        title: { type: "STRING" },
        subtitle: { type: "STRING" },
        summary_zh: { type: "STRING" },
        difficulty: { type: "INTEGER" },
        difficulty_reason: { type: "STRING" },
        tags: {
          type: "ARRAY",
          items: { type: "STRING" },
        },
        paragraphs: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              sentences: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    en: { type: "STRING" },
                    zh: { type: "STRING" },
                  },
                  required: ["en", "zh"],
                },
              },
            },
            required: ["sentences"],
          },
        },
        vocabulary: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              word: { type: "STRING" },
              phonetic: { type: "STRING" },
              meaning_zh: { type: "STRING" },
              economist_usage: { type: "STRING" },
            },
            required: ["word", "phonetic", "meaning_zh", "economist_usage"],
          },
        },
      },
      required: ["lang", "category", "section", "title", "subtitle", "summary_zh", "difficulty", "difficulty_reason", "paragraphs", "vocabulary"],
    };

    const data = await callGenerateContent(s.parseModel, {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: singleSchema,
        temperature: 0.15,
        maxOutputTokens: 16384,
      },
    }, { signal: options.signal || null });

    return JSON.parse(extractTextFromResponse(data));
  }

  // Evaluate 1-5 star reading difficulty for an existing article via Antigravity or Gemini API
  async function rateArticleDifficulty(article) {
    if (isUsingAntigravity()) {
      const s = getSettings();
      return runAntigravityJob({
        taskType: "rate_difficulty",
        model: s.antigravityModel || "flash",
        article,
      });
    }
    const s = ensureApiKey();
    const excerpt = (article.paragraphs || [])
      .flatMap((p) => (p.sentences || []).map((st) => st.en))
      .slice(0, 18)
      .join("\n");
    const prompt = `Rate the reading difficulty of this article on a 1 to 5 integer star scale (1=Beginner, 2=Elementary, 3=Intermediate, 4=Advanced, 5=Expert) and give a concise Chinese rationale (<= 22 chars) in "difficulty_reason".\n\nLanguage: ${article.lang || "en-GB"}\nSection: ${article.section || "General"}\nTitle: ${article.title || ""}\nExcerpt:\n${excerpt}`;
    const ratingSchema = {
      type: "OBJECT",
      properties: {
        difficulty: { type: "INTEGER" },
        difficulty_reason: { type: "STRING" },
      },
      required: ["difficulty", "difficulty_reason"],
    };
    const data = await callGenerateContent(s.qaModel, {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: ratingSchema,
        temperature: 0.15,
        maxOutputTokens: 512,
      },
    });
    return JSON.parse(extractTextFromResponse(data));
  }

  // Convert Base64 audio (raw L16 PCM or WAV) from Gemini TTS into a valid RIFF WAV Uint8Array
  function base64PcmOrWavToWavBytes(base64Data, mimeType = "audio/L16;rate=24000") {
    const binaryStr = atob(base64Data);
    const rawBytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      rawBytes[i] = binaryStr.charCodeAt(i);
    }

    // Check if already a RIFF WAV container
    if (
      rawBytes.length > 44 &&
      rawBytes[0] === 0x52 && // 'R'
      rawBytes[1] === 0x49 && // 'I'
      rawBytes[2] === 0x46 && // 'F'
      rawBytes[3] === 0x46    // 'F'
    ) {
      return rawBytes;
    }

    // Parse sample rate from mimeType if present (default 24000 Hz for Gemini TTS)
    let sampleRate = 24000;
    const rateMatch = /rate=(\d+)/i.exec(mimeType || "");
    if (rateMatch) {
      sampleRate = parseInt(rateMatch[1], 10) || 24000;
    }

    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const dataSize = rawBytes.length;
    const wavBuffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(wavBuffer);

    function writeAscii(offset, str) {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeAscii(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(8, "WAVE");
    writeAscii(12, "fmt ");
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true);  // AudioFormat = 1 (Linear PCM)
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeAscii(36, "data");
    view.setUint32(40, dataSize, true);

    const wavBytes = new Uint8Array(wavBuffer);
    wavBytes.set(rawBytes, 44);
    return wavBytes;
  }

  // Synthesize speech via Gemini Native TTS with memory + disk caching
  async function synthesizeSpeech(text, cacheKey = null, options = {}) {
    const s = ensureApiKey();
    const voice = options.voice || s.ttsVoice || "Kore";
    const effectiveKey = cacheKey ? `${cacheKey}_${voice}_${s.ttsAccentMode}` : null;

    if (effectiveKey && memoryAudioCache.has(effectiveKey)) {
      return memoryAudioCache.get(effectiveKey);
    }

    if (effectiveKey && inflightAudioPromises.has(effectiveKey)) {
      return inflightAudioPromises.get(effectiveKey);
    }

    const promise = (async () => {
      // 1. Check local disk cache on local backend server
      if (effectiveKey) {
        try {
          const cachedRes = await fetch(`/api/audio/${encodeURIComponent(effectiveKey)}`);
          if (cachedRes.ok) {
            const blob = await cachedRes.blob();
            const url = URL.createObjectURL(blob);
            memoryAudioCache.set(effectiveKey, url);
            return url;
          }
        } catch {
          // Ignore cache miss or network error
        }
      }

      // 2. Call Gemini Native TTS API (pure verbatim transcript for Gemini 3.8 TTS)
      const activeSettings = getSettings();
      const data = await callGenerateContent(
        activeSettings.ttsModel,
        {
          contents: [{ role: "user", parts: [{ text }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: voice,
                },
              },
            },
          },
        },
        { isTts: true }
      );

      const parts = data?.candidates?.[0]?.content?.parts || [];
      const audioPart = parts.find((p) => p.inlineData && p.inlineData.data);
      if (!audioPart) {
        throw new Error("Gemini TTS 未返回音频数据，请检查模型名称或配额。");
      }

      const wavBytes = base64PcmOrWavToWavBytes(
        audioPart.inlineData.data,
        audioPart.inlineData.mimeType || "audio/L16;rate=24000"
      );

      // 3. Persist WAV to local disk cache asynchronously
      if (effectiveKey) {
        fetch(`/api/audio/${encodeURIComponent(effectiveKey)}`, {
          method: "POST",
          headers: { "Content-Type": "audio/wav" },
          body: wavBytes,
        }).catch(() => {});
      }

      const blob = new Blob([wavBytes], { type: "audio/wav" });
      const blobUrl = URL.createObjectURL(blob);
      if (effectiveKey) {
        memoryAudioCache.set(effectiveKey, blobUrl);
      }
      return blobUrl;
    })();

    if (effectiveKey) {
      inflightAudioPromises.set(effectiveKey, promise);
      promise.finally(() => inflightAudioPromises.delete(effectiveKey));
    }

    return promise;
  }

  // Context-Aware Tutor Q&A: supports BOTH text questions (click sentence / selected phrase / typed question)
  // AND voice interruption questions (16kHz WAV base64 recorded from user's microphone)!
  async function askTutor({
    article,
    anchorSentence,
    anchorParagraphText,
    selectedText,
    questionText,
    audioWavBase64,
    mode = "auto", // "auto" | "grammar" | "meaning" | "vocab"
    recentHistory = [],
    onStreamDelta = null,
    signal = null,
  }) {
    if (isUsingAntigravity()) {
      const s = getSettings();
      return runAntigravityJob(
        {
          taskType: audioWavBase64 ? "ask_voice" : "ask",
          model: s.antigravityModel || "flash",
          article,
          anchorSentence,
          anchorParagraphText,
          selectedText,
          questionText,
          audioWavBase64,
          oralCoach: Boolean(audioWavBase64 && s.voiceOralCoach !== false),
          mode,
          recentHistory,
        },
        {
          signal,
          onStreamDelta: onStreamDelta
            ? (rawPartial) => {
                const md = extractPartialAnswerMarkdown(rawPartial);
                if (md) onStreamDelta(md);
              }
            : null,
        }
      );
    }
    const s = ensureApiKey();

    const artLang = article.lang || "en-GB";
    const baseLang = String(artLang).split(/[-_]/)[0].toLowerCase();
    const langGuide =
      baseLang === "ja"
        ? "日语精讲重点：标注汉字读音（假名/振假名）、拆解助词作用、动词/形容词活用、敬语/礼貌等级与句型连接，并给出 1-2 个自然仿写例句。"
        : baseLang === "ko"
        ? "韩语精讲重点：拆解谚文词形、助词、词尾活用、敬语等级与固定表达，并给出 1-2 个自然仿写例句。"
        : baseLang === "zh"
        ? "中文精讲重点：梳理核心论点与逻辑链、修辞手法、典故/术语与书面表达亮点，并给出 1-2 个同类仿写例句。"
        : `外语文章（语种 ${artLang}）精讲重点：先提炼主干结构 (S-V-O / 核心谓语)，再逐层拆解从句、非谓语、倒装、变位/格变化、时态语态与习语/双关，并给出 1-2 个地道仿写例句。`;

    const fullArticleText = (article.paragraphs || [])
      .map((p, idx) => `[Paragraph ${idx + 1}] ` + p.sentences.map((st) => st.en).join(" "))
      .join("\n\n");

    const systemInstruction = `你是一位精通多语种阅读、外刊学术写作与语法教学的资深双语精读导师（当前文章语种：${artLang}）。
学习者正在收听并精读下面这篇文章，并在阅读途中随时向你提问（可能是文字提问、划词提问，也可能是麦克风语音打断提问）。

【当前文章信息】
- 语种: ${artLang}
- 栏目: ${article.section || "General"}
- 标题: ${article.title}
- 导语: ${article.subtitle || ""}
- 全文内容:
${fullArticleText}

【学习者当前暂停/锚定的位置】
- 所在段落: ${anchorParagraphText || "(未指定特定段落)"}
- 当前正在听/点击的句子: ${anchorSentence || "(未指定特定句子)"}
${selectedText ? `- 学习者划选的局部词句: "${selectedText}"` : ""}

【语言适配指令】
${langGuide}

【回答要求】
请输出严格的 JSON，包含以下字段：
1. "user_question_transcript": 如果是语音提问，请准确转写用户刚才说了什么问题（中文、英文或文章原语种）；如果是文字提问，直接回填用户的文字问题。
2. "answer_markdown": 面向屏幕阅读的详尽精讲（支持清晰的分点 Markdown）：
   - 若涉及**语法/长难句**：按上方语言适配指令拆解，并给出 1-2 个地道仿写例句；
   - 若涉及**词汇/短语**：给出读音/词形变化、语境精准含义、本义 vs 引申义/隐喻、常见搭配；
   - 若涉及**内容/背景**：结合上下文通俗讲清作者的逻辑链条、言外之意或现实背景。
3. "spoken_reply": 面向语音播报的口语化简明讲解（100~200字左右，亲切自然，不要包含星号/井号等 Markdown 符号，适合直接朗读）。
4. "speaking_feedback": (仅当本次为语音提问且开启口语纠错时填写，文字提问填 null) 作为母语口语教练诊断学习者刚才那段语音的口语表达与发音：{ "feedback_type": "correction | praise | target_lang_demo", "native_expression": "用文章原语种 ${artLang} 改写的最地道母语口语说法", "grammar_and_wording": "简体中文：指出刚才口语中的语法、时态、介词/冠词搭配或中式表达问题（若全用中文提问，则点拨上方地道外语说法的核心句型）", "pronunciation_and_delivery": "简体中文：基于真实音频听感指出单词重音、发音饱满度、尾音、连读或语调建议（若全用中文提问，则提示跟读上方外语说法的重音连读要点）" }。
5. "key_takeaway": (可选) 如果本次提问非常适合收入生词本或长难句卡片，提取一个核心词条对象 { "word": "核心词或句型", "meaning_zh": "精炼释义与用法要点", "source_sentence": "对应的原文原句" }；若无需收录可填 null。`;

    const responseSchema = {
      type: "OBJECT",
      properties: {
        user_question_transcript: { type: "STRING" },
        answer_markdown: { type: "STRING" },
        spoken_reply: { type: "STRING" },
        speaking_feedback: {
          type: "OBJECT",
          nullable: true,
          properties: {
            feedback_type: { type: "STRING" },
            native_expression: { type: "STRING" },
            grammar_and_wording: { type: "STRING" },
            pronunciation_and_delivery: { type: "STRING" },
          },
        },
        key_takeaway: {
          type: "OBJECT",
          nullable: true,
          properties: {
            word: { type: "STRING" },
            meaning_zh: { type: "STRING" },
            source_sentence: { type: "STRING" },
          },
        },
      },
      required: ["user_question_transcript", "answer_markdown", "spoken_reply"],
    };

    const contents = [];

    // Include up to last 6 turns of Q&A history for multi-turn follow-up questions
    const trimmedHistory = recentHistory.slice(-6);
    for (const turn of trimmedHistory) {
      contents.push({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: turn.text }],
      });
    }

    const userParts = [];
    if (audioWavBase64) {
      const wantOralCoach = s.voiceOralCoach !== false;
      userParts.push({
        inlineData: {
          mimeType: "audio/wav",
          data: audioWavBase64,
        },
      });
      userParts.push({
        text: wantOralCoach
          ? `学习者刚刚按下了「语音对话提问」并录制了上面这段语音。请：1) 逐字准确转写学习者原话填入 user_question_transcript（保留原话中的口语语法瑕疵以便对比）；2) 仔细倾听录音，在 speaking_feedback 中诊断其口语语法用词与真实发音语调问题，并给出最地道的 ${artLang} 母语口语说法（若学习者全用中文提问，则将 speaking_feedback.feedback_type 设为 target_lang_demo，给出这句提问的地道 ${artLang} 口语表达及发音要点；若有口语纠偏，请在 spoken_reply 开头用一句温和自然的话先顺带点拨一下）；3) 结合全文与当前锚定句子 "${anchorSentence || ""}" 详尽回答文章问题。`
          : `学习者刚刚按下了「语音打断提问」并录制了上面这段语音。请先识别学习者问了什么（填入 user_question_transcript），然后结合当前锚定句子 "${anchorSentence || ""}"（语种 ${artLang}）给出详尽文字解析与口语化语音答复（speaking_feedback 填 null）。`,
      });
    } else {
      let directive = questionText || "请详细解析这句话的语法结构、核心词汇和句意。";
      if (mode === "grammar" && !questionText) {
        directive = `请重点拆解${selectedText ? `划选部分 "${selectedText}" 在句中的语法功能，以及` : ""}当前句子的语法结构、核心成分与表达亮点（语种 ${artLang}）。`;
      } else if (mode === "meaning" && !questionText) {
        directive = `请结合上下文解释这句话的深层含义、背景逻辑以及作者的态度。`;
      } else if (mode === "vocab" && !questionText) {
        directive = `请精讲 "${selectedText || anchorSentence}" 中的核心地道词汇、读音/词形变化与常见搭配，并给仿写例句。`;
      }
      userParts.push({ text: directive });
    }

    contents.push({ role: "user", parts: userParts });

    const data = await callGenerateContent(
      s.qaModel,
      {
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents,
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema,
          temperature: 0.25,
          maxOutputTokens: 8192,
        },
      },
      { signal }
    );

    return JSON.parse(extractTextFromResponse(data));
  }

  // Evaluate learner's recorded shadowing pronunciation against a target sentence
  async function evaluatePronunciation({ targetSentence, lang = "en-GB", audioWavBase64 }) {
    if (isUsingAntigravity()) {
      const s = getSettings();
      return runAntigravityJob({
        taskType: "eval_pronunciation",
        model: s.antigravityModel || "flash",
        targetSentence,
        lang,
        audioWavBase64,
      });
    }
    const s = ensureApiKey();
    const prompt = `You are a native-level multilingual pronunciation and prosody coach (target language: ${lang}).
Listen carefully to the learner's recorded shadowing audio and compare it against the target sentence below:

Target sentence (${lang}):
"${targetSentence}"

Evaluate:
1. "overall_score": integer 1 to 5 stars
2. "accuracy_pct": integer 0 to 100
3. "transcript_heard": what the learner actually said in the recording
4. "prosody_feedback_zh": concise Chinese coaching on rhythm, word stress, linking/liaison, pitch accent, or intonation
5. "word_tips": array of up to 4 specific words/phrases needing improvement (empty array if pronunciation was spot-on)
6. "encouragement_zh": warm 1-sentence Chinese encouragement`;

    const schema = {
      type: "OBJECT",
      properties: {
        overall_score: { type: "INTEGER" },
        accuracy_pct: { type: "INTEGER" },
        transcript_heard: { type: "STRING" },
        prosody_feedback_zh: { type: "STRING" },
        word_tips: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              word: { type: "STRING" },
              issue_zh: { type: "STRING" },
              tip_zh: { type: "STRING" },
            },
            required: ["word", "issue_zh", "tip_zh"],
          },
        },
        encouragement_zh: { type: "STRING" },
      },
      required: ["overall_score", "accuracy_pct", "transcript_heard", "prosody_feedback_zh", "word_tips", "encouragement_zh"],
    };

    const data = await callGenerateContent(s.qaModel, {
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { mimeType: "audio/wav", data: audioWavBase64 } },
            { text: prompt },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schema,
        temperature: 0.2,
        maxOutputTokens: 2048,
      },
    });

    return JSON.parse(extractTextFromResponse(data));
  }

  // Generate 3 active-recall multiple-choice comprehension questions for an article
  async function generateArticleQuiz(article) {
    if (isUsingAntigravity()) {
      const s = getSettings();
      return runAntigravityJob({
        taskType: "generate_quiz",
        model: s.antigravityModel || "flash",
        article,
      });
    }
    const s = ensureApiKey();
    const artLang = article.lang || "en-GB";
    const fullText = (article.paragraphs || [])
      .map((p) => (p.sentences || []).map((st) => st.en).join(" "))
      .join("\n\n");
    const prompt = `You are an active-recall reading comprehension designer. Create 3 insightful multiple-choice questions (4 options each, 0-based "answer_index") for the article below (language: ${artLang}):
- Question 1: Core thesis / main argument
- Question 2: Implicit logic, author's tone, or cause-and-effect detail
- Question 3: Contextual meaning of a key phrase or syntactic nuance from the text

Write questions, options, and explanations clearly in Chinese (quoting target-language phrases where helpful).

Article Title: ${article.title || ""}
Article Text:
${fullText}`;

    const quizSchema = {
      type: "OBJECT",
      properties: {
        questions: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              question_zh: { type: "STRING" },
              options: { type: "ARRAY", items: { type: "STRING" } },
              answer_index: { type: "INTEGER" },
              explanation_zh: { type: "STRING" },
            },
            required: ["question_zh", "options", "answer_index", "explanation_zh"],
          },
        },
      },
      required: ["questions"],
    };

    const data = await callGenerateContent(s.qaModel, {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: quizSchema,
        temperature: 0.25,
        maxOutputTokens: 4096,
      },
    });

    return JSON.parse(extractTextFromResponse(data));
  }

  // Grade learner's active sentence-making practice using target vocabulary
  async function gradeSentenceWriting({ articleTitle = "", lang = "en-GB", targetWords = [], userSentences = "" }) {
    if (isUsingAntigravity()) {
      const s = getSettings();
      return runAntigravityJob({
        taskType: "grade_writing",
        model: s.antigravityModel || "flash",
        articleTitle,
        lang,
        targetWords,
        userSentences,
      });
    }
    const s = ensureApiKey();
    const prompt = `You are a native-level writing tutor for language ${lang}. The learner just studied the article "${articleTitle}" and wrote the following practice sentence(s) attempting to use target expressions [${targetWords.join(", ")}]:

Learner's writing:
"${userSentences}"

Evaluate grammar, collocation accuracy, register, and target-word usage:
1. "score": integer 1 to 5 stars
2. "corrected_text": grammatically corrected version in ${lang} (preserving the learner's intended meaning)
3. "native_polish": an elevated, idiomatic editorial-grade rewrite in ${lang}
4. "feedback_markdown": concise Chinese Markdown explanation of strengths, corrections, and why the polished version sounds more idiomatic`;

    const gradeSchema = {
      type: "OBJECT",
      properties: {
        score: { type: "INTEGER" },
        corrected_text: { type: "STRING" },
        native_polish: { type: "STRING" },
        feedback_markdown: { type: "STRING" },
      },
      required: ["score", "corrected_text", "native_polish", "feedback_markdown"],
    };

    const data = await callGenerateContent(s.qaModel, {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: gradeSchema,
        temperature: 0.25,
        maxOutputTokens: 4096,
      },
    });

    return JSON.parse(extractTextFromResponse(data));
  }

  // Fast inline contextual word card lookup with local persistent cache (P0 #1)
  const WORD_CARD_CACHE_KEY = "ai_reader_word_card_cache_v1";

  function readWordCardCache() {
    try {
      return JSON.parse(localStorage.getItem(WORD_CARD_CACHE_KEY) || "{}") || {};
    } catch {
      return {};
    }
  }

  function writeWordCardCache(cacheKey, entry) {
    try {
      const map = readWordCardCache();
      map[cacheKey] = { ...entry, cachedAt: Date.now() };
      const keys = Object.keys(map);
      if (keys.length > 300) {
        keys
          .sort((a, b) => (map[a]?.cachedAt || 0) - (map[b]?.cachedAt || 0))
          .slice(0, keys.length - 300)
          .forEach((k) => delete map[k]);
      }
      localStorage.setItem(WORD_CARD_CACHE_KEY, JSON.stringify(map));
    } catch {
      // Ignore storage quota errors
    }
  }

  async function lookupWordCard({ word, sentence = "", lang = "en-GB" }) {
    const cleanWord = String(word || "").trim();
    if (!cleanWord) throw new Error("未选择要查询的词汇");
    const cacheKey = `${String(lang || "en-GB").toLowerCase()}::${cleanWord.toLowerCase()}::${String(
      sentence || ""
    )
      .trim()
      .slice(0, 48)
      .toLowerCase()}`;
    const cached = readWordCardCache()[cacheKey];
    if (cached && cached.meaning_zh) {
      return cached;
    }

    let result;
    if (isUsingAntigravity()) {
      const s = getSettings();
      result = await runAntigravityJob(
        {
          taskType: "lookup_word",
          model: s.antigravityModel || "flash",
          word: cleanWord,
          sentence,
          lang,
        },
        { pollIntervalMs: 220 }
      );
    } else {
      const s = ensureApiKey();
      const prompt = `You are an instant multilingual contextual dictionary (source language: ${lang}).
Explain the target word or phrase strictly according to its exact role in the context sentence below:

Target word/phrase: "${cleanWord}"
Context sentence (${lang}): "${sentence}"

Return concise fields:
1. "word": exact target word/phrase
2. "lemma": dictionary base/lemma form (e.g. "vulnerability" for "vulnerabilities", "run" for "running")
3. "phonetic": IPA, kana/furigana, romanization, or pinyin
4. "pos": brief part of speech (e.g. "n.", "v.", "adj.", "phrase")
5. "meaning_zh": crisp Chinese meaning in THIS exact context (<= 36 chars)
6. "nuance_zh": 1-sentence Chinese note on collocation, register, or literal vs figurative nuance (<= 65 chars)`;

      const wordSchema = {
        type: "OBJECT",
        properties: {
          word: { type: "STRING" },
          lemma: { type: "STRING" },
          phonetic: { type: "STRING" },
          pos: { type: "STRING" },
          meaning_zh: { type: "STRING" },
          nuance_zh: { type: "STRING" },
        },
        required: ["word", "lemma", "phonetic", "pos", "meaning_zh", "nuance_zh"],
      };

      const data = await callGenerateContent(s.qaModel, {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: wordSchema,
          temperature: 0.15,
          maxOutputTokens: 512,
        },
      });
      result = JSON.parse(extractTextFromResponse(data));
    }

    if (result && result.meaning_zh) {
      writeWordCardCache(cacheKey, result);
    }
    return result;
  }

  return {
    getSettings,
    saveSettings,
    checkAntigravityStatus,
    getAntigravityMode,
    isUsingAntigravity,
    testConnection,
    scanTableOfContents,
    scanTocViaAntigravity,
    warmAntigravityWorkers,
    cancelAntigravityJob,
    parseEconomistPages,
    parseEconomistPagesText,
    parsePdfViaAntigravity,
    parsePdfTextViaAntigravity,
    parseRawTextArticle,
    rateArticleDifficulty,
    synthesizeSpeech,
    askTutor,
    evaluatePronunciation,
    generateArticleQuiz,
    gradeSentenceWriting,
    lookupWordCard,
  };
})();
