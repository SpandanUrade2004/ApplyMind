// Service worker: the hub (section 4). Owns DB writes and is the only place that calls the LLM.
// Never import React, pdfjs-dist or @react-pdf/renderer here (rule 10).
import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { applyAiResult, planAiStep } from '@/lib/aiStep';
import { planAnswerChanges, type CapturedField } from '@/lib/answers';
import { db, getProfile } from '@/lib/db';
import { debug } from '@/lib/debug';
import { isConfigured, runTask, testConnection } from '@/lib/llm';
import { countDecisions, matchByRules } from '@/lib/matcher';
import {
  fillStateKey,
  isMessage,
  stageKey,
  type EditResult,
  type FillReportItem,
  type FrameFillResult,
  type Message,
  type MessageType,
  type ResponseOf,
  type SaveAnswersResult,
  type TabFillState,
} from '@/lib/messages';
import { fillFormPrompt } from '@/lib/prompts';
import { makeRedactor } from '@/lib/redact';
import { getSettings } from '@/lib/settings';
import { siteKey } from '@/lib/sites';

type Sender = Browser.runtime.MessageSender;
type Handler<K extends MessageType> = (msg: Extract<Message, { type: K }>, sender: Sender) => Promise<ResponseOf<K>>;

const UNREACHABLE =
  'ApplyMind cannot reach this page. Click the ApplyMind toolbar icon while on the page, then Fill.';
const NO_PROFILE = 'Import your profile in the dashboard first (Profile page).';

async function resolveTab(tabId?: number) {
  if (tabId !== undefined) return browser.tabs.get(tabId);
  const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

function isRestrictedUrl(url: string | undefined): boolean {
  return !url || !/^https?:/.test(url) || /^https:\/\/chromewebstore\.google\.com/.test(url);
}

/** Injects the content script into frames that do not have it yet (non-target sites, after activeTab). */
async function ensureContent(tabId: number): Promise<void> {
  const probes = await browser.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => Boolean(window.__applymind),
  });
  const missing = probes.filter((p) => !p.result).map((p) => p.frameId);
  if (missing.length) {
    await browser.scripting.executeScript({ target: { tabId, frameIds: missing }, files: ['/content-scripts/content.js'] });
  }
}

async function isSiteDisabled(url: string): Promise<boolean> {
  const s = await getSettings();
  return (s.disabledFields[siteKey(url)] ?? []).includes('*');
}

/**
 * Chrome stops an idle service worker after ~30 s, and waiting on a fetch does not count as activity.
 * A cheap extension API call every 20 s keeps it alive while a long AI call runs.
 */
async function keepAlive<T>(work: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

/** Staged status line for the side panel (section 8.7). */
async function setStage(tabId: number | undefined, text: string | null): Promise<void> {
  if (tabId === undefined) return;
  if (text === null) await browser.storage.session.remove(stageKey(tabId));
  else await browser.storage.session.set({ [stageKey(tabId)]: text });
}

async function saveAnswers(url: string, entries: CapturedField[], tabId?: number): Promise<SaveAnswersResult> {
  const profile = await getProfile();
  if (!profile) return { ok: false, error: NO_PROFILE };
  if (!entries.length) return { ok: true, created: 0, updated: 0, skipped: 0 };
  let company: string | undefined;
  if (tabId !== undefined) {
    const key = fillStateKey(tabId);
    company = ((await browser.storage.session.get(key))[key] as TabFillState | undefined)?.company;
  }
  const changes = planAnswerChanges(entries, await db.answers.toArray(), {
    site: siteKey(url),
    company,
    redactor: makeRedactor(profile.identity),
    now: Date.now(),
  });
  await db.answers.bulkPut([...changes.create, ...changes.update]);
  debug('answers saved', changes.create.length, changes.update.length, changes.skipped.length);
  return { ok: true, created: changes.create.length, updated: changes.update.length, skipped: changes.skipped.length };
}

const handlers: { [K in MessageType]?: Handler<K> } = {
  ping: async () => ({ ok: true, from: 'background' }),

  testConnection: async () => keepAlive(async () => testConnection(await getSettings())),

  openDashboard: async () => {
    await browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html') });
    return { ok: true };
  },

  matchFields: async ({ fields, url }) => {
    const profile = await getProfile();
    if (!profile) return { ok: false, error: NO_PROFILE };
    const settings = await getSettings();
    const disabledFieldIds = new Set(settings.disabledFields[siteKey(url)] ?? []);
    return { ok: true, decisions: matchByRules(fields, profile, { disabledFieldIds }) };
  },

  aiFields: async ({ fields, decisions }, sender) => {
    const profile = await getProfile();
    if (!profile) return { ok: false, error: NO_PROFILE };
    const settings = await getSettings();
    const tabId = sender.tab?.id;
    const plan = planAiStep(fields, decisions, profile);
    if (!plan) return { ok: true, decisions };
    if (!isConfigured(settings)) {
      return { ok: true, decisions, aiNote: 'AI is not set up, so unknown questions were left for you (Settings → provider, model, key).' };
    }
    const local = decisions.filter((d) => d.status === 'filled' || d.status === 'suggested').length;
    const n = plan.input.fields.length;
    const q = plan.input.questions.length;
    await setStage(tabId, `${local} field${local === 1 ? '' : 's'} filled locally → ${n ? `Classifying ${n} field${n === 1 ? '' : 's'}` : ''}${n && q ? ' and ' : ''}${q ? `drafting ${q} answer${q === 1 ? '' : 's'}` : ''}…`);
    const res = await keepAlive(() => runTask(fillFormPrompt, plan.input, { settings, identity: profile.identity }));
    if (!res.ok) return { ok: true, decisions, aiNote: res.error };
    const merged = applyAiResult(fields, decisions, plan, res.output, profile, {
      threshold: settings.llmConfidenceThreshold,
      restore: res.restore,
    });
    return { ok: true, decisions: merged, company: res.output.company, role: res.output.role };
  },

  fillTab: async ({ tabId }) => {
    const tab = await resolveTab(tabId);
    if (!tab?.id || isRestrictedUrl(tab.url)) return { ok: false, error: 'Open a job application page first.' };
    if (await isSiteDisabled(tab.url!)) return { ok: false, error: 'ApplyMind is turned off on this site (side panel → Enable on this site).' };
    if (!(await getProfile())) return { ok: false, error: NO_PROFILE };

    const startedAt = Date.now();
    await setStage(tab.id, 'Scanning the form…');
    let results: Array<{ result?: unknown }>;
    try {
      await ensureContent(tab.id);
      results = await browser.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: () =>
          window.__applymind?.fill() ?? Promise.resolve({ ok: false as const, error: 'ApplyMind did not load in this frame' }),
      });
    } catch (e) {
      debug('fillTab executeScript failed', e);
      await setStage(tab.id, null);
      return { ok: false, error: UNREACHABLE };
    }
    await setStage(tab.id, null);

    const frames = results.map((r) => r.result as FrameFillResult | undefined).filter((r): r is FrameFillResult => !!r);
    const ok = frames.filter((f): f is Extract<FrameFillResult, { ok: true }> => f.ok);
    const items: FillReportItem[] = ok.flatMap((f) => f.items);
    const firstError = frames.find((f): f is { ok: false; error: string } => !f.ok)?.error;
    if (!items.length && firstError) return { ok: false, error: firstError };

    const aiNote = ok.find((f) => f.aiNote)?.aiNote;
    const state: TabFillState = {
      url: tab.url!,
      startedAt,
      finishedAt: Date.now(),
      items,
      counts: countDecisions(items),
      ...(ok.find((f) => f.company)?.company ? { company: ok.find((f) => f.company)!.company } : {}),
      ...(ok.find((f) => f.role)?.role ? { role: ok.find((f) => f.role)!.role } : {}),
      ...(aiNote ? { aiNote } : {}),
    };
    await browser.storage.session.set({ [fillStateKey(tab.id)]: state });
    return { ok: true, counts: state.counts, ...(aiNote ? { aiNote } : {}) };
  },

  revertTab: async ({ tabId }) => {
    const tab = await resolveTab(tabId);
    if (!tab?.id || isRestrictedUrl(tab.url)) return { ok: false, error: 'Open a job application page first.' };
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: () => window.__applymind?.revert() ?? Promise.resolve(0),
      });
      const reverted = results.reduce((n, r) => n + (typeof r.result === 'number' ? r.result : 0), 0);
      await browser.storage.session.remove(fillStateKey(tab.id));
      return { ok: true, reverted };
    } catch (e) {
      debug('revertTab failed', e);
      return { ok: false, error: UNREACHABLE };
    }
  },

  saveAnswers: async ({ url, entries }, sender) => saveAnswers(url, entries, sender.tab?.id),

  saveAnswersTab: async ({ tabId }) => {
    const tab = await resolveTab(tabId);
    if (!tab?.id || isRestrictedUrl(tab.url)) return { ok: false, error: 'Open a job application page first.' };
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: () => window.__applymind?.snapshot() ?? [],
      });
      const entries = results.flatMap((r) => (Array.isArray(r.result) ? (r.result as CapturedField[]) : []));
      return saveAnswers(tab.url!, entries, tab.id);
    } catch (e) {
      debug('saveAnswersTab failed', e);
      return { ok: false, error: UNREACHABLE };
    }
  },

  editField: async ({ tabId, fieldId, action, value }) => {
    let result: EditResult = { ok: false, error: 'Field not found on this page — fill again.' };
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: (id: string, act: 'accept' | 'clear' | 'set', v: string | undefined) =>
          window.__applymind?.edit(id, act, v) ?? Promise.resolve({ ok: false as const, error: 'not loaded', missing: true }),
        args: [fieldId, action, value],
      });
      const found = results.map((r) => r.result as EditResult | undefined).find((r) => r && (r.ok || !r.missing));
      if (found) result = found;
    } catch (e) {
      debug('editField failed', e);
      return { ok: false, error: UNREACHABLE };
    }
    if (!result.ok) return result;
    const key = fillStateKey(tabId);
    const state = (await browser.storage.session.get(key))[key] as TabFillState | undefined;
    if (state) {
      const items = state.items.map((i): FillReportItem => {
        if (i.fieldId !== fieldId) return i;
        if (action === 'clear') return { ...i, status: 'needs_you', value: undefined, note: 'Cleared by you' };
        return { ...i, status: 'filled', value: result.ok ? result.value : i.value, note: action === 'accept' ? 'Accepted by you' : 'Edited by you' };
      });
      await browser.storage.session.set({ [key]: { ...state, items, counts: countDecisions(items) } satisfies TabFillState });
    }
    return result;
  },
};

export default defineBackground(() => {
  debug('background started');

  browser.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
    if (!isMessage(raw)) return false;
    const handler = handlers[raw.type] as Handler<MessageType> | undefined;
    if (!handler) return false;
    handler(raw, sender)
      .then(sendResponse)
      .catch((err: unknown) => {
        debug('handler failed', raw.type, err);
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      });
    return true; // keep the channel open for the async response
  });

  // Fill state belongs to one page load.
  browser.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === 'loading') void browser.storage.session.remove([fillStateKey(tabId), stageKey(tabId)]);
  });
  browser.tabs.onRemoved.addListener((tabId) => void browser.storage.session.remove([fillStateKey(tabId), stageKey(tabId)]));
});
