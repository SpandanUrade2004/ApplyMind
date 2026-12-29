import { describe, expect, it } from 'vitest';
import { countrySearches, matchCountry } from '@/lib/countries';
import { readFileSync } from 'node:fs';
import { classifyField, FIELD_TYPE_SPECS, LLM_CLASSIFIABLE_FIELD_TYPES } from '@/lib/fieldTypes';
import { formatValue } from '@/lib/formatter';
import { matchField } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import type { Profile, ScannedField } from '@/lib/types';

describe('matchCountry', () => {
  it.each([
    [['AFG (+93)', 'IDN (+62)', 'IND (+91)'], 'IND (+91)'],
    [['United States +1', 'India +91'], 'India +91'],
    [['British Indian Ocean Territory', 'Indonesia', 'India'], 'India'],
    [['US', 'ID', 'IN'], 'IN'],
    [['+1', '+91', '+911'], '+91'],
    [['🇮🇳 India (IND) +91', '🇮🇩 Indonesia +62'], '🇮🇳 India (IND) +91'],
    [['91', 'IND (+91)'], 'IND (+91)'],
    [['India 0091', 'Italy 0039'], 'India 0091'],
  ])('%j → %s, from the name and from the code', (options, want) => {
    expect(matchCountry(options, 'India')).toBe(want);
    expect(matchCountry(options, '+91')).toBe(want);
  });
  it('stays silent when the country is not there or the code is shared', () => {
    expect(matchCountry(['IDN (+62)', 'IOT (+246)', 'Indiana', 'India (+92)'], 'India')).toBeUndefined();
    expect(matchCountry(['USA (+1)', 'CAN (+1)'], '+1')).toBeUndefined();
    expect(matchCountry(['India'], 'Atlantis')).toBeUndefined();
  });
});

it('searches by the value first, then by the other ways to write it', () => {
  expect(countrySearches('+91')).toEqual(['+91', 'India', 'IND']);
  expect(countrySearches('India')).toEqual(['India', 'IND', '+91']);
  expect(countrySearches('Atlantis')).toEqual(['Atlantis']);
});

it('plain dropdowns use the same table', () => {
  const field = { fieldId: 'x', kind: 'select' as const, label: 'Country', options: ['IDN (+62)', 'IND (+91)'], required: false, currentValue: '' };
  expect(formatValue('country', 'India', field)).toMatchObject({ ok: true, value: 'IND (+91)' });
});

it.each(['Country Phone Code', 'Country / Territory Phone Code', 'Phone country code', 'Country calling code', 'Country code'])('"%s" asks for the dial code', (label) => {
  expect(classifyField({ label, kind: 'text' })).toBe('phone_country_code');
});
it.each(['Phone (with country code)', 'Country postal code'])('"%s" does not', (label) => {
  expect(classifyField({ label, kind: 'text' })).not.toBe('phone_country_code');
});

describe('citizenship', () => {
  const load = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!load.ok) throw new Error('profile');
  const base = load.profile;
  const withIdentity = (x: Partial<Profile['identity']>): Profile => ({ ...base, identity: { ...base.identity, ...x } });
  const f = (label: string, kind: ScannedField['kind'] = 'text', options?: string[]): ScannedField => ({ fieldId: 'x', kind, label, required: false, currentValue: '', ...(options ? { options } : {}) });

  it.each([
    [['American', 'Indian', 'Indonesian']],
    [['US Citizen', 'Indian Citizen', 'Other']],
    [['USA', 'India', 'Indonesia']],
    [['Citizen of India', 'Overseas Citizen of India', 'Non-Resident Indian']],
  ])('picks the right one of %j, marked for a check', (options) => {
    const want = options.find((o) => /^(India|Indian|Indian Citizen|Citizen of India)$/.test(o));
    for (const label of ['Citizenship', 'Nationality', 'Country of citizenship', 'What is your nationality?']) {
      expect(matchField(f(label, 'select', options), base)).toMatchObject({ fieldType: 'citizenship', status: 'suggested', value: want, note: 'From your country (India). Check it' });
    }
  });
  it('is certain once the profile says it, and the profile wins over the address', () => {
    expect(matchField(f('Nationality'), withIdentity({ nationality: 'Indian' }))).toMatchObject({ status: 'filled', value: 'Indian' });
    expect(matchField(f('Country of citizenship'), withIdentity({ nationality: 'Indian' }))).toMatchObject({ status: 'filled', value: 'India' });
    expect(matchField(f('Nationality', 'select', ['Indian', 'Nepali']), withIdentity({ nationality: 'Nepal' }))).toMatchObject({ status: 'filled', value: 'Nepali' });
  });
  it.each(['Do you hold dual citizenship?', 'Second nationality', 'Citizenship number', 'Citizenship / work authorization status', 'Do you need a visa?'])('leaves "%s" to the user', (label) => {
    expect(matchField(f(label), base).fieldType).not.toBe('citizenship');
  });
  it('never offers something that only sounds like it', () => {
    expect(matchField(f('Citizenship', 'select', ['Overseas Citizen of India', 'American Indian', 'Permanent resident']), base).status).toBe('needs_you');
  });

  const yn = (q: string, p = base) => matchField(f(q, 'radio', ['Yes', 'No']), p);
  it('answers the plain yes/no question', () => {
    for (const q of ['Are you an Indian citizen?', 'Are you a citizen of India?', 'Do you hold Indian citizenship?']) expect(yn(q)).toMatchObject({ status: 'suggested', value: 'Yes' });
    expect(yn('Are you a US citizen?').status).toBe('needs_you'); // the address alone cannot rule that out
    expect(yn('Are you a citizen of the United States?', withIdentity({ nationality: 'Indian' }))).toMatchObject({ status: 'suggested', value: 'No' });
  });
  it.each(['Are you an Indian citizen or authorized to work in India?', 'Are you a citizen or permanent resident of India?', 'Are you not an Indian citizen?'])('leaves "%s" to the user', (q) => {
    expect(yn(q).status).toBe('needs_you');
  });

  it('a saved answer "India" fits a list that says "Indian", and the other way round', () => {
    expect(formatValue('unknown', 'India', f('Q', 'select', ['Indian', 'Other']))).toMatchObject({ ok: true, value: 'Indian' });
    expect(formatValue('unknown', 'Indian', f('Q', 'select', ['India', 'Other']))).toMatchObject({ ok: true, value: 'India' });
  });
  it('is never sent to the AI', () => {
    expect(FIELD_TYPE_SPECS.citizenship.identity).toBe(true);
    expect(LLM_CLASSIFIABLE_FIELD_TYPES).not.toContain('citizenship');
  });
});
