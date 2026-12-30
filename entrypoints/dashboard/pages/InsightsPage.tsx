// Insights (section 13.6): what changed first, then totals, fill time, applications per week, response rates and skills to learn.
import type { ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, Dot, Equal } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { EmptyState, Loading } from '@/components/ui/feedback';
import { db } from '@/lib/db';
import { headline, missingSkills, perWeek, responseRates, whatChanged, type Change, type Rate } from '@/lib/insights';
import { trackLabel } from '@/lib/labels';
import { formatDuration, mvpGate, MVP_APPLICATIONS, MVP_MEDIAN_SEC } from '@/lib/metrics';
import type { Application } from '@/lib/types';
import { useNow } from '../appActions';

// One measure per chart, so one colour throughout: the app's primary.
const MARK = 'var(--color-primary)';
const INK = 'var(--color-muted-foreground)';
const tick = { fill: INK, fontSize: 12 };
const week = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function InsightsPage() {
  const now = useNow();
  const apps = useLiveQuery(() => db.applications.toArray(), []);
  const versions = useLiveQuery(() => db.resumeVersions.toArray(), []);
  if (!apps || !versions) return <Loading />;
  const skills = missingSkills(versions);

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold">Insights</h1>
        <p className="text-sm text-muted-foreground">Worked out on this computer from your Tracker and saved resumes.</p>
      </div>
      {apps.length ? (
        <>
          <WhatChanged changes={whatChanged(apps, versions, now)} />
          <Totals apps={apps} />
          <PerWeek weeks={perWeek(apps, now)} />
          <div className="grid gap-8 lg:grid-cols-2">
            <Rates title="Moved forward, by site" rows={responseRates(apps, (a) => a.site)} />
            <Rates title="Moved forward, by track" rows={responseRates(apps, (a) => a.track && trackLabel(a.track))} />
          </div>
        </>
      ) : (
        <EmptyState title="No applications yet">Fill and submit a form, and your numbers will show up here.</EmptyState>
      )}
      {skills.length ? (
        <Section title="Skills to learn" hint="What jobs asked for that your profile does not have, by number of jobs you made a resume for.">
          <Bars data={skills.map((s) => ({ name: s.name, value: s.jobs, label: plural(s.jobs, 'job') }))} />
        </Section>
      ) : null}
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

const TREND = { up: ArrowUp, down: ArrowDown, same: Equal };

function WhatChanged({ changes }: { changes: Change[] }) {
  return (
    <Section title="What changed">
      <ul className="divide-y border-y">
        {changes.map((c) => {
          const Icon = c.trend ? TREND[c.trend] : Dot;
          return (
            <li key={c.id} className="flex items-start gap-2.5 py-2.5">
              <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              {c.text}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** All applications so far, and the goal for the time a form takes. */
function Totals({ apps }: { apps: Application[] }) {
  const h = headline(apps);
  const gate = mvpGate(apps);
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <Section title="So far">
        <Stats
          stats={[
            ['Applications', String(h.applications)],
            ['Moved forward', `${Math.round((h.responses / h.applications) * 100)}%`, `${h.responses} of ${h.applications}`],
          ]}
        />
      </Section>
      <Section title="Your fill time">
        <Stats
          stats={[
            ['Median, Fill to submit', gate.medianSec === undefined ? '–' : formatDuration(gate.medianSec)],
            ['Filled for you', gate.autoFillRate === undefined ? '–' : `${Math.round(gate.autoFillRate * 100)}%`, 'of all fields'],
          ]}
        />
        <p className="text-xs text-muted-foreground">
          {gate.passed ? 'Goal reached: ' : 'The goal: '}
          {MVP_APPLICATIONS} filled forms with a median under {MVP_MEDIAN_SEC / 60} minutes. You have {gate.applications}. Applications added by hand do not count.
        </p>
      </Section>
    </div>
  );
}

function Stats({ stats }: { stats: Array<[label: string, value: string, hint?: string]> }) {
  return (
    <dl className="flex flex-wrap gap-x-10 gap-y-3">
      {stats.map(([label, value, hint]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-2xl font-semibold">{value}</dd>
          {hint ? <dd className="text-xs text-muted-foreground">{hint}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

function PerWeek({ weeks }: { weeks: ReturnType<typeof perWeek> }) {
  return (
    <Section title="Applications per week" hint={`Last ${weeks.length} weeks, by the Monday each week starts.`}>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={weeks} margin={{ top: 8, right: 8, bottom: 0, left: -24 }}>
          <CartesianGrid vertical={false} stroke="var(--color-border)" />
          <XAxis dataKey="start" tickFormatter={week} tick={tick} tickLine={false} axisLine={{ stroke: 'var(--color-border)' }} minTickGap={16} />
          <YAxis allowDecimals={false} tick={tick} tickLine={false} axisLine={false} />
          <Tooltip cursor={{ fill: 'var(--color-muted)' }} content={({ active, payload }) => {
            const p = payload?.[0]?.payload as (typeof weeks)[number] | undefined;
            return active && p ? <Tip title={`Week of ${week(p.start)}`} text={plural(p.count, 'application')} /> : null;
          }} />
          <Bar dataKey="count" fill={MARK} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
      <details className="text-xs">
        <summary className="w-fit cursor-pointer text-muted-foreground">Show as a table</summary>
        <table className="mt-2">
          <tbody>
            {weeks.map((w) => (
              <tr key={w.start}>
                <th scope="row" className="pr-6 text-left font-normal">{week(w.start)}</th>
                <td className="text-right tabular-nums">{w.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Section>
  );
}

function Tip({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-md border bg-surface px-3 py-2 text-xs">
      <div className="text-muted-foreground">{title}</div>
      <div className="font-medium">{text}</div>
    </div>
  );
}

function Rates({ title, rows }: { title: string; rows: Rate[] }) {
  return (
    <Section title={title} hint="Share that reached an assessment, interview or offer.">
      <Bars data={rows.slice(0, 8).map((r) => ({ name: r.name, value: r.rate, label: `${r.rate}% (${r.responses} of ${r.total})` }))} max={100} />
    </Section>
  );
}

/** Horizontal bars; every bar carries its value as text, so nothing depends on hovering. */
function Bars({ data, max }: { data: Array<{ name: string; value: number; label: string }>; max?: number }) {
  return (
    <ResponsiveContainer width="100%" height={data.length * 32 + 8}>
      <BarChart data={data} layout="vertical" margin={{ top: 0, right: 92, bottom: 0, left: 0 }}>
        <XAxis type="number" hide domain={[0, max ?? 'dataMax']} />
        <YAxis type="category" dataKey="name" width={184} tickFormatter={(name: string) => (name.length > 26 ? `${name.slice(0, 25)}…` : name)} tick={tick} tickLine={false} axisLine={{ stroke: 'var(--color-border)' }} interval={0} />
        <Tooltip cursor={{ fill: 'var(--color-muted)' }} content={({ active, payload }) => {
          const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
          return active && p ? <Tip title={p.name} text={p.label} /> : null;
        }} />
        <Bar dataKey="value" fill={MARK} radius={[0, 4, 4, 0]} barSize={16} minPointSize={1} isAnimationActive={false}>
          <LabelList dataKey="label" position="right" fill="var(--color-foreground)" fontSize={12} />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
