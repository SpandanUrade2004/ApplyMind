// Tracker (section 13.2): five-column table or board, filters, and a drawer with everything about one application.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { BellRing, ChevronRight, KanbanSquare, Plus, Rows3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { EmptyState, Loading } from '@/components/ui/feedback';
import { Input, Segmented, Select } from '@/components/ui/form';
import { appTitle, CLOSED_STATUSES, dayLabel, dueFollowUps, filterApps, shortDate, type AppFilter } from '@/lib/applications';
import { TRACKS } from '@/lib/constants';
import { db } from '@/lib/db';
import { statusLabel, trackLabel } from '@/lib/labels';
import { formatDuration, mvpGate, MVP_APPLICATIONS, MVP_MEDIAN_SEC } from '@/lib/metrics';
import type { Application, AppStatus } from '@/lib/types';
import { cn } from '@/lib/utils';
import { appHref, FollowUpMenu, setStatus, STATUSES, StatusSelect, useNow } from '../appActions';
import { AddApplication } from './AddApplication';
import { ApplicationDrawer } from './ApplicationDrawer';
import { FormSummary } from './HomePage';

/** `itemId`: the application whose drawer is open, from the address. */
export function TrackerPage({ itemId }: { itemId?: string }) {
  const now = useNow();
  const apps = useLiveQuery(() => db.applications.orderBy('appliedOn').reverse().toArray(), []);
  const [view, setView] = useState<'table' | 'kanban'>('table');
  const [filter, setFilter] = useState<AppFilter>({});
  const [adding, setAdding] = useState(false);
  const [focusDate, setFocusDate] = useState(false);
  if (!apps) return <Loading />;
  const shown = filterApps(apps, filter);
  const due = dueFollowUps(apps, now);
  const sites = [...new Set(apps.map((a) => a.site))].sort();
  const pickDate = (id: string) => {
    setFocusDate(true);
    location.hash = appHref(id);
  };
  const add = (
    <Button variant={apps.length ? 'outline' : 'default'} onClick={() => setAdding(true)}>
      <Plus /> Add an application
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-semibold">Tracker</h1>
        {apps.length ? (
          <>
            {add}
            <Segmented
              label="View"
              options={[
                { value: 'table', label: 'Table', icon: <Rows3 /> },
                { value: 'kanban', label: 'Kanban', icon: <KanbanSquare /> },
              ]}
              value={view}
              onChange={setView}
            />
          </>
        ) : null}
      </div>

      {due.length ? (
        <Alert variant="warning" className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
          <span className="flex items-center gap-2 font-medium">
            <BellRing className="size-4" /> Follow up today
          </span>
          {due.map((a) => (
            <a key={a.id} href={appHref(a.id)} className="underline underline-offset-2">
              {appTitle(a)}
            </a>
          ))}
        </Alert>
      ) : null}

      {apps.length ? (
        <div className="flex flex-wrap gap-2">
          <Input className="w-48" placeholder="Search company, role, notes" value={filter.query ?? ''} onChange={(e) => setFilter({ ...filter, query: e.target.value })} aria-label="Search" />
          <Select className="w-36" aria-label="Filter by status" value={filter.status ?? ''} onChange={(e) => setFilter({ ...filter, status: (e.target.value || undefined) as AppStatus | undefined })}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </Select>
          <Select className="w-44" aria-label="Filter by site" value={filter.site ?? ''} onChange={(e) => setFilter({ ...filter, site: e.target.value || undefined })}>
            <option value="">All sites</option>
            {sites.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
          <Select className="w-36" aria-label="Filter by track" value={filter.track ?? ''} onChange={(e) => setFilter({ ...filter, track: e.target.value || undefined })}>
            <option value="">All tracks</option>
            {TRACKS.map((t) => (
              <option key={t} value={t}>
                {trackLabel(t)}
              </option>
            ))}
          </Select>
          <span className="self-center text-xs text-muted-foreground">
            {shown.length} of {apps.length}
          </span>
        </div>
      ) : (
        <EmptyState title="No applications yet" action={add}>
          Click Fill on a form, then submit it yourself: it is logged here. If a site’s submit button is not recognised, use
          “Mark as applied” in the side panel. Applications you sent another way can be added by hand.
        </EmptyState>
      )}

      {apps.length && !shown.length ? (
        <EmptyState
          title="No applications match"
          action={
            <Button size="sm" variant="outline" onClick={() => setFilter({})}>
              Clear filters
            </Button>
          }
        />
      ) : null}
      {shown.length ? view === 'table' ? <Table apps={shown} now={now} onPickDate={pickDate} /> : <Kanban apps={shown} now={now} unfold={filter.status} /> : null}
      {apps.length ? <FillTime apps={apps} /> : null}

      <AddApplication open={adding} onClose={() => setAdding(false)} />
      <ApplicationDrawer
        app={itemId ? apps.find((a) => a.id === itemId) : undefined}
        now={now}
        focusDate={focusDate}
        onClose={() => {
          setFocusDate(false);
          location.replace('#/tracker');
        }}
      />
    </div>
  );
}

/** Moves to Insights in Phase 6. */
function FillTime({ apps }: { apps: Application[] }) {
  const gate = mvpGate(apps);
  const stats = [
    ['Applications', `${gate.applications} / ${MVP_APPLICATIONS}`],
    ['Median fill time', gate.medianSec === undefined ? '—' : formatDuration(gate.medianSec)],
    ['Auto-fill rate', gate.autoFillRate === undefined ? '—' : `${Math.round(gate.autoFillRate * 100)}%`],
    ['Goal', gate.passed ? 'Reached' : 'In progress'],
  ];
  return (
    <section aria-label="Your fill time" className="mt-4 flex flex-col gap-2 border-t pt-4">
      <h2 className="font-semibold">Your fill time</h2>
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="max-w-prose text-xs text-muted-foreground">
        The goal: {MVP_APPLICATIONS} real applications with a median under {MVP_MEDIAN_SEC / 60} minutes, from the first Fill click to submit.
        Applications added by hand do not count. Delete test entries so they do not either.
      </p>
    </section>
  );
}

function Table({ apps, now, onPickDate }: { apps: Application[]; now: number; onPickDate: (id: string) => void }) {
  const th = 'px-3 py-2 font-normal';
  return (
    <div className="overflow-x-auto rounded-md border bg-surface">
      <table className="w-full min-w-160 table-fixed text-left text-sm">
        <thead className="border-b text-xs text-muted-foreground">
          <tr>
            <th className={th}>Role and company</th>
            <th className={cn(th, 'w-38')}>Status</th>
            <th className={cn(th, 'w-24')}>Applied</th>
            <th className={cn(th, 'w-44')}>Form</th>
            <th className={cn(th, 'w-32')}>Follow up</th>
          </tr>
        </thead>
        <tbody>
          {apps.map((a) => (
            <tr key={a.id} className="border-t first:border-t-0">
              <td className="px-3 py-2">
                <a href={appHref(a.id)} className="block truncate font-medium hover:underline">
                  {a.role || 'Role not known'}
                </a>
                <span className="block truncate text-xs text-muted-foreground">{[a.company, a.site].filter(Boolean).join(' · ')}</span>
              </td>
              <td className="px-3 py-2">
                <StatusSelect app={a} className="h-8" />
              </td>
              <td className="whitespace-nowrap px-3 py-2">{shortDate(a.appliedOn, now)}</td>
              <td className="px-3 py-2">
                <FormSummary app={a} />
              </td>
              <td className="px-3 py-2">
                <FollowUpMenu app={a} now={now} onPickDate={() => onPickDate(a.id)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Kanban({ apps, now, unfold }: { apps: Application[]; now: number; unfold?: AppStatus }) {
  const [opened, setOpened] = useState<AppStatus[]>([]);
  const column = (status: AppStatus, fold?: { open: boolean; toggle: () => void }) => (
    <Column key={status} status={status} apps={apps.filter((a) => a.status === status)} now={now} fold={fold} />
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[repeat(4,minmax(10rem,1fr))] gap-3 overflow-x-auto pb-1">
        {STATUSES.filter((s) => !CLOSED_STATUSES.includes(s)).map((s) => column(s))}
      </div>
      <div className="grid grid-cols-[repeat(3,minmax(10rem,1fr))] items-start gap-3 overflow-x-auto pb-1">
        {CLOSED_STATUSES.map((s) =>
          column(s, { open: opened.includes(s) || unfold === s, toggle: () => setOpened((o) => (o.includes(s) ? o.filter((x) => x !== s) : [...o, s])) }),
        )}
      </div>
    </div>
  );
}

/** One status. Cards can be dropped on it, also while it is folded. */
function Column({ status, apps, now, fold }: { status: AppStatus; apps: Application[]; now: number; fold?: { open: boolean; toggle: () => void } }) {
  const [over, setOver] = useState(false);
  const heading = (
    <>
      {statusLabel(status)} <span className="font-normal text-muted-foreground">{apps.length}</span>
    </>
  );
  return (
    <section
      aria-label={statusLabel(status)}
      className={cn('flex min-w-0 flex-col gap-2 border-t-2 pt-2', !fold && 'min-h-40', over && 'border-t-primary bg-muted')}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const id = e.dataTransfer.getData('text/plain');
        if (id) setStatus(id, status);
      }}
    >
      <h2 className="font-medium">
        {fold ? (
          <button type="button" aria-expanded={fold.open} onClick={fold.toggle} className="flex w-full cursor-pointer items-center gap-1.5 rounded-sm text-left hover:text-primary focus-visible:-outline-offset-2">
            <ChevronRight aria-hidden className={cn('size-4 transition-transform', fold.open && 'rotate-90')} />
            {heading}
          </button>
        ) : (
          <span className="flex items-center gap-1.5">{heading}</span>
        )}
      </h2>
      {(fold && !fold.open ? [] : apps).map((a) => (
        <article
          key={a.id}
          draggable
          onDragStart={(e) => e.dataTransfer.setData('text/plain', a.id)}
          className="flex cursor-grab flex-col gap-1 rounded-md border bg-surface p-2 text-xs"
        >
          <a href={appHref(a.id)} draggable={false} className="break-words text-sm font-medium hover:underline">
            {a.role || 'Role not known'}
          </a>
          <span className="break-words">{a.company || a.site}</span>
          <span className="text-muted-foreground">Applied {shortDate(a.appliedOn, now)}</span>
          {a.followUpOn ? <span className={dueFollowUps([a], now).length ? 'w-fit bg-check-tint px-1 font-medium' : 'text-muted-foreground'}>Follow up: {dayLabel(a.followUpOn, now)}</span> : null}
          {/* Keyboard and touch: dragging is optional. */}
          <StatusSelect app={a} className="mt-1 h-7 w-full px-2 py-0 text-xs" />
        </article>
      ))}
    </section>
  );
}
