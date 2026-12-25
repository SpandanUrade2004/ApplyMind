import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planAiStep } from '@/lib/aiStep';
import { planAnswerChanges, type CapturedField } from '@/lib/answers';
import { bankCandidates, matchFromBank } from '@/lib/bank';
import { EMBEDDING_MODEL } from '@/lib/constants';
import { matchByRules } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { makeRedactor } from '@/lib/redact';
import type { Answer, ScannedField } from '@/lib/types';

const profile = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();

/** Unit vector along `axis`, tilted toward `other` so that cosine(axis-vector, this) = sim. */
function vec(axis: number, sim = 1, other = 383): number[] {
  const v = new Array<number>(384).fill(0);
  v[axis] = sim;
  v[other] = Math.sqrt(Math.max(0, 1 - sim * sim));
  return v;
}

const answer = (over: Partial<Answer> & Pick<Answer, 'id' | 'question' | 'answer' | 'embedding'>): Answer => ({
  fieldType: 'unknown',
  embeddingModel: EMBEDDING_MODEL,
  type: 'semi_fixed',
  locked: false,
  draftOnly: false,
  needsConfirm: false,
  timesUsed: 1,
  lastUsed: 1,
  sourceSite: 'docs.google.com/forms',
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const field = (fieldId: string, label: string, kind: ScannedField['kind'] = 'text', extra: Partial<ScannedField> = {}): ScannedField => ({
  fieldId,
  label,
  kind,
  required: false,
  currentValue: '',
  ...extra,
});

const BANK: Answer[] = [
  answer({ id: 'unpaid', question: 'Are you open for unpaid roles?', answer: 'No', embedding: vec(1) }),
  answer({ id: 'ctc-cur', question: 'Current CTC', answer: '0', fieldType: 'current_ctc', embedding: vec(2) }),
  answer({ id: 'why', question: 'Why do you want to join {COMPANY}?', answer: 'I like what {COMPANY} builds.', type: 'open', draftOnly: true, fieldType: 'why_company', embedding: vec(3) }),
  answer({ id: 'pref', question: 'Work preference', answer: 'Full time', embedding: vec(4), needsConfirm: true }),
];
const T = { autoFill: 0.85, suggest: 0.7 };

function run(fields: ScannedField[], vectors: Record<string, number[]>) {
  const decisions = matchByRules(fields, profile);
  return matchFromBank(fields, decisions, new Map(Object.entries(vectors)), BANK, T);
}

describe('matchFromBank', () => {
  it('fills a paraphrased question on a second site from the bank', () => {
    const fields = [field('q', 'Would you consider an unpaid role?', 'radio', { options: ['Yes', 'No'] })];
    const r = run(fields, { q: vec(1, 0.9) });
    expect(r.decisions[0]).toMatchObject({ status: 'filled', source: 'bank', value: 'No' });
    expect(r.usedAnswerIds).toEqual(['unpaid']);
  });

  it('between the thresholds it is only a suggestion', () => {
    const r = run([field('q', 'Would you consider an unpaid role?')], { q: vec(1, 0.75) });
    expect(r.decisions[0]).toMatchObject({ status: 'suggested', value: 'No' });
  });

  it('below the suggest threshold nothing is used', () => {
    const r = run([field('q', 'Would you consider an unpaid role?')], { q: vec(1, 0.5) });
    expect(r.decisions[0]?.status).toBe('needs_you');
  });

  it('the guard rejects Expected vs Current CTC even at high similarity', () => {
    // Profile without an expected CTC, so rules leave the field to the bank.
    const p = { ...profile, screeningDefaults: { ...profile.screeningDefaults, expectedCtcLpa: undefined } };
    const fields = [field('q', 'Expected CTC (LPA)')];
    const decisions = matchByRules(fields, p);
    // Typed answer: blocked by the field-type check before the guard.
    const typed = matchFromBank(fields, decisions, new Map([['q', vec(2, 0.97)]]), BANK, T);
    expect(typed.decisions[0]?.status).toBe('needs_you');
    // Untyped answer (learned from an unrecognised label): the guard itself must reject it.
    const untyped = [answer({ id: 'ctc-u', question: 'What is your current CTC?', answer: '0', embedding: vec(2) })];
    const r = matchFromBank(fields, decisions, new Map([['q', vec(2, 0.97)]]), untyped, T);
    expect(r.decisions[0]?.status).toBe('needs_you');
    expect(r.decisions[0]?.note).toMatch(/current vs expected/);
  });

  it('never pastes a "why join" answer into another form; it becomes draft context', () => {
    const fields = [field('q', 'Why do you want to join Zeta Corp?', 'textarea')];
    const r = run(fields, { q: vec(3, 0.99) });
    expect(r.decisions[0]?.status).toBe('needs_you');
    expect(r.decisions[0]?.value).toBeUndefined();
    expect(r.pastAnswers.get('q')).toEqual([{ question: 'Why do you want to join {COMPANY}?', answer: 'I like what {COMPANY} builds.' }]);
    const plan = planAiStep(fields, r.decisions, profile, { pastAnswers: r.pastAnswers })!;
    expect(plan.drafts!.questions[0]?.pastAnswers?.[0]?.answer).toContain('{COMPANY}');
  });

  it('answers that change over time are suggestions even at high similarity', () => {
    const r = run([field('q', 'Preferred work type', 'radio', { options: ['Part time', 'Full time'] })], { q: vec(4, 0.95) });
    expect(r.decisions[0]).toMatchObject({ status: 'suggested', value: 'Full time' });
  });

  it('does not try identity, consent or already-filled fields', () => {
    const fields = [field('e', 'Email', 'email'), field('c', 'I agree to the terms', 'checkbox'), field('x', 'Anything?', 'text', { currentValue: 'hi' })];
    expect(bankCandidates(fields, matchByRules(fields, profile))).toEqual([]);
  });

  it('a saved answer that does not fit the options is not used', () => {
    const r = run([field('q', 'Would you consider an unpaid role?', 'radio', { options: ['Maybe later', 'Never'] })], { q: vec(1, 0.95) });
    expect(r.decisions[0]?.status).toBe('needs_you');
  });
});

describe('saving with embeddings', () => {
  const ctx = { site: 'internshala.com', redactor: makeRedactor(profile.identity), now: 5 };
  const c = (fieldId: string, label: string, value: string): CapturedField => ({ fieldId, label, kind: 'text', value, source: 'none', edited: true });

  it('a paraphrase (≥ 0.92, guard ok) updates the existing answer instead of duplicating it', () => {
    const r = planAnswerChanges([c('f', 'Would you take an unpaid role?', 'Yes')], BANK, { ...ctx, vectors: new Map([['f', vec(1, 0.95)]]) });
    expect(r.create).toHaveLength(0);
    expect(r.update[0]).toMatchObject({ id: 'unpaid', answer: 'Yes' });
  });

  it('a guard-rejected look-alike becomes its own answer, with its embedding', () => {
    const r = planAnswerChanges([c('f', 'Expected CTC', '6')], BANK, { ...ctx, vectors: new Map([['f', vec(2, 0.97)]]) });
    expect(r.update).toHaveLength(0);
    expect(r.create[0]).toMatchObject({ question: 'Expected CTC', embeddingModel: EMBEDDING_MODEL });
    expect(r.create[0]?.embedding).toHaveLength(384);
  });
});

describe('when the matching model cannot load', () => {
  const without = (fields: ScannedField[], answers = BANK) => {
    const decisions = matchByRules(fields, profile);
    return matchFromBank(fields, decisions, undefined, answers, T);
  };

  it('uses saved answers only for questions worded the same', () => {
    const out = without([field('a', 'Are you open for unpaid roles *'), field('b', 'Would you take an unpaid position?'), field('c', 'Work preference')]);
    expect(out.decisions[0]).toMatchObject({ status: 'filled', value: 'No', source: 'bank' });
    expect(out.decisions[1]).toMatchObject({ status: 'needs_you' });
    expect(out.decisions[2]).toMatchObject({ status: 'suggested', value: 'Full time' }); // changes over time: still checked
    expect(out.usedAnswerIds).toEqual(['unpaid', 'pref']);
  });

  it('also for answers not embedded yet and for other wordings kept by a merge', () => {
    const merged = answer({ id: 'm', question: 'Shift', answer: 'Day', embedding: [], embeddingModel: '', variants: [{ question: 'Preferred shift timing', embedding: [] }] });
    expect(without([field('a', 'Preferred shift timing')], [merged]).decisions[0]).toMatchObject({ status: 'filled', value: 'Day' });
  });

  it('keeps C and C++ apart, leaves identity alone, and never pastes an open answer', () => {
    const c = answer({ id: 'c', question: 'Years of practice with C', answer: '3', embedding: vec(5) });
    expect(without([field('a', 'Years of practice with C++')], [c]).decisions[0]).toMatchObject({ status: 'needs_you' });
    const open = without([field('w', 'Why do you want to join {COMPANY}?', 'textarea')]);
    expect(open.decisions[0]).toMatchObject({ status: 'needs_you' });
    expect(open.pastAnswers.get('w')).toHaveLength(1);
    const mail = answer({ id: 'e', question: 'Father’s email', answer: 'x', embedding: vec(6) });
    expect(without([field('e', 'Email', 'email')], [mail]).decisions[0]).toMatchObject({ source: 'profile' });
  });
});
