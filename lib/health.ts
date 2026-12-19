// Provider health (What was sent page): per model, last 7 days, success rate and median time to first chunk.
import { median } from './metrics';
import type { RequestLogEntry } from './types';

export const HEALTH_WINDOW_MS = 7 * 24 * 60 * 60_000;

export interface ModelHealth {
  provider: string;
  model: string;
  requests: number;
  ok: number;
  successRate: number;
  /** Streamed requests only (drafts). */
  medianFirstChunkMs?: number;
  medianDurationMs?: number;
}

export function providerHealth(entries: RequestLogEntry[], now: number): ModelHealth[] {
  const groups = new Map<string, RequestLogEntry[]>();
  for (const e of entries) {
    // Cancelled hedges say nothing about the model; Test connection is not real work.
    if (now - e.timestamp > HEALTH_WINDOW_MS || e.cancelled || e.task === 'test_connection') continue;
    const key = `${e.provider}\u0000${e.model}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return [...groups.values()]
    .map((g) => {
      const ok = g.filter((e) => e.ok).length;
      const first = median(g.flatMap((e) => (e.firstChunkMs !== undefined ? [e.firstChunkMs] : [])));
      const dur = median(g.filter((e) => e.ok).map((e) => e.durationMs));
      return {
        provider: g[0]!.provider,
        model: g[0]!.model,
        requests: g.length,
        ok,
        successRate: ok / g.length,
        ...(first !== undefined ? { medianFirstChunkMs: first } : {}),
        ...(dur !== undefined ? { medianDurationMs: dur } : {}),
      };
    })
    .sort((a, b) => b.requests - a.requests);
}
