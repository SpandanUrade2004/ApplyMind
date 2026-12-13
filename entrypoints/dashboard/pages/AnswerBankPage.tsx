// Answer bank (section 13.2). Week 3: read-only list with delete, so saved answers can be checked.
// Edit, merge, lock, needsConfirm / draftOnly toggles and re-embed arrive in week 6.
import { useLiveQuery } from 'dexie-react-hooks';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/card';
import { db } from '@/lib/db';

export function AnswerBankPage() {
  const answers = useLiveQuery(() => db.answers.orderBy('lastUsed').reverse().toArray(), []);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Answer bank</h1>
      <p className="text-sm text-muted-foreground">
        Answers saved from forms you filled, newest first. Answers to open questions are stored with the company name
        removed and are only used as context for a new draft. Editing arrives in week 6.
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
