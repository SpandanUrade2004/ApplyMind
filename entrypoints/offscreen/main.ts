// Offscreen document: runs the local embedding model (Transformers.js, section 10). The service worker can be stopped
// at any time and cannot run heavy WASM well, so background creates this page when it first needs embeddings.
// Only field labels / question text reach this model, and it runs entirely in the browser.
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import { browser } from 'wxt/browser';
import { EMBEDDING_MODEL } from '@/lib/constants';
import { isMessage, type ResponseOf } from '@/lib/messages';

// Model files come from Hugging Face once, then from the browser cache.
env.allowLocalModels = false;
env.useBrowserCache = true;
// The ONNX runtime ships inside the extension (/ort/). Loading it as a blob URL would break the extension CSP.
env.useWasmCache = false;
const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown; numThreads?: number; proxy?: boolean } };
onnx.wasm ??= {};
onnx.wasm.wasmPaths = {
  // Copied in by the build hook in wxt.config.ts, so WXT's typed getURL does not know these paths.
  mjs: new URL('/ort/ort-wasm-simd-threaded.jsep.mjs', location.origin).href,
  wasm: new URL('/ort/ort-wasm-simd-threaded.jsep.wasm', location.origin).href,
};
onnx.wasm.numThreads = 1; // no cross-origin isolation here, so no SharedArrayBuffer threads
onnx.wasm.proxy = false;

let extractor: Promise<FeatureExtractionPipeline> | undefined;

function load(): Promise<FeatureExtractionPipeline> {
  extractor ??= pipeline('feature-extraction', EMBEDDING_MODEL, { device: 'wasm', dtype: 'q8' }).catch((e: unknown) => {
    extractor = undefined; // allow a retry after a failed download
    throw e;
  }) as Promise<FeatureExtractionPipeline>;
  return extractor;
}

const known = new Map<string, number[]>();

async function embed(texts: string[]): Promise<ResponseOf<'embed'>> {
  if (!texts.length) return { ok: true, vectors: [] };
  // The same questions come again and again (a second Fill, the next form): each wording is worked out once.
  if (known.size > 2000) known.clear();
  const fresh = [...new Set(texts)].filter((t) => !known.has(t));
  if (fresh.length) {
    const model = await load();
    const out = await model(fresh, { pooling: 'mean', normalize: true });
    (out.tolist() as number[][]).forEach((v, i) => known.set(fresh[i]!, v));
  }
  const vectors = texts.map((t) => known.get(t));
  if (vectors.some((v) => !v)) return embed(texts); // cleared by another request meanwhile
  return { ok: true, vectors: vectors as number[][] };
}

browser.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
  if (!isMessage(raw) || raw.type !== 'embed') return false;
  embed(raw.texts)
    .then(sendResponse)
    .catch((e: unknown) => sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }));
  return true;
});
