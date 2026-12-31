/**
 * Lumina Translate — Stage 2 Multi-Worker Resumable Dictionary Enrichment Pipeline (Paced Dual-Model Pool)
 *
 * Uses @google/genai `ai.interactions.create` across TWO independent Flash-Lite models
 * (`gemini-3.5-flash-lite` + `gemini-3.1-flash-lite`), each strictly paced at ~13.6 RPM
 * (4,400 ms dispatch interval) so Free-Tier 15 RPM limits are never tripped while keeping
 * up to 16 requests concurrently in flight (~2,200–2,500 words/minute).
 *
 * Non-destructive & 100% resumable: writes disjoint JSONL shard files under `work/dict-enrichment/`.
 *
 * Usage:
 *   npx tsx scripts/enrich-dict-workers.ts --tier=all --time-limit-sec=240
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GoogleGenAI } from '@google/genai';

const DB_PATH = path.resolve(process.cwd(), 'data', 'lumina-ecdict.sqlite');
const OUT_DIR = path.resolve(process.cwd(), 'work', 'dict-enrichment');
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] as const;

interface TargetWordRow {
  word: string;
  tier: 'stubs' | 'tier1' | 'tier2';
  needsDef: boolean;
  needsIpa: boolean;
  needsExample: boolean;
  needsEtym: boolean;
  isExamSenseTarget: boolean;
}

class PacedModelSlot {
  readonly model: string;
  private nextAllowedAt = 0;
  private readonly minIntervalMs: number;
  private queue: Promise<void> = Promise.resolve();

  constructor(model: string, minIntervalMs: number) {
    this.model = model;
    this.minIntervalMs = minIntervalMs;
  }

  async acquire(): Promise<void> {
    let release!: () => void;
    const prev = this.queue;
    this.queue = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    const now = Date.now();
    const wait = Math.max(0, this.nextAllowedAt - now);
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
    this.nextAllowedAt = Date.now() + this.minIntervalMs;
    release();
  }

  penalize(extraMs: number): void {
    this.nextAllowedAt = Math.max(this.nextAllowedAt, Date.now() + extraMs);
  }
}

function parseArgs() {
  const args = process.argv.slice(2);
  let tier: 'stubs' | 'tier1' | 'tier2' | 'all' = 'all';
  let timeLimitSec = 240;
  let maxBatches = 0;
  for (const a of args) {
    if (a.startsWith('--tier=')) {
      const v = a.slice(7);
      if (v === 'stubs' || v === 'tier1' || v === 'tier2' || v === 'all') tier = v;
    } else if (a.startsWith('--time-limit-sec=')) {
      timeLimitSec = Math.max(0, Number(a.slice(17)) || 240);
    } else if (a.startsWith('--max-batches=')) {
      maxBatches = Math.max(0, Number(a.slice(14)) || 0);
    }
  }
  return { tier, timeLimitSec, maxBatches };
}

function loadCompletedWords(): Set<string> {
  const done = new Set<string>();
  if (!fs.existsSync(OUT_DIR)) return done;
  for (const name of fs.readdirSync(OUT_DIR)) {
    if (!name.endsWith('.jsonl')) continue;
    const raw = fs.readFileSync(path.join(OUT_DIR, name), 'utf-8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed) as { w?: string };
        if (obj?.w) done.add(String(obj.w).toLowerCase());
      } catch {
        // ignore partial trailing line
      }
    }
  }
  return done;
}

function buildTargetQueue(tierFilter: 'stubs' | 'tier1' | 'tier2' | 'all', completed: Set<string>): TargetWordRow[] {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });

  const tier1Books = new Set([
    'preset-phrasal-exam',
    'preset-awl',
    'preset-ai-tech',
    'preset-journalism',
    'preset-oxford5000',
  ]);

  const bookMap = new Map<string, Set<string>>();
  const bwRows = db
    .prepare(
      `SELECT bw.word, bw.book_id
       FROM wordbook_words bw
       INNER JOIN wordbooks b ON b.id = bw.book_id
       WHERE b.is_preset = 1`,
    )
    .all() as Array<{ word: string; book_id: string }>;
  for (const r of bwRows) {
    const w = r.word.toLowerCase();
    let s = bookMap.get(w);
    if (!s) {
      s = new Set();
      bookMap.set(w, s);
    }
    s.add(r.book_id);
  }

  const rows = db
    .prepare(
      `SELECT w.word, w.phonetic_uk, w.phonetic_us, w.translation, w.definition,
              w.etymology_summary, w.examples_json, w.collocations_json, w.source, w.bnc
       FROM words w
       WHERE w.word IN (
         SELECT DISTINCT bw.word
         FROM wordbook_words bw
         INNER JOIN wordbooks b ON b.id = bw.book_id
         WHERE b.is_preset = 1
       )
       ORDER BY
         CASE WHEN w.source = 'curated-v4-stub' THEN 0 ELSE 1 END ASC,
         CASE WHEN w.bnc > 0 THEN w.bnc ELSE 999999 END ASC,
         w.word ASC`,
    )
    .all() as Array<{
    word: string;
    phonetic_uk: string;
    phonetic_us: string;
    translation: string;
    definition: string;
    etymology_summary: string;
    examples_json: string;
    collocations_json: string;
    source: string;
    bnc: number;
  }>;
  db.close();

  const out: TargetWordRow[] = [];
  for (const r of rows) {
    const w = r.word.toLowerCase();
    if (completed.has(w)) continue;
    const hasCol = Boolean(r.collocations_json && r.collocations_json !== '[]');
    const hasEx = Boolean(r.examples_json && r.examples_json !== '[]');
    const isStub = r.source === 'curated-v4-stub' || !r.translation;
    if (!isStub && hasCol && hasEx) continue;

    const books = bookMap.get(w) || new Set<string>();
    let tier: 'stubs' | 'tier1' | 'tier2' = 'tier2';
    if (isStub) {
      tier = 'stubs';
    } else {
      for (const b of books) {
        if (tier1Books.has(b)) {
          tier = 'tier1';
          break;
        }
      }
      if (tier === 'tier2' && r.bnc > 0 && r.bnc <= 5500) {
        tier = 'tier1';
      }
    }

    if (tierFilter !== 'all' && tier !== tierFilter) continue;

    out.push({
      word: w,
      tier,
      needsDef: isStub,
      needsIpa: !r.phonetic_uk || !r.phonetic_us,
      needsExample: !hasEx,
      needsEtym: !r.etymology_summary && !/\s|-/.test(w) && w.length >= 6 && tier === 'tier1',
      isExamSenseTarget: books.has('preset-phrasal-exam'),
    });
  }

  const rank = { stubs: 0, tier1: 1, tier2: 2 };
  out.sort((a, b) => rank[a.tier] - rank[b.tier]);
  return out;
}

function buildPrompt(tier: 'stubs' | 'tier1' | 'tier2', batch: TargetWordRow[]): { system: string; input: string } {
  if (tier === 'stubs') {
    return {
      system: [
        'Expert English-Chinese technical lexicographer. For EVERY word in input array, output JSON {"items":[...]}.',
        'Keys per item: w (exact lowercase word), pos ("n."/"v."/"adj."), tr (zh with pos), def (en <=100c), uk (/IPA/), us (/IPA/), cefr (A1-C2), col ([[phrase,zh],[phrase,zh]]), ex ([[en,zh],[en,zh]] containing word), cf ([[word,zhDiff<=16c]]), un (zh tip <=36c).',
        'Strictly valid JSON only, no markdown fences.',
      ].join('\n'),
      input: JSON.stringify(batch.map((b) => b.word)),
    };
  }

  if (tier === 'tier1') {
    const compactInput = batch.map((b) => {
      const flags = [
        b.needsIpa ? 'i' : '',
        b.needsEtym ? 'e' : '',
        b.isExamSenseTarget ? 's' : '',
      ]
        .filter(Boolean)
        .join('');
      return flags ? `${b.word}|${flags}` : b.word;
    });
    return {
      system: [
        'Expert English-Chinese lexicographer. Input is array of words (optional "|flags": i=need uk/us IPA, e=need genuine Latin/Greek etymology, s=check secondary exam sense 熟词僻义).',
        'For EVERY word output one object in JSON {"items":[...]} with concise keys:',
        '- w: exact lowercase word (strip any |flags)',
        '- cefr: A1|A2|B1|B2|C1|C2',
        '- col: 2-3 high-frequency collocations [[phrase,zh],...]',
        '- ex: 1 natural modern bilingual example [[en,zh]] containing the word',
        '- uk, us: /IPA/ ONLY if flag i is present',
        '- es: [[pos,zhMeaning,shortEn,shortZh]] ONLY if flag s is present or word has a famous non-obvious secondary exam meaning (otherwise omit)',
        '- cf: 1-2 genuine confusables/near-synonyms [[word,zhDiff<=16c]] (omit if none)',
        '- un: 1 crisp Chinese usage/register tip <=35 chars',
        '- et: [morphemeSplit, zhMnemonic<=34c] ONLY if flag e is present AND word has true Latin/Greek morphemes (never invent folk etymology)',
        'Strictly valid JSON only, no markdown fences, cover ALL input words.',
      ].join('\n'),
      input: JSON.stringify(compactInput),
    };
  }

  const compactInput = batch.map((b) => (b.needsIpa ? `${b.word}|i` : b.word));
  return {
    system: [
      'Expert English-Chinese lexicographer. For EVERY word in input array (strip optional "|i" flag; if "|i" present include uk & us /IPA/), output compact JSON {"items":[...]}.',
      'Keys per item:',
      '- w: exact lowercase word',
      '- col: 2 authentic collocations [[phrase,zh],[phrase,zh]]',
      '- ex: 1 concise natural bilingual example [[en,zh]] containing the word',
      '- cf: 0-1 near-synonym/confusable [[word,zhDiff<=14c]] (omit if none)',
      '- un: 1 brief Chinese usage/register tip <=28 chars (omit if trivial)',
      '- es: [[pos,zhMeaning,shortEn,shortZh]] ONLY if famous exam secondary sense (otherwise omit)',
      'Strictly valid JSON only, no markdown fences, cover ALL input words.',
    ].join('\n'),
    input: JSON.stringify(compactInput),
  };
}

function parseLlmJsonItems(rawText: string): Array<Record<string, unknown>> {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return [];
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    if (Array.isArray(parsed)) return parsed as Array<Record<string, unknown>>;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.items)) return obj.items as Array<Record<string, unknown>>;
      for (const v of Object.values(obj)) {
        if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'object') {
          return v as Array<Record<string, unknown>>;
        }
      }
    }
  } catch {
    // Salvage partial/truncated JSON array or object cleanly
    const objStart = cleaned.indexOf('{');
    const objEnd = cleaned.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      try {
        const parsed = JSON.parse(cleaned.slice(objStart, objEnd + 1)) as { items?: unknown[] };
        if (Array.isArray(parsed?.items)) return parsed.items as Array<Record<string, unknown>>;
      } catch {
        // Fallback: extract individual JSON objects with regex for truncated responses
        const recovered: Array<Record<string, unknown>> = [];
        const re = /\{"w"\s*:\s*"[^"]+"[\s\S]*?\}(?=\s*,|\s*\])/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(cleaned)) !== null) {
          try {
            recovered.push(JSON.parse(m[0]) as Record<string, unknown>);
          } catch {
            // skip malformed piece
          }
        }
        if (recovered.length > 0) return recovered;
      }
    }
  }
  return [];
}

async function callBatchWithSlot(
  ai: GoogleGenAI,
  slot: PacedModelSlot,
  tier: 'stubs' | 'tier1' | 'tier2',
  batch: TargetWordRow[],
): Promise<Array<Record<string, unknown>>> {
  const { system, input } = buildPrompt(tier, batch);
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await slot.acquire();
    try {
      const resp = await ai.interactions.create({
        model: slot.model,
        store: false,
        system_instruction: system,
        input,
        generation_config: {
          thinking_level: 'minimal',
        } as Record<string, unknown>,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
        } as Record<string, unknown>,
      });
      const text = (resp as unknown as { output_text?: string }).output_text || '';
      const items = parseLlmJsonItems(text);
      if (items.length > 0) return items;
      throw new Error(`Empty/unparseable JSON items (len=${text.length})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('429')) {
        slot.penalize(12_000);
      } else if (msg.includes('503')) {
        slot.penalize(6_000);
      }
      if (attempt === maxAttempts) {
        console.warn(`[enrich:${slot.model}] Failed batch (size=${batch.length}): ${msg.slice(0, 120)}`);
        return [];
      }
    }
  }
  return [];
}

async function main() {
  if (!process.env.GEMINI_API_KEY) {
    console.error('[enrich] GEMINI_API_KEY is required');
    process.exit(1);
  }
  const { tier, timeLimitSec, maxBatches } = parseArgs();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const completed = loadCompletedWords();
  const targets = buildTargetQueue(tier, completed);
  console.log(
    `[enrich] Completed so far: ${completed.size} words. Remaining for tier="${tier}": ${targets.length} words (timeLimit=${timeLimitSec}s).`,
  );
  if (targets.length === 0) {
    console.log('[enrich] All target words already enriched!');
    return;
  }

  const batches: Array<{ tier: 'stubs' | 'tier1' | 'tier2'; items: TargetWordRow[] }> = [];
  for (const t of ['stubs', 'tier1', 'tier2'] as const) {
    const sub = targets.filter((x) => x.tier === t);
    const bSize = t === 'stubs' ? 25 : t === 'tier1' ? 75 : 95;
    for (let i = 0; i < sub.length; i += bSize) {
      batches.push({ tier: t, items: sub.slice(i, i + bSize) });
    }
  }

  const activeBatches = maxBatches > 0 ? batches.slice(0, maxBatches) : batches;
  console.log(`[enrich] Queued ${activeBatches.length} batches across ${MODELS.length} paced Flash-Lite models.`);

  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  // 4,400 ms per model -> 13.6 RPM per model (strictly below 15 RPM Free Tier cap)
  const slots = MODELS.map((m) => new PacedModelSlot(m, 4400));
  const workersPerModel = 6; // 12 concurrent in-flight promises total

  let nextIdx = 0;
  let batchesDone = 0;
  let wordsWritten = 0;
  let wordsMissed = 0;
  const startedAt = Date.now();
  const deadlineMs = timeLimitSec > 0 ? startedAt + timeLimitSec * 1000 : Number.MAX_SAFE_INTEGER;

  const workerFn = async (slot: PacedModelSlot, workerNum: number) => {
    const shardPath = path.join(OUT_DIR, `shard-p-${String(workerNum).padStart(2, '0')}.jsonl`);
    while (Date.now() < deadlineMs) {
      const idx = nextIdx++;
      if (idx >= activeBatches.length) break;
      const job = activeBatches[idx];
      const expectedSet = new Set(job.items.map((x) => x.word.toLowerCase()));
      const resultItems = await callBatchWithSlot(ai, slot, job.tier, job.items);
      const lines: string[] = [];
      const seenInBatch = new Set<string>();
      for (const item of resultItems) {
        const w = String(item?.w || '')
          .trim()
          .toLowerCase()
          .replace(/\|[a-z]+$/i, '');
        if (!w || !expectedSet.has(w) || seenInBatch.has(w)) continue;
        seenInBatch.add(w);
        lines.push(JSON.stringify({ ...item, w, _tier: job.tier }));
      }
      if (lines.length > 0) {
        fs.appendFileSync(shardPath, `${lines.join('\n')}\n`, 'utf-8');
        wordsWritten += lines.length;
      }
      wordsMissed += job.items.length - lines.length;
      batchesDone++;

      if (batchesDone % 6 === 0 || batchesDone === activeBatches.length) {
        const elapsedSec = Math.max(1, (Date.now() - startedAt) / 1000);
        const wps = (wordsWritten / elapsedSec).toFixed(1);
        const remBatches = Math.max(0, activeBatches.length - batchesDone);
        console.log(
          `[enrich] ${batchesDone}/${activeBatches.length} | written=${wordsWritten} | missed=${wordsMissed} | ${wps} w/s | remBatches=${remBatches}`,
        );
      }
    }
  };

  const workers: Promise<void>[] = [];
  let wIdx = 0;
  for (const slot of slots) {
    for (let k = 0; k < workersPerModel; k++) {
      workers.push(workerFn(slot, wIdx++));
    }
  }
  await Promise.all(workers);

  const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const totalCompletedNow = loadCompletedWords().size;
  console.log(
    `[enrich] Wave finished in ${totalSec}s! WaveWritten=${wordsWritten}, WaveMissed=${wordsMissed}, TotalUniqueCompleted=${totalCompletedNow}/${completed.size + targets.length}`,
  );
}

main().catch((err) => {
  console.error('[enrich] Fatal error:', err);
  process.exit(1);
});
