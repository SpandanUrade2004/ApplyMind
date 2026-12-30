// Answer bank (section 13.4): a list with filters, the chosen answer beside it (#/answers/<id>), merging and duplicate suggestions.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Combine, Lock, RefreshCw, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { EmptyState, Loading } from '@/components/ui/feedback';
import { Field, Input, Segmented, Switch, Textarea } from '@/components/ui/form';
import { duplicatePairs, editAnswer, filterAnswers, mergeAnswers, mergeWarnings, searchAnswers, type AnswerFilter } from '@/lib/answerBank';
import { usableAnswer } from '@/lib/bank';
import { db, getProfile } from '@/lib/db';
import { answerTypeLabel, fieldTypeLabel } from '@/lib/labels';
import { sendMessage } from '@/lib/messages';
import { makeRedactor } from '@/lib/redact';
import type { Answer } from '@/lib/types';
import { deleteAnswer, offer } from '@/lib/undo';
import { cn } from '@/lib/utils';
import { useLeaveGuard } from '../useLeaveGuard';

type Msg = { kind: 'info' | 'error' | 'success' | 'warning'; text: string } | null;

const answerHref = (id: string) => `#/answers/${encodeURIComponent(id)}`;
const patch = (id: string, p: Partial<Answer>) => void db.answers.update(id, { ...p, updatedAt: Date.now() });
const isDraft = (a: Answer) => a.draftOnly || a.type === 'open';

/** The user says these two ask different things: never suggested together again. */
const keepBoth = (a: Answer, b: Answer) => patch(a.id, { notSameAs: [...(a.notSameAs ?? []), b.id] });

/** In a narrow window the answer is below the list: once it is picked, it is brought into view. */
function useIntoView<T extends HTMLElement>(picked: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (picked && el && el.getBoundingClientRect().top > window.innerHeight - 160) el.scrollIntoView({ block: 'start' });
  }, [picked]);
  return ref;
}

export function AnswerBankPage({ itemId }: { itemId?: string }) {
  const answers = useLiveQuery(() => db.answers.orderBy('lastUsed').reverse().toArray(), []);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AnswerFilter>('all');
  const [ticked, setTicked] = useState<string[]>([]);
  /** Being edited without having been picked: it must not change when the list does. */
  const [editing, setEditing] = useState<string>();
  const pairs = useMemo(() => duplicatePairs(answers ?? []), [answers]);
  if (!answers) return <Loading />;

  const shown = searchAnswers(filterAnswers(answers, filter), query);
  const waiting = answers.filter((a) => !usableAnswer(a)).length;
  const toMerge = ticked.map((id) => answers.find((a) => a.id === id)).filter((a): a is Answer => !!a);
  // The one in the address stays open while the list is filtered; without one, the first of the list.
  const current = answers.find((a) => a.id === (itemId ?? editing)) ?? shown[0];

  async function reembed() {
    setBusy(true);
    setMsg({ kind: 'info', text: 'Reading every question again. The first time downloads the matching model, about 25 MB.' });
    const res = await sendMessage('reembedAnswers', { all: true });
    setBusy(false);
    setMsg(res.ok ? { kind: 'success', text: `${res.embedded} questions are matched by meaning again.` } : { kind: 'error', text: res.error });
  }

  async function merge(keep: Answer, others: Answer[]) {
    const before = [keep, ...others];
    const merged = mergeAnswers(keep, others, Date.now());
    await db.transaction('rw', db.answers, async () => {
      await db.answers.put(merged);
      await db.answers.bulkDelete(others.map((a) => a.id));
    });
    setTicked([]);
    offer('Merged', `${before.length} answers into “${keep.question}”`, () => db.answers.bulkPut(before));
    location.hash = answerHref(keep.id);
  }

  if (!answers.length) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-semibold">Answer bank</h1>
        <EmptyState title="No answers yet">Fill a form and answer a question yourself. When you submit, or press Save answers, it is kept here for the next form that asks the same.</EmptyState>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Answer bank</h1>
          <p className="max-w-prose text-sm text-muted-foreground">Answers saved from forms you filled. A new form that asks the same in other words gets the same answer.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void reembed()} disabled={busy}>
          <RefreshCw className={busy ? 'animate-spin' : ''} /> Re-embed all
        </Button>
      </div>
      {msg ? <Alert variant={msg.kind}>{msg.text}</Alert> : null}
      {waiting && !busy ? (
        <p className="text-xs text-muted-foreground">
          {waiting === 1 ? '1 answer is' : `${waiting} answers are`} not matched by meaning yet. That happens on the next Fill, or now with Re-embed all.
        </p>
      ) : null}

      {pairs.length ? <Duplicates pairs={pairs} onCompare={(a, b) => setTicked([a.id, b.id])} /> : null}

      <div className="flex flex-wrap items-center gap-3">
        <Input className="w-64 flex-1" type="search" placeholder="Search questions and answers" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search answers" />
        <Segmented
          label="Show"
          value={filter}
          onChange={setFilter}
          options={(
            [
              ['all', 'All'],
              ['locked', 'Locked'],
              ['check', 'Check first'],
              ['drafts', 'Drafts'],
            ] as const
          ).map(([value, label]) => ({ value, label: `${label} ${filterAnswers(answers, value).length}` }))}
        />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-2">
          {shown.length ? (
            <ul aria-label="Answers" className="divide-y border-y">
              {shown.map((a) => (
                <Row key={a.id} a={a} open={a === current} ticked={ticked.includes(a.id)} onTick={(on) => setTicked((t) => (on ? [...t, a.id] : t.filter((x) => x !== a.id)))} />
              ))}
            </ul>
          ) : (
            <p className="border-y py-6 text-sm text-muted-foreground">{query ? `No answers match “${query}”.` : 'No answers here.'}</p>
          )}
          {toMerge.length === 1 ? <p className="text-xs text-muted-foreground">Tick one more answer that asks the same thing to merge them.</p> : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6 lg:sticky lg:top-6">
          {toMerge.length > 1 ? <MergePanel key={ticked.join()} answers={toMerge} onMerge={merge} onCancel={() => setTicked([])} /> : null}
          {current ? <Detail key={current.id} a={current} picked={current.id === itemId} onEdit={() => setEditing(current.id)} /> : null}
        </div>
      </div>
    </div>
  );
}

function Row({ a, open, ticked, onTick }: { a: Answer; open: boolean; ticked: boolean; onTick: (on: boolean) => void }) {
  const notes = [a.locked && 'Locked', a.needsConfirm && 'Check first', isDraft(a) && 'Draft'].filter(Boolean).join(' · ');
  return (
    <li className={cn('flex items-start gap-2.5 px-2', open && 'bg-muted')}>
      <input type="checkbox" checked={ticked} onChange={(e) => onTick(e.target.checked)} className="mt-3.5 shrink-0" aria-label={`Select “${a.question}” to merge`} />
      <a href={answerHref(a.id)} aria-current={open ? 'true' : undefined} className="block min-w-0 flex-1 py-2.5 text-sm">
        <span className="line-clamp-2 font-medium">{a.question}</span>
        <span className="block truncate text-muted-foreground">{a.answer}</span>
        {notes ? (
          <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
            {a.locked ? <Lock aria-hidden className="size-3" /> : null}
            {notes}
          </span>
        ) : null}
      </a>
    </li>
  );
}

const SHOWN_PAIRS = 3;

function Duplicates({ pairs, onCompare }: { pairs: Array<[Answer, Answer]>; onCompare: (a: Answer, b: Answer) => void }) {
  return (
    <section aria-label="Possible duplicates" className="flex flex-col rounded-md border-l-4 border-l-check bg-check-tint px-4 py-3 text-sm">
      <h2 className="font-medium">{pairs.length === 1 ? 'Two answers look like the same question' : `${pairs.length} pairs of answers look like the same question`}</h2>
      <ul>
        {pairs.slice(0, SHOWN_PAIRS).map(([a, b]) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1.5">
            <span className="min-w-0 flex-1 basis-64">
              “{a.question}” and “{b.question}”
            </span>
            <span className="flex gap-1">
              <Button size="sm" variant="outline" aria-label={`Compare “${a.question}” and “${b.question}”`} onClick={() => onCompare(a, b)}>
                Compare
              </Button>
              <Button size="sm" variant="ghost" aria-label={`Keep both “${a.question}” and “${b.question}”`} onClick={() => keepBoth(a, b)}>
                Keep both
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {pairs.length > SHOWN_PAIRS ? <p className="text-xs text-muted-foreground">The others show up as you go through these.</p> : null}
    </section>
  );
}

function MergePanel({ answers, onMerge, onCancel }: { answers: Answer[]; onMerge: (keep: Answer, others: Answer[]) => Promise<void>; onCancel: () => void }) {
  const ref = useIntoView<HTMLElement>(true);
  const [keepId, setKeepId] = useState(answers[0]!.id);
  const keep = answers.find((a) => a.id === keepId) ?? answers[0]!;
  const others = answers.filter((a) => a !== keep);
  const warnings = mergeWarnings(keep, others);
  return (
    <section ref={ref} aria-label="Merge" className="flex scroll-mt-6 flex-col gap-3 rounded-md border border-input bg-surface p-4 text-sm">
      <div>
        <h2 className="text-base font-semibold">Which answer should stay?</h2>
        <p className="text-muted-foreground">The other wordings of the question are kept, so forms that use them still match.</p>
      </div>
      <div role="radiogroup" aria-label="Answer to keep" className="divide-y border-y">
        {answers.map((a) => (
          <label key={a.id} className="flex cursor-pointer items-start gap-2.5 py-2.5">
            <input type="radio" name="keep" checked={keep === a} onChange={() => setKeepId(a.id)} className="mt-1" />
            <span className="min-w-0">
              <span className="block font-medium">{a.question}</span>
              <span className="line-clamp-4 whitespace-pre-wrap break-words">{a.answer}</span>
            </span>
          </label>
        ))}
      </div>
      {warnings.length ? (
        <Alert variant="warning">
          {warnings.map((w) => (
            <div key={w} className="flex gap-2">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> {w}
            </div>
          ))}
        </Alert>
      ) : null}
      <div className="flex gap-2">
        <Button onClick={() => void onMerge(keep, others)}>
          <Combine /> Merge
        </Button>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

function Detail({ a, picked, onEdit }: { a: Answer; picked: boolean; onEdit: () => void }) {
  const ref = useIntoView<HTMLElement>(picked);
  const [question, setQuestion] = useState(a.question);
  const [text, setText] = useState(a.answer);
  /** What was stored when these boxes were last in step with it. */
  const [from, setFrom] = useState({ question: a.question, answer: a.answer });
  const [msg, setMsg] = useState<Msg>(null);
  const changed = question !== from.question || text !== from.answer;
  const open = a.type === 'open';

  // Changed somewhere else (Undo, a new form) while nothing is typed here: show that.
  if (!changed && (a.question !== from.question || a.answer !== from.answer)) {
    setFrom({ question: a.question, answer: a.answer });
    setQuestion(a.question);
    setText(a.answer);
  }

  async function save(): Promise<boolean> {
    const fail = (error: string) => {
      setMsg({ kind: 'error', text: error });
      return false;
    };
    const profile = await getProfile();
    if (!profile) return fail('Add your profile first. It is used to keep personal details out of answers.');
    const res = editAnswer(a, { question, answer: text }, makeRedactor(profile.identity), Date.now());
    if (!res.ok) return fail(res.error);
    await db.answers.put(res.answer);
    setFrom({ question: res.answer.question, answer: res.answer.answer });
    setQuestion(res.answer.question);
    setText(res.answer.answer);
    setMsg(res.answer.answer !== text.trim() ? { kind: 'info', text: 'Saved. Your name and contact details were replaced with placeholders, as in all written answers.' } : { kind: 'success', text: 'Saved.' });
    return true;
  }

  useLeaveGuard(changed ? { what: 'You have not saved this answer', blocks: (to) => to.route !== 'answers' || to.itemId !== a.id, save } : null);

  return (
    <article ref={ref} aria-label={a.question} className="flex scroll-mt-6 flex-col gap-4">
      <Field label="Question">
        <Textarea className="field-sizing-content min-h-9" value={question} onFocus={onEdit} onChange={(e) => setQuestion(e.target.value)} />
      </Field>
      {a.variants?.length ? (
        <div className="text-sm">
          <h3 className="text-xs font-medium text-muted-foreground">Also asked as</h3>
          <ul>
            {a.variants.map((v) => (
              <li key={v.question}>{v.question}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <Field label="Answer" hint={open ? 'Write {COMPANY} and {ROLE} instead of a company or role name.' : undefined}>
        <Textarea className="field-sizing-content max-h-96 min-h-9" value={text} onFocus={onEdit} onChange={(e) => setText(e.target.value)} />
      </Field>
      {changed ? (
        <div className="flex gap-2">
          <Button onClick={() => void save()}>Save</Button>
          <Button
            variant="outline"
            onClick={() => {
              setQuestion(a.question);
              setText(a.answer);
              setFrom({ question: a.question, answer: a.answer });
              setMsg(null);
            }}
          >
            Discard
          </Button>
        </div>
      ) : null}
      {msg ? <Alert variant={msg.kind}>{msg.text}</Alert> : null}

      <div className="flex flex-col gap-3 border-y py-4">
        <Setting label="Locked" hint="New forms never change this answer." checked={a.locked} onChange={(locked) => patch(a.id, { locked })} />
        <Setting label="Check first" hint="Filled in yellow, for answers that change over time." checked={a.needsConfirm} onChange={(needsConfirm) => patch(a.id, { needsConfirm })} />
        <Setting
          label="Draft only"
          hint={open ? 'Always on for written answers: they only guide a new draft and are never pasted into another company’s form.' : 'Never filled in; it only guides new drafts.'}
          checked={isDraft(a)}
          disabled={open}
          onChange={(draftOnly) => patch(a.id, { draftOnly })}
        />
      </div>

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm [&_dt]:text-muted-foreground">
        <dt>Kind</dt>
        <dd>
          {fieldTypeLabel(a.fieldType)}, {answerTypeLabel(a.type).toLowerCase()}
        </dd>
        <dt>Used</dt>
        <dd>
          {a.timesUsed === 1 ? 'Once' : `${a.timesUsed} times`}, last on {new Date(a.lastUsed).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
        </dd>
        <dt>From</dt>
        <dd className="break-words">{a.sourceSite}</dd>
        {usableAnswer(a) ? null : (
          <>
            <dt>Matching</dt>
            <dd>Not matched by meaning yet</dd>
          </>
        )}
      </dl>
      <div>
        <Button variant="destructive-quiet" size="sm" className="-ml-3" onClick={() => void deleteAnswer(a.id)}>
          Delete answer
        </Button>
      </div>
    </article>
  );
}

function Setting({ label, hint, ...props }: { label: string; hint: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <Switch
      {...props}
      className="items-start"
      onChange={(e) => props.onChange(e.target.checked)}
      label={
        <>
          <span className="font-medium">{label}</span>
          <span className="block text-xs text-muted-foreground">{hint}</span>
        </>
      }
    />
  );
}
