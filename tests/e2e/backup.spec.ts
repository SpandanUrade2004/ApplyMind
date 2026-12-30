// E2E: export from one browser profile, restore in a fresh one (what moving the extension folder needs).
import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { EXTENSION_PATH, expect, importExampleProfile, test } from './fixtures';

const FIXED_ID = 'cmegflfinjgmlhpiogmnomokiijcjbfb';

test('a backup restores everything except API keys in a fresh browser profile', async ({ extPage, extensionId }, info) => {
  expect(extensionId).toBe(FIXED_ID); // the same wherever the folder is
  await importExampleProfile(extPage);
  await extPage.evaluate(() => (location.hash = '#/settings'));
  await extPage.getByPlaceholder('model id', { exact: true }).fill('my-model');
  await extPage.getByPlaceholder('paste your key').fill('SECRET-KEY-123');
  await extPage.getByRole('button', { name: 'Save', exact: true }).click();
  await extPage.getByText('Saved.').waitFor();

  await extPage.evaluate(() => (location.hash = '#/settings/data'));
  const [download] = await Promise.all([extPage.waitForEvent('download'), extPage.getByRole('button', { name: 'Export backup' }).click()]);
  const file = info.outputPath('backup.json');
  await download.saveAs(file);
  expect(readFileSync(file, 'utf8')).not.toContain('SECRET-KEY-123');

  const fresh = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`],
  });
  try {
    const page = await fresh.newPage();
    await page.goto(`chrome-extension://${FIXED_ID}/dashboard.html#/settings/data`);
    await page.getByLabel('Backup file').setInputFiles(file);
    await expect(page.getByText('Restored your profile')).toBeVisible();
    await page.evaluate(() => (location.hash = '#/settings/ai'));
    await expect(page.getByPlaceholder('model id', { exact: true })).toHaveValue('my-model');
    await page.evaluate(() => (location.hash = '#/profile'));
    await expect(page.locator('input[value="Asha Example"]').first()).toBeVisible();
  } finally {
    await fresh.close();
  }
});
