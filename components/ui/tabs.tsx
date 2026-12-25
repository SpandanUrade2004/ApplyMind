import * as React from 'react';
import { cn } from '@/lib/utils';

export interface TabItem<T extends string> {
  id: T;
  label: React.ReactNode;
  content: React.ReactNode;
}

/** Tabs with the usual keys: arrows, Home and End move and select. Every panel stays mounted, so nothing typed is lost. */
export function Tabs<T extends string>({ label, items, value, onChange, className }: { label: string; items: ReadonlyArray<TabItem<T>>; value: T; onChange: (id: T) => void; className?: string }) {
  const base = React.useId();
  const refs = React.useRef(new Map<T, HTMLButtonElement>());

  function onKeyDown(e: React.KeyboardEvent) {
    const i = items.findIndex((t) => t.id === value);
    const next = { ArrowRight: (i + 1) % items.length, ArrowLeft: (i - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
    const item = next === undefined ? undefined : items[next];
    if (!item) return;
    e.preventDefault();
    onChange(item.id);
    refs.current.get(item.id)?.focus();
  }

  return (
    <div className={className}>
      <div role="tablist" aria-label={label} className="flex border-b" onKeyDown={onKeyDown}>
        {items.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              if (el) refs.current.set(t.id, el);
              else refs.current.delete(t.id);
            }}
            type="button"
            role="tab"
            id={`${base}-${t.id}`}
            aria-selected={t.id === value}
            aria-controls={`${base}-${t.id}-panel`}
            tabIndex={t.id === value ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={cn(
              '-mb-px cursor-pointer border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2',
              t.id === value && 'border-primary text-foreground',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      {items.map((t) => (
        <div key={t.id} role="tabpanel" id={`${base}-${t.id}-panel`} aria-labelledby={`${base}-${t.id}`} hidden={t.id !== value}>
          {t.content}
        </div>
      ))}
    </div>
  );
}
