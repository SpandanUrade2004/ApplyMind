// @vitest-environment jsdom
// Review shortcuts: Enter, E and the arrows work on the page itself, and never where the focus needs those keys.
import { beforeEach, describe, expect, it } from 'vitest';
import { reviewAction, type ReviewAction } from '@/lib/reviewKeys';

let got: ReviewAction | undefined;
beforeEach(() => {
  document.body.innerHTML = `<h2 id="heading" tabindex="-1">Question</h2>
    <input id="input"><input id="radio" type="radio"><textarea id="textarea"></textarea><textarea id="draft" data-draft></textarea>
    <select id="select"><option>A</option></select><button id="button"><span id="in-button">Skip</span></button>
    <div id="editable" contenteditable="true"><b id="in-editable">x</b></div><div id="empty-editable" contenteditable=""></div>
    <div id="not-editable" contenteditable="false"></div>`;
});
function press(id: string, key: string, init: KeyboardEventInit = {}): ReviewAction | undefined {
  got = undefined;
  const listen = (e: KeyboardEvent) => (got = reviewAction(e));
  document.addEventListener('keydown', listen);
  document.getElementById(id)!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  document.removeEventListener('keydown', listen);
  return got;
}

describe('reviewAction', () => {
  it('Enter accepts, E edits, arrows move', () => {
    const keys = ['Enter', 'e', 'E', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'a'];
    expect(keys.map((k) => press('heading', k))).toEqual(['accept', 'edit', 'edit', 'next', 'next', 'previous', 'previous', undefined]);
    expect(press('not-editable', 'Enter')).toBe('accept');
  });

  it.each(['input', 'radio', 'textarea', 'draft', 'select', 'button', 'in-button', 'editable', 'in-editable', 'empty-editable'])('does nothing in %s', (id) => {
    for (const key of ['Enter', 'e', 'ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown']) expect(press(id, key)).toBeUndefined();
  });

  it('in a draft, Cmd or Ctrl with Enter accepts; plain Enter is a new line', () => {
    expect(press('draft', 'Enter', { metaKey: true })).toBe('accept');
    expect(press('draft', 'Enter', { ctrlKey: true })).toBe('accept');
    expect(press('draft', 'Enter')).toBeUndefined();
    for (const id of ['input', 'textarea', 'select', 'button', 'heading']) expect(press(id, 'Enter', { ctrlKey: true })).toBeUndefined();
  });

  it('leaves browser shortcuts, held keys and text composition alone', () => {
    expect(press('heading', 'e', { ctrlKey: true })).toBeUndefined();
    expect(press('heading', 'ArrowLeft', { altKey: true })).toBeUndefined();
    expect(press('heading', 'Enter', { repeat: true })).toBeUndefined();
    expect(press('draft', 'Enter', { ctrlKey: true, repeat: true })).toBeUndefined();
    expect(press('heading', 'ArrowRight', { repeat: true })).toBe('next');
    expect(press('heading', 'Enter', { isComposing: true })).toBeUndefined();
  });
});
