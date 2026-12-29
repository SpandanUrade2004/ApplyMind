// The form strip: one mark per field, in page order, so any form can be read at a glance.
import { useRef, useState, type KeyboardEvent } from 'react';
import { Tooltip } from '@/components/ui/popover';
import { FILL_STATUS_ONE } from '@/lib/labels';
import type { FillStatus } from '@/lib/matcher';
import { cn } from '@/lib/utils';
import { StatusMark, type MarkStatus } from './StatusMark';

export interface StripField {
  id: string;
  label: string;
  status: MarkStatus;
}

/** A form that was sent: what ApplyMind did, instead of what is still to do. */
function describeSent(marks: FillStatus[]): string {
  const n = (s: FillStatus) => marks.filter((m) => m === s).length;
  const parts = [`${n('filled')} filled`, `${n('suggested')} suggested`, `${n('needs_you')} left to you`];
  if (n('skipped')) parts.push(`${n('skipped')} already had a value`);
  return `${marks.length} fields: ${parts.join(', ')}`;
}

/** Two lines of marks in a Tracker row. */
const ROW_MAX = 28;
const ORDER: FillStatus[] = ['filled', 'suggested', 'needs_you', 'skipped'];

/** The strip of an application in the Tracker. Smaller, because a row has to stay short; with `row`, a very long form becomes one mark and a number per state. */
export function SentStrip({ marks, row, className }: { marks: FillStatus[]; row?: boolean; className?: string }) {
  if (row && marks.length > ROW_MAX) {
    return (
      <div role="img" aria-label={describeSent(marks)} className={cn('flex flex-wrap gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground tabular-nums', className)}>
        {ORDER.filter((s) => marks.includes(s)).map((s) => (
          <span key={s} className="inline-flex items-center gap-1">
            <StatusMark status={s} className="size-2.5" /> {marks.filter((m) => m === s).length}
          </span>
        ))}
      </div>
    );
  }
  return (
    <div role="img" aria-label={describeSent(marks)} className={cn('flex flex-wrap gap-0.5', className)}>
      {marks.map((m, i) => (
        <StatusMark key={i} status={m} className="size-2.5" />
      ))}
    </div>
  );
}

function describe(fields: StripField[]): string {
  const n = (s: MarkStatus) => fields.filter((f) => f.status === s).length;
  const parts = [`${n('filled')} filled`, `${n('suggested')} to check`, `${n('needs_you')} need you`];
  if (n('skipped')) parts.push(`${n('skipped')} left as is`);
  if (n('waiting')) parts.push(`${n('waiting')} still to do`);
  return `${fields.length} fields: ${parts.join(', ')}`;
}

/** With `onSelect` each mark is a button; the strip is one Tab stop and the arrow keys move along it. `current` is the field in review. */
export function FormStrip({ fields, onSelect, current: currentId, className }: { fields: StripField[]; onSelect?: (id: string) => void; current?: string; className?: string }) {
  const [at, setAt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  if (!fields.length) return null;
  const row = cn('flex flex-wrap', className);

  if (!onSelect) {
    return (
      <div role="img" aria-label={describe(fields)} className={cn('gap-1', row)}>
        {fields.map((f) => (
          <StatusMark key={f.id} status={f.status} />
        ))}
      </div>
    );
  }

  const current = Math.min(at, fields.length - 1);
  function onKeyDown(e: KeyboardEvent) {
    const last = fields.length - 1;
    const next = { ArrowRight: Math.min(current + 1, last), ArrowLeft: Math.max(current - 1, 0), Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setAt(next);
    root.current?.querySelectorAll('button')[next]?.focus();
  }

  return (
    <div ref={root} role="group" aria-label={describe(fields)} className={row} onKeyDown={onKeyDown}>
      {fields.map((f, i) => {
        const name = `${f.label || '(no label)'}: ${f.status === 'waiting' ? 'still to do' : FILL_STATUS_ONE[f.status]}`;
        return (
          <Tooltip key={f.id} text={name} repeatsName>
            <button
              type="button"
              aria-label={name}
              aria-current={f.id === currentId ? 'true' : undefined}
              tabIndex={i === current ? 0 : -1}
              onFocus={() => setAt(i)}
              onClick={() => onSelect(f.id)}
              className="cursor-pointer rounded-sm p-0.5 hover:bg-muted focus-visible:outline-offset-0 aria-[current=true]:outline-2 aria-[current=true]:-outline-offset-1 aria-[current=true]:outline-primary"
            >
              <StatusMark status={f.status} className="size-3.5" />
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
