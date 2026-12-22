import { describe, expect, it } from 'vitest';
import {
  SentenceTranslationMemory,
  computeLookAheadParagraphs,
  createPriorityTranslationQueue,
  deduplicateBatchItems,
  expandDeduplicatedResults,
} from '../src/shared/doc/translationAcceleration';

describe('Document Translation Acceleration Engine', () => {
  it('SentenceTranslationMemory returns O(1) hits and evicts least-recently-used entries', () => {
    const mem = new SentenceTranslationMemory(100);
    const scope = {
      provider: 'bing',
      model: 'bing-web-free',
      sourceLang: 'en-US',
      targetLang: 'zh-CN',
      style: 'natural',
    };

    mem.set(scope, 'Hello   world', '你好世界');
    expect(mem.get(scope, 'Hello world')).toBe('你好世界');
    expect(mem.get({ ...scope, targetLang: 'ja-JP' }, 'Hello world')).toBeUndefined();

    // Fill beyond maxEntries (100) while refreshing first item
    for (let i = 0; i < 105; i++) {
      if (i === 50) {
        expect(mem.get(scope, 'Hello world')).toBe('你好世界');
      }
      mem.set(scope, `Sentence #${i}`, `译文 #${i}`);
    }
    expect(mem.size).toBe(100);
    // Oldest untouched item (Sentence #0) should have been evicted, while refreshed 'Hello world' survives
    expect(mem.get(scope, 'Sentence #0')).toBeUndefined();
    expect(mem.get(scope, 'Hello world')).toBe('你好世界');
  });

  it('deduplicateBatchItems collapses identical texts and expands results back to all IDs', () => {
    const items = [
      { id: 's1', text: 'Total' },
      { id: 's2', text: 'Accuracy' },
      { id: 's3', text: 'Total' },
      { id: 's4', text: '  Total  ' },
      { id: 's5', text: 'Accuracy' },
    ];
    const { uniqueItems, duplicateIdsByRepresentative } = deduplicateBatchItems(items);
    expect(uniqueItems.map((i) => i.id)).toEqual(['s1', 's2']);

    const expanded = expandDeduplicatedResults(
      { s1: '总计', s2: '准确率' },
      duplicateIdsByRepresentative,
    );
    expect(expanded).toEqual({
      s1: '总计',
      s2: '准确率',
      s3: '总计',
      s4: '总计',
      s5: '准确率',
    });
  });

  it('computeLookAheadParagraphs picks next N untranslated paragraphs after the lowest visible paragraph', () => {
    const paragraphs = [
      { id: 'p0', sentences: [{ id: 's0' }] },
      { id: 'p1', sentences: [{ id: 's1' }] },
      { id: 'p2', skipTranslation: true, sentences: [] },
      { id: 'p3', sentences: [{ id: 's3' }] },
      { id: 'p4', sentences: [{ id: 's4' }] },
      { id: 'p5', sentences: [{ id: 's5' }] },
      { id: 'p6', sentences: [{ id: 's6' }] },
    ];
    const done = new Set(['s3']);
    const picks = computeLookAheadParagraphs(
      paragraphs,
      new Set(['p0', 'p1']),
      (p) => p.sentences.some((s) => !done.has(s.id)),
      3,
    );
    expect(picks.map((p) => p.id)).toEqual(['p4', 'p5', 'p6']);
  });

  it('createPriorityTranslationQueue enforces bounded concurrency and prioritizes visible P0 items over P1 prefetch', async () => {
    const started: string[] = [];
    const resolvers = new Map<string, () => void>();
    const visible = new Set<string>(['p-vis']);

    const queue = createPriorityTranslationQueue<{ id: string }>({
      getConcurrency: () => 2,
      isPriorityVisible: (id) => visible.has(id),
      runTask: (item) =>
        new Promise<void>((resolve) => {
          started.push(item.id);
          resolvers.set(item.id, resolve);
        }),
    });

    const flush = () => new Promise<void>((r) => setTimeout(r, 0));

    queue.enqueue({ id: 'p-run-1' }, false);
    queue.enqueue({ id: 'p-run-2' }, false);
    queue.enqueue({ id: 'p-low-1' }, false);
    queue.enqueue({ id: 'p-vis' }, true);

    await flush();
    expect(started).toEqual(['p-run-1', 'p-run-2']);
    expect(queue.activeCount()).toBe(2);

    // Finish first slot -> P0 visible item must preempt p-low-1
    resolvers.get('p-run-1')?.();
    await flush();
    expect(started).toEqual(['p-run-1', 'p-run-2', 'p-vis']);

    resolvers.get('p-run-2')?.();
    resolvers.get('p-vis')?.();
    await flush();
    expect(started).toEqual(['p-run-1', 'p-run-2', 'p-vis', 'p-low-1']);
    resolvers.get('p-low-1')?.();
    await flush();
    expect(queue.activeCount()).toBe(0);
    expect(queue.pendingCount()).toBe(0);
  });
});
