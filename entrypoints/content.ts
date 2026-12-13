// Content script (all frames). Scans, asks background for decisions, fills, highlights, reverts.
// Background calls window.__applymind.fill()/revert() in each frame via scripting.executeScript.
// It never submits a form or clicks a submit button (rule 1).
// Never import React, pdfjs-dist or @react-pdf/renderer here (rule 10).
import { defineContentScript } from 'wxt/utils/define-content-script';
import { TARGET_SITE_MATCHES } from '@/lib/constants';
import { debug } from '@/lib/debug';
import { Filler } from '@/lib/filler';
import { sendMessage, type ContentApi, type FillReportItem, type FrameFillResult } from '@/lib/messages';
import { scan } from '@/lib/scanner';
import { pickAdapter } from '@/lib/sites';

declare global {
  interface Window {
    __applymind?: ContentApi;
  }
}

const filler = new Filler();

async function fill(): Promise<FrameFillResult> {
  const url = location.href;
  const { fields, handles } = scan(document, pickAdapter(url));
  if (!fields.length) return { ok: true, url, items: [] };
  const res = await sendMessage('matchFields', { fields, url });
  if (!res.ok) return res;

  const frame = window === window.top ? 'top' : location.host;
  const items: FillReportItem[] = [];
  for (const d of res.decisions) {
    const h = handles.get(d.fieldId);
    if (!h) continue;
    let item: FillReportItem = { ...d, frame };
    if ((d.status === 'filled' || d.status === 'suggested') && d.value !== undefined) {
      const applied = await filler.setValue(h, d.value);
      if (!applied.ok) item = { ...item, status: 'needs_you', source: 'none', note: applied.error ?? 'Could not fill this field' };
    }
    const tooltip = item.status === 'needs_you' ? (item.note ?? 'needs you') : `${item.source}${item.note ? ` — ${item.note}` : ''}`;
    filler.highlight(h, item.status, tooltip);
    items.push(item);
  }
  return { ok: true, url, items };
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
    };
    debug('content script ready', location.host);
  },
});
