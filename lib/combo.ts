// Text boxes that open a list (section 8.4 "custom comboboxes"): react-select menus such as Greenhouse's, whose
// options exist only while the menu is open, and typeaheads (city search) that only accept a pick from their list.
// Runs in the content script. Clicks nothing but the widget itself.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

export function isComboInput(el: Element): el is HTMLInputElement {
  return el instanceof HTMLInputElement && el.getAttribute('role') === 'combobox';
}

/** The visible box around the input (react-select's "control"), or the input itself. */
export function comboBox(input: HTMLElement): HTMLElement {
  return input.closest<HTMLElement>('[class*="__control"], [class*="-control"]') ?? input;
}

/** What the widget shows as chosen: react-select renders it next to an empty input. */
export function comboValue(input: HTMLInputElement): string {
  const box = comboBox(input);
  if (box === input) return input.value;
  const chosen = [...box.querySelectorAll('[class*="single-value"], [class*="singleValue"], [class*="multi-value__label"]')].map(text).filter(Boolean);
  if (chosen.length || box.querySelector('[class*="value-container"], [class*="ValueContainer"], [class*="placeholder"]')) return chosen.join(', ');
  return input.value; // some other box of that name around a plain input
}

/** Focus the way the page expects. While the side panel has the focus, Chrome sends the page no focus events. */
function focus(el: HTMLElement): void {
  el.focus();
  if (el.ownerDocument.hasFocus()) return;
  el.dispatchEvent(new FocusEvent('focus'));
  el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
}
function blur(el: HTMLElement): void {
  el.blur();
  if (el.ownerDocument.hasFocus()) return;
  el.dispatchEvent(new FocusEvent('blur'));
  el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
}

function press(el: HTMLElement, key: string, keyCode: number): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, bubbles: true, cancelable: true } as KeyboardEventInit));
}

function mouse(el: HTMLElement): void {
  const opts = { bubbles: true, cancelable: true, button: 0 };
  const PE = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  el.dispatchEvent(new MouseEvent('mouseover', opts));
  el.dispatchEvent(new PE('pointerdown', opts));
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  el.dispatchEvent(new PE('pointerup', opts));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.click();
}

const shown = (el: HTMLElement) => el.offsetParent !== null || el.getClientRects().length > 0;

/** Lists on screen before this one was opened: they belong to other fields. */
const visibleLists = (doc: Document) => new Set([...doc.querySelectorAll<HTMLElement>('[role="listbox"]')].filter(shown));

/** This input's list: the one it points to, else the only one that appeared since it was opened. */
function listOf(input: HTMLElement, before?: ReadonlySet<Element>): Element | null {
  const id = input.getAttribute('aria-controls') ?? input.getAttribute('aria-owns');
  if (id) return input.ownerDocument.getElementById(id);
  if (!before) return null;
  const fresh = [...visibleLists(input.ownerDocument)].filter((l) => !before.has(l));
  return fresh.length === 1 ? fresh[0]! : null;
}

/** The options on screen: from the input's list, or the site's own selector for it. */
function openOptions(input: HTMLElement, selector?: string, before?: ReadonlySet<Element>): HTMLElement[] {
  if (selector) return [...input.ownerDocument.querySelectorAll<HTMLElement>(selector)];
  const list = listOf(input, before);
  return list ? [...list.querySelectorAll<HTMLElement>('[role="option"]')].filter((o) => o.getAttribute('aria-disabled') !== 'true') : [];
}

const POLL_MS = 10;
async function until(done: () => boolean, ms: number): Promise<boolean> {
  for (const start = performance.now(); performance.now() - start < ms; await wait(POLL_MS)) if (done()) return true;
  return done();
}

async function open(input: HTMLInputElement, before = visibleLists(input.ownerDocument)): Promise<HTMLElement[]> {
  focus(input);
  if (!openOptions(input, undefined, before).length) mouse(comboBox(input));
  await until(() => openOptions(input, undefined, before).length > 0, 250);
  return openOptions(input, undefined, before);
}

async function close(input: HTMLInputElement): Promise<void> {
  if (input.getAttribute('aria-expanded') === 'true') press(input, 'Escape', 27);
  blur(input);
  await wait(0);
}

/** Opens the menu once to read its options, then closes it. Empty for typeaheads, which need typing first. */
export async function readComboOptions(input: HTMLInputElement): Promise<string[]> {
  const options = (await open(input)).map(text).filter(Boolean);
  await close(input);
  return [...new Set(options)];
}

/** Text boxes that suggest options without being marked as a combobox: they may also accept text that is not on the list. */
export function suggestsOptions(el: Element): boolean {
  return el instanceof HTMLInputElement && el.getAttribute('role') !== 'combobox' && (/^(list|both)$/.test(el.getAttribute('aria-autocomplete') ?? '') || el.getAttribute('aria-haspopup') === 'listbox');
}

/** A widget may show only part of the option it was given: Greenhouse's country box turns "India +91" into "+91". */
export function showsPick(shown: string, value: string, before: string): boolean {
  if (shown === value) return true;
  return shown !== '' && shown !== before && ` ${value} `.includes(` ${shown} `);
}

function type(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  const key = value.slice(-1) || 'Backspace';
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
  input.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The suggestion for the same place or name: equal, or equal up to its first comma ("Pune" → "Pune, Maharashtra, India"). */
export function bestSuggestion(options: string[], value: string): string | undefined {
  const want = norm(value);
  return options.find((o) => norm(o) === want) ?? options.find((o) => norm(o.split(',')[0]!) === want);
}

export interface ListSearch {
  /** The option to take out of those on screen, if it is among them. */
  match: (options: string[]) => string | undefined;
  /** What to type, best first. */
  queries: string[];
  /** Look at the list before typing (menus that show their options at once). */
  openFirst?: boolean;
  /** The site's own selector for its suggestions. */
  selector?: string;
}

/** Long lists load after typing. Until then they are empty, show the old options, or even "No results". */
export const LIST_TIMING = { firstMs: 4000, laterMs: 2500, quietMs: 2500, nothingFoundMs: 1800, tickMs: 1500 };

/**
 * Finds an option and ticks it. The list is watched until the wanted option is there: its first options after typing are
 * often still the old ones. Without the option the box is emptied again, because the site would throw away (or refuse)
 * text that was not picked from its list. Returns the option's text and what the box shows now.
 */
export async function pickFromList(input: HTMLInputElement, s: ListSearch): Promise<{ option: string; shown: string } | undefined> {
  const before = visibleLists(input.ownerDocument);
  const options = () => openOptions(input, s.selector, before);
  const wanted = () => {
    const all = options();
    const want = s.match(all.map(text).filter(Boolean));
    return want === undefined ? undefined : all.find((o) => text(o) === want);
  };

  /** Waits for the option. Gives up early only when the list has stopped changing or says that it found nothing. */
  async function appears(maxMs: number): Promise<boolean> {
    const start = performance.now();
    let last = '';
    let lastChange = start;
    for (;;) {
      if (wanted()) return true;
      const now = performance.now();
      const list = listOf(input, before);
      const state = list ? text(list) : options().map(text).join();
      if (state !== last) [last, lastChange] = [state, now];
      if (now - start >= maxMs || (state && now - lastChange > LIST_TIMING.quietMs)) return false;
      if (now - start > LIST_TIMING.nothingFoundMs && /^no (options|results?|match(es)?|locations?|items?|data|records?)\b/i.test(state)) return false;
      await wait(POLL_MS);
    }
  }

  /** Lists are redrawn while they load, so a click can land on an option that is already gone: look again and repeat. */
  async function tick(): Promise<{ option: string; shown: string } | undefined> {
    for (let i = 0; i < 3; i++) {
      const option = wanted();
      if (!option) break;
      const [name, typed] = [text(option), comboValue(input)];
      mouse(option);
      const taken = () => (comboValue(input) !== typed && comboValue(input) !== '') || (!options().some(shown) && comboValue(input) !== '');
      if (await until(taken, LIST_TIMING.tickMs)) return { option: name, shown: comboValue(input) };
    }
    return undefined;
  }

  let done: { option: string; shown: string } | undefined;
  if (s.openFirst) {
    await open(input, before);
    done = await tick();
  }
  for (const [i, q] of s.queries.entries()) {
    if (done) break;
    focus(input);
    type(input, q);
    if (await appears(i === 0 ? LIST_TIMING.firstMs : LIST_TIMING.laterMs)) done = await tick();
  }
  if (!done) type(input, '');
  await close(input);
  // Some widgets write the value only when they lose the focus.
  return done && { option: done.option, shown: comboValue(input) || done.shown };
}

/** Empties the widget (Revert all). */
export async function clearCombo(input: HTMLInputElement): Promise<void> {
  focus(input);
  if (comboBox(input) === input) {
    type(input, '');
    input.dispatchEvent(new Event('change', { bubbles: true }));
    blur(input);
    return;
  }
  press(input, 'Backspace', 8);
  await wait(30);
  await close(input);
}
