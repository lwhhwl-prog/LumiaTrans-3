// Lumina Translate MV3 Worker Module — Edge TTS, Chirp 3 HD, Gemini TTS & Fallbacks

function extractLocaleFromVoice(voiceName, fallbackLocale) {
  const parts = String(voiceName || '').split('-');
  if (parts.length >= 2) return `${parts[0]}-${parts[1]}`;
  return fallbackLocale;
}

let cachedOAuthToken = {
  accessToken: '',
  expiresAt: 0,
  clientEmail: ''
};

function base64UrlEncodeBytes(bytes) {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeJson(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  return base64UrlEncodeBytes(bytes);
}

function pemToArrayBuffer(pem) {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getGoogleCloudAccessToken(serviceAccountJsonStr) {
  let sa;
  try {
    sa = JSON.parse(serviceAccountJsonStr);
  } catch {
    throw new Error('Google Cloud Service Account JSON 格式无效，请粘贴完整的 JSON 密钥内容。');
  }

  if (!sa?.client_email || !sa?.private_key) {
    throw new Error('Service Account JSON 缺少 client_email 或 private_key 字段。');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    cachedOAuthToken.accessToken &&
    cachedOAuthToken.clientEmail === sa.client_email &&
    Date.now() < cachedOAuthToken.expiresAt - 60_000
  ) {
    return cachedOAuthToken.accessToken;
  }

  const header = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claimSet = base64UrlEncodeJson({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/cloud-platform',
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600
  });
  const unsignedJwt = `${header}.${claimSet}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(unsignedJwt)
  );
  const assertion = `${unsignedJwt}.${base64UrlEncodeBytes(new Uint8Array(signatureBuffer))}`;

  const tokenRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => '');
    throw new Error(`Google OAuth2 鉴权失败 (${tokenRes.status})：${errText.slice(0, 140)}`);
  }

  const tokenData = await tokenRes.json();
  if (!tokenData.access_token) {
    throw new Error('Google OAuth2 未返回 access_token');
  }

  cachedOAuthToken = {
    accessToken: tokenData.access_token,
    expiresAt: Date.now() + (Number(tokenData.expires_in) || 3600) * 1000,
    clientEmail: sa.client_email
  };
  return cachedOAuthToken.accessToken;
}

const SHARED_CHIRP3_PERSONAS = new Set([
  'Kore', 'Aoede', 'Leda', 'Zephyr', 'Charon', 'Fenrir', 'Puck', 'Orus'
]);

function normalizeTextForSpeech(raw) {
  return String(raw || '')
    .replace(/[*_`~#]+/g, ' ')
    .replace(/[·•|｜]/g, '，')
    .replace(/\u3000/g, ' ')
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function isMixedZhEnText(text) {
  return /[\u4e00-\u9fff]/.test(text) && /[A-Za-z]/.test(text);
}

function extractChirp3Persona(voiceName) {
  const trimmed = String(voiceName || '').trim();
  if (SHARED_CHIRP3_PERSONAS.has(trimmed)) return trimmed;
  const m = /Chirp3-HD-([A-Za-z]+)$/.exec(trimmed);
  return m && SHARED_CHIRP3_PERSONAS.has(m[1]) ? m[1] : null;
}

function normalizeVoicePersona(raw, fallback = 'Kore') {
  if (typeof raw === 'string') {
    const persona = extractChirp3Persona(raw);
    if (persona) return persona;
  }
  return SHARED_CHIRP3_PERSONAS.has(fallback) ? fallback : 'Kore';
}

function resolveUnifiedVoicePair(rawPersona) {
  const persona = normalizeVoicePersona(rawPersona, 'Kore');
  return {
    persona,
    enVoice: `en-US-Chirp3-HD-${persona}`,
    enUsVoice: `en-US-Chirp3-HD-${persona}`,
    enGbVoice: `en-GB-Chirp3-HD-${persona}`,
    zhVoice: `cmn-CN-Chirp3-HD-${persona}`
  };
}

function computePauseAfterMs(text) {
  const trimmed = text.trim();
  if (/[。！？.!?]\s*$/.test(trimmed)) return 160;
  if (/[，、；,;：:]\s*$/.test(trimmed)) return 80;
  return 28;
}

function isSingleWordInlineEnglish(text) {
  const cleaned = text.replace(/^[.,!?;:()\s"'“”‘’]+|[.,!?;:()\s"'“”‘’]+$/g, '').trim();
  if (!cleaned) return true;
  if (/\s|-/.test(cleaned)) return false;
  const letters = (cleaned.match(/[A-Za-z]/g) || []).length;
  return letters > 0 && cleaned.length <= 12;
}

function segmentMixedBilingualText(rawText, options) {
  const text = normalizeTextForSpeech(rawText);
  if (!text) return [];
  const dominant = detectLanguageCode(text);
  if (!options.bilingualMix || !isMixedZhEnText(text)) {
    return [{ lang: dominant, text, pauseAfterMs: 0 }];
  }

  const rawTokens =
    text.match(
      /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+|[A-Za-z][A-Za-z0-9'’._:+/-]*|\d+(?:[.,:/-]\d+)*|[^\u4e00-\u9fff\u3000-\u303f\uff00-\uffefA-Za-z0-9]+/g
    ) || [text];

  const runs = rawTokens.map((tok) => {
    if (/[\u4e00-\u9fff]/.test(tok)) return { lang: 'zh-CN', text: tok };
    if (/[A-Za-z]/.test(tok)) return { lang: 'en-US', text: tok };
    if (/[\u3001-\u303f\uff01-\uff1f]/.test(tok)) return { lang: 'zh-CN', text: tok };
    return { lang: 'neutral', text: tok };
  });

  const resolved = [];
  for (let i = 0; i < runs.length; i++) {
    const cur = runs[i];
    if (cur.lang !== 'neutral') {
      resolved.push({ lang: cur.lang, text: cur.text });
      continue;
    }
    const prev = resolved[resolved.length - 1];
    let nextLang = null;
    for (let j = i + 1; j < runs.length; j++) {
      if (runs[j].lang !== 'neutral') {
        nextLang = runs[j].lang;
        break;
      }
    }
    if (prev && (/^[\s.,!?;:)\]}"'”’—–-]+$/.test(cur.text) || !nextLang)) {
      prev.text += cur.text;
    } else if (nextLang) {
      resolved.push({ lang: nextLang, text: cur.text });
    } else {
      resolved.push({ lang: dominant, text: cur.text });
    }
  }

  const mergeAdjacent = (items) => {
    const out = [];
    for (const item of items) {
      const last = out[out.length - 1];
      if (last && last.lang === item.lang) {
        const needsSpace =
          last.lang === 'en-US' &&
          /[A-Za-z0-9]$/.test(last.text) &&
          /^[A-Za-z0-9]/.test(item.text);
        last.text += (needsSpace ? ' ' : '') + item.text;
      } else {
        out.push({ lang: item.lang, text: item.text });
      }
    }
    return out;
  };

  let merged = mergeAdjacent(resolved);

  // Low-latency Chirp 3: HD folding: single inline English words inside Chinese (e.g. API, Chrome, DeepSeek)
  // stay in ONE fast cmn-CN-Chirp3-HD call; multi-word English phrases or Chinese inside English split & run in parallel.
  if (options.zhVoiceIsChirp3 && merged.length >= 2) {
    const folded = [];
    for (let i = 0; i < merged.length; i++) {
      const cur = merged[i];
      const prev = folded[folded.length - 1];
      const next = merged[i + 1];
      const adjacentToZh = prev?.lang === 'zh-CN' || next?.lang === 'zh-CN';
      if (
        cur.lang === 'en-US' &&
        adjacentToZh &&
        dominant === 'zh-CN' &&
        isSingleWordInlineEnglish(cur.text)
      ) {
        if (prev?.lang === 'zh-CN') {
          prev.text = `${prev.text.trimEnd()} ${cur.text.trim()} `;
        } else if (next?.lang === 'zh-CN') {
          next.text = `${cur.text.trim()} ${next.text.trimStart()}`;
        } else {
          folded.push({ ...cur });
        }
        continue;
      }
      folded.push({ ...cur });
    }
    merged = mergeAdjacent(folded);
  }

  let finalChunks = merged
    .map((c) => ({ lang: c.lang, text: c.text.trim() }))
    .filter((c) => c.text.length > 0 && /[\u4e00-\u9fffA-Za-z0-9]/.test(c.text));

  while (finalChunks.length > 8) {
    let minIdx = 1;
    for (let i = 1; i < finalChunks.length - 1; i++) {
      if (finalChunks[i].text.length < finalChunks[minIdx].text.length) {
        minIdx = i;
      }
    }
    finalChunks[minIdx - 1].text = `${finalChunks[minIdx - 1].text} ${finalChunks[minIdx].text}`;
    finalChunks.splice(minIdx, 1);
    finalChunks = mergeAdjacent(finalChunks);
  }

  return finalChunks.map((c, idx) => ({
    lang: c.lang,
    text: c.text,
    pauseAfterMs: idx === finalChunks.length - 1 ? 0 : computePauseAfterMs(c.text)
  }));
}

function base64ToUint8Array(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function parseWavPcm(wavBytes) {
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  let sampleRate = 24000;
  let dataOffset = 44;
  let dataLength = Math.max(0, wavBytes.byteLength - 44);

  if (
    wavBytes.byteLength >= 44 &&
    wavBytes[0] === 0x52 &&
    wavBytes[1] === 0x49 &&
    wavBytes[2] === 0x46 &&
    wavBytes[3] === 0x46
  ) {
    let offset = 12;
    while (offset + 8 <= wavBytes.byteLength) {
      const id = String.fromCharCode(wavBytes[offset], wavBytes[offset + 1], wavBytes[offset + 2], wavBytes[offset + 3]);
      const size = view.getUint32(offset + 4, true);
      if (id === 'fmt ' && offset + 24 <= wavBytes.byteLength) {
        sampleRate = view.getUint32(offset + 12, true) || 24000;
      } else if (id === 'data') {
        dataOffset = offset + 8;
        dataLength = Math.min(size, wavBytes.byteLength - dataOffset);
        break;
      }
      offset += 8 + size + (size % 2);
    }
  }

  const sampleCount = Math.floor(dataLength / 2);
  if (IS_LITTLE_ENDIAN && (wavBytes.byteOffset + dataOffset) % 2 === 0) {
    const view16 = new Int16Array(wavBytes.buffer, wavBytes.byteOffset + dataOffset, sampleCount);
    const samples = new Int16Array(sampleCount);
    samples.set(view16);
    return { sampleRate, samples };
  }
  const samples = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = view.getInt16(dataOffset + i * 2, true);
  }
  return { sampleRate, samples };
}

function trimAndFadePcm(samples, sampleRate) {
  const threshold = 180;
  const len = samples.length;
  let start = 0;
  while (start < len && Math.abs(samples[start]) < threshold) start++;
  let end = len - 1;
  while (end > start && Math.abs(samples[end]) < threshold) end--;

  if (start >= end) {
    return { pcm: samples.slice(0, Math.min(len, Math.floor(sampleRate * 0.05))), rms: 0 };
  }

  const leadPad = Math.floor(sampleRate * 0.01);
  const tailPad = Math.floor(sampleRate * 0.014);
  const sliced = samples.slice(Math.max(0, start - leadPad), Math.min(len, end + 1 + tailPad));

  let sumSq = 0;
  for (let i = 0; i < sliced.length; i++) sumSq += sliced[i] * sliced[i];
  const rms = sliced.length > 0 ? Math.sqrt(sumSq / sliced.length) : 0;

  const fadeSamples = Math.min(Math.floor(sampleRate * 0.006), Math.floor(sliced.length / 4));
  for (let i = 0; i < fadeSamples; i++) {
    const gain = i / fadeSamples;
    sliced[i] = Math.round(sliced[i] * gain);
    sliced[sliced.length - 1 - i] = Math.round(sliced[sliced.length - 1 - i] * gain);
  }
  return { pcm: sliced, rms };
}

function stitchLinear16WavSegments(segments) {
  if (segments.length === 0) return new Uint8Array(0);
  if (segments.length === 1) return segments[0].wavBytes;

  const parsed = segments.map((seg) => {
    const { sampleRate, samples } = parseWavPcm(seg.wavBytes);
    const { pcm, rms } = trimAndFadePcm(samples, sampleRate);
    return { sampleRate, pcm, rms, pauseAfterMs: seg.pauseAfterMs };
  });

  const sampleRate = parsed[0].sampleRate || 24000;
  const validRms = parsed.map((p) => p.rms).filter((r) => r > 300).sort((a, b) => a - b);
  const targetRms = validRms.length > 0 ? validRms[Math.floor(validRms.length / 2)] : 0;

  if (targetRms > 0) {
    for (const item of parsed) {
      if (item.rms > 300) {
        const gain = Math.min(1.35, Math.max(0.75, targetRms / item.rms));
        if (Math.abs(gain - 1) > 0.04) {
          for (let i = 0; i < item.pcm.length; i++) {
            const v = Math.round(item.pcm[i] * gain);
            item.pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
          }
        }
      }
    }
  }

  let totalSamples = 0;
  const pauseCounts = parsed.map((p, idx) =>
    idx === parsed.length - 1 ? 0 : Math.floor((sampleRate * p.pauseAfterMs) / 1000)
  );
  for (let i = 0; i < parsed.length; i++) {
    totalSamples += parsed[i].pcm.length + pauseCounts[i];
  }

  const dataByteLength = totalSamples * 2;
  const out = new Uint8Array(44 + dataByteLength);
  const view = new DataView(out.buffer);
  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let writeIdx = 44;
  for (let sIdx = 0; sIdx < parsed.length; sIdx++) {
    const pcm = parsed[sIdx].pcm;
    if (IS_LITTLE_ENDIAN) {
      out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), writeIdx);
      writeIdx += pcm.byteLength;
    } else {
      for (let i = 0; i < pcm.length; i++) {
        view.setInt16(writeIdx, pcm[i], true);
        writeIdx += 2;
      }
    }
    writeIdx += pauseCounts[sIdx] * 2;
  }
  return out;
}

function ensureWavUint8Array(rawBytes, mimeType) {
  // Gemini 3.8 TTS returns a complete RIFF/WAVE header; keep untouched to avoid double-wrapping
  if (
    rawBytes.byteLength >= 12 &&
    rawBytes[0] === 0x52 &&
    rawBytes[1] === 0x49 &&
    rawBytes[2] === 0x46 &&
    rawBytes[3] === 0x46
  ) {
    return rawBytes;
  }
  const rateMatch = /rate=(\d+)/i.exec(String(mimeType || ''));
  const sampleRate = rateMatch ? Math.min(48000, Math.max(8000, Number(rateMatch[1]) || 24000)) : 24000;
  const dataLen = rawBytes.byteLength;
  const out = new Uint8Array(44 + dataLen);
  const view = new DataView(out.buffer);
  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataLen, true);
  out.set(rawBytes, 44);
  return out;
}

function resolveEffectiveEnglishAccent(payload, settings) {
  const requestedLang = String(payload?.lang || '').trim();
  if (requestedLang === 'en-GB') return 'en-GB';
  if (requestedLang === 'en-US') return 'en-US';
  const explicitLang = payload?.lang === 'en-GB' || payload?.lang === 'en-US' ? payload.lang : '';
  const requestedAccent = String(explicitLang || payload?.englishAccent || settings?.tts?.englishAccent || 'en-US').trim();
  return requestedAccent === 'en-GB' ? 'en-GB' : 'en-US';
}

const SUPPORTED_NON_EN_TTS_LANGS = new Set(['zh-CN', 'ja-JP', 'ko-KR', 'fr-FR', 'de-DE', 'es-ES']);
const TTS_LANG_DISPLAY_NAMES = {
  'zh-CN': '中文',
  'en-US': '美音',
  'en-GB': '英音',
  'ja-JP': '日语',
  'ko-KR': '韩语',
  'fr-FR': '法语',
  'de-DE': '德语',
  'es-ES': '西语'
};
const GEMINI_NATIVE_LANG_PROMPT = {
  'ja-JP': 'Pronounce clearly in natural native Japanese.',
  'ko-KR': 'Pronounce clearly in natural native Korean.',
  'fr-FR': 'Pronounce clearly in natural native French.',
  'de-DE': 'Pronounce clearly in natural native German.',
  'es-ES': 'Pronounce clearly in natural native Spanish.'
};

function resolveEffectiveTtsLang(text, payload, settings) {
  const effectiveEnglishAccent = resolveEffectiveEnglishAccent(payload, settings);
  const hint = String(payload?.lang || '').trim();
  if (hint === 'en-GB' || hint === 'en-US') return hint;
  if (SUPPORTED_NON_EN_TTS_LANGS.has(hint)) return hint;
  const detected = getLuminaLangApi()?.detectTextLanguage?.(text) || detectLanguageCode(text);
  if (SUPPORTED_NON_EN_TTS_LANGS.has(detected)) return detected;
  return effectiveEnglishAccent;
}

function buildSystemTtsFallback(rawText, settings, reason, payload = {}) {
  const normalizedText = normalizeTextForSpeech(String(rawText || '').trim().slice(0, 1500));
  const speakingRate = Math.min(2.0, Math.max(0.5, Number(payload?.speakingRate ?? settings?.tts?.speakingRate ?? 1.0) || 1.0));
  const effectiveEnglishAccent = resolveEffectiveEnglishAccent(payload, settings);
  const dominantLang = resolveEffectiveTtsLang(normalizedText, payload, settings);
  const isNonZhEn = dominantLang !== 'zh-CN' && dominantLang !== 'en-US' && dominantLang !== 'en-GB';
  const rawSegments = isNonZhEn
    ? [{ lang: dominantLang, text: normalizedText, pauseAfterMs: 0 }]
    : segmentMixedBilingualText(normalizedText, {
        zhVoiceIsChirp3: false,
        bilingualMix: true
      });
  const segments = (rawSegments.length > 0 ? rawSegments : [{ lang: dominantLang, text: normalizedText, pauseAfterMs: 0 }]).map(
    (seg) => ({
      ...seg,
      lang: isNonZhEn ? dominantLang : seg.lang === 'zh-CN' ? 'zh-CN' : effectiveEnglishAccent
    })
  );
  return {
    fallbackToSystemTts: true,
    engine: 'system-tts',
    voiceName: '系统自带语音',
    speakingRate,
    lang: dominantLang,
    englishAccent: effectiveEnglishAccent,
    normalizedText,
    segments,
    reason: reason || '未配置云端 TTS，已自动降级为系统自带语音'
  };
}

async function handleGeminiTts(settings, payload) {
  const rawText = String(payload.text || '').trim().slice(0, 1500);
  if (!rawText) throw new Error('朗读内容不能为空');

  const apiKey = String(payload.apiKey || settings.apiKeys.geminiTts || settings.apiKeys.gemini || '').trim();
  if (!apiKey) {
    return buildSystemTtsFallback(rawText, settings, '未配置 Gemini API Key，已自动降级为系统自带语音', payload);
  }

  const normalizedText = normalizeTextForSpeech(rawText);
  const effectiveLang = resolveEffectiveTtsLang(normalizedText, payload, settings);
  const isNonZhEn = effectiveLang !== 'zh-CN' && effectiveLang !== 'en-US' && effectiveLang !== 'en-GB';
  const mixedText = !isNonZhEn && isMixedZhEnText(normalizedText);
  const effectiveEnglishAccent = resolveEffectiveEnglishAccent(payload, settings);
  const accentLabel = effectiveEnglishAccent === 'en-GB' ? 'British English (Received Pronunciation)' : 'American English';
  const speakingRate = Math.min(2.0, Math.max(0.5, Number(payload?.speakingRate ?? settings.tts.speakingRate ?? 1.0) || 1.0));
  const model = String(payload.geminiTtsModel || settings.tts.geminiTtsModel || 'gemini-3.8-flash-lite-tts')
    .trim()
    .replace(/:medium$/, '');
  const voicePair = resolveUnifiedVoicePair(payload.voicePersona || settings.tts.voicePersona || 'Kore');
  const stylePrompt = String(
    payload.ttsStylePrompt !== undefined ? payload.ttsStylePrompt : (settings.tts.ttsStylePrompt || '')
  )
    .trim()
    .slice(0, 200);

  const cacheKey = `gemini-tts|${model}|${voicePair.persona}|${effectiveLang}|${effectiveEnglishAccent}|${speakingRate}|${stylePrompt}|${normalizedText}`;
  const cachedAudio = await getPersistentTtsCache(cacheKey);
  if (cachedAudio) {
    return { ...cachedAudio, cached: true };
  }
  if (inFlightTts.has(cacheKey)) {
    return inFlightTts.get(cacheKey);
  }

  const task = (async () => {
    const baseUrl = assertHttpsUrl(
      payload.endpoint || settings.endpoints.geminiTts || settings.endpoints.gemini || 'https://generativelanguage.googleapis.com/v1beta'
    )
      .toString()
      .replace(/\/$/, '');
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;

    const isGemini38 = /^gemini-3\.8-/i.test(model);
    const basePaceCue =
      speakingRate >= 1.15
        ? 'Crisp, brisk, clear studio pronunciation'
        : speakingRate <= 0.9
          ? 'Calm, measured, crystal-clear studio pronunciation'
          : 'Natural, refined, articulate studio voice';
    const accentCue = mixedText
      ? `Fluent bilingual Mandarin Chinese and native ${accentLabel} speaker: pronounce Chinese smoothly in standard Mandarin and English words with authentic ${accentLabel} accent, transitioning seamlessly between languages without awkward pauses.`
      : effectiveLang === 'en-US' || effectiveLang === 'en-GB'
        ? `Pronounce clearly in authentic native ${accentLabel}.`
        : GEMINI_NATIVE_LANG_PROMPT[effectiveLang] || '';
    const paceCue = [stylePrompt || basePaceCue, accentCue].filter(Boolean).join('. ');

    const partPayload = isGemini38
      ? {
          text: normalizedText,
          speechMetadata: { style: paceCue }
        }
      : {
          text:
            stylePrompt || accentCue
              ? `Say in a ${stylePrompt || basePaceCue} tone${accentCue ? ` (${accentCue})` : ''}: ${normalizedText}`
              : normalizedText
        };

    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [partPayload] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voicePair.persona
              }
            }
          }
        }
      })
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let detail = errText;
      try {
        const parsed = JSON.parse(errText);
        detail = parsed?.error?.message || parsed?.message || errText;
      } catch {
        // keep raw text
      }
      throw new Error(`Gemini-TTS (${model}) 合成失败 (${res.status})：${String(detail).slice(0, 160)}`);
    }

    const data = await res.json();
    const inlineData = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (!inlineData?.data) {
      throw new Error(`Gemini-TTS (${model}) 未返回音频数据`);
    }

    const wavBytes = ensureWavUint8Array(base64ToUint8Array(inlineData.data), inlineData.mimeType);
    const resultPayload = {
      audioContent: uint8ArrayToBase64(wavBytes),
      mimeType: 'audio/wav',
      engine: 'gemini-tts',
      model,
      voiceName: `${model} · ${voicePair.persona}${
        mixedText
          ? ` (中/${effectiveEnglishAccent === 'en-GB' ? '英' : '美'})`
          : effectiveLang !== 'zh-CN' && TTS_LANG_DISPLAY_NAMES[effectiveLang]
            ? ` (${TTS_LANG_DISPLAY_NAMES[effectiveLang]})`
            : ''
      }`,
      bilingualStitched: false,
      segmentCount: 1
    };

    await setPersistentTtsCache(cacheKey, resultPayload);
    return { ...resultPayload, cached: false };
  })();

  inFlightTts.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightTts.delete(cacheKey);
  }
}

async function handleGoogleCloudTts(settings, payload) {
  const rawText = String(payload.text || '').trim().slice(0, 1500);
  if (!rawText) throw new Error('朗读内容不能为空');

  const saJson = (settings.apiKeys.googleTtsServiceAccount || '').trim();
  const apiKey = (settings.apiKeys.googleTts || '').trim();
  const preferSa = settings.tts.authMode === 'service_account' ? Boolean(saJson) : !apiKey && Boolean(saJson);

  if (!preferSa && !apiKey) {
    return buildSystemTtsFallback(rawText, settings, '未配置 Google Cloud TTS 凭据，已自动降级为系统自带语音', payload);
  }

  const normalizedText = normalizeTextForSpeech(rawText);
  const effectiveLang = resolveEffectiveTtsLang(normalizedText, payload, settings);
  const isNonZhEn = effectiveLang !== 'zh-CN' && effectiveLang !== 'en-US' && effectiveLang !== 'en-GB';
  const mixedText = !isNonZhEn && isMixedZhEnText(normalizedText);
  const effectiveEnglishAccent = resolveEffectiveEnglishAccent(payload, settings);
  const speakingRate = Math.min(2.0, Math.max(0.5, Number(payload?.speakingRate ?? settings.tts.speakingRate ?? 1.0) || 1.0));

  const voicePair = resolveUnifiedVoicePair(
    payload.voicePersona ||
      settings.tts.voicePersona ||
      settings.tts.voiceZh ||
      settings.tts.voiceEn ||
      'Kore'
  );
  const activeEnVoice = effectiveEnglishAccent === 'en-GB' ? voicePair.enGbVoice : voicePair.enUsVoice;
  const segments = isNonZhEn
    ? [{ lang: effectiveLang, text: normalizedText, pauseAfterMs: 0 }]
    : segmentMixedBilingualText(normalizedText, {
        // Keep British English words routed to en-GB-Chirp3-HD instead of folding into cmn-CN
        zhVoiceIsChirp3: effectiveEnglishAccent !== 'en-GB',
        bilingualMix: true
      });

  const isMultiSegment = !isNonZhEn && mixedText && segments.length > 1;
  const cacheKey = `gcp-tts|${voicePair.persona}|${effectiveLang}|${effectiveEnglishAccent}|${speakingRate}|${normalizedText}`;

  const cachedAudio = await getPersistentTtsCache(cacheKey);
  if (cachedAudio) {
    return { ...cachedAudio, cached: true };
  }
  if (inFlightTts.has(cacheKey)) {
    return inFlightTts.get(cacheKey);
  }

  const task = (async () => {
    let endpoint = 'https://texttospeech.googleapis.com/v1/text:synthesize';
    const headers = { 'Content-Type': 'application/json' };

    if (preferSa) {
      const token = await getGoogleCloudAccessToken(saJson);
      headers.Authorization = `Bearer ${token}`;
    } else {
      headers['x-goog-api-key'] = apiKey;
    }

    const synthesizeSegment = async (segText, voiceName, fallbackLang, encoding) => {
      const audioConfig =
        encoding === 'LINEAR16'
          ? { audioEncoding: 'LINEAR16', sampleRateHertz: 24000, speakingRate }
          : { audioEncoding: 'MP3', speakingRate };
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          input: { text: segText },
          voice: {
            languageCode: extractLocaleFromVoice(
              voiceName,
              fallbackLang.startsWith('zh') ? 'cmn-CN' : effectiveEnglishAccent
            ),
            name: voiceName
          },
          audioConfig
        })
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Google Cloud TTS 合成失败 (${res.status})：${errText.slice(0, 140)}`);
      }
      const data = await res.json();
      if (!data.audioContent) {
        throw new Error('Google Cloud TTS 未返回音频数据');
      }
      return data.audioContent;
    };

    let resultPayload;
    if (isMultiSegment) {
      const audioParts = await Promise.all(
        segments.map(async (seg) => {
          const segVoice = seg.lang === 'zh-CN' ? voicePair.zhVoice : activeEnVoice;
          const segLang = seg.lang === 'zh-CN' ? 'zh-CN' : effectiveEnglishAccent;
          const b64 = await synthesizeSegment(seg.text, segVoice, segLang, 'LINEAR16');
          return { wavBytes: base64ToUint8Array(b64), pauseAfterMs: seg.pauseAfterMs };
        })
      );
      const stitched = stitchLinear16WavSegments(audioParts);
      resultPayload = {
        audioContent: uint8ArrayToBase64(stitched),
        mimeType: 'audio/wav',
        engine: 'google-cloud-tts',
        voiceName: `Chirp3-HD-${voicePair.persona}（中文 + ${effectiveEnglishAccent === 'en-GB' ? '英音' : '美音'}同音色）`,
        bilingualStitched: true,
        segmentCount: segments.length
      };
    } else {
      const segLang = isNonZhEn ? effectiveLang : segments[0]?.lang || effectiveLang;
      const singleVoiceName = isNonZhEn
        ? `${effectiveLang}-Chirp3-HD-${voicePair.persona}`
        : segLang === 'zh-CN'
          ? voicePair.zhVoice
          : activeEnVoice;
      const resolvedLang = isNonZhEn ? effectiveLang : segLang === 'zh-CN' ? 'zh-CN' : effectiveEnglishAccent;
      const b64 = await synthesizeSegment(normalizedText, singleVoiceName, resolvedLang, 'MP3');
      resultPayload = {
        audioContent: b64,
        mimeType: 'audio/mp3',
        engine: 'google-cloud-tts',
        voiceName: singleVoiceName,
        bilingualStitched: false,
        segmentCount: 1
      };
    }

    await setPersistentTtsCache(cacheKey, resultPayload);
    return { ...resultPayload, cached: false };
  })();

  inFlightTts.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightTts.delete(cacheKey);
  }
}

// ============================================================================
// Microsoft Edge Neural TTS (Zero-API-Key, Sec-MS-GEC v2 + MV3 DNR WebSocket)
// ============================================================================
const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_CHROMIUM_FULL_VERSION = '143.0.3650.75';
const EDGE_CHROMIUM_MAJOR = '143';
const EDGE_SEC_MS_GEC_VERSION = `2-${EDGE_CHROMIUM_FULL_VERSION}`;
const EDGE_TTS_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
const EDGE_TTS_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${EDGE_CHROMIUM_MAJOR}.0.0.0`;
const EDGE_DNR_RULE_ID = 9381;

const EDGE_VOICE_CATALOG =
  globalThis.LuminaCore?.languages?.SHARED_EDGE_VOICE_MAP || {
    'en-US-AvaMultilingualNeural': { id: 'en-US-AvaMultilingualNeural', label: 'Ava · 旗舰多语女声', gender: 'female', locale: 'en-US' },
    'zh-CN-XiaoxiaoNeural': { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 (Xiaoxiao) · 中文女声', gender: 'female', locale: 'zh-CN' },
    'en-GB-SoniaNeural': { id: 'en-GB-SoniaNeural', label: 'Sonia · 英式女声', gender: 'female', locale: 'en-GB' },
    'en-US-AndrewMultilingualNeural': { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew · 旗舰多语男声', gender: 'male', locale: 'en-US' },
    'zh-CN-YunxiNeural': { id: 'zh-CN-YunxiNeural', label: '云希 (Yunxi) · 中文男声', gender: 'male', locale: 'zh-CN' },
    'en-GB-RyanNeural': { id: 'en-GB-RyanNeural', label: 'Ryan · 英式男声', gender: 'male', locale: 'en-GB' }
  };

function normalizeEdgeVoiceId(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s && EDGE_VOICE_CATALOG[s] ? s : 'en-US-AvaMultilingualNeural';
}

function resolveEdgeVoiceForText(edgeVoice, text, explicitAccent, defaultEnglishAccent, langHint = '') {
  const langApi = getLuminaLangApi();
  if (langApi?.resolveEdgeVoiceForLanguage) {
    const resolved = langApi.resolveEdgeVoiceForLanguage({
      edgeVoice,
      text,
      langHint: langHint || undefined,
      explicitAccent,
      defaultEnglishAccent
    });
    return { voiceId: resolved.voiceId, xmlLang: resolved.xmlLang, label: resolved.label };
  }
  const base = EDGE_VOICE_CATALOG[normalizeEdgeVoiceId(edgeVoice)];
  return { voiceId: base.id, xmlLang: base.locale, label: base.label };
}

const EDGE_SHA256_INIT = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const EDGE_SHA256_STATE = [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2];
const EDGE_SHA256_SCHED = [0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564];
const EDGE_SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];
const EDGE_SHA256_ADJ = 0xc9dc06a7;
const EDGE_SHA256_BLOCK_K = [...EDGE_SHA256_K.slice(0, 14), EDGE_SHA256_ADJ, ...EDGE_SHA256_K.slice(15)];
const EDGE_CS64_COEFF = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038], [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c], [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da], [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167]
];

function edgeRotr32(v, n) { return ((v >>> n) | (v << (32 - n))) >>> 0; }
function edgeRol16(v) { return ((v << 16) | (v >>> 16)) >>> 0; }
function edgeSigma0(v) { return (edgeRotr32(v, 7) ^ edgeRotr32(v, 18) ^ (v >>> 3)) >>> 0; }
function edgeSigma1(v) { return (edgeRotr32(v, 17) ^ edgeRotr32(v, 19) ^ (v >>> 10)) >>> 0; }

function edgeExpandSchedule(words, firstWord) {
  for (let i = firstWord; i < 64; i++) {
    words[i] = (edgeSigma1(words[i - 2]) + words[i - 7] + edgeSigma0(words[i - 15]) + words[i - 16]) >>> 0;
  }
}

function edgeSha256Rounds(state, words, firstRound) {
  let [a, b, c, d, e, f, g, h] = state;
  const k = firstRound === 14 ? EDGE_SHA256_BLOCK_K : EDGE_SHA256_K;
  for (let i = firstRound; i < 64; i++) {
    const S1 = (edgeRotr32(e, 6) ^ edgeRotr32(e, 11) ^ edgeRotr32(e, 25)) >>> 0;
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const t1 = (h + S1 + ch + k[i] + words[i]) >>> 0;
    const S0 = (edgeRotr32(a, 2) ^ edgeRotr32(a, 13) ^ edgeRotr32(a, 22)) >>> 0;
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t2 = (S0 + maj) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function edgeSha256DigestV2(data) {
  const totalLen = 57 + data.length;
  const rem = data.subarray(7);
  const zeroPad = (55 - (totalLen % 64) + 64) % 64;
  const padded = new Uint8Array(rem.length + 1 + zeroPad + 8);
  padded.set(rem, 0);
  padded[rem.length] = 0x80;
  const dv = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  dv.setBigUint64(padded.length - 8, BigInt(totalLen) * 8n, false);

  const words0 = new Array(64).fill(0);
  words0[14] = ((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0;
  words0[15] = ((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0;
  for (let i = 16; i < 30; i++) {
    let val = EDGE_SHA256_SCHED[i - 16];
    if (i - 2 >= 14) {
      const s1 = edgeSigma1(words0[i - 2]);
      val = (val + (i === 16 ? (s1 ^ 0x000b92c0) >>> 0 : s1)) >>> 0;
    }
    if (i - 7 >= 14) val = (val + words0[i - 7]) >>> 0;
    if (i - 15 >= 14) {
      const s0 = edgeSigma0(words0[i - 15]);
      val = (val + (i === 29 ? (s0 ^ 0x059c0b80) >>> 0 : s0)) >>> 0;
    }
    words0[i] = val >>> 0;
  }
  words0[30] = (edgeSigma1(words0[28]) + words0[23] + edgeSigma0(words0[15]) + words0[14] + EDGE_SHA256_ADJ - EDGE_SHA256_K[14]) >>> 0;
  edgeExpandSchedule(words0, 31);
  const w0 = edgeSha256Rounds(EDGE_SHA256_STATE, words0, 14);
  let state = EDGE_SHA256_INIT.map((x, idx) => (x + w0[idx]) >>> 0);

  for (let off = 0; off < padded.length; off += 64) {
    const words = new Array(64).fill(0);
    for (let i = 0; i < 16; i++) words[i] = dv.getUint32(off + i * 4, false);
    edgeExpandSchedule(words, 16);
    const wrk = edgeSha256Rounds(state, words, 0);
    state = state.map((x, idx) => (x + wrk[idx]) >>> 0);
  }
  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outDv.setUint32(i * 4, state[i], false);
  return out;
}

function edgeCs64Digest(data, digest) {
  const dv = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const keyA = (dv.getUint32(0, true) | 1) >>> 0;
  const keyB = (dv.getUint32(4, true) | 1) >>> 0;
  const factorA = Math.imul(keyA, 0x82893933) >>> 0;
  const factorB = Math.imul(keyB, 0x82893933) >>> 0;
  const terms = [];
  const offsets = [];
  for (let i = 0; i < EDGE_CS64_COEFF.length; i++) {
    terms.push(Math.imul(EDGE_CS64_COEFF[i][0], i % 2 === 0 ? factorA : factorB) >>> 0);
    offsets.push(EDGE_CS64_COEFF[i][1] >>> 0);
  }
  const prefixed = new Uint8Array(1 + data.length);
  prefixed[0] = 0;
  prefixed.set(data, 1);
  const padBytes = (4 - (prefixed.length % 4)) % 4;
  const rawCount = (prefixed.length + padBytes) / 4;
  const wordCount = rawCount % 2 === 1 ? rawCount + 1 : rawCount;
  const wordBuf = new Uint8Array(wordCount * 4);
  wordBuf.set(prefixed, 0);
  const wDv = new DataView(wordBuf.buffer);
  for (let i = 0; i < wordCount; i++) {
    const word = wDv.getUint32(i * 4, true);
    let term = Math.imul(word, i % 2 === 0 ? keyA : keyB) >>> 0;
    let off = Math.imul(edgeRol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (i === 0) {
      term = (term + Math.imul(0xf2f90b1a, factorA)) >>> 0;
      off = (off + 0x0b1a0000) >>> 0;
    }
    terms.push(term >>> 0);
    offsets.push(off >>> 0);
  }
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1];
    let t = edgeRol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(edgeRol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;
    t = edgeRol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(edgeRol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;
    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(edgeRol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(edgeRol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(edgeRol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(edgeRol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;
    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(edgeRol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(edgeRol16(t), 0xd38396ff) >>> 0;
    state = Math.imul(edgeRol16(Math.imul(edgeRol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function edgeBytesToHex(bytes, upper) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const h = bytes[i].toString(16).padStart(2, '0');
    out += upper ? h.toUpperCase() : h;
  }
  return out;
}

let edgeClockSkewSec = 0;
let edgeCachedGecBucket = -1;
let edgeCachedGecToken = '';

function generateEdgeSecMsGecV2() {
  let ticks = Math.floor(Date.now() / 1000 + edgeClockSkewSec) + 11644473600;
  ticks -= ticks % 300;
  if (ticks === edgeCachedGecBucket && edgeCachedGecToken) {
    return edgeCachedGecToken;
  }
  const ticks100ns = BigInt(ticks) * 10000000n;
  const data = new TextEncoder().encode(`${ticks100ns.toString()}${EDGE_TRUSTED_CLIENT_TOKEN}`);
  const digest = edgeSha256DigestV2(data);
  const [w0, w1] = edgeCs64Digest(data, digest);
  const csBuf = new Uint8Array(8);
  const csDv = new DataView(csBuf.buffer);
  csDv.setUint32(0, w0, true);
  csDv.setUint32(4, w1, true);
  const token = `${edgeBytesToHex(csBuf, true)}-${edgeBytesToHex(digest, true)}`;
  edgeCachedGecBucket = ticks;
  edgeCachedGecToken = token;
  return token;
}

function randomHex16(upper) {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return edgeBytesToHex(bytes, upper);
}

let edgeDnrRuleReady = false;
let edgeDnrRulePromise = null;
let bingHttpsTtsCooldownUntil = 0;
let edgeWsCooldownUntil = 0;
let googleTtsCooldownUntil = 0;

function isMicrosoftEdgeBrowser() {
  try {
    const ua = String(globalThis.navigator?.userAgent || '');
    if (/\bEdg(?:A|iOS)?\/\d+/i.test(ua)) return true;
    const brands = globalThis.navigator?.userAgentData?.brands;
    if (Array.isArray(brands) && brands.some((b) => /Microsoft\s+Edge/i.test(String(b?.brand || '')))) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

async function ensureEdgeTtsDnrRule() {
  if (edgeDnrRuleReady) return true;
  if (edgeDnrRulePromise) return edgeDnrRulePromise;
  const dnr = chrome.declarativeNetRequest;
  if (!dnr?.updateSessionRules && !dnr?.updateDynamicRules) return true;
  edgeDnrRulePromise = (async () => {
    const muid = randomHex16(true);
    const requestHeaders = [
      { header: 'Origin', operation: 'set', value: EDGE_TTS_ORIGIN },
      { header: 'User-Agent', operation: 'set', value: EDGE_TTS_UA },
      { header: 'Cookie', operation: 'set', value: `muid=${muid};` }
    ];
    const rules = [
      {
        id: EDGE_DNR_RULE_ID,
        priority: 2,
        action: { type: 'modifyHeaders', requestHeaders },
        condition: {
          urlFilter: '||speech.platform.bing.com/',
          resourceTypes: ['websocket', 'xmlhttprequest', 'other']
        }
      },
      {
        id: EDGE_DNR_RULE_ID + 2,
        priority: 2,
        action: { type: 'modifyHeaders', requestHeaders },
        condition: {
          urlFilter: '||api.msedgeservices.com/',
          resourceTypes: ['websocket', 'xmlhttprequest', 'other']
        }
      }
    ];
    const removeIds = [EDGE_DNR_RULE_ID, EDGE_DNR_RULE_ID + 2];
    const updaters = [];
    if (typeof dnr.updateSessionRules === 'function') {
      updaters.push((spec) => dnr.updateSessionRules(spec));
    }
    if (typeof dnr.updateDynamicRules === 'function') {
      updaters.push((spec) => dnr.updateDynamicRules(spec));
    }
    try {
      for (const applyRule of updaters) {
        try {
          await applyRule({ removeRuleIds: removeIds, addRules: rules });
          edgeDnrRuleReady = true;
          return true;
        } catch {
          // Try alternate rule store
        }
      }
      return true;
    } finally {
      edgeDnrRulePromise = null;
    }
  })();
  return edgeDnrRulePromise;
}

async function calibrateEdgeClockSkew() {
  const probeUrls = [
    'https://speech.platform.bing.com/',
    'https://edge.microsoft.com/translate/auth'
  ];
  for (const probeUrl of probeUrls) {
    try {
      const res = await fetchWithTimeout(probeUrl, { method: 'HEAD' }, 3500);
      const dateHdr = res.headers.get('date');
      if (dateHdr) {
        const serverMs = Date.parse(dateHdr);
        if (!Number.isNaN(serverMs)) {
          const skew = serverMs / 1000 - Date.now() / 1000;
          if (Math.abs(skew) > 10) {
            edgeClockSkewSec = skew;
            edgeCachedGecBucket = -1;
            edgeCachedGecToken = '';
            return true;
          }
          return false;
        }
      }
    } catch {
      // try next probe
    }
  }
  return false;
}

function escapeEdgeSsml(text) {
  return String(text || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function synthesizeEdgeTtsWs(ssml, timeoutMs = 9000, endpoint = 'bing') {
  return new Promise((resolve, reject) => {
    const connId = randomHex16(false);
    const token = generateEdgeSecMsGecV2();
    const url =
      endpoint === 'msedge'
        ? `wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1` +
          `?Ocp-Apim-Subscription-Key=${EDGE_TRUSTED_CLIENT_TOKEN}&ConnectionId=${connId}` +
          `&Sec-MS-GEC=${token}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`
        : `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1` +
          `?TrustedClientToken=${EDGE_TRUSTED_CLIENT_TOKEN}&ConnectionId=${connId}` +
          `&Sec-MS-GEC=${token}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`;

    let settled = false;
    const chunks = [];
    let totalBytes = 0;
    let ws;
    const decoder = new TextDecoder('utf-8');

    const cleanup = () => {
      clearTimeout(timer);
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
          }
        } catch {
          // ignore
        }
      }
    };

    const doneOk = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (totalBytes === 0) {
        reject(new Error('微软神经语音未返回音频流'));
        return;
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      resolve(uint8ArrayToBase64(merged));
    };

    const doneErr = (msg) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };

    const timer = setTimeout(() => doneErr('微软神经语音连接超时'), timeoutMs);

    try {
      ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      doneErr(err?.message || '无法建立微软神经语音连接');
      return;
    }

    ws.onopen = () => {
      const ts = new Date().toISOString();
      const cfgMsg =
        `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3'
              }
            }
          }
        });
      ws.send(cfgMsg);
      const reqId = randomHex16(false);
      const ssmlMsg = `X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n${ssml}`;
      ws.send(ssmlMsg);
    };

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        if (event.data.includes('Path:turn.end')) {
          doneOk();
        }
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        const view = new Uint8Array(event.data);
        if (view.length >= 2) {
          const headerLen = (view[0] << 8) | view[1];
          if (2 + headerLen <= view.length) {
            const hdr = decoder.decode(view.subarray(2, 2 + headerLen));
            if (hdr.includes('Path:audio')) {
              const audioSlice = view.subarray(2 + headerLen);
              if (audioSlice.length > 0) {
                chunks.push(audioSlice);
                totalBytes += audioSlice.length;
              }
            }
          }
        }
      }
    };

    ws.onerror = () => doneErr('微软神经语音网络错误');
    ws.onclose = () => {
      if (!settled) {
        if (totalBytes > 0) doneOk();
        else doneErr('微软神经语音连接已关闭');
      }
    };
  });
}

function splitTextForBingTts(text, maxChars = 175) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks = [];
  let remaining = clean;
  while (remaining.length > maxChars) {
    const windowStr = remaining.slice(0, maxChars);
    let cut = -1;
    // Prefer sentence endings, then clause punctuation, then whitespace
    const sentenceMatches = [...windowStr.matchAll(/[。！？!?\n]+|[.;；]\s+/g)];
    if (sentenceMatches.length > 0) {
      const last = sentenceMatches[sentenceMatches.length - 1];
      if (last.index + last[0].length >= Math.floor(maxChars * 0.35)) {
        cut = last.index + last[0].length;
      }
    }
    if (cut < 0) {
      const clauseMatches = [...windowStr.matchAll(/[，、,:：]\s*/g)];
      if (clauseMatches.length > 0) {
        const last = clauseMatches[clauseMatches.length - 1];
        if (last.index + last[0].length >= Math.floor(maxChars * 0.4)) {
          cut = last.index + last[0].length;
        }
      }
    }
    if (cut < 0) {
      const lastSpace = windowStr.lastIndexOf(' ');
      if (lastSpace >= Math.floor(maxChars * 0.45)) {
        cut = lastSpace + 1;
      }
    }
    if (cut < 0) {
      cut = maxChars;
    }
    const piece = remaining.slice(0, cut).trim();
    if (piece) chunks.push(piece);
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function isLikelyMp3Bytes(bytes) {
  if (!bytes || bytes.length < 64) return false;
  // MPEG frame sync (0xFF 0xE0..0xFF) or ID3 tag header ("ID3")
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return false;
}

async function synthesizeBingHttpsChunk(chunkText, resolved, rateStr) {
  const ssml = `<speak version="1.0" xml:lang="${resolved.xmlLang}"><voice xml:lang="${resolved.xmlLang}" name="${resolved.voiceId}"><prosody rate="${rateStr}">${escapeEdgeSsml(chunkText)}</prosody></voice></speak>`;

  const requestOnce = async (forceRefresh, preferredHost = '') => {
    const session = await getBingWebSession(forceRefresh, preferredHost);
    session.count += 1;
    const url = `${session.baseOrigin}/tfettts?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(`${session.iid}.${session.count}`)}`;
    const body = new URLSearchParams({
      ssml,
      token: session.token,
      key: session.key
    });
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: body.toString()
      },
      7500
    );
    if (!res.ok) {
      const err = new Error(`Bing TTS HTTP ${res.status}`);
      err.status = res.status;
      err.origin = session.baseOrigin;
      throw err;
    }
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    const buf = new Uint8Array(await res.arrayBuffer());
    if (!contentType.includes('audio') && !isLikelyMp3Bytes(buf)) {
      const err = new Error('Bing TTS 返回非音频响应');
      err.status = 401;
      err.origin = session.baseOrigin;
      throw err;
    }
    if (buf.length < 64) {
      const err = new Error('Bing TTS 返回空音频');
      err.status = 502;
      err.origin = session.baseOrigin;
      throw err;
    }
    return buf;
  };

  try {
    return await requestOnce(false, '');
  } catch (err) {
    if (err?.status === 401 || err?.status === 403 || err?.status === 429 || err?.status === 502) {
      const altHost = String(err?.origin || '').includes('cn.bing.com') ? 'www' : 'cn';
      try {
        return await requestOnce(true, altHost);
      } catch {
        return await requestOnce(true, altHost === 'cn' ? 'www' : 'cn');
      }
    }
    throw err;
  }
}

async function synthesizeBingHttpsNeuralTts(text, resolved, rateStr) {
  const chunks = splitTextForBingTts(text, 175);
  if (chunks.length === 0) {
    throw new Error('朗读文本不能为空');
  }
  // Ensure session is initialized once before parallel chunk synthesis
  await getBingWebSession(false);

  const audioParts = new Array(chunks.length);
  const concurrency = Math.min(2, chunks.length);
  let cursor = 0;

  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < chunks.length) {
      const idx = cursor++;
      audioParts[idx] = await synthesizeBingHttpsChunk(chunks[idx], resolved, rateStr);
    }
  });
  await Promise.all(workers);

  let totalBytes = 0;
  for (const part of audioParts) {
    totalBytes += part.length;
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of audioParts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return uint8ArrayToBase64(merged);
}

function mergeAudioByteParts(parts) {
  let totalBytes = 0;
  for (const part of parts) totalBytes += part.length;
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return uint8ArrayToBase64(merged);
}

async function synthesizeYoudaoWordHttpsTts(text, accent) {
  const clean = String(text || '').trim();
  if (!clean || clean.length > 42 || /[\u4e00-\u9fff\r\n]/.test(clean)) {
    throw new Error('仅英文词条支持有道词典发音');
  }
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  if (wordCount > 4) {
    throw new Error('超长句子改用整句语音通道');
  }
  const type = accent === 'en-GB' ? '1' : '2';
  const url = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(clean)}&type=${type}`;
  const res = await fetchWithTimeout(url, { method: 'GET' }, 5000);
  if (!res.ok) throw new Error(`有道语音 HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (!isLikelyMp3Bytes(buf)) throw new Error('有道语音返回非 MP3');
  return uint8ArrayToBase64(buf);
}

const GOOGLE_FREE_TTS_TL_MAP = {
  'zh-CN': 'zh-CN',
  'en-GB': 'en-GB',
  'en-US': 'en-US',
  'ja-JP': 'ja',
  'ko-KR': 'ko',
  'fr-FR': 'fr',
  'de-DE': 'de',
  'es-ES': 'es'
};

const BAIDU_FREE_TTS_LAN_MAP = {
  'zh-CN': 'zh',
  'en-GB': 'uk',
  'en-US': 'en',
  'ja-JP': 'jp',
  'ko-KR': 'kor',
  'fr-FR': 'fra',
  'de-DE': 'de',
  'es-ES': 'spa'
};

async function synthesizeGoogleHttpsTts(text, lang) {
  const chunks = splitTextForBingTts(text, 175);
  if (chunks.length === 0) throw new Error('朗读文本不能为空');
  const tl = GOOGLE_FREE_TTS_TL_MAP[lang] || 'en-US';
  const parts = [];
  for (const chunk of chunks) {
    const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`;
    const res = await fetchWithTimeout(url, { method: 'GET' }, 3500);
    if (!res.ok) throw new Error(`Google TTS HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (!isLikelyMp3Bytes(buf)) throw new Error('Google TTS 返回非音频');
    parts.push(buf);
  }
  return mergeAudioByteParts(parts);
}

async function synthesizeBaiduHttpsTts(text, lang, speakingRate) {
  const chunks = splitTextForBingTts(text, 155);
  if (chunks.length === 0) throw new Error('朗读文本不能为空');
  const lan = BAIDU_FREE_TTS_LAN_MAP[lang] || 'en';
  const spd = Math.min(7, Math.max(2, Math.round(3 + (speakingRate - 1.0) * 4)));
  const parts = [];
  for (const chunk of chunks) {
    const url = `https://fanyi.baidu.com/gettts?lan=${encodeURIComponent(lan)}&text=${encodeURIComponent(chunk)}&spd=${spd}&source=web`;
    const res = await fetchWithTimeout(url, { method: 'GET' }, 6000);
    if (!res.ok) throw new Error(`Baidu TTS HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (!isLikelyMp3Bytes(buf)) throw new Error('Baidu TTS 返回非音频');
    parts.push(buf);
  }
  return mergeAudioByteParts(parts);
}

function resolveUnifiedTargetLang(text, langHint, defaultEnglishAccent) {
  const cleanHint = String(langHint || '').trim();
  if (cleanHint === 'en-GB' || cleanHint === 'en-US') {
    return cleanHint;
  }
  if (SUPPORTED_NON_EN_TTS_LANGS.has(cleanHint)) {
    return cleanHint;
  }
  const detected = getLuminaLangApi()?.detectTextLanguage?.(text) || detectLanguageCode(text);
  if (SUPPORTED_NON_EN_TTS_LANGS.has(detected)) {
    return detected;
  }
  return defaultEnglishAccent === 'en-GB' ? 'en-GB' : 'en-US';
}

async function handleGoogleFreeTts(settings, payload = {}) {
  const rawText = (payload.text || '').trim();
  if (!rawText) throw new Error('朗读文本不能为空。');
  const text = rawText.slice(0, 1200);
  const normalizedText = normalizeTextForSpeech(text);
  const speakingRate = Math.min(1.5, Math.max(0.7, Number(payload.speakingRate ?? settings.tts.speakingRate) || 1.0));
  const defaultEnglishAccent = settings.tts.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
  const langHint = String(payload.lang || '').trim();
  const targetLang = resolveUnifiedTargetLang(normalizedText, langHint, defaultEnglishAccent);
  const targetLabel = TTS_LANG_DISPLAY_NAMES[targetLang] || '美音';
  const bypassCache = Boolean(payload.bypassCache);
  if (bypassCache) {
    googleTtsCooldownUntil = 0;
  }

  const cacheKey = `google-free-tts|${targetLang}|${speakingRate}|${normalizedText}`;
  if (!bypassCache) {
    const cached = await getPersistentTtsCache(cacheKey);
    if (cached) return { ...cached, cached: true };
  }

  const existing = !bypassCache ? inFlightTts.get(cacheKey) : null;
  if (existing) {
    const res = await existing;
    return { ...res, cached: true };
  }

  const task = (async () => {
    let audioBase64 = '';
    let voiceName = `Google 免费云端语音（${targetLabel}）`;
    let modelName = `google-free-${targetLang}`;
    let clientPlaybackRate = speakingRate;
    let usedPrimary = false;
    let lastErr = null;

    if (Date.now() >= googleTtsCooldownUntil) {
      try {
        audioBase64 = await synthesizeGoogleHttpsTts(normalizedText, targetLang);
        googleTtsCooldownUntil = 0;
        usedPrimary = true;
      } catch (err) {
        lastErr = err;
        googleTtsCooldownUntil = Date.now() + 5 * 60 * 1000;
      }
    }

    if (!audioBase64) {
      try {
        audioBase64 = await synthesizeBaiduHttpsTts(normalizedText, targetLang, speakingRate);
        voiceName = `百度云端语音（${targetLabel} · 自动兜底）`;
        modelName = `baidu-free-${targetLang}`;
        clientPlaybackRate = 1.0;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!audioBase64) {
      throw lastErr || new Error('Google 免费云端语音暂不可用');
    }

    const resultPayload = {
      audioContent: audioBase64,
      mimeType: 'audio/mpeg',
      engine: 'google-free-tts',
      voiceName,
      model: modelName,
      playbackRate: clientPlaybackRate
    };
    if (usedPrimary) {
      await setPersistentTtsCache(cacheKey, resultPayload);
    }
    return { ...resultPayload, cached: false };
  })();

  inFlightTts.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightTts.delete(cacheKey);
  }
}

async function handleBaiduFreeTts(settings, payload = {}) {
  const rawText = (payload.text || '').trim();
  if (!rawText) throw new Error('朗读文本不能为空。');
  const text = rawText.slice(0, 1200);
  const normalizedText = normalizeTextForSpeech(text);
  const speakingRate = Math.min(1.5, Math.max(0.7, Number(payload.speakingRate ?? settings.tts.speakingRate) || 1.0));
  const defaultEnglishAccent = settings.tts.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
  const langHint = String(payload.lang || '').trim();
  const targetLang = resolveUnifiedTargetLang(normalizedText, langHint, defaultEnglishAccent);
  const targetLabel = TTS_LANG_DISPLAY_NAMES[targetLang] || '美音';
  const bypassCache = Boolean(payload.bypassCache);

  const cacheKey = `baidu-free-tts|${targetLang}|${speakingRate}|${normalizedText}`;
  if (!bypassCache) {
    const cached = await getPersistentTtsCache(cacheKey);
    if (cached) return { ...cached, cached: true };
  }

  const existing = !bypassCache ? inFlightTts.get(cacheKey) : null;
  if (existing) {
    const res = await existing;
    return { ...res, cached: true };
  }

  const task = (async () => {
    const audioBase64 = await synthesizeBaiduHttpsTts(normalizedText, targetLang, speakingRate);
    const voiceName = `百度免费云端语音（${targetLabel}）`;
    const resultPayload = {
      audioContent: audioBase64,
      mimeType: 'audio/mpeg',
      engine: 'baidu-free-tts',
      voiceName,
      model: `baidu-free-${targetLang}`,
      playbackRate: 1.0
    };
    await setPersistentTtsCache(cacheKey, resultPayload);
    return { ...resultPayload, cached: false };
  })();

  inFlightTts.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightTts.delete(cacheKey);
  }
}

async function handleEdgeTts(settings, payload = {}) {
  const rawText = (payload.text || '').trim();
  if (!rawText) throw new Error('朗读文本不能为空。');
  const text = rawText.slice(0, 1200);
  const normalizedText = normalizeTextForSpeech(text);
  const speakingRate = Math.min(1.5, Math.max(0.7, Number(payload.speakingRate ?? settings.tts.speakingRate) || 1.0));
  const defaultEnglishAccent = settings.tts.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
  const langHint = String(payload.lang || '').trim();
  const requestedAccent =
    langHint === 'en-GB' ? 'en-GB' : langHint === 'en-US' ? 'en-US' : '';
  const effectiveEnglishAccent = requestedAccent || defaultEnglishAccent;
  const edgeVoice = normalizeEdgeVoiceId(payload.edgeVoice || settings.tts.edgeVoice);

  const bypassCache = Boolean(payload.bypassCache);
  if (bypassCache) {
    bingHttpsTtsCooldownUntil = 0;
    edgeWsCooldownUntil = 0;
  }

  // v3 prefix isolates clean unified Edge neural audio from older builds
  const cacheKey = `edge-tts-v3|${edgeVoice}|${langHint}|${defaultEnglishAccent}|${speakingRate}|${normalizedText}`;
  if (!bypassCache) {
    const cached = await getPersistentTtsCache(cacheKey);
    if (cached) {
      return { ...cached, cached: true };
    }
  }

  const existing = !bypassCache ? inFlightTts.get(cacheKey) : null;
  if (existing) {
    const res = await existing;
    return { ...res, cached: true };
  }

  const task = (async () => {
    const resolved = resolveEdgeVoiceForText(edgeVoice, normalizedText, requestedAccent, defaultEnglishAccent, langHint);
    const pct = Math.round((speakingRate - 1.0) * 100);
    const rateStr = pct >= 0 ? `+${pct}%` : `${pct}%`;

    let audioBase64 = '';
    let voiceName = `微软神经语音 · ${resolved.label}`;
    let modelName = resolved.voiceId;
    let clientPlaybackRate = 1.0;
    let usedMicrosoftNeural = false;
    let lastErr = null;

    // Channel 1 (Primary): Bing Translator HTTPS Neural TTS (/tfettts, www + cn failover)
    // Uses standard HTTPS POST with browser cookies — genuine Edge Neural Voices for zh/en-US/en-GB/mix.
    if (Date.now() >= bingHttpsTtsCooldownUntil) {
      try {
        audioBase64 = await synthesizeBingHttpsNeuralTts(normalizedText, resolved, rateStr);
        bingHttpsTtsCooldownUntil = 0;
        voiceName = `微软神经语音 · ${resolved.label}`;
        modelName = resolved.voiceId;
        clientPlaybackRate = 1.0;
        usedMicrosoftNeural = true;
      } catch (bingErr) {
        lastErr = bingErr;
        // If Bing /tfettts rejects Multilingual voice id, retry with classic Aria/Guy voice id
        if (resolved.voiceId.includes('Multilingual')) {
          const classicId = resolved.voiceId.includes('Andrew') ? 'en-US-GuyNeural' : 'en-US-AriaNeural';
          try {
            audioBase64 = await synthesizeBingHttpsNeuralTts(
              normalizedText,
              { voiceId: classicId, xmlLang: 'en-US', label: resolved.label },
              rateStr
            );
            bingHttpsTtsCooldownUntil = 0;
            voiceName = `微软神经语音 · ${resolved.label}`;
            modelName = classicId;
            clientPlaybackRate = 1.0;
            usedMicrosoftNeural = true;
          } catch (classicErr) {
            lastErr = classicErr;
          }
        }
        if (!audioBase64) {
          bingHttpsTtsCooldownUntil = Date.now() + 3 * 60 * 1000;
        }
      }
    }

    // Channel 2 (Direct Microsoft Edge Neural TTS WebSocket — speech.platform.bing.com & api.msedgeservices.com)
    if (!audioBase64 && Date.now() >= edgeWsCooldownUntil) {
      await ensureEdgeTtsDnrRule();
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${resolved.xmlLang}'><voice name='${resolved.voiceId}'><prosody pitch='+0Hz' rate='${rateStr}' volume='+0%'>${escapeEdgeSsml(normalizedText)}</prosody></voice></speak>`;
      const wsEndpoints = ['bing', 'msedge'];
      for (const ep of wsEndpoints) {
        if (audioBase64) break;
        try {
          audioBase64 = await synthesizeEdgeTtsWs(ssml, 7500, ep);
          edgeWsCooldownUntil = 0;
          voiceName = `微软神经语音 · ${resolved.label}`;
          modelName = resolved.voiceId;
          clientPlaybackRate = 1.0;
          usedMicrosoftNeural = true;
        } catch (firstErr) {
          lastErr = firstErr;
          try {
            const recalibrated = await calibrateEdgeClockSkew();
            if (recalibrated) {
              audioBase64 = await synthesizeEdgeTtsWs(ssml, 7500, ep);
              edgeWsCooldownUntil = 0;
              voiceName = `微软神经语音 · ${resolved.label}`;
              modelName = resolved.voiceId;
              clientPlaybackRate = 1.0;
              usedMicrosoftNeural = true;
            }
          } catch (retryErr) {
            lastErr = retryErr;
          }
        }
      }
      if (!audioBase64) {
        edgeWsCooldownUntil = Date.now() + 5 * 60 * 1000;
      }
    }

    // Channel 3 (UNIFIED Fallback — ONE single engine across all 7 languages; NEVER split words vs sentences)
    if (!audioBase64) {
      const targetLang = resolveUnifiedTargetLang(normalizedText, langHint, defaultEnglishAccent);
      const targetLabel = TTS_LANG_DISPLAY_NAMES[targetLang] || '美音';

      if (Date.now() >= googleTtsCooldownUntil) {
        try {
          audioBase64 = await synthesizeGoogleHttpsTts(normalizedText, targetLang);
          googleTtsCooldownUntil = 0;
          voiceName = `Google 云端语音（${targetLabel} · 微软受限自动兜底）`;
          modelName = `google-https-${targetLang}`;
          clientPlaybackRate = speakingRate;
        } catch (err) {
          lastErr = err;
          googleTtsCooldownUntil = Date.now() + 5 * 60 * 1000;
        }
      }

      if (!audioBase64) {
        try {
          audioBase64 = await synthesizeBaiduHttpsTts(normalizedText, targetLang, speakingRate);
          voiceName = `百度云端语音（${targetLabel} · 自动兜底）`;
          modelName = `baidu-https-${targetLang}`;
          clientPlaybackRate = 1.0;
        } catch (err) {
          lastErr = err;
        }
      }
    }

    if (!audioBase64) {
      throw lastErr || new Error('云端语音通道暂不可用');
    }

    const resultPayload = {
      audioContent: audioBase64,
      mimeType: 'audio/mpeg',
      engine: 'edge-tts',
      voiceName,
      model: modelName,
      playbackRate: clientPlaybackRate
    };
    if (usedMicrosoftNeural) {
      await setPersistentTtsCache(cacheKey, resultPayload);
    }
    return { ...resultPayload, cached: false };
  })();

  inFlightTts.set(cacheKey, task);
  try {
    return await task;
  } catch (err) {
    console.warn('[Lumina EdgeTTS] 合成失败，降级为系统语音:', err);
    const shortReason = String(err?.message || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    const fallbackLang = resolveEffectiveTtsLang(normalizedText, payload, settings);
    const isNonZhEnFallback = fallbackLang !== 'zh-CN' && fallbackLang !== 'en-US' && fallbackLang !== 'en-GB';
    const fallbackSegments = isNonZhEnFallback
      ? [{ lang: fallbackLang, text: normalizedText, pauseAfterMs: 0 }]
      : segmentMixedBilingualText(normalizedText, {
          zhVoiceIsChirp3: false,
          bilingualMix: true
        }).map((seg) => ({
          ...seg,
          lang: seg.lang === 'zh-CN' ? 'zh-CN' : effectiveEnglishAccent
        }));
    return {
      fallbackToSystemTts: true,
      engine: 'system-tts',
      voiceName: '系统自带语音',
      speakingRate,
      lang: fallbackLang,
      englishAccent: effectiveEnglishAccent,
      segments: fallbackSegments,
      reason: shortReason
        ? `微软神经语音暂时不可用（${shortReason}），已自动降级为系统自带语音`
        : '微软神经语音暂时不可用，已自动降级为系统自带语音'
    };
  } finally {
    inFlightTts.delete(cacheKey);
  }
}

// Persistent IndexedDB TTS Audio LRU Cache (survives MV3 Service Worker 30s sleep; 400 entries / 35 MB)
async function getPersistentTtsCache(rawKey) {
  const mem = ttsCache.get(rawKey);
  if (mem) return mem;
  try {
    const hashKey = await sha256Hex(rawKey);
    const rec = await globalThis.LuminaCore.db.getCachedTtsAudio(hashKey);
    if (!rec || !rec.audioData) return null;
    const bytes =
      rec.audioData instanceof ArrayBuffer
        ? new Uint8Array(rec.audioData)
        : rec.audioData instanceof Blob
          ? new Uint8Array(await rec.audioData.arrayBuffer())
          : null;
    if (!bytes || bytes.length === 0) return null;
    const payload = {
      audioContent: uint8ArrayToBase64(bytes),
      mimeType: rec.mimeType || 'audio/mpeg',
      engine: rec.engine || 'edge-tts',
      voiceName: rec.voice || 'Lumina Voice',
      ...(rec.model ? { model: rec.model } : {}),
      ...(typeof rec.playbackRate === 'number' && Number.isFinite(rec.playbackRate) && rec.playbackRate > 0
        ? { playbackRate: rec.playbackRate }
        : {})
    };
    ttsCache.set(rawKey, payload);
    return payload;
  } catch {
    return null;
  }
}

async function setPersistentTtsCache(rawKey, resultPayload) {
  ttsCache.set(rawKey, resultPayload);
  try {
    if (!resultPayload?.audioContent) return;
    const hashKey = await sha256Hex(rawKey);
    const bytes = base64ToUint8Array(resultPayload.audioContent);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await globalThis.LuminaCore.db.putCachedTtsAudio({
      cacheKey: hashKey,
      audioData: buffer,
      mimeType: resultPayload.mimeType || 'audio/mpeg',
      engine: resultPayload.engine || 'edge-tts',
      voice: resultPayload.voiceName || resultPayload.model || '',
      model: resultPayload.model || '',
      playbackRate:
        typeof resultPayload.playbackRate === 'number' && Number.isFinite(resultPayload.playbackRate)
          ? resultPayload.playbackRate
          : undefined,
      byteSize: buffer.byteLength
    });
  } catch {
    // Non-fatal IDB write failure
  }
}

async function handleTts(payload = {}) {
  const settings = await getSettings();
  const engine = payload.ttsEngine || settings.tts.engine || 'edge-tts';
  if (engine === 'edge-tts') {
    const startedAt = Date.now();
    try {
      const result = await handleEdgeTts(settings, payload);
      if (result && !result.fallbackToSystemTts && result.audioContent) {
        bgCircuitBreaker?.recordSuccess('edge-tts', Date.now() - startedAt);
      } else if (result?.fallbackToSystemTts) {
        bgCircuitBreaker?.recordFailure('edge-tts', new Error(result.reason || 'Edge TTS fallback'));
      }
      return result;
    } catch (err) {
      bgCircuitBreaker?.recordFailure('edge-tts', err);
      throw err;
    }
  }
  if (engine === 'google-free-tts') {
    const startedAt = Date.now();
    try {
      const result = await handleGoogleFreeTts(settings, payload);
      if (result?.audioContent) {
        bgCircuitBreaker?.recordSuccess('google-free-tts', Date.now() - startedAt);
      }
      return result;
    } catch (err) {
      bgCircuitBreaker?.recordFailure('google-free-tts', err);
      throw err;
    }
  }
  if (engine === 'baidu-free-tts') {
    const startedAt = Date.now();
    try {
      const result = await handleBaiduFreeTts(settings, payload);
      if (result?.audioContent) {
        bgCircuitBreaker?.recordSuccess('baidu-free-tts', Date.now() - startedAt);
      }
      return result;
    } catch (err) {
      bgCircuitBreaker?.recordFailure('baidu-free-tts', err);
      throw err;
    }
  }
  if (engine === 'gemini-tts') {
    return handleGeminiTts(settings, payload);
  }
  return handleGoogleCloudTts(settings, payload);
}
