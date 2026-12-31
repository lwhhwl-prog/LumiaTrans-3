import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { createApiApp } from '../server';
import { providerCircuitBreaker } from '../src/server/providers/freeProviders';
import { LUMINA_VERSION, incrementPatchVersion } from '../src/shared/version';

describe('Backend Express API integration routes', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = createApiApp({ warmCaches: false });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('GET /api/capabilities returns current LUMINA_VERSION and 7 supported languages', async () => {
    expect(incrementPatchVersion('3.1.1')).toBe('3.1.2');
    const res = await fetch(`${baseUrl}/api/capabilities`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      version: string;
      supportedLanguages: string[];
      ocrReady: boolean;
    };
    expect(data.version).toBe(LUMINA_VERSION);
    expect(data.supportedLanguages).toEqual([
      'zh-CN',
      'en-US',
      'ja-JP',
      'ko-KR',
      'fr-FR',
      'de-DE',
      'es-ES',
    ]);
    expect(typeof data.ocrReady).toBe('boolean');
  });

  it('GET /api/health/channels and POST /api/health/channels/reset expose and clear circuit state', async () => {
    providerCircuitBreaker.reset();
    providerCircuitBreaker.recordFailure('google', new Error('Request timed out'));
    providerCircuitBreaker.recordFailure('google', new Error('Request timed out'));
    providerCircuitBreaker.recordFailure('google', new Error('Request timed out'));

    const res1 = await fetch(`${baseUrl}/api/health/channels`);
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as { channels: Record<string, { status: string }> };
    expect(body1.channels.google.status).toBe('open');

    const resetRes = await fetch(`${baseUrl}/api/health/channels/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'google' }),
    });
    expect(resetRes.status).toBe(200);
    const body2 = (await resetRes.json()) as { channels: Record<string, { status: string }> };
    expect(body2.channels.google.status).toBe('healthy');
  });

  it('POST /api/translate falls back from Google to Bing on network failure for Japanese -> Chinese', async () => {
    providerCircuitBreaker.reset();
    const realFetch = globalThis.fetch;
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(baseUrl)) {
        return realFetch(input, init);
      }
      if (url.includes('translate.googleapis.com')) {
        return Promise.reject(new Error('fetch failed ECONNREFUSED'));
      }
      if (url.includes('edge.microsoft.com/translate/translatetext')) {
        return Promise.resolve(
          new Response(JSON.stringify([{ translations: [{ text: '你好，世界' }] }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected outbound URL in test: ${url}`));
    });

    try {
      const res = await realFetch(`${baseUrl}/api/translate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'こんにちは世界',
          provider: 'google',
          targetLang: 'zh-CN',
        }),
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        translatedText: string;
        sourceLang: string;
        targetLang: string;
        provider: string;
        fallbackFrom?: string;
        fallbackNotice?: string;
      };
      expect(data.translatedText).toBe('你好，世界');
      expect(data.sourceLang).toBe('ja-JP');
      expect(data.targetLang).toBe('zh-CN');
      expect(data.provider).toBe('bing');
      expect(data.fallbackFrom).toBe('google');
      expect(data.fallbackNotice).toContain('必应');
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('POST /api/translate-stream emits SSE delta and done when Google falls back to Bing', async () => {
    providerCircuitBreaker.reset();
    const realFetch = globalThis.fetch;
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(baseUrl)) {
        return realFetch(input, init);
      }
      if (url.includes('translate.googleapis.com')) {
        return Promise.reject(new Error('Request timed out'));
      }
      if (url.includes('edge.microsoft.com/translate/translatetext')) {
        return Promise.resolve(
          new Response(JSON.stringify([{ translations: [{ text: 'Bonjour le monde' }] }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected outbound URL in test: ${url}`));
    });

    try {
      const res = await realFetch(`${baseUrl}/api/translate-stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'Hello world',
          provider: 'google',
          targetLang: 'fr-FR',
        }),
      });
      expect(res.status).toBe(200);
      const sseText = await res.text();
      expect(sseText).toContain('event: done');
      expect(sseText).toContain('Bonjour le monde');
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('POST /api/doc/fetch-url blocks loopback, private, IPv6-mapped, metadata IPs, and non-HTTP schemes', async () => {
    const blockedUrls = [
      'http://127.0.0.1:3000/api/capabilities',
      'http://localhost:8080/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/internal',
      'http://[::1]:3000/api/capabilities',
      'http://[::ffff:7f00:1]/',
      'http://[fe80::1]/',
      'file:///etc/passwd',
    ];
    for (const url of blockedUrls) {
      const res = await fetch(`${baseUrl}/api/doc/fetch-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      expect(res.status).toBe(400);
      const data = (await res.json()) as { error: string };
      expect(data.error).toBeTruthy();
    }
  });

  it('POST /api/translate-stream returns 424 JSON before opening SSE when Youdao credentials are missing', async () => {
    const prevKey = process.env.YOUDAO_APP_KEY;
    const prevSecret = process.env.YOUDAO_APP_SECRET;
    delete process.env.YOUDAO_APP_KEY;
    delete process.env.YOUDAO_APP_SECRET;
    try {
      const res = await fetch(`${baseUrl}/api/translate-stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'hello',
          provider: 'youdao',
          targetLang: 'zh-CN',
        }),
      });
      expect(res.status).toBe(424);
      const data = (await res.json()) as { missingEnv?: string; error?: string };
      expect(data.missingEnv).toBe('YOUDAO_APP_KEY / YOUDAO_APP_SECRET');
    } finally {
      if (prevKey !== undefined) process.env.YOUDAO_APP_KEY = prevKey;
      if (prevSecret !== undefined) process.env.YOUDAO_APP_SECRET = prevSecret;
    }
  });

  it('POST /api/doc/ocr-page validates missing image payload with 400', async () => {
    const res = await fetch(`${baseUrl}/api/doc/ocr-page`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageNumber: 1 }),
    });
    expect(res.status).toBe(400);
  });
});
