import { describe, expect, it } from 'vitest';
import { companyTokens, guardMatch } from '@/lib/guard';

const REJECT: Array<[string, string, string]> = [
  ['Current CTC (LPA)', 'Expected CTC (LPA)', 'current vs expected'],
  ['What is your present salary?', 'What salary do you expect?', 'current vs expected'],
  ['10th percentage', '12th percentage', 'education'],
  ['SSC marks', 'HSC marks', 'education'],
  ['Class X board', 'Class XII board', 'education'],
  ['Graduation CGPA', '12th percentage', 'education'],
  ['Are you willing to relocate to Pune?', 'Are you willing to relocate to Bengaluru?', 'city'],
  ['Can you work from our Mumbai office?', 'Can you work remotely?', 'place'],
  ['Internship start date', 'Internship end date', 'start vs end'],
  ['Minimum expected stipend', 'Maximum expected stipend', 'min vs max'],
  ['Previous company name', 'Current company name', 'previous vs current'],
  ['First name', 'Last name', 'first vs last'],
  ['Are you available for 3 months?', 'Are you available for 6 months?', 'numbers'],
  ['Year of passing 2025', 'Year of passing 2026', 'numbers'],
  ['Why do you want to join Acme Labs?', 'Why do you want to join Zeta Corp?', 'company'],
  ['Have you applied to Flipkart before?', 'Have you applied to us before?', 'company'],
  ['Expected CTC', 'CTC', 'one side only'],
];

const PASS: Array<[string, string]> = [
  ['Expected CTC (in LPA)', 'What is your expected salary package?'],
  ['Notice period', 'What is your notice period?'],
  ['Are you willing to relocate?', 'Can you relocate if required?'],
  ['Why do you want to join us?', 'Why do you want to work with us?'],
  ['Are you open to unpaid roles?', 'Would you consider an unpaid role?'],
  ['Work preference', 'Preferred work mode'],
  ['Your LinkedIn profile', 'LinkedIn URL'],
  ['How did you hear about this internship?', 'Where did you hear about this opening?'],
  ['Are you comfortable with a 6 month internship?', 'Are you okay with a 6 month internship?'],
];

describe('guardMatch', () => {
  it.each(REJECT)('rejects "%s" vs "%s" (%s)', (a, b) => {
    expect(guardMatch(a, b).ok).toBe(false);
    expect(guardMatch(b, a).ok).toBe(false);
  });

  it.each(PASS)('passes true paraphrases: "%s" vs "%s"', (a, b) => {
    expect(guardMatch(a, b)).toEqual({ ok: true });
  });
});

describe('companyTokens', () => {
  it('finds organisation names but not form words', () => {
    expect(companyTokens('Why do you want to join Acme Labs?')).toEqual(['acme', 'labs']);
    expect(companyTokens('Share your LinkedIn and GitHub links')).toEqual([]);
    expect(companyTokens('Expected CTC in LPA')).toEqual([]);
  });
});
