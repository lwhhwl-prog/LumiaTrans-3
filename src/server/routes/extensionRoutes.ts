/**
 * Lumina Translate — Modular Chrome Extension Inspector, ZIP Packager & Skills Kit Routes
 */

import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { assembleStandardZip, prepareZipEntry, type PreparedZipEntry } from '../../lib/standardZip';
import { normalizeVoicePersona } from '../../lib/bilingualTts';
import { DEFAULT_EDGE_VOICE, normalizeEdgeVoice } from '../../lib/edgeTts';
import { getEcdictDb } from '../../lib/ecdictDb';
import { DEFAULT_PROVIDER_ENDPOINTS, type ServerProvider } from '../../lib/endpointGuard';
import { ALLOWED_TARGET_LANG_SET, normalizeSourceLang } from '../../shared/languages/index';
import { sanitizeSiteRules } from '../../shared/siteRules/index';
import { LUMINA_VERSION } from '../../shared/version';

const EXTENSION_DIR = path.resolve(process.cwd(), 'chrome-extension');

const ALLOWED_EXTENSION_FILES = [
  'manifest.json',
  'edge-tts-rules.json',
  'config-defaults.js',
  'lumina-core.js',
  'doc-parser.js',
  'background.js',
  'bg-translate.js',
  'bg-dict.js',
  'bg-tts.js',
  'bg-vocab.js',
  'bg-snapshot-ocr.js',
  'content.js',
  'offscreen.html',
  'offscreen.js',
  'popup.html',
  'popup.js',
  'reader.html',
  'reader.js',
  'reader-rich-render.js',
  'reader-pdf-view.js',
  'reader-export.js',
  'reader-explain.js',
  'vocab.html',
  'vocab.js',
  'offline-library.js',
  'options.html',
  'options.js',
  'README.md',
  'GEMINI_VIDEO_PROMPT.md',
] as const;

const VENDOR_BUNDLE_SOURCES: ReadonlyArray<{ zipPath: string; diskPath: string; storeOnly?: boolean }> = [
  { zipPath: 'vendor/jszip.min.js', diskPath: path.resolve(process.cwd(), 'node_modules/jszip/dist/jszip.min.js') },
  { zipPath: 'vendor/pdf.min.mjs', diskPath: path.resolve(process.cwd(), 'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs') },
  { zipPath: 'vendor/pdf.worker.min.mjs', diskPath: path.resolve(process.cwd(), 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs') },
  { zipPath: 'vendor/katex/katex.min.js', diskPath: path.resolve(process.cwd(), 'node_modules/katex/dist/katex.min.js') },
  { zipPath: 'vendor/katex/katex.min.css', diskPath: path.resolve(process.cwd(), 'node_modules/katex/dist/katex.min.css') },
];

const ALLOWED_PROVIDERS = new Set<ServerProvider>([
  'gemini',
  'deepseek',
  'qwen',
  'youdao',
  'bing',
  'google',
  'custom-openai',
]);
const ALLOWED_STYLES = new Set(['natural', 'concise', 'academic', 'business']);
const ALLOWED_TRIGGERS = new Set(['icon', 'instant', 'alt']);
const ALLOWED_THEMES = new Set(['adaptive', 'light', 'dark']);
const ALLOWED_TTS_ENGINES = new Set([
  'edge-tts',
  'google-free-tts',
  'baidu-free-tts',
  'google-cloud-tts',
  'gemini-tts',
]);

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function generateCrystalIconPng(size: number): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const half = (size - 1) / 2;
  const cornerRadius = size * 0.24;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0;
    for (let x = 0; x < size; x++) {
      const px = rowOffset + 1 + x * 4;
      const dx = Math.abs(x - half) - (half - cornerRadius);
      const dy = Math.abs(y - half) - (half - cornerRadius);
      const dist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - cornerRadius;

      if (dist > 0.8) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const alpha = Math.max(0, Math.min(1, 0.8 - dist));
      const nx = x / size;
      const ny = y / size;

      let r = 24 + nx * 36 + (1 - ny) * 32;
      let g = 112 + (1 - ny) * 58 + nx * 24;
      let b = 228 + (1 - ny) * 24;

      const sheen = Math.exp(-Math.pow((ny - 0.16) / 0.14, 2)) * 0.42;
      r += (255 - r) * sheen;
      g += (255 - g) * sheen;
      b += (255 - b) * sheen;

      const cx = Math.abs(nx - 0.5);
      const cy = Math.abs(ny - 0.5);
      const diamond = cx + cy;
      if (diamond < 0.26) {
        const inner = Math.max(0, Math.min(1, (0.26 - diamond) * 22));
        r = r * (1 - inner) + 255 * inner;
        g = g * (1 - inner) + 255 * inner;
        b = b * (1 - inner) + 255 * inner;
      }

      raw[px] = Math.round(Math.min(255, Math.max(0, r)));
      raw[px + 1] = Math.round(Math.min(255, Math.max(0, g)));
      raw[px + 2] = Math.round(Math.min(255, Math.max(0, b)));
      raw[px + 3] = Math.round(alpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', zlib.deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const CRYSTAL_ICON_ZIP_ENTRIES: PreparedZipEntry[] = [
  prepareZipEntry({ name: 'icons/icon16.png', data: generateCrystalIconPng(16), storeOnly: true }),
  prepareZipEntry({ name: 'icons/icon48.png', data: generateCrystalIconPng(48), storeOnly: true }),
  prepareZipEntry({ name: 'icons/icon128.png', data: generateCrystalIconPng(128), storeOnly: true }),
];

let cachedVendorZipEntries: PreparedZipEntry[] | null = null;
async function getVendorPreparedZipEntries(): Promise<PreparedZipEntry[]> {
  if (cachedVendorZipEntries) return cachedVendorZipEntries;
  const extraSources: Array<{ zipPath: string; diskPath: string; storeOnly?: boolean }> = [];
  const katexFontsDir = path.resolve(process.cwd(), 'node_modules/katex/dist/fonts');
  if (fs.existsSync(katexFontsDir)) {
    const fontFiles = fs.readdirSync(katexFontsDir).filter((f) => f.endsWith('.woff2')).sort();
    for (const fontFile of fontFiles) {
      extraSources.push({
        zipPath: `vendor/katex/fonts/${fontFile}`,
        diskPath: path.join(katexFontsDir, fontFile),
        storeOnly: true,
      });
    }
  }
  const pdfCmapsDir = path.resolve(process.cwd(), 'node_modules/pdfjs-dist/cmaps');
  if (fs.existsSync(pdfCmapsDir)) {
    const cmapFiles = fs.readdirSync(pdfCmapsDir).filter((f) => f.endsWith('.bcmap')).sort();
    for (const cmapFile of cmapFiles) {
      extraSources.push({
        zipPath: `vendor/pdfjs/cmaps/${cmapFile}`,
        diskPath: path.join(pdfCmapsDir, cmapFile),
      });
    }
  }
  const pdfStdFontsDir = path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts');
  if (fs.existsSync(pdfStdFontsDir)) {
    const stdFontFiles = fs
      .readdirSync(pdfStdFontsDir)
      .filter((f) => fs.statSync(path.join(pdfStdFontsDir, f)).isFile())
      .sort();
    for (const fontFile of stdFontFiles) {
      extraSources.push({
        zipPath: `vendor/pdfjs/standard_fonts/${fontFile}`,
        diskPath: path.join(pdfStdFontsDir, fontFile),
      });
    }
  }
  const allSources = [...VENDOR_BUNDLE_SOURCES, ...extraSources];
  const loaded = await Promise.all(
    allSources.map(async (entry) => {
      const [buf, stat] = await Promise.all([
        fs.promises.readFile(entry.diskPath),
        fs.promises.stat(entry.diskPath),
      ]);
      return prepareZipEntry({
        name: entry.zipPath,
        data: buf,
        mtime: stat.mtime,
        storeOnly: entry.storeOnly,
      });
    }),
  );
  cachedVendorZipEntries = loaded;
  return loaded;
}

interface CachedOfflineVocabBundle {
  mtimeMs: number;
  entries: PreparedZipEntry[];
  stats: {
    bookCount: number;
    mappingCount: number;
    dictWordCount: number;
    lemmaCount: number;
  };
}

function appendShardZipEntries(entries: PreparedZipEntry[]): void {
  const shardsDir = path.join(EXTENSION_DIR, 'data', 'shards');
  if (!fs.existsSync(shardsDir)) return;
  const shardFiles = fs
    .readdirSync(shardsDir)
    .filter((f) => f === 'manifest.json' || f.endsWith('.json.gz') || f.endsWith('.json'))
    .sort();
  for (const name of shardFiles) {
    const full = path.join(shardsDir, name);
    try {
      const stat = fs.statSync(full);
      const buf = fs.readFileSync(full);
      entries.push(
        prepareZipEntry({
          name: `data/shards/${name}`,
          data: buf,
          mtime: stat.mtime,
          storeOnly: name.endsWith('.gz'),
        }),
      );
    } catch {
      // ignore missing shard
    }
  }
}

let cachedOfflineVocabBundle: CachedOfflineVocabBundle | null = null;
function getOfflineVocabPreparedZipEntries(): CachedOfflineVocabBundle {
  const db = getEcdictDb();
  const mtimeMs = db.getDbFileMtimeMs();
  const shardsDir = path.join(EXTENSION_DIR, 'data', 'shards');
  const shardManifestPath = path.join(shardsDir, 'manifest.json');
  const shardManifestMtimeMs = fs.existsSync(shardManifestPath) ? fs.statSync(shardManifestPath).mtimeMs : 0;
  const cacheKeyMtime = Math.max(mtimeMs, shardManifestMtimeMs);

  if (cachedOfflineVocabBundle && cachedOfflineVocabBundle.mtimeMs === cacheKeyMtime && cacheKeyMtime > 0) {
    return cachedOfflineVocabBundle;
  }

  let shardWordCount = 0;
  let shardLemmaCount = 0;
  if (fs.existsSync(shardManifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(shardManifestPath, 'utf-8')) as {
        totalWords?: number;
        totalLemmas?: number;
      };
      shardWordCount = Number(m.totalWords || 0);
      shardLemmaCount = Number(m.totalLemmas || 0);
    } catch {
      // ignore manifest parse error
    }
  }

  const exported = db.exportChromeExtensionOfflineBundle();
  const staticWordbooksPath = path.join(EXTENSION_DIR, 'data', 'wordbooks.json');

  if (exported.stats.dictWordCount < 5000 && fs.existsSync(staticWordbooksPath)) {
    const wbStat = fs.statSync(staticWordbooksPath);
    const staticMtimeMs = Math.max(wbStat.mtimeMs, shardManifestMtimeMs);
    if (cachedOfflineVocabBundle && cachedOfflineVocabBundle.mtimeMs === -staticMtimeMs) {
      return cachedOfflineVocabBundle;
    }
    const wbBuf = fs.readFileSync(staticWordbooksPath);
    let bookCount = 0;
    let mappingCount = 0;
    try {
      const wbParsed = JSON.parse(wbBuf.toString('utf-8')) as {
        bookCount?: number;
        mappingCount?: number;
        books?: Array<{ words?: unknown[]; groups?: unknown[][] }>;
      };
      bookCount = wbParsed.bookCount || wbParsed.books?.length || 0;
      mappingCount =
        wbParsed.mappingCount ||
        (wbParsed.books || []).reduce(
          (sum, b) =>
            sum +
            (Array.isArray(b.words)
              ? b.words.length
              : Array.isArray(b.groups)
                ? b.groups.reduce((gs, g) => gs + (Array.isArray(g) ? g.length : 0), 0)
                : 0),
          0,
        );
    } catch {
      // ignore stats parse error
    }
    const staticMtime = new Date(staticMtimeMs);
    const entries: PreparedZipEntry[] = [
      prepareZipEntry({ name: 'data/wordbooks.json', data: wbBuf, mtime: staticMtime }),
    ];
    appendShardZipEntries(entries);
    cachedOfflineVocabBundle = {
      mtimeMs: -staticMtimeMs,
      entries,
      stats: {
        bookCount,
        mappingCount,
        dictWordCount: shardWordCount || exported.stats.dictWordCount,
        lemmaCount: shardLemmaCount || exported.stats.lemmaCount,
      },
    };
    return cachedOfflineVocabBundle;
  }

  const mtime = cacheKeyMtime > 0 ? new Date(cacheKeyMtime) : new Date();
  const entries: PreparedZipEntry[] = [
    prepareZipEntry({
      name: 'data/wordbooks.json',
      data: Buffer.from(exported.wordbooksJson, 'utf-8'),
      mtime,
    }),
  ];
  appendShardZipEntries(entries);
  cachedOfflineVocabBundle = {
    mtimeMs: cacheKeyMtime,
    entries,
    stats: {
      ...exported.stats,
      dictWordCount: shardWordCount || exported.stats.dictWordCount,
      lemmaCount: shardLemmaCount || exported.stats.lemmaCount,
    },
  };
  return cachedOfflineVocabBundle;
}

const extensionFileCache = new Map<
  string,
  { mtimeMs: number; content: string; size: number; zipEntry: PreparedZipEntry }
>();

async function readExtensionFileCached(
  name: string,
): Promise<{ name: string; content: string; size: number; zipEntry: PreparedZipEntry }> {
  const resolved = path.resolve(EXTENSION_DIR, name);
  if (!resolved.startsWith(EXTENSION_DIR + path.sep)) {
    throw new Error('Invalid file path');
  }
  const stat = await fs.promises.stat(resolved);
  const cached = extensionFileCache.get(name);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return { name, content: cached.content, size: cached.size, zipEntry: cached.zipEntry };
  }
  const rawBuf = await fs.promises.readFile(resolved);
  const content = rawBuf.toString('utf-8');
  const size = rawBuf.length;
  const zipEntry = prepareZipEntry({ name, data: rawBuf, mtime: stat.mtime });
  extensionFileCache.set(name, { mtimeMs: stat.mtimeMs, content, size, zipEntry });
  return { name, content, size, zipEntry };
}

export interface ExtensionRouteHelpers {
  sanitizeModelId: (provider: ServerProvider, raw: unknown, fallback: string) => string;
  sanitizeDeepSeekThinking: (raw: unknown) => 'disabled' | 'low' | 'high' | 'max';
  sanitizeQwenThinking: (raw: unknown) => 'disabled' | 'enabled';
  sanitizeExportHttpsUrl: (raw: unknown, fallback: string, allowLocalHttp?: boolean) => string;
}

export function createExtensionRouter(helpers: ExtensionRouteHelpers, warmCaches = true): express.Router {
  const router = express.Router();

  if (warmCaches) {
    void Promise.all([
      Promise.all(ALLOWED_EXTENSION_FILES.map((name) => readExtensionFileCached(name))),
      getVendorPreparedZipEntries(),
      Promise.resolve().then(() => getOfflineVocabPreparedZipEntries()),
    ]).catch(() => {});
  }

  let cachedFilesResponse: { sig: string; etag: string; raw: Buffer; gz: Buffer } | null = null;

  router.get('/api/extension/files', async (req, res) => {
    try {
      const files = await Promise.all(
        ALLOWED_EXTENSION_FILES.map(async (name) => {
          const f = await readExtensionFileCached(name);
          const entryMeta = extensionFileCache.get(name);
          return { name: f.name, content: f.content, size: f.size, mtimeMs: entryMeta?.mtimeMs || 0 };
        }),
      );
      const sig = files.map((f) => `${f.name}:${f.mtimeMs}`).join('|');
      if (!cachedFilesResponse || cachedFilesResponse.sig !== sig) {
        const payload = { files: files.map(({ name, content, size }) => ({ name, content, size })) };
        const raw = Buffer.from(JSON.stringify(payload), 'utf-8');
        const gz = await new Promise<Buffer>((resolve, reject) => {
          zlib.gzip(raw, { level: 4 }, (err, buf) => (err ? reject(err) : resolve(buf)));
        });
        const etag = `"lumina-files-${crypto.createHash('sha1').update(sig).digest('hex').slice(0, 12)}"`;
        cachedFilesResponse = { sig, etag, raw, gz };
      }

      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('ETag', cachedFilesResponse.etag);
      res.setHeader('Vary', 'Accept-Encoding');
      if (req.headers['if-none-match'] === cachedFilesResponse.etag) {
        return res.status(304).end();
      }
      const wantsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (wantsGzip) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(cachedFilesResponse.gz.length));
        return res.status(200).send(cachedFilesResponse.gz);
      }
      res.setHeader('Content-Length', String(cachedFilesResponse.raw.length));
      return res.status(200).send(cachedFilesResponse.raw);
    } catch (error) {
      const message = error instanceof Error ? error.message : '读取扩展源码失败';
      return res.status(500).json({ error: message });
    }
  });

  const buildExtensionZip = async (body: Record<string, unknown> = {}) => {
    const provider = ALLOWED_PROVIDERS.has(body.provider as ServerProvider)
      ? (body.provider as ServerProvider)
      : 'deepseek';
    const sourceLang = normalizeSourceLang(body.sourceLang);
    const targetLang = ALLOWED_TARGET_LANG_SET.has(String(body.targetLang))
      ? String(body.targetLang)
      : 'zh-CN';
    const style = ALLOWED_STYLES.has(String(body.style)) ? String(body.style) : 'natural';
    const triggerMode = ALLOWED_TRIGGERS.has(String(body.triggerMode)) ? String(body.triggerMode) : 'icon';
    const theme = ALLOWED_THEMES.has(String(body.theme)) ? String(body.theme) : 'adaptive';
    const popoverFontSize = Math.min(20, Math.max(12, Math.round(Number(body.popoverFontSize) || 14)));
    const deepseekThinking = helpers.sanitizeDeepSeekThinking(body.deepseekThinking);
    const qwenThinking = helpers.sanitizeQwenThinking(body.qwenThinking);
    const streamingEnabled = body.streamingEnabled !== false;
    const dictOverlayWriteback = body.dictOverlayWriteback === true;
    const floatingBallEnabled = body.floatingBallEnabled !== false;
    const siteRules = sanitizeSiteRules(body.siteRules);
    const customOpenAiTemperature = Math.min(2, Math.max(0, Number(body.customOpenAiTemperature ?? 0.2)));
    const customOpenAiThinking = body.customOpenAiThinking === 'enabled' ? 'enabled' : 'disabled';
    const speakingRate = Math.min(1.5, Math.max(0.7, Number(body.speakingRate) || 1.0));
    const voicePersona = normalizeVoicePersona(body.voicePersona || body.voiceZh || body.voiceEn, 'Kore');
    const edgeVoice = normalizeEdgeVoice(body.edgeVoice || DEFAULT_EDGE_VOICE);
    const englishAccent: 'en-US' | 'en-GB' = body.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
    const ttsEngine = ALLOWED_TTS_ENGINES.has(String(body.ttsEngine)) ? String(body.ttsEngine) : 'edge-tts';
    const geminiTtsModel = helpers
      .sanitizeModelId('gemini', body.geminiTtsModel, 'gemini-3.8-flash-lite-tts')
      .replace(/:medium$/, '');
    const ttsStylePrompt = typeof body.ttsStylePrompt === 'string' ? body.ttsStylePrompt.trim().slice(0, 200) : '';

    const [extensionFiles, vendorEntries] = await Promise.all([
      Promise.all(ALLOWED_EXTENSION_FILES.map((name) => readExtensionFileCached(name))),
      getVendorPreparedZipEntries(),
    ]);

    const entries: PreparedZipEntry[] = [];

    for (const file of extensionFiles) {
      if (file.name === 'config-defaults.js') {
        const customDefaults = {
          provider,
          sourceLang,
          targetLang,
          style,
          triggerMode,
          theme,
          popoverFontSize,
          streamingEnabled,
          dictOverlayWriteback,
          floatingBallEnabled,
          siteRules,
          deepseekThinking,
          qwenThinking,
          customOpenAiTemperature,
          customOpenAiThinking,
          models: {
            gemini: helpers.sanitizeModelId('gemini', body.geminiModel, 'gemini-3.1-flash-lite').replace(/:medium$/, ''),
            deepseek: helpers.sanitizeModelId('deepseek', body.deepseekModel, 'deepseek-flash'),
            qwen: helpers.sanitizeModelId('qwen', body.qwenModel, 'qwen3.8-flash'),
            youdao: helpers.sanitizeModelId('youdao', body.youdaoDomain, 'general'),
            'custom-openai': helpers.sanitizeModelId('custom-openai', body.customOpenAiModel, 'openai/gpt-4o-mini'),
            bing: 'bing-web-free',
            google: 'gtx-free',
          },
          endpoints: {
            gemini: helpers.sanitizeExportHttpsUrl(body.geminiEndpoint, DEFAULT_PROVIDER_ENDPOINTS.gemini),
            deepseek: helpers.sanitizeExportHttpsUrl(body.deepseekEndpoint, DEFAULT_PROVIDER_ENDPOINTS.deepseek),
            qwen: helpers.sanitizeExportHttpsUrl(body.qwenEndpoint, DEFAULT_PROVIDER_ENDPOINTS.qwen),
            youdao: helpers.sanitizeExportHttpsUrl(body.youdaoEndpoint, DEFAULT_PROVIDER_ENDPOINTS.youdao),
            'custom-openai': helpers.sanitizeExportHttpsUrl(
              body.customOpenAiEndpoint,
              DEFAULT_PROVIDER_ENDPOINTS['custom-openai'],
              true,
            ),
            bing: 'https://www.bing.com/translator',
            google: 'https://translate.googleapis.com/translate_a/single',
            geminiTts: helpers.sanitizeExportHttpsUrl(body.geminiTtsEndpoint, DEFAULT_PROVIDER_ENDPOINTS.gemini),
          },
          apiKeys: {
            gemini: '',
            deepseek: '',
            qwen: '',
            'custom-openai': '',
            youdaoAppKey: '',
            youdaoAppSecret: '',
            googleTts: '',
            googleTtsServiceAccount: '',
            geminiTts: '',
          },
          tts: {
            enabled: true,
            engine: ttsEngine,
            defaultMigratedToEdge: true,
            edgeVoice,
            authMode: 'service_account',
            geminiTtsModel,
            ttsStylePrompt,
            voicePersona,
            englishAccent,
            speakingRate,
            pitch: 0,
          },
        };

        const modelsBlockStart = file.content.indexOf('const LUMINA_PROVIDER_MODELS =');
        const modelsTail =
          modelsBlockStart !== -1
            ? file.content.slice(modelsBlockStart)
            : `if (typeof globalThis !== 'undefined') {\n  globalThis.LUMINA_DEFAULTS = LUMINA_DEFAULTS;\n}\n`;

        const configCode = `// Lumina Translate — Default Configuration (Exported from Studio)\nconst LUMINA_DEFAULTS = ${JSON.stringify(customDefaults, null, 2)};\n\n${modelsTail}`;
        entries.push(prepareZipEntry({ name: file.name, data: Buffer.from(configCode, 'utf-8') }));
      } else {
        entries.push(file.zipEntry);
      }
    }

    for (const vf of vendorEntries) entries.push(vf);
    const vocabBundle = getOfflineVocabPreparedZipEntries();
    for (const vocabEntry of vocabBundle.entries) entries.push(vocabEntry);
    for (const iconEntry of CRYSTAL_ICON_ZIP_ENTRIES) entries.push(iconEntry);

    return { ...assembleStandardZip(entries), vocabStats: vocabBundle.stats };
  };

  const getExtensionVersion = async () => {
    try {
      const manifestFile = await readExtensionFileCached('manifest.json');
      const m = JSON.parse(manifestFile.content) as { version?: string };
      return m.version || LUMINA_VERSION;
    } catch {
      return LUMINA_VERSION;
    }
  };

  const sendExtensionZipResponse = async (
    req: express.Request,
    res: express.Response,
    body: Record<string, unknown>,
  ) => {
    const version = await getExtensionVersion();
    const built = await buildExtensionZip(body);
    const fileName = `Lumina-Translate-Extension-v${version}.zip`;

    if (req.query.encoding === 'base64') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.status(200).json({
        version,
        fileName,
        byteLength: built.buffer.length,
        crc32: built.crc32Hex,
        entryCount: built.entryCount,
        vocabStats: built.vocabStats,
        base64: built.buffer.toString('base64'),
      });
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Encoding', 'identity');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Lumina-Version', version);
    res.setHeader('X-Lumina-Zip-Size', String(built.buffer.length));
    res.setHeader('X-Lumina-Zip-Crc32', built.crc32Hex);
    res.setHeader('X-Lumina-Vocab-Books', String(built.vocabStats.bookCount));
    res.setHeader('X-Lumina-Vocab-Words', String(built.vocabStats.dictWordCount));
    res.setHeader('X-Lumina-Vocab-Mappings', String(built.vocabStats.mappingCount));
    res.setHeader('Content-Length', String(built.buffer.length));
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.status(200).send(built.buffer);
  };

  router.get('/api/extension/download', async (req, res) => {
    try {
      await sendExtensionZipResponse(req, res, {});
    } catch (error) {
      const message = error instanceof Error ? error.message : '打包扩展失败';
      res.status(500).json({ error: message });
    }
  });

  router.post('/api/extension/download', async (req, res) => {
    try {
      await sendExtensionZipResponse(req, res, (req.body ?? {}) as Record<string, unknown>);
    } catch (error) {
      const message = error instanceof Error ? error.message : '打包扩展失败';
      res.status(500).json({ error: message });
    }
  });

  const SKILLS_KIT_SOURCES: ReadonlyArray<{ zipPath: string; diskPath: string }> = [
    { zipPath: 'README.md', diskPath: path.resolve(process.cwd(), 'reusable-skills/README.md') },
    {
      zipPath: 'AISTUDIO_FIRST_PROMPT_TEMPLATE.md',
      diskPath: path.resolve(process.cwd(), 'reusable-skills/AISTUDIO_FIRST_PROMPT_TEMPLATE.md'),
    },
    {
      zipPath: 'ENGINEERING_LESSONS.md',
      diskPath: path.resolve(process.cwd(), 'ENGINEERING_LESSONS.md'),
    },
    {
      zipPath: 'skills/chrome-mv3-dual-runtime/SKILL.md',
      diskPath: path.resolve(process.cwd(), 'reusable-skills/skills/chrome-mv3-dual-runtime/SKILL.md'),
    },
    {
      zipPath: 'skills/local-doc-pdf-pipeline/SKILL.md',
      diskPath: path.resolve(process.cwd(), 'reusable-skills/skills/local-doc-pdf-pipeline/SKILL.md'),
    },
    {
      zipPath: 'skills/unified-free-tts/SKILL.md',
      diskPath: path.resolve(process.cwd(), 'reusable-skills/skills/unified-free-tts/SKILL.md'),
    },
    {
      zipPath: 'skills/high-perf-interactive-ui/SKILL.md',
      diskPath: path.resolve(process.cwd(), 'reusable-skills/skills/high-perf-interactive-ui/SKILL.md'),
    },
    {
      zipPath: 'skills/ux-and-security-audit/SKILL.md',
      diskPath: path.resolve(process.cwd(), 'reusable-skills/skills/ux-and-security-audit/SKILL.md'),
    },
    {
      zipPath: 'templates/standardZip.ts',
      diskPath: path.resolve(process.cwd(), 'src/lib/standardZip.ts'),
    },
    {
      zipPath: 'templates/endpointGuard.ts',
      diskPath: path.resolve(process.cwd(), 'src/lib/endpointGuard.ts'),
    },
    {
      zipPath: 'templates/circuitBreaker.ts',
      diskPath: path.resolve(process.cwd(), 'src/shared/resilience/circuitBreaker.ts'),
    },
  ];

  router.get('/api/skills/download', async (req, res) => {
    try {
      const version = await getExtensionVersion();
      const entries: PreparedZipEntry[] = await Promise.all(
        SKILLS_KIT_SOURCES.map(async (item) => {
          const [data, stat] = await Promise.all([
            fs.promises.readFile(item.diskPath),
            fs.promises.stat(item.diskPath),
          ]);
          return prepareZipEntry({ name: item.zipPath, data, mtime: stat.mtime });
        }),
      );
      const built = assembleStandardZip(entries);
      const fileName = `Lumina-AIStudio-Skills-Kit-v${version}.zip`;

      if (req.query.encoding === 'base64') {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.status(200).json({
          version,
          fileName,
          byteLength: built.buffer.length,
          crc32: built.crc32Hex,
          entryCount: built.entryCount,
          base64: built.buffer.toString('base64'),
        });
      }

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Encoding', 'identity');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Lumina-Version', version);
      res.setHeader('X-Lumina-Zip-Size', String(built.buffer.length));
      res.setHeader('X-Lumina-Zip-Crc32', built.crc32Hex);
      res.setHeader('Content-Length', String(built.buffer.length));
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      return res.status(200).send(built.buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : '打包 Skill 沉淀包失败';
      return res.status(500).json({ error: message });
    }
  });

  return router;
}
