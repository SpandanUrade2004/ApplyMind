import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function newId(): string {
  return crypto.randomUUID();
}

/** Which options a ", "-joined list names. Options may contain commas themselves ("Pune, Maharashtra"). */
export function splitChoices(value: string, options: string[]): Set<string> {
  const out = new Set<string>();
  let rest = value.trim();
  const longestFirst = [...options].sort((a, b) => b.length - a.length);
  while (rest) {
    const hit = longestFirst.find((o) => o && rest.startsWith(o) && /^\s*(,|$)/.test(rest.slice(o.length)));
    if (hit) out.add(hit);
    // Text that is no option is skipped up to the next comma.
    const used = hit ? hit.length : rest.search(/,|$/);
    rest = rest.slice(used).replace(/^\s*,?\s*/, '');
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘' };

/** "AI &amp; Data" → "AI & Data": some sites write HTML codes into data that is plain text. */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
  });
}
