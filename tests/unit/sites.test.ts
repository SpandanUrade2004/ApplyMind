// @vitest-environment jsdom
// Week 9: Greenhouse and Lever adapters, list-opening text boxes, checkbox groups and legal questions.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bestSuggestion, LIST_TIMING } from '@/lib/combo';
import { classifyField } from '@/lib/fieldTypes';
import { Filler } from '@/lib/filler';
import { readJd } from '@/lib/jd';
import { readJobInfo } from '@/lib/jobInfo';
import { formKey } from '@/lib/metrics';
import { currentValueOf, loadComboOptions, scan } from '@/lib/scanner';
import { pickAdapter } from '@/lib/sites';

// The fixtures answer after 120 ms: no need to wait as long as for a real site.
Object.assign(LIST_TIMING, { firstMs: 600, laterMs: 400, quietMs: 400, nothingFoundMs: 300, tickMs: 300 });

const GH = 'https://job-boards.greenhouse.io/acme/jobs/1';
const LV = 'https://jobs.lever.co/acme/123/apply';

async function load(site: string, url: string) {
  const doc = new DOMParser().parseFromString(readFileSync(`tests/fixtures/${site}/synthetic-application.html`, 'utf8'), 'text/html');
  document.title = doc.title;
  document.body.innerHTML = doc.body.innerHTML;
  // Block scope, so a fixture can be loaded more than once.
  for (const s of doc.querySelectorAll('script')) (0, eval)(`{${s.textContent ?? ''}}`);
  const adapter = pickAdapter(url)!;
  const scanned = scan(document, adapter);
  const kindsBefore = scanned.fields.map((f) => f.kind);
  await loadComboOptions(scanned);
  const by = (label: string) => {
    const field = scanned.fields.find((f) => f.label === label);
    if (!field) throw new Error(`no "${label}" in ${scanned.fields.map((f) => f.label).join(' | ')}`);
    return { field, handle: scanned.handles.get(field.fieldId)! };
  };
  return { adapter, scanned, by, kindsBefore };
}

describe('Greenhouse', () => {
  it('names every field once, reads menu options and closes the menus again', async () => {
    const { scanned, by } = await load('greenhouse', GH);
    expect(scanned.fields.map((f) => f.label)).toEqual([
      'First Name', 'Last Name', 'Email', 'Phone', 'Location (City)', 'Resume/CV', 'Cover Letter',
      'Country', 'Are you willing to relocate?', 'What is your notice period?', 'Will you require sponsorship for a visa to remain in your current location?',
    ]);
    expect(by('What is your notice period?').field).toMatchObject({ kind: 'combobox', options: ['Immediate', '30 days', '60 days'] });
    expect(by('What is your notice period?').field.helperText).toBeUndefined();
    expect(by('Location (City)').handle.combo).toBe('typeahead');
    expect(classifyField(by('Cover Letter').field)).toBe('cover_letter_upload');
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it('picks from a menu and a city search, and reverts both', async () => {
    const { by } = await load('greenhouse', GH);
    const filler = new Filler();
    const notice = by('What is your notice period?').handle;
    const city = by('Location (City)').handle;
    expect(await filler.setValue(notice, '30 days')).toEqual({ ok: true });
    expect(currentValueOf(notice)).toBe('30 days');
    expect(await filler.setValue(city, 'Pune')).toEqual({ ok: true, picked: 'Pune, Maharashtra, India', sure: false });
    await filler.revertAll();
    expect([currentValueOf(notice), currentValueOf(city)]).toEqual(['', '']);
  });

  it('leaves nothing behind when the option or place is not offered', async () => {
    const { by } = await load('greenhouse', GH);
    const filler = new Filler();
    const city = by('Location (City)').handle;
    expect((await filler.setValue(by('What is your notice period?').handle, '45 days')).ok).toBe(false);
    expect((await filler.setValue(city, 'Punjab')).ok).toBe(false); // the list offers Pune and Punta Cana
    expect([currentValueOf(city), (city.el as HTMLInputElement).value]).toEqual(['', '']);
  });

  it('reads the job and its description', async () => {
    const { adapter } = await load('greenhouse', GH);
    expect(readJobInfo(document, adapter)).toEqual({ company: 'Acme', role: 'Associate Product Manager' });
    expect(readJd(document, adapter)).toMatchObject({ source: 'site', text: expect.stringContaining('Define KPIs') as string });
  });
});

describe('Lever', () => {
  it('uses the question text, not generated names or upload messages', async () => {
    const { scanned, by, adapter } = await load('lever', LV);
    expect(scanned.fields.map((f) => [f.label, f.kind])).toEqual([
      ['Resume/CV', 'file'], ['Full name', 'text'], ['Email', 'email'], ['Phone', 'text'], ['Current location', 'text'], ['LinkedIn URL', 'text'],
      ['Which languages do you speak? (Check all that apply)', 'checkbox'],
      ['Are you legally authorized to work in the country for which you are applying?', 'radio'],
      ['Why do you want to work at Acme Labs?', 'textarea'],
      ['Acme Technologies has my consent to contact me about future job opportunities.', 'checkbox'],
    ]);
    expect(by('Full name').field.required).toBe(true);
    expect(by('Which languages do you speak? (Check all that apply)').field.options).toEqual(['English (ENG)', 'French (FRA)', 'Hindi (HIN)']);
    expect(classifyField(scanned.fields.at(-1)!)).toBe('consent_checkbox');
    expect(readJobInfo(document, adapter)).toEqual({ company: 'Acme Labs', role: 'AI Engineer Intern' });
    expect(formKey(LV)).toBe(formKey('https://jobs.lever.co/acme/123'));
  });

  it('a city counts only when picked from the results; revert empties it', async () => {
    const { by } = await load('lever', LV);
    const filler = new Filler();
    const city = by('Current location').handle;
    expect(await filler.setValue(city, 'Pune')).toMatchObject({ ok: true, picked: 'Pune, Maharashtra, India', sure: false });
    expect(document.querySelector<HTMLInputElement>('#selected-location')!.value).toContain('Pune');
    await filler.revertAll();
    expect((city.el as HTMLInputElement).value).toBe('');
  });
});

describe('legal questions', () => {
  it.each([
    'Will you now or in the future require sponsorship for a visa to remain in your current location?',
    'Are you subject to any employment agreements or restrictions with your current employer?',
    'Do you have the right to work in your current city?',
  ])('no profile rule answers: %s', (label) => {
    expect(classifyField({ label, kind: 'text' })).toBeUndefined();
  });
  it('ordinary questions still match', () => {
    expect(classifyField({ label: 'Current location ✱' })).toBe('current_location');
    expect(classifyField({ label: 'Location (City)' })).toBe('current_location');
    expect(classifyField({ label: 'Current employer' })).toBe('current_company');
    expect(classifyField({ label: 'Please tell us how you heard about this opportunity.' })).toBe('how_heard');
  });
  it('consent questions stay with the user, whatever the control', () => {
    expect(classifyField({ label: 'Do you provide your consent for us to conduct your background verification?', kind: 'combobox', options: ['Yes', 'No'] })).toBe('consent_checkbox');
  });
  it('suggestions must be the same place, not a similar name', () => {
    expect(bestSuggestion(['Punta Cana, Dominican Republic', 'Pune, Maharashtra, India'], 'pune')).toBe('Pune, Maharashtra, India');
    expect(bestSuggestion(['Pune Camp, India'], 'Pune')).toBeUndefined();
  });
});
