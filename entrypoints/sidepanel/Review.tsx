// Review one by one: one field at a time, the page scrolls to it, and everything works from the keyboard.
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowLeft, Check, Eraser, Pencil, Sparkles, X } from 'lucide-react';
import { StatusMark } from '@/components/StatusMark';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { Loading } from '@/components/ui/feedback';
import { fieldTypeLabel } from '@/lib/labels';
import { isWritten } from '@/lib/matcher';
import type { EditResult, FillReportItem } from '@/lib/messages';
import type { DraftChange } from '@/lib/prompts/draft_open_answers';
import { reviewAction, type ReviewAction } from '@/lib/reviewKeys';
import { AnswerInput, isLongText, isTyped, onPageOnly, shownValue } from './AnswerInput';

const MAC = /mac/i.test(navigator.platform);

export interface FieldActions {
  edit: (item: FillReportItem, action: 'accept' | 'clear' | 'set', value?: string) => Promise<EditResult>;
  redraft: (item: FillReportItem, change: DraftChange) => Promise<EditResult>;
  /** Scrolls the page to the field; what it holds now, or undefined when it is gone. */
  show: (fieldId: string) => Promise<string | undefined>;
}

function sourceText(item: FillReportItem): string {
  if (/^(AI|answer bank|from your profile)/i.test(item.note ?? '')) return ''; // the note says it already
  const conf = item.confidence !== undefined ? ` ${item.confidence.toFixed(2)}` : '';
  const name = { ai: 'AI', bank: 'answer bank', profile: 'profile', none: '' }[item.source];
  return name && `${name}${conf}`;
}

/** What the field is, where the value came from, and why it needs a look. */
export const detailsOf = (item: FillReportItem) =>
  [item.fieldType ? fieldTypeLabel(item.fieldType) : '', sourceText(item), item.note].filter(Boolean).join(' · ');

interface Props extends FieldActions {
  item: FillReportItem;
  /** "3 of 4", when the field is one of those being reviewed. */
  position?: string;
  /** The Fill tab is in front: shortcuts only work then. */
  active: boolean;
  aiReady: boolean;
  onMove: (by: 1 | -1) => void;
  onClose: () => void;
}

/** Mount with `key={item.fieldId}`, so nothing typed for one field shows up in the next. */
export function Review({ item, position, active, aiReady, onMove, onClose, edit, redraft, show }: Props) {
  const written = isWritten(item);
  const typed = isTyped(item);
  const [text, setText] = useState<string | undefined>(item.value);
  /** What the page holds; `text` differs from it while there is something to put in the form. */
  const [onPage, setOnPage] = useState(item.value ?? '');
  const [editing, setEditing] = useState(!item.value);
  const [busy, setBusy] = useState<'save' | 'draft' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const answer = useRef<HTMLDivElement>(null);
  const touched = useRef(false);

  // The heading takes the focus, not a control: that way the shortcuts work at once.
  useEffect(() => {
    heading.current?.focus();
    void show(item.fieldId).then((value) => {
      if (value === undefined) return setProblem('This field is no longer on the page. Skip it, or use Fill again from the menu.');
      setOnPage(value);
      if (value.trim() && !touched.current) {
        setText(value); // typed or picked on the page since the fill
        setEditing(false);
      }
    });
    // Once per field: the component is mounted anew for the next one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const over = item.maxLength ? (text?.length ?? 0) - item.maxLength : 0;
  const changed = text !== undefined && text !== onPage;

  function change(value: string) {
    touched.current = true;
    setProblem(null);
    setText(value);
  }

  async function accept() {
    if (busy) return;
    if (!onPageOnly(item)) {
      if (text === undefined || (typed && !text.trim())) return setProblem(typed ? 'Type an answer first, or skip this one.' : 'Pick an answer first, or skip this one.');
      if (over > 0) return setProblem(`This is ${over} character${over === 1 ? '' : 's'} too long for the form.`);
    }
    setBusy('save');
    const res = changed && !onPageOnly(item) ? await edit(item, 'set', text) : await edit(item, 'accept');
    setBusy(null);
    if (res.ok) onMove(1);
    else setProblem(res.error);
  }

  function startEditing() {
    if (onPageOnly(item) || busy) return;
    // Drawn and focused before the next key arrives: otherwise fast typing would be read as shortcuts.
    flushSync(() => setEditing(true));
    const el = answer.current?.querySelector<HTMLElement>('input:checked') ?? answer.current?.querySelector<HTMLElement>('textarea, select, input');
    el?.focus();
    if (el instanceof HTMLTextAreaElement) el.setSelectionRange(el.value.length, el.value.length);
  }

  function stopEditing() {
    if (typed && onPage.trim()) {
      setText(onPage);
      touched.current = false;
      setEditing(false);
    }
    heading.current?.focus();
  }

  async function newDraft(how: DraftChange) {
    if (busy) return;
    setBusy('draft');
    setProblem(null);
    // The new version starts from what is shown here, so that goes into the form first.
    const saved: EditResult = changed && text?.trim() ? await edit(item, 'set', text) : { ok: true, value: onPage };
    const res = saved.ok ? await redraft(item, how) : saved;
    setBusy(null);
    if (res.ok) {
      setText(res.value);
      setOnPage(res.value);
      setEditing(false);
      touched.current = false;
    } else {
      if (saved.ok) setOnPage(saved.value);
      setProblem(res.error);
    }
    heading.current?.focus();
  }

  async function clear() {
    const res = await edit(item, 'clear');
    if (!res.ok) return setProblem(res.error);
    touched.current = false;
    setOnPage(res.value);
    setText(res.value || undefined);
    setEditing(!res.value);
    heading.current?.focus();
  }

  const run = (a: ReviewAction) => ({ accept: () => void accept(), edit: startEditing, next: () => onMove(1), previous: () => onMove(-1) })[a]();
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const action = reviewAction(e);
      if (!action) return;
      e.preventDefault(); // "e" must not land in the box it opens
      latest.current(action);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);

  const details = detailsOf(item);
  const showControl = !onPageOnly(item) && (!typed || editing);

  return (
    <section aria-label="Review" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-medium">Review{position ? ` ${position}` : ''}</span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          <X /> Back to the list
        </Button>
      </div>

      <div className="flex flex-col gap-1">
        <h2 ref={heading} tabIndex={-1} className="flex items-start gap-2 text-base font-semibold focus-visible:outline-none">
          <StatusMark status={item.status} className="mt-1.5" />
          <span className="min-w-0 break-words">{item.label || '(no label)'}</span>
        </h2>
        {details ? <p className="text-xs text-muted-foreground">{details}</p> : null}
      </div>

      {onPageOnly(item) ? (
        <p>{item.kind === 'file' ? 'Upload the file on the page. ApplyMind never uploads files.' : 'Read it on the page and tick it yourself if you agree.'}</p>
      ) : (
        <div
          ref={answer}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            stopEditing();
          }}
        >
          {showControl ? (
            <AnswerInput item={item} value={text} onChange={change} name={`review-${item.fieldId}`} disabled={busy !== null} />
          ) : (
            <p className="whitespace-pre-wrap break-words rounded-md border bg-surface px-3 py-2">{text || shownValue(item)}</p>
          )}
        </div>
      )}

      {written || item.maxLength ? (
        <p className={over > 0 ? 'text-xs text-needs' : 'text-xs text-muted-foreground'}>
          {(text ?? '').length}
          {item.maxLength ? ` of ${item.maxLength}` : ''} characters
        </p>
      ) : null}
      {written && item.usedFacts?.length ? (
        <div className="text-xs text-muted-foreground">
          <p className="font-medium">Uses from your profile</p>
          <ul className="list-disc pl-4">
            {item.usedFacts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {written && aiReady ? (
        <div className="flex flex-wrap gap-2">
          {(text ?? '').trim() ? (
            <>
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void newDraft('again')}>
                Try again
              </Button>
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void newDraft('shorter')}>
                Shorter
              </Button>
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void newDraft('longer')}>
                Longer
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void newDraft('again')}>
              <Sparkles /> Draft with AI
            </Button>
          )}
        </div>
      ) : null}
      {busy === 'draft' ? <Loading className="text-xs">Writing a new draft and checking it against your profile…</Loading> : null}
      {problem ? <Alert variant="warning">{problem}</Alert> : null}

      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Button disabled={busy !== null} onClick={() => void accept()}>
          <Check /> {onPageOnly(item) ? 'Done, next' : 'Accept and next'}
        </Button>
        {typed && !editing ? (
          <Button variant="outline" disabled={busy !== null} onClick={startEditing}>
            <Pencil /> Edit
          </Button>
        ) : null}
        <Button variant="ghost" onClick={() => onMove(1)}>
          Skip
        </Button>
        <span className="ml-auto flex">
          {!onPageOnly(item) && onPage ? (
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void clear()}>
              <Eraser /> Clear
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => onMove(-1)}>
            <ArrowLeft /> Previous
          </Button>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {showControl && isLongText(item)
          ? `While you write: ${MAC ? '⌘' : 'Ctrl'}+Enter accepts, Enter adds a line, Esc leaves the box.`
          : `Keys: Enter accepts${onPageOnly(item) ? '' : typed ? ', E edits' : ', E goes to the options'}, ← → move.`}
      </p>
    </section>
  );
}
