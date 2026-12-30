// The "What was sent" page (section 13.7): requests grouped by the form they were for, and what redaction held back. Pure; unit-tested.
import { appTitle } from './applications';
import { formKey } from './metrics';
import type { Application, RequestLogEntry } from './types';

/** Which form or job a request was for. Kept in the log on this computer only; it is not part of what is sent. */
export interface FormRef {
  form: string;
  formName?: string;
}

export const formRef = (url: string, job?: { company?: string; role?: string }): FormRef => {
  const name = [job?.role, job?.company].filter(Boolean).join(' at ');
  return { form: formKey(url), ...(name ? { formName: name } : {}) };
};

/** A job description that was pasted has no address. */
const PASTED = 'pasted:';
export const pinRef = (pin: { url: string; pinnedAt: number; company?: string; role?: string }): FormRef => {
  const ref = formRef(pin.url, pin);
  return pin.url ? ref : { ...ref, form: `${PASTED}${pin.pinnedAt}` };
};

export interface SentGroup {
  key: string;
  name: string;
  /** Newest first. */
  entries: RequestLogEntry[];
  /** The application this form became, if it was logged. */
  app?: Application;
}

const FIXED: Partial<Record<RequestLogEntry['task'], string>> = { test_connection: 'Connection tests', parse_resume: 'Resume import' };
const EARLIER = 'Earlier';

/** `entries` newest first. Requests from before forms were noted go under "Earlier", which comes last. */
export function groupSent(entries: RequestLogEntry[], apps: Application[]): SentGroup[] {
  const groups = new Map<string, RequestLogEntry[]>();
  for (const e of entries) {
    const key = FIXED[e.task] ?? e.form ?? EARLIER;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const byForm = new Map(apps.filter((a) => a.url).map((a) => [formKey(a.url), a]));
  return [...groups]
    .map(([key, list]): SentGroup => {
      const app = byForm.get(key);
      const said = list.find((e) => e.formName)?.formName;
      const name = app && (app.role || app.company) ? appTitle(app) : (said ?? (key.startsWith(PASTED) ? 'Pasted job description' : key));
      return { key, name, entries: list, ...(app ? { app } : {}) };
    })
    .sort((a, b) => Number(a.key === EARLIER) - Number(b.key === EARLIER));
}

const DIVIDER = '\n\n---\n\n';
/** The fixed instructions, which are the same for everyone, and the part about this form. */
export function splitPrompt(text: string): { instructions?: string; content: string } {
  const at = text.indexOf(DIVIDER);
  return at < 0 ? { content: text } : { instructions: text.slice(0, at), content: text.slice(at + DIVIDER.length) };
}

/** What each placeholder of lib/redact.ts stands for. */
const HELD: Record<string, string> = {
  NAME: 'your name',
  EMAIL: 'email',
  PHONE: 'phone',
  URL: 'links',
  PINCODE: 'pincode',
  DOB: 'date of birth',
  ADDRESS: 'address',
  COMPANY: 'company name',
};
const PLACEHOLDER = new RegExp(`\\{(${Object.keys(HELD).join('|')})\\}`, 'g');

/** The text in pieces; a piece with `held` is a placeholder that went out instead of a detail. */
export function heldParts(text: string): Array<{ text: string; held?: string }> {
  const out: Array<{ text: string; held?: string }> = [];
  let from = 0;
  for (const m of text.matchAll(PLACEHOLDER)) {
    if (m.index > from) out.push({ text: text.slice(from, m.index) });
    out.push({ text: m[0], held: HELD[m[1]!]! });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}

/** The kinds of detail held back in these requests, in a fixed order. The instructions only mention placeholders as examples. */
export function heldIn(entries: Array<Pick<RequestLogEntry, 'promptText'>>): string[] {
  const seen = new Set(entries.flatMap((e) => heldParts(splitPrompt(e.promptText).content).flatMap((p) => (p.held ? [p.held] : []))));
  return Object.values(HELD).filter((h) => seen.has(h));
}
