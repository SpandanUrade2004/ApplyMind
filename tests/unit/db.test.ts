import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ApplyMindDB, TABLE_NAMES, getProfile, saveProfile } from '@/lib/db';
import { parseProfileJson } from '@/lib/profile';

describe('Dexie schema', () => {
  it('has the six tables from the spec', () => {
    const d = new ApplyMindDB('test-tables');
    expect(d.tables.map((t) => t.name).sort()).toEqual([...TABLE_NAMES].sort());
    expect(d.verno).toBe(1);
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
});
