// Home (section 13.1): what to do today, what the profile is missing, and the latest applications.
import { useEffect, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { browser } from 'wxt/browser';
import { Check, CheckCircle2, Circle } from 'lucide-react';
import { SentStrip } from '@/components/FormStrip';
import { Button } from '@/components/ui/button';
import { Loading } from '@/components/ui/feedback';
import { appTitle, dayLabel, dueFollowUps, inDays, pendingFollowUps, toDateInput } from '@/lib/applications';
import { db, getProfile } from '@/lib/db';
import { profilePathLabel, statusLabel } from '@/lib/labels';
import { measured } from '@/lib/metrics';
import { findProfileTodos, sectionOf } from '@/lib/profile';
import { aiReady, getSettings } from '@/lib/settings';
import type { Application } from '@/lib/types';
import { changeFollowUp } from '@/lib/undo';
import { appHref, useNow } from '../appActions';

const RECENT = 5;
const TODOS_SHOWN = 4;
const link = 'text-primary underline underline-offset-2';

function useAiReady(): boolean | undefined {
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    const read = () => void getSettings().then((s) => setReady(aiReady(s)));
    read();
    browser.storage.onChanged.addListener(read);
    return () => browser.storage.onChanged.removeListener(read);
  }, []);
  return ready;
}

export function HomePage() {
  const now = useNow();
  const ai = useAiReady();
  const profile = useLiveQuery(async () => (await getProfile()) ?? null, []);
  const apps = useLiveQuery(() => db.applications.orderBy('appliedOn').reverse().toArray(), []);
  if (profile === undefined || !apps || ai === undefined) return <Loading />;

  const filledOne = measured(apps).length > 0;
  const due = dueFollowUps(apps, now);
  const next = pendingFollowUps(apps).find((a) => !due.includes(a));
  const todos = profile ? findProfileTodos(profile) : [];

  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-2xl font-semibold">Home</h1>

      {profile && filledOne ? null : (
        <Section title="Get started">
          <ol className="divide-y border-y">
            <Step done={!!profile} title="Add your profile" action={{ href: '#/profile', text: 'Add your profile' }}>
              Forms are filled from it. Import your resume PDF or type it in.
            </Step>
            <Step done={ai} title="Set up AI (optional)" action={{ href: '#/settings', text: 'Open Settings' }}>
              With your own key, unknown questions are sorted and written answers are drafted.
            </Step>
            <Step done={filledOne} title="Fill a first form">
              Open a job application and click the ApplyMind icon, then Fill this form. You submit it yourself, and it is listed here.
            </Step>
          </ol>
        </Section>
      )}

      {apps.length ? (
        <Section title="Follow up today">
          {due.length ? (
            <ul className="divide-y border-y">
              {due.map((a) => (
                <DueRow key={a.id} app={a} now={now} />
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">
              Nothing to follow up today.
              {next ? (
                <>
                  {' '}
                  Next: <a href={appHref(next.id)} className={link}>{appTitle(next)}</a>, {dayLabel(next.followUpOn!, now).replace('Tomorrow', 'tomorrow')}.
                </>
              ) : (
                ' Set a follow-up date in the Tracker and it shows up here.'
              )}
            </p>
          )}
        </Section>
      ) : null}

      {todos.length ? (
        <Section title={`Your profile is missing ${todos.length} thing${todos.length === 1 ? '' : 's'}`} aside={<a href="#/profile" className={link}>Finish profile</a>}>
          <ul className="flex flex-col gap-1 text-muted-foreground">
            {todos.slice(0, TODOS_SHOWN).map((t) => (
              <li key={t}>
                <a href={`#/profile/${sectionOf(t)}`} className="hover:underline">
                  {profilePathLabel(t)}
                </a>
              </li>
            ))}
            {todos.length > TODOS_SHOWN ? <li>and {todos.length - TODOS_SHOWN} more</li> : null}
          </ul>
        </Section>
      ) : null}

      {apps.length ? (
        <Section title="Recent applications" aside={<a href="#/tracker" className={link}>Open Tracker</a>}>
          <ul className="divide-y border-y">
            {apps.slice(0, RECENT).map((a) => (
              <li key={a.id} className="grid grid-cols-[minmax(0,1fr)_6rem_11rem] items-center gap-4 py-2.5">
                <AppLink app={a} detail={`Applied ${toDateInput(a.appliedOn) === toDateInput(now) ? 'today' : dayLabel(a.appliedOn, now).replace('Yesterday', 'yesterday')}`} />
                <span>{statusLabel(a.status)}</span>
                <FormSummary app={a} />
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Step({ done, title, action, children }: { done: boolean; title: string; action?: { href: string; text: string }; children: ReactNode }) {
  const Icon = done ? CheckCircle2 : Circle;
  return (
    <li className="flex items-start gap-3 py-3">
      <Icon aria-hidden className={done ? 'mt-0.5 size-4 shrink-0 text-filled' : 'mt-0.5 size-4 shrink-0 text-muted-foreground'} />
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {title}
          {done ? <span className="font-normal text-filled"> · done</span> : null}
        </p>
        {done ? null : <p className="max-w-prose text-muted-foreground">{children}</p>}
      </div>
      {!done && action ? (
        <a href={action.href} className={link}>
          {action.text}
        </a>
      ) : null}
    </li>
  );
}

function AppLink({ app, detail }: { app: Application; detail: string }) {
  return (
    <div className="min-w-0">
      <a href={appHref(app.id)} className="block truncate font-medium hover:underline">
        {appTitle(app)}
      </a>
      <p className="truncate text-xs text-muted-foreground">{detail}</p>
    </div>
  );
}

function DueRow({ app, now }: { app: Application; now: number }) {
  const today = toDateInput(app.followUpOn) === toDateInput(now);
  return (
    <li className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <AppLink app={app} detail={`${statusLabel(app.status)}${today ? '' : `, due since ${dayLabel(app.followUpOn!, now).replace('Yesterday', 'yesterday')}`}`} />
      </div>
      <Button size="sm" variant="outline" aria-label={`Done: ${appTitle(app)}`} onClick={() => void changeFollowUp(app.id, undefined)}>
        <Check /> Done
      </Button>
      <Button size="sm" variant="ghost" aria-label={`In 3 days: ${appTitle(app)}`} onClick={() => void changeFollowUp(app.id, inDays(3, Date.now()))}>
        In 3 days
      </Button>
    </li>
  );
}

/** The strip, or in words what older applications and the ones added by hand have instead. */
export function FormSummary({ app }: { app: Application }) {
  if (app.marks?.length) return <SentStrip marks={app.marks} row />;
  return <span className="text-xs text-muted-foreground">{app.manual ? 'Added by hand' : app.fieldsTotal ? `${app.fieldsAutoFilled} of ${app.fieldsTotal} filled` : 'No fields seen'}</span>;
}
