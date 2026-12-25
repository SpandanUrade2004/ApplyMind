// Drafts: hedged streaming requests, idle timeout, circuit breaker, per-question isolation, provider health.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyAiResult, planAiStep, runAiStep } from '@/lib/aiStep';
import { BREAKER, CircuitBreaker, createLimiter, memoryStore } from '@/lib/breaker';
import { db } from '@/lib/db';
import { draftQuestion } from '@/lib/draftStream';
import { failureReason, providerHealth } from '@/lib/health';
import { modelChain } from '@/lib/llm';
import { matchByRules } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { DEFAULT_SETTINGS } from '@/lib/schemas';
import type { RequestLogEntry, ScannedField, Settings } from '@/lib/types';
import { streamModel } from './streamMock';

const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
const profile = parsed.profile;
const settings: Settings = { ...DEFAULT_SETTINGS, provider: 'custom', model: 'slow', fallbackModel: 'fast', apiKey: 'k' };
const ctx = { settings, identity: profile.identity };
const answer = (text: string) => JSON.stringify({ company: null, role: null, drafts: [{ fieldId: 'q1', text, usedFacts: [], confidence: 0.7 }] });
const input = (label = 'Why do you want to join us?') => ({ questions: [{ fieldId: 'top|#why', label }], facts: ['Built a churn model'] });
const fast = { hedgeMs: 40, idleMs: 400, capMs: 3000 };

beforeEach(async () => {
  await db.requestLog.clear();
});

describe('draftQuestion: hedged streaming', () => {
  it('slow primary → the hedge on the next model wins and the primary is cancelled', async () => {
    const slow = streamModel(() => ({ delayMs: 2000, text: answer('slow answer') }));
    const quick = streamModel(() => ({ text: answer('quick answer') }));
    const res = await draftQuestion(input(), ctx, { models: { slow, fast: quick }, timing: fast });
    expect(res.ok && res.output.drafts[0]).toMatchObject({ fieldId: 'top|#why', text: 'quick answer' });
    expect(slow.doStreamCalls).toHaveLength(1);
    expect(JSON.stringify(slow.doStreamCalls[0]!.prompt)).toContain('q1'); // short id, not the page id
    await new Promise((r) => setTimeout(r, 50)); // the cancelled attempt logs as it unwinds
    const logs = await db.requestLog.toArray();
    expect(logs.find((l) => l.model === 'slow')).toMatchObject({ cancelled: true, ok: false });
    expect(logs.find((l) => l.model === 'fast')).toMatchObject({ ok: true, task: 'draft_open_answers' });
    expect(logs.find((l) => l.model === 'fast')!.firstChunkMs).toBeGreaterThanOrEqual(0);
  });

  it('a primary that streams within the hedge time is used alone', async () => {
    const slow = streamModel(() => ({ text: answer('primary answer') }));
    const quick = streamModel(() => ({ text: answer('never') }));
    const res = await draftQuestion(input(), ctx, { models: { slow, fast: quick }, timing: fast });
    expect(res.ok && res.output.drafts[0]!.text).toBe('primary answer');
    expect(quick.doStreamCalls).toHaveLength(0);
  });

  it('stops a stream that goes quiet for the idle time, then tries the next model', async () => {
    const stalls = streamModel(() => ({ text: answer('half'), gapMs: 5000 }));
    const quick = streamModel(() => ({ text: answer('rescued') }));
    const res = await draftQuestion(input(), ctx, { models: { slow: stalls, fast: quick }, timing: { hedgeMs: 5000, idleMs: 100, capMs: 3000 } });
    expect(res.ok && res.output.drafts[0]!.text).toBe('rescued');
    const failed = (await db.requestLog.toArray()).find((l) => l.model === 'slow')!;
    expect(failed.error).toMatch(/stopped sending text/);
  });

  it('never sends identity values', async () => {
    const m = streamModel(() => ({ text: answer('ok') }));
    await draftQuestion(input(`Hi ${profile.identity.fullName}, mail ${profile.identity.email} — why us?`), { ...ctx, settings: { ...settings, fallbackModel: undefined } }, { models: { slow: m }, timing: fast });
    const sent = JSON.stringify(m.doStreamCalls[0]!.prompt);
    expect(sent).not.toContain(profile.identity.email);
    expect(sent).toContain('{NAME}');
  });
});

describe('Try again, Shorter and Longer', () => {
  const current = 'I built a churn model and I would like to do more of that work with you.';
  const change = (how: 'again' | 'shorter' | 'longer', texts: string[]) => {
    const m = streamModel(() => ({ text: answer(texts.length > 1 ? texts.shift()! : texts[0]!) }));
    const i = input();
    return { m, res: draftQuestion({ ...i, questions: [{ ...i.questions[0]!, current, change: how }] }, { ...ctx, settings: { ...settings, fallbackModel: undefined } }, { models: { slow: m }, timing: fast }) };
  };

  it('sends the current text and what to do with it', async () => {
    const { m, res } = change('shorter', ['I built a churn model.']);
    expect((await res).ok).toBe(true);
    expect(JSON.stringify(m.doStreamCalls[0]!.prompt)).toMatch(/shorter.*I would like to do more/);
  });

  it('the honesty check runs on them: an invented skill is refused after one retry, with the reason', async () => {
    for (const how of ['again', 'longer'] as const) {
      const { m, res } = change(how, [`${current} I also run Kubernetes clusters every day.`]);
      expect(await res).toMatchObject({ ok: false, detail: expect.stringContaining('Kubernetes') as string });
      expect(m.doStreamCalls).toHaveLength(2);
    }
  });

  it('what the current text claims is not a fact', async () => {
    const { res } = change('again', ['I am an expert who built a churn model.']);
    expect((await res).ok).toBe(false);
  });

  it('asks again when the length went the wrong way', async () => {
    const { m, res } = change('shorter', [`${current} And even more.`, 'I built a churn model.']);
    const r = await res;
    expect(r.ok && r.output.drafts[0]!.text).toBe('I built a churn model.');
    expect(JSON.stringify(m.doStreamCalls[1]!.prompt)).toContain('must be shorter');
    expect((await change('longer', ['Too short.']).res).ok).toBe(false);
    expect((await change('again', [current]).res).ok).toBe(false);
  });
});

describe('circuit breaker', () => {
  it('3 failures in 10 min → the model is skipped for 15 min', async () => {
    const t = { now: 1_000_000 };
    const breaker = new CircuitBreaker(memoryStore(), () => t.now);
    const bad = streamModel(() => ({ status: 503 }));
    const good = streamModel(() => ({ text: answer('fallback answer') }));
    const s = { ...settings, model: 'bad', fallbackModel: 'good' };
    const run = () => draftQuestion(input(), { ...ctx, settings: s }, { models: { bad, good }, breaker, timing: fast });
    for (let i = 0; i < BREAKER.failures; i++) {
      expect((await run()).ok).toBe(true);
      t.now += 60_000;
    }
    expect(bad.doStreamCalls).toHaveLength(3);
    expect(await breaker.isOpen('custom:bad')).toBe(true);

    expect((await run()).ok).toBe(true); // skipped: straight to the fallback
    expect(bad.doStreamCalls).toHaveLength(3);

    t.now += BREAKER.openMs;
    await run();
    expect(bad.doStreamCalls).toHaveLength(4); // tried again after the break
  });

  it('old failures fall out of the window, a success clears them, and a fully paused chain says so', async () => {
    const t = { now: 0 };
    const b = new CircuitBreaker(memoryStore(), () => t.now);
    await b.failure('k');
    await b.failure('k');
    t.now += BREAKER.windowMs;
    await b.failure('k');
    expect(await b.isOpen('k')).toBe(false);
    await b.success('k');
    await b.failure('k');
    await b.failure('k');
    expect(await b.isOpen('k')).toBe(false);
    await b.failure('k');
    expect(await b.isOpen('k')).toBe(true);

    const res = await draftQuestion(input(), { ...ctx, settings: { ...settings, model: 'k', fallbackModel: '' } }, {
      breaker: new CircuitBreaker(memoryStore({ 'custom:k': { failures: [], openUntil: Date.now() + 60_000 } })),
    });
    expect(res).toMatchObject({ ok: false, reason: 'busy' });
    if (!res.ok) expect(res.error).toMatch(/15-minute break/);
  });
});

describe('per-question drafts', () => {
  const fields: ScannedField[] = [
    { fieldId: 'a', kind: 'textarea', label: 'Why do you want to join us?', required: false, currentValue: '' },
    { fieldId: 'b', kind: 'textarea', label: 'Tell us about yourself', required: false, currentValue: '' },
    { fieldId: 'c', kind: 'textarea', label: 'What makes this role right for you?', required: false, currentValue: '' },
  ];

  it('one failed question leaves the others drafted, and they arrive one by one', async () => {
    const rules = matchByRules(fields, profile);
    const plan = planAiStep(fields, rules, profile)!;
    expect(plan.drafts!.questions).toHaveLength(3);
    const m = streamModel((prompt) =>
      prompt.includes('Tell us about yourself') ? { status: 404 } : { delayMs: prompt.includes('Why do you') ? 0 : 150, text: answer('A draft.') },
    );
    const s = { ...settings, model: 'm', fallbackModel: undefined };
    const step = await runAiStep(fields, rules, plan, profile, s, {
      classify: async () => ({ ok: false, error: 'unused', reason: 'provider' }),
      draft: (i) => draftQuestion(i, { ...ctx, settings: s }, { models: { m }, timing: fast }),
    }, (t) => t);
    expect(step.decisions.every((d) => d.note === 'Drafting an answer…')).toBe(true);

    const first = await step.drafts!.wait(0);
    expect(first.done).toBe(false);
    const final = await step.drafts!.final();
    const by = (id: string) => final.decisions.find((d) => d.fieldId === id)!;
    expect(by('a')).toMatchObject({ status: 'suggested', value: 'A draft.' });
    expect(by('c')).toMatchObject({ status: 'suggested', value: 'A draft.' });
    expect(by('b')).toMatchObject({ status: 'needs_you' }); expect(by('b').note ?? '').toMatch(/^Open question/);
    expect(final.notes.join(' ')).toMatch(/does not know the model/);
  });

  it('runs at most 3 at once', async () => {
    const limit = createLimiter(3);
    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 8 }, () =>
        limit(async () => {
          peak = Math.max(peak, ++active);
          await new Promise((r) => setTimeout(r, 10));
          active--;
        }),
      ),
    );
    expect(peak).toBe(3);
  });

  it('pending questions say "Drafting…" only until they are finished', () => {
    const rules = matchByRules(fields, profile);
    const plan = planAiStep(fields, rules, profile)!;
    const out = applyAiResult(fields, rules, plan, { fields: [], drafts: [] }, profile, { threshold: 0.8, restore: (t) => t, pendingDrafts: new Set(['a']) });
    expect(out.map((d) => d.note === 'Drafting an answer…')).toEqual([true, false, false]);
  });
});

describe('model chain and provider health', () => {
  it('fallback ids are comma-separated, in order, without repeats', () => {
    expect(modelChain({ model: ' m1 ', fallbackModel: 'm2, m3 ,m1,, ' })).toEqual(['m1', 'm2', 'm3']);
  });

  it('says why requests failed', () => {
    expect(failureReason({ httpStatus: 429, error: 'x' })).toBe('limit');
    expect(failureReason({ httpStatus: 503, error: 'x' })).toBe('busy');
    expect(failureReason({ httpStatus: 400, error: "x\n[body: {\"code\":\"json_validate_failed\",\"failed_generation\":\"\"}]" })).toBe('format');
    expect(failureReason({ httpStatus: 401, error: 'Your API key was rejected' })).toBe('refused');
    expect(failureReason({ error: 'Groq did not answer within 15 seconds\n[AbortError]' })).toBe('slow');
    expect(failureReason({ error: 'Invalid JSON in the answer: no' })).toBe('format');
    expect(failureReason({ error: 'missing fieldIds: f2' })).toBe('checks');
    expect(failureReason({ error: 'request failed\n[TypeError]' })).toBe('other');
  });

  it('per model: success rate and median time to first chunk, last 7 days, cancelled hedges left out', () => {
    const now = 10 * 24 * 3600_000;
    const e = (model: string, ok: boolean, extra: Partial<RequestLogEntry> = {}): RequestLogEntry => ({
      id: Math.random().toString(), timestamp: now - 1000, provider: 'custom', model, task: 'draft_open_answers',
      promptVersion: '1', promptText: '', responseText: '', durationMs: 2000, ok, ...extra,
    });
    const rows = providerHealth(
      [
        e('a', true, { firstChunkMs: 400 }), e('a', true, { firstChunkMs: 800 }), e('a', false, { firstChunkMs: 3000 }), e('a', false),
        e('a', false, { cancelled: true }), e('a', true, { timestamp: now - 8 * 24 * 3600_000 }), e('b', true, { task: 'test_connection' }),
      ],
      now,
    );
    expect(rows).toEqual([{ provider: 'custom', model: 'a', requests: 4, ok: 2, successRate: 0.5, failures: [{ reason: 'other', count: 2 }], medianFirstChunkMs: 800, medianDurationMs: 2000 }]);
  });
});
