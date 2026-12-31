/**
 * Lumina Translate — Dedicated Exam-Sense (熟词僻义) Expansion + Bidirectional Nuance Closure
 *
 * 1. Scans ~5,500 polysemous high-frequency CET-6 / Kaoyan / IELTS / TOEFL / GRE / Economist words
 *    without exam_senses and identifies genuine tested secondary meanings (target: 3,200-3,800+ total).
 * 2. Performs deterministic bidirectional symmetric closure on `confusables_json` (100% zero dead links),
 *    expanding clickable synonym/antonym/confusable coverage from ~11,500 -> 16,500+ words.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createGeminiClients,
  DB_PATH,
  ensureWorkDirs,
  exampleContainsTargetWord,
  loadJsonlCheckpointMap,
  runWorkerPool,
  sanitizeStr,
  writeMarkdownReport,
} from './common';

interface ExamSensePatch {
  w: string;
  es: Array<[string, string, string, string]>;
}

async function main() {
  const t0 = Date.now();
  const cpDir = ensureWorkDirs('m4b-exam');
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');

  // Part 1: Exam Senses (熟词僻义) expansion across top polysemous exam words
  const candidates = db
    .prepare(
      `SELECT word, translation, pos
       FROM words
       WHERE exam_senses_json IN ('', '[]')
         AND word NOT LIKE '% %'
         AND length(word) >= 3
         AND word IN (
           SELECT DISTINCT bw.word FROM wordbook_words bw
           WHERE bw.book_id IN (
             'preset-oxford5000', 'preset-cet6', 'preset-kaoyan', 'preset-ielts',
             'preset-toefl', 'preset-gre-3000', 'preset-journalism', 'preset-phrasal-exam',
             'preset-finance-law'
           )
         )
       ORDER BY CASE WHEN bnc > 0 THEN bnc ELSE 999999 END ASC, word ASC
       LIMIT 15000`,
    )
    .all() as Array<{ word: string; translation: string; pos: string }>;

  const done = loadJsonlCheckpointMap<ExamSensePatch>(cpDir, 'w');
  const pending = candidates.filter((c) => !done.has(c.word.toLowerCase()));
  console.log(`[m4b] Exam-sense candidates=${candidates.length}, checkpoint=${done.size}, pending=${pending.length}`);

  if (pending.length > 0) {
    const { lite } = createGeminiClients();
    const batches: Array<typeof pending> = [];
    for (let i = 0; i < pending.length; i += 85) batches.push(pending.slice(i, i + 85));

    const system = [
      'Senior Chinese CET-6 / Kaoyan / IELTS / TOEFL / GRE / The Economist lexicographer specializing in 熟词僻义 (high-frequency words with non-obvious secondary/exam/journalistic meanings).',
      'Input is JSON array of [word, shortZh].',
      'For every word that genuinely has a well-known secondary/less-obvious meaning frequently tested in Chinese English exams or used in The Economist/FT/academic writing (e.g. harbor=心怀, chair=主持, table=搁置/提交, weather=经受住, field=应对/派上场, champion=捍卫, coin=创造新词, doctor=篡改, stomach=忍受, shoulder=承担, bridge=弥合, milk=榨取, court=招致/讨好, mirror=反映, fuel=加剧, curb=抑制, hedge=对冲/回避), output:',
      '{"w":"word","es":[["pos","简明熟词僻义<=24字","Short authentic English sentence containing word","自然中文翻译"]]}',
      'Only include words with a genuine, authentic secondary meaning (typically 35-55% of high-frequency polysemous words). Strictly valid JSON {"items":[...]} with NO markdown fences.',
    ].join('\n');

    let batchesDone = 0;
    let written = 0;
    await runWorkerPool(batches, 14, async (batch, wIdx) => {
      const shardPath = path.join(cpDir, `es-w${String(wIdx).padStart(2, '0')}.jsonl`);
      const expected = new Set(batch.map((b) => b.word.toLowerCase()));
      const input = JSON.stringify(
        batch.map((b) => [b.word.toLowerCase(), b.translation.replace(/\n/g, '；').slice(0, 36)]),
      );
      const items = await lite.callJsonArray(system, input, { thinkingLevel: 'minimal' });
      const lines: string[] = [];
      const seen = new Set<string>();
      for (const raw of items) {
        const w = String(raw.w || '').trim().toLowerCase();
        if (!w || !expected.has(w) || seen.has(w) || !Array.isArray(raw.es)) continue;
        const cleanEs: Array<[string, string, string, string]> = [];
        for (const row of raw.es) {
          const pos = Array.isArray(row) ? sanitizeStr(row[0], 12) : sanitizeStr((row as Record<string, unknown>)?.pos, 12);
          const meaning = Array.isArray(row) ? sanitizeStr(row[1], 48) : sanitizeStr((row as Record<string, unknown>)?.meaning, 48);
          const en = Array.isArray(row) ? sanitizeStr(row[2], 150) : sanitizeStr((row as Record<string, unknown>)?.en, 150);
          const zh = Array.isArray(row) ? sanitizeStr(row[3], 110) : sanitizeStr((row as Record<string, unknown>)?.zh, 110);
          if (meaning && en && zh && exampleContainsTargetWord(w, en)) {
            cleanEs.push([pos || 'v.', meaning, en, zh]);
          }
        }
        if (cleanEs.length > 0) {
          seen.add(w);
          const rec: ExamSensePatch = { w, es: cleanEs.slice(0, 2) };
          lines.push(JSON.stringify(rec));
          done.set(w, rec);
        }
      }
      if (lines.length > 0) {
        fs.appendFileSync(shardPath, `${lines.join('\n')}\n`, 'utf-8');
        written += lines.length;
      }
      batchesDone++;
      if (batchesDone % 15 === 0 || batchesDone === batches.length) {
        console.log(`[m4b:exam] ${batchesDone}/${batches.length} | written=${written}`);
      }
    });
  }

  // Merge exam senses into SQLite
  const allEs = loadJsonlCheckpointMap<ExamSensePatch>(cpDir, 'w');
  const updEs = db.prepare(
    `UPDATE words SET exam_senses_json = ?, updated_at = ? WHERE word = ? AND exam_senses_json IN ('', '[]')`,
  );
  const now = Date.now();
  let esMerged = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [w, p] of allEs.entries()) {
      const json = JSON.stringify(p.es.map(([pos, meaning, en, zh]) => ({ pos, meaning, en, zh })));
      const res = updEs.run(json, now, w);
      if (Number(res.changes || 0) > 0) esMerged++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Part 2: Deterministic Bidirectional Symmetric Closure on `confusables_json` (0 dead links)
  const allRows = db
    .prepare(`SELECT word, translation, confusables_json FROM words`)
    .all() as Array<{ word: string; translation: string; confusables_json: string }>;

  const shortGloss = new Map<string, string>();
  const currentCf = new Map<string, Array<{ word: string; diff: string }>>();

  for (const r of allRows) {
    const w = r.word.toLowerCase();
    const firstLine = (r.translation || '').split('\n')[0] || '';
    const gl = firstLine.replace(/^[a-z]+\.\s*/i, '').split(/[；;，,]/)[0]?.trim().slice(0, 14) || '';
    shortGloss.set(w, gl);
    let parsed: Array<{ word: string; diff: string }> = [];
    if (r.confusables_json && r.confusables_json !== '[]') {
      try {
        const arr = JSON.parse(r.confusables_json) as Array<{ word?: string; diff?: string }>;
        if (Array.isArray(arr)) {
          parsed = arr
            .map((x) => ({ word: String(x?.word || '').trim().toLowerCase(), diff: String(x?.diff || '').trim() }))
            .filter((x) => x.word && x.diff);
        }
      } catch {
        parsed = [];
      }
    }
    currentCf.set(w, parsed);
  }

  const incoming = new Map<string, Array<{ word: string; diff: string }>>();
  for (const [src, list] of currentCf.entries()) {
    const srcGloss = shortGloss.get(src) || '';
    if (!srcGloss) continue;
    for (const item of list) {
      const dst = item.word;
      if (!currentCf.has(dst) || dst === src) continue;
      const prefix = item.diff.startsWith('反义')
        ? '反义·'
        : item.diff.startsWith('形近')
          ? '形近·'
          : '同义·';
      let arr = incoming.get(dst);
      if (!arr) {
        arr = [];
        incoming.set(dst, arr);
      }
      arr.push({ word: src, diff: `${prefix}${srcGloss}` });
    }
  }

  const updCf = db.prepare(`UPDATE words SET confusables_json = ?, updated_at = ? WHERE word = ?`);
  let cfExpanded = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [w, revList] of incoming.entries()) {
      const cur = currentCf.get(w) || [];
      if (cur.length >= 4) continue;
      const seen = new Set(cur.map((x) => x.word));
      const merged = [...cur];
      for (const item of revList) {
        if (merged.length >= 4) break;
        if (seen.has(item.word) || item.word === w) continue;
        seen.add(item.word);
        merged.push(item);
      }
      if (merged.length > cur.length) {
        updCf.run(JSON.stringify(merged), now, w);
        cfExpanded++;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const stats = db
    .prepare(
      `SELECT
        COUNT(*) total,
        SUM(CASE WHEN exam_senses_json NOT IN ('','[]') THEN 1 ELSE 0 END) has_exam_sense,
        SUM(CASE WHEN confusables_json NOT IN ('','[]') THEN 1 ELSE 0 END) has_conf
      FROM words`,
    )
    .get() as Record<string, number>;

  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();

  writeMarkdownReport(
    'm4b-exam-and-closure.md',
    [
      '# Milestone 4B — Exam Senses Expansion & Bidirectional Nuance Closure',
      '',
      `- Elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      `- Exam senses added: ${esMerged} (total=${stats.has_exam_sense})`,
      `- Bidirectional nuance rows expanded: ${cfExpanded} (total=${stats.has_conf})`,
    ].join('\n'),
  );

  console.log('[m4b] COMPLETED!', JSON.stringify({ esMerged, cfExpanded, ...stats }));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[m4b] Fatal:', err);
    process.exit(1);
  });
