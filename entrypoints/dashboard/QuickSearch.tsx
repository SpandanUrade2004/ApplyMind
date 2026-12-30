// Quick search (Ctrl K, or ⌘K on a Mac): any page, application or answer, from any page of the dashboard.
import { useEffect, useId, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Search } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/form';
import { appTitle } from '@/lib/applications';
import { questionTexts } from '@/lib/bank';
import { db } from '@/lib/db';
import { statusLabel } from '@/lib/labels';
import { PROFILE_SECTIONS } from '@/lib/profile';
import { KIND_LABELS, quickSearch, type SearchItem } from '@/lib/quickSearch';
import { SETTINGS_SECTIONS } from '@/lib/settingsSections';
import { cn } from '@/lib/utils';
import { appHref } from './appActions';

const isMac = /mac/i.test(navigator.platform);
const page = (id: string, title: string, more = ''): SearchItem => ({ id: `page-${id}`, kind: 'page', title, more, href: `#/${id}` });
/** Sections are only listed once something is typed. */
const SECTIONS: SearchItem[] = [
  ...PROFILE_SECTIONS.map((s) => ({ ...page(`profile/${s.id}`, s.label), detail: 'Profile' })),
  ...SETTINGS_SECTIONS.map((s) => ({ ...page(`settings/${s.id}`, s.label, s.about), detail: 'Settings' })),
];

export function QuickSearch({ pages }: { pages: ReadonlyArray<{ id: string; label: string }> }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      // Another dialog is asking something: it goes first.
      if (!open && document.querySelector('dialog[open]')) return;
      e.preventDefault();
      setOpen(!open);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
        className="flex cursor-pointer md:mb-3 items-center gap-2 rounded-md border border-input bg-surface px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted"
      >
        <Search aria-hidden className="size-4" />
        Search
        <kbd aria-hidden className="ml-auto hidden font-sans text-xs md:inline">
          {isMac ? '⌘K' : 'Ctrl K'}
        </kbd>
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Search">
        <Results pages={pages} onPick={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function Results({ pages, onPick }: { pages: ReadonlyArray<{ id: string; label: string }>; onPick: () => void }) {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const base = useId();
  const stored = useLiveQuery(async () => {
    const [apps, answers] = await Promise.all([db.applications.orderBy('appliedOn').reverse().toArray(), db.answers.orderBy('lastUsed').reverse().toArray()]);
    return [
      ...apps.map((a): SearchItem => ({ id: `application-${a.id}`, kind: 'application', title: appTitle(a), detail: `${statusLabel(a.status)}, ${a.site}`, more: a.notes ?? '', href: appHref(a.id) })),
      ...answers.map((a): SearchItem => ({ id: `answer-${a.id}`, kind: 'answer', title: a.question, detail: a.answer, more: questionTexts(a).join(' '), href: `#/answers/${encodeURIComponent(a.id)}` })),
    ];
  }, []);
  const top = pages.map((p) => page(p.id, p.label));
  const found = quickSearch(query.trim() ? [...top, ...SECTIONS, ...(stored ?? [])] : top, query);
  const current = Math.min(at, found.length - 1);
  const optionId = (i: number) => `${base}-${i}`;

  /** Enter came before the applications and answers were read: it counts once they are. */
  const waiting = useRef(false);
  useEffect(() => {
    if (!stored || !waiting.current) return;
    waiting.current = false;
    go(found[current]);
  });

  function go(item: SearchItem | undefined) {
    if (!item) return void (waiting.current = !stored);
    onPick();
    location.hash = item.href;
  }

  return (
    <div className="flex h-[min(24rem,60vh)] flex-col gap-2">
      <Input
        data-autofocus
        role="combobox"
        aria-label="Search pages, applications and answers"
        aria-expanded
        aria-controls={`${base}-list`}
        aria-activedescendant={current >= 0 ? optionId(current) : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder="Pages, applications and answers"
        value={query}
        onChange={(e) => {
          waiting.current = false;
          setQuery(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const next = { ArrowDown: current + 1, ArrowUp: current - 1 }[e.key];
          if (next !== undefined && found.length) {
            e.preventDefault();
            const i = (next + found.length) % found.length;
            setAt(i);
            document.getElementById(optionId(i))?.scrollIntoView({ block: 'nearest' });
          } else if (e.key === 'Enter') {
            e.preventDefault();
            go(found[current]);
          }
        }}
      />
      <div id={`${base}-list`} role="listbox" aria-label="Results" className="-mx-2 min-h-0 flex-1 overflow-y-auto">
        {found.map((item, i) => (
          <div key={item.id}>
            {item.kind !== found[i - 1]?.kind ? (
              <div aria-hidden className="px-2 pb-1 pt-2 text-xs text-muted-foreground">
                {KIND_LABELS[item.kind]}
              </div>
            ) : null}
            <div
              id={optionId(i)}
              role="option"
              aria-selected={i === current}
              // The focus stays in the box.
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setAt(i)}
              onClick={() => go(item)}
              className={cn('cursor-pointer rounded-md px-2 py-1.5', i === current && 'bg-muted')}
            >
              <span className={cn('block truncate font-medium', i === current && 'text-primary')}>{item.title}</span>
              {item.detail ? <span className="block truncate text-xs text-muted-foreground">{item.detail}</span> : null}
            </div>
          </div>
        ))}
      </div>
      <p role="status" className={found.length ? 'sr-only' : 'text-muted-foreground'}>
        {found.length ? `${found.length} result${found.length === 1 ? '' : 's'}` : `Nothing found for “${query.trim()}”.`}
      </p>
    </div>
  );
}
