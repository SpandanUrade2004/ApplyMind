import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { LayoutDashboard, PanelRight, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { APP_NAME, PROVIDER_LABELS } from '@/lib/constants';
import { getSettings } from '@/lib/settings';
import type { Settings } from '@/lib/types';

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getSettings().then(setSettings);
  }, []);

  async function openSidePanel() {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (tab?.windowId === undefined) throw new Error('No active window');
      await browser.sidePanel.open({ windowId: tab.windowId });
      window.close();
    } catch (e) {
      setError(`Could not open the side panel: ${(e as Error).message}`);
    }
  }

  async function openDashboard() {
    await browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html') });
    window.close();
  }

  const configured = settings && settings.apiKey && settings.model;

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
      <Button disabled title="Autofill arrives in week 2">
        <Wand2 /> Fill this form
      </Button>
      <Button variant="outline" onClick={openSidePanel}>
        <PanelRight /> Open side panel
      </Button>
      <Button variant="outline" onClick={openDashboard}>
        <LayoutDashboard /> Open dashboard
      </Button>
      {error ? <p className="text-xs text-red-700">{error}</p> : null}
      <p className="text-[11px] text-muted-foreground">You always click Submit yourself.</p>
    </div>
  );
}
