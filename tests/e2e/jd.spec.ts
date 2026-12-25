// E2E: the job description follows the job on the page, also when the site switches jobs without a reload.
import path from 'node:path';
import { SITE_URLS, expect, importExampleProfile, openFixture, test } from './fixtures';

test('switching jobs without a reload gives the new description', async ({ context, extPage }) => {
  await importExampleProfile(extPage);
  const url = SITE_URLS.internshala!;
  const page = await openFixture(context, 'internshala', url, path.resolve('tests/fixtures/internshala/synthetic-application.html'));
  const show = (text: string, to: string) =>
    page.evaluate(
      ([body, next]) => {
        history.pushState({}, '', next);
        document.querySelector('#test-jd')?.remove();
        const el = document.createElement('section');
        el.id = 'test-jd';
        el.className = 'internship_details';
        el.textContent = body!.repeat(6);
        document.body.prepend(el);
      },
      [text, to],
    );
  const pin = (tabUrl: string) =>
    extPage.evaluate(async (u) => {
      const c = (globalThis as unknown as {
        chrome: { tabs: { query: (q: { url: string }) => Promise<Array<{ id?: number }>> }; runtime: { sendMessage: (m: unknown) => Promise<unknown> } };
      }).chrome;
      const [tab] = await c.tabs.query({ url: u });
      return (await c.runtime.sendMessage({ type: 'pinJdTab', tabId: tab?.id })) as { ok: boolean; error?: string; pinned?: { text: string } };
    }, tabUrl);

  await show('About the job: analyse sales data for the first team. Requirements: SQL. ', url);
  const first = await pin(url);
  expect(first, first.error).toMatchObject({ ok: true });
  expect(first.pinned!.text).toContain('first team');

  await show('About the job: build search for the second team. Requirements: Python. ', `${url}-2`);
  const second = await pin(`${url}-2`);
  expect(second, second.error).toMatchObject({ ok: true });
  expect(second.pinned!.text).toContain('second team');
  expect(second.pinned!.text).not.toContain('first team');
});
