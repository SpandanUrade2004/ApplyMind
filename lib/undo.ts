// Undo for deletes in the dashboard: the row is deleted at once and kept in memory for a few seconds.
import type { Table } from 'dexie';
import { db } from './db';

export const UNDO_MS = 8_000;

export interface UndoState {
  /** What was deleted, newest last. */
  labels: string[];
}

let pending: Array<{ label: string; restore: () => Promise<unknown> }> = [];
let state: UndoState | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: typeof pending): void {
  pending = next;
  state = next.length ? { labels: next.map((p) => p.label) } : null;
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
  // Deleting several in a row: one Undo brings all of them back.
  set([...pending, { label: label(row), restore: () => table.put(row) }]);
  arm();
}

export const deleteApplication = (id: string) =>
  deleteRow(db.applications, id, (a) => [a.role, a.company].filter(Boolean).join(' at ') || `the application on ${a.site}`);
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
