// Answer bank (section 13.2): search, edit, delete, merge, lock, needsConfirm / draftOnly toggles, Re-embed all.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Combine, Loader2, Lock, LockOpen, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { Input, Textarea } from '@/components/ui/form';
import { editAnswer, mergeAnswers, mergeWarnings, searchAnswers } from '@/lib/answerBank';
import { usableAnswer } from '@/lib/bank';
import { db, getProfile } from '@/lib/db';
import { answerTypeLabel, fieldTypeLabel } from '@/lib/labels';
import { sendMessage } from '@/lib/messages';
import { makeRedactor } from '@/lib/redact';
import type { Answer } from '@/lib/types';
import { deleteAnswer } from '@/lib/undo';
import { cn } from '@/lib/utils';

type Msg = { kind: 'info' | 'error' | 'success' | 'warning'; text: string } | null;

export function AnswerBankPage() {
  const answers = useLiveQuery(() => db.answers.orderBy('lastUsed').reverse().toArray(), []);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [keepId, setKeepId] = useState<string | null>(null);
  const all = answers ?? [];
  const shown = searchAnswers(all, query);
  const waiting = all.filter((a) => !usableAnswer(a)).length;
  const picked = selected.map((id) => all.find((a) => a.id === id)).filter((a): a is Answer => !!a);
  const keep = picked.find((a) => a.id === keepId) ?? picked[0];
  const warnings = keep && picked.length > 1 ? mergeWarnings(keep, picked.filter((a) => a !== keep)) : [];

  async function reembed() {
    setBusy(true);
    setMsg({ kind: 'info', text: 'Embedding questions locally (the first time downloads the model, about 25 MB)…' });
    const res = await sendMessage('reembedAnswers', { all: true });
    setBusy(false);
    setMsg(res.ok ? { kind: 'success', text: `Re-embedded ${res.embedded} answers.` } : { kind: 'error', text: res.error });
  }

  async function merge() {
    if (!keep || picked.length < 2) return;
    const others = picked.filter((a) => a !== keep);
    const merged = mergeAnswers(keep, others, Date.now());
    await db.transaction('rw', db.answers, async () => {
      await db.answers.put(merged);
      await db.answers.bulkDelete(others.map((a) => a.id));
    });
    setSelected([]);
    setKeepId(null);
    setMsg({ kind: 'success', text: `Merged ${others.length + 1} answers into “${keep.question}”. Its other wordings are kept and match too.` });
  }

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Answer bank</h1>
        <Button variant="outline" size="sm" onClick={() => void reembed()} disabled={busy || !all.length}>
          {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />} Re-embed all
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Answers saved from forms you filled. Questions are compared by meaning with a small model in your browser. Locked
        answers are never changed by new forms. “Check before use” answers are only suggested (yellow). Answers to open
        questions are stored without the company name and only guide new drafts — they are never pasted into a form.
      </p>
      {msg ? <Alert variant={msg.kind}>{msg.text}</Alert> : null}
      {waiting ? (
        <p className="text-xs text-muted-foreground">
          {waiting} answer{waiting === 1 ? '' : 's'} not matched by meaning yet — they are embedded on the next Fill, or use Re-embed all.
        </p>
      ) : null}

      {all.length ? <Input placeholder="Search questions and answers" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search answers" /> : null}

      {picked.length > 1 ? (
        <div className="flex flex-col gap-2 rounded-md border bg-muted p-3 text-sm" role="region" aria-label="Merge">
          <div className="font-medium">Merge {picked.length} answers — keep the answer of:</div>
          {picked.map((a) => (
            <label key={a.id} className="flex items-start gap-2">
              <input type="radio" name="keep" checked={keep === a} onChange={() => setKeepId(a.id)} className="mt-1" />
              <span>
                <span className="font-medium">{a.question}</span> → {a.answer.length > 80 ? `${a.answer.slice(0, 80)}…` : a.answer}
              </span>
            </label>
          ))}
          {warnings.length ? (
            <Alert variant="warning">
              {warnings.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </Alert>
          ) : null}
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void merge()}>
              <Combine /> Merge
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
              Cancel
            </Button>
          </div>
        </div>
      ) : selected.length === 1 ? (
        <p className="text-xs text-muted-foreground">Select one more answer that asks the same thing to merge them.</p>
      ) : null}

      {answers && all.length === 0 ? <EmptyState title="No answers yet">Fill a form, answer a question, then submit or press Save answers.</EmptyState> : null}
      {all.length > 0 && shown.length === 0 ? <p className="text-sm">No answers match “{query}”.</p> : null}
      <ul className="flex flex-col gap-2">
        {shown.map((a) => (
          <AnswerRow key={a.id} a={a} selected={selected.includes(a.id)} onSelect={() => toggle(a.id)} onMessage={setMsg} />
        ))}
      </ul>
    </div>
  );
}

function AnswerRow({ a, selected, onSelect, onMessage }: { a: Answer; selected: boolean; onSelect: () => void; onMessage: (m: Msg) => void }) {
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState(a.question);
  const [text, setText] = useState(a.answer);
  const patch = (p: Partial<Answer>) => void db.answers.update(a.id, { ...p, updatedAt: Date.now() });

  async function save() {
    const profile = await getProfile();
    if (!profile) return onMessage({ kind: 'error', text: 'Import your profile first: it is used to keep personal details out of answers.' });
    const res = editAnswer(a, { question, answer: text }, makeRedactor(profile.identity), Date.now());
    if (!res.ok) return onMessage({ kind: 'error', text: res.error });
    await db.answers.put(res.answer);
    setEditing(false);
    onMessage(
      res.answer.answer !== text.trim()
        ? { kind: 'info', text: 'Saved. Your name and contact details were replaced with placeholders, as in all saved open answers.' }
        : { kind: 'success', text: 'Saved.' },
    );
  }

  return (
    <li className={cn('flex items-start gap-3 rounded-md border bg-surface px-3 py-2 text-sm', selected && 'ring-2 ring-ring')}>
      <input type="checkbox" checked={selected} onChange={onSelect} className="mt-1" aria-label={`Select “${a.question}” to merge`} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {editing ? (
          <>
            <Input value={question} onChange={(e) => setQuestion(e.target.value)} aria-label="Question" />
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={text.length > 120 ? 6 : 2} aria-label="Answer" />
            {a.type === 'open' ? <p className="text-xs text-muted-foreground">Write {'{COMPANY}'} and {'{ROLE}'} instead of a company or role name.</p> : null}
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void save()}>
                Save
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                  setQuestion(a.question);
                  setText(a.answer);
                }}
              >
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="font-medium">{a.question}</div>
            {a.variants?.length ? <div className="text-xs text-muted-foreground">Also asked as: {a.variants.map((v) => `“${v.question}”`).join(', ')}</div> : null}
            <div className="whitespace-pre-wrap">{a.answer}</div>
          </>
        )}
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge>{fieldTypeLabel(a.fieldType)}</Badge>
          <Badge>{answerTypeLabel(a.type)}</Badge>
          {usableAnswer(a) ? null : <Badge tone="quiet">not matched by meaning yet</Badge>}
          <span>
            used {a.timesUsed}× · {a.sourceSite} · {new Date(a.lastUsed).toLocaleDateString()}
          </span>
        </div>
        <div className="flex flex-wrap gap-3 text-xs">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={a.needsConfirm} onChange={(e) => patch({ needsConfirm: e.target.checked })} /> Check before use
          </label>
          <label className="flex items-center gap-1" title={a.type === 'open' ? 'Open answers are always draft-only (rule 7).' : undefined}>
            <input type="checkbox" checked={a.draftOnly || a.type === 'open'} disabled={a.type === 'open'} onChange={(e) => patch({ draftOnly: e.target.checked })} /> Draft only
          </label>
        </div>
      </div>
      <div className="flex shrink-0 gap-1">
        <Button variant="ghost" size="icon" aria-label={a.locked ? 'Unlock' : 'Lock'} aria-pressed={a.locked} title={a.locked ? 'Locked: new forms never change it' : 'Lock'} onClick={() => patch({ locked: !a.locked })}>
          {a.locked ? <Lock /> : <LockOpen />}
        </Button>
        <Button variant="ghost" size="icon" aria-label="Edit" onClick={() => setEditing(true)} disabled={editing}>
          <Pencil />
        </Button>
        <Button variant="ghost" size="icon" aria-label="Delete answer" onClick={() => void deleteAnswer(a.id)}>
          <Trash2 />
        </Button>
      </div>
    </li>
  );
}
