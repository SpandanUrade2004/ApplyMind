// Resume import (section 11, v2): identity is read locally with regexes, the rest comes from parse_resume and is
// offered item by item, without overwriting anything the user already has. Pure; unit-tested.
import { normalizeLabel } from './fieldTypes';
import { educationLevelLabel, monthYear } from './labels';
import type { SectionId } from './profile';
import type { ParseResumeOutput } from './prompts/parse_resume';
import type { Profile } from './types';
import { newId } from './utils';
import { canonical } from './validator';

export type FoundIdentity = Partial<Pick<Profile['identity'], 'fullName' | 'firstName' | 'lastName' | 'email' | 'phone' | 'linkedin' | 'github' | 'portfolio'>>;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?:\+?91[\s-]?)?(?:0)?([6-9]\d{4}[\s-]?\d{5})\b/;
const LINKEDIN = /(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[A-Za-z0-9_-]+\/?/i;
const GITHUB = /(?:https?:\/\/)?(?:www\.)?github\.com\/[A-Za-z0-9-]+\/?/i;
const URL = /(?:https?:\/\/)[^\s)]+/i;

const withScheme = (u: string) => (/^https?:\/\//i.test(u) ? u : `https://${u}`).replace(/\/+$/, '');

/** Name, email, phone and profile links from the resume header, read locally (never sent to the AI). */
export function parseIdentity(text: string): FoundIdentity {
  const out: FoundIdentity = {};
  const email = EMAIL.exec(text)?.[0];
  if (email) out.email = email;
  const phone = PHONE.exec(text)?.[1];
  if (phone) out.phone = phone.replace(/\D/g, '');
  const li = LINKEDIN.exec(text)?.[0];
  if (li) out.linkedin = withScheme(li);
  const gh = GITHUB.exec(text)?.[0];
  if (gh) out.github = withScheme(gh);
  const other = text.match(new RegExp(URL.source, 'gi'))?.find((u) => !/linkedin\.com|github\.com/i.test(u));
  if (other) out.portfolio = withScheme(other);
  // The name: the first short line of 2–4 capitalised words, before anything else.
  for (const line of text.split('\n').slice(0, 6).map((l) => l.trim())) {
    if (/^[A-Z][A-Za-z'.-]+(?: [A-Z][A-Za-z'.-]+){1,3}$/.test(line) && !/resume|curriculum|vitae/i.test(line)) {
      const parts = line.split(' ');
      out.fullName = line;
      out.firstName = parts[0]!;
      out.lastName = parts[parts.length - 1]!;
      break;
    }
  }
  return out;
}

/** The identity to redact with: the profile's own, plus what the resume shows (a new user has no profile yet). */
export function identityForRedaction(profile: Profile | undefined, found: FoundIdentity): Profile['identity'] {
  const base: Profile['identity'] = profile?.identity ?? { fullName: '', firstName: '', lastName: '', email: '', phone: '', city: '', state: '' };
  const pick = (a: string | undefined, b: string | undefined) => (a && !/\bTODO\b/.test(a) ? a : (b ?? ''));
  return {
    ...base,
    fullName: pick(base.fullName, found.fullName),
    firstName: pick(base.firstName, found.firstName),
    lastName: pick(base.lastName, found.lastName),
    email: pick(base.email, found.email),
    phone: pick(base.phone, found.phone),
    ...(pick(base.linkedin, found.linkedin) ? { linkedin: pick(base.linkedin, found.linkedin) } : {}),
    ...(pick(base.github, found.github) ? { github: pick(base.github, found.github) } : {}),
    ...(pick(base.portfolio, found.portfolio) ? { portfolio: pick(base.portfolio, found.portfolio) } : {}),
  };
}

const key = (...parts: Array<string | undefined>) => parts.map((p) => normalizeLabel(p ?? '')).join('|');
const isEmpty = (v: string | undefined) => !v?.trim() || /\bTODO\b/.test(v);
const ym = (v: string | null) => (v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : undefined);

/** One thing the resume has and the profile does not. The user picks which of them are added. */
export interface ResumeItem {
  key: string;
  section: SectionId;
  title: string;
  detail?: string;
  /** Bullets, shown in full. */
  lines?: string[];
  /** What the resume did not say and the user has to add. */
  missing?: string;
  apply: (p: Profile) => Profile;
}

const CONTACT: Array<[Exclude<keyof FoundIdentity, 'fullName' | 'firstName' | 'lastName'>, string]> = [
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['linkedin', 'LinkedIn'],
  ['github', 'GitHub'],
  ['portfolio', 'Website'],
];

/**
 * What the resume would add. Existing entries and filled contact details are never changed. `known`: how many things
 * in the resume the profile already has.
 */
export function resumeItems(profile: Profile, found: FoundIdentity, parsed: ParseResumeOutput): { items: ResumeItem[]; known: number } {
  const items: ResumeItem[] = [];
  let known = 0;
  // Each item is applied here too, so something the resume lists twice is offered once.
  let p = profile;
  const add = (item: Omit<ResumeItem, 'key'>) => {
    items.push({ ...item, key: `${item.section}:${items.length}` });
    p = item.apply(p);
  };

  const names = (['fullName', 'firstName', 'lastName'] as const).filter((k) => found[k] && isEmpty(p.identity[k]));
  if (names.length) {
    const patch = Object.fromEntries(names.map((k) => [k, found[k]!]));
    add({ section: 'contact', title: 'Name', detail: found.fullName ?? '', apply: (x) => ({ ...x, identity: { ...x.identity, ...patch } }) });
  } else if (found.fullName) known++;
  for (const [k, title] of CONTACT) {
    const value = found[k];
    if (!value) continue;
    if (!isEmpty(p.identity[k])) known++;
    else add({ section: 'contact', title, detail: value, apply: (x) => ({ ...x, identity: { ...x.identity, [k]: value } }) });
  }

  for (const e of parsed.education) {
    if (p.education.some((x) => x.level === e.level)) {
      known++;
      continue;
    }
    const cgpa = e.scoreKind === 'cgpa' || !e.scoreKind;
    const entry: Profile['education'][number] = {
      level: e.level,
      institution: e.institution,
      ...(e.board ? { board: e.board } : {}),
      ...(e.degree ? { degree: e.degree } : {}),
      ...(e.branch ? { branch: e.branch } : {}),
      ...(e.startYear !== null ? { startYear: e.startYear } : {}),
      endYear: e.endYear ?? 0,
      score: { kind: e.scoreKind ?? 'cgpa', value: e.scoreValue ?? 0, outOf: e.scoreOutOf || (cgpa ? 10 : 100) },
    };
    const missing = [e.endYear === null && 'the end year', !e.scoreValue && 'the score'].filter(Boolean).join(' and ');
    const years = [e.startYear, e.endYear].filter(Boolean).join(' to ');
    const score = e.scoreValue ? (entry.score.kind === 'percentage' ? `${e.scoreValue}%` : `${cgpa ? 'CGPA ' : ''}${e.scoreValue} of ${entry.score.outOf}`) : '';
    add({
      section: 'education',
      title: [e.degree, e.branch].filter(Boolean).join(', ') || educationLevelLabel(e.level),
      detail: [e.institution, years, score].filter(Boolean).join(' · '),
      ...(missing ? { missing } : {}),
      apply: (x) => ({ ...x, education: [...x.education, entry] }),
    });
  }

  const bulletsOf = (texts: string[]) => texts.map((text) => ({ id: newId(), text, tracks: [] }));
  for (const e of parsed.experience) {
    if (p.experience.some((y) => key(y.company, y.title) === key(e.company, e.title))) {
      known++;
      continue;
    }
    const start = ym(e.start);
    const end = ym(e.end);
    const entry: Profile['experience'][number] = {
      id: newId(),
      company: e.company,
      title: e.title,
      ...(e.mode ? { mode: e.mode } : {}),
      start: start ?? '',
      ...(end ? { end } : {}),
      bullets: bulletsOf(e.bullets),
      tracks: [],
    };
    add({
      section: 'experience',
      title: `${e.title}, ${e.company}`,
      detail: start ? `${monthYear(start)} to ${end ? monthYear(end) : 'now'}` : '',
      lines: e.bullets,
      ...(start ? {} : { missing: 'the start month' }),
      apply: (x) => ({ ...x, experience: [...x.experience, entry] }),
    });
  }

  for (const r of parsed.projects) {
    const at = p.projects.find((y) => key(y.name) === key(r.name));
    // A project the profile lists only as a TODO placeholder gets the resume's tech and bullets.
    if (at && !(at.bullets.every((b) => isEmpty(b.text)) && at.tech.every(isEmpty))) {
      known++;
      continue;
    }
    const entry = { ...at, id: at?.id ?? newId(), name: r.name, tech: r.tech, bullets: bulletsOf(r.bullets), tracks: at?.tracks ?? [] };
    add({
      section: 'projects',
      title: r.name,
      detail: r.tech.join(', '),
      lines: r.bullets,
      apply: (x) => ({ ...x, projects: at ? x.projects.map((y) => (y.id === at.id ? entry : y)) : [...x.projects, entry] }),
    });
  }

  const has = (list: Profile['skills'], name: string) => list.some((s) => [s.name, ...s.aliases].some((n) => canonical(n) === canonical(name)));
  for (const name of parsed.skills) {
    if (has(p.skills, name)) known++;
    else add({ section: 'skills', title: name, apply: (x) => ({ ...x, skills: [...x.skills.filter((s) => !isEmpty(s.name)), { name, aliases: [], group: '', tracks: [] }] }) });
  }

  for (const c of parsed.certifications) {
    if (p.certifications?.some((x) => key(x.name) === key(c.name))) {
      known++;
      continue;
    }
    const entry = { name: c.name, ...(c.issuer ? { issuer: c.issuer } : {}), ...(c.year !== null ? { year: c.year } : {}) };
    add({ section: 'more', title: c.name, detail: ['Certificate', c.issuer, c.year].filter(Boolean).join(' · '), apply: (x) => ({ ...x, certifications: [...(x.certifications ?? []), entry] }) });
  }
  for (const l of parsed.languages) {
    if (p.languages?.some((x) => key(x) === key(l))) known++;
    else add({ section: 'more', title: l, detail: 'Language', apply: (x) => ({ ...x, languages: [...(x.languages ?? []), l] }) });
  }
  return { items, known };
}

export const addResumeItems = (profile: Profile, items: ResumeItem[]): Profile => items.reduce((p, item) => item.apply(p), profile);
