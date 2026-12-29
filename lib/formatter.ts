// Fits a profile value to its control (section 8.3). Pure functions; unit-tested.
import { isCountryWord, knownCountry, matchCountry } from './countries';
import type { FieldType } from './fieldTypes';
import type { ScannedField } from './types';

export type FormatResult =
  | { ok: true; value: string; /** set when the value is a converted guess the user should check */ suggestion?: string }
  | { ok: false; reason: string };

type Unit = 'days' | 'weeks' | 'months' | 'years' | 'lpa' | 'none';

const CHOICE_KINDS = new Set(['select', 'radio', 'combobox']);
const DATE_TYPES = new Set<FieldType>(['dob', 'available_from']);
const MULTI_VALUE_TYPES = new Set<FieldType>(['preferred_cities', 'work_mode', 'skills', 'languages']);
const YES = /^(yes|y|true|yeah|sure|i\s*am|i\s*do|i\s*can|i\s*will|available|willing)\b/i;
const NO = /^(no|n|false|not|i\s*am\s*not|i\s*don'?t|i\s*can'?t|unavailable)\b/i;

const hint = (f: ScannedField) => `${f.label} ${f.helperText ?? ''}`.toLowerCase();

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ') // + and # stay: C, C++ and C# are different answers
    .trim();
}

// ---------- numbers ----------

/** "4.5 LPA" → 4.5, "1,20,000" → 120000, "Immediate" → 0, "20k" → 20000. */
export function parseNumber(s: string): number | undefined {
  const t = s.trim().toLowerCase();
  if (/^(immediate(ly)?|immediate joiner|none|nil|fresher)$/.test(t)) return 0;
  const m = t.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  if (!m) return undefined;
  let n = Number(m[0]);
  if (/\d\s*k\b/.test(t)) n *= 1000;
  if (/\d\s*(lakh|lac|l)\b/.test(t) && !/lpa/.test(t)) n *= 100000;
  return n;
}

const trim2 = (n: number) => String(Math.round(n * 100) / 100);

/** Profile amounts are in rupees: a form that wants another currency is the user's to answer. */
const FOREIGN_CURRENCY = /(\$|€|£|\b(usd|eur|gbp|aed|sgd|cad|aud|dollars?|euros?|pounds?|dirhams?)\b)/i;
const NOT_RUPEES: FormatResult = { ok: false, reason: 'This asks for another currency than rupees, so answer it yourself' };

/** CTC stored in LPA → what the field asks for. */
function fitCtc(lpa: number, f: ScannedField): FormatResult {
  const h = hint(f);
  if (FOREIGN_CURRENCY.test(h)) return NOT_RUPEES;
  const lakhs = /lakh|lakhs|lpa|\blac\b|in\s*l\b/.test(h);
  const monthly = /per\s*month|monthly|\/\s*month|p\.?\s*m\.?\b/.test(h);
  const rupees = /per\s*annum|annual|p\.?\s*a\.?\b|₹|\binr\b|rupees|\brs\.?\b/.test(h);
  if (monthly && !lakhs) return { ok: true, value: String(Math.round((lpa * 100000) / 12)) };
  if (rupees && !lakhs && (f.maxLength === undefined || f.maxLength >= 6)) return { ok: true, value: String(Math.round(lpa * 100000)) };
  if (f.kind === 'number' || lakhs) return { ok: true, value: trim2(lpa) };
  return { ok: true, value: `${trim2(lpa)} LPA` };
}

function fitStipend(monthly: number, f: ScannedField): FormatResult {
  const h = hint(f);
  if (FOREIGN_CURRENCY.test(h)) return NOT_RUPEES;
  if (/per\s*annum|annual|lpa|lakh/.test(h) && !/month/.test(h)) {
    return { ok: true, value: trim2((monthly * 12) / 100000), suggestion: 'Converted monthly stipend to LPA' };
  }
  return { ok: true, value: String(Math.round(monthly)) };
}

function fitNotice(days: number, f: ScannedField): FormatResult {
  const h = hint(f);
  if (/\bmonths?\b/.test(h)) return { ok: true, value: trim2(days / 30) };
  if (/\bweeks?\b/.test(h)) return { ok: true, value: trim2(days / 7) };
  if (f.kind === 'number' || /\bdays?\b/.test(h)) return { ok: true, value: String(days) };
  return { ok: true, value: days === 0 ? 'Immediate' : `${days} days` };
}

// ---------- dates ----------

/** YYYY-MM-DD → the field's format: native date input, else the pattern named in label/placeholder. */
export function fitDate(raw: string, f: ScannedField): FormatResult {
  let iso = raw;
  let suggestion: string | undefined;
  if (/^immediate(ly)?$/i.test(raw.trim())) {
    const d = new Date();
    iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    suggestion = "You're an immediate joiner, so today's date was used — check it";
  }
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { ok: false, reason: `Date "${iso}" is not YYYY-MM-DD` };
  const [, y, mo, d] = m as unknown as [string, string, string, string];
  const s = suggestion ? { suggestion } : {};
  if (f.kind === 'date') return { ok: true, value: iso, ...s };
  const h = hint(f).replace(/\s+/g, '');
  const sep = h.match(/(dd|mm|yyyy)([/.-])(dd|mm|yyyy)/)?.[2] ?? '/';
  if (/yyyy[/.-]mm[/.-]dd/.test(h)) return { ok: true, value: [y, mo, d].join(sep), ...s };
  if (/mm[/.-]dd[/.-]yyyy/.test(h)) return { ok: true, value: [mo, d, y].join(sep), ...s };
  return { ok: true, value: [d, mo, y].join(sep), ...s }; // India default DD/MM/YYYY
}

// ---------- choices ----------

interface Range {
  min: number;
  max: number;
  unit: Unit;
}

function unitOf(s: string): Unit {
  if (/\bdays?\b/i.test(s)) return 'days';
  if (/\bweeks?\b/i.test(s)) return 'weeks';
  if (/\bmonths?\b/i.test(s)) return 'months';
  if (/\b(years?|yrs?)\b/i.test(s)) return 'years';
  if (/\b(lpa|lakhs?|lacs?)\b/i.test(s)) return 'lpa';
  return 'none';
}

const TO_DAYS: Partial<Record<Unit, number>> = { days: 1, weeks: 7, months: 30, years: 365 };

function convert(n: number, from: Unit, to: Unit): number | undefined {
  if (from === to || from === 'none' || to === 'none') return n;
  const a = TO_DAYS[from];
  const b = TO_DAYS[to];
  return a && b ? (n * a) / b : undefined;
}

/** "0-15 days", "15 to 30 days", "Less than 1 month", "More than 3 months", "5+ LPA", "Immediate". */
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, thirty: 30, sixty: 60, ninety: 90,
};

/** "One month" → "1 month", "a week" → "1 week". */
function digitsForWords(s: string): string {
  return s
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|thirty|sixty|ninety)\b/g, (w) => String(NUMBER_WORDS[w]))
    .replace(/\ban?\s+(day|week|month|year)\b/g, '1 $1');
}

export function parseRange(option: string): Range | undefined {
  const s = digitsForWords(option.toLowerCase().replace(/,/g, ''));
  const unit = unitOf(s);
  if (/\bimmediate(ly)?\b/.test(s) && !/\d/.test(s)) return { min: 0, max: 0, unit: unit === 'none' ? 'days' : unit };
  let m = s.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/);
  if (m) return { min: Number(m[1]), max: Number(m[2]), unit };
  m = s.match(/(?:less\s*than|under|below|up\s*to|upto|within|<|≤)\s*(\d+(?:\.\d+)?)/);
  if (m) return { min: 0, max: Number(m[1]), unit };
  m = s.match(/(?:more\s*than|over|above|greater\s*than|>|≥)\s*(\d+(?:\.\d+)?)/);
  if (m) return { min: Number(m[1]), max: Infinity, unit };
  m = s.match(/(\d+(?:\.\d+)?)\s*\+/);
  if (m) return { min: Number(m[1]), max: Infinity, unit };
  m = s.match(/^\s*(\d+(?:\.\d+)?)\s*(days?|weeks?|months?|years?|yrs?|lpa)?\s*$/);
  if (m) return { min: Number(m[1]), max: Number(m[1]), unit };
  return undefined;
}

/** Unique option, or undefined when nothing or more than one option matches at the best level. */
function unique<T>(xs: T[]): T | undefined {
  return xs.length === 1 ? xs[0] : undefined;
}

/**
 * exact → case-insensitive → normalized → contains (unique) → numeric range containment (unique).
 */
export function pickOption(
  options: string[],
  candidates: string[],
  numeric?: { value: number; unit: Unit },
): string | undefined {
  const cands = candidates.filter(Boolean);
  for (const c of cands) {
    const hit = options.find((o) => o === c);
    if (hit) return hit;
  }
  for (const c of cands) {
    const hit = unique(options.filter((o) => o.toLowerCase() === c.toLowerCase()));
    if (hit) return hit;
  }
  for (const c of cands) {
    const hit = unique(options.filter((o) => normalize(o) === normalize(c)));
    if (hit) return hit;
  }
  for (const c of cands) {
    const nc = normalize(c);
    if (nc.length < 2) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${nc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}+#])`, 'u');
    const hit = unique(options.filter((o) => re.test(normalize(o))));
    if (hit) return hit;
  }
  if (numeric) {
    const hits = options.filter((o) => {
      const r = parseRange(o);
      if (!r) return false;
      const v = convert(numeric.value, numeric.unit, r.unit);
      return v !== undefined && v >= r.min && v <= r.max;
    });
    if (hits.length) return hits.length === 1 ? hits[0] : hits.sort((a, b) => a.length - b.length)[0];
  }
  return undefined;
}

function yesNoCandidates(v: string): string[] | undefined {
  if (/^yes$/i.test(v)) return ['Yes', 'Y', 'True'];
  if (/^no$/i.test(v)) return ['No', 'N', 'False'];
  return undefined;
}

function pickYesNo(options: string[], v: string): string | undefined {
  const direct = pickOption(options, yesNoCandidates(v) ?? [v]);
  if (direct) return direct;
  const re = /^yes$/i.test(v) ? YES : /^no$/i.test(v) ? NO : undefined;
  return re ? unique(options.filter((o) => re.test(o.trim()))) : undefined;
}

function numericFor(type: FieldType, value: string): { value: number; unit: Unit } | undefined {
  const n = parseNumber(value);
  if (n === undefined) return undefined;
  switch (type) {
    case 'notice_period':
      return { value: n, unit: 'days' };
    case 'internship_duration':
      return { value: n, unit: 'months' };
    case 'total_experience':
      return { value: n, unit: 'years' };
    case 'current_ctc':
    case 'expected_ctc':
      return { value: n, unit: 'lpa' };
    default:
      return { value: n, unit: 'none' };
  }
}

export const isCountryType = (type: FieldType | undefined): boolean => type === 'country' || type === 'phone_country_code' || type === 'citizenship';

function candidatesFor(type: FieldType, value: string): string[] {
  const out = [value];
  if (type === 'notice_period' && parseNumber(value) === 0) out.push('Immediate', 'Immediately', 'Immediate joiner', '0 days', '0');
  if (type === 'phone_country_code') out.push(value.replace('+', ''));
  if (type === 'gender') out.push(value.charAt(0));
  if (type === 'available_from' && /^immediate(ly)?$/i.test(value)) out.push('Immediately', 'Immediate', 'Right away', 'ASAP', 'As soon as possible');
  if (type === 'degree') out.push(value.replace(/\./g, ''), value.replace(/\./g, '').replace(/\s+/g, ''));
  return out;
}

const GENDER_WORDS = [['male', 'man', 'm', 'boy'], ['female', 'woman', 'f', 'girl']];
/** Short names of a degree, its full name, and its level. */
const DEGREES: Array<{ short: RegExp; full: RegExp; level: 'bachelor' | 'master' }> = [
  { short: /^b\s?(tech|e)$/, full: /^bachelors? (of|in) (technology|engineering)$/, level: 'bachelor' },
  { short: /^b\s?sc$/, full: /^bachelors? (of|in) science$/, level: 'bachelor' },
  { short: /^b\s?com$/, full: /^bachelors? (of|in) commerce$/, level: 'bachelor' },
  { short: /^b\s?a$/, full: /^bachelors? (of|in) arts$/, level: 'bachelor' },
  { short: /^bca$/, full: /^bachelors? (of|in) computer applications?$/, level: 'bachelor' },
  { short: /^bba$/, full: /^bachelors? (of|in) business administration$/, level: 'bachelor' },
  { short: /^m\s?(tech|e)$/, full: /^masters? (of|in) (technology|engineering)$/, level: 'master' },
  { short: /^m\s?sc$/, full: /^masters? (of|in) science$/, level: 'master' },
  { short: /^mca$/, full: /^masters? (of|in) computer applications?$/, level: 'master' },
  { short: /^mba$/, full: /^masters? (of|in) business administration$/, level: 'master' },
];
/** Level only ("Bachelor's degree", "Undergraduate"), best first. An option that names a subject is another degree. */
const LEVELS = {
  bachelor: [/^bachelors?( s)?( degree)?( or equivalent)?$/, /^(undergraduate|under graduate|ug)( degree)?$/, /^(graduate|graduation)$/],
  master: [/^masters?( s)?( degree)?( or equivalent)?$/, /^(postgraduate|post graduate|post graduation|pg)( degree)?$/],
};

/** The option that says the same in other words: "Man" for Male, "Bachelor of Technology" or "Bachelor's degree" for B.Tech. */
function sameMeaning(options: string[], type: FieldType, value: string): string | undefined {
  const by = (test: (o: string) => boolean) => unique(options.filter((o) => test(normalize(o))));
  if (type === 'gender') {
    const words = GENDER_WORDS.find((w) => w.includes(normalize(value)));
    return words && by((o) => words.includes(o));
  }
  if (type !== 'degree') return undefined;
  const mine = normalize(value.replace(/\./g, '').replace(/\(.*\)/, ''));
  const d = DEGREES.find((x) => x.short.test(mine) || x.full.test(mine));
  if (!d) return undefined;
  const parts = (o: string) => o.split(/\s*[/,|]\s*|\s+or\s+/).map((x) => normalize(x.replace(/\./g, '')));
  const own = unique(options.filter((o) => parts(o).some((x) => d.short.test(x) || d.full.test(x))));
  return own ?? LEVELS[d.level].map((re) => by((o) => re.test(o))).find((x) => x !== undefined);
}

function fitChoice(type: FieldType, value: string, f: ScannedField): FormatResult {
  const options = f.options ?? [];
  if (!options.length) return { ok: false, reason: 'No options to choose from' };
  if (/^(yes|no)$/i.test(value)) {
    const hit = pickYesNo(options, value);
    return hit ? { ok: true, value: hit } : { ok: false, reason: `No option matches "${value}"` };
  }
  if (isCountryType(type)) {
    const hit = matchCountry(options, value);
    if (hit) return { ok: true, value: hit };
    // "American Indian" and "British Indian Ocean Territory" contain the word, but are something else.
    if (knownCountry(value)) return { ok: false, reason: `No option matches "${value}"` };
  }
  const values = MULTI_VALUE_TYPES.has(type) ? value.split(/\s*,\s*/) : [value];
  for (const v of values) {
    const hit = pickOption(options, candidatesFor(type, v), numericFor(type, v)) ?? sameMeaning(options, type, v);
    if (hit) return { ok: true, value: hit };
  }
  // A saved answer "India" where the form offers "Indian", or the other way round.
  const country = isCountryWord(value) ? matchCountry(options, value) : undefined;
  if (country) return { ok: true, value: country };
  return { ok: false, reason: `No option matches "${value}"` };
}

function fitMultiCheckbox(type: FieldType, value: string, f: ScannedField): FormatResult {
  const options = f.options ?? [];
  const picked = new Set<string>();
  for (const v of value.split(/\s*,\s*/)) {
    const hit = pickOption(options, candidatesFor(type, v));
    if (hit) picked.add(hit);
  }
  return picked.size ? { ok: true, value: [...picked].join(', ') } : { ok: false, reason: `No option matches "${value}"` };
}

function fitPhone(value: string, f: ScannedField): string {
  const digits = value.replace(/\D/g, '');
  const wantsTen =
    (f.maxLength !== undefined && f.maxLength <= 10) ||
    /without\s*(country\s*code|\+91)|10[\s-]*digit/i.test(hint(f)) ||
    /\\d\{10\}|\[0-9\]\{10\}/.test(f.pattern ?? '');
  if (wantsTen && digits.length >= 10) return digits.slice(-10);
  if (f.kind === 'number') return digits;
  return value.trim();
}

/** Main entry: profile value (string) → value to put in the control. */
export function formatValue(type: FieldType, value: string, f: ScannedField): FormatResult {
  let res: FormatResult;

  if (f.kind === 'file') return { ok: false, reason: 'File uploads are never filled automatically' };

  if (f.kind === 'checkbox') {
    if (type === 'consent_checkbox') return { ok: false, reason: 'Consent boxes are never ticked automatically' };
    if (f.options?.length) return fitMultiCheckbox(type, value, f);
    if (/^yes$/i.test(value)) return { ok: true, value: 'true' };
    if (/^no$/i.test(value)) return { ok: true, value: 'false' };
    return { ok: false, reason: 'Checkbox needs a yes/no value' };
  }

  if (CHOICE_KINDS.has(f.kind)) return fitChoice(type, value, f);

  const n = parseNumber(value);
  if ((type === 'current_ctc' || type === 'expected_ctc') && n !== undefined) res = fitCtc(n, f);
  else if (type === 'expected_stipend' && n !== undefined) res = fitStipend(n, f);
  else if (type === 'notice_period' && n !== undefined) res = fitNotice(n, f);
  else if (DATE_TYPES.has(type)) res = fitDate(value, f);
  else if (type === 'phone' || type === 'alt_phone') res = { ok: true, value: fitPhone(value, f) };
  else res = { ok: true, value };

  if (!res.ok) return res;
  if (f.kind === 'number' && parseNumber(res.value) === undefined) return { ok: false, reason: `"${res.value}" is not a number` };
  if (f.kind === 'number') res = { ...res, value: String(parseNumber(res.value)) };
  if (f.maxLength !== undefined && res.value.length > f.maxLength) {
    return { ok: false, reason: `Value is longer than the field allows (${f.maxLength} characters)` };
  }
  return res;
}

// ---------- CGPA ↔ percentage (always a suggestion, never silent) ----------

export const CGPA_TO_PERCENT_FACTOR = 9.5;

export function cgpaToPercentage(cgpa: number, outOf = 10): number {
  return Math.round(((cgpa * 10) / outOf) * CGPA_TO_PERCENT_FACTOR * 100) / 100;
}

export function percentageToCgpa(pct: number): number {
  return Math.round((pct / CGPA_TO_PERCENT_FACTOR) * 100) / 100;
}
