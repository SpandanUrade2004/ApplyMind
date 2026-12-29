// DOM field discovery + label extraction (section 8.1). Runs in the content script, in every frame.
// Pure DOM code: no extension APIs, so it is unit-tested with jsdom.
import type { FieldKind, ScannedField } from './types';
import { comboBox, comboValue, isComboInput, readComboOptions, suggestsOptions } from './combo';
import { isSecretControl, isSecretLabel } from './secrets';
import { cleanText, stripRequiredMarker, tidy, type SiteAdapter } from './sites/types';

export interface Choice {
  text: string;
  el: HTMLElement;
  value?: string;
}

/** Live handle to a scanned field; kept in the content script, never sent anywhere. */
export interface FieldHandle {
  fieldId: string;
  /** Question text, for messages about this field. */
  label?: string;
  kind: FieldKind;
  /** Primary element: the input/select/textarea/editor, the first radio, or the ARIA widget. */
  el: HTMLElement;
  /** Element that gets the coloured outline. */
  container: HTMLElement;
  choices?: Choice[];
  /** ARIA widget (Google Forms etc.) rather than a native control. */
  aria: boolean;
  /** Multi-select checkbox group. */
  multi?: boolean;
  /** Text box that opens a list: 'menu' has fixed options, 'typeahead' suggests as you type (lib/combo.ts). */
  combo?: 'menu' | 'typeahead';
  /** The typeahead may accept text that is not on its list: typed text stays when nothing fits. */
  soft?: boolean;
  /** Selector for a typeahead's suggestions, where the site does not mark them up as a listbox. */
  suggestions?: string;
}

export interface ScanResult {
  fields: ScannedField[];
  handles: Map<string, FieldHandle>;
}

export const ID_ATTR = 'data-applymind-id';
const LABEL_MAX = 300;
/** 'search' boxes are part of the site, not of the application. Passwords are handled by lib/secrets.ts. */
const SKIP_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'search', 'password']);

// ---------- DOM walking ----------

/** All elements under root, descending into open shadow roots, in document order. */
export function allElements(root: Document | ShadowRoot | Element): Element[] {
  const out: Element[] = [];
  const visit = (node: Document | ShadowRoot | Element) => {
    for (const el of Array.from(node.children)) {
      out.push(el);
      if (el.shadowRoot) visit(el.shadowRoot);
      visit(el);
    }
  };
  visit(root);
  return out;
}

const isJsdom = () => typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);

function hiddenByStyle(el: Element): boolean {
  for (let n: Element | null = el; n; n = n.parentElement ?? ((n.getRootNode() as ShadowRoot).host ?? null)) {
    if (n instanceof HTMLElement && n.hidden) return true;
    const style = n.ownerDocument.defaultView?.getComputedStyle(n);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
    if (n === n.ownerDocument.documentElement) break;
  }
  return false;
}

export function isVisible(el: Element): boolean {
  if (hiddenByStyle(el)) return false;
  if (!isJsdom() && el.getClientRects().length === 0) return false;
  return true;
}

function isDisabled(el: Element): boolean {
  return (el as HTMLInputElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
}

// ---------- ids ----------

function framePath(): string {
  try {
    const parts: number[] = [];
    let w: Window = window;
    while (w !== w.parent) {
      const parent = w.parent;
      let idx = -1;
      for (let i = 0; i < parent.frames.length; i++) {
        if (parent.frames[i] === w) {
          idx = i;
          break;
        }
      }
      parts.unshift(idx);
      w = parent;
    }
    return parts.length ? parts.join('.') : 'top';
  } catch {
    return 'frame';
  }
}

function cssPath(el: Element): string {
  const parts: string[] = [];
  let n: Element | null = el;
  while (n) {
    if (n.id && /^[A-Za-z][\w-]*$/.test(n.id)) {
      parts.unshift(`#${n.id}`);
      break;
    }
    const tag = n.tagName.toLowerCase();
    const parentEl: Element | null = n.parentElement;
    const siblings = parentEl ? Array.from(parentEl.children).filter((c) => c.tagName === n!.tagName) : [];
    parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(n) + 1})` : tag);
    if (!parentEl) {
      const root = n.getRootNode();
      if (root instanceof ShadowRoot) {
        parts.unshift(`${cssPath(root.host)} >>`);
      }
      break;
    }
    n = parentEl;
  }
  return parts.join(' > ').replace(/ > >> > /g, ' >> ');
}

/** The question each id was given to. Multi-step forms reuse a box (or its place in the page) for the next question. */
const idLabels = new WeakMap<Document, Map<string, string>>();

/** Small changes to a label (a counter, an error text) do not make it another question. */
function sameQuestion(a: string, b: string): boolean {
  const x = a.toLowerCase().replace(/[\d\W_]+/g, ' ').trim();
  const y = b.toLowerCase().replace(/[\d\W_]+/g, ' ').trim();
  return x === y || (!!x && !!y && (x.includes(y) || y.includes(x)));
}

function assignId(el: Element, frame: string, label: string): string {
  let labels = idLabels.get(el.ownerDocument);
  if (!labels) idLabels.set(el.ownerDocument, (labels = new Map()));
  const base = (el.getAttribute(ID_ATTR) ?? `${frame}|${cssPath(el)}`).replace(/~\d+$/, '');
  let id = el.getAttribute(ID_ATTR) ?? base;
  for (let n = 2; labels.has(id) && !sameQuestion(labels.get(id)!, label); n++) id = `${base}~${n}`;
  if (!labels.has(id)) labels.set(id, label);
  if (el.getAttribute(ID_ATTR) !== id) el.setAttribute(ID_ATTR, id);
  return id;
}

// ---------- labels ----------

function textOfIds(el: Element, attr: 'aria-labelledby' | 'aria-describedby'): string {
  // react-select points at its placeholder ("Select...") and error text, which describe nothing.
  const ids = el.getAttribute(attr)?.split(/\s+/).filter((id) => id && !(attr === 'aria-describedby' && /-(placeholder|error)$/.test(id))) ?? [];
  const root = el.getRootNode() as Document | ShadowRoot;
  return tidy(
    ids
      .map((id) => root.getElementById?.(id) ?? el.ownerDocument.getElementById(id))
      .map((n) => cleanText(n))
      .join(' '),
  );
}

function hasControls(el: Element): boolean {
  return el.querySelector('input:not([type="hidden"]), select, textarea, [role="radiogroup"], [role="listbox"], [contenteditable="true"]') !== null;
}

/** Nearest preceding text: previous siblings, then the parent's previous siblings, up to 4 levels. */
function precedingText(el: Element): string {
  let n: Element | null = el;
  for (let depth = 0; n && depth < 4; depth++) {
    for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
      if (hasControls(s)) break;
      const t = cleanText(s);
      if (t) return t.slice(0, LABEL_MAX);
    }
    n = n.parentElement;
  }
  return '';
}

function humanizeName(name: string | null): string {
  if (!name) return '';
  return tidy(name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-[\].]+/g, ' '));
}

/** Validation-message labels (`<label for=x class="form-error">`) are not the field's label. */
function isErrorLabel(l: Element): boolean {
  return /(^|[-_])error$/i.test(l.id) || /\b(form-error|error|help-block|invalid-feedback)\b/i.test(l.className.toString());
}

function nativeLabel(el: Element): string {
  const labels = (el as HTMLInputElement).labels;
  if (labels && labels.length) {
    return tidy(
      Array.from(labels)
        .filter((l) => !isErrorLabel(l))
        .map((l) => cleanText(l))
        .join(' '),
    );
  }
  return '';
}

/** Placeholders like "eg. I am available in Pune…" are examples, not labels. */
const EXAMPLE_PLACEHOLDER = /^\s*(e\.?\s?g\.?|for\s+example|example)\b[\s:.,-]*/i;

/** "Type here...", "Start typing...", "Pick date...", "hello@example.com": prompts, not the question. */
const PROMPT_PLACEHOLDER =
  /^\W*((start\s+)?typ(e|ing)(\s+(here|your\s+(answer|message|response)(\s+here)?|a\s+message))?|(pick|choose|select)(\s+(an?|the|one))?(\s+(date|option|answer|file))?|search|(enter|write)(\s+(here|text|your\s+(answer|response)(\s+here)?))?|your\s+answer|\S+@\S+|[\d\s()+-]+)\W*$/i;

function labelPlaceholder(el: Element): string {
  const p = tidy(el.getAttribute('placeholder') ?? el.getAttribute('data-placeholder') ?? '');
  return EXAMPLE_PLACEHOLDER.test(p) || PROMPT_PLACEHOLDER.test(p) ? '' : p;
}


function genericLabel(el: Element): string {
  return (
    nativeLabel(el) ||
    textOfIds(el, 'aria-labelledby') ||
    tidy(el.getAttribute('aria-label') ?? '') ||
    labelPlaceholder(el) ||
    tidy(el.getAttribute('title') ?? '') ||
    precedingText(el) ||
    humanizeName(el.getAttribute('name'))
  );
}

function groupLabel(groupEl: Element | null, first: Element): string {
  const fieldset = first.closest('fieldset');
  const legend = fieldset?.querySelector('legend');
  if (legend) return cleanText(legend);
  if (groupEl) {
    const t = textOfIds(groupEl, 'aria-labelledby') || tidy(groupEl.getAttribute('aria-label') ?? '');
    if (t) return t;
    const pre = precedingText(groupEl);
    if (pre) return pre;
  }
  return precedingText(first) || humanizeName(first.getAttribute('name'));
}

/** Text shown next to a radio / checkbox option. */
function choiceText(el: Element): string {
  const own =
    nativeLabel(el) ||
    tidy(el.getAttribute('aria-label') ?? '') ||
    textOfIds(el, 'aria-labelledby') ||
    tidy(el.getAttribute('data-value') ?? el.getAttribute('data-answer-value') ?? '');
  if (own) return own;
  const next = el.nextSibling;
  if (next) return tidy(next.textContent ?? '');
  return (el as HTMLInputElement).value ?? '';
}

/** Is an ARIA radio, checkbox, option or toggle button on? */
export function isAriaOn(el: Element): boolean {
  return ['aria-checked', 'aria-selected', 'aria-pressed'].some((a) => el.getAttribute(a) === 'true');
}

/** Toggle buttons that answer one question, e.g. Ashby's Yes / No. Undefined for toolbars and single toggles. */
function toggleButtons(el: Element): HTMLElement[] | undefined {
  const role = el.getAttribute('role');
  if (role !== 'group' && role !== 'radiogroup') return undefined;
  const buttons = Array.from(el.querySelectorAll<HTMLElement>('button[aria-pressed]'));
  if (buttons.length < 2 || buttons.length > 12 || buttons.some((b) => !cleanText(b) || b.getAttribute('type') === 'submit')) return undefined;
  return el.querySelector('[role="radio"], textarea, select, [contenteditable="true"]') ? undefined : buttons;
}

function commonAncestor(els: Element[]): HTMLElement {
  if (els.length === 0) throw new Error('commonAncestor: empty');
  let anc: Element | null = els[0]!.parentElement;
  while (anc && !els.every((e) => anc!.contains(e))) anc = anc.parentElement;
  return (anc ?? els[0]!.parentElement ?? els[0]) as HTMLElement;
}

// ---------- values ----------

/** "Select…", "Choose", "--", disabled or empty-valued options are prompts, not answers. */
export function isPlaceholderOption(o: HTMLOptionElement): boolean {
  return o.value === '' || o.disabled || /^\s*(select|choose|please\s+select|--|—)/i.test(o.text);
}

/** jQuery Chosen / Select2 hide the real <select> and show their own widget right after it. */
function enhancedSelectWidget(sel: HTMLSelectElement): HTMLElement | undefined {
  const next = sel.nextElementSibling;
  if (next instanceof HTMLElement && /\b(chosen-container|select2-container|select2)\b/.test(next.className.toString())) return next;
  return undefined;
}

function kindOfInput(input: HTMLInputElement): FieldKind {
  switch (input.type) {
    case 'email':
      return 'email';
    case 'tel':
      return 'tel';
    case 'number':
      return 'number';
    case 'date':
      return 'date';
    case 'file':
      return 'file';
    case 'checkbox':
      return 'checkbox';
    case 'radio':
      return 'radio';
    default:
      return 'text';
  }
}

export function currentValueOf(h: FieldHandle): string {
  const el = h.el;
  if (h.combo) return comboValue(el as HTMLInputElement);
  if (h.kind === 'radio') {
    const checked = h.choices?.find((c) =>
      h.aria ? isAriaOn(c.el) : (c.el as HTMLInputElement).checked,
    );
    return checked?.text ?? '';
  }
  if (h.kind === 'checkbox') {
    const isOn = (c: HTMLElement) => (h.aria ? c.getAttribute('aria-checked') === 'true' : (c as HTMLInputElement).checked);
    if (h.multi) return (h.choices ?? []).filter((c) => isOn(c.el)).map((c) => c.text).join(', ');
    return isOn(el) ? 'true' : '';
  }
  if (h.kind === 'combobox' && h.aria) {
    const sel = h.choices?.find((c) => c.el.getAttribute('aria-selected') === 'true');
    return sel?.text ?? '';
  }
  if (el instanceof HTMLSelectElement) {
    const opt = el.selectedOptions[0];
    return opt && !isPlaceholderOption(opt) ? tidy(opt.text) : '';
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  if (el.isContentEditable || el.getAttribute('contenteditable') !== null) return tidy(el.textContent ?? '');
  return '';
}

// ---------- scan ----------

export function scan(root: Document = document, adapter?: SiteAdapter): ScanResult {
  const frame = framePath();
  const fields: ScannedField[] = [];
  const handles = new Map<string, FieldHandle>();
  const seen = new Set<Element>();
  const elements = allElements(root);

  const describe = (el: Element, fallback: () => string) => {
    const d = adapter?.describe?.(el);
    const raw = d?.label || fallback();
    const { text, required } = stripRequiredMarker(raw);
    return {
      label: text.slice(0, LABEL_MAX),
      // Example placeholders ("eg. … relocate …") are deliberately not helper text: rules would match their words.
      helperText: d?.helperText || textOfIds(el, 'aria-describedby') || undefined,
      required: required || d?.required === true,
    };
  };

  const add = (h: Omit<FieldHandle, 'fieldId'>, meta: ReturnType<typeof describe>, extra: Partial<ScannedField> = {}) => {
    if (isSecretLabel(meta.label) && h.kind !== 'file') return;
    const fieldId = assignId(h.el, frame, meta.label);
    if (handles.has(fieldId)) return;
    const handle: FieldHandle = { ...h, fieldId, label: meta.label };
    handles.set(fieldId, handle);
    fields.push({
      fieldId,
      kind: h.kind,
      label: meta.label,
      ...(meta.helperText ? { helperText: meta.helperText } : {}),
      ...(h.choices ? { options: h.choices.map((c) => c.text) } : {}),
      required: meta.required,
      currentValue: currentValueOf(handle),
      ...extra,
    });
  };

  for (const el of elements) {
    if (seen.has(el)) continue;
    const role = el.getAttribute('role');

    // Toggle buttons (Yes / No), often with a hidden checkbox behind them
    const toggles = el instanceof HTMLElement ? toggleButtons(el) : undefined;
    if (toggles && el instanceof HTMLElement) {
      allElements(el).forEach((c) => seen.add(c));
      seen.add(el);
      const usable = toggles.filter((b) => isVisible(b) && !isDisabled(b));
      if (usable.length < 2) continue;
      const meta = describe(el, () => groupLabel(el, usable[0]!));
      add(
        { kind: 'radio', el, container: el, aria: true, choices: usable.map((b) => ({ text: cleanText(b), el: b })) },
        { ...meta, required: meta.required || el.querySelector('input[required]') !== null || el.getAttribute('aria-required') === 'true' },
      );
      continue;
    }

    // Native radio groups
    if (el instanceof HTMLInputElement && el.type === 'radio') {
      const scope = el.form ?? el.getRootNode();
      const group = el.name
        ? allElements(scope as Element).filter(
            (r): r is HTMLInputElement => r instanceof HTMLInputElement && r.type === 'radio' && r.name === el.name,
          )
        : [el];
      group.forEach((r) => seen.add(r));
      const usable = group.filter((r) => !isDisabled(r) && (isVisible(r) || r.labels?.[0] && isVisible(r.labels[0])));
      if (!usable.length) continue;
      const container = usable.length > 1 ? commonAncestor(usable) : (usable[0]!.parentElement as HTMLElement);
      const meta = describe(usable[0]!, () => groupLabel(el.closest('[role="radiogroup"]'), usable[0]!));
      add(
        { kind: 'radio', el: usable[0]!, container, aria: false, choices: usable.map((r) => ({ text: choiceText(r), el: r, value: r.value })) },
        { ...meta, required: meta.required || usable.some((r) => r.required) },
      );
      continue;
    }

    // Native checkboxes sharing a name are one question ("Check all that apply")
    if (el instanceof HTMLInputElement && el.type === 'checkbox' && el.name) {
      const scope = el.form ?? el.getRootNode();
      const group = allElements(scope as Element).filter(
        (c): c is HTMLInputElement => c instanceof HTMLInputElement && c.type === 'checkbox' && c.name === el.name,
      );
      const usable = group.filter((c) => !isDisabled(c) && (isVisible(c) || (c.labels?.[0] && isVisible(c.labels[0]))));
      if (usable.length > 1) {
        group.forEach((c) => seen.add(c));
        const meta = describe(usable[0]!, () => groupLabel(el.closest('[role="group"]'), usable[0]!));
        add(
          { kind: 'checkbox', el: usable[0]!, container: commonAncestor(usable), aria: false, multi: true, choices: usable.map((c) => ({ text: choiceText(c), el: c, value: c.value })) },
          { ...meta, required: meta.required || usable.some((c) => c.required) },
        );
        continue;
      }
    }

    // Native inputs, selects, textareas
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
      seen.add(el);
      if (el instanceof HTMLInputElement && SKIP_INPUT_TYPES.has(el.type)) continue;
      if (isSecretControl(el) || el.closest('[role="search"]')) continue;
      if (isDisabled(el) || (el as HTMLInputElement).readOnly) continue;
      // react-select keeps a second, unreachable input for the browser's "required" check.
      if (el.getAttribute('aria-hidden') === 'true' && el.tabIndex === -1) continue;
      const isCheckbox = el instanceof HTMLInputElement && el.type === 'checkbox';
      const widget = el instanceof HTMLSelectElement ? enhancedSelectWidget(el) : undefined;
      const visible =
        isVisible(el) ||
        (widget !== undefined && isVisible(widget)) ||
        (isCheckbox && (el as HTMLInputElement).labels?.[0] !== undefined && isVisible((el as HTMLInputElement).labels![0]!));
      if (!visible) continue;
      const kind: FieldKind =
        el instanceof HTMLSelectElement ? 'select' : el instanceof HTMLTextAreaElement ? 'textarea' : kindOfInput(el);
      const meta = describe(el, () => (isCheckbox ? choiceText(el) : genericLabel(el)));
      const choices =
        el instanceof HTMLSelectElement
          ? Array.from(el.options)
              .filter((o) => !isPlaceholderOption(o))
              .map((o) => ({ text: tidy(o.text), el: o as HTMLElement, value: o.value }))
          : undefined;
      const extra: Partial<ScannedField> = {};
      if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.maxLength > 0) extra.maxLength = el.maxLength;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        const im = el.getAttribute('inputmode');
        if (im) extra.inputMode = im;
      }
      if (el instanceof HTMLInputElement && el.pattern) extra.pattern = el.pattern;
      const suggestions = adapter?.typeahead?.(el);
      const combo: Partial<FieldHandle> = suggestions ? { combo: 'typeahead', suggestions } : isComboInput(el) ? { combo: 'menu' } : suggestsOptions(el) ? { combo: 'typeahead', soft: true } : {};
      add(
        { kind: combo.combo === 'menu' ? 'combobox' : kind, el, container: widget ?? (isComboInput(el) ? comboBox(el) : el), aria: false, ...combo, ...(choices ? { choices } : {}) },
        { ...meta, required: meta.required || el.required || el.getAttribute('aria-required') === 'true' },
        extra,
      );
      continue;
    }

    // Rich text editors (e.g. Internshala's Quill cover letter)
    if (el instanceof HTMLElement && (el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '')) {
      seen.add(el);
      allElements(el).forEach((c) => seen.add(c));
      if (!isVisible(el) || isDisabled(el)) continue;
      add({ kind: 'textarea', el, container: el, aria: false }, describe(el, () => genericLabel(el)));
      continue;
    }

    // ARIA radio groups (Google Forms multiple choice)
    if (role === 'radiogroup' && el instanceof HTMLElement) {
      const radios = Array.from(el.querySelectorAll<HTMLElement>('[role="radio"]'));
      radios.forEach((r) => seen.add(r));
      seen.add(el);
      if (!radios.length || !isVisible(el) || isDisabled(el)) continue;
      const meta = describe(el, () => groupLabel(el, radios[0]!));
      add(
        { kind: 'radio', el, container: el, aria: true, choices: radios.map((r) => ({ text: choiceText(r), el: r, value: r.getAttribute('data-value') ?? undefined })) },
        { ...meta, required: meta.required || el.getAttribute('aria-required') === 'true' },
      );
      continue;
    }

    // ARIA listbox dropdowns (Google Forms "Dropdown")
    if ((role === 'listbox' || role === 'combobox') && el instanceof HTMLElement) {
      seen.add(el);
      let listbox: Element | null = role === 'listbox' ? el : null;
      if (!listbox) {
        const ref = el.getAttribute('aria-controls') ?? el.getAttribute('aria-owns');
        listbox = ref ? el.ownerDocument.getElementById(ref) : el.querySelector('[role="listbox"]');
      }
      const opts = listbox ? Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]')) : [];
      opts.forEach((o) => seen.add(o));
      if (listbox) seen.add(listbox);
      if (!isVisible(el) || isDisabled(el)) continue;
      const choices = opts
        .map((o) => ({ text: tidy(o.getAttribute('data-value') ?? cleanText(o)), el: o, value: o.getAttribute('data-value') ?? undefined }))
        .filter((c) => c.text && c.value !== '' && !/^(choose|select)\b/i.test(c.text));
      const meta = describe(el, () => genericLabel(el));
      add(
        { kind: 'combobox', el, container: el, aria: true, choices },
        { ...meta, required: meta.required || el.getAttribute('aria-required') === 'true' },
      );
      continue;
    }

    // ARIA checkboxes (Google Forms checkbox questions), grouped per question
    if (role === 'checkbox' && el instanceof HTMLElement) {
      const key = adapter?.checkboxGroupKey?.(el) ?? el.closest('[role="list"], [role="group"]') ?? undefined;
      const group = key
        ? Array.from(key.querySelectorAll<HTMLElement>('[role="checkbox"]'))
        : [el];
      group.forEach((c) => seen.add(c));
      const usable = group.filter((c) => isVisible(c) && !isDisabled(c));
      if (!usable.length) continue;
      const multi = usable.length > 1;
      let meta = describe(usable[0]!, () => (multi ? groupLabel(key ?? null, usable[0]!) : choiceText(usable[0]!)));
      if (!multi) {
        // A lone checkbox under a question heading ("Declaration") is described by its own text ("I agree…").
        const own = choiceText(usable[0]!);
        if (own && !meta.label.includes(own)) meta = { ...meta, label: tidy(`${meta.label} ${own}`).slice(0, LABEL_MAX) };
      }
      add(
        {
          kind: 'checkbox',
          el: usable[0]!,
          container: multi ? commonAncestor(usable) : usable[0]!,
          aria: true,
          multi,
          ...(multi ? { choices: usable.map((c) => ({ text: choiceText(c), el: c })) } : {}),
        },
        meta,
      );
    }
  }

  return { fields, handles };
}

/**
 * Reads the options of menus that only list them while open, by opening each one briefly. A menu that shows none
 * needs typing first, so it is treated as a typeahead text box. Called on Fill, never while the user just types.
 */
export async function loadComboOptions({ fields, handles }: ScanResult): Promise<void> {
  for (const f of fields) {
    const h = handles.get(f.fieldId);
    if (h?.combo !== 'menu' || f.currentValue) continue;
    const options = await readComboOptions(h.el as HTMLInputElement);
    if (options.length) f.options = options;
    else {
      h.combo = 'typeahead';
      h.kind = f.kind = 'text';
    }
  }
}
