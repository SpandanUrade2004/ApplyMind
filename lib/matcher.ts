// Matching (section 8.2): step 1 (rules from profile) and step 5 (needs you). Step 4 (the batched AI call)
// lives in aiStep.ts; the answer bank (steps 2–3) arrives in week 4.
import { classifyField, countryOf, educationLevel, FIELD_TYPE_SPECS, resolveFromProfile, type FieldType } from './fieldTypes';
import { cgpaToPercentage, formatValue, percentageToCgpa } from './formatter';
import type { Profile, ScannedField } from './types';
import { infer } from './infer';
import { answerYesNo } from './yesNo';

export type FillStatus = 'filled' | 'suggested' | 'needs_you' | 'skipped';
export type FillSource = 'profile' | 'ai' | 'bank' | 'none';

export interface FillDecision {
  fieldId: string;
  label: string;
  fieldType?: FieldType;
  status: FillStatus;
  /** Value to put in the control (already formatted). Present for filled / suggested; for skipped, what was already there. */
  value?: string;
  source: FillSource;
  /** 0–1, for AI (and later answer-bank) results. */
  confidence?: number;
  /** AI drafts: the profile facts the text relies on. */
  usedFacts?: string[];
  /** The profile's answer, when a list did not show it among its first options. Removed once the list has been searched. */
  wanted?: { value: string; /** Why it needs a look even when the list has it. */ check?: string };
  /** Plain-words reason shown in the tooltip and side panel. */
  note?: string;
}

/** A text answer in the user's own words: these get a character count, the facts used, and Try again / Shorter / Longer. */
export function isWritten(d: Pick<FillDecision, 'fieldType' | 'note' | 'usedFacts'> & { kind?: string }): boolean {
  if (d.kind !== 'text' && d.kind !== 'textarea') return false;
  const spec = d.fieldType && FIELD_TYPE_SPECS[d.fieldType];
  if (spec?.identity) return false;
  return spec?.group === 'open' || !!d.usedFacts?.length || /^AI draft/.test(d.note ?? '');
}

export interface MatchOptions {
  /** Field ids the user disabled on this site. */
  disabledFieldIds?: ReadonlySet<string>;
  /** File name of the resume exported for this job, named in the note on resume upload fields. */
  resumeFile?: string;
}

const SKIP_IF_FILLED_KINDS = new Set(['text', 'email', 'tel', 'number', 'date', 'textarea', 'select', 'combobox', 'radio']);

/** Score conversion when the profile has the other unit (always a suggestion). */
function convertedScore(type: FieldType, profile: Profile, label: string): { value: string; note: string } | undefined {
  const level = educationLevel(label);
  const ug = profile.education.find((e) => e.level === level);
  if (!ug || (level !== 'ug' && level !== 'pg')) return undefined;
  if (type === 'ug_percentage' && ug.score.kind === 'cgpa') {
    return { value: String(cgpaToPercentage(ug.score.value, ug.score.outOf)), note: 'Converted from CGPA × 9.5 — check your university formula' };
  }
  if (type === 'ug_cgpa' && ug.score.kind === 'percentage') {
    return { value: String(percentageToCgpa(ug.score.value)), note: 'Converted from percentage ÷ 9.5 — check' };
  }
  return undefined;
}

const hasValue = (s: string | undefined) => !!s?.trim() && !/^todo$/i.test(s.trim());

/** Lists long enough to have a search. */
const SEARCHED_LISTS: ReadonlySet<FieldType> = new Set(['country', 'citizenship', 'phone_country_code', 'city', 'state', 'current_location', 'college', 'degree', 'branch']);

export function matchField(field: ScannedField, profile: Profile, opts: MatchOptions = {}): FillDecision {
  const base = { fieldId: field.fieldId, label: field.label, source: 'none' as const };

  if (opts.disabledFieldIds?.has(field.fieldId)) return { ...base, status: 'skipped', note: 'Disabled on this site' };

  const type = classifyField(field);
  const withType = type ? { ...base, fieldType: type } : base;

  if (field.kind === 'file') {
    return {
      ...withType,
      status: 'needs_you',
      note:
        type === 'resume_upload' || !type
          ? opts.resumeFile
            ? `Upload your resume here yourself: ${opts.resumeFile}`
            : 'Upload your resume here yourself'
          : 'Upload this file yourself',
    };
  }
  if (type === 'consent_checkbox') return { ...withType, status: 'needs_you', note: 'Read and tick this yourself if you agree' };

  // Phone widgets start with the dial code ("+91"): that is not an answer yet.
  const onlyDialCode = type === 'phone' && /^\+?\d{1,3}$/.test(field.currentValue.replace(/\s/g, ''));
  if (SKIP_IF_FILLED_KINDS.has(field.kind) && field.currentValue.trim() !== '' && !onlyDialCode) {
    return { ...withType, status: 'skipped', value: field.currentValue.trim(), note: 'Already has a value' };
  }

  if (!type) {
    const own = infer(field, profile);
    if (own) return { ...withType, status: 'suggested', value: own.value, source: 'profile', note: `From your profile: ${own.why}. Check it` };
  }
  if (!type) return { ...withType, status: 'needs_you', note: 'Not recognised by rules yet' };

  const spec = FIELD_TYPE_SPECS[type];
  if (spec.group === 'open') return { ...withType, status: 'needs_you', note: 'Open question — write or review this yourself' };

  if (type === 'yes_no_generic') {
    const answer = answerYesNo(field.label, profile);
    const pick = answer && formatValue(type, answer.value, field);
    if (answer && pick?.ok) return { ...withType, status: 'suggested', value: pick.value, source: 'profile', note: `From your profile: ${answer.why}. Check it` };
  }

  let value = resolveFromProfile(type, profile, field);
  let conversionNote: string | undefined;
  if (value === undefined) {
    const conv = convertedScore(type, profile, field.label);
    if (conv) {
      value = conv.value;
      conversionNote = conv.note;
    }
  }
  if (value === undefined) return { ...withType, status: 'needs_you', note: 'No value in your profile for this' };

  // Living in a country does not prove its citizenship: likely, but the user confirms it (or fills it in the profile once).
  const check = type === 'citizenship' && !hasValue(profile.identity.nationality) ? `From your country (${countryOf(profile)}). Check it` : undefined;
  const formatted = formatValue(type, value, field);
  if (!formatted.ok) {
    // A long list may show only its first options until something is typed: the content script searches it for this.
    const wanted = field.kind === 'combobox' && SEARCHED_LISTS.has(type) ? { wanted: { value, ...(check ? { check } : {}) } } : {};
    return { ...withType, status: 'needs_you', note: formatted.reason, ...wanted };
  }

  const note = conversionNote ?? formatted.suggestion ?? check;
  return {
    ...withType,
    status: note ? 'suggested' : 'filled',
    value: formatted.value,
    source: 'profile',
    note: note ?? 'From your profile',
  };
}

export function matchByRules(fields: ScannedField[], profile: Profile, opts: MatchOptions = {}): FillDecision[] {
  return fields.map((f) => matchField(f, profile, opts));
}

export interface FillCounts {
  total: number;
  filled: number;
  suggested: number;
  needsYou: number;
  skipped: number;
}

export function countDecisions(ds: Array<Pick<FillDecision, 'status'>>): FillCounts {
  return {
    total: ds.length,
    filled: ds.filter((d) => d.status === 'filled').length,
    suggested: ds.filter((d) => d.status === 'suggested').length,
    needsYou: ds.filter((d) => d.status === 'needs_you').length,
    skipped: ds.filter((d) => d.status === 'skipped').length,
  };
}

export function summarizeCounts(c: FillCounts): string {
  if (!c.total) return 'No form fields found on this page.';
  const parts = [`${c.filled} filled`];
  if (c.suggested) parts.push(`${c.suggested} to check`);
  if (c.needsYou) parts.push(`${c.needsYou} need you`);
  if (c.skipped) parts.push(`${c.skipped} left as is`);
  return parts.join(' · ');
}
