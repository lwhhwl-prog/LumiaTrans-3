import { useCallback, useEffect, useState } from 'react';
import type { ChannelHealthRecord } from '../shared/resilience/circuitBreaker';

function normalizeChannelList(raw: unknown): ChannelHealthRecord[] {
  if (Array.isArray(raw)) return raw as ChannelHealthRecord[];
  if (raw && typeof raw === 'object') {
    return Object.values(raw as Record<string, ChannelHealthRecord>);
  }
  return [];
}

export function useChannelHealth(enabled = true) {
  const [channels, setChannels] = useState<ChannelHealthRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/health/channels');
      if (!res.ok) return;
      const data = (await res.json()) as { channels?: unknown };
      setChannels(normalizeChannelList(data.channels));
    } catch {
      // silent non-fatal refresh error
    } finally {
      setLoading(false);
    }
  }, []);

  const resetChannel = useCallback(async (channel?: 'google' | 'bing' | 'dict') => {
    try {
      const res = await fetch('/api/health/channels/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(channel ? { channel } : {}),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { channels?: unknown };
      setChannels(normalizeChannelList(data.channels));
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  return { channels, loading, refresh, resetChannel };
}
