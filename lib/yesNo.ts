// Yes/no questions the profile can answer (section 8.2 step 1): work mode, joining time, CGPA cut-offs and finished
// degrees. Deterministic, always shown as a suggestion, and silent whenever the question says more than we can check.
import { sameCountry } from './countries';
import { countryOf, educationLevel } from './fieldTypes';
import { placesIn } from './guard';
import { ageOn } from './infer';
import { claimId, normTerm, profileTerms } from './validator';
import type { EducationEntry, Profile } from './types';

/** Month (1–12) after which a degree ending this year counts as completed (Indian courses end by May–July). */
const COURSE_END_MONTH = 7;

export function courseDone(e: Pick<EducationEntry, 'endYear'>, now: Date = new Date()): boolean {
  const year = now.getFullYear();
  return e.endYear < year || (e.endYear === year && now.getMonth() + 1 >= COURSE_END_MONTH);
}

export interface YesNoAnswer {
  value: 'Yes' | 'No';
  why: string;
}

const yes = (why: string): YesNoAnswer => ({ value: 'Yes', why });
const no = (why: string): YesNoAnswer => ({ value: 'No', why });

const NEGATED = /\b(not|unable|unwilling|don'?t|can'?t|cannot|won'?t|problem|issues?|objections?|constraints?)\b/i;

const MODES = [
  { mode: 'remote', re: /\b(remote(ly)?|work(ing)?\s*from\s*home|wfh)\b/i },
  { mode: 'hybrid', re: /\bhybrid\b/i },
  { mode: 'onsite', re: /\b(on-?\s?site|in-?\s?office|in-?person|wfo|(from|at|in)\s+(the\s+|our\s+)?([\w-]+\s+){0,2}office)\b/i },
] as const;
const ACCEPTS = /\b(comfortable|ok(ay)?|willing|open|able|ready|can\s+you|available|prefer|fine|happy)\b/i;

function workMode(p: Profile, q: string): YesNoAnswer | undefined {
  if (!ACCEPTS.test(q) || /\b(experience|worked|interview|laptop|internet|night|shifts?|weekends?|travel)\b/i.test(q)) return undefined;
  const asked = MODES.filter((m) => m.re.test(q));
  const mine = p.screeningDefaults.workModes;
  if (asked.length !== 1 || !mine.length) return undefined;
  const { mode } = asked[0]!;
  if (!mine.includes(mode)) return no(`${mode} is not among your work modes`);
  if (mode === 'remote') return yes('remote is among your work modes');
  // An office in a named place also asks about that place; one we do not know is the user's call.
  const places = placesIn(q).filter((x) => !['remote', 'onsite'].includes(x));
  const named = /\b(?:our|the|in|from|at)\s+(?:our\s+|the\s+)?(?!Hybrid|Remote|On|In)[A-Z][A-Za-z]+/.test(q);
  if (!places.length) return named ? undefined : yes(`${mode} is among your work modes`);
  const known = placesIn([p.identity.city, ...p.screeningDefaults.preferredCities].join(', '));
  if (places.every((x) => known.includes(x))) return yes(`${mode} is among your work modes, and the city is on your list`);
  return p.screeningDefaults.willingToRelocate ? yes('you are willing to relocate') : undefined;
}

/** "Are you currently based in Bengaluru?" */
function basedIn(p: Profile, q: string): YesNoAnswer | undefined {
  const m = /^\W*(are|do)\s*you\s*(currently\s*)?(based|located|living|residing|staying|live|reside|stay)\s*(out\s*of|in|at|near)\b(.*)$/i.exec(q);
  const asked = placesIn(m?.[5] ?? '');
  // More words than the place itself ("…or willing to move") make it another question.
  if (!m || asked.length !== 1 || /\b(or|and|willing|open|relocat\w*)\b/i.test(m[5]!)) return undefined;
  const place = asked[0]!;
  if (place === 'india') return countryOf(p) === 'India' ? yes('your profile says India') : undefined;
  const mine = placesIn(p.identity.city);
  if (!mine.length) return undefined;
  return mine.includes(place) ? yes(`you live in ${p.identity.city}`) : no(`you live in ${p.identity.city}`);
}

const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: 30 };

function joining(p: Profile, q: string): YesNoAnswer | undefined {
  const days = p.screeningDefaults.noticePeriodDays;
  if (!/\b(join|start|notice\s*period|on-?\s?board)/i.test(q)) return undefined;
  const m = /(\d+)\s*(?:-|\s)?\s*(day|week|month)s?/i.exec(q);
  if (m) {
    const limit = Number(m[1]) * UNIT_DAYS[m[2]!.toLowerCase()]!;
    if (!/\b(within|in|under|less|at\s*most|up\s*to|max(imum)?|or\s*(less|fewer|earlier|sooner))\b/i.test(q) || /\bmore\b/i.test(q)) return undefined;
    // "Can you do a 6 month internship starting in 15 days?" has two numbers: too much to check.
    if ((q.match(/\d+/g) ?? []).length > 1) return undefined;
    return days <= limit ? yes(`your notice period is ${days} days`) : no(`your notice period is ${days} days`);
  }
  if (/^\W*(do\s*you\s*have|is\s*there|are\s*you\s*(currently\s*)?serving)\s*(an?|any|your)?\s*notice\s*period\W*$/i.test(q)) {
    return days > 0 ? yes(`your notice period is ${days} days`) : no('you have no notice period');
  }
  return undefined;
}

function cutOff(p: Profile, q: string): YesNoAnswer | undefined {
  const cgpa = /\b(c?gpa|cpi)\b/i.test(q);
  if (!cgpa && !/(percent|%)/i.test(q)) return undefined;
  // "60% throughout" and "in 10th, 12th and graduation" ask about several scores.
  if (/\b(throughout|10th|12th|x(th|ii)?|hsc|ssc|all|and|each)\b/i.test(q)) return undefined;
  const m = /(?:(above|more\s*than|greater\s*than|over|>)|(at\s*least|minimum(?:\s*of)?|min\.?|>=|≥))\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:%|cgpa|percent)?\s*(?:\+|(?:or|and|&)\s*(?:above|more|higher))/i.exec(q);
  if (!m) return undefined;
  const limit = Number(m[3] ?? m[4]);
  const level = educationLevel(q);
  const score = p.education.find((e) => e.level === level)?.score;
  if (!score?.value || (cgpa ? score.kind !== 'cgpa' || score.outOf !== 10 : score.kind !== 'percentage')) return undefined;
  const ok = m[1] ? score.value > limit : score.value >= limit;
  return ok ? yes(`your score is ${score.value}`) : no(`your score is ${score.value}`);
}

function degree(p: Profile, q: string, now: Date): YesNoAnswer | undefined {
  // Only the plain question; "a degree in Design" or "an MBA" needs the user.
  const plain =
    /^\W*(have\s*you\s*(already\s*)?(completed|finished)|did\s*you\s*complete|do\s*you\s*(have|hold)|are\s*you)\s*(your|an?|the)?\s*(graduate|graduation|graduated|bachelor'?s?|under\s*-?graduat\w*|b\.?\s?tech)\s*(degree|course|studies)?\W*$/i;
  const m = plain.exec(q);
  const ug = p.education.find((e) => e.level === 'ug');
  if (!m || !ug) return undefined;
  if (/b\.?\s?tech/i.test(m[0]) && !/b\.?\s?tech/i.test(ug.degree ?? '')) return undefined;
  return courseDone(ug, now) ? yes(`your degree ended in ${ug.endYear}`) : no(`your degree ends in ${ug.endYear}`);
}

/** "Are you an Indian citizen?", "Are you a citizen of India?", "Do you hold Indian nationality?" and nothing more. */
function citizen(p: Profile, q: string): YesNoAnswer | undefined {
  const m =
    /^\W*(?:are\s*you|do\s*you\s*(?:have|hold))\s*(?:currently\s*)?(?:(?:an?|the)\s+)?(?:(?:citizen|national|citizenship|nationality)\s*(?:of|in)\s*(?:the\s+)?(.+?)|(.+?)\s*(?:citizen|national|citizenship|nationality))\W*$/i.exec(q);
  const asked = m?.[1] ?? m?.[2];
  if (!asked) return undefined;
  const own = p.identity.nationality?.trim();
  if (own && !/^todo$/i.test(own)) {
    const same = sameCountry(asked, own);
    return same === undefined ? undefined : same ? yes(`your profile says ${own}`) : no(`your profile says ${own}`);
  }
  // Only the country is known: enough to suggest its own citizenship, not to rule out another one.
  const country = countryOf(p);
  return country && sameCountry(asked, country) ? yes(`your country is ${country}`) : undefined;
}

const listed = (s: string) => s.replace(/[?.!*\s]+$/, '').split(/\s*(?:,|\/|&|\band\b|\bor\b)\s*/i).map((x) => x.replace(/^(the|a|an|any|basic|using|in|with)\s+/i, '').replace(/\s+(programming|languages?|framework|tools?|database)$/i, '').trim()).filter(Boolean);
/** "Python and SQL" needs both, "Python or R" one of them. */
const has = (asked: string, known: (x: string) => boolean): boolean => {
  const all = listed(asked);
  return all.length > 0 && (/\bor\b|\//i.test(asked) && !/\band\b/i.test(asked) ? all.some(known) : all.every(known));
};

/** "Do you speak Hindi?", "Are you fluent in English?" Not on the list is no proof of "No". */
function speaks(p: Profile, q: string): YesNoAnswer | undefined {
  const m = /^\W*(?:(?:do|can)\s*you\s*(?:fluently\s*)?(?:speak|read|write|understand|know|converse\s*in)|are\s*you\s*(?:fluent|proficient|comfortable)\s*(?:in|with|speaking))\s+(.+)$/i.exec(q);
  const mine = (p.languages ?? []).map((l) => normTerm(l.replace(/[(:–-].*$/, '')));
  return m && has(m[1]!.replace(/\s+fluently/i, ''), (x) => mine.includes(normTerm(x))) ? yes('it is among your languages') : undefined;
}

/** "Do you have experience with Python?" for skills the profile names, and nothing more (no years, no "production"). */
function knowsSkill(p: Profile, q: string): YesNoAnswer | undefined {
  const m =
    /^\W*(?:do\s*you\s*have\s*(?:(?:any|some|prior|previous|hands-?\s?on|working|practical|basic|good)\s+)*(?:experience|knowledge|exposure|familiarity|understanding)\s*(?:with|in|of|on|using|to)|do\s*you\s*know(?:\s*how\s*to\s*use)?|are\s*you\s*(?:familiar|proficient|comfortable|experienced|skilled)\s*(?:with|in|using)|have\s*you\s*(?:ever\s*)?(?:worked\s*with|used))\s+(.+)$/i.exec(q);
  if (!m) return undefined;
  const mine = new Set(profileTerms(p).map((t) => claimId(t.said)));
  return has(m[1]!, (x) => mine.has(claimId(x))) ? yes('it is in your profile') : undefined;
}

/** "Are you 18 years or older?" */
function oldEnough(p: Profile, q: string, now: Date): YesNoAnswer | undefined {
  const m = /^\W*are\s*you\s*(at\s*least|above|over|older\s*than)?\s*(?:the\s*age\s*of\s*)?(\d{2})\+?\s*(?:years?)?\s*(?:of\s*age|old)?\s*(or\s*(?:above|over|older|more))?\W*$/i.exec(q);
  const age = ageOn(p.identity.dob, now);
  if (!m || age === undefined || (!m[1] && !m[3])) return undefined;
  const limit = Number(m[2]);
  // "Over 18" is used for "18 or older" on most forms; on the birthday itself the user decides.
  if (age === limit && /above|over|older/i.test(m[1] ?? '') && !m[3]) return undefined;
  return age >= limit ? yes('from your date of birth') : no('from your date of birth');
}

/** "Are you currently a student?", "Are you a fresher?" */
function stage(p: Profile, q: string, now: Date): YesNoAnswer | undefined {
  const top = p.education.find((e) => e.level === 'pg') ?? p.education.find((e) => e.level === 'ug');
  if (top && /^\W*are\s*you\s*(currently\s*|presently\s*|still\s*)?(an?\s*)?((college|university|full-?\s?time)\s*)?(student|studying|enrolled\s*in\s*(an?\s*)?(college|university|degree(\s*program(me)?)?))\W*$/i.test(q)) {
    return courseDone(top, now) ? no(`your degree ended in ${top.endYear}`) : yes(`your degree ends in ${top.endYear}`);
  }
  if (/^\W*are\s*you\s*(currently\s*)?a\s*fresher\W*$/i.test(q)) {
    return p.screeningDefaults.totalExperienceMonths === 0 ? yes('your profile has no full-time experience') : undefined;
  }
  return undefined;
}

/** The answer the profile gives, or undefined when the question needs the user. */
export function answerYesNo(label: string, profile: Profile, now: Date = new Date()): YesNoAnswer | undefined {
  const q = label.replace(/\s+/g, ' ').trim();
  if (NEGATED.test(q)) return undefined; // "Do you have any issue working from office?" flips the answer
  return workMode(profile, q) ?? basedIn(profile, q) ?? citizen(profile, q) ?? speaks(profile, q) ?? knowsSkill(profile, q) ?? oldEnough(profile, q, now) ?? stage(profile, q, now) ?? joining(profile, q) ?? cutOff(profile, q) ?? degree(profile, q, now);
}
