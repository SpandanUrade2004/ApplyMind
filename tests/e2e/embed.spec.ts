// Real local embeddings in Chrome: offscreen document + bundled ONNX runtime + model download from Hugging Face.
// Needs the network the first time, so it only runs with EMBED_E2E=1 (pnpm test:embed).
import { expect, test } from './fixtures';

test.skip(!process.env.EMBED_E2E, 'set EMBED_E2E=1 to download the model and test real embeddings');
test.setTimeout(240_000);

test('embeds labels locally; paraphrases score higher than different questions', async ({ extPage }) => {
  const result = await extPage.evaluate(async () => {
    const c = (globalThis as unknown as { chrome: { offscreen: { createDocument: (o: object) => Promise<void> }; runtime: { sendMessage: (m: object) => Promise<unknown> } } }).chrome;
    await c.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS'], justification: 'test' }).catch(() => undefined);
    const started = Date.now();
    const res = (await c.runtime.sendMessage({
      type: 'embed',
      texts: ['expected ctc in lpa', 'what salary package are you expecting', 'how did you hear about this job'],
    })) as { ok: boolean; vectors?: number[][]; error?: string };
    return { ...res, ms: Date.now() - started };
  });
  expect(result.error ?? '').toBe('');
  expect(result.ok).toBe(true);
  const [a, b, c] = result.vectors!;
  const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i]!, 0);
  expect(a!.length).toBe(384);
  expect(Math.abs(dot(a!, a!) - 1)).toBeLessThan(1e-3); // normalized
  console.log(`embed ms=${result.ms} paraphrase=${dot(a!, b!).toFixed(3)} different=${dot(a!, c!).toFixed(3)}`);
  expect(dot(a!, b!)).toBeGreaterThan(dot(a!, c!));
});

test('probe similarity on common paraphrases', async ({ extPage }) => {
  test.skip(!process.env.EMBED_PROBE, 'diagnostics only');
  const pairs: Array<[string, string]> = [
    ['expected salary', 'what salary are you expecting'],
    ['expected ctc', 'expected ctc in lpa'],
    ['notice period', 'what is your notice period in days'],
    ['are you willing to relocate', 'can you relocate to another city'],
    ['current ctc', 'expected ctc'],
    ['why do you want to join us', 'why do you want to work here'],
    ['the cat sat on the mat', 'a cat was sitting on a mat'],
  ];
  const out = await extPage.evaluate(async (ps) => {
    const c = (globalThis as unknown as { chrome: { offscreen: { createDocument: (o: object) => Promise<void> }; runtime: { sendMessage: (m: object) => Promise<unknown> } } }).chrome;
    await c.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS'], justification: 'test' }).catch(() => undefined);
    const res = (await c.runtime.sendMessage({ type: 'embed', texts: ps.flat() })) as { vectors: number[][] };
    return ps.map((p, i) => {
      const a = res.vectors[2 * i]!;
      const b = res.vectors[2 * i + 1]!;
      return `${a.reduce((s, v, k) => s + v * b[k]!, 0).toFixed(3)}  ${p[0]} | ${p[1]}`;
    });
  }, pairs);
  console.log(out.join('\n'));
});
