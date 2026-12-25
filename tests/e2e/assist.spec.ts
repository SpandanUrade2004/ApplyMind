// E2E: Assist mode on a form that asks one question at a time, the shortcut's badge, and what is kept from content scripts.
import path from 'node:path';
import { expect, importExampleProfile, openFixture, sendToBackground, test } from './fixtures';

const URL = 'https://www.naukri.com/applymind-test/apply';
const FILE = path.resolve('tests/fixtures/multiStep/synthetic-chat.html');

test('offers new questions one by one, fills only on click, and learns the last one', async ({ context, extPage, serviceWorker }) => {
  test.setTimeout(120_000);
  await importExampleProfile(extPage);
  const page = await openFixture(context, 'multiStep', URL, FILE);
  const chip = page.locator('#applymind-assist');
  const answer = page.locator('#answer');

  // Nothing is offered on a page where the user has not used Fill.
  await page.locator('#next').click();
  await page.waitForTimeout(900);
  await expect(chip).toHaveCount(0);
  await page.reload();

  expect(await sendToBackground(extPage, 'fillTab', URL)).toMatchObject({ ok: true });
  await expect(page.locator('#email')).toHaveValue('asha@example.com');
  await expect(chip).toHaveCount(0);

  await page.locator('#next').click();
  await expect(chip.getByText('Fill this question')).toBeVisible();
  await expect(answer).toHaveValue(''); // offered, not filled
  // A script on the page cannot press the button.
  await page.evaluate(() => document.querySelector('#applymind-assist')!.shadowRoot!.querySelector('button')!.click());
  await page.waitForTimeout(300);
  await expect(answer).toHaveValue('');
  await chip.getByText('Fill this question').click();
  await expect(answer).toHaveValue('Immediate');
  await expect(chip).toHaveCount(0);

  // The same box now asks something else: offered again, with the right answer.
  await page.locator('#save').click();
  await chip.getByText('Fill this question').click();
  await expect(answer).toHaveValue('6');

  // A question only the user can answer is typed by hand and learned, although its box is gone when it is saved.
  await page.locator('#save').click();
  await expect(chip).toBeVisible();
  await chip.getByRole('button', { name: 'Dismiss' }).click();
  await expect(chip).toHaveCount(0);
  await answer.fill('Notion');
  await page.locator('#save').click();
  await expect(page.locator('#thanks')).toBeVisible();

  const state = await serviceWorker.evaluate(async () => {
    const c = (globalThis as unknown as { chrome: { storage: { session: { get: (k: null) => Promise<Record<string, unknown>> } } } }).chrome;
    const all = await c.storage.session.get(null);
    return all[Object.keys(all).find((k) => k.startsWith('fill:'))!] as { items: Array<{ label: string; value?: string }> };
  });
  expect(state.items.map((i) => [i.label, i.value])).toEqual([
    ['Email', 'asha@example.com'],
    ['What is your notice period?', 'Immediate'],
    ['Expected CTC (in LPA)', '6'],
  ]);

  const saved = await extPage.evaluate(async (url) => {
    const c = (globalThis as unknown as { chrome: { tabs: { query: (q: object) => Promise<Array<{ id: number }>> }; runtime: { sendMessage: (m: object) => Promise<unknown> } } }).chrome;
    const [tab] = await c.tabs.query({ url });
    return c.runtime.sendMessage({ type: 'saveAnswersTab', tabId: tab!.id });
  }, URL);
  expect(saved).toMatchObject({ ok: true, created: 1 });
  await extPage.evaluate(() => (location.hash = '#/answers'));
  await expect(extPage.locator('main')).toContainText('Which tool do you use to plan your day?');
  await expect(extPage.locator('main')).toContainText('Notion');
});

test('the toolbar badge counts what needs you, and content scripts cannot read the API key', async ({ context, extPage, serviceWorker }) => {
  await importExampleProfile(extPage);
  const page = await openFixture(context, 'multiStep', URL, FILE);
  await page.locator('#next').click();
  await sendToBackground(extPage, 'fillTab', URL);
  const res = await serviceWorker.evaluate(async (url) => {
    const c = (globalThis as unknown as { chrome: any }).chrome; // eslint-disable-line @typescript-eslint/no-explicit-any -- extension API inside the worker
    const [tab] = await c.tabs.query({ url });
    await c.storage.local.set({ settings: { apiKey: 'test-key' } });
    const [read] = await c.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        try {
          return JSON.stringify(await (globalThis as unknown as { chrome: any }).chrome.storage.local.get(null)); // eslint-disable-line @typescript-eslint/no-explicit-any
        } catch {
          return 'refused';
        }
      },
    });
    return { badge: await c.action.getBadgeText({ tabId: tab.id }), read: read.result, commands: (await c.commands.getAll()).map((x: { name: string }) => x.name) };
  }, URL);
  expect(res.badge).toBe('✓');
  expect(res.read).toBe('refused');
  expect(res.commands).toContain('fill-form');
});
