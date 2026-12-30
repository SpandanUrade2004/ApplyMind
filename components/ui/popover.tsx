// Menu and Tooltip on the native popover attribute: both are drawn above everything, so no container cuts them off.
import * as React from 'react';
import { cn } from '@/lib/utils';
import { Button, type ButtonProps } from './button';

const GAP = 4;

/** Below the anchor, or above it when there is no room; always inside the window. */
function place(el: HTMLElement, anchor: DOMRect, align: 'start' | 'center' | 'end'): void {
  const { width, height } = el.getBoundingClientRect();
  const left = align === 'start' ? anchor.left : align === 'end' ? anchor.right - width : anchor.left + (anchor.width - width) / 2;
  const below = anchor.bottom + GAP;
  const top = below + height > window.innerHeight && anchor.top - GAP - height >= 0 ? anchor.top - GAP - height : below;
  el.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - width - GAP))}px`;
  el.style.top = `${top}px`;
}

export interface MenuItem {
  label: string;
  /** A second line in small print. */
  hint?: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
  /** Where you are, in a menu of places. */
  current?: boolean;
}

export function Menu({ label, items, children, ...button }: { label: string; items: ReadonlyArray<MenuItem>; children: React.ReactNode } & Pick<ButtonProps, 'variant' | 'size' | 'className' | 'disabled'>) {
  const trigger = React.useRef<HTMLButtonElement>(null);
  const menu = React.useRef<HTMLDivElement>(null);
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  const enabled = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Tab') return menu.current?.hidePopover();
    const all = enabled();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: (i + 1) % all.length, ArrowUp: (i <= 0 ? all.length : i) - 1, Home: 0, End: all.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    all[next]?.focus();
  }

  return (
    <>
      <Button ref={trigger} variant="ghost" size="icon" {...button} popoverTarget={id} aria-label={label} aria-haspopup="menu" aria-expanded={open}>
        {children}
      </Button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        onKeyDown={onKeyDown}
        onToggle={(e) => {
          const shown = e.newState === 'open';
          setOpen(shown);
          if (!shown || !menu.current || !trigger.current) return;
          place(menu.current, trigger.current.getBoundingClientRect(), 'end');
          enabled()[0]?.focus();
        }}
        className="fixed inset-auto m-0 min-w-44 rounded-md border border-input bg-surface p-1 text-foreground"
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={item.disabled}
            aria-current={item.current ? 'page' : undefined}
            onClick={() => {
              menu.current?.hidePopover();
              item.onSelect();
            }}
            className={cn(
              'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:-outline-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4',
              item.destructive && 'text-needs',
              item.current && 'bg-muted font-medium text-primary',
            )}
          >
            {item.icon}
            <span>
              {item.label}
              {item.hint ? <span className="block max-w-52 text-xs text-muted-foreground">{item.hint}</span> : null}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

/** Shows a short text on hover and on keyboard focus. The child keeps its own accessible name; `repeatsName`: the text only repeats it, so it is not read twice. */
export function Tooltip({ text, repeatsName = false, children }: { text: string; repeatsName?: boolean; children: React.ReactElement<{ 'aria-describedby'?: string }> }) {
  const anchor = React.useRef<HTMLSpanElement>(null);
  const tip = React.useRef<HTMLSpanElement>(null);
  const id = React.useId();
  const show = () => {
    if (!tip.current || !anchor.current || tip.current.matches(':popover-open')) return;
    tip.current.showPopover();
    place(tip.current, anchor.current.getBoundingClientRect(), 'center');
  };
  const hide = () => tip.current?.matches(':popover-open') && tip.current.hidePopover();
  return (
    <span
      ref={anchor}
      className="inline-flex"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={(e) => e.target.matches(':focus-visible') && show()}
      onBlur={hide}
      onKeyDown={(e) => e.key === 'Escape' && hide()}
    >
      {repeatsName ? children : React.cloneElement(children, { 'aria-describedby': id })}
      <span
        ref={tip}
        id={id}
        role="tooltip"
        aria-hidden={repeatsName || undefined}
        popover="manual"
        className="pointer-events-none fixed inset-auto m-0 max-w-64 rounded-sm bg-foreground px-2 py-1 text-xs text-background"
      >
        {text}
      </span>
    </span>
  );
}
