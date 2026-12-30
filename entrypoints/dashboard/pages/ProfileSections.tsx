// The Profile page's sections. Each edits the page's draft; nothing is stored before Save.
import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Sortable } from '@/components/ui/sortable';
import { TagInput } from '@/components/ui/tags';
import { TRACKS } from '@/lib/constants';
import { educationLevelLabel, monthYear, trackLabel, workModeLabel } from '@/lib/labels';
import { isTodo, type SectionId } from '@/lib/profile';
import type { EducationEntry, Profile, SkillEntry, Track, WorkMode } from '@/lib/types';
import { offer } from '@/lib/undo';
import { newId } from '@/lib/utils';

type Experience = Profile['experience'][number];
type Project = Profile['projects'][number];
type Bullet = Experience['bullets'][number];
type Cert = NonNullable<Profile['certifications']>[number];
type Change = (next: (p: Profile) => Profile) => void;
interface SectionProps {
  p: Profile;
  change: Change;
  /** Takes an "Undo" back when the page is left or the edits are discarded: there would be nothing to put the row into. */
  onOffer: (withdraw: () => void) => void;
}

/** By field path: what is not filled in yet, and what has to be fixed before saving. */
export const Marks = createContext<{ missing: ReadonlySet<string>; problems: ReadonlyMap<string, string> }>({ missing: new Set(), problems: new Map() });

function PathField({ path, ...props }: { path: string } & Omit<Parameters<typeof Field>[0], 'missing' | 'problem'>) {
  const { missing, problems } = useContext(Marks);
  return <Field {...props} missing={missing.has(path)} problem={problems.get(path)} />;
}

/** "TODO" from an imported file is shown as an empty box. */
const shown = (v: string | undefined) => (isTodo(v) ? '' : (v ?? ''));
const real = (list: readonly string[]) => list.filter((t) => !isTodo(t));
const orNone = (v: string) => v || undefined;
const optNum = (s: string): number | undefined => (s.trim() === '' || Number.isNaN(Number(s)) ? undefined : Number(s));
const without = <T,>(list: readonly T[], i: number) => list.filter((_, j) => j !== i);
const patched = <T,>(list: readonly T[], i: number, patch: Partial<T>) => list.map((x, j) => (j === i ? { ...x, ...patch } : x));
const inserted = <T,>(list: readonly T[], i: number, item: T) => [...list.slice(0, i), item, ...list.slice(i)];

const CITIES = ['Ahmedabad', 'Bengaluru', 'Bhopal', 'Chandigarh', 'Chennai', 'Delhi', 'Gurugram', 'Hyderabad', 'Indore', 'Jaipur', 'Kochi', 'Kolkata', 'Mumbai', 'Nagpur', 'Noida', 'Pune'];
const LANGUAGES = ['English', 'Hindi', 'Bengali', 'Gujarati', 'Kannada', 'Malayalam', 'Marathi', 'Odia', 'Punjabi', 'Tamil', 'Telugu', 'Urdu'];
const DEGREES = ['B.Tech', 'B.E.', 'B.Sc', 'BCA', 'B.Com', 'BBA', 'BA', 'M.Tech', 'M.Sc', 'MCA', 'MBA', 'MA', 'Diploma'];

function Suggest({ id, options }: { id: string; options: readonly string[] }) {
  return (
    <datalist id={id}>
      {options.map((o) => (
        <option key={o} value={o} />
      ))}
    </datalist>
  );
}

function Checkbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex w-fit items-center gap-1.5 text-sm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** Which kinds of job an item is for. None ticked = all of them. */
function TrackPicker({ value, onChange, of }: { value: Track[]; onChange: (t: Track[]) => void; of: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" role="group" aria-label={`Jobs to use ${of} for`}>
      <span className="text-muted-foreground">Use for</span>
      {[...new Set<Track>([...TRACKS, ...value])].map((t) => (
        <label key={t} className="flex items-center gap-1">
          <input type="checkbox" checked={value.includes(t)} onChange={(e) => onChange(e.target.checked ? [...value, t] : value.filter((x) => x !== t))} />
          {trackLabel(t)}
        </label>
      ))}
      {value.length ? null : <span className="text-muted-foreground">All jobs</span>}
    </div>
  );
}

function SectionHead({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {children ? <p className="max-w-prose text-sm text-muted-foreground">{children}</p> : null}
      </div>
      {action}
    </div>
  );
}

const AddButton = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <Button size="sm" variant="outline" onClick={onClick}>
    <Plus /> {children}
  </Button>
);

function Contact({ p, change }: SectionProps) {
  const id = p.identity;
  const set = (patch: Partial<Profile['identity']>) => change((x) => ({ ...x, identity: { ...x.identity, ...patch } }));
  const required = ['fullName', 'firstName', 'lastName', 'email', 'phone', 'city', 'state'];
  const box = (k: keyof Profile['identity'], label: string, more: React.InputHTMLAttributes<HTMLInputElement> & { hint?: string; wide?: string } = {}) => {
    const { hint, wide, ...input } = more;
    return (
      <PathField path={`identity.${k}`} label={label} {...(hint ? { hint } : {})} {...(wide ? { className: wide } : {})}>
        <Input {...input} value={shown(id[k])} onChange={(e) => set({ [k]: required.includes(k) ? e.target.value : orNone(e.target.value) })} />
      </PathField>
    );
  };
  return (
    <>
      <SectionHead title="Contact">Filled into forms on this computer. Never sent to any AI provider.</SectionHead>
      <div className="grid gap-4 sm:grid-cols-3">
        {box('fullName', 'Full name', { autoComplete: 'off', wide: 'sm:col-span-3' })}
        {box('firstName', 'First name', { hint: 'Taken from the full name if left empty' })}
        {box('lastName', 'Last name')}
        {box('dob', 'Date of birth', { type: 'date' })}
        {box('email', 'Email', { type: 'email', wide: 'sm:col-span-3' })}
        {box('phone', 'Phone', { type: 'tel' })}
        {box('altPhone', 'Second phone', { type: 'tel' })}
        {box('gender', 'Gender', { list: 'genders' })}
        <Suggest id="genders" options={['Female', 'Male', 'Non-binary', 'Prefer not to say']} />
        {box('address', 'Address', { wide: 'sm:col-span-3' })}
        {box('city', 'City', { list: 'cities' })}
        <Suggest id="cities" options={CITIES} />
        {box('state', 'State')}
        {box('pincode', 'Pincode', { inputMode: 'numeric' })}
        {box('country', 'Country', { hint: 'India if your state is Indian' })}
        {box('nationality', 'Citizenship', { hint: 'For example Indian' })}
        {box('linkedin', 'LinkedIn', { type: 'url', placeholder: 'https://linkedin.com/in/…', wide: 'sm:col-span-3' })}
        {box('github', 'GitHub', { type: 'url', placeholder: 'https://github.com/…', wide: 'sm:col-span-3' })}
        {box('portfolio', 'Website', { type: 'url', placeholder: 'https://…', wide: 'sm:col-span-3' })}
      </div>
    </>
  );
}

const SCORE_OUT_OF: Record<EducationEntry['score']['kind'], number> = { cgpa: 10, percentage: 100, marks: 500 };

function Education({ p, change, onOffer }: SectionProps) {
  const { problems, missing } = useContext(Marks);
  const list = p.education;
  const setList = (next: (l: EducationEntry[]) => EducationEntry[]) => change((x) => ({ ...x, education: next(x.education) }));
  const has = (l: EducationEntry['level']) => list.some((e) => e.level === l);
  const nextLevel = (['ug', 'class12', 'class10', 'pg', 'diploma'] as const).find((l) => !has(l)) ?? 'ug';
  return (
    <>
      <SectionHead
        title="Education"
        action={
          <AddButton onClick={() => setList((l) => [...l, { level: nextLevel, institution: '', endYear: 0, score: { kind: nextLevel.startsWith('class') ? 'percentage' : 'cgpa', value: 0, outOf: nextLevel.startsWith('class') ? 100 : 10 } }])}>
            Add education
          </AddButton>
        }
      >
        Many forms in India ask for Class 10 and Class 12 too.
      </SectionHead>
      {list.length === 0 ? <Nothing>No education yet.</Nothing> : null}
      <Suggest id="degrees" options={DEGREES} />
      <ul className="divide-y border-y empty:hidden">
        {list.map((e, i) => {
          const set = (patch: Partial<EducationEntry>) => setList((l) => patched(l, i, patch));
          const school = e.level === 'class10' || e.level === 'class12';
          const at = `education[${i}]`;
          const name = [educationLevelLabel(e.level), e.institution].filter(Boolean).join(', ');
          return (
            <li key={i} className="grid gap-3 py-4 sm:grid-cols-4" aria-label={name}>
              <PathField path={`${at}.level`} label="Level">
                <Select value={e.level} onChange={(ev) => set({ level: ev.target.value as EducationEntry['level'] })}>
                  {(['class10', 'class12', 'diploma', 'ug', 'pg'] as const).map((l) => (
                    <option key={l} value={l}>
                      {educationLevelLabel(l)}
                    </option>
                  ))}
                </Select>
              </PathField>
              <PathField path={`${at}.institution`} label={school ? 'School or college' : 'College'} className="sm:col-span-3">
                <Input value={shown(e.institution)} onChange={(ev) => set({ institution: ev.target.value })} />
              </PathField>
              {school || e.board ? (
                <PathField path={`${at}.board`} label="Board" className="sm:col-span-2">
                  <Input value={shown(e.board)} placeholder="CBSE" onChange={(ev) => set({ board: orNone(ev.target.value) })} />
                </PathField>
              ) : null}
              {!school || e.degree ? (
                <PathField path={`${at}.degree`} label="Degree">
                  <Input list="degrees" value={shown(e.degree)} placeholder="B.Tech" onChange={(ev) => set({ degree: orNone(ev.target.value) })} />
                </PathField>
              ) : null}
              {!school || e.branch ? (
                <PathField path={`${at}.branch`} label={school ? 'Stream' : 'Branch'} className={school ? 'sm:col-span-2' : 'sm:col-span-3'}>
                  <Input value={shown(e.branch)} onChange={(ev) => set({ branch: orNone(ev.target.value) })} />
                </PathField>
              ) : null}
              <PathField path={`${at}.startYear`} label="Start year">
                <Input type="number" value={e.startYear ?? ''} onChange={(ev) => set({ startYear: optNum(ev.target.value) })} />
              </PathField>
              <PathField path={`${at}.endYear`} label="End year">
                <Input type="number" value={e.endYear || ''} onChange={(ev) => set({ endYear: optNum(ev.target.value) ?? 0 })} />
              </PathField>
              <Field label="Score" group className="sm:col-span-4 lg:col-span-2" missing={missing.has(`${at}.score`)} problem={problems.get(`${at}.score.value`) ?? problems.get(`${at}.score.outOf`)}>
                <div className="flex items-center gap-1.5">
                  <Input
                    type="number"
                    step="0.01"
                    aria-label="Score"
                    aria-invalid={problems.has(`${at}.score.value`) || undefined}
                    value={e.score.value || ''}
                    onChange={(ev) => set({ score: { ...e.score, value: optNum(ev.target.value) ?? 0 } })}
                  />
                  <span className="shrink-0 text-muted-foreground">of</span>
                  <Input
                    type="number"
                    aria-label="Highest possible score"
                    aria-invalid={problems.has(`${at}.score.outOf`) || undefined}
                    value={e.score.outOf || ''}
                    onChange={(ev) => set({ score: { ...e.score, outOf: optNum(ev.target.value) ?? 0 } })}
                  />
                  <Select
                    aria-label="Kind of score"
                    className="w-auto"
                    value={e.score.kind}
                    onChange={(ev) => {
                      const kind = ev.target.value as EducationEntry['score']['kind'];
                      set({ score: { ...e.score, kind, outOf: SCORE_OUT_OF[kind] } });
                    }}
                  >
                    <option value="cgpa">CGPA</option>
                    <option value="percentage">Percent</option>
                    <option value="marks">Marks</option>
                  </Select>
                </div>
              </Field>
              <Remove
                className="sm:col-span-4"
                name={name}
                onRemove={() => {
                  setList((l) => without(l, i));
                  onOffer(offer('Removed', name, () => setList((l) => inserted(l, i, e))));
                }}
              />
            </li>
          );
        })}
      </ul>
    </>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => <p className="border-y py-6 text-sm text-muted-foreground">{children}</p>;

function Remove({ name, onRemove, className }: { name: string; onRemove: () => void; className?: string }) {
  return (
    <div className={className}>
      <Button size="sm" variant="destructive-quiet" className="-ml-3" aria-label={`Remove ${name}`} onClick={onRemove}>
        <Trash2 /> Remove
      </Button>
    </div>
  );
}

function Bullets({ at, bullets, onChange }: { at: string; bullets: Bullet[]; onChange: (next: (b: Bullet[]) => Bullet[]) => void }) {
  const { missing } = useContext(Marks);
  return (
    <div className="flex flex-col gap-2">
      <div>
        <h3 className="text-sm font-medium">Bullets</h3>
        <p className="text-xs text-muted-foreground">What you did, with numbers if you have them. AI drafts and resumes may only use what is written here.</p>
      </div>
      {missing.has(`${at}.bullets`) ? <p className="text-xs text-needs">No bullets yet</p> : null}
      <Sortable items={bullets} onChange={(next) => onChange(() => next)} nameOf={(_, i) => `bullet ${i + 1}`} className="divide-y border-y empty:hidden">
        {(b, i, controls) => (
          <div className="flex flex-col gap-1.5 py-2.5">
            <div className="flex items-start gap-1">
              <PathField path={`${at}.bullets[${i}].text`} label={`Bullet ${i + 1}`} className="flex-1 [&>label]:sr-only">
                <Textarea className="field-sizing-content min-h-9" value={shown(b.text)} onChange={(e) => onChange((l) => patched(l, i, { text: e.target.value }))} />
              </PathField>
              {controls}
              <Button variant="ghost" size="icon" className="w-7" aria-label={`Remove bullet ${i + 1}`} onClick={() => onChange((l) => without(l, i))}>
                <Trash2 />
              </Button>
            </div>
            <TrackPicker of={`bullet ${i + 1}`} value={b.tracks} onChange={(tracks) => onChange((l) => patched(l, i, { tracks }))} />
          </div>
        )}
      </Sortable>
      <div>
        <AddButton onClick={() => onChange((l) => [...l, { id: newId(), text: '', tracks: [] }])}>Add bullet</AddButton>
      </div>
    </div>
  );
}

/** Jobs or projects: one line each, opened to edit, so a long list can still be put in order. */
function EntryList<T extends { id: string }>({
  list,
  section,
  setList,
  onOffer,
  open,
  setOpen,
  title,
  detail,
  children,
}: {
  list: T[];
  section: 'experience' | 'projects';
  setList: (next: (l: T[]) => T[]) => void;
  onOffer: SectionProps['onOffer'];
  open: ReadonlySet<string>;
  setOpen: (next: ReadonlySet<string>) => void;
  title: (x: T) => string;
  detail: (x: T) => string;
  children: (x: T, i: number, set: (patch: Partial<T>) => void) => ReactNode;
}) {
  const { missing, problems } = useContext(Marks);
  const base = useId();
  const under = (paths: Iterable<string>, i: number) => [...paths].filter((p) => p.startsWith(`${section}[${i}]`)).length;
  return (
    <Sortable items={list} onChange={(next) => setList(() => next)} nameOf={title} className="divide-y border-y empty:hidden">
      {(x, i, controls) => {
        const toFix = under(problems.keys(), i);
        const gaps = under(missing, i);
        // Something to fix is never hidden.
        const isOpen = open.has(x.id) || toFix > 0;
        const Chevron = isOpen ? ChevronDown : ChevronRight;
        return (
          <div className="py-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={`${base}-${x.id}`}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-2 text-left hover:bg-muted"
                onClick={() => {
                  const next = new Set(open);
                  if (!next.delete(x.id)) next.add(x.id);
                  setOpen(next);
                }}
              >
                <Chevron aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{title(x)}</span>
                  {detail(x) ? <span className="block truncate text-xs text-muted-foreground">{detail(x)}</span> : null}
                </span>
                {toFix || gaps ? <span className="shrink-0 px-2 text-xs text-needs">{toFix ? `${toFix} to fix` : `${gaps} missing`}</span> : null}
              </button>
              {controls}
            </div>
            <div id={`${base}-${x.id}`} hidden={!isOpen} className="pb-4 pl-6 pt-2">
              {isOpen ? (
                <div className="flex flex-col gap-4">
                  {children(x, i, (patch) => setList((l) => l.map((y) => (y.id === x.id ? { ...y, ...patch } : y))))}
                  <Remove
                    name={title(x)}
                    onRemove={() => {
                      setList((l) => l.filter((y) => y.id !== x.id));
                      onOffer(offer('Removed', title(x), () => setList((l) => inserted(l, i, x))));
                    }}
                  />
                </div>
              ) : null}
            </div>
          </div>
        );
      }}
    </Sortable>
  );
}

/** A single entry is open from the start; with several, the list comes first. */
function useOpen(list: ReadonlyArray<{ id: string }>) {
  return useState<ReadonlySet<string>>(() => new Set(list.length === 1 ? [list[0]!.id] : []));
}

function ExperienceSection({ p, change, onOffer }: SectionProps) {
  const [open, setOpen] = useOpen(p.experience);
  const setList = (next: (l: Experience[]) => Experience[]) => change((x) => ({ ...x, experience: next(x.experience) }));
  return (
    <>
      <SectionHead
        title="Experience"
        action={
          <AddButton
            onClick={() => {
              const id = newId();
              setList((l) => [{ id, company: '', title: '', start: '', bullets: [{ id: newId(), text: '', tracks: [] }], tracks: [] }, ...l]);
              setOpen(new Set([...open, id]));
            }}
          >
            Add experience
          </AddButton>
        }
      >
        Jobs and internships. Put the latest first.
      </SectionHead>
      {p.experience.length === 0 ? <Nothing>No experience yet. Leave this empty if you have none.</Nothing> : null}
      <EntryList
        list={p.experience}
        section="experience"
        setList={setList}
        onOffer={onOffer}
        open={open}
        setOpen={setOpen}
        title={(x) => [shown(x.title), shown(x.company)].filter(Boolean).join(', ') || 'New experience'}
        detail={(x) => (x.start ? `${monthYear(x.start)} to ${x.end ? monthYear(x.end) : 'now'}` : '')}
      >
        {(x, i, set) => {
          const at = `experience[${i}]`;
          return (
            <>
              <div className="grid gap-3 sm:grid-cols-6">
                <PathField path={`${at}.title`} label="Job title" className="sm:col-span-3">
                  <Input value={shown(x.title)} onChange={(e) => set({ title: e.target.value })} />
                </PathField>
                <PathField path={`${at}.company`} label="Company" className="sm:col-span-3">
                  <Input value={shown(x.company)} onChange={(e) => set({ company: e.target.value })} />
                </PathField>
                <PathField path={`${at}.start`} label="Start" className="sm:col-span-2">
                  <Input type="month" value={x.start} onChange={(e) => set({ start: e.target.value })} />
                </PathField>
                <PathField path={`${at}.end`} label="End" hint="Leave empty if you still work here" className="sm:col-span-2">
                  <Input type="month" value={x.end ?? ''} onChange={(e) => set({ end: orNone(e.target.value) })} />
                </PathField>
                <PathField path={`${at}.mode`} label="Work mode" className="sm:col-span-2">
                  <Select value={x.mode ?? ''} onChange={(e) => set({ mode: (e.target.value || undefined) as Experience['mode'] })}>
                    <option value="">Not set</option>
                    {(['remote', 'hybrid', 'onsite'] as WorkMode[]).map((m) => (
                      <option key={m} value={m}>
                        {workModeLabel(m)}
                      </option>
                    ))}
                  </Select>
                </PathField>
              </div>
              <TrackPicker of="this experience" value={x.tracks} onChange={(tracks) => set({ tracks })} />
              <Bullets at={at} bullets={x.bullets} onChange={(next) => setList((l) => l.map((y) => (y.id === x.id ? { ...y, bullets: next(y.bullets) } : y)))} />
            </>
          );
        }}
      </EntryList>
    </>
  );
}

function ProjectSection({ p, change, onOffer }: SectionProps) {
  const [open, setOpen] = useOpen(p.projects);
  const setList = (next: (l: Project[]) => Project[]) => change((x) => ({ ...x, projects: next(x.projects) }));
  return (
    <>
      <SectionHead
        title="Projects"
        action={
          <AddButton
            onClick={() => {
              const id = newId();
              setList((l) => [{ id, name: '', tech: [], bullets: [{ id: newId(), text: '', tracks: [] }], tracks: [] }, ...l]);
              setOpen(new Set([...open, id]));
            }}
          >
            Add project
          </AddButton>
        }
      >
        Put the ones you want to show first at the top.
      </SectionHead>
      {p.projects.length === 0 ? <Nothing>No projects yet. Leave this empty if you have none.</Nothing> : null}
      <EntryList
        list={p.projects}
        section="projects"
        setList={setList}
        onOffer={onOffer}
        open={open}
        setOpen={setOpen}
        title={(x) => shown(x.name) || 'New project'}
        detail={(x) => real(x.tech).join(', ')}
      >
        {(x, i, set) => {
          const at = `projects[${i}]`;
          return (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <PathField path={`${at}.name`} label="Name">
                  <Input value={shown(x.name)} onChange={(e) => set({ name: e.target.value })} />
                </PathField>
                <PathField path={`${at}.link`} label="Link">
                  <Input type="url" placeholder="https://…" value={shown(x.link)} onChange={(e) => set({ link: orNone(e.target.value) })} />
                </PathField>
                <PathField path={`${at}.tech[0]`} label="Tech" hint="Press Enter or a comma after each one" className="sm:col-span-2">
                  <TagInput value={real(x.tech)} onChange={(tech) => set({ tech })} />
                </PathField>
              </div>
              <TrackPicker of="this project" value={x.tracks} onChange={(tracks) => set({ tracks })} />
              <Bullets at={at} bullets={x.bullets} onChange={(next) => setList((l) => l.map((y) => (y.id === x.id ? { ...y, bullets: next(y.bullets) } : y)))} />
            </>
          );
        }}
      </EntryList>
    </>
  );
}

function Skills({ p, change, onOffer }: SectionProps) {
  const [picked, setPicked] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const setList = (next: (l: SkillEntry[]) => SkillEntry[]) => change((x) => ({ ...x, skills: next(x.skills) }));
  const list = p.skills;
  const groups = [...new Set(list.map((s) => s.group.trim()))].sort((a, b) => Number(!a) - Number(!b)); // no group: last
  const skill = picked === null ? undefined : list[picked];
  const set = (patch: Partial<SkillEntry>) => picked !== null && setList((l) => patched(l, picked, patch));

  function add(names: string[]) {
    const known = new Set(list.flatMap((s) => [s.name, ...s.aliases]).map((n) => n.toLowerCase()));
    const fresh = names.filter((n) => !known.has(n.toLowerCase()));
    const again = names.filter((n) => known.has(n.toLowerCase()));
    setNote(again.length ? `${again.join(', ')}: already in the list.` : '');
    if (fresh.length) setList((l) => [...l.filter((s) => !isTodo(s.name)), ...fresh.map((name) => ({ name, aliases: [], group: '', tracks: [] }))]);
  }

  return (
    <>
      <SectionHead title="Skills">Pick a skill to add its other names, its group on the resume, or the jobs it is for.</SectionHead>
      <Field label="Add skills" hint={note || 'Press Enter or a comma after each one'}>
        <TagInput value={[]} onChange={add} placeholder="Python, SQL, Power BI" />
      </Field>
      {list.every((s) => isTodo(s.name)) ? <Nothing>No skills yet.</Nothing> : null}
      <div className="flex flex-col gap-4">
        {groups.map((g) => (
          <section key={g} aria-label={g || 'No group'} className="flex flex-col gap-1.5">
            {groups.length > 1 || g ? <h3 className="text-xs font-medium text-muted-foreground">{g || 'No group'}</h3> : null}
            <div className="flex flex-wrap gap-1.5">
              {list.map((s, i) =>
                s.group.trim() !== g || isTodo(s.name) ? null : (
                  <button
                    key={i}
                    type="button"
                    aria-expanded={picked === i}
                    onClick={() => setPicked(picked === i ? null : i)}
                    className="cursor-pointer rounded-sm border border-input bg-surface px-2 py-1 text-sm hover:bg-muted aria-expanded:border-primary aria-expanded:bg-primary aria-expanded:text-primary-foreground"
                  >
                    {s.name || 'Unnamed'}
                  </button>
                ),
              )}
            </div>
          </section>
        ))}
      </div>
      {skill && picked !== null ? (
        <section aria-label={`Skill: ${skill.name}`} className="grid gap-3 border-y py-4 sm:grid-cols-2">
          <PathField path={`skills[${picked}].name`} label="Name">
            <Input value={skill.name} onChange={(e) => set({ name: e.target.value })} />
          </PathField>
          <Field label="Group" hint="For example Languages, Tools or Data">
            <Input list="skill-groups" value={skill.group} onChange={(e) => set({ group: e.target.value })} />
          </Field>
          <Suggest id="skill-groups" options={groups.filter(Boolean)} />
          <Field label="Other names" hint="Such as ML for Machine Learning, so both are recognised in a job description" className="sm:col-span-2">
            <TagInput key={picked} value={real(skill.aliases)} onChange={(aliases) => set({ aliases })} />
          </Field>
          <div className="sm:col-span-2">
            <TrackPicker of={skill.name} value={skill.tracks} onChange={(tracks) => set({ tracks })} />
          </div>
          <Remove
            className="sm:col-span-2"
            name={skill.name}
            onRemove={() => {
              setPicked(null);
              setList((l) => without(l, picked));
              onOffer(offer('Removed', skill.name, () => setList((l) => inserted(l, picked, skill))));
            }}
          />
        </section>
      ) : null}
    </>
  );
}

function Preferences({ p, change }: SectionProps) {
  const s = p.screeningDefaults;
  const set = (patch: Partial<Profile['screeningDefaults']>) => change((x) => ({ ...x, screeningDefaults: { ...x.screeningDefaults, ...patch } }));
  type NumberKey = 'currentCtcLpa' | 'expectedCtcLpa' | 'expectedStipendMonthlyInr' | 'internshipDurationMonths' | 'noticePeriodDays' | 'totalExperienceMonths';
  const number = (k: NumberKey, label: string, hint?: string, always = false) => (
    <PathField path={`screeningDefaults.${k}`} label={label} {...(hint ? { hint } : {})}>
      <Input type="number" min={0} step="any" value={s[k] ?? ''} onChange={(e) => set({ [k]: optNum(e.target.value) ?? (always ? 0 : undefined) })} />
    </PathField>
  );
  return (
    <>
      <SectionHead title="Job preferences">Used for questions about pay, notice period, places and dates.</SectionHead>
      <div className="grid gap-4 sm:grid-cols-3">
        {number('expectedCtcLpa', 'Expected CTC (LPA)', '6 means ₹6 lakh a year')}
        {number('currentCtcLpa', 'Current CTC (LPA)', 'Leave empty if this is your first job')}
        {number('expectedStipendMonthlyInr', 'Expected stipend (₹ a month)')}
        {number('totalExperienceMonths', 'Full-time experience (months)', 'Not counting internships', true)}
        {number('internshipDurationMonths', 'Internship length (months)')}
        <PathField path="screeningDefaults.availableFrom" label="Available from">
          <Input type="date" value={s.availableFrom ?? ''} onChange={(e) => set({ availableFrom: orNone(e.target.value) })} />
        </PathField>
        {number('noticePeriodDays', 'Notice period (days)', '0 if you have none', true)}
        <div className="self-center sm:col-span-2">
          <Checkbox label="I can start right away" checked={s.immediateJoiner} onChange={(immediateJoiner) => set({ immediateJoiner })} />
        </div>
        <PathField path="screeningDefaults.preferredCities" label="Preferred cities" hint="Press Enter or a comma after each one" className="sm:col-span-3">
          <TagInput value={real(s.preferredCities)} suggestions={CITIES} onChange={(preferredCities) => set({ preferredCities })} />
        </PathField>
        <PathField path="screeningDefaults.willingToRelocate" label="Willing to relocate">
          <Select value={s.willingToRelocate === undefined ? '' : String(s.willingToRelocate)} onChange={(e) => set({ willingToRelocate: e.target.value === '' ? undefined : e.target.value === 'true' })}>
            <option value="">Not set</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </Select>
        </PathField>
        <PathField path="screeningDefaults.workModes" label="Work modes" group className="sm:col-span-2">
          <div className="flex h-9 items-center gap-4">
            {(['remote', 'hybrid', 'onsite'] as WorkMode[]).map((m) => (
              <Checkbox key={m} label={workModeLabel(m)} checked={s.workModes.includes(m)} onChange={(on) => set({ workModes: on ? [...s.workModes, m] : s.workModes.filter((x) => x !== m) })} />
            ))}
          </div>
        </PathField>
      </div>
    </>
  );
}

function More({ p, change, onOffer }: SectionProps) {
  const certs = p.certifications ?? [];
  const summaries: Record<string, string> = p.summaryByTrack ?? {};
  const setCerts = (next: (l: Cert[]) => Cert[]) => change((x) => ({ ...x, certifications: next(x.certifications ?? []) }));
  return (
    <>
      <SectionHead title="More about you" />
      <Field label="Languages you speak" hint="Press Enter or a comma after each one">
        <TagInput value={real(p.languages ?? [])} suggestions={LANGUAGES} onChange={(languages) => change((x) => ({ ...x, languages }))} />
      </Field>
      <section aria-label="Certificates" className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">Certificates</h3>
          <AddButton onClick={() => setCerts((l) => [...l, { name: '' }])}>Add certificate</AddButton>
        </div>
        <ul className="divide-y border-y empty:hidden">
          {certs.map((c, i) => (
            <li key={i} className="grid grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_6rem_auto] items-start gap-2 py-2.5">
              <Input aria-label="Certificate" placeholder="Name" value={shown(c.name)} onChange={(e) => setCerts((l) => patched(l, i, { name: e.target.value }))} />
              <Input aria-label="Given by" placeholder="Given by" value={shown(c.issuer)} onChange={(e) => setCerts((l) => patched(l, i, { issuer: orNone(e.target.value) }))} />
              <Input aria-label="Year" placeholder="Year" type="number" value={c.year ?? ''} onChange={(e) => setCerts((l) => patched(l, i, { year: optNum(e.target.value) }))} />
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove ${c.name || 'certificate'}`}
                onClick={() => {
                  setCerts((l) => without(l, i));
                  onOffer(offer('Removed', c.name || 'the certificate', () => setCerts((l) => inserted(l, i, c))));
                }}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      </section>
      <div className="flex flex-col gap-3">
        <div>
          <h3 className="text-sm font-medium">Summary at the top of your resume</h3>
          <p className="text-xs text-muted-foreground">Two or three sentences for each kind of job you apply to. A resume without one starts with your skills.</p>
        </div>
        {TRACKS.map((t) => (
          <PathField key={t} path={`summaryByTrack.${t}`} label={trackLabel(t)}>
            <Textarea
              className="field-sizing-content min-h-14"
              value={shown(summaries[t])}
              onChange={(e) =>
                change((x) => {
                  const next: Record<string, string> = { ...x.summaryByTrack, [t]: e.target.value };
                  if (!e.target.value.trim()) delete next[t];
                  return { ...x, summaryByTrack: next };
                })
              }
            />
          </PathField>
        ))}
      </div>
    </>
  );
}

export const SECTION_VIEWS: Record<SectionId, (props: SectionProps) => ReactNode> = {
  contact: Contact,
  education: Education,
  experience: ExperienceSection,
  projects: ProjectSection,
  skills: Skills,
  preferences: Preferences,
  more: More,
};
