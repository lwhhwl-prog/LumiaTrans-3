import { getEcdictDb } from '../../lib/ecdictDb';
import { resolveSafeServerEndpoint, type ServerProvider } from '../../lib/endpointGuard';
import {
  GOOGLE_FREE_TIMEOUT_MS,
  callBingTranslate,
  callGoogleFreeTranslate,
  fetchWithTimeout,
  providerCircuitBreaker,
} from '../providers/freeProviders';
import {
  analyzeOfflineEtymology,
  isWordEtymologyEligibleServer,
  sanitizeEtymologyPayload,
  type WordEtymologyPayload,
} from './etymologyService';
import {
  LruCache,
  detectLanguageCode,
  extractJsonObjectFromLlm,
  pickAvailableServerLlm,
  runLlmRawCompletion,
  sanitizeModelId,
} from './llmService';

export interface DeepExplainPayload {
  word: string;
  alignedSpan: string;
  phonetic: string;
  phoneticUk?: string;
  phoneticUs?: string;
  lookupWord?: string;
  etymologyEligible?: boolean;
  etymology?: WordEtymologyPayload | null;
  partOfSpeech: string;
  contextualMeaning: string;
  nuance: string;
  examples: Array<{ en: string; zh: string }>;
  speakText: string;
  speakLang: string;
  provider: ServerProvider;
  model: string;
}

export interface WordDictionaryMeta {
  phoneticUk: string;
  phoneticUs: string;
  quickTranslation: string;
  exampleSentence: string;
  exampleSentenceZh: string;
}

export const explainCache = new LruCache<DeepExplainPayload>(80, 30 * 60_000);
export const inFlightExplain = new Map<string, Promise<DeepExplainPayload>>();
export const wordPhoneticCache = new LruCache<WordDictionaryMeta>(600, 24 * 60 * 60_000);
const inFlightWordPhonetic = new Map<string, Promise<WordDictionaryMeta>>();
export const wordEtymologyCache = new LruCache<WordEtymologyPayload>(400, 24 * 60 * 60_000);
const inFlightWordEtymology = new Map<string, Promise<WordEtymologyPayload>>();

export function normalizePhoneticSlash(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const firstVariant = raw.split(/[;,|]/)[0]?.trim() || '';
  const inner = firstVariant.replace(/^\/+|\/+$/g, '').replace(/^\[+|\]+$/g, '').trim();
  if (!inner || inner.length > 48) return '';
  return `/${inner}/`;
}

export function normalizeDictWord(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export async function callFreeDictionaryExplain(params: {
  selectedText: string;
  side: 'source' | 'target';
  pairedSentenceText: string;
}): Promise<DeepExplainPayload> {
  const isZh = detectLanguageCode(params.selectedText).startsWith('zh');
  const tl = isZh ? 'en' : 'zh-CN';
  let translated = '';
  let phonetic = '';
  let partOfSpeech = '';
  let nuance = '';
  let usedProvider: ServerProvider = 'google';
  let usedModel = 'google-gtx-free';

  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&dt=bd&dt=rm`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({ q: params.selectedText }),
      },
      GOOGLE_FREE_TIMEOUT_MS,
    );
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as unknown[];
    const segs = Array.isArray(data?.[0]) ? (data[0] as unknown[]) : [];
    translated = segs
      .map((s) => (Array.isArray(s) && typeof s[0] === 'string' ? s[0] : ''))
      .join('')
      .trim();
    const romanSeg = segs.find((s) => Array.isArray(s) && (typeof s[3] === 'string' || typeof s[2] === 'string')) as
      | unknown[]
      | undefined;
    if (romanSeg) {
      phonetic = String(romanSeg[3] || romanSeg[2] || '').trim();
    }
    const dict = Array.isArray(data?.[1]) ? (data[1] as unknown[]) : [];
    if (dict.length > 0 && Array.isArray(dict[0])) {
      partOfSpeech = String(dict[0][0] || '').trim();
      const terms = Array.isArray(dict[0][1]) ? (dict[0][1] as string[]).slice(0, 6).join('；') : '';
      if (terms) nuance = `常见义项：${terms}`;
    }
  } catch {
    usedProvider = 'bing';
    usedModel = 'bing-web-free';
    translated = await callBingTranslate(params.selectedText, isZh ? 'en-US' : 'zh-CN');
  }

  let alignedSpan = '';
  if (params.pairedSentenceText && translated) {
    const idx = params.pairedSentenceText.toLowerCase().indexOf(translated.toLowerCase());
    if (idx !== -1) {
      alignedSpan = params.pairedSentenceText.slice(idx, idx + translated.length);
    }
  }
  const displaySpan = alignedSpan || translated;
  const speakText = displaySpan || params.selectedText;

  return {
    word: params.selectedText,
    alignedSpan: displaySpan,
    phonetic,
    partOfSpeech: partOfSpeech || '',
    contextualMeaning: '',
    nuance: nuance || '',
    examples: [],
    speakText,
    speakLang: detectLanguageCode(speakText),
    provider: usedProvider,
    model: usedModel,
  };
}

export async function fetchDualPhonetics(word: string): Promise<WordDictionaryMeta> {
  const key = word.trim().replace(/\s+/g, ' ').toLowerCase();
  const cached = wordPhoneticCache.get(key);
  if (cached) return cached;
  const existing = inFlightWordPhonetic.get(key);
  if (existing) return existing;

  const task = (async () => {
    const startedAt = Date.now();
    let dictHit = false;
    let lastDictErr: unknown = null;
    let phoneticUk = '';
    let phoneticUs = '';
    let quickTranslation = '';
    let exampleSentence = '';
    let exampleSentenceZh = '';

    // 1. Primary: Youdao public dictionary JSON API (supports both single words & English phrases, 0 key, 0 AI tokens)
    try {
      const ydUrl = `https://dict.youdao.com/jsonapi_s?doctype=json&jsonversion=4&q=${encodeURIComponent(key)}&le=en`;
      const resp = await fetchWithTimeout(
        ydUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Mozilla/5.0 (compatible; LuminaTranslate/1.6)',
          },
        },
        2800,
      );
      if (resp.ok) {
        const data = (await resp.json()) as {
          ec?: {
            word?:
              | {
                  ukphone?: string;
                  usphone?: string;
                  phone?: string;
                  trs?: Array<{
                    pos?: string;
                    tran?: string;
                    tr?: Array<{ l?: { i?: string[] } }>;
                  }>;
                }
              | Array<{
                  ukphone?: string;
                  usphone?: string;
                  phone?: string;
                  trs?: Array<{
                    pos?: string;
                    tran?: string;
                    tr?: Array<{ l?: { i?: string[] } }>;
                  }>;
                }>;
          };
          simple?: { word?: Array<{ ukphone?: string; usphone?: string; phone?: string }> };
          blng_sents_part?: {
            'sentence-pair'?: Array<{
              sentence?: string;
              'sentence-eng'?: string;
              'sentence-translation'?: string;
            }>;
          };
        };
        const ecWordRaw = data?.ec?.word;
        const ecWord = Array.isArray(ecWordRaw) ? ecWordRaw[0] : ecWordRaw;
        const simpleWord = Array.isArray(data?.simple?.word) ? data.simple.word[0] : undefined;
        phoneticUk = normalizePhoneticSlash(ecWord?.ukphone || simpleWord?.ukphone || ecWord?.phone || '');
        phoneticUs = normalizePhoneticSlash(ecWord?.usphone || simpleWord?.usphone || ecWord?.phone || '');

        if (Array.isArray(ecWord?.trs)) {
          const defs: string[] = [];
          for (const item of ecWord.trs.slice(0, 2)) {
            if (item?.tran) {
              const pos = item.pos ? `${item.pos} ` : '';
              defs.push(`${pos}${item.tran}`.trim());
            } else if (Array.isArray(item?.tr)) {
              const txt = item.tr[0]?.l?.i?.[0];
              if (txt) defs.push(String(txt).trim());
            }
          }
          quickTranslation = defs.filter(Boolean).join('；').slice(0, 240);
        }

        const pair = data?.blng_sents_part?.['sentence-pair']?.[0];
        const rawSent = pair?.sentence || pair?.['sentence-eng'] || '';
        const rawSentZh = pair?.['sentence-translation'] || '';
        if (rawSent) {
          exampleSentence = String(rawSent)
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 260);
        }
        if (rawSentZh) {
          exampleSentenceZh = String(rawSentZh)
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 260);
        }
        if (phoneticUk || phoneticUs || quickTranslation || exampleSentence) {
          dictHit = true;
        }
      }
    } catch (err) {
      lastDictErr = err;
    }

    // 2. Secondary fallback: Free Dictionary API (single English words only)
    if (!/\s/.test(key) && (!phoneticUk || !phoneticUs || !exampleSentence)) {
      try {
        const dictUrl = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`;
        const resp = await fetchWithTimeout(dictUrl, { method: 'GET', headers: { Accept: 'application/json' } }, 2800);
        if (resp.ok) {
          const entries = (await resp.json()) as Array<{
            phonetic?: string;
            phonetics?: Array<{ text?: string; audio?: string }>;
            meanings?: Array<{ definitions?: Array<{ example?: string }> }>;
          }>;
          const first = Array.isArray(entries) ? entries[0] : undefined;
          const list = Array.isArray(first?.phonetics) ? first.phonetics : [];
          for (const p of list) {
            const norm = normalizePhoneticSlash(p?.text);
            if (!norm) continue;
            const audio = String(p?.audio || '').toLowerCase();
            if (!phoneticUk && (audio.includes('-uk') || audio.includes('-gb'))) {
              phoneticUk = norm;
            } else if (!phoneticUs && audio.includes('-us')) {
              phoneticUs = norm;
            }
          }
          const generic = normalizePhoneticSlash(first?.phonetic || list.find((p) => p?.text)?.text || '');
          if (!phoneticUk && generic) phoneticUk = generic;
          if (!phoneticUs && generic) phoneticUs = generic;

          if (!exampleSentence && Array.isArray(entries)) {
            outer: for (const entry of entries) {
              for (const m of entry?.meanings || []) {
                for (const d of m?.definitions || []) {
                  if (d?.example && String(d.example).trim().length > 10) {
                    exampleSentence = String(d.example).replace(/\s+/g, ' ').trim().slice(0, 260);
                    break outer;
                  }
                }
              }
            }
          }
          if (phoneticUk || phoneticUs || exampleSentence) {
            dictHit = true;
          }
        }
      } catch (err) {
        if (!lastDictErr) lastDictErr = err;
      }
    }

    if (dictHit) {
      providerCircuitBreaker.recordSuccess('dict', Date.now() - startedAt);
    } else if (lastDictErr) {
      providerCircuitBreaker.recordFailure('dict', lastDictErr);
    }

    if (phoneticUk && !phoneticUs) phoneticUs = phoneticUk;
    if (phoneticUs && !phoneticUk) phoneticUk = phoneticUs;

    const result: WordDictionaryMeta = {
      phoneticUk,
      phoneticUs,
      quickTranslation,
      exampleSentence,
      exampleSentenceZh,
    };
    if (phoneticUk || phoneticUs || quickTranslation || exampleSentence || exampleSentenceZh) {
      wordPhoneticCache.set(key, result);
    }
    return result;
  })();

  inFlightWordPhonetic.set(key, task);
  try {
    return await task;
  } finally {
    inFlightWordPhonetic.delete(key);
  }
}

export async function fetchWordEtymology(params: {
  word: string;
  requestedProvider: ServerProvider;
  model?: unknown;
  endpoint?: unknown;
}): Promise<WordEtymologyPayload> {
  const key = params.word.toLowerCase();
  const cached = wordEtymologyCache.get(key);
  if (cached) return cached;
  const existing = inFlightWordEtymology.get(key);
  if (existing) return existing;

  const task = (async (): Promise<WordEtymologyPayload> => {
    if (!isWordEtymologyEligibleServer(params.word)) {
      const empty: WordEtymologyPayload = { hasEtymology: false, summary: '', parts: [], mnemonic: '', cognates: [], source: 'local' };
      wordEtymologyCache.set(key, empty);
      return empty;
    }

    const llmProvider = pickAvailableServerLlm(params.requestedProvider);
    if (!llmProvider) {
      const local = analyzeOfflineEtymology(params.word);
      wordEtymologyCache.set(key, local);
      return local;
    }

    const sanitizedModel =
      llmProvider === 'gemini'
        ? sanitizeModelId('gemini', llmProvider === params.requestedProvider ? params.model : undefined, 'gemini-3.1-flash-lite')
        : llmProvider === 'deepseek'
          ? sanitizeModelId('deepseek', llmProvider === params.requestedProvider ? params.model : undefined, 'deepseek-flash')
          : sanitizeModelId('qwen', llmProvider === params.requestedProvider ? params.model : undefined, 'qwen3.8-flash');
    const endpointCheck =
      llmProvider === 'gemini'
        ? null
        : resolveSafeServerEndpoint(
            llmProvider,
            llmProvider === params.requestedProvider ? params.endpoint : undefined,
          );

    const systemContent = [
      '你是英语词源与词根词缀专家。给定一个英文单词，请用极简 JSON 输出词根词缀拆解与记忆法（严格仅输出 JSON，禁止 Markdown 围栏）：',
      '{',
      '  "hasEtymology": true,',
      '  "summary": "如 sub- + stant + -ial",',
      '  "parts": [{"part":"sub-","kind":"prefix","meaning":"在下面"},{"part":"stant","kind":"root","meaning":"站立"},{"part":"-ial","kind":"suffix","meaning":"形容词后缀"}],',
      '  "mnemonic": "1句凝练直观的词根联想记忆法（不超过45字）",',
      '  "cognates": [{"word":"substance","gloss":"实质"},{"word":"constant","gloss":"恒定的"},{"word":"distant","gloss":"遥远的"}]',
      '}',
      '规则：若该词为无明显词根词缀拆解的极简基础词/专有名词，请将 hasEtymology 设为 false 并留空其余数组；绝不编造虚假词源；cognates 最多 3 个且不得包含原词。',
    ].join('\n');

    try {
      const completion = await runLlmRawCompletion({
        provider: llmProvider,
        model: sanitizedModel,
        endpointUrl: endpointCheck?.ok ? endpointCheck.url : '',
        systemContent,
        userContent: params.word,
        deepseekThinking: 'disabled',
        qwenThinking: 'disabled',
        targetLang: 'zh-CN',
      });
      const parsed = extractJsonObjectFromLlm(completion.text);
      const sanitized = parsed ? sanitizeEtymologyPayload(parsed, params.word, 'ai') : analyzeOfflineEtymology(params.word);
      wordEtymologyCache.set(key, sanitized);
      return sanitized;
    } catch {
      const local = analyzeOfflineEtymology(params.word);
      wordEtymologyCache.set(key, local);
      return local;
    }
  })();

  inFlightWordEtymology.set(key, task);
  try {
    return await task;
  } finally {
    inFlightWordEtymology.delete(key);
  }
}

export function buildDictBadgeInfo(rawWord: string, fromLocalSqliteOverride?: boolean) {
  const ecdictDb = getEcdictDb();
  const resolved = ecdictDb.resolveWordOrLemma(rawWord);
  const canonicalWord = resolved.canonicalWord;
  if (!canonicalWord) return null;
  const rec = resolved.record;
  const inBooks = ecdictDb.getWordBookMembershipDetails(canonicalWord);
  if (!rec && inBooks.length === 0) return null;
  return {
    canonicalWord,
    matchedViaLemma: resolved.matchedViaLemma,
    inflectedFrom: resolved.inflectedFrom,
    pos: rec?.pos || '',
    tag: rec?.tag || '',
    cefr: rec?.cefr || '',
    bnc: rec?.bnc || 0,
    frq: rec?.frq || 0,
    collins: rec?.collins || 0,
    oxford: rec?.oxford || 0,
    exchange: rec?.exchange || '',
    definition: rec?.definition || '',
    translation: rec?.translation || '',
    collocations: rec?.collocations || [],
    examSenses: rec?.examSenses || [],
    confusables: rec?.confusables || [],
    usageNote: rec?.usageNote || '',
    inBooks,
    fromLocalSqlite: fromLocalSqliteOverride ?? Boolean(rec),
  };
}

export async function lookupAndCacheRemoteDictWord(rawWord: string) {
  const ecdictDb = getEcdictDb();
  const norm = normalizeDictWord(rawWord);
  if (!norm || !/^[a-z][a-z'\s-]{0,58}$/i.test(norm)) return null;
  const existing = ecdictDb.getBaseWord(norm);
  if (existing && (existing.translation || existing.definition)) return existing;

  const [dictMeta, freeDictDef] = await Promise.all([
    fetchDualPhonetics(norm),
    (async () => {
      if (/\s/.test(norm)) return { definition: '', pos: '' };
      try {
        const resp = await fetchWithTimeout(
          `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(norm)}`,
          { method: 'GET', headers: { Accept: 'application/json' } },
          2800,
        );
        if (!resp.ok) return { definition: '', pos: '' };
        const entries = (await resp.json()) as Array<{
          meanings?: Array<{
            partOfSpeech?: string;
            definitions?: Array<{ definition?: string }>;
          }>;
        }>;
        const posSet = new Set<string>();
        const defLines: string[] = [];
        for (const m of entries?.[0]?.meanings || []) {
          const posShort = m?.partOfSpeech
            ? m.partOfSpeech
                .replace(/^noun$/i, 'n.')
                .replace(/^verb$/i, 'v.')
                .replace(/^adjective$/i, 'adj.')
                .replace(/^adverb$/i, 'adv.')
                .replace(/^preposition$/i, 'prep.')
                .replace(/^conjunction$/i, 'conj.')
            : '';
          if (posShort) posSet.add(posShort);
          const firstDef = m?.definitions?.[0]?.definition?.trim();
          if (firstDef) {
            defLines.push(posShort ? `${posShort} ${firstDef}` : firstDef);
          }
        }
        return {
          definition: defLines.slice(0, 3).join('\n'),
          pos: Array.from(posSet).slice(0, 3).join(' / '),
        };
      } catch {
        return { definition: '', pos: '' };
      }
    })(),
  ]);

  let translation = dictMeta.quickTranslation || '';
  if (!translation) {
    try {
      translation = (await callBingTranslate(norm, 'zh-CN')).trim();
    } catch {
      try {
        translation = (await callGoogleFreeTranslate(norm, 'zh-CN')).trim();
      } catch {
        translation = '';
      }
    }
  }

  const offlineEtym = !/\s/.test(norm) ? analyzeOfflineEtymology(norm) : null;
  const etymSummary = offlineEtym?.hasEtymology
    ? offlineEtym.parts.map((p) => (p.meaning ? `${p.part}(${p.meaning})` : p.part)).join(' + ')
    : '';
  const examples = dictMeta.exampleSentence
    ? [{ en: dictMeta.exampleSentence, zh: dictMeta.exampleSentenceZh || '' }]
    : [];

  if (!translation && !freeDictDef.definition && !dictMeta.phoneticUs) {
    return null;
  }

  return ecdictDb.upsertBaseWord({
    word: norm,
    phoneticUk: dictMeta.phoneticUk || '',
    phoneticUs: dictMeta.phoneticUs || '',
    pos: freeDictDef.pos || '',
    translation,
    definition: freeDictDef.definition || '',
    etymologySummary: etymSummary,
    etymologyMnemonic: offlineEtym?.hasEtymology ? offlineEtym.mnemonic : '',
    cognates: offlineEtym?.hasEtymology ? offlineEtym.cognates : [],
    examples,
    source: 'remote-cached',
  });
}
