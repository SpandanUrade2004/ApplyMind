import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { MockLanguageModelV4 } from 'ai/test';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyAiResult, degreeFact, planAiStep, profileFacts } from '@/lib/aiStep';
import { DEFAULT_THRESHOLDS } from '@/lib/constants';
import { db } from '@/lib/db';
import { runTask, speedOptions, temperatureFor } from '@/lib/llm';
import { APICallError } from 'ai';
import { matchByRules } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { fillFormPrompt, type FillFormOutput } from '@/lib/prompts/fill_form';
import { assertNoPII, makeRedactor } from '@/lib/redact';
import type { ScannedField, Settings } from '@/lib/types';

const profile = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();

const f = (fieldId: string, label: string, kind: ScannedField['kind'], extra: Partial<ScannedField> = {}): ScannedField => ({
  fieldId,
  kind,
  label,
  required: false,
  currentValue: '',
  ...extra,
});

const FIELDS: ScannedField[] = [
  f('name', 'Full name', 'text'),
  f('email', 'Email', 'email'),
  f('pkg', 'What package are you expecting? (LPA)', 'text'),
  f('pref', 'Work preference', 'radio', { options: ['Part time', 'Full time'] }),
  f('src', 'Where did you find us?', 'radio', { options: ['LinkedIn', 'Instagram', 'Friend'] }),
  f('why', 'Why do you want to intern with Acme Labs?', 'textarea', { maxLength: 600 }),
  f('q9', 'Q9', 'text'),
  f('cv', 'Upload resume', 'file'),
  f('agree', 'I agree to the terms', 'checkbox'),
];

describe('planAiStep', () => {
  const decisions = matchByRules(FIELDS, profile);
  const plan = planAiStep(FIELDS, decisions, profile)!;

  it('sends only unresolved non-identity fields, never files or consent', () => {
    const ids = plan.input.fields.map((x) => x.fieldId);
    expect(ids).toEqual(expect.arrayContaining(['pref', 'q9']));
    for (const never of ['name', 'email', 'cv', 'agree']) expect(ids).not.toContain(never);
    expect(plan.input.questions.map((q) => q.fieldId)).toContain('why');
  });

  it('carries no identity value once redacted, and no identity fields at all', () => {
    const text = makeRedactor(profile.identity).redact(fillFormPrompt.buildPrompt(plan.input));
    expect(() => assertNoPII(text, profile.identity)).not.toThrow();
    const facts = profileFacts(profile).join('\n');
    for (const v of [profile.identity.email, profile.identity.phone, profile.identity.city, profile.identity.linkedin!]) {
      expect(facts).not.toContain(v);
    }
  });

  it('does not ask the AI what only the user knows (known type, no profile value)', () => {
    expect(plan.input.fields.map((x) => x.fieldId)).not.toContain('src');
  });

  it('returns nothing when rules resolved everything', () => {
    const only = [FIELDS[0]!];
    expect(planAiStep(only, matchByRules(only, profile), profile)).toBeUndefined();
  });
});

describe('applyAiResult', () => {
  const decisions = matchByRules(FIELDS, profile);
  const plan = planAiStep(FIELDS, decisions, profile)!;
  const opts = { threshold: DEFAULT_THRESHOLDS.llmConfidence, restore: (t: string) => t };
  const out: FillFormOutput = {
    company: 'Acme Labs',
    role: 'Data Intern',
    fields: plan.input.fields.map((x) => {
      if (x.fieldId === 'pref') return { fieldId: 'pref', fieldType: 'work_mode', option: 'Full time', confidence: 0.6 };
      if (x.fieldId === 'q9') return { fieldId: 'q9', fieldType: 'unknown', confidence: 0.1 };
      if (x.fieldId === 'why') return { fieldId: 'why', fieldType: 'why_company', confidence: 0.95 };
      if (x.fieldId === 'pkg') return { fieldId: 'pkg', fieldType: 'expected_ctc', confidence: 0.92 };
      return { fieldId: x.fieldId, fieldType: 'unknown', confidence: 0.2 };
    }),
    drafts: plan.input.questions.map((q) => ({ fieldId: q.fieldId, text: 'I want to join {COMPANY} as {ROLE}.', usedFacts: [], confidence: 0.7 })),
  };
  const merged = new Map(applyAiResult(FIELDS, decisions, plan, out, profile, opts).map((d) => [d.fieldId, d]));

  it('fills a known type from the profile, not from the AI', () => {
    expect(plan.classifyIds.has('pkg')).toBe(true);
    {
      expect(merged.get('pkg')).toMatchObject({ status: 'filled', source: 'ai', value: '6' }) // label says LPA, so a bare number;
    }
  });

  it('low-confidence option is only a suggestion', () => {
    expect(merged.get('pref')).toMatchObject({ status: 'suggested', value: 'Full time', confidence: 0.6 });
  });

  it('confident option is filled', () => {
    const fields = [f('mode', 'Preferred way of working', 'radio', { options: ['Remote', 'In office'] })];
    const d = matchByRules(fields, profile);
    const p = planAiStep(fields, d, profile)!;
    const o: FillFormOutput = { fields: [{ fieldId: 'mode', fieldType: 'yes_no_generic', option: 'Remote', confidence: 0.95 }], drafts: [] };
    expect(applyAiResult(fields, d, p, o, profile, opts)[0]).toMatchObject({ status: 'filled', value: 'Remote' });
  });

  it('unknown stays with the user', () => {
    expect(merged.get('q9')?.status).toBe('needs_you');
  });

  it('drafts are always suggestions with the company filled in locally', () => {
    expect(merged.get('why')).toMatchObject({ status: 'suggested', source: 'ai', value: 'I want to join Acme Labs as Data Intern.' });
  });

  it('identity and consent are untouched', () => {
    expect(merged.get('name')?.source).toBe('profile');
    expect(merged.get('agree')?.status).toBe('needs_you');
  });

  it('ignores an option that is not in the list', () => {
    const bad = { ...out, fields: out.fields.map((x) => (x.fieldId === 'pref' ? { ...x, option: 'Weekends', confidence: 0.99 } : x)) };
    const m = applyAiResult(FIELDS, decisions, plan, bad, profile, opts).find((d) => d.fieldId === 'pref');
    expect(m?.status).toBe('needs_you');
  });
});

describe('runTask', () => {
  const settings: Settings = {
    provider: 'gemini',
    model: 'mock-model',
    apiKey: 'sk-test-SECRET-KEY-123',
    autoFillThreshold: 0.85,
    suggestThreshold: 0.7,
    llmConfidenceThreshold: 0.8,
    enabledSites: [],
    disabledFields: {},
    assistMode: true,
    zdrOnly: false,
  };
  const input = {
    fields: [{ fieldId: 'a', label: 'Expected CTC', kind: 'number' as const }],
    allowedTypes: ['expected_ctc', 'unknown'],
    // An old answer that still carries identity details must be redacted before sending.
    questions: [{ fieldId: 'q', label: `Hi, I am ${profile.identity.fullName}. Mail ${profile.identity.email}. Why us?` }],
    facts: ['Built a churn model'],
  };
  const result = (o: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(o) }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
    warnings: [],
  });
  const good = { fields: [{ fieldId: 'a', fieldType: 'expected_ctc', confidence: 0.9 }], drafts: [{ fieldId: 'q', text: 'Because {NAME} likes data.', usedFacts: ['Built a churn model'], confidence: 0.7 }] };

  beforeEach(async () => {
    await db.requestLog.clear();
  });

  it('redacts, logs exactly what was sent, and never logs the key', async () => {
    const model = new MockLanguageModelV4({ doGenerate: result(good) });
    const res = await runTask(fillFormPrompt, input, { settings, identity: profile.identity, model });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.restore(res.output.drafts[0]!.text)).toBe(`Because ${profile.identity.fullName} likes data.`);

    const logs = await db.requestLog.toArray();
    expect(logs).toHaveLength(1);
    const sent = JSON.stringify(model.doGenerateCalls[0]!.prompt);
    for (const text of [logs[0]!.promptText, sent]) {
      expect(() => assertNoPII(text, profile.identity)).not.toThrow();
      expect(text).toContain('{NAME}');
    }
    expect(JSON.stringify(logs)).not.toContain(settings.apiKey);
    expect(logs[0]).toMatchObject({ task: 'fill_form', ok: true, promptVersion: fillFormPrompt.version });
    expect(model.doGenerateCalls[0]!.temperature).toBe(0); // gemini 'mock-model' is not Gemini 3+
  });

  it('retries once with the problems appended, then succeeds', async () => {
    const wrong = { ...good, fields: [{ fieldId: 'zzz', fieldType: 'expected_ctc', confidence: 0.9 }] };
    const model = new MockLanguageModelV4({ doGenerate: [result(wrong), result(good)] });
    const res = await runTask(fillFormPrompt, input, { settings, identity: profile.identity, model });
    expect(res.ok).toBe(true);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(JSON.stringify(model.doGenerateCalls[1]!.prompt)).toContain('previous answer was not accepted');
    expect((await db.requestLog.toArray()).map((l) => l.ok).sort()).toEqual([false, true]);
  });

  it('gives a typed failure after the retry, so callers fall back', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [result({ nope: 1 }), result({ nope: 2 })] });
    const res = await runTask(fillFormPrompt, input, { settings, identity: profile.identity, model });
    expect(res.ok).toBe(false);
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it('does not call anything without a key', async () => {
    const res = await runTask(fillFormPrompt, input, { settings: { ...settings, apiKey: '' }, identity: profile.identity });
    expect(res).toMatchObject({ ok: false, reason: 'not_configured' });
  });
});

describe('speedOptions', () => {
  it('keeps Gemini thinking short only for known families', () => {
    expect(speedOptions({ provider: 'gemini', model: 'gemini-2.5-flash' })).toEqual({ google: { thinkingConfig: { thinkingBudget: 0 } } });
    expect(speedOptions({ provider: 'gemini', model: 'models/gemini-3.5-flash' })).toEqual({ google: { thinkingConfig: { thinkingLevel: 'low' } } });
    expect(speedOptions({ provider: 'gemini', model: 'gemma-3-27b-it' })).toBeUndefined();
    expect(speedOptions({ provider: 'openai', model: 'gpt-5-mini' })).toBeUndefined();
  });

  it('retries without the setting if the model rejects it', async () => {
    const settings: Settings = {
      provider: 'gemini', model: 'gemini-3.5-flash', apiKey: 'k', autoFillThreshold: 0.85, suggestThreshold: 0.7,
      llmConfidenceThreshold: 0.8, enabledSites: [], disabledFields: {}, assistMode: true, zdrOnly: false,
    };
    let calls = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async (opts) => {
        calls++;
        if (opts.providerOptions?.google) {
          throw new APICallError({ message: 'Thinking level is not supported', url: 'x', requestBodyValues: {}, statusCode: 400, isRetryable: false });
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ fields: [], drafts: [] }) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
          warnings: [],
        };
      },
    });
    const res = await runTask(fillFormPrompt, { fields: [], allowedTypes: [], questions: [], facts: [] }, { settings, identity: profile.identity, model });
    expect(res.ok).toBe(true);
    expect(calls).toBe(2);
  });
});

describe('temperatureFor', () => {
  it('uses 0 except for Gemini 3+ models, which loop below their default', () => {
    expect(temperatureFor({ provider: 'gemini', model: 'gemini-2.5-flash' })).toBe(0);
    expect(temperatureFor({ provider: 'gemini', model: 'gemini-3.5-flash' })).toBeUndefined();
    expect(temperatureFor({ provider: 'gemini', model: 'models/gemini-4-neon' })).toBeUndefined();
    expect(temperatureFor({ provider: 'openrouter', model: 'google/gemini-3.7-flash' })).toBeUndefined();
    expect(temperatureFor({ provider: 'openai', model: 'gpt-5-mini' })).toBe(0);
  });
});

describe('degreeFact', () => {
  const ug = { level: 'ug' as const, institution: 'X', degree: 'B.Tech', branch: 'CSE', endYear: 2026, score: { kind: 'cgpa' as const, value: 7, outOf: 10 } };
  it('calls a course that ended this year completed, not "pursuing"', () => {
    expect(degreeFact(ug, new Date('2026-12-13'))).toBe('Completed B.Tech in CSE in 2026');
    expect(degreeFact(ug, new Date('2027-03-01'))).toBe('Completed B.Tech in CSE in 2026');
  });
  it('is still a student before the course ends', () => {
    expect(degreeFact(ug, new Date('2026-03-01'))).toBe('B.Tech in CSE student, graduating in 2026');
    expect(degreeFact({ ...ug, endYear: 2027 }, new Date('2026-12-13'))).toBe('B.Tech in CSE student, graduating in 2027');
  });
});

describe('drafts survive a vague classification', () => {
  const fields = [
    f('d1', 'Tell us about a project you are proud of', 'textarea'),
    f('d2', 'Anything else you would like us to know?', 'textarea'),
    f('d3', 'Where did you hear about this role?', 'text'),
  ];
  const decisions = matchByRules(fields, profile);
  const plan = planAiStep(fields, decisions, profile)!;
  const opts = { threshold: 0.8, restore: (t: string) => t };
  const out: FillFormOutput = {
    fields: plan.input.fields.map((x) =>
      x.fieldId === 'd3' ? { fieldId: x.fieldId, fieldType: 'how_heard', confidence: 0.9 } : { fieldId: x.fieldId, fieldType: 'unknown', confidence: 0.3 },
    ),
    drafts: plan.input.questions.map((q) => ({ fieldId: q.fieldId, text: `Draft for ${q.fieldId}`, usedFacts: [], confidence: 0.6 })),
  };
  const merged = new Map(applyAiResult(fields, decisions, plan, out, profile, opts).map((d) => [d.fieldId, d]));

  it('keeps a written draft when the question was classed unknown', () => {
    for (const id of ['d1', 'd2']) expect(merged.get(id)).toMatchObject({ status: 'suggested', source: 'ai', value: `Draft for ${id}` });
  });

  it('never drafts what only the user knows', () => {
    expect(merged.get('d3')?.status).toBe('needs_you');
  });
});
