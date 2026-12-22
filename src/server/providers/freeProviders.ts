/**
 * Lumina Translate — Modular Free & Dictionary Translation Providers (Bing / Google / Youdao)
 * Supports all 7 languages via shared LanguageSpec mapping + ProviderCircuitBreaker resilience.
 */

import crypto from 'node:crypto';
import { getLanguageSpec, normalizeTargetLang } from '../../shared/languages/index';
import {
  ProviderCircuitBreaker,
  buildFallbackNotice,
} from '../../shared/resilience/circuitBreaker';

export const UPSTREAM_TIMEOUT_MS = 25_000;
export const GOOGLE_FREE_TIMEOUT_MS = 4_500;
const GOOGLE_BATCH_SEP = '\n[[[LMN_SEP_9381]]]\n';
const BING_WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const BING_EDGE_TRANSLATE_URL = 'https://edge.microsoft.com/translate/translatetext';

export const providerCircuitBreaker = new ProviderCircuitBreaker({
  failureThreshold: 3,
  defaultCooldownMs: 60_000,
  rateLimitCooldownMs: 90_000,
});

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = UPSTREAM_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      if (timedOut) {
        throw new Error(`上游接口请求超时（>${Math.round(timeoutMs / 1000)}s），请稍后重试。`);
      }
      throw err;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function truncateYoudaoInput(q: string): string {
  const len = q.length;
  if (len <= 20) return q;
  return `${q.slice(0, 10)}${len}${q.slice(len - 10)}`;
}

function mapYoudaoErrorCode(code: string): string {
  const map: Record<string, string> = {
    '101': '缺少必填参数',
    '108': '有道应用 ID 无效，请核对应用 ID',
    '110': '无相关服务的有效实例，请在有道智云控制台绑定文本翻译服务',
    '202': '签名检验失败，请核对应用密钥是否正确',
    '401': '有道账户欠费或余额不足',
    '411': '访问频率受限，请稍后重试',
  };
  return map[code] || `有道翻译接口返回错误码 ${code}`;
}

export async function callYoudaoTranslate(params: {
  text: string;
  sourceLang: string;
  targetLang: string;
  domain: string;
  endpoint: string;
  appKey: string;
  appSecret: string;
}): Promise<string> {
  const salt = crypto.randomUUID();
  const curtime = String(Math.floor(Date.now() / 1000));
  const signStr = `${params.appKey}${truncateYoudaoInput(params.text)}${salt}${curtime}${params.appSecret}`;
  const sign = crypto.createHash('sha256').update(signStr, 'utf-8').digest('hex');

  const fromCode =
    !params.sourceLang || params.sourceLang === 'auto'
      ? 'auto'
      : getLanguageSpec(params.sourceLang).youdaoCode;
  const toCode = getLanguageSpec(params.targetLang).youdaoCode;

  const form = new URLSearchParams({
    q: params.text,
    from: fromCode,
    to: toCode,
    appKey: params.appKey,
    salt,
    sign,
    signType: 'v3',
    curtime,
  });
  if (params.domain && params.domain !== 'general') {
    form.set('domain', params.domain);
  }

  const upstream = await fetchWithTimeout(params.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });

  if (!upstream.ok) {
    throw new Error(`有道翻译接口返回 HTTP ${upstream.status}`);
  }
  const data = (await upstream.json()) as { errorCode?: string; translation?: string[] };
  if (data.errorCode && data.errorCode !== '0') {
    throw new Error(mapYoudaoErrorCode(String(data.errorCode)));
  }
  const translated = Array.isArray(data.translation) ? data.translation.join('\n').trim() : '';
  if (!translated) {
    throw new Error('有道翻译未返回有效译文');
  }
  return translated;
}

interface BingWebSession {
  baseOrigin: string;
  referer: string;
  ig: string;
  iid: string;
  key: string;
  token: string;
  cookieHeader: string;
  expiresAt: number;
  count: number;
}

let cachedBingSession: BingWebSession | null = null;
let bingSessionPromise: Promise<BingWebSession> | null = null;

function extractCookieHeaderFromResponse(resp: Response): string {
  const rawList: string[] = [];
  const hdrs = resp.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof hdrs.getSetCookie === 'function') {
    rawList.push(...hdrs.getSetCookie());
  } else {
    const single = resp.headers.get('set-cookie');
    if (single) {
      rawList.push(...single.split(/,(?=\s*[A-Za-z0-9_.-]+=)/));
    }
  }
  const map = new Map<string, string>();
  for (const item of rawList) {
    const pair = item.split(';')[0]?.trim();
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    map.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function fetchBingWebSessionFrom(url: string): Promise<BingWebSession> {
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      headers: {
        'User-Agent': BING_WEB_UA,
      },
    },
    10_000,
  );
  if (!resp.ok) {
    throw new Error(`必应翻译页面请求失败 (${resp.status})`);
  }
  const cookieHeader = extractCookieHeaderFromResponse(resp);
  const finalUrl = resp.url || url;
  const html = await resp.text();
  const igMatch = /IG:"([A-Za-z0-9]+)"/.exec(html);
  const iidMatch = /data-iid="([^"]+)"/.exec(html);
  const apMatch = /var\s+params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)",(\d+)\]/.exec(html);
  if (!igMatch || !apMatch) {
    throw new Error('必应翻译令牌解析失败，请稍后重试');
  }
  const baseOrigin = new URL(finalUrl).origin;
  const durationMs = Number(apMatch[3]) || 3_600_000;
  return {
    baseOrigin,
    referer: finalUrl,
    ig: igMatch[1],
    iid: iidMatch?.[1] || 'translator.5028',
    key: apMatch[1],
    token: apMatch[2],
    cookieHeader,
    expiresAt: Date.now() + Math.max(120_000, durationMs),
    count: 0,
  };
}

async function getBingWebSession(forceRefresh = false): Promise<BingWebSession> {
  if (!forceRefresh && cachedBingSession && Date.now() < cachedBingSession.expiresAt - 60_000) {
    return cachedBingSession;
  }
  if (!forceRefresh && bingSessionPromise) {
    return bingSessionPromise;
  }
  const task = (async () => {
    try {
      const session = await fetchBingWebSessionFrom('https://www.bing.com/translator');
      cachedBingSession = session;
      return session;
    } catch {
      const session = await fetchBingWebSessionFrom('https://cn.bing.com/translator');
      cachedBingSession = session;
      return session;
    }
  })();
  bingSessionPromise = task;
  try {
    return await task;
  } finally {
    if (bingSessionPromise === task) bingSessionPromise = null;
  }
}

async function callBingEdgeTranslateBatch(texts: string[], targetLang: string): Promise<string[]> {
  if (texts.length === 0) return [];
  const to = getLanguageSpec(normalizeTargetLang(targetLang)).bingCode;
  const url = `${BING_EDGE_TRANSLATE_URL}?from=&to=${encodeURIComponent(to)}&isEnterpriseClient=false`;

  const chunks: Array<{ startIdx: number; items: string[] }> = [];
  let curItems: string[] = [];
  let curChars = 0;
  let curStart = 0;
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i];
    if (curItems.length > 0 && (curItems.length >= 20 || curChars + t.length > 6000)) {
      chunks.push({ startIdx: curStart, items: curItems });
      curItems = [];
      curChars = 0;
      curStart = i;
    }
    curItems.push(t);
    curChars += t.length;
  }
  if (curItems.length > 0) {
    chunks.push({ startIdx: curStart, items: curItems });
  }

  const out = new Array<string>(texts.length);
  const concurrency = Math.min(3, chunks.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < chunks.length) {
      const chunk = chunks[cursor++];
      const resp = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: {
            'User-Agent': BING_WEB_UA,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(chunk.items),
        },
        12_000,
      );
      if (!resp.ok) {
        throw Object.assign(new Error(`必应翻译接口返回 HTTP ${resp.status}`), { statusCode: resp.status });
      }
      const raw = (await resp.json()) as unknown;
      if (!Array.isArray(raw) || raw.length !== chunk.items.length) {
        throw new Error('必应翻译未返回有效译文');
      }
      for (let j = 0; j < chunk.items.length; j++) {
        const entry = raw[j] as { translations?: Array<{ text?: string }> } | undefined;
        const translated = entry?.translations?.[0]?.text?.trim();
        if (!translated && chunk.items[j].trim()) {
          throw new Error('必应翻译未返回有效译文');
        }
        out[chunk.startIdx + j] = translated || '';
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}

async function callBingWebTranslate(text: string, targetLang: string): Promise<string> {
  const to = getLanguageSpec(normalizeTargetLang(targetLang)).bingCode;

  const requestOnce = async (
    forceRefresh: boolean,
  ): Promise<{ ok: boolean; status: number; translated?: string; errMsg?: string }> => {
    const session = await getBingWebSession(forceRefresh);
    session.count += 1;
    const url = `${session.baseOrigin}/ttranslatev3?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(session.iid)}&SFX=${session.count}`;
    const body = new URLSearchParams({
      fromLang: 'auto-detect',
      text,
      to,
      token: session.token,
      key: session.key,
      tryFetchingGenderDebiasedTranslations: 'true',
    });
    const resp = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'User-Agent': BING_WEB_UA,
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Referer: session.referer,
          Origin: session.baseOrigin,
          ...(session.cookieHeader ? { Cookie: session.cookieHeader } : {}),
        },
        body,
      },
      12_000,
    );
    if (!resp.ok) {
      return { ok: false, status: resp.status, errMsg: `必应翻译接口返回 HTTP ${resp.status}` };
    }
    const raw = (await resp.json()) as unknown;
    if (Array.isArray(raw)) {
      const translated = (raw[0] as { translations?: Array<{ text?: string }> })?.translations?.[0]?.text?.trim();
      if (translated) return { ok: true, status: 200, translated };
    }
    const statusCode =
      typeof (raw as { statusCode?: unknown })?.statusCode === 'number'
        ? (raw as { statusCode: number }).statusCode
        : 0;
    return {
      ok: false,
      status: statusCode || 500,
      errMsg: statusCode ? `必应翻译返回状态 ${statusCode}` : '必应翻译未返回有效译文',
    };
  };

  let res = await requestOnce(false);
  if (!res.ok) {
    res = await requestOnce(true);
  }
  if (!res.ok || !res.translated) {
    throw Object.assign(new Error(res.errMsg || '必应翻译请求失败'), { statusCode: res.status || 500 });
  }
  return res.translated;
}

export async function callBingTranslate(text: string, targetLang: string): Promise<string> {
  const startedAt = Date.now();
  try {
    let translated = '';
    try {
      const [edgeOut] = await callBingEdgeTranslateBatch([text], targetLang);
      if (edgeOut) translated = edgeOut;
    } catch (edgeErr) {
      try {
        translated = await callBingWebTranslate(text, targetLang);
      } catch {
        throw edgeErr;
      }
    }
    if (!translated) {
      translated = await callBingWebTranslate(text, targetLang);
    }
    providerCircuitBreaker.recordSuccess('bing', Date.now() - startedAt);
    return translated;
  } catch (err) {
    const statusCode =
      typeof err === 'object' && err !== null && 'statusCode' in err
        ? Number((err as { statusCode?: unknown }).statusCode) || undefined
        : undefined;
    providerCircuitBreaker.recordFailure('bing', err, statusCode);
    throw err;
  }
}

export async function callBingTranslateBatch(texts: string[], targetLang: string): Promise<string[]> {
  if (texts.length === 0) return [];
  const startedAt = Date.now();
  try {
    let out: string[];
    try {
      out = await callBingEdgeTranslateBatch(texts, targetLang);
    } catch (edgeErr) {
      try {
        await getBingWebSession(false);
        const webOut = new Array<string>(texts.length);
        const concurrency = Math.min(4, texts.length);
        let cursor = 0;

        const worker = async () => {
          while (cursor < texts.length) {
            const idx = cursor++;
            webOut[idx] = await callBingWebTranslate(texts[idx], targetLang);
          }
        };
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
        out = webOut;
      } catch {
        throw edgeErr;
      }
    }
    providerCircuitBreaker.recordSuccess('bing', Date.now() - startedAt);
    return out;
  } catch (err) {
    const statusCode =
      typeof err === 'object' && err !== null && 'statusCode' in err
        ? Number((err as { statusCode?: unknown }).statusCode) || undefined
        : undefined;
    providerCircuitBreaker.recordFailure('bing', err, statusCode);
    throw err;
  }
}

export async function callGoogleFreeTranslate(text: string, targetLang: string): Promise<string> {
  const startedAt = Date.now();
  const tl = getLanguageSpec(normalizeTargetLang(targetLang)).googleCode;
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t`;
  try {
    const resp = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body: new URLSearchParams({ q: text }),
      },
      GOOGLE_FREE_TIMEOUT_MS,
    );
    if (!resp.ok) {
      throw Object.assign(new Error(`Google 翻译接口返回 HTTP ${resp.status}`), { statusCode: resp.status });
    }
    const data = (await resp.json()) as unknown[];
    const segments = Array.isArray(data?.[0]) ? (data[0] as unknown[]) : [];
    const translated = segments
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
      .trim();
    if (!translated) {
      throw new Error('Google 翻译未返回有效译文');
    }
    providerCircuitBreaker.recordSuccess('google', Date.now() - startedAt);
    return translated;
  } catch (err) {
    const statusCode =
      typeof err === 'object' && err !== null && 'statusCode' in err
        ? Number((err as { statusCode?: unknown }).statusCode) || undefined
        : undefined;
    providerCircuitBreaker.recordFailure('google', err, statusCode);
    throw err;
  }
}

export async function callGoogleFreeTranslateBatch(texts: string[], targetLang: string): Promise<string[]> {
  if (texts.length === 0) return [];
  if (texts.length === 1) {
    return [await callGoogleFreeTranslate(texts[0], targetLang)];
  }
  const canJoin =
    texts.every((t) => !t.includes('LMN_SEP_9381')) &&
    texts.join(GOOGLE_BATCH_SEP).length <= 3600;
  if (canJoin) {
    const joined = await callGoogleFreeTranslate(texts.join(GOOGLE_BATCH_SEP), targetLang);
    const parts = joined.split(/\s*\[\[\[LMN_SEP_9381\]\]\]\s*/);
    if (parts.length === texts.length) {
      return parts.map((p, idx) => p.trim() || texts[idx]);
    }
  }
  return Promise.all(texts.map((t) => callGoogleFreeTranslate(t, targetLang)));
}

/**
 * Translates via Google Free with circuit-breaker fast-fail and clear fallback notice to Bing.
 */
export async function translateWithGoogleOrFallback(
  text: string,
  targetLang: string,
): Promise<{
  translatedText: string;
  provider: 'google' | 'bing';
  model: string;
  fallbackFrom?: string;
  fallbackNotice?: string;
}> {
  if (providerCircuitBreaker.isOpen('google')) {
    const rec = providerCircuitBreaker.getRecord('google');
    const translatedText = await callBingTranslate(text, targetLang);
    return {
      translatedText,
      provider: 'bing',
      model: 'bing-web-free',
      fallbackFrom: 'google',
      fallbackNotice: buildFallbackNotice({
        fromLabel: 'Google 翻译',
        toLabel: '必应翻译',
        reason: rec.lastErrorReason ? `${rec.lastErrorReason}·冷却中` : '通道冷却中',
      }),
    };
  }
  try {
    const translatedText = await callGoogleFreeTranslate(text, targetLang);
    return {
      translatedText,
      provider: 'google',
      model: 'google-gtx-free',
    };
  } catch {
    const rec = providerCircuitBreaker.getRecord('google');
    const translatedText = await callBingTranslate(text, targetLang);
    return {
      translatedText,
      provider: 'bing',
      model: 'bing-web-free',
      fallbackFrom: 'google',
      fallbackNotice: buildFallbackNotice({
        fromLabel: 'Google 翻译',
        toLabel: '必应翻译',
        reason: rec.lastErrorReason || '网络不可达',
      }),
    };
  }
}

export async function translateBatchWithGoogleOrFallback(
  texts: string[],
  targetLang: string,
): Promise<{
  translations: string[];
  provider: 'google' | 'bing';
  model: string;
  fallbackFrom?: string;
  fallbackNotice?: string;
}> {
  if (providerCircuitBreaker.isOpen('google')) {
    const rec = providerCircuitBreaker.getRecord('google');
    const translations = await callBingTranslateBatch(texts, targetLang);
    return {
      translations,
      provider: 'bing',
      model: 'bing-web-free',
      fallbackFrom: 'google',
      fallbackNotice: buildFallbackNotice({
        fromLabel: 'Google 翻译',
        toLabel: '必应翻译',
        reason: rec.lastErrorReason ? `${rec.lastErrorReason}·冷却中` : '通道冷却中',
      }),
    };
  }
  try {
    const translations = await callGoogleFreeTranslateBatch(texts, targetLang);
    return {
      translations,
      provider: 'google',
      model: 'google-gtx-free',
    };
  } catch {
    const rec = providerCircuitBreaker.getRecord('google');
    const translations = await callBingTranslateBatch(texts, targetLang);
    return {
      translations,
      provider: 'bing',
      model: 'bing-web-free',
      fallbackFrom: 'google',
      fallbackNotice: buildFallbackNotice({
        fromLabel: 'Google 翻译',
        toLabel: '必应翻译',
        reason: rec.lastErrorReason || '网络不可达',
      }),
    };
  }
}
