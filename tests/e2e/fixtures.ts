// Loads the built extension (.output/chrome-mv3-test from `pnpm test:e2e`) into Chromium and serves saved form pages at their real
// URLs (so the content script matches), with every other network request blocked.
import { test as base, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { prepareFixtureHtml } from '../fixtures/prepare';

export const EXTENSION_PATH = path.resolve('.output', process.env.APPLYMIND_OUT ?? 'chrome-mv3');

/** Fixture folder → URL the page is served at (must match TARGET_SITE_MATCHES). */
export const SITE_URLS: Record<string, string> = {
  googleForms: 'https://docs.google.com/forms/d/e/applymind-test/viewform',
  internshala: 'https://internshala.com/application/form/applymind-test',
  greenhouse: 'https://job-boards.greenhouse.io/acme/jobs/1234567',
  lever: 'https://jobs.lever.co/acme/00000000-0000-4000-8000-000000000000/apply',
  ashby: 'https://jobs.ashbyhq.com/acme/00000000-0000-4000-8000-000000000000/application',
};

export function fixturePages(site: string): Array<{ name: string; file: string }> {
  const dir = path.resolve('tests/fixtures', site);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.html'))
    .map((f) => ({ name: f, file: path.join(dir, f) }));
}

interface Fixtures {
  context: BrowserContext;
  serviceWorker: Worker;
  extensionId: string;
  /** An extension page (dashboard) used to import the profile and send messages to background. */
  extPage: Page;
}

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`],
    });
    // A page that crashes is blank, and "this is gone" is true on a blank page: no error in our own pages goes unnoticed.
    const errors: string[] = [];
    context.on('weberror', (e) => e.page()?.url().startsWith('chrome-extension:') && errors.push(`${e.page()!.url()}: ${e.error().stack ?? e.error().message}`));
    await use(context);
    await context.close();
    base.expect(errors).toEqual([]);
  },
  serviceWorker: async ({ context }, use) => {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await use(sw);
  },
  extensionId: async ({ serviceWorker }, use) => {
    await use(new URL(serviceWorker.url()).host);
  },
  extPage: async ({ context, extensionId }, use) => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html#/profile`);
    await use(page);
  },
});

export { expect } from '@playwright/test';

/** Imports data/profile.example.json through the dashboard's real Import button. */
export async function importExampleProfile(extPage: Page): Promise<void> {
  await extPage.getByText('No profile yet').waitFor();
  await extPage.locator('input[type="file"][accept*="json"]').setInputFiles(path.resolve('data/profile.example.json'));
  await extPage.getByText('Imported profile.example.json').waitFor();
}

/** Opens a fixture at its site URL; all other requests are aborted. */
export async function openFixture(context: BrowserContext, site: string, url: string, file: string): Promise<Page> {
  const html = prepareFixtureHtml(site, readFileSync(file, 'utf8'));
  const page = await context.newPage();
  // Record any submission attempt on every page, real or synthetic (rule 1: never auto-submit).
  await page.addInitScript(() => {
    const w = window as unknown as { __submitted?: boolean };
    w.__submitted = false;
    document.addEventListener('submit', () => (w.__submitted = true), true);
    const mark = () => {
      w.__submitted = true;
    };
    HTMLFormElement.prototype.submit = mark;
    HTMLFormElement.prototype.requestSubmit = mark;
  });
  await page.route('**/*', (route) =>
    route.request().url() === url ? route.fulfill({ status: 200, contentType: 'text/html', body: html }) : route.abort(),
  );
  await page.goto(url);
  return page;
}

type Res = { ok: boolean; error?: string; counts?: Record<string, number>; reverted?: number; stuck?: string[] };

/** Sends a message to background from the extension page, targeting the tab with this URL. */
export async function sendToBackground(extPage: Page, type: 'fillTab' | 'revertTab', url: string): Promise<Res> {
  return extPage.evaluate(
    async ({ type, url }) => {
      // Runs inside the extension page, where `chrome` exists.
      const c = (globalThis as unknown as {
        chrome: {
          tabs: { query: (q: { url: string }) => Promise<Array<{ id?: number }>> };
          runtime: { sendMessage: (m: unknown) => Promise<unknown> };
        };
      }).chrome;
      const [tab] = await c.tabs.query({ url });
      return (await c.runtime.sendMessage({ type, tabId: tab?.id })) as Res;
    },
    { type, url },
  );
}

/** Every control's value / checked state, plus ARIA state, for before/after comparison. */
export async function formState(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('input, select, textarea, [contenteditable], [role="radio"], [role="checkbox"], [role="option"], [aria-pressed]')).map(
      (el) => {
        if (el instanceof HTMLInputElement) return `${el.type}:${el.type === 'radio' || el.type === 'checkbox' ? el.checked : el.value}`;
        if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return el.value;
        if (el.hasAttribute('contenteditable')) return el.textContent ?? '';
        return `${el.getAttribute('aria-checked') ?? ''}${el.getAttribute('aria-selected') ?? ''}${el.getAttribute('aria-pressed') ?? ''}`;
      },
    ),
  );
}
