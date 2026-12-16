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

/** Which fields go to the AI requests. Returns undefined when nothing needs them. */
export function planAiStep(
  fields: ScannedField[],
  decisions: FillDecision[],
  profile: Profile,
  opts: { jdSummary?: string; pastAnswers?: Map<string, Array<{ question: string; answer: string }>> } = {},
): AiPlan | undefined {
  const { jdSummary } = opts;
  const question = (f: ScannedField) => {
    const past = opts.pastAnswers?.get(f.fieldId);
    return { fieldId: f.fieldId, label: f.label, ...(f.maxLength ? { maxLength: f.maxLength } : {}), ...(past?.length ? { pastAnswers: past } : {}) };
  };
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
      ...(f.options?.length ? { options: f.options } : {}),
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
  /** The drafts request is still running: open questions say "Drafting…" instead of "write this yourself". */
  draftsPending?: boolean;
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

  const waiting = (id: string, note: string) => (opts.draftsPending && plan.draftIds.has(id) ? 'Drafting an answer…' : note);

  return decisions.map((d) => {
    const f = byId.get(d.fieldId);
    if (f && opts.draftsPending && plan.draftIds.has(d.fieldId) && !classified.has(d.fieldId)) {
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

// ---------- Running the two requests (rule 5 as amended: one batched request per task per form) ----------

export interface AiRunners {
  classify: (input: ClassifyFieldsInput) => Promise<TaskResult<ClassifyFieldsOutput>>;
  drafts: (input: DraftOpenAnswersInput) => Promise<TaskResult<DraftOpenAnswersOutput>>;
}

export interface AiStepFinal {
  decisions: FillDecision[];
  company?: string;
  role?: string;
  notes: string[];
}

export interface AiStepFirst {
  /** Rules + bank + classification: fill these now. */
  decisions: FillDecision[];
  notes: string[];
  /** Present while drafts are still running; resolves to the final decisions (classification + drafts). */
  drafts?: Promise<AiStepFinal>;
}

/**
 * Starts classify and drafts together and returns as soon as classification is done (or failed).
 * A slow or failed drafts request never holds back classified fields; its open questions end up "needs you".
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
  return runStep(fields, decisions, plan, profile, settings, withShortIds(fields, runners), restore);
}

/**
 * The AI sees f1, f2… instead of page ids: long ids such as "top|#edu-desc-e3799e70-…" are easily mistyped or
 * skipped by a model. Real ids are put back in the answers.
 */
function withShortIds(fields: ScannedField[], runners: AiRunners): AiRunners {
  const short = new Map(fields.map((f, i) => [f.fieldId, `f${i + 1}`]));
  const real = new Map([...short].map(([id, s]) => [s, id]));
  const hide = <T extends { fieldId: string }>(x: T): T => ({ ...x, fieldId: short.get(x.fieldId) ?? x.fieldId });
  const show = <T extends { fieldId: string }>(x: T): T => ({ ...x, fieldId: real.get(x.fieldId) ?? x.fieldId });
  return {
    classify: async (input) => {
      const res = await runners.classify({ ...input, fields: input.fields.map(hide) });
      return res.ok ? { ...res, output: { ...res.output, fields: res.output.fields.map(show) } } : res;
    },
    drafts: async (input) => {
      const res = await runners.drafts({ ...input, questions: input.questions.map(hide) });
      return res.ok ? { ...res, output: { ...res.output, drafts: res.output.drafts.map(show) } } : res;
    },
  };
}

async function runStep(
  fields: ScannedField[],
  decisions: FillDecision[],
  plan: AiPlan,
  profile: Profile,
  settings: Pick<Settings, 'provider' | 'llmConfidenceThreshold'>,
  runners: AiRunners,
  restore: (text: string) => string,
): Promise<AiStepFirst> {
  const threshold = settings.llmConfidenceThreshold;
  const draftsRun = plan.drafts ? runners.drafts(plan.drafts) : undefined;
  const classifyRes = plan.classify ? await runners.classify(plan.classify) : undefined;
  const classified = classifyRes?.ok ? classifyRes.output.fields : [];
  const notes: string[] = [];
  if (classifyRes && !classifyRes.ok) notes.push(classifyRes.reason === 'busy' ? busyMessage(settings, decisions) : classifyRes.error);

  const first = applyAiResult(fields, decisions, plan, { fields: classified, drafts: [] }, profile, {
    threshold,
    restore,
    draftsPending: !!draftsRun,
  });
  if (!draftsRun) return { decisions: first, notes };

  const drafts = draftsRun
    .catch((e: unknown): TaskResult<DraftOpenAnswersOutput> => ({ ok: false, error: e instanceof Error ? e.message : String(e), reason: 'provider' }))
    .then((res): AiStepFinal => {
      const out = res.ok ? res.output : { drafts: [] };
      const company = ('company' in out && out.company) || undefined;
      const role = ('role' in out && out.role) || undefined;
      const final = applyAiResult(fields, decisions, plan, { fields: classified, drafts: out.drafts, company, role }, profile, {
        threshold,
        restore: res.ok ? res.restore : restore,
      });
      const draftNote = res.ok ? [] : [res.reason === 'busy' ? busyMessage(settings, final) : res.error];
      return { decisions: final, ...(company ? { company } : {}), ...(role ? { role } : {}), notes: [...notes, ...draftNote] };
    });
  return { decisions: first, notes, drafts };
}
