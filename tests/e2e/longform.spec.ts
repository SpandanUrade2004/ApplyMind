// E2E: a very long form stays one line on Home and in the Tracker, and the drawer still shows every mark.
import { expect, test } from './fixtures';

test('a form with 88 fields is short in a row and complete in the drawer', async ({ extPage }, info) => {
  await extPage.getByText('No profile yet').waitFor();
  await extPage.evaluate(async () => {
    const marks = [...Array(34).fill('filled'), ...Array(41).fill('needs_you'), ...Array(13).fill('skipped')];
    const row = { site: 'careers.example.com', url: '', appliedOn: Date.now(), status: 'applied', fieldsTotal: 75, fieldsAutoFilled: 34, fieldsUserEdited: 20, fillDurationSec: 300 };
    await new Promise<void>((resolve) => {
      const open = indexedDB.open('applymind');
      open.onsuccess = () => {
        const tx = open.result.transaction('applications', 'readwrite');
        tx.objectStore('applications').put({ ...row, id: 'long', role: 'Data Scientist (AI &amp; Data)', company: 'Acme', marks });
        tx.objectStore('applications').put({ ...row, id: 'short', role: 'Intern', company: 'Globex', marks: marks.slice(24, 44) });
        tx.oncomplete = () => resolve(open.result.close());
      };
    });
  });
  await extPage.evaluate(() => (location.hash = '#/home'));
  await extPage.reload();
  const strip = extPage.getByRole('img', { name: '88 fields: 34 filled, 0 suggested, 41 left to you, 13 already had a value' });
  await expect(strip).toHaveText(/34\s*41\s*13/);
  expect((await strip.boundingBox())!.height).toBeLessThan(20);
  await expect(extPage.getByRole('link', { name: 'Data Scientist (AI & Data) at Acme' })).toBeVisible();
  await extPage.screenshot({ path: info.outputPath('home-long.png') });
  await extPage.evaluate(() => (location.hash = '#/tracker/long'));
  await expect(extPage.getByRole('dialog').getByRole('img', { name: /^88 fields/ }).locator('svg')).toHaveCount(88);
});
