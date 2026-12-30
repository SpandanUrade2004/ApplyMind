// Two resumes side by side: which lines belong together, and which words in them differ. Pure; unit-tested.
import { diffLines, diffWordsWithSpace } from 'diff';

export interface Piece {
  text: string;
  changed: boolean;
}
/** One line of the comparison; a side is missing when only the other resume has the line. */
export interface CompareRow {
  a?: Piece[];
  b?: Piece[];
}

/** Two lines are one line reworded when they share at least this much. */
const ALIKE = 0.4;
const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}+#%.]+/gu) ?? []);

function likeness(a: string, b: string): number {
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return 0;
  return (2 * [...x].filter((w) => y.has(w)).length) / (x.size + y.size);
}

/** Pairs changed lines in order, so that the paired ones are as alike as possible. */
function pair(a: string[], b: string[]): CompareRow[] {
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  const like = a.map((x) => b.map((y) => likeness(x, y)));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      const l = like[i]![j]!;
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, l >= ALIKE ? l + best[i + 1]![j + 1]! : 0);
    }
  const rows: CompareRow[] = [];
  const whole = (text: string): Piece[] => [{ text, changed: true }];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    const l = like[i]?.[j] ?? 0;
    if (i < a.length && j < b.length && l >= ALIKE && best[i]![j] === l + best[i + 1]![j + 1]!) {
      const parts = diffWordsWithSpace(a[i]!, b[j]!);
      rows.push({
        a: parts.filter((p) => !p.added).map((p) => ({ text: p.value, changed: p.removed })),
        b: parts.filter((p) => !p.removed).map((p) => ({ text: p.value, changed: p.added })),
      });
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && best[i]![j] === best[i + 1]![j])) rows.push({ a: whole(a[i++]!) });
    else rows.push({ b: whole(b[j++]!) });
  }
  return rows;
}

export function compareText(a: string, b: string): CompareRow[] {
  const lines = (s: string) => s.replace(/\n$/, '').split('\n');
  const rows: CompareRow[] = [];
  let [gone, fresh]: [string[], string[]] = [[], []];
  const flush = () => {
    rows.push(...pair(gone, fresh));
    [gone, fresh] = [[], []];
  };
  for (const part of diffLines(`${a}\n`, `${b}\n`)) {
    if (part.removed) gone.push(...lines(part.value));
    else if (part.added) fresh.push(...lines(part.value));
    else {
      flush();
      for (const text of lines(part.value)) rows.push({ a: [{ text, changed: false }], b: [{ text, changed: false }] });
    }
  }
  flush();
  return rows;
}
