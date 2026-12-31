import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { ServerProvider } from '../../lib/endpointGuard';
import { ThinkBlockStripper } from '../../shared/streaming/sseParser';
import {
  ALLOWED_TARGET_LANG_SET,
  buildTranslationSystemInstruction,
  detectTextLanguage,
  getLanguageSpec,
} from '../../shared/languages/index';
import { fetchWithTimeout } from '../providers/freeProviders';

export const ALLOWED_PROVIDERS = new Set<ServerProvider>([
  'gemini',
  'deepseek',
  'qwen',
  'youdao',
  'bing',
  'google',
  'custom-openai',
]);

const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{2,120}$/;
const SAFE_GEMINI_MODEL_RE = /^gemini-[a-zA-Z0-9._:-]{2,64}$/;
export const ALLOWED_TARGET_LANGS = ALLOWED_TARGET_LANG_SET;
export const ALLOWED_STYLES = new Set(['natural', 'concise', 'academic', 'business']);
export const ALLOWED_DEEPSEEK_THINKING = new Set(['disabled', 'low', 'high', 'max']);
export const ALLOWED_QWEN_THINKING = new Set(['disabled', 'enabled']);

export const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

export class LruCache<T> {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly map = new Map<string, { value: T; expiresAt: number }>();

  constructor(maxEntries: number, ttlMs = 0) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

  get(key: string): T | undefined {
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

  set(key: string, value: T): void {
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

export function sanitizeDeepSeekThinking(raw: unknown): 'disabled' | 'low' | 'high' | 'max' {
  if (typeof raw === 'string' && ALLOWED_DEEPSEEK_THINKING.has(raw)) {
    return raw as 'disabled' | 'low' | 'high' | 'max';
  }
  return 'disabled';
}

export function sanitizeQwenThinking(raw: unknown): 'disabled' | 'enabled' {
  if (typeof raw === 'string' && ALLOWED_QWEN_THINKING.has(raw)) {
    return raw as 'disabled' | 'enabled';
  }
  return 'disabled';
}

export function buildDeepSeekPayload(params: {
  model: string;
  thinkingMode: 'disabled' | 'low' | 'high' | 'max';
  systemContent: string;
  userContent: string;
  isProbe?: boolean;
}) {
  const base: Record<string, unknown> = {
    model: params.model,
    messages: [
      { role: 'system', content: params.systemContent },
      { role: 'user', content: params.userContent },
    ],
  };

  if (params.thinkingMode === 'disabled') {
    base.thinking = { type: 'disabled' };
    base.temperature = params.isProbe ? 0.1 : 0.2;
    if (params.isProbe) base.max_tokens = 64;
  } else {
    // Official DeepSeek thinking mode: omit temperature; allow enough tokens for chain-of-thought + final text
    base.thinking = { type: 'enabled' };
    base.reasoning_effort = params.thinkingMode;
    if (params.isProbe) base.max_tokens = 512;
  }
  return base;
}

export function buildQwenPayload(params: {
  model: string;
  thinkingMode: 'disabled' | 'enabled';
  systemContent: string;
  userContent: string;
  targetLang: string;
  isProbe?: boolean;
}) {
  // Dedicated Qwen-MT models (qwen-mt-flash / qwen-mt-plus / qwen-mt-lite) use translation_options without system role
  if (/^qwen-mt/i.test(params.model)) {
    return {
      model: params.model,
      messages: [{ role: 'user', content: params.userContent }],
      translation_options: {
        source_lang: 'auto',
        target_lang: getLanguageSpec(params.targetLang).qwenMtName,
      },
    };
  }

  const isPureThinking = /^qwen3\.7-max-preview|^qwen3\.8-2\.4t/i.test(params.model);
  const isHybridThinking = !isPureThinking && /^qwen(?:4|3\.[5-8]|-plus|-flash)/i.test(params.model);

  const base: Record<string, unknown> = {
    model: params.model,
    messages: [
      { role: 'system', content: params.systemContent },
      { role: 'user', content: params.userContent },
    ],
  };

  if (isPureThinking) {
    if (params.isProbe) base.max_tokens = 512;
    return base;
  }

  if (isHybridThinking) {
    const enableThinking = params.thinkingMode === 'enabled';
    base.enable_thinking = enableThinking;
    if (!enableThinking) {
      base.temperature = params.isProbe ? 0.1 : 0.2;
      if (params.isProbe) base.max_tokens = 64;
    } else if (params.isProbe) {
      base.max_tokens = 512;
    }
    return base;
  }

  base.temperature = params.isProbe ? 0.1 : 0.2;
  if (params.isProbe) base.max_tokens = 64;
  return base;
}

export function sanitizeModelId(provider: ServerProvider, raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (provider === 'gemini') {
    return SAFE_GEMINI_MODEL_RE.test(trimmed) ? trimmed : fallback;
  }
  return SAFE_MODEL_ID_RE.test(trimmed) ? trimmed : fallback;
}

export function sanitizeExportHttpsUrl(raw: unknown, fallback: string, allowLocalHttp = false): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    const isLocalHttp =
      allowLocalHttp &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '::1' ||
        parsed.hostname === '[::1]');
    if (parsed.protocol !== 'https:' && !isLocalHttp) return fallback;
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return fallback;
  }
}

export const SERVER_LLM_PRIORITY = ['deepseek', 'gemini', 'qwen'] as const;
export type ServerLlmProvider = (typeof SERVER_LLM_PRIORITY)[number];

export function hasServerLlmKey(provider: ServerLlmProvider): boolean {
  if (provider === 'deepseek') return Boolean(process.env.DEEPSEEK_API_KEY?.trim());
  if (provider === 'gemini') return Boolean(process.env.GEMINI_API_KEY?.trim());
  return Boolean(process.env.QWEN_API_KEY?.trim());
}

export function pickAvailableServerLlm(requestedProvider: ServerProvider): ServerLlmProvider | null {
  if (
    (requestedProvider === 'deepseek' || requestedProvider === 'gemini' || requestedProvider === 'qwen') &&
    hasServerLlmKey(requestedProvider)
  ) {
    return requestedProvider;
  }
  for (const candidate of SERVER_LLM_PRIORITY) {
    if (hasServerLlmKey(candidate)) return candidate;
  }
  return null;
}

export function extractJsonArrayFromLlm(raw: string): Array<{ id?: string; t?: string; translation?: string }> | null {
  const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function extractJsonObjectFromLlm(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function runLlmRawCompletion(params: {
  provider: 'gemini' | 'deepseek' | 'qwen' | 'custom-openai';
  model: string;
  endpointUrl: string;
  systemContent: string;
  userContent: string;
  deepseekThinking: 'disabled' | 'low' | 'high' | 'max';
  qwenThinking: 'disabled' | 'enabled';
  customOpenAiTemperature?: number;
  customOpenAiThinking?: 'disabled' | 'enabled';
  targetLang: string;
}): Promise<{ text: string; usedModel: string }> {
  if (params.provider === 'gemini') {
    const requestedModel = params.model.replace(/:medium$/, '');
    const candidates = [
      requestedModel,
      ...['gemini-3.1-flash-lite', 'gemini-2.5-flash', 'gemini-4-hydrogen'].filter((m) => m !== requestedModel),
    ];
    let lastError: unknown = null;
    for (const candidate of candidates) {
      try {
        const config: { systemInstruction: string; thinkingConfig?: { thinkingLevel: ThinkingLevel } } = {
          systemInstruction: params.systemContent,
        };
        if (candidate === 'gemini-3.1-flash-lite' || candidate === 'gemini-3.5-flash-lite') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        } else if (candidate === 'gemini-4-hydrogen') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        let response;
        try {
          response = await Promise.race([
            ai.models.generateContent({
              model: candidate,
              contents: params.userContent,
              config,
            }),
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(() => reject(new Error('Gemini 请求超时 (503)')), 12_000);
            }),
          ]);
        } finally {
          if (timeoutHandle !== null) clearTimeout(timeoutHandle);
        }
        const text = (response.text ?? '').trim();
        if (text) return { text, usedModel: candidate };
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (!/503|429|404|UNAVAILABLE|NOT_FOUND|RESOURCE_EXHAUSTED|high demand|超时/i.test(msg)) throw err;
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Gemini 响应失败，请稍后重试。');
  }

  if (params.provider === 'deepseek') {
    const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
    if (!apiKey) {
      throw Object.assign(new Error('当前网页预览未配置 DEEPSEEK_API_KEY。'), { statusCode: 424, missingEnv: 'DEEPSEEK_API_KEY' });
    }
    const upstream = await fetchWithTimeout(params.endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(
        buildDeepSeekPayload({
          model: params.model,
          thinkingMode: params.deepseekThinking,
          systemContent: params.systemContent,
          userContent: params.userContent,
        }),
      ),
    });
    if (!upstream.ok) {
      throw Object.assign(new Error(`DeepSeek 接口返回状态 ${upstream.status}`), { statusCode: upstream.status });
    }
    const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const rawOut = data?.choices?.[0]?.message?.content?.trim() ?? '';
    const stripper = new ThinkBlockStripper();
    const text = (stripper.push(rawOut) + stripper.flush()).trim();
    return { text, usedModel: params.model };
  }

  if (params.provider === 'custom-openai') {
    const apiKey = process.env.CUSTOM_OPENAI_API_KEY?.trim() || '';
    if (!apiKey) {
      throw Object.assign(new Error('当前网页预览未配置 CUSTOM_OPENAI_API_KEY。'), { statusCode: 424, missingEnv: 'CUSTOM_OPENAI_API_KEY' });
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
    const rawTemp = Number(params.customOpenAiTemperature ?? 0.2);
    const temperature = Number.isFinite(rawTemp) ? Math.min(2, Math.max(0, rawTemp)) : 0.2;
    const payloadBody: Record<string, unknown> = {
      model: params.model,
      temperature,
      messages: [
        { role: 'system', content: params.systemContent },
        { role: 'user', content: params.userContent },
      ],
    };
    if (params.customOpenAiThinking === 'enabled') {
      payloadBody.enable_thinking = true;
    }
    const upstream = await fetchWithTimeout(params.endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payloadBody),
    });
    if (!upstream.ok) {
      throw Object.assign(new Error(`自定义 OpenAI 兼容网关返回状态 ${upstream.status}`), { statusCode: upstream.status });
    }
    const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const rawOut = data?.choices?.[0]?.message?.content?.trim() ?? '';
    const stripper = new ThinkBlockStripper();
    const text = (stripper.push(rawOut) + stripper.flush()).trim();
    return { text, usedModel: params.model };
  }

  const apiKey = process.env.QWEN_API_KEY?.trim();
  if (!apiKey) {
    throw Object.assign(new Error('当前网页预览未配置 QWEN_API_KEY。'), { statusCode: 424, missingEnv: 'QWEN_API_KEY' });
  }
  const effectiveModel = /^qwen-mt/i.test(params.model) ? 'qwen3.8-flash' : params.model;
  const upstream = await fetchWithTimeout(params.endpointUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(
      buildQwenPayload({
        model: effectiveModel,
        thinkingMode: params.qwenThinking,
        systemContent: params.systemContent,
        userContent: params.userContent,
        targetLang: params.targetLang,
      }),
    ),
  });
  if (!upstream.ok) {
    throw Object.assign(new Error(`Qwen 接口返回状态 ${upstream.status}`), { statusCode: upstream.status });
  }
  const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const rawOut = data?.choices?.[0]?.message?.content?.trim() ?? '';
  const stripper = new ThinkBlockStripper();
  const text = (stripper.push(rawOut) + stripper.flush()).trim();
  return { text, usedModel: effectiveModel };
}

export function detectLanguageCode(text: string): string {
  return detectTextLanguage(text);
}

export function getTargetLanguageLabel(code: string): string {
  return getLanguageSpec(code).label;
}

export function buildSystemInstruction(targetLang: string, style: string, sourceLang?: string): string {
  return buildTranslationSystemInstruction(targetLang, style, sourceLang);
}
