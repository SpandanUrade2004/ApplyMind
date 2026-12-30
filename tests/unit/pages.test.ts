// What the Phase 6 pages are built on: requests by form, resumes side by side, quick search, sites.
import { describe, expect, it } from 'vitest';
import { compareText } from '@/lib/compare';
import { quickSearch, type SearchItem } from '@/lib/quickSearch';
import { PLACEHOLDERS } from '@/lib/redact';
import { requestLogEntrySchema } from '@/lib/schemas';
import { formRef, groupSent, heldIn, heldParts, pinRef, splitPrompt } from '@/lib/sentLog';
import { siteFromInput } from '@/lib/sites';
import type { Application, RequestLogEntry } from '@/lib/types';

const entry = (id: string, over: Partial<RequestLogEntry> = {}): RequestLogEntry => ({
  id, timestamp: 1, provider: 'groq', model: 'm', task: 'classify_fields', promptVersion: '1.0.0', promptText: 'x', responseText: '', durationMs: 1, ok: true, ...over,
});
const URL_1 = 'https://jobs.lever.co/acme/123/apply?utm=x';

describe('requests by form', () => {
  it('steps of one form, and the job page it was pinned from, belong together', () => {
    expect(formRef(URL_1, { role: 'APM', company: 'Acme' })).toEqual({ form: 'jobs.lever.co/acme/123', formName: 'APM at Acme' });
    expect(pinRef({ url: 'https://jobs.lever.co/acme/123', pinnedAt: 5 })).toEqual({ form: 'jobs.lever.co/acme/123' });
    expect(pinRef({ url: '', pinnedAt: 5, role: 'APM' })).toEqual({ form: 'pasted:5', formName: 'APM' });
  });

  it('groups in order of the latest request; what has no form comes last', () => {
    const app = { id: 'a', url: URL_1, company: 'Acme Ltd', role: 'Product Manager', site: 'jobs.lever.co' } as Application;
    const groups = groupSent(
      [entry('0'), entry('1', { form: 'jobs.lever.co/acme/123', formName: 'APM at Acme' }), entry('2', { task: 'test_connection' }), entry('3', { form: 'x.com/f' }), entry('4', { form: 'jobs.lever.co/acme/123' }), entry('5', { form: 'pasted:1' }), entry('6', { task: 'parse_resume' })],
      [app],
    );
    expect(groups.map((g) => [g.name, g.entries.map((e) => e.id).join('')])).toEqual([
      ['Product Manager at Acme Ltd', '14'], // the application's own name, which the user may have corrected
      ['Connection tests', '2'],
      ['x.com/f', '3'],
      ['Pasted job description', '5'],
      ['Resume import', '6'],
      ['Earlier', '0'],
    ]);
    expect(groups[0]!.app?.id).toBe('a');
  });

  it('entries from before still load, and the new keys survive a backup', () => {
    const e = entry('1', { form: 'a', formName: 'b' });
    expect(requestLogEntrySchema.parse(entry('1'))).toEqual(entry('1'));
    expect(requestLogEntrySchema.parse(e)).toEqual(e);
  });

  it('marks what was held back in the text about this form, not in the fixed instructions', () => {
    const promptText = 'Placeholders like {NAME} stay.\n\n---\n\nCall {PHONE} or {EMAIL}, {PHONE}. Role {ROLE}.';
    expect(splitPrompt(promptText).content).toMatch(/^Call/);
    expect(splitPrompt('ok')).toEqual({ content: 'ok' });
    expect(heldIn([{ promptText }])).toEqual(['email', 'phone']);
    expect(heldParts('a {NAME}!')).toEqual([{ text: 'a ' }, { text: '{NAME}', held: 'your name' }, { text: '!' }]);
    expect(heldParts(promptText).map((p) => p.text).join('')).toBe(promptText); // word for word
    for (const p of Object.values(PLACEHOLDERS)) expect(heldParts(p)[0]!.held, p).toBeTruthy(); // every placeholder redaction uses
  });
});

describe('two resumes side by side', () => {
  const show = (a: string, b: string) =>
    compareText(a, b).map((r) => [r.a, r.b].map((side) => side?.map((p) => (p.changed ? `[${p.text}]` : p.text)).join('') ?? '∅'));

  it('puts a reworded line next to its original and marks the words', () => {
    expect(show('SKILLS\nBuilt a churn model in Python\nEnd', 'SKILLS\nBuilt an ML churn model in Python\nEnd')).toEqual([
      ['SKILLS', 'SKILLS'],
      ['Built [a] churn model in Python', 'Built [an] [ML ]churn model in Python'],
      ['End', 'End'],
    ]);
  });

  it('keeps unrelated lines apart, and loses none', () => {
    expect(show('Ran weekly reports for sales\nBuilt a map in React', 'Built a live map in React\nTaught 20 students')).toEqual([
      ['[Ran weekly reports for sales]', '∅'],
      ['Built a map in React', 'Built a [live ]map in React'],
      ['∅', '[Taught 20 students]'],
    ]);
    expect(show('Same', 'Same')).toEqual([['Same', 'Same']]);
  });
});

describe('quick search', () => {
  const item = (id: string, kind: SearchItem['kind'], title: string, detail = ''): SearchItem => ({ id, kind, title, detail, href: `#/${id}` });
  const items = [
    item('p1', 'page', 'Tracker'), item('p2', 'page', 'Insights'),
    item('a1', 'application', 'Data Intern at Acme', 'Interview, lever.co'), item('a2', 'application', 'Intern, Data Platform at Globex', 'Applied, x.com'), item('a3', 'application', 'Café Manager at Beta', 'Applied, x.com'),
    item('q1', 'answer', 'Notice period', 'Immediate, no interview clash'),
  ];
  const ids = (q: string) => quickSearch(items, q).map((i) => i.id);

  it('starts with the pages, then needs every word', () => {
    expect(ids(' ')).toEqual(['p1', 'p2']);
    expect(ids('intern acme')).toEqual(['a1']);
    expect(ids('zzz')).toEqual([]);
  });

  it('best match first inside a kind, whatever the accents or case', () => {
    expect(ids('INTERN')).toEqual(['a2', 'a1']); // starts with it
    expect(ids('cafe')).toEqual(['a3']);
    expect(ids('interview')).toEqual(['a1', 'q1']); // small print counts too
  });
});

it('a typed site becomes the key used for that site', () => {
  expect(siteFromInput(' https://Jobs.Lever.co/acme/1 ')).toBe('jobs.lever.co');
  expect(siteFromInput('internshala.com')).toBe('internshala.com');
  expect(siteFromInput('docs.google.com/forms/d/e/x/viewform')).toBe('docs.google.com/forms');
  for (const bad of ['', 'lever', 'not a site', 'http://']) expect(siteFromInput(bad), bad).toBeUndefined();
});
