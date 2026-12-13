// Embedding requests from background to the offscreen document (section 10). One message per batch of labels.
import { browser, type Browser } from 'wxt/browser';
import { EMBEDDING_DIM } from './constants';
import { embeddingText } from './embedText';
import type { ResponseOf } from './messages';

const OFFSCREEN_PATH = '/offscreen.html';
const FIRST_LOAD_KEY = 'embeddingsReady';
const EMBED_TIMEOUT_MS = 120_000; // first run downloads ~25 MB

let creating: Promise<void> | undefined;

async function hasOffscreen(): Promise<boolean> {
  const contexts = await browser.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType],
    documentUrls: [browser.runtime.getURL(OFFSCREEN_PATH)],
  });
  return contexts.length > 0;
}

async function ensureOffscreen(): Promise<void> {
  if (await hasOffscreen()) return;
  creating ??= browser.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['WORKERS' as Browser.offscreen.Reason],
      justification: 'Run local embedding model',
    })
    .catch((e: unknown) => {
      // Another caller created it at the same moment.
      if (!/single offscreen/i.test(String(e))) throw e;
    })
    .finally(() => {
      creating = undefined;
    });
  await creating;
}

/** True once the model has loaded at least once in this browser (later loads come from cache). */
export async function embeddingsReady(): Promise<boolean> {
  return Boolean((await browser.storage.local.get(FIRST_LOAD_KEY))[FIRST_LOAD_KEY]);
}

export type EmbedResult = { ok: true; vectors: number[][] } | { ok: false; error: string };

/** Embeds label texts (normalized first). Never throws: callers fall back to the AI step or the user. */
export async function embedLabels(labels: string[]): Promise<EmbedResult> {
  if (!labels.length) return { ok: true, vectors: [] };
  try {
    await ensureOffscreen();
    const res = (await Promise.race([
      browser.runtime.sendMessage({ type: 'embed', texts: labels.map(embeddingText) }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), EMBED_TIMEOUT_MS)),
    ])) as ResponseOf<'embed'> | undefined;
    if (!res) return { ok: false, error: 'The local embedding page did not answer.' };
    if (!res.ok) return res;
    if (res.vectors.length !== labels.length || res.vectors.some((v) => v.length !== EMBEDDING_DIM)) {
      return { ok: false, error: 'The local embedding model returned an unexpected shape.' };
    }
    await browser.storage.local.set({ [FIRST_LOAD_KEY]: true });
    return res;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: /timeout/.test(msg) ? 'Loading the local embedding model took too long.' : `Local embeddings failed: ${msg}` };
  }
}
