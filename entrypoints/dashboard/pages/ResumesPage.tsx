// Resumes (section 13.5): every exported version with a picture of its first page; preview, download again, compare two.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, Eye, Trash2 } from 'lucide-react';
import { PdfPages } from '@/components/PdfPages';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Drawer } from '@/components/ui/dialog';
import { EmptyState, Loading } from '@/components/ui/feedback';
import { appTitle, shortDate } from '@/lib/applications';
import { compareText, type Piece } from '@/lib/compare';
import { db, getProfile } from '@/lib/db';
import { downloadBlob } from '@/lib/download';
import { statusLabel, trackLabel } from '@/lib/labels';
import { tailoredResumeSchema } from '@/lib/schemas';
import { resumeFileName, resumeText } from '@/lib/tailor';
import type { Application, ResumeVersion, TailoredResume } from '@/lib/types';
import { cn } from '@/lib/utils';
import { appHref, useNow } from '../appActions';

interface Row {
  version: ResumeVersion;
  resume?: TailoredResume;
  label: string;
}

const toRow = (version: ResumeVersion): Row => {
  const parsed = tailoredResumeSchema.safeParse(version.tailored);
  const resume = parsed.success ? parsed.data : undefined;
  return { version, ...(resume ? { resume } : {}), label: [resume?.job.role, resume?.job.company].filter(Boolean).join(' at ') || 'Resume' };
};

/** `itemId`: the resume to show, from the address. */
export function ResumesPage({ itemId }: { itemId?: string }) {
  const now = useNow();
  const rows = useLiveQuery(async () => (await db.resumeVersions.orderBy('createdOn').reverse().toArray()).map(toRow), []);
  const profile = useLiveQuery(() => getProfile(), []);
  const apps = useLiveQuery(() => db.applications.toArray(), []);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [preview, setPreview] = useState<Row | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  if (!rows || !apps) return <Loading />;
  const pair = picked.map((id) => rows.find((r) => r.version.id === id)).filter((r): r is Row => !!r?.resume);

  async function remove(row: Row) {
    await db.transaction('rw', db.resumeVersions, db.applications, db.pinnedJd, async () => {
      const { id } = row.version;
      await db.resumeVersions.delete(id);
      await db.applications.filter((a) => a.resumeVersionId === id).modify((a) => void delete a.resumeVersionId);
      await db.pinnedJd.filter((p) => p.resumeVersionId === id).modify((p) => void delete p.resumeVersionId);
    });
    setPicked((p) => p.filter((x) => x !== row.version.id));
  }
  const download = ({ version, resume }: Row) => downloadBlob(version.pdfBlob!, resumeFileName(profile?.identity.fullName ?? '', resume?.job ?? { company: '', role: '' }));

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold">Resumes</h1>
        <p className="text-sm text-muted-foreground">Every resume you downloaded from the side panel.{rows.length > 1 ? ' Tick two to compare them.' : ''}</p>
      </div>
      {pair.length === 2 ? <Compare key={picked.join()} a={pair[0]!} b={pair[1]!} onClose={() => setPicked([])} /> : null}
      {rows.length ? (
        <div className="divide-y border-y">
          {rows.map((row) => (
            <Item
              key={row.version.id}
              row={row}
              now={now}
              app={apps.find((a) => a.resumeVersionId === row.version.id)}
              shown={row.version.id === itemId}
              picked={picked.includes(row.version.id)}
              onPick={rows.length > 1 && row.resume ? (on) => setPicked((p) => (on ? [...p, row.version.id].slice(-2) : p.filter((x) => x !== row.version.id))) : undefined}
              onPreview={() => setPreview(row)}
              onDownload={() => download(row)}
              onDelete={() => setDeleting(row)}
            />
          ))}
        </div>
      ) : (
        <EmptyState title="No resumes yet">Pin a job description in the side panel. Then open its Resume tab, choose Tailor resume, and download the PDF.</EmptyState>
      )}

      <Drawer open={!!preview} onClose={() => setPreview(null)} title={preview?.label ?? ''} footer={preview ? <Button onClick={() => download(preview)}><Download /> Download PDF</Button> : null}>
        {preview?.version.pdfBlob ? <PdfPages blob={preview.version.pdfBlob} width={406} /> : null}
      </Drawer>
      <ConfirmDialog open={!!deleting} onClose={() => setDeleting(null)} onConfirm={() => deleting && void remove(deleting)} title="Delete this resume?" confirmLabel="Delete resume">
        “{deleting?.label}” and its saved PDF are deleted. This cannot be undone.
      </ConfirmDialog>
    </div>
  );
}

function Item({ row, now, app, shown, picked, onPick, onPreview, onDownload, onDelete }: {
  row: Row;
  now: number;
  app: Application | undefined;
  shown: boolean;
  picked: boolean;
  onPick: ((on: boolean) => void) | undefined;
  onPreview: () => void;
  onDownload: () => void;
  onDelete: () => void;
}) {
  const { version: v, resume, label } = row;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (shown) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [shown]);
  const facts = [shortDate(v.createdOn, now), v.track === 'all' ? 'All of your profile' : trackLabel(v.track), `${v.pageCount} page${v.pageCount === 1 ? '' : 's'}`, resume ? `Match ${resume.job.score} of 100` : ''];
  return (
    <article ref={ref} aria-label={label} className={cn('flex gap-5 px-2 py-4 text-sm', shown && 'bg-muted')}>
      {v.pdfBlob ? (
        <button type="button" aria-label={`Preview ${label}`} onClick={onPreview} className="w-24 shrink-0 cursor-pointer self-start hover:opacity-80">
          <PdfPages blob={v.pdfBlob} width={96} most={1} className="[&_canvas]:pointer-events-none" />
        </button>
      ) : (
        <span className="flex aspect-[210/297] w-24 shrink-0 items-center justify-center self-start border bg-muted p-2 text-center text-xs text-muted-foreground">PDF not kept</span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div>
          <h2 className="break-words text-base font-semibold">{label}</h2>
          <p className="text-muted-foreground">{facts.filter(Boolean).join(' · ')}</p>
        </div>
        <p>
          {app ? (
            <>
              Used for{' '}
              <a href={appHref(app.id)} className="text-primary underline underline-offset-2">
                {appTitle(app)}
              </a>
              , {statusLabel(app.status).toLowerCase()}
            </>
          ) : (
            <span className="text-muted-foreground">Not used in an application yet</span>
          )}
        </p>
        {v.jdKeywords.missing.length ? <p className="text-muted-foreground">Skills to learn: {v.jdKeywords.missing.join(', ')}</p> : null}
        {resume?.job.jdText ? (
          <details>
            <summary className="w-fit cursor-pointer text-primary">Job description</summary>
            <p className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap break-words border-l-2 pl-3">{resume.job.jdText}</p>
          </details>
        ) : null}
        <div className="-ml-3 flex flex-wrap items-center gap-1">
          {v.pdfBlob ? (
            <>
              <Button size="sm" variant="ghost" onClick={onPreview}>
                <Eye /> Preview
              </Button>
              <Button size="sm" variant="ghost" onClick={onDownload}>
                <Download /> Download PDF
              </Button>
            </>
          ) : null}
          <Button size="sm" variant="destructive-quiet" onClick={onDelete}>
            <Trash2 /> Delete
          </Button>
          {onPick ? (
            <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-xs font-medium">
              <input type="checkbox" checked={picked} onChange={(e) => onPick(e.target.checked)} />
              Compare
            </label>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function Compare({ a, b, onClose }: { a: Row; b: Row; onClose: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const [all, setAll] = useState(false);
  const rows = useMemo(() => compareText(resumeText(a.resume!), resumeText(b.resume!)), [a, b]);
  // It opens above the list, wherever the second box was ticked.
  // In braces: newer Chrome versions return a promise from scrollIntoView, which React would call as a cleanup.
  useEffect(() => {
    void ref.current?.scrollIntoView({ block: 'start' });
  }, []);
  const same = (r: (typeof rows)[number]) => !!r.a && !!r.b && ![...r.a, ...r.b].some((p) => p.changed);
  const isHeading = (r: (typeof rows)[number]) => same(r) && /^[A-Z][A-Z ]+$/.test(r.a![0]!.text);
  const changed = rows.filter((r) => !same(r)).length;
  const shown = all
    ? rows
    : rows.filter((r, i) => {
        if (!isHeading(r)) return !same(r);
        // A heading stays when something below it, up to the next one, changed.
        const next = rows.findIndex((x, j) => j > i && isHeading(x));
        return rows.slice(i + 1, next < 0 ? undefined : next).some((x) => !same(x));
      });
  const head = (row: Row, side: string) => (
    <th scope="col" className="w-1/2 px-3 py-2 align-top font-normal">
      <span className="block font-medium">{row.label}</span>
      <span className="text-xs text-muted-foreground">
        {side}, {new Date(row.version.createdOn).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
      </span>
    </th>
  );
  return (
    <section ref={ref} aria-label="Compare" className="flex scroll-mt-6 flex-col gap-3 rounded-md border border-input bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{changed ? `${changed} line${changed === 1 ? ' differs' : 's differ'}` : 'These two have the same text'}</h2>
        <div className="flex gap-1">
          {changed ? (
            <Button size="sm" variant="ghost" aria-pressed={all} onClick={() => setAll(!all)}>
              {all ? 'Only what differs' : 'Show everything'}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
      {shown.length ? (
        <table className="w-full table-fixed text-left">
          <thead className="border-b">
            <tr>
              {head(a, 'Left')}
              {head(b, 'Right')}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) =>
              isHeading(r) ? (
                <tr key={i}>
                  <th scope="colgroup" colSpan={2} className="px-3 pb-1 pt-3 text-xs font-medium text-muted-foreground">
                    {r.a![0]!.text.charAt(0) + r.a![0]!.text.slice(1).toLowerCase()}
                  </th>
                </tr>
              ) : (
                <tr key={i} className="align-top">
                  <td className="border-r px-3 py-1">{r.a ? <Pieces pieces={r.a} /> : null}</td>
                  <td className="px-3 py-1">{r.b ? <Pieces pieces={r.b} /> : null}</td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}

/** What differs is marked like with a highlighter, and underlined, so colour is not the only signal. */
function Pieces({ pieces }: { pieces: Piece[] }) {
  return (
    <span className="whitespace-pre-wrap break-words">
      {pieces.map((p, i) =>
        p.changed ? (
          <mark key={i} className="bg-check-tint text-foreground underline decoration-foreground underline-offset-2">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </span>
  );
}
