// Settings → AI: provider, key and model, test. Edits wait for Save; everything else in Settings applies at once.
import { useState, type ReactNode } from 'react';
import { Check, Eye, EyeOff, Loader2, PlugZap } from 'lucide-react';
import { browser } from 'wxt/browser';
import { SectionHead } from '@/components/Sections';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { DEFAULT_CUSTOM_BASE_URL, KEY_OPTIONAL_PROVIDERS, PROVIDER_KEY_URLS, PROVIDER_LABELS, PROVIDER_MODEL_HINTS, type ProviderId } from '@/lib/constants';
import { checkCustomBaseUrl } from '@/lib/customServer';
import { sendMessage, type TestConnectionResult } from '@/lib/messages';
import { sameData } from '@/lib/profile';
import { providersWithKey, switchProvider } from '@/lib/providerSetup';
import { aiReady, saveSettings } from '@/lib/settings';
import type { Settings } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useLeaveGuard } from '../useLeaveGuard';

/** What this section edits. Nothing else is written, so a change made elsewhere meanwhile is kept. */
const pick = (s: Settings) => ({ provider: s.provider, model: s.model, fallbackModel: s.fallbackModel, apiKey: s.apiKey, customBaseUrl: s.customBaseUrl, perProvider: s.perProvider, zdrOnly: s.zdrOnly });

const NOTES: Partial<Record<ProviderId, string>> = {
  gemini: 'On the free tier, Google may use what you send to improve its products, and people may read it. Use a paid tier for real applications.',
  custom: 'Any server that speaks the OpenAI format, such as Ollama, LM Studio or FreeLLMAPI. With Ollama and LM Studio, nothing leaves this computer.',
};

export function AiSettings({ stored }: { stored: Settings }) {
  const [draft, setDraft] = useState(stored);
  const [base, setBase] = useState(stored);
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ error: string } | { saved: true } | TestConnectionResult | null>(null);
  const dirty = !sameData(pick(draft), pick(base));

  // Changed elsewhere (a restored backup) while nothing is typed here.
  if (!dirty && stored !== base) {
    setBase(stored);
    setDraft(stored);
  }

  const change = (next: Settings) => {
    setDraft(next);
    setResult(null);
  };
  const set = (patch: Partial<Settings>) => change({ ...draft, ...patch });
  const keyOptional = KEY_OPTIONAL_PROVIDERS.has(draft.provider);
  const withKey = providersWithKey(base);
  const keyUrl = PROVIDER_KEY_URLS[draft.provider];

  async function save(): Promise<boolean> {
    const fail = (error: string) => {
      setResult({ error });
      return false;
    };
    try {
      if (draft.provider === 'custom') {
        const check = checkCustomBaseUrl(draft.customBaseUrl);
        if (!check.ok) return fail(check.error);
        // Servers that are not on this machine need the user's OK for their host (asked during this click).
        if (check.needsPermission && !(await browser.permissions.request({ origins: [check.origin] }))) {
          return fail(`ApplyMind needs permission to reach ${check.origin.replace('/*', '')} to use this server.`);
        }
      }
      const next = await saveSettings({
        ...pick(draft),
        model: draft.model.trim(),
        fallbackModel: draft.fallbackModel?.trim() || undefined,
        apiKey: draft.apiKey.trim(),
        customBaseUrl: draft.customBaseUrl?.trim() || DEFAULT_CUSTOM_BASE_URL,
      });
      setDraft(next);
      setBase(next);
      setResult({ saved: true });
      return true;
    } catch (e) {
      return fail(`Could not save: ${(e as Error).message}`);
    }
  }

  async function test() {
    setBusy(true);
    setResult(null);
    try {
      if (await save()) setResult(await sendMessage('testConnection'));
    } catch (e) {
      setResult({ ok: false, error: `The extension background did not answer: ${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  }

  useLeaveGuard(dirty ? { what: 'You have not saved your AI settings', blocks: (to) => to.route !== 'settings' || (to.itemId ?? 'ai') !== 'ai', save } : null);
  const tested = !!result && 'ok' in result && result.ok;

  return (
    <>
      <SectionHead title="AI">
        Optional. With a key of your own, unknown questions are sorted, written answers drafted and resume bullets reworded. Your name, contact details and links are never sent.
      </SectionHead>
      <ol className="divide-y border-y">
        <Step n={1} title="Choose a provider" done>
          <Field label="Provider" hint={NOTES[draft.provider]} className="max-w-sm">
            <Select value={draft.provider} onChange={(e) => change(switchProvider(draft, e.target.value as ProviderId))}>
              {(Object.keys(PROVIDER_LABELS) as ProviderId[]).map((p) => (
                <option key={p} value={p}>
                  {PROVIDER_LABELS[p]}
                  {withKey.has(p) ? ' (key saved)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          {draft.provider === 'openrouter' ? (
            <Switch checked={draft.zdrOnly} onChange={(e) => set({ zdrOnly: e.target.checked })} label="Only use providers that do not store what you send or train on it (recommended)" />
          ) : null}
        </Step>

        <Step n={2} title={keyOptional ? 'Enter the address and model' : 'Paste your key and pick a model'} done={aiReady(draft)}>
          {draft.provider === 'custom' ? (
            <Field label="Address" hint="Ollama: http://localhost:11434/v1. LM Studio: http://localhost:1234/v1. For a server that is not on this computer, Chrome asks you once.">
              <Input value={draft.customBaseUrl ?? DEFAULT_CUSTOM_BASE_URL} onChange={(e) => set({ customBaseUrl: e.target.value })} placeholder={DEFAULT_CUSTOM_BASE_URL} spellCheck={false} />
            </Field>
          ) : null}
          <Field
            label={keyOptional ? 'API key (optional)' : 'API key'}
            hint={
              <>
                {keyUrl ? (
                  <a href={keyUrl} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
                    Get a key from {PROVIDER_LABELS[draft.provider]}
                  </a>
                ) : null}
                {keyUrl ? '. ' : ''}
                Kept in this browser only, one for each provider. It is not encrypted, so software on this computer could read it. Set a spending limit at your provider.
              </>
            }
          >
            <KeyInput value={draft.apiKey} shown={showKey} onShow={setShowKey} onChange={(apiKey) => set({ apiKey })} placeholder={keyOptional ? 'leave empty if your server needs no key' : 'paste your key'} />
          </Field>
          <Field label="Model" hint={`${PROVIDER_MODEL_HINTS[draft.provider].replace(/^e\.g\. /, 'For example ')}. A fast, cheap one works best. Avoid preview models.`}>
            <Input value={draft.model} onChange={(e) => set({ model: e.target.value })} placeholder="model id" spellCheck={false} />
          </Field>
          <details open={!!base.fallbackModel}>
            <summary className="w-fit cursor-pointer text-sm text-primary">When the model is busy</summary>
            <Field label="Fallback models" className="mt-3" hint="Tried in order when the model above is busy or slow to start. Same provider and key, separated by commas.">
              <Input value={draft.fallbackModel ?? ''} onChange={(e) => set({ fallbackModel: e.target.value })} placeholder="another model id" spellCheck={false} />
            </Field>
          </details>
        </Step>

        <Step n={3} title="Test it" done={tested}>
          <p className="text-sm text-muted-foreground">Saves what you entered and sends one tiny request.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void test()} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <PlugZap />} Test connection
            </Button>
            <Button variant="outline" onClick={() => void save()} disabled={busy}>
              Save
            </Button>
            <span role="status" className="text-sm text-muted-foreground">
              {result && 'saved' in result ? 'Saved.' : dirty ? 'Not saved yet' : ''}
            </span>
          </div>
          {result && 'error' in result ? <Alert variant="error">{result.error}</Alert> : null}
          {result && 'ok' in result && result.ok ? (
            <Alert variant="success">
              Connected. The model answered “{result.reply}” in {(result.durationMs / 1000).toFixed(1)} s.
            </Alert>
          ) : null}
        </Step>
      </ol>
      <p className="text-sm text-muted-foreground">
        Every request is listed in{' '}
        <a href="#/sent" className="text-primary underline underline-offset-2">
          What was sent
        </a>
        , word for word.
      </p>
    </>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-4 py-5" aria-label={`Step ${n}: ${title}`}>
      <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium', done ? 'border-filled text-filled' : 'border-input')}>
        {done ? <Check aria-label="Done" className="size-3.5" /> : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <h3 className="font-medium leading-6">{title}</h3>
        {children}
      </div>
    </li>
  );
}

function KeyInput({ shown, onShow, onChange, ...props }: { value: string; shown: boolean; onShow: (on: boolean) => void; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="flex gap-2">
      <Input {...props} type={shown ? 'text' : 'password'} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false} />
      <Button variant="outline" size="icon" onClick={() => onShow(!shown)} aria-label={shown ? 'Hide key' : 'Show key'}>
        {shown ? <EyeOff /> : <Eye />}
      </Button>
    </div>
  );
}
