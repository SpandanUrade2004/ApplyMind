// E2E: Home, and the rebuilt Tracker (drawer, follow-ups, adding by hand, board), on made-up data.
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page, TestInfo } from '@playwright/test';
import { expect, importExampleProfile, test } from './fixtures';

const DAY = 24 * 60 * 60_000;
const day = (n: number) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 9).getTime();
};
const F = 'filled', S = 'suggested', N = 'needs_you', K = 'skipped';
const row = (id: string, role: string, company: string, extra: object = {}) => ({
  id, company, role, site: 'job-boards.greenhouse.io', url: `https://job-boards.greenhouse.io/x/jobs/${id}`, appliedOn: Date.now() - Number(id.slice(1)) * DAY,
  status: 'applied', fieldsTotal: 10, fieldsAutoFilled: 7, fieldsUserEdited: 3, fillDurationSec: 240, ...extra,
});
const APPS = [
  row('a1', 'Data Analyst Intern', 'Globex', { marks: [F, F, F, N], followUpOn: day(-2) }),
  row('a2', 'AI Engineer Intern', 'Acme', {
    status: 'interview', marks: [F, F, S, F, K, ...Array(20).fill(F), N, N], followUpOn: day(0), jdText: 'Build things with Python.', matchScore: 71, notes: 'Call Asha',
    statusHistory: [{ status: 'applied', at: Date.now() - 2 * DAY }, { status: 'interview', at: Date.now() - DAY }],
  }),
  row('a3', 'Associate Product Manager with a very long title that does not fit in one line of any table', 'Initech International Private Limited', { followUpOn: day(5) }),
  row('a4', 'Data Scientist', 'Umbrella', { status: 'rejected' }),
  row('a5', 'ML Intern', 'Hooli', { status: 'offer', marks: [F, F, F, F] }),
  row('a6', 'Old one', 'Vandelay', { status: 'ghosted' }),
];

async function restore(page: Page, info: TestInfo, applications: object[], profile: object[] = []): Promise<void> {
  const file = info.outputPath('seed.json');
  writeFileSync(file, JSON.stringify({ format: 'applymind-backup', version: 1, exportedAt: new Date().toISOString(), settings: {}, tables: { applications, profile } }));
  await go(page, 'settings/data');
  await page.getByLabel('Backup file').setInputFiles(file);
  await expect(page.getByText('Restored')).toBeVisible();
}
const go = (page: Page, to: string) => page.evaluate((h) => void (location.hash = `#/${h}`), to);

async function shoot(page: Page, info: TestInfo, name: string): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(250); // colours fade over
    await page.screenshot({ path: info.outputPath(`${name}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}
/** Nothing is wider than the window. */
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test('Home: first run, then what to do today', async ({ extPage: page, extensionId }, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible(); // the page the dashboard opens on
  const steps = page.getByRole('region', { name: 'Get started' }).getByRole('listitem');
  await expect(steps).toHaveCount(3);
  await expect(steps.filter({ hasText: 'done' })).toHaveCount(0);
  await shoot(page, info, 'home-first-run');
  await page.getByRole('link', { name: 'Add your profile' }).click();
  await importExampleProfile(page);
  await go(page, 'home');
  await expect(steps.first()).toContainText('done');

  // An application added by hand is not a filled form.
  await restore(page, info, [{ ...row('a9', 'By hand', 'Stark'), manual: true }]);
  await go(page, 'home');
  await expect(steps).toHaveCount(3);

  await restore(page, info, APPS);
  await go(page, 'home');
  await expect(page.getByRole('region', { name: 'Get started' })).toHaveCount(0);
  const due = page.getByRole('region', { name: 'Follow up today' });
  await expect(due.getByRole('listitem')).toHaveCount(2);
  await expect(due.getByRole('listitem').first()).toContainText('Globex'); // waiting longest
  await expect(page.getByRole('region', { name: 'Recent applications' }).getByRole('listitem')).toHaveCount(5);
  // What to do today shows without scrolling.
  expect((await due.boundingBox())!.y + (await due.boundingBox())!.height).toBeLessThan(720);
  await shoot(page, info, 'home');

  // What the profile is missing, in plain words.
  const example = JSON.parse(readFileSync('data/profile.example.json', 'utf8'));
  example.identity.email = 'TODO';
  delete example.screeningDefaults.expectedStipendMonthlyInr;
  await restore(page, info, [], [{ ...example, id: 'me', updatedAt: 1 }]);
  await go(page, 'home');
  const gaps = page.getByRole('region', { name: 'Your profile is missing 2 things' });
  await expect(gaps.getByRole('listitem')).toHaveText(['Contact, email', 'Job preferences, expected monthly stipend']);
  await expect(gaps.getByRole('link', { name: 'Finish profile' })).toHaveAttribute('href', '#/profile');
  await shoot(page, info, 'home-gaps');

  // Done and In 3 days take the row off the list; both can be undone.
  await due.getByRole('button', { name: 'Done: Data Analyst Intern at Globex' }).click();
  await expect(due.getByRole('listitem')).toHaveCount(1);
  await due.getByRole('button', { name: 'In 3 days: AI Engineer Intern at Acme' }).click();
  await expect(due).toContainText('Nothing to follow up today. Next: AI Engineer Intern at Acme');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(due.getByRole('listitem')).toHaveCount(2);

  // A name opens the application's drawer in the Tracker; Back returns.
  await due.getByRole('link', { name: 'AI Engineer Intern at Acme' }).click();
  await expect(page.getByRole('dialog', { name: 'AI Engineer Intern at Acme' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
});

test('Tracker: five columns, drawer, follow-ups', async ({ extPage: page }, info) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await restore(page, info, APPS);
  await go(page, 'tracker');
  await expect(page.locator('thead th')).toHaveText(['Role and company', 'Status', 'Applied', 'Form', 'Follow up']);
  await expect(page.locator('tbody tr')).toHaveCount(6);
  expect(await page.locator('table').evaluate((t) => t.scrollWidth <= t.parentElement!.clientWidth)).toBe(true); // a small laptop window
  expect(await fits(page)).toBe(true);
  const globex = page.locator('tbody tr', { hasText: 'Globex' });
  const acme = page.locator('tbody tr', { hasText: 'Acme' });
  await expect(globex.getByRole('img', { name: '4 fields: 3 filled, 0 suggested, 1 left to you' })).toBeVisible();
  await expect(page.locator('tbody tr', { hasText: 'Umbrella' })).toContainText('7 of 10 filled'); // from before v2.0
  await shoot(page, info, 'tracker');

  // Follow-up from the row, with the keyboard.
  await globex.getByRole('button', { name: /^Follow-up: .*, due$/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'In 3 days' })).toBeFocused();
  await shoot(page, info, 'tracker-menu');
  await page.keyboard.press('Enter');
  await expect(globex.getByRole('button', { name: /^Follow-up: / })).not.toHaveAccessibleName(/due/);
  await globex.getByRole('button', { name: /^Follow-up: / }).click();
  await page.getByRole('menuitem', { name: 'Pick a date…' }).click();
  await expect(page.getByLabel('Follow-up date')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The drawer: history, notes and names; typed text is kept even when closed at once.
  await acme.getByRole('link').click();
  const drawer = page.getByRole('dialog', { name: 'AI Engineer Intern at Acme' });
  await expect(drawer.getByRole('region', { name: 'Status history' }).getByRole('listitem')).toHaveText([/^Applied/, /^Interview/]);
  await expect(drawer.getByLabel('Notes')).toHaveValue('Call Asha');
  await expect(drawer.getByText('Match score 71 of 100')).toBeVisible();
  await shoot(page, info, 'drawer');
  await drawer.getByRole('combobox', { name: 'Status' }).selectOption('offer');
  await expect(drawer.getByRole('region', { name: 'Status history' }).getByRole('listitem')).toHaveCount(3);
  await drawer.getByLabel('Notes').fill('Call Asha on Monday');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/tracker$/); // a reload does not open the drawer again
  await page.reload();
  await acme.getByRole('link').click();
  await expect(page.getByLabel('Notes')).toHaveValue('Call Asha on Monday');
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Status' })).toHaveValue('offer');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByLabel('Search').fill('nothing like this');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(6);
});

test('Tracker: add by hand, and the board', async ({ extPage: page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await restore(page, info, APPS);
  await go(page, 'insights');
  const fillTime = page.getByRole('region', { name: 'Your fill time' });
  await expect(fillTime).toContainText('You have 6.');
  await go(page, 'tracker');

  await page.getByRole('button', { name: 'Add an application' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add an application' });
  await expect(dialog.getByLabel('Role')).toBeFocused();
  await dialog.getByRole('button', { name: 'Add application' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Enter the role or the company.');
  await dialog.getByLabel('Role').fill('Data Analyst Intern');
  await dialog.getByLabel('Company').fill('globex');
  await expect(dialog.getByText('You already have this role at this company')).toBeVisible();
  await shoot(page, info, 'add');
  await dialog.getByLabel('Company').fill('Wayne');
  await dialog.getByLabel('Sent through').selectOption('Referral');
  await page.keyboard.press('Tab');
  await dialog.getByLabel('Company').press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const wayne = page.locator('tbody tr', { hasText: 'Wayne' });
  await expect(wayne).toContainText('Referral');
  await expect(wayne).toContainText('Added by hand');

  // It counts in the totals, not in the fill time.
  await go(page, 'insights');
  await expect(page.getByRole('region', { name: 'So far' })).toContainText('Applications7');
  await expect(fillTime).toContainText('You have 6.');
  await expect(fillTime).toContainText('4 min 0 s');
  await go(page, 'tracker');

  // The board: closed statuses are folded, and a card can still be dropped on them.
  await page.getByRole('radio', { name: 'Kanban' }).check();
  const rejected = page.getByRole('region', { name: 'Rejected' });
  await expect(rejected.getByRole('button', { name: 'Rejected 1' })).toHaveAttribute('aria-expanded', 'false');
  await expect(rejected.locator('article')).toHaveCount(0);
  await page.getByRole('region', { name: 'Applied' }).locator('article', { hasText: 'Wayne' }).dragTo(rejected);
  await rejected.getByRole('button', { name: 'Rejected 2' }).click();
  await expect(rejected.locator('article')).toHaveCount(2);
  expect(await fits(page)).toBe(true);
  await shoot(page, info, 'board');
  await rejected.locator('article', { hasText: 'Wayne' }).getByRole('link').click();
  await expect(page.getByRole('region', { name: 'Status history' }).getByRole('listitem')).toHaveText([/^Applied/, /^Rejected/]);
  await expect(page.getByRole('region', { name: 'Form' })).toHaveCount(0);
});
