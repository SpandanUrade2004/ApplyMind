// One key / model / fallback per provider: switching providers swaps them in and out (no browser APIs here).
import type { ProviderId } from './constants';
import type { ProviderSetup, Settings } from './types';

function current(s: Settings): ProviderSetup {
  const fallback = s.fallbackModel?.trim();
  return { apiKey: s.apiKey.trim(), model: s.model.trim(), ...(fallback ? { fallbackModel: fallback } : {}) };
}

/** Stores the active provider's key, model and fallback under that provider. */
export function rememberProvider(s: Settings): Settings {
  return { ...s, perProvider: { ...s.perProvider, [s.provider]: current(s) } };
}

/** Switches provider: keeps what was typed for the old one, restores what was saved for the new one. */
export function switchProvider(s: Settings, next: ProviderId): Settings {
  if (next === s.provider) return s;
  const kept = rememberProvider(s);
  const saved = kept.perProvider?.[next];
  const { fallbackModel: _drop, ...rest } = kept;
  return {
    ...rest,
    provider: next,
    apiKey: saved?.apiKey ?? '',
    model: saved?.model ?? '',
    ...(saved?.fallbackModel ? { fallbackModel: saved.fallbackModel } : {}),
  };
}

/** Providers that have a saved key (for the Settings dropdown). */
export function providersWithKey(s: Settings): Set<ProviderId> {
  const out = new Set<ProviderId>();
  for (const [p, v] of Object.entries(s.perProvider ?? {})) if (v?.apiKey) out.add(p as ProviderId);
  if (s.apiKey.trim()) out.add(s.provider);
  return out;
}
