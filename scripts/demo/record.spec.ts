// Records docs/demo.gif and docs/insights.png from the built extension: `pnpm demo`.
// Everything is made up: the example profile, a synthetic form served at a Greenhouse address, and a fake AI server.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
// @ts-expect-error -- the package ships no types
import gifenc from 'gifenc';
import { SITE_URLS, importExampleProfile, openFixture, test } from '../../tests/e2e/fixtures';

const { GIFEncoder, applyPalette, quantize } = gifenc as unknown as {
  GIFEncoder: () => { writeFrame: (px: Uint8Array, w: number, h: number, o: object) => void; finish: () => void; bytes: () => Uint8Array };
  quantize: (px: Uint8Array, n: number) => number[][];
  applyPalette: (px: Uint8Array, p: number[][]) => Uint8Array;
};

const FORM = { width: 700, height: 660 };
const PANEL = { width: 380, height: 660 };
const CSS = `body{font:15px system-ui;color:#222;margin:0;padding:22px 34px}h1{font-size:23px;margin:0}h3{font-size:14px;margin:10px 0 2px}p{margin:4px 0;line-height:1.4}
.job__description{font-size:13px;border-bottom:1px solid #ddd;padding-bottom:12px;margin-bottom:12px}form{display:grid;grid-template-columns:1fr 1fr;gap:14px 20px}label,.label{display:block;font-weight:600;font-size:13px;margin-bottom:5px}
input[type=text],input[type=tel],.select__control{border:1px solid #bbb;border-radius:5px;padding:8px;box-sizing:border-box;width:100%;min-height:36px;font-size:14px;position:relative;background:#fff}.select__input{border:0!important;padding:0!important;min-height:0!important;position:absolute;inset:0;opacity:0}
.select__single-value~.select__value-container .select__placeholder{display:none}.select__placeholder{color:#888}.visually-hidden{display:none!important}button{padding:7px 14px;border-radius:5px;border:1px solid #888;background:#f5f5f5}[type=submit]{background:#222;color:#fff;justify-self:start}input[type=file]{font-size:12px}`;

const JD = `<p>Acme builds AI tools for small shops. You will join the AI team and ship features people use every day.</p><h3>Responsibilities</h3><p>Build ML models and LLM assistants, measure them, and improve them with user feedback.</p><h3>Requirements</h3><p>ML, Python, LangChain. Docker is a plus.</p>`;

function fakeAi() {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += String(c)));
    req.on('end', () => {
      const reply = body.includes('You reword resume bullets')
        ? { rewrites: [{ id: 'b1', text: 'Built an ML churn prediction model in Python and scikit-learn reaching 0.86 AUC on 50k records', usedKeywords: ['ML'] }] }
        : body.includes('You read job descriptions')
          ? { company: 'Acme', role: 'AI Engineer Intern', mustHave: ['ML', 'Python', 'LangChain'], niceToHave: ['Docker'], keywords: [], seniority: 'intern', location: 'Pune' }
          : { fields: [...body.matchAll(/\\"fieldId\\":\\"(f\d+)\\",\\"label/g)].map((m) => ({ fieldId: m[1], fieldType: 'yes_no_generic', option: null, confidence: 0.9 })) };
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'demo', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(reply) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      }, 100);
    });
  });
  return new Promise<{ url: string; close: () => void }>((r) =>
    server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => void server.close() })),
  );
}

test('record the demo', async ({ context, extPage, extensionId }, info) => {
  const ai = await fakeAi();
  await importExampleProfile(extPage);
  await extPage.evaluate(async (customBaseUrl) => {
    const c = (globalThis as unknown as { chrome: { storage: { local: { set: (v: unknown) => Promise<void> } } } }).chrome;
    await c.storage.local.set({ settings: { provider: 'custom', model: 'demo', apiKey: '', customBaseUrl } });
  }, ai.url);

  // The form, with a readable look and an AI job.
  const file = info.outputPath('form.html');
  writeFileSync(
    file,
    readFileSync('tests/fixtures/greenhouse/synthetic-application.html', 'utf8')
      .replaceAll('Associate Product Manager', 'AI Engineer Intern')
      .replace(/(<div class="job__description body">)[\s\S]*?(<\/div>)/, `$1${JD}$2`)
      .replace('</head>', `<style>${CSS}</style></head>`),
  );
  const url = SITE_URLS.greenhouse!;
  const form = await openFixture(context, 'greenhouse', url, file);
  await form.setViewportSize(FORM);

  // The side panel opened as a page: tell it which tab is "active".
  const tab = await extPage.evaluate(async (u) => {
    const c = (globalThis as unknown as { chrome: { tabs: { query: (q: object) => Promise<Array<{ id: number; url: string }>> } } }).chrome;
    const [t] = await c.tabs.query({ url: u });
    return { id: t!.id, url: t!.url };
  }, url);
  const panel = await context.newPage();
  await panel.setViewportSize(PANEL);
  await panel.addInitScript((t) => {
    (globalThis as unknown as { chrome: { tabs: { query: unknown } } }).chrome.tabs.query = () => Promise.resolve([t]);
  }, tab);
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);

  const stage = await context.newPage();
  const WIDTH = FORM.width + PANEL.width;
  const HEIGHT = FORM.height + 48;
  await stage.setViewportSize({ width: WIDTH, height: HEIGHT });
  const gif = GIFEncoder();
  const png = async (p: Page) => `data:image/png;base64,${(await p.screenshot()).toString('base64')}`;
  const frame = async (caption: string, ms: number) => {
    const [a, b] = [await png(form), await png(panel)];
    const rgba = await stage.evaluate(
      async ({ a, b, caption, w, h, split }) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d')!;
        const load = (src: string) => new Promise<HTMLImageElement>((r) => { const i = new Image(); i.onload = () => r(i); i.src = src; });
        g.fillStyle = '#1e293b';
        g.fillRect(0, 0, w, 48);
        g.fillStyle = '#fff';
        g.font = '600 18px system-ui';
        g.fillText(caption, 20, 30);
        g.drawImage(await load(a), 0, 48);
        g.drawImage(await load(b), split, 48);
        g.fillStyle = '#cbd5e1';
        g.fillRect(split, 48, 1, h);
        const px = g.getImageData(0, 0, w, h).data;
        let s = '';
        for (let i = 0; i < px.length; i += 0x8000) s += String.fromCharCode(...px.subarray(i, i + 0x8000));
        return btoa(s);
      },
      { a, b, caption, w: WIDTH, h: HEIGHT, split: FORM.width },
    );
    const px = new Uint8Array(Buffer.from(rgba, 'base64'));
    const palette = quantize(px, 256);
    gif.writeFrame(applyPalette(px, palette), WIDTH, HEIGHT, { palette, delay: ms });
  };
  const show = (name: string) => panel.getByRole('region', { name }).evaluate((e) => e.scrollIntoView({ block: 'start' }));

  await frame('1. Open a job page and the ApplyMind side panel', 2200);
  await panel.getByRole('tab', { name: 'Job' }).click();
  await panel.getByRole('button', { name: 'Pin JD' }).click();
  await expect(panel.getByText('/ 100 match')).toBeVisible();
  await show('Job description');
  await frame('2. Pin JD: see your match score and what to learn', 3500);
  await panel.getByRole('tab', { name: 'Resume' }).click();
  await panel.getByRole('button', { name: 'Tailor resume' }).click();
  await expect(panel.getByText('not accepted yet')).toBeVisible({ timeout: 20_000 });
  await show('Tailor resume');
  await expect(panel.getByRole('button', { name: /Download PDF/ })).toBeEnabled({ timeout: 20_000 });
  await frame('3. Tailor resume: honest rewording, nothing made up', 4000);
  await panel.getByRole('button', { name: 'Accept' }).click();
  await expect(panel.getByText('Making the PDF…')).toBeVisible();
  await expect(panel.getByRole('button', { name: /Download PDF/ })).toBeEnabled({ timeout: 20_000 });
  await panel.getByRole('button', { name: /Download PDF/ }).scrollIntoViewIfNeeded();
  await frame('4. Accept what you like, then download an ATS-friendly PDF', 3000);
  await panel.getByRole('tab', { name: 'Fill' }).click();
  await panel.evaluate(() => scrollTo(0, 0));
  await frame('5. Click Fill this form', 1500);
  await panel.getByRole('button', { name: 'Fill this form' }).click();
  await expect(panel.getByRole('button', { name: /^Review \d+ field/ })).toBeVisible({ timeout: 30_000 });
  await frame('6. Green: filled. Yellow: check it. Red: needs you', 4500);
  await panel.getByRole('button', { name: /^Review \d+ field/ }).click();
  await frame('7. Review one by one, then click Submit yourself', 4000);
  gif.finish();
  writeFileSync('docs/demo.gif', gif.bytes());
  ai.close();

  // Insights with made-up applications.
  const now = Date.now();
  const sites = ['internshala.com', 'docs.google.com/forms', 'job-boards.greenhouse.io', 'jobs.lever.co'];
  const statuses = ['applied', 'applied', 'interview', 'rejected', 'applied', 'assessment', 'applied', 'ghosted', 'offer', 'applied'];
  const missing = [['Docker', 'AWS'], ['Docker', 'Tableau'], ['Figma'], ['Docker', 'AWS', 'Kubernetes'], ['Tableau', 'Figma']];
  const file2 = info.outputPath('seed.json');
  writeFileSync(file2, JSON.stringify({
    format: 'applymind-backup', version: 1, exportedAt: new Date(now).toISOString(), settings: {},
    tables: {
      applications: Array.from({ length: 34 }, (_, i) => ({
        id: `a${i}`, company: `Company ${i}`, role: 'Intern', site: sites[Math.floor(i * 1.7) % 4], url: `https://example.com/${i}`, appliedOn: now - ((i * 2.3) % 80) * 86_400_000,
        status: statuses[i % 10], track: ['ai_engineering', 'product', 'data_science'][i % 3], fieldsTotal: 14, fieldsAutoFilled: 9 + (i % 3), fieldsUserEdited: 3, fillDurationSec: 180 + ((i * 37) % 300),
      })),
      resumeVersions: missing.map((m, i) => ({
        id: `r${i}`, track: 'product', jdKeywords: { matched: [], matchedAs: {}, missing: m }, tailored: { job: { company: `Company ${i}`, role: 'Intern' } }, pageCount: 1, createdOn: now - i,
      })),
    },
  }));
  await extPage.evaluate(() => (location.hash = '#/settings/data'));
  await extPage.getByLabel('Backup file').setInputFiles(file2);
  await expect(extPage.getByText('Restored')).toBeVisible();
  await extPage.evaluate(() => (location.hash = '#/insights'));
  await expect(extPage.locator('.recharts-bar-rectangle').first()).toBeAttached();
  await extPage.screenshot({ path: 'docs/insights.png', fullPage: true });
});
