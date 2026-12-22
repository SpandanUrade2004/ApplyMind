// Side panel: tailor the resume to the pinned JD — review each rewrite, then export an ATS PDF (section 11.6–11.10).
import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Download, FileText, Loader2, Pencil, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/card';
import { Textarea } from '@/components/ui/form';
import { WordDiff } from '@/components/WordDiff';
import { db, getProfile } from '@/lib/db';
import { downloadBlob } from '@/lib/download';
import { scoreFor } from '@/lib/jdUse';
import { sendMessage } from '@/lib/messages';
import { applicationFor, buildResume, checkFor, entryName, resumeFileName } from '@/lib/tailor';
import type { BulletReview, PinnedJd, Profile, Tailoring } from '@/lib/types';
import { newId } from '@/lib/utils';
import type { KeywordMatch } from '@/lib/validator';

type Rendered = { key: string; blob: Blob; pageCount: number };

/** Changes the stored review; reads the latest row so quick clicks do not undo each other. */
async function updateTailoring(change: (t: Tailoring) => Tailoring): Promise<void> {
  await db.transaction('rw', db.pinnedJd, async () => {
    const pin = await db.pinnedJd.get('current');
    if (pin?.tailoring) await db.pinnedJd.put({ ...pin, tailoring: change(pin.tailoring) });
  });
}

export function TailorCard() {
  const pin = useLiveQuery(() => db.pinnedJd.get('current'), []);
  const profile = useLiveQuery(() => getProfile(), []);
  if (!pin?.extracted || !profile) return null;
  return <Tailor key={pin.pinnedAt} pin={pin} extracted={pin.extracted} profile={profile} />;
}

function Tailor({ pin, extracted, profile }: { pin: PinnedJd; extracted: NonNullable<PinnedJd['extracted']>; profile: Profile }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [pdf, setPdf] = useState<Rendered | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const t = pin.tailoring;
  const stale = !!t && t.track !== pin.track;
  const match = useMemo(() => scoreFor(extracted, profile, pin.track), [extracted, profile, pin.track]);
  const resume = useMemo(() => (t && !stale ? buildResume(profile, pin, match, t) : undefined), [profile, pin, match, t, stale]);
  const key = resume ? JSON.stringify([resume, profile.identity]) : '';

  // The page count is shown before export (section 11.9), so the PDF is made whenever the content changes.
  useEffect(() => {
    if (!resume) return;
    let current = true;
    const timer = setTimeout(() => {
      import('@/lib/resumePdf')
        .then((m) => m.renderResume(resume, profile.identity))
        .then((r) => {
          if (!current) return;
          setPdf({ key, ...r });
          setPdfError(null);
        })
        .catch((e: unknown) => current && setPdfError(`The PDF could not be made: ${e instanceof Error ? e.message : String(e)}`));
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // `key` stands for the content of `resume` and the contact details.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const ready = pdf && pdf.key === key ? pdf : null;

  async function tailor() {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await sendMessage('tailorResume');
      if (!res.ok) setError(res.error);
      else if (res.failed) setError(`Some bullets were not reworded: ${res.failed} Your original wording is used for them.`);
      else if (!res.proposed) setInfo(res.rejected ? 'No rewrite passed the honesty check, so your original wording is used.' : 'Your bullets need no rewording for this job. You can export the resume as it is.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function exportPdf() {
    if (!resume || !ready) return;
    const id = newId();
    const { blob, pageCount } = ready;
    try {
      await db.transaction('rw', db.resumeVersions, db.pinnedJd, db.applications, async () => {
        // Usually the application is logged later and picks this version up; link it now if it already exists.
        const app = applicationFor(await db.applications.toArray(), pin);
        await db.resumeVersions.put({
          id,
          ...(app ? { applicationId: app.id } : {}),
          track: pin.track ?? 'all',
          jdKeywords: { matched: match.matched, matchedAs: match.matchedAs, missing: match.missing },
          tailored: resume,
          pdfBlob: blob,
          pageCount,
          createdOn: Date.now(),
        });
        if (app) await db.applications.update(app.id, { resumeVersionId: id });
        await db.pinnedJd.update('current', { resumeVersionId: id });
      });
    } catch (e) {
      setError(`The resume could not be saved: ${(e as Error).message}`);
      return;
    }
    const name = resumeFileName(profile.identity.fullName, resume.job);
    downloadBlob(blob, name);
    setError(null);
    setInfo(`Saved ${name}. It is also in the dashboard under Resumes. Upload it to the form yourself.`);
  }

  const waiting = t?.bullets.filter((b) => b.proposed && b.choice === 'original' && t.included.includes(b.entryId)).length ?? 0;

  return (
    <section className="flex flex-col gap-3 rounded-md border p-3 text-sm" aria-label="Tailor resume">
      <h2 className="font-medium">Tailor resume</h2>
      <p className="text-xs text-muted-foreground">
        Bullets are reworded to use this job’s terms, only for things your profile already shows. Nothing changes until you accept it.
      </p>
      <Button size="sm" className="self-start" variant={t && !stale ? 'outline' : 'default'} onClick={() => void tailor()} disabled={busy}>
        {busy ? <Loader2 className="animate-spin" /> : <FileText />} {busy ? 'Rewording bullets…' : t ? 'Tailor again' : 'Tailor resume'}
      </Button>
      {error ? <Alert variant="error">{error}</Alert> : null}
      {info ? <Alert variant="info">{info}</Alert> : null}
      {stale ? <Alert variant="warning">You changed the track. Tailor again to update the resume.</Alert> : null}

      {t && !stale && !busy ? (
        <>
          <Entries profile={profile} tailoring={t} />
          <Bullets profile={profile} tailoring={t} match={match} company={pin.company} />
          <div className="flex flex-col gap-2 border-t pt-3">
            {pdfError ? <Alert variant="error">{pdfError}</Alert> : null}
            {ready && ready.pageCount > 1 ? (
              <Alert variant="warning">{ready.pageCount} pages. For a fresher one page is better: untick an item above or shorten bullets.</Alert>
            ) : null}
            {waiting ? (
              <p className="text-xs text-muted-foreground">
                {waiting} suggestion{waiting === 1 ? '' : 's'} not accepted yet: your original wording is used there.
              </p>
            ) : null}
            <Button size="sm" onClick={() => void exportPdf()} disabled={!ready}>
              {ready ? <Download /> : <Loader2 className="animate-spin" />}
              {ready ? `Download PDF (${ready.pageCount} page${ready.pageCount === 1 ? '' : 's'})` : 'Making the PDF…'}
            </Button>
          </div>
        </>
      ) : null}
    </section>
  );
}

function Entries({ profile, tailoring }: { profile: Profile; tailoring: Tailoring }) {
  const toggle = (id: string, on: boolean) =>
    void updateTailoring((t) => ({ ...t, included: on ? [...t.included.filter((x) => x !== id), id] : t.included.filter((x) => x !== id) }));
  const entries = [...profile.experience, ...profile.projects];
  if (!entries.length) return <Alert variant="warning">Your profile has no experience or projects yet. Add them on the Profile page.</Alert>;
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-xs font-medium">On this resume</legend>
      {entries.map((e) => (
        <label key={e.id} className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={tailoring.included.includes(e.id)} onChange={(ev) => toggle(e.id, ev.target.checked)} />
          {entryName(e)}
        </label>
      ))}
      <p className="text-xs text-muted-foreground">Unticked items are tagged for another track. If you tick one, use Tailor again to reword its bullets.</p>
    </fieldset>
  );
}

function Bullets({ profile, tailoring, match, company }: { profile: Profile; tailoring: Tailoring; match: KeywordMatch; company?: string }) {
  const rows = tailoring.bullets.filter((b) => tailoring.included.includes(b.entryId));
  const main = rows.filter((b) => b.proposed || b.choice !== 'original' || b.rejected);
  const rest = rows.filter((b) => !main.includes(b));
  const row = (b: BulletReview) => {
    const entry = [...profile.experience, ...profile.projects].find((e) => e.id === b.entryId);
    return entry ? <BulletRow key={b.id} review={b} check={checkFor(profile, entry, b.original, match, company)} /> : null;
  };
  return (
    <>
      {main.length ? <ul className="flex flex-col gap-2">{main.map(row)}</ul> : null}
      {rest.length ? (
        <details>
          <summary className="cursor-pointer text-xs font-medium">
            {rest.length} bullet{rest.length === 1 ? '' : 's'} kept as {rest.length === 1 ? 'it is' : 'they are'}
          </summary>
          <ul className="mt-2 flex flex-col gap-2">{rest.map(row)}</ul>
        </details>
      ) : null}
    </>
  );
}

function BulletRow({ review: b, check }: { review: BulletReview; check: (text: string) => string[] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const set = (change: Partial<BulletReview>) =>
    void updateTailoring((t) => ({ ...t, bullets: t.bullets.map((x) => (x.id === b.id ? { ...x, ...change } : x)) }));
  const shown = b.choice === 'edited' ? b.edited : b.proposed;
  const problems = draft !== null && draft.trim() !== b.original ? check(draft) : [];

  return (
    <li className="flex flex-col gap-1 rounded-md border p-2 text-xs">
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        <span>{b.where}</span>
        {b.choice !== 'original' ? <Badge className="border-green-300 text-green-800">{b.choice === 'edited' ? 'Your wording' : 'Accepted'}</Badge> : null}
      </div>
      {draft !== null ? (
        <>
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value.replace(/[\r\n]+/g, ' '))} rows={4} className="text-xs" aria-label="Bullet text" />
          {problems.length ? <Alert variant="warning">Check this is true: {problems.join('; ')}.</Alert> : null}
          <div className="flex gap-1">
            <Button
              size="sm"
              disabled={!draft.trim()}
              onClick={() => {
                const text = draft.trim();
                set(text === b.original ? { choice: 'original' } : text === b.proposed ? { choice: 'proposed' } : { choice: 'edited', edited: text });
                setDraft(null);
              }}
            >
              <Check /> Use this
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          {shown ? <WordDiff before={b.original} after={shown} /> : <p>{b.original}</p>}
          {b.rejected ? (
            <div className="rounded bg-muted p-2">
              <p>
                <span className="font-medium">Rewrite refused, original kept:</span> {b.rejected.problems.join('; ')}.
              </p>
              <p className="mt-1 text-muted-foreground line-through">{b.rejected.text}</p>
            </div>
          ) : null}
          {b.note ? <p className="text-muted-foreground">{b.note}</p> : null}
          <div className="flex flex-wrap gap-1">
            {b.proposed && b.choice !== 'proposed' ? (
              <Button size="sm" variant="outline" onClick={() => set({ choice: 'proposed' })}>
                <Check /> Accept
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => setDraft(shown ?? b.original)}>
              <Pencil /> Edit
            </Button>
            {b.choice !== 'original' ? (
              <Button size="sm" variant="ghost" onClick={() => set({ choice: 'original' })}>
                <RotateCcw /> Use original
              </Button>
            ) : null}
          </div>
        </>
      )}
    </li>
  );
}
