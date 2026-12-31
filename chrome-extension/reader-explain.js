// Lumina Translate — Extension Reader Contextual Deep-Explain, TTS & Vocab Bookmark Controller
// Manages TTS playback, contextual Deep Explain popover, etymology trail, crystal vocab bookmark, and drag/resize.

(() => {
  const EXPLAIN_SIZE_KEY = 'lumina_ext_explain_size_v1';
  const READER_CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;

  function extractLookupEnglishWord(raw) {
    const cleaned = String(raw || '').trim().replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (!cleaned || cleaned.length < 2 || cleaned.length > 36) return '';
    return /^[A-Za-z]+(?:-[A-Za-z]+)?$/.test(cleaned) ? cleaned : '';
  }

  function normalizeReaderVocabKey(text) {
    return String(text || '')
      .trim()
      .replace(/^[\s"'`“”‘’.,!?;:()[\]{}<>]+|[\s"'`“”‘’.,!?;:()[\]{}<>]+$/g, '')
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  function isReaderVocabEligible(text) {
    const cleaned = normalizeReaderVocabKey(text);
    if (!cleaned || cleaned.length > 64 || /[\r\n]/.test(cleaned)) return false;
    if (READER_CJK_RE.test(cleaned) || !/[a-z]/i.test(cleaned)) return false;
    const words = cleaned.split(/\s+/).filter(Boolean);
    return words.length >= 1 && words.length <= 6;
  }

  function getReaderPresetBookName(bookId) {
    const meta = globalThis.LuminaCore?.defaultFavorite?.getPresetWordbookMeta?.(bookId);
    if (meta?.name) return meta.name;
    const fallback = {
      'preset-primary': '小学核心词汇',
      'preset-junior': '初中中考核心词',
      'preset-senior': '高中高考核心词',
      'preset-cet4': '大学英语四级 (CET-4)',
      'preset-cet6': '大学英语六级 (CET-6)',
      'preset-kaoyan': '考研英语核心词',
      'preset-toefl': '托福核心词汇 (TOEFL)',
      'preset-toefl-xdf': '新东方托福核心 · 词以类记',
      'preset-ielts': '雅思核心词汇 (IELTS)',
      'preset-gre': 'GRE 红宝书精选',
      'preset-toeic': '托业商务全量词 (TOEIC)',
      'preset-oxford5000': 'Oxford 5000 牛津核心词',
      'preset-awl': 'AWL 学术核心 570 词族',
      'preset-ai-tech': 'AI 与计算机技术文档核心词',
      'preset-journalism': '外刊精读高频词（经济学人/FT/NYT）',
      'preset-phrasal-exam': '高频短语动词与熟词僻义专项',
      'preset-gre-3000': 'GRE 3000 镇考核心与逻辑高频词',
      'preset-spoken-idioms': '地道口语与美剧高频习语 (Idioms)',
      'preset-finance-law': '金融、商业与法律精读核心词',
      'preset-biomed-sci': '生物医学与前沿自然科学核心词'
    };
    return fallback[bookId] || '';
  }

  function createSpeakerSvg(size = 13) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    ['M11 5L6 9H2v6h4l5 4V5z', 'M15.54 8.46a5 5 0 0 1 0 7.07'].forEach((d) => {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    return svg;
  }

  function createReaderCrystalSvg(filled) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    if (filled) {
      const defs = document.createElementNS(ns, 'defs');
      const g1 = document.createElementNS(ns, 'linearGradient');
      const gid = `rdCryst_${Math.random().toString(36).slice(2, 7)}`;
      g1.setAttribute('id', gid);
      g1.setAttribute('x1', '6');
      g1.setAttribute('y1', '2');
      g1.setAttribute('x2', '18');
      g1.setAttribute('y2', '22');
      g1.setAttribute('gradientUnits', 'userSpaceOnUse');
      [['0%', '#38BDF8'], ['52%', '#3B82F6'], ['100%', '#6366F1']].forEach(([off, col]) => {
        const s = document.createElementNS(ns, 'stop');
        s.setAttribute('offset', off);
        s.setAttribute('stop-color', col);
        g1.appendChild(s);
      });
      defs.appendChild(g1);
      svg.appendChild(defs);
      const body = document.createElementNS(ns, 'path');
      body.setAttribute('d', 'M12 2L17.8 7.3V16.7L12 22L6.2 16.7V7.3L12 2Z');
      body.setAttribute('fill', `url(#${gid})`);
      const facet = document.createElementNS(ns, 'path');
      facet.setAttribute('d', 'M12 6.5L14.7 8.6V15.4L12 17.4L9.3 15.4V8.6L12 6.5Z');
      facet.setAttribute('fill', '#FFFFFF');
      facet.setAttribute('fill-opacity', '0.32');
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', '9.6');
      dot.setAttribute('cy', '8.7');
      dot.setAttribute('r', '1.1');
      dot.setAttribute('fill', '#FFFFFF');
      dot.setAttribute('fill-opacity', '0.88');
      svg.append(body, facet, dot);
    } else {
      const outer = document.createElementNS(ns, 'path');
      outer.setAttribute('d', 'M12 2.4L17.6 7.5V16.5L12 21.6L6.4 16.5V7.5L12 2.4Z');
      outer.setAttribute('stroke', 'currentColor');
      outer.setAttribute('stroke-width', '1.65');
      outer.setAttribute('stroke-linejoin', 'round');
      const inner = document.createElementNS(ns, 'path');
      inner.setAttribute('d', 'M12 6.8L14.6 8.8V15.2L12 17.2L9.4 15.2V8.8L12 6.8Z');
      inner.setAttribute('stroke', 'currentColor');
      inner.setAttribute('stroke-width', '1.1');
      inner.setAttribute('stroke-opacity', '0.6');
      inner.setAttribute('stroke-linejoin', 'round');
      svg.append(outer, inner);
    }
    return svg;
  }

  function createExplainController(deps) {
    const {
      elements,
      getSettings,
      getCurrentDoc,
      sendRuntimeMessage,
      showBanner,
      setSpotlight,
      setActivePointerCleanup,
      runActivePointerCleanup
    } = deps;

    const {
      explainCard,
      explainHead,
      explainBackBtn,
      explainWord,
      explainPos,
      explainYoudaoLink,
      explainSpeakSelBtn,
      explainCloseBtn,
      explainBody,
      explainVocabBtn
    } = elements;

    let explainSeq = 0;
    let activeAudio = null;
    let activeAudioBlobUrl = null;
    let activeUtterances = [];
    let audioReqSeq = 0;
    let currentExplainSelection = { text: '', side: 'target' };
    let etymologyExpanded = false;
    let explainTrail = [];
    let currentExplainState = null;
    let etymFetchSeq = 0;

    let readerVocabMap = new Map();
    let readerDefaultFavoriteBookId = 'my-favorites';
    let readerCustomBooks = [];
    let readerPresetBookOverrides = {};
    const readerPresetCheckCache = new Map();
    const readerPresetCheckPending = new Set();

    let explainSize = { width: 386, height: null };
    try {
      const savedExp = JSON.parse(localStorage.getItem(EXPLAIN_SIZE_KEY) || 'null');
      if (savedExp && Number.isFinite(savedExp.width)) {
        explainSize = {
          width: Math.max(300, Math.min(720, Math.round(savedExp.width))),
          height: savedExp.height && Number.isFinite(savedExp.height) ? Math.max(200, Math.min(720, Math.round(savedExp.height))) : null
        };
      }
    } catch {
      // ignore
    }

    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.getVoices();
      }
    } catch {
      // ignore
    }

    function applyExplainSize() {
      explainCard.style.width = `${explainSize.width}px`;
      if (explainSize.height) {
        explainCard.style.height = `${explainSize.height}px`;
        explainCard.classList.add('is-sized');
      } else {
        explainCard.style.height = '';
        explainCard.classList.remove('is-sized');
      }
    }

    function stopAudio() {
      audioReqSeq += 1;
      if (activeAudio) {
        activeAudio.onended = null;
        activeAudio.onerror = null;
        activeAudio.pause();
        activeAudio = null;
      }
      if (activeAudioBlobUrl) {
        URL.revokeObjectURL(activeAudioBlobUrl);
        activeAudioBlobUrl = null;
      }
      activeUtterances = [];
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
    }

    function speakWithSystemTts(text, lang, meta, reqId) {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        showBanner('当前浏览器不支持系统自带语音朗读。');
        return;
      }
      if (reqId !== undefined && reqId !== audioReqSeq) return;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
      const voices = window.speechSynthesis.getVoices();
      const pickVoice = (targetLang) => {
        const lower = String(targetLang || 'en-US').toLowerCase().replace('_', '-');
        const prefix = lower.split('-')[0] || 'en';
        const qualityRe = /natural|enhanced|google|daniel|serena|martha|samantha|alex|ting-ting|tingting|mei-jia|xiaoxiao|yunxi|kyoko|otoya|nanami|yuna|sunhi|thomas|denise|anna|katja|elena|monica/i;
        return (
          voices.find((v) => v.lang.toLowerCase().replace('_', '-') === lower && qualityRe.test(v.name)) ||
          voices.find((v) => v.lang.toLowerCase().replace('_', '-') === lower) ||
          voices.find((v) => v.lang.toLowerCase().replace('_', '-').startsWith(prefix) && qualityRe.test(v.name)) ||
          voices.find((v) => v.lang.toLowerCase().replace('_', '-').startsWith(prefix))
        );
      };

      const settings = getSettings();
      const defaultEnAccent = settings.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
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

      activeUtterances = [];
      queue.forEach((seg) => {
        const utter = new SpeechSynthesisUtterance(seg.text);
        const rawSegLang = String(seg.lang || '').trim();
        const lowerSegLang = rawSegLang.toLowerCase();
        const targetLang = lowerSegLang.startsWith('zh')
          ? 'zh-CN'
          : lowerSegLang === 'en-gb'
            ? 'en-GB'
            : lowerSegLang === 'en-us' || lowerSegLang === 'en'
              ? (lowerSegLang === 'en-us' ? 'en-US' : defaultEnAccent)
              : rawSegLang || fallbackLang;
        utter.lang = targetLang;
        utter.rate = rate;
        const preferred = pickVoice(targetLang);
        if (preferred) utter.voice = preferred;
        const release = () => {
          activeUtterances = activeUtterances.filter((u) => u !== utter);
        };
        utter.onend = release;
        utter.onerror = release;
        activeUtterances.push(utter);
        window.speechSynthesis.speak(utter);
      });
    }

    async function speakText(text, lang) {
      if (!text || !text.trim()) return;
      stopAudio();
      const reqId = audioReqSeq;
      const settings = getSettings();
      const defaultEnAccent = settings.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
      const explicitAccent = lang === 'en-GB' ? 'en-GB' : lang === 'en-US' ? 'en-US' : defaultEnAccent;
      const res = await sendRuntimeMessage({
        type: 'LUMINA_TTS',
        payload: { text: text.trim(), lang, englishAccent: explicitAccent }
      });
      if (reqId !== audioReqSeq) return;
      if (res?.ok && res.data?.fallbackToSystemTts) {
        speakWithSystemTts(text.trim(), lang, res.data, reqId);
        return;
      }
      if (!res?.ok || !res.data?.audioContent) {
        speakWithSystemTts(text.trim(), lang, null, reqId);
        return;
      }
      try {
        const safeMime = res.data.mimeType === 'audio/mp3' ? 'audio/mpeg' : (res.data.mimeType || 'audio/mpeg');
        const bin = atob(res.data.audioContent);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], { type: safeMime });
        if (reqId !== audioReqSeq) return;
        activeAudioBlobUrl = URL.createObjectURL(blob);
        activeAudio = new Audio(activeAudioBlobUrl);
        if (typeof res.data.playbackRate === 'number' && Number.isFinite(res.data.playbackRate) && res.data.playbackRate > 0) {
          activeAudio.playbackRate = Math.min(2.0, Math.max(0.6, res.data.playbackRate));
        }
        activeAudio.onended = () => {
          if (reqId === audioReqSeq) stopAudio();
        };
        activeAudio.onerror = () => {
          if (reqId !== audioReqSeq) return;
          stopAudio();
          speakWithSystemTts(text.trim(), lang, null, audioReqSeq);
        };
        await activeAudio.play();
      } catch {
        if (reqId !== audioReqSeq) return;
        stopAudio();
        speakWithSystemTts(text.trim(), lang, null, audioReqSeq);
      }
    }

    function persistEtymologyExpanded(nextVal) {
      etymologyExpanded = Boolean(nextVal);
      try {
        chrome.storage.local.set({ luminaEtymologyExpanded: etymologyExpanded });
      } catch {
        // ignore
      }
    }

    function updateExplainBackBtn() {
      if (!explainBackBtn) return;
      if (explainTrail.length > 0) {
        const prev = explainTrail[explainTrail.length - 1];
        const lbl = prev?.data?.word || prev?.params?.selectedText || '上一条释义';
        explainBackBtn.textContent = '← 返回';
        explainBackBtn.title = `返回：${lbl}`;
        explainBackBtn.classList.add('visible');
      } else {
        explainBackBtn.textContent = '';
        explainBackBtn.title = '返回上一条释义';
        explainBackBtn.classList.remove('visible');
      }
    }

    function getExplainLookupEnglishWord(data, params) {
      return (
        extractLookupEnglishWord(data?.word || '') ||
        extractLookupEnglishWord(params?.selectedText || '') ||
        extractLookupEnglishWord(data?.alignedSpan || '') ||
        extractLookupEnglishWord(data?.speakText || '')
      );
    }

    function buildPhoneticStripElement(word, phoneticUs, phoneticUk, fallbackPhonetic) {
      const us = phoneticUs || (!phoneticUk ? fallbackPhonetic : '');
      const uk = phoneticUk || '';
      if (!us && !uk) return null;
      const row = document.createElement('div');
      row.className = 'phonetic-row';
      const speakWord = word || '';
      const items = [];
      if (us) items.push({ label: '美', accent: 'en-US', ipa: us });
      if (uk) items.push({ label: '英', accent: 'en-GB', ipa: uk });
      items.forEach((item) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'phonetic-btn';
        btn.title = `点击朗读${item.label}式发音 (${item.accent})`;
        const tag = document.createElement('span');
        tag.className = 'phonetic-tag';
        tag.textContent = item.label;
        const ipa = document.createElement('span');
        ipa.className = 'phonetic-ipa';
        ipa.textContent = item.ipa;
        btn.append(createSpeakerSvg(12), tag, ipa);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (speakWord) void speakText(speakWord, item.accent);
        });
        row.appendChild(btn);
      });
      return row;
    }

    function getReaderFavoriteBookMeta() {
      if (readerDefaultFavoriteBookId && readerDefaultFavoriteBookId !== 'my-favorites') {
        const book = readerCustomBooks.find((b) => b && b.id === readerDefaultFavoriteBookId);
        if (book) {
          const wordSet = new Set();
          for (const item of Array.isArray(book.words) ? book.words : []) {
            const w = Array.isArray(item) ? item[0] : item;
            const k = normalizeReaderVocabKey(w);
            if (k) wordSet.add(k);
          }
          return {
            id: book.id,
            name: String(book.name || '自定义单词本'),
            isCustom: true,
            isPreset: false,
            wordSet
          };
        }
        const presetName = getReaderPresetBookName(readerDefaultFavoriteBookId);
        if (presetName) {
          return {
            id: readerDefaultFavoriteBookId,
            name: presetName,
            isCustom: false,
            isPreset: true,
            wordSet: null
          };
        }
      }
      return {
        id: 'my-favorites',
        name: '我的生词本',
        isCustom: false,
        isPreset: false,
        wordSet: null
      };
    }

    function requestReaderPresetWordCheck(bookId, key) {
      if (!bookId || !key) return;
      const cacheKey = `${bookId}:${key}`;
      if (readerPresetCheckCache.has(cacheKey) || readerPresetCheckPending.has(cacheKey)) return;
      readerPresetCheckPending.add(cacheKey);
      void sendRuntimeMessage({
        type: 'LUMINA_CHECK_BOOK_WORD',
        payload: { bookId, word: key }
      }).then((res) => {
        readerPresetCheckPending.delete(cacheKey);
        if (res?.ok && res.data && typeof res.data.saved === 'boolean') {
          readerPresetCheckCache.set(cacheKey, res.data.saved);
          if (currentExplainState) updateExplainVocabButton();
        }
      });
    }

    function getCurrentExplainVocabCandidate() {
      if (!currentExplainState?.data) return null;
      const { data, params } = currentExplainState;
      const lookupWord = getExplainLookupEnglishWord(data, params);
      const candidates = [lookupWord, data.word, data.alignedSpan, params?.selectedText]
        .map((v) => String(v || '').trim())
        .filter(Boolean);
      const word = candidates.find((c) => isReaderVocabEligible(c)) || '';
      if (!word) return null;

      let translation = String(data.contextualMeaning || '').trim();
      if (!translation || normalizeReaderVocabKey(translation) === normalizeReaderVocabKey(word)) {
        const zhFallback = [params?.selectedText, data.alignedSpan, data.word]
          .map((v) => String(v || '').trim())
          .find((v) => v && READER_CJK_RE.test(v));
        translation = zhFallback || '';
      }

      const etymParts = Array.isArray(data.etymology?.parts)
        ? data.etymology.parts
            .map((p) => {
              const t = p.text || p.part || '';
              const g = p.gloss || p.meaning || '';
              return g ? `${t}(${g})` : t;
            })
            .filter(Boolean)
            .join(' + ')
        : '';
      const etymMnemonic = String(data.etymology?.mnemonic || '').trim().slice(0, 220);

      const sentenceA = String(params?.sentenceText || '').trim();
      const sentenceB = String(params?.pairedSentenceText || '').trim();
      let contextSentence = '';
      let contextSentenceZh = '';
      if (sentenceA && !READER_CJK_RE.test(sentenceA) && /[a-z]/i.test(sentenceA)) {
        contextSentence = sentenceA;
        if (sentenceB && READER_CJK_RE.test(sentenceB)) contextSentenceZh = sentenceB;
      } else if (sentenceB && !READER_CJK_RE.test(sentenceB) && /[a-z]/i.test(sentenceB)) {
        contextSentence = sentenceB;
        if (sentenceA && READER_CJK_RE.test(sentenceA)) contextSentenceZh = sentenceA;
      }
      if (!contextSentence && data.examples?.[0]?.en) {
        contextSentence = String(data.examples[0].en).trim();
        if (data.examples[0].zh) contextSentenceZh = String(data.examples[0].zh).trim();
      }
      const doc = getCurrentDoc();
      const docTitle = (doc?.fileName || doc?.name || doc?.title || '双语文档阅读器').trim().slice(0, 120);
      return {
        word,
        translation: translation.slice(0, 320),
        phoneticUs: data.phoneticUs || '',
        phoneticUk: data.phoneticUk || '',
        etymologySummary: etymParts.slice(0, 220),
        etymologyMnemonic: etymMnemonic,
        contextSentence: contextSentence.slice(0, 320),
        contextSentenceZh: contextSentenceZh.slice(0, 320),
        sourceTitle: docTitle,
        sourceUrl: doc?.sourceUrl || '',
        tags: ['文档精读']
      };
    }

    function updateExplainVocabButton() {
      if (!explainVocabBtn) return;
      const candidate = getCurrentExplainVocabCandidate();
      if (!candidate) {
        explainVocabBtn.style.display = 'none';
        return;
      }
      const key = normalizeReaderVocabKey(candidate.word);
      const favMeta = getReaderFavoriteBookMeta();
      let saved = false;
      if (favMeta.isCustom) {
        saved = Boolean(favMeta.wordSet && favMeta.wordSet.has(key));
      } else if (favMeta.isPreset) {
        const ov = readerPresetBookOverrides?.[favMeta.id];
        const removed = Array.isArray(ov?.removed) ? ov.removed : [];
        const added = Array.isArray(ov?.added) ? ov.added : [];
        if (removed.some((w) => normalizeReaderVocabKey(w) === key)) {
          saved = false;
        } else if (added.some((it) => normalizeReaderVocabKey(Array.isArray(it) ? it[0] : it) === key)) {
          saved = true;
        } else {
          const cacheKey = `${favMeta.id}:${key}`;
          if (readerPresetCheckCache.has(cacheKey)) {
            saved = Boolean(readerPresetCheckCache.get(cacheKey));
          } else {
            requestReaderPresetWordCheck(favMeta.id, key);
            saved = false;
          }
        }
      } else {
        saved = readerVocabMap.has(key);
      }
      explainVocabBtn.style.display = 'inline-flex';
      explainVocabBtn.setAttribute('aria-pressed', saved ? 'true' : 'false');
      explainVocabBtn.title = saved
        ? `已收入「${favMeta.name}」· 点击取消（快捷键 S）`
        : `收入「${favMeta.name}」并关联当前文档（快捷键 S）`;
      explainVocabBtn.style.background = saved ? 'rgba(56, 189, 248, 0.14)' : '';
      explainVocabBtn.replaceChildren(createReaderCrystalSvg(saved));
    }

    async function toggleExplainWordInVocab() {
      const candidate = getCurrentExplainVocabCandidate();
      if (!candidate) return;
      const favMeta = getReaderFavoriteBookMeta();
      const res = await sendRuntimeMessage({
        type: 'LUMINA_VOCAB_TOGGLE',
        payload: { ...candidate, bookId: favMeta.id }
      });
      if (!res?.ok) return;
      const key = normalizeReaderVocabKey(candidate.word);
      const bookId = res.data?.bookId || favMeta.id;
      const bookName = res.data?.bookName || favMeta.name || '我的生词本';
      if (bookId === 'my-favorites') {
        if (res.data?.saved && res.data.entry) {
          readerVocabMap.set(key, res.data.entry);
          showBanner(`已将「${candidate.word}」收入「${bookName}」并关联当前文档`);
        } else {
          readerVocabMap.delete(key);
          showBanner(`已将「${candidate.word}」移出「${bookName}」`);
        }
      } else if (res.data?.isPreset || getReaderPresetBookName(bookId)) {
        if (res.data?.override) {
          readerPresetBookOverrides = { ...readerPresetBookOverrides, [bookId]: res.data.override };
        } else {
          const nextOv = { ...readerPresetBookOverrides };
          delete nextOv[bookId];
          readerPresetBookOverrides = nextOv;
        }
        readerPresetCheckCache.set(`${bookId}:${key}`, Boolean(res.data?.saved));
        showBanner(
          res.data?.saved
            ? `已将「${candidate.word}」收入「${bookName}」`
            : `已将「${candidate.word}」移出「${bookName}」`
        );
      } else {
        const idx = readerCustomBooks.findIndex((b) => b && b.id === bookId);
        if (idx >= 0) {
          const curWords = Array.isArray(readerCustomBooks[idx].words) ? readerCustomBooks[idx].words : [];
          if (res.data?.saved) {
            const exists = curWords.some((it) => normalizeReaderVocabKey(Array.isArray(it) ? it[0] : it) === key);
            if (!exists) {
              readerCustomBooks[idx] = {
                ...readerCustomBooks[idx],
                words: [[candidate.word, candidate.sourceTitle || '文档精读'], ...curWords]
              };
            }
          } else {
            readerCustomBooks[idx] = {
              ...readerCustomBooks[idx],
              words: curWords.filter((it) => normalizeReaderVocabKey(Array.isArray(it) ? it[0] : it) !== key)
            };
          }
        }
        showBanner(
          res.data?.saved
            ? `已将「${candidate.word}」收入「${bookName}」`
            : `已将「${candidate.word}」移出「${bookName}」`
        );
      }
      updateExplainVocabButton();
    }

    async function lazyFetchExplainEtymology(lookupWord) {
      if (!lookupWord || !currentExplainState) return;
      const seq = ++etymFetchSeq;
      currentExplainState.loadingEtymology = true;
      renderExplainCardBody(currentExplainState.data, currentExplainState.params);

      const res = await sendRuntimeMessage({
        type: 'LUMINA_WORD_INSIGHTS',
        payload: {
          word: lookupWord,
          includeEtymology: true,
          provider: getSettings().provider
        }
      });
      if (seq !== etymFetchSeq || !currentExplainState) return;
      currentExplainState.loadingEtymology = false;
      if (res?.ok && res.data) {
        if (res.data.phoneticUs && !currentExplainState.data.phoneticUs) {
          currentExplainState.data.phoneticUs = res.data.phoneticUs;
        }
        if (res.data.phoneticUk && !currentExplainState.data.phoneticUk) {
          currentExplainState.data.phoneticUk = res.data.phoneticUk;
        }
        if (res.data.etymology) {
          currentExplainState.data.etymology = res.data.etymology;
        }
      }
      renderExplainCardBody(currentExplainState.data, currentExplainState.params);
    }

    function jumpExplainToCognate(cognateWord) {
      const clean = extractLookupEnglishWord(cognateWord);
      if (!clean || !currentExplainState) return;
      explainTrail.push({
        params: currentExplainState.params,
        data: currentExplainState.data
      });
      if (explainTrail.length > 8) explainTrail.shift();
      updateExplainBackBtn();
      void openPopover({
        selectedText: clean,
        side: 'source',
        sentenceId: null,
        sentenceText: '',
        pairedSentenceText: '',
        standaloneWord: true,
        preservePosition: true,
        keepTrail: true
      });
    }

    function extractYoudaoDictQuery(raw) {
      if (!raw) return null;
      const trimmed = String(raw).trim();
      if (!trimmed || /[\r\n]/.test(trimmed)) return null;
      const cleaned = trimmed
        .replace(/^[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+$/g, '')
        .replace(/\s+/g, ' ');
      if (!cleaned) return null;
      if (/[。！？!?;；\n]/.test(cleaned) || /\.\s/.test(cleaned)) return null;
      if (/[\u4e00-\u9fff]/.test(cleaned)) {
        return cleaned.length <= 12 ? cleaned : null;
      }
      const words = cleaned.split(' ').filter(Boolean);
      if (words.length > 4 || cleaned.length > 42) return null;
      return cleaned;
    }

    function updateExplainYoudaoLink(params, data) {
      if (!explainYoudaoLink) return;
      const query =
        extractYoudaoDictQuery(data?.lookupWord) ||
        extractYoudaoDictQuery(params?.selectedText) ||
        extractYoudaoDictQuery(data?.alignedSpan);
      if (query) {
        explainYoudaoLink.href = `https://dict.youdao.com/w/${encodeURIComponent(query)}/`;
        explainYoudaoLink.style.display = 'inline-flex';
      } else {
        explainYoudaoLink.href = 'https://dict.youdao.com/';
        explainYoudaoLink.style.display = 'none';
      }
    }

    function resolveExplainHeaderTitle(params) {
      return params?.standaloneWord ? '词典精讲' : '语境精讲';
    }

    function appendSelectedSourceSection(params, data) {
      const selected = String(params?.selectedText || data?.word || '').trim();
      if (!selected) return;
      const side = params?.side === 'source' ? 'source' : 'target';
      const block = document.createElement('div');
      block.className = 'explain-source-block';

      const meta = document.createElement('div');
      meta.className = 'explain-source-meta';
      const lbl = document.createElement('span');
      lbl.className = 'explain-source-label';
      lbl.textContent = params?.standaloneWord
        ? '查询词条'
        : side === 'target'
          ? '所选译文'
          : '所选原文';
      meta.appendChild(lbl);

      if (data?.partOfSpeech) {
        const pos = document.createElement('span');
        pos.className = 'explain-source-pos';
        pos.textContent = data.partOfSpeech;
        meta.appendChild(pos);
      }
      block.appendChild(meta);

      const row = document.createElement('div');
      row.className = 'explain-source-row';
      const textEl = document.createElement('div');
      textEl.className = 'explain-source-text';
      textEl.textContent = selected;

      const spk = document.createElement('button');
      spk.type = 'button';
      spk.className = 'mini-btn';
      spk.style.flexShrink = '0';
      spk.title = '朗读所选词句';
      spk.setAttribute('aria-label', '朗读所选词句');
      spk.appendChild(createSpeakerSvg(14));
      spk.addEventListener('click', () => {
        const settings = getSettings();
        const doc = getCurrentDoc();
        const defaultEnAccent = settings.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
        const hasCjk = /[\u4e00-\u9fff]/.test(selected);
        const lang = hasCjk
          ? 'zh-CN'
          : side === 'target'
            ? (settings.targetLang && !settings.targetLang.startsWith('zh') ? settings.targetLang : defaultEnAccent)
            : (doc?.detectedLang && !doc.detectedLang.startsWith('zh') ? doc.detectedLang : defaultEnAccent);
        void speakText(selected, lang);
      });

      row.append(textEl, spk);
      block.appendChild(row);
      explainBody.appendChild(block);

      const div = document.createElement('div');
      div.className = 'explain-divider';
      explainBody.appendChild(div);
    }

    function stepBackTrail() {
      if (explainTrail.length === 0) return;
      const prev = explainTrail.pop();
      updateExplainBackBtn();
      if (!prev) return;
      currentExplainState = { params: prev.params, data: prev.data, loadingEtymology: false };
      currentExplainSelection = { text: prev.params.selectedText, side: prev.params.side };
      explainWord.textContent = resolveExplainHeaderTitle(prev.params);
      if (explainPos) explainPos.style.display = 'none';
      updateExplainYoudaoLink(prev.params, prev.data);
      updateExplainVocabButton();
      renderExplainCardBody(prev.data, prev.params);
      if (prev.data.alignedSpan && prev.params.sentenceId) {
        setSpotlight({
          targetSide: prev.params.side === 'target' ? 'source' : 'target',
          sid: prev.params.sentenceId,
          phrase: prev.data.alignedSpan
        });
      }
    }

    function renderExplainCardBody(data, paramsOrSide, animateEtymOpen = false) {
      const params = typeof paramsOrSide === 'string' ? { side: paramsOrSide } : (paramsOrSide || {});
      const side = params.side === 'source' ? 'source' : 'target';
      const lookupWord = getExplainLookupEnglishWord(data, params);
      explainBody.textContent = '';

      appendSelectedSourceSection(params, data);

      const phoneticEl = buildPhoneticStripElement(lookupWord, data.phoneticUs, data.phoneticUk, data.phonetic);
      const isOppositeHighlighted = Boolean(
        !params.standaloneWord &&
          params.sentenceId &&
          params.pairedSentenceText &&
          data.alignedSpan &&
          params.pairedSentenceText.toLowerCase().includes(data.alignedSpan.toLowerCase())
      );

      if (data.alignedSpan) {
        const box = document.createElement('div');
        box.className = 'aligned-box';
        const left = document.createElement('div');
        left.style.minWidth = '0';
        left.style.flex = '1 1 auto';
        const lbl = document.createElement('span');
        lbl.className = 'aligned-label';
        lbl.textContent = params.standaloneWord
          ? '核心对应词义'
          : isOppositeHighlighted
            ? side === 'target'
              ? '对应原文表达（左侧已高亮）'
              : '对应译文表达（右侧已高亮）'
            : '参考译文';
        const row = document.createElement('div');
        const val = document.createElement('span');
        val.className = 'aligned-val';
        val.textContent = data.alignedSpan;
        row.appendChild(val);
        left.append(lbl, row);
        if (phoneticEl) left.appendChild(phoneticEl);

        const spk = document.createElement('button');
        spk.type = 'button';
        spk.className = 'glass-btn';
        spk.style.padding = '5px 9px';
        spk.style.flexShrink = '0';
        spk.textContent = '朗读';
        spk.addEventListener('click', () => {
          const settings = getSettings();
          const defaultEnAccent = settings.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
          const alignedLang = /[\u4e00-\u9fff]/.test(data.alignedSpan)
            ? 'zh-CN'
            : (data.speakLang && !String(data.speakLang).startsWith('zh') ? data.speakLang : defaultEnAccent);
          void speakText(data.alignedSpan, alignedLang);
        });

        box.append(left, spk);
        explainBody.appendChild(box);
      } else if (phoneticEl) {
        explainBody.appendChild(phoneticEl);
      }

      if (lookupWord) {
        const etymBox = document.createElement('div');
        etymBox.className = 'etym-box';

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = `etym-toggle${etymologyExpanded ? ' expanded' : ''}`;
        toggle.setAttribute('aria-expanded', etymologyExpanded ? 'true' : 'false');

        const leftSpan = document.createElement('span');
        leftSpan.className = 'etym-toggle-left';
        const previewFormula =
          data.etymology?.parts?.length > 0 ? data.etymology.parts.map((p) => p.text).join(' + ') : '';
        leftSpan.textContent = etymologyExpanded
          ? '词根词缀记忆法'
          : previewFormula
            ? `词根词缀 · ${previewFormula}`
            : '词根词缀记忆法 · 点击展开';

        const caret = document.createElement('span');
        caret.className = 'etym-caret';
        caret.textContent = '▾';
        toggle.append(leftSpan, caret);
        toggle.addEventListener('click', () => {
          const nextExpanded = !etymologyExpanded;
          persistEtymologyExpanded(nextExpanded);
          if (nextExpanded) {
            if (!data.etymology && !currentExplainState?.loadingEtymology) {
              void lazyFetchExplainEtymology(lookupWord);
            } else {
              renderExplainCardBody(data, params, true);
            }
          } else {
            toggle.classList.remove('expanded');
            toggle.setAttribute('aria-expanded', 'false');
            leftSpan.textContent = previewFormula ? `词根词缀 · ${previewFormula}` : '词根词缀记忆法 · 点击展开';
            collapse.classList.remove('is-open');
          }
        });
        etymBox.appendChild(toggle);

        const collapse = document.createElement('div');
        collapse.className = `etym-collapse${etymologyExpanded && !animateEtymOpen ? ' is-open' : ''}`;
        const collapseInner = document.createElement('div');
        collapseInner.className = 'etym-collapse-inner';

        if (etymologyExpanded) {
          const body = document.createElement('div');
          body.className = 'etym-body';
          if (currentExplainState?.loadingEtymology && !data.etymology) {
            const loading = document.createElement('div');
            loading.className = 'etym-gloss';
            loading.textContent = '正在拆解词根词缀…';
            body.appendChild(loading);
          } else if (data.etymology) {
            const etym = data.etymology;
            if (Array.isArray(etym.parts) && etym.parts.length > 0) {
              const formula = document.createElement('div');
              formula.className = 'etym-formula';
              etym.parts.forEach((part, idx) => {
                if (idx > 0) {
                  const plus = document.createElement('span');
                  plus.className = 'etym-plus';
                  plus.textContent = '+';
                  formula.appendChild(plus);
                }
                const span = document.createElement('span');
                if (part.kind === 'root') span.className = 'etym-part-root';
                span.textContent = part.text;
                formula.appendChild(span);
                if (part.gloss) {
                  const g = document.createElement('span');
                  g.className = 'etym-gloss';
                  g.textContent = `(${part.gloss})`;
                  formula.appendChild(g);
                }
              });
              body.appendChild(formula);
            }
            if (etym.mnemonic) {
              const mn = document.createElement('div');
              mn.className = 'etym-mnemonic';
              mn.textContent = etym.mnemonic;
              body.appendChild(mn);
            }
            if (Array.isArray(etym.cognates) && etym.cognates.length > 0) {
              const cogRow = document.createElement('div');
              cogRow.className = 'cognate-row';
              const lbl = document.createElement('span');
              lbl.textContent = '同根';
              cogRow.appendChild(lbl);
              etym.cognates.forEach((cog) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'cognate-btn';
                btn.title = `点击跳转到同根词 ${cog.word}`;
                btn.appendChild(document.createTextNode(cog.word));
                if (cog.gloss) {
                  const g = document.createElement('span');
                  g.className = 'cognate-gloss';
                  g.textContent = cog.gloss;
                  btn.appendChild(g);
                }
                btn.addEventListener('click', (ev) => {
                  ev.stopPropagation();
                  jumpExplainToCognate(cog.word);
                });
                cogRow.appendChild(btn);
              });
              body.appendChild(cogRow);
            }
          } else {
            const empty = document.createElement('div');
            empty.className = 'etym-gloss';
            empty.textContent = '暂未获取到词根拆解，请稍后重试。';
            body.appendChild(empty);
          }
          collapseInner.appendChild(body);
        }
        collapse.appendChild(collapseInner);
        etymBox.appendChild(collapse);
        explainBody.appendChild(etymBox);
        if (etymologyExpanded && animateEtymOpen) {
          requestAnimationFrame(() => collapse.classList.add('is-open'));
        }
      }

      const meaningText = String(data.contextualMeaning || '').trim();
      const alignedNorm = String(data.alignedSpan || '').trim().toLowerCase();
      if (meaningText && (!alignedNorm || meaningText.toLowerCase() !== alignedNorm)) {
        const sec = document.createElement('div');
        const t = document.createElement('div');
        t.className = 'sec-title';
        t.textContent = params.standaloneWord ? '核心释义与用法' : '语境深度释义';
        const p = document.createElement('div');
        p.textContent = meaningText;
        sec.append(t, p);
        explainBody.appendChild(sec);
      }

      if (data.nuance) {
        const sec = document.createElement('div');
        const t = document.createElement('div');
        t.className = 'sec-title';
        t.textContent = '辨析与地道搭配';
        const p = document.createElement('div');
        p.style.color = 'var(--muted)';
        p.textContent = data.nuance;
        sec.append(t, p);
        explainBody.appendChild(sec);
      }

      if (Array.isArray(data.examples) && data.examples.length > 0) {
        const sec = document.createElement('div');
        const t = document.createElement('div');
        t.className = 'sec-title';
        t.textContent = '语境例句';
        sec.appendChild(t);

        for (const ex of data.examples) {
          const item = document.createElement('div');
          item.className = 'ex-item';
          item.style.marginTop = '6px';
          const txtWrap = document.createElement('div');
          if (ex.en) {
            const enDiv = document.createElement('div');
            enDiv.textContent = ex.en;
            txtWrap.appendChild(enDiv);
          }
          if (ex.zh) {
            const zhDiv = document.createElement('div');
            zhDiv.className = 'ex-zh';
            zhDiv.textContent = ex.zh;
            txtWrap.appendChild(zhDiv);
          }
          item.appendChild(txtWrap);

          if (ex.en) {
            const exSpk = document.createElement('button');
            exSpk.type = 'button';
            exSpk.className = 'mini-btn';
            exSpk.title = '朗读例句';
            exSpk.appendChild(createSpeakerSvg(14));
            exSpk.addEventListener('click', () => void speakText(ex.en, getSettings().tts?.englishAccent || 'en-US'));
            item.appendChild(exSpk);
          }
          sec.appendChild(item);
        }
        explainBody.appendChild(sec);
      }

      const cefrLevel = String(data.cefr || '').trim().toUpperCase();
      const examSenses = Array.isArray(data.examSenses) ? data.examSenses.filter((s) => s && s.meaning) : [];
      const collocations = Array.isArray(data.collocations) ? data.collocations.filter((c) => c && c.phrase) : [];
      const confusables = Array.isArray(data.confusables) ? data.confusables.filter((c) => c && c.word) : [];
      const usageNote = String(data.usageNote || '').trim();

      if (cefrLevel) {
        const metaRow = document.createElement('div');
        metaRow.style.fontSize = '11.5px';
        metaRow.style.color = 'var(--muted)';
        metaRow.style.marginTop = '4px';
        metaRow.textContent = `CEFR ${cefrLevel}`;
        explainBody.appendChild(metaRow);
      }

      if (examSenses.length > 0) {
        const sec = document.createElement('div');
        sec.style.marginTop = '8px';
        sec.style.padding = '8px 10px';
        sec.style.borderRadius = '10px';
        sec.style.background = 'rgba(217, 119, 6, 0.08)';
        sec.style.border = '1px solid rgba(217, 119, 6, 0.2)';
        const t = document.createElement('div');
        t.className = 'sec-title';
        t.style.color = '#b45309';
        t.style.marginBottom = '4px';
        t.textContent = '熟词僻义 · 考试高频';
        sec.appendChild(t);
        for (const sense of examSenses.slice(0, 2)) {
          const line = document.createElement('div');
          line.style.fontSize = '12.5px';
          line.style.lineHeight = '1.5';
          line.textContent = [sense.pos, sense.meaning].filter(Boolean).join(' ');
          sec.appendChild(line);
          if (sense.en) {
            const exEn = document.createElement('div');
            exEn.style.fontSize = '12px';
            exEn.style.color = 'var(--muted)';
            exEn.style.marginTop = '2px';
            exEn.textContent = sense.en;
            sec.appendChild(exEn);
          }
          if (sense.zh) {
            const exZh = document.createElement('div');
            exZh.style.fontSize = '11.5px';
            exZh.style.color = 'var(--muted)';
            exZh.textContent = sense.zh;
            sec.appendChild(exZh);
          }
        }
        explainBody.appendChild(sec);
      }

      if (collocations.length > 0) {
        const sec = document.createElement('div');
        sec.style.marginTop = '8px';
        const t = document.createElement('div');
        t.className = 'sec-title';
        t.textContent = '高频搭配';
        sec.appendChild(t);
        const row = document.createElement('div');
        row.className = 'cognate-row';
        row.style.marginTop = '4px';
        for (const col of collocations.slice(0, 4)) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cognate-btn';
          btn.title = `点击朗读搭配 ${col.phrase}`;
          btn.appendChild(document.createTextNode(col.phrase));
          if (col.zh) {
            const g = document.createElement('span');
            g.className = 'cognate-gloss';
            g.textContent = col.zh;
            btn.appendChild(g);
          }
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            void speakText(col.phrase, getSettings().tts?.englishAccent || 'en-US');
          });
          row.appendChild(btn);
        }
        sec.appendChild(row);
        explainBody.appendChild(sec);
      }

      if (confusables.length > 0) {
        const sec = document.createElement('div');
        sec.style.marginTop = '8px';
        const t = document.createElement('div');
        t.className = 'sec-title';
        t.textContent = '易混辨析';
        sec.appendChild(t);
        for (const item of confusables.slice(0, 3)) {
          const row = document.createElement('div');
          row.style.display = 'flex';
          row.style.flexWrap = 'wrap';
          row.style.alignItems = 'baseline';
          row.style.gap = '6px';
          row.style.marginTop = '3px';
          row.style.fontSize = '12px';
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cognate-btn';
          btn.textContent = item.word;
          btn.title = `点击跳转查看 ${item.word}`;
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            jumpExplainToCognate(item.word);
          });
          const diff = document.createElement('span');
          diff.style.color = 'var(--muted)';
          diff.textContent = item.diff || '';
          row.append(btn, diff);
          sec.appendChild(row);
        }
        explainBody.appendChild(sec);
      }

      if (usageNote) {
        const sec = document.createElement('div');
        sec.style.marginTop = '8px';
        const t = document.createElement('div');
        t.className = 'sec-title';
        t.textContent = '用法提示';
        const p = document.createElement('div');
        p.style.fontSize = '12px';
        p.style.color = 'var(--muted)';
        p.textContent = usageNote;
        sec.append(t, p);
        explainBody.appendChild(sec);
      }

      if (['google-gtx-free', 'bing-web-free', 'gtx-free'].includes(data.model || '')) {
        const foot = document.createElement('div');
        foot.className = 'explain-footer-note';
        foot.textContent = `当前为免 Key 基础词典（${data.provider === 'bing' ? '必应' : 'Google'}），配置大模型密钥后可解锁语境深度辨析与例句。`;
        explainBody.appendChild(foot);
      }
    }

    async function openPopover(params) {
      const seq = ++explainSeq;
      etymFetchSeq += 1;
      if (!params.keepTrail) {
        explainTrail = [];
        updateExplainBackBtn();
      }
      currentExplainSelection = { text: params.selectedText, side: params.side };
      currentExplainState = null;

      applyExplainSize();
      if (!params.preservePosition) {
        const cardW = Math.min(explainSize.width || 386, window.innerWidth - 24);
        const cardH = explainSize.height || 360;
        const x = Math.max(12, Math.min(window.innerWidth - cardW - 12, (params.x || window.innerWidth / 2) - cardW / 2));
        const y = Math.max(66, Math.min(window.innerHeight - Math.min(cardH, window.innerHeight - 80), (params.y || 140) + 12));
        explainCard.style.left = `${x}px`;
        explainCard.style.top = `${y}px`;
        const ox = Math.max(20, Math.min(cardW - 20, Math.round((params.x || x + cardW / 2) - x)));
        const oy = Math.max(12, Math.min(cardH - 12, Math.round((params.y || y) - y)));
        explainCard.style.transformOrigin = `${ox}px ${oy}px`;
      }
      const wasVisible = explainCard.classList.contains('visible');
      explainCard.classList.add('is-open', 'is-loading');
      if (!wasVisible) {
        explainCard.classList.remove('visible');
        requestAnimationFrame(() => {
          if (explainCard.classList.contains('is-open')) {
            explainCard.classList.add('visible');
          }
        });
      } else {
        explainCard.classList.add('visible');
      }

      explainWord.textContent = resolveExplainHeaderTitle(params);
      if (explainPos) explainPos.style.display = 'none';
      updateExplainYoudaoLink(params, null);
      updateExplainVocabButton();
      explainBody.textContent = '';
      appendSelectedSourceSection(params, null);
      const loadingNote = document.createElement('div');
      loadingNote.className = 'explain-status-note';
      loadingNote.textContent = params.standaloneWord
        ? '正在解析词条释义与音标…'
        : '正在结合双语上下文生成深度释义并定位对应表达…';
      explainBody.appendChild(loadingNote);

      const res = await sendRuntimeMessage({
        type: 'LUMINA_EXPLAIN',
        payload: {
          selectedText: params.selectedText,
          side: params.side,
          sentenceText: params.sentenceText,
          pairedSentenceText: params.pairedSentenceText,
          provider: getSettings().provider,
          includeEtymology: etymologyExpanded,
          standaloneWord: Boolean(params.standaloneWord)
        }
      });

      if (seq !== explainSeq) return;
      explainCard.classList.remove('is-loading');
      if (!res?.ok || !res.data) {
        explainBody.textContent = '';
        appendSelectedSourceSection(params, null);
        const errNote = document.createElement('div');
        errNote.className = 'explain-status-note is-error';
        errNote.textContent = res?.error || '深度解析失败，请检查大模型 API Key 设置。';
        explainBody.appendChild(errNote);
        return;
      }

      const data = res.data;
      currentExplainState = { params, data, loadingEtymology: false };
      explainWord.textContent = resolveExplainHeaderTitle(params);
      if (explainPos) explainPos.style.display = 'none';
      updateExplainYoudaoLink(params, data);
      updateExplainVocabButton();
      renderExplainCardBody(data, params);

      if (data.alignedSpan && params.sentenceId && !params.standaloneWord) {
        setSpotlight({
          targetSide: params.side === 'target' ? 'source' : 'target',
          sid: params.sentenceId,
          phrase: data.alignedSpan
        });
      }
    }

    function closePopover() {
      explainCard.classList.remove('visible', 'is-open', 'is-loading');
      explainTrail = [];
      updateExplainBackBtn();
      stopAudio();
    }

    function syncInitialStorage(stored) {
      if (typeof stored?.luminaEtymologyExpanded === 'boolean') {
        etymologyExpanded = stored.luminaEtymologyExpanded;
      }
      if (Array.isArray(stored?.luminaVocab)) {
        readerVocabMap = new Map(stored.luminaVocab.filter((e) => e && e.id).map((e) => [e.id, e]));
      }
      if (stored?.luminaExtVocabPrefs && typeof stored.luminaExtVocabPrefs.defaultFavoriteBookId === 'string') {
        readerDefaultFavoriteBookId = stored.luminaExtVocabPrefs.defaultFavoriteBookId || 'my-favorites';
      }
      if (Array.isArray(stored?.luminaExtCustomBooks)) {
        readerCustomBooks = stored.luminaExtCustomBooks;
      }
      if (stored?.luminaExtPresetBookOverrides && typeof stored.luminaExtPresetBookOverrides === 'object') {
        readerPresetBookOverrides = stored.luminaExtPresetBookOverrides;
      }
    }

    function handleStorageChanges(changes) {
      if (typeof changes.luminaEtymologyExpanded?.newValue === 'boolean') {
        etymologyExpanded = changes.luminaEtymologyExpanded.newValue;
        if (currentExplainState) {
          renderExplainCardBody(currentExplainState.data, currentExplainState.params);
        }
      }
      if (Array.isArray(changes.luminaVocab?.newValue)) {
        readerVocabMap = new Map(changes.luminaVocab.newValue.filter((e) => e && e.id).map((e) => [e.id, e]));
        if (currentExplainState) updateExplainVocabButton();
      }
      if (changes.luminaExtVocabPrefs?.newValue) {
        const nextId = changes.luminaExtVocabPrefs.newValue.defaultFavoriteBookId;
        readerDefaultFavoriteBookId = typeof nextId === 'string' && nextId.trim() ? nextId.trim() : 'my-favorites';
        if (currentExplainState) updateExplainVocabButton();
      }
      if (changes.luminaExtCustomBooks) {
        readerCustomBooks = Array.isArray(changes.luminaExtCustomBooks.newValue)
          ? changes.luminaExtCustomBooks.newValue
          : [];
        if (currentExplainState) updateExplainVocabButton();
      }
      if (changes.luminaExtPresetBookOverrides) {
        readerPresetBookOverrides =
          changes.luminaExtPresetBookOverrides.newValue &&
          typeof changes.luminaExtPresetBookOverrides.newValue === 'object'
            ? changes.luminaExtPresetBookOverrides.newValue
            : {};
        readerPresetCheckCache.clear();
        if (currentExplainState) updateExplainVocabButton();
      }
    }

    // Drag header & resize handles
    explainHead?.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, a')) return;
      e.preventDefault();
      runActivePointerCleanup();
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = explainCard.getBoundingClientRect();
      const origLeft = rect.left;
      const origTop = rect.top;
      const cardW = rect.width || explainSize.width;
      const cardH = rect.height || 260;
      let nextLeft = origLeft;
      let nextTop = origTop;
      let rafId = null;

      const flush = () => {
        rafId = null;
        explainCard.style.left = `${nextLeft}px`;
        explainCard.style.top = `${nextTop}px`;
      };
      const onMove = (ev) => {
        nextLeft = Math.max(12, Math.min(window.innerWidth - Math.min(cardW, window.innerWidth - 24) - 12, origLeft + (ev.clientX - startX)));
        nextTop = Math.max(12, Math.min(window.innerHeight - Math.min(cardH, window.innerHeight - 24) - 12, origTop + (ev.clientY - startY)));
        if (rafId === null) rafId = requestAnimationFrame(flush);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        window.removeEventListener('blur', onUp);
        if (rafId !== null) cancelAnimationFrame(rafId);
        setActivePointerCleanup(null);
      };
      setActivePointerCleanup(onUp);
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
      window.addEventListener('blur', onUp, { passive: true });
    });

    explainCard.querySelectorAll('[data-dir]').forEach((handle) => {
      const dir = handle.dataset.dir || '';
      if (dir === 'se') {
        handle.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          explainSize = { width: 386, height: null };
          applyExplainSize();
          try {
            localStorage.setItem(EXPLAIN_SIZE_KEY, JSON.stringify(explainSize));
          } catch {
            // ignore
          }
        });
      }
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        runActivePointerCleanup();
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = explainCard.getBoundingClientRect();
        const startW = rect.width || explainSize.width;
        const startH = rect.height || explainSize.height || 300;
        const origLeft = rect.left;
        const maxW = Math.min(720, window.innerWidth - 24);
        const maxH = Math.min(720, window.innerHeight - 24);

        let nextW = Math.round(startW);
        let nextH = dir.includes('s') ? Math.round(startH) : explainSize.height;
        let nextLeft = origLeft;
        let rafId = null;

        const flush = () => {
          rafId = null;
          explainCard.style.width = `${nextW}px`;
          if (nextH !== null) {
            explainCard.style.height = `${nextH}px`;
            explainCard.classList.add('is-sized');
          }
          if (dir.includes('w')) explainCard.style.left = `${nextLeft}px`;
        };
        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (dir.includes('e')) {
            const maxEastW = Math.min(maxW, Math.round(window.innerWidth - origLeft - 12));
            nextW = Math.max(300, Math.min(maxEastW, Math.round(startW + dx)));
          }
          if (dir.includes('w')) {
            const rightEdge = origLeft + startW;
            const maxWestW = Math.min(maxW, Math.round(rightEdge - 12));
            const clampedW = Math.max(300, Math.min(maxWestW, Math.round(startW - dx)));
            nextLeft = Math.round(rightEdge - clampedW);
            nextW = clampedW;
          }
          if (dir.includes('s')) nextH = Math.max(200, Math.min(maxH, Math.round(startH + dy)));
          if (rafId === null) rafId = requestAnimationFrame(flush);
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          window.removeEventListener('blur', onUp);
          if (rafId !== null) cancelAnimationFrame(rafId);
          setActivePointerCleanup(null);
          explainSize = { width: nextW, height: nextH };
          try {
            localStorage.setItem(EXPLAIN_SIZE_KEY, JSON.stringify(explainSize));
          } catch {
            // ignore
          }
        };
        setActivePointerCleanup(onUp);
        window.addEventListener('pointermove', onMove, { passive: true });
        window.addEventListener('pointerup', onUp, { passive: true });
        window.addEventListener('pointercancel', onUp, { passive: true });
        window.addEventListener('blur', onUp, { passive: true });
      });
    });

    explainVocabBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      void toggleExplainWordInVocab();
    });

    explainBackBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      stepBackTrail();
    });

    explainCloseBtn?.addEventListener('click', closePopover);

    explainSpeakSelBtn?.addEventListener('click', () => {
      const settings = getSettings();
      const doc = getCurrentDoc();
      const defaultEnAccent = settings.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
      const rawLang = currentExplainSelection.side === 'target' ? settings.targetLang : (doc?.detectedLang || defaultEnAccent);
      const lang = rawLang && rawLang.startsWith('zh') ? 'zh-CN' : defaultEnAccent;
      void speakText(currentExplainSelection.text, lang);
    });

    window.addEventListener('keydown', (e) => {
      if (!explainCard.classList.contains('is-open')) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 's' || e.key === 'S')) {
        const candidate = getCurrentExplainVocabCandidate();
        if (candidate) {
          e.preventDefault();
          void toggleExplainWordInVocab();
        }
      }
    });

    return {
      openPopover,
      closePopover,
      stopAudio,
      speakText,
      syncInitialStorage,
      handleStorageChanges,
      canStepBack: () => explainCard.classList.contains('visible') && explainTrail.length > 0,
      stepBackTrail
    };
  }

  globalThis.LuminaReaderExplain = {
    createExplainController
  };
})();
