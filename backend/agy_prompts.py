"""Modular AI prompt and JSON schema builders for all 9 Antigravity task types."""

from __future__ import annotations

import base64
import re
import shutil
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from backend.config import AppConfig
from backend.utils import is_within

_GUARDRAIL = (
    "CRITICAL: Do NOT call write_file, edit_file, write_to_file, replace_file_content, "
    "multi_replace_file_content, run_command, exit_plan_mode, ask_question, or update_steps. "
    "Reply directly with ONLY a valid JSON object matching the schema below (no extra commentary)."
)


@dataclass
class PromptBuildResult:
    """Built prompt text, conversation title, optional temp artifact folder, and echo question."""

    prompt_text: str
    conv_title: str
    temp_dir: Path | None
    question_text: str


class PromptBuildError(Exception):
    """Raised when a task payload is invalid or missing required inputs."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _build_ask_or_voice_prompt(
    task_type: str,
    job_req: dict[str, Any],
    read_tool_name: str,
    job_uid: str,
    config: AppConfig,
) -> PromptBuildResult:
    article = job_req.get("article") or {}
    art_title = str(article.get("title") or "")
    art_section = str(article.get("section") or "General")
    art_subtitle = str(article.get("subtitle") or "")
    art_lang = str(article.get("lang") or "en-GB").strip() or "en-GB"
    question_text = str(job_req.get("questionText") or "")

    full_lines: list[str] = []
    for idx, para in enumerate(article.get("paragraphs") or [], start=1):
        s_texts = [str(st.get("en") or "") for st in (para.get("sentences") or [])]
        full_lines.append(f"[Paragraph {idx}] " + " ".join(s_texts))
    full_text = "\n".join(full_lines).strip()

    anchor_para = str(job_req.get("anchorParagraphText") or "")
    anchor_sent = str(job_req.get("anchorSentence") or "")
    selected_text = str(job_req.get("selectedText") or "")
    mode = str(job_req.get("mode") or "auto")

    hist_lines: list[str] = []
    for h in (job_req.get("recentHistory") or [])[-6:]:
        h_role = str(h.get("role") or "user")
        h_text = str(h.get("text") or "")
        if len(h_text) > 600:
            h_text = h_text[:600] + "..."
        hist_lines.append(f"{h_role}: {h_text}")
    hist_block = "\n".join(hist_lines) if hist_lines else "(none)"

    temp_dir: Path | None = None
    tool_rule = f"{_GUARDRAIL} Do NOT call any tools at all."
    oral_coach = bool(job_req.get("oralCoach", True))
    oral_schema_line = '  "speaking_feedback": null,'

    if task_type == "ask_voice":
        b64_audio = str(job_req.get("audioWavBase64") or "").strip()
        if not b64_audio:
            raise PromptBuildError("Missing audioWavBase64 for ask_voice", 400)
        temp_dir = config.tmp_jobs_dir / job_uid
        temp_dir.mkdir(parents=True, exist_ok=True)
        wav_path = temp_dir / "question.wav"
        try:
            wav_path.write_bytes(base64.b64decode(b64_audio))
        except Exception as exc:
            shutil.rmtree(temp_dir, ignore_errors=True)
            raise PromptBuildError("Invalid base64 payload", 400) from exc
        tool_rule = f"{_GUARDRAIL} Call ONLY {read_tool_name} on this exact audio file path: {wav_path}"
        if oral_coach:
            task_block = (
                f"The learner recorded a spoken message/question (in {art_lang}, English, Chinese, or mixed language) "
                f"in the WAV file at: {wav_path}\n"
                '1. First transcribe their exact spoken words verbatim into "user_question_transcript" (keep any spoken grammar slips as-is for comparison).\n'
                '2. Listen carefully as a supportive native speaking coach and populate "speaking_feedback":\n'
                f'   - If they spoke in {art_lang} (or English / mixed Chinese + target language): diagnose any spoken grammar, tense, article/preposition, word-choice, or unnatural phrasing issues in "grammar_and_wording" (in Simplified Chinese), diagnose pronunciation, syllable stress, linking, ending consonants, or intonation heard directly from the WAV audio in "pronunciation_and_delivery" (in Simplified Chinese), provide the most natural native-speaker way to say what they meant in "native_expression" (in {art_lang}), and set "feedback_type" to "correction" (or "praise" if already natural). When "feedback_type" is "correction", gently mention the top 1 oral phrasing/pronunciation tip in 1 brief warm sentence at the start of "spoken_reply" before answering their article question.\n'
                f'   - If they spoke 100% in Chinese while discussing a non-Chinese article: set "feedback_type" to "target_lang_demo", put an idiomatic {art_lang} spoken version of their exact question/comment into "native_expression", explain the key phrasing pattern in "grammar_and_wording" (in Simplified Chinese), and note key stress/linking tips for saying it aloud in "pronunciation_and_delivery" (in Simplified Chinese).\n'
                '3. Thoroughly answer their question or respond to their opinion about the article in "answer_markdown" and "spoken_reply".'
            )
            oral_schema_line = '  "speaking_feedback": { "feedback_type": "correction | praise | target_lang_demo", "native_expression": "string (地道母语口语示范，用文章原语种)", "grammar_and_wording": "string (简体中文：口语语法、用词搭配或句式纠偏与解析)", "pronunciation_and_delivery": "string (简体中文：基于录音听感的重音、发音、连读或语调建议)" },'
        else:
            task_block = (
                f"The learner recorded a spoken question (in Chinese, English, or the article's language: {art_lang}) "
                f"in the WAV file at: {wav_path}\n"
                'First transcribe their exact spoken question into "user_question_transcript", '
                "then answer it thoroughly in context of the anchored sentence."
            )
        conv_title = f"AI Reader Voice QA · {art_title}"
    else:
        directive = question_text
        if not directive.strip():
            if mode == "grammar":
                sel_part = f' focusing on "{selected_text}" and' if selected_text else ""
                directive = f"请重点拆解{sel_part}当前句子的语法结构、核心成分与表达亮点（按文章语种 {art_lang} 适配分析）。"
            elif mode == "meaning":
                directive = "请结合上下文解释这句话的深层含义、背景逻辑以及作者的态度。"
            elif mode == "vocab":
                target_v = selected_text or anchor_sent
                directive = f'请精讲 "{target_v}" 中的核心地道词汇、读音/词形变化、常见搭配与语境义，并给仿写例句。'
            else:
                directive = "请详细解析这句话的语法结构、核心词汇和句意。"
        question_text = directive
        task_block = f"Learner's question: {directive}"
        conv_title = f"AI Reader QA · {art_title}"

    base_lang = re.split(r"[-_]", art_lang)[0].lower()
    if base_lang == "ja":
        lang_guide = "日语文章精讲重点：标注汉字读音（假名/振假名）、拆解助词作用、动词/形容词活用、敬语/礼貌等级与句型连接，并给 1-2 个自然仿写例句。"
    elif base_lang == "ko":
        lang_guide = "韩语文章精讲重点：拆解谚文词形、助词、词尾活用、敬语/半语等级与固定表达，并给 1-2 个自然仿写例句。"
    elif base_lang == "zh":
        lang_guide = "中文文章精讲重点：梳理核心论点与逻辑链、修辞手法、典故/术语与书面表达亮点，并给 1-2 个同类表达仿写例句。"
    else:
        lang_guide = f"外语文章（语种 {art_lang}）精讲重点：先提炼句子主干 (S-V-O / 核心谓语)，再逐层拆解从句、非谓语、倒装、变位/格变化、时态语态与习语/双关，并给 1-2 个地道仿写例句。"

    sel_line = f'\n- Selected phrase: "{selected_text}"' if selected_text else ""
    prompt_text = f"""{tool_rule}

你是一位精通多语种阅读、外刊学术写作与语法教学的资深双语精读导师（当前文章语种：{art_lang}）。

【当前文章】
- Language: {art_lang}
- Section: {art_section}
- Title: {art_title}
- Subtitle: {art_subtitle}
- Full text:
{full_text}

【当前锚定位置】
- Paragraph: {anchor_para}
- Anchored sentence: {anchor_sent}{sel_line}

【语言适配指令】
{lang_guide}

【最近对话上下文】
{hist_block}

【任务】
{task_block}

【输出 JSON Schema】
{{
  "user_question_transcript": "string (语音提问填写转写文本；文字提问原样回填)",
  "answer_markdown": "string (详尽的 Markdown 精讲：语法拆解按上方语言适配指令执行并附 1-2 个仿写例句；词汇讲读音/词形、本义 vs 语境引申义与搭配；内容讲清逻辑链与现实背景)",
  "spoken_reply": "string (100~200字的口语化中文+原文关键表达解答，不含任何星号/井号等 Markdown 符号，适合直接朗读)",
{oral_schema_line}
  "key_takeaway": {{ "word": "string", "meaning_zh": "string", "source_sentence": "string" }}
}}
"""
    return PromptBuildResult(prompt_text, conv_title, temp_dir, question_text)


def _build_parse_text_prompt(job_req: dict[str, Any]) -> PromptBuildResult:
    raw_text = str(job_req.get("rawText") or "")
    custom_title = str(job_req.get("customTitle") or "")
    title_hint = f"Title hint: {custom_title}\n" if custom_title else ""
    prompt_text = f"""{_GUARDRAIL} Do NOT call any tools at all.

You are a multilingual editorial parser and reading tutor. The article below may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.).
1. Auto-detect the article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN", "it-IT", "pt-BR", "ru-RU").
2. Structure the article verbatim into paragraphs and individual sentences. Put each original verbatim sentence in "en" (regardless of language). Do NOT alter, translate, summarize, or omit any source sentence in "en".
3. Put an accurate Chinese translation into "zh". If the source language is already Chinese, put a concise plain-Chinese paraphrase or analytical note into "zh".
4. Provide a concise 2-3 sentence Chinese overview in "summary_zh", pick a fitting "category" (e.g. News & Magazines, Books & Essays, Academic & Papers, Tech & Engineering, Business, Finance & economics, Science & technology, Culture, or a matching publication section), 2-5 concise "tags", and 5-8 high-value "vocabulary" items (with "phonetic" containing IPA, kana/furigana, romanization, or pinyin as appropriate; "meaning_zh"; and "economist_usage" explaining stylistic/grammar nuance in context).
5. Rate the article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner/simple everyday sentences, 2=Elementary/clear general prose, 3=Intermediate/standard journalism or essays, 4=Advanced/dense analytical prose with idioms or complex clauses, 5=Expert/highly technical, financial, or literary prose with heavy allusions or intricate syntax) and write "difficulty_reason" STRICTLY in Simplified Chinese ONLY (<=22 chars, never English).
{title_hint}
Article text:
{raw_text}

Output JSON Schema:
{{ "lang": "string", "category": "string", "section": "string", "title": "string", "subtitle": "string", "summary_zh": "string", "difficulty": 3, "difficulty_reason": "string", "tags": ["string"], "paragraphs": [{{ "sentences": [{{ "en": "string", "zh": "string" }}] }}], "vocabulary": [{{ "word": "string", "phonetic": "string", "meaning_zh": "string", "economist_usage": "string" }}] }}
"""
    return PromptBuildResult(prompt_text, "AI Reader Parse Text", None, "")


def _build_rate_difficulty_prompt(job_req: dict[str, Any]) -> PromptBuildResult:
    article = job_req.get("article") or {}
    art_title = str(article.get("title") or "")
    art_section = str(article.get("section") or "General")
    art_lang = str(article.get("lang") or "en-GB")
    samples: list[str] = []
    for p in article.get("paragraphs") or []:
        for st in p.get("sentences") or []:
            samples.append(str(st.get("en") or ""))
            if len(samples) >= 18:
                break
        if len(samples) >= 18:
            break
    prompt_text = f"""{_GUARDRAIL} Do NOT call any tools at all.

You are a multilingual reading-level evaluator. Rate the reading difficulty of the article below on a 1 to 5 star integer scale:
- 1: Beginner (short simple sentences, basic high-frequency vocabulary)
- 2: Elementary (clear everyday news or narrative, light idioms)
- 3: Intermediate (standard quality journalism/essays, moderate clauses and vocabulary)
- 4: Advanced (dense analytical journalism, complex syntax, idioms/metaphors, domain terms)
- 5: Expert (highly technical academic/financial/literary prose, heavy allusions, intricate inversions)

Article metadata:
- Language: {art_lang}
- Section: {art_section}
- Title: {art_title}
- Excerpt:
{chr(10).join(samples).strip()}

Output JSON Schema:
{{
  "difficulty": 3,
  "difficulty_reason": "string (concise Chinese reason <= 22 chars)"
}}
"""
    return PromptBuildResult(prompt_text, f"AI Reader Rate Difficulty · {art_title}", None, "")


def _build_parse_pdf_text_prompt(job_req: dict[str, Any]) -> PromptBuildResult:
    pages_text = str(job_req.get("pagesText") or "").strip()
    page_range_label = str(job_req.get("pageRangeLabel") or "")
    if not pages_text:
        raise PromptBuildError("Missing pagesText for parse_pdf_text", 400)
    prompt_text = f"""{_GUARDRAIL} Do NOT call any tools at all.

You are an expert multilingual editorial typesetter and reading tutor. The extracted PDF text below ({page_range_label}) may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.).
Extract ALL editorial articles/sections in exact reading order:
1. Auto-detect each article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN").
2. Rejoin any soft line-break hyphenation and fix minor PDF extraction line wraps faithfully without altering or omitting body sentences.
3. EXCLUDE advertisements, running page headers/footers, page numbers, subscription promos, and isolated chart axis labels. If the pages contain ONLY cover art, table of contents, or advertisements with no real editorial body prose, return {{"articles":[]}}.
4. Preserve every sentence of each article VERBATIM in its ORIGINAL language inside "en" (regardless of language).
5. Provide fluent, accurate Chinese sentence translations in "zh" (or a concise plain-Chinese note if already Chinese), a 2-3 sentence Chinese summary in "summary_zh", a fitting "category", 2-5 concise "tags", and 4-7 high-value "vocabulary" items ("phonetic", "meaning_zh", "economist_usage").
6. Rate each article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner..5=Expert) with "difficulty_reason" written STRICTLY in Simplified Chinese ONLY (<=22 chars, never English).

Extracted PDF pages ({page_range_label}):
{pages_text}

Output JSON Schema:
{{ "articles": [ {{ "lang": "string", "category": "string", "section": "string", "title": "string", "subtitle": "string", "summary_zh": "string", "difficulty": 3, "difficulty_reason": "string", "tags": ["string"], "paragraphs": [{{ "sentences": [{{ "en": "string", "zh": "string" }}] }}], "vocabulary": [{{ "word": "string", "phonetic": "string", "meaning_zh": "string", "economist_usage": "string" }}] }} ] }}
"""
    return PromptBuildResult(prompt_text, f"AI Reader Parse PDF Text ({page_range_label})", None, "")


def _build_visual_pdf_prompt(
    task_type: str,
    job_req: dict[str, Any],
    read_tool_name: str,
    job_uid: str,
    config: AppConfig,
    pdf_renderer: Callable[[Path, list[int], Path], list[str]],
) -> PromptBuildResult:
    pdf_name = str(job_req.get("pdfName") or "").strip()
    pdf_b64 = str(job_req.get("pdfBase64") or "").strip()
    temp_dir = config.tmp_jobs_dir / job_uid
    temp_dir.mkdir(parents=True, exist_ok=True)

    if pdf_name:
        cand = (config.pdfs_dir / pdf_name).resolve()
        if not is_within(config.pdfs_dir, cand) or not cand.is_file():
            shutil.rmtree(temp_dir, ignore_errors=True)
            raise PromptBuildError("PDF file not found in local pdfs directory", 404)
        pdf_path = cand
    elif pdf_b64:
        pdf_path = temp_dir / "input.pdf"
        try:
            pdf_path.write_bytes(base64.b64decode(pdf_b64))
        except Exception as exc:
            shutil.rmtree(temp_dir, ignore_errors=True)
            raise PromptBuildError("Invalid base64 payload", 400) from exc
    else:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise PromptBuildError("Missing pdfName or pdfBase64", 400)

    page_nums = [int(p) for p in (job_req.get("pages") or [])] if task_type == "parse_pdf" else []
    try:
        img_paths = pdf_renderer(pdf_path, page_nums, temp_dir)
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise
    path_list_text = "\n".join(f"- {p}" for p in img_paths)

    if task_type == "scan_toc":
        prompt_text = f"""{_GUARDRAIL} Call ONLY {read_tool_name} on these exact JPEG image paths:
{path_list_text}

Inspect these pages from a multilingual PDF publication (magazine, book, journal, or research paper — Table of Contents / Contents pages).
Auto-detect the primary BCP-47 language code ("lang") and extract all listed articles/chapters with section, title, and printed page number.

Output JSON Schema:
{{
  "issue_date_or_title": "string",
  "lang": "string",
  "items": [ {{ "section": "string", "title": "string", "printed_page": "string" }} ]
}}
"""
        return PromptBuildResult(prompt_text, "AI Reader Scan TOC", temp_dir, "")

    page_range_label = str(job_req.get("pageRangeLabel") or "")
    prompt_text = f"""{_GUARDRAIL} Call ONLY {read_tool_name} on these exact JPEG image paths:
{path_list_text}

You are an expert multilingual editorial typesetter and reading tutor. The PDF may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.) and may be a magazine, book, journal, or paper.
Inspect these rendered PDF page images ({page_range_label}) and extract ALL editorial articles/sections in exact reading order:
1. Auto-detect each article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN", "it-IT", "pt-BR", "ru-RU").
2. Reconstruct 2-column / 3-column layouts faithfully without scrambling columns or breaking hyphenated words across line wraps.
3. EXCLUDE advertisements, running headers/footers, page numbers, subscription promos, and isolated chart axis numbers.
4. Preserve every sentence of the article body VERBATIM in its ORIGINAL language inside the field "en" (regardless of language). Do NOT translate, summarize, or skip body paragraphs in "en".
5. Provide fluent, accurate Chinese sentence translations in "zh" (if the source language is already Chinese, provide a concise plain-Chinese note/paraphrase). Provide a concise 2-3 sentence Chinese summary in "summary_zh", a fitting "category", 2-5 concise "tags", and 4-8 high-value "vocabulary" items ("phonetic" holds IPA, kana/furigana, romanization, or pinyin as appropriate; "meaning_zh"; and "economist_usage" explaining style/grammar nuance).
6. Rate each article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner, 2=Elementary, 3=Intermediate, 4=Advanced, 5=Expert) based on syntax complexity, vocabulary density, idioms/allusions, and domain knowledge, plus "difficulty_reason" written STRICTLY in Simplified Chinese ONLY (<=22 chars, never English).

Output JSON Schema:
{{ "articles": [ {{ "lang": "string", "category": "string", "section": "string", "title": "string", "subtitle": "string", "summary_zh": "string", "difficulty": 3, "difficulty_reason": "string", "tags": ["string"], "paragraphs": [{{ "sentences": [{{ "en": "string", "zh": "string" }}] }}], "vocabulary": [{{ "word": "string", "phonetic": "string", "meaning_zh": "string", "economist_usage": "string" }}] }} ] }}
"""
    return PromptBuildResult(prompt_text, f"AI Reader Parse PDF ({page_range_label})", temp_dir, "")


def _build_eval_pronunciation_prompt(
    job_req: dict[str, Any],
    read_tool_name: str,
    job_uid: str,
    config: AppConfig,
) -> PromptBuildResult:
    target_sentence = str(job_req.get("targetSentence") or "").strip()
    art_lang = str(job_req.get("lang") or "en-GB").strip() or "en-GB"
    b64_audio = str(job_req.get("audioWavBase64") or "").strip()
    if not target_sentence or not b64_audio:
        raise PromptBuildError("Missing targetSentence or audioWavBase64", 400)
    temp_dir = config.tmp_jobs_dir / job_uid
    temp_dir.mkdir(parents=True, exist_ok=True)
    wav_path = temp_dir / "shadowing.wav"
    try:
        wav_path.write_bytes(base64.b64decode(b64_audio))
    except Exception as exc:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise PromptBuildError("Invalid base64 payload", 400) from exc
    prompt_text = f"""{_GUARDRAIL} Call ONLY {read_tool_name} on this exact audio file path: {wav_path}

You are a native-level multilingual pronunciation and prosody coach (target language: {art_lang}).
Listen carefully to the learner's recorded shadowing audio at {wav_path} and compare it against the target sentence below:

Target sentence ({art_lang}):
"{target_sentence}"

Evaluate:
1. "overall_score": integer 1 to 5 stars
2. "accuracy_pct": integer 0 to 100
3. "transcript_heard": what the learner actually said in the recording
4. "prosody_feedback_zh": concise Chinese coaching on rhythm, word stress, linking/liaison, pitch accent, or intonation
5. "word_tips": array of up to 4 specific words/phrases needing improvement (empty array if pronunciation was spot-on)
6. "encouragement_zh": warm 1-sentence Chinese encouragement

Output JSON Schema:
{{ "overall_score": 4, "accuracy_pct": 88, "transcript_heard": "string", "prosody_feedback_zh": "string", "word_tips": [{{ "word": "string", "issue_zh": "string", "tip_zh": "string" }}], "encouragement_zh": "string" }}
"""
    return PromptBuildResult(prompt_text, "AI Reader Shadowing Eval", temp_dir, "")


def _build_generate_quiz_prompt(job_req: dict[str, Any]) -> PromptBuildResult:
    article = job_req.get("article") or {}
    art_title = str(article.get("title") or "")
    art_lang = str(article.get("lang") or "en-GB")
    full_lines = [
        " ".join(str(st.get("en") or "") for st in (p.get("sentences") or []))
        for p in (article.get("paragraphs") or [])
    ]
    prompt_text = f"""{_GUARDRAIL} Do NOT call any tools at all.

You are an active-recall reading comprehension designer. Create 3 insightful multiple-choice questions (4 options each, 0-based "answer_index") for the article below (language: {art_lang}):
- Question 1: Core thesis / main argument
- Question 2: Implicit logic, author's tone, or cause-and-effect detail
- Question 3: Contextual meaning of a key phrase or syntactic nuance from the text

Write questions, options, and explanations clearly in Chinese (quoting target-language phrases where helpful).

Article Title: {art_title}
Article Text:
{chr(10).join(full_lines).strip()}

Output JSON Schema:
{{
  "questions": [
    {{
      "question_zh": "string",
      "options": [ "string", "string", "string", "string" ],
      "answer_index": 0,
      "explanation_zh": "string"
    }}
  ]
}}
"""
    return PromptBuildResult(prompt_text, f"AI Reader Quiz · {art_title}", None, "")


def _build_grade_writing_prompt(job_req: dict[str, Any]) -> PromptBuildResult:
    art_title = str(job_req.get("articleTitle") or "")
    art_lang = str(job_req.get("lang") or "en-GB")
    target_words = [str(w) for w in (job_req.get("targetWords") or [])]
    user_sentences = str(job_req.get("userSentences") or "")
    prompt_text = f"""{_GUARDRAIL} Do NOT call any tools at all.

You are a native-level writing tutor for language {art_lang}. The learner just studied the article "{art_title}" and wrote the following practice sentence(s) attempting to use target expressions [{", ".join(target_words)}]:

Learner's writing:
"{user_sentences}"

Evaluate grammar, collocation accuracy, register, and target-word usage:
1. "score": integer 1 to 5 stars
2. "corrected_text": grammatically corrected version in {art_lang} (preserving the learner's intended meaning)
3. "native_polish": an elevated, idiomatic editorial-grade rewrite in {art_lang}
4. "feedback_markdown": concise Chinese Markdown explanation of strengths, corrections, and why the polished version sounds more idiomatic

Output JSON Schema:
{{
  "score": 4,
  "corrected_text": "string",
  "native_polish": "string",
  "feedback_markdown": "string"
}}
"""
    return PromptBuildResult(prompt_text, "AI Reader Grade Writing", None, "")


def _build_lookup_word_prompt(job_req: dict[str, Any]) -> PromptBuildResult:
    target_word = str(job_req.get("word") or "").strip()
    context_sent = str(job_req.get("sentence") or "").strip()
    art_lang = str(job_req.get("lang") or "en-GB").strip() or "en-GB"
    if not target_word:
        raise PromptBuildError("Missing word for lookup_word", 400)
    prompt_text = f"""{_GUARDRAIL} Do NOT call any tools at all.

You are an instant multilingual contextual dictionary (source language: {art_lang}).
Explain the target word or phrase strictly according to its exact role in the context sentence below:

Target word/phrase: "{target_word}"
Context sentence ({art_lang}): "{context_sent}"

Return concise, high-signal fields:
1. "word": exact target word/phrase
2. "lemma": dictionary base/lemma form (e.g. singular noun or infinitive verb, such as "vulnerability" for "vulnerabilities", "run" for "running")
3. "phonetic": IPA, kana/furigana, romanization, or pinyin as appropriate for {art_lang}
4. "pos": brief part of speech (e.g. "n.", "v.", "adj.", "adv.", "phrase")
5. "meaning_zh": crisp Chinese meaning in THIS exact context (<= 36 chars)
6. "nuance_zh": 1-sentence Chinese note on collocation, register, or literal vs figurative nuance (<= 65 chars)

Output JSON Schema:
{{ "word": "string", "lemma": "string", "phonetic": "string", "pos": "string", "meaning_zh": "string", "nuance_zh": "string" }}
"""
    return PromptBuildResult(prompt_text, f"AI Reader Word Card · {target_word}", None, "")


def build_antigravity_prompt(
    task_type: str,
    job_req: dict[str, Any],
    read_tool_name: str,
    job_uid: str,
    config: AppConfig,
    pdf_renderer: Callable[[Path, list[int], Path], list[str]],
) -> PromptBuildResult:
    """Dispatch task_type to its dedicated prompt builder and return PromptBuildResult."""
    if task_type in ("ask", "ask_voice"):
        return _build_ask_or_voice_prompt(task_type, job_req, read_tool_name, job_uid, config)
    if task_type == "parse_text":
        return _build_parse_text_prompt(job_req)
    if task_type == "rate_difficulty":
        return _build_rate_difficulty_prompt(job_req)
    if task_type == "parse_pdf_text":
        return _build_parse_pdf_text_prompt(job_req)
    if task_type in ("parse_pdf", "scan_toc"):
        return _build_visual_pdf_prompt(task_type, job_req, read_tool_name, job_uid, config, pdf_renderer)
    if task_type == "eval_pronunciation":
        return _build_eval_pronunciation_prompt(job_req, read_tool_name, job_uid, config)
    if task_type == "generate_quiz":
        return _build_generate_quiz_prompt(job_req)
    if task_type == "grade_writing":
        return _build_grade_writing_prompt(job_req)
    if task_type == "lookup_word":
        return _build_lookup_word_prompt(job_req)
    raise PromptBuildError("Unsupported taskType", 400)
