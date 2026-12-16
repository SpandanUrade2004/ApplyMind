// Model-case suite (section 16): case shapes and scoring. Pure, so the scoring itself is unit-tested offline.
import { z } from 'zod';
import type { ClassifyFieldsOutput } from '@/lib/prompts/classify_fields';
import type { DraftOpenAnswersOutput } from '@/lib/prompts/draft_open_answers';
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
