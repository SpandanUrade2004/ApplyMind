// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { Filler, setNativeValue } from '@/lib/filler';
import { matchByRules } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { scan, type ScanResult } from '@/lib/scanner';
import { googleFormsAdapter } from '@/lib/sites/googleForms';
import { internshalaAdapter } from '@/lib/sites/internshala';

const profile = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();

/** Loads a fixture into the jsdom document and runs its inline scripts (widget behaviour). */
function loadFixture(path: string) {
  const html = readFileSync(path, 'utf8');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  document.head.innerHTML = doc.head.innerHTML;
  document.body.innerHTML = doc.body.innerHTML;
  (window as unknown as { __submitted?: boolean }).__submitted = false;
  for (const s of Array.from(doc.querySelectorAll('script'))) {
    // eslint-disable-next-line no-eval -- run the fixture's own widget script in this window
    (0, eval)(s.textContent ?? '');
  }
}

const byLabel = (r: ScanResult, label: string) => {
  const f = r.fields.find((x) => x.label === label);
  if (!f) throw new Error(`no field "${label}" in ${r.fields.map((x) => x.label).join(' | ')}`);
  return { field: f, handle: r.handles.get(f.fieldId)! };
};

async function fillAll(r: ScanResult) {
  const filler = new Filler();
  const decisions = matchByRules(r.fields, profile);
  for (const d of decisions) {
    const h = r.handles.get(d.fieldId)!;
    if (d.value !== undefined && (d.status === 'filled' || d.status === 'suggested')) {
      const res = await filler.setValue(h, d.value);
      expect(res, `${d.label}: ${res.error}`).toEqual({ ok: true });
    }
    filler.highlight(h, d.status, d.note ?? '');
  }
  return { filler, decisions };
}

describe('Google Forms (synthetic)', () => {
  beforeEach(() => loadFixture('tests/fixtures/googleForms/synthetic-basic.html'));

  it('finds every question with its title as the label', () => {
    const r = scan(document, googleFormsAdapter);
    expect(r.fields.map((f) => [f.label, f.kind])).toEqual([
      ['Full Name', 'text'],
      ['Email Address', 'email'],
      ['Mobile Number', 'text'],
      ['Date of Birth', 'date'],
      ['College Name', 'text'],
      ['Current CGPA', 'text'],
      ['Year of Graduation', 'radio'],
      ['Notice Period', 'combobox'],
      ['Preferred work mode', 'checkbox'],
      ['Why do you want to join us?', 'textarea'],
      ['Declaration I agree that the information above is correct', 'checkbox'],
    ]);
    expect(byLabel(r, 'Full Name').field.required).toBe(true);
    expect(byLabel(r, 'Mobile Number').field.helperText).toBe('10 digits, without +91');
    expect(byLabel(r, 'Notice Period').field.options).toEqual(['Immediate', '15-30 days', 'More than 30 days']);
    expect(byLabel(r, 'Notice Period').field.currentValue).toBe('');
  });

  it('fills from rules, highlights, and Revert all restores everything', async () => {
    const r = scan(document, googleFormsAdapter);
    const { filler, decisions } = await fillAll(r);
    const status = Object.fromEntries(decisions.map((d) => [d.label, d.status]));
    expect(status['Why do you want to join us?']).toBe('needs_you');
    expect(status['Declaration I agree that the information above is correct']).toBe('needs_you');

    const val = (label: string) => (byLabel(r, label).handle.el as HTMLInputElement).value;
    expect(val('Full Name')).toBe('Asha Example');
    expect(val('Mobile Number')).toBe('9000000000');
    expect(val('Date of Birth')).toBe('2003-01-15');
    expect(val('Current CGPA')).toBe('8.1');
    expect(document.querySelector('[data-value="2025"]')!.getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('[role="option"][data-value="Immediate"]')!.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[aria-label="Remote"]')!.getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('[aria-label="Hybrid"]')!.getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('[aria-label="Onsite"]')!.getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('[aria-label^="I agree"]')!.getAttribute('aria-checked')).toBe('false');
    expect(byLabel(r, 'Full Name').handle.container.style.outline).toContain('1.5px solid');

    await filler.revertAll();
    expect(val('Full Name')).toBe('');
    expect(val('Date of Birth')).toBe('');
    expect(document.querySelectorAll('[role="radio"][aria-checked="true"]')).toHaveLength(0);
    expect(document.querySelector('[role="option"][data-value=""]')!.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(0);
    expect(byLabel(r, 'Full Name').handle.container.style.outline).toBe('');
    expect(document.querySelector('[data-applymind-status], [aria-description], #applymind-marks')).toBeNull();
    expect(byLabel(r, 'Full Name').handle.container.hasAttribute('style')).toBe(false);
    expect((window as unknown as { __submitted: boolean }).__submitted).toBe(false);
  });
});

describe('Internshala (synthetic)', () => {
  beforeEach(() => loadFixture('tests/fixtures/internshala/synthetic-application.html'));

  it('finds the editor, radios, questions, select, file and consent box', () => {
    const r = scan(document, internshalaAdapter);
    expect(r.fields.map((f) => [f.label, f.kind])).toEqual([
      ['Cover letter', 'textarea'],
      ['Are you available to join immediately?', 'radio'],
      ['Please share your expected stipend per month', 'number'],
      ['Your current city', 'text'],
      ['Share your GitHub profile link', 'text'],
      ['10th percentage', 'text'],
      ['12th percentage', 'text'],
      ['Degree', 'select'],
      ['Describe a project you are proud of', 'textarea'],
      ['Upload resume', 'file'],
      ['I agree to the terms and conditions', 'checkbox'],
    ]);
    expect(byLabel(r, 'Are you available to join immediately?').field.options).toEqual([
      'Yes, I am available to join immediately',
      'No (please specify your availability)',
    ]);
    expect(byLabel(r, 'Describe a project you are proud of').field.maxLength).toBe(1000);
  });

  it('fills, leaves files/consent/open questions to the user, and reverts', async () => {
    const r = scan(document, internshalaAdapter);
    const { filler, decisions } = await fillAll(r);
    const status = Object.fromEntries(decisions.map((d) => [d.label, d.status]));
    expect(status).toMatchObject({
      'Cover letter': 'needs_you',
      'Upload resume': 'needs_you',
      'I agree to the terms and conditions': 'needs_you',
      'Describe a project you are proud of': 'needs_you',
      'Degree': 'filled',
    });

    const el = (id: string) => document.getElementById(id) as HTMLInputElement;
    expect(el('avail-yes').checked).toBe(true);
    expect(el('q-stipend').value).toBe('20000');
    expect(el('q-city').value).toBe('Pune');
    expect(el('q-github').value).toBe('https://github.com/asha-example');
    expect(el('q-10th').value).toBe('90');
    expect(el('q-12th').value).toBe('82.5');
    expect((document.getElementById('q-degree') as HTMLSelectElement).value).toBe('btech');
    expect(el('terms').checked).toBe(false);

    expect((await filler.revertAll()).reverted).toBeGreaterThan(0);
    expect(el('avail-yes').checked).toBe(false);
    expect(el('q-stipend').value).toBe('');
    expect((document.getElementById('q-degree') as HTMLSelectElement).value).toBe('');
    expect((window as unknown as { __submitted: boolean }).__submitted).toBe(false);
  });

  it('skips hidden inputs and buttons', () => {
    const r = scan(document, internshalaAdapter);
    expect(r.fields.some((f) => f.label.toLowerCase().includes('csrf'))).toBe(false);
    expect(r.fields.some((f) => f.label === 'Submit')).toBe(false);
  });
});

describe('React-safe value setting', () => {
  it('uses the prototype setter even when the instance setter is overridden, and fires events', () => {
    document.body.innerHTML = '<input id="x" />';
    const input = document.getElementById('x') as HTMLInputElement;
    let instanceSetterCalls = 0;
    // React installs an instance-level value property to track changes; writing through it is ignored.
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!.call(input),
      set: () => {
        instanceSetterCalls++;
      },
    });
    const events: string[] = [];
    for (const t of ['input', 'change', 'blur']) input.addEventListener(t, () => events.push(t));
    setNativeValue(input, 'hello');
    expect(input.value).toBe('hello');
    expect(instanceSetterCalls).toBe(0);
    expect(events).toEqual(['input', 'change', 'blur']);
  });
});
