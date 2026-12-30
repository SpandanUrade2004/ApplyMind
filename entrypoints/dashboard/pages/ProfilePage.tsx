// Profile (section 13.3): a list of sections with what each is missing, edits kept as a draft until Save, and import
// from a resume PDF (reviewed item by item) or a profile file.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Ellipsis, FileText, FileUp, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState, Loading } from '@/components/ui/feedback';
import { Menu } from '@/components/ui/popover';
import { db, getProfile, saveProfile } from '@/lib/db';
import { sendMessage } from '@/lib/messages';
import {
  EMPTY_PROFILE, findProfileTodos, parseProfileJson, PROFILE_SECTIONS, profileProblems, problemText, sameData, sectionEmpty, sectionOf, tidyProfile,
  type ProfileProblem, type SectionId,
} from '@/lib/profile';
import { addResumeItems, resumeItems, type ResumeItem } from '@/lib/resume';
import type { Profile } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useLeaveGuard } from '../useLeaveGuard';
import { Marks, SECTION_VIEWS } from './ProfileSections';
import { ResumeReview, type ResumeRead } from './ResumeReview';

type Notice = { kind: 'success' | 'info' | 'error'; text: string; lines?: string[] } | null;

const sectionHref = (id: SectionId) => `#/profile/${id}`;

export function ProfilePage({ itemId }: { itemId?: string }) {
  const stored = useLiveQuery(async () => (await getProfile()) ?? null, []);
  const [draft, setDraft] = useState<Profile | null>(null);
  /** What the draft started from; the two differ = there is something to save. */
  const [base, setBase] = useState<Profile | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [problems, setProblems] = useState<ProfileProblem[]>([]);
  const [resume, setResume] = useState<ResumeRead | null>(null);
  const [reading, setReading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const pdfRef = useRef<HTMLInputElement>(null);
  const offers = useRef<Array<() => void>>([]);
  const fields = useRef<HTMLDivElement>(null);
  /** A Save just found something to fix: the cursor goes there, once its section is shown. */
  const toFocus = useRef(false);

  const dirty = !!draft && !!base && !sameData({ ...draft, updatedAt: 0 }, { ...base, updatedAt: 0 });
  const section: SectionId = PROFILE_SECTIONS.find((s) => s.id === itemId)?.id ?? 'contact';

  // Follows the database (a restored backup, another tab) unless there are edits here.
  useEffect(() => {
    if (stored && !dirty && stored !== base) {
      setDraft(stored);
      setBase(stored);
    }
  }, [stored, dirty, base]);

  const withdrawOffers = () => {
    for (const withdraw of offers.current) withdraw();
    offers.current = [];
  };
  useEffect(() => withdrawOffers, []);

  const missing = useMemo(() => (draft ? findProfileTodos(draft) : []), [draft]);
  // Fixing a field clears its message at once; new ones only come from the next Save.
  const open = useMemo(() => {
    if (!draft || !problems.length) return [];
    const now = new Set(profileProblems(tidyProfile(draft)).map((p) => p.path));
    return problems.filter((p) => now.has(p.path));
  }, [draft, problems]);
  const marks = useMemo(() => ({ missing: new Set(missing), problems: new Map(open.map((p) => [p.path, p.message])) }), [missing, open]);

  // A section starts at its top, also when the one before was scrolled down.
  const shownSection = useRef(section);
  useEffect(() => {
    if (shownSection.current !== section) window.scrollTo(0, 0);
    shownSection.current = section;
  }, [section]);
  useEffect(() => {
    const field = toFocus.current ? fields.current?.querySelector<HTMLElement>('[aria-invalid="true"]') : null;
    if (!field) return;
    toFocus.current = false;
    field.focus();
  }, [open, section]);

  async function save(): Promise<boolean> {
    if (!draft) return false;
    const tidy = tidyProfile(draft);
    const found = profileProblems(tidy);
    // Rows that were never filled in are gone from here on, so the paths of the problems fit what is shown.
    setDraft(tidy);
    withdrawOffers();
    setProblems(found);
    toFocus.current = found.length > 0;
    const first = found[0];
    if (first) {
      setNotice(null);
      if (sectionOf(first.path) !== section) location.hash = sectionHref(sectionOf(first.path));
      return false;
    }
    await saveProfile(tidy);
    setBase(tidy);
    setNotice({ kind: 'success', text: 'Profile saved.' });
    return true;
  }

  function discard() {
    withdrawOffers();
    setProblems([]);
    setNotice(null);
    // Without a stored profile there is nothing to go back to but the first screen.
    setDraft(stored ?? null);
    setBase(stored ?? null);
  }

  useLeaveGuard(
    resume?.items.length
      ? { what: 'You have not added anything from your resume yet', blocks: () => true }
      : dirty
        ? { what: 'You have not saved your profile', blocks: (to) => to.route !== 'profile', save }
        : null,
  );

  async function importFile(file: File) {
    const res = parseProfileJson(await file.text());
    if (!res.ok) return setNotice({ kind: 'error', text: `${file.name} is not a profile ApplyMind can use:`, lines: res.errors });
    setProblems([]);
    if (stored) {
      withdrawOffers();
      setDraft(res.profile);
      return setNotice({ kind: 'info', text: `Opened ${file.name}. Save replaces your profile with it; Discard keeps the one you have.` });
    }
    await saveProfile(res.profile);
    setDraft(res.profile);
    setBase(res.profile);
    setNotice({ kind: 'success', text: `Imported ${file.name}.` });
  }

  /** Section 11 (v2): text from the PDF here, contact details read locally, the rest through parse_resume. */
  async function importPdf(file: File) {
    setReading(true);
    setNotice(null);
    try {
      const { pdfToText } = await import('@/lib/pdfText');
      const text = await pdfToText(await file.arrayBuffer());
      if (text.replace(/\s/g, '').length < 200) {
        return setNotice({ kind: 'error', text: 'This PDF has almost no text. It may be a scanned picture. Export your resume as a text PDF and try again.' });
      }
      const res = await sendMessage('parseResume', { text });
      if (!res.ok) return setNotice({ kind: 'error', text: res.error });
      setResume({ file: file.name, dropped: res.dropped, ...resumeItems(draft ?? EMPTY_PROFILE, res.identity, res.parsed), ...(res.aiError ? { aiError: res.aiError } : {}) });
    } catch (e) {
      setNotice({ kind: 'error', text: `Could not read this PDF: ${(e as Error).message}` });
    } finally {
      setReading(false);
    }
  }

  function addFromResume(items: ResumeItem[]) {
    const next = addResumeItems(draft ?? EMPTY_PROFILE, items);
    setDraft(next);
    if (!base) setBase(EMPTY_PROFILE);
    setResume(null);
    setNotice({ kind: 'info', text: `Added ${items.length} item${items.length === 1 ? '' : 's'} from your resume. Look through the sections, then save.` });
    // Straight to the first section that still needs something.
    const gaps = new Set(findProfileTodos(next).map(sectionOf));
    const first = PROFILE_SECTIONS.find((s) => gaps.has(s.id));
    if (first) location.hash = sectionHref(first.id);
  }

  const files = (
    <>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-label="Profile file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={pdfRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        aria-label="Resume PDF"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importPdf(f);
          e.target.value = '';
        }}
      />
    </>
  );
  const progress = reading ? <Loading>Reading your resume. This can take up to a minute.</Loading> : null;
  const message = notice && !(notice.kind === 'success' && dirty) ? (
    <Alert variant={notice.kind}>
      {notice.text}
      {notice.lines ? (
        <ul className="mt-1 list-inside list-disc text-xs">
          {notice.lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      ) : null}
    </Alert>
  ) : null;

  if (stored === undefined) return <Loading />;
  if (resume) {
    return <ResumeReview read={resume} onAdd={addFromResume} onCancel={() => setResume(null)} />;
  }

  if (!draft) {
    if (stored) return null; // the effect above is about to set it
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-semibold">Profile</h1>
        {files}
        <EmptyState
          title="No profile yet"
          action={
            <>
              <Button disabled={reading} onClick={() => pdfRef.current?.click()}>
                <FileText /> Import resume PDF
              </Button>
              <Button
                variant="outline"
                disabled={reading}
                onClick={() => {
                  setNotice(null);
                  setDraft(EMPTY_PROFILE);
                  setBase(EMPTY_PROFILE);
                }}
              >
                Type it in
              </Button>
              <Button variant="ghost" disabled={reading} onClick={() => fileRef.current?.click()}>
                Import a profile file
              </Button>
            </>
          }
        >
          Forms are filled from your profile. Start with your resume: you see what was read and choose what to add. Your name and contact details never leave this computer; the AI you set up reads the rest.
        </EmptyState>
        {progress}
        {message}
      </div>
    );
  }

  const View = SECTION_VIEWS[section];
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Profile</h1>
        <div className="flex gap-1">
          {files}
          <Button variant="outline" disabled={reading} onClick={() => pdfRef.current?.click()}>
            <FileText /> Import resume PDF
          </Button>
          <Menu
            label="More profile actions"
            items={[
              { label: 'Import a profile file', hint: 'Replaces this profile when you save', icon: <FileUp />, onSelect: () => fileRef.current?.click() },
              ...(stored ? [{ label: 'Delete profile', icon: <Trash2 />, destructive: true, onSelect: () => setDeleting(true) }] : []),
            ]}
          >
            <Ellipsis />
          </Menu>
        </div>
      </div>
      {progress}
      {message}

      <div className="grid gap-6 lg:grid-cols-[12.5rem_minmax(0,1fr)] lg:gap-8">
        <nav aria-label="Profile sections">
          <ul className="flex flex-wrap gap-1 lg:sticky lg:top-6 lg:flex-col">
            {PROFILE_SECTIONS.map(({ id, label }) => {
              const toFix = open.filter((p) => sectionOf(p.path) === id).length;
              const gaps = missing.filter((p) => sectionOf(p) === id);
              return (
                <li key={id}>
                  <a
                    href={sectionHref(id)}
                    aria-current={section === id ? 'true' : undefined}
                    className={cn('flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted', section === id && 'bg-muted font-medium text-primary')}
                  >
                    {label}
                    <span className={cn('flex items-center gap-1 text-xs font-normal', toFix || gaps.length ? 'text-needs' : 'text-muted-foreground')}>
                      {toFix ? (
                        `${toFix} to fix`
                      ) : gaps.length ? (
                        `${gaps.length} missing`
                      ) : sectionEmpty(draft, id) ? (
                        'Empty'
                      ) : (
                        <>
                          <Check aria-hidden className="size-3.5 text-filled" />
                          <span className="sr-only">complete</span>
                        </>
                      )}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
        <div ref={fields} className="flex min-w-0 flex-col gap-5">
          <Marks.Provider value={marks}>
            <View key={section} p={draft} change={(next) => setDraft((d) => d && next(d))} onOffer={(w) => offers.current.push(w)} />
          </Marks.Provider>
        </div>
      </div>

      {dirty ? (
        <div data-savebar role="region" aria-label="Unsaved changes" className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-md border border-input bg-surface px-4 py-3">
          {open.length ? (
            <ul role="alert" className="text-sm text-needs">
              {open.slice(0, 3).map((p) => (
                <li key={p.path}>
                  <a href={sectionHref(sectionOf(p.path))} className="hover:underline">
                    {problemText(p)}
                  </a>
                </li>
              ))}
              {open.length > 3 ? <li>and {open.length - 3} more</li> : null}
            </ul>
          ) : (
            <span className="text-sm">You have unsaved changes</span>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={discard}>
              Discard
            </Button>
            <Button onClick={() => void save()}>Save</Button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        onConfirm={() =>
          void db.profile.delete('me').then(() => {
            withdrawOffers();
            setProblems([]);
            setDraft(null);
            setBase(null);
            setNotice(null);
          })
        }
        title="Delete your profile?"
        confirmLabel="Delete profile"
      >
        It is deleted from this browser. This cannot be undone.
      </ConfirmDialog>
    </div>
  );
}
