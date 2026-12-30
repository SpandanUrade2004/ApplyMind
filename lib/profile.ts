// Profile import + "still TODO" detection (sections 13.3 and 17). Pure functions, unit-tested.
import { TODO_MARKER } from './constants';
import { profilePathLabel } from './labels';
import { profileImportSchema, profileSchema } from './schemas';
import type { Profile } from './types';

export type ParseResult = { ok: true; profile: Profile } | { ok: false; errors: string[] };

function formatIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string[] {
  return issues.slice(0, 20).map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`);
}

/** Parses an imported profile JSON file (e.g. data/profile.local.json). */
export function parseProfileJson(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`Not valid JSON: ${(e as Error).message}`] };
  }
  const res = profileImportSchema.safeParse(raw);
  if (!res.success) return { ok: false, errors: formatIssues(res.error.issues) };
  return { ok: true, profile: res.data };
}

export function validateProfile(profile: unknown): ParseResult {
  const res = profileSchema.safeParse(profile);
  if (!res.success) return { ok: false, errors: formatIssues(res.error.issues) };
  return { ok: true, profile: res.data };
}

export const isTodo = (v: unknown) => typeof v === 'string' && v.trim().toUpperCase() === TODO_MARKER;

/** Every string still set to "TODO", by path. */
function todoPaths(value: unknown, path: string, out: string[]): void {
  if (isTodo(value)) {
    out.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => todoPaths(v, `${path}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) todoPaths(v, path ? `${path}.${k}` : k, out);
  }
}

/**
 * Plain-words list of what the user still has to fill in. Empty = profile complete enough to use.
 * Covers literal "TODO" strings plus required-in-practice values that are missing.
 */
export function findProfileTodos(profile: Profile): string[] {
  const todos: string[] = [];
  todoPaths(profile, '', todos);
  const { identity: id, screeningDefaults: s } = profile;
  for (const k of ['fullName', 'email', 'phone', 'city', 'state'] as const) if (!id[k].trim()) todos.push(`identity.${k}`);
  if (!profile.education.length) todos.push('education (none added yet)');
  profile.education.forEach((e, i) => {
    if (!e.endYear) todos.push(`education[${i}].endYear`);
    if (!e.score.value) todos.push(`education[${i}].score`);
  });
  profile.experience.forEach((x, i) => !x.start && todos.push(`experience[${i}].start`));
  for (const list of ['experience', 'projects'] as const) {
    profile[list].forEach((x, i) => {
      if (!x.bullets.length) todos.push(`${list}[${i}].bullets`);
      x.bullets.forEach((b, j) => !b.text.trim() && todos.push(`${list}[${i}].bullets[${j}].text`));
    });
  }
  if (!profile.skills.length) todos.push('skills (none added yet)');
  if (s.expectedCtcLpa === undefined) todos.push('screeningDefaults.expectedCtcLpa');
  if (s.expectedStipendMonthlyInr === undefined) todos.push('screeningDefaults.expectedStipendMonthlyInr');
  if (!s.preferredCities.length) todos.push('screeningDefaults.preferredCities');
  if (s.willingToRelocate === undefined) todos.push('screeningDefaults.willingToRelocate');
  if (!s.workModes.length) todos.push('screeningDefaults.workModes');
  return todos;
}

export const EMPTY_PROFILE: Profile = {
  id: 'me',
  identity: { fullName: '', firstName: '', lastName: '', email: '', phone: '', city: '', state: '' },
  education: [],
  experience: [],
  projects: [],
  skills: [],
  screeningDefaults: { noticePeriodDays: 0, immediateJoiner: true, preferredCities: [], workModes: [], totalExperienceMonths: 0 },
  updatedAt: 0,
};

/** The Profile page's sections, in the order of its side list. */
export const PROFILE_SECTIONS = [
  { id: 'contact', label: 'Contact' },
  { id: 'education', label: 'Education' },
  { id: 'experience', label: 'Experience' },
  { id: 'projects', label: 'Projects' },
  { id: 'skills', label: 'Skills' },
  { id: 'preferences', label: 'Job preferences' },
  { id: 'more', label: 'More about you' },
] as const;
export type SectionId = (typeof PROFILE_SECTIONS)[number]['id'];

const SECTION_OF: Record<string, SectionId> = { identity: 'contact', screeningDefaults: 'preferences', education: 'education', experience: 'experience', projects: 'projects', skills: 'skills' };
/** The section a path such as `projects[0].bullets[1].text` belongs to. */
export const sectionOf = (path: string): SectionId => SECTION_OF[/^\w+/.exec(path)?.[0] ?? ''] ?? 'more';

/** Nothing entered in this section. Only sections people may leave empty are asked about. */
export function sectionEmpty(p: Profile, id: SectionId): boolean {
  if (id === 'more') return !p.certifications?.length && !p.languages?.length && !Object.keys(p.summaryByTrack ?? {}).length;
  return (id === 'experience' || id === 'projects') && !p[id].length;
}

export interface ProfileProblem {
  path: string;
  message: string;
}

const pathText = (path: PropertyKey[]) => path.map((p, i) => (typeof p === 'number' ? `[${p}]` : `${i ? '.' : ''}${String(p)}`)).join('');
const FIX: Array<[RegExp, string]> = [
  [/\.(start|end)$/, 'Pick a month.'],
  [/\.(dob|availableFrom)$/, 'Pick a date.'],
  [/\.outOf$/, 'Enter what the score is out of.'],
  [/(Lpa|Inr|Days|Months|value)$/, 'Enter a number, 0 or more.'],
  [/(Year|\.year)$/, 'Enter a year, like 2024.'],
];

/** What keeps this profile from being saved, in words, with the path of the field to fix. */
export function profileProblems(p: Profile): ProfileProblem[] {
  const out: ProfileProblem[] = [];
  const add = (path: string, message: string) => void (out.some((x) => x.path === path) || out.push({ path, message }));
  const res = profileSchema.safeParse(p);
  if (!res.success) {
    for (const issue of res.error.issues) {
      const path = pathText(issue.path);
      add(path, FIX.find(([re]) => re.test(path))?.[1] ?? (issue.code === 'too_small' ? 'Fill this in.' : issue.message));
    }
  }
  const year = (y: number | undefined) => y === undefined || (y >= 1950 && y <= 2100);
  p.education.forEach((e, i) => {
    if (!year(e.startYear)) add(`education[${i}].startYear`, 'Enter a year, like 2024.');
    if (!year(e.endYear)) add(`education[${i}].endYear`, 'Enter a year, like 2024.');
    else if (e.startYear !== undefined && year(e.startYear) && e.startYear > e.endYear) add(`education[${i}].endYear`, 'This is before the start year.');
    if (e.score.value > e.score.outOf) add(`education[${i}].score.value`, `This is more than ${e.score.outOf}, the highest possible score.`);
  });
  p.experience.forEach((x, i) => x.end && x.start && x.end < x.start && add(`experience[${i}].end`, 'This is before the start.'));
  return out;
}

export const problemText = (p: ProfileProblem): string => `${profilePathLabel(p.path)}: ${p.message}`;

const blank = (s: string | undefined) => !s?.trim();
const trimmed = <T>(value: T): T => {
  if (typeof value === 'string') return value.trim() as T;
  if (Array.isArray(value)) return value.map(trimmed) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trimmed(v)])) as T;
  return value;
};

/** Before saving: no stray spaces, no rows that were added and never filled in, first and last name taken from the full name. */
export function tidyProfile(profile: Profile): Profile {
  const p = trimmed(profile);
  const names = p.identity.fullName.split(/\s+/).filter(Boolean);
  return {
    ...p,
    identity: {
      ...p.identity,
      firstName: p.identity.firstName || (names[0] ?? ''),
      lastName: p.identity.lastName || (names.length > 1 ? names[names.length - 1]! : ''),
    },
    education: p.education.filter((e) => !(blank(e.institution) && blank(e.degree) && blank(e.branch) && blank(e.board) && !e.score.value)),
    experience: p.experience.filter((x) => !(blank(x.company) && blank(x.title) && !x.start && x.bullets.every((b) => blank(b.text)))),
    projects: p.projects.filter((x) => !(blank(x.name) && blank(x.link) && !x.tech.length && x.bullets.every((b) => blank(b.text)))),
    skills: p.skills.filter((s) => !blank(s.name)),
    ...(p.certifications ? { certifications: p.certifications.filter((c) => !blank(c.name) || !blank(c.issuer)) } : {}),
  };
}

/** Same content, whatever the order of the keys; a key set to undefined counts as absent. */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => sameData(x[k], y[k]));
}

/** Moves one item; an index outside the list changes nothing. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from === to || !(from in out) || !(to in out)) return out;
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}
