import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Columns2,
  Download,
  ExternalLink,
  FileText,
  FileUp,
  Globe,
  Keyboard,
  LayoutPanelLeft,
  ListTree,
  Loader2,
  Maximize,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  Rows3,
  Search,
  ShieldCheck,
  Type,
  X,
} from 'lucide-react';
import {
  buildHeadingTocItems,
  buildParsedDocumentFromArticle,
  hydrateDocumentAssets,
  loadCachedDocTranslations,
  loadCachedPdfOcrPage,
  mergeOcrBlocksIntoDocument,
  parsePlainText,
  parseUploadedFile,
  persistDocumentAssets,
  renderPdfPageToJpegBase64,
  saveCachedDocTranslations,
  saveCachedPdfOcrPage,
  type DocParagraph,
  type DocTocItem,
  type ExtractedWebArticle,
  type ParsedDocument,
} from '../lib/docParser';
import {
  applyManualTranslationEdit,
  restoreOriginalTranslation,
} from '../shared/doc/readerEnhancements';
import {
  extractLookupEnglishWord,
  isWordEtymologyEligible,
  loadEtymologyExpandedPref,
  saveEtymologyExpandedPref,
  subscribeEtymologyExpandedPref,
} from '../lib/wordLookup';
import { BorderBeamOverlay, SpotlightOverlay, useSpotlightPointer } from './GlassMotionPrimitives';
import { formatEtymologyForVocab, hasCjk, isEnglishVocabTerm, normalizeVocabKey } from '../lib/vocab';
import type { WordbookSummary } from '../lib/vocabPrefs';
import {
  TARGET_LANGUAGES,
  type ExtensionConfig,
  type ProviderId,
  type WordEtymology,
} from '../types';
import { getLanguageSpec } from '../shared/languages/index';
import {
  deleteReaderDocument,
  getReaderDocument,
  listReaderDocuments,
  saveReaderDocument,
  type SavedDocumentRecord,
} from '../shared/db/luminaDb';
import {
  protectInlineMarkdown,
  restoreInlineMarkdown,
} from '../shared/markdown/index';
import {
  SentenceTranslationMemory,
  computeLookAheadParagraphs,
  createPriorityTranslationQueue,
  deduplicateBatchItems,
  expandDeduplicatedResults,
  type PriorityTranslationQueue,
} from '../shared/doc/translationAcceleration';
import { OfflineExportModal } from './OfflineExportModal';
import { DocumentUrlImportBar } from './reader/DocumentUrlImportBar';
import { DocumentAssistBars } from './reader/DocumentAssistBars';
import {
  ParagraphRow,
  PROVIDER_LABELS,
  SAMPLE_DOC_TEXT,
  getSelectedSentenceIds,
  type ImageLightboxPayload,
} from './reader/ReaderParagraphRow';
import {
  PdfOriginalSplitView,
  type PdfExternalJumpTarget,
} from './reader/PdfOriginalSplitView';
import { ReaderTocDrawer } from './reader/ReaderTocDrawer';
import { ReaderAppearancePopover } from './reader/ReaderAppearancePopover';
import { ReaderShortcutsModal } from './reader/ReaderShortcutsModal';
import {
  getReaderFontSizePx,
  getReaderLineHeightVal,
  loadReaderPrefs,
  saveReaderPrefs,
  type PdfEyeFilter,
  type ReaderAppearancePrefs,
} from '../lib/readerPrefs';
import {
  ReaderExplainCard,
  type DeepExplainResult,
  type ExplainCardState,
  type ExplainTrailItem,
  type ReaderVocabSavePayload,
} from './reader/ReaderExplainCard';
import { useReaderWindowGeometry } from '../hooks/useReaderWindowGeometry';

export type { ReaderVocabSavePayload };

interface DocumentReaderProps {
  config: ExtensionConfig;
  onConfigChange: (patch: Partial<ExtensionConfig>) => void;
  onSpeakText: (text: string, lang: string, key?: string) => void;
  speakingKey: string | null;
  vocabSavedIds?: Set<string>;
  wordbooks?: WordbookSummary[];
  defaultTargetBookId?: string;
  onToggleVocabEntry?: (
    payload: ReaderVocabSavePayload,
    targetBookId?: string,
    isCurrentlyInBook?: boolean,
  ) => void;
  onSetDefaultFavoriteBook?: (bookId: string) => void;
  onRecordReaderLookup?: (word: string) => void;
  onInspectInDict?: (word: string) => void;
}



const docSentenceMemory = new SentenceTranslationMemory(8000);
const INITIAL_RENDER_WINDOW = 80;
const RENDER_WINDOW_STEP = 80;

export const DocumentReader = React.memo(function DocumentReader({
  config,
  onSpeakText,
  speakingKey,
  vocabSavedIds,
  wordbooks = [],
  defaultTargetBookId = 'my-favorites',
  onToggleVocabEntry,
  onSetDefaultFavoriteBook,
  onRecordReaderLookup,
  onInspectInDict,
}: DocumentReaderProps) {
  const [readerBookMenuOpen, setReaderBookMenuOpen] = useState(false);
  const readerBookMenuRef = useRef<HTMLDivElement | null>(null);
  const lastRecordedLookupRef = useRef<string>('');
  const [doc, setDoc] = useState<ParsedDocument | null>(null);
  // Document-scoped language & provider state (decoupled from SelectionStage / CrystalPopover)
  const [docSourceLang, setDocSourceLang] = useState<ExtensionConfig['sourceLang']>(() => config.sourceLang || 'auto');
  const [docTargetLang, setDocTargetLang] = useState<string>(() => config.targetLang || 'zh-CN');
  const [docProvider, setDocProvider] = useState<ProviderId>(() => config.provider);
  const docCreatedAtRef = useRef<number>(Date.now());
  const [parsing, setParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [pdfViewMode, setPdfViewMode] = useState<'original' | 'bilingual'>('original');
  const [lightboxImage, setLightboxImage] = useState<ImageLightboxPayload | null>(null);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrRunningPage, setOcrRunningPage] = useState<number | null>(null);
  const [ocrProgressText, setOcrProgressText] = useState('');
  const [ocrError, setOcrError] = useState<string | null>(null);
  const ocrAbortRef = useRef<AbortController | null>(null);

  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [editedOriginals, setEditedOriginals] = useState<Record<string, string>>({});
  const editedOriginalsRef = useRef<Record<string, string>>({});
  const [translatingPids, setTranslatingPids] = useState<Set<string>>(() => new Set());
  const [translateAllActive, setTranslateAllActive] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [autoFallbackNote, setAutoFallbackNote] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [bookshelfOpen, setBookshelfOpen] = useState(false);
  const [savedDocs, setSavedDocs] = useState<SavedDocumentRecord[]>([]);
  const [tocOpen, setTocOpen] = useState(false);
  const [pdfOutlineItems, setPdfOutlineItems] = useState<DocTocItem[]>([]);
  const [activeTocId, setActiveTocId] = useState<string | null>(null);
  const [pdfJumpTarget, setPdfJumpTarget] = useState<PdfExternalJumpTarget | null>(null);
  const [editVersion, setEditVersion] = useState(0);

  // Reader appearance, typography, layout & Zen focus preferences
  const [prefs, setPrefs] = useState<ReaderAppearancePrefs>(() => loadReaderPrefs());
  const updatePrefs = useCallback((patch: Partial<ReaderAppearancePrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveReaderPrefs(next);
      return next;
    });
  }, []);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [urlImportOpen, setUrlImportOpen] = useState(false);
  const [zenMode, setZenMode] = useState(false);
  const [scrollProgressPct, setScrollProgressPct] = useState(0);
  const [editingRequest, setEditingRequest] = useState<{ sid: string; token: number } | null>(null);
  const [visibleParaLimit, setVisibleParaLimit] = useState(INITIAL_RENDER_WINDOW);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const viewportQueueRef = useRef<
    PriorityTranslationQueue<{ id: string; para: DocParagraph; cacheKey: string; runSeq: number }> | null
  >(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const bookshelfWrapRef = useRef<HTMLDivElement | null>(null);

  // Bidirectional highlight state (hover handled via zero-re-render O(1) row-scoped DOM classList delegation)
  const [activeSids, setActiveSids] = useState<string[]>([]);
  const activeSidSet = useMemo(() => new Set(activeSids), [activeSids]);
  const [spotlightMap, setSpotlightMap] = useState<{
    targetSide: 'source' | 'target';
    sid: string;
    phrase: string;
  } | null>(null);

  // Deep explain floating popover state
  const [explainCard, setExplainCard] = useState<ExplainCardState>({
    open: false,
    x: 0,
    y: 0,
    selectedText: '',
    side: 'target',
    sentenceId: '',
    sentenceText: '',
    pairedSentenceText: '',
    loading: false,
    error: null,
    data: null,
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const readerPanelRef = useRef<HTMLDivElement | null>(null);
  const readerBodyWrapRef = useRef<HTMLDivElement | null>(null);
  const readerHudRef = useRef<HTMLDivElement | null>(null);
  const deckRef = useRef<HTMLDivElement | null>(null);
  const explainCardRef = useRef<HTMLDivElement | null>(null);

  const {
    floatingMode,
    setFloatingMode,
    floatRect,
    setFloatRect,
    embedHeight,
    setEmbedHeight,
    splitPct,
    setSplitPct,
    explainSize,
    resetExplainSize,
    handleExplainHeaderPointerDown,
    handleExplainResizeStart,
    handleSplitPointerDown,
    handleEmbedHeightResize,
    handleFloatDragStart,
    handleFloatResizeStart,
  } = useReaderWindowGeometry({
    readerPanelRef,
    readerBodyWrapRef,
    readerHudRef,
    deckRef,
    explainCardRef,
    explainCardX: explainCard.x,
    setExplainCard,
  });

  const [etymologyExpanded, setEtymologyExpanded] = useState<boolean>(() => loadEtymologyExpandedPref());
  const etymologyExpandedRef = useRef<boolean>(etymologyExpanded);
  const [etymologyLoading, setEtymologyLoading] = useState(false);
  const [explainTrail, setExplainTrail] = useState<ExplainTrailItem[]>([]);
  const explainTrailRef = useRef<ExplainTrailItem[]>(explainTrail);
  const etymAbortRef = useRef<AbortController | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [privacyMode, setPrivacyMode] = useState(false);
  const privacyModeRef = useRef(false);

  useEffect(() => {
    privacyModeRef.current = privacyMode;
  }, [privacyMode]);

  useEffect(() => {
    explainTrailRef.current = explainTrail;
  }, [explainTrail]);

  useEffect(() => {
    etymologyExpandedRef.current = etymologyExpanded;
  }, [etymologyExpanded]);

  useEffect(() => {
    return subscribeEtymologyExpandedPref((next) => {
      etymologyExpandedRef.current = next;
      setEtymologyExpanded(next);
    });
  }, []);

  const readerExplainVocabCandidate = useMemo<ReaderVocabSavePayload | null>(() => {
    if (!explainCard.open || !explainCard.data) return null;
    const d = explainCard.data;
    const candidates = [d.lookupWord, d.word, d.alignedSpan, explainCard.selectedText]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    const englishWord = candidates.find((c) => isEnglishVocabTerm(c)) || '';
    if (!englishWord) return null;

    let translation = (d.contextualMeaning || '').trim();
    if (!translation || normalizeVocabKey(translation) === normalizeVocabKey(englishWord)) {
      const zhFallback = [explainCard.selectedText, d.alignedSpan, d.word]
        .map((v) => String(v || '').trim())
        .find((v) => v && hasCjk(v));
      translation = zhFallback || '';
    }

    const formattedEtym = formatEtymologyForVocab(d.etymology);
    const sentenceA = (explainCard.sentenceText || '').trim();
    const sentenceB = (explainCard.pairedSentenceText || '').trim();
    let contextSentence = '';
    let contextSentenceZh = '';
    if (sentenceA && !hasCjk(sentenceA) && /[A-Za-z]/.test(sentenceA)) {
      contextSentence = sentenceA;
      if (sentenceB && hasCjk(sentenceB)) contextSentenceZh = sentenceB;
    } else if (sentenceB && !hasCjk(sentenceB) && /[A-Za-z]/.test(sentenceB)) {
      contextSentence = sentenceB;
      if (sentenceA && hasCjk(sentenceA)) contextSentenceZh = sentenceA;
    }
    if (!contextSentence && d.examples?.[0]?.en) {
      contextSentence = d.examples[0].en.trim();
      if (d.examples[0].zh) contextSentenceZh = d.examples[0].zh.trim();
    }

    const canonicalWord = d.dictInfo?.canonicalWord || englishWord;

    return {
      word: canonicalWord,
      translation,
      phoneticUs: d.phoneticUs || undefined,
      phoneticUk: d.phoneticUk || undefined,
      etymologySummary: formattedEtym.summary,
      etymologyMnemonic: formattedEtym.mnemonic,
      contextSentence: contextSentence.slice(0, 260) || undefined,
      contextSentenceZh: contextSentenceZh.slice(0, 260) || undefined,
      sourceTitle: doc?.fileName || '双语文档阅读器',
      tags: ['文档精读'],
    };
  }, [doc?.fileName, explainCard.data, explainCard.open, explainCard.pairedSentenceText, explainCard.selectedText, explainCard.sentenceText]);

  const defaultTargetBookName = useMemo(
    () => wordbooks.find((b) => b.id === defaultTargetBookId)?.name || '我的生词本',
    [defaultTargetBookId, wordbooks],
  );

  const sortedReaderWordbooks = useMemo(() => {
    const score = (b: WordbookSummary) => {
      if (b.id === defaultTargetBookId) return 0;
      if (b.id === 'my-favorites') return 1;
      if (!b.isPreset) return 2;
      return 3;
    };
    return [...wordbooks].sort((a, b) => score(a) - score(b));
  }, [defaultTargetBookId, wordbooks]);

  const isExplainWordSaved = useMemo(() => {
    if (!readerExplainVocabCandidate) return false;
    const key = normalizeVocabKey(readerExplainVocabCandidate.word);
    return (
      Boolean(vocabSavedIds?.has(key)) ||
      Boolean(explainCard.data?.dictInfo?.inBooks?.some((b) => b.id === defaultTargetBookId))
    );
  }, [defaultTargetBookId, explainCard.data?.dictInfo?.inBooks, readerExplainVocabCandidate, vocabSavedIds]);

  const handleReaderBookToggle = useCallback(
    (targetBookId = defaultTargetBookId) => {
      if (!readerExplainVocabCandidate || !onToggleVocabEntry) return;
      const key = normalizeVocabKey(readerExplainVocabCandidate.word);
      const memberIds = explainCard.data?.dictInfo?.inBooks?.map((b) => b.id) || [];
      const isCurrentlyInTarget =
        memberIds.includes(targetBookId) ||
        (targetBookId === defaultTargetBookId && Boolean(vocabSavedIds?.has(key)));
      const bookMeta = wordbooks.find((b) => b.id === targetBookId);

      // Optimistically keep explainCard.data.dictInfo.inBooks synchronized
      setExplainCard((prev) => {
        if (!prev.data?.dictInfo) return prev;
        const nextBooks = isCurrentlyInTarget
          ? prev.data.dictInfo.inBooks.filter((b) => b.id !== targetBookId)
          : prev.data.dictInfo.inBooks.some((b) => b.id === targetBookId)
            ? prev.data.dictInfo.inBooks
            : [
                ...prev.data.dictInfo.inBooks,
                {
                  id: targetBookId,
                  name: bookMeta?.name || defaultTargetBookName,
                  status: 'new' as const,
                  lookupCount: 1,
                },
              ];
        return {
          ...prev,
          data: {
            ...prev.data,
            dictInfo: {
              ...prev.data.dictInfo,
              inBooks: nextBooks,
            },
          },
        };
      });

      onToggleVocabEntry(readerExplainVocabCandidate, targetBookId, isCurrentlyInTarget);
    },
    [
      defaultTargetBookId,
      defaultTargetBookName,
      explainCard.data?.dictInfo,
      onToggleVocabEntry,
      readerExplainVocabCandidate,
      vocabSavedIds,
      wordbooks,
    ],
  );

  // Trigger reading-lookup SRS feedback when reader explains an English word
  useEffect(() => {
    if (!explainCard.open || !readerExplainVocabCandidate?.word || !onRecordReaderLookup) return;
    const key = `${explainCard.sentenceId}:${readerExplainVocabCandidate.word.toLowerCase()}`;
    if (lastRecordedLookupRef.current === key) return;
    lastRecordedLookupRef.current = key;
    onRecordReaderLookup(readerExplainVocabCandidate.word);
  }, [explainCard.open, explainCard.sentenceId, onRecordReaderLookup, readerExplainVocabCandidate?.word]);

  useEffect(() => {
    if (!explainCard.open) {
      setReaderBookMenuOpen(false);
      lastRecordedLookupRef.current = '';
    }
  }, [explainCard.open]);

  useEffect(() => {
    if (!readerBookMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (readerBookMenuRef.current && !readerBookMenuRef.current.contains(e.target as Node)) {
        setReaderBookMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [readerBookMenuOpen]);

  // Dismiss Deep Explain floating card when clicking outside it
  useEffect(() => {
    if (!explainCard.open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (explainCardRef.current && target && !explainCardRef.current.contains(target)) {
        setExplainCard((prev) => ({ ...prev, open: false }));
        setReaderBookMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [explainCard.open]);

  // Sync reader defaults from global config ONLY when no document is currently open
  useEffect(() => {
    if (!doc) {
      setDocSourceLang(config.sourceLang || 'auto');
      setDocTargetLang(config.targetLang || 'zh-CN');
      setDocProvider(config.provider);
    }
  }, [config.provider, config.sourceLang, config.targetLang, doc]);

  useEffect(() => {
    if (!explainCard.open || !readerExplainVocabCandidate || !onToggleVocabEntry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        handleReaderBookToggle(defaultTargetBookId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [defaultTargetBookId, explainCard.open, handleReaderBookToggle, onToggleVocabEntry, readerExplainVocabCandidate]);

  const hoveredSidRef = useRef<string | null>(null);
  const hoveredRowRef = useRef<HTMLElement | null>(null);
  const translationsRef = useRef<Record<string, string>>({});
  const inFlightPidsRef = useRef<Set<string>>(new Set());
  const batchAbortControllersRef = useRef<Set<AbortController>>(new Set());
  const docRunSeqRef = useRef(0);
  const translateAllRef = useRef(false);
  const explainAbortRef = useRef<AbortController | null>(null);
  const cacheSaveTimerRef = useRef<number | null>(null);
  const rowRefsMap = useRef<Map<string, HTMLDivElement>>(new Map());
  const visiblePidsRef = useRef<Set<string>>(new Set());

  const refreshSavedDocs = useCallback(async () => {
    try {
      const list = await listReaderDocuments(20);
      setSavedDocs(list);
    } catch {
      // ignore IndexedDB unavailable
    }
  }, []);

  useEffect(() => {
    void refreshSavedDocs();
  }, [refreshSavedDocs]);

  const registerRow = useCallback((pid: string, el: HTMLDivElement | null) => {
    if (el) rowRefsMap.current.set(pid, el);
    else rowRefsMap.current.delete(pid);
  }, []);

  // Clean up all timers and in-flight requests on unmount
  useEffect(() => {
    return () => {
      if (cacheSaveTimerRef.current !== null) window.clearTimeout(cacheSaveTimerRef.current);
      explainAbortRef.current?.abort();
      etymAbortRef.current?.abort();
      ocrAbortRef.current?.abort();
      batchAbortControllersRef.current.forEach((c) => c.abort());
      batchAbortControllersRef.current.clear();
    };
  }, []);

  // Close overflow menus when clicking outside
  useEffect(() => {
    if (!moreMenuOpen && !bookshelfOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
      if (bookshelfOpen && bookshelfWrapRef.current && !bookshelfWrapRef.current.contains(target)) {
        setBookshelfOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [bookshelfOpen, moreMenuOpen]);

  // Zero-re-render O(1) row-scoped bidirectional hover highlight across both columns
  const clearHoverHighlight = useCallback(() => {
    const prevSid = hoveredSidRef.current;
    const prevRow = hoveredRowRef.current;
    if (!prevSid) return;
    hoveredSidRef.current = null;
    hoveredRowRef.current = null;
    (prevRow || deckRef.current)
      ?.querySelectorAll<HTMLElement>(`span[data-sid="${prevSid}"]`)
      .forEach((el) => el.classList.remove('doc-sent-hover'));
  }, []);

  const handleDeckMouseOver = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('span[data-sid]');
    const sid = target?.dataset.sid || null;
    if (sid === hoveredSidRef.current) return;
    if (hoveredSidRef.current) {
      (hoveredRowRef.current || deckRef.current)
        ?.querySelectorAll<HTMLElement>(`span[data-sid="${hoveredSidRef.current}"]`)
        .forEach((el) => el.classList.remove('doc-sent-hover'));
    }
    hoveredSidRef.current = sid;
    const row = target?.closest<HTMLElement>('.doc-para-row') || null;
    hoveredRowRef.current = row;
    if (sid && (row || deckRef.current)) {
      (row || deckRef.current)!
        .querySelectorAll<HTMLElement>(`span[data-sid="${sid}"]`)
        .forEach((el) => el.classList.add('doc-sent-hover'));
    }
  }, []);



  useEffect(() => {
    translationsRef.current = translations;
  }, [translations]);

  const activeModel = useMemo(() => {
    if (docProvider === 'gemini') return config.geminiModel;
    if (docProvider === 'deepseek') return config.deepseekModel;
    if (docProvider === 'qwen') return config.qwenModel;
    if (docProvider === 'custom-openai') return config.customOpenAiModel;
    if (docProvider === 'bing') return 'bing-web-free';
    if (docProvider === 'google') return 'google-gtx-free';
    return config.youdaoDomain;
  }, [config.customOpenAiModel, config.deepseekModel, config.geminiModel, config.qwenModel, config.youdaoDomain, docProvider]);

  const activeEndpoint = useMemo(() => {
    if (docProvider === 'gemini') return config.geminiEndpoint;
    if (docProvider === 'deepseek') return config.deepseekEndpoint;
    if (docProvider === 'qwen') return config.qwenEndpoint;
    if (docProvider === 'custom-openai') return config.customOpenAiEndpoint;
    if (docProvider === 'bing') return 'https://www.bing.com/translator';
    if (docProvider === 'google') return 'https://translate.googleapis.com';
    return config.youdaoEndpoint;
  }, [config.customOpenAiEndpoint, config.deepseekEndpoint, config.geminiEndpoint, config.qwenEndpoint, config.youdaoEndpoint, docProvider]);

  const docCacheKey = useMemo(() => {
    if (!doc) return '';
    return `${doc.id}|${docProvider}|${activeModel}|${docSourceLang || 'auto'}|${docTargetLang}|${config.style}`;
  }, [activeModel, config.style, doc, docProvider, docSourceLang, docTargetLang]);

  // O(1) paragraph & sentence lookup indexes for large documents
  const paragraphById = useMemo(() => {
    const map = new Map<string, DocParagraph>();
    if (!doc) return map;
    for (const p of doc.paragraphs) map.set(p.id, p);
    return map;
  }, [doc]);

  const sentenceIndex = useMemo(() => {
    const map = new Map<string, { text: string; paragraphId: string }>();
    if (!doc) return map;
    for (const p of doc.paragraphs) {
      for (const s of p.sentences) {
        map.set(s.id, { text: s.text, paragraphId: p.id });
      }
    }
    return map;
  }, [doc]);

  // Fast deferred client-side live search across both Source & Translation paragraphs (60fps on long PDFs)
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const filteredParagraphs = useMemo(() => {
    if (!doc) return [] as DocParagraph[];
    const q = deferredSearchQuery.trim().toLowerCase();
    if (!q) return doc.paragraphs;
    return doc.paragraphs.filter((p) => {
      if (p.text.toLowerCase().includes(q)) return true;
      return p.sentences.some((s) => (translations[s.id] || '').toLowerCase().includes(q));
    });
  }, [doc, deferredSearchQuery, translations]);

  const orderedSentenceIds = useMemo(() => {
    const list: string[] = [];
    for (const p of filteredParagraphs) {
      for (const s of p.sentences) list.push(s.id);
    }
    return list;
  }, [filteredParagraphs]);

  const pendingSavedTranslationsRef = useRef<{ docId: string; translations: Record<string, string> } | null>(null);
  const pendingSavedScrollTopRef = useRef<{ docId: string; scrollTop: number } | null>(null);

  // Progressive windowed slice for instant <16ms mount on 500-2000+ paragraph documents
  useEffect(() => {
    setVisibleParaLimit(INITIAL_RENDER_WINDOW);
  }, [doc?.id, deferredSearchQuery]);

  const renderedParagraphs = useMemo(
    () =>
      filteredParagraphs.length <= visibleParaLimit
        ? filteredParagraphs
        : filteredParagraphs.slice(0, visibleParaLimit),
    [filteredParagraphs, visibleParaLimit],
  );

  const renderedRatioRef = useRef(1);
  renderedRatioRef.current =
    filteredParagraphs.length > 0 ? renderedParagraphs.length / filteredParagraphs.length : 1;

  const hasMoreParagraphs = renderedParagraphs.length < filteredParagraphs.length;

  // Restore saved bookshelf scroll position cleanly even beyond initial progressive render window
  useEffect(() => {
    const pending = pendingSavedScrollTopRef.current;
    if (!pending || !doc || pending.docId !== doc.id) return;
    const raf = window.requestAnimationFrame(() => {
      const deckEl = deckRef.current;
      if (!deckEl) return;
      const maxScroll = deckEl.scrollHeight - deckEl.clientHeight;
      if (maxScroll < pending.scrollTop && visibleParaLimit < filteredParagraphs.length) {
        const estimatedRatio = pending.scrollTop / Math.max(1, deckEl.scrollHeight);
        const nextLimit = Math.min(
          filteredParagraphs.length,
          Math.max(visibleParaLimit + RENDER_WINDOW_STEP, Math.ceil(visibleParaLimit * estimatedRatio) + 40),
        );
        setVisibleParaLimit(nextLimit);
        return;
      }
      deckEl.scrollTop = Math.min(Math.max(0, maxScroll), pending.scrollTop);
      pendingSavedScrollTopRef.current = null;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [doc, filteredParagraphs.length, renderedParagraphs.length, visibleParaLimit]);

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || !hasMoreParagraphs) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleParaLimit((prev) => Math.min(filteredParagraphs.length, prev + RENDER_WINDOW_STEP));
        }
      },
      { root: deckRef.current, rootMargin: '600px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [filteredParagraphs.length, hasMoreParagraphs, renderedParagraphs.length]);

  // Unified keyboard-first reading flow (Esc, /, F, [, ?, J/K/Arrows, Space, E)
  // Scoped strictly to active reader context and yields to foreground overlays/modals
  useEffect(() => {
    const hasForegroundModal = () => Boolean(document.querySelector('[data-lumina-modal="1"]'));
    const isReaderInContext = () => {
      if (zenMode || floatingMode) return true;
      const panel = readerPanelRef.current;
      if (!panel) return false;
      const activeEl = document.activeElement;
      if (activeEl && panel.contains(activeEl)) return true;
      const rect = panel.getBoundingClientRect();
      return rect.top < window.innerHeight * 0.65 && rect.bottom > window.innerHeight * 0.35;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (lightboxImage) {
          setLightboxImage(null);
          return;
        }
        if (exportModalOpen) {
          setExportModalOpen(false);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (hasForegroundModal()) {
          return;
        }
        if (appearanceOpen || moreMenuOpen || bookshelfOpen) {
          setAppearanceOpen(false);
          setMoreMenuOpen(false);
          setBookshelfOpen(false);
          return;
        }
        if (explainCard.open) {
          if (readerBookMenuOpen) {
            setReaderBookMenuOpen(false);
            return;
          }
          setExplainCard((prev) => ({ ...prev, open: false }));
          return;
        }
        if (tocOpen) {
          setTocOpen(false);
          return;
        }
        if (zenMode) {
          setZenMode(false);
          return;
        }
        return;
      }

      if (!doc) return;
      if (hasForegroundModal() || !isReaderInContext()) return;
      const target = e.target as HTMLElement | null;
      const isTyping = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable),
      );
      if (isTyping || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === '/') {
        e.preventDefault();
        if (zenMode) {
          setZenMode(false);
          window.requestAnimationFrame(() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.select();
          });
        } else {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }
        return;
      }
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        setZenMode((v) => !v);
        return;
      }
      if (e.key === '[') {
        e.preventDefault();
        setTocOpen((v) => !v);
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if ((e.key === 'j' || e.key === 'J' || e.key === 'ArrowDown') && orderedSentenceIds.length > 0) {
        if ((e.key === 'ArrowDown') && activeSids.length === 0) return;
        e.preventDefault();
        const curIdx = activeSids.length > 0 ? orderedSentenceIds.indexOf(activeSids[0]) : -1;
        const nextIdx = curIdx === -1 ? 0 : Math.min(orderedSentenceIds.length - 1, curIdx + 1);
        const nextSid = orderedSentenceIds[nextIdx];
        if (!nextSid) return;
        setActiveSids([nextSid]);
        setSpotlightMap(null);
        const targetPid = sentenceIndex.get(nextSid)?.paragraphId;
        const targetParaIdx = targetPid ? filteredParagraphs.findIndex((p) => p.id === targetPid) : -1;
        if (targetParaIdx >= visibleParaLimit) {
          setVisibleParaLimit(Math.min(filteredParagraphs.length, targetParaIdx + 40));
          window.requestAnimationFrame(() => {
            readerBodyWrapRef.current
              ?.querySelector<HTMLElement>(`span[data-sid="${nextSid}"]`)
              ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          });
        } else {
          const nextEl = readerBodyWrapRef.current?.querySelector<HTMLElement>(`span[data-sid="${nextSid}"]`);
          nextEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }
      if ((e.key === 'k' || e.key === 'K' || e.key === 'ArrowUp') && orderedSentenceIds.length > 0) {
        if ((e.key === 'ArrowUp') && activeSids.length === 0) return;
        e.preventDefault();
        const curIdx = activeSids.length > 0 ? orderedSentenceIds.indexOf(activeSids[0]) : -1;
        const nextIdx = curIdx <= 0 ? 0 : curIdx - 1;
        const nextSid = orderedSentenceIds[nextIdx];
        if (!nextSid) return;
        setActiveSids([nextSid]);
        setSpotlightMap(null);
        const targetPid = sentenceIndex.get(nextSid)?.paragraphId;
        const targetParaIdx = targetPid ? filteredParagraphs.findIndex((p) => p.id === targetPid) : -1;
        if (targetParaIdx >= visibleParaLimit) {
          setVisibleParaLimit(Math.min(filteredParagraphs.length, targetParaIdx + 40));
          window.requestAnimationFrame(() => {
            readerBodyWrapRef.current
              ?.querySelector<HTMLElement>(`span[data-sid="${nextSid}"]`)
              ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          });
        } else {
          const nextEl = readerBodyWrapRef.current?.querySelector<HTMLElement>(`span[data-sid="${nextSid}"]`);
          nextEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }
      if (e.key === ' ' && activeSids.length > 0) {
        const sid = activeSids[0];
        const srcText = sentenceIndex.get(sid)?.text || '';
        const tgtText = translationsRef.current[sid] || '';
        const useSource = prefs.layout === 'source-only' || !tgtText;
        const textToSpeak = useSource ? srcText : tgtText;
        if (textToSpeak) {
          e.preventDefault();
          const lang = useSource ? (doc.detectedLang || 'en-US') : docTargetLang;
          onSpeakText(textToSpeak, lang, `sent-${sid}`);
        }
        return;
      }
      if ((e.key === 'e' || e.key === 'E') && activeSids.length > 0) {
        if (prefs.layout === 'source-only') return;
        const sid = activeSids[0];
        if (translationsRef.current[sid]) {
          e.preventDefault();
          setEditingRequest({ sid, token: Date.now() });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeSids,
    appearanceOpen,
    bookshelfOpen,
    doc,
    docTargetLang,
    explainCard.open,
    exportModalOpen,
    filteredParagraphs,
    floatingMode,
    lightboxImage,
    moreMenuOpen,
    onSpeakText,
    orderedSentenceIds,
    prefs.layout,
    readerBookMenuOpen,
    sentenceIndex,
    shortcutsOpen,
    tocOpen,
    visibleParaLimit,
    zenMode,
  ]);

  const translatedCount = useMemo(() => {
    if (!doc) return 0;
    let n = 0;
    for (const p of doc.paragraphs) {
      for (const s of p.sentences) {
        if (translations[s.id]) n++;
      }
    }
    return n;
  }, [doc, translations]);

  const progressPct = doc && doc.sentenceCount > 0 ? Math.round((translatedCount / doc.sentenceCount) * 100) : 0;

  // Debounced persist to IndexedDB (skipped completely in Privacy Mode)
  const scheduleSaveCache = useCallback(
    (key: string, nextMap: Record<string, string>) => {
      if (!key || privacyModeRef.current) return;
      if (cacheSaveTimerRef.current) window.clearTimeout(cacheSaveTimerRef.current);
      cacheSaveTimerRef.current = window.setTimeout(() => {
        cacheSaveTimerRef.current = null;
        if (privacyModeRef.current) return;
        saveCachedDocTranslations(key, nextMap);
      }, 350);
    },
    [],
  );

  // Translate one paragraph via /api/translate-batch (abort-safe & sequence-guarded against stale switches)
  const translateParagraph = useCallback(
    async (
      paragraph: DocParagraph,
      cacheKeyForRun: string,
      expectedRunSeq: number,
      forceRetranslate = false,
    ) => {
      if (expectedRunSeq !== docRunSeqRef.current) return;
      if (paragraph.skipTranslation || paragraph.sentences.length === 0) return;
      const missing = forceRetranslate
        ? paragraph.sentences
        : paragraph.sentences.filter((s) => !translationsRef.current[s.id]);
      if (missing.length === 0) return;
      if (inFlightPidsRef.current.has(paragraph.id)) return;

      inFlightPidsRef.current.add(paragraph.id);
      setTranslatingPids((prev) => new Set(prev).add(paragraph.id));
      const controller = new AbortController();
      batchAbortControllersRef.current.add(controller);

      try {
        // Chunk large paragraphs into groups of up to 12 sentences with LRU memory hits, intra-chunk dedup & retry (3x)
        const chunkSize = 12;
        const shouldProtectInline = paragraph.kind !== 'math';
        const memScope = {
          provider: docProvider,
          model: activeModel,
          sourceLang: docSourceLang || 'auto',
          targetLang: docTargetLang,
          style: config.style,
        };
        for (let i = 0; i < missing.length; i += chunkSize) {
          if (expectedRunSeq !== docRunSeqRef.current || controller.signal.aborted) return;
          const chunk = missing.slice(i, i + chunkSize);

          const protectionMap = new Map<string, ReturnType<typeof protectInlineMarkdown>>();
          const origTextBySid = new Map<string, string>();
          const immediateResults: Record<string, string> = {};
          const itemsToSendRaw: Array<{ id: string; text: string }> = [];

          for (const s of chunk) {
            origTextBySid.set(s.id, s.text);
            if (!forceRetranslate) {
              const memHit = docSentenceMemory.get(memScope, s.text);
              if (memHit) {
                immediateResults[s.id] = memHit;
                continue;
              }
            }
            if (shouldProtectInline) {
              const prot = protectInlineMarkdown(s.text);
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

          if (itemsToSendRaw.length === 0) {
            if (Object.keys(immediateResults).length > 0) {
              setTranslations((prev) => {
                if (expectedRunSeq !== docRunSeqRef.current) return prev;
                const merged = { ...prev, ...immediateResults };
                translationsRef.current = merged;
                scheduleSaveCache(cacheKeyForRun, merged);
                return merged;
              });
            }
            continue;
          }

          const { uniqueItems: itemsToSend, duplicateIdsByRepresentative } =
            deduplicateBatchItems(itemsToSendRaw);

          let res: Response | null = null;
          let data: Record<string, unknown> = {};
          for (let attempt = 0; attempt < 3; attempt++) {
            if (expectedRunSeq !== docRunSeqRef.current || controller.signal.aborted) return;
            res = await fetch('/api/translate-batch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                items: itemsToSend,
                provider: docProvider,
                model: activeModel,
                endpoint: activeEndpoint,
                deepseekThinking: config.deepseekThinking,
                qwenThinking: config.qwenThinking,
                customOpenAiTemperature: config.customOpenAiTemperature,
                customOpenAiThinking: config.customOpenAiThinking,
                sourceLang: docSourceLang || 'auto',
                targetLang: docTargetLang,
                style: config.style,
              }),
            });
            data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
            if (res.ok || (res.status !== 429 && res.status < 500) || attempt === 2) break;
            await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
          }
          if (expectedRunSeq !== docRunSeqRef.current || !res) return;
          if (!res.ok) {
            setBatchError(String(data.error || '段落翻译失败，请检查模型配置'));
            return;
          }
          if (typeof data.fallbackNotice === 'string' && data.fallbackNotice) {
            setAutoFallbackNote(data.fallbackNotice);
          } else if (data.autoFallback) {
            const actualProvider = (data.fallbackTo || data.provider || 'deepseek') as ProviderId;
            setAutoFallbackNote(
              `网页预览未配置 ${PROVIDER_LABELS[data.autoFallback as ProviderId] || data.autoFallback} 密钥，已自动切换 ${PROVIDER_LABELS[actualProvider] || actualProvider} 实时演示（也可直接切换免 Key 的必应/Google 翻译）。`,
            );
          }
          const rawIncoming = expandDeduplicatedResults(
            (data.results || {}) as Record<string, string>,
            duplicateIdsByRepresentative,
          );
          const incoming: Record<string, string> = { ...immediateResults };
          for (const [sid, rawTranslated] of Object.entries(rawIncoming)) {
            const prot = protectionMap.get(sid);
            const restored = prot
              ? restoreInlineMarkdown(rawTranslated, prot.placeholders)
              : rawTranslated;
            incoming[sid] = restored;
            if (!data.fallbackNotice) {
              const orig = origTextBySid.get(sid);
              if (orig) docSentenceMemory.set(memScope, orig, restored);
            }
          }
          setTranslations((prev) => {
            if (expectedRunSeq !== docRunSeqRef.current) return prev;
            const merged = { ...prev, ...incoming };
            translationsRef.current = merged;
            if (!data.fallbackNotice) {
              scheduleSaveCache(cacheKeyForRun, merged);
            }
            return merged;
          });
          if (forceRetranslate) {
            const nextEd = { ...editedOriginalsRef.current };
            let clearedAny = false;
            for (const sid of Object.keys(incoming)) {
              if (sid in nextEd) {
                delete nextEd[sid];
                clearedAny = true;
              }
            }
            if (clearedAny) {
              editedOriginalsRef.current = nextEd;
              setEditedOriginals(nextEd);
              setEditVersion((v) => v + 1);
            }
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (expectedRunSeq === docRunSeqRef.current) {
          setBatchError('网络请求异常，请重试。');
        }
      } finally {
        batchAbortControllersRef.current.delete(controller);
        if (expectedRunSeq === docRunSeqRef.current) {
          inFlightPidsRef.current.delete(paragraph.id);
          setTranslatingPids((prev) => {
            const next = new Set(prev);
            next.delete(paragraph.id);
            return next;
          });
        }
      }
    },
    [
      activeEndpoint,
      activeModel,
      config.customOpenAiTemperature,
      config.customOpenAiThinking,
      config.deepseekThinking,
      config.qwenThinking,
      config.style,
      docProvider,
      docSourceLang,
      docTargetLang,
      scheduleSaveCache,
    ],
  );

  // Paragraph hover-bar actions: force AI retranslate, click-to-prioritize skeleton, speak paragraph, edit trigger
  const handleRetranslateParagraph = useCallback(
    (para: DocParagraph) => {
      if (!docCacheKey) return;
      void translateParagraph(para, docCacheKey, docRunSeqRef.current, true);
    },
    [docCacheKey, translateParagraph],
  );

  const handlePrioritizeParagraph = useCallback(
    (para: DocParagraph) => {
      if (!docCacheKey) return;
      void translateParagraph(para, docCacheKey, docRunSeqRef.current, false);
    },
    [docCacheKey, translateParagraph],
  );

  const handleSpeakParagraph = useCallback(
    (text: string, side: 'source' | 'target', paraId: string) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      const lang = side === 'target' ? docTargetLang : (doc?.detectedLang || 'en-US');
      onSpeakText(cleaned, lang, `para-${paraId}-${side}`);
    },
    [doc?.detectedLang, docTargetLang, onSpeakText],
  );

  const handleRequestEditSentence = useCallback((sid: string) => {
    setEditingRequest({ sid, token: Date.now() });
  }, []);

  const handleCyclePdfEyeFilter = useCallback(() => {
    const order: PdfEyeFilter[] = ['none', 'warm', 'dark'];
    setPrefs((prev) => {
      const idx = order.indexOf(prev.pdfEyeFilter);
      const next: ReaderAppearancePrefs = {
        ...prev,
        pdfEyeFilter: order[(idx + 1) % order.length],
      };
      saveReaderPrefs(next);
      return next;
    });
  }, []);

  const handleDeckScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) {
      setScrollProgressPct(0);
      return;
    }
    const mountedRatio = Math.min(1, Math.max(0, el.scrollTop / maxScroll));
    const overallPct = Math.round(mountedRatio * renderedRatioRef.current * 100);
    setScrollProgressPct(Math.min(100, Math.max(0, overallPct)));
  }, []);

  // Bounded viewport-first concurrency queue (P0 visible > P1 look-ahead prefetch)
  const enqueueViewportTranslation = useCallback(
    (para: DocParagraph, cacheKeyForRun: string, runSeq: number, highPriority: boolean) => {
      if (para.skipTranslation || para.sentences.length === 0) return;
      if (!para.sentences.some((s) => !translationsRef.current[s.id])) return;
      if (!viewportQueueRef.current) {
        viewportQueueRef.current = createPriorityTranslationQueue({
          getConcurrency: () => (docProvider === 'bing' || docProvider === 'google' ? 4 : 3),
          isPriorityVisible: (pid) => visiblePidsRef.current.has(pid),
          runTask: (task) => translateParagraph(task.para, task.cacheKey, task.runSeq, false),
        });
      }
      viewportQueueRef.current.enqueue({ id: para.id, para, cacheKey: cacheKeyForRun, runSeq }, highPriority);
    },
    [docProvider, translateParagraph],
  );

  // Load IndexedDB cache whenever document or model/lang changes, aborting all stale in-flight fetches
  useEffect(() => {
    if (!doc || !docCacheKey) return;
    const runSeq = ++docRunSeqRef.current;
    viewportQueueRef.current?.clear();
    viewportQueueRef.current = null;
    batchAbortControllersRef.current.forEach((c) => c.abort());
    batchAbortControllersRef.current.clear();
    if (cacheSaveTimerRef.current !== null) {
      window.clearTimeout(cacheSaveTimerRef.current);
      cacheSaveTimerRef.current = null;
    }

    let cancelled = false;
    setBatchError(null);
    setAutoFallbackNote(null);
    setTranslateAllActive(false);
    translateAllRef.current = false;
    inFlightPidsRef.current.clear();
    setTranslatingPids(new Set());

    loadCachedDocTranslations(docCacheKey).then((cached) => {
      if (cancelled || runSeq !== docRunSeqRef.current) return;
      const pendingSeed =
        pendingSavedTranslationsRef.current && pendingSavedTranslationsRef.current.docId === doc.id
          ? pendingSavedTranslationsRef.current.translations
          : null;
      pendingSavedTranslationsRef.current = null;
      const resolvedTranslations = pendingSeed ? { ...pendingSeed, ...cached } : cached;
      translationsRef.current = resolvedTranslations;
      setTranslations(resolvedTranslations);
      // Warm shared sentence translation memory from cached sentences for 0ms intra-doc dedup
      const memScope = {
        provider: docProvider,
        model: activeModel,
        sourceLang: docSourceLang || 'auto',
        targetLang: docTargetLang,
        style: config.style,
      };
      for (const p of doc.paragraphs) {
        for (const s of p.sentences) {
          const tr = resolvedTranslations[s.id];
          if (tr) docSentenceMemory.set(memScope, s.text, tr);
        }
      }
      // Immediately prioritize first 4 paragraphs for instant first-screen rendering
      const initial = doc.paragraphs.slice(0, 4);
      initial.forEach((p) => {
        if (p.sentences.some((s) => !resolvedTranslations[s.id])) {
          enqueueViewportTranslation(p, docCacheKey, runSeq, true);
        }
      });
    });

    return () => {
      cancelled = true;
    };
  }, [
    activeModel,
    config.style,
    doc,
    docCacheKey,
    docProvider,
    docSourceLang,
    docTargetLang,
    enqueueViewportTranslation,
  ]);

  // Viewport-priority IntersectionObserver: P0 visible paragraphs + P1 look-ahead prefetch of next 3 paragraphs
  useEffect(() => {
    if (!doc || !docCacheKey) return;
    const runSeq = docRunSeqRef.current;
    visiblePidsRef.current.clear();
    const observer = new IntersectionObserver(
      (entries) => {
        let sawVisible = false;
        for (const entry of entries) {
          const pid = (entry.target as HTMLElement).dataset.pid;
          if (!pid) continue;
          if (entry.isIntersecting) {
            visiblePidsRef.current.add(pid);
            sawVisible = true;
            const para = paragraphById.get(pid);
            if (para && para.sentences.some((s) => !translationsRef.current[s.id])) {
              enqueueViewportTranslation(para, docCacheKey, runSeq, true);
            }
          } else {
            visiblePidsRef.current.delete(pid);
          }
        }
        if (sawVisible) {
          const upcoming = computeLookAheadParagraphs(
            doc.paragraphs,
            visiblePidsRef.current,
            (p) => !inFlightPidsRef.current.has(p.id) && p.sentences.some((s) => !translationsRef.current[s.id]),
            3,
          );
          for (const up of upcoming) {
            enqueueViewportTranslation(up, docCacheKey, runSeq, false);
          }
        }
      },
      { rootMargin: '320px 0px' },
    );

    rowRefsMap.current.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [doc, docCacheKey, enqueueViewportTranslation, renderedParagraphs.length, paragraphById, pdfViewMode]);

  // Auto-persist opened document & translations into IndexedDB `documents` bookshelf (skipped in Privacy Mode)
  // Heavy binary assets (PDF/DOCX buffers & embedded images) are stored in `doc_assets` via keys.
  useEffect(() => {
    if (!doc || privacyMode) return;
    const timer = window.setTimeout(() => {
      if (privacyModeRef.current) return;
      const scrollTop = deckRef.current?.scrollTop || 0;
      const compactParagraphs = doc.paragraphs.map((p) => {
        let nextP = p;
        if (nextP.imageDataUrl && nextP.imageAssetKey) {
          const { imageDataUrl: _omit, ...rest } = nextP;
          nextP = rest;
        }
        if (nextP.galleryImages && nextP.galleryImages.some((g) => g.dataUrl && g.assetKey)) {
          nextP = {
            ...nextP,
            galleryImages: nextP.galleryImages.map((g) => {
              if (g.dataUrl && g.assetKey) {
                const { dataUrl: _omitData, ...restItem } = g;
                return restItem;
              }
              return g;
            }),
          };
        }
        return nextP;
      });
      void saveReaderDocument({
        docId: doc.id,
        fileName: doc.fileName,
        format: doc.format,
        fileSize: doc.fileSize,
        pageCount: doc.pageCount,
        charCount: doc.charCount,
        sentenceCount: doc.sentenceCount,
        detectedLang: doc.detectedLang,
        richMarkdown: doc.richMarkdown,
        sourceUrl: doc.sourceUrl,
        sourceAssetKey: doc.sourceAssetKey,
        scannedPages: doc.scannedPages,
        ocrAppliedPages: doc.ocrAppliedPages,
        paragraphs: compactParagraphs,
        translations: translationsRef.current,
        ...(Object.keys(editedOriginalsRef.current).length > 0
          ? { editedOriginals: editedOriginalsRef.current }
          : {}),
        scrollPosition: scrollTop,
        targetLang: docTargetLang,
        provider: docProvider,
        createdAt: docCreatedAtRef.current,
        updatedAt: Date.now(),
      }).then(() => refreshSavedDocs()).catch(() => {});
    }, 900);
    return () => window.clearTimeout(timer);
  }, [doc, docProvider, docTargetLang, editVersion, privacyMode, refreshSavedDocs, translatedCount]);

  // "Translate All" Viewport-First Priority Queue (visible P0 -> offscreen P1; concurrency 4 free / 3 LLM)
  const handleToggleTranslateAll = useCallback(async () => {
    if (!doc || !docCacheKey) return;
    if (translateAllRef.current) {
      translateAllRef.current = false;
      setTranslateAllActive(false);
      return;
    }
    const hasUntranslated = doc.paragraphs.some(
      (p) => !p.skipTranslation && p.sentences.some((s) => !translationsRef.current[s.id]),
    );
    if (!hasUntranslated) return;

    translateAllRef.current = true;
    setTranslateAllActive(true);
    setBatchError(null);

    const runSeq = docRunSeqRef.current;
    const claimed = new Set<string>();
    const pickNextParagraph = (): DocParagraph | null => {
      // Priority 0: currently visible viewport paragraphs first
      for (const pid of visiblePidsRef.current) {
        if (claimed.has(pid)) continue;
        const p = paragraphById.get(pid);
        if (p && !p.skipTranslation && p.sentences.some((s) => !translationsRef.current[s.id])) {
          claimed.add(p.id);
          return p;
        }
      }
      // Priority 1: remaining offscreen paragraphs in document reading order
      for (const p of doc.paragraphs) {
        if (claimed.has(p.id)) continue;
        if (!p.skipTranslation && p.sentences.some((s) => !translationsRef.current[s.id])) {
          claimed.add(p.id);
          return p;
        }
      }
      return null;
    };

    const concurrency = docProvider === 'bing' || docProvider === 'google' ? 4 : 3;
    const workers = Array.from({ length: concurrency }, async () => {
      while (translateAllRef.current && runSeq === docRunSeqRef.current) {
        const para = pickNextParagraph();
        if (!para) break;
        await translateParagraph(para, docCacheKey, runSeq);
      }
    });
    await Promise.all(workers);
    if (runSeq === docRunSeqRef.current) {
      translateAllRef.current = false;
      setTranslateAllActive(false);
    }
  }, [doc, docCacheKey, docProvider, paragraphById, translateParagraph]);

  const handleRetranslateAll = useCallback(async () => {
    if (!doc || !docCacheKey) return;
    setMoreMenuOpen(false);
    translateAllRef.current = true;
    setTranslateAllActive(true);
    setBatchError(null);

    const runSeq = docRunSeqRef.current;
    const queue = doc.paragraphs.filter((p) => !p.skipTranslation && p.sentences.length > 0);
    let cursor = 0;
    const concurrency = docProvider === 'bing' || docProvider === 'google' ? 4 : 3;
    const workers = Array.from({ length: concurrency }, async () => {
      while (translateAllRef.current && runSeq === docRunSeqRef.current) {
        const para = queue[cursor++];
        if (!para) break;
        await translateParagraph(para, docCacheKey, runSeq, true);
      }
    });
    await Promise.all(workers);
    if (runSeq === docRunSeqRef.current) {
      translateAllRef.current = false;
      setTranslateAllActive(false);
    }
  }, [doc, docCacheKey, docProvider, translateParagraph]);

  const handleCloseDocument = useCallback(() => {
    docRunSeqRef.current += 1;
    translateAllRef.current = false;
    viewportQueueRef.current?.clear();
    viewportQueueRef.current = null;
    batchAbortControllersRef.current.forEach((c) => c.abort());
    batchAbortControllersRef.current.clear();
    ocrAbortRef.current?.abort();
    ocrAbortRef.current = null;
    explainAbortRef.current?.abort();
    etymAbortRef.current?.abort();
    if (cacheSaveTimerRef.current !== null) {
      window.clearTimeout(cacheSaveTimerRef.current);
      cacheSaveTimerRef.current = null;
    }
    inFlightPidsRef.current.clear();
    translationsRef.current = {};
    editedOriginalsRef.current = {};
    pendingSavedTranslationsRef.current = null;
    pendingSavedScrollTopRef.current = null;
    setDoc(null);
    setTranslations({});
    setEditedOriginals({});
    setTranslatingPids(new Set());
    setTranslateAllActive(false);
    setOcrRunning(false);
    setOcrRunningPage(null);
    setOcrProgressText('');
    setOcrError(null);
    setBatchError(null);
    setAutoFallbackNote(null);
    setSearchQuery('');
    setActiveSids([]);
    setSpotlightMap(null);
    setExplainTrail([]);
    setExplainCard((c) => ({ ...c, open: false }));
    setPdfOutlineItems([]);
    setTocOpen(false);
    setActiveTocId(null);
    setZenMode(false);
    setFloatingMode(false);
    setMoreMenuOpen(false);
    setBookshelfOpen(false);
    setAppearanceOpen(false);
    setUrlImportOpen(false);
  }, [setFloatingMode]);

  const handleOpenSavedDoc = useCallback(async (docId: string) => {
    try {
      const rec = await getReaderDocument(docId);
      if (!rec) return;
      setBookshelfOpen(false);
      setActiveSids([]);
      setSpotlightMap(null);
      setExplainTrail([]);
      setExplainCard((c) => ({ ...c, open: false }));
      const baseDoc: ParsedDocument = {
        id: rec.docId,
        fileName: rec.fileName,
        format: rec.format,
        fileSize: rec.fileSize,
        pageCount: rec.pageCount,
        charCount: rec.charCount,
        sentenceCount: rec.sentenceCount,
        detectedLang: rec.detectedLang,
        richMarkdown: rec.richMarkdown,
        sourceUrl: rec.sourceUrl,
        sourceAssetKey: rec.sourceAssetKey,
        scannedPages: rec.scannedPages,
        ocrAppliedPages: rec.ocrAppliedPages,
        paragraphs: rec.paragraphs,
      };
      const hydrated = await hydrateDocumentAssets(baseDoc);
      docCreatedAtRef.current = rec.createdAt || Date.now();
      setDocSourceLang('auto');
      if (rec.targetLang) {
        setDocTargetLang(rec.targetLang);
      }
      if (rec.provider) {
        setDocProvider(rec.provider as ProviderId);
      }
      if (rec.translations && Object.keys(rec.translations).length > 0) {
        pendingSavedTranslationsRef.current = { docId: hydrated.id, translations: rec.translations };
        translationsRef.current = rec.translations;
        setTranslations(rec.translations);
      } else {
        pendingSavedTranslationsRef.current = null;
      }
      if (rec.scrollPosition > 0) {
        pendingSavedScrollTopRef.current = { docId: hydrated.id, scrollTop: rec.scrollPosition };
      } else {
        pendingSavedScrollTopRef.current = null;
      }
      setSearchQuery('');
      setActiveSids([]);
      setSpotlightMap(null);
      setExplainTrail([]);
      setExplainCard((c) => ({ ...c, open: false }));
      setDoc(hydrated);
      setPdfViewMode(hydrated.format === 'pdf' && hydrated.sourceBuffer ? 'original' : 'bilingual');
      setOcrError(null);
      setPdfOutlineItems([]);
      setTocOpen(false);
      setActiveTocId(null);
      const nextEdited = rec.editedOriginals ? { ...rec.editedOriginals } : {};
      editedOriginalsRef.current = nextEdited;
      setEditedOriginals(nextEdited);
    } catch {
      // ignore
    }
  }, []);

  const handleDeleteSavedDoc = useCallback(
    async (docId: string, e: React.MouseEvent) => {
      e.stopPropagation();
      try {
        await deleteReaderDocument(docId);
        await refreshSavedDocs();
      } catch {
        // ignore
      }
    },
    [refreshSavedDocs],
  );

  const handleLoadFile = useCallback(
    async (file: File) => {
      setParsing(true);
      setParseError(null);
      setParseProgress(`正在解析 ${file.name}…`);
      setSearchQuery('');
      setActiveSids([]);
      setSpotlightMap(null);
      setExplainTrail([]);
      setExplainCard((c) => ({ ...c, open: false }));
      pendingSavedTranslationsRef.current = null;
      pendingSavedScrollTopRef.current = null;

      try {
        let parsed = await parseUploadedFile(file, (page, total) => {
          setParseProgress(`正在解析 PDF 第 ${page} / ${total} 页…`);
        });
        // Auto-apply any locally cached OCR results for scanned PDF pages (0 tokens)
        if (parsed.format === 'pdf' && parsed.scannedPages && parsed.scannedPages.length > 0) {
          for (const scannedPageNum of [...parsed.scannedPages]) {
            const cachedBlocks = await loadCachedPdfOcrPage(parsed.id, scannedPageNum);
            if (cachedBlocks && cachedBlocks.length > 0) {
              parsed = mergeOcrBlocksIntoDocument(parsed, scannedPageNum, cachedBlocks).updatedDoc;
            }
          }
        }
        // Persist original binary (PDF/DOCX) and embedded images to offline `doc_assets` store
        if (!privacyModeRef.current) {
          void persistDocumentAssets(parsed).catch(() => {});
        }
        docCreatedAtRef.current = Date.now();
        setDocSourceLang('auto');
        setDoc(parsed);
        setPdfViewMode(parsed.format === 'pdf' && parsed.sourceBuffer ? 'original' : 'bilingual');
        setOcrError(null);
        setPdfOutlineItems([]);
        setTocOpen(false);
        setActiveTocId(null);
        editedOriginalsRef.current = {};
        setEditedOriginals({});
        // Smart default translation direction scoped to this document only
        const suggestedTarget = parsed.detectedLang === 'zh-CN' ? 'en-US' : 'zh-CN';
        setDocTargetLang((prev) => (parsed.detectedLang === prev ? suggestedTarget : prev));
      } catch (err) {
        setParseError(err instanceof Error ? err.message : '文档解析失败，请检查文件格式。');
      } finally {
        setParsing(false);
        setParseProgress('');
      }
    },
    [],
  );

  const handleLoadedWebArticle = useCallback(
    (article: ExtractedWebArticle) => {
      setParseError(null);
      setOcrError(null);
      setSearchQuery('');
      setActiveSids([]);
      setSpotlightMap(null);
      setExplainTrail([]);
      setExplainCard((c) => ({ ...c, open: false }));
      setPdfOutlineItems([]);
      setTocOpen(false);
      setActiveTocId(null);
      editedOriginalsRef.current = {};
      setEditedOriginals({});
      pendingSavedTranslationsRef.current = null;
      pendingSavedScrollTopRef.current = null;
      const parsed = buildParsedDocumentFromArticle(article);
      docCreatedAtRef.current = Date.now();
      setDocSourceLang('auto');
      setDoc(parsed);
      setPdfViewMode('bilingual');
      const suggestedTarget = parsed.detectedLang === 'zh-CN' ? 'en-US' : 'zh-CN';
      setDocTargetLang((prev) => (parsed.detectedLang === prev ? suggestedTarget : prev));
    },
    [],
  );

  const handleCancelOcr = useCallback(() => {
    ocrAbortRef.current?.abort();
    ocrAbortRef.current = null;
    setOcrRunning(false);
    setOcrRunningPage(null);
    setOcrProgressText('');
  }, []);

  const handleRunOcrPages = useCallback(
    async (pages: number[], options?: { forceRefresh?: boolean }) => {
      if (!doc || doc.format !== 'pdf' || !doc.sourceBuffer || pages.length === 0) {
        setOcrError('当前文档缺少原始 PDF 数据，请重新拖入原 PDF 文件后再执行识别。');
        return;
      }
      ocrAbortRef.current?.abort();
      const controller = new AbortController();
      ocrAbortRef.current = controller;
      setOcrRunning(true);
      setOcrError(null);

      let workingDoc = doc;
      try {
        for (let i = 0; i < pages.length; i++) {
          if (controller.signal.aborted) break;
          const pageNum = pages[i];
          setOcrRunningPage(pageNum);
          setOcrProgressText(`正在视觉识别第 ${pageNum} 页（${i + 1} / ${pages.length}）…`);

          let blocks = options?.forceRefresh ? null : await loadCachedPdfOcrPage(workingDoc.id, pageNum);
          let pageSize: { width: number; height: number } | undefined;
          if (!blocks || blocks.length === 0) {
            const rendered = await renderPdfPageToJpegBase64(workingDoc.sourceBuffer!, pageNum);
            pageSize = { width: rendered.pageWidth, height: rendered.pageHeight };
            if (controller.signal.aborted) break;
            const res = await fetch('/api/doc/ocr-page', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                imageData: rendered.imageBase64,
                mimeType: rendered.mimeType,
                pageNumber: pageNum,
              }),
            });
            const data = (await res.json()) as {
              blocks?: Array<{
                kind: 'heading' | 'paragraph' | 'list_item' | 'blockquote' | 'math_display' | 'table' | 'code';
                text: string;
                headingLevel?: number;
                bbox?: [number, number, number, number];
              }>;
              error?: string;
            };
            if (!res.ok || !Array.isArray(data.blocks)) {
              throw new Error(data.error || `第 ${pageNum} 页识别失败（HTTP ${res.status}）`);
            }
            blocks = data.blocks;
            if (blocks.length > 0) {
              await saveCachedPdfOcrPage(workingDoc.id, pageNum, blocks);
            }
          }

          if (blocks && blocks.length > 0) {
            const merged = mergeOcrBlocksIntoDocument(workingDoc, pageNum, blocks, pageSize);
            workingDoc = merged.updatedDoc;
            // Clear stale translations for replaced sentences on this page so fresh OCR blocks re-translate cleanly
            if (merged.removedSentenceIds.length > 0) {
              const nextTr = { ...translationsRef.current };
              const nextEd = { ...editedOriginalsRef.current };
              for (const oldSid of merged.removedSentenceIds) {
                delete nextTr[oldSid];
                delete nextEd[oldSid];
              }
              translationsRef.current = nextTr;
              editedOriginalsRef.current = nextEd;
              setTranslations(nextTr);
              setEditedOriginals(nextEd);
              if (docCacheKey) {
                saveCachedDocTranslations(docCacheKey, nextTr);
              }
            }
            setDoc(workingDoc);
          }
        }
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          setOcrError(err instanceof Error ? err.message : 'PDF 视觉识别失败，请稍后重试。');
        }
      } finally {
        if (ocrAbortRef.current === controller) {
          ocrAbortRef.current = null;
        }
        setOcrRunning(false);
        setOcrRunningPage(null);
        setOcrProgressText('');
      }
    },
    [doc, docCacheKey],
  );

  // Manual sentence translation edit & restore (persisted immediately to cache + bookshelf + memory + all exports)
  const handleEditTranslation = useCallback(
    (sid: string, nextText: string) => {
      const res = applyManualTranslationEdit(
        translationsRef.current,
        editedOriginalsRef.current,
        sid,
        nextText,
      );
      if (!res.changed) return;
      translationsRef.current = res.translations;
      editedOriginalsRef.current = res.editedOriginals;
      setTranslations(res.translations);
      setEditedOriginals(res.editedOriginals);
      setEditVersion((v) => v + 1);
      const origText = sentenceIndex.get(sid)?.text;
      if (origText && res.translations[sid]) {
        docSentenceMemory.set(
          {
            provider: docProvider,
            model: activeModel,
            sourceLang: docSourceLang || 'auto',
            targetLang: docTargetLang,
            style: config.style,
          },
          origText,
          res.translations[sid],
        );
      }
      if (docCacheKey) {
        saveCachedDocTranslations(docCacheKey, res.translations);
      }
    },
    [activeModel, config.style, docCacheKey, docProvider, docSourceLang, docTargetLang, sentenceIndex],
  );

  const handleRestoreTranslation = useCallback(
    (sid: string) => {
      const res = restoreOriginalTranslation(
        translationsRef.current,
        editedOriginalsRef.current,
        sid,
      );
      if (!res.restored) return;
      translationsRef.current = res.translations;
      editedOriginalsRef.current = res.editedOriginals;
      setTranslations(res.translations);
      setEditedOriginals(res.editedOriginals);
      setEditVersion((v) => v + 1);
      const origText = sentenceIndex.get(sid)?.text;
      if (origText && res.translations[sid]) {
        docSentenceMemory.set(
          {
            provider: docProvider,
            model: activeModel,
            sourceLang: docSourceLang || 'auto',
            targetLang: docTargetLang,
            style: config.style,
          },
          origText,
          res.translations[sid],
        );
      }
      if (docCacheKey) {
        saveCachedDocTranslations(docCacheKey, res.translations);
      }
    },
    [activeModel, config.style, docCacheKey, docProvider, docSourceLang, docTargetLang, sentenceIndex],
  );

  // Unified TOC items: PDF built-in bookmark outline first, falling back to document headings / pages
  const tocItems = useMemo(() => {
    if (!doc) return [] as DocTocItem[];
    if (doc.format === 'pdf' && pdfOutlineItems.length > 0) {
      return pdfOutlineItems;
    }
    return buildHeadingTocItems(doc.paragraphs, {
      format: doc.format,
      pageCount: doc.pageCount,
    });
  }, [doc, pdfOutlineItems]);

  // Per-chapter translation completion percentage for TOC Drawer (computed lazily only when TOC is open)
  const tocSectionProgress = useMemo(() => {
    const map: Record<string, number> = {};
    if (!tocOpen || !doc || tocItems.length === 0 || doc.paragraphs.length === 0) return map;
    const pIndexById = new Map<string, number>();
    doc.paragraphs.forEach((p, idx) => pIndexById.set(p.id, idx));

    const startIndices = tocItems.map((item) => {
      if (item.paragraphId && pIndexById.has(item.paragraphId)) {
        return pIndexById.get(item.paragraphId)!;
      }
      if (typeof item.pageNumber === 'number') {
        const idx = doc.paragraphs.findIndex((p) => (p.pageNumber ?? 0) >= item.pageNumber!);
        if (idx >= 0) return idx;
      }
      return -1;
    });

    for (let i = 0; i < tocItems.length; i++) {
      const start = startIndices[i];
      if (start < 0) continue;
      let end = doc.paragraphs.length;
      for (let j = i + 1; j < startIndices.length; j++) {
        if (startIndices[j] > start) {
          end = startIndices[j];
          break;
        }
      }
      let total = 0;
      let done = 0;
      for (let k = start; k < end; k++) {
        const para = doc.paragraphs[k];
        if (para.skipTranslation) continue;
        for (const s of para.sentences) {
          total++;
          if (translations[s.id]) done++;
        }
      }
      if (total > 0) {
        map[tocItems[i].id] = Math.round((done / total) * 100);
      }
    }
    return map;
  }, [doc, tocItems, tocOpen, translations]);

  // Translated heading titles mapped to TOC items for bilingual TOC display & Chinese search (lazy when TOC open)
  const tocTranslatedTitles = useMemo(() => {
    const map: Record<string, string> = {};
    if (!tocOpen || !doc || tocItems.length === 0) return map;
    for (const item of tocItems) {
      let targetPara = item.paragraphId ? paragraphById.get(item.paragraphId) : undefined;
      if (!targetPara && typeof item.pageNumber === 'number') {
        const normTitle = item.title.trim().toLowerCase();
        targetPara = doc.paragraphs.find(
          (p) =>
            p.pageNumber === item.pageNumber &&
            p.sentences.length > 0 &&
            (p.text.trim().toLowerCase() === normTitle || p.text.trim().toLowerCase().startsWith(normTitle)),
        );
      }
      if (!targetPara || targetPara.sentences.length === 0) continue;
      const joined = targetPara.sentences
        .map((s) => translations[s.id] || '')
        .filter(Boolean)
        .join(' ')
        .trim();
      if (joined) {
        map[item.id] = joined;
      }
    }
    return map;
  }, [doc, paragraphById, tocItems, tocOpen, translations]);

  const handleSelectTocItem = useCallback(
    (item: DocTocItem) => {
      setActiveTocId(item.id);
      if (!doc) return;
      const isPdfOriginal = doc.format === 'pdf' && pdfViewMode === 'original' && Boolean(doc.sourceBuffer);
      if (isPdfOriginal) {
        setPdfJumpTarget({
          pageNumber: item.pageNumber,
          paragraphId: item.paragraphId,
          token: Date.now(),
        });
      } else {
        const targetPid =
          item.paragraphId ||
          (item.pageNumber ? doc.paragraphs.find((p) => p.pageNumber === item.pageNumber)?.id : undefined);
        if (targetPid) {
          const escapedPid = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(targetPid) : targetPid;
          const targetIdx = filteredParagraphs.findIndex((p) => p.id === targetPid);
          if (targetIdx >= visibleParaLimit) {
            setVisibleParaLimit(Math.min(filteredParagraphs.length, targetIdx + 40));
            window.requestAnimationFrame(() => {
              deckRef.current
                ?.querySelector<HTMLElement>(`[data-pid="${escapedPid}"]`)
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
          } else {
            const rowEl = deckRef.current?.querySelector<HTMLElement>(`[data-pid="${escapedPid}"]`);
            if (rowEl) {
              rowEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          }
        }
      }
      if (window.innerWidth < 1024) {
        setTocOpen(false);
      }
    },
    [doc, filteredParagraphs, pdfViewMode, visibleParaLimit],
  );

  const handlePdfCurrentPageChange = useCallback(
    (pageNumber: number) => {
      if (doc && doc.pageCount > 0) {
        setScrollProgressPct(
          doc.pageCount <= 1 ? 100 : Math.min(100, Math.max(0, Math.round((pageNumber / doc.pageCount) * 100))),
        );
      }
      if (tocItems.length === 0) return;
      let matched: DocTocItem | null = null;
      for (const item of tocItems) {
        if (typeof item.pageNumber === 'number' && item.pageNumber <= pageNumber) {
          matched = item;
        }
      }
      if (matched) setActiveTocId(matched.id);
    },
    [doc, tocItems],
  );

  const handleLoadSample = useCallback(() => {
    setParseError(null);
    setOcrError(null);
    setSearchQuery('');
    setActiveSids([]);
    setSpotlightMap(null);
    setExplainTrail([]);
    setExplainCard((c) => ({ ...c, open: false }));
    setPdfOutlineItems([]);
    setTocOpen(false);
    setActiveTocId(null);
    editedOriginalsRef.current = {};
    setEditedOriginals({});
    pendingSavedTranslationsRef.current = null;
    pendingSavedScrollTopRef.current = null;
    const sample = parsePlainText(SAMPLE_DOC_TEXT, 'Bilingual-Reading-Interfaces-Paper.txt', SAMPLE_DOC_TEXT.length);
    docCreatedAtRef.current = Date.now();
    setDocSourceLang('auto');
    setDocTargetLang('zh-CN');
    setDoc(sample);
    setPdfViewMode('bilingual');
  }, []);

  const runDeepExplain = useCallback(
    async (params: {
      selectedText: string;
      side: 'source' | 'target';
      sentenceId: string;
      sentenceText: string;
      pairedSentenceText: string;
      x: number;
      y: number;
      standaloneWord?: boolean;
      keepPosition?: boolean;
    }) => {
      explainAbortRef.current?.abort();
      etymAbortRef.current?.abort();
      setEtymologyLoading(false);
      const controller = new AbortController();
      explainAbortRef.current = controller;

      // Clamp popover coordinates cleanly inside viewport using user's persisted explainSize
      const cardW = Math.min(explainSize.width || 376, window.innerWidth - 24);
      const cardH = Math.min(explainSize.height || 340, window.innerHeight - 96);
      const clampedX = params.keepPosition
        ? params.x
        : Math.max(16, Math.min(window.innerWidth - cardW - 16, params.x - cardW / 2));
      const clampedY = params.keepPosition
        ? params.y
        : Math.max(80, Math.min(window.innerHeight - cardH - 16, params.y + 14));

      setExplainCard({
        open: true,
        x: clampedX,
        y: clampedY,
        selectedText: params.selectedText,
        side: params.side,
        sentenceId: params.sentenceId,
        sentenceText: params.sentenceText,
        pairedSentenceText: params.pairedSentenceText,
        standaloneWord: Boolean(params.standaloneWord),
        loading: true,
        error: null,
        data: null,
      });

      try {
        const res = await fetch('/api/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            selectedText: params.selectedText,
            side: params.side,
            sentenceText: params.sentenceText,
            pairedSentenceText: params.pairedSentenceText,
            includeEtymology: etymologyExpandedRef.current,
            standaloneWord: Boolean(params.standaloneWord),
            provider: docProvider,
            model: activeModel,
            endpoint: activeEndpoint,
            deepseekThinking: config.deepseekThinking,
            qwenThinking: config.qwenThinking,
          }),
        });
        const data = (await res.json()) as DeepExplainResult & { error?: string };
        if (!res.ok) {
          setExplainCard((prev) => ({ ...prev, loading: false, error: data.error || '深度解析失败' }));
          return;
        }
        setExplainCard((prev) => ({ ...prev, loading: false, data }));
        // Apply word-level spotlight on the OPPOSITE side for contextual selections!
        if (!params.standaloneWord && data.alignedSpan && params.sentenceId) {
          setSpotlightMap({
            targetSide: params.side === 'target' ? 'source' : 'target',
            sid: params.sentenceId,
            phrase: data.alignedSpan,
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setExplainCard((prev) => ({ ...prev, loading: false, error: '网络请求异常，请重试。' }));
      }
    },
    [activeEndpoint, activeModel, config.deepseekThinking, config.qwenThinking, docProvider, explainSize.height, explainSize.width],
  );

  const handleToggleExplainEtymology = useCallback(async () => {
    const next = !etymologyExpandedRef.current;
    etymologyExpandedRef.current = next;
    setEtymologyExpanded(next);
    saveEtymologyExpandedPref(next);

    if (!next) return;
    const data = explainCard.data;
    if (!data || data.etymology !== null && data.etymology !== undefined) return;
    const lookupWord =
      data.lookupWord ||
      extractLookupEnglishWord(explainCard.selectedText) ||
      extractLookupEnglishWord(data.alignedSpan) ||
      extractLookupEnglishWord(data.speakText);
    if (!lookupWord || !isWordEtymologyEligible(lookupWord)) return;

    etymAbortRef.current?.abort();
    const controller = new AbortController();
    etymAbortRef.current = controller;
    setEtymologyLoading(true);
    try {
      const res = await fetch('/api/word-insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          word: lookupWord,
          includeEtymology: true,
          provider: docProvider,
          model: activeModel,
          endpoint: activeEndpoint,
        }),
      });
      if (!res.ok) return;
      const insights = (await res.json()) as {
        phoneticUk?: string;
        phoneticUs?: string;
        etymology?: WordEtymology | null;
      };
      setExplainCard((prev) => {
        if (!prev.data) return prev;
        const currentWord = (
          prev.data.lookupWord ||
          extractLookupEnglishWord(prev.selectedText) ||
          extractLookupEnglishWord(prev.data.alignedSpan) ||
          extractLookupEnglishWord(prev.data.speakText) ||
          ''
        ).toLowerCase();
        if (currentWord && currentWord !== lookupWord.toLowerCase()) return prev;
        return {
          ...prev,
          data: {
            ...prev.data,
            phoneticUk: prev.data.phoneticUk || insights.phoneticUk || '',
            phoneticUs: prev.data.phoneticUs || insights.phoneticUs || '',
            etymology: insights.etymology ?? null,
          },
        };
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    } finally {
      setEtymologyLoading(false);
    }
  }, [activeEndpoint, activeModel, docProvider, explainCard.data, explainCard.selectedText]);

  const handleJumpExplainCognate = useCallback(
    (cognateWord: string) => {
      if (!cognateWord) return;
      setExplainTrail((prev) => [
        ...prev.slice(-9),
        {
          selectedText: explainCard.selectedText,
          side: explainCard.side,
          sentenceId: explainCard.sentenceId,
          sentenceText: explainCard.sentenceText,
          pairedSentenceText: explainCard.pairedSentenceText,
          standaloneWord: explainCard.standaloneWord,
        },
      ]);
      void runDeepExplain({
        selectedText: cognateWord,
        side: 'source',
        sentenceId: explainCard.sentenceId,
        sentenceText: explainCard.sentenceText,
        pairedSentenceText: explainCard.pairedSentenceText,
        x: explainCard.x,
        y: explainCard.y,
        standaloneWord: true,
        keepPosition: true,
      });
    },
    [
      explainCard.pairedSentenceText,
      explainCard.selectedText,
      explainCard.sentenceId,
      explainCard.sentenceText,
      explainCard.side,
      explainCard.standaloneWord,
      explainCard.x,
      explainCard.y,
      runDeepExplain,
    ],
  );

  const handleBackExplainTrail = useCallback(() => {
    const prev = explainTrailRef.current;
    if (prev.length === 0) return;
    const target = prev[prev.length - 1];
    const next = prev.slice(0, -1);
    explainTrailRef.current = next;
    setExplainTrail(next);
    void runDeepExplain({
      ...target,
      x: explainCard.x,
      y: explainCard.y,
      keepPosition: true,
    });
  }, [explainCard.x, explainCard.y, runDeepExplain]);

  // Alt+ArrowLeft navigates back in cognate explain trail while card is open
  useEffect(() => {
    if (!explainCard.open || explainTrail.length === 0) return;
    const onAltBack = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleBackExplainTrail();
      }
    };
    window.addEventListener('keydown', onAltBack);
    return () => window.removeEventListener('keydown', onAltBack);
  }, [explainCard.open, explainTrail.length, handleBackExplainTrail]);

  // Handle selection inside either Left (source) or Right (target) column, or PDF right translation pane
  const handleSelectionMouseUp = useCallback(
    (overrideContainer?: HTMLElement | null) => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      const selectedText = sel.toString().trim();
      if (!selectedText || selectedText.length > 360) return;

      const container = overrideContainer ?? deckRef.current;
      const { ids, side } = getSelectedSentenceIds(sel, container);
      if (ids.length === 0 || !side) return;

      setActiveSids(ids);
      const primarySid = ids[0];

      // Smoothly ensure the opposite side counterpart sentence is visible (when in two-column deck)
      if (!overrideContainer) {
        const oppositeSide = side === 'source' ? 'target' : 'source';
        const oppositeEl = deckRef.current?.querySelector<HTMLElement>(
          `span[data-sid="${primarySid}"][data-side="${oppositeSide}"]`,
        );
        oppositeEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      const srcSentence = sentenceIndex.get(primarySid)?.text || '';
      const tgtSentence = translationsRef.current[primarySid] || '';

      setExplainTrail([]);
      void runDeepExplain({
        selectedText,
        side,
        sentenceId: primarySid,
        sentenceText: side === 'target' ? tgtSentence : srcSentence,
        pairedSentenceText: side === 'target' ? srcSentence : tgtSentence,
        x: rect.left + rect.width / 2,
        y: rect.bottom,
      });
    },
    [runDeepExplain, sentenceIndex],
  );

  const handleDeckMouseUp = useCallback(() => {
    handleSelectionMouseUp(null);
  }, [handleSelectionMouseUp]);

  const handleLeftPdfTextSelect = useCallback(
    (payload: {
      selectedText: string;
      paragraphId: string;
      sentenceId: string;
      sentenceText: string;
      pairedSentenceText: string;
      x: number;
      y: number;
    }) => {
      if (payload.sentenceId) {
        setActiveSids([payload.sentenceId]);
      }
      setExplainTrail([]);
      void runDeepExplain({
        selectedText: payload.selectedText,
        side: 'source',
        sentenceId: payload.sentenceId,
        sentenceText: payload.sentenceText,
        pairedSentenceText: payload.pairedSentenceText,
        x: payload.x,
        y: payload.y,
      });
    },
    [runDeepExplain],
  );

  const handleSentenceClick = useCallback((sid: string, side: 'source' | 'target') => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    setActiveSids([sid]);
    setSpotlightMap(null);
    const oppositeSide = side === 'source' ? 'target' : 'source';
    const oppositeEl = deckRef.current?.querySelector<HTMLElement>(
      `span[data-sid="${sid}"][data-side="${oppositeSide}"]`,
    );
    oppositeEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) void handleLoadFile(file);
    },
    [handleLoadFile],
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget === e.target) setIsDragging(false);
  }, []);

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  // Gentle 2° 3D tilt + spotlight ONLY on decorative empty dropzone; zero tilt once a document is open for reading
  const dropzoneSpotlight = useSpotlightPointer<HTMLDivElement>({ tiltDeg: 2.0 });

  const isPdfOriginalActive = Boolean(doc && doc.format === 'pdf' && pdfViewMode === 'original' && doc.sourceBuffer);
  const showSplitChrome = isPdfOriginalActive || prefs.layout === 'split';
  const isFullHeightDeck = Boolean((floatingMode || zenMode) && doc);
  const readerSurfaceStyle = useMemo<React.CSSProperties>(() => {
    const base: React.CSSProperties = {
      ['--reader-font-size' as string]: `${getReaderFontSizePx(prefs.fontSize)}px`,
      ['--reader-line-height' as string]: String(getReaderLineHeightVal(prefs.lineHeight)),
    };
    if (floatingMode && doc && !zenMode) {
      base.left = `${floatRect.x}px`;
      base.top = `${floatRect.y}px`;
      base.width = `${floatRect.width}px`;
      base.height = `${floatRect.height}px`;
    }
    return base;
  }, [doc, floatRect.height, floatRect.width, floatRect.x, floatRect.y, floatingMode, prefs.fontSize, prefs.lineHeight, zenMode]);

  return (
    <section
      id="reader"
      className={`scroll-mt-20 ${doc ? 'py-8 lg:py-10' : 'py-16 lg:py-20'} border-t border-slate-900/[0.06] dark:border-white/[0.08]`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="mx-auto max-w-[1220px] px-4 sm:px-6 lg:px-8">
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.txt,.md,.markdown,.mdx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleLoadFile(f);
            e.target.value = '';
          }}
        />

        {/* Hero Heading + URL Bar: Full when empty; Auto-collapsed once a document is loaded */}
        {!doc ? (
          <>
            <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
              <div>
                <h2 className="font-display text-2xl sm:text-[28px] font-semibold tracking-[-0.03em] text-slate-950 dark:text-white">
                  文档双语对照精读工作台
                </h2>
                <p className="mt-2 text-[14px] text-slate-600 dark:text-slate-300 max-w-2xl leading-relaxed">
                  拖入 PDF（原版页对照与扫描页 OCR）、Word (.docx 保留插图与表格)、Markdown / LaTeX 公式、TXT，或直接粘贴网页文章链接开启精读。
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="liquid-btn-glass px-3.5 py-2 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
                  载入演示文档
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="liquid-btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  导入 PDF / Word / MD
                </button>
              </div>
            </div>
            <DocumentUrlImportBar onLoadedArticle={handleLoadedWebArticle} disabled={parsing} />
          </>
        ) : urlImportOpen && !zenMode ? (
          <div className="mb-3">
            <DocumentUrlImportBar
              onLoadedArticle={(article) => {
                setUrlImportOpen(false);
                handleLoadedWebArticle(article);
              }}
              disabled={parsing}
            />
          </div>
        ) : null}

        {/* Main Bilingual Reader Deck (Embedded, Floating Window, or Zen Fullscreen Focus Mode) */}
        <div
          ref={readerPanelRef}
          data-reader-theme={doc ? prefs.theme : 'auto'}
          data-serif-source={String(prefs.serifSource)}
          onPointerMove={!doc ? dropzoneSpotlight.onPointerMove : undefined}
          onPointerLeave={!doc ? dropzoneSpotlight.onPointerLeave : undefined}
          style={readerSurfaceStyle}
          className={`${
            zenMode && doc
              ? 'reader-surface fixed inset-0 z-50 flex flex-col rounded-none'
              : floatingMode && doc
                ? 'reader-surface crystal-popover fixed z-40 flex flex-col max-w-[calc(100vw-20px)] max-h-[calc(100vh-20px)] rounded-[24px]'
                : doc
                  ? 'reader-surface crystal-panel relative rounded-[24px]'
                  : 'crystal-panel relative rounded-[26px]'
          } transition-shadow duration-200 overflow-hidden ${
            isDragging ? 'ring-2 ring-[#0071e3]/70 dark:ring-[#4ea5ff]/70' : ''
          }`}
        >
          {!doc && <SpotlightOverlay />}
          <BorderBeamOverlay active={isDragging || parsing} />

          {/* Full-deck Drag Overlay */}
          {isDragging && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-sky-500/12 dark:bg-sky-400/16 backdrop-blur-xl pointer-events-none">
              <div className="w-14 h-14 rounded-2xl bg-white/85 dark:bg-slate-900/85 border border-white/80 dark:border-white/20 flex items-center justify-center shadow-lg mb-3">
                <FileUp className="w-7 h-7 text-[#0071e3] dark:text-[#4ea5ff]" />
              </div>
              <p className="text-base font-semibold text-slate-900 dark:text-white">
                松开鼠标，立即解析并开启双语对照精读
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                纯本地解析 PDF · Word (.docx) · TXT / Markdown，零上传隐私泄露
              </p>
            </div>
          )}

          {!doc ? (
            /* Empty Dropzone */
            <div
              onClick={() => fileInputRef.current?.click()}
              className="p-10 sm:p-14 flex flex-col items-center justify-center text-center cursor-pointer group"
            >
              <div className="w-16 h-16 rounded-2xl liquid-well flex items-center justify-center mb-4 group-hover:scale-105 transition-transform">
                {parsing ? (
                  <Loader2 className="w-7 h-7 text-[#0071e3] dark:text-[#4ea5ff] animate-spin" />
                ) : (
                  <FileText className="w-7 h-7 text-[#0071e3] dark:text-[#4ea5ff]" />
                )}
              </div>
              <h3 className="text-[17px] font-semibold text-slate-900 dark:text-white">
                {parsing ? parseProgress || '正在解析文档…' : '将 PDF、Word (.docx)、Markdown 或 TXT 文件拖拽至此'}
              </h3>
              <p className="mt-2 text-[13px] text-slate-600 dark:text-slate-300 max-w-lg leading-relaxed">
                支持 PDF 原版页对照译文与扫描页 AI 识别、Word/网页插图与表格富媒体保留、Markdown/LaTeX 公式渲染，以及本地离线书架缓存。
              </p>
              {parseError && (
                <div className="mt-4 px-4 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-600 dark:text-rose-300">
                  {parseError}
                </div>
              )}
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>PDF 原版页对照与扫描页 OCR</span>
                <span aria-hidden="true">·</span>
                <span>网页与 Word 插图表格保留</span>
                <span aria-hidden="true">·</span>
                <span>MD / LaTeX 富文本双栏</span>
                <span aria-hidden="true">·</span>
                <span>离线 HTML 嵌图导出</span>
              </div>

              {/* Empty-state Recent Bookshelf: directly reopen saved documents without loading a sample first */}
              {savedDocs.length > 0 && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mt-8 w-full max-w-3xl pt-6 border-t border-slate-900/[0.07] dark:border-white/[0.09] text-left cursor-default"
                >
                  <div className="flex items-center justify-between mb-3 px-1">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                      <BookOpen className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
                      最近阅读 · 本地书架（{savedDocs.length}）
                    </span>
                    <span className="text-[11px] text-slate-400">点击继续上次阅读进度</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {savedDocs.slice(0, 6).map((item) => {
                      const doneCount = Object.keys(item.translations || {}).length;
                      return (
                        <div
                          key={item.docId}
                          onClick={() => void handleOpenSavedDoc(item.docId)}
                          className="group/shelf flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-slate-900/[0.07] dark:border-white/[0.09] bg-white/65 dark:bg-white/[0.04] hover:border-[#0071e3]/40 hover:bg-white/90 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-slate-900 dark:text-white truncate">
                              {item.fileName}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                              {item.paragraphs.length} 段 · 已译 {doneCount} / {item.sentenceCount || item.paragraphs.length} 句
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => void handleDeleteSavedDoc(item.docId, e)}
                            title="从书架移除"
                            aria-label={`从书架移除 ${item.fileName}`}
                            className="p-1 rounded-md text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 opacity-70 group-hover/shelf:opacity-100 shrink-0 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Loaded Bilingual Reader */
            <div className={isFullHeightDeck ? 'flex flex-col flex-1 min-h-0' : ''}>
              {/* Zen Mode Minimal Floating Exit Bar vs. Standard Single-Row 3-Zone Toolbar */}
              {zenMode ? (
                <div className="px-4 py-2 border-b border-[var(--reader-border)] flex items-center justify-between gap-2 bg-[var(--reader-toolbar-bg)] backdrop-blur-md shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setTocOpen((v) => !v)}
                      title="展开 / 收起文档目录 ([)"
                      className={`px-2 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                        tocOpen
                          ? 'bg-[#0071e3]/12 text-[#0071e3] dark:text-[#60aeff]'
                          : 'reader-muted-ink hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08]'
                      }`}
                    >
                      <ListTree className="w-3.5 h-3.5" />
                      <span>目录</span>
                    </button>
                    <span className="text-xs font-medium reader-heading-ink truncate max-w-[36vw]">
                      {doc.fileName}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 relative">
                    {progressPct >= 100 && !translateAllActive ? (
                      <span className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1 tabular-nums whitespace-nowrap select-none">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>已完成 100%</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleToggleTranslateAll}
                        className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-[#0071e3]/10 text-[#0071e3] dark:text-[#60aeff] hover:bg-[#0071e3]/18 inline-flex items-center gap-1 cursor-pointer tabular-nums whitespace-nowrap"
                      >
                        {translateAllActive ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                        <span>{translateAllActive ? `暂停 ${progressPct}%` : `翻译 ${progressPct}%`}</span>
                      </button>
                    )}
                    <div className="relative">
                      <button
                        type="button"
                        data-appearance-trigger="true"
                        onClick={() => setAppearanceOpen((v) => !v)}
                        title="排版与护眼主题 (Aa)"
                        className="px-2 py-1 rounded-lg text-xs font-semibold reader-muted-ink hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08] cursor-pointer"
                      >
                        Aa
                      </button>
                      <ReaderAppearancePopover
                        open={appearanceOpen}
                        onClose={() => setAppearanceOpen(false)}
                        prefs={prefs}
                        onChange={updatePrefs}
                        showPdfFilter={isPdfOriginalActive}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setZenMode(false)}
                      title="退出沉浸精读模式 (F / Esc)"
                      className="px-2.5 py-1 rounded-lg text-xs font-medium reader-heading-ink bg-slate-900/[0.06] dark:bg-white/[0.1] hover:bg-slate-900/[0.12] dark:hover:bg-white/[0.16] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Minimize2 className="w-3.5 h-3.5" />
                      <span>退出沉浸</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  onPointerDown={handleFloatDragStart}
                  title={floatingMode ? '按住拖动悬浮窗口位置' : undefined}
                  className={`px-3.5 sm:px-4 py-2.5 min-h-[54px] border-b border-[var(--reader-border)] flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 bg-[var(--reader-toolbar-bg)] backdrop-blur-md shrink-0 ${
                    floatingMode ? 'cursor-grab active:cursor-grabbing select-none' : ''
                  }`}
                >
                  {/* ZONE 1 (Left): TOC + Document Title + View Switcher */}
                  <div className="flex items-center gap-2 min-w-0 shrink">
                    <button
                      type="button"
                      onClick={() => setTocOpen((v) => !v)}
                      aria-expanded={tocOpen}
                      title={tocOpen ? '收起文档目录 ([)' : '展开文档目录 ([)'}
                      className={`px-2 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                        tocOpen
                          ? 'bg-[#0071e3]/12 text-[#0071e3] dark:text-[#60aeff] ring-1 ring-[#0071e3]/30'
                          : 'reader-muted-ink hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08]'
                      }`}
                    >
                      <ListTree className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">目录</span>
                    </button>

                    <div
                      className="flex items-center gap-1.5 min-w-0"
                      title={`${doc.fileName} · ${doc.paragraphs.length} 段 · ${doc.sentenceCount} 句 · ${formatSize(doc.fileSize)}${doc.format === 'pdf' ? ` · ${doc.pageCount} 页` : ''}`}
                    >
                      <FileText className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff] shrink-0" />
                      <span className="text-[13px] font-semibold reader-heading-ink truncate max-w-[140px] sm:max-w-[200px] lg:max-w-[230px]">
                        {doc.fileName}
                      </span>
                      <span className="text-[10.5px] font-medium uppercase tracking-wider reader-muted-ink shrink-0 hidden md:inline">
                        {doc.format}
                      </span>
                    </div>

                    {/* Compact Segmented View Switcher */}
                    <div
                      className="inline-flex items-center p-0.5 rounded-xl bg-slate-900/[0.05] dark:bg-white/[0.07] text-[11.5px] font-medium shrink-0"
                      role="group"
                      aria-label="切换阅读视图"
                    >
                      {doc.format === 'pdf' && doc.sourceBuffer && (
                        <button
                          type="button"
                          onClick={() => setPdfViewMode('original')}
                          title="左侧 PDF 原版页 + 右侧同步译文"
                          className={`px-2 py-1 rounded-[9px] inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                            isPdfOriginalActive
                              ? 'bg-[#0071e3] text-white shadow-xs'
                              : 'reader-muted-ink hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          <LayoutPanelLeft className="w-3 h-3" />
                          <span>原版页</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (doc.format === 'pdf') setPdfViewMode('bilingual');
                          updatePrefs({ layout: 'split' });
                        }}
                        title="左右双栏逐句对照"
                        className={`px-2 py-1 rounded-[9px] inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                          !isPdfOriginalActive && prefs.layout === 'split'
                            ? 'bg-[#0071e3] text-white shadow-xs'
                            : 'reader-muted-ink hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        <Columns2 className="w-3 h-3" />
                        <span>双栏</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (doc.format === 'pdf') setPdfViewMode('bilingual');
                          updatePrefs({ layout: 'interleaved' });
                        }}
                        title="上下交错段落精读（窄屏与半屏阅读友好）"
                        className={`px-2 py-1 rounded-[9px] inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                          !isPdfOriginalActive && prefs.layout === 'interleaved'
                            ? 'bg-[#0071e3] text-white shadow-xs'
                            : 'reader-muted-ink hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        <Rows3 className="w-3 h-3" />
                        <span>交错</span>
                      </button>
                    </div>
                  </div>

                  {/* ZONE 2 (Center): Document-Scoped Language Pair + Engine + Primary Translate CTA */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    <div
                      className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-xl bg-slate-900/[0.045] dark:bg-white/[0.07] text-xs font-medium reader-heading-ink whitespace-nowrap shrink-0"
                      role="group"
                      aria-label="当前文档源语言与目标语言"
                    >
                      <select
                        value={docSourceLang || 'auto'}
                        onChange={(e) => {
                          const nextSource = e.target.value as ExtensionConfig['sourceLang'];
                          const curSource = docSourceLang || 'auto';
                          const curTarget = docTargetLang || 'zh-CN';
                          setDocSourceLang(nextSource);
                          if (nextSource && nextSource !== 'auto' && nextSource === curTarget) {
                            const flippedTarget =
                              curSource !== 'auto' ? curSource : nextSource === 'zh-CN' ? 'en-US' : 'zh-CN';
                            setDocTargetLang(flippedTarget);
                          }
                        }}
                        aria-label="选择当前文档源语言"
                        className="bg-transparent px-1 py-0.5 rounded-md text-xs font-medium cursor-pointer focus:outline-none"
                      >
                        <option value="auto" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                          {doc?.detectedLang ? `自动(${getLanguageSpec(doc.detectedLang).shortLabel})` : '自动'}
                        </option>
                        {TARGET_LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                            {l.shortLabel}
                          </option>
                        ))}
                      </select>
                      <span
                        aria-hidden="true"
                        className="inline-flex items-center justify-center w-4 h-5 text-slate-400 dark:text-slate-500 shrink-0"
                      >
                        <ArrowRight className="w-3 h-3" />
                      </span>
                      <select
                        value={docTargetLang}
                        onChange={(e) => {
                          const nextTarget = e.target.value;
                          const curSource = docSourceLang || 'auto';
                          const curTarget = docTargetLang || 'zh-CN';
                          setDocTargetLang(nextTarget);
                          if (curSource !== 'auto' && curSource === nextTarget) {
                            setDocSourceLang(curTarget as ExtensionConfig['sourceLang']);
                          }
                        }}
                        aria-label="选择当前文档目标翻译语言"
                        className="bg-transparent px-1 py-0.5 rounded-md text-xs font-medium cursor-pointer focus:outline-none"
                      >
                        {TARGET_LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                            {l.shortLabel}
                          </option>
                        ))}
                      </select>
                    </div>

                    <select
                      value={docProvider}
                      onChange={(e) => setDocProvider(e.target.value as ProviderId)}
                      aria-label="选择当前文档翻译引擎"
                      title="仅切换当前文档翻译引擎，不影响顶部划词翻译设置"
                      className="px-2 py-1.5 rounded-xl bg-slate-900/[0.045] dark:bg-white/[0.07] text-xs font-medium reader-heading-ink cursor-pointer focus:outline-none max-w-[118px]"
                    >
                      <optgroup label="免配置免费（免 Key）">
                        <option value="bing" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">必应翻译</option>
                        <option value="google" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">Google 翻译</option>
                      </optgroup>
                      <optgroup label="AI 大模型与词典">
                        <option value="deepseek" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">DeepSeek</option>
                        <option value="youdao" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">有道翻译</option>
                        <option value="gemini" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">Gemini</option>
                        <option value="qwen" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">通义千问</option>
                        <option value="custom-openai" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">自定义聚合</option>
                      </optgroup>
                    </select>

                    {progressPct >= 100 && !translateAllActive ? (
                      <span
                        title="全文已全部翻译完成；如需重译可在右侧「⋯」菜单中选择重新翻译全文"
                        className="px-3 py-1.5 rounded-xl text-xs font-medium bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 inline-flex items-center gap-1.5 tabular-nums whitespace-nowrap shrink-0 select-none"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        已完成 100%
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleToggleTranslateAll}
                        className="liquid-btn-primary px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer tabular-nums whitespace-nowrap shrink-0"
                      >
                        {translateAllActive ? (
                          <>
                            <Pause className="w-3.5 h-3.5" />
                            暂停 {progressPct}%
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5" />
                            翻译全文 {progressPct}%
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {/* ZONE 3 (Right): Search + Aa Appearance + Export + More Overflow Menu */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="relative flex items-center">
                      <Search className="w-3.5 h-3.5 reader-muted-ink pointer-events-none absolute left-2.5" aria-hidden="true" />
                      <input
                        ref={searchInputRef}
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="检索 (/)"
                        aria-label="检索原文或译文内容"
                        className="pl-7 pr-6 py-1.5 rounded-xl bg-slate-900/[0.045] dark:bg-white/[0.07] text-xs reader-heading-ink placeholder:text-slate-400 w-28 focus:w-40 transition-[width] duration-200 focus:outline-none focus:ring-1 focus:ring-[#0071e3]/45"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          aria-label="清除搜索"
                          className="absolute right-1.5 reader-muted-ink hover:text-slate-800 dark:hover:text-white cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {/* Aa Typography & Theme Popover Trigger */}
                    <div className="relative">
                      <button
                        type="button"
                        data-appearance-trigger="true"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setBookshelfOpen(false);
                          setAppearanceOpen((v) => !v);
                        }}
                        aria-expanded={appearanceOpen}
                        title="阅读外观：纸张主题、字号、行距与排布"
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                          appearanceOpen
                            ? 'bg-[#0071e3]/12 text-[#0071e3] dark:text-[#60aeff] ring-1 ring-[#0071e3]/30'
                            : 'reader-heading-ink hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08]'
                        }`}
                      >
                        <Type className="w-3.5 h-3.5" />
                        <span>Aa</span>
                      </button>
                      <ReaderAppearancePopover
                        open={appearanceOpen}
                        onClose={() => setAppearanceOpen(false)}
                        prefs={prefs}
                        onChange={updatePrefs}
                        showPdfFilter={isPdfOriginalActive}
                      />
                    </div>

                    {/* Primary Export Trigger */}
                    <button
                      type="button"
                      onClick={() => setExportModalOpen(true)}
                      className="px-2.5 py-1.5 rounded-xl text-xs font-medium reader-heading-ink hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                      title="导出原格式保排版文档或离线 HTML / Markdown"
                    >
                      <Download className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
                      <span>导出</span>
                    </button>

                    {/* More ⋯ Overflow Menu */}
                    <div ref={moreMenuRef} className="relative">
                      <button
                        type="button"
                        onClick={() => {
                          setAppearanceOpen(false);
                          setBookshelfOpen(false);
                          setMoreMenuOpen((v) => !v);
                        }}
                        aria-expanded={moreMenuOpen}
                        aria-label="更多阅读工具"
                        title="更多工具：书架、导入、沉浸模式、隐私模式与快捷键"
                        className={`relative p-1.5 rounded-xl cursor-pointer transition-colors ${
                          moreMenuOpen
                            ? 'bg-[#0071e3]/12 text-[#0071e3] dark:text-[#60aeff]'
                            : 'reader-muted-ink hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08]'
                        }`}
                      >
                        <MoreHorizontal className="w-4 h-4" />
                        {privacyMode && (
                          <span
                            className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-emerald-500"
                            title="已开启隐私不落盘"
                          />
                        )}
                      </button>

                      {moreMenuOpen && (
                        <div className="absolute right-0 top-full mt-2 w-56 crystal-popover rounded-2xl p-1.5 z-50 shadow-2xl space-y-0.5 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              fileInputRef.current?.click();
                            }}
                            className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <FileUp className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
                              导入本地文档
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setUrlImportOpen((v) => !v);
                            }}
                            className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Globe className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
                              {urlImportOpen ? '收起网页抓取栏' : '抓取网页文章'}
                            </span>
                          </button>

                          {savedDocs.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setMoreMenuOpen(false);
                                setBookshelfOpen(true);
                              }}
                              className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2">
                                <BookOpen className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
                                历史书架
                              </span>
                              <span className="text-[10.5px] text-slate-400 tabular-nums">{savedDocs.length}</span>
                            </button>
                          )}

                          <div className="my-1 border-t border-slate-900/[0.06] dark:border-white/[0.08]" />

                          <button
                            type="button"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setZenMode(true);
                            }}
                            className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Maximize className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                              沉浸精读模式
                            </span>
                            <kbd className="text-[10px] font-mono text-slate-400">F</kbd>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setFloatingMode((v) => !v);
                            }}
                            className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              {floatingMode ? (
                                <Minimize2 className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
                              ) : (
                                <Maximize2 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                              )}
                              {floatingMode ? '还原嵌入页面' : '悬浮窗口'}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setPrivacyMode((v) => !v)}
                            className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <ShieldCheck
                                className={`w-3.5 h-3.5 ${
                                  privacyMode ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                                }`}
                              />
                              隐私不落盘
                            </span>
                            <span
                              className={`text-[10.5px] font-medium ${
                                privacyMode ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                              }`}
                            >
                              {privacyMode ? '已开启' : '关闭'}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleRetranslateAll()}
                            disabled={translateAllActive}
                            className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer disabled:opacity-45"
                          >
                            <span className="inline-flex items-center gap-2">
                              <RotateCcw className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                              重新翻译全文
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setShortcutsOpen(true);
                            }}
                            className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Keyboard className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                              快捷键速览
                            </span>
                            <kbd className="text-[10px] font-mono text-slate-400">?</kbd>
                          </button>

                          <div className="my-1 border-t border-slate-900/[0.06] dark:border-white/[0.08]" />

                          <button
                            type="button"
                            onClick={handleCloseDocument}
                            className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between text-rose-600 dark:text-rose-400 hover:bg-rose-500/[0.08] cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <X className="w-3.5 h-3.5" />
                              关闭当前文档
                            </span>
                          </button>
                        </div>
                      )}

                      {/* History Bookshelf Popover (opened from More menu) */}
                      {bookshelfOpen && savedDocs.length > 0 && (
                        <div
                          ref={bookshelfWrapRef}
                          className="absolute right-0 top-full mt-2 w-72 max-h-80 overflow-y-auto crystal-popover rounded-2xl p-2 z-50 shadow-2xl space-y-1"
                        >
                          <div className="px-2 py-1 flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            <span>历史书架（共 {savedDocs.length} 份）</span>
                            <button
                              type="button"
                              onClick={() => setBookshelfOpen(false)}
                              className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          {savedDocs.map((item) => (
                            <div
                              key={item.docId}
                              onClick={() => void handleOpenSavedDoc(item.docId)}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-slate-900 dark:text-white truncate">
                                  {item.fileName}
                                </div>
                                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                                  {item.paragraphs.length} 段 · 已译 {Object.keys(item.translations || {}).length} 句
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => void handleDeleteSavedDoc(item.docId, e)}
                                className="p-1 text-slate-400 hover:text-rose-500 shrink-0 cursor-pointer"
                                title="从历史书架移除"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Direct Close Document Button */}
                    <button
                      type="button"
                      onClick={handleCloseDocument}
                      title="关闭当前文档，返回导入页与本地书架"
                      aria-label="关闭当前文档"
                      className="p-1.5 rounded-xl reader-muted-ink hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/[0.08] cursor-pointer transition-colors shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}

              {/* Reading Scroll Progress Hairline (separated from Translation % on Translate CTA) */}
              <div
                className="h-[2px] w-full shrink-0 bg-slate-900/[0.04] dark:bg-white/[0.05] overflow-hidden"
                title={`阅读进度 ${scrollProgressPct}% · 翻译进度 ${progressPct}%`}
              >
                <div
                  className="h-full bg-gradient-to-r from-[#0071e3] via-[#38bdf8] to-[#6366f1] transition-[width] duration-200"
                  style={{ width: `${scrollProgressPct}%` }}
                />
              </div>

              {/* Web Source & Hybrid Scanned PDF OCR Assist Bars */}
              <DocumentAssistBars
                sourceUrl={doc.sourceUrl}
                scannedPages={doc.scannedPages}
                ocrAppliedPages={doc.ocrAppliedPages}
                ocrRunning={ocrRunning}
                ocrProgressText={ocrProgressText}
                ocrError={ocrError}
                onRunOcrPages={(pages) => void handleRunOcrPages(pages)}
                onCancelOcr={handleCancelOcr}
              />

              {(autoFallbackNote || batchError) && (
                <div className="px-5 py-2 shrink-0 border-b border-[var(--reader-border)] flex flex-wrap items-center justify-between gap-2 text-xs bg-sky-500/[0.05] dark:bg-sky-400/[0.08]">
                  <span className={batchError ? 'text-rose-600 dark:text-rose-300' : 'reader-muted-ink'}>
                    {batchError || autoFallbackNote}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setBatchError(null);
                      setAutoFallbackNote(null);
                    }}
                    className="reader-muted-ink hover:text-slate-700 dark:hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Split / Interleaved Body Wrapper */}
              <div
                ref={readerBodyWrapRef}
                style={{ ['--doc-split-left' as string]: `${splitPct}%` }}
                className={`relative ${isFullHeightDeck ? 'flex flex-col flex-1 min-h-0' : ''}`}
              >
                {/* Draggable Center Column Split Handle (only in split / PDF original views) */}
                {showSplitChrome && (
                  <div
                    onPointerDown={handleSplitPointerDown}
                    onDoubleClick={() => {
                      setSplitPct(50);
                      try {
                        window.localStorage.setItem('lumina_reader_split_v1', '50');
                      } catch {
                        // ignore
                      }
                    }}
                    style={{ left: 'var(--doc-split-left, 50%)' }}
                    title="左右拖动调整栏宽比例（双击还原 50/50）"
                    className="hidden lg:block absolute top-0 bottom-0 -ml-1.5 w-3 z-20 cursor-col-resize group"
                  >
                    <div className="mx-auto w-[2px] h-full bg-transparent group-hover:bg-[#0071e3]/60 dark:group-hover:bg-[#4ea5ff]/70 transition-colors" />
                  </div>
                )}

                {/* Minimal Column Header Bar (only shown in Split / PDF Original mode) */}
                {showSplitChrome && !zenMode && (
                  <div className="hidden lg:grid doc-split-grid shrink-0 border-b border-[var(--reader-border)] text-[11px] font-medium reader-muted-ink bg-[var(--reader-toolbar-bg)]">
                    <div className="px-6 py-2 border-r border-[var(--reader-border)] flex items-center justify-between">
                      <span>{isPdfOriginalActive ? 'PDF 原版页' : '原文'}</span>
                      <span className="opacity-75">{getLanguageSpec(doc.detectedLang).label}</span>
                    </div>
                    <div className="px-6 py-2 flex items-center justify-between">
                      <span>译文</span>
                      <span className="opacity-75">{getLanguageSpec(docTargetLang).label}</span>
                    </div>
                  </div>
                )}

                {/* Collapsible Left TOC Drawer (with chapter filter + per-chapter translation progress) */}
                <ReaderTocDrawer
                  open={tocOpen}
                  onClose={() => setTocOpen(false)}
                  items={tocItems}
                  translatedTitles={tocTranslatedTitles}
                  activeItemId={activeTocId}
                  sectionProgress={tocSectionProgress}
                  onSelectItem={handleSelectTocItem}
                  docTitle={doc.fileName}
                />

                {isPdfOriginalActive ? (
                  <PdfOriginalSplitView
                    doc={doc}
                    filteredParagraphs={filteredParagraphs}
                    searchQuery={deferredSearchQuery}
                    translations={translations}
                    editedOriginals={editedOriginals}
                    translatingPids={translatingPids}
                    activeSidSet={activeSidSet}
                    spotlight={spotlightMap}
                    floatingMode={isFullHeightDeck}
                    embedHeight={embedHeight}
                    ocrRunning={ocrRunning}
                    ocrRunningPage={ocrRunningPage}
                    pdfEyeFilter={prefs.pdfEyeFilter}
                    onCyclePdfEyeFilter={handleCyclePdfEyeFilter}
                    allowDoubleClickEdit={prefs.dblClickEdit}
                    editingRequest={editingRequest}
                    externalJumpTarget={pdfJumpTarget}
                    onPdfOutlineLoaded={setPdfOutlineItems}
                    onCurrentPageChange={handlePdfCurrentPageChange}
                    onSentenceClick={handleSentenceClick}
                    onEditTranslation={handleEditTranslation}
                    onRestoreTranslation={handleRestoreTranslation}
                    onRetranslateParagraph={handleRetranslateParagraph}
                    onPrioritizeParagraph={handlePrioritizeParagraph}
                    onSpeakParagraph={handleSpeakParagraph}
                    onRequestEditSentence={handleRequestEditSentence}
                    onRightPaneMouseUp={handleSelectionMouseUp}
                    onLeftPdfTextSelect={handleLeftPdfTextSelect}
                    onRunOcrSinglePage={(pageNum) => void handleRunOcrPages([pageNum], { forceRefresh: true })}
                    registerRow={registerRow}
                  />
                ) : (
                  /* Synchronized Bilingual / Interleaved / Single-Column Reading Deck */
                  <div
                    ref={deckRef}
                    onScroll={handleDeckScroll}
                    onMouseOver={handleDeckMouseOver}
                    onMouseLeave={clearHoverHighlight}
                    onMouseUp={handleDeckMouseUp}
                    onClick={(e) => {
                      const t = e.target as HTMLElement | null;
                      if (
                        t &&
                        !t.closest('span[data-sid], button, a, input, textarea, select, [contenteditable="true"]') &&
                        window.getSelection()?.isCollapsed !== false
                      ) {
                        setActiveSids([]);
                        setSpotlightMap(null);
                      }
                    }}
                    style={isFullHeightDeck ? undefined : { maxHeight: `${embedHeight}px` }}
                    className={`crystal-scroll ${
                      isFullHeightDeck ? 'flex-1 min-h-0' : ''
                    } overflow-y-auto py-1.5`}
                  >
                    {filteredParagraphs.length === 0 ? (
                      <div className="py-12 text-center text-sm reader-muted-ink">
                        未找到包含「{searchQuery}」的原文或译文段落
                      </div>
                    ) : (
                      <>
                        {renderedParagraphs.map((para, pIdx) => {
                          const prevPage = pIdx > 0 ? renderedParagraphs[pIdx - 1].pageNumber : undefined;
                          const showPageDivider = Boolean(
                            doc.format === 'pdf' && para.pageNumber && para.pageNumber !== prevPage,
                          );
                          const paraTranslationsKey = para.sentences
                            .map((s) => translations[s.id] || '')
                            .join('\u0001');

                          return (
                            <ParagraphRow
                              key={para.id}
                              para={para}
                              layout={prefs.layout}
                              richMarkdown={Boolean(doc.richMarkdown)}
                              sourceUrl={doc.sourceUrl}
                              showPageDivider={showPageDivider}
                              isTranslating={translatingPids.has(para.id)}
                              paraTranslationsKey={paraTranslationsKey}
                              translations={translations}
                              editedOriginals={editedOriginals}
                              activeSidSet={activeSidSet}
                              spotlight={spotlightMap}
                              searchQuery={deferredSearchQuery}
                              allowDoubleClickEdit={prefs.dblClickEdit}
                              editingRequest={editingRequest}
                              onSentenceClick={handleSentenceClick}
                              onEditTranslation={handleEditTranslation}
                              onRestoreTranslation={handleRestoreTranslation}
                              onRetranslateParagraph={handleRetranslateParagraph}
                              onPrioritizeParagraph={handlePrioritizeParagraph}
                              onSpeakParagraph={handleSpeakParagraph}
                              onRequestEditSentence={handleRequestEditSentence}
                              onOpenImageLightbox={setLightboxImage}
                              onRunOcrSinglePage={(pageNum) => void handleRunOcrPages([pageNum], { forceRefresh: true })}
                              ocrRunning={ocrRunning}
                              registerRow={registerRow}
                            />
                          );
                        })}
                        {hasMoreParagraphs && (
                          <div
                            ref={loadMoreSentinelRef}
                            className="py-5 flex items-center justify-center"
                          >
                            <button
                              type="button"
                              onClick={() => setVisibleParaLimit(filteredParagraphs.length)}
                              className="liquid-btn-glass px-4 py-1.5 rounded-xl text-xs reader-muted-ink hover:text-slate-900 dark:hover:text-white cursor-pointer"
                            >
                              继续下滑自动加载 · 或点此展开全部剩余 {filteredParagraphs.length - renderedParagraphs.length} 段
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* Transient Optical Dimension / Split Ratio HUD */}
                <div
                  ref={readerHudRef}
                  aria-hidden="true"
                  style={{ opacity: 0 }}
                  className="crystal-hud pointer-events-none absolute right-4 bottom-4 z-30 rounded-lg px-2.5 py-1 text-[11px] font-mono transition-opacity duration-150"
                />
              </div>

              {/* Embedded Mode Bottom Height Resize Strip */}
              {!isFullHeightDeck && (
                <div
                  onPointerDown={handleEmbedHeightResize}
                  onDoubleClick={() => {
                    setEmbedHeight(680);
                    if (deckRef.current) {
                      deckRef.current.style.height = '';
                      deckRef.current.style.maxHeight = '680px';
                    }
                    try {
                      window.localStorage.setItem('lumina_reader_height_v1', '680');
                    } catch {
                      // ignore
                    }
                  }}
                  title="上下拖动调整阅读器高度（双击还原默认高度）"
                  className="h-3 w-full cursor-ns-resize flex items-center justify-center border-t border-[var(--reader-border)] bg-[var(--reader-toolbar-bg)] hover:bg-sky-500/10 transition-colors"
                >
                  <span className="w-10 h-1 rounded-full bg-slate-400/50 dark:bg-white/25" />
                </div>
              )}
            </div>
          )}

          {/* Floating Mode Edge & Corner Resize Handles */}
          {floatingMode && !zenMode && doc && (
            <>
              <div onPointerDown={handleFloatResizeStart('e')} title="拖动调整窗口宽度" className="absolute top-4 bottom-4 right-0 w-1.5 z-30 cursor-ew-resize" />
              <div onPointerDown={handleFloatResizeStart('w')} title="拖动调整窗口宽度" className="absolute top-4 bottom-4 left-0 w-1.5 z-30 cursor-ew-resize" />
              <div onPointerDown={handleFloatResizeStart('s')} title="拖动调整窗口高度" className="absolute left-4 right-4 bottom-0 h-1.5 z-30 cursor-ns-resize" />
              <div onPointerDown={handleFloatResizeStart('sw')} title="拖动调整窗口大小" className="absolute left-0 bottom-0 w-4 h-4 z-30 cursor-nesw-resize" />
              <div
                onPointerDown={handleFloatResizeStart('se')}
                onDoubleClick={() => {
                  const w = Math.min(1080, window.innerWidth - 96);
                  const h = Math.min(720, window.innerHeight - 120);
                  const reset = { x: Math.max(20, Math.round((window.innerWidth - w) / 2)), y: 74, width: w, height: h };
                  setFloatRect(reset);
                  try {
                    window.localStorage.setItem('lumina_reader_float_v1', JSON.stringify(reset));
                  } catch {
                    // ignore
                  }
                }}
                title="拖动调整窗口大小（双击还原默认尺寸）"
                className="absolute right-0 bottom-0 w-4 h-4 z-30 cursor-nwse-resize"
              />
            </>
          )}
        </div>
      </div>

      {/* Keyboard Shortcuts Reference Modal */}
      <ReaderShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {/* Floating Deep-Explain & TTS Card (Movable & Resizable) */}
      <ReaderExplainCard
        explainCard={explainCard}
        explainCardRef={explainCardRef}
        explainSize={explainSize}
        explainTrail={explainTrail}
        targetLang={docTargetLang}
        detectedLang={doc?.detectedLang || 'en-US'}
        speakingKey={speakingKey}
        onSpeakText={onSpeakText}
        readerExplainVocabCandidate={readerExplainVocabCandidate}
        wordbooks={wordbooks}
        sortedReaderWordbooks={sortedReaderWordbooks}
        defaultTargetBookId={defaultTargetBookId}
        defaultTargetBookName={defaultTargetBookName}
        isExplainWordSaved={isExplainWordSaved}
        vocabSavedIds={vocabSavedIds}
        readerBookMenuOpen={readerBookMenuOpen}
        readerBookMenuRef={readerBookMenuRef}
        onSetReaderBookMenuOpen={setReaderBookMenuOpen}
        onToggleVocabEntry={onToggleVocabEntry}
        onReaderBookToggle={handleReaderBookToggle}
        onSetDefaultFavoriteBook={onSetDefaultFavoriteBook}
        onInspectInDict={onInspectInDict}
        etymologyExpanded={etymologyExpanded}
        etymologyLoading={etymologyLoading}
        onToggleExplainEtymology={handleToggleExplainEtymology}
        onJumpExplainCognate={handleJumpExplainCognate}
        onBackExplainTrail={handleBackExplainTrail}
        onClose={() => {
          setExplainTrail([]);
          setExplainCard((prev) => ({ ...prev, open: false }));
        }}
        onHeaderPointerDown={handleExplainHeaderPointerDown}
        onResizeStart={handleExplainResizeStart}
        onResetExplainSize={resetExplainSize}
      />
      {doc && (
        <OfflineExportModal
          open={exportModalOpen}
          onClose={() => setExportModalOpen(false)}
          doc={doc}
          translations={translations}
          translatedCount={translatedCount}
          privacyMode={privacyMode}
          onTogglePrivacyMode={() => setPrivacyMode((v) => !v)}
        />
      )}

      {/* Rich-Media Image Lightbox Modal */}
      {lightboxImage && (() => {
        const captionText = (lightboxImage.caption || lightboxImage.alt || '').trim();
        const showCaption = Boolean(captionText && captionText !== '文档插图' && captionText !== '原图预览');
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="原图预览"
            data-lumina-modal="1"
            onClick={() => setLightboxImage(null)}
            className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative max-w-[92vw] max-h-[90vh] flex flex-col items-center gap-3"
            >
              <div className="flex items-center justify-between w-full gap-4 text-white/90 text-xs">
                <span className="font-medium whitespace-nowrap">原图预览</span>
                <div className="flex items-center gap-2 shrink-0">
                  {lightboxImage.originalUrl && (
                    <a
                      href={lightboxImage.originalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white inline-flex items-center gap-1 transition-colors"
                    >
                      <span>打开原图</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setLightboxImage(null)}
                    aria-label="关闭大图预览"
                    className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white cursor-pointer transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <img
                src={lightboxImage.src}
                alt={lightboxImage.alt}
                className={`max-w-[90vw] ${showCaption ? 'max-h-[72vh]' : 'max-h-[80vh]'} object-contain rounded-xl bg-white/95 shadow-2xl`}
              />
              {showCaption && (
                <p className="max-w-[min(86vw,760px)] max-h-[14vh] overflow-y-auto px-2 text-center text-[13px] leading-relaxed text-white/90 break-words select-text">
                  {captionText}
                </p>
              )}
            </div>
          </div>
        );
      })()}
    </section>
  );
});
