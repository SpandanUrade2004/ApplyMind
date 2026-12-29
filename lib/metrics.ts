// Fill metrics (section 12) and turning a submitted form into an Application record. Pure; unit-tested.
import { siteKey } from './sites';
import type { FillStatus } from './matcher';
import type { Application } from './types';

/** Counts for one loaded page (one frame, one page load) of a form. */
export interface PageMetrics {
  fieldsTotal: number;
  /** Filled by ApplyMind and not changed by the user. */
  fieldsAutoFilled: number;
  /** Typed, picked, changed or cleared by the user. */
  fieldsUserEdited: number;
}

/** One application being filled in a tab: from the first Fill click until it is submitted. */
export interface ApplySession {
  formKey: string;
  url: string;
  startedAt: number;
  lastActivity: number;
  company?: string;
  role?: string;
  /** JD text read from the form's pages, if any. */
  jdText?: string;
  /** Latest counts per page load, so multi-page forms and iframes add up. */
  pages: Record<string, PageMetrics>;
  /** The form strip of each page load. */
  marks?: Record<string, FillStatus[]>;
}

/** A Fill on the same form after this long without activity starts a new measurement. */
export const SESSION_IDLE_MS = 30 * 60_000;
/** Submitting the same form again within this time updates the application instead of adding one. */
export const SAME_APPLICATION_MS = 24 * 60 * 60_000;

export const MVP_APPLICATIONS = 10;
export const MVP_MEDIAN_SEC = 600;

/** Identifies a form across its pages: Google Forms' /viewform and /formResponse, Lever's job page and its /apply form. */
export function formKey(href: string): string {
  try {
    const u = new URL(href);
    const path = u.pathname.replace(/\/(viewform|formResponse|apply|application|thanks)$/i, '').replace(/\/+$/, '');
    // Some boards identify the job only in the query (e.g. Greenhouse embeds); other parameters are tracking noise.
    const ids = ['gh_jid', 'token', 'jobId', 'job_id', 'jk'].flatMap((k) => (u.searchParams.has(k) ? [`${k}=${u.searchParams.get(k)}`] : []));
    return `${u.hostname}${path}${ids.length ? `?${ids.join('&')}` : ''}`;
  } catch {
    return href;
  }
}

/** Called when Fill is clicked: keeps the first click's time while the same form is still being worked on. */
export function startSession(prev: ApplySession | undefined, url: string, now: number): ApplySession {
  if (prev && prev.formKey === formKey(url) && now - prev.lastActivity < SESSION_IDLE_MS) return { ...prev, lastActivity: now };
  return { formKey: formKey(url), url, startedAt: now, lastActivity: now, pages: {} };
}

/** Does a flush from this page belong to the session? (Same page load as a Fill, or another page of the form.) */
export function belongsTo(session: ApplySession, pageId: string, url: string): boolean {
  return pageId in session.pages || session.formKey === formKey(url);
}

export function withPage(session: ApplySession, pageId: string, m: PageMetrics, now: number, marks?: FillStatus[]): ApplySession {
  return {
    ...session,
    lastActivity: now,
    pages: { ...session.pages, [pageId]: m },
    ...(marks ? { marks: { ...session.marks, [pageId]: marks } } : {}),
  };
}

export function totals(session: ApplySession): PageMetrics {
  const sum: PageMetrics = { fieldsTotal: 0, fieldsAutoFilled: 0, fieldsUserEdited: 0 };
  for (const p of Object.values(session.pages)) {
    sum.fieldsTotal += p.fieldsTotal;
    sum.fieldsAutoFilled += p.fieldsAutoFilled;
    sum.fieldsUserEdited += p.fieldsUserEdited;
  }
  return sum;
}

const differs = (a: string, b: string) => a !== '' && b !== '' && a.toLowerCase() !== b.toLowerCase();

/**
 * The record for a submitted form. A second submit of the same form (e.g. after a validation error) updates the
 * first record; names, status and notes the user may have edited are kept.
 */
export function buildApplication(session: ApplySession, existing: Application[], now: number, id: string): Application {
  const company = session.company?.trim() ?? '';
  const role = session.role?.trim() ?? '';
  const marks = Object.values(session.marks ?? {}).flat();
  const metrics = { ...totals(session), fillDurationSec: Math.max(0, Math.round((now - session.startedAt) / 1000)), ...(marks.length ? { marks } : {}) };
  const prev = existing
    .filter((a) => formKey(a.url) === session.formKey && now - a.appliedOn < SAME_APPLICATION_MS && !differs(a.company, company) && !differs(a.role, role))
    .sort((a, b) => b.appliedOn - a.appliedOn)[0];
  if (prev) {
    // Added by hand first, then filled: now it is measured.
    const { manual: _measured, ...rest } = prev;
    return { ...rest, ...metrics, company: prev.company || company, role: prev.role || role };
  }
  return { id, company, role, site: siteKey(session.url), url: session.url, appliedOn: now, status: 'applied', statusHistory: [{ status: 'applied', at: now }], ...metrics };
}

export function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Share of fields ApplyMind filled and the user kept, over all fields (0–1). */
export function autoFillRate(apps: Array<Pick<Application, 'fieldsTotal' | 'fieldsAutoFilled'>>): number | undefined {
  const total = apps.reduce((n, a) => n + a.fieldsTotal, 0);
  return total ? apps.reduce((n, a) => n + a.fieldsAutoFilled, 0) / total : undefined;
}

/** Applications that went through a fill. The ones added by hand have no fill time to average. */
export const measured = <T extends Pick<Application, 'manual'>>(apps: T[]): T[] => apps.filter((a) => !a.manual);

export interface MvpGate {
  applications: number;
  medianSec?: number;
  autoFillRate?: number;
  /** The measured half of the gate; the other half is the model-case suite on 2 providers. */
  passed: boolean;
}

export function mvpGate(all: Application[]): MvpGate {
  const apps = measured(all);
  const medianSec = median(apps.map((a) => a.fillDurationSec));
  const rate = autoFillRate(apps);
  return {
    applications: apps.length,
    ...(medianSec !== undefined ? { medianSec } : {}),
    ...(rate !== undefined ? { autoFillRate: rate } : {}),
    passed: apps.length >= MVP_APPLICATIONS && medianSec !== undefined && medianSec < MVP_MEDIAN_SEC,
  };
}

export function formatDuration(sec: number): string {
  const s = Math.round(sec);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** Button text that means "send this application" (not "Send OTP", "Apply filters", "Apply coupon"…). */
export function isApplyButton(text: string): boolean {
  return /\b(submit|apply|send|finish)\b/i.test(text) && !/\b(otp|code|coupon|filters?|link|message|another)\b/i.test(text);
}
