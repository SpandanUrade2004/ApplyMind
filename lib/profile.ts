// Profile import + "still TODO" detection (sections 13.3 and 17). Pure functions, unit-tested.
import { TODO_MARKER } from './constants';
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

const isTodo = (v: unknown) => typeof v === 'string' && v.trim().toUpperCase() === TODO_MARKER;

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
  const s = profile.screeningDefaults;
  if (!profile.skills.length) todos.push('skills (none added yet)');
  if (s.expectedCtcLpa === undefined) todos.push('screeningDefaults.expectedCtcLpa');
  if (s.expectedStipendMonthlyInr === undefined) todos.push('screeningDefaults.expectedStipendMonthlyInr');
  if (!s.preferredCities.length) todos.push('screeningDefaults.preferredCities');
  if (s.willingToRelocate === undefined) todos.push('screeningDefaults.willingToRelocate');
  if (!s.workModes.length) todos.push('screeningDefaults.workModes');
  return todos;
}
