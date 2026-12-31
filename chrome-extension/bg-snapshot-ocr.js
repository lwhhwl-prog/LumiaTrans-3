// Lumina Translate MV3 Worker Module — Web Article Fetch, Vision OCR & Full Local Snapshots

function decodeExtensionHtmlBytes(rawBytes, contentType) {
  let charset = 'utf-8';
  const headerMatch = /charset\s*=\s*["']?([a-z0-9._-]+)/i.exec(String(contentType || ''));
  if (headerMatch?.[1]) {
    charset = headerMatch[1].toLowerCase();
  } else {
    const sampleLen = Math.min(rawBytes.byteLength, 4096);
    let headAscii = '';
    for (let i = 0; i < sampleLen; i++) headAscii += String.fromCharCode(rawBytes[i]);
    const metaMatch =
      /<meta\b[^>]*charset\s*=\s*["']?\s*([a-z0-9._-]+)/i.exec(headAscii) ||
      /<meta\b[^>]*content\s*=\s*["'][^"']*charset=([a-z0-9._-]+)/i.exec(headAscii);
    if (metaMatch?.[1]) charset = metaMatch[1].toLowerCase();
  }
  if (charset === 'gb2312' || charset === 'gbk') charset = 'gb18030';
  try {
    return new TextDecoder(charset, { fatal: false }).decode(rawBytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
  }
}

function getArticleTextLength(article) {
  if (!article || !Array.isArray(article.blocks)) return 0;
  return article.blocks.reduce((sum, b) => sum + String(b?.text || '').length, 0);
}

function normalizeUrlWithoutHash(urlStr) {
  try {
    const u = new URL(urlStr);
    u.hash = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return String(urlStr || '').replace(/#.*$/, '').replace(/\/+$/, '');
  }
}

async function captureDomFromTab(tabId) {
  if (!chrome.scripting?.executeScript) return null;
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      html: document.documentElement ? document.documentElement.outerHTML : '',
      url: location.href
    })
  });
  return results?.[0]?.result || null;
}

async function tryCaptureFromOpenTab(targetUrl) {
  if (!chrome.tabs?.query || !chrome.scripting?.executeScript) return null;
  const normTarget = normalizeUrlWithoutHash(targetUrl);
  try {
    const tabs = await chrome.tabs.query({});
    const match = tabs.find(
      (t) => t.id && t.url && t.status === 'complete' && normalizeUrlWithoutHash(t.url) === normTarget
    );
    if (!match?.id) return null;
    return await captureDomFromTab(match.id);
  } catch {
    return null;
  }
}

async function tryCaptureViaBackgroundTab(targetUrl) {
  if (!chrome.tabs?.create || !chrome.tabs?.remove || !chrome.scripting?.executeScript) return null;
  let createdTabId = null;
  try {
    const tab = await chrome.tabs.create({ url: targetUrl, active: false });
    createdTabId = tab?.id ?? null;
    if (!createdTabId) return null;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        chrome.tabs.onUpdated.removeListener(onUpdated);
        clearTimeout(hardTimer);
        resolve();
      };
      const onUpdated = (tabId, changeInfo) => {
        if (tabId === createdTabId && changeInfo.status === 'complete') {
          done();
        }
      };
      chrome.tabs.onUpdated.addListener(onUpdated);
      const hardTimer = setTimeout(done, 10000);
    });

    // Brief settle window so SPA frameworks (React/Next/Vue/Substack/WeChat) finish hydrating main body
    await new Promise((r) => setTimeout(r, 1500));
    return await captureDomFromTab(createdTabId);
  } catch {
    return null;
  } finally {
    if (createdTabId !== null) {
      chrome.tabs.remove(createdTabId).catch(() => {});
    }
  }
}

function isDisallowedExtHost(rawHostname) {
  const host = String(rawHostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.').map(Number);
    if (parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  if (host.includes(':')) {
    const clean = host.split('%')[0];
    if (/^(0+:){7}0*1$/.test(clean) || /^(0+:){7}0+$/.test(clean)) return true;
    if (/^(::ffff:|(0+:){5}ffff:)/i.test(clean)) return true;
    if (/^(fc|fd|fe[89ab]|ff)/i.test(clean)) return true;
    if (clean.startsWith('2002:')) return true;
  }
  return false;
}

async function handleFetchWebArticle(payload = {}) {
  const rawUrl = String(payload.url || '').trim();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('请输入有效的 http:// 或 https:// 网页链接');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持抓取 http:// 或 https:// 网页');
  }
  if (isDisallowedExtHost(parsed.hostname)) {
    throw new Error('出于安全限制，暂不允许抓取本地或局域网地址');
  }

  const parser = globalThis.LuminaCore?.epubAndArticle?.extractArticleFromHtml;
  if (!parser) {
    throw new Error('文章正文解析模块尚未加载');
  }

  // 1. Fast-path: if the user already has this exact page open in a Chrome tab, read the live rendered DOM
  let bestArticle = null;
  const openTabDom = await tryCaptureFromOpenTab(parsed.toString());
  if (openTabDom?.html) {
    const candidate = parser(openTabDom.html.slice(0, 8_000_000), openTabDom.url || parsed.toString());
    if (getArticleTextLength(candidate) >= 200) {
      return candidate;
    }
    bestArticle = candidate;
  }

  // 2. Direct network fetch (8MB cap + charset-aware decoding)
  let fetchError = null;
  let fetchedHtml = '';
  let fetchedFinalUrl = parsed.toString();
  try {
    const res = await fetchWithTimeout(
      parsed.toString(),
      {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Accept: 'text/html,application/xhtml+xml,text/markdown;q=0.9,text/plain;q=0.8'
        }
      },
      18000
    );
    if (!res.ok) {
      fetchError = new Error(`抓取网页失败 (HTTP ${res.status})`);
    } else {
      fetchedFinalUrl = res.url || parsed.toString();
      try {
        const finalParsed = new URL(fetchedFinalUrl);
        if (
          (finalParsed.protocol !== 'http:' && finalParsed.protocol !== 'https:') ||
          isDisallowedExtHost(finalParsed.hostname)
        ) {
          throw new Error('出于安全限制，暂不允许抓取本地或局域网地址');
        }
      } catch (redirectErr) {
        if (redirectErr?.message?.includes('安全限制')) throw redirectErr;
      }
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const buf = new Uint8Array(await res.arrayBuffer());
      const capped = buf.byteLength > 8_000_000 ? buf.subarray(0, 8_000_000) : buf;
      fetchedHtml = decodeExtensionHtmlBytes(capped, contentType);

      if (
        contentType.includes('text/plain') ||
        contentType.includes('text/markdown') ||
        contentType.includes('text/x-markdown')
      ) {
        const paragraphs = fetchedHtml
          .replace(/\r\n?/g, '\n')
          .split(/\n{2,}/)
          .map((s) => s.replace(/\s+/g, ' ').trim())
          .filter((s) => s.length >= 2);
        if (paragraphs.length > 0) {
          const hostname = new URL(fetchedFinalUrl).hostname.replace(/^www\./, '');
          return {
            title: hostname,
            author: '',
            siteName: hostname,
            sourceUrl: fetchedFinalUrl,
            blocks: paragraphs.map((text) => ({ kind: 'paragraph', text }))
          };
        }
      }

      const fetchedArticle = parser(fetchedHtml, fetchedFinalUrl);
      if (getArticleTextLength(fetchedArticle) > getArticleTextLength(bestArticle)) {
        bestArticle = fetchedArticle;
      }
    }
  } catch (err) {
    fetchError = err;
  }

  // 3. Automatic SPA / anti-bot fallback: if direct fetch failed or returned only a tiny JS shell,
  //    briefly render in a silent inactive tab to capture the full hydrated DOM.
  const bestLen = getArticleTextLength(bestArticle);
  const looksIncompleteSpa =
    !bestArticle ||
    bestLen < 700 && (Boolean(fetchError) || fetchedHtml.length > 8000 || /<script\b/i.test(fetchedHtml));

  if (looksIncompleteSpa) {
    const renderedDom = await tryCaptureViaBackgroundTab(parsed.toString());
    if (renderedDom?.html) {
      const renderedArticle = parser(
        renderedDom.html.slice(0, 8_000_000),
        renderedDom.url || fetchedFinalUrl
      );
      if (getArticleTextLength(renderedArticle) > bestLen) {
        bestArticle = renderedArticle;
      }
    }
  }

  if (!bestArticle?.blocks || bestArticle.blocks.length === 0) {
    if (fetchError) throw fetchError;
    throw new Error('未能从该页面提取出有效正文，该网站可能需要登录或完全由脚本渲染');
  }
  return bestArticle;
}

function sniffExtensionRasterMime(bytes, contentTypeHeader) {
  if (bytes.byteLength >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
    if (
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
    if (bytes.byteLength >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
      const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
      if (brand === 'avif' || brand === 'avis') return 'image/avif';
    }
  }
  const cleanHeader = String(contentTypeHeader || '').split(';')[0].trim().toLowerCase();
  const allowed = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp']);
  if (allowed.has(cleanHeader)) {
    return cleanHeader === 'image/jpg' ? 'image/jpeg' : cleanHeader;
  }
  return '';
}

function bytesToBase64Chunked(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function handleFetchDocImage(payload = {}) {
  const rawUrl = String(payload.url || '').trim();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('无效的图片地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持加载 http/https 图片');
  }
  const host = parsed.hostname.toLowerCase();
  if (isDisallowedExtHost(host)) {
    throw new Error('出于安全限制，不允许加载本地或内网图片');
  }

  let referer = '';
  if (/(^|\.)qpic\.cn$|(^|\.)weixin\.qq\.com$/i.test(host)) {
    referer = 'https://mp.weixin.qq.com/';
  } else if (payload.referer) {
    try {
      const refU = new URL(String(payload.referer));
      if (refU.protocol === 'http:' || refU.protocol === 'https:') {
        referer = `${refU.origin}/`;
      }
    } catch {
      // ignore invalid referer
    }
  } else {
    referer = `${parsed.origin}/`;
  }

  const headers = {
    Accept: 'image/avif,image/webp,image/apng,image/png,image/jpeg,image/gif,*/*;q=0.5'
  };
  if (referer) headers.Referer = referer;

  const res = await fetchWithTimeout(
    parsed.toString(),
    { method: 'GET', redirect: 'follow', headers },
    15000
  );
  if (!res.ok) {
    throw new Error(`图片请求失败 (HTTP ${res.status})`);
  }
  if (res.url) {
    try {
      const finalImgUrl = new URL(res.url);
      if (
        (finalImgUrl.protocol !== 'http:' && finalImgUrl.protocol !== 'https:') ||
        isDisallowedExtHost(finalImgUrl.hostname)
      ) {
        throw new Error('出于安全限制，不允许加载本地或内网图片');
      }
    } catch (redirectErr) {
      if (redirectErr?.message?.includes('安全限制')) throw redirectErr;
    }
  }
  const contentType = res.headers.get('content-type') || '';
  if (/svg|html|javascript|xml/i.test(contentType)) {
    throw new Error('不支持非位图格式图片');
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > 10 * 1024 * 1024) {
    throw new Error('图片体积超过 10MB 限制或为空');
  }
  const mime = sniffExtensionRasterMime(buf, contentType);
  if (!mime) {
    throw new Error('无法识别的位图图片格式');
  }
  return {
    dataUrl: `data:${mime};base64,${bytesToBase64Chunked(buf)}`,
    contentType: mime,
    size: buf.byteLength
  };
}

// ============================================================================
// Extension Local Model Discovery, Scanned PDF Vision OCR & Full Local Snapshot
// ============================================================================
async function handleListOpenAiModels(payload = {}) {
  const settings = await getSettings();
  const rawEndpoint = String(payload.endpoint || settings.endpoints?.['custom-openai'] || '').trim();
  const apiKey = String(payload.apiKey ?? settings.apiKeys?.['custom-openai'] ?? '').trim();
  if (!rawEndpoint) {
    throw new Error('请先填写兼容网关 Base URL（如 http://localhost:11434/v1）');
  }
  let parsed;
  try {
    parsed = new URL(rawEndpoint);
  } catch {
    throw new Error('网关地址格式无效，请输入 http:// 或 https:// 地址');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('仅支持 http:// 或 https:// 网关地址');
  }
  let basePath = parsed.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  if (!basePath || basePath === '/') basePath = '/v1';
  const modelsUrl = `${parsed.origin}${basePath}/models`;

  const headers = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetchWithTimeout(modelsUrl, { method: 'GET', headers }, 8000);
  if (!res.ok) {
    throw new Error(`读取模型列表失败 (HTTP ${res.status})`);
  }
  const json = await res.json();
  const rawList = Array.isArray(json?.data)
    ? json.data.map((m) => String(m?.id || m?.name || '').trim())
    : Array.isArray(json?.models)
      ? json.models.map((m) => String(m?.id || m?.name || m?.model || '').trim())
      : [];
  const models = Array.from(new Set(rawList.filter(Boolean))).slice(0, 120);
  return { endpoint: modelsUrl, models };
}

async function handleOcrPdfPage(payload = {}) {
  const settings = await getSettings();
  const pageNumber = Math.max(1, Math.min(5000, Math.floor(Number(payload.pageNumber) || 1)));
  const imageData = String(payload.imageData || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').replace(/\s+/g, '');
  const mimeType = String(payload.mimeType || 'image/jpeg').toLowerCase();
  if (!imageData || imageData.length < 64) {
    throw new Error('扫描页图像数据为空，无法识别');
  }

  const startedAt = Date.now();
  const langHint = String(payload.langHint || '').trim();
  const prompt = [
    'You are a high-precision academic document OCR and reading-order layout engine.',
    langHint ? `Primary document language hint: ${langHint}.` : 'Auto-detect document language.',
    'Extract ALL readable content from this PDF page in natural human reading order (handle two-column layouts column-by-column).',
    'Rules:',
    '- Preserve exact original wording and language; do NOT translate.',
    '- Merge broken intra-paragraph line breaks cleanly; strip hyphenation across line wraps.',
    '- Omit repetitive running page headers, page numbers, and decorative watermarks.',
    '- Classify each block as heading, paragraph, list_item, blockquote, math_display (clean LaTeX without $$ wrappers), table (clean Markdown pipe table), or code.',
    '- For inline math inside paragraphs, wrap expressions in $...$ LaTeX.',
    '- For each block, include a tight normalized bounding box "bbox":[ymin,xmin,ymax,xmax] using integers 0..1000 (top-left origin).',
    '- Return STRICT JSON only (no markdown fences): {"blocks":[{"kind":"heading"|"paragraph"|"list_item"|"blockquote"|"math_display"|"table"|"code","headingLevel":2,"text":"...","bbox":[ymin,xmin,ymax,xmax]}]}'
  ].join('\n');

  const validKinds = new Set(['heading', 'paragraph', 'list_item', 'blockquote', 'math_display', 'table', 'code']);

  const parseOcrBlocksFromRaw = (rawText) => {
    const cleaned = String(rawText || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
    const s = cleaned.indexOf('{');
    const e = cleaned.lastIndexOf('}');
    if (s !== -1 && e > s) {
      try {
        const parsed = JSON.parse(cleaned.slice(s, e + 1));
        if (Array.isArray(parsed?.blocks)) {
          return parsed.blocks
            .map((b) => {
              const rawKind = String(b?.kind || 'paragraph').toLowerCase().trim();
              const kind = validKinds.has(rawKind) ? rawKind : 'paragraph';
              const out = {
                kind,
                text: String(b?.text || '').trim()
              };
              if (kind === 'heading' && Number.isFinite(Number(b?.headingLevel))) {
                out.headingLevel = Math.min(4, Math.max(1, Math.round(Number(b.headingLevel))));
              }
              if (Array.isArray(b?.bbox) && b.bbox.length === 4) {
                const nums = b.bbox.map((v) => Math.round(Number(v)));
                if (nums.every((n) => Number.isFinite(n)) && nums[2] > nums[0] + 2 && nums[3] > nums[1] + 2) {
                  out.bbox = [
                    Math.max(0, Math.min(1000, nums[0])),
                    Math.max(0, Math.min(1000, nums[1])),
                    Math.max(0, Math.min(1000, nums[2])),
                    Math.max(0, Math.min(1000, nums[3]))
                  ];
                }
              }
              return out;
            })
            .filter((b) => b.text.length > 0);
        }
      } catch {
        // fallback below
      }
    }
    return cleaned
      .split(/\n{2,}/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text) => ({ kind: 'paragraph', text }));
  };

  const geminiKey = String(settings.apiKeys?.gemini || '').trim();
  if (geminiKey) {
    const base = String(settings.endpoints?.gemini || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
    const candidates = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
    let lastErr = '';
    for (const model of candidates) {
      const url = `${base}/models/${encodeURIComponent(model)}:generateContent`;
      try {
        const res = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiKey
            },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { inlineData: { mimeType, data: imageData } },
                    { text: prompt }
                  ]
                }
              ],
              generationConfig: {
                responseMimeType: 'application/json',
                ...(model === 'gemini-3.5-flash-lite'
                  ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } }
                  : {})
              }
            })
          },
          25000
        );
        if (res.ok) {
          const data = await res.json();
          const rawText = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
          const blocks = parseOcrBlocksFromRaw(rawText);
          return {
            pageNumber,
            blocks,
            rawText: blocks.map((b) => b.text).join('\n\n'),
            model,
            elapsedMs: Date.now() - startedAt
          };
        }
        lastErr = `Gemini OCR (${model}) 返回 HTTP ${res.status}`;
        if (res.status !== 503 && res.status !== 429 && res.status !== 404) {
          throw new Error(lastErr);
        }
      } catch (err) {
        lastErr = err?.message || lastErr || 'Gemini OCR 请求失败';
        if (!/503|429|404|超时/i.test(lastErr)) throw err;
      }
    }
    throw new Error(lastErr || 'Gemini 视觉 OCR 暂时不可用，请稍后重试。');
  }

  // Fallback: Custom OpenAI-compatible vision endpoint (e.g., OpenRouter / local Qwen-VL / GPT-4o-mini)
  const customEndpoint = String(settings.endpoints?.['custom-openai'] || '').trim();
  const customModel = String(settings.models?.['custom-openai'] || '').trim();
  const customKey = String(settings.apiKeys?.['custom-openai'] || '').trim();
  if (customEndpoint && customModel) {
    let chatUrl = customEndpoint.replace(/\/+$/, '');
    if (!chatUrl.endsWith('/chat/completions')) chatUrl += '/chat/completions';
    const headers = { 'Content-Type': 'application/json' };
    if (customKey) headers.Authorization = `Bearer ${customKey}`;
    const res = await fetchWithTimeout(
      chatUrl,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: customModel,
          temperature: 0.1,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageData}` } }
              ]
            }
          ]
        })
      },
      25000
    );
    if (!res.ok) {
      throw new Error(`自定义视觉接口 OCR 失败 (HTTP ${res.status})`);
    }
    const data = await res.json();
    const rawText = data?.choices?.[0]?.message?.content || '';
    const blocks = parseOcrBlocksFromRaw(rawText);
    return {
      pageNumber,
      blocks,
      rawText: blocks.map((b) => b.text).join('\n\n'),
      model: customModel,
      elapsedMs: Date.now() - startedAt
    };
  }

  throw new Error('扫描版 PDF 视觉 OCR 需要配置 Gemini API Key（或在自定义 OpenAI 中配置支持视觉的模型，如 gpt-4o-mini / qwen-vl）。');
}

function openReaderCacheIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('lumina_ext_reader_v1', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('pending_files')) db.createObjectStore('pending_files');
      if (!db.objectStoreNames.contains('doc_translations')) db.createObjectStore('doc_translations');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readAllReaderDocCaches() {
  try {
    const db = await openReaderCacheIdb();
    return await new Promise((resolve) => {
      const out = [];
      const tx = db.transaction('doc_translations', 'readonly');
      const store = tx.objectStore('doc_translations');
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) {
          resolve(out);
          return;
        }
        if (out.length < 80) {
          out.push({ key: String(cursor.key), value: cursor.value });
        }
        cursor.continue();
      };
      cursorReq.onerror = () => resolve(out);
    });
  } catch {
    return [];
  }
}

async function writeReaderDocCaches(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  try {
    const db = await openReaderCacheIdb();
    let count = 0;
    await new Promise((resolve) => {
      const tx = db.transaction('doc_translations', 'readwrite');
      const store = tx.objectStore('doc_translations');
      for (const item of entries.slice(0, 80)) {
        if (item && typeof item.key === 'string' && item.value !== undefined) {
          store.put(item.value, item.key);
          count += 1;
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    return count;
  } catch {
    return 0;
  }
}

async function handleExportFullSnapshot(payload = {}) {
  const includeKeys = payload.includeKeys !== false;
  const settings = await getSettings();
  const settingsCopy = JSON.parse(JSON.stringify(settings));
  if (!includeKeys && settingsCopy.apiKeys && typeof settingsCopy.apiKeys === 'object') {
    for (const k of Object.keys(settingsCopy.apiKeys)) {
      settingsCopy.apiKeys[k] = '';
    }
  }

  const vocabState = await getVocabState();
  const vocabEntries = Array.isArray(vocabState?.entries) ? vocabState.entries : [];

  let overlays = [];
  let savedDocs = [];
  if (globalThis.LuminaCore?.db) {
    try {
      overlays = await globalThis.LuminaCore.db.listDictUserOverlays({ limit: 5000 });
    } catch {
      overlays = [];
    }
    try {
      const docSummaries = await globalThis.LuminaCore.db.listReaderDocuments();
      for (const summary of (docSummaries || []).slice(0, 40)) {
        const recId = summary.docId || summary.id;
        const fullDoc = recId ? await globalThis.LuminaCore.db.getReaderDocument(recId) : null;
        if (fullDoc) savedDocs.push(fullDoc);
      }
    } catch {
      savedDocs = [];
    }
  }
  const docCaches = await readAllReaderDocCaches();

  const snapshot = {
    schema: 'lumina-full-snapshot-v1',
    app: 'Lumina Translate',
    version: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    includesApiKeys: includeKeys,
    settings: settingsCopy,
    vocab: {
      highlightEnabled: vocabState?.highlightEnabled !== false,
      entries: vocabEntries
    },
    dictUserOverlay: overlays,
    readerDocuments: savedDocs,
    readerCaches: docCaches
  };

  return {
    snapshot,
    stats: {
      vocabCount: vocabEntries.length,
      overlayCount: overlays.length,
      docCount: savedDocs.length,
      docCacheCount: docCaches.length
    }
  };
}

async function handleImportFullSnapshot(payload = {}) {
  const snap = payload.snapshot;
  if (!snap || typeof snap !== 'object') {
    throw new Error('快照文件格式无效');
  }

  let settingsRestored = false;
  let restoredSettings = null;
  if (snap.settings && typeof snap.settings === 'object') {
    const current = await getSettings();
    const merged = mergeSettings(snap.settings);
    // If snapshot was sanitized (no keys), preserve user's existing local API keys
    if (snap.includesApiKeys === false && current.apiKeys && merged.apiKeys) {
      for (const k of Object.keys(current.apiKeys)) {
        if (!merged.apiKeys[k] && current.apiKeys[k]) {
          merged.apiKeys[k] = current.apiKeys[k];
        }
      }
    }
    await new Promise((resolve) => chrome.storage.local.set({ luminaSettings: merged }, resolve));
    settingsRestored = true;
    restoredSettings = merged;
  }

  // Compatible with full snapshot, vocab-only export, and Web Studio /api/vocab/snapshot export
  const vocabList = Array.isArray(snap.vocab?.entries)
    ? snap.vocab.entries
    : Array.isArray(snap.entries)
      ? snap.entries
      : Array.isArray(snap.words)
        ? snap.words
        : [];
  let vocabImported = 0;
  if (vocabList.length > 0) {
    const res = await handleVocabImport({ entries: vocabList });
    vocabImported = Number(res?.added || 0) + Number(res?.updated || 0) || vocabList.length;
  }
  if (typeof snap.vocab?.highlightEnabled === 'boolean') {
    await handleVocabSetHighlight({ enabled: snap.vocab.highlightEnabled });
  }

  let overlayImported = 0;
  if (Array.isArray(snap.dictUserOverlay) && globalThis.LuminaCore?.db?.upsertDictUserOverlay) {
    for (const item of snap.dictUserOverlay) {
      if (item && typeof item.word === 'string' && item.word.trim()) {
        try {
          await globalThis.LuminaCore.db.upsertDictUserOverlay(item);
          overlayImported += 1;
        } catch {
          // skip malformed overlay
        }
      }
    }
  }

  let docsImported = 0;
  if (Array.isArray(snap.readerDocuments) && globalThis.LuminaCore?.db?.saveReaderDocument) {
    for (const docRec of snap.readerDocuments) {
      const recId = docRec?.docId || docRec?.id;
      if (docRec && typeof recId === 'string') {
        try {
          await globalThis.LuminaCore.db.saveReaderDocument({ ...docRec, docId: recId });
          docsImported += 1;
        } catch {
          // skip malformed doc
        }
      }
    }
  }

  const docCachesImported = await writeReaderDocCaches(snap.readerCaches || []);

  return {
    settingsRestored,
    restoredSettings,
    vocabImported,
    overlayImported,
    docsImported,
    docCachesImported
  };
}

