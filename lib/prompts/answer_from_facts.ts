// Task: answer short and multiple-choice questions whose answer follows from given (non-identity) facts. One request per
// form. Every answer names the fact it rests on, is checked here, and is only ever a suggestion the user reviews.
import { z } from 'zod';
import { draftProblems, skillsIn, claimId } from '../validator';
import { UNSURE_RULE, type PromptSpec } from './types';

export interface FactQuestion {
  fieldId: string;
  label: string;
  helperText?: string;
  options?: string[];
  maxLength?: number;
}

export interface AnswerFromFactsInput {
  questions: FactQuestion[];
  /** Profile facts, non-identity, one per line. */
  facts: string[];
  /** Skills the profile backs up, for the honesty check. Never sent. */
  backed?: string[];
}

export const answerFromFactsOutputSchema = z.object({
  answers: z.array(
    z.object({
      fieldId: z.string(),
      // Required but nullable (strict-schema providers need every key listed).
      answer: z.string().nullable().describe('The exact option text, or a short answer when there are no options; null when the facts do not settle it'),
      fact: z.string().nullable().describe('The one fact the answer rests on, copied exactly from the list; null when answer is null'),
      confidence: z.number().min(0).max(1),
    }),
  ),
});
export type AnswerFromFactsOutput = z.infer<typeof answerFromFactsOutputSchema>;
type FactAnswer = AnswerFromFactsOutput['answers'][number];

const system = `You answer short questions on job application forms from a list of facts about the applicant. A person reviews every answer.

Rules:
1. Answer only when a fact settles the question directly or by plain reasoning (an internship in 2026 means the applicant has work experience; a B.Tech is a bachelor's degree; an option may word the same thing differently). Otherwise answer null. A missing fact never means "No".
2. When the question has options, "answer" is one of them, copied exactly. When it has none, "answer" is at most 12 words, first person where it needs one, no explanation.
3. "fact" is the one fact the answer rests on, copied exactly from the list.
4. Never answer for the applicant's wishes, plans, opinions, availability, pay, health, identity, legal status or anything the facts do not state. Answer null.
5. Never state how long or how well the applicant knows something, unless a fact says it.
6. confidence is between 0 and 1: 0.9+ when a fact says it plainly, 0.6–0.8 when it takes one step of reasoning.
7. Return one entry for every fieldId in the request, in the same order.
8. ${UNSURE_RULE}

Examples, with facts ["Completed B.Tech in Computer Science in 2026","Data Analyst Intern at Acme (2026-01 to 2026-06)","Skills: Python, SQL"]:
- {"fieldId":"q1","label":"Which best describes you?","options":["Student","Recent graduate","Experienced professional"]} → {"fieldId":"q1","answer":"Recent graduate","fact":"Completed B.Tech in Computer Science in 2026","confidence":0.85}
- {"fieldId":"q2","label":"Have you completed an internship?","options":["Yes","No"]} → {"fieldId":"q2","answer":"Yes","fact":"Data Analyst Intern at Acme (2026-01 to 2026-06)","confidence":0.95}
- {"fieldId":"q3","label":"Have you used Kubernetes?","options":["Yes","No"]} → {"fieldId":"q3","answer":null,"fact":null,"confidence":0}

Output format: a JSON object {"answers":[{"fieldId":string,"answer":string|null,"fact":string|null,"confidence":number}]}.`;

const norm = (x: string) => x.toLowerCase().replace(/\s+/g, ' ').replace(/[.;,\s]+$/, '').trim();
const MAX_WORDS = 15;

/** Why this answer cannot be used; undefined = fine. */
function problemWith(input: AnswerFromFactsInput, a: FactAnswer): string | undefined {
  const q = input.questions.find((x) => x.fieldId === a.fieldId);
  if (!q) return `fieldId "${a.fieldId}" was not in the request`;
  const text = a.answer?.trim();
  if (!text) return undefined; // "the facts do not say" is always a valid answer
  if (!a.fact || !input.facts.some((f) => norm(f) === norm(a.fact!))) return `fact for ${a.fieldId} must be copied exactly from the list`;
  if (q.options?.length) {
    if (!q.options.includes(text)) return `answer "${text}" for ${a.fieldId} is not one of its options`;
  } else {
    if (text.split(/\s+/).length > MAX_WORDS) return `answer for ${a.fieldId} is too long`;
    if (q.maxLength && text.length > q.maxLength) return `answer for ${a.fieldId} is over ${q.maxLength} characters`;
  }
  // A question that names a skill the profile does not have gets no yes and no "no": the facts are silent about it.
  const backed = input.backed ?? [];
  const known = new Set([...backed.map(claimId), ...skillsIn(input.facts.join(' . '), backed, claimId).keys()]);
  const unbacked = [...skillsIn(q.label, backed, claimId)].filter(([id]) => !known.has(id)).map(([, said]) => said);
  if (unbacked.length) return `the facts do not mention ${unbacked.join(', ')}, so ${a.fieldId} must be null`;
  // An option is the form's own wording; what it claims must still be in the facts.
  const invented = draftProblems({ text, question: q.options?.length ? '' : q.label, facts: input.facts, backed });
  return invented.length ? `answer for ${a.fieldId}: ${invented.join('; ')}` : undefined;
}

export const answerFromFactsPrompt: PromptSpec<AnswerFromFactsInput, AnswerFromFactsOutput> = {
  id: 'answer_from_facts',
  version: '1.0.0',
  system,
  buildPrompt: ({ questions, facts }) =>
    [
      'Facts:',
      ...(facts.length ? facts.map((f, i) => `${i + 1}. ${f}`) : ['(none)']),
      '',
      'Questions:',
      JSON.stringify(
        questions.map((q) => ({
          fieldId: q.fieldId,
          label: q.label,
          ...(q.helperText ? { helperText: q.helperText } : {}),
          ...(q.options?.length ? { options: q.options } : {}),
          ...(q.maxLength ? { maxLength: q.maxLength } : {}),
        })),
      ),
    ].join('\n'),
  schema: answerFromFactsOutputSchema,
  validate: (input, output) => output.answers.flatMap((a) => problemWith(input, a) ?? []),
  salvage: (input, output) => {
    const seen = new Set<string>();
    const answers = output.answers.filter((a) => {
      if (seen.has(a.fieldId) || problemWith(input, a)) return false;
      seen.add(a.fieldId);
      return true;
    });
    return { output: { answers }, kept: answers.length };
  },
};
