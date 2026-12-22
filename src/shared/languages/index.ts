/**
 * Lumina Translate — Shared 7-Language Registry, Auto-Detection, Provider Code Mapping,
 * Translation Prompt Builder, and Multi-Language Edge TTS Voice Router.
 * Runs identically in Node.js server, Web React app, and Chrome Extension MV3.
 */

export type SupportedLangCode =
  | 'zh-CN'
  | 'en-US'
  | 'ja-JP'
  | 'ko-KR'
  | 'fr-FR'
  | 'de-DE'
  | 'es-ES';

export type SourceLangCode = 'auto' | SupportedLangCode;

export interface LanguageSpec {
  code: SupportedLangCode;
  label: string;
  nativeLabel: string;
  shortLabel: string;
  englishName: string;
  bingCode: string;
  googleCode: string;
  youdaoCode: string;
  qwenMtName: string;
  cloudTtsLang: string;
  defaultEdgeFemale: string;
  defaultEdgeMale: string;
}

export const SUPPORTED_LANGUAGES: LanguageSpec[] = [
  {
    code: 'zh-CN',
    label: '简体中文',
    nativeLabel: '简体中文',
    shortLabel: '中文',
    englishName: 'Simplified Chinese',
    bingCode: 'zh-Hans',
    googleCode: 'zh-CN',
    youdaoCode: 'zh-CHS',
    qwenMtName: 'Chinese',
    cloudTtsLang: 'cmn-CN',
    defaultEdgeFemale: 'zh-CN-XiaoxiaoNeural',
    defaultEdgeMale: 'zh-CN-YunxiNeural',
  },
  {
    code: 'en-US',
    label: '英语 (English)',
    nativeLabel: 'English',
    shortLabel: '英语',
    englishName: 'English',
    bingCode: 'en',
    googleCode: 'en',
    youdaoCode: 'en',
    qwenMtName: 'English',
    cloudTtsLang: 'en-US',
    defaultEdgeFemale: 'en-US-AvaMultilingualNeural',
    defaultEdgeMale: 'en-US-AndrewMultilingualNeural',
  },
  {
    code: 'ja-JP',
    label: '日语 (日本語)',
    nativeLabel: '日本語',
    shortLabel: '日语',
    englishName: 'Japanese',
    bingCode: 'ja',
    googleCode: 'ja',
    youdaoCode: 'ja',
    qwenMtName: 'Japanese',
    cloudTtsLang: 'ja-JP',
    defaultEdgeFemale: 'ja-JP-NanamiNeural',
    defaultEdgeMale: 'ja-JP-KeitaNeural',
  },
  {
    code: 'ko-KR',
    label: '韩语 (한국어)',
    nativeLabel: '한국어',
    shortLabel: '韩语',
    englishName: 'Korean',
    bingCode: 'ko',
    googleCode: 'ko',
    youdaoCode: 'ko',
    qwenMtName: 'Korean',
    cloudTtsLang: 'ko-KR',
    defaultEdgeFemale: 'ko-KR-SunHiNeural',
    defaultEdgeMale: 'ko-KR-InJoonNeural',
  },
  {
    code: 'fr-FR',
    label: '法语 (Français)',
    nativeLabel: 'Français',
    shortLabel: '法语',
    englishName: 'French',
    bingCode: 'fr',
    googleCode: 'fr',
    youdaoCode: 'fr',
    qwenMtName: 'French',
    cloudTtsLang: 'fr-FR',
    defaultEdgeFemale: 'fr-FR-DeniseNeural',
    defaultEdgeMale: 'fr-FR-HenriNeural',
  },
  {
    code: 'de-DE',
    label: '德语 (Deutsch)',
    nativeLabel: 'Deutsch',
    shortLabel: '德语',
    englishName: 'German',
    bingCode: 'de',
    googleCode: 'de',
    youdaoCode: 'de',
    qwenMtName: 'German',
    cloudTtsLang: 'de-DE',
    defaultEdgeFemale: 'de-DE-KatjaNeural',
    defaultEdgeMale: 'de-DE-ConradNeural',
  },
  {
    code: 'es-ES',
    label: '西班牙语 (Español)',
    nativeLabel: 'Español',
    shortLabel: '西语',
    englishName: 'Spanish',
    bingCode: 'es',
    googleCode: 'es',
    youdaoCode: 'es',
    qwenMtName: 'Spanish',
    cloudTtsLang: 'es-ES',
    defaultEdgeFemale: 'es-ES-ElviraNeural',
    defaultEdgeMale: 'es-ES-AlvaroNeural',
  },
];

export const LANGUAGE_MAP: Record<SupportedLangCode, LanguageSpec> = SUPPORTED_LANGUAGES.reduce(
  (acc, item) => {
    acc[item.code] = item;
    return acc;
  },
  {} as Record<SupportedLangCode, LanguageSpec>,
);

export const ALLOWED_TARGET_LANG_SET = new Set<string>(SUPPORTED_LANGUAGES.map((l) => l.code));

export interface SharedEdgeVoiceSpec {
  id: string;
  label: string;
  gender: 'female' | 'male';
  locale: SupportedLangCode | 'en-GB';
  localeTag: string;
  multilingual: boolean;
  note: string;
  recommended?: boolean;
}

export const DEFAULT_SHARED_EDGE_VOICE = 'en-US-AvaMultilingualNeural';

export const SHARED_EDGE_TTS_VOICES: SharedEdgeVoiceSpec[] = [
  {
    id: 'en-US-AvaMultilingualNeural',
    label: 'Ava · 旗舰多语女声',
    gender: 'female',
    locale: 'en-US',
    localeTag: '多语混读 / 美音',
    multilingual: true,
    note: '微软旗舰多语种神经音色，中英日韩欧语混排一句直出、自然温暖',
    recommended: true,
  },
  {
    id: 'en-US-AndrewMultilingualNeural',
    label: 'Andrew · 旗舰多语男声',
    gender: 'male',
    locale: 'en-US',
    localeTag: '多语混读 / 美音',
    multilingual: true,
    note: '温暖播客质感男声，原生流畅支持多语种混读',
    recommended: true,
  },
  {
    id: 'zh-CN-XiaoxiaoNeural',
    label: '晓晓 (Xiaoxiao) · 中文女声',
    gender: 'female',
    locale: 'zh-CN',
    localeTag: '简体中文',
    multilingual: false,
    note: '微软经典中文女声，清晰亲切（朗读外语自动切同性别原生音色）',
    recommended: true,
  },
  {
    id: 'zh-CN-YunxiNeural',
    label: '云希 (Yunxi) · 中文男声',
    gender: 'male',
    locale: 'zh-CN',
    localeTag: '简体中文',
    multilingual: false,
    note: '沉稳自然中文男声，适合长文精读与双语对照',
  },
  {
    id: 'en-GB-SoniaNeural',
    label: 'Sonia · 英式女声',
    gender: 'female',
    locale: 'en-GB',
    localeTag: '标准英音',
    multilingual: false,
    note: '优雅清晰伦敦英音',
  },
  {
    id: 'en-GB-RyanNeural',
    label: 'Ryan · 英式男声',
    gender: 'male',
    locale: 'en-GB',
    localeTag: '标准英音',
    multilingual: false,
    note: '地道沉稳英式男声',
  },
  {
    id: 'ja-JP-NanamiNeural',
    label: 'Nanami · 日语女声',
    gender: 'female',
    locale: 'ja-JP',
    localeTag: '日本語',
    multilingual: false,
    note: '自然清晰东京标准日语女声',
  },
  {
    id: 'ja-JP-KeitaNeural',
    label: 'Keita · 日语男声',
    gender: 'male',
    locale: 'ja-JP',
    localeTag: '日本語',
    multilingual: false,
    note: '沉稳清晰日语男声',
  },
  {
    id: 'ko-KR-SunHiNeural',
    label: 'Sun-Hi · 韩语女声',
    gender: 'female',
    locale: 'ko-KR',
    localeTag: '한국어',
    multilingual: false,
    note: '自然标准首尔韩语女声',
  },
  {
    id: 'ko-KR-InJoonNeural',
    label: 'InJoon · 韩语男声',
    gender: 'male',
    locale: 'ko-KR',
    localeTag: '한국어',
    multilingual: false,
    note: '温和清晰韩语男声',
  },
  {
    id: 'fr-FR-DeniseNeural',
    label: 'Denise · 法语女声',
    gender: 'female',
    locale: 'fr-FR',
    localeTag: 'Français',
    multilingual: false,
    note: '优雅自然巴黎标准法语女声',
  },
  {
    id: 'fr-FR-HenriNeural',
    label: 'Henri · 法语男声',
    gender: 'male',
    locale: 'fr-FR',
    localeTag: 'Français',
    multilingual: false,
    note: '稳重自然法语男声',
  },
  {
    id: 'de-DE-KatjaNeural',
    label: 'Katja · 德语女声',
    gender: 'female',
    locale: 'de-DE',
    localeTag: 'Deutsch',
    multilingual: false,
    note: '清晰标准德语女声',
  },
  {
    id: 'de-DE-ConradNeural',
    label: 'Conrad · 德语男声',
    gender: 'male',
    locale: 'de-DE',
    localeTag: 'Deutsch',
    multilingual: false,
    note: '沉稳专业德语男声',
  },
  {
    id: 'es-ES-ElviraNeural',
    label: 'Elvira · 西班牙语女声',
    gender: 'female',
    locale: 'es-ES',
    localeTag: 'Español',
    multilingual: false,
    note: '标准西班牙语女声',
  },
  {
    id: 'es-ES-AlvaroNeural',
    label: 'Alvaro · 西班牙语男声',
    gender: 'male',
    locale: 'es-ES',
    localeTag: 'Español',
    multilingual: false,
    note: '自然流畅西班牙语男声',
  },
];

export const SHARED_EDGE_VOICE_MAP: Record<string, SharedEdgeVoiceSpec> =
  SHARED_EDGE_TTS_VOICES.reduce(
    (acc, v) => {
      acc[v.id] = v;
      return acc;
    },
    {} as Record<string, SharedEdgeVoiceSpec>,
  );

export function normalizeTargetLang(
  raw: unknown,
  fallback: SupportedLangCode = 'zh-CN',
): SupportedLangCode {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (ALLOWED_TARGET_LANG_SET.has(trimmed)) return trimmed as SupportedLangCode;
  const lower = trimmed.toLowerCase();
  if (lower === 'zh' || lower === 'zh-hans' || lower === 'zh-chs') return 'zh-CN';
  if (lower === 'en' || lower === 'en-gb') return 'en-US';
  if (lower === 'ja' || lower === 'jp') return 'ja-JP';
  if (lower === 'ko' || lower === 'kr') return 'ko-KR';
  if (lower === 'fr') return 'fr-FR';
  if (lower === 'de') return 'de-DE';
  if (lower === 'es') return 'es-ES';
  return fallback;
}

export function normalizeSourceLang(raw: unknown): SourceLangCode {
  if (typeof raw !== 'string') return 'auto';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') return 'auto';
  return normalizeTargetLang(trimmed, 'en-US');
}

export function getLanguageSpec(code: unknown): LanguageSpec {
  return LANGUAGE_MAP[normalizeTargetLang(code, 'zh-CN')];
}

// High-frequency function words for distinguishing Latin-script languages
const LATIN_STOPWORDS: Record<'en-US' | 'fr-FR' | 'de-DE' | 'es-ES', ReadonlySet<string>> = {
  'en-US': new Set([
    'the', 'and', 'that', 'with', 'for', 'this', 'from', 'are', 'was', 'were',
    'have', 'has', 'had', 'not', 'but', 'what', 'which', 'their', 'about', 'would',
    'there', 'will', 'can', 'into', 'more', 'when', 'your', 'they', 'been', 'should',
  ]),
  'fr-FR': new Set([
    'les', 'des', 'une', 'dans', 'pour', 'que', 'qui', 'pas', 'sur', 'avec',
    'est', 'sont', 'nous', 'vous', 'mais', 'comme', 'plus', 'tout', 'fait', 'cette',
    'aux', 'par', 'être', 'avoir', 'aussi', 'entre', 'sans', 'très', 'où', 'été',
  ]),
  'de-DE': new Set([
    'der', 'die', 'das', 'und', 'ist', 'nicht', 'ein', 'eine', 'mit', 'für',
    'auf', 'dem', 'den', 'des', 'sich', 'von', 'zu', 'sind', 'wird', 'auch',
    'als', 'nach', 'bei', 'über', 'oder', 'wir', 'wie', 'aus', 'durch', 'werden',
  ]),
  'es-ES': new Set([
    'los', 'las', 'una', 'del', 'por', 'para', 'con', 'que', 'como', 'pero',
    'más', 'sus', 'este', 'esta', 'entre', 'cuando', 'sobre', 'también', 'todo', 'desde',
    'son', 'fue', 'está', 'están', 'puede', 'donde', 'muy', 'sin', 'hacer', 'hasta',
  ]),
};

/**
 * Detects dominant language among the 7 supported languages using Unicode scripts,
 * diacritic markers, and Latin stopword frequencies.
 */
export function detectTextLanguage(rawText: string): SupportedLangCode {
  const sample = String(rawText || '').slice(0, 4000).trim();
  if (!sample) return 'en-US';

  const kanaCount = (sample.match(/[\u3040-\u309f\u30a0-\u30ff\uff66-\uff9f]/g) || []).length;
  const hangulCount = (sample.match(/[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/g) || []).length;
  const hanCount = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinChars = (sample.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || []).length;

  // Japanese uses Hiragana/Katakana (often mixed with Kanji)
  if (kanaCount >= 2 || (kanaCount >= 1 && kanaCount + hanCount >= latinChars * 0.4)) {
    return 'ja-JP';
  }
  // Korean uses Hangul
  if (hangulCount >= 2 || (hangulCount >= 1 && hangulCount >= latinChars * 0.4)) {
    return 'ko-KR';
  }
  // Chinese uses Han characters without Kana/Hangul
  if (hanCount > 0 && hanCount * 2.1 >= latinChars) {
    return 'zh-CN';
  }

  // Distinguish Latin-script languages: English, French, German, Spanish
  const scores: Record<'en-US' | 'fr-FR' | 'de-DE' | 'es-ES', number> = {
    'en-US': 0.5, // slight default tie-breaker for technical/ASCII terms
    'fr-FR': 0,
    'de-DE': 0,
    'es-ES': 0,
  };

  // Distinctive script diacritics & punctuation
  const germanMarks = (sample.match(/[ßäöüÄÖÜ]/g) || []).length;
  const spanishMarks = (sample.match(/[ñÑ¿¡]/g) || []).length;
  const spanishAccents = (sample.match(/[áíóúÁÍÓÚ]/g) || []).length;
  const frenchMarks = (sample.match(/[çÇœŒæÆàèùêîôûëïÀÈÙÊÎÔÛ]/g) || []).length;
  const frenchApostrophes = (sample.match(/\b(?:l'|d'|qu'|n'|s'|c'|j'|m'|t')/gi) || []).length;

  scores['de-DE'] += germanMarks * 2.5;
  scores['es-ES'] += spanishMarks * 3.5 + spanishAccents * 0.8;
  scores['fr-FR'] += frenchMarks * 2.0 + frenchApostrophes * 2.8;

  // Stopword matching
  const words = sample.toLowerCase().match(/[a-zà-öø-ÿ']{2,}/g) || [];
  for (const w of words) {
    if (LATIN_STOPWORDS['en-US'].has(w)) scores['en-US'] += 1.4;
    if (LATIN_STOPWORDS['fr-FR'].has(w)) scores['fr-FR'] += 1.6;
    if (LATIN_STOPWORDS['de-DE'].has(w)) scores['de-DE'] += 1.6;
    if (LATIN_STOPWORDS['es-ES'].has(w)) scores['es-ES'] += 1.6;
  }

  let best: 'en-US' | 'fr-FR' | 'de-DE' | 'es-ES' = 'en-US';
  let bestScore = scores['en-US'];
  for (const lang of ['fr-FR', 'de-DE', 'es-ES'] as const) {
    if (scores[lang] > bestScore) {
      bestScore = scores[lang];
      best = lang;
    }
  }
  return best;
}

/**
 * Resolves the effective source and target languages.
 * When `sourceLang === 'auto'` and the detected language equals the requested target language
 * (e.g., user selects Chinese while default target is zh-CN), smart-flips to en-US (or zh-CN for English).
 */
export function resolveTranslationDirection(params: {
  text: string;
  targetLang?: unknown;
  sourceLang?: unknown;
  allowAutoFlip?: boolean;
}): { sourceLang: SupportedLangCode; targetLang: SupportedLangCode; autoFlipped: boolean } {
  const explicitSource = normalizeSourceLang(params.sourceLang);
  const detected = explicitSource === 'auto' ? detectTextLanguage(params.text) : explicitSource;
  const requestedTarget = normalizeTargetLang(params.targetLang, 'zh-CN');

  if (params.allowAutoFlip !== false && explicitSource === 'auto' && detected === requestedTarget) {
    const flipped: SupportedLangCode = detected === 'zh-CN' ? 'en-US' : 'zh-CN';
    return { sourceLang: detected, targetLang: flipped, autoFlipped: true };
  }

  return { sourceLang: detected, targetLang: requestedTarget, autoFlipped: false };
}

export function getStyleDirective(style: string): string {
  switch (style) {
    case 'concise':
      return '极简精准，短小干练，直击核心词义，不冗长';
    case 'academic':
      return '学术严谨，保留专业术语准确度，句式正式客观';
    case 'business':
      return '商务得体，表达克制专业，符合真实职场语境';
    default:
      return '信达雅，流畅自然，贴合目标语言母语者的阅读直觉';
  }
}

export function buildTranslationSystemInstruction(
  targetLang: string,
  style: string,
  sourceLang?: string,
): string {
  const targetSpec = getLanguageSpec(targetLang);
  const sourceNote =
    sourceLang && sourceLang !== 'auto'
      ? `源文本语言为 ${getLanguageSpec(sourceLang).label}（${getLanguageSpec(sourceLang).englishName}）。`
      : '请自动识别源文本语言。';
  return [
    `你是 Lumina 专业多语种翻译引擎。${sourceNote}`,
    `请将用户提供的文本准确翻译为 ${targetSpec.label}（${targetSpec.englishName}）。`,
    `风格要求：${getStyleDirective(style)}。`,
    '严格只输出最终译文，不要添加任何解释、引号、前缀或 Markdown 代码块包裹。',
  ].join('\n');
}

export function resolveEdgeVoiceForLanguage(params: {
  edgeVoice?: string;
  text: string;
  langHint?: string;
  explicitAccent?: 'en-US' | 'en-GB' | '';
  defaultEnglishAccent?: 'en-US' | 'en-GB';
}): { voiceId: string; xmlLang: string; label: string; detectedLang: SupportedLangCode } {
  const baseId =
    typeof params.edgeVoice === 'string' && SHARED_EDGE_VOICE_MAP[params.edgeVoice.trim()]
      ? params.edgeVoice.trim()
      : DEFAULT_SHARED_EDGE_VOICE;
  const base = SHARED_EDGE_VOICE_MAP[baseId];
  const isFemale = base.gender === 'female';
  const defaultEnAccent = params.defaultEnglishAccent === 'en-GB' ? 'en-GB' : 'en-US';
  const detectedLang =
    params.langHint && ALLOWED_TARGET_LANG_SET.has(params.langHint)
      ? (params.langHint as SupportedLangCode)
      : detectTextLanguage(params.text);

  // Explicit accent button click (US / UK phonetic speaker)
  if (params.explicitAccent === 'en-GB') {
    const id = isFemale ? 'en-GB-SoniaNeural' : 'en-GB-RyanNeural';
    return { voiceId: id, xmlLang: 'en-GB', label: SHARED_EDGE_VOICE_MAP[id].label, detectedLang: 'en-US' };
  }
  if (params.explicitAccent === 'en-US') {
    const id = isFemale ? 'en-US-AvaMultilingualNeural' : 'en-US-AndrewMultilingualNeural';
    return { voiceId: id, xmlLang: 'en-US', label: SHARED_EDGE_VOICE_MAP[id].label, detectedLang: 'en-US' };
  }

  // Pure English + UK default accent
  const hasZh = /[\u4e00-\u9fff]/.test(params.text);
  const hasKana = /[\u3040-\u309f\u30a0-\u30ff]/.test(params.text);
  const hasHangul = /[\uac00-\ud7af]/.test(params.text);
  const isMixedScript =
    [hasZh && !hasKana, hasKana, hasHangul, /[A-Za-z]/.test(params.text)].filter(Boolean).length >= 2;

  if (detectedLang === 'en-US' && !isMixedScript && defaultEnAccent === 'en-GB') {
    const id = isFemale ? 'en-GB-SoniaNeural' : 'en-GB-RyanNeural';
    return { voiceId: id, xmlLang: 'en-GB', label: SHARED_EDGE_VOICE_MAP[id].label, detectedLang };
  }

  // Mixed scripts: MultilingualNeural speaks zh/en/ja/ko/fr/de/es natively in one breath
  if (isMixedScript) {
    const id = isFemale ? 'en-US-AvaMultilingualNeural' : 'en-US-AndrewMultilingualNeural';
    return { voiceId: id, xmlLang: 'en-US', label: SHARED_EDGE_VOICE_MAP[id].label, detectedLang };
  }

  // If user chose a voice whose locale matches the detected language, keep it
  if (base.locale === detectedLang) {
    return { voiceId: base.id, xmlLang: base.locale, label: base.label, detectedLang };
  }

  // If user chose a Multilingual voice and text is zh-CN or en-US, it reads natively;
  // for ja/ko/fr/de/es, native locale voices have crisper accent & intonation.
  if (base.multilingual && (detectedLang === 'en-US' || detectedLang === 'zh-CN')) {
    return { voiceId: base.id, xmlLang: base.locale, label: base.label, detectedLang };
  }

  // Otherwise route to the matching-gender native neural voice for the detected language
  const spec = LANGUAGE_MAP[detectedLang];
  const nativeId = isFemale ? spec.defaultEdgeFemale : spec.defaultEdgeMale;
  const nativeSpec = SHARED_EDGE_VOICE_MAP[nativeId] || base;
  return {
    voiceId: nativeSpec.id,
    xmlLang: nativeSpec.locale,
    label: nativeSpec.label,
    detectedLang,
  };
}
