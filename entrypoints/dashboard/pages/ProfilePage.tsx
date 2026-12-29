// Profile (section 13.3): import from JSON, warn about TODOs, edit and save.
// Every section has form fields (experience, projects and the rest in ProfileSections.tsx).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, FileText, FileUp, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/feedback';
import { Field, Input, Select } from '@/components/ui/form';
import { db, getProfile, saveProfile } from '@/lib/db';
import { educationLevelLabel, profilePathLabel, workModeLabel } from '@/lib/labels';
import { findProfileTodos, parseProfileJson, validateProfile } from '@/lib/profile';
import { sendMessage } from '@/lib/messages';
import { mergeResume, type MergeReport } from '@/lib/resume';
import { ExperienceEditor, OtherEditor, ProjectEditor, TrackPicker } from './ProfileSections';
import type { EducationEntry, Profile, SkillEntry, WorkMode } from '@/lib/types';

const EMPTY_PROFILE: Profile = {
  id: 'me',
  identity: { fullName: '', firstName: '', lastName: '', email: '', phone: '', city: '', state: '' },
  education: [],
  experience: [],
  projects: [],
  skills: [],
  screeningDefaults: {
    noticePeriodDays: 0,
    immediateJoiner: true,
    preferredCities: [],
    workModes: [],
    totalExperienceMonths: 0,
  },
  updatedAt: 0,
};

const splitList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

const optNum = (s: string): number | undefined => (s.trim() === '' || Number.isNaN(Number(s)) ? undefined : Number(s));

export function ProfilePage() {
  const stored = useLiveQuery(() => getProfile(), []);
  const [draft, setDraft] = useState<Profile | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pdfRef = useRef<HTMLInputElement>(null);
  const [resume, setResume] = useState<{ report: MergeReport; dropped: number } | null>(null);
  const [reading, setReading] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (stored && !draft) {
      setDraft(stored);
    }
  }, [stored, draft]);

  const todos = useMemo(() => (stored ? findProfileTodos(stored) : []), [stored]);

  async function importFile(file: File) {
    const res = parseProfileJson(await file.text());
    if (!res.ok) {
      setErrors(res.errors);
      setNotice(null);
      return;
    }
    await saveProfile(res.profile);
    setDraft(res.profile);
    setErrors([]);
    setNotice(`Imported ${file.name}.`);
  }

  /** Section 11 (v2): text from the PDF here, identity read locally, the rest through parse_resume. */
  async function importPdf(file: File) {
    setReading(true);
    setErrors([]);
    setNotice(null);
    setResume(null);
    try {
      const { pdfToText } = await import('@/lib/pdfText');
      const text = await pdfToText(await file.arrayBuffer());
      if (text.replace(/\s/g, '').length < 200) {
        setErrors(['This PDF has almost no text (is it a scanned image?). Export your resume as a text PDF and try again.']);
        return;
      }
      const res = await sendMessage('parseResume', { text });
      if (!res.ok) {
        setErrors([res.error]);
        return;
      }
      setResume({ report: mergeResume(draft ?? stored ?? EMPTY_PROFILE, res.identity, res.parsed), dropped: res.dropped });
    } catch (e) {
      setErrors([`Could not read this PDF: ${(e as Error).message}`]);
    } finally {
      setReading(false);
    }
  }

  async function save() {
    if (!draft) return;
    const res = validateProfile({ ...draft, updatedAt: Date.now() });
    if (!res.ok) {
      setErrors(res.errors);
      setNotice(null);
      return;
    }
    await saveProfile(res.profile);
    setDraft(res.profile);
    setErrors([]);
    setNotice('Profile saved.');
  }

  const importButton = (
    <>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importFile(f);
          e.target.value = '';
        }}
      />
      <Button variant="outline" onClick={() => fileRef.current?.click()}>
        <FileUp /> Import profile JSON
      </Button>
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
      <Button variant="outline" onClick={() => pdfRef.current?.click()} disabled={reading}>
        {reading ? <Loader2 className="animate-spin" /> : <FileText />} Import from PDF
      </Button>
    </>
  );

  const resumeReview = resume ? (
    <Alert variant="info">
      <div className="font-medium">From your resume</div>
      <p className="mt-1 text-xs">
        New: {describeAdded(resume.report.added)}. Nothing you already have is changed.
        {resume.dropped ? ` ${resume.dropped} item${resume.dropped === 1 ? ' was' : 's were'} left out because the text was not in the resume.` : ''}
      </p>
      <p className="mt-1 text-xs">Your name, email, phone and links were read on this computer only. Check the sections below, then Save.</p>
      <div className="mt-2 flex gap-2">
        <Button
          size="sm"
          onClick={() => {
            setDraft(resume.report.profile);
            setResume(null);
            setNotice('Added from your resume — review it, then press Save.');
          }}
        >
          Add to profile
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setResume(null)}>
          Discard
        </Button>
      </div>
    </Alert>
  ) : null;

  if (stored === undefined && !draft) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-semibold">Profile</h1>
        <EmptyState
          title="No profile yet"
          action={
            <>
              {importButton}
              <Button variant="ghost" onClick={() => setDraft(EMPTY_PROFILE)}>
                Start empty
              </Button>
            </>
          }
        >
          Forms are filled from your profile. Import your resume as a PDF, a profile file, or start from an empty one.
        </EmptyState>
        {resumeReview}
        {errors.length ? <ErrorList errors={errors} /> : null}
      </div>
    );
  }

  if (!draft) return null;

  const id = draft.identity;
  const sd = draft.screeningDefaults;
  const setId = (k: keyof Profile['identity'], value: string) =>
    setDraft({ ...draft, identity: { ...id, [k]: value === '' && !['fullName', 'firstName', 'lastName', 'email', 'phone', 'city', 'state'].includes(k) ? undefined : value } });
  const setSd = (patch: Partial<Profile['screeningDefaults']>) =>
    setDraft({ ...draft, screeningDefaults: { ...sd, ...patch } });
  const setEdu = (i: number, patch: Partial<EducationEntry>) =>
    setDraft({ ...draft, education: draft.education.map((e, j) => (j === i ? { ...e, ...patch } : e)) });
  const setSkill = (i: number, patch: Partial<SkillEntry>) =>
    setDraft({ ...draft, skills: draft.skills.map((s, j) => (j === i ? { ...s, ...patch } : s)) });

  const idInput = (k: keyof Profile['identity'], label: string, type = 'text') => (
    <Field label={label}>
      <Input type={type} value={id[k] ?? ''} onChange={(e) => setId(k, e.target.value)} />
    </Field>
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Profile</h1>
        <div className="flex gap-2">
          {importButton}
          <Button onClick={() => void save()}>
            <Save /> Save
          </Button>
        </div>
      </div>

      {todos.length ? (
        <Alert variant="warning">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="size-4" /> {todos.length} profile values still need you
          </div>
          <ul className="mt-2 list-inside list-disc text-xs">
            {todos.map((t) => (
              <li key={t}>{profilePathLabel(t)}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs">Fields left as TODO are never filled into forms.</p>
        </Alert>
      ) : null}
      {resumeReview}
      {notice ? <Alert variant="success">{notice}</Alert> : null}
      {errors.length ? <ErrorList errors={errors} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>Identity</CardTitle>
          <CardDescription>Filled locally by rules. Never sent to any AI provider.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          {idInput('fullName', 'Full name')}
          {idInput('firstName', 'First name')}
          {idInput('lastName', 'Last name')}
          {idInput('email', 'Email', 'email')}
          {idInput('phone', 'Phone', 'tel')}
          {idInput('altPhone', 'Alternate phone', 'tel')}
          {idInput('dob', 'Date of birth (YYYY-MM-DD)')}
          {idInput('gender', 'Gender')}
          {idInput('pincode', 'Pincode')}
          {idInput('city', 'City')}
          {idInput('state', 'State')}
          {idInput('country', 'Country (India if your state is Indian)')}
          {idInput('nationality', 'Citizenship (for example Indian)')}
          <Field label="Address" className="sm:col-span-3">
            <Input value={id.address ?? ''} onChange={(e) => setId('address', e.target.value)} />
          </Field>
          {idInput('linkedin', 'LinkedIn URL', 'url')}
          {idInput('github', 'GitHub URL', 'url')}
          {idInput('portfolio', 'Portfolio URL', 'url')}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>Education</CardTitle>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setDraft({
                ...draft,
                education: [
                  ...draft.education,
                  { level: 'ug', institution: '', endYear: new Date().getFullYear(), score: { kind: 'cgpa', value: 0, outOf: 10 } },
                ],
              })
            }
          >
            <Plus /> Add
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {draft.education.map((e, i) => (
            <div key={i} className="grid gap-3 rounded-md border p-3 sm:grid-cols-4">
              <Field label="Level">
                <Select value={e.level} onChange={(ev) => setEdu(i, { level: ev.target.value as EducationEntry['level'] })}>
                  {(['class10', 'class12', 'diploma', 'ug', 'pg'] as const).map((l) => (
                    <option key={l} value={l}>
                      {educationLevelLabel(l)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Institution" className="sm:col-span-3">
                <Input value={e.institution} onChange={(ev) => setEdu(i, { institution: ev.target.value })} />
              </Field>
              <Field label="Board">
                <Input value={e.board ?? ''} onChange={(ev) => setEdu(i, { board: ev.target.value || undefined })} />
              </Field>
              <Field label="Degree">
                <Input value={e.degree ?? ''} onChange={(ev) => setEdu(i, { degree: ev.target.value || undefined })} />
              </Field>
              <Field label="Branch" className="sm:col-span-2">
                <Input value={e.branch ?? ''} onChange={(ev) => setEdu(i, { branch: ev.target.value || undefined })} />
              </Field>
              <Field label="Start year">
                <Input type="number" value={e.startYear ?? ''} onChange={(ev) => setEdu(i, { startYear: optNum(ev.target.value) })} />
              </Field>
              <Field label="End year">
                <Input type="number" value={e.endYear} onChange={(ev) => setEdu(i, { endYear: Number(ev.target.value) })} />
              </Field>
              <Field label="Score" group>
                <div className="flex gap-1">
                  <Input
                    type="number"
                    step="0.01"
                    aria-label="Score"
                    value={e.score.value}
                    onChange={(ev) => setEdu(i, { score: { ...e.score, value: Number(ev.target.value) } })}
                  />
                  <Input
                    type="number"
                    aria-label="Out of"
                    title="Out of"
                    value={e.score.outOf}
                    onChange={(ev) => setEdu(i, { score: { ...e.score, outOf: Number(ev.target.value) } })}
                  />
                </div>
              </Field>
              <Field label="Score kind">
                <div className="flex gap-1">
                  <Select
                    value={e.score.kind}
                    onChange={(ev) => setEdu(i, { score: { ...e.score, kind: ev.target.value as EducationEntry['score']['kind'] } })}
                  >
                    <option value="cgpa">CGPA</option>
                    <option value="percentage">Percentage</option>
                    <option value="marks">Marks</option>
                  </Select>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Remove"
                    onClick={() => setDraft({ ...draft, education: draft.education.filter((_, j) => j !== i) })}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </Field>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Screening defaults</CardTitle>
          <CardDescription>Used for CTC, notice period, location and availability questions.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <Field label="Current CTC (LPA)" hint="Leave blank if fresher.">
            <Input type="number" step="0.1" value={sd.currentCtcLpa ?? ''} onChange={(e) => setSd({ currentCtcLpa: optNum(e.target.value) })} />
          </Field>
          <Field label="Expected CTC (LPA)">
            <Input type="number" step="0.1" value={sd.expectedCtcLpa ?? ''} onChange={(e) => setSd({ expectedCtcLpa: optNum(e.target.value) })} />
          </Field>
          <Field label="Expected stipend (₹/month)">
            <Input
              type="number"
              value={sd.expectedStipendMonthlyInr ?? ''}
              onChange={(e) => setSd({ expectedStipendMonthlyInr: optNum(e.target.value) })}
            />
          </Field>
          <Field label="Notice period (days)">
            <Input type="number" value={sd.noticePeriodDays} onChange={(e) => setSd({ noticePeriodDays: Number(e.target.value) || 0 })} />
          </Field>
          <Field label="Total full-time experience (months)">
            <Input
              type="number"
              value={sd.totalExperienceMonths}
              onChange={(e) => setSd({ totalExperienceMonths: Number(e.target.value) || 0 })}
            />
          </Field>
          <Field label="Internship duration (months)">
            <Input
              type="number"
              value={sd.internshipDurationMonths ?? ''}
              onChange={(e) => setSd({ internshipDurationMonths: optNum(e.target.value) })}
            />
          </Field>
          <Field label="Available from (YYYY-MM-DD)">
            <Input value={sd.availableFrom ?? ''} onChange={(e) => setSd({ availableFrom: e.target.value || undefined })} />
          </Field>
          <Field label="Preferred cities" hint="Comma-separated" className="sm:col-span-2">
            <Input value={sd.preferredCities.join(', ')} onChange={(e) => setSd({ preferredCities: splitList(e.target.value) })} />
          </Field>
          <Field label="Willing to relocate">
            <Select
              value={sd.willingToRelocate === undefined ? '' : String(sd.willingToRelocate)}
              onChange={(e) => setSd({ willingToRelocate: e.target.value === '' ? undefined : e.target.value === 'true' })}
            >
              <option value="">Not set</option>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </Select>
          </Field>
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-sm font-medium">Work modes</span>
            <div className="flex gap-4 text-sm">
              {(['remote', 'hybrid', 'onsite'] as WorkMode[]).map((m) => (
                <label key={m} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={sd.workModes.includes(m)}
                    onChange={(e) =>
                      setSd({ workModes: e.target.checked ? [...sd.workModes, m] : sd.workModes.filter((x) => x !== m) })
                    }
                  />
                  {workModeLabel(m)}
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 self-end text-sm">
            <input type="checkbox" checked={sd.immediateJoiner} onChange={(e) => setSd({ immediateJoiner: e.target.checked })} />
            Immediate joiner
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <div>
            <CardTitle>Skills</CardTitle>
            <CardDescription>Aliases are comma-separated. A skill without a track counts for all of them.</CardDescription>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDraft({ ...draft, skills: [...draft.skills, { name: '', aliases: [], group: '', tracks: [] }] })}
          >
            <Plus /> Add
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {draft.skills.length === 0 ? <p className="text-sm text-muted-foreground">No skills yet.</p> : null}
          {draft.skills.map((s, i) => (
            <div key={i} className="grid grid-cols-[1fr_1.2fr_1fr_auto_auto] items-center gap-2">
              <Input placeholder="Name" aria-label="Skill" value={s.name} onChange={(e) => setSkill(i, { name: e.target.value })} />
              <Input placeholder="Aliases" aria-label="Aliases" value={s.aliases.join(', ')} onChange={(e) => setSkill(i, { aliases: splitList(e.target.value) })} />
              <Input placeholder="Group" aria-label="Group" value={s.group} onChange={(e) => setSkill(i, { group: e.target.value })} />
              <TrackPicker label={`Tracks for ${s.name || `skill ${i + 1}`}`} value={s.tracks} onChange={(tracks) => setSkill(i, { tracks })} />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Remove skill"
                onClick={() => setDraft({ ...draft, skills: draft.skills.filter((_, j) => j !== i) })}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>

      <ExperienceEditor items={draft.experience} onChange={(experience) => setDraft({ ...draft, experience })} />
      <ProjectEditor items={draft.projects} onChange={(projects) => setDraft({ ...draft, projects })} />
      <OtherEditor profile={draft} onChange={(patch) => setDraft({ ...draft, ...patch })} />

      <div className="flex justify-end gap-2">
        <Button
          variant="destructive-quiet"
          onClick={() => setDeleting(true)}
        >
          Delete profile
        </Button>
        <Button onClick={() => void save()}>
          <Save /> Save
        </Button>
      </div>
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        onConfirm={() =>
          void db.profile.delete('me').then(() => {
            setDraft(null);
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

function ErrorList({ errors }: { errors: string[] }) {
  return (
    <Alert variant="error">
      <div className="font-medium">Could not use this profile:</div>
      <ul className="mt-1 list-inside list-disc text-xs">
        {errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </Alert>
  );
}

function describeAdded(a: MergeReport['added']): string {
  const parts = Object.entries(a)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k === 'identity' ? 'contact detail' : k}${n === 1 ? '' : k === 'identity' ? 's' : ''}`);
  return parts.length ? parts.join(', ') : 'nothing new';
}
