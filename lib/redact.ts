// Redaction before every LLM call (section 9.3, rule 3). Pure functions; unit-tested with adversarial strings.
// Identity values are replaced with placeholders; {NAME} is swapped back locally after the response.
import { TODO_MARKER } from './constants';
import type { Profile } from './types';

type Identity = Profile['identity'];

export const PLACEHOLDERS = {
  name: '{NAME}',
  email: '{EMAIL}',
  phone: '{PHONE}',
  url: '{URL}',
  pincode: '{PINCODE}',
  dob: '{DOB}',
  address: '{ADDRESS}',
  company: '{COMPANY}',
} as const;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+|\b(?:linkedin\.com|github\.com|gitlab\.com|behance\.net|medium\.com)\/[^\s<>"')\]]*/gi;
// Indian mobile numbers: optional +91 / 91 / 0, then 10 digits starting 6–9, with optional spaces or dashes.
const PHONE_RE = /(?:\+?91[\s-]*|\b0)?(?<!\d)[6-9]\d(?:[\s-]*\d){8}(?!\d)/g;
// 6-digit pincodes only next to a pincode word (a bare 6-digit number may be a salary).
const PINCODE_CONTEXT_RE = /\b(pin\s*-?\s*code|pincode|pin|postal\s*code|zip(?:\s*code)?)\s*[:\-#]?\s*[1-9]\d{2}\s?\d{3}\b/gi;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const usable = (v: string | undefined): v is string => !!v && v.trim() !== '' && v.trim().toUpperCase() !== TODO_MARKER;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Case-insensitive whole-word pattern; inner whitespace matches any whitespace. */
function wordRe(value: string): RegExp {
  const body = escapeRe(value.trim()).replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'giu');
}

/** The user's own number in any spacing: last 10 digits, optional +91 / 0. */
function ownPhoneRe(phone: string): RegExp | undefined {
  const digits = phone.replace(/\D/g, '').slice(-10);
  if (digits.length !== 10) return undefined;
  return new RegExp(`(?:\\+?91[\\s.-]*|0)?${digits.split('').join('[\\s.-]*')}(?!\\d)`, 'g');
}

/** DOB in common written forms: 2003-01-05, 05/01/2003, 5-1-2003, 5 January 2003, January 5, 2003, 05 Jan 2003. */
function dobRes(dob: string): RegExp[] {
  const m = dob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return [];
  const [, y, mo, d] = m as unknown as [string, string, string, string];
  const dn = String(Number(d));
  const mn = String(Number(mo));
  const month = MONTHS[Number(mo) - 1]!;
  const mon = month.slice(0, 3);
  const dd = `0?${dn}`;
  const mm = `0?${mn}`;
  return [
    new RegExp(`\\b${y}[-/.]${mm}[-/.]${dd}\\b`, 'g'),
    new RegExp(`\\b${dd}[-/.]${mm}[-/.]${y}\\b`, 'g'),
    new RegExp(`\\b${mm}[-/.]${dd}[-/.]${y}\\b`, 'g'),
    new RegExp(`\\b${dd}(?:st|nd|rd|th)?\\s+(?:${month}|${mon})\\.?,?\\s+${y}\\b`, 'gi'),
    new RegExp(`\\b(?:${month}|${mon})\\.?\\s+${dd}(?:st|nd|rd|th)?,?\\s+${y}\\b`, 'gi'),
  ];
}

/** Handles from profile URLs (e.g. "spandan-urade" from a LinkedIn URL), which can appear without the URL. */
function handles(id: Identity): string[] {
  return [id.linkedin, id.github, id.portfolio]
    .filter(usable)
    .map((u) => u.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '').split('/').pop() ?? '')
    .filter((h) => h.length >= 4 && !/^(in|www)$/i.test(h));
}

export interface Redactor {
  redact: (text: string) => string;
  /** Swaps {NAME} back to the user's name locally (other placeholders stay: they should not be in answers). */
  restore: (text: string) => string;
}

export function makeRedactor(id: Identity): Redactor {
  const rules: Array<[RegExp, string]> = [];

  // Exact identity values first (longest first so the full name wins over its parts).
  if (usable(id.email)) rules.push([wordRe(id.email), PLACEHOLDERS.email]);
  for (const u of [id.linkedin, id.github, id.portfolio].filter(usable)) {
    rules.push([new RegExp(escapeRe(u.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '')), 'gi'), PLACEHOLDERS.url]);
  }
  for (const p of [id.phone, id.altPhone].filter(usable)) {
    const re = ownPhoneRe(p);
    if (re) rules.push([re, PLACEHOLDERS.phone]);
  }
  if (usable(id.dob)) for (const re of dobRes(id.dob)) rules.push([re, PLACEHOLDERS.dob]);
  if (usable(id.address)) {
    rules.push([wordRe(id.address), PLACEHOLDERS.address]);
    for (const part of id.address.split(',').map((x) => x.trim()).filter((x) => x.length >= 10)) {
      rules.push([wordRe(part), PLACEHOLDERS.address]);
    }
  }
  if (usable(id.pincode)) rules.push([wordRe(id.pincode.replace(/\s+/g, '')), PLACEHOLDERS.pincode]);
  const names = [id.fullName, id.firstName, id.lastName].filter(usable).filter((n) => n.trim().length >= 2);
  names.sort((a, b) => b.length - a.length);
  for (const n of names) rules.push([wordRe(n), PLACEHOLDERS.name]);
  for (const h of handles(id)) rules.push([wordRe(h), PLACEHOLDERS.url]);

  // Generic sweeps.
  const sweeps: Array<[RegExp, string]> = [
    [EMAIL_RE, PLACEHOLDERS.email],
    [URL_RE, PLACEHOLDERS.url],
    [PINCODE_CONTEXT_RE, `$1 ${PLACEHOLDERS.pincode}`],
    [PHONE_RE, PLACEHOLDERS.phone],
  ];

  return {
    redact(text: string): string {
      let out = text;
      // Emails and URLs first so name parts inside them do not leave fragments behind.
      out = out.replace(EMAIL_RE, PLACEHOLDERS.email).replace(URL_RE, PLACEHOLDERS.url);
      for (const [re, rep] of rules) out = out.replace(re, rep);
      for (const [re, rep] of sweeps) out = out.replace(re, rep);
      return out;
    },
    restore(text: string): string {
      return usable(id.fullName) ? text.split(PLACEHOLDERS.name).join(id.fullName) : text;
    },
  };
}

export class PIILeakError extends Error {
  constructor(public readonly kind: string) {
    super(`Personal data (${kind}) would have been sent to the AI provider; the request was stopped.`);
    this.name = 'PIILeakError';
  }
}

/** Throws if anything identifying slips through. Used in tests and before every call in dev builds. */
export function assertNoPII(text: string, id: Identity): void {
  // Without the g flag: a global regex remembers where it stopped and could miss an email on the next call.
  if (new RegExp(EMAIL_RE.source).test(text)) throw new PIILeakError('email');
  if (new RegExp(URL_RE.source, 'i').test(text)) throw new PIILeakError('url');
  if (new RegExp(PHONE_RE.source).test(text)) throw new PIILeakError('phone');
  for (const p of [id.phone, id.altPhone].filter(usable)) {
    const re = ownPhoneRe(p);
    if (re && re.test(text)) throw new PIILeakError('phone');
  }
  for (const n of [id.fullName, id.firstName, id.lastName].filter(usable)) {
    if (n.trim().length >= 2 && wordRe(n).test(text)) throw new PIILeakError('name');
  }
  if (usable(id.pincode) && wordRe(id.pincode).test(text)) throw new PIILeakError('pincode');
  if (usable(id.dob) && dobRes(id.dob).some((re) => re.test(text))) throw new PIILeakError('date of birth');
  if (usable(id.address) && wordRe(id.address).test(text)) throw new PIILeakError('address');
  for (const h of handles(id)) if (wordRe(h).test(text)) throw new PIILeakError('profile link');
}

/** Replaces a company name (and simple variants) with {COMPANY}, for stored open answers (rule 7). */
export function removeCompany(text: string, company: string | undefined): string {
  if (!company || company.trim().length < 2) return text;
  const base = company.trim();
  const variants = new Set([base, base.replace(/\s+(pvt\.?\s*ltd\.?|private\s+limited|ltd\.?|inc\.?|llp|foundation|technologies|labs)$/i, '')]);
  let out = text;
  for (const v of [...variants].filter((x) => x.length >= 2).sort((a, b) => b.length - a.length)) {
    out = out.replace(wordRe(v), PLACEHOLDERS.company);
  }
  return out;
}
