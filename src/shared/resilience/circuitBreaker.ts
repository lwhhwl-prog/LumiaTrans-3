/**
 * Lumina Translate — Shared Provider Resilience & Circuit Breaker Tracker
 * Monitors unofficial free translation/dictionary channels (Bing, Google, Free Dict)
 * with rolling failure tracking, structured error categorization, and cooldown windows.
 */

export type ProviderErrorCategory =
  | 'timeout'
  | 'rate_limit'
  | 'geo_blocked'
  | 'auth'
  | 'format_changed'
  | 'network'
  | 'unknown';

export interface ClassifiedProviderError {
  category: ProviderErrorCategory;
  shortReason: string;
  userHint: string;
  retryable: boolean;
}

export interface ChannelHealthRecord {
  channel: string;
  status: 'healthy' | 'degraded' | 'open';
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  cooldownUntil: number;
  cooldownRemainingSec: number;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  avgLatencyMs: number | null;
  lastErrorCategory: ProviderErrorCategory | null;
  lastErrorReason: string | null;
}

interface InternalChannelState {
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  cooldownUntil: number;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  latencySum: number;
  latencySamples: number;
  lastErrorCategory: ProviderErrorCategory | null;
  lastErrorReason: string | null;
}

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  defaultCooldownMs?: number;
  rateLimitCooldownMs?: number;
}

export function classifyProviderError(
  err: unknown,
  statusCode?: number,
): ClassifiedProviderError {
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = msg.toLowerCase();

  if (statusCode === 429 || /\b429\b|rate.?limit|too many requests|quota/i.test(lower)) {
    return {
      category: 'rate_limit',
      shortReason: '触发限流',
      userHint: '通道当前请求较频繁，已进入短暂冷却并自动尝试备用通道。',
      retryable: true,
    };
  }
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /\b401\b|\b403\b|unauthorized|api key|invalid.?key|permission/i.test(lower)
  ) {
    return {
      category: 'auth',
      shortReason: '鉴权或访问受限',
      userHint: '上游拒绝访问或凭据无效，请检查密钥配置或切换免费必应通道。',
      retryable: false,
    };
  }
  if (
    /abort|timeout|timed out|超时|etimedout/i.test(lower)
  ) {
    return {
      category: 'timeout',
      shortReason: '网络超时',
      userHint: '上游响应超时，已自动切换备用健康通道。',
      retryable: true,
    };
  }
  if (
    /enotfound|econnrefused|econnreset|fetch failed|network|socket|tls|不可达/i.test(lower)
  ) {
    return {
      category: 'geo_blocked',
      shortReason: '网络不可达',
      userHint: '当前网络环境无法直连该通道，已自动切换备用通道。',
      retryable: true,
    };
  }
  if (
    /json|parse|返回格式|ig\/token|empty|未返回/i.test(lower)
  ) {
    return {
      category: 'format_changed',
      shortReason: '上游返回格式异常',
      userHint: '公开接口响应格式发生波动，已自动切换备用通道。',
      retryable: true,
    };
  }
  return {
    category: 'unknown',
    shortReason: '服务临时异常',
    userHint: msg ? msg.slice(0, 140) : '上游接口暂时不可用，请稍后重试或切换引擎。',
    retryable: true,
  };
}

export class ProviderCircuitBreaker {
  private readonly states = new Map<string, InternalChannelState>();
  private readonly failureThreshold: number;
  private readonly defaultCooldownMs: number;
  private readonly rateLimitCooldownMs: number;

  constructor(options?: CircuitBreakerOptions) {
    this.failureThreshold = options?.failureThreshold ?? 3;
    this.defaultCooldownMs = options?.defaultCooldownMs ?? 60_000;
    this.rateLimitCooldownMs = options?.rateLimitCooldownMs ?? 90_000;
  }

  private getOrCreate(channel: string): InternalChannelState {
    let st = this.states.get(channel);
    if (!st) {
      st = {
        successCount: 0,
        failureCount: 0,
        consecutiveFailures: 0,
        cooldownUntil: 0,
        lastSuccessAt: null,
        lastFailureAt: null,
        latencySum: 0,
        latencySamples: 0,
        lastErrorCategory: null,
        lastErrorReason: null,
      };
      this.states.set(channel, st);
    }
    return st;
  }

  isOpen(channel: string, now = Date.now()): boolean {
    const st = this.states.get(channel);
    if (!st) return false;
    return st.cooldownUntil > now;
  }

  recordSuccess(channel: string, latencyMs?: number, now = Date.now()): void {
    const st = this.getOrCreate(channel);
    st.successCount += 1;
    st.consecutiveFailures = 0;
    st.cooldownUntil = 0;
    st.lastSuccessAt = now;
    st.lastErrorCategory = null;
    st.lastErrorReason = null;
    if (typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0) {
      // Keep moving average responsive by capping weight at 40 samples
      if (st.latencySamples >= 40) {
        st.latencySum = (st.latencySum / st.latencySamples) * 20;
        st.latencySamples = 20;
      }
      st.latencySum += latencyMs;
      st.latencySamples += 1;
    }
  }

  recordFailure(
    channel: string,
    err: unknown,
    statusCode?: number,
    now = Date.now(),
  ): ClassifiedProviderError {
    const st = this.getOrCreate(channel);
    const classified = classifyProviderError(err, statusCode);
    st.failureCount += 1;
    st.consecutiveFailures += 1;
    st.lastFailureAt = now;
    st.lastErrorCategory = classified.category;
    st.lastErrorReason = classified.shortReason;

    if (
      st.consecutiveFailures >= this.failureThreshold ||
      classified.category === 'rate_limit'
    ) {
      const cooldown =
        classified.category === 'rate_limit' || classified.category === 'geo_blocked'
          ? this.rateLimitCooldownMs
          : this.defaultCooldownMs;
      st.cooldownUntil = now + cooldown;
    }
    return classified;
  }

  getRecord(channel: string, now = Date.now()): ChannelHealthRecord {
    const st = this.getOrCreate(channel);
    const remainingMs = Math.max(0, st.cooldownUntil - now);
    const status: ChannelHealthRecord['status'] =
      remainingMs > 0 ? 'open' : st.consecutiveFailures > 0 ? 'degraded' : 'healthy';
    return {
      channel,
      status,
      successCount: st.successCount,
      failureCount: st.failureCount,
      consecutiveFailures: st.consecutiveFailures,
      cooldownUntil: st.cooldownUntil,
      cooldownRemainingSec: Math.ceil(remainingMs / 1000),
      lastSuccessAt: st.lastSuccessAt,
      lastFailureAt: st.lastFailureAt,
      avgLatencyMs:
        st.latencySamples > 0 ? Math.round(st.latencySum / st.latencySamples) : null,
      lastErrorCategory: st.lastErrorCategory,
      lastErrorReason: st.lastErrorReason,
    };
  }

  getSnapshot(channels: string[] = ['bing', 'google', 'dict'], now = Date.now()): Record<string, ChannelHealthRecord> {
    const allKeys = new Set<string>([...channels, ...this.states.keys()]);
    const out: Record<string, ChannelHealthRecord> = {};
    for (const key of allKeys) {
      out[key] = this.getRecord(key, now);
    }
    return out;
  }

  reset(channel?: string): void {
    if (channel) {
      this.states.delete(channel);
    } else {
      this.states.clear();
    }
  }
}

export function buildFallbackNotice(params: {
  fromLabel: string;
  toLabel: string;
  reason?: string;
}): string {
  const detail = params.reason ? `（${params.reason}）` : '';
  return `${params.fromLabel}暂不可用${detail}，已自动切换至 ${params.toLabel}`;
}
