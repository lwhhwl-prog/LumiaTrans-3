/**
 * Lumina Translate — Milestone 5: Expand Preset Wordbooks (16 -> 20 Books)
 *
 * Preserves ALL 16 existing preset wordbooks & Unit structures 100% untouched.
 * Adds 4 new high-value curated English wordbooks:
 *  1. preset-gre-3000      : GRE 3000 镇考核心与逻辑高频词 (~2,900 words)
 *  2. preset-spoken-idioms : 地道口语与美剧高频习语（Idioms & Expressions）(~300+ curated multi-word idioms)
 *  3. preset-finance-law   : 金融、商业与法律精读核心词 (~320+ core curated + domain expansion to ~1,000)
 *  4. preset-biomed-sci    : 生物医学与前沿自然科学核心词 (~320+ core curated + domain expansion to ~1,000)
 *
 * Net-new headwords & idioms are inserted cleanly and enriched with full v4 fields via resumable checkpoints.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  BIOMED_SCI_UNITS,
  FINANCE_LAW_UNITS,
  GRE_3000_PRIORITY_CORE,
  SPOKEN_IDIOMS_UNITS,
} from '../data/curated-wordbooks-v5';
import { isMorphologicallyAnalyzable, isValidRootAffixPatch } from '../data/root-affix-taxonomy';
import {
  createGeminiClients,
  DB_PATH,
  ensureSidecarTables,
  ensureWorkDirs,
  exampleContainsTargetWord,
  loadJsonlCheckpointMap,
  logQaAudit,
  normalizeIpaStrict,
  runWorkerPool,
  sanitizeStr,
  snapshotSqlite,
  updateLedger,
  writeMarkdownReport,
} from './common';

const MILESTONE = 'm5';

interface NewWordPatch {
  w: string;
  pos: string;
  tr: string;
  def: string;
  uk: string;
  us: string;
  cefr: string;
  col: Array<[string, string]>;
  ex: Array<[string, string]>;
  cf?: Array<[string, string]>;
  un?: string;
  et?: [string, string];
}

function stripKey(w: string): string {
  return w.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export async function runM5(opts?: { structureOnly?: boolean }): Promise<{ completedAll: boolean; netNewPending: number }> {
  const t0 = Date.now();
  const cpDir = ensureWorkDirs(MILESTONE);
  snapshotSqlite(MILESTONE);
  updateLedger(MILESTONE, { status: 'running', startedAt: new Date().toISOString() });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  ensureSidecarTables(db);

  const existingSet = new Set<string>(
    (db.prepare('SELECT word FROM words').all() as Array<{ word: string }>).map((r) => r.word.toLowerCase()),
  );

  // Build GRE 3000 list (~2,900 words): priority verbal core + top GRE words sorted into 29 clean Lists (100 words/List)
  const greExisting = db
    .prepare(
      `SELECT bw.word FROM wordbook_words bw
       INNER JOIN words w ON w.word = bw.word
       WHERE bw.book_id = 'preset-gre'
       ORDER BY CASE WHEN w.bnc > 0 THEN w.bnc ELSE 999999 END ASC, bw.order_index ASC`,
    )
    .all() as Array<{ word: string }>;

  const greSeen = new Set<string>();
  const greAll: string[] = [];
  for (const w of [...GRE_3000_PRIORITY_CORE, ...greExisting.map((r) => r.word)]) {
    const k = w.trim().toLowerCase();
    if (!k || greSeen.has(k)) continue;
    greSeen.add(k);
    greAll.push(k);
    if (greAll.length >= 2900) break;
  }
  const greUnits: Array<{ unit: string; words: string[] }> = [];
  for (let i = 0; i < greAll.length; i += 100) {
    greUnits.push({
      unit: `List ${String(Math.floor(i / 100) + 1).padStart(2, '0')}`,
      words: greAll.slice(i, i + 100),
    });
  }

  // Expand Finance/Law & Biomed/Sci with high-relevance existing DB terms to reach ~1,000 words each
  const expandDomainBook = (
    baseUnits: Array<{ unit: string; words: string[] }>,
    sqlFilter: string,
    extraUnitName: string,
    targetTotal: number,
  ): Array<{ unit: string; words: string[] }> => {
    const seen = new Set<string>();
    const out = baseUnits.map((u) => {
      const clean: string[] = [];
      for (const w of u.words) {
        const k = w.trim().toLowerCase();
        if (!k || seen.has(k)) continue;
        seen.add(k);
        clean.push(k);
      }
      return { unit: u.unit, words: clean };
    });
    const need = Math.max(0, targetTotal - seen.size);
    if (need > 0) {
      const extraRows = db
        .prepare(
          `SELECT word FROM words
           WHERE ${sqlFilter}
             AND word NOT LIKE '% %'
             AND length(word) >= 5
           ORDER BY CASE WHEN bnc > 0 THEN bnc ELSE 999999 END ASC
           LIMIT ?`,
        )
        .all(need + 300) as Array<{ word: string }>;
      const extras: string[] = [];
      for (const r of extraRows) {
        const k = r.word.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        extras.push(k);
        if (extras.length >= need) break;
      }
      for (let i = 0; i < extras.length; i += 150) {
        out.push({
          unit: `${extraUnitName} ${Math.floor(i / 150) + 1}`,
          words: extras.slice(i, i + 150),
        });
      }
    }
    return out;
  };

  const financeUnits = expandDomainBook(
    FINANCE_LAW_UNITS,
    `(translation LIKE '%金融%' OR translation LIKE '%证券%' OR translation LIKE '%投资%' OR translation LIKE '%银行%' OR translation LIKE '%债券%' OR translation LIKE '%税%' OR translation LIKE '%资产%' OR translation LIKE '%财务%' OR translation LIKE '%法律%' OR translation LIKE '%诉讼%' OR translation LIKE '%合同%' OR translation LIKE '%法庭%' OR translation LIKE '%仲裁%' OR translation LIKE '%合规%' OR translation LIKE '%公司%' OR translation LIKE '%经济%')`,
    'Unit · 金融商法拓展',
    1000,
  );

  const biomedUnits = expandDomainBook(
    BIOMED_SCI_UNITS,
    `(translation LIKE '%医学%' OR translation LIKE '%病理%' OR translation LIKE '%临床%' OR translation LIKE '%细胞%' OR translation LIKE '%基因%' OR translation LIKE '%蛋白%' OR translation LIKE '%神经%' OR translation LIKE '%血液%' OR translation LIKE '%免疫%' OR translation LIKE '%细菌%' OR translation LIKE '%病毒%' OR translation LIKE '%物理%' OR translation LIKE '%化学%' OR translation LIKE '%分子%' OR translation LIKE '%原子%' OR translation LIKE '%生物%' OR translation LIKE '%生态%' OR translation LIKE '%解剖%')`,
    'Unit · 生命与自然科学拓展',
    1000,
  );

  const booksSpec = [
    {
      id: 'preset-gre-3000',
      name: 'GRE 3000 镇考核心与逻辑高频词',
      category: 'abroad',
      stageLabel: '留学 · GRE 3000',
      description: '精选近 3,000 个 GRE Verbal 镇考核心词，强化精确语义辨析、同反义逻辑与拉丁希腊词根网络。',
      sortOrder: 170,
      units: greUnits,
    },
    {
      id: 'preset-spoken-idioms',
      name: '地道口语与美剧高频习语 (Idioms)',
      category: 'career',
      stageLabel: '专项 · 口语习语',
      description: '按日常交流、职场推进、决策谈判与情绪人际分类的高频地道习语与美剧原生表达。',
      sortOrder: 180,
      units: SPOKEN_IDIOMS_UNITS,
    },
    {
      id: 'preset-finance-law',
      name: '金融、商业与法律精读核心词',
      category: 'career',
      stageLabel: '专业 · 金融商法',
      description: '覆盖宏观经济、资本市场、财报并购、商事合同与合规诉讼的 1,000 个专业核心词。',
      sortOrder: 190,
      units: financeUnits,
    },
    {
      id: 'preset-biomed-sci',
      name: '生物医学与前沿自然科学核心词',
      category: 'abroad',
      stageLabel: '专业 · 生物医学',
      description: '覆盖临床病理、基因分子、神经药理、物理化学与顶刊科研统计的 1,000 个核心学术词。',
      sortOrder: 200,
      units: biomedUnits,
    },
  ];

  // Identify net-new headwords/idioms not yet in `words`
  const netNewSet = new Set<string>();
  for (const b of booksSpec) {
    for (const u of b.units) {
      for (const w of u.words) {
        const k = w.trim().toLowerCase();
        if (k && !existingSet.has(k)) netNewSet.add(k);
      }
    }
  }
  const netNewList = Array.from(netNewSet).sort();
  const completed = loadJsonlCheckpointMap<NewWordPatch>(cpDir, 'w');
  const pendingNew = netNewList.filter((w) => !completed.has(w));
  console.log(`[m5] 4 new books planned | net-new words/idioms=${netNewList.length}, checkpoint=${completed.size}, pending=${pendingNew.length}`);

  let stoppedOnQuota = false;
  if (!opts?.structureOnly && pendingNew.length > 0) {
    const { lite } = createGeminiClients();
    const batches: string[][] = [];
    for (let i = 0; i < pendingNew.length; i += 35) batches.push(pendingNew.slice(i, i + 35));

    const system = [
      'Senior Oxford English-Chinese lexicographer. Input is JSON array of English words or idiomatic expressions.',
      'For EVERY item output full rich dictionary JSON {"items":[...]} with keys:',
      '- "w": exact lowercase input word/idiom',
      '- "pos": concise POS ("n.", "v.", "adj.", "idiom", "phr.")',
      '- "tr": crisp modern Chinese definition with POS',
      '- "def": concise English definition <=110 chars',
      '- "uk": accurate UK RP /IPA/',
      '- "us": accurate US GenAm /IPA/',
      '- "cefr": B1|B2|C1|C2',
      '- "col": 2 authentic collocations or usage patterns [[phrase,zh],[phrase,zh]]',
      '- "ex": 2 natural bilingual examples [[en,zh],[en,zh]] using the exact word/idiom',
      '- "cf": 1-2 synonyms/antonyms/related phrases [[word,zhDiff<=22c]]',
      '- "un": 1 crisp register/usage tip <=42 chars',
      '- "et": [morphemeFormula, zhMnemonic<=55c] ONLY for single analyzable Latin/Greek/affix words (omit for idioms/phrases)',
      'Strictly valid JSON only, no markdown fences, cover ALL input items.',
    ].join('\n');

    const res = await runWorkerPool(batches, 8, async (batch, wIdx) => {
      const shardPath = path.join(cpDir, `m5-w${String(wIdx).padStart(2, '0')}.jsonl`);
      const expected = new Set(batch);
      const items = await lite.callJsonArray(system, JSON.stringify(batch), { thinkingLevel: 'minimal' });
      const lines: string[] = [];
      for (const raw of items) {
        const w = String(raw.w || '').trim().toLowerCase();
        if (!w || !expected.has(w)) continue;
        const tr = sanitizeStr(raw.tr, 180);
        const def = sanitizeStr(raw.def, 140);
        if (!tr || !def) continue;
        const uk = normalizeIpaStrict(String(raw.uk || ''));
        const us = normalizeIpaStrict(String(raw.us || ''));
        const col: Array<[string, string]> = Array.isArray(raw.col)
          ? raw.col
              .filter((c) => Array.isArray(c) && c[0] && c[1])
              .map((c) => [sanitizeStr(c[0], 55), sanitizeStr(c[1], 40)] as [string, string])
              .slice(0, 3)
          : [];
        const ex: Array<[string, string]> = Array.isArray(raw.ex)
          ? raw.ex
              .filter((e) => Array.isArray(e) && e[0] && e[1] && exampleContainsTargetWord(w, String(e[0])))
              .map((e) => [sanitizeStr(e[0], 170), sanitizeStr(e[1], 130)] as [string, string])
              .slice(0, 2)
          : [];
        const cf: Array<[string, string]> = Array.isArray(raw.cf)
          ? raw.cf
              .filter((c) => Array.isArray(c) && c[0] && c[1])
              .map((c) => [sanitizeStr(c[0], 40).toLowerCase(), sanitizeStr(c[1], 36)] as [string, string])
              .slice(0, 2)
          : [];
        let et: [string, string] | undefined;
        if (Array.isArray(raw.et) && raw.et[0] && raw.et[1] && isMorphologicallyAnalyzable(w, tr)) {
          const sum = sanitizeStr(raw.et[0], 100);
          const mn = sanitizeStr(raw.et[1], 100);
          if (isValidRootAffixPatch(w, sum, mn)) et = [sum, mn];
        }
        const rec: NewWordPatch = {
          w,
          pos: sanitizeStr(raw.pos, 16) || (w.includes(' ') ? 'idiom' : 'n.'),
          tr,
          def,
          uk: uk || us,
          us: us || uk,
          cefr: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(String(raw.cefr || '').toUpperCase())
            ? String(raw.cefr).toUpperCase()
            : 'C1',
          col,
          ex,
          cf,
          un: sanitizeStr(raw.un, 60),
          ...(et ? { et } : {}),
        };
        lines.push(JSON.stringify(rec));
        completed.set(w, rec);
      }
      if (lines.length > 0) fs.appendFileSync(shardPath, `${lines.join('\n')}\n`, 'utf-8');
    });
    if (res.stoppedOnDailyQuota) stoppedOnQuota = true;
  }

  // Only register the 4 new books once ALL net-new headwords have genuine translations (zero empty/stub words!)
  const allNewPatches = loadJsonlCheckpointMap<NewWordPatch>(cpDir, 'w');
  const stillMissing = netNewList.filter((w) => !allNewPatches.has(w));
  let booksInserted = 0;

  if (!opts?.structureOnly && stillMissing.length === 0) {
    const now = Date.now();
    const insWord = db.prepare(
      `INSERT OR IGNORE INTO words (
        word, sw, phonetic, phonetic_uk, phonetic_us, definition, translation, pos,
        collins, oxford, tag, cefr, bnc, frq, exchange,
        etymology_summary, etymology_mnemonic, cognates_json, examples_json,
        collocations_json, exam_senses_json, confusables_json, usage_note, source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 0, 0, '', ?, ?, '[]', ?, ?, '[]', ?, ?, 'curated-v5', ?)`,
    );
    const insBook = db.prepare(
      `INSERT INTO wordbooks (id, name, category, stage_label, description, source_ref, is_preset, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'curated-v5', 1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         category = excluded.category,
         stage_label = excluded.stage_label,
         description = excluded.description,
         sort_order = excluded.sort_order,
         updated_at = excluded.updated_at`,
    );
    const delMap = db.prepare('DELETE FROM wordbook_words WHERE book_id = ?');
    const insMap = db.prepare(
      `INSERT OR IGNORE INTO wordbook_words (book_id, word, order_index, chapter, added_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    );

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [w, p] of allNewPatches.entries()) {
        insWord.run(
          w,
          stripKey(w),
          p.us || p.uk,
          p.uk,
          p.us,
          p.def,
          p.tr,
          p.pos,
          w.includes(' ') ? 'idiom' : 'gre',
          p.cefr,
          p.et?.[0] || '',
          p.et?.[1] || '',
          JSON.stringify(p.ex.map(([en, zh]) => ({ en, zh }))),
          JSON.stringify(p.col.map(([phrase, zh]) => ({ phrase, zh }))),
          JSON.stringify((p.cf || []).map(([word, diff]) => ({ word, diff }))),
          p.un || '',
          now,
        );
      }

      for (const b of booksSpec) {
        insBook.run(b.id, b.name, b.category, b.stageLabel, b.description, b.sortOrder, now, now);
        delMap.run(b.id);
        let orderIdx = 1;
        for (const u of b.units) {
          for (const rawW of u.words) {
            const w = rawW.trim().toLowerCase();
            if (!w) continue;
            insMap.run(b.id, w, orderIdx++, u.unit, now, now);
          }
        }
        booksInserted++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const report = [
    '# Milestone 5 Acceptance Report — 4 New Specialized Wordbooks (16 -> 20 Books)',
    '',
    `- Elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`,
    `- Status: ${booksInserted === 4 ? 'COMPLETED (20 preset wordbooks live)' : `PAUSED_ON_DAILY_QUOTA (netNewPending=${stillMissing.length})`}`,
    `- Net-new headwords/idioms enriched: ${allNewPatches.size} / ${netNewList.length}`,
    `- Planned book sizes: GRE 3000=${greAll.length}, Spoken Idioms=${SPOKEN_IDIOMS_UNITS.reduce((a, u) => a + u.words.length, 0)}, Finance/Law=${financeUnits.reduce((a, u) => a + u.words.length, 0)}, Biomed/Sci=${biomedUnits.reduce((a, u) => a + u.words.length, 0)}`,
  ].join('\n');

  writeMarkdownReport('m5-report.md', report);
  logQaAudit(db, MILESTONE, existingSet.size + allNewPatches.size, booksInserted === 4 ? 1 : 0, allNewPatches.size, {
    booksInserted,
    netNewPending: stillMissing.length,
  });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();

  updateLedger(MILESTONE, {
    status: booksInserted === 4 ? 'done' : 'paused_quota',
    booksInserted,
    netNewPending: stillMissing.length,
  });

  return { completedAll: booksInserted === 4 && !stoppedOnQuota, netNewPending: stillMissing.length };
}

if (process.argv[1] && process.argv[1].endsWith('m5-wordbooks-v5.ts')) {
  const structureOnly = process.argv.includes('--structure-only');
  runM5({ structureOnly })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[m5] Fatal:', err);
      process.exit(1);
    });
}
