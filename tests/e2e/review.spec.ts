// E2E: the side panel's Fill tab — a whole review from the keyboard, the form's own options, new drafts through a fake
// AI server, the clear states, and saved answers when the matching model cannot load.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFileSync } from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';
import { SITE_URLS, expect, importExampleProfile, openFixture, test } from './fixtures';

const FORM = `<!doctype html><html><head><title>Apply</title></head><body><form>
  <p><label for="email">Email</label><input id="email" type="email"></p>
  <fieldset><legend>How did you hear about us?</legend>
    <label><input type="radio" name="heard" value="l">LinkedIn</label><label><input type="radio" name="heard" value="f">Friend</label><label><input type="radio" name="heard" value="o">Other</label></fieldset>
  <p><label for="shirt">T-shirt size</label><select id="shirt"><option value="">Select…</option>${['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'].map((s) => `<option>${s}</option>`).join('')}</select></p>
  <p><label for="pet">Name of your favourite tool</label><input id="pet" type="text"></p>
  <p><label for="why">Why do you want to join us?</label><textarea id="why" maxlength="300"></textarea></p>
  <p><label for="cv">Resume</label><input id="cv" type="file"></p>
  <p><label><input id="agree" type="checkbox"> I agree to the terms and conditions</label></p>
  <button type="submit">Submit</button></form></body></html>`;

const FIRST = 'I would like to join because I built a churn prediction model in Python and want to do more of that work.';
const SHORT = 'I built a churn prediction model in Python.';
let server: Server;
let bodies: string[];
/** What the fake AI answers to the next draft requests; the last one repeats. */
let drafts: string[];

test.beforeEach(async () => {
  bodies = [];
  drafts = [FIRST];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += String(c)));
    req.on('end', () => {
      bodies.push(body);
      const isDraft = body.includes('You draft short answers');
      const reply = isDraft
        ? { company: null, role: null, drafts: [{ fieldId: 'q1', text: drafts.length > 1 ? drafts.shift() : drafts[0], usedFacts: [], confidence: 0.8 }] }
        : { fields: [...body.matchAll(/\\"fieldId\\":\\"(f\d+)\\",\\"label/g)].map((m) => ({ fieldId: m[1], fieldType: 'unknown', option: null, confidence: 0.2 })) };
      const content = JSON.stringify(reply);
      const base = { id: 'x', created: 1, model: 'fake' };
      if (/"stream":true/.test(body)) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\n`);
        res.end(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
test.afterEach(() => void server.close());

type Chrome = { storage: { local: { set: (v: unknown) => Promise<void> } }; tabs: { query: unknown } };

async function useFakeAi(extPage: Page): Promise<void> {
  await extPage.evaluate(async (customBaseUrl) => {
    await (globalThis as unknown as { chrome: Chrome }).chrome.storage.local.set({ settings: { provider: 'custom', model: 'fake', apiKey: '', customBaseUrl } });
  }, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
}

/** The side panel opened as a page: it is told which tab is "active". */
async function openPanel(context: BrowserContext, extPage: Page, extensionId: string, url: string): Promise<Page> {
  const tab = await extPage.evaluate(async (u) => {
    const [t] = await (globalThis as unknown as { chrome: { tabs: { query: (q: object) => Promise<Array<{ id: number; url: string }>> } } }).chrome.tabs.query({ url: u });
    return { id: t!.id, url: t!.url };
  }, url);
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.addInitScript((t) => {
    (globalThis as unknown as { chrome: Chrome }).chrome.tabs.query = () => Promise.resolve([t]);
  }, tab);
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  return panel;
}

async function openForm(context: BrowserContext, file: string): Promise<{ page: Page; url: string }> {
  writeFileSync(file, FORM);
  const url = SITE_URLS.internshala!;
  return { page: await openFixture(context, 'internshala', url, file), url };
}

test('a full review works from the keyboard alone, and nothing is submitted', async ({ context, extPage, extensionId }, info) => {
  await importExampleProfile(extPage);
  const { page, url } = await openForm(context, info.outputPath('form.html'));
  const panel = await openPanel(context, extPage, extensionId, url);
  const keys = panel.keyboard;
  const heading = (name: string) => panel.getByRole('heading', { name, exact: true });

  await expect(panel.getByRole('tab', { name: 'Fill' })).toHaveAttribute('aria-selected', 'true');
  await panel.getByRole('button', { name: 'Fill this form' }).focus();
  await keys.press('Enter');
  const start = panel.getByRole('button', { name: 'Review 6 fields' });
  await expect(start).toBeVisible({ timeout: 20_000 });
  await panel.screenshot({ path: info.outputPath('list.png'), fullPage: true });
  await start.focus();
  await keys.press('Enter');

  // Radio: the form's own options. The heading has the focus, so arrows move between fields.
  await expect(heading('How did you hear about us?')).toBeFocused();
  await expect(panel.getByText('Review 1 of 6')).toBeVisible();
  await keys.press('ArrowRight');
  await expect(heading('T-shirt size')).toBeFocused();
  await keys.press('ArrowLeft');
  await expect(heading('How did you hear about us?')).toBeFocused();
  await keys.press('Enter');
  await expect(panel.getByText('Pick an answer first')).toBeVisible(); // nothing chosen yet
  await keys.press('e');
  await expect(panel.getByRole('radio', { name: 'LinkedIn' })).toBeFocused();
  await keys.press('Space');
  await keys.press('ArrowRight'); // moves inside the options, not to the next field
  await expect(panel.getByRole('radio', { name: 'Friend' })).toBeChecked();
  await expect(heading('How did you hear about us?')).toBeVisible();
  await keys.press('Escape');
  await keys.press('Enter');
  await expect(page.locator('input[value="f"]')).toBeChecked();

  // Dropdown with many options.
  await expect(heading('T-shirt size')).toBeFocused();
  await keys.press('e');
  await expect(panel.getByRole('combobox', { name: 'T-shirt size' })).toBeFocused();
  await panel.getByRole('combobox', { name: 'T-shirt size' }).selectOption('XL');
  await keys.press('Escape');
  await keys.press('Enter');
  await expect(page.locator('#shirt')).toHaveValue('XL');

  // Short text: "e" opens the box without landing in it, and Enter in the box accepts nothing.
  await expect(heading('Name of your favourite tool')).toBeFocused();
  await keys.press('e');
  await keys.type('Notebook e');
  await keys.press('Enter');
  await keys.press('ArrowLeft');
  await expect(heading('Name of your favourite tool')).toBeVisible();
  await expect(page.locator('#pet')).toHaveValue('');
  await expect(panel.getByRole('textbox')).toHaveValue('Notebook e');
  await keys.press('Tab');
  await expect(panel.getByRole('button', { name: 'Accept and next' })).toBeFocused();
  await keys.press('Enter');
  await expect(page.locator('#pet')).toHaveValue('Notebook e');

  // Written answer: Enter adds a line, Ctrl+Enter accepts.
  await expect(heading('Why do you want to join us?')).toBeFocused();
  await keys.press('e');
  await keys.type('One');
  await keys.press('Enter');
  await keys.type('Two');
  await expect(panel.getByText('7 of 300 characters')).toBeVisible();
  await panel.screenshot({ path: info.outputPath('review.png'), fullPage: true });
  await keys.press('Control+Enter');
  await expect(page.locator('#why')).toHaveValue('One\nTwo');

  // Upload and consent: only confirmed here, never done from the panel.
  await expect(heading('Resume')).toBeFocused();
  await expect(panel.getByText('ApplyMind never uploads files')).toBeVisible();
  // A focused button keeps its own Enter: Skip skips.
  await panel.getByRole('button', { name: 'Skip' }).focus();
  await keys.press('Enter');
  await expect(panel.getByText('Review 6 of 6')).toBeVisible();
  await keys.press('Enter');
  await expect(page.locator('#agree')).not.toBeChecked();

  // The skipped one is still there; after it the form is ready.
  await panel.getByRole('button', { name: 'Review 1 field' }).click();
  await expect(heading('Resume')).toBeFocused();
  await keys.press('Enter');
  await expect(panel.getByText('Ready to submit on the page')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __submitted?: boolean }).__submitted)).toBe(false);

  // Fill again keeps the marks of what ApplyMind filled.
  await panel.getByRole('button', { name: 'More actions' }).click();
  await panel.getByRole('menuitem', { name: 'Fill again' }).click();
  await expect(panel.getByRole('button', { name: 'Email: filled' })).toBeVisible();
  await panel.getByRole('button', { name: 'More actions' }).click();
  await panel.getByRole('menuitem', { name: 'Revert all' }).click();
  await expect(page.locator('#why')).toHaveValue('');
  await expect(panel.getByRole('button', { name: 'Fill this form' })).toBeVisible();
});

test('Try again, Shorter and Longer replace the draft; a dishonest one is refused and changes nothing', async ({ context, extPage, extensionId }, info) => {
  await importExampleProfile(extPage);
  await useFakeAi(extPage);
  const { page, url } = await openForm(context, info.outputPath('form.html'));
  const panel = await openPanel(context, extPage, extensionId, url);
  const why = page.locator('#why');
  await panel.getByRole('button', { name: 'Fill this form' }).click();
  await expect(why).toHaveValue(FIRST, { timeout: 20_000 });
  await panel.getByRole('button', { name: 'Open: Why do you want to join us?' }).click();
  await expect(panel.getByText(`${FIRST.length} of 300 characters`)).toBeVisible();

  const heading = panel.getByRole('heading', { name: 'Why do you want to join us?' });
  drafts = [SHORT];
  await panel.getByRole('button', { name: 'Shorter' }).click();
  await expect(why).toHaveValue(SHORT);
  await expect(panel.getByText(`${SHORT.length} of 300 characters`)).toBeVisible();
  await expect(heading).toBeFocused();
  expect(bodies.at(-1)).toContain('shorter');
  await expect(why).toHaveAttribute('data-applymind-status', 'suggested'); // still to be accepted
  await panel.screenshot({ path: info.outputPath('draft.png'), fullPage: true });

  // Longer, with a skill the profile does not have: refused twice, then the text stays.
  drafts = [`${SHORT} I also run Kubernetes clusters.`];
  const before = bodies.length;
  await panel.getByRole('button', { name: 'Longer' }).click();
  await expect(panel.getByText(/it names "Kubernetes".*Your text is unchanged/)).toBeVisible();
  expect(bodies.length - before).toBe(2);
  await expect(why).toHaveValue(SHORT);

  // Edited in the panel, then Try again starts from that text. A phone number in it never leaves the browser.
  drafts = ['I want to join because the work suits me.'];
  await panel.keyboard.press('e');
  await expect(panel.getByRole('textbox')).toBeFocused();
  await panel.getByRole('textbox').fill('I like this work. Call me on 9000000000.');
  await panel.getByRole('button', { name: 'Try again' }).click();
  await expect(why).toHaveValue('I want to join because the work suits me.');
  expect(bodies.at(-1)).toContain('I like this work.');
  for (const b of bodies) expect(b).not.toMatch(/9000000000|asha@|Asha/);

  // What was sent: all of it under this form, with the phone number shown as held back. The form's address was not sent.
  await extPage.evaluate(() => (location.hash = '#/sent'));
  const groups = extPage.getByRole('list', { name: 'Requests by form' }).locator(':scope > li');
  await expect(groups).toHaveCount(1);
  await expect(groups).toContainText('Held back: your name, phone');
  await expect(groups).toContainText('internshala.com/application/form/applymind-test');
  for (const b of bodies) expect(b).not.toContain('applymind-test');

  await panel.keyboard.press('Enter');
  await expect(why).toHaveAttribute('data-applymind-status', 'filled');
});

test('says what is missing: no profile, no form, site turned off', async ({ context, extPage, extensionId }, info) => {
  const file = info.outputPath('empty.html');
  writeFileSync(file, '<!doctype html><title>Jobs</title><p>Nothing to fill here.</p>');
  const url = SITE_URLS.internshala!;
  await openFixture(context, 'internshala', url, file);
  const panel = await openPanel(context, extPage, extensionId, url);
  await expect(panel.getByText('Add your profile first')).toBeVisible();
  await importExampleProfile(extPage);
  await expect(panel.getByText('AI is not set up')).toBeVisible();
  await panel.getByRole('button', { name: 'Fill this form' }).click();
  await expect(panel.getByText('No form found on this page')).toBeVisible();
  await panel.getByRole('button', { name: 'More actions' }).click();
  await panel.getByRole('menuitem', { name: 'Turn off on this site' }).click();
  await expect(panel.getByText('ApplyMind is turned off on internshala.com')).toBeVisible();
  await panel.getByRole('button', { name: 'Turn on for this site' }).click();
  await expect(panel.getByText('No form found on this page')).toBeVisible();

  // Nothing pinned: the Resume tab says where to start.
  await panel.getByRole('tab', { name: 'Resume' }).click();
  await panel.getByRole('button', { name: 'Go to Job' }).click();
  await expect(panel.getByText('No job pinned')).toBeVisible();
});

test('without the matching model it says so, and still uses answers to questions worded the same', async ({ context, extPage, extensionId, serviceWorker }, info) => {
  await importExampleProfile(extPage);
  await serviceWorker.evaluate(() => {
    const c = (globalThis as unknown as { chrome: { offscreen: { createDocument: () => Promise<void> } } }).chrome;
    c.offscreen.createDocument = () => Promise.reject(new Error('blocked by the test'));
  });
  const backup = info.outputPath('answers.json');
  const base = { fieldType: 'unknown', embedding: [], embeddingModel: '', type: 'semi_fixed', locked: false, draftOnly: false, needsConfirm: false, timesUsed: 1, lastUsed: 1, sourceSite: 'x', createdAt: 1, updatedAt: 1 };
  writeFileSync(backup, JSON.stringify({
    format: 'applymind-backup', version: 1, exportedAt: new Date().toISOString(), settings: {},
    tables: { answers: [{ ...base, id: 'a', question: 'Name of your favourite tool?', answer: 'Notion' }, { ...base, id: 'b', question: 'What size of T-shirt do you wear?', answer: 'L' }] },
  }));
  await extPage.evaluate(() => (location.hash = '#/settings/data'));
  await extPage.getByLabel('Backup file').setInputFiles(backup);
  await expect(extPage.getByText('Restored')).toBeVisible();

  const { page, url } = await openForm(context, info.outputPath('form.html'));
  const panel = await openPanel(context, extPage, extensionId, url);
  await panel.getByRole('button', { name: 'Fill this form' }).click();
  await expect(page.locator('#pet')).toHaveValue('Notion', { timeout: 20_000 });
  await expect(page.locator('#shirt')).toHaveValue('');
  await expect(panel.getByText(/The matching model could not load, so saved answers were used only for questions worded the same/)).toBeVisible();
});
