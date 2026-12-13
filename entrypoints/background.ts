// Service worker: the hub (section 4). Owns DB writes and is the only place that calls the LLM.
// Never import React, pdfjs-dist or @react-pdf/renderer here (rule 10).
import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { debug } from '@/lib/debug';
import { testConnection } from '@/lib/llm';
import { isMessage, type Message, type MessageType, type ResponseOf } from '@/lib/messages';
import { getSettings } from '@/lib/settings';

type Handler<K extends MessageType> = (msg: Extract<Message, { type: K }>) => Promise<ResponseOf<K>>;

/** Messages handled here. Messages for the offscreen document (e.g. `embed`) are left alone. */
const handlers: { [K in MessageType]?: Handler<K> } = {
  ping: async () => ({ ok: true, from: 'background' }),
  testConnection: async () => testConnection(await getSettings()),
  openDashboard: async () => {
    await browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html') });
    return { ok: true };
  },
};

export default defineBackground(() => {
  debug('background started');

  browser.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
    if (!isMessage(raw)) return false;
    const handler = handlers[raw.type] as Handler<MessageType> | undefined;
    if (!handler) return false;
    handler(raw)
      .then(sendResponse)
      .catch((err: unknown) => {
        debug('handler failed', raw.type, err);
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      });
    return true; // keep the channel open for the async response
  });
});
