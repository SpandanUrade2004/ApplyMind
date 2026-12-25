// Tracker (section 13.1): table + kanban of applications, inline status, notes, follow-up dates, filters,
// fill metrics and the MVP gate.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { BellRing, ExternalLink, FileText, KanbanSquare, Rows3, StickyNote, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Select, Textarea } from '@/components/ui/form';
import { dueFollowUps, filterApps, fromDateInput, toDateInput, type AppFilter } from '@/lib/applications';
import { TRACKS } from '@/lib/constants';
import { db } from '@/lib/db';
import { formatDuration, mvpGate, MVP_APPLICATIONS, MVP_MEDIAN_SEC } from '@/lib/metrics';
import { appStatusSchema } from '@/lib/schemas';
import type { Application, AppStatus } from '@/lib/types';
import { deleteApplication } from '@/lib/undo';
import { cn } from '@/lib/utils';

const STATUSES = appStatusSchema.options;
const STATUS_STYLE: Record<AppStatus, string> = {
  applied: 'border-blue-300 text-blue-800',
  assessment: 'border-violet-300 text-violet-800',
  interview: 'border-amber-300 text-amber-800',
  offer: 'border-green-400 text-green-800',
  rejected: 'border-red-300 text-red-800',
  ghosted: 'border-border text-muted-foreground',
  withdrawn: 'border-border text-muted-foreground',
};
const pct = (n: number) => `${Math.round(n * 100)}%`;
const set = (id: string, patch: Partial<Application>) => void db.applications.update(id, patch);

export function TrackerPage() {
  const apps = useLiveQuery(() => db.applications.orderBy('appliedOn').reverse().toArray(), []);
  const [view, setView] = useState<'table' | 'kanban'>('table');
  const [filter, setFilter] = useState<AppFilter>({});
  const all = apps ?? [];
  const shown = filterApps(all, filter);
  const gate = mvpGate(all);
  const due = dueFollowUps(all, Date.now());
  const sites = [...new Set(all.map((a) => a.site))].sort();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Tracker</h1>
        <div className="flex gap-1" role="group" aria-label="View">
          <Button size="sm" variant={view === 'table' ? 'secondary' : 'ghost'} onClick={() => setView('table')} aria-pressed={view === 'table'}>
            <Rows3 /> Table
          </Button>
          <Button size="sm" variant={view === 'kanban' ? 'secondary' : 'ghost'} onClick={() => setView('kanban')} aria-pressed={view === 'kanban'}>
            <KanbanSquare /> Kanban
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>MVP gate</CardTitle>
          <CardDescription>
            {MVP_APPLICATIONS} real applications with a median fill time under {MVP_MEDIAN_SEC / 60} minutes, timed from the
            first Fill click to submit. Delete test entries so they do not count.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-6 text-sm">
          <Stat label="Applications" value={`${gate.applications} / ${MVP_APPLICATIONS}`} />
          <Stat label="Median fill time" value={gate.medianSec === undefined ? '—' : formatDuration(gate.medianSec)} />
          <Stat label="Auto-fill rate" value={gate.autoFillRate === undefined ? '—' : pct(gate.autoFillRate)} />
          <Stat label="Status" value={gate.passed ? 'Passed' : 'In progress'} />
        </CardContent>
      </Card>

      {due.length ? (
        <Alert variant="warning">
          <div className="flex items-center gap-2 font-medium">
            <BellRing className="size-4" /> Follow up today
          </div>
          <ul className="mt-1 list-inside list-disc text-xs">
            {due.map((a) => (
              <li key={a.id}>{[a.role, a.company].filter(Boolean).join(' at ') || a.site}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {all.length ? (
        <div className="flex flex-wrap gap-2">
          <Input className="w-56" placeholder="Search company, role, notes" value={filter.query ?? ''} onChange={(e) => setFilter({ ...filter, query: e.target.value })} aria-label="Search" />
          <Select className="w-40" aria-label="Filter by status" value={filter.status ?? ''} onChange={(e) => setFilter({ ...filter, status: (e.target.value || undefined) as AppStatus | undefined })}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
          <Select className="w-48" aria-label="Filter by site" value={filter.site ?? ''} onChange={(e) => setFilter({ ...filter, site: e.target.value || undefined })}>
            <option value="">All sites</option>
            {sites.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
          <Select className="w-44" aria-label="Filter by track" value={filter.track ?? ''} onChange={(e) => setFilter({ ...filter, track: e.target.value || undefined })}>
            <option value="">All tracks</option>
            {TRACKS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
          <span className="self-center text-xs text-muted-foreground">
            {shown.length} of {all.length}
          </span>
        </div>
      ) : (
        <p className="text-sm">
          No applications yet. Click Fill on a form, then submit it yourself: it is logged here. If a site’s submit button is
          not recognised, use “Mark as applied” in the side panel.
        </p>
      )}

      {view === 'table' ? <Table apps={shown} /> : <Kanban apps={shown} />}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );
}

function StatusSelect({ app, className }: { app: Application; className?: string }) {
  return (
    <Select className={cn('w-32', className)} value={app.status} aria-label="Status" onChange={(e) => set(app.id, { status: e.target.value as AppStatus })}>
      {STATUSES.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
    </Select>
  );
}

function Table({ apps }: { apps: Application[] }) {
  if (!apps.length) return null;
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-left text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-normal">Company / role</th>
            <th className="px-3 py-2 font-normal">Status</th>
            <th className="px-3 py-2 font-normal">Applied</th>
            <th className="px-3 py-2 font-normal">Match</th>
            <th className="px-3 py-2 font-normal">Fill time</th>
            <th className="px-3 py-2 font-normal">Auto-filled</th>
            <th className="px-3 py-2 font-normal">By you</th>
            <th className="px-3 py-2 font-normal">Follow up</th>
            <th className="px-3 py-2 font-normal" />
          </tr>
        </thead>
        <tbody>
          {apps.map((a) => (
            <Row key={a.id} app={a} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({ app }: { app: Application }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className="border-t align-top">
        <td className="px-3 py-2">
          {/* Saved on blur: names read from the page can be wrong or missing. */}
          <Input key={`c-${app.company}`} defaultValue={app.company} placeholder="Company" aria-label="Company" className="mb-1 h-8" onBlur={(e) => set(app.id, { company: e.target.value.trim() })} />
          <Input key={`r-${app.role}`} defaultValue={app.role} placeholder="Role" aria-label="Role" className="h-8" onBlur={(e) => set(app.id, { role: e.target.value.trim() })} />
          <div className="mt-1 text-xs text-muted-foreground">{app.site}</div>
        </td>
        <td className="px-3 py-2">
          <StatusSelect app={app} />
          <Select className="mt-1 h-8 w-32 text-xs" aria-label="Track" value={app.track ?? ''} onChange={(e) => set(app.id, { track: e.target.value || undefined })}>
            <option value="">no track</option>
            {TRACKS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </td>
        <td className="whitespace-nowrap px-3 py-2">{new Date(app.appliedOn).toLocaleDateString()}</td>
        <td className="px-3 py-2">{app.matchScore === undefined ? '—' : app.matchScore}</td>
        <td className="whitespace-nowrap px-3 py-2">{formatDuration(app.fillDurationSec)}</td>
        <td className="whitespace-nowrap px-3 py-2">
          {app.fieldsAutoFilled} / {app.fieldsTotal}
        </td>
        <td className="px-3 py-2">{app.fieldsUserEdited}</td>
        <td className="px-3 py-2">
          <Input type="date" className="h-8 w-36" aria-label="Follow-up date" value={toDateInput(app.followUpOn)} onChange={(e) => set(app.id, { followUpOn: fromDateInput(e.target.value) })} />
        </td>
        <td className="whitespace-nowrap px-3 py-2">
          <Button variant="ghost" size="icon" aria-label="Notes" aria-expanded={open} onClick={() => setOpen(!open)} className={app.notes ? 'text-primary' : undefined}>
            <StickyNote />
          </Button>
          {app.resumeVersionId ? (
            <a href="#/resumes" aria-label="Resume used" className="inline-flex h-9 w-9 items-center justify-center rounded-md hover:bg-muted">
              <FileText className="size-4" />
            </a>
          ) : null}
          <a href={app.url} target="_blank" rel="noreferrer" aria-label="Open the form" className="inline-flex h-9 w-9 items-center justify-center rounded-md hover:bg-muted">
            <ExternalLink className="size-4" />
          </a>
          <Button variant="ghost" size="icon" aria-label="Delete" onClick={() => void deleteApplication(app.id)}>
            <Trash2 />
          </Button>
        </td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={9} className="px-3 pb-3">
            <Textarea key={`n-${app.notes ?? ''}`} defaultValue={app.notes ?? ''} placeholder="Notes: interview rounds, contacts, what to prepare…" aria-label="Notes" onBlur={(e) => set(app.id, { notes: e.target.value.trim() || undefined })} />
            {app.jdText ? (
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer text-muted-foreground">Job description</summary>
                <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 font-sans">{app.jdText}</pre>
              </details>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

function Kanban({ apps }: { apps: Application[] }) {
  const [over, setOver] = useState<AppStatus | null>(null);
  if (!apps.length) return null;
  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {STATUSES.map((status) => {
        const col = apps.filter((a) => a.status === status);
        return (
          <section
            key={status}
            aria-label={status}
            className={cn('flex w-56 shrink-0 flex-col gap-2 rounded-md border bg-muted/40 p-2', over === status && 'ring-2 ring-ring')}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(status);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              setOver(null);
              const id = e.dataTransfer.getData('text/plain');
              if (id) set(id, { status });
            }}
          >
            <h2 className="flex items-center justify-between px-1 text-sm font-medium">
              {status} <Badge className={STATUS_STYLE[status]}>{col.length}</Badge>
            </h2>
            {col.map((a) => (
              <article
                key={a.id}
                draggable
                onDragStart={(e) => e.dataTransfer.setData('text/plain', a.id)}
                className="flex cursor-grab flex-col gap-1 rounded-md border bg-background p-2 text-xs shadow-xs"
              >
                <div className="text-sm font-medium">{a.role || '(role)'}</div>
                <div>{a.company || a.site}</div>
                <div className="text-muted-foreground">
                  {new Date(a.appliedOn).toLocaleDateString()} · {formatDuration(a.fillDurationSec)}
                  {a.followUpOn ? ` · follow up ${new Date(a.followUpOn).toLocaleDateString()}` : ''}
                  {a.matchScore !== undefined ? ` · match ${a.matchScore}` : ''}
                </div>
                {/* Keyboard and touch: dragging is optional. */}
                <StatusSelect app={a} className="h-7 w-full text-xs" />
              </article>
            ))}
          </section>
        );
      })}
    </div>
  );
}
