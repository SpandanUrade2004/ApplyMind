// Answer bank editing (dashboard, section 13.2): edit, merge and search. Pure; unit-tested.
import { questionTexts } from './bank';
import { normalizeLabel } from './fieldTypes';
import { guardMatch } from './guard';
import type { Redactor } from './redact';
import type { Answer } from './types';

export type EditResult = { ok: true; answer: Answer } | { ok: false; error: string };

/**
 * Applies an edit. A changed question loses its embedding (embedded again on the next Fill or Re-embed all).
 * Open answers are redacted like saved ones; a short answer with personal details is refused, because answers
 * may be pasted into other forms and identity comes from the profile.
 */
export function editAnswer(a: Answer, patch: { question?: string; answer?: string }, redactor: Redactor, now: number): EditResult {
  const question = (patch.question ?? a.question).trim();
  const text = (patch.answer ?? a.answer).trim();
  if (!question) return { ok: false, error: 'The question cannot be empty.' };
  if (!text) return { ok: false, error: 'The answer cannot be empty — delete it instead.' };
  let answer = text;
  if (a.type === 'open') answer = redactor.redact(text);
  else if (redactor.redact(text) !== text) return { ok: false, error: 'This answer contains personal details (name, email, phone, links). Those come from your profile.' };
  const questionChanged = question !== a.question;
  return {
    ok: true,
    answer: {
      ...a,
      question,
      answer,
      ...(questionChanged ? { embedding: [], embeddingModel: '' } : {}),
      updatedAt: now,
    },
  };
}

/** Warnings before merging: questions the matching guard says ask different things (Current vs Expected CTC…). */
export function mergeWarnings(keep: Answer, others: Answer[]): string[] {
  const out: string[] = [];
  for (const o of others) {
    const g = guardMatch(keep.question, o.question);
    if (!g.ok) out.push(`"${o.question}" may ask something different: ${g.reason}`);
    if (o.type === 'open' && keep.type !== 'open') out.push(`"${o.question}" is an open answer; the kept answer is not.`);
  }
  return out;
}

/**
 * Keeps one answer and folds the others into it: their questions become extra wordings (with their embeddings),
 * use counts add up, options are combined. The kept answer's text, type and flags stay.
 */
export function mergeAnswers(keep: Answer, others: Answer[], now: number): Answer {
  const seen = new Set([normalizeLabel(keep.question)]);
  const variants: NonNullable<Answer['variants']> = [];
  const add = (question: string, embedding: number[]) => {
    const k = normalizeLabel(question);
    if (seen.has(k)) return;
    seen.add(k);
    variants.push({ question, embedding });
  };
  for (const v of keep.variants ?? []) add(v.question, v.embedding);
  for (const o of others) {
    // Vectors from another model would not compare: leave them empty to be embedded again.
    const same = o.embeddingModel === keep.embeddingModel;
    add(o.question, same ? o.embedding : []);
    for (const v of o.variants ?? []) add(v.question, same ? v.embedding : []);
  }
  const options = [...new Set([...(keep.options ?? []), ...others.flatMap((o) => o.options ?? [])])];
  const all = [keep, ...others];
  return {
    ...keep,
    ...(variants.length ? { variants } : {}),
    ...(options.length ? { options } : {}),
    timesUsed: all.reduce((n, a) => n + a.timesUsed, 0),
    lastUsed: Math.max(...all.map((a) => a.lastUsed)),
    createdAt: Math.min(...all.map((a) => a.createdAt)),
    updatedAt: now,
  };
}

export function searchAnswers(answers: Answer[], query: string): Answer[] {
  const q = query.trim().toLowerCase();
  if (!q) return answers;
  return answers.filter((a) => [...questionTexts(a), a.answer, a.fieldType, a.sourceSite].some((t) => t.toLowerCase().includes(q)));
}
