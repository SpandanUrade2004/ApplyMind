import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { editAnswer, mergeAnswers, mergeWarnings, searchAnswers } from '@/lib/answerBank';
import { DUPLICATE_WINDOW_MS, dueFollowUps, filterApps, findDuplicate, fromDateInput, toDateInput } from '@/lib/applications';
import { matchFromBank, usableAnswer } from '@/lib/bank';
import { EMBEDDING_MODEL } from '@/lib/constants';
import { matchByRules } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { makeRedactor } from '@/lib/redact';
import type { Answer, Application, ScannedField } from '@/lib/types';

const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
if (!parsed.ok) throw new Error('profile');
const profile = parsed.profile;
const redactor = makeRedactor(profile.identity);

const vec = (i: number) => Array.from({ length: 4 }, (_, k) => (k === i ? 1 : 0));
const ans = (id: string, question: string, extra: Partial<Answer> = {}): Answer => ({
  id, question, fieldType: 'unknown', embedding: vec(0), embeddingModel: EMBEDDING_MODEL, answer: 'Yes', type: 'semi_fixed',
  locked: false, draftOnly: false, needsConfirm: false, timesUsed: 1, lastUsed: 10, sourceSite: 's', createdAt: 5, updatedAt: 5, ...extra,
});
const app = (id: string, extra: Partial<Application> = {}): Application => ({
  id, company: 'Acme Labs', role: 'Data Intern', site: 'internshala.com', url: 'https://x', appliedOn: 1000, status: 'applied',
  fieldsTotal: 10, fieldsAutoFilled: 8, fieldsUserEdited: 2, fillDurationSec: 300, ...extra,
});

describe('answer bank editing', () => {
  it('a changed question is embedded again; the same question keeps its vector', () => {
    const a = ans('a', 'Own a laptop?');
    const r1 = editAnswer(a, { question: 'Do you own a laptop?' }, redactor, 99);
    expect(r1.ok && r1.answer).toMatchObject({ question: 'Do you own a laptop?', embedding: [], embeddingModel: '', updatedAt: 99 });
    const r2 = editAnswer(a, { answer: 'No' }, redactor, 99);
    expect(r2.ok && r2.answer.embedding).toEqual(vec(0));
  });

  it('keeps personal details out: open answers are redacted, short ones refused', () => {
    const open = ans('o', 'Why us?', { type: 'open', draftOnly: true });
    const r = editAnswer(open, { answer: `I am ${profile.identity.fullName}, mail ${profile.identity.email}.` }, redactor, 1);
    expect(r.ok && r.answer.answer).not.toContain(profile.identity.email);
    expect(r.ok && r.answer.answer).toContain('{NAME}');
    expect(editAnswer(ans('s', 'Contact'), { answer: profile.identity.email }, redactor, 1).ok).toBe(false);
    expect(editAnswer(ans('s', 'Q'), { answer: '  ' }, redactor, 1).ok).toBe(false);
  });

  it('merge keeps one answer, folds the other wordings in, and they match', () => {
    const keep = ans('k', 'Do you own a laptop?', { timesUsed: 2, options: ['Yes', 'No'] });
    const other = ans('o', 'Laptop available?', { embedding: vec(1), timesUsed: 3, lastUsed: 50, createdAt: 1, options: ['Yes', 'No', 'Maybe'] });
    const dup = ans('d', 'do you own a laptop', { embedding: vec(2) }); // same wording as the kept one: dropped
    const m = mergeAnswers(keep, [other, dup], 100);
    expect(m).toMatchObject({ id: 'k', answer: 'Yes', timesUsed: 6, lastUsed: 50, createdAt: 1, updatedAt: 100, options: ['Yes', 'No', 'Maybe'] });
    expect(m.variants).toEqual([{ question: 'Laptop available?', embedding: vec(1) }]);
    expect(usableAnswer(m)).toBe(true);

    // A form asking it the second way now matches through the variant.
    const fields: ScannedField[] = [{ fieldId: 'f', kind: 'radio', label: 'Laptop available?', options: ['Yes', 'No'], required: false, currentValue: '' }];
    const res = matchFromBank(fields, matchByRules(fields, profile), new Map([['f', vec(1)]]), [m], { autoFill: 0.85, suggest: 0.7 });
    expect(res.decisions[0]).toMatchObject({ value: 'Yes', source: 'bank' });
    expect(res.decisions[0]!.note).toContain('Laptop available?');
  });

  it('variants from another model are left to be embedded again', () => {
    const m = mergeAnswers(ans('k', 'A?'), [ans('o', 'B?', { embeddingModel: 'old-model' })], 1);
    expect(m.variants).toEqual([{ question: 'B?', embedding: [] }]);
    expect(usableAnswer(m)).toBe(false);
  });

  it('warns before merging questions the guard says differ', () => {
    expect(mergeWarnings(ans('a', 'Current CTC'), [ans('b', 'Expected CTC')]).join(' ')).toMatch(/may ask something different/);
    expect(mergeWarnings(ans('a', 'Do you own a laptop?'), [ans('b', 'Laptop available?')])).toEqual([]);
  });

  it('search covers every wording, the answer and the site', () => {
    const list = [ans('a', 'Own a laptop?', { variants: [{ question: 'Laptop available?', embedding: [] }] }), ans('b', 'Notice period', { answer: '30 days' })];
    expect(searchAnswers(list, 'AVAILABLE').map((a) => a.id)).toEqual(['a']);
    expect(searchAnswers(list, '30 days').map((a) => a.id)).toEqual(['b']);
    expect(searchAnswers(list, '  ')).toHaveLength(2);
  });
});

describe('tracker', () => {
  it('filters by status, site, track and text', () => {
    const apps = [app('1'), app('2', { status: 'interview', track: 'product', notes: 'call Monday' }), app('3', { site: 'docs.google.com/forms' })];
    expect(filterApps(apps, { status: 'interview' }).map((a) => a.id)).toEqual(['2']);
    expect(filterApps(apps, { site: 'docs.google.com/forms' }).map((a) => a.id)).toEqual(['3']);
    expect(filterApps(apps, { track: 'product' }).map((a) => a.id)).toEqual(['2']);
    expect(filterApps(apps, { query: 'monday' }).map((a) => a.id)).toEqual(['2']);
  });

  it('duplicate = same company and role, any case or punctuation, within 60 days', () => {
    const now = 10 * DUPLICATE_WINDOW_MS;
    const apps = [app('old', { appliedOn: now - DUPLICATE_WINDOW_MS - 1 }), app('recent', { appliedOn: now - 1000, company: 'ACME labs.' })];
    expect(findDuplicate(apps, 'acme Labs', 'data intern', now)?.id).toBe('recent');
    expect(findDuplicate(apps, 'Acme Labs', 'Data Analyst', now)).toBeUndefined();
    expect(findDuplicate([apps[0]!], 'Acme Labs', 'Data Intern', now)).toBeUndefined();
    expect(findDuplicate(apps, undefined, 'Data Intern', now)).toBeUndefined();
  });

  it('follow-ups due today or earlier, open applications only; date inputs round-trip', () => {
    const now = new Date(2026, 11, 20, 10).getTime();
    const apps = [
      app('due', { followUpOn: fromDateInput('2026-12-20') }),
      app('later', { followUpOn: fromDateInput('2026-12-21') }),
      app('closed', { followUpOn: fromDateInput('2026-12-01'), status: 'rejected' }),
    ];
    expect(dueFollowUps(apps, now).map((a) => a.id)).toEqual(['due']);
    expect(toDateInput(fromDateInput('2026-03-09'))).toBe('2026-03-09');
    expect(fromDateInput('')).toBeUndefined();
  });
});
