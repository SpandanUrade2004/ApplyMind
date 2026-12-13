// What was sent (section 13.6): every LLM request, exactly as sent after redaction.
import { useLiveQuery } from 'dexie-react-hooks';
import { Badge } from '@/components/ui/card';
import { db } from '@/lib/db';

export function RequestLogPage() {
  const entries = useLiveQuery(() => db.requestLog.orderBy('timestamp').reverse().limit(200).toArray(), []);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">What was sent</h1>
      <p className="text-sm text-muted-foreground">Every AI request from this browser, newest first. API keys are never logged.</p>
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
                {e.ok ? (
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
