// Task: reword resume bullets so they use the job description's wording for things the bullet already shows
// (section 11.6). Each bullet carries only its own allowed keywords and facts; lib/validator.ts decides what is honest.
import { z } from 'zod';
import { UNSURE_RULE, type PromptSpec } from './types';

export interface RewriteBullet {
  id: string;
  text: string;
  /** Matched JD keywords this bullet (or its project's tech list) already backs up. */
  keywords: string[];
  facts: string[];
  maxChars: number;
}

export interface RewriteBulletInput {
  bullets: RewriteBullet[];
  /** The honesty check (lib/validator.ts), by bullet id. Runs locally; never part of the prompt. */
  check: (id: string, text: string) => string[];
}

export const rewriteBulletOutputSchema = z.object({
  rewrites: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      usedKeywords: z.array(z.string()).describe('The allowed keywords that appear in text'),
    }),
  ),
});

export type RewriteBulletOutput = z.infer<typeof rewriteBulletOutputSchema>;

const system = `You reword resume bullets for a job-application helper. You change wording only, never the facts.

Rules:
1. Return one rewrite for every bullet id. Treat each bullet on its own: never move anything from one bullet to another.
2. Work in the bullet's allowed keywords where they truthfully describe what the bullet or its facts already say. Use a keyword exactly as given. Leave out a keyword that does not fit.
3. Never add a skill, tool, number, percentage, company, product, team size, result or responsibility that is not in that bullet or its facts. Do not add claims such as "led", "managed" or "expert". Keep "assisted", "helped" and "supported" as they are.
4. Keep every number exactly as written.
5. Start with a past-tense verb. No first person, no full stop at the end unless the original has one.
6. If a bullet cannot be improved honestly, return its text unchanged with an empty usedKeywords.
7. ${UNSURE_RULE} Here that means: return the bullet unchanged.
8. maxChars is a hard limit, on one line: a longer rewrite is thrown away. Change as few words as possible, never swap a short word for a longer one, and when a keyword makes the bullet longer, cut filler words elsewhere so it ends up about as long as the original. If all keywords do not fit, use only the first. Check the length of every text before you answer.

Examples:
- {"id":"b1","text":"Built ML model to predict churn on 50k records","keywords":["Machine Learning"],"facts":["Job title: Data Intern"],"maxChars":50} →
{"id":"b1","text":"Built Machine Learning churn model on 50k records","usedKeywords":["Machine Learning"]}
- {"id":"b2","text":"Made an app that answers questions from PDF files","keywords":["LangChain"],"facts":["Tech used: Python, LangChain"],"maxChars":53} →
{"id":"b2","text":"Built a LangChain app answering questions from PDFs","usedKeywords":["LangChain"]}
- {"id":"b3","text":"Wrote weekly sales reports","keywords":["Reporting dashboards"],"facts":[],"maxChars":28} →
{"id":"b3","text":"Wrote weekly sales reports","usedKeywords":[]}

Output format: a JSON object {"rewrites":[{"id":string,"text":string,"usedKeywords":string[]}]} with one entry per bullet.`;

const problemsById = (input: RewriteBulletInput, out: RewriteBulletOutput) => {
  const byId = new Map(out.rewrites.map((r) => [r.id, r]));
  return input.bullets.map((b) => {
    const r = byId.get(b.id);
    return { id: b.id, rewrite: r, problems: r ? input.check(b.id, r.text) : ['missing from the answer'] };
  });
};

/** Models count characters badly: say how much to cut. */
const tooLong = (input: RewriteBulletInput, id: string, text = ''): string[] => {
  const over = text.trim().length - (input.bullets.find((b) => b.id === id)?.maxChars ?? Infinity);
  return over > 0 ? [`${id}: remove at least ${over + 3} characters: drop words, or keep only one keyword`] : [];
};

export const rewriteBulletPrompt: PromptSpec<RewriteBulletInput, RewriteBulletOutput> = {
  id: 'rewrite_bullet',
  version: '1.3.1',
  system,
  // Listed field by field so nothing else can slip into the prompt.
  buildPrompt: ({ bullets }) =>
    `Bullets:\n${bullets.map(({ id, text, keywords, facts, maxChars }) => JSON.stringify({ id, text, keywords, facts, maxChars })).join('\n')}`,
  schema: rewriteBulletOutputSchema,
  // The refused text is quoted: a retry starts a new request, so the model cannot see its last answer otherwise.
  validate: (input, out) => problemsById(input, out).flatMap((r) => r.problems.map((p) => `${r.id}${r.rewrite ? ` ("${r.rewrite.text}")` : ''}: ${p}`).concat(tooLong(input, r.id, r.rewrite?.text))),
  // Rejected rewrites are kept in the output so the review can show why each was refused; lib/tailor.ts runs the
  // same check again and never proposes one that fails. Honest rewrites count most when picking the best answer.
  salvage: (input, out) => {
    const rows = problemsById(input, out).filter((r) => r.rewrite);
    const honest = rows.filter((r) => !r.problems.length).length;
    return { output: { rewrites: rows.map((r) => r.rewrite!) }, kept: honest * 100 + rows.length };
  },
};
