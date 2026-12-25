// Turning a captured form snapshot into answer-bank changes (section 8.5). Pure; unit-tested.
// An existing answer is the same question if it has the same field type + normalized text, or (with embeddings)
// similarity ≥ 0.92 that also passes the matching guard. Otherwise a new answer is created.
import { EMBEDDING_MODEL, SAME_QUESTION_SIMILARITY } from './constants';
import { bestScore } from './bank';
import { classifyField, FIELD_TYPE_SPECS, normalizeLabel, type FieldType } from './fieldTypes';
import { guardMatch } from './guard';
import type { FillSource } from './matcher';
import { removeCompany, type Redactor } from './redact';
import { isNeverStored } from './secrets';
import type { Answer, AnswerType, FieldKind } from './types';
import { newId } from './utils';

/** One field as the content script saw it at flush time. */
export interface CapturedField {
  fieldId: string;
  label: string;
  kind: FieldKind;
  options?: string[];
  fieldType?: FieldType;
  value: string;
  /** What ApplyMind put there, if it filled the field. */
  autoValue?: string;
  source: FillSource;
  /** The user changed the value after (or without) Fill. */
  edited: boolean;
}

export interface AnswerContext {
  site: string;
  company?: string;
  redactor: Redactor;
  now: number;
  /** Question embeddings by fieldId (local model). Missing → match by text only; embed later. */
  vectors?: Map<string, number[]>;
}

export interface AnswerChanges {
  create: Answer[];
  update: Answer[];
  skipped: Array<{ label: string; reason: string }>;
}

const NEVER_STORE = new Set<FieldType>(['consent_checkbox', 'resume_upload', 'cover_letter_upload']);

function typeFor(e: CapturedField): FieldType {
  if (e.fieldType) return e.fieldType;
  const ruled = classifyField(e);
  if (ruled) return ruled;
  return e.kind === 'textarea' || e.value.length > 80 ? 'other_open' : 'unknown';
}

function answerTypeFor(type: FieldType, value: string, kind: FieldKind): AnswerType {
  const spec = FIELD_TYPE_SPECS[type];
  if (type === 'unknown') return kind === 'textarea' || value.length > 80 ? 'open' : 'semi_fixed';
  return spec.answerType;
}

export const questionKey = (label: string, type: FieldType) => `${type}::${normalizeLabel(label)}`;

export function planAnswerChanges(entries: CapturedField[], existingIn: Answer[], ctx: AnswerContext): AnswerChanges {
  let existing = existingIn;
  const out: AnswerChanges = { create: [], update: [], skipped: [] };
  const byKey = new Map(existing.map((a) => [questionKey(a.question, a.fieldType), a]));
  const seen = new Set<string>();

  for (const e of [...entries].reverse()) {
    const value = e.value.trim();
    const type = typeFor(e);
    const skip = (reason: string) => out.skipped.push({ label: e.label, reason });
    if (!value) continue;
    if (e.kind === 'file') continue;
    if (isNeverStored(e.label)) continue;
    if (NEVER_STORE.has(type)) continue;
    if (FIELD_TYPE_SPECS[type].identity) {
      skip('identity field (comes from your profile)');
      continue;
    }
    if (e.source === 'profile' && !e.edited) continue; // profile-derived and unchanged: already known
    if (!normalizeLabel(e.label)) {
      skip('no question text');
      continue;
    }
    const key = questionKey(e.label, type);
    if (seen.has(key)) continue;
    seen.add(key);

    const answerType = answerTypeFor(type, value, e.kind);
    let answer = value;
    if (answerType === 'open') {
      answer = removeCompany(ctx.redactor.redact(value), ctx.company);
    } else if (ctx.redactor.redact(value) !== value) {
      skip('contains personal details');
      continue;
    }

    const v = ctx.vectors?.get(e.fieldId);
    const prev = byKey.get(key) ?? (v ? nearestSame(e.label, type, v, existing) : undefined);
    if (prev) {
      const changed = !prev.locked && prev.answer !== answer;
      out.update.push({
        ...prev,
        ...(changed ? { answer, updatedAt: ctx.now } : {}),
        ...(e.options?.length ? { options: e.options } : {}),
        timesUsed: prev.timesUsed + 1,
        lastUsed: ctx.now,
      });
      continue;
    }
    const created: Answer = {
      id: newId(),
      question: e.label.trim(),
      fieldType: type,
      embedding: v ?? [], // empty → embedded later (re-embed on next match)
      embeddingModel: v ? EMBEDDING_MODEL : '',
      answer,
      type: answerType,
      locked: false,
      draftOnly: answerType === 'open',
      needsConfirm: FIELD_TYPE_SPECS[type].group === 'screening',
      ...(e.options?.length ? { options: e.options } : {}),
      timesUsed: 1,
      lastUsed: ctx.now,
      sourceSite: ctx.site,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    };
    out.create.push(created);
    if (v) existing = [...existing, created]; // later entries in the same flush can match it
  }
  return out;
}

/** An existing answer that asks the same thing: similar enough, same or compatible type, and guard-clean. */
function nearestSame(label: string, type: FieldType, v: number[], existing: Answer[]): Answer | undefined {
  let best: { a: Answer; s: number } | undefined;
  for (const a of existing) {
    if (a.embeddingModel !== EMBEDDING_MODEL || !a.embedding.length) continue;
    if (a.fieldType !== type && a.fieldType !== 'unknown' && type !== 'unknown') continue;
    const { score: s, question } = bestScore(v, a);
    if (s >= SAME_QUESTION_SIMILARITY && (!best || s > best.s) && guardMatch(label, question).ok) best = { a, s };
  }
  return best?.a;
}
