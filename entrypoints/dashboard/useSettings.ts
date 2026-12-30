// The stored settings, kept up to date when they change anywhere (another tab, the popup, a restored backup).
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { getSettings } from '@/lib/settings';
import type { Settings } from '@/lib/types';

export function useSettings(): Settings | undefined {
  const [settings, setSettings] = useState<Settings>();
  useEffect(() => {
    let current = true;
    const read = () => void getSettings().then((s) => current && setSettings(s));
    read();
    browser.storage.onChanged.addListener(read);
    return () => {
      current = false;
      browser.storage.onChanged.removeListener(read);
    };
  }, []);
  return settings;
}
