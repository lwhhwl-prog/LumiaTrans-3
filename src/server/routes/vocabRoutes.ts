/**
 * Lumina Translate — Modular Vocabulary & Offline ECDICT SQLite API Routes
 */

import express from 'express';
import fs from 'node:fs';
import { getEcdictDb, normalizeDictWord, type DictionaryWord } from '../../lib/ecdictDb';

export function createVocabRouter(deps: {
  lookupAndCacheRemoteDictWord: (word: string) => Promise<DictionaryWord | null>;
}): express.Router {
  const router = express.Router();
  const ecdictDb = new Proxy({} as ReturnType<typeof getEcdictDb>, {
    get(_target, prop) {
      const db = getEcdictDb();
      const val = Reflect.get(db, prop, db);
      return typeof val === 'function' ? val.bind(db) : val;
    },
  });

  router.get('/api/vocab/overview', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      return res.json(ecdictDb.getOverview());
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '读取词本概览失败' });
    }
  });

  router.get('/api/vocab/prefs', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ prefs: ecdictDb.getUserPrefs() });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '读取折叠习惯失败' });
    }
  });

  router.put('/api/vocab/prefs', (req, res) => {
    try {
      const next = ecdictDb.saveUserPrefs((req.body ?? {}) as Record<string, unknown>);
      return res.json({ prefs: next });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '保存折叠习惯失败' });
    }
  });

  router.get('/api/vocab/books/:bookId/words', (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const isAllExport = req.query.all === '1' || req.query.all === 'true';
      const page = Number(req.query.page) || 1;
      const pageSize = isAllExport ? 5000 : Number(req.query.pageSize) || 40;
      const rawFilter = String(req.query.filter || 'all');
      const filter =
        rawFilter === 'due' || rawFilter === 'new' || rawFilter === 'hot' || rawFilter === 'mastered'
          ? rawFilter
          : 'all';
      const chapter = String(req.query.chapter || 'all').slice(0, 80);
      const cefr = String(req.query.cefr || 'all').slice(0, 12);
      const rawFeature = String(req.query.feature || 'all');
      const feature =
        rawFeature === 'examSense' || rawFeature === 'confusable' || rawFeature === 'collocation'
          ? rawFeature
          : 'all';
      const search = String(req.query.search || '').slice(0, 80);
      const rawSort = String(req.query.sortBy || 'order');
      const sortBy =
        rawSort === 'alpha' || rawSort === 'freq' || rawSort === 'due' || rawSort === 'recent'
          ? rawSort
          : 'order';

      const data = ecdictDb.getBookWordsPage(bookId, {
        page,
        pageSize,
        filter,
        chapter,
        cefr,
        feature,
        search,
        sortBy,
      });
      if (!data.book) {
        return res.status(404).json({ error: '未找到指定单词本' });
      }
      return res.json(data);
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '读取词本词条失败' });
    }
  });

  router.get('/api/vocab/books/:bookId/review-queue', (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const limit = Number(req.query.limit) || 20;
      const chapter = String(req.query.chapter || 'all').slice(0, 80);
      const cefr = String(req.query.cefr || 'all').slice(0, 12);
      const rawFeature = String(req.query.feature || 'all');
      const feature =
        rawFeature === 'examSense' || rawFeature === 'confusable' || rawFeature === 'collocation'
          ? rawFeature
          : 'all';
      const rawScope = String(req.query.scope || 'due');
      const scope =
        rawScope === 'new' || rawScope === 'learning' || rawScope === 'random' ? rawScope : 'due';
      const countOnly = req.query.countOnly === '1' || req.query.countOnly === 'true';
      const session = ecdictDb.getBookStudySession(bookId, {
        limit,
        chapter,
        cefr,
        feature,
        scope,
        countOnly,
      });
      return res.json(session);
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '获取复习队列失败' });
    }
  });

  router.post('/api/vocab/books', (req, res) => {
    try {
      const book = ecdictDb.createWordbook({
        name: req.body?.name,
        category: req.body?.category,
        description: req.body?.description,
        stageLabel: req.body?.stageLabel,
      });
      return res.status(201).json({ book, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '创建单词本失败' });
    }
  });

  router.patch('/api/vocab/books/:bookId', (req, res) => {
    try {
      const book = ecdictDb.updateWordbook(String(req.params.bookId || ''), {
        name: req.body?.name,
        category: req.body?.category,
        description: req.body?.description,
        stageLabel: req.body?.stageLabel,
      });
      return res.json({ book, books: ecdictDb.listWordbooks() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '更新单词本失败' });
    }
  });

  router.delete('/api/vocab/books/:bookId', (req, res) => {
    try {
      const deleted = ecdictDb.deleteWordbook(String(req.params.bookId || ''));
      if (!deleted) return res.status(404).json({ error: '单词本不存在' });
      return res.json({ ok: true, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '删除单词本失败' });
    }
  });

  router.post('/api/vocab/books/:bookId/reset', (req, res) => {
    try {
      const changed = ecdictDb.resetWordbookProgress(String(req.params.bookId || ''));
      return res.json({ changed, books: ecdictDb.listWordbooks() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '重置进度失败' });
    }
  });

  router.post('/api/vocab/books/:bookId/words', async (req, res) => {
    try {
      const bookId = String(req.params.bookId || '');
      const rawWord = String(req.body?.word || '').trim();
      if (!rawWord) return res.status(400).json({ error: '缺少单词参数' });

      const norm = normalizeDictWord(rawWord);
      if (norm && !ecdictDb.getBaseWord(norm) && !req.body?.translation) {
        await deps.lookupAndCacheRemoteDictWord(norm);
      }

      const entry = ecdictDb.addWordToBook(bookId, {
        word: rawWord,
        translation: req.body?.translation,
        definition: req.body?.definition,
        phoneticUk: req.body?.phoneticUk,
        phoneticUs: req.body?.phoneticUs,
        pos: req.body?.pos,
        exchange: req.body?.exchange,
        tag: req.body?.tag,
        etymologySummary: req.body?.etymologySummary,
        etymologyMnemonic: req.body?.etymologyMnemonic,
        chapter: req.body?.chapter,
        tags: req.body?.tags,
        userNote: req.body?.userNote,
        sourceTitle: req.body?.sourceTitle,
        sourceUrl: req.body?.sourceUrl,
        sourceDomain: req.body?.sourceDomain,
        customContextEn: req.body?.customContextEn || req.body?.contextSentence,
        customContextZh: req.body?.customContextZh || req.body?.contextSentenceZh,
        status: req.body?.status,
        lookupCount: req.body?.lookupCount,
        reviewCount: req.body?.reviewCount,
        nextReviewAt: req.body?.nextReviewAt,
      });
      return res.status(201).json({ entry, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '添加单词失败' });
    }
  });

  router.patch('/api/vocab/books/:bookId/words/:word', (req, res) => {
    try {
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const word = String(req.params.word || '').slice(0, 80);
      const entry = ecdictDb.updateBookWord(bookId, word, {
        grade: req.body?.grade,
        status: req.body?.status,
        tags: req.body?.tags,
        userNote: req.body?.userNote,
        chapter: req.body?.chapter,
        incrementLookup: req.body?.incrementLookup === true,
      });
      if (!entry) return res.status(404).json({ error: '词本中未找到该词条' });
      return res.json({ entry, books: ecdictDb.listWordbooks() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '更新词条失败' });
    }
  });

  router.delete('/api/vocab/books/:bookId/words/:word', (req, res) => {
    try {
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const word = String(req.params.word || '').slice(0, 80);
      const removed = ecdictDb.removeWordFromBook(bookId, word);
      return res.json({ removed, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '移除词条失败' });
    }
  });

  router.post('/api/vocab/books/:bookId/copy-word', (req, res) => {
    try {
      const fromBookId = String(req.params.bookId || '').slice(0, 80);
      const toBookId = String(req.body?.toBookId || '').slice(0, 80);
      const word = String(req.body?.word || '').slice(0, 80);
      const move = req.body?.move === true;
      const ok = ecdictDb.copyOrMoveWord(fromBookId, toBookId, word, move);
      if (!ok) return res.status(404).json({ error: '未找到要复制/移动的词条' });
      return res.json({ ok: true, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '操作失败' });
    }
  });

  router.post('/api/vocab/books/:bookId/import', (req, res) => {
    try {
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      if (content.length > 2 * 1024 * 1024) {
        return res.status(413).json({ error: '单次导入内容不能超过 2 MB' });
      }
      const format =
        req.body?.format === 'json' || req.body?.format === 'csv' || req.body?.format === 'txt'
          ? req.body.format
          : undefined;
      const result = ecdictDb.importIntoBook(bookId, content, format);
      return res.json({
        ...result,
        books: ecdictDb.listWordbooks(),
        sqlite: ecdictDb.getSqliteMeta(),
      });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '导入词表失败' });
    }
  });

  router.get('/api/dict/lookup', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const q = String(req.query.q || '').trim().slice(0, 80);
      const allowRemote = req.query.remote === '1' || req.query.remote === 'true';
      const matches = ecdictDb.searchDictionary(q, 16);
      const norm = normalizeDictWord(q);
      let exact = matches.find((m) => m.word.toLowerCase() === norm) || null;
      let fetchedRemote = false;

      if (!exact && norm) {
        const lemmaHit = ecdictDb.resolveWordOrLemma(norm);
        if (lemmaHit.record) {
          exact = lemmaHit.record;
          if (!matches.some((m) => m.word.toLowerCase() === lemmaHit.record!.word.toLowerCase())) {
            matches.unshift(lemmaHit.record);
          }
        }
      }

      if (!exact && allowRemote && norm && /^[a-z][a-z'\s-]{1,48}$/i.test(norm)) {
        const fetched = await deps.lookupAndCacheRemoteDictWord(norm);
        if (fetched) {
          exact = fetched;
          fetchedRemote = true;
          if (!matches.some((m) => m.word.toLowerCase() === fetched.word.toLowerCase())) {
            matches.unshift(fetched);
          }
        }
      }

      return res.json({
        query: q,
        exact,
        matches,
        fetchedRemote,
        sqlite: ecdictDb.getSqliteMeta(),
      });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '词典查询失败' });
    }
  });

  router.post('/api/vocab/lookup-hit', (req, res) => {
    try {
      const rawWord = typeof req.body?.word === 'string' ? req.body.word.trim().slice(0, 80) : '';
      if (!rawWord) {
        return res.json({
          canonicalWord: '',
          matchedViaLemma: false,
          demotedFromMastered: false,
          inBooks: [],
          books: ecdictDb.listWordbooks(),
        });
      }
      const result = ecdictDb.recordWordLookupAcrossBooks(rawWord);
      return res.json({
        ...result,
        books: ecdictDb.listWordbooks(),
      });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '记录查词行为失败' });
    }
  });

  router.get('/api/vocab/sqlite/download', (req, res) => {
    try {
      const fileName = 'lumina-ecdict-offline.sqlite';
      const snap = ecdictDb.exportSqliteSnapshotFile();
      if (req.query.encoding === 'base64') {
        try {
          if (snap.byteLength > 25 * 1024 * 1024) {
            return res.status(413).json({
              error: '全量 SQLite 词库体积较大，请直接通过二进制流下载',
              byteLength: snap.byteLength,
            });
          }
          const buf = fs.readFileSync(snap.tmpPath);
          res.setHeader('Cache-Control', 'no-store');
          return res.json({
            fileName,
            byteLength: buf.length,
            base64: buf.toString('base64'),
          });
        } finally {
          snap.cleanup();
        }
      }
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Encoding', 'identity');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(snap.byteLength));
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      const stream = fs.createReadStream(snap.tmpPath);
      stream.on('error', () => {
        snap.cleanup();
        if (!res.headersSent) res.status(500).end();
      });
      res.on('close', snap.cleanup);
      res.on('finish', snap.cleanup);
      stream.pipe(res);
      return;
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '导出 SQLite 离线包失败' });
    }
  });

  router.get('/api/vocab/snapshot', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const allBooks = ecdictDb.listWordbooks();
      const personalBooks = allBooks.filter((b) => b.id === 'my-favorites' || !b.isPreset);
      const entries: Array<Record<string, unknown>> = [];
      for (const book of personalBooks) {
        const page = ecdictDb.getBookWordsPage(book.id, { page: 1, pageSize: 5000 });
        for (const item of page.entries) {
          entries.push({
            word: item.word,
            translation: item.translation || '',
            definition: item.definition || '',
            phoneticUs: item.phoneticUs || item.phonetic || '',
            phoneticUk: item.phoneticUk || item.phonetic || '',
            pos: item.pos || '',
            contextSentence: item.customContextEn || item.examples?.[0]?.en || '',
            contextSentenceZh: item.customContextZh || item.examples?.[0]?.zh || '',
            etymologySummary: item.etymologySummary || '',
            etymologyMnemonic: item.etymologyMnemonic || '',
            status: item.status,
            lookupCount: item.lookupCount,
            reviewCount: item.reviewCount,
            nextReviewAt: item.nextReviewAt,
            userNote: item.userNote || '',
            tags: item.tags || [],
            sourceTitle: item.sourceTitle || '',
            sourceUrl: item.sourceUrl || '',
            sourceDomain: item.sourceDomain || '',
            chapter: item.chapter || '',
            bookId: book.id,
            bookName: book.name,
            addedAt: item.addedAt,
            updatedAt: item.updatedAt,
          });
        }
      }
      const prefs = ecdictDb.getUserPrefs();
      return res.json({
        schema: 'lumina-vocab-snapshot-v1',
        app: 'Lumina Translate',
        exportedAt: new Date().toISOString(),
        books: personalBooks.map((b) => ({
          id: b.id,
          name: b.name,
          category: b.category,
          stageLabel: b.stageLabel,
          description: b.description,
        })),
        prefs,
        vocab: {
          entries,
        },
        entries,
      });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '导出词库互通快照失败' });
    }
  });

  router.post('/api/vocab/snapshot', (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : null;
      if (!body) {
        return res.status(400).json({ error: '快照 JSON 内容无效' });
      }
      const snap = (body.snapshot && typeof body.snapshot === 'object' ? body.snapshot : body) as Record<string, unknown>;
      const rawEntries = Array.isArray((snap.vocab as { entries?: unknown[] } | undefined)?.entries)
        ? ((snap.vocab as { entries: unknown[] }).entries)
        : Array.isArray(snap.entries)
          ? snap.entries
          : Array.isArray(snap.words)
            ? snap.words
            : [];

      const existingBooks = ecdictDb.listWordbooks();
      const bookIdMap = new Map<string, string>(existingBooks.map((b) => [b.id, b.id]));
      const bookNameMap = new Map<string, string>(existingBooks.map((b) => [b.name.toLowerCase(), b.id]));
      let booksCreated = 0;

      if (Array.isArray(snap.books)) {
        for (const b of snap.books.slice(0, 40)) {
          if (!b || typeof b !== 'object') continue;
          const rec = b as Record<string, unknown>;
          const srcId = typeof rec.id === 'string' ? rec.id.trim() : '';
          const name = typeof rec.name === 'string' ? rec.name.trim() : '';
          if (!name) continue;
          if (srcId && bookIdMap.has(srcId)) continue;
          const byName = bookNameMap.get(name.toLowerCase());
          if (byName) {
            if (srcId) bookIdMap.set(srcId, byName);
            continue;
          }
          try {
            const created = ecdictDb.createWordbook({
              name,
              category: typeof rec.category === 'string' ? (rec.category as 'custom') : 'custom',
              description: typeof rec.description === 'string' ? rec.description : '',
              stageLabel: typeof rec.stageLabel === 'string' ? rec.stageLabel : '个人词本',
            });
            booksCreated += 1;
            if (srcId) bookIdMap.set(srcId, created.id);
            bookNameMap.set(created.name.toLowerCase(), created.id);
          } catch {
            // ignore duplicate or invalid book
          }
        }
      }

      if (snap.prefs && typeof snap.prefs === 'object') {
        try {
          ecdictDb.saveUserPrefs(snap.prefs as Record<string, unknown>);
        } catch {
          // non-fatal
        }
      }

      const defaultBookId =
        typeof body.targetBookId === 'string' && bookIdMap.has(body.targetBookId)
          ? body.targetBookId
          : 'my-favorites';

      let importedCount = 0;
      for (const raw of rawEntries.slice(0, 10000)) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        const word = typeof item.word === 'string' ? item.word.trim() : '';
        if (!word) continue;
        const rawBookId = typeof item.bookId === 'string' ? item.bookId.trim() : '';
        const rawBookName = typeof item.bookName === 'string' ? item.bookName.trim().toLowerCase() : '';
        const resolvedBookId =
          (rawBookId && bookIdMap.get(rawBookId)) ||
          (rawBookName && bookNameMap.get(rawBookName)) ||
          defaultBookId;
        try {
          ecdictDb.addWordToBook(resolvedBookId, {
            word,
            translation: typeof item.translation === 'string' ? item.translation : undefined,
            definition: typeof item.definition === 'string' ? item.definition : undefined,
            phoneticUs: typeof item.phoneticUs === 'string' ? item.phoneticUs : undefined,
            phoneticUk: typeof item.phoneticUk === 'string' ? item.phoneticUk : undefined,
            pos: typeof item.pos === 'string' ? item.pos : undefined,
            etymologySummary: typeof item.etymologySummary === 'string' ? item.etymologySummary : undefined,
            etymologyMnemonic: typeof item.etymologyMnemonic === 'string' ? item.etymologyMnemonic : undefined,
            chapter: typeof item.chapter === 'string' ? item.chapter : undefined,
            tags: Array.isArray(item.tags) ? (item.tags as string[]) : undefined,
            userNote: typeof item.userNote === 'string' ? item.userNote : typeof item.note === 'string' ? item.note : undefined,
            sourceTitle: typeof item.sourceTitle === 'string' ? item.sourceTitle : undefined,
            sourceUrl: typeof item.sourceUrl === 'string' ? item.sourceUrl : undefined,
            sourceDomain: typeof item.sourceDomain === 'string' ? item.sourceDomain : undefined,
            customContextEn:
              typeof item.customContextEn === 'string'
                ? item.customContextEn
                : typeof item.contextSentence === 'string'
                  ? item.contextSentence
                  : undefined,
            customContextZh:
              typeof item.customContextZh === 'string'
                ? item.customContextZh
                : typeof item.contextSentenceZh === 'string'
                  ? item.contextSentenceZh
                  : undefined,
            status:
              item.status === 'new' || item.status === 'learning' || item.status === 'mastered'
                ? item.status
                : undefined,
            lookupCount: typeof item.lookupCount === 'number' ? item.lookupCount : undefined,
            reviewCount: typeof item.reviewCount === 'number' ? item.reviewCount : undefined,
            nextReviewAt: typeof item.nextReviewAt === 'number' ? item.nextReviewAt : undefined,
          });
          importedCount += 1;
        } catch {
          // skip malformed entry
        }
      }

      return res.json({
        ok: true,
        importedCount,
        booksCreated,
        books: ecdictDb.listWordbooks(),
        sqlite: ecdictDb.getSqliteMeta(),
      });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '导入词库快照失败' });
    }
  });

  return router;
}
