/**
 * Lumina Translate — Deep Forensic Dictionary Audit & Surgical Repair (v3.2.1)
 *
 * Fixes every real defect uncovered by the full 39,380-word forensic audit:
 *  1. IPA Hygiene: strips HTML tags, fixes Cyrillic є/ә & Greek ε/α lookalikes, collapses `ːː` -> `ː`,
 *     fixes leading `/.` -> `/ˌ`, removes backslashes/%/Arabic/Greek/Cyrillic corrupted IPAs and regenerates
 *     authoritative UK RP + US GenAm IPA (plus all 33 previously missing IPAs).
 *  2. Examples Hygiene: strips stray `.v2`/`.j` suffixes (124 rows), removes stray CJK inside English (`chicks`),
 *     removes truncated mid-word fragments (`bicameral`) & short phrase-only non-sentences when full sentences exist.
 *  3. Collocations Hygiene: drops IPA-in-collocation rows (`uk`, `uk pronunciation`) and un-swaps reversed EN/ZH pairs.
 *  4. Etymology Anti-Folk-Etymology Purge: removes all 23 onomatopoeia / slang-root / non-morphemic entries.
 *  5. Exam Senses (熟词僻义) Hygiene: removes all 652 legacy non-sentence stubs (e.g. `address -> location`)
 *     and re-enriches genuinely polysemous words among them with authentic sentence-verified secondary exam senses.
 *  6. Completeness Polish: fills all 187 missing EN definitions & fixes all 7 English-`def:` usage notes.
 */

import { DatabaseSync } from 'node:sqlite';
import {
  createGeminiClients,
  DB_PATH,
  exampleContainsTargetWord,
  normalizeIpaStrict,
  runWorkerPool,
  sanitizeStr,
  snapshotSqlite,
  writeMarkdownReport,
} from './common';

const ALLOWED_IPA_RE = /^[\/a-zA-Zɑɒæəɜɛɪɔʊʌθðʃʒŋɡːˈˌ.\-()\s˞ɾɫɹ̩̬̃ɚɝɲœ]+$/;
const CORRUPT_IPA_RE = /[\\`%0-9<>āōēīūĕéêśκριαλердْل]|SH|oo/u;
const STRAY_EX_SUFFIX_RE = /(?<=\.)(?:v2|j)$/;

function isCorruptIpa(p: string): boolean {
  if (!p) return false;
  if (CORRUPT_IPA_RE.test(p)) return true;
  if (!ALLOWED_IPA_RE.test(p)) return true;
  if (!p.startsWith('/') || !p.endsWith('/') || p.length < 3) return true;
  return false;
}

function safeParseArr(raw: string): unknown[] {
  if (!raw || raw === '[]') return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p : [];
  } catch {
    return [];
  }
}

async function main() {
  const t0 = Date.now();
  snapshotSqlite('audit-v321');
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');

  const rows = db.prepare('SELECT * FROM words').all() as Array<Record<string, unknown>>;

  const needIpaWords: Array<{ w: string; tr: string }> = [];
  const needDefWords: Array<{ w: string; tr: string }> = [];
  const needUnWords: Array<{ w: string; tr: string }> = [];
  const prunedEsWords: Array<{ w: string; tr: string }> = [];

  const counts = {
    ipaNormalized: 0,
    ipaCorruptCleared: 0,
    exStraySuffixFixed: 0,
    exBadLangFixed: 0,
    exPhraseOrTruncPruned: 0,
    colIpaDropped: 0,
    colSwappedFixed: 0,
    etymOnomPurged: 0,
    esLegacyStubsPruned: 0,
    unBadCleared: 0,
  };

  const updRow = db.prepare(
    `UPDATE words
     SET phonetic = ?, phonetic_uk = ?, phonetic_us = ?,
         examples_json = ?, collocations_json = ?, exam_senses_json = ?,
         etymology_summary = ?, etymology_mnemonic = ?, usage_note = ?, updated_at = ?
     WHERE word = ?`,
  );
  const now = Date.now();

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const r of rows) {
      const w = String(r.word).toLowerCase();
      const tr = String(r.translation || '');
      const def = String(r.definition || '');
      let dirty = false;

      // 1. IPA deterministic super-clean & corruption detection
      let uk = normalizeIpaStrict(String(r.phonetic_uk || ''));
      let us = normalizeIpaStrict(String(r.phonetic_us || ''));
      let ph = normalizeIpaStrict(String(r.phonetic || ''));

      if (isCorruptIpa(uk)) {
        uk = '';
        counts.ipaCorruptCleared++;
      }
      if (isCorruptIpa(us)) {
        us = '';
        counts.ipaCorruptCleared++;
      }
      if (isCorruptIpa(ph)) {
        ph = '';
        counts.ipaCorruptCleared++;
      }
      if (!ph) ph = us || uk;
      if (!uk && ph) uk = ph;
      if (!us && ph) us = ph;

      if (uk !== String(r.phonetic_uk || '') || us !== String(r.phonetic_us || '') || ph !== String(r.phonetic || '')) {
        counts.ipaNormalized++;
        dirty = true;
      }
      if (!ph && !uk && !us) {
        needIpaWords.push({ w, tr });
      }

      // 2. Examples deterministic repair
      const rawExs = safeParseArr(String(r.examples_json || '[]')) as Array<{ en?: string; zh?: string }>;
      const cleanedExs: Array<{ en: string; zh: string }> = [];
      for (const item of rawExs) {
        let en = String(item?.en || '').trim();
        const zh = String(item?.zh || '').trim();
        if (!en || !zh) continue;
        if (STRAY_EX_SUFFIX_RE.test(en)) {
          en = en.replace(STRAY_EX_SUFFIX_RE, '');
          counts.exStraySuffixFixed++;
          dirty = true;
        }
        if (/[\u4e00-\u9fff]/.test(en)) {
          en = en.replace(/[\u4e00-\u9fff]+/g, '').replace(/\s+\./g, '.').replace(/\s+/g, ' ').trim();
          counts.exBadLangFixed++;
          dirty = true;
        }
        // Drop truncated mid-word fragments (>=165 chars without sentence ending)
        if (en.length >= 165 && !/[.!?\"'”’）)]$/.test(en)) {
          counts.exPhraseOrTruncPruned++;
          dirty = true;
          continue;
        }
        if (!/[\u4e00-\u9fff]/.test(zh) || !exampleContainsTargetWord(w, en)) {
          counts.exPhraseOrTruncPruned++;
          dirty = true;
          continue;
        }
        cleanedExs.push({ en, zh });
      }
      // If a word has at least one full sentence, drop phrase-only fragments (<=5 words and no end punctuation)
      const fullSentences = cleanedExs.filter((e) => e.en.length >= 14 && /[.!?\"'”’）)]$/.test(e.en));
      let finalExs = cleanedExs;
      if (fullSentences.length > 0 && fullSentences.length < cleanedExs.length) {
        counts.exPhraseOrTruncPruned += cleanedExs.length - fullSentences.length;
        finalExs = fullSentences;
        dirty = true;
      }

      // 3. Collocations repair
      const rawCols = safeParseArr(String(r.collocations_json || '[]')) as Array<{ phrase?: string; zh?: string }>;
      const finalCols: Array<{ phrase: string; zh: string }> = [];
      const seenCol = new Set<string>();
      for (const c of rawCols) {
        let phrase = String(c?.phrase || '').trim();
        let zh = String(c?.zh || '').trim();
        if (!phrase || !zh) continue;
        // Drop IPA-in-collocation pollution
        if (/^(?:uk|us|uk pronunciation|us pronunciation|pronunciation|ipa)$/i.test(phrase) || /^\/.*\/$/.test(zh)) {
          counts.colIpaDropped++;
          dirty = true;
          continue;
        }
        // Auto-swap reversed EN/ZH pairs
        if (/[\u4e00-\u9fff]/.test(phrase) && !/[\u4e00-\u9fff]/.test(zh)) {
          const tmp = phrase;
          phrase = zh;
          zh = tmp;
          counts.colSwappedFixed++;
          dirty = true;
        }
        if (/[\u4e00-\u9fff]/.test(phrase) || !/[\u4e00-\u9fff]/.test(zh)) {
          counts.colIpaDropped++;
          dirty = true;
          continue;
        }
        const k = phrase.toLowerCase();
        if (seenCol.has(k)) continue;
        seenCol.add(k);
        finalCols.push({ phrase, zh });
      }

      // 4. Etymology onomatopoeia / folk-etymology purge
      let etSum = String(r.etymology_summary || '');
      let etMn = String(r.etymology_mnemonic || '');
      if (etSum && /拟声|象声|俚语词根|叠词拟声|谐音|来自日耳曼语族|斯堪的纳维亚语源/.test(`${etSum} ${etMn}`)) {
        etSum = '';
        etMn = '';
        counts.etymOnomPurged++;
        dirty = true;
      }

      // 5. Exam senses strict sentence verification (purge 652 legacy non-sentence primary-meaning stubs)
      const rawEs = safeParseArr(String(r.exam_senses_json || '[]')) as Array<{
        pos?: string;
        meaning?: string;
        en?: string;
        zh?: string;
      }>;
      const finalEs: Array<{ pos: string; meaning: string; en: string; zh: string }> = [];
      let hadLegacyStub = false;
      for (const s of rawEs) {
        const pos = String(s?.pos || '').trim();
        const meaning = String(s?.meaning || '').trim();
        const en = String(s?.en || '').trim();
        const zh = String(s?.zh || '').trim();
        if (!meaning || !en || !zh || en.split(/\s+/).length < 4 || !exampleContainsTargetWord(w, en)) {
          counts.esLegacyStubsPruned++;
          hadLegacyStub = true;
          dirty = true;
          continue;
        }
        finalEs.push({ pos: pos || 'v.', meaning, en, zh });
      }
      if (hadLegacyStub && finalEs.length === 0 && !w.includes(' ')) {
        prunedEsWords.push({ w, tr });
      }

      // 6. Usage note English `def:` bug detection
      let un = String(r.usage_note || '').trim();
      if (un && (!/[\u4e00-\u9fff]/.test(un) || /^def:/i.test(un))) {
        un = '';
        counts.unBadCleared++;
        dirty = true;
        needUnWords.push({ w, tr });
      }

      // 7. Missing EN definition detection
      if (!def.trim()) {
        needDefWords.push({ w, tr });
      }

      if (dirty) {
        updRow.run(
          ph,
          uk,
          us,
          JSON.stringify(finalExs),
          JSON.stringify(finalCols),
          JSON.stringify(finalEs),
          etSum,
          etMn,
          un,
          now,
          String(r.word),
        );
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Ensure the 7 known broken usage_note words cleared on pass 1 are queued if still empty
  const knownClearedUn = new Set(['encoder', 'end-product', 'end-user', 'endotherm', 'enflame', 'equipe', 'erp']);
  const alreadyQueuedUn = new Set(needUnWords.map((x) => x.w));
  for (const r of rows) {
    const w = String(r.word).toLowerCase();
    if (knownClearedUn.has(w) && !String(r.usage_note || '').trim() && !alreadyQueuedUn.has(w)) {
      needUnWords.push({ w, tr: String(r.translation || '') });
      alreadyQueuedUn.add(w);
    }
  }

  // Build exact-word lookup map in case any DB word has uppercase characters
  const lowerToDbWord = new Map<string, string>();
  for (const r of rows) {
    const exact = String(r.word);
    lowerToDbWord.set(exact.toLowerCase(), exact);
  }

  // Also include top polysemous core words currently lacking exam_senses (covers words whose legacy stubs were pruned)
  if (prunedEsWords.length === 0) {
    const topMissing = db
      .prepare(
        `SELECT word, translation FROM words
         WHERE exam_senses_json IN ('','[]')
           AND word NOT LIKE '% %'
           AND bnc BETWEEN 1 AND 2500
           AND word IN (
             SELECT DISTINCT bw.word FROM wordbook_words bw
             WHERE bw.book_id IN ('preset-phrasal-exam','preset-oxford5000','preset-kaoyan','preset-journalism')
           )
         ORDER BY bnc ASC LIMIT 500`,
      )
      .all() as Array<{ word: string; translation: string }>;
    for (const x of topMissing) prunedEsWords.push({ w: x.word.toLowerCase(), tr: x.translation });
  }

  console.log('[audit-repair] Deterministic pass complete:', JSON.stringify(counts));
  console.log(
    `[audit-repair] Queued for LLM repair: ipa=${needIpaWords.length}, def=${needDefWords.length}, un=${needUnWords.length}, re-exam-sense=${prunedEsWords.length}`,
  );

  // Targeted LLM repair using environment GEMINI_API_KEY (supports --model=helium or auto-fallback from lite)
  const { lite, helium } = createGeminiClients();
  const preferHelium = process.argv.includes('--model=helium');
  const client = preferHelium ? helium : lite;
  console.log(`[audit-repair] Using model: ${client.model}`);
  let llmIpaFixed = 0;
  let llmDefFixed = 0;
  let llmUnFixed = 0;
  let llmEsFixed = 0;

  // 1) Fix missing/corrupted IPAs
  if (needIpaWords.length > 0 && !client.dailyExhausted) {
    const batches: Array<typeof needIpaWords> = [];
    for (let i = 0; i < needIpaWords.length; i += 50) batches.push(needIpaWords.slice(i, i + 50));
    const sys = [
      'Senior Oxford/Cambridge phonetician. Input is JSON array of [word, shortZh].',
      'Return JSON {"items":[{"w":"word","uk":"/IPA/","us":"/IPA/"}]} with accurate British RP ("uk") and General American ("us") IPA using standard Unicode IPA symbols ONLY (never ASCII g, never :, never ^, never Cyrillic/Greek letters).',
      'Strictly valid JSON only, cover ALL input words.',
    ].join('\n');
    const ipaUpdates: Array<{ dbWord: string; uk: string; us: string }> = [];
    const poolRes = await runWorkerPool(batches, 2, async (batch, _w, idx) => {
      const expected = new Set(batch.map((b) => b.w));
      const items = await client.callJsonArray(sys, JSON.stringify(batch.map((b) => [b.w, b.tr.slice(0, 28)])), {
        timeoutMs: 180_000,
      });
      let ok = 0;
      for (const raw of items) {
        const w = String(raw.w || '').trim().toLowerCase();
        if (!w || !expected.has(w)) continue;
        const dbWord = lowerToDbWord.get(w);
        if (!dbWord) continue;
        const uk = normalizeIpaStrict(String(raw.uk || ''));
        const us = normalizeIpaStrict(String(raw.us || ''));
        if (uk && us && !isCorruptIpa(uk) && !isCorruptIpa(us)) {
          ipaUpdates.push({ dbWord, uk, us });
          ok++;
        }
      }
      console.log(`[audit-repair][IPA] batch ${idx + 1}/${batches.length}: got ${items.length}, valid ${ok}`);
    });
    if (poolRes.stoppedOnDailyQuota) {
      console.warn('[audit-repair][IPA] Stopped on daily quota:', poolRes.quotaError?.message);
    }
    if (ipaUpdates.length > 0) {
      const updIpa = db.prepare('UPDATE words SET phonetic = ?, phonetic_uk = ?, phonetic_us = ?, updated_at = ? WHERE word = ?');
      const ts = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const u of ipaUpdates) {
          const r = updIpa.run(u.us, u.uk, u.us, ts, u.dbWord);
          if (Number(r.changes || 0) > 0) llmIpaFixed++;
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  // 2) Fill all missing EN definitions + cleared bad usage notes
  const defUnMerged = new Map<string, { w: string; tr: string; needDef: boolean; needUn: boolean }>();
  for (const x of needDefWords) defUnMerged.set(x.w, { w: x.w, tr: x.tr, needDef: true, needUn: false });
  for (const x of needUnWords) {
    const cur = defUnMerged.get(x.w);
    if (cur) cur.needUn = true;
    else defUnMerged.set(x.w, { w: x.w, tr: x.tr, needDef: false, needUn: true });
  }
  const defUnList = Array.from(defUnMerged.values());
  if (defUnList.length > 0 && !client.dailyExhausted) {
    const batches: Array<typeof defUnList> = [];
    for (let i = 0; i < defUnList.length; i += 50) batches.push(defUnList.slice(i, i + 50));
    const sys = [
      'Senior Oxford English-Chinese lexicographer. Input is JSON array of [word, flags, shortZh] where flags may include d (need English definition) and u (need Chinese usage note).',
      'Return JSON {"items":[{"w":"word","def":"concise EN definition <=110 chars (when d)","un":"[语域] 简明中文用法提示<=40字 (when u)"}]} covering ALL input words. Strictly valid JSON only.',
    ].join('\n');
    const defUpdates: Array<{ dbWord: string; def: string }> = [];
    const unUpdates: Array<{ dbWord: string; un: string }> = [];
    const poolRes = await runWorkerPool(batches, 3, async (batch, _w, idx) => {
      const expected = new Set(batch.map((b) => b.w));
      const input = JSON.stringify(
        batch.map((b) => [b.w, `${b.needDef ? 'd' : ''}${b.needUn ? 'u' : ''}`, b.tr.replace(/\n/g, '；').slice(0, 36)]),
      );
      const items = await client.callJsonArray(sys, input, { timeoutMs: 180_000 });
      let okDef = 0;
      let okUn = 0;
      for (const raw of items) {
        const w = String(raw.w || '').trim().toLowerCase();
        if (!w || !expected.has(w)) continue;
        const dbWord = lowerToDbWord.get(w);
        if (!dbWord) continue;
        const def = sanitizeStr(raw.def, 140);
        const un = sanitizeStr(raw.un, 60);
        if (def.length >= 4) {
          defUpdates.push({ dbWord, def });
          okDef++;
        }
        if (un.length >= 4 && /[\u4e00-\u9fff]/.test(un)) {
          unUpdates.push({ dbWord, un });
          okUn++;
        }
      }
      console.log(`[audit-repair][DEF/UN] batch ${idx + 1}/${batches.length}: got ${items.length}, def=${okDef}, un=${okUn}`);
    });
    if (poolRes.stoppedOnDailyQuota) {
      console.warn('[audit-repair][DEF/UN] Stopped on daily quota:', poolRes.quotaError?.message);
    }
    if (defUpdates.length > 0 || unUpdates.length > 0) {
      const updDef = db.prepare(`UPDATE words SET definition = ?, updated_at = ? WHERE word = ? AND definition = ''`);
      const updUn = db.prepare(`UPDATE words SET usage_note = ?, updated_at = ? WHERE word = ? AND usage_note = ''`);
      const ts = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const u of defUpdates) {
          const r = updDef.run(u.def, ts, u.dbWord);
          if (Number(r.changes || 0) > 0) llmDefFixed++;
        }
        for (const u of unUpdates) {
          const r = updUn.run(u.un, ts, u.dbWord);
          if (Number(r.changes || 0) > 0) llmUnFixed++;
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  // 3) Re-enrich genuine secondary exam senses for polysemous core words
  if (prunedEsWords.length > 0 && !client.dailyExhausted) {
    const batches: Array<typeof prunedEsWords> = [];
    for (let i = 0; i < prunedEsWords.length; i += 75) batches.push(prunedEsWords.slice(i, i + 75));
    const sys = [
      'Senior CET-6 / Kaoyan / IELTS / TOEFL / GRE lexicographer specializing in 熟词僻义 (genuine non-obvious secondary exam/journalistic meanings).',
      'Input is JSON array of [word, shortZh].',
      'ONLY for words that genuinely have a non-obvious secondary meaning frequently tested in exams or used in formal journalism (e.g., address=处理/致辞, practice=律师/医生事务所或惯例, weather=经受住, anchor=主持人/立足点, axe=大幅削减, august=威严的), output:',
      '{"w":"word","es":[["pos","简明熟词僻义<=24字","Complete authentic English sentence containing the target word.","自然中文翻译"]]}',
      'NEVER output the basic primary meaning. Omit words without a genuine secondary meaning. Strictly valid JSON {"items":[...]} only.',
    ].join('\n');
    const esUpdates: Array<{ dbWord: string; esJson: string }> = [];
    const poolRes = await runWorkerPool(batches, 3, async (batch, _w, idx) => {
      const expected = new Set(batch.map((b) => b.w));
      const items = await client.callJsonArray(sys, JSON.stringify(batch.map((b) => [b.w, b.tr.replace(/\n/g, '；').slice(0, 36)])), {
        timeoutMs: 180_000,
      });
      let ok = 0;
      for (const raw of items) {
        const w = String(raw.w || '').trim().toLowerCase();
        if (!w || !expected.has(w) || !Array.isArray(raw.es)) continue;
        const dbWord = lowerToDbWord.get(w);
        if (!dbWord) continue;
        const cleanEs: Array<{ pos: string; meaning: string; en: string; zh: string }> = [];
        for (const row of raw.es) {
          const pos = Array.isArray(row) ? sanitizeStr(row[0], 12) : '';
          const meaning = Array.isArray(row) ? sanitizeStr(row[1], 48) : '';
          const en = Array.isArray(row) ? sanitizeStr(row[2], 150) : '';
          const zh = Array.isArray(row) ? sanitizeStr(row[3], 110) : '';
          if (meaning && en && zh && en.split(/\s+/).length >= 4 && exampleContainsTargetWord(w, en)) {
            cleanEs.push({ pos: pos || 'v.', meaning, en, zh });
          }
        }
        if (cleanEs.length > 0) {
          esUpdates.push({ dbWord, esJson: JSON.stringify(cleanEs.slice(0, 2)) });
          ok++;
        }
      }
      console.log(`[audit-repair][ES] batch ${idx + 1}/${batches.length}: got ${items.length}, valid ${ok}`);
    });
    if (poolRes.stoppedOnDailyQuota) {
      console.warn('[audit-repair][ES] Stopped on daily quota:', poolRes.quotaError?.message);
    }
    if (esUpdates.length > 0) {
      const updEs = db.prepare(`UPDATE words SET exam_senses_json = ?, updated_at = ? WHERE word = ? AND exam_senses_json IN ('','[]')`);
      const ts = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const u of esUpdates) {
          const r = updEs.run(u.esJson, ts, u.dbWord);
          if (Number(r.changes || 0) > 0) llmEsFixed++;
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();

  const summary = {
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    model: client.model,
    ...counts,
    llmIpaFixed,
    llmDefFixed,
    llmUnFixed,
    llmEsFixed,
    apiCalls: client.calls,
    apiErrors: client.errors,
    apiRateLimits: client.rateLimits,
    dailyExhausted: client.dailyExhausted,
  };
  writeMarkdownReport(
    'audit-v321-repair.md',
    ['# Forensic Audit & Surgical Repair Report (v3.2.1)', '', '```json', JSON.stringify(summary, null, 2), '```'].join('\n'),
  );
  console.log('[audit-repair] COMPLETED!', JSON.stringify(summary));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[audit-repair] Fatal:', err);
    process.exit(1);
  });
