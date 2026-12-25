// Insights (section 13.5): applications per week, response rate by site and track, fill time, skills to learn.
import { useLiveQuery } from 'dexie-react-hooks';
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, Loading } from '@/components/ui/feedback';
import { db } from '@/lib/db';
import { headline, missingSkills, perWeek, responseRates, type Rate } from '@/lib/insights';
import { trackLabel } from '@/lib/labels';
import { formatDuration } from '@/lib/metrics';

// One measure per chart, so one colour throughout: the app's primary.
const MARK = 'var(--color-primary)';
const INK = 'var(--color-muted-foreground)';
const tick = { fill: INK, fontSize: 12 };
const week = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function InsightsPage() {
  const apps = useLiveQuery(() => db.applications.toArray(), []);
  const versions = useLiveQuery(() => db.resumeVersions.toArray(), []);
  if (!apps || !versions) return <Loading />;
  const h = headline(apps);
  const weeks = perWeek(apps, Date.now());
  const skills = missingSkills(versions);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Insights</h1>
        <p className="text-sm text-muted-foreground">Worked out on this computer from your Tracker and saved resumes.</p>
      </div>
      {!apps.length ? <EmptyState title="No applications yet">Fill and submit a form, and your numbers will show up here.</EmptyState> : null}
      {apps.length ? (
        <>
          <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Tile label="Applications" value={String(h.applications)} />
            <Tile label="Moved forward" value={`${Math.round((h.responses / h.applications) * 100)}%`} hint={`${h.responses} of ${h.applications}`} />
            <Tile label="Median fill time" value={h.medianSec === undefined ? '–' : formatDuration(h.medianSec)} />
            <Tile label="Filled for you" value={h.autoFill === undefined ? '–' : `${Math.round(h.autoFill * 100)}%`} hint="of all fields" />
          </dl>

          <Card role="region" aria-label="Applications per week">
            <CardHeader>
              <CardTitle>Applications per week</CardTitle>
              <CardDescription>Last {weeks.length} weeks, by the Monday each week starts.</CardDescription>
            </CardHeader>
            <CardContent>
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
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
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
            </CardContent>
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <RateCard title="Moved forward, by site" rows={responseRates(apps, (a) => a.site)} />
            <RateCard title="Moved forward, by track" rows={responseRates(apps, (a) => a.track && trackLabel(a.track))} />
          </div>
        </>
      ) : null}

      {skills.length ? (
        <Card role="region" aria-label="Skills to learn">
          <CardHeader>
            <CardTitle>Skills to learn</CardTitle>
            <CardDescription>What jobs asked for that your profile does not have, by number of jobs you made a resume for.</CardDescription>
          </CardHeader>
          <CardContent>
            <Bars data={skills.map((s) => ({ name: s.name, value: s.jobs, label: plural(s.jobs, 'job') }))} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold">{value}</dd>
      {hint ? <dd className="text-xs text-muted-foreground">{hint}</dd> : null}
    </Card>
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

function RateCard({ title, rows }: { title: string; rows: Rate[] }) {
  return (
    <Card role="region" aria-label={title}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>Share that reached an assessment, interview or offer.</CardDescription>
      </CardHeader>
      <CardContent>
        <Bars data={rows.slice(0, 8).map((r) => ({ name: r.name, value: r.rate, label: `${r.rate}% (${r.responses} of ${r.total})` }))} max={100} />
      </CardContent>
    </Card>
  );
}

/** Horizontal bars; every bar carries its value as text, so nothing depends on hovering. */
function Bars({ data, max }: { data: Array<{ name: string; value: number; label: string }>; max?: number }) {
  return (
    <ResponsiveContainer width="100%" height={data.length * 32 + 8}>
      <BarChart data={data} layout="vertical" margin={{ top: 0, right: 92, bottom: 0, left: 0 }}>
        <XAxis type="number" hide domain={[0, max ?? 'dataMax']} />
        <YAxis type="category" dataKey="name" width={184} tick={tick} tickLine={false} axisLine={{ stroke: 'var(--color-border)' }} interval={0} />
        <Tooltip cursor={{ fill: 'var(--color-muted)' }} content={({ active, payload }) => {
          const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
          return active && p ? <Tip title={p.name} text={p.label} /> : null;
        }} />
        <Bar dataKey="value" fill={MARK} radius={[0, 4, 4, 0]} barSize={16} isAnimationActive={false}>
          <LabelList dataKey="label" position="right" fill="var(--color-foreground)" fontSize={12} />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
