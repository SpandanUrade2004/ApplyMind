// Resilience to temporary provider errors, with a mocked fetch behind the real Gemini provider.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { busyMessage } from '@/lib/aiStep';
import { LLM_TIMEOUT_MS } from '@/lib/constants';
import { db } from '@/lib/db';
import { describeLlmError, retryAfterMs, runTask, testConnection, type LlmDeps } from '@/lib/llm';
import type { FillDecision } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { classifyFieldsPrompt } from '@/lib/prompts';
import type { Settings } from '@/lib/types';
import { APICallError } from 'ai';

const profile = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();

const KEY = 'test-key-NEVER-LOG-123';
const settings: Settings = {
  provider: 'gemini',
  model: 'gemini-2.5-flash',
  apiKey: KEY,
  autoFillThreshold: 0.85,
  suggestThreshold: 0.7,
  llmConfidenceThreshold: 0.8,
  enabledSites: [],
  disabledFields: {},
  assistMode: true,
  zdrOnly: false, theme: 'system',
};
const input = { fields: [], allowedTypes: ['unknown'] };
const GOOD = JSON.stringify({ fields: [] });

type Reply = { status: number; headers?: Record<string, string> } | 'ok' | 'network';

/** Mocked fetch: replies in order; records the model id each request went to. */
function mockFetch(replies: Reply[]) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    calls.push(/models\/([^:]+):/.exec(String(url))?.[1] ?? '?');
    const r = replies.shift() ?? 'ok';
    if (r === 'network') throw new TypeError('Failed to fetch');
    if (r === 'ok') {
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: GOOD }], role: 'model' }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: { code: r.status, message: 'mock error', status: 'UNAVAILABLE' } }), {
      status: r.status,
      headers: { 'content-type': 'application/json', ...r.headers },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

/** Fake clock: sleeping advances time instantly. */
function clockDeps(fetchImpl: typeof fetch, start = 1_000_000): LlmDeps & { slept: number[]; t: { now: number } } {
  const t = { now: start };
  const slept: number[] = [];
  return {
    fetch: fetchImpl,
    now: () => t.now,
    sleep: async (ms) => {
      slept.push(ms);
      t.now += ms;
    },
    random: () => 0,
    slept,
    t,
  };
}

const run = (s: Settings, deps: LlmDeps) => runTask(classifyFieldsPrompt, input, { settings: s, identity: profile.identity, deps });

describe('runTask with temporary provider errors', () => {
  beforeEach(async () => {
    await db.requestLog.clear();
  });

  it('503 then success → succeeds on the retry after a 1 s backoff', async () => {
    const { fetchImpl, calls } = mockFetch([{ status: 503 }, 'ok']);
    const deps = clockDeps(fetchImpl);
    const res = await run(settings, deps);
    expect(res.ok).toBe(true);
    expect(calls).toEqual(['gemini-2.5-flash', 'gemini-2.5-flash']);
    expect(deps.slept).toEqual([1000]);
    const logs = (await db.requestLog.orderBy('timestamp').toArray()).sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0));
    expect(logs.map((l) => [l.attempt, l.ok, l.httpStatus])).toEqual([
      [1, false, 503],
      [2, true, undefined],
    ]);
    expect(JSON.stringify(logs)).not.toContain(KEY);
  });

  it('401 → no retry, plain error', async () => {
    const { fetchImpl, calls } = mockFetch([{ status: 401 }, 'ok']);
    const deps = clockDeps(fetchImpl);
    const res = await run({ ...settings, fallbackModel: 'gemini-2.5-flash-lite' }, deps);
    expect(res).toMatchObject({ ok: false, reason: 'provider' });
    if (!res.ok) expect(res.error).toMatch(/API key was rejected/);
    expect(calls).toHaveLength(1);
    expect(deps.slept).toEqual([]);
  });

  it.each([400, 403, 404])('%i → no retry', async (status) => {
    const { fetchImpl, calls } = mockFetch([{ status }, 'ok']);
    const res = await run({ ...settings, fallbackModel: 'gemini-2.5-flash-lite' }, clockDeps(fetchImpl));
    expect(res.ok).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('503 ×3 → backoff 1 s then 3 s, then the fallback model once', async () => {
    const { fetchImpl, calls } = mockFetch([{ status: 503 }, { status: 503 }, { status: 503 }, 'ok']);
    const deps = clockDeps(fetchImpl);
    const res = await run({ ...settings, fallbackModel: 'gemini-2.5-flash-lite' }, deps);
    expect(res.ok).toBe(true);
    expect(calls).toEqual(['gemini-2.5-flash', 'gemini-2.5-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']);
    expect(deps.slept).toEqual([1000, 3000]);
    const last = (await db.requestLog.toArray()).find((l) => l.attempt === 4);
    expect(last).toMatchObject({ model: 'gemini-2.5-flash-lite', ok: true });
  });

  it('503 ×3 without a fallback → typed "busy" failure', async () => {
    const { fetchImpl, calls } = mockFetch([{ status: 503 }, { status: 503 }, { status: 503 }]);
    const res = await run(settings, clockDeps(fetchImpl));
    expect(res).toMatchObject({ ok: false, reason: 'busy' });
    expect(calls).toHaveLength(3);
  });

  it('the fallback model gets one try only', async () => {
    const { fetchImpl, calls } = mockFetch([{ status: 429 }, { status: 429 }, { status: 429 }, { status: 503 }, 'ok']);
    const res = await run({ ...settings, fallbackModel: 'gemini-2.5-flash-lite' }, clockDeps(fetchImpl));
    expect(res).toMatchObject({ ok: false, reason: 'busy' });
    expect(calls).toHaveLength(4);
  });

  it('network errors are retried but do not switch models', async () => {
    const { fetchImpl, calls } = mockFetch(['network', 'network', 'network', 'ok']);
    const res = await run({ ...settings, fallbackModel: 'gemini-2.5-flash-lite' }, clockDeps(fetchImpl));
    expect(res).toMatchObject({ ok: false, reason: 'busy' });
    expect(calls).toEqual(['gemini-2.5-flash', 'gemini-2.5-flash', 'gemini-2.5-flash']);
  });

  it('respects Retry-After, capped at 5 s', async () => {
    const { fetchImpl } = mockFetch([{ status: 429, headers: { 'retry-after': '2' } }, { status: 429, headers: { 'retry-after': '60' } }, 'ok']);
    const deps = clockDeps(fetchImpl);
    expect((await run(settings, deps)).ok).toBe(true);
    expect(deps.slept).toEqual([2000, 5000]);
  });

  it('skips a retry that would go over the 30 s budget', async () => {
    const { fetchImpl, calls } = mockFetch([{ status: 503 }, 'ok']);
    const deps = clockDeps(fetchImpl);
    // The first attempt "takes" 28.5 s of the 30 s budget.
    const slow: typeof fetch = async (u, i) => {
      deps.t.now += LLM_TIMEOUT_MS - 1500;
      return fetchImpl(u, i);
    };
    const res = await run(settings, { ...deps, fetch: slow });
    expect(res).toMatchObject({ ok: false, reason: 'busy' });
    expect(calls).toHaveLength(1);
    expect(deps.slept).toEqual([]);
  });
});

describe('testConnection retries too', () => {
  it('503 then success', async () => {
    const { fetchImpl, calls } = mockFetch([{ status: 503 }, 'ok']);
    const res = await testConnection(settings, clockDeps(fetchImpl));
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('says when the fallback model answered', async () => {
    const { fetchImpl } = mockFetch([{ status: 503 }, { status: 503 }, { status: 503 }, 'ok']);
    const res = await testConnection({ ...settings, fallbackModel: 'gemini-2.5-flash-lite' }, clockDeps(fetchImpl));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.reply).toMatch(/fallback gemini-2\.5-flash-lite/);
  });
});

describe('retryAfterMs', () => {
  const err = (v: string) =>
    new APICallError({ message: 'x', url: 'u', requestBodyValues: {}, statusCode: 429, responseHeaders: { 'Retry-After': v } });
  it('reads seconds and HTTP dates, capped at 5 s', () => {
    expect(retryAfterMs(err('1.5'))).toBe(1500);
    expect(retryAfterMs(err('120'))).toBe(5000);
    expect(retryAfterMs(err(new Date(10_000 + 3000).toUTCString()), 10_000)).toBeLessThanOrEqual(3000);
    expect(retryAfterMs(err('soon'))).toBeUndefined();
  });
});

describe('busyMessage', () => {
  it('says what was filled and what needs you', () => {
    const d = (status: FillDecision['status']): FillDecision => ({ fieldId: Math.random().toString(), label: 'x', status, source: 'none' });
    const decisions = [...Array(7).fill('filled'), ...Array(2).fill('suggested'), ...Array(3).fill('needs_you'), 'skipped'].map((s) => d(s as FillDecision['status']));
    expect(busyMessage(settings, decisions)).toBe('Google Gemini is busy right now — filled 9 of 12 fields, 3 need you.');
  });
});

describe('describeLlmError', () => {
  it('names a schema rejection instead of blaming the model id', () => {
    const err = new APICallError({
      message: 'Provider returned error', url: 'u', requestBodyValues: {}, statusCode: 400,
      responseBody: `{"error":{"message":"'required' is required to be supplied ... Missing 'option'.","param":"schema"}}`,
    });
    expect(describeLlmError(err, { provider: 'openrouter', model: 'x/y:free' })).toMatch(/does not accept the answer format/);
  });
});
