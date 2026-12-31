// Lumina Translate MV3 Worker Module — Translation Providers, Batch & Streaming

function getStyleDirective(style) {
  const map = {
    natural: '信达雅，自然流畅，贴合母语表达习惯，避免翻译腔。',
    concise: '极简精准，直击核心词义，简短干练。',
    academic: '学术严谨，保留专业术语准确度与句式逻辑。',
    business: '地道商务语体，礼貌得体，适合职场沟通。'
  };
  return map[style] || map.natural;
}

function buildTranslationPrompt(text, targetLang, style, sourceLang = 'auto') {
  const langApi = getLuminaLangApi();
  if (langApi?.resolveTranslationDirection && langApi?.buildTranslationSystemInstruction) {
    const dir = langApi.resolveTranslationDirection({ text, targetLang, sourceLang });
    return {
      srcCode: dir.sourceLang,
      resolvedTarget: dir.targetLang,
      system: langApi.buildTranslationSystemInstruction(dir.targetLang, style, dir.sourceLang),
      user: text
    };
  }
  const srcCode = sourceLang && sourceLang !== 'auto' ? sourceLang : detectLanguageCode(text);
  const resolvedTarget =
    srcCode === targetLang
      ? (srcCode === 'zh-CN' ? 'en-US' : 'zh-CN')
      : (targetLang || 'zh-CN');
  const targetName = getTargetLanguageName(resolvedTarget);
  return {
    srcCode,
    resolvedTarget,
    system: [
      `你是一位专业多语种译者。请将用户输入准确翻译为${targetName}。`,
      `风格要求：${getStyleDirective(style)}`,
      '严格规则：只输出译文本身，不添加任何解释、引号、前缀、音标说明或多余寒暄。如果原文是单个外语单词或短语，提供最贴切的核心释义即可。'
    ].join('\n'),
    user: text
  };
}

function assertHttpsUrl(url, allowLocalHttp = false) {
  let parsed;
  try {
    parsed = new URL(String(url || '').trim());
  } catch {
    throw new Error('接口 URL 格式无效，请输入完整的 https:// 地址。');
  }
  const isLocalHost =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (parsed.protocol === 'https:') {
    return parsed;
  }
  if (allowLocalHttp && parsed.protocol === 'http:' && isLocalHost) {
    return parsed;
  }
  throw new Error(
    allowLocalHttp
      ? '自定义接口仅允许 HTTPS 协议或本地 http://localhost / http://127.0.0.1 地址'
      : '接口地址必须使用 HTTPS 协议'
  );
}

function normalizeOpenAICompatEndpoint(url, provider) {
  const parsed = assertHttpsUrl(url, provider === 'custom-openai');
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (!pathname.endsWith('/chat/completions')) {
    if (provider === 'qwen' && (!pathname || pathname === '/')) {
      pathname = '/compatible-mode/v1/chat/completions';
    } else if (provider === 'custom-openai' && (!pathname || pathname === '/')) {
      pathname = '/v1/chat/completions';
    } else {
      pathname = `${pathname}/chat/completions`;
    }
  }
  parsed.pathname = pathname;
  return parsed.toString();
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  const hashBuffer = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function truncateYoudaoInput(q) {
  const len = q.length;
  if (len <= 20) return q;
  return `${q.slice(0, 10)}${len}${q.slice(len - 10)}`;
}

function mapYoudaoErrorCode(code) {
  const map = {
    '101': '缺少必填参数',
    '108': '有道应用 ID 无效，请核对应用 ID',
    '110': '无相关服务的有效实例，请在有道智云控制台绑定文本翻译服务',
    '202': '签名检验失败，请核对应用密钥是否正确',
    '401': '有道账户欠费或余额不足',
    '411': '访问频率受限，请稍后重试'
  };
  return map[String(code)] || `有道翻译接口返回错误码 ${code}`;
}

async function translateWithYoudao(appKey, appSecret, endpoint, domain, text, srcCode, targetCode) {
  const key = (appKey || '').trim();
  const secret = (appSecret || '').trim();
  if (!key || !secret) {
    throw new Error('尚未配置有道翻译「应用 ID」或「应用密钥」，请前往扩展设置页填入。');
  }
  const safeUrl = assertHttpsUrl(endpoint || 'https://openapi.youdao.com/api').toString();
  const salt = crypto.randomUUID();
  const curtime = String(Math.floor(Date.now() / 1000));
  const sign = await sha256Hex(`${key}${truncateYoudaoInput(text)}${salt}${curtime}${secret}`);

  const langApi = getLuminaLangApi();
  const youdaoFrom = langApi?.getLanguageSpec
    ? langApi.getLanguageSpec(srcCode).youdaoCode
    : (srcCode.startsWith('zh') ? 'zh-CHS' : 'en');
  const youdaoTo = langApi?.getLanguageSpec
    ? langApi.getLanguageSpec(targetCode).youdaoCode
    : (targetCode.startsWith('zh') ? 'zh-CHS' : 'en');

  const form = new URLSearchParams({
    q: text,
    from: youdaoFrom,
    to: youdaoTo,
    appKey: key,
    salt,
    sign,
    signType: 'v3',
    curtime
  });
  if (domain && domain !== 'general') {
    form.set('domain', domain);
  }

  const res = await fetchWithTimeout(safeUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`有道翻译请求失败 (${res.status})：${errText.slice(0, 140)}`);
  }

  const data = await res.json();
  if (data.errorCode && String(data.errorCode) !== '0') {
    throw new Error(mapYoudaoErrorCode(data.errorCode));
  }
  const translated = Array.isArray(data.translation) ? data.translation.join('\n').trim() : '';
  if (!translated) throw new Error('有道翻译未返回有效译文');
  return translated;
}

async function translateWithGemini(apiKeyRaw, endpointRaw, modelRaw, prompt, allowFallback = true) {
  const apiKey = (apiKeyRaw || '').trim();
  if (!apiKey) throw new Error('尚未配置 Gemini API Key，请点击设置图标完成配置。');
  const preferred = (modelRaw || 'gemini-3.1-flash-lite').trim().replace(/:medium$/, '');
  const fallbackPool = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
  const candidates = allowFallback
    ? [preferred, ...fallbackPool.filter((m) => m !== preferred)]
    : [preferred];
  const baseUrl = assertHttpsUrl(endpointRaw || 'https://generativelanguage.googleapis.com/v1beta')
    .toString()
    .replace(/\/$/, '');

  let lastErr = '';
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: prompt.system }] },
      contents: [{ role: 'user', parts: [{ text: prompt.user }] }]
    };

    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body)
    });

    if (res.ok) {
      const data = await res.json();
      const translated = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
      if (translated) return { translated, model };
      lastErr = 'Gemini 未返回有效译文';
      continue;
    }

    const errText = await res.text().catch(() => '');
    lastErr = `Gemini (${model}) 请求失败 (${res.status})：${errText.slice(0, 140)}`;
    if (allowFallback && (res.status === 503 || res.status === 429 || res.status === 404)) {
      await new Promise((r) => setTimeout(r, 350));
      continue;
    }
    throw new Error(lastErr);
  }
  throw new Error(lastErr || 'Gemini 当前高负载（503），请稍后重试或更换模型。');
}

function buildOpenAICompatBody(providerId, model, prompt, options = {}) {
  if (providerId === 'qwen' && /^qwen-mt/i.test(model)) {
    const langApi = getLuminaLangApi();
    const qwenTarget = langApi?.getLanguageSpec
      ? langApi.getLanguageSpec(prompt.resolvedTarget || 'zh-CN').qwenMtName
      : ((prompt.resolvedTarget || 'zh-CN').startsWith('zh') ? 'Chinese' : 'English');
    return {
      model,
      messages: [{ role: 'user', content: prompt.user }],
      translation_options: {
        source_lang: 'auto',
        target_lang: qwenTarget
      }
    };
  }
  const body = {
    model,
    messages: [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user }
    ]
  };
  if (providerId === 'deepseek') {
    const thinkingMode = options.deepseekThinking || 'disabled';
    if (thinkingMode === 'disabled') {
      body.thinking = { type: 'disabled' };
      body.temperature = options.isProbe ? 0.1 : 0.2;
      if (options.isProbe) body.max_tokens = 64;
    } else {
      body.thinking = { type: 'enabled' };
      body.reasoning_effort = thinkingMode;
      if (options.isProbe) body.max_tokens = 512;
    }
  } else if (providerId === 'qwen') {
    const isPureThinking = /^qwen3\.7-max-preview|^qwen3\.8-2\.4t/i.test(model);
    const isHybridThinking = !isPureThinking && /^qwen(?:4|3\.[5-8]|-plus|-flash)/i.test(model);
    if (isPureThinking) {
      if (options.isProbe) body.max_tokens = 512;
    } else if (isHybridThinking) {
      const enableThinking = options.qwenThinking === 'enabled';
      body.enable_thinking = enableThinking;
      if (!enableThinking) {
        body.temperature = options.isProbe ? 0.1 : 0.2;
        if (options.isProbe) body.max_tokens = 64;
      } else if (options.isProbe) {
        body.max_tokens = 512;
      }
    } else {
      body.temperature = options.isProbe ? 0.1 : 0.2;
      if (options.isProbe) body.max_tokens = 64;
    }
  } else if (providerId === 'custom-openai') {
    const temp = Number(options.temperature);
    body.temperature = options.isProbe ? 0.1 : Number.isFinite(temp) ? Math.min(2, Math.max(0, temp)) : 0.2;
    if (options.customOpenAiThinking === 'enabled') {
      body.enable_thinking = true;
    }
    if (options.isProbe) body.max_tokens = 64;
  } else {
    body.temperature = options.isProbe ? 0.1 : 0.2;
    if (options.isProbe) body.max_tokens = 64;
  }
  return body;
}

async function translateWithOpenAICompat(providerId, providerName, apiKey, endpoint, model, prompt, options = {}) {
  const safeUrl = normalizeOpenAICompatEndpoint(endpoint, providerId);
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(safeUrl);
  if (!apiKey && !(providerId === 'custom-openai' && isLocal)) {
    throw new Error(`尚未配置 ${providerName} API Key，请前往扩展设置页填入。`);
  }
  const body = buildOpenAICompatBody(providerId, model, prompt, options);
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let res = await fetchWithTimeout(safeUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });

  // Fallback for OpenAI-compatible proxies that reject thinking parameters
  if (!res.ok && res.status === 400 && (body.thinking !== undefined || body.enable_thinking !== undefined)) {
    const firstErrText = await res.text().catch(() => '');
    if (/thinking|reasoning_effort|unknown|unrecognized|invalid/i.test(firstErrText)) {
      const compatBody = {
        model: body.model,
        messages: body.messages,
        temperature:
          typeof body.temperature === 'number' && Number.isFinite(body.temperature)
            ? body.temperature
            : options.isProbe
              ? 0.1
              : 0.2
      };
      if (options.isProbe) compatBody.max_tokens = 64;
      res = await fetchWithTimeout(safeUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(compatBody)
      });
    } else {
      throw new Error(`${providerName} 请求失败 (400)：${firstErrText.slice(0, 180)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let detail = errText;
    try {
      const parsed = JSON.parse(errText);
      detail = parsed?.error?.message || parsed?.message || errText;
    } catch {
      // keep raw text
    }
    throw new Error(`${providerName} 请求失败 (${res.status})：${String(detail).slice(0, 180)}`);
  }
  const data = await res.json();
  const rawContent = data?.choices?.[0]?.message?.content;
  const translated = String(rawContent || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!translated) throw new Error(`${providerName} 未返回有效译文`);
  return translated;
}

async function streamTranslateWithOpenAICompat(
  providerId,
  providerName,
  apiKey,
  endpoint,
  model,
  prompt,
  options = {},
  onDelta,
  signal
) {
  const safeUrl = normalizeOpenAICompatEndpoint(endpoint, providerId);
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(safeUrl);
  if (!apiKey && !(providerId === 'custom-openai' && isLocal)) {
    throw new Error(`尚未配置 ${providerName} API Key，请前往扩展设置页填入。`);
  }
  const body = { ...buildOpenAICompatBody(providerId, model, prompt, options), stream: true };
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let res = await fetch(safeUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal
  });

  if (!res.ok && res.status === 400 && (body.thinking !== undefined || body.enable_thinking !== undefined)) {
    const firstErrText = await res.text().catch(() => '');
    if (/thinking|reasoning_effort|unknown|unrecognized|invalid/i.test(firstErrText)) {
      const compatBody = {
        model: body.model,
        messages: body.messages,
        temperature:
          typeof body.temperature === 'number' && Number.isFinite(body.temperature)
            ? body.temperature
            : 0.2,
        stream: true
      };
      res = await fetch(safeUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(compatBody),
        signal
      });
    } else {
      throw new Error(`${providerName} 请求失败 (400)：${firstErrText.slice(0, 180)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let detail = errText;
    try {
      const parsed = JSON.parse(errText);
      detail = parsed?.error?.message || parsed?.message || errText;
    } catch {
      // ignore
    }
    throw new Error(`${providerName} 流式请求失败 (${res.status})：${String(detail).slice(0, 180)}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.body || contentType.includes('application/json')) {
    const data = await res.json();
    const translated = String(data?.choices?.[0]?.message?.content || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .trim();
    if (!translated) throw new Error(`${providerName} 未返回有效译文`);
    if (typeof onDelta === 'function') onDelta(translated, translated);
    return translated;
  }

  const parsed = await globalThis.LuminaCore.streaming.consumeSseResponseStream(
    res.body,
    'openai',
    (delta, acc) => {
      if (typeof onDelta === 'function') onDelta(delta, acc);
    },
    signal
  );
  if (!parsed.fullText) throw new Error(`${providerName} 流式未返回有效译文`);
  return parsed.fullText;
}

async function streamTranslateWithGemini(apiKeyRaw, endpointRaw, modelRaw, prompt, onDelta, signal) {
  const apiKey = (apiKeyRaw || '').trim();
  if (!apiKey) throw new Error('尚未配置 Gemini API Key，请点击设置图标完成配置。');
  const preferred = (modelRaw || 'gemini-3.1-flash-lite').trim().replace(/:medium$/, '');
  const fallbackPool = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
  const candidates = [preferred, ...fallbackPool.filter((m) => m !== preferred)];
  const baseUrl = assertHttpsUrl(endpointRaw || 'https://generativelanguage.googleapis.com/v1beta')
    .toString()
    .replace(/\/$/, '');

  let lastErr = '';
  for (const model of candidates) {
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: prompt.system }] },
        contents: [{ role: 'user', parts: [{ text: prompt.user }] }]
      }),
      signal
    });

    if (res.ok && res.body) {
      const parsed = await globalThis.LuminaCore.streaming.consumeSseResponseStream(
        res.body,
        'gemini',
        (delta, acc) => {
          if (typeof onDelta === 'function') onDelta(delta, acc);
        },
        signal
      );
      if (parsed.fullText) return { translated: parsed.fullText, model };
      lastErr = 'Gemini 流式未返回有效译文';
      continue;
    }

    const errText = await res.text().catch(() => '');
    lastErr = `Gemini (${model}) 请求失败 (${res.status})：${errText.slice(0, 140)}`;
    if (res.status === 503 || res.status === 429 || res.status === 404) {
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    throw new Error(lastErr);
  }
  throw new Error(lastErr || 'Gemini 当前高负载（503），请稍后重试。');
}

const GOOGLE_FREE_TIMEOUT_MS = 4500;
const GOOGLE_FALLBACK_NOTICE = 'Google 暂不可达，已自动切换必应';
const bgCircuitBreaker = globalThis.LuminaCore?.resilience?.ProviderCircuitBreaker
  ? new globalThis.LuminaCore.resilience.ProviderCircuitBreaker({
      failureThreshold: 2,
      defaultCooldownMs: 45_000,
      rateLimitCooldownMs: 90_000
    })
  : null;

let bingWebSession = null;
let bingWebSessionPromise = null;

async function fetchBingWebSessionFrom(url) {
  const res = await fetchWithTimeout(url, { method: 'GET', credentials: 'include' }, 10000);
  if (!res.ok) {
    throw new Error(`必应翻译页面请求失败 (${res.status})`);
  }
  const finalUrl = res.url || url;
  const html = await res.text();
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
    ig: igMatch[1],
    iid: iidMatch?.[1] || 'translator.5028',
    key: apMatch[1],
    token: apMatch[2],
    expiresAt: Date.now() + Math.max(120_000, durationMs),
    count: 0
  };
}

async function getBingWebSession(forceRefresh = false, preferredHost = '') {
  if (!forceRefresh && !preferredHost && bingWebSession && Date.now() < bingWebSession.expiresAt - 60_000) {
    return bingWebSession;
  }
  if (!forceRefresh && !preferredHost && bingWebSessionPromise) {
    return bingWebSessionPromise;
  }
  const urls =
    preferredHost === 'cn'
      ? ['https://cn.bing.com/translator', 'https://www.bing.com/translator']
      : preferredHost === 'www'
        ? ['https://www.bing.com/translator', 'https://cn.bing.com/translator']
        : ['https://www.bing.com/translator', 'https://cn.bing.com/translator'];
  const task = (async () => {
    let lastErr = null;
    for (const url of urls) {
      try {
        const s = await fetchBingWebSessionFrom(url);
        bingWebSession = s;
        return s;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('必应翻译会话初始化失败');
  })();
  bingWebSessionPromise = task;
  try {
    return await task;
  } finally {
    if (bingWebSessionPromise === task) bingWebSessionPromise = null;
  }
}

const BING_EDGE_TRANSLATE_URL = 'https://edge.microsoft.com/translate/translatetext';

async function translateWithBingEdgeBatch(texts, targetLang) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  const langApi = getLuminaLangApi();
  const toCode = langApi?.getLanguageSpec
    ? langApi.getLanguageSpec(targetLang || 'zh-CN').bingCode
    : (String(targetLang || 'zh-CN').startsWith('zh') ? 'zh-Hans' : 'en');
  const url = `${BING_EDGE_TRANSLATE_URL}?from=&to=${encodeURIComponent(toCode)}&isEnterpriseClient=false`;

  const chunks = [];
  let curItems = [];
  let curChars = 0;
  let curStart = 0;
  for (let i = 0; i < texts.length; i++) {
    const t = String(texts[i] ?? '');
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

  const out = new Array(texts.length);
  const concurrency = Math.min(3, chunks.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < chunks.length) {
      const chunk = chunks[cursor++];
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(chunk.items)
        },
        12000
      );
      if (!res.ok) {
        throw new Error(`必应翻译接口返回 HTTP ${res.status}`);
      }
      const raw = await res.json();
      if (!Array.isArray(raw) || raw.length !== chunk.items.length) {
        throw new Error('必应翻译未返回有效译文');
      }
      for (let j = 0; j < chunk.items.length; j++) {
        const tr = raw[j]?.translations?.[0]?.text;
        const clean = typeof tr === 'string' ? tr.trim() : '';
        if (!clean && chunk.items[j].trim()) {
          throw new Error('必应翻译未返回有效译文');
        }
        out[chunk.startIdx + j] = clean;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}

async function translateWithBingWeb(text, targetLang) {
  const langApi = getLuminaLangApi();
  const toCode = langApi?.getLanguageSpec
    ? langApi.getLanguageSpec(targetLang || 'zh-CN').bingCode
    : (String(targetLang || 'zh-CN').startsWith('zh') ? 'zh-Hans' : 'en');

  const requestOnce = async (forceRefresh) => {
    const session = await getBingWebSession(forceRefresh);
    session.count += 1;
    const url = `${session.baseOrigin}/ttranslatev3?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(session.iid)}&SFX=${session.count}`;
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
        },
        body: new URLSearchParams({
          fromLang: 'auto-detect',
          text,
          to: toCode,
          token: session.token,
          key: session.key,
          tryFetchingGenderDebiasedTranslations: 'true'
        })
      },
      12000
    );
    if (!res.ok) {
      return { ok: false, errMsg: `必应翻译请求失败 (${res.status})` };
    }
    const raw = await res.json();
    if (Array.isArray(raw)) {
      const tr = raw[0]?.translations?.[0]?.text;
      if (typeof tr === 'string' && tr.trim()) {
        return { ok: true, translated: tr.trim() };
      }
    }
    const statusCode = typeof raw?.statusCode === 'number' ? raw.statusCode : 0;
    return {
      ok: false,
      errMsg: statusCode ? `必应翻译返回状态 ${statusCode}` : '必应翻译未返回有效译文'
    };
  };

  let res = await requestOnce(false);
  if (!res.ok) {
    res = await requestOnce(true);
  }
  if (!res.ok || !res.translated) {
    throw new Error(res.errMsg || '必应翻译请求失败');
  }
  return res.translated;
}

async function translateWithBing(text, targetLang) {
  try {
    const [translated] = await translateWithBingEdgeBatch([text], targetLang);
    if (translated) return translated;
  } catch (edgeErr) {
    try {
      return await translateWithBingWeb(text, targetLang);
    } catch {
      throw edgeErr;
    }
  }
  return translateWithBingWeb(text, targetLang);
}

async function translateWithBingBatch(texts, targetLang) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  try {
    return await translateWithBingEdgeBatch(texts, targetLang);
  } catch (edgeErr) {
    try {
      await getBingWebSession(false);
      const out = new Array(texts.length);
      const concurrency = Math.min(4, texts.length);
      let cursor = 0;

      const worker = async () => {
        while (cursor < texts.length) {
          const idx = cursor++;
          out[idx] = await translateWithBingWeb(texts[idx], targetLang);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      return out;
    } catch {
      throw edgeErr;
    }
  }
}

async function translateWithGoogleFree(text, targetLang) {
  const langApi = getLuminaLangApi();
  const tl = langApi?.getLanguageSpec
    ? langApi.getLanguageSpec(targetLang || 'zh-CN').googleCode
    : (String(targetLang || 'zh-CN').startsWith('zh') ? 'zh-CN' : 'en');
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t`;
  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
      },
      body: new URLSearchParams({ q: text })
    },
    GOOGLE_FREE_TIMEOUT_MS
  );
  if (!res.ok) {
    throw new Error(`Google 翻译请求失败 (${res.status})`);
  }
  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('Google 翻译返回数据结构异常');
  }
  const translated = data[0]
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();
  if (!translated) throw new Error('Google 翻译未返回有效译文');
  return translated;
}

async function translateWithGoogleFreeBatch(texts, targetLang) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  if (texts.length === 1) {
    return [await translateWithGoogleFree(texts[0], targetLang)];
  }
  const sep = '\n[[[LMN_SEP_9381]]]\n';
  const combined = texts.join(sep);
  if (combined.length <= 3600) {
    try {
      const translatedCombined = await translateWithGoogleFree(combined, targetLang);
      const parts = translatedCombined.split(/\s*\[\[\[LMN_SEP_9381\]\]\]\s*/);
      if (parts.length === texts.length && parts.every((p) => p.trim().length > 0)) {
        return parts.map((p) => p.trim());
      }
    } catch {
      // Fall through to bounded parallel individual translation
    }
  }
  const out = new Array(texts.length);
  let cursor = 0;
  const concurrency = Math.min(4, texts.length);
  const worker = async () => {
    while (cursor < texts.length) {
      const idx = cursor++;
      out[idx] = await translateWithGoogleFree(texts[idx], targetLang);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}

async function explainWithFreeDictionary(selectedText, side, pairedSentenceText) {
  const srcLang = detectLanguageCode(selectedText);
  const tl = srcLang.startsWith('zh') ? 'en' : 'zh-CN';
  let translated = '';
  let phonetic = '';
  let partOfSpeech = '';
  let nuance = '';
  let usedProvider = 'google';

  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&dt=bd&dt=rm`;
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({ q: selectedText })
      },
      GOOGLE_FREE_TIMEOUT_MS
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (Array.isArray(data?.[0])) {
      translated = data[0]
        .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
        .join('')
        .trim();
      const rm = data[0].find((seg) => Array.isArray(seg) && (seg[2] || seg[3]));
      if (rm) phonetic = String(rm[3] || rm[2] || '').trim();
    }
    if (Array.isArray(data?.[1]) && data[1].length > 0) {
      const posList = [];
      const synList = [];
      for (const entry of data[1].slice(0, 3)) {
        if (typeof entry?.[0] === 'string' && entry[0]) posList.push(entry[0]);
        if (Array.isArray(entry?.[1])) {
          synList.push(...entry[1].slice(0, 4).filter((x) => typeof x === 'string'));
        }
      }
      if (posList.length > 0) partOfSpeech = posList.join(' / ');
      if (synList.length > 0) nuance = `常见对应义项：${Array.from(new Set(synList)).slice(0, 8).join('、')}`;
    }
  } catch {
    usedProvider = 'bing';
    translated = await translateWithBing(selectedText, tl);
    partOfSpeech = '';
  }

  let alignedSpan = '';
  if (translated && pairedSentenceText) {
    const lowerPair = pairedSentenceText.toLowerCase();
    const candidates = translated.split(/[,，;；/、]/).map((s) => s.trim()).filter((s) => s.length >= 2);
    for (const c of candidates) {
      const idx = lowerPair.indexOf(c.toLowerCase());
      if (idx !== -1) {
        alignedSpan = pairedSentenceText.slice(idx, idx + c.length);
        break;
      }
    }
  }

  const displaySpan = alignedSpan || translated;
  const speakText = displaySpan || selectedText;

  return {
    word: selectedText,
    alignedSpan: displaySpan,
    phonetic,
    partOfSpeech: partOfSpeech || '',
    contextualMeaning: '',
    nuance: nuance || '',
    examples: [],
    speakText,
    speakLang: detectLanguageCode(speakText),
    provider: usedProvider,
    model: usedProvider === 'google' ? 'gtx-free' : 'bing-web-free',
    cached: false
  };
}

async function handleTranslate(payload) {
  const settings = await getSettings();
  const provider = payload.provider || settings.provider || 'deepseek';
  const sourceLang = payload.sourceLang || settings.sourceLang || 'auto';
  const targetLang = payload.targetLang || settings.targetLang || 'zh-CN';
  const style = payload.style || settings.style || 'natural';
  const text = String(payload.text || '').trim().slice(0, 4000);
  if (!text) throw new Error('请选择需要翻译的文本');

  const prompt = buildTranslationPrompt(text, targetLang, style, sourceLang);
  const configuredModel =
    provider === 'gemini'
      ? (settings.models.gemini || 'gemini-3.1-flash-lite')
      : provider === 'deepseek'
        ? (settings.models.deepseek || 'deepseek-flash')
        : provider === 'qwen'
          ? (settings.models.qwen || 'qwen3.8-flash')
          : provider === 'custom-openai'
            ? (settings.models['custom-openai'] || 'gpt-4o-mini')
            : provider === 'youdao'
              ? (settings.models.youdao || 'general')
              : provider === 'bing'
                ? 'bing-web-free'
                : provider === 'google'
                  ? 'gtx-free'
                  : 'general';
  const thinkingTag =
    provider === 'deepseek'
      ? (settings.deepseekThinking || 'disabled')
      : provider === 'qwen'
        ? (settings.qwenThinking || 'disabled')
        : provider === 'custom-openai'
          ? (settings.customOpenAiThinking || 'disabled')
          : '';
  const customExtra =
    provider === 'custom-openai'
      ? `|${settings.endpoints?.['custom-openai'] || ''}|${Number(settings.customOpenAiTemperature ?? 0.2)}`
      : '';
  const cacheKey = `${provider}|${configuredModel}|${thinkingTag}${customExtra}|${sourceLang}|${prompt.resolvedTarget}|${style}|${text}`;

  const cached = translateCache.get(cacheKey);
  if (cached) {
    return { ...cached, elapsedMs: 0, cached: true };
  }

  if (inFlightTranslate.has(cacheKey)) {
    return inFlightTranslate.get(cacheKey);
  }

  const task = (async () => {
    const startedAt = Date.now();
    let translatedText = '';
    let usedModel = configuredModel;
    let actualProvider = provider;
    let fallbackFrom;
    let fallbackNotice;

    if (provider === 'gemini') {
      const res = await translateWithGemini(
        settings.apiKeys.gemini,
        settings.endpoints.gemini,
        settings.models.gemini,
        prompt,
        true
      );
      translatedText = res.translated;
      usedModel = res.model;
    } else if (provider === 'deepseek') {
      translatedText = await translateWithOpenAICompat(
        'deepseek',
        'DeepSeek',
        (settings.apiKeys.deepseek || '').trim(),
        settings.endpoints.deepseek || 'https://api.deepseek.com',
        usedModel,
        prompt,
        { deepseekThinking: settings.deepseekThinking || 'disabled' }
      );
    } else if (provider === 'qwen') {
      translatedText = await translateWithOpenAICompat(
        'qwen',
        'Qwen',
        (settings.apiKeys.qwen || '').trim(),
        settings.endpoints.qwen || 'https://maas.qianwenaiapi.com/compatible-mode/v1',
        usedModel,
        prompt,
        { qwenThinking: settings.qwenThinking || 'disabled' }
      );
    } else if (provider === 'custom-openai') {
      translatedText = await translateWithOpenAICompat(
        'custom-openai',
        '自定义 OpenAI 兼容',
        (settings.apiKeys['custom-openai'] || '').trim(),
        settings.endpoints['custom-openai'] || 'https://api.openai.com/v1',
        usedModel,
        prompt,
        {
          temperature: settings.customOpenAiTemperature,
          customOpenAiThinking: settings.customOpenAiThinking || 'disabled'
        }
      );
    } else if (provider === 'youdao') {
      translatedText = await translateWithYoudao(
        settings.apiKeys.youdaoAppKey,
        settings.apiKeys.youdaoAppSecret,
        settings.endpoints.youdao || 'https://openapi.youdao.com/api',
        usedModel,
        text,
        prompt.srcCode,
        prompt.resolvedTarget
      );
    } else if (provider === 'bing') {
      const bStart = Date.now();
      try {
        translatedText = await translateWithBing(text, prompt.resolvedTarget);
        usedModel = 'bing-web-free';
        bgCircuitBreaker?.recordSuccess('bing', Date.now() - bStart);
      } catch (err) {
        bgCircuitBreaker?.recordFailure('bing', err);
        throw err;
      }
    } else if (provider === 'google') {
      const googleAllowed = bgCircuitBreaker ? !bgCircuitBreaker.isOpen('google') : true;
      if (googleAllowed) {
        const gStart = Date.now();
        try {
          translatedText = await translateWithGoogleFree(text, prompt.resolvedTarget);
          usedModel = 'gtx-free';
          bgCircuitBreaker?.recordSuccess('google', Date.now() - gStart);
        } catch (err) {
          const classified = bgCircuitBreaker?.recordFailure('google', err);
          const bStart = Date.now();
          translatedText = await translateWithBing(text, prompt.resolvedTarget);
          bgCircuitBreaker?.recordSuccess('bing', Date.now() - bStart);
          actualProvider = 'bing';
          usedModel = 'bing-web-free';
          fallbackFrom = 'google';
          fallbackNotice = globalThis.LuminaCore?.resilience?.buildFallbackNotice
            ? globalThis.LuminaCore.resilience.buildFallbackNotice({
                fromLabel: 'Google 翻译',
                toLabel: '必应翻译',
                reason: classified?.shortReason
              })
            : GOOGLE_FALLBACK_NOTICE;
        }
      } else {
        const bStart = Date.now();
        translatedText = await translateWithBing(text, prompt.resolvedTarget);
        bgCircuitBreaker?.recordSuccess('bing', Date.now() - bStart);
        actualProvider = 'bing';
        usedModel = 'bing-web-free';
        fallbackFrom = 'google';
        fallbackNotice = 'Google 通道冷却中，已直连必应翻译';
      }
    } else {
      throw new Error(`不支持的模型引擎：${provider}`);
    }

    const result = {
      translatedText,
      sourceLang: prompt.srcCode,
      targetLang: prompt.resolvedTarget,
      provider: actualProvider,
      model: usedModel,
      elapsedMs: Date.now() - startedAt,
      cached: false,
      ...(fallbackFrom ? { fallbackFrom, fallbackNotice } : {})
    };
    if (!fallbackFrom) {
      translateCache.set(cacheKey, result);
      if (settings.dictOverlayWriteback === true && prompt.srcCode === 'en-US' && prompt.resolvedTarget === 'zh-CN') {
        const singleWord = normalizeLookupEnglishWord(text);
        if (singleWord) {
          void maybeWritebackWordOverlay(settings, {
            word: singleWord,
            source: actualProvider,
            model: usedModel,
            translation: translatedText
          });
        }
      }
    }
    return result;
  })();

  inFlightTranslate.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightTranslate.delete(cacheKey);
  }
}

async function handleStreamTranslate(payload, port, signal) {
  const settings = await getSettings();
  const provider = payload.provider || settings.provider || 'deepseek';
  const sourceLang = payload.sourceLang || settings.sourceLang || 'auto';
  const targetLang = payload.targetLang || settings.targetLang || 'zh-CN';
  const style = payload.style || settings.style || 'natural';
  const text = String(payload.text || '').trim().slice(0, 4000);
  if (!text) throw new Error('请选择需要翻译的文本');

  const prompt = buildTranslationPrompt(text, targetLang, style, sourceLang);
  const configuredModel =
    provider === 'gemini'
      ? (settings.models.gemini || 'gemini-3.1-flash-lite')
      : provider === 'deepseek'
        ? (settings.models.deepseek || 'deepseek-flash')
        : provider === 'qwen'
          ? (settings.models.qwen || 'qwen3.8-flash')
          : provider === 'custom-openai'
            ? (settings.models['custom-openai'] || 'gpt-4o-mini')
            : provider === 'youdao'
              ? (settings.models.youdao || 'general')
              : provider === 'bing'
                ? 'bing-web-free'
                : 'gtx-free';

  const thinkingTag =
    provider === 'deepseek'
      ? (settings.deepseekThinking || 'disabled')
      : provider === 'qwen'
        ? (settings.qwenThinking || 'disabled')
        : provider === 'custom-openai'
          ? (settings.customOpenAiThinking || 'disabled')
          : '';
  const customExtra =
    provider === 'custom-openai'
      ? `|${settings.endpoints?.['custom-openai'] || ''}|${Number(settings.customOpenAiTemperature ?? 0.2)}`
      : '';
  const cacheKey = `${provider}|${configuredModel}|${thinkingTag}${customExtra}|${sourceLang}|${prompt.resolvedTarget}|${style}|${text}`;
  const safePortPost = (msg) => {
    try {
      port.postMessage(msg);
    } catch {
      // port closed by tab/popup before response finished
    }
  };

  const cached = translateCache.get(cacheKey);
  if (cached) {
    safePortPost({ type: 'done', data: { ...cached, elapsedMs: 0, cached: true } });
    return;
  }

  const streamableProviders = new Set(['deepseek', 'qwen', 'gemini', 'custom-openai']);
  const useStream = settings.streamingEnabled !== false && streamableProviders.has(provider);
  if (!useStream) {
    const result = await handleTranslate(payload);
    safePortPost({ type: 'done', data: result });
    return;
  }

  const startedAt = Date.now();
  let translatedText = '';
  let usedModel = configuredModel;
  const emitDelta = (delta, accumulated) => {
    try {
      port.postMessage({
        type: 'delta',
        delta,
        text: accumulated,
        provider,
        model: usedModel,
        sourceLang: prompt.srcCode,
        targetLang: prompt.resolvedTarget
      });
    } catch {
      // port closed
    }
  };

  if (provider === 'gemini') {
    const res = await streamTranslateWithGemini(
      settings.apiKeys.gemini,
      settings.endpoints.gemini,
      settings.models.gemini,
      prompt,
      emitDelta,
      signal
    );
    translatedText = res.translated;
    usedModel = res.model;
  } else if (provider === 'deepseek') {
    translatedText = await streamTranslateWithOpenAICompat(
      'deepseek',
      'DeepSeek',
      (settings.apiKeys.deepseek || '').trim(),
      settings.endpoints.deepseek || 'https://api.deepseek.com',
      usedModel,
      prompt,
      { deepseekThinking: settings.deepseekThinking || 'disabled' },
      emitDelta,
      signal
    );
  } else if (provider === 'qwen') {
    translatedText = await streamTranslateWithOpenAICompat(
      'qwen',
      'Qwen',
      (settings.apiKeys.qwen || '').trim(),
      settings.endpoints.qwen || 'https://maas.qianwenaiapi.com/compatible-mode/v1',
      usedModel,
      prompt,
      { qwenThinking: settings.qwenThinking || 'disabled' },
      emitDelta,
      signal
    );
  } else if (provider === 'custom-openai') {
    translatedText = await streamTranslateWithOpenAICompat(
      'custom-openai',
      '自定义 OpenAI 兼容',
      (settings.apiKeys['custom-openai'] || '').trim(),
      settings.endpoints['custom-openai'] || 'https://api.openai.com/v1',
      usedModel,
      prompt,
      {
        temperature: settings.customOpenAiTemperature,
        customOpenAiThinking: settings.customOpenAiThinking || 'disabled'
      },
      emitDelta,
      signal
    );
  }

  const result = {
    translatedText,
    sourceLang: prompt.srcCode,
    targetLang: prompt.resolvedTarget,
    provider,
    model: usedModel,
    elapsedMs: Date.now() - startedAt,
    cached: false,
    streamed: true
  };
  translateCache.set(cacheKey, result);
  if (settings.dictOverlayWriteback === true && prompt.srcCode === 'en-US' && prompt.resolvedTarget === 'zh-CN') {
    const singleWord = normalizeLookupEnglishWord(text);
    if (singleWord) {
      void maybeWritebackWordOverlay(settings, {
        word: singleWord,
        source: provider,
        model: usedModel,
        translation: translatedText
      });
    }
  }
  try {
    port.postMessage({ type: 'done', data: result });
  } catch {
    // port closed
  }
}

function extractJsonArrayFromText(raw) {
  const cleaned = String(raw || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractJsonObjectFromText(raw) {
  const cleaned = String(raw || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function runExtensionLlmRaw(settings, provider, prompt, options = {}) {
  if (provider === 'gemini') {
    const res = await translateWithGemini(
      settings.apiKeys.gemini,
      settings.endpoints.gemini,
      settings.models.gemini,
      prompt,
      true
    );
    return { text: res.translated, model: res.model };
  }
  if (provider === 'deepseek') {
    const model = settings.models.deepseek || 'deepseek-flash';
    const text = await translateWithOpenAICompat(
      'deepseek',
      'DeepSeek',
      (settings.apiKeys.deepseek || '').trim(),
      settings.endpoints.deepseek || 'https://api.deepseek.com',
      model,
      prompt,
      { deepseekThinking: settings.deepseekThinking || 'disabled', ...options }
    );
    return { text, model };
  }
  if (provider === 'qwen') {
    const rawModel = settings.models.qwen || 'qwen3.8-flash';
    const model = /^qwen-mt/i.test(rawModel) ? 'qwen3.8-flash' : rawModel;
    const text = await translateWithOpenAICompat(
      'qwen',
      'Qwen',
      (settings.apiKeys.qwen || '').trim(),
      settings.endpoints.qwen || 'https://maas.qianwenaiapi.com/compatible-mode/v1',
      model,
      prompt,
      { qwenThinking: settings.qwenThinking || 'disabled', ...options }
    );
    return { text, model };
  }
  if (provider === 'custom-openai') {
    const model = settings.models['custom-openai'] || 'gpt-4o-mini';
    const text = await translateWithOpenAICompat(
      'custom-openai',
      '自定义 OpenAI 兼容',
      (settings.apiKeys['custom-openai'] || '').trim(),
      settings.endpoints['custom-openai'] || 'https://api.openai.com/v1',
      model,
      prompt,
      {
        temperature: settings.customOpenAiTemperature,
        customOpenAiThinking: settings.customOpenAiThinking || 'disabled',
        ...options
      }
    );
    return { text, model };
  }
  throw new Error(`模型引擎 ${provider} 暂不支持结构化精讲`);
}

async function handleTranslateBatch(payload = {}) {
  const settings = await getSettings();
  const provider = payload.provider || settings.provider || 'deepseek';
  const sourceLang = payload.sourceLang || settings.sourceLang || 'auto';
  const targetLang = payload.targetLang || settings.targetLang || 'zh-CN';
  const style = payload.style || settings.style || 'natural';
  const items = (Array.isArray(payload.items) ? payload.items : [])
    .slice(0, 40)
    .map((it) => ({ id: String(it?.id || '').trim(), text: String(it?.text || '').trim().slice(0, 1500) }))
    .filter((it) => it.id && it.text);

  if (items.length === 0) throw new Error('缺少待翻译句子列表');

  const configuredModel =
    provider === 'gemini'
      ? (settings.models.gemini || 'gemini-3.1-flash-lite')
      : provider === 'deepseek'
        ? (settings.models.deepseek || 'deepseek-flash')
        : provider === 'qwen'
          ? (settings.models.qwen || 'qwen3.8-flash')
          : provider === 'custom-openai'
            ? (settings.models['custom-openai'] || 'gpt-4o-mini')
            : provider === 'youdao'
              ? (settings.models.youdao || 'general')
              : provider === 'bing'
                ? 'bing-web-free'
                : provider === 'google'
                  ? 'gtx-free'
                  : 'general';
  const thinkingTag =
    provider === 'deepseek'
      ? (settings.deepseekThinking || 'disabled')
      : provider === 'qwen'
        ? (settings.qwenThinking || 'disabled')
        : provider === 'custom-openai'
          ? (settings.customOpenAiThinking || 'disabled')
          : '';
  const customExtra =
    provider === 'custom-openai'
      ? `|${settings.endpoints?.['custom-openai'] || ''}|${Number(settings.customOpenAiTemperature ?? 0.2)}`
      : '';
  const makeBatchCacheKey = (txt) =>
    `${provider}|${configuredModel}|${thinkingTag}${customExtra}|${sourceLang}|${targetLang}|${style}|${txt}`;

  const startedAt = Date.now();
  const results = {};
  const uncached = [];

  for (const item of items) {
    const ck = makeBatchCacheKey(item.text);
    const hit = translateCache.get(ck);
    if (hit?.translatedText) {
      results[item.id] = hit.translatedText;
    } else {
      uncached.push(item);
    }
  }

  if (uncached.length === 0) {
    return { results, provider, model: configuredModel, elapsedMs: 0, cachedCount: items.length };
  }

  let usedModel = configuredModel;
  let actualProvider = provider;
  let fallbackFrom;
  let fallbackNotice;

  if (provider === 'bing') {
    const translatedList = await translateWithBingBatch(
      uncached.map((it) => it.text),
      targetLang
    );
    usedModel = 'bing-web-free';
    uncached.forEach((item, idx) => {
      const t = translatedList[idx] || '';
      if (t) {
        results[item.id] = t;
        const ck = makeBatchCacheKey(item.text);
        translateCache.set(ck, {
          translatedText: t,
          sourceLang: sourceLang !== 'auto' ? sourceLang : detectLanguageCode(item.text),
          targetLang,
          provider: 'bing',
          model: usedModel
        });
      }
    });
  } else if (provider === 'google') {
    let translatedList;
    const googleAllowed = bgCircuitBreaker ? !bgCircuitBreaker.isOpen('google') : true;
    if (googleAllowed) {
      const gStart = Date.now();
      try {
        translatedList = await translateWithGoogleFreeBatch(
          uncached.map((it) => it.text),
          targetLang
        );
        usedModel = 'gtx-free';
        bgCircuitBreaker?.recordSuccess('google', Date.now() - gStart);
      } catch (err) {
        const classified = bgCircuitBreaker?.recordFailure('google', err);
        translatedList = await translateWithBingBatch(
          uncached.map((it) => it.text),
          targetLang
        );
        actualProvider = 'bing';
        usedModel = 'bing-web-free';
        fallbackFrom = 'google';
        fallbackNotice = globalThis.LuminaCore?.resilience?.buildFallbackNotice
          ? globalThis.LuminaCore.resilience.buildFallbackNotice({
              fromLabel: 'Google 翻译',
              toLabel: '必应翻译',
              reason: classified?.shortReason
            })
          : GOOGLE_FALLBACK_NOTICE;
      }
    } else {
      translatedList = await translateWithBingBatch(
        uncached.map((it) => it.text),
        targetLang
      );
      actualProvider = 'bing';
      usedModel = 'bing-web-free';
      fallbackFrom = 'google';
      fallbackNotice = 'Google 通道冷却中，已直连必应翻译';
    }
    uncached.forEach((item, idx) => {
      const t = translatedList[idx] || '';
      if (t) {
        results[item.id] = t;
        if (!fallbackFrom) {
          const ck = makeBatchCacheKey(item.text);
          translateCache.set(ck, {
            translatedText: t,
            sourceLang: sourceLang !== 'auto' ? sourceLang : detectLanguageCode(item.text),
            targetLang,
            provider: actualProvider,
            model: usedModel
          });
        }
      }
    });
  } else if (provider === 'youdao') {
    const out = new Array(uncached.length);
    let cursor = 0;
    const concurrency = Math.min(4, uncached.length);
    const worker = async () => {
      while (cursor < uncached.length) {
        const idx = cursor++;
        const item = uncached[idx];
        const srcLang = sourceLang !== 'auto' ? sourceLang : detectLanguageCode(item.text);
        const t = await translateWithYoudao(
          settings.apiKeys.youdaoAppKey,
          settings.apiKeys.youdaoAppSecret,
          settings.endpoints.youdao || 'https://openapi.youdao.com/api',
          configuredModel,
          item.text,
          srcLang,
          targetLang
        );
        out[idx] = { id: item.id, text: item.text, t };
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    for (const row of out) {
      results[row.id] = row.t;
      const ck = makeBatchCacheKey(row.text);
      translateCache.set(ck, {
        translatedText: row.t,
        sourceLang: sourceLang !== 'auto' ? sourceLang : detectLanguageCode(row.text),
        targetLang,
        provider,
        model: configuredModel
      });
    }
  } else {
    const targetLabel = getTargetLanguageName(targetLang);
    const sourceDirective =
      sourceLang && sourceLang !== 'auto'
        ? `源语言为${getTargetLanguageName(sourceLang)}，`
        : '';
    const styleHint =
      style === 'academic'
        ? '学术严谨风格'
        : style === 'business'
          ? '商务正式风格'
          : style === 'concise'
            ? '精炼直白风格'
            : '自然流畅、地道易读的风格';
    const prompt = {
      system: [
        `你是一位专业双语文档译者。${sourceDirective}请将用户提供的句子 JSON 数组翻译为${targetLabel}（${styleHint}）。`,
        '严格要求：',
        '1. 结合上下文保持段落内术语统一、表达连贯。',
        '2. 必须严格只输出合法 JSON 数组，格式为 [{"id":"原id","t":"译文"}, ...]，条目数量与 id 与输入 100% 一一对应。',
        '3. 禁止输出任何 Markdown 代码块、解释或多余文字。'
      ].join('\n'),
      user: JSON.stringify(uncached.map((it) => ({ id: it.id, text: it.text }))),
      resolvedTarget: targetLang
    };

    const comp = await runExtensionLlmRaw(settings, provider, prompt);
    usedModel = comp.model;
    const parsed = extractJsonArrayFromText(comp.text);
    const mapped = new Map();
    if (parsed) {
      parsed.forEach((entry, idx) => {
        const id = typeof entry?.id === 'string' ? entry.id : uncached[idx]?.id;
        const tr = typeof entry?.t === 'string' ? entry.t.trim() : typeof entry?.translation === 'string' ? entry.translation.trim() : '';
        if (id && tr) mapped.set(id, tr);
      });
    }

    for (const item of uncached) {
      const t = mapped.get(item.id);
      if (t) {
        results[item.id] = t;
        const ck = makeBatchCacheKey(item.text);
        translateCache.set(ck, {
          translatedText: t,
          sourceLang: sourceLang !== 'auto' ? sourceLang : detectLanguageCode(item.text),
          targetLang,
          provider,
          model: usedModel
        });
      } else {
        const fallbackRes = await handleTranslate({ text: item.text, provider, sourceLang, targetLang, style });
        results[item.id] = fallbackRes.translatedText;
      }
    }
  }

  return {
    results,
    provider: actualProvider,
    model: usedModel,
    elapsedMs: Date.now() - startedAt,
    cachedCount: items.length - uncached.length,
    ...(fallbackFrom ? { fallbackFrom, fallbackNotice } : {})
  };
}

async function handleTestModel(payload) {
  const provider = payload.provider || 'deepseek';
  const startedAt = Date.now();
  const testPrompt = {
    srcCode: 'en-US',
    resolvedTarget: 'zh-CN',
    system: '你是一位专业译者。请仅输出译文本身，不要任何解释。',
    user: 'Hello'
  };

  if (provider === 'gemini') {
    const res = await translateWithGemini(
      payload.apiKey,
      payload.endpoint || 'https://generativelanguage.googleapis.com/v1beta',
      payload.model || 'gemini-3.1-flash-lite',
      testPrompt,
      false
    );
    return { latencyMs: Date.now() - startedAt, model: res.model, sampleOutput: res.translated };
  }

  if (provider === 'deepseek') {
    const model = (payload.model || 'deepseek-flash').trim();
    const out = await translateWithOpenAICompat(
      'deepseek',
      'DeepSeek',
      (payload.apiKey || '').trim(),
      payload.endpoint || 'https://api.deepseek.com',
      model,
      testPrompt,
      { deepseekThinking: payload.deepseekThinking || 'disabled', isProbe: true }
    );
    return { latencyMs: Date.now() - startedAt, model, sampleOutput: out };
  }

  if (provider === 'qwen') {
    const model = (payload.model || 'qwen3.8-flash').trim();
    const out = await translateWithOpenAICompat(
      'qwen',
      'Qwen',
      (payload.apiKey || '').trim(),
      payload.endpoint || 'https://maas.qianwenaiapi.com/compatible-mode/v1',
      model,
      testPrompt,
      { qwenThinking: payload.qwenThinking || 'disabled', isProbe: true }
    );
    return { latencyMs: Date.now() - startedAt, model, sampleOutput: out };
  }

  if (provider === 'youdao') {
    const domain = (payload.model || 'general').trim() || 'general';
    const out = await translateWithYoudao(
      payload.appKey,
      payload.appSecret,
      payload.endpoint || 'https://openapi.youdao.com/api',
      domain,
      'Hello',
      'en-US',
      'zh-CN'
    );
    return { latencyMs: Date.now() - startedAt, model: domain, sampleOutput: out };
  }

  if (provider === 'bing') {
    const out = await translateWithBing('Hello', 'zh-CN');
    return { latencyMs: Date.now() - startedAt, model: 'bing-web-free', sampleOutput: out };
  }

  if (provider === 'google') {
    try {
      const out = await translateWithGoogleFree('Hello', 'zh-CN');
      return { latencyMs: Date.now() - startedAt, model: 'gtx-free', sampleOutput: out };
    } catch {
      const out = await translateWithBing('Hello', 'zh-CN');
      return {
        latencyMs: Date.now() - startedAt,
        model: 'bing-web-free',
        sampleOutput: out,
        fallbackFrom: 'google',
        fallbackNotice: GOOGLE_FALLBACK_NOTICE
      };
    }
  }

  if (provider === 'custom-openai') {
    const model = (payload.model || 'openai/gpt-4o-mini').trim();
    const out = await translateWithOpenAICompat(
      'custom-openai',
      '自定义 OpenAI 兼容',
      (payload.apiKey || '').trim(),
      payload.endpoint || 'https://openrouter.ai/api/v1',
      model,
      testPrompt,
      {
        temperature: payload.customOpenAiTemperature,
        customOpenAiThinking: payload.customOpenAiThinking || 'disabled',
        isProbe: true
      }
    );
    return { latencyMs: Date.now() - startedAt, model, sampleOutput: out };
  }

  throw new Error(`不支持的模型引擎：${provider}`);
}
