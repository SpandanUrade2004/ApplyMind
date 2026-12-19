// Task: pull the skills and facts out of a job description (section 11.3). Input is public JD text with emails,
// phone numbers and links removed. Matching against the profile is done afterwards, deterministically.
import { z } from 'zod';
import { UNSURE_RULE, type PromptSpec } from './types';

export interface ExtractJdInput {
  text: string;
}

const terms = z.array(z.string().min(1).max(60));

// Every key required (nullable instead of optional) for strict-schema providers.
export const extractJdOutputSchema = z.object({
  company: z.string().nullable(),
  role: z.string().nullable(),
  mustHave: terms.describe('Skills, tools and knowledge the JD requires'),
  niceToHave: terms.describe('Skills the JD lists as a plus or preferred'),
  keywords: terms.describe('Other skill or domain terms from the JD that are neither'),
  seniority: z.string().nullable(),
  location: z.string().nullable(),
});

export type ExtractJdOutput = z.infer<typeof extractJdOutputSchema>;

const system = `You read job descriptions for a job-application helper and list the skills they ask for.

Rules:
1. Copy terms as short skill names (1–4 words) the way the JD writes them: "Python", "SQL", "A/B testing", "Product roadmaps". No sentences, no years of experience, no soft phrases like "team player".
2. mustHave: what the JD requires ("must", "required", "you have", "responsibilities" that name a skill). niceToHave: what it calls a plus, preferred, good to have, bonus.
3. keywords: other skill, tool or domain terms in the JD that are in neither list. Never repeat a term across the three lists.
4. Only terms that appear in the JD text. Do not add related skills the JD does not mention.
5. company, role, seniority (e.g. "intern", "entry level", "senior") and location only if the text states them; otherwise null.
6. At most 15 terms per list, most important first.
7. ${UNSURE_RULE}

Examples:
- JD "Product Analyst Intern at Acme, Pune. You will write SQL, build dashboards in Tableau and run A/B tests. Python is a plus." →
{"company":"Acme","role":"Product Analyst Intern","mustHave":["SQL","Tableau","A/B tests"],"niceToHave":["Python"],"keywords":["Dashboards"],"seniority":"intern","location":"Pune"}
- JD "We are looking for passionate people who love to learn." → {"company":null,"role":null,"mustHave":[],"niceToHave":[],"keywords":[],"seniority":null,"location":null}

Output format: a JSON object {"company":string|null,"role":string|null,"mustHave":string[],"niceToHave":string[],"keywords":string[],"seniority":string|null,"location":string|null}.`;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim();

/**
 * Rule 4 as a check: every word of a term must be in the JD, allowing other forms of the same word
 * ("tests" / "testing", "dashboard" / "dashboards").
 */
function inText(text: string): (term: string) => boolean {
  const words = new Set(norm(text).split(' '));
  const stems = new Set([...words].filter((w) => w.length >= 4).map((w) => w.slice(0, 4)));
  const known = (w: string) =>
    !w || words.has(w) || words.has(`${w}s`) || (w.endsWith('s') && words.has(w.slice(0, -1))) || (w.length >= 4 && stems.has(w.slice(0, 4)));
  return (term) => norm(term).split(' ').every(known);
}

export const extractJdPrompt: PromptSpec<ExtractJdInput, ExtractJdOutput> = {
  id: 'extract_jd',
  version: '1.0.0',
  system,
  buildPrompt: ({ text }) => `Job description:\n"""\n${text}\n"""`,
  schema: extractJdOutputSchema,
  validate: (input, out) => {
    const ok = inText(input.text);
    const invented = [...out.mustHave, ...out.niceToHave, ...out.keywords].filter((t) => !ok(t));
    return invented.length ? [`terms not in the JD text: ${invented.slice(0, 8).join(', ')}`] : [];
  },
  salvage: (input, out) => {
    const ok = inText(input.text);
    const kept = { ...out, mustHave: out.mustHave.filter(ok), niceToHave: out.niceToHave.filter(ok), keywords: out.keywords.filter(ok) };
    return { output: kept, kept: kept.mustHave.length + kept.niceToHave.length + kept.keywords.length };
  },
};
