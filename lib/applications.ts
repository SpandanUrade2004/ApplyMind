// Home and Tracker logic (section 13) and the duplicate warning (section 8.7). Pure; unit-tested.
import { siteKey } from './sites';
import type { Application, AppStatus } from './types';

/** No answer is expected any more. The board folds these away. */
export const CLOSED_STATUSES: readonly AppStatus[] = ['rejected', 'ghosted', 'withdrawn'];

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

/** Where an application added by hand was sent. */
export const MANUAL_SOURCES = ['LinkedIn', 'Email', 'Referral', 'Company website', 'Other'] as const;

export interface ManualEntry {
  role: string;
  company: string;
  source: string;
  /** Optional link to the job. */
  link: string;
  /** yyyy-mm-dd */
  appliedOn: string;
}

export function manualApplication(e: ManualEntry, id: string, now: number): { ok: true; app: Application } | { ok: false; error: string } {
  const [role, company, link] = [e.role.trim(), e.company.trim(), e.link.trim()];
  if (!role && !company) return { ok: false, error: 'Enter the role or the company.' };
  const url = link && !/^[a-z][a-z\d+.-]*:/i.test(link) ? `https://${link}` : link;
  if (url && !isWebLink(url)) return { ok: false, error: 'This link does not look right. Copy it from the address bar, or leave it empty.' };
  const day = fromDateInput(e.appliedOn);
  if (day === undefined) return { ok: false, error: 'Pick the day you applied.' };
  const today = toDateInput(now);
  if (e.appliedOn > today) return { ok: false, error: 'The day you applied cannot be in the future.' };
  const appliedOn = e.appliedOn === today ? now : day;
  return {
    ok: true,
    app: {
      id, company, role, site: e.source || siteKey(url), url, appliedOn, status: 'applied', manual: true, statusHistory: [{ status: 'applied', at: appliedOn }],
      fieldsTotal: 0, fieldsAutoFilled: 0, fieldsUserEdited: 0, fillDurationSec: 0,
    },
  };
}

/** Only web links are shown as links: rows can come from a backup file or be typed in. */
export function isWebLink(url: string): boolean {
  try {
    return /^https?:$/.test(new URL(url).protocol);
  } catch {
    return false;
  }
}

export const appTitle = (a: Pick<Application, 'role' | 'company' | 'site'>): string => [a.role, a.company].filter(Boolean).join(' at ') || `Application on ${a.site}`;

/** A status changed again this soon was a slip, or arrow keys passing through a list: it is not kept in the history. */
export const STATUS_SLIP_MS = 60_000;

/** The new status, with its line in the history. */
export function changeStatus(app: Pick<Application, 'status' | 'statusHistory' | 'appliedOn'>, status: AppStatus, now: number): Pick<Application, 'status' | 'statusHistory'> {
  // Before v2.0 only the current status was stored. "Applied" has a known time, others do not.
  const before = app.statusHistory?.length ? app.statusHistory : [{ status: app.status, at: app.status === 'applied' ? app.appliedOn : 0 }];
  if (status === app.status) return { status, statusHistory: before };
  const last = before.at(-1)!;
  const kept = before.length > 1 && now - last.at < STATUS_SLIP_MS ? before.slice(0, -1) : before;
  return { status, statusHistory: kept.at(-1)!.status === status ? kept : [...kept, { status, at: now }] };
}

/** Follow-ups due today or earlier, for open applications only, longest waiting first. */
export function dueFollowUps(apps: Application[], now: number): Application[] {
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  return pendingFollowUps(apps).filter((a) => a.followUpOn! <= endOfToday.getTime());
}

/** Every follow-up that still makes sense, soonest first. */
export function pendingFollowUps(apps: Application[]): Application[] {
  const done = new Set<AppStatus>(['offer', 'rejected', 'withdrawn']);
  return apps.filter((a) => a.followUpOn !== undefined && !done.has(a.status)).sort((a, b) => a.followUpOn! - b.followUpOn!);
}

/** The same hour as a date picked by hand, so both sort alike. */
export function inDays(days: number, now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 9).getTime();
}

/** "18 Dec", with the year when it is another one. */
export function shortDate(ms: number, now: number): string {
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
}

/** "Today", "Tomorrow", "Yesterday", or the date. */
export function dayLabel(ms: number, now: number): string {
  const near: Record<string, string> = { [toDateInput(now)]: 'Today', [toDateInput(inDays(1, now))]: 'Tomorrow', [toDateInput(inDays(-1, now))]: 'Yesterday' };
  return near[toDateInput(ms)] ?? shortDate(ms, now);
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
