// Side panel (section 8.7): the Fill, Job and Resume tabs, one menu, and the messages that belong to all of them.
import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { useLiveQuery } from 'dexie-react-hooks';
import { Ban, ClipboardCheck, LayoutDashboard, MoreVertical, RotateCcw, Save, Wand2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/card';
import { Menu } from '@/components/ui/popover';
import { Tabs } from '@/components/ui/tabs';
import { Wordmark } from '@/components/Wordmark';
import { findDuplicate } from '@/lib/applications';
import { KEY_OPTIONAL_PROVIDERS } from '@/lib/constants';
import { db, getProfile } from '@/lib/db';
import { statusLabel } from '@/lib/labels';
import { summarizeCounts } from '@/lib/matcher';
import { fillStateKey, progressKey, revertMessage, sendMessage, stageKey, type EditResult, type PinResult, type ProgressMark, type TabFillState } from '@/lib/messages';
import { getSettings, saveSettings } from '@/lib/settings';
import { siteKey } from '@/lib/sites';
import type { Settings } from '@/lib/types';
import { FillTab, type ReviewState } from './FillTab';
import { JobTab } from './JobTab';
import { ResumeTab } from './ResumeTab';
import type { FieldActions } from './Review';

type TabId = 'fill' | 'job' | 'resume';
type Notice = { kind: 'error' | 'info'; text: string };

const aiReady = (s: Settings) => !!s.model.trim() && (!!s.apiKey.trim() || KEY_OPTIONAL_PROVIDERS.has(s.provider));

export default function App() {
  const [view, setView] = useState<TabId>('fill');
  /** The Resume tab brings the PDF code with it, so nothing of it is mounted before it is opened. */
  const [resumeOpened, setResumeOpened] = useState(false);
  const [tab, setTab] = useState<{ id: number; url: string } | null>(null);
  const [state, setState] = useState<TabFillState | null>(null);
  const [marks, setMarks] = useState<ProgressMark[]>([]);
  const [stage, setStage] = useState('');
  const [busy, setBusy] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [review, setReview] = useState<ReviewState | null>(null);
  const profile = useLiveQuery(async () => (await getProfile()) ?? null, []);

  const site = siteKey(tab?.url ?? '');
  const siteOff = !!settings && (settings.disabledFields[site] ?? []).includes('*');
  const fail = (text: string) => setNotice({ kind: 'error', text });
  const tell = (text: string) => setNotice({ kind: 'info', text });

  const loadTab = useCallback(async () => {
    const [t] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (!t?.id) return;
    const next = { id: t.id, url: t.url ?? '' };
    const key = fillStateKey(next.id);
    setState(((await browser.storage.session.get(key))[key] as TabFillState | undefined) ?? null);
    setTab((old) => (old?.id === next.id && old.url === next.url ? old : next));
  }, []);

  // Another page or tab: the messages and the review belong to the one before.
  useEffect(() => {
    setNotice(null);
    setReview(null);
  }, [tab?.id, tab?.url]);

  useEffect(() => {
    void loadTab();
    const onActivated = () => void loadTab();
    const onUpdated = (_id: number, i: { status?: string }) => {
      if (i.status === 'complete') void loadTab();
    };
    browser.tabs.onActivated.addListener(onActivated);
    browser.tabs.onUpdated.addListener(onUpdated);
    return () => {
      browser.tabs.onActivated.removeListener(onActivated);
      browser.tabs.onUpdated.removeListener(onUpdated);
    };
  }, [loadTab]);

  useEffect(() => {
    const load = () => void getSettings().then(setSettings);
    load();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && 'settings' in changes) load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, []);

  // Written by background: results (also of fills started from the popup, the shortcut or the Assist chip), and the
  // current step and marks of a fill that is running.
  useEffect(() => {
    if (!tab) return;
    const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'session') return;
      const filled = changes[fillStateKey(tab.id)];
      if (filled) setState((filled.newValue as TabFillState | undefined) ?? null);
      const step = changes[stageKey(tab.id)]?.newValue;
      if (typeof step === 'string') setStage(step);
      const strip = changes[progressKey(tab.id)]?.newValue;
      if (Array.isArray(strip)) setMarks(strip as ProgressMark[]);
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, [tab]);

  async function fill() {
    if (!tab || busy) return;
    setBusy(true);
    setNotice(null);
    setReview(null);
    setMarks([]);
    setStage('Scanning the form…');
    try {
      const res = await sendMessage('fillTab', { tabId: tab.id });
      await loadTab();
      if (res.ok) setStage(`Done: ${summarizeCounts(res.counts)}`);
      else {
        setStage('');
        fail(res.error);
      }
    } catch (e) {
      setStage('');
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revert() {
    if (!tab) return;
    const res = await sendMessage('revertTab', { tabId: tab.id });
    if (!res.ok) return fail(res.error);
    setState(null);
    setReview(null);
    tell(revertMessage(res));
  }

  async function save() {
    if (!tab) return;
    const res = await sendMessage('saveAnswersTab', { tabId: tab.id });
    if (!res.ok) fail(res.error);
    else if (!res.created && !res.updated) tell('Nothing new to save. Answers are also saved when you submit.');
    else tell(`Saved ${res.created} new answer${res.created === 1 ? '' : 's'}, updated ${res.updated}.`);
  }

  async function markApplied() {
    if (!tab) return;
    const res = await sendMessage('logApplicationTab', { tabId: tab.id });
    if (!res.ok) fail(res.error);
    else tell(`Logged in the Tracker: ${[res.role, res.company].filter(Boolean).join(' at ') || 'company and role not found, add them there'}.`);
  }

  async function pinJd() {
    if (!tab) return;
    setPinning(true);
    setNotice(null);
    onPinResult(await sendMessage('pinJdTab', { tabId: tab.id }));
    setPinning(false);
  }

  function onPinResult(res: PinResult) {
    if (!res.ok) fail(res.error);
    else if (!res.pinned.analysisError) tell('Job description pinned.');
  }

  async function toggleSite() {
    const s = await getSettings();
    const current = new Set(s.disabledFields[site] ?? []);
    if (!current.delete('*')) current.add('*');
    await saveSettings({ disabledFields: { ...s.disabledFields, [site]: [...current] } });
  }

  const openDashboard = (page = '') => void browser.tabs.create({ url: `${browser.runtime.getURL('/dashboard.html')}${page ? `#/${page}` : ''}` });

  const NO_TAB: EditResult = { ok: false, error: 'Open the job page again first.' };
  const failed = (e: unknown): EditResult => ({ ok: false, error: e instanceof Error ? e.message : String(e) });
  const actions: FieldActions = {
    edit: async (item, action, value) =>
      tab ? sendMessage('editField', { tabId: tab.id, fieldId: item.fieldId, action, ...(value !== undefined ? { value } : {}) }).catch(failed) : NO_TAB,
    redraft: async (item, change) => (tab ? sendMessage('redraftField', { tabId: tab.id, fieldId: item.fieldId, change }).catch(failed) : NO_TAB),
    show: async (fieldId) => {
      if (!tab) return undefined;
      // In a review the panel keeps the keyboard; a click on a mark or a name goes to the box itself.
      const res = await sendMessage('locateField', { tabId: tab.id, fieldId, focus: !review }).catch(failed);
      if (res.ok) return res.value;
      if (!review) fail(res.error);
      return undefined;
    },
  };

  // Same company and role in the last 60 days (not counting this form, if it was already logged).
  const duplicate = useLiveQuery(
    async () =>
      state?.company && state.role
        ? findDuplicate((await db.applications.toArray()).filter((a) => a.appliedOn < state.startedAt), state.company, state.role, Date.now())
        : undefined,
    [state?.company, state?.role, state?.startedAt],
  );

  function open(id: TabId) {
    if (id === 'resume') setResumeOpened(true);
    setView(id);
  }

  const fillable = /^https?:/.test(tab?.url ?? '');
  const ready = tab !== null && settings !== null && profile !== undefined;

  return (
    <div className="flex min-h-screen flex-col gap-3 p-4">
      <header className="flex items-center justify-between">
        <Wordmark />
        <Menu
          label="More actions"
          items={[
            { label: 'Fill again', hint: 'Boxes that already hold a value are left alone', icon: <Wand2 />, onSelect: () => void fill(), disabled: busy || siteOff || !fillable },
            { label: 'Revert all', hint: 'Puts every field back as it was', icon: <RotateCcw />, onSelect: () => void revert(), disabled: busy || !fillable },
            { label: 'Save answers', hint: 'Also done when you submit', icon: <Save />, onSelect: () => void save(), disabled: busy || !fillable },
            { label: 'Mark as applied', hint: 'Only if submitting did not add it to the Tracker', icon: <ClipboardCheck />, onSelect: () => void markApplied(), disabled: busy || !fillable },
            { label: siteOff ? 'Turn on for this site' : 'Turn off on this site', icon: <Ban />, onSelect: () => void toggleSite(), disabled: busy || !fillable },
            { label: 'Dashboard', icon: <LayoutDashboard />, onSelect: () => openDashboard() },
          ]}
        >
          <MoreVertical />
        </Menu>
      </header>

      {notice ? (
        <Alert variant={notice.kind} className="flex items-start justify-between gap-2 px-3 py-2">
          <span className="min-w-0 break-words">{notice.text}</span>
          <Button size="icon" variant="ghost" className="-my-1 -mr-1 size-7 shrink-0" aria-label="Hide message" onClick={() => setNotice(null)}>
            <X />
          </Button>
        </Alert>
      ) : null}
      {duplicate ? (
        <Alert variant="warning">
          You already applied for {duplicate.role} at {duplicate.company} on {new Date(duplicate.appliedOn).toLocaleDateString()} (status:{' '}
          {statusLabel(duplicate.status).toLowerCase()}). Check before applying again.
        </Alert>
      ) : null}

      <Tabs
        label="Side panel"
        value={view}
        onChange={open}
        className="flex-1 [&>[role=tabpanel]]:pt-4"
        items={[
          {
            id: 'fill',
            label: 'Fill',
            content: ready ? (
              <FillTab
                active={view === 'fill'}
                state={state}
                busy={busy}
                stage={stage}
                marks={marks}
                hasProfile={profile !== null}
                aiReady={aiReady(settings)}
                siteOff={siteOff ? site : null}
                fillable={fillable}
                review={review}
                onReview={setReview}
                onFill={() => void fill()}
                onTurnOn={() => void toggleSite()}
                onOpenDashboard={openDashboard}
                onProblem={fail}
                {...actions}
              />
            ) : null,
          },
          { id: 'job', label: 'Job', content: <JobTab canPin={fillable} pinning={pinning} onPin={() => void pinJd()} onPinResult={onPinResult} /> },
          { id: 'resume', label: 'Resume', content: resumeOpened ? <ResumeTab active={view === 'resume'} onOpenJob={() => open('job')} /> : null },
        ]}
      />

      <p className="text-xs text-muted-foreground">You always click Submit yourself.</p>
    </div>
  );
}
