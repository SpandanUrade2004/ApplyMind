// The form strip: one mark per field, in page order, so any form can be read at a glance.
import { useRef, useState, type KeyboardEvent } from 'react';
import type { FillStatus } from '@/lib/matcher';
import { cn } from '@/lib/utils';
import { FILL_STATUS_ONE, StatusMark } from './StatusMark';

export interface StripField {
  id: string;
  label: string;
  status: FillStatus;
}

function describe(fields: StripField[]): string {
  const n = (s: FillStatus) => fields.filter((f) => f.status === s).length;
  const parts = [`${n('filled')} filled`, `${n('suggested')} to check`, `${n('needs_you')} need you`];
  if (n('skipped')) parts.push(`${n('skipped')} left as is`);
  return `${fields.length} fields: ${parts.join(', ')}`;
}

/** With `onSelect` each mark is a button; the strip is one Tab stop and the arrow keys move along it. */
export function FormStrip({ fields, onSelect, className }: { fields: StripField[]; onSelect?: (id: string) => void; className?: string }) {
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
        const name = `${f.label || '(no label)'}: ${FILL_STATUS_ONE[f.status]}`;
        return (
          <button
            key={f.id}
            type="button"
            aria-label={name}
            title={name}
            tabIndex={i === current ? 0 : -1}
            onFocus={() => setAt(i)}
            onClick={() => onSelect(f.id)}
            className="cursor-pointer rounded-sm p-0.5 hover:bg-muted focus-visible:outline-offset-0"
          >
            <StatusMark status={f.status} className="size-3.5" />
          </button>
        );
      })}
    </div>
  );
}
