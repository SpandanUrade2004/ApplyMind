// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planAnswerChanges, type CapturedField } from '@/lib/answers';
import { Filler } from '@/lib/filler';
import { matchByRules } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import { makeRedactor } from '@/lib/redact';
import { scan } from '@/lib/scanner';
import { EditTracker } from '@/lib/tracker';

const profile = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();

const ctx = { site: 'example.com', company: 'Acme Labs', redactor: makeRedactor(profile.identity), now: 1000 };

const c = (label: string, value: string, extra: Partial<CapturedField> = {}): CapturedField => ({
  fieldId: label,
  label,
  kind: 'text',
  value,
  source: 'none',
  edited: true,
  ...extra,
});

describe('planAnswerChanges', () => {
  it('stores a new question the user answered once', () => {
    const r = planAnswerChanges([c('Are you open to unpaid roles?', 'No', { kind: 'radio', options: ['Yes', 'No'] })], [], ctx);
    expect(r.create).toHaveLength(1);
    expect(r.create[0]).toMatchObject({ question: 'Are you open to unpaid roles?', answer: 'No', draftOnly: false, locked: false, options: ['Yes', 'No'] });
  });

  it('removes the company from open answers and marks them draft-only', () => {
    const r = planAnswerChanges([c('Why do you want to join Acme Labs?', 'Acme Labs builds tools I use daily. I am Asha Example.', { kind: 'textarea' })], [], ctx);
    expect(r.create[0]).toMatchObject({ type: 'open', draftOnly: true, answer: '{COMPANY} builds tools I use daily. I am {NAME}.' });
  });

  it('never stores identity fields or consent boxes or files', () => {
    const r = planAnswerChanges(
      [
        c('Email address', 'asha.example@example.com', { kind: 'email' }),
        c('Phone', '9876543210', { kind: 'tel' }),
        c('I agree to the terms', 'true', { kind: 'checkbox', fieldType: 'consent_checkbox' }),
        c('Resume', 'cv.pdf', { kind: 'file' }),
      ],
      [],
      ctx,
    );
    expect(r.create).toHaveLength(0);
  });

  it('skips short answers that contain personal details', () => {
    const r = planAnswerChanges([c('Instagram handle', 'asha.example@example.com')], [], ctx);
    expect(r.create).toHaveLength(0);
    expect(r.skipped[0]?.reason).toMatch(/personal/);
  });

  it('skips values that came from the profile unchanged', () => {
    const r = planAnswerChanges([c('Expected CTC', '6', { source: 'profile', edited: false, fieldType: 'expected_ctc' })], [], ctx);
    expect(r.create).toHaveLength(0);
  });

  it('updates an existing answer when the user changes it, unless locked', () => {
    const first = planAnswerChanges([c('Work preference', 'Full time', { kind: 'radio' })], [], ctx).create[0]!;
    const changed = planAnswerChanges([c('Work preference', 'Part time', { kind: 'radio' })], [first], { ...ctx, now: 2000 });
    expect(changed.update[0]).toMatchObject({ answer: 'Part time', timesUsed: 2, updatedAt: 2000 });
    const locked = planAnswerChanges([c('Work preference', 'Part time', { kind: 'radio' })], [{ ...first, locked: true }], ctx);
    expect(locked.update[0]).toMatchObject({ answer: 'Full time', timesUsed: 2 });
    expect(locked.create).toHaveLength(0);
  });
});

describe('EditTracker', () => {
  it('captures what the user typed after Fill, without relying on submit-time values', async () => {
    document.body.innerHTML = `
      <form>
        <label for="n">Full name</label><input id="n" />
        <label for="u">Are you open to unpaid roles?</label><input id="u" />
        <label for="x">Expected CTC (LPA)</label><input id="x" />
      </form>`;
    const { fields, handles } = scan(document);
    const decisions = matchByRules(fields, profile);
    const filler = new Filler();
    const tracker = new EditTracker();
    tracker.suppress = true;
    for (const d of decisions) if (d.value !== undefined) await filler.setValue(handles.get(d.fieldId)!, d.value);
    tracker.suppress = false;
    tracker.register(fields, handles, decisions);

    const u = document.getElementById('u') as HTMLInputElement;
    u.value = 'No';
    u.dispatchEvent(new Event('input', { bubbles: true }));
    expect(tracker.onEvent(u)).toBe(true);
    const x = document.getElementById('x') as HTMLInputElement;
    x.value = '7';
    tracker.onEvent(x);

    // The SPA unmounts the form before submit finishes.
    document.body.innerHTML = '';
    const snap = tracker.snapshot();
    const byLabel = new Map(snap.map((s) => [s.label, s]));
    expect(byLabel.get('Are you open to unpaid roles?')).toMatchObject({ value: 'No', edited: true });
    expect(byLabel.get('Expected CTC (LPA)')).toMatchObject({ value: '7', edited: true, source: 'profile' });
    expect(byLabel.get('Full name')).toMatchObject({ edited: false, source: 'profile' });

    const plan = planAnswerChanges(snap, [], ctx);
    expect(plan.create.map((a) => a.question).sort()).toEqual(['Are you open to unpaid roles?', 'Expected CTC (LPA)']);

    tracker.markFlushed(snap);
    expect(tracker.snapshot()).toHaveLength(0);
  });
});
