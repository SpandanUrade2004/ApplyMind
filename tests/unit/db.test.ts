import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ApplyMindDB, TABLE_NAMES, getProfile, repairNames, saveProfile } from '@/lib/db';
import { parseProfileJson } from '@/lib/profile';

describe('Dexie schema', () => {
  it('has the six tables from the spec', () => {
    const d = new ApplyMindDB('test-tables');
    expect(d.tables.map((t) => t.name).sort()).toEqual([...TABLE_NAMES].sort());
    expect(d.verno).toBe(2);
  });

  it('round-trips the profile row', async () => {
    const d = new ApplyMindDB('test-profile');
    const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
    if (!r.ok) throw new Error('example profile invalid');
    await saveProfile(r.profile, d);
    const back = await getProfile(d);
    expect(back?.identity.fullName).toBe('Asha Example');
    expect(back?.updatedAt).toBeGreaterThan(0);
    await d.delete();
  });

  it('repairs names saved with HTML codes, and touches nothing else', async () => {
    const d = new ApplyMindDB('test-names');
    const app = { site: 's', url: '', appliedOn: 1, status: 'applied' as const, fieldsTotal: 0, fieldsAutoFilled: 0, fieldsUserEdited: 0, fillDurationSec: 0, notes: 'a &amp; b' };
    await d.applications.bulkAdd([{ ...app, id: '1', role: 'Scientist (AI &amp; Data)', company: 'R&amp;D' }, { ...app, id: '2', role: 'R&D', company: '' }]);
    await repairNames(d);
    expect((await d.applications.toArray()).map((a) => [a.role, a.company, a.notes])).toEqual([['Scientist (AI & Data)', 'R&D', 'a &amp; b'], ['R&D', '', 'a &amp; b']]);
    await d.delete();
  });
});
