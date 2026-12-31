/**
 * Lumina Translate — Safe Server-Side Web Article Fetcher
 * Validates public HTTP(S) URLs, blocks loopback/private/metadata IP ranges (including after DNS resolution
 * and across redirects), limits response size & timeout, and extracts clean structured article blocks.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { isDisallowedServerHost } from '../../lib/endpointGuard';
import { extractArticleFromHtml, type ExtractedWebArticle } from '../../shared/doc/epubAndArticle';

const MAX_REDIRECTS = 6;
const MAX_HTML_BYTES = 8 * 1024 * 1024; // 8 MB cap for long articles & SSR pages
const FETCH_TIMEOUT_MS = 18_000;

const ARTICLE_FETCH_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const WIKIMEDIA_COMPLIANT_UA =
  'LuminaTranslate/3.1 (https://lumina-translate.app; Bilingual Document Reader)';

function selectFetchUserAgent(hostname: string): string {
  if (/(?:^|\.)(?:wikipedia|wikimedia|wiktionary|wikibooks|wikisource|wikiquote|wikinews|wikiversity|wikidata)\.org$/i.test(hostname)) {
    return WIKIMEDIA_COMPLIANT_UA;
  }
  return ARTICLE_FETCH_UA;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleaned) return true;

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    const zoneStripped = cleaned.split('%')[0];
    // Handle dotted-quad IPv4 tail inside IPv6 (e.g. ::ffff:127.0.0.1 or 0:0:0:0:0:ffff:127.0.0.1)
    let normalizedV6 = zoneStripped;
    const dottedMatch = normalizedV6.match(/^(.*):(\d+\.\d+\.\d+\.\d+)$/);
    if (dottedMatch && net.isIPv4(dottedMatch[2])) {
      const octets = dottedMatch[2].split('.').map(Number);
      const hi = ((octets[0] << 8) | octets[1]).toString(16);
      const lo = ((octets[2] << 8) | octets[3]).toString(16);
      normalizedV6 = `${dottedMatch[1]}:${hi}:${lo}`;
    }

    // Expand :: shorthand into 8 full 16-bit hextets
    const sides = normalizedV6.split('::');
    if (sides.length > 2) return true;
    let groups: number[];
    if (sides.length === 2) {
      const left = sides[0] ? sides[0].split(':') : [];
      const right = sides[1] ? sides[1].split(':') : [];
      const missing = 8 - (left.length + right.length);
      if (missing < 0) return true;
      groups = [...left, ...Array(missing).fill('0'), ...right].map((g) => parseInt(g || '0', 16));
    } else {
      const parts = normalizedV6.split(':');
      if (parts.length !== 8) return true;
      groups = parts.map((g) => parseInt(g || '0', 16));
    }
    if (groups.length !== 8 || groups.some((n) => !Number.isFinite(n) || n < 0 || n > 0xffff)) {
      return true;
    }

    const allZeroPrefix6 = groups.slice(0, 6).every((g) => g === 0);
    // Unspecified (::) and loopback (::1)
    if (allZeroPrefix6 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) return true;
    // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96)
    const allZeroPrefix5 = groups.slice(0, 5).every((g) => g === 0);
    if (allZeroPrefix5 && (groups[5] === 0xffff || groups[5] === 0)) {
      const a = (groups[6] >> 8) & 0xff;
      const b = groups[6] & 0xff;
      const c = (groups[7] >> 8) & 0xff;
      const d = groups[7] & 0xff;
      return isPrivateOrReservedIp(`${a}.${b}.${c}.${d}`);
    }
    // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
    const first = groups[0];
    if ((first & 0xfe00) === 0xfc00) return true;
    if ((first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xff00) === 0xff00) return true;
    // 6to4 (2002::/16) embedding private IPv4
    if (first === 0x2002) {
      const a = (groups[1] >> 8) & 0xff;
      const b = groups[1] & 0xff;
      const c = (groups[2] >> 8) & 0xff;
      const d = groups[2] & 0xff;
      if (isPrivateOrReservedIp(`${a}.${b}.${c}.${d}`)) return true;
    }
    return false;
  }

  return true;
}

export async function validatePublicArticleUrl(
  rawUrl: string,
  options?: { skipDnsLookup?: boolean },
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: '网页链接格式无效，请输入完整的 http:// 或 https:// 网址。' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '仅支持抓取 http:// 或 https:// 公开网页链接。' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '网页链接不允许内嵌账号密码凭据。' };
  }
  if (isDisallowedServerHost(parsed.hostname)) {
    return { ok: false, error: '出于安全限制，不允许抓取本地、内网或原始 IP 地址。' };
  }

  if (!options?.skipDnsLookup) {
    try {
      const addresses = await dns.lookup(parsed.hostname, { all: true });
      if (!addresses || addresses.length === 0) {
        return { ok: false, error: '无法解析该网页域名，请检查网址是否正确。' };
      }
      for (const addr of addresses) {
        if (isPrivateOrReservedIp(addr.address)) {
          return { ok: false, error: '该域名解析至受限的内网地址，已拒绝抓取。' };
        }
      }
    } catch {
      return { ok: false, error: '域名解析失败，请检查网络连接或确认网址拼写无误。' };
    }
  }

  return { ok: true, url: parsed };
}

function detectResponseCharset(contentType: string, rawBytes: Uint8Array): string {
  const headerMatch = /charset\s*=\s*["']?([a-z0-9._-]+)/i.exec(contentType || '');
  if (headerMatch?.[1]) {
    const label = headerMatch[1].toLowerCase();
    if (label === 'gb2312' || label === 'gbk') return 'gb18030';
    return label;
  }
  const headAscii = Buffer.from(rawBytes.subarray(0, Math.min(rawBytes.byteLength, 4096))).toString('latin1');
  const metaMatch =
    /<meta\b[^>]*charset\s*=\s*["']?\s*([a-z0-9._-]+)/i.exec(headAscii) ||
    /<meta\b[^>]*content\s*=\s*["'][^"']*charset=([a-z0-9._-]+)/i.exec(headAscii);
  if (metaMatch?.[1]) {
    const label = metaMatch[1].toLowerCase();
    if (label === 'gb2312' || label === 'gbk') return 'gb18030';
    return label;
  }
  return 'utf-8';
}

function decodeHtmlBuffer(rawBytes: Uint8Array, contentType: string): string {
  const charset = detectResponseCharset(contentType, rawBytes);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(rawBytes);
  } catch {
    return Buffer.from(rawBytes).toString('utf-8');
  }
}

async function readResponseWithCap(resp: Response, maxBytes: number, contentType: string): Promise<string> {
  const contentLength = Number(resp.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    throw Object.assign(new Error('目标网页体积过大（超过 8 MB），请改用本地导出 HTML/TXT 导入。'), { statusCode: 413 });
  }
  if (!resp.body) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw Object.assign(new Error('目标网页体积过大（超过 8 MB）。'), { statusCode: 413 });
    }
    return decodeHtmlBuffer(buf, contentType);
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw Object.assign(new Error('目标网页体积过大（超过 8 MB），已中止读取。'), { statusCode: 413 });
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  return decodeHtmlBuffer(merged, contentType);
}

export async function fetchAndExtractWebArticle(
  rawUrl: string,
  options?: { skipDnsLookup?: boolean },
): Promise<ExtractedWebArticle> {
  let currentUrlStr = rawUrl.trim();
  let finalResp: Response | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await validatePublicArticleUrl(currentUrlStr, options);
    if (!check.ok) {
      throw Object.assign(new Error(check.error), { statusCode: 400 });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let resp: Response;
    try {
      resp = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': selectFetchUserAgent(check.url.hostname),
          Accept: 'text/html,application/xhtml+xml,text/markdown,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7,ja;q=0.6',
        },
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw Object.assign(new Error('网页抓取超时（>18s），请稍后重试或复制正文以 TXT 导入。'), {
          statusCode: 504,
        });
      }
      throw Object.assign(new Error('无法连接到目标网站，请确认网址公开可访问。'), { statusCode: 502 });
    } finally {
      clearTimeout(timer);
    }

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) {
        throw Object.assign(new Error('目标网页重定向次数过多，已停止抓取。'), { statusCode: 502 });
      }
      currentUrlStr = new URL(location, check.url).toString();
      continue;
    }

    finalResp = resp;
    break;
  }

  if (!finalResp) {
    throw Object.assign(new Error('未能获取目标网页响应。'), { statusCode: 502 });
  }
  if (!finalResp.ok) {
    throw Object.assign(
      new Error(
        `目标网站返回 HTTP ${finalResp.status}（可能开启了反爬保护或需要登录），建议使用 Chrome 插件一键「精读本页」，或复制正文以 TXT/MD 导入。`,
      ),
      { statusCode: finalResp.status === 404 ? 404 : 502 },
    );
  }

  const contentType = (finalResp.headers.get('content-type') || '').toLowerCase();
  const isPlainOrMarkdown =
    contentType.includes('text/plain') ||
    contentType.includes('text/markdown') ||
    contentType.includes('text/x-markdown');
  if (
    contentType &&
    !contentType.includes('text/html') &&
    !contentType.includes('application/xhtml') &&
    !isPlainOrMarkdown
  ) {
    throw Object.assign(
      new Error(`链接内容类型为 ${contentType.split(';')[0]}，暂不支持直接作为网页正文抓取。`),
      { statusCode: 400 },
    );
  }

  const rawBody = await readResponseWithCap(finalResp, MAX_HTML_BYTES, contentType);
  if (isPlainOrMarkdown) {
    const paragraphs = rawBody
      .replace(/\r\n?/g, '\n')
      .split(/\n{2,}/)
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter((s) => s.length >= 2);
    if (paragraphs.length === 0) {
      throw Object.assign(new Error('该链接内容为空。'), { statusCode: 422 });
    }
    const hostname = new URL(currentUrlStr).hostname.replace(/^www\./, '');
    return {
      title: hostname,
      author: '',
      siteName: hostname,
      sourceUrl: currentUrlStr,
      blocks: paragraphs.map((text) => ({ kind: 'paragraph' as const, text })),
    };
  }

  const article = extractArticleFromHtml(rawBody, currentUrlStr);
  if (article.blocks.length === 0) {
    throw Object.assign(
      new Error(
        '未能从该网页提取到清晰正文（可能依赖客户端动态渲染），建议使用 Chrome 插件一键「精读本页」，或复制正文以 TXT/MD 导入。',
      ),
      { statusCode: 422 },
    );
  }
  return article;
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB per image cap
const IMAGE_FETCH_TIMEOUT_MS = 15_000;

const ALLOWED_RASTER_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
]);

function sniffRasterMimeFromMagicBytes(buf: Uint8Array): string | null {
  if (buf.byteLength < 12) return null;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // GIF
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  // WebP (RIFF....WEBP)
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  // BMP
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  // AVIF (....ftypavif or ftypavis)
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const brand = String.fromCharCode(buf[8], buf[9], buf[10], buf[11]);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  return null;
}

async function readBinaryWithCap(resp: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(resp.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    throw Object.assign(new Error('图片体积超过 10 MB 上限。'), { statusCode: 413 });
  }
  if (!resp.body) {
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw Object.assign(new Error('图片体积超过 10 MB 上限。'), { statusCode: 413 });
    }
    return buf;
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw Object.assign(new Error('图片体积超过 10 MB 上限。'), { statusCode: 413 });
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

/**
 * Safely fetches a remote article image with SSRF validation across redirects,
 * anti-hotlink Referer support, strict raster MIME verification (blocking SVG/HTML),
 * and a 10 MB byte cap.
 */
export async function fetchSafeRemoteImage(
  rawUrl: string,
  rawReferer?: string,
  options?: { skipDnsLookup?: boolean },
): Promise<{ buffer: Buffer; mimeType: string }> {
  let safeReferer = '';
  if (rawReferer && rawReferer.trim()) {
    try {
      const refUrl = new URL(rawReferer.trim());
      if ((refUrl.protocol === 'http:' || refUrl.protocol === 'https:') && !isDisallowedServerHost(refUrl.hostname)) {
        safeReferer = `${refUrl.origin}/`;
      }
    } catch {
      safeReferer = '';
    }
  }

  let currentUrlStr = rawUrl.trim();
  let finalResp: Response | null = null;

  for (let hop = 0; hop <= 5; hop++) {
    const check = await validatePublicArticleUrl(currentUrlStr, options);
    if (!check.ok) {
      throw Object.assign(new Error(check.error), { statusCode: 400 });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
    let resp: Response;
    try {
      const headers: Record<string, string> = {
        'User-Agent': selectFetchUserAgent(check.url.hostname),
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5',
      };
      if (safeReferer) {
        headers.Referer = safeReferer;
      } else if (/qpic\.cn|qlogo\.cn|weixin\.qq\.com/i.test(check.url.hostname)) {
        headers.Referer = 'https://mp.weixin.qq.com/';
      }
      resp = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw Object.assign(new Error('图片加载超时。'), { statusCode: 504 });
      }
      throw Object.assign(new Error('无法连接到图片服务器。'), { statusCode: 502 });
    } finally {
      clearTimeout(timer);
    }

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location || hop === 5) {
        throw Object.assign(new Error('图片重定向次数过多。'), { statusCode: 502 });
      }
      currentUrlStr = new URL(location, check.url).toString();
      continue;
    }

    finalResp = resp;
    break;
  }

  if (!finalResp || !finalResp.ok) {
    throw Object.assign(new Error(`图片获取失败（HTTP ${finalResp?.status || 502}）。`), {
      statusCode: finalResp?.status === 404 ? 404 : 502,
    });
  }

  const headerMime = (finalResp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (headerMime.includes('svg') || headerMime.includes('html') || headerMime.includes('javascript')) {
    throw Object.assign(new Error('出于安全限制，不允许代理非位图或可执行图片格式。'), { statusCode: 415 });
  }

  const buffer = await readBinaryWithCap(finalResp, MAX_IMAGE_BYTES);
  if (buffer.byteLength === 0) {
    throw Object.assign(new Error('图片响应内容为空。'), { statusCode: 502 });
  }

  const sniffed = sniffRasterMimeFromMagicBytes(buffer);
  const resolvedMime = sniffed || (ALLOWED_RASTER_IMAGE_MIMES.has(headerMime) ? headerMime : '');
  if (!resolvedMime || !ALLOWED_RASTER_IMAGE_MIMES.has(resolvedMime)) {
    throw Object.assign(new Error('不支持的图片格式（仅支持 PNG/JPEG/WebP/GIF/AVIF/BMP 位图）。'), {
      statusCode: 415,
    });
  }

  return {
    buffer,
    mimeType: resolvedMime === 'image/jpg' ? 'image/jpeg' : resolvedMime,
  };
}

