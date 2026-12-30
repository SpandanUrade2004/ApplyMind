// Typed message contracts between content script, popup, side panel, dashboard, offscreen and background.
import type { JobInfo } from './jobInfo';
import { browser } from 'wxt/browser';
import type { CapturedField } from './answers';
import type { FillCounts, FillDecision, FillStatus } from './matcher';
import type { ApplySession, PageMetrics } from './metrics';
import type { DraftChange } from './prompts/draft_open_answers';
import type { FieldKind, ScannedField } from './types';

export type TestConnectionResult = { ok: true; durationMs: number; reply: string } | { ok: false; error: string };

type Fail = { ok: false; error: string };

/** One field's outcome after the content script tried to apply its decision. */
export interface FillReportItem extends FillDecision {
  frame: string;
  kind?: FieldKind;
  /** The form's own choices, so the side panel can offer them. */
  options?: string[];
  maxLength?: number;
}

/** One mark of the form strip while a fill is running. */
export interface ProgressMark {
  id: string;
  label: string;
  status: FillStatus | 'waiting';
}

/** Company / role named on the form (from the AI call), plus a note if the AI step was skipped or failed. */
export interface PageContext {
  company?: string;
  role?: string;
  aiNote?: string;
}

/** What one frame's content script returns from `window.__applymind.fill()`. */
export type FrameFillResult = ({ ok: true; url: string; items: FillReportItem[]; page: PageReport } & PageContext) | Fail;

/** One page load's metrics, sent with every flush. */
export interface PageReport {
  pageId: string;
  metrics: PageMetrics;
  /** The form strip of this page load, in page order. */
  marks: FillStatus[];
  /** Company / role read from the page itself. */
  job: { company?: string; role?: string };
  /** JD text on this page, if it has one. */
  jd?: string;
}

export type PinResult = { ok: true; pinned: import('./types').PinnedJd } | Fail;

/**
 * Why values are sent: 'submit' = the application was sent (logs it); 'click' = some other button (saves
 * answers only); 'pagehide' = leaving the page, e.g. to the form's next section.
 */
export type FlushTrigger = 'submit' | 'click' | 'pagehide';

/** `redraft`: a new AI draft replaces `was`; it stays a suggestion. */
export type EditAction = 'accept' | 'clear' | 'set' | 'redraft';
export type EditResult = { ok: true; value: string } | { ok: false; error: string; missing?: boolean };

/**
 * API the content script exposes on its isolated-world `window`. Background calls it per frame via
 * scripting.executeScript, which returns one result per frame (no broadcast races).
 */
export interface ContentApi {
  fill: () => Promise<FrameFillResult>;
  revert: () => Promise<{ reverted: number; stuck: string[] }>;
  /** Latest tracked values not yet saved; marks them saved. */
  snapshot: () => CapturedField[];
  report: () => PageReport & { url: string };
  /** The JD and job names on this frame's page (for Pin JD). */
  readJd: () => { url: string; jd?: { text: string; source: 'site' | 'jsonld' | 'heuristic' }; job: { company?: string; role?: string } };
  edit: (fieldId: string, action: EditAction, value?: string, was?: string) => Promise<EditResult>;
  /** Scrolls to a field, optionally focuses it, and says what it holds now. Null when it is not in this frame. */
  locate: (fieldId: string, focus: boolean) => { value: string } | null;
}

/** Per-tab fill state kept in chrome.storage.session under `fill:<tabId>`. */
export interface TabFillState extends PageContext {
  url: string;
  startedAt: number;
  finishedAt?: number;
  items: FillReportItem[];
  counts: FillCounts;
}

export type SaveAnswersResult = { ok: true; created: number; updated: number; skipped: number } | Fail;

/** Request → response map. Add new messages here only. */
export interface MessageMap {
  // → background
  ping: { req: Record<string, never>; res: { ok: true; from: 'background' } };
  testConnection: { req: Record<string, never>; res: TestConnectionResult };
  openDashboard: { req: Record<string, never>; res: { ok: true } };
  fillTab: { req: { tabId?: number }; res: { ok: true; counts: FillCounts; aiNote?: string } | Fail };
  revertTab: { req: { tabId?: number }; /** `stuck`: questions whose site did not let the value be removed. */ res: { ok: true; reverted: number; stuck: string[] } | Fail };
  /** Step 1: rules only (fast, local). */
  matchFields: { req: { fields: ScannedField[]; url: string; jd?: string; job?: JobInfo }; res: { ok: true; decisions: FillDecision[] } | Fail };
  /** Steps 2–3: answer bank (local embeddings + guard). Its answers go on the page before the AI is asked; `bankJob` hands the rest to matchRest. */
  matchBank: { req: { fields: ScannedField[]; decisions: FillDecision[]; url: string }; res: { ok: true; decisions: FillDecision[]; bankJob: string; aiNote?: string } | Fail };
  /** Popup and side panel, when they open: loads the matching model, so the fill does not wait for it. */
  warmUp: { req: Record<string, never>; res: { ok: true } };
  /** Step 4: one batched AI call for what is still open (after the answer bank, if matchBank has not run). */
  matchRest: {
    req: { fields: ScannedField[]; decisions: FillDecision[]; url: string; jd?: string; job?: JobInfo; bankJob?: string };
    /** `draftsJob` is set when a drafts request is still running: collect it with `collectDrafts`. */
    res: ({ ok: true; decisions: FillDecision[]; draftsJob?: string } & PageContext) | Fail;
  };
  /**
   * Waits until more than `seen` open questions are drafted (or failed), then returns the merged decisions so far.
   * Call again with the returned `settled` until `done`.
   */
  collectDrafts: {
    req: { jobId: string; seen: number };
    res: ({ ok: true; decisions: FillDecision[]; settled: number; done: boolean } & PageContext) | Fail;
  };
  /** Dashboard: embed answers saved without an embedding (or all, after a model change). */
  reembedAnswers: { req: { all: boolean }; res: { ok: true; embedded: number } | Fail };
  /** From the content script on submit / pagehide. */
  saveAnswers: { req: { url: string; entries: CapturedField[]; trigger: FlushTrigger; page: PageReport }; res: SaveAnswersResult };
  /** From the side panel's Save answers button. */
  saveAnswersTab: { req: { tabId?: number }; res: SaveAnswersResult };
  /** Side panel: pin the JD of this tab (read locally), then analyse it with extract_jd. */
  pinJdTab: { req: { tabId?: number }; res: PinResult };
  /** Side panel: pin pasted JD text. */
  pinJdText: { req: { text: string; url?: string }; res: PinResult };
  /** Side panel: run extract_jd again on the pinned JD. */
  analyzeJd: { req: Record<string, never>; res: PinResult };
  /** Side panel: reword the bullets that fit the pinned JD; the review is stored on the pinned JD (section 11.6–11.8). */
  tailorResume: { req: Record<string, never>; res: { ok: true; proposed: number; rejected: number; failed?: string } | Fail };
  /** Dashboard: resume text (read from a PDF there) → identity read locally + parse_resume for the rest. */
  parseResume: {
    req: { text: string };
    res: { ok: true; identity: import('./resume').FoundIdentity; parsed: import('./prompts/parse_resume').ParseResumeOutput; dropped: number; /** Why only the contact details were read. */ aiError?: string } | Fail;
  };
  /** Side panel's "Mark as applied", for sites whose submit button is not recognised. */
  logApplicationTab: { req: { tabId?: number }; /** `unpinned`: a pinned JD was removed. */ res: { ok: true; company: string; role: string; unpinned: boolean } | Fail };
  editField: { req: { tabId: number; fieldId: string; action: Exclude<EditAction, 'redraft'>; value?: string }; res: EditResult };
  /** Side panel: Try again, Shorter or Longer on a written answer. The text on the page is the starting point. */
  redraftField: { req: { tabId: number; fieldId: string; change: DraftChange }; res: EditResult };
  /** Side panel: show this field on the page. `value` is what it holds now. */
  locateField: { req: { tabId: number; fieldId: string; focus?: boolean }; res: { ok: true; value: string } | Fail };
  /** Popup: is a fill running in this tab right now? What session storage says may be left over from one that was cut off. */
  fillRunning: { req: { tabId: number }; res: { ok: true; running: boolean } };
  /** Content script: the strip's marks so far, while it fills. */
  fillProgress: { req: { marks: ProgressMark[] }; res: { ok: true } };
  /**
   * Content script: should Assist mode watch this page? Yes after a Fill, and on the next page of the same form;
   * never on a page where the user has not used Fill.
   */
  assistStatus: { req: { url: string; afterFill: boolean }; res: { ok: true; active: boolean } };
  /** Content script: fields filled from the Assist chip, added to the tab's results and metrics. */
  assistFilled: { req: { result: Extract<FrameFillResult, { ok: true }> }; res: { ok: true } | Fail };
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
  const res = (await browser.runtime.sendMessage(msg)) as ResponseOf<K> | undefined;
  // An empty reply means the background was restarted mid-request: report it instead of crashing the caller.
  return res ?? ({ ok: false, error: 'ApplyMind was restarted by Chrome during this step — please try again.' } as ResponseOf<K>);
}

export function isMessage(value: unknown): value is Message {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

/** Added to a fill's note while no AI is set up; the side panel shows its own line with a link instead. */
export const AI_OFF_NOTE = 'AI is not set up, so unknown questions were left for you (Settings → provider, model, key).';

export const fillStateKey = (tabId: number) => `fill:${tabId}`;
/** The application being filled in a tab; survives page loads (multi-page forms). */
export const applyKey = (tabId: number) => `apply:${tabId}`;
export type { ApplySession };
/** Marks of the fill that is running in a tab. */
export const progressKey = (tabId: number) => `progress:${tabId}`;
export const stageKey = (tabId: number) => `stage:${tabId}`;

export function revertMessage(res: { reverted: number; stuck: string[] }): string {
  const done = `Reverted ${res.reverted} field${res.reverted === 1 ? '' : 's'}.`;
  return res.stuck.length ? `${done} This site does not let these be emptied, so change them yourself: ${res.stuck.join(', ')}.` : done;
}
