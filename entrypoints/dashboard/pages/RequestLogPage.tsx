// What was sent (section 13.7): every AI request word for word, by the form it was for, with the details that were held back marked.
import { useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronRight, ShieldCheck } from 'lucide-react';
import { SectionHead } from '@/components/Sections';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/card';
import { EmptyState, Loading } from '@/components/ui/feedback';
import { PROVIDER_LABELS } from '@/lib/constants';
import { db } from '@/lib/db';
import { FAILURE_LABELS, HEALTH_WINDOW_MS, providerHealth } from '@/lib/health';
import { taskLabel } from '@/lib/labels';
import { groupSent, heldIn, heldParts, splitPrompt, type SentGroup } from '@/lib/sentLog';
import type { RequestLogEntry } from '@/lib/types';
import { cn } from '@/lib/utils';
import { appHref } from '../appActions';

const PAGE = 300;
const providerName = (id: string) => (id in PROVIDER_LABELS ? PROVIDER_LABELS[id as keyof typeof PROVIDER_LABELS] : id);
const secs = (ms?: number) => (ms === undefined ? '–' : `${(ms / 1000).toFixed(1)} s`);
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function RequestLogPage() {
  const [limit, setLimit] = useState(PAGE);
  const data = useLiveQuery(async () => {
    const [entries, total, apps] = await Promise.all([db.requestLog.orderBy('timestamp').reverse().limit(limit).toArray(), db.requestLog.count(), db.applications.toArray()]);
    return { entries, total, groups: groupSent(entries, apps) };
  }, [limit]);
  if (!data) return <Loading />;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-semibold">What was sent</h1>
          <p className="max-w-prose text-sm text-muted-foreground">
            Every request to your AI provider, word for word. Your name, contact details and links are taken out before anything is sent, and what stands in for them is marked: <Held text="{NAME}" what="your name" />. API keys are never
            kept here.
          </p>
        </div>
        {data.groups.length ? (
          <ul aria-label="Requests by form" className="divide-y border-y">
            {data.groups.map((g) => (
              <Group key={g.key} g={g} />
            ))}
          </ul>
        ) : (
          <EmptyState title="Nothing sent yet">Fill a form with questions your profile does not answer, and the requests to your AI provider are listed here.</EmptyState>
        )}
        {data.total > data.entries.length ? (
          <Button variant="outline" size="sm" className="self-start" onClick={() => setLimit(limit + PAGE)}>
            Show older requests ({data.total - data.entries.length})
          </Button>
        ) : null}
      </div>
      <ProviderHealth />
    </div>
  );
}

/** A line that opens. What is inside is only built once it is open: these texts are long. */
function Fold({ head, children, className }: { head: ReactNode; children: () => ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(e) => e.target === e.currentTarget && setOpen(e.currentTarget.open)}>
      <summary className={cn('flex cursor-pointer list-none items-start gap-2 rounded-md py-2.5 hover:bg-muted [&::-webkit-details-marker]:hidden', className)}>
        <ChevronRight aria-hidden className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
        {head}
      </summary>
      {open ? children() : null}
    </details>
  );
}

function Group({ g }: { g: SentGroup }) {
  const held = heldIn(g.entries);
  const failed = g.entries.filter((e) => !e.ok && !e.cancelled).length;
  return (
    <li className="text-sm">
      <Fold
        head={
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span className="min-w-0 break-words font-medium">{g.name}</span>
              <span className="text-xs text-muted-foreground">{when(g.entries[0]!.timestamp)}</span>
            </span>
            <span className="block text-xs text-muted-foreground">
              {plural(g.entries.length, 'request')}
              {failed ? `, ${failed} failed` : ''}
              {held.length ? ` · Held back: ${held.join(', ')}` : ''}
            </span>
          </span>
        }
      >
        {() => (
          <div className="pb-3 pl-6">
            {g.app ? (
              <a href={appHref(g.app.id)} className="text-xs text-primary underline underline-offset-2">
                Open the application
              </a>
            ) : null}
            <ul className="divide-y">
              {g.entries.map((e) => (
                <Request key={e.id} e={e} />
              ))}
            </ul>
          </div>
        )}
      </Fold>
    </li>
  );
}

function Request({ e }: { e: RequestLogEntry }) {
  return (
    <li>
      <Fold
        head={
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
            <span>{taskLabel(e.task)}</span>
            {e.cancelled ? <Badge tone="quiet">Stopped, another model was faster</Badge> : e.ok ? null : <Badge tone="needs">Failed</Badge>}
            <span className="ml-auto min-w-0 text-xs text-muted-foreground">
              {providerName(e.provider)}, {e.model} · {secs(e.durationMs)} · {when(e.timestamp)}
            </span>
          </span>
        }
      >
        {() => {
          const { instructions, content } = splitPrompt(e.promptText);
          return (
            <div className="flex flex-col gap-3 pb-4 pl-6 text-xs">
              {e.error ? <p className="whitespace-pre-wrap break-words text-needs">{e.error}</p> : null}
              <Text title="Sent" text={content} />
              {instructions ? (
                <Fold className="py-1" head={<span className="text-muted-foreground">Instructions sent with it (version {e.promptVersion}, the same for every form)</span>}>
                  {() => <Text title="Instructions" text={instructions} plain />}
                </Fold>
              ) : null}
              <Text title="Answer" text={e.responseText || '–'} />
            </div>
          );
        }}
      </Fold>
    </li>
  );
}

function Text({ title, text, plain = false }: { title: string; text: string; plain?: boolean }) {
  return (
    <div>
      <h3 className={plain ? 'sr-only' : 'mb-1 font-medium'}>{title}</h3>
      {/* Scrolls by itself, so it can be reached with the keyboard. */}
      <pre tabIndex={0} aria-label={title} className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-muted p-3 font-sans">
        {plain ? text : heldParts(text).map((p, i) => (p.held ? <Held key={i} text={p.text} what={p.held} /> : <span key={i}>{p.text}</span>))}
      </pre>
    </div>
  );
}

const Held = ({ text, what }: { text: string; what: string }) => (
  <mark className="whitespace-nowrap rounded-sm bg-filled-tint px-1 font-medium text-filled">
    <ShieldCheck aria-hidden className="mr-0.5 inline size-3 align-[-0.125em]" />
    {text}
    <span className="sr-only"> (held back: {what})</span>
  </mark>
);

function ProviderHealth() {
  const rows = useLiveQuery(async () => providerHealth(await db.requestLog.where('timestamp').above(Date.now() - HEALTH_WINDOW_MS).toArray(), Date.now()), []);
  if (!rows?.length) return null;
  const th = 'px-2 py-2 font-normal';
  return (
    <section aria-label="Provider health" className="flex flex-col gap-3">
      <SectionHead title="How your AI models are doing">
        The last 7 days. A failed request is often tried again or answered by a fallback model, so not every failure reaches a form.
      </SectionHead>
      <div className="overflow-x-auto border-y">
        <table className="w-full min-w-120 text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className={th}>Model</th>
              <th className={th}>Requests</th>
              <th className={th}>Worked</th>
              <th className={th}>Draft starts after</th>
              <th className={th}>Answer done after</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.provider}/${r.model}`} className="border-t align-top">
                <td className="px-2 py-2">
                  {providerName(r.provider)}, {r.model}
                  {r.failures.length ? <div className="text-xs text-muted-foreground">Failed: {r.failures.map((f) => `${f.count} ${FAILURE_LABELS[f.reason]}`).join(', ')}</div> : null}
                </td>
                <td className="px-2 py-2">{r.requests}</td>
                <td className={cn('px-2 py-2', r.successRate < 0.8 && 'text-needs')}>{Math.round(r.successRate * 100)}%</td>
                <td className="px-2 py-2">{secs(r.medianFirstChunkMs)}</td>
                <td className="px-2 py-2">{secs(r.medianDurationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
