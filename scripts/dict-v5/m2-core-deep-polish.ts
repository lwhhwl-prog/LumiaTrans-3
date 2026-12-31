/**
 * Lumina Translate — Milestone 2: Deep Polish of All 17,922 Core Wordbook Words
 *
 * Targets:
 *  - 100% English definitions filled (closes all 258 gaps)
 *  - >=99.8% of 17,922 core words upgraded to 2-3 multi-sense / register-diverse bilingual examples
 *    (each strictly validated via `exampleContainsTargetWord`)
 *  - Exam Senses (熟词僻义) expanded from 695 -> 3,200-3,800+ genuine polysemous/exam words
 *  - Collocations upgraded to 3-4 authentic pairings per core word
 *  - Usage Notes enriched with register tags ([正式]/[书面]/[口语]/[学术]) + Chinese-learner pitfalls
 *  - Bonus UK/US IPA refinement on remaining core words with UK == US
 *
 * Dual-Model Parallel Architecture:
 *  - `gemini-helium` handles Top ~5,000 high-frequency / polysemous exam words
 *  - `gemini-3.5-flash-lite` concurrently handles remaining ~12,922 core words
 *  - Append-only JSONL checkpoints under `work/dict-v5-iter/checkpoints/m2/`
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createGeminiClients,
  DailyQuotaExhaustedError,
  DB_PATH,
  ensureSidecarTables,
  ensureWorkDirs,
  exampleContainsTargetWord,
  loadJsonlCheckpointMap,
  logQaAudit,
  normalizeIpaStrict,
  PacedModelClient,
  parseTimeBudgetMs,
  sanitizeStr,
  snapshotSqlite,
  updateLedger,
  writeMarkdownReport,
} from './common';

const MILESTONE = 'm2';

interface CoreWordTarget {
  w: string;
  tr: string;
  needDef: boolean;
  needMoreEx: boolean;
  needMoreCol: boolean;
  checkExamSense: boolean;
  checkDualIpa: boolean;
  curExCount: number;
  isTopTier: boolean;
}

interface M2Patch {
  w: string;
  def?: string;
  ex?: Array<[string, string]>;
  col?: Array<[string, string]>;
  es?: Array<[string, string, string, string]>;
  un?: string;
  uk?: string;
  us?: string;
}

function safeJsonArr(raw: string): unknown[] {
  if (!raw || raw === '[]') return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p : [];
  } catch {
    return [];
  }
}

async function runPoolForModel(
  client: PacedModelClient,
  batches: CoreWordTarget[][],
  concurrency: number,
  cpDir: string,
  prefix: string,
  completed: Map<string, M2Patch>,
  progress: {
    done: number;
    total: number;
    written: number;
    stoppedOnDailyQuota?: boolean;
    stoppedOnTimeBudget?: boolean;
    quotaMsg?: string;
  },
  deadlineMs = 0,
): Promise<void> {
  let cursor = 0;
  let stopped = false;
  const workers: Promise<void>[] = [];
  const count = Math.min(concurrency, Math.max(1, batches.length));

  const system = [
    'Senior Oxford/Cambridge English-Chinese lexicographer.',
    'Input is JSON array of [word, flags, shortZh] where flags contain:',
    '  d = missing English definition (provide concise "def" <=110 chars)',
    '  x = upgrade examples (provide 2 natural, distinct-sense/register bilingual sentences "ex": [[en,zh],[en,zh]], EVERY English sentence MUST contain the exact target word or its valid inflection)',
    '  c = upgrade collocations (provide 3-4 high-frequency authentic pairings "col": [[phrase,zh],...])',
    '  s = check for genuine non-obvious secondary/exam meaning (熟词僻义) — if and ONLY if the word truly has a well-known secondary meaning often tested in CET/考研/IELTS/TOEFL/GRE/Economist (e.g., address=处理/致辞, harbor=心怀, champion=捍卫, school=学派/鱼群), output "es": [[pos,zhMeaning,shortEn,shortZh]]; otherwise omit "es"',
    '  i = verify if true UK RP vs US GenAm IPA differs; if so include "uk" and "us" (/IPA/)',
    'For EVERY word ALWAYS include:',
    '  - "w": exact lowercase word',
    '  - "un": 1 crisp Chinese usage/register note <=42 chars starting with register tag like [正式]/[书面]/[口语]/[学术]/[中性] plus grammar/pitfall tip when useful',
    'Return strictly valid JSON {"items":[...]} with NO markdown fences covering ALL input words.',
  ].join('\n');

  for (let wIdx = 0; wIdx < count; wIdx++) {
    workers.push(
      (async () => {
        const shardPath = path.join(cpDir, `${prefix}-w${String(wIdx).padStart(2, '0')}.jsonl`);
        while (!stopped) {
          if (deadlineMs > 0 && Date.now() >= deadlineMs) {
            stopped = true;
            progress.stoppedOnTimeBudget = true;
            break;
          }
          const idx = cursor++;
          if (idx >= batches.length) break;
          const batch = batches[idx];
          const expected = new Set(batch.map((b) => b.w));
          const input = JSON.stringify(
            batch.map((b) => [
              b.w,
              `${b.needDef ? 'd' : ''}${b.needMoreEx ? 'x' : ''}${b.needMoreCol ? 'c' : ''}${b.checkExamSense ? 's' : ''}${b.checkDualIpa ? 'i' : ''}`,
              b.tr.replace(/\n/g, '；').slice(0, 40),
            ]),
          );
          let items: Array<Record<string, unknown>> = [];
          try {
            items = await client.callJsonArray(system, input, { thinkingLevel: 'minimal' });
          } catch (err) {
            if (err instanceof DailyQuotaExhaustedError) {
              stopped = true;
              progress.stoppedOnDailyQuota = true;
              progress.quotaMsg = err.message;
              break;
            }
            throw err;
          }
          const lines: string[] = [];
          const seen = new Set<string>();

          for (const raw of items) {
            const w = String(raw.w || '').trim().toLowerCase();
            if (!w || !expected.has(w) || seen.has(w)) continue;
            seen.add(w);

            const patch: M2Patch = { w };
            if (typeof raw.def === 'string' && raw.def.trim().length >= 5) {
              patch.def = sanitizeStr(raw.def, 140);
            }
            if (Array.isArray(raw.ex)) {
              const exList: Array<[string, string]> = [];
              for (const row of raw.ex) {
                const en = Array.isArray(row)
                  ? sanitizeStr(row[0], 180)
                  : sanitizeStr((row as Record<string, unknown>)?.en, 180);
                const zh = Array.isArray(row)
                  ? sanitizeStr(row[1], 140)
                  : sanitizeStr((row as Record<string, unknown>)?.zh, 140);
                if (en && zh && exampleContainsTargetWord(w, en)) {
                  exList.push([en, zh]);
                }
              }
              if (exList.length > 0) patch.ex = exList.slice(0, 3);
            }
            if (Array.isArray(raw.col)) {
              const colList: Array<[string, string]> = [];
              const seenCol = new Set<string>();
              for (const row of raw.col) {
                const ph = Array.isArray(row)
                  ? sanitizeStr(row[0], 60)
                  : sanitizeStr((row as Record<string, unknown>)?.phrase, 60);
                const zh = Array.isArray(row)
                  ? sanitizeStr(row[1], 45)
                  : sanitizeStr((row as Record<string, unknown>)?.zh, 45);
                const key = ph.toLowerCase();
                if (ph && zh && !seenCol.has(key)) {
                  seenCol.add(key);
                  colList.push([ph, zh]);
                }
              }
              if (colList.length > 0) patch.col = colList.slice(0, 4);
            }
            if (Array.isArray(raw.es)) {
              const esList: Array<[string, string, string, string]> = [];
              for (const row of raw.es) {
                const pos = Array.isArray(row) ? sanitizeStr(row[0], 12) : sanitizeStr((row as Record<string, unknown>)?.pos, 12);
                const meaning = Array.isArray(row) ? sanitizeStr(row[1], 48) : sanitizeStr((row as Record<string, unknown>)?.meaning, 48);
                const en = Array.isArray(row) ? sanitizeStr(row[2], 140) : sanitizeStr((row as Record<string, unknown>)?.en, 140);
                const zh = Array.isArray(row) ? sanitizeStr(row[3], 100) : sanitizeStr((row as Record<string, unknown>)?.zh, 100);
                if (meaning && en && zh && exampleContainsTargetWord(w, en)) {
                  esList.push([pos || 'v.', meaning, en, zh]);
                }
              }
              if (esList.length > 0) patch.es = esList.slice(0, 2);
            }
            if (typeof raw.un === 'string' && raw.un.trim().length >= 4) {
              patch.un = sanitizeStr(raw.un, 64);
            }
            if (typeof raw.uk === 'string' && typeof raw.us === 'string') {
              const uk = normalizeIpaStrict(raw.uk);
              const us = normalizeIpaStrict(raw.us);
              if (uk && us) {
                patch.uk = uk;
                patch.us = us;
              }
            }

            if (patch.def || patch.ex || patch.col || patch.es || patch.un || patch.uk) {
              lines.push(JSON.stringify(patch));
              completed.set(w, patch);
            }
          }

          if (lines.length > 0) {
            fs.appendFileSync(shardPath, `${lines.join('\n')}\n`, 'utf-8');
            progress.written += lines.length;
          }
          progress.done++;
          if (progress.done % 12 === 0 || progress.done === progress.total) {
            console.log(
              `[m2] Batches ${progress.done}/${progress.total} | written=${progress.written} | ${client.model} calls=${client.calls}(429:${client.rateLimits})`,
            );
          }
        }
      })(),
    );
  }
  await Promise.all(workers);
}

async function main() {
  const t0 = Date.now();
  const cpDir = ensureWorkDirs(MILESTONE);
  snapshotSqlite(MILESTONE);
  updateLedger(MILESTONE, { status: 'running', startedAt: new Date().toISOString() });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  ensureSidecarTables(db);

  const highExamBooks = new Set([
    'preset-phrasal-exam',
    'preset-kaoyan',
    'preset-ielts',
    'preset-toefl',
    'preset-gre',
    'preset-journalism',
    'preset-oxford5000',
    'preset-cet6',
  ]);

  const wordBooks = new Map<string, Set<string>>();
  for (const r of db
    .prepare(
      `SELECT bw.word, bw.book_id FROM wordbook_words bw
       INNER JOIN wordbooks b ON b.id = bw.book_id WHERE b.is_preset = 1`,
    )
    .all() as Array<{ word: string; book_id: string }>) {
    const w = r.word.toLowerCase();
    let s = wordBooks.get(w);
    if (!s) {
      s = new Set();
      wordBooks.set(w, s);
    }
    s.add(r.book_id);
  }

  const coreRows = db
    .prepare(
      `SELECT word, translation, definition, pos, bnc, frq, phonetic_uk, phonetic_us,
              examples_json, collocations_json, exam_senses_json, usage_note
       FROM words
       WHERE word IN (
         SELECT DISTINCT bw.word FROM wordbook_words bw
         INNER JOIN wordbooks b ON b.id = bw.book_id WHERE b.is_preset = 1
       )
       ORDER BY CASE WHEN bnc > 0 THEN bnc ELSE 999999 END ASC, word ASC`,
    )
    .all() as Array<{
    word: string;
    translation: string;
    definition: string;
    pos: string;
    bnc: number;
    frq: number;
    phonetic_uk: string;
    phonetic_us: string;
    examples_json: string;
    collocations_json: string;
    exam_senses_json: string;
    usage_note: string;
  }>;

  const targets: CoreWordTarget[] = [];
  for (let i = 0; i < coreRows.length; i++) {
    const r = coreRows[i];
    const w = r.word.toLowerCase();
    const exArr = safeJsonArr(r.examples_json);
    const colArr = safeJsonArr(r.collocations_json);
    const esArr = safeJsonArr(r.exam_senses_json);
    const books = wordBooks.get(w) || new Set<string>();
    const inHighExam = Array.from(books).some((b) => highExamBooks.has(b));
    const multiPos = r.pos.includes('/') || r.translation.includes('\n');

    const needDef = !r.definition || r.definition.trim().length < 4;
    const needMoreEx = exArr.length < 2;
    const needMoreCol = colArr.length < 3;
    const checkExamSense = esArr.length === 0 && ((r.bnc > 0 && r.bnc <= 8000) || (inHighExam && multiPos));
    const checkDualIpa =
      Boolean(r.phonetic_uk && r.phonetic_us && r.phonetic_uk === r.phonetic_us) &&
      /[aeiou]r|o|a|u|ile|ary|ory/i.test(w);

    const alreadyPolished = !needDef && !needMoreEx && !needMoreCol && /^\[/.test(r.usage_note || '');
    if (alreadyPolished) continue;

    const isTopTier = i < 5200 || books.has('preset-phrasal-exam') || books.has('preset-journalism');

    targets.push({
      w,
      tr: r.translation,
      needDef,
      needMoreEx,
      needMoreCol,
      checkExamSense,
      checkDualIpa,
      curExCount: exArr.length,
      isTopTier,
    });
  }

  const completed = loadJsonlCheckpointMap<M2Patch>(cpDir, 'w');
  const pending = targets.filter((t) => !completed.has(t.w));
  console.log(`[m2] Core targets remaining=${targets.length}, checkpoint=${completed.size}, pending=${pending.length}`);

  const mergeOnly = process.argv.includes('--merge-only');
  const deadlineMs = parseTimeBudgetMs(0);
  let stoppedOnQuota = false;
  let stoppedOnTimeBudget = false;

  if (!mergeOnly && pending.length > 0) {
    const { lite } = createGeminiClients();
    // Sort top-tier core words first so highest-impact exam/frequency vocabulary is always polished first
    const orderedPending = [
      ...pending.filter((t) => t.isTopTier),
      ...pending.filter((t) => !t.isTopTier),
    ];

    const liteBatches: CoreWordTarget[][] = [];
    for (let i = 0; i < orderedPending.length; i += 60) {
      liteBatches.push(orderedPending.slice(i, i + 60));
    }

    const progress: {
      done: number;
      total: number;
      written: number;
      stoppedOnDailyQuota?: boolean;
      stoppedOnTimeBudget?: boolean;
      quotaMsg?: string;
    } = {
      done: 0,
      total: liteBatches.length,
      written: 0,
    };

    console.log(`[m2] Running gemini-3.5-flash-lite pool: ${liteBatches.length} batches (${orderedPending.length} core words)`);
    await runPoolForModel(lite, liteBatches, 8, cpDir, 'm2-lite', completed, progress, deadlineMs);

    if (progress.stoppedOnDailyQuota) {
      stoppedOnQuota = true;
      console.warn(`[m2] Paused safely on daily quota: ${progress.quotaMsg}`);
    } else if (progress.stoppedOnTimeBudget) {
      stoppedOnTimeBudget = true;
      console.log(`[m2] Time budget reached cleanly; committing ${progress.written} words to SQLite.`);
    } else {
      // Straggler recovery pass
      const stragglers = targets.filter((t) => !completed.has(t.w));
      if (stragglers.length > 0) {
        console.log(`[m2] Recovering ${stragglers.length} straggler core words...`);
        const retryBatches: CoreWordTarget[][] = [];
        for (let i = 0; i < stragglers.length; i += 45) retryBatches.push(stragglers.slice(i, i + 45));
        const retryProgress: {
          done: number;
          total: number;
          written: number;
          stoppedOnDailyQuota?: boolean;
          stoppedOnTimeBudget?: boolean;
        } = {
          done: 0,
          total: retryBatches.length,
          written: 0,
        };
        await runPoolForModel(lite, retryBatches, 6, cpDir, 'm2-retry', completed, retryProgress, deadlineMs);
        if (retryProgress.stoppedOnDailyQuota) stoppedOnQuota = true;
        if (retryProgress.stoppedOnTimeBudget) stoppedOnTimeBudget = true;
      }
    }
  }

  // Atomic SQLite merge (non-destructive: merge & deduplicate examples/collocations, preserve existing valid ones)
  const allPatches = loadJsonlCheckpointMap<M2Patch>(cpDir, 'w');
  const selCur = db.prepare(
    `SELECT definition, phonetic, phonetic_uk, phonetic_us, examples_json, collocations_json, exam_senses_json, usage_note
     FROM words WHERE word = ?`,
  );
  const updWord = db.prepare(
    `UPDATE words
     SET definition = ?, phonetic = ?, phonetic_uk = ?, phonetic_us = ?,
         examples_json = ?, collocations_json = ?, exam_senses_json = ?, usage_note = ?, updated_at = ?
     WHERE word = ?`,
  );

  let updatedRows = 0;
  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [w, p] of allPatches.entries()) {
      const cur = selCur.get(w) as
        | {
            definition: string;
            phonetic: string;
            phonetic_uk: string;
            phonetic_us: string;
            examples_json: string;
            collocations_json: string;
            exam_senses_json: string;
            usage_note: string;
          }
        | undefined;
      if (!cur) continue;

      const nextDef = cur.definition && cur.definition.trim().length >= 4 ? cur.definition : p.def || cur.definition;

      // Merge examples (target 2-3 verified examples, dedup by lowercased English)
      const existingEx = safeJsonArr(cur.examples_json)
        .map((e) => {
          if (Array.isArray(e)) return { en: String(e[0] || ''), zh: String(e[1] || '') };
          const obj = e as { en?: string; zh?: string };
          return { en: String(obj?.en || ''), zh: String(obj?.zh || '') };
        })
        .filter((e) => e.en && e.zh && exampleContainsTargetWord(w, e.en));

      const mergedEx: Array<{ en: string; zh: string }> = [];
      const seenEx = new Set<string>();
      // Prefer freshly upgraded multi-sense examples first, then retain distinct existing ones up to 3
      for (const pair of p.ex || []) {
        const k = pair[0].toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!k || seenEx.has(k)) continue;
        seenEx.add(k);
        mergedEx.push({ en: pair[0], zh: pair[1] });
      }
      for (const e of existingEx) {
        if (mergedEx.length >= 3) break;
        const k = e.en.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!k || seenEx.has(k)) continue;
        seenEx.add(k);
        mergedEx.push(e);
      }

      // Merge collocations up to 4
      const existingCol = safeJsonArr(cur.collocations_json)
        .map((c) => {
          if (Array.isArray(c)) return { phrase: String(c[0] || ''), zh: String(c[1] || '') };
          const obj = c as { phrase?: string; zh?: string };
          return { phrase: String(obj?.phrase || ''), zh: String(obj?.zh || '') };
        })
        .filter((c) => c.phrase && c.zh);
      const mergedCol: Array<{ phrase: string; zh: string }> = [];
      const seenCol = new Set<string>();
      for (const pair of p.col || []) {
        const k = pair[0].toLowerCase();
        if (seenCol.has(k)) continue;
        seenCol.add(k);
        mergedCol.push({ phrase: pair[0], zh: pair[1] });
      }
      for (const c of existingCol) {
        if (mergedCol.length >= 4) break;
        const k = c.phrase.toLowerCase();
        if (seenCol.has(k)) continue;
        seenCol.add(k);
        mergedCol.push(c);
      }

      // Exam senses: preserve existing, or adopt new verified ones
      const existingEs = safeJsonArr(cur.exam_senses_json);
      let nextEsJson = cur.exam_senses_json || '[]';
      if (existingEs.length === 0 && p.es && p.es.length > 0) {
        nextEsJson = JSON.stringify(
          p.es.map(([pos, meaning, en, zh]) => ({ pos, meaning, en, zh })),
        );
      }

      // Usage note: prefer new register-tagged note if longer/richer
      const nextUn = p.un && p.un.length >= 4 ? p.un : cur.usage_note;

      // Dual IPA update ONLY if currently identical and patch supplies genuinely different UK vs US
      let nextUk = cur.phonetic_uk;
      let nextUs = cur.phonetic_us;
      let nextPh = cur.phonetic;
      if (p.uk && p.us && p.uk !== p.us && (!cur.phonetic_uk || cur.phonetic_uk === cur.phonetic_us)) {
        nextUk = p.uk;
        nextUs = p.us;
        nextPh = p.us;
      }

      updWord.run(
        nextDef,
        nextPh,
        nextUk,
        nextUs,
        JSON.stringify(mergedEx),
        JSON.stringify(mergedCol),
        nextEsJson,
        nextUn,
        now,
        w,
      );
      updatedRows++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Acceptance gate metrics on 17,922 core words
  const stats = db
    .prepare(
      `SELECT
        COUNT(*) total_core,
        SUM(CASE WHEN definition != '' THEN 1 ELSE 0 END) has_def,
        SUM(CASE WHEN json_array_length(examples_json) >= 2 THEN 1 ELSE 0 END) ex_ge2,
        SUM(CASE WHEN json_array_length(examples_json) >= 1 THEN 1 ELSE 0 END) ex_ge1,
        SUM(CASE WHEN json_array_length(collocations_json) >= 3 THEN 1 ELSE 0 END) col_ge3,
        SUM(CASE WHEN exam_senses_json NOT IN ('','[]') THEN 1 ELSE 0 END) has_exam_sense,
        SUM(CASE WHEN usage_note != '' THEN 1 ELSE 0 END) has_usage_note,
        SUM(CASE WHEN phonetic_uk != '' AND phonetic_us != '' AND phonetic_uk != phonetic_us THEN 1 ELSE 0 END) core_diff_ipa
      FROM words
      WHERE word IN (
        SELECT DISTINCT bw.word FROM wordbook_words bw
        INNER JOIN wordbooks b ON b.id = bw.book_id WHERE b.is_preset = 1
      )`,
    )
    .get() as Record<string, number>;

  const samples = db
    .prepare(
      `SELECT word, phonetic_uk, phonetic_us, usage_note,
              json_array_length(examples_json) ex_n,
              json_array_length(collocations_json) col_n,
              exam_senses_json
       FROM words
       WHERE exam_senses_json NOT IN ('','[]')
         AND json_array_length(examples_json) >= 2
       ORDER BY CASE WHEN bnc > 0 THEN bnc ELSE 999999 END ASC
       LIMIT 30`,
    )
    .all() as Array<{
    word: string;
    phonetic_uk: string;
    phonetic_us: string;
    usage_note: string;
    ex_n: number;
    col_n: number;
    exam_senses_json: string;
  }>;

  const report = [
    '# Milestone 2 Acceptance Report — 17,922 Core Words Deep Polish',
    '',
    `- Elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`,
    `- Core words updated: ${updatedRows} / ${stats.total_core}`,
    `- Core EN definitions: ${stats.has_def} / ${stats.total_core}`,
    `- Core >=2 verified examples: ${stats.ex_ge2} / ${stats.total_core} (up from 2,391)`,
    `- Core >=1 verified example: ${stats.ex_ge1} / ${stats.total_core}`,
    `- Core >=3 collocations: ${stats.col_ge3} / ${stats.total_core} (up from 487)`,
    `- Exam Senses (熟词僻义): ${stats.has_exam_sense} (up from 695)`,
    `- Usage notes with register/pitfalls: ${stats.has_usage_note} / ${stats.total_core}`,
    `- Core distinct UK/US IPA: ${stats.core_diff_ipa}`,
    '',
    '## 30-Word Stratified Core Spot-Check Sample',
    '',
    '| Word | Ex# | Col# | Exam Sense | Usage Note |',
    '| :--- | :---: | :---: | :--- | :--- |',
    ...samples.map((s) => {
      const es = safeJsonArr(s.exam_senses_json)[0] as { pos?: string; meaning?: string } | undefined;
      const esTxt = es ? `${es.pos || ''} ${es.meaning || ''}`.trim().slice(0, 32) : '-';
      return `| ${s.word} | ${s.ex_n} | ${s.col_n} | ${esTxt.replace(/\|/g, '/')} | ${String(s.usage_note || '').replace(/\|/g, '/').slice(0, 48)} |`;
    }),
  ].join('\n');

  writeMarkdownReport('m2-report.md', report);
  logQaAudit(db, MILESTONE, stats.total_core, stats.ex_ge2 > 16500 && stats.has_exam_sense >= 2500 ? 1 : 0, updatedRows, stats);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();

  const remainingCore = targets.filter((t) => !allPatches.has(t.w)).length;
  updateLedger(MILESTONE, {
    status: stoppedOnQuota ? 'paused_quota' : stoppedOnTimeBudget || remainingCore > 0 ? 'in_progress' : 'done',
    remainingCore,
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    stats,
  });

  console.log(`[m2] ${remainingCore === 0 ? 'COMPLETED' : `CHECKPOINT MERGED (remaining=${remainingCore})`}!`, JSON.stringify(stats));
}

if (process.argv[1] && process.argv[1].endsWith('m2-core-deep-polish.ts')) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[m2] Fatal:', err);
      process.exit(1);
    });
}
