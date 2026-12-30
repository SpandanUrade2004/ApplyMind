// Settings (section 13.8): AI, Matching, Appearance, Sites and Data. All but AI apply as soon as they are changed.
import { useState, type ReactNode } from 'react';
import { SECTION_GRID, SectionHead, SectionNav } from '@/components/Sections';
import { Button } from '@/components/ui/button';
import { Loading } from '@/components/ui/feedback';
import { Field, Input, Segmented, Switch } from '@/components/ui/form';
import { APP_NAME, DEFAULT_THRESHOLDS } from '@/lib/constants';
import { aiReady, saveSettings, toggleSite } from '@/lib/settings';
import { SETTINGS_SECTIONS, type SettingsSectionId } from '@/lib/settingsSections';
import { siteFromInput } from '@/lib/sites';
import { applyTheme } from '@/lib/theme';
import type { Settings, Theme } from '@/lib/types';
import { useSettings } from '../useSettings';
import { AiSettings } from './AiSettings';
import { DataSettings } from './DataSettings';

const VIEWS: Record<SettingsSectionId, (p: { stored: Settings }) => ReactNode> = { ai: AiSettings, matching: Matching, appearance: Appearance, sites: Sites, data: DataSettings };

export function SettingsPage({ itemId }: { itemId?: string }) {
  const stored = useSettings();
  const section = SETTINGS_SECTIONS.find((s) => s.id === itemId)?.id ?? 'ai';
  if (!stored) return <Loading />;
  const View = VIEWS[section];
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <div className={SECTION_GRID}>
        <SectionNav
          label="Settings sections"
          current={section}
          items={SETTINGS_SECTIONS.map((s) => ({ id: s.id, label: s.label, href: `#/settings/${s.id}`, ...(s.id === 'ai' && !aiReady(stored) ? { aside: <span className="text-xs font-normal text-muted-foreground">Not set up</span> } : {}) }))}
        />
        <div className="flex min-w-0 flex-col gap-5">
          <View key={section} stored={stored} />
        </div>
      </div>
    </div>
  );
}

type ThresholdKey = 'autoFillThreshold' | 'suggestThreshold' | 'llmConfidenceThreshold';
const DEFAULTS: Record<ThresholdKey, number> = { autoFillThreshold: DEFAULT_THRESHOLDS.autoFill, suggestThreshold: DEFAULT_THRESHOLDS.suggest, llmConfidenceThreshold: DEFAULT_THRESHOLDS.llmConfidence };
const THRESHOLDS: Array<[ThresholdKey, string, string]> = [
  ['autoFillThreshold', 'Fill a saved answer', 'From this similarity on, it is filled in green.'],
  ['suggestThreshold', 'Suggest a saved answer', 'Less similar than that, but from here on: filled in yellow for you to check.'],
  ['llmConfidenceThreshold', 'Trust the AI', 'When it is less sure than this, the answer is left for you to check.'],
];

function Matching({ stored }: { stored: Settings }) {
  /** What is typed but cannot be used yet. */
  const [typed, setTyped] = useState<Partial<Record<ThresholdKey, string>>>({});
  const problemWith = (key: ThresholdKey, text: string): string | undefined => {
    const n = Number(text);
    if (text.trim() === '' || !(n >= 0 && n <= 1)) return 'Enter a number from 0 to 1.';
    if (key === 'suggestThreshold' && n > stored.autoFillThreshold) return `Keep this at or below ${stored.autoFillThreshold}.`;
    if (key === 'autoFillThreshold' && n < stored.suggestThreshold) return `Keep this at or above ${stored.suggestThreshold}.`;
    return undefined;
  };
  const change = (key: ThresholdKey, text: string) => {
    setTyped((t) => ({ ...t, [key]: text }));
    if (!problemWith(key, text)) void saveSettings({ [key]: Number(text) });
  };
  const isDefault = THRESHOLDS.every(([k]) => stored[k] === DEFAULTS[k]) && THRESHOLDS.every(([k]) => typed[k] === undefined || Number(typed[k]) === DEFAULTS[k]);
  return (
    <>
      <SectionHead title="Matching">How sure {APP_NAME} has to be, from 0 to 1. Lower fills more and is wrong more often.</SectionHead>
      <div className="grid gap-4 sm:grid-cols-3">
        {THRESHOLDS.map(([key, label, hint]) => {
          const text = typed[key] ?? String(stored[key]);
          return (
            <Field key={key} label={label} hint={hint} problem={problemWith(key, text)}>
              <Input
                type="number"
                min={0}
                max={1}
                step={0.01}
                value={text}
                onChange={(e) => change(key, e.target.value)}
                // A value that cannot be used is not kept: the stored one shows again.
                onBlur={() => setTyped((t) => ({ ...t, [key]: undefined }))}
              />
            </Field>
          );
        })}
      </div>
      <div>
        <Button
          size="sm"
          variant="outline"
          disabled={isDefault}
          onClick={() => {
            setTyped({});
            void saveSettings(DEFAULTS);
          }}
        >
          Use the recommended values
        </Button>
      </div>
      <div className="border-t pt-5">
        <Switch
          className="items-start"
          checked={stored.assistMode}
          onChange={(e) => void saveSettings({ assistMode: e.target.checked })}
          label={
            <>
              <span className="font-medium">Offer to fill new questions</span>
              <span className="block text-xs text-muted-foreground">After your first Fill on a form, a small button appears next to questions that show up later.</span>
            </>
          }
        />
      </div>
    </>
  );
}

const THEMES = [
  { value: 'system', label: 'Same as system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;

function Appearance({ stored }: { stored: Settings }) {
  // Shown as picked at once, not after it was stored.
  const [theme, setTheme] = useState(stored.theme);
  return (
    <>
      <SectionHead title="Appearance">For the dashboard, side panel and popup.</SectionHead>
      <Segmented<Theme>
        label="Theme"
        options={THEMES}
        value={theme}
        onChange={(next) => {
          setTheme(next);
          applyTheme(next);
          void saveSettings({ theme: next });
        }}
      />
    </>
  );
}

const WORKS_ON = 'Internshala, Google Forms, Greenhouse, Lever and Ashby';

function Sites({ stored }: { stored: Settings }) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string>();
  const off = Object.keys(stored.disabledFields).filter((s) => stored.disabledFields[s]!.includes('*')).sort();
  function add() {
    const site = siteFromInput(text);
    if (!site) return setProblem('Enter an address like jobs.example.com.');
    if (off.includes(site)) return setProblem(`${site} is off already.`);
    setText('');
    void toggleSite(site);
  }
  return (
    <>
      <SectionHead title="Sites">
        Made for {WORKS_ON}. On any other site it works too, once you click Fill. It never fills anything before you click.
      </SectionHead>
      <section aria-label="Turned off" className="flex flex-col gap-3">
        <h3 className="font-medium">Turned off on</h3>
        {off.length ? (
          <ul className="divide-y border-y">
            {off.map((site) => (
              <li key={site} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 break-words">{site}</span>
                <Button size="sm" variant="outline" aria-label={`Turn on for ${site}`} onClick={() => void toggleSite(site)}>
                  Turn on
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="border-y py-3 text-muted-foreground">No sites. You can turn one off here, or in the side panel while you are on it.</p>
        )}
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Field label="Turn off on a site" problem={problem} className="w-full max-w-sm">
            <Input
              value={text}
              placeholder="jobs.example.com"
              onChange={(e) => {
                setText(e.target.value);
                setProblem(undefined);
              }}
            />
          </Field>
          <Button type="submit" variant="outline" className={problem ? 'mb-5.5' : ''}>
            Turn off
          </Button>
        </form>
      </section>
    </>
  );
}
