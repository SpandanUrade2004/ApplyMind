import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { MockLanguageModelV4 } from 'ai/test';
import { beforeEach, describe, expect, it } from 'vitest';
import { draftQuestion } from '@/lib/draftStream';
import { streamModel } from './streamMock';
import { applyAiResult, draftInputFor, planAiStep, runAiStep } from '@/lib/aiStep';
import { degreeFact, factsForQuestion, MAX_FACTS, profileFacts } from '@/lib/draftFacts';
import type { ClassifyFieldsInput } from '@/lib/prompts/classify_fields';
import { DEFAULT_THRESHOLDS } from '@/lib/constants';
import { db } from '@/lib/db';
import { runTask, speedOptions, temperatureFor } from '@/lib/llm';
import { APICallError } from 'ai';
import { matchByRules } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { classifyFieldsPrompt, draftOpenAnswersPrompt } from '@/lib/prompts';
import type { AiOutput } from '@/lib/aiStep';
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
    const ids = plan.classify!.fields.map((x) => x.fieldId);
    expect(ids).toEqual(expect.arrayContaining(['pref', 'q9']));
    for (const never of ['name', 'email', 'cv', 'agree']) expect(ids).not.toContain(never);
    expect(plan.drafts!.questions.map((q) => q.fieldId)).toContain('why');
  });

  it('carries no identity value once redacted, and no identity fields at all', () => {
    const r = makeRedactor(profile.identity);
    const text = r.redact(classifyFieldsPrompt.buildPrompt(plan.classify!)) + plan.drafts!.questions.map((q) => r.redact(draftOpenAnswersPrompt.buildPrompt(draftInputFor(q, profile, plan.drafts!.context)))).join('\n');
    expect(() => assertNoPII(text, profile.identity)).not.toThrow();
    const facts = profileFacts(profile).join('\n');
    for (const v of [profile.identity.email, profile.identity.phone, profile.identity.city, profile.identity.linkedin!]) {
      expect(facts).not.toContain(v);
    }
  });

  it('does not ask the AI what only the user knows (known type, no profile value)', () => {
    expect(plan.classify!.fields.map((x) => x.fieldId)).not.toContain('src');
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
  const out: AiOutput = {
    company: 'Acme Labs',
    role: 'Data Intern',
    fields: plan.classify!.fields.map((x) => {
      if (x.fieldId === 'pref') return { fieldId: 'pref', fieldType: 'work_mode', option: 'Full time', confidence: 0.6 };
      if (x.fieldId === 'q9') return { fieldId: 'q9', fieldType: 'unknown', option: null, confidence: 0.1 };
      if (x.fieldId === 'why') return { fieldId: 'why', fieldType: 'why_company', option: null, confidence: 0.95 };
      if (x.fieldId === 'pkg') return { fieldId: 'pkg', fieldType: 'expected_ctc', option: null, confidence: 0.92 };
      return { fieldId: x.fieldId, fieldType: 'unknown', option: null, confidence: 0.2 };
    }),
    drafts: plan.drafts!.questions.map((q) => ({ fieldId: q.fieldId, text: 'I want to join {COMPANY} as {ROLE}.', usedFacts: [], confidence: 0.7 })),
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

  it('a confident yes/no-style pick is only suggested: the classifier knows no facts about the user', () => {
    const fields = [f('mode', 'Preferred way of working', 'radio', { options: ['Remote', 'In office'] })];
    const d = matchByRules(fields, profile);
    const p = planAiStep(fields, d, profile)!;
    const o: AiOutput = { fields: [{ fieldId: 'mode', fieldType: 'yes_no_generic', option: 'Remote', confidence: 0.95 }], drafts: [] };
    expect(applyAiResult(fields, d, p, o, profile, opts)[0]).toMatchObject({ status: 'suggested', value: 'Remote' });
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
    zdrOnly: false, theme: 'system',
  };
  const input = {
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
  const good = { company: null, role: null, drafts: [{ fieldId: 'q', text: 'Because {NAME} likes data.', usedFacts: ['Built a churn model'], confidence: 0.7 }] };

  beforeEach(async () => {
    await db.requestLog.clear();
  });

  it('redacts, logs exactly what was sent, and never logs the key', async () => {
    const model = new MockLanguageModelV4({ doGenerate: result(good) });
    const res = await runTask(draftOpenAnswersPrompt, input, { settings, identity: profile.identity, model });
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
    expect(logs[0]).toMatchObject({ task: 'draft_open_answers', ok: true, promptVersion: draftOpenAnswersPrompt.version, attempt: 1 });
    expect(model.doGenerateCalls[0]!.temperature).toBe(0); // gemini 'mock-model' is not Gemini 3+
  });

  it('retries once with the problems appended, then succeeds', async () => {
    const wrong = { drafts: [{ ...good.drafts[0]!, fieldId: 'zzz' }] };
    const model = new MockLanguageModelV4({ doGenerate: [result(wrong), result(good)] });
    const res = await runTask(draftOpenAnswersPrompt, input, { settings, identity: profile.identity, model });
    expect(res.ok).toBe(true);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(JSON.stringify(model.doGenerateCalls[1]!.prompt)).toContain('previous answer was not accepted');
    expect((await db.requestLog.toArray()).map((l) => l.ok).sort()).toEqual([false, true]);
  });

  it('gives a typed failure after the retry, so callers fall back', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [result({ nope: 1 }), result({ nope: 2 })] });
    const res = await runTask(draftOpenAnswersPrompt, input, { settings, identity: profile.identity, model });
    expect(res.ok).toBe(false);
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it('does not call anything without a key', async () => {
    const res = await runTask(draftOpenAnswersPrompt, input, { settings: { ...settings, apiKey: '' }, identity: profile.identity });
    expect(res).toMatchObject({ ok: false, reason: 'not_configured' });
  });
});

describe('speedOptions', () => {
  it('keeps Gemini thinking short only for known families', () => {
    expect(speedOptions({ provider: 'gemini', model: 'gemini-2.5-flash' })).toEqual({ google: { thinkingConfig: { thinkingBudget: 0 } } });
    expect(speedOptions({ provider: 'gemini', model: 'models/gemini-3.5-flash' })).toEqual({ google: { thinkingConfig: { thinkingLevel: 'minimal' } } });
    expect(speedOptions({ provider: 'gemini', model: 'gemini-3.5-flash-lite' })).toEqual({ google: { thinkingConfig: { thinkingLevel: 'minimal' } } });
    expect(speedOptions({ provider: 'gemini', model: 'gemini-3.1-pro-preview' })).toEqual({ google: { thinkingConfig: { thinkingLevel: 'low' } } });
    expect(speedOptions({ provider: 'gemini', model: 'gemma-3-27b-it' })).toBeUndefined();
    expect(speedOptions({ provider: 'openai', model: 'gpt-5-mini' })).toBeUndefined();
    expect(speedOptions({ provider: 'groq', model: 'openai/gpt-oss-20b' })).toEqual({ groq: { reasoningEffort: 'low' } });
    expect(speedOptions({ provider: 'groq', model: 'llama-3.1-8b-instant' })).toBeUndefined();
  });

  it("falls back from 'minimal' to 'low' when only 'minimal' is rejected", async () => {
    const settings: Settings = {
      provider: 'gemini', model: 'gemini-3.5-flash', apiKey: 'k', autoFillThreshold: 0.85, suggestThreshold: 0.7,
      llmConfidenceThreshold: 0.8, enabledSites: [], disabledFields: {}, assistMode: true, zdrOnly: false, theme: 'system',
    };
    const levels: unknown[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (opts) => {
        const level = (opts.providerOptions?.google?.thinkingConfig as { thinkingLevel?: string } | undefined)?.thinkingLevel;
        levels.push(level);
        if (level === 'minimal') {
          throw new APICallError({ message: 'thinking_level minimal is not supported', url: 'x', requestBodyValues: {}, statusCode: 400, isRetryable: false });
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ fields: [] }) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
          warnings: [],
        };
      },
    });
    const res = await runTask(classifyFieldsPrompt, { fields: [], allowedTypes: [] }, { settings, identity: profile.identity, model });
    expect(res.ok).toBe(true);
    expect(levels).toEqual(['minimal', 'low']);
  });

  it('retries without the setting if the model rejects it', async () => {
    const settings: Settings = {
      provider: 'gemini', model: 'gemini-3.5-flash', apiKey: 'k', autoFillThreshold: 0.85, suggestThreshold: 0.7,
      llmConfidenceThreshold: 0.8, enabledSites: [], disabledFields: {}, assistMode: true, zdrOnly: false, theme: 'system',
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
    const res = await runTask(classifyFieldsPrompt, { fields: [], allowedTypes: [] }, { settings, identity: profile.identity, model });
    expect(res.ok).toBe(true);
    expect(calls).toBe(3); // 'minimal' rejected → 'low' rejected → no setting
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
  const out: AiOutput = {
    fields: plan.classify!.fields.map((x) =>
      x.fieldId === 'd3' ? { fieldId: x.fieldId, fieldType: 'how_heard', option: null, confidence: 0.9 } : { fieldId: x.fieldId, fieldType: 'unknown', option: null, confidence: 0.3 },
    ),
    drafts: plan.drafts!.questions.map((q) => ({ fieldId: q.fieldId, text: `Draft for ${q.fieldId}`, usedFacts: [], confidence: 0.6 })),
  };
  const merged = new Map(applyAiResult(fields, decisions, plan, out, profile, opts).map((d) => [d.fieldId, d]));

  it('keeps a written draft when the question was classed unknown', () => {
    for (const id of ['d1', 'd2']) expect(merged.get(id)).toMatchObject({ status: 'suggested', source: 'ai', value: `Draft for ${id}` });
  });

  it('never drafts what only the user knows', () => {
    expect(merged.get('d3')?.status).toBe('needs_you');
  });
});

describe('runAiStep: classify and drafts in parallel', () => {
  const fields: ScannedField[] = [
    { fieldId: 'pkg', kind: 'text', label: 'Your package expectation for this role?', required: false, currentValue: '' },
    { fieldId: 'why', kind: 'textarea', label: 'Why do you want to join us?', required: false, currentValue: '' },
  ];
  const rules = matchByRules(fields, profile);
  const settingsLite = { provider: 'gemini' as const, llmConfidenceThreshold: 0.8 };
  const classifyOk = async (input: ClassifyFieldsInput) => ({
    ok: true as const,
    output: { fields: input.fields.map((f) => ({ fieldId: f.fieldId, fieldType: f.label.startsWith('Why') ? 'why_company' : 'expected_ctc', option: null, confidence: 0.95 })) },
    restore: (t: string) => t,
  });

  it('fills classified fields at once while a slow drafts call is still running', async () => {
    const plan = planAiStep(fields, rules, profile)!;
    expect(plan.classify).toBeDefined();
    expect(plan.drafts).toBeDefined();
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    let draftsStarted = false;
    const step = await runAiStep(fields, rules, plan, profile, settingsLite, {
      classify: classifyOk,
      draft: async () => {
        draftsStarted = true; // started in parallel, before classify returned
        await slow;
        return { ok: false, error: 'Google Gemini did not answer within 30 seconds', reason: 'provider' };
      },
    }, (t) => t);
    expect(draftsStarted).toBe(true);
    const pkg = step.decisions.find((d) => d.fieldId === 'pkg')!;
    expect(pkg.status).toBe('filled');
    expect(step.decisions.find((d) => d.fieldId === 'why')!.note).toBe('Drafting an answer…');
    expect(step.drafts).toBeDefined();

    release(); // drafts time out: classified field stays filled, open question needs you
    const final = await step.drafts!.final();
    expect(final.decisions.find((d) => d.fieldId === 'pkg')!.status).toBe('filled');
    const why = final.decisions.find((d) => d.fieldId === 'why')!;
    expect(why.status).toBe('needs_you');
    expect(why.note).not.toBe('Drafting an answer…');
    expect(why.value).toBeUndefined();
    expect(final.notes.join(' ')).toMatch(/30 seconds/);
  });

  it('sends no drafts request when the form has no open questions', async () => {
    const only: ScannedField[] = [{ fieldId: 'mode', kind: 'select', label: 'Mode', options: ['Remote', 'Office'], required: false, currentValue: '' }];
    const plan = planAiStep(only, matchByRules(only, profile), profile)!;
    expect(plan.drafts).toBeUndefined();
    let called = false;
    const step = await runAiStep(only, matchByRules(only, profile), plan, profile, settingsLite, {
      classify: classifyOk,
      draft: async () => {
        called = true;
        return { ok: true, output: { company: null, role: null, drafts: [] }, restore: (t) => t };
      },
    }, (t) => t);
    expect(called).toBe(false);
    expect(step.drafts).toBeUndefined();
  });
});

describe('answers that are only partly valid', () => {
  const uuid = 'top|#edu-desc-e3799e70-e701-4c2e-98cc-d25beb015ce8';
  const hiring = 'top|#hiring-manager-message-input';
  const fields: ScannedField[] = [
    { fieldId: uuid, kind: 'textarea', label: 'Description', required: false, currentValue: '' },
    { fieldId: hiring, kind: 'textarea', label: 'Message to the Hiring Manager', required: false, currentValue: '' },
    { fieldId: 'pkg', kind: 'text', label: 'Desired pay', required: false, currentValue: '' },
  ];
  const settings: Settings = {
    provider: 'custom', model: 'm', apiKey: 'k', autoFillThreshold: 0.85, suggestThreshold: 0.7,
    llmConfidenceThreshold: 0.8, enabledSites: [], disabledFields: {}, assistMode: true, zdrOnly: false, theme: 'system',
  };
  const reply = (o: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(o) }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
    warnings: [],
  });

  it('keeps the answers it got when the model keeps skipping questions, and sends short ids; a failed draft affects only its question', async () => {
    const rules = matchByRules(fields, profile).map((d) => ({ ...d, status: 'needs_you' as const, fieldType: undefined, value: undefined }));
    const plan = planAiStep(fields, rules, profile)!;
    const classifyModel = new MockLanguageModelV4({
      // Skips f1 and f2 both times, as in the reported failure.
      doGenerate: async () => reply({ fields: [{ fieldId: 'f3', fieldType: 'expected_ctc', option: null, confidence: 0.95 }] }),
    });
    // Drafts the hiring-manager message; returns nothing usable for the vague "Description" (both tries).
    const draftModel = streamModel((prompt) =>
      prompt.includes('Hiring Manager')
        ? { text: JSON.stringify({ company: null, role: null, drafts: [{ fieldId: 'q1', text: 'Hello, I would like to apply.', usedFacts: [], confidence: 0.7 }] }) }
        : { text: JSON.stringify({ company: null, role: null, drafts: [] }) },
    );
    const ctx = { settings, identity: profile.identity };
    const step = await runAiStep(fields, rules, plan, profile, settings, {
      classify: (i) => runTask(classifyFieldsPrompt, i, { ...ctx, model: classifyModel }),
      draft: (i) => draftQuestion(i, ctx, { models: { m: draftModel } }),
    }, (t) => t);
    expect(classifyModel.doGenerateCalls).toHaveLength(2); // still asks once more for the missing ones
    const sent = JSON.stringify(classifyModel.doGenerateCalls[0]!.prompt);
    expect(sent).not.toContain('e3799e70');
    expect(sent).toContain('f1');

    const final = await step.drafts!.final();
    const by = (id: string) => final.decisions.find((d) => d.fieldId === id)!;
    expect(by('pkg')).toMatchObject({ status: 'filled', fieldType: 'expected_ctc' });
    expect(by(hiring)).toMatchObject({ status: 'suggested', value: 'Hello, I would like to apply.' });
    expect(by(uuid).status).toBe('needs_you');
    expect(by(uuid).note ?? '').not.toMatch(/Drafting/);
    expect(final.notes.join(' ')).toMatch(/did not pass checks/);
    expect(draftModel.doStreamCalls).toHaveLength(3); // 1 for the message, 2 for the description (one retry)
  });

  it('salvage never lets invalid entries through', () => {
    const c = classifyFieldsPrompt.salvage!(
      { fields: [{ fieldId: 'f1', label: 'Mode', kind: 'select', options: ['Remote'] }, { fieldId: 'f2', label: 'X', kind: 'text' }], allowedTypes: ['work_mode'] },
      { fields: [
        { fieldId: 'f1', fieldType: 'work_mode', option: 'Invented', confidence: 0.9 },
        { fieldId: 'f2', fieldType: 'email', option: null, confidence: 0.9 },
        { fieldId: 'zz', fieldType: 'work_mode', option: null, confidence: 0.9 },
      ] },
    );
    expect(c).toEqual({ kept: 1, output: { fields: [{ fieldId: 'f1', fieldType: 'work_mode', option: null, confidence: 0.9 }] } });
    const d = draftOpenAnswersPrompt.salvage!(
      { questions: [{ fieldId: 'f1', label: 'a' }, { fieldId: 'f2', label: 'b', maxLength: 5 }, { fieldId: 'f3', label: 'c' }], facts: ['Built X'] },
      { company: null, role: null, drafts: [
        { fieldId: 'f1', text: 'Led 50 people', usedFacts: ['Led 50 people'], confidence: 0.9 },
        { fieldId: 'f2', text: 'far too long', usedFacts: [], confidence: 0.9 },
        { fieldId: 'f3', text: 'I built X.', usedFacts: ['built x.'], confidence: 0.9 },
      ] },
    );
    expect(d.output.drafts.map((x) => x.fieldId)).toEqual(['f3']);
  });
});

describe('factsForQuestion', () => {
  const bullets = (id: string, texts: string[]) => texts.map((text, i) => ({ id: `${id}${i}`, text, tracks: [] }));
  // More than 25 facts, with the projects last: the old "first 25" never reached them.
  const long = {
    ...profile,
    experience: Array.from({ length: 6 }, (_, i) => ({
      id: `e${i}`, company: `Company ${i}`, title: 'Operations Intern', start: '2024-01', end: '2024-06', tracks: ['product'],
      bullets: bullets(`e${i}`, ['Wrote weekly reports for the sales desk', 'Answered customer tickets', 'Kept the stock list up to date', 'Planned the office move']),
    })),
    projects: [
      { id: 'p1', name: 'Doc Q&A Bot', tech: ['Python', 'FAISS'], tracks: ['ai_engineering'], bullets: bullets('p1', ['Built a retrieval-augmented bot over 200 manuals']) },
      { id: 'p2', name: 'EventFlow', tech: ['React'], tracks: ['product'], bullets: bullets('p2', ['Made a booking page for college events']) },
    ],
  };

  it('a project question gets project facts, and no more than the limit', () => {
    const facts = factsForQuestion(long, 'Describe a project you are proud of');
    expect(facts.length).toBeLessThanOrEqual(MAX_FACTS);
    for (const t of ['Doc Q&A Bot', 'retrieval-augmented bot', 'EventFlow', 'booking page', 'Skills: Python']) expect(facts.join('\n')).toContain(t);
  });

  it('the job and the track decide what an open question like "Why us?" gets', () => {
    const facts = factsForQuestion(long, 'Why do you want to join us?', { jdSummary: 'Requires: Python, RAG.', track: 'ai_engineering' }).join('\n');
    expect(facts).toContain('retrieval-augmented bot');
  });

  it('never sends a bullet without the job or project it belongs to', () => {
    const facts = factsForQuestion(long, 'Tell us about your work experience');
    const at = facts.findIndex((x) => x.startsWith('Wrote weekly reports') || x.startsWith('Answered customer'));
    expect(at).toBeGreaterThan(0);
    expect(facts.slice(0, at).some((x) => x.startsWith('Operations Intern at'))).toBe(true);
  });
});

describe('a draft with an invented skill', () => {
  const fields = [f('why', 'Why do you want to join us?', 'textarea')];
  const settings: Settings = {
    provider: 'custom', model: 'm', apiKey: 'k', fallbackModel: 'other', autoFillThreshold: 0.85, suggestThreshold: 0.7,
    llmConfidenceThreshold: 0.8, enabledSites: [], disabledFields: {}, assistMode: true, zdrOnly: false, theme: 'system',
  };
  const run = async (texts: string[]) => {
    let i = 0;
    const m = streamModel(() => ({ text: JSON.stringify({ company: null, role: null, drafts: [{ fieldId: 'q1', text: texts[Math.min(i++, texts.length - 1)], usedFacts: [], confidence: 0.8 }] }) }));
    const other = streamModel(() => ({ text: '{}' }));
    const rules = matchByRules(fields, profile);
    const step = await runAiStep(fields, rules, planAiStep(fields, rules, profile)!, profile, settings, {
      classify: async () => ({ ok: false, error: 'unused', reason: 'provider' }),
      draft: (input) => draftQuestion(input, { settings, identity: profile.identity }, { models: { m, other } }),
    }, (t) => t);
    return { final: await step.drafts!.final(), m, other };
  };

  it('is asked again once with the reason, then dropped, and the field says why', async () => {
    const { final, m, other } = await run(['I deployed models on Kubernetes.']);
    expect(m.doStreamCalls).toHaveLength(2);
    expect(JSON.stringify(m.doStreamCalls[1]!.prompt)).toContain('Kubernetes');
    expect(other.doStreamCalls).toHaveLength(0);
    expect(final.decisions[0]).toMatchObject({ status: 'needs_you' });
    expect(final.decisions[0]!.value).toBeUndefined();
    expect(final.decisions[0]!.note).toBe('AI draft not used: it names "Kubernetes", which is not in your profile. Write this yourself.');
  });

  it('is used when the second try is honest', async () => {
    const { final } = await run(['I deployed models on Kubernetes.', 'I build models in Python.']);
    expect(final.decisions[0]).toMatchObject({ status: 'suggested', value: 'I build models in Python.' });
  });

  it('never sends the list the check uses', async () => {
    const { m } = await run(['I build models in Python.']);
    expect(JSON.stringify(m.doStreamCalls[0]!.prompt)).not.toContain('backed');
  });
});
