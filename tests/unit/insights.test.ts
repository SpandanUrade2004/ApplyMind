import { describe, expect, it } from 'vitest';
import { headline, missingSkills, perWeek, responseRates, weekStart } from '@/lib/insights';
import type { Application, ResumeVersion } from '@/lib/types';

const now = new Date(2026, 11, 23, 15).getTime(); // a Wednesday
const day = 24 * 60 * 60_000;
const app = (over: Partial<Application>): Application => ({
  id: 'x', company: 'Acme', role: 'APM', site: 'a.com', url: 'https://a.com', appliedOn: now, status: 'applied', fieldsTotal: 10, fieldsAutoFilled: 5, fieldsUserEdited: 5, fillDurationSec: 100, ...over,
});
const version = (id: string, company: string, missing: string[], createdOn = 1): ResumeVersion => ({
  id, track: 'product', jdKeywords: { matched: [], matchedAs: {}, missing }, tailored: { job: { company, role: 'APM' } }, pageCount: 1, createdOn,
});

describe('insights', () => {
  it('weeks start on Monday and empty weeks are kept', () => {
    expect(new Date(weekStart(now)).getDay()).toBe(1);
    const w = perWeek([app({}), app({ appliedOn: now - 2 * day }), app({ appliedOn: now - 14 * day }), app({ appliedOn: now - 400 * day })], now, 4);
    expect(w.map((x) => x.count)).toEqual([0, 1, 0, 2]);
    expect(new Set(perWeek([], now, 52).map((x) => x.start)).size).toBe(52);
  });
  it('response rate counts progress, not rejections', () => {
    const rows = responseRates([app({ status: 'interview' }), app({ status: 'rejected' }), app({}), app({ site: 'b.com', status: 'offer' })], (a) => a.site);
    expect(rows).toEqual([{ name: 'a.com', total: 3, responses: 1, rate: 33 }, { name: 'b.com', total: 1, responses: 1, rate: 100 }]);
    expect(responseRates([app({})], (a) => a.track)[0]!.name).toBe('No track');
  });
  it('a skill counts once per job, whatever its wording', () => {
    expect(missingSkills([version('1', 'Acme', ['ML', 'Docker']), version('2', 'Acme', ['ML']), version('3', 'Beta', ['Machine Learning'], 2)])).toEqual([{ name: 'ML', jobs: 2 }, { name: 'Docker', jobs: 1 }]);
  });
  it('applications added by hand count, but not in the fill time', () => {
    const h = headline([app({}), app({ manual: true, status: 'interview', fieldsTotal: 0, fieldsAutoFilled: 0, fieldsUserEdited: 0, fillDurationSec: 0 })]);
    expect(h).toEqual({ applications: 2, responses: 1, medianSec: 100, autoFill: 0.5 });
  });
  it('headline copes with no applications', () => {
    expect(headline([])).toEqual({ applications: 0, responses: 0, medianSec: undefined, autoFill: undefined });
  });
});
