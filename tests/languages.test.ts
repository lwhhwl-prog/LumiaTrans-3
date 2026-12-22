import { describe, it, expect } from 'vitest';
import {
  SUPPORTED_LANGUAGES,
  SHARED_EDGE_TTS_VOICES,
  detectTextLanguage,
  resolveTranslationDirection,
  getLanguageSpec,
  buildTranslationSystemInstruction,
  resolveEdgeVoiceForLanguage,
} from '../src/shared/languages/index';

describe('7-language registry, auto-detection, and Edge TTS routing', () => {
  it('registers all 7 languages and 16 Edge neural voices', () => {
    expect(SUPPORTED_LANGUAGES.map((l) => l.code)).toEqual([
      'zh-CN',
      'en-US',
      'ja-JP',
      'ko-KR',
      'fr-FR',
      'de-DE',
      'es-ES',
    ]);
    expect(SHARED_EDGE_TTS_VOICES.length).toBe(16);
  });

  it('detects zh, en, ja, ko, fr, de, es accurately', () => {
    expect(detectTextLanguage('深度学习正在改变自然语言处理的方式。')).toBe('zh-CN');
    expect(detectTextLanguage('Machine learning transforms how software understands human language.')).toBe('en-US');
    expect(detectTextLanguage('これは日本語の自然な文章です。とても読みやすいですね。')).toBe('ja-JP');
    expect(detectTextLanguage('안녕하세요, 오늘 날씨가 정말 좋습니다.')).toBe('ko-KR');
    expect(detectTextLanguage('Bonjour, je voudrais une tasse de café, merci beaucoup.')).toBe('fr-FR');
    expect(detectTextLanguage('Guten Morgen, wir entwickeln eine moderne Übersetzungsplattform für Sprache.')).toBe('de-DE');
    expect(detectTextLanguage('Hola, ¿cómo estás? El aprendizaje automático es muy interesante en España.')).toBe('es-ES');
  });

  it('maps provider language codes consistently across Bing, Google, Youdao, and Qwen-MT', () => {
    const ja = getLanguageSpec('ja-JP');
    expect(ja.bingCode).toBe('ja');
    expect(ja.googleCode).toBe('ja');
    expect(ja.youdaoCode).toBe('ja');
    expect(ja.qwenMtName).toBe('Japanese');

    const zh = getLanguageSpec('zh-CN');
    expect(zh.bingCode).toBe('zh-Hans');
    expect(zh.googleCode).toBe('zh-CN');
    expect(zh.youdaoCode).toBe('zh-CHS');
    expect(zh.qwenMtName).toBe('Chinese');
  });

  it('resolves translation direction automatically when source matches target', () => {
    const zhToZh = resolveTranslationDirection({ text: '你好世界', targetLang: 'zh-CN', sourceLang: 'auto' });
    expect(zhToZh.sourceLang).toBe('zh-CN');
    expect(zhToZh.targetLang).toBe('en-US');

    const jaToZh = resolveTranslationDirection({ text: 'おはようございます', targetLang: 'zh-CN', sourceLang: 'auto' });
    expect(jaToZh.sourceLang).toBe('ja-JP');
    expect(jaToZh.targetLang).toBe('zh-CN');

    const explicitSource = resolveTranslationDirection({ text: 'hello', targetLang: 'fr-FR', sourceLang: 'en-US' });
    expect(explicitSource.sourceLang).toBe('en-US');
    expect(explicitSource.targetLang).toBe('fr-FR');
  });

  it('builds system instructions mentioning the resolved target language', () => {
    const prompt = buildTranslationSystemInstruction('ja-JP', 'academic', 'en-US');
    expect(prompt).toContain('Japanese');
    expect(prompt).toContain('学术');
  });

  it('routes Edge TTS voices by detected language, gender preference, and explicit accent', () => {
    const jaFemale = resolveEdgeVoiceForLanguage({
      edgeVoice: 'en-US-AvaMultilingualNeural',
      text: 'これはテストです',
    });
    expect(jaFemale.voiceId).toBe('ja-JP-NanamiNeural');
    expect(jaFemale.xmlLang).toBe('ja-JP');

    const deMale = resolveEdgeVoiceForLanguage({
      edgeVoice: 'en-US-AndrewMultilingualNeural',
      text: 'Guten Tag, ich lerne Deutsch für die Universität.',
    });
    expect(deMale.voiceId).toBe('de-DE-ConradNeural');
    expect(deMale.xmlLang).toBe('de-DE');

    const ukExplicit = resolveEdgeVoiceForLanguage({
      edgeVoice: 'en-US-AvaMultilingualNeural',
      text: 'schedule',
      explicitAccent: 'en-GB',
    });
    expect(ukExplicit.voiceId).toBe('en-GB-SoniaNeural');
    expect(ukExplicit.xmlLang).toBe('en-GB');
  });
});
