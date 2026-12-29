// Numbers for the Insights page (section 13.5). Pure; unit-tested.
import { autoFillRate, measured, median } from './metrics';
import type { Application, AppStatus, ResumeVersion } from './types';
import { canonical, normTerm } from './validator';

const WEEK_MS = 7 * 24 * 60 * 60_000;
/** The application moved forward. A rejection is not counted: it often comes without anyone having looked. */
const RESPONDED: ReadonlySet<AppStatus> = new Set(['assessment', 'interview', 'offer']);
export const responded = (a: Pick<Application, 'status'>) => RESPONDED.has(a.status);

export interface Rate {
  name: string;
  total: number;
  responses: number;
  /** 0–100 */
  rate: number;
}

/** Monday 00:00 local time of the week a moment falls in. */
export function weekStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

/** Applications per week, oldest first, with empty weeks included. */
export function perWeek(apps: Array<Pick<Application, 'appliedOn'>>, now: number, weeks = 12): Array<{ start: number; count: number }> {
  const counts = new Map<number, number>();
  for (const a of apps) counts.set(weekStart(a.appliedOn), (counts.get(weekStart(a.appliedOn)) ?? 0) + 1);
  // Noon mid-week, so a clock change never lands in the neighbouring week.
  const middle = weekStart(now) + 3.5 * 24 * 60 * 60_000;
  return Array.from({ length: weeks }, (_, i) => {
    const start = weekStart(middle - (weeks - 1 - i) * WEEK_MS);
    return { start, count: counts.get(start) ?? 0 };
  });
}

export function responseRates(apps: Application[], by: (a: Application) => string | undefined): Rate[] {
  const groups = new Map<string, Application[]>();
  for (const a of apps) groups.set(by(a) ?? 'No track', [...(groups.get(by(a) ?? 'No track') ?? []), a]);
  return [...groups]
    .map(([name, list]) => {
      const responses = list.filter(responded).length;
      return { name, total: list.length, responses, rate: Math.round((responses / list.length) * 100) };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

/** Skills asked for but not in the profile, by number of jobs. Several resumes for one job count once. */
export function missingSkills(versions: ResumeVersion[], top = 10): Array<{ name: string; jobs: number }> {
  const bySkill = new Map<string, { name: string; jobs: Set<string> }>();
  for (const v of [...versions].sort((a, b) => a.createdOn - b.createdOn)) {
    const job = (v.tailored as { job?: { company?: string; role?: string } } | undefined)?.job;
    const key = normTerm(`${job?.company ?? ''} ${job?.role ?? ''}`) || v.id;
    for (const skill of v.jdKeywords.missing) {
      const s = bySkill.get(canonical(skill)) ?? { name: skill, jobs: new Set<string>() };
      s.jobs.add(key);
      bySkill.set(canonical(skill), s);
    }
  }
  return [...bySkill.values()]
    .map((s) => ({ name: s.name, jobs: s.jobs.size }))
    .sort((a, b) => b.jobs - a.jobs || a.name.localeCompare(b.name))
    .slice(0, top);
}

export function headline(apps: Application[]) {
  return {
    applications: apps.length,
    responses: apps.filter(responded).length,
    medianSec: median(measured(apps).map((a) => a.fillDurationSec)),
    autoFill: autoFillRate(measured(apps)),
  };
}
