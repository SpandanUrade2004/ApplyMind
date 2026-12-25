// Light, dark or follow the system. The choice lives in Settings; a copy in localStorage lets a page start in the
// right theme before chrome.storage has answered.
import { browser } from 'wxt/browser';
import { themeSchema } from './schemas';
import type { Theme } from './types';

const CACHE_KEY = 'applymind-theme';

export const toTheme = (value: unknown): Theme => themeSchema.safeParse(value).data ?? 'system';

export function applyTheme(theme: Theme): void {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  localStorage.setItem(CACHE_KEY, theme);
}

/** Called once by every page before it renders; also follows changes made on another page. */
export function startTheme(): void {
  applyTheme(toTheme(localStorage.getItem(CACHE_KEY)));
  void browser.storage.local.get('settings').then((r) => applyTheme(toTheme((r.settings as { theme?: unknown } | undefined)?.theme)));
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) applyTheme(toTheme((changes.settings.newValue as { theme?: unknown } | undefined)?.theme));
  });
}
