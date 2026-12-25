// Job description from the page (section 11.1), read locally in the content script.
// Order: the site adapter's selector → a single schema.org JobPosting description → the largest text block that
// reads like a JD (mentions responsibilities / requirements / qualifications) and holds no form.
import { readJobInfo } from './jobInfo';
import { type SiteAdapter } from './sites/types';

export interface PageJd {
  text: string;
  source: 'site' | 'jsonld' | 'heuristic';
}

const MIN_CHARS = 200;
const MAX_CHARS = 15_000;
const JD_WORDS = /responsibilit|requirement|qualification|what you('|’)ll do|about the (role|job|internship)|skills? required|who can apply|key skills|job description|you will|must have/i;

/** Visible-ish text with line breaks kept (jsdom has no innerText). */
export function blockText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('script, style, noscript, svg, button, nav, header, footer, form, [aria-hidden="true"]').forEach((n) => n.remove());
  clone.querySelectorAll('br, p, li, div, h1, h2, h3, h4, h5, h6, tr, section').forEach((n) => n.append('\n'));
  clone.querySelectorAll('li').forEach((n) => n.prepend('• '));
  return tidyText(clone.textContent ?? '');
}

export function tidyText(s: string): string {
  return s
    .replace(/[ \t\u00a0]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l, i, a) => l || (i > 0 && a[i - 1]))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function htmlToText(html: string, doc: Document): string {
  const div = doc.createElement('div');
  div.innerHTML = html; // inert: detached element in the content script's isolated world, never inserted
  return blockText(div);
}

function fromJsonLd(doc: Document): string | undefined {
  const found: string[] = [];
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(s.textContent ?? '') as unknown;
      for (const n of Array.isArray(data) ? data : [data]) {
        const node = n as { '@type'?: unknown; description?: unknown } | null;
        if (node?.['@type'] === 'JobPosting' && typeof node.description === 'string') found.push(htmlToText(node.description, doc));
      }
    } catch {
      // not JSON
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

function heuristic(doc: Document): string | undefined {
  let best: string | undefined;
  for (const el of doc.querySelectorAll('main, article, section, div')) {
    if (el.querySelector('input:not([type="hidden"]), textarea, select')) continue;
    const text = blockText(el);
    if (text.length < MIN_CHARS || text.length > MAX_CHARS || !JD_WORDS.test(text)) continue;
    if (!best || text.length > best.length) best = text;
  }
  return best;
}

export function readJd(doc: Document, adapter?: SiteAdapter): PageJd | undefined {
  const site = adapter?.jdSelector ? doc.querySelector(adapter.jdSelector) : null;
  const siteText = site ? blockText(site) : '';
  if (siteText.length >= MIN_CHARS) return { text: siteText.slice(0, MAX_CHARS), source: 'site' };
  const ld = fromJsonLd(doc);
  if (ld && ld.length >= MIN_CHARS) return { text: ld.slice(0, MAX_CHARS), source: 'jsonld' };
  const h = heuristic(doc);
  return h ? { text: h, source: 'heuristic' } : undefined;
}

/**
 * Reads the JD once per job, not once per page load: many job sites switch jobs without a reload. It is read again
 * when the address, the job's names or the page's headings change, and a page without a JD is always tried again.
 * `fresh` always reads it again: Fill and Pin JD must see what is on the page now, even if nothing else changed.
 */
export function createJdReader(read: typeof readJd = readJd): (doc: Document, url: string, adapter?: SiteAdapter, fresh?: boolean) => PageJd | undefined {
  let last: { page: string; job: string; jd: PageJd } | undefined;
  return (doc, url, adapter, fresh = false) => {
    const { company, role } = readJobInfo(doc, adapter);
    const job = company && role ? JSON.stringify([company, role]) : '';
    const page = JSON.stringify([url, company, role, doc.title, doc.querySelector('h1')?.textContent?.trim()]);
    if (!fresh && last?.page === page) return last.jd;
    const jd = read(doc, adapter);
    if (jd) last = { page, job, jd };
    // The next step of the same job's form often no longer shows the JD: keep the one already read.
    else if (!job || last?.job !== job) last = undefined;
    return last?.jd;
  };
}
