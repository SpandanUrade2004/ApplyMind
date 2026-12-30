// Content script (all frames). Scans, asks background for decisions, fills, highlights, reverts, and
// tracks edits so answers can be saved. Background calls window.__applymind.* via scripting.executeScript.
// It never submits a form or clicks a submit button (rule 1).
// Never import React, pdfjs-dist or @react-pdf/renderer here (rule 10).
import { AssistWatcher } from '@/lib/assist';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { TARGET_SITE_MATCHES } from '@/lib/constants';
import { debug } from '@/lib/debug';
import { Filler } from '@/lib/filler';
import {
  sendMessage,
  type ContentApi,
  type EditAction,
  type EditResult,
  type FillReportItem,
  type FlushTrigger,
  type FrameFillResult,
  type PageReport,
  type ProgressMark,
} from '@/lib/messages';
import { createJdReader, type PageJd } from '@/lib/jd';
import { readJobInfo } from '@/lib/jobInfo';
import { sourceLabel } from '@/lib/labels';
import type { FillDecision } from '@/lib/matcher';
import { isApplyButton } from '@/lib/metrics';
import { currentValueOf, loadComboOptions, scan, type FieldHandle } from '@/lib/scanner';
import { pickAdapter } from '@/lib/sites';
import { EditTracker } from '@/lib/tracker';
import type { ScannedField } from '@/lib/types';
import { newId } from '@/lib/utils';

declare global {
  interface Window {
    __applymind?: ContentApi;
  }
}

const filler = new Filler();
const tracker = new EditTracker();
let handles = new Map<string, FieldHandle>();
let scannedForEdits = false;

/** Identifies this page load, so metrics of multi-page forms and iframes add up without double counting. */
const pageId = newId();

/** The JD of the job on the page now (it is a full-page scan, so it is only repeated when the job changes). */
const currentJd = createJdReader();
/** `fresh`: Fill and Pin JD read the page again; saving metrics may use the last reading. */
const pageJd = (fresh = false): PageJd | undefined => currentJd(document, location.href, pickAdapter(location.href), fresh);

function pageReport(): PageReport {
  const jd = pageJd()?.text;
  return { pageId, metrics: tracker.metrics(), marks: tracker.marks(), job: readJobInfo(document, pickAdapter(location.href)), ...(jd ? { jd } : {}) };
}

function tooltipFor(item: FillReportItem): string {
  return [item.status === 'needs_you' ? '' : sourceLabel(item), item.note].filter(Boolean).join(' · ');
}

/** Each field's last decision, so an unchanged one is not applied again (a city search can take seconds). */
const lastDecision = new Map<string, string>();
const signature = (d: FillDecision) => JSON.stringify([d.status, d.value, d.note, d.source]);

/** The strip in the side panel follows along, at most every 60 ms. */
let marks: ProgressMark[] = [];
let lastSent = 0;
function progress(id: string | undefined, status: ProgressMark['status'], now = false): void {
  marks = marks.map((m) => (m.id === id ? { ...m, status } : m));
  if (!now && Date.now() - lastSent < 60) return;
  lastSent = Date.now();
  void sendMessage('fillProgress', { marks }).catch(() => undefined);
}

const PICKED = 'Picked from the site’s suggestions — check it';

async function apply(decisions: FillDecision[], byId: Map<string, ScannedField>, frame: string): Promise<FillReportItem[]> {
  const items: FillReportItem[] = [];
  tracker.suppress = true;
  try {
    for (const d of decisions) {
      const h = handles.get(d.fieldId);
      if (!h) continue;
      lastDecision.set(d.fieldId, signature(d));
      const f = byId.get(d.fieldId);
      const { wanted, ...plainDecision } = d;
      let item: FillReportItem = { ...plainDecision, frame, kind: f?.kind, ...(f?.options ? { options: f.options } : {}), ...(f?.maxLength ? { maxLength: f.maxLength } : {}) };
      if ((d.status === 'filled' || d.status === 'suggested') && d.value !== undefined) {
        const applied = await filler.setValue(h, d.value, d.fieldType);
        // The site's suggestion may be another place of the same name: ask for a look.
        if (applied.picked && applied.sure) item = { ...item, value: applied.picked };
        else if (applied.picked && applied.picked !== d.value) item = { ...item, status: 'suggested', value: applied.picked, note: PICKED };
        else if (applied.picked && h.soft) item = { ...item, status: 'suggested', note: 'Typed in, but not picked from the site’s list — check it' };
        if (!applied.ok) item = { ...item, status: 'needs_you', source: 'none', note: applied.error ?? 'Could not fill this field' };
      }
      if (wanted !== undefined && h.combo) {
        const found = await filler.setValue(h, wanted.value, d.fieldType);
        const check = found.picked && !found.sure ? PICKED : wanted.check;
        if (found.ok) item = { ...item, status: check ? 'suggested' : 'filled', source: 'profile', value: found.picked ?? wanted.value, note: check ?? 'From your profile' };
        else item = { ...item, note: found.error ?? item.note };
      }
      filler.highlight(h, item.status, tooltipFor(item));
      items.push(item);
      progress(d.fieldId, item.status);
    }
    progress(undefined, 'waiting', true);
  } finally {
    tracker.suppress = false;
  }
  return items;
}

/** Assist mode: offers to fill fields that appear after a Fill (section 8.6). */
const assist = new AssistWatcher({
  scan: () => scan(document, pickAdapter(location.href)),
  onNew: (fields, found) => {
    for (const [id, h] of found) handles.set(id, h);
    tracker.register(fields, found);
  },
  fill: async (ids) => {
    const result = await runFill(ids);
    if (result.ok) await sendMessage('assistFilled', { result }).catch(() => undefined);
  },
});

async function watchForMore(afterFill: boolean): Promise<void> {
  const res = await sendMessage('assistStatus', { url: location.href, afterFill }).catch(() => undefined);
  if (res?.ok && res.active) assist.start();
  else assist.stop();
}

/** One fill at a time per frame, from the side panel or the Assist chip. */
let running: Promise<unknown> = Promise.resolve();
function runFill(only?: ReadonlySet<string>): Promise<FrameFillResult> {
  const work = async (): Promise<FrameFillResult> => {
    assist.pause();
    let done: string[] = [];
    try {
      const result = await fill(only);
      if (result.ok) done = result.items.map((i) => i.fieldId);
      return result;
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    } finally {
      assist.resume(done);
    }
  };
  const next = running.then(work, work);
  running = next;
  return next;
}

async function fill(only?: ReadonlySet<string>): Promise<FrameFillResult> {
  const url = location.href;
  const all = scan(document, pickAdapter(url));
  const scanned = only ? { handles: all.handles, fields: all.fields.filter((f) => only.has(f.fieldId)) } : all;
  if (only) for (const [id, h] of all.handles) handles.set(id, h);
  else handles = all.handles;
  const { fields } = scanned;
  if (!fields.length) return { ok: true, url, items: [], page: pageReport() };
  marks = fields.map((f) => ({ id: f.fieldId, label: f.label, status: 'waiting' }));
  progress(undefined, 'waiting', true);
  const frame = window === window.top ? 'top' : location.host;
  const byId = new Map(fields.map((f) => [f.fieldId, f]));
  const order = new Map(fields.map((f, i) => [f.fieldId, i]));
  const inOrder = <T extends { fieldId: string }>(list: T[]) => [...list].sort((a, b) => order.get(a.fieldId)! - order.get(b.fieldId)!);
  const jd = pageJd(true)?.text;
  const extra = { url, job: readJobInfo(document, pickAdapter(url)), ...(jd ? { jd } : {}) };
  const failed = (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) });

  // Step 1: what rules know. Plain boxes first, so the page fills at once; boxes that open a list have to be opened
  // one by one to see their options, so they come after.
  const isList = (f: ScannedField) => handles.get(f.fieldId)?.combo !== undefined;
  const [plain, lists] = [fields.filter((f) => !isList(f)), fields.filter(isList)];
  let decided: FillDecision[] = [];
  let items: FillReportItem[] = [];
  if (plain.length) {
    const rules = await sendMessage('matchFields', { fields: plain, ...extra });
    if (!rules?.ok) return rules ?? { ok: false, error: 'ApplyMind background did not answer — try again.' };
    decided = rules.decisions;
    items = await apply(decided, byId, frame);
    tracker.register(plain, handles, items);
  }
  if (lists.length) {
    tracker.suppress = true;
    try {
      await loadComboOptions({ fields: lists, handles });
    } finally {
      tracker.suppress = false;
    }
    const rules = await sendMessage('matchFields', { fields: lists, ...extra });
    if (!rules?.ok) return rules ?? { ok: false, error: 'ApplyMind background did not answer — try again.' };
    decided = inOrder([...decided, ...rules.decisions]);
  }

  // Steps 2–4 run in background while the lists are picked on the page: the answer bank, then one AI call for what is left.
  const open = (ds: FillDecision[]) => ds.some((d) => d.status === 'needs_you');
  const bankStep = open(decided) ? sendMessage('matchBank', { fields, decisions: decided, url }).catch(failed) : undefined;
  const aiStep = bankStep?.then((b) =>
    b?.ok && !open(b.decisions) ? undefined : sendMessage('matchRest', { fields, decisions: b?.ok ? b.decisions : decided, ...extra, ...(b?.ok ? { bankJob: b.bankJob } : {}) }).catch(failed),
  );

  // Search boxes wait for the site's suggestions, so nothing else waits for them.
  const wanted = new Set(decided.flatMap((d) => (d.wanted === undefined ? [] : [d.fieldId])));
  const searches = new Set(lists.filter((f) => handles.get(f.fieldId)?.combo === 'typeahead' || wanted.has(f.fieldId)).map((f) => f.fieldId));
  const listIds = new Set(lists.map((f) => f.fieldId));
  items = [...items, ...(await apply(decided.filter((d) => listIds.has(d.fieldId) && !searches.has(d.fieldId)), byId, frame))];
  const bank = await bankStep;
  if (bank?.ok) {
    items = await applyChanged(items, bank.decisions.filter((d) => !searches.has(d.fieldId)), byId, frame);
    decided = bank.decisions;
  }
  items = inOrder([...items, ...(await apply(decided.filter((d) => searches.has(d.fieldId)), byId, frame))]);
  if (lists.length) await refillEmptied(items, plain);
  tracker.register(fields, handles, items);

  const ai = await aiStep;
  if (!aiStep || (!ai && bank?.ok)) return { ok: true, url, items, page: pageReport(), ...(bank?.ok && bank.aiNote ? { aiNote: bank.aiNote } : {}) };
  if (!ai?.ok) return { ok: true, url, items, page: pageReport(), aiNote: ai?.error ?? 'The answer bank / AI step did not answer — unknown questions were left for you.' };
  items = await applyChanged(items, ai.decisions, byId, frame);
  tracker.register(fields, handles, items);
  let context = { company: ai.company, role: ai.role, aiNote: ai.aiNote };

  // Drafts arrive one question at a time; classification is already on the page.
  if (ai.draftsJob) {
    let seen = 0;
    for (;;) {
      const drafts = await sendMessage('collectDrafts', { jobId: ai.draftsJob, seen }).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : String(e),
      }));
      if (!drafts?.ok) {
        const error = drafts?.error ?? 'The drafts request did not answer.';
        items = items.map((i) => (i.note === 'Drafting an answer…' ? { ...i, note: 'Open question — write this yourself' } : i));
        for (const i of items) if (i.note === 'Open question — write this yourself') {
          const h = handles.get(i.fieldId);
          if (h) filler.highlight(h, i.status, tooltipFor(i));
        }
        context = { ...context, aiNote: [context.aiNote, error].filter(Boolean).join(' ') };
        break;
      }
      items = await applyChanged(items, drafts.decisions, byId, frame);
      tracker.register(fields, handles, items);
      context = { company: drafts.company ?? context.company, role: drafts.role ?? context.role, aiNote: drafts.aiNote };
      if (drafts.done) break;
      seen = drafts.settled;
    }
  }
  return { ok: true, url, items, page: pageReport(), ...context };
}

/** Some sites empty other boxes when a list is picked (a new country clears the phone number): put those values back once. */
async function refillEmptied(items: FillReportItem[], plain: ScannedField[]): Promise<void> {
  const ids = new Set(plain.map((f) => f.fieldId));
  tracker.suppress = true;
  try {
    for (const i of items) {
      const h = handles.get(i.fieldId);
      if (h && ids.has(i.fieldId) && i.value && (i.status === 'filled' || i.status === 'suggested') && !currentValueOf(h).trim()) await filler.setValue(h, i.value);
    }
  } finally {
    tracker.suppress = false;
  }
}

/** Applies only decisions that differ from what is on the page. A field the user has typed into meanwhile is left alone. */
async function applyChanged(
  items: FillReportItem[],
  next: FillDecision[],
  byId: Map<string, ScannedField>,
  frame: string,
): Promise<FillReportItem[]> {
  const current = new Map(items.map((i) => [i.fieldId, i]));
  const changed = next.filter((d) => {
    const b = current.get(d.fieldId);
    if (b && d.status === 'needs_you' && (b.status === 'filled' || b.status === 'suggested')) return false; // found on the page meanwhile
    if (b && lastDecision.get(d.fieldId) !== signature(d)) {
      const h = handles.get(d.fieldId);
      return !(h && b.value === undefined && currentValueOf(h).trim() !== '');
    }
    return !b;
  });
  const updated = new Map((await apply(changed, byId, frame)).map((i) => [i.fieldId, i]));
  return items.map((i) => updated.get(i.fieldId) ?? i);
}

async function edit(fieldId: string, action: EditAction, value?: string, was?: string): Promise<EditResult> {
  const h = handles.get(fieldId);
  if (!h) return { ok: false, error: 'Field not in this frame', missing: true };
  if (action === 'accept') {
    filler.highlight(h, 'filled', 'Accepted by you');
  } else if (action === 'clear') {
    tracker.suppress = true;
    try {
      const reverted = await filler.revertOne(fieldId);
      if (!reverted && (h.el instanceof HTMLInputElement || h.el instanceof HTMLTextAreaElement)) await filler.setValue(h, '');
    } finally {
      tracker.suppress = false;
    }
    filler.highlight(h, 'needs_you', 'Cleared by you');
  } else if (action === 'redraft') {
    if (was !== undefined && currentValueOf(h).trim() !== was.trim()) return { ok: false, error: 'You changed this answer meanwhile, so the new draft was not used.' };
    tracker.suppress = true;
    try {
      const res = await filler.setValue(h, value ?? '');
      if (!res.ok) return { ok: false, error: res.error ?? 'Could not set this value' };
    } finally {
      tracker.suppress = false;
    }
    filler.highlight(h, 'suggested', 'AI draft — review before submitting');
    tracker.markRedrafted(fieldId);
    return { ok: true, value: currentValueOf(h) };
  } else {
    const res = await filler.setValue(h, value ?? '');
    if (!res.ok) return { ok: false, error: res.error ?? 'Could not set this value' };
    filler.highlight(h, 'filled', 'Edited by you');
  }
  tracker.markUserChoice(fieldId);
  return { ok: true, value: currentValueOf(h) };
}

function locate(fieldId: string, focus: boolean): { value: string } | null {
  const h = handles.get(fieldId);
  if (!h?.container.isConnected) return null;
  h.container.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  if (focus) (h.choices && !h.combo && h.kind !== 'select' ? h.choices[0]?.el : h.el)?.focus({ preventScroll: true });
  return { value: currentValueOf(h) };
}

function flush(trigger: FlushTrigger): void {
  if (!tracker.size) return;
  const entries = tracker.snapshot();
  // A submit or page change counts for the application log even when every answer was saved before.
  if (!entries.length && trigger === 'click') return;
  tracker.markFlushed(entries);
  void sendMessage('saveAnswers', { url: location.href, entries, trigger, page: pageReport() }).catch(() => undefined);
}

const SUBMIT_LIKE = /\b(submit|apply|send|finish|done)\b/i;

function startTracking(): void {
  const onEdit = (ev: Event) => {
    if (tracker.suppress) return;
    if (tracker.onEvent(ev.target)) return;
    // The user started typing before Fill: scan once so their answers are tracked too.
    if (!scannedForEdits && tracker.size === 0 && ev.target instanceof Element) {
      scannedForEdits = true;
      const scanned = scan(document, pickAdapter(location.href));
      handles = scanned.handles;
      tracker.register(scanned.fields, handles);
      tracker.onEvent(ev.target);
    }
  };
  document.addEventListener('input', onEdit, true);
  document.addEventListener('change', onEdit, true);
  document.addEventListener('submit', (ev) => flush(tracker.ownsForm(ev.target) ? 'submit' : 'click'), true);
  document.addEventListener(
    'click',
    (ev) => {
      const t = ev.target instanceof Element ? ev.target.closest('button, input[type="submit"], [role="button"]') : null;
      if (!t) return;
      const text = (t instanceof HTMLInputElement ? t.value : t.textContent) ?? '';
      if ((t instanceof HTMLButtonElement && t.type === 'submit') || t instanceof HTMLInputElement || SUBMIT_LIKE.test(text)) {
        flush(isApplyButton(text) ? 'submit' : 'click');
      }
    },
    true,
  );
  window.addEventListener('pagehide', () => flush('pagehide'));
}

export default defineContentScript({
  matches: [...TARGET_SITE_MATCHES],
  allFrames: true,
  runAt: 'document_idle',
  main() {
    // On-demand injection (executeScript) may run this file again in the same frame.
    if (window.__applymind) return;
    window.__applymind = {
      fill: async () => {
        const result = await runFill();
        if (result.ok) void watchForMore(true);
        return result;
      },
      revert: async () => {
        assist.stop();
        const result = await filler.revertAll();
        tracker.forgetFills();
        return result;
      },
      report: () => ({ ...pageReport(), url: location.href }),
      readJd: () => {
        const jd = pageJd(true);
        return { url: location.href, ...(jd ? { jd } : {}), job: readJobInfo(document, pickAdapter(location.href)) };
      },
      snapshot: () => {
        const entries = tracker.snapshot();
        tracker.markFlushed(entries);
        return entries;
      },
      edit,
      locate,
    };
    startTracking();
    void watchForMore(false); // the next page of a form that is being filled
    debug('content script ready', location.host);
  },
});
