// @vitest-environment jsdom
// Regression tests for problems found on real saved pages (2026-12-13). Snippets are minimal re-creations,
// not the saved pages themselves (those stay local: tests/fixtures/**/*.local.html).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classifyField } from '@/lib/fieldTypes';
import { Filler } from '@/lib/filler';
import { formatValue, parseRange } from '@/lib/formatter';
import { matchField } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { scan } from '@/lib/scanner';
import { googleFormsAdapter } from '@/lib/sites/googleForms';
import { internshalaAdapter } from '@/lib/sites/internshala';
import type { ScannedField } from '@/lib/types';
import { prepareFixtureHtml } from '../fixtures/prepare';

const profile = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();

const field = (over: Partial<ScannedField>): ScannedField => ({
  fieldId: 'f',
  kind: 'text',
  label: '',
  required: false,
  currentValue: '',
  ...over,
});

describe('Internshala easy-apply form', () => {
  it('does not use an "eg." placeholder as the label or let its words classify the field', () => {
    document.body.innerHTML = `
      <div class="form-group">
        <textarea name="confirm_availability_textarea" id="t"
          placeholder="eg. I am available for in-office work in Pune immediately, but will require a week to relocate"></textarea>
        <label id="confirm_availability_textarea-error" class="help-block form-error" for="t"></label>
      </div>`;
    const r = scan(document, internshalaAdapter);
    expect(r.fields[0]!.label).not.toMatch(/relocate/);
    expect(r.fields[0]!.helperText ?? '').not.toMatch(/relocate/);
    expect(matchField(r.fields[0]!, profile).status).toBe('needs_you');
  });

  it('ignores validation-error labels', () => {
    document.body.innerHTML = `
      <label for="c">Your current city</label>
      <input id="c" type="text" />
      <label for="c" id="c-error" class="form-error">This field is required</label>`;
    expect(scan(document).fields[0]!.label).toBe('Your current city');
  });

  it('treats a pre-selected disabled "Select…" option as empty and reads word ranges', () => {
    document.body.innerHTML = `
      <label for="n">Notice period</label>
      <select id="n" class="chosen-select">
        <option selected disabled>Select your availability</option>
        <option value="15">Less than 15 days</option>
        <option value="30">One month</option>
        <option value="90+">More than three months</option>
      </select>`;
    const f = scan(document).fields[0]!;
    expect(f.currentValue).toBe('');
    expect(f.options).toEqual(['Less than 15 days', 'One month', 'More than three months']);
    expect(matchField(f, profile)).toMatchObject({ status: 'filled', value: 'Less than 15 days' });
    expect(parseRange('One month')).toEqual({ min: 1, max: 1, unit: 'months' });
    expect(parseRange('More than three months')).toMatchObject({ min: 3, unit: 'months' });
  });

  it('scans a select hidden by jQuery Chosen and outlines the Chosen widget', () => {
    document.body.innerHTML = `
      <label for="n">Notice period</label>
      <select id="n" style="display:none"><option value="">Select</option><option value="15">Less than 15 days</option></select>
      <div class="chosen-container chosen-container-single"><a class="chosen-single"><span>Select</span></a></div>`;
    const r = scan(document);
    expect(r.fields).toHaveLength(1);
    expect(r.handles.get(r.fields[0]!.fieldId)!.container.className).toContain('chosen-container');
  });
});

describe('Google Forms real page', () => {
  it('re-enables inputs that the saved page ships disabled', () => {
    const html = prepareFixtureHtml('googleForms', '<input type="text" class="whsOnd" disabled aria-disabled="true" aria-labelledby="h">');
    expect(html).not.toMatch(/disabled/);
  });

  it('treats "Record <email> as the email…" as consent, never as the email field', () => {
    const f = field({ kind: 'checkbox', label: 'Record someone@example.com as the email to be included with my response' });
    expect(classifyField(f)).toBe('consent_checkbox');
    expect(matchField(f, profile).status).toBe('needs_you');
  });

  it('recognises State/Region, start-the-internship and internship-length questions', () => {
    expect(classifyField({ label: 'State/Region' })).toBe('state');
    const start = field({
      kind: 'radio',
      label: 'When do you want to start the internship?',
      options: ['Immediately', 'Within 1 month', 'Within 3 months', 'Later'],
    });
    expect(matchField(start, profile)).toMatchObject({ fieldType: 'available_from', status: 'filled', value: 'Immediately' });
    const length = field({
      kind: 'radio',
      label: 'How long would you like your internship to be?',
      options: ['1 month', '2 months', '3 months', '6+ months', 'Flexible / Depends on requirement'],
    });
    expect(matchField(length, profile)).toMatchObject({ fieldType: 'internship_duration', status: 'filled', value: '6+ months' });
  });

  it('reports a dead ARIA widget instead of claiming it was filled', async () => {
    document.body.innerHTML = `
      <div role="list"><div role="listitem">
        <div><div role="heading">Gender</div></div>
        <div role="radiogroup"><div role="radio" aria-checked="false" data-value="Female" aria-label="Female"></div></div>
      </div></div>`;
    const r = scan(document, googleFormsAdapter);
    const res = await new Filler().setValue(r.handles.get(r.fields[0]!.fieldId)!, 'Female');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/did not respond/);
  });
});

describe('Internshala resume editor', () => {
  it('does not treat a bare job "Start date" as your availability date', () => {
    expect(classifyField({ label: 'Start date' })).toBeUndefined();
    expect(classifyField({ label: 'Earliest start date' })).toBe('available_from');
  });

  it('never puts identity values into checkboxes', () => {
    expect(classifyField({ label: 'Email me job alerts', kind: 'checkbox' })).not.toBe('email');
  });
});

describe('immediate joiners on date fields', () => {
  it("uses today's date as a suggestion", () => {
    const r = formatValue('available_from', 'Immediately', field({ kind: 'date', label: 'Available from' }));
    expect(r.ok && r.suggestion).toBeTruthy();
    expect(r.ok && r.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
