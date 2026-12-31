// Lumina Translate MV3 Worker Module — Vocabulary Book Storage, SRS & Enrichment

// ─────────────────────────────────────────────────────────────────────────────
// Vocabulary Book Storage & SRS Helpers (chrome.storage.local)
// ─────────────────────────────────────────────────────────────────────────────
const VOCAB_STORAGE_KEY = 'luminaVocab';
const VOCAB_SETTINGS_KEY = 'luminaVocabSettings';
const DAY_MS = 24 * 60 * 60 * 1000;

function normalizeVocabKey(text) {
  return String(text || '')
    .trim()
    .replace(/^[\s"'`“”‘’.,!?;:()[\]{}<>]+|[\s"'`“”‘’.,!?;:()[\]{}<>]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function isVocabEligibleText(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^[\s"'`“”‘’.,!?;:()[\]{}<>]+|[\s"'`“”‘’.,!?;:()[\]{}<>]+$/g, '');
  if (!cleaned || cleaned.length > 64) return false;
  if (/[\r\n]/.test(cleaned)) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 6;
}

function sanitizeHttpUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 500);
    }
  } catch {
    // ignore invalid URLs
  }
  return '';
}

const VOCAB_LOOKUP_HISTORY_KEY = 'luminaLookupHistory';
const LOOKUP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function deriveSourceDomain(sourceUrl, sourceTitle) {
  if (sourceUrl) {
    try {
      const parsed = new URL(sourceUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.hostname.replace(/^www\./i, '').slice(0, 80);
      }
    } catch {
      // ignore invalid URL
    }
  }
  const cleanTitle = String(sourceTitle || '').trim();
  return cleanTitle ? cleanTitle.slice(0, 60) : '';
}

function sanitizeVocabTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const clean = String(item || '')
      .trim()
      .replace(/^#+/, '')
      .replace(/\s+/g, ' ')
      .slice(0, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 6) break;
  }
  return out;
}

const VOCAB_CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;

function cleanEnglishVocabTerm(raw) {
  return String(raw || '')
    .trim()
    .replace(/^[\s"'`“”‘’.,!?;:()[\]{}<>]+|[\s"'`“”‘’.,!?;:()[\]{}<>]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 64);
}

function isEnglishVocabTerm(raw) {
  const cleaned = cleanEnglishVocabTerm(raw);
  if (!cleaned || cleaned.length < 2 || cleaned.length > 64) return false;
  if (/[\r\n]/.test(cleaned) || VOCAB_CJK_RE.test(cleaned)) return false;
  if (!/[a-zA-Z]/.test(cleaned)) return false;
  if (/:\/\/|@/.test(cleaned)) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 6;
}

function sanitizeVocabEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let word = cleanEnglishVocabTerm(raw.word || '');
  let translation = String(raw.translation || '').trim().slice(0, 320);
  let contextSentence = raw.contextSentence ? String(raw.contextSentence).trim().slice(0, 320) : '';
  let contextSentenceZh = raw.contextSentenceZh ? String(raw.contextSentenceZh).trim().slice(0, 320) : '';

  // Strictly English Vocabulary Book: auto-swap legacy Chinese-headed entries (e.g. 默契 / tacit agreement)
  if (!isEnglishVocabTerm(word)) {
    if (VOCAB_CJK_RE.test(word) && isEnglishVocabTerm(translation)) {
      const origZh = word;
      word = cleanEnglishVocabTerm(translation);
      translation = origZh;
      if (contextSentence && VOCAB_CJK_RE.test(contextSentence)) {
        // Clear mismatched Chinese-only context so enrichment fetches a paired EN + ZH bilingual sentence
        contextSentence = '';
      }
    } else {
      return null;
    }
  }

  if (contextSentence && VOCAB_CJK_RE.test(contextSentence)) {
    if (!contextSentenceZh) contextSentenceZh = contextSentence;
    contextSentence = '';
  }

  const id = normalizeVocabKey(word);
  if (!id || !word) return null;
  const now = Date.now();
  const status = raw.status === 'mastered' || raw.status === 'learning' ? raw.status : 'new';
  const sourceTitle = raw.sourceTitle ? String(raw.sourceTitle).trim().slice(0, 120) : '';
  const sourceUrl = sanitizeHttpUrl(raw.sourceUrl);
  const sourceDomain =
    typeof raw.sourceDomain === 'string' && raw.sourceDomain.trim()
      ? raw.sourceDomain.trim().slice(0, 80)
      : deriveSourceDomain(sourceUrl, sourceTitle);
  return {
    id,
    word,
    translation,
    phoneticUs: raw.phoneticUs ? String(raw.phoneticUs).trim().slice(0, 80) : '',
    phoneticUk: raw.phoneticUk ? String(raw.phoneticUk).trim().slice(0, 80) : '',
    etymologySummary: raw.etymologySummary ? String(raw.etymologySummary).trim().slice(0, 220) : '',
    etymologyMnemonic: raw.etymologyMnemonic ? String(raw.etymologyMnemonic).trim().slice(0, 220) : '',
    contextSentence,
    contextSentenceZh,
    sourceTitle,
    sourceUrl,
    sourceDomain,
    tags: sanitizeVocabTags(raw.tags),
    status,
    lookupCount: Math.max(1, Math.min(999, Math.round(Number(raw.lookupCount) || 1))),
    intervalDays: Math.max(0, Math.min(365, Math.round(Number(raw.intervalDays) || 0))),
    repetitions: Math.max(0, Math.min(999, Math.round(Number(raw.repetitions) || 0))),
    reviewCount: Math.max(0, Math.min(999, Math.round(Number(raw.reviewCount ?? raw.reps ?? raw.repetitions) || 0))),
    ...(Number.isFinite(Number(raw.stability)) && Number(raw.stability) > 0
      ? { stability: Number(raw.stability) }
      : {}),
    ...(Number.isFinite(Number(raw.difficulty)) && Number(raw.difficulty) > 0
      ? { difficulty: Number(raw.difficulty) }
      : {}),
    ...(Number.isFinite(Number(raw.reps))
      ? { reps: Math.max(0, Math.min(999, Math.round(Number(raw.reps)))) }
      : {}),
    ...(Number.isFinite(Number(raw.lapses))
      ? { lapses: Math.max(0, Math.min(999, Math.round(Number(raw.lapses)))) }
      : {}),
    ...(raw.fsrsState === 'new' || raw.fsrsState === 'learning' || raw.fsrsState === 'review' || raw.fsrsState === 'relearning'
      ? { fsrsState: raw.fsrsState }
      : {}),
    ...(Number.isFinite(Number(raw.lastReviewAt)) && Number(raw.lastReviewAt) > 0
      ? { lastReviewAt: Number(raw.lastReviewAt) }
      : {}),
    nextReviewAt: Number.isFinite(Number(raw.nextReviewAt)) ? Number(raw.nextReviewAt) : now,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : now,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : now
  };
}

function applyVocabSrsGrade(entry, grade) {
  const now = Date.now();
  const scheduled = globalThis.LuminaCore.fsrs.scheduleFsrsGrade(
    {
      stability: entry.stability,
      difficulty: entry.difficulty,
      reps: entry.reps ?? entry.repetitions ?? entry.reviewCount ?? 0,
      lapses: entry.lapses ?? 0,
      state: entry.fsrsState,
      status: entry.status,
      lastReviewAt: entry.lastReviewAt ?? entry.updatedAt,
      nextReviewAt: entry.nextReviewAt
    },
    grade,
    now
  );
  return {
    ...entry,
    status: scheduled.status,
    stability: scheduled.card.stability,
    difficulty: scheduled.card.difficulty,
    reps: scheduled.card.reps,
    lapses: scheduled.card.lapses,
    fsrsState: scheduled.card.state,
    lastReviewAt: scheduled.card.lastReviewAt,
    repetitions: scheduled.card.reps,
    reviewCount: scheduled.card.reps,
    intervalDays: Math.max(0, Math.round(scheduled.intervalDays)),
    nextReviewAt: scheduled.card.nextReviewAt,
    updatedAt: now
  };
}

async function getVocabState() {
  const res = await chrome.storage.local.get([VOCAB_STORAGE_KEY, VOCAB_SETTINGS_KEY]);
  const rawList = Array.isArray(res?.[VOCAB_STORAGE_KEY]) ? res[VOCAB_STORAGE_KEY] : [];
  const entries = rawList.map(sanitizeVocabEntry).filter(Boolean);
  const rawSettings = res?.[VOCAB_SETTINGS_KEY] && typeof res[VOCAB_SETTINGS_KEY] === 'object' ? res[VOCAB_SETTINGS_KEY] : {};
  const settings = {
    highlightEnabled: rawSettings.highlightEnabled !== false,
    disabledHosts: Array.isArray(rawSettings.disabledHosts)
      ? Array.from(new Set(rawSettings.disabledHosts.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean))).slice(0, 200)
      : []
  };
  return { entries, settings };
}

async function syncWordMemoryAndHighlightSet(entries) {
  try {
    const activeKeys = new Set();
    const highlightWords = [];
    const entryMap = new Map();
    for (const e of entries) {
      const key = normalizeVocabKey(e.word);
      if (!key) continue;
      activeKeys.add(key);
      entryMap.set(key, e);
      if (e.status !== 'mastered') highlightWords.push(key);
    }

    const db = await globalThis.LuminaCore.db.openLuminaDb();
    const existingList = await new Promise((resolve) => {
      try {
        const tx = db.transaction('word_memory', 'readonly');
        const req = tx.objectStore('word_memory').getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    const existingMap = new Map();
    const toWrite = [];

    for (const rec of existingList) {
      if (!rec || !rec.word) continue;
      const key = String(rec.word).trim().toLowerCase();
      existingMap.set(key, rec);
      if (rec.isFavorited && !activeKeys.has(key)) {
        toWrite.push({
          ...rec,
          word: key,
          isFavorited: 0,
          updatedAt: Date.now()
        });
      }
    }

    for (const [key, e] of entryMap.entries()) {
      const existing = existingMap.get(key);
      const card = globalThis.LuminaCore.fsrs.normalizeFsrsCard({
        stability: e.stability,
        difficulty: e.difficulty,
        reps: e.reps ?? e.repetitions ?? 0,
        lapses: e.lapses ?? 0,
        state: e.fsrsState,
        status: e.status,
        lastReviewAt: e.lastReviewAt ?? e.updatedAt,
        nextReviewAt: e.nextReviewAt
      });
      toWrite.push({
        ...(existing || {}),
        word: key,
        displayWord: e.word,
        translation: e.translation || existing?.translation || '',
        phoneticUs: e.phoneticUs || existing?.phoneticUs || '',
        phoneticUk: e.phoneticUk || existing?.phoneticUk || '',
        contextSentence: e.contextSentence || existing?.contextSentence || '',
        contextSentenceZh: e.contextSentenceZh || existing?.contextSentenceZh || '',
        sourceTitle: e.sourceTitle || existing?.sourceTitle || '',
        sourceUrl: e.sourceUrl || existing?.sourceUrl || '',
        sourceDomain: e.sourceDomain || existing?.sourceDomain || '',
        etymologySummary: e.etymologySummary || existing?.etymologySummary || '',
        etymologyMnemonic: e.etymologyMnemonic || existing?.etymologyMnemonic || '',
        tags: e.tags || existing?.tags || [],
        status: e.status,
        stability: card.stability,
        difficulty: card.difficulty,
        reps: card.reps,
        lapses: card.lapses,
        state: card.state,
        lastReviewAt: card.lastReviewAt,
        nextReviewAt: card.nextReviewAt,
        reviewCount: card.reps,
        lookupCount: Math.max(e.lookupCount || 1, existing?.lookupCount || 0),
        isFavorited: 1,
        createdAt: existing?.createdAt || e.createdAt || Date.now(),
        updatedAt: e.updatedAt || Date.now()
      });
    }

    if (toWrite.length > 0) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('word_memory', 'readwrite');
        const store = tx.objectStore('word_memory');
        for (const rec of toWrite) {
          store.put(rec);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('word_memory sync failed'));
        tx.onabort = () => reject(tx.error || new Error('word_memory sync aborted'));
      });
    }

    await chrome.storage.local.set({ luminaHighlightSet: highlightWords });
  } catch {
    // Non-fatal background sync
  }
}

async function saveVocabEntries(entries) {
  const sorted = entries.slice(0, 2000).sort((a, b) => b.updatedAt - a.updatedAt);
  await chrome.storage.local.set({ [VOCAB_STORAGE_KEY]: sorted });
  void syncWordMemoryAndHighlightSet(sorted);
  return sorted;
}

function isVocabEntryMissingFields(entry) {
  if (!entry) return false;
  const cleanWord = normalizeVocabKey(entry.word);
  const cleanTrans = String(entry.translation || '').trim().toLowerCase();
  const missingTrans = !cleanTrans || cleanTrans === cleanWord;
  const lookupWord = normalizeLookupEnglishWord(entry.word);
  const missingPhonetic = Boolean(lookupWord) && !entry.phoneticUs;
  const missingEtym = Boolean(lookupWord) && lookupWord.length >= 3 && !entry.etymologySummary && !entry.etymologyMnemonic;
  const missingContextEn = !entry.contextSentence || VOCAB_CJK_RE.test(entry.contextSentence);
  const missingContextZh = !entry.contextSentenceZh;
  return missingTrans || missingPhonetic || missingEtym || missingContextEn || missingContextZh;
}

async function translateFreeVocabHelper(text, targetLang) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  try {
    return String((await translateWithBing(clean, targetLang)) || '').trim();
  } catch {
    try {
      return String((await translateWithGoogleFree(clean, targetLang)) || '').trim();
    } catch {
      return '';
    }
  }
}

async function computeVocabEnrichment(entry, settings) {
  const lookupWord = normalizeLookupEnglishWord(entry.word);
  const cleanWord = normalizeVocabKey(entry.word);
  const cleanTrans = String(entry.translation || '').trim();
  const needsTrans = !cleanTrans || cleanTrans.toLowerCase() === cleanWord;
  const hasEnContext = Boolean(entry.contextSentence) && !VOCAB_CJK_RE.test(entry.contextSentence);
  const needsDict =
    isEnglishVocabTerm(entry.word) &&
    (!entry.phoneticUs || !entry.phoneticUk || needsTrans || !hasEnContext || !entry.contextSentenceZh);
  const needsEtym = Boolean(lookupWord) && lookupWord.length >= 3 && (!entry.etymologySummary || !entry.etymologyMnemonic);

  const [dictMeta, etymology] = await Promise.all([
    needsDict
      ? fetchDualPhonetics(entry.word)
      : Promise.resolve({
          phoneticUs: '',
          phoneticUk: '',
          quickTranslation: '',
          exampleSentence: '',
          exampleSentenceZh: ''
        }),
    needsEtym
      ? fetchWordEtymology(settings, settings.provider, lookupWord)
      : Promise.resolve(null)
  ]);

  let translation = !needsTrans ? cleanTrans : '';
  if (!translation && dictMeta.quickTranslation) {
    translation = dictMeta.quickTranslation;
  }
  if (!translation && isEnglishVocabTerm(entry.word)) {
    translation = await translateFreeVocabHelper(entry.word, 'zh-CN');
  }

  let contextSentence = hasEnContext ? entry.contextSentence : '';
  let contextSentenceZh = entry.contextSentenceZh || '';
  if (!contextSentence && dictMeta.exampleSentence) {
    contextSentence = dictMeta.exampleSentence;
    if (dictMeta.exampleSentenceZh) {
      contextSentenceZh = dictMeta.exampleSentenceZh;
    }
  }
  if (contextSentence && !contextSentenceZh) {
    contextSentenceZh = await translateFreeVocabHelper(contextSentence, 'zh-CN');
  } else if (!contextSentence && contextSentenceZh) {
    contextSentence = await translateFreeVocabHelper(contextSentenceZh, 'en-US');
  }

  let etymologySummary = entry.etymologySummary || '';
  let etymologyMnemonic = entry.etymologyMnemonic || '';
  if (etymology) {
    if (!etymologySummary && Array.isArray(etymology.parts) && etymology.parts.length > 0) {
      etymologySummary = etymology.parts
        .map((p) => (p.gloss ? `${p.text}(${p.gloss})` : p.text))
        .join(' + ')
        .slice(0, 220);
    }
    if (!etymologyMnemonic && etymology.mnemonic) {
      etymologyMnemonic = String(etymology.mnemonic).trim().slice(0, 220);
    }
  }

  return {
    translation: translation || entry.translation || '',
    phoneticUs: entry.phoneticUs || dictMeta.phoneticUs || '',
    phoneticUk: entry.phoneticUk || dictMeta.phoneticUk || '',
    etymologySummary,
    etymologyMnemonic,
    contextSentence,
    contextSentenceZh
  };
}

async function enrichVocabEntryById(id) {
  const key = normalizeVocabKey(id);
  if (!key) return null;
  const { entries } = await getVocabState();
  const target = entries.find((e) => e.id === key);
  if (!target || !isVocabEntryMissingFields(target)) return target || null;
  const settings = await getSettings();
  const patch = await computeVocabEnrichment(target, settings);
  const latest = await getVocabState();
  const idx = latest.entries.findIndex((e) => e.id === key);
  if (idx < 0) return null;
  const merged = sanitizeVocabEntry({
    ...latest.entries[idx],
    translation: latest.entries[idx].translation || patch.translation,
    phoneticUs: latest.entries[idx].phoneticUs || patch.phoneticUs,
    phoneticUk: latest.entries[idx].phoneticUk || patch.phoneticUk,
    etymologySummary: latest.entries[idx].etymologySummary || patch.etymologySummary,
    etymologyMnemonic: latest.entries[idx].etymologyMnemonic || patch.etymologyMnemonic,
    contextSentence: latest.entries[idx].contextSentence || patch.contextSentence,
    contextSentenceZh: latest.entries[idx].contextSentenceZh || patch.contextSentenceZh,
    updatedAt: Date.now()
  });
  if (!merged) return null;
  const next = latest.entries.slice();
  next[idx] = merged;
  await saveVocabEntries(next);
  return merged;
}

async function handleVocabEnrichAll() {
  const { entries } = await getVocabState();
  const dedupMap = new Map();
  for (const item of entries) {
    if (!dedupMap.has(item.id)) dedupMap.set(item.id, item);
  }
  const cleanEntries = Array.from(dedupMap.values());
  const incomplete = cleanEntries.filter(isVocabEntryMissingFields).slice(0, 40);
  if (incomplete.length === 0) {
    const saved = await saveVocabEntries(cleanEntries);
    return { enrichedCount: 0, entries: saved };
  }
  const settings = await getSettings();
  const patchMap = new Map();
  for (let i = 0; i < incomplete.length; i += 4) {
    const batch = incomplete.slice(i, i + 4);
    const results = await Promise.all(
      batch.map(async (item) => {
        try {
          const patch = await computeVocabEnrichment(item, settings);
          return { id: item.id, patch };
        } catch {
          return null;
        }
      })
    );
    for (const r of results) {
      if (r) patchMap.set(r.id, r.patch);
    }
  }
  const latest = await getVocabState();
  const latestDedup = new Map();
  for (const item of latest.entries) {
    if (!latestDedup.has(item.id)) latestDedup.set(item.id, item);
  }
  let enrichedCount = 0;
  const next = Array.from(latestDedup.values()).map((entry) => {
    const patch = patchMap.get(entry.id);
    if (!patch) return entry;
    const updated = sanitizeVocabEntry({
      ...entry,
      translation: entry.translation || patch.translation,
      phoneticUs: entry.phoneticUs || patch.phoneticUs,
      phoneticUk: entry.phoneticUk || patch.phoneticUk,
      etymologySummary: entry.etymologySummary || patch.etymologySummary,
      etymologyMnemonic: entry.etymologyMnemonic || patch.etymologyMnemonic,
      contextSentence: entry.contextSentence || patch.contextSentence,
      contextSentenceZh: entry.contextSentenceZh || patch.contextSentenceZh,
      updatedAt: Date.now()
    });
    if (updated) {
      enrichedCount += 1;
      return updated;
    }
    return entry;
  });
  const saved = await saveVocabEntries(next);
  return { enrichedCount, entries: saved };
}

async function handleVocabTrackLookup(payload) {
  const word = cleanEnglishVocabTerm(payload?.word || '');
  const key = normalizeVocabKey(word);
  if (!key || !isEnglishVocabTerm(word)) return { recentCount: 0, shouldHint: false };
  const now = Date.now();
  const cutoff = now - LOOKUP_WINDOW_MS;
  const res = await chrome.storage.local.get(VOCAB_LOOKUP_HISTORY_KEY);
  const rawMap = res?.[VOCAB_LOOKUP_HISTORY_KEY] && typeof res[VOCAB_LOOKUP_HISTORY_KEY] === 'object'
    ? res[VOCAB_LOOKUP_HISTORY_KEY]
    : {};
  const pruned = {};
  for (const [k, stamps] of Object.entries(rawMap)) {
    if (!Array.isArray(stamps)) continue;
    const recent = stamps.filter((t) => typeof t === 'number' && t >= cutoff).slice(-20);
    if (recent.length > 0) pruned[k] = recent;
  }
  const cur = pruned[key] || [];
  if (cur.length === 0 || now - cur[cur.length - 1] > 15000) {
    cur.push(now);
  }
  pruned[key] = cur.slice(-20);
  const allKeys = Object.keys(pruned);
  if (allKeys.length > 500) {
    allKeys.slice(0, allKeys.length - 500).forEach((k) => delete pruned[k]);
  }
  await chrome.storage.local.set({ [VOCAB_LOOKUP_HISTORY_KEY]: pruned });
  const recentCount = pruned[key].length;
  return { recentCount, shouldHint: recentCount >= 3 };
}

async function handleVocabToggle(payload) {
  let word = String(payload?.word || '').trim();
  let translation = String(payload?.translation || '').trim();
  let contextSentence = String(payload?.contextSentence || '').trim();
  let contextSentenceZh = String(payload?.contextSentenceZh || '').trim();

  // Strictly English Vocabulary Book: if user highlighted Chinese, save the English translation as headword
  if (!isEnglishVocabTerm(word)) {
    if (VOCAB_CJK_RE.test(word) && isEnglishVocabTerm(translation)) {
      const origZh = word;
      word = cleanEnglishVocabTerm(translation);
      translation = origZh;
      if (contextSentence && VOCAB_CJK_RE.test(contextSentence)) {
        contextSentence = '';
      }
    } else {
      throw new Error('英文单词本仅支持收藏英文单词或 6 词以内英文短语');
    }
  } else {
    word = cleanEnglishVocabTerm(word);
  }

  if (contextSentence && VOCAB_CJK_RE.test(contextSentence)) {
    if (!contextSentenceZh) contextSentenceZh = contextSentence;
    contextSentence = '';
  }

  const key = normalizeVocabKey(word);
  if (!key) {
    throw new Error('英文单词本仅支持收藏英文单词或 6 词以内英文短语');
  }

  // Respect explicit payload.bookId or persisted defaultFavoriteBookId in luminaExtVocabPrefs
  let targetBookId = String(payload?.bookId || '').trim();
  let storedCustomBooks = null;
  let storedPresetOverrides = {};
  try {
    const prefStore = await chrome.storage.local.get([
      'luminaExtVocabPrefs',
      'luminaExtCustomBooks',
      PRESET_BOOK_OVERRIDES_KEY
    ]);
    if (!targetBookId) {
      const prefFav = prefStore?.luminaExtVocabPrefs?.defaultFavoriteBookId;
      targetBookId = typeof prefFav === 'string' && prefFav.trim() ? prefFav.trim() : 'my-favorites';
    }
    if (Array.isArray(prefStore?.luminaExtCustomBooks)) {
      storedCustomBooks = prefStore.luminaExtCustomBooks;
    }
    if (
      prefStore?.[PRESET_BOOK_OVERRIDES_KEY] &&
      typeof prefStore[PRESET_BOOK_OVERRIDES_KEY] === 'object'
    ) {
      storedPresetOverrides = { ...prefStore[PRESET_BOOK_OVERRIDES_KEY] };
    }
  } catch {
    if (!targetBookId) targetBookId = 'my-favorites';
  }

  // Case 1: Custom wordbook
  if (targetBookId && targetBookId !== 'my-favorites' && Array.isArray(storedCustomBooks)) {
    const bookIdx = storedCustomBooks.findIndex((b) => b && b.id === targetBookId);
    if (bookIdx >= 0) {
      const book = storedCustomBooks[bookIdx];
      const existingWords = Array.isArray(book.words) ? book.words : [];
      const existsIdx = existingWords.findIndex((item) => {
        const w = Array.isArray(item) ? item[0] : item;
        return normalizeVocabKey(w) === key;
      });
      let nextWords;
      let saved;
      if (existsIdx >= 0) {
        nextWords = existingWords.filter((_, i) => i !== existsIdx);
        saved = false;
      } else {
        const chapter =
          String(payload?.sourceTitle || '划词收藏')
            .trim()
            .slice(0, 28) || '划词收藏';
        nextWords = [[word, chapter], ...existingWords];
        saved = true;
      }
      const nextBooks = storedCustomBooks.map((b, i) =>
        i === bookIdx ? { ...b, words: nextWords } : b
      );
      await chrome.storage.local.set({ luminaExtCustomBooks: nextBooks });
      return {
        saved,
        bookId: book.id,
        bookName: String(book.name || '自定义单词本'),
        entry: saved ? { id: key, word, translation } : null,
        total: nextWords.length
      };
    }
  }

  // Case 2: Built-in Preset Exam Wordbook (all 11 preset wordbooks supported via overlay diff)
  if (targetBookId && targetBookId !== 'my-favorites') {
    const presetIndex = await loadPresetWordbooksIndex();
    const presetInfo = presetIndex.get(targetBookId);
    if (presetInfo) {
      const baseHasWord = presetInfo.wordSet.has(key);
      const chapter =
        String(payload?.sourceTitle || '划词收藏')
          .trim()
          .slice(0, 28) || '划词收藏';
      const curOverride = storedPresetOverrides[targetBookId] || null;
      const toggleFn = globalThis.LuminaCore?.defaultFavorite?.toggleWordInPresetBookOverride;
      let saved = false;
      let nextOverride = null;
      if (toggleFn) {
        const res = toggleFn({
          word,
          chapter,
          baseHasWord,
          override: curOverride
        });
        saved = res.saved;
        nextOverride = res.nextOverride;
      } else {
        const prevAdded = Array.isArray(curOverride?.added) ? curOverride.added : [];
        const prevRemoved = Array.isArray(curOverride?.removed) ? curOverride.removed : [];
        const inRemoved = prevRemoved.some((w) => normalizeVocabKey(w) === key);
        const inAdded = prevAdded.some((it) => normalizeVocabKey(Array.isArray(it) ? it[0] : it) === key);
        const currentlyPresent = !inRemoved && (inAdded || baseHasWord);
        let nextAdded = prevAdded.filter((it) => normalizeVocabKey(Array.isArray(it) ? it[0] : it) !== key);
        let nextRemoved = prevRemoved.filter((w) => normalizeVocabKey(w) !== key);
        if (currentlyPresent) {
          saved = false;
          if (baseHasWord) nextRemoved.push(key);
        } else {
          saved = true;
          if (!baseHasWord) nextAdded = [[word, chapter], ...nextAdded];
        }
        nextOverride =
          nextAdded.length === 0 && nextRemoved.length === 0
            ? null
            : { added: nextAdded, removed: nextRemoved };
      }
      if (nextOverride) {
        storedPresetOverrides[targetBookId] = nextOverride;
      } else {
        delete storedPresetOverrides[targetBookId];
      }
      await chrome.storage.local.set({ [PRESET_BOOK_OVERRIDES_KEY]: storedPresetOverrides });
      const addedCount = nextOverride ? nextOverride.added.length : 0;
      const removedCount = nextOverride ? nextOverride.removed.length : 0;
      return {
        saved,
        bookId: presetInfo.id,
        bookName: presetInfo.name,
        isPreset: true,
        override: nextOverride,
        entry: saved ? { id: key, word, translation } : null,
        total: Math.max(0, presetInfo.baseCount + addedCount - removedCount)
      };
    }
  }

  const { entries } = await getVocabState();
  const idx = entries.findIndex((e) => e.id === key);
  if (idx >= 0) {
    const next = entries.filter((e) => e.id !== key);
    await saveVocabEntries(next);
    return { saved: false, entry: null, total: next.length, bookId: 'my-favorites', bookName: '我的生词本' };
  }

  let initialLookupCount = Math.max(1, Number(payload?.lookupCount) || 1);
  try {
    const histRes = await chrome.storage.local.get(VOCAB_LOOKUP_HISTORY_KEY);
    const stamps = histRes?.[VOCAB_LOOKUP_HISTORY_KEY]?.[key];
    if (Array.isArray(stamps)) {
      const cutoff = Date.now() - LOOKUP_WINDOW_MS;
      const recent = stamps.filter((t) => typeof t === 'number' && t >= cutoff).length;
      if (recent > initialLookupCount) initialLookupCount = recent;
    }
  } catch {
    // ignore history read errors
  }

  const now = Date.now();
  const created = sanitizeVocabEntry({
    id: key,
    word,
    translation,
    phoneticUs: payload?.phoneticUs || '',
    phoneticUk: payload?.phoneticUk || '',
    etymologySummary: payload?.etymologySummary || '',
    etymologyMnemonic: payload?.etymologyMnemonic || '',
    contextSentence,
    contextSentenceZh,
    sourceTitle: payload?.sourceTitle || '',
    sourceUrl: payload?.sourceUrl || '',
    tags: payload?.tags || [],
    status: 'new',
    lookupCount: initialLookupCount,
    intervalDays: 0,
    repetitions: 0,
    nextReviewAt: now,
    createdAt: now,
    updatedAt: now
  });
  if (!created) {
    throw new Error('英文单词本仅支持收藏英文单词或 6 词以内英文短语');
  }
  const next = await saveVocabEntries([created, ...entries]);
  if (isVocabEntryMissingFields(created)) {
    void enrichVocabEntryById(created.id).catch(() => {});
  }
  return { saved: true, entry: created, total: next.length, bookId: 'my-favorites', bookName: '我的生词本' };
}

async function handleVocabRecordLookup(payload) {
  const key = normalizeVocabKey(payload?.word);
  if (!key) return { entry: null };
  const { entries } = await getVocabState();
  const idx = entries.findIndex((e) => e.id === key);
  if (idx < 0) return { entry: null };
  const existing = entries[idx];
  const now = Date.now();
  const shouldIncrement = payload?.incrementLookup !== false;
  const rawCtx = String(payload?.contextSentence || '').trim().slice(0, 320);
  const rawCtxZh = String(payload?.contextSentenceZh || '').trim().slice(0, 320);
  const enCtx = rawCtx && !VOCAB_CJK_RE.test(rawCtx) ? rawCtx : '';
  const zhCtx = rawCtxZh && VOCAB_CJK_RE.test(rawCtxZh) ? rawCtxZh : '';
  const updated = sanitizeVocabEntry({
    ...existing,
    lookupCount: shouldIncrement ? Math.min(999, (existing.lookupCount || 1) + 1) : existing.lookupCount || 1,
    translation: existing.translation || String(payload?.translation || '').trim().slice(0, 320),
    phoneticUs: existing.phoneticUs || String(payload?.phoneticUs || '').trim().slice(0, 80),
    phoneticUk: existing.phoneticUk || String(payload?.phoneticUk || '').trim().slice(0, 80),
    etymologySummary: existing.etymologySummary || String(payload?.etymologySummary || '').trim().slice(0, 220),
    etymologyMnemonic: existing.etymologyMnemonic || String(payload?.etymologyMnemonic || '').trim().slice(0, 220),
    contextSentence: existing.contextSentence || enCtx,
    contextSentenceZh: existing.contextSentenceZh || zhCtx,
    updatedAt: now
  });
  if (!updated) return { entry: existing };
  const next = entries.slice();
  next[idx] = updated;
  await saveVocabEntries(next);
  return { entry: updated };
}

async function handleVocabUpdate(payload) {
  const id = normalizeVocabKey(payload?.id || payload?.word);
  if (!id) throw new Error('缺少单词标识');
  const { entries } = await getVocabState();
  if (payload?.action === 'delete') {
    const next = entries.filter((e) => e.id !== id);
    await saveVocabEntries(next);
    return { entries: next };
  }
  const idx = entries.findIndex((e) => e.id === id);
  if (idx < 0) return { entries };
  let updated = entries[idx];
  if (
    payload?.grade === 'again' ||
    payload?.grade === 'hard' ||
    payload?.grade === 'good' ||
    payload?.grade === 'easy'
  ) {
    updated = applyVocabSrsGrade(updated, payload.grade);
  } else if (payload?.status === 'mastered' || payload?.status === 'learning' || payload?.status === 'new') {
    const now = Date.now();
    const isMastered = payload.status === 'mastered';
    const nextInterval = isMastered ? Math.max(updated.intervalDays || 0, 30) : 0;
    const nextStability = isMastered
      ? Math.max(Number(updated.stability) || 0, 30)
      : payload.status === 'learning'
        ? Math.min(Math.max(Number(updated.stability) || 1, 0.5), 3)
        : 0;
    const nextFsrsState = isMastered ? 'review' : payload.status === 'learning' ? 'learning' : 'new';
    updated = {
      ...updated,
      status: payload.status,
      fsrsState: nextFsrsState,
      stability: nextStability,
      reps: payload.status === 'new' ? 0 : Math.max(1, updated.reps ?? updated.repetitions ?? 0),
      repetitions: payload.status === 'new' ? 0 : Math.max(1, updated.repetitions ?? 0),
      reviewCount: payload.status === 'new' ? 0 : Math.max(1, updated.reviewCount ?? updated.reps ?? updated.repetitions ?? 0),
      lapses: payload.status === 'new' ? 0 : (updated.lapses ?? 0),
      lastReviewAt: payload.status === 'new' ? undefined : now,
      intervalDays: nextInterval,
      nextReviewAt: isMastered ? now + nextInterval * DAY_MS : now,
      updatedAt: now
    };
  } else if (payload?.patch && typeof payload.patch === 'object') {
    updated = sanitizeVocabEntry({ ...updated, ...payload.patch, id: updated.id, updatedAt: Date.now() }) || updated;
  }
  const next = entries.slice();
  next[idx] = updated;
  const saved = await saveVocabEntries(next);
  return { entry: updated, entries: saved };
}

async function handleVocabImport(payload) {
  const incomingRaw = Array.isArray(payload?.entries) ? payload.entries : [];
  const valid = incomingRaw.map(sanitizeVocabEntry).filter(Boolean);
  if (valid.length === 0) throw new Error('未检测到有效的词条数据');
  const { entries } = await getVocabState();
  const map = new Map();
  for (const e of entries) map.set(e.id, e);
  for (const item of valid) map.set(item.id, item);
  const saved = await saveVocabEntries(Array.from(map.values()));
  return { imported: valid.length, total: saved.length, entries: saved };
}

async function handleVocabSetHighlight(payload) {
  const { settings } = await getVocabState();
  const next = {
    highlightEnabled:
      typeof payload?.highlightEnabled === 'boolean' ? payload.highlightEnabled : settings.highlightEnabled,
    disabledHosts: settings.disabledHosts.slice()
  };
  const host = String(payload?.disableHost || '').trim().toLowerCase();
  if (host && !next.disabledHosts.includes(host)) {
    next.disabledHosts.push(host);
  }
  const enableHost = String(payload?.enableHost || '').trim().toLowerCase();
  if (enableHost) {
    next.disabledHosts = next.disabledHosts.filter((h) => h !== enableHost);
  }
  if (payload?.clearDisabledHosts) {
    next.disabledHosts = [];
  }
  await chrome.storage.local.set({ [VOCAB_SETTINGS_KEY]: next });
  return { settings: next };
}
