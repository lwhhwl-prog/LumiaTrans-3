import { useCallback, useEffect, useState } from 'react';
import {
  ALL_QUICK_PROVIDERS,
  DEFAULT_EDGE_VOICE,
  DEFAULT_ENDPOINTS,
  DEFAULT_GEMINI_TTS_ENDPOINT,
  EDGE_TTS_VOICES,
  type ExtensionConfig,
  type ProviderId,
} from '../types';
import { normalizeSourceLang, normalizeTargetLang } from '../shared/languages/index';
import { sanitizeSiteRules } from '../shared/siteRules/index';

export const DEFAULT_CONFIG: ExtensionConfig = {
  provider: 'deepseek',
  geminiModel: 'gemini-3.1-flash-lite',
  deepseekModel: 'deepseek-flash',
  deepseekThinking: 'disabled',
  qwenModel: 'qwen3.8-flash',
  qwenThinking: 'disabled',
  youdaoDomain: 'general',
  customOpenAiModel: 'openai/gpt-4o-mini',
  customOpenAiEndpoint: DEFAULT_ENDPOINTS['custom-openai'],
  customOpenAiTemperature: 0.2,
  customOpenAiThinking: 'disabled',
  streamingEnabled: true,
  dictOverlayWriteback: false,
  geminiEndpoint: DEFAULT_ENDPOINTS.gemini,
  deepseekEndpoint: DEFAULT_ENDPOINTS.deepseek,
  qwenEndpoint: DEFAULT_ENDPOINTS.qwen,
  youdaoEndpoint: DEFAULT_ENDPOINTS.youdao,
  sourceLang: 'auto',
  targetLang: 'zh-CN',
  style: 'natural',
  triggerMode: 'icon',
  theme: 'adaptive',
  popoverFontSize: 14,
  floatingBallEnabled: true,
  siteRules: [],
  ttsEngine: 'edge-tts',
  edgeVoice: DEFAULT_EDGE_VOICE,
  geminiTtsModel: 'gemini-3.8-flash-lite-tts',
  geminiTtsEndpoint: DEFAULT_GEMINI_TTS_ENDPOINT,
  ttsStylePrompt: '',
  voicePersona: 'Kore',
  englishAccent: 'en-US',
  speakingRate: 1.0,
  pitch: 0,
};

const STUDIO_CONFIG_KEY = 'lumina_studio_config_v1';
const STUDIO_THEME_KEY = 'lumina_studio_theme_v1';
const STUDIO_EDGE_TTS_MIGRATED_KEY = 'lumina_tts_default_edge_v1';
const PROVIDER_ORDER_STORAGE_KEY = 'lumina_provider_order_v1';

export function loadSavedConfig(): ExtensionConfig {
  try {
    const raw = window.localStorage.getItem(STUDIO_CONFIG_KEY);
    if (!raw) {
      window.localStorage.setItem(STUDIO_EDGE_TTS_MIGRATED_KEY, '1');
      return DEFAULT_CONFIG;
    }
    const parsed = JSON.parse(raw) as Partial<ExtensionConfig>;
    const validEdgeVoice =
      typeof parsed.edgeVoice === 'string' && EDGE_TTS_VOICES.some((v) => v.id === parsed.edgeVoice)
        ? parsed.edgeVoice
        : DEFAULT_CONFIG.edgeVoice;
    const migratedToEdge = window.localStorage.getItem(STUDIO_EDGE_TTS_MIGRATED_KEY) === '1';
    let resolvedTtsEngine =
      parsed.ttsEngine === 'edge-tts' || parsed.ttsEngine === 'gemini-tts' || parsed.ttsEngine === 'google-cloud-tts'
        ? parsed.ttsEngine
        : DEFAULT_CONFIG.ttsEngine;
    if (!migratedToEdge) {
      resolvedTtsEngine = 'edge-tts';
      window.localStorage.setItem(STUDIO_EDGE_TTS_MIGRATED_KEY, '1');
    }
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      provider:
        parsed.provider &&
        ['gemini', 'deepseek', 'qwen', 'youdao', 'bing', 'google', 'custom-openai'].includes(parsed.provider)
          ? parsed.provider
          : DEFAULT_CONFIG.provider,
      streamingEnabled: parsed.streamingEnabled !== false,
      dictOverlayWriteback: parsed.dictOverlayWriteback === true,
      customOpenAiTemperature: Math.min(2, Math.max(0, Number(parsed.customOpenAiTemperature ?? 0.2))),
      customOpenAiThinking: parsed.customOpenAiThinking === 'enabled' ? 'enabled' : 'disabled',
      sourceLang: normalizeSourceLang(parsed.sourceLang),
      targetLang: normalizeTargetLang(parsed.targetLang, 'zh-CN'),
      englishAccent: parsed.englishAccent === 'en-GB' ? 'en-GB' : 'en-US',
      popoverFontSize: Math.min(20, Math.max(12, Math.round(Number(parsed.popoverFontSize) || 14))),
      floatingBallEnabled: parsed.floatingBallEnabled !== false,
      siteRules: sanitizeSiteRules(parsed.siteRules),
      ttsEngine: resolvedTtsEngine,
      edgeVoice: validEdgeVoice,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export function loadSavedDark(): boolean {
  try {
    const raw = window.localStorage.getItem(STUDIO_THEME_KEY);
    if (raw === 'dark') return true;
    if (raw === 'light') return false;
  } catch {
    // ignore
  }
  return false;
}

export function normalizeProviderOrder(raw: unknown, fallbackLead?: ProviderId): ProviderId[] {
  const out: ProviderId[] = [];
  const seen = new Set<ProviderId>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && ALL_QUICK_PROVIDERS.includes(item as ProviderId) && !seen.has(item as ProviderId)) {
        seen.add(item as ProviderId);
        out.push(item as ProviderId);
      }
    }
  } else if (fallbackLead && ALL_QUICK_PROVIDERS.includes(fallbackLead)) {
    seen.add(fallbackLead);
    out.push(fallbackLead);
  }
  for (const id of ALL_QUICK_PROVIDERS) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function loadSavedProviderOrder(initialProvider: ProviderId): ProviderId[] {
  try {
    const raw = window.localStorage.getItem(PROVIDER_ORDER_STORAGE_KEY);
    if (!raw) return normalizeProviderOrder(null, initialProvider);
    return normalizeProviderOrder(JSON.parse(raw), initialProvider);
  } catch {
    return normalizeProviderOrder(null, initialProvider);
  }
}

function saveProviderOrder(order: ProviderId[]): void {
  try {
    window.localStorage.setItem(PROVIDER_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch {
    // ignore storage errors
  }
}

export function useExtensionConfig() {
  const [config, setConfig] = useState<ExtensionConfig>(() => loadSavedConfig());
  const [providerOrder, setProviderOrder] = useState<ProviderId[]>(() => loadSavedProviderOrder(config.provider));
  const [isDark, setIsDark] = useState<boolean>(() => loadSavedDark());

  useEffect(() => {
    try {
      window.localStorage.setItem(STUDIO_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // ignore quota/private mode errors
    }
  }, [config]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      window.localStorage.setItem(STUDIO_THEME_KEY, isDark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [isDark]);

  const promoteProviderToFront = useCallback((nextProvider: ProviderId) => {
    setProviderOrder((prev) => {
      const next = normalizeProviderOrder([nextProvider, ...prev.filter((id) => id !== nextProvider)]);
      saveProviderOrder(next);
      return next;
    });
  }, []);

  const handleConfigChange = useCallback(
    (patch: Partial<ExtensionConfig>) => {
      setConfig((prev) => ({
        ...prev,
        ...patch,
        ...(patch.sourceLang !== undefined ? { sourceLang: normalizeSourceLang(patch.sourceLang) } : {}),
        ...(patch.targetLang !== undefined
          ? { targetLang: normalizeTargetLang(patch.targetLang, normalizeTargetLang(prev.targetLang)) }
          : {}),
        ...(patch.siteRules !== undefined ? { siteRules: sanitizeSiteRules(patch.siteRules) } : {}),
      }));
    },
    [],
  );

  const handleToggleDark = useCallback(() => {
    setIsDark((d) => !d);
  }, []);

  return {
    config,
    setConfig,
    providerOrder,
    promoteProviderToFront,
    isDark,
    setIsDark,
    handleConfigChange,
    handleToggleDark,
  };
}
