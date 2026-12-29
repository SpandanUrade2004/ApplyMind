// E2E: nothing on a form waits for something slower. Checked by order, not by the clock, so a busy computer cannot fail it.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';
import { SITE_URLS, expect, importExampleProfile, openFixture, sendToBackground, test } from './fixtures';

test('plain boxes fill before any list is opened, and saved answers before the AI replies', async ({ context, extPage, serviceWorker }, info) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  let asked = false;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      asked = true;
      void held.then(() => {
        res.writeHead(500);
        res.end();
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  await importExampleProfile(extPage);
  // The same wording is found without the matching model, so nothing has to be downloaded here.
  await serviceWorker.evaluate(() => {
    const c = (globalThis as unknown as { chrome: { offscreen: { createDocument: () => Promise<void> } } }).chrome;
    c.offscreen.createDocument = () => Promise.reject(new Error('blocked by the test'));
  });
  await extPage.evaluate(async (customBaseUrl) => {
    const c = (globalThis as unknown as { chrome: { storage: { local: { set: (v: unknown) => Promise<void> } } } }).chrome;
    await c.storage.local.set({ settings: { provider: 'custom', model: 'fake', apiKey: '', customBaseUrl } });
    const answer = {
      id: 'a', question: 'Which note app do you like most?', fieldType: 'unknown', embedding: [], embeddingModel: '', answer: 'Notion', type: 'semi_fixed',
      locked: false, draftOnly: false, needsConfirm: false, timesUsed: 0, lastUsed: 0, sourceSite: 's', createdAt: 1, updatedAt: 1,
    };
    await new Promise<void>((resolve) => {
      const open = indexedDB.open('applymind');
      open.onsuccess = () => {
        const tx = open.result.transaction('answers', 'readwrite');
        tx.objectStore('answers').put(answer);
        tx.oncomplete = () => resolve(open.result.close());
      };
    });
  }, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);

  // A city search that never finds anything stands before the last plain boxes. Picking a country empties the phone box.
  const url = SITE_URLS.greenhouse!;
  const file = info.outputPath('form.html');
  writeFileSync(
    file,
    readFileSync('tests/fixtures/greenhouse/synthetic-application.html', 'utf8')
      .replace(/data-search="[^"]*"/, 'data-search="Nowhere"')
      .replace('<button type="submit">', '<label for="app">Which note app do you like most?</label><input id="app"><label for="pet">Favourite animal?</label><input id="pet"><label for="end">LinkedIn profile</label><input id="end"><button type="submit">'),
  );
  const page = await openFixture(context, 'greenhouse', url, file);
  await page.evaluate(() => {
    const log: string[] = ((window as unknown as { log: string[] }).log = []);
    document.addEventListener('input', (e) => log.push((e.target as HTMLElement).id), true);
    new MutationObserver((all) => {
      for (const m of all) {
        for (const n of m.addedNodes) {
          if (!(n instanceof Element)) continue;
          if (n.classList.contains('select__menu')) log.push('menu');
          if (n.classList.contains('select__single-value') && m.target instanceof Element && m.target.querySelector('#country')) (document.querySelector('#phone') as HTMLInputElement).value = '';
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  const filling = sendToBackground(extPage, 'fillTab', url);

  await expect(page.locator('#app')).toHaveValue('Notion');
  await expect.poll(() => asked).toBe(true);
  release(); // only now does the AI answer (with an error)
  expect(await filling).toMatchObject({ ok: true });
  const log = await page.evaluate(() => (window as unknown as { log: string[] }).log);
  expect(log).toContain('menu');
  expect(log.indexOf('end')).toBeGreaterThan(-1);
  expect(log.indexOf('end')).toBeLessThan(log.indexOf('menu'));
  // The slow search comes last of all.
  expect(log.lastIndexOf('candidate-location')).toBeGreaterThan(log.indexOf('app'));
  await expect(page.locator('#phone')).toHaveValue('9000000000');

  // The results are still in page order.
  const labels = await serviceWorker.evaluate(async () => {
    const c = (globalThis as unknown as { chrome: { storage: { session: { get: (k: null) => Promise<Record<string, unknown>> } } } }).chrome;
    const all = await c.storage.session.get(null);
    return (all[Object.keys(all).find((k) => k.startsWith('fill:'))!] as { items: Array<{ label: string }> }).items.map((i) => i.label);
  });
  expect(labels.slice(0, 6)).toEqual(['First Name', 'Last Name', 'Email', 'Phone', 'Location (City)', 'Resume/CV']);
  expect(labels.slice(-2)).toEqual(['Favourite animal?', 'LinkedIn profile']);
  server.close();
});
