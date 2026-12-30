// Pages made of sections: a side list to pick one (Profile, Settings), and the heading each section starts with.
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Beside the content in a wide window, above it in a narrow one. `aside` says how the section is doing. */
export function SectionNav({ label, items, current }: { label: string; items: ReadonlyArray<{ id: string; label: string; href: string; aside?: ReactNode }>; current: string }) {
  return (
    <nav aria-label={label}>
      <ul className="flex flex-wrap gap-1 lg:sticky lg:top-6 lg:flex-col">
        {items.map((i) => (
          <li key={i.id}>
            <a
              href={i.href}
              aria-current={i.id === current ? 'true' : undefined}
              className={cn('flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted', i.id === current && 'bg-muted font-medium text-primary')}
            >
              {i.label}
              {i.aside}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export const SECTION_GRID = 'grid gap-6 lg:grid-cols-[12.5rem_minmax(0,1fr)] lg:gap-8';

export function SectionHead({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {children ? <p className="max-w-prose text-sm text-muted-foreground">{children}</p> : null}
      </div>
      {action}
    </div>
  );
}
