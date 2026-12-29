// What Home, the Tracker table, the board and the drawer all do with an application.
import { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Select } from '@/components/ui/form';
import { Menu, type MenuItem } from '@/components/ui/popover';
import { changeStatus, dayLabel, dueFollowUps, inDays } from '@/lib/applications';
import { db } from '@/lib/db';
import { statusLabel } from '@/lib/labels';
import { appStatusSchema } from '@/lib/schemas';
import type { Application, AppStatus } from '@/lib/types';
import { cn } from '@/lib/utils';

export const STATUSES = appStatusSchema.options;

export const setApp = (id: string, patch: Partial<Application>) => void db.applications.update(id, patch);
export const setStatus = (id: string, status: AppStatus) =>
  void db.applications.where('id').equals(id).modify((a) => void Object.assign(a, changeStatus(a, status, Date.now())));

/** The address of one application; the Tracker opens its drawer. */
export const appHref = (id: string) => `#/tracker/${encodeURIComponent(id)}`;

/** The time now, read again when you come back to the tab: a dashboard left open overnight shows today's follow-ups. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const update = () => !document.hidden && setNow(Date.now());
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
    };
  }, []);
  return now;
}

export function StatusSelect({ app, className }: { app: Application; className?: string }) {
  return (
    <Select className={cn('w-32', className)} value={app.status} aria-label="Status" onChange={(e) => setStatus(app.id, e.target.value as AppStatus)}>
      {STATUSES.map((s) => (
        <option key={s} value={s}>
          {statusLabel(s)}
        </option>
      ))}
    </Select>
  );
}

/** The follow-up date as a button, with the quick choices behind it. */
export function FollowUpMenu({ app, now, onPickDate }: { app: Application; now: number; onPickDate: () => void }) {
  const due = dueFollowUps([app], now).length > 0;
  const text = app.followUpOn === undefined ? 'Not set' : dayLabel(app.followUpOn, now);
  const items: MenuItem[] = [
    { label: 'In 3 days', onSelect: () => setApp(app.id, { followUpOn: inDays(3, Date.now()) }) },
    { label: 'In a week', onSelect: () => setApp(app.id, { followUpOn: inDays(7, Date.now()) }) },
    { label: 'Pick a date…', onSelect: onPickDate },
    ...(app.followUpOn === undefined ? [] : [{ label: 'No follow-up', onSelect: () => setApp(app.id, { followUpOn: undefined }) }]),
  ];
  return (
    <Menu
      label={`Follow-up: ${text}${due ? ', due' : ''}`}
      items={items}
      size="sm"
      className={cn('-ml-2 w-auto px-2 text-sm font-normal', app.followUpOn === undefined && 'text-muted-foreground', due && 'bg-check-tint font-medium text-foreground')}
    >
      {due ? <CalendarClock /> : null}
      {text}
    </Menu>
  );
}
