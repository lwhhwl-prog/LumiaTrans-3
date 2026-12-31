import 'dotenv/config';
import express from 'express';
import path from 'path';
import zlib from 'zlib';
import { closeEcdictDb, getEcdictDb } from './src/lib/ecdictDb';
import { SUPPORTED_LANGUAGES } from './src/shared/languages/index';
import { providerCircuitBreaker } from './src/server/providers/freeProviders';
import { createDocAndHealthRouter } from './src/server/routes/docAndHealthRoutes';
import { createTranslationRouter } from './src/server/routes/translationRoutes';
import { createInsightRouter } from './src/server/routes/insightRoutes';
import { createVocabRouter } from './src/server/routes/vocabRoutes';
import { createTtsRouter } from './src/server/routes/ttsRoutes';
import { createExtensionRouter } from './src/server/routes/extensionRoutes';
import {
  sanitizeDeepSeekThinking,
  sanitizeExportHttpsUrl,
  sanitizeModelId,
  sanitizeQwenThinking,
} from './src/server/services/llmService';
import { lookupAndCacheRemoteDictWord } from './src/server/services/wordLookupService';
import { LUMINA_VERSION } from './src/shared/version';

const PORT = 3000;

export function createApiApp(options?: { warmCaches?: boolean }): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10mb' }));

  // Lightweight sliding-window rate guard for upstream API routes (generous burst for active readers)
  const apiRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const RATE_WINDOW_MS = 60_000;
  const RATE_MAX_REQUESTS = 180;
  const RATE_LIMITED_PATHS = new Set([
    '/api/translate',
    '/api/translate-stream',
    '/api/translate-batch',
    '/api/explain',
    '/api/tts',
    '/api/test-model',
    '/api/list-models',
    '/api/word-insights',
    '/api/vocab-enrich',
    '/api/doc/fetch-url',
    '/api/doc/ocr-page',
  ]);

  const checkRateLimit = (ip: string): boolean => {
    const now = Date.now();
    if (apiRateBuckets.size > 500) {
      for (const [k, v] of apiRateBuckets) {
        if (now >= v.resetAt) apiRateBuckets.delete(k);
      }
    }
    const bucket = apiRateBuckets.get(ip);
    if (!bucket || now >= bucket.resetAt) {
      apiRateBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
      return true;
    }
    if (bucket.count >= RATE_MAX_REQUESTS) return false;
    bucket.count += 1;
    return true;
  };

  // Baseline security headers (iframe-safe) + non-blocking async gzip compression for large JSON API responses
  // (explicitly bypasses binary /api/extension/download to keep Content-Encoding: identity)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    if (
      (req.method === 'POST' && RATE_LIMITED_PATHS.has(req.path)) ||
      (req.method === 'GET' && req.path === '/api/doc/image-proxy')
    ) {
      const clientIp = req.ip || req.socket.remoteAddress || 'local';
      if (!checkRateLimit(clientIp)) {
        return res.status(429).json({ error: '请求过于频繁，请稍候几秒再试。' });
      }
    }

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const isBinaryDownload =
      (req.path === '/api/extension/download' ||
        req.path === '/api/skills/download' ||
        req.path === '/api/vocab/sqlite/download') &&
      req.query.encoding !== 'base64';
    if (!isBinaryDownload && req.path.startsWith('/api/') && /\bgzip\b/i.test(acceptEncoding)) {
      const origJson = res.json.bind(res);
      res.json = ((body: unknown) => {
        if (res.headersSent) return res;
        const jsonBuf = Buffer.from(JSON.stringify(body), 'utf-8');
        if (jsonBuf.length < 1024) {
          return origJson(body);
        }
        zlib.gzip(jsonBuf, { level: 4 }, (err, gz) => {
          if (res.headersSent) return;
          if (err) {
            origJson(body);
            return;
          }
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(gz.length));
          res.send(gz);
        });
        return res;
      }) as typeof res.json;
    }
    next();
  });

  app.get('/api/capabilities', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.json({
      version: LUMINA_VERSION,
      gemini: Boolean(process.env.GEMINI_API_KEY),
      deepseek: Boolean(process.env.DEEPSEEK_API_KEY),
      qwen: Boolean(process.env.QWEN_API_KEY),
      youdao: Boolean(process.env.YOUDAO_APP_KEY?.trim() && process.env.YOUDAO_APP_SECRET?.trim()),
      customOpenAi: Boolean(process.env.CUSTOM_OPENAI_API_KEY?.trim()),
      bing: true,
      google: true,
      googleCloudTts: Boolean(
        process.env.GOOGLE_CLOUD_TTS_SERVICE_ACCOUNT_JSON?.trim() || process.env.GOOGLE_CLOUD_TTS_API_KEY?.trim(),
      ),
      geminiTtsReady: Boolean(process.env.GEMINI_API_KEY),
      ocrReady: Boolean(process.env.GEMINI_API_KEY),
      edgeTtsReady: true,
      supportedLanguages: SUPPORTED_LANGUAGES.map((l) => l.code),
      channelHealth: providerCircuitBreaker.getSnapshot(['bing', 'google', 'dict', 'edge-tts']),
    });
  });

  // Mount modular routers
  app.use(createDocAndHealthRouter());
  app.use(createTranslationRouter());
  app.use(createInsightRouter());
  app.use(createVocabRouter({ lookupAndCacheRemoteDictWord }));
  app.use(createTtsRouter({ sanitizeModelId }));
  app.use(
    createExtensionRouter(
      {
        sanitizeModelId,
        sanitizeDeepSeekThinking,
        sanitizeQwenThinking,
        sanitizeExportHttpsUrl,
      },
      options?.warmCaches !== false,
    ),
  );

  // Serve PDF.js CJK CMaps & standard fonts locally for zero-upload offline PDF parsing
  app.use(
    '/pdfjs/cmaps',
    express.static(path.resolve(process.cwd(), 'node_modules/pdfjs-dist/cmaps'), {
      maxAge: '7d',
    }),
  );
  app.use(
    '/pdfjs/standard_fonts',
    express.static(path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts'), {
      maxAge: '7d',
    }),
  );

  // Global Express JSON/body error handler so malformed payloads return clean JSON instead of HTML stack traces
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    const errObj = err as { status?: number; statusCode?: number; type?: string; message?: string };
    const status = errObj?.status || errObj?.statusCode || 500;
    if (errObj?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: '请求体 JSON 格式无效，请检查后重试。' });
    }
    if (errObj?.type === 'entity.too.large') {
      return res.status(413).json({ error: '请求体体积超出限制（最大 10 MB）。' });
    }
    return res.status(status).json({ error: errObj?.message || '服务器内部错误' });
  });

  return app;
}

async function startServer() {
  const app = createApiApp({ warmCaches: false });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
      }),
    );
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Lumina Translate server listening on http://localhost:${PORT}`);
    // Defer SQLite ECDICT hydration until after port 3000 is accepting connections
    setTimeout(() => {
      try {
        getEcdictDb();
      } catch (err) {
        console.warn('[ecdictDb] Deferred startup init warning:', err);
      }
    }, 1_500).unref();
  });

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Lumina] 收到 ${signal}，正在安全落盘 SQLite WAL 并退出...`);
    server.close(() => {
      closeEcdictDb();
      process.exit(0);
    });
    setTimeout(() => {
      closeEcdictDb();
      process.exit(0);
    }, 3_000).unref();
  };

  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

const isDirectEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(process.cwd(), 'server.ts');

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('[Lumina] Failed to start server:', err);
    process.exit(1);
  });
}
