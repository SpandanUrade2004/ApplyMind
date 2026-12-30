// Everything about one application (section 13.2). Text is saved while you type, so closing never loses it.
import type { ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, ExternalLink, Trash2 } from 'lucide-react';
import { SentStrip } from '@/components/FormStrip';
import { StatusMark } from '@/components/StatusMark';
import { Button } from '@/components/ui/button';
import { Drawer } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { appTitle, fromDateInput, inDays, isWebLink, shortDate, toDateInput } from '@/lib/applications';
import { TRACKS } from '@/lib/constants';
import { db, getProfile } from '@/lib/db';
import { downloadBlob } from '@/lib/download';
import { statusLabel, trackLabel } from '@/lib/labels';
import { formatDuration } from '@/lib/metrics';
import { resumeFileName } from '@/lib/tailor';
import type { Application } from '@/lib/types';
import { deleteApplication } from '@/lib/undo';
import { setApp, StatusSelect } from '../appActions';

interface Props {
  app: Application | undefined;
  now: number;
  onClose: () => void;
  /** Opened from "Pick a date…": the date box gets the focus. */
  focusDate: boolean;
}

export function ApplicationDrawer({ app, now, onClose, focusDate }: Props) {
  return (
    <Drawer
      open={!!app}
      onClose={onClose}
      title={app ? appTitle(app) : ''}
      footer={
        app ? (
          <>
            <Button
              variant="destructive-quiet"
              className="mr-auto"
              onClick={() => {
                onClose(); // first, so Undo is not behind the drawer
                void deleteApplication(app.id);
              }}
            >
              <Trash2 /> Delete
            </Button>
            {isWebLink(app.url) ? (
              <a href={app.url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-2 rounded-md border border-input px-4 text-sm font-medium hover:bg-muted">
                <ExternalLink className="size-4" /> {app.manual ? 'Open the job' : 'Open the form'}
              </a>
            ) : null}
          </>
        ) : null
      }
    >
      {app ? <Details key={app.id} app={app} now={now} focusDate={focusDate} /> : null}
    </Drawer>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-t pt-4">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Details({ app, now, focusDate }: { app: Application; now: number; focusDate: boolean }) {
  const resume = useLiveQuery(async () => (app.resumeVersionId ? await db.resumeVersions.get(app.resumeVersionId) : undefined), [app.resumeVersionId]);
  const quick = (label: string, followUpOn: number | undefined) => (
    <Button size="sm" variant="outline" onClick={() => setApp(app.id, { followUpOn })}>
      {label}
    </Button>
  );

  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted-foreground">
        Applied {shortDate(app.appliedOn, now)} · {app.site}
        {app.manual ? ' · added by hand' : ''}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Role">
          <Input defaultValue={app.role} onChange={(e) => setApp(app.id, { role: e.target.value.trim() })} />
        </Field>
        <Field label="Company">
          <Input defaultValue={app.company} onChange={(e) => setApp(app.id, { company: e.target.value.trim() })} />
        </Field>
        <Field label="Status" group>
          <StatusSelect app={app} className="w-full" />
        </Field>
        <Field label="Track">
          <Select value={app.track ?? ''} onChange={(e) => setApp(app.id, { track: e.target.value || undefined })}>
            <option value="">No track</option>
            {[...new Set([...TRACKS, ...(app.track ? [app.track] : [])])].map((t) => (
              <option key={t} value={t}>
                {trackLabel(t)}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <Field label="Follow up" group>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="date"
            className="w-40"
            aria-label="Follow-up date"
            data-autofocus={focusDate || undefined}
            value={toDateInput(app.followUpOn)}
            onChange={(e) => setApp(app.id, { followUpOn: fromDateInput(e.target.value) })}
          />
          {quick('In 3 days', inDays(3, now))}
          {quick('In a week', inDays(7, now))}
          {app.followUpOn !== undefined ? quick('Clear', undefined) : null}
        </div>
      </Field>

      <Field label="Notes">
        <Textarea
          rows={5}
          defaultValue={app.notes ?? ''}
          placeholder="Interview rounds, contacts, what to prepare"
          onChange={(e) => setApp(app.id, { notes: e.target.value.trim() || undefined })}
        />
      </Field>

      <Section title="Status history">
        <ol className="flex flex-col gap-1">
          {(app.statusHistory ?? []).map((h, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span>{statusLabel(h.status)}</span>
              <span className="text-muted-foreground">{h.at ? shortDate(h.at, now) : 'date not recorded'}</span>
            </li>
          ))}
        </ol>
        {app.statusHistory?.length ? null : <p className="text-muted-foreground">Changes you make from now on are listed here.</p>}
      </Section>

      {app.manual ? null : (
        <Section title="Form">
          {app.marks?.length ? (
            <>
              <SentStrip marks={app.marks} />
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <Key status="filled">Filled</Key>
                <Key status="suggested">Suggested, not changed</Key>
                <Key status="needs_you">Left to you</Key>
                {app.marks.includes('skipped') ? <Key status="skipped">Already had a value</Key> : null}
              </ul>
            </>
          ) : null}
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
            <dt className="text-muted-foreground">Filled for you</dt>
            <dd>
              {app.fieldsAutoFilled} of {app.fieldsTotal} fields
            </dd>
            <dt className="text-muted-foreground">Typed or changed by you</dt>
            <dd>{app.fieldsUserEdited}</dd>
            <dt className="text-muted-foreground">Fill time</dt>
            <dd>{formatDuration(app.fillDurationSec)}</dd>
          </dl>
        </Section>
      )}

      {resume ? (
        <Section title="Resume used">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Made {shortDate(resume.createdOn, now)}, {resume.pageCount} page{resume.pageCount === 1 ? '' : 's'}
            </span>
            <span className="flex items-center gap-2">
              {resume.pdfBlob ? (
                <Button size="sm" variant="outline" onClick={() => void getProfile().then((p) => downloadBlob(resume.pdfBlob!, resumeFileName(p?.identity.fullName ?? '', app)))}>
                  <Download /> Download PDF
                </Button>
              ) : null}
              <a href={`#/resumes/${resume.id}`} className="text-primary underline underline-offset-2">
                In Resumes
              </a>
            </span>
          </div>
        </Section>
      ) : null}

      {app.jdText || app.matchScore !== undefined ? (
        <Section title="Job description">
          {app.matchScore !== undefined ? <p>Match score {app.matchScore} of 100</p> : null}
          {app.jdText ? (
            <details>
              <summary className="cursor-pointer text-primary">Read it</summary>
              <p className="mt-2 whitespace-pre-wrap break-words rounded-sm bg-muted p-3 text-xs">{app.jdText}</p>
            </details>
          ) : null}
        </Section>
      ) : null}
    </div>
  );
}

function Key({ status, children }: { status: 'filled' | 'suggested' | 'needs_you' | 'skipped'; children: ReactNode }) {
  return (
    <li className="flex items-center gap-1.5">
      <StatusMark status={status} className="size-2.5" /> {children}
    </li>
  );
}
