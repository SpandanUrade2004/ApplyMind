// Undo for deleted applications and answers.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import type { Application } from '@/lib/types';
import { deleteApplication, UNDO_MS, undoStore } from '@/lib/undo';

const app = (id: string): Application => ({
  id, company: 'Acme', role: `Role ${id}`, site: 'x', url: 'https://x', appliedOn: 1, status: 'interview', notes: 'Call Asha',
  fieldsTotal: 1, fieldsAutoFilled: 1, fieldsUserEdited: 0, fillDurationSec: 1,
});

describe('undo', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    await db.applications.clear();
    await db.applications.bulkPut([app('a'), app('b')]);
  });
  afterEach(() => {
    undoStore.forget();
    vi.useRealTimers();
  });

  it('puts back exactly what was deleted, including edits saved just before', async () => {
    await db.applications.update('a', { notes: 'Edited' });
    await deleteApplication('a');
    expect(await db.applications.get('a')).toBeUndefined();
    expect(undoStore.get()?.labels).toEqual(['Role a at Acme']);
    await undoStore.undo();
    expect(await db.applications.get('a')).toEqual({ ...app('a'), notes: 'Edited' });
    expect(undoStore.get()).toBeNull();
  });

  it('two deletes in a row are both undone', async () => {
    await deleteApplication('a');
    await deleteApplication('b');
    await undoStore.undo();
    expect(await db.applications.count()).toBe(2);
  });

  it('is offered for a few seconds, longer while the bar is in use', async () => {
    await deleteApplication('a');
    undoStore.hold();
    vi.advanceTimersByTime(UNDO_MS * 2);
    expect(undoStore.get()).not.toBeNull();
    undoStore.release();
    vi.advanceTimersByTime(UNDO_MS + 1);
    expect(undoStore.get()).toBeNull();
    await undoStore.undo();
    expect(await db.applications.get('a')).toBeUndefined();
  });
});
