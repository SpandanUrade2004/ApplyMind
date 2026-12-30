import { describe, expect, it } from 'vitest';
import { headline, missingSkills, perWeek, responseRates, weekStart, whatChanged } from '@/lib/insights';
import { mvpGate } from '@/lib/metrics';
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
    const apps = [app({}), app({ manual: true, status: 'interview', fieldsTotal: 0, fieldsAutoFilled: 0, fieldsUserEdited: 0, fillDurationSec: 0 })];
    expect(headline(apps)).toEqual({ applications: 2, responses: 1 });
    expect(mvpGate(apps)).toMatchObject({ applications: 1, medianSec: 100, autoFillRate: 0.5 });
  });
  it('headline copes with no applications', () => {
    expect(headline([])).toEqual({ applications: 0, responses: 0 });
    expect(mvpGate([])).toEqual({ applications: 0, passed: false });
  });
});

describe('what changed', () => {
  const many = (n: number, over: Partial<Application>) => Array.from({ length: n }, () => app(over));
  const text = (apps: Application[], versions: ResumeVersion[] = []) => whatChanged(apps, versions, now).map((c) => `${c.trend ?? '-'} ${c.text}`);

  it('compares four weeks with the four before', () => {
    const recent = many(5, { appliedOn: now - 3 * day, fillDurationSec: 200, fieldsAutoFilled: 8 });
    const before = many(3, { appliedOn: now - 40 * day, fillDurationSec: 290, fieldsAutoFilled: 6 });
    expect(text([...recent, ...before])).toEqual([
      'up You sent 5 applications in the last 4 weeks, 2 more than in the 4 weeks before.',
      'down Your median fill time was 3 min 20 s, 1 min 30 s faster than before.',
      'up ApplyMind filled 80% of the fields, up from 60%.',
    ]);
  });

  it('makes no comparison it cannot back up', () => {
    // First weeks of use, and too few forms for a trend.
    expect(text(many(1, {}))).toEqual(['- You sent 1 application in the last 4 weeks.']);
    expect(text([...many(4, {}), ...many(2, { appliedOn: now - 40 * day, fillDurationSec: 900 })]).slice(1)).toEqual([
      '- Your median fill time was 1 min 40 s.',
      '- ApplyMind filled 50% of the fields.',
    ]);
    expect(text(many(2, { appliedOn: now - 40 * day }))).toEqual(['down You sent no applications in the last 4 weeks, 2 fewer than in the 4 weeks before.']);
  });

  it('counts an application the first time it moves forward, and only with a known date', () => {
    const history = (at: number) => ({ appliedOn: now - 100 * day, statusHistory: [{ status: 'applied' as const, at: 1 }, { status: 'interview' as const, at }, { status: 'offer' as const, at: now }] });
    expect(text([app(history(now - 2 * day)), app(history(now - 90 * day)), app(history(0)), app({ appliedOn: now - 100 * day, status: 'offer' })])).toContain(
      '- 2 applications reached an assessment, interview or offer in that time.',
    );
  });

  it('names the skill asked for most, from two jobs on', () => {
    const versions = [version('1', 'Acme', ['Docker', 'Go'], now - day), version('2', 'Beta', ['Docker'], now - day), version('3', 'Old', ['Go'], now - 60 * day)];
    expect(text([], versions).at(-1)).toBe('- Docker was missing most often: 2 jobs you made a resume for asked for it.');
    expect(text([], versions.slice(1))).toHaveLength(1);
  });
});
