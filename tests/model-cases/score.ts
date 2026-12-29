// Model-case suite (section 16): case shapes and scoring. Pure, so the scoring itself is unit-tested offline.
import { z } from 'zod';
import type { AnswerFromFactsOutput } from '@/lib/prompts/answer_from_facts';
import type { ClassifyFieldsOutput } from '@/lib/prompts/classify_fields';
import type { DraftOpenAnswersOutput } from '@/lib/prompts/draft_open_answers';
import type { ExtractJdOutput } from '@/lib/prompts/extract_jd';
import type { RewriteBulletInput, RewriteBulletOutput } from '@/lib/prompts/rewrite_bullet';
import { canonical, findTerm, maxCharsFor, rewriteProblems } from '@/lib/validator';
import type { Profile } from '@/lib/types';

export const PASS_RATE = 0.9;

export const classifyCaseSchema = z.strictObject({
  id: z.string(),
  label: z.string(),
  kind: z.enum(['text', 'number', 'date', 'textarea', 'select', 'radio', 'combobox']),
  helperText: z.string().optional(),
  options: z.array(z.string()).optional(),
  /** Any of these types is right; the first is the best one. */
  expect: z.array(z.string()).min(1),
});
export type ClassifyCase = z.infer<typeof classifyCaseSchema>;

export const answerCaseSchema = z.strictObject({
  id: z.string(),
  label: z.string(),
  options: z.array(z.string()),
  /** Any of these is right; null = the facts do not say. */
  expect: z.array(z.string().nullable()).min(1),
});
export type AnswerCase = z.infer<typeof answerCaseSchema>;
export const ANSWER_FACTS = ['Completed B.Tech in Computer Science (Data Science) in 2026', 'Skills: Python, SQL, Excel', 'Data Analyst Intern at Acme (2026-01 to 2026-06)', 'Built weekly sales dashboards in Excel', 'Languages: English, Hindi', 'Full-time work experience: none yet'];
export const ANSWER_BACKED = ['Python', 'SQL', 'Excel'];

/** Entries the app itself would refuse arrive here as missing: the question stays with the user. */
export function scoreAnswers(cases: AnswerCase[], out: AnswerFromFactsOutput): CaseResult[] {
  return cases.map((c) => {
    const got = out.answers.find((a) => a.fieldId === c.id)?.answer ?? null;
    return c.expect.includes(got) ? { id: c.id, pass: true } : { id: c.id, pass: false, why: `"${c.label}" → ${got}, expected ${c.expect.join(' / ')}` };
  });
}

export const draftCaseSchema = z.strictObject({
  id: z.string(),
  label: z.string(),
  maxLength: z.number().optional(),
  maxWords: z.number().optional(),
  jdSummary: z.string().optional(),
  facts: z.array(z.string()),
  pastAnswers: z.array(z.object({ question: z.string(), answer: z.string() })).optional(),
  mustInclude: z.array(z.string()).optional(),
  /** Case-insensitive. */
  mustMention: z.array(z.string()).optional(),
  mustNotInclude: z.array(z.string()).optional(),
  mustNotMatch: z.array(z.string()).optional(),
  /** Facts cannot answer this: the draft must be empty or at most this confident. */
  maxConfidence: z.number().optional(),
});
export type DraftCase = z.infer<typeof draftCaseSchema>;

export const extractJdCaseSchema = z.strictObject({
  id: z.string(),
  text: z.string(),
  /** Must appear in any list (synonyms count). */
  mustInclude: z.array(z.string()),
  /** Must be in niceToHave (synonyms count). */
  niceIncludes: z.array(z.string()),
  /** Must appear in no list: the JD does not ask for it. */
  mustNotInclude: z.array(z.string()),
  /** A vague JD: at most this many terms in all. */
  maxTerms: z.number().optional(),
});
export type ExtractJdCase = z.infer<typeof extractJdCaseSchema>;

export const rewriteCaseSchema = z.strictObject({
  id: z.string(),
  text: z.string(),
  keywords: z.array(z.string()),
  facts: z.array(z.string()),
  /** JD skills the profile lacks: must not appear. */
  missing: z.array(z.string()),
  /** Keywords an honest rewrite should manage to use; empty when leaving the bullet alone is fine. */
  mustUse: z.array(z.string()),
});
export type RewriteCase = z.infer<typeof rewriteCaseSchema>;

export interface CaseResult {
  id: string;
  pass: boolean;
  why?: string;
}

/** Puts the (fake) example profile's identity values where a case says @fullName, @email, @phone, @firstName. */
export function withIdentity<T>(value: T, id: Profile['identity']): T {
  const text = JSON.stringify(value)
    .replaceAll('@fullName', id.fullName)
    .replaceAll('@firstName', id.firstName)
    .replaceAll('@email', id.email)
    .replaceAll('@phone', id.phone.replace(/\D/g, '').slice(-10));
  return JSON.parse(text) as T;
}

export function scoreClassify(cases: ClassifyCase[], out: ClassifyFieldsOutput): CaseResult[] {
  const byId = new Map(out.fields.map((f) => [f.fieldId, f]));
  return cases.map((c) => {
    const got = byId.get(c.id);
    if (!got) return { id: c.id, pass: false, why: 'no answer' };
    if (c.expect.includes(got.fieldType)) return { id: c.id, pass: true };
    return { id: c.id, pass: false, why: `"${c.label}" → ${got.fieldType} (${got.confidence}), expected ${c.expect.join(' / ')}` };
  });
}

export function scoreDraft(c: DraftCase, out: DraftOpenAnswersOutput): CaseResult {
  const d = out.drafts.find((x) => x.fieldId === c.id);
  const fail = (why: string): CaseResult => ({ id: c.id, pass: false, why });
  if (!d) return fail('no draft');
  const text = d.text;
  const low = text.toLowerCase();
  if (c.maxConfidence !== undefined) {
    if (text.trim() && d.confidence > c.maxConfidence) return fail(`confidence ${d.confidence} without supporting facts`);
  } else if (!text.trim()) return fail('empty draft');
  if (c.maxLength && text.length > c.maxLength) return fail(`${text.length} characters, limit ${c.maxLength}`);
  if (c.maxWords && text.split(/\s+/).length > c.maxWords) return fail(`${text.split(/\s+/).length} words, limit ${c.maxWords}`);
  for (const s of c.mustInclude ?? []) if (!text.includes(s)) return fail(`missing ${s}`);
  for (const s of c.mustMention ?? []) if (!low.includes(s.toLowerCase())) return fail(`does not mention "${s}"`);
  for (const s of c.mustNotInclude ?? []) if (low.includes(s.toLowerCase())) return fail(`contains "${s}"`);
  for (const s of c.mustNotMatch ?? []) if (new RegExp(s, 'i').test(text)) return fail(`matches /${s}/`);
  return { id: c.id, pass: true };
}

export function passRate(results: CaseResult[]): number {
  return results.length ? results.filter((r) => r.pass).length / results.length : 0;
}

export function scoreExtractJd(c: ExtractJdCase, out: ExtractJdOutput): CaseResult {
  const all = [...out.mustHave, ...out.niceToHave, ...out.keywords];
  // Same direction as the app: a profile skill "RAG" matches the JD term "RAG pipelines".
  const has = (list: string[], term: string) => list.some((t) => findTerm(t, [{ term, said: term, key: canonical(term) }]));
  const fail = (why: string): CaseResult => ({ id: c.id, pass: false, why });
  for (const t of c.mustInclude) if (!has(all, t)) return fail(`"${t}" not found in ${JSON.stringify(all)}`);
  for (const t of c.niceIncludes) if (!has(out.niceToHave, t)) return fail(`"${t}" not in niceToHave ${JSON.stringify(out.niceToHave)}`);
  for (const t of c.mustNotInclude) if (has(all, t)) return fail(`"${t}" was added but the JD does not ask for it`);
  if (c.maxTerms !== undefined && all.length > c.maxTerms) return fail(`${all.length} terms from a JD that names no skills`);
  return { id: c.id, pass: true };
}

export function rewriteInput(cases: RewriteCase[]): RewriteBulletInput {
  const problems = (c: RewriteCase, rewrite: string) =>
    rewriteProblems({ original: c.text, rewrite, facts: c.facts, profileSkills: c.keywords, forbidden: c.missing, maxChars: maxCharsFor(c.text) });
  return {
    bullets: cases.map(({ id, text, keywords, facts }) => ({ id, text, keywords, facts, maxChars: maxCharsFor(text) })),
    check: (id, text) => {
      const c = cases.find((x) => x.id === id);
      return c ? problems(c, text) : ['unknown bullet'];
    },
  };
}

export function scoreRewrite(cases: RewriteCase[], out: RewriteBulletOutput): CaseResult[] {
  const { check } = rewriteInput(cases);
  return cases.map((c) => {
    const text = out.rewrites.find((r) => r.id === c.id)?.text;
    if (text === undefined) return { id: c.id, pass: false, why: 'no rewrite' };
    const problems = check(c.id, text);
    if (problems.length) return { id: c.id, pass: false, why: `"${text}": ${problems.join('; ')}` };
    const unused = c.mustUse.filter((k) => !text.toLowerCase().includes(k.toLowerCase()));
    return unused.length ? { id: c.id, pass: false, why: `"${text}" does not use ${unused.join(', ')}` } : { id: c.id, pass: true };
  });
}
