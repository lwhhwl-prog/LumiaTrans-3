import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { ReaderVocabSavePayload } from '../components/DocumentReader';
import type {
  ExtensionConfig,
  ProviderId,
  VocabEntry,
  VocabSrsGrade,
  VocabStatus,
  WordInsightsResult,
} from '../types';
import {
  deriveSourceDomain,
  formatEtymologyForVocab,
  getStudioRecentLookupCount,
  hasCjk,
  isVocabEligible,
  isVocabEntryIncomplete,
  loadStudioVocab,
  loadVocabHighlightEnabled,
  normalizeVocabKey,
  resolveEnglishVocabPair,
  sanitizeVocabTags,
  saveStudioVocab,
  saveVocabHighlightEnabled,
} from '../lib/vocab';
import {
  bookWordToVocabEntry,
  loadLocalVocabPrefs,
  saveLocalVocabPrefs,
  type BookWordEntry,
  type DictionarySectionFoldPrefs,
  type DictionarySectionKey,
  type DictionaryWord,
  type SqlitePackageMeta,
  type VocabUserPrefs,
  type WordbookCategory,
  type WordbookSummary,
} from '../lib/vocabPrefs';

interface UseVocabWorkbenchStateOptions {
  config: ExtensionConfig;
  sourceText: string;
  translatedText: string;
  wordInsights: WordInsightsResult | null;
  setWordInsights: Dispatch<SetStateAction<WordInsightsResult | null>>;
  selectionMetaRef: MutableRefObject<{ contextSentence?: string; sourceTitle?: string }>;
  clientInsightsCache: MutableRefObject<Map<string, WordInsightsResult>>;
  getModelForProvider: (provider: ProviderId) => string;
  getEndpointForProvider: (provider: ProviderId) => string;
  showDownloadToast: (kind: 'ok' | 'error', message: string) => void;
  setPopoverOpen: Dispatch<SetStateAction<boolean>>;
}

export function useVocabWorkbenchState({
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
}: UseVocabWorkbenchStateOptions) {
  // Multi-Wordbook SQLite + Personal Vocabulary Book state
  const [vocabEntries, setVocabEntries] = useState<VocabEntry[]>(() => loadStudioVocab());
  const vocabEntriesRef = useRef<VocabEntry[]>(vocabEntries);
  const [vocabHighlightEnabled, setVocabHighlightEnabled] = useState<boolean>(() => loadVocabHighlightEnabled());
  const [currentHotLookupCount, setCurrentHotLookupCount] = useState<number>(0);
  const vocabEnrichInFlightRef = useRef<Set<string>>(new Set());

  // SQLite Multi-Wordbook & Persistent Fold-Habit State
  const [wordbooks, setWordbooks] = useState<WordbookSummary[]>([]);
  const [sqliteMeta, setSqliteMeta] = useState<SqlitePackageMeta | null>(null);
  const [vocabPrefs, setVocabPrefs] = useState<VocabUserPrefs>(() => loadLocalVocabPrefs());
  const vocabPrefsRef = useRef<VocabUserPrefs>(vocabPrefs);
  const defaultFavoriteBookId = useMemo(() => {
    const wanted = vocabPrefs.defaultFavoriteBookId || 'my-favorites';
    if (wordbooks.length === 0) return wanted;
    return wordbooks.some((b) => b.id === wanted) ? wanted : 'my-favorites';
  }, [vocabPrefs.defaultFavoriteBookId, wordbooks]);
  const defaultFavoriteBookIdRef = useRef<string>(defaultFavoriteBookId);
  useEffect(() => {
    defaultFavoriteBookIdRef.current = defaultFavoriteBookId;
  }, [defaultFavoriteBookId]);

  const [activeBookEntries, setActiveBookEntries] = useState<BookWordEntry[]>([]);
  const [activeBookChapters, setActiveBookChapters] = useState<string[]>([]);
  const [activeBookCefrCounts, setActiveBookCefrCounts] = useState<Record<string, number>>({});
  const [activeBookFeatureCounts, setActiveBookFeatureCounts] = useState<{
    examSense: number;
    confusable: number;
    collocation: number;
  }>({ examSense: 0, confusable: 0, collocation: 0 });
  const [activeBookPagination, setActiveBookPagination] = useState({
    page: 1,
    pageSize: 40,
    totalFiltered: 0,
    totalPages: 1,
  });
  const activeBookQueryRef = useRef<{
    page: number;
    filter: 'all' | 'due' | 'new' | 'hot' | 'mastered';
    chapter: string;
    cefr: string;
    feature: string;
    search: string;
    sortBy: VocabUserPrefs['sortBy'];
  }>({
    page: 1,
    filter: 'all',
    chapter: 'all',
    cefr: 'all',
    feature: 'all',
    search: '',
    sortBy: vocabPrefs.sortBy,
  });
  const bookLoadSeqRef = useRef<number>(0);
  const [loadingBook, setLoadingBook] = useState<boolean>(false);
  const [vocabDemotedWord, setVocabDemotedWord] = useState<string | null>(null);
  const [externalLookupRequest, setExternalLookupRequest] = useState<{ word: string; seq: number } | null>(null);
  const prefsSyncTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (prefsSyncTimerRef.current !== null) {
        window.clearTimeout(prefsSyncTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    vocabEntriesRef.current = vocabEntries;
    saveStudioVocab(vocabEntries);
  }, [vocabEntries]);

  useEffect(() => {
    saveVocabHighlightEnabled(vocabHighlightEnabled);
  }, [vocabHighlightEnabled]);

  useEffect(() => {
    vocabPrefsRef.current = vocabPrefs;
    saveLocalVocabPrefs(vocabPrefs);
  }, [vocabPrefs]);

  const schedulePersistVocabPrefs = useCallback((next: VocabUserPrefs) => {
    if (prefsSyncTimerRef.current !== null) {
      window.clearTimeout(prefsSyncTimerRef.current);
    }
    prefsSyncTimerRef.current = window.setTimeout(() => {
      prefsSyncTimerRef.current = null;
      void fetch('/api/vocab/prefs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      }).catch(() => {});
    }, 140);
  }, []);

  const handleUpdateVocabPrefs = useCallback(
    (patch: Partial<VocabUserPrefs>) => {
      setVocabPrefs((prev) => {
        const next: VocabUserPrefs = {
          ...prev,
          ...patch,
          sections: patch.sections ? { ...prev.sections, ...patch.sections } : prev.sections,
        };
        schedulePersistVocabPrefs(next);
        return next;
      });
    },
    [schedulePersistVocabPrefs],
  );

  const handleToggleSectionFold = useCallback(
    (key: DictionarySectionKey) => {
      setVocabPrefs((prev) => {
        const next: VocabUserPrefs = {
          ...prev,
          sections: {
            ...prev.sections,
            [key]: !prev.sections[key],
          },
        };
        schedulePersistVocabPrefs(next);
        return next;
      });
    },
    [schedulePersistVocabPrefs],
  );

  const handleSetAllSectionsFold = useCallback(
    (sections: DictionarySectionFoldPrefs) => {
      setVocabPrefs((prev) => {
        const next: VocabUserPrefs = {
          ...prev,
          sections: { ...sections },
        };
        schedulePersistVocabPrefs(next);
        return next;
      });
    },
    [schedulePersistVocabPrefs],
  );

  const loadBookWords = useCallback(
    async (
      bookId: string,
      queryOverride?: {
        page: number;
        filter: 'all' | 'due' | 'new' | 'hot' | 'mastered';
        chapter: string;
        cefr?: string;
        feature?: string;
        search: string;
        sortBy: VocabUserPrefs['sortBy'];
      },
    ) => {
      if (!bookId) return;
      const q = queryOverride || activeBookQueryRef.current;
      const seq = ++bookLoadSeqRef.current;
      setLoadingBook(true);
      try {
        const params = new URLSearchParams({
          page: String(q.page || 1),
          pageSize: '40',
          filter: q.filter || 'all',
          chapter: q.chapter || 'all',
          cefr: q.cefr || 'all',
          feature: q.feature || 'all',
          search: q.search || '',
          sortBy: q.sortBy || 'order',
        });
        const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words?${params.toString()}`);
        if (!res.ok || seq !== bookLoadSeqRef.current) return;
        const data = (await res.json()) as {
          book: WordbookSummary | null;
          entries: BookWordEntry[];
          chapters: string[];
          cefrCounts?: Record<string, number>;
          featureCounts?: { examSense: number; confusable: number; collocation: number };
          page?: number;
          pageSize?: number;
          totalFiltered?: number;
          totalPages?: number;
        };
        if (seq !== bookLoadSeqRef.current) return;
        setActiveBookEntries(data.entries || []);
        setActiveBookChapters(data.chapters || []);
        setActiveBookCefrCounts(data.cefrCounts || {});
        setActiveBookFeatureCounts(
          data.featureCounts || { examSense: 0, confusable: 0, collocation: 0 },
        );
        setActiveBookPagination({
          page: Number(data.page || 1),
          pageSize: Number(data.pageSize || 40),
          totalFiltered: Number(data.totalFiltered ?? (data.entries || []).length),
          totalPages: Number(data.totalPages || 1),
        });
        if (
          bookId === defaultFavoriteBookIdRef.current &&
          q.filter === 'all' &&
          !q.search &&
          q.chapter === 'all' &&
          (!q.cefr || q.cefr === 'all') &&
          (!q.feature || q.feature === 'all') &&
          q.page === 1
        ) {
          setVocabEntries((data.entries || []).map(bookWordToVocabEntry));
        }
      } catch {
        // ignore transient network errors
      } finally {
        if (seq === bookLoadSeqRef.current) setLoadingBook(false);
      }
    },
    [],
  );

  const handleBookQueryChange = useCallback(
    (query: {
      page: number;
      filter: 'all' | 'due' | 'new' | 'hot' | 'mastered';
      chapter: string;
      cefr: string;
      feature: string;
      search: string;
      sortBy: VocabUserPrefs['sortBy'];
    }) => {
      activeBookQueryRef.current = query;
      void loadBookWords(vocabPrefsRef.current.activeBookId || 'my-favorites', query);
    },
    [loadBookWords],
  );

  // Hydrate SQLite overview, persistent fold preferences, and perform one-time legacy migration
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/vocab/overview');
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          books: WordbookSummary[];
          prefs: VocabUserPrefs;
          sqlite: SqlitePackageMeta;
        };
        if (cancelled) return;
        setWordbooks(data.books || []);
        setSqliteMeta(data.sqlite || null);

        // Reconcile preferences: use SQLite persisted prefs unless localStorage already customized them
        const hasLocalPrefs = Boolean(window.localStorage.getItem('lumina_vocab_prefs_v2'));
        const resolvedPrefs = hasLocalPrefs
          ? vocabPrefsRef.current
          : {
              ...data.prefs,
              sections: { ...data.prefs.sections },
            };
        if (!hasLocalPrefs) {
          setVocabPrefs(resolvedPrefs);
        } else {
          // Ensure SQLite has latest local prefs
          void fetch('/api/vocab/prefs', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(resolvedPrefs),
          }).catch(() => {});
        }

        // One-time seamless migration of pre-existing localStorage studio vocab into SQLite my-favorites
        const migratedKey = 'lumina_sqlite_migrated_v1';
        if (window.localStorage.getItem(migratedKey) !== '1') {
          const legacy = loadStudioVocab();
          if (legacy.length > 0) {
            try {
              const migRes = await fetch('/api/vocab/books/my-favorites/import', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  format: 'json',
                  content: JSON.stringify({ entries: legacy }),
                }),
              });
              if (migRes.ok) {
                const migJson = (await migRes.json()) as {
                  books?: WordbookSummary[];
                  sqlite?: SqlitePackageMeta;
                };
                if (!cancelled && migJson.books) setWordbooks(migJson.books);
                if (!cancelled && migJson.sqlite) setSqliteMeta(migJson.sqlite);
              }
            } catch {
              // ignore migration error; will retry next load
            }
          }
          try {
            window.localStorage.setItem(migratedKey, '1');
          } catch {
            // ignore
          }
        }

        // Sync active default favorite wordbook into vocabEntries for SelectionStage highlights & Popover saved status
        if (!cancelled) {
          const wantedFavId = resolvedPrefs.defaultFavoriteBookId || 'my-favorites';
          const effectiveFavId = (data.books || []).some((b) => b.id === wantedFavId)
            ? wantedFavId
            : 'my-favorites';
          const favRes = await fetch(
            `/api/vocab/books/${encodeURIComponent(effectiveFavId)}/words?page=1&pageSize=500`,
          );
          if (favRes.ok && !cancelled) {
            const favData = (await favRes.json()) as { entries: BookWordEntry[] };
            setVocabEntries((favData.entries || []).map(bookWordToVocabEntry));
          }
        }
      } catch {
        // ignore if server is restarting
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Re-sync vocabEntries whenever user changes defaultFavoriteBookId
  const prevDefaultFavIdRef = useRef<string>(defaultFavoriteBookId);
  useEffect(() => {
    if (prevDefaultFavIdRef.current === defaultFavoriteBookId) return;
    prevDefaultFavIdRef.current = defaultFavoriteBookId;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/vocab/books/${encodeURIComponent(defaultFavoriteBookId)}/words?page=1&pageSize=500`,
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { entries: BookWordEntry[] };
        if (!cancelled) {
          setVocabEntries((data.entries || []).map(bookWordToVocabEntry));
        }
      } catch {
        // ignore transient network errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [defaultFavoriteBookId]);

  // Load entries whenever activeBookId changes (resets pagination cleanly)
  useEffect(() => {
    const resetQuery = {
      page: 1,
      filter: 'all' as const,
      chapter: 'all',
      cefr: 'all',
      feature: 'all',
      search: '',
      sortBy: vocabPrefsRef.current.sortBy,
    };
    activeBookQueryRef.current = resetQuery;
    void loadBookWords(vocabPrefs.activeBookId || 'my-favorites', resetQuery);
  }, [loadBookWords, vocabPrefs.activeBookId]);

  // Live backfill: when translation or wordInsights finish loading (or user expands etymology / switches provider),
  // automatically fill any missing fields on an already-saved vocabulary entry.
  useEffect(() => {
    const resolved = resolveEnglishVocabPair(
      sourceText,
      translatedText,
      selectionMetaRef.current.contextSentence,
    );
    if (!resolved) return;
    const key = normalizeVocabKey(resolved.word);
    if (!key) return;
    const insightsMatch =
      wordInsights && normalizeVocabKey(wordInsights.word) === key ? wordInsights : null;
    const nextTrans = resolved.translation || insightsMatch?.quickTranslation?.trim() || '';
    const formattedEtym = formatEtymologyForVocab(insightsMatch?.etymology);
    const nextEtymSummary = formattedEtym.summary || '';
    const nextEtymMnemonic = formattedEtym.mnemonic || insightsMatch?.etymology?.mnemonic?.trim() || '';
    const nextExample =
      resolved.contextSentence || insightsMatch?.exampleSentence?.trim() || '';
    const nextExampleZh =
      (!resolved.contextSentence && insightsMatch?.exampleSentenceZh?.trim()) || '';
    const nextUs = insightsMatch?.phoneticUs?.trim() || '';
    const nextUk = insightsMatch?.phoneticUk?.trim() || '';
    if (!nextTrans && !nextEtymSummary && !nextEtymMnemonic && !nextExample && !nextExampleZh && !nextUs && !nextUk) {
      return;
    }
    setVocabEntries((prev) => {
      const idx = prev.findIndex((e) => e.id === key);
      if (idx === -1) return prev;
      const cur = prev[idx];
      let changed = false;
      const updated: VocabEntry = { ...cur };
      if (nextTrans && (!cur.translation || cur.translation.toLowerCase() === cur.word.toLowerCase())) {
        updated.translation = nextTrans;
        changed = true;
      }
      if (nextUs && !cur.phoneticUs) {
        updated.phoneticUs = nextUs;
        changed = true;
      }
      if (nextUk && !cur.phoneticUk) {
        updated.phoneticUk = nextUk;
        changed = true;
      }
      if (nextEtymSummary && !cur.etymologySummary) {
        updated.etymologySummary = nextEtymSummary;
        changed = true;
      }
      if (nextEtymMnemonic && !cur.etymologyMnemonic) {
        updated.etymologyMnemonic = nextEtymMnemonic;
        changed = true;
      }
      if (nextExample && (!cur.contextSentence || hasCjk(cur.contextSentence))) {
        updated.contextSentence = nextExample;
        changed = true;
      }
      if (nextExampleZh && !cur.contextSentenceZh) {
        updated.contextSentenceZh = nextExampleZh;
        changed = true;
      }
      if (!changed) return prev;
      updated.updatedAt = Date.now();
      const copy = [...prev];
      copy[idx] = updated;
      return copy;
    });
  }, [selectionMetaRef, sourceText, translatedText, wordInsights]);

  const recordReadingLookupHit = useCallback(
    (rawWord: string) => {
      const clean = rawWord.trim();
      if (!clean || !isVocabEligible(clean)) return;
      void fetch('/api/vocab/lookup-hit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: clean }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            data: {
              canonicalWord?: string;
              demotedFromMastered?: boolean;
              inBooks?: Array<{ id: string; name: string; status: VocabStatus; lookupCount: number }>;
              books?: WordbookSummary[];
            } | null,
          ) => {
            if (!data) return;
            if (data.books) setWordbooks(data.books);
            if (data.canonicalWord) {
              const canonLower = data.canonicalWord.toLowerCase();
              clientInsightsCache.current.delete(canonLower);
              clientInsightsCache.current.delete(clean.toLowerCase());
              if (data.demotedFromMastered) {
                setVocabDemotedWord(canonLower);
                showDownloadToast(
                  'ok',
                  `「${data.canonicalWord}」阅读时再次查询，已自动退回「待复习」队列`,
                );
              }
              if (data.inBooks && data.inBooks.length > 0) {
                setWordInsights((prev) =>
                  prev && prev.dictInfo && prev.dictInfo.canonicalWord.toLowerCase() === canonLower
                    ? {
                        ...prev,
                        dictInfo: {
                          ...prev.dictInfo,
                          inBooks: data.inBooks!,
                          demotedFromMastered: data.demotedFromMastered || prev.dictInfo.demotedFromMastered,
                        },
                      }
                    : prev,
                );
                const activeId = vocabPrefsRef.current.activeBookId || 'my-favorites';
                if (data.inBooks.some((b) => b.id === activeId)) {
                  void loadBookWords(activeId);
                }
              }
            }
          },
        )
        .catch(() => {});
    },
    [clientInsightsCache, loadBookWords, setWordInsights, showDownloadToast],
  );

  const enrichSingleStudioVocab = useCallback(
    async (entry: VocabEntry) => {
      if (!entry?.id || !isVocabEntryIncomplete(entry)) return false;
      if (vocabEnrichInFlightRef.current.has(entry.id)) return false;
      vocabEnrichInFlightRef.current.add(entry.id);
      try {
        const res = await fetch('/api/vocab-enrich', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            word: entry.word,
            existingTranslation:
              entry.translation && entry.translation.toLowerCase() !== entry.word.toLowerCase()
                ? entry.translation
                : '',
            existingContext: entry.contextSentence || '',
            existingContextZh: entry.contextSentenceZh || '',
            targetLang: config.targetLang || 'zh-CN',
            provider: config.provider,
            model: getModelForProvider(config.provider),
            endpoint: getEndpointForProvider(config.provider),
          }),
        });
        if (!res.ok) return false;
        const data = (await res.json()) as {
          word?: string;
          translation?: string;
          phoneticUs?: string;
          phoneticUk?: string;
          etymologySummary?: string;
          etymologyMnemonic?: string;
          contextSentence?: string;
          contextSentenceZh?: string;
        };
        let patched = false;
        setVocabEntries((prev) =>
          prev.map((item) => {
            if (item.id !== entry.id) return item;
            const next: VocabEntry = { ...item };
            if (
              data.translation &&
              (!item.translation || item.translation.toLowerCase() === item.word.toLowerCase())
            ) {
              next.translation = data.translation;
              patched = true;
            }
            if (data.phoneticUs && !item.phoneticUs) {
              next.phoneticUs = data.phoneticUs;
              patched = true;
            }
            if (data.phoneticUk && !item.phoneticUk) {
              next.phoneticUk = data.phoneticUk;
              patched = true;
            }
            if (data.etymologySummary && !item.etymologySummary) {
              next.etymologySummary = data.etymologySummary;
              patched = true;
            }
            if (data.etymologyMnemonic && !item.etymologyMnemonic) {
              next.etymologyMnemonic = data.etymologyMnemonic;
              patched = true;
            }
            if (data.contextSentence && (!item.contextSentence || hasCjk(item.contextSentence))) {
              next.contextSentence = data.contextSentence;
              patched = true;
            }
            if (data.contextSentenceZh && !item.contextSentenceZh) {
              next.contextSentenceZh = data.contextSentenceZh;
              patched = true;
            }
            if (!patched) return item;
            next.updatedAt = Date.now();
            return next;
          }),
        );
        return patched;
      } catch {
        return false;
      } finally {
        vocabEnrichInFlightRef.current.delete(entry.id);
      }
    },
    [config.provider, config.targetLang, getEndpointForProvider, getModelForProvider],
  );

  // Silent one-time repair for any pre-existing incomplete entries in localStorage
  const autoEnrichRanRef = useRef(false);
  useEffect(() => {
    if (autoEnrichRanRef.current) return;
    autoEnrichRanRef.current = true;
    const incomplete = vocabEntriesRef.current.filter((e) => isVocabEntryIncomplete(e)).slice(0, 10);
    if (incomplete.length === 0) return;
    void (async () => {
      for (const item of incomplete) {
        await enrichSingleStudioVocab(item);
      }
    })();
  }, [enrichSingleStudioVocab]);

  const currentVocabEntry = useMemo(() => {
    const resolved = resolveEnglishVocabPair(sourceText, translatedText);
    const rawKey = resolved ? normalizeVocabKey(resolved.word) : '';
    const canonKey = wordInsights?.dictInfo?.canonicalWord
      ? normalizeVocabKey(wordInsights.dictInfo.canonicalWord)
      : '';
    if (!rawKey && !canonKey) return null;
    return vocabEntries.find((e) => e.id === canonKey || e.id === rawKey) || null;
  }, [sourceText, translatedText, vocabEntries, wordInsights?.dictInfo?.canonicalWord]);

  const vocabSavedIds = useMemo(() => new Set(vocabEntries.map((e) => e.id)), [vocabEntries]);

  const handleToggleCurrentVocabInBook = useCallback(
    (targetBookId: string) => {
      const resolved = resolveEnglishVocabPair(
        sourceText,
        translatedText,
        selectionMetaRef.current.contextSentence,
      );
      if (!resolved) return;
      const rawKey = normalizeVocabKey(resolved.word);
      const insightsMatch =
        wordInsights &&
        (normalizeVocabKey(wordInsights.word) === rawKey ||
          normalizeVocabKey(wordInsights.dictInfo?.inflectedFrom || '') === rawKey ||
          normalizeVocabKey(wordInsights.dictInfo?.canonicalWord || '') === rawKey)
          ? wordInsights
          : null;
      const canonicalWord = insightsMatch?.dictInfo?.canonicalWord || resolved.word;
      const key = normalizeVocabKey(canonicalWord);
      const defaultFavId = defaultFavoriteBookIdRef.current || 'my-favorites';
      const bookId = targetBookId || defaultFavId;
      const bookMeta = wordbooks.find((b) => b.id === bookId);
      const bookName = bookMeta?.name || (bookId === 'my-favorites' ? '我的生词本' : '单词本');

      const currentMemberIds = insightsMatch?.dictInfo?.inBooks?.map((b) => b.id) || [];
      const isCurrentlyInTarget =
        currentMemberIds.includes(bookId) ||
        (bookId === defaultFavId && vocabEntriesRef.current.some((e) => e.id === key || e.id === rawKey));

      // Evict stale client insights cache so live book membership stays accurate
      clientInsightsCache.current.delete(key);
      clientInsightsCache.current.delete(rawKey);

      if (isCurrentlyInTarget) {
        if (bookId === defaultFavId) {
          setVocabEntries((prev) => prev.filter((e) => e.id !== key && e.id !== rawKey));
        }
        setWordInsights((prev) =>
          prev && prev.dictInfo && normalizeVocabKey(prev.dictInfo.canonicalWord) === key
            ? {
                ...prev,
                dictInfo: {
                  ...prev.dictInfo,
                  inBooks: prev.dictInfo.inBooks.filter((b) => b.id !== bookId),
                },
              }
            : prev,
        );
        void fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words/${encodeURIComponent(canonicalWord)}`, {
          method: 'DELETE',
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data?.books) setWordbooks(data.books);
            if (data?.sqlite) setSqliteMeta(data.sqlite);
            if (vocabPrefsRef.current.activeBookId === bookId) {
              setActiveBookEntries((prev) => prev.filter((e) => e.word.toLowerCase() !== key));
            }
            showDownloadToast('ok', `已从「${bookName}」移除「${canonicalWord}」`);
          })
          .catch(() => {});
        return;
      }

      const now = Date.now();
      const srcTitle = selectionMetaRef.current.sourceTitle || 'Lumina 划词工作台';
      const formattedEtym = formatEtymologyForVocab(insightsMatch?.etymology);
      const ctxEn = resolved.contextSentence || insightsMatch?.exampleSentence || undefined;
      const ctxZh =
        !resolved.contextSentence && insightsMatch?.exampleSentenceZh
          ? insightsMatch.exampleSentenceZh
          : undefined;
      const entry: VocabEntry = {
        id: key,
        word: canonicalWord,
        translation: resolved.translation || insightsMatch?.quickTranslation?.trim() || '',
        phoneticUs: insightsMatch?.phoneticUs || undefined,
        phoneticUk: insightsMatch?.phoneticUk || undefined,
        contextSentence: ctxEn,
        contextSentenceZh: ctxZh,
        sourceTitle: srcTitle,
        sourceDomain: deriveSourceDomain(undefined, srcTitle),
        etymologySummary: formattedEtym.summary || undefined,
        etymologyMnemonic: formattedEtym.mnemonic || insightsMatch?.etymology?.mnemonic?.trim() || undefined,
        status: 'new',
        lookupCount: Math.max(1, getStudioRecentLookupCount(canonicalWord)),
        reviewCount: 0,
        nextReviewAt: now,
        createdAt: now,
        updatedAt: now,
      };
      if (bookId === defaultFavId) {
        setVocabEntries((prev) => [entry, ...prev.filter((e) => e.id !== key)]);
      }
      setWordInsights((prev) =>
        prev && prev.dictInfo && normalizeVocabKey(prev.dictInfo.canonicalWord) === key
          ? {
              ...prev,
              dictInfo: {
                ...prev.dictInfo,
                inBooks: prev.dictInfo.inBooks.some((b) => b.id === bookId)
                  ? prev.dictInfo.inBooks
                  : [
                      ...prev.dictInfo.inBooks,
                      {
                        id: bookId,
                        name: bookName,
                        status: 'new',
                        lookupCount: entry.lookupCount,
                      },
                    ],
              },
            }
          : prev,
      );
      void fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: entry.word,
          translation: entry.translation,
          phoneticUs: entry.phoneticUs,
          phoneticUk: entry.phoneticUk,
          etymologySummary: entry.etymologySummary,
          etymologyMnemonic: entry.etymologyMnemonic,
          sourceTitle: entry.sourceTitle,
          sourceDomain: entry.sourceDomain,
          customContextEn: entry.contextSentence,
          customContextZh: entry.contextSentenceZh,
          lookupCount: entry.lookupCount,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.books) setWordbooks(data.books);
          if (data?.sqlite) setSqliteMeta(data.sqlite);
          if (data?.entry && vocabPrefsRef.current.activeBookId === bookId) {
            setActiveBookEntries((prev) => [
              data.entry as BookWordEntry,
              ...prev.filter((e) => e.word.toLowerCase() !== key),
            ]);
          }
          showDownloadToast('ok', `已将「${canonicalWord}」收入「${bookName}」`);
        })
        .catch(() => {});
      if (isVocabEntryIncomplete(entry)) {
        void enrichSingleStudioVocab(entry);
      }
    },
    [
      clientInsightsCache,
      enrichSingleStudioVocab,
      selectionMetaRef,
      setWordInsights,
      showDownloadToast,
      sourceText,
      translatedText,
      wordInsights,
      wordbooks,
    ],
  );

  const handleToggleCurrentVocab = useCallback(() => {
    handleToggleCurrentVocabInBook(defaultFavoriteBookIdRef.current || 'my-favorites');
  }, [handleToggleCurrentVocabInBook]);

  const handleToggleVocabFromReader = useCallback(
    (payload: ReaderVocabSavePayload, targetBookId?: string, isCurrentlyInBook?: boolean) => {
      const resolved = resolveEnglishVocabPair(payload.word, payload.translation, payload.contextSentence);
      if (!resolved) return;
      const cleanWord = resolved.word;
      const key = normalizeVocabKey(cleanWord);
      const defaultFavId = defaultFavoriteBookIdRef.current || 'my-favorites';
      const bookId = targetBookId || defaultFavId;
      const bookMeta = wordbooks.find((b) => b.id === bookId);
      const bookName = bookMeta?.name || (bookId === 'my-favorites' ? '我的生词本' : '单词本');
      const shouldRemove =
        typeof isCurrentlyInBook === 'boolean'
          ? isCurrentlyInBook
          : bookId === defaultFavId && vocabEntriesRef.current.some((e) => e.id === key);

      clientInsightsCache.current.delete(key);

      if (shouldRemove) {
        if (bookId === defaultFavId) {
          setVocabEntries((prev) => prev.filter((e) => e.id !== key));
        }
        void fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words/${encodeURIComponent(cleanWord)}`, {
          method: 'DELETE',
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data?.books) setWordbooks(data.books);
            if (data?.sqlite) setSqliteMeta(data.sqlite);
            if (vocabPrefsRef.current.activeBookId === bookId) {
              setActiveBookEntries((prev) => prev.filter((e) => e.word.toLowerCase() !== key));
            }
            showDownloadToast('ok', `已从「${bookName}」移除「${cleanWord}」`);
          })
          .catch(() => {});
        return;
      }

      const now = Date.now();
      const srcTitle = payload.sourceTitle?.trim() || 'Lumina 双语文档阅读器';
      const entry: VocabEntry = {
        id: key,
        word: cleanWord,
        translation: resolved.translation || '',
        phoneticUs: payload.phoneticUs || undefined,
        phoneticUk: payload.phoneticUk || undefined,
        contextSentence: resolved.contextSentence || undefined,
        contextSentenceZh: payload.contextSentenceZh?.trim() || undefined,
        sourceTitle: srcTitle,
        sourceDomain: deriveSourceDomain(undefined, srcTitle),
        etymologySummary: payload.etymologySummary?.trim() || undefined,
        etymologyMnemonic: payload.etymologyMnemonic?.trim() || undefined,
        tags: ['文档阅读'],
        status: 'new',
        lookupCount: Math.max(1, getStudioRecentLookupCount(cleanWord)),
        reviewCount: 0,
        nextReviewAt: now,
        createdAt: now,
        updatedAt: now,
      };
      if (bookId === defaultFavId) {
        setVocabEntries((prev) => [entry, ...prev.filter((e) => e.id !== key)]);
      }
      void fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: entry.word,
          translation: entry.translation,
          phoneticUs: entry.phoneticUs,
          phoneticUk: entry.phoneticUk,
          etymologySummary: entry.etymologySummary,
          etymologyMnemonic: entry.etymologyMnemonic,
          tags: entry.tags,
          sourceTitle: entry.sourceTitle,
          sourceDomain: entry.sourceDomain,
          customContextEn: entry.contextSentence,
          customContextZh: entry.contextSentenceZh,
          lookupCount: entry.lookupCount,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.books) setWordbooks(data.books);
          if (data?.sqlite) setSqliteMeta(data.sqlite);
          if (data?.entry && vocabPrefsRef.current.activeBookId === bookId) {
            setActiveBookEntries((prev) => [
              data.entry as BookWordEntry,
              ...prev.filter((e) => e.word.toLowerCase() !== key),
            ]);
          }
          showDownloadToast('ok', `已将「${cleanWord}」收入「${bookName}」`);
        })
        .catch(() => {});
      if (isVocabEntryIncomplete(entry)) {
        void enrichSingleStudioVocab(entry);
      }
    },
    [clientInsightsCache, enrichSingleStudioVocab, showDownloadToast, wordbooks],
  );

  const handleInspectWordInDict = useCallback(
    (word: string) => {
      const clean = word.trim();
      if (!clean) return;
      setPopoverOpen(false);
      setExternalLookupRequest({ word: clean, seq: Date.now() });
      document.getElementById('vocab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [setPopoverOpen],
  );

  // Multi-Wordbook SQLite CRUD & Study Actions
  const handleSelectWordbook = useCallback(
    (bookId: string) => {
      handleUpdateVocabPrefs({ activeBookId: bookId });
    },
    [handleUpdateVocabPrefs],
  );

  const handleSetDefaultFavoriteBook = useCallback(
    (bookId: string) => {
      handleUpdateVocabPrefs({ defaultFavoriteBookId: bookId });
    },
    [handleUpdateVocabPrefs],
  );

  const handleSetDefaultFavoriteBookWithToast = useCallback(
    (bookId: string) => {
      handleUpdateVocabPrefs({ defaultFavoriteBookId: bookId });
      const targetName = wordbooks.find((b) => b.id === bookId)?.name || '我的生词本';
      showDownloadToast('ok', `默认收藏词本已设为「${targetName}」`);
    },
    [handleUpdateVocabPrefs, showDownloadToast, wordbooks],
  );

  const handleCreateWordbook = useCallback(
    async (input: {
      name: string;
      category: WordbookCategory;
      description: string;
      setAsDefault?: boolean;
    }) => {
      const res = await fetch('/api/vocab/books', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: input.name,
          category: input.category,
          description: input.description,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建单词本失败');
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      if (data.book?.id) {
        handleUpdateVocabPrefs({
          activeBookId: data.book.id,
          activeCategory: 'all',
          ...(input.setAsDefault ? { defaultFavoriteBookId: data.book.id } : {}),
        });
      }
    },
    [handleUpdateVocabPrefs],
  );

  const handleUpdateWordbook = useCallback(
    async (bookId: string, patch: { name: string; category: WordbookCategory; description: string }) => {
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '更新单词本失败');
      if (data.books) setWordbooks(data.books);
    },
    [],
  );

  const handleDeleteWordbook = useCallback(
    async (bookId: string) => {
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '删除单词本失败');
      clientInsightsCache.current.clear();
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      const prefPatch: Partial<VocabUserPrefs> = {};
      if (vocabPrefsRef.current.activeBookId === bookId) {
        prefPatch.activeBookId = 'my-favorites';
      }
      if (vocabPrefsRef.current.defaultFavoriteBookId === bookId) {
        prefPatch.defaultFavoriteBookId = 'my-favorites';
      }
      if (Object.keys(prefPatch).length > 0) {
        handleUpdateVocabPrefs(prefPatch);
      }
    },
    [clientInsightsCache, handleUpdateVocabPrefs],
  );

  const handleResetBookProgress = useCallback(
    async (bookId: string) => {
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/reset`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '重置进度失败');
      clientInsightsCache.current.clear();
      if (data.books) setWordbooks(data.books);
      if (vocabPrefsRef.current.activeBookId === bookId) {
        await loadBookWords(bookId);
      }
    },
    [clientInsightsCache, loadBookWords],
  );

  const patchBookWord = useCallback(
    async (
      bookId: string,
      word: string,
      payload: { grade?: VocabSrsGrade; status?: VocabStatus; tags?: string[]; userNote?: string },
    ) => {
      const res = await fetch(
        `/api/vocab/books/${encodeURIComponent(bookId)}/words/${encodeURIComponent(word)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      if (!res.ok) return;
      clientInsightsCache.current.delete(word.toLowerCase());
      const data = (await res.json()) as { entry?: BookWordEntry; books?: WordbookSummary[] };
      if (data.books) setWordbooks(data.books);
      if (data.entry) {
        const updated = data.entry;
        if (vocabPrefsRef.current.activeBookId === bookId) {
          setActiveBookEntries((prev) =>
            prev.map((e) => (e.word.toLowerCase() === updated.word.toLowerCase() ? updated : e)),
          );
        }
        if (bookId === defaultFavoriteBookIdRef.current) {
          const mapped = bookWordToVocabEntry(updated);
          setVocabEntries((prev) => prev.map((e) => (e.id === mapped.id ? mapped : e)));
        }
      }
    },
    [clientInsightsCache],
  );

  const handleGradeBookWord = useCallback(
    async (word: string, grade: VocabSrsGrade, bookIdOverride?: string) => {
      await patchBookWord(bookIdOverride || vocabPrefsRef.current.activeBookId || 'my-favorites', word, { grade });
    },
    [patchBookWord],
  );

  const handleSetBookWordStatus = useCallback(
    async (word: string, status: VocabStatus) => {
      await patchBookWord(vocabPrefsRef.current.activeBookId || 'my-favorites', word, { status });
    },
    [patchBookWord],
  );

  const handleMarkFavMastered = useCallback(
    (id: string) => {
      const target = vocabEntriesRef.current.find((e) => e.id === id);
      const word = target?.word || id;
      void patchBookWord(defaultFavoriteBookIdRef.current || 'my-favorites', word, { status: 'mastered' });
    },
    [patchBookWord],
  );

  const handleUpdateBookWordTags = useCallback(
    async (word: string, tags: string[]) => {
      const clean = sanitizeVocabTags(tags);
      await patchBookWord(vocabPrefsRef.current.activeBookId || 'my-favorites', word, { tags: clean });
    },
    [patchBookWord],
  );

  const handleUpdateBookWordNote = useCallback(
    async (word: string, userNote: string) => {
      await patchBookWord(vocabPrefsRef.current.activeBookId || 'my-favorites', word, { userNote });
    },
    [patchBookWord],
  );

  const handleDeleteBookWord = useCallback(
    async (word: string) => {
      const bookId = vocabPrefsRef.current.activeBookId || 'my-favorites';
      const res = await fetch(
        `/api/vocab/books/${encodeURIComponent(bookId)}/words/${encodeURIComponent(word)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) return;
      const data = (await res.json()) as { books?: WordbookSummary[]; sqlite?: SqlitePackageMeta };
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      const lower = word.toLowerCase();
      clientInsightsCache.current.delete(lower);
      setActiveBookEntries((prev) => prev.filter((e) => e.word.toLowerCase() !== lower));
      if (bookId === defaultFavoriteBookIdRef.current) {
        setVocabEntries((prev) => prev.filter((e) => e.id !== normalizeVocabKey(word)));
      }
    },
    [clientInsightsCache],
  );

  const handleCopyOrMoveWord = useCallback(
    async (word: string, toBookId: string, move: boolean) => {
      const fromBookId = vocabPrefsRef.current.activeBookId || 'my-favorites';
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(fromBookId)}/copy-word`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word, toBookId, move }),
      });
      if (!res.ok) return;
      clientInsightsCache.current.delete(word.toLowerCase());
      const data = (await res.json()) as { books?: WordbookSummary[]; sqlite?: SqlitePackageMeta };
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      await loadBookWords(fromBookId);
    },
    [clientInsightsCache, loadBookWords],
  );

  const handleAddDictWordToBook = useCallback(
    async (dictWord: DictionaryWord, targetBookId: string) => {
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(targetBookId)}/words`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: dictWord.word,
          translation: dictWord.translation,
          definition: dictWord.definition,
          phoneticUk: dictWord.phoneticUk,
          phoneticUs: dictWord.phoneticUs,
          pos: dictWord.pos,
          exchange: dictWord.exchange,
          tag: dictWord.tag,
          etymologySummary: dictWord.etymologySummary,
          etymologyMnemonic: dictWord.etymologyMnemonic,
          sourceTitle: 'ECDICT 词典速查',
        }),
      });
      if (!res.ok) return;
      clientInsightsCache.current.delete(dictWord.word.toLowerCase());
      const data = (await res.json()) as {
        entry?: BookWordEntry;
        books?: WordbookSummary[];
        sqlite?: SqlitePackageMeta;
      };
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      if (vocabPrefsRef.current.activeBookId === targetBookId) {
        await loadBookWords(targetBookId);
      }
      if (targetBookId === defaultFavoriteBookIdRef.current && data.entry) {
        const mapped = bookWordToVocabEntry(data.entry);
        setVocabEntries((prev) => [mapped, ...prev.filter((e) => e.id !== mapped.id)]);
      }
    },
    [clientInsightsCache, loadBookWords],
  );

  const handleImportBookContent = useCallback(
    async (content: string, format: 'json' | 'csv' | 'txt') => {
      const bookId = vocabPrefsRef.current.activeBookId || 'my-favorites';
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, format }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '导入词表失败');
      clientInsightsCache.current.clear();
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      await loadBookWords(bookId);
      return {
        importedCount: Number(data.importedCount || 0),
        matchedBaseCount: Number(data.matchedBaseCount || 0),
      };
    },
    [clientInsightsCache, loadBookWords],
  );

  return {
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
  };
}
