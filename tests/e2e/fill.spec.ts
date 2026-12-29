// E2E: real built extension, fixture pages at their real URLs. Fill → assert values + highlights →
// Revert all → assert the page is exactly as before. Nothing is ever submitted.
import {
  SITE_URLS,
  expect,
  fixturePages,
  formState,
  importExampleProfile,
  openFixture,
  sendToBackground,
  test,
} from './fixtures';

for (const [site, url] of Object.entries(SITE_URLS)) {
  for (const { name, file } of fixturePages(site)) {
    test(`${site}/${name}: fills, highlights, reverts, never submits`, async ({ context, extPage }) => {
      await importExampleProfile(extPage);
      const page = await openFixture(context, site, url, file);
      const before = await formState(page);
      const synthetic = name.startsWith('synthetic');

      const filled = await sendToBackground(extPage, 'fillTab', url);
      expect(filled, filled.error).toMatchObject({ ok: true });
      expect(filled.counts!.total).toBeGreaterThan(0);
      // Real pages may have nothing the rules can fill (e.g. an easy-apply form with a pre-selected answer).
      if (synthetic || (filled.counts?.filled ?? 0) > 0) {
        expect(filled.counts!.filled).toBeGreaterThan(0);
        await expect(page.locator('[data-applymind-status="filled"]').first()).toBeVisible();
      }
      expect(await page.evaluate(() => (window as unknown as { __submitted?: boolean }).__submitted ?? false)).toBe(false);

      if (synthetic) await syntheticChecks[site]?.(page);
      else console.log(`${site}/${name}: ${JSON.stringify(filled.counts)}`);

      const reverted = await sendToBackground(extPage, 'revertTab', url);
      expect(reverted, reverted.error).toMatchObject({ ok: true });
      expect(reverted.reverted).toBeGreaterThan(synthetic ? 0 : -1);
      expect(reverted.stuck).toEqual(site === 'greenhouse' ? ['Country'] : []);
      expect(await formState(page)).toEqual(before);
      await expect(page.locator('[data-applymind-status], #applymind-marks, [aria-description^="ApplyMind"]')).toHaveCount(0);
      expect(await page.evaluate(() => (window as unknown as { __submitted?: boolean }).__submitted ?? false)).toBe(false);
    });
  }
}

type Page = Awaited<ReturnType<typeof openFixture>>;

const syntheticChecks: Record<string, (page: Page) => Promise<void>> = {
  googleForms: async (page) => {
    await expect(page.locator('input[aria-labelledby="h-name"]')).toHaveValue('Asha Example');
    await expect(page.locator('input[aria-labelledby="h-email"]')).toHaveValue('asha@example.com');
    await expect(page.locator('input[aria-labelledby="h-phone"]')).toHaveValue('9000000000');
    await expect(page.locator('input[aria-labelledby="h-dob"]')).toHaveValue('2003-01-15');
    await expect(page.locator('[role="radio"][data-value="2025"]')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('[role="option"][data-value="Immediate"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[aria-label="Remote"]')).toHaveAttribute('aria-checked', 'true');
    // consent is never ticked, open questions are left for the user (red)
    await expect(page.locator('[aria-label^="I agree"]')).toHaveAttribute('aria-checked', 'false');
    await expect(page.locator('textarea[aria-labelledby="h-why"]')).toHaveValue('');
    await expect(page.locator('textarea[aria-labelledby="h-why"]')).toHaveAttribute('data-applymind-status', 'needs_you');
  },
  greenhouse: async (page) => {
    await expect(page.locator('#first_name')).toHaveValue('Asha');
    await expect(page.locator('#phone')).toHaveValue('9000000000');
    const chosen = (id: string) => page.locator(`.select__control:has(#${id}) .select__single-value`);
    await expect(chosen('candidate-location')).toHaveText('Pune, Maharashtra, India');
    await expect(chosen('country')).toHaveText('+91');
    await expect(page.locator('.select__control:has(#country)')).toHaveAttribute('data-applymind-status', 'filled');
    await expect(chosen('q_relocate')).toHaveText('Yes');
    await expect(chosen('q_notice')).toHaveText('Immediate');
    // A visa question that mentions "current location" is the user's to answer; menus are closed again.
    await expect(chosen('q_visa')).toHaveCount(0);
    await expect(page.locator('.select__control:has(#q_visa)')).toHaveAttribute('data-applymind-status', 'needs_you');
    await expect(page.locator('[role="listbox"]')).toHaveCount(0);
    await expect(page.locator('#resume')).toHaveAttribute('aria-description', /needs you: Upload your resume/);
  },
  ashby: async (page) => {
    await expect(page.locator('#_systemfield_name')).toHaveValue('Asha Example');
    await expect(page.locator('#city')).toHaveValue('Pune, Maharashtra, India');
    await expect(page.locator('#start-box')).toHaveValue(/^\d\d\/\d\d\/20\d\d$/);
    await expect(page.locator('#office [data-option="yes"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#office')).toHaveAttribute('data-applymind-status', 'suggested');
    await expect(page.locator('#visa [aria-pressed="true"]')).toHaveCount(0); // visa questions are the user's
    await expect(page.locator('#pct')).toHaveValue(''); // not a marks percentage
  },
  lever: async (page) => {
    await expect(page.locator('[name="name"]')).toHaveValue('Asha Example');
    await expect(page.locator('#location-input')).toHaveValue('Pune, Maharashtra, India');
    await expect(page.locator('#selected-location')).not.toHaveValue('');
    for (const [value, on] of [['English (ENG)', true], ['Hindi (HIN)', true], ['French (FRA)', false]] as const) {
      await expect(page.locator(`input[value="${value}"]`)).toBeChecked({ checked: on });
    }
    await expect(page.locator('[name="cards[a][field1]"]:checked')).toHaveCount(0); // work authorisation
    await expect(page.locator('[name="consent[marketing]"]')).not.toBeChecked();
  },
  internshala: async (page) => {
    await expect(page.locator('#avail-yes')).toBeChecked();
    await expect(page.locator('#q-stipend')).toHaveValue('20000');
    await expect(page.locator('#q-city')).toHaveValue('Pune');
    await expect(page.locator('#q-10th')).toHaveValue('90');
    await expect(page.locator('#q-degree')).toHaveValue('btech');
    await expect(page.locator('#terms')).not.toBeChecked();
    await expect(page.locator('#resume')).toHaveAttribute('data-applymind-status', 'needs_you');
    await expect(page.locator('.ql-editor')).toHaveAttribute('data-applymind-status', 'needs_you');
  },
};
