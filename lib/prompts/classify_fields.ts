// Task: classify form fields that rules and the answer bank could not resolve (section 9.2).
// Input carries labels, helper text and options only — never identity values.
import { z } from 'zod';
import { LLM_CLASSIFIABLE_FIELD_TYPES } from '../fieldTypes';
import type { FieldKind } from '../types';
import { UNSURE_RULE, type PromptSpec } from './types';

export interface ClassifyFieldInput {
  fieldId: string;
  label: string;
  helperText?: string;
  kind: FieldKind;
  options?: string[];
}

export interface ClassifyFieldsInput {
  fields: ClassifyFieldInput[];
  /** Subset of LLM_CLASSIFIABLE_FIELD_TYPES the caller allows (identity types are never offered). */
  allowedTypes: readonly string[];
}

export const classifiedFieldSchema = z.object({
  fieldId: z.string(),
  fieldType: z.enum(LLM_CLASSIFIABLE_FIELD_TYPES as [string, ...string[]]),
  // Required but nullable, not optional: strict-schema providers (OpenAI, Meta via OpenRouter) need every key listed.
  option: z.string().nullable().describe('For select/radio/combobox only: the exact option text to pick; null otherwise'),
  confidence: z.number().min(0).max(1),
});

export const classifyFieldsOutputSchema = z.object({
  fields: z.array(classifiedFieldSchema),
});

export type ClassifyFieldsOutput = z.infer<typeof classifyFieldsOutputSchema>;

const system = `You are a form-field classifier inside a job-application helper.
You map each form field to exactly one field type from an allowed list, and for choice fields you pick the option that best matches the type.

Rules:
1. Use only the field's label, helper text, kind and options. Do not guess values for the user.
2. fieldType must be one of the allowed types given in the request. Pick the most specific type that fits: "yes_no_generic" is only for yes/no questions that no other type covers. Moving, shifting or relocating to a named place is "relocate_to_city"; moving in general is "willing_to_relocate". Use "unknown" if none fits.
3. Open questions that need a written answer (why this company, why this role, about yourself, describe a project) use the matching open type, or "other_open".
4. "option" is only for select, radio and combobox fields, and must be copied exactly from that field's options. Use null when no option clearly fits the type, when choosing would require personal facts you were not given, or for other kinds.
5. Opposing words change the type: "current" is not "expected", "10th" is not "12th", "start" is not "end".
6. confidence is between 0 and 1: 0.9+ when the label states the type plainly, 0.5–0.8 when it is implied, below 0.5 when guessing.
7. Return one entry for every fieldId in the request, in the same order.
8. ${UNSURE_RULE}

Examples:
- {"fieldId":"f1","label":"Expected CTC (in LPA)","kind":"number"} → {"fieldId":"f1","fieldType":"expected_ctc","option":null,"confidence":0.97}
- {"fieldId":"f2","label":"Are you comfortable working from our Pune office 5 days a week?","kind":"radio","options":["Yes","No"]} → {"fieldId":"f2","fieldType":"work_mode","option":null,"confidence":0.75}
- {"fieldId":"f3","label":"Q4","helperText":"","kind":"text"} → {"fieldId":"f3","fieldType":"unknown","option":null,"confidence":0.1}

Output format: a JSON object {"fields":[{"fieldId":string,"fieldType":string,"option":string|null,"confidence":number}]}.`;

export const classifyFieldsPrompt: PromptSpec<ClassifyFieldsInput, ClassifyFieldsOutput> = {
  id: 'classify_fields',
  version: '1.3.0',
  system,
  buildPrompt: ({ fields, allowedTypes }) =>
    [
      `Allowed field types: ${allowedTypes.join(', ')}`,
      '',
      'Fields:',
      JSON.stringify(
        fields.map((f) => ({
          fieldId: f.fieldId,
          label: f.label,
          ...(f.helperText ? { helperText: f.helperText } : {}),
          kind: f.kind,
          ...(f.options?.length ? { options: f.options } : {}),
        })),
        null,
        0,
      ),
    ].join('\n'),
  schema: classifyFieldsOutputSchema,
  validate: (input, output) => {
    const problems: string[] = [];
    const byId = new Map(input.fields.map((f) => [f.fieldId, f]));
    const allowed = new Set(input.allowedTypes);
    for (const r of output.fields) {
      const f = byId.get(r.fieldId);
      if (!f) {
        problems.push(`fieldId "${r.fieldId}" was not in the request`);
        continue;
      }
      if (!allowed.has(r.fieldType)) problems.push(`fieldType "${r.fieldType}" for ${r.fieldId} is not in the allowed list`);
      if (r.option != null && !(f.options ?? []).includes(r.option)) {
        problems.push(`option "${r.option}" for ${r.fieldId} is not one of its options`);
      }
    }
    const missing = input.fields.filter((f) => !output.fields.some((r) => r.fieldId === f.fieldId));
    if (missing.length) problems.push(`missing fieldIds: ${missing.map((f) => f.fieldId).join(', ')}`);
    return problems;
  },
  salvage: (input, output) => {
    const byId = new Map(input.fields.map((f) => [f.fieldId, f]));
    const seen = new Set<string>();
    const fields = output.fields.flatMap((r) => {
      const f = byId.get(r.fieldId);
      if (!f || seen.has(r.fieldId) || !input.allowedTypes.includes(r.fieldType)) return [];
      seen.add(r.fieldId);
      return [{ ...r, option: r.option != null && (f.options ?? []).includes(r.option) ? r.option : null }];
    });
    return { output: { ...output, fields }, kept: fields.length };
  },
};
