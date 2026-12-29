// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readJobInfo } from '@/lib/jobInfo';
import {
  autoFillRate, belongsTo, buildApplication, formKey, isApplyButton, median, mvpGate, SAME_APPLICATION_MS, SESSION_IDLE_MS,
  startSession, totals, withPage, type PageMetrics,
} from '@/lib/metrics';
import { scan } from '@/lib/scanner';
import { applicationSchema } from '@/lib/schemas';
import { pickAdapter } from '@/lib/sites';
import { EditTracker } from '@/lib/tracker';
import type { Application } from '@/lib/types';

const FORM = 'https://docs.google.com/forms/d/e/abc/viewform?usp=sf_link';
const NEXT = 'https://docs.google.com/forms/d/e/abc/formResponse';
const m = (t: number, a: number, e: number): PageMetrics => ({ fieldsTotal: t, fieldsAutoFilled: a, fieldsUserEdited: e });

describe('formKey', () => {
  it('is the same across Google Forms sections and ignores tracking parameters', () => {
    expect(formKey(FORM)).toBe(formKey(NEXT));
  });
  it('keeps job ids that only live in the query', () => {
    const u = 'https://boards.greenhouse.io/embed/job_app?utm=x&token=';
    expect(formKey(`${u}1`)).not.toBe(formKey(`${u}2`));
  });
});

describe('apply session', () => {
  it('times from the first Fill click and adds up pages without double counting', () => {
    let s = startSession(undefined, FORM, 0);
    s = withPage(s, 'p1', m(5, 3, 0), 10_000);
    s = withPage(s, 'p1', m(5, 4, 1), 20_000); // same page again replaces
    s = startSession(s, NEXT, 30_000); // Fill on section 2
    s = withPage(s, 'p2', m(3, 1, 2), 40_000);
    expect(totals(s)).toEqual(m(8, 5, 3));
    const app = buildApplication({ ...s, company: 'Acme', role: 'APM' }, [], 90_000, 'id1');
    expect(app).toMatchObject({ company: 'Acme', role: 'APM', site: 'docs.google.com/forms', status: 'applied', fillDurationSec: 90, fieldsTotal: 8 });
    expect(applicationSchema.safeParse(app).success).toBe(true);
  });

  it('starts over for another form or after a long break', () => {
    const s = withPage(startSession(undefined, FORM, 0), 'p1', m(5, 5, 0), 1000);
    expect(startSession(s, 'https://internshala.com/application/form/x', 2000)).toMatchObject({ startedAt: 2000, pages: {} });
    expect(startSession(s, FORM, 1000 + SESSION_IDLE_MS)).toMatchObject({ pages: {} });
  });

  it('accepts flushes from the filled page or the same form only', () => {
    const s = withPage(startSession(undefined, FORM, 0), 'p1', m(1, 1, 0), 0);
    expect(belongsTo(s, 'p1', 'https://other.example/after-spa-redirect')).toBe(true);
    expect(belongsTo(s, 'zz', NEXT)).toBe(true);
    expect(belongsTo(s, 'zz', 'https://other.example/')).toBe(false);
  });
});

describe('buildApplication on a repeated submit', () => {
  const s = { ...withPage(startSession(undefined, FORM, 0), 'p1', m(5, 4, 1), 0), company: 'Acme', role: 'Data Intern' };
  const first = buildApplication(s, [], 60_000, 'a');

  it('updates the first record and keeps what the user changed', () => {
    const edited: Application = { ...first, status: 'interview', notes: 'call Monday' };
    expect(buildApplication(s, [edited], 120_000, 'b')).toMatchObject({ id: 'a', status: 'interview', notes: 'call Monday', fillDurationSec: 120 });
  });
  it('adds a new record for another company at the same address, or much later', () => {
    expect(buildApplication({ ...s, company: 'Other Co' }, [first], 120_000, 'b').id).toBe('b');
    expect(buildApplication(s, [first], 60_000 + SAME_APPLICATION_MS, 'b').id).toBe('b');
  });
});

describe('summary numbers', () => {
  it('median and auto-fill rate', () => {
    expect(median([])).toBeUndefined();
    expect(median([9, 1, 5])).toBe(5);
    expect(median([1, 3])).toBe(2);
    expect(autoFillRate([])).toBeUndefined();
    expect(autoFillRate([m(10, 5, 5), m(30, 25, 5)])).toBe(0.75);
  });
  it('MVP gate needs 10 applications and a median under 10 minutes', () => {
    const apps = (n: number, sec: number) =>
      Array.from({ length: n }, (_, i) => ({ ...buildApplication(startSession(undefined, FORM, 0), [], 0, String(i)), fillDurationSec: sec }));
    expect(mvpGate([]).passed).toBe(false);
    expect(mvpGate(apps(9, 100)).passed).toBe(false);
    expect(mvpGate(apps(10, 600)).passed).toBe(false);
    expect(mvpGate(apps(10, 599)).passed).toBe(true);
  });
});

describe('the form strip and applications added by hand', () => {
  const s = { ...withPage(startSession(undefined, FORM, 0), 'p1', m(2, 1, 1), 0, ['filled', 'needs_you']), company: 'Acme', role: 'APM' };

  it('marks of all pages are stored in order, and a page sent again replaces its own', () => {
    const next = withPage(withPage(s, 'p2', m(1, 1, 0), 1, ['suggested']), 'p1', m(2, 2, 0), 2, ['filled', 'filled']);
    const app = buildApplication(next, [], 1000, 'a');
    expect(app.marks).toEqual(['filled', 'filled', 'suggested']);
    expect(app.statusHistory).toEqual([{ status: 'applied', at: 1000 }]);
    expect(applicationSchema.parse(JSON.parse(JSON.stringify(app)))).toEqual(app); // survives a backup
  });
  it('rows from v1.1 still load, and get no empty strip', () => {
    const { statusHistory: _h, ...old } = buildApplication(withPage(startSession(undefined, FORM, 0), 'p1', m(1, 1, 0), 0), [], 0, 'a');
    expect(old).not.toHaveProperty('marks');
    expect(applicationSchema.safeParse(old).success).toBe(true);
  });
  it('filling the form of an application added by hand turns it into a measured one', () => {
    const { marks: _m, ...base } = buildApplication(s, [], 0, 'hand');
    const byHand: Application = { ...base, manual: true, site: 'LinkedIn', notes: 'via Asha', fieldsTotal: 0, fillDurationSec: 0 };
    const app = buildApplication(s, [byHand], 60_000, 'new');
    expect(app).toMatchObject({ id: 'hand', site: 'LinkedIn', notes: 'via Asha', fieldsTotal: 2, fillDurationSec: 60, marks: ['filled', 'needs_you'] });
    expect(app).not.toHaveProperty('manual');
  });
  it('applications added by hand do not count towards the fill time', () => {
    const one = { ...buildApplication(s, [], 0, 'a'), fillDurationSec: 300 };
    expect(mvpGate([one, { ...one, id: 'b', manual: true, fillDurationSec: 0, fieldsTotal: 0, fieldsAutoFilled: 0 }])).toMatchObject({ applications: 1, medianSec: 300, autoFillRate: 0.5 });
  });
});

describe('isApplyButton', () => {
  it.each(['Submit', 'Submit application', 'Apply', 'Send', 'Finish'])('%s', (t) => expect(isApplyButton(t)).toBe(true));
  it.each(['Send OTP', 'Apply filters', 'Apply coupon', 'Submit another response', 'Next', 'Add education'])('not %s', (t) =>
    expect(isApplyButton(t)).toBe(false));
});

describe('tracker metrics', () => {
  it('counts auto-filled, user-edited and untouched fields, and leaves out prefilled ones', () => {
    document.body.innerHTML = `<form id="f">
      <label>A <input id="a"></label><label>B <input id="b"></label><label>C <input id="c"></label>
      <label>D <input id="d"></label><label>E <input id="e" value="already here"></label></form><form id="search"><button>Go</button></form>`;
    for (const el of document.querySelectorAll('input')) el.checkVisibility = () => true;
    const { fields, handles } = scan(document, undefined);
    expect(fields).toHaveLength(5);
    const input = (id: string) => document.getElementById(id) as HTMLInputElement;
    const t = new EditTracker();
    const type = (id: string, v: string) => {
      input(id).value = v;
      t.onEvent(input(id));
    };
    input('a').value = 'kept';
    input('b').value = 'changed later';
    const filled = new Set(['A', 'B']);
    t.register(fields, handles, fields.map((f) => ({
      fieldId: f.fieldId, label: f.label, source: 'profile' as const,
      status: filled.has(f.label) ? ('filled' as const) : f.label === 'E' ? ('skipped' as const) : ('needs_you' as const),
      ...(filled.has(f.label) ? { value: 'x' } : {}),
    })));
    expect(t.metrics()).toEqual(m(4, 2, 0));
    expect(t.marks()).toEqual(['filled', 'filled', 'needs_you', 'needs_you', 'skipped']);
    type('b', 'mine');
    type('c', 'typed');
    expect(t.metrics()).toEqual(m(4, 1, 2));
    expect(t.marks()).toEqual(['filled', 'needs_you', 'needs_you', 'needs_you', 'skipped']);
    // A suggestion stays one until it is accepted; both count as filled.
    t.register([fields[0]!], handles, [{ fieldId: fields[0]!.fieldId, label: 'A', source: 'ai', status: 'suggested', value: 'x' }]);
    expect(t.marks()[0]).toBe('suggested');
    expect(t.metrics()).toEqual(m(4, 1, 2));
    t.markUserChoice(fields[0]!.fieldId);
    expect(t.marks()[0]).toBe('filled');
    expect(t.ownsForm(document.getElementById('f'))).toBe(true);
    expect(t.ownsForm(document.getElementById('search'))).toBe(false);

    document.getElementById('f')!.remove(); // SPA unmounts the form on submit
    expect(t.metrics()).toEqual(m(4, 1, 2));
    t.forgetFills();
    expect(t.metrics().fieldsAutoFilled).toBe(0);
  });
});

describe('readJobInfo', () => {
  const doc = (html: string) => new DOMParser().parseFromString(html, 'text/html');
  const posting = (title: string, name: string) =>
    `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title, hiringOrganization: { name } })}</script>`;

  it('reads a single JobPosting, but not a list of jobs', () => {
    expect(readJobInfo(doc(posting('APM', 'Acme')))).toEqual({ company: 'Acme', role: 'APM' });
    expect(readJobInfo(doc(posting('APM', 'Acme') + posting('SDE', 'Other')))).toEqual({});
    expect(readJobInfo(doc('<script type="application/ld+json">{broken</script>'))).toEqual({});
  });
  it('reads postings inside an @graph, and decodes HTML codes', () => {
    const graph = { '@graph': [{ '@type': 'WebPage' }, { '@type': ['JobPosting'], title: 'Data Scientist (AI &amp; Data)', hiringOrganization: 'R&#38;D &lt;Labs&gt; &unknown;' }] };
    expect(readJobInfo(doc(`<script type="application/ld+json">${JSON.stringify(graph)}</script>`))).toEqual({ company: 'R&D <Labs> &unknown;', role: 'Data Scientist (AI & Data)' });
  });
  it('uses site selectors first', () => {
    const html = `<div class="easy_apply_meta"><h2 class="job-internship-name"> Data  Intern </h2><p class="company-name">Acme</p></div>`;
    expect(readJobInfo(doc(html), pickAdapter('https://internshala.com/job/x'))).toEqual({ company: 'Acme', role: 'Data Intern' });
    expect(readJobInfo(doc('<div role="heading" aria-level="1">APM application</div>'), pickAdapter(FORM))).toEqual({ role: 'APM application' });
  });
});
