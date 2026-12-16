import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildBackup, mergeSettings, parseBackup, restoreTables } from '@/lib/backup';
import { ApplyMindDB } from '@/lib/db';
import { buildApplication, startSession } from '@/lib/metrics';
import { parseProfileJson } from '@/lib/profile';
import { DEFAULT_SETTINGS } from '@/lib/schemas';
import type { Answer, Settings } from '@/lib/types';

const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
const profile = parsed.profile;
const settings: Settings = {
  ...DEFAULT_SETTINGS, provider: 'custom', model: 'm1', apiKey: 'KEY-ACTIVE', disabledFields: { 'x.com': ['*'] },
  perProvider: { custom: { apiKey: 'KEY-ACTIVE', model: 'm1' }, gemini: { apiKey: 'KEY-GEMINI', model: 'g1' } },
};
const answer: Answer = {
  id: 'a1', question: 'Own a laptop?', fieldType: 'unknown', embedding: Array.from({ length: 384 }, () => 0.1), embeddingModel: 'm', answer: 'Yes',
  type: 'semi_fixed', locked: true, draftOnly: false, needsConfirm: false, timesUsed: 3, lastUsed: 5, sourceSite: 's', createdAt: 1, updatedAt: 2,
};
const application = { ...buildApplication(startSession(undefined, 'https://a.example/f', 0), [], 5000, 'app1'), notes: 'hello' };

describe('backup', () => {
  it('round-trips every row, with no key in the file', async () => {
    const from = new ApplyMindDB('backup-from');
    await from.profile.put(profile);
    await from.answers.put(answer);
    await from.applications.put(application);
    await from.pinnedJd.put({ id: 'current', text: 'JD', url: 'u', pinnedAt: 1 });
    await from.requestLog.put({ id: 'r', timestamp: 1, provider: 'custom', model: 'm', task: 'fill_form', promptVersion: '1', promptText: 'p', responseText: 'r', durationMs: 1, ok: true, attempt: 1 });
    const { json, counts } = await buildBackup(from, settings);
    expect(counts).toMatchObject({ profile: 1, answers: 1, applications: 1, requestLog: 1, pinnedJd: 1 });
    expect(json).not.toContain('KEY-');

    const res = parseBackup(json);
    if (!res.ok) throw new Error(res.error);
    expect(Object.values(res.backup.skipped).every((n) => n === 0)).toBe(true);
    const to = new ApplyMindDB('backup-to');
    await restoreTables(to, res.backup);
    for (const t of ['profile', 'answers', 'applications', 'pinnedJd', 'requestLog'] as const) {
      expect(await to.table(t).toArray()).toEqual(await from.table(t).toArray());
    }
  });

  it('keeps resume PDFs', async () => {
    const pdfBlob = new Blob([new Uint8Array([37, 80, 68, 70, 0, 255])], { type: 'application/pdf' });
    const row = { id: 'v', track: 'product', jdKeywords: { matched: [], matchedAs: {}, missing: [] }, tailored: {}, pdfBlob, pageCount: 1, createdOn: 1 };
    const fake = { table: (t: string) => ({ toArray: async () => (t === 'resumeVersions' ? [row] : []) }) } as unknown as ApplyMindDB;
    const res = parseBackup((await buildBackup(fake, settings)).json);
    if (!res.ok) throw new Error(res.error);
    const back = (res.backup.tables.resumeVersions[0] as { pdfBlob: Blob }).pdfBlob;
    expect([...new Uint8Array(await back.arrayBuffer())]).toEqual([37, 80, 68, 70, 0, 255]);
    expect(back.type).toBe('application/pdf');
  });

  it('restores the rest and reports a damaged row', () => {
    const file = { format: 'applymind-backup', version: 1, exportedAt: 'x', settings: {}, tables: { answers: [answer, { id: 'bad' }] } };
    const res = parseBackup(JSON.stringify(file));
    expect(res.ok && res.backup.tables.answers).toHaveLength(1);
    expect(res.ok && res.backup.skipped.answers).toBe(1);
  });

  it('refuses other files and newer versions', () => {
    expect(parseBackup('nope').ok).toBe(false);
    expect(parseBackup('{"identity":{}}').ok).toBe(false);
    expect(parseBackup(JSON.stringify({ format: 'applymind-backup', version: 99, exportedAt: 'x', settings: {}, tables: {} })).ok).toBe(false);
  });

  it('keeps keys already saved in this browser', () => {
    const blank: Settings = { ...settings, provider: 'gemini', apiKey: '', perProvider: { custom: { apiKey: '', model: 'm2' }, gemini: { apiKey: '', model: 'g2' } } };
    expect(mergeSettings(settings, blank)).toMatchObject({
      provider: 'gemini', apiKey: 'KEY-GEMINI', perProvider: { custom: { apiKey: 'KEY-ACTIVE', model: 'm2' }, gemini: { apiKey: 'KEY-GEMINI', model: 'g2' } },
    });
    expect(mergeSettings(DEFAULT_SETTINGS, blank).apiKey).toBe('');
  });
});
