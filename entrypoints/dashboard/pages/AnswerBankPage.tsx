// Answer bank (section 13.2). Read-only list with delete and Re-embed all.
// Edit, merge, lock and the needsConfirm / draftOnly toggles arrive in week 6.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/card';
import { usableAnswer } from '@/lib/bank';
import { db } from '@/lib/db';
import { sendMessage } from '@/lib/messages';

export function AnswerBankPage() {
  const answers = useLiveQuery(() => db.answers.orderBy('lastUsed').reverse().toArray(), []);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const waiting = answers?.filter((a) => !usableAnswer(a)).length ?? 0;

  async function reembed() {
    setBusy(true);
    setMsg({ kind: 'info', text: 'Embedding questions locally (the first time downloads the model, about 25 MB)…' });
    const res = await sendMessage('reembedAnswers', { all: true });
    setBusy(false);
    setMsg(res.ok ? { kind: 'info', text: `Re-embedded ${res.embedded} answers.` } : { kind: 'error', text: res.error });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Answer bank</h1>
        <Button variant="outline" size="sm" onClick={() => void reembed()} disabled={busy || !answers?.length}>
          {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />} Re-embed all
        </Button>
      </div>
      {msg ? <Alert variant={msg.kind}>{msg.text}</Alert> : null}
      {waiting ? (
        <p className="text-xs text-muted-foreground">
          {waiting} answer{waiting === 1 ? '' : 's'} not matched by meaning yet — they are embedded on the next Fill, or use Re-embed all.
        </p>
      ) : null}
      <p className="text-sm text-muted-foreground">
        Answers saved from forms you filled, newest first. Answers to open questions are stored with the company name
        removed and are only used as context for a new draft. Questions are compared by meaning with a small model that
        runs in your browser. Editing arrives in week 6.
      </p>
      {answers?.length === 0 ? <p className="text-sm">No answers yet. Fill a form, answer a question, then submit or press Save answers.</p> : null}
      <ul className="flex flex-col gap-2">
        {answers?.map((a) => (
          <li key={a.id} className="flex items-start gap-3 rounded-md border px-3 py-2 text-sm">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="font-medium">{a.question}</div>
              <div className="whitespace-pre-wrap">{a.answer}</div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <Badge>{a.fieldType}</Badge>
                <Badge>{a.type}</Badge>
                {a.draftOnly ? <Badge className="border-yellow-300 text-yellow-800">draft only</Badge> : null}
                {a.needsConfirm ? <Badge>check before use</Badge> : null}
                {a.locked ? <Badge>locked</Badge> : null}
                {usableAnswer(a) ? null : <Badge>not embedded yet</Badge>}
                <span>
                  used {a.timesUsed}× · {a.sourceSite} · {new Date(a.lastUsed).toLocaleDateString()}
                </span>
              </div>
            </div>
            <Button variant="ghost" size="sm" aria-label="Delete answer" onClick={() => void db.answers.delete(a.id)}>
              <Trash2 />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
