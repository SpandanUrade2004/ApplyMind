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
  type FrameFillResult,
} from '@/lib/messages';
import type { FillDecision } from '@/lib/matcher';
import { currentValueOf, scan, type FieldHandle } from '@/lib/scanner';
import { pickAdapter } from '@/lib/sites';
import { EditTracker } from '@/lib/tracker';
import type { ScannedField } from '@/lib/types';

declare global {
  interface Window {
    __applymind?: ContentApi;
  }
}

const filler = new Filler();
const tracker = new EditTracker();
let handles = new Map<string, FieldHandle>();
let scannedForEdits = false;

function tooltipFor(item: FillReportItem): string {
  if (item.status === 'needs_you') return item.note ?? 'needs you';
  return `${item.source}${item.note ? ` — ${item.note}` : ''}`;
}

async function apply(decisions: FillDecision[], kinds: Map<string, ScannedField['kind']>, frame: string): Promise<FillReportItem[]> {
  const items: FillReportItem[] = [];
  tracker.suppress = true;
  try {
    for (const d of decisions) {
      const h = handles.get(d.fieldId);
      if (!h) continue;
      let item: FillReportItem = { ...d, frame, kind: kinds.get(d.fieldId) };
      if ((d.status === 'filled' || d.status === 'suggested') && d.value !== undefined) {
        const applied = await filler.setValue(h, d.value);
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
  if (!fields.length) return { ok: true, url, items: [] };
  const frame = window === window.top ? 'top' : location.host;
  const kinds = new Map(fields.map((f) => [f.fieldId, f.kind]));

  // Step 1: fill what rules know right away, so the page is useful while the AI step runs.
  const rules = await sendMessage('matchFields', { fields, url });
  if (!rules?.ok) return rules ?? { ok: false, error: 'ApplyMind background did not answer — try again.' };
  let items = await apply(rules.decisions, kinds, frame);
  tracker.register(fields, handles, items);

  // Steps 2–4: answer bank, then one AI call for what is left; apply only the fields that changed.
  if (!items.some((i) => i.status === 'needs_you')) return { ok: true, url, items };
  const ai = await sendMessage('matchRest', { fields, decisions: rules.decisions, url }).catch((e: unknown) => ({
    ok: false as const,
    error: e instanceof Error ? e.message : String(e),
  }));
  if (!ai?.ok) return { ok: true, url, items, aiNote: ai?.error ?? 'The answer bank / AI step did not answer — unknown questions were left for you.' };
  const before = new Map(rules.decisions.map((d) => [d.fieldId, d]));
  const changed = ai.decisions.filter((d) => {
    const b = before.get(d.fieldId);
    return !b || b.status !== d.status || b.value !== d.value || b.note !== d.note;
  });
  const updated = new Map((await apply(changed, kinds, frame)).map((i) => [i.fieldId, i]));
  items = items.map((i) => updated.get(i.fieldId) ?? i);
  tracker.register(fields, handles, items);
  return { ok: true, url, items, company: ai.company, role: ai.role, aiNote: ai.aiNote };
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

function flush(trigger: 'submit' | 'pagehide'): void {
  const entries = tracker.snapshot();
  if (!entries.length) return;
  tracker.markFlushed(entries);
  void sendMessage('saveAnswers', { url: location.href, entries, trigger }).catch(() => undefined);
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
  document.addEventListener('submit', () => flush('submit'), true);
  document.addEventListener(
    'click',
    (ev) => {
      const t = ev.target instanceof Element ? ev.target.closest('button, input[type="submit"], [role="button"]') : null;
      if (!t) return;
      const text = (t instanceof HTMLInputElement ? t.value : t.textContent) ?? '';
      if ((t instanceof HTMLButtonElement && t.type === 'submit') || t instanceof HTMLInputElement || SUBMIT_LIKE.test(text)) flush('submit');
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
      revert: () => filler.revertAll(),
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
