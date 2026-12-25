// Settings (section 13.7). Week 1: provider, model, key, thresholds, toggles, Test connection, privacy notes.
// Backup export / restore and Clear all data are in BackupCard.
import { useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2, PlugZap, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Segmented, Select, Switch } from '@/components/ui/form';
import { browser } from 'wxt/browser';
import { DEFAULT_CUSTOM_BASE_URL, KEY_OPTIONAL_PROVIDERS, PROVIDER_LABELS, PROVIDER_MODEL_HINTS, type ProviderId } from '@/lib/constants';
import { checkCustomBaseUrl } from '@/lib/customServer';
import { sendMessage, type TestConnectionResult } from '@/lib/messages';
import { providersWithKey, switchProvider } from '@/lib/providerSetup';
import { getSettings, saveSettings } from '@/lib/settings';
import { applyTheme } from '@/lib/theme';
import type { Settings, Theme } from '@/lib/types';
import { BackupCard, ClearDataCard } from './BackupCard';

const THEMES = [
  { value: 'system', label: 'Same as system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;

export function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestConnectionResult | null>(null);

  useEffect(() => {
    void getSettings().then(setS);
  }, []);

  if (!s) return null;

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setS({ ...s, [key]: value });
    setSaved(false);
    setTest(null);
  };

  /** Applies and saves at once: it does not wait for the Save button, and leaves other unsaved edits alone. */
  const changeTheme = (theme: Theme) => {
    setS({ ...s, theme });
    applyTheme(theme);
    void saveSettings({ theme });
  };

  const withKey = providersWithKey(s);

  /** Restores the key, model and fallback saved for that provider; what was typed for the old one is kept. */
  const changeProvider = (p: ProviderId) => {
    setS(switchProvider(s, p));
    setSaved(false);
    setTest(null);
  };

  async function save(): Promise<boolean> {
    try {
      if (s!.provider === 'custom') {
        const check = checkCustomBaseUrl(s!.customBaseUrl);
        if (!check.ok) {
          setSaveError(check.error);
          return false;
        }
        // Servers that are not on this machine need the user's OK for their host (asked during this click).
        if (check.needsPermission && !(await browser.permissions.request({ origins: [check.origin] }))) {
          setSaveError(`ApplyMind needs permission to reach ${check.origin.replace('/*', '')} to use this server.`);
          return false;
        }
      }
      setS(
        await saveSettings({
          ...s!,
          model: s!.model.trim(),
          fallbackModel: s!.fallbackModel?.trim() || undefined,
          apiKey: s!.apiKey.trim(),
          customBaseUrl: s!.customBaseUrl?.trim() || DEFAULT_CUSTOM_BASE_URL,
        }),
      );
      setSaved(true);
      setSaveError(null);
      return true;
    } catch (e) {
      setSaveError(`Could not save: ${(e as Error).message}`);
      return false;
    }
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      if (await save()) setTest(await sendMessage('testConnection'));
    } catch (e) {
      setTest({ ok: false, error: `The extension background did not answer: ${(e as Error).message}` });
    } finally {
      setTesting(false);
    }
  }

  const threshold = (key: 'autoFillThreshold' | 'suggestThreshold' | 'llmConfidenceThreshold', label: string, hint: string) => (
    <Field label={label} hint={hint}>
      <Input
        type="number"
        min={0}
        max={1}
        step={0.01}
        value={s[key]}
        onChange={(e) => update(key, Number(e.target.value))}
      />
    </Field>
  );

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Settings</h1>

      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
          <CardDescription>For the dashboard, side panel and popup. Applies right away.</CardDescription>
        </CardHeader>
        <CardContent>
          <Segmented<Theme> label="Theme" options={THEMES} value={s.theme} onChange={changeTheme} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>AI provider</CardTitle>
          <CardDescription>
            Your key runs small fixed prompts only. Identity details (name, email, phone, address, links) are never sent.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Provider">
            <Select value={s.provider} onChange={(e) => changeProvider(e.target.value as ProviderId)}>
              {(Object.keys(PROVIDER_LABELS) as ProviderId[]).map((p) => (
                <option key={p} value={p}>
                  {PROVIDER_LABELS[p]}
                  {withKey.has(p) ? ' (key saved)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          {s.provider === 'custom' ? (
            <Field
              label="Base URL"
              className="sm:col-span-2"
              hint="An OpenAI-compatible server such as FreeLLMAPI, Ollama (http://localhost:11434/v1) or LM Studio (http://localhost:1234/v1). Servers on this computer need no extra permission; others ask once when you save."
            >
              <Input
                value={s.customBaseUrl ?? DEFAULT_CUSTOM_BASE_URL}
                onChange={(e) => update('customBaseUrl', e.target.value)}
                placeholder={DEFAULT_CUSTOM_BASE_URL}
                spellCheck={false}
              />
            </Field>
          ) : null}
          <Field
            label="Model id"
            hint={`Use a stable, non-thinking model. Avoid preview models and 'auto'. ${
              s.provider === 'custom' ? '' : `A fast, cheap one works best — ${PROVIDER_MODEL_HINTS[s.provider]}.`
            }`}
          >
            <Input value={s.model} onChange={(e) => update('model', e.target.value)} placeholder="model id" />
          </Field>
          <Field
            label="Fallback model ids (optional)"
            className="sm:col-span-2"
            hint="Same provider and key, separated by commas, tried in order. Used when the main model is busy, and for drafts when it has not started answering within 5 s. A model that fails 3 times in 10 minutes is skipped for 15 minutes."
          >
            <Input value={s.fallbackModel ?? ''} onChange={(e) => update('fallbackModel', e.target.value)} placeholder="e.g. a stable Flash-Lite model id, then another" />
          </Field>
          <Field
            label={KEY_OPTIONAL_PROVIDERS.has(s.provider) ? 'API key (optional)' : 'API key'}
            className="sm:col-span-2"
            hint="Stored only in this browser (chrome.storage.local), one per provider — switching providers brings back that provider's key. Set a spending limit on the key at your provider."
          >
            <div className="flex gap-2">
              <Input
                type={showKey ? 'text' : 'password'}
                value={s.apiKey}
                onChange={(e) => update('apiKey', e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={KEY_OPTIONAL_PROVIDERS.has(s.provider) ? 'leave empty if your server needs no key' : 'paste your key'}
              />
              <Button variant="outline" size="icon" onClick={() => setShowKey(!showKey)} aria-label={showKey ? 'Hide key' : 'Show key'}>
                {showKey ? <EyeOff /> : <Eye />}
              </Button>
            </div>
          </Field>
          {s.provider === 'openrouter' ? (
            <Switch
              className="sm:col-span-2"
              checked={s.zdrOnly}
              onChange={(e) => update('zdrOnly', e.target.checked)}
              label="Only use OpenRouter providers that do not store or train on prompts (zero data retention)"
            />
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Matching</CardTitle>
          <CardDescription>Similarity and confidence cut-offs (0–1).</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          {threshold('autoFillThreshold', 'Auto-fill from answer bank', 'At or above: filled (green).')}
          {threshold('suggestThreshold', 'Suggest from answer bank', 'Between this and auto-fill: suggestion (yellow).')}
          {threshold('llmConfidenceThreshold', 'AI confidence', 'Below: highlighted for you to check.')}
          <Switch
            className="sm:col-span-3"
            checked={s.assistMode}
            onChange={(e) => update('assistMode', e.target.checked)}
            label="Offer to fill new questions as they appear (after your first Fill on a form)"
          />
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void save()}>
          <Save /> Save
        </Button>
        <Button variant="outline" onClick={() => void runTest()} disabled={testing}>
          {testing ? <Loader2 className="animate-spin" /> : <PlugZap />} Test connection
        </Button>
        {saved && !test ? <span className="text-sm text-muted-foreground">Saved.</span> : null}
      </div>
      {saveError ? <Alert variant="error">{saveError}</Alert> : null}
      {test ? (
        test.ok ? (
          <Alert variant="success">
            Connected. The model replied “{test.reply}” in {(test.durationMs / 1000).toFixed(1)} s.
          </Alert>
        ) : (
          <Alert variant="error">{test.error}</Alert>
        )
      ) : null}

      <BackupCard
        onRestored={(next) => {
          setS(next);
          setSaved(false);
          setTest(null);
        }}
      />

      <ClearDataCard
        onCleared={() => {
          void getSettings().then(setS);
          setSaved(false);
          setTest(null);
        }}
      />

      <Card>
        <CardHeader>
          <CardTitle>Privacy notes</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
          <p>
            Gemini free tier: Google may use prompts to improve its products and humans may review them. Use a paid tier
            for real applications.
          </p>
          <p>OpenRouter: turn on zero data retention above.</p>
          <p>Every request is listed under “What was sent”, exactly as sent (after redaction).</p>
          <p>
            The key is stored unencrypted in this browser profile. It is safe from websites but not from malware on this
            computer.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
