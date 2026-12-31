import express from 'express';
import { getEcdictDb } from '../../lib/ecdictDb';
import { resolveSafeServerEndpoint, type ServerProvider } from '../../lib/endpointGuard';
import { callBingTranslate, callGoogleFreeTranslate } from '../providers/freeProviders';
import {
  analyzeOfflineEtymology,
  buildEtymologyFromSqlite,
  extractLookupEnglishPhraseServer,
  extractLookupEnglishWordServer,
  isWordEtymologyEligibleServer,
  sanitizeEtymologyPayload,
  type WordEtymologyPayload,
} from '../services/etymologyService';
import {
  ALLOWED_PROVIDERS,
  detectLanguageCode,
  extractJsonObjectFromLlm,
  pickAvailableServerLlm,
  runLlmRawCompletion,
  sanitizeDeepSeekThinking,
  sanitizeModelId,
  sanitizeQwenThinking,
} from '../services/llmService';
import {
  buildDictBadgeInfo,
  callFreeDictionaryExplain,
  explainCache,
  fetchDualPhonetics,
  fetchWordEtymology,
  inFlightExplain,
  normalizeDictWord,
  wordEtymologyCache,
  wordPhoneticCache,
  type DeepExplainPayload,
} from '../services/wordLookupService';

export function createInsightRouter(): express.Router {
  const router = express.Router();
  const ecdictDb = new Proxy({} as ReturnType<typeof getEcdictDb>, {
    get(_target, prop) {
      const inst = getEcdictDb();
      const val = (inst as unknown as Record<PropertyKey, unknown>)[prop];
      return typeof val === 'function' ? val.bind(inst) : val;
    },
  });

  // Word insights: dual phonetics, offline/AI etymology, dictionary badges, and bilingual example sentence
  router.post('/api/word-insights', async (req, res) => {
    try {
      const rawWord = typeof req.body?.word === 'string' ? req.body.word : '';
      let lookupWord = extractLookupEnglishWordServer(rawWord);
      if (!lookupWord) {
        const phraseCandidate = extractLookupEnglishPhraseServer(rawWord);
        if (phraseCandidate && ecdictDb.getBaseWord(phraseCandidate)) {
          lookupWord = phraseCandidate;
        }
      }
      if (!lookupWord) {
        return res.json({
          word: rawWord.trim(),
          phoneticUk: '',
          phoneticUs: '',
          etymology: null,
          etymologyEligible: false,
          cached: false,
          dictInfo: null,
        });
      }

      const includeEtymology = req.body?.includeEtymology === true;
      const requestedProvider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      const etymologyEligible = isWordEtymologyEligibleServer(lookupWord);

      // 1. Local SQLite ECDICT hit FIRST (0ms offline, supports lemmatization via exchange + morphology)
      const resolved = ecdictDb.resolveWordOrLemma(lookupWord);
      const localRec = resolved.record;
      const canonicalWord = resolved.canonicalWord || lookupWord.toLowerCase();
      const key = canonicalWord.toLowerCase();

      const hasLocalPhonetics = Boolean(localRec && (localRec.phoneticUs || localRec.phoneticUk));
      const localEtymology =
        localRec && etymologyEligible
          ? buildEtymologyFromSqlite(
              canonicalWord,
              localRec.etymologySummary,
              localRec.etymologyMnemonic,
              localRec.cognates,
            )
          : null;

      const wasPhoneticCached = hasLocalPhonetics || Boolean(wordPhoneticCache.get(key));

      const buildFallbackExample = (
        word: string,
        posStr?: string,
        transStr?: string,
      ): { en: string; zh: string } => {
        const cleanGloss = (transStr || '')
          .split(/\n/)[0]
          .replace(/^[a-zA-Z./]+\s+/, '')
          .split(/[;；,，]/)[0]
          .trim()
          .slice(0, 24);
        const posLower = `${posStr || ''} ${transStr || ''}`.toLowerCase();
        if (/\b(v|vt|vi)\b|\bv\./.test(posLower)) {
          return {
            en: `They tried to ${word} the issue carefully before making a decision.`,
            zh: cleanGloss
              ? `在做决定之前，他们尝试认真地「${cleanGloss}」这个问题。`
              : `在做决定之前，他们尝试认真处理「${word}」相关的问题。`,
          };
        }
        if (/\b(adj|a)\b|\badj\.|\ba\./.test(posLower)) {
          return {
            en: `This approach proved to be remarkably ${word} in practice.`,
            zh: cleanGloss
              ? `这种方法在实践中证明非常「${cleanGloss}」。`
              : `这种方法在实践中表现出明显的「${word}」特征。`,
          };
        }
        if (/\badv\b|\badv\./.test(posLower)) {
          return {
            en: `She explained the concept ${word} during the seminar.`,
            zh: cleanGloss
              ? `她在研讨会上「${cleanGloss}」地阐释了这个概念。`
              : `她在研讨会上以「${word}」的方式阐释了这个概念。`,
          };
        }
        return {
          en: `Understanding the role of ${word} is essential in this context.`,
          zh: cleanGloss
            ? `在这个语境下，理解「${cleanGloss}」的作用非常关键。`
            : `在这个语境下，理解「${word}」的作用非常关键。`,
        };
      };

      const hasLocalExample = Boolean(localRec?.examples?.[0]?.en);

      // Always prefer local SQLite phonetics/etymology (0 network + 0 AI tokens); fetch remotely only for gaps.
      const [phonetics, etymology] = await Promise.all([
        hasLocalPhonetics && hasLocalExample
          ? Promise.resolve({
              phoneticUk: localRec!.phoneticUk || localRec!.phonetic || '',
              phoneticUs: localRec!.phoneticUs || localRec!.phonetic || '',
              quickTranslation: localRec!.translation.replace(/\n+/g, '；'),
              exampleSentence: localRec!.examples![0].en,
              exampleSentenceZh: localRec!.examples![0].zh || '',
            })
          : fetchDualPhonetics(canonicalWord).then((remote) => ({
              phoneticUk: remote.phoneticUk || localRec?.phoneticUk || localRec?.phonetic || '',
              phoneticUs: remote.phoneticUs || localRec?.phoneticUs || localRec?.phonetic || '',
              quickTranslation: localRec?.translation?.replace(/\n+/g, '；') || remote.quickTranslation || '',
              exampleSentence: localRec?.examples?.[0]?.en || remote.exampleSentence || '',
              exampleSentenceZh: localRec?.examples?.[0]?.zh || remote.exampleSentenceZh || '',
            })),
        etymologyEligible
          ? localEtymology
            ? Promise.resolve(localEtymology)
            : includeEtymology
              ? fetchWordEtymology({
                  word: canonicalWord,
                  requestedProvider,
                  model: req.body?.model,
                  endpoint: req.body?.endpoint,
                })
              : Promise.resolve(wordEtymologyCache.get(key) || analyzeOfflineEtymology(canonicalWord))
          : Promise.resolve(null),
      ]);

      const resolvedEtymology =
        etymology && etymology.hasEtymology
          ? etymology
          : etymologyEligible
            ? analyzeOfflineEtymology(canonicalWord)
            : null;

      let finalExampleEn = phonetics.exampleSentence || localRec?.examples?.[0]?.en || '';
      let finalExampleZh = phonetics.exampleSentenceZh || localRec?.examples?.[0]?.zh || '';
      if (finalExampleEn && !finalExampleZh) {
        try {
          finalExampleZh = (await callBingTranslate(finalExampleEn, 'zh-CN')).trim();
        } catch {
          try {
            finalExampleZh = (await callGoogleFreeTranslate(finalExampleEn, 'zh-CN')).trim();
          } catch {
            finalExampleZh = '';
          }
        }
      }
      if (!finalExampleEn) {
        const fb = buildFallbackExample(canonicalWord, localRec?.pos, localRec?.translation || phonetics.quickTranslation);
        finalExampleEn = fb.en;
        finalExampleZh = fb.zh;
      }

      // 2. Automatic write-back to local SQLite base dictionary whenever remote lookup fills new fields
      if (
        !hasLocalPhonetics ||
        (!hasLocalExample && Boolean(phonetics.exampleSentence)) ||
        (resolvedEtymology && resolvedEtymology.hasEtymology && !localRec?.etymologySummary && !localRec?.etymologyMnemonic)
      ) {
        if (
          phonetics.phoneticUs ||
          phonetics.phoneticUk ||
          phonetics.quickTranslation ||
          (resolvedEtymology && resolvedEtymology.hasEtymology)
        ) {
          try {
            ecdictDb.upsertBaseWord({
              word: canonicalWord,
              phoneticUk: phonetics.phoneticUk || undefined,
              phoneticUs: phonetics.phoneticUs || undefined,
              translation: localRec?.translation || phonetics.quickTranslation || undefined,
              etymologySummary: resolvedEtymology?.summary || undefined,
              etymologyMnemonic: resolvedEtymology?.mnemonic || undefined,
              cognates: resolvedEtymology?.cognates?.length ? resolvedEtymology.cognates : undefined,
              examples: phonetics.exampleSentence
                ? [{ en: phonetics.exampleSentence, zh: phonetics.exampleSentenceZh || '' }]
                : undefined,
              source: localRec ? localRec.source : 'popover-lookup',
            });
          } catch {
            // non-fatal cache write-back
          }
        }
      }

      const builtDictInfo = buildDictBadgeInfo(lookupWord, Boolean(localRec));
      const dictInfo =
        builtDictInfo ||
        (phonetics.quickTranslation
          ? {
              canonicalWord,
              matchedViaLemma: false,
              pos: '',
              tag: '',
              cefr: '',
              bnc: 0,
              frq: 0,
              collins: 0,
              oxford: 0,
              exchange: '',
              definition: '',
              translation: phonetics.quickTranslation.replace(/；/g, '\n'),
              collocations: [],
              examSenses: [],
              confusables: [],
              usageNote: '',
              inBooks: [],
              fromLocalSqlite: false,
            }
          : null);

      return res.json({
        word: canonicalWord,
        phoneticUk: phonetics.phoneticUk,
        phoneticUs: phonetics.phoneticUs,
        quickTranslation: phonetics.quickTranslation || localRec?.translation?.replace(/\n+/g, '；') || '',
        exampleSentence: finalExampleEn,
        exampleSentenceZh: finalExampleZh,
        cefr: localRec?.cefr || dictInfo?.cefr || '',
        collocations: localRec?.collocations || dictInfo?.collocations || [],
        examSenses: localRec?.examSenses || dictInfo?.examSenses || [],
        confusables: localRec?.confusables || dictInfo?.confusables || [],
        usageNote: localRec?.usageNote || dictInfo?.usageNote || '',
        etymology: resolvedEtymology,
        etymologyEligible,
        cached: wasPhoneticCached,
        dictInfo,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '词源与音标获取失败';
      return res.status(500).json({ error: message });
    }
  });

  router.post('/api/vocab-enrich', async (req, res) => {
    try {
      const cjkRe = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;
      let rawWord = typeof req.body?.word === 'string' ? req.body.word.trim().slice(0, 80) : '';
      let existingTrans =
        typeof req.body?.translation === 'string'
          ? req.body.translation.trim()
          : typeof req.body?.existingTranslation === 'string'
            ? req.body.existingTranslation.trim()
            : '';
      if (!rawWord) {
        return res.status(400).json({ error: '缺少词条文本' });
      }
      // English Vocabulary Book rule: if word is Chinese and translation is English, normalize/swap
      if (cjkRe.test(rawWord) && existingTrans && !cjkRe.test(existingTrans) && /[a-zA-Z]/.test(existingTrans)) {
        const tmp = rawWord;
        rawWord = existingTrans.replace(/^[\s"'`“”‘’.,!?;:()[\]{}<>]+|[\s"'`“”‘’.,!?;:()[\]{}<>]+$/g, '').trim();
        existingTrans = tmp;
      }

      const existingUs = typeof req.body?.phoneticUs === 'string' ? req.body.phoneticUs.trim() : '';
      const existingUk = typeof req.body?.phoneticUk === 'string' ? req.body.phoneticUk.trim() : '';
      const existingEtym = typeof req.body?.etymologySummary === 'string' ? req.body.etymologySummary.trim() : '';
      const existingMnemonic = typeof req.body?.etymologyMnemonic === 'string' ? req.body.etymologyMnemonic.trim() : '';
      let existingContext =
        typeof req.body?.contextSentence === 'string'
          ? req.body.contextSentence.trim()
          : typeof req.body?.existingContext === 'string'
            ? req.body.existingContext.trim()
            : '';
      let existingContextZh =
        typeof req.body?.contextSentenceZh === 'string'
          ? req.body.contextSentenceZh.trim()
          : typeof req.body?.existingContextZh === 'string'
            ? req.body.existingContextZh.trim()
            : '';

      if (existingContext && cjkRe.test(existingContext)) {
        if (!existingContextZh) existingContextZh = existingContext;
        existingContext = '';
      }

      const requestedProvider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'bing') as ServerProvider;
      const isEnglishTerm = !cjkRe.test(rawWord) && /[a-zA-Z]/.test(rawWord);
      const lookupWord = extractLookupEnglishWordServer(rawWord);
      const needsDict =
        isEnglishTerm &&
        (!existingUs ||
          !existingUk ||
          !existingTrans ||
          existingTrans.toLowerCase() === rawWord.toLowerCase() ||
          !existingContext ||
          !existingContextZh);
      const needsEtym = Boolean(lookupWord) && isWordEtymologyEligibleServer(lookupWord) && (!existingEtym || !existingMnemonic);

      const [dictMeta, etymology] = await Promise.all([
        needsDict
          ? fetchDualPhonetics(rawWord)
          : Promise.resolve({
              phoneticUk: '',
              phoneticUs: '',
              quickTranslation: '',
              exampleSentence: '',
              exampleSentenceZh: '',
            }),
        needsEtym && lookupWord
          ? fetchWordEtymology({ word: lookupWord, requestedProvider })
          : Promise.resolve(null),
      ]);

      const translateFreeSafe = async (txt: string, target: 'zh-CN' | 'en-US'): Promise<string> => {
        if (!txt.trim()) return '';
        try {
          return (await callBingTranslate(txt, target)).trim();
        } catch {
          try {
            return (await callGoogleFreeTranslate(txt, target)).trim();
          } catch {
            return '';
          }
        }
      };

      let translation = existingTrans && existingTrans.toLowerCase() !== rawWord.toLowerCase() ? existingTrans : '';
      if (!translation && dictMeta.quickTranslation) {
        translation = dictMeta.quickTranslation;
      }
      if (!translation && isEnglishTerm) {
        translation = await translateFreeSafe(rawWord, 'zh-CN');
      }

      // Paired English-first + Chinese-second example sentences
      let contextSentence = existingContext;
      let contextSentenceZh = existingContextZh;
      if (!contextSentence && dictMeta.exampleSentence) {
        contextSentence = dictMeta.exampleSentence;
        if (dictMeta.exampleSentenceZh) {
          contextSentenceZh = dictMeta.exampleSentenceZh;
        }
      }
      if (contextSentence && !contextSentenceZh) {
        contextSentenceZh = await translateFreeSafe(contextSentence, 'zh-CN');
      } else if (!contextSentence && contextSentenceZh) {
        contextSentence = await translateFreeSafe(contextSentenceZh, 'en-US');
      }

      let etymologySummary = existingEtym;
      let etymologyMnemonic = existingMnemonic;
      if (etymology) {
        if (!etymologySummary && Array.isArray(etymology.parts) && etymology.parts.length > 0) {
          etymologySummary = etymology.parts
            .map((p) => (p.meaning ? `${p.part}(${p.meaning})` : p.part))
            .join(' + ')
            .slice(0, 220);
        }
        if (!etymologySummary && etymology.summary) {
          etymologySummary = etymology.summary.slice(0, 220);
        }
        if (!etymologyMnemonic && etymology.mnemonic) {
          etymologyMnemonic = etymology.mnemonic.slice(0, 220);
        }
      }

      // Also sync enriched fields back into local SQLite ECDICT base table so offline lookups benefit
      try {
        const normWord = normalizeDictWord(rawWord);
        if (normWord && /^[a-z][a-z'\s-]{1,60}$/i.test(normWord)) {
          ecdictDb.upsertBaseWord({
            word: normWord,
            translation: translation || existingTrans,
            phoneticUs: existingUs || dictMeta.phoneticUs || '',
            phoneticUk: existingUk || dictMeta.phoneticUk || '',
            etymologySummary,
            etymologyMnemonic,
            examples: contextSentence ? [{ en: contextSentence, zh: contextSentenceZh || '' }] : [],
            source: 'enriched-cache',
          });
        }
      } catch {
        // non-fatal cache sync
      }

      return res.json({
        word: rawWord,
        translation: translation || existingTrans,
        phoneticUs: existingUs || dictMeta.phoneticUs || '',
        phoneticUk: existingUk || dictMeta.phoneticUk || '',
        etymologySummary,
        etymologyMnemonic,
        contextSentence,
        contextSentenceZh,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '词条补全失败';
      return res.status(500).json({ error: message });
    }
  });

  // Contextual deep explanation + opposite-pane aligned span extraction for bilingual document reading
  router.post('/api/explain', async (req, res) => {
    try {
      const selectedText = typeof req.body?.selectedText === 'string' ? req.body.selectedText.trim().slice(0, 400) : '';
      if (!selectedText) {
        return res.status(400).json({ error: '请先划选需要深度解析的词句' });
      }
      const side = req.body?.side === 'source' ? 'source' : 'target';
      const sentenceText = typeof req.body?.sentenceText === 'string' ? req.body.sentenceText.trim().slice(0, 1200) : '';
      const pairedSentenceText =
        typeof req.body?.pairedSentenceText === 'string' ? req.body.pairedSentenceText.trim().slice(0, 1200) : '';
      const includeEtymology = req.body?.includeEtymology === true;
      const standaloneWord = req.body?.standaloneWord === true;

      const requestedProvider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      // Contextual deep explanation prefers an LLM strictly in deepseek -> gemini -> qwen priority order
      const provider = pickAvailableServerLlm(requestedProvider);

      if (!provider) {
        const freeResult = await callFreeDictionaryExplain({ selectedText, side, pairedSentenceText });
        const lookupWord =
          extractLookupEnglishWordServer(selectedText) ||
          extractLookupEnglishWordServer(freeResult.alignedSpan) ||
          extractLookupEnglishWordServer(freeResult.speakText);
        const etymologyEligible = isWordEtymologyEligibleServer(lookupWord);
        const phonetics = lookupWord ? await fetchDualPhonetics(lookupWord) : { phoneticUk: '', phoneticUs: '' };
        const etymology =
          lookupWord && etymologyEligible
            ? includeEtymology
              ? analyzeOfflineEtymology(lookupWord)
              : wordEtymologyCache.get(lookupWord.toLowerCase()) || null
            : null;
        const dictInfo = lookupWord ? buildDictBadgeInfo(lookupWord) : null;
        return res.json({
          ...freeResult,
          phoneticUk: phonetics.phoneticUk,
          phoneticUs: phonetics.phoneticUs,
          lookupWord: dictInfo?.canonicalWord || lookupWord || '',
          etymologyEligible,
          etymology,
          dictInfo,
          cached: false,
        });
      }

      const sanitizedModel =
        provider === 'gemini'
          ? sanitizeModelId('gemini', provider === requestedProvider ? req.body?.model : undefined, 'gemini-3.1-flash-lite')
          : provider === 'deepseek'
            ? sanitizeModelId('deepseek', provider === requestedProvider ? req.body?.model : undefined, 'deepseek-flash')
            : sanitizeModelId('qwen', provider === requestedProvider ? req.body?.model : undefined, 'qwen3.8-flash');
      const deepseekThinking = sanitizeDeepSeekThinking(req.body?.deepseekThinking);
      const qwenThinking = sanitizeQwenThinking(req.body?.qwenThinking);

      const baseKey = `${provider}|${sanitizedModel}|${side}|${standaloneWord ? '1' : '0'}|${selectedText}|${sentenceText}|${pairedSentenceText}`;
      const cacheKey = `${baseKey}|etym:${includeEtymology ? '1' : '0'}`;
      const cached = explainCache.get(cacheKey) || (!includeEtymology ? explainCache.get(`${baseKey}|etym:1`) : undefined);
      if (cached) {
        const liveDictInfo = cached.lookupWord ? buildDictBadgeInfo(cached.lookupWord) : null;
        return res.json({ ...cached, dictInfo: liveDictInfo, cached: true });
      }
      const existing = inFlightExplain.get(cacheKey);
      if (existing) {
        const result = await existing;
        return res.json({ ...result, cached: true });
      }

      const endpointCheck =
        provider === 'gemini'
          ? null
          : resolveSafeServerEndpoint(
              provider,
              provider === requestedProvider ? req.body?.endpoint : undefined,
            );
      if (endpointCheck && !endpointCheck.ok) {
        return res.status(400).json({ error: endpointCheck.error });
      }

      const task = (async (): Promise<DeepExplainPayload> => {
        const preLookupWord = extractLookupEnglishWordServer(selectedText);
        // Kick off free dual phonetics in parallel if user directly selected a single English word (0 tokens)
        const prePhoneticPromise = preLookupWord ? fetchDualPhonetics(preLookupWord) : null;

        // STRICT ZERO-TOKEN GUARD: Only include etymology schema instructions when includeEtymology === true
        const etymologyFieldLine = includeEtymology
          ? '  "etymology": {"hasEtymology": true, "summary": "如 sub- + stant + -ial", "parts": [{"part":"sub-","kind":"prefix","meaning":"在下面"},{"part":"stant","kind":"root","meaning":"站立"},{"part":"-ial","kind":"suffix","meaning":"形容词后缀"}], "mnemonic": "1句凝练词根记忆法(<=45字)", "cognates": [{"word":"substance","gloss":"实质"},{"word":"constant","gloss":"恒定的"}]},（仅当目标英文为单个有构词规律的词时填写；短语/极简基础词请将 hasEtymology 设为 false 并留空数组，cognates 最多3个且不含原词）'
          : '';

        const systemContent = standaloneWord
          ? [
              '你是一位资深双语词汇与语言学精讲专家。用户点击了一个英文同根词，希望快速查看该词的核心释义、用法辨析与例句。',
              '请严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：',
              '{',
              '  "word": "该英文单词",',
              '  "alignedSpan": "最贴切的1-3字中文核心义",',
              '  "phonetic": "该词的 IPA 音标，例如 /ˈsʌb.stəns/",',
              '  "partOfSpeech": "词性标签，例如 n. 名词 / adj. 形容词",',
              '  "contextualMeaning": "该词最核心与高频的中文释义（1-2句，清晰凝练）",',
              '  "nuance": "高频搭配、语域或与同根词之间的语义区别（1-2句）",',
              '  "examples": [{"en": "简洁地道的英文例句", "zh": "对应中文译文"}],',
              ...(etymologyFieldLine ? [etymologyFieldLine] : []),
              '  "speakText": "该英文单词"',
              '}',
            ].join('\n')
          : [
              '你是一位资深双语语言学与翻译精讲专家。用户正在左右双语对照阅读文档，并在其中一栏划选了一个词或短语。',
              '请结合当前句子与对面栏对应的句子，给出精准、深刻、实用的语境精讲，并严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：',
              '{',
              '  "word": "划选的词或短语",',
              '  "alignedSpan": "必须是从对面栏对应句子(pairedSentence)中原样截取的最精确对应词或短语子串（保持大小写与原文完全一致，用于精确高亮；若实在找不到可留空）",',
              '  "phonetic": "音标或拼音（优先给出英文对应词的 IPA 音标，例如 /ɪˈfem.ər.əl/）",',
              '  "partOfSpeech": "词性及领域标签，例如 n. 名词 · 计算机架构 / adj. 形容词",',
              '  "contextualMeaning": "结合当前上下文的详细中文释义，点明为什么此处这样翻译或表达（2-3句，清晰凝练）",',
              '  "nuance": "细微语义辨析、地道搭配或词源/语域提示（1-2句）",',
              '  "examples": [{"en": "简洁地道的英文例句", "zh": "对应中文译文"}],',
              ...(etymologyFieldLine ? [etymologyFieldLine] : []),
              '  "speakText": "最适合朗读学习的短语（若划选为中文且有对应英文 alignedSpan，给出英文；否则给出划选内容）"',
              '}',
            ].join('\n');

        const userContent = standaloneWord
          ? JSON.stringify({ word: selectedText, contextHint: sentenceText ? sentenceText.slice(0, 240) : '' })
          : JSON.stringify({
              selectedText,
              selectedSide: side === 'target' ? '译文栏（右侧）' : '原文栏（左侧）',
              currentSentence: sentenceText,
              pairedSentence: pairedSentenceText,
            });

        let completion: { text: string; usedModel: string };
        try {
          completion = await runLlmRawCompletion({
            provider,
            model: sanitizedModel,
            endpointUrl: endpointCheck?.url || '',
            systemContent,
            userContent,
            deepseekThinking,
            qwenThinking,
            targetLang: 'zh-CN',
          });
        } catch {
          const freeResult = await callFreeDictionaryExplain({ selectedText, side, pairedSentenceText });
          const fallbackWord =
            preLookupWord ||
            extractLookupEnglishWordServer(freeResult.alignedSpan) ||
            extractLookupEnglishWordServer(freeResult.speakText);
          const fallbackEligible = isWordEtymologyEligibleServer(fallbackWord);
          const fallbackPhonetics = fallbackWord
            ? prePhoneticPromise && preLookupWord === fallbackWord
              ? await prePhoneticPromise
              : await fetchDualPhonetics(fallbackWord)
            : { phoneticUk: '', phoneticUs: '' };
          const fallbackEtym =
            fallbackWord && fallbackEligible
              ? includeEtymology
                ? analyzeOfflineEtymology(fallbackWord)
                : wordEtymologyCache.get(fallbackWord.toLowerCase()) || null
              : null;
          return {
            ...freeResult,
            phoneticUk: fallbackPhonetics.phoneticUk,
            phoneticUs: fallbackPhonetics.phoneticUs,
            lookupWord: fallbackWord || '',
            etymologyEligible: fallbackEligible,
            etymology: fallbackEtym,
          };
        }

        const parsed = extractJsonObjectFromLlm(completion.text) || {};
        const alignedSpan = typeof parsed.alignedSpan === 'string' ? parsed.alignedSpan.trim() : '';
        const speakText =
          typeof parsed.speakText === 'string' && parsed.speakText.trim()
            ? parsed.speakText.trim()
            : alignedSpan || selectedText;
        const rawExamples = Array.isArray(parsed.examples) ? parsed.examples : [];
        const examples = rawExamples
          .slice(0, 2)
          .map((ex: unknown) => {
            const o = ex && typeof ex === 'object' ? (ex as { en?: unknown; zh?: unknown }) : {};
            return {
              en: typeof o.en === 'string' ? o.en.trim() : '',
              zh: typeof o.zh === 'string' ? o.zh.trim() : '',
            };
          })
          .filter((ex) => ex.en || ex.zh);

        const lookupWord =
          preLookupWord ||
          extractLookupEnglishWordServer(alignedSpan) ||
          extractLookupEnglishWordServer(speakText);
        const etymologyEligible = isWordEtymologyEligibleServer(lookupWord);
        const phonetics = lookupWord
          ? prePhoneticPromise && preLookupWord === lookupWord
            ? await prePhoneticPromise
            : await fetchDualPhonetics(lookupWord)
          : { phoneticUk: '', phoneticUs: '' };

        let etymology: WordEtymologyPayload | null = null;
        if (lookupWord && etymologyEligible) {
          if (includeEtymology && parsed.etymology && typeof parsed.etymology === 'object') {
            etymology = sanitizeEtymologyPayload(parsed.etymology, lookupWord, 'ai');
            wordEtymologyCache.set(lookupWord.toLowerCase(), etymology);
          } else {
            // Return cached etymology if already computed earlier (0 extra tokens), otherwise null
            etymology = wordEtymologyCache.get(lookupWord.toLowerCase()) || null;
          }
        }

        const payload: DeepExplainPayload = {
          word: typeof parsed.word === 'string' && parsed.word.trim() ? parsed.word.trim() : selectedText,
          alignedSpan,
          phonetic: typeof parsed.phonetic === 'string' ? parsed.phonetic.trim() : '',
          phoneticUk: phonetics.phoneticUk,
          phoneticUs: phonetics.phoneticUs,
          lookupWord: lookupWord || '',
          etymologyEligible,
          etymology,
          partOfSpeech: typeof parsed.partOfSpeech === 'string' ? parsed.partOfSpeech.trim() : '',
          contextualMeaning:
            typeof parsed.contextualMeaning === 'string' && parsed.contextualMeaning.trim()
              ? parsed.contextualMeaning.trim()
              : completion.text.slice(0, 360),
          nuance: typeof parsed.nuance === 'string' ? parsed.nuance.trim() : '',
          examples,
          speakText,
          speakLang: detectLanguageCode(speakText),
          provider,
          model: completion.usedModel,
        };
        // Automatically cache newly explained English word metadata back into local SQLite base dictionary
        if (lookupWord) {
          try {
            const resolved = ecdictDb.resolveWordOrLemma(lookupWord);
            const canonical = resolved.canonicalWord || lookupWord.toLowerCase();
            ecdictDb.upsertBaseWord({
              word: canonical,
              phoneticUk: phonetics.phoneticUk || undefined,
              phoneticUs: phonetics.phoneticUs || undefined,
              pos: payload.partOfSpeech ? payload.partOfSpeech.split(/\s+/)[0] : undefined,
              translation: payload.alignedSpan && /[\u4e00-\u9fff]/.test(payload.alignedSpan) ? payload.alignedSpan : undefined,
              etymologySummary: etymology?.summary || undefined,
              etymologyMnemonic: etymology?.mnemonic || undefined,
              cognates: etymology?.cognates?.length ? etymology.cognates : undefined,
              examples: examples.length > 0 ? examples.slice(0, 2) : undefined,
              source: resolved.record ? resolved.record.source : 'reader-explain',
            });
          } catch {
            // non-fatal cache write-back
          }
        }
        explainCache.set(cacheKey, payload);
        return payload;
      })();

      inFlightExplain.set(cacheKey, task);
      try {
        const result = await task;
        const liveDictInfo = result.lookupWord ? buildDictBadgeInfo(result.lookupWord) : null;
        return res.json({ ...result, dictInfo: liveDictInfo, cached: false });
      } finally {
        inFlightExplain.delete(cacheKey);
      }
    } catch (error) {
      const statusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error && typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;
      const message = error instanceof Error ? error.message : '深度解析失败';
      return res.status(statusCode).json({ error: message });
    }
  });

  return router;
}
