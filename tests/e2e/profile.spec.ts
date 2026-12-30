// E2E: the Profile page (sections, unsaved edits, resume import against a fake local AI server) and the Answer bank's list and detail.
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page, TestInfo } from '@playwright/test';
import { expect, importExampleProfile, test } from './fixtures';

const RESUME = [
  'Ravi Sample',
  'ravi.sample@example.org | +91 98765 43210 | linkedin.com/in/ravi-sample',
  'EDUCATION',
  'B.Tech, Computer Engineering, City Institute of Technology, 2021 - 2025',
  'EXPERIENCE',
  'Data Analyst Intern, Initech, Jan 2025 - Jun 2025',
  'Built a sales dashboard in Power BI used by 12 managers',
  'Cleaned 40k customer records with Python',
  'Campus Ambassador, Hooli',
  'Ran 3 workshops for 200 students',
  'PROJECTS',
  'Bus Tracker',
  'Built a live bus map with React',
  'SKILLS: Python, SQL, Power BI',
  'LANGUAGES: English, Hindi',
];
const PARSED = {
  education: [{ level: 'ug', institution: 'City Institute of Technology', board: null, degree: 'B.Tech', branch: 'Computer Engineering', startYear: 2021, endYear: 2025, scoreKind: null, scoreValue: null, scoreOutOf: null }],
  experience: [
    { company: 'Initech', title: 'Data Analyst Intern', mode: null, start: '2025-01', end: '2025-06', bullets: ['Built a sales dashboard in Power BI used by 12 managers', 'Cleaned 40k customer records with Python'] },
    { company: 'Hooli', title: 'Campus Ambassador', mode: null, start: null, end: null, bullets: ['Ran 3 workshops for 200 students'] },
  ],
  projects: [{ name: 'Bus Tracker', tech: ['React'], bullets: ['Built a live bus map with React'] }],
  skills: ['Python', 'SQL', 'Power BI', 'Kubernetes'], // the last one is not in the resume
  certifications: [],
  languages: ['English', 'Hindi'],
};

/** A one-page text PDF, one line of text per entry. */
function pdf(lines: string[]): Buffer {
  const text = lines.map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) Tj T*`).join('\n');
  const stream = `BT /F1 11 Tf 16 TL 50 780 Td\n${text}\nET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

const go = (page: Page, to: string) => page.evaluate((h) => void (location.hash = `#/${h}`), to);
const storedProfile = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<any>((resolve) => { // eslint-disable-line @typescript-eslint/no-explicit-any -- a raw database row
        const open = indexedDB.open('applymind');
        open.onsuccess = () => {
          const get = open.result.transaction('profile').objectStore('profile').get('me');
          get.onsuccess = () => {
            open.result.close();
            resolve(get.result);
          };
        };
      }),
  );
async function shoot(page: Page, info: TestInfo, name: string): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(250); // colours fade over
    await page.screenshot({ path: info.outputPath(`${name}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const sections = (page: Page) => page.getByRole('navigation', { name: 'Profile sections' });

test('a new user goes from a resume PDF to a saved profile', async ({ extPage: page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const prompts: string[] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += String(c)));
    req.on('end', () => {
      prompts.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'fake', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(PARSED) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const file = { name: 'ravi.pdf', mimeType: 'application/pdf', buffer: pdf(RESUME) };
    await shoot(page, info, 'profile-none');

    // Without AI: the contact details are read on this computer and still offered.
    await page.getByLabel('Resume PDF').setInputFiles(file);
    await expect(page.getByRole('heading', { name: 'What to add from your resume' })).toBeVisible();
    await expect(page.getByText('Only your name and contact details could be read.')).toBeVisible();
    await expect(page.getByRole('checkbox')).toHaveCount(4); // name, email, phone, LinkedIn
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(prompts).toHaveLength(0);

    await page.evaluate(async (baseUrl) => {
      const c = (globalThis as unknown as { chrome: { storage: { local: { set: (v: unknown) => Promise<void> } } } }).chrome;
      await c.storage.local.set({ settings: { provider: 'custom', model: 'fake', apiKey: '', customBaseUrl: baseUrl } });
    }, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
    await page.getByLabel('Resume PDF').setInputFiles(file);
    const skills = page.getByRole('region', { name: 'Skills' });
    await expect(skills.getByRole('listitem')).toHaveText(['Python', 'SQL', 'Power BI']);
    await expect(page.getByText('1 item was left out')).toBeVisible();
    await expect(page.getByText('The resume does not say the start month.')).toBeVisible();
    await expect(page.getByText('The resume does not say the score.')).toBeVisible();
    // Rule 3: what went to the AI has none of the contact details.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Initech');
    expect(prompts[0]).not.toMatch(/ravi|98765|linkedin\.com/i);
    await shoot(page, info, 'resume-review');

    // Leaving now asks, and Stay keeps the review.
    await go(page, 'home');
    const ask = page.getByRole('dialog', { name: 'Leave this page?' });
    await expect(ask).toContainText('You have not added anything from your resume yet');
    await expect(ask.getByRole('button', { name: 'Save and leave' })).toHaveCount(0);
    await ask.getByRole('button', { name: 'Stay' }).click();

    // One skill is not wanted.
    await skills.getByRole('checkbox', { name: 'SQL' }).uncheck();
    await page.getByRole('button', { name: /^Add \d+ items$/ }).click();
    await expect(page.getByText('from your resume. Look through the sections, then save.')).toBeVisible();
    expect(await storedProfile(page)).toBeUndefined(); // nothing is stored before Save
    await expect(sections(page).getByRole('link', { name: /Contact/ })).toHaveText('Contact2 missing'); // city and state
    await page.getByLabel('City', { exact: true }).fill('Nagpur');
    await page.getByLabel('State', { exact: true }).fill('Maharashtra');
    await expect(sections(page).getByRole('link', { name: 'Contact complete' })).toBeVisible();
    await shoot(page, info, 'profile-contact');

    // Save goes to what blocks it.
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Experience 2, start: Pick a month.');
    const start = page.getByLabel('Start', { exact: true });
    await expect(start).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Experience' })).toBeVisible();
    await shoot(page, info, 'profile-problem');
    await start.fill('2024-08');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Profile saved.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Unsaved changes' })).toHaveCount(0);
    const saved = await storedProfile(page);
    expect(saved.identity).toMatchObject({ fullName: 'Ravi Sample', firstName: 'Ravi', email: 'ravi.sample@example.org', phone: '9876543210', city: 'Nagpur' });
    expect(saved.skills.map((s: { name: string }) => s.name)).toEqual(['Python', 'Power BI']);
    expect(saved.experience.map((x: { start: string }) => x.start)).toEqual(['2025-01', '2024-08']);

    // The same resume again: only what was left out is new.
    await page.getByLabel('Resume PDF').setInputFiles(file);
    await expect(page.getByRole('checkbox')).toHaveCount(1);
    await expect(page.getByRole('checkbox', { name: 'SQL' })).toBeChecked();
  } finally {
    server.close();
  }
});

test('sections, tags, reordering and unsaved edits', async ({ extPage: page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await importExampleProfile(page);
  const bar = page.getByRole('region', { name: 'Unsaved changes' });
  await expect(bar).toHaveCount(0);

  // Tags: Enter, comma, paste-like text, no doubles, Backspace.
  await sections(page).getByRole('link', { name: /Job preferences/ }).click();
  const cities = page.getByLabel('Preferred cities');
  await cities.pressSequentially('Nagpur,pune,');
  await cities.pressSequentially('Mumbai');
  await cities.press('Enter');
  await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(4); // Pune only once
  await cities.press('Backspace');
  await page.getByRole('button', { name: 'Remove Pune' }).click();
  await expect(bar).toBeVisible();
  await page.getByLabel('Available from').fill('2026-03-01');
  await shoot(page, info, 'profile-preferences');

  // Undoing the edits by hand is not a change either.
  await bar.getByRole('button', { name: 'Discard' }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove Pune' })).toBeVisible();

  // Experience: a second job, then bullets moved by button and by dragging.
  await sections(page).getByRole('link', { name: /Experience/ }).click();
  await page.getByRole('button', { name: 'Add experience' }).click();
  await page.getByLabel('Job title').first().fill('Teaching Assistant');
  await page.getByLabel('Company').first().fill('Example Institute');
  await page.getByLabel('Start', { exact: true }).first().fill('2025-01');
  await expect(sections(page).getByRole('link', { name: /Experience/ })).toHaveText('Experience1 missing');
  await page.getByLabel('Job title').nth(1).fill('ML Intern'); // the one that was there is open too
  await page.getByLabel('Bullet 1', { exact: true }).first().fill('First');
  for (const text of ['Second', 'Third']) {
    await page.getByRole('button', { name: 'Add bullet' }).first().click();
    await page.getByLabel(`Bullet ${text === 'Second' ? 2 : 3}`, { exact: true }).fill(text);
  }
  const order = () => page.getByLabel(/^Bullet \d$/).evaluateAll((els) => els.slice(0, 3).map((e) => (e as HTMLTextAreaElement).value));
  await page.getByRole('button', { name: 'Move bullet 3 up' }).click();
  expect(await order()).toEqual(['First', 'Third', 'Second']);
  await expect(page.getByRole('button', { name: 'Move bullet 2 up' })).toBeFocused(); // follows the bullet
  await page.keyboard.press('Enter');
  expect(await order()).toEqual(['Third', 'First', 'Second']);
  await expect(page.getByRole('button', { name: 'Move bullet 1 down' })).toBeFocused(); // up is off at the top
  const row = (text: string) => page.locator('li', { has: page.getByText(text, { exact: true }) }).last();
  await row('Third').locator('[data-grip]').dragTo(row('Second'), { targetPosition: { x: 20, y: (await row('Second').boundingBox())!.height - 4 } });
  expect(await order()).toEqual(['First', 'Second', 'Third']);
  await shoot(page, info, 'profile-experience');

  // Removed by mistake: Undo, without touching the other edits.
  await page.getByRole('button', { name: 'Remove Teaching Assistant, Example Institute' }).click();
  await expect(page.getByLabel('Job title')).toHaveCount(1);
  const [toast, saveBar] = [page.getByRole('button', { name: 'Undo' }), bar];
  expect((await toast.boundingBox())!.y + (await toast.boundingBox())!.height).toBeLessThan((await saveBar.boundingBox())!.y); // side by side, not on top
  await page.screenshot({ path: info.outputPath('profile-undo.png') });
  await toast.click();
  expect(await order()).toEqual(['First', 'Second', 'Third']);

  // Another section keeps the draft; another page asks first.
  await sections(page).getByRole('link', { name: /Skills/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByLabel('Add skills').fill('FastAPI, python,');
  await expect(page.getByText('python: already in the list.')).toBeVisible();
  await page.getByRole('button', { name: 'FastAPI' }).click();
  await page.getByLabel('Other names').fill('Fast API');
  await page.getByLabel('Group', { exact: true }).fill('Tools');
  await shoot(page, info, 'profile-skills');
  const ask = page.getByRole('dialog', { name: 'Leave this page?' });
  await page.getByRole('link', { name: 'Tracker' }).click();
  await expect(ask).toContainText('You have not saved your profile');
  await expect(ask.getByRole('button', { name: 'Stay' })).toBeFocused();
  await shoot(page, info, 'profile-leave');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/#\/profile\/skills$/);
  await expect(page.getByLabel('Group', { exact: true })).toHaveValue('Tools');
  await page.getByRole('link', { name: 'Tracker' }).click();
  await ask.getByRole('button', { name: 'Save and leave' }).click();
  await expect(page.getByRole('heading', { name: 'Tracker' })).toBeVisible();
  await expect(ask).toHaveCount(0);
  const saved = await storedProfile(page);
  expect(saved.experience.map((x: { company: string }) => x.company)).toEqual(['Example Institute', 'Example Analytics']);
  expect(saved.experience[0].bullets.map((b: { text: string }) => b.text)).toEqual(['First', 'Second', 'Third']);
  expect(saved.skills.at(-1)).toMatchObject({ name: 'FastAPI', aliases: ['Fast API'], group: 'Tools' });

  // Leave without saving drops the edit. A profile file over an existing profile waits for Save too.
  await go(page, 'profile');
  await page.getByLabel('Full name').fill('Someone Else');
  await page.getByRole('link', { name: 'Home' }).click();
  await ask.getByRole('button', { name: 'Leave without saving' }).click();
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await go(page, 'profile');
  await expect(page.getByLabel('Full name')).toHaveValue('Asha Example');
  const other = JSON.parse(readFileSync('data/profile.example.json', 'utf8'));
  other.identity.fullName = 'Other Person';
  await page.getByLabel('Profile file').setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(other)) });
  await expect(page.getByLabel('Full name')).toHaveValue('Other Person');
  expect((await storedProfile(page)).identity.fullName).toBe('Asha Example');
  await bar.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByLabel('Full name')).toHaveValue('Asha Example');

  // Every section on a small window, in a section list above the form.
  await page.setViewportSize({ width: 760, height: 700 });
  for (const id of ['contact', 'education', 'experience', 'projects', 'skills', 'preferences', 'more']) {
    await go(page, `profile/${id}`);
    await expect(sections(page).locator('[aria-current]')).toHaveAttribute('href', `#/profile/${id}`);
    expect(await fits(page), id).toBe(true);
    await page.screenshot({ path: info.outputPath(`narrow-${id}.png`), fullPage: true });
  }
});

test('Answer bank: filters, duplicate suggestions and unsaved answers', async ({ extPage: page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await importExampleProfile(page);
  const now = Date.now();
  const answer = (id: string, question: string, text: string, more: object = {}) => ({
    id, question, fieldType: 'unknown', embedding: [], embeddingModel: '', answer: text, type: 'semi_fixed', locked: false, draftOnly: false, needsConfirm: false,
    timesUsed: 1, lastUsed: now - Number(id.slice(1)) * 1000, sourceSite: 'internshala.com', createdAt: now, updatedAt: now, ...more,
  });
  const file = info.outputPath('seed.json');
  writeFileSync(file, JSON.stringify({ format: 'applymind-backup', version: 1, exportedAt: new Date().toISOString(), settings: {}, tables: { answers: [
    answer('q1', 'Do you own a laptop?', 'Yes'),
    answer('q2', 'Do you own a laptop', 'Yes, with 16 GB of memory'),
    answer('q3', 'Notice period', '30 days', { needsConfirm: true }),
    answer('q4', 'Which tool do you plan your day with, and why do you like it more than the others you have tried so far?', 'Notion', { locked: true }),
    answer('q5', 'Why do you want to join us?', 'I like that {COMPANY} builds for small shops.\n\nI built a stock app for one.', { type: 'open', draftOnly: true }),
    answer('q6', 'Current CTC', '0'),
    answer('q7', 'Expected CTC', '0'),
  ] } }));
  await go(page, 'settings/data');
  await page.getByLabel('Backup file').setInputFiles(file);
  await expect(page.getByText('Restored')).toBeVisible();
  await go(page, 'answers');
  const rows = page.getByRole('list', { name: 'Answers' }).getByRole('listitem');
  await expect(rows).toHaveCount(7);
  await shoot(page, info, 'answers');

  for (const [name, text] of [['Locked 1', 'Which tool'], ['Check first 1', 'Notice period'], ['Drafts 1', 'Why do you want']] as const) {
    await page.getByRole('radio', { name }).check();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(text);
  }
  await expect(page.getByRole('switch', { name: /^Draft only/ })).toBeDisabled(); // written answers are never pasted (rule 7)
  await page.getByRole('radio', { name: 'All 7' }).check();

  // Only the two laptop questions are suggested, not Current and Expected CTC.
  const hint = page.getByRole('region', { name: 'Possible duplicates' });
  await expect(hint.getByRole('listitem')).toHaveCount(1);
  await hint.getByRole('button', { name: /^Compare/ }).click();
  const merge = page.getByRole('region', { name: 'Merge' });
  await merge.getByRole('radio', { name: /16 GB/ }).check();
  await shoot(page, info, 'answers-merge');
  await merge.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(rows).toHaveCount(6);
  await expect(hint).toHaveCount(0);
  await expect(page.getByRole('article', { name: 'Do you own a laptop' }).getByLabel('Answer', { exact: true })).toHaveValue('Yes, with 16 GB of memory');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rows).toHaveCount(7);
  await hint.getByRole('button', { name: /^Keep both/ }).click();
  await expect(hint).toHaveCount(0);
  await page.reload();
  await expect(rows).toHaveCount(7);
  await expect(hint).toHaveCount(0); // remembered

  // An edit is not lost by searching or by opening another answer.
  await rows.filter({ hasText: 'Notice period' }).getByRole('link').click();
  await expect(page.getByRole('article', { name: 'Notice period' })).toBeVisible();
  await page.getByLabel('Answer', { exact: true }).fill('Immediate');
  await page.getByLabel('Search answers').fill('laptop');
  await expect(rows).toHaveCount(2);
  await expect(page.getByLabel('Answer', { exact: true })).toHaveValue('Immediate');
  await rows.first().getByRole('link').click();
  const ask = page.getByRole('dialog', { name: 'Leave this page?' });
  await expect(ask).toContainText('You have not saved this answer');
  await ask.getByRole('button', { name: 'Save and leave' }).click();
  await expect(page.getByRole('article', { name: 'Do you own a laptop?' })).toBeVisible();
  await page.getByLabel('Search answers').fill('');
  await expect(rows.filter({ hasText: 'Notice period' })).toContainText('Immediate');

  // Personal details are refused in short answers, and the text stays to be corrected.
  await page.getByLabel('Answer', { exact: true }).fill('asha@example.com');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('This answer contains personal details')).toBeVisible();
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.setViewportSize({ width: 760, height: 700 });
  expect(await fits(page)).toBe(true);
  await page.screenshot({ path: info.outputPath('answers-narrow.png'), fullPage: true });
  // The answer is below the list here, so picking one brings it into view.
  await page.evaluate(() => window.scrollTo(0, 0));
  await rows.filter({ hasText: 'Expected CTC' }).getByRole('link').click();
  await expect(page.getByRole('article', { name: 'Expected CTC' }).getByLabel('Answer', { exact: true })).toBeInViewport();
});
