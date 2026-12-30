// What a resume PDF would add to the profile, item by item. Nothing is added before the user says so.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { PROFILE_SECTIONS } from '@/lib/profile';
import type { ResumeItem } from '@/lib/resume';
import { cn } from '@/lib/utils';

export interface ResumeRead {
  file: string;
  items: ResumeItem[];
  known: number;
  dropped: number;
  /** Why only the contact details were read. */
  aiError?: string;
}

const things = (n: number, one = 'item') => `${n} ${one}${n === 1 ? '' : 's'}`;

export function ResumeReview({ read, onAdd, onCancel }: { read: ResumeRead; onAdd: (items: ResumeItem[]) => void; onCancel: () => void }) {
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const chosen = read.items.filter((i) => !off.has(i.key));
  const set = (items: ResumeItem[], on: boolean) =>
    setOff((prev) => {
      const next = new Set(prev);
      for (const i of items) if (on) next.delete(i.key);
      else next.add(i.key);
      return next;
    });
  const notes = [
    'Nothing you already have is changed.',
    read.known ? `${things(read.known)} in the resume ${read.known === 1 ? 'is' : 'are'} already in your profile.` : '',
    read.dropped ? `${things(read.dropped)} ${read.dropped === 1 ? 'was' : 'were'} left out, because the AI’s text was not in the resume.` : '',
  ];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">What to add from your resume</h1>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">
          Read from {read.file}. Untick what you do not want. {notes.filter(Boolean).join(' ')}
        </p>
      </div>
      {read.aiError ? (
        <Alert variant="warning">
          Only your name and contact details could be read. {read.aiError}{' '}
          <a href="#/settings" className="text-primary underline underline-offset-2">
            Open Settings
          </a>
        </Alert>
      ) : null}
      {read.items.length === 0 ? <p className="border-y py-6 text-sm">Nothing new in this resume.</p> : null}
      {PROFILE_SECTIONS.map(({ id, label }) => {
        const items = read.items.filter((i) => i.section === id);
        if (!items.length) return null;
        const on = items.filter((i) => !off.has(i.key)).length;
        // Skills are single words: side by side. Everything else is a row.
        const words = id === 'skills';
        return (
          <section key={id} aria-label={label} className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-base font-semibold">{label}</h2>
              {items.length > 1 ? (
                <Button size="sm" variant="ghost" aria-label={`${on ? 'Untick' : 'Tick'} all in ${label}`} onClick={() => set(items, !on)}>
                  {on ? 'Untick all' : 'Tick all'}
                </Button>
              ) : null}
            </div>
            <ul className={cn('border-y', words ? 'flex flex-wrap gap-x-5 gap-y-2 py-3' : 'divide-y')}>
              {items.map((item) => (
                <li key={item.key} className={words ? '' : 'py-2.5'}>
                  <label className={cn('flex w-full cursor-pointer items-start gap-2.5 text-sm', off.has(item.key) && 'text-muted-foreground')}>
                    <input type="checkbox" className="mt-1" checked={!off.has(item.key)} onChange={(e) => set([item], e.target.checked)} />
                    <span className="min-w-0">
                      <span className={cn('break-words', !words && 'font-medium')}>{item.title}</span>
                      {item.detail ? <span className="block break-words text-muted-foreground">{item.detail}</span> : null}
                      {item.missing ? <span className="block text-xs text-needs">The resume does not say {item.missing}. You can add it next.</span> : null}
                    </span>
                  </label>
                  {item.lines?.length ? (
                    <ul className={cn('ml-10 mt-1 list-disc text-sm', off.has(item.key) && 'text-muted-foreground')}>
                      {item.lines.map((l, i) => (
                        <li key={i}>{l}</li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <div data-savebar className="sticky bottom-4 z-10 flex items-center justify-between gap-3 rounded-md border border-input bg-surface px-4 py-3">
        <span className="text-sm">{read.items.length ? `${chosen.length} of ${things(read.items.length)} ticked` : ''}</span>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onCancel}>
            {read.items.length ? 'Cancel' : 'Back to profile'}
          </Button>
          {read.items.length ? (
            <Button disabled={!chosen.length} onClick={() => onAdd(chosen)}>
              Add {things(chosen.length)}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
