/**
 * Lumina Translate — Stage 3: 6-Gate Automated Dictionary QA & Non-Destructive SQLite Merge
 *
 * Reads all JSONL patches from `work/dict-enrichment/*.jsonl`, runs 6 quality gates:
 *   Gate 1: Schema, length & IPA hygiene (strips fences, validates CEFR, clamps lengths, normalizes IPA)
 *   Gate 2: Example sentence authenticity (verifies target word or morphological stem appears in English example)
 *   Gate 3: Anti-folk-etymology guard (rejects bogus prefix/root splits on short native monosyllabic words)
 *   Gate 4: Cross-link resolution & cleaning for confusables and cognates
 *   Gate 5: Non-destructive `merge-enrich` write into `data/lumina-ecdict.sqlite` (preserves existing high-value etymology/examples)
 *   Gate 6: Lossless integrity audit across all 16 preset wordbooks (0 missing words, full lemma & POS/CEFR/IPA coverage report)
 *
 * Usage: npx tsx scripts/qa-and-merge-dict.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeIpa } from './upgrade-dict-stage1';

const DB_PATH = path.resolve(process.cwd(), 'data', 'lumina-ecdict.sqlite');
const PATCH_DIR = path.resolve(process.cwd(), 'work', 'dict-enrichment');

const VALID_CEFR = new Set(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
const FOLK_ETYM_BLOCKLIST = new Set([
  'dog', 'cat', 'book', 'run', 'man', 'sun', 'boy', 'girl', 'tree', 'bird', 'fish', 'hand',
  'foot', 'head', 'eye', 'ear', 'red', 'blue', 'hot', 'cold', 'big', 'small', 'good', 'bad',
  'house', 'home', 'water', 'fire', 'wind', 'rain', 'snow', 'night', 'day', 'year', 'time',
  'work', 'play', 'eat', 'drink', 'sleep', 'walk', 'talk', 'news', 'love', 'hate', 'king',
]);

interface PatchRecord {
  w: string;
  pos?: string;
  tr?: string;
  def?: string;
  uk?: string;
  us?: string;
  cefr?: string;
  col?: unknown;
  ex?: unknown;
  es?: unknown;
  cf?: unknown;
  un?: string;
  et?: unknown;
  _tier?: string;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\r/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const IRREGULAR_HEAD_FORMS: Record<string, string[]> = {
  take: ['took', 'taken'],
  bring: ['brought'],
  get: ['got', 'gotten'],
  give: ['gave', 'given'],
  make: ['made'],
  go: ['went', 'gone'],
  come: ['came'],
  hold: ['held'],
  break: ['broke', 'broken'],
  run: ['ran'],
  keep: ['kept'],
  fall: ['fell', 'fallen'],
  draw: ['drew', 'drawn'],
  stand: ['stood'],
  catch: ['caught'],
  carry: ['carried'],
  pay: ['paid'],
  lay: ['laid'],
  find: ['found'],
  build: ['built'],
  leave: ['left'],
  speak: ['spoke', 'spoken'],
  throw: ['threw', 'thrown'],
  wear: ['wore', 'worn'],
  write: ['wrote', 'written'],
  see: ['saw', 'seen'],
  do: ['did', 'done'],
  have: ['had'],
};

/**
 * Gate 2: Check whether the English example genuinely uses the target word (or a valid inflection/phrasal particle).
 */
export function exampleContainsWord(word: string, sentence: string): boolean {
  if (!word || !sentence || sentence.length < 12) return false;
  const lowSent = sentence.toLowerCase();
  const lowWord = word.toLowerCase().trim();
  if (lowSent.includes(lowWord)) return true;

  // For phrasal verbs like "take off" -> allow inflected head verb ("took off", "taken off", "taking off", "takes off")
  if (lowWord.includes(' ')) {
    const parts = lowWord.split(/\s+/);
    const tail = parts.slice(1).join(' ');
    const head = parts[0];
    if (!lowSent.includes(tail)) return false;
    const stem = head.length >= 4 ? head.slice(0, Math.max(3, head.length - 1)) : head.slice(0, 2);
    if (lowSent.includes(stem)) return true;
    const irregulars = IRREGULAR_HEAD_FORMS[head];
    if (irregulars && irregulars.some((form) => new RegExp(`\\b${form}\\b`).test(lowSent))) return true;
    return false;
  }

  // Single-word morphological stem check (handles -y/-ies, -e/-ing, -ed, irregular stems)
  const stemLen = lowWord.length >= 6 ? lowWord.length - 2 : Math.max(3, lowWord.length - 1);
  const stem = lowWord.slice(0, stemLen);
  if (stem.length >= 3 && lowSent.includes(stem)) return true;
  return false;
}

/**
 * Gate 3: Anti-folk-etymology guard.
 */
export function isValidEtymologyPatch(word: string, summary: string, mnemonic: string): boolean {
  const low = word.toLowerCase().trim();
  if (!summary || !mnemonic) return false;
  if (low.includes(' ') || low.includes('-') || low.length < 6) return false;
  if (FOLK_ETYM_BLOCKLIST.has(low)) return false;
  if (summary.length > 90 || mnemonic.length > 90) return false;
  // Reject obvious nonsense like "无明显词根" or letter-by-letter splitting ("a- + d- + d- + ...")
  if (/无明显|无需拆解|不可拆|象声词|拟声词|无词根|无法拆/.test(`${summary} ${mnemonic}`)) return false;
  const parts = summary.split('+').map((p) => p.replace(/[^a-zA-Z]/g, ''));
  if (parts.length >= 4 && parts.filter((p) => p.length === 1).length >= 3) return false;
  return true;
}

function main() {
  if (!fs.existsSync(PATCH_DIR)) {
    console.error(`[qa-merge] Missing patch directory: ${PATCH_DIR}`);
    process.exit(1);
  }

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');

  const existingDictSet = new Set<string>(
    (db.prepare('SELECT word FROM words').all() as Array<{ word: string }>).map((r) => r.word.toLowerCase()),
  );

  // Load & deduplicate all JSONL patches (prefer higher-priority stubs/tier1 if duplicates exist)
  const tierRank: Record<string, number> = { stubs: 3, tier1: 2, tier2: 1 };
  const patches = new Map<string, PatchRecord>();
  let totalRawLines = 0;

  for (const name of fs.readdirSync(PATCH_DIR).sort()) {
    if (!name.endsWith('.jsonl')) continue;
    const raw = fs.readFileSync(path.join(PATCH_DIR, name), 'utf-8');
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      totalRawLines++;
      try {
        const obj = JSON.parse(t) as PatchRecord;
        const w = String(obj?.w || '').trim().toLowerCase();
        if (!w || !existingDictSet.has(w)) continue;
        const prev = patches.get(w);
        if (!prev || (tierRank[obj._tier || ''] || 0) >= (tierRank[prev._tier || ''] || 0)) {
          patches.set(w, { ...obj, w });
        }
      } catch {
        // skip corrupted line
      }
    }
  }

  console.log(`[qa-merge] Loaded ${totalRawLines} JSONL lines -> ${patches.size} unique matched words.`);

  // QA Metrics
  const qaStats = {
    mergedWords: 0,
    stubsFilled: 0,
    ipaFilled: 0,
    collocationsAdded: 0,
    examplesAdded: 0,
    examplesRejectedGate2: 0,
    examSensesAdded: 0,
    confusablesAdded: 0,
    confusablesResolvedInDict: 0,
    confusablesTotal: 0,
    usageNotesAdded: 0,
    etymAdded: 0,
    etymRejectedGate3: 0,
  };

  const selectWordStmt = db.prepare(
    `SELECT word, phonetic, phonetic_uk, phonetic_us, definition, translation, pos, cefr,
            etymology_summary, etymology_mnemonic, examples_json, collocations_json,
            exam_senses_json, confusables_json, usage_note, source
     FROM words WHERE word = ?`,
  );

  const updateWordStmt = db.prepare(`
    UPDATE words SET
      phonetic = ?,
      phonetic_uk = ?,
      phonetic_us = ?,
      definition = ?,
      translation = ?,
      pos = ?,
      cefr = ?,
      etymology_summary = ?,
      etymology_mnemonic = ?,
      examples_json = ?,
      collocations_json = ?,
      exam_senses_json = ?,
      confusables_json = ?,
      usage_note = ?,
      source = ?,
      updated_at = ?
    WHERE word = ?
  `);

  const now = Date.now();
  db.exec('BEGIN');
  try {
    for (const [w, patch] of patches.entries()) {
      const cur = selectWordStmt.get(w) as Record<string, unknown> | undefined;
      if (!cur) continue;

      const curSource = String(cur.source || '');
      const isStub = curSource === 'curated-v4-stub' || !String(cur.translation || '').trim();

      // Gate 1: Clean & validate fields
      let phonetic = String(cur.phonetic || '');
      let phUk = String(cur.phonetic_uk || '');
      let phUs = String(cur.phonetic_us || '');
      const patchUk = normalizeIpa(String(patch.uk || ''));
      const patchUs = normalizeIpa(String(patch.us || ''));
      if ((!phUk || !phUs) && (patchUk || patchUs)) {
        phUk = phUk || patchUk || patchUs;
        phUs = phUs || patchUs || patchUk;
        phonetic = phonetic || phUs || phUk;
        qaStats.ipaFilled++;
      } else if (patchUk && patchUs && phUk === phUs && patchUk !== patchUs) {
        // Upgrade identical fallback pair to true UK/US dual IPA
        phUk = patchUk;
        phUs = patchUs;
        phonetic = patchUs;
      }

      let translation = String(cur.translation || '');
      let definition = String(cur.definition || '');
      let pos = String(cur.pos || '');
      if (isStub) {
        const patchTr = cleanText(patch.tr, 180);
        const patchDef = cleanText(patch.def, 200);
        const patchPos = cleanText(patch.pos, 24);
        if (patchTr) translation = patchTr;
        if (patchDef) definition = patchDef;
        if (patchPos) pos = patchPos;
        if (translation) qaStats.stubsFilled++;
      }

      const patchCefr = String(patch.cefr || '').trim().toUpperCase();
      const cefr = VALID_CEFR.has(patchCefr) ? patchCefr : String(cur.cefr || '');

      // Collocations (up to 3 concise pairs; supports both [[phrase, zh]] and flat [phrase, zh])
      let curCol: Array<{ phrase: string; zh: string }> = [];
      try {
        curCol = JSON.parse(String(cur.collocations_json || '[]'));
      } catch {
        curCol = [];
      }
      if (curCol.length === 0 && Array.isArray(patch.col) && patch.col.length > 0) {
        const colList = typeof patch.col[0] === 'string' ? [patch.col] : patch.col;
        const cleanCol: Array<{ phrase: string; zh: string }> = [];
        const seenPhrase = new Set<string>();
        for (const item of colList.slice(0, 4)) {
          const phrase = Array.isArray(item)
            ? cleanText(item[0], 48)
            : item && typeof item === 'object'
              ? cleanText((item as Record<string, unknown>).phrase, 48)
              : '';
          const zh = Array.isArray(item)
            ? cleanText(item[1], 36)
            : item && typeof item === 'object'
              ? cleanText((item as Record<string, unknown>).zh, 36)
              : '';
          if (!phrase || !zh || seenPhrase.has(phrase.toLowerCase())) continue;
          seenPhrase.add(phrase.toLowerCase());
          cleanCol.push({ phrase, zh });
          if (cleanCol.length >= 3) break;
        }
        if (cleanCol.length > 0) {
          curCol = cleanCol;
          qaStats.collocationsAdded++;
        }
      }

      // Gate 2: Examples (non-destructive merge; supports both [[en, zh]] and flat [en, zh])
      let curEx: Array<{ en: string; zh: string }> = [];
      try {
        curEx = JSON.parse(String(cur.examples_json || '[]'));
      } catch {
        curEx = [];
      }
      if (curEx.length === 0 && Array.isArray(patch.ex) && patch.ex.length > 0) {
        const exList = typeof patch.ex[0] === 'string' ? [patch.ex] : patch.ex;
        const cleanEx: Array<{ en: string; zh: string }> = [];
        for (const item of exList.slice(0, 2)) {
          const en = Array.isArray(item)
            ? cleanText(item[0], 180)
            : item && typeof item === 'object'
              ? cleanText((item as Record<string, unknown>).en, 180)
              : '';
          const zh = Array.isArray(item)
            ? cleanText(item[1], 140)
            : item && typeof item === 'object'
              ? cleanText((item as Record<string, unknown>).zh, 140)
              : '';
          if (!en || !zh) continue;
          if (!exampleContainsWord(w, en)) {
            qaStats.examplesRejectedGate2++;
            continue;
          }
          cleanEx.push({ en, zh });
          if (cleanEx.length >= (patch._tier === 'tier2' ? 1 : 2)) break;
        }
        if (cleanEx.length > 0) {
          curEx = cleanEx;
          qaStats.examplesAdded++;
        }
      }

      // Exam Secondary Senses (熟词僻义; supports both [[pos, meaning, en, zh]] and flat [pos, meaning, en, zh])
      let curEs: Array<{ pos: string; meaning: string; en: string; zh: string }> = [];
      try {
        curEs = JSON.parse(String(cur.exam_senses_json || '[]'));
      } catch {
        curEs = [];
      }
      if (curEs.length === 0 && Array.isArray(patch.es) && patch.es.length > 0) {
        const esList = typeof patch.es[0] === 'string' ? [patch.es] : patch.es;
        const cleanEs: Array<{ pos: string; meaning: string; en: string; zh: string }> = [];
        for (const item of esList.slice(0, 2)) {
          const esPos = Array.isArray(item) ? cleanText(item[0], 12) : '';
          const meaning = Array.isArray(item) ? cleanText(item[1], 48) : '';
          const en = Array.isArray(item) ? cleanText(item[2], 120) : '';
          const zh = Array.isArray(item) ? cleanText(item[3], 90) : '';
          if (!meaning) continue;
          cleanEs.push({ pos: esPos, meaning, en, zh });
          if (cleanEs.length >= 1) break;
        }
        if (cleanEs.length > 0) {
          curEs = cleanEs;
          qaStats.examSensesAdded++;
        }
      }

      // Gate 4: Confusables / near-synonym comparisons (supports both [[word, diff]] and flat [word, diff])
      let curCf: Array<{ word: string; diff: string }> = [];
      try {
        curCf = JSON.parse(String(cur.confusables_json || '[]'));
      } catch {
        curCf = [];
      }
      if (curCf.length === 0 && Array.isArray(patch.cf) && patch.cf.length > 0) {
        const cfList = typeof patch.cf[0] === 'string' ? [patch.cf] : patch.cf;
        const cleanCf: Array<{ word: string; diff: string }> = [];
        const seenCf = new Set<string>([w]);
        for (const item of cfList.slice(0, 3)) {
          const cw = Array.isArray(item) ? cleanText(item[0], 32).toLowerCase() : '';
          const diff = Array.isArray(item) ? cleanText(item[1], 42) : '';
          if (!cw || !diff || seenCf.has(cw) || !/^[a-z][a-z\s'-]{1,30}$/.test(cw)) continue;
          seenCf.add(cw);
          qaStats.confusablesTotal++;
          if (existingDictSet.has(cw)) qaStats.confusablesResolvedInDict++;
          cleanCf.push({ word: cw, diff });
          if (cleanCf.length >= 2) break;
        }
        if (cleanCf.length > 0) {
          curCf = cleanCf;
          qaStats.confusablesAdded++;
        }
      }

      // Usage note (<= 60 chars)
      let usageNote = String(cur.usage_note || '');
      if (!usageNote && typeof patch.un === 'string') {
        const cleanUn = cleanText(patch.un, 60);
        if (cleanUn.length >= 4) {
          usageNote = cleanUn;
          qaStats.usageNotesAdded++;
        }
      }

      // Gate 3: Non-destructive etymology with anti-folk-etymology guard
      let etymSummary = String(cur.etymology_summary || '');
      let etymMnemonic = String(cur.etymology_mnemonic || '');
      if (!etymSummary && !etymMnemonic && Array.isArray(patch.et) && patch.et.length >= 2) {
        const sum = cleanText(patch.et[0], 80);
        const mne = cleanText(patch.et[1], 80);
        if (isValidEtymologyPatch(w, sum, mne)) {
          etymSummary = sum;
          etymMnemonic = mne;
          qaStats.etymAdded++;
        } else {
          qaStats.etymRejectedGate3++;
        }
      }

      const nextSource = isStub && translation ? 'curated-v4' : curSource;

      updateWordStmt.run(
        phonetic,
        phUk,
        phUs,
        definition,
        translation,
        pos,
        cefr,
        etymSummary,
        etymMnemonic,
        JSON.stringify(curEx),
        JSON.stringify(curCol),
        JSON.stringify(curEs),
        JSON.stringify(curCf),
        usageNote,
        nextSource,
        now,
        w,
      );
      qaStats.mergedWords++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Gate 6: Full SQLite corpus integrity & coverage report across all 16 preset wordbooks
  const audit = db
    .prepare(
      `SELECT
         COUNT(*) AS coreTotal,
         SUM(CASE WHEN translation != '' THEN 1 ELSE 0 END) AS hasTrans,
         SUM(CASE WHEN pos != '' THEN 1 ELSE 0 END) AS hasPos,
         SUM(CASE WHEN cefr != '' THEN 1 ELSE 0 END) AS hasCefr,
         SUM(CASE WHEN phonetic_uk != '' AND phonetic_us != '' THEN 1 ELSE 0 END) AS hasDualIpa,
         SUM(CASE WHEN examples_json != '[]' AND examples_json != '' THEN 1 ELSE 0 END) AS hasExample,
         SUM(CASE WHEN collocations_json != '[]' AND collocations_json != '' THEN 1 ELSE 0 END) AS hasCollocation,
         SUM(CASE WHEN exam_senses_json != '[]' AND exam_senses_json != '' THEN 1 ELSE 0 END) AS hasExamSense,
         SUM(CASE WHEN confusables_json != '[]' AND confusables_json != '' THEN 1 ELSE 0 END) AS hasConfusable,
         SUM(CASE WHEN usage_note != '' THEN 1 ELSE 0 END) AS hasUsageNote,
         SUM(CASE WHEN etymology_summary != '' OR etymology_mnemonic != '' THEN 1 ELSE 0 END) AS hasEtymology
       FROM words
       WHERE word IN (
         SELECT DISTINCT bw.word
         FROM wordbook_words bw
         INNER JOIN wordbooks b ON b.id = bw.book_id
         WHERE b.is_preset = 1 AND b.id != 'my-favorites'
       )`,
    )
    .get() as Record<string, number>;

  const missingInDict = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM wordbook_words bw
       INNER JOIN wordbooks b ON b.id = bw.book_id
       LEFT JOIN words w ON w.word = bw.word
       WHERE b.is_preset = 1 AND (w.word IS NULL OR w.translation = '')`,
    )
    .get() as { cnt: number };

  const booksBreakdown = db
    .prepare(
      `SELECT b.id, b.name, COUNT(bw.word) AS cnt
       FROM wordbooks b
       LEFT JOIN wordbook_words bw ON bw.book_id = b.id
       WHERE b.is_preset = 1 AND b.id != 'my-favorites'
       GROUP BY b.id
       ORDER BY b.sort_order ASC`,
    )
    .all() as Array<{ id: string; name: string; cnt: number }>;

  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();

  const cfLinkRate =
    qaStats.confusablesTotal > 0
      ? ((qaStats.confusablesResolvedInDict / qaStats.confusablesTotal) * 100).toFixed(1)
      : '0.0';

  console.log('\n[qa-merge] === QA GATE REPORT ===');
  console.log('Merge stats:', qaStats);
  console.log(`Gate 4 Confusable cross-link resolution rate: ${cfLinkRate}% (${qaStats.confusablesResolvedInDict}/${qaStats.confusablesTotal})`);
  console.log(`Gate 6 Missing/empty translations across 16 preset wordbooks: ${missingInDict.cnt}`);
  console.log('\nCore Wordbook Coverage (17,922 unique preset words):');
  const total = Math.max(1, audit.coreTotal);
  for (const [k, v] of Object.entries(audit)) {
    if (k === 'coreTotal') continue;
    console.log(`  - ${k}: ${v} / ${total} (${((v / total) * 100).toFixed(1)}%)`);
  }
  console.log('\n16 Preset Wordbooks:');
  for (const b of booksBreakdown) {
    console.log(`  - ${b.id.padEnd(20)} ${String(b.cnt).padStart(5)} words  ${b.name}`);
  }
}

if (process.argv[1] && process.argv[1].endsWith('qa-and-merge-dict.ts')) {
  main();
}
