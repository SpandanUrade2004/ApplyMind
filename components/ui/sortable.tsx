// A list whose items can be moved: drag the grip, or use the up and down buttons (which also work with the keyboard).
import * as React from 'react';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { moveItem } from '@/lib/profile';
import { cn } from '@/lib/utils';
import { Button } from './button';

export function Sortable<T extends { id: string }>({
  items,
  onChange,
  nameOf,
  children,
  className,
}: {
  items: readonly T[];
  onChange: (items: T[]) => void;
  /** How an item is called in the buttons and in what screen readers announce. */
  nameOf: (item: T, index: number) => string;
  /** `controls` is the grip and the buttons, to put where they fit in the row. */
  children: (item: T, index: number, controls: React.ReactNode) => React.ReactNode;
  className?: string;
}) {
  const list = React.useRef<HTMLUListElement>(null);
  const [dragged, setDragged] = React.useState<string | null>(null);
  /** The gap the item would go to: 0 = before the first. */
  const [gap, setGap] = React.useState<number | null>(null);
  const [said, setSaid] = React.useState('');
  const refocus = React.useRef<{ id: string; dir: 'up' | 'down' } | null>(null);

  function move(from: number, to: number) {
    const item = items[from];
    if (!item || from === to || !items[to]) return;
    setSaid(`${nameOf(item, from)} moved to ${to + 1} of ${items.length}`);
    onChange(moveItem(items, from, to));
  }

  // The row moves in the page, which drops the focus: put it back on the button that was pressed, or on the other one at the end of the list.
  React.useLayoutEffect(() => {
    const at = refocus.current;
    if (!at) return;
    refocus.current = null;
    const button = (dir: string) => list.current?.querySelector<HTMLButtonElement>(`[data-move="${CSS.escape(`${at.id}-${dir}`)}"]:not(:disabled)`);
    (button(at.dir) ?? button(at.dir === 'up' ? 'down' : 'up'))?.focus();
  }, [items]);

  const end = () => {
    setDragged(null);
    setGap(null);
  };

  return (
    <>
      <ul ref={list} className={cn('flex flex-col', className)}>
        {items.map((item, i) => {
          const name = nameOf(item, i);
          const step = (dir: 'up' | 'down') => {
            refocus.current = { id: item.id, dir };
            move(i, dir === 'up' ? i - 1 : i + 1);
          };
          const controls =
            items.length > 1 ? (
              <div className="flex shrink-0 items-center">
                <span
                  draggable
                  aria-hidden
                  data-grip
                  className="flex h-9 w-6 cursor-grab items-center justify-center text-muted-foreground active:cursor-grabbing [&_svg]:size-4"
                  onDragStart={(e) => {
                    e.stopPropagation();
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', name);
                    const row = e.currentTarget.closest('li');
                    if (row) e.dataTransfer.setDragImage(row, 12, 12);
                    setDragged(item.id);
                  }}
                  onDragEnd={end}
                >
                  <GripVertical />
                </span>
                <Button variant="ghost" size="icon" className="w-7" aria-label={`Move ${name} up`} data-move={`${item.id}-up`} disabled={i === 0} onClick={() => step('up')}>
                  <ArrowUp />
                </Button>
                <Button variant="ghost" size="icon" className="w-7" aria-label={`Move ${name} down`} data-move={`${item.id}-down`} disabled={i === items.length - 1} onClick={() => step('down')}>
                  <ArrowDown />
                </Button>
              </div>
            ) : null;
          return (
            <li
              key={item.id}
              className={cn(
                'relative',
                dragged === item.id && 'opacity-50',
                gap === i && 'before:absolute before:inset-x-0 before:-top-px before:z-10 before:h-0.5 before:bg-primary',
                gap === items.length && i === items.length - 1 && 'after:absolute after:inset-x-0 after:-bottom-px after:z-10 after:h-0.5 after:bg-primary',
              )}
              // Only this list's own items: a bullet dragged over a job is not a job.
              onDragOver={(e) => {
                if (dragged === null) return;
                e.preventDefault();
                e.stopPropagation();
                const box = e.currentTarget.getBoundingClientRect();
                setGap(e.clientY < box.top + box.height / 2 ? i : i + 1);
              }}
              onDrop={(e) => {
                if (dragged === null || gap === null) return;
                e.preventDefault();
                e.stopPropagation();
                const from = items.findIndex((x) => x.id === dragged);
                move(from, gap > from ? gap - 1 : gap);
                end();
              }}
            >
              {children(item, i, controls)}
            </li>
          );
        })}
      </ul>
      <span aria-live="polite" className="sr-only">
        {said}
      </span>
    </>
  );
}
