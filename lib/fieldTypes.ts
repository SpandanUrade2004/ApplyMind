// Field-type taxonomy (section 7). Every form field maps to exactly one type.
// Identity types are resolved locally and are never sent to an LLM.
import { countryName, peopleOf } from './countries';
import { TODO_MARKER } from './constants';
import { placesIn } from './guard';
import type { AnswerType, EducationEntry, FieldKind, Profile, ScannedField } from './types';

export const IDENTITY_FIELD_TYPES = [
  'full_name',
  'first_name',
  'last_name',
  'email',
  'phone',
  'alt_phone',
  'dob',
  'gender',
  'address',
  'city',
  'state',
  'pincode',
  'country',
  'citizenship',
  'phone_country_code',
  'current_location',
  'linkedin',
  'github',
  'portfolio',
  'resume_upload',
  'cover_letter_upload',
] as const;

export const EDUCATION_FIELD_TYPES = [
  'degree',
  'branch',
  'college',
  'graduation_year',
  'ug_cgpa',
  'ug_percentage',
  'class10_score',
  'class10_board',
  'class10_year',
  'class12_score',
  'class12_board',
  'class12_year',
] as const;

export const SCREENING_FIELD_TYPES = [
  'current_ctc',
  'expected_ctc',
  'expected_stipend',
  'notice_period',
  'immediate_joiner',
  'preferred_cities',
  'willing_to_relocate',
  'relocate_to_city',
  'work_mode',
  'available_from',
  'internship_duration',
  'total_experience',
  'current_company',
  'current_title',
] as const;

export const OTHER_FIELD_TYPES = ['skills', 'languages', 'how_heard', 'consent_checkbox', 'yes_no_generic'] as const;

export const OPEN_FIELD_TYPES = ['why_company', 'why_role', 'about_yourself', 'project_description', 'other_open'] as const;

export const FIELD_TYPES = [
  ...IDENTITY_FIELD_TYPES,
  ...EDUCATION_FIELD_TYPES,
  ...SCREENING_FIELD_TYPES,
  ...OTHER_FIELD_TYPES,
  ...OPEN_FIELD_TYPES,
  'unknown',
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];
export type IdentityFieldType = (typeof IDENTITY_FIELD_TYPES)[number];
export type FieldGroup = 'identity' | 'education' | 'screening' | 'other' | 'open' | 'fallback';

/** Types the LLM may be asked to choose from in classify_fields (no identity types). */
export const LLM_CLASSIFIABLE_FIELD_TYPES = FIELD_TYPES.filter(
  (t): t is Exclude<FieldType, IdentityFieldType> => !(IDENTITY_FIELD_TYPES as readonly string[]).includes(t),
);

export type FieldContext = Pick<ScannedField, 'label'> & Partial<Pick<ScannedField, 'helperText' | 'kind' | 'options'>>;

export interface FieldTypeSpec {
  type: FieldType;
  group: FieldGroup;
  identity: boolean;
  answerType: AnswerType;
  /** Any one matching pattern classifies the label (subject to mustAlso / exclude / kinds). */
  labelPatterns: RegExp[];
  /** If set, at least one of these must also match. */
  mustAlso?: RegExp[];
  /** If any of these match, this type is skipped. */
  exclude?: RegExp[];
  /** If set, the control kind must be one of these (when the kind is known). */
  kinds?: FieldKind[];
  fromProfile: (profile: Profile, field: FieldContext) => string | undefined;
}

// ---------- helpers ----------

/** Returns undefined for empty or TODO placeholder values so they are never filled. */
function v(value: string | number | undefined | null): string | undefined {
  if (value === undefined || value === null) return undefined;
  const s = String(value).trim();
  if (s === '' || s.toUpperCase() === TODO_MARKER) return undefined;
  return s;
}

const yesNo = (b: boolean | undefined): string | undefined => (b === undefined ? undefined : b ? 'Yes' : 'No');

function edu(profile: Profile, level: EducationEntry['level']): EducationEntry | undefined {
  return profile.education.find((e) => e.level === level);
}

const PG = /\b(post\s*-?\s*graduat\w*|pg|master'?s?\s*(degree|cgpa|gpa|percentage|college|university|in\b|\()|master'?s|m\.?\s?tech|m\.?\s?sc|mba|mca|ph\.?\s?d|doctora\w*)\b/i;
const UG = /(?<!post[\s-]*)\b(ug|under\s*-?\s*graduat\w*|graduation|bachelor'?s?|b\.?\s?tech|b\.\s?e|b\.?\s?sc|bca|b\.?\s?com)\b/i;

/** The level a question names: "Master's CGPA" must never get the bachelor's score. `undefined` = cannot tell. */
export function educationLevel(label: string): EducationEntry['level'] | undefined {
  if (TWELFTH.test(label)) return 'class12';
  if (TENTH.test(label)) return 'class10';
  if (/\bhigh\s*school\b/i.test(label)) return undefined; // class 10 in India, class 12 elsewhere
  if (/\bdiploma\b/i.test(label) && !UG.test(label)) return 'diploma';
  if (PG.test(label) && !UG.test(label)) return 'pg';
  return 'ug';
}

function eduFor(profile: Profile, label: string): EducationEntry | undefined {
  // "Highest qualification": the postgraduate degree if there is one.
  if (/\bhighest\b/i.test(label)) return edu(profile, 'pg') ?? edu(profile, 'ug') ?? edu(profile, 'diploma');
  const level = educationLevel(label);
  return level && edu(profile, level);
}

const INDIAN_STATES =
  /^(andhra pradesh|arunachal pradesh|assam|bihar|chhattisgarh|goa|gujarat|haryana|himachal pradesh|jharkhand|karnataka|kerala|madhya pradesh|maharashtra|manipur|meghalaya|mizoram|nagaland|odisha|orissa|punjab|rajasthan|sikkim|tamil nadu|telangana|tripura|uttar pradesh|uttarakhand|west bengal|delhi|new delhi|nct of delhi|chandigarh|puducherry|jammu (and|&) kashmir|ladakh)$/i;

/** The profile's country, or India when its state is an Indian one. */
export function countryOf(p: Profile): string | undefined {
  return v(p.identity.country) ?? (INDIAN_STATES.test(p.identity.state.trim()) ? 'India' : undefined);
}

/** What the profile says, else what its country implies (the matcher marks that for a check). "Nationality" wants "Indian", "Country of citizenship" wants "India". */
function citizenshipOf(p: Profile, f: FieldContext): string | undefined {
  const own = v(p.identity.nationality) ?? countryOf(p);
  if (!own) return undefined;
  const country = countryName(own) ?? own;
  return /\bcountry\b/i.test(f.label) ? country : (peopleOf(own) ?? own);
}

function dialCode(p: Profile): string | undefined {
  const phone = v(p.identity.phone)?.replace(/[\s-]/g, '');
  const own = phone?.match(/^\+(\d{1,3}?)(\d{10})$/)?.[1];
  if (own) return `+${own}`;
  return countryOf(p) === 'India' && phone && /^0?[6-9]\d{9}$/.test(phone) ? '+91' : undefined;
}

/** A profile link, or only its last part when the form asks for the username. */
function link(url: string | undefined, label: string): string | undefined {
  const full = v(url);
  if (!full || !/\b(user\s*-?\s*(name|id)|handle)\b/i.test(label)) return full;
  return full.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() || full;
}

function round2(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** Picks the score form the label asks for; never converts CGPA ↔ percentage here (formatter does, as a suggestion). */
function scoreFor(e: EducationEntry | undefined, label: string): string | undefined {
  if (!e?.score.value) return undefined; // 0 = not entered yet
  const { kind, value, outOf } = e.score;
  const asksGpa = /\b(c?gpa|cpi|sgpa)\b/i.test(label);
  const asksMarks = /\bmarks\b/i.test(label) && !/percent|%/i.test(label);
  if (asksGpa) return kind === 'cgpa' ? round2(value) : undefined;
  if (asksMarks && kind === 'marks') return round2(value);
  if (kind === 'percentage') return round2(value);
  if (kind === 'marks') return round2((value / outOf) * 100);
  return undefined; // cgpa stored but percentage asked → formatter / user
}

function labelText(field: FieldContext): string {
  return `${field.label} ${field.helperText ?? ''}`;
}

function currentYearMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function currentJob(profile: Profile) {
  const now = currentYearMonth();
  return [...profile.experience]
    .filter((x) => !x.end || x.end >= now)
    .sort((a, b) => b.start.localeCompare(a.start))[0];
}

const TENTH = /(\b10th\b|\bssc\b|\bclass\s*(x|10)\b|\bmatric|\bx\s*(th|std|standard)\b|\bsecondary\s*school\b|\bsslc\b)/i;
const TWELFTH =
  /(\b12th\b|\bhsc\b|\bclass\s*(xii|12)\b|\bintermediate\b|\bsenior\s*secondary\b|\bhigher\s*secondary\b|\bxii\b|\bpuc\b)/i;
const SCORE = /(percent|%|marks|score|cgpa|gpa|grade|aggregate)/i;
const BOARD = /\bboard\b/i;
const YEAR = /\b(year|passing|passed|completion)\b/i;

/** One semester's score is not the overall one ("CGPA up to 6th semester" is). */
const ONE_SEMESTER = /^(?!.*\b(up\s*to|till|until|overall|aggregate|cumulative)\b).*(\bsem(ester)?\s*-?\s*(\d|[ivx]+\b)|\b\d(st|nd|rd|th)\s*sem)/i;

// ---------- specs ----------

type SpecInput = Omit<FieldTypeSpec, 'group' | 'identity'>;

const groupOf = (t: FieldType): FieldGroup =>
  (IDENTITY_FIELD_TYPES as readonly string[]).includes(t)
    ? 'identity'
    : (EDUCATION_FIELD_TYPES as readonly string[]).includes(t)
      ? 'education'
      : (SCREENING_FIELD_TYPES as readonly string[]).includes(t)
        ? 'screening'
        : (OTHER_FIELD_TYPES as readonly string[]).includes(t)
          ? 'other'
          : (OPEN_FIELD_TYPES as readonly string[]).includes(t)
            ? 'open'
            : 'fallback';

function spec(s: SpecInput): FieldTypeSpec {
  const group = groupOf(s.type);
  return { ...s, group, identity: group === 'identity' };
}

const none = () => undefined;

/** Questions about leaving a job are the user's own story, not "why this role". */
const LEAVING = /\b(leave|leaving|left|quit|resign\w*|switch\w*|chang(e|ing)|gap)\b/i;

const SPECS: FieldTypeSpec[] = [
  // --- identity ---
  spec({
    type: 'full_name',
    answerType: 'fixed',
    labelPatterns: [
      /^\s*(your\s+)?(full\s+|legal\s+)*name\s*$/i,
      /\bfull\s*name\b/i,
      /\b(candidate|applicant)('?s)?\s*name\b/i,
      /\bname\s*of\s*(the\s*)?(candidate|applicant)\b/i,
      /\bname\s*\(as\s*per/i,
    ],
    fromProfile: (p) => v(p.identity.fullName),
  }),
  spec({
    type: 'first_name',
    answerType: 'fixed',
    labelPatterns: [/\bfirst\s*name\b/i, /\bgiven\s*name\b/i, /\bfname\b/i],
    fromProfile: (p) => v(p.identity.firstName),
  }),
  spec({
    type: 'last_name',
    answerType: 'fixed',
    labelPatterns: [/\b(last|family)\s*name\b/i, /\bsurname\b/i, /\blname\b/i],
    fromProfile: (p) => v(p.identity.lastName),
  }),
  spec({
    type: 'email',
    answerType: 'fixed',
    labelPatterns: [/\be-?\s?mail\b/i],
    exclude: [/\b(marketing|campaigns?|templates?|newsletters?|cold|writing|etiquette|updates|alerts)\b/i],
    fromProfile: (p) => v(p.identity.email),
  }),
  spec({
    type: 'phone',
    answerType: 'fixed',
    labelPatterns: [/\b(phone|mobile|cell|whatsapp)\b/i, /\bcontact\s*(no|number|#)/i],
    exclude: [/\b(alternate|alternative|secondary|other|emergency)\b/i, /\b(phone|mobile|device)\s*(type|model|os|brand)\b/i, /\b(country|dial(ling|ing)?|isd)\s*code\b(?!\s*\))/i, /\bcountry(\s*\/?\s*(region|territory))?\s*(tele)?(phone|dial(l?ing)?|calling|mobile)\s*code\b(?!\s*\))/i, /\bextension\b/i, /\b(mobile|phone|cell)\s*(apps?|application|development|developer|testing|games?)\b/i],
    fromProfile: (p) => v(p.identity.phone),
  }),
  spec({
    type: 'alt_phone',
    answerType: 'fixed',
    labelPatterns: [/\b(alternate|alternative|secondary|other)\s*(phone|mobile|contact|number)/i],
    fromProfile: (p) => v(p.identity.altPhone),
  }),
  spec({
    type: 'dob',
    answerType: 'fixed',
    labelPatterns: [/\bdate\s*of\s*birth\b/i, /\bd\.?o\.?b\b/i, /\bbirth\s*date\b/i, /\bbirthday\b/i],
    fromProfile: (p) => v(p.identity.dob),
  }),
  spec({
    type: 'gender',
    answerType: 'fixed',
    labelPatterns: [/\bgender\b/i, /^\s*sex\s*$/i],
    fromProfile: (p) => v(p.identity.gender),
  }),
  spec({
    type: 'address',
    answerType: 'fixed',
    labelPatterns: [/\baddress\b/i, /\bstreet\b/i],
    exclude: [
      /e-?\s?mail/i, /\bip\b/i, /\burl\b/i, /\bweb/i,
      /\baddress\s+(an?|the|any|this|these|that|those|such|issues?|conflicts?|concerns?|challenges?|problems?)\b/i, // the verb
      /\baddress\s*line\s*[2-9]\b/i,
      /\b(city|town|state|pin\s*-?\s*code|district|country)\s*$/i, // "Permanent address – city"
    ],
    fromProfile: (p) => v(p.identity.address),
  }),
  spec({
    type: 'city',
    answerType: 'fixed',
    labelPatterns: [/\baddress\b\W*\bcity\s*$/i, /^\s*(home\s*|your\s*)?city\s*$/i, /\bcity\s*\/\s*town\b/i, /\bcity\s*of\s*residence\b/i],
    fromProfile: (p) => v(p.identity.city),
  }),
  spec({
    type: 'state',
    answerType: 'fixed',
    labelPatterns: [/\baddress\b\W*\bstate\s*$/i, /^\s*(home\s*|your\s*|current\s*)?state\s*$/i, /\bstate\s*\/\s*(province|region|ut|union\s*territory)\b/i, /\b(home|residential)\s*state\b/i],
    fromProfile: (p) => v(p.identity.state),
  }),
  spec({
    type: 'pincode',
    answerType: 'fixed',
    labelPatterns: [/\bpin\s*-?\s*code\b/i, /\bpostal\s*code\b/i, /\bzip(\s*code)?\b/i, /^\s*pin\s*$/i],
    exclude: [/\bzip\s*(file|folder|archive)\b/i, /\.zip\b/i],
    fromProfile: (p) => v(p.identity.pincode),
  }),
  spec({
    type: 'country',
    answerType: 'fixed',
    labelPatterns: [
      /^\s*(your\s*)?(home\s*|current\s*)?country(\s*\/\s*region)?(\s*of\s*residence)?\s*$/i,
      /\baddress\b\W*\bcountry\s*$/i,
      /\bcountry\s*of\s*(current\s*)?residence\b/i,
      /\b(which|what)\s*country\s*(do|are)\s*you\s*(currently\s*)?(live|liv|resid|based|located)/i,
      /\bcountry\s*(where|in\s*which)\s*you\s*(currently\s*)?(live|reside)/i,
    ],
    fromProfile: countryOf,
  }),
  spec({
    type: 'citizenship',
    answerType: 'fixed',
    labelPatterns: [/\b(citizenship|nationality)\b/i, /\bcountry\b.*\bcitizen\b/i],
    // A second one, a number or a proof is another question; "Do you hold … citizenship?" is a yes or no (lib/yesNo.ts).
    exclude: [/\b(dual|second(ary)?|other|another|additional|previous|former|multiple|proof|number|no\.|certificate|document|act|since|date|year)\b/i, /^\W*(do|does|are|is|have|has|will|can|did)\b/i],
    fromProfile: citizenshipOf,
  }),
  spec({
    type: 'phone_country_code',
    answerType: 'fixed',
    labelPatterns: [/\b(country|dial(ling|ing)?|isd)\s*code\b/i, /\bcountry(\s*\/?\s*(region|territory))?\s*(tele)?(phone|dial(l?ing)?|calling|mobile)\s*code\b/i],
    exclude: [/\b(with|including|without)\b/i],
    fromProfile: dialCode,
  }),
  spec({
    type: 'current_location',
    answerType: 'semi_fixed',
    labelPatterns: [
      /\bcurrent\s*(location|city)\b/i,
      /\bwhere\s*(are\s*you|do\s*you)\s*(currently\s*)?(based|live|located|reside)/i,
      /^\s*(what\s*is\s*)?(your\s*)?location\s*(\(\s*city\s*\)\s*)?\W*$/i,
    ],
    fromProfile: (p) => v(p.identity.city),
  }),
  spec({
    type: 'linkedin',
    answerType: 'fixed',
    labelPatterns: [/linked\s*-?\s*in/i],
    fromProfile: (p, f) => link(p.identity.linkedin, f.label),
  }),
  spec({
    type: 'github',
    answerType: 'fixed',
    labelPatterns: [/\bgit\s*hub\b/i],
    exclude: [/\b(repo(sitory)?|assignment|project|solution|submission|code\s*for|task)\b/i],
    fromProfile: (p, f) => link(p.identity.github, f.label),
  }),
  spec({
    type: 'portfolio',
    answerType: 'fixed',
    labelPatterns: [/\bportfolio\b/i, /\bpersonal\s*(website|site|page)\b/i, /^\s*(your\s*)?(website|blog)(\s*url)?\s*$/i],
    exclude: [/\bportfolio\s*(management|manager|company|companies|analysis)\b/i, /\b(piece|project)\b/i],
    fromProfile: (p) => v(p.identity.portfolio),
  }),
  spec({
    type: 'resume_upload',
    answerType: 'fixed',
    labelPatterns: [/\b(resume|cv|curriculum\s*vitae)\b/i],
    kinds: ['file'],
    fromProfile: none, // never auto-filled; user uploads the suggested version
  }),
  spec({
    type: 'cover_letter_upload',
    answerType: 'fixed',
    labelPatterns: [/\bcover\s*letter\b/i],
    kinds: ['file'],
    fromProfile: none,
  }),

  // --- education ---
  spec({
    type: 'degree',
    answerType: 'fixed',
    labelPatterns: [/\bdegree\b/i, /\b(highest\s*)?qualification\b/i, /^\s*(highest\s*)?education\s*$/i],
    exclude: [/\bto\s*what\s*degree\b/i, /\bdegree\s*(of|to\s*which)\b/i],
    fromProfile: (p, f) => v(eduFor(p, f.label)?.degree),
  }),
  spec({
    type: 'branch',
    answerType: 'fixed',
    labelPatterns: [/\bbranch\b/i, /\bspeciali[sz]ation\b/i, /^\W*(what\s*(is|was)\s*)?(your\s*)?((college|academic|degree|graduation)\s*)?major(s|\s*subject)?\W*(\(.*\))?\W*$/i, /\b(major|discipline)\s*(\/|of\s*study|subject)/i, /\bstream\s*(\W*$|\/|of\s*study)/i, /\b(academic|engineering|degree)\s*discipline\b/i, /^\s*discipline\s*$/i, /\bfield\s*of\s*study\b/i],
    exclude: [/\bbranch\s*(name|code|address|manager|office)\b/i, /\bbank\b/i, /\blive\s*stream/i],
    fromProfile: (p, f) => v(eduFor(p, f.label)?.branch),
  }),
  spec({
    type: 'college',
    answerType: 'fixed',
    labelPatterns: [/\bcollege\b/i, /\buniversity\b/i, /\binstitut(e|ion)\b/i, /\bschool\s*name\b/i, /\bname\s*of\s*(the\s*|your\s*)?school\b/i],
    exclude: [
      /\b(roll|enrol\w*|registration|reg\.?|prn|usn)\b/i,
      /\b(id|card|tier|city|state|location|website|marks?|percentage|year|club|clubs|event|events|activit\w*|achievement\w*|professor|teacher|project|festival|society|societies)\b/i,
    ],
    fromProfile: (p, f) => v(eduFor(p, f.label)?.institution),
  }),
  spec({
    type: 'graduation_year',
    answerType: 'fixed',
    labelPatterns: [
      /\b(graduation|passing|pass\s*-?\s*out|completion)\s*year\b/i,
      /\byear\s*of\s*(graduation|passing|completion)\b/i,
      /\bgraduation\s*(date|year|\()/i,
      /^\s*(expected\s*)?graduation\s*$/i,
      /\b(when|which\s*year|what\s*year)\b.*\bgraduat(e|ed|ing)\b/i,
      /^\s*(your\s*|passing\s*|graduat\w*\s*)*batch\s*(year|of|\W*$|\()/i,
    ],
    fromProfile: (p, f) => v(eduFor(p, f.label)?.endYear),
  }),
  spec({
    type: 'ug_cgpa',
    answerType: 'fixed',
    labelPatterns: [/\b(c?gpa|cpi|sgpa)\b/i],
    exclude: [ONE_SEMESTER],
    fromProfile: (p, f) => scoreFor(eduFor(p, f.label), labelText(f)),
  }),
  spec({
    type: 'ug_percentage',
    answerType: 'fixed',
    labelPatterns: [
      /^\s*(your\s*|overall\s*|academic\s*|aggregate\s*)*(percentage|aggregate)\s*(marks|obtained|scored|score|\(|%|\W*$)/i,
      /(graduation|degree|\bug\b|\bpg\b|diploma|b\.?\s*tech|m\.?\s*tech|bachelor|master|college|university|academic).*(%|marks|percent|aggregate)/i,
      /\b(percentage|aggregate)\b.*(graduation|degree|\bug\b|\bpg\b|diploma|b\.?\s*tech|m\.?\s*tech|bachelor|master|college|university)/i,
    ],
    exclude: [ONE_SEMESTER, /\bpercentage\s*of\s*(?!marks)/i],
    fromProfile: (p, f) => scoreFor(eduFor(p, f.label), labelText(f)),
  }),
  spec({
    type: 'class10_score',
    answerType: 'fixed',
    labelPatterns: [TENTH],
    mustAlso: [SCORE],
    fromProfile: (p, f) => scoreFor(edu(p, 'class10'), labelText(f)),
  }),
  spec({
    type: 'class10_board',
    answerType: 'fixed',
    labelPatterns: [TENTH],
    mustAlso: [BOARD],
    fromProfile: (p) => v(edu(p, 'class10')?.board),
  }),
  spec({
    type: 'class10_year',
    answerType: 'fixed',
    labelPatterns: [TENTH],
    mustAlso: [YEAR],
    fromProfile: (p) => v(edu(p, 'class10')?.endYear),
  }),
  spec({
    type: 'class12_score',
    answerType: 'fixed',
    labelPatterns: [TWELFTH],
    mustAlso: [SCORE],
    fromProfile: (p, f) => scoreFor(edu(p, 'class12'), labelText(f)),
  }),
  spec({
    type: 'class12_board',
    answerType: 'fixed',
    labelPatterns: [TWELFTH],
    mustAlso: [BOARD],
    fromProfile: (p) => v(edu(p, 'class12')?.board),
  }),
  spec({
    type: 'class12_year',
    answerType: 'fixed',
    labelPatterns: [TWELFTH],
    mustAlso: [YEAR],
    fromProfile: (p) => v(edu(p, 'class12')?.endYear),
  }),

  // --- screening ---
  spec({
    type: 'current_ctc',
    answerType: 'semi_fixed',
    labelPatterns: [
      /\b(current|present|existing|last\s*drawn)\s*(annual\s*)?(ctc|salary|package|compensation|pay)\b/i,
      /\bcctc\b/i,
    ],
    fromProfile: (p) => {
      const s = p.screeningDefaults;
      if (s.currentCtcLpa !== undefined) return String(s.currentCtcLpa);
      return s.totalExperienceMonths === 0 ? '0' : undefined; // fresher: not applicable → 0
    },
  }),
  spec({
    type: 'expected_ctc',
    answerType: 'semi_fixed',
    labelPatterns: [
      /\b(expected|desired)\s*(annual\s*)?(ctc|salary|package|compensation|pay)\b/i,
      /\bectc\b/i,
      /\b(salary|compensation|pay|ctc)\s*(expectations?|requirements?)\b/i,
      /\bexpected\b.*\blpa\b/i,
    ],
    fromProfile: (p) => v(p.screeningDefaults.expectedCtcLpa),
  }),
  spec({
    type: 'expected_stipend',
    answerType: 'semi_fixed',
    labelPatterns: [/\bstipend\b/i],
    fromProfile: (p) => v(p.screeningDefaults.expectedStipendMonthlyInr),
  }),
  spec({
    type: 'notice_period',
    answerType: 'semi_fixed',
    labelPatterns: [/\bnotice\s*period\b/i, /\bhow\s*soon\s*can\s*you\s*join\b/i, /\bjoining\s*time\b/i],
    fromProfile: (p) => String(p.screeningDefaults.noticePeriodDays),
  }),
  spec({
    type: 'immediate_joiner',
    answerType: 'semi_fixed',
    labelPatterns: [/\bimmediate(ly)?\s*(joiner|join|available|joining)\b/i, /\b(join|start|begin)\s*(work\s*)?(immediately|right\s*away|straight\s*away)\b/i],
    fromProfile: (p) => yesNo(p.screeningDefaults.immediateJoiner),
  }),
  spec({
    type: 'available_from',
    answerType: 'semi_fixed',
    labelPatterns: [
      /\b(available|availability)\s*(from|to\s*start|date)\b/i,
      /\b(earliest|preferred|expected|possible|available)\s*start\s*date\b/i,
      /\bwhen\s*can\s*you\s*(start|join)\b/i,
      /\bwhen\s*(do|would|will)\s*you\s*(want|like|wish|be\s*able)\s*to\s*(start|join)\b/i,
      /\bearliest\s*(possible\s*)?(start|joining)\b/i,
      /\bdate\s*of\s*joining\b/i,
    ],
    // Immediate joiners with no date: choice fields pick "Immediately"; date fields get today (as a suggestion).
    fromProfile: (p) => v(p.screeningDefaults.availableFrom) ?? (p.screeningDefaults.immediateJoiner ? 'Immediately' : undefined),
  }),
  spec({
    type: 'internship_duration',
    answerType: 'semi_fixed',
    labelPatterns: [
      /\b(internship\s*)?duration\b/i,
      /\bhow\s*many\s*months\b.*\b(intern|available)/i,
      /\bhow\s*long\b.*\bintern/i,
    ],
    exclude: [/\b(last|previous|past|prior|earlier|project|course|call|contract|batch)\b/i],
    fromProfile: (p) => v(p.screeningDefaults.internshipDurationMonths),
  }),
  spec({
    type: 'total_experience',
    answerType: 'semi_fixed',
    labelPatterns: [
      /\b(total|overall)\s*(work\s*)?(years\s*of\s*)?experience\b/i,
      /\bwork\s*experience\s*\(?\s*(in\s*)?(years|months|yrs)/i,
      /^\s*(years\s*of\s*)?experience\s*(\(.*\))?\s*$/i,
      /^\s*(how\s*many\s*)?years\s*of\s*(work\s*|professional\s*)?experience\s*(do\s*you\s*have)?\s*\??\s*$/i,
    ],
    // "Total experience in product management" is about one area, not the total.
    exclude: [/\bexperience\s*(\(.*\)\s*)?(in|with|of|as|using|on)\s+(?!(\(|total|numbers?|years?|yrs?|months?)\b)/i, /\brelevant\b/i],
    fromProfile: (p, f) => {
      const m = p.screeningDefaults.totalExperienceMonths;
      if (/\bmonths?\b/i.test(labelText(f))) return String(m);
      return round2(m / 12);
    },
  }),
  spec({
    type: 'current_company',
    answerType: 'semi_fixed',
    labelPatterns: [/\b(current|present|latest|most\s*recent)\s*(company|employer|organi[sz]ation)\b/i],
    fromProfile: (p) => v(currentJob(p)?.company),
  }),
  spec({
    type: 'current_title',
    answerType: 'semi_fixed',
    labelPatterns: [/\b(current|present|latest)\s*(designation|title|role|position|job\s*title)\b/i],
    fromProfile: (p) => v(currentJob(p)?.title),
  }),
  spec({
    type: 'preferred_cities',
    answerType: 'semi_fixed',
    labelPatterns: [/\bpreferred\s*(job\s*|work\s*)?(location|city|cities)\b/i, /\blocation\s*preferences?\b/i],
    fromProfile: (p) =>
      p.screeningDefaults.preferredCities.length ? p.screeningDefaults.preferredCities.join(', ') : undefined,
  }),
  spec({
    type: 'relocate_to_city',
    answerType: 'semi_fixed',
    labelPatterns: [/\brelocat(e|ing)\s*to\s+(?!(other|another|any|a|new|different)\b)[a-z]+/i],
    fromProfile: (p, f) => {
      const s = p.screeningDefaults;
      const text = labelText(f).toLowerCase();
      const asked = placesIn(text); // "Bangalore" is Bengaluru
      const mine = placesIn(s.preferredCities.join(', '));
      if (s.preferredCities.some((c) => c && text.includes(c.toLowerCase())) || asked.some((c) => mine.includes(c))) return 'Yes';
      return yesNo(s.willingToRelocate);
    },
  }),
  spec({
    type: 'willing_to_relocate',
    answerType: 'semi_fixed',
    labelPatterns: [/\brelocat(e|ion|ing)\b/i],
    fromProfile: (p) => yesNo(p.screeningDefaults.willingToRelocate),
  }),
  spec({
    type: 'work_mode',
    answerType: 'semi_fixed',
    labelPatterns: [/\bwork\s*(mode|arrangement|setup)\b/i, /\bwork\s*from\s*(home|office)\b/i, /\b(wfh|wfo)\b/i, /\b(remote|hybrid|on-?site|in-?office)\b/i],
    exclude: [/\b(interviews?|laptop|internet|experience|worked|teams?|tools?|clients?)\b/i],
    fromProfile: (p) => (p.screeningDefaults.workModes.length ? p.screeningDefaults.workModes.join(', ') : undefined),
  }),

  // --- other structured ---
  spec({
    type: 'consent_checkbox',
    answerType: 'fixed',
    labelPatterns: [
      /\bi\s*(hereby\s*)?(agree|consent|confirm|declare|certify|acknowledge|understand|authori[sz]e)\b/i,
      /\b(my|your)\s+consent\b/i,
      /\bterms\s*(and|&)\s*conditions\b/i,
      /\bprivacy\s*policy\b/i,
      /\brecord\b.*\be-?mail\b.*\bresponse\b/i, // Google Forms "Record … as the email to be included with my response"
    ],
    fromProfile: none, // never auto-ticked
  }),
  spec({
    type: 'how_heard',
    answerType: 'fixed',
    labelPatterns: [/\bhow\s*did\s*you\s*(hear|find|come\s*to\s*know|learn)\b/i, /\bhow\s*you\s*(heard|found)\b/i, /\bhow\s*did\s*you\s*(get\s*to\s*know|come\s*across|discover)\b/i, /\bwhere\s*did\s*you\s*(hear|find)\b/i, /\breferral\s*source\b/i, /^\s*source\s*$/i],
    fromProfile: none, // learned from the answer bank
  }),
  spec({
    type: 'languages',
    answerType: 'fixed',
    labelPatterns: [/\blanguages?\b/i],
    exclude: [/\bprogramming\b/i, /\bcoding\b/i, /\b(rate|rating|level|fluen\w*|proficiency|how\s*(well|good))\b/i],
    fromProfile: (p) => (p.languages?.length ? p.languages.join(', ') : undefined),
  }),
  spec({
    type: 'skills',
    answerType: 'semi_fixed',
    labelPatterns: [/\bskills?\b/i, /\btech(nical)?\s*stack\b/i, /\btechnologies\b/i, /\bprogramming\s*languages?\b/i],
    exclude: [/\b(describe|how|why|rate|rating|level|scale|out\s*of|want|wish|learn|develop|improve|lack\w*|missing|challeng\w*|project)\b/i],
    kinds: ['text', 'textarea', 'select', 'combobox', 'checkbox', 'radio'],
    fromProfile: (p) => (p.skills.length ? p.skills.map((s) => s.name).join(', ') : undefined),
  }),
  spec({
    type: 'yes_no_generic',
    answerType: 'semi_fixed',
    labelPatterns: [], // assigned by option shape (see classifyField), not by label
    fromProfile: none,
  }),

  // --- open (LLM draft, user reviews) ---
  spec({
    type: 'why_role',
    answerType: 'open',
    labelPatterns: [
      /\bwhy\b.*\b(role|position|internship|job|opening|opportunity)\b/i,
      /\bwhy\s*should\s*(we|you\s*be)\s*hire/i,
      /\bwhat\s*makes\s*you\s*(an?\s*|the\s*)?(good|great|suitable|right|strong|ideal|best)\s*(fit|candidate)\b/i,
    ],
    exclude: [LEAVING],
    fromProfile: none,
  }),
  spec({
    type: 'why_company',
    answerType: 'open',
    labelPatterns: [
      /\bwhy\s*(do\s*you\s*want\s*to\s*|would\s*you\s*like\s*to\s*)?(join|work\s*(at|for|with))\b/i,
      /\bwhy\s*are\s*you\s*interested\s*in\s*(joining|working)/i,
      /\bwhy\s*(this\s*company|us)\b/i,
      /\bwhat\s*(excites|interests|attracts)\s*you\s*about\b/i,
    ],
    exclude: [LEAVING],
    fromProfile: none,
  }),
  spec({
    type: 'about_yourself',
    answerType: 'open',
    labelPatterns: [
      /\btell\s*(us|me)\s*(a\s*bit\s*)?about\s*yourself\b/i,
      /\b(describe|introduce)\s*yourself\b/i,
      /\babout\s*(you|yourself|me)\s*$/i,
      /\bcover\s*letter\b/i,
      /\b(professional\s*)?summary\b/i,
    ],
    exclude: [/\bsummary\s*of\b.*\b(project|work|thesis|paper)\b/i],
    fromProfile: none,
  }),
  spec({
    type: 'project_description',
    answerType: 'open',
    labelPatterns: [/\b(describe|tell\s*us\s*about|explain)\b.*\bproject\b/i, /\bproject\s*(description|details)\b/i, /\b(summary|overview)\s*of\b.*\bproject\b/i],
    fromProfile: none,
  }),
  spec({ type: 'other_open', answerType: 'open', labelPatterns: [], fromProfile: none }),
  spec({ type: 'unknown', answerType: 'semi_fixed', labelPatterns: [], fromProfile: none }),
];

export const FIELD_TYPE_SPECS: Record<FieldType, FieldTypeSpec> = Object.fromEntries(SPECS.map((s) => [s.type, s])) as Record<
  FieldType,
  FieldTypeSpec
>;

/**
 * Order in which rules are tried. More specific types come before general ones
 * (e.g. consent before everything, alt_phone before phone, class 12 before class 10 before UG,
 * expected CTC before skills, relocate_to_city before willing_to_relocate).
 */
export const CLASSIFY_ORDER: FieldType[] = [
  'consent_checkbox',
  'resume_upload',
  'cover_letter_upload',
  'email',
  'linkedin',
  'github',
  'portfolio',
  'alt_phone',
  'phone',
  'dob',
  'gender',
  'pincode',
  'phone_country_code',
  'citizenship',
  'country',
  'first_name',
  'last_name',
  'why_role',
  'why_company',
  'about_yourself',
  'project_description',
  'current_ctc',
  'expected_ctc',
  'expected_stipend',
  'notice_period',
  'immediate_joiner',
  'available_from',
  'internship_duration',
  'total_experience',
  'current_company',
  'current_title',
  'preferred_cities',
  'current_location',
  'relocate_to_city',
  'willing_to_relocate',
  'work_mode',
  'class12_board',
  'class12_year',
  'class12_score',
  'class10_board',
  'class10_year',
  'class10_score',
  'ug_cgpa',
  'ug_percentage',
  'graduation_year',
  'branch',
  'degree',
  'college',
  'address',
  'city',
  'state',
  'full_name',
  'how_heard',
  'languages',
  'skills',
];

/** Text used for rule matching: label + helper, with required markers removed. */
export function ruleText(field: FieldContext): string {
  return `${field.label} ${field.helperText ?? ''}`
    .replace(/[*✱]/g, ' ')
    .replace(/\(\s*(required|mandatory|optional)\s*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normalization before embedding (section 10): lowercase, strip *, "(required)", punctuation, extra spaces. */
export function normalizeLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/\(\s*(required|mandatory|optional)\s*\)/g, ' ')
    .replace(/[*]/g, ' ')
    .replace(/[^\p{L}\p{N}%₹\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Work-permit and legal questions often name a profile field in passing ("…a visa to remain in your current location?",
 * "…agreements with your current employer?"). Only the user can answer them, so no profile rule applies.
 */
export const LEGAL_QUESTION =
  /\b(sponsor(ship|ed|ing)?|visas?|work\s*(permit|authori[sz]ation)|(legally\s*)?(authori[sz]ed|eligible|entitled)\s*to\s*work|right\s*to\s*work|non-?\s?compete|(employment|post-?\s?employment)\s*(agreements?|restrictions?))\b/i;

/** Someone else's details: a referee's phone number is not the user's. */
const OTHER_PERSON =
  /\b(father|mother|parent|guardian|spouse|husband|wife|sibling|emergency|next\s+of\s+kin|referr?er|referee|references?|manager|supervisor|recruiter|hr|mentor|professor|principal|friend|colleague|nominee|relative)('?s)?\b/i;
/** An organisation's details: "Company address", "College city". */
const ORG_DETAIL = /\b(college|university|institut(e|ion)|school|company|employer|office|organi[sz]ation|business)('?s)?\s*(e-?\s?mail|phone|contact|address|city|state|pin|country|location|website)\b/i;

/** A question that wants prose. Facts from the profile never answer it, however well a word in it matches. */
const WRITING =
  /^\W*((please|briefly|kindly|in\s+brief)\W+)*(why|describe|explain|elaborate|tell\s+(us|me)\s+(a\s+(bit|little)\s+)?(about|how|why|what)|share\s+(an?|one|your\s+(experience|thoughts|views|approach|story))|how\s+(would|have|did|does|were|will)\s|how\s+do\s+(?!you\s+identify)|what\s+(was|were|is|are)\s+(an?|the\s+(most(?!\s+recent)|best\s+(?!number|time)|biggest|hardest|toughest|difference)|one|some|your\s+(biggest|greatest|most|toughest|proudest|favou?rite|role|contribution|approach))\s|what\s+(makes|motivate[sd]?|excites|interests|inspires|would|challenges?|did|do\s+you\s+(like|think|know|want|enjoy))\b|which\s+project|give\s+(us\s+)?an?\s|walk\s+(us|me)|write\s+(an?|about)\s)/i;

export function asksForWriting(field: FieldContext): boolean {
  const text = ruleText({ label: field.label });
  return WRITING.test(text) || (field.kind === 'textarea' && /\bwhy\b/i.test(text));
}

const UPLOAD_TYPES = new Set<FieldType>(['resume_upload', 'cover_letter_upload']);
/** Types that may answer a question phrased like one that wants prose ("How did you hear about us?"). */
const WRITING_OK = new Set<FieldType>(['how_heard', 'consent_checkbox', 'available_from']);

function matchesSpec(s: FieldTypeSpec, text: string, field: FieldContext): boolean {
  if (field.kind === 'file' && !UPLOAD_TYPES.has(s.type)) return false;
  if (s.identity && !UPLOAD_TYPES.has(s.type) && (OTHER_PERSON.test(text) || ORG_DETAIL.test(text))) return false;
  if (s.group !== 'open' && !WRITING_OK.has(s.type) && asksForWriting(field)) return false;
  if (s.kinds && field.kind && !s.kinds.includes(field.kind)) return false;
  // Identity values are text; a checkbox or radio that mentions "email" is never the email field.
  if (s.identity && s.type !== 'gender' && (field.kind === 'checkbox' || field.kind === 'radio')) return false;
  if (!s.labelPatterns.some((re) => re.test(text))) return false;
  if (s.mustAlso && !s.mustAlso.some((re) => re.test(text))) return false;
  if (s.exclude && s.exclude.some((re) => re.test(text))) return false;
  return true;
}

const YES_NO_OPTION = /^(yes|no|y|n|true|false)$/i;

function isYesNoQuestion(field: FieldContext): boolean {
  const opts = field.options?.map((o) => o.trim()).filter(Boolean) ?? [];
  return opts.length >= 2 && opts.length <= 3 && opts.every((o) => YES_NO_OPTION.test(o) || /^(maybe|not\s*sure)$/i.test(o));
}

/** Types whose value is itself a yes or no, plus the ones that never fill by rule. */
const YES_NO_TYPES = new Set<FieldType>(['immediate_joiner', 'willing_to_relocate', 'relocate_to_city', 'consent_checkbox', 'gender']);

/**
 * Rule classification (section 8.2 step 1). Returns undefined when no rule matches; the caller
 * then tries the answer bank, then the LLM.
 */
export function classifyField(field: FieldContext): FieldType | undefined {
  // Pass 1: label alone (anchored patterns like /^name$/ need it). Pass 2: label + helper text.
  const passes = [ruleText({ label: field.label }), ruleText(field)];
  for (const text of new Set(passes)) {
    if (!text) continue;
    for (const type of CLASSIFY_ORDER) {
      if (type !== 'consent_checkbox' && LEGAL_QUESTION.test(text)) break;
      if (!matchesSpec(FIELD_TYPE_SPECS[type], text, field)) continue;
      // "Is your CGPA above 7?" mentions a fact but asks yes or no: see lib/yesNo.ts.
      return isYesNoQuestion(field) && !YES_NO_TYPES.has(type) ? 'yes_no_generic' : type;
    }
  }
  if (field.kind === 'textarea' && asksForWriting(field)) return 'other_open';
  if (isYesNoQuestion(field)) return 'yes_no_generic';
  return undefined;
}

export function isIdentityType(type: FieldType): boolean {
  return FIELD_TYPE_SPECS[type].identity;
}

/** Value for a field from the profile by rules, or undefined (TODO placeholders are never returned). */
export function resolveFromProfile(type: FieldType, profile: Profile, field: FieldContext): string | undefined {
  return FIELD_TYPE_SPECS[type].fromProfile(profile, field);
}
