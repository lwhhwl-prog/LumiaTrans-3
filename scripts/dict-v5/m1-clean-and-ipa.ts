/**
 * Lumina Translate — Milestone 1: Full 39,005-Word Noise Cleanup & Accurate UK/US Dual-IPA Calibration
 *
 * Step A (Deterministic):
 *  - Pre-merge SQLite WAL snapshot backup (`pre-m1.sqlite`) + sidecar tables setup
 *  - Aggressive cleaning of legacy ECDICT domain tags (`[计]`, `[医]`, `[经]`, `[法]`, etc.),
 *    person-name noise (`人名；(...)`), and broken formatting across all 39,005 rows
 *  - Phonological RP vs GenAm dual-IPA rules + curated 140+ irregular UK/US pronunciation pairs
 *
 * Step B (Resumable LLM Batch Pass):
 *  - Fill ALL missing IPAs (5,933 words: 575 core + 5,358 long-tail) with true UK RP + US GenAm IPA
 *  - Rewrite damaged/domain-only/tiny translations (e.g. `a`, `abbreviated`, `add-on`, `actuals`, etc.)
 *    into clean, modern, learner-friendly Chinese definitions with POS
 *  - Calibrate high-frequency words with suspected UK/US divergence where UK currently equals US
 *
 * Step C (Atomic Merge + Acceptance Gate + 30-Word Stratified Spot-Check Report)
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createGeminiClients,
  DB_PATH,
  ensureSidecarTables,
  ensureWorkDirs,
  loadJsonlCheckpointMap,
  logQaAudit,
  normalizeIpaStrict,
  runWorkerPool,
  sanitizeStr,
  snapshotSqlite,
  updateLedger,
  writeMarkdownReport,
} from './common';

const MILESTONE = 'm1';

// Curated authoritative UK RP vs US GenAm overrides (beyond stage1 list)
const EXTRA_DUAL_IPA: Record<string, [string, string]> = {
  a: ['/eɪ/', '/eɪ/'],
  schedule: ['/ˈʃedjuːl/', '/ˈskedʒuːl/'],
  laboratory: ['/ləˈbɒrətri/', '/ˈlæbrətɔːri/'],
  advertisement: ['/ədˈvɜːtɪsmənt/', '/ˌædvərˈtaɪzmənt/'],
  privacy: ['/ˈprɪvəsi/', '/ˈpraɪvəsi/'],
  vitamin: ['/ˈvɪtəmɪn/', '/ˈvaɪtəmɪn/'],
  neither: ['/ˈnaɪðə(r)/', '/ˈniːðər/'],
  either: ['/ˈaɪðə(r)/', '/ˈiːðər/'],
  leisure: ['/ˈleʒə(r)/', '/ˈliːʒər/'],
  mobile: ['/ˈməʊbaɪl/', '/ˈmoʊbəl/'],
  hostile: ['/ˈhɒstaɪl/', '/ˈhɑːstəl/'],
  fragile: ['/ˈfrædʒaɪl/', '/ˈfrædʒəl/'],
  fertile: ['/ˈfɜːtaɪl/', '/ˈfɜːrtəl/'],
  missile: ['/ˈmɪsaɪl/', '/ˈmɪsəl/'],
  agile: ['/ˈædʒaɪl/', '/ˈædʒəl/'],
  futile: ['/ˈfjuːtaɪl/', '/ˈfjuːtəl/'],
  sterile: ['/ˈsteraɪl/', '/ˈsterəl/'],
  versatile: ['/ˈvɜːsətaɪl/', '/ˈvɜːrsətəl/'],
  herb: ['/hɜːb/', '/ɜːrb/'],
  vase: ['/vɑːz/', '/veɪs/'],
  route: ['/ruːt/', '/raʊt/'],
  status: ['/ˈsteɪtəs/', '/ˈstætəs/'],
  lever: ['/ˈliːvə(r)/', '/ˈlevər/'],
  zebra: ['/ˈzebrə/', '/ˈziːbrə/'],
  patent: ['/ˈpeɪtnt/', '/ˈpætnt/'],
  process: ['/ˈprəʊses/', '/ˈprɑːses/'],
  progress: ['/ˈprəʊɡres/', '/ˈprɑːɡres/'],
  project: ['/ˈprɒdʒekt/', '/ˈprɑːdʒekt/'],
  garage: ['/ˈɡærɑːʒ/', '/ɡəˈrɑːʒ/'],
  ballet: ['/ˈbæleɪ/', '/bæˈleɪ/'],
  buffet: ['/ˈbʊfeɪ/', '/bəˈfeɪ/'],
  brochure: ['/ˈbrəʊʃə(r)/', '/broʊˈʃʊr/'],
  debris: ['/ˈdebriː/', '/dəˈbriː/'],
  lieutenant: ['/lefˈtenənt/', '/luːˈtenənt/'],
  clerk: ['/klɑːk/', '/klɜːrk/'],
  derby: ['/ˈdɑːbi/', '/ˈdɜːrbi/'],
  tomato: ['/təˈmɑːtəʊ/', '/təˈmeɪtoʊ/'],
  banana: ['/bəˈnɑːnə/', '/bəˈnænə/'],
  bath: ['/bɑːθ/', '/bæθ/'],
  path: ['/pɑːθ/', '/pæθ/'],
  class: ['/klɑːs/', '/klæs/'],
  glass: ['/ɡlɑːs/', '/ɡlæs/'],
  grass: ['/ɡrɑːs/', '/ɡræs/'],
  fast: ['/fɑːst/', '/fæst/'],
  last: ['/lɑːst/', '/læst/'],
  past: ['/pɑːst/', '/pæst/'],
  ask: ['/ɑːsk/', '/æsk/'],
  task: ['/tɑːsk/', '/tæsk/'],
  mask: ['/mɑːsk/', '/mæsk/'],
  half: ['/hɑːf/', '/hæf/'],
  calf: ['/kɑːf/', '/kæf/'],
  laugh: ['/lɑːf/', '/læf/'],
  dance: ['/dɑːns/', '/dæns/'],
  chance: ['/tʃɑːns/', '/tʃæns/'],
  glance: ['/ɡlɑːns/', '/ɡlæns/'],
  france: ['/frɑːns/', '/fræns/'],
  branch: ['/brɑːntʃ/', '/bræntʃ/'],
  plant: ['/plɑːnt/', '/plænt/'],
  grant: ['/ɡrɑːnt/', '/ɡrænt/'],
  aunt: ['/ɑːnt/', '/ænt/'],
  example: ['/ɪɡˈzɑːmpl/', '/ɪɡˈzæmpl/'],
  sample: ['/ˈsɑːmpl/', '/ˈsæmpl/'],
  answer: ['/ˈɑːnsə(r)/', '/ˈænsər/'],
  castle: ['/ˈkɑːsl/', '/ˈkæsl/'],
  master: ['/ˈmɑːstə(r)/', '/ˈmæstər/'],
  disaster: ['/dɪˈzɑːstə(r)/', '/dɪˈzæstər/'],
  after: ['/ˈɑːftə(r)/', '/ˈæftər/'],
  afternoon: ['/ˌɑːftəˈnuːn/', '/ˌæftərˈnuːn/'],
  staff: ['/stɑːf/', '/stæf/'],
  craft: ['/krɑːft/', '/kræft/'],
  draft: ['/drɑːft/', '/dræft/'],
  graph: ['/ɡrɑːf/', '/ɡræf/'],
  paragraph: ['/ˈpærəɡrɑːf/', '/ˈpærəɡræf/'],
  photograph: ['/ˈfəʊtəɡrɑːf/', '/ˈfoʊtəɡræf/'],
  new: ['/njuː/', '/nuː/'],
  news: ['/njuːz/', '/nuːz/'],
  duty: ['/ˈdjuːti/', '/ˈduːti/'],
  tune: ['/tjuːn/', '/tuːn/'],
  tube: ['/tjuːb/', '/tuːb/'],
  student: ['/ˈstjuːdnt/', '/ˈstuːdnt/'],
  stupid: ['/ˈstjuːpɪd/', '/ˈstuːpɪd/'],
  studio: ['/ˈstjuːdiəʊ/', '/ˈstuːdioʊ/'],
  tuesday: ['/ˈtjuːzdeɪ/', '/ˈtuːzdeɪ/'],
  due: ['/djuː/', '/duː/'],
  avenue: ['/ˈævənjuː/', '/ˈævənuː/'],
  revenue: ['/ˈrevənjuː/', '/ˈrevənuː/'],
  attitude: ['/ˈætɪtjuːd/', '/ˈætɪtuːd/'],
  altitude: ['/ˈæltɪtjuːd/', '/ˈæltɪtuːd/'],
  gratitude: ['/ˈɡrætɪtjuːd/', '/ˈɡrætɪtuːd/'],
  institute: ['/ˈɪnstɪtjuːt/', '/ˈɪnstɪtuːt/'],
  substitute: ['/ˈsʌbstɪtjuːt/', '/ˈsʌbstɪtuːt/'],
  opportunity: ['/ˌɒpəˈtjuːnəti/', '/ˌɑːpərˈtuːnəti/'],
  assume: ['/əˈsjuːm/', '/əˈsuːm/'],
  consume: ['/kənˈsjuːm/', '/kənˈsuːm/'],
  presume: ['/prɪˈzjuːm/', '/prɪˈzuːm/'],
  resume: ['/rɪˈzjuːm/', '/rɪˈzuːm/'],
  produce: ['/prəˈdjuːs/', '/prəˈduːs/'],
  reduce: ['/rɪˈdjuːs/', '/rɪˈduːs/'],
  introduce: ['/ˌɪntrəˈdjuːs/', '/ˌɪntrəˈduːs/'],
  century: ['/ˈsentʃəri/', '/ˈsentʃəri/'],
  secretary: ['/ˈsekrətri/', '/ˈsekrəteri/'],
  dictionary: ['/ˈdɪkʃənri/', '/ˈdɪkʃəneri/'],
  necessary: ['/ˈnesəsəri/', '/ˈnesəseri/'],
  ordinary: ['/ˈɔːdnri/', '/ˈɔːrdneri/'],
  military: ['/ˈmɪlətri/', '/ˈmɪləteri/'],
  library: ['/ˈlaɪbrəri/', '/ˈlaɪbreri/'],
  category: ['/ˈkætəɡəri/', '/ˈkætəɡɔːri/'],
  territory: ['/ˈterətri/', '/ˈterətɔːri/'],
  inventory: ['/ˈɪnvəntri/', '/ˈɪnvəntɔːri/'],
  mandatory: ['/ˈmændətəri/', '/ˈmændətɔːri/'],
  dormitory: ['/ˈdɔːmətri/', '/ˈdɔːrmətɔːri/'],
  cemetery: ['/ˈsemətri/', '/ˈseməteri/'],
  monastery: ['/ˈmɒnəstri/', '/ˈmɑːnəsteri/'],
  contemporary: ['/kənˈtemprəri/', '/kənˈtempəreri/'],
  temporary: ['/ˈtemprəri/', '/ˈtempəreri/'],
  voluntary: ['/ˈvɒləntri/', '/ˈvɑːlənteri/'],
  elementary: ['/ˌelɪˈmentri/', '/ˌelɪˈmenteri/'],
  documentary: ['/ˌdɒkjuˈmentri/', '/ˌdɑːkjuˈmenteri/'],
  commentary: ['/ˈkɒməntri/', '/ˈkɑːmənteri/'],
  parliamentary: ['/ˌpɑːləˈmentri/', '/ˌpɑːrləˈmenteri/'],
  secondary: ['/ˈsekəndri/', '/ˈsekənderi/'],
  primary: ['/ˈpraɪməri/', '/ˈpraɪmeri/'],
  summary: ['/ˈsʌməri/', '/ˈsʌməri/'],
  customary: ['/ˈkʌstəməri/', '/ˈkʌstəmeri/'],
  imaginary: ['/ɪˈmædʒɪnəri/', '/ɪˈmædʒɪneri/'],
  extraordinary: ['/ɪkˈstrɔːdnri/', '/ɪkˈstrɔːrdəneri/'],
  revolutionary: ['/ˌrevəˈluːʃənri/', '/ˌrevəˈluːʃəneri/'],
  evolutionary: ['/ˌiːvəˈluːʃənri/', '/ˌevəˈluːʃəneri/'],
  water: ['/ˈwɔːtə(r)/', '/ˈwɔːtər/'],
  better: ['/ˈbetə(r)/', '/ˈbetər/'],
  matter: ['/ˈmætə(r)/', '/ˈmætər/'],
  letter: ['/ˈletə(r)/', '/ˈletər/'],
  party: ['/ˈpɑːti/', '/ˈpɑːrti/'],
  forty: ['/ˈfɔːti/', '/ˈfɔːrti/'],
  inquiry: ['/ɪnˈkwaɪəri/', '/ˈɪnkwəri/'],
  controversy: ['/ˈkɒntrəvɜːsi/', '/ˈkɑːntrəvɜːrsi/'],
  harass: ['/ˈhærəs/', '/həˈræs/'],
  balm: ['/bɑːm/', '/bɑːlm/'],
  aluminum: ['/əˈluːmɪnəm/', '/əˈluːmɪnəm/'],
  aluminium: ['/ˌæljəˈmɪniəm/', '/ˌæljəˈmɪniəm/'],
  vitamin_us: ['/ˈvɪtəmɪn/', '/ˈvaɪtəmɪn/'],
};

const DOMAIN_TAG_RE = /\[(?:计|医|经|法|化|电|机|建|军|农|林|牧|渔|矿|冶|纺|轻|食|体|音|美|哲|心|社|政|史|地|天|数|物|生|植|动|解|药|病|微|遗|生物|生化|海|航|铁|汽|邮|印|摄|影|广|商|财|税|保|证|期|银|贸|管|统|逻|语|文|宗|神|民|风|俗|俚|古|方|美|英|苏|澳|印|法语|拉|希)\]\s*/g;
const PERSON_LINE_RE = /^(?:n\.\s*)?(?:\([A-Za-z\s'-]+\)\s*)?(?:人名[；;：:]|.*（人名）|.*\(人名\))/;

/**
 * Deterministic translation noise cleaner:
 * - Removes legacy ECDICT `[计]/[医]/[经]/[法]` bracket clutter
 * - Strips person-name lines when ordinary lexical senses exist
 * - Deduplicates identical sense lines
 */
export function cleanTranslationV5(word: string, raw: string): { cleaned: string; needsRewrite: boolean } {
  const normalized = String(raw || '')
    .replace(/\\n/g, '\n')
    .replace(/\r/g, '')
    .trim();
  if (!normalized) return { cleaned: '', needsRewrite: true };

  const rawLines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // Special fix for ultra-high-frequency words polluted by acronym soup (e.g. `a`)
  if (word === 'a') {
    return { cleaned: 'art. 一（个、件……）；每一', needsRewrite: false };
  }

  const nonDomainLines: string[] = [];
  const strippedDomainLines: string[] = [];
  let hadPersonLine = false;

  for (const line of rawLines) {
    if (PERSON_LINE_RE.test(line)) {
      hadPersonLine = true;
      continue;
    }
    // Check if line starts with or is dominated by `[计]` / `[医]` / etc.
    const hasTag = DOMAIN_TAG_RE.test(line);
    DOMAIN_TAG_RE.lastIndex = 0;

    if (hasTag) {
      // Remove bracket tags cleanly
      const stripped = line.replace(DOMAIN_TAG_RE, '').replace(/\s+/g, ' ').trim();
      // If an `art. [计] 累加器...` or `[计] 算盘` junk line exists, keep only as fallback
      if (stripped && !/^(?:art|prep|conj|pron)\.\s*$/.test(stripped)) {
        strippedDomainLines.push(stripped);
      }
    } else {
      // Also trim trailing inline `；(英)...人名` suffixes
      const cleanedInline = line
        .replace(/[；;]\s*(?:\([^)]+\))?人名.*$/g, '')
        .replace(/（人名[^）]*）/g, '')
        .trim();
      if (cleanedInline) nonDomainLines.push(cleanedInline);
    }
  }

  // Prefer non-domain lexical lines if available; otherwise use stripped domain lines
  let kept = nonDomainLines.length > 0 ? nonDomainLines : strippedDomainLines;

  // Deduplicate semantically identical lines (ignoring leading POS)
  const seenCore = new Set<string>();
  const deduped: string[] = [];
  for (const l of kept) {
    const core = l.replace(/^[a-z]+\.\s*/i, '').replace(/[,，;；\s]+/g, '');
    if (!core || seenCore.has(core)) continue;
    seenCore.add(core);
    deduped.push(l);
  }
  kept = deduped;

  const finalStr = kept.join('\n').trim();

  // Flag for LLM rewrite if:
  // 1. Empty or < 3 chars
  // 2. Only had `[计]/[医]/[经]` lines and no ordinary POS lines (often cryptic technical jargon like `add-on: [经] 比例附加`)
  // 3. Had person-name noise and nothing else left
  // 4. Excessive comma-stuffed jargon (> 85 chars on a single line from legacy [计] dumps)
  const onlyHadDomain = nonDomainLines.length === 0 && strippedDomainLines.length > 0;
  const tooLongJargon = kept.some((l) => l.length > 90 && (l.match(/[,，、]/g)?.length || 0) >= 6);
  const needsRewrite =
    !finalStr ||
    finalStr.length < 3 ||
    onlyHadDomain ||
    tooLongJargon ||
    (hadPersonLine && nonDomainLines.length === 0);

  return { cleaned: finalStr || normalized, needsRewrite };
}

/**
 * Enhanced deterministic UK RP vs US GenAm phonological calibration.
 * Separates genuine UK/US pronunciation differences accurately using spelling + IPA context.
 */
export function calibrateDualIpaV5(
  word: string,
  basePh: string,
  curUk: string,
  curUs: string,
): { phonetic: string; uk: string; us: string; changed: boolean } {
  const lower = word.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(EXTRA_DUAL_IPA, lower)) {
    const [uk, us] = EXTRA_DUAL_IPA[lower];
    return {
      phonetic: us,
      uk,
      us,
      changed: uk !== curUk || us !== curUs,
    };
  }

  const uk0 = normalizeIpaStrict(curUk);
  const us0 = normalizeIpaStrict(curUs);
  const base0 = normalizeIpaStrict(basePh);

  if (uk0 && us0 && uk0 !== us0) {
    return { phonetic: us0, uk: uk0, us: us0, changed: uk0 !== curUk || us0 !== curUs };
  }

  const seed = us0 || uk0 || base0;
  if (!seed) return { phonetic: '', uk: '', us: '', changed: false };

  let ukIn = seed.slice(1, -1);
  let usIn = seed.slice(1, -1);

  // 1. GOAT diphthong: UK /əʊ/ <-> US /oʊ/
  if (ukIn.includes('oʊ')) ukIn = ukIn.replace(/oʊ/g, 'əʊ');
  if (usIn.includes('əʊ')) usIn = usIn.replace(/əʊ/g, 'oʊ');

  // 2. LOT vowel: UK /ɒ/ <-> US /ɑː/ (and reverse when spelling has short o + consonant like `hot`, `stop`, `logic`)
  if (usIn.includes('ɒ')) {
    usIn = usIn.replace(/ɒ/g, 'ɑː');
  } else if (ukIn.includes('ɑː') && /o[bcdfghjklmnpqstvwxz]/.test(lower) && !/ar|al|lm|au|aw/.test(lower)) {
    ukIn = ukIn.replace(/ɑː/g, 'ɒ');
  }

  // 3. Rhoticity: post-vocalic r in US vs non-rhotic UK
  if (/[aeiouy]r/i.test(lower)) {
    // US rhotic enrichment
    usIn = usIn
      .replace(/ɜː(?!r)/g, 'ɜːr')
      .replace(/ɪə(?!r)/g, 'ɪr')
      .replace(/eə(?!r)/g, 'er')
      .replace(/ʊə(?!r)/g, 'ʊr')
      .replace(/ə\(r\)/g, 'ər');

    if (/(?:er|or|ar|re|ur|yr)s?$/i.test(lower)) {
      usIn = usIn.replace(/ə(z|s)?$/g, 'ər$1');
    }
    if (/ar(?![aeiou])/i.test(lower)) {
      usIn = usIn.replace(/ɑː(?!r)/g, 'ɑːr');
    }
    if (/(?:or|oar|our|ore|oor)(?![aeiou])/i.test(lower)) {
      usIn = usIn.replace(/ɔː(?!r)/g, 'ɔːr');
    }

    // UK non-rhotic stripping before consonant or word end
    ukIn = ukIn
      .replace(/ɜːr(?![aeiouəɪʊɔɑæɛʌ])/g, 'ɜː')
      .replace(/ɑːr(?![aeiouəɪʊɔɑæɛʌ])/g, 'ɑː')
      .replace(/ɔːr(?![aeiouəɪʊɔɑæɛʌ])/g, 'ɔː')
      .replace(/ɪr(?![aeiouəɪʊɔɑæɛʌ])/g, 'ɪə')
      .replace(/er(?![aeiouəɪʊɔɑæɛʌ])/g, 'eə')
      .replace(/ʊr(?![aeiouəɪʊɔɑæɛʌ])/g, 'ʊə')
      .replace(/ər(?=[bcdfɡhjklmnpqstvwxzθðʃʒŋ])/g, 'ə')
      .replace(/ər$/g, 'ə(r)')
      .replace(/ərz$/g, 'əz');
  }

  // 4. Suffix `-ary / -ery / -ory` secondary vowel retention in US vs reduction in UK
  if (/ary$/i.test(lower) && lower.length >= 6) {
    if (usIn.endsWith('əri')) usIn = usIn.slice(0, -3) + 'eri';
    else if (usIn.endsWith('ri') && !usIn.endsWith('eri')) usIn = usIn.slice(0, -2) + 'eri';
    if (ukIn.endsWith('eri')) ukIn = ukIn.slice(0, -3) + 'əri';
  } else if (/ory$/i.test(lower) && lower.length >= 6) {
    if (usIn.endsWith('əri')) usIn = usIn.slice(0, -3) + 'ɔːri';
    else if (usIn.endsWith('ri') && !usIn.endsWith('ɔːri')) usIn = usIn.slice(0, -2) + 'ɔːri';
    if (ukIn.endsWith('ɔːri')) ukIn = ukIn.slice(0, -4) + 'əri';
  }

  // 5. `-ization` suffix: UK /aɪˈzeɪʃn/ vs US /əˈzeɪʃn/
  if (lower.endsWith('ization') || lower.endsWith('isation')) {
    if (usIn.includes('aɪˈzeɪʃ')) usIn = usIn.replace('aɪˈzeɪʃ', 'əˈzeɪʃ');
    if (ukIn.includes('əˈzeɪʃ')) ukIn = ukIn.replace('əˈzeɪʃ', 'aɪˈzeɪʃ');
  }

  // 6. Yod-dropping after alveolar /t, d, n/ + /uː/ in US (e.g. tune, due, new, student, attitude)
  if (/(?:tu|du|nu|tew|dew|new)/.test(lower) && !/tur|dur|nur/.test(lower)) {
    if (/[tdn]juː/.test(usIn)) {
      usIn = usIn.replace(/([tdn])juː/g, '$1uː');
    }
  }

  // 7. `-ile` adjective ending: UK /aɪl/ vs US /əl/ (missile, fertile, fragile, sterile, etc.)
  if (lower.endsWith('ile') && lower.length >= 6 && !/(?:while|smile|profile|exile|crocodile|reconcile|compile|revile|beguile)$/.test(lower)) {
    if (usIn.endsWith('aɪl')) usIn = usIn.slice(0, -3) + 'əl';
    if (ukIn.endsWith('əl')) ukIn = ukIn.slice(0, -2) + 'aɪl';
  }

  const uk = `/${ukIn}/`;
  const us = `/${usIn}/`;
  const changed = uk !== curUk || us !== curUs || us !== basePh;
  return { phonetic: us, uk, us, changed };
}

interface M1Task {
  w: string;
  needIpa: boolean;
  needTr: boolean;
  curTr: string;
  curUk: string;
  isCore: boolean;
}

async function main() {
  const t0 = Date.now();
  const cpDir = ensureWorkDirs(MILESTONE);
  snapshotSqlite(MILESTONE);
  updateLedger(MILESTONE, { status: 'running', startedAt: new Date().toISOString() });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  ensureSidecarTables(db);

  const presetSet = new Set<string>(
    (
      db
        .prepare(
          `SELECT DISTINCT bw.word FROM wordbook_words bw
           INNER JOIN wordbooks b ON b.id = bw.book_id
           WHERE b.is_preset = 1`,
        )
        .all() as Array<{ word: string }>
    ).map((r) => r.word.toLowerCase()),
  );

  const allRows = db
    .prepare(
      `SELECT word, phonetic, phonetic_uk, phonetic_us, translation, bnc, frq
       FROM words
       ORDER BY CASE WHEN bnc > 0 THEN bnc ELSE 999999 END ASC, word ASC`,
    )
    .all() as Array<{
    word: string;
    phonetic: string;
    phonetic_uk: string;
    phonetic_us: string;
    translation: string;
    bnc: number;
    frq: number;
  }>;

  // Step A: Deterministic cleaning + RP/GenAm phonological dual-IPA pass
  let detTransCleaned = 0;
  let detIpaCalibrated = 0;
  const tasks: M1Task[] = [];
  const beforeSpotSamples: Array<{ word: string; beforeTr: string; beforeUk: string; beforeUs: string }> = [];

  const updDet = db.prepare(
    `UPDATE words SET phonetic = ?, phonetic_uk = ?, phonetic_us = ?, translation = ?, updated_at = ? WHERE word = ?`,
  );
  const now = Date.now();

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const r of allRows) {
      const w = r.word.toLowerCase();
      const { cleaned, needsRewrite } = cleanTranslationV5(w, r.translation);
      const ipa = calibrateDualIpaV5(w, r.phonetic, r.phonetic_uk, r.phonetic_us);

      const trChanged = cleaned !== r.translation;
      if (trChanged || ipa.changed) {
        updDet.run(ipa.phonetic, ipa.uk, ipa.us, cleaned, now, r.word);
        if (trChanged) detTransCleaned++;
        if (ipa.changed) detIpaCalibrated++;
      }

      const missingIpa = !ipa.uk || !ipa.us;
      // Only queue valid alphabetic/hyphen/space English entries (skip pure numbers/1-char symbols)
      const validLookupWord = /[a-z]{2,}/i.test(w);
      const isCore = presetSet.has(w);

      // Also check core words whose UK==US and spelling suggests possible BATH/stress/vowel UK-US diff
      const suspectCoreDualIpa =
        isCore &&
        !missingIpa &&
        ipa.uk === ipa.us &&
        /(?:ass|ast|ask|aft|alf|anc|ant|ath|aph|ile|ise|ize|ary|ory|ery|tu|du|nu|eau|eur|ogue)$/i.test(w);

      if (validLookupWord && (missingIpa || needsRewrite || suspectCoreDualIpa)) {
        tasks.push({
          w,
          needIpa: missingIpa || suspectCoreDualIpa,
          needTr: needsRewrite,
          curTr: cleaned.slice(0, 80),
          curUk: ipa.uk,
          isCore,
        });
        if (beforeSpotSamples.length < 30 && (needsRewrite || (missingIpa && isCore))) {
          beforeSpotSamples.push({
            word: w,
            beforeTr: r.translation.replace(/\n/g, ' | ').slice(0, 70),
            beforeUk: r.phonetic_uk || '(空)',
            beforeUs: r.phonetic_us || '(空)',
          });
        }
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  console.log(
    `[m1] Deterministic pass done: transCleaned=${detTransCleaned}, ipaCalibrated=${detIpaCalibrated}, llmTasks=${tasks.length}`,
  );

  // Step B: Resumable LLM batch pass (fill all missing IPA + rewrite damaged translations + calibrate tricky UK/US pairs)
  const completed = loadJsonlCheckpointMap<{ w: string; uk?: string; us?: string; tr?: string }>(cpDir, 'w');
  const pending = tasks.filter((t) => !completed.has(t.w));
  console.log(`[m1] Checkpoint already has ${completed.size} words; pending LLM tasks=${pending.length}`);

  if (pending.length > 0) {
    const { lite, helium } = createGeminiClients();
    // Split into core/rewrite-heavy (helium + lite) and pure missing-IPA long-tail (lite)
    const coreOrRewrite = pending.filter((t) => t.needTr || t.isCore);
    const pureIpaTail = pending.filter((t) => !t.needTr && !t.isCore);

    const batches: Array<{ kind: 'mixed' | 'ipa'; items: M1Task[]; useHelium: boolean }> = [];
    for (let i = 0; i < coreOrRewrite.length; i += 80) {
      batches.push({ kind: 'mixed', items: coreOrRewrite.slice(i, i + 80), useHelium: i % 240 === 0 });
    }
    for (let i = 0; i < pureIpaTail.length; i += 110) {
      batches.push({ kind: 'ipa', items: pureIpaTail.slice(i, i + 110), useHelium: false });
    }

    console.log(`[m1] Dispatching ${batches.length} LLM batches (mixed=${coreOrRewrite.length}, pureIpa=${pureIpaTail.length})...`);
    let doneBatches = 0;
    let writtenWords = 0;

    await runWorkerPool(batches, 12, async (batch, workerIdx) => {
      const client = batch.useHelium ? helium : lite;
      const shardPath = path.join(cpDir, `m1-w${String(workerIdx).padStart(2, '0')}.jsonl`);

      const system =
        batch.kind === 'ipa'
          ? [
              'Expert English phonetician (Oxford RP UK & General American US IPA).',
              'For EVERY word in the input array, return JSON {"items":[{"w":"word","uk":"/IPA/","us":"/IPA/"},...]}.',
              'Rules: accurate IPA wrapped in /.../; reflect true RP vs GenAm differences (rhoticity, /ɒ/ vs /ɑː/, /əʊ/ vs /oʊ/, /ɑː/ vs /æ/, stress); for multi-word phrases provide full phrase IPA.',
              'Strictly valid JSON only, no markdown fences, cover ALL input words.',
            ].join('\n')
          : [
              'Expert English-Chinese lexicographer & phonetician.',
              'Input is JSON array of [word, flags, currentShortZh] where flags has "i" (need accurate UK RP & US GenAm /IPA/) and/or "t" (rewrite damaged/jargon/person-name Chinese translation into clean modern learner Chinese with POS like "n. ...\\nv. ...").',
              'For EVERY entry output JSON {"items":[...]} with keys:',
              '- w: exact lowercase word',
              '- uk: accurate UK RP /IPA/ (include when flag has i)',
              '- us: accurate US GenAm /IPA/ (include when flag has i)',
              '- tr: clean concise modern Chinese definition with POS, NO [计]/[医]/[经] tags, NO person-name clutter unless word is ONLY a proper noun (include when flag has t)',
              'Strictly valid JSON only, no markdown fences, cover ALL input entries.',
            ].join('\n');

      const input =
        batch.kind === 'ipa'
          ? JSON.stringify(batch.items.map((x) => x.w))
          : JSON.stringify(
              batch.items.map((x) => [
                x.w,
                `${x.needIpa ? 'i' : ''}${x.needTr ? 't' : ''}`,
                x.needTr ? x.curTr : '',
              ]),
            );

      const expected = new Set(batch.items.map((x) => x.w));
      const resItems = await client.callJsonArray(system, input, { thinkingLevel: 'minimal' });

      const lines: string[] = [];
      const seen = new Set<string>();
      for (const item of resItems) {
        const w = String(item.w || '').trim().toLowerCase();
        if (!w || !expected.has(w) || seen.has(w)) continue;
        seen.add(w);
        const rec: Record<string, string> = { w };
        if (typeof item.uk === 'string') {
          const uk = normalizeIpaStrict(item.uk);
          if (uk) rec.uk = uk;
        }
        if (typeof item.us === 'string') {
          const us = normalizeIpaStrict(item.us);
          if (us) rec.us = us;
        }
        if (typeof item.tr === 'string' && item.tr.trim().length >= 2) {
          rec.tr = item.tr
            .replace(/\\n/g, '\n')
            .replace(DOMAIN_TAG_RE, '')
            .replace(/\r/g, '')
            .trim()
            .slice(0, 180);
        }
        if (rec.uk || rec.us || rec.tr) {
          lines.push(JSON.stringify(rec));
          completed.set(w, rec as { w: string; uk?: string; us?: string; tr?: string });
        }
      }
      if (lines.length > 0) {
        fs.appendFileSync(shardPath, `${lines.join('\n')}\n`, 'utf-8');
        writtenWords += lines.length;
      }
      doneBatches++;
      if (doneBatches % 10 === 0 || doneBatches === batches.length) {
        console.log(
          `[m1] Batches ${doneBatches}/${batches.length} | written=${writtenWords} | liteCalls=${lite.calls}(429:${lite.rateLimits}) heliumCalls=${helium.calls}(429:${helium.rateLimits})`,
        );
      }
    });

    // Retry pass for any missed words (< 2% stragglers)
    const stragglers = tasks.filter((t) => !completed.has(t.w));
    if (stragglers.length > 0 && stragglers.length <= 1500) {
      console.log(`[m1] Retrying ${stragglers.length} straggler words...`);
      const retryBatches: M1Task[][] = [];
      for (let i = 0; i < stragglers.length; i += 50) retryBatches.push(stragglers.slice(i, i + 50));
      const shardPath = path.join(cpDir, 'm1-retry.jsonl');
      await runWorkerPool(retryBatches, 6, async (items) => {
        const expected = new Set(items.map((x) => x.w));
        const resItems = await lite.callJsonArray(
          'Expert English-Chinese lexicographer. For EVERY word return JSON {"items":[{"w":"word","uk":"/IPA/","us":"/IPA/","tr":"POS. clean Chinese"},...]}. No [计]/[医] tags. Strictly JSON.',
          JSON.stringify(items.map((x) => x.w)),
          { thinkingLevel: 'minimal' },
        );
        const lines: string[] = [];
        for (const item of resItems) {
          const w = String(item.w || '').trim().toLowerCase();
          if (!w || !expected.has(w) || completed.has(w)) continue;
          const rec: Record<string, string> = { w };
          const uk = normalizeIpaStrict(String(item.uk || ''));
          const us = normalizeIpaStrict(String(item.us || ''));
          if (uk) rec.uk = uk;
          if (us) rec.us = us;
          const tr = sanitizeStr(item.tr, 160).replace(DOMAIN_TAG_RE, '').trim();
          if (tr.length >= 2) rec.tr = tr;
          if (rec.uk || rec.us || rec.tr) {
            lines.push(JSON.stringify(rec));
            completed.set(w, rec as { w: string; uk?: string; us?: string; tr?: string });
          }
        }
        if (lines.length > 0) fs.appendFileSync(shardPath, `${lines.join('\n')}\n`, 'utf-8');
      });
    }
  }

  // Step C: Atomic merge into SQLite
  const allPatches = loadJsonlCheckpointMap<{ w: string; uk?: string; us?: string; tr?: string }>(cpDir, 'w');
  let mergedIpa = 0;
  let mergedTr = 0;
  const selCur = db.prepare('SELECT phonetic, phonetic_uk, phonetic_us, translation FROM words WHERE word = ?');
  const updPatch = db.prepare(
    'UPDATE words SET phonetic = ?, phonetic_uk = ?, phonetic_us = ?, translation = ?, updated_at = ? WHERE word = ?',
  );
  const mergeTs = Date.now();

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [w, patch] of allPatches.entries()) {
      const cur = selCur.get(w) as
        | { phonetic: string; phonetic_uk: string; phonetic_us: string; translation: string }
        | undefined;
      if (!cur) continue;
      const nextUk = patch.uk || cur.phonetic_uk || patch.us || '';
      const nextUs = patch.us || cur.phonetic_us || patch.uk || '';
      const nextPh = nextUs || nextUk || cur.phonetic;
      const nextTr = patch.tr && patch.tr.length >= 2 ? patch.tr : cur.translation;
      if (nextUk !== cur.phonetic_uk || nextUs !== cur.phonetic_us) mergedIpa++;
      if (nextTr !== cur.translation) mergedTr++;
      updPatch.run(nextPh, nextUk, nextUs, nextTr, mergeTs, w);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Collect M1 Acceptance Gate Metrics
  const stats = db
    .prepare(
      `SELECT
        COUNT(*) total,
        SUM(CASE WHEN phonetic = '' AND phonetic_uk = '' AND phonetic_us = '' THEN 1 ELSE 0 END) no_ipa,
        SUM(CASE WHEN phonetic_uk != '' AND phonetic_us != '' AND phonetic_uk != phonetic_us THEN 1 ELSE 0 END) diff_ipa,
        SUM(CASE WHEN translation LIKE '%[计]%' OR translation LIKE '%[医]%' OR translation LIKE '%[经]%' OR translation LIKE '%[法]%' THEN 1 ELSE 0 END) domain_residue,
        SUM(CASE WHEN translation LIKE '%人名%' THEN 1 ELSE 0 END) person_residue,
        SUM(CASE WHEN length(trim(translation)) < 2 THEN 1 ELSE 0 END) empty_tr
      FROM words`,
    )
    .get() as Record<string, number>;

  // Build 30-word spot-check report
  const reportLines: string[] = [
    '# Milestone 1 Acceptance Report — Noise Cleanup & Dual-IPA Calibration',
    '',
    `- Elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`,
    `- Total words: ${stats.total}`,
    `- Missing IPA remaining: ${stats.no_ipa} (down from 5,933)`,
    `- Distinct UK vs US Dual-IPA entries: ${stats.diff_ipa} (up from 8,623)`,
    `- Domain tag residue (\`[计]/[医]/[经]/[法]\`): ${stats.domain_residue} (down from 8,690)`,
    `- Person-name residue: ${stats.person_residue} (down from 1,121)`,
    `- Empty/broken translations: ${stats.empty_tr}`,
    `- Patches applied: IPA=${mergedIpa}, Translations=${mergedTr}`,
    '',
    '## 30-Word Before/After Spot-Check Sample',
    '',
    '| Word | Before Translation | After Translation | UK IPA | US IPA |',
    '| :--- | :--- | :--- | :--- | :--- |',
  ];

  for (const s of beforeSpotSamples.slice(0, 30)) {
    const after = selCur.get(s.word) as
      | { phonetic_uk: string; phonetic_us: string; translation: string }
      | undefined;
    if (!after) continue;
    reportLines.push(
      `| ${s.word} | ${s.beforeTr.replace(/\|/g, '/')} | ${after.translation.replace(/\n/g, ' ; ').replace(/\|/g, '/').slice(0, 75)} | ${after.phonetic_uk} | ${after.phonetic_us} |`,
    );
  }

  writeMarkdownReport('m1-report.md', reportLines.join('\n'));
  logQaAudit(db, MILESTONE, stats.total, stats.no_ipa < 50 && stats.domain_residue < 80 ? 1 : 0, mergedIpa + mergedTr, stats);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();

  updateLedger(MILESTONE, {
    status: 'done',
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    stats,
  });

  console.log('[m1] COMPLETED!', JSON.stringify(stats));
}

if (process.argv[1] && process.argv[1].endsWith('m1-clean-and-ipa.ts')) {
  main().catch((err) => {
    console.error('[m1] Fatal:', err);
    process.exit(1);
  });
}
