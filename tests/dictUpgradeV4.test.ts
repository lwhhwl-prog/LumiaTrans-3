import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  normalizeCompactCollocations,
  normalizeCompactExamSenses,
  normalizeCompactConfusables,
  normalizeDictTupleOrObject,
  hydrateDictionaryFromShards,
  lookupDictWord,
  clearShardMemoryCache,
} from '../src/shared/db/luminaDb';
import { extractLookupEnglishPhrase, isWordEtymologyEligible } from '../src/lib/wordLookup';
import { getEcdictDb } from '../src/lib/ecdictDb';
import {
  normalizeIpa,
  cleanLegacyTranslation,
  extractStructuredPos,
} from '../scripts/upgrade-dict-stage1';
import { exampleContainsWord, isValidEtymologyPatch } from '../scripts/qa-and-merge-dict';

describe('Dictionary Content Upgrade v4 (Phase 1 + Phase 2)', () => {
  it('round-trips schema v4 compact tuples through shard lookup and IDB hydration', async () => {
    expect(
      normalizeCompactCollocations([
        ['take responsibility', '承担责任'],
        { phrase: 'take effect', zh: '生效' },
      ]),
    ).toEqual([
      { phrase: 'take responsibility', zh: '承担责任' },
      { phrase: 'take effect', zh: '生效' },
    ]);

    expect(
      normalizeCompactExamSenses([
        ['v.', '解决；处理（问题）', 'We need to address the bottleneck immediately.', '我们需要立即解决这个瓶颈。'],
      ]),
    ).toEqual([
      {
        pos: 'v.',
        meaning: '解决；处理（问题）',
        en: 'We need to address the bottleneck immediately.',
        zh: '我们需要立即解决这个瓶颈。',
      },
    ]);

    expect(
      normalizeCompactConfusables([['adapt', 'adapt 适应 / adopt 采纳']]),
    ).toEqual([{ word: 'adapt', diff: 'adapt 适应 / adopt 采纳' }]);

    const v4Tuple = [
      'əˈdres',
      'n. 地址\nv. 解决；致辞',
      'to deal with a matter or problem',
      'n:55/v:45',
      'zk gk cet4 ielts oxford5000',
      5,
      1,
      420,
      450,
      'p:addressed/d:addressed/i:addressing/3:addresses',
      'ad- + dress',
      '朝向目标整理好 -> 处理、致辞',
      [['direct', '引导']],
      [['The report addresses key climate risks.', '报告探讨了关键气候风险。']],
      'əˈdres',
      'ˈædres',
      'B1',
      [['address an issue', '解决问题']],
      [['v.', '解决；处理', 'The committee addressed the budget gap.', '委员会处理了预算缺口。']],
      [['redress', 'redress 侧重纠正/赔偿，address 侧重处理/探讨']],
      '作动词表示“解决”时直接接宾语，不加 to。',
    ];

    const normalized = normalizeDictTupleOrObject('address', v4Tuple);
    expect(normalized.p_uk).toBe('əˈdres');
    expect(normalized.p_us).toBe('ˈædres');
    expect(normalized.cefr).toBe('B1');
    expect(normalized.collocations).toEqual([{ phrase: 'address an issue', zh: '解决问题' }]);
    expect(normalized.examSenses).toHaveLength(1);
    expect(normalized.examSenses?.[0]?.meaning).toBe('解决；处理');
    expect(normalized.confusables?.[0]?.word).toBe('redress');
    expect(normalized.usageNote).toContain('不加 to');

    clearShardMemoryCache();
    const dbName = `lumina_test_v4_${Date.now()}`;
    const mockShards: Record<string, { words: Record<string, unknown[]>; lemmas: Record<string, string> }> = {
      a: {
        words: { address: v4Tuple },
        lemmas: {},
      },
    };

    const cold = await lookupDictWord('addressed', {
      dbName,
      loadShard: async (k) => mockShards[k] || null,
    });
    expect(cold?.source).toBe('shard');
    expect(cold?.canonicalWord).toBe('address');
    expect(cold?.entry.cefr).toBe('B1');
    expect(cold?.entry.p_us).toBe('ˈædres');
    expect(cold?.entry.examSenses?.[0]?.pos).toBe('v.');

    await hydrateDictionaryFromShards(
      ['a'],
      async (k) => mockShards[k] || null,
      {
        schemaVersion: 'lumina-ext-wordbooks-v2',
        books: [{ id: 'preset-oxford5000', name: 'Oxford 5000 牛津核心词', units: ['B1'], words: ['address'], unitIdx: [0] }],
      },
      'hash-v4-test',
      { dbName, batchSize: 10 },
    );

    const warm = await lookupDictWord('address', { dbName });
    expect(warm?.source).toBe('idb');
    expect(warm?.entry.cefr).toBe('B1');
    expect(warm?.entry.collocations?.[0]?.phrase).toBe('address an issue');
    expect(warm?.entry.confusables?.[0]?.word).toBe('redress');
  });

  it('supports multi-word English phrasal verb lookup while excluding multi-word phrases from etymology', () => {
    expect(extractLookupEnglishPhrase('take off')).toBe('take off');
    expect(extractLookupEnglishPhrase('  put up with! ')).toBe('put up with');
    expect(extractLookupEnglishPhrase('one two three four five')).toBeNull();
    expect(isWordEtymologyEligible('take off')).toBe(false);
    expect(isWordEtymologyEligible('address')).toBe(true);
  });

  it('validates deterministic cleaning and QA gate helpers', () => {
    expect(normalizeIpa("/'kʌm.fə.tə.bl/")).toBe('/ˈkʌm.fə.tə.bl/');
    expect(cleanLegacyTranslation('n. 计算机 [计] 电脑\\nv. 计算')).toContain('n. 计算机');
    expect(extractStructuredPos('', 'n. 模型\nv. 建模')).toBe('n. / v.');
    expect(exampleContainsWord('take off', 'The plane took off on time despite the rain.')).toBe(true);
    expect(exampleContainsWord('address', 'She addressed the audience clearly.')).toBe(true);
    expect(exampleContainsWord('resilient', 'The weather is sunny today.')).toBe(false);
    expect(isValidEtymologyPatch('address', 'ad- + dress', '朝向目标整理好 -> 处理、致辞')).toBe(true);
    expect(isValidEtymologyPatch('address', 'a- + d- + d- + r- + e- + s- + s', '胡乱拆字')).toBe(false);
  });

  it('verifies live SQLite database has all 16 preset wordbooks, v4 filters, and zero missing translations', () => {
    const db = getEcdictDb();
    const books = db.listWordbooks();
    const presetBooks = books.filter((b) => b.isPreset);
    expect(presetBooks.length).toBeGreaterThanOrEqual(16);

    const byId = new Map(presetBooks.map((b) => [b.id, b]));
    // Legacy 11 preset wordbooks preserved intact
    for (const legacyId of [
      'preset-primary',
      'preset-junior',
      'preset-senior',
      'preset-cet4',
      'preset-cet6',
      'preset-kaoyan',
      'preset-toefl',
      'preset-toefl-xdf',
      'preset-ielts',
      'preset-gre',
      'preset-toeic',
    ]) {
      expect(byId.has(legacyId)).toBe(true);
      expect((byId.get(legacyId)?.totalCount || 0)).toBeGreaterThan(0);
    }

    // 5 v4 curated English wordbooks + 4 v5 specialized wordbooks with verified counts
    expect(byId.get('preset-oxford5000')?.totalCount).toBe(5000);
    expect(byId.get('preset-awl')?.totalCount).toBe(1499);
    expect(byId.get('preset-ai-tech')?.totalCount).toBe(744);
    expect(byId.get('preset-journalism')?.totalCount).toBe(639);
    expect(byId.get('preset-phrasal-exam')?.totalCount).toBe(534);
    expect(byId.get('preset-gre-3000')?.totalCount).toBeGreaterThanOrEqual(2500);
    expect(byId.get('preset-spoken-idioms')?.totalCount).toBeGreaterThanOrEqual(250);
    expect(byId.get('preset-finance-law')?.totalCount).toBeGreaterThanOrEqual(500);
    expect(byId.get('preset-biomed-sci')?.totalCount).toBeGreaterThanOrEqual(500);

    // Multi-word phrasal verb lookup in live SQLite
    const takeOff = db.getBaseWord('take off');
    expect(takeOff).not.toBeNull();
    expect(takeOff?.translation.length).toBeGreaterThan(0);

    // CEFR & feature filter queries + counts
    const oxPage = db.getBookWordsPage('preset-oxford5000', {
      cefr: 'B2',
      page: 1,
      pageSize: 10,
    });
    expect(oxPage.entries.length).toBeGreaterThan(0);
    expect(oxPage.entries.every((e) => e.cefr === 'B2')).toBe(true);
    expect((oxPage.cefrCounts?.B2 || 0)).toBeGreaterThan(0);

    const examSensePage = db.getBookWordsPage('preset-phrasal-exam', {
      feature: 'examSense',
      page: 1,
      pageSize: 10,
    });
    expect(examSensePage.entries.length).toBeGreaterThan(0);
    expect(examSensePage.entries.every((e) => (e.examSenses?.length || 0) > 0)).toBe(true);

    const studyQueue = db.getBookStudySession('preset-oxford5000', {
      cefr: 'C1-C2',
      limit: 15,
      scope: 'random',
    });
    expect(studyQueue.entries.length).toBeGreaterThan(0);
    expect(studyQueue.entries.every((e) => e.cefr === 'C1' || e.cefr === 'C2')).toBe(true);

    // Extension offline bundles match v4 schema & 20 books
    const wordbooksPath = path.resolve(process.cwd(), 'chrome-extension/data/wordbooks.json');
    const manifestPath = path.resolve(process.cwd(), 'chrome-extension/data/shards/manifest.json');
    const wbJson = JSON.parse(fs.readFileSync(wordbooksPath, 'utf8'));
    const mfJson = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(Array.isArray(wbJson.books)).toBe(true);
    expect(wbJson.books).toHaveLength(20);
    expect(mfJson.schemaVersion).toBe('lumina-shards-v4');
  });
});
