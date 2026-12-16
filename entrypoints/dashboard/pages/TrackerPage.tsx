// Tracker (section 13.1), week 5 version: the application log with fill metrics and the MVP gate.
// Kanban, filters, notes and follow-up dates arrive in week 6.
import { useLiveQuery } from 'dexie-react-hooks';
import { ExternalLink, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/form';
import { db } from '@/lib/db';
import { formatDuration, mvpGate, MVP_APPLICATIONS, MVP_MEDIAN_SEC } from '@/lib/metrics';
import { appStatusSchema } from '@/lib/schemas';
import type { Application, AppStatus } from '@/lib/types';

const pct = (n: number) => `${Math.round(n * 100)}%`;

export function TrackerPage() {
  const apps = useLiveQuery(() => db.applications.orderBy('appliedOn').reverse().toArray(), []);
  const gate = mvpGate(apps ?? []);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Tracker</h1>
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

      {apps?.length === 0 ? (
        <p className="text-sm">
          No applications yet. Click Fill on a form, then submit it yourself: it is logged here. If a site’s submit button is
          not recognised, use “Mark as applied” in the side panel.
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {apps?.map((a) => (
          <Row key={a.id} app={a} />
        ))}
      </ul>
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

function Row({ app }: { app: Application }) {
  const set = (patch: Partial<Application>) => void db.applications.update(app.id, patch);
  const name = [app.role, app.company].filter(Boolean).join(' at ') || app.site;
  return (
    <li className="flex flex-col gap-2 rounded-md border px-3 py-2 text-sm">
      <div className="flex items-center gap-2">
        {/* Saved on blur: names read from the page can be wrong or missing. */}
        <Input key={`c-${app.company}`} defaultValue={app.company} placeholder="Company" aria-label="Company" onBlur={(e) => set({ company: e.target.value.trim() })} />
        <Input key={`r-${app.role}`} defaultValue={app.role} placeholder="Role" aria-label="Role" onBlur={(e) => set({ role: e.target.value.trim() })} />
        <Select value={app.status} aria-label="Status" onChange={(e) => set({ status: e.target.value as AppStatus })}>
          {appStatusSchema.options.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Button variant="ghost" size="sm" aria-label={`Delete ${name}`} onClick={() => void db.applications.delete(app.id)}>
          <Trash2 />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <Badge>{formatDuration(app.fillDurationSec)}</Badge>
        <Badge>
          {app.fieldsAutoFilled} of {app.fieldsTotal} auto-filled
        </Badge>
        <Badge>{app.fieldsUserEdited} by you</Badge>
        <span>
          {app.site} · {new Date(app.appliedOn).toLocaleString()}
        </span>
        <a href={app.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
          Form <ExternalLink className="size-3" />
        </a>
      </div>
    </li>
  );
}
