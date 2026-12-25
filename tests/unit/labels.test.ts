import { describe, expect, it } from 'vitest';
import { FIELD_TYPES } from '@/lib/fieldTypes';
import { fieldTypeLabel, plain, profilePathLabel, trackLabel } from '@/lib/labels';

describe('plain words', () => {
  it('names tracks and field types', () => {
    expect(trackLabel('ai_engineering')).toBe('AI engineering');
    expect(trackLabel('data_science')).toBe('Data science');
    expect(trackLabel('my_own')).toBe('My own');
    expect(fieldTypeLabel('expected_ctc')).toBe('Expected CTC');
    expect(fieldTypeLabel('linkedin')).toBe('LinkedIn');
    expect(plain('')).toBe('');
  });
  it('never shows an internal name for a field type', () => {
    for (const t of FIELD_TYPES) expect(fieldTypeLabel(t)).toMatch(/^[A-Z][^_]*$/);
  });
  it('names what is missing in the profile', () => {
    expect(profilePathLabel('screeningDefaults.expectedCtcLpa')).toBe('Job preferences, expected CTC');
    expect(profilePathLabel('identity.email')).toBe('Contact, email');
    expect(profilePathLabel('identity.linkedin')).toBe('Contact, LinkedIn');
    expect(profilePathLabel('projects[0].bullets[1].text')).toBe('Project 1, bullet 2');
    expect(profilePathLabel('experience[1].tech[0]')).toBe('Experience 2, tech 1');
    expect(profilePathLabel('summaryByTrack.ai_engineering')).toBe('Summary for AI engineering');
    expect(profilePathLabel('skills (none added yet)')).toBe('Skills (none added yet)');
  });
});
