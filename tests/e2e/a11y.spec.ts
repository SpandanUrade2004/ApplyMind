// E2E: every screen against the accessibility rules of axe-core, in both themes, and in windows as small as 200% zoom
// makes them, with names that are longer than any box.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext, Page, TestInfo } from '@playwright/test';
import { SITE_URLS, expect, importExampleProfile, openFixture, sendToBackground, test } from './fixtures';

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const now = Date.now();
const DAY = 86_400_000;
const LONG = 'Associate Product Manager and Data Platform Engineering Graduate Trainee';
const WORD = 'Donaudampfschifffahrtselektrizitaetenhauptbetriebswerk'; // no place to break it

/** Everything axe finds wrong, one line per element. Collected, so one run shows all of it. */
async function broken(page: Page): Promise<string[]> {
  if (!(await page.evaluate(() => 'axe' in window))) await page.evaluate(AXE);
  return page.evaluate(async (values) => {
    const { axe } = window as unknown as { axe: { run: (root: Document, o: object) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[]; failureSummary: string }> }> }> } };
    const { violations } = await axe.run(document, { runOnly: { type: 'tag', values } });
    return violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')} | ${n.failureSummary.split('\n')[1]?.trim()}`));
  }, RULES);
}
/** What sticks out of the window sideways. Things inside a box that scrolls by itself are fine. */
const stickingOut = (page: Page) =>
  page.evaluate(() => {
    // A dialog is as wide as the window lets it be, and what is in it must not make it scroll sideways.
    const inside = [...document.querySelectorAll('dialog[open], dialog[open] *')].filter((el) => el.scrollWidth > el.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowX));
    if (inside.length) return inside.map((el) => `scrolls sideways: ${el.tagName} ${el.className.toString().slice(0, 60)}`);
    if (document.documentElement.scrollWidth <= innerWidth) return [];
    const scrolls = (el: Element | null): boolean => !!el && el !== document.body && (/(auto|scroll|hidden)/.test(getComputedStyle(el).overflowX) || scrolls(el.parentElement));
    return [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > innerWidth + 1 && !scrolls(el)).slice(0, 4).map((el) => `${el.tagName} ${el.className.toString().slice(0, 60)} "${el.textContent?.slice(0, 30)}"`);
  });

async function inBothThemes(page: Page, name: string, found: string[]): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    // The new theme is drawn first: measured in the middle of the switch, half of the page still has the old colours.
    await page.waitForTimeout(250);
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));
    found.push(...(await broken(page)).map((b) => `${name} (${colorScheme}): ${b}`));
  }
}

const go = (page: Page, to: string) => page.evaluate((h) => void (location.hash = `#/${h}`), to);
const app = (i: number, over: object = {}) => ({
  id: `a${i}`, company: `Company ${i}`, role: 'Data Intern', site: 'jobs.lever.co', url: `https://jobs.lever.co/c${i}/1`, appliedOn: now - (i + 1) * 4 * DAY, status: ['applied', 'interview', 'offer', 'rejected'][i % 4],
  track: 'product', fieldsTotal: 4, fieldsAutoFilled: 2, fieldsUserEdited: 1, fillDurationSec: 240, marks: ['filled', 'suggested', 'needs_you', 'skipped'], ...over,
});
const answer = (id: string, question: string, text: string, over: object = {}) => ({
  id, question, fieldType: 'unknown', embedding: [], embeddingModel: '', answer: text, type: 'semi_fixed', locked: false, draftOnly: false, needsConfirm: false, timesUsed: 1, lastUsed: now, sourceSite: 'jobs.lever.co', createdAt: now, updatedAt: now, ...over,
});
const JOB = { company: `${WORD} Private Limited`, role: LONG, url: 'https://jobs.lever.co/x/1', score: 67, jdText: 'We need Python and Docker.' };
const RESUME = {
  summary: 'Engineer.', skills: [{ group: 'Languages', names: ['Python'] }], experience: [{ title: LONG, company: WORD, dates: 'Jan 2025 – Present', bullets: ['Built a churn model in Python'] }],
  projects: [], education: [], certifications: [], languages: [],
};
const resumeRow = (id: string, bullet: string) => ({
  id, track: 'product', jdKeywords: { matched: ['Python'], matchedAs: {}, missing: ['Docker', WORD] }, pageCount: 1, createdOn: now,
  tailored: { ...RESUME, job: JOB, experience: [{ ...RESUME.experience[0], bullets: [bullet] }] },
});
const TABLES = {
  applications: [app(0, { role: LONG, company: `${WORD} Private Limited`, followUpOn: now - DAY, notes: 'Call them', resumeVersionId: 'v1', jdText: 'Job text', statusHistory: [{ status: 'applied', at: now - 5 * DAY }] }), ...[1, 2, 3, 4, 5, 6].map((i) => app(i)), app(7, { manual: true, site: 'Referral', url: '', marks: [], fieldsTotal: 0 })],
  answers: [
    answer('q1', 'Do you own a laptop?', 'Yes', { locked: true }), answer('q2', 'Do you own a laptop', WORD.repeat(3), { needsConfirm: true }),
    answer('q3', `Why do you want to work at a company such as ${WORD}, and what would you do in the first thirty days?`, 'I like {COMPANY}.', { type: 'open', draftOnly: true, variants: [{ question: 'Why us?', embedding: [] }] }),
  ],
  resumeVersions: [resumeRow('v1', 'Built a churn model in Python'), resumeRow('v2', 'Built an ML churn model in Python')],
  requestLog: [
    { id: 'r1', timestamp: now, provider: 'groq', model: `openai/${WORD}`, task: 'draft_open_answers', promptVersion: '1.6.0', promptText: `Rules.\n\n---\n\nI am {NAME}. ${WORD.repeat(3)}`, responseText: '{}', durationMs: 900, ok: true, form: `jobs.lever.co/${WORD}/${WORD}` },
    { id: 'r2', timestamp: now - 1, provider: 'groq', model: 'm', task: 'classify_fields', promptVersion: '1.3.0', promptText: 'x', responseText: '', durationMs: 900, ok: false, error: 'Groq is busy right now.' },
  ],
  pinnedJd: [{
    id: 'current', text: 'We need Python, ML and Docker. '.repeat(8), url: JOB.url, company: JOB.company, role: LONG, pinnedAt: now, source: 'site', track: 'ai_engineering',
    extracted: { company: null, role: null, mustHave: ['Python', 'ML', 'Docker'], niceToHave: [WORD], keywords: [], seniority: null, location: null },
    tailoring: {
      track: 'ai_engineering', createdAt: now, included: ['exp-1', 'proj-1'],
      bullets: [
        { id: 'exp-1-b1', entryId: 'exp-1', where: 'Machine Learning Intern, Example Analytics', original: 'Built a churn prediction model in Python and scikit-learn that reached 0.86 AUC on 50k customer records', keywords: ['ML'], proposed: 'Built an ML churn prediction model in Python and scikit-learn that reached 0.86 AUC on 50k customer records', choice: 'original' },
        { id: 'proj-1-b1', entryId: 'proj-1', where: 'Doc Q&A Bot', original: 'Built a retrieval-augmented Q&A bot over 200 PDF manuals using LangChain and FAISS', keywords: ['Docker'], rejected: { text: 'Built a bot on Docker', problems: ['adds "Docker"'] }, choice: 'original' },
      ],
    },
  }],
};
async function restore(page: Page, info: TestInfo): Promise<void> {
  const file = info.outputPath('seed.json');
  writeFileSync(file, JSON.stringify({ format: 'applymind-backup', version: 1, exportedAt: new Date().toISOString(), settings: {}, tables: TABLES }));
  await go(page, 'settings/data');
  await page.getByLabel('Backup file').setInputFiles(file);
  await expect(page.getByText('Restored')).toBeVisible();
}

const PAGES = [
  'home', 'tracker', 'answers', 'resumes', 'insights', 'sent', ...['contact', 'education', 'experience', 'projects', 'skills', 'preferences', 'more'].map((s) => `profile/${s}`),
  ...['ai', 'matching', 'appearance', 'sites', 'data'].map((s) => `settings/${s}`),
];
/** Pages, and what can be opened on them. */
async function eachScreen(page: Page, visit: (name: string) => Promise<void>): Promise<void> {
  for (const id of PAGES) {
    await go(page, id);
    await expect(page.locator('main h1')).toBeVisible();
    await page.waitForTimeout(id === 'insights' ? 300 : 80);
    await visit(id);
  }
  await go(page, 'tracker');
  await page.getByRole('radio', { name: 'Kanban' }).check();
  await visit('board');
  await go(page, 'tracker/a0');
  await expect(page.getByRole('dialog')).toBeVisible();
  await visit('drawer');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Add an application' }).click();
  await page.getByRole('button', { name: 'Add application', exact: true }).click(); // with its message
  await expect(page.getByRole('heading', { name: 'Add an application' })).toBeInViewport(); // only the middle scrolls
  await expect(page.getByRole('button', { name: 'Add application', exact: true })).toBeInViewport({ ratio: 1 });
  await visit('add application');
  await page.keyboard.press('Escape');
  await go(page, 'answers/q3');
  for (const q of ['Do you own a laptop?', 'Do you own a laptop']) await page.getByLabel(`Select “${q}” to merge`, { exact: true }).check();
  await visit('merge');
  await page.getByRole('region', { name: 'Merge' }).getByRole('button', { name: 'Cancel' }).click();
  await go(page, 'resumes');
  for (const box of await page.getByRole('checkbox', { name: 'Compare' }).all()) await box.check();
  await visit('compare');
  await go(page, 'sent');
  await page.locator('main summary').first().click();
  await page.locator('main summary').nth(1).click();
  await visit('a request');
  await go(page, 'profile/skills');
  await page.getByRole('button', { name: 'Python', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill(WORD);
  await visit('unsaved skill');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.keyboard.type('data');
  await visit('search');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Leave this page?' })).toBeVisible();
  await visit('leave');
  await page.getByRole('button', { name: 'Leave without saving' }).click();
}

test('dashboard: no accessibility problems on any page', async ({ extPage: page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const found: string[] = [];
  for (const id of ['profile', 'home', 'tracker', 'answers', 'resumes', 'insights', 'sent']) {
    await go(page, id);
    await expect(page.locator('main h1')).toBeVisible();
    await inBothThemes(page, `empty ${id}`, found);
  }
  await go(page, 'profile');
  await importExampleProfile(page);
  await restore(page, info);
  await eachScreen(page, (name) => inBothThemes(page, name, found));
  expect([...new Set(found)]).toEqual([]);
});

test('dashboard: fits small windows and 200% zoom', async ({ extPage: page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await importExampleProfile(page);
  await restore(page, info);
  const found: string[] = [];
  // 640 is a 1280 window at 200%.
  for (const width of [640, 400]) {
    await page.setViewportSize({ width, height: 450 });
    await eachScreen(page, async (name) => {
      found.push(...(await stickingOut(page)).map((s) => `${width} ${name}: ${s}`));
      await page.screenshot({ path: info.outputPath(`${width}-${name.replace(/\W+/g, '-')}.png`), fullPage: true });
    });
  }
  expect(found).toEqual([]);
});

test('dashboard with the keyboard: past the menu, page names in the title, and the pages menu in a small window', async ({ extPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await go(page, 'tracker');
  await expect(page).toHaveTitle('Tracker – ApplyMind');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Tracker' })).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('button', { name: 'Skip to the page' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.locator('main button').first()).toBeFocused();

  await page.setViewportSize({ width: 640, height: 450 });
  await expect(page.getByRole('link', { name: 'Insights' })).toBeHidden();
  await page.getByRole('button', { name: 'Pages' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Tracker' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('menuitem', { name: 'Home' })).toBeFocused();
  for (const key of ['ArrowUp', 'ArrowUp', 'ArrowUp']) await page.keyboard.press(key); // from the first item, round to the end
  await page.keyboard.press('Enter');
  await expect(page).toHaveTitle('Insights – ApplyMind');
});

test('a page that fails says so, and the others still work', async ({ extPage: page }) => {
  await importExampleProfile(page);
  // A row no version of ApplyMind writes, put straight into the database.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('applymind');
        open.onsuccess = () => {
          const tx = open.result.transaction('applications', 'readwrite');
          tx.objectStore('applications').put({ id: 'bad', company: 'Acme', role: 'Intern', site: 'x', url: '', appliedOn: 1, status: 'applied', fieldsTotal: 0, fieldsAutoFilled: 0, fieldsUserEdited: 0, fillDurationSec: 0, statusHistory: 5 });
          tx.oncomplete = () => resolve(open.result.close());
        };
      }),
  );
  await go(page, 'insights');
  await expect(page.getByRole('alert')).toContainText('This page stopped working');
  await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
  await page.getByRole('link', { name: 'Tracker' }).click();
  await expect(page.getByRole('heading', { name: 'Tracker' })).toBeVisible();
});

const FORM = `<!doctype html><html><head><title>Apply</title></head><body><form>
  <p><label for="email">Email</label><input id="email" type="email"></p>
  <fieldset><legend>How did you hear about ${WORD}?</legend>
    <label><input type="radio" name="heard" value="l">LinkedIn</label><label><input type="radio" name="heard" value="f">${WORD}</label></fieldset>
  <p><label for="shirt">T-shirt size</label><select id="shirt"><option value="">Select…</option>${['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'].map((s) => `<option>${s}</option>`).join('')}</select></p>
  <p><label for="ctc">Notice period</label><input id="ctc"></p>
  <p><label for="why">Why do you want to join us?</label><textarea id="why" maxlength="300"></textarea></p>
  <p><label for="cv">Resume</label><input id="cv" type="file"></p>
  <p><label><input id="agree" type="checkbox"> I agree to the terms and conditions</label></p>
  <button type="submit">Submit</button></form></body></html>`;

async function openPanel(context: BrowserContext, extPage: Page, extensionId: string, url: string, file = 'sidepanel'): Promise<Page> {
  const tab = await extPage.evaluate(async (u) => {
    const [t] = await (globalThis as unknown as { chrome: { tabs: { query: (q: object) => Promise<Array<{ id: number; url: string }>> } } }).chrome.tabs.query({ url: u });
    return { id: t!.id, url: t!.url };
  }, url);
  const panel = await context.newPage();
  await panel.addInitScript((t) => {
    (globalThis as unknown as { chrome: { tabs: { query: unknown } } }).chrome.tabs.query = () => Promise.resolve([t]);
  }, tab);
  await panel.goto(`chrome-extension://${extensionId}/${file}.html`);
  return panel;
}

test('side panel and popup: no accessibility problems, and they fit a narrow panel', async ({ context, extPage, extensionId }, info) => {
  test.setTimeout(120_000);
  await importExampleProfile(extPage);
  await restore(extPage, info);
  const file = info.outputPath('form.html');
  writeFileSync(file, FORM);
  const url = SITE_URLS.internshala!;
  await openFixture(context, 'internshala', url, file);
  const found: string[] = [];
  const panel = await openPanel(context, extPage, extensionId, url);
  const look = async (name: string) => {
    await panel.setViewportSize({ width: 400, height: 800 });
    await inBothThemes(panel, name, found);
    // 360 is the narrowest Chrome makes it; 240 is that panel at 150%.
    for (const width of [320, 240]) {
      await panel.setViewportSize({ width, height: 800 });
      await panel.waitForTimeout(60);
      found.push(...(await stickingOut(panel)).map((s) => `${width} ${name}: ${s}`));
      await panel.screenshot({ path: info.outputPath(`panel-${width}-${name.replace(/\W+/g, '-')}.png`), fullPage: true });
    }
    await panel.setViewportSize({ width: 400, height: 800 });
  };
  await expect(panel.getByRole('button', { name: 'Fill this form' })).toBeVisible();
  await look('before');
  const popup = await openPanel(context, extPage, extensionId, url, 'popup');
  await popup.setViewportSize({ width: 320, height: 500 });
  await expect(popup.getByRole('button', { name: 'Fill this form' })).toBeVisible();
  await inBothThemes(popup, 'popup before', found);

  expect((await sendToBackground(extPage, 'fillTab', url)).ok).toBe(true);
  await expect(panel.getByRole('button', { name: /^Review \d+ fields/ })).toBeVisible();
  await look('lists');
  await expect(popup.getByRole('button', { name: /^Review \d+ fields/ })).toBeVisible();
  await inBothThemes(popup, 'popup after', found);
  found.push(...(await stickingOut(popup)).map((s) => `popup: ${s}`));

  await panel.getByRole('button', { name: /^Review \d+ fields/ }).click();
  const total = Number(/of (\d+)/.exec((await panel.getByText(/^Review \d+ of \d+$/).first().textContent()) ?? '')?.[1] ?? 0);
  expect(total).toBeGreaterThan(3);
  for (let i = 1; i <= total; i++) {
    await look(`review ${i}`);
    if (i < total) await panel.keyboard.press('ArrowRight');
  }
  await panel.getByRole('tab', { name: 'Job' }).click();
  await panel.getByText('How the score was worked out').click();
  await look('job');
  await panel.getByRole('tab', { name: 'Resume' }).click();
  await expect(panel.getByRole('img', { name: /^Page 1 of/ })).toBeVisible({ timeout: 20_000 });
  await look('resume');
  await panel.getByRole('button', { name: 'More actions' }).click();
  await look('menu');
  expect([...new Set(found)]).toEqual([]);
});
