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
  return chosen.join(', ');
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
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.click();
}

/** The options on screen: from the listbox the input points to, or the site's own selector for its list. */
function openOptions(input: HTMLElement, selector?: string): HTMLElement[] {
  const doc = input.ownerDocument;
  if (selector) return [...doc.querySelectorAll<HTMLElement>(selector)];
  const id = input.getAttribute('aria-controls') ?? input.getAttribute('aria-owns');
  const list = id ? doc.getElementById(id) : null;
  return list ? [...list.querySelectorAll<HTMLElement>('[role="option"]')].filter((o) => o.getAttribute('aria-disabled') !== 'true') : [];
}

async function waitForOptions(input: HTMLElement, ms: number, selector?: string): Promise<HTMLElement[]> {
  const start = performance.now();
  for (;;) {
    const found = openOptions(input, selector);
    const spent = performance.now() - start;
    if (found.length || spent >= ms || (spent > NOTHING_FOUND_MS && saysNothingFound(input))) return found;
    await wait(POLL_MS);
  }
}

const POLL_MS = 10;
/** A list may say "No options" for a moment before the site's answer arrives. */
const NOTHING_FOUND_MS = 800;
function saysNothingFound(input: HTMLElement): boolean {
  const id = input.getAttribute('aria-controls') ?? input.getAttribute('aria-owns');
  const list = id ? input.ownerDocument.getElementById(id) : null;
  return !!list && /^no (options|results?|match(es)?|locations?|items?)\b/i.test(text(list));
}

/** Waits until the widget shows a change, instead of a fixed time. */
async function changed(input: HTMLInputElement, before: string, ms: number): Promise<void> {
  for (const start = performance.now(); comboValue(input) === before && performance.now() - start < ms; ) await wait(POLL_MS);
}

async function open(input: HTMLInputElement): Promise<HTMLElement[]> {
  focus(input);
  if (!openOptions(input).length) mouse(comboBox(input));
  return waitForOptions(input, 250);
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

/** A widget may show only part of the option it was given: Greenhouse's country box turns "India +91" into "+91". */
function showsPick(shown: string, value: string, before: string): boolean {
  if (shown === value) return true;
  return shown !== '' && shown !== before && ` ${value} `.includes(` ${shown} `);
}

export async function pickCombo(input: HTMLInputElement, value: string): Promise<boolean> {
  const before = comboValue(input);
  const option = (await open(input)).find((o) => text(o) === value);
  if (option) {
    mouse(option);
    await changed(input, before, 150);
  }
  await close(input);
  return showsPick(comboValue(input), value, before);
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

/**
 * Types into a typeahead and picks the matching suggestion. Without one the box is emptied again: the site would
 * throw away (or refuse) text that was not picked from its list. Returns the text of the pick.
 */
export async function pickTypeahead(input: HTMLInputElement, value: string, selector?: string, timeoutMs = 2500): Promise<string | undefined> {
  focus(input);
  type(input, value);
  const options = await waitForOptions(input, timeoutMs, selector);
  const want = bestSuggestion(options.map(text), value);
  const option = want === undefined ? undefined : options.find((o) => text(o) === want);
  if (option) {
    const typed = comboValue(input);
    mouse(option);
    await changed(input, typed, 150);
  }
  const shown = comboValue(input);
  if (option && shown) {
    blur(input);
    return shown;
  }
  type(input, '');
  await close(input);
  return undefined;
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
