// Assist mode (section 8.6): notices fields that appear after a Fill (the next step of a form, a follow-up question) and
// offers a small "Fill" chip next to them. It never fills by itself. Runs in the content script; DOM code only.
import { ASSIST_DEBOUNCE_MS } from './constants';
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
    this.chip.show(first.container, open.length, {
      fill: () => void this.opts.fill(new Set(open.map((f) => f.fieldId))),
      dismiss: () => {
        for (const f of fresh) this.known.add(f.fieldId);
        this.chip.hide();
      },
    });
  }
}

/** The floating button. Styled through the DOM only (a page's CSP may block style tags), inside a shadow root. */
class Chip {
  private host?: HTMLElement;
  private anchor?: HTMLElement;
  private readonly place = () => this.position();

  show(anchor: HTMLElement, count: number, on: { fill: () => void; dismiss: () => void }): void {
    this.hide();
    const doc = anchor.ownerDocument;
    const host = doc.createElement('div');
    host.id = HOST_ID;
    Object.assign(host.style, { all: 'initial', position: 'fixed', zIndex: '2147483647' });
    const box = doc.createElement('div');
    Object.assign(box.style, {
      display: 'flex', alignItems: 'center', borderRadius: '999px', background: '#3b4fc4', color: '#fff',
      font: '500 13px/1 system-ui, sans-serif', boxShadow: '0 2px 10px rgba(0,0,0,.25)', overflow: 'hidden',
    });
    const button = (text: string, label: string, padding: string, act: () => void) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.setAttribute('aria-label', label);
      b.title = label;
      Object.assign(b.style, { all: 'unset', cursor: 'pointer', padding, color: 'inherit', font: 'inherit' });
      // Keep the page's own focus, and never let a script on the page press this button.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('focus', () => (b.style.textDecoration = 'underline'));
      b.addEventListener('blur', () => (b.style.textDecoration = 'none'));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.isTrusted) act();
      });
      return b;
    };
    const text = count === 1 ? 'Fill this question' : `Fill ${count} new fields`;
    box.append(button(text, `ApplyMind: ${text.toLowerCase()}`, '9px 6px 9px 14px', on.fill), button('×', 'Dismiss', '9px 12px 9px 6px', on.dismiss));
    host.attachShadow({ mode: 'open' }).append(box);
    doc.documentElement.append(host);
    this.host = host;
    this.anchor = anchor;
    this.position();
    window.addEventListener('scroll', this.place, true);
    window.addEventListener('resize', this.place);
  }

  hide(): void {
    window.removeEventListener('scroll', this.place, true);
    window.removeEventListener('resize', this.place);
    this.host?.remove();
    this.host = this.anchor = undefined;
  }

  /** Above the first new field, or below it when there is no room; kept inside the window. */
  private position(): void {
    if (!this.host || !this.anchor) return;
    const r = this.anchor.getBoundingClientRect();
    const h = this.host.offsetHeight || 32;
    const w = this.host.offsetWidth || 160;
    const top = r.top - h - 6 >= 4 ? r.top - h - 6 : r.bottom + 6;
    this.host.style.top = `${Math.max(4, Math.min(top, window.innerHeight - h - 4))}px`;
    this.host.style.left = `${Math.max(4, Math.min(r.right - w, window.innerWidth - w - 4))}px`;
  }
}
