let currentSettings = { ...globalThis.LUMINA_DEFAULTS };
let lastResult = null;
let audioPlayer = null;
let popupTranslateSeq = 0;
let activePopupStreamPort = null;

const POPUP_HISTORY_KEY = 'luminaPopupLookupHistory';
const POPUP_HISTORY_MAX = 25;

function getPopupHistoryApi() {
  const core = globalThis.LuminaCore && globalThis.LuminaCore.lookupHistory;
  if (core) return core;
  const norm = (t) => String(t || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const preview = (t, max = 16) => {
    const c = String(t || '').trim().replace(/\s+/g, ' ');
    const arr = Array.from(c);
    return arr.length <= max ? c : `${arr.slice(0, max).join('')}…`;
  };
  return {
    createLookupHistory: (maxSize = POPUP_HISTORY_MAX) => ({ entries: [], index: -1, maxSize }),
    restoreLookupHistory: (raw, maxSize = POPUP_HISTORY_MAX) => {
      if (!raw || !Array.isArray(raw.entries) || raw.entries.length === 0) {
        return { entries: [], index: -1, maxSize };
      }
      const entries = raw.entries.slice(-maxSize);
      const index = Math.max(0, Math.min(entries.length - 1, Number(raw.index) || entries.length - 1));
      return { entries, index, maxSize };
    },
    pushLookupHistory: (st, sourceText, snapshot, now = Date.now()) => {
      const clean = String(sourceText || '').trim();
      const key = norm(clean);
      if (!key) return st;
      const cur = st.index >= 0 && st.index < st.entries.length ? st.entries[st.index] : null;
      if (cur && cur.key === key) {
        const next = st.entries.slice();
        next[st.index] = { key, sourceText: clean, snapshot, updatedAt: now };
        return { ...st, entries: next };
      }
      const head = st.index >= 0 ? st.entries.slice(0, st.index + 1) : [];
      head.push({ key, sourceText: clean, snapshot, updatedAt: now });
      const trimmed = head.length > st.maxSize ? head.slice(head.length - st.maxSize) : head;
      return { ...st, entries: trimmed, index: trimmed.length - 1 };
    },
    updateLookupHistorySnapshot: (st, sourceText, updater, now = Date.now()) => {
      const key = norm(sourceText);
      if (!key || st.index < 0 || st.index >= st.entries.length) return st;
      const cur = st.entries[st.index];
      if (!cur || cur.key !== key) return st;
      const next = st.entries.slice();
      next[st.index] = { ...cur, snapshot: updater(cur.snapshot), updatedAt: now };
      return { ...st, entries: next };
    },
    stepLookupHistory: (st, delta) => {
      const idx = st.index + delta;
      if (idx < 0 || idx >= st.entries.length) return { state: st, entry: null };
      const next = { ...st, index: idx };
      return { state: next, entry: next.entries[idx] || null };
    },
    enterFreshLookupSlot: (st) => (st.entries.length > 0 ? { ...st, index: st.entries.length } : st),
    getLookupHistoryMeta: (st) => {
      const size = st.entries.length;
      const idx = st.index;
      const canBack = idx > 0 && idx <= size;
      const canForward = idx >= 0 && idx < size - 1;
      const prevEntry = canBack ? st.entries[idx - 1] : null;
      const nextEntry = canForward ? st.entries[idx + 1] : null;
      return {
        canBack,
        canForward,
        prevEntry,
        nextEntry,
        currentEntry: idx >= 0 && idx < size ? st.entries[idx] : null,
        backPreview: prevEntry ? preview(prevEntry.sourceText) : '',
        forwardPreview: nextEntry ? preview(nextEntry.sourceText) : '',
        size,
        index: idx
      };
    }
  };
}

let popupHistoryState = getPopupHistoryApi().createLookupHistory(POPUP_HISTORY_MAX);

const sourceLangSelect = document.getElementById('sourceLangSelect');
const targetLangSelect = document.getElementById('targetLangSelect');
const swapLangBtn = document.getElementById('swapLangBtn');
const toggleFullPageBtn = document.getElementById('toggleFullPageBtn');
const toggleFullPageLabel = document.getElementById('toggleFullPageLabel');
const capturePageReaderBtn = document.getElementById('capturePageReaderBtn');
const siteHostMeta = document.getElementById('siteHostMeta');
const siteDisableSelBtn = document.getElementById('siteDisableSelBtn');
const siteDisableHlBtn = document.getElementById('siteDisableHlBtn');
const engineMeta = document.getElementById('engineMeta');
const sourceInput = document.getElementById('sourceInput');
const translateBtn = document.getElementById('translateBtn');
const resultBox = document.getElementById('resultBox');
const resultText = document.getElementById('resultText');
const statusMsg = document.getElementById('statusMsg');
const youdaoDictLink = document.getElementById('youdaoDictLink');
const popupPanel = document.getElementById('popupPanel');
const popupNavBack = document.getElementById('popupNavBack');
const popupNavForward = document.getElementById('popupNavForward');

let activeTabId = null;
let activeTabHost = '';
let activeTabFpActive = false;

function getPopupHistoryStorage() {
  if (typeof chrome !== 'undefined' && chrome.storage) {
    return chrome.storage.session || chrome.storage.local;
  }
  return null;
}

function persistPopupHistory() {
  const store = getPopupHistoryStorage();
  if (!store) return;
  try {
    store.set({ [POPUP_HISTORY_KEY]: popupHistoryState });
  } catch {
    // ignore storage errors
  }
}

function updatePopupHistoryButtons() {
  if (!popupNavBack || !popupNavForward) return;
  const meta = getPopupHistoryApi().getLookupHistoryMeta(popupHistoryState);
  popupNavBack.disabled = !meta.canBack;
  popupNavBack.title = meta.canBack ? `返回：${meta.backPreview} (Alt+←)` : '暂无上一个查询';
  popupNavBack.setAttribute(
    'aria-label',
    meta.canBack ? `返回上一个查询：${meta.backPreview}` : '暂无上一个查询'
  );
  popupNavForward.disabled = !meta.canForward;
  popupNavForward.title = meta.canForward ? `前进：${meta.forwardPreview} (Alt+→)` : '暂无下一个查询';
  popupNavForward.setAttribute(
    'aria-label',
    meta.canForward ? `前进下一个查询：${meta.forwardPreview}` : '暂无下一个查询'
  );
}

function recordPopupHistoryPush(sourceText, data) {
  popupHistoryState = getPopupHistoryApi().pushLookupHistory(popupHistoryState, sourceText, {
    translatedText: data?.translatedText || '',
    sourceLang: data?.sourceLang || (currentSettings.targetLang?.startsWith('zh') ? 'en-US' : 'zh-CN'),
    targetLang: data?.targetLang || currentSettings.targetLang || 'zh-CN',
    provider: data?.provider || currentSettings.provider || 'deepseek',
    fallbackNotice: data?.fallbackNotice || ''
  });
  updatePopupHistoryButtons();
  persistPopupHistory();
}

function navigatePopupHistory(delta) {
  const res = getPopupHistoryApi().stepLookupHistory(popupHistoryState, delta);
  if (!res || !res.entry) return;
  popupHistoryState = res.state;
  updatePopupHistoryButtons();
  persistPopupHistory();

  popupTranslateSeq += 1;
  if (activePopupStreamPort) {
    try { activePopupStreamPort.disconnect(); } catch { /* ignore */ }
    activePopupStreamPort = null;
  }
  translateBtn.textContent = '翻译';
  translateBtn.disabled = false;
  if (popupPanel) popupPanel.classList.remove('is-loading');
  stopPopupAudio();

  const entry = res.entry;
  const snap = entry.snapshot || {};
  sourceInput.value = entry.sourceText;
  updateYoudaoDictLink();

  if (snap.targetLang && snap.targetLang !== currentSettings.targetLang) {
    currentSettings.targetLang = snap.targetLang;
    renderDirection();
  }

  if (snap.translatedText) {
    lastResult = {
      sourceText: snap.sourceText || '',
      translatedText: snap.translatedText,
      sourceLang: snap.sourceLang || 'en-US',
      targetLang: snap.targetLang || currentSettings.targetLang || 'zh-CN',
      provider: snap.provider || currentSettings.provider,
      fallbackNotice: snap.fallbackNotice || ''
    };
    resultText.textContent = snap.translatedText;
    resultBox.classList.add('visible');
    statusMsg.textContent = snap.fallbackNotice || '';
  } else {
    runQuickTranslate({ skipHistoryPush: true });
  }
}

(() => {
  const store = getPopupHistoryStorage();
  if (!store) return;
  try {
    store.get(POPUP_HISTORY_KEY, (res) => {
      const api = getPopupHistoryApi();
      const restored = api.restoreLookupHistory(res?.[POPUP_HISTORY_KEY], POPUP_HISTORY_MAX);
      if (restored.entries.length > 0) {
        popupHistoryState =
          typeof api.enterFreshLookupSlot === 'function' ? api.enterFreshLookupSlot(restored) : restored;
        updatePopupHistoryButtons();
      }
    });
  } catch {
    // ignore
  }
})();

const PROVIDER_NAMES = {
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  youdao: '有道翻译',
  bing: '必应翻译',
  google: 'Google 翻译',
  'custom-openai': '自定义 OpenAI'
};

function updateYoudaoDictLink() {
  if (!youdaoDictLink) return;
  const raw = sourceInput.value.trim();
  const cleaned = raw
    .replace(/^[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+$/g, '')
    .replace(/\s+/g, ' ');
  const isWordOrPhrase =
    Boolean(cleaned) &&
    !/[\r\n]/.test(raw) &&
    !/[。！？!?;；\n]/.test(cleaned) &&
    !/\.\s/.test(cleaned) &&
    (/[\u4e00-\u9fff]/.test(cleaned)
      ? cleaned.length <= 12
      : cleaned.split(' ').filter(Boolean).length <= 4 && cleaned.length <= 42);
  youdaoDictLink.href = isWordOrPhrase
    ? `https://dict.youdao.com/w/${encodeURIComponent(cleaned)}/`
    : 'https://dict.youdao.com/';
}

function getLangLabel(code) {
  const api = globalThis.LuminaCore?.languages;
  if (api?.getLanguageSpec) return api.getLanguageSpec(code).nativeLabel;
  const fallback = {
    'zh-CN': '简体中文',
    'en-US': 'English',
    'ja-JP': '日本語',
    'ko-KR': '한국어',
    'fr-FR': 'Français',
    'de-DE': 'Deutsch',
    'es-ES': 'Español'
  };
  return fallback[code] || '简体中文';
}

function getLangShort(code) {
  const api = globalThis.LuminaCore?.languages;
  if (api?.getLanguageSpec) return api.getLanguageSpec(code).shortLabel;
  return code === 'zh-CN' ? '中文' : String(code || 'EN').split('-')[0].toUpperCase();
}

function renderDirection() {
  const target = currentSettings.targetLang || 'zh-CN';
  const source = currentSettings.sourceLang || 'auto';
  if (sourceLangSelect) {
    sourceLangSelect.value = source;
  }
  if (targetLangSelect) {
    targetLangSelect.value = target;
  }
  const pName = PROVIDER_NAMES[currentSettings.provider] || 'DeepSeek';
  const srcShort = source === 'auto' ? '自动' : getLangShort(source);
  engineMeta.textContent = `${pName} · ${srcShort} → ${getLangShort(target)}`;
  updateYoudaoDictLink();
  renderCurrentSiteControls();
}

function renderCurrentSiteControls() {
  if (siteHostMeta) {
    siteHostMeta.textContent = activeTabHost || '当前标签页不支持';
    siteHostMeta.title = activeTabHost || '';
  }
  const api = globalThis.LuminaCore?.siteRules;
  const matched = activeTabHost && api?.matchSiteRule
    ? api.matchSiteRule(activeTabHost, currentSettings.siteRules || [])
    : null;

  if (siteDisableSelBtn) {
    siteDisableSelBtn.disabled = !activeTabHost;
    siteDisableSelBtn.classList.toggle('is-on', Boolean(matched?.disableSelection));
    siteDisableSelBtn.textContent = matched?.disableSelection ? '已禁划词' : '禁划词';
  }
  if (siteDisableHlBtn) {
    siteDisableHlBtn.disabled = !activeTabHost;
    siteDisableHlBtn.classList.toggle('is-on', Boolean(matched?.disableVocabHighlight));
    siteDisableHlBtn.textContent = matched?.disableVocabHighlight ? '已禁高亮' : '禁高亮';
  }
  if (toggleFullPageBtn && toggleFullPageLabel) {
    toggleFullPageBtn.disabled = !activeTabHost;
    toggleFullPageBtn.classList.toggle('is-active', activeTabFpActive);
    toggleFullPageLabel.textContent = activeTabFpActive ? '收起整页双语对照' : '整页双语对照翻译';
  }
  if (capturePageReaderBtn) {
    capturePageReaderBtn.disabled = !activeTabHost;
  }
}

function syncActiveTabPageStatus() {
  if (!chrome.tabs?.query) return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs?.[0];
    if (!tab?.id || !tab.url) {
      activeTabId = null;
      activeTabHost = '';
      renderCurrentSiteControls();
      return;
    }
    try {
      const parsed = new URL(tab.url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        activeTabId = tab.id;
        activeTabHost = parsed.hostname.toLowerCase();
      } else {
        activeTabId = null;
        activeTabHost = '';
      }
    } catch {
      activeTabId = null;
      activeTabHost = '';
    }
    renderCurrentSiteControls();
    if (activeTabId !== null) {
      chrome.tabs.sendMessage(activeTabId, { type: 'LUMINA_GET_PAGE_STATUS' }, (res) => {
        if (chrome.runtime.lastError || !res?.ok) return;
        activeTabFpActive = Boolean(res.data?.active);
        renderCurrentSiteControls();
      });
    }
  });
}

function mergePopupSettings(incoming) {
  const base = globalThis.LUMINA_DEFAULTS;
  return {
    ...base,
    ...currentSettings,
    ...(incoming || {}),
    tts: {
      ...(base?.tts || {}),
      ...(currentSettings?.tts || {}),
      ...(incoming?.tts || {}),
    },
  };
}

function applyPopupTheme(themeMode) {
  const mode = themeMode === 'dark' || themeMode === 'light' ? themeMode : 'adaptive';
  if (mode === 'adaptive') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', mode);
  }
}

chrome.storage.local.get('luminaSettings', (res) => {
  if (res?.luminaSettings) {
    currentSettings = mergePopupSettings(res.luminaSettings);
  }
  applyPopupTheme(currentSettings.theme);
  renderDirection();
  syncActiveTabPageStatus();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.luminaSettings?.newValue) {
    currentSettings = mergePopupSettings(changes.luminaSettings.newValue);
    applyPopupTheme(currentSettings.theme);
    renderDirection();
  }
});

function runQuickTranslate(options = {}) {
  const text = sourceInput.value.trim();
  if (!text) return;
  const reqSeq = ++popupTranslateSeq;
  if (activePopupStreamPort) {
    try { activePopupStreamPort.disconnect(); } catch { /* ignore */ }
    activePopupStreamPort = null;
  }
  stopPopupAudio();
  statusMsg.textContent = '';
  translateBtn.textContent = '翻译中…';
  translateBtn.disabled = true;
  if (popupPanel) popupPanel.classList.add('is-loading');

  const finishLoading = () => {
    if (reqSeq !== popupTranslateSeq) return;
    translateBtn.textContent = '翻译';
    translateBtn.disabled = false;
    if (popupPanel) popupPanel.classList.remove('is-loading');
  };

  const commitPopupResult = (data, notice) => {
    lastResult = { ...data, sourceText: text };
    resultText.textContent = data.translatedText || '';
    resultBox.classList.add('visible');
    if (notice) {
      statusMsg.textContent = notice;
    }
    if (!options.skipHistoryPush) {
      recordPopupHistoryPush(text, { ...data, fallbackNotice: notice || data?.fallbackNotice || '' });
    } else {
      popupHistoryState = getPopupHistoryApi().updateLookupHistorySnapshot(popupHistoryState, text, (prev) => ({
        ...prev,
        translatedText: data.translatedText || '',
        sourceLang: data.sourceLang || prev.sourceLang,
        targetLang: data.targetLang || prev.targetLang,
        provider: data.provider || prev.provider,
        fallbackNotice: notice || data?.fallbackNotice || ''
      }));
      persistPopupHistory();
    }
  };

  const dispatchBgFallback = (providerToUse, overrideNotice) => {
    chrome.runtime.sendMessage(
      {
        type: 'LUMINA_TRANSLATE',
        payload: {
          text,
          provider: providerToUse,
          sourceLang: currentSettings.sourceLang || 'auto',
          targetLang: currentSettings.targetLang
        }
      },
      (response) => {
        if (reqSeq !== popupTranslateSeq) return;
        finishLoading();
        if (chrome.runtime.lastError || !response?.ok) {
          statusMsg.textContent = response?.error || chrome.runtime.lastError?.message || '翻译失败';
          return;
        }
        const notice = overrideNotice || response.data?.fallbackNotice || '';
        commitPopupResult(response.data, notice);
      }
    );
  };

  const providerToUse = currentSettings.provider;
  const shouldStream =
    currentSettings.streamingEnabled !== false &&
    ['deepseek', 'qwen', 'gemini', 'custom-openai'].includes(providerToUse) &&
    typeof chrome?.runtime?.connect === 'function';

  if (!shouldStream) {
    dispatchBgFallback(providerToUse, '');
    return;
  }

  let settled = false;
  let pendingText = '';
  let rafId = null;
  const flushStreamText = () => {
    rafId = null;
    if (reqSeq !== popupTranslateSeq) return;
    resultText.textContent = pendingText;
    resultBox.classList.add('visible');
  };

  try {
    const port = chrome.runtime.connect({ name: 'lumina-translate-stream' });
    activePopupStreamPort = port;
    port.onMessage.addListener((msg) => {
      if (reqSeq !== popupTranslateSeq) {
        try { port.disconnect(); } catch { /* ignore */ }
        return;
      }
      if (msg?.type === 'delta') {
        pendingText = typeof msg.text === 'string'
          ? msg.text
          : typeof msg.accumulated === 'string'
            ? msg.accumulated
            : pendingText + String(msg.delta || msg.chunk || '');
        if (rafId === null) rafId = requestAnimationFrame(flushStreamText);
      } else if (msg?.type === 'done') {
        settled = true;
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
        finishLoading();
        const doneData = msg.data || { translatedText: pendingText };
        commitPopupResult(
          { ...doneData, translatedText: doneData.translatedText || pendingText },
          doneData.fallbackNotice || ''
        );
        try { port.disconnect(); } catch { /* ignore */ }
      } else if (msg?.type === 'error') {
        settled = true;
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
        finishLoading();
        statusMsg.textContent = msg.error || '翻译失败';
        try { port.disconnect(); } catch { /* ignore */ }
      }
    });
    port.onDisconnect.addListener(() => {
      if (activePopupStreamPort === port) activePopupStreamPort = null;
      if (settled || reqSeq !== popupTranslateSeq) return;
      settled = true;
      if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
      dispatchBgFallback(providerToUse, '');
    });
    port.postMessage({
      type: 'LUMINA_STREAM_TRANSLATE',
      payload: {
        text,
        provider: providerToUse,
        sourceLang: currentSettings.sourceLang || 'auto',
        targetLang: currentSettings.targetLang,
        streamingEnabled: true
      }
    });
  } catch {
    dispatchBgFallback(providerToUse, '');
  }
}

if (sourceLangSelect) {
  sourceLangSelect.addEventListener('change', () => {
    const prevSource = currentSettings.sourceLang || 'auto';
    const nextSource = sourceLangSelect.value || 'auto';
    const curTarget = currentSettings.targetLang || 'zh-CN';
    currentSettings.sourceLang = nextSource;
    if (nextSource !== 'auto' && nextSource === curTarget) {
      currentSettings.targetLang = prevSource !== 'auto' ? prevSource : nextSource === 'zh-CN' ? 'en-US' : 'zh-CN';
    }
    renderDirection();
    chrome.runtime.sendMessage({
      type: 'LUMINA_UPDATE_PREF',
      payload: { sourceLang: currentSettings.sourceLang, targetLang: currentSettings.targetLang }
    });
    if (sourceInput.value.trim()) {
      runQuickTranslate();
    }
  });
}

if (targetLangSelect) {
  targetLangSelect.addEventListener('change', () => {
    const prevTarget = currentSettings.targetLang || 'zh-CN';
    const nextTarget = targetLangSelect.value || 'zh-CN';
    const curSource = currentSettings.sourceLang || 'auto';
    currentSettings.targetLang = nextTarget;
    if (curSource !== 'auto' && curSource === nextTarget) {
      currentSettings.sourceLang = prevTarget;
    }
    renderDirection();
    chrome.runtime.sendMessage({
      type: 'LUMINA_UPDATE_PREF',
      payload: { sourceLang: currentSettings.sourceLang, targetLang: currentSettings.targetLang }
    });
    if (sourceInput.value.trim()) {
      runQuickTranslate();
    }
  });
}

if (toggleFullPageBtn) {
  toggleFullPageBtn.addEventListener('click', () => {
    if (activeTabId === null) {
      statusMsg.textContent = '当前页面不支持整页双语对照翻译';
      return;
    }
    chrome.tabs.sendMessage(activeTabId, { type: 'LUMINA_TOGGLE_FULLPAGE_TRANSLATE' }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        statusMsg.textContent = '请先刷新当前网页后再启用整页双语对照';
        return;
      }
      activeTabFpActive = Boolean(res.data?.active);
      renderCurrentSiteControls();
    });
  });
}

function togglePopupSiteFlag(field) {
  if (!activeTabHost) return;
  const api = globalThis.LuminaCore?.siteRules;
  const current = api?.matchSiteRule
    ? api.matchSiteRule(activeTabHost, currentSettings.siteRules || [])
    : null;
  const patch = {
    pattern: activeTabHost,
    disableSelection: field === 'disableSelection' ? !current?.disableSelection : Boolean(current?.disableSelection),
    disableVocabHighlight:
      field === 'disableVocabHighlight' ? !current?.disableVocabHighlight : Boolean(current?.disableVocabHighlight),
    autoFullPageTranslate: Boolean(current?.autoFullPageTranslate)
  };
  chrome.runtime.sendMessage({ type: 'LUMINA_UPDATE_PREF', payload: { siteRulePatch: patch } }, (res) => {
    if (res?.ok && res.data) {
      currentSettings = mergePopupSettings(res.data);
      renderCurrentSiteControls();
    }
  });
}

siteDisableSelBtn?.addEventListener('click', () => togglePopupSiteFlag('disableSelection'));
siteDisableHlBtn?.addEventListener('click', () => togglePopupSiteFlag('disableVocabHighlight'));

swapLangBtn.addEventListener('click', () => {
  const curSource = currentSettings.sourceLang || 'auto';
  const curTarget = currentSettings.targetLang || 'zh-CN';
  if (curSource !== 'auto') {
    currentSettings.sourceLang = curTarget;
    currentSettings.targetLang = curSource;
  } else if (lastResult?.sourceLang && lastResult.sourceLang !== curTarget) {
    currentSettings.sourceLang = 'auto';
    currentSettings.targetLang = lastResult.sourceLang;
  } else {
    currentSettings.sourceLang = 'auto';
    currentSettings.targetLang = curTarget === 'zh-CN' ? 'en-US' : 'zh-CN';
  }
  renderDirection();
  chrome.runtime.sendMessage({
    type: 'LUMINA_UPDATE_PREF',
    payload: { sourceLang: currentSettings.sourceLang, targetLang: currentSettings.targetLang }
  });

  if (lastResult?.translatedText && lastResult.translatedText.trim()) {
    sourceInput.value = lastResult.translatedText.trim();
    updateYoudaoDictLink();
    runQuickTranslate();
  } else if (sourceInput.value.trim()) {
    runQuickTranslate();
  }
});

document.getElementById('openOptions').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

if (popupNavBack) {
  popupNavBack.addEventListener('click', () => navigatePopupHistory(-1));
}
if (popupNavForward) {
  popupNavForward.addEventListener('click', () => navigatePopupHistory(1));
}

translateBtn.addEventListener('click', () => runQuickTranslate());

sourceInput.addEventListener('input', updateYoudaoDictLink);

sourceInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    runQuickTranslate();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    stopPopupAudio();
    return;
  }
  if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    const active = document.activeElement;
    const isEditable = Boolean(
      active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
    );
    if (!isEditable) {
      const meta = getPopupHistoryApi().getLookupHistoryMeta(popupHistoryState);
      if (e.key === 'ArrowLeft' && meta.canBack) {
        e.preventDefault();
        navigatePopupHistory(-1);
      } else if (e.key === 'ArrowRight' && meta.canForward) {
        e.preventDefault();
        navigatePopupHistory(1);
      }
    }
  }
});

let audioBlobUrl = null;
let popupUtterances = [];
let popupTtsSeq = 0;
try {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.getVoices();
  }
} catch {
  // ignore
}

function stopPopupAudio() {
  popupTtsSeq += 1;
  if (audioPlayer) {
    audioPlayer.onended = null;
    audioPlayer.onerror = null;
    audioPlayer.pause();
    audioPlayer = null;
  }
  if (audioBlobUrl) {
    URL.revokeObjectURL(audioBlobUrl);
    audioBlobUrl = null;
  }
  popupUtterances = [];
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

function speakPopupWithSystemTts(text, lang, meta, reqId) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    statusMsg.textContent = '当前浏览器不支持系统自带语音朗读';
    return;
  }
  if (reqId !== undefined && reqId !== popupTtsSeq) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
  const voices = window.speechSynthesis.getVoices();
  const qualityRe = /natural|enhanced|google|samantha|daniel|serena|kate|alex|ting-ting|tingting|mei-jia|xiaoxiao|yunxi|kyoko|otoya|nanami|yuna|sunhi|thomas|denise|anna|katja|elena|monica/i;
  const pickVoice = (locale) => {
    const lower = String(locale || 'en-US').toLowerCase();
    const prefix = lower.split('-')[0] || 'en';
    const exactQuality = voices.find((v) => v.lang.toLowerCase() === lower && qualityRe.test(v.name));
    if (exactQuality) return exactQuality;
    const exact = voices.find((v) => v.lang.toLowerCase() === lower);
    if (exact) return exact;
    return (
      voices.find((v) => v.lang.toLowerCase().startsWith(prefix) && qualityRe.test(v.name)) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(prefix))
    );
  };

  const defaultEnAccent = currentSettings?.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
  const detectedLang = globalThis.LuminaCore?.languages?.detectTextLanguage?.(text) || '';
  const fallbackLang =
    meta?.lang ||
    lang ||
    (detectedLang === 'en-US' ? defaultEnAccent : detectedLang) ||
    (/[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : defaultEnAccent);
  const queue =
    Array.isArray(meta?.segments) && meta.segments.length > 0
      ? meta.segments
      : [{ lang: fallbackLang, text: meta?.normalizedText || text }];
  const rate = Math.min(1.6, Math.max(0.65, Number(meta?.speakingRate || 1.0)));

  statusMsg.textContent = meta?.reason || '已自动降级为系统自带语音';
  popupUtterances = [];
  queue.forEach((seg) => {
    const utter = new SpeechSynthesisUtterance(seg.text);
    const rawSegLang = String(seg.lang || '').trim();
    const lowerSegLang = rawSegLang.toLowerCase();
    const targetLang = lowerSegLang.startsWith('zh')
      ? 'zh-CN'
      : lowerSegLang === 'en-gb'
        ? 'en-GB'
        : lowerSegLang === 'en-us' || lowerSegLang === 'en'
          ? defaultEnAccent
          : rawSegLang || defaultEnAccent;
    utter.lang = targetLang;
    utter.rate = rate;
    const preferred = pickVoice(targetLang);
    if (preferred) utter.voice = preferred;
    const release = () => {
      popupUtterances = popupUtterances.filter((u) => u !== utter);
    };
    utter.onend = release;
    utter.onerror = release;
    popupUtterances.push(utter);
    window.speechSynthesis.speak(utter);
  });
}

function playTts(text, lang) {
  if (!text) return;
  statusMsg.textContent = '';
  stopPopupAudio();
  const reqId = popupTtsSeq;
  const englishAccent = currentSettings?.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
  chrome.runtime.sendMessage({ type: 'LUMINA_TTS', payload: { text, lang, englishAccent } }, (res) => {
    if (reqId !== popupTtsSeq) return;
    if (chrome.runtime.lastError || !res?.ok) {
      speakPopupWithSystemTts(text, lang, null, reqId);
      return;
    }
    if (res.data?.fallbackToSystemTts || !res.data?.audioContent) {
      speakPopupWithSystemTts(text, lang, res.data, reqId);
      return;
    }
    try {
      const safeMime = res.data.mimeType === 'audio/mp3' ? 'audio/mpeg' : (res.data.mimeType || 'audio/mpeg');
      const bin = atob(res.data.audioContent);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: safeMime });
      audioBlobUrl = URL.createObjectURL(blob);
      audioPlayer = new Audio(audioBlobUrl);
      if (typeof res.data.playbackRate === 'number' && Number.isFinite(res.data.playbackRate)) {
        audioPlayer.playbackRate = Math.min(2.0, Math.max(0.6, res.data.playbackRate));
      }
      audioPlayer.onended = () => {
        if (reqId === popupTtsSeq) stopPopupAudio();
      };
      audioPlayer.onerror = () => {
        if (reqId !== popupTtsSeq) return;
        stopPopupAudio();
        speakPopupWithSystemTts(text, lang, null, popupTtsSeq);
      };
      audioPlayer.play().catch(() => {
        if (reqId !== popupTtsSeq) return;
        stopPopupAudio();
        speakPopupWithSystemTts(text, lang, null, popupTtsSeq);
      });
    } catch {
      if (reqId !== popupTtsSeq) return;
      stopPopupAudio();
      speakPopupWithSystemTts(text, lang, null, popupTtsSeq);
    }
  });
}

document.getElementById('speakSource').addEventListener('click', () => {
  const text = sourceInput.value.trim();
  if (!text) return;
  const enAccent = currentSettings?.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
  const detected = globalThis.LuminaCore?.languages?.detectTextLanguage?.(text) || '';
  const matchedLastLang = lastResult && lastResult.sourceText === text ? lastResult.sourceLang : '';
  const rawLang = matchedLastLang || detected || ((currentSettings.targetLang || 'zh-CN').startsWith('zh') ? enAccent : 'zh-CN');
  playTts(text, rawLang === 'en-US' ? enAccent : rawLang);
});

document.getElementById('speakTarget').addEventListener('click', () => {
  if (lastResult?.translatedText) {
    const enAccent = currentSettings?.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
    const rawTarget = lastResult.targetLang || currentSettings.targetLang || 'zh-CN';
    const targetLang = rawTarget === 'en-US' ? enAccent : rawTarget;
    playTts(lastResult.translatedText, targetLang);
  }
});

// PDF / Word / TXT Drag-and-Drop -> IndexedDB Handoff -> Open Bilingual Reader Tab
const openReaderBtn = document.getElementById('openReaderBtn');
const docDropzone = document.getElementById('docDropzone');
const docFileInput = document.getElementById('docFileInput');

async function launchReaderWithFile(file) {
  if (!file) return;
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.doc')) {
    statusMsg.textContent = '暂不支持旧版 .doc 格式，请另存为 .docx 后拖入。';
    return;
  }
  statusMsg.textContent = '';
  try {
    await globalThis.LuminaDocParser.savePendingFile(file);
    chrome.runtime.sendMessage({ type: 'LUMINA_OPEN_READER', payload: { pending: true } });
    window.close();
  } catch (err) {
    statusMsg.textContent = err?.message || '无法读取文件，请重试';
  }
}

const openVocabBtn = document.getElementById('openVocabBtn');
if (openVocabBtn) {
  chrome.storage.local.get('luminaVocab', (res) => {
    const list = Array.isArray(res?.luminaVocab) ? res.luminaVocab : [];
    const now = Date.now();
    const due = list.filter((e) => e && e.status !== 'mastered' && Number(e.nextReviewAt || 0) <= now).length;
    openVocabBtn.title = list.length > 0
      ? `打开单词本 · 已收录 ${list.length} 词${due > 0 ? ` · ${due} 待复习` : ''}`
      : '打开单词本与复习卡片';
  });
  openVocabBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'LUMINA_OPEN_VOCAB' });
    window.close();
  });
}

if (openReaderBtn) {
  openReaderBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'LUMINA_OPEN_READER', payload: {} });
    window.close();
  });
}

if (capturePageReaderBtn) {
  capturePageReaderBtn.addEventListener('click', () => {
    if (!activeTabHost || capturePageReaderBtn.disabled) return;
    const origLabel = capturePageReaderBtn.textContent;
    capturePageReaderBtn.disabled = true;
    capturePageReaderBtn.textContent = '抓取中…';
    statusMsg.textContent = '';
    chrome.runtime.sendMessage({ type: 'LUMINA_CAPTURE_ACTIVE_TAB_TO_READER' }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        capturePageReaderBtn.disabled = !activeTabHost;
        capturePageReaderBtn.textContent = origLabel || '精读本页';
        statusMsg.textContent = res?.error || chrome.runtime.lastError?.message || '抓取当前网页失败，请重试';
        return;
      }
      window.close();
    });
  });
}

if (docDropzone && docFileInput) {
  docDropzone.addEventListener('click', () => docFileInput.click());
  docFileInput.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) void launchReaderWithFile(f);
    e.target.value = '';
  });
  docDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    docDropzone.classList.add('is-drag');
  });
  docDropzone.addEventListener('dragleave', () => {
    docDropzone.classList.remove('is-drag');
  });
  docDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    docDropzone.classList.remove('is-drag');
    const f = e.dataTransfer?.files?.[0];
    if (f) void launchReaderWithFile(f);
  });
}

