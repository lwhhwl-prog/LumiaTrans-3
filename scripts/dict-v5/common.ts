/**
 * Lumina Translate — Shared Infrastructure for 15-Hour Dictionary Iteration (v5 / 6 Checkpointed Milestones)
 *
 * Provides:
 * - Resumable JSONL checkpoints & milestone state ledger (`work/dict-v5-iter/`)
 * - Pre-merge SQLite WAL checkpoint + snapshot backup (`work/dict-v5-iter/backups/`)
 * - Sidecar SQLite index tables (`root_families`, `affix_catalog`, `synonym_clusters`, `qa_audit_log`)
 * - Paced Dual-Model Gemini Worker Pool (`gemini-3.5-flash-lite` + `gemini-helium`) via `ai.interactions.create`
 * - Shared IPA normalization, noise-cleaning, and morphological validation helpers
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GoogleGenAI } from '@google/genai';

export const ROOT_DIR = process.cwd();
export const DB_PATH = path.resolve(ROOT_DIR, 'data', 'lumina-ecdict.sqlite');
export const WORK_DIR = path.resolve(ROOT_DIR, 'work', 'dict-v5-iter');
export const BACKUP_DIR = path.join(WORK_DIR, 'backups');
export const CHECKPOINT_DIR = path.join(WORK_DIR, 'checkpoints');
export const REPORT_DIR = path.join(WORK_DIR, 'reports');
export const LEDGER_PATH = path.join(WORK_DIR, 'ledger.json');

export type ValidGeminiModel = 'gemini-3.5-flash-lite' | 'gemini-helium';

export function ensureWorkDirs(milestone?: string): string {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  fs.mkdirSync(CHECKPOINT_DIR, { recursive: true });
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  if (milestone) {
    const dir = path.join(CHECKPOINT_DIR, milestone);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  return CHECKPOINT_DIR;
}

export function updateLedger(milestone: string, data: Record<string, unknown>): void {
  ensureWorkDirs();
  let ledger: Record<string, unknown> = {};
  if (fs.existsSync(LEDGER_PATH)) {
    try {
      ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf-8')) as Record<string, unknown>;
    } catch {
      ledger = {};
    }
  }
  ledger[milestone] = {
    ...(typeof ledger[milestone] === 'object' && ledger[milestone] ? (ledger[milestone] as Record<string, unknown>) : {}),
    ...data,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2), 'utf-8');
}

export function snapshotSqlite(label: string): string {
  ensureWorkDirs();
  const dest = path.join(BACKUP_DIR, `pre-${label}.sqlite`);
  if (!fs.existsSync(dest)) {
    const db = new DatabaseSync(DB_PATH);
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore if not in WAL mode
    } finally {
      db.close();
    }
    fs.copyFileSync(DB_PATH, dest);
    console.log(`[v5] Snapshot saved -> ${path.relative(ROOT_DIR, dest)}`);
  }
  return dest;
}

export function ensureSidecarTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS root_families (
      root_key TEXT PRIMARY KEY,
      variants TEXT NOT NULL DEFAULT '',
      origin TEXT NOT NULL DEFAULT 'Latin',
      meaning_zh TEXT NOT NULL DEFAULT '',
      meaning_en TEXT NOT NULL DEFAULT '',
      member_count INTEGER NOT NULL DEFAULT 0,
      sample_words_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS affix_catalog (
      affix TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      meaning_zh TEXT NOT NULL DEFAULT '',
      pos_effect TEXT NOT NULL DEFAULT '',
      examples_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS synonym_clusters (
      cluster_id TEXT PRIMARY KEY,
      core_concept TEXT NOT NULL,
      axis_zh TEXT NOT NULL DEFAULT '',
      members_json TEXT NOT NULL DEFAULT '[]',
      antonyms_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS qa_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      milestone TEXT NOT NULL,
      total_words INTEGER NOT NULL,
      passed_gates INTEGER NOT NULL,
      repaired_count INTEGER NOT NULL DEFAULT 0,
      metrics_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
  `);
}

export function logQaAudit(
  db: DatabaseSync,
  milestone: string,
  totalWords: number,
  passedGates: number,
  repairedCount: number,
  metrics: Record<string, unknown>,
): void {
  ensureSidecarTables(db);
  db.prepare(
    `INSERT INTO qa_audit_log (milestone, total_words, passed_gates, repaired_count, metrics_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(milestone, totalWords, passedGates, repairedCount, JSON.stringify(metrics), Date.now());
}

export function loadJsonlCheckpointMap<T extends object>(
  dir: string,
  keyField = 'w',
): Map<string, T> {
  const map = new Map<string, T>();
  if (!fs.existsSync(dir)) return map;
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.jsonl')) continue;
    const raw = fs.readFileSync(path.join(dir, name), 'utf-8');
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try {
        const obj = JSON.parse(t) as Record<string, unknown>;
        const k = String(obj?.[keyField] || '').trim().toLowerCase();
        if (k) map.set(k, obj as unknown as T);
      } catch {
        // skip truncated trailing line
      }
    }
  }
  return map;
}

export function parseLlmJsonArray(rawText: string, arrayKey = 'items'): Array<Record<string, unknown>> {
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
      if (Array.isArray(obj[arrayKey])) return obj[arrayKey] as Array<Record<string, unknown>>;
      for (const v of Object.values(obj)) {
        if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'object') {
          return v as Array<Record<string, unknown>>;
        }
      }
    }
  } catch {
    const objStart = cleaned.indexOf('{');
    const objEnd = cleaned.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      try {
        const parsed = JSON.parse(cleaned.slice(objStart, objEnd + 1)) as Record<string, unknown>;
        if (Array.isArray(parsed[arrayKey])) return parsed[arrayKey] as Array<Record<string, unknown>>;
      } catch {
        // Salvage complete individual JSON objects from truncated JSON arrays using string-aware brace scanning
        const recovered: Array<Record<string, unknown>> = [];
        let depth = 0;
        let inStr = false;
        let esc = false;
        let itemStart = -1;
        const arrStart = cleaned.indexOf('[');
        const scanFrom = arrStart >= 0 ? arrStart + 1 : objStart + 1;
        for (let i = scanFrom; i < cleaned.length; i++) {
          const ch = cleaned[i];
          if (inStr) {
            if (esc) {
              esc = false;
            } else if (ch === '\\') {
              esc = true;
            } else if (ch === '"') {
              inStr = false;
            }
            continue;
          }
          if (ch === '"') {
            inStr = true;
          } else if (ch === '{') {
            if (depth === 0) itemStart = i;
            depth++;
          } else if (ch === '}') {
            depth--;
            if (depth === 0 && itemStart >= 0) {
              const slice = cleaned.slice(itemStart, i + 1);
              itemStart = -1;
              try {
                const item = JSON.parse(slice) as Record<string, unknown>;
                if (item && typeof item === 'object' && !Array.isArray(item)) recovered.push(item);
              } catch {
                // skip malformed individual object
              }
            }
          }
        }
        if (recovered.length > 0) return recovered;
      }
    }
  }
  return [];
}

export class DailyQuotaExhaustedError extends Error {
  readonly model: string;
  readonly retryHint: string;
  constructor(model: string, retryHint: string, rawMsg: string) {
    super(`Daily quota exhausted for ${model} (${retryHint}): ${rawMsg.slice(0, 160)}`);
    this.name = 'DailyQuotaExhaustedError';
    this.model = model;
    this.retryHint = retryHint;
  }
}

export class PacedModelClient {
  readonly model: ValidGeminiModel;
  private readonly ai: GoogleGenAI;
  private nextAllowedAt = 0;
  private minIntervalMs: number;
  private readonly baseIntervalMs: number;
  private queue: Promise<void> = Promise.resolve();
  private successStreak = 0;
  dailyExhausted = false;
  dailyExhaustedHint = '';
  calls = 0;
  errors = 0;
  rateLimits = 0;

  constructor(ai: GoogleGenAI, model: ValidGeminiModel, baseIntervalMs: number) {
    this.ai = ai;
    this.model = model;
    this.baseIntervalMs = baseIntervalMs;
    this.minIntervalMs = baseIntervalMs;
  }

  private async acquire(): Promise<void> {
    if (this.dailyExhausted) {
      throw new DailyQuotaExhaustedError(this.model, this.dailyExhaustedHint, 'Daily RPD already exhausted');
    }
    let release!: () => void;
    const prev = this.queue;
    this.queue = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    if (this.dailyExhausted) {
      release();
      throw new DailyQuotaExhaustedError(this.model, this.dailyExhaustedHint, 'Daily RPD already exhausted');
    }
    const wait = Math.max(0, this.nextAllowedAt - Date.now());
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
    this.nextAllowedAt = Date.now() + this.minIntervalMs;
    release();
  }

  private onRateLimit(extraMs: number): void {
    this.rateLimits++;
    this.successStreak = 0;
    this.minIntervalMs = Math.min(6000, Math.round(this.minIntervalMs * 1.45) + 400);
    this.nextAllowedAt = Math.max(this.nextAllowedAt, Date.now() + extraMs);
  }

  private onSuccess(): void {
    this.successStreak++;
    if (this.successStreak >= 12 && this.minIntervalMs > this.baseIntervalMs) {
      this.minIntervalMs = Math.max(this.baseIntervalMs, Math.round(this.minIntervalMs * 0.85));
      this.successStreak = 0;
    }
  }

  async callJsonArray(
    systemInstruction: string,
    input: string,
    opts?: {
      thinkingLevel?: 'minimal' | 'low' | 'medium';
      arrayKey?: string;
      maxAttempts?: number;
      timeoutMs?: number;
    },
  ): Promise<Array<Record<string, unknown>>> {
    const maxAttempts = opts?.maxAttempts ?? 3;
    const arrayKey = opts?.arrayKey ?? 'items';
    const thinkingLevel = opts?.thinkingLevel ?? 'minimal';
    const timeoutMs = opts?.timeoutMs ?? 70_000;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await this.acquire();
      this.calls++;
      try {
        const req = this.ai.interactions.create({
          model: this.model,
          store: false,
          system_instruction: systemInstruction,
          input,
          generation_config: {
            thinking_level: thinkingLevel,
          } as Record<string, unknown>,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
          } as Record<string, unknown>,
        });
        const resp = await Promise.race([
          req,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs),
          ),
        ]);
        const text = (resp as unknown as { output_text?: string }).output_text || '';
        const items = parseLlmJsonArray(text, arrayKey);
        if (items.length > 0) {
          this.onSuccess();
          return items;
        }
        throw new Error(`Empty JSON array (len=${text.length})`);
      } catch (err) {
        if (err instanceof DailyQuotaExhaustedError) throw err;
        this.errors++;
        const msg = err instanceof Error ? err.message : String(err);
        if (/requests per day|GenerateRequestsPerDay/i.test(msg)) {
          const hintMatch = msg.match(/retry in\s+([0-9hms]+)/i);
          this.dailyExhausted = true;
          this.dailyExhaustedHint = hintMatch ? `retry in ${hintMatch[1]}` : 'daily limit reached';
          throw new DailyQuotaExhaustedError(this.model, this.dailyExhaustedHint, msg);
        }
        if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
          this.onRateLimit(10_000 + attempt * 4_000);
        } else if (msg.includes('503') || msg.includes('500') || msg.includes('Timeout')) {
          this.nextAllowedAt = Math.max(this.nextAllowedAt, Date.now() + 4_000 * attempt);
        }
        if (attempt === maxAttempts) {
          console.warn(`[${this.model}] Batch failed after ${maxAttempts} attempts: ${msg.slice(0, 120)}`);
          return [];
        }
      }
    }
    return [];
  }
}

export function parseTimeBudgetMs(defaultSec = 0): number {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--time-budget=')) {
      const sec = Number(arg.slice(14));
      if (Number.isFinite(sec) && sec > 0) return Date.now() + sec * 1000;
    }
  }
  return defaultSec > 0 ? Date.now() + defaultSec * 1000 : 0;
}

export function createGeminiClients(): {
  ai: GoogleGenAI;
  lite: PacedModelClient;
  helium: PacedModelClient;
} {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is required in environment');
  }
  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return {
    ai,
    lite: new PacedModelClient(ai, 'gemini-3.5-flash-lite', 2200),
    helium: new PacedModelClient(ai, 'gemini-helium', 3000),
  };
}

export async function runWorkerPool<T>(
  jobs: T[],
  concurrency: number,
  handler: (job: T, workerIdx: number, jobIdx: number) => Promise<void>,
  deadlineMs = 0,
): Promise<{ stoppedOnDailyQuota: boolean; stoppedOnTimeBudget: boolean; quotaError?: DailyQuotaExhaustedError }> {
  let cursor = 0;
  let stoppedOnDailyQuota = false;
  let stoppedOnTimeBudget = false;
  let quotaError: DailyQuotaExhaustedError | undefined;
  const count = Math.min(concurrency, Math.max(1, jobs.length));
  const workers: Promise<void>[] = [];
  for (let w = 0; w < count; w++) {
    workers.push(
      (async () => {
        while (!stoppedOnDailyQuota && !stoppedOnTimeBudget) {
          if (deadlineMs > 0 && Date.now() >= deadlineMs) {
            stoppedOnTimeBudget = true;
            break;
          }
          const idx = cursor++;
          if (idx >= jobs.length) break;
          try {
            await handler(jobs[idx], w, idx);
          } catch (err) {
            if (err instanceof DailyQuotaExhaustedError) {
              stoppedOnDailyQuota = true;
              quotaError = err;
              break;
            }
            throw err;
          }
        }
      })(),
    );
  }
  await Promise.all(workers);
  return { stoppedOnDailyQuota, stoppedOnTimeBudget, quotaError };
}

export function normalizeIpaStrict(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.replace(/<[^>]+>/g, '').split(/[;,|]/)[0]?.trim() || '';
  s = s.replace(/^\/+|\/+$/g, '').replace(/^\[+|\]+$/g, '').trim();
  if (!s || s.length > 64) return '';
  if (/[\u4e00-\u9fff]/.test(s)) return '';
  s = s
    .replace(/[\uE000-\uF8FF]/g, '')
    .replace(/ә/g, 'ə')
    .replace(/є/g, 'ɛ')
    .replace(/ε/g, 'ɛ')
    .replace(/α/g, 'ɑ')
    .replace(/ʧ/g, 'tʃ')
    .replace(/ʤ/g, 'dʒ')
    .replace(/ɳ/g, 'ŋ')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/`/g, 'ˈ')
    .replace(/\^/g, 'ɡ')
    .replace(/:/g, 'ː')
    .replace(/'/g, 'ˈ')
    .replace(/,/g, 'ˌ')
    .replace(/g/g, 'ɡ')
    .replace(/ɛː/g, 'ɜː')
    .replace(/əː/g, 'ɜː')
    .replace(/ː{2,}/g, 'ː')
    .replace(/^\.+/, 'ˌ')
    .replace(/\.{2,}/g, '.')
    .replace(/\.+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.length < 1) return '';
  return `/${s}/`;
}

export function sanitizeStr(v: unknown, maxLen: number): string {
  if (typeof v !== 'string') return '';
  return v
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
  be: ['was', 'were', 'been', 'is', 'are', 'am'],
  bite: ['bit', 'bitten'],
  cut: ['cut', 'cutting'],
  hit: ['hit', 'hitting'],
  let: ['let', 'letting'],
  put: ['put', 'putting'],
  set: ['set', 'setting'],
  burn: ['burnt', 'burned'],
  buy: ['bought'],
  sell: ['sold'],
  tell: ['told'],
  think: ['thought'],
  feel: ['felt'],
  lose: ['lost'],
  win: ['won'],
  meet: ['met'],
  sit: ['sat'],
  spend: ['spent'],
  send: ['sent'],
  lend: ['lent'],
  bend: ['bent'],
  blow: ['blew', 'blown'],
  grow: ['grew', 'grown'],
  know: ['knew', 'known'],
  show: ['showed', 'shown'],
  fly: ['flew', 'flown'],
  drive: ['drove', 'driven'],
  ride: ['rode', 'ridden'],
  rise: ['rose', 'risen'],
  choose: ['chose', 'chosen'],
  freeze: ['froze', 'frozen'],
  steal: ['stole', 'stolen'],
  wake: ['woke', 'woken'],
  eat: ['ate', 'eaten'],
  drink: ['drank', 'drunk'],
  begin: ['began', 'begun'],
  sing: ['sang', 'sung'],
  sink: ['sank', 'sunk'],
  swim: ['swam', 'swum'],
  ring: ['rang', 'rung'],
  strike: ['struck'],
  stick: ['stuck'],
  hang: ['hung'],
  dig: ['dug'],
  fight: ['fought'],
  seek: ['sought'],
  teach: ['taught'],
  tear: ['tore', 'torn'],
  swear: ['swore', 'sworn'],
  bear: ['bore', 'borne'],
  shake: ['shook', 'shaken'],
  hide: ['hid', 'hidden'],
  lead: ['led'],
  feed: ['fed'],
  bleed: ['bled'],
  flee: ['fled'],
  sweep: ['swept'],
  sleep: ['slept'],
  weep: ['wept'],
  creep: ['crept'],
  leap: ['leapt', 'leaped'],
  mean: ['meant'],
  deal: ['dealt'],
  hear: ['heard'],
  say: ['said'],
  shoot: ['shot'],
  shut: ['shut'],
  split: ['split'],
  spread: ['spread'],
  cast: ['cast'],
  cost: ['cost'],
  hurt: ['hurt'],
  read: ['read'],
  burst: ['burst'],
  beat: ['beat', 'beaten'],
  forgive: ['forgave', 'forgiven'],
  forget: ['forgot', 'forgotten'],
  understand: ['understood'],
  withstand: ['withstood'],
  overcome: ['overcame'],
  undergo: ['underwent', 'undergone'],
  undertake: ['undertook', 'undertaken'],
  withdraw: ['withdrew', 'withdrawn'],
  uphold: ['upheld'],
  withhold: ['withheld'],
};

export function exampleContainsTargetWord(word: string, sentence: string): boolean {
  if (!word || !sentence || sentence.length < 12) return false;
  const lowSent = sentence.toLowerCase();
  const lowWord = word.toLowerCase().trim();
  if (lowSent.includes(lowWord)) return true;

  // Multi-word phrasal verbs / idioms (e.g. "take off", "bite the bullet", "on the same page")
  if (lowWord.includes(' ')) {
    const parts = lowWord.split(/\s+/).filter(Boolean);
    const stop = new Set(['the', 'a', 'an', 'one', 'ones', "one's", 'someone', 'something', 'sb', 'sth', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'up', 'out', 'off', 'down', 'into', 'over', 'from', 'about']);
    const contentWords = parts.filter((p) => !stop.has(p) && p.length >= 2);
    const checkList = contentWords.length >= 2 ? contentWords : parts;
    let hits = 0;
    for (const p of checkList) {
      if (lowSent.includes(p)) {
        hits++;
        continue;
      }
      const stem = p.length >= 5 ? p.slice(0, p.length - 1) : p.length >= 4 ? p.slice(0, 3) : p;
      if (stem.length >= 3 && lowSent.includes(stem)) {
        hits++;
        continue;
      }
      const irreg = IRREGULAR_HEAD_FORMS[p];
      if (irreg && irreg.some((f) => new RegExp(`\\b${f}\\b`).test(lowSent))) {
        hits++;
      }
    }
    return hits >= Math.min(2, checkList.length) && hits >= checkList.length - 1;
  }

  // Irregular single-word verbs
  const irreg = IRREGULAR_HEAD_FORMS[lowWord];
  if (irreg && irreg.some((f) => new RegExp(`\\b${f}\\b`).test(lowSent))) return true;

  // Morphological stem match (-y/-ies, -e/-ing, -ed, -es)
  const stemLen = lowWord.length >= 6 ? lowWord.length - 2 : Math.max(3, lowWord.length - 1);
  const stem = lowWord.slice(0, stemLen);
  if (stem.length >= 3 && lowSent.includes(stem)) return true;
  return false;
}

export function writeMarkdownReport(fileName: string, content: string): string {
  ensureWorkDirs();
  const outPath = path.join(REPORT_DIR, fileName);
  fs.writeFileSync(outPath, content, 'utf-8');
  console.log(`[v5] Report written -> ${path.relative(ROOT_DIR, outPath)}`);
  return outPath;
}
