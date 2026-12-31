import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import { SelectionStage } from './components/SelectionStage';
import { CrystalPopover, type PopoverAnchor } from './components/CrystalPopover';
import { ElasticPillIndicator, useElasticPill } from './components/GlassMotionPrimitives';

async function importWithRetry<T>(importer: () => Promise<T>, retries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await importer();
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((resolve) => window.setTimeout(resolve, 350 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

class LazySectionErrorBoundary extends Component<
  { sectionId: string; children: ReactNode },
  { hasError: boolean; retryKey: number }
> {
  state = { hasError: false, retryKey: 0 };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    // Handled gracefully by inline retry fallback
  }

  render() {
    if (this.state.hasError) {
      return (
        <section
          id={this.props.sectionId}
          className="scroll-mt-20 py-16 border-t border-slate-900/[0.06] dark:border-white/[0.08]"
        >
          <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
            <div className="crystal-panel rounded-[24px] p-6 flex flex-wrap items-center justify-between gap-4">
              <div className="text-sm text-slate-600 dark:text-slate-300">
                该模块加载时遇到短暂网络波动，点击重试即可恢复。
              </div>
              <button
                type="button"
                onClick={() => this.setState((s) => ({ hasError: false, retryKey: s.retryKey + 1 }))}
                className="px-4 py-2 rounded-xl text-xs font-medium bg-[#0071e3] text-white hover:bg-[#0062c4] transition-colors cursor-pointer"
              >
                重新加载模块
              </button>
            </div>
          </div>
        </section>
      );
    }
    return <div key={this.state.retryKey}>{this.props.children}</div>;
  }
}

const preloadDocumentReader = () => importWithRetry(() => import('./components/DocumentReader'));
const preloadVocabStudio = () => importWithRetry(() => import('./components/VocabStudio'));
const preloadConfigStudio = () => importWithRetry(() => import('./components/ConfigStudio'));
const preloadExtensionInspector = () => importWithRetry(() => import('./components/ExtensionInspector'));

const DocumentReader = lazy(() =>
  preloadDocumentReader().then((m) => ({ default: m.DocumentReader })),
);
const VocabStudio = lazy(() =>
  preloadVocabStudio().then((m) => ({ default: m.VocabStudio })),
);
const ConfigStudio = lazy(() =>
  preloadConfigStudio().then((m) => ({ default: m.ConfigStudio })),
);
const ExtensionInspector = lazy(() =>
  preloadExtensionInspector().then((m) => ({ default: m.ExtensionInspector })),
);
import {
  DEFAULT_ENDPOINTS,
  MODEL_OPTIONS,
  type ProviderId,
  type ServerCapabilities,
  type TranslationResult,
  type WordInsightsResult,
} from './types';
import { useExtensionConfig } from './hooks/useExtensionConfig';
import { useExtensionDownloads } from './hooks/useExtensionDownloads';
import { useTtsPlayer } from './hooks/useTtsPlayer';
import { useVocabWorkbenchState } from './hooks/useVocabWorkbenchState';
import {
  detectTextLanguage,
  normalizeSourceLang,
  normalizeTargetLang,
  type SourceLangCode,
} from './shared/languages/index';
import { LUMINA_VERSION } from './shared/version';
import {
  extractLookupEnglishPhrase,
  extractTranslatedEnglishWord,
  isWordEtymologyEligible,
  loadEtymologyExpandedPref,
  saveEtymologyExpandedPref,
  subscribeEtymologyExpandedPref,
} from './lib/wordLookup';
import {
  createLookupHistory,
  getLookupHistoryMeta,
  pushLookupHistory,
  stepLookupHistory,
  updateLookupHistorySnapshot,
  type LookupHistoryState,
} from './shared/lookupHistory';
import {
  getDictUserOverlay,
  upsertDictUserOverlay,
} from './shared/db/luminaDb';
import {
  getStudioRecentLookupCount,
  hasCjk,
  isVocabEligible,
  normalizeVocabKey,
  recordStudioLookupHistory,
} from './lib/vocab';

const MAX_CLIENT_TRANSLATE_CACHE = 120;
const MAX_CLIENT_INSIGHTS_CACHE = 180;

interface ClientTranslateCacheEntry {
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  model: string;
}

export default function App() {
  const {
    config,
    setConfig,
    providerOrder,
    isDark,
    handleConfigChange,
    handleToggleDark,
  } = useExtensionConfig();
  const [activeNav, setActiveNav] = useState<'playground' | 'reader' | 'vocab' | 'studio' | 'source'>('playground');
  const navTrackRef = useRef<HTMLElement | null>(null);
  const navPillRef = useElasticPill(navTrackRef, activeNav);
  const [capabilities, setCapabilities] = useState<ServerCapabilities | null>(null);
  const selectionMetaRef = useRef<{ contextSentence?: string; sourceTitle?: string }>({});

  const {
    downloading,
    downloadingSkills,
    downloadToast,
    showDownloadToast,
    handleDownloadExtension,
    handleDownloadSkillsKit,
    downloadSqliteFile,
  } = useExtensionDownloads({ config, isDark });

  // Popover state
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverOpenRef = useRef(false);
  const [popoverAnchor, setPopoverAnchor] = useState<PopoverAnchor>({ x: 120, y: 200 });
  const [pinned, setPinned] = useState(false);
  const [sourceText, setSourceText] = useState('');
  const [translatedText, setTranslatedText] = useState('');
  const [sourceLang, setSourceLang] = useState('en-US');
  const [targetLang, setTargetLang] = useState('zh-CN');
  const [activePopoverProvider, setActivePopoverProvider] = useState<ProviderId>(config.provider);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [missingEnvProvider, setMissingEnvProvider] = useState<ProviderId | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<TranslationResult[]>([]);

  // Request concurrency guards + 120-entry true-LRU translation cache (0ms repeat hits)
  const translateAbortRef = useRef<AbortController | null>(null);
  const translateSeqRef = useRef<number>(0);
  const clientTranslateCache = useRef<Map<string, ClientTranslateCacheEntry>>(new Map());

  // Single-word dual phonetics + persisted zero-token collapsible etymology + browser-style lookup history
  const [wordInsights, setWordInsights] = useState<WordInsightsResult | null>(null);
  const [etymologyExpanded, setEtymologyExpanded] = useState<boolean>(() => loadEtymologyExpandedPref());
  const etymologyExpandedRef = useRef<boolean>(etymologyExpanded);
  const [etymologyLoading, setEtymologyLoading] = useState(false);
  interface PopoverHistorySnapshot {
    sourceText: string;
    translatedText: string;
    sourceLang: string;
    targetLang: string;
    provider: ProviderId;
    fallbackNotice: string | null;
    wordInsights: WordInsightsResult | null;
  }
  const [lookupHistory, setLookupHistory] = useState<LookupHistoryState<PopoverHistorySnapshot>>(() =>
    createLookupHistory<PopoverHistorySnapshot>(25),
  );
  const lookupHistoryRef = useRef<LookupHistoryState<PopoverHistorySnapshot>>(lookupHistory);
  const sourceTextRef = useRef<string>(sourceText);
  const insightsAbortRef = useRef<AbortController | null>(null);
  const insightsSeqRef = useRef<number>(0);
  const clientInsightsCache = useRef<Map<string, WordInsightsResult>>(new Map());

  const getModelForProvider = useCallback(
    (provider: ProviderId) => {
      if (provider === 'gemini') return config.geminiModel;
      if (provider === 'deepseek') return config.deepseekModel;
      if (provider === 'qwen') return config.qwenModel;
      if (provider === 'custom-openai') return config.customOpenAiModel;
      if (provider === 'bing') return 'bing-web-free';
      if (provider === 'google') return 'google-gtx-free';
      return config.youdaoDomain;
    },
    [config.customOpenAiModel, config.geminiModel, config.deepseekModel, config.qwenModel, config.youdaoDomain],
  );

  const getEndpointForProvider = useCallback(
    (provider: ProviderId) => {
      if (provider === 'gemini') return config.geminiEndpoint;
      if (provider === 'deepseek') return config.deepseekEndpoint;
      if (provider === 'qwen') return config.qwenEndpoint;
      if (provider === 'custom-openai') return config.customOpenAiEndpoint;
      if (provider === 'bing') return DEFAULT_ENDPOINTS.bing;
      if (provider === 'google') return DEFAULT_ENDPOINTS.google;
      return config.youdaoEndpoint;
    },
    [config.customOpenAiEndpoint, config.geminiEndpoint, config.deepseekEndpoint, config.qwenEndpoint, config.youdaoEndpoint],
  );

  const {
    speakingRole,
    speakingRoleRef,
    loadingAudioRole,
    speakingAccent,
    loadingAccent,
    speakingHistoryKey,
    auditioningLang,
    ttsEngineLabel,
    stopAudio,
    playTtsAudio,
    handleSpeakHistory,
    handleSpeakVocab,
    fetchTtsAudioBytes,
    handleAuditionVoice,
  } = useTtsPlayer({ config, capabilities });

  const {
    vocabEntries,
    setVocabEntries,
    vocabHighlightEnabled,
    setVocabHighlightEnabled,
    currentHotLookupCount,
    setCurrentHotLookupCount,
    wordbooks,
    sqliteMeta,
    vocabPrefs,
    defaultFavoriteBookId,
    activeBookEntries,
    activeBookChapters,
    activeBookCefrCounts,
    activeBookFeatureCounts,
    activeBookPagination,
    loadingBook,
    vocabDemotedWord,
    setVocabDemotedWord,
    externalLookupRequest,
    currentVocabEntry,
    vocabSavedIds,
    handleUpdateVocabPrefs,
    handleToggleSectionFold,
    handleSetAllSectionsFold,
    handleBookQueryChange,
    recordReadingLookupHit,
    handleToggleCurrentVocabInBook,
    handleToggleCurrentVocab,
    handleToggleVocabFromReader,
    handleInspectWordInDict,
    handleSelectWordbook,
    handleSetDefaultFavoriteBook,
    handleSetDefaultFavoriteBookWithToast,
    handleCreateWordbook,
    handleUpdateWordbook,
    handleDeleteWordbook,
    handleResetBookProgress,
    handleGradeBookWord,
    handleSetBookWordStatus,
    handleMarkFavMastered,
    handleUpdateBookWordTags,
    handleUpdateBookWordNote,
    handleDeleteBookWord,
    handleCopyOrMoveWord,
    handleAddDictWordToBook,
    handleImportBookContent,
  } = useVocabWorkbenchState({
    config,
    sourceText,
    translatedText,
    wordInsights,
    setWordInsights,
    selectionMetaRef,
    clientInsightsCache,
    getModelForProvider,
    getEndpointForProvider,
    showDownloadToast,
    setPopoverOpen,
  });

  useEffect(() => {
    lookupHistoryRef.current = lookupHistory;
  }, [lookupHistory]);

  useEffect(() => {
    sourceTextRef.current = sourceText;
  }, [sourceText]);

  const commitLookupHistoryPush = useCallback((text: string, snapshot: PopoverHistorySnapshot) => {
    const next = pushLookupHistory(lookupHistoryRef.current, text, snapshot);
    lookupHistoryRef.current = next;
    setLookupHistory(next);
  }, []);

  const patchActiveLookupHistory = useCallback(
    (text: string, updater: (prev: PopoverHistorySnapshot) => PopoverHistorySnapshot) => {
      const next = updateLookupHistorySnapshot(lookupHistoryRef.current, text, updater);
      if (next !== lookupHistoryRef.current) {
        lookupHistoryRef.current = next;
        setLookupHistory(next);
      }
    },
    [],
  );

  useEffect(() => {
    etymologyExpandedRef.current = etymologyExpanded;
  }, [etymologyExpanded]);

  useEffect(() => {
    return subscribeEtymologyExpandedPref((next) => {
      etymologyExpandedRef.current = next;
      setEtymologyExpanded(next);
    });
  }, []);

  useEffect(() => {
    popoverOpenRef.current = popoverOpen;
  }, [popoverOpen]);



  // Idle prefetch lower lazy sections so scrolling feels instantaneous with zero skeleton flash
  useEffect(() => {
    const prefetch = () => {
      preloadDocumentReader().catch(() => {});
      preloadConfigStudio().catch(() => {});
      preloadExtensionInspector().catch(() => {});
    };
    const ric = typeof window !== 'undefined' ? window.requestIdleCallback : undefined;
    const cic = typeof window !== 'undefined' ? window.cancelIdleCallback : undefined;
    if (typeof ric === 'function' && typeof cic === 'function') {
      const id = ric(prefetch, { timeout: 1400 });
      return () => cic(id);
    }
    const timer = globalThis.setTimeout(prefetch, 600);
    return () => globalThis.clearTimeout(timer);
  }, []);

  // Zero-layout-thrash IntersectionObserver scroll-spy for header navigation (auto-binds lazy sections as they mount)
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const ids: Array<'playground' | 'reader' | 'vocab' | 'studio' | 'source'> = [
      'playground',
      'reader',
      'vocab',
      'studio',
      'source',
    ];
    const observed = new Set<HTMLElement>();
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target?.id) {
          setActiveNav(visible[0].target.id as 'playground' | 'reader' | 'vocab' | 'studio' | 'source');
        }
      },
      { rootMargin: '-25% 0px -55% 0px', threshold: [0.05, 0.25, 0.5] },
    );

    const bindSections = () => {
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && !observed.has(el)) {
          observed.add(el);
          observer.observe(el);
        }
      }
      return observed.size === ids.length;
    };

    const allBound = bindSections();
    let mo: MutationObserver | null = null;
    if (!allBound && typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(() => {
        if (bindSections() && mo) {
          mo.disconnect();
          mo = null;
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
    return () => {
      observer.disconnect();
      mo?.disconnect();
    };
  }, []);

  // Fetch server capabilities ONCE on mount (fixes redundant network fetches on TTS switches)
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/capabilities', { signal: controller.signal })
      .then((r) => r.json())
      .then((data: ServerCapabilities) => {
        setCapabilities(data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    return () => {
      translateAbortRef.current?.abort();
      insightsAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && popoverOpenRef.current) {
        setPopoverOpen(false);
        stopAudio();
      }
    };
    const handleMouseDown = () => {
      if (popoverOpenRef.current && !pinned) {
        setPopoverOpen(false);
        stopAudio();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handleMouseDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handleMouseDown);
    };
  }, [pinned, stopAudio]);



  const fetchWordInsightsForPopover = useCallback(
    async (rawText: string, includeEtymology: boolean, chosenProvider: ProviderId) => {
      insightsAbortRef.current?.abort();
      const seq = ++insightsSeqRef.current;
      const lookupWord = extractLookupEnglishPhrase(rawText);
      if (!lookupWord) {
        setWordInsights(null);
        setEtymologyLoading(false);
        return;
      }

      const key = lookupWord.toLowerCase();
      const cached = clientInsightsCache.current.get(key);
      if (cached && (!includeEtymology || !cached.etymologyEligible || cached.etymology !== null)) {
        clientInsightsCache.current.delete(key);
        clientInsightsCache.current.set(key, cached);
        setWordInsights(cached);
        patchActiveLookupHistory(sourceTextRef.current, (prev) => ({ ...prev, wordInsights: cached }));
        setEtymologyLoading(false);
        return;
      }

      if (cached) {
        // Keep phonetics visible immediately while lazily loading etymology on expand
        setWordInsights(cached);
      } else {
        setWordInsights({
          word: lookupWord,
          phoneticUk: '',
          phoneticUs: '',
          etymology: null,
          etymologyEligible: isWordEtymologyEligible(lookupWord),
        });
      }

      setEtymologyLoading(includeEtymology);
      const controller = new AbortController();
      insightsAbortRef.current = controller;

      try {
        const res = await fetch('/api/word-insights', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            word: lookupWord,
            includeEtymology,
            provider: chosenProvider,
            model: getModelForProvider(chosenProvider),
            endpoint: getEndpointForProvider(chosenProvider),
          }),
        });
        if (seq !== insightsSeqRef.current || !res.ok) return;
        const data = (await res.json()) as WordInsightsResult;
        if (seq !== insightsSeqRef.current) return;

        let mergedData: WordInsightsResult = data;
        if (config.dictOverlayWriteback) {
          // Fill any missing fields from isolated local overlay layer (`dict_user_overlay`)
          try {
            const overlay = await getDictUserOverlay(data.dictInfo?.canonicalWord || key);
            if (overlay) {
              mergedData = {
                ...data,
                phoneticUs: data.phoneticUs || (overlay.p_us ? `/${overlay.p_us}/` : ''),
                phoneticUk: data.phoneticUk || (overlay.p_uk ? `/${overlay.p_uk}/` : ''),
                etymology:
                  data.etymology ||
                  (overlay.etym
                    ? {
                        hasEtymology: true,
                        summary: overlay.etym.summary || '',
                        mnemonic: overlay.etym.mnemonic || '',
                        parts: Array.isArray(overlay.etym.parts)
                          ? overlay.etym.parts.map((p) => ({
                              part: p.text,
                              kind: p.kind,
                              meaning: p.gloss,
                            }))
                          : [],
                        cognates: Array.isArray(overlay.etym.cognates)
                          ? overlay.etym.cognates.map((c) => ({ word: c.word, gloss: c.gloss }))
                          : [],
                        source: 'local',
                      }
                    : null),
              };
            }
          } catch {
            // ignore overlay read failure
          }

          // Write back trusted online fields asynchronously (5-gate filtered, fill-only)
          const trustedWriteSource =
            data.etymology?.source === 'ai'
              ? chosenProvider
              : data.phoneticUs || data.phoneticUk
                ? 'youdao'
                : '';
          if (trustedWriteSource) {
            void upsertDictUserOverlay(
              {
                word: data.dictInfo?.canonicalWord || lookupWord,
                source: trustedWriteSource,
                model: getModelForProvider(chosenProvider),
                translation: data.dictInfo?.translation || '',
                definition: data.dictInfo?.definition || '',
                pos: data.dictInfo?.pos || '',
                phoneticUs: data.phoneticUs || '',
                phoneticUk: data.phoneticUk || '',
                etymology:
                  data.etymology?.source === 'ai'
                    ? {
                        summary: data.etymology.summary,
                        mnemonic: data.etymology.mnemonic,
                        parts: data.etymology.parts.map((p) => ({
                          text: p.part,
                          kind: p.kind,
                          gloss: p.meaning,
                        })),
                        cognates: data.etymology.cognates,
                      }
                    : null,
              },
              { enabled: true },
            ).catch(() => {});
          }
        }

        if (mergedData.phoneticUs || mergedData.phoneticUk || mergedData.etymology) {
          clientInsightsCache.current.set(key, mergedData);
          if (clientInsightsCache.current.size > MAX_CLIENT_INSIGHTS_CACHE) {
            const oldest = clientInsightsCache.current.keys().next().value;
            if (oldest) clientInsightsCache.current.delete(oldest);
          }
        }
        setWordInsights(mergedData);
        patchActiveLookupHistory(sourceTextRef.current, (prev) => ({ ...prev, wordInsights: mergedData }));
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      } finally {
        if (seq === insightsSeqRef.current) {
          setEtymologyLoading(false);
        }
      }
    },
    [config.dictOverlayWriteback, getEndpointForProvider, getModelForProvider, patchActiveLookupHistory],
  );

  const runTranslation = useCallback(
    async (
      text: string,
      providerOverride?: ProviderId,
      targetLangOverride?: string,
      options?: { skipHistoryPush?: boolean; sourceLangOverride?: SourceLangCode },
    ) => {
      const chosenProvider = providerOverride || config.provider;
      const desiredSource = options?.sourceLangOverride ?? normalizeSourceLang(config.sourceLang);
      const desiredTarget = targetLangOverride || config.targetLang;
      const model = getModelForProvider(chosenProvider);
      const endpoint = getEndpointForProvider(chosenProvider);

      // Abort any previous in-flight translation to eliminate race conditions
      translateAbortRef.current?.abort();
      const seq = ++translateSeqRef.current;

      sourceTextRef.current = text;
      setSourceText(text);
      setActivePopoverProvider(chosenProvider);
      setTranslateError(null);
      setMissingEnvProvider(null);
      setFallbackNotice(null);
      stopAudio();

      if (!options?.skipHistoryPush) {
        commitLookupHistoryPush(text, {
          sourceText: text,
          translatedText: '',
          sourceLang: desiredSource !== 'auto' ? desiredSource : detectTextLanguage(text),
          targetLang: desiredTarget,
          provider: chosenProvider,
          fallbackNotice: null,
          wordInsights: null,
        });
      }

      // Parallel single-word / phrasal-verb dual phonetics (+ etymology ONLY if user remembered expanded state; 0 AI tokens when folded)
      const sourceLookupWord = extractLookupEnglishPhrase(text);
      void fetchWordInsightsForPopover(text, etymologyExpandedRef.current, chosenProvider);

      // O(1) true-LRU cache lookup for instant 0ms repeat translations & provider toggling
      const cacheKey = `${chosenProvider}|${model}|${endpoint}|${config.deepseekThinking}|${config.qwenThinking}|${config.customOpenAiThinking || 'disabled'}|${config.customOpenAiTemperature ?? 0.2}|${desiredSource}|${desiredTarget}|${config.style}|${text}`;
      const cached = clientTranslateCache.current.get(cacheKey);
      if (cached) {
        clientTranslateCache.current.delete(cacheKey);
        clientTranslateCache.current.set(cacheKey, cached);
        setTranslatedText(cached.translatedText);
        setSourceLang(cached.sourceLang);
        setTargetLang(cached.targetLang);
        setElapsedMs(0);
        setTranslating(false);
        patchActiveLookupHistory(text, (prev) => ({
          ...prev,
          translatedText: cached.translatedText,
          sourceLang: cached.sourceLang,
          targetLang: cached.targetLang,
          provider: chosenProvider,
          fallbackNotice: null,
        }));
        if (!sourceLookupWord && cached.targetLang.startsWith('en')) {
          const translatedWord = extractTranslatedEnglishWord(cached.translatedText);
          if (translatedWord) {
            void fetchWordInsightsForPopover(translatedWord, etymologyExpandedRef.current, chosenProvider);
          }
        }
        return;
      }

      const controller = new AbortController();
      translateAbortRef.current = controller;
      setTranslatedText('');
      setElapsedMs(null);
      setTranslating(true);

      try {
        const reqBody = JSON.stringify({
          text,
          provider: chosenProvider,
          model,
          endpoint,
          deepseekThinking: config.deepseekThinking,
          qwenThinking: config.qwenThinking,
          customOpenAiTemperature: config.customOpenAiTemperature,
          customOpenAiThinking: config.customOpenAiThinking,
          streamingEnabled: config.streamingEnabled !== false,
          sourceLang: desiredSource,
          targetLang: desiredTarget,
          style: config.style,
        });

        const isStreamable =
          config.streamingEnabled !== false &&
          (chosenProvider === 'deepseek' ||
            chosenProvider === 'qwen' ||
            chosenProvider === 'gemini' ||
            chosenProvider === 'custom-openai');

        type TranslateResponsePayload = {
          translatedText?: string;
          sourceLang?: string;
          targetLang?: string;
          model?: string;
          provider?: string;
          elapsedMs?: number;
          fallbackFrom?: string;
          fallbackNotice?: string;
          missingEnv?: string;
          error?: string;
        };
        let data: TranslateResponsePayload | null = null;
        let ok = false;

        if (isStreamable) {
          try {
            const streamRes = await fetch('/api/translate-stream', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: reqBody,
            });
            const ct = streamRes.headers.get('content-type') || '';
            if (streamRes.ok && ct.includes('text/event-stream') && streamRes.body) {
              const reader = streamRes.body.getReader();
              const decoder = new TextDecoder();
              let buffer = '';
              let currentEvent = 'message';
              let streamedText = '';
              let pendingRaf: number | null = null;
              const flushStreamText = () => {
                pendingRaf = null;
                if (seq === translateSeqRef.current) {
                  setTranslatedText(streamedText);
                  setTranslating(false);
                }
              };

              const processSseLine = (rawLine: string) => {
                const line = rawLine.trim();
                if (!line) {
                  currentEvent = 'message';
                  return;
                }
                if (line.startsWith('event:')) {
                  currentEvent = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                  const rawJson = line.slice(5).trim();
                  if (!rawJson) return;
                  try {
                    const evt = JSON.parse(rawJson) as Record<string, unknown>;
                    if (currentEvent === 'delta' && typeof evt.delta === 'string') {
                      streamedText += evt.delta;
                      if (pendingRaf === null) {
                        pendingRaf = window.requestAnimationFrame(flushStreamText);
                      }
                    } else if (currentEvent === 'done') {
                      data = evt as TranslateResponsePayload;
                      ok = true;
                    } else if (currentEvent === 'error') {
                      data = evt as TranslateResponsePayload;
                      ok = false;
                    }
                  } catch {
                    // ignore malformed frame
                  }
                }
              };

              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split(/\r?\n/);
                buffer = lines.pop() ?? '';
                for (const rawLine of lines) {
                  processSseLine(rawLine);
                }
              }
              const trailing = (buffer + decoder.decode()).trim();
              if (trailing) {
                for (const rawLine of trailing.split(/\r?\n/)) {
                  processSseLine(rawLine);
                }
              }
              if (pendingRaf !== null) window.cancelAnimationFrame(pendingRaf);
              if (!data && streamedText) {
                data = {
                  translatedText: streamedText,
                  sourceLang: desiredSource !== 'auto' ? desiredSource : detectTextLanguage(text),
                  targetLang: desiredTarget,
                  provider: chosenProvider,
                  model,
                };
                ok = true;
              }
            } else {
              data = await streamRes.json().catch(() => null);
              ok = streamRes.ok;
            }
          } catch (streamErr) {
            if (streamErr instanceof DOMException && streamErr.name === 'AbortError') throw streamErr;
            data = null;
          }
        }

        if (data === null) {
          const res = await fetch('/api/translate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: reqBody,
          });
          data = await res.json();
          ok = res.ok;
        }

        if (seq !== translateSeqRef.current) return;

        if (!ok || !data) {
          setTranslateError(data?.error || '翻译服务暂时不可用');
          if (data?.missingEnv) {
            setMissingEnvProvider(chosenProvider);
          }
          return;
        }

        const payload = data;
        const finalTranslated = payload.translatedText || '';
        const resolvedSourceLang = payload.sourceLang || 'en-US';
        const resolvedTargetLang = payload.targetLang || desiredTarget;
        const resolvedModel = payload.model || model;
        const resolvedProvider = (payload.provider || chosenProvider) as ProviderId;
        const notice = typeof payload.fallbackNotice === 'string' ? payload.fallbackNotice : null;

        // Do not poison the source provider cache key if it silently fell back to Bing
        if (!payload.fallbackFrom && finalTranslated) {
          clientTranslateCache.current.set(cacheKey, {
            translatedText: finalTranslated,
            sourceLang: resolvedSourceLang,
            targetLang: resolvedTargetLang,
            model: resolvedModel,
          });
          if (clientTranslateCache.current.size > MAX_CLIENT_TRANSLATE_CACHE) {
            const oldest = clientTranslateCache.current.keys().next().value;
            if (oldest) clientTranslateCache.current.delete(oldest);
          }
          if (
            config.dictOverlayWriteback &&
            sourceLookupWord &&
            resolvedSourceLang === 'en-US' &&
            resolvedTargetLang === 'zh-CN'
          ) {
            void upsertDictUserOverlay(
              {
                word: sourceLookupWord,
                source: resolvedProvider,
                model: resolvedModel,
                translation: finalTranslated,
              },
              { enabled: true },
            ).catch(() => {});
          }
        }

        setTranslatedText(finalTranslated);
        setSourceLang(resolvedSourceLang);
        setTargetLang(resolvedTargetLang);
        setElapsedMs(typeof payload.elapsedMs === 'number' ? payload.elapsedMs : null);
        setFallbackNotice(notice);
        patchActiveLookupHistory(text, (prev) => ({
          ...prev,
          translatedText: finalTranslated,
          sourceLang: resolvedSourceLang,
          targetLang: resolvedTargetLang,
          provider: resolvedProvider,
          fallbackNotice: notice,
        }));
        if (!sourceLookupWord && resolvedTargetLang.startsWith('en')) {
          const translatedWord = extractTranslatedEnglishWord(finalTranslated);
          if (translatedWord) {
            void fetchWordInsightsForPopover(translatedWord, etymologyExpandedRef.current, resolvedProvider);
          }
        }
        setHistory((prev) => [
          {
            sourceText: text,
            translatedText: finalTranslated,
            sourceLang: resolvedSourceLang,
            targetLang: resolvedTargetLang,
            provider: resolvedProvider,
            model: resolvedModel,
            elapsedMs: payload.elapsedMs || 0,
            timestamp: Date.now(),
            fallbackFrom: payload.fallbackFrom,
            fallbackNotice: notice || undefined,
          },
          ...prev.filter((item) => item.sourceText !== text).slice(0, 7),
        ]);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (seq !== translateSeqRef.current) return;
        setTranslateError('网络请求异常，请稍后重试。');
      } finally {
        if (seq === translateSeqRef.current) {
          setTranslating(false);
        }
      }
    },
    [
      commitLookupHistoryPush,
      config.provider,
      config.sourceLang,
      config.targetLang,
      config.style,
      config.deepseekThinking,
      config.qwenThinking,
      config.customOpenAiTemperature,
      config.customOpenAiThinking,
      config.streamingEnabled,
      config.dictOverlayWriteback,
      fetchWordInsightsForPopover,
      getEndpointForProvider,
      getModelForProvider,
      patchActiveLookupHistory,
      stopAudio,
    ],
  );



  const handleTriggerTranslate = useCallback(
    (text: string, anchor: PopoverAnchor, meta?: { contextSentence?: string; sourceTitle?: string }) => {
      selectionMetaRef.current = meta || {};
      setVocabDemotedWord(null);
      setPopoverAnchor(anchor);
      setPopoverOpen(true);
      const key = normalizeVocabKey(text);
      if (key && isVocabEligible(text)) {
        const recentCount = recordStudioLookupHistory(text);
        setCurrentHotLookupCount(recentCount);
        recordReadingLookupHit(text);
        setVocabEntries((prev) => {
          const idx = prev.findIndex((e) => e.id === key);
          if (idx === -1) return prev;
          const next = [...prev];
          next[idx] = {
            ...next[idx],
            lookupCount: (next[idx].lookupCount || 1) + 1,
            contextSentence:
              next[idx].contextSentence && !hasCjk(next[idx].contextSentence)
                ? next[idx].contextSentence
                : meta?.contextSentence && !hasCjk(meta.contextSentence)
                  ? meta.contextSentence
                  : undefined,
            updatedAt: Date.now(),
          };
          return next;
        });
      } else {
        setCurrentHotLookupCount(0);
      }
      runTranslation(text);
    },
    [recordReadingLookupHit, runTranslation],
  );

  const handleReopenHistoryItem = useCallback(
    (item: TranslationResult, anchor: PopoverAnchor) => {
      selectionMetaRef.current = {};
      setPopoverAnchor(anchor);
      setPopoverOpen(true);
      setCurrentHotLookupCount(
        isVocabEligible(item.sourceText) ? getStudioRecentLookupCount(item.sourceText) : 0,
      );
      runTranslation(item.sourceText, item.provider, item.targetLang);
    },
    [runTranslation],
  );



  const handleToggleDirection = useCallback(() => {
    const curSource = normalizeSourceLang(config.sourceLang);
    const curTarget = normalizeTargetLang(config.targetLang);
    let nextSource: SourceLangCode = curSource;
    let nextTarget = curTarget;

    if (curSource !== 'auto') {
      nextSource = curTarget;
      nextTarget = curSource;
    } else {
      nextTarget = curTarget === 'zh-CN' ? 'en-US' : 'zh-CN';
    }

    setConfig((prev) => ({ ...prev, sourceLang: nextSource, targetLang: nextTarget }));
    if (popoverOpen && sourceText) {
      runTranslation(translatedText || sourceText, activePopoverProvider, nextTarget, {
        sourceLangOverride: nextSource,
      });
    }
  }, [activePopoverProvider, config.sourceLang, config.targetLang, popoverOpen, runTranslation, setConfig, sourceText, translatedText]);

  const handleChangeSourceLang = useCallback(
    (nextRaw: string) => {
      const nextSource = normalizeSourceLang(nextRaw);
      const prevSource = normalizeSourceLang(config.sourceLang);
      const curTarget = normalizeTargetLang(config.targetLang);
      let nextTarget = curTarget;
      if (nextSource !== 'auto' && nextSource === curTarget) {
        nextTarget = prevSource !== 'auto' ? prevSource : nextSource === 'zh-CN' ? 'en-US' : 'zh-CN';
      }
      setConfig((prev) => ({ ...prev, sourceLang: nextSource, targetLang: nextTarget }));
      if (popoverOpen && sourceText) {
        runTranslation(sourceText, activePopoverProvider, nextTarget, { sourceLangOverride: nextSource });
      }
    },
    [activePopoverProvider, config.sourceLang, config.targetLang, popoverOpen, runTranslation, setConfig, sourceText],
  );

  const handleChangeTargetLang = useCallback(
    (nextRaw: string) => {
      const curSource = normalizeSourceLang(config.sourceLang);
      const prevTarget = normalizeTargetLang(config.targetLang);
      const nextTarget = normalizeTargetLang(nextRaw, prevTarget);
      let nextSource: SourceLangCode = curSource;
      if (curSource !== 'auto' && curSource === nextTarget) {
        nextSource = prevTarget;
      }
      setConfig((prev) => ({ ...prev, sourceLang: nextSource, targetLang: nextTarget }));
      if (popoverOpen && sourceText) {
        runTranslation(sourceText, activePopoverProvider, nextTarget, { sourceLangOverride: nextSource });
      }
    },
    [activePopoverProvider, config.sourceLang, config.targetLang, popoverOpen, runTranslation, setConfig, sourceText],
  );

  const handleDownloadSqlite = useCallback(
    () => downloadSqliteFile(sqliteMeta),
    [downloadSqliteFile, sqliteMeta],
  );

  const handleTogglePin = useCallback(() => setPinned((p) => !p), []);

  const handleClosePopover = useCallback(() => {
    setPopoverOpen(false);
    stopAudio();
  }, [stopAudio]);

  const handleSwitchPopoverProvider = useCallback(
    (nextProvider: ProviderId) => {
      setConfig((prev) => ({ ...prev, provider: nextProvider }));
      if (sourceText) {
        runTranslation(sourceText, nextProvider);
      }
    },
    [runTranslation, setConfig, sourceText],
  );

  const handleSwapPopoverDirection = useCallback(() => {
    const curConfigSource = normalizeSourceLang(config.sourceLang);
    const curTarget = normalizeTargetLang(targetLang || config.targetLang);
    let nextSource: SourceLangCode = curConfigSource;
    let nextTarget = curTarget;

    if (curConfigSource !== 'auto') {
      nextSource = curTarget;
      nextTarget = curConfigSource;
    } else if (sourceLang && sourceLang !== curTarget) {
      // Keep sourceLang as 'auto' so subsequent selections in any language keep auto-detecting
      nextSource = 'auto';
      nextTarget = normalizeTargetLang(sourceLang, curTarget === 'zh-CN' ? 'en-US' : 'zh-CN');
    } else {
      nextSource = 'auto';
      nextTarget = curTarget === 'zh-CN' ? 'en-US' : 'zh-CN';
    }

    setConfig((prev) => ({ ...prev, sourceLang: nextSource, targetLang: nextTarget }));
    const trimmedTranslated = translatedText.trim();
    const nextSourceText = trimmedTranslated || sourceText;
    if (nextSourceText) {
      runTranslation(nextSourceText, activePopoverProvider, nextTarget, { sourceLangOverride: nextSource });
    }
  }, [activePopoverProvider, config.sourceLang, config.targetLang, runTranslation, setConfig, sourceLang, sourceText, targetLang, translatedText]);

  const handleOpenSettings = useCallback(() => {
    setPopoverOpen(false);
    document.getElementById('studio')?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const handleTogglePopoverEtymology = useCallback(() => {
    const next = !etymologyExpandedRef.current;
    etymologyExpandedRef.current = next;
    setEtymologyExpanded(next);
    saveEtymologyExpandedPref(next);
    const targetWord =
      wordInsights?.word ||
      extractLookupEnglishPhrase(sourceText) ||
      extractTranslatedEnglishWord(translatedText);
    if (next && targetWord && (!wordInsights || wordInsights.etymology === null)) {
      void fetchWordInsightsForPopover(targetWord, true, activePopoverProvider);
    }
  }, [activePopoverProvider, fetchWordInsightsForPopover, sourceText, translatedText, wordInsights]);

  const handleSelectPopoverCognate = useCallback(
    (cognateWord: string) => {
      if (!cognateWord) return;
      runTranslation(cognateWord, activePopoverProvider, 'zh-CN');
    },
    [activePopoverProvider, runTranslation],
  );

  const handleNavigateLookupHistory = useCallback(
    (delta: -1 | 1) => {
      const { state: nextState, entry } = stepLookupHistory(lookupHistoryRef.current, delta);
      if (!entry) return;
      lookupHistoryRef.current = nextState;
      setLookupHistory(nextState);

      translateAbortRef.current?.abort();
      translateSeqRef.current += 1;
      insightsAbortRef.current?.abort();
      insightsSeqRef.current += 1;
      stopAudio();

      const snap = entry.snapshot;
      sourceTextRef.current = entry.sourceText;
      setSourceText(entry.sourceText);
      setActivePopoverProvider(snap.provider);
      setSourceLang(snap.sourceLang);
      setTargetLang(snap.targetLang);
      setTranslateError(null);
      setMissingEnvProvider(null);
      setFallbackNotice(snap.fallbackNotice);
      setEtymologyLoading(false);
      setVocabDemotedWord(null);
      setCurrentHotLookupCount(
        isVocabEligible(entry.sourceText) ? getStudioRecentLookupCount(entry.sourceText) : 0,
      );

      if (snap.translatedText) {
        setTranslatedText(snap.translatedText);
        setWordInsights(snap.wordInsights);
        setElapsedMs(0);
        setTranslating(false);
      } else {
        void runTranslation(entry.sourceText, snap.provider, snap.targetLang, { skipHistoryPush: true });
      }
    },
    [runTranslation, stopAudio],
  );

  const handleNavigateLookupBack = useCallback(() => {
    handleNavigateLookupHistory(-1);
  }, [handleNavigateLookupHistory]);

  const handleNavigateLookupForward = useCallback(() => {
    handleNavigateLookupHistory(1);
  }, [handleNavigateLookupHistory]);

  const lookupHistoryMeta = useMemo(() => getLookupHistoryMeta(lookupHistory), [lookupHistory]);

  const handleSpeakPopoverAccent = useCallback(
    (word: string, accent: 'en-US' | 'en-GB') => {
      playTtsAudio(word, accent, { accentRole: accent });
    },
    [playTtsAudio],
  );

  const handleSpeakPopoverSentence = useCallback(
    (text: string, lang: 'en-US' | 'en-GB' | 'zh-CN') => {
      const resolvedLang = lang === 'zh-CN' ? 'zh-CN' : config.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
      playTtsAudio(text, resolvedLang, {});
    },
    [config.englishAccent, playTtsAudio],
  );

  const handleSpeakPopover = useCallback(
    (role: 'source' | 'target') => {
      const text = role === 'source' ? sourceText : translatedText;
      const lang = role === 'source' ? sourceLang : targetLang;
      playTtsAudio(text, lang, { role });
    },
    [playTtsAudio, sourceLang, sourceText, targetLang, translatedText],
  );

  const activeModelMeta = useMemo(
    () =>
      MODEL_OPTIONS[activePopoverProvider].find((m) => m.id === getModelForProvider(activePopoverProvider))?.label ||
      getModelForProvider(activePopoverProvider),
    [activePopoverProvider, getModelForProvider],
  );

  return (
    <div className="liquid-canvas min-h-screen text-[#111318] dark:text-[#f4f6fa] transition-colors duration-200">
      {/* Top Bar Contract: 1-line wordmark — 4 concise single-line nav links — 1 primary CTA */}
      <header className="liquid-glass-bar sticky top-0 z-30">
        <div className="mx-auto max-w-[1160px] px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <a
            href="#playground"
            className="font-display text-[18px] font-semibold tracking-[-0.025em] text-slate-950 dark:text-white whitespace-nowrap shrink-0"
          >
            Lumina
          </a>

          <nav
            ref={navTrackRef}
            className="liquid-segment gm-pill-track hidden md:flex items-center gap-0.5 p-1 rounded-xl text-[13px] font-medium text-slate-600 dark:text-slate-300"
            aria-label="主导航"
          >
            <ElasticPillIndicator pillRef={navPillRef} variant="segment" className="rounded-[7px]" />
            {(
              [
                { id: 'playground', label: '划词体验' },
                { id: 'reader', label: '文档对照' },
                { id: 'vocab', label: '单词本' },
                { id: 'studio', label: '模型与语音' },
                { id: 'source', label: '扩展源码' },
              ] as const
            ).map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                data-pill-key={item.id}
                onClick={() => setActiveNav(item.id)}
                className={`relative z-10 px-3 py-1 rounded-[7px] transition-colors duration-150 whitespace-nowrap shrink-0 ${
                  activeNav === item.id
                    ? 'text-slate-950 dark:text-white'
                    : 'hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownloadExtension}
              disabled={downloading}
              title="下载完整 Chrome 插件包（内含 16 本离线精选词书与 39,005 词 ECDICT 离线核心词典）"
              className="px-3.5 py-2 rounded-xl text-xs font-medium bg-slate-950 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {downloading ? '打包词库中…' : '下载插件 .zip（含离线词库）'}
            </button>
          </div>
        </div>

        {/* Compact mobile quick-jump rail */}
        <nav
          className="md:hidden border-t border-slate-900/[0.06] dark:border-white/[0.08] px-4 py-1.5 flex items-center justify-between gap-1 overflow-x-auto text-[12px] font-medium text-slate-600 dark:text-slate-300"
          aria-label="移动端快捷导航"
        >
          {(
            [
              { id: 'playground', label: '划词体验' },
              { id: 'reader', label: '文档对照' },
              { id: 'vocab', label: '单词本' },
              { id: 'studio', label: '模型与语音' },
              { id: 'source', label: '扩展源码' },
            ] as const
          ).map((item) => (
            <a
              key={item.id}
              href={`#${item.id}`}
              onClick={() => setActiveNav(item.id)}
              className={`px-2.5 py-1 rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                activeNav === item.id
                  ? 'text-[#0071e3] dark:text-[#60aeff] bg-[#0071e3]/[0.08] dark:bg-[#4ea5ff]/[0.14]'
                  : 'hover:text-slate-950 dark:hover:text-white'
              }`}
            >
              {item.label}
            </a>
          ))}
        </nav>
      </header>

      <main>
        <SelectionStage
          config={config}
          isDark={isDark}
          onToggleDark={handleToggleDark}
          onToggleDirection={handleToggleDirection}
          onChangeSourceLang={handleChangeSourceLang}
          onChangeTargetLang={handleChangeTargetLang}
          onTriggerTranslate={handleTriggerTranslate}
          onReopenHistoryItem={handleReopenHistoryItem}
          onDownloadExtension={handleDownloadExtension}
          downloading={downloading}
          history={history}
          speakingHistoryKey={speakingHistoryKey}
          onSpeakText={handleSpeakHistory}
          vocabEntries={vocabEntries}
          vocabHighlightEnabled={vocabHighlightEnabled}
          onMarkVocabMastered={handleMarkFavMastered}
        />

        <LazySectionErrorBoundary sectionId="reader">
          <Suspense
            fallback={
              <section id="reader" className="scroll-mt-20 py-16 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
                <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
                  <div className="crystal-panel rounded-[26px] h-[220px] crystal-shimmer" />
                </div>
              </section>
            }
          >
            <DocumentReader
              config={config}
              onConfigChange={handleConfigChange}
              onSpeakText={handleSpeakHistory}
              speakingKey={speakingHistoryKey}
              vocabSavedIds={vocabSavedIds}
              wordbooks={wordbooks}
              defaultTargetBookId={defaultFavoriteBookId}
              onToggleVocabEntry={handleToggleVocabFromReader}
              onSetDefaultFavoriteBook={handleSetDefaultFavoriteBookWithToast}
              onRecordReaderLookup={recordReadingLookupHit}
              onInspectInDict={handleInspectWordInDict}
            />
          </Suspense>
        </LazySectionErrorBoundary>

        <LazySectionErrorBoundary sectionId="vocab">
          <Suspense
            fallback={
              <section id="vocab" className="scroll-mt-20 py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
                <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
                  <div className="crystal-panel rounded-[26px] h-[220px] crystal-shimmer" />
                </div>
              </section>
            }
          >
            <VocabStudio
              books={wordbooks}
              activeBookId={vocabPrefs.activeBookId}
              defaultFavoriteBookId={defaultFavoriteBookId}
              entries={activeBookEntries}
              chapters={activeBookChapters}
              cefrCounts={activeBookCefrCounts}
              featureCounts={activeBookFeatureCounts}
              pagination={activeBookPagination}
              sqliteMeta={sqliteMeta}
              prefs={vocabPrefs}
              loadingBook={loadingBook}
              highlightEnabled={vocabHighlightEnabled}
              onToggleHighlight={() => setVocabHighlightEnabled((v) => !v)}
              onSelectBook={handleSelectWordbook}
              onSetDefaultFavoriteBook={handleSetDefaultFavoriteBook}
              onBookQueryChange={handleBookQueryChange}
              onUpdatePrefs={handleUpdateVocabPrefs}
              onToggleSectionFold={handleToggleSectionFold}
              onSetAllSectionsFold={handleSetAllSectionsFold}
              onCreateBook={handleCreateWordbook}
              onUpdateBook={handleUpdateWordbook}
              onDeleteBook={handleDeleteWordbook}
              onResetBookProgress={handleResetBookProgress}
              onGradeEntry={handleGradeBookWord}
              onSetStatus={handleSetBookWordStatus}
              onUpdateTags={handleUpdateBookWordTags}
              onUpdateNote={handleUpdateBookWordNote}
              onDeleteEntry={handleDeleteBookWord}
              onCopyOrMoveWord={handleCopyOrMoveWord}
              onAddDictWordToBook={handleAddDictWordToBook}
              onImportContent={handleImportBookContent}
              onDownloadSqlite={handleDownloadSqlite}
              onSpeakText={handleSpeakVocab}
              onFetchTtsBytes={fetchTtsAudioBytes}
              onStopSpeech={stopAudio}
              speakingKey={speakingHistoryKey}
              externalLookupRequest={externalLookupRequest}
              triggerMode={config.triggerMode}
              onTriggerTranslate={handleTriggerTranslate}
            />
          </Suspense>
        </LazySectionErrorBoundary>

        <LazySectionErrorBoundary sectionId="studio">
          <Suspense
            fallback={
              <section id="studio" className="scroll-mt-20 py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
                <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
                  <div className="crystal-panel rounded-[28px] h-[300px] crystal-shimmer" />
                </div>
              </section>
            }
          >
            <ConfigStudio
              config={config}
              capabilities={capabilities}
              onChange={handleConfigChange}
              onAuditionVoice={handleAuditionVoice}
              auditioningLang={auditioningLang}
              ttsEngineLabel={ttsEngineLabel}
            />
          </Suspense>
        </LazySectionErrorBoundary>

        <LazySectionErrorBoundary sectionId="source">
          <Suspense
            fallback={
              <section id="source" className="scroll-mt-20 py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
                <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
                  <div className="crystal-panel rounded-[26px] h-[240px] crystal-shimmer" />
                </div>
              </section>
            }
          >
            <ExtensionInspector
              onDownloadExtension={handleDownloadExtension}
              downloading={downloading}
              onDownloadSkillsKit={handleDownloadSkillsKit}
              downloadingSkills={downloadingSkills}
            />
          </Suspense>
        </LazySectionErrorBoundary>
      </main>

      <footer className="border-t border-slate-900/[0.06] dark:border-white/[0.08] py-8">
        <div className="mx-auto max-w-[1160px] px-6 lg:px-8 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span>Lumina Translate v{LUMINA_VERSION} · Chrome Manifest V3 划词与整页双语翻译扩展</span>
          <span>中英日韩法德西 7 语种 · DeepSeek · 有道 · 必应 · Google · Gemini · Qwen · 微软免费神经语音</span>
        </div>
      </footer>

      {/* Floating Translation Popover */}
      <CrystalPopover
        visible={popoverOpen}
        anchor={popoverAnchor}
        sourceText={sourceText}
        translatedText={translatedText}
        sourceLang={sourceLang}
        targetLang={targetLang}
        provider={activePopoverProvider}
        providerOrder={providerOrder}
        modelLabel={activeModelMeta}
        elapsedMs={elapsedMs}
        loading={translating}
        error={translateError}
        missingEnvProvider={missingEnvProvider}
        fallbackNotice={fallbackNotice}
        pinned={pinned}
        speakingRole={speakingRole}
        loadingAudioRole={loadingAudioRole}
        activeAccent={speakingAccent}
        loadingAccent={loadingAccent}
        ttsEngineLabel={ttsEngineLabel}
        wordInsights={wordInsights}
        etymologyExpanded={etymologyExpanded}
        etymologyLoading={etymologyLoading}
        canGoBack={lookupHistoryMeta.canBack}
        canGoForward={lookupHistoryMeta.canForward}
        backPreview={lookupHistoryMeta.backPreview}
        forwardPreview={lookupHistoryMeta.forwardPreview}
        onTogglePin={handleTogglePin}
        onClose={handleClosePopover}
        onSwitchProvider={handleSwitchPopoverProvider}
        onSwapDirection={handleSwapPopoverDirection}
        configSourceLang={config.sourceLang || 'auto'}
        onChangeSourceLang={handleChangeSourceLang}
        onChangeTargetLang={handleChangeTargetLang}
        onOpenSettings={handleOpenSettings}
        onSpeak={handleSpeakPopover}
        onSpeakAccent={handleSpeakPopoverAccent}
        onSpeakSentence={handleSpeakPopoverSentence}
        onToggleEtymology={handleTogglePopoverEtymology}
        onSelectCognate={handleSelectPopoverCognate}
        onNavigateBack={handleNavigateLookupBack}
        onNavigateForward={handleNavigateLookupForward}
        vocabSaved={Boolean(
          currentVocabEntry ||
            wordInsights?.dictInfo?.inBooks?.some((b) => b.id === defaultFavoriteBookId),
        )}
        vocabLookupCount={
          currentVocabEntry?.lookupCount ||
          wordInsights?.dictInfo?.inBooks?.find((b) => b.id === defaultFavoriteBookId)?.lookupCount ||
          wordInsights?.dictInfo?.inBooks?.[0]?.lookupCount ||
          0
        }
        vocabHotCount={currentHotLookupCount}
        vocabDemoted={Boolean(
          vocabDemotedWord &&
            (vocabDemotedWord === normalizeVocabKey(sourceText) ||
              vocabDemotedWord === normalizeVocabKey(wordInsights?.dictInfo?.canonicalWord || '')),
        )}
        wordbooks={wordbooks}
        defaultTargetBookId={defaultFavoriteBookId}
        onToggleVocab={handleToggleCurrentVocab}
        onToggleVocabInBook={handleToggleCurrentVocabInBook}
        onSetDefaultFavoriteBook={handleSetDefaultFavoriteBookWithToast}
        onInspectInDict={handleInspectWordInDict}
        onOpenReader={() => {
          setActiveNav('reader');
          setPopoverOpen(false);
          document.getElementById('reader')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }}
        popoverFontSize={config.popoverFontSize}
      />

      {/* Verified ZIP Download Status Toast */}
      {downloadToast && (
        <div
          role="status"
          aria-live="polite"
          className={`crystal-popover fixed bottom-5 right-5 z-50 max-w-sm rounded-2xl px-4 py-3 text-xs font-medium flex items-center gap-2.5 ${
            downloadToast.kind === 'error'
              ? 'text-rose-700 dark:text-rose-200'
              : 'text-slate-800 dark:text-slate-100'
          }`}
        >
          {downloadToast.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          )}
          <span>{downloadToast.message}</span>
        </div>
      )}
    </div>
  );
}
