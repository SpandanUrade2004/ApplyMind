// Turning a captured form snapshot into answer-bank changes (section 8.5). Pure; unit-tested.
// Week 3 matches existing answers by normalized question + field type; week 4 adds embeddings and the
// guard-checked similarity (≥ 0.92) on top.
import { classifyField, FIELD_TYPE_SPECS, normalizeLabel, type FieldType } from './fieldTypes';
import type { FillSource } from './matcher';
import { removeCompany, type Redactor } from './redact';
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

export function planAnswerChanges(entries: CapturedField[], existing: Answer[], ctx: AnswerContext): AnswerChanges {
  const out: AnswerChanges = { create: [], update: [], skipped: [] };
  const byKey = new Map(existing.map((a) => [questionKey(a.question, a.fieldType), a]));
  const seen = new Set<string>();

  for (const e of [...entries].reverse()) {
    const value = e.value.trim();
    const type = typeFor(e);
    const skip = (reason: string) => out.skipped.push({ label: e.label, reason });
    if (!value) continue;
    if (e.kind === 'file') continue;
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

    const prev = byKey.get(key);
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
    out.create.push({
      id: newId(),
      question: e.label.trim(),
      fieldType: type,
      embedding: [], // computed by the local embedding model (week 4)
      embeddingModel: '',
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
    });
  }
  return out;
}
