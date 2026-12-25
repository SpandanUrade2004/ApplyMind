import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLASSIFY_ORDER,
  FIELD_TYPES,
  FIELD_TYPE_SPECS,
  IDENTITY_FIELD_TYPES,
  LLM_CLASSIFIABLE_FIELD_TYPES,
  classifyField,
  normalizeLabel,
  resolveFromProfile,
  type FieldType,
} from '@/lib/fieldTypes';
import { parseProfileJson } from '@/lib/profile';
import type { FieldKind, Profile } from '@/lib/types';

const example = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();

describe('taxonomy shape', () => {
  it('has a spec for every type', () => {
    for (const t of FIELD_TYPES) expect(FIELD_TYPE_SPECS[t]?.type).toBe(t);
  });

  it('never offers identity types to the LLM', () => {
    for (const t of IDENTITY_FIELD_TYPES) expect(LLM_CLASSIFIABLE_FIELD_TYPES).not.toContain(t);
    expect(LLM_CLASSIFIABLE_FIELD_TYPES).toContain('unknown');
  });

  it('marks exactly the identity group as identity', () => {
    for (const t of FIELD_TYPES) {
      expect(FIELD_TYPE_SPECS[t].identity).toBe((IDENTITY_FIELD_TYPES as readonly string[]).includes(t));
    }
  });

  it('lists each rule type once in CLASSIFY_ORDER', () => {
    expect(new Set(CLASSIFY_ORDER).size).toBe(CLASSIFY_ORDER.length);
    for (const t of FIELD_TYPES) {
      if (FIELD_TYPE_SPECS[t].labelPatterns.length) expect(CLASSIFY_ORDER).toContain(t);
    }
  });
});

const cases: Array<[label: string, expected: FieldType | undefined, kind?: FieldKind]> = [
  // identity
  ['Full Name *', 'full_name'],
  ['Name', 'full_name'],
  ['First name', 'first_name'],
  ['Last Name', 'last_name'],
  ['Surname', 'last_name'],
  ['Email Address', 'email'],
  ['E-mail ID', 'email'],
  ['Mobile Number', 'phone'],
  ['Phone (with country code)', 'phone'],
  ['Alternate Mobile Number', 'alt_phone'],
  ['Date of Birth', 'dob'],
  ['Gender', 'gender'],
  ['Pincode', 'pincode'],
  ['Current Location', 'current_location'],
  ['City', 'city'],
  ['LinkedIn Profile URL', 'linkedin'],
  ['GitHub', 'github'],
  ['Portfolio link', 'portfolio'],
  ['Resume/CV', 'resume_upload', 'file'],
  ['Permanent Address', 'address'],
  // education
  ['10th Percentage', 'class10_score'],
  ['SSC Board', 'class10_board'],
  ['Class X year of passing', 'class10_year'],
  ['12th Marks (%)', 'class12_score'],
  ['HSC Board', 'class12_board'],
  ['Class XII Passing Year', 'class12_year'],
  ['Graduation CGPA', 'ug_cgpa'],
  ['CGPA', 'ug_cgpa'],
  ['Graduation Percentage', 'ug_percentage'],
  ['Year of Graduation', 'graduation_year'],
  ['Degree', 'degree'],
  ['Branch / Specialization', 'branch'],
  ['College Name', 'college'],
  // screening
  ['Current CTC (in LPA)', 'current_ctc'],
  ['Expected CTC', 'expected_ctc'],
  ['Expected salary (LPA)', 'expected_ctc'],
  ['Expected Stipend per month', 'expected_stipend'],
  ['Notice Period', 'notice_period'],
  ['Are you an immediate joiner?', 'immediate_joiner'],
  ['Can you start right away?', 'immediate_joiner'],
  ['Are you able to start work immediately?', 'immediate_joiner'],
  ['When can you start?', 'available_from'],
  ['Total Experience (in years)', 'total_experience'],
  ['Current Company', 'current_company'],
  ['Current Designation', 'current_title'],
  ['Preferred Location', 'preferred_cities'],
  ['Are you willing to relocate?', 'willing_to_relocate'],
  ['Are you willing to relocate to Bengaluru?', 'relocate_to_city'],
  ['Are you willing to relocate to other cities?', 'willing_to_relocate'],
  ['Preferred work mode', 'work_mode'],
  // other
  ['I agree to the terms and conditions', 'consent_checkbox', 'checkbox'],
  ['How did you hear about us?', 'how_heard'],
  ['Languages known', 'languages'],
  ['Key Skills', 'skills'],
  ['Programming languages you know', 'skills'],
  // open
  ['Why do you want to join us?', 'why_company'],
  ['Why should you be hired for this role?', 'why_role'],
  ['Tell us about yourself', 'about_yourself'],
  ['Describe a project you are proud of', 'project_description'],
  // nothing matches
  ['Q4', undefined],
  ['Company name', undefined],
];

describe('classifyField rules', () => {
  it.each(cases)('%s → %s', (label, expected, kind) => {
    expect(classifyField({ label, kind })).toBe(expected);
  });

  it('keeps current vs expected CTC apart', () => {
    expect(classifyField({ label: 'Current CTC' })).toBe('current_ctc');
    expect(classifyField({ label: 'Expected CTC' })).toBe('expected_ctc');
  });

  it('does not treat a non-file "Resume headline" as an upload', () => {
    expect(classifyField({ label: 'Resume', kind: 'text' })).not.toBe('resume_upload');
  });

  it('uses helper text when the label alone is unclear', () => {
    expect(classifyField({ label: 'Score', helperText: 'Enter your 10th percentage' })).toBe('class10_score');
  });

  it('falls back to yes_no_generic from options', () => {
    expect(classifyField({ label: 'Do you own a laptop?', kind: 'radio', options: ['Yes', 'No'] })).toBe('yes_no_generic');
  });
});

describe('resolveFromProfile', () => {
  const r = (type: FieldType, label = '') => resolveFromProfile(type, example, { label });

  it('fills identity and education values', () => {
    expect(r('full_name')).toBe('Asha Example');
    expect(r('email')).toBe('asha@example.com');
    expect(r('college')).toBe('Example Institute of Technology, Pune');
    expect(r('graduation_year')).toBe('2025');
    expect(r('ug_cgpa', 'CGPA')).toBe('8.1');
    expect(r('class12_score', '12th percentage')).toBe('82.5');
    expect(r('class10_score', '10th percentage')).toBe('90'); // 450/500
    expect(r('class10_board')).toBe('CBSE');
  });

  it('never converts CGPA to percentage silently', () => {
    expect(r('ug_percentage', 'Graduation percentage')).toBeUndefined();
  });

  it('fills screening values', () => {
    expect(r('expected_ctc')).toBe('6');
    expect(r('current_ctc')).toBe('0'); // fresher
    expect(r('notice_period')).toBe('0');
    expect(r('immediate_joiner')).toBe('Yes');
    expect(r('willing_to_relocate')).toBe('Yes');
    expect(r('relocate_to_city', 'Relocate to Bengaluru?')).toBe('Yes');
    expect(r('preferred_cities')).toBe('Pune, Bengaluru');
    expect(r('total_experience', 'Experience in months')).toBe('0');
  });

  it('never returns TODO placeholders', () => {
    const p: Profile = { ...example, identity: { ...example.identity, email: 'TODO', phone: ' todo ' } };
    expect(resolveFromProfile('email', p, { label: 'Email' })).toBeUndefined();
    expect(resolveFromProfile('phone', p, { label: 'Phone' })).toBeUndefined();
  });

  it('never auto-fills consent, uploads or open questions', () => {
    for (const t of ['consent_checkbox', 'resume_upload', 'why_company', 'about_yourself'] as const) {
      expect(r(t)).toBeUndefined();
    }
  });
});

describe('normalizeLabel', () => {
  it('lowercases and strips markers and punctuation', () => {
    expect(normalizeLabel('  Expected CTC (in LPA)* (required) ')).toBe('expected ctc in lpa');
    expect(normalizeLabel('10th %?')).toBe('10th %');
  });
});
