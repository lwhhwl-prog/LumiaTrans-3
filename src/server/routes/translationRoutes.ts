import express from 'express';
import { ThinkingLevel } from '@google/genai';
import {
  DEFAULT_PROVIDER_ENDPOINTS,
  resolveSafeServerEndpoint,
  type ServerProvider,
} from '../../lib/endpointGuard';
import { consumeSseResponseStream, ThinkBlockStripper } from '../../shared/streaming/sseParser';
import {
  normalizeSourceLang,
  normalizeTargetLang,
  resolveTranslationDirection,
} from '../../shared/languages/index';
import {
  deduplicateBatchItems,
  expandDeduplicatedResults,
} from '../../shared/doc/translationAcceleration';
import {
  callBingTranslate,
  callBingTranslateBatch,
  callGoogleFreeTranslate,
  callYoudaoTranslate,
  fetchWithTimeout,
  translateBatchWithGoogleOrFallback,
  translateWithGoogleOrFallback,
} from '../providers/freeProviders';
import {
  ALLOWED_PROVIDERS,
  ALLOWED_STYLES,
  ALLOWED_TARGET_LANGS,
  LruCache,
  ai,
  buildDeepSeekPayload,
  buildQwenPayload,
  buildSystemInstruction,
  detectLanguageCode,
  extractJsonArrayFromLlm,
  getTargetLanguageLabel,
  pickAvailableServerLlm,
  runLlmRawCompletion,
  sanitizeDeepSeekThinking,
  sanitizeModelId,
  sanitizeQwenThinking,
} from '../services/llmService';

interface CachedTranslationPayload {
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  provider: ServerProvider;
  model: string;
  fallbackFrom?: string;
  fallbackNotice?: string;
}

const translateCache = new LruCache<CachedTranslationPayload>(4000, 30 * 60 * 1000);
const inFlightTranslate = new Map<string, Promise<CachedTranslationPayload>>();

export function createTranslationRouter(): express.Router {
  const router = express.Router();

  // Discover available models from a local Ollama / LM Studio gateway (in local dev) or trusted OpenAI-compatible host
  router.post('/api/list-models', async (req, res) => {
    try {
      const rawEndpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
      if (!rawEndpoint) {
        return res.status(400).json({ ok: false, error: '请先填写兼容网关地址（如 http://localhost:11434/v1）' });
      }
      let parsed: URL;
      try {
        parsed = new URL(rawEndpoint);
      } catch {
        return res.status(400).json({ ok: false, error: '网关 URL 格式无效' });
      }
      const isLocalLoopback =
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]');

      let modelsUrl = '';
      if (isLocalLoopback && process.env.NODE_ENV !== 'production') {
        if (parsed.username || parsed.password) {
          return res.status(400).json({ ok: false, error: '网关地址不允许携带内嵌凭据' });
        }
        const effectivePort = parsed.port || '80';
        const appPort = String(process.env.PORT || '3000');
        if (effectivePort === appPort || effectivePort === '3000') {
          return res.status(400).json({ ok: false, error: '不允许探测当前应用自身服务端口' });
        }
        let basePath = parsed.pathname.replace(/\/+$/, '');
        basePath = basePath.replace(/\/chat\/completions$/i, '');
        if (!basePath || basePath === '/') basePath = '/v1';
        modelsUrl = `${parsed.origin}${basePath}/models`;
      } else {
        const check = resolveSafeServerEndpoint('custom-openai', rawEndpoint);
        if (!check.ok) {
          return res.status(400).json({ ok: false, error: check.error });
        }
        modelsUrl = check.url.replace(/\/chat\/completions$/i, '/models');
      }

      const headers: Record<string, string> = { Accept: 'application/json' };
      const envKey = process.env.CUSTOM_OPENAI_API_KEY?.trim();
      if (envKey && !isLocalLoopback) {
        headers.Authorization = `Bearer ${envKey}`;
      }

      const upstream = await fetchWithTimeout(modelsUrl, { method: 'GET', headers }, 8_000);
      if (!upstream.ok) {
        return res.status(upstream.status).json({
          ok: false,
          error: `读取模型列表失败 (HTTP ${upstream.status})`,
        });
      }
      const data = (await upstream.json()) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string; model?: string }>;
      };
      const rawList = Array.isArray(data?.data)
        ? data.data.map((m) => String(m?.id || m?.name || '').trim())
        : Array.isArray(data?.models)
          ? data.models.map((m) => String(m?.id || m?.name || m?.model || '').trim())
          : [];
      const models = Array.from(new Set(rawList.filter(Boolean))).slice(0, 120);
      return res.json({ ok: true, endpoint: modelsUrl, models });
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : '无法连接到模型网关读取列表',
      });
    }
  });

  router.post('/api/test-model', async (req, res) => {
    try {
      const provider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      const endpointCheck = resolveSafeServerEndpoint(provider, req.body?.endpoint);
      if (!endpointCheck.ok) {
        return res.status(400).json({ ok: false, error: endpointCheck.error });
      }

      const startedAt = Date.now();
      const testSystem = '你是一位专业译者。请仅输出译文本身，不要任何解释。';
      const testPrompt = '将 "Hello" 翻译为简体中文。';

      if (provider === 'gemini') {
        if (!process.env.GEMINI_API_KEY) {
          return res.status(424).json({
            ok: false,
            missingEnv: 'GEMINI_API_KEY',
            error: '当前网页预览未配置 GEMINI_API_KEY（可在 Settings > Secrets 中配置）。',
          });
        }
        const rawRequested = sanitizeModelId('gemini', req.body?.model, 'gemini-3.1-flash-lite');
        const wantsMediumThinking = rawRequested.endsWith(':medium');
        const actualModel = wantsMediumThinking ? rawRequested.replace(/:medium$/, '') : rawRequested;

        const config: { systemInstruction: string; thinkingConfig?: { thinkingLevel: ThinkingLevel } } = {
          systemInstruction: testSystem,
        };
        if (actualModel === 'gemini-4-hydrogen') {
          config.thinkingConfig = {
            thinkingLevel: wantsMediumThinking ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
          };
        } else if (actualModel === 'gemini-3.1-flash-lite' || actualModel === 'gemini-3.5-flash-lite') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        }

        const response = await ai.models.generateContent({
          model: actualModel,
          contents: testPrompt,
          config,
        });
        const sampleOutput = (response.text ?? '').trim();
        if (!sampleOutput) {
          return res.status(502).json({ ok: false, error: `模型 ${actualModel} 已响应，但未返回文本内容。` });
        }
        return res.json({
          ok: true,
          provider,
          model: actualModel,
          endpoint: endpointCheck.url,
          latencyMs: Date.now() - startedAt,
          sampleOutput,
        });
      }

      if (provider === 'deepseek') {
        const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
        if (!apiKey) {
          return res.status(424).json({
            ok: false,
            missingEnv: 'DEEPSEEK_API_KEY',
            error: '当前网页预览未配置 DEEPSEEK_API_KEY（请在 Settings > Secrets 配置，或导出 Chrome 插件后在本机设置页填入密钥测试）。',
          });
        }
        const model = sanitizeModelId('deepseek', req.body?.model, 'deepseek-flash');
        const thinkingMode = sanitizeDeepSeekThinking(req.body?.deepseekThinking);
        const upstream = await fetchWithTimeout(endpointCheck.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(
            buildDeepSeekPayload({
              model,
              thinkingMode,
              systemContent: testSystem,
              userContent: testPrompt,
              isProbe: true,
            }),
          ),
        });
        if (!upstream.ok) {
          const detail = await upstream.text().catch(() => '');
          return res.status(upstream.status).json({
            ok: false,
            error: `DeepSeek 连通测试失败 (${upstream.status})：${detail.slice(0, 140)}`,
          });
        }
        const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const sampleOutput = data?.choices?.[0]?.message?.content?.trim() ?? '';
        return res.json({
          ok: true,
          provider,
          model,
          endpoint: endpointCheck.url,
          latencyMs: Date.now() - startedAt,
          sampleOutput: sampleOutput || '你好',
        });
      }

      if (provider === 'qwen') {
        const apiKey = process.env.QWEN_API_KEY?.trim();
        if (!apiKey) {
          return res.status(424).json({
            ok: false,
            missingEnv: 'QWEN_API_KEY',
            error: '当前网页预览未配置 QWEN_API_KEY（请在 Settings > Secrets 配置，或导出 Chrome 插件后在本机设置页填入密钥测试）。',
          });
        }
        const model = sanitizeModelId('qwen', req.body?.model, 'qwen3.8-flash');
        const qwenThinking = sanitizeQwenThinking(req.body?.qwenThinking);
        const isMt = /^qwen-mt/i.test(model);
        const upstream = await fetchWithTimeout(endpointCheck.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(
            buildQwenPayload({
              model,
              thinkingMode: qwenThinking,
              systemContent: testSystem,
              userContent: isMt ? 'Hello' : testPrompt,
              targetLang: 'zh-CN',
              isProbe: true,
            }),
          ),
        });
        if (!upstream.ok) {
          const detail = await upstream.text().catch(() => '');
          return res.status(upstream.status).json({
            ok: false,
            error: `Qwen 连通测试失败 (${upstream.status})：${detail.slice(0, 140)}`,
          });
        }
        const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const sampleOutput = data?.choices?.[0]?.message?.content?.trim() ?? '';
        return res.json({
          ok: true,
          provider,
          model,
          endpoint: endpointCheck.url,
          latencyMs: Date.now() - startedAt,
          sampleOutput: sampleOutput || '你好',
        });
      }

      if (provider === 'youdao') {
        const appKey = process.env.YOUDAO_APP_KEY?.trim();
        const appSecret = process.env.YOUDAO_APP_SECRET?.trim();
        if (!appKey || !appSecret) {
          return res.status(424).json({
            ok: false,
            missingEnv: 'YOUDAO_APP_KEY',
            error: '当前网页预览未配置 YOUDAO_APP_KEY / YOUDAO_APP_SECRET（请在 Settings > Secrets 配置，或导出 Chrome 插件后在设置页填入有道「应用 ID」与「应用密钥」测试）。',
          });
        }
        const domain = sanitizeModelId('youdao', req.body?.model, 'general');
        const sampleOutput = await callYoudaoTranslate({
          text: 'Hello',
          sourceLang: 'en-US',
          targetLang: 'zh-CN',
          domain,
          endpoint: endpointCheck.url,
          appKey,
          appSecret,
        });
        return res.json({
          ok: true,
          provider,
          model: domain,
          endpoint: endpointCheck.url,
          latencyMs: Date.now() - startedAt,
          sampleOutput,
        });
      }

      if (provider === 'bing') {
        const sampleOutput = await callBingTranslate('Hello', 'zh-CN');
        return res.json({
          ok: true,
          provider: 'bing',
          model: 'bing-web-free',
          endpoint: DEFAULT_PROVIDER_ENDPOINTS.bing,
          latencyMs: Date.now() - startedAt,
          sampleOutput,
        });
      }

      if (provider === 'google') {
        try {
          const sampleOutput = await callGoogleFreeTranslate('Hello', 'zh-CN');
          return res.json({
            ok: true,
            provider: 'google',
            model: 'google-gtx-free',
            endpoint: DEFAULT_PROVIDER_ENDPOINTS.google,
            latencyMs: Date.now() - startedAt,
            sampleOutput,
          });
        } catch {
          const sampleOutput = await callBingTranslate('Hello', 'zh-CN');
          return res.json({
            ok: true,
            provider: 'bing',
            fallbackFrom: 'google',
            fallbackNotice: 'Google 暂不可达，已自动切换必应',
            model: 'bing-web-free',
            endpoint: DEFAULT_PROVIDER_ENDPOINTS.bing,
            latencyMs: Date.now() - startedAt,
            sampleOutput,
          });
        }
      }

      if (provider === 'custom-openai') {
        const apiKey = process.env.CUSTOM_OPENAI_API_KEY?.trim() || '';
        if (!apiKey) {
          return res.status(424).json({
            ok: false,
            missingEnv: 'CUSTOM_OPENAI_API_KEY',
            error: '当前网页预览未配置 CUSTOM_OPENAI_API_KEY（导出 Chrome 插件后可在本机设置页自由填入 OpenRouter / SiliconFlow / Ollama 等任意 OpenAI 兼容网关）。',
          });
        }
        const model = sanitizeModelId('custom-openai', req.body?.model, 'openai/gpt-4o-mini');
        const temp = Math.min(2, Math.max(0, Number(req.body?.customOpenAiTemperature ?? 0.2)));
        const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
        const upstream = await fetchWithTimeout(endpointCheck.url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            temperature: temp,
            max_tokens: 64,
            messages: [
              { role: 'system', content: testSystem },
              { role: 'user', content: testPrompt },
            ],
          }),
        });
        if (!upstream.ok) {
          const detail = await upstream.text().catch(() => '');
          return res.status(upstream.status).json({
            ok: false,
            error: `自定义 OpenAI 兼容网关测试失败 (${upstream.status})：${detail.slice(0, 140)}`,
          });
        }
        const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const rawOut = data?.choices?.[0]?.message?.content?.trim() ?? '';
        const stripper = new ThinkBlockStripper();
        const sampleOutput = (stripper.push(rawOut) + stripper.flush()).trim();
        return res.json({
          ok: true,
          provider,
          model,
          endpoint: endpointCheck.url,
          latencyMs: Date.now() - startedAt,
          sampleOutput: sampleOutput || '你好',
        });
      }

      return res.status(400).json({ ok: false, error: '不支持的模型引擎' });
    } catch (error) {
      const rawMsg = error instanceof Error ? error.message : '连通性测试失败';
      const friendly = /503|UNAVAILABLE|high demand/i.test(rawMsg)
        ? '模型服务当前短时高负载（503），请稍后重试或切换其他型号。'
        : /404|NOT_FOUND/i.test(rawMsg)
          ? '模型型号未找到或当前密钥无权限调用该型号，请检查模型名称。'
          : rawMsg;
      return res.status(500).json({ ok: false, error: friendly });
    }
  });

  router.post('/api/translate', async (req, res) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!rawText) {
        return res.status(400).json({ error: '请先划选需要翻译的文字' });
      }
      const text = rawText.slice(0, 4000);
      const provider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      const requestedSource = normalizeSourceLang(req.body?.sourceLang);
      const requestedTarget = normalizeTargetLang(req.body?.targetLang, 'zh-CN');
      const style = ALLOWED_STYLES.has(req.body?.style) ? req.body.style : 'natural';

      const direction = resolveTranslationDirection({
        text,
        sourceLang: requestedSource,
        targetLang: requestedTarget,
        allowAutoFlip: req.body?.allowAutoFlip !== false,
      });
      const sourceLang = direction.sourceLang;
      const resolvedTarget = direction.targetLang;
      const systemInstruction = buildSystemInstruction(resolvedTarget, style, requestedSource === 'auto' ? undefined : sourceLang);
      const startedAt = Date.now();

      const sanitizedModel =
        provider === 'gemini'
          ? sanitizeModelId('gemini', req.body?.model, 'gemini-3.1-flash-lite')
          : provider === 'deepseek'
            ? sanitizeModelId('deepseek', req.body?.model, 'deepseek-flash')
            : provider === 'qwen'
              ? sanitizeModelId('qwen', req.body?.model, 'qwen3.8-flash')
              : provider === 'custom-openai'
                ? sanitizeModelId('custom-openai', req.body?.model, 'openai/gpt-4o-mini')
                : provider === 'bing'
                  ? 'bing-web-free'
                  : provider === 'google'
                    ? 'google-gtx-free'
                    : sanitizeModelId('youdao', req.body?.model, 'general');
      const thinkingTag =
        provider === 'deepseek'
          ? sanitizeDeepSeekThinking(req.body?.deepseekThinking)
          : provider === 'qwen'
            ? sanitizeQwenThinking(req.body?.qwenThinking)
            : provider === 'custom-openai'
              ? (req.body?.customOpenAiThinking === 'enabled' ? 'enabled' : 'disabled')
              : '';

      const customCacheExtra =
        provider === 'custom-openai'
          ? `|${typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : ''}|${Number(req.body?.customOpenAiTemperature ?? 0.2)}`
          : '';
      const translateCacheKey = `${provider}|${sanitizedModel}|${thinkingTag}${customCacheExtra}|${requestedSource}|${resolvedTarget}|${style}|${text}`;
      const cachedTranslation = translateCache.get(translateCacheKey);
      if (cachedTranslation) {
        return res.json({ ...cachedTranslation, elapsedMs: 0, cached: true });
      }

      if (provider === 'gemini' && !process.env.GEMINI_API_KEY) {
        return res.status(424).json({
          missingEnv: 'GEMINI_API_KEY',
          error: 'Gemini 服务密钥未就绪，请检查 Settings > Secrets 配置，或切换免 Key 的「必应 / Google」立即体验。',
        });
      }
      if (provider === 'deepseek' && !process.env.DEEPSEEK_API_KEY?.trim()) {
        return res.status(424).json({
          missingEnv: 'DEEPSEEK_API_KEY',
          error: '当前网页预览未配置 DEEPSEEK_API_KEY。你可以一键切换免 Key 的「必应 / Google」或 Gemini 立即体验，或导出插件后填入个人密钥。',
        });
      }
      if (provider === 'qwen' && !process.env.QWEN_API_KEY?.trim()) {
        return res.status(424).json({
          missingEnv: 'QWEN_API_KEY',
          error: '当前网页预览未配置 QWEN_API_KEY。你可以一键切换免 Key 的「必应 / Google」或 Gemini 立即体验，或导出插件后填入个人密钥。',
        });
      }
      if (provider === 'youdao' && (!process.env.YOUDAO_APP_KEY?.trim() || !process.env.YOUDAO_APP_SECRET?.trim())) {
        return res.status(424).json({
          missingEnv: 'YOUDAO_APP_KEY',
          error: '当前网页预览未配置 YOUDAO_APP_KEY / YOUDAO_APP_SECRET。你可以一键切换免 Key 的「必应 / Google」或 Gemini 立即体验。',
        });
      }
      if (provider === 'custom-openai' && !process.env.CUSTOM_OPENAI_API_KEY?.trim()) {
        return res.status(424).json({
          missingEnv: 'CUSTOM_OPENAI_API_KEY',
          error: '当前网页预览未配置 CUSTOM_OPENAI_API_KEY（导出 Chrome 插件后可在本机设置页直接填入第三方 OpenAI 兼容密钥）。',
        });
      }

      const endpointCheck =
        provider === 'gemini' || provider === 'bing' || provider === 'google'
          ? null
          : resolveSafeServerEndpoint(provider, req.body?.endpoint);
      if (endpointCheck && !endpointCheck.ok) {
        return res.status(400).json({ error: endpointCheck.error });
      }

      const existingInFlight = inFlightTranslate.get(translateCacheKey);
      if (existingInFlight) {
        const result = await existingInFlight;
        return res.json({ ...result, elapsedMs: Date.now() - startedAt, cached: true });
      }

      const task = (async (): Promise<CachedTranslationPayload> => {
        if (provider === 'gemini') {
          const wantsMediumThinking = sanitizedModel.endsWith(':medium');
          const requestedModel = wantsMediumThinking ? sanitizedModel.replace(/:medium$/, '') : sanitizedModel;
          const fallbackPool = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
          const candidateModels = [requestedModel, ...fallbackPool.filter((m) => m !== requestedModel)];

          const callGeminiModel = async (targetModel: string) => {
            const config: { systemInstruction: string; thinkingConfig?: { thinkingLevel: ThinkingLevel } } = {
              systemInstruction,
            };
            if (targetModel === 'gemini-4-hydrogen') {
              config.thinkingConfig = {
                thinkingLevel: wantsMediumThinking ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
              };
            } else if (targetModel === 'gemini-3.1-flash-lite' || targetModel === 'gemini-3.5-flash-lite') {
              config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
            }
            return ai.models.generateContent({
              model: targetModel,
              contents: text,
              config,
            });
          };

          const isRetryableError = (err: unknown): boolean => {
            const msg = err instanceof Error ? err.message : String(err);
            return /503|429|404|UNAVAILABLE|NOT_FOUND|RESOURCE_EXHAUSTED|high demand|overloaded/i.test(msg);
          };

          let lastError: unknown = null;
          let usedModel = requestedModel;
          let translatedText = '';

          for (let i = 0; i < candidateModels.length; i++) {
            const candidate = candidateModels[i];
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                const response = await callGeminiModel(candidate);
                translatedText = (response.text ?? '').trim();
                if (translatedText) {
                  usedModel = candidate;
                  break;
                }
              } catch (err) {
                lastError = err;
                if (!isRetryableError(err)) throw err;
                if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
              }
            }
            if (translatedText) break;
          }

          if (!translatedText) {
            const rawMsg = lastError instanceof Error ? lastError.message : 'Gemini 服务当前负载较高，请稍后重试。';
            const friendly = /503|UNAVAILABLE|high demand/i.test(rawMsg)
              ? 'Gemini 当前短时高负载（503），已自动重试与备用切换，请几秒后再试一次。'
              : rawMsg;
            throw Object.assign(new Error(friendly), { statusCode: 503 });
          }

          const payload: CachedTranslationPayload = {
            translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: 'gemini',
            model: usedModel,
            fallbackFrom: usedModel !== requestedModel ? requestedModel : undefined,
          };
          translateCache.set(translateCacheKey, payload);
          return payload;
        }

        if (provider === 'deepseek') {
          const apiKey = process.env.DEEPSEEK_API_KEY!.trim();
          const upstream = await fetchWithTimeout(endpointCheck!.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(
              buildDeepSeekPayload({
                model: sanitizedModel,
                thinkingMode: thinkingTag as 'disabled' | 'low' | 'high' | 'max',
                systemContent: systemInstruction,
                userContent: text,
              }),
            ),
          });
          if (!upstream.ok) {
            throw Object.assign(new Error(`DeepSeek 接口返回状态 ${upstream.status}`), { statusCode: upstream.status });
          }
          const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const rawOut = data?.choices?.[0]?.message?.content?.trim() ?? '';
          const stripper = new ThinkBlockStripper();
          const translatedText = (stripper.push(rawOut) + stripper.flush()).trim();
          const payload: CachedTranslationPayload = {
            translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: 'deepseek',
            model: sanitizedModel,
          };
          if (translatedText) translateCache.set(translateCacheKey, payload);
          return payload;
        }

        if (provider === 'qwen') {
          const apiKey = process.env.QWEN_API_KEY!.trim();
          const upstream = await fetchWithTimeout(endpointCheck!.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(
              buildQwenPayload({
                model: sanitizedModel,
                thinkingMode: thinkingTag as 'disabled' | 'enabled',
                systemContent: systemInstruction,
                userContent: text,
                targetLang: resolvedTarget,
              }),
            ),
          });
          if (!upstream.ok) {
            throw Object.assign(new Error(`Qwen 接口返回状态 ${upstream.status}`), { statusCode: upstream.status });
          }
          const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const rawOut = data?.choices?.[0]?.message?.content?.trim() ?? '';
          const stripper = new ThinkBlockStripper();
          const translatedText = (stripper.push(rawOut) + stripper.flush()).trim();
          const payload: CachedTranslationPayload = {
            translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: 'qwen',
            model: sanitizedModel,
          };
          if (translatedText) translateCache.set(translateCacheKey, payload);
          return payload;
        }

        if (provider === 'custom-openai') {
          const apiKey = process.env.CUSTOM_OPENAI_API_KEY?.trim() || '';
          const temp = Math.min(2, Math.max(0, Number(req.body?.customOpenAiTemperature ?? 0.2)));
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
          const upstream = await fetchWithTimeout(endpointCheck!.url, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: sanitizedModel,
              temperature: temp,
              messages: [
                { role: 'system', content: systemInstruction },
                { role: 'user', content: text },
              ],
            }),
          });
          if (!upstream.ok) {
            throw Object.assign(new Error(`自定义 OpenAI 兼容网关返回状态 ${upstream.status}`), { statusCode: upstream.status });
          }
          const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const rawOut = data?.choices?.[0]?.message?.content?.trim() ?? '';
          const stripper = new ThinkBlockStripper();
          const translatedText = (stripper.push(rawOut) + stripper.flush()).trim();
          const payload: CachedTranslationPayload = {
            translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: 'custom-openai',
            model: sanitizedModel,
          };
          if (translatedText) translateCache.set(translateCacheKey, payload);
          return payload;
        }

        if (provider === 'bing') {
          const translatedText = await callBingTranslate(text, resolvedTarget);
          const payload: CachedTranslationPayload = {
            translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: 'bing',
            model: 'bing-web-free',
          };
          translateCache.set(translateCacheKey, payload);
          return payload;
        }

        if (provider === 'google') {
          const outcome = await translateWithGoogleOrFallback(text, resolvedTarget);
          const payload: CachedTranslationPayload = {
            translatedText: outcome.translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: outcome.provider,
            model: outcome.model,
            fallbackFrom: outcome.fallbackFrom,
            fallbackNotice: outcome.fallbackNotice,
          };
          if (!outcome.fallbackFrom) {
            translateCache.set(translateCacheKey, payload);
          }
          return payload;
        }

        const translatedText = await callYoudaoTranslate({
          text,
          sourceLang,
          targetLang: resolvedTarget,
          domain: sanitizedModel,
          endpoint: endpointCheck!.url,
          appKey: process.env.YOUDAO_APP_KEY!.trim(),
          appSecret: process.env.YOUDAO_APP_SECRET!.trim(),
        });
        const payload: CachedTranslationPayload = {
          translatedText,
          sourceLang,
          targetLang: resolvedTarget,
          provider: 'youdao',
          model: sanitizedModel,
        };
        translateCache.set(translateCacheKey, payload);
        return payload;
      })();

      inFlightTranslate.set(translateCacheKey, task);
      try {
        const result = await task;
        return res.json({
          ...result,
          elapsedMs: Date.now() - startedAt,
          cached: false,
        });
      } finally {
        inFlightTranslate.delete(translateCacheKey);
      }
    } catch (error) {
      const statusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error && typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;
      const message = error instanceof Error ? error.message : '翻译请求失败';
      return res.status(statusCode).json({ error: message });
    }
  });

  // SSE Streaming Translation Endpoint (token-by-token streaming with <think> & reasoning_content stripping)
  router.post('/api/translate-stream', async (req, res) => {
    const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!rawText) {
      return res.status(400).json({ error: '请先划选需要翻译的文字' });
    }
    const text = rawText.slice(0, 4000);
    const provider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
    const requestedSource = normalizeSourceLang(req.body?.sourceLang);
    const requestedTarget = normalizeTargetLang(req.body?.targetLang, 'zh-CN');
    const style = ALLOWED_STYLES.has(req.body?.style) ? req.body.style : 'natural';
    const direction = resolveTranslationDirection({
      text,
      sourceLang: requestedSource,
      targetLang: requestedTarget,
      allowAutoFlip: req.body?.allowAutoFlip !== false,
    });
    const sourceLang = direction.sourceLang;
    const resolvedTarget = direction.targetLang;
    const systemInstruction = buildSystemInstruction(resolvedTarget, style, requestedSource === 'auto' ? undefined : sourceLang);
    const startedAt = Date.now();

    const sanitizedModel =
      provider === 'gemini'
        ? sanitizeModelId('gemini', req.body?.model, 'gemini-3.1-flash-lite')
        : provider === 'deepseek'
          ? sanitizeModelId('deepseek', req.body?.model, 'deepseek-flash')
          : provider === 'qwen'
            ? sanitizeModelId('qwen', req.body?.model, 'qwen3.8-flash')
            : provider === 'custom-openai'
              ? sanitizeModelId('custom-openai', req.body?.model, 'openai/gpt-4o-mini')
              : provider === 'bing'
                ? 'bing-web-free'
                : provider === 'google'
                  ? 'google-gtx-free'
                  : sanitizeModelId('youdao', req.body?.model, 'general');

    const thinkingTag =
      provider === 'deepseek'
        ? sanitizeDeepSeekThinking(req.body?.deepseekThinking)
        : provider === 'qwen'
          ? sanitizeQwenThinking(req.body?.qwenThinking)
          : provider === 'custom-openai'
            ? (req.body?.customOpenAiThinking === 'enabled' ? 'enabled' : 'disabled')
            : '';
    const customCacheExtra =
      provider === 'custom-openai'
        ? `|${typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : ''}|${Number(req.body?.customOpenAiTemperature ?? 0.2)}`
        : '';
    const translateCacheKey = `${provider}|${sanitizedModel}|${thinkingTag}${customCacheExtra}|${requestedSource}|${resolvedTarget}|${style}|${text}`;

    // Pre-flight env checks (return JSON 424 so client shows missingEnv prompt cleanly)
    if (provider === 'gemini' && !process.env.GEMINI_API_KEY) {
      return res.status(424).json({ missingEnv: 'GEMINI_API_KEY', error: 'Gemini 服务密钥未就绪。' });
    }
    if (provider === 'deepseek' && !process.env.DEEPSEEK_API_KEY?.trim()) {
      return res.status(424).json({ missingEnv: 'DEEPSEEK_API_KEY', error: '当前网页预览未配置 DEEPSEEK_API_KEY。' });
    }
    if (provider === 'qwen' && !process.env.QWEN_API_KEY?.trim()) {
      return res.status(424).json({ missingEnv: 'QWEN_API_KEY', error: '当前网页预览未配置 QWEN_API_KEY。' });
    }
    if (provider === 'custom-openai' && !process.env.CUSTOM_OPENAI_API_KEY?.trim()) {
      return res.status(424).json({ missingEnv: 'CUSTOM_OPENAI_API_KEY', error: '当前网页预览未配置 CUSTOM_OPENAI_API_KEY。' });
    }
    if (provider === 'youdao' && (!process.env.YOUDAO_APP_KEY?.trim() || !process.env.YOUDAO_APP_SECRET?.trim())) {
      return res.status(424).json({
        missingEnv: 'YOUDAO_APP_KEY / YOUDAO_APP_SECRET',
        error: '当前网页预览未配置有道智云密钥（YOUDAO_APP_KEY / YOUDAO_APP_SECRET）。',
      });
    }

    const endpointCheck =
      provider === 'gemini' || provider === 'bing' || provider === 'google'
        ? null
        : resolveSafeServerEndpoint(provider, req.body?.endpoint);
    if (endpointCheck && !endpointCheck.ok) {
      return res.status(400).json({ error: endpointCheck.error });
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const clientAbort = new AbortController();
    const handleClientClose = () => {
      if (!res.writableEnded && !clientAbort.signal.aborted) {
        clientAbort.abort();
      }
    };
    res.on('close', handleClientClose);

    const sendEvent = (eventName: string, payload: unknown) => {
      if (res.writableEnded || clientAbort.signal.aborted) return;
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const cachedHit = translateCache.get(translateCacheKey);
    if (cachedHit) {
      sendEvent('delta', { delta: cachedHit.translatedText });
      sendEvent('done', { ...cachedHit, elapsedMs: 0, cached: true });
      return res.end();
    }

    try {
      if (provider === 'gemini') {
        const wantsMediumThinking = sanitizedModel.endsWith(':medium');
        const actualModel = wantsMediumThinking ? sanitizedModel.replace(/:medium$/, '') : sanitizedModel;
        const gConfig: { systemInstruction: string; thinkingConfig?: { thinkingLevel: ThinkingLevel } } = {
          systemInstruction,
        };
        if (actualModel === 'gemini-4-hydrogen') {
          gConfig.thinkingConfig = { thinkingLevel: wantsMediumThinking ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW };
        } else if (actualModel === 'gemini-3.1-flash-lite' || actualModel === 'gemini-3.5-flash-lite') {
          gConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        }
        const stream = await ai.models.generateContentStream({
          model: actualModel,
          contents: text,
          config: gConfig,
        });
        const stripper = new ThinkBlockStripper();
        let fullText = '';
        for await (const chunk of stream) {
          if (clientAbort.signal.aborted || res.writableEnded) {
            return;
          }
          const piece = stripper.push(chunk.text ?? '');
          if (piece) {
            fullText += piece;
            sendEvent('delta', { delta: piece });
          }
        }
        if (clientAbort.signal.aborted || res.writableEnded) {
          return;
        }
        const tail = stripper.flush();
        if (tail) {
          fullText += tail;
          sendEvent('delta', { delta: tail });
        }
        const translatedText = fullText.trim();
        const payload: CachedTranslationPayload = {
          translatedText,
          sourceLang,
          targetLang: resolvedTarget,
          provider: 'gemini',
          model: actualModel,
        };
        if (translatedText) translateCache.set(translateCacheKey, payload);
        sendEvent('done', { ...payload, elapsedMs: Date.now() - startedAt, cached: false });
        return res.end();
      }

      if (provider === 'deepseek' || provider === 'qwen' || provider === 'custom-openai') {
        const apiKey =
          provider === 'deepseek'
            ? process.env.DEEPSEEK_API_KEY!.trim()
            : provider === 'qwen'
              ? process.env.QWEN_API_KEY!.trim()
              : process.env.CUSTOM_OPENAI_API_KEY?.trim() || '';
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

        const reqPayload =
          provider === 'deepseek'
            ? {
                ...buildDeepSeekPayload({
                  model: sanitizedModel,
                  thinkingMode: thinkingTag as 'disabled' | 'low' | 'high' | 'max',
                  systemContent: systemInstruction,
                  userContent: text,
                }),
                stream: true,
              }
            : provider === 'qwen'
              ? {
                  ...buildQwenPayload({
                    model: sanitizedModel,
                    thinkingMode: thinkingTag as 'disabled' | 'enabled',
                    systemContent: systemInstruction,
                    userContent: text,
                    targetLang: resolvedTarget,
                  }),
                  stream: true,
                }
              : (() => {
                  const rawTemp = Number(req.body?.customOpenAiTemperature ?? 0.2);
                  const safeTemp = Number.isFinite(rawTemp) ? Math.min(2, Math.max(0, rawTemp)) : 0.2;
                  return {
                    model: sanitizedModel,
                    temperature: safeTemp,
                    stream: true,
                    ...(thinkingTag === 'enabled' ? { enable_thinking: true } : {}),
                    messages: [
                      { role: 'system', content: systemInstruction },
                      { role: 'user', content: text },
                    ],
                  };
                })();

        const upstream = await fetchWithTimeout(endpointCheck!.url, {
          method: 'POST',
          headers,
          body: JSON.stringify(reqPayload),
          signal: clientAbort.signal,
        });
        if (!upstream.ok || !upstream.body) {
          sendEvent('error', { error: `模型接口返回状态 ${upstream.status}` });
          return res.end();
        }
        const result = await consumeSseResponseStream(upstream.body, 'openai', (delta) => {
          sendEvent('delta', { delta });
        });
        if (clientAbort.signal.aborted || res.writableEnded) {
          return;
        }
        const translatedText = result.fullText.trim();
        const payload: CachedTranslationPayload = {
          translatedText,
          sourceLang,
          targetLang: resolvedTarget,
          provider,
          model: sanitizedModel,
        };
        if (translatedText) translateCache.set(translateCacheKey, payload);
        sendEvent('done', { ...payload, elapsedMs: Date.now() - startedAt, cached: false });
        return res.end();
      }

      // Non-streaming fallback for bing/google/youdao with circuit-breaker health awareness
      if (provider === 'bing') {
        const translatedText = await callBingTranslate(text, resolvedTarget);
        const payload: CachedTranslationPayload = {
          translatedText,
          sourceLang,
          targetLang: resolvedTarget,
          provider: 'bing',
          model: 'bing-web-free',
        };
        if (translatedText) translateCache.set(translateCacheKey, payload);
        sendEvent('delta', { delta: translatedText });
        sendEvent('done', {
          ...payload,
          elapsedMs: Date.now() - startedAt,
          cached: false,
        });
        return res.end();
      }
      if (provider === 'google') {
        const outcome = await translateWithGoogleOrFallback(text, resolvedTarget);
        const payload: CachedTranslationPayload = {
          translatedText: outcome.translatedText,
          sourceLang,
          targetLang: resolvedTarget,
          provider: outcome.provider,
          model: outcome.model,
          fallbackFrom: outcome.fallbackFrom,
          fallbackNotice: outcome.fallbackNotice,
        };
        if (!outcome.fallbackFrom && outcome.translatedText) {
          translateCache.set(translateCacheKey, payload);
        }
        sendEvent('delta', { delta: outcome.translatedText });
        sendEvent('done', {
          ...payload,
          elapsedMs: Date.now() - startedAt,
          cached: false,
        });
        return res.end();
      }
      const ydText = await callYoudaoTranslate({
        text,
        sourceLang,
        targetLang: resolvedTarget,
        domain: sanitizedModel,
        endpoint: endpointCheck!.url,
        appKey: process.env.YOUDAO_APP_KEY?.trim() || '',
        appSecret: process.env.YOUDAO_APP_SECRET?.trim() || '',
      });
      const ydPayload: CachedTranslationPayload = {
        translatedText: ydText,
        sourceLang,
        targetLang: resolvedTarget,
        provider: 'youdao',
        model: sanitizedModel,
      };
      if (ydText) translateCache.set(translateCacheKey, ydPayload);
      sendEvent('delta', { delta: ydText });
      sendEvent('done', {
        ...ydPayload,
        elapsedMs: Date.now() - startedAt,
        cached: false,
      });
      return res.end();
    } catch (err) {
      if (clientAbort.signal.aborted || res.writableEnded) {
        return;
      }
      const message = err instanceof Error ? err.message : '流式翻译失败';
      sendEvent('error', { error: message });
      return res.end();
    } finally {
      res.off('close', handleClientClose);
    }
  });

  // Sentence-aligned batch translation for Bilingual Document Reader
  router.post('/api/translate-batch', async (req, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      const items: Array<{ id: string; text: string }> = rawItems
        .slice(0, 40)
        .map((it: unknown) => {
          const obj = it && typeof it === 'object' ? (it as { id?: unknown; text?: unknown }) : {};
          return {
            id: typeof obj.id === 'string' ? obj.id.trim().slice(0, 64) : '',
            text: typeof obj.text === 'string' ? obj.text.trim().slice(0, 1500) : '',
          };
        })
        .filter((it: { id: string; text: string }) => it.id && it.text);

      if (items.length === 0) {
        return res.status(400).json({ error: '缺少待翻译句子列表' });
      }

      const requestedProvider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      const requestedSource = normalizeSourceLang(req.body?.sourceLang);
      const requestedTarget = ALLOWED_TARGET_LANGS.has(req.body?.targetLang) ? req.body.targetLang : 'zh-CN';
      const style = ALLOWED_STYLES.has(req.body?.style) ? req.body.style : 'natural';
      const startedAt = Date.now();

      // Auto-fallback strictly in deepseek -> gemini -> qwen order if chosen provider key is missing in env
      let provider: ServerProvider = requestedProvider;
      const requestedMissingKey =
        (provider === 'deepseek' && !process.env.DEEPSEEK_API_KEY?.trim()) ||
        (provider === 'gemini' && !process.env.GEMINI_API_KEY?.trim()) ||
        (provider === 'qwen' && !process.env.QWEN_API_KEY?.trim()) ||
        (provider === 'custom-openai' && !process.env.CUSTOM_OPENAI_API_KEY?.trim()) ||
        (provider === 'youdao' && (!process.env.YOUDAO_APP_KEY?.trim() || !process.env.YOUDAO_APP_SECRET?.trim()));
      if (requestedMissingKey) {
        const fallbackLlm = pickAvailableServerLlm(requestedProvider);
        if (fallbackLlm) provider = fallbackLlm;
      }

      const sanitizedModel =
        provider === 'gemini'
          ? sanitizeModelId('gemini', provider === requestedProvider ? req.body?.model : undefined, 'gemini-3.1-flash-lite')
          : provider === 'deepseek'
            ? sanitizeModelId('deepseek', provider === requestedProvider ? req.body?.model : undefined, 'deepseek-flash')
            : provider === 'qwen'
              ? sanitizeModelId('qwen', provider === requestedProvider ? req.body?.model : undefined, 'qwen3.8-flash')
              : provider === 'custom-openai'
                ? sanitizeModelId('custom-openai', provider === requestedProvider ? req.body?.model : undefined, 'openai/gpt-4o-mini')
                : provider === 'bing'
                  ? 'bing-web-free'
                  : provider === 'google'
                    ? 'google-gtx-free'
                    : sanitizeModelId('youdao', provider === requestedProvider ? req.body?.model : undefined, 'general');
      const deepseekThinking = sanitizeDeepSeekThinking(req.body?.deepseekThinking);
      const qwenThinking = sanitizeQwenThinking(req.body?.qwenThinking);
      const customOpenAiThinking: 'disabled' | 'enabled' =
        req.body?.customOpenAiThinking === 'enabled' ? 'enabled' : 'disabled';
      const customOpenAiTemperature = Math.min(2, Math.max(0, Number(req.body?.customOpenAiTemperature ?? 0.2)));
      const thinkingTag =
        provider === 'deepseek'
          ? deepseekThinking
          : provider === 'qwen'
            ? qwenThinking
            : provider === 'custom-openai'
              ? customOpenAiThinking
              : '';
      const customCacheExtra =
        provider === 'custom-openai'
          ? `|${provider === requestedProvider && typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : ''}|${customOpenAiTemperature}`
          : '';
      const makeBatchCacheKey = (prov: ServerProvider, mod: string, txt: string) =>
        `${prov}|${mod}|${prov === provider ? thinkingTag : ''}${prov === 'custom-openai' ? customCacheExtra : ''}|${requestedSource}|${requestedTarget}|${style}|${txt}`;

      const results: Record<string, string> = {};
      const uncachedRaw: Array<{ id: string; text: string }> = [];
      for (const item of items) {
        const key = makeBatchCacheKey(provider, sanitizedModel, item.text);
        const hit = translateCache.get(key);
        if (hit?.translatedText) {
          results[item.id] = hit.translatedText;
        } else {
          uncachedRaw.push(item);
        }
      }

      if (uncachedRaw.length === 0) {
        return res.json({
          results,
          provider,
          model: sanitizedModel,
          elapsedMs: 0,
          cachedCount: items.length,
        });
      }

      const { uniqueItems: uncached, duplicateIdsByRepresentative } = deduplicateBatchItems(uncachedRaw);

      const endpointCheck =
        provider === 'gemini' || provider === 'bing' || provider === 'google'
          ? null
          : resolveSafeServerEndpoint(
              provider,
              provider === requestedProvider ? req.body?.endpoint : undefined,
            );
      if (endpointCheck && !endpointCheck.ok) {
        return res.status(400).json({ error: endpointCheck.error });
      }

      const targetLabel = getTargetLanguageLabel(requestedTarget);
      const sourceDirective =
        requestedSource !== 'auto'
          ? `源语言为${getTargetLanguageLabel(requestedSource)}，`
          : '';
      const styleHint =
        style === 'academic'
          ? '学术严谨风格'
          : style === 'business'
            ? '商务正式风格'
            : style === 'concise'
              ? '精炼直白风格'
              : '自然流畅、地道易读的风格';

      let usedModel = sanitizedModel;
      let batchFallbackNotice: string | undefined;

      if (provider === 'bing') {
        const translatedList = await callBingTranslateBatch(
          uncached.map((it) => it.text),
          requestedTarget,
        );
        uncached.forEach((item, idx) => {
          const t = translatedList[idx] || item.text;
          results[item.id] = t;
          const key = makeBatchCacheKey('bing', 'bing-web-free', item.text);
          translateCache.set(key, {
            translatedText: t,
            sourceLang: requestedSource !== 'auto' ? requestedSource : detectLanguageCode(item.text),
            targetLang: requestedTarget,
            provider: 'bing',
            model: 'bing-web-free',
          });
        });
      } else if (provider === 'google') {
        const outcome = await translateBatchWithGoogleOrFallback(
          uncached.map((it) => it.text),
          requestedTarget,
        );
        provider = outcome.provider;
        usedModel = outcome.model;
        batchFallbackNotice = outcome.fallbackNotice;
        uncached.forEach((item, idx) => {
          const t = outcome.translations[idx] || item.text;
          results[item.id] = t;
          if (!outcome.fallbackFrom) {
            const key = makeBatchCacheKey('google', 'google-gtx-free', item.text);
            translateCache.set(key, {
              translatedText: t,
              sourceLang: requestedSource !== 'auto' ? requestedSource : detectLanguageCode(item.text),
              targetLang: requestedTarget,
              provider: 'google',
              model: 'google-gtx-free',
            });
          }
        });
      } else if (provider === 'youdao') {
        const appKey = process.env.YOUDAO_APP_KEY?.trim();
        const appSecret = process.env.YOUDAO_APP_SECRET?.trim();
        if (!appKey || !appSecret) {
          return res.status(424).json({ missingEnv: 'YOUDAO_APP_KEY', error: '当前网页预览未配置有道翻译密钥。' });
        }
        const batchOut: Array<{ id: string; text: string; t: string }> = new Array(uncached.length);
        const concurrency = Math.min(4, uncached.length);
        let ydCursor = 0;
        const ydWorker = async () => {
          while (ydCursor < uncached.length) {
            const idx = ydCursor++;
            const item = uncached[idx];
            const srcLang = requestedSource !== 'auto' ? requestedSource : detectLanguageCode(item.text);
            const t = await callYoudaoTranslate({
              text: item.text,
              sourceLang: srcLang,
              targetLang: requestedTarget,
              domain: sanitizedModel,
              endpoint: endpointCheck!.url,
              appKey,
              appSecret,
            });
            batchOut[idx] = { id: item.id, text: item.text, t };
          }
        };
        await Promise.all(Array.from({ length: concurrency }, () => ydWorker()));
        for (const row of batchOut) {
          results[row.id] = row.t;
          const key = makeBatchCacheKey(provider, sanitizedModel, row.text);
          translateCache.set(key, {
            translatedText: row.t,
            sourceLang: requestedSource !== 'auto' ? requestedSource : detectLanguageCode(row.text),
            targetLang: requestedTarget,
            provider,
            model: sanitizedModel,
          });
        }
      } else {
        const systemContent = [
          `你是一位专业双语文档译者。${sourceDirective}请将用户提供的句子 JSON 数组翻译为${targetLabel}（${styleHint}）。`,
          '严格要求：',
          '1. 结合上下文保持同一段落内术语统一、行文连贯自然。',
          '2. 必须严格输出合法 JSON 数组，格式为 [{"id":"原id","t":"译文"}, ...]，条目数量与 id 必须与输入 100% 一一对应，禁止合并或遗漏任何句子。',
          '3. 不要输出任何 Markdown 标记、前缀、后缀或解释文字。',
        ].join('\n');

        const userContent = JSON.stringify(uncached.map((it) => ({ id: it.id, text: it.text })));
        const completion = await runLlmRawCompletion({
          provider,
          model: sanitizedModel,
          endpointUrl: endpointCheck?.url || '',
          systemContent,
          userContent,
          deepseekThinking,
          qwenThinking,
          customOpenAiTemperature,
          customOpenAiThinking,
          targetLang: requestedTarget,
        });
        usedModel = completion.usedModel;

        const parsed = extractJsonArrayFromLlm(completion.text);
        const mapped = new Map<string, string>();
        if (parsed) {
          parsed.forEach((entry, idx) => {
            const id = typeof entry?.id === 'string' ? entry.id : uncached[idx]?.id;
            const tr = typeof entry?.t === 'string' ? entry.t.trim() : typeof entry?.translation === 'string' ? entry.translation.trim() : '';
            if (id && tr) mapped.set(id, tr);
          });
        }

        // Fill matched items immediately and recover any missing items with bounded concurrency (3) + caching
        const omittedItems: Array<{ id: string; text: string }> = [];
        for (const item of uncached) {
          const t = mapped.get(item.id);
          if (t) {
            results[item.id] = t;
            const key = makeBatchCacheKey(provider, sanitizedModel, item.text);
            translateCache.set(key, {
              translatedText: t,
              sourceLang: requestedSource !== 'auto' ? requestedSource : detectLanguageCode(item.text),
              targetLang: requestedTarget,
              provider,
              model: usedModel,
            });
          } else {
            omittedItems.push(item);
          }
        }
        if (omittedItems.length > 0) {
          const llmProvider = provider;
          let missCursor = 0;
          const missConcurrency = Math.min(3, omittedItems.length);
          const missWorker = async () => {
            while (missCursor < omittedItems.length) {
              const item = omittedItems[missCursor++];
              const singleComp = await runLlmRawCompletion({
                provider: llmProvider,
                model: sanitizedModel,
                endpointUrl: endpointCheck?.url || '',
                systemContent: buildSystemInstruction(
                  requestedTarget,
                  style,
                  requestedSource === 'auto' ? undefined : requestedSource,
                ),
                userContent: item.text,
                deepseekThinking,
                qwenThinking,
                customOpenAiTemperature,
                customOpenAiThinking,
                targetLang: requestedTarget,
              });
              const tr = singleComp.text || item.text;
              results[item.id] = tr;
              if (singleComp.text) {
                const key = makeBatchCacheKey(provider, sanitizedModel, item.text);
                translateCache.set(key, {
                  translatedText: tr,
                  sourceLang: requestedSource !== 'auto' ? requestedSource : detectLanguageCode(item.text),
                  targetLang: requestedTarget,
                  provider,
                  model: singleComp.usedModel || usedModel,
                });
              }
            }
          };
          await Promise.all(Array.from({ length: missConcurrency }, () => missWorker()));
        }
      }

      const expandedResults = expandDeduplicatedResults(results, duplicateIdsByRepresentative);

      return res.json({
        results: expandedResults,
        provider,
        model: usedModel,
        elapsedMs: Date.now() - startedAt,
        cachedCount: items.length - uncachedRaw.length,
        dedupedCount: uncachedRaw.length - uncached.length,
        autoFallback: provider !== requestedProvider ? requestedProvider : undefined,
        fallbackTo: provider !== requestedProvider ? provider : undefined,
        fallbackNotice: batchFallbackNotice,
      });
    } catch (error) {
      const statusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error && typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;
      const message = error instanceof Error ? error.message : '批量文档翻译失败';
      return res.status(statusCode).json({ error: message });
    }
  });

  return router;
}
