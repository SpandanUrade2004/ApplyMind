// Labels that share a word with a profile field but ask something else. Filling these green would put a wrong (and often
// personal) value into the form. Found by probing the rules and on live forms, 2026-12-25.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classifyField, countryOf, educationLevel, resolveFromProfile } from '@/lib/fieldTypes';
import { formatValue, pickOption } from '@/lib/formatter';
import { matchField } from '@/lib/matcher';
import { parseProfileJson } from '@/lib/profile';
import type { FieldKind, Profile, ScannedField } from '@/lib/types';
import { splitChoices } from '@/lib/utils';
import { answerYesNo } from '@/lib/yesNo';

const profile = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();
const f = (label: string, kind: FieldKind = 'text', over: Partial<ScannedField> = {}): ScannedField => ({
  fieldId: 'f', kind, label, required: false, currentValue: '', ...over,
});
const YN = { options: ['Yes', 'No'] };

describe('rules leave these to the user or the AI', () => {
  it.each<[string, FieldKind]>([
    ['How would you address a conflict in your team?', 'textarea'],
    ['What was a major challenge you faced?', 'textarea'],
    ['Describe your experience with email marketing', 'textarea'],
    ['What skills do you want to develop?', 'textarea'],
    ['What technologies have you used in your most challenging project?', 'textarea'],
    ['What is your expected stipend and why?', 'textarea'],
    ['Why did you leave your last job?', 'textarea'],
    ['Emergency contact number', 'text'],
    ['Reference email', 'text'],
    ["Manager's email address", 'email'],
    ["Referrer's Full Name", 'text'],
    ['Referee phone number', 'tel'],
    ['Company address', 'text'],
    ['College city', 'text'],
    ['University roll number', 'text'],
    ['College ID card', 'file'],
    ['Zip file of your work', 'text'],
    ['Share the GitHub link of your best project', 'text'],
    ['Duration of your last internship', 'text'],
    ['Total years of experience in product management', 'number'],
    ['What percentage of time do you generally enjoy spending coding?', 'text'],
    ['Rate your Python skills out of 10', 'number'],
    ['Semester 6 SGPA', 'text'],
    ["Master's CGPA", 'text'],
    ['PG percentage', 'text'],
    ['Post graduation degree', 'text'],
    ['Diploma percentage', 'text'],
    ['12th stream', 'text'],
  ])('%s', (label, kind) => {
    expect(matchField(f(label, kind), profile)).toMatchObject({ status: 'needs_you' });
    expect(matchField(f(label, kind), profile).value).toBeUndefined();
  });

  it('sends written questions to the draft step, but not leaving a job as "why this role"', () => {
    expect(classifyField({ label: 'How would you address a conflict?', kind: 'textarea' })).toBe('other_open');
    expect(classifyField({ label: 'Why did you leave your last job?', kind: 'textarea' })).toBe('other_open');
    expect(classifyField({ label: 'How did you hear about us?', kind: 'textarea' })).toBe('how_heard');
  });
});

describe('rules still fill the real thing', () => {
  it.each<[string, string]>([
    ['What is the name of your college?', 'Example Institute of Technology, Pune'],
    ['What is your current CGPA?', '8.1'],
    ['CGPA (up to 6th semester)', '8.1'],
    ['What is your major?', 'Computer Engineering'],
    ['Stream', 'Computer Engineering'],
    ['10th school name', 'Example High School'],
    ['12th college name', 'Example Junior College'],
    ['Permanent address city', 'Pune'],
    ['Current state', 'Maharashtra'],
    ['Country of residence', 'India'],
    ['What is your current country of residence?', 'India'],
    ['What is your location?', 'Pune'],
    ['What is your GitHub username?', 'asha-example'],
    ['Passing batch', '2025'],
    ['Email (HR will write to you here)', ''], // names another person: left to the user on purpose
  ])('%s → %s', (label, value) => {
    expect(matchField(f(label), profile).value ?? '').toBe(value);
  });

  it('uses the degree a question names, and the highest one when asked', () => {
    const pg: Profile = {
      ...profile,
      education: [...profile.education, { level: 'pg', institution: 'Example B-School', degree: 'MBA', endYear: 2027, score: { kind: 'cgpa', value: 7.4, outOf: 10 } }],
    };
    const of = (type: Parameters<typeof resolveFromProfile>[0], label: string) => resolveFromProfile(type, pg, { label });
    expect(of('ug_cgpa', "Master's CGPA")).toBe('7.4');
    expect(of('ug_cgpa', 'CGPA')).toBe('8.1');
    expect(of('degree', 'Highest qualification')).toBe('MBA');
    expect(educationLevel('Would you be comfortable with a diploma holder?')).toBe('diploma');
  });

  it('knows the country only when the profile says or implies it', () => {
    expect(countryOf(profile)).toBe('India');
    expect(countryOf({ ...profile, identity: { ...profile.identity, state: 'Ontario' } })).toBeUndefined();
    expect(countryOf({ ...profile, identity: { ...profile.identity, state: 'Ontario', country: 'Canada' } })).toBe('Canada');
    expect(matchField(f('Mobile country code', 'select', { options: ['United States (+1)', 'India (+91)'] }), profile).value).toBe('India (+91)');
  });

  it('fills a phone box that holds only a dial code', () => {
    expect(matchField(f('Phone', 'tel', { currentValue: '+91 ' }), profile)).toMatchObject({ status: 'filled' });
    expect(matchField(f('Phone', 'tel', { currentValue: '+91 98' }), profile)).toMatchObject({ status: 'skipped' });
  });
});

describe('yes/no questions', () => {
  const NOW = new Date(2026, 11, 25);
  const ask = (label: string, p: Profile = profile) => answerYesNo(label, p, NOW)?.value;
  const mode = (workModes: Profile['screeningDefaults']['workModes'], willingToRelocate?: boolean): Profile => ({
    ...profile,
    screeningDefaults: { ...profile.screeningDefaults, workModes, willingToRelocate },
  });

  it.each([
    ['Can you join within 15 days?', 'Yes'],
    ['Is your notice period 30 days or less?', 'Yes'],
    ['Do you have a notice period?', 'No'],
    ['Is your CGPA above 7?', 'Yes'],
    ['Is your CGPA above 8.1?', 'No'],
    ['Do you have a CGPA of 8.1 or above?', 'Yes'],
    ['Have you completed your graduation?', 'Yes'],
    ['Do you hold a B.Tech degree?', 'Yes'],
    ['Are you comfortable working remotely?', 'Yes'],
    ['Are you based out of Bangalore ?', 'No'],
    ['Are you currently based in Pune?', 'Yes'],
    ['Do you live in India?', 'Yes'],
  ])('%s → %s', (label, value) => expect(ask(label)).toBe(value));

  it.each([
    'Do you have 60% or above throughout 10th, 12th and graduation?',
    'Do you have any issue working from home?',
    'Do you have experience working with remote teams?',
    'Can you attend an in-office interview?',
    'Do you hold an MBA degree?',
    'Do you have a degree in Design?',
    'Can you join within 15 days for a 6 month contract?',
    'Do you have more than 30 days notice period?',
    'Do you own a laptop?',
    'Are you currently based out of the Netherlands?',
    'Are you based in Mumbai or willing to relocate?',
  ])('stays silent: %s', (label) => expect(ask(label)).toBeUndefined());

  it('looks at the city of an office, not only at the work mode', () => {
    expect(ask('Are you comfortable working from our Pune office?', mode(['onsite']))).toBe('Yes');
    expect(ask('Are you comfortable working from our Chennai office?', mode(['onsite'], false))).toBeUndefined();
    expect(ask('Are you comfortable working from our Chennai office?', mode(['onsite'], true))).toBe('Yes');
    expect(ask('Are you able to work from our SF office five days per week?', mode(['onsite'], true))).toBeUndefined();
    expect(ask('Are you comfortable working from our office?', mode(['remote']))).toBe('No');
  });

  it('knows that Bangalore is Bengaluru', () => {
    const p: Profile = { ...profile, screeningDefaults: { ...profile.screeningDefaults, preferredCities: ['Bengaluru'], willingToRelocate: false } };
    expect(resolveFromProfile('relocate_to_city', p, { label: 'Are you willing to relocate to Bangalore?' })).toBe('Yes');
    expect(resolveFromProfile('relocate_to_city', p, { label: 'Are you willing to relocate to Chennai?' })).toBe('No');
  });

  it('is always a suggestion', () => {
    expect(matchField(f('Can you join within 15 days?', 'radio', YN), profile)).toMatchObject({ status: 'suggested', value: 'Yes', source: 'profile' });
    expect(matchField(f('Is your expected CTC negotiable?', 'radio', YN), profile)).toMatchObject({ status: 'needs_you', fieldType: 'yes_no_generic' });
  });
});

describe('formats', () => {
  it('never puts a rupee amount into a question about another currency', () => {
    for (const label of ['Expected salary (USD)', 'Desired compensation in $', 'Expected CTC in EUR']) {
      expect(formatValue('expected_ctc', '6', f(label)), label).toMatchObject({ ok: false });
    }
    expect(formatValue('expected_stipend', '20000', f('Expected stipend (USD per month)'))).toMatchObject({ ok: false });
  });

  it('keeps C, C++ and C# apart', () => {
    expect(pickOption(['C++', 'C#', 'Java'], ['C'])).toBeUndefined();
    expect(pickOption(['C', 'C++', 'C#'], ['C++'])).toBe('C++');
    expect(pickOption(['JavaScript', 'Core Java'], ['Java'])).toBe('Core Java');
  });

  it('splits choices whose text has commas', () => {
    const options = ['Pune, Maharashtra', 'Bengaluru, Karnataka', 'Pune'];
    expect([...splitChoices('Pune, Maharashtra, Bengaluru, Karnataka', options)]).toEqual(['Pune, Maharashtra', 'Bengaluru, Karnataka']);
    expect([...splitChoices('Pune, nowhere', options)]).toEqual(['Pune']);
    expect([...splitChoices('', options)]).toEqual([]);
  });
});
