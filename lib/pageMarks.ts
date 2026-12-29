// What ApplyMind draws on the job page: a small status mark at each field's corner and a line saying where its value came
// from, on hover or focus. Everything sits in one layer of its own beside the page's content, so the form is not changed.
// Runs in the content script. Styled through the DOM only, because a page's CSP may block style tags.
import { FILL_STATUS_ONE } from './labels';
import type { FillStatus } from './matcher';

/** The interface colours (assets/tailwind.css; tests/unit/theme.test.ts keeps them the same), for a light and a dark page. */
export const PAGE_COLORS = {
  light: { surface: '#ffffff', foreground: '#1b2333', input: '#7f8ba3', primary: '#23388f', 'primary-foreground': '#ffffff', filled: '#1c7a4d', check: '#ffe14d', 'check-foreground': '#1b2333', needs: '#c2342c' },
  dark: { surface: '#1c2436', foreground: '#e8ecf5', input: '#6f7d9b', primary: '#9db0ff', 'primary-foreground': '#141a28', filled: '#5cc796', check: '#e8c93a', 'check-foreground': '#141a28', needs: '#ff8f85' },
} as const;
export type PageTheme = keyof typeof PAGE_COLORS;

export const PAGE_FONT = 'system-ui, sans-serif';
export const MARKS_ID = 'applymind-marks';
const SVG = 'http://www.w3.org/2000/svg';
const SIZE = 14;
const HOVER_MS = 250;
type Marked = Exclude<FillStatus, 'skipped'>;

/** The line around a field. Yellow alone is too faint on a light page, so "check it" is a dashed line in ink there. */
export function outlineFor(status: Marked, theme: PageTheme): string {
  const c = PAGE_COLORS[theme];
  if (status === 'suggested') return `1.5px dashed ${theme === 'light' ? c.foreground : c.check}`;
  return `1.5px solid ${status === 'filled' ? c.filled : c.needs}`;
}

// ---------- light or dark ----------

type Rgba = [number, number, number, number];
const parsed = new Map<string, Rgba | undefined>();

function toRgba(color: string): Rgba | undefined {
  if (parsed.has(color)) return parsed.get(color);
  let out: Rgba | undefined;
  const m = /^rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?\)$/.exec(color);
  if (m) out = [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  else if (/^[\w-]+\(/.test(color)) {
    // oklch(), lab(), color()…: let the browser convert it.
    const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
    if (g) {
      g.fillStyle = color;
      g.fillRect(0, 0, 1, 1);
      const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data as unknown as Rgba;
      out = [r, gr, b, a / 255];
    }
  }
  parsed.set(color, out);
  return out;
}

function luminance([r, g, b]: Rgba): number {
  const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

const parentOf = (el: Element): Element | null => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null);

/** Whether this element stands on a light or a dark part of the page. */
export function themeBehind(el: Element): PageTheme {
  for (let n = parentOf(el); n; n = parentOf(n)) {
    const s = getComputedStyle(n);
    const bg = toRgba(s.backgroundColor);
    if (bg && bg[3] >= 0.5) return luminance(bg) < 0.18 ? 'dark' : 'light';
    // A picture or gradient has no single colour; the text on it says which kind it is.
    if (s.backgroundImage && s.backgroundImage !== 'none') {
      const text = toRgba(s.color);
      return text && luminance(text) > 0.4 ? 'dark' : 'light';
    }
  }
  const scheme = getComputedStyle(document.documentElement).colorScheme ?? '';
  return /dark/.test(scheme) && (!/light/.test(scheme) || matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
}

// ---------- marks ----------

function shape(status: Marked, theme: PageTheme): SVGElement {
  const c = PAGE_COLORS[theme];
  const svg = document.createElementNS(SVG, 'svg');
  const add = (tag: string, attrs: Record<string, string | number>) => {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.append(el);
  };
  svg.setAttribute('viewBox', '0 0 14 14');
  svg.setAttribute('width', String(SIZE));
  svg.setAttribute('height', String(SIZE));
  add('rect', { width: 14, height: 14, rx: 2.5, fill: c.surface }); // keeps the shape apart from the line it sits on
  // The same three shapes as components/StatusMark.tsx.
  if (status === 'filled') add('rect', { x: 1, y: 1, width: 12, height: 12, rx: 1.5, fill: c.filled });
  if (status === 'suggested') {
    add('rect', { x: 1.6, y: 1.6, width: 10.8, height: 10.8, rx: 1.2, fill: c.check, stroke: c.foreground, 'stroke-width': 1.2 });
    add('path', { d: 'M4.5 9.5 9.5 4.5', stroke: c['check-foreground'], 'stroke-width': 1.6, 'stroke-linecap': 'round' });
  }
  if (status === 'needs_you') add('rect', { x: 2, y: 2, width: 10, height: 10, rx: 1, fill: 'none', stroke: c.needs, 'stroke-width': 2 });
  return svg;
}

interface Mark {
  el: HTMLElement;
  field: HTMLElement;
  theme: PageTheme;
  status: Marked;
  text: string;
  /** The field opens a list below itself, so the line goes above it. */
  above: boolean;
  /** Ancestors that cut off what scrolls out of them. */
  clips: Element[];
}

export class MarkLayer {
  private host?: HTMLElement;
  private tip?: HTMLElement;
  private tipFor?: Mark;
  private hover?: Mark;
  private hoverTimer?: ReturnType<typeof setTimeout>;
  private readonly marks = new Map<string, Mark>();
  private sizes?: ResizeObserver;
  private changes?: MutationObserver;
  private frame = 0;
  /** While ApplyMind sets values it moves the focus itself: no lines then. */
  quiet = false;

  set(id: string, field: HTMLElement, status: Marked, note: string, theme: PageTheme, above: boolean): void {
    this.delete(id, true);
    const root = this.open();
    const el = document.createElement('div');
    el.dataset.status = status;
    Object.assign(el.style, { position: 'absolute', width: `${SIZE}px`, height: `${SIZE}px`, pointerEvents: 'none', lineHeight: '0', display: 'none', zIndex: layerOf(field) });
    el.append(shape(status, theme));
    root.append(el);
    const one = FILL_STATUS_ONE[status];
    const m: Mark = { el, field, theme, status, above, text: `${one.charAt(0).toUpperCase()}${one.slice(1)}${note ? `: ${note}` : ''}`, clips: clipsOf(field) };
    this.marks.set(id, m);
    this.sizes?.observe(field);
    this.schedule();
  }

  delete(id: string, more = false): void {
    const m = this.marks.get(id);
    if (!m) return;
    if (this.tipFor === m) this.hideTip();
    if (this.hover === m) this.hover = undefined;
    m.el.remove();
    this.marks.delete(id);
    if (![...this.marks.values()].some((x) => x.field === m.field)) this.sizes?.unobserve(m.field);
    if (!this.marks.size && !more) this.close();
  }

  private open(): ShadowRoot {
    if (!this.host) {
      const host = document.createElement('div');
      host.id = MARKS_ID;
      host.setAttribute('aria-hidden', 'true'); // screen readers get the same text from the field's own description
      // No z-index here: each mark takes the layer of its own field, so a sticky header still covers it.
      Object.assign(host.style, { all: 'initial', position: 'absolute', top: '0', left: '0', width: '0', height: '0' });
      host.attachShadow({ mode: 'open' });
      this.host = host;
      if (typeof ResizeObserver === 'function') {
        this.sizes = new ResizeObserver(this.schedule);
        this.sizes.observe(document.body);
      }
      this.changes = new MutationObserver(this.schedule);
      this.changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'open'] });
      window.addEventListener('scroll', this.onScroll, true);
      window.addEventListener('resize', this.schedule);
      document.addEventListener('transitionend', this.schedule, true);
      document.addEventListener('pointerover', this.onPointer, true);
      document.addEventListener('focusin', this.onFocus, true);
      document.addEventListener('focusout', this.hideTip, true);
      document.addEventListener('input', this.hideTip, true);
      document.addEventListener('keydown', this.onKey, true);
    }
    if (!this.host.isConnected) document.documentElement.append(this.host);
    return this.host.shadowRoot!;
  }

  private close(): void {
    this.hideTip();
    clearTimeout(this.hoverTimer);
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.sizes?.disconnect();
    this.changes?.disconnect();
    window.removeEventListener('scroll', this.onScroll, true);
    window.removeEventListener('resize', this.schedule);
    document.removeEventListener('transitionend', this.schedule, true);
    document.removeEventListener('pointerover', this.onPointer, true);
    document.removeEventListener('focusin', this.onFocus, true);
    document.removeEventListener('focusout', this.hideTip, true);
    document.removeEventListener('input', this.hideTip, true);
    document.removeEventListener('keydown', this.onKey, true);
    this.host?.remove();
    this.host = this.sizes = this.changes = undefined;
  }

  // ---------- position ----------

  private readonly schedule = (): void => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.host) return;
      this.open(); // some sites redraw the whole page
      // First measure all, then move all: mixing the two would make the browser lay out the page once per mark.
      const moves = [...this.marks.values()].map((m) => this.place(m, this.host!.getBoundingClientRect()));
      for (const move of moves) move();
      if (this.tipFor) this.placeTip(this.tipFor);
    });
  };

  /** The layer scrolls along with the page; only a scrolling part inside it moves its fields separately. */
  private readonly onScroll = (e: Event): void => {
    if (e.target !== document) this.schedule();
  };

  private place(m: Mark, o: DOMRect): () => void {
    const r = m.field.getBoundingClientRect();
    // On the corner of the line; a lone checkbox is so small that the mark goes beside the corner instead.
    const out = r.width < 32 ? SIZE / 2 + 3 : 0;
    const x = Math.min(r.right + 2 + out, document.documentElement.clientWidth - SIZE / 2);
    const y = Math.max(r.top - 2 - out, SIZE / 2 - window.scrollY);
    const cut = m.clips.some((c) => {
      const b = c.getBoundingClientRect();
      return r.top < b.top - 2 || r.top > b.bottom || r.right > b.right + 2 || r.right < b.left;
    });
    const shown = m.field.isConnected && (r.width > 0 || r.height > 0) && !cut && getComputedStyle(m.field).visibility !== 'hidden';
    return () => {
      const style = { display: shown ? 'block' : 'none', left: `${x - SIZE / 2 - o.left}px`, top: `${y - SIZE / 2 - o.top}px` };
      for (const k of ['display', 'left', 'top'] as const) if (m.el.style[k] !== style[k]) m.el.style[k] = style[k];
    };
  }

  /** Window coordinates → the layer's own, whatever the page does to its root element. */
  private moveTo(el: HTMLElement, x: number, y: number): void {
    const o = this.host!.getBoundingClientRect();
    el.style.left = `${x - o.left}px`;
    el.style.top = `${y - o.top}px`;
  }

  // ---------- where the value came from ----------

  private markAt(e: Event): Mark | undefined {
    const path = e.composedPath();
    return [...this.marks.values()].filter((m) => path.includes(m.field)).sort((a, b) => path.indexOf(a.field) - path.indexOf(b.field))[0];
  }

  private readonly onPointer = (e: Event): void => {
    const m = this.markAt(e);
    if (m === this.hover) return;
    this.hover = m;
    clearTimeout(this.hoverTimer);
    this.hideTip();
    if (m) this.hoverTimer = setTimeout(() => this.hover === m && this.showTip(m), HOVER_MS);
  };
  private readonly onFocus = (e: Event): void => {
    const m = this.markAt(e);
    if (m && !this.quiet) this.showTip(m);
  };
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.hideTip();
  };

  private showTip(m: Mark): void {
    this.hideTip();
    if (!this.host || m.el.style.display === 'none') return;
    const c = PAGE_COLORS[m.theme];
    const tip = document.createElement('div');
    tip.textContent = m.text;
    Object.assign(tip.style, {
      position: 'absolute', zIndex: m.el.style.zIndex, width: 'max-content', maxWidth: `min(280px, ${document.documentElement.clientWidth - 16}px)`, boxSizing: 'border-box',
      padding: '5px 8px', borderRadius: '2px', background: c.foreground, color: c.surface, font: `400 12px/1.35 ${PAGE_FONT}`, overflowWrap: 'anywhere', pointerEvents: 'none',
    });
    this.host.shadowRoot!.append(tip);
    this.tip = tip;
    this.tipFor = m;
    this.placeTip(m);
  }

  private placeTip(m: Mark): void {
    if (!this.tip) return;
    const r = m.field.getBoundingClientRect();
    const { width, height } = this.tip.getBoundingClientRect();
    const above = r.top - height - 10;
    const below = r.bottom + 6;
    const fitsBelow = below + height <= window.innerHeight;
    const top = m.above ? (above >= 0 ? above : below) : fitsBelow || above < 0 ? below : above;
    this.moveTo(this.tip, Math.max(4, Math.min(r.right - width, document.documentElement.clientWidth - width - 4)), top);
  }

  private readonly hideTip = (): void => {
    this.tip?.remove();
    this.tip = this.tipFor = undefined;
  };
}

/** The z-index of the page layer a field is in (a dialog, say), so its mark is drawn just above that and below the rest. */
function layerOf(field: Element): string {
  let z = 'auto';
  for (let n: Element | null = field; n; n = parentOf(n)) {
    const s = getComputedStyle(n);
    if (s.zIndex && s.zIndex !== 'auto') z = s.zIndex;
  }
  return z;
}

function clipsOf(field: Element): Element[] {
  const out: Element[] = [];
  for (let n = parentOf(field); n && n !== document.body && n !== document.documentElement; n = parentOf(n)) {
    const s = getComputedStyle(n);
    if (/auto|scroll/.test(`${s.overflowX} ${s.overflowY}`)) out.push(n);
  }
  return out;
}
