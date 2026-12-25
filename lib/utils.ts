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
