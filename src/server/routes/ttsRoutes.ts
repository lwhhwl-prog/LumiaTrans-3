/**
 * Lumina Translate — Modular TTS Synthesis Router
 * Supports Edge TTS (with circuit-breaker health tracking), Google Cloud Chirp 3 HD
 * (including bilingual WAV stitching), and Gemini TTS.
 */

import crypto from 'node:crypto';
import express from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  isMixedZhEnText,
  normalizeTextForSpeech,
  resolveUnifiedVoicePair,
  segmentMixedBilingualText,
  stitchLinear16WavSegments,
} from '../../lib/bilingualTts';
import {
  normalizeEdgeVoice,
  synthesizeWithEdgeTtsNode,
} from '../../lib/edgeTts';
import type { ServerProvider } from '../../lib/endpointGuard';
import { ALLOWED_TARGET_LANG_SET, detectTextLanguage } from '../../shared/languages/index';
import { fetchWithTimeout, providerCircuitBreaker } from '../providers/freeProviders';

const ALLOWED_TTS_ENGINES = new Set(['edge-tts', 'google-cloud-tts', 'gemini-tts']);

interface CachedTtsPayload {
  audioContent: string;
  mimeType: string;
  engine: string;
  voiceName: string;
  model?: string;
  bilingualStitched?: boolean;
  segmentCount?: number;
}

class TtsLruCache {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly map = new Map<string, { value: CachedTtsPayload; expiresAt: number }>();

  constructor(maxEntries: number, ttlMs: number) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

  get(key: string): CachedTtsPayload | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this.ttlMs > 0 && Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: CachedTtsPayload): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, {
      value,
      expiresAt: this.ttlMs > 0 ? Date.now() + this.ttlMs : 0,
    });
    if (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
    }
  }
}

const ttsCache = new TtsLruCache(50, 30 * 60 * 1000);
const inFlightTts = new Map<string, Promise<CachedTtsPayload>>();

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

function ensureWavBase64(base64Data: string, mimeType?: string): string {
  const raw = Buffer.from(base64Data, 'base64');
  // Gemini 3.8 TTS returns a complete RIFF/WAVE file; return untouched to avoid double-wrapping
  if (raw.length >= 12 && raw[0] === 0x52 && raw[1] === 0x49 && raw[2] === 0x46 && raw[3] === 0x46) {
    return base64Data;
  }
  const rateMatch = /rate=(\d+)/i.exec(String(mimeType || ''));
  const sampleRate = rateMatch ? Math.min(48000, Math.max(8000, Number(rateMatch[1]) || 24000)) : 24000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + raw.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(raw.length, 40);
  return Buffer.concat([header, raw]).toString('base64');
}

let cachedServerGcpToken: { accessToken: string; expiresAt: number; clientEmail: string } = {
  accessToken: '',
  expiresAt: 0,
  clientEmail: '',
};

function base64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function getServerGcpAccessToken(saJsonRaw: string): Promise<string | null> {
  try {
    const sa = JSON.parse(saJsonRaw) as { client_email?: string; private_key?: string };
    if (!sa?.client_email || !sa?.private_key) return null;

    if (
      cachedServerGcpToken.accessToken &&
      cachedServerGcpToken.clientEmail === sa.client_email &&
      Date.now() < cachedServerGcpToken.expiresAt - 60_000
    ) {
      return cachedServerGcpToken.accessToken;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claimSet = base64Url(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        aud: 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    );
    const unsigned = `${header}.${claimSet}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = base64Url(signer.sign(sa.private_key));
    const assertion = `${unsigned}.${signature}`;

    const tokenRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });

    if (!tokenRes.ok) return null;
    const tokenData = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
    if (!tokenData.access_token) return null;

    cachedServerGcpToken = {
      accessToken: tokenData.access_token,
      expiresAt: Date.now() + (Number(tokenData.expires_in) || 3600) * 1000,
      clientEmail: sa.client_email,
    };
    return cachedServerGcpToken.accessToken;
  } catch {
    return null;
  }
}

function mapCloudVoiceToGeminiVoice(cloudVoice: string): string {
  const v = cloudVoice.toLowerCase();
  if (v.includes('charon') || v.includes('studio-q') || v.includes('neural2-d') || v.includes('neural2-b')) {
    return 'Charon';
  }
  if (v.includes('fenrir') || v.includes('orus') || v.includes('wavenet-c') || v.includes('neural2-c')) {
    return 'Fenrir';
  }
  if (v.includes('puck')) {
    return 'Puck';
  }
  if (v.includes('zephyr') || v.includes('leda') || v.includes('despina')) {
    return 'Zephyr';
  }
  if (
    v.includes('kore') ||
    v.includes('aoede') ||
    v.includes('callirrhoe') ||
    v.includes('studio-o') ||
    v.includes('wavenet-a') ||
    v.includes('neural2-f')
  ) {
    return 'Kore';
  }
  return 'Kore';
}

export function createTtsRouter(deps: {
  sanitizeModelId: (provider: ServerProvider, raw: unknown, fallback: string) => string;
}): express.Router {
  const router = express.Router();

  router.post('/api/tts', async (req, res) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!rawText) {
        return res.status(400).json({ error: '朗读文本不能为空' });
      }
      const text = rawText.slice(0, 1200);
      const normalizedText = normalizeTextForSpeech(text);
      const mixedText = isMixedZhEnText(normalizedText);
      const detected7Lang = detectTextLanguage(normalizedText);
      const langHint =
        typeof req.body?.lang === 'string' && ALLOWED_TARGET_LANG_SET.has(req.body.lang)
          ? req.body.lang
          : undefined;
      const effectiveLang = langHint || detected7Lang;
      const isEnglishLang = effectiveLang === 'en-US' || effectiveLang === 'en-GB';
      const defaultEnglishAccent: 'en-US' | 'en-GB' = req.body?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
      const requestedAccent: 'en-US' | 'en-GB' | '' =
        req.body?.lang === 'en-GB' ? 'en-GB' : req.body?.lang === 'en-US' ? 'en-US' : '';
      const effectiveEnglishAccent: 'en-US' | 'en-GB' = requestedAccent || defaultEnglishAccent;
      const ttsEngine = ALLOWED_TTS_ENGINES.has(String(req.body?.ttsEngine))
        ? (String(req.body.ttsEngine) as 'edge-tts' | 'google-cloud-tts' | 'gemini-tts')
        : 'edge-tts';
      const edgeVoice = normalizeEdgeVoice(req.body?.edgeVoice);
      const geminiTtsModel = deps
        .sanitizeModelId('gemini', req.body?.geminiTtsModel, 'gemini-3.8-flash-lite-tts')
        .replace(/:medium$/, '');
      const ttsStylePrompt =
        typeof req.body?.ttsStylePrompt === 'string' ? req.body.ttsStylePrompt.trim().slice(0, 200) : '';
      const voicePair = resolveUnifiedVoicePair(
        req.body?.voicePersona || req.body?.voiceName || req.body?.voiceZh || req.body?.voiceEn || 'Kore',
      );
      const speakingRate = Math.min(1.5, Math.max(0.7, Number(req.body?.speakingRate) || 1.0));

      const cacheKey =
        ttsEngine === 'edge-tts'
          ? `edge-tts|${edgeVoice}|${langHint || ''}|${requestedAccent}|${defaultEnglishAccent}|${speakingRate}|${normalizedText}`
          : `${ttsEngine}|${ttsEngine === 'gemini-tts' ? geminiTtsModel : 'chirp3'}|${voicePair.persona}|${effectiveLang}|${effectiveEnglishAccent}|${speakingRate}|${ttsStylePrompt}|${normalizedText}`;
      const cached = ttsCache.get(cacheKey);
      if (cached) {
        return res.json({ ...cached, cached: true });
      }

      const existingTts = inFlightTts.get(cacheKey);
      if (existingTts) {
        const payload = await existingTts;
        return res.json({ ...payload, cached: true });
      }

      const saJsonEnv = process.env.GOOGLE_CLOUD_TTS_SERVICE_ACCOUNT_JSON?.trim();
      const cloudKey = process.env.GOOGLE_CLOUD_TTS_API_KEY?.trim();

      if (ttsEngine === 'google-cloud-tts' && !saJsonEnv && !cloudKey) {
        return res.json({
          fallbackToBrowserSpeech: true,
          engine: 'system-tts',
          voiceName: '系统自带语音',
          englishAccent: effectiveEnglishAccent,
          reason: '未配置 Google Cloud TTS 凭据，已自动降级为系统自带语音',
        });
      }

      if (ttsEngine === 'gemini-tts' && !process.env.GEMINI_API_KEY) {
        return res.json({
          fallbackToBrowserSpeech: true,
          engine: 'system-tts',
          voiceName: '系统自带语音',
          englishAccent: effectiveEnglishAccent,
          reason: '未配置 Gemini API Key，已自动降级为系统自带语音',
        });
      }

      const task = (async (): Promise<CachedTtsPayload> => {
        if (ttsEngine === 'edge-tts') {
          const edgeStart = Date.now();
          try {
            const synthesized = await synthesizeWithEdgeTtsNode({
              text: normalizedText,
              edgeVoice,
              langHint,
              explicitAccent: requestedAccent,
              defaultEnglishAccent,
              speakingRate,
            });
            providerCircuitBreaker.recordSuccess('edge-tts', Date.now() - edgeStart);
            const payload: CachedTtsPayload = {
              audioContent: synthesized.audioBase64,
              mimeType: synthesized.mimeType,
              engine: 'edge-tts',
              model: synthesized.voiceId,
              voiceName: `微软神经语音 · ${synthesized.voiceLabel}`,
            };
            ttsCache.set(cacheKey, payload);
            return payload;
          } catch (edgeErr) {
            providerCircuitBreaker.recordFailure('edge-tts', edgeErr);
            throw edgeErr;
          }
        }

        if (ttsEngine === 'google-cloud-tts' && (saJsonEnv || cloudKey)) {
          const gcpEndpoint = 'https://texttospeech.googleapis.com/v1/text:synthesize';
          const gcpHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
          let ready = false;

          if (saJsonEnv) {
            const bearer = await getServerGcpAccessToken(saJsonEnv);
            if (bearer) {
              gcpHeaders.Authorization = `Bearer ${bearer}`;
              ready = true;
            }
          }
          if (!ready && cloudKey) {
            gcpHeaders['x-goog-api-key'] = cloudKey;
            ready = true;
          }

          if (ready) {
            const synthesizeOneGcp = async (segText: string, segLang: string, encoding: 'MP3' | 'LINEAR16') => {
              const isZhSeg = segLang === 'zh-CN';
              const isEnSeg = segLang === 'en-US' || segLang === 'en-GB';
              const useBritish = isEnSeg && (segLang === 'en-GB' || effectiveEnglishAccent === 'en-GB');
              const languageCode = isZhSeg
                ? 'cmn-CN'
                : isEnSeg
                  ? useBritish
                    ? 'en-GB'
                    : 'en-US'
                  : segLang;
              const segVoice = isZhSeg
                ? voicePair.zhVoice
                : isEnSeg
                  ? useBritish
                    ? voicePair.enGbVoice
                    : voicePair.enUsVoice
                  : `${languageCode}-Chirp3-HD-${voicePair.persona}`;
              const audioConfig =
                encoding === 'LINEAR16'
                  ? { audioEncoding: 'LINEAR16', sampleRateHertz: 24000, speakingRate }
                  : { audioEncoding: 'MP3', speakingRate };
              const upstream = await fetchWithTimeout(gcpEndpoint, {
                method: 'POST',
                headers: gcpHeaders,
                body: JSON.stringify({
                  input: { text: segText },
                  voice: { languageCode, name: segVoice },
                  audioConfig,
                }),
              });
              if (!upstream.ok) return null;
              const data = (await upstream.json()) as { audioContent?: string };
              return data.audioContent || null;
            };

            const segments = segmentMixedBilingualText(normalizedText, {
              zhVoiceIsChirp3: effectiveEnglishAccent !== 'en-GB',
              bilingualMix: true,
            });

            if (mixedText && (effectiveLang === 'zh-CN' || isEnglishLang) && segments.length > 1) {
              const audioParts = await Promise.all(
                segments.map(async (seg) => {
                  const b64 = await synthesizeOneGcp(seg.text, seg.lang, 'LINEAR16');
                  return b64 ? { wavBytes: new Uint8Array(Buffer.from(b64, 'base64')), pauseAfterMs: seg.pauseAfterMs } : null;
                }),
              );
              if (audioParts.every((p) => p !== null)) {
                const stitched = stitchLinear16WavSegments(
                  audioParts as Array<{ wavBytes: Uint8Array; pauseAfterMs: number }>,
                );
                const payload: CachedTtsPayload = {
                  audioContent: Buffer.from(stitched).toString('base64'),
                  mimeType: 'audio/wav',
                  engine: 'google-cloud-tts',
                  voiceName: `Chirp 3: HD · ${voicePair.persona} (中/${effectiveEnglishAccent === 'en-GB' ? '英' : '美'})`,
                  bilingualStitched: true,
                  segmentCount: segments.length,
                };
                ttsCache.set(cacheKey, payload);
                return payload;
              }
            }

            const singleAudio = await synthesizeOneGcp(normalizedText, effectiveLang, 'MP3');
            if (singleAudio) {
              const langBadge = isEnglishLang
                ? effectiveEnglishAccent === 'en-GB'
                  ? ' (英音)'
                  : ' (美音)'
                : effectiveLang === 'zh-CN'
                  ? ''
                  : ` (${effectiveLang})`;
              const payload: CachedTtsPayload = {
                audioContent: singleAudio,
                mimeType: 'audio/mp3',
                engine: 'google-cloud-tts',
                voiceName: `Chirp 3: HD · ${voicePair.persona}${langBadge}`,
              };
              ttsCache.set(cacheKey, payload);
              return payload;
            }
          }
        }

        if (!process.env.GEMINI_API_KEY) {
          throw Object.assign(new Error('未配置云端语音凭据，已降级为系统语音。'), { statusCode: 503 });
        }

        const targetModel = ttsEngine === 'gemini-tts' ? geminiTtsModel : 'gemini-3.8-flash-lite-tts';
        const isGemini38 = /^gemini-3\.8-/i.test(targetModel);
        const geminiVoice = voicePair.persona || mapCloudVoiceToGeminiVoice(voicePair.persona);
        const basePaceCue =
          speakingRate >= 1.15
            ? 'Crisp, brisk, clear studio pronunciation'
            : speakingRate <= 0.9
              ? 'Calm, measured, crystal-clear studio pronunciation'
              : 'Natural, refined, articulate studio voice';
        const NATIVE_LANG_CUE: Record<string, string> = {
          'ja-JP': 'Authentic natural Tokyo Japanese pronunciation (ja-JP)',
          'ko-KR': 'Authentic natural Seoul Korean pronunciation (ko-KR)',
          'fr-FR': 'Authentic natural Parisian French pronunciation (fr-FR)',
          'de-DE': 'Authentic natural Standard German pronunciation (de-DE)',
          'es-ES': 'Authentic natural Spanish pronunciation (es-ES)',
        };
        const isMixedZhEnOnly = mixedText && (effectiveLang === 'zh-CN' || isEnglishLang);
        const accentCue =
          isEnglishLang || isMixedZhEnOnly
            ? effectiveEnglishAccent === 'en-GB'
              ? 'Authentic Received Pronunciation British English accent (en-GB)'
              : 'Authentic General American English accent (en-US)'
            : NATIVE_LANG_CUE[effectiveLang] || '';
        const paceCue = [
          ttsStylePrompt || basePaceCue,
          accentCue,
          isMixedZhEnOnly
            ? `Fluent bilingual Mandarin Chinese and native ${effectiveEnglishAccent === 'en-GB' ? 'British' : 'American'} English speaker: pronounce Chinese smoothly in standard Mandarin and English words with authentic native ${effectiveEnglishAccent === 'en-GB' ? 'British' : 'American'} English accent, transitioning seamlessly between languages without awkward pauses.`
            : '',
        ]
          .filter(Boolean)
          .join('. ');

        const partPayload = isGemini38
          ? {
              text: normalizedText,
              speechMetadata: {
                style: paceCue,
              },
            }
          : {
              text:
                effectiveEnglishAccent === 'en-GB' && (isEnglishLang || isMixedZhEnOnly)
                  ? `Pronounce English words clearly with a British English accent: ${normalizedText}`
                  : requestedAccent === 'en-US'
                    ? `Pronounce clearly with an American English accent: ${normalizedText}`
                    : NATIVE_LANG_CUE[effectiveLang]
                      ? `Pronounce naturally in ${effectiveLang}: ${normalizedText}`
                      : ttsStylePrompt
                        ? `Say in a ${ttsStylePrompt} tone: ${normalizedText}`
                        : normalizedText,
            };

        const response = await ttsAi.models.generateContent({
          model: targetModel,
          contents: [
            {
              role: 'user',
              parts: [partPayload],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: geminiVoice },
              },
            },
          },
        });

        const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        const base64Audio = inlineData?.data;
        if (!base64Audio) {
          throw Object.assign(new Error('Gemini-TTS 未返回音频流，请重试。'), { statusCode: 502 });
        }

        const wavBase64 = ensureWavBase64(base64Audio, inlineData?.mimeType);
        const payload: CachedTtsPayload = {
          audioContent: wavBase64,
          mimeType: 'audio/wav',
          engine: 'gemini-tts',
          model: targetModel,
          voiceName: `${targetModel} · ${geminiVoice}${requestedAccent === 'en-GB' ? ' (UK)' : requestedAccent === 'en-US' ? ' (US)' : ''}`,
        };
        ttsCache.set(cacheKey, payload);
        return payload;
      })();

      inFlightTts.set(cacheKey, task);
      try {
        const payload = await task;
        return res.json({ ...payload, cached: false });
      } finally {
        inFlightTts.delete(cacheKey);
      }
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : '语音合成失败';
      const isQuotaExceeded = /429|RESOURCE_EXHAUSTED|quota/i.test(rawMessage);
      if (isQuotaExceeded) {
        return res.status(429).json({
          fallbackToBrowserSpeech: true,
          quotaExceeded: true,
          error:
            '网页预览免费语音额度（10次/日）已用完，已自动切换为浏览器本地语音。导出 Chrome 插件后填入自己的 Gemini 或 Google Cloud TTS 密钥即可无限制朗读。',
        });
      }
      if (String(req.body?.ttsEngine || 'edge-tts') === 'edge-tts') {
        return res.json({
          fallbackToBrowserSpeech: true,
          engine: 'system-tts',
          voiceName: '系统自带语音',
          reason: '微软免费语音暂时不可用，已自动降级为系统自带语音',
        });
      }
      return res.status(500).json({
        fallbackToBrowserSpeech: true,
        error: '云端语音合成暂时不可用，已切换为浏览器本地语音。',
      });
    }
  });

  return router;
}
