// Main Application Controller for AI Reading Companion

(function () {
  // Application State
  let articles = [];
  let currentArticle = null;
  let flatSentences = [];
  let currentSentenceIdx = 0;
  let selectedPhrase = "";
  let vocabList = [];

  // Dedicated Bookshelf View & Filter State
  let activeView = "shelf"; // "shelf" | "reader"
  let shelfCategoryFilter = "ALL";
  let shelfLangFilter = "ALL";
  let shelfDifficultyFilter = "ALL";
  let shelfIssueFilter = "ALL";
  let shelfStatusFilter = "ALL";
  let shelfSortOrder = "page_asc";
  let shelfSearchQuery = "";
  let shelfLayoutMode = "grouped"; // "grouped" | "grid" | "list"
  let shelfSidebarDim = "category"; // "category" | "issue"
  let shelfSpecialBucket = "MAIN"; // "MAIN" | "STARRED" | "ARCHIVED"
  let isBatchMode = false;
  const selectedShelfIds = new Set();
  let lastClickedShelfId = "";
  let shelfFocusedId = "";
  let quickPeekArticleId = "";
  let pendingBatchDeletion = null;
  let isInlineRenamingIssue = false;
  let editingCategoryArticleId = null;
  let lastFilteredArticleIds = [];

  const SUPPORTED_LANGUAGES = [
    { code: "en-GB", shortLabel: "EN-GB", label: "English (UK · 英语)", flag: "🇬🇧", isCjk: false },
    { code: "en-US", shortLabel: "EN-US", label: "English (US · 美语)", flag: "🇺🇸", isCjk: false },
    { code: "ja-JP", shortLabel: "JA", label: "日本語 (Japanese · 日语)", flag: "🇯🇵", isCjk: true },
    { code: "fr-FR", shortLabel: "FR", label: "Français (French · 法语)", flag: "🇫🇷", isCjk: false },
    { code: "de-DE", shortLabel: "DE", label: "Deutsch (German · 德语)", flag: "🇩🇪", isCjk: false },
    { code: "es-ES", shortLabel: "ES", label: "Español (Spanish · 西语)", flag: "🇪🇸", isCjk: false },
    { code: "ko-KR", shortLabel: "KO", label: "한국어 (Korean · 韩语)", flag: "🇰🇷", isCjk: true },
    { code: "zh-CN", shortLabel: "ZH", label: "中文 (Chinese · 中文)", flag: "🇨🇳", isCjk: true },
    { code: "it-IT", shortLabel: "IT", label: "Italiano (Italian · 意语)", flag: "🇮🇹", isCjk: false },
    { code: "pt-BR", shortLabel: "PT", label: "Português (Portuguese · 葡语)", flag: "🇧🇷", isCjk: false },
    { code: "ru-RU", shortLabel: "RU", label: "Русский (Russian · 俄语)", flag: "🇷🇺", isCjk: false },
    { code: "ar-SA", shortLabel: "AR", label: "العربية (Arabic · 阿语)", flag: "🇸🇦", isCjk: false },
  ];

  const CANONICAL_CATEGORIES = [
    { id: "News & Magazines", zh: "新闻与外刊", order: 0 },
    { id: "Books & Essays", zh: "书籍与随笔", order: 0.2 },
    { id: "Academic & Papers", zh: "学术与论文", order: 0.4 },
    { id: "Tech & Engineering", zh: "科技与工程", order: 0.6 },
    { id: "The world this week", zh: "全球本周速览", order: 1 },
    { id: "Leaders", zh: "社论主篇", order: 2 },
    { id: "Letters", zh: "读者来信", order: 3 },
    { id: "By Invitation", zh: "特邀评论", order: 4 },
    { id: "Briefing", zh: "封面深度专论", order: 5 },
    { id: "Britain", zh: "英国", order: 6 },
    { id: "Europe", zh: "欧洲", order: 7 },
    { id: "United States", zh: "美国", order: 8 },
    { id: "The Americas", zh: "美洲", order: 9 },
    { id: "Middle East & Africa", zh: "中东与非洲", order: 10 },
    { id: "Asia", zh: "亚洲", order: 11 },
    { id: "China", zh: "中国", order: 12 },
    { id: "International", zh: "国际", order: 13 },
    { id: "Business", zh: "商业", order: 14 },
    { id: "Finance & economics", zh: "财经与经济", order: 15 },
    { id: "Science & technology", zh: "科学与技术", order: 16 },
    { id: "Culture", zh: "文化", order: 17 },
    { id: "Obituary", zh: "讣告", order: 18 },
    { id: "Demo / Custom", zh: "示范与自定义", order: 99 },
  ];

  // Audio Playback State
  const articleAudio = new Audio();
  const tutorAudio = new Audio();
  let isPlayingArticle = false;
  let isLoopingSentence = false;
  let wasPlayingBeforeInterrupt = false;
  let playbackSessionToken = 0;
  let geminiTtsCooldownUntil = 0;
  let progressSaveTimer = null;
  let activeKaraokeSentIdx = -1;
  let activePopoverVocabWord = "";
  let activePopoverVocabIdx = -1;

  // Original PDF Viewer & Split-Screen Companion State
  const originPdfDocCache = new Map();
  let originPdfActiveDoc = null;
  let originPdfActiveName = "";
  let originPdfCurrentPage = 1;
  let originPdfZoom = 1.3;
  let originPdfRenderToken = 0;
  let isPdfSplitOpen = false;
  let pdfSplitZoom = 1.05;
  let pdfSplitRenderToken = 0;

  // Quick Word Card, Typography, Dictation & Playlist Queue State (Round 2 P0)
  let activeQuickWordData = null;
  let quickWordReqToken = 0;
  let isDictationActive = false;
  let dictationMode = "full"; // "full" | "cloze"
  let playlistQueue = [];
  let lastSentenceStartMs = 0;
  let lastSentenceDurationMs = 2600;

  // Shadowing, EPUB & SRS State (P1-P2)
  let isShadowRecording = false;
  let lastShadowWavBase64 = "";
  let lastShadowBlobUrl = "";
  let loadedEpubData = null;
  let vocabViewMode = "list"; // "list" | "srs"
  let srsQueue = [];
  let srsCurrentCard = null;
  let srsPracticeAllMode = false;

  // PDF Importer State
  let loadedPdfInfo = null;
  let loadedLocalPdfName = "";
  let loadedPdfFileRef = null;
  let thumbStartPage = 1;
  const THUMBS_PER_PAGE = 8;
  let isPdfParsingActive = false;
  let pdfParseCancelRequested = false;
  let globalDragDepth = 0;

  // UX flow state: double-click lookup guard, non-fighting scroll, undoable delete, tutor abort, per-paragraph translation
  const LAST_OPENED_ART_KEY = "ai_reader_last_opened_id";
  const PANE_WIDTHS_KEY = "ai_reader_pane_widths_v1";
  let lastDblClickLookupTs = 0;
  let userDetachedScroll = false;
  let programmaticScrollUntil = 0;
  let pendingArticleDeletion = null;
  let dismissedContinueId = "";
  let activeTutorAbortCtrl = null;
  let tutorStreamAutoFollow = true;
  let openParaZhArticleId = "";
  const openParaZhSet = new Set();

  // DOM References
  const el = {
    btnNavShelf: document.getElementById("btnNavShelf"),
    navShelfCount: document.getElementById("navShelfCount"),
    btnNavReader: document.getElementById("btnNavReader"),
    navReaderTitle: document.getElementById("navReaderTitle"),

    shelfPage: document.getElementById("shelfPage"),
    btnDimCategory: document.getElementById("btnDimCategory"),
    btnDimIssue: document.getElementById("btnDimIssue"),
    btnRefreshShelf: document.getElementById("btnRefreshShelf"),
    shelfCategoryList: document.getElementById("shelfCategoryList"),
    shelfSearchInput: document.getElementById("shelfSearchInput"),
    btnClearSearch: document.getElementById("btnClearSearch"),
    shelfIssueSelect: document.getElementById("shelfIssueSelect"),
    shelfLangSelect: document.getElementById("shelfLangSelect"),
    shelfDifficultySelect: document.getElementById("shelfDifficultySelect"),
    shelfStatusSelect: document.getElementById("shelfStatusSelect"),
    shelfSortSelect: document.getElementById("shelfSortSelect"),
    btnLayoutGrouped: document.getElementById("btnLayoutGrouped"),
    btnLayoutGrid: document.getElementById("btnLayoutGrid"),
    btnLayoutList: document.getElementById("btnLayoutList"),
    shelfStatsSummary: document.getElementById("shelfStatsSummary"),
    issueQuickActions: document.getElementById("issueQuickActions"),
    btnRenameIssue: document.getElementById("btnRenameIssue"),
    btnArchiveIssue: document.getElementById("btnArchiveIssue"),
    btnStartFilteredRadio: document.getElementById("btnStartFilteredRadio"),
    btnToggleBatchMode: document.getElementById("btnToggleBatchMode"),
    playlistQueueChip: document.getElementById("playlistQueueChip"),
    playlistQueueLabel: document.getElementById("playlistQueueLabel"),
    btnPlayQueueNow: document.getElementById("btnPlayQueueNow"),
    btnClearQueue: document.getElementById("btnClearQueue"),
    btnResetFilters: document.getElementById("btnResetFilters"),
    continueReadingBar: document.getElementById("continueReadingBar"),
    shelfCardsContainer: document.getElementById("shelfCardsContainer"),
    batchActionBar: document.getElementById("batchActionBar"),
    batchSelectedCount: document.getElementById("batchSelectedCount"),
    btnBatchSelectAll: document.getElementById("btnBatchSelectAll"),
    btnBatchClear: document.getElementById("btnBatchClear"),
    btnBatchStar: document.getElementById("btnBatchStar"),
    btnBatchDone: document.getElementById("btnBatchDone"),
    btnBatchArchive: document.getElementById("btnBatchArchive"),
    btnBatchEditMeta: document.getElementById("btnBatchEditMeta"),
    btnBatchMerge: document.getElementById("btnBatchMerge"),
    btnBatchQueue: document.getElementById("btnBatchQueue"),
    btnBatchAiRate: document.getElementById("btnBatchAiRate"),
    btnBatchExportMd: document.getElementById("btnBatchExportMd"),
    btnBatchDelete: document.getElementById("btnBatchDelete"),
    btnExitBatchMode: document.getElementById("btnExitBatchMode"),

    readerWorkspace: document.getElementById("readerWorkspace"),
    readerPane: document.getElementById("readerPane"),
    pdfSplitPane: document.getElementById("pdfSplitPane"),
    pdfSplitResizer: document.getElementById("pdfSplitResizer"),
    pdfSplitFileName: document.getElementById("pdfSplitFileName"),
    btnPdfSplitPrev: document.getElementById("btnPdfSplitPrev"),
    pdfSplitPageLabel: document.getElementById("pdfSplitPageLabel"),
    btnPdfSplitNext: document.getElementById("btnPdfSplitNext"),
    btnPdfSplitZoomOut: document.getElementById("btnPdfSplitZoomOut"),
    pdfSplitZoomLabel: document.getElementById("pdfSplitZoomLabel"),
    btnPdfSplitZoomIn: document.getElementById("btnPdfSplitZoomIn"),
    btnPdfSplitExpand: document.getElementById("btnPdfSplitExpand"),
    btnPdfSplitClose: document.getElementById("btnPdfSplitClose"),
    pdfSplitLoading: document.getElementById("pdfSplitLoading"),
    pdfSplitCanvas: document.getElementById("pdfSplitCanvas"),
    btnBackToShelf: document.getElementById("btnBackToShelf"),
    btnToggleArticleDone: document.getElementById("btnToggleArticleDone"),
    btnPrevArticle: document.getElementById("btnPrevArticle"),
    btnNextArticle: document.getElementById("btnNextArticle"),

    categoryModal: document.getElementById("categoryModal"),
    catModalArticleTitle: document.getElementById("catModalArticleTitle"),
    inputEditTitle: document.getElementById("inputEditTitle"),
    inputEditSubtitle: document.getElementById("inputEditSubtitle"),
    inputEditIssueTitle: document.getElementById("inputEditIssueTitle"),
    existingIssuesDatalist: document.getElementById("existingIssuesDatalist"),
    selectEditCategory: document.getElementById("selectEditCategory"),
    inputCustomCategory: document.getElementById("inputCustomCategory"),
    selectEditLang: document.getElementById("selectEditLang"),
    selectEditDifficulty: document.getElementById("selectEditDifficulty"),
    inputEditDifficultyReason: document.getElementById("inputEditDifficultyReason"),
    btnAiRateInModal: document.getElementById("btnAiRateInModal"),
    inputEditTags: document.getElementById("inputEditTags"),
    btnSaveCategory: document.getElementById("btnSaveCategory"),

    quickPeekModal: document.getElementById("quickPeekModal"),
    qpKicker: document.getElementById("qpKicker"),
    qpBadges: document.getElementById("qpBadges"),
    qpTitle: document.getElementById("qpTitle"),
    qpSubtitle: document.getElementById("qpSubtitle"),
    qpSummaryBox: document.getElementById("qpSummaryBox"),
    qpVocabRow: document.getElementById("qpVocabRow"),
    qpFirstEn: document.getElementById("qpFirstEn"),
    qpFirstZh: document.getElementById("qpFirstZh"),
    btnQpStar: document.getElementById("btnQpStar"),
    btnQpArchive: document.getElementById("btnQpArchive"),
    btnQpPrev: document.getElementById("btnQpPrev"),
    btnQpNext: document.getElementById("btnQpNext"),
    btnQpOpenReader: document.getElementById("btnQpOpenReader"),

    batchEditModal: document.getElementById("batchEditModal"),
    batchEditModalTitle: document.getElementById("batchEditModalTitle"),
    selectBatchCategory: document.getElementById("selectBatchCategory"),
    inputBatchCustomCategory: document.getElementById("inputBatchCustomCategory"),
    inputBatchIssueTitle: document.getElementById("inputBatchIssueTitle"),
    inputBatchAddTags: document.getElementById("inputBatchAddTags"),
    inputBatchRemoveTags: document.getElementById("inputBatchRemoveTags"),
    btnApplyBatchEdit: document.getElementById("btnApplyBatchEdit"),

    articleContainer: document.getElementById("articleContainer"),
    btnPlayPause: document.getElementById("btnPlayPause"),
    playBtnIcon: document.getElementById("playBtnIcon"),
    playBtnLabel: document.getElementById("playBtnLabel"),
    btnPrevSent: document.getElementById("btnPrevSent"),
    btnNextSent: document.getElementById("btnNextSent"),
    btnLoopSent: document.getElementById("btnLoopSent"),
    selectShadowGap: document.getElementById("selectShadowGap"),
    selectTtsEngine: document.getElementById("selectTtsEngine"),
    browserVoiceWrap: document.getElementById("browserVoiceWrap"),
    selectBrowserVoice: document.getElementById("selectBrowserVoice"),
    selectSpeed: document.getElementById("selectSpeed"),
    btnToggleZh: document.getElementById("btnToggleZh"),
    btnBlurZh: document.getElementById("btnBlurZh"),
    btnToggleDictation: document.getElementById("btnToggleDictation"),
    btnTogglePdfOrigin: document.getElementById("btnTogglePdfOrigin"),
    btnPracticeModal: document.getElementById("btnPracticeModal"),
    btnExportArticleGuide: document.getElementById("btnExportArticleGuide"),
    btnAudioPopover: document.getElementById("btnAudioPopover"),
    audioSpeedBadge: document.getElementById("audioSpeedBadge"),
    audioSettingsPopover: document.getElementById("audioSettingsPopover"),
    btnArticleMorePopover: document.getElementById("btnArticleMorePopover"),
    articleMorePopover: document.getElementById("articleMorePopover"),
    btnToggleCurrentStar: document.getElementById("btnToggleCurrentStar"),
    btnToggleCurrentArchive: document.getElementById("btnToggleCurrentArchive"),
    btnEditCurrentArticleMeta: document.getElementById("btnEditCurrentArticleMeta"),
    btnTypographyPopover: document.getElementById("btnTypographyPopover"),
    btnToggleTutorPane: document.getElementById("btnToggleTutorPane"),
    readerScrollProgressFill: document.getElementById("readerScrollProgressFill"),
    btnFollowSpeaking: document.getElementById("btnFollowSpeaking"),
    tutorPane: document.getElementById("tutorPane"),
    tutorPaneResizer: document.getElementById("tutorPaneResizer"),
    ttsStatusText: document.getElementById("ttsStatusText"),

    dictationPanel: document.getElementById("dictationPanel"),
    dictationSentBadge: document.getElementById("dictationSentBadge"),
    btnDictPlay: document.getElementById("btnDictPlay"),
    btnDictSlow: document.getElementById("btnDictSlow"),
    btnDictPeek: document.getElementById("btnDictPeek"),
    btnDictNext: document.getElementById("btnDictNext"),
    btnDictClose: document.getElementById("btnDictClose"),
    dictationClozePrompt: document.getElementById("dictationClozePrompt"),
    dictationInput: document.getElementById("dictationInput"),
    btnDictCheck: document.getElementById("btnDictCheck"),
    dictationDiffBox: document.getElementById("dictationDiffBox"),

    anchorIndexLabel: document.getElementById("anchorIndexLabel"),
    anchorSentenceText: document.getElementById("anchorSentenceText"),
    btnPlayAnchor: document.getElementById("btnPlayAnchor"),
    btnToggleShadowing: document.getElementById("btnToggleShadowing"),
    shadowingPanel: document.getElementById("shadowingPanel"),
    btnShadowRecord: document.getElementById("btnShadowRecord"),
    btnShadowPlayOrig: document.getElementById("btnShadowPlayOrig"),
    btnShadowPlayMine: document.getElementById("btnShadowPlayMine"),
    btnShadowAiEval: document.getElementById("btnShadowAiEval"),
    shadowStatusHint: document.getElementById("shadowStatusHint"),
    shadowEvalResult: document.getElementById("shadowEvalResult"),
    selectedPhraseRow: document.getElementById("selectedPhraseRow"),
    selectedPhraseText: document.getElementById("selectedPhraseText"),
    btnClearSelection: document.getElementById("btnClearSelection"),
    chatMessages: document.getElementById("chatMessages"),
    btnClearChat: document.getElementById("btnClearChat"),

    btnVoiceInterrupt: document.getElementById("btnVoiceInterrupt"),
    voiceBtnIcon: document.getElementById("voiceBtnIcon"),
    voiceBtnText: document.getElementById("voiceBtnText"),
    btnResumeReading: document.getElementById("btnResumeReading"),
    recordingBar: document.getElementById("recordingBar"),
    meterFill: document.getElementById("meterFill"),
    btnCancelRec: document.getElementById("btnCancelRec"),
    questionForm: document.getElementById("questionForm"),
    questionInput: document.getElementById("questionInput"),
    btnSendQuestion: document.getElementById("btnSendQuestion"),

    selectionToolbar: document.getElementById("selectionToolbar"),
    vocabHitPopover: document.getElementById("vocabHitPopover"),
    vocabPopWord: document.getElementById("vocabPopWord"),
    btnVocabPopSpeak: document.getElementById("btnVocabPopSpeak"),
    vocabPopMeaning: document.getElementById("vocabPopMeaning"),
    vocabPopSource: document.getElementById("vocabPopSource"),
    vocabPopSrsBadge: document.getElementById("vocabPopSrsBadge"),
    btnVocabPopKnown: document.getElementById("btnVocabPopKnown"),

    quickWordPopover: document.getElementById("quickWordPopover"),
    qwWord: document.getElementById("qwWord"),
    qwPhonetic: document.getElementById("qwPhonetic"),
    qwPos: document.getElementById("qwPos"),
    qwLemmaRow: document.getElementById("qwLemmaRow"),
    qwMeaning: document.getElementById("qwMeaning"),
    qwNuance: document.getElementById("qwNuance"),
    btnQwClose: document.getElementById("btnQwClose"),
    btnQwSpeak: document.getElementById("btnQwSpeak"),
    btnQwSave: document.getElementById("btnQwSave"),
    btnQwAskTutor: document.getElementById("btnQwAskTutor"),

    typographyPopover: document.getElementById("typographyPopover"),
    btnFontSmaller: document.getElementById("btnFontSmaller"),
    typoFontSizeLabel: document.getElementById("typoFontSizeLabel"),
    btnFontLarger: document.getElementById("btnFontLarger"),

    btnImportPdf: document.getElementById("btnImportPdf"),
    btnOpenExternal: document.getElementById("btnOpenExternal"),
    btnOpenExternalBanner: document.getElementById("btnOpenExternalBanner"),
    idePreviewBanner: document.getElementById("idePreviewBanner"),
    autoImportBanner: document.getElementById("autoImportBanner"),
    autoImportText: document.getElementById("autoImportText"),
    autoImportBarFill: document.getElementById("autoImportBarFill"),
    btnAutoImportDetail: document.getElementById("btnAutoImportDetail"),
    btnAutoImportStop: document.getElementById("btnAutoImportStop"),
    globalPdfDropOverlay: document.getElementById("globalPdfDropOverlay"),
    importModal: document.getElementById("importModal"),
    chkAutoParseOnDrop: document.getElementById("chkAutoParseOnDrop"),
    chkFastTextParse: document.getElementById("chkFastTextParse"),
    localPdfsBox: document.getElementById("localPdfsBox"),
    pdfDropZone: document.getElementById("pdfDropZone"),
    pdfFileInput: document.getElementById("pdfFileInput"),
    pdfWorkspace: document.getElementById("pdfWorkspace"),
    pdfFileNameLabel: document.getElementById("pdfFileNameLabel"),
    pdfMetaLabel: document.getElementById("pdfMetaLabel"),
    btnScanToc: document.getElementById("btnScanToc"),
    tocResultBox: document.getElementById("tocResultBox"),
    pageRangeInput: document.getElementById("pageRangeInput"),
    btnSelectAllPages: document.getElementById("btnSelectAllPages"),
    btnThumbPrev: document.getElementById("btnThumbPrev"),
    btnThumbNext: document.getElementById("btnThumbNext"),
    thumbRangeLabel: document.getElementById("thumbRangeLabel"),
    pdfThumbGrid: document.getElementById("pdfThumbGrid"),
    parseProgressBox: document.getElementById("parseProgressBox"),
    parseProgressText: document.getElementById("parseProgressText"),
    parseProgressFill: document.getElementById("parseProgressFill"),
    btnStopPdfParse: document.getElementById("btnStopPdfParse"),
    parseBatchLog: document.getElementById("parseBatchLog"),
    btnParseFullPdf: document.getElementById("btnParseFullPdf"),
    btnStartPdfParse: document.getElementById("btnStartPdfParse"),
    urlImportInput: document.getElementById("urlImportInput"),
    urlTitleInput: document.getElementById("urlTitleInput"),
    urlImportStatus: document.getElementById("urlImportStatus"),
    btnStartUrlImport: document.getElementById("btnStartUrlImport"),
    epubDropZone: document.getElementById("epubDropZone"),
    epubFileInput: document.getElementById("epubFileInput"),
    epubWorkspace: document.getElementById("epubWorkspace"),
    epubBookTitleLabel: document.getElementById("epubBookTitleLabel"),
    epubMetaLabel: document.getElementById("epubMetaLabel"),
    btnEpubSelectAll: document.getElementById("btnEpubSelectAll"),
    btnEpubSelectNone: document.getElementById("btnEpubSelectNone"),
    epubChapterList: document.getElementById("epubChapterList"),
    epubImportStatus: document.getElementById("epubImportStatus"),
    btnStartEpubImport: document.getElementById("btnStartEpubImport"),
    rawTitleInput: document.getElementById("rawTitleInput"),
    rawTextInput: document.getElementById("rawTextInput"),
    rawParseStatus: document.getElementById("rawParseStatus"),
    btnStartTextParse: document.getElementById("btnStartTextParse"),

    btnSettings: document.getElementById("btnSettings"),
    apiStatusDot: document.getElementById("apiStatusDot"),
    apiStatusLabel: document.getElementById("apiStatusLabel"),
    settingsModal: document.getElementById("settingsModal"),
    selectAiProvider: document.getElementById("selectAiProvider"),
    agSettingsBox: document.getElementById("agSettingsBox"),
    selectAgModel: document.getElementById("selectAgModel"),
    geminiApiDetails: document.getElementById("geminiApiDetails"),
    inputApiKey: document.getElementById("inputApiKey"),
    inputBaseUrl: document.getElementById("inputBaseUrl"),
    selectParseModel: document.getElementById("selectParseModel"),
    selectQaModel: document.getElementById("selectQaModel"),
    inputTtsModel: document.getElementById("inputTtsModel"),
    selectTtsVoice: document.getElementById("selectTtsVoice"),
    selectAccentMode: document.getElementById("selectAccentMode"),
    chkAutoSpeakReply: document.getElementById("chkAutoSpeakReply"),
    chkVoiceOralCoach: document.getElementById("chkVoiceOralCoach"),
    settingsTestResult: document.getElementById("settingsTestResult"),
    btnTestApi: document.getElementById("btnTestApi"),
    btnSaveSettings: document.getElementById("btnSaveSettings"),

    btnVocabDrawer: document.getElementById("btnVocabDrawer"),
    vocabCountBadge: document.getElementById("vocabCountBadge"),
    vocabModal: document.getElementById("vocabModal"),
    btnVocabModeList: document.getElementById("btnVocabModeList"),
    btnVocabModeSrs: document.getElementById("btnVocabModeSrs"),
    srsDueBadge: document.getElementById("srsDueBadge"),
    vocabTotalInfo: document.getElementById("vocabTotalInfo"),
    vocabListContainer: document.getElementById("vocabListContainer"),
    vocabSrsContainer: document.getElementById("vocabSrsContainer"),
    srsProgressText: document.getElementById("srsProgressText"),
    btnSrsPracticeAll: document.getElementById("btnSrsPracticeAll"),
    srsCardBox: document.getElementById("srsCardBox"),
    srsClozeSentence: document.getElementById("srsClozeSentence"),
    srsMeaningHint: document.getElementById("srsMeaningHint"),
    srsAnswerReveal: document.getElementById("srsAnswerReveal"),
    srsAnswerWord: document.getElementById("srsAnswerWord"),
    btnSrsSpeak: document.getElementById("btnSrsSpeak"),
    srsFullSentence: document.getElementById("srsFullSentence"),
    btnSrsShowAnswer: document.getElementById("btnSrsShowAnswer"),
    srsGradeBtns: document.getElementById("srsGradeBtns"),
    btnExportAnki: document.getElementById("btnExportAnki"),
    btnExportMd: document.getElementById("btnExportMd"),

    pdfOriginModal: document.getElementById("pdfOriginModal"),
    pdfOriginFileName: document.getElementById("pdfOriginFileName"),
    btnPdfModalToSplit: document.getElementById("btnPdfModalToSplit"),
    btnPdfOriginPrev: document.getElementById("btnPdfOriginPrev"),
    pdfOriginPageLabel: document.getElementById("pdfOriginPageLabel"),
    btnPdfOriginNext: document.getElementById("btnPdfOriginNext"),
    btnPdfOriginZoomOut: document.getElementById("btnPdfOriginZoomOut"),
    pdfOriginZoomLabel: document.getElementById("pdfOriginZoomLabel"),
    btnPdfOriginZoomIn: document.getElementById("btnPdfOriginZoomIn"),
    pdfOriginLoading: document.getElementById("pdfOriginLoading"),
    pdfOriginCanvas: document.getElementById("pdfOriginCanvas"),

    practiceModal: document.getElementById("practiceModal"),
    practiceArticleTitle: document.getElementById("practiceArticleTitle"),
    btnGenerateQuiz: document.getElementById("btnGenerateQuiz"),
    quizContainer: document.getElementById("quizContainer"),
    writingTargetChips: document.getElementById("writingTargetChips"),
    writingInput: document.getElementById("writingInput"),
    writingStatus: document.getElementById("writingStatus"),
    btnGradeWriting: document.getElementById("btnGradeWriting"),
    writingResultBox: document.getElementById("writingResultBox"),

    btnThemeToggle: document.getElementById("btnThemeToggle"),
    themeIcon: document.getElementById("themeIcon"),
    toastContainer: document.getElementById("toastContainer"),
  };

  // Utility Helpers
  function showToast(msg, durationMs = 3200, actionOpt = null) {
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

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderSimpleMarkdown(md) {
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

  function openModal(id) {
    document.getElementById(id)?.classList.remove("hidden");
  }

  function closeModal(id) {
    document.getElementById(id)?.classList.add("hidden");
  }

  function requireApiKeyOrOpenSettings() {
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

  function updateApiStatusIndicator() {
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

  // On-demand full-article hydration cache so initial bookshelf boot uses lightweight summary index
  const inflightArticleLoads = new Map();
  let fullSearchHydrationStarted = false;

  async function ensureFullArticleLoaded(articleId) {
    const idx = articles.findIndex((a) => a.id === articleId);
    if (idx < 0) return null;
    const art = articles[idx];
    if (!art._isSummary && Array.isArray(art.paragraphs) && art.paragraphs.length > 0) {
      return art;
    }
    if (inflightArticleLoads.has(articleId)) {
      return inflightArticleLoads.get(articleId);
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
        inflightArticleLoads.delete(articleId);
      });
    inflightArticleLoads.set(articleId, p);
    return p;
  }

  function hydrateFullSearchIndexInBackground() {
    if (fullSearchHydrationStarted) return;
    if (!articles.some((a) => a._isSummary)) {
      fullSearchHydrationStarted = true;
      return;
    }
    fullSearchHydrationStarted = true;
    fetch("/api/articles")
      .then((res) => (res.ok ? res.json() : null))
      .then((fullList) => {
        if (!Array.isArray(fullList)) return;
        const byId = new Map(fullList.map((item) => [item.id, item]));
        let updatedAny = false;
        for (const art of articles) {
          if (art._isSummary && byId.has(art.id)) {
            Object.assign(art, byId.get(art.id));
            art._isSummary = false;
            normalizeArticleRecord(art);
            updatedAny = true;
          }
        }
        if (updatedAny && shelfSearchQuery.trim().length > 0 && activeView === "shelf") {
          renderArticleShelf();
        }
      })
      .catch(() => {
        fullSearchHydrationStarted = false;
      });
  }

  // Persistence Calls to local backend server
  async function saveArticleToDisk(article) {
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

  async function saveVocabToDisk() {
    el.vocabCountBadge.textContent = String(vocabList.length);
    try {
      await fetch("/api/vocab", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(vocabList),
      });
    } catch (err) {
      console.warn("保存生词本失败:", err);
    }
  }

  // Flatten Sentences & Render Article
  function buildFlatSentences(article) {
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

  function getCategoryMeta(catName) {
    const found = CANONICAL_CATEGORIES.find((c) => c.id.toLowerCase() === String(catName || "").toLowerCase());
    return found || { id: catName || "Demo / Custom", zh: "自定义栏目", order: 50 };
  }

  function inferCanonicalCategory(art) {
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

  function inferPageNumber(art) {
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

  function inferIssueLabel(art) {
    if (art.issueTitle && String(art.issueTitle).trim()) return String(art.issueTitle).trim();
    const src = String(art.sourceFile || "");
    if (/5_December_2026/i.test(src)) return "The Economist · Dec 5th–11th 2026";
    if (/Demo|Built-in/i.test(src)) return "内置精读示范文章";
    return src || "未命名来源";
  }

  function getLanguageMeta(langCode) {
    const raw = String(langCode || "en-GB").trim();
    const exact = SUPPORTED_LANGUAGES.find((l) => l.code.toLowerCase() === raw.toLowerCase());
    if (exact) return exact;
    const base = raw.split(/[-_]/)[0].toLowerCase();
    const byBase = SUPPORTED_LANGUAGES.find((l) => l.code.split("-")[0].toLowerCase() === base);
    if (byBase) return byBase;
    return { code: raw || "en-GB", shortLabel: (base || "EN").toUpperCase(), label: raw || "Unknown", flag: "🌐", isCjk: false };
  }

  function inferLanguageCode(art) {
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

  function getArticleStats(art, langCode) {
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

  const DIFFICULTY_LABELS = {
    1: "入门",
    2: "基础",
    3: "进阶",
    4: "深度",
    5: "专家",
  };

  function normalizeDifficulty(val) {
    const n = Math.round(Number(val));
    if (Number.isFinite(n) && n >= 1 && n <= 5) return n;
    return 0;
  }

  function getDifficultyMeta(level) {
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

  function normalizeArticleRecord(art) {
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
  async function batchPatchArticles(ids, patch) {
    const cleanIds = Array.from(new Set((ids || []).map((x) => String(x || "").trim()).filter(Boolean)));
    if (cleanIds.length === 0 || !patch || typeof patch !== "object") return 0;

    const idSet = new Set(cleanIds);
    let touchedCurrent = false;

    for (const art of articles) {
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
      if (currentArticle && currentArticle.id === art.id) touchedCurrent = true;
    }

    if (touchedCurrent && currentArticle) {
      if (el.navReaderTitle) el.navReaderTitle.textContent = currentArticle.title;
      updateReaderDoneButton();
      updateReaderMorePopoverActions();
      if (!currentArticle._isSummary && activeView === "reader") {
        renderCurrentArticleBody();
      }
    }
    if (quickPeekArticleId && idSet.has(quickPeekArticleId) && el.quickPeekModal && !el.quickPeekModal.classList.contains("hidden")) {
      populateQuickPeekContent(quickPeekArticleId);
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

  function populateExistingIssuesDatalist() {
    if (!el.existingIssuesDatalist) return;
    const issues = Array.from(
      new Set(articles.map((a) => String(a.issueTitle || "").trim()).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));
    el.existingIssuesDatalist.innerHTML = issues
      .map((iss) => `<option value="${escapeHtml(iss)}"></option>`)
      .join("");
  }

  function updateReaderMorePopoverActions() {
    if (!currentArticle) return;
    if (el.btnToggleCurrentStar) {
      el.btnToggleCurrentStar.textContent = currentArticle.starred ? "★ 已在重点精读（点击取消）" : "⭐ 加入重点精读";
    }
    if (el.btnToggleCurrentArchive) {
      el.btnToggleCurrentArchive.textContent = currentArticle.archived ? "↺ 移回主书架" : "📥 移入归档箱";
    }
  }

  // Debounced reading & listening progress persistence (P0 #1)
  function scheduleProgressSave(art, sentIdx, totalSents) {
    if (!art || totalSents <= 0) return;
    art.lastSentenceIdx = Math.max(0, Math.min(totalSents - 1, sentIdx));
    const computedPct = Math.round(((art.lastSentenceIdx + 1) / totalSents) * 100);
    art.progressPct = art.studyStatus === "done" ? 100 : Math.max(1, Math.min(100, computedPct));
    if (progressSaveTimer) clearTimeout(progressSaveTimer);
    progressSaveTimer = setTimeout(() => {
      saveArticleToDisk(art);
    }, 800);
  }

  async function aiRateSingleArticle(articleId, triggerBtn = null) {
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
      if (currentArticle && currentArticle.id === art.id) {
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

  function closeAllStudioPopovers(exceptEl = null) {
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

  function toggleStudioPopover(popEl, triggerBtn) {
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

  function syncAudioSpeedBadge() {
    if (!el.audioSpeedBadge || !el.selectSpeed) return;
    const v = parseFloat(el.selectSpeed.value) || 1;
    el.audioSpeedBadge.textContent = `${Number.isInteger(v) ? v.toFixed(1) : v}x`;
  }

  function switchMainView(viewName) {
    activeView = viewName === "reader" ? "reader" : "shelf";
    closeAllStudioPopovers();
    if (activeView === "shelf") {
      stopAllPlayback();
    }
    if (el.shelfPage) el.shelfPage.classList.toggle("hidden", activeView !== "shelf");
    if (el.readerWorkspace) el.readerWorkspace.classList.toggle("hidden", activeView !== "reader");
    if (el.btnNavShelf) el.btnNavShelf.classList.toggle("active", activeView === "shelf");
    if (el.btnNavReader) el.btnNavReader.classList.toggle("active", activeView === "reader");
    if (activeView === "shelf") {
      renderArticleShelf();
    } else {
      // Pre-warm a standby Tutor worker matching the user's selected model so first Q&A streams with zero cold start
      window.GeminiService.warmAntigravityWorkers({ taskType: "ask", count: 1, fastParse: false });
    }
  }

  function populateLangSelectOptions() {
    if (!el.shelfLangSelect) return;
    const langs = Array.from(new Set(articles.map((a) => a.lang || "en-GB")));
    const prev = shelfLangFilter;
    el.shelfLangSelect.innerHTML =
      `<option value="ALL">全部语种</option>` +
      langs
        .map((code) => {
          const meta = getLanguageMeta(code);
          const cnt = articles.filter((a) => (a.lang || "en-GB") === code).length;
          return `<option value="${escapeHtml(code)}">${escapeHtml(meta.flag)} ${escapeHtml(meta.shortLabel)} · ${escapeHtml(meta.label.split(" (")[0])} (${cnt})</option>`;
        })
        .join("");
    if (langs.includes(prev)) {
      el.shelfLangSelect.value = prev;
    } else {
      shelfLangFilter = "ALL";
      el.shelfLangSelect.value = "ALL";
    }
  }

  function populateIssueSelectOptions() {
    if (!el.shelfIssueSelect) return;
    const issues = Array.from(new Set(articles.map((a) => a.issueTitle || "未命名来源")));
    const prev = shelfIssueFilter;
    el.shelfIssueSelect.innerHTML =
      `<option value="ALL">全部来源</option>` +
      issues
        .map((iss) => {
          const cnt = articles.filter((a) => a.issueTitle === iss).length;
          return `<option value="${escapeHtml(iss)}">${escapeHtml(iss)} (${cnt})</option>`;
        })
        .join("");
    if (issues.includes(prev)) {
      el.shelfIssueSelect.value = prev;
    } else {
      shelfIssueFilter = "ALL";
      el.shelfIssueSelect.value = "ALL";
    }
  }

  function matchArticleSearch(art, qLower) {
    if (!qLower) return { matched: true, matchZone: "" };
    if (
      String(art.title || "").toLowerCase().includes(qLower) ||
      String(art.subtitle || "").toLowerCase().includes(qLower)
    ) {
      return { matched: true, matchZone: "标题匹配" };
    }
    if (
      String(art.category || "").toLowerCase().includes(qLower) ||
      String(art.section || "").toLowerCase().includes(qLower) ||
      (art.tags || []).some((t) => String(t).toLowerCase().includes(qLower))
    ) {
      return { matched: true, matchZone: "分类/标签匹配" };
    }
    if (String(art.summary_zh || "").toLowerCase().includes(qLower)) {
      return { matched: true, matchZone: "导读匹配" };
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
      return { matched: true, matchZone: "核心词汇匹配" };
    }
    for (const p of art.paragraphs || []) {
      for (const s of p.sentences || []) {
        if (
          String(s.en || "").toLowerCase().includes(qLower) ||
          String(s.zh || "").toLowerCase().includes(qLower)
        ) {
          return { matched: true, matchZone: "正文原句匹配" };
        }
      }
    }
    return { matched: false, matchZone: "" };
  }

  function isViewingArchivedBucket() {
    return shelfSpecialBucket === "ARCHIVED" || shelfStatusFilter === "archived";
  }

  function isViewingStarredBucket() {
    return shelfSpecialBucket === "STARRED" || shelfStatusFilter === "starred";
  }

  function syncBatchActionBarUI() {
    const validIds = new Set(articles.map((a) => a.id));
    for (const id of Array.from(selectedShelfIds)) {
      if (!validIds.has(id)) selectedShelfIds.delete(id);
    }
    const selCount = selectedShelfIds.size;
    const showBar = isBatchMode || selCount > 0;
    if (el.batchActionBar) el.batchActionBar.classList.toggle("hidden", !showBar);
    if (el.btnToggleBatchMode) el.btnToggleBatchMode.classList.toggle("active", showBar);
    if (el.batchSelectedCount) el.batchSelectedCount.textContent = String(selCount);

    const selectedArts = articles.filter((a) => selectedShelfIds.has(a.id));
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
        lastFilteredArticleIds.length > 0 && lastFilteredArticleIds.every((id) => selectedShelfIds.has(id));
      el.btnBatchSelectAll.textContent = allVisSelected ? "取消全选" : "全选当前";
    }
  }

  function toggleShelfSelection(articleId, shiftKey = false) {
    if (!articleId) return;
    if (
      shiftKey &&
      lastClickedShelfId &&
      lastFilteredArticleIds.includes(lastClickedShelfId) &&
      lastFilteredArticleIds.includes(articleId)
    ) {
      const aIdx = lastFilteredArticleIds.indexOf(lastClickedShelfId);
      const bIdx = lastFilteredArticleIds.indexOf(articleId);
      const [from, to] = aIdx <= bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
      const shouldSelect = !selectedShelfIds.has(articleId);
      for (let i = from; i <= to; i++) {
        const id = lastFilteredArticleIds[i];
        if (shouldSelect) selectedShelfIds.add(id);
        else selectedShelfIds.delete(id);
      }
      isBatchMode = true;
    } else {
      if (selectedShelfIds.has(articleId)) selectedShelfIds.delete(articleId);
      else selectedShelfIds.add(articleId);
    }
    lastClickedShelfId = articleId;
    shelfFocusedId = articleId;
    renderArticleShelf();
  }

  async function toggleShelfArticleStar(articleId) {
    const art = articles.find((a) => a.id === articleId);
    if (!art) return;
    const nextStar = !art.starred;
    await batchPatchArticles([art.id], { starred: nextStar });
    showToast(nextStar ? `⭐ 已加入重点精读：《${art.title}》` : `已取消重点标记：《${art.title}》`, 2200);
  }

  async function archiveShelfArticleAndAdvance(articleId, inQuickPeek = false) {
    const art = articles.find((a) => a.id === articleId);
    if (!art) return;
    const prevArchived = Boolean(art.archived);
    const nextArchived = !prevArchived;

    // Determine next focus target before item leaves the current list
    const curPos = lastFilteredArticleIds.indexOf(articleId);
    let nextFocusId = "";
    if (curPos >= 0 && lastFilteredArticleIds.length > 1) {
      nextFocusId =
        curPos + 1 < lastFilteredArticleIds.length
          ? lastFilteredArticleIds[curPos + 1]
          : lastFilteredArticleIds[curPos - 1];
    }

    selectedShelfIds.delete(articleId);
    await batchPatchArticles([articleId], { archived: nextArchived });

    if (nextFocusId && lastFilteredArticleIds.includes(nextFocusId)) {
      shelfFocusedId = nextFocusId;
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

  function renderArticleShelf() {
    articles.forEach(normalizeArticleRecord);
    const activeMainArticles = articles.filter((a) => !a.archived);
    const starredCount = articles.filter((a) => a.starred && !a.archived).length;
    const archivedCount = articles.filter((a) => a.archived).length;
    if (el.navShelfCount) el.navShelfCount.textContent = String(activeMainArticles.length);

    if (el.btnDimCategory) el.btnDimCategory.classList.toggle("active", shelfSidebarDim === "category");
    if (el.btnDimIssue) el.btnDimIssue.classList.toggle("active", shelfSidebarDim === "issue");
    if (el.btnLayoutGrouped) el.btnLayoutGrouped.classList.toggle("active", shelfLayoutMode === "grouped");
    if (el.btnLayoutGrid) el.btnLayoutGrid.classList.toggle("active", shelfLayoutMode === "grid");
    if (el.btnLayoutList) el.btnLayoutList.classList.toggle("active", shelfLayoutMode === "list");

    populateLangSelectOptions();
    populateIssueSelectOptions();

    const qLower = shelfSearchQuery.trim().toLowerCase();
    if (el.btnClearSearch) {
      el.btnClearSearch.classList.toggle("hidden", !qLower);
    }

    const viewingArchived = isViewingArchivedBucket();
    const viewingStarred = isViewingStarredBucket();

    // 1. Pre-filter by Workflow Bucket, Language, Difficulty, Issue, Status, and Search Query
    const baseFiltered = [];
    const matchZones = new Map();

    for (const art of articles) {
      if (viewingArchived) {
        if (!art.archived) continue;
      } else {
        if (art.archived) continue;
      }
      if (viewingStarred && !art.starred) continue;

      if (shelfLangFilter !== "ALL" && (art.lang || "en-GB") !== shelfLangFilter) continue;
      if (shelfDifficultyFilter === "unrated" && art.difficulty > 0) continue;
      if (
        shelfDifficultyFilter !== "ALL" &&
        shelfDifficultyFilter !== "unrated" &&
        String(art.difficulty || 0) !== shelfDifficultyFilter
      ) {
        continue;
      }
      if (shelfIssueFilter !== "ALL" && art.issueTitle !== shelfIssueFilter) continue;
      if (shelfStatusFilter === "unread" && art.studyStatus === "done") continue;
      if (
        shelfStatusFilter === "reading" &&
        (art.studyStatus === "done" || !((art.progressPct || 0) > 0 || (art.lastSentenceIdx || 0) > 0))
      ) {
        continue;
      }
      if (shelfStatusFilter === "done" && art.studyStatus !== "done") continue;
      if (
        shelfStatusFilter === "notes" &&
        !((art.chatHistory && art.chatHistory.length > 0) || (art._noteCount || 0) > 0)
      ) {
        continue;
      }

      const m = matchArticleSearch(art, qLower);
      if (!m.matched) continue;
      if (m.matchZone && qLower) matchZones.set(art.id, m.matchZone);
      baseFiltered.push(art);
    }

    // 2. Build Left Navigation Rail: Smart Workflow Buckets + Dual Dimension (Category vs Issue)
    const bucketPool = viewingArchived ? articles.filter((a) => a.archived) : activeMainArticles;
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

    if (shelfCategoryFilter !== "ALL" && !orderedCats.includes(shelfCategoryFilter)) {
      shelfCategoryFilter = "ALL";
    }

    if (el.shelfCategoryList) {
      const isMainAllActive =
        !viewingArchived &&
        !viewingStarred &&
        shelfCategoryFilter === "ALL" &&
        (shelfSidebarDim !== "issue" || shelfIssueFilter === "ALL");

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
      if (shelfSidebarDim === "issue") {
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
            const isAct = shelfIssueFilter === iss;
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
              <button class="shelf-cat-btn ${shelfCategoryFilter === catId ? "active" : ""}" data-cat-id="${escapeHtml(catId)}">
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
          shelfSpecialBucket = bId;
          isInlineRenamingIssue = false;
          if (bId === "MAIN") {
            shelfCategoryFilter = "ALL";
            if (shelfSidebarDim === "issue") {
              shelfIssueFilter = "ALL";
              if (el.shelfIssueSelect) el.shelfIssueSelect.value = "ALL";
            }
            if (shelfStatusFilter === "starred" || shelfStatusFilter === "archived") {
              shelfStatusFilter = "ALL";
              if (el.shelfStatusSelect) el.shelfStatusSelect.value = "ALL";
            }
          } else if (bId === "STARRED") {
            if (shelfStatusFilter === "archived") {
              shelfStatusFilter = "ALL";
              if (el.shelfStatusSelect) el.shelfStatusSelect.value = "ALL";
            }
          } else if (bId === "ARCHIVED") {
            if (shelfStatusFilter === "starred") {
              shelfStatusFilter = "ALL";
              if (el.shelfStatusSelect) el.shelfStatusSelect.value = "ALL";
            }
          }
          renderArticleShelf();
        });
      });

      el.shelfCategoryList.querySelectorAll("[data-cat-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const pickedCat = btn.getAttribute("data-cat-id");
          shelfCategoryFilter = shelfCategoryFilter === pickedCat ? "ALL" : pickedCat;
          renderArticleShelf();
        });
      });

      el.shelfCategoryList.querySelectorAll("[data-issue-nav]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const pickedIss = btn.getAttribute("data-issue-nav") || "ALL";
          isInlineRenamingIssue = false;
          shelfIssueFilter = shelfIssueFilter === pickedIss ? "ALL" : pickedIss;
          if (el.shelfIssueSelect) el.shelfIssueSelect.value = shelfIssueFilter;
          renderArticleShelf();
        });
      });
    }

    // 3. Apply Category Filter & Sort
    let finalArticles =
      shelfCategoryFilter === "ALL"
        ? baseFiltered.slice()
        : baseFiltered.filter((a) => a.category === shelfCategoryFilter);

    finalArticles.sort((a, b) => {
      if (shelfSortOrder === "page_asc") {
        if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
        return String(a.title || "").localeCompare(String(b.title || ""));
      }
      if (shelfSortOrder === "diff_asc") {
        const da = a.difficulty || 99;
        const db = b.difficulty || 99;
        if (da !== db) return da - db;
        return a.pageNumber - b.pageNumber;
      }
      if (shelfSortOrder === "diff_desc") {
        const da = a.difficulty || 0;
        const db = b.difficulty || 0;
        if (da !== db) return db - da;
        return a.pageNumber - b.pageNumber;
      }
      if (shelfSortOrder === "short_first") {
        return (a._wordCount || 0) - (b._wordCount || 0);
      }
      if (shelfSortOrder === "long_first") {
        return (b._wordCount || 0) - (a._wordCount || 0);
      }
      return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    });

    lastFilteredArticleIds = finalArticles.map((a) => a.id);
    if (shelfFocusedId && !lastFilteredArticleIds.includes(shelfFocusedId)) {
      shelfFocusedId = "";
    }

    // 4. Stats Bar & Whole-Issue Quick Actions
    const totalDone = activeMainArticles.filter((a) => a.studyStatus === "done").length;
    const hasFilter =
      shelfSpecialBucket !== "MAIN" ||
      shelfCategoryFilter !== "ALL" ||
      shelfLangFilter !== "ALL" ||
      shelfDifficultyFilter !== "ALL" ||
      shelfIssueFilter !== "ALL" ||
      shelfStatusFilter !== "ALL" ||
      Boolean(qLower);

    if (el.shelfStatsSummary) {
      const langMeta = shelfLangFilter !== "ALL" ? getLanguageMeta(shelfLangFilter) : null;
      const diffFilterLabel =
        shelfDifficultyFilter === "unrated"
          ? "未评级"
          : shelfDifficultyFilter !== "ALL"
          ? getDifficultyMeta(shelfDifficultyFilter).shortLabel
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
        (shelfIssueFilter !== "ALL" ? ` · <strong>${escapeHtml(shelfIssueFilter)}</strong>` : "") +
        (shelfCategoryFilter !== "ALL" ? ` · <strong>${escapeHtml(shelfCategoryFilter)}</strong>` : "") +
        (qLower ? ` · 搜寻 <strong>"${escapeHtml(shelfSearchQuery.trim())}"</strong>` : "");
    }

    if (el.issueQuickActions) {
      const showIssueOps = shelfIssueFilter !== "ALL";
      el.issueQuickActions.classList.toggle("hidden", !showIssueOps);
      if (showIssueOps) {
        if (isInlineRenamingIssue) {
          el.issueQuickActions.innerHTML = `
            <span class="inline-rename-bar">
              <input type="text" id="inlineIssueRenameInput" class="inline-rename-input" value="${escapeHtml(
                shelfIssueFilter
              )}" placeholder="输入新刊期或合集名称" />
              <button type="button" id="btnConfirmIssueRename" class="btn btn-primary btn-sm">保存</button>
              <button type="button" id="btnCancelIssueRename" class="btn btn-ghost btn-sm">取消</button>
            </span>
          `;
          const renInput = document.getElementById("inlineIssueRenameInput");
          const doSaveRename = async () => {
            const nextName = String(renInput?.value || "").trim();
            const oldName = shelfIssueFilter;
            isInlineRenamingIssue = false;
            if (!nextName || nextName === oldName) {
              restoreIssueQuickActionsDom();
              renderArticleShelf();
              return;
            }
            const targetIds = articles.filter((a) => a.issueTitle === oldName).map((a) => a.id);
            restoreIssueQuickActionsDom();
            shelfIssueFilter = nextName;
            await batchPatchArticles(targetIds, { issueTitle: nextName });
            showToast(`✅ 已将刊期重命名为「${nextName}」（共 ${targetIds.length} 篇）`);
          };
          document.getElementById("btnConfirmIssueRename")?.addEventListener("click", doSaveRename);
          document.getElementById("btnCancelIssueRename")?.addEventListener("click", () => {
            isInlineRenamingIssue = false;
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
              isInlineRenamingIssue = false;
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
      let resumeCandidate = lastOpenedId ? articles.find((a) => a.id === lastOpenedId && isInProgress(a)) : null;
      if (!resumeCandidate) {
        resumeCandidate =
          articles
            .filter(isInProgress)
            .slice()
            .sort((a, b) => (b.progressPct || 0) - (a.progressPct || 0))[0] || null;
      }

      if (resumeCandidate && !qLower && !viewingArchived && resumeCandidate.id !== dismissedContinueId) {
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
          dismissedContinueId = resumeCandidate.id;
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

    const showCheckboxesOnCards = isBatchMode || selectedShelfIds.size > 0;

    function renderCardHtml(art) {
      const isCurrent = currentArticle && currentArticle.id === art.id;
      const isDone = art.studyStatus === "done";
      const isSelected = selectedShelfIds.has(art.id);
      const isFocused = shelfFocusedId === art.id;
      const noteTurns = art._noteCount || 0;
      const matchBadge = matchZones.get(art.id);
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
      const inQueue = playlistQueue.includes(art.id);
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
      const isCurrent = currentArticle && currentArticle.id === art.id;
      const isDone = art.studyStatus === "done";
      const isSelected = selectedShelfIds.has(art.id);
      const isFocused = shelfFocusedId === art.id;
      const matchBadge = matchZones.get(art.id);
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
            ${subDigest ? `<span class="list-col-sub">${escapeHtml(subDigest)}</span>` : ""}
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

    if (shelfLayoutMode === "list") {
      const allVisSelected =
        finalArticles.length > 0 && finalArticles.every((a) => selectedShelfIds.has(a.id));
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
          finalArticles.forEach((a) => selectedShelfIds.add(a.id));
          isBatchMode = true;
        } else {
          finalArticles.forEach((a) => selectedShelfIds.delete(a.id));
        }
        renderArticleShelf();
      });
    } else if (shelfLayoutMode === "grouped" && shelfSidebarDim === "issue" && shelfIssueFilter === "ALL") {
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
    } else if (shelfLayoutMode === "grouped" && shelfCategoryFilter === "ALL") {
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
        shelfFocusedId = id;
        if (
          ev.target.closest("button") ||
          ev.target.closest("input") ||
          ev.target.closest("[data-open-read]") ||
          ev.target.closest("[data-filter-tag]")
        ) {
          return;
        }
        if (ev.shiftKey || isBatchMode) {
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
        shelfSearchQuery = tagTxt;
        if (el.shelfSearchInput) el.shelfSearchInput.value = tagTxt;
        renderArticleShelf();
      });
    });

    el.shelfCardsContainer.querySelectorAll("[data-toggle-done]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-toggle-done");
        const art = articles.find((a) => a.id === id);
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

  function restoreIssueQuickActionsDom() {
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

  function bindIssueQuickActionButtons() {
    if (el.btnRenameIssue && !el.btnRenameIssue._bound) {
      el.btnRenameIssue._bound = true;
      el.btnRenameIssue.addEventListener("click", () => {
        if (shelfIssueFilter === "ALL") return;
        isInlineRenamingIssue = true;
        renderArticleShelf();
      });
    }
    if (el.btnArchiveIssue && !el.btnArchiveIssue._bound) {
      el.btnArchiveIssue._bound = true;
      el.btnArchiveIssue.addEventListener("click", async () => {
        if (shelfIssueFilter === "ALL") return;
        const targetIssue = shelfIssueFilter;
        const viewingArch = isViewingArchivedBucket();
        const nextArch = !viewingArch;
        const targetIds = articles
          .filter((a) => a.issueTitle === targetIssue && Boolean(a.archived) === viewingArch)
          .map((a) => a.id);
        if (targetIds.length === 0) return;
        shelfIssueFilter = "ALL";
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
              shelfIssueFilter = targetIssue;
              await batchPatchArticles(targetIds, { archived: viewingArch });
            },
          }
        );
      });
    }
  }

  // 1-Second Spacebar Quick Peek & Rapid Triage Modal
  function populateQuickPeekContent(articleId) {
    const art = articles.find((a) => a.id === articleId);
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
    const pos = lastFilteredArticleIds.indexOf(art.id);
    if (el.btnQpPrev) el.btnQpPrev.disabled = pos <= 0;
    if (el.btnQpNext) el.btnQpNext.disabled = pos < 0 || pos >= lastFilteredArticleIds.length - 1;
  }

  function openQuickPeekModal(articleId) {
    const art = articles.find((a) => a.id === articleId);
    if (!art) return;
    quickPeekArticleId = art.id;
    shelfFocusedId = art.id;
    populateQuickPeekContent(art.id);
    openModal("quickPeekModal");
    if (art._isSummary && !art.firstPreviewEn) {
      ensureFullArticleLoaded(art.id).then((loaded) => {
        if (loaded && quickPeekArticleId === art.id) {
          populateQuickPeekContent(art.id);
        }
      });
    }
  }

  function getEffectiveShelfTargetId() {
    if (shelfFocusedId && lastFilteredArticleIds.includes(shelfFocusedId)) return shelfFocusedId;
    if (currentArticle && lastFilteredArticleIds.includes(currentArticle.id)) return currentArticle.id;
    return lastFilteredArticleIds[0] || "";
  }

  function stepShelfFocus(delta, syncQuickPeek = false) {
    if (!lastFilteredArticleIds.length) return;
    const curId = syncQuickPeek && quickPeekArticleId ? quickPeekArticleId : shelfFocusedId;
    const curIdx = curId ? lastFilteredArticleIds.indexOf(curId) : -1;
    const nextIdx =
      curIdx < 0
        ? 0
        : Math.max(0, Math.min(lastFilteredArticleIds.length - 1, curIdx + delta));
    const nextId = lastFilteredArticleIds[nextIdx];
    if (!nextId) return;
    shelfFocusedId = nextId;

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
  function openBatchEditModal() {
    if (selectedShelfIds.size === 0) return;
    populateExistingIssuesDatalist();
    if (el.batchEditModalTitle) {
      el.batchEditModalTitle.textContent = `🏷️ 批量整理所选 ${selectedShelfIds.size} 篇文章`;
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

  async function mergeSelectedArticles() {
    if (selectedShelfIds.size < 2) {
      showToast("请至少勾选 2 篇需要合并的跨页文章");
      return;
    }
    const ids = Array.from(selectedShelfIds);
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
        return lastFilteredArticleIds.indexOf(a.id) - lastFilteredArticleIds.indexOf(b.id);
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
      articles = articles.filter((a) => !absorbedSet.has(a.id));
      selectedShelfIds.clear();
      isBatchMode = false;

      if (currentArticle && (currentArticle.id === primary.id || absorbedSet.has(currentArticle.id))) {
        await selectArticle(primary.id, activeView === "reader");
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

  async function batchAiRateSelected() {
    if (!requireApiKeyOrOpenSettings()) return;
    const ids = lastFilteredArticleIds.filter((id) => selectedShelfIds.has(id));
    const targets = ids.length ? ids : Array.from(selectedShelfIds);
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

  async function batchExportMarkdown() {
    const orderedIds = lastFilteredArticleIds.filter((id) => selectedShelfIds.has(id));
    const ids = orderedIds.length ? orderedIds : Array.from(selectedShelfIds);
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

  function commitPendingBatchDeletion(keepalive = false) {
    if (!pendingBatchDeletion) return;
    const { removedItems, timerId, insertedFallbackDemo } = pendingBatchDeletion;
    pendingBatchDeletion = null;
    clearTimeout(timerId);
    const ids = removedItems.map((it) => it.article.id);
    fetch("/api/articles/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete", ids }),
      keepalive,
    }).catch(() => {});
    if (insertedFallbackDemo && articles.length === 1 && articles[0].id === insertedFallbackDemo.id) {
      saveArticleToDisk(insertedFallbackDemo);
    }
  }

  function batchDeleteArticlesWithUndo(ids) {
    const idSet = new Set((ids || []).filter(Boolean));
    if (idSet.size === 0) return;
    commitPendingArticleDeletion(false);
    commitPendingBatchDeletion(false);

    const removedItems = [];
    for (let i = articles.length - 1; i >= 0; i--) {
      if (idSet.has(articles[i].id)) {
        removedItems.unshift({ article: articles[i], index: i });
        articles.splice(i, 1);
      }
    }
    if (removedItems.length === 0) return;

    for (const id of idSet) selectedShelfIds.delete(id);
    let insertedFallbackDemo = null;
    if (articles.length === 0) {
      insertedFallbackDemo = normalizeArticleRecord(structuredClone(window.SAMPLE_ECONOMIST_ARTICLE));
      articles = [insertedFallbackDemo];
    }
    if (currentArticle && idSet.has(currentArticle.id)) {
      selectArticle(articles[0].id, false);
    }
    renderArticleShelf();

    const timerId = setTimeout(() => {
      commitPendingBatchDeletion(false);
    }, 5500);
    pendingBatchDeletion = { removedItems, timerId, insertedFallbackDemo };

    showToast(`🗑 已批量移出 ${removedItems.length} 篇文章`, 5500, {
      label: "↩ 撤销",
      onAction: () => {
        if (!pendingBatchDeletion) return;
        clearTimeout(pendingBatchDeletion.timerId);
        if (insertedFallbackDemo) {
          articles = articles.filter((a) => a.id !== insertedFallbackDemo.id);
        }
        for (const item of removedItems) {
          const pos = Math.min(articles.length, Math.max(0, item.index));
          articles.splice(pos, 0, item.article);
          selectedShelfIds.add(item.article.id);
        }
        pendingBatchDeletion = null;
        renderArticleShelf();
        showToast(`已恢复全部 ${removedItems.length} 篇文章`, 2400);
      },
    });
  }

  function commitPendingArticleDeletion(keepalive = false) {
    commitPendingBatchDeletion(keepalive);
    if (!pendingArticleDeletion) return;
    const { article, timerId, insertedFallbackDemo } = pendingArticleDeletion;
    pendingArticleDeletion = null;
    clearTimeout(timerId);
    fetch(`/api/articles/${encodeURIComponent(article.id)}`, { method: "DELETE", keepalive }).catch(() => {});
    if (insertedFallbackDemo && articles.length === 1 && articles[0].id === insertedFallbackDemo.id) {
      saveArticleToDisk(insertedFallbackDemo);
    }
  }

  function deleteArticleWithUndo(articleId) {
    const idx = articles.findIndex((a) => a.id === articleId);
    if (idx < 0) return;
    // Commit any previous pending deletion before staging a new one
    commitPendingArticleDeletion(false);

    const removedArt = articles[idx];
    articles.splice(idx, 1);
    selectedShelfIds.delete(articleId);

    let insertedFallbackDemo = null;
    if (articles.length === 0) {
      insertedFallbackDemo = normalizeArticleRecord(structuredClone(window.SAMPLE_ECONOMIST_ARTICLE));
      articles = [insertedFallbackDemo];
    }
    if (currentArticle && currentArticle.id === removedArt.id) {
      selectArticle(articles[0].id, false);
    }
    renderArticleShelf();

    const shortTitle =
      removedArt.title && removedArt.title.length > 26 ? removedArt.title.slice(0, 26) + "…" : removedArt.title;
    const timerId = setTimeout(() => {
      commitPendingArticleDeletion(false);
    }, 5200);

    pendingArticleDeletion = { article: removedArt, index: idx, timerId, insertedFallbackDemo };

    showToast(`已移出《${shortTitle}》`, 5200, {
      label: "↩ 撤销",
      onAction: () => {
        if (!pendingArticleDeletion || pendingArticleDeletion.article.id !== removedArt.id) return;
        clearTimeout(pendingArticleDeletion.timerId);
        if (insertedFallbackDemo) {
          articles = articles.filter((a) => a.id !== insertedFallbackDemo.id);
        }
        const restoreAt = Math.min(articles.length, Math.max(0, idx));
        articles.splice(restoreAt, 0, removedArt);
        pendingArticleDeletion = null;
        renderArticleShelf();
        showToast("已恢复文章至书架", 2200);
      },
    });
  }

  function openCategoryEditorModal(articleId) {
    const art = articles.find((a) => a.id === articleId);
    if (!art) return;
    editingCategoryArticleId = art.id;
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

  function updateReaderDoneButton() {
    if (!el.btnToggleArticleDone || !currentArticle) return;
    const isDone = currentArticle.studyStatus === "done";
    el.btnToggleArticleDone.classList.toggle("active", isDone);
    el.btnToggleArticleDone.textContent = isDone ? "✓ 已精读" : "✓ 已学";
  }

  function isCurrentArticleFromPdf() {
    return Boolean(currentArticle && /\.pdf$/i.test(String(currentArticle.sourceFile || "")));
  }

  function updatePdfOriginButtonVisibility() {
    if (!el.btnTogglePdfOrigin) return;
    const hasPdf = isCurrentArticleFromPdf();
    el.btnTogglePdfOrigin.classList.toggle("hidden", !hasPdf);
    el.btnTogglePdfOrigin.classList.toggle("active", hasPdf && isPdfSplitOpen);
  }

  // Round 2 P0 #1: Inflection/lemma stemmer, 4-tier SRS mastery fading & quick inline word card
  function normalizeLatinStem(rawToken) {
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

  function getVocabSrsTier(vocabItem) {
    const lvl = Number(vocabItem?.srsLevel) || 0;
    if (vocabItem?.known || lvl >= 5) return 4;
    if (lvl === 4) return 3;
    if (lvl >= 2) return 2;
    return 1;
  }

  function getSortedVocabMatchers() {
    const seenPhrase = new Set();
    const phraseMatchers = [];
    const stemMap = new Map();

    for (let i = 0; i < vocabList.length && i < 500; i++) {
      const item = vocabList[i];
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

  function findVocabHitsInText(rawText, matcherBundle = null) {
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

  function renderSentenceBodyWithVocab(rawText, matcherBundle = null) {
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

  function computeArticleCoverageMeta(matcherBundle = null) {
    if (!currentArticle || !flatSentences.length) return { coveragePct: 100, activeHits: 0 };
    const bundle = matcherBundle || getSortedVocabMatchers();
    const matchedVocabIndices = new Set();
    let learningVocabHits = 0;
    const seenLearning = new Set();

    for (const s of flatSentences) {
      const hits = findVocabHitsInText(s.en, bundle);
      for (const h of hits) {
        matchedVocabIndices.add(h.vocabIdx);
        if ((h.srsTier || 1) <= 3 && !seenLearning.has(h.vocabIdx)) {
          seenLearning.add(h.vocabIdx);
          learningVocabHits++;
        }
      }
    }
    const denom = Math.max(20, currentArticle._wordCount || flatSentences.length * 14);
    const coveragePct = Math.max(70, Math.min(100, Math.round(((denom - learningVocabHits) / denom) * 100)));
    return { coveragePct, activeHits: matchedVocabIndices.size, learningHits: learningVocabHits };
  }

  function refreshSentenceVocabHighlights() {
    if (!currentArticle || !el.articleContainer) return;
    const bundle = getSortedVocabMatchers();
    el.articleContainer.querySelectorAll(".ed-sentence").forEach((span) => {
      const idx = parseInt(span.getAttribute("data-sent-idx"), 10);
      if (idx === activeKaraokeSentIdx) return;
      const bodySpan = span.querySelector(".ed-sent-body");
      const sentObj = flatSentences[idx];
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

  function showVocabHitPopover(markEl, vocabIdx) {
    const item = vocabList[vocabIdx];
    if (!item || !el.vocabHitPopover) return;
    hideQuickWordPopover();
    activePopoverVocabIdx = vocabIdx;
    activePopoverVocabWord = item.word || "";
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

  function hideVocabHitPopover() {
    if (el.vocabHitPopover) el.vocabHitPopover.classList.add("hidden");
  }

  function hideQuickWordPopover() {
    quickWordReqToken++;
    if (el.quickWordPopover) el.quickWordPopover.classList.add("hidden");
  }

  function extractClickedWordAtPoint(clientX, clientY) {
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

  function findInstantLocalWordMatch(rawWord) {
    const clean = String(rawWord || "").trim();
    const lower = clean.toLowerCase();
    const stem = normalizeLatinStem(lower);

    for (const v of currentArticle?.vocabulary || []) {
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

    for (const v of vocabList) {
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

  async function openQuickWordCard({ word, sentence = "", anchorRect = null }) {
    const cleanWord = String(word || "").trim();
    if (!cleanWord || !el.quickWordPopover) return;
    hideVocabHitPopover();
    const myReq = ++quickWordReqToken;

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
      activeQuickWordData = {
        word: data.word || cleanWord,
        lemma: data.lemma || "",
        phonetic: data.phonetic || "",
        pos: data.pos || "",
        meaning_zh: data.meaning_zh || "",
        nuance_zh: data.nuance_zh || "",
        sentence: sentence || flatSentences[currentSentenceIdx]?.en || "",
      };
      el.qwWord.textContent = activeQuickWordData.word;
      el.qwPhonetic.textContent = activeQuickWordData.phonetic ? `/${activeQuickWordData.phonetic.replace(/^\/|\/$/g, "")}/` : "";
      el.qwPos.textContent = activeQuickWordData.pos || "词条";
      el.qwPos.classList.toggle("hidden", !activeQuickWordData.pos);
      const showLemma =
        activeQuickWordData.lemma &&
        activeQuickWordData.lemma.toLowerCase() !== activeQuickWordData.word.toLowerCase();
      if (showLemma) {
        el.qwLemmaRow.textContent = `词根原形 (Lemma)：${activeQuickWordData.lemma}`;
        el.qwLemmaRow.classList.remove("hidden");
      } else {
        el.qwLemmaRow.classList.add("hidden");
      }
      el.qwMeaning.textContent = activeQuickWordData.meaning_zh;
      el.qwNuance.textContent = activeQuickWordData.nuance_zh;
      el.qwNuance.classList.toggle("hidden", !activeQuickWordData.nuance_zh);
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
        sentence: sentence || flatSentences[currentSentenceIdx]?.en || "",
        lang: currentArticle?.lang || "en-GB",
      });
      if (myReq !== quickWordReqToken) return;
      applyCardData(res || { word: cleanWord, meaning_zh: "未查到释义" });
      positionPopover();
    } catch (err) {
      if (myReq !== quickWordReqToken) return;
      el.qwPos.textContent = "提示";
      el.qwMeaning.textContent = "速查失败：" + err.message;
    }
  }

  // Word-level red karaoke highlighting is disabled during TTS so sentence text stays steady and eye-friendly.
  function clearActiveKaraoke() {
    activeKaraokeSentIdx = -1;
  }

  async function selectArticle(articleId, switchToReader = false) {
    stopAllPlayback();
    hideVocabHitPopover();
    hideQuickWordPopover();
    let found = articles.find((a) => a.id === articleId) || articles[0];
    if (!found) return;
    if (switchToReader && found._isSummary) {
      found = (await ensureFullArticleLoaded(found.id)) || found;
    }
    if (openParaZhArticleId !== found.id) {
      openParaZhArticleId = found.id;
      openParaZhSet.clear();
    }
    userDetachedScroll = false;
    el.btnFollowSpeaking?.classList.add("hidden");
    normalizeArticleRecord(found);
    currentArticle = found;
    if (switchToReader) {
      localStorage.setItem(LAST_OPENED_ART_KEY, currentArticle.id);
    }

    if (el.navReaderTitle) {
      el.navReaderTitle.textContent = currentArticle.title;
    }
    if (!switchToReader && currentArticle._isSummary) {
      // Lightweight pre-selection on initial shelf boot: skip rendering hidden reader DOM until user enters Reader
      if (activeView === "shelf") renderArticleShelf();
      return;
    }

    flatSentences = buildFlatSentences(currentArticle);
    const restoredIdx = Math.max(
      0,
      Math.min(Math.max(0, flatSentences.length - 1), currentArticle.lastSentenceIdx || 0)
    );
    currentSentenceIdx = restoredIdx;
    clearSelectedPhrase();

    updateReaderDoneButton();
    updateReaderMorePopoverActions();
    updatePdfOriginButtonVisibility();
    populateBrowserVoicePicker();
    renderCurrentArticleBody();
    renderChatHistory();
    syncMediaSessionMetadata();

    if (isPdfSplitOpen) {
      if (isCurrentArticleFromPdf()) {
        togglePdfSplitDrawer(true);
      } else {
        togglePdfSplitDrawer(false);
      }
    }

    if (switchToReader) {
      switchMainView("reader");
      updateAnchorSentenceUI(restoredIdx, restoredIdx > 0, false);
      requestAnimationFrame(() => updateReaderScrollProgress());
    } else {
      updateAnchorSentenceUI(restoredIdx, false, false);
      if (activeView === "shelf") {
        renderArticleShelf();
      }
    }
  }

  function renderCurrentArticleBody() {
    if (!currentArticle) return;
    let globalCounter = 0;
    const vocabMatchers = getSortedVocabMatchers();
    const annotations = currentArticle.annotations || {};

    const paragraphsHtml = (currentArticle.paragraphs || [])
      .map((p, pIdx) => {
        const paraNotes = [];
        const sentencesHtml = (p.sentences || [])
          .map((s) => {
            const idx = globalCounter++;
            const ann = annotations[String(idx)] || {};
            const hlCls = ann.color ? ` hl-${escapeHtml(ann.color)}` : "";
            if (ann.note) {
              paraNotes.push({ idx, note: ann.note });
            }
            return `<span class="ed-sentence${hlCls}" data-sent-idx="${idx}"><sup class="ed-sentence-num" data-play-sent="${idx}" title="点击朗读本句（Shift+点击从本句连续朗读）">${idx + 1}</sup><span class="ed-sent-body">${renderSentenceBodyWithVocab(
              s.en,
              vocabMatchers
            )}</span></span> `;
          })
          .join("");

        const notesHtml = paraNotes
          .map(
            (n) => `
            <div class="ed-user-note" data-note-sent="${n.idx}">
              <div><strong>📝 句 #${n.idx + 1} 批注：</strong>${escapeHtml(n.note)}</div>
              <div class="ed-user-note-actions">
                <button type="button" class="btn-mini" data-edit-note="${n.idx}">编辑</button>
                <button type="button" class="btn-mini" data-del-note="${n.idx}">删除</button>
              </div>
            </div>`
          )
          .join("");

        const zhJoined = (p.sentences || [])
          .map((s) => escapeHtml(s.zh || ""))
          .filter(Boolean)
          .join(" ");

        const paraToggleBtn = zhJoined
          ? `<button type="button" class="ed-para-zh-btn" data-toggle-para-zh="${pIdx}" title="单独展开或收起本段中文译文">译</button>`
          : "";
        const openCls = openParaZhSet.has(pIdx) ? " para-zh-open" : "";

        return `
          <div class="ed-paragraph${openCls}" data-para-idx="${pIdx}">
            <div class="ed-en-block">${sentencesHtml}${paraToggleBtn}</div>
            ${notesHtml}
            ${zhJoined ? `<div class="ed-zh-block">${zhJoined}</div>` : ""}
          </div>
        `;
      })
      .join("");

    const vocabHtml =
      currentArticle.vocabulary && currentArticle.vocabulary.length > 0
        ? `
      <div class="ed-vocab-section">
        <div class="ed-vocab-heading">📌 AI 提炼的地道表达与句法亮点</div>
        <div class="vocab-cards-grid">
          ${currentArticle.vocabulary
            .map(
              (v, vIdx) => `
            <div class="vocab-card">
              <div class="vocab-card-top">
                <span class="vocab-word">${escapeHtml(v.word)}</span>
                <span class="vocab-phonetic">${escapeHtml(v.phonetic || "")}</span>
              </div>
              <div class="vocab-meaning">${escapeHtml(v.meaning_zh)}</div>
              <div class="vocab-note">${escapeHtml(v.economist_usage || "")}</div>
              <div class="vocab-card-actions">
                <button class="btn-mini" data-vocab-speak="${vIdx}">🔊 朗读</button>
                <button class="btn-mini" data-vocab-save="${vIdx}">⭐ 加入生词本</button>
              </div>
            </div>
          `
            )
            .join("")}
        </div>
      </div>
    `
        : "";

    const readerLangMeta = getLanguageMeta(currentArticle.lang);
    const readerDiffMeta = getDifficultyMeta(currentArticle.difficulty);
    const covMeta = computeArticleCoverageMeta(vocabMatchers);
    const coverageBadgeHtml = `<span class="badge-coverage" id="articleCoverageBadge" title="基于你生词本中的待掌握词条估算本文熟词覆盖度">📊 熟词覆盖 ${
      covMeta.coveragePct
    }%${covMeta.activeHits > 0 ? ` · 命中生词本 ${covMeta.activeHits} 词` : ""}</span>`;
    const readerDiffHtml = readerDiffMeta.level
      ? `<span class="badge-diff ${readerDiffMeta.cls}" title="${escapeHtml(
          currentArticle.difficulty_reason || readerDiffMeta.fullLabel
        )}">${escapeHtml(readerDiffMeta.fullLabel)}</span>` +
        (currentArticle.difficulty_reason
          ? `<span class="ed-diff-reason">${escapeHtml(currentArticle.difficulty_reason)}</span>`
          : "")
      : `<button class="badge-diff-btn" id="btnReaderAiRate">✨ AI 评定难度</button>`;
    el.articleContainer.innerHTML = `
      <div class="ed-top-rule"></div>
      <div class="ed-section">
        <span>${escapeHtml(currentArticle.section || currentArticle.category || "Article")}${
      currentArticle.pageRange ? ` · ${escapeHtml(currentArticle.pageRange)}` : ""
    }</span>
      </div>
      <h1 class="ed-title">${escapeHtml(currentArticle.title)}</h1>
      ${currentArticle.subtitle ? `<p class="ed-subtitle">${escapeHtml(currentArticle.subtitle)}</p>` : ""}
      <div class="ed-meta-row">
        <span class="badge-lang">${escapeHtml(readerLangMeta.flag)} ${escapeHtml(readerLangMeta.shortLabel)}</span>
        ${readerDiffHtml}
        ${coverageBadgeHtml}
      </div>
      ${
        currentArticle.summary_zh
          ? `<div class="ed-summary-box">
               <div class="ed-summary-title">📖 中文背景导读</div>
               <div>${escapeHtml(currentArticle.summary_zh)}</div>
             </div>`
          : ""
      }
      ${paragraphsHtml}
      ${vocabHtml}
    `;

    // Bind reader header AI difficulty rating button if article is unrated
    const readerRateBtn = document.getElementById("btnReaderAiRate");
    if (readerRateBtn) {
      readerRateBtn.addEventListener("click", () => {
        aiRateSingleArticle(currentArticle.id, readerRateBtn);
      });
    }

    // Bind sentence superscript number click for intentional playback (Shift+Click for continuous)
    el.articleContainer.querySelectorAll("[data-play-sent]").forEach((numEl) => {
      numEl.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const sIdx = parseInt(numEl.getAttribute("data-play-sent"), 10);
        if (Number.isNaN(sIdx)) return;
        updateAnchorSentenceUI(sIdx, false, true);
        playSentenceAt(sIdx, Boolean(ev.shiftKey));
      });
    });

    // Bind per-paragraph translation toggle in monolingual mode (P1-6)
    el.articleContainer.querySelectorAll("[data-toggle-para-zh]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const pIdx = parseInt(btn.getAttribute("data-toggle-para-zh"), 10);
        if (Number.isNaN(pIdx)) return;
        const paraEl = btn.closest(".ed-paragraph");
        if (!paraEl) return;
        const nowOpen = !paraEl.classList.contains("para-zh-open");
        paraEl.classList.toggle("para-zh-open", nowOpen);
        if (nowOpen) openParaZhSet.add(pIdx);
        else openParaZhSet.delete(pIdx);
      });
    });

    // Bind sentence click & natural double-click word lookup (P0-1)
    el.articleContainer.querySelectorAll(".ed-sentence").forEach((span) => {
      const idx = parseInt(span.getAttribute("data-sent-idx"), 10);
      span.addEventListener("click", (ev) => {
        if (ev.target.closest("[data-play-sent]") || ev.target.closest("[data-toggle-para-zh]")) return;
        if (ev.altKey) {
          ev.preventDefault();
          ev.stopPropagation();
          updateAnchorSentenceUI(idx, false, true);
          const picked = extractClickedWordAtPoint(ev.clientX, ev.clientY);
          if (picked) {
            openQuickWordCard({
              word: picked.word,
              sentence: flatSentences[idx]?.en || "",
              anchorRect: picked.rect,
            });
          }
          return;
        }
        const vocabHit = ev.target.closest(".ed-vocab-hit");
        if (vocabHit) {
          ev.stopPropagation();
          const vIdx = parseInt(vocabHit.getAttribute("data-vocab-hit"), 10);
          showVocabHitPopover(vocabHit, vIdx);
          updateAnchorSentenceUI(idx, false, true);
          return;
        }
        // Don't override if user is dragging a text selection
        const sel = window.getSelection();
        if (sel && sel.toString().trim().length > 0) return;
        updateAnchorSentenceUI(idx, false, true);
        if (isPlayingArticle) {
          playSentenceAt(idx, true);
        }
      });

      span.addEventListener("dblclick", (ev) => {
        if (ev.target.closest("[data-play-sent]") || ev.target.closest("[data-toggle-para-zh]")) return;
        const sel = window.getSelection();
        const rawSel = sel ? sel.toString().trim() : "";
        const cleanWord = rawSel.replace(/^['"“”‘’(\[{]+|['"“”‘’)\]}.,!?;:]+$/g, "").trim();
        if (cleanWord && cleanWord.length >= 2 && cleanWord.length <= 36 && !/\s/.test(cleanWord)) {
          lastDblClickLookupTs = Date.now();
          el.selectionToolbar.classList.add("hidden");
          updateAnchorSentenceUI(idx, false, true);
          const anchorRect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
          openQuickWordCard({
            word: cleanWord,
            sentence: flatSentences[idx]?.en || "",
            anchorRect,
          });
        }
      });
    });

    // Bind hover preview on in-text saved vocabulary highlights
    el.articleContainer.querySelectorAll(".ed-vocab-hit").forEach((markEl) => {
      markEl.addEventListener("mouseenter", () => {
        const vIdx = parseInt(markEl.getAttribute("data-vocab-hit"), 10);
        showVocabHitPopover(markEl, vIdx);
      });
    });

    // Bind click-to-toggle peek on blurred Chinese translation blocks
    el.articleContainer.querySelectorAll(".ed-zh-block").forEach((zhEl) => {
      zhEl.addEventListener("click", () => {
        if (document.body.classList.contains("blur-zh")) {
          zhEl.classList.toggle("peek-revealed");
        }
      });
    });

    // Bind personal sentence note edit/delete buttons
    el.articleContainer.querySelectorAll("[data-edit-note]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sIdx = parseInt(btn.getAttribute("data-edit-note"), 10);
        openInlineSentenceNoteEditor(sIdx);
      });
    });
    el.articleContainer.querySelectorAll("[data-del-note]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const sIdx = parseInt(btn.getAttribute("data-del-note"), 10);
        if (!currentArticle?.annotations?.[String(sIdx)]) return;
        delete currentArticle.annotations[String(sIdx)].note;
        if (!currentArticle.annotations[String(sIdx)].color) {
          delete currentArticle.annotations[String(sIdx)];
        }
        await saveArticleToDisk(currentArticle);
        renderCurrentArticleBody();
        updateAnchorSentenceUI(currentSentenceIdx, false, false);
        showToast("已删除该句批注");
      });
    });

    // Bind bottom vocab card actions
    el.articleContainer.querySelectorAll("[data-vocab-speak]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const v = currentArticle.vocabulary[parseInt(btn.getAttribute("data-vocab-speak"), 10)];
        if (v) speakSnippet(v.word, false, btn);
      });
    });

    el.articleContainer.querySelectorAll("[data-vocab-save]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const v = currentArticle.vocabulary[parseInt(btn.getAttribute("data-vocab-save"), 10)];
        if (v) {
          const wLower = String(v.word || "").toLowerCase();
          const hitSent = flatSentences.find((s) => String(s.en || "").toLowerCase().includes(wLower));
          addVocabEntry({
            word: v.word,
            meaning_zh: `${v.meaning_zh} (${v.economist_usage || ""})`,
            source_sentence: hitSent ? hitSent.en : currentArticle.subtitle || currentArticle.title,
            article_title: currentArticle.title,
          });
        }
      });
    });
  }

  function scrollSentenceComfortably(span, forceCenter = false) {
    if (!span || !el.readerPane) return;
    const paneRect = el.readerPane.getBoundingClientRect();
    if (!paneRect.height) return;
    const spanRect = span.getBoundingClientRect();
    const topSafe = paneRect.top + 66;
    const bottomSafe = paneRect.bottom - Math.max(92, paneRect.height * 0.24);
    if (!forceCenter && spanRect.top >= topSafe && spanRect.bottom <= bottomSafe) {
      return;
    }
    const targetOffset = forceCenter ? paneRect.height * 0.36 : paneRect.height * 0.28;
    const delta = spanRect.top - (paneRect.top + targetOffset);
    programmaticScrollUntil = Date.now() + 580;
    el.readerPane.scrollTo({
      top: Math.max(0, el.readerPane.scrollTop + delta),
      behavior: "smooth",
    });
  }

  function updateReaderScrollProgress() {
    if (!el.readerPane) return;
    const maxScroll = el.readerPane.scrollHeight - el.readerPane.clientHeight;
    const pct = maxScroll <= 2 ? 100 : Math.min(100, Math.max(0, (el.readerPane.scrollTop / maxScroll) * 100));
    if (el.readerScrollProgressFill) {
      el.readerScrollProgressFill.style.width = `${pct.toFixed(1)}%`;
    }

    if (!isPlayingArticle || Date.now() <= programmaticScrollUntil) return;
    const activeSpan = el.articleContainer?.querySelector(`.ed-sentence[data-sent-idx="${currentSentenceIdx}"]`);
    if (!activeSpan) return;
    const paneRect = el.readerPane.getBoundingClientRect();
    const sRect = activeSpan.getBoundingClientRect();
    const outOfView = sRect.bottom < paneRect.top + 56 || sRect.top > paneRect.bottom - 24;
    if (outOfView) {
      userDetachedScroll = true;
      if (el.btnFollowSpeaking) {
        el.btnFollowSpeaking.textContent = `📍 回到第 #${currentSentenceIdx + 1} 句`;
        el.btnFollowSpeaking.classList.remove("hidden");
      }
    } else if (userDetachedScroll) {
      userDetachedScroll = false;
      el.btnFollowSpeaking?.classList.add("hidden");
    }
  }

  function jumpToSentenceAndFlash(targetIdx) {
    if (!flatSentences.length) return;
    const clamped = Math.max(0, Math.min(flatSentences.length - 1, targetIdx));
    userDetachedScroll = false;
    el.btnFollowSpeaking?.classList.add("hidden");
    updateAnchorSentenceUI(clamped, false, true);
    const span = el.articleContainer?.querySelector(`.ed-sentence[data-sent-idx="${clamped}"]`);
    if (span) {
      scrollSentenceComfortably(span, true);
      span.classList.remove("flash-locate");
      void span.offsetWidth;
      span.classList.add("flash-locate");
      setTimeout(() => span.classList.remove("flash-locate"), 1200);
    }
  }

  function updateAnchorSentenceUI(idx, scrollIntoView = true, persistProgress = true) {
    if (!flatSentences.length) return;
    const clamped = Math.max(0, Math.min(flatSentences.length - 1, idx));
    const prevIdx = currentSentenceIdx;
    currentSentenceIdx = clamped;

    if (prevIdx !== clamped) {
      resetShadowingRecordingState();
    }

    let activeSpan = null;
    el.articleContainer.querySelectorAll(".ed-sentence").forEach((span) => {
      const sIdx = parseInt(span.getAttribute("data-sent-idx"), 10);
      const isAct = sIdx === clamped;
      span.classList.toggle("active", isAct);
      if (isAct) activeSpan = span;
    });

    if (activeSpan && scrollIntoView) {
      if (isPlayingArticle && userDetachedScroll) {
        if (el.btnFollowSpeaking) {
          el.btnFollowSpeaking.textContent = `📍 回到第 #${clamped + 1} 句`;
          el.btnFollowSpeaking.classList.remove("hidden");
        }
      } else {
        scrollSentenceComfortably(activeSpan, false);
      }
    }

    const sentObj = flatSentences[clamped];
    el.anchorIndexLabel.textContent = `#${clamped + 1} / ${flatSentences.length}`;
    el.anchorSentenceText.textContent = sentObj ? sentObj.en : "";

    if (isDictationActive) {
      syncDictationPanelToSentence();
    }

    if (persistProgress && currentArticle) {
      localStorage.setItem(LAST_OPENED_ART_KEY, currentArticle.id);
      scheduleProgressSave(currentArticle, clamped, flatSentences.length);
    }
  }

  // Gemini TTS Audio Queue & N+1 Prefetching
  function getSentenceCacheKey(articleId, sentIdx) {
    return `${articleId}_s${sentIdx}`;
  }

  let audioGestureUnlocked = false;
  const SILENT_WAV_DATA_URI =
    "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

  function unlockAudioElements() {
    if (audioGestureUnlocked) return;
    audioGestureUnlocked = true;
    for (const a of [articleAudio, tutorAudio]) {
      try {
        a.src = SILENT_WAV_DATA_URI;
        const p = a.play();
        if (p && typeof p.then === "function") {
          p.then(() => a.pause()).catch(() => {});
        }
      } catch {}
    }
  }

  function updatePlayButtonUI() {
    if (isPlayingArticle) {
      el.playBtnIcon.textContent = "⏸";
      el.playBtnLabel.textContent = "暂停";
    } else {
      el.playBtnIcon.textContent = "▶";
      el.playBtnLabel.textContent = "朗读";
    }
  }

  function shouldUseBrowserTts() {
    const mode = el.selectTtsEngine ? el.selectTtsEngine.value : "auto";
    if (mode === "browser") return true;
    if (mode === "gemini") return false;
    const s = window.GeminiService.getSettings();
    return !s.apiKey;
  }

  async function openInSystemBrowser() {
    showToast("正在用系统默认浏览器打开 http://localhost:8765/（支持真实声音与麦克风）…", 4500);
    try {
      const res = await fetch("/api/open-browser", { method: "POST" });
      if (!res.ok) throw new Error("HTTP " + res.status);
    } catch {
      showToast("请手动在 Chrome / Edge 地址栏打开 http://localhost:8765/", 5000);
    }
  }

  const NEURAL_VOICE_RE =
    /Natural|Online|Google|Nanami|Keita|Denise|Henri|Katja|Conrad|Elvira|SunHi|Sonia|Ryan|Libby|Xiaoxiao|Yunxi|Aria|Jenny|Isabella|Camille|Helena|Paulo/i;
  const VOICE_PREF_STORAGE_KEY = "ai_reader_preferred_voices_v1";

  function getSavedVoicePrefs() {
    try {
      return JSON.parse(localStorage.getItem(VOICE_PREF_STORAGE_KEY) || "{}") || {};
    } catch {
      return {};
    }
  }

  function saveVoicePrefForLang(langCode, voiceName) {
    const prefs = getSavedVoicePrefs();
    const key = String(langCode || "en-GB").toLowerCase();
    if (voiceName) {
      prefs[key] = voiceName;
    } else {
      delete prefs[key];
    }
    localStorage.setItem(VOICE_PREF_STORAGE_KEY, JSON.stringify(prefs));
  }

  function populateBrowserVoicePicker() {
    if (!el.selectBrowserVoice) return;
    const langCode = String(currentArticle?.lang || "en-GB").trim();
    const base = langCode.split(/[-_]/)[0].toLowerCase();
    const allVoices = window.speechSynthesis ? window.speechSynthesis.getVoices() || [] : [];
    const matching = allVoices.filter(
      (v) => String(v.lang || "").split(/[-_]/)[0].toLowerCase() === base
    );
    const pool = (matching.length > 0 ? matching : allVoices).slice().sort((a, b) => {
      const aExact = String(a.lang || "").replace("_", "-").toLowerCase() === langCode.toLowerCase() ? 0 : 1;
      const bExact = String(b.lang || "").replace("_", "-").toLowerCase() === langCode.toLowerCase() ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      const aNeural = NEURAL_VOICE_RE.test(a.name) ? 0 : 1;
      const bNeural = NEURAL_VOICE_RE.test(b.name) ? 0 : 1;
      if (aNeural !== bNeural) return aNeural - bNeural;
      return String(a.name).localeCompare(String(b.name));
    });

    const prefs = getSavedVoicePrefs();
    const savedName = prefs[langCode.toLowerCase()] || prefs[base] || "";

    el.selectBrowserVoice.innerHTML =
      `<option value="">自动优选 (${escapeHtml(getLanguageMeta(langCode).shortLabel)})</option>` +
      pool
        .map((v) => {
          const cleanLabel = String(v.name || "")
            .replace(/^Microsoft\s+/i, "")
            .replace(/\s+Online\s*\(Natural\)\s*-\s*.+$/i, " (Natural)");
          return `<option value="${escapeHtml(v.name)}">${escapeHtml(cleanLabel)} [${escapeHtml(v.lang)}]</option>`;
        })
        .join("");

    if (savedName && pool.some((v) => v.name === savedName)) {
      el.selectBrowserVoice.value = savedName;
    } else {
      el.selectBrowserVoice.value = "";
    }
  }

  function pickPreferredBrowserVoice(voices, targetLang) {
    if (!voices || !voices.length) return null;
    const norm = String(
      typeof targetLang === "boolean" ? (targetLang ? "zh-CN" : "en-GB") : targetLang || "en-GB"
    ).trim();
    const base = norm.split(/[-_]/)[0].toLowerCase();

    const prefs = getSavedVoicePrefs();
    const preferredName = prefs[norm.toLowerCase()] || prefs[base];
    if (preferredName) {
      const userChosen = voices.find((v) => v.name === preferredName);
      if (userChosen) return userChosen;
    }

    const exactMatch = (v) => String(v.lang || "").replace("_", "-").toLowerCase() === norm.toLowerCase();
    const baseMatch = (v) => String(v.lang || "").split(/[-_]/)[0].toLowerCase() === base;

    return (
      voices.find((v) => exactMatch(v) && NEURAL_VOICE_RE.test(v.name)) ||
      voices.find((v) => exactMatch(v)) ||
      voices.find((v) => baseMatch(v) && NEURAL_VOICE_RE.test(v.name)) ||
      voices.find((v) => baseMatch(v)) ||
      voices[0]
    );
  }

  async function speakViaLocalEngine(
    targetAudioEl,
    text,
    rate,
    targetLang,
    myToken,
    onEnded,
    onError,
    karaokeSentIdx = -1
  ) {
    const langCode = String(
      typeof targetLang === "boolean" ? (targetLang ? "zh-CN" : "en-GB") : targetLang || "en-GB"
    ).trim();
    const voices =
      !navigator.webdriver && window.speechSynthesis ? window.speechSynthesis.getVoices() || [] : [];
    if (voices.length > 0) {
      window.speechSynthesis.cancel();
      // Keep steady sentence-level highlight without flashing word-level red highlights for eye comfort
      const utter = new SpeechSynthesisUtterance(text);
      const chosenVoice = pickPreferredBrowserVoice(voices, langCode);
      if (chosenVoice) {
        utter.voice = chosenVoice;
        utter.lang = chosenVoice.lang;
      } else {
        utter.lang = langCode;
      }
      utter.rate = rate || 1.0;
      utter.onend = () => {
        if (myToken !== undefined && myToken !== playbackSessionToken) return;
        clearActiveKaraoke();
        onEnded();
      };
      utter.onerror = (ev) => {
        if (ev.error === "canceled" || ev.error === "interrupted") return;
        if (myToken !== undefined && myToken !== playbackSessionToken) return;
        clearActiveKaraoke();
        onError(new Error("浏览器语音朗读出错: " + (ev.error || "unknown")));
      };
      window.speechSynthesis.speak(utter);
      return;
    }

    try {
      const res = await fetch("/api/local-tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, lang: langCode, preferChinese: langCode.toLowerCase().startsWith("zh") }),
      });
      if (!res.ok) throw new Error("本地语音服务返回 HTTP " + res.status);
      const blob = await res.blob();
      if (myToken !== undefined && myToken !== playbackSessionToken) return;
      const url = URL.createObjectURL(blob);
      targetAudioEl.src = url;
      targetAudioEl.playbackRate = rate || 1.0;
      targetAudioEl.onended = () => {
        URL.revokeObjectURL(url);
        onEnded();
      };
      await targetAudioEl.play();
    } catch (err) {
      onError(err);
    }
  }

  function stopAllPlayback() {
    playbackSessionToken++;
    isPlayingArticle = false;
    clearActiveKaraoke();
    articleAudio.ontimeupdate = null;
    articleAudio.pause();
    tutorAudio.pause();
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    userDetachedScroll = false;
    el.btnFollowSpeaking?.classList.add("hidden");
    el.btnPlayPause?.classList.remove("is-synthesizing");
    updatePlayButtonUI();
  }

  function pauseForInterruption() {
    if (isPlayingArticle) {
      wasPlayingBeforeInterrupt = true;
      el.btnResumeReading.classList.remove("hidden");
    }
    stopAllPlayback();
    el.ttsStatusText.textContent = "已暂停朗读 · 等待你提问";
  }

  async function playSentenceAt(idx, continuous = true) {
    if (!currentArticle || !flatSentences[idx]) return;
    unlockAudioElements();
    const engineMode = el.selectTtsEngine ? el.selectTtsEngine.value : "auto";
    const useLocal = shouldUseBrowserTts();
    if (!useLocal && !requireApiKeyOrOpenSettings()) return;

    tutorAudio.pause();
    articleAudio.ontimeupdate = null;
    if (window.speechSynthesis) window.speechSynthesis.cancel();

    const myToken = ++playbackSessionToken;
    isPlayingArticle = continuous;
    wasPlayingBeforeInterrupt = false;
    el.btnResumeReading.classList.add("hidden");
    updatePlayButtonUI();
    updateAnchorSentenceUI(idx, true);

    const sent = flatSentences[idx];
    const rate = parseFloat(el.selectSpeed.value) || 1.0;
    lastSentenceStartMs = Date.now();

    const handleArticleEndOrNextQueue = async () => {
      if (playlistQueue.length > 0 && playlistQueue[0] === currentArticle.id) {
        playlistQueue.shift();
      }
      updatePlaylistQueueUI();
      while (playlistQueue.length > 0) {
        const nextArtId = playlistQueue.shift();
        updatePlaylistQueueUI();
        if (articles.some((a) => a.id === nextArtId) && nextArtId !== currentArticle.id) {
          await selectArticle(nextArtId, true);
          showToast(`📻 连播下一篇：《${currentArticle.title}》`);
          playSentenceAt(0, true);
          return;
        }
      }
      isPlayingArticle = false;
      updatePlayButtonUI();
      el.ttsStatusText.textContent = "🎉 全文朗读完毕！";
    };

    const waitShadowingSilenceGap = async (elapsedMs) => {
      const gapMode = el.selectShadowGap ? el.selectShadowGap.value : "0";
      if (!gapMode || gapMode === "0") return true;
      let gapMs = 0;
      if (gapMode === "auto_1") gapMs = elapsedMs;
      else if (gapMode === "auto_1_3") gapMs = Math.round(elapsedMs * 1.3);
      else if (gapMode === "fixed_3") gapMs = 3000;
      gapMs = Math.max(1200, Math.min(18000, gapMs));

      const endAt = Date.now() + gapMs;
      while (Date.now() < endAt) {
        if (myToken !== playbackSessionToken) return false;
        const remainSec = Math.max(0, (endAt - Date.now()) / 1000);
        el.ttsStatusText.textContent = `🎙️ 跟读留白 ${remainSec.toFixed(1)}s… 请开口复述第 #${idx + 1} 句`;
        await new Promise((r) => setTimeout(r, 180));
      }
      return myToken === playbackSessionToken;
    };

    const handleSentenceFinished = async () => {
      if (myToken !== playbackSessionToken) return;
      articleAudio.ontimeupdate = null;
      lastSentenceDurationMs = Math.max(1400, Math.min(16000, Date.now() - lastSentenceStartMs));
      if (!continuous) {
        isPlayingArticle = false;
        updatePlayButtonUI();
        el.ttsStatusText.textContent = `第 ${idx + 1} 句朗读完毕`;
        return;
      }
      const stillValid = await waitShadowingSilenceGap(lastSentenceDurationMs);
      if (!stillValid) return;

      if (isLoopingSentence) {
        playSentenceAt(idx, true);
      } else if (idx + 1 < flatSentences.length) {
        playSentenceAt(idx + 1, true);
      } else {
        handleArticleEndOrNextQueue();
      }
    };

    const articleLang = currentArticle?.lang || "en-GB";
    const articleLangMeta = getLanguageMeta(articleLang);

    if (useLocal) {
      el.ttsStatusText.textContent = `🔊 免Key朗读 (${articleLangMeta.shortLabel}) 第 ${idx + 1}/${flatSentences.length} 句`;
      await speakViaLocalEngine(
        articleAudio,
        sent.en,
        rate,
        articleLang,
        myToken,
        handleSentenceFinished,
        (err) => {
          if (myToken !== playbackSessionToken) return;
          isPlayingArticle = false;
          updatePlayButtonUI();
          el.ttsStatusText.textContent = "本地语音出错: " + err.message;
          showToast(err.message);
        },
        idx
      );
      return;
    }

    if (engineMode === "auto" && Date.now() < geminiTtsCooldownUntil) {
      el.ttsStatusText.textContent = `🔊 免Key续播 (${articleLangMeta.shortLabel}) 第 ${idx + 1}/${flatSentences.length} 句（Gemini 额度冷却中）`;
      await speakViaLocalEngine(
        articleAudio,
        sent.en,
        rate,
        articleLang,
        myToken,
        handleSentenceFinished,
        (err) => {
          if (myToken !== playbackSessionToken) return;
          isPlayingArticle = false;
          updatePlayButtonUI();
          showToast(err.message);
        },
        idx
      );
      return;
    }

    const cacheKey = getSentenceCacheKey(currentArticle.id, idx);
    const s = window.GeminiService.getSettings();
    const voice = s.ttsVoice || "Kore";
    const accent = s.ttsAccentMode || "verbatim";
    const effectiveSentKey = `${cacheKey}_${voice}_${accent}`;

    try {
      // 1. Reuse already-cached single-sentence WAV on disk with 0 API calls
      let blobUrl = null;
      let playedAsParagraph = false;
      let paraSentences = null;

      if (continuous && !isLoopingSentence) {
        try {
          const sentCacheRes = await fetch(`/api/audio/${encodeURIComponent(effectiveSentKey)}`);
          if (sentCacheRes.ok) {
            const cachedBlob = await sentCacheRes.blob();
            if (myToken !== playbackSessionToken) return;
            blobUrl = URL.createObjectURL(cachedBlob);
          }
        } catch {}
      }

      // 2. If not cached and starting a multi-sentence paragraph, batch the entire paragraph in ONE Gemini TTS call (~80% quota savings)
      if (!blobUrl && continuous && !isLoopingSentence && sent.sIdx === 0) {
        const group = flatSentences.filter((item) => item.pIdx === sent.pIdx);
        if (group.length > 1) {
          paraSentences = group;
          playedAsParagraph = true;
          const paraText = group.map((item) => item.en).join(" ");
          const paraKey = `${currentArticle.id}_p${sent.pIdx}`;
          el.btnPlayPause?.classList.add("is-synthesizing");
          el.ttsStatusText.textContent = `正在由 Gemini TTS 整段合成第 ${sent.pIdx + 1} 段（共 ${group.length} 句，节省额度）…`;
          blobUrl = await window.GeminiService.synthesizeSpeech(paraText, paraKey);
        }
      }

      // 3. Single-sentence fallback (loop mode, single sentence play, or mid-paragraph start)
      if (!blobUrl) {
        el.btnPlayPause?.classList.add("is-synthesizing");
        el.ttsStatusText.textContent = `正在由 Gemini TTS 合成第 ${idx + 1} 句…`;
        blobUrl = await window.GeminiService.synthesizeSpeech(sent.en, cacheKey);
      }

      if (myToken !== playbackSessionToken) return;

      articleAudio.src = blobUrl;
      articleAudio.playbackRate = rate;

      if (playedAsParagraph && paraSentences) {
        const lengths = paraSentences.map((item) => Math.max(1, (item.en || "").length));
        const totalLen = lengths.reduce((a, b) => a + b, 0);
        let lastHighlighted = idx;

        articleAudio.ontimeupdate = () => {
          if (myToken !== playbackSessionToken) return;
          const dur = articleAudio.duration;
          if (!dur || !Number.isFinite(dur) || dur <= 0) return;
          const ratio = Math.max(0, Math.min(0.999, articleAudio.currentTime / dur));
          let acc = 0;
          let targetIdx = paraSentences[0].globalIdx;
          for (let i = 0; i < paraSentences.length; i++) {
            acc += lengths[i] / totalLen;
            if (ratio <= acc) {
              targetIdx = paraSentences[i].globalIdx;
              break;
            }
          }
          if (targetIdx !== lastHighlighted) {
            lastHighlighted = targetIdx;
            updateAnchorSentenceUI(targetIdx, true);
            el.ttsStatusText.textContent = `🔊 Gemini 整段朗读中 · 第 ${targetIdx + 1}/${flatSentences.length} 句`;
          }
        };

        articleAudio.onended = () => {
          if (myToken !== playbackSessionToken) return;
          articleAudio.ontimeupdate = null;
          const nextGlobalIdx = paraSentences[paraSentences.length - 1].globalIdx + 1;
          if (nextGlobalIdx < flatSentences.length) {
            playSentenceAt(nextGlobalIdx, true);
          } else {
            handleArticleEndOrNextQueue();
          }
        };

        el.ttsStatusText.textContent = `🔊 Gemini 整段朗读中 · 第 ${idx + 1}/${flatSentences.length} 句（省80%额度）`;
      } else {
        el.ttsStatusText.textContent = `🔊 Gemini 正在朗读第 ${idx + 1}/${flatSentences.length} 句（点句首标号单句读）`;
        articleAudio.onended = handleSentenceFinished;
      }

      el.btnPlayPause?.classList.remove("is-synthesizing");
      await articleAudio.play();
    } catch (err) {
      el.btnPlayPause?.classList.remove("is-synthesizing");
      if (myToken !== playbackSessionToken) return;
      articleAudio.ontimeupdate = null;
      const isQuotaErr = err.status === 429 || /quota|rate|limit|exhausted/i.test(err.message || "");
      if (isQuotaErr) {
        geminiTtsCooldownUntil = Date.now() + 60000;
        showToast("Gemini TTS 免费层额度暂时受限，已自动切至免 Key 本地英音继续朗读", 5500);
      } else {
        showToast(err.message, 5500);
      }
      // In "auto" mode, seamlessly fall back to local WAV / browser multilingual TTS so reading continues
      if (engineMode === "auto") {
        el.ttsStatusText.textContent = isQuotaErr
          ? `⚠️ Gemini 额度受限，已自动切至免Key语音 (${articleLangMeta.shortLabel}) 读第 ${idx + 1} 句`
          : `⚠️ Gemini TTS 受限，已自动切至本地语音 (${articleLangMeta.shortLabel}) 读第 ${idx + 1} 句`;
        await speakViaLocalEngine(
          articleAudio,
          sent.en,
          rate,
          articleLang,
          myToken,
          handleSentenceFinished,
          () => {
            isPlayingArticle = false;
            updatePlayButtonUI();
          },
          idx
        );
      } else {
        isPlayingArticle = false;
        updatePlayButtonUI();
        el.ttsStatusText.textContent = "❌ " + err.message;
      }
    }
  }

  async function speakSnippet(text, isTutorReply = false, triggerBtn = null) {
    unlockAudioElements();
    const engineMode = el.selectTtsEngine ? el.selectTtsEngine.value : "auto";
    const useLocal = shouldUseBrowserTts();
    if (!useLocal && !requireApiKeyOrOpenSettings()) return;
    triggerBtn?.classList.add("is-synthesizing");
    try {
      articleAudio.pause();
      if (window.speechSynthesis) window.speechSynthesis.cancel();
      isPlayingArticle = false;
      updatePlayButtonUI();

      const articleLang = currentArticle?.lang || "en-GB";
      const hasChinese = /[\u4e00-\u9fa5]/.test(text);
      const snippetLang = isTutorReply ? (hasChinese ? "zh-CN" : articleLang) : articleLang;

      if (useLocal) {
        el.ttsStatusText.textContent = isTutorReply
          ? "🎓 外教本地语音解答中…"
          : `🔊 免Key朗读 (${getLanguageMeta(snippetLang).shortLabel})…`;
        triggerBtn?.classList.remove("is-synthesizing");
        await speakViaLocalEngine(
          tutorAudio,
          text,
          1.0,
          snippetLang,
          playbackSessionToken,
          () => {
            el.ttsStatusText.textContent = "语音播放完毕";
          },
          (err) => showToast(err.message)
        );
        return;
      }

      el.ttsStatusText.textContent = isTutorReply ? "🎓 外教正在语音解答…" : "🔊 Gemini 正在朗读所选词句…";
      const url = await window.GeminiService.synthesizeSpeech(text, null, { isTutorReply });
      triggerBtn?.classList.remove("is-synthesizing");
      tutorAudio.src = url;
      tutorAudio.playbackRate = 1.0;
      tutorAudio.onended = () => {
        el.ttsStatusText.textContent = wasPlayingBeforeInterrupt
          ? "答疑播报完毕 · 可点击「继续读原文」"
          : "语音播放完毕";
      };
      await tutorAudio.play();
    } catch (err) {
      triggerBtn?.classList.remove("is-synthesizing");
      showToast("Gemini 语音失败: " + err.message, 5000);
      if (engineMode === "auto") {
        const articleLang = currentArticle?.lang || "en-GB";
        const hasChinese = /[\u4e00-\u9fa5]/.test(text);
        const snippetLang = isTutorReply ? (hasChinese ? "zh-CN" : articleLang) : articleLang;
        await speakViaLocalEngine(tutorAudio, text, 1.0, snippetLang, playbackSessionToken, () => {}, () => {});
      }
    }
  }

  // Text Selection Floating Toolbar
  function clearSelectedPhrase() {
    selectedPhrase = "";
    el.selectedPhraseRow.classList.add("hidden");
    el.selectedPhraseText.textContent = "";
    el.selectionToolbar.classList.add("hidden");
  }

  document.addEventListener("mouseup", (e) => {
    if (e.target.closest("#selectionToolbar")) return;
    setTimeout(() => {
      if (Date.now() - lastDblClickLookupTs < 280) {
        el.selectionToolbar.classList.add("hidden");
        return;
      }
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : "";
      if (!text || text.length < 2 || text.length > 350 || !sel.rangeCount) {
        el.selectionToolbar.classList.add("hidden");
        return;
      }

      const range = sel.getRangeAt(0);
      const containerEl =
        range.commonAncestorContainer.nodeType === 1
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;

      if (!containerEl || !el.articleContainer.contains(containerEl)) {
        el.selectionToolbar.classList.add("hidden");
        return;
      }

      // Anchor to the sentence containing the selection if found
      const sentSpan = containerEl.closest(".ed-sentence");
      if (sentSpan) {
        const idx = parseInt(sentSpan.getAttribute("data-sent-idx"), 10);
        if (!Number.isNaN(idx)) updateAnchorSentenceUI(idx, false);
      }

      selectedPhrase = text;
      el.selectedPhraseText.textContent = text.length > 48 ? text.slice(0, 48) + "…" : text;
      el.selectedPhraseRow.classList.remove("hidden");

      const rect = range.getBoundingClientRect();
      el.selectionToolbar.classList.remove("hidden");
      const tbWidth = el.selectionToolbar.offsetWidth || Math.min(460, window.innerWidth - 24);
      const tbHeight = el.selectionToolbar.offsetHeight || 38;
      const left = Math.max(12, Math.min(window.innerWidth - tbWidth - 12, rect.left + rect.width / 2 - tbWidth / 2));
      const top = rect.top - tbHeight - 10 < 58 ? Math.min(window.innerHeight - tbHeight - 12, rect.bottom + 10) : rect.top - tbHeight - 10;
      el.selectionToolbar.style.left = `${Math.round(left)}px`;
      el.selectionToolbar.style.top = `${Math.round(top)}px`;
    }, 10);
  });

  document.addEventListener("mousedown", (e) => {
    if (!e.altKey) {
      document.body.classList.remove("alt-peeking");
    }
    if (
      el.vocabHitPopover &&
      !el.vocabHitPopover.classList.contains("hidden") &&
      !e.target.closest("#vocabHitPopover") &&
      !e.target.closest(".ed-vocab-hit")
    ) {
      hideVocabHitPopover();
    }
    if (
      el.quickWordPopover &&
      !el.quickWordPopover.classList.contains("hidden") &&
      !e.target.closest("#quickWordPopover") &&
      !e.target.closest("#selectionToolbar")
    ) {
      hideQuickWordPopover();
    }
    if (
      el.typographyPopover &&
      !el.typographyPopover.classList.contains("hidden") &&
      !e.target.closest("#typographyPopover") &&
      !e.target.closest("#btnTypographyPopover")
    ) {
      el.typographyPopover.classList.add("hidden");
      el.btnTypographyPopover?.classList.remove("active");
    }
    if (
      el.audioSettingsPopover &&
      !el.audioSettingsPopover.classList.contains("hidden") &&
      !e.target.closest("#audioSettingsPopover") &&
      !e.target.closest("#btnAudioPopover")
    ) {
      el.audioSettingsPopover.classList.add("hidden");
      el.btnAudioPopover?.classList.remove("active");
    }
    if (
      el.articleMorePopover &&
      !el.articleMorePopover.classList.contains("hidden") &&
      !e.target.closest("#articleMorePopover") &&
      !e.target.closest("#btnArticleMorePopover")
    ) {
      el.articleMorePopover.classList.add("hidden");
      el.btnArticleMorePopover?.classList.remove("active");
    }
  });

  el.btnClearSelection.addEventListener("click", clearSelectedPhrase);

  // P2 #10: Inline multi-color sentence highlights & personal notes
  async function toggleSentenceHighlightColor(sentIdx, colorName) {
    if (!currentArticle || sentIdx < 0 || sentIdx >= flatSentences.length) return;
    if (!currentArticle.annotations || typeof currentArticle.annotations !== "object") {
      currentArticle.annotations = {};
    }
    const key = String(sentIdx);
    const cur = currentArticle.annotations[key] || {};
    if (cur.color === colorName) {
      delete cur.color;
    } else {
      cur.color = colorName;
    }
    if (!cur.color && !cur.note) {
      delete currentArticle.annotations[key];
    } else {
      currentArticle.annotations[key] = cur;
    }
    window.getSelection()?.removeAllRanges();
    clearSelectedPhrase();
    await saveArticleToDisk(currentArticle);
    renderCurrentArticleBody();
    updateAnchorSentenceUI(currentSentenceIdx, false, false);
  }

  async function saveSentenceNoteValue(sentIdx, rawText) {
    if (!currentArticle || sentIdx < 0 || sentIdx >= flatSentences.length) return;
    if (!currentArticle.annotations || typeof currentArticle.annotations !== "object") {
      currentArticle.annotations = {};
    }
    const key = String(sentIdx);
    const cur = currentArticle.annotations[key] || {};
    const trimmed = String(rawText || "").trim();
    if (!trimmed) {
      delete cur.note;
    } else {
      cur.note = trimmed;
      if (!cur.color) cur.color = "yellow";
    }
    if (!cur.color && !cur.note) {
      delete currentArticle.annotations[key];
    } else {
      currentArticle.annotations[key] = cur;
    }
    window.getSelection()?.removeAllRanges();
    clearSelectedPhrase();
    await saveArticleToDisk(currentArticle);
    renderCurrentArticleBody();
    updateAnchorSentenceUI(currentSentenceIdx, false, false);
    showToast(trimmed ? "📝 已保存句子批注" : "已清除句子批注");
  }

  function openInlineSentenceNoteEditor(sentIdx) {
    if (!currentArticle || !el.articleContainer || sentIdx < 0 || sentIdx >= flatSentences.length) return;
    el.articleContainer.querySelectorAll(".ed-inline-note-editor").forEach((n) => n.remove());

    const sentSpan = el.articleContainer.querySelector(`.ed-sentence[data-sent-idx="${sentIdx}"]`);
    const paraEl = sentSpan?.closest(".ed-paragraph");
    if (!paraEl) return;

    const existing = currentArticle.annotations?.[String(sentIdx)]?.note || "";
    const editor = document.createElement("div");
    editor.className = "ed-inline-note-editor";
    editor.setAttribute("data-editing-sent", String(sentIdx));
    editor.innerHTML = `
      <div class="ed-inline-note-head">
        <span>📝 第 #${sentIdx + 1} 句精读批注</span>
        <span class="muted-small">Enter 保存 · Shift+Enter 换行 · Esc 取消</span>
      </div>
      <textarea class="ed-inline-note-input" rows="2" placeholder="记录句法体会、词义辨析或个人批注（留空保存即可清除）…"></textarea>
      <div class="ed-inline-note-actions">
        <button type="button" class="btn btn-outline btn-sm" data-cancel-inline-note>取消</button>
        <button type="button" class="btn btn-primary btn-sm" data-save-inline-note>保存批注</button>
      </div>
    `;

    const existingNoteCard = paraEl.querySelector(`.ed-user-note[data-note-sent="${sentIdx}"]`);
    if (existingNoteCard) {
      existingNoteCard.insertAdjacentElement("afterend", editor);
    } else {
      const enBlock = paraEl.querySelector(".ed-en-block");
      if (enBlock) enBlock.insertAdjacentElement("afterend", editor);
      else paraEl.appendChild(editor);
    }

    window.getSelection()?.removeAllRanges();
    clearSelectedPhrase();

    const textarea = editor.querySelector(".ed-inline-note-input");
    if (textarea) {
      textarea.value = existing;
      textarea.focus();
      textarea.setSelectionRange(existing.length, existing.length);
      textarea.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey) {
          ev.preventDefault();
          saveSentenceNoteValue(sentIdx, textarea.value);
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          editor.remove();
        }
      });
    }
    editor.querySelector("[data-save-inline-note]")?.addEventListener("click", () => {
      saveSentenceNoteValue(sentIdx, textarea ? textarea.value : "");
    });
    editor.querySelector("[data-cancel-inline-note]")?.addEventListener("click", () => {
      editor.remove();
    });
  }

  el.selectionToolbar.querySelectorAll("[data-sel-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.getAttribute("data-sel-action");
      const phrase = selectedPhrase;
      el.selectionToolbar.classList.add("hidden");

      if (action === "hl-yellow" || action === "hl-green" || action === "hl-red") {
        toggleSentenceHighlightColor(currentSentenceIdx, action.replace("hl-", ""));
        return;
      }
      if (action === "note") {
        openInlineSentenceNoteEditor(currentSentenceIdx);
        return;
      }
      if (!phrase) return;

      if (action === "quickdict") {
        const sel = window.getSelection();
        const anchorRect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
        openQuickWordCard({
          word: phrase,
          sentence: flatSentences[currentSentenceIdx]?.en || "",
          anchorRect,
        });
      } else if (action === "grammar") {
        submitTutorQuestion({
          questionText: `请解析划选片段 "${phrase}" 在当前句子中的语法结构与作用，并顺带梳理整句主干。`,
          mode: "grammar",
          autoSpeak: false,
        });
      } else if (action === "vocab") {
        submitTutorQuestion({
          questionText: `请详细讲解 "${phrase}" 在当前语境中的精准含义、读音/词形变化、引申用法及常见搭配。`,
          mode: "vocab",
          autoSpeak: false,
        });
      } else if (action === "speak") {
        speakSnippet(phrase, false);
      } else if (action === "save") {
        const sent = flatSentences[currentSentenceIdx];
        addVocabEntry({
          word: phrase,
          meaning_zh: sent?.zh || "（点击外教提问可补充详细释义）",
          source_sentence: sent?.en || "",
          article_title: currentArticle?.title || "",
        });
      }
    });
  });

  // Tutor Chat & Voice Interruption Q&A
  function renderChatHistory() {
    el.chatMessages.innerHTML = "";
    const history = currentArticle?.chatHistory || [];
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
        const msg = currentArticle.chatHistory[parseInt(btn.getAttribute("data-speak-oral-idx"), 10)];
        const expr = msg?.speakingFeedback?.native_expression;
        if (expr) speakSnippet(expr, false, btn);
      });
    });

    el.chatMessages.querySelectorAll("[data-save-oral-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const msg = currentArticle.chatHistory[parseInt(btn.getAttribute("data-save-oral-idx"), 10)];
        const fb = msg?.speakingFeedback;
        if (fb?.native_expression) {
          addVocabEntry({
            word: fb.native_expression,
            meaning_zh: fb.grammar_and_wording || "地道口语表达示范",
            source_sentence: fb.native_expression,
            article_title: currentArticle?.title || "",
          });
        }
      });
    });

    el.chatMessages.querySelectorAll("[data-replay-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const msg = currentArticle.chatHistory[parseInt(btn.getAttribute("data-replay-idx"), 10)];
        if (msg?.spokenReply) speakSnippet(msg.spokenReply, true, btn);
      });
    });

    el.chatMessages.querySelectorAll("[data-takeaway-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const msg = currentArticle.chatHistory[parseInt(btn.getAttribute("data-takeaway-idx"), 10)];
        if (msg?.keyTakeaway) {
          addVocabEntry({
            word: msg.keyTakeaway.word,
            meaning_zh: msg.keyTakeaway.meaning_zh,
            source_sentence: msg.keyTakeaway.source_sentence || flatSentences[currentSentenceIdx]?.en || "",
            article_title: currentArticle?.title || "",
          });
        }
      });
    });

    el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
  }

  // Structured study analysis modes stay silent by default; users can still replay via the bubble button.
  const SILENT_STUDY_MODES = new Set(["grammar", "meaning", "vocab"]);

  async function submitTutorQuestion({
    questionText = "",
    audioWavBase64 = null,
    mode = "auto",
    autoSpeak = null,
  }) {
    if (!requireApiKeyOrOpenSettings()) return;
    if (!currentArticle) return;

    pauseForInterruption();

    if (activeTutorAbortCtrl) {
      activeTutorAbortCtrl.abort();
      activeTutorAbortCtrl = null;
    }

    const askedSentenceIdx = currentSentenceIdx;
    const anchorSentObj = flatSentences[askedSentenceIdx] || null;
    const anchorLabel = anchorSentObj
      ? `针对第 #${askedSentenceIdx + 1} 句${selectedPhrase ? ` · "${selectedPhrase.slice(0, 24)}"` : ""}`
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
    tutorStreamAutoFollow = true;
    el.chatMessages.scrollTop = el.chatMessages.scrollHeight;

    const abortCtrl = new AbortController();
    activeTutorAbortCtrl = abortCtrl;
    let latestStreamedMarkdown = "";
    el.btnSendQuestion.disabled = false;
    el.btnSendQuestion.classList.add("is-stopping");
    el.btnSendQuestion.textContent = "⏹ 停止";
    el.btnSendQuestion.title = "点击随时停止本次外教生成";

    try {
      const result = await window.GeminiService.askTutor({
        article: currentArticle,
        anchorSentence: anchorSentObj?.en || "",
        anchorParagraphText: anchorSentObj?.paragraphText || "",
        selectedText: selectedPhrase,
        questionText,
        audioWavBase64,
        mode,
        recentHistory: currentArticle.chatHistory,
        signal: abortCtrl.signal,
        onStreamDelta: (partialMarkdown) => {
          latestStreamedMarkdown = partialMarkdown;
          loadingBubble.innerHTML = `<div class="msg-markdown">${renderSimpleMarkdown(
            partialMarkdown
          )}<span class="stream-cursor"></span></div>`;
          if (tutorStreamAutoFollow) {
            el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
          }
        },
      });

      const displayUserQ = audioWavBase64
        ? `🎙️ ${result.user_question_transcript || "（语音提问）"}`
        : questionText || result.user_question_transcript;

      currentArticle.chatHistory.push({
        role: "user",
        text: displayUserQ,
        anchorLabel,
        anchorSentenceIdx: askedSentenceIdx,
      });

      currentArticle.chatHistory.push({
        role: "assistant",
        text: result.answer_markdown,
        markdown: result.answer_markdown,
        spokenReply: result.spoken_reply,
        speakingFeedback: result.speaking_feedback || null,
        keyTakeaway: result.key_takeaway || null,
      });

      await saveArticleToDisk(currentArticle);
      const keepBottom = tutorStreamAutoFollow;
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
          currentArticle.chatHistory.push({
            role: "user",
            text: questionText || "（语音提问）",
            anchorLabel,
            anchorSentenceIdx: askedSentenceIdx,
          });
          currentArticle.chatHistory.push({
            role: "assistant",
            text: stoppedMd,
            markdown: stoppedMd,
            spokenReply: "",
            keyTakeaway: null,
          });
          await saveArticleToDisk(currentArticle);
          const savedTop = el.chatMessages.scrollTop;
          renderChatHistory();
          if (!tutorStreamAutoFollow) el.chatMessages.scrollTop = savedTop;
        } else {
          loadingBubble.remove();
        }
        showToast("⏹ 已停止外教生成", 2200);
      } else {
        loadingBubble.remove();
        showToast(err.message);
      }
    } finally {
      if (activeTutorAbortCtrl === abortCtrl) {
        activeTutorAbortCtrl = null;
        el.btnSendQuestion.disabled = false;
        el.btnSendQuestion.classList.remove("is-stopping");
        el.btnSendQuestion.textContent = "发送";
        el.btnSendQuestion.title = "发送提问 (Enter)";
      }
    }
  }

  // Voice Interruption Button & Shortcut (Alt+V)
  async function toggleVoiceInterruption() {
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

  function cancelVoiceRecording() {
    window.VoiceRecorder.cancelRecording();
    el.btnVoiceInterrupt.classList.remove("recording");
    el.voiceBtnIcon.textContent = "🎙️";
    el.recordingBar.classList.add("hidden");
    showToast("已取消本次录音");
  }

  // Vocabulary Notebook, Spaced Repetition (SRS) Cloze Flashcards & Anki/Markdown Export
  function getDueSrsCards(includeAll = false) {
    const nowMs = Date.now();
    return vocabList.filter((v) => {
      if (includeAll) return true;
      if (!v.nextReviewAt) return true;
      const dueMs = Date.parse(v.nextReviewAt);
      return Number.isNaN(dueMs) || dueMs <= nowMs;
    });
  }

  function updateSrsDueBadge() {
    if (!el.srsDueBadge) return;
    const dueCount = getDueSrsCards(false).length;
    el.srsDueBadge.textContent = String(dueCount);
  }

  function addVocabEntry(entry) {
    const exists = vocabList.some(
      (v) => v.word.toLowerCase() === entry.word.toLowerCase() && v.source_sentence === entry.source_sentence
    );
    if (exists) {
      showToast(`「${entry.word}」已在生词本中`);
      return;
    }
    vocabList.unshift({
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

  function switchVocabModalMode(mode) {
    vocabViewMode = mode === "srs" ? "srs" : "list";
    el.btnVocabModeList?.classList.toggle("active", vocabViewMode === "list");
    el.btnVocabModeSrs?.classList.toggle("active", vocabViewMode === "srs");
    el.vocabListContainer?.classList.toggle("hidden", vocabViewMode !== "list");
    el.vocabSrsContainer?.classList.toggle("hidden", vocabViewMode !== "srs");
    if (vocabViewMode === "srs") {
      startSrsReviewSession(false);
    } else {
      renderVocabListItems();
    }
  }

  function buildClozeSentenceHtml(sentence, targetWord) {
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

  function startSrsReviewSession(practiceAll = false) {
    srsPracticeAllMode = practiceAll;
    srsQueue = getDueSrsCards(practiceAll).slice();
    renderNextSrsCard();
  }

  function renderNextSrsCard() {
    updateSrsDueBadge();
    if (!el.srsCardBox) return;
    if (vocabList.length === 0) {
      el.srsProgressText.textContent = "生词本暂无词条";
      el.btnSrsPracticeAll?.classList.add("hidden");
      el.srsClozeSentence.textContent = "生词本暂无词条";
      el.srsMeaningHint.textContent = "在精读文章时划选生词或收藏外教提炼词条后，即可开启语境填空闪卡复习！";
      el.srsAnswerReveal?.classList.add("hidden");
      el.btnSrsShowAnswer?.classList.add("hidden");
      el.srsGradeBtns?.classList.add("hidden");
      return;
    }

    if (srsQueue.length === 0) {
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
    srsCurrentCard = srsQueue[0];
    const lvl = srsCurrentCard.srsLevel || 0;
    el.srsProgressText.textContent = `${srsPracticeAllMode ? "全量练习" : "今日待复习"}剩余 ${srsQueue.length} 张 · 当前熟练度 Lv.${lvl}/5`;
    el.srsClozeSentence.innerHTML = buildClozeSentenceHtml(
      srsCurrentCard.source_sentence,
      srsCurrentCard.word
    );
    el.srsMeaningHint.textContent = `💡 释义提示：${srsCurrentCard.meaning_zh || "回忆原句中的核心表达"}`;
    el.srsAnswerWord.textContent = srsCurrentCard.word || "";
    el.srsFullSentence.textContent = srsCurrentCard.source_sentence
      ? `原句：${srsCurrentCard.source_sentence}`
      : srsCurrentCard.article_title
      ? `来源：《${srsCurrentCard.article_title}》`
      : "";
    el.srsAnswerReveal?.classList.add("hidden");
    el.btnSrsShowAnswer?.classList.remove("hidden");
    el.srsGradeBtns?.classList.add("hidden");
  }

  function gradeCurrentSrsCard(grade) {
    if (!srsCurrentCard) return;
    const card = srsQueue.shift();
    if (!card) return;
    const now = Date.now();
    card.reviewCount = (card.reviewCount || 0) + 1;

    if (grade === "again") {
      card.srsLevel = 0;
      card.nextReviewAt = new Date(now + 60 * 1000).toISOString();
      srsQueue.push(card);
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

  function renderVocabListItems() {
    el.vocabTotalInfo.textContent = `共 ${vocabList.length} 条收藏`;
    updateSrsDueBadge();
    if (vocabList.length === 0) {
      el.vocabListContainer.innerHTML = `<div class="chat-empty">暂无收藏词句。在文章中划选词组或点击外教答复下的「⭐ 收藏」即可添加。</div>`;
      return;
    }

    el.vocabListContainer.innerHTML = vocabList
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
        const item = vocabList[parseInt(btn.getAttribute("data-vlist-speak"), 10)];
        if (item) speakSnippet(item.word, false);
      });
    });

    el.vocabListContainer.querySelectorAll("[data-vlist-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-vlist-del"), 10);
        vocabList.splice(idx, 1);
        saveVocabToDisk();
        updateSrsDueBadge();
        refreshSentenceVocabHighlights();
        renderVocabListItems();
      });
    });
  }

  function renderVocabModal() {
    el.vocabTotalInfo.textContent = `共 ${vocabList.length} 条收藏`;
    updateSrsDueBadge();
    if (vocabViewMode === "srs") {
      switchVocabModalMode("srs");
    } else {
      switchVocabModalMode("list");
    }
  }

  function downloadBlobFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // PDF Importer & Auto-Parse Logic
  function setAutoImportProgress({ active, text = "", pct = 0 }) {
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

  function appendParseLog(line) {
    if (!el.parseBatchLog) return;
    el.parseBatchLog.classList.remove("hidden");
    const row = document.createElement("div");
    row.textContent = line;
    el.parseBatchLog.appendChild(row);
    el.parseBatchLog.scrollTop = el.parseBatchLog.scrollHeight;
  }

  async function uploadPdfToLocalLibrary(file) {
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

  function normalizeTitleKey(title) {
    return String(title || "")
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, "");
  }

  function normalizeUrlKey(rawUrl) {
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

  function findExistingDuplicateArticle({ sourceUrl = "", sourceFile = "", title = "" } = {}) {
    const uKey = normalizeUrlKey(sourceUrl);
    if (uKey) {
      const byUrl = articles.find((a) => a.sourceUrl && normalizeUrlKey(a.sourceUrl) === uKey);
      if (byUrl) return byUrl;
    }
    const tKey = normalizeTitleKey(title);
    if (tKey && sourceFile) {
      const bySrcAndTitle = articles.find(
        (a) => String(a.sourceFile || "") === String(sourceFile) && normalizeTitleKey(a.title) === tKey
      );
      if (bySrcAndTitle) return bySrcAndTitle;
    }
    return null;
  }

  function isDuplicateParsedArticle(sourceFile, title) {
    return Boolean(findExistingDuplicateArticle({ sourceFile, title }));
  }

  async function refreshLocalPdfsList() {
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

  async function handlePdfFileSelected(file, localPdfName = "", options = {}) {
    if (!file) return;
    if (isPdfParsingActive) {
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

      loadedLocalPdfName = resolvedLocalName;
      loadedPdfFileRef = file;
      loadedPdfInfo = await window.PdfHelper.loadPdfFile(file);
      if (resolvedLocalName) {
        loadedPdfInfo.fileName = resolvedLocalName;
      }
      el.pdfWorkspace.classList.remove("hidden");
      el.tocResultBox.classList.add("hidden");
      el.parseProgressBox.classList.add("hidden");
      if (el.parseBatchLog) {
        el.parseBatchLog.innerHTML = "";
        el.parseBatchLog.classList.add("hidden");
      }
      el.pdfFileNameLabel.textContent = loadedPdfInfo.fileName;
      el.pdfMetaLabel.textContent = ` · 共 ${loadedPdfInfo.numPages} 页 (${loadedPdfInfo.sizeMB} MB)`;

      const shouldAuto =
        options.forceAuto === true ||
        (options.autoIfEnabled !== false && el.chkAutoParseOnDrop && el.chkAutoParseOnDrop.checked);

      // Select full PDF when auto-parsing or short document; otherwise keep quick preview range
      if (shouldAuto || loadedPdfInfo.numPages <= 6) {
        el.pageRangeInput.value = `1-${loadedPdfInfo.numPages}`;
        thumbStartPage = 1;
      } else {
        const suggestedEnd = Math.min(loadedPdfInfo.numPages, 11);
        const suggestedStart = Math.min(9, suggestedEnd);
        el.pageRangeInput.value = `${suggestedStart}-${suggestedEnd}`;
        thumbStartPage = 1;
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

  async function renderThumbnailGrid() {
    if (!loadedPdfInfo) return;
    const total = loadedPdfInfo.numPages;
    const endPage = Math.min(total, thumbStartPage + THUMBS_PER_PAGE - 1);
    el.thumbRangeLabel.textContent = `第 ${thumbStartPage}-${endPage} 页 / 共 ${total} 页`;
    el.btnThumbPrev.disabled = thumbStartPage <= 1;
    el.btnThumbNext.disabled = endPage >= total;

    const selectedSet = new Set(window.PdfHelper.parsePageRange(el.pageRangeInput.value, total));
    el.pdfThumbGrid.innerHTML = "";

    for (let p = thumbStartPage; p <= endPage; p++) {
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

  async function fileToBase64(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  async function runPdfParsing(options = {}) {
    if (!requireApiKeyOrOpenSettings()) return;
    if (!loadedPdfInfo) {
      showToast("请先选择一个 PDF 文件");
      return;
    }
    if (isPdfParsingActive) {
      showToast("当前已有 PDF 正在解析中，可先点击停止再开始新任务");
      return;
    }

    if (options.fullBook && !options.isAutoTriggered) {
      el.pageRangeInput.value = `1-${loadedPdfInfo.numPages}`;
      renderThumbnailGrid().catch(() => {});
    }

    const pages = window.PdfHelper.parsePageRange(el.pageRangeInput.value, loadedPdfInfo.numPages);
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
    const fileLabel = loadedPdfInfo.fileName;
    const parseStartMs = Date.now();

    if (usingAg) {
      window.GeminiService.warmAntigravityWorkers({
        taskType: isDigitalPdf ? "parse_pdf_text" : "parse_pdf",
        count: Math.min(concurrency, batches.length),
        fastParse: fastMode,
      });
    }

    isPdfParsingActive = true;
    pdfParseCancelRequested = false;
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
        if (!cachedPdfBase64 && !loadedLocalPdfName && loadedPdfFileRef) {
          cachedPdfBase64 = await fileToBase64(loadedPdfFileRef);
        }
        return cachedPdfBase64;
      };

      let nextBatchIdx = 0;
      const runBatchWorker = async () => {
        while (true) {
          if (pdfParseCancelRequested) break;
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
                  });
                } else {
                  extractedArticles = await window.GeminiService.parseEconomistPagesText(
                    layout.combinedText,
                    label
                  );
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
                  pdfName: loadedLocalPdfName,
                  pdfBase64: b64,
                  pages: batchPages,
                  pageRangeLabel: label,
                  fastParse: fastMode,
                });
              } else {
                const inlineParts = await window.PdfHelper.extractPagesAsInlineParts(batchPages);
                extractedArticles = await window.GeminiService.parseEconomistPages(inlineParts, label);
              }
            }
          } catch (batchErr) {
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
            articles.unshift(record);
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

      if (pdfParseCancelRequested) {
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
        const stopHint = pdfParseCancelRequested ? "（已手动停止）" : "";
        const failHint = failedBatches > 0 ? `，${failedBatches} 批跳过` : "";
        const adHint = skippedEmptyBatches > 0 ? `，跳过 ${skippedEmptyBatches} 批广告/纯图页` : "";
        showToast(
          `🎉 ${stopHint}成功入架 ${newlyCreatedArticles.length} 篇文章（用时 ${elapsedTotal}s${adHint}${failHint}）！`,
          5500
        );
        if (!pdfParseCancelRequested) {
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
      isPdfParsingActive = false;
      pdfParseCancelRequested = false;
      el.btnStartPdfParse.disabled = false;
      if (el.btnParseFullPdf) el.btnParseFullPdf.disabled = false;
      if (el.btnStopPdfParse) el.btnStopPdfParse.classList.add("hidden");
      setAutoImportProgress({ active: false });
    }
  }

  function syncSettingsModalVisibility() {
    const isAg = !el.selectAiProvider || el.selectAiProvider.value === "antigravity";
    if (el.agSettingsBox) el.agSettingsBox.classList.toggle("hidden", !isAg);
    if (el.geminiApiDetails) el.geminiApiDetails.open = !isAg;
  }

  // Settings Modal Population
  function populateSettingsForm() {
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

  function readSettingsFormAndSave() {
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
    if (activeView === "reader") {
      window.GeminiService.warmAntigravityWorkers({ taskType: "ask", count: 1, fastParse: false });
    }
  }

  async function reloadArticlesFromServer() {
    try {
      const artRes = await fetch("/api/articles?summary=1");
      if (artRes.ok) {
        const list = await artRes.json();
        if (Array.isArray(list) && list.length > 0) {
          articles = list.map(normalizeArticleRecord);
          fullSearchHydrationStarted = false;
          renderArticleShelf();
        }
      }
    } catch {}
  }

  // P0 #3 & Round 2 P0 #2: Shared Original PDF Loader, Docked Split-Screen Companion & Full Modal Viewer
  async function ensureOriginPdfDocLoaded(pdfName) {
    const pdfjsLib = await window.PdfHelper.ensurePdfJsLoaded();
    let pdfDoc = originPdfDocCache.get(pdfName);
    if (!pdfDoc) {
      const res = await fetch(`/api/pdfs/${encodeURIComponent(pdfName)}`);
      if (!res.ok) {
        throw new Error(`本地 pdfs/ 目录中未找到 ${pdfName} (HTTP ${res.status})`);
      }
      const buf = await res.arrayBuffer();
      pdfDoc = await pdfjsLib.getDocument({ data: buf }).promise;
      originPdfDocCache.set(pdfName, pdfDoc);
    }
    originPdfActiveDoc = pdfDoc;
    originPdfActiveName = pdfName;
    return pdfDoc;
  }

  async function renderPdfSplitPage() {
    if (!isPdfSplitOpen || !originPdfActiveDoc || !el.pdfSplitCanvas) return;
    const myRender = ++pdfSplitRenderToken;
    const total = originPdfActiveDoc.numPages;
    originPdfCurrentPage = Math.max(1, Math.min(total, originPdfCurrentPage));
    if (el.pdfSplitPageLabel) {
      el.pdfSplitPageLabel.textContent = `${originPdfCurrentPage} / ${total}`;
    }
    if (el.pdfSplitZoomLabel) {
      el.pdfSplitZoomLabel.textContent = `${Math.round(pdfSplitZoom * 100)}%`;
    }
    if (el.btnPdfSplitPrev) el.btnPdfSplitPrev.disabled = originPdfCurrentPage <= 1;
    if (el.btnPdfSplitNext) el.btnPdfSplitNext.disabled = originPdfCurrentPage >= total;
    if (el.pdfSplitLoading) {
      el.pdfSplitLoading.textContent = `正在渲染第 ${originPdfCurrentPage} 页…`;
      el.pdfSplitLoading.classList.remove("hidden");
    }
    try {
      const page = await originPdfActiveDoc.getPage(originPdfCurrentPage);
      if (myRender !== pdfSplitRenderToken) return;
      const viewport = page.getViewport({ scale: pdfSplitZoom });
      const ctx = el.pdfSplitCanvas.getContext("2d");
      el.pdfSplitCanvas.width = Math.floor(viewport.width);
      el.pdfSplitCanvas.height = Math.floor(viewport.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      if (myRender === pdfSplitRenderToken && el.pdfSplitLoading) {
        el.pdfSplitLoading.classList.add("hidden");
      }
    } catch (err) {
      if (el.pdfSplitLoading) {
        el.pdfSplitLoading.textContent = "渲染失败: " + err.message;
      }
    }
  }

  async function togglePdfSplitDrawer(forceOpen = null) {
    if (!isCurrentArticleFromPdf()) {
      isPdfSplitOpen = false;
      el.pdfSplitPane?.classList.add("hidden");
      el.readerWorkspace?.classList.remove("pdf-split-open");
      updatePdfOriginButtonVisibility();
      if (forceOpen === true) showToast("当前文章并非来源于本地 PDF 文档");
      return;
    }
    isPdfSplitOpen = typeof forceOpen === "boolean" ? forceOpen : !isPdfSplitOpen;
    el.pdfSplitPane?.classList.toggle("hidden", !isPdfSplitOpen);
    el.readerWorkspace?.classList.toggle("pdf-split-open", isPdfSplitOpen);
    updatePdfOriginButtonVisibility();
    if (!isPdfSplitOpen) return;

    const pdfName = String(currentArticle.sourceFile || "").trim();
    if (el.pdfSplitFileName) el.pdfSplitFileName.textContent = pdfName;
    if (el.pdfSplitLoading) {
      el.pdfSplitLoading.textContent = `正在加载《${pdfName}》…`;
      el.pdfSplitLoading.classList.remove("hidden");
    }
    try {
      const pdfDoc = await ensureOriginPdfDocLoaded(pdfName);
      const startPage =
        currentArticle.pageNumber && currentArticle.pageNumber < 999 ? currentArticle.pageNumber : 1;
      originPdfCurrentPage = Math.max(1, Math.min(pdfDoc.numPages, startPage));
      await renderPdfSplitPage();
    } catch (err) {
      if (el.pdfSplitLoading) {
        el.pdfSplitLoading.textContent = "❌ " + err.message;
        el.pdfSplitLoading.classList.remove("hidden");
      }
      showToast(err.message, 4500);
    }
  }

  async function openOriginalPdfViewer(preservePage = false) {
    if (!isCurrentArticleFromPdf()) {
      showToast("当前文章并非来源于本地 PDF 文档");
      return;
    }
    const pdfName = String(currentArticle.sourceFile || "").trim();
    if (el.pdfOriginFileName) el.pdfOriginFileName.textContent = pdfName;
    if (el.pdfOriginLoading) {
      el.pdfOriginLoading.textContent = `正在加载《${pdfName}》原刊版面…`;
      el.pdfOriginLoading.classList.remove("hidden");
    }
    openModal("pdfOriginModal");

    try {
      const pdfDoc = await ensureOriginPdfDocLoaded(pdfName);
      if (!preservePage) {
        const startPage =
          currentArticle.pageNumber && currentArticle.pageNumber < 999 ? currentArticle.pageNumber : 1;
        originPdfCurrentPage = Math.max(1, Math.min(pdfDoc.numPages, startPage));
      }
      await renderOriginPdfPage();
    } catch (err) {
      if (el.pdfOriginLoading) {
        el.pdfOriginLoading.textContent = "❌ " + err.message;
        el.pdfOriginLoading.classList.remove("hidden");
      }
      showToast(err.message, 4500);
    }
  }

  async function renderOriginPdfPage() {
    if (!originPdfActiveDoc || !el.pdfOriginCanvas) return;
    const myRender = ++originPdfRenderToken;
    const total = originPdfActiveDoc.numPages;
    originPdfCurrentPage = Math.max(1, Math.min(total, originPdfCurrentPage));
    if (el.pdfOriginPageLabel) {
      el.pdfOriginPageLabel.textContent = `第 ${originPdfCurrentPage} / ${total} 页`;
    }
    if (el.pdfOriginZoomLabel) {
      el.pdfOriginZoomLabel.textContent = `${Math.round(originPdfZoom * 100)}%`;
    }
    if (el.btnPdfOriginPrev) el.btnPdfOriginPrev.disabled = originPdfCurrentPage <= 1;
    if (el.btnPdfOriginNext) el.btnPdfOriginNext.disabled = originPdfCurrentPage >= total;
    if (el.pdfOriginLoading) {
      el.pdfOriginLoading.textContent = `正在渲染第 ${originPdfCurrentPage} 页…`;
      el.pdfOriginLoading.classList.remove("hidden");
    }

    try {
      const page = await originPdfActiveDoc.getPage(originPdfCurrentPage);
      if (myRender !== originPdfRenderToken) return;
      const viewport = page.getViewport({ scale: originPdfZoom });
      const ctx = el.pdfOriginCanvas.getContext("2d");
      el.pdfOriginCanvas.width = Math.floor(viewport.width);
      el.pdfOriginCanvas.height = Math.floor(viewport.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      if (myRender === originPdfRenderToken && el.pdfOriginLoading) {
        el.pdfOriginLoading.classList.add("hidden");
      }
    } catch (err) {
      if (el.pdfOriginLoading) {
        el.pdfOriginLoading.textContent = "渲染失败: " + err.message;
      }
    }
  }

  // P1 #5: AI Shadowing & Pronunciation Studio
  function resetShadowingRecordingState() {
    if (isShadowRecording && window.VoiceRecorder.getIsRecording()) {
      window.VoiceRecorder.cancelRecording();
    }
    isShadowRecording = false;
    if (lastShadowBlobUrl) {
      URL.revokeObjectURL(lastShadowBlobUrl);
      lastShadowBlobUrl = "";
    }
    lastShadowWavBase64 = "";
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

  async function toggleShadowRecording() {
    if (!currentArticle || !flatSentences[currentSentenceIdx]) return;
    if (!isShadowRecording) {
      if (window.VoiceRecorder.getIsRecording()) {
        cancelVoiceRecording();
      }
      stopAllPlayback();
      try {
        await window.VoiceRecorder.startRecording();
        isShadowRecording = true;
        el.btnShadowRecord?.classList.add("recording");
        if (el.btnShadowRecord) el.btnShadowRecord.textContent = "⏹ 停止录音";
        if (el.shadowStatusHint) {
          el.shadowStatusHint.textContent = "🎙️ 正在录制你的跟读… 读完请再点一次「⏹ 停止录音」";
        }
      } catch (err) {
        showToast(err.message);
      }
    } else {
      isShadowRecording = false;
      el.btnShadowRecord?.classList.remove("recording");
      if (el.btnShadowRecord) el.btnShadowRecord.textContent = "🎙️ 重新跟读";
      try {
        const wavRes = await window.VoiceRecorder.stopRecording();
        if (!wavRes || !wavRes.base64) {
          throw new Error("未采集到有效语音，请重试");
        }
        lastShadowWavBase64 = wavRes.base64;
        if (lastShadowBlobUrl) URL.revokeObjectURL(lastShadowBlobUrl);
        const bin = atob(wavRes.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        lastShadowBlobUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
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

  async function runShadowPronunciationEval() {
    if (!requireApiKeyOrOpenSettings()) return;
    const sent = flatSentences[currentSentenceIdx];
    if (!sent || !lastShadowWavBase64) {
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
        lang: currentArticle?.lang || "en-GB",
        audioWavBase64: lastShadowWavBase64,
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
      if (el.btnShadowAiEval && lastShadowWavBase64) el.btnShadowAiEval.disabled = false;
    }
  }

  // P1 #7: Web URL One-Click Importer & EPUB Chapter Importer
  async function runWebUrlImport() {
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
      articles.unshift(record);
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

  async function handleEpubFileSelected(file) {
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
      loadedEpubData = {
        fileName: file.name || "book.epub",
        bookTitle: data.bookTitle || file.name.replace(/\.epub$/i, ""),
        creator: data.creator || "",
        lang: data.lang || "",
        chapters: data.chapters,
      };
      el.epubWorkspace?.classList.remove("hidden");
      if (el.epubBookTitleLabel) el.epubBookTitleLabel.textContent = loadedEpubData.bookTitle;
      if (el.epubMetaLabel) {
        el.epubMetaLabel.textContent = ` · 共 ${data.chapters.length} 个可读章节${
          loadedEpubData.creator ? " · " + loadedEpubData.creator : ""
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

  async function runEpubSelectedImport() {
    if (!requireApiKeyOrOpenSettings()) return;
    if (!loadedEpubData || !Array.isArray(loadedEpubData.chapters)) {
      showToast("请先选择一个 .epub 电子书文件");
      return;
    }
    if (isPdfParsingActive) {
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

    isPdfParsingActive = true;
    pdfParseCancelRequested = false;
    if (el.btnStartEpubImport) el.btnStartEpubImport.disabled = true;
    let addedCount = 0;
    let doneCount = 0;
    const epubStartMs = Date.now();
    const chaptersToRun = checkedIndices
      .map((idx) => loadedEpubData.chapters[idx])
      .filter((ch) => ch && !isDuplicateParsedArticle(loadedEpubData.fileName, ch.title));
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
          if (pdfParseCancelRequested) break;
          const myPos = nextIdx++;
          if (myPos >= chaptersToRun.length) break;
          const ch = chaptersToRun[myPos];
          const msg = `EPUB《${loadedEpubData.bookTitle}》· ${epubConcurrency} 路并发（已完成 ${doneCount}/${chaptersToRun.length} 章）`;
          setAutoImportProgress({
            active: true,
            text: msg,
            pct: Math.max(5, Math.round((doneCount / chaptersToRun.length) * 100)),
          });
          if (el.epubImportStatus) el.epubImportStatus.textContent = `⚡ 正在并发解析《${ch.title}》…`;

          try {
            const art = await window.GeminiService.parseRawTextArticle(ch.text, ch.title, { fastParse: true });
            const record = {
              id: "doc_epub_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
              sourceFile: loadedEpubData.fileName,
              issueTitle: loadedEpubData.bookTitle,
              pageRange: `Ch.${ch.index}`,
              pageNumber: ch.index,
              createdAt: new Date().toISOString(),
              lang: art.lang || loadedEpubData.lang || "",
              category: art.category || "Books & Essays",
              section: loadedEpubData.bookTitle,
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
            articles.unshift(record);
            addedCount++;
            renderArticleShelf();
          } catch (chErr) {
            console.warn("EPUB chapter parse failed:", ch.title, chErr);
          } finally {
            doneCount++;
            const elapsedSec = ((Date.now() - epubStartMs) / 1000).toFixed(1);
            setAutoImportProgress({
              active: true,
              text: `EPUB《${loadedEpubData.bookTitle}》· 已完成 ${doneCount}/${chaptersToRun.length} 章（${elapsedSec}s）`,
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
        showToast(`🎉 成功并发导入《${loadedEpubData.bookTitle}》的 ${addedCount} 个章节（用时 ${elapsedTotal}s）！`, 5000);
        if (!pdfParseCancelRequested) {
          closeModal("importModal");
          switchMainView("shelf");
        }
      } else {
        showToast("所选章节已在书架中或未能提取新章节");
      }
    } finally {
      isPdfParsingActive = false;
      pdfParseCancelRequested = false;
      if (el.btnStartEpubImport) el.btnStartEpubImport.disabled = false;
      setAutoImportProgress({ active: false });
      if (el.epubImportStatus) {
        el.epubImportStatus.textContent = `导入完成（本次新增 ${addedCount} 章）`;
      }
    }
  }

  // P2 #8: Post-Reading Active Output Loop (Comprehension Quiz + Sentence Writing Grading)
  function switchPracticeTab(tabName) {
    const active = tabName === "writing" ? "writing" : "quiz";
    document.querySelectorAll("[data-practice-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-practice-tab") === active);
    });
    document.getElementById("practiceTabQuiz")?.classList.toggle("hidden", active !== "quiz");
    document.getElementById("practiceTabWriting")?.classList.toggle("hidden", active !== "writing");
  }

  function openPracticeModal(defaultTab = "quiz") {
    if (!currentArticle) return;
    if (el.practiceArticleTitle) el.practiceArticleTitle.textContent = currentArticle.title;
    switchPracticeTab(defaultTab);

    // Populate cached quiz if already generated for this article
    if (currentArticle.quizData && Array.isArray(currentArticle.quizData.questions)) {
      renderQuizCards(currentArticle.quizData.questions);
      if (el.btnGenerateQuiz) el.btnGenerateQuiz.textContent = "🔄 重新出题";
    } else if (el.quizContainer) {
      el.quizContainer.innerHTML = `<div class="chat-empty">点击右上角「✨ 生成理解自测题」，AI 将基于《${escapeHtml(
        currentArticle.title
      )}》即时出 3 道深度阅读理解题。</div>`;
      if (el.btnGenerateQuiz) el.btnGenerateQuiz.textContent = "✨ 生成理解自测题";
    }

    // Populate target vocabulary chips for sentence-making
    if (el.writingTargetChips) {
      const candidateWords = [];
      const seen = new Set();
      for (const v of currentArticle.vocabulary || []) {
        const w = String(v.word || "").trim();
        if (w && !seen.has(w.toLowerCase())) {
          seen.add(w.toLowerCase());
          candidateWords.push({ word: w, hint: v.meaning_zh || "" });
        }
      }
      for (const v of vocabList) {
        if (v.article_title === currentArticle.title) {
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

  function renderQuizCards(questions) {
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

  async function generateAndRenderQuiz() {
    if (!requireApiKeyOrOpenSettings() || !currentArticle) return;
    if (el.btnGenerateQuiz) el.btnGenerateQuiz.disabled = true;
    if (el.quizContainer) {
      el.quizContainer.innerHTML = `<div class="chat-empty">🧠 AI 正在基于全文主旨、逻辑细节与核心句法设计 3 道阅读理解题…</div>`;
    }
    try {
      const res = await window.GeminiService.generateArticleQuiz(currentArticle);
      if (!res || !Array.isArray(res.questions) || res.questions.length === 0) {
        throw new Error("未生成有效题目，请重试");
      }
      currentArticle.quizData = res;
      await saveArticleToDisk(currentArticle);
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

  async function runSentenceWritingGrade() {
    if (!requireApiKeyOrOpenSettings() || !currentArticle) return;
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
        articleTitle: currentArticle.title,
        lang: currentArticle.lang || "en-GB",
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

  // P2 #10: Export Single-Article Bilingual Study Digest (.md)
  function exportCurrentArticleStudyDigest() {
    if (!currentArticle) return;
    const langMeta = getLanguageMeta(currentArticle.lang);
    const diffMeta = getDifficultyMeta(currentArticle.difficulty);
    const lines = [];

    lines.push(`# ${currentArticle.title}`);
    if (currentArticle.subtitle) {
      lines.push(`> *${currentArticle.subtitle}*`);
    }
    lines.push("");
    lines.push(
      `- **栏目分类**：${currentArticle.category} (${currentArticle.section || "Article"})`
    );
    lines.push(`- **文章语种**：${langMeta.flag} ${langMeta.label} (\`${currentArticle.lang}\`)`);
    if (diffMeta.level) {
      lines.push(
        `- **难度评级**：${diffMeta.fullLabel}${
          currentArticle.difficulty_reason ? `（${currentArticle.difficulty_reason}）` : ""
        }`
      );
    }
    lines.push(
      `- **文献来源**：${currentArticle.issueTitle || currentArticle.sourceFile || "Custom"}${
        currentArticle.pageRange ? ` (${currentArticle.pageRange})` : ""
      }`
    );
    lines.push("");

    if (currentArticle.summary_zh) {
      lines.push("## 一、中文背景导读");
      lines.push(currentArticle.summary_zh);
      lines.push("");
    }

    lines.push("## 二、逐段双语精读与个人批注");
    let sCounter = 0;
    const annotations = currentArticle.annotations || {};
    (currentArticle.paragraphs || []).forEach((p, pIdx) => {
      lines.push(`### Paragraph ${pIdx + 1}`);
      (p.sentences || []).forEach((s) => {
        const idx = sCounter++;
        const ann = annotations[String(idx)] || {};
        const hlBadge =
          ann.color === "red"
            ? " 🔴"
            : ann.color === "green"
            ? " 🟢"
            : ann.color === "yellow"
            ? " 🟡"
            : "";
        lines.push(`- **[#${idx + 1}]${hlBadge}** ${s.en}`);
        if (s.zh) {
          lines.push(`  - 译：${s.zh}`);
        }
        if (ann.note) {
          lines.push(`  - 📝 **批注**：${ann.note}`);
        }
      });
      lines.push("");
    });

    if (Array.isArray(currentArticle.vocabulary) && currentArticle.vocabulary.length > 0) {
      lines.push("## 三、核心地道词汇与表达亮点");
      lines.push("| 词汇 / 表达 | 读音 | 语境释义 | 用法与句法解析 |");
      lines.push("|---|---|---|---|");
      for (const v of currentArticle.vocabulary) {
        const cols = [v.word, v.phonetic || "-", v.meaning_zh, v.economist_usage || "-"].map((c) =>
          String(c || "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ")
        );
        lines.push(`| **${cols[0]}** | ${cols[1]} | ${cols[2]} | ${cols[3]} |`);
      }
      lines.push("");
    }

    if (Array.isArray(currentArticle.chatHistory) && currentArticle.chatHistory.length > 0) {
      lines.push("## 四、外教问答精讲记录");
      for (const msg of currentArticle.chatHistory) {
        if (msg.role === "user") {
          lines.push(`### 🙋 提问${msg.anchorLabel ? `（${msg.anchorLabel}）` : ""}`);
          lines.push(msg.text || "");
          lines.push("");
        } else {
          lines.push("### 🎓 外教精讲");
          if (msg.speakingFeedback?.native_expression) {
            lines.push(`> 🗣️ **地道口语示范**：${msg.speakingFeedback.native_expression}`);
            if (msg.speakingFeedback.grammar_and_wording) {
              lines.push(`> - ✏️ **语法与用词**：${msg.speakingFeedback.grammar_and_wording}`);
            }
            if (msg.speakingFeedback.pronunciation_and_delivery) {
              lines.push(`> - 🎙️ **发音与语调**：${msg.speakingFeedback.pronunciation_and_delivery}`);
            }
            lines.push("");
          }
          lines.push(msg.markdown || msg.text || "");
          lines.push("");
        }
      }
    }

    const safeFileTitle =
      String(currentArticle.title || "study_digest")
        .replace(/[\\/:*?"<>|]+/g, "_")
        .slice(0, 60)
        .trim() || "study_digest";
    downloadBlobFile(`${safeFileTitle}_双语精读讲义.md`, lines.join("\n"), "text/markdown;charset=utf-8");
    showToast("📤 已导出本文完整双语精读讲义 (.md)");
  }

  // Round 2 P0 #3: Typography Studio, Warm Sepia, Blur-to-Peek, Zen Focus & MediaSession API
  const TYPO_STORAGE_KEY = "ai_reader_typography_v1";
  const SERIF_FONT_STACK =
    'Georgia, "Source Serif 4", "Noto Serif CJK JP", "Noto Serif CJK SC", "Yu Mincho", "Hiragino Mincho ProN", "Songti SC", "SimSun", "Times New Roman", serif';
  const SANS_FONT_STACK =
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans", "Microsoft YaHei", sans-serif';

  function getTypographySettings() {
    const legacyDark = localStorage.getItem("econ_dark_mode") === "1";
    const defaults = {
      theme: legacyDark ? "dark" : "light",
      fontSize: 19,
      lineHeight: "1.88",
      fontStyle: "serif",
      maxWidth: "720px",
      blurZh: false,
      tutorCollapsed: false,
    };
    try {
      const saved = JSON.parse(localStorage.getItem(TYPO_STORAGE_KEY) || "{}");
      const merged = { ...defaults, ...saved };
      // Normalize legacy line-height and measure presets cleanly onto the eye-friendly presets
      if (merged.lineHeight === "1.6") merged.lineHeight = "1.65";
      if (merged.lineHeight === "1.82") merged.lineHeight = "1.88";
      if (merged.lineHeight === "2.08") merged.lineHeight = "2.12";
      if (merged.maxWidth === "760px") merged.maxWidth = "720px";
      if (merged.maxWidth === "940px") merged.maxWidth = "920px";
      return merged;
    } catch {
      return defaults;
    }
  }

  function applyTypographySettings(partial = {}) {
    const s = { ...getTypographySettings(), ...partial };
    s.fontSize = Math.max(15, Math.min(26, Number(s.fontSize) || 19));
    localStorage.setItem(TYPO_STORAGE_KEY, JSON.stringify(s));
    localStorage.setItem("econ_dark_mode", s.theme === "dark" ? "1" : "0");

    document.body.classList.toggle("dark-mode", s.theme === "dark");
    document.body.classList.toggle("sepia-mode", s.theme === "sepia");
    document.body.classList.toggle("sage-mode", s.theme === "sage");
    if (el.themeIcon) {
      el.themeIcon.textContent =
        s.theme === "dark" ? "☀️" : s.theme === "sage" ? "🌙" : s.theme === "sepia" ? "🌿" : "📜";
    }

    document.documentElement.style.setProperty("--reader-font-size", `${s.fontSize}px`);
    document.documentElement.style.setProperty("--reader-line-height", String(s.lineHeight));
    document.documentElement.style.setProperty("--reader-max-width", String(s.maxWidth));
    document.documentElement.style.setProperty(
      "--reader-font-family",
      s.fontStyle === "sans" ? SANS_FONT_STACK : SERIF_FONT_STACK
    );

    document.body.classList.toggle("blur-zh", Boolean(s.blurZh));
    el.btnBlurZh?.classList.toggle("active", Boolean(s.blurZh));

    el.readerWorkspace?.classList.toggle("tutor-collapsed", Boolean(s.tutorCollapsed));
    el.btnToggleTutorPane?.classList.toggle("active", Boolean(s.tutorCollapsed));

    if (el.typoFontSizeLabel) el.typoFontSizeLabel.textContent = `${s.fontSize}px`;
    document.querySelectorAll("[data-theme-pick]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-theme-pick") === s.theme);
    });
    document.querySelectorAll("[data-lh-pick]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-lh-pick") === String(s.lineHeight));
    });
    document.querySelectorAll("[data-font-pick]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-font-pick") === s.fontStyle);
    });
    document.querySelectorAll("[data-width-pick]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-width-pick") === s.maxWidth);
    });
    return s;
  }

  function syncMediaSessionMetadata() {
    if (!("mediaSession" in navigator) || !currentArticle) return;
    try {
      if (typeof MediaMetadata !== "undefined") {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: currentArticle.title || "AI Reading Companion",
          artist: `${currentArticle.category || "Article"} · ${getLanguageMeta(currentArticle.lang).shortLabel}`,
          album: currentArticle.issueTitle || "AI Reading Companion",
          artwork: [{ src: "/favicon.ico", sizes: "64x64", type: "image/x-icon" }],
        });
      }
      navigator.mediaSession.setActionHandler("play", () => {
        if (!isPlayingArticle) playSentenceAt(currentSentenceIdx, true);
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        if (isPlayingArticle) stopAllPlayback();
      });
      navigator.mediaSession.setActionHandler("previoustrack", () => el.btnPrevSent?.click());
      navigator.mediaSession.setActionHandler("nexttrack", () => el.btnNextSent?.click());
    } catch {
      // Ignore unsupported MediaSession action handlers
    }
  }

  // Round 2 P0 #4: Blind-Listening & Sentence Dictation Trainer + Multi-Article Playlist Queue
  function updatePlaylistQueueUI() {
    if (el.playlistQueueChip && el.playlistQueueLabel) {
      el.playlistQueueChip.classList.toggle("hidden", playlistQueue.length === 0);
      el.playlistQueueLabel.textContent = `📻 队列 ${playlistQueue.length} 篇`;
    }
  }

  function toggleArticleInPlaylist(articleId) {
    if (!articleId) return;
    const pos = playlistQueue.indexOf(articleId);
    if (pos >= 0) {
      playlistQueue.splice(pos, 1);
      showToast("已从连播队列移除");
    } else {
      playlistQueue.push(articleId);
      const art = articles.find((a) => a.id === articleId);
      showToast(`📻 已加入连播队列（共 ${playlistQueue.length} 篇）：《${art?.title || ""}》`);
    }
    updatePlaylistQueueUI();
    if (activeView === "shelf") renderArticleShelf();
  }

  async function startPlaylistPlayback() {
    if (playlistQueue.length === 0) {
      showToast("连播队列为空，请先在卡片上点「＋队列」或点「📻 连播当前列表」");
      return;
    }
    const firstId = playlistQueue[0];
    await selectArticle(firstId, true);
    const resumeIdx =
      currentArticle.studyStatus === "done" ? 0 : Math.max(0, currentArticle.lastSentenceIdx || 0);
    playSentenceAt(resumeIdx, true);
  }

  function buildClozeDictationHtml(sentenceText) {
    const words = String(sentenceText || "").split(/(\s+)/);
    let contentIdx = 0;
    return words
      .map((part) => {
        if (/^\s+$/.test(part) || !part) return escapeHtml(part);
        const clean = part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
        if (clean.length >= 4) {
          contentIdx++;
          if (contentIdx % 2 === 1) {
            const lead = part.slice(0, part.indexOf(clean));
            const trail = part.slice(part.indexOf(clean) + clean.length);
            return `${escapeHtml(lead)}<span class="srs-cloze-blank">____</span>${escapeHtml(trail)}`;
          }
        }
        return escapeHtml(part);
      })
      .join("");
  }

  function syncDictationPanelToSentence() {
    if (!isDictationActive || !flatSentences.length) return;
    el.articleContainer?.querySelectorAll(".ed-sent-body.dict-unmasked").forEach((n) => {
      n.classList.remove("dict-unmasked");
    });
    const sent = flatSentences[currentSentenceIdx];
    if (!sent) return;
    if (el.dictationSentBadge) {
      el.dictationSentBadge.textContent = `句 #${currentSentenceIdx + 1} / ${flatSentences.length}`;
    }
    if (el.dictationInput) el.dictationInput.value = "";
    if (el.dictationDiffBox) {
      el.dictationDiffBox.innerHTML = "";
      el.dictationDiffBox.classList.add("hidden");
    }
    document.body.classList.toggle("dictation-blind", dictationMode === "full");
    if (el.dictationClozePrompt) {
      if (dictationMode === "cloze") {
        el.dictationClozePrompt.innerHTML = buildClozeDictationHtml(sent.en);
        el.dictationClozePrompt.classList.remove("hidden");
      } else {
        el.dictationClozePrompt.classList.add("hidden");
      }
    }
  }

  function toggleDictationTrainer(forceOpen = null) {
    isDictationActive = typeof forceOpen === "boolean" ? forceOpen : !isDictationActive;
    el.dictationPanel?.classList.toggle("hidden", !isDictationActive);
    el.btnToggleDictation?.classList.toggle("active", isDictationActive);
    if (!isDictationActive) {
      document.body.classList.remove("dictation-blind");
      return;
    }
    document.getElementById("readerPane")?.scrollTo({ top: 0, behavior: "smooth" });
    syncDictationPanelToSentence();
    el.dictationInput?.focus();
  }

  function tokenizeForDictationDiff(rawStr, isCjk) {
    const str = String(rawStr || "").trim();
    if (!str) return [];
    if (isCjk) {
      const out = [];
      for (const ch of str) {
        if (/[\p{L}\p{N}]/u.test(ch)) {
          out.push({ raw: ch, norm: ch.toLowerCase() });
        }
      }
      return out;
    }
    return str
      .split(/\s+/)
      .map((tok) => ({
        raw: tok,
        norm: tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase(),
      }))
      .filter((t) => t.norm.length > 0);
  }

  function checkCurrentDictation() {
    const sent = flatSentences[currentSentenceIdx];
    if (!sent || !el.dictationDiffBox) return;
    const isCjk = getLanguageMeta(currentArticle?.lang).isCjk;
    const targetToks = tokenizeForDictationDiff(sent.en, isCjk);
    const userToks = tokenizeForDictationDiff(el.dictationInput?.value || "", isCjk);

    if (userToks.length === 0) {
      showToast("请先听音频并在输入框写下你听到的词句");
      return;
    }

    // LCS dynamic programming alignment for word-level green/red diff
    const n = targetToks.length;
    const m = userToks.length;
    const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (targetToks[i].norm === userToks[j].norm) {
          dp[i][j] = 1 + dp[i + 1][j + 1];
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }

    const diffParts = [];
    const missedWeakForms = [];
    const weakSet = new Set(["a", "an", "the", "of", "to", "in", "for", "on", "at", "and", "or", "as", "by"]);
    let i = 0;
    let j = 0;
    let matchedCount = 0;
    while (i < n && j < m) {
      if (targetToks[i].norm === userToks[j].norm) {
        matchedCount++;
        diffParts.push(`<span class="dict-word-ok">${escapeHtml(targetToks[i].raw)}</span>`);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        if (weakSet.has(targetToks[i].norm)) missedWeakForms.push(targetToks[i].norm);
        diffParts.push(`<span class="dict-word-miss" title="漏听或拼写差异">${escapeHtml(targetToks[i].raw)}</span>`);
        i++;
      } else {
        diffParts.push(`<span class="dict-word-extra" title="多输入的词">${escapeHtml(userToks[j].raw)}</span>`);
        j++;
      }
    }
    while (i < n) {
      if (weakSet.has(targetToks[i].norm)) missedWeakForms.push(targetToks[i].norm);
      diffParts.push(`<span class="dict-word-miss" title="漏听或拼写差异">${escapeHtml(targetToks[i].raw)}</span>`);
      i++;
    }
    while (j < m) {
      diffParts.push(`<span class="dict-word-extra" title="多输入的词">${escapeHtml(userToks[j].raw)}</span>`);
      j++;
    }

    const accPct = Math.round((matchedCount / Math.max(1, n)) * 100);
    const sep = isCjk ? "" : " ";
    const weakHint =
      missedWeakForms.length > 0
        ? `<div class="muted-small" style="margin-top:5px;">💡 精听提示：注意功能词 <strong>${escapeHtml(
            Array.from(new Set(missedWeakForms)).join(", ")
          )}</strong> 在自然语流中的弱读与连读现象。</div>`
        : "";

    el.dictationDiffBox.innerHTML = `
      <div class="shadow-score-row">
        <span>🎯 听写准确度：<strong>${accPct}%</strong>（命中 ${matchedCount}/${n}）</span>
        <span class="muted-small">绿色=正确 · 红底=漏听/拼错 · 删除线=多写</span>
      </div>
      <div>${diffParts.join(sep)}</div>
      ${weakHint}
    `;
    el.dictationDiffBox.classList.remove("hidden");

    const activeBody = el.articleContainer?.querySelector(
      `.ed-sentence[data-sent-idx="${currentSentenceIdx}"] .ed-sent-body`
    );
    activeBody?.classList.add("dict-unmasked");
  }

  // Event Bindings
  function bindEvents() {
    // Top View Navigation & Dedicated Shelf Events
    if (el.btnNavShelf) {
      el.btnNavShelf.addEventListener("click", () => switchMainView("shelf"));
    }
    if (el.btnNavReader) {
      el.btnNavReader.addEventListener("click", async () => {
        if (currentArticle && currentArticle._isSummary) {
          await selectArticle(currentArticle.id, true);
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
        showToast(`已刷新文章书架（当前共 ${articles.length} 篇）`);
      });
    }
    if (el.shelfSearchInput) {
      el.shelfSearchInput.addEventListener("focus", () => {
        hydrateFullSearchIndexInBackground();
      });
      el.shelfSearchInput.addEventListener("input", () => {
        shelfSearchQuery = el.shelfSearchInput.value;
        hydrateFullSearchIndexInBackground();
        renderArticleShelf();
      });
    }
    if (el.btnClearSearch) {
      el.btnClearSearch.addEventListener("click", () => {
        shelfSearchQuery = "";
        if (el.shelfSearchInput) el.shelfSearchInput.value = "";
        renderArticleShelf();
      });
    }
    if (el.shelfLangSelect) {
      el.shelfLangSelect.addEventListener("change", () => {
        shelfLangFilter = el.shelfLangSelect.value;
        renderArticleShelf();
      });
    }
    if (el.shelfDifficultySelect) {
      el.shelfDifficultySelect.addEventListener("change", () => {
        shelfDifficultyFilter = el.shelfDifficultySelect.value;
        renderArticleShelf();
      });
    }
    if (el.btnDimCategory) {
      el.btnDimCategory.addEventListener("click", () => {
        shelfSidebarDim = "category";
        isInlineRenamingIssue = false;
        renderArticleShelf();
      });
    }
    if (el.btnDimIssue) {
      el.btnDimIssue.addEventListener("click", () => {
        shelfSidebarDim = "issue";
        shelfCategoryFilter = "ALL";
        isInlineRenamingIssue = false;
        renderArticleShelf();
      });
    }
    bindIssueQuickActionButtons();

    if (el.shelfIssueSelect) {
      el.shelfIssueSelect.addEventListener("change", () => {
        isInlineRenamingIssue = false;
        shelfIssueFilter = el.shelfIssueSelect.value;
        renderArticleShelf();
      });
    }
    if (el.shelfStatusSelect) {
      el.shelfStatusSelect.addEventListener("change", () => {
        shelfStatusFilter = el.shelfStatusSelect.value;
        if (shelfStatusFilter === "starred") shelfSpecialBucket = "STARRED";
        else if (shelfStatusFilter === "archived") shelfSpecialBucket = "ARCHIVED";
        else if (shelfSpecialBucket === "STARRED" || shelfSpecialBucket === "ARCHIVED") {
          if (shelfStatusFilter === "ALL") shelfSpecialBucket = "MAIN";
        }
        renderArticleShelf();
      });
    }
    if (el.shelfSortSelect) {
      el.shelfSortSelect.addEventListener("change", () => {
        shelfSortOrder = el.shelfSortSelect.value;
        renderArticleShelf();
      });
    }
    if (el.btnLayoutGrouped) {
      el.btnLayoutGrouped.addEventListener("click", () => {
        shelfLayoutMode = "grouped";
        renderArticleShelf();
      });
    }
    if (el.btnLayoutGrid) {
      el.btnLayoutGrid.addEventListener("click", () => {
        shelfLayoutMode = "grid";
        renderArticleShelf();
      });
    }
    if (el.btnLayoutList) {
      el.btnLayoutList.addEventListener("click", () => {
        shelfLayoutMode = "list";
        renderArticleShelf();
      });
    }
    if (el.btnResetFilters) {
      el.btnResetFilters.addEventListener("click", () => {
        shelfSpecialBucket = "MAIN";
        shelfCategoryFilter = "ALL";
        shelfLangFilter = "ALL";
        shelfDifficultyFilter = "ALL";
        shelfIssueFilter = "ALL";
        shelfStatusFilter = "ALL";
        shelfSearchQuery = "";
        isInlineRenamingIssue = false;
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
        if (isBatchMode || selectedShelfIds.size > 0) {
          isBatchMode = false;
          selectedShelfIds.clear();
        } else {
          isBatchMode = true;
        }
        renderArticleShelf();
      });
    }
    el.btnBatchSelectAll?.addEventListener("click", () => {
      const allSelected =
        lastFilteredArticleIds.length > 0 && lastFilteredArticleIds.every((id) => selectedShelfIds.has(id));
      if (allSelected) {
        lastFilteredArticleIds.forEach((id) => selectedShelfIds.delete(id));
      } else {
        lastFilteredArticleIds.forEach((id) => selectedShelfIds.add(id));
        isBatchMode = true;
      }
      renderArticleShelf();
    });
    el.btnBatchClear?.addEventListener("click", () => {
      selectedShelfIds.clear();
      renderArticleShelf();
    });
    el.btnExitBatchMode?.addEventListener("click", () => {
      isBatchMode = false;
      selectedShelfIds.clear();
      renderArticleShelf();
    });
    el.btnBatchStar?.addEventListener("click", async () => {
      const ids = Array.from(selectedShelfIds);
      if (!ids.length) return;
      const allStarred = articles.filter((a) => selectedShelfIds.has(a.id)).every((a) => a.starred);
      const nextStar = !allStarred;
      await batchPatchArticles(ids, { starred: nextStar });
      showToast(nextStar ? `⭐ 已将 ${ids.length} 篇文章加入重点精读` : `已取消 ${ids.length} 篇文章的重点标记`);
    });
    el.btnBatchDone?.addEventListener("click", async () => {
      const ids = Array.from(selectedShelfIds);
      if (!ids.length) return;
      const allDone = articles.filter((a) => selectedShelfIds.has(a.id)).every((a) => a.studyStatus === "done");
      const nextStatus = allDone ? "unread" : "done";
      await batchPatchArticles(ids, { studyStatus: nextStatus });
      showToast(nextStatus === "done" ? `✓ 已批量标记 ${ids.length} 篇为已精读` : `已将 ${ids.length} 篇恢复为未读`);
    });
    el.btnBatchArchive?.addEventListener("click", async () => {
      const ids = Array.from(selectedShelfIds);
      if (!ids.length) return;
      const allArch = articles.filter((a) => selectedShelfIds.has(a.id)).every((a) => a.archived);
      const nextArch = !allArch;
      selectedShelfIds.clear();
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
      const ids = Array.from(selectedShelfIds);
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
      const ordered = lastFilteredArticleIds.filter((id) => selectedShelfIds.has(id));
      const ids = ordered.length ? ordered : Array.from(selectedShelfIds);
      if (!ids.length) return;
      const seen = new Set(playlistQueue);
      let added = 0;
      for (const id of ids) {
        if (!seen.has(id)) {
          seen.add(id);
          playlistQueue.push(id);
          added++;
        }
      }
      updatePlaylistQueueUI();
      renderArticleShelf();
      showToast(`📻 已将 ${ids.length} 篇文章加入连播队列（当前共 ${playlistQueue.length} 篇）`, 4200, {
        label: "▶ 立即开播",
        onAction: startPlaylistPlayback,
      });
    });
    el.btnBatchAiRate?.addEventListener("click", batchAiRateSelected);
    el.btnBatchExportMd?.addEventListener("click", batchExportMarkdown);
    el.btnBatchDelete?.addEventListener("click", () => {
      batchDeleteArticlesWithUndo(Array.from(selectedShelfIds));
    });

    // Quick Peek Modal Actions
    el.btnQpStar?.addEventListener("click", () => {
      if (quickPeekArticleId) toggleShelfArticleStar(quickPeekArticleId);
    });
    el.btnQpArchive?.addEventListener("click", () => {
      if (quickPeekArticleId) archiveShelfArticleAndAdvance(quickPeekArticleId, true);
    });
    el.btnQpPrev?.addEventListener("click", () => stepShelfFocus(-1, true));
    el.btnQpNext?.addEventListener("click", () => stepShelfFocus(1, true));
    el.btnQpOpenReader?.addEventListener("click", () => {
      const targetId = quickPeekArticleId;
      closeModal("quickPeekModal");
      if (targetId) selectArticle(targetId, true);
    });
    if (el.btnStartFilteredRadio) {
      el.btnStartFilteredRadio.addEventListener("click", () => {
        if (!lastFilteredArticleIds.length) return showToast("当前列表没有可连播的文章");
        playlistQueue = lastFilteredArticleIds.slice(0, 25);
        updatePlaylistQueueUI();
        showToast(`📻 已将当前列表 ${playlistQueue.length} 篇文章载入连续听读队列！`);
        startPlaylistPlayback();
      });
    }
    if (el.btnPlayQueueNow) {
      el.btnPlayQueueNow.addEventListener("click", startPlaylistPlayback);
    }
    if (el.btnClearQueue) {
      el.btnClearQueue.addEventListener("click", () => {
        playlistQueue = [];
        updatePlaylistQueueUI();
        renderArticleShelf();
        showToast("已清空连播队列");
      });
    }
    if (el.btnAiRateInModal) {
      el.btnAiRateInModal.addEventListener("click", async () => {
        if (!editingCategoryArticleId) return;
        const rated = await aiRateSingleArticle(editingCategoryArticleId, el.btnAiRateInModal);
        if (rated) {
          if (el.selectEditDifficulty) el.selectEditDifficulty.value = String(rated.difficulty);
          if (el.inputEditDifficultyReason) el.inputEditDifficultyReason.value = rated.difficulty_reason || "";
        }
      });
    }
    if (el.btnSaveCategory) {
      el.btnSaveCategory.addEventListener("click", async () => {
        const art = articles.find((a) => a.id === editingCategoryArticleId);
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
        if (!currentArticle) return;
        await toggleShelfArticleStar(currentArticle.id);
        updateReaderMorePopoverActions();
      });
    }
    if (el.btnToggleCurrentArchive) {
      el.btnToggleCurrentArchive.addEventListener("click", async () => {
        closeAllStudioPopovers();
        if (!currentArticle) return;
        const nextArch = !currentArticle.archived;
        await batchPatchArticles([currentArticle.id], { archived: nextArch });
        updateReaderMorePopoverActions();
        showToast(nextArch ? "📥 已移入归档箱" : "↺ 已移回主书架");
      });
    }
    if (el.btnToggleArticleDone) {
      el.btnToggleArticleDone.addEventListener("click", async () => {
        if (!currentArticle) return;
        currentArticle.studyStatus = currentArticle.studyStatus === "done" ? "unread" : "done";
        if (currentArticle.studyStatus === "done") {
          currentArticle.progressPct = 100;
        }
        await saveArticleToDisk(currentArticle);
        updateReaderDoneButton();
        showToast(
          currentArticle.studyStatus === "done"
            ? "✓ 已标记为已精读！可点击上方「🎯 读后巩固」自测理解与造句"
            : "已恢复为未读状态",
          4200
        );
      });
    }
    if (el.btnPrevArticle) {
      el.btnPrevArticle.addEventListener("click", () => {
        closeAllStudioPopovers();
        if (!currentArticle || !lastFilteredArticleIds.length) return;
        const pos = lastFilteredArticleIds.indexOf(currentArticle.id);
        const prevId = pos > 0 ? lastFilteredArticleIds[pos - 1] : lastFilteredArticleIds[lastFilteredArticleIds.length - 1];
        selectArticle(prevId, true);
      });
    }
    if (el.btnNextArticle) {
      el.btnNextArticle.addEventListener("click", () => {
        closeAllStudioPopovers();
        if (!currentArticle || !lastFilteredArticleIds.length) return;
        const pos = lastFilteredArticleIds.indexOf(currentArticle.id);
        const nextId = pos >= 0 && pos + 1 < lastFilteredArticleIds.length ? lastFilteredArticleIds[pos + 1] : lastFilteredArticleIds[0];
        selectArticle(nextId, true);
      });
    }
    if (el.btnEditCurrentArticleMeta) {
      el.btnEditCurrentArticleMeta.addEventListener("click", () => {
        closeAllStudioPopovers();
        if (currentArticle) openCategoryEditorModal(currentArticle.id);
      });
    }

    // Player Controls
    el.btnPlayPause.addEventListener("click", () => {
      if (isPlayingArticle) {
        stopAllPlayback();
        el.ttsStatusText.textContent = "已暂停";
      } else {
        playSentenceAt(currentSentenceIdx, true);
      }
    });

    el.btnPrevSent.addEventListener("click", () => {
      const prev = Math.max(0, currentSentenceIdx - 1);
      if (isPlayingArticle) playSentenceAt(prev, true);
      else updateAnchorSentenceUI(prev, true);
    });

    el.btnNextSent.addEventListener("click", () => {
      const next = Math.min(flatSentences.length - 1, currentSentenceIdx + 1);
      if (isPlayingArticle) playSentenceAt(next, true);
      else updateAnchorSentenceUI(next, true);
    });

    el.btnLoopSent.addEventListener("click", () => {
      isLoopingSentence = !isLoopingSentence;
      el.btnLoopSent.classList.toggle("active", isLoopingSentence);
      showToast(isLoopingSentence ? "已开启单句循环跟读 (Shadowing)" : "已切换为连续朗读");
    });

    el.selectSpeed.addEventListener("change", () => {
      articleAudio.playbackRate = parseFloat(el.selectSpeed.value) || 1.0;
      syncAudioSpeedBadge();
    });

    if (el.selectBrowserVoice) {
      el.selectBrowserVoice.addEventListener("change", () => {
        const lang = currentArticle?.lang || "en-GB";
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
        dictationMode = btn.getAttribute("data-dict-mode") === "cloze" ? "cloze" : "full";
        document.querySelectorAll("[data-dict-mode]").forEach((b) => {
          b.classList.toggle("active", b.getAttribute("data-dict-mode") === dictationMode);
        });
        syncDictationPanelToSentence();
      });
    });
    el.btnDictPlay?.addEventListener("click", () => playSentenceAt(currentSentenceIdx, false));
    el.btnDictSlow?.addEventListener("click", () => {
      const prevSpeed = el.selectSpeed.value;
      el.selectSpeed.value = "0.8";
      playSentenceAt(currentSentenceIdx, false).finally(() => {
        el.selectSpeed.value = prevSpeed;
      });
    });
    el.btnDictPeek?.addEventListener("click", () => {
      const activeBody = el.articleContainer?.querySelector(
        `.ed-sentence[data-sent-idx="${currentSentenceIdx}"] .ed-sent-body`
      );
      activeBody?.classList.toggle("dict-unmasked");
    });
    el.btnDictNext?.addEventListener("click", () => {
      const next = Math.min(flatSentences.length - 1, currentSentenceIdx + 1);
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
      originPdfCurrentPage = Math.max(1, originPdfCurrentPage - 1);
      renderPdfSplitPage();
    });
    el.btnPdfSplitNext?.addEventListener("click", () => {
      if (!originPdfActiveDoc) return;
      originPdfCurrentPage = Math.min(originPdfActiveDoc.numPages, originPdfCurrentPage + 1);
      renderPdfSplitPage();
    });
    el.btnPdfSplitZoomOut?.addEventListener("click", () => {
      pdfSplitZoom = Math.max(0.65, Math.round((pdfSplitZoom - 0.15) * 100) / 100);
      renderPdfSplitPage();
    });
    el.btnPdfSplitZoomIn?.addEventListener("click", () => {
      pdfSplitZoom = Math.min(2.2, Math.round((pdfSplitZoom + 0.15) * 100) / 100);
      renderPdfSplitPage();
    });
    el.btnPdfSplitExpand?.addEventListener("click", () => openOriginalPdfViewer(true));
    el.btnPdfSplitClose?.addEventListener("click", () => togglePdfSplitDrawer(false));
    el.btnPdfModalToSplit?.addEventListener("click", async () => {
      closeModal("pdfOriginModal");
      isPdfSplitOpen = true;
      el.pdfSplitPane?.classList.remove("hidden");
      el.readerWorkspace?.classList.add("pdf-split-open");
      updatePdfOriginButtonVisibility();
      if (el.pdfSplitFileName && currentArticle) el.pdfSplitFileName.textContent = currentArticle.sourceFile;
      await renderPdfSplitPage();
    });
    if (el.btnPdfOriginPrev) {
      el.btnPdfOriginPrev.addEventListener("click", () => {
        originPdfCurrentPage = Math.max(1, originPdfCurrentPage - 1);
        renderOriginPdfPage();
      });
    }
    if (el.btnPdfOriginNext) {
      el.btnPdfOriginNext.addEventListener("click", () => {
        if (!originPdfActiveDoc) return;
        originPdfCurrentPage = Math.min(originPdfActiveDoc.numPages, originPdfCurrentPage + 1);
        renderOriginPdfPage();
      });
    }
    if (el.btnPdfOriginZoomOut) {
      el.btnPdfOriginZoomOut.addEventListener("click", () => {
        originPdfZoom = Math.max(0.7, Math.round((originPdfZoom - 0.2) * 10) / 10);
        renderOriginPdfPage();
      });
    }
    if (el.btnPdfOriginZoomIn) {
      el.btnPdfOriginZoomIn.addEventListener("click", () => {
        originPdfZoom = Math.min(2.5, Math.round((originPdfZoom + 0.2) * 10) / 10);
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
        if (activePopoverVocabWord) speakSnippet(activePopoverVocabWord, false);
      });
    }
    if (el.btnVocabPopKnown) {
      el.btnVocabPopKnown.addEventListener("click", () => {
        const item = vocabList[activePopoverVocabIdx];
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
      if (activeQuickWordData?.word) speakSnippet(activeQuickWordData.word, false);
    });
    el.btnQwSave?.addEventListener("click", () => {
      if (!activeQuickWordData?.word) return;
      addVocabEntry({
        word: activeQuickWordData.word,
        lemma: activeQuickWordData.lemma || "",
        phonetic: activeQuickWordData.phonetic || "",
        meaning_zh: activeQuickWordData.meaning_zh || "",
        source_sentence: activeQuickWordData.sentence || flatSentences[currentSentenceIdx]?.en || "",
        article_title: currentArticle?.title || "",
      });
      hideQuickWordPopover();
    });
    el.btnQwAskTutor?.addEventListener("click", () => {
      if (!activeQuickWordData?.word) return;
      const w = activeQuickWordData.word;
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
      playSentenceAt(currentSentenceIdx, false);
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
      el.btnShadowPlayOrig.addEventListener("click", () => playSentenceAt(currentSentenceIdx, false));
    }
    if (el.btnShadowPlayMine) {
      el.btnShadowPlayMine.addEventListener("click", () => {
        if (!lastShadowBlobUrl) return;
        stopAllPlayback();
        tutorAudio.src = lastShadowBlobUrl;
        tutorAudio.playbackRate = 1.0;
        tutorAudio.play().catch((err) => showToast(err.message));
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
      if (activeTutorAbortCtrl) {
        e.preventDefault();
        e.stopPropagation();
        activeTutorAbortCtrl.abort();
      }
    });

    el.questionForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (activeTutorAbortCtrl) {
        activeTutorAbortCtrl.abort();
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
        tutorStreamAutoFollow = dist <= 56;
      },
      { passive: true }
    );

    el.readerPane?.addEventListener("scroll", updateReaderScrollProgress, { passive: true });
    el.btnFollowSpeaking?.addEventListener("click", () => {
      userDetachedScroll = false;
      el.btnFollowSpeaking.classList.add("hidden");
      const activeSpan = el.articleContainer?.querySelector(`.ed-sentence[data-sent-idx="${currentSentenceIdx}"]`);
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
      if (!currentArticle) return;
      currentArticle.chatHistory = [];
      await saveArticleToDisk(currentArticle);
      renderChatHistory();
    });

    // Voice Interruption & Resume
    el.btnVoiceInterrupt.addEventListener("click", toggleVoiceInterruption);
    el.btnCancelRec.addEventListener("click", cancelVoiceRecording);
    el.btnResumeReading.addEventListener("click", () => {
      playSentenceAt(currentSentenceIdx, true);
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
      if (isQuickPeekOnlyOpen || activeView === "shelf") {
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
          const targetId = isQuickPeekOnlyOpen ? quickPeekArticleId : shelfFocusedId;
          if (targetId) {
            e.preventDefault();
            closeModal("quickPeekModal");
            selectArticle(targetId, true);
          }
          return;
        }
        if (e.key === "s" || e.key === "S") {
          const targetId = isQuickPeekOnlyOpen ? quickPeekArticleId : getEffectiveShelfTargetId();
          if (targetId) {
            e.preventDefault();
            toggleShelfArticleStar(targetId);
          }
          return;
        }
        if (e.key === "e" || e.key === "E") {
          const targetId = isQuickPeekOnlyOpen ? quickPeekArticleId : getEffectiveShelfTargetId();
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

      if (activeView !== "reader") return;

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
        playSentenceAt(currentSentenceIdx, false);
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
        toggleSentenceHighlightColor(currentSentenceIdx, "yellow");
      } else if (e.key === "2") {
        e.preventDefault();
        toggleSentenceHighlightColor(currentSentenceIdx, "green");
      } else if (e.key === "3") {
        e.preventDefault();
        toggleSentenceHighlightColor(currentSentenceIdx, "red");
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
      vocabViewMode = "list";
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
        if (!srsCurrentCard) return;
        speakSnippet(srsCurrentCard.source_sentence || srsCurrentCard.word, false);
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
        globalDragDepth = 0;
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
      globalDragDepth = 0;
      if (el.globalPdfDropOverlay) el.globalPdfDropOverlay.classList.add("hidden");
      const file = e.dataTransfer?.files?.[0];
      if (file) handlePdfFileSelected(file, "", { autoIfEnabled: true });
    });

    // Global Window Drag & Drop so users can drop any PDF straight onto the Bookshelf
    const hasDraggedFiles = (ev) => Array.from(ev.dataTransfer?.types || []).includes("Files");
    window.addEventListener("dragenter", (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      globalDragDepth++;
      if (el.globalPdfDropOverlay) el.globalPdfDropOverlay.classList.remove("hidden");
    });
    window.addEventListener("dragover", (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
    });
    window.addEventListener("dragleave", (e) => {
      if (!hasDraggedFiles(e)) return;
      globalDragDepth = Math.max(0, globalDragDepth - 1);
      if (globalDragDepth === 0 && el.globalPdfDropOverlay) {
        el.globalPdfDropOverlay.classList.add("hidden");
      }
    });
    window.addEventListener("drop", (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      globalDragDepth = 0;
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
        if (!loadedPdfInfo) return;
        el.pageRangeInput.value = `1-${loadedPdfInfo.numPages}`;
        renderThumbnailGrid();
      });
    }
    if (el.btnParseFullPdf) {
      el.btnParseFullPdf.addEventListener("click", () => runPdfParsing({ fullBook: true }));
    }
    const requestStopPdfParse = () => {
      if (!isPdfParsingActive) return;
      pdfParseCancelRequested = true;
      showToast("正在停止解析，待当前批次完成后保留所有已入架文章…", 4000);
    };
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
      thumbStartPage = Math.max(1, thumbStartPage - THUMBS_PER_PAGE);
      renderThumbnailGrid();
    });
    el.btnThumbNext.addEventListener("click", () => {
      if (!loadedPdfInfo) return;
      if (thumbStartPage + THUMBS_PER_PAGE <= loadedPdfInfo.numPages) {
        thumbStartPage += THUMBS_PER_PAGE;
        renderThumbnailGrid();
      }
    });
    el.pageRangeInput.addEventListener("change", () => renderThumbnailGrid());

    el.btnScanToc.addEventListener("click", async () => {
      if (!requireApiKeyOrOpenSettings() || !loadedPdfInfo) return;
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
          if (!loadedLocalPdfName && loadedPdfFileRef) {
            b64 = await fileToBase64(loadedPdfFileRef);
          }
          toc = await window.GeminiService.scanTocViaAntigravity({
            pdfName: loadedLocalPdfName,
            pdfBase64: b64,
          });
        } else {
          const tocPages = [];
          for (let p = 2; p <= Math.min(5, loadedPdfInfo.numPages); p++) tocPages.push(p);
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
    el.btnStartTextParse.addEventListener("click", async () => {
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
          const dupIdx = articles.findIndex((a) => a.id === existingDup.id);
          if (dupIdx >= 0) articles[dupIdx] = record;
        } else {
          articles.unshift(record);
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
    });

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
      if (!vocabList.length) return showToast("生词本为空");
      const tsv = vocabList
        .map((v) =>
          [v.word, v.meaning_zh, v.source_sentence, v.article_title]
            .map((col) => String(col || "").replace(/[\t\r\n]+/g, " "))
            .join("\t")
        )
        .join("\n");
      downloadBlobFile("reading_vocab_anki.tsv", tsv, "text/tab-separated-values;charset=utf-8");
    });

    el.btnExportMd.addEventListener("click", () => {
      if (!vocabList.length) return showToast("生词本为空");
      const md =
        "# 多语种精读生词与长难句笔记\n\n" +
        vocabList
          .map(
            (v, i) =>
              `### ${i + 1}. ${v.word}\n- **释义/用法**：${v.meaning_zh}\n- **原句**：*${v.source_sentence}*\n- **来源**：${v.article_title}\n`
          )
          .join("\n");
      downloadBlobFile("reading_vocab_notes.md", md, "text/markdown;charset=utf-8");
    });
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

  // Draggable Resizable Pane Splitters with Persisted Widths (P1-5)
  function initPaneResizers() {
    const loadWidths = () => {
      try {
        return JSON.parse(localStorage.getItem(PANE_WIDTHS_KEY) || "{}");
      } catch {
        return {};
      }
    };
    const applySavedWidths = (w) => {
      if (!el.readerWorkspace) return;
      if (w.pdfWidth) el.readerWorkspace.style.setProperty("--pdf-pane-width", `${w.pdfWidth}px`);
      else el.readerWorkspace.style.removeProperty("--pdf-pane-width");
      if (w.tutorWidth) el.readerWorkspace.style.setProperty("--tutor-pane-width", `${w.tutorWidth}px`);
      else el.readerWorkspace.style.removeProperty("--tutor-pane-width");
      if (w.tutorSplitWidth) el.readerWorkspace.style.setProperty("--tutor-pane-split-width", `${w.tutorSplitWidth}px`);
      else el.readerWorkspace.style.removeProperty("--tutor-pane-split-width");
    };
    const saveWidths = (partial) => {
      const merged = { ...loadWidths(), ...partial };
      localStorage.setItem(PANE_WIDTHS_KEY, JSON.stringify(merged));
      applySavedWidths(merged);
    };

    applySavedWidths(loadWidths());

    if (el.pdfSplitResizer && el.pdfSplitPane) {
      el.pdfSplitResizer.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        el.pdfSplitResizer.classList.add("dragging");
        document.body.classList.add("is-resizing-panes");
        const onMove = (moveEv) => {
          const wsRect = el.readerWorkspace.getBoundingClientRect();
          const tutorW = el.readerWorkspace.classList.contains("tutor-collapsed")
            ? 0
            : el.tutorPane?.getBoundingClientRect().width || 340;
          const maxPdf = Math.max(290, wsRect.width - tutorW - 350);
          const nextW = Math.round(Math.max(270, Math.min(maxPdf, moveEv.clientX - wsRect.left)));
          el.readerWorkspace.style.setProperty("--pdf-pane-width", `${nextW}px`);
        };
        const onUp = () => {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          el.pdfSplitResizer.classList.remove("dragging");
          document.body.classList.remove("is-resizing-panes");
          const finalW = Math.round(el.pdfSplitPane.getBoundingClientRect().width);
          if (finalW >= 260) saveWidths({ pdfWidth: finalW });
          renderPdfSplitPage();
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      });
      el.pdfSplitResizer.addEventListener("dblclick", () => {
        saveWidths({ pdfWidth: null });
        renderPdfSplitPage();
        showToast("已恢复原刊分屏默认宽度", 2000);
      });
    }

    if (el.tutorPaneResizer && el.tutorPane) {
      el.tutorPaneResizer.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        el.tutorPaneResizer.classList.add("dragging");
        document.body.classList.add("is-resizing-panes");
        const isSplit = () => el.readerWorkspace.classList.contains("pdf-split-open");
        const propName = () => (isSplit() ? "--tutor-pane-split-width" : "--tutor-pane-width");
        const onMove = (moveEv) => {
          const wsRect = el.readerWorkspace.getBoundingClientRect();
          const pdfW = isSplit() ? el.pdfSplitPane?.getBoundingClientRect().width || 320 : 0;
          const maxTutor = Math.max(290, Math.min(640, wsRect.width - pdfW - 350));
          const nextW = Math.round(Math.max(280, Math.min(maxTutor, wsRect.right - moveEv.clientX)));
          el.readerWorkspace.style.setProperty(propName(), `${nextW}px`);
        };
        const onUp = () => {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          el.tutorPaneResizer.classList.remove("dragging");
          document.body.classList.remove("is-resizing-panes");
          const finalW = Math.round(el.tutorPane.getBoundingClientRect().width);
          if (finalW >= 270) {
            if (isSplit()) saveWidths({ tutorSplitWidth: finalW });
            else saveWidths({ tutorWidth: finalW });
          }
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      });
      el.tutorPaneResizer.addEventListener("dblclick", () => {
        if (el.readerWorkspace.classList.contains("pdf-split-open")) {
          saveWidths({ tutorSplitWidth: null });
        } else {
          saveWidths({ tutorWidth: null });
        }
        showToast("已恢复外教面板默认宽度", 2000);
      });
    }

    window.addEventListener("pagehide", () => commitPendingArticleDeletion(true));
  }

  // Bootstrap Application
  async function init() {
    initClientPresenceHeartbeat();
    initPaneResizers();
    applyTypographySettings();
    syncAudioSpeedBadge();

    if (navigator.webdriver === true) {
      el.idePreviewBanner?.classList.remove("hidden");
      el.btnOpenExternal?.classList.remove("hidden");
    }

    // Fire Antigravity status check in parallel so first-paint Bookshelf never blocks on backend auth checks
    updateApiStatusIndicator();
    window.GeminiService.checkAntigravityStatus()
      .then(() => updateApiStatusIndicator())
      .catch(() => {});
    bindEvents();

    try {
      const [artRes, vocRes] = await Promise.all([fetch("/api/articles?summary=1"), fetch("/api/vocab")]);
      if (artRes.ok) articles = await artRes.json();
      if (vocRes.ok) vocabList = await vocRes.json();
    } catch {
      articles = [];
      vocabList = [];
    }

    if (!Array.isArray(articles) || articles.length === 0) {
      const demo = structuredClone(window.SAMPLE_ECONOMIST_ARTICLE);
      articles = [demo];
      await saveArticleToDisk(demo);
    }

    articles.forEach(normalizeArticleRecord);
    el.vocabCountBadge.textContent = String(vocabList.length || 0);
    updateSrsDueBadge();
    populateBrowserVoicePicker();
    // Pre-select the first magazine article in cover-to-cover page order without blocking first paint
    const sortedByPage = articles.slice().sort((a, b) => a.pageNumber - b.pageNumber);
    selectArticle(sortedByPage[0].id, false);
    switchMainView("shelf");

    // Silently hydrate full body text after idle so full-sentence bookshelf search is instant
    setTimeout(() => hydrateFullSearchIndexInBackground(), 3000);
  }

  init();
})();
