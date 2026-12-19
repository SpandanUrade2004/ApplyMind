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
  const byYou = () => rows.first().locator('td').nth(6);
  await extPage.evaluate(() => (location.hash = '#/tracker'));
  await expect(extPage.getByText('No applications yet')).toBeVisible();

  const filled = await sendToBackground(extPage, 'fillTab', url);
  expect(filled, filled.error).toMatchObject({ ok: true });
  await expect(rows).toHaveCount(0); // filling alone is not applying

  await submit();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('internshala.com');
  await expect(byYou()).toHaveText('0');

  // The user changes one auto-filled value and submits again: same application, new counts.
  await page.locator('#q-stipend').fill('25000');
  await submit();
  await expect(byYou()).toHaveText('1');
  await expect(rows).toHaveCount(1);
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
