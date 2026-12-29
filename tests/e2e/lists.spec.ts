// E2E: long dropdowns whose options load a second after typing are ticked, not left for review.
import path from 'node:path';
import { SITE_URLS, expect, importExampleProfile, openFixture, sendToBackground, test } from './fixtures';

test('waits for the right option in a long list and ticks it, however the country is written', async ({ context, extPage }) => {
  await importExampleProfile(extPage);
  const url = SITE_URLS.lever!;
  const page = await openFixture(context, 'lateList', url, path.resolve('tests/fixtures/lateList/synthetic-lists.html'));
  const status = (id: string) => page.locator(`#${id}`).getAttribute('data-applymind-status');
  const picked = (id: string) => page.locator(`#${id}`).getAttribute('data-picked');

  expect(await sendToBackground(extPage, 'fillTab', url)).toMatchObject({ ok: true });
  expect([await picked('code'), await status('code')]).toEqual(['IND (+91)', 'filled']);
  expect([await picked('country'), await status('country')]).toEqual(['IND (+91)', 'filled']); // found by its code: this list has no "India"
  expect([await picked('home'), await status('home')]).toEqual(['India', 'filled']); // not the British Indian Ocean Territory
  expect([await picked('city'), await status('city')]).toEqual(['Pune, Maharashtra, India', 'suggested']); // a place of that name: worth a look
  // The profile says India, the list says Indian. The address does not prove it, so it is marked for a check.
  expect([await picked('citizen'), await status('citizen')]).toEqual(['Indian', 'suggested']);
  // Not on the list: the text stays, marked for a check.
  expect([await picked('college'), await status('college')]).toEqual([null, 'suggested']);
  await expect(page.locator('#college')).not.toHaveValue('');
  await expect(page.locator('#phone')).toHaveValue('9000000000');
  expect(await page.evaluate(() => (window as unknown as { __submitted?: boolean }).__submitted ?? false)).toBe(false);

  expect(await sendToBackground(extPage, 'revertTab', url)).toMatchObject({ ok: true, stuck: [] });
  for (const id of ['first', 'code', 'phone', 'country', 'home', 'city', 'citizen', 'college']) await expect(page.locator(`#${id}`)).toHaveValue('');
});
