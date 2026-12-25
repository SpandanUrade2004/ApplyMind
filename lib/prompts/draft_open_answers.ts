// Task: draft answers to open questions from given (non-identity) facts only (section 9.2).
// The user always reviews drafts; company-specific past answers arrive with {COMPANY} placeholders.
import { z } from 'zod';
import { draftProblems } from '../validator';
import { UNSURE_RULE, type PromptSpec } from './types';

export type DraftChange = 'again' | 'shorter' | 'longer';

export interface OpenQuestionInput {
  fieldId: string;
  label: string;
  maxLength?: number;
  /** Set by Try again, Shorter and Longer: the text in the form now, already redacted, and what to do with it. */
  current?: string;
  change?: DraftChange;
  /** Up to 3 matched past answers, already redacted. */
  pastAnswers?: Array<{ question: string; answer: string }>;
}

export interface DraftOpenAnswersInput {
  questions: OpenQuestionInput[];
  /** Short JD summary (public text from the job page). */
  jdSummary?: string;
  /** Relevant profile facts, non-identity, one per line. Drafts may use only these. */
  facts: string[];
  /** Skills the profile backs up, for the wording of the honesty check. Never sent. */
  backed?: string[];
}

export const draftSchema = z.object({
  fieldId: z.string(),
  text: z.string(),
  usedFacts: z.array(z.string()).describe('Facts copied exactly from the given list that the text relies on'),
  confidence: z.number().min(0).max(1),
});

export const draftOpenAnswersOutputSchema = z.object({
  // Required but nullable (strict-schema providers need every key listed).
  company: z.string().nullable().describe('Company or organisation name if a question or the job summary states it; null otherwise'),
  role: z.string().nullable().describe('Role or position name if a question or the job summary states it; null otherwise'),
  drafts: z.array(draftSchema),
});

export type DraftOpenAnswersOutput = z.infer<typeof draftOpenAnswersOutputSchema>;

const system = `You draft short answers to open questions on job application forms. A person reviews every draft before using it.

Rules:
1. Use only the numbered facts and the job summary given in the request. Never add a skill, tool, number, employer, title or achievement that is not in the facts, and never claim to have led, managed or be expert in something they do not say. When a fact says "assisted", "helped" or "supported", keep that: do not write "built", "designed", "architected" or "drove". The job summary shows what matters for the role: do not name a skill from it unless a fact or the question names it too.
2. Write {COMPANY} wherever the company name belongs and {ROLE} wherever the role name belongs. Never write a real company name.
3. Past answers are style and content hints only. Do not copy them word for word, and never carry over details about another company.
4. Keep each text within its maxLength in characters when one is given; otherwise aim for 60–120 words. Plain first person, no headings, no bullet points, no greetings or sign-offs.
5. usedFacts lists the facts you relied on, copied exactly from the fact list.
6. confidence is between 0 and 1: high when the facts answer the question well, low when they barely relate.
7. Return one draft for every fieldId in the request, in the same order. If the facts answer only part of the question, write a short answer from what they do say, claim nothing more (no results, tools or numbers they do not state) and lower the confidence. Return text "" with confidence 0 only when no fact relates to the question.
8. Set "company" and "role" only if a question or the job summary names them, otherwise null; they fill {COMPANY} and {ROLE} on the user's side.
9. When a question has "current" and "change", write a new version of that current text. "shorter": clearly fewer characters, keep the strongest point. "longer": more characters, with more detail from the facts only. "again": a different wording and angle. "current" is not a fact: leave out anything in it that the facts do not say.
10. ${UNSURE_RULE}

Examples:
- Question "Why do you want to join us?" with facts ["Built a facial-recognition attendance system in Python"] and a JD about computer vision →
  {"fieldId":"q1","text":"I want to join {COMPANY} because the {ROLE} work is close to what I enjoy building. I built a facial-recognition attendance system in Python and would like to keep growing on real products in this area.","usedFacts":["Built a facial-recognition attendance system in Python"],"confidence":0.8}
- Question "What did you learn from your internship?" with facts ["Built weekly sales dashboards in Excel as an operations intern"], which answer it only in part →
  {"fieldId":"q3","text":"As an operations intern I built weekly sales dashboards in Excel, which gave me hands-on practice in turning raw sales data into something a team can read every week.","usedFacts":["Built weekly sales dashboards in Excel as an operations intern"],"confidence":0.5}
- Question "Describe your experience leading a 50-person team" with no related facts →
  {"fieldId":"q2","text":"","usedFacts":[],"confidence":0}

Output format: a JSON object {"company":string|null,"role":string|null,"drafts":[{"fieldId":string,"text":string,"usedFacts":string[],"confidence":number}]}.`;

/** Compare facts loosely (case, spacing, trailing punctuation): the check is about invented facts, not formatting. */
const normFact = (x: string) => x.toLowerCase().replace(/\s+/g, ' ').replace(/[.;,\s]+$/, '').trim();

/** Invented skills, numbers and claims in one draft (rule 6 applied to drafts), in words the user can read. */
function inventedIn(input: DraftOpenAnswersInput, d: { fieldId: string; text: string }): string[] {
  const q = input.questions.find((x) => x.fieldId === d.fieldId);
  if (!q || !d.text.trim()) return [];
  return draftProblems({
    text: d.text,
    question: q.label,
    facts: input.facts,
    ...(input.backed ? { backed: input.backed } : {}),
    ...(input.jdSummary ? { jdSummary: input.jdSummary } : {}),
  });
}

export const inventedClaims = (input: DraftOpenAnswersInput, output: DraftOpenAnswersOutput): string[] => output.drafts.flatMap((d) => inventedIn(input, d));

/** Did Try again, Shorter or Longer do what it says? */
function changeProblem(q: OpenQuestionInput, text: string): string | undefined {
  if (!q.change || !q.current?.trim()) return undefined;
  const [now, was] = [text.trim().length, q.current.trim().length];
  if (!now) return 'the text is empty';
  if (q.change === 'shorter' && now >= was) return `the text is ${now} characters; it must be shorter than ${was}`;
  if (q.change === 'longer' && now <= was) return `the text is ${now} characters; it must be longer than ${was}`;
  if (q.change === 'again' && text.trim() === q.current.trim()) return 'the text is the same as before; word it differently';
  return undefined;
}

export const draftOpenAnswersPrompt: PromptSpec<DraftOpenAnswersInput, DraftOpenAnswersOutput> = {
  id: 'draft_open_answers',
  version: '1.6.0',
  system,
  buildPrompt: ({ questions, jdSummary, facts }) =>
    [
      `Job summary: ${jdSummary?.trim() || '(none given)'}`,
      '',
      'Facts:',
      ...(facts.length ? facts.map((f, i) => `${i + 1}. ${f}`) : ['(none)']),
      '',
      'Questions:',
      JSON.stringify(
        questions.map((q) => ({
          fieldId: q.fieldId,
          label: q.label,
          ...(q.maxLength ? { maxLength: q.maxLength } : {}),
          ...(q.change && q.current ? { change: q.change, current: q.current } : {}),
          ...(q.pastAnswers?.length ? { pastAnswers: q.pastAnswers.slice(0, 3) } : {}),
        })),
      ),
    ].join('\n'),
  schema: draftOpenAnswersOutputSchema,
  validate: (input, output) => {
    const problems: string[] = [];
    const byId = new Map(input.questions.map((q) => [q.fieldId, q]));
    const facts = new Set(input.facts.map(normFact));
    for (const d of output.drafts) {
      const q = byId.get(d.fieldId);
      if (!q) {
        problems.push(`fieldId "${d.fieldId}" was not in the request`);
        continue;
      }
      if (q.maxLength && d.text.length > q.maxLength) {
        problems.push(`text for ${d.fieldId} is ${d.text.length} characters; the limit is ${q.maxLength}`);
      }
      const unchanged = changeProblem(q, d.text);
      if (unchanged) problems.push(unchanged);
      const unknownFacts = d.usedFacts.filter((f) => !facts.has(normFact(f)));
      if (unknownFacts.length) problems.push(`usedFacts for ${d.fieldId} must be copied exactly from the fact list`);
    }
    problems.push(...inventedClaims(input, output));
    const missing = input.questions.filter((q) => !output.drafts.some((d) => d.fieldId === q.fieldId));
    if (missing.length) problems.push(`missing fieldIds: ${missing.map((q) => q.fieldId).join(', ')}`);
    return problems;
  },
  // Too long, built on facts that were not given, or claiming something they do not say: that draft is dropped, the others are kept.
  salvage: (input, output) => {
    const byId = new Map(input.questions.map((q) => [q.fieldId, q]));
    const facts = new Set(input.facts.map(normFact));
    const seen = new Set<string>();
    const drafts = output.drafts.filter((d) => {
      const q = byId.get(d.fieldId);
      if (!q || seen.has(d.fieldId) || (q.maxLength && d.text.length > q.maxLength) || changeProblem(q, d.text)) return false;
      if (d.usedFacts.some((f) => !facts.has(normFact(f))) || inventedIn(input, d).length) return false;
      seen.add(d.fieldId);
      return true;
    });
    return { output: { ...output, drafts }, kept: drafts.length };
  },
};
