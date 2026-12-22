// What was sent (section 13.6): every LLM request, exactly as sent after redaction.
import { useLiveQuery } from 'dexie-react-hooks';
import { Badge } from '@/components/ui/card';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { db } from '@/lib/db';
import { FAILURE_LABELS, HEALTH_WINDOW_MS, providerHealth } from '@/lib/health';

const secs = (ms?: number) => (ms === undefined ? '—' : `${(ms / 1000).toFixed(1)} s`);

function ProviderHealth() {
  const since = Date.now() - HEALTH_WINDOW_MS;
  const rows = useLiveQuery(async () => providerHealth(await db.requestLog.where('timestamp').above(since).toArray(), Date.now()), []);
  if (!rows?.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Provider health</CardTitle>
        <CardDescription>
          Last 7 days, per model. Requests stopped because another model answered first are not counted. Time to first
          chunk is measured on drafts, which stream. A failed try is often retried or answered by a fallback model, so not
          every failure reaches a form.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1 font-normal">Model</th>
              <th className="py-1 font-normal">Requests</th>
              <th className="py-1 font-normal">Success</th>
              <th className="py-1 font-normal">First chunk (median)</th>
              <th className="py-1 font-normal">Whole answer (median)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.provider}/${r.model}`} className="border-t">
                <td className="py-1.5">
                  {r.provider} · {r.model}
                  {r.failures.length ? (
                    <div className="text-xs text-muted-foreground">Failed: {r.failures.map((f) => `${f.count} ${FAILURE_LABELS[f.reason]}`).join(', ')}</div>
                  ) : null}
                </td>
                <td>{r.requests}</td>
                <td className={r.successRate < 0.8 ? 'text-red-700' : undefined}>{Math.round(r.successRate * 100)}%</td>
                <td>{secs(r.medianFirstChunkMs)}</td>
                <td>{secs(r.medianDurationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

export function RequestLogPage() {
  const entries = useLiveQuery(() => db.requestLog.orderBy('timestamp').reverse().limit(200).toArray(), []);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">What was sent</h1>
      <p className="text-sm text-muted-foreground">Every AI request from this browser, newest first. API keys are never logged.</p>
      <ProviderHealth />
      {entries?.length === 0 ? <p className="text-sm">Nothing sent yet.</p> : null}
      <ul className="flex flex-col gap-2">
        {entries?.map((e) => (
          <li key={e.id} className="rounded-md border">
            <details>
              <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <span className="text-muted-foreground">{new Date(e.timestamp).toLocaleString()}</span>
                <Badge>{e.task}</Badge>
                <span>
                  {e.provider} · {e.model}
                </span>
                <span className="text-muted-foreground">{e.durationMs} ms</span>
                {e.cancelled ? (
                  <Badge>cancelled</Badge>
                ) : e.ok ? (
                  <Badge className="border-green-300 text-green-800">ok</Badge>
                ) : (
                  <Badge className="border-red-300 text-red-800">failed</Badge>
                )}
              </summary>
              <div className="grid gap-3 border-t p-3 text-xs">
                {e.error ? <p className="whitespace-pre-wrap break-words text-red-700">{e.error}</p> : null}
                <div>
                  <div className="mb-1 font-medium">Prompt (v{e.promptVersion})</div>
                  <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-muted p-2">{e.promptText}</pre>
                </div>
                <div>
                  <div className="mb-1 font-medium">Response</div>
                  <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-muted p-2">{e.responseText || '—'}</pre>
                </div>
              </div>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}
