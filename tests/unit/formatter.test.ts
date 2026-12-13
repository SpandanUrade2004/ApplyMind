import { describe, expect, it } from 'vitest';
import { cgpaToPercentage, fitDate, formatValue, parseNumber, parseRange, percentageToCgpa, pickOption } from '@/lib/formatter';
import type { ScannedField } from '@/lib/types';

const field = (over: Partial<ScannedField>): ScannedField => ({
  fieldId: 'f',
  kind: 'text',
  label: '',
  required: false,
  currentValue: '',
  ...over,
});

const ok = (r: ReturnType<typeof formatValue>) => {
  if (!r.ok) throw new Error(r.reason);
  return r.value;
};

describe('parseNumber', () => {
  it.each([
    ['4.5 LPA', 4.5],
    ['1,20,000', 120000],
    ['Immediate', 0],
    ['20k', 20000],
    ['6 lakh', 600000],
    ['abc', undefined],
  ])('%s → %s', (s, n) => expect(parseNumber(s)).toBe(n));
});

describe('CTC and stipend units', () => {
  it('uses lakhs when the label says LPA / lakhs', () => {
    expect(ok(formatValue('expected_ctc', '6', field({ label: 'Expected CTC (in LPA)', kind: 'number' })))).toBe('6');
    expect(ok(formatValue('expected_ctc', '4.5', field({ label: 'Expected salary in lakhs' })))).toBe('4.5');
  });

  it('uses rupees per annum when the label says per annum / INR', () => {
    expect(ok(formatValue('expected_ctc', '6', field({ label: 'Expected CTC per annum (INR)', kind: 'number' })))).toBe('600000');
    expect(ok(formatValue('expected_ctc', '6', field({ label: 'Expected CTC (₹)' })))).toBe('600000');
  });

  it('uses monthly rupees when the label says per month', () => {
    expect(ok(formatValue('expected_ctc', '6', field({ label: 'Expected salary per month' })))).toBe('50000');
  });

  it('adds LPA to free text with no unit hint', () => {
    expect(ok(formatValue('expected_ctc', '6', field({ label: 'Expected CTC' })))).toBe('6 LPA');
  });

  it('keeps stipend monthly', () => {
    expect(ok(formatValue('expected_stipend', '20000', field({ label: 'Expected stipend per month', kind: 'number' })))).toBe('20000');
  });
});

describe('notice period', () => {
  it('number input gets days', () => {
    expect(ok(formatValue('notice_period', '0', field({ label: 'Notice period (days)', kind: 'number' })))).toBe('0');
  });
  it('free text says Immediate for 0', () => {
    expect(ok(formatValue('notice_period', '0', field({ label: 'Notice period' })))).toBe('Immediate');
  });
  it('picks Immediate or the range that contains it', () => {
    expect(ok(formatValue('notice_period', '0', field({ kind: 'select', options: ['Immediate', '15-30 days', '1-2 months'] })))).toBe('Immediate');
    expect(ok(formatValue('notice_period', '0', field({ kind: 'select', options: ['0-15 days', '15-30 days'] })))).toBe('0-15 days');
    expect(ok(formatValue('notice_period', '45', field({ kind: 'radio', options: ['Less than 1 month', '1-2 months', '3 months'] })))).toBe('1-2 months');
  });
});

describe('dates', () => {
  it('keeps ISO for date inputs', () => {
    expect(ok(fitDate('2003-01-05', field({ kind: 'date' })))).toBe('2003-01-05');
  });
  it('follows the pattern in the label, India default DD/MM/YYYY', () => {
    expect(ok(fitDate('2003-01-05', field({ label: 'Date of birth' })))).toBe('05/01/2003');
    expect(ok(fitDate('2003-01-05', field({ label: 'DOB (MM/DD/YYYY)' })))).toBe('01/05/2003');
    expect(ok(fitDate('2003-01-05', field({ label: 'DOB', helperText: 'dd-mm-yyyy' })))).toBe('05-01-2003');
    expect(ok(fitDate('2003-01-05', field({ label: 'yyyy/mm/dd' })))).toBe('2003/01/05');
  });
});

describe('choices', () => {
  it('exact → case-insensitive → normalized → contains', () => {
    expect(pickOption(['Male', 'Female'], ['Male'])).toBe('Male');
    expect(pickOption(['MALE', 'FEMALE'], ['Male'])).toBe('MALE');
    expect(pickOption(['B.Tech', 'BSc'], ['B Tech'])).toBe('B.Tech');
    expect(pickOption(['Yes, I am available to join immediately', 'No'], ['Yes'])).toBe('Yes, I am available to join immediately');
  });

  it('refuses ambiguous contains matches', () => {
    expect(pickOption(['Pune city', 'Pune rural'], ['Pune'])).toBeUndefined();
  });

  it('parses ranges', () => {
    expect(parseRange('0-15 days')).toEqual({ min: 0, max: 15, unit: 'days' });
    expect(parseRange('More than 3 months')).toMatchObject({ min: 3, unit: 'months' });
    expect(parseRange('5+ LPA')).toMatchObject({ min: 5, unit: 'lpa' });
    expect(parseRange('Immediate')).toEqual({ min: 0, max: 0, unit: 'days' });
  });

  it('maps yes/no to options', () => {
    expect(ok(formatValue('willing_to_relocate', 'Yes', field({ kind: 'radio', options: ['Yes', 'No'] })))).toBe('Yes');
    expect(ok(formatValue('willing_to_relocate', 'No', field({ kind: 'select', options: ['Y', 'N'] })))).toBe('N');
  });

  it('picks the first matching city from a list', () => {
    expect(ok(formatValue('preferred_cities', 'Pune, Bengaluru', field({ kind: 'select', options: ['Mumbai', 'Bengaluru'] })))).toBe('Bengaluru');
  });

  it('fails clearly when nothing matches', () => {
    const r = formatValue('gender', 'Female', field({ kind: 'select', options: ['A', 'B'] }));
    expect(r.ok).toBe(false);
  });

  it('matches gender initials', () => {
    expect(ok(formatValue('gender', 'Female', field({ kind: 'radio', options: ['M', 'F'] })))).toBe('F');
  });
});

describe('checkboxes', () => {
  it('never ticks consent', () => {
    expect(formatValue('consent_checkbox', 'Yes', field({ kind: 'checkbox' })).ok).toBe(false);
  });
  it('maps yes/no for single boxes and picks matches for groups', () => {
    expect(ok(formatValue('immediate_joiner', 'Yes', field({ kind: 'checkbox' })))).toBe('true');
    expect(ok(formatValue('work_mode', 'remote, hybrid', field({ kind: 'checkbox', options: ['Remote', 'Hybrid', 'Onsite'] })))).toBe('Remote, Hybrid');
  });
});

describe('phone, numbers, length', () => {
  it('drops +91 when the field wants 10 digits', () => {
    expect(ok(formatValue('phone', '+91 98765 43210', field({ kind: 'tel', maxLength: 10 })))).toBe('9876543210');
    expect(ok(formatValue('phone', '+91-9876543210', field({ label: 'Mobile', helperText: 'without country code' })))).toBe('9876543210');
    expect(ok(formatValue('phone', '+91 98765 43210', field({ kind: 'tel' })))).toBe('+91 98765 43210');
  });

  it('rejects non-numbers in number inputs and over-long values', () => {
    expect(formatValue('city', 'Pune', field({ kind: 'number' })).ok).toBe(false);
    expect(formatValue('city', 'Pune', field({ maxLength: 3 })).ok).toBe(false);
  });

  it('never fills file inputs', () => {
    expect(formatValue('resume_upload', 'x', field({ kind: 'file' })).ok).toBe(false);
  });
});

describe('CGPA ↔ percentage', () => {
  it('uses the ×9.5 rule', () => {
    expect(cgpaToPercentage(8)).toBe(76);
    expect(cgpaToPercentage(8.1)).toBe(76.95);
    expect(percentageToCgpa(76)).toBe(8);
  });
});
