/** Settings in the order of its side list; quick search lists them too. */
export const SETTINGS_SECTIONS = [
  { id: 'ai', label: 'AI', about: 'provider API key model test connection fallback' },
  { id: 'matching', label: 'Matching', about: 'threshold similarity confidence assist' },
  { id: 'appearance', label: 'Appearance', about: 'theme dark light' },
  { id: 'sites', label: 'Sites', about: 'turn off disable' },
  { id: 'data', label: 'Data', about: 'backup export import restore clear delete' },
] as const;
export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id'];
