import { useCallback, useEffect, useRef, useState } from 'react';
import { EDGE_TTS_VOICES, type ExtensionConfig, type ServerCapabilities } from '../types';
import { decodeBase64ToBytes } from '../lib/zipVerify';
import { segmentMixedBilingualText } from '../lib/bilingualTts';
import { getCachedTtsAudio, putCachedTtsAudio } from '../shared/db/luminaDb';

const MAX_CLIENT_AUDIO_CACHE = 30;

interface UseTtsPlayerOptions {
  config: ExtensionConfig;
  capabilities: ServerCapabilities | null;
}

export function useTtsPlayer({ config, capabilities }: UseTtsPlayerOptions) {
  // Audio playback + bounded true-LRU client-side audio cache (<5ms replay, zero leak)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const utterancesRef = useRef<SpeechSynthesisUtterance[]>([]);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const ttsSeqRef = useRef<number>(0);
  const ttsDoneResolverRef = useRef<(() => void) | null>(null);
  const clientAudioCache = useRef<Map<string, { objectUrl: string; engine: string }>>(new Map());
  const [speakingRole, setSpeakingRole] = useState<'source' | 'target' | null>(null);
  const speakingRoleRef = useRef<'source' | 'target' | null>(null);
  const [loadingAudioRole, setLoadingAudioRole] = useState<'source' | 'target' | null>(null);
  const [speakingAccent, setSpeakingAccent] = useState<'en-US' | 'en-GB' | null>(null);
  const speakingAccentRef = useRef<'en-US' | 'en-GB' | null>(null);
  const [loadingAccent, setLoadingAccent] = useState<'en-US' | 'en-GB' | null>(null);
  const [speakingHistoryKey, setSpeakingHistoryKey] = useState<string | null>(null);
  const speakingHistoryKeyRef = useRef<string | null>(null);
  const [auditioningLang, setAuditioningLang] = useState<'en-us' | 'en-gb' | 'zh' | 'mix' | null>(null);
  const auditioningLangRef = useRef<'en-us' | 'en-gb' | 'zh' | 'mix' | null>(null);
  const [ttsEngineLabel, setTtsEngineLabel] = useState('微软语音 · Ava');

  useEffect(() => {
    speakingRoleRef.current = speakingRole;
  }, [speakingRole]);

  useEffect(() => {
    speakingAccentRef.current = speakingAccent;
  }, [speakingAccent]);

  useEffect(() => {
    speakingHistoryKeyRef.current = speakingHistoryKey;
  }, [speakingHistoryKey]);

  useEffect(() => {
    auditioningLangRef.current = auditioningLang;
  }, [auditioningLang]);

  // Warm up browser speech synthesis voices once (prevents Chrome cold-start empty voice list)
  useEffect(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.getVoices();
      } catch {
        // ignore
      }
    }
  }, []);

  // Revoke all cached Blob ObjectURLs cleanly on unmount
  useEffect(() => {
    const cache = clientAudioCache.current;
    return () => {
      for (const entry of cache.values()) {
        try {
          URL.revokeObjectURL(entry.objectUrl);
        } catch {
          // ignore
        }
      }
      cache.clear();
    };
  }, []);

  // Derive default TTS engine label locally from cached capabilities + config
  useEffect(() => {
    if (config.ttsEngine === 'edge-tts') {
      const matchedEdge = EDGE_TTS_VOICES.find((v) => v.id === config.edgeVoice);
      const shortName = matchedEdge ? matchedEdge.label.split('·')[0].trim() : 'Ava';
      setTtsEngineLabel(`微软语音 · ${shortName}`);
      return;
    }
    setTtsEngineLabel(
      config.ttsEngine === 'gemini-tts'
        ? capabilities && !capabilities.geminiTtsReady
          ? '系统自带语音（未配置 Gemini-TTS）'
          : `Gemini-TTS · ${config.geminiTtsModel}`
        : capabilities && !capabilities.googleCloudTts
          ? '系统自带语音（未配置 GCP TTS）'
          : 'Google Cloud TTS',
    );
  }, [capabilities, config.edgeVoice, config.ttsEngine, config.geminiTtsModel]);

  const stopAudio = useCallback(() => {
    ttsSeqRef.current += 1;
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current = null;
    }
    utterancesRef.current = [];
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    speakingRoleRef.current = null;
    speakingAccentRef.current = null;
    speakingHistoryKeyRef.current = null;
    auditioningLangRef.current = null;
    setSpeakingRole(null);
    setLoadingAudioRole(null);
    setSpeakingAccent(null);
    setLoadingAccent(null);
    setSpeakingHistoryKey(null);
    setAuditioningLang(null);
    if (ttsDoneResolverRef.current) {
      const resolve = ttsDoneResolverRef.current;
      ttsDoneResolverRef.current = null;
      resolve();
    }
  }, []);

  useEffect(() => {
    return () => {
      ttsAbortRef.current?.abort();
      stopAudio();
    };
  }, [stopAudio]);

  const playTtsAudio = useCallback(
    async (
      text: string,
      lang: string,
      opts: {
        role?: 'source' | 'target';
        accentRole?: 'en-US' | 'en-GB';
        historyKey?: string;
        auditionLang?: 'en-us' | 'en-gb' | 'zh' | 'mix';
        awaitEnd?: boolean;
        speakingRate?: number;
      },
    ) => {
      if (!text.trim()) return;

      if (opts.role && speakingRoleRef.current === opts.role) {
        stopAudio();
        return;
      }
      if (opts.accentRole && speakingAccentRef.current === opts.accentRole) {
        stopAudio();
        return;
      }
      const isStudyReplayKey = Boolean(
        opts.historyKey?.startsWith('study-') ||
          opts.historyKey?.startsWith('ear-') ||
          opts.historyKey?.startsWith('vocab-loop-'),
      );
      if (opts.historyKey && !isStudyReplayKey && speakingHistoryKeyRef.current === opts.historyKey) {
        stopAudio();
        return;
      }
      if (opts.auditionLang && auditioningLangRef.current === opts.auditionLang) {
        stopAudio();
        return;
      }

      stopAudio();
      const seq = ttsSeqRef.current;
      const controller = new AbortController();
      ttsAbortRef.current = controller;

      const isExplicitAccent =
        Boolean(opts.accentRole) ||
        opts.auditionLang === 'en-us' ||
        opts.auditionLang === 'en-gb' ||
        Boolean(opts.historyKey?.startsWith('explain-accent-')) ||
        Boolean(opts.historyKey?.startsWith('vocab-word-')) ||
        Boolean(opts.historyKey?.startsWith('vocab-uk-')) ||
        Boolean(opts.historyKey?.startsWith('study-us-')) ||
        Boolean(opts.historyKey?.startsWith('study-uk-')) ||
        Boolean(opts.historyKey?.startsWith('ear-')) ||
        lang === 'en-GB' ||
        lang === 'en-US';
      const resolvedAccent: 'en-US' | 'en-GB' =
        isExplicitAccent && (lang === 'en-GB' || lang === 'en-US')
          ? (lang as 'en-US' | 'en-GB')
          : config.englishAccent;
      const effectiveRate =
        typeof opts.speakingRate === 'number' && Number.isFinite(opts.speakingRate)
          ? Math.min(1.5, Math.max(0.7, opts.speakingRate))
          : config.speakingRate;
      const normalizedInputLang = String(lang || '').trim();
      const requestLang = isExplicitAccent
        ? resolvedAccent
        : normalizedInputLang.startsWith('zh')
          ? 'zh-CN'
          : normalizedInputLang && normalizedInputLang !== 'auto'
            ? normalizedInputLang
            : '';
      const isNonZhEnLang = Boolean(
        requestLang && !requestLang.toLowerCase().startsWith('zh') && !requestLang.toLowerCase().startsWith('en'),
      );
      const cacheKey =
        config.ttsEngine === 'edge-tts'
          ? `edge-tts|${config.edgeVoice}|${requestLang}|${resolvedAccent}|${effectiveRate}|${text}`
          : `${config.ttsEngine}|${config.ttsEngine === 'gemini-tts' ? config.geminiTtsModel : 'chirp3'}|${config.voicePersona}|${requestLang}|${resolvedAccent}|${effectiveRate}|${config.ttsStylePrompt.trim()}|${text}`;

      if (opts.role) setLoadingAudioRole(opts.role);
      if (opts.accentRole) setLoadingAccent(opts.accentRole);
      if (opts.historyKey) {
        speakingHistoryKeyRef.current = opts.historyKey;
        setSpeakingHistoryKey(opts.historyKey);
      }
      if (opts.auditionLang) {
        auditioningLangRef.current = opts.auditionLang;
        setAuditioningLang(opts.auditionLang);
      }

      const speakWithBrowserFallback = (label: string) => {
        if (seq !== ttsSeqRef.current) return;
        if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
          stopAudio();
          return;
        }
        window.speechSynthesis.cancel();
        const voices = window.speechSynthesis.getVoices();
        const pickBrowserVoice = (targetLocale: string) => {
          const lowerLocale = targetLocale.toLowerCase();
          const prefix = lowerLocale.split('-')[0] || 'en';
          const qualityRe = /natural|enhanced|google|samantha|daniel|serena|kate|alex|ting-ting|tingting|mei-jia|xiaoxiao|yunxi|kyoko|otoya|nanami|yuna|sunhi|thomas|denise|anna|katja|elena|monica/i;
          const exactQuality = voices.find((v) => v.lang.toLowerCase() === lowerLocale && qualityRe.test(v.name));
          if (exactQuality) return exactQuality;
          const exact = voices.find((v) => v.lang.toLowerCase() === lowerLocale);
          if (exact) return exact;
          return (
            voices.find((v) => v.lang.toLowerCase().startsWith(prefix) && qualityRe.test(v.name)) ||
            voices.find((v) => v.lang.toLowerCase().startsWith(prefix))
          );
        };

        const segments = isExplicitAccent
          ? [{ lang: resolvedAccent, text, pauseAfterMs: 0 }]
          : isNonZhEnLang
            ? [{ lang: requestLang, text, pauseAfterMs: 0 }]
            : segmentMixedBilingualText(text, {
                zhVoiceIsChirp3: false,
                bilingualMix: true,
              }).map((seg) => ({
                ...seg,
                lang:
                  seg.lang === 'zh-CN'
                    ? 'zh-CN'
                    : requestLang && !requestLang.startsWith('en') && !requestLang.startsWith('zh')
                      ? requestLang
                      : resolvedAccent,
              }));
        const queue =
          segments.length > 0
            ? segments
            : [{ lang: requestLang || resolvedAccent, text, pauseAfterMs: 0 }];

        setTtsEngineLabel(
          isExplicitAccent
            ? `${label} (${resolvedAccent === 'en-GB' ? '英音' : '美音'})`
            : queue.length > 1
              ? `${label}·中/${resolvedAccent === 'en-GB' ? '英' : '美'}`
              : label,
        );
        if (opts.role) {
          setLoadingAudioRole(null);
          speakingRoleRef.current = opts.role;
          setSpeakingRole(opts.role);
        }
        if (opts.accentRole) {
          setLoadingAccent(null);
          speakingAccentRef.current = opts.accentRole;
          setSpeakingAccent(opts.accentRole);
        }

        const prevResolver = ttsDoneResolverRef.current;
        const playbackDone = opts.awaitEnd
          ? new Promise<void>((resolve) => {
              ttsDoneResolverRef.current = () => {
                prevResolver?.();
                resolve();
              };
            })
          : null;

        const retained: SpeechSynthesisUtterance[] = [];
        queue.forEach((seg, idx) => {
          const utterance = new SpeechSynthesisUtterance(seg.text);
          utterance.lang = seg.lang;
          utterance.rate = Math.min(1.5, Math.max(0.7, effectiveRate));
          const preferredVoice = pickBrowserVoice(seg.lang);
          if (preferredVoice) utterance.voice = preferredVoice;
          if (idx === queue.length - 1) {
            utterance.onend = () => {
              if (seq === ttsSeqRef.current) stopAudio();
            };
          }
          utterance.onerror = () => {
            if (seq === ttsSeqRef.current) stopAudio();
          };
          retained.push(utterance);
          window.speechSynthesis.speak(utterance);
        });
        utterancesRef.current = retained;
        return playbackDone;
      };

      try {
        // Bounded true-LRU lookup (promote accessed key to most-recently-used)
        const cache = clientAudioCache.current;
        let entry = cache.get(cacheKey);
        if (entry) {
          cache.delete(cacheKey);
          cache.set(cacheKey, entry);
        } else {
          const res = await fetch('/api/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              text,
              lang: requestLang,
              englishAccent: resolvedAccent,
              ttsEngine: config.ttsEngine,
              edgeVoice: config.edgeVoice,
              geminiTtsModel: config.geminiTtsModel,
              ttsStylePrompt: config.ttsStylePrompt,
              voicePersona: config.voicePersona,
              speakingRate: effectiveRate,
            }),
          });
          if (seq !== ttsSeqRef.current) return;
          const data = await res.json();
          if (seq !== ttsSeqRef.current) return;
          if (!res.ok || !data.audioContent) {
            if (res.status === 429 || data.fallbackToBrowserSpeech) {
              const fbDone = speakWithBrowserFallback(
                data.quotaExceeded ? '系统语音（预览免费额度已满）' : '系统语音',
              );
              if (fbDone) await fbDone;
              return;
            }
            throw new Error(data.error || '语音合成失败');
          }
          const accentTag = resolvedAccent === 'en-GB' ? ' (英音)' : ' (美音)';
          const safeMime = data.mimeType === 'audio/mp3' ? 'audio/mpeg' : data.mimeType || 'audio/mpeg';
          const audioBlob = new Blob([decodeBase64ToBytes(data.audioContent)], { type: safeMime });
          const objectUrl = URL.createObjectURL(audioBlob);
          const edgeShortVoice =
            typeof data.model === 'string' && data.model
              ? data.model.replace(/^(en-US|zh-CN|en-GB|ja-JP|ko-KR|fr-FR|de-DE|es-ES)-|MultilingualNeural$|Neural$/g, '')
              : 'Ava';
          entry = {
            objectUrl,
            engine:
              data.engine === 'edge-tts'
                ? `微软语音 · ${edgeShortVoice}${isExplicitAccent ? accentTag : ''}`
                : data.engine === 'google-cloud-tts'
                  ? data.bilingualStitched
                    ? `Google Cloud TTS · ${config.voicePersona} (中/${resolvedAccent === 'en-GB' ? '英' : '美'})`
                    : `Google Cloud TTS · ${config.voicePersona}${isExplicitAccent ? accentTag : ''}`
                  : data.engine === 'gemini-tts'
                    ? `Gemini-TTS (${data.model || config.geminiTtsModel}) · ${config.voicePersona}${isExplicitAccent ? accentTag : ''}`
                    : 'Gemini-TTS',
          };
          cache.set(cacheKey, entry);
          if (cache.size > MAX_CLIENT_AUDIO_CACHE) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey) {
              const evicted = cache.get(oldestKey);
              cache.delete(oldestKey);
              if (evicted) {
                try {
                  URL.revokeObjectURL(evicted.objectUrl);
                } catch {
                  // ignore
                }
              }
            }
          }
        }

        if (seq !== ttsSeqRef.current) return;
        setTtsEngineLabel(entry.engine);
        const audio = new Audio(entry.objectUrl);
        audioRef.current = audio;

        if (opts.role) {
          setLoadingAudioRole(null);
          speakingRoleRef.current = opts.role;
          setSpeakingRole(opts.role);
        }
        if (opts.accentRole) {
          setLoadingAccent(null);
          speakingAccentRef.current = opts.accentRole;
          setSpeakingAccent(opts.accentRole);
        }

        const playbackDone = opts.awaitEnd
          ? new Promise<void>((resolve) => {
              ttsDoneResolverRef.current = resolve;
            })
          : null;

        audio.onended = () => {
          if (seq === ttsSeqRef.current) stopAudio();
        };
        audio.onerror = () => {
          if (seq !== ttsSeqRef.current) return;
          void speakWithBrowserFallback('系统语音');
        };
        await audio.play();
        if (playbackDone) await playbackDone;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (seq !== ttsSeqRef.current) return;
        const fbDone = speakWithBrowserFallback('系统语音');
        if (fbDone) await fbDone;
      }
    },
    [
      config.edgeVoice,
      config.englishAccent,
      config.geminiTtsModel,
      config.speakingRate,
      config.ttsEngine,
      config.ttsStylePrompt,
      config.voicePersona,
      stopAudio,
    ],
  );

  const handleSpeakHistory = useCallback(
    (text: string, lang: string, historyKey?: string) => {
      playTtsAudio(text, lang, { historyKey });
    },
    [playTtsAudio],
  );

  const handleSpeakVocab = useCallback(
    (text: string, lang: string, key?: string, speakingRate?: number) =>
      playTtsAudio(text, lang, {
        historyKey: key,
        awaitEnd: Boolean(key?.startsWith('vocab-loop-') || key?.startsWith('ear-')),
        speakingRate,
      }),
    [playTtsAudio],
  );

  const fetchTtsAudioBytes = useCallback(
    async (
      text: string,
      lang: 'en-US' | 'en-GB' | 'zh-CN',
      speakingRate = 1.0,
      signal?: AbortSignal,
    ): Promise<Uint8Array | null> => {
      const cleaned = text.trim();
      if (!cleaned) return null;
      const effectiveRate = Math.min(1.5, Math.max(0.7, Number(speakingRate) || 1.0));
      const resolvedAccent = lang === 'en-GB' ? 'en-GB' : lang === 'en-US' ? 'en-US' : config.englishAccent;
      const cacheKey = `web-ear|${config.ttsEngine}|${config.edgeVoice}|${config.voicePersona}|${lang}|${resolvedAccent}|${effectiveRate}|${cleaned}`;

      try {
        const cached = await getCachedTtsAudio(cacheKey);
        if (cached?.audioData) {
          const buf =
            cached.audioData instanceof ArrayBuffer
              ? new Uint8Array(cached.audioData)
              : cached.audioData instanceof Blob
                ? new Uint8Array(await cached.audioData.arrayBuffer())
                : null;
          if (buf && buf.byteLength > 0) return buf;
        }
      } catch {
        // ignore IDB read errors
      }

      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            text: cleaned,
            lang,
            englishAccent: resolvedAccent,
            ttsEngine: config.ttsEngine,
            edgeVoice: config.edgeVoice,
            geminiTtsModel: config.geminiTtsModel,
            ttsStylePrompt: config.ttsStylePrompt,
            voicePersona: config.voicePersona,
            speakingRate: effectiveRate,
          }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { audioContent?: string; mimeType?: string; engine?: string; model?: string };
        if (!data.audioContent) return null;
        const bytes = decodeBase64ToBytes(data.audioContent);
        if (bytes.byteLength === 0) return null;
        const copyBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        void putCachedTtsAudio({
          cacheKey,
          audioData: copyBuf,
          mimeType: data.mimeType === 'audio/mp3' ? 'audio/mpeg' : data.mimeType || 'audio/mpeg',
          engine: data.engine || config.ttsEngine,
          voice: data.model || config.edgeVoice || config.voicePersona,
          byteSize: copyBuf.byteLength,
        }).catch(() => {});
        return bytes;
      } catch {
        return null;
      }
    },
    [
      config.edgeVoice,
      config.englishAccent,
      config.geminiTtsModel,
      config.ttsEngine,
      config.ttsStylePrompt,
      config.voicePersona,
    ],
  );

  const handleAuditionVoice = useCallback(
    (langKey: 'en-us' | 'en-gb' | 'zh' | 'mix', text: string, lang: string) =>
      playTtsAudio(text, lang, { auditionLang: langKey }),
    [playTtsAudio],
  );

  return {
    speakingRole,
    speakingRoleRef,
    loadingAudioRole,
    speakingAccent,
    loadingAccent,
    speakingHistoryKey,
    auditioningLang,
    ttsEngineLabel,
    stopAudio,
    playTtsAudio,
    handleSpeakHistory,
    handleSpeakVocab,
    fetchTtsAudioBytes,
    handleAuditionVoice,
  };
}
