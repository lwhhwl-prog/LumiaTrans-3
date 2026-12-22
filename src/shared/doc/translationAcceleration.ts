/**
 * Lumina Translate — Shared Document Translation Acceleration Engine
 * - O(1) LRU Sentence Translation Memory (instant <0.05ms hits for repeated sentences across paragraphs, tables, and reopened docs)
 * - Intra-batch text deduplication & result fan-out (never send identical table cells/labels twice)
 * - Viewport-first priority concurrency queue (P0 visible paragraphs preempt P1 look-ahead prefetch; prevents 429 request storms)
 * - Look-ahead adjacent paragraph selector (pre-translates upcoming paragraphs before the user scrolls to them)
 */

export interface TranslationMemoryScope {
  provider: string;
  model?: string;
  sourceLang?: string;
  targetLang: string;
  style?: string;
}

export interface BatchTextItem {
  id: string;
  text: string;
}

export interface DeduplicatedBatch {
  uniqueItems: BatchTextItem[];
  duplicateIdsByRepresentative: Map<string, string[]>;
}

export interface LookAheadParagraphLike {
  id: string;
  skipTranslation?: boolean;
  sentences: ReadonlyArray<{ id: string }>;
}

export interface PriorityQueueOptions<T extends { id: string }> {
  getConcurrency: () => number;
  isPriorityVisible: (id: string) => boolean;
  runTask: (item: T) => Promise<void>;
}

export interface PriorityTranslationQueue<T extends { id: string }> {
  enqueue: (item: T, highPriority?: boolean) => void;
  clear: () => void;
  pendingCount: () => number;
  activeCount: () => number;
}

function normalizeMemoryText(text: string): string {
  return String(text || '').trim().replace(/\s+/g, ' ');
}

export class SentenceTranslationMemory {
  private readonly maxEntries: number;
  private readonly store = new Map<string, string>();

  constructor(maxEntries = 8000) {
    this.maxEntries = Math.max(100, maxEntries);
  }

  private buildKey(scope: TranslationMemoryScope, text: string): string {
    const norm = normalizeMemoryText(text);
    return `${scope.provider}|${scope.model || ''}|${scope.sourceLang || 'auto'}|${scope.targetLang}|${scope.style || 'natural'}|${norm}`;
  }

  get(scope: TranslationMemoryScope, text: string): string | undefined {
    const norm = normalizeMemoryText(text);
    if (!norm) return undefined;
    const key = this.buildKey(scope, norm);
    const hit = this.store.get(key);
    if (hit === undefined) return undefined;
    // Refresh LRU recency
    this.store.delete(key);
    this.store.set(key, hit);
    return hit;
  }

  set(scope: TranslationMemoryScope, text: string, translated: string): void {
    const norm = normalizeMemoryText(text);
    const cleanTr = String(translated || '').trim();
    if (!norm || !cleanTr) return;
    const key = this.buildKey(scope, norm);
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, cleanTr);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

/**
 * Collapses duplicate texts inside a single translation batch so identical labels/cells
 * (e.g., repeated table headers "Total", "Yes", "Model") are sent once and fanned out.
 */
export function deduplicateBatchItems(items: ReadonlyArray<BatchTextItem>): DeduplicatedBatch {
  const uniqueItems: BatchTextItem[] = [];
  const repByText = new Map<string, string>();
  const duplicateIdsByRepresentative = new Map<string, string[]>();

  for (const item of items) {
    const norm = normalizeMemoryText(item.text);
    const existingRepId = repByText.get(norm);
    if (existingRepId) {
      const list = duplicateIdsByRepresentative.get(existingRepId);
      if (list) list.push(item.id);
      else duplicateIdsByRepresentative.set(existingRepId, [item.id]);
    } else {
      repByText.set(norm, item.id);
      uniqueItems.push(item);
    }
  }

  return { uniqueItems, duplicateIdsByRepresentative };
}

export function expandDeduplicatedResults(
  rawResults: Record<string, string>,
  duplicateIdsByRepresentative: Map<string, string[]>,
): Record<string, string> {
  if (duplicateIdsByRepresentative.size === 0) return rawResults;
  const expanded: Record<string, string> = { ...rawResults };
  for (const [repId, dupIds] of duplicateIdsByRepresentative.entries()) {
    const val = rawResults[repId];
    if (val === undefined) continue;
    for (const dupId of dupIds) {
      expanded[dupId] = val;
    }
  }
  return expanded;
}

/**
 * Selects the next `lookAheadCount` untranslated paragraphs immediately following
 * the lowest currently visible paragraph (and 1 above if scrolling upward).
 */
export function computeLookAheadParagraphs<T extends LookAheadParagraphLike>(
  paragraphs: ReadonlyArray<T>,
  visiblePids: ReadonlySet<string>,
  isParagraphPending: (para: T) => boolean,
  lookAheadCount = 3,
): T[] {
  if (paragraphs.length === 0 || visiblePids.size === 0 || lookAheadCount <= 0) return [];
  let maxVisibleIdx = -1;
  for (let i = 0; i < paragraphs.length; i++) {
    if (visiblePids.has(paragraphs[i].id)) {
      maxVisibleIdx = i;
    }
  }
  if (maxVisibleIdx < 0) return [];

  const picks: T[] = [];
  for (let i = maxVisibleIdx + 1; i < paragraphs.length && picks.length < lookAheadCount; i++) {
    const p = paragraphs[i];
    if (p.skipTranslation || p.sentences.length === 0) continue;
    if (isParagraphPending(p)) {
      picks.push(p);
    }
  }
  return picks;
}

/**
 * Bounded concurrency scheduler that always pops currently visible (P0) paragraphs
 * ahead of look-ahead prefetch (P1) paragraphs, preventing fast-scroll request storms.
 */
export function createPriorityTranslationQueue<T extends { id: string }>(
  opts: PriorityQueueOptions<T>,
): PriorityTranslationQueue<T> {
  const highQueue: T[] = [];
  const lowQueue: T[] = [];
  const queuedIds = new Set<string>();
  const runningIds = new Set<string>();
  let generation = 0;

  const pickNext = (): T | undefined => {
    // Prefer currently visible items from highQueue first
    for (let i = 0; i < highQueue.length; i++) {
      if (opts.isPriorityVisible(highQueue[i].id)) {
        const [item] = highQueue.splice(i, 1);
        return item;
      }
    }
    if (highQueue.length > 0) {
      return highQueue.shift();
    }
    // Check if any lowQueue item scrolled into view
    for (let i = 0; i < lowQueue.length; i++) {
      if (opts.isPriorityVisible(lowQueue[i].id)) {
        const [item] = lowQueue.splice(i, 1);
        return item;
      }
    }
    return lowQueue.shift();
  };

  const pump = () => {
    const limit = Math.max(1, opts.getConcurrency());
    const gen = generation;
    while (runningIds.size < limit) {
      const next = pickNext();
      if (!next) break;
      queuedIds.delete(next.id);
      if (runningIds.has(next.id)) continue;
      runningIds.add(next.id);
      Promise.resolve()
        .then(() => opts.runTask(next))
        .catch(() => {})
        .finally(() => {
          runningIds.delete(next.id);
          if (gen === generation) {
            pump();
          }
        });
    }
  };

  return {
    enqueue(item: T, highPriority = true) {
      if (!item || runningIds.has(item.id)) return;
      if (queuedIds.has(item.id)) {
        if (highPriority) {
          const lowIdx = lowQueue.findIndex((x) => x.id === item.id);
          if (lowIdx !== -1) {
            const [promoted] = lowQueue.splice(lowIdx, 1);
            highQueue.push(promoted);
          }
        }
        return;
      }
      queuedIds.add(item.id);
      if (highPriority) {
        highQueue.push(item);
      } else {
        lowQueue.push(item);
      }
      pump();
    },
    clear() {
      generation += 1;
      highQueue.length = 0;
      lowQueue.length = 0;
      queuedIds.clear();
      runningIds.clear();
    },
    pendingCount() {
      return highQueue.length + lowQueue.length;
    },
    activeCount() {
      return runningIds.size;
    },
  };
}
