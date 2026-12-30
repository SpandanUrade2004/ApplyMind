import * as React from 'react';
import { cn } from '@/lib/utils';

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-md border bg-surface', className)} {...props} />;
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1 p-5 pb-3', className)} {...props} />;
}

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn('text-base font-semibold', className)} {...props} />;
}

export function CardDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-sm text-muted-foreground', className)} {...props} />;
}

export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-5 pt-0', className)} {...props} />;
}

const ALERT_STYLE = {
  info: 'border-l-primary bg-muted',
  warning: 'border-l-check bg-check-tint',
  error: 'border-l-needs bg-needs-tint',
  success: 'border-l-filled bg-filled-tint',
};

export function Alert({
  variant = 'info',
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { variant?: keyof typeof ALERT_STYLE }) {
  // An error is read out at once, the rest when the screen reader is done.
  return <div role={variant === 'error' ? 'alert' : 'status'} className={cn('rounded-md border-l-4 px-4 py-3 text-sm', ALERT_STYLE[variant], className)} {...props} />;
}

const BADGE_TONE = {
  plain: '',
  ink: 'border-primary text-primary',
  filled: 'border-filled text-filled',
  check: 'border-check-foreground bg-check text-check-foreground',
  needs: 'border-needs text-needs',
  quiet: 'text-muted-foreground',
};
export type Tone = keyof typeof BADGE_TONE;

export function Badge({ className, tone = 'plain', ...props }: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return <span className={cn('inline-flex items-center rounded-sm border px-1.5 py-0.5 text-xs font-medium', BADGE_TONE[tone], className)} {...props} />;
}
