// Resume tailoring (section 11): which bullets to reword, what the review holds, and the final resume content.
// Pure and unit-tested. The AI only rewords single bullets; everything else here is deterministic.
import { TODO_MARKER } from './constants';
import { formKey } from './metrics';
import type { RewriteBullet, RewriteBulletInput, RewriteBulletOutput } from './prompts/rewrite_bullet';
import { makeRedactor } from './redact';
import type {
  Application, Bullet, BulletReview, EducationEntry, ExperienceEntry, PinnedJd, Profile, ProjectEntry, Tailoring, TailoredResume, Track,
} from './types';
import {
  canonical, claimId, forTrack, maxCharsFor, normTerm, profileTerms, rewriteProblems, skillsIn, type KeywordMatch, type RewriteCheck,
} from './validator';

/** Bullets per request: a failed or slow request then only costs these few. */
export const REWRITE_BATCH = 4;

const isTodo = (s: string | undefined) => !s?.trim() || new RegExp(`\\b${TODO_MARKER}\\b`).test(s);
const real = (s: string | undefined) => (isTodo(s) ? undefined : s!.trim());

type Entry = ExperienceEntry | ProjectEntry;
const isExperience = (e: Entry): e is ExperienceEntry => 'company' in e;
export const entryName = (e: Entry) => (isExperience(e) ? [real(e.title), real(e.company)].filter(Boolean).join(', ') : (real(e.name) ?? 'Project'));

/** Bullets for the track (untagged ones always count). An entry whose bullets are all tagged otherwise keeps them all. */
export function bulletsFor(e: Entry, track?: Track): Bullet[] {
  const usable = e.bullets.filter((b) => !isTodo(b.text));
  const tagged = usable.filter((b) => forTrack(b.tracks, track));
  return tagged.length ? tagged : usable;
}

/** Entries used by default for a track; the user can add the others in the review. */
export function defaultEntries(p: Profile, track?: Track): string[] {
  return [...p.experience, ...p.projects].filter((e) => forTrack(e.tracks, track)).map((e) => e.id);
}

/** What backs a bullet up besides its text. Nothing from other entries, so a skill never moves between jobs. */
function factsFor(e: Entry): string[] {
  if (isExperience(e)) return [real(e.title) ? `Job title: ${e.title.trim()}` : ''].filter(Boolean);
  const tech = e.tech.filter((t) => !isTodo(t));
  return [real(e.name) ? `Project: ${e.name.trim()}` : '', tech.length ? `Tech used: ${tech.join(', ')}` : ''].filter(Boolean);
}

const profileSkillNames = (p: Profile) => profileTerms(p).flatMap((t) => [t.term, t.said]);

/** The honesty check for one bullet, whoever wrote the text (the AI, or the user when editing). */
export function checkFor(p: Profile, e: Entry, original: string, match: Pick<KeywordMatch, 'missing'>, jdCompany?: string): (text: string) => string[] {
  const base: Omit<RewriteCheck, 'rewrite'> = {
    original,
    facts: [...factsFor(e), ...(isExperience(e) && real(e.company) ? [e.company] : [])],
    profileSkills: profileSkillNames(p),
    forbidden: [...match.missing, ...(jdCompany ? [jdCompany] : [])],
    maxChars: maxCharsFor(original),
  };
  return (rewrite) => rewriteProblems({ ...base, rewrite });
}

export interface RewritePlan {
  /** One row per bullet of the chosen entries, in resume order. */
  reviews: BulletReview[];
  /** Requests to send: small batches of bullets that can gain a keyword. */
  requests: RewriteBulletInput[];
}

/**
 * Picks the bullets worth rewording: those that already show a matched JD keyword but do not use the JD's wording.
 * A keyword is allowed for a bullet only if the bullet's own text or facts name the same skill or a synonym.
 */
export function planRewrites(p: Profile, match: KeywordMatch, track: Track | undefined, included: string[], jdCompany?: string): RewritePlan {
  const redactor = makeRedactor(p.identity);
  const names = profileSkillNames(p);
  const reviews: BulletReview[] = [];
  const toSend: Array<{ bullet: RewriteBullet; check: (t: string) => string[] }> = [];
  for (const e of [...p.experience, ...p.projects].filter((x) => included.includes(x.id))) {
    const facts = factsFor(e);
    for (const b of bulletsFor(e, track)) {
      const original = b.text.trim();
      const shown = skillsIn([original, ...facts].join(' . '), names, claimId);
      const said = ` ${normTerm(original)} `;
      const backed = match.matched.filter((k) => shown.has(claimId(k)));
      const keywords = backed.filter((k) => !said.includes(` ${normTerm(k)} `));
      const review: BulletReview = { id: b.id, entryId: e.id, where: entryName(e), original, keywords, choice: 'original' };
      reviews.push(review);
      if (!keywords.length) {
        review.note = backed.length ? 'Already uses the job description’s words.' : 'Nothing in this job description matches this bullet.';
      } else if (redactor.redact([original, ...facts].join('\n')) !== [original, ...facts].join('\n')) {
        // A placeholder could not be put back reliably, and the detail must not leave the browser (rule 3).
        review.note = 'Contains personal details, so it is not sent to the AI.';
      } else {
        toSend.push({ bullet: { id: `b${toSend.length + 1}`, text: original, keywords, facts, maxChars: maxCharsFor(original) }, check: checkFor(p, e, original, match, jdCompany) });
        review.requestId = toSend.at(-1)!.bullet.id;
      }
    }
  }
  const checks = new Map(toSend.map((x) => [x.bullet.id, x.check]));
  const requests: RewriteBulletInput[] = [];
  for (let i = 0; i < toSend.length; i += REWRITE_BATCH) {
    requests.push({ bullets: toSend.slice(i, i + REWRITE_BATCH).map((x) => x.bullet), check: (id, text) => checks.get(id)?.(text) ?? ['unknown bullet'] });
  }
  return { reviews, requests };
}

export type RewriteAnswer = { ok: true; output: RewriteBulletOutput } | { ok: false; error: string };

/** Puts the answers on the review rows. Every rewrite is checked again here: a refused one never becomes a proposal. */
export function applyRewrites(plan: RewritePlan, answers: RewriteAnswer[]): BulletReview[] {
  const byId = new Map<string, Partial<BulletReview>>();
  plan.requests.forEach((req, i) => {
    const a = answers[i];
    for (const b of req.bullets) {
      if (!a?.ok) {
        byId.set(b.id, { note: `Not reworded: ${a?.error ?? 'no answer'}` });
        continue;
      }
      const text = a.output.rewrites.find((r) => r.id === b.id)?.text.trim();
      if (!text) byId.set(b.id, { note: 'The AI skipped this bullet.' });
      else if (text === b.text) byId.set(b.id, { note: 'No honest improvement found.' });
      else {
        const problems = req.check(b.id, text);
        byId.set(b.id, problems.length ? { rejected: { text, problems } } : { proposed: text });
      }
    }
  });
  return plan.reviews.map(({ requestId, ...r }) => ({ ...r, ...(requestId ? byId.get(requestId) : {}) }));
}

/** Keeps what the user already accepted or edited when tailoring runs again on an unchanged bullet. */
export function keepChoices(next: BulletReview[], prev: BulletReview[] | undefined): BulletReview[] {
  const old = new Map((prev ?? []).filter((r) => r.choice !== 'original').map((r) => [r.id, r]));
  return next.map((r) => {
    const o = old.get(r.id);
    return o && o.original === r.original ? { ...o, where: r.where } : r;
  });
}

export function chosenText(r: BulletReview | undefined, current: string): string {
  // A bullet edited in the profile after tailoring wins over an old review.
  if (!r || r.original !== current) return current;
  if (r.choice === 'edited') return r.edited?.trim() || current;
  return r.choice === 'proposed' ? (r.proposed ?? current) : current;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function monthYear(ym: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(ym);
  return m ? `${MONTHS[Number(m[2]) - 1] ?? ''} ${m[1]}`.trim() : ym;
}

const LEVELS: Record<EducationEntry['level'], string> = { class10: 'Class X', class12: 'Class XII', diploma: 'Diploma', ug: 'Bachelor’s degree', pg: 'Master’s degree' };

function educationLine(e: EducationEntry): TailoredResume['education'][number] {
  const degree = [real(e.degree), real(e.branch)].filter(Boolean).join(', ') || LEVELS[e.level];
  const { kind, value, outOf } = e.score;
  const score = !value ? undefined : kind === 'percentage' ? `${value}%` : kind === 'cgpa' ? `CGPA ${value}/${outOf}` : `${value}/${outOf} (${((value / outOf) * 100).toFixed(2).replace(/\.?0+$/, '')}%)`;
  return {
    title: real(e.board) ? `${degree} (${e.board!.trim()})` : degree,
    place: real(e.institution) ?? '',
    dates: e.startYear ? `${e.startYear} – ${e.endYear}` : String(e.endYear),
    ...(score ? { score } : {}),
  };
}

/**
 * The resume's content without identity: that is added from the profile when the PDF is made. Matched skills and
 * projects come first; nothing is added that the profile does not have.
 */
export function buildResume(p: Profile, jd: Pick<PinnedJd, 'company' | 'role' | 'url' | 'text'>, match: KeywordMatch, t: Pick<Tailoring, 'track' | 'included' | 'bullets'>): TailoredResume {
  const reviews = new Map(t.bullets.map((b) => [b.id, b]));
  const wanted = new Set(match.matched.map(canonical));
  const hits = (texts: string[]) => texts.filter((x) => wanted.has(canonical(x))).length;
  const bullets = (e: Entry) => bulletsFor(e, t.track).map((b) => chosenText(reviews.get(b.id), b.text.trim()));

  const groups = new Map<string, Array<{ name: string; hit: number }>>();
  for (const s of p.skills) {
    if (isTodo(s.name) || !forTrack(s.tracks, t.track)) continue;
    const g = real(s.group) ?? 'Other';
    groups.set(g, [...(groups.get(g) ?? []), { name: s.name.trim(), hit: Math.min(1, hits([s.name, ...s.aliases])) }]);
  }
  const skills = [...groups]
    .map(([group, list]) => ({ group, names: list.sort((a, b) => b.hit - a.hit).map((x) => x.name), hit: list.reduce((n, x) => n + x.hit, 0) }))
    .sort((a, b) => b.hit - a.hit)
    .map(({ group, names }) => ({ group, names }));

  const summary = t.track ? real(p.summaryByTrack?.[t.track]) : undefined;
  return {
    job: { company: jd.company ?? '', role: jd.role ?? '', url: jd.url, score: match.score, jdText: jd.text },
    ...(summary ? { summary } : {}),
    skills,
    experience: p.experience
      .filter((e) => t.included.includes(e.id) && real(e.company))
      .sort((a, b) => (b.end ?? '9999').localeCompare(a.end ?? '9999') || b.start.localeCompare(a.start))
      .map((e) => ({
        title: real(e.title) ?? '',
        company: e.company.trim(),
        dates: `${monthYear(e.start)} – ${e.end ? monthYear(e.end) : 'Present'}`,
        ...(e.mode ? { mode: { remote: 'Remote', onsite: 'On-site', hybrid: 'Hybrid' }[e.mode] } : {}),
        bullets: bullets(e),
      })),
    projects: p.projects
      .filter((e) => t.included.includes(e.id) && real(e.name))
      .map((e) => ({ e, n: hits(e.tech) }))
      .sort((a, b) => b.n - a.n)
      .map(({ e }) => ({ name: e.name.trim(), ...(real(e.link) ? { link: e.link!.trim() } : {}), tech: e.tech.filter((x) => !isTodo(x)), bullets: bullets(e) })),
    education: [...p.education].sort((a, b) => b.endYear - a.endYear).map(educationLine),
    certifications: (p.certifications ?? []).filter((c) => !isTodo(c.name)).map((c) => [c.name.trim(), real(c.issuer), c.year].filter(Boolean).join(', ')),
    languages: (p.languages ?? []).filter((l) => !isTodo(l)),
  };
}

/** Plain text of a version, for the side-by-side comparison. */
export function resumeText(r: TailoredResume): string {
  const out: string[] = [];
  const add = (heading: string, lines: string[]) => lines.length && out.push(heading.toUpperCase(), ...lines, '');
  add('Summary', r.summary ? [r.summary] : []);
  add('Skills', r.skills.map((s) => `${s.group}: ${s.names.join(', ')}`));
  add('Experience', r.experience.flatMap((e) => [`${[e.title, e.company].filter(Boolean).join(', ')} (${e.dates})`, ...e.bullets.map((b) => `• ${b}`)]));
  add('Projects', r.projects.flatMap((p) => [`${p.name}${p.tech.length ? ` (${p.tech.join(', ')})` : ''}`, ...p.bullets.map((b) => `• ${b}`)]));
  add('Education', r.education.map((e) => [e.title, e.place, e.dates, e.score].filter(Boolean).join(', ')));
  add('Certifications', r.certifications);
  add('Languages', r.languages.length ? [r.languages.join(', ')] : []);
  return out.join('\n').trim();
}

/** e.g. "Asha-Example-Acme-Product-Intern.pdf" */
export function resumeFileName(fullName: string, job: { company: string; role: string }): string {
  const parts = [real(fullName) ?? 'Resume', job.company, job.role].map((s) => s.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40));
  return `${parts.filter(Boolean).join('-')}.pdf`;
}

/** An application already logged for the pinned job that has no resume linked yet. */
export function applicationFor(apps: Application[], pin: Pick<PinnedJd, 'url' | 'company' | 'role' | 'pinnedAt'>): Application | undefined {
  const same = (a = '', b = '') => normTerm(a) !== '' && normTerm(a) === normTerm(b);
  return apps
    .filter((a) => !a.resumeVersionId && a.appliedOn >= pin.pinnedAt)
    .filter((a) => (pin.url !== '' && formKey(a.url) === formKey(pin.url)) || (same(a.company, pin.company) && same(a.role, pin.role)))
    .sort((a, b) => b.appliedOn - a.appliedOn)[0];
}
