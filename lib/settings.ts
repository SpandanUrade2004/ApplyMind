// Settings live in chrome.storage.local under `settings` (section 6). The API key never leaves this store
// except as the auth header to its own provider.
import { browser } from 'wxt/browser';
import { KEY_OPTIONAL_PROVIDERS } from './constants';
import { DEFAULT_SETTINGS, settingsSchema } from './schemas';
import { rememberProvider } from './providerSetup';
import type { Settings } from './types';

const KEY = 'settings';

export async function getSettings(): Promise<Settings> {
  const stored = (await browser.storage.local.get(KEY))[KEY];
  const parsed = settingsSchema.safeParse(stored ?? {});
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  // Always remember the active provider's key and model, so switching providers never loses them.
  const next = settingsSchema.parse(rememberProvider({ ...(await getSettings()), ...patch }));
  await browser.storage.local.set({ [KEY]: next });
  return next;
}

/** Settings without any key, safe to show or export (models per provider are kept). */
export function withoutApiKey(s: Settings): Omit<Settings, 'apiKey'> {
  const { apiKey: _omit, perProvider, ...rest } = s;
  if (!perProvider) return rest;
  const models = Object.fromEntries(Object.entries(perProvider).map(([p, v]) => [p, { ...v, apiKey: '' }]));
  return { ...rest, perProvider: models };
}

/** A model is chosen and it has the key it needs. */
export const aiReady = (s: Settings): boolean => s.model.trim() !== '' && (s.apiKey.trim() !== '' || KEY_OPTIONAL_PROVIDERS.has(s.provider));

/** Turns ApplyMind off on a site, or on again. */
export async function toggleSite(site: string): Promise<Settings> {
  const s = await getSettings();
  const current = new Set(s.disabledFields[site] ?? []);
  if (!current.delete('*')) current.add('*');
  return saveSettings({ disabledFields: { ...s.disabledFields, [site]: [...current] } });
}
