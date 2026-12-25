import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { LayoutDashboard, Loader2, PanelRight, RotateCcw, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { APP_NAME, KEY_OPTIONAL_PROVIDERS, PROVIDER_LABELS } from '@/lib/constants';
import { summarizeCounts as summary } from '@/lib/matcher';
import { revertMessage, sendMessage } from '@/lib/messages';
import { getSettings } from '@/lib/settings';
import type { Settings } from '@/lib/types';

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    void getSettings().then(setSettings);
  }, []);

  async function activeTabId(): Promise<number | undefined> {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    return tab?.id;
  }

  async function fill() {
    setBusy(true);
    setStatus({ kind: 'ok', text: 'Filling…' });
    try {
      const res = await sendMessage('fillTab', { tabId: await activeTabId() });
      setStatus(res.ok ? { kind: 'ok', text: res.aiNote ?? summary(res.counts) } : { kind: 'error', text: res.error });
    } catch (e) {
      setStatus({ kind: 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function revert() {
    const res = await sendMessage('revertTab', { tabId: await activeTabId() });
    setStatus(res.ok ? { kind: 'ok', text: revertMessage(res) } : { kind: 'error', text: res.error });
  }

  async function openSidePanel() {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (tab?.windowId === undefined) throw new Error('No active window');
      await browser.sidePanel.open({ windowId: tab.windowId });
      window.close();
    } catch (e) {
      setStatus({ kind: 'error', text: `Could not open the side panel: ${(e as Error).message}` });
    }
  }

  async function openDashboard() {
    await browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html') });
    window.close();
  }

  const configured = settings && settings.model.trim() && (settings.apiKey.trim() || KEY_OPTIONAL_PROVIDERS.has(settings.provider));

  return (
    <div className="flex w-72 flex-col gap-3 p-4">
      <div>
        <h1 className="text-lg font-semibold">{APP_NAME}</h1>
        <p className="text-xs text-muted-foreground">
          {configured
            ? `AI: ${PROVIDER_LABELS[settings.provider]} · ${settings.model}`
            : 'AI not set up yet. Open the dashboard → Settings.'}
        </p>
      </div>
      <div className="flex gap-2">
        <Button className="flex-1" onClick={() => void fill()} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Wand2 />} Fill this form
        </Button>
        <Button variant="outline" size="icon" onClick={() => void revert()} disabled={busy} aria-label="Revert all" title="Revert all">
          <RotateCcw />
        </Button>
      </div>
      {status ? <p className={status.kind === 'error' ? 'text-xs text-red-700' : 'text-xs'}>{status.text}</p> : null}
      <Button variant="outline" onClick={() => void openSidePanel()}>
        <PanelRight /> Open side panel
      </Button>
      <Button variant="outline" onClick={() => void openDashboard()}>
        <LayoutDashboard /> Open dashboard
      </Button>
      <p className="text-[11px] text-muted-foreground">You always click Submit yourself.</p>
    </div>
  );
}
