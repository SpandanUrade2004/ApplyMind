// E2E: the application log. The test plays the user and submits; ApplyMind itself never does.
import path from 'node:path';
import { SITE_URLS, expect, importExampleProfile, openFixture, sendToBackground, test } from './fixtures';

test('a submit after Fill is logged once in the Tracker, with metrics', async ({ context, extPage }) => {
  await importExampleProfile(extPage);
  const url = SITE_URLS.internshala!;
  const page = await openFixture(context, 'internshala', url, path.resolve('tests/fixtures/internshala/synthetic-application.html'));
  // Stay on the page: only the events matter here.
  await page.evaluate(() => document.addEventListener('submit', (e) => e.preventDefault()));
  const submit = () =>
    page.evaluate(() => document.querySelector('#q-city')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const rows = extPage.locator('tbody tr');
  /** "Typed or changed by you", from the application's drawer. */
  const byYou = () => extPage.getByRole('region', { name: 'Form' }).locator('dt', { hasText: 'Typed or changed by you' }).locator('+ dd');
  await extPage.evaluate(() => (location.hash = '#/tracker'));
  await expect(extPage.getByText('No applications yet')).toBeVisible();

  const filled = await sendToBackground(extPage, 'fillTab', url);
  expect(filled, filled.error).toMatchObject({ ok: true });
  await expect(rows).toHaveCount(0); // filling alone is not applying

  await submit();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('internshala.com');
  // The strip has one mark per field, and the drawer has the numbers.
  const strip = rows.first().getByRole('img', { name: /^\d+ fields: \d+ filled/ });
  await expect(strip).toBeVisible();
  const marks = await strip.locator('svg').evaluateAll((all) => all.map((m) => m.getAttribute('data-status')));
  expect(marks).toContain('filled');
  await rows.first().getByRole('link').click();
  await expect(byYou()).toHaveText('0');
  await expect(extPage.getByRole('region', { name: 'Status history' }).getByRole('listitem')).toHaveCount(1);

  // The user changes one auto-filled value and submits again: same application, new counts.
  await page.locator('#q-stipend').fill('25000');
  await submit();
  await expect(byYou()).toHaveText('1');
  await expect(rows).toHaveCount(1);
  // The changed field is no longer one that ApplyMind filled.
  const after = await rows.first().locator('td svg[data-status]').evaluateAll((all) => all.map((m) => m.getAttribute('data-status')));
  expect(after).toHaveLength(marks.length);
  expect(after.filter((m) => m === 'needs_you').length).toBe(marks.filter((m) => m === 'needs_you').length + 1);
});

test('a submit without Fill is not logged', async ({ context, extPage }) => {
  test.setTimeout(120_000);
  await importExampleProfile(extPage);
  const url = SITE_URLS.internshala!;
  const page = await openFixture(context, 'internshala', url, path.resolve('tests/fixtures/internshala/synthetic-application.html'));
  await page.evaluate(() => document.addEventListener('submit', (e) => e.preventDefault()));
  await page.locator('#q-stipend').fill('25000');
  await page.evaluate(() => document.querySelector('#q-city')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await extPage.evaluate(() => (location.hash = '#/answers'));
  await expect(extPage.locator('main li')).not.toHaveCount(0, { timeout: 90_000 }); // the flush has been handled (the first save loads the embedding model)
  await extPage.evaluate(() => (location.hash = '#/tracker'));
  await expect(extPage.getByText('No applications yet')).toBeVisible();
});

test('Mark as applied removes the pinned JD, once the application has it', async ({ context, extPage, extensionId }) => {
  await importExampleProfile(extPage);
  const url = SITE_URLS.internshala!;
  await openFixture(context, 'internshala', url, path.resolve('tests/fixtures/internshala/synthetic-application.html'));
  const tab = await extPage.evaluate(async (u) => {
    const c = (globalThis as unknown as { chrome: { tabs: { query: (q: object) => Promise<Array<{ id: number; url: string }>> } } }).chrome;
    const [t] = await c.tabs.query({ url: u });
    return { id: t!.id, url: t!.url };
  }, url);
  const panel = await context.newPage();
  await panel.addInitScript((t) => {
    (globalThis as unknown as { chrome: { tabs: { query: unknown } } }).chrome.tabs.query = () => Promise.resolve([t]);
  }, tab);
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  const markApplied = async () => {
    await panel.getByRole('button', { name: 'More actions' }).click();
    await panel.getByRole('menuitem', { name: /^Mark as applied/ }).click();
  };
  const unpin = panel.getByRole('button', { name: 'Unpin JD' });
  await panel.getByRole('tab', { name: 'Job' }).click();
  await panel.getByRole('button', { name: 'Paste JD' }).click();
  await panel.getByLabel('Job description text').fill('Product intern at Acme. Requirements: SQL, Python and clear writing. You will work with our Pune team on user research.');
  await panel.getByRole('button', { name: 'Pin this text' }).click();
  await expect(unpin).toBeVisible();

  // Nothing filled, so nothing is logged: the pin stays.
  await markApplied();
  await expect(panel.getByText('Click Fill on the application form first')).toBeVisible();
  await expect(unpin).toBeVisible();

  expect(await sendToBackground(extPage, 'fillTab', url)).toMatchObject({ ok: true });
  await markApplied();
  await expect(panel.getByText('The pinned job description was removed.')).toBeVisible();
  await expect(unpin).toHaveCount(0);

  const jd = await extPage.evaluate(
    () =>
      new Promise<unknown>((resolve) => {
        const open = indexedDB.open('applymind');
        open.onsuccess = () => {
          const all = open.result.transaction('applications').objectStore('applications').getAll();
          all.onsuccess = () => resolve(all.result.map((a: { jdText?: string }) => a.jdText));
        };
      }),
  );
  expect(jd).toEqual([expect.stringContaining('Product intern at Acme')]);
});
