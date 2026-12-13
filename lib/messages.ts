// Typed message contracts between content script, popup, side panel, dashboard, offscreen and background.
import { browser } from 'wxt/browser';

export type TestConnectionResult = { ok: true; durationMs: number; reply: string } | { ok: false; error: string };

/** Request → response map. Add new messages here only. */
export interface MessageMap {
  ping: { req: Record<string, never>; res: { ok: true; from: 'background' } };
  testConnection: { req: Record<string, never>; res: TestConnectionResult };
  openDashboard: { req: Record<string, never>; res: { ok: true } };
  /** Sent from background to the offscreen document (section 10). */
  embed: { req: { texts: string[] }; res: { ok: true; vectors: number[][] } | { ok: false; error: string } };
}

export type MessageType = keyof MessageMap;

export type Message = { [K in MessageType]: { type: K } & MessageMap[K]['req'] }[MessageType];

export type MessageOf<K extends MessageType> = Extract<Message, { type: K }>;
export type ResponseOf<K extends MessageType> = MessageMap[K]['res'];

export async function sendMessage<K extends MessageType>(
  type: K,
  ...payload: MessageMap[K]['req'] extends Record<string, never> ? [] : [MessageMap[K]['req']]
): Promise<ResponseOf<K>> {
  const msg = { type, ...(payload[0] ?? {}) };
  return (await browser.runtime.sendMessage(msg)) as ResponseOf<K>;
}

export function isMessage(value: unknown): value is Message {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}
