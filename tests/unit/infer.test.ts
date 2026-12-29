// Answers that follow from the profile: rules, options in other words, and what the AI may answer from facts.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyAiResult, planAiStep, runAiStep } from '@/lib/aiStep';
import { factsForAnswers } from '@/lib/draftFacts';
import { formatValue } from '@/lib/formatter';
import { ageOn, answerableFromFacts, infer } from '@/lib/infer';
import { matchByRules, matchField } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { answerFromFactsPrompt, type AnswerFromFactsInput } from '@/lib/prompts/answer_from_facts';
import { assertNoPII, makeRedactor } from '@/lib/redact';
import { DEFAULT_SETTINGS } from '@/lib/schemas';
import type { Profile, ScannedField } from '@/lib/types';
import { answerYesNo } from '@/lib/yesNo';

const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
if (!parsed.ok) throw new Error('profile');
const profile: Profile = {
  ...parsed.profile,
  identity: { ...parsed.profile.identity, dob: '2003-01-15' },
  languages: ['English', 'Hindi (native)'],
  skills: [
    { name: 'Python', aliases: [], group: 'x', tracks: [] },
    { name: 'SQL', aliases: ['MySQL'], group: 'x', tracks: [] },
  ],
  experience: [{ id: 'e', company: 'Acme', title: 'Data Analyst Intern', start: '2026-01', end: '2026-06', bullets: [], tracks: [] }],
  projects: [],
  education: [{ level: 'ug', institution: 'X', degree: 'B.Tech', branch: 'Computer Science', endYear: 2026, score: { kind: 'cgpa', value: 8.1, outOf: 10 } }],
  screeningDefaults: { ...parsed.profile.screeningDefaults, totalExperienceMonths: 0 },
};
const NOW = new Date(2026, 11, 29);
const f = (label: string, kind: ScannedField['kind'] = 'text', options?: string[], id = 'x'): ScannedField => ({ fieldId: id, kind, label, required: false, currentValue: '', ...(options ? { options } : {}) });

describe('yes/no from the profile', () => {
  it.each([
    ['Do you speak Hindi?', 'Yes'],
    ['Are you fluent in English and Hindi?', 'Yes'],
    ['Do you have experience with Python?', 'Yes'],
    ['Do you have hands-on experience in Python and SQL?', 'Yes'],
    ['Are you familiar with Java or Python?', 'Yes'],
    ['Have you worked with MySQL?', 'Yes'],
    ['Are you 18 years or older?', 'Yes'],
    ['Are you above 18 years of age?', 'Yes'],
    ['Are you at least 25 years old?', 'No'],
    ['Are you currently a student?', 'No'],
    ['Are you a fresher?', 'Yes'],
  ])('%s → %s', (q, want) => expect(answerYesNo(q, profile, NOW)?.value).toBe(want));

  it.each([
    'Do you speak German?', // not on the list is no proof of "No"
    'Do you have experience with Python and Kubernetes?',
    'Do you have experience with Python in production?',
    'Do you have 3 years of experience with Python?',
    'Do you have experience with Docker?',
    'Are you 18?',
    'Are you a student of design or willing to become one?',
    'Do you not speak Hindi?',
  ])('stays silent on "%s"', (q) => expect(answerYesNo(q, profile, NOW)).toBeUndefined());
});

describe('facts no field is named after', () => {
  it('works out the age, also as a range', () => {
    expect(ageOn('2003-12-30', NOW)).toBe(22);
    expect(ageOn('2003-12-29', NOW)).toBe(23);
    expect(infer(f('Age'), profile, NOW)?.value).toBe('23');
    expect(infer(f('How old are you?', 'select', ['Under 18', '18-24', '25-34']), profile, NOW)?.value).toBe('18-24');
    expect(infer(f('Age of the company'), profile, NOW)).toBeUndefined();
  });
  it('knows the time zone and currency of the country', () => {
    expect(infer(f('Time zone', 'select', ['(UTC+02:00) Israel, IST', '(UTC+05:30) Chennai, Kolkata, Mumbai', '(UTC+05:30) Colombo']), profile, NOW)?.value).toBe('(UTC+05:30) Chennai, Kolkata, Mumbai');
    expect(infer(f('Preferred currency', 'select', ['USD', 'INR']), profile, NOW)?.value).toBe('INR');
    expect(infer(f('Are you comfortable working in the US time zone?'), profile, NOW)).toBeUndefined();
  });
  it('is a suggestion, never silent', () => {
    expect(matchField(f('Time zone', 'select', ['EST', 'IST (+5:30)']), profile)).toMatchObject({ status: 'suggested', value: 'IST (+5:30)', note: expect.stringContaining('Check it') as string });
  });
});

describe('options worded differently', () => {
  const pick = (type: 'gender' | 'degree', value: string, options: string[]) => {
    const r = formatValue(type, value, f('Q', 'select', options));
    return r.ok ? r.value : undefined;
  };
  it.each([
    ['gender', 'Male', ['Woman', 'Man', 'Non-binary'], 'Man'],
    ['gender', 'Female', ['M', 'F'], 'F'],
    ['degree', 'B.Tech', ['Bachelor of Arts', 'Bachelor of Technology', 'Bachelor of Science'], 'Bachelor of Technology'],
    ['degree', 'B.Tech', ['B.Sc', 'B.E./B.Tech', 'M.Tech'], 'B.E./B.Tech'],
    ['degree', 'B.Tech', ['High school', "Bachelor's Degree", "Master's Degree"], "Bachelor's Degree"],
    ['degree', 'B.Tech', ['Diploma', 'Undergraduate', 'Postgraduate'], 'Undergraduate'],
    ['degree', 'MBA', ["Bachelor's", "Master's", 'PhD'], "Master's"],
  ] as const)('%s %s in %j → %s', (type, value, options, want) => expect(pick(type, value, [...options])).toBe(want));
  it('does not pick another degree or guess', () => {
    expect(pick('degree', 'B.Tech', ['Bachelor of Arts', 'Bachelor of Commerce'])).toBeUndefined();
    expect(pick('degree', 'B.Tech', ['Bachelor of Arts', 'Other'])).toBeUndefined();
    expect(pick('gender', 'Male', ['Female', 'Prefer not to say'])).toBeUndefined();
  });
});

describe('what the AI may answer from facts', () => {
  it.each(['Which best describes your background?', 'Have you completed an internship?', 'Have you worked on a machine learning project?', 'Current status'])('may: %s', (label) => expect(answerableFromFacts({ label, kind: 'text' })).toBe(true));
  it.each([
    'Will you require visa sponsorship?', 'What is your gender?', 'Do you have a disability?', 'Expected salary', 'Have you previously worked for us?', 'Do you know anyone at the company?',
    'I agree to the terms', 'Have you ever been convicted of a crime?', 'How many years of Python?', 'Rate your Excel skills', 'Are you a citizen of India?', 'Are you legally authorized to work in India?', 'When can you start?',
  ])('may not: %s', (label) => expect(answerableFromFacts({ label, kind: 'text' })).toBe(false));

  const input: AnswerFromFactsInput = {
    questions: [
      { fieldId: 'f1', label: 'Which best describes you?', options: ['Student', 'Recent graduate'] },
      { fieldId: 'f2', label: 'Have you used Kubernetes?', options: ['Yes', 'No'] },
      { fieldId: 'f3', label: 'Current status' },
    ],
    facts: ['Completed B.Tech in Computer Science in 2026', 'Skills: Python, SQL'],
    backed: ['Python', 'SQL'],
  };
  const a = (fieldId: string, answer: string | null, fact: string | null = input.facts[0]!) => ({ fieldId, answer, fact, confidence: 0.9 });
  const problems = (...answers: ReturnType<typeof a>[]) => answerFromFactsPrompt.validate!(input, { answers });
  it('accepts an option that rests on a given fact, and "the facts do not say"', () => {
    expect(problems(a('f1', 'Recent graduate'), a('f2', null, null), a('f3', 'Recent graduate'))).toEqual([]);
  });
  it.each([
    [a('f1', 'Graduate'), /not one of its options/],
    [a('f1', 'Student', 'Studies at MIT'), /copied exactly/],
    [a('f1', 'Student', null), /copied exactly/],
    [a('f2', 'No', input.facts[1]!), /do not mention Kubernetes/],
    [a('f2', 'Yes', input.facts[1]!), /do not mention Kubernetes/],
    [a('f3', 'Led a team of 12 with Docker'), /Docker/],
    [a('f9', 'x'), /not in the request/],
  ])('refuses %j', (answer, why) => {
    expect(problems(answer).join()).toMatch(why);
    expect(answerFromFactsPrompt.salvage!(input, { answers: [answer, a('f3', 'Recent graduate')] }).output.answers.map((x) => x.fieldId)).toEqual(['f3']);
  });

  const fields = [
    f('Which best describes your background?', 'select', ['Student', 'Recent graduate'], 'bg'),
    f('Do you have a disability?', 'select', ['Yes', 'No'], 'dis'),
    f('Desired salary band', 'select', ['A', 'B'], 'pay'),
  ];
  const rules = matchByRules(fields, profile).map((d) => ({ ...d, status: 'needs_you' as const, fieldType: undefined, value: undefined }));

  it('sends only the questions it may answer, and nothing that identifies the user', () => {
    const plan = planAiStep(fields, rules, profile)!;
    expect(plan.answers!.questions.map((q) => q.fieldId)).toEqual(['bg']);
    expect(plan.answers!.facts.length).toBeLessThanOrEqual(20);
    const prompt = makeRedactor(profile.identity).redact(answerFromFactsPrompt.buildPrompt(plan.answers!)); // as runTask does
    expect(() => assertNoPII(prompt, profile.identity)).not.toThrow();
    expect(prompt).not.toMatch(/Pune|2003|India|LPA|stipend/);
    expect(factsForAnswers(profile, ['x'], 20, NOW)).toEqual(expect.arrayContaining(['Languages: English, Hindi (native)', 'Full-time work experience: none yet']));
  });

  it('uses the answer as a suggestion with its reason, not for what only the user knows, and a failure changes nothing', async () => {
    const plan = planAiStep(fields, rules, profile)!;
    const classify = async () => ({
      ok: true as const, restore: (t: string) => t,
      output: { fields: [{ fieldId: 'f1', fieldType: 'unknown', option: null, confidence: 0.4 }, { fieldId: 'f2', fieldType: 'yes_no_generic', option: 'No', confidence: 0.95 }, { fieldId: 'f3', fieldType: 'expected_ctc', option: null, confidence: 0.9 }] },
    });
    const draft = async () => ({ ok: false as const, error: 'x', reason: 'provider' as const });
    const answer = async (i: AnswerFromFactsInput) => {
      expect(i.questions[0]!.fieldId).toBe('f1');
      return { ok: true as const, restore: (t: string) => t, output: { answers: [{ fieldId: 'f1', answer: 'Recent graduate', fact: 'Completed B.Tech in Computer Science in 2026', confidence: 0.85 }] } };
    };
    const step = await runAiStep(fields, rules, plan, profile, DEFAULT_SETTINGS, { classify, draft, answer }, (t) => t);
    expect(step.decisions[0]).toMatchObject({ status: 'suggested', value: 'Recent graduate', source: 'ai', note: 'AI 0.85, because your profile says “Completed B.Tech in Computer Science in 2026”. Check it' });
    // The classifier knows nothing about the user, so it never answers a personal question.
    expect(step.decisions[1]!.status).toBe('needs_you');

    const without = await runAiStep(fields, rules, plan, profile, DEFAULT_SETTINGS, { classify, draft, answer: () => Promise.reject(new Error('down')) }, (t) => t);
    expect(without.decisions[0]!.status).toBe('needs_you');
    expect(without.notes).toEqual([]);

    const pay = applyAiResult(fields, rules, plan, { fields: [{ fieldId: 'pay', fieldType: 'expected_ctc', option: null, confidence: 0.9 }], drafts: [], answers: [{ fieldId: 'pay', answer: 'A', fact: 'x', confidence: 1 }] }, { ...profile, screeningDefaults: { ...profile.screeningDefaults, expectedCtcLpa: undefined } }, { threshold: 0.8, restore: (t) => t });
    expect(pay[2]!.status).toBe('needs_you');
  });
});
