importScripts('config-defaults.js', 'lumina-core.js', 'bg-translate.js', 'bg-dict.js', 'bg-tts.js', 'bg-vocab.js', 'bg-snapshot-ocr.js');

class LruCache {
  constructor(maxEntries, ttlMs = 0) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.map = new Map();
  }
  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this.ttlMs > 0 && Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    // Promote to MRU
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }
  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, {
      value,
      expiresAt: this.ttlMs > 0 ? Date.now() + this.ttlMs : 0
    });
    if (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
    }
  }
}

const translateCache = new LruCache(160, 15 * 60 * 1000);
const explainCache = new LruCache(80, 30 * 60 * 1000);
const wordPhoneticCache = new LruCache(320, 6 * 60 * 60 * 1000);
const wordEtymologyCache = new LruCache(160, 6 * 60 * 60 * 1000);
const ttsCache = new LruCache(48, 30 * 60 * 1000);
const inFlightTranslate = new Map();
const inFlightExplain = new Map();
const inFlightPhonetics = new Map();
const inFlightEtymology = new Map();
const inFlightTts = new Map();
const FETCH_TIMEOUT_MS = 25000;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([0x00ff]).buffer)[0] === 0xff;

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`接口请求超时（>${Math.round(timeoutMs / 1000)}s），请检查网络或代理设置。`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function getLuminaLangApi() {
  return globalThis.LuminaCore?.languages || null;
}

function getLuminaSiteRulesApi() {
  return globalThis.LuminaCore?.siteRules || null;
}

function mergeSettings(raw = {}) {
  const base = globalThis.LUMINA_DEFAULTS;
  const langApi = getLuminaLangApi();
  const siteRulesApi = getLuminaSiteRulesApi();
  const rawTts = raw.tts || {};
  const migratedPersona = normalizeVoicePersona(
    rawTts.voicePersona || rawTts.voiceZh || rawTts.voiceEn || base.tts.voicePersona,
    base.tts.voicePersona
  );
  const validTtsEngines = new Set(['edge-tts', 'google-free-tts', 'baidu-free-tts', 'gemini-tts', 'google-cloud-tts']);
  const validRawEngine = validTtsEngines.has(rawTts.engine) ? rawTts.engine : base.tts.engine;
  const resolvedEngine = rawTts.defaultMigratedToEdge ? validRawEngine : 'edge-tts';
  const resolvedFontSize = Math.min(20, Math.max(12, Math.round(Number(raw.popoverFontSize ?? base.popoverFontSize) || 14)));
  const resolvedTemp = Math.min(2, Math.max(0, Number(raw.customOpenAiTemperature ?? base.customOpenAiTemperature ?? 0.2)));
  const resolvedTargetLang = langApi
    ? langApi.normalizeTargetLang(raw.targetLang || base.targetLang)
    : (raw.targetLang || base.targetLang || 'zh-CN');
  const resolvedSourceLang = langApi
    ? langApi.normalizeSourceLang(raw.sourceLang || base.sourceLang || 'auto')
    : (raw.sourceLang || 'auto');
  const resolvedSiteRules = siteRulesApi
    ? siteRulesApi.sanitizeSiteRules(raw.siteRules ?? base.siteRules ?? [])
    : (Array.isArray(raw.siteRules) ? raw.siteRules : []);
  return {
    ...base,
    ...raw,
    sourceLang: resolvedSourceLang,
    targetLang: resolvedTargetLang,
    floatingBallEnabled: raw.floatingBallEnabled !== false,
    siteRules: resolvedSiteRules,
    streamingEnabled: raw.streamingEnabled !== false,
    dictOverlayWriteback: raw.dictOverlayWriteback === true,
    customOpenAiTemperature: Number.isFinite(resolvedTemp) ? resolvedTemp : 0.2,
    customOpenAiThinking: raw.customOpenAiThinking === 'enabled' ? 'enabled' : 'disabled',
    popoverFontSize: resolvedFontSize,
    models: { ...base.models, ...(raw.models || {}) },
    endpoints: { ...base.endpoints, ...(raw.endpoints || {}) },
    apiKeys: { ...base.apiKeys, ...(raw.apiKeys || {}) },
    tts: {
      ...base.tts,
      ...rawTts,
      engine: resolvedEngine,
      defaultMigratedToEdge: true,
      edgeVoice: normalizeEdgeVoiceId(rawTts.edgeVoice || base.tts.edgeVoice),
      geminiTtsModel: rawTts.geminiTtsModel || base.tts.geminiTtsModel,
      ttsStylePrompt: typeof rawTts.ttsStylePrompt === 'string' ? rawTts.ttsStylePrompt : base.tts.ttsStylePrompt,
      voicePersona: migratedPersona,
      englishAccent: rawTts.englishAccent === 'en-GB' ? 'en-GB' : 'en-US'
    }
  };
}

async function getSettings() {
  const stored = await chrome.storage.local.get('luminaSettings');
  return mergeSettings(stored.luminaSettings || {});
}

function detectLanguageCode(text) {
  const langApi = getLuminaLangApi();
  if (langApi?.detectTextLanguage) {
    return langApi.detectTextLanguage(text);
  }
  const sample = (text || '').trim();
  const zhCount = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  const enWords = (sample.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []).length;
  if (zhCount === 0) return 'en-US';
  if (enWords === 0) return 'zh-CN';
  return zhCount * 1.4 >= enWords ? 'zh-CN' : 'en-US';
}

function getTargetLanguageName(code) {
  const langApi = getLuminaLangApi();
  if (langApi?.getLanguageSpec) {
    return langApi.getLanguageSpec(code).nativeLabel;
  }
  const map = {
    'zh-CN': '简体中文',
    'en-US': 'English',
    'ja-JP': '日本語',
    'ko-KR': '한국어',
    'fr-FR': 'Français',
    'de-DE': 'Deutsch',
    'es-ES': 'Español'
  };
  return map[code] || '简体中文';
}

async function reinjectContentScriptsInOpenTabs() {
  if (!chrome.scripting?.executeScript) return;
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (!tab?.id || tab.discarded) continue;
      chrome.scripting
        .executeScript({
          target: { tabId: tab.id },
          files: ['lumina-core.js', 'content.js']
        })
        .catch(() => {});
    }
  } catch {
    // Ignore restricted tabs
  }
}

async function handleUpdatePref(patch = {}) {
  const current = await getSettings();
  const langApi = getLuminaLangApi();
  const siteRulesApi = getLuminaSiteRulesApi();
  const next = { ...current, tts: { ...current.tts } };
  if (typeof patch.targetLang === 'string' && patch.targetLang.trim()) {
    next.targetLang = langApi ? langApi.normalizeTargetLang(patch.targetLang) : patch.targetLang;
  }
  if (typeof patch.sourceLang === 'string' && patch.sourceLang.trim()) {
    next.sourceLang = langApi ? langApi.normalizeSourceLang(patch.sourceLang) : patch.sourceLang;
  }
  if (
    patch.provider &&
    ['deepseek', 'gemini', 'qwen', 'youdao', 'bing', 'google', 'custom-openai'].includes(patch.provider)
  ) {
    next.provider = patch.provider;
  }
  if (typeof patch.streamingEnabled === 'boolean') {
    next.streamingEnabled = patch.streamingEnabled;
  }
  if (typeof patch.dictOverlayWriteback === 'boolean') {
    next.dictOverlayWriteback = patch.dictOverlayWriteback;
  }
  if (typeof patch.floatingBallEnabled === 'boolean') {
    next.floatingBallEnabled = patch.floatingBallEnabled;
  }
  if (Array.isArray(patch.siteRules)) {
    next.siteRules = siteRulesApi ? siteRulesApi.sanitizeSiteRules(patch.siteRules) : patch.siteRules;
  } else if (patch.siteRulePatch && typeof patch.siteRulePatch === 'object' && siteRulesApi?.upsertSiteRule) {
    const p = patch.siteRulePatch;
    next.siteRules = siteRulesApi.upsertSiteRule(next.siteRules || [], p.pattern || '', {
      disableSelection: Boolean(p.disableSelection),
      disableVocabHighlight: Boolean(p.disableVocabHighlight),
      autoFullPageTranslate: Boolean(p.autoFullPageTranslate),
      ...(p.note ? { note: p.note } : {})
    });
  }
  if (patch.englishAccent === 'en-US' || patch.englishAccent === 'en-GB') {
    next.tts.englishAccent = patch.englishAccent;
  }
  if (typeof patch.popoverFontSize === 'number' && Number.isFinite(patch.popoverFontSize)) {
    next.popoverFontSize = Math.min(20, Math.max(12, Math.round(patch.popoverFontSize)));
  }
  await chrome.storage.local.set({ luminaSettings: next });
  return next;
}

chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: 'lumina-translate-selection',
        title: '使用 Lumina 翻译选中文本',
        contexts: ['selection']
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
    chrome.contextMenus.create(
      {
        id: 'lumina-open-vocab',
        title: '打开 Lumina 单词本与复习卡片',
        contexts: ['action', 'page']
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
    chrome.contextMenus.create(
      {
        id: 'lumina-open-doc-reader',
        title: '打开 Lumina 双语文档对照阅读器 (PDF/Word/TXT)',
        contexts: ['action', 'page']
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
    chrome.contextMenus.create(
      {
        id: 'lumina-capture-page-reader',
        title: '用 Lumina 双语阅读器精读当前网页（实时 DOM）',
        contexts: ['page', 'action']
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });

  // Preserve all existing API keys & migrate schema non-destructively on in-place updates
  if (details?.reason === 'update') {
    chrome.storage.local.get('luminaSettings', (res) => {
      if (res?.luminaSettings && typeof res.luminaSettings === 'object') {
        const merged = mergeSettings(res.luminaSettings);
        chrome.storage.local.set({ luminaSettings: merged });
      }
    });
  }

  // Pre-warm Edge TTS dynamic header rule so first voice playback has zero extra setup latency
  void ensureEdgeTtsDnrRule();

  // Start non-blocking IndexedDB v2 hydration + v1.7.x lossless migration
  void ensureIdbHydrationAndMigration();

  // Hot-reinject lumina-core.js + content.js into all already-open tabs
  reinjectContentScriptsInOpenTabs();
});

if (chrome.runtime.onStartup?.addListener) {
  chrome.runtime.onStartup.addListener(() => {
    void ensureEdgeTtsDnrRule();
    void ensureIdbHydrationAndMigration();
  });
}

// Long-lived SSE Streaming Translation Port ('lumina-translate-stream')
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'lumina-translate-stream') return;
  let activeController = null;
  port.onDisconnect.addListener(() => {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  });
  port.onMessage.addListener((msg) => {
    if (msg?.type === 'LUMINA_STREAM_ABORT') {
      if (activeController) activeController.abort();
      return;
    }
    if (msg?.type === 'LUMINA_STREAM_TRANSLATE') {
      if (activeController) activeController.abort();
      const controller = new AbortController();
      activeController = controller;
      handleStreamTranslate(msg.payload || {}, port, controller.signal).catch((error) => {
        if (error?.name === 'AbortError') return;
        try {
          port.postMessage({ type: 'error', error: error?.message || '流式翻译失败' });
        } catch {
          // port closed
        }
      });
    }
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'lumina-open-vocab') {
    chrome.tabs.create({ url: chrome.runtime.getURL('vocab.html') });
    return;
  }
  if (info.menuItemId === 'lumina-open-doc-reader') {
    chrome.tabs.create({ url: chrome.runtime.getURL('reader.html') });
    return;
  }
  if (info.menuItemId === 'lumina-capture-page-reader') {
    captureActiveTabToReader(tab).catch((err) => {
      console.warn('[Lumina] captureActiveTabToReader failed:', err);
    });
    return;
  }
  if (info.menuItemId === 'lumina-translate-selection' && tab?.id && info.selectionText) {
    chrome.tabs
      .sendMessage(tab.id, {
        type: 'LUMINA_TRIGGER_SELECTION',
        text: info.selectionText
      })
      .catch(() => {});
  }
});

async function captureLiveDomSnapshotInPage() {
  const MAX_HTML_CHARS = 8_500_000;
  const MAX_INLINE_IMAGES = 36;
  const MAX_SINGLE_IMAGE_CHARS = 1_400_000;
  const MAX_TOTAL_INLINE_CHARS = 5_200_000;
  const MAX_INLINE_DIM = 1600;
  const DEADLINE = Date.now() + 5500;
  const baseHref = document.baseURI || window.location.href;
  const pageOrigin = window.location.origin;

  const resolveAbs = (raw) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    if (/^(data:|blob:)/i.test(trimmed)) return trimmed;
    if (/^(javascript:|vbscript:)/i.test(trimmed)) return '';
    try {
      return new URL(trimmed, baseHref).href;
    } catch {
      return '';
    }
  };

  const isLikelyProtectedHost = (urlStr) => {
    try {
      const u = new URL(urlStr);
      if (u.origin === pageOrigin) return true;
      const h = u.hostname.toLowerCase();
      return /(qpic\.cn|weixin\.qq\.com|feishu\.cn|larksuite\.com|larkoffice\.com|notion\.so|notion-static\.com|zhimg\.com|csdnimg\.cn|jianshu\.io|sspai\.com|yuque\.com|alicdn\.com|byteimg\.com|twimg\.com)$/i.test(h);
    } catch {
      return false;
    }
  };

  const encodeImageElementViaCanvas = (imgEl) => {
    try {
      const nw = imgEl.naturalWidth || imgEl.width || 0;
      const nh = imgEl.naturalHeight || imgEl.height || 0;
      if (nw < 48 || nh < 48) return '';
      const scale = Math.min(1, MAX_INLINE_DIM / Math.max(nw, nh));
      const tw = Math.max(1, Math.round(nw * scale));
      const th = Math.max(1, Math.round(nh * scale));
      const c = document.createElement('canvas');
      c.width = tw;
      c.height = th;
      const ctx = c.getContext('2d');
      if (!ctx) return '';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, tw, th);
      ctx.drawImage(imgEl, 0, 0, tw, th);
      let dataUrl = '';
      try {
        dataUrl = c.toDataURL('image/webp', 0.82);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = c.toDataURL('image/jpeg', 0.82);
        }
      } catch {
        dataUrl = c.toDataURL('image/jpeg', 0.82);
      }
      c.width = 0;
      c.height = 0;
      return dataUrl && dataUrl.length <= MAX_SINGLE_IMAGE_CHARS ? dataUrl : '';
    } catch {
      return '';
    }
  };

  const blobToCompressedDataUrl = async (blob) => {
    if (!blob || blob.size === 0 || blob.size > 12_000_000) return '';
    const mime = String(blob.type || '').toLowerCase();
    if (mime && !/^image\/(png|jpe?g|webp|gif|bmp|avif)/i.test(mime)) return '';
    try {
      if (typeof createImageBitmap === 'function' && mime !== 'image/gif') {
        const bmp = await createImageBitmap(blob);
        const scale = Math.min(1, MAX_INLINE_DIM / Math.max(bmp.width || 1, bmp.height || 1));
        const tw = Math.max(1, Math.round(bmp.width * scale));
        const th = Math.max(1, Math.round(bmp.height * scale));
        const c = document.createElement('canvas');
        c.width = tw;
        c.height = th;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, tw, th);
          ctx.drawImage(bmp, 0, 0, tw, th);
          bmp.close?.();
          const dataUrl = c.toDataURL('image/jpeg', 0.82);
          c.width = 0;
          c.height = 0;
          if (dataUrl && dataUrl.length <= MAX_SINGLE_IMAGE_CHARS) return dataUrl;
        }
        bmp.close?.();
      }
    } catch {
      // Fall back to direct FileReader for small blobs
    }
    if (blob.size > 900_000) return '';
    return await new Promise((resolve) => {
      try {
        const reader = new FileReader();
        reader.onload = () => {
          const r = typeof reader.result === 'string' ? reader.result : '';
          resolve(r.length <= MAX_SINGLE_IMAGE_CHARS ? r : '');
        };
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      } catch {
        resolve('');
      }
    });
  };

  const fetchAndInlineUrl = async (urlStr) => {
    if (Date.now() > DEADLINE) return '';
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 2200) : null;
    try {
      const res = await fetch(urlStr, {
        credentials: 'include',
        mode: urlStr.startsWith('blob:') ? 'same-origin' : 'cors',
        signal: ctrl?.signal
      });
      if (!res.ok) return '';
      const blob = await res.blob();
      return await blobToCompressedDataUrl(blob);
    } catch {
      return '';
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  // Capture live resolved image URLs from the rendered DOM before cloning
  const liveImgs = Array.from(document.querySelectorAll('img'));
  const resolvedImgUrls = liveImgs.map((img) => {
    const candidates = [
      img.currentSrc,
      img.getAttribute('data-src'),
      img.getAttribute('data-original'),
      img.getAttribute('data-actualsrc'),
      img.getAttribute('data-lazy-src'),
      img.getAttribute('data-url'),
      img.getAttribute('src')
    ];
    for (const c of candidates) {
      const s = String(c || '').trim();
      if (!s || /^data:image\/svg\+xml/i.test(s) || /^data:image\/gif;base64,R0lGOD/i.test(s)) continue;
      const abs = resolveAbs(s);
      if (abs) return abs;
    }
    return '';
  });

  // Inline blob:, same-origin/protected, and loaded content images within strict byte/count/time budgets
  const inlinedImgUrls = new Array(liveImgs.length).fill('');
  let inlinedCount = 0;
  let inlinedTotalChars = 0;

  const candidateIndexes = [];
  for (let i = 0; i < liveImgs.length; i++) {
    const img = liveImgs[i];
    const abs = resolvedImgUrls[i];
    if (!abs || abs.startsWith('data:')) continue;
    const nw = img.naturalWidth || img.width || 0;
    const nh = img.naturalHeight || img.height || 0;
    const isBlob = abs.startsWith('blob:');
    if (!isBlob && (nw < 80 || nh < 60)) continue;
    // Prioritize blob: and protected/same-origin images first
    const priority = isBlob ? 0 : isLikelyProtectedHost(abs) ? 1 : 2;
    candidateIndexes.push({ idx: i, priority, abs, img });
  }
  candidateIndexes.sort((a, b) => a.priority - b.priority);

  for (const item of candidateIndexes) {
    if (inlinedCount >= MAX_INLINE_IMAGES || inlinedTotalChars >= MAX_TOTAL_INLINE_CHARS || Date.now() > DEADLINE) {
      break;
    }
    let dataUrl = '';
    if (item.img.complete && item.img.naturalWidth >= 48 && item.img.naturalHeight >= 48) {
      dataUrl = encodeImageElementViaCanvas(item.img);
    }
    if (!dataUrl && (item.abs.startsWith('blob:') || item.priority <= 1)) {
      dataUrl = await fetchAndInlineUrl(item.abs);
    }
    if (dataUrl && inlinedTotalChars + dataUrl.length <= MAX_TOTAL_INLINE_CHARS) {
      inlinedImgUrls[item.idx] = dataUrl;
      inlinedCount += 1;
      inlinedTotalChars += dataUrl.length;
    }
  }

  // Also snapshot substantial content <canvas> elements (e.g. charts/diagrams) into <img>
  const liveCanvases = Array.from(document.querySelectorAll('canvas'));
  const canvasDataUrls = liveCanvases.map((c) => {
    if (inlinedCount >= MAX_INLINE_IMAGES || inlinedTotalChars >= MAX_TOTAL_INLINE_CHARS) return '';
    const w = c.width || c.clientWidth || 0;
    const h = c.height || c.clientHeight || 0;
    if (w < 160 || h < 100) return '';
    try {
      const dataUrl = c.toDataURL('image/png');
      if (dataUrl && dataUrl.length <= MAX_SINGLE_IMAGE_CHARS && inlinedTotalChars + dataUrl.length <= MAX_TOTAL_INLINE_CHARS) {
        inlinedCount += 1;
        inlinedTotalChars += dataUrl.length;
        return dataUrl;
      }
    } catch {
      // Tainted canvas — skip cleanly
    }
    return '';
  });

  const buildHtmlFromClone = (useInlinedImages) => {
    const clone = document.documentElement.cloneNode(true);
    if (clone && clone.querySelectorAll) {
      const clonedImgs = Array.from(clone.querySelectorAll('img'));
      for (let i = 0; i < clonedImgs.length && i < resolvedImgUrls.length; i++) {
        const chosen = (useInlinedImages && inlinedImgUrls[i]) || resolvedImgUrls[i];
        if (chosen) {
          clonedImgs[i].setAttribute('src', chosen);
          if (useInlinedImages && inlinedImgUrls[i] && resolvedImgUrls[i] && !resolvedImgUrls[i].startsWith('blob:')) {
            clonedImgs[i].setAttribute('data-original-src', resolvedImgUrls[i]);
          }
          clonedImgs[i].removeAttribute('srcset');
          clonedImgs[i].removeAttribute('data-src');
        }
      }
      if (useInlinedImages && canvasDataUrls.some(Boolean)) {
        const clonedCanvases = Array.from(clone.querySelectorAll('canvas'));
        for (let i = 0; i < clonedCanvases.length && i < canvasDataUrls.length; i++) {
          const dataUrl = canvasDataUrls[i];
          if (!dataUrl || !clonedCanvases[i].parentNode) continue;
          const imgNode = document.createElement('img');
          imgNode.setAttribute('src', dataUrl);
          imgNode.setAttribute('alt', clonedCanvases[i].getAttribute('aria-label') || '图表');
          clonedCanvases[i].parentNode.replaceChild(imgNode, clonedCanvases[i]);
        }
      }
      const noisy = clone.querySelectorAll('script, style, noscript, template, iframe');
      for (const el of noisy) {
        el.remove();
      }
    }
    let htmlStr = clone && clone.outerHTML ? clone.outerHTML : document.documentElement.outerHTML || '';
    if (htmlStr.length > MAX_HTML_CHARS) {
      htmlStr = htmlStr.slice(0, MAX_HTML_CHARS);
    }
    return htmlStr;
  };

  let html = buildHtmlFromClone(true);
  // If inlining pushed HTML beyond safe transfer size, gracefully fall back to URL-only HTML
  if (html.length >= MAX_HTML_CHARS && inlinedCount > 0) {
    html = buildHtmlFromClone(false);
  }

  return {
    html,
    url: window.location.href,
    title: document.title || '',
    inlinedImageCount: inlinedCount,
    capturedAt: Date.now()
  };
}

async function captureActiveTabToReader(explicitTab) {
  let tab = explicitTab;
  if (!tab?.id) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs?.[0];
  }
  if (!tab?.id || !tab.url) {
    throw new Error('未找到当前活动网页标签页');
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(tab.url);
  } catch {
    throw new Error('当前页面地址无效，无法抓取');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('当前页面不支持抓取实时网页内容（仅支持 http/https 网页）');
  }
  if (!chrome.scripting?.executeScript) {
    throw new Error('当前浏览器版本不支持实时 DOM 抓取');
  }

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: captureLiveDomSnapshotInPage
  });
  const snapshot = results?.[0]?.result;
  if (!snapshot || !snapshot.html || snapshot.html.length < 40) {
    throw new Error('未能从当前页面提取到有效正文，请确认页面已加载完成');
  }

  try {
    await chrome.storage.local.set({ luminaPendingWebCapture: snapshot });
  } catch {
    // Quota fallback: strip inline data URLs from img src if storage quota is tight
    const compactHtml = snapshot.html.replace(
      /<img\b([^>]*?)\bsrc=["']data:image\/[^"']+["']([^>]*?)>/gi,
      (m, pre, post) => {
        const orig = /data-original-src=["']([^"']+)["']/i.exec(m);
        return orig ? `<img${pre}src="${orig[1]}"${post}>` : `<img${pre}src=""${post}>`;
      }
    );
    await chrome.storage.local.set({
      luminaPendingWebCapture: { ...snapshot, html: compactHtml.slice(0, 4_500_000) }
    });
  }
  const readerUrl = chrome.runtime.getURL('reader.html?pendingCapture=1');
  await chrome.tabs.create({ url: readerUrl });
  return { url: snapshot.url, title: snapshot.title, inlinedImageCount: snapshot.inlinedImageCount || 0 };
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'translate-selection') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      chrome.tabs.sendMessage(tab.id, { type: 'LUMINA_COMMAND_TRANSLATE' }).catch(() => {});
    }
  } else if (command === 'toggle-fullpage-translate') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      chrome.tabs.sendMessage(tab.id, { type: 'LUMINA_TOGGLE_FULLPAGE_TRANSLATE' }).catch(() => {});
    }
  }
});

let creatingOffscreenDoc = null;

async function ensureOffscreenDocument() {
  if (!chrome.offscreen?.createDocument) {
    throw new Error('当前浏览器不支持 Offscreen 音频播放');
  }
  const offscreenUrl = chrome.runtime.getURL('offscreen.html');
  if (typeof chrome.runtime.getContexts === 'function') {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    if (existing.length > 0) return;
  }
  if (creatingOffscreenDoc) {
    await creatingOffscreenDoc;
    return;
  }
  creatingOffscreenDoc = chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['AUDIO_PLAYBACK'],
    justification: '在任意网页严格 CSP 策略下可靠播放 Lumina 翻译朗读语音'
  });
  try {
    await creatingOffscreenDoc;
  } catch (err) {
    if (!/single offscreen document/i.test(String(err?.message || ''))) {
      throw err;
    }
  } finally {
    creatingOffscreenDoc = null;
  }
}

async function playAudioInOffscreen(payload, tabId) {
  await ensureOffscreenDocument();
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        target: 'offscreen',
        type: 'LUMINA_OFFSCREEN_PLAY',
        payload: {
          audioContent: payload.audioContent,
          mimeType: payload.mimeType,
          playbackId: payload.playbackId,
          playbackRate: payload.playbackRate,
          tabId: typeof tabId === 'number' ? tabId : null
        }
      },
      (res) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message || 'Offscreen 通信失败'));
          return;
        }
        if (!res?.ok) {
          reject(new Error(res?.error || 'Offscreen 音频播放失败'));
          return;
        }
        resolve(res);
      }
    );
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === 'offscreen') return false;

  if (message?.type === 'LUMINA_TRANSLATE') {
    handleTranslate(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '翻译失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_TEST_MODEL') {
    handleTestModel(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '连通性测试失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_TTS') {
    handleTts(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '语音合成失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_PLAY_OFFSCREEN_AUDIO') {
    playAudioInOffscreen(message.payload || {}, sender?.tab?.id)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message || 'Offscreen 播放失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_STOP_OFFSCREEN_AUDIO') {
    chrome.runtime.sendMessage({ target: 'offscreen', type: 'LUMINA_OFFSCREEN_STOP' }, () => {
      void chrome.runtime.lastError;
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message?.type === 'LUMINA_OFFSCREEN_ENDED' || message?.type === 'LUMINA_OFFSCREEN_ERROR') {
    if (typeof message.tabId === 'number') {
      chrome.tabs
        .sendMessage(message.tabId, {
          type: 'LUMINA_OFFSCREEN_AUDIO_ENDED',
          playbackId: message.playbackId,
          ...(message.type === 'LUMINA_OFFSCREEN_ERROR'
            ? { error: message.error || '音频播放失败' }
            : {})
        })
        .catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'LUMINA_UPDATE_PREF') {
    handleUpdatePref(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '保存偏好失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_TRANSLATE_BATCH') {
    handleTranslateBatch(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '批量翻译失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_FETCH_WEB_ARTICLE') {
    handleFetchWebArticle(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '抓取网页正文失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_FETCH_DOC_IMAGE') {
    handleFetchDocImage(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '加载文档插图失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_CHANNEL_HEALTH') {
    const channels = bgCircuitBreaker
      ? bgCircuitBreaker.getSnapshot(['google', 'bing'])
      : {};
    sendResponse({ ok: true, data: { channels } });
    return false;
  }

  if (message?.type === 'LUMINA_EXPLAIN') {
    handleExplain(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '语境深度解析失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_WORD_INSIGHTS') {
    handleWordInsights(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '词源与音标获取失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OFFLINE_DICT_LOOKUP') {
    lookupOfflineEcdictWord(message.payload?.word || '')
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '离线词典查询失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_LIST') {
    getVocabState()
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '读取单词本失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_TOGGLE') {
    handleVocabToggle(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '收藏失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_CHECK_BOOK_WORD') {
    handleCheckBookWord(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '词本状态检查失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_RECORD_LOOKUP') {
    handleVocabRecordLookup(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '记录查词次数失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_TRACK_LOOKUP') {
    handleVocabTrackLookup(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '记录查词频次失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_ENRICH') {
    enrichVocabEntryById(message.payload?.id || message.payload?.word)
      .then((entry) => sendResponse({ ok: true, data: { entry } }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '补全词条失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_ENRICH_ALL') {
    handleVocabEnrichAll()
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '批量补全词条失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_UPDATE') {
    handleVocabUpdate(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '更新词条失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_IMPORT') {
    handleVocabImport(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '导入词库失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_SET_HIGHLIGHT') {
    handleVocabSetHighlight(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '更新阅读微高亮设置失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OPEN_VOCAB') {
    const rawWord = String(message.payload?.word || '').trim().slice(0, 80);
    const qs = rawWord ? `?word=${encodeURIComponent(rawWord)}` : '';
    const url = chrome.runtime.getURL(`vocab.html${qs}`);
    chrome.tabs.create({ url });
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'LUMINA_OPEN_READER') {
    const params = new URLSearchParams();
    if (message.payload?.pending) params.set('pending', '1');
    if (message.payload?.pendingCapture) params.set('pendingCapture', '1');
    if (message.payload?.sourceUrl) {
      try {
        const parsedSource = new URL(String(message.payload.sourceUrl));
        if (parsedSource.protocol === 'http:' || parsedSource.protocol === 'https:' || parsedSource.protocol === 'file:') {
          params.set('sourceUrl', parsedSource.toString());
        }
      } catch {
        // ignore invalid or unsafe URL schemes
      }
    }
    const qs = params.toString();
    const url = chrome.runtime.getURL(`reader.html${qs ? `?${qs}` : ''}`);
    chrome.tabs.create({ url });
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'LUMINA_CAPTURE_ACTIVE_TAB_TO_READER') {
    captureActiveTabToReader(null)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || '抓取当前网页失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_STORAGE_OVERVIEW') {
    globalThis.LuminaCore.db
      .getStorageOverview()
      .then((data) =>
        sendResponse({
          ok: true,
          data: {
            ...data,
            dictCount: data.dictWords,
            lemmaCount: data.dictLemmas,
            overlayCount: data.dictOverlayCount,
            memoryCount: data.wordMemory,
            documentCount: data.documents,
            ttsCount: data.ttsCacheEntries,
            ttsBytes: data.ttsCacheBytes
          }
        })
      )
      .catch((error) => sendResponse({ ok: false, error: error.message || '读取存储概览失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OVERLAY_LIST') {
    const limit = Number(message.payload?.limit) || 200;
    globalThis.LuminaCore.db
      .listDictUserOverlays({ limit })
      .then((entries) => sendResponse({ ok: true, data: { entries, total: entries.length } }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '读取本地扩展词库失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OVERLAY_COUNT') {
    globalThis.LuminaCore.db
      .countDictUserOverlays()
      .then((count) => sendResponse({ ok: true, data: { count } }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '统计扩展词库失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OVERLAY_DELETE') {
    globalThis.LuminaCore.db
      .deleteDictUserOverlay(message.payload?.word || '')
      .then(() => globalThis.LuminaCore.db.countDictUserOverlays())
      .then((count) => sendResponse({ ok: true, data: { count } }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '删除扩展词条失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OVERLAY_CLEAR') {
    globalThis.LuminaCore.db
      .clearDictUserOverlay()
      .then(() => sendResponse({ ok: true, data: { count: 0 } }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '清空扩展词库失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_GET_CHANNEL_HEALTH') {
    const channels = bgCircuitBreaker
      ? bgCircuitBreaker.getSnapshot(['bing', 'google', 'dict', 'edge-tts'])
      : [];
    sendResponse({ ok: true, data: { channels, timestamp: Date.now() } });
    return false;
  }

  if (message?.type === 'LUMINA_RESET_CHANNEL_HEALTH') {
    const ch = typeof message.payload?.channel === 'string' ? message.payload.channel.trim() : undefined;
    bgCircuitBreaker?.reset(ch || undefined);
    const channels = bgCircuitBreaker
      ? bgCircuitBreaker.getSnapshot(['bing', 'google', 'dict', 'edge-tts'])
      : [];
    sendResponse({ ok: true, data: { channels, timestamp: Date.now() } });
    return false;
  }

  if (message?.type === 'LUMINA_LIST_OPENAI_MODELS') {
    handleListOpenAiModels(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '读取可用模型列表失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OCR_PDF_PAGE') {
    handleOcrPdfPage(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '视觉 AI OCR 识别失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_EXPORT_FULL_SNAPSHOT') {
    handleExportFullSnapshot(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '导出全量本地快照失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_IMPORT_FULL_SNAPSHOT') {
    handleImportFullSnapshot(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '恢复全量本地快照失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
