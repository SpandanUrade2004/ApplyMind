// @vitest-environment jsdom
// The marks on the job page: colours that fit the page, nothing left behind, and a chip that never covers its field.
import { beforeEach, describe, expect, it } from 'vitest';
import { placesBeside } from '@/lib/assist';
import { Filler } from '@/lib/filler';
import { themeBehind } from '@/lib/pageMarks';
import { scan } from '@/lib/scanner';

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('themeBehind', () => {
  const at = (html: string) => {
    document.body.innerHTML = html;
    return themeBehind(document.querySelector('input')!);
  };
  it('looks at what the field stands on, not at the field', () => {
    expect(at('<div style="background-color:#111"><input style="background-color:#fff"></div>')).toBe('dark');
    expect(at('<div style="background-color:#111"><div style="background-color:#fff"><input></div></div>')).toBe('light');
  });
  it('looks through see-through layers, and reads the text on pictures', () => {
    expect(at('<div style="background-color:rgb(20, 20, 30)"><div style="background-color:rgba(255, 255, 255, 0.1)"><input></div></div>')).toBe('dark');
    expect(at('<div style="background-image:url(x.png);color:#fff"><input></div>')).toBe('dark');
    expect(at('<input>')).toBe('light');
  });
});

it('reverting puts back the page’s own styles and description', async () => {
  document.body.innerHTML = `
    <label for="a">City</label><input id="a" style="color: red; outline: 3px solid blue !important; outline-offset: 5px;" aria-description="Where you live" title="Your city">
    <label for="b">State</label><input id="b">`;
  const before = document.body.innerHTML;
  const { fields, handles } = scan(document);
  const filler = new Filler();
  for (const f of fields) {
    await filler.setValue(handles.get(f.fieldId)!, 'Pune');
    filler.highlight(handles.get(f.fieldId)!, 'suggested', 'answer bank');
    filler.highlight(handles.get(f.fieldId)!, 'filled', 'Accepted by you');
  }
  const a = document.querySelector<HTMLElement>('#a')!;
  expect(a.style.outline).toContain('1.5px solid');
  expect(a.getAttribute('aria-description')).toBe('ApplyMind, filled: Accepted by you');
  expect(a.title).toBe('Your city');
  const layer = document.getElementById('applymind-marks')!;
  expect([...layer.shadowRoot!.querySelectorAll<HTMLElement>('[data-status]')].map((m) => m.dataset.status)).toEqual(['filled', 'filled']);

  await filler.revertAll();
  document.querySelectorAll('[data-applymind-id]').forEach((e) => e.removeAttribute('data-applymind-id'));
  expect(document.body.innerHTML).toBe(before);
  expect(a.style.getPropertyPriority('outline')).toBe('important');
  expect(layer.isConnected).toBe(false);
});

describe('placesBeside', () => {
  const [w, h, W, H] = [160, 32, 800, 600];
  const box = (top: number, bottom: number, left = 100, right = 500) => ({ top, bottom, left, right });
  const sides = (r: ReturnType<typeof box>) => placesBeside(r, w, h, W, H).map((p) => p.side);
  it('offers every side with room, above first', () => {
    expect(sides(box(200, 240, 300, 500))).toEqual(['above', 'right', 'below', 'left']);
    expect(sides(box(10, 50))).toEqual(['right', 'below']);
    expect(sides(box(10, 590, 10, 790))).toEqual([]);
    expect(sides(box(700, 740))).toEqual(['edge']);
  });
  it('never covers the field, wherever the page is scrolled to', () => {
    for (let top = -900; top < 900; top += 7) {
      for (const height of [14, 40, 300, 900]) {
        const r = box(top, top + height, 200, 560);
        for (const at of placesBeside(r, w, h, W, H)) {
          const apart = at.top + h <= r.top || at.top >= r.bottom || at.left >= r.right || at.left + w <= r.left;
          expect(apart, `field ${top}–${top + height}, chip ${JSON.stringify(at)}`).toBe(true);
          expect(at.top).toBeGreaterThanOrEqual(0);
          expect(at.top + h).toBeLessThanOrEqual(H);
        }
      }
    }
  });
});
