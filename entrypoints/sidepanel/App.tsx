// Side panel (section 8.7): Fill, Revert all, Save answers, per-site disable, staged status, and a per-field
// review list with accept / edit / clear, the pinned JD with its match score, and resume tailoring.
import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { Ban, Check, CheckCircle2, ClipboardCheck, LayoutDashboard, Loader2, Pencil, Pin, RotateCcw, Save, Wand2, X } from 'lucide-react';
import { FormStrip } from '@/components/FormStrip';
import { FILL_STATUS_LABEL, StatusMark } from '@/components/StatusMark';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/card';
import { Textarea } from '@/components/ui/form';
import { Wordmark } from '@/components/Wordmark';
import { useLiveQuery } from 'dexie-react-hooks';
import { findDuplicate } from '@/lib/applications';
import { db } from '@/lib/db';
import { fieldTypeLabel, statusLabel } from '@/lib/labels';
import { summarizeCounts as summary, type FillStatus } from '@/lib/matcher';
import { fillStateKey, revertMessage, sendMessage, stageKey, type PinResult, type EditAction, type FillReportItem, type TabFillState } from '@/lib/messages';
import { getSettings, saveSettings } from '@/lib/settings';
import { JdCard } from './JdCard';
import { TailorCard } from './TailorCard';
import { siteKey } from '@/lib/sites';
import { cn } from '@/lib/utils';

const ORDER: FillStatus[] = ['needs_you', 'suggested', 'filled', 'skipped'];
const EDITABLE_KINDS = /^(text|textarea|email|tel|number|date|select)$/;

export default function App() {
  const [tab, setTab] = useState<{ id: number; url: string } | null>(null);
  const [state, setState] = useState<TabFillState | null>(null);
  const [stage, setStage] = useState<string>('Idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [siteDisabled, setSiteDisabled] = useState(false);
  const [pinning, setPinning] = useState(false);

  const loadTab = useCallback(async () => {
    const [t] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (!t?.id) return;
    setTab({ id: t.id, url: t.url ?? '' });
    const key = fillStateKey(t.id);
    const stored = (await browser.storage.session.get(key))[key] as TabFillState | undefined;
    setState(stored ?? null);
    setStage(stored ? `Done: ${summary(stored.counts)}` : 'Idle');
    setError(null);
    const s = await getSettings();
    setSiteDisabled((s.disabledFields[siteKey(t.url ?? '')] ?? []).includes('*'));
  }, []);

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

  // Staged status written by background while it works (section 8.7).
  useEffect(() => {
    if (!tab) return;
    const key = stageKey(tab.id);
    const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'session') return;
      // Fills started elsewhere (popup, shortcut, the Assist chip) show up here too.
      const filled = changes[fillStateKey(tab.id)]?.newValue as TabFillState | undefined;
      if (filled && !busy) {
        setState(filled);
        setStage(`Done: ${summary(filled.counts)}`);
      }
      if (!(key in changes)) return;
      const v = changes[key]?.newValue;
      if (typeof v === 'string' && busy) setStage(v);
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, [tab, busy]);

  async function fill() {
    if (!tab || busy) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    setStage('Scanning the form…');
    try {
      const res = await sendMessage('fillTab', { tabId: tab.id });
      if (!res.ok) {
        setError(res.error);
        setStage('Stopped');
      } else {
        await loadTab();
        setStage(`Done: ${summary(res.counts)}`);
        if (res.aiNote) setInfo(res.aiNote);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revert() {
    if (!tab) return;
    const res = await sendMessage('revertTab', { tabId: tab.id });
    if (res.ok) {
      setState(null);
      setInfo(res.stuck.length ? revertMessage(res) : null);
      setStage(`Reverted ${res.reverted} fields`);
    } else setError(res.error);
  }

  async function save() {
    if (!tab) return;
    setError(null);
    const res = await sendMessage('saveAnswersTab', { tabId: tab.id });
    if (!res.ok) setError(res.error);
    else if (!res.created && !res.updated) setInfo('Nothing new to save. Answers are also saved when you submit.');
    else setInfo(`Saved ${res.created} new answer${res.created === 1 ? '' : 's'}, updated ${res.updated}.`);
  }

  async function pinJd() {
    if (!tab) return;
    setPinning(true);
    setError(null);
    const res = await sendMessage('pinJdTab', { tabId: tab.id });
    setPinning(false);
    onPinResult(res);
  }

  function onPinResult(res: PinResult) {
    if (!res.ok) setError(res.error);
    else if (!res.pinned.analysisError) setInfo('Job description pinned.');
  }

  async function markApplied() {
    if (!tab) return;
    setError(null);
    const res = await sendMessage('logApplicationTab', { tabId: tab.id });
    if (!res.ok) setError(res.error);
    else setInfo(`Logged in the Tracker: ${[res.role, res.company].filter(Boolean).join(' at ') || 'company and role not found, add them there'}.`);
  }

  async function edit(item: FillReportItem, action: EditAction, value?: string) {
    if (!tab) return;
    const res = await sendMessage('editField', { tabId: tab.id, fieldId: item.fieldId, action, ...(value !== undefined ? { value } : {}) });
    if (!res.ok) setError(res.error);
    else await loadTab();
  }

  async function locate(fieldId: string) {
    if (!tab) return;
    const res = await sendMessage('locateField', { tabId: tab.id, fieldId });
    if (!res.ok) setError(res.error);
  }

  /** Written answers are left out: each of those should be read before it is accepted. */
  const acceptable = state?.items.filter((i) => i.status === 'suggested' && i.source !== 'ai' && (i.value?.length ?? 0) <= 80) ?? [];

  async function acceptAll() {
    if (!tab) return;
    for (const i of acceptable) {
      const res = await sendMessage('editField', { tabId: tab.id, fieldId: i.fieldId, action: 'accept' });
      if (!res.ok) return setError(res.error);
    }
  }

  async function toggleSite() {
    if (!tab) return;
    const key = siteKey(tab.url);
    const s = await getSettings();
    const current = new Set(s.disabledFields[key] ?? []);
    if (current.has('*')) current.delete('*');
    else current.add('*');
    await saveSettings({ disabledFields: { ...s.disabledFields, [key]: [...current] } });
    setSiteDisabled(current.has('*'));
  }

  // Section 8.7: same company + role in the last 60 days (not counting this form, if it was already logged).
  const duplicate = useLiveQuery(
    async () =>
      state?.company && state.role
        ? findDuplicate((await db.applications.toArray()).filter((a) => a.appliedOn < state.startedAt), state.company, state.role, Date.now())
        : undefined,
    [state?.company, state?.role, state?.startedAt],
  );

  const grouped = ORDER.map((status) => ({ status, items: state?.items.filter((i) => i.status === status) ?? [] })).filter(
    (g) => g.items.length,
  );

  return (
    <div className="flex min-h-screen flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <Wordmark />
        <Button variant="ghost" size="sm" onClick={() => void sendMessage('openDashboard')}>
          <LayoutDashboard /> Dashboard
        </Button>
      </header>

      <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm" role="status">
        {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <CheckCircle2 className="size-4 shrink-0 text-muted-foreground" />}
        <span>{stage}</span>
      </div>
      {error ? <Alert variant="error">{error}</Alert> : null}
      {info ? <Alert variant="info">{info}</Alert> : null}
      {siteDisabled ? <Alert variant="warning">ApplyMind is turned off on {tab ? siteKey(tab.url) : 'this site'}.</Alert> : null}
      {duplicate ? (
        <Alert variant="warning">
          You already applied for {duplicate.role} at {duplicate.company} on {new Date(duplicate.appliedOn).toLocaleDateString()} (status:{' '}
          {statusLabel(duplicate.status).toLowerCase()}). Check before applying again.
        </Alert>
      ) : null}
      {state?.company || state?.role ? (
        <p className="text-xs text-muted-foreground">
          Form for {[state.role, state.company].filter(Boolean).join(' at ')}
        </p>
      ) : null}

      {state?.items.length ? (
        <FormStrip fields={state.items.map((i) => ({ id: i.fieldId, label: i.label, status: i.status }))} onSelect={(id) => void locate(id)} />
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => void fill()} disabled={busy || siteDisabled}>
          {busy ? <Loader2 className="animate-spin" /> : <Wand2 />} Fill
        </Button>
        <Button variant="outline" onClick={() => void revert()} disabled={busy}>
          <RotateCcw /> Revert all
        </Button>
        <Button variant="outline" onClick={() => void save()} disabled={busy || !tab}>
          <Save /> Save answers
        </Button>
        <Button variant="outline" onClick={() => void pinJd()} disabled={busy || pinning || !tab}>
          {pinning ? <Loader2 className="animate-spin" /> : <Pin />} Pin JD
        </Button>
        <Button
          variant="outline"
          className="col-span-2"
          onClick={() => void markApplied()}
          disabled={busy || !tab}
          title="Submitting is logged by itself; use this if it did not show up in the Tracker"
        >
          <ClipboardCheck /> Mark as applied
        </Button>
        <Button variant="ghost" className="col-span-2" onClick={() => void toggleSite()} disabled={!tab}>
          <Ban /> {siteDisabled ? 'Enable on this site' : 'Disable on this site'}
        </Button>
      </div>

      <JdCard pinning={pinning} onPinResult={onPinResult} />
      <TailorCard />

      {grouped.map((g) => (
        <section key={g.status} className="flex flex-col gap-1.5">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <StatusMark status={g.status} /> {FILL_STATUS_LABEL[g.status]} <Badge>{g.items.length}</Badge>
            {g.status === 'suggested' && acceptable.length > 1 ? (
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void acceptAll()} title="Written AI answers are not included: read those one by one">
                <Check /> Accept {acceptable.length} short answers
              </Button>
            ) : null}
          </h2>
          <ul className="flex flex-col">
            {g.items.map((item) => (
              <FieldRow key={item.fieldId} item={item} onEdit={(a, v) => void edit(item, a, v)} onLocate={() => void locate(item.fieldId)} />
            ))}
          </ul>
        </section>
      ))}

      <p className="mt-auto text-xs text-muted-foreground">You always click Submit yourself.</p>
    </div>
  );
}

function sourceText(item: FillReportItem): string {
  const conf = item.confidence !== undefined ? ` ${item.confidence.toFixed(2)}` : '';
  return item.source === 'none' ? '' : `${item.source === 'ai' ? 'AI' : item.source}${conf}`;
}

function FieldRow({ item, onEdit, onLocate }: { item: FillReportItem; onEdit: (action: EditAction, value?: string) => void; onLocate: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.value ?? '');
  const hasValue = item.value !== undefined && item.value !== '';
  const canType = EDITABLE_KINDS.test(item.kind ?? 'text');

  return (
    <li className="border-t py-2 text-xs">
      <button type="button" className="text-left font-medium underline-offset-2 hover:underline" onClick={onLocate} title="Show on the page">
        {item.label || '(no label)'}
      </button>
      {editing ? (
        <div className="mt-1 flex flex-col gap-1">
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={draft.length > 80 ? 5 : 2} className="text-xs" />
          <div className="flex gap-1">
            <Button size="sm" onClick={() => { onEdit('set', draft); setEditing(false); }}>
              <Check /> Put in form
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : hasValue ? (
        <div className={cn('text-foreground', (item.value?.length ?? 0) > 80 ? 'whitespace-pre-wrap' : 'truncate')}>{item.value}</div>
      ) : null}
      <div className="text-muted-foreground">
        {[item.fieldType ? fieldTypeLabel(item.fieldType) : '', sourceText(item), item.note].filter(Boolean).join(' · ')}
      </div>
      {!editing && item.status !== 'skipped' ? (
        <div className="mt-1 flex gap-1">
          {item.status === 'suggested' ? (
            <Button size="sm" variant="outline" onClick={() => onEdit('accept')} title="Keep this value">
              <Check /> Accept
            </Button>
          ) : null}
          {canType ? (
            <Button size="sm" variant="ghost" onClick={() => { setDraft(item.value ?? ''); setEditing(true); }} title="Change the value">
              <Pencil /> Edit
            </Button>
          ) : null}
          {hasValue ? (
            <Button size="sm" variant="ghost" onClick={() => onEdit('clear')} title="Undo this field">
              <X /> Clear
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
