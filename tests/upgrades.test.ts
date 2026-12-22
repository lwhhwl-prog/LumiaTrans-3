import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../server';
import { LocalEcdictSqlite } from '../src/lib/ecdictDb';
import { analyzeOfflineEtymology, sanitizeEtymologyPayload } from '../src/server/services/etymologyService';

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createApiApp>['listen']> | null = null;

beforeAll(async () => {
  const app = createApiApp({ warmCaches: false });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server!.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
});

describe('v3.1.2 Single-Machine Upgrades & Hardening', () => {
  it('GET /api/health/channels monitors edge-tts alongside bing, google, and dict', async () => {
    const res = await fetch(`${baseUrl}/api/health/channels`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { channels: Record<string, { status: string }> };
    expect(data.channels).toHaveProperty('bing');
    expect(data.channels).toHaveProperty('google');
    expect(data.channels).toHaveProperty('dict');
    expect(data.channels).toHaveProperty('edge-tts');

    const resetRes = await fetch(`${baseUrl}/api/health/channels/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'edge-tts' }),
    });
    expect(resetRes.status).toBe(200);
    const resetData = (await resetRes.json()) as { ok: boolean; channels: Record<string, { status: string }> };
    expect(resetData.ok).toBe(true);
    expect(resetData.channels['edge-tts'].status).toBe('healthy');
  });

  it('POST /api/list-models validates missing and insecure remote endpoints', async () => {
    const missingRes = await fetch(`${baseUrl}/api/list-models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(missingRes.status).toBe(400);

    const insecureRemoteRes = await fetch(`${baseUrl}/api/list-models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: 'http://example.com/v1' }),
    });
    expect(insecureRemoteRes.status).toBe(400);
  });

  it('returns structured 400 JSON on malformed JSON request bodies', async () => {
    const res = await fetch(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type') || '').toContain('application/json');
    const data = (await res.json()) as { error: string };
    expect(data.error).toContain('JSON');
  });

  it('supports GET and POST /api/vocab/snapshot round-trip compatible with Chrome Extension snapshots', async () => {
    const exportRes = await fetch(`${baseUrl}/api/vocab/snapshot`);
    expect(exportRes.status).toBe(200);
    const snap = (await exportRes.json()) as {
      schema: string;
      books: Array<{ id: string; name: string }>;
      vocab: { entries: unknown[] };
      entries: unknown[];
    };
    expect(snap.schema).toBe('lumina-vocab-snapshot-v1');
    expect(Array.isArray(snap.books)).toBe(true);
    expect(Array.isArray(snap.vocab?.entries)).toBe(true);

    // Import Chrome Extension full snapshot format
    const extSnapshot = {
      schema: 'lumina-full-snapshot-v1',
      vocab: {
        entries: [
          {
            word: 'ephemeral',
            translation: 'adj. 短暂的；转瞬即逝的',
            phoneticUs: '/ɪˈfem.ər.əl/',
            status: 'learning',
            userNote: 'Synced from Chrome Extension snapshot test',
          },
        ],
      },
    };
    const importRes = await fetch(`${baseUrl}/api/vocab/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshot: extSnapshot, targetBookId: 'my-favorites' }),
    });
    expect(importRes.status).toBe(200);
    const importData = (await importRes.json()) as { ok: boolean; importedCount: number };
    expect(importData.ok).toBe(true);
    expect(importData.importedCount).toBe(1);
  });

  it('LocalEcdictSqlite.close() performs safe WAL checkpoint and is idempotent', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-ecdict-close-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');
    try {
      const db = new LocalEcdictSqlite(dbPath);
      expect(db.listWordbooks().length).toBeGreaterThan(0);
      expect(() => db.close()).not.toThrow();
      expect(() => db.close()).not.toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('extracted etymologyService decomposes words and sanitizes AI payloads', () => {
    const res = analyzeOfflineEtymology('infrastructure');
    expect(res.hasEtymology).toBe(true);
    expect(res.parts.length).toBeGreaterThanOrEqual(2);
    expect(res.summary).toContain('infra-');

    const sanitized = sanitizeEtymologyPayload(
      {
        hasEtymology: true,
        parts: [{ part: 'sub-', kind: 'prefix', meaning: 'under' }],
        cognates: [
          { word: 'substantial', gloss: 'self should be filtered' },
          { word: 'substance', gloss: '实质' },
        ],
        mnemonic: 'under + stand',
      },
      'substantial',
      'ai',
    );
    expect(sanitized.cognates.map((c) => c.word)).toEqual(['substance']);
  });
});
