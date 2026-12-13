// Shared by background and offscreen: how a label is normalized before embedding (section 10) and cosine similarity.
import { normalizeLabel } from './fieldTypes';

/** Lowercase, strip "*", "(required)", punctuation and extra spaces. */
export function embeddingText(label: string): string {
  return normalizeLabel(label);
}

/** Vectors are normalized, so cosine similarity is the dot product. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}
