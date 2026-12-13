// Task: the single batched call per form fill (section 8.2 step 4, rule 5). It combines classify_fields and
// draft_open_answers into one request with a union schema { fields, drafts }. The parts reuse the same
// rules, schemas and validators as the two standalone prompt specs.
import { z } from 'zod';
import { classifiedFieldSchema, classifyFieldsPrompt, type ClassifyFieldInput } from './classify_fields';
import { draftOpenAnswersPrompt, draftSchema, type OpenQuestionInput } from './draft_open_answers';
import { UNSURE_RULE, type PromptSpec } from './types';

export interface FillFormInput {
  /** Fields to classify (labels, helper text, kinds, options only). */
  fields: ClassifyFieldInput[];
  allowedTypes: readonly string[];
  /** Open questions to draft. */
  questions: OpenQuestionInput[];
  /** Relevant non-identity profile facts. */
  facts: string[];
  jdSummary?: string;
}

export const fillFormOutputSchema = z.object({
  company: z.string().optional().describe('Company or organisation name if the form or job text states it'),
  role: z.string().optional().describe('Role or position name if the form or job text states it'),
  fields: z.array(classifiedFieldSchema),
  drafts: z.array(draftSchema),
});

export type FillFormOutput = z.infer<typeof fillFormOutputSchema>;

const system = `You help fill one job application form. In one answer you do two jobs:
(A) classify form fields into field types, and (B) draft short answers to the open questions.
A person reviews everything before submitting.

Rules for (A) "fields":
1. Use only each field's label, helper text, kind and options. Do not guess personal values.
2. fieldType must be one of the allowed types in the request; use "unknown" if none fits.
3. "option" is only for select, radio and combobox fields, copied exactly from that field's options. Omit it when choosing would need personal facts you were not given (salary, availability, preferences, how they heard about the job).
4. Opposing words change the type: "current" is not "expected", "10th" is not "12th", "start" is not "end".
5. confidence 0–1: 0.9+ when the label states the type plainly, 0.5–0.8 when implied, below 0.5 when guessing.
6. Return one entry per field in the request, in order.

Rules for (B) "drafts":
7. Use only the numbered facts and the job summary. Never add a skill, tool, number, employer, title or achievement that is not in the facts.
8. Write {COMPANY} wherever the company name belongs and {ROLE} wherever the role belongs. Never write the real company name in a draft.
9. Respect maxLength in characters; otherwise 60–120 words. First person, plain text, no headings, bullets, greetings or sign-offs.
10. usedFacts lists the facts relied on, copied exactly. If the facts cannot support an answer, return text "" with confidence 0.
11. Return one draft per question in the request, in order.

General:
12. Set "company" and "role" only if the form labels or job summary name them.
13. ${UNSURE_RULE}

Examples:
- field {"fieldId":"f1","label":"Expected CTC (in LPA)","kind":"number"} → {"fieldId":"f1","fieldType":"expected_ctc","confidence":0.97}
- field {"fieldId":"f2","label":"How did you come across this opening?","kind":"radio","options":["LinkedIn","Friend","Other"]} → {"fieldId":"f2","fieldType":"how_heard","confidence":0.9} (no option: only the person knows)
- question {"fieldId":"q1","label":"Why do you want to join Acme Labs?"} with facts ["Built a facial-recognition attendance system in Python"] → company "Acme Labs", draft {"fieldId":"q1","text":"I want to join {COMPANY} because …","usedFacts":["Built a facial-recognition attendance system in Python"],"confidence":0.75}

Output format: a JSON object {"company"?:string,"role"?:string,"fields":[{"fieldId","fieldType","option"?,"confidence"}],"drafts":[{"fieldId","text","usedFacts","confidence"}]}.`;

export const fillFormPrompt: PromptSpec<FillFormInput, FillFormOutput> = {
  id: 'fill_form',
  version: '1.0.0',
  system,
  buildPrompt: (input) =>
    [
      'PART A — fields to classify',
      classifyFieldsPrompt.buildPrompt({ fields: input.fields, allowedTypes: input.allowedTypes }),
      '',
      'PART B — open questions to draft',
      draftOpenAnswersPrompt.buildPrompt({ questions: input.questions, facts: input.facts, jdSummary: input.jdSummary }),
    ].join('\n'),
  schema: fillFormOutputSchema,
  validate: (input, output) => [
    ...(input.fields.length
      ? classifyFieldsPrompt.validate!({ fields: input.fields, allowedTypes: input.allowedTypes }, { fields: output.fields })
      : output.fields.length
        ? ['"fields" must be empty: no fields were given']
        : []),
    ...(input.questions.length
      ? draftOpenAnswersPrompt.validate!({ questions: input.questions, facts: input.facts }, { drafts: output.drafts })
      : output.drafts.length
        ? ['"drafts" must be empty: no questions were given']
        : []),
  ],
};
