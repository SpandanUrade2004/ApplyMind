// Which profile facts go with one open question (rule 4: only what the task needs). Pure; unit-tested.
import { courseDone } from './yesNo';
import type { Profile, Track } from './types';
import { forTrack, normTerm, skillsIn } from './validator';

/** Facts sent per question. The degree and the skills list always take two of them. */
export const MAX_FACTS = 10;

export interface DraftContext {
  /** Short JD summary, or the start of the JD text. */
  jdSummary?: string;
  track?: Track;
}

type Kind = 'education' | 'summary' | 'skills' | 'experience' | 'project' | 'certification';
interface Fact {
  text: string;
  kind: Kind;
  tracks: Track[];
  /** Index of the job or project line this bullet belongs to: a bullet is never sent without it. */
  head?: number;
}

const isTodo = (s: string | undefined) => !s?.trim() || /\bTODO\b/.test(s);

/**
 * Degree status in plain words. A course whose final year is over is "completed", even if the certificate has not
 * arrived; only a later end year (or this year before July) is "final-year / graduating".
 */
export function degreeFact(e: Profile['education'][number], now: Date = new Date()): string {
  const name = `${e.degree}${e.branch ? ` in ${e.branch}` : ''}`;
  return courseDone(e, now) ? `Completed ${name} in ${e.endYear}` : `${name} student, graduating in ${e.endYear}`;
}

function collect(p: Profile, now: Date): Fact[] {
  const facts: Fact[] = [];
  const add = (f: Fact) => (isTodo(f.text) ? -1 : facts.push(f) - 1);
  const top = p.education.find((e) => e.level === 'pg') ?? p.education.find((e) => e.level === 'ug');
  if (top?.degree) add({ text: degreeFact(top, now), kind: 'education', tracks: [] });
  for (const [track, text] of Object.entries(p.summaryByTrack ?? {})) add({ text, kind: 'summary', tracks: [track] });
  const skills = p.skills.map((s) => s.name).filter((n) => !isTodo(n));
  if (skills.length) add({ text: `Skills: ${skills.join(', ')}`, kind: 'skills', tracks: [] });
  const entry = (kind: Kind, head: string, tracks: Track[], bullets: Profile['projects'][number]['bullets']) => {
    const h = add({ text: head, kind, tracks });
    for (const b of bullets) add({ text: b.text, kind, tracks: b.tracks.length ? b.tracks : tracks, ...(h >= 0 ? { head: h } : {}) });
  };
  for (const x of p.experience) {
    entry('experience', `${x.title} at ${x.company} (${x.start} to ${x.end ?? 'present'}${x.mode ? `, ${x.mode}` : ''})`, x.tracks, x.bullets);
  }
  for (const pr of p.projects) {
    const tech = pr.tech.filter((t) => !isTodo(t));
    entry('project', `Project ${pr.name}${tech.length ? ` (${tech.join(', ')})` : ''}`, pr.tracks, pr.bullets);
  }
  for (const c of p.certifications ?? []) add({ text: `Certification: ${c.name}${c.issuer ? ` (${c.issuer})` : ''}`, kind: 'certification', tracks: [] });
  return facts;
}

/** Every non-identity profile fact, in profile order (rule 3: no identity). */
export function profileFacts(p: Profile, now: Date = new Date()): string[] {
  return collect(p, now).map((f) => f.text);
}

/** What a question is about, from its wording. */
const ASKS_FOR: Array<[Kind, RegExp]> = [
  ['project', /\b(projects?|built|build|made|proud|portfolio|technical|challeng\w*|problem|hackathon)\b/i],
  ['experience', /\b(experiences?|intern(ship)?s?|work(ed)?|jobs?|employ\w*|previous|responsibilit\w*|team)\b/i],
  ['education', /\b(degree|education|college|university|stud(y|ied|ies)|course\w*|academic\w*)\b/i],
  ['certification', /\b(certif\w*|courses?|training)\b/i],
  ['summary', /\b(yourself|about you|introduc\w*|background|hire you|good fit|strengths?|who are you)\b/i],
];
const STOP = new Set(
  'a an and any are as at be by can could describe did do does for from had has have how i in is it me most my of on or our please share so tell that the their them this to us was we were what when where which who why will with would you your role job company work experience project projects skills'.split(' '),
);
const words = (s: string) => new Set(normTerm(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w)).map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w)));
const shared = <T>(a: Iterable<T>, b: ReadonlySet<T>) => [...a].filter((x) => b.has(x)).length;

/**
 * The facts most relevant to one question, at most `MAX_FACTS`, in profile order. Ranked by the question first, then
 * the job, then the track. Several bullets of one entry count for less and less, so one long project does not
 * push out everything else.
 */
export function factsForQuestion(p: Profile, question: string, ctx: DraftContext = {}, now: Date = new Date()): string[] {
  const facts = collect(p, now);
  if (facts.length <= MAX_FACTS) return facts.map((f) => f.text);

  const kinds = new Set(ASKS_FOR.filter(([, re]) => re.test(question)).map(([k]) => k));
  const q = { skills: new Set(skillsIn(question).keys()), words: words(question) };
  const jd = { skills: new Set(skillsIn(ctx.jdSummary ?? '').keys()), words: words(ctx.jdSummary ?? '') };
  const own = facts.map((f) => {
    const s = skillsIn(f.text).keys();
    const mine = [...s];
    const w = words(f.text);
    return (
      (kinds.has(f.kind) ? 6 : 0) +
      4 * shared(mine, q.skills) +
      3 * shared(w, q.words) +
      Math.min(6, 2 * shared(mine, jd.skills)) +
      Math.min(2, 0.5 * shared(w, jd.words)) +
      (!ctx.track || !f.tracks.length ? 0 : forTrack(f.tracks, ctx.track) ? 1.5 : -1.5)
    );
  });
  // A bullet of a relevant project is relevant even when it does not repeat the project's name or tech.
  const score = facts.map((f, i) => own[i]! + (f.head === undefined ? 0 : 0.5 * own[f.head]!));

  const chosen = new Set(facts.flatMap((f, i) => (f.kind === 'education' || f.kind === 'skills' ? [i] : [])));
  const perEntry = new Map<number, number>();
  while (chosen.size < MAX_FACTS) {
    let best: number | undefined;
    let bestScore = -Infinity;
    facts.forEach((f, i) => {
      if (chosen.has(i)) return;
      const needsHead = f.head !== undefined && !chosen.has(f.head);
      if (needsHead && chosen.size + 2 > MAX_FACTS) return;
      const s = score[i]! - 1.5 * (perEntry.get(f.head ?? i) ?? 0);
      if (s > bestScore) [best, bestScore] = [i, s];
    });
    if (best === undefined) break;
    const head = facts[best]!.head;
    if (head !== undefined) chosen.add(head);
    chosen.add(best);
    perEntry.set(head ?? best, (perEntry.get(head ?? best) ?? 0) + 1);
  }
  return [...chosen].sort((a, b) => a - b).map((i) => facts[i]!.text);
}

/** Facts for one request with several short questions: what fits each of them, the plain screening facts, at most `max` in all. */
export function factsForAnswers(p: Profile, questions: string[], max = 20, now: Date = new Date()): string[] {
  const s = p.screeningDefaults;
  const languages = (p.languages ?? []).filter((l) => !isTodo(l));
  const plain = [
    ...(languages.length ? [`Languages: ${languages.join(', ')}`] : []),
    `Full-time work experience: ${s.totalExperienceMonths ? `${s.totalExperienceMonths} months` : 'none yet'}`,
    ...(s.workModes.length ? [`Accepts these work modes: ${s.workModes.join(', ')}`] : []),
  ];
  const wanted = new Set<string>();
  const perQuestion = questions.map((q) => factsForQuestion(p, q, {}, now));
  for (let i = 0; i < MAX_FACTS; i++) for (const list of perQuestion) if (list[i] !== undefined && wanted.size < max - plain.length) wanted.add(list[i]!);
  // In profile order, so a bullet still follows its job.
  return [...profileFacts(p, now).filter((f) => wanted.has(f)), ...plain];
}
