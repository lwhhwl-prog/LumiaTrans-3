// Lumina Translate — Standalone Bilingual Document Reader Core Coordinator
// Orchestrates document parsing/loading, active-tab live DOM capture, viewport translation queue,
// OCR bbox recognition, bookshelf persistence, and modular Rich/PDF/Export/Explain controllers.

let settings = { ...globalThis.LUMINA_DEFAULTS };
let currentDoc = null;
let translations = {};
let editedOriginals = {};
let tocOpen = false;
let pdfOutlineItems = [];
let activeTocId = null;
let currentPdfPage = 1;
let searchQuery = '';
const sentenceMap = new Map();
const paragraphMap = new Map();
const spanIndex = new Map(); // sid -> { source: HTMLSpanElement|null, target: HTMLSpanElement }
const mathTargetIndex = new Map(); // pid -> { para, targetBox }
let activeSids = [];
let prevActiveSids = new Set();
let prevHoveredSid = null;
let prevSpotKey = '';
let spotlight = null; // { targetSide: 'source'|'target', sid: string, phrase: string }
const inFlightPids = new Set();
const visiblePids = new Set();
let translateAllRunning = false;
let currentDocCacheKey = '';
let intersectionObserver = null;
let cacheSaveTimer = null;
let scrollSaveTimer = null;
let activePointerCleanup = null;
let privacyMode = false;
let ocrRunning = false;

let tocFilterQuery = '';
let zenMode = false;

const $ = (id) => document.getElementById(id);

const docMetaChip = $('docMetaChip');
const fileInput = $('fileInput');
const tocToggleBtn = $('tocToggleBtn');
const tocBackdrop = $('tocBackdrop');
const tocDrawer = $('tocDrawer');
const tocCloseBtn = $('tocCloseBtn');
const tocList = $('tocList');
const tocCount = $('tocCount');
const tocFilterWrap = $('tocFilterWrap');
const tocFilterInput = $('tocFilterInput');
const readerSearchWrap = $('readerSearchWrap');
const readerSearchInput = $('readerSearchInput');
const readerSearchClearBtn = $('readerSearchClearBtn');
const openFileBtn = $('openFileBtn');
const bookshelfBtn = $('bookshelfBtn');
const bookshelfDrawer = $('bookshelfDrawer');
const bookshelfList = $('bookshelfList');
const closeBookshelfBtn = $('closeBookshelfBtn');
const swapDirBtn = $('swapDirBtn');
const providerSelect = $('providerSelect');
const translateAllBtn = $('translateAllBtn');
const privacyModeBtn = $('privacyModeBtn');
const privacyModeState = $('privacyModeState');
const privacyDot = $('privacyDot');
const exportMdBtn = $('exportMdBtn');
const exportPrivacyToggle = $('exportPrivacyToggle');
const popoutWinBtn = $('popoutWinBtn');
const openOptionsBtn = $('openOptionsBtn');
const progressFill = $('progressFill');
const statusBanner = $('statusBanner');
const workspace = $('workspace');
const crystalPanel = $('crystalPanel');
const wsResizeLeft = $('wsResizeLeft');
const wsResizeRight = $('wsResizeRight');
const dropzone = $('dropzone');
const dropTitle = $('dropTitle');
const dropSubtitle = $('dropSubtitle');
const readerView = $('readerView');
const splitResizer = $('splitResizer');
const sourceLangBadge = $('sourceLangBadge');
const targetLangBadge = $('targetLangBadge');
const deck = $('deck');
const dragOverlay = $('dragOverlay');
const pdfOrigLeftPane = $('pdfOrigLeftPane');
const pdfOrigRightPane = $('pdfOrigRightPane');
const pdfViewOrigBtn = $('pdfViewOrigBtn');
const pdfViewBilingualBtn = $('pdfViewBilingualBtn');
const viewInterleavedBtn = $('viewInterleavedBtn');
const pdfEyeFilterBtn = $('pdfEyeFilterBtn');
const appearanceBtn = $('appearanceBtn');
const appearancePanel = $('appearancePanel');
const aaSerifCheckbox = $('aaSerifCheckbox');
const aaDblEditCheckbox = $('aaDblEditCheckbox');
const moreMenuBtn = $('moreMenuBtn');
const moreMenuPanel = $('moreMenuPanel');
const zenModeBtn = $('zenModeBtn');
const zenExitBar = $('zenExitBar');
const zenTocBtn = $('zenTocBtn');
const zenExitBtn = $('zenExitBtn');
const shortcutsBtn = $('shortcutsBtn');
const shortcutsModalOverlay = $('shortcutsModalOverlay');
const shortcutsCloseBtn = $('shortcutsCloseBtn');
const scannedOcrBarEl = $('scannedOcrBar');
const scannedOcrInfoEl = $('scannedOcrInfo');
const ocrAllScannedBtnEl = $('ocrAllScannedBtn');

const SPLIT_RATIO_KEY = 'lumina_ext_split_v1';
const WS_WIDTH_KEY = 'lumina_ext_ws_width_v1';
const READER_PREFS_KEY = 'lumina_ext_reader_prefs_v1';

const DEFAULT_READER_PREFS = {
  theme: 'auto',
  layout: 'split',
  fontSize: 'md',
  lineHeight: 'comfortable',
  serifSource: false,
  pdfEyeFilter: 'none',
  dblClickEdit: false
};

let readerPrefs = { ...DEFAULT_READER_PREFS };

function loadReaderPrefs() {
  try {
    const raw = localStorage.getItem(READER_PREFS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    if (['auto', 'paper', 'sepia', 'dark'].includes(parsed.theme)) readerPrefs.theme = parsed.theme;
    if (['split', 'interleaved', 'target-only', 'source-only'].includes(parsed.layout)) readerPrefs.layout = parsed.layout;
    if (['sm', 'md', 'lg'].includes(parsed.fontSize)) readerPrefs.fontSize = parsed.fontSize;
    if (['compact', 'comfortable', 'relaxed'].includes(parsed.lineHeight)) readerPrefs.lineHeight = parsed.lineHeight;
    if (typeof parsed.serifSource === 'boolean') readerPrefs.serifSource = parsed.serifSource;
    if (['none', 'warm', 'dark'].includes(parsed.pdfEyeFilter)) readerPrefs.pdfEyeFilter = parsed.pdfEyeFilter;
    if (typeof parsed.dblClickEdit === 'boolean') readerPrefs.dblClickEdit = parsed.dblClickEdit;
  } catch {
    // ignore invalid persisted prefs
  }
}

function saveReaderPrefs() {
  try {
    localStorage.setItem(READER_PREFS_KEY, JSON.stringify(readerPrefs));
  } catch {
    // ignore storage errors
  }
}

loadReaderPrefs();

try {
  const savedSplit = Number(localStorage.getItem(SPLIT_RATIO_KEY));
  if (Number.isFinite(savedSplit) && savedSplit >= 25 && savedSplit <= 75) {
    readerView.style.setProperty('--split-left', `${savedSplit}%`);
  }
  const savedWsW = Number(localStorage.getItem(WS_WIDTH_KEY));
  if (Number.isFinite(savedWsW) && savedWsW >= 680 && savedWsW <= 2200) {
    workspace.style.setProperty('--workspace-max-w', `${Math.round(savedWsW)}px`);
  }
} catch {
  // ignore storage errors
}

function showBanner(msg) {
  if (!msg) {
    statusBanner.textContent = '';
    statusBanner.classList.remove('visible');
    return;
  }
  statusBanner.textContent = msg;
  statusBanner.classList.add('visible');
}

function sendRuntimeMessage(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message || '扩展通信失败' });
        return;
      }
      resolve(res || { ok: false, error: '未收到后台响应' });
    });
  });
}

function countTranslated() {
  if (!currentDoc || !Array.isArray(currentDoc.paragraphs)) return { done: 0, total: 0 };
  let done = 0;
  let total = 0;
  for (const p of currentDoc.paragraphs) {
    for (const s of p.sentences || []) {
      total++;
      if (translations[s.id]) done++;
    }
  }
  return { done, total };
}

function fillSpanWithSpotlight(spanEl, text, phrase, editMeta) {
  globalThis.LuminaReaderRichRender.fillSpanWithSpotlight(spanEl, text, phrase, Boolean(currentDoc?.richMarkdown), editMeta);
}

// ---------------------------------------------------------------------------
// Initialize Modular Controllers (Lightbox, Explain/TTS, PDF View, Export)
// ---------------------------------------------------------------------------
const lightbox = globalThis.LuminaReaderRichRender.createLightboxController({
  overlay: $('imageLightboxOverlay'),
  title: $('imageLightboxTitle'),
  caption: $('imageLightboxCaption'),
  openOrig: $('imageLightboxOpenOrig'),
  closeBtn: $('imageLightboxCloseBtn'),
  img: $('imageLightboxImg')
});

const explainCtrl = globalThis.LuminaReaderExplain.createExplainController({
  elements: {
    explainCard: $('explainCard'),
    explainHead: $('explainHead'),
    explainBackBtn: $('explainBackBtn'),
    explainWord: $('explainWord'),
    explainPos: $('explainPos'),
    explainYoudaoLink: $('explainYoudaoLink'),
    explainSpeakSelBtn: $('explainSpeakSelBtn'),
    explainCloseBtn: $('explainCloseBtn'),
    explainBody: $('explainBody'),
    explainVocabBtn: $('explainVocabBtn')
  },
  getSettings: () => settings,
  getCurrentDoc: () => currentDoc,
  sendRuntimeMessage,
  showBanner,
  setSpotlight: (nextSpot) => {
    spotlight = nextSpot;
    applyHighlightClasses();
  },
  setActivePointerCleanup: (fn) => {
    activePointerCleanup = fn;
  },
  runActivePointerCleanup: () => {
    activePointerCleanup?.();
  }
});

function handleLeftPdfTextSelect({ selectedText, paragraph, x, y }) {
  if (!selectedText) return;
  const sentences = Array.isArray(paragraph?.sentences) ? paragraph.sentences : [];
  const lowerSel = selectedText.slice(0, 32).toLowerCase();
  const matchedSent =
    sentences.find((s) => (s.text || '').toLowerCase().includes(lowerSel)) || sentences[0] || null;
  const sentenceId = matchedSent?.id || null;
  const srcSentence = matchedSent?.text || paragraph?.text || selectedText;
  const tgtSentence = sentenceId
    ? translations[sentenceId] || ''
    : sentences
        .map((s) => translations[s.id] || '')
        .filter(Boolean)
        .join(' ');

  if (sentenceId) {
    activeSids = [sentenceId];
    applyHighlightClasses();
  }
  void explainCtrl.openPopover({
    selectedText,
    side: 'source',
    sentenceId,
    sentenceText: srcSentence,
    pairedSentenceText: tgtSentence,
    x,
    y
  });
}

const pdfViewCtrl = globalThis.LuminaReaderPdfView.createPdfOriginalViewController({
  elements: {
    pdfViewSwitch: $('pdfViewSwitch'),
    pdfViewOrigBtn: $('pdfViewOrigBtn'),
    pdfViewBilingualBtn: $('pdfViewBilingualBtn'),
    pdfOriginalView: $('pdfOriginalView'),
    pdfPrevPageBtn: $('pdfPrevPageBtn'),
    pdfPageInput: $('pdfPageInput'),
    pdfPageTotalLabel: $('pdfPageTotalLabel'),
    pdfNextPageBtn: $('pdfNextPageBtn'),
    pdfZoomOutBtn: $('pdfZoomOutBtn'),
    pdfZoomLabel: $('pdfZoomLabel'),
    pdfZoomInBtn: $('pdfZoomInBtn'),
    pdfZoomFitBtn: $('pdfZoomFitBtn'),
    pdfSyncScrollBtn: $('pdfSyncScrollBtn'),
    pdfSearchNav: $('pdfSearchNav'),
    pdfSearchCount: $('pdfSearchCount'),
    pdfSearchPrevBtn: $('pdfSearchPrevBtn'),
    pdfSearchNextBtn: $('pdfSearchNextBtn'),
    pdfOrigLeftPane: $('pdfOrigLeftPane'),
    pdfOrigRightPane,
    deck,
    leftColHeaderLabel: $('leftColHeaderLabel')
  },
  getCurrentDoc: () => currentDoc,
  getTranslations: () => translations,
  getEditedOriginals: () => editedOriginals,
  getCurrentDocCacheKey: () => currentDocCacheKey,
  isOcrRunning: () => ocrRunning,
  sentenceMap,
  spanIndex,
  mathTargetIndex,
  refreshTranslatedMathBlock,
  setupViewportObserver,
  translateParagraph,
  runOcrOnPages,
  onLeftPdfTextSelect: handleLeftPdfTextSelect,
  onPdfOutlineLoaded: (items) => {
    pdfOutlineItems = Array.isArray(items) ? items : [];
    renderTocDrawer();
  },
  onCurrentPageChange: (pg) => {
    currentPdfPage = pg;
    syncActiveTocByPage(pg);
    updateReadingProgressUI();
  },
  onViewModeUpdated: () => {
    syncViewSwitcherState();
    applyReaderPrefs();
  },
  onSelectBilingual: () => {
    const wasOrig = pdfViewCtrl.isOriginalModeActive();
    if (readerPrefs.layout === 'interleaved') {
      readerPrefs.layout = 'split';
      saveReaderPrefs();
    }
    if (wasOrig) {
      pdfViewCtrl.setViewMode('bilingual');
      renderDocumentDeck();
    } else {
      applyReaderPrefs();
    }
  },
  showBanner,
  onFallbackToBilingual: () => renderDocumentDeck()
});

function syncViewSwitcherState() {
  const activeOrig = typeof pdfViewCtrl !== 'undefined' && pdfViewCtrl.isOriginalModeActive();
  if (pdfViewOrigBtn) pdfViewOrigBtn.classList.toggle('active', activeOrig);
  if (pdfViewBilingualBtn) {
    pdfViewBilingualBtn.classList.toggle('active', !activeOrig && readerPrefs.layout !== 'interleaved');
  }
  if (viewInterleavedBtn) {
    viewInterleavedBtn.classList.toggle('active', !activeOrig && readerPrefs.layout === 'interleaved');
  }
}

function applyReaderPrefs() {
  const rootStyle = document.documentElement.style;
  const resolvedTheme =
    readerPrefs.theme === 'auto'
      ? settings.theme === 'light'
        ? 'paper'
        : settings.theme === 'dark'
          ? 'dark'
          : 'auto'
      : readerPrefs.theme;
  document.body.dataset.readerTheme = resolvedTheme;
  document.body.dataset.serifSource = readerPrefs.serifSource ? '1' : '0';

  const sizeMap = { sm: '14px', md: '15px', lg: '17px' };
  const lineMap = { compact: '1.62', comfortable: '1.84', relaxed: '2.05' };
  rootStyle.setProperty('--reader-font-size', sizeMap[readerPrefs.fontSize] || '15px');
  rootStyle.setProperty('--reader-line-height', lineMap[readerPrefs.lineHeight] || '1.84');

  const activeOrig = typeof pdfViewCtrl !== 'undefined' && pdfViewCtrl.isOriginalModeActive();
  if (readerView) {
    readerView.dataset.layout = activeOrig ? 'split' : readerPrefs.layout;
  }

  if (pdfOrigLeftPane) {
    pdfOrigLeftPane.classList.toggle('pdf-filter-warm', readerPrefs.pdfEyeFilter === 'warm');
    pdfOrigLeftPane.classList.toggle('pdf-filter-dark', readerPrefs.pdfEyeFilter === 'dark');
  }
  if (pdfEyeFilterBtn) {
    const filterLabels = { none: '原色', warm: '暖纸', dark: '暗色' };
    pdfEyeFilterBtn.textContent = filterLabels[readerPrefs.pdfEyeFilter] || '原色';
    pdfEyeFilterBtn.classList.toggle('is-active', readerPrefs.pdfEyeFilter !== 'none');
  }

  if (appearancePanel) {
    appearancePanel.querySelectorAll('[data-aa-theme]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.aaTheme === readerPrefs.theme);
    });
    appearancePanel.querySelectorAll('[data-aa-layout]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.aaLayout === readerPrefs.layout);
    });
    appearancePanel.querySelectorAll('[data-aa-size]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.aaSize === readerPrefs.fontSize);
    });
    appearancePanel.querySelectorAll('[data-aa-line]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.aaLine === readerPrefs.lineHeight);
    });
    appearancePanel.querySelectorAll('[data-aa-pdf-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.aaPdfFilter === readerPrefs.pdfEyeFilter);
    });
  }
  if (aaSerifCheckbox) aaSerifCheckbox.checked = Boolean(readerPrefs.serifSource);
  if (aaDblEditCheckbox) aaDblEditCheckbox.checked = Boolean(readerPrefs.dblClickEdit);
  syncParaActionBarTooltips();
  syncViewSwitcherState();
}

function syncParaActionBarTooltips() {
  if (!deck) return;
  const activeOrig = typeof pdfViewCtrl !== 'undefined' && pdfViewCtrl.isOriginalModeActive();
  const isSourceOnly = !activeOrig && readerPrefs.layout === 'source-only';
  deck.querySelectorAll('.para-act-btn[data-para-action="copy"]').forEach((btn) => {
    const label = isSourceOnly ? '复制本段原文' : '复制本段译文';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  });
  deck.querySelectorAll('.para-act-btn[data-para-action="speak"]').forEach((btn) => {
    const label = isSourceOnly ? '朗读本段原文' : '朗读本段译文';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  });
}

function updateReaderPrefs(patch) {
  readerPrefs = { ...readerPrefs, ...patch };
  saveReaderPrefs();
  applyReaderPrefs();
}

applyReaderPrefs();

function updatePrivacyModeUI() {
  if (privacyModeBtn) {
    privacyModeBtn.classList.toggle('is-privacy', privacyMode);
  }
  if (privacyModeState) {
    privacyModeState.textContent = privacyMode ? '已开启' : '关闭';
  }
  if (privacyDot) {
    privacyDot.classList.toggle('visible', privacyMode);
  }
  if (exportPrivacyToggle) {
    exportPrivacyToggle.classList.toggle('is-privacy', privacyMode);
    exportPrivacyToggle.textContent = privacyMode ? '已开启隐私不落盘' : '开启隐私不落盘';
  }
}

const exportCtrl = globalThis.LuminaReaderExport.createExportController({
  elements: {
    exportMdBtn,
    exportModalOverlay: $('exportModalOverlay'),
    exportModalSub: $('exportModalSub'),
    exportCloseBtn: $('exportCloseBtn'),
    exportCancelBtn: $('exportCancelBtn'),
    exportRunBtn: $('exportRunBtn'),
    exportNoBufferWarn: $('exportNoBufferWarn'),
    exportOrigFmtDesc: $('exportOrigFmtDesc'),
    exportDocxFmtDesc: $('exportDocxFmtDesc'),
    exportPdfFmtDesc: $('exportPdfFmtDesc'),
    exportStatusBox: $('exportStatusBox')
  },
  getCurrentDoc: () => currentDoc,
  getTranslations: () => translations,
  countTranslated,
  sendRuntimeMessage,
  updatePrivacyModeUI
});

// ---------------------------------------------------------------------------
// Toolbar, Progress, Persistence & Highlighting
// ---------------------------------------------------------------------------
function getReaderLangName(code) {
  const api = globalThis.LuminaCore?.languages;
  if (api?.getLanguageSpec) return api.getLanguageSpec(code).nativeLabel;
  const fallback = {
    'zh-CN': '简体中文',
    'en-US': 'English',
    'ja-JP': '日本語',
    'ko-KR': '한국어',
    'fr-FR': 'Français',
    'de-DE': 'Deutsch',
    'es-ES': 'Español'
  };
  return fallback[code] || '简体中文';
}

function updateToolbarState() {
  const sourceLang = settings.sourceLang || 'auto';
  const targetLang = settings.targetLang || 'zh-CN';
  const sourceSelect = $('sourceLangSelect');
  if (sourceSelect && sourceSelect.value !== sourceLang) sourceSelect.value = sourceLang;
  const targetSelect = $('targetLangSelect');
  if (targetSelect && targetSelect.value !== targetLang) targetSelect.value = targetLang;
  if (swapDirBtn) swapDirBtn.textContent = `译为 ${getReaderLangName(targetLang)}`;
  if (targetLangBadge) targetLangBadge.textContent = getReaderLangName(targetLang);
  if (sourceLangBadge) {
    sourceLangBadge.textContent =
      sourceLang !== 'auto'
        ? getReaderLangName(sourceLang)
        : currentDoc?.detectedLang
          ? getReaderLangName(currentDoc.detectedLang)
          : '自动识别';
  }
  if (providerSelect.value !== settings.provider) {
    providerSelect.value = settings.provider || 'deepseek';
  }
}

function updateReadingProgressUI() {
  if (!progressFill) return;
  if (!currentDoc) {
    progressFill.style.width = '0%';
    return;
  }
  let pct = 0;
  if (pdfViewCtrl.isOriginalModeActive()) {
    const total = Math.max(1, currentDoc.pageCount || 1);
    pct = Math.min(100, Math.max(0, Math.round((currentPdfPage / total) * 100)));
  } else {
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    pct = Math.min(100, Math.max(0, Math.round((window.scrollY / maxScroll) * 100)));
  }
  progressFill.style.width = `${pct}%`;
}

function updateProgressUI() {
  if (!currentDoc || currentDoc.sentenceCount <= 0) {
    if (progressFill) progressFill.style.width = '0%';
    translateAllBtn.style.display = 'none';
    if (exportMdBtn) exportMdBtn.style.display = 'none';
    return;
  }
  const { done } = countTranslated();
  const pct = Math.round((done / currentDoc.sentenceCount) * 100);
  translateAllBtn.style.display = 'inline-flex';
  if (exportMdBtn) exportMdBtn.style.display = 'inline-flex';
  if (translateAllRunning) {
    translateAllBtn.textContent = `暂停 ${pct}%`;
  } else if (pct >= 100) {
    translateAllBtn.textContent = '已对齐 100%';
  } else {
    translateAllBtn.textContent = `翻译全文 ${pct}%`;
  }
  if (tocOpen) {
    renderTocDrawer();
  }
}

function computeDocCacheKey() {
  if (!currentDoc) return '';
  const p = settings.provider || 'deepseek';
  const m = settings.models?.[p] || '';
  return `${currentDoc.id}|${p}|${m}|${settings.sourceLang || 'auto'}|${settings.targetLang || 'zh-CN'}|${settings.style || 'natural'}`;
}

function persistCurrentDocToBookshelf() {
  if (privacyMode || !currentDoc || !globalThis.LuminaCore?.db?.saveReaderDocument) return;
  const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  const scrollProgress = Math.max(0, Math.min(1, window.scrollY / maxScroll));
  const compactParagraphs = currentDoc.paragraphs.map((p) => {
    if (p.kind !== 'image') return p;
    let copy = p;
    if (p.imageAssetKey && p.imageDataUrl) {
      copy = { ...copy };
      delete copy.imageDataUrl;
    }
    if (Array.isArray(p.galleryImages) && p.galleryImages.some((g) => g?.assetKey && g?.dataUrl)) {
      if (copy === p) copy = { ...p };
      copy.galleryImages = p.galleryImages.map((g) => {
        if (g?.assetKey && g?.dataUrl) {
          const gCopy = { ...g };
          delete gCopy.dataUrl;
          return gCopy;
        }
        return g;
      });
    }
    return copy;
  });
  void globalThis.LuminaCore.db
    .saveReaderDocument({
      docId: currentDoc.id,
      fileName: currentDoc.fileName,
      format: currentDoc.format,
      fileSize: currentDoc.fileSize,
      pageCount: currentDoc.pageCount,
      charCount: currentDoc.charCount,
      sentenceCount: currentDoc.sentenceCount,
      detectedLang: currentDoc.detectedLang,
      richMarkdown: currentDoc.richMarkdown,
      sourceUrl: currentDoc.sourceUrl,
      sourceAssetKey: currentDoc.sourceAssetKey,
      scannedPages: currentDoc.scannedPages,
      ocrAppliedPages: currentDoc.ocrAppliedPages,
      paragraphs: compactParagraphs,
      translations: { ...translations },
      editedOriginals: Object.keys(editedOriginals).length > 0 ? { ...editedOriginals } : undefined,
      scrollPosition: scrollProgress,
      updatedAt: Date.now()
    })
    .catch(() => {});
}

function scheduleSaveDocCache(key) {
  if (!key || privacyMode) return;
  if (cacheSaveTimer) clearTimeout(cacheSaveTimer);
  const snapshot = { ...translations };
  cacheSaveTimer = setTimeout(() => {
    if (privacyMode) return;
    globalThis.LuminaDocParser.saveCachedDocTranslations(key, snapshot);
    persistCurrentDocToBookshelf();
  }, 350);
}

function refreshTranslatedMathBlock(pid) {
  const rec = mathTargetIndex.get(pid);
  if (!rec) return;
  const { para, targetBox } = rec;
  const mdCore = globalThis.LuminaCore?.markdown;
  if (!para.mathTemplate || !mdCore?.reassembleTranslatedMath) return;
  const allReady = para.sentences.every((s) => Boolean(translations[s.id]));
  if (!allReady) return;
  const translatedLatex = mdCore.reassembleTranslatedMath(
    para.mathTemplate,
    para.mathLabels || para.sentences.map((s) => s.text),
    para.sentences.map((s) => translations[s.id])
  );
  globalThis.LuminaReaderRichRender.renderKatexInto(targetBox, translatedLatex, true);
}

function getEffectiveSearchPhrase() {
  const t = String(searchQuery || '').trim();
  if (!t) return '';
  return t.length >= 2 || /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(t) ? t : '';
}

function getHighlightPhraseForSpan(sid, side) {
  if (spotlight && spotlight.targetSide === side && spotlight.sid === sid && spotlight.phrase) {
    return spotlight.phrase;
  }
  return getEffectiveSearchPhrase();
}

function applyHighlightClasses() {
  const nextActive = new Set(activeSids);
  for (const sid of prevActiveSids) {
    if (!nextActive.has(sid)) {
      const pair = spanIndex.get(sid);
      pair?.source?.classList.remove('is-active');
      pair?.target?.classList.remove('is-active');
    }
  }
  for (const sid of nextActive) {
    const pair = spanIndex.get(sid);
    pair?.source?.classList.add('is-active');
    if (pair?.target && pair.target.classList.contains('sent')) {
      pair.target.classList.add('is-active');
    }
  }
  prevActiveSids = nextActive;

  const nextSpotKey = spotlight ? `${spotlight.targetSide}|${spotlight.sid}|${spotlight.phrase}` : '';
  if (prevSpotKey !== nextSpotKey) {
    if (prevSpotKey) {
      const [oldSide, oldSid] = prevSpotKey.split('|');
      const oldPair = spanIndex.get(oldSid);
      const oldEl = oldSide === 'source' ? oldPair?.source : oldPair?.target;
      const oldText = oldSide === 'source' ? (sentenceMap.get(oldSid)?.text || '') : (translations[oldSid] || '');
      if (oldEl && oldText && oldEl.dataset.editing !== '1') {
        const fallbackPhrase = getHighlightPhraseForSpan(oldSid, oldSide);
        const editMeta =
          oldSide === 'target' ? { editable: true, sid: oldSid, isEdited: Boolean(editedOriginals[oldSid]) } : undefined;
        fillSpanWithSpotlight(oldEl, oldText, fallbackPhrase, editMeta);
        oldEl.dataset.spotApplied = fallbackPhrase;
      }
    }
    if (spotlight) {
      const pair = spanIndex.get(spotlight.sid);
      const el = spotlight.targetSide === 'source' ? pair?.source : pair?.target;
      const text =
        spotlight.targetSide === 'source'
          ? (sentenceMap.get(spotlight.sid)?.text || '')
          : (translations[spotlight.sid] || '');
      if (el && text && el.dataset.editing !== '1') {
        const editMeta =
          spotlight.targetSide === 'target'
            ? { editable: true, sid: spotlight.sid, isEdited: Boolean(editedOriginals[spotlight.sid]) }
            : undefined;
        fillSpanWithSpotlight(el, text, spotlight.phrase, editMeta);
        el.dataset.spotApplied = spotlight.phrase;
      }
    }
    prevSpotKey = nextSpotKey;
  }
}

function setHoverSid(sid) {
  if (prevHoveredSid === sid) return;
  if (prevHoveredSid) {
    const prevPair = spanIndex.get(prevHoveredSid);
    prevPair?.source?.classList.remove('is-hovered');
    prevPair?.target?.classList.remove('is-hovered');
  }
  prevHoveredSid = sid || null;
  if (!prevHoveredSid) return;
  const pair = spanIndex.get(prevHoveredSid);
  pair?.source?.classList.add('is-hovered');
  if (pair?.target && pair.target.classList.contains('sent')) {
    pair.target.classList.add('is-hovered');
  }
}

function updateTranslatedSentenceNode(sid, translatedText) {
  const sentMeta = sentenceMap.get(sid);
  if (sentMeta && mathTargetIndex.has(sentMeta.paragraphId)) {
    refreshTranslatedMathBlock(sentMeta.paragraphId);
    return;
  }
  const el = spanIndex.get(sid)?.target;
  if (!el || el.dataset.editing === '1') return;
  el.className = prevActiveSids.has(sid) ? 'sent is-active' : 'sent';
  if (prevHoveredSid === sid) el.classList.add('is-hovered');
  const spotPhrase = getHighlightPhraseForSpan(sid, 'target');
  fillSpanWithSpotlight(el, translatedText, spotPhrase, {
    editable: true,
    sid,
    isEdited: Boolean(editedOriginals[sid])
  });
  el.dataset.spotApplied = spotPhrase;
}

// ---------------------------------------------------------------------------
// Inline Sentence Translation Editing & TOC Outline Navigation
// ---------------------------------------------------------------------------
function handleEditTranslation(sid, nextText) {
  const enhancer = globalThis.LuminaCore?.readerEnhancements;
  if (!enhancer?.applyManualTranslationEdit) return;
  const res = enhancer.applyManualTranslationEdit(translations, editedOriginals, sid, nextText);
  if (!res.changed) {
    updateTranslatedSentenceNode(sid, translations[sid] || '');
    return;
  }
  translations = res.translations;
  editedOriginals = res.editedOriginals;
  const origSent = sentenceMap.get(sid);
  if (origSent?.text && docSentenceMemory && translations[sid]) {
    docSentenceMemory.set(getTranslationMemoryScope(), origSent.text, translations[sid]);
  }
  updateTranslatedSentenceNode(sid, translations[sid]);
  if (currentDocCacheKey) {
    scheduleSaveDocCache(currentDocCacheKey);
  }
  persistCurrentDocToBookshelf();
  updateProgressUI();
}

function handleRestoreTranslation(sid) {
  const enhancer = globalThis.LuminaCore?.readerEnhancements;
  if (!enhancer?.restoreOriginalTranslation) return;
  const res = enhancer.restoreOriginalTranslation(translations, editedOriginals, sid);
  translations = res.translations;
  editedOriginals = res.editedOriginals;
  const origSent = sentenceMap.get(sid);
  if (origSent?.text && docSentenceMemory && translations[sid]) {
    docSentenceMemory.set(getTranslationMemoryScope(), origSent.text, translations[sid]);
  }
  updateTranslatedSentenceNode(sid, translations[sid] || '');
  if (currentDocCacheKey) {
    scheduleSaveDocCache(currentDocCacheKey);
  }
  persistCurrentDocToBookshelf();
}

function triggerInlineEditForSid(sid, explicitSpan) {
  if (!sid || !translations[sid]) return;
  const targetSpan = explicitSpan || spanIndex.get(sid)?.target;
  if (!targetSpan || !targetSpan.classList.contains('sent')) return;
  explainCtrl.closePopover();
  globalThis.LuminaReaderRichRender.openInlineSentenceEditor(targetSpan, sid, {
    currentText: translations[sid],
    originalAiText: editedOriginals[sid],
    onSave: (id, nextText) => handleEditTranslation(id, nextText),
    onRestore: (id) => handleRestoreTranslation(id),
    onClose: () => updateTranslatedSentenceNode(sid, translations[sid] || '')
  });
}

function computeTocItems() {
  if (!currentDoc) return [];
  if (currentDoc.format === 'pdf' && pdfOutlineItems.length > 0) {
    return pdfOutlineItems;
  }
  const builder = globalThis.LuminaCore?.readerEnhancements?.buildHeadingTocItems;
  if (typeof builder !== 'function') return [];
  return builder(currentDoc.paragraphs || [], {
    format: currentDoc.format,
    pageCount: currentDoc.pageCount || 1
  });
}

function setTocOpen(nextOpen) {
  tocOpen = Boolean(nextOpen);
  if (tocDrawer) {
    tocDrawer.classList.toggle('visible', tocOpen);
    tocDrawer.setAttribute('aria-hidden', tocOpen ? 'false' : 'true');
  }
  if (tocBackdrop) {
    tocBackdrop.classList.toggle('visible', tocOpen);
    tocBackdrop.setAttribute('aria-hidden', tocOpen ? 'false' : 'true');
  }
  if (tocToggleBtn) {
    tocToggleBtn.setAttribute('aria-expanded', tocOpen ? 'true' : 'false');
  }
  if (tocOpen) {
    renderTocDrawer();
    requestAnimationFrame(() => {
      tocList?.querySelector('.toc-item.is-active')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }
}

function syncActiveTocByPage(pg) {
  const items = computeTocItems();
  let matched = null;
  for (const item of items) {
    if (typeof item.pageNumber === 'number' && item.pageNumber <= pg) {
      matched = item.id;
    }
  }
  if (matched && matched !== activeTocId) {
    activeTocId = matched;
    if (tocOpen) renderTocDrawer();
  }
}

function handleSelectTocItem(item) {
  if (!item) return;
  activeTocId = item.id;
  if (pdfViewCtrl.isOriginalModeActive()) {
    pdfViewCtrl.jumpToTarget({ pageNumber: item.pageNumber, paragraphId: item.paragraphId });
  } else {
    let targetEl = null;
    if (item.paragraphId) {
      targetEl = deck.querySelector(`.para-row[data-pid="${CSS.escape(item.paragraphId)}"]`);
    }
    if (!targetEl && item.pageNumber) {
      targetEl = deck.querySelector(`.page-divider[data-page="${item.pageNumber}"]`);
    }
    targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  renderTocDrawer();
  setTocOpen(false);
}

function computeTocSectionProgress(items) {
  const progressMap = new Map();
  if (!currentDoc || !Array.isArray(currentDoc.paragraphs) || items.length === 0) return progressMap;
  const paras = currentDoc.paragraphs;
  const paraIndexById = new Map();
  paras.forEach((p, idx) => paraIndexById.set(p.id, idx));

  const anchors = items.map((item) => {
    if (item.paragraphId && paraIndexById.has(item.paragraphId)) {
      return paraIndexById.get(item.paragraphId);
    }
    if (typeof item.pageNumber === 'number') {
      const idx = paras.findIndex((p) => (p.pageNumber || 1) >= item.pageNumber);
      if (idx !== -1) return idx;
    }
    return -1;
  });

  for (let i = 0; i < items.length; i++) {
    const startIdx = anchors[i];
    if (startIdx < 0) continue;
    let endIdx = paras.length;
    for (let j = i + 1; j < items.length; j++) {
      if (anchors[j] > startIdx) {
        endIdx = anchors[j];
        break;
      }
    }
    let total = 0;
    let done = 0;
    for (let k = startIdx; k < endIdx; k++) {
      for (const s of paras[k].sentences || []) {
        total++;
        if (translations[s.id]) done++;
      }
    }
    if (total > 0) {
      progressMap.set(items[i].id, Math.round((done / total) * 100));
    }
  }
  return progressMap;
}

function getTocItemTranslatedTitle(item) {
  if (!item || !currentDoc) return '';
  let para = item.paragraphId ? paragraphMap.get(item.paragraphId) : null;
  if (!para && typeof item.pageNumber === 'number' && Array.isArray(currentDoc.paragraphs)) {
    const normTitle = String(item.title || '').trim().toLowerCase();
    para =
      currentDoc.paragraphs.find(
        (p) =>
          p.pageNumber === item.pageNumber &&
          Array.isArray(p.sentences) &&
          p.sentences.length > 0 &&
          (String(p.text || '').trim().toLowerCase() === normTitle ||
            String(p.text || '').trim().toLowerCase().startsWith(normTitle))
      ) || null;
  }
  if (!para || !Array.isArray(para.sentences) || para.sentences.length === 0) return '';
  return para.sentences
    .map((s) => translations[s.id] || '')
    .filter(Boolean)
    .join(' ')
    .trim();
}

function renderTocDrawer() {
  if (!tocList) return;
  const items = computeTocItems();
  if (tocFilterWrap) {
    tocFilterWrap.style.display = items.length > 5 ? 'block' : 'none';
  }
  const trMap = new Map();
  for (const it of items) {
    const tr = getTocItemTranslatedTitle(it);
    if (tr) trMap.set(it.id, tr);
  }
  const q = tocFilterQuery.trim().toLowerCase();
  const filtered = q
    ? items.filter((it) => {
        if ((it.title || '').toLowerCase().includes(q)) return true;
        const tr = trMap.get(it.id);
        return Boolean(tr && tr.toLowerCase().includes(q));
      })
    : items;
  if (tocCount) {
    tocCount.textContent = items.length > 0 ? (q ? `${filtered.length}/${items.length}` : `${items.length} 项`) : '';
  }
  tocList.textContent = '';
  if (!currentDoc || items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'toc-empty';
    empty.textContent = currentDoc
      ? '当前文档未检测到章节标题或 PDF 书签大纲。'
      : '导入文档后将自动生成章节目录大纲。';
    tocList.appendChild(empty);
    return;
  }
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'toc-empty';
    empty.textContent = `未找到包含「${tocFilterQuery.trim()}」的章节。`;
    tocList.appendChild(empty);
    return;
  }

  const progressMap = computeTocSectionProgress(items);
  const frag = document.createDocumentFragment();
  for (const item of filtered) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = item.id === activeTocId ? 'toc-item is-active' : 'toc-item';
    const indent = Math.max(0, Math.min(3, (item.level || 1) - 1)) * 12;
    btn.style.paddingLeft = `${8 + indent}px`;

    const trTitle = trMap.get(item.id) || '';
    const showSub = Boolean(trTitle) && trTitle.toLowerCase() !== String(item.title || '').trim().toLowerCase();

    const col = document.createElement('div');
    col.className = 'toc-item-col';
    const label = document.createElement('span');
    label.className = 'toc-item-label';
    label.textContent = item.title;
    label.title = showSub ? `${item.title}\n${trTitle}` : item.title;
    col.appendChild(label);

    if (showSub) {
      const sub = document.createElement('span');
      sub.className = 'toc-item-sub';
      sub.textContent = trTitle;
      sub.title = trTitle;
      col.appendChild(sub);
    }

    const pct = progressMap.get(item.id);
    if (typeof pct === 'number') {
      const bar = document.createElement('div');
      bar.className = 'toc-item-bar';
      const fill = document.createElement('div');
      fill.className = 'toc-item-bar-fill';
      fill.style.width = `${pct}%`;
      bar.appendChild(fill);
      col.appendChild(bar);
    }
    btn.appendChild(col);

    if (typeof pct === 'number') {
      const pctEl = document.createElement('span');
      pctEl.className = 'toc-item-pct';
      pctEl.textContent = `${pct}%`;
      btn.appendChild(pctEl);
    }
    if (typeof item.pageNumber === 'number') {
      const pg = document.createElement('span');
      pg.className = 'toc-item-page';
      pg.textContent = `P${item.pageNumber}`;
      btn.appendChild(pg);
    }
    btn.addEventListener('click', () => handleSelectTocItem(item));
    frag.appendChild(btn);
  }
  tocList.appendChild(frag);
}

function applySearchQuery(nextQ) {
  searchQuery = String(nextQ || '');
  if (readerSearchClearBtn) {
    readerSearchClearBtn.classList.toggle('visible', searchQuery.trim().length > 0);
  }
  if (pdfViewCtrl.isOriginalModeActive()) {
    pdfViewCtrl.setSearchQuery(searchQuery);
    return;
  }
  const q = searchQuery.trim().toLowerCase();
  const rows = deck.querySelectorAll('.para-row[data-pid]');
  const visiblePages = new Set();
  let matchedCount = 0;

  for (const row of rows) {
    const pid = row.dataset.pid;
    const para = paragraphMap.get(pid);
    let matched = true;
    if (q && para) {
      matched =
        (para.text || '').toLowerCase().includes(q) ||
        (para.sentences || []).some(
          (s) => (s.text || '').toLowerCase().includes(q) || (translations[s.id] || '').toLowerCase().includes(q)
        );
    }
    row.classList.toggle('is-search-hidden', !matched);
    if (matched) {
      matchedCount++;
      if (para?.pageNumber) visiblePages.add(String(para.pageNumber));
    }
  }

  deck.querySelectorAll('.page-divider[data-page]').forEach((div) => {
    div.classList.toggle('is-search-hidden', Boolean(q) && !visiblePages.has(div.dataset.page));
  });

  const existingEmpty = deck.querySelector('.search-empty-state');
  if (q && matchedCount === 0) {
    const emptyEl = existingEmpty || document.createElement('div');
    emptyEl.className = 'search-empty-state';
    emptyEl.textContent = `未找到包含「${searchQuery.trim()}」的原文或译文段落`;
    if (!existingEmpty) deck.appendChild(emptyEl);
  } else if (existingEmpty) {
    existingEmpty.remove();
  }

  // Refresh inline keyword highlights on spans (skip spans currently being edited)
  for (const [sid, pair] of spanIndex.entries()) {
    const srcEl = pair?.source;
    if (srcEl && srcEl.dataset.editing !== '1') {
      const nextSrcPhrase = getHighlightPhraseForSpan(sid, 'source');
      const prevSrcPhrase = srcEl.dataset.spotApplied || '';
      if (nextSrcPhrase !== prevSrcPhrase) {
        const srcText = sentenceMap.get(sid)?.text || '';
        if (srcText) {
          fillSpanWithSpotlight(srcEl, srcText, nextSrcPhrase);
          srcEl.dataset.spotApplied = nextSrcPhrase;
        }
      }
    }
    const tgtEl = pair?.target;
    if (tgtEl && tgtEl.classList.contains('sent') && tgtEl.dataset.editing !== '1') {
      const nextTgtPhrase = getHighlightPhraseForSpan(sid, 'target');
      const prevTgtPhrase = tgtEl.dataset.spotApplied || '';
      if (nextTgtPhrase !== prevTgtPhrase) {
        const tgtText = translations[sid] || '';
        if (tgtText) {
          fillSpanWithSpotlight(tgtEl, tgtText, nextTgtPhrase, {
            editable: true,
            sid,
            isEdited: Boolean(editedOriginals[sid])
          });
          tgtEl.dataset.spotApplied = nextTgtPhrase;
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Document Deck Rendering
// ---------------------------------------------------------------------------
function renderDocumentDeck() {
  deck.textContent = '';
  sentenceMap.clear();
  paragraphMap.clear();
  spanIndex.clear();
  mathTargetIndex.clear();
  prevActiveSids.clear();
  prevHoveredSid = null;
  prevSpotKey = '';
  if (!currentDoc) {
    if (tocToggleBtn) tocToggleBtn.style.display = 'none';
    if (readerSearchWrap) readerSearchWrap.classList.remove('visible');
    setTocOpen(false);
    pdfViewCtrl.destroy();
    pdfViewCtrl.updateViewModeUI();
    return;
  }

  dropzone.style.display = 'none';
  readerView.classList.add('visible');
  if (tocToggleBtn) tocToggleBtn.style.display = 'inline-flex';
  if (readerSearchWrap) readerSearchWrap.classList.add('visible');
  updateToolbarState();
  const sizeStr =
    currentDoc.fileSize < 1024 * 1024
      ? `${(currentDoc.fileSize / 1024).toFixed(1)} KB`
      : `${(currentDoc.fileSize / (1024 * 1024)).toFixed(1)} MB`;
  docMetaChip.textContent = `${currentDoc.fileName} · ${currentDoc.paragraphs.length} 块 · ${currentDoc.sentenceCount} 句 · ${sizeStr}`;
  document.title = `${currentDoc.fileName} — Lumina 双语对照`;

  pdfViewCtrl.updateViewModeUI();
  renderTocDrawer();
  if (pdfViewCtrl.isOriginalModeActive()) {
    for (const para of currentDoc.paragraphs) {
      paragraphMap.set(para.id, para);
      for (const s of para.sentences || []) {
        sentenceMap.set(s.id, { text: s.text, paragraphId: para.id });
      }
    }
    updateProgressUI();
    updateReadingProgressUI();
    updateScannedOcrBar();
    void pdfViewCtrl.render();
    return;
  }
  pdfViewCtrl.destroy();

  const rich = globalThis.LuminaReaderRichRender;
  const renderCtx = {
    currentDoc,
    translations,
    editedOriginals,
    sentenceMap,
    spanIndex,
    mathTargetIndex,
    refreshTranslatedMathBlock,
    sendRuntimeMessage,
    lightbox
  };
  const frag = document.createDocumentFragment();
  let lastPage = null;

  for (const para of currentDoc.paragraphs) {
    paragraphMap.set(para.id, para);
    if (currentDoc.format === 'pdf' && para.pageNumber && para.pageNumber !== lastPage) {
      const divider = document.createElement('div');
      divider.className = 'page-divider';
      divider.dataset.page = String(para.pageNumber);
      divider.textContent = `第 ${para.pageNumber} 页 · Page ${para.pageNumber}`;
      frag.appendChild(divider);
      lastPage = para.pageNumber;
    }

    const row = document.createElement('div');
    row.className = 'para-row';
    row.dataset.pid = para.id;

    if (para.isScannedPlaceholder) {
      const full = document.createElement('div');
      full.className = 'md-full-row';
      const card = document.createElement('div');
      card.style.cssText = 'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:12px 16px;border-radius:14px;border:1px dashed var(--border);background:rgba(0,113,227,0.05);font-size:12.5px;';
      const info = document.createElement('span');
      info.style.color = 'var(--muted)';
      info.textContent = para.text;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'primary-btn';
      btn.style.cssText = 'padding:5px 12px;font-size:12px;';
      btn.textContent = `AI OCR 识别第 ${para.pageNumber || 1} 页`;
      btn.addEventListener('click', () => void runOcrOnPages([para.pageNumber || 1]));
      card.append(info, btn);
      full.appendChild(card);
      row.appendChild(full);
    } else if (para.kind === 'hr') {
      const hrWrap = document.createElement('div');
      hrWrap.className = 'md-hr-row';
      const hr = document.createElement('hr');
      hr.className = 'md-hr';
      hrWrap.appendChild(hr);
      row.appendChild(hrWrap);
    } else if (para.kind === 'image') {
      rich.buildImageParagraphRow(row, para, renderCtx);
    } else if (para.kind === 'code') {
      rich.buildCodeParagraphRow(row, para);
    } else if (para.kind === 'math') {
      rich.buildMathParagraphRow(row, para, renderCtx);
    } else if (para.kind === 'table' && Array.isArray(para.tableRows) && para.tableRows.length > 0) {
      rich.buildTableParagraphRow(row, para, renderCtx);
    } else {
      rich.buildTextParagraphRow(row, para, renderCtx);
    }

    frag.appendChild(row);
  }

  deck.appendChild(frag);
  syncParaActionBarTooltips();
  if (searchQuery.trim()) applySearchQuery(searchQuery);
  updateProgressUI();
  updateReadingProgressUI();
  setupViewportObserver();
  updateScannedOcrBar();
}

// ---------------------------------------------------------------------------
// Translation Pipeline & Viewport Observer
// ---------------------------------------------------------------------------
const docSentenceMemory =
  globalThis.LuminaCore?.docAccel?.SentenceTranslationMemory
    ? new globalThis.LuminaCore.docAccel.SentenceTranslationMemory(8000)
    : null;

function getTranslationMemoryScope() {
  const p = settings.provider || 'bing';
  return {
    provider: p,
    model: settings.models?.[p] || '',
    sourceLang: settings.sourceLang || 'auto',
    targetLang: settings.targetLang || 'zh-CN',
    style: settings.style || 'natural'
  };
}

let viewportQueue = null;
function ensureViewportQueue() {
  if (viewportQueue) return viewportQueue;
  const createQueue = globalThis.LuminaCore?.docAccel?.createPriorityTranslationQueue;
  if (typeof createQueue !== 'function') return null;
  viewportQueue = createQueue({
    getConcurrency: () => (settings.provider === 'bing' || settings.provider === 'google' ? 4 : 3),
    isPriorityVisible: (pid) => visiblePids.has(pid),
    runTask: (task) => translateParagraph(task.para, task.runKey, false)
  });
  return viewportQueue;
}

function enqueueParagraphTranslation(para, runKey, highPriority = true) {
  if (!para || para.skipTranslation || !Array.isArray(para.sentences) || para.sentences.length === 0) return;
  if (!para.sentences.some((s) => !translations[s.id])) return;
  const q = ensureViewportQueue();
  if (q) {
    q.enqueue({ id: para.id, para, runKey }, highPriority);
  } else {
    void translateParagraph(para, runKey, false);
  }
}

function scheduleLookAheadPrefetch(runKey) {
  const computeLookAhead = globalThis.LuminaCore?.docAccel?.computeLookAheadParagraphs;
  if (typeof computeLookAhead !== 'function' || !currentDoc?.paragraphs) return;
  const upcoming = computeLookAhead(
    currentDoc.paragraphs,
    visiblePids,
    (p) => !inFlightPids.has(p.id) && (p.sentences || []).some((s) => !translations[s.id]),
    3
  );
  for (const p of upcoming) {
    enqueueParagraphTranslation(p, runKey, false);
  }
}

async function translateParagraph(para, runCacheKey, forceRetranslate = false) {
  if (para.skipTranslation || !Array.isArray(para.sentences) || para.sentences.length === 0) return;
  const targets = forceRetranslate ? para.sentences : para.sentences.filter((s) => !translations[s.id]);
  if (targets.length === 0) return;
  if (inFlightPids.has(para.id)) return;

  inFlightPids.add(para.id);
  try {
    const mdCore = globalThis.LuminaCore?.markdown;
    const accel = globalThis.LuminaCore?.docAccel;
    const memScope = getTranslationMemoryScope();
    const shouldProtectInline = para.kind !== 'math' && Boolean(mdCore?.protectInlineMarkdown);
    const chunkSize = 12;
    for (let i = 0; i < targets.length; i += chunkSize) {
      if (runCacheKey !== currentDocCacheKey) return;
      const chunk = targets.slice(i, i + chunkSize);

      const protectionMap = new Map();
      const origTextBySid = new Map();
      const immediateResults = {};
      const itemsToSendRaw = [];

      for (const s of chunk) {
        origTextBySid.set(s.id, s.text);
        if (!forceRetranslate && docSentenceMemory) {
          const memHit = docSentenceMemory.get(memScope, s.text);
          if (memHit) {
            immediateResults[s.id] = memHit;
            continue;
          }
        }
        if (shouldProtectInline) {
          const prot = mdCore.protectInlineMarkdown(s.text);
          if (prot.isPureProtected) {
            immediateResults[s.id] = s.text;
            continue;
          }
          protectionMap.set(s.id, prot);
          itemsToSendRaw.push({ id: s.id, text: prot.protectedText });
        } else {
          itemsToSendRaw.push({ id: s.id, text: s.text });
        }
      }

      for (const [sid, tText] of Object.entries(immediateResults)) {
        translations[sid] = tText;
        updateTranslatedSentenceNode(sid, tText);
      }
      if (itemsToSendRaw.length === 0) {
        if (Object.keys(immediateResults).length > 0) {
          scheduleSaveDocCache(runCacheKey);
          updateProgressUI();
        }
        continue;
      }

      const deduped = accel?.deduplicateBatchItems
        ? accel.deduplicateBatchItems(itemsToSendRaw)
        : { uniqueItems: itemsToSendRaw, duplicateIdsByRepresentative: new Map() };
      const itemsToSend = deduped.uniqueItems;

      let res = null;
      const maxRetries = 3;
      for (let attempt = 0; attempt < maxRetries; attempt++) {
        if (runCacheKey !== currentDocCacheKey) return;
        res = await sendRuntimeMessage({
          type: 'LUMINA_TRANSLATE_BATCH',
          payload: {
            items: itemsToSend,
            provider: settings.provider,
            sourceLang: settings.sourceLang || 'auto',
            targetLang: settings.targetLang,
            style: settings.style
          }
        });
        if (res?.ok) break;
        const errText = String(res?.error || '');
        const retryable = /429|timeout|network|fetch|502|503|504|rate/i.test(errText);
        if (!retryable || attempt === maxRetries - 1) break;
        await new Promise((r) => setTimeout(r, 450 * Math.pow(2, attempt)));
      }
      if (runCacheKey !== currentDocCacheKey) return;
      if (!res?.ok) {
        showBanner(res?.error || '段落翻译失败，请检查模型 API Key 配置。');
        return;
      }
      if (res.data?.fallbackNotice) {
        showBanner(res.data.fallbackNotice);
      }
      const rawIncoming = res.data?.results || {};
      const incoming = accel?.expandDeduplicatedResults
        ? accel.expandDeduplicatedResults(rawIncoming, deduped.duplicateIdsByRepresentative)
        : rawIncoming;
      for (const [sid, rawText] of Object.entries(incoming)) {
        const prot = protectionMap.get(sid);
        const restored =
          prot && mdCore?.restoreInlineMarkdown
            ? mdCore.restoreInlineMarkdown(rawText, prot.placeholders)
            : rawText;
        if (forceRetranslate) {
          delete editedOriginals[sid];
        }
        translations[sid] = restored;
        updateTranslatedSentenceNode(sid, restored);
        if (!res.data?.fallbackNotice && docSentenceMemory) {
          const orig = origTextBySid.get(sid);
          if (orig) docSentenceMemory.set(memScope, orig, restored);
        }
      }
      if (!res.data?.fallbackNotice) {
        scheduleSaveDocCache(runCacheKey);
      }
      updateProgressUI();
    }
  } finally {
    inFlightPids.delete(para.id);
  }
}

function setupViewportObserver() {
  if (intersectionObserver) intersectionObserver.disconnect();
  visiblePids.clear();
  if (!currentDoc) return;
  const runKey = currentDocCacheKey;
  const activeOrig = pdfViewCtrl.isOriginalModeActive();
  const rootEl = activeOrig ? pdfOrigRightPane : null;
  const containerEl = activeOrig ? pdfOrigRightPane : deck;
  if (!containerEl) return;
  intersectionObserver = new IntersectionObserver(
    (entries) => {
      let sawVisible = false;
      for (const entry of entries) {
        const pid = entry.target.dataset.pid;
        if (!pid) continue;
        if (entry.isIntersecting) {
          visiblePids.add(pid);
          sawVisible = true;
          const para = paragraphMap.get(pid);
          if (para && para.sentences.some((s) => !translations[s.id])) {
            enqueueParagraphTranslation(para, runKey, true);
          }
        } else {
          visiblePids.delete(pid);
        }
      }
      if (sawVisible) {
        scheduleLookAheadPrefetch(runKey);
      }
    },
    { root: rootEl, rootMargin: '420px 0px' }
  );
  const rows = containerEl.querySelectorAll('.para-row[data-pid]');
  for (const r of rows) intersectionObserver.observe(r);
}

async function activateDocumentTranslation(initialScrollProgress = 0, options = {}) {
  if (!currentDoc) return;
  showBanner('');
  translateAllRunning = false;
  inFlightPids.clear();
  viewportQueue?.clear();
  currentDocCacheKey = computeDocCacheKey();
  const runKey = currentDocCacheKey;

  const loaded = await globalThis.LuminaDocParser.loadCachedDocTranslations(runKey);
  if (runKey !== currentDocCacheKey) return;
  if (options?.preserveExisting) {
    translations = { ...(translations || {}), ...(loaded || {}) };
  } else {
    translations = { ...(loaded || {}) };
    editedOriginals = {};
  }
  if (docSentenceMemory && currentDoc?.paragraphs) {
    const memScope = getTranslationMemoryScope();
    for (const p of currentDoc.paragraphs) {
      for (const s of p.sentences || []) {
        const tr = translations[s.id];
        if (tr) docSentenceMemory.set(memScope, s.text, tr);
      }
    }
  }
  renderDocumentDeck();
  persistCurrentDocToBookshelf();

  if (initialScrollProgress > 0.01) {
    requestAnimationFrame(() => {
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo({ top: Math.round(maxScroll * initialScrollProgress), behavior: 'instant' });
    });
  }

  const initial = currentDoc.paragraphs.slice(0, 4);
  for (const p of initial) {
    if (p.sentences.some((s) => !translations[s.id])) {
      enqueueParagraphTranslation(p, runKey, true);
    }
  }
}

// ---------------------------------------------------------------------------
// Document Loading (Local File, URL Article, Active-Tab Live DOM Capture)
// ---------------------------------------------------------------------------
async function loadDocumentFromBuffer(buffer, fileName, mimeType) {
  showBanner('');
  explainCtrl.closePopover();
  activeSids = [];
  spotlight = null;
  translations = {};
  editedOriginals = {};
  pdfOutlineItems = [];
  activeTocId = null;
  tocFilterQuery = '';
  if (tocFilterInput) tocFilterInput.value = '';
  currentPdfPage = 1;
  searchQuery = '';
  if (readerSearchInput) readerSearchInput.value = '';
  if (readerSearchClearBtn) readerSearchClearBtn.classList.remove('visible');
  setTocOpen(false);
  dropTitle.textContent = `正在解析 ${fileName}…`;
  dropSubtitle.textContent = '纯本地离线解析中，请稍候…';
  if (crystalPanel) crystalPanel.classList.add('is-parsing');
  try {
    currentDoc = await globalThis.LuminaDocParser.parseBuffer(buffer, fileName, mimeType, (page, total) => {
      dropTitle.textContent = `正在解析 PDF 第 ${page} / ${total} 页…`;
    });
    pdfViewCtrl.resetForNewDoc(currentDoc);
    if (!privacyMode && typeof globalThis.LuminaDocParser.persistDocumentAssets === 'function') {
      void globalThis.LuminaDocParser.persistDocumentAssets(currentDoc).catch(() => {});
    }
    const suggestedTarget = currentDoc.detectedLang === 'zh-CN' ? 'en-US' : 'zh-CN';
    if (settings.targetLang === currentDoc.detectedLang) {
      settings.targetLang = suggestedTarget;
      updateToolbarState();
    }
    await activateDocumentTranslation();
  } catch (err) {
    dropTitle.textContent = '将 PDF、Word (.docx)、Markdown (.md) 或 TXT 拖拽至此';
    dropSubtitle.textContent = '支持 .pdf · .docx · .txt · .md 纯本地解析。';
    showBanner(err?.message || '文档解析失败，请确认文件格式正确。');
  } finally {
    if (crystalPanel) crystalPanel.classList.remove('is-parsing');
  }
}

async function handleFileObject(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  await loadDocumentFromBuffer(buf, file.name, file.type);
}

async function loadArticleIntoReader(articleData) {
  explainCtrl.closePopover();
  activeSids = [];
  spotlight = null;
  translations = {};
  editedOriginals = {};
  pdfOutlineItems = [];
  activeTocId = null;
  tocFilterQuery = '';
  if (tocFilterInput) tocFilterInput.value = '';
  currentPdfPage = 1;
  searchQuery = '';
  if (readerSearchInput) readerSearchInput.value = '';
  if (readerSearchClearBtn) readerSearchClearBtn.classList.remove('visible');
  setTocOpen(false);
  currentDoc = globalThis.LuminaDocParser.buildParsedDocumentFromArticle(articleData);
  pdfViewCtrl.resetForNewDoc(currentDoc);
  if (!privacyMode && typeof globalThis.LuminaDocParser.persistDocumentAssets === 'function') {
    void globalThis.LuminaDocParser.persistDocumentAssets(currentDoc).catch(() => {});
  }
  const suggestedTarget = currentDoc.detectedLang === 'zh-CN' ? 'en-US' : 'zh-CN';
  if (settings.targetLang === currentDoc.detectedLang) {
    settings.targetLang = suggestedTarget;
    updateToolbarState();
  }
  await activateDocumentTranslation();
}

async function loadPendingWebCapture() {
  const res = await chrome.storage.local.get('luminaPendingWebCapture');
  const snapshot = res?.luminaPendingWebCapture;
  void chrome.storage.local.remove('luminaPendingWebCapture').catch(() => {});
  if (!snapshot || !snapshot.html) {
    showBanner('未找到待导入的实时网页内容，请回到目标网页重新点击“精读本页”。');
    return false;
  }

  dropTitle.textContent = `正在解析网页：${snapshot.title || snapshot.url || ''}…`;
  dropSubtitle.textContent = '正在从实时 DOM 提取正文、插图、表格与公式…';
  if (crystalPanel) crystalPanel.classList.add('is-parsing');
  try {
    const extractor = globalThis.LuminaCore?.epubAndArticle?.extractArticleFromHtml;
    if (typeof extractor !== 'function') {
      throw new Error('缺少网页正文提取模块，请重新加载扩展。');
    }
    const extracted = extractor(snapshot.html, snapshot.url || '');
    if (!extracted || (!extracted.blocks?.length && !extracted.paragraphs?.length)) {
      throw new Error('未能从该网页提取到有效正文内容。');
    }
    await loadArticleIntoReader({
      title: extracted.title || snapshot.title || '网页精读',
      byline: extracted.byline || '',
      siteName: extracted.siteName || '',
      url: snapshot.url || '',
      blocks: extracted.blocks,
      paragraphs: extracted.paragraphs
    });
    return true;
  } catch (err) {
    dropTitle.textContent = '将 PDF、Word (.docx)、Markdown (.md) 或 TXT 拖拽至此';
    dropSubtitle.textContent = '支持 .pdf · .docx · .txt · .md 纯本地解析。';
    showBanner(err?.message || '实时网页解析失败，请重试。');
    return false;
  } finally {
    if (crystalPanel) crystalPanel.classList.remove('is-parsing');
  }
}

// ---------------------------------------------------------------------------
// Scanned PDF Multimodal AI OCR (Local Canvas Render + Background Vision API)
// ---------------------------------------------------------------------------
function updateScannedOcrBar() {
  if (!scannedOcrBarEl || !scannedOcrInfoEl || !ocrAllScannedBtnEl) return;
  const pages = currentDoc?.scannedPages;
  if (!currentDoc || currentDoc.format !== 'pdf' || !Array.isArray(pages) || pages.length === 0) {
    scannedOcrBarEl.style.display = 'none';
    return;
  }
  const preview = pages.slice(0, 6).join('、') + (pages.length > 6 ? '…' : '');
  scannedOcrBarEl.style.display = 'flex';
  scannedOcrInfoEl.textContent = ocrRunning
    ? `正在对扫描页执行本机渲染与视觉 AI OCR 识别（剩余 ${pages.length} 页）…`
    : `检测到 ${pages.length} 页纯图片扫描页（第 ${preview} 页），支持本地渲染并调用视觉 AI OCR 识别后双语对照。`;
  ocrAllScannedBtnEl.disabled = ocrRunning;
  ocrAllScannedBtnEl.textContent = ocrRunning ? 'OCR 识别中…' : `一键 AI OCR 识别全部 ${pages.length} 页`;
}

async function runOcrOnPages(pageNumbers, options) {
  if (!currentDoc || ocrRunning) return;
  if (!currentDoc.sourceBuffer) {
    showBanner('当前 PDF 未保留原始二进制缓冲（例如来自历史书架），请重新拖入该 PDF 文件后再执行视觉 OCR。');
    return;
  }
  const forceRefresh = Boolean(options?.forceRefresh);
  const uniquePages = Array.from(new Set(pageNumbers.filter((n) => Number.isFinite(n) && n >= 1)));
  if (uniquePages.length === 0) return;

  ocrRunning = true;
  updateScannedOcrBar();
  showBanner(
    uniquePages.length === 1
      ? `正在使用视觉 AI ${forceRefresh ? '重新识别' : '识别'}第 ${uniquePages[0]} 页（保留公式、表格与段落排版）…`
      : `正在使用视觉 AI 识别 ${uniquePages.length} 页 PDF…`
  );
  let recognizedCount = 0;

  try {
    for (let i = 0; i < uniquePages.length; i++) {
      const pageNum = uniquePages[i];
      if (!currentDoc) break;
      if (scannedOcrInfoEl) {
        scannedOcrInfoEl.textContent = `正在识别第 ${pageNum} 页（${i + 1}/${uniquePages.length}）：${forceRefresh ? '本机渲染图像…' : '检查本地 OCR 缓存…'}`;
      }
      let blocks = forceRefresh ? null : await globalThis.LuminaDocParser.loadCachedPdfOcrPage(currentDoc.id, pageNum);
      let pageSize = null;
      if (!blocks || blocks.length === 0) {
        if (scannedOcrInfoEl) {
          scannedOcrInfoEl.textContent = `正在识别第 ${pageNum} 页（${i + 1}/${uniquePages.length}）：本机渲染图像并调用视觉 AI OCR…`;
        }
        const rendered = await globalThis.LuminaDocParser.renderPdfPageToJpegBase64(currentDoc.sourceBuffer, pageNum, 1400);
        if (rendered.pageWidth && rendered.pageHeight) {
          pageSize = { width: rendered.pageWidth, height: rendered.pageHeight };
        }
        const res = await sendRuntimeMessage({
          type: 'LUMINA_OCR_PDF_PAGE',
          payload: {
            pageNumber: pageNum,
            imageData: rendered.imageBase64,
            mimeType: rendered.mimeType,
            langHint: settings.sourceLang && settings.sourceLang !== 'auto' ? settings.sourceLang : ''
          }
        });
        if (!res?.ok || !res.data) {
          throw new Error(res?.error || `第 ${pageNum} 页 OCR 识别失败`);
        }
        blocks = Array.isArray(res.data.blocks) ? res.data.blocks : [];
        if (blocks.length > 0 && !privacyMode) {
          await globalThis.LuminaDocParser.saveCachedPdfOcrPage(currentDoc.id, pageNum, blocks);
        }
      }
      if (blocks.length > 0) {
        const merged = globalThis.LuminaDocParser.mergeOcrBlocksIntoDocument(currentDoc, pageNum, blocks, pageSize);
        if (Array.isArray(merged.removedSentenceIds) && merged.removedSentenceIds.length > 0) {
          for (const oldSid of merged.removedSentenceIds) {
            delete translations[oldSid];
            delete editedOriginals[oldSid];
          }
        }
        currentDoc = merged.updatedDoc;
        recognizedCount += 1;
        renderDocumentDeck();
        updateScannedOcrBar();
      }
    }
    if (recognizedCount > 0) {
      await activateDocumentTranslation(0, { preserveExisting: true });
      showBanner(`已完成 ${recognizedCount} 页 PDF 的视觉 AI 识别并自动开启双语对照。`);
    } else {
      showBanner('当前页未识别出有效文字内容，请确认页面清晰度后重试。');
    }
  } catch (err) {
    showBanner(err?.message || '视觉 AI OCR 识别失败，请先在设置页配置 Gemini（或支持视觉的自定义 OpenAI）密钥。');
  } finally {
    ocrRunning = false;
    updateScannedOcrBar();
    if (pdfViewCtrl.isOriginalModeActive()) {
      const btns = pdfOrigRightPane?.querySelectorAll('.pdf-head-action-btn') || [];
      for (const b of btns) b.disabled = false;
    }
  }
}

ocrAllScannedBtnEl?.addEventListener('click', () => {
  if (!currentDoc?.scannedPages?.length) return;
  void runOcrOnPages(currentDoc.scannedPages.slice(0, 12));
});

// ---------------------------------------------------------------------------
// Deck Event Delegation (Hover, Click, Selection -> Deep Explain)
// ---------------------------------------------------------------------------
deck.addEventListener('mouseover', (e) => {
  const span = e.target.closest?.('span.sent[data-sid]');
  if (span) setHoverSid(span.dataset.sid);
});
deck.addEventListener('mouseout', (e) => {
  if (!deck.contains(e.relatedTarget)) setHoverSid(null);
});
function handleParagraphAction(action, pid, btnEl) {
  const para = paragraphMap.get(pid);
  if (!para) return;
  const isSourceOnly = !pdfViewCtrl.isOriginalModeActive() && readerPrefs.layout === 'source-only';
  const trText = (para.sentences || [])
    .map((s) => translations[s.id] || '')
    .filter(Boolean)
    .join(' ')
    .trim();
  const srcText = (para.sentences || []).map((s) => s.text).join(' ').trim() || para.text || '';

  if (action === 'speak') {
    const useSource = isSourceOnly || !trText;
    const textToSpeak = useSource ? srcText : trText;
    if (!textToSpeak) return;
    const lang = useSource
      ? settings.sourceLang && settings.sourceLang !== 'auto'
        ? settings.sourceLang
        : currentDoc?.detectedLang || 'en-US'
      : settings.targetLang || 'zh-CN';
    void explainCtrl.speakText(textToSpeak, lang);
    return;
  }
  if (action === 'retranslate') {
    if (isSourceOnly) return;
    showBanner('');
    void translateParagraph(para, currentDocCacheKey, true);
    return;
  }
  if (action === 'edit') {
    if (isSourceOnly) return;
    const firstTranslated = (para.sentences || []).find((s) => Boolean(translations[s.id]));
    if (firstTranslated) {
      triggerInlineEditForSid(firstTranslated.id);
    } else {
      showBanner('该段尚未译出，正在立即优先翻译…');
      void translateParagraph(para, currentDocCacheKey, false);
    }
    return;
  }
  if (action === 'copy') {
    const toCopy = isSourceOnly ? srcText : trText || srcText;
    if (!toCopy) return;
    void navigator.clipboard?.writeText(toCopy).then(() => {
      if (btnEl) {
        btnEl.classList.add('is-done');
        setTimeout(() => btnEl.classList.remove('is-done'), 1400);
      }
    }).catch(() => {});
  }
}

deck.addEventListener('click', (e) => {
  const paraActBtn = e.target.closest?.('.para-act-btn[data-para-action]');
  if (paraActBtn) {
    e.stopPropagation();
    handleParagraphAction(paraActBtn.dataset.paraAction, paraActBtn.dataset.pid, paraActBtn);
    return;
  }
  const skel = e.target.closest?.('.sent-skeleton[data-prioritize-pid]');
  if (skel) {
    e.stopPropagation();
    const para = paragraphMap.get(skel.dataset.prioritizePid);
    if (para) void translateParagraph(para, currentDocCacheKey, false);
    return;
  }
  const editBtn = e.target.closest?.('.sent-edit-btn[data-edit-sid]');
  if (editBtn) {
    e.stopPropagation();
    const sid = editBtn.dataset.editSid;
    triggerInlineEditForSid(sid, editBtn.closest('span.sent[data-sid]'));
    return;
  }
  if (e.target.closest?.('.sent-inline-editor')) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  const span = e.target.closest?.('span.sent[data-sid]');
  if (!span) return;
  const sid = span.dataset.sid;
  const side = span.dataset.side;
  activeSids = [sid];
  spotlight = null;
  applyHighlightClasses();
  const opp = side === 'source' ? spanIndex.get(sid)?.target : spanIndex.get(sid)?.source;
  opp?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

deck.addEventListener('dblclick', (e) => {
  if (!readerPrefs.dblClickEdit) return;
  if (e.target.closest?.('.sent-inline-editor')) return;
  const span = e.target.closest?.('span.sent[data-side="target"][data-sid]');
  if (!span) return;
  e.preventDefault();
  window.getSelection()?.removeAllRanges?.();
  triggerInlineEditForSid(span.dataset.sid, span);
});

pdfOrigRightPane?.addEventListener('click', (e) => {
  const paraActBtn = e.target.closest?.('.para-act-btn[data-para-action]');
  if (paraActBtn) {
    e.stopPropagation();
    handleParagraphAction(paraActBtn.dataset.paraAction, paraActBtn.dataset.pid, paraActBtn);
    return;
  }
  const skel = e.target.closest?.('.sent-skeleton[data-prioritize-pid]');
  if (skel) {
    e.stopPropagation();
    const para = paragraphMap.get(skel.dataset.prioritizePid);
    if (para) void translateParagraph(para, currentDocCacheKey, false);
    return;
  }
  const editBtn = e.target.closest?.('.sent-edit-btn[data-edit-sid]');
  if (editBtn) {
    e.stopPropagation();
    triggerInlineEditForSid(editBtn.dataset.editSid, editBtn.closest('span.sent[data-sid]'));
    return;
  }
  if (e.target.closest?.('.sent-inline-editor')) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  const span = e.target.closest?.('span.sent[data-sid]');
  if (!span) return;
  activeSids = [span.dataset.sid];
  spotlight = null;
  applyHighlightClasses();
});

pdfOrigRightPane?.addEventListener('dblclick', (e) => {
  if (!readerPrefs.dblClickEdit) return;
  if (e.target.closest?.('.sent-inline-editor')) return;
  const span = e.target.closest?.('span.sent[data-side="target"][data-sid]');
  if (!span) return;
  e.preventDefault();
  window.getSelection()?.removeAllRanges?.();
  triggerInlineEditForSid(span.dataset.sid, span);
});

function handleReaderSelectionMouseUp(containerEl) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  const selectedText = sel.toString().trim();
  if (!selectedText || selectedText.length > 360) return;

  const range = sel.getRangeAt(0);
  const common = range.commonAncestorContainer;
  if (!containerEl || !containerEl.contains(common)) return;
  const commonEl = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
  if (commonEl?.closest?.('.sent-inline-editor')) return;

  const ids = [];
  let detectedSide = null;
  const directSpan = commonEl?.closest?.('span.sent[data-sid]');
  if (directSpan && containerEl.contains(directSpan)) {
    ids.push(directSpan.dataset.sid);
    detectedSide = directSpan.dataset.side;
  } else {
    const scopeRoot = commonEl?.closest?.('.para-row') || containerEl;
    const spans = scopeRoot.querySelectorAll('span.sent[data-sid]');
    for (const sp of spans) {
      if (range.intersectsNode(sp)) {
        const sid = sp.dataset.sid;
        const side = sp.dataset.side;
        if (sid && !ids.includes(sid)) {
          if (!detectedSide && side) detectedSide = side;
          if (!side || side === detectedSide) ids.push(sid);
        }
      }
    }
  }
  if (ids.length === 0 || !detectedSide) return;

  activeSids = ids;
  applyHighlightClasses();

  const primarySid = ids[0];
  const opp = detectedSide === 'source' ? spanIndex.get(primarySid)?.target : spanIndex.get(primarySid)?.source;
  opp?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  const rect = range.getBoundingClientRect();
  const srcSentence = sentenceMap.get(primarySid)?.text || '';
  const tgtSentence = translations[primarySid] || '';

  void explainCtrl.openPopover({
    selectedText,
    side: detectedSide,
    sentenceId: primarySid,
    sentenceText: detectedSide === 'target' ? tgtSentence : srcSentence,
    pairedSentenceText: detectedSide === 'target' ? srcSentence : tgtSentence,
    x: rect.left + rect.width / 2,
    y: rect.bottom
  });
}

deck.addEventListener('mouseup', () => handleReaderSelectionMouseUp(deck));
pdfOrigRightPane?.addEventListener('mouseup', () => handleReaderSelectionMouseUp(pdfOrigRightPane));

// TOC Drawer, Appearance Popover, More Menu, Zen Mode, Shortcuts & Toolbar Search Event Bindings
tocToggleBtn?.addEventListener('click', () => setTocOpen(!tocOpen));
tocCloseBtn?.addEventListener('click', () => setTocOpen(false));
tocBackdrop?.addEventListener('click', () => setTocOpen(false));
tocFilterInput?.addEventListener('input', () => {
  tocFilterQuery = tocFilterInput.value || '';
  renderTocDrawer();
});

function setAppearanceOpen(open) {
  if (!appearancePanel || !appearanceBtn) return;
  appearancePanel.classList.toggle('visible', open);
  appearanceBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function setMoreMenuOpen(open) {
  if (!moreMenuPanel || !moreMenuBtn) return;
  moreMenuPanel.classList.toggle('visible', open);
  moreMenuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function closeAllHeaderPopovers() {
  setAppearanceOpen(false);
  setMoreMenuOpen(false);
}

function setShortcutsOpen(open) {
  if (!shortcutsModalOverlay) return;
  shortcutsModalOverlay.classList.toggle('visible', open);
}

function setZenMode(nextZen) {
  zenMode = Boolean(nextZen);
  document.body.classList.toggle('is-zen', zenMode);
  closeAllHeaderPopovers();
}

appearanceBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  const next = !appearancePanel?.classList.contains('visible');
  closeAllHeaderPopovers();
  setAppearanceOpen(next);
});

moreMenuBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  const next = !moreMenuPanel?.classList.contains('visible');
  closeAllHeaderPopovers();
  setMoreMenuOpen(next);
});

moreMenuPanel?.addEventListener('click', (e) => {
  if (e.target.closest?.('.more-menu-item')) {
    setMoreMenuOpen(false);
  }
});

appearancePanel?.addEventListener('click', (e) => {
  e.stopPropagation();
  const btn = e.target.closest?.('button[data-aa-theme], button[data-aa-layout], button[data-aa-size], button[data-aa-line], button[data-aa-pdf-filter]');
  if (!btn) return;
  if (btn.dataset.aaTheme) {
    updateReaderPrefs({ theme: btn.dataset.aaTheme });
  } else if (btn.dataset.aaLayout) {
    const nextLayout = btn.dataset.aaLayout;
    const wasOrig = pdfViewCtrl.isOriginalModeActive();
    readerPrefs.layout = nextLayout;
    saveReaderPrefs();
    if (wasOrig) {
      pdfViewCtrl.setViewMode('bilingual');
      renderDocumentDeck();
    } else {
      applyReaderPrefs();
    }
  } else if (btn.dataset.aaSize) {
    updateReaderPrefs({ fontSize: btn.dataset.aaSize });
  } else if (btn.dataset.aaLine) {
    updateReaderPrefs({ lineHeight: btn.dataset.aaLine });
  } else if (btn.dataset.aaPdfFilter) {
    updateReaderPrefs({ pdfEyeFilter: btn.dataset.aaPdfFilter });
  }
});

aaSerifCheckbox?.addEventListener('change', () => {
  updateReaderPrefs({ serifSource: Boolean(aaSerifCheckbox.checked) });
});
aaDblEditCheckbox?.addEventListener('change', () => {
  updateReaderPrefs({ dblClickEdit: Boolean(aaDblEditCheckbox.checked) });
});

viewInterleavedBtn?.addEventListener('click', () => {
  if (!currentDoc) return;
  const wasOrig = pdfViewCtrl.isOriginalModeActive();
  readerPrefs.layout = 'interleaved';
  saveReaderPrefs();
  if (wasOrig) {
    pdfViewCtrl.setViewMode('bilingual');
    renderDocumentDeck();
  } else {
    applyReaderPrefs();
  }
});

pdfEyeFilterBtn?.addEventListener('click', () => {
  const order = ['none', 'warm', 'dark'];
  const idx = order.indexOf(readerPrefs.pdfEyeFilter);
  const next = order[(idx + 1) % order.length];
  updateReaderPrefs({ pdfEyeFilter: next });
});

zenModeBtn?.addEventListener('click', () => setZenMode(!zenMode));
zenExitBtn?.addEventListener('click', () => setZenMode(false));
zenTocBtn?.addEventListener('click', () => setTocOpen(!tocOpen));

shortcutsBtn?.addEventListener('click', () => setShortcutsOpen(true));
shortcutsCloseBtn?.addEventListener('click', () => setShortcutsOpen(false));
shortcutsModalOverlay?.addEventListener('click', (e) => {
  if (e.target === shortcutsModalOverlay) setShortcutsOpen(false);
});

document.addEventListener('click', (e) => {
  if (!e.target.closest?.('.pop-anchor')) {
    closeAllHeaderPopovers();
  }
});

let searchDebounceTimer = null;
readerSearchInput?.addEventListener('input', () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    applySearchQuery(readerSearchInput.value);
  }, 140);
});
readerSearchInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && pdfViewCtrl.isOriginalModeActive()) {
    e.preventDefault();
    pdfViewCtrl.jumpSearchMatch(e.shiftKey ? -1 : 1);
  }
});
readerSearchClearBtn?.addEventListener('click', () => {
  if (readerSearchInput) readerSearchInput.value = '';
  applySearchQuery('');
  readerSearchInput?.focus();
});

// ---------------------------------------------------------------------------
// Toolbar Controls, URL Import, Translate-All, Bookshelf & Layout Resizers
// ---------------------------------------------------------------------------
openFileBtn.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  if (f) void handleFileObject(f);
  e.target.value = '';
});

const sourceLangSelectEl = $('sourceLangSelect');
sourceLangSelectEl?.addEventListener('change', () => {
  const prevSource = settings.sourceLang || 'auto';
  const nextSource = sourceLangSelectEl.value || 'auto';
  const curTarget = settings.targetLang || 'zh-CN';
  settings.sourceLang = nextSource;
  if (nextSource !== 'auto' && nextSource === curTarget) {
    settings.targetLang = prevSource !== 'auto' ? prevSource : nextSource === 'zh-CN' ? 'en-US' : 'zh-CN';
  }
  updateToolbarState();
  void sendRuntimeMessage({ type: 'LUMINA_UPDATE_PREF', payload: { sourceLang: settings.sourceLang, targetLang: settings.targetLang } });
  if (currentDoc) void activateDocumentTranslation();
});

const targetLangSelectEl = $('targetLangSelect');
targetLangSelectEl?.addEventListener('change', () => {
  const prevTarget = settings.targetLang || 'zh-CN';
  const nextTarget = targetLangSelectEl.value || 'zh-CN';
  const curSource = settings.sourceLang || 'auto';
  settings.targetLang = nextTarget;
  if (curSource !== 'auto' && curSource === nextTarget) {
    settings.sourceLang = prevTarget;
  }
  updateToolbarState();
  void sendRuntimeMessage({ type: 'LUMINA_UPDATE_PREF', payload: { sourceLang: settings.sourceLang, targetLang: settings.targetLang } });
  if (currentDoc) void activateDocumentTranslation();
});

const readerSwapLangBtn = $('swapLangBtn') || swapDirBtn;
readerSwapLangBtn?.addEventListener('click', () => {
  const curSource = settings.sourceLang || 'auto';
  const curTarget = settings.targetLang || 'zh-CN';
  if (curSource !== 'auto') {
    settings.sourceLang = curTarget;
    settings.targetLang = curSource;
  } else if (currentDoc?.detectedLang && currentDoc.detectedLang !== curTarget) {
    settings.sourceLang = curTarget;
    settings.targetLang = currentDoc.detectedLang;
  } else {
    settings.targetLang = curTarget === 'zh-CN' ? 'en-US' : 'zh-CN';
  }
  updateToolbarState();
  void sendRuntimeMessage({ type: 'LUMINA_UPDATE_PREF', payload: { sourceLang: settings.sourceLang, targetLang: settings.targetLang } });
  if (currentDoc) void activateDocumentTranslation();
});

const urlImportWrapEl = $('urlImportWrap');
const urlImportInputEl = $('urlImportInput');
const urlImportBtnEl = $('urlImportBtn');
urlImportWrapEl?.addEventListener('click', (e) => e.stopPropagation());

async function handleUrlArticleImport() {
  const rawUrl = urlImportInputEl?.value?.trim() || '';
  if (!rawUrl) {
    showBanner('请先粘贴以 http:// 或 https:// 开头的网页链接');
    return;
  }
  showBanner('');
  if (urlImportBtnEl) {
    urlImportBtnEl.disabled = true;
    urlImportBtnEl.textContent = '抓取中…';
  }
  if (crystalPanel) crystalPanel.classList.add('is-parsing');
  try {
    const res = await sendRuntimeMessage({ type: 'LUMINA_FETCH_WEB_ARTICLE', payload: { url: rawUrl } });
    if (!res?.ok || !res.data) {
      throw new Error(res?.error || '抓取网页正文失败');
    }
    await loadArticleIntoReader(res.data);
  } catch (err) {
    showBanner(err?.message || '网页正文抓取失败');
  } finally {
    if (urlImportBtnEl) {
      urlImportBtnEl.disabled = false;
      urlImportBtnEl.textContent = '抓取网页';
    }
    if (crystalPanel) crystalPanel.classList.remove('is-parsing');
  }
}
urlImportBtnEl?.addEventListener('click', () => void handleUrlArticleImport());
urlImportInputEl?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void handleUrlArticleImport();
  }
});

providerSelect.addEventListener('change', () => {
  settings.provider = providerSelect.value;
  void sendRuntimeMessage({ type: 'LUMINA_UPDATE_PREF', payload: { provider: settings.provider } });
  if (currentDoc) void activateDocumentTranslation();
});

translateAllBtn.addEventListener('click', async () => {
  if (!currentDoc) return;
  if (translateAllRunning) {
    translateAllRunning = false;
    updateProgressUI();
    return;
  }
  translateAllRunning = true;
  updateProgressUI();
  const runKey = currentDocCacheKey;
  const isFree = settings.provider === 'bing' || settings.provider === 'google';
  const concurrency = isFree ? 4 : 3;

  const pickNextParagraph = () => {
    if (!currentDoc || runKey !== currentDocCacheKey) return null;
    for (const p of currentDoc.paragraphs) {
      if (visiblePids.has(p.id) && !inFlightPids.has(p.id) && p.sentences.some((s) => !translations[s.id])) return p;
    }
    for (const p of currentDoc.paragraphs) {
      if (!inFlightPids.has(p.id) && p.sentences.some((s) => !translations[s.id])) return p;
    }
    return null;
  };

  const workers = Array.from({ length: concurrency }, async () => {
    while (translateAllRunning && runKey === currentDocCacheKey) {
      const nextPara = pickNextParagraph();
      if (!nextPara) break;
      await translateParagraph(nextPara, runKey);
    }
  });
  await Promise.all(workers);
  translateAllRunning = false;
  updateProgressUI();
});

function togglePrivacyMode() {
  privacyMode = !privacyMode;
  updatePrivacyModeUI();
  showBanner(
    privacyMode
      ? '已开启隐私不落盘模式：当前文档与译文仅保存在内存中，关闭页面即销毁。'
      : '已关闭隐私不落盘模式，恢复本地书架自动缓存。'
  );
}
privacyModeBtn?.addEventListener('click', togglePrivacyMode);
exportPrivacyToggle?.addEventListener('click', togglePrivacyMode);

async function renderBookshelfDrawer() {
  if (!bookshelfList || !globalThis.LuminaCore?.db?.listReaderDocuments) return;
  bookshelfList.textContent = '';
  const docs = await globalThis.LuminaCore.db.listReaderDocuments(20).catch(() => []);
  if (!docs.length) {
    const empty = document.createElement('span');
    empty.className = 'bookshelf-item-meta';
    empty.textContent = '暂无历史阅读文档，导入 PDF / Word / TXT 后将自动保存在本地书架。';
    bookshelfList.appendChild(empty);
    return;
  }
  for (const doc of docs) {
    const recId = doc.docId || doc.id;
    const chip = document.createElement('div');
    chip.className = 'bookshelf-item';
    const title = document.createElement('span');
    title.textContent = doc.fileName || '未命名文档';
    const pct = Math.round(Number(doc.scrollPosition ?? doc.scrollProgress ?? 0) * 100);
    const meta = document.createElement('span');
    meta.className = 'bookshelf-item-meta';
    meta.textContent = `${doc.sentenceCount || 0} 句 · 读至 ${pct}%`;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'bookshelf-del';
    del.title = '从书架删除';
    del.textContent = '×';
    del.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      await globalThis.LuminaCore.db.deleteReaderDocument(recId).catch(() => {});
      void renderBookshelfDrawer();
    });
    chip.addEventListener('click', async () => {
      const full = await globalThis.LuminaCore.db.getReaderDocument(recId).catch(() => null);
      if (!full || !Array.isArray(full.paragraphs)) return;
      const loadedDoc = {
        id: full.docId || full.id,
        fileName: full.fileName,
        format: full.format,
        fileSize: full.fileSize || 0,
        pageCount: full.pageCount || 1,
        charCount: full.charCount || 0,
        sentenceCount: full.sentenceCount || 0,
        detectedLang: full.detectedLang || 'en-US',
        richMarkdown: Boolean(full.richMarkdown),
        sourceUrl: full.sourceUrl,
        sourceAssetKey: full.sourceAssetKey,
        scannedPages: full.scannedPages,
        ocrAppliedPages: full.ocrAppliedPages,
        paragraphs: full.paragraphs
      };
      if (typeof globalThis.LuminaDocParser.hydrateDocumentAssets === 'function') {
        await globalThis.LuminaDocParser.hydrateDocumentAssets(loadedDoc).catch(() => {});
      }
      currentDoc = loadedDoc;
      pdfViewCtrl.resetForNewDoc(currentDoc);
      translations = { ...(full.translations || {}) };
      editedOriginals = { ...(full.editedOriginals || {}) };
      pdfOutlineItems = [];
      activeTocId = null;
      tocFilterQuery = '';
      if (tocFilterInput) tocFilterInput.value = '';
      currentPdfPage = 1;
      searchQuery = '';
      if (readerSearchInput) readerSearchInput.value = '';
      if (readerSearchClearBtn) readerSearchClearBtn.classList.remove('visible');
      setTocOpen(false);
      bookshelfDrawer?.classList.remove('visible');
      await activateDocumentTranslation(Number(full.scrollPosition ?? full.scrollProgress ?? 0), { preserveExisting: true });
    });
    chip.append(title, meta, del);
    bookshelfList.appendChild(chip);
  }
}

bookshelfBtn?.addEventListener('click', () => {
  if (!bookshelfDrawer) return;
  const open = !bookshelfDrawer.classList.contains('visible');
  bookshelfDrawer.classList.toggle('visible', open);
  if (open) void renderBookshelfDrawer();
});
closeBookshelfBtn?.addEventListener('click', () => bookshelfDrawer?.classList.remove('visible'));

window.addEventListener(
  'scroll',
  () => {
    if (!currentDoc) return;
    updateReadingProgressUI();
    if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(() => persistCurrentDocToBookshelf(), 650);
  },
  { passive: true }
);

$('openVocabBtn')?.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'LUMINA_OPEN_VOCAB' }));
openOptionsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());

async function syncPopoutButtonState() {
  if (!popoutWinBtn || !chrome.windows?.getCurrent) return;
  try {
    const win = await chrome.windows.getCurrent();
    const isPopup = win?.type === 'popup';
    const labelSpan = popoutWinBtn.querySelector('span');
    if (labelSpan) {
      labelSpan.textContent = isPopup ? '还原标签页' : '独立浮窗';
    } else {
      popoutWinBtn.textContent = isPopup ? '还原标签页' : '独立浮窗';
    }
    popoutWinBtn.title = isPopup
      ? '将对照窗口还原到主浏览器标签栏'
      : '分离为可自由移动和调整大小的独立浮窗';
  } catch {
    // ignore
  }
}

popoutWinBtn?.addEventListener('click', async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const curWin = await chrome.windows.getCurrent();
    if (!tab?.id) return;
    if (curWin?.type === 'popup') {
      const normalWins = await chrome.windows.getAll({ windowTypes: ['normal'] });
      if (normalWins.length > 0 && normalWins[0].id != null) {
        await chrome.tabs.move(tab.id, { windowId: normalWins[0].id, index: -1 });
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(normalWins[0].id, { focused: true });
      } else {
        await chrome.windows.create({ tabId: tab.id, type: 'normal', focused: true });
      }
    } else {
      const w = Math.min(1160, Math.max(760, Math.round(window.screen.availWidth * 0.72)));
      const h = Math.min(820, Math.max(580, Math.round(window.screen.availHeight * 0.78)));
      await chrome.windows.create({ tabId: tab.id, type: 'popup', width: w, height: h, focused: true });
    }
    void syncPopoutButtonState();
  } catch {
    showBanner('切换独立窗口失败，请直接拖出标签页即可自由调整窗口位置与大小。');
  }
});

// Center split ratio & workspace width resizers
splitResizer?.addEventListener('dblclick', () => {
  readerView.style.setProperty('--split-left', '50%');
  try { localStorage.setItem(SPLIT_RATIO_KEY, '50'); } catch { /* ignore */ }
});
splitResizer?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  activePointerCleanup?.();
  const rect = readerView.getBoundingClientRect();
  let pct = 50;
  let rafId = null;
  splitResizer.classList.add('dragging');
  const flush = () => {
    rafId = null;
    readerView.style.setProperty('--split-left', `${pct.toFixed(2)}%`);
  };
  const onMove = (ev) => {
    pct = Math.max(25, Math.min(75, ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100));
    if (rafId === null) rafId = requestAnimationFrame(flush);
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('blur', onUp);
    splitResizer.classList.remove('dragging');
    if (rafId !== null) cancelAnimationFrame(rafId);
    activePointerCleanup = null;
    try { localStorage.setItem(SPLIT_RATIO_KEY, String(Math.round(pct * 10) / 10)); } catch { /* ignore */ }
  };
  activePointerCleanup = onUp;
  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerup', onUp, { passive: true });
  window.addEventListener('pointercancel', onUp, { passive: true });
  window.addEventListener('blur', onUp, { passive: true });
});

[wsResizeLeft, wsResizeRight].forEach((edge, idx) => {
  if (!edge) return;
  const isLeft = idx === 0;
  edge.addEventListener('dblclick', () => {
    workspace.style.setProperty('--workspace-max-w', '1360px');
    try { localStorage.removeItem(WS_WIDTH_KEY); } catch { /* ignore */ }
  });
  edge.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    activePointerCleanup?.();
    const startX = e.clientX;
    const startW = workspace.getBoundingClientRect().width;
    let nextW = Math.round(startW);
    let rafId = null;
    const flush = () => {
      rafId = null;
      workspace.style.setProperty('--workspace-max-w', `${nextW}px`);
    };
    const onMove = (ev) => {
      const dx = (ev.clientX - startX) * (isLeft ? -2 : 2);
      nextW = Math.max(680, Math.min(window.innerWidth - 16, Math.round(startW + dx)));
      if (rafId === null) rafId = requestAnimationFrame(flush);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
      if (rafId !== null) cancelAnimationFrame(rafId);
      activePointerCleanup = null;
      try { localStorage.setItem(WS_WIDTH_KEY, String(nextW)); } catch { /* ignore */ }
    };
    activePointerCleanup = onUp;
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    window.addEventListener('pointercancel', onUp, { passive: true });
    window.addEventListener('blur', onUp, { passive: true });
  });
});

function stepActiveSentence(delta) {
  if (!currentDoc) return;
  const allSids = [];
  for (const p of currentDoc.paragraphs || []) {
    for (const s of p.sentences || []) {
      allSids.push(s.id);
    }
  }
  if (allSids.length === 0) return;
  const curIdx = activeSids.length > 0 ? allSids.indexOf(activeSids[0]) : -1;
  const nextIdx = curIdx === -1 ? (delta > 0 ? 0 : allSids.length - 1) : Math.max(0, Math.min(allSids.length - 1, curIdx + delta));
  const nextSid = allSids[nextIdx];
  activeSids = [nextSid];
  spotlight = null;
  applyHighlightClasses();
  const pair = spanIndex.get(nextSid);
  const el = pair?.target || pair?.source;
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if ($('exportModalOverlay')?.classList.contains('visible')) {
      exportCtrl?.closeModal?.();
      return;
    }
    if (shortcutsModalOverlay?.classList.contains('visible')) {
      setShortcutsOpen(false);
      return;
    }
    if (bookshelfDrawer?.classList.contains('visible')) {
      bookshelfDrawer.classList.remove('visible');
      return;
    }
    if (appearancePanel?.classList.contains('visible') || moreMenuPanel?.classList.contains('visible')) {
      closeAllHeaderPopovers();
      return;
    }
    if (tocOpen) {
      setTocOpen(false);
      return;
    }
    if (lightbox.isOpen()) {
      lightbox.close();
      return;
    }
    const explainOpen = $('explainCard')?.classList.contains('visible');
    if (explainOpen) {
      explainCtrl.closePopover();
      return;
    }
    if (zenMode) {
      setZenMode(false);
      return;
    }
    return;
  }

  if (explainCtrl.canStepBack() && e.altKey && e.key === 'ArrowLeft') {
    e.preventDefault();
    explainCtrl.stepBackTrail();
    return;
  }

  const targetTag = (e.target?.tagName || '').toLowerCase();
  const isTyping =
    targetTag === 'input' ||
    targetTag === 'textarea' ||
    targetTag === 'select' ||
    Boolean(e.target?.isContentEditable);
  if (isTyping || e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.key === '?') {
    e.preventDefault();
    setShortcutsOpen(!shortcutsModalOverlay?.classList.contains('visible'));
    return;
  }

  if (!currentDoc) return;

  if (e.key === 'f' || e.key === 'F') {
    e.preventDefault();
    setZenMode(!zenMode);
    return;
  }

  if (e.key === '[') {
    e.preventDefault();
    setTocOpen(!tocOpen);
    return;
  }

  if (e.key === '/') {
    e.preventDefault();
    if (zenMode) setZenMode(false);
    readerSearchInput?.focus();
    readerSearchInput?.select();
    return;
  }

  if (shortcutsModalOverlay?.classList.contains('visible') || lightbox.isOpen()) return;

  if (e.key === 'j' || e.key === 'J' || e.key === 'ArrowDown') {
    if (e.key === 'ArrowDown' && activeSids.length === 0) return;
    e.preventDefault();
    stepActiveSentence(1);
    return;
  }

  if (e.key === 'k' || e.key === 'K' || e.key === 'ArrowUp') {
    if (e.key === 'ArrowUp' && activeSids.length === 0) return;
    e.preventDefault();
    stepActiveSentence(-1);
    return;
  }

  if (e.key === ' ' && activeSids.length > 0) {
    e.preventDefault();
    const sid = activeSids[0];
    const srcText = sentenceMap.get(sid)?.text || '';
    const tgtText = translations[sid] || '';
    const isSourceOnly = !pdfViewCtrl.isOriginalModeActive() && readerPrefs.layout === 'source-only';
    const useSource = isSourceOnly || !tgtText;
    const textToSpeak = useSource ? srcText : tgtText;
    if (textToSpeak) {
      const lang = useSource
        ? settings.sourceLang && settings.sourceLang !== 'auto'
          ? settings.sourceLang
          : currentDoc?.detectedLang || 'en-US'
        : settings.targetLang || 'zh-CN';
      void explainCtrl.speakText(textToSpeak, lang);
    }
    return;
  }

  if ((e.key === 'e' || e.key === 'E') && activeSids.length > 0) {
    if (!pdfViewCtrl.isOriginalModeActive() && readerPrefs.layout === 'source-only') return;
    e.preventDefault();
    triggerInlineEditForSid(activeSids[0]);
  }
});

// Dropzone localized spotlight + restrained tilt
if (dropzone) {
  let spotRaf = null;
  let pendingX = 0;
  let pendingY = 0;
  const prefersReduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  dropzone.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType === 'touch') return;
      pendingX = e.clientX;
      pendingY = e.clientY;
      if (spotRaf !== null) return;
      spotRaf = requestAnimationFrame(() => {
        spotRaf = null;
        const rect = dropzone.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = pendingX - rect.left;
        const y = pendingY - rect.top;
        dropzone.style.setProperty('--mx', `${x.toFixed(1)}px`);
        dropzone.style.setProperty('--my', `${y.toFixed(1)}px`);
        dropzone.style.setProperty('--spot-opacity', '1');
        if (!prefersReduced()) {
          const nx = (x / rect.width - 0.5) * 2;
          const ny = (y / rect.height - 0.5) * 2;
          dropzone.style.transform = `perspective(960px) rotateX(${(-ny * 1.8).toFixed(2)}deg) rotateY(${(nx * 1.8).toFixed(2)}deg)`;
        }
      });
    },
    { passive: true }
  );
  dropzone.addEventListener(
    'pointerleave',
    () => {
      if (spotRaf !== null) {
        cancelAnimationFrame(spotRaf);
        spotRaf = null;
      }
      dropzone.style.setProperty('--spot-opacity', '0');
      dropzone.style.transform = '';
    },
    { passive: true }
  );
}

// Full-window drag & drop
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dragOverlay.classList.add('visible');
  crystalPanel?.classList.add('is-drag');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dragOverlay.classList.remove('visible');
    crystalPanel?.classList.remove('is-drag');
  }
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dragOverlay.classList.remove('visible');
  crystalPanel?.classList.remove('is-drag');
  const file = e.dataTransfer?.files?.[0];
  if (file) void handleFileObject(file);
});

// Boot: load user settings & check for ?pending=1, ?pendingCapture=1, or ?sourceUrl=
async function boot() {
  const stored = await chrome.storage.local.get([
    'luminaSettings',
    'luminaEtymologyExpanded',
    'luminaVocab',
    'luminaExtVocabPrefs',
    'luminaExtCustomBooks',
    'luminaExtPresetBookOverrides'
  ]);
  if (stored?.luminaSettings) {
    settings = {
      ...settings,
      ...stored.luminaSettings,
      models: { ...settings.models, ...(stored.luminaSettings.models || {}) },
      tts: { ...settings.tts, ...(stored.luminaSettings.tts || {}) }
    };
  }
  applyReaderPrefs();
  explainCtrl.syncInitialStorage(stored);

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.luminaSettings?.newValue) {
        settings = {
          ...settings,
          ...changes.luminaSettings.newValue,
          models: { ...settings.models, ...(changes.luminaSettings.newValue.models || {}) },
          tts: { ...settings.tts, ...(changes.luminaSettings.newValue.tts || {}) }
        };
        applyReaderPrefs();
        updateToolbarState();
      }
      explainCtrl.handleStorageChanges(changes);
    });
  } catch {
    // ignore
  }
  updateToolbarState();
  void syncPopoutButtonState();

  const params = new URLSearchParams(window.location.search);
  if (params.get('pendingCapture') === '1') {
    await loadPendingWebCapture();
    return;
  }

  if (params.get('pending') === '1') {
    const pending = await globalThis.LuminaDocParser.takePendingFile();
    if (pending?.buffer) {
      await loadDocumentFromBuffer(pending.buffer, pending.name || 'document.txt', pending.type || '');
      return;
    }
  }

  const sourceUrl = params.get('sourceUrl');
  if (sourceUrl) {
    try {
      const parsedSourceUrl = new URL(sourceUrl);
      if (!['http:', 'https:', 'file:'].includes(parsedSourceUrl.protocol)) {
        throw new Error('仅支持读取 http / https / file 协议文档');
      }
      dropTitle.textContent = '正在读取页面文档…';
      const resp = await fetch(parsedSourceUrl.href);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const ct = resp.headers.get('content-type') || '';
      const urlName = decodeURIComponent(parsedSourceUrl.pathname.split('/').pop() || 'document.pdf');
      await loadDocumentFromBuffer(buf, urlName, ct);
    } catch (err) {
      dropTitle.textContent = '无法自动读取该本地文件，请直接把文件拖到本页面即可打开';
      dropSubtitle.textContent = '如需一键读取 Chrome 打开的本地 file:// 文件，可在 chrome://extensions 中为 Lumina 开启「允许访问文件网址」。';
      showBanner(`读取源文档失败：${err?.message || '权限不足'}`);
    }
  }
}

void boot();
