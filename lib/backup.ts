// Backup file: every table plus Settings, never an API key (section 6). Used to move or restore ApplyMind.
import { isSecretLabel } from './secrets';
import { z } from 'zod';
import { TABLE_NAMES, type ApplyMindDB, type TableName } from './db';
import {
  answerSchema, applicationSchema, pinnedJdSchema, profileSchema, requestLogEntrySchema, resumeVersionSchema, settingsSchema,
} from './schemas';
import { withoutApiKey } from './settings';
import type { Settings } from './types';

export const BACKUP_FORMAT = 'applymind-backup';
export const BACKUP_VERSION = 1;

const ROW_SCHEMAS: Record<TableName, z.ZodType> = {
  profile: profileSchema,
  answers: answerSchema,
  applications: applicationSchema,
  resumeVersions: resumeVersionSchema,
  requestLog: requestLogEntrySchema,
  pinnedJd: pinnedJdSchema,
};

const fileSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.number().int().positive(),
  exportedAt: z.string(),
  settings: z.record(z.string(), z.unknown()),
  tables: z.record(z.string(), z.array(z.unknown())),
});

export type Counts = Record<TableName, number>;
export interface ParsedBackup {
  exportedAt: string;
  settings: Settings;
  tables: Record<TableName, unknown[]>;
  /** Rows that did not pass their schema and will not be restored. */
  skipped: Counts;
}

const zeroCounts = () => Object.fromEntries(TABLE_NAMES.map((t) => [t, 0])) as Counts;

/** JSON has no Blob: exported resume PDFs travel as base64. */
async function blobToJson(b: Blob): Promise<{ $blob: string; type: string }> {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { $blob: btoa(s), type: b.type };
}

function reviveBlob(row: unknown): unknown {
  const r = row as { pdfBlob?: { $blob?: unknown; type?: unknown } } | null;
  if (typeof r?.pdfBlob?.$blob !== 'string') return row;
  const bytes = Uint8Array.from(atob(r.pdfBlob.$blob), (c) => c.charCodeAt(0));
  return { ...r, pdfBlob: new Blob([bytes], { type: String(r.pdfBlob.type ?? 'application/pdf') }) };
}

export async function buildBackup(database: ApplyMindDB, settings: Settings, now = new Date()): Promise<{ json: string; counts: Counts }> {
  const tables: Record<string, unknown[]> = {};
  const counts = zeroCounts();
  for (const t of TABLE_NAMES) {
    const rows: unknown[] = await database.table(t).toArray();
    counts[t] = rows.length;
    tables[t] = await Promise.all(
      rows.map(async (row) => {
        const blob = (row as { pdfBlob?: unknown }).pdfBlob;
        return blob instanceof Blob ? { ...(row as object), pdfBlob: await blobToJson(blob) } : row;
      }),
    );
  }
  const file = { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: now.toISOString(), settings: withoutApiKey(settings), tables };
  return { json: JSON.stringify(file, null, 1), counts };
}

export function parseBackup(text: string): { ok: true; backup: ParsedBackup } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'This file is not valid JSON.' };
  }
  const file = fileSchema.safeParse(data);
  if (!file.success) return { ok: false, error: 'This is not an ApplyMind backup file.' };
  if (file.data.version > BACKUP_VERSION) return { ok: false, error: 'This backup was made by a newer ApplyMind. Update ApplyMind first.' };
  const settings = settingsSchema.safeParse(file.data.settings);
  if (!settings.success) return { ok: false, error: 'The settings in this backup are damaged.' };

  const skipped = zeroCounts();
  const tables = {} as Record<TableName, unknown[]>;
  for (const t of TABLE_NAMES) {
    tables[t] = (file.data.tables[t] ?? []).flatMap((raw) => {
      let row: unknown;
      try {
        row = reviveBlob(raw);
      } catch {
        skipped[t]++;
        return [];
      }
      const ok = ROW_SCHEMAS[t].safeParse(row);
      // Backups made with v1.0.0 may hold a typed password (see lib/db.ts): do not bring it back.
      if (t === 'answers' && isSecretLabel((row as { question?: string }).question ?? '')) return [];
      if (ok.success) return [ok.data];
      skipped[t]++;
      return [];
    });
  }
  return { ok: true, backup: { exportedAt: file.data.exportedAt, settings: settings.data, tables, skipped } };
}

/** All or nothing. Rows with the same id are replaced by the backup's; everything else stays. */
export async function restoreTables(database: ApplyMindDB, backup: ParsedBackup): Promise<Counts> {
  const counts = zeroCounts();
  await database.transaction('rw', TABLE_NAMES.map((t) => database.table(t)), async () => {
    for (const t of TABLE_NAMES) {
      await database.table(t).bulkPut(backup.tables[t]);
      counts[t] = backup.tables[t].length;
    }
  });
  return counts;
}

/** Backup settings with the keys already saved in this browser put back in (a backup holds none). */
export function mergeSettings(current: Settings, backup: Settings): Settings {
  const keyFor = (p: Settings['provider']) => (p === current.provider && current.apiKey) || current.perProvider?.[p]?.apiKey || '';
  const perProvider: NonNullable<Settings['perProvider']> = { ...current.perProvider };
  for (const [p, v] of Object.entries(backup.perProvider ?? {})) {
    if (v) perProvider[p as Settings['provider']] = { ...v, apiKey: keyFor(p as Settings['provider']) };
  }
  return { ...backup, apiKey: keyFor(backup.provider), perProvider };
}
