// One field's state as a small mark: solid = filled, highlighted with a stroke = check it, hollow = needs you,
// a short dash = left as is. The shapes differ, so colour is never the only signal.
import type { FillStatus } from '@/lib/matcher';
import { cn } from '@/lib/utils';

export const FILL_STATUS_LABEL: Record<FillStatus, string> = {
  needs_you: 'Needs you',
  suggested: 'Check these',
  filled: 'Filled',
  skipped: 'Left as is',
};
/** The same, said about one field. */
export const FILL_STATUS_ONE: Record<FillStatus, string> = {
  needs_you: 'needs you',
  suggested: 'check it',
  filled: 'filled',
  skipped: 'left as is',
};

/** `waiting`: a fill is running and has not reached this field yet. */
export type MarkStatus = FillStatus | 'waiting';

export function StatusMark({ status, className }: { status: MarkStatus; className?: string }) {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" data-status={status} className={cn('size-3 shrink-0', className)}>
      {status === 'filled' ? <rect width="12" height="12" rx="1.5" className="fill-filled" /> : null}
      {status === 'suggested' ? (
        <>
          <rect x="0.6" y="0.6" width="10.8" height="10.8" rx="1.2" strokeWidth="1.2" className="fill-check stroke-foreground" />
          <path d="M3.5 8.5 8.5 3.5" strokeWidth="1.6" strokeLinecap="round" className="stroke-check-foreground" />
        </>
      ) : null}
      {status === 'needs_you' ? <rect x="1" y="1" width="10" height="10" rx="1" strokeWidth="2" className="fill-none stroke-needs" /> : null}
      {status === 'waiting' ? <rect x="0.75" y="0.75" width="10.5" height="10.5" rx="1" strokeWidth="1" strokeDasharray="2 1.5" className="fill-none stroke-input" /> : null}
      {status === 'skipped' ? <rect x="1" y="5" width="10" height="2" rx="1" className="fill-input" /> : null}
    </svg>
  );
}
