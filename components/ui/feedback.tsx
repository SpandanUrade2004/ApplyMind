// Toast, empty state and loading state.
import * as React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Bottom of the window. The live region is always there, so screen readers announce what appears in it. */
export function Toast({ children, ...props }: { children: React.ReactNode } & Pick<React.HTMLAttributes<HTMLDivElement>, 'onMouseEnter' | 'onMouseLeave' | 'onFocus' | 'onBlur'>) {
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4 [body:has([data-savebar])_&]:bottom-32">
      {children ? (
        <div className="pointer-events-auto flex max-w-lg items-center gap-3 rounded-md border border-input bg-surface px-3 py-2 text-sm" {...props}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** What belongs here and how to get it, instead of a blank page. */
export function EmptyState({ title, children, action, className }: { title: string; children?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-start gap-1 border-y py-6 text-sm', className)}>
      <p className="font-medium">{title}</p>
      {children ? <p className="max-w-prose text-muted-foreground">{children}</p> : null}
      {action ? <div className="mt-2 flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

export function Loading({ children = 'Loading…', className }: { children?: React.ReactNode; className?: string }) {
  return (
    <p role="status" className={cn('flex items-center gap-2 text-sm text-muted-foreground', className)}>
      <Loader2 className="size-4 shrink-0 animate-spin" /> <span>{children}</span>
    </p>
  );
}
