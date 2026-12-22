// Content script (all frames). Scans, asks background for decisions, fills, highlights, reverts, and
// tracks edits so answers can be saved. Background calls window.__applymind.* via scripting.executeScript.
// It never submits a form or clicks a submit button (rule 1).
// Never import React, pdfjs-dist or @react-pdf/renderer here (rule 10).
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
} from '@/lib/messages';
import { readJd, type PageJd } from '@/lib/jd';
import { readJobInfo } from '@/lib/jobInfo';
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

/** The page's JD, read once per page load (it is a full-page scan). */
let jdCache: PageJd | null | undefined;
function pageJd(): PageJd | undefined {
  if (jdCache === undefined) jdCache = readJd(document, pickAdapter(location.href)) ?? null;
  return jdCache ?? undefined;
}

function pageReport(): PageReport {
  const jd = pageJd()?.text;
  return { pageId, metrics: tracker.metrics(), job: readJobInfo(document, pickAdapter(location.href)), ...(jd ? { jd } : {}) };
}

function tooltipFor(item: FillReportItem): string {
  if (item.status === 'needs_you') return item.note ?? 'needs you';
  return `${item.source}${item.note ? ` — ${item.note}` : ''}`;
}

/** Each field's last decision, so an unchanged one is not applied again (a city search can take seconds). */
const lastDecision = new Map<string, string>();
const signature = (d: FillDecision) => JSON.stringify([d.status, d.value, d.note, d.source]);

async function apply(decisions: FillDecision[], kinds: Map<string, ScannedField['kind']>, frame: string): Promise<FillReportItem[]> {
  const items: FillReportItem[] = [];
  tracker.suppress = true;
  try {
    for (const d of decisions) {
      const h = handles.get(d.fieldId);
      if (!h) continue;
      lastDecision.set(d.fieldId, signature(d));
      let item: FillReportItem = { ...d, frame, kind: kinds.get(d.fieldId) };
      if ((d.status === 'filled' || d.status === 'suggested') && d.value !== undefined) {
        const applied = await filler.setValue(h, d.value);
        // The site's suggestion may be another place of the same name: ask for a look.
        if (applied.picked && applied.picked !== d.value) item = { ...item, status: 'suggested', value: applied.picked, note: 'Picked from the site’s suggestions — check it' };
        if (!applied.ok) item = { ...item, status: 'needs_you', source: 'none', note: applied.error ?? 'Could not fill this field' };
      }
      filler.highlight(h, item.status, tooltipFor(item));
      items.push(item);
    }
  } finally {
    tracker.suppress = false;
  }
  return items;
}

async function fill(): Promise<FrameFillResult> {
  const url = location.href;
  const scanned = scan(document, pickAdapter(url));
  handles = scanned.handles;
  const { fields } = scanned;
  tracker.suppress = true;
  try {
    await loadComboOptions(scanned);
  } finally {
    tracker.suppress = false;
  }
  if (!fields.length) return { ok: true, url, items: [], page: pageReport() };
  const frame = window === window.top ? 'top' : location.host;
  const kinds = new Map(fields.map((f) => [f.fieldId, f.kind]));

  // Step 1: fill what rules know right away, so the page is useful while the AI step runs.
  const jd = pageJd()?.text;
  const rules = await sendMessage('matchFields', { fields, url, ...(jd ? { jd } : {}) });
  if (!rules?.ok) return rules ?? { ok: false, error: 'ApplyMind background did not answer — try again.' };
  let items = await apply(rules.decisions, kinds, frame);
  tracker.register(fields, handles, items);

  // Steps 2–4: answer bank, then one AI call for what is left; apply only the fields that changed.
  if (!items.some((i) => i.status === 'needs_you')) return { ok: true, url, items, page: pageReport() };
  const ai = await sendMessage('matchRest', { fields, decisions: rules.decisions, url, ...(jd ? { jd } : {}) }).catch((e: unknown) => ({
    ok: false as const,
    error: e instanceof Error ? e.message : String(e),
  }));
  if (!ai?.ok) return { ok: true, url, items, page: pageReport(), aiNote: ai?.error ?? 'The answer bank / AI step did not answer — unknown questions were left for you.' };
  items = await applyChanged(items, ai.decisions, kinds, frame, false);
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
      items = await applyChanged(items, drafts.decisions, kinds, frame, true);
      tracker.register(fields, handles, items);
      context = { company: drafts.company ?? context.company, role: drafts.role ?? context.role, aiNote: drafts.aiNote };
      if (drafts.done) break;
      seen = drafts.settled;
    }
  }
  return { ok: true, url, items, page: pageReport(), ...context };
}

/**
 * Applies only decisions that differ from what is on the page. In the drafts phase, a field the user has
 * typed into meanwhile is left alone.
 */
async function applyChanged(
  items: FillReportItem[],
  next: FillDecision[],
  kinds: Map<string, ScannedField['kind']>,
  frame: string,
  skipTyped: boolean,
): Promise<FillReportItem[]> {
  const current = new Map(items.map((i) => [i.fieldId, i]));
  const changed = next.filter((d) => {
    const b = current.get(d.fieldId);
    if (b && lastDecision.get(d.fieldId) !== signature(d)) {
      const h = handles.get(d.fieldId);
      return !(skipTyped && h && b.value === undefined && currentValueOf(h).trim() !== '');
    }
    return !b;
  });
  const updated = new Map((await apply(changed, kinds, frame)).map((i) => [i.fieldId, i]));
  return items.map((i) => updated.get(i.fieldId) ?? i);
}

async function edit(fieldId: string, action: EditAction, value?: string): Promise<EditResult> {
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
  } else {
    const res = await filler.setValue(h, value ?? '');
    if (!res.ok) return { ok: false, error: res.error ?? 'Could not set this value' };
    filler.highlight(h, 'filled', 'Edited by you');
  }
  tracker.markUserChoice(fieldId);
  return { ok: true, value: currentValueOf(h) };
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
      fill: () => fill().catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) })),
      revert: async () => {
        const n = await filler.revertAll();
        tracker.forgetFills();
        return n;
      },
      report: () => ({ ...pageReport(), url: location.href }),
      readJd: () => {
        const jd = pageJd();
        return { url: location.href, ...(jd ? { jd } : {}), job: readJobInfo(document, pickAdapter(location.href)) };
      },
      snapshot: () => {
        const entries = tracker.snapshot();
        tracker.markFlushed(entries);
        return entries;
      },
      edit,
    };
    startTracking();
    debug('content script ready', location.host);
  },
});
