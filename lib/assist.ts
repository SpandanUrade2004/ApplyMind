// Assist mode (section 8.6): notices fields that appear after a Fill (the next step of a form, a follow-up question) and
// offers a small "Fill" chip next to them. It never fills by itself. Runs in the content script; DOM code only.
import { ASSIST_DEBOUNCE_MS } from './constants';
import { PAGE_COLORS, PAGE_FONT, themeBehind } from './pageMarks';
import type { FieldHandle, ScanResult } from './scanner';
import type { ScannedField } from './types';

/** Pages that never stop changing (animations, chats) are still checked this often. */
const MAX_WAIT_MS = 1500;
const HOST_ID = 'applymind-assist';

export interface AssistOptions {
  scan: () => ScanResult;
  /** Fills just these fields. */
  fill: (ids: ReadonlySet<string>) => Promise<unknown>;
  /** New fields seen: track them, so answers typed by hand are learned too. */
  onNew: (fields: ScannedField[], handles: Map<string, FieldHandle>) => void;
  debounceMs?: number;
}

export class AssistWatcher {
  private observer?: MutationObserver;
  private timer?: ReturnType<typeof setTimeout>;
  private firstChange = 0;
  /** Fields already filled, offered and dismissed, or there from the start. */
  private known = new Set<string>();
  private offered = new Map<string, HTMLElement>();
  private readonly chip = new Chip();
  private paused = false;

  constructor(private readonly opts: AssistOptions) {}

  get running(): boolean {
    return this.observer !== undefined;
  }

  start(): void {
    if (this.observer) return;
    this.observer = new MutationObserver(() => this.schedule());
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true, // a question replaced in place keeps its elements
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'aria-hidden', 'disabled'],
    });
    this.schedule();
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.chip.hide();
  }

  /** No offers while a fill runs: it changes the page itself. */
  pause(): void {
    this.paused = true;
    this.chip.hide();
  }

  resume(done: Iterable<string>): void {
    for (const id of done) this.known.add(id);
    this.paused = false;
    if (this.observer) this.schedule();
  }

  private schedule(): void {
    if (this.paused) return;
    const now = Date.now();
    if (this.timer === undefined) this.firstChange = now;
    clearTimeout(this.timer);
    const quiet = this.opts.debounceMs ?? ASSIST_DEBOUNCE_MS;
    this.timer = setTimeout(() => this.check(), Math.max(0, Math.min(quiet, this.firstChange + MAX_WAIT_MS - now)));
  }

  private check(): void {
    this.timer = undefined;
    if (this.paused || !this.observer) return;
    const { fields, handles } = this.opts.scan();
    const fresh = fields.filter((f) => !this.known.has(f.fieldId));
    const unseen = fresh.filter((f) => !this.offered.has(f.fieldId));
    if (unseen.length) this.opts.onNew(unseen, handles);
    // Uploads are the user's; a field with a value needs nothing.
    const open = fresh.filter((f) => f.kind !== 'file' && !f.currentValue.trim());
    this.offered = new Map(fresh.map((f) => [f.fieldId, handles.get(f.fieldId)!.container]));
    const first = open[0] && handles.get(open[0].fieldId);
    if (!first) return this.chip.hide();
    this.chip.show(first.container, open.map((f) => f.fieldId), {
      fill: () => void this.opts.fill(new Set(open.map((f) => f.fieldId))),
      dismiss: () => {
        for (const f of fresh) this.known.add(f.fieldId);
        this.chip.hide();
      },
    });
  }
}

interface Offer {
  fill: () => void;
  dismiss: () => void;
}

const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
const GAP = 8; // clear of the outline and the mark

/** The floating button. Styled through the DOM only (a page's CSP may block style tags), inside a shadow root. */
class Chip {
  private host?: HTMLElement;
  private anchor?: HTMLElement;
  private ids = '';
  private on?: Offer;
  private side?: Place['side'];
  /** Tab leads from the new field to the chip once per offer, so it never gets in the way twice. */
  private visited = false;
  private readonly place = () => this.position();

  show(anchor: HTMLElement, fields: string[], on: Offer): void {
    const count = fields.length;
    const ids = fields.join('\n');
    this.on = on;
    // The page changes all the time: the same offer stays as it is, with its focus.
    if (this.host?.isConnected && this.anchor === anchor && this.ids === ids) return this.position();
    this.hide();
    this.on = on;
    this.ids = ids;
    this.visited = false;
    this.side = undefined;
    const doc = anchor.ownerDocument;
    const c = PAGE_COLORS[themeBehind(anchor)];
    const host = doc.createElement('div');
    host.id = HOST_ID;
    Object.assign(host.style, { all: 'initial', position: 'fixed', zIndex: '2147483647' });
    const box = doc.createElement('div');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'ApplyMind');
    Object.assign(box.style, {
      display: 'flex', alignItems: 'stretch', borderRadius: '4px', background: c.surface, color: c.foreground, border: `1px solid ${c.input}`,
      font: `500 13px/1 ${PAGE_FONT}`, whiteSpace: 'nowrap',
    });
    const button = (text: string, label: string, style: Partial<CSSStyleDeclaration>, act: () => void) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.setAttribute('aria-label', label);
      Object.assign(b.style, { all: 'unset', cursor: 'pointer', font: 'inherit', ...style });
      // Keep the page's own focus, and never let a script on the page press this button.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('focus', () => Object.assign(b.style, { outline: `2px solid ${c.primary}`, outlineOffset: '2px' }));
      b.addEventListener('blur', () => (b.style.outline = 'none'));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.isTrusted) act();
      });
      return b;
    };
    const text = count === 1 ? 'Fill this question' : `Fill ${count} new fields`;
    box.append(
      button(text, `ApplyMind: ${text.toLowerCase()}`, { padding: '8px 12px', background: c.primary, color: c['primary-foreground'], borderRadius: '3px 0 0 3px' }, () => this.on?.fill()),
      button('×', 'Dismiss', { padding: '8px 10px', borderRadius: '0 3px 3px 0' }, () => this.on?.dismiss()),
    );
    box.addEventListener('keydown', this.onChipKey);
    host.attachShadow({ mode: 'open' }).append(box);
    doc.documentElement.append(host);
    this.host = host;
    this.anchor = anchor;
    this.position();
    window.addEventListener('scroll', this.place, true);
    window.addEventListener('resize', this.place);
    window.addEventListener('keydown', this.onPageKey, true);
  }

  hide(): void {
    window.removeEventListener('scroll', this.place, true);
    window.removeEventListener('resize', this.place);
    window.removeEventListener('keydown', this.onPageKey, true);
    // Do not leave a keyboard user at the top of the page.
    if (this.host?.shadowRoot?.activeElement) this.focusField();
    this.host?.remove();
    this.host = this.anchor = this.on = undefined;
  }

  private focusField(): void {
    const a = this.anchor;
    (a?.matches(FOCUSABLE) ? a : a?.querySelector<HTMLElement>(FOCUSABLE))?.focus({ preventScroll: true });
  }

  /** The chip is at the end of the document, where nobody would find it with Tab: it comes right after its empty field instead. */
  private readonly onPageKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !e.isTrusted || this.visited) return;
    const from = e.composedPath()[0];
    if (!(from instanceof HTMLElement) || !this.anchor || !e.composedPath().includes(this.anchor)) return;
    if ((from instanceof HTMLInputElement && !/^(radio|checkbox)$/.test(from.type)) || from instanceof HTMLTextAreaElement ? from.value.trim() : from.isContentEditable && from.textContent?.trim()) return;
    if (this.host?.style.visibility === 'hidden') return;
    this.visited = true;
    e.preventDefault();
    e.stopPropagation();
    this.host?.shadowRoot?.querySelector('button')?.focus();
  };

  private readonly onChipKey = (e: KeyboardEvent): void => {
    if (!e.isTrusted) return;
    e.stopPropagation(); // not a key press for the page
    const [first, last] = this.host?.shadowRoot?.querySelectorAll('button') ?? [];
    if (e.key === 'Escape') this.on?.dismiss();
    else if (e.key === 'Tab' && !e.shiftKey && e.target === last) this.focusField(); // Tab then goes on from the field
    else if (e.key === 'Tab' && e.shiftKey && e.target === first) {
      e.preventDefault();
      this.focusField();
    }
  };

  /** Next to the first new field, never on top of it, and where it hides no text if there is such a place. It then stays on that side while it fits. */
  private position(): void {
    if (!this.host || !this.anchor) return;
    const r = this.anchor.getBoundingClientRect();
    const h = this.host.offsetHeight || 32;
    const w = this.host.offsetWidth || 160;
    const places = placesBeside(r, w, h, document.documentElement.clientWidth || window.innerWidth, window.innerHeight);
    let at = places.find((p) => p.side === this.side);
    if (!at) {
      this.host.style.visibility = 'hidden'; // so it is not in its own way
      at = places.find((p) => p.side === 'edge' || isFree(p, w, h, this.anchor!)) ?? places[0];
      this.side = at?.side;
    }
    this.host.style.visibility = at ? 'visible' : 'hidden';
    if (!at) return;
    this.host.style.top = `${at.top}px`;
    this.host.style.left = `${at.left}px`;
  }
}

export interface Place {
  side: 'above' | 'below' | 'right' | 'left' | 'edge';
  top: number;
  left: number;
}

/** Where a box of w × h fits next to `r` without covering it; none when the field fills the window. */
export function placesBeside(r: { top: number; bottom: number; left: number; right: number }, w: number, h: number, winW: number, winH: number): Place[] {
  const edge = 4;
  const left = Math.max(edge, Math.min(r.right - w, winW - w - edge));
  // Out of view: at the edge of the window it is behind, so the new question is not missed.
  if (r.top >= winH) return [{ side: 'edge', top: winH - h - edge, left }];
  if (r.bottom <= 0) return [{ side: 'edge', top: edge, left }];
  const top = Math.max(edge, Math.min((Math.max(r.top, 0) + Math.min(r.bottom, winH) - h) / 2, winH - h - edge));
  const out: Place[] = [];
  if (r.top - h - GAP >= edge) out.push({ side: 'above', top: Math.min(r.top - h - GAP, winH - h - edge), left });
  if (r.right + GAP + w <= winW - edge) out.push({ side: 'right', top, left: r.right + GAP });
  if (r.bottom + GAP + h <= winH - edge) out.push({ side: 'below', top: Math.max(edge, r.bottom + GAP), left });
  if (r.left - GAP - w >= edge) out.push({ side: 'left', top, left: r.left - GAP - w });
  return out;
}

/** Nothing of the page is under this box, only what the field itself stands on: the question stays readable. */
function isFree(p: Place, w: number, h: number, anchor: HTMLElement): boolean {
  const doc = anchor.ownerDocument;
  for (const y of [p.top + 2, p.top + h / 2, p.top + h - 2]) {
    for (const x of [p.left + 2, p.left + w / 3, p.left + (w * 2) / 3, p.left + w - 2]) {
      const el = doc.elementFromPoint(x, y);
      if (el && !el.contains(anchor)) return false;
    }
  }
  return true;
}
