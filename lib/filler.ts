// Value setting, event dispatch, highlights and Revert all (section 8.4). Runs in the content script.
// Never submits anything: no form.submit(), no clicks on buttons other than the field widgets themselves.
import { bestSuggestion, clearCombo, comboValue, pickFromList, showsPick, type ListSearch } from './combo';
import { countrySearches, isCountryWord, matchCountry } from './countries';
import type { FieldType } from './fieldTypes';
import { isCountryType } from './formatter';
import type { FillStatus } from './matcher';
import { MarkLayer, outlineFor, themeBehind } from './pageMarks';
import { currentValueOf, isAriaOn, type FieldHandle } from './scanner';
import { FILL_STATUS_ONE } from './labels';
import { splitChoices } from './utils';

const STATUS_ATTR = 'data-applymind-status';
/** Read out after the field's name; the page mark shows the same text on hover and focus. */
const NOTE_ATTR = 'aria-description';

/** Resolves to false when the site does not let the field go back to how it was. */
type Restore = () => Promise<void | boolean> | void;

interface Prior {
  restoreValue?: Restore;
  style: { attr: string | null; css: string; outline: string; priority: string; offset: string; offsetPriority: string };
  note: string | null;
  container: HTMLElement;
  el: HTMLElement;
  label: string;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function protoFor(el: HTMLElement): object {
  if (el instanceof HTMLTextAreaElement) return HTMLTextAreaElement.prototype;
  if (el instanceof HTMLSelectElement) return HTMLSelectElement.prototype;
  return HTMLInputElement.prototype;
}

function fire(el: HTMLElement, ...types: string[]) {
  for (const t of types) el.dispatchEvent(new Event(t, { bubbles: true }));
}

/** React/Angular-safe value set: native setter, then input/change/blur. */
export function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(protoFor(el), 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  fire(el, 'input', 'change', 'blur');
}

function setNativeChecked(el: HTMLInputElement, checked: boolean): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
  if (setter) setter.call(el, checked);
  else el.checked = checked;
  fire(el, 'input', 'change');
}

/** Click with the pointer/mouse events custom widgets listen for. */
export function realClick(el: HTMLElement): void {
  const opts = { bubbles: true, cancelable: true };
  const PE = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  el.dispatchEvent(new PE('pointerdown', opts));
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  el.dispatchEvent(new PE('pointerup', opts));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.click();
}

function setEditableText(el: HTMLElement, text: string): void {
  el.focus();
  const doc = el.ownerDocument;
  const sel = doc.getSelection();
  let inserted = false;
  if (sel && typeof doc.execCommand === 'function') {
    const range = doc.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    try {
      inserted = doc.execCommand('insertText', false, text);
    } catch {
      inserted = false;
    }
  }
  if (!inserted || (el.textContent ?? '').trim() !== text.trim()) {
    el.textContent = text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  }
  fire(el, 'change', 'blur');
}

/** Frameworks update the page just after a click: give a widget a moment before calling it dead. */
async function settles(done: () => boolean): Promise<boolean> {
  return until(done, 300);
}

/** Checks often instead of waiting a fixed time: most sites answer within a few milliseconds. */
async function until(done: () => boolean, ms: number): Promise<boolean> {
  for (const start = performance.now(); performance.now() - start < ms; await wait(10)) if (done()) return true;
  return done();
}

/** Google Forms puts a "Clear selection" button in the question when a choice is picked. */
function clearAriaRadio(h: FieldHandle): void {
  const pressed = h.choices?.find((c) => c.el.getAttribute('aria-pressed') === 'true');
  if (pressed) return realClick(pressed.el); // a toggle button switches itself off
  const q = h.el.closest('[role="listitem"]') ?? h.container.parentElement;
  const btn = Array.from(q?.querySelectorAll<HTMLElement>('[role="button"], button') ?? []).find((b) =>
    /clear\s*selection/i.test(b.textContent ?? ''),
  );
  if (btn) realClick(btn);
  else h.choices?.forEach((c) => c.el.setAttribute('aria-checked', 'false'));
}

async function pickAriaOption(h: FieldHandle, text: string): Promise<boolean> {
  realClick(h.el); // open the dropdown
  const own = h.choices?.find((c) => c.text === text)?.el;
  const find = () =>
    Array.from(h.el.ownerDocument.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (o) => (o.getAttribute('data-value') ?? o.textContent ?? '').trim() === text && o.offsetParent !== null,
    );
  await until(() => (own ? own.offsetParent !== null : !!find()), 200);
  const opt = own ?? find();
  if (!opt) return false;
  const picked = () => opt.getAttribute('aria-selected') === 'true' || currentValueOf(h) === text;
  realClick(opt);
  if (await until(picked, 200)) return true;
  // A list that is still sliding open ignores the first click.
  if (opt.offsetParent !== null) realClick(opt);
  return until(picked, 200);
}

/** How to find a value in a list: a country by any of its names and codes, everything else by the value itself. */
function searchFor(h: FieldHandle, value: string, type?: FieldType): ListSearch {
  const country = isCountryType(type) || isCountryWord(value);
  return {
    match: (options) => (options.includes(value) ? value : (country ? matchCountry(options, value) : undefined) ?? bestSuggestion(options, value)),
    queries: country ? countrySearches(value, type !== 'country' && type !== 'phone_country_code') : [value],
    openFirst: h.combo === 'menu',
    ...(h.suggestions ? { selector: h.suggestions } : {}),
  };
}

export class Filler {
  private priors = new Map<string, Prior>();
  private readonly marks = new MarkLayer();

  get filledCount(): number {
    return this.priors.size;
  }

  private remember(h: FieldHandle, restoreValue?: Restore): void {
    const existing = this.priors.get(h.fieldId);
    // The page drew this question again with a new element: what we knew about the old one is gone with it.
    if (existing && (existing.el === h.el || existing.el.isConnected)) {
      if (restoreValue && !existing.restoreValue) existing.restoreValue = restoreValue;
      return;
    }
    const s = h.container.style;
    this.priors.set(h.fieldId, {
      restoreValue,
      container: h.container,
      el: h.el,
      label: h.label ?? '',
      style: {
        attr: h.container.getAttribute('style'),
        css: s.cssText,
        outline: s.getPropertyValue('outline'),
        priority: s.getPropertyPriority('outline'),
        offset: s.getPropertyValue('outline-offset'),
        offsetPriority: s.getPropertyPriority('outline-offset'),
      },
      note: h.el.getAttribute(NOTE_ATTR),
    });
  }

  /** Captures how to put the field back exactly as it was, before any change. */
  private snapshot(h: FieldHandle): Restore {
    const el = h.el;
    if (h.combo) {
      const input = el as HTMLInputElement;
      const was = currentValueOf(h);
      return async () => {
        if (currentValueOf(h) === was) return true;
        if (was) await pickFromList(input, searchFor(h, was));
        else await clearCombo(input);
        return settles(() => currentValueOf(h) === was); // some lists cannot be emptied once something is picked
      };
    }
    if (h.kind === 'radio' && !h.aria) {
      const states = (h.choices ?? []).map((c) => [c.el as HTMLInputElement, (c.el as HTMLInputElement).checked] as const);
      return () => {
        const wasChecked = states.find(([, on]) => on)?.[0];
        if (wasChecked) {
          if (!wasChecked.checked) wasChecked.click();
        } else {
          states.forEach(([r]) => r.checked && setNativeChecked(r, false));
        }
      };
    }
    if (h.kind === 'radio' && h.aria) {
      const was = h.choices?.find((c) => isAriaOn(c.el));
      return async () => {
        if (was) {
          if (!isAriaOn(was.el)) realClick(was.el);
        } else if (h.choices?.some((c) => isAriaOn(c.el))) {
          clearAriaRadio(h);
        }
        await settles(() => currentValueOf(h) === (was?.text ?? '')); // "Reverted" must be true when we say it
      };
    }
    if (h.kind === 'checkbox') {
      const boxes = h.multi ? (h.choices ?? []).map((c) => c.el) : [el];
      const states = boxes.map((b) => [b, h.aria ? isAriaOn(b) : (b as HTMLInputElement).checked] as const);
      return () => {
        for (const [b, on] of states) {
          const now = h.aria ? isAriaOn(b) : (b as HTMLInputElement).checked;
          if (now !== on) (h.aria ? realClick(b) : b.click());
        }
      };
    }
    if (h.kind === 'combobox' && h.aria) {
      const was = currentValueOf(h);
      return async () => {
        if (currentValueOf(h) === was) return;
        if (was) await pickAriaOption(h, was);
        else {
          realClick(h.el);
          await wait(150);
          const blank = Array.from(h.el.querySelectorAll<HTMLElement>('[role="option"]')).find(
            (o) => o.getAttribute('data-value') === '' || /^(choose|select)\b/i.test((o.textContent ?? '').trim()),
          );
          if (blank) realClick(blank);
          await wait(150);
        }
      };
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const was = el.value;
      return () => {
        if (el.value !== was) setNativeValue(el, was);
      };
    }
    const html = el.innerHTML;
    const text = el.textContent ?? '';
    return () => {
      if ((el.textContent ?? '') === text) return;
      if (text.trim() === '') {
        el.innerHTML = html;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      } else setEditableText(el, text);
    };
  }

  /** Puts `value` (already formatted for this control) into the field. `picked`: the option a list offered for it; `sure`: it means exactly this value. */
  async setValue(h: FieldHandle, value: string, type?: FieldType): Promise<{ ok: boolean; error?: string; picked?: string; sure?: boolean }> {
    if (h.kind === 'file') return { ok: false, error: 'File inputs are never filled' };
    this.remember(h, this.snapshot(h));
    const el = h.el;
    this.marks.quiet = true;
    try {
      if (h.combo) {
        const input = el as HTMLInputElement;
        if (!value) {
          await clearCombo(input);
          return { ok: true };
        }
        const was = comboValue(input);
        const got = await pickFromList(input, searchFor(h, value, type));
        if (got) {
          // The option itself, or the same country in other words, needs no second look; a place of that name does.
          const sure = got.option === value || ((isCountryType(type) || isCountryWord(value)) && matchCountry([got.option], value) !== undefined);
          if (h.combo === 'menu' && got.option === value) return showsPick(got.shown, value, was) ? { ok: true } : { ok: false, error: `Option "${value}" could not be picked — pick this yourself` };
          return { ok: true, picked: sure ? got.option : got.shown, sure };
        }
        if (h.soft) {
          setNativeValue(input, value);
          return { ok: true, picked: value, sure: false };
        }
        return { ok: false, error: `"${value}" did not appear in this list — search and pick it yourself` };
      }
      switch (h.kind) {
        case 'radio': {
          const choice = h.choices?.find((c) => c.text === value);
          if (!choice) return { ok: false, error: `Option "${value}" not found` };
          if (h.aria) {
            if (!isAriaOn(choice.el)) realClick(choice.el);
            if (!(await settles(() => isAriaOn(choice.el)))) return { ok: false, error: 'The widget did not respond — pick this yourself' };
          } else if (!(choice.el as HTMLInputElement).checked) choice.el.click();
          return { ok: true };
        }
        case 'checkbox': {
          if (h.multi) {
            const wanted = splitChoices(value, (h.choices ?? []).map((c) => c.text));
            for (const c of h.choices ?? []) {
              const on = () => (h.aria ? isAriaOn(c.el) : (c.el as HTMLInputElement).checked);
              if (on() !== wanted.has(c.text)) (h.aria ? realClick(c.el) : c.el.click());
              if (!(await settles(() => on() === wanted.has(c.text)))) return { ok: false, error: 'The widget did not respond — pick this yourself' };
            }
            return { ok: true };
          }
          const want = value === 'true';
          const on = () => (h.aria ? isAriaOn(el) : (el as HTMLInputElement).checked);
          if (on() !== want) (h.aria ? realClick(el) : el.click());
          return (await settles(() => on() === want)) ? { ok: true } : { ok: false, error: 'The widget did not respond — pick this yourself' };
        }
        case 'combobox':
          if (h.aria) return (await pickAriaOption(h, value)) ? { ok: true } : { ok: false, error: `Option "${value}" not found` };
          break;
        case 'select': {
          const choice = h.choices?.find((c) => c.text === value);
          if (!choice?.value) return { ok: false, error: `Option "${value}" not found` };
          setNativeValue(el as HTMLSelectElement, choice.value);
          // jQuery Chosen redraws its widget on this event (jQuery handles native events of any name).
          el.dispatchEvent(new Event('chosen:updated', { bubbles: true }));
          return { ok: true };
        }
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.focus();
        setNativeValue(el, value);
        return { ok: true };
      }
      setEditableText(el, value);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    } finally {
      this.marks.quiet = false;
    }
  }

  /** A thin outline and a small mark at the corner; `tooltip` (where the value came from) shows on hover or focus. */
  highlight(h: FieldHandle, status: FillStatus, tooltip: string): void {
    if (status === 'skipped') return;
    this.remember(h);
    const c = h.container;
    const theme = themeBehind(c);
    // Many sites switch outlines off with !important.
    c.style.setProperty('outline', outlineFor(status, theme), 'important');
    c.style.setProperty('outline-offset', '2px', 'important');
    c.setAttribute(STATUS_ATTR, status);
    h.el.setAttribute(NOTE_ATTR, `ApplyMind, ${FILL_STATUS_ONE[status]}${tooltip ? `: ${tooltip}` : ''}`);
    this.marks.set(h.fieldId, c, status, tooltip, theme, !!h.combo || h.kind === 'combobox' || h.kind === 'select' || h.kind === 'date');
  }

  private async restore(id: string, p: Prior): Promise<boolean> {
    let restored = true;
    this.marks.quiet = true;
    try {
      restored = (await p.restoreValue?.()) !== false;
    } catch {
      // keep going: one broken widget must not block the rest
    } finally {
      this.marks.quiet = false;
    }
    const s = p.container.style;
    s.removeProperty('outline');
    s.removeProperty('outline-offset');
    if (p.style.outline) s.setProperty('outline', p.style.outline, p.style.priority);
    if (p.style.offset) s.setProperty('outline-offset', p.style.offset, p.style.offsetPriority);
    // Unless the page changed other styles meanwhile, the attribute goes back letter for letter. Reading it first matters:
    // Chrome writes style changes to the attribute late, and would leave an empty one behind.
    if (s.cssText === p.style.css && p.container.getAttribute('style') !== p.style.attr) {
      if (p.style.attr === null) p.container.removeAttribute('style');
      else p.container.setAttribute('style', p.style.attr);
    }
    if (p.note === null) p.el.removeAttribute(NOTE_ATTR);
    else p.el.setAttribute(NOTE_ATTR, p.note);
    p.container.removeAttribute(STATUS_ATTR);
    this.marks.delete(id);
    return restored;
  }

  /** Restores one field (value and outline) to how it was before ApplyMind touched it. */
  async revertOne(fieldId: string): Promise<boolean> {
    const p = this.priors.get(fieldId);
    if (!p) return false;
    await this.restore(fieldId, p);
    this.priors.delete(fieldId);
    return true;
  }

  /** Restores every field and outline touched since the last revert. `stuck`: questions whose site kept the value. */
  async revertAll(): Promise<{ reverted: number; stuck: string[] }> {
    const entries = [...this.priors].reverse();
    const stuck: string[] = [];
    for (const [id, p] of entries) if (!(await this.restore(id, p))) stuck.push(p.label);
    this.priors.clear();
    return { reverted: entries.length - stuck.length, stuck };
  }
}
