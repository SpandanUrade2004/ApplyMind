// Quick search in the dashboard: any page, application or answer. Pure; unit-tested.
export interface SearchItem {
  id: string;
  kind: 'page' | 'application' | 'answer';
  title: string;
  /** Shown in small print, and searched too. */
  detail?: string;
  /** Searched but not shown. */
  more?: string;
  href: string;
}

export const KIND_LABELS: Record<SearchItem['kind'], string> = { page: 'Pages', application: 'Applications', answer: 'Answers' };
const KINDS = Object.keys(KIND_LABELS) as Array<SearchItem['kind']>;
const PER_KIND = 6;

const plain = (s: string) => s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');

/** How well one word of the query fits: at the start of the title, of a word in it, anywhere in it, or only elsewhere. 0 = not at all. */
function fit(word: string, title: string, rest: string): number {
  if (title.startsWith(word)) return 4;
  const at = title.indexOf(word);
  if (at > 0 && !/[\p{L}\p{N}]/u.test(title[at - 1]!)) return 3;
  if (at > 0) return 2;
  return rest.includes(word) ? 1 : 0;
}

/** Every word must fit somewhere. Groups in a fixed order, best first inside each; the order given decides ties. Nothing typed: the pages. */
export function quickSearch(items: SearchItem[], query: string): SearchItem[] {
  const q = plain(query).split(/\s+/).filter(Boolean);
  if (!q.length) return items.filter((i) => i.kind === 'page');
  const found = items.flatMap((item, order) => {
    const [title, rest] = [plain(item.title), plain(`${item.detail ?? ''} ${item.more ?? ''}`)];
    const fits = q.map((w) => fit(w, title, rest));
    return fits.every(Boolean) ? [{ item, order, score: fits.reduce((a, b) => a + b, 0) }] : [];
  });
  found.sort((a, b) => b.score - a.score || a.order - b.order);
  return KINDS.flatMap((k) => found.filter((f) => f.item.kind === k).slice(0, PER_KIND).map((f) => f.item));
}
