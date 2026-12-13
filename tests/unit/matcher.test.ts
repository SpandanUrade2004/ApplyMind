import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { countDecisions, matchByRules, matchField } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import type { Profile, ScannedField } from '@/lib/types';

const profile = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();

let n = 0;
const f = (label: string, over: Partial<ScannedField> = {}): ScannedField => ({
  fieldId: `f${n++}`,
  kind: 'text',
  label,
  required: false,
  currentValue: '',
  ...over,
});

describe('matchField', () => {
  it('fills identity, education and screening fields from the profile', () => {
    expect(matchField(f('Full Name'), profile)).toMatchObject({ status: 'filled', value: 'Asha Example', source: 'profile' });
    expect(matchField(f('10th Percentage'), profile)).toMatchObject({ status: 'filled', value: '90' });
    expect(matchField(f('Expected CTC (LPA)', { kind: 'number' }), profile)).toMatchObject({ status: 'filled', value: '6' });
  });

  it('marks converted scores as suggestions', () => {
    const d = matchField(f('Graduation percentage'), profile);
    expect(d.status).toBe('suggested');
    expect(d.value).toBe('76.95'); // 8.1 × 9.5
    expect(d.note).toMatch(/9\.5/);
  });

  it('never fills consent, files or open questions', () => {
    expect(matchField(f('I agree to the terms', { kind: 'checkbox' }), profile).status).toBe('needs_you');
    expect(matchField(f('Resume', { kind: 'file' }), profile).status).toBe('needs_you');
    expect(matchField(f('Why do you want to join us?', { kind: 'textarea' }), profile).status).toBe('needs_you');
  });

  it('leaves fields that already have a value alone', () => {
    expect(matchField(f('Email', { currentValue: 'other@x.com' }), profile)).toMatchObject({ status: 'skipped' });
  });

  it('respects fields disabled on the site', () => {
    const field = f('Email');
    expect(matchField(field, profile, { disabledFieldIds: new Set([field.fieldId]) }).status).toBe('skipped');
  });

  it('asks the user when the profile value is a TODO or missing', () => {
    const p: Profile = { ...profile, identity: { ...profile.identity, email: 'TODO' } };
    expect(matchField(f('Email'), p)).toMatchObject({ status: 'needs_you', note: expect.stringMatching(/profile/) });
  });

  it('asks the user for unknown labels', () => {
    expect(matchField(f('Q7'), profile).status).toBe('needs_you');
  });

  it('turns unmatched options into needs_you with a reason', () => {
    const d = matchField(f('Degree', { kind: 'select', options: ['MBA', 'MCA'] }), profile);
    expect(d).toMatchObject({ status: 'needs_you', note: expect.stringMatching(/No option/) });
  });
});

describe('counts', () => {
  it('counts each status', () => {
    const ds = matchByRules([f('Full Name'), f('Q1'), f('Email', { currentValue: 'x' }), f('Graduation percentage')], profile);
    expect(countDecisions(ds)).toEqual({ total: 4, filled: 1, suggested: 1, needsYou: 1, skipped: 1 });
  });
});
