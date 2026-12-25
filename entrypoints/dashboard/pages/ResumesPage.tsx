// Resumes (section 13.4): every exported version with its job, track, score and page count; download again, compare two.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { diffLines } from 'diff';
import { Download, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/feedback';
import { db, getProfile } from '@/lib/db';
import { downloadBlob } from '@/lib/download';
import { statusLabel, trackLabel } from '@/lib/labels';
import { tailoredResumeSchema } from '@/lib/schemas';
import { resumeFileName, resumeText } from '@/lib/tailor';
import type { ResumeVersion, TailoredResume } from '@/lib/types';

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

export function ResumesPage() {
  const rows = useLiveQuery(async () => (await db.resumeVersions.orderBy('createdOn').reverse().toArray()).map(toRow), []);
  const profile = useLiveQuery(() => getProfile(), []);
  const apps = useLiveQuery(() => db.applications.toArray(), []);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const pair = picked.map((id) => rows?.find((r) => r.version.id === id)).filter((r): r is Row => !!r?.resume);

  async function remove(row: Row) {
    await db.transaction('rw', db.resumeVersions, db.applications, db.pinnedJd, async () => {
      const { id } = row.version;
      await db.resumeVersions.delete(id);
      await db.applications.filter((a) => a.resumeVersionId === id).modify((a) => void delete a.resumeVersionId);
      await db.pinnedJd.filter((p) => p.resumeVersionId === id).modify((p) => void delete p.resumeVersionId);
    });
    setPicked((p) => p.filter((x) => x !== row.version.id));
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Resumes</h1>
        <p className="text-sm text-muted-foreground">Every resume you exported from the side panel. Tick two to compare them.</p>
      </div>
      {rows && !rows.length ? (
        <EmptyState title="No resumes yet">Pin a job description in the side panel, then use Tailor resume and Download PDF.</EmptyState>
      ) : null}
      {rows?.map((row) => {
        const { version: v, resume } = row;
        const app = apps?.find((a) => a.resumeVersionId === v.id);
        return (
          <Card key={v.id} role="article" aria-label={row.label}>
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <CardTitle>{row.label}</CardTitle>
                  <CardDescription>
                    {new Date(v.createdOn).toLocaleString()} · {v.track === 'all' ? 'all profile items' : trackLabel(v.track)} · {v.pageCount} page{v.pageCount === 1 ? '' : 's'}
                    {app ? ` · used for ${[app.role, app.company].filter(Boolean).join(' at ') || app.site} (${statusLabel(app.status).toLowerCase()})` : ' · not linked to an application yet'}
                  </CardDescription>
                </div>
                {resume ? <Badge title="Match score">{resume.job.score} / 100</Badge> : null}
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-sm">
              {v.jdKeywords.missing.length ? <p className="text-xs text-muted-foreground">Skills to learn: {v.jdKeywords.missing.join(', ')}</p> : null}
              <div className="flex flex-wrap items-center gap-2">
                {v.pdfBlob ? (
                  <Button size="sm" variant="outline" onClick={() => downloadBlob(v.pdfBlob!, resumeFileName(profile?.identity.fullName ?? '', resume?.job ?? { company: '', role: '' }))}>
                    <Download /> Download PDF
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => setDeleting(row)}>
                  <Trash2 /> Delete
                </Button>
                {resume ? (
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={picked.includes(v.id)}
                      onChange={(e) => setPicked((p) => (e.target.checked ? [...p, v.id].slice(-2) : p.filter((x) => x !== v.id)))}
                    />
                    Compare
                  </label>
                ) : null}
              </div>
              {resume?.job.jdText ? (
                <details>
                  <summary className="cursor-pointer text-xs font-medium">Job description</summary>
                  <p className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap rounded-sm border bg-surface p-3 text-xs">{resume.job.jdText}</p>
                </details>
              ) : null}
            </CardContent>
          </Card>
        );
      })}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && void remove(deleting)}
        title="Delete this resume?"
        confirmLabel="Delete resume"
      >
        “{deleting?.label}” and its saved PDF are deleted. This cannot be undone.
      </ConfirmDialog>
      {pair.length === 2 ? <Compare a={pair[0]!} b={pair[1]!} /> : null}
    </div>
  );
}

function Compare({ a, b }: { a: Row; b: Row }) {
  const parts = diffLines(resumeText(a.resume!), resumeText(b.resume!));
  const side = (row: Row, hide: 'added' | 'removed', mark: string) => (
    <div className="min-w-0">
      <h3 className="text-sm font-medium">{row.label}</h3>
      <p className="text-xs text-muted-foreground">{new Date(row.version.createdOn).toLocaleString()}</p>
      <div className="mt-2 rounded-sm border bg-surface p-3 text-xs">
        {parts
          .filter((p) => !p[hide])
          .map((p, i) => (
            <div key={i} className={`whitespace-pre-wrap break-words ${p.added || p.removed ? mark : ''}`}>
              {p.value}
            </div>
          ))}
      </div>
    </div>
  );
  return (
    <section aria-label="Compare" className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Compare</h2>
      <div className="grid grid-cols-2 gap-4">
        {side(a, 'added', 'bg-needs-tint')}
        {side(b, 'removed', 'bg-filled-tint')}
      </div>
    </section>
  );
}
