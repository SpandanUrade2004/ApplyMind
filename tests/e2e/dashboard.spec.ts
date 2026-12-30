// E2E: the dashboard's Tracker and Answer bank, on data restored from a backup file.
import { writeFileSync } from 'node:fs';
import { expect, importExampleProfile, test } from './fixtures';

const now = Date.now();
const application = (id: string, company: string, status: string) => ({
  id, company, role: 'Data Intern', site: 'internshala.com', url: 'https://internshala.com/x', appliedOn: now - 1000,
  status, fieldsTotal: 10, fieldsAutoFilled: 7, fieldsUserEdited: 3, fillDurationSec: 240,
});
const answer = (id: string, question: string, text: string) => ({
  id, question, fieldType: 'unknown', embedding: [], embeddingModel: '', answer: text, type: 'semi_fixed', locked: false,
  draftOnly: false, needsConfirm: false, timesUsed: 1, lastUsed: now, sourceSite: 'internshala.com', createdAt: now, updatedAt: now,
});

test('Tracker views and Answer bank editing', async ({ extPage }, info) => {
  await importExampleProfile(extPage);
  const file = info.outputPath('seed.json');
  writeFileSync(
    file,
    JSON.stringify({
      format: 'applymind-backup', version: 1, exportedAt: new Date().toISOString(), settings: {},
      tables: {
        applications: [application('a1', 'Acme Labs', 'applied'), application('a2', 'Globex', 'interview')],
        answers: [answer('q1', 'Do you own a laptop?', 'Yes'), answer('q2', 'Laptop available?', 'Yes'), answer('q3', 'Notice period', '30 days')],
      },
    }),
  );
  await extPage.evaluate(() => (location.hash = '#/settings/data'));
  await extPage.getByLabel('Backup file').setInputFiles(file);
  await expect(extPage.getByText('Restored')).toBeVisible();

  // Tracker: filter, kanban, status change from a card.
  await extPage.evaluate(() => (location.hash = '#/tracker'));
  await expect(extPage.locator('tbody tr')).toHaveCount(2);
  await extPage.getByLabel('Filter by status').selectOption('interview');
  await expect(extPage.locator('tbody tr')).toHaveCount(1);
  await extPage.getByLabel('Filter by status').selectOption('');
  await extPage.getByRole('radio', { name: 'Kanban' }).check();
  const applied = extPage.getByRole('region', { name: 'applied' });
  await expect(applied.locator('article')).toHaveCount(1);
  await applied.locator('article').getByLabel('Status').selectOption('offer');
  await expect(extPage.getByRole('region', { name: 'offer' }).locator('article')).toHaveCount(1);
  await expect(applied.locator('article')).toHaveCount(0);

  // Insights, from the same rows (one of the two is now an offer, the other an interview).
  await extPage.evaluate(() => (location.hash = '#/insights'));
  await expect(extPage.getByText('2 of 2', { exact: true })).toBeVisible();
  await expect(extPage.getByRole('region', { name: 'Moved forward, by site' })).toContainText('100% (2 of 2)');
  await expect(extPage.locator('.recharts-bar-rectangle').first()).toBeAttached();
  await extPage.screenshot({ path: info.outputPath('insights.png'), fullPage: true });

  // Answer bank: edit, lock, merge.
  await extPage.evaluate(() => (location.hash = '#/answers'));
  const rows = extPage.getByRole('list', { name: 'Answers' }).getByRole('listitem');
  const notice = rows.filter({ hasText: 'Notice period' });
  await notice.getByRole('link').click();
  await extPage.getByLabel('Answer', { exact: true }).fill('Immediate');
  await extPage.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(notice).toContainText('Immediate');
  await extPage.getByRole('switch', { name: /^Locked/ }).click();
  await expect(notice).toContainText('Locked');

  await extPage.getByLabel('Select “Do you own a laptop?” to merge').check();
  await extPage.getByLabel('Select “Laptop available?” to merge').check();
  await extPage.getByRole('region', { name: 'Merge' }).getByRole('button', { name: 'Merge' }).click();
  await expect(rows).toHaveCount(2);
  const laptop = extPage.getByRole('article', { name: 'Do you own a laptop?' });
  await expect(laptop).toContainText('Also asked as');
  await expect(laptop.getByRole('listitem')).toHaveText(['Laptop available?']);

  // Delete and Undo, on both pages.
  await notice.getByRole('link').click();
  await extPage.getByRole('article', { name: 'Notice period' }).getByRole('button', { name: 'Delete answer' }).click();
  await expect(rows).toHaveCount(1);
  await extPage.getByRole('button', { name: 'Undo' }).click();
  await expect(notice).toContainText('Immediate');
  await expect(notice).toContainText('Locked');
  await expect(extPage.getByRole('button', { name: 'Undo' })).toHaveCount(0);

  await extPage.evaluate(() => (location.hash = '#/tracker'));
  const globex = extPage.locator('tbody tr', { hasText: 'Globex' });
  await globex.getByRole('link', { name: 'Data Intern' }).click();
  await extPage.getByRole('dialog', { name: 'Data Intern at Globex' }).getByRole('button', { name: 'Delete' }).click();
  await expect(extPage.getByRole('dialog')).toHaveCount(0);
  await expect(extPage.locator('tbody tr')).toHaveCount(1);
  await expect(extPage.getByRole('status')).toContainText('Deleted Data Intern at Globex.');
  await extPage.screenshot({ path: info.outputPath('undo.png') });
  await extPage.getByRole('button', { name: 'Undo' }).click();
  await expect(globex).toHaveCount(1);
});
