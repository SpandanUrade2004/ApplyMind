// E2E: the marks on light and dark job pages, where they are and what they say, the chip's place in the Tab order, and
// the popup's next step.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { SITE_URLS, expect, importExampleProfile, openFixture, sendToBackground, test } from './fixtures';

const FORM = (css: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Job</title><style>
  body { margin: 0; font: 15px system-ui; ${css} }
  header { position: sticky; top: 0; z-index: 5; height: 50px; background: teal; }
  form { padding: 20px; max-width: 420px; } label { display: block; margin: 18px 0 6px; }
  input:not([type=checkbox]), select, textarea { width: 100%; box-sizing: border-box; padding: 8px; background: inherit; color: inherit; border: 1px solid gray; }
  *:focus { outline: none !important; }
  .scroll { height: 90px; overflow: auto; border: 1px solid gray; padding: 0 8px; } .tall { height: 900px; }
</style></head><body><header>Acme</header><form>
  <label for="name">Full name</label><input id="name" title="As on your ID" style="color: inherit">
  <label for="notice">Notice period</label><select id="notice"><option value="">Select</option><option>Immediate</option><option>30 days</option></select>
  <label for="why">Why do you want to join us?</label><textarea id="why" aria-description="Up to 100 words"></textarea>
  <label><input type="checkbox" id="agree"> I agree to the terms and conditions</label>
  <div class="scroll"><label for="city">Current city</label><input id="city"><div class="tall"></div></div>
  <div class="tall"></div></form></body></html>`;

const marks = (page: Page) =>
  page.evaluate(() => {
    const box = (e: Element) => e.getBoundingClientRect().toJSON() as { left: number; right: number; top: number; bottom: number };
    const layer = document.querySelector('#applymind-marks')?.shadowRoot;
    const all = [...(layer?.querySelectorAll<HTMLElement>('[data-status]') ?? [])].filter((m) => m.style.display !== 'none');
    return all.map((m) => ({ status: m.dataset.status, ...box(m) }));
  });
const tip = (page: Page) => page.evaluate(() => [...(document.querySelector('#applymind-marks')?.shadowRoot?.children ?? [])].find((e) => !(e as HTMLElement).dataset.status)?.textContent ?? '');
const html = (page: Page) => page.evaluate(() => document.documentElement.outerHTML.replace(/ data-applymind-id="[^"]*"/g, ''));

for (const [name, css, needs] of [
  ['light', 'background: #fff; color: #222', 'rgb(194, 52, 44)'],
  ['dark', 'background: oklch(0.2 0.02 260); color: #eee', 'rgb(255, 143, 133)'],
] as const) {
  test(`marks on a ${name} page: at the corner, with the source, and gone after Revert all`, async ({ context, extPage }, info) => {
    await importExampleProfile(extPage);
    const url = SITE_URLS.greenhouse!;
    const file = info.outputPath('form.html');
    writeFileSync(file, FORM(css));
    const page = await openFixture(context, 'greenhouse', url, file);
    await page.setViewportSize({ width: 700, height: 640 });
    const before = await html(page);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(await sendToBackground(extPage, 'fillTab', url)).toMatchObject({ ok: true });

    // One mark per field, on its top right corner.
    await expect.poll(async () => (await marks(page)).length).toBe(5);
    const field = (await page.locator('#name').boundingBox())!;
    const [first] = await marks(page);
    expect(first!.status).toBe('filled');
    expect(Math.abs((first!.left + first!.right) / 2 - (field.x + field.width + 2))).toBeLessThan(1.5);
    expect(Math.abs((first!.top + first!.bottom) / 2 - (field.y - 2))).toBeLessThan(1.5);
    // Beside a small box, not on it.
    const box = (await page.locator('#agree').boundingBox())!;
    const consent = (await marks(page)).find((m) => m.top < box.y + 20 && m.bottom > box.y - 20)!;
    expect(consent.left >= box.x + box.width || consent.bottom <= box.y).toBe(true);
    // Colours fit the page, and the page's "outline: none !important" does not hide the line.
    await expect(page.locator('#why')).toHaveCSS('outline-color', needs);
    await page.locator('#why').focus();
    await expect(page.locator('#why')).toHaveCSS('outline-style', 'solid');

    // Focus and hover say where the value came from; typing makes room. The page's own tooltip is untouched.
    expect(await tip(page)).toMatch(/^Needs you: Open question/);
    await page.keyboard.type('x');
    expect(await tip(page)).toBe('');
    await page.keyboard.press('Backspace');
    await page.locator('#name').hover();
    await expect.poll(() => tip(page)).toBe('Filled: From your profile');
    await expect(page.locator('#name')).toHaveAttribute('title', 'As on your ID');
    await expect(page.locator('#why')).toHaveAttribute('aria-description', /^ApplyMind, needs you: /);
    await expect(page.locator('#name')).toHaveCSS('outline-color', name === 'light' ? 'rgb(28, 122, 77)' : 'rgb(92, 199, 150)');
    await page.screenshot({ path: info.outputPath(`marks-${name}.png`), clip: { x: 0, y: 80, width: 460, height: 380 } });

    // Scrolling out of a part of the page takes the mark away; scrolling the page moves it along, under the header.
    await page.locator('.scroll').evaluate((e) => (e.scrollTop = 300));
    await expect.poll(async () => (await marks(page)).length).toBe(4);
    await page.locator('.scroll').evaluate((e) => (e.scrollTop = 0));
    await expect.poll(async () => (await marks(page)).length).toBe(5);
    await page.evaluate(() => scrollTo(0, 60));
    const moved = (await page.locator('#name').boundingBox())!;
    const [now] = await marks(page);
    expect(Math.abs((now!.top + now!.bottom) / 2 - (moved.y - 2))).toBeLessThan(1.5);
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.tagName, [now!.left + 7, 25])).toBe('HEADER');
    // The layer never makes the page wider.
    await page.setViewportSize({ width: 380, height: 640 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.setViewportSize({ width: 700, height: 640 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    expect(await sendToBackground(extPage, 'revertTab', url)).toMatchObject({ ok: true, stuck: [] });
    expect(await html(page)).toBe(before);
  });
}

test('the chip comes after its field with Tab, and never covers it', async ({ context, extPage }, info) => {
  const url = 'https://www.naukri.com/applymind-test/apply';
  await importExampleProfile(extPage);
  const page = await openFixture(context, 'multiStep', url, path.resolve('tests/fixtures/multiStep/synthetic-chat.html'));
  await sendToBackground(extPage, 'fillTab', url);
  await page.locator('#next').click();
  const chip = page.locator('#applymind-assist');
  await expect(chip).toBeVisible();
  const [c, f] = [(await chip.boundingBox())!, (await page.locator('#answer').boundingBox())!];
  expect(c.y + c.height <= f.y || c.y >= f.y + f.height || c.x >= f.x + f.width || c.x + c.width <= f.x).toBe(true);
  // Nor the question, when there is room elsewhere.
  const q = await page.locator('#question').evaluate((e) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    return range.getBoundingClientRect().toJSON() as { left: number; right: number; top: number; bottom: number };
  });
  expect(c.y + c.height <= q.top || c.y >= q.bottom || c.x >= q.right || c.x + c.width <= q.left).toBe(true);
  await page.screenshot({ path: info.outputPath('chip.png'), clip: { x: 0, y: 0, width: 500, height: 160 } });

  const focused = () => page.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.textContent ?? document.activeElement?.id);
  await page.locator('#answer').focus();
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Fill this question');
  await page.keyboard.press('Shift+Tab');
  expect(await focused()).toBe('answer');
  // Once is enough: after that Tab goes on through the form.
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('save');

  // The next question makes a new offer. Leaving the chip goes on after the field.
  await page.locator('#save').click();
  await expect(chip).toBeVisible();
  await page.waitForTimeout(700); // the same box asks something else: noticed after the page has been quiet for a moment
  await page.locator('#answer').focus();
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Fill this question');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('×');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('save');
});

test('the chip fills with the keyboard alone', async ({ context, extPage }) => {
  const url = 'https://www.naukri.com/applymind-test/apply';
  await importExampleProfile(extPage);
  const page = await openFixture(context, 'multiStep', url, path.resolve('tests/fixtures/multiStep/synthetic-chat.html'));
  await sendToBackground(extPage, 'fillTab', url);
  await page.locator('#next').click();
  await expect(page.locator('#applymind-assist')).toBeVisible();
  await page.locator('#answer').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator('#answer')).toHaveValue('Immediate');
});

test('the popup says what is missing, then always offers the next step', async ({ context, extPage, extensionId }, info) => {
  const url = SITE_URLS.ashby!;
  const form = await openFixture(context, 'ashby', url, path.resolve('tests/fixtures/ashby/synthetic-application.html'));
  const tab = await extPage.evaluate(async (u) => {
    const c = (globalThis as unknown as { chrome: { tabs: { query: (q: object) => Promise<Array<{ id: number; url: string; windowId: number }>> } } }).chrome;
    const [t] = await c.tabs.query({ url: u });
    return { id: t!.id, url: t!.url, windowId: t!.windowId };
  }, url);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 320, height: 460 });
  await popup.addInitScript((t) => {
    (globalThis as unknown as { chrome: { tabs: { query: unknown } } }).chrome.tabs.query = () => Promise.resolve([t]);
  }, tab);
  const button = (name: string | RegExp) => popup.getByRole('button', { name });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(button('Add your profile')).toBeVisible();
  await expect(button('Fill this form')).toHaveCount(0);
  await popup.screenshot({ path: info.outputPath('popup-noprofile.png') });
  await importExampleProfile(extPage);

  await popup.reload();
  await expect(popup.getByText('AI is not set up')).toBeVisible();
  await popup.screenshot({ path: info.outputPath('popup-start.png') });
  await button('Fill this form').click();
  await expect(button(/^Review \d+ fields$/)).toBeVisible();
  await expect(popup.getByRole('img', { name: /^\d+ fields: \d+ filled/ })).toBeVisible();
  await expect(form.locator('#_systemfield_name')).toHaveValue('Asha Example');
  await popup.screenshot({ path: info.outputPath('popup-filled.png') });
  await popup.emulateMedia({ colorScheme: 'dark' });
  await popup.waitForTimeout(400); // colours fade over
  await popup.screenshot({ path: info.outputPath('popup-dark.png') });

  await button('Revert all').click();
  await expect(popup.getByText(/^Reverted \d+ fields\.$/)).toBeVisible();
  await expect(form.locator('#_systemfield_name')).toHaveValue('');
  await expect(button('Fill this form')).toBeVisible();

  // A fill that was cut off leaves its last step behind: that is not a running fill.
  await popup.evaluate(async (id) => {
    const c = (globalThis as unknown as { chrome: { storage: { session: { set: (v: unknown) => Promise<void> } } } }).chrome;
    await c.storage.session.set({ [`stage:${id}`]: 'Matching your answer bank…' });
  }, tab.id);
  await popup.reload();
  await expect(button('Fill this form')).toBeEnabled();
  await expect(popup.getByText('Matching your answer bank…')).toHaveCount(0);

  // Turned off on this site: says so, and turns it on again.
  await popup.evaluate(async (site) => {
    const c = (globalThis as unknown as { chrome: { storage: { local: { set: (v: unknown) => Promise<void> } } } }).chrome;
    await c.storage.local.set({ settings: { disabledFields: { [site]: ['*'] } } });
  }, new URL(url).host);
  await popup.reload();
  await expect(popup.getByText('turned off on jobs.ashbyhq.com')).toBeVisible();
  await button('Turn on for this site').click();
  await expect(button('Fill this form')).toBeVisible();
});

test('the popup still works when the profile cannot be read', async ({ context, extensionId }) => {
  const popup = await context.newPage();
  await popup.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new Error('blocked');
    };
    (globalThis as unknown as { chrome: { tabs: { query: unknown } } }).chrome.tabs.query = () => Promise.resolve([{ id: 1, url: 'https://jobs.lever.co/x', windowId: 1 }]);
  });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByRole('button', { name: 'Fill this form' })).toBeVisible();
});
