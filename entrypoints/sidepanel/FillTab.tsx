// Fill tab: the form at a glance, one main button that follows the state, and what is left to look at.
import { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, ListChecks, Loader2, Wand2 } from 'lucide-react';
import { FormStrip } from '@/components/FormStrip';
import { FILL_STATUS_LABEL, StatusMark } from '@/components/StatusMark';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { summarizeCounts, type FillStatus } from '@/lib/matcher';
import { AI_OFF_NOTE, type FillReportItem, type ProgressMark, type TabFillState } from '@/lib/messages';
import { cn } from '@/lib/utils';
import { AnswerInput, onPageOnly, shownValue } from './AnswerInput';
import { detailsOf, Review, type FieldActions } from './Review';

export const toReview = (items: FillReportItem[]) => items.filter((i) => i.status === 'needs_you' || i.status === 'suggested');
/** Written AI answers are left out: each of those should be read before it is accepted. */
const quickToAccept = (items: FillReportItem[]) => items.filter((i) => i.status === 'suggested' && i.source !== 'ai' && (i.value?.length ?? 0) <= 80);
/** Choices short enough to answer in the list. */
const quickChoice = (i: FillReportItem) => i.status === 'needs_you' && !onPageOnly(i) && i.kind !== 'checkbox' && !!i.options && i.options.length <= 5 && i.options.join('').length <= 60;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The fields under review, fixed when it starts, and the one in front (a click on the strip can show any other). */
export interface ReviewState {
  queue: string[];
  at: string;
}

interface Props extends FieldActions {
  active: boolean;
  state: TabFillState | null;
  busy: boolean;
  stage: string;
  marks: ProgressMark[];
  hasProfile: boolean;
  aiReady: boolean;
  siteOff: string | null;
  /** The tab holds a web page, so there may be a form. */
  fillable: boolean;
  review: ReviewState | null;
  onReview: (r: ReviewState | null) => void;
  onFill: () => void;
  onTurnOn: () => void;
  onOpenDashboard: (page: string) => void;
  onProblem: (text: string) => void;
}

export function FillTab(p: Props) {
  const { state, busy, review } = p;
  const items = state?.items ?? [];
  const open = toReview(items);
  const note = state?.aiNote?.replace(AI_OFF_NOTE, '').trim();
  const summary = useRef<HTMLParagraphElement>(null);
  const reviewing = review !== null;
  const wasReviewing = useRef(false);
  // The review took the keyboard with it when it closed: hand it to the summary, not to a button Enter would press.
  useEffect(() => {
    if (wasReviewing.current && !reviewing) summary.current?.focus();
    wasReviewing.current = reviewing;
  }, [reviewing]);

  if (p.siteOff) {
    return (
      <EmptyState title={`ApplyMind is turned off on ${p.siteOff}`} action={<Button onClick={p.onTurnOn}>Turn on for this site</Button>}>
        It does not fill or save anything here.
      </EmptyState>
    );
  }
  if (!p.hasProfile) {
    return (
      <EmptyState title="Add your profile first" action={<Button onClick={() => p.onOpenDashboard('profile')}>Add your profile</Button>}>
        Forms are filled from it. Import a resume PDF or type it in. It stays on this computer.
      </EmptyState>
    );
  }
  if (!p.fillable) return <EmptyState title="Open a job application">Go to the page with the form, then press Fill.</EmptyState>;

  const current = review ? items.find((i) => i.fieldId === review.at) : undefined;
  const strip = busy && p.marks.length ? p.marks : items.map((i) => ({ id: i.fieldId, label: i.label, status: i.status }));
  const startReview = (at?: string) => {
    const queue = open.map((i) => i.fieldId);
    const first = at ?? queue[0];
    if (first) p.onReview({ queue, at: first });
  };
  const goTo = (id: string) => {
    if (review) p.onReview({ ...review, at: id });
    else void p.show(id);
  };

  function move(by: 1 | -1) {
    if (!review) return;
    // From a field outside the queue, go on with the nearest one in page order.
    const order = items.map((i) => i.fieldId);
    const from = order.indexOf(review.at);
    const next = by === 1 ? review.queue.find((id) => order.indexOf(id) > from) : review.queue.findLast((id) => order.indexOf(id) < from);
    if (next) p.onReview({ ...review, at: next });
    else if (by === 1) p.onReview(null);
  }

  const job = [state?.role, state?.company].filter(Boolean).join(', ');
  const at = review ? review.queue.indexOf(review.at) : -1;

  return (
    <div className="flex flex-col gap-4">
      {job ? <p className="font-medium">{job}</p> : null}
      {strip.length ? (
        <div className="flex flex-col gap-1.5">
          <FormStrip fields={strip} {...(busy ? {} : { onSelect: goTo })} {...(current ? { current: current.fieldId } : {})} />
          {!busy && state ? <p ref={summary} tabIndex={-1} className="text-xs text-muted-foreground focus-visible:outline-none">{summarizeCounts(state.counts)}</p> : null}
        </div>
      ) : null}
      <p role="status" className={cn('flex items-center gap-2 text-sm', !busy && 'sr-only')}>
        {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
        {p.stage}
      </p>

      {current && !busy ? (
        <Review
          key={current.fieldId}
          item={current}
          {...(at >= 0 ? { position: `${at + 1} of ${review!.queue.length}` } : {})}
          active={p.active}
          aiReady={p.aiReady}
          onMove={move}
          onClose={() => p.onReview(null)}
          edit={p.edit}
          redraft={p.redraft}
          show={p.show}
        />
      ) : (
        <>
          {busy ? (
            <Button disabled>
              <Loader2 className="animate-spin" /> Filling…
            </Button>
          ) : !state ? (
            <Button onClick={p.onFill}>
              <Wand2 /> Fill this form
            </Button>
          ) : !items.length ? (
            <EmptyState title="No form found on this page" action={<Button onClick={p.onFill}>Look again</Button>}>
              Some sites show the form only after you press Apply or sign in.
            </EmptyState>
          ) : open.length ? (
            <Button onClick={() => startReview()}>
              <ListChecks /> Review {plural(open.length, 'field')}
            </Button>
          ) : (
            <p className="flex items-center gap-2 border-y py-3 font-medium text-filled">
              <CheckCircle2 className="size-4 shrink-0" /> Ready to submit on the page
            </p>
          )}

          {note && !busy ? (
            <Alert variant="warning">
              <p>{note}</p>
              {p.aiReady ? (
                <Button size="sm" variant="outline" className="mt-2" onClick={p.onFill}>
                  Try again
                </Button>
              ) : null}
            </Alert>
          ) : null}
          {!p.aiReady ? (
            <p className="text-xs text-muted-foreground">
              AI is not set up, so unknown and written questions are left to you.{' '}
              <button type="button" className="cursor-pointer text-primary underline underline-offset-2" onClick={() => p.onOpenDashboard('settings')}>
                Set up AI
              </button>
            </p>
          ) : null}

          {!busy ? <Lists {...p} items={items} onOpen={startReview} /> : null}
        </>
      )}
    </div>
  );
}

function Lists({ items, onOpen, edit, show, onProblem }: Pick<Props, 'edit' | 'show' | 'onProblem'> & { items: FillReportItem[]; onOpen: (id: string) => void }) {
  const [accepting, setAccepting] = useState(false);
  const quick = quickToAccept(items);
  const act = async (item: FillReportItem, action: 'accept' | 'set', value?: string) => {
    const res = await edit(item, action, value);
    if (!res.ok) onProblem(res.error);
    return res.ok;
  };

  async function acceptAll() {
    setAccepting(true);
    for (const i of quick) if (!(await act(i, 'accept'))) break;
    setAccepting(false);
  }

  const section = (status: FillStatus) => {
    const list = items.filter((i) => i.status === status);
    if (!list.length) return null;
    const rows = (
      <ul className="flex flex-col">
        {list.map((item) => (
          <Row key={item.fieldId} item={item} onOpen={() => onOpen(item.fieldId)} onShow={() => void show(item.fieldId)} act={(a, v) => void act(item, a, v)} />
        ))}
      </ul>
    );
    const title = (
      <>
        <StatusMark status={status} /> {FILL_STATUS_LABEL[status]} ({list.length})
      </>
    );
    if (status === 'filled' || status === 'skipped') {
      return (
        <details key={status} className="border-t pt-3">
          <summary className="cursor-pointer font-medium [&_svg]:mr-1 [&_svg]:inline">{title}</summary>
          {rows}
        </details>
      );
    }
    return (
      <section key={status} aria-label={FILL_STATUS_LABEL[status]} className="flex flex-col gap-1">
        <h2 className="flex items-center gap-2 font-medium">{title}</h2>
        {status === 'suggested' && quick.length > 1 ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Button size="sm" variant="outline" disabled={accepting} onClick={() => void acceptAll()}>
              <Check /> Accept {quick.length} short answers
            </Button>
            {list.length > quick.length ? 'Answers the AI wrote stay here for you to read.' : null}
          </div>
        ) : null}
        {rows}
      </section>
    );
  };
  return <>{(['needs_you', 'suggested', 'filled', 'skipped'] as const).map(section)}</>;
}

function Row({ item, onOpen, onShow, act }: { item: FillReportItem; onOpen: () => void; onShow: () => void; act: (action: 'accept' | 'set', value?: string) => void }) {
  const value = shownValue(item);
  const details = detailsOf(item);
  return (
    <li className="flex flex-col gap-1 border-t py-2 first:border-t-0">
      <div className="flex items-start justify-between gap-2">
        <button type="button" className="min-w-0 cursor-pointer break-words text-left font-medium underline-offset-2 hover:underline" onClick={onShow}>
          {item.label || '(no label)'}
        </button>
        <span className="-my-1.5 flex shrink-0">
          {item.status === 'suggested' ? (
            <Button size="sm" variant="outline" aria-label={`Accept: ${item.label}`} onClick={() => act('accept')}>
              <Check /> Accept
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" aria-label={`${value || onPageOnly(item) ? 'Open' : 'Answer'}: ${item.label}`} onClick={onOpen}>
            {value || onPageOnly(item) ? 'Open' : 'Answer'}
          </Button>
        </span>
      </div>
      {value ? <p className="line-clamp-2 break-words">{value}</p> : null}
      {quickChoice(item) ? <AnswerInput item={item} value={undefined} name={`list-${item.fieldId}`} onChange={(v) => act('set', v)} /> : null}
      {details ? <p className="text-xs text-muted-foreground">{details}</p> : null}
    </li>
  );
}
