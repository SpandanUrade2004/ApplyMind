// Answers that follow from the profile although no field asks for that fact by name (section 8.2 step 1): age from the date
// of birth, time zone and currency from the country. Deterministic, and always shown as a suggestion.
import { countryOf, LEGAL_QUESTION, type FieldContext } from './fieldTypes';
import { formatValue } from './formatter';
import type { Profile, ScannedField } from './types';

/** Full years since a YYYY-MM-DD date. */
export function ageOn(dob: string | undefined, now: Date): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob ?? '');
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const years = now.getFullYear() - y - (now.getMonth() + 1 < mo || (now.getMonth() + 1 === mo && now.getDate() < d) ? 1 : 0);
  return years >= 0 && years < 120 ? years : undefined;
}

const AGE = /^\W*((what\s*is\s*)?(your\s*)?(current\s*)?age(\s*\(?\s*(in\s*)?years\s*\)?)?|how\s*old\s*are\s*you)\W*$/i;
const TIME_ZONE = /^\W*(what\s*is\s*|which\s*|select\s*)?(your\s*)?(current\s*|local\s*)?time\s*-?\s*zone(\s*(are\s*you\s*in|do\s*you\s*live\s*in))?\W*$/i;
const CURRENCY = /^\W*(your\s*|preferred\s*|salary\s*|local\s*|ctc\s*)*currency\W*$/i;

export interface Inferred {
  value: string;
  why: string;
}

export function infer(field: ScannedField, p: Profile, now: Date = new Date()): Inferred | undefined {
  const label = field.label.replace(/[*✱]/g, ' ').replace(/\s+/g, ' ').trim();
  if (AGE.test(label)) {
    const age = ageOn(p.identity.dob, now);
    const fit = age === undefined ? undefined : formatValue('unknown', String(age), field);
    return fit?.ok ? { value: fit.value, why: 'from your date of birth' } : undefined;
  }
  if (countryOf(p) !== 'India') return undefined;
  const pick = (text: string, tests: RegExp[], why: string): Inferred | undefined => {
    if (!field.options?.length) return field.kind === 'text' ? { value: text, why } : undefined;
    for (const re of tests) {
      const hits = field.options.filter((o) => re.test(o));
      if (hits.length === 1) return { value: hits[0]!, why };
    }
    return undefined;
  };
  // "IST" is also Irish and Israeli time, so it counts only when nothing clearer is offered.
  if (TIME_ZONE.test(label)) return pick('IST (UTC+05:30)', [/\b(kolkata|calcutta|new delhi|mumbai|india)\b/i, /\+\s*0?5[:.]30/, /\bIST\b/], 'from your country');
  if (CURRENCY.test(label)) return pick('INR', [/\bINR\b|₹|indian\s*rupees?/i], 'from your country');
  return undefined;
}

/** Only the user can say these, whatever the profile holds: the AI is never asked. */
const PERSONAL =
  /\b(gender|sex(ual)?|pronouns?|disab\w*|veteran|military|race|racial|ethnic\w*|hispanic|latin[oax]|caste|obc|religio\w*|marital|married|pregnan\w*|criminal|convict\w*|arrest\w*|offen[cs]es?|lawsuit|medical|health|vaccin\w*|illness|salary|ctc|compensation|stipend|pay|package|remuneration|relatives?|referr\w*|know\s*any(one|body)|applied\s*(before|previously|earlier|to|with|for)|previously\s*(applied|worked|employed|interviewed)|interviewed|worked\s*(for|at|with)\s*(us|our|this)|agree\w*|consent|certify|declar\w*|acknowledg\w*|confirm|passport|aadhaar|pan\b|citizen\w*|national(ity)?|hear\s*about|bond|notice|reloca\w*|other\s*offers?|date|when)\b/i;
/** Health, pay, legal status, identity… */
export const isPersonal = (f: FieldContext): boolean => [LEGAL_QUESTION, PERSONAL].some((re) => re.test(`${f.label} ${f.helperText ?? ''}`));

/** Facts say what was done, not for how long or how well. */
const MEASURED = /\b(how\s*(many|much|long|well|good|often)|number\s*of|years?|months?|rate|rating|scale|level\s*of|out\s*of|1\s*[-–to]+\s*(5|10))\b/i;

/** May the AI answer this from the profile's facts? */
export function answerableFromFacts(f: FieldContext): boolean {
  return f.label.trim().length > 3 && !isPersonal(f) && !MEASURED.test(f.label);
}
