// Streaming AI Grammar Tutor, Voice Barge-In Oral Coaching, Shadowing Studio & Post-Reading Practice

import { state, el, SILENT_STUDY_MODES } from "./state.js";
import {
  showToast,
  escapeHtml,
  renderSimpleMarkdown,
  openModal,
  requireApiKeyOrOpenSettings,
  saveArticleToDisk,
  normalizeArticleRecord,
} from "./utils.js";
import { renderArticleShelf } from "./bookshelf.js";
import { addVocabEntry } from "./vocab-srs.js";
import {
  jumpToSentenceAndFlash,
  stopAllPlayback,
  pauseForInterruption,
  playSentenceAt,
  speakSnippet,
  unlockAudioElements,
} from "./reader-audio.js";
// Tutor Chat & Voice Interruption Q&A
export function renderChatHistory() {
  el.chatMessages.innerHTML = "";
  const history = state.currentArticle?.chatHistory || [];
  if (history.length === 0) {
    el.chatMessages.innerHTML = `
      <div class="chat-empty">
        👋 听读过程中遇到任何<strong>长难句倒装、熟词僻义、双关修辞或文章观点</strong>问题：<br/><br/>
        1️⃣ 直接点击句子 + 上方快捷标签；<br/>
        2️⃣ 双击单词速查词卡，或划选词组弹出浮窗提问；<br/>
        3️⃣ 按下方 <strong>🎙️ 语音对话 (Alt+V)</strong> 开口聊文章（支持直接用外语表达，自动纠正口语语法与发音）！
      </div>
    `;
    return;
  }

  history.forEach((msg, idx) => {
    const div = document.createElement("div");
    if (msg.role === "user") {
      div.className = "msg-bubble msg-user";
      let resolvedJumpIdx =
        typeof msg.anchorSentenceIdx === "number" && msg.anchorSentenceIdx >= 0 ? msg.anchorSentenceIdx : -1;
      if (resolvedJumpIdx < 0 && msg.anchorLabel) {
        const m = /#(\d+)/.exec(String(msg.anchorLabel));
        if (m) resolvedJumpIdx = Math.max(0, parseInt(m[1], 10) - 1);
      }
      const anchorHtml = msg.anchorLabel
        ? resolvedJumpIdx >= 0
          ? `<button type="button" class="msg-anchor-jump" data-jump-sent="${resolvedJumpIdx}" title="点击定位并高亮原文第 #${
              resolvedJumpIdx + 1
            } 句">📍 ${escapeHtml(msg.anchorLabel)} ↗</button>`
          : `<div class="msg-user-meta">${escapeHtml(msg.anchorLabel)}</div>`
        : "";
      div.innerHTML = `
        ${anchorHtml}
        <div>${escapeHtml(msg.text)}</div>
      `;
    } else {
      div.className = "msg-bubble msg-assistant";
      const fb = msg.speakingFeedback;
      const hasOralCard = fb && typeof fb === "object" && String(fb.native_expression || "").trim().length > 0;
      let oralCardHtml = "";
      if (hasOralCard) {
        const fbType = String(fb.feedback_type || "correction");
        const badgeTitle =
          fbType === "praise"
            ? "🌟 口语表达很地道 · 母语级进阶参考"
            : fbType === "target_lang_demo"
            ? "💡 这句话用地道外语可以这样说"
            : "🗣️ 口语教练 · 语法用词与发音纠偏";
        const badgeCls = fbType === "praise" ? "oral-coach-badge is-praise" : "oral-coach-badge";
        oralCardHtml = `
          <div class="oral-coach-card">
            <div class="oral-coach-head">
              <span class="${badgeCls}">${badgeTitle}</span>
              <div class="oral-coach-actions">
                <button type="button" class="btn-mini" data-speak-oral-idx="${idx}" title="收听母语级地道口语示范">🔊 听示范</button>
                <button type="button" class="btn-mini" data-save-oral-idx="${idx}" title="将这句地道口语表达存入生词本">⭐ 存句型</button>
              </div>
            </div>
            <div class="oral-native-box">${escapeHtml(fb.native_expression)}</div>
            ${
              fb.grammar_and_wording
                ? `<div class="oral-coach-point"><strong>✏️ 语法与用词：</strong>${escapeHtml(
                    fb.grammar_and_wording
                  )}</div>`
                : ""
            }
            ${
              fb.pronunciation_and_delivery
                ? `<div class="oral-coach-point"><strong>🎙️ 发音与语调：</strong>${escapeHtml(
                    fb.pronunciation_and_delivery
                  )}</div>`
                : ""
            }
          </div>
        `;
      }
      div.innerHTML = `
        ${oralCardHtml}
        <div class="msg-markdown">${renderSimpleMarkdown(msg.markdown || msg.text)}</div>
        <div class="msg-actions">
          ${
            msg.spokenReply
              ? `<button class="btn-mini" data-replay-idx="${idx}">🔊 语音讲给我听</button>`
              : ""
          }
          ${
            msg.keyTakeaway && msg.keyTakeaway.word
              ? `<button class="btn-mini" data-takeaway-idx="${idx}">⭐ 收藏「${escapeHtml(
                  msg.keyTakeaway.word.slice(0, 22)
                )}」</button>`
              : ""
          }
        </div>
      `;
    }
    el.chatMessages.appendChild(div);
  });

  el.chatMessages.querySelectorAll("[data-jump-sent]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetIdx = parseInt(btn.getAttribute("data-jump-sent"), 10);
      if (!Number.isNaN(targetIdx)) jumpToSentenceAndFlash(targetIdx);
    });
  });

  el.chatMessages.querySelectorAll("[data-speak-oral-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const msg = state.currentArticle.chatHistory[parseInt(btn.getAttribute("data-speak-oral-idx"), 10)];
      const expr = msg?.speakingFeedback?.native_expression;
      if (expr) speakSnippet(expr, false, btn);
    });
  });

  el.chatMessages.querySelectorAll("[data-save-oral-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const msg = state.currentArticle.chatHistory[parseInt(btn.getAttribute("data-save-oral-idx"), 10)];
      const fb = msg?.speakingFeedback;
      if (fb?.native_expression) {
        addVocabEntry({
          word: fb.native_expression,
          meaning_zh: fb.grammar_and_wording || "地道口语表达示范",
          source_sentence: fb.native_expression,
          article_title: state.currentArticle?.title || "",
        });
      }
    });
  });

  el.chatMessages.querySelectorAll("[data-replay-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const msg = state.currentArticle.chatHistory[parseInt(btn.getAttribute("data-replay-idx"), 10)];
      if (msg?.spokenReply) speakSnippet(msg.spokenReply, true, btn);
    });
  });

  el.chatMessages.querySelectorAll("[data-takeaway-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const msg = state.currentArticle.chatHistory[parseInt(btn.getAttribute("data-takeaway-idx"), 10)];
      if (msg?.keyTakeaway) {
        addVocabEntry({
          word: msg.keyTakeaway.word,
          meaning_zh: msg.keyTakeaway.meaning_zh,
          source_sentence: msg.keyTakeaway.source_sentence || state.flatSentences[state.currentSentenceIdx]?.en || "",
          article_title: state.currentArticle?.title || "",
        });
      }
    });
  });

  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
}

export async function submitTutorQuestion({
  questionText = "",
  audioWavBase64 = null,
  mode = "auto",
  autoSpeak = null,
}) {
  if (!requireApiKeyOrOpenSettings()) return;
  if (!state.currentArticle) return;

  pauseForInterruption();

  if (state.activeTutorAbortCtrl) {
    state.activeTutorAbortCtrl.abort();
    state.activeTutorAbortCtrl = null;
  }

  const askedSentenceIdx = state.currentSentenceIdx;
  const anchorSentObj = state.flatSentences[askedSentenceIdx] || null;
  const anchorLabel = anchorSentObj
    ? `针对第 #${askedSentenceIdx + 1} 句${state.selectedPhrase ? ` · "${state.selectedPhrase.slice(0, 24)}"` : ""}`
    : "";

  // Optimistic placeholder message
  const loadingBubble = document.createElement("div");
  loadingBubble.className = "msg-bubble msg-assistant";
  loadingBubble.textContent = audioWavBase64
    ? "🎧 Gemini 正在倾听你的口语发音、诊断语法表达并结合全文构思回答…"
    : "🧠 Gemini 外教正在拆解句子结构与背景…";
  const emptyHint = el.chatMessages.querySelector(".chat-empty");
  if (emptyHint) emptyHint.remove();
  el.chatMessages.appendChild(loadingBubble);
  state.tutorStreamAutoFollow = true;
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;

  const abortCtrl = new AbortController();
  state.activeTutorAbortCtrl = abortCtrl;
  let latestStreamedMarkdown = "";
  el.btnSendQuestion.disabled = false;
  el.btnSendQuestion.classList.add("is-stopping");
  el.btnSendQuestion.textContent = "⏹ 停止";
  el.btnSendQuestion.title = "点击随时停止本次外教生成";

  try {
    const result = await window.GeminiService.askTutor({
      article: state.currentArticle,
      anchorSentence: anchorSentObj?.en || "",
      anchorParagraphText: anchorSentObj?.paragraphText || "",
      selectedText: state.selectedPhrase,
      questionText,
      audioWavBase64,
      mode,
      recentHistory: state.currentArticle.chatHistory,
      signal: abortCtrl.signal,
      onStreamDelta: (partialMarkdown) => {
        latestStreamedMarkdown = partialMarkdown;
        loadingBubble.innerHTML = `<div class="msg-markdown">${renderSimpleMarkdown(
          partialMarkdown
        )}<span class="stream-cursor"></span></div>`;
        if (state.tutorStreamAutoFollow) {
          el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
        }
      },
    });

    const displayUserQ = audioWavBase64
      ? `🎙️ ${result.user_question_transcript || "（语音提问）"}`
      : questionText || result.user_question_transcript;

    state.currentArticle.chatHistory.push({
      role: "user",
      text: displayUserQ,
      anchorLabel,
      anchorSentenceIdx: askedSentenceIdx,
    });

    state.currentArticle.chatHistory.push({
      role: "assistant",
      text: result.answer_markdown,
      markdown: result.answer_markdown,
      spokenReply: result.spoken_reply,
      speakingFeedback: result.speaking_feedback || null,
      keyTakeaway: result.key_takeaway || null,
    });

    await saveArticleToDisk(state.currentArticle);
    const keepBottom = state.tutorStreamAutoFollow;
    const savedScrollTop = el.chatMessages.scrollTop;
    renderChatHistory();
    if (!keepBottom) {
      el.chatMessages.scrollTop = savedScrollTop;
    }

    const settings = window.GeminiService.getSettings();
    const shouldAutoSpeak =
      autoSpeak !== null ? Boolean(autoSpeak) : !SILENT_STUDY_MODES.has(mode);
    if (shouldAutoSpeak && settings.autoSpeakReply && result.spoken_reply) {
      speakSnippet(result.spoken_reply, true);
    }
  } catch (err) {
    if (err && err.name === "AbortError") {
      if (latestStreamedMarkdown.trim()) {
        const stoppedMd = `${latestStreamedMarkdown.trim()}\n\n*（已手动停止继续生成）*`;
        state.currentArticle.chatHistory.push({
          role: "user",
          text: questionText || "（语音提问）",
          anchorLabel,
          anchorSentenceIdx: askedSentenceIdx,
        });
        state.currentArticle.chatHistory.push({
          role: "assistant",
          text: stoppedMd,
          markdown: stoppedMd,
          spokenReply: "",
          keyTakeaway: null,
        });
        await saveArticleToDisk(state.currentArticle);
        const savedTop = el.chatMessages.scrollTop;
        renderChatHistory();
        if (!state.tutorStreamAutoFollow) el.chatMessages.scrollTop = savedTop;
      } else {
        loadingBubble.remove();
      }
      showToast("⏹ 已停止外教生成", 2200);
    } else {
      loadingBubble.remove();
      showToast(err.message);
    }
  } finally {
    if (state.activeTutorAbortCtrl === abortCtrl) {
      state.activeTutorAbortCtrl = null;
      el.btnSendQuestion.disabled = false;
      el.btnSendQuestion.classList.remove("is-stopping");
      el.btnSendQuestion.textContent = "发送";
      el.btnSendQuestion.title = "发送提问 (Enter)";
    }
  }
}

// Voice Interruption Button & Shortcut (Alt+V)
export async function toggleVoiceInterruption() {
  if (!requireApiKeyOrOpenSettings()) return;

  if (!window.VoiceRecorder.getIsRecording()) {
    pauseForInterruption();
    try {
      await window.VoiceRecorder.startRecording((level) => {
        el.meterFill.style.width = `${Math.max(8, Math.round(level * 100))}%`;
      });
      el.btnVoiceInterrupt.classList.add("recording");
      el.voiceBtnIcon.textContent = "⏹";
      el.recordingBar.classList.remove("hidden");
    } catch (err) {
      showToast(err.message);
    }
  } else {
    el.btnVoiceInterrupt.classList.remove("recording");
    el.voiceBtnIcon.textContent = "🎙️";
    el.recordingBar.classList.add("hidden");

    try {
      const wavResult = await window.VoiceRecorder.stopRecording();
      if (wavResult && wavResult.base64) {
        await submitTutorQuestion({ audioWavBase64: wavResult.base64 });
      }
    } catch (err) {
      showToast(err.message);
    }
  }
}

export function cancelVoiceRecording() {
  window.VoiceRecorder.cancelRecording();
  el.btnVoiceInterrupt.classList.remove("recording");
  el.voiceBtnIcon.textContent = "🎙️";
  el.recordingBar.classList.add("hidden");
  showToast("已取消本次录音");
}

// P1 #5: AI Shadowing & Pronunciation Studio
export function resetShadowingRecordingState() {
  if (state.isShadowRecording && window.VoiceRecorder.getIsRecording()) {
    window.VoiceRecorder.cancelRecording();
  }
  state.isShadowRecording = false;
  if (state.lastShadowBlobUrl) {
    URL.revokeObjectURL(state.lastShadowBlobUrl);
    state.lastShadowBlobUrl = "";
  }
  state.lastShadowWavBase64 = "";
  if (el.btnShadowRecord) {
    el.btnShadowRecord.classList.remove("recording");
    el.btnShadowRecord.textContent = "🎙️ 开始跟读";
  }
  if (el.btnShadowPlayMine) el.btnShadowPlayMine.disabled = true;
  if (el.btnShadowAiEval) el.btnShadowAiEval.disabled = true;
  if (el.shadowEvalResult) {
    el.shadowEvalResult.innerHTML = "";
    el.shadowEvalResult.classList.add("hidden");
  }
  if (el.shadowStatusHint) {
    el.shadowStatusHint.textContent =
      "点击「开始跟读」朗读上方锚定句，录完可对比原音并由 AI 逐词纠音打分";
  }
}

export async function toggleShadowRecording() {
  if (!state.currentArticle || !state.flatSentences[state.currentSentenceIdx]) return;
  if (!state.isShadowRecording) {
    if (window.VoiceRecorder.getIsRecording()) {
      cancelVoiceRecording();
    }
    stopAllPlayback();
    try {
      await window.VoiceRecorder.startRecording();
      state.isShadowRecording = true;
      el.btnShadowRecord?.classList.add("recording");
      if (el.btnShadowRecord) el.btnShadowRecord.textContent = "⏹ 停止录音";
      if (el.shadowStatusHint) {
        el.shadowStatusHint.textContent = "🎙️ 正在录制你的跟读… 读完请再点一次「⏹ 停止录音」";
      }
    } catch (err) {
      showToast(err.message);
    }
  } else {
    state.isShadowRecording = false;
    el.btnShadowRecord?.classList.remove("recording");
    if (el.btnShadowRecord) el.btnShadowRecord.textContent = "🎙️ 重新跟读";
    try {
      const wavRes = await window.VoiceRecorder.stopRecording();
      if (!wavRes || !wavRes.base64) {
        throw new Error("未采集到有效语音，请重试");
      }
      state.lastShadowWavBase64 = wavRes.base64;
      if (state.lastShadowBlobUrl) URL.revokeObjectURL(state.lastShadowBlobUrl);
      const bin = atob(wavRes.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      state.lastShadowBlobUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      if (el.btnShadowPlayMine) el.btnShadowPlayMine.disabled = false;
      if (el.btnShadowAiEval) el.btnShadowAiEval.disabled = false;
      if (el.shadowStatusHint) {
        el.shadowStatusHint.textContent = `✅ 跟读录音已就绪（${(wavRes.durationSec || 0).toFixed(
          1
        )}s）！可点击「🗣️ 我的录音」对比或点「✨ AI 纠音评分」`;
      }
    } catch (err) {
      showToast(err.message);
    }
  }
}

export async function runShadowPronunciationEval() {
  if (!requireApiKeyOrOpenSettings()) return;
  const sent = state.flatSentences[state.currentSentenceIdx];
  if (!sent || !state.lastShadowWavBase64) {
    showToast("请先录制当前锚定句的跟读音频");
    return;
  }
  if (el.btnShadowAiEval) el.btnShadowAiEval.disabled = true;
  if (el.shadowEvalResult) {
    el.shadowEvalResult.classList.remove("hidden");
    el.shadowEvalResult.textContent = "🎧 AI 语音教练正在逐词对比发音、重音与连读节奏…";
  }
  try {
    const ev = await window.GeminiService.evaluatePronunciation({
      targetSentence: sent.en,
      lang: state.currentArticle?.lang || "en-GB",
      audioWavBase64: state.lastShadowWavBase64,
    });
    const score = Math.max(1, Math.min(5, Math.round(Number(ev?.overall_score) || 4)));
    const stars = "★".repeat(score) + "☆".repeat(5 - score);
    const acc = Math.max(0, Math.min(100, Math.round(Number(ev?.accuracy_pct) || 85)));
    const tipsHtml = Array.isArray(ev?.word_tips) && ev.word_tips.length
      ? ev.word_tips
          .map(
            (t) =>
              `<div class="shadow-tip-item"><strong>🔹 ${escapeHtml(t.word)}</strong>：${escapeHtml(
                t.issue_zh
              )} → <em>${escapeHtml(t.tip_zh)}</em></div>`
          )
          .join("")
      : `<div class="shadow-tip-item">✅ 单词吐字清晰准确，未发现明显发音偏差！</div>`;

    el.shadowEvalResult.innerHTML = `
      <div class="shadow-score-row">
        <span class="shadow-stars">${stars} (${score}/5)</span>
        <span>准确度 <strong>${acc}%</strong></span>
      </div>
      ${ev?.transcript_heard ? `<div><strong>👂 识别到的朗读：</strong><em>${escapeHtml(ev.transcript_heard)}</em></div>` : ""}
      ${ev?.prosody_feedback_zh ? `<div style="margin-top:4px;"><strong>🎵 语调与节奏建议：</strong>${escapeHtml(ev.prosody_feedback_zh)}</div>` : ""}
      ${tipsHtml}
      ${ev?.encouragement_zh ? `<div class="muted-small" style="margin-top:6px;">💬 ${escapeHtml(ev.encouragement_zh)}</div>` : ""}
    `;
  } catch (err) {
    if (el.shadowEvalResult) {
      el.shadowEvalResult.textContent = "❌ 评测失败: " + err.message;
    }
    showToast(err.message);
  } finally {
    if (el.btnShadowAiEval && state.lastShadowWavBase64) el.btnShadowAiEval.disabled = false;
  }
}

// P2 #8: Post-Reading Active Output Loop (Comprehension Quiz + Sentence Writing Grading)
export function switchPracticeTab(tabName) {
  const active = tabName === "writing" ? "writing" : "quiz";
  document.querySelectorAll("[data-practice-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-practice-tab") === active);
  });
  document.getElementById("practiceTabQuiz")?.classList.toggle("hidden", active !== "quiz");
  document.getElementById("practiceTabWriting")?.classList.toggle("hidden", active !== "writing");
}

export function openPracticeModal(defaultTab = "quiz") {
  if (!state.currentArticle) return;
  if (el.practiceArticleTitle) el.practiceArticleTitle.textContent = state.currentArticle.title;
  switchPracticeTab(defaultTab);

  // Populate cached quiz if already generated for this article
  if (state.currentArticle.quizData && Array.isArray(state.currentArticle.quizData.questions)) {
    renderQuizCards(state.currentArticle.quizData.questions);
    if (el.btnGenerateQuiz) el.btnGenerateQuiz.textContent = "🔄 重新出题";
  } else if (el.quizContainer) {
    el.quizContainer.innerHTML = `<div class="chat-empty">点击右上角「✨ 生成理解自测题」，AI 将基于《${escapeHtml(
      state.currentArticle.title
    )}》即时出 3 道深度阅读理解题。</div>`;
    if (el.btnGenerateQuiz) el.btnGenerateQuiz.textContent = "✨ 生成理解自测题";
  }

  // Populate target vocabulary chips for sentence-making
  if (el.writingTargetChips) {
    const candidateWords = [];
    const seen = new Set();
    for (const v of state.currentArticle.vocabulary || []) {
      const w = String(v.word || "").trim();
      if (w && !seen.has(w.toLowerCase())) {
        seen.add(w.toLowerCase());
        candidateWords.push({ word: w, hint: v.meaning_zh || "" });
      }
    }
    for (const v of state.vocabList) {
      if (v.article_title === state.currentArticle.title) {
        const w = String(v.word || "").trim();
        if (w && !seen.has(w.toLowerCase())) {
          seen.add(w.toLowerCase());
          candidateWords.push({ word: w, hint: v.meaning_zh || "" });
        }
      }
    }

    if (candidateWords.length === 0) {
      el.writingTargetChips.innerHTML = `<span class="muted-small">本文暂无预设词汇卡，你也可以直接在下方自由造句并提交批改。</span>`;
    } else {
      el.writingTargetChips.innerHTML = candidateWords
        .slice(0, 10)
        .map(
          (item, idx) =>
            `<button type="button" class="writing-chip ${idx < 2 ? "selected" : ""}" data-target-word="${escapeHtml(
              item.word
            )}" title="${escapeHtml(item.hint)}">${escapeHtml(item.word)}</button>`
        )
        .join("");
      el.writingTargetChips.querySelectorAll(".writing-chip").forEach((chip) => {
        chip.addEventListener("click", () => chip.classList.toggle("selected"));
      });
    }
  }

  openModal("practiceModal");
}

export function renderQuizCards(questions) {
  if (!el.quizContainer || !Array.isArray(questions)) return;
  let answeredCount = 0;
  let correctCount = 0;
  const letters = ["A", "B", "C", "D"];

  el.quizContainer.innerHTML = questions
    .map(
      (q, qIdx) => `
    <div class="quiz-card" data-q-card="${qIdx}">
      <div class="quiz-q-title">Q${qIdx + 1}. ${escapeHtml(q.question_zh)}</div>
      <div class="quiz-options">
        ${(q.options || [])
          .map(
            (opt, oIdx) => `
          <button type="button" class="quiz-opt-btn" data-q-idx="${qIdx}" data-opt-idx="${oIdx}">
            <strong>${letters[oIdx] || oIdx + 1}.</strong> ${escapeHtml(opt)}
          </button>`
          )
          .join("")}
      </div>
      <div class="quiz-explanation hidden" id="quizExp_${qIdx}">
        <strong>💡 解析：</strong>${escapeHtml(q.explanation_zh || "")}
      </div>
    </div>`
    )
    .join("");

  el.quizContainer.querySelectorAll(".quiz-opt-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qIdx = parseInt(btn.getAttribute("data-q-idx"), 10);
      const oIdx = parseInt(btn.getAttribute("data-opt-idx"), 10);
      const q = questions[qIdx];
      if (!q) return;
      const ansIdx = Number(q.answer_index) || 0;
      const cardEl = el.quizContainer.querySelector(`[data-q-card="${qIdx}"]`);
      if (!cardEl) return;

      cardEl.querySelectorAll(".quiz-opt-btn").forEach((b, idx) => {
        b.disabled = true;
        if (idx === ansIdx) b.classList.add("correct");
        else if (idx === oIdx && oIdx !== ansIdx) b.classList.add("wrong");
      });
      document.getElementById(`quizExp_${qIdx}`)?.classList.remove("hidden");

      answeredCount++;
      if (oIdx === ansIdx) correctCount++;
      if (answeredCount === questions.length) {
        showToast(`🎯 自测完成！答对 ${correctCount} / ${questions.length} 题`);
      }
    });
  });
}

export async function generateAndRenderQuiz() {
  if (!requireApiKeyOrOpenSettings() || !state.currentArticle) return;
  if (el.btnGenerateQuiz) el.btnGenerateQuiz.disabled = true;
  if (el.quizContainer) {
    el.quizContainer.innerHTML = `<div class="chat-empty">🧠 AI 正在基于全文主旨、逻辑细节与核心句法设计 3 道阅读理解题…</div>`;
  }
  try {
    const res = await window.GeminiService.generateArticleQuiz(state.currentArticle);
    if (!res || !Array.isArray(res.questions) || res.questions.length === 0) {
      throw new Error("未生成有效题目，请重试");
    }
    state.currentArticle.quizData = res;
    await saveArticleToDisk(state.currentArticle);
    renderQuizCards(res.questions);
    if (el.btnGenerateQuiz) el.btnGenerateQuiz.textContent = "🔄 重新出题";
  } catch (err) {
    if (el.quizContainer) {
      el.quizContainer.innerHTML = `<div class="chat-empty">❌ 出题失败：${escapeHtml(err.message)}</div>`;
    }
    showToast(err.message);
  } finally {
    if (el.btnGenerateQuiz) el.btnGenerateQuiz.disabled = false;
  }
}

export async function runSentenceWritingGrade() {
  if (!requireApiKeyOrOpenSettings() || !state.currentArticle) return;
  const text = String(el.writingInput?.value || "").trim();
  if (text.length < 4) {
    showToast("请先输入你造的句子");
    return;
  }
  const targetWords = Array.from(
    el.writingTargetChips?.querySelectorAll(".writing-chip.selected") || []
  ).map((b) => b.getAttribute("data-target-word") || "");

  if (el.btnGradeWriting) el.btnGradeWriting.disabled = true;
  if (el.writingStatus) el.writingStatus.textContent = "✍️ AI 写作外教正在批改语法搭配并润色…";
  if (el.writingResultBox) el.writingResultBox.classList.add("hidden");

  try {
    const res = await window.GeminiService.gradeSentenceWriting({
      articleTitle: state.currentArticle.title,
      lang: state.currentArticle.lang || "en-GB",
      targetWords,
      userSentences: text,
    });
    const score = Math.max(1, Math.min(5, Math.round(Number(res?.score) || 4)));
    const stars = "★".repeat(score) + "☆".repeat(5 - score);

    if (el.writingResultBox) {
      el.writingResultBox.classList.remove("hidden");
      el.writingResultBox.innerHTML = `
        <div class="shadow-score-row">
          <span class="shadow-stars">综合评分：${stars} (${score}/5)</span>
        </div>
        <div class="writing-compare-box">
          <div><strong>✅ 语法修正版：</strong>${escapeHtml(res.corrected_text || text)}
            <button type="button" class="btn-mini" id="btnSpeakCorrected">🔊 朗读</button>
          </div>
        </div>
        <div class="writing-compare-box">
          <div><strong>✨ 母语外刊级润色：</strong>${escapeHtml(res.native_polish || "")}
            <button type="button" class="btn-mini" id="btnSpeakPolished">🔊 朗读</button>
          </div>
        </div>
        <div class="msg-markdown">${renderSimpleMarkdown(res.feedback_markdown || "")}</div>
      `;
      document.getElementById("btnSpeakCorrected")?.addEventListener("click", () => {
        speakSnippet(res.corrected_text || text, false);
      });
      document.getElementById("btnSpeakPolished")?.addEventListener("click", () => {
        speakSnippet(res.native_polish || text, false);
      });
    }
    if (el.writingStatus) el.writingStatus.textContent = "批改完成！";
  } catch (err) {
    if (el.writingStatus) el.writingStatus.textContent = "❌ 批改失败: " + err.message;
    showToast(err.message);
  } finally {
    if (el.btnGradeWriting) el.btnGradeWriting.disabled = false;
  }
}
