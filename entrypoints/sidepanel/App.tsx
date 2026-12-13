// Side panel (section 8.7). Week 2: Fill, Revert all, per-site disable, staged status and per-field list.
// Save answers / Pin JD / Tailor resume arrive in weeks 3, 7 and 8.
import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { Ban, CheckCircle2, LayoutDashboard, Loader2, Pin, RotateCcw, Save, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/card';
import { APP_NAME } from '@/lib/constants';
import { summarizeCounts as summary, type FillStatus } from '@/lib/matcher';
import { fillStateKey, sendMessage, type FillReportItem, type TabFillState } from '@/lib/messages';
import { getSettings, saveSettings } from '@/lib/settings';
import { siteKey } from '@/lib/sites';
import { cn } from '@/lib/utils';

const ORDER: FillStatus[] = ['needs_you', 'suggested', 'filled', 'skipped'];
const STATUS_LABEL: Record<FillStatus, string> = {
  needs_you: 'Needs you',
  suggested: 'Check these',
  filled: 'Filled',
  skipped: 'Left as is',
};
const STATUS_STYLE: Record<FillStatus, string> = {
  needs_you: 'border-l-red-600',
  suggested: 'border-l-yellow-500',
  filled: 'border-l-green-600',
  skipped: 'border-l-border',
};

export default function App() {
  const [tab, setTab] = useState<{ id: number; url: string } | null>(null);
  const [state, setState] = useState<TabFillState | null>(null);
  const [stage, setStage] = useState<string>('Idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [siteDisabled, setSiteDisabled] = useState(false);

  const loadTab = useCallback(async () => {
    const [t] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (!t?.id) return;
    setTab({ id: t.id, url: t.url ?? '' });
    const key = fillStateKey(t.id);
    const stored = (await browser.storage.session.get(key))[key] as TabFillState | undefined;
    setState(stored ?? null);
    setStage(stored ? `Done: ${summary(stored.counts)}` : 'Idle');
    setError(null);
    const s = await getSettings();
    setSiteDisabled((s.disabledFields[siteKey(t.url ?? '')] ?? []).includes('*'));
  }, []);

  useEffect(() => {
    void loadTab();
    const onActivated = () => void loadTab();
    const onUpdated = (_id: number, info: { status?: string }) => {
      if (info.status === 'complete') void loadTab();
    };
    browser.tabs.onActivated.addListener(onActivated);
    browser.tabs.onUpdated.addListener(onUpdated);
    return () => {
      browser.tabs.onActivated.removeListener(onActivated);
      browser.tabs.onUpdated.removeListener(onUpdated);
    };
  }, [loadTab]);

  async function fill() {
    if (!tab || busy) return;
    setBusy(true);
    setError(null);
    setStage('Scanning the form and filling from your profile…');
    try {
      const res = await sendMessage('fillTab', { tabId: tab.id });
      if (!res.ok) {
        setError(res.error);
        setStage('Stopped');
      } else {
        await loadTab();
        setStage(`Done: ${summary(res.counts)}`);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revert() {
    if (!tab) return;
    const res = await sendMessage('revertTab', { tabId: tab.id });
    if (res.ok) {
      setState(null);
      setStage(`Reverted ${res.reverted} fields`);
    } else setError(res.error);
  }

  async function toggleSite() {
    if (!tab) return;
    const key = siteKey(tab.url);
    const s = await getSettings();
    const current = new Set(s.disabledFields[key] ?? []);
    if (current.has('*')) current.delete('*');
    else current.add('*');
    await saveSettings({ disabledFields: { ...s.disabledFields, [key]: [...current] } });
    setSiteDisabled(current.has('*'));
  }

  const grouped = ORDER.map((status) => ({ status, items: state?.items.filter((i) => i.status === status) ?? [] })).filter(
    (g) => g.items.length,
  );

  return (
    <div className="flex min-h-screen flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">{APP_NAME}</h1>
        <Button variant="ghost" size="sm" onClick={() => void sendMessage('openDashboard')}>
          <LayoutDashboard /> Dashboard
        </Button>
      </header>

      <div className="flex items-center gap-2 rounded-md border bg-muted px-3 py-2 text-sm" role="status">
        {busy ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4 text-muted-foreground" />}
        <span>{stage}</span>
      </div>
      {error ? <Alert variant="error">{error}</Alert> : null}
      {siteDisabled ? <Alert variant="warning">ApplyMind is turned off on {tab ? siteKey(tab.url) : 'this site'}.</Alert> : null}

      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => void fill()} disabled={busy || siteDisabled}>
          {busy ? <Loader2 className="animate-spin" /> : <Wand2 />} Fill
        </Button>
        <Button variant="outline" onClick={() => void revert()} disabled={busy}>
          <RotateCcw /> Revert all
        </Button>
        <Button variant="outline" disabled title="Arrives in week 3">
          <Save /> Save answers
        </Button>
        <Button variant="outline" disabled title="Arrives in week 7">
          <Pin /> Pin JD
        </Button>
        <Button variant="ghost" className="col-span-2" onClick={() => void toggleSite()} disabled={!tab}>
          <Ban /> {siteDisabled ? 'Enable on this site' : 'Disable on this site'}
        </Button>
      </div>

      {grouped.map((g) => (
        <section key={g.status} className="flex flex-col gap-1.5">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            {STATUS_LABEL[g.status]} <Badge>{g.items.length}</Badge>
          </h2>
          <ul className="flex flex-col gap-1.5">
            {g.items.map((item) => (
              <FieldRow key={item.fieldId} item={item} />
            ))}
          </ul>
        </section>
      ))}

      <p className="mt-auto text-xs text-muted-foreground">You always click Submit yourself.</p>
    </div>
  );
}

function FieldRow({ item }: { item: FillReportItem }) {
  return (
    <li className={cn('rounded-md border border-l-4 px-3 py-2 text-xs', STATUS_STYLE[item.status])}>
      <div className="font-medium">{item.label || '(no label)'}</div>
      {item.value !== undefined ? <div className="truncate text-foreground">{item.value}</div> : null}
      <div className="text-muted-foreground">
        {item.fieldType ? `${item.fieldType} · ` : ''}
        {item.note ?? item.source}
      </div>
    </li>
  );
}
