// Numbers for the Insights page (section 13.5). Pure; unit-tested.
import { autoFillRate, formatDuration, measured, median } from './metrics';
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
  return { applications: apps.length, responses: apps.filter(responded).length };
}

const PERIOD_MS = 4 * WEEK_MS;
/** Fewer filled forms than this in a period say nothing about a trend. */
const ENOUGH = 3;

export interface Change {
  id: 'sent' | 'forward' | 'time' | 'filled' | 'skill';
  text: string;
  /** Which way the number went since the four weeks before, when they can be compared. */
  trend?: 'up' | 'down' | 'same';
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const trendOf = (now: number, before: number) => (now > before ? 'up' : now < before ? 'down' : 'same');

/** The last four weeks in sentences, against the four weeks before where both have enough to compare. */
export function whatChanged(apps: Application[], versions: ResumeVersion[], now: number): Change[] {
  const start = now - PERIOD_MS;
  const inNow = (t: number) => t > start && t <= now;
  const inBefore = (t: number) => t > start - PERIOD_MS && t <= start;
  const [recent, before] = [apps.filter((a) => inNow(a.appliedOn)), apps.filter((a) => inBefore(a.appliedOn))];
  const out: Change[] = [];

  const [n, m] = [recent.length, before.length];
  const sent = n ? `You sent ${plural(n, 'application')} in the last 4 weeks` : 'You sent no applications in the last 4 weeks';
  if (!m) out.push({ id: 'sent', text: `${sent}.` });
  else out.push({ id: 'sent', trend: trendOf(n, m), text: n === m ? `${sent}, as many as in the 4 weeks before.` : `${sent}, ${Math.abs(n - m)} ${n > m ? 'more' : 'fewer'} than in the 4 weeks before.` });

  // When each application first moved forward. Dates are only known for changes made in v2.0 or later.
  const moved = apps.flatMap((a) => (a.statusHistory ?? []).find((h) => h.at > 0 && RESPONDED.has(h.status))?.at ?? []);
  const forward = moved.filter(inNow).length;
  if (forward) out.push({ id: 'forward', text: `${plural(forward, 'application')} reached an assessment, interview or offer in that time.` });

  const [filled, filledBefore] = [measured(recent), measured(before)];
  const compare = filled.length >= ENOUGH && filledBefore.length >= ENOUGH;
  if (filled.length >= ENOUGH) {
    const [sec, was] = [median(filled.map((a) => a.fillDurationSec))!, median(filledBefore.map((a) => a.fillDurationSec))];
    const time = `Your median fill time was ${formatDuration(sec)}`;
    // Under 5 seconds is the same.
    if (!compare || was === undefined) out.push({ id: 'time', text: `${time}.` });
    else if (Math.abs(sec - was) < 5) out.push({ id: 'time', trend: 'same', text: `${time}, about the same as before.` });
    else out.push({ id: 'time', trend: trendOf(sec, was), text: `${time}, ${formatDuration(Math.abs(sec - was))} ${sec < was ? 'faster' : 'slower'} than before.` });

    const [rate, rateBefore] = [filled, filledBefore].map((l) => autoFillRate(l)).map((r) => (r === undefined ? undefined : Math.round(r * 100)));
    if (rate !== undefined) {
      const share = `ApplyMind filled ${rate}% of the fields`;
      if (!compare || rateBefore === undefined) out.push({ id: 'filled', text: `${share}.` });
      else out.push({ id: 'filled', trend: trendOf(rate, rateBefore), text: rate === rateBefore ? `${share}, the same as before.` : `${share}, ${rate > rateBefore ? 'up' : 'down'} from ${rateBefore}%.` });
    }
  }

  const skill = missingSkills(versions.filter((v) => inNow(v.createdOn)), 1)[0];
  if (skill && skill.jobs > 1) out.push({ id: 'skill', text: `${skill.name} was missing most often: ${plural(skill.jobs, 'job')} you made a resume for asked for it.` });
  return out;
}
