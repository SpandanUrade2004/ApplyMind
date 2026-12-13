// Settings live in chrome.storage.local under `settings` (section 6). The API key never leaves this store
// except as the auth header to its own provider.
import { browser } from 'wxt/browser';
import { DEFAULT_SETTINGS, settingsSchema } from './schemas';
import type { Settings } from './types';

const KEY = 'settings';

export async function getSettings(): Promise<Settings> {
  const stored = (await browser.storage.local.get(KEY))[KEY];
  const parsed = settingsSchema.safeParse(stored ?? {});
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = settingsSchema.parse({ ...(await getSettings()), ...patch });
  await browser.storage.local.set({ [KEY]: next });
  return next;
}

/** Settings without the key, safe to show or export. */
export function withoutApiKey(s: Settings): Omit<Settings, 'apiKey'> {
  const { apiKey: _omit, ...rest } = s;
  return rest;
}
