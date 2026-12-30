// E2E: the shared controls with keyboard and mouse (tests/gallery), and the theme switch in the real extension.
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { test as plain } from '@playwright/test';
import { expect, fixturePages, importExampleProfile, openFixture, sendToBackground, SITE_URLS, test } from './fixtures';

/** Vite and the Tailwind plugin come with the project; vite itself is WXT's dependency. */
async function buildGallery(outDir: string): Promise<void> {
  const fromWxt = createRequire(createRequire(path.resolve('package.json')).resolve('wxt'));
  const vite = (await import(pathToFileURL(fromWxt.resolve('vite')).href)) as { build: (config: unknown) => Promise<unknown> };
  const tailwind = (await import('@tailwindcss/vite')).default;
  await vite.build({
    configFile: false,
    logLevel: 'warn',
    root: path.resolve('tests/gallery'),
    resolve: { alias: { '@': path.resolve('.') } },
    plugins: [tailwind()],
    build: { outDir, emptyOutDir: true },
  });
}

plain('shared controls work with the keyboard and the mouse', async ({ browser }, info) => {
  const out = info.outputPath('gallery');
  await buildGallery(out);
  const page = await browser.newPage({ viewport: { width: 700, height: 1100 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
  await page.route('http://gallery.test/**', (route) => {
    const file = new URL(route.request().url()).pathname;
    if (file === '/favicon.ico') return route.fulfill({ status: 204 });
    return route.fulfill({ body: readFileSync(path.join(out, file)), contentType: types[path.extname(file)] ?? 'application/octet-stream' });
  });
  await page.goto('http://gallery.test/index.html');
  const log = page.locator('output');

  // Form strip: one Tab stop, arrows move, Enter picks; the plain one is a picture with a description.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Field 1: filled' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('button', { name: 'Field 3: check it' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(log).toHaveText('f2');
  await expect(page.getByRole('img', { name: '5 fields: 2 filled, 1 to check, 1 need you, 1 left as is' })).toBeVisible();

  // Tabs.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('tab', { name: 'Fill' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'Resume' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Resume' })).toBeVisible();
  await expect(page.getByText('Fill panel')).toBeHidden();

  // Segmented control, switch, and labels connected to their controls.
  await page.getByRole('radio', { name: 'First' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Second' })).toBeChecked();
  await page.getByRole('switch', { name: 'Assist' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('switch', { name: 'Assist' })).toBeChecked();
  await expect(page.getByLabel('City')).toHaveValue('Pune');
  await expect(page.getByLabel('City')).toHaveAccessibleDescription('Where you live');
  await expect(page.getByLabel('Mode')).toHaveValue('Remote');

  // Dialog: Cancel has the focus, Escape closes, focus goes back, and only the last button acts.
  const ask = page.getByRole('button', { name: 'Ask first' });
  await ask.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Delete it?' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.screenshot({ path: info.outputPath('dialog.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(ask).toBeFocused();
  await expect(log).toHaveText('f2');
  await ask.click();
  await page.getByRole('button', { name: 'Delete it' }).click();
  await expect(log).toHaveText('confirmed');

  // Drawer: closes when the backdrop is pressed.
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('dialog', { name: 'One row' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('drawer.png') });
  await page.mouse.click(20, 500);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Menu: arrows skip what is off, Escape gives focus back.
  const more = page.getByRole('button', { name: 'More' });
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Copy' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
  await page.screenshot({ path: info.outputPath('menu.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(more).toBeFocused();
  await more.click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(log).toHaveText('deleted');

  // Tooltip.
  await page.getByRole('button', { name: 'Revert' }).hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Revert' })).toHaveAccessibleDescription('Puts every field back');
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toBeHidden();

  await page.screenshot({ path: info.outputPath('light.png'), fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: info.outputPath('dark.png'), fullPage: true });
  expect(errors).toEqual([]);
  await page.close();
});

test('the theme follows the system until it is chosen, and is kept', async ({ extPage, context, extensionId }) => {
  // The bundled font is really used (Chrome sets its own font on extension pages).
  await expect.poll(() => extPage.evaluate(() => [...document.fonts].some((f) => f.family.includes('Anek Latin') && f.status === 'loaded'))).toBe(true);
  expect(await extPage.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Anek Latin Variable/);

  const background = (p: typeof extPage) => p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const LIGHT = 'rgb(246, 248, 251)';
  const DARK = 'rgb(20, 26, 40)';
  await extPage.emulateMedia({ colorScheme: 'light' });
  expect(await background(extPage)).toBe(LIGHT);
  await extPage.emulateMedia({ colorScheme: 'dark' });
  expect(await background(extPage)).toBe(DARK);

  const popup = await context.newPage();
  await popup.emulateMedia({ colorScheme: 'dark' });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByRole('heading', { name: 'ApplyMind' })).toBeVisible();

  // Chosen in Settings: applies at once, on open pages too, without pressing Save.
  await extPage.evaluate(() => (location.hash = '#/settings/appearance'));
  await extPage.getByRole('radio', { name: 'Light' }).check();
  expect(await background(extPage)).toBe(LIGHT);
  await expect.poll(() => background(popup)).toBe(LIGHT);
  await extPage.reload();
  expect(await background(extPage)).toBe(LIGHT);
  await expect(extPage.getByRole('radio', { name: 'Light' })).toBeChecked();
  await extPage.getByRole('radio', { name: 'Same as system' }).check();
  expect(await background(extPage)).toBe(DARK);
});

test('the popup and the side panel show the form strip of the last fill', async ({ extPage, context, extensionId }, info) => {
  await importExampleProfile(extPage);
  const url = SITE_URLS.ashby!;
  const form = await openFixture(context, 'ashby', url, fixturePages('ashby').find((f) => f.name.startsWith('synthetic'))!.file);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 288, height: 330 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  const { counts } = await sendToBackground(extPage, 'fillTab', url);
  // As in real use, the form is the tab in front.
  await form.bringToFront();
  await popup.reload();
  await panel.reload();
  await expect(popup.getByRole('img', { name: `${counts!.total} fields: ${counts!.filled} filled` })).toBeVisible();
  await popup.screenshot({ path: info.outputPath('popup.png') });
  const strip = panel.getByRole('group', { name: `${counts!.total} fields: ` });
  await expect(strip.getByRole('button')).toHaveCount(counts!.total!);
  // A mark takes you to its field: the name box gets the focus.
  const mark = strip.getByRole('button', { name: 'Name: filled', exact: true });
  await mark.hover();
  await expect(panel.locator('[role="tooltip"]:popover-open')).toHaveText('Name: filled');
  await mark.click();
  await expect(form.locator('#_systemfield_name')).toBeFocused();
});
