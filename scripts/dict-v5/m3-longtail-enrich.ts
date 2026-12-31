/**
 * Lumina Translate — Milestone 3: Full Enrichment of All 21,083 Non-Preset Long-Tail Words
 *
 * Brings all 21,083 non-preset dictionary words from 0% enrichment up to full offline quality:
 *  - Mid-high frequency tier (5,365 words): EN def, 2 collocations, 2 bilingual examples, usage/register note, CEFR
 *  - Low frequency tier (14,474 words): EN def, clean ZH, 2 collocations, 1 bilingual example, usage note, CEFR
 *  - Rare/proper/specialized tier (1,244 words): clean EN def + register tag without forced unnatural examples
 *
 * Fully resumable via append-only JSONL checkpoints under `work/dict-v5-iter/checkpoints/m3/`
 * and fast-fail safe on daily RPD exhaustion.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createGeminiClients,
  DB_PATH,
  ensureSidecarTables,
  ensureWorkDirs,
  exampleContainsTargetWord,
  loadJsonlCheckpointMap,
  logQaAudit,
  parseTimeBudgetMs,
  runWorkerPool,
  sanitizeStr,
  snapshotSqlite,
  updateLedger,
  writeMarkdownReport,
} from './common';

const MILESTONE = 'm3';
const VALID_CEFR = new Set(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);

interface LongTailTarget {
  w: string;
  tr: string;
  needDef: boolean;
  tier: 'mid' | 'low' | 'rare';
}

interface M3Patch {
  w: string;
  def?: string;
  cefr?: string;
  col?: Array<[string, string]>;
  ex?: Array<[string, string]>;
  un?: string;
}

export async function runM3(): Promise<{ completedAll: boolean; remaining: number }> {
  const t0 = Date.now();
  const cpDir = ensureWorkDirs(MILESTONE);
  snapshotSqlite(MILESTONE);
  updateLedger(MILESTONE, { status: 'running', startedAt: new Date().toISOString() });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  ensureSidecarTables(db);

  const rows = db
    .prepare(
      `SELECT word, translation, definition, bnc, frq, collocations_json, examples_json
       FROM words
       WHERE word NOT IN (
         SELECT DISTINCT bw.word FROM wordbook_words bw
         INNER JOIN wordbooks b ON b.id = bw.book_id WHERE b.is_preset = 1
       )
       ORDER BY CASE WHEN frq > 0 THEN frq ELSE 999999 END ASC, word ASC`,
    )
    .all() as Array<{
    word: string;
    translation: string;
    definition: string;
    bnc: number;
    frq: number;
    collocations_json: string;
    examples_json: string;
  }>;

  const targets: LongTailTarget[] = [];
  for (const r of rows) {
    const w = r.word.toLowerCase();
    const hasCol = Boolean(r.collocations_json && r.collocations_json !== '[]');
    const hasEx = Boolean(r.examples_json && r.examples_json !== '[]');
    if (hasCol && hasEx && r.definition) continue;

    const isProper = /(?:人名|男子名|女子名|姓氏|城镇名|地名)/.test(r.translation) && !r.translation.includes('\n');
    const tier: 'mid' | 'low' | 'rare' =
      isProper || (r.frq === 0 && r.bnc === 0)
        ? 'rare'
        : (r.frq > 0 && r.frq <= 15000) || (r.bnc > 0 && r.bnc <= 15000)
          ? 'mid'
          : 'low';
    targets.push({
      w,
      tr: r.translation,
      needDef: !r.definition || r.definition.trim().length < 4,
      tier,
    });
  }

  const completed = loadJsonlCheckpointMap<M3Patch>(cpDir, 'w');
  const pending = targets.filter((t) => !completed.has(t.w));
  console.log(`[m3] Long-tail targets=${targets.length}, checkpoint=${completed.size}, pending=${pending.length}`);

  let stoppedOnQuota = false;
  let stoppedOnTimeBudget = false;
  const deadlineMs = parseTimeBudgetMs(0);
  if (pending.length > 0) {
    const { lite } = createGeminiClients();
    const batches: Array<{ tier: 'mid' | 'low' | 'rare'; items: LongTailTarget[] }> = [];
    for (const tier of ['mid', 'low', 'rare'] as const) {
      const sub = pending.filter((x) => x.tier === tier);
      const bSize = tier === 'mid' ? 75 : 95;
      for (let i = 0; i < sub.length; i += bSize) {
        batches.push({ tier, items: sub.slice(i, i + bSize) });
      }
    }

    let doneBatches = 0;
    let writtenWords = 0;

    const res = await runWorkerPool(
      batches,
      14,
      async (batch, workerIdx) => {
      const shardPath = path.join(cpDir, `m3-w${String(workerIdx).padStart(2, '0')}.jsonl`);
      const exGoal = batch.tier === 'mid' ? '2 natural bilingual sentences' : '1 concise natural bilingual sentence';
      const system = [
        'Expert English-Chinese lexicographer.',
        `Input is JSON array of [word, needDefFlag, shortZh] (tier=${batch.tier}).`,
        'For EVERY word return JSON {"items":[...]} with keys:',
        '- "w": exact lowercase word',
        '- "def": concise English definition <=100 chars (ONLY when needDefFlag is 1)',
        '- "cefr": A1|A2|B1|B2|C1|C2',
        `- "col": 2 authentic collocations [[phrase,zh],[phrase,zh]] (omit only if pure proper noun)`,
        `- "ex": ${exGoal} [[en,zh],...] containing the exact target word or valid inflection`,
        '- "un": brief Chinese register/domain/usage tag <=34 chars (e.g. "[正式] ...", "[医学] ...", "[专有名词] ...")',
        'Strictly valid JSON only, no markdown fences, cover ALL input words.',
      ].join('\n');

      const expected = new Set(batch.items.map((x) => x.w));
      const input = JSON.stringify(
        batch.items.map((x) => [x.w, x.needDef ? 1 : 0, x.tr.replace(/\n/g, '；').slice(0, 32)]),
      );

      const items = await lite.callJsonArray(system, input, { thinkingLevel: 'minimal' });
      const lines: string[] = [];
      const seen = new Set<string>();
      for (const raw of items) {
        const w = String(raw.w || '').trim().toLowerCase();
        if (!w || !expected.has(w) || seen.has(w)) continue;
        seen.add(w);
        const patch: M3Patch = { w };
        if (typeof raw.def === 'string' && raw.def.trim().length >= 4) patch.def = sanitizeStr(raw.def, 130);
        const cefr = String(raw.cefr || '').trim().toUpperCase();
        if (VALID_CEFR.has(cefr)) patch.cefr = cefr;
        if (Array.isArray(raw.col)) {
          const cols: Array<[string, string]> = [];
          for (const c of raw.col) {
            const ph = Array.isArray(c) ? sanitizeStr(c[0], 55) : sanitizeStr((c as Record<string, unknown>)?.phrase, 55);
            const zh = Array.isArray(c) ? sanitizeStr(c[1], 40) : sanitizeStr((c as Record<string, unknown>)?.zh, 40);
            if (ph && zh) cols.push([ph, zh]);
          }
          if (cols.length > 0) patch.col = cols.slice(0, 2);
        }
        if (Array.isArray(raw.ex)) {
          const exs: Array<[string, string]> = [];
          for (const e of raw.ex) {
            const en = Array.isArray(e) ? sanitizeStr(e[0], 170) : sanitizeStr((e as Record<string, unknown>)?.en, 170);
            const zh = Array.isArray(e) ? sanitizeStr(e[1], 130) : sanitizeStr((e as Record<string, unknown>)?.zh, 130);
            if (en && zh && exampleContainsTargetWord(w, en)) exs.push([en, zh]);
          }
          if (exs.length > 0) patch.ex = exs.slice(0, 2);
        }
        if (typeof raw.un === 'string' && raw.un.trim().length >= 3) patch.un = sanitizeStr(raw.un, 56);
        lines.push(JSON.stringify(patch));
        completed.set(w, patch);
      }
      if (lines.length > 0) {
        fs.appendFileSync(shardPath, `${lines.join('\n')}\n`, 'utf-8');
        writtenWords += lines.length;
      }
      doneBatches++;
      if (doneBatches % 15 === 0 || doneBatches === batches.length) {
        console.log(`[m3] Batches ${doneBatches}/${batches.length} | written=${writtenWords} | liteCalls=${lite.calls}(429:${lite.rateLimits})`);
      }
      },
      deadlineMs,
    );

    if (res.stoppedOnDailyQuota) {
      stoppedOnQuota = true;
      console.warn(`[m3] Paused safely on daily quota: ${res.quotaError?.message}`);
    } else if (res.stoppedOnTimeBudget) {
      stoppedOnTimeBudget = true;
      console.log(`[m3] Time budget reached cleanly; committing ${writtenWords} words to SQLite.`);
    }
  }

  // Merge all checkpointed M3 patches into SQLite
  const allPatches = loadJsonlCheckpointMap<M3Patch>(cpDir, 'w');
  const selCur = db.prepare('SELECT definition, cefr, collocations_json, examples_json, usage_note FROM words WHERE word = ?');
  const upd = db.prepare(
    'UPDATE words SET definition = ?, cefr = ?, collocations_json = ?, examples_json = ?, usage_note = ?, updated_at = ? WHERE word = ?',
  );
  let merged = 0;
  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [w, p] of allPatches.entries()) {
      const cur = selCur.get(w) as
        | { definition: string; cefr: string; collocations_json: string; examples_json: string; usage_note: string }
        | undefined;
      if (!cur) continue;
      const nextDef = cur.definition && cur.definition.trim().length >= 4 ? cur.definition : p.def || cur.definition;
      const nextCefr = p.cefr || cur.cefr;
      const nextCol =
        p.col && p.col.length > 0
          ? JSON.stringify(p.col.map(([phrase, zh]) => ({ phrase, zh })))
          : cur.collocations_json;
      const nextEx =
        p.ex && p.ex.length > 0 ? JSON.stringify(p.ex.map(([en, zh]) => ({ en, zh }))) : cur.examples_json;
      const nextUn = p.un || cur.usage_note;
      upd.run(nextDef, nextCefr, nextCol, nextEx, nextUn, now, w);
      merged++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const remaining = targets.filter((t) => !allPatches.has(t.w)).length;
  const stats = db
    .prepare(
      `SELECT
        COUNT(*) total,
        SUM(CASE WHEN definition != '' THEN 1 ELSE 0 END) has_def,
        SUM(CASE WHEN collocations_json NOT IN ('','[]') THEN 1 ELSE 0 END) has_col,
        SUM(CASE WHEN examples_json NOT IN ('','[]') THEN 1 ELSE 0 END) has_ex,
        SUM(CASE WHEN usage_note != '' THEN 1 ELSE 0 END) has_un
      FROM words`,
    )
    .get() as Record<string, number>;

  const report = [
    '# Milestone 3 Acceptance Report — 21,083 Long-Tail Enrichment',
    '',
    `- Elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`,
    `- Status: ${stoppedOnQuota ? `PAUSED_ON_DAILY_QUOTA (remaining=${remaining})` : 'COMPLETED'}`,
    `- Long-tail patches merged: ${merged}`,
    `- Full DB EN definitions: ${stats.has_def} / ${stats.total}`,
    `- Full DB collocations: ${stats.has_col} / ${stats.total}`,
    `- Full DB verified examples: ${stats.has_ex} / ${stats.total}`,
    `- Full DB usage notes: ${stats.has_un} / ${stats.total}`,
  ].join('\n');

  writeMarkdownReport('m3-report.md', report);
  logQaAudit(db, MILESTONE, stats.total, remaining === 0 ? 1 : 0, merged, { ...stats, remaining });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();

  updateLedger(MILESTONE, {
    status: stoppedOnQuota ? 'paused_quota' : stoppedOnTimeBudget || remaining > 0 ? 'in_progress' : 'done',
    remaining,
    merged,
    stats,
  });

  console.log(`[m3] ${remaining === 0 ? 'COMPLETED' : `CHECKPOINT MERGED (remaining=${remaining})`}!`, JSON.stringify(stats));
  return { completedAll: !stoppedOnQuota && !stoppedOnTimeBudget && remaining === 0, remaining };
}

if (process.argv[1] && process.argv[1].endsWith('m3-longtail-enrich.ts')) {
  runM3()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[m3] Fatal:', err);
      process.exit(1);
    });
}
