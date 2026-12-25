// Form editors for experience, projects, certifications, languages and summaries (Profile page).
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { TRACKS } from '@/lib/constants';
import { trackLabel, workModeLabel } from '@/lib/labels';
import type { Profile, Track } from '@/lib/types';
import { newId } from '@/lib/utils';

type Bullet = Profile['experience'][number]['bullets'][number];
type Experience = Profile['experience'][number];
type Project = Profile['projects'][number];

const splitList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** Track tags as checkboxes (no typos in track names). */
export function TrackPicker({ value, onChange, label }: { value: Track[]; onChange: (t: Track[]) => void; label: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs" role="group" aria-label={label}>
      {[...new Set<Track>([...TRACKS, ...value])].map((t) => (
        <label key={t} className="flex items-center gap-1">
          <input type="checkbox" checked={value.includes(t)} onChange={(e) => onChange(e.target.checked ? [...value, t] : value.filter((x) => x !== t))} />
          {trackLabel(t)}
        </label>
      ))}
    </div>
  );
}

function Bullets({ bullets, onChange }: { bullets: Bullet[]; onChange: (b: Bullet[]) => void }) {
  const set = (i: number, patch: Partial<Bullet>) => onChange(bullets.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  return (
    <div className="flex flex-col gap-2 sm:col-span-4">
      <span className="text-sm font-medium">Bullets</span>
      {bullets.map((b, i) => (
        <div key={b.id} className="flex flex-col gap-1 rounded-md border p-2">
          <div className="flex gap-2">
            <Textarea className="min-h-14" value={b.text} onChange={(e) => set(i, { text: e.target.value })} aria-label={`Bullet ${i + 1}`} />
            <Button variant="ghost" size="icon" aria-label={`Remove bullet ${i + 1}`} onClick={() => onChange(bullets.filter((_, j) => j !== i))}>
              <Trash2 />
            </Button>
          </div>
          <TrackPicker label={`Tracks for bullet ${i + 1}`} value={b.tracks} onChange={(tracks) => set(i, { tracks })} />
        </div>
      ))}
      <Button size="sm" variant="outline" className="self-start" onClick={() => onChange([...bullets, { id: newId(), text: '', tracks: [] }])}>
        <Plus /> Add bullet
      </Button>
    </div>
  );
}

function SectionHeader({ title, description, onAdd }: { title: string; description: string; onAdd: () => void }) {
  return (
    <CardHeader className="flex-row items-center justify-between">
      <div>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </div>
      <Button size="sm" variant="outline" onClick={onAdd}>
        <Plus /> Add
      </Button>
    </CardHeader>
  );
}

export function ExperienceEditor({ items, onChange }: { items: Experience[]; onChange: (x: Experience[]) => void }) {
  const set = (i: number, patch: Partial<Experience>) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <Card>
      <SectionHeader
        title="Experience"
        description="Bullets are the only facts AI drafts and resume rewrites may use. Dates as YYYY-MM; leave End empty if current."
        onAdd={() => onChange([...items, { id: newId(), company: '', title: '', start: '', bullets: [], tracks: [] }])}
      />
      <CardContent className="flex flex-col gap-4">
        {items.length === 0 ? <p className="text-sm text-muted-foreground">No experience yet.</p> : null}
        {items.map((x, i) => (
          <div key={x.id} className="grid gap-3 rounded-md border p-3 sm:grid-cols-4">
            <Field label="Title" className="sm:col-span-2">
              <Input value={x.title} onChange={(e) => set(i, { title: e.target.value })} />
            </Field>
            <Field label="Company" className="sm:col-span-2">
              <Input value={x.company} onChange={(e) => set(i, { company: e.target.value })} />
            </Field>
            <Field label="Start (YYYY-MM)">
              <Input value={x.start} placeholder="2026-01" onChange={(e) => set(i, { start: e.target.value.trim() })} />
            </Field>
            <Field label="End (YYYY-MM)">
              <Input value={x.end ?? ''} placeholder="current" onChange={(e) => set(i, { end: e.target.value.trim() || undefined })} />
            </Field>
            <Field label="Mode">
              <Select value={x.mode ?? ''} onChange={(e) => set(i, { mode: (e.target.value || undefined) as Experience['mode'] })}>
                <option value="">Not set</option>
                <option value="remote">{workModeLabel('remote')}</option>
                <option value="onsite">{workModeLabel('onsite')}</option>
                <option value="hybrid">{workModeLabel('hybrid')}</option>
              </Select>
            </Field>
            <div className="flex items-end justify-end">
              <Button variant="destructive-quiet" onClick={() => onChange(items.filter((_, j) => j !== i))}>
                <Trash2 /> Remove
              </Button>
            </div>
            <div className="sm:col-span-4">
              <TrackPicker label="Tracks" value={x.tracks} onChange={(tracks) => set(i, { tracks })} />
            </div>
            <Bullets bullets={x.bullets} onChange={(bullets) => set(i, { bullets })} />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function ProjectEditor({ items, onChange }: { items: Project[]; onChange: (x: Project[]) => void }) {
  const set = (i: number, patch: Partial<Project>) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <Card>
      <SectionHeader
        title="Projects"
        description="Tech is comma-separated."
        onAdd={() => onChange([...items, { id: newId(), name: '', tech: [], bullets: [], tracks: [] }])}
      />
      <CardContent className="flex flex-col gap-4">
        {items.length === 0 ? <p className="text-sm text-muted-foreground">No projects yet.</p> : null}
        {items.map((x, i) => (
          <div key={x.id} className="grid gap-3 rounded-md border p-3 sm:grid-cols-4">
            <Field label="Name">
              <Input value={x.name} onChange={(e) => set(i, { name: e.target.value })} />
            </Field>
            <Field label="Link" className="sm:col-span-2">
              <Input type="url" value={x.link ?? ''} onChange={(e) => set(i, { link: e.target.value.trim() || undefined })} />
            </Field>
            <div className="flex items-end justify-end">
              <Button variant="destructive-quiet" onClick={() => onChange(items.filter((_, j) => j !== i))}>
                <Trash2 /> Remove
              </Button>
            </div>
            <Field label="Tech" className="sm:col-span-4">
              {/* Edited as text and split on blur, so typing a comma does not jump the cursor. */}
              <Input key={x.tech.join(',')} defaultValue={x.tech.join(', ')} onBlur={(e) => set(i, { tech: splitList(e.target.value) })} />
            </Field>
            <div className="sm:col-span-4">
              <TrackPicker label="Tracks" value={x.tracks} onChange={(tracks) => set(i, { tracks })} />
            </div>
            <Bullets bullets={x.bullets} onChange={(bullets) => set(i, { bullets })} />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

type Cert = NonNullable<Profile['certifications']>[number];

export function OtherEditor({ profile, onChange }: { profile: Profile; onChange: (p: Partial<Profile>) => void }) {
  const certs = profile.certifications ?? [];
  const setCert = (i: number, patch: Partial<Cert>) => onChange({ certifications: certs.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const summaries: Record<string, string> = profile.summaryByTrack ?? {};
  return (
    <Card>
      <CardHeader>
        <CardTitle>Certifications, languages and summaries</CardTitle>
        <CardDescription>The summary for a track opens resumes tailored for that track.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Certifications</span>
          {certs.map((c, i) => (
            <div key={i} className="grid grid-cols-[2fr_1.5fr_6rem_auto] gap-2">
              <Input placeholder="Name" value={c.name} onChange={(e) => setCert(i, { name: e.target.value })} />
              <Input placeholder="Issuer" value={c.issuer ?? ''} onChange={(e) => setCert(i, { issuer: e.target.value || undefined })} />
              <Input
                placeholder="Year"
                type="number"
                value={c.year ?? ''}
                onChange={(e) => setCert(i, { year: e.target.value ? Number(e.target.value) : undefined })}
              />
              <Button variant="ghost" size="icon" aria-label="Remove certification" onClick={() => onChange({ certifications: certs.filter((_, j) => j !== i) })}>
                <Trash2 />
              </Button>
            </div>
          ))}
          <Button size="sm" variant="outline" className="self-start" onClick={() => onChange({ certifications: [...certs, { name: '' }] })}>
            <Plus /> Add certification
          </Button>
        </div>
        <Field label="Languages" hint="Comma-separated">
          <Input
            key={(profile.languages ?? []).join(',')}
            defaultValue={(profile.languages ?? []).join(', ')}
            onBlur={(e) => onChange({ languages: splitList(e.target.value) })}
          />
        </Field>
        {TRACKS.map((t) => (
          <Field key={t} label={`Summary for ${trackLabel(t)}`}>
            <Textarea
              value={summaries[t] ?? ''}
              onChange={(e) => {
                const next: Record<string, string> = { ...summaries, [t]: e.target.value };
                if (!e.target.value.trim()) delete next[t];
                onChange({ summaryByTrack: next });
              }}
            />
          </Field>
        ))}
      </CardContent>
    </Card>
  );
}
