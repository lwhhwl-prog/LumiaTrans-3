import { describe, it, expect } from 'vitest';
import {
  ProviderCircuitBreaker,
  classifyProviderError,
  buildFallbackNotice,
} from '../src/shared/resilience/circuitBreaker';

describe('ProviderCircuitBreaker and error classification', () => {
  it('classifies timeout, rate limit, auth, geo-blocked, and format errors', () => {
    expect(classifyProviderError(new Error('Request timed out')).category).toBe('timeout');
    expect(classifyProviderError(new Error('HTTP 429 Too Many Requests'), 429).category).toBe('rate_limit');
    expect(classifyProviderError(new Error('Invalid API key'), 401).category).toBe('auth');
    expect(classifyProviderError(new Error('fetch failed ECONNREFUSED')).category).toBe('geo_blocked');
    expect(classifyProviderError(new Error('Unexpected JSON parse error')).category).toBe('format_changed');
  });

  it('opens circuit after threshold failures, cools down, and recovers on success', () => {
    const breaker = new ProviderCircuitBreaker({
      failureThreshold: 2,
      defaultCooldownMs: 30_000,
      rateLimitCooldownMs: 60_000,
    });
    const t0 = 1_000_000;

    expect(breaker.isOpen('google', t0)).toBe(false);
    breaker.recordFailure('google', new Error('Request timeout'), undefined, t0);
    expect(breaker.isOpen('google', t0 + 100)).toBe(false);
    expect(breaker.getRecord('google', t0 + 100).status).toBe('degraded');

    breaker.recordFailure('google', new Error('Request timeout'), undefined, t0 + 200);
    expect(breaker.isOpen('google', t0 + 300)).toBe(true);
    const openRec = breaker.getRecord('google', t0 + 300);
    expect(openRec.status).toBe('open');
    expect(openRec.cooldownRemainingSec).toBeGreaterThan(20);

    // After cooldown expires, channel is half-open (not open) and recovers on success
    expect(breaker.isOpen('google', t0 + 35_000)).toBe(false);
    breaker.recordSuccess('google', 180, t0 + 35_000);
    const healthy = breaker.getRecord('google', t0 + 35_100);
    expect(healthy.status).toBe('healthy');
    expect(healthy.consecutiveFailures).toBe(0);
    expect(healthy.avgLatencyMs).toBe(180);
  });

  it('trips immediately on 429 rate-limit errors and supports reset', () => {
    const breaker = new ProviderCircuitBreaker({ failureThreshold: 3, rateLimitCooldownMs: 90_000 });
    const now = 2_000_000;
    breaker.recordFailure('bing', new Error('HTTP 429'), 429, now);
    expect(breaker.isOpen('bing', now + 1000)).toBe(true);

    breaker.reset('bing');
    expect(breaker.isOpen('bing', now + 1000)).toBe(false);
    expect(breaker.getRecord('bing', now + 1000).failureCount).toBe(0);
  });

  it('formats clear Chinese fallback notice', () => {
    const notice = buildFallbackNotice({
      fromLabel: 'Google 翻译',
      toLabel: '必应翻译',
      reason: '网络超时',
    });
    expect(notice).toBe('Google 翻译暂不可用（网络超时），已自动切换至 必应翻译');
  });
});
