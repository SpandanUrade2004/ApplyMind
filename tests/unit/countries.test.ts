import { describe, expect, it } from 'vitest';
import { countrySearches, matchCountry } from '@/lib/countries';
import { classifyField } from '@/lib/fieldTypes';
import { formatValue } from '@/lib/formatter';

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
