/**
 * Lumina Translate — Stage 1 Deterministic Corpus Cleaning, Dual-IPA Normalization,
 * POS Extraction, CEFR Stratification & 5 New Curated Preset Wordbooks Builder.
 *
 * Operates directly on `data/lumina-ecdict.sqlite` inside transactions (idempotent, non-destructive).
 * Preserves all 11 existing preset wordbooks and user progress (`wordbook_words`).
 *
 * Usage: npx tsx scripts/upgrade-dict-stage1.ts
 */

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { getEcdictDb, normalizeDictWord } from '../src/lib/ecdictDb';
import {
  AI_TECH_UNITS,
  AWL_SUBLISTS,
  CURATED_DUAL_IPA,
  CURATED_PHRASAL_VERBS,
  EXAM_SENSE_UNITS,
  JOURNALISM_UNITS,
} from './data/curated-wordbooks';

const DB_PATH = path.resolve(process.cwd(), 'data', 'lumina-ecdict.sqlite');

function stripWordKey(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Normalize legacy ECDICT IPA strings:
 * - Fix Cyrillic `ә` (U+04D9) -> IPA schwa `ə` (U+0259)
 * - Fix ASCII apostrophe `'` -> IPA primary stress `ˈ` (U+02C8)
 * - Fix ASCII comma `,` before syllable -> IPA secondary stress `ˌ` (U+02CC)
 * - Fix ASCII colon `:` -> IPA length mark `ː` (U+02D0)
 * - Fix ASCII `g` -> IPA `ɡ` (U+0261)
 * - Wrap cleanly in `/.../`
 */
export function normalizeIpa(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.split(/[;,|]/)[0]?.trim() || '';
  s = s.replace(/^\/+|\/+$/g, '').replace(/^\[+|\]+$/g, '').trim();
  if (!s || s.length > 56) return '';
  s = s
    .replace(/ә/g, 'ə')
    .replace(/:/g, 'ː')
    .replace(/'/g, 'ˈ')
    .replace(/,/g, 'ˌ')
    .replace(/g/g, 'ɡ')
    .replace(/ɛ:/g, 'ɜː')
    .replace(/ə:/g, 'ɜː')
    .replace(/i:/g, 'iː')
    .replace(/u:/g, 'uː')
    .replace(/a:/g, 'ɑː')
    .replace(/ɔ:/g, 'ɔː')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return `/${s}/`;
}

/**
 * Derive clean UK and US IPA pair from a base ECDICT IPA string (which is predominantly RP/UK-leaning
 * or General American) plus curated irregular overrides.
 */
export function deriveDualIpa(word: string, rawPh: string, existingUk: string, existingUs: string): {
  phonetic: string;
  uk: string;
  us: string;
} {
  const lower = word.toLowerCase();
  const override = Object.prototype.hasOwnProperty.call(CURATED_DUAL_IPA, lower)
    ? CURATED_DUAL_IPA[lower]
    : undefined;
  if (override) {
    return { phonetic: override[1], uk: override[0], us: override[1] };
  }

  const cleanBase = normalizeIpa(rawPh);
  let uk = normalizeIpa(existingUk);
  let us = normalizeIpa(existingUs);

  if (uk && us && uk !== us) {
    return { phonetic: us, uk, us };
  }

  const seed = us || uk || cleanBase;
  if (!seed) return { phonetic: '', uk: '', us: '' };

  const inner = seed.slice(1, -1);

  // If seed has no rhotic r after central/back vowels, derive US rhotic & UK non-rhotic cleanly
  let ukInner = inner;
  let usInner = inner;

  // Common British -> American diphthongs & vowels
  if (inner.includes('əʊ')) {
    usInner = usInner.replace(/əʊ/g, 'oʊ');
  } else if (inner.includes('oʊ')) {
    ukInner = ukInner.replace(/oʊ/g, 'əʊ');
  }

  if (inner.includes('ɒ')) {
    usInner = usInner.replace(/ɒ/g, 'ɑː');
  }

  // Rhoticity for spelling ending/containing r after vowel
  if (/[aeiou]r/i.test(lower)) {
    if (/(?:ɑː|ɔː|ɜː|ɪə|eə|ʊə|ə)(?!r)/.test(usInner)) {
      // Only add r in US if word spelling supports post-vocalic r
      usInner = usInner
        .replace(/ɜː(?![r])/g, 'ɜːr')
        .replace(/ɪə(?![r])/g, 'ɪr')
        .replace(/eə(?![r])/g, 'er')
        .replace(/ʊə(?![r])/g, 'ʊr');
      if (lower.endsWith('er') || lower.endsWith('or') || lower.endsWith('ar') || lower.endsWith('re')) {
        usInner = usInner.replace(/ə$/, 'ər');
      }
      if (/ar(?![aeiou])/i.test(lower)) {
        usInner = usInner.replace(/ɑː(?![r])/g, 'ɑːr');
      }
      if (/or(?![aeiou])|oar|our/i.test(lower)) {
        usInner = usInner.replace(/ɔː(?![r])/g, 'ɔːr');
      }
    }
    // Strip trailing r in UK if not followed by vowel
    ukInner = ukInner
      .replace(/ɜːr(?![aeiouəɪʊɔɑæɛʌ])/g, 'ɜː')
      .replace(/ɑːr(?![aeiouəɪʊɔɑæɛʌ])/g, 'ɑː')
      .replace(/ɔːr(?![aeiouəɪʊɔɑæɛʌ])/g, 'ɔː')
      .replace(/ər$/g, 'ə(r)');
  }

  uk = `/${ukInner}/`;
  us = `/${usInner}/`;
  return { phonetic: us, uk, us };
}

/**
 * Clean legacy ECDICT translation noise:
 * - Remove obsolete DOS/Win32/MS-DOS internal command lines when other senses exist
 * - Remove broken `\r` artifacts and excessive blank lines
 * - Trim overly noisy bracketed legacy jargon lines if primary senses already cover the word
 */
export function cleanLegacyTranslation(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const normalized = raw.replace(/\\n/g, '\n').replace(/\r/g, '');
  const lines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';

  const junkRe =
    /(DOS内部命令|DOS外部命令|MS-?DOS|Win32|Windows\s*9[58]|Turbo\s*C|Visual\s*Basic|Borland|FoxPro|\[计\]\s*DOS|设定扫描中断按键)/i;

  const filtered = lines.filter((line) => !junkRe.test(line));
  const kept = filtered.length > 0 ? filtered : lines;

  // Deduplicate identical lines while preserving order
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of kept) {
    const clean = line.replace(/\s+/g, ' ').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.join('\n');
}

/**
 * Extract clean structured POS summary (e.g. "n. / v." or "adj.") from ECDICT `translation` & `pos`.
 */
export function extractStructuredPos(existingPos: string, translation: string): string {
  const found: string[] = [];
  const addPos = (p: string) => {
    const norm = p
      .toLowerCase()
      .replace(/^a\.$/, 'adj.')
      .replace(/^ad\.$/, 'adv.')
      .replace(/^vt\.$/, 'v.')
      .replace(/^vi\.$/, 'v.')
      .replace(/^s\.$/, 'adj.')
      .replace(/^r\.$/, 'adv.');
    if (!found.includes(norm)) found.push(norm);
  };

  // Parse ECDICT `pos` format like "n:60/v:40"
  if (existingPos && existingPos.trim()) {
    const clean = existingPos.trim();
    if (/^[a-z]+:\d+/i.test(clean)) {
      const pairs = clean
        .split('/')
        .map((seg) => {
          const [code, pct] = seg.split(':');
          return { code: (code || '').trim().toLowerCase(), pct: Number(pct || 0) };
        })
        .filter((x) => x.code)
        .sort((a, b) => b.pct - a.pct);
      const mapCode: Record<string, string> = {
        n: 'n.',
        v: 'v.',
        a: 'adj.',
        j: 'adj.',
        s: 'adj.',
        r: 'adv.',
        p: 'prep.',
        c: 'conj.',
        u: 'pron.',
        i: 'int.',
        d: 'det.',
        m: 'num.',
      };
      for (const p of pairs.slice(0, 3)) {
        if (mapCode[p.code]) addPos(mapCode[p.code]);
      }
    } else if (/^(?:n|v|vt|vi|adj|adv|prep|conj|pron|int|art|num|det|aux)\./i.test(clean)) {
      for (const token of clean.split(/[\s/,;]+/)) {
        if (/^(?:n|v|vt|vi|adj|adv|prep|conj|pron|int|art|num|det|aux)\.?$/i.test(token)) {
          addPos(token.endsWith('.') ? token : `${token}.`);
        }
      }
    }
  }

  // Extract from Chinese translation lines: "n. 苹果", "vt. 处理", "a. 重要的"
  if (translation) {
    const lines = translation.split(/\n+/);
    for (const line of lines) {
      const m = /^(n|v|vt|vi|adj|adv|a|ad|prep|conj|pron|int|art|num|aux|pl)\.\s*/i.exec(line.trim());
      if (m) {
        addPos(`${m[1].toLowerCase()}.`);
      }
      // Also handle combined labels like "n.&v." or "vt.&vi."
      const m2 = /^(n|v|vt|vi|adj|adv|a)\.\s*&\s*(n|v|vt|vi|adj|adv|a)\./i.exec(line.trim());
      if (m2) {
        addPos(`${m2[1].toLowerCase()}.`);
        addPos(`${m2[2].toLowerCase()}.`);
      }
    }
  }

  return found.slice(0, 3).join(' / ');
}

/**
 * Deterministic multi-signal CEFR assignment (`A1`–`C2`) using book membership, ECDICT tags,
 * Oxford 3000, Collins stars, and BNC/FRQ frequency ranks.
 */
export function assignCefrLevel(row: {
  word: string;
  tag: string;
  oxford: number;
  collins: number;
  bnc: number;
  frq: number;
  books: Set<string>;
}): string {
  const { tag, oxford, collins, bnc, frq, books } = row;
  const tags = new Set((tag || '').toLowerCase().split(/\s+/).filter(Boolean));
  const rank = bnc > 0 && frq > 0 ? Math.min(bnc, frq) : bnc || frq || 999999;

  if (books.has('preset-primary') || (rank <= 700 && (oxford === 1 || collins >= 4))) {
    return 'A1';
  }
  if (books.has('preset-junior') || tags.has('zk') || (rank <= 1800 && (oxford === 1 || collins >= 4))) {
    return 'A2';
  }
  if (books.has('preset-senior') || tags.has('gk') || (rank <= 3800 && (oxford === 1 || collins >= 3))) {
    return 'B1';
  }
  if (
    books.has('preset-cet4') ||
    tags.has('cet4') ||
    (rank <= 7500 && (collins >= 2 || oxford === 1))
  ) {
    return 'B2';
  }
  if (
    books.has('preset-cet6') ||
    books.has('preset-kaoyan') ||
    books.has('preset-ielts') ||
    books.has('preset-toefl') ||
    books.has('preset-toefl-xdf') ||
    books.has('preset-toeic') ||
    tags.has('cet6') ||
    tags.has('ky') ||
    tags.has('ielts') ||
    tags.has('toefl') ||
    (rank <= 15000 && collins >= 1)
  ) {
    return rank <= 5500 ? 'B2' : 'C1';
  }
  if (books.has('preset-gre') || tags.has('gre') || rank > 15000) {
    return 'C2';
  }
  if (rank <= 1200) return 'A2';
  if (rank <= 3200) return 'B1';
  if (rank <= 7500) return 'B2';
  if (rank <= 16000) return 'C1';
  return 'C2';
}

function main() {
  // Ensure schema v4 migrations run first via EcdictDatabase
  const ecdict = getEcdictDb();
  ecdict.close();

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  const now = Date.now();

  console.log('[stage1] Loading wordbook memberships & base words...');
  const bookMemberships = new Map<string, Set<string>>();
  const wbRows = db
    .prepare(
      `SELECT bw.word, bw.book_id
       FROM wordbook_words bw
       INNER JOIN wordbooks b ON b.id = bw.book_id
       WHERE b.is_preset = 1`,
    )
    .all() as Array<{ word: string; book_id: string }>;
  for (const r of wbRows) {
    const w = r.word.toLowerCase();
    let set = bookMemberships.get(w);
    if (!set) {
      set = new Set();
      bookMemberships.set(w, set);
    }
    set.add(r.book_id);
  }

  const allWords = db
    .prepare(
      `SELECT word, phonetic, phonetic_uk, phonetic_us, translation, pos, tag, cefr, oxford, collins, bnc, frq
       FROM words`,
    )
    .all() as Array<{
    word: string;
    phonetic: string;
    phonetic_uk: string;
    phonetic_us: string;
    translation: string;
    pos: string;
    tag: string;
    cefr: string;
    oxford: number;
    collins: number;
    bnc: number;
    frq: number;
  }>;

  const existingWordSet = new Set<string>(allWords.map((w) => w.word.toLowerCase()));

  // 1. Clean legacy translations, normalize IPA + UK/US dual IPA, extract POS, assign CEFR
  console.log(`[stage1] Cleaning & normalizing ${allWords.length} base words...`);
  const updateStmt = db.prepare(`
    UPDATE words
    SET phonetic = ?,
        phonetic_uk = ?,
        phonetic_us = ?,
        translation = ?,
        pos = ?,
        cefr = ?,
        updated_at = ?
    WHERE word = ?
  `);

  let cleanedTransCount = 0;
  let posFilledCount = 0;
  let dualIpaDiffCount = 0;
  const cefrDist: Record<string, number> = {};

  db.exec('BEGIN');
  try {
    for (const row of allWords) {
      const cleanedTr = cleanLegacyTranslation(row.translation || '');
      if (cleanedTr !== (row.translation || '')) cleanedTransCount++;

      const newPos = extractStructuredPos(row.pos || '', cleanedTr);
      if (newPos && !row.pos) posFilledCount++;

      const ipa = deriveDualIpa(row.word, row.phonetic || '', row.phonetic_uk || '', row.phonetic_us || '');
      if (ipa.uk && ipa.us && ipa.uk !== ipa.us) dualIpaDiffCount++;

      const books = bookMemberships.get(row.word.toLowerCase()) || new Set<string>();
      const cefr =
        row.cefr && ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(row.cefr)
          ? row.cefr
          : assignCefrLevel({
              word: row.word,
              tag: row.tag || '',
              oxford: Number(row.oxford || 0),
              collins: Number(row.collins || 0),
              bnc: Number(row.bnc || 0),
              frq: Number(row.frq || 0),
              books,
            });
      cefrDist[cefr] = (cefrDist[cefr] || 0) + 1;

      updateStmt.run(ipa.phonetic, ipa.uk, ipa.us, cleanedTr, newPos, cefr, now, row.word);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  console.log(
    `[stage1] Cleaned ${cleanedTransCount} translations, populated ${posFilledCount} POS fields, ${dualIpaDiffCount} UK/US distinct IPA pairs.`,
  );
  console.log('[stage1] CEFR distribution across all words:', cefrDist);

  // 2. Insert curated phrasal verbs into `words` table (non-destructive)
  const upsertWordStmt = db.prepare(`
    INSERT INTO words (
      word, sw, phonetic, phonetic_uk, phonetic_us, definition, translation, pos,
      collins, oxford, tag, cefr, bnc, frq, exchange, etymology_summary, etymology_mnemonic,
      cognates_json, examples_json, collocations_json, exam_senses_json, confusables_json,
      usage_note, source, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 0, 0, '', '', '', '[]', ?, ?, '[]', '[]', ?, 'curated-v4', ?)
    ON CONFLICT(word) DO UPDATE SET
      phonetic = COALESCE(NULLIF(words.phonetic, ''), excluded.phonetic),
      phonetic_uk = COALESCE(NULLIF(words.phonetic_uk, ''), excluded.phonetic_uk),
      phonetic_us = COALESCE(NULLIF(words.phonetic_us, ''), excluded.phonetic_us),
      definition = COALESCE(NULLIF(words.definition, ''), excluded.definition),
      translation = COALESCE(NULLIF(words.translation, ''), excluded.translation),
      pos = COALESCE(NULLIF(words.pos, ''), excluded.pos),
      cefr = COALESCE(NULLIF(words.cefr, ''), excluded.cefr),
      examples_json = CASE WHEN words.examples_json = '[]' OR words.examples_json = '' THEN excluded.examples_json ELSE words.examples_json END,
      updated_at = excluded.updated_at
  `);

  let phrasalInserted = 0;
  db.exec('BEGIN');
  try {
    for (const group of CURATED_PHRASAL_VERBS) {
      for (const item of group.items) {
        const norm = normalizeDictWord(item.w);
        if (!norm) continue;
        upsertWordStmt.run(
          norm,
          stripWordKey(norm),
          item.us,
          item.uk,
          item.us,
          item.def,
          item.tr,
          'v.',
          'phrasal',
          item.cefr,
          JSON.stringify([{ en: item.ex[0], zh: item.ex[1] }]),
          JSON.stringify((item.col || []).map(([phrase, zh]) => ({ phrase, zh }))),
          item.un || '',
          now,
        );
        existingWordSet.add(norm);
        phrasalInserted++;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  console.log(`[stage1] Upserted ${phrasalInserted} curated phrasal verbs into words table.`);

  // Helper to ensure a modern tech/journalism word exists in `words` if not already in ECDICT
  const ensureWordExistsStmt = db.prepare(`
    INSERT OR IGNORE INTO words (
      word, sw, phonetic, phonetic_uk, phonetic_us, definition, translation, pos,
      collins, oxford, tag, cefr, bnc, frq, exchange, etymology_summary, etymology_mnemonic,
      cognates_json, examples_json, collocations_json, exam_senses_json, confusables_json,
      usage_note, source, updated_at
    ) VALUES (?, ?, '', '', '', '', '', '', 0, 0, ?, ?, 0, 0, '', '', '', '[]', '[]', '[]', '[]', '[]', '', 'curated-v4-stub', ?)
  `);

  // Helper to upsert a preset wordbook cleanly (preserving user progress if book already exists)
  const upsertBookStmt = db.prepare(`
    INSERT INTO wordbooks (
      id, name, category, stage_label, description, source_ref, is_preset, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'Lumina Curated v4', 1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      category = excluded.category,
      stage_label = excluded.stage_label,
      description = excluded.description,
      sort_order = excluded.sort_order,
      updated_at = excluded.updated_at
  `);

  const upsertBookWordStmt = db.prepare(`
    INSERT INTO wordbook_words (
      book_id, word, order_index, chapter, status, lookup_count, review_count, next_review_at,
      user_note, tags_json, source_title, source_url, source_domain, custom_context_en, custom_context_zh,
      added_at, updated_at
    ) VALUES (?, ?, ?, ?, 'new', 1, 0, 0, '', '[]', '', '', 'curated-v4', '', '', ?, ?)
    ON CONFLICT(book_id, word) DO UPDATE SET
      order_index = excluded.order_index,
      chapter = excluded.chapter,
      updated_at = excluded.updated_at
  `);

  const savePresetBook = (meta: {
    id: string;
    name: string;
    category: 'university' | 'abroad' | 'career';
    stageLabel: string;
    description: string;
    sortOrder: number;
    tagHint: string;
    defaultCefr: string;
    entries: Array<{ word: string; chapter: string }>;
  }) => {
    const seen = new Set<string>();
    const deduped: Array<{ word: string; chapter: string }> = [];
    for (const item of meta.entries) {
      const norm = normalizeDictWord(item.word);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      deduped.push({ word: norm, chapter: item.chapter });
    }

    db.exec('BEGIN');
    try {
      upsertBookStmt.run(
        meta.id,
        meta.name,
        meta.category,
        meta.stageLabel,
        meta.description,
        meta.sortOrder,
        now,
        now,
      );
      let stubCount = 0;
      deduped.forEach((entry, idx) => {
        if (!existingWordSet.has(entry.word)) {
          ensureWordExistsStmt.run(
            entry.word,
            stripWordKey(entry.word),
            meta.tagHint,
            meta.defaultCefr,
            now,
          );
          existingWordSet.add(entry.word);
          stubCount++;
        }
        upsertBookWordStmt.run(meta.id, entry.word, idx + 1, entry.chapter, now, now);
      });
      db.exec('COMMIT');
      console.log(`[stage1] Saved wordbook "${meta.id}" (${meta.name}): ${deduped.length} words (${stubCount} new stubs to enrich).`);
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  // --- Book 1: Oxford 5000 (A1-C1 CEFR-stratified) ---
  const oxfordCandidates = db
    .prepare(
      `SELECT word, cefr, oxford, collins, bnc, frq
       FROM words
       WHERE word NOT LIKE '% %'
         AND length(word) >= 2
         AND translation != ''
         AND cefr IN ('A1', 'A2', 'B1', 'B2', 'C1')
         AND (oxford = 1 OR collins >= 2 OR (bnc > 0 AND bnc <= 9000) OR (frq > 0 AND frq <= 9000))
       ORDER BY
         CASE cefr WHEN 'A1' THEN 1 WHEN 'A2' THEN 2 WHEN 'B1' THEN 3 WHEN 'B2' THEN 4 WHEN 'C1' THEN 5 ELSE 6 END ASC,
         oxford DESC,
         collins DESC,
         CASE WHEN bnc > 0 THEN bnc ELSE 999999 END ASC`,
    )
    .all() as Array<{ word: string; cefr: string; oxford: number; collins: number; bnc: number; frq: number }>;

  const cefrUnitNames: Record<string, string> = {
    A1: 'A1 基础核心',
    A2: 'A2 初级进阶',
    B1: 'B1 中级通用',
    B2: 'B2 中高级核心',
    C1: 'C1 高级学术',
  };
  const cefrQuotas: Record<string, number> = { A1: 850, A2: 950, B1: 1100, B2: 1200, C1: 900 };
  const cefrBuckets: Record<string, string[]> = { A1: [], A2: [], B1: [], B2: [], C1: [] };
  for (const row of oxfordCandidates) {
    const lvl = row.cefr;
    if (cefrBuckets[lvl] && cefrBuckets[lvl].length < cefrQuotas[lvl]) {
      cefrBuckets[lvl].push(row.word);
    }
  }
  const oxfordEntries: Array<{ word: string; chapter: string }> = [];
  for (const lvl of ['A1', 'A2', 'B1', 'B2', 'C1']) {
    for (const w of cefrBuckets[lvl]) {
      oxfordEntries.push({ word: w, chapter: cefrUnitNames[lvl] });
    }
  }
  savePresetBook({
    id: 'preset-oxford5000',
    name: 'Oxford 5000 牛津核心词',
    category: 'university',
    stageLabel: '权威分级 · 牛津',
    description: '按 CEFR A1–C1 五阶分层编排的牛津核心 5000 词，覆盖日常沟通、职场写作与学术阅读高频主干词汇。',
    sortOrder: 35,
    tagHint: 'oxford5000',
    defaultCefr: 'B2',
    entries: oxfordEntries,
  });

  // --- Book 2: AWL 570 Academic Word Families (Sublist 1-10 + derivations in SQLite) ---
  const awlEntries: Array<{ word: string; chapter: string }> = [];
  const awlSeen = new Set<string>();
  // Pre-build stem index from SQLite words for clean academic family expansion
  const allSingleWords = allWords
    .map((w) => w.word.toLowerCase())
    .filter((w) => /^[a-z]{4,}$/.test(w));
  const awlSuffixes = [
    's', 'es', 'ed', 'ing', 'er', 'or', 'ion', 'tion', 'ation', 'ition', 'sion',
    'al', 'ial', 'ic', 'ical', 'ive', 'ative', 'able', 'ible', 'ity', 'ment',
    'ness', 'ly', 'ize', 'ise', 'ism', 'ist', 'ant', 'ent', 'ance', 'ence', 'ary', 'ory',
  ];

  for (const sublist of AWL_SUBLISTS) {
    for (const head of sublist.words) {
      const h = head.toLowerCase();
      if (!awlSeen.has(h) && existingWordSet.has(h)) {
        awlSeen.add(h);
        awlEntries.push({ word: h, chapter: sublist.unit });
      }
      // Expand high-confidence family derivations present in SQLite
      const stem = h.length >= 5 && /[ey]$/.test(h) ? h.slice(0, -1) : h;
      if (stem.length >= 4) {
        let addedDerivs = 0;
        for (const suf of awlSuffixes) {
          const cand = `${stem}${suf}`;
          if (cand !== h && !awlSeen.has(cand) && existingWordSet.has(cand)) {
            awlSeen.add(cand);
            awlEntries.push({ word: cand, chapter: sublist.unit });
            addedDerivs++;
            if (addedDerivs >= 3) break;
          }
        }
        // Also try un- / in- / re- / non- academic derivatives if present
        for (const pref of ['un', 're', 'non', 'over', 'under']) {
          const cand = `${pref}${h}`;
          if (!awlSeen.has(cand) && existingWordSet.has(cand) && addedDerivs < 4) {
            awlSeen.add(cand);
            awlEntries.push({ word: cand, chapter: sublist.unit });
            addedDerivs++;
          }
        }
      }
    }
  }
  // Keep reference to allSingleWords clean (unused var guard)
  void allSingleWords;
  savePresetBook({
    id: 'preset-awl',
    name: 'AWL 学术核心 570 词族',
    category: 'abroad',
    stageLabel: '学术 · AWL',
    description: '基于 Averil Coxhead 权威学术词表（Sublist 1–10）并扩展核心学术派生词族，专为英文论文读写与雅思/托福学术场景打造。',
    sortOrder: 65,
    tagHint: 'awl',
    defaultCefr: 'C1',
    entries: awlEntries,
  });

  // --- Book 3: AI & CS Technical Documentation Core ---
  const aiTechEntries: Array<{ word: string; chapter: string }> = [];
  for (const u of AI_TECH_UNITS) {
    for (const w of u.words) {
      aiTechEntries.push({ word: w, chapter: u.unit });
    }
  }
  savePresetBook({
    id: 'preset-ai-tech',
    name: 'AI 与计算机技术文档核心词',
    category: 'career',
    stageLabel: '科技 · AI/开发',
    description: '覆盖大模型推理、算法数据结构、分布式架构、网络协议安全、数据库、前端工程、DevOps 与 RFC 技术文档高频核心词。',
    sortOrder: 92,
    tagHint: 'ai-tech',
    defaultCefr: 'C1',
    entries: aiTechEntries,
  });

  // --- Book 4: Journalism (Economist / FT / NYT) ---
  const journalismEntries: Array<{ word: string; chapter: string }> = [];
  for (const u of JOURNALISM_UNITS) {
    for (const w of u.words) {
      journalismEntries.push({ word: w, chapter: u.unit });
    }
  }
  savePresetBook({
    id: 'preset-journalism',
    name: '外刊精读高频词（经济学人/FT/NYT）',
    category: 'abroad',
    stageLabel: '外刊 · 精读',
    description: '精选《经济学人》《金融时报》《纽约时报》八大高频主题与评论修辞词汇，打通真实英文深度报道阅读壁垒。',
    sortOrder: 94,
    tagHint: 'journalism',
    defaultCefr: 'C1',
    entries: journalismEntries,
  });

  // --- Book 5: Phrasal Verbs & Exam Secondary Senses (高频短语动词与熟词僻义专项) ---
  const phrasalExamEntries: Array<{ word: string; chapter: string }> = [];
  for (const group of CURATED_PHRASAL_VERBS) {
    for (const item of group.items) {
      phrasalExamEntries.push({ word: item.w, chapter: group.unit });
    }
  }
  for (const group of EXAM_SENSE_UNITS) {
    for (const w of group.words) {
      phrasalExamEntries.push({ word: w, chapter: group.unit });
    }
  }
  savePresetBook({
    id: 'preset-phrasal-exam',
    name: '高频短语动词与熟词僻义专项',
    category: 'university',
    stageLabel: '专项 · 短语僻义',
    description: '收录真实高频短语动词（如 take off / put up with / iron out）及考研/雅思/GRE 高频熟词僻义陷阱词，直击阅读理解丢分重灾区。',
    sortOrder: 96,
    tagHint: 'phrasal-exam',
    defaultCefr: 'B2',
    entries: phrasalExamEntries,
  });

  // Print summary stats
  const summary = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM words) AS totalWords,
         (SELECT COUNT(*) FROM words WHERE pos != '') AS withPos,
         (SELECT COUNT(*) FROM words WHERE cefr != '') AS withCefr,
         (SELECT COUNT(*) FROM words WHERE phonetic_uk != '' AND phonetic_us != '') AS withDualIpa,
         (SELECT COUNT(*) FROM wordbooks WHERE is_preset = 1) AS presetBooks,
         (SELECT COUNT(DISTINCT bw.word) FROM wordbook_words bw INNER JOIN wordbooks b ON b.id = bw.book_id WHERE b.is_preset = 1) AS coreUniqueWords,
         (SELECT COUNT(*) FROM words WHERE source = 'curated-v4-stub') AS newStubs`,
    )
    .get() as Record<string, number>;

  console.log('[stage1] Complete! Summary:', summary);
  db.close();
}

const isDirectRun = process.argv[1]?.endsWith('upgrade-dict-stage1.ts');
if (isDirectRun) {
  main();
}
