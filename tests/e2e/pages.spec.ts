// E2E: Insights, What was sent, the Settings sections and quick search.
import { writeFileSync } from 'node:fs';
import type { Page, TestInfo } from '@playwright/test';
import { expect, importExampleProfile, test } from './fixtures';

const DAY = 86_400_000;
const now = Date.now();
const go = (page: Page, to: string) => page.evaluate((h) => void (location.hash = `#/${h}`), to);
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
async function shoot(page: Page, info: TestInfo, name: string): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(250); // colours fade over
    await page.screenshot({ path: info.outputPath(`${name}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}
async function restore(page: Page, info: TestInfo, tables: object): Promise<void> {
  const file = info.outputPath('seed.json');
  writeFileSync(file, JSON.stringify({ format: 'applymind-backup', version: 1, exportedAt: new Date().toISOString(), settings: {}, tables }));
  await go(page, 'settings/data');
  await page.getByLabel('Backup file').setInputFiles(file);
  await expect(page.getByText('Restored')).toBeVisible();
}
const app = (i: number, over: object = {}) => ({
  id: `a${i}`, company: `Company ${i}`, role: 'Data Intern', site: ['internshala.com', 'jobs.lever.co'][i % 2], url: `https://jobs.lever.co/c${i}/1/apply`, appliedOn: now - (i + 1) * 5 * DAY, status: 'applied',
  track: 'product', fieldsTotal: 10, fieldsAutoFilled: 7, fieldsUserEdited: 3, fillDurationSec: 240 + i * 10, ...over,
});
const request = (id: string, over: object = {}) => ({
  id, timestamp: now - Number(id.slice(1)) * 60_000, provider: 'groq', model: 'fast-model', task: 'draft_open_answers', promptVersion: '1.6.0',
  promptText: 'You draft short answers. Keep {NAME} as it is.\n\n---\n\nQuestion: Why us?\nEarlier answer: I am {NAME}, write to {EMAIL}.', responseText: '{"text":"Hello from {NAME}"}', durationMs: 1200, ok: true, ...over,
});

test('Insights leads with what changed; What was sent is grouped by form', async ({ extPage: page }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await importExampleProfile(page);
  await go(page, 'insights');
  await expect(page.getByText('No applications yet')).toBeVisible();
  await restore(page, info, {
    applications: Array.from({ length: 10 }, (_, i) => app(i, i === 1 ? { status: 'interview', statusHistory: [{ status: 'applied', at: now - 10 * DAY }, { status: 'interview', at: now - DAY }] } : {})),
    requestLog: [
      request('r1', { form: 'jobs.lever.co/c0/1', formName: 'Intern at Company 0' }),
      request('r2', { form: 'jobs.lever.co/c0/1', task: 'classify_fields', ok: false, error: 'Groq is busy right now.', promptText: 'Sort.\n\n---\n\n[{"label":"Shift?"}]' }),
      request('r3', { form: 'jobs.example.com/apply/9', formName: 'APM at Never Sent' }),
      request('r4', { task: 'test_connection', promptText: 'Reply with the single word: ok', responseText: 'ok' }),
      request('r5'),
    ],
  });
  await go(page, 'insights');
  const changed = page.getByRole('region', { name: 'What changed' });
  await expect(changed.getByRole('listitem')).toHaveCount(4);
  await expect(changed).toContainText('You sent 5 applications in the last 4 weeks');
  await expect(changed).toContainText('1 application reached an assessment, interview or offer');
  expect((await changed.boundingBox())!.y).toBeLessThan((await page.getByRole('region', { name: 'Applications per week' }).boundingBox())!.y);
  await expect(page.locator('.recharts-bar-rectangle').first()).toBeAttached();
  await expect(page.getByRole('region', { name: 'Moved forward, by site' })).toContainText('0% (0 of 5)'); // no bar, but still a number
  await shoot(page, info, 'insights');

  await go(page, 'sent');
  const groups = page.getByRole('list', { name: 'Requests by form' }).locator(':scope > li');
  await expect(groups).toHaveCount(4);
  await expect(groups.nth(0)).toContainText('Data Intern at Company 0'); // named by the application it became
  await expect(groups.nth(0)).toContainText('2 requests, 1 failed · Held back: your name, email');
  await expect(groups.nth(1)).toContainText('APM at Never Sent');
  await expect(groups.nth(2)).toContainText('Connection tests');
  await expect(groups.nth(3)).toContainText('Earlier');
  await groups.nth(0).locator('summary').click();
  await groups.nth(0).getByText('Drafting an answer').click();
  const sent = groups.nth(0).getByLabel('Sent', { exact: true });
  await expect(sent.locator('mark')).toHaveCount(2);
  await expect(sent).toContainText('Question: Why us?');
  await expect(sent).not.toContainText('You draft short answers'); // the instructions are apart
  await groups.nth(0).getByText('Instructions sent with it').click();
  await expect(groups.nth(0).getByLabel('Instructions')).toContainText('You draft short answers');
  await expect(groups.nth(0).getByRole('link', { name: 'Open the application' })).toHaveAttribute('href', '#/tracker/a0');
  await expect(page.getByRole('region', { name: 'Provider health' })).toContainText('75%');
  await shoot(page, info, 'sent');
  await page.setViewportSize({ width: 760, height: 800 });
  for (const id of ['insights', 'sent', 'resumes']) {
    await go(page, id);
    await page.waitForTimeout(150);
    expect(await fits(page), id).toBe(true);
    await page.screenshot({ path: info.outputPath(`narrow-${id}.png`), fullPage: true });
  }
});

test('Settings: AI in three steps, the rest applies at once', async ({ extPage: page }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await go(page, 'settings');
  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  await expect(nav.getByRole('link', { name: 'AI Not set up' })).toHaveAttribute('aria-current', 'true');
  const step = (n: number) => page.getByRole('listitem', { name: new RegExp(`^Step ${n}`) });
  await page.getByLabel('Provider', { exact: true }).selectOption('groq');
  await expect(step(2).getByRole('link', { name: 'Get a key from Groq' })).toHaveAttribute('href', 'https://console.groq.com/keys');
  await page.getByLabel('API key', { exact: true }).fill('test-key');
  await page.getByLabel('Model', { exact: true }).fill('fast-model');
  await expect(step(2).getByLabel('Done')).toBeVisible();
  await expect(page.getByText('Not saved yet')).toBeVisible();
  await expect(page.getByLabel('Provider', { exact: true })).not.toContainText('key saved');
  await shoot(page, info, 'settings-ai');

  // Another section would lose it, so it asks.
  await nav.getByRole('link', { name: 'Matching' }).click();
  const ask = page.getByRole('dialog', { name: 'Leave this page?' });
  await expect(ask).toContainText('You have not saved your AI settings');
  await ask.getByRole('button', { name: 'Save and leave' }).click();
  await expect(page.getByRole('heading', { name: 'Matching' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'AI', exact: true })).toBeVisible();

  const settings = () =>
    page.evaluate(async () => (await (globalThis as unknown as { chrome: { storage: { local: { get: (k: string) => Promise<{ settings: Record<string, unknown> }> } } } }).chrome.storage.local.get('settings')).settings);
  expect(await settings()).toMatchObject({ provider: 'groq', model: 'fast-model', apiKey: 'test-key' });

  // Saved as typed; a value that cannot work is not, and goes away again.
  const suggest = page.getByLabel('Suggest a saved answer');
  await suggest.fill('0.6');
  await expect.poll(async () => (await settings()).suggestThreshold).toBe(0.6);
  await suggest.fill('0.95');
  await expect(page.getByText('Keep this at or below 0.85.')).toBeVisible();
  await shoot(page, info, 'settings-matching');
  await suggest.blur();
  await expect(suggest).toHaveValue('0.6');
  await page.getByRole('button', { name: 'Use the recommended values' }).click();
  await expect(suggest).toHaveValue('0.7');
  await page.getByRole('switch', { name: /Offer to fill new questions/ }).click();
  await expect.poll(async () => (await settings()).assistMode).toBe(false);
  expect(await settings()).toMatchObject({ apiKey: 'test-key', suggestThreshold: 0.7 }); // nothing else was touched

  await nav.getByRole('link', { name: 'Sites' }).click();
  const site = page.getByLabel('Turn off on a site');
  await site.fill('nonsense');
  await site.press('Enter');
  await expect(page.getByText('Enter an address like jobs.example.com.')).toBeVisible();
  await site.fill('https://jobs.lever.co/acme/1');
  await site.press('Enter');
  await expect(page.getByRole('region', { name: 'Turned off' }).getByRole('listitem')).toHaveText('jobs.lever.coTurn on');
  await shoot(page, info, 'settings-sites');
  await page.getByRole('button', { name: 'Turn on for jobs.lever.co' }).click();
  await expect(page.getByText('No sites. You can turn one off here')).toBeVisible();

  await nav.getByRole('link', { name: 'Data' }).click();
  await shoot(page, info, 'settings-data');
  await page.setViewportSize({ width: 760, height: 800 });
  for (const id of ['ai', 'matching', 'appearance', 'sites', 'data']) {
    await go(page, `settings/${id}`);
    await expect(nav.locator('[aria-current]')).toHaveAttribute('href', `#/settings/${id}`);
    expect(await fits(page), id).toBe(true);
    await page.screenshot({ path: info.outputPath(`narrow-settings-${id}.png`), fullPage: true });
  }

  // Everything deleted: the page follows.
  await page.getByRole('button', { name: 'Clear all data' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete everything' }).click();
  await expect(page.getByText('Everything was deleted.')).toBeVisible();
  await go(page, 'settings/ai');
  await expect(page.getByLabel('API key', { exact: true })).toHaveValue('');
});

test('quick search goes to any page, application or answer from the keyboard', async ({ extPage: page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await importExampleProfile(page);
  await restore(page, info, {
    applications: [app(0, { company: 'Acme' }), app(1, { company: 'Globex', role: 'Product Manager' })],
    answers: [{ id: 'q/1', question: 'Do you own a laptop?', fieldType: 'unknown', embedding: [], embeddingModel: '', answer: 'Yes, from Acme', type: 'semi_fixed', locked: false, draftOnly: false, needsConfirm: false, timesUsed: 1, lastUsed: now, sourceSite: 'x', createdAt: now, updatedAt: now }],
  });
  const dialog = page.getByRole('dialog', { name: 'Search' });
  const box = dialog.getByRole('combobox');
  const options = dialog.getByRole('option');
  await page.keyboard.press('Control+k');
  await expect(box).toBeFocused();
  await expect(options).toHaveCount(8); // the pages
  await page.keyboard.type('acme');
  await expect(options).toHaveCount(2); // the application, and the answer that mentions it
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await shoot(page, info, 'search');
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('article', { name: 'Do you own a laptop?' })).toBeVisible();

  // An application opens its drawer; while that is open, the shortcut leaves it alone.
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('globex');
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: 'Product Manager at Globex' });
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press('Escape');

  // A section, by a word that is not in its name.
  await page.getByRole('button', { name: 'Search' }).click();
  await page.keyboard.type('dark');
  await expect(options).toHaveText(['AppearanceSettings']);
  await options.first().click();
  await expect(page).toHaveURL(/#\/settings\/appearance$/);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('zzz');
  await expect(dialog.getByRole('status')).toHaveText('Nothing found for “zzz”.');
  await page.keyboard.press('Escape');

  // Closed and opened again at once: each key counts, however fast.
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Control+k');
    await page.keyboard.press('Escape');
  }
  await page.keyboard.press('Control+k');
  await expect(box).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // It asks before unsaved edits are lost, like any other way out.
  await go(page, 'profile');
  await page.getByLabel('City', { exact: true }).fill('Mumbai');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('insights');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Leave this page?' })).toBeVisible();
});
