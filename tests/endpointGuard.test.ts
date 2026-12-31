import { describe, expect, it } from 'vitest';
import { isDisallowedServerHost, resolveSafeServerEndpoint } from '../src/lib/endpointGuard';
import { isPrivateOrReservedIp } from '../src/server/services/webArticleFetcher';
import { sanitizeExportHttpsUrl } from '../src/server/services/llmService';

describe('endpointGuard server outbound request validation', () => {
  it('blocks loopback, private IP literals, IPv6 literals, and cloud metadata hosts', () => {
    const blockedHosts = [
      'localhost',
      'sub.localhost',
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '0.0.0.0',
      '2130706433',
      '0x7f000001',
      '[::1]',
      '::1',
      'metadata.google.internal',
      'service.internal',
      'printer.local',
    ];
    for (const host of blockedHosts) {
      expect(isDisallowedServerHost(host), `expected ${host} to be disallowed`).toBe(true);
    }
  });

  it('rejects untrusted hosts, local HTTP, embedded credentials, and non-HTTPS schemes for custom-openai', () => {
    const unsafeUrls = [
      'http://localhost:11434/v1/chat/completions',
      'http://127.0.0.1:8080/v1/chat/completions',
      'https://169.254.169.254/latest/meta-data/',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://attacker.example.com/v1/chat/completions',
      'https://user:pass@openrouter.ai/api/v1/chat/completions',
      'http://openrouter.ai/api/v1/chat/completions',
      'file:///etc/passwd',
      'not-a-valid-url',
    ];
    for (const url of unsafeUrls) {
      const res = resolveSafeServerEndpoint('custom-openai', url);
      expect(res.ok, `expected ${url} to be rejected`).toBe(false);
    }
  });

  it('allows trusted HTTPS official and OpenAI-compatible gateways and normalizes chat paths', () => {
    const openRouter = resolveSafeServerEndpoint('custom-openai', 'https://openrouter.ai/api/v1');
    expect(openRouter).toEqual({ ok: true, url: 'https://openrouter.ai/api/v1/chat/completions' });

    const siliconFlow = resolveSafeServerEndpoint('custom-openai', 'https://api.siliconflow.cn/v1/chat/completions?foo=bar');
    expect(siliconFlow).toEqual({ ok: true, url: 'https://api.siliconflow.cn/v1/chat/completions' });

    const deepseek = resolveSafeServerEndpoint('deepseek', 'https://api.deepseek.com');
    expect(deepseek).toEqual({ ok: true, url: 'https://api.deepseek.com/chat/completions' });

    const qwen = resolveSafeServerEndpoint('qwen', 'https://dashscope.aliyuncs.com');
    expect(qwen).toEqual({ ok: true, url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions' });
  });

  it('rejects cross-provider host confusion', () => {
    expect(resolveSafeServerEndpoint('deepseek', 'https://openrouter.ai/api/v1').ok).toBe(false);
    expect(resolveSafeServerEndpoint('gemini', 'https://api.deepseek.com').ok).toBe(false);
  });

  it('detects private, loopback, hex IPv4-mapped, expanded, 6to4, and multicast IPv6 addresses', () => {
    const blockedIps = [
      '::1',
      '0:0:0:0:0:0:0:1',
      '::',
      '0:0:0:0:0:0:0:0',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:a9fe:a9fe',
      '0:0:0:0:0:ffff:7f00:0001',
      '::127.0.0.1',
      '2002:7f00:0001::1',
      '2002:a9fe:a9fe::1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1%eth0',
      'ff02::1',
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be private/reserved`).toBe(true);
    }

    const publicIps = ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888'];
    for (const ip of publicIps) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be public`).toBe(false);
    }
  });

  it('accepts IPv6 loopback in sanitizeExportHttpsUrl only when allowLocalHttp is enabled', () => {
    const fallback = 'https://openrouter.ai/api/v1';
    expect(sanitizeExportHttpsUrl('http://[::1]:11434/v1', fallback, true)).toBe('http://[::1]:11434/v1');
    expect(sanitizeExportHttpsUrl('http://[::1]:11434/v1', fallback, false)).toBe(fallback);
  });
});
