// Settings → Backup: export everything (except API keys) to a file, and restore it.
import { useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { Download, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { buildBackup, mergeSettings, parseBackup, restoreTables, type Counts } from '@/lib/backup';
import { db, TABLE_NAMES } from '@/lib/db';
import { getSettings, saveSettings } from '@/lib/settings';
import type { Settings } from '@/lib/types';

const describe = (c: Counts) =>
  `${c.profile ? 'your profile' : 'no profile'}, ${c.answers} answers, ${c.applications} applications, ${c.resumeVersions} resumes, ${c.requestLog} AI requests`;

export function BackupCard({ onRestored }: { onRestored: (s: Settings) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<{ kind: 'success' | 'warning' | 'error'; text: string } | null>(null);

  async function exportAll() {
    try {
      const { json, counts } = await buildBackup(db, await getSettings());
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `applymind-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setMsg({ kind: 'success', text: `Exported ${describe(counts)}. API keys are not in the file.` });
    } catch (e) {
      setMsg({ kind: 'error', text: `Could not export: ${(e as Error).message}` });
    }
  }

  async function importFile(f: File) {
    try {
      const res = parseBackup(await f.text());
      if (!res.ok) return setMsg({ kind: 'error', text: res.error });
      const counts = await restoreTables(db, res.backup);
      onRestored(await saveSettings(mergeSettings(await getSettings(), res.backup.settings)));
      const skipped = Object.entries(res.backup.skipped).filter(([, n]) => n > 0);
      setMsg({
        kind: skipped.length ? 'warning' : 'success',
        text: `Restored ${describe(counts)}. Enter your API keys again if they are missing.${
          skipped.length ? ` Could not read: ${skipped.map(([t, n]) => `${n} in ${t}`).join(', ')}. Keep the backup file.` : ''
        }`,
      });
    } catch (e) {
      setMsg({ kind: 'error', text: `Nothing was restored: ${(e as Error).message}` });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Backup</CardTitle>
        <CardDescription>
          One file with your profile, answers, applications and settings. It contains personal details, so keep it private.
          API keys are left out.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void exportAll()}>
            <Download /> Export backup
          </Button>
          <Button variant="outline" onClick={() => file.current?.click()}>
            <Upload /> Restore backup
          </Button>
          <input
            ref={file}
            type="file"
            accept="application/json,.json"
            aria-label="Backup file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void importFile(f);
            }}
          />
        </div>
        {msg ? <Alert variant={msg.kind}>{msg.text}</Alert> : null}
      </CardContent>
    </Card>
  );
}

/** Settings → Clear all data: every table, settings and keys, after a clear confirmation. */
export function ClearDataCard({ onCleared }: { onCleared: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  async function clearAll() {
    const ok = window.confirm(
      'Delete everything ApplyMind stores in this browser?\n\nYour profile, answer bank, applications, resumes, the request log and all settings, including API keys, will be deleted. This cannot be undone.\n\nExport a backup first if you may want it back.',
    );
    if (!ok) return;
    await db.transaction('rw', TABLE_NAMES.map((t) => db.table(t)), async () => {
      for (const t of TABLE_NAMES) await db.table(t).clear();
    });
    await browser.storage.local.clear();
    await browser.storage.session.clear();
    setMsg('Everything was deleted.');
    onCleared();
  }
  return (
    <Card className="border-red-200">
      <CardHeader>
        <CardTitle>Clear all data</CardTitle>
        <CardDescription>Deletes everything ApplyMind stores in this browser, including API keys. Export a backup first.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Button variant="outline" className="self-start border-red-300 text-red-700" onClick={() => void clearAll()}>
          <Trash2 /> Clear all data
        </Button>
        {msg ? <Alert variant="success">{msg}</Alert> : null}
      </CardContent>
    </Card>
  );
}
