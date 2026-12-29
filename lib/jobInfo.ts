// Company and role shown on the page, read locally (content script). The AI's reading is only a fallback.
import { cleanText, type SiteAdapter } from './sites/types';
import { decodeEntities } from './utils';

export interface JobInfo {
  company?: string;
  role?: string;
}

const MAX_NAME = 120;

function clean(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = decodeEntities(v).replace(/\s+/g, ' ').trim();
  return t && t.length <= MAX_NAME ? t : undefined;
}

type Posting = { title?: unknown; description?: unknown; hiringOrganization?: { name?: unknown } | string | null };

/** Every schema.org JobPosting on the page, also inside a list or an "@graph". */
export function jobPostings(doc: Document): Posting[] {
  const found: Posting[] = [];
  const look = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(look);
    if (typeof node !== 'object' || node === null) return;
    const n = node as { '@type'?: unknown; '@graph'?: unknown };
    if (n['@type'] === 'JobPosting' || (Array.isArray(n['@type']) && n['@type'].includes('JobPosting'))) found.push(n as Posting);
    look(n['@graph']);
  };
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      look(JSON.parse(s.textContent ?? ''));
    } catch {
      // not JSON
    }
  }
  return found;
}

/** The page's JobPosting, if it has exactly one (a list of several jobs says nothing about this form). */
function fromJsonLd(doc: Document): JobInfo {
  const [job, ...more] = jobPostings(doc);
  if (!job || more.length) return {};
  const org = job.hiringOrganization;
  return { company: clean(typeof org === 'string' ? org : org?.name), role: clean(job.title) };
}

export function readJobInfo(doc: Document, adapter?: SiteAdapter): JobInfo {
  const pick = (selector?: string) => (selector ? clean(cleanText(doc.querySelector(selector))) : undefined);
  const own = adapter?.jobFrom?.(doc);
  const ld = fromJsonLd(doc);
  const company = pick(adapter?.job?.company) ?? clean(own?.company) ?? ld.company;
  const role = pick(adapter?.job?.role) ?? clean(own?.role) ?? ld.role;
  return { ...(company ? { company } : {}), ...(role ? { role } : {}) };
}
