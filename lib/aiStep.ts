// Matching step 4 (section 8.2): plan the single batched AI call from what rules left unresolved, and
// apply its answer deterministically. The AI only names a field type, picks an existing option, or drafts
// text; values for known types always come from the profile.
import { fieldTypeLabel } from './labels';
import { asksForWriting, FIELD_TYPE_SPECS, LLM_CLASSIFIABLE_FIELD_TYPES, resolveFromProfile, type FieldType } from './fieldTypes';
import { formatValue } from './formatter';
import { countDecisions, type FillDecision } from './matcher';
import { PROVIDER_LABELS } from './constants';
import type { ClassifyFieldsInput, ClassifyFieldsOutput } from './prompts/classify_fields';
import type { AnswerFromFactsInput, AnswerFromFactsOutput } from './prompts/answer_from_facts';
import type { DraftOpenAnswersInput, DraftOpenAnswersOutput } from './prompts/draft_open_answers';
import type { TaskResult } from './llm';
import type { Profile, ScannedField, Settings } from './types';
import { answerableFromFacts, isPersonal } from './infer';
import { factsForAnswers, factsForQuestion, type DraftContext } from './draftFacts';
import { profileTerms } from './validator';

const CHOICE_KINDS = new Set(['select', 'radio', 'combobox']);
const TEXT_KINDS = new Set(['text', 'textarea']);
const QUESTION_LIKE = /\?\s*$|^\s*(why|what|how|describe|tell|explain|share|briefly|write|any\s+(message|comments?))/i;

/**
 * The AI step for one form: two batched requests sent in parallel (rule 5 as amended, see Decisions log):
 * `classify` for every unresolved field and `drafts` for every open question. Either may be absent.
 */
export interface AiPlan {
  classify?: ClassifyFieldsInput;
  /** One request per question: `draftInputFor` adds the facts that fit it. */
  drafts?: { questions: DraftQuestion[]; context: DraftContext };
  /** Short and multiple-choice questions the AI may answer from the profile's facts. */
  answers?: AnswerFromFactsInput;
  classifyIds: Set<string>;
  draftIds: Set<string>;
}

/** What came back so far. Missing parts (not asked, failed, or still running) are empty arrays. */
export interface AiOutput {
  company?: string;
  role?: string;
  fields: ClassifyFieldsOutput['fields'];
  drafts: DraftOpenAnswersOutput['drafts'];
  answers?: AnswerFromFactsOutput['answers'];
}

function isOpen(type: FieldType | undefined): boolean {
  return !!type && FIELD_TYPE_SPECS[type].group === 'open';
}

type DraftQuestion = DraftOpenAnswersInput['questions'][number];

export function draftQuestionFor(f: ScannedField, past?: Array<{ question: string; answer: string }>): DraftQuestion {
  return { fieldId: f.fieldId, label: f.label, ...(f.maxLength ? { maxLength: f.maxLength } : {}), ...(past?.length ? { pastAnswers: past } : {}) };
}

/** The request for one question: only the facts relevant to it, plus what the honesty check needs (never sent). */
export function draftInputFor(q: DraftQuestion, profile: Profile, context: DraftContext): DraftOpenAnswersInput {
  return {
    questions: [q],
    facts: factsForQuestion(profile, q.label, context),
    ...(context.jdSummary ? { jdSummary: context.jdSummary } : {}),
    backed: profileTerms(profile).map((t) => t.said),
  };
}

/** Open questions the rules already recognised: these can be drafted before the bank and classification run. */
export function knownOpenQuestions(fields: ScannedField[], decisions: FillDecision[]): ScannedField[] {
  const byId = new Map(decisions.map((d) => [d.fieldId, d]));
  return fields.filter((f) => {
    const d = byId.get(f.fieldId);
    return !!d && d.status === 'needs_you' && isOpen(d.fieldType) && TEXT_KINDS.has(f.kind) && !f.currentValue.trim() && !!f.label.trim();
  });
}

const AI_MAX_OPTIONS = 60;
/** What the facts may answer. Not salary, dates, places, relocation or "how did you hear": those are the user's to say. */
const FACT_TYPES: ReadonlySet<FieldType> = new Set(['unknown', 'yes_no_generic', 'skills', 'languages', 'degree', 'branch', 'total_experience', 'current_company', 'current_title', 'work_mode']);

/** Which fields go to the AI requests. Returns undefined when nothing needs them. */
export function planAiStep(
  fields: ScannedField[],
  decisions: FillDecision[],
  profile: Profile,
  opts: DraftContext & { pastAnswers?: Map<string, Array<{ question: string; answer: string }>> } = {},
): AiPlan | undefined {
  const { jdSummary, track } = opts;
  const question = (f: ScannedField) => draftQuestionFor(f, opts.pastAnswers?.get(f.fieldId));
  const byId = new Map(fields.map((f) => [f.fieldId, f]));
  const classify: ClassifyFieldsInput['fields'] = [];
  const questions: DraftQuestion[] = [];
  for (const d of decisions) {
    const f = byId.get(d.fieldId);
    if (!f || d.status !== 'needs_you' || f.kind === 'file' || f.currentValue.trim()) continue;
    if (d.fieldType === 'consent_checkbox' || (d.fieldType && FIELD_TYPE_SPECS[d.fieldType].identity)) continue;
    if (!f.label.trim()) continue;

    if (isOpen(d.fieldType)) {
      if (TEXT_KINDS.has(f.kind)) questions.push(question(f));
      continue;
    }
    const unresolved = !d.fieldType || d.fieldType === 'unknown' || d.fieldType === 'yes_no_generic';
    if (!unresolved) continue; // known type, just no profile value: the AI cannot help
    classify.push({
      fieldId: f.fieldId,
      label: f.label,
      ...(f.helperText ? { helperText: f.helperText } : {}),
      kind: f.kind,
      // Long lists (countries, universities) say nothing the label does not, and slow the request down.
      ...(f.options?.length && f.options.length <= AI_MAX_OPTIONS ? { options: f.options } : {}),
    });
    // Unrecognised free-text questions may be open questions: draft them too; the classification decides
    // whether the draft is used.
    if (TEXT_KINDS.has(f.kind) && (f.kind === 'textarea' || QUESTION_LIKE.test(f.label))) {
      questions.push(question(f));
    }
  }
  if (!classify.length && !questions.length) return undefined;
  const drafted = new Set(questions.map((q) => q.fieldId));
  const short = classify.filter((c) => !drafted.has(c.fieldId) && answerableFromFacts(c) && (CHOICE_KINDS.has(c.kind) ? !!c.options?.length : c.kind === 'text'));
  return {
    ...(short.length
      ? {
          answers: {
            questions: short.map(({ fieldId, label, helperText, options }) => {
              const max = byId.get(fieldId)?.maxLength;
              return { fieldId, label, ...(helperText ? { helperText } : {}), ...(options ? { options } : {}), ...(max ? { maxLength: max } : {}) };
            }),
            facts: factsForAnswers(profile, short.map((c) => c.label)),
            backed: profileTerms(profile).map((t) => t.said),
          },
        }
      : {}),
    ...(classify.length ? { classify: { fields: classify, allowedTypes: LLM_CLASSIFIABLE_FIELD_TYPES } } : {}),
    // No open questions → no drafts request at all.
    ...(questions.length ? { drafts: { questions, context: { ...(jdSummary ? { jdSummary } : {}), ...(track ? { track } : {}) } } } : {}),
    classifyIds: new Set(classify.map((c) => c.fieldId)),
    draftIds: new Set(questions.map((q) => q.fieldId)),
  };
}

const pct = (c: number) => c.toFixed(2);

export function fillPlaceholders(text: string, company?: string, role?: string): string {
  return text.replaceAll('{COMPANY}', company?.trim() || 'your organisation').replaceAll('{ROLE}', role?.trim() || 'this role');
}

export interface ApplyAiOptions {
  threshold: number;
  restore: (text: string) => string;
  /** Questions whose draft is still being written: they say "Drafting…" instead of "write this yourself". */
  pendingDrafts?: ReadonlySet<string>;
  /** Questions whose draft did not pass the checks, with the reason. */
  refusedDrafts?: ReadonlyMap<string, string>;
}

/** Merges the AI answer into the rule decisions. Drafts are always yellow suggestions (the user reviews them). */
export function applyAiResult(
  fields: ScannedField[],
  decisions: FillDecision[],
  plan: AiPlan,
  out: AiOutput,
  profile: Profile,
  opts: ApplyAiOptions,
): FillDecision[] {
  const byId = new Map(fields.map((f) => [f.fieldId, f]));
  const classified = new Map(out.fields.filter((c) => plan.classifyIds.has(c.fieldId)).map((c) => [c.fieldId, c]));
  const drafts = new Map(out.drafts.filter((d) => plan.draftIds.has(d.fieldId)).map((d) => [d.fieldId, d]));

  const answers = new Map((out.answers ?? []).filter((a) => a.answer?.trim()).map((a) => [a.fieldId, a]));

  /** Types the profile has no field for, or whose value did not fit the form: the facts may still settle them. */
  const fromFacts = (d: FillDecision, type: FieldType | undefined): FillDecision | undefined => {
    const a = answers.get(d.fieldId);
    if (!a || (type && !FACT_TYPES.has(type))) return undefined;
    return {
      ...d,
      ...(type ? { fieldType: type } : {}),
      status: 'suggested',
      value: opts.restore(a.answer!.trim()),
      source: 'ai',
      confidence: a.confidence,
      ...(a.fact ? { usedFacts: [opts.restore(a.fact)] } : {}),
      note: `AI ${pct(a.confidence)}, because your profile says “${opts.restore(a.fact ?? '')}”. Check it`,
    };
  };

  const pending = (id: string) => !!opts.pendingDrafts?.has(id) && plan.draftIds.has(id);
  const waiting = (id: string, note: string) => {
    if (pending(id)) return 'Drafting an answer…';
    const why = opts.refusedDrafts?.get(id);
    return why ? `AI draft not used: ${why}. Write this yourself.` : note;
  };

  return decisions.map((d) => {
    const f = byId.get(d.fieldId);
    if (f && pending(d.fieldId) && !classified.has(d.fieldId)) {
      return { ...d, note: 'Drafting an answer…' };
    }
    if (f && opts.refusedDrafts?.has(d.fieldId) && !classified.has(d.fieldId)) return { ...d, note: waiting(d.fieldId, '') };
    if (f && !classified.has(d.fieldId) && !drafts.has(d.fieldId)) return fromFacts(d, d.fieldType) ?? d;
    if (!f) return d;
    const c = classified.get(d.fieldId);
    const type = (c?.fieldType as FieldType | undefined) ?? d.fieldType;
    const draft = drafts.get(d.fieldId);

    const useDraft = (): FillDecision | undefined => {
      if (!draft || !draft.text.trim() || draft.confidence <= 0 || !TEXT_KINDS.has(f.kind)) return undefined;
      const text = fillPlaceholders(opts.restore(draft.text.trim()), out.company, out.role);
      if (f.maxLength && text.length > f.maxLength) return undefined;
      return {
        ...d,
        fieldType: type && type !== 'unknown' ? type : (d.fieldType ?? 'other_open'),
        status: 'suggested',
        value: text,
        source: 'ai',
        confidence: draft.confidence,
        ...(draft.usedFacts.length ? { usedFacts: draft.usedFacts.map(opts.restore) } : {}),
        note: `AI draft (${pct(draft.confidence)}) — review before submitting`,
      };
    };

    // Open questions: use the draft if the AI wrote one.
    // A question that wants prose gets the draft even if the AI saw a fact type in it ("What skills do you want to learn?").
    if (isOpen(type) || !c || (asksForWriting(f) && draft && draft.confidence > 0 && draft.text.trim())) {
      return useDraft() ?? { ...d, fieldType: type, note: waiting(d.fieldId, 'Open question — write this yourself') };
    }
    if (type === 'unknown') {
      return (
        useDraft() ??
        fromFacts(d, 'unknown') ?? {
          ...d,
          fieldType: 'unknown',
          confidence: c.confidence,
          note: waiting(d.fieldId, `AI could not tell what this asks (${pct(c.confidence)})`),
        }
      );
    }

    const confident = c.confidence >= opts.threshold;
    const profileValue = type ? resolveFromProfile(type, profile, f) : undefined;
    if (type && profileValue !== undefined) {
      const formatted = formatValue(type, profileValue, f);
      if (formatted.ok) {
        return {
          ...d,
          fieldType: type,
          status: confident && !formatted.suggestion ? 'filled' : 'suggested',
          value: formatted.value,
          source: 'ai',
          confidence: c.confidence,
          note: `AI ${pct(c.confidence)}: ${fieldTypeLabel(type)} → from your profile${formatted.suggestion ? ` (${formatted.suggestion})` : ''}`,
        };
      }
    }
    const reasoned = fromFacts(d, type);
    if (reasoned) return reasoned;
    // …and it is no guess at all for health, legal or other personal questions: those stay with the user.
    if (c.option != null && !(type === 'yes_no_generic' && isPersonal(f)) && CHOICE_KINDS.has(f.kind) && (f.options ?? []).includes(c.option)) {
      return {
        ...d,
        fieldType: type,
        // The classifier sees no facts about the user, so its yes or no is only a guess at what most people pick.
        status: confident && type !== 'yes_no_generic' ? 'filled' : 'suggested',
        value: c.option,
        source: 'ai',
        confidence: c.confidence,
        note: `AI ${pct(c.confidence)}: picked "${c.option}"`,
      };
    }
    // A known type with no profile value (salary, how you heard…): only the user knows, so no draft is used.
    return { ...d, fieldType: type, confidence: c.confidence, note: `AI ${pct(c.confidence)}: ${fieldTypeLabel(type ?? 'unknown')} — needs your answer` };
  });
}

/** "Gemini is busy right now — filled 9 of 12 fields, 3 need you." Counts what rules and the answer bank filled. */
export function busyMessage(settings: Pick<Settings, 'provider'>, decisions: FillDecision[]): string {
  const c = countDecisions(decisions);
  const fillable = c.total - c.skipped;
  return `${PROVIDER_LABELS[settings.provider]} is busy right now — filled ${c.filled + c.suggested} of ${fillable} fields, ${c.needsYou} need you.`;
}

// ---------- Running the AI requests ----------
// Classification: one batched request per form (rule 5). Drafts: one request per open question, in parallel
// (Decisions log 2026-12-19), so a slow or failed question never holds back the others.

export interface AiRunners {
  classify: (input: ClassifyFieldsInput) => Promise<TaskResult<ClassifyFieldsOutput>>;
  /** Short questions in one request; a failure only leaves them to the user. */
  answer?: (input: AnswerFromFactsInput) => Promise<TaskResult<AnswerFromFactsOutput>>;
  /** Drafts ONE question (`input.questions` has one entry). Real field ids in and out. */
  draft: (input: DraftOpenAnswersInput) => Promise<TaskResult<DraftOpenAnswersOutput>>;
}

export interface AiStepFinal {
  decisions: FillDecision[];
  company?: string;
  role?: string;
  notes: string[];
}

export interface DraftSnapshot extends AiStepFinal {
  /** Questions finished (drafted or failed). */
  settled: number;
  done: boolean;
}

/** Drafts as they arrive: `wait(seen)` resolves once more than `seen` questions are finished, or all are. */
export class DraftProgress {
  private waiters: Array<() => void> = [];
  private current: DraftSnapshot;

  constructor(initial: DraftSnapshot) {
    this.current = initial;
  }

  update(next: DraftSnapshot): void {
    this.current = next;
    for (const w of this.waiters.splice(0)) w();
  }

  snapshot(): DraftSnapshot {
    return this.current;
  }

  async wait(seen: number): Promise<DraftSnapshot> {
    while (!this.current.done && this.current.settled <= seen) await new Promise<void>((r) => this.waiters.push(r));
    return this.current;
  }

  /** Resolves when every question is finished. */
  final(): Promise<DraftSnapshot> {
    return this.wait(Number.POSITIVE_INFINITY);
  }
}

export interface AiStepFirst {
  /** Rules + bank + classification: fill these now. */
  decisions: FillDecision[];
  notes: string[];
  /** Present when open questions are being drafted. */
  drafts?: DraftProgress;
}

/**
 * Starts every draft and the classification together and returns as soon as classification is done (or failed).
 * Drafts keep arriving through `drafts`; a failed question ends up "needs you" without touching the others.
 */
export async function runAiStep(
  fields: ScannedField[],
  decisions: FillDecision[],
  plan: AiPlan,
  profile: Profile,
  settings: Pick<Settings, 'provider' | 'llmConfidenceThreshold'>,
  runners: AiRunners,
  restore: (text: string) => string,
): Promise<AiStepFirst> {
  const threshold = settings.llmConfidenceThreshold;
  const questions = plan.drafts?.questions ?? [];
  const results = new Map<string, TaskResult<DraftOpenAnswersOutput>>();
  const draftRuns = questions.map((q) =>
    runners
      .draft(draftInputFor(q, profile, plan.drafts!.context))
      .catch((e: unknown): TaskResult<DraftOpenAnswersOutput> => ({ ok: false, error: e instanceof Error ? e.message : String(e), reason: 'provider' }))
      .then((res) => [q.fieldId, res] as const),
  );

  const ids = shortIds(fields);
  const answering = plan.answers && runners.answer ? runners.answer({ ...plan.answers, questions: ids.short(plan.answers.questions) }).catch(() => undefined) : undefined;
  const [classifyRes, answerRes] = await Promise.all([plan.classify ? withShortIds(ids, runners.classify)(plan.classify) : undefined, answering]);
  const answers = answerRes?.ok ? ids.real(answerRes.output.answers) : [];
  const classified = classifyRes?.ok ? classifyRes.output.fields : [];
  const notes: string[] = [];
  if (classifyRes && !classifyRes.ok) notes.push(classifyRes.reason === 'busy' ? busyMessage(settings, decisions) : classifyRes.error);

  const snapshot = (): DraftSnapshot => {
    const ok = [...results.values()].flatMap((r) => (r.ok ? [r.output] : []));
    const company = ok.find((o) => o.company)?.company || undefined;
    const role = ok.find((o) => o.role)?.role || undefined;
    const pendingDrafts = new Set(questions.map((q) => q.fieldId).filter((id) => !results.has(id)));
    const merged = applyAiResult(fields, decisions, plan, { fields: classified, drafts: ok.flatMap((o) => o.drafts), answers, company, role }, profile, {
      threshold,
      restore,
      pendingDrafts,
      refusedDrafts: new Map([...results].flatMap(([id, r]) => (!r.ok && r.detail ? [[id, r.detail] as const] : []))),
    });
    const failed = [...results.values()].flatMap((r) => (r.ok ? [] : [r]));
    const draftNotes = failed.some((r) => r.reason === 'busy') ? [busyMessage(settings, merged)] : [];
    for (const r of failed) if (r.reason !== 'busy' && !draftNotes.includes(r.error)) draftNotes.push(r.error);
    return {
      decisions: merged,
      ...(company ? { company } : {}),
      ...(role ? { role } : {}),
      notes: [...notes, ...draftNotes],
      settled: results.size,
      done: pendingDrafts.size === 0,
    };
  };

  const first = snapshot();
  if (!questions.length) return { decisions: first.decisions, notes };
  const progress = new DraftProgress(first);
  for (const run of draftRuns) {
    void run.then(([id, res]) => {
      results.set(id, res);
      progress.update(snapshot());
    });
  }
  return { decisions: first.decisions, notes, drafts: progress };
}

/**
 * The classifier sees f1, f2… instead of page ids: long ids such as "top|#edu-desc-e3799e70-…" are easily
 * mistyped or skipped by a model. Real ids are put back in the answer. (Drafts use their own short id.)
 */
function shortIds(fields: ScannedField[]) {
  const short = new Map(fields.map((f, i) => [f.fieldId, `f${i + 1}`]));
  const real = new Map([...short].map(([id, s]) => [s, id]));
  const swap = (map: Map<string, string>) => <T extends { fieldId: string }>(list: T[]) => list.map((x) => ({ ...x, fieldId: map.get(x.fieldId) ?? x.fieldId }));
  return { short: swap(short), real: swap(real) };
}

function withShortIds(ids: ReturnType<typeof shortIds>, classify: AiRunners['classify']): AiRunners['classify'] {
  return async (input) => {
    const res = await classify({ ...input, fields: ids.short(input.fields) });
    return res.ok ? { ...res, output: { ...res.output, fields: ids.real(res.output.fields) } } : res;
  };
}
