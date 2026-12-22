// Company and role shown on the page, read locally (content script). The AI's reading is only a fallback.
import { cleanText, type SiteAdapter } from './sites/types';

export interface JobInfo {
  company?: string;
  role?: string;
}

const MAX_NAME = 120;

function clean(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/\s+/g, ' ').trim();
  return t && t.length <= MAX_NAME ? t : undefined;
}

/** schema.org JobPosting, if the page has exactly one (a list of several jobs says nothing about this form). */
function fromJsonLd(doc: Document): JobInfo {
  const found: JobInfo[] = [];
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    let data: unknown;
    try {
      data = JSON.parse(s.textContent ?? '');
    } catch {
      continue;
    }
    for (const node of Array.isArray(data) ? (data as unknown[]) : [data]) {
      if (typeof node !== 'object' || node === null) continue;
      const n = node as { '@type'?: unknown; title?: unknown; hiringOrganization?: { name?: unknown } | null };
      if (n['@type'] === 'JobPosting') found.push({ company: clean(n.hiringOrganization?.name), role: clean(n.title) });
    }
  }
  return found.length === 1 ? found[0]! : {};
}

export function readJobInfo(doc: Document, adapter?: SiteAdapter): JobInfo {
  const pick = (selector?: string) => (selector ? clean(cleanText(doc.querySelector(selector))) : undefined);
  const own = adapter?.jobFrom?.(doc);
  const ld = fromJsonLd(doc);
  const company = pick(adapter?.job?.company) ?? clean(own?.company) ?? ld.company;
  const role = pick(adapter?.job?.role) ?? clean(own?.role) ?? ld.role;
  return { ...(company ? { company } : {}), ...(role ? { role } : {}) };
}
