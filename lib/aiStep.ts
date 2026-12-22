// Matching step 4 (section 8.2): plan the single batched AI call from what rules left unresolved, and
// apply its answer deterministically. The AI only names a field type, picks an existing option, or drafts
// text; values for known types always come from the profile.
import { FIELD_TYPE_SPECS, LLM_CLASSIFIABLE_FIELD_TYPES, resolveFromProfile, type FieldType } from './fieldTypes';
import { formatValue } from './formatter';
import { countDecisions, type FillDecision } from './matcher';
import { PROVIDER_LABELS } from './constants';
import type { ClassifyFieldsInput, ClassifyFieldsOutput } from './prompts/classify_fields';
import type { DraftOpenAnswersInput, DraftOpenAnswersOutput } from './prompts/draft_open_answers';
import type { TaskResult } from './llm';
import type { Profile, ScannedField, Settings } from './types';

const CHOICE_KINDS = new Set(['select', 'radio', 'combobox']);
const TEXT_KINDS = new Set(['text', 'textarea']);
const QUESTION_LIKE = /\?\s*$|^\s*(why|what|how|describe|tell|explain|share|briefly|write|any\s+(message|comments?))/i;
const MAX_FACTS = 25;

const isTodo = (s: string | undefined) => !s || /\bTODO\b/.test(s);

/** Month (1–12) after which a degree ending this year counts as completed (Indian courses end by May–July). */
const COURSE_END_MONTH = 7;

/**
 * Degree status in plain words. A course whose final year is over is "completed", even if the certificate has not
 * arrived; only a later end year (or this year before July) is "final-year / graduating".
 */
export function degreeFact(e: Profile['education'][number], now: Date = new Date()): string {
  const name = `${e.degree}${e.branch ? ` in ${e.branch}` : ''}`;
  const year = now.getFullYear();
  const done = e.endYear < year || (e.endYear === year && now.getMonth() + 1 >= COURSE_END_MONTH);
  return done ? `Completed ${name} in ${e.endYear}` : `${name} student, graduating in ${e.endYear}`;
}

/** Non-identity profile facts for drafts: education summary, skills, experience and project lines (rule 4: no identity). */
export function profileFacts(p: Profile, now: Date = new Date()): string[] {
  const facts: string[] = [];
  const ug = p.education.find((e) => e.level === 'pg') ?? p.education.find((e) => e.level === 'ug');
  if (ug?.degree) facts.push(degreeFact(ug, now));
  for (const s of Object.values(p.summaryByTrack ?? {})) if (!isTodo(s)) facts.push(s);
  const skills = p.skills.map((s) => s.name).filter((n) => !isTodo(n));
  if (skills.length) facts.push(`Skills: ${skills.join(', ')}`);
  for (const x of p.experience) {
    facts.push(`${x.title} at ${x.company} (${x.start} to ${x.end ?? 'present'}${x.mode ? `, ${x.mode}` : ''})`);
    for (const b of x.bullets) if (!isTodo(b.text)) facts.push(b.text);
  }
  for (const pr of p.projects) {
    const tech = pr.tech.filter((t) => !isTodo(t));
    facts.push(`Project ${pr.name}${tech.length ? ` (${tech.join(', ')})` : ''}`);
    for (const b of pr.bullets) if (!isTodo(b.text)) facts.push(b.text);
  }
  for (const c of p.certifications ?? []) facts.push(`Certification: ${c.name}${c.issuer ? ` (${c.issuer})` : ''}`);
  return facts.filter((f) => !isTodo(f)).slice(0, MAX_FACTS);
}

/**
 * The AI step for one form: two batched requests sent in parallel (rule 5 as amended, see Decisions log):
 * `classify` for every unresolved field and `drafts` for every open question. Either may be absent.
 */
export interface AiPlan {
  classify?: ClassifyFieldsInput;
  drafts?: DraftOpenAnswersInput;
  classifyIds: Set<string>;
  draftIds: Set<string>;
}

/** What came back so far. Missing parts (not asked, failed, or still running) are empty arrays. */
export interface AiOutput {
  company?: string;
  role?: string;
  fields: ClassifyFieldsOutput['fields'];
  drafts: DraftOpenAnswersOutput['drafts'];
}

function isOpen(type: FieldType | undefined): boolean {
  return !!type && FIELD_TYPE_SPECS[type].group === 'open';
}

type DraftQuestion = DraftOpenAnswersInput['questions'][number];

export function draftQuestionFor(f: ScannedField, past?: Array<{ question: string; answer: string }>): DraftQuestion {
  return { fieldId: f.fieldId, label: f.label, ...(f.maxLength ? { maxLength: f.maxLength } : {}), ...(past?.length ? { pastAnswers: past } : {}) };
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

/** Which fields go to the AI requests. Returns undefined when nothing needs them. */
export function planAiStep(
  fields: ScannedField[],
  decisions: FillDecision[],
  profile: Profile,
  opts: { jdSummary?: string; pastAnswers?: Map<string, Array<{ question: string; answer: string }>> } = {},
): AiPlan | undefined {
  const { jdSummary } = opts;
  const question = (f: ScannedField) => draftQuestionFor(f, opts.pastAnswers?.get(f.fieldId));
  const byId = new Map(fields.map((f) => [f.fieldId, f]));
  const classify: ClassifyFieldsInput['fields'] = [];
  const questions: DraftOpenAnswersInput['questions'] = [];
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
  return {
    ...(classify.length ? { classify: { fields: classify, allowedTypes: LLM_CLASSIFIABLE_FIELD_TYPES } } : {}),
    // No open questions → no drafts request at all.
    ...(questions.length ? { drafts: { questions, facts: profileFacts(profile), ...(jdSummary ? { jdSummary } : {}) } } : {}),
    classifyIds: new Set(classify.map((c) => c.fieldId)),
    draftIds: new Set(questions.map((q) => q.fieldId)),
  };
}

const pct = (c: number) => c.toFixed(2);

function fillPlaceholders(text: string, company?: string, role?: string): string {
  return text.replaceAll('{COMPANY}', company?.trim() || 'your organisation').replaceAll('{ROLE}', role?.trim() || 'this role');
}

export interface ApplyAiOptions {
  threshold: number;
  restore: (text: string) => string;
  /** Questions whose draft is still being written: they say "Drafting…" instead of "write this yourself". */
  pendingDrafts?: ReadonlySet<string>;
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

  const pending = (id: string) => !!opts.pendingDrafts?.has(id) && plan.draftIds.has(id);
  const waiting = (id: string, note: string) => (pending(id) ? 'Drafting an answer…' : note);

  return decisions.map((d) => {
    const f = byId.get(d.fieldId);
    if (f && pending(d.fieldId) && !classified.has(d.fieldId)) {
      return { ...d, note: 'Drafting an answer…' };
    }
    if (!f || (!classified.has(d.fieldId) && !drafts.has(d.fieldId))) return d;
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
        note: `AI draft (${pct(draft.confidence)}) — review before submitting`,
      };
    };

    // Open questions: use the draft if the AI wrote one.
    if (isOpen(type) || !c) {
      return useDraft() ?? { ...d, fieldType: type, note: waiting(d.fieldId, 'Open question — write this yourself') };
    }
    if (type === 'unknown') {
      return (
        useDraft() ?? {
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
          note: `AI ${pct(c.confidence)}: ${type} → from your profile${formatted.suggestion ? ` (${formatted.suggestion})` : ''}`,
        };
      }
    }
    if (c.option != null && CHOICE_KINDS.has(f.kind) && (f.options ?? []).includes(c.option)) {
      return {
        ...d,
        fieldType: type,
        status: confident ? 'filled' : 'suggested',
        value: c.option,
        source: 'ai',
        confidence: c.confidence,
        note: `AI ${pct(c.confidence)}: picked "${c.option}"`,
      };
    }
    // A known type with no profile value (salary, how you heard…): only the user knows, so no draft is used.
    return { ...d, fieldType: type, confidence: c.confidence, note: `AI ${pct(c.confidence)}: ${type} — needs your answer` };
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
      .draft({ ...plan.drafts!, questions: [q] })
      .catch((e: unknown): TaskResult<DraftOpenAnswersOutput> => ({ ok: false, error: e instanceof Error ? e.message : String(e), reason: 'provider' }))
      .then((res) => [q.fieldId, res] as const),
  );

  const classifyRes = plan.classify ? await withShortIds(fields, runners.classify)(plan.classify) : undefined;
  const classified = classifyRes?.ok ? classifyRes.output.fields : [];
  const notes: string[] = [];
  if (classifyRes && !classifyRes.ok) notes.push(classifyRes.reason === 'busy' ? busyMessage(settings, decisions) : classifyRes.error);

  const snapshot = (): DraftSnapshot => {
    const ok = [...results.values()].flatMap((r) => (r.ok ? [r.output] : []));
    const company = ok.find((o) => o.company)?.company || undefined;
    const role = ok.find((o) => o.role)?.role || undefined;
    const pendingDrafts = new Set(questions.map((q) => q.fieldId).filter((id) => !results.has(id)));
    const merged = applyAiResult(fields, decisions, plan, { fields: classified, drafts: ok.flatMap((o) => o.drafts), company, role }, profile, {
      threshold,
      restore,
      pendingDrafts,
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
function withShortIds(fields: ScannedField[], classify: AiRunners['classify']): AiRunners['classify'] {
  const short = new Map(fields.map((f, i) => [f.fieldId, `f${i + 1}`]));
  const real = new Map([...short].map(([id, s]) => [s, id]));
  return async (input) => {
    const res = await classify({ ...input, fields: input.fields.map((x) => ({ ...x, fieldId: short.get(x.fieldId) ?? x.fieldId })) });
    return res.ok ? { ...res, output: { ...res.output, fields: res.output.fields.map((x) => ({ ...x, fieldId: real.get(x.fieldId) ?? x.fieldId })) } } : res;
  };
}
