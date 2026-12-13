import { describe, expect, it } from 'vitest';
import { classifyFieldsPrompt, draftOpenAnswersPrompt, fillFormPrompt } from '@/lib/prompts';
import { UNSURE_RULE } from '@/lib/prompts/types';
import { LLM_CLASSIFIABLE_FIELD_TYPES } from '@/lib/fieldTypes';

describe('prompt specs', () => {
  for (const p of [classifyFieldsPrompt, draftOpenAnswersPrompt, fillFormPrompt]) {
    it(`${p.id} has a version, the unsure rule, numbered rules and examples`, () => {
      expect(p.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(p.system).toContain(UNSURE_RULE);
      expect(p.system).toMatch(/^1\. /m);
      expect(p.system).toContain('Examples:');
      expect(p.system).toContain('Output format:');
    });
  }
});

describe('classify_fields', () => {
  const input = {
    fields: [
      { fieldId: 'a', label: 'Expected CTC', kind: 'number' as const },
      { fieldId: 'b', label: 'Work mode', kind: 'select' as const, options: ['Remote', 'Office'] },
    ],
    allowedTypes: LLM_CLASSIFIABLE_FIELD_TYPES,
  };

  it('puts only labels, kinds and options in the prompt', () => {
    const text = classifyFieldsPrompt.buildPrompt(input);
    expect(text).toContain('"label":"Expected CTC"');
    expect(text).toContain('"options":["Remote","Office"]');
    expect(text).not.toContain('full_name');
  });

  it('accepts a valid answer', () => {
    const out = classifyFieldsPrompt.schema.parse({
      fields: [
        { fieldId: 'a', fieldType: 'expected_ctc', confidence: 0.95 },
        { fieldId: 'b', fieldType: 'work_mode', option: 'Remote', confidence: 0.8 },
      ],
    });
    expect(classifyFieldsPrompt.validate!(input, out)).toEqual([]);
  });

  it('rejects identity types at the schema level', () => {
    const r = classifyFieldsPrompt.schema.safeParse({ fields: [{ fieldId: 'a', fieldType: 'email', confidence: 1 }] });
    expect(r.success).toBe(false);
  });

  it('flags invented options and missing fields', () => {
    const problems = classifyFieldsPrompt.validate!(input, {
      fields: [{ fieldId: 'b', fieldType: 'work_mode', option: 'Hybrid', confidence: 0.8 }],
    });
    expect(problems.join(' ')).toMatch(/not one of its options/);
    expect(problems.join(' ')).toMatch(/missing fieldIds: a/);
  });
});

describe('draft_open_answers', () => {
  const input = {
    questions: [{ fieldId: 'q1', label: 'Why do you want to join us?', maxLength: 50 }],
    facts: ['Built a churn model in Python'],
  };

  it('numbers the facts in the prompt', () => {
    expect(draftOpenAnswersPrompt.buildPrompt(input)).toContain('1. Built a churn model in Python');
  });

  it('flags over-length text and facts not in the list', () => {
    const problems = draftOpenAnswersPrompt.validate!(input, {
      drafts: [{ fieldId: 'q1', text: 'x'.repeat(60), usedFacts: ['Led a team of 50'], confidence: 0.7 }],
    });
    expect(problems.join(' ')).toMatch(/limit is 50/);
    expect(problems.join(' ')).toMatch(/copied exactly/);
  });
});
