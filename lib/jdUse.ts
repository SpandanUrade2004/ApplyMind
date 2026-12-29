// Which job description goes with a form (drafts, application log). Pure; unit-tested.
import { formKey } from './metrics';
import type { DraftContext } from './draftFacts';
import type { ExtractJdOutput } from './prompts/extract_jd';
import { jdSummary, matchKeywords, profileTerms } from './validator';
import type { Application, PinnedJd, Profile } from './types';

/** A pinned JD is used for forms opened within this time (e.g. pinned on the job board, form in a Google Form). */
export const PIN_FRESH_MS = 12 * 60 * 60_000;
/** Raw JD text sent as draft context when there is no analysis: enough to know the role, not the whole page. */
export const JD_CONTEXT_CHARS = 1500;

export function freshPin(pin: PinnedJd | undefined, now: number): PinnedJd | undefined {
  return pin && now - pin.pinnedAt < PIN_FRESH_MS ? pin : undefined;
}

const MIN_COMPARABLE = 200;
/** Two readings of one JD differ in details ("120 applicants"); two jobs share far fewer words. */
function sameJd(a: string, b: string): boolean {
  if (Math.min(a.length, b.length) < MIN_COMPARABLE) return true; // too short to tell: go by the address
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}+#]{4,}/gu) ?? []);
  const [x, y] = [words(a), words(b)];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 0.6 * Math.min(x.size, y.size);
}

/** The pinned JD applies when the page has none of its own, or it was pinned from this same job page and that page still shows the same job. */
export function pinApplies(pin: PinnedJd | undefined, pageJd: string | undefined, pageUrl: string, now: number): PinnedJd | undefined {
  const p = freshPin(pin, now);
  return p && (!pageJd || (formKey(p.url) === formKey(pageUrl) && (p.source === 'pasted' || sameJd(p.text, pageJd)))) ? p : undefined;
}

/** JD context for drafts: the pinned analysis, else the pinned or page text, cut short. */
export function jdForDrafts(pin: PinnedJd | undefined, pageJd: string | undefined, pageUrl: string, now: number): string | undefined {
  const p = pinApplies(pin, pageJd, pageUrl, now);
  if (p?.extracted) return jdSummary(p.extracted) || undefined;
  const text = p?.text ?? pageJd;
  return text ? text.slice(0, JD_CONTEXT_CHARS) : undefined;
}

/** What drafts know about the job: its summary, and the track of the pinned JD when that is the one used. */
export function draftContext(pin: PinnedJd | undefined, pageJd: string | undefined, pageUrl: string, now: number): DraftContext {
  const summary = jdForDrafts(pin, pageJd, pageUrl, now);
  const track = pinApplies(pin, pageJd, pageUrl, now)?.track;
  return { ...(summary ? { jdSummary: summary } : {}), ...(track ? { track } : {}) };
}

export function scoreFor(extracted: ExtractJdOutput, profile: Profile, track?: string) {
  return matchKeywords(extracted, profileTerms(profile, track));
}

/** Adds the JD, match score and track to a logged application, never overwriting what is already there. */
export function withJd(app: Application, pageJd: string | undefined, pin: PinnedJd | undefined, profile: Profile | undefined, now: number): Application {
  const p = pinApplies(pin, pageJd, app.url, now);
  const jdText = app.jdText ?? pageJd ?? p?.text;
  const next: Application = { ...app, ...(jdText ? { jdText } : {}) };
  // The form does not say which job it is for, the pinned JD does (unless that is another company's).
  const same = (a: string, b?: string) => a.trim().toLowerCase() === b?.trim().toLowerCase();
  if (p && (!app.company || same(app.company, p.company)) && (!app.role || same(app.role, p.role))) {
    next.company = app.company || p.company || '';
    next.role = app.role || p.role || '';
  }
  // The resume made for this JD (section 11.10).
  if (p?.resumeVersionId && next.resumeVersionId === undefined) next.resumeVersionId = p.resumeVersionId;
  if (p?.extracted && profile) {
    if (next.track === undefined && p.track) next.track = p.track;
    if (next.matchScore === undefined) next.matchScore = scoreFor(p.extracted, profile, next.track).score;
  }
  return next;
}
