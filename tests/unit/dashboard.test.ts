import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { duplicatePairs, editAnswer, filterAnswers, mergeAnswers, mergeWarnings, searchAnswers } from '@/lib/answerBank';
import {
  changeStatus, dayLabel, DUPLICATE_WINDOW_MS, dueFollowUps, filterApps, findDuplicate, fromDateInput, inDays, isWebLink, manualApplication, pendingFollowUps, STATUS_SLIP_MS, toDateInput,
} from '@/lib/applications';
import { matchFromBank, usableAnswer } from '@/lib/bank';
import { EMBEDDING_MODEL } from '@/lib/constants';
import { matchByRules } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { applicationSchema } from '@/lib/schemas';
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

describe('answer bank: filters and duplicates', () => {
  const ids = (list: Answer[]) => duplicatePairs(list).map((p) => p.map((a) => a.id));
  /** A vector with this similarity to vec(0). */
  const near = (score: number) => [score, Math.sqrt(1 - score * score), 0, 0];

  it('filters', () => {
    const list = [ans('a', 'A?', { locked: true }), ans('b', 'B?', { needsConfirm: true }), ans('c', 'C?', { type: 'open' }), ans('d', 'D?', { draftOnly: true })];
    expect((['all', 'locked', 'check', 'drafts'] as const).map((f) => filterAnswers(list, f).map((a) => a.id).join())).toEqual(['a,b,c,d', 'a', 'b', 'c,d']);
  });

  it('suggests close questions, and fairly close ones only with the same answer', () => {
    const a = ans('a', 'Do you own a laptop?');
    expect(ids([a, ans('b', 'Laptop available?', { embedding: near(0.9), answer: 'Yes, new' })])).toEqual([['a', 'b']]);
    expect(ids([a, ans('b', 'Laptop available?', { embedding: near(0.7) })])).toEqual([['a', 'b']]);
    expect(ids([a, ans('b', 'Laptop available?', { embedding: near(0.7), answer: 'No' })])).toEqual([]);
    expect(ids([a, ans('b', 'Do you have a car?', { embedding: near(0.5) })])).toEqual([]);
  });

  it('never suggests questions the guard tells apart, other types, or written with short answers', () => {
    expect(ids([ans('a', 'Current CTC'), ans('b', 'Expected CTC')])).toEqual([]);
    expect(ids([ans('a', 'Q one', { fieldType: 'notice_period' }), ans('b', 'Q two', { fieldType: 'current_ctc' })])).toEqual([]);
    expect(ids([ans('a', 'Q one', { type: 'open' }), ans('b', 'Q two')])).toEqual([]);
  });

  it('works before anything is embedded, for the same wording only', () => {
    const none = { embedding: [], embeddingModel: '' };
    expect(ids([ans('a', 'Own a laptop?', none), ans('b', 'own a laptop', none), ans('c', 'Laptop available?', none)])).toEqual([['a', 'b']]);
    expect(ids([ans('a', 'Rate your C skills', none), ans('b', 'Rate your C++ skills', none)])).toEqual([]);
  });

  it('each answer is in one pair, and "Keep both" is remembered, also after a merge', () => {
    const three = [ans('a', 'Q one'), ans('b', 'Q two'), ans('c', 'Q three')];
    expect(ids(three)).toEqual([['a', 'b']]);
    expect(ids([ans('a', 'Q one'), ans('b', 'Q two', { notSameAs: ['a'] })])).toEqual([]);
    expect(mergeAnswers(ans('a', 'Q one'), [ans('b', 'Q two', { notSameAs: ['c', 'a'] })], 1).notSameAs).toEqual(['c']);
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

  it('the longest waiting follow-up comes first, and later ones are known', () => {
    const now = new Date(2026, 11, 20, 10).getTime();
    const apps = [app('later', { followUpOn: inDays(2, now) }), app('today', { followUpOn: inDays(0, now) }), app('old', { followUpOn: inDays(-3, now) }), app('none')];
    expect(dueFollowUps(apps, now).map((a) => a.id)).toEqual(['old', 'today']);
    expect(pendingFollowUps(apps).map((a) => a.id)).toEqual(['old', 'today', 'later']);
  });

  it('quick follow-up dates cross months and years by calendar day', () => {
    const late = new Date(2026, 11, 29, 23, 50).getTime();
    expect(toDateInput(inDays(3, late))).toBe('2027-01-01');
    expect(inDays(3, late)).toBe(fromDateInput('2027-01-01'));
    expect([0, 1, -1].map((d) => dayLabel(inDays(d, late), late))).toEqual(['Today', 'Tomorrow', 'Yesterday']);
    expect(dayLabel(inDays(3, late), late)).toContain('2027');
    expect(dayLabel(inDays(-5, late), late)).not.toContain('2026');
  });
});

describe('status history', () => {
  const now = 1_000_000_000;
  const at = (status: Application['status'], t: number) => ({ status, at: t });

  it('adds each change with its time', () => {
    const first = changeStatus(app('a', { statusHistory: [at('applied', 5)] }), 'interview', now);
    expect(first).toEqual({ status: 'interview', statusHistory: [at('applied', 5), at('interview', now)] });
    const second = changeStatus(app('a', first), 'offer', now + STATUS_SLIP_MS);
    expect(second.statusHistory!.map((h) => h.status)).toEqual(['applied', 'interview', 'offer']);
  });
  it('older applications: "applied" has a known day, anything else does not', () => {
    expect(changeStatus(app('a'), 'interview', now).statusHistory).toEqual([at('applied', 1000), at('interview', now)]);
    expect(changeStatus(app('a', { status: 'interview' }), 'offer', now).statusHistory).toEqual([at('interview', 0), at('offer', now)]);
  });
  it('a slip that is put right within a minute leaves no trace', () => {
    const slip = changeStatus(app('a'), 'rejected', now);
    expect(changeStatus(app('a', slip), 'interview', now + 1000).statusHistory).toEqual([at('applied', 1000), at('interview', now + 1000)]);
    expect(changeStatus(app('a', slip), 'applied', now + 1000)).toEqual({ status: 'applied', statusHistory: [at('applied', 1000)] });
  });
});

describe('adding an application by hand', () => {
  const now = new Date(2026, 11, 20, 15).getTime();
  const entry = { role: ' APM ', company: 'Acme', source: 'LinkedIn', link: '', appliedOn: '2026-12-20' };

  it('is marked as added by hand and passes the schema', () => {
    const r = manualApplication(entry, 'x', now);
    expect(r).toMatchObject({ ok: true, app: { role: 'APM', site: 'LinkedIn', url: '', appliedOn: now, manual: true, fieldsTotal: 0 } });
    expect(r.ok && applicationSchema.safeParse(r.app).success).toBe(true);
    const past = manualApplication({ ...entry, appliedOn: '2026-12-01', link: 'jobs.example.com/1' }, 'x', now);
    expect(past).toMatchObject({ ok: true, app: { url: 'https://jobs.example.com/1', appliedOn: fromDateInput('2026-12-01') } });
  });
  it('says what is wrong', () => {
    const error = (patch: Partial<typeof entry>) => {
      const r = manualApplication({ ...entry, ...patch }, 'x', now);
      return r.ok ? '' : r.error;
    };
    expect(error({ role: '', company: ' ' })).toMatch(/role or the company/);
    expect(error({ appliedOn: '2026-12-21' })).toMatch(/future/);
    expect(error({ appliedOn: '' })).toMatch(/Pick the day/);
    expect(error({ link: 'javascript:alert(1)' })).toMatch(/link/);
    expect(error({ role: '' })).toBe('');
  });
  it('only web links are links', () => {
    expect(isWebLink('https://a.com')).toBe(true);
    for (const u of ['', 'javascript:alert(1)', 'chrome://settings', 'nonsense']) expect(isWebLink(u)).toBe(false);
  });
});
