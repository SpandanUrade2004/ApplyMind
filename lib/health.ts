// Provider health (What was sent page): per model, last 7 days, success rate and median time to first chunk.
import { median } from './metrics';
import type { RequestLogEntry } from './types';

export const HEALTH_WINDOW_MS = 7 * 24 * 60 * 60_000;

export type FailureReason = 'limit' | 'busy' | 'slow' | 'format' | 'checks' | 'refused' | 'other';

export const FAILURE_LABELS: Record<FailureReason, string> = {
  limit: 'rate limit',
  busy: 'provider busy',
  slow: 'too slow',
  format: 'bad JSON',
  checks: 'answer failed our checks',
  refused: 'request refused',
  other: 'other',
};

/** Why a logged request failed, from its status and the logged error text. */
export function failureReason(e: Pick<RequestLogEntry, 'httpStatus' | 'error'>): FailureReason {
  const text = e.error ?? '';
  if (e.httpStatus === 429) return 'limit';
  if (e.httpStatus !== undefined && e.httpStatus >= 500) return 'busy';
  if (/failed_generation|validate json|response[_ ]format|json_schema|invalid json|json answer did not match|no object generated|no json object/i.test(text)) return 'format';
  if (e.httpStatus !== undefined && e.httpStatus >= 400) return 'refused';
  if (/did not answer within|stopped sending|took longer than/i.test(text)) return 'slow';
  // Provider errors carry their technical detail in [brackets]; a refusal by our own validators does not.
  return text && !/\n\[/.test(text) ? 'checks' : 'other';
}

export interface ModelHealth {
  provider: string;
  model: string;
  requests: number;
  ok: number;
  successRate: number;
  /** Most common first. */
  failures: Array<{ reason: FailureReason; count: number }>;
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
      const why = new Map<FailureReason, number>();
      for (const e of g) if (!e.ok) why.set(failureReason(e), (why.get(failureReason(e)) ?? 0) + 1);
      const first = median(g.flatMap((e) => (e.firstChunkMs !== undefined ? [e.firstChunkMs] : [])));
      const dur = median(g.filter((e) => e.ok).map((e) => e.durationMs));
      return {
        provider: g[0]!.provider,
        model: g[0]!.model,
        requests: g.length,
        ok,
        successRate: ok / g.length,
        failures: [...why].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
        ...(first !== undefined ? { medianFirstChunkMs: first } : {}),
        ...(dur !== undefined ? { medianDurationMs: dur } : {}),
      };
    })
    .sort((a, b) => b.requests - a.requests);
}
