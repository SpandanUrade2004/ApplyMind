// E2E: pin a JD, tailor in the side panel against a fake local AI server, accept, export, and find it under Resumes.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { expect, importExampleProfile, test } from './fixtures';

const JD = `AI Engineering Intern at Acme. You will build ML models and RAG assistants with our team in Pune. Requirements: ML, LLM, Python, LangChain. Good to have: Docker.`;
let server: Server;
let prompts: string[];

test.beforeEach(async () => {
  prompts = [];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += String(c)));
    req.on('end', () => {
      prompts.push(body);
      const reply = body.includes('You reword resume bullets')
        ? // One honest rewrite, one that invents a tool the job asks for.
          { rewrites: [...body.matchAll(/\\"id\\":\\"(b\d+)\\",\\"text\\":\\"(.*?)\\"/g)].filter((m) => !/Did|Made an app|Wrote weekly|Built ML model/.test(m[2]!)).map((m) => ({
            id: m[1]!,
            text: m[2]!.includes('churn') ? 'Built an ML churn model in Python and scikit-learn reaching 0.86 AUC on 50k records' : 'Built a RAG bot on Docker over 200 PDF manuals using LangChain',
            usedKeywords: [],
          })) }
        : { company: 'Acme', role: 'AI Engineering Intern', mustHave: ['ML', 'RAG', 'Python', 'LangChain'], niceToHave: ['Docker'], keywords: [], seniority: 'intern', location: 'Pune' };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'fake', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(reply) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
test.afterEach(() => void server.close());

test('tailor, review, export and keep a resume version', async ({ context, extPage, extensionId }, info) => {
  await importExampleProfile(extPage);
  await extPage.evaluate(async (baseUrl) => {
    const c = (globalThis as unknown as { chrome: { storage: { local: { set: (v: unknown) => Promise<void> } } } }).chrome;
    await c.storage.local.set({ settings: { provider: 'custom', model: 'fake', apiKey: '', customBaseUrl: baseUrl } });
  }, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);

  const panel = await context.newPage();
  const loaded: string[] = [];
  panel.on('request', (r) => loaded.push(r.url()));
  await panel.setViewportSize({ width: 420, height: 1400 });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.getByRole('tab', { name: 'Job' }).click();
  await panel.getByRole('button', { name: 'Paste JD' }).click();
  await panel.getByLabel('Job description text').fill(JD);
  await panel.getByRole('button', { name: 'Pin this text' }).click();
  await expect(panel.getByText('/ 100 match')).toBeVisible();

  // How the score was worked out: 3 of 4 required skills at 2 points, 0 of 1 nice to have.
  await panel.getByText('How the score was worked out').click();
  await expect(panel.getByText(/^Total: \d+ of 9 points = \d+$/)).toBeVisible();
  await panel.screenshot({ path: info.outputPath('job.png'), fullPage: true });

  // The PDF code is not loaded before the Resume tab is opened.
  const pdfCode = () => loaded.filter((u) => /pdf/i.test(u));
  expect(loaded.length).toBeGreaterThan(0); // the list does see the panel's own scripts
  expect(pdfCode()).toEqual([]);
  await panel.getByRole('tab', { name: 'Resume' }).click();
  const card = panel.getByRole('region', { name: 'Tailor resume' });
  await card.getByRole('button', { name: 'Tailor resume' }).click();
  await expect(card.getByText('not accepted yet')).toBeVisible({ timeout: 20_000 });
  // The invented tool was refused and explained; the honest one waits for the user.
  await expect(card.getByText('Rewrite refused, original kept:')).toBeVisible();
  await expect(card).toContainText('adds "Docker"');
  await expect(card.getByRole('img', { name: 'Page 1 of 1 of your resume' })).toBeVisible({ timeout: 20_000 });
  expect(pdfCode().join()).toMatch(/pdfPreview/);
  await panel.screenshot({ path: info.outputPath('review.png'), fullPage: true });
  await card.getByRole('button', { name: 'Accept' }).click();
  await expect(card.getByText('Accepted', { exact: true })).toBeVisible();

  const download = panel.waitForEvent('download');
  await card.getByRole('button', { name: 'Download PDF (1 page)' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('Asha-Example-Acme-AI-Engineering-Intern.pdf');
  const path = info.outputPath('resume.pdf');
  await file.saveAs(path);
  expect(readFileSync(path).subarray(0, 5).toString()).toBe('%PDF-');

  await extPage.evaluate(() => (location.hash = '#/resumes'));
  const version = extPage.getByRole('article', { name: 'AI Engineering Intern at Acme' });
  await expect(version).toContainText('1 page');
  await expect(version.getByRole('button', { name: 'Download PDF' })).toBeVisible();
  await expect(version.getByRole('button', { name: 'Preview AI Engineering Intern at Acme' }).locator('canvas')).toHaveCount(1); // the page itself
  await version.getByRole('button', { name: 'Preview', exact: true }).click();
  const preview = extPage.getByRole('dialog', { name: 'AI Engineering Intern at Acme' });
  await expect(preview.getByRole('img', { name: 'Page 1 of 1 of your resume' })).toBeVisible();
  await extPage.screenshot({ path: info.outputPath('resume-preview.png') });
  await extPage.keyboard.press('Escape');

  // A second version, with the original wording: the two can be compared.
  await card.getByRole('button', { name: 'Use original' }).click();
  await card.getByRole('button', { name: 'Download PDF (1 page)' }).click();
  await expect(version).toHaveCount(2);
  for (const box of await extPage.getByLabel('Compare', { exact: true }).getByRole('checkbox').or(extPage.getByRole('checkbox', { name: 'Compare' })).all()) await box.check();
  const compare = extPage.getByRole('region', { name: 'Compare' });
  await expect(compare).toContainText('Built an ML churn model');
  await expect(compare).toContainText('Built a churn prediction model');
  // Only the reworded line, with the words that differ marked.
  await expect(compare).toContainText('1 line differs');
  await expect(compare.locator('tbody tr')).toHaveCount(2); // its section and the line
  expect((await compare.locator('mark').allTextContents()).join(' ')).toMatch(/ML/);
  await expect(compare.locator('mark', { hasText: 'Built' })).toHaveCount(0);
  await extPage.screenshot({ path: info.outputPath('resumes.png'), fullPage: true });
  await compare.getByRole('button', { name: 'Show everything' }).click();
  expect(await compare.locator('tbody tr').count()).toBeGreaterThan(8);
  await compare.getByRole('button', { name: 'Close' }).click();
  await expect(compare).toHaveCount(0);
  await expect(version).toHaveCount(2); // the page is still there: a crash would empty it too

  // Nothing that identifies the user was sent.
  expect(prompts.length).toBeGreaterThanOrEqual(2);
  for (const p of prompts) expect(p).not.toMatch(/Asha|asha@|9000000000|asha-example/);
});
