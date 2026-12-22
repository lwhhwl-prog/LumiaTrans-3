/**
 * Lumina Translate — Document Input (URL Article Fetch & Hybrid PDF OCR) & Channel Health Routes
 */

import express from 'express';
import { providerCircuitBreaker } from '../providers/freeProviders';
import { fetchAndExtractWebArticle, fetchSafeRemoteImage } from '../services/webArticleFetcher';
import { runMultimodalPdfPageOcr, validateOcrRequestInput } from '../services/pdfOcrService';

export function createDocAndHealthRouter(): express.Router {
  const router = express.Router();

  const MONITORED_FREE_CHANNELS = ['bing', 'google', 'dict', 'edge-tts'];

  // Real-time unofficial free channel health snapshot (Bing / Google / Free Dict / Edge TTS)
  router.get('/api/health/channels', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      channels: providerCircuitBreaker.getSnapshot(MONITORED_FREE_CHANNELS),
      timestamp: Date.now(),
    });
  });

  router.post('/api/health/channels/reset', (req, res) => {
    const channel = typeof req.body?.channel === 'string' ? req.body.channel.trim().slice(0, 32) : undefined;
    providerCircuitBreaker.reset(channel || undefined);
    res.json({
      ok: true,
      channels: providerCircuitBreaker.getSnapshot(MONITORED_FREE_CHANNELS),
    });
  });

  // Safe webpage URL article fetcher for Bilingual Document Reader
  router.post('/api/doc/fetch-url', async (req, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!rawUrl) {
        return res.status(400).json({ error: '请输入要抓取的网页链接（http:// 或 https://）' });
      }
      const article = await fetchAndExtractWebArticle(rawUrl);
      return res.json(article);
    } catch (err) {
      const statusCode =
        typeof err === 'object' &&
        err !== null &&
        'statusCode' in err &&
        typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 500;
      const message = err instanceof Error ? err.message : '抓取网页正文失败';
      return res.status(statusCode).json({ error: message });
    }
  });

  // Safe local anti-hotlink image proxy for Web Article & Markdown Bilingual Reader
  router.get('/api/doc/image-proxy', async (req, res) => {
    try {
      const rawUrl = typeof req.query?.url === 'string' ? req.query.url.trim() : '';
      const rawReferer = typeof req.query?.referer === 'string' ? req.query.referer.trim() : '';
      if (!rawUrl) {
        return res.status(400).json({ error: '缺少图片链接参数。' });
      }
      const { buffer, mimeType } = await fetchSafeRemoteImage(rawUrl, rawReferer || undefined);
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(buffer.byteLength));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.send(buffer);
    } catch (err) {
      const statusCode =
        typeof err === 'object' &&
        err !== null &&
        'statusCode' in err &&
        typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 502;
      const message = err instanceof Error ? err.message : '图片代理加载失败';
      return res.status(statusCode).json({ error: message });
    }
  });

  // Hybrid Scanned PDF on-demand multimodal OCR endpoint
  router.post('/api/doc/ocr-page', async (req, res) => {
    try {
      const validation = validateOcrRequestInput((req.body ?? {}) as Record<string, unknown>);
      if (!validation.ok) {
        return res.status(400).json({ error: validation.error });
      }
      const result = await runMultimodalPdfPageOcr({
        pageNumber: validation.pageNumber,
        mimeType: validation.mimeType,
        base64Data: validation.base64Data,
        langHint: validation.langHint,
      });
      return res.json(result);
    } catch (err) {
      const statusCode =
        typeof err === 'object' &&
        err !== null &&
        'statusCode' in err &&
        typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 500;
      const missingEnv =
        typeof err === 'object' && err !== null && 'missingEnv' in err
          ? String((err as { missingEnv?: unknown }).missingEnv || '')
          : undefined;
      const message = err instanceof Error ? err.message : '页面视觉 OCR 识别失败';
      return res.status(statusCode).json({ error: message, ...(missingEnv ? { missingEnv } : {}) });
    }
  });

  return router;
}
