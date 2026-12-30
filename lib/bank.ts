// Answer-bank matching (section 8.2 steps 2–3). Pure: label vectors come from the local model (lib/embed.ts).
// A bank answer fills a field only if its question is similar enough AND passes the deterministic guard.
// Open answers (draftOnly) never fill a field; they become context for an AI draft (rule 7).
import { EMBEDDING_MODEL } from './constants';
import { cosine } from './embedText';
import { FIELD_TYPE_SPECS, normalizeLabel, type FieldType } from './fieldTypes';
import { formatValue } from './formatter';
import { guardMatch } from './guard';
import type { FillDecision } from './matcher';
import type { Answer, ScannedField } from './types';

export interface BankThresholds {
  autoFill: number;
  suggest: number;
}

export interface PastAnswer {
  question: string;
  answer: string;
}

export interface BankResult {
  decisions: FillDecision[];
  /** Past open answers per field id (≤ 3, already redacted), used as draft context. */
  pastAnswers: Map<string, PastAnswer[]>;
  /** Bank answers used, for timesUsed / lastUsed. */
  usedAnswerIds: string[];
}

const MAX_PAST = 3;

const pct = (x: number) => x.toFixed(2);

export function usableAnswer(a: Answer): boolean {
  return a.embeddingModel === EMBEDDING_MODEL && a.embedding.length > 0 && (a.variants ?? []).every((v) => v.embedding.length > 0);
}

/** Every wording of an answer's question (merged answers have several). */
export function questionTexts(a: Answer): string[] {
  return [a.question, ...(a.variants ?? []).map((v) => v.question)];
}

/** Best similarity over all wordings, and the wording that scored it (the guard checks that one). */
export function bestScore(v: number[], a: Answer): { score: number; question: string } {
  let best = { score: cosine(v, a.embedding), question: a.question };
  for (const x of a.variants ?? []) {
    const s = cosine(v, x.embedding);
    if (s > best.score) best = { score: s, question: x.question };
  }
  return best;
}

/** Same words, ignoring case, punctuation and "(required)". C, C++ and C# stay different. */
export const wordingKey = (s: string) => normalizeLabel(s.replace(/\+/g, ' plus ').replace(/#/g, ' sharp '));

/** Without the matching model: only a question worded the same counts, as a full match. */
function sameWording(label: string, a: Answer): { score: number; question: string } {
  const question = questionTexts(a).find((q) => wordingKey(q) === wordingKey(label));
  return question === undefined ? { score: 0, question: a.question } : { score: 1, question };
}

/** Fields the bank may try: unresolved, empty, not identity, consent or file. */
export function bankCandidates(fields: ScannedField[], decisions: FillDecision[]): ScannedField[] {
  const byId = new Map(decisions.map((d) => [d.fieldId, d]));
  return fields.filter((f) => {
    const d = byId.get(f.fieldId);
    if (!d || d.status !== 'needs_you' || f.kind === 'file' || f.currentValue.trim() || !f.label.trim()) return false;
    if (d.fieldType === 'consent_checkbox') return false;
    return !(d.fieldType && FIELD_TYPE_SPECS[d.fieldType].identity);
  });
}

function compatible(formType: FieldType | undefined, a: Answer): boolean {
  if (!formType || formType === 'unknown' || formType === 'yes_no_generic') return true;
  return a.fieldType === formType || a.fieldType === 'unknown' || a.fieldType === 'yes_no_generic';
}

/** `vectors` undefined = the matching model could not load: saved answers are used only for questions worded the same. */
export function matchFromBank(
  fields: ScannedField[],
  decisions: FillDecision[],
  vectors: Map<string, number[]> | undefined,
  answers: Answer[],
  t: BankThresholds,
): BankResult {
  const fieldById = new Map(fields.map((f) => [f.fieldId, f]));
  const bank = vectors ? answers.filter(usableAnswer) : answers;
  const candidates = new Set(bankCandidates(fields, decisions).map((f) => f.fieldId));
  const pastAnswers = new Map<string, PastAnswer[]>();
  const used = new Set<string>();

  const out = decisions.map((d): FillDecision => {
    const f = fieldById.get(d.fieldId);
    const v = vectors?.get(d.fieldId);
    if (!f || (vectors ? !v : !candidates.has(d.fieldId))) return d;

    const scored = bank
      .filter((a) => compatible(d.fieldType, a))
      .map((a) => ({ a, ...(v ? bestScore(v, a) : sameWording(f.label, a)) }))
      .filter((x) => x.score >= t.suggest)
      .sort((x, y) => y.score - x.score);

    // Open answers: context for a new draft, never pasted.
    const open = scored.filter((x) => x.a.type === 'open' || x.a.draftOnly);
    if (open.length) {
      pastAnswers.set(
        d.fieldId,
        open.slice(0, MAX_PAST).map((x) => ({ question: x.question, answer: x.a.answer })),
      );
    }

    let rejected: string | undefined;
    for (const { a, score, question } of scored) {
      if (a.type === 'open' || a.draftOnly) continue;
      const g = guardMatch(f.label, question);
      if (!g.ok) {
        rejected ??= `Similar saved answer skipped: ${g.reason}`;
        continue;
      }
      const type: FieldType = d.fieldType && d.fieldType !== 'unknown' ? d.fieldType : a.fieldType;
      const formatted = formatValue(type, a.answer, f);
      if (!formatted.ok) {
        rejected ??= `Saved answer "${a.answer}" does not fit this field`;
        continue;
      }
      const auto = score >= t.autoFill && !a.needsConfirm && !formatted.suggestion;
      used.add(a.id);
      const why = a.needsConfirm && score >= t.autoFill ? ' — this answer can change over time, check it' : '';
      return {
        ...d,
        fieldType: type,
        status: auto ? 'filled' : 'suggested',
        value: formatted.value,
        source: 'bank',
        confidence: score,
        note: `answer bank ${v ? pct(score) : '(same question)'}: "${question}"${why}${formatted.suggestion ? ` (${formatted.suggestion})` : ''}`,
      };
    }
    return rejected ? { ...d, note: rejected } : d;
  });

  return { decisions: out, pastAnswers, usedAnswerIds: [...used] };
}
