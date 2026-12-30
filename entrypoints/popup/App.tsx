// Popup: the form at a glance, one main button that is always the next step, and what is missing with a link to it.
import { useEffect, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { CheckCircle2, LayoutDashboard, ListChecks, Loader2, PanelRight, RotateCcw, Wand2 } from 'lucide-react';
import { FormStrip } from '@/components/FormStrip';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { Wordmark } from '@/components/Wordmark';
import { getProfile } from '@/lib/db';
import { summarizeCounts } from '@/lib/matcher';
import { AI_OFF_NOTE, fillStateKey, progressKey, revertMessage, sendMessage, stageKey, type ProgressMark, type TabFillState } from '@/lib/messages';
import { aiReady, getSettings, toggleSite } from '@/lib/settings';
import { siteKey } from '@/lib/sites';
import type { Settings } from '@/lib/types';

interface Tab {
  id: number;
  url: string;
  windowId: number;
}

export default function App() {
  const [tab, setTab] = useState<Tab | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hasProfile, setHasProfile] = useState(true);
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<TabFillState | null>(null);
  const [marks, setMarks] = useState<ProgressMark[]>([]);
  /** Set while a fill runs, also one started elsewhere (side panel, shortcut). */
  const [stage, setStage] = useState('');
  const [filling, setFilling] = useState(false);
  const [message, setMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  useEffect(() => {
    void sendMessage('warmUp').catch(() => undefined);
    void (async () => {
      try {
        // Only to say what is missing: a slow or failing database must not keep the popup empty. Fill checks it again.
        const profile = getProfile().then((p) => setHasProfile(!!p)).catch(() => undefined);
        const [[t], s] = await Promise.all([browser.tabs.query({ active: true, currentWindow: true }), getSettings()]);
        setSettings(s);
        if (t?.id !== undefined) {
          setTab({ id: t.id, url: t.url ?? '', windowId: t.windowId });
          const keys = [fillStateKey(t.id), stageKey(t.id), progressKey(t.id)] as const;
          const wait = <T,>(ms: number, otherwise: T) => new Promise<T>((r) => setTimeout(() => r(otherwise), ms));
          const [now, live] = await Promise.all([
            browser.storage.session.get([...keys]),
            Promise.race([sendMessage('fillRunning', { tabId: t.id }).catch(() => null), wait(1000, null)]),
            Promise.race([profile, wait(500, undefined)]),
          ]);
          setState((now[keys[0]] as TabFillState | undefined) ?? null);
          if (live?.ok && live.running) {
            setStage((now[keys[1]] as string | undefined) ?? 'Filling…');
            setMarks((now[keys[2]] as ProgressMark[] | undefined) ?? []);
          }
        }
      } catch (e) {
        fail(e);
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const tabId = tab?.id;
  useEffect(() => {
    if (tabId === undefined) return;
    const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'session') return;
      const filled = changes[fillStateKey(tabId)];
      if (filled) setState((filled.newValue as TabFillState | undefined) ?? null);
      const step = changes[stageKey(tabId)];
      if (step) setStage((step.newValue as string | undefined) ?? '');
      const strip = changes[progressKey(tabId)];
      if (strip) setMarks((strip.newValue as ProgressMark[] | undefined) ?? []);
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, [tabId]);

  const fail = (e: unknown) => setMessage({ kind: 'error', text: e instanceof Error ? e.message : String(e) });

  async function fill() {
    if (!tab || busy) return;
    setFilling(true);
    setMessage(null);
    setMarks([]);
    setStage('Scanning the form…');
    try {
      const res = await sendMessage('fillTab', { tabId: tab.id });
      if (!res.ok) fail(res.error);
    } catch (e) {
      fail(e);
    } finally {
      setFilling(false);
      setStage('');
    }
  }

  async function revert() {
    if (!tab) return;
    try {
      const res = await sendMessage('revertTab', { tabId: tab.id });
      if (res.ok) setMessage({ kind: 'info', text: revertMessage(res) });
      else fail(res.error);
    } catch (e) {
      fail(e);
    }
  }

  async function openSidePanel() {
    if (!tab) return;
    try {
      await browser.sidePanel.open({ windowId: tab.windowId }); // must come straight from the click
      window.close();
    } catch (e) {
      fail(`Could not open the side panel: ${(e as Error).message}`);
    }
  }

  async function openDashboard(page = '') {
    await browser.tabs.create({ url: `${browser.runtime.getURL('/dashboard.html')}${page ? `#/${page}` : ''}` });
    window.close();
  }

  const busy = filling || stage !== '';
  const fillable = /^https?:/.test(tab?.url ?? '');
  const site = siteKey(tab?.url ?? '');
  const siteOff = !!settings && (settings.disabledFields[site] ?? []).includes('*');
  const items = state?.items ?? [];
  const open = (state?.counts.needsYou ?? 0) + (state?.counts.suggested ?? 0);
  const strip = busy && marks.length ? marks : items.map((i) => ({ id: i.fieldId, label: i.label, status: i.status }));
  const note = state?.aiNote?.replace(AI_OFF_NOTE, '').trim();
  const usable = fillable && hasProfile && !siteOff;

  const next = (): ReactNode => {
    if (!hasProfile) {
      return (
        <Missing text="Add your profile first. Forms are filled from it.">
          <Button onClick={() => void openDashboard('profile')}>Add your profile</Button>
        </Missing>
      );
    }
    if (!fillable) return <Missing text="Go to the page with the application form, then open this again." />;
    if (siteOff) {
      return (
        <Missing text={`ApplyMind is turned off on ${site}.`}>
          <Button onClick={() => void toggleSite(site).then(setSettings)}>Turn on for this site</Button>
        </Missing>
      );
    }
    if (busy) {
      return (
        <Button disabled>
          <Loader2 className="animate-spin" /> Filling…
        </Button>
      );
    }
    if (state && !items.length) {
      return (
        <Missing text="No form found on this page. Some sites show it only after you press Apply or sign in.">
          <Button onClick={() => void fill()}>Look again</Button>
        </Missing>
      );
    }
    if (!state) {
      return (
        <Button onClick={() => void fill()}>
          <Wand2 /> Fill this form
        </Button>
      );
    }
    if (open) {
      return (
        <Button onClick={() => void openSidePanel()}>
          <ListChecks /> Review {open} field{open === 1 ? '' : 's'}
        </Button>
      );
    }
    return (
      <p className="flex items-center gap-2 border-y py-3 font-medium text-filled">
        <CheckCircle2 className="size-4 shrink-0" /> Ready to submit on the page
      </p>
    );
  };

  return (
    <main className="flex w-80 flex-col gap-3 p-4">
      <Wordmark />
      {ready ? (
        <>
          {usable && strip.length ? (
            <div className="flex flex-col gap-1.5">
              <FormStrip fields={strip} />
              {!busy && state ? <p className="text-xs text-muted-foreground">{summarizeCounts(state.counts)}</p> : null}
            </div>
          ) : null}
          {next()}
          <p role="status" className={message || busy ? 'text-xs' : 'sr-only'}>
            {busy ? stage || 'Finishing…' : message ? <span className={message.kind === 'error' ? 'text-needs' : ''}>{message.text}</span> : null}
          </p>
          {usable && note && !busy ? <Alert variant="warning" className="px-3 py-2 text-xs">{note}</Alert> : null}
          {usable && settings && !aiReady(settings) ? (
            <p className="text-xs text-muted-foreground">
              AI is not set up, so unknown and written questions are left to you.{' '}
              <button type="button" className="cursor-pointer text-primary underline underline-offset-2" onClick={() => void openDashboard('settings')}>
                Set up AI
              </button>
            </p>
          ) : null}
          <div className="-mx-2 flex flex-col border-t pt-2">
            {usable && items.length ? (
              <>
                <Row onClick={() => void fill()} disabled={busy} icon={<Wand2 />} hint="Boxes that hold a value are left alone">
                  Fill again
                </Row>
                <Row onClick={() => void revert()} disabled={busy} icon={<RotateCcw />} hint="Puts every field back as it was">
                  Revert all
                </Row>
              </>
            ) : null}
            <Row onClick={() => void openSidePanel()} disabled={!tab} icon={<PanelRight />}>
              Open side panel
            </Row>
            <Row onClick={() => void openDashboard()} icon={<LayoutDashboard />}>
              Open dashboard
            </Row>
          </div>
        </>
      ) : null}
      <p className="text-xs text-muted-foreground">You always click Submit yourself.</p>
    </main>
  );
}

function Missing({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3">
      <p>{text}</p>
      {children}
    </div>
  );
}

function Row({ icon, hint, children, ...props }: { icon: ReactNode; hint?: string; children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-muted focus-visible:-outline-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0"
    >
      {icon}
      <span>
        {children}
        {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
      </span>
    </button>
  );
}
