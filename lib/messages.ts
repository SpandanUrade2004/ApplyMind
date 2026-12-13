// Typed message contracts between content script, popup, side panel, dashboard, offscreen and background.
import { browser } from 'wxt/browser';
import type { FillCounts, FillDecision } from './matcher';
import type { ScannedField } from './types';

export type TestConnectionResult = { ok: true; durationMs: number; reply: string } | { ok: false; error: string };

type Fail = { ok: false; error: string };

/** One field's outcome after the content script tried to apply its decision. */
export interface FillReportItem extends FillDecision {
  frame: string;
}

/** What one frame's content script returns from `window.__applymind.fill()`. */
export type FrameFillResult = { ok: true; url: string; items: FillReportItem[] } | Fail;

/**
 * API the content script exposes on its isolated-world `window`. Background calls it per frame via
 * scripting.executeScript, which returns one result per frame (no broadcast races).
 */
export interface ContentApi {
  fill: () => Promise<FrameFillResult>;
  revert: () => Promise<number>;
}

/** Per-tab fill state kept in chrome.storage.session under `fill:<tabId>`. */
export interface TabFillState {
  url: string;
  startedAt: number;
  finishedAt?: number;
  items: FillReportItem[];
  counts: FillCounts;
}

/** Request → response map. Add new messages here only. */
export interface MessageMap {
  // → background
  ping: { req: Record<string, never>; res: { ok: true; from: 'background' } };
  testConnection: { req: Record<string, never>; res: TestConnectionResult };
  openDashboard: { req: Record<string, never>; res: { ok: true } };
  fillTab: { req: { tabId?: number }; res: { ok: true; counts: FillCounts } | Fail };
  revertTab: { req: { tabId?: number }; res: { ok: true; reverted: number } | Fail };
  matchFields: { req: { fields: ScannedField[]; url: string }; res: { ok: true; decisions: FillDecision[] } | Fail };
  // → offscreen document (section 10)
  embed: { req: { texts: string[] }; res: { ok: true; vectors: number[][] } | Fail };
}

export type MessageType = keyof MessageMap;

export type Message = { [K in MessageType]: { type: K } & MessageMap[K]['req'] }[MessageType];

export type MessageOf<K extends MessageType> = Extract<Message, { type: K }>;
export type ResponseOf<K extends MessageType> = MessageMap[K]['res'];

type Payload<K extends MessageType> = MessageMap[K]['req'] extends Record<string, never> ? [] : [MessageMap[K]['req']];

/** To background / extension pages. */
export async function sendMessage<K extends MessageType>(type: K, ...payload: Payload<K>): Promise<ResponseOf<K>> {
  const msg = { type, ...(payload[0] ?? {}) };
  return (await browser.runtime.sendMessage(msg)) as ResponseOf<K>;
}

export function isMessage(value: unknown): value is Message {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

export const fillStateKey = (tabId: number) => `fill:${tabId}`;
