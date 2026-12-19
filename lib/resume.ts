// Resume import (section 11, v2): identity is read locally with regexes, the rest comes from parse_resume and is
// merged into the profile without overwriting anything the user already has. Pure; unit-tested.
import { normalizeLabel } from './fieldTypes';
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

export interface MergeReport {
  profile: Profile;
  added: { identity: number; education: number; experience: number; projects: number; skills: number; certifications: number; languages: number };
}

const key = (...parts: Array<string | undefined>) => parts.map((p) => normalizeLabel(p ?? '')).join('|');
const isEmpty = (v: string | undefined) => !v?.trim() || /\bTODO\b/.test(v);
const ym = (v: string | null) => (v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : undefined);

/** Adds what the profile does not have yet; never changes existing entries or filled identity fields. */
export function mergeResume(profile: Profile, found: FoundIdentity, parsed: ParseResumeOutput): MergeReport {
  const added = { identity: 0, education: 0, experience: 0, projects: 0, skills: 0, certifications: 0, languages: 0 };
  const identity = { ...profile.identity };
  for (const [k, v] of Object.entries(found) as Array<[keyof FoundIdentity, string]>) {
    if (v && isEmpty(identity[k])) {
      identity[k] = v;
      added.identity++;
    }
  }

  const education = [...profile.education];
  for (const e of parsed.education) {
    if (education.some((x) => x.level === e.level) || e.endYear === null) continue;
    education.push({
      level: e.level,
      institution: e.institution,
      ...(e.board ? { board: e.board } : {}),
      ...(e.degree ? { degree: e.degree } : {}),
      ...(e.branch ? { branch: e.branch } : {}),
      ...(e.startYear !== null ? { startYear: e.startYear } : {}),
      endYear: e.endYear,
      score: { kind: e.scoreKind ?? 'cgpa', value: e.scoreValue ?? 0, outOf: e.scoreOutOf ?? (e.scoreKind === 'cgpa' || !e.scoreKind ? 10 : 100) },
    });
    added.education++;
  }

  const experience = [...profile.experience];
  for (const x of parsed.experience) {
    const start = ym(x.start);
    if (!start || experience.some((y) => key(y.company, y.title) === key(x.company, x.title))) continue;
    const end = ym(x.end);
    experience.push({
      id: newId(),
      company: x.company,
      title: x.title,
      ...(x.mode ? { mode: x.mode } : {}),
      start,
      ...(end ? { end } : {}),
      bullets: x.bullets.map((text) => ({ id: newId(), text, tracks: [] })),
      tracks: [],
    });
    added.experience++;
  }

  const projects = [...profile.projects];
  for (const p of parsed.projects) {
    const i = projects.findIndex((y) => key(y.name) === key(p.name));
    // A project the profile lists only as a TODO placeholder gets the resume's tech and bullets.
    const placeholder = i >= 0 && projects[i]!.bullets.every((b) => isEmpty(b.text)) && projects[i]!.tech.every(isEmpty);
    if (i >= 0 && !placeholder) continue;
    const next = { id: i >= 0 ? projects[i]!.id : newId(), name: p.name, tech: p.tech, bullets: p.bullets.map((text) => ({ id: newId(), text, tracks: [] })), tracks: i >= 0 ? projects[i]!.tracks : [] };
    if (i >= 0) projects[i] = next;
    else projects.push(next);
    added.projects++;
  }

  const skills = profile.skills.filter((s) => !isEmpty(s.name));
  const have = new Set(skills.flatMap((s) => [s.name, ...s.aliases]).map(canonical));
  for (const name of parsed.skills) {
    if (have.has(canonical(name))) continue;
    have.add(canonical(name));
    skills.push({ name, aliases: [], group: '', tracks: [] });
    added.skills++;
  }

  const certifications = [...(profile.certifications ?? [])];
  for (const c of parsed.certifications) {
    if (certifications.some((x) => key(x.name) === key(c.name))) continue;
    certifications.push({ name: c.name, ...(c.issuer ? { issuer: c.issuer } : {}), ...(c.year !== null ? { year: c.year } : {}) });
    added.certifications++;
  }

  const languages = [...(profile.languages ?? [])];
  for (const l of parsed.languages) {
    if (languages.some((x) => key(x) === key(l))) continue;
    languages.push(l);
    added.languages++;
  }

  return { profile: { ...profile, identity, education, experience, projects, skills, certifications, languages }, added };
}
