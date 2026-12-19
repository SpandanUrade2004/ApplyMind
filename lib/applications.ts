// Tracker logic (section 13.1) and the duplicate warning (section 8.7). Pure; unit-tested.
import type { Application, AppStatus } from './types';

export const DUPLICATE_WINDOW_MS = 60 * 24 * 60 * 60_000;

export interface AppFilter {
  status?: AppStatus;
  site?: string;
  track?: string;
  query?: string;
}

export function filterApps(apps: Application[], f: AppFilter): Application[] {
  const q = f.query?.trim().toLowerCase();
  return apps.filter(
    (a) =>
      (!f.status || a.status === f.status) &&
      (!f.site || a.site === f.site) &&
      (!f.track || a.track === f.track) &&
      (!q || [a.company, a.role, a.notes ?? '', a.site].some((t) => t.toLowerCase().includes(q))),
  );
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** An application to the same company and role (case and punctuation ignored) in the last 60 days. */
export function findDuplicate(apps: Application[], company: string | undefined, role: string | undefined, now: number): Application | undefined {
  if (!company?.trim() || !role?.trim()) return undefined;
  const c = norm(company);
  const r = norm(role);
  return apps
    .filter((a) => norm(a.company) === c && norm(a.role) === r && now - a.appliedOn < DUPLICATE_WINDOW_MS)
    .sort((a, b) => b.appliedOn - a.appliedOn)[0];
}

/** Follow-ups due today or earlier, for open applications only. */
export function dueFollowUps(apps: Application[], now: number): Application[] {
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  const closed = new Set<AppStatus>(['offer', 'rejected', 'withdrawn']);
  return apps.filter((a) => a.followUpOn !== undefined && a.followUpOn <= endOfToday.getTime() && !closed.has(a.status));
}

/** yyyy-mm-dd in local time, for <input type="date">. */
export function toDateInput(ms: number | undefined): string {
  if (ms === undefined) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function fromDateInput(v: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 9).getTime() : undefined;
}
