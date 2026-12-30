// Undo in the dashboard, for deletes and for follow-ups ticked off on Home: done at once, and kept in memory for a few seconds.
import type { Table } from 'dexie';
import { db } from './db';
import type { Application } from './types';

export const UNDO_MS = 8_000;

export interface UndoState {
  /** What was changed, newest last. */
  labels: string[];
  /** The sentence to show. */
  text: string;
}

let pending: Array<{ verb: string; label: string; restore: () => Promise<unknown> | void }> = [];
let state: UndoState | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: typeof pending): void {
  pending = next;
  const verbs = new Set(next.map((p) => p.verb));
  const [verb = ''] = verbs;
  const text = next.length === 1 ? `${verb} ${next[0]!.label}.` : verbs.size === 1 ? `${verb} ${next.length} items.` : `${next.length} changes.`;
  state = next.length ? { labels: next.map((p) => p.label), text } : null;
  for (const l of listeners) l();
}

function arm(): void {
  clearTimeout(timer);
  timer = setTimeout(() => set([]), UNDO_MS);
}

/** Deletes one row as it is in the database now, so an edit saved a moment ago is not lost by Undo. */
async function deleteRow<T>(table: Table<T, string>, id: string, label: (row: T) => string): Promise<void> {
  const row = await db.transaction('rw', table, async () => {
    const found = await table.get(id);
    if (found) await table.delete(id);
    return found;
  });
  if (!row) return;
  offer('Deleted', label(row), () => table.put(row));
}

/** Several in a row: one Undo brings all of them back. Returns a function that takes the offer back. */
export function offer(verb: string, label: string, restore: () => Promise<unknown> | void): () => void {
  const entry = { verb, label, restore };
  set([...pending, entry]);
  arm();
  return () => set(pending.filter((p) => p !== entry));
}

const nameOf = (a: Pick<Application, 'role' | 'company' | 'site'>) => [a.role, a.company].filter(Boolean).join(' at ') || `the application on ${a.site}`;
export const deleteApplication = (id: string) =>
  deleteRow(db.applications, id, nameOf);

/** Home: ticks a follow-up off (no date) or moves it. The row leaves the list, so it can be undone. */
export async function changeFollowUp(id: string, followUpOn: number | undefined): Promise<void> {
  const app = await db.applications.get(id);
  if (!app) return;
  await db.applications.update(id, { followUpOn });
  offer(followUpOn === undefined ? 'Followed up on' : 'Moved the follow-up for', nameOf(app), () => db.applications.update(id, { followUpOn: app.followUpOn }));
}
export const deleteAnswer = (id: string) => deleteRow(db.answers, id, (a) => `the answer to “${a.question}”`);

export const undoStore = {
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  get: () => state,
  /** Puts everything on offer back. */
  undo: async (): Promise<void> => {
    const rows = pending;
    clearTimeout(timer);
    set([]);
    for (const r of rows) await r.restore();
  },
  /** Drops the offer, e.g. after Clear all data. */
  forget: () => {
    clearTimeout(timer);
    set([]);
  },
  /** While the pointer or the keyboard is on the bar, it stays. */
  hold: () => clearTimeout(timer),
  release: () => {
    if (pending.length) arm();
  },
};
