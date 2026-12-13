// Offscreen document: will host the local embedding model (Transformers.js, section 10) in week 4.
// Created by background via chrome.offscreen.createDocument({ reasons: ['WORKERS'] }) when first needed.
import { browser } from 'wxt/browser';
import { isMessage } from '@/lib/messages';

browser.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
  if (!isMessage(raw) || raw.type !== 'embed') return false;
  sendResponse({ ok: false, error: 'Local embeddings are not set up yet (planned for week 4).' });
  return false;
});
