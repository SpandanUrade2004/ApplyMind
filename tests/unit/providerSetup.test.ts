import { describe, expect, it } from 'vitest';
import { providersWithKey, rememberProvider, switchProvider } from '@/lib/providerSetup';
import { DEFAULT_SETTINGS, settingsSchema } from '@/lib/schemas';
import type { Settings } from '@/lib/types';

const gemini: Settings = {
  ...DEFAULT_SETTINGS,
  provider: 'gemini',
  apiKey: 'gem-key',
  model: 'gemini-3.5-flash',
  fallbackModel: 'gemini-3.5-flash-lite',
};

describe('per-provider keys and models', () => {
  it('a new provider starts empty; switching back restores the old key, model and fallback', () => {
    const onOr = switchProvider(gemini, 'openrouter');
    expect(onOr).toMatchObject({ provider: 'openrouter', apiKey: '', model: '' });
    expect(onOr.fallbackModel).toBeUndefined();

    const typed = { ...onOr, apiKey: 'or-key', model: 'meta/muse-ember-1.1:free' };
    const back = switchProvider(typed, 'gemini');
    expect(back).toMatchObject({ provider: 'gemini', apiKey: 'gem-key', model: 'gemini-3.5-flash', fallbackModel: 'gemini-3.5-flash-lite' });

    const again = switchProvider(back, 'openrouter');
    expect(again).toMatchObject({ apiKey: 'or-key', model: 'meta/muse-ember-1.1:free' });
    expect(providersWithKey(again)).toEqual(new Set(['gemini', 'openrouter']));
  });

  it('switching to the same provider changes nothing', () => {
    expect(switchProvider(gemini, 'gemini')).toBe(gemini);
  });

  it('remembering trims and survives the stored schema', () => {
    const s = rememberProvider({ ...gemini, apiKey: '  gem-key  ' });
    const parsed = settingsSchema.parse(s);
    expect(parsed.perProvider?.gemini).toEqual({ apiKey: 'gem-key', model: 'gemini-3.5-flash', fallbackModel: 'gemini-3.5-flash-lite' });
  });

  it('older settings without perProvider still load', () => {
    expect(settingsSchema.parse({ provider: 'groq', apiKey: 'k', model: 'm' }).perProvider).toBeUndefined();
  });
});
