// Service worker: the hub (section 4). Owns DB writes and is the only place that calls the LLM.
// Never import React, pdfjs-dist or @react-pdf/renderer here (rule 10).
import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { draftInputFor, draftQuestionFor, fillPlaceholders, knownOpenQuestions, planAiStep, runAiStep, type DraftProgress } from '@/lib/aiStep';
import type { DraftContext } from '@/lib/draftFacts';
import { CircuitBreaker, createLimiter, type BreakerState } from '@/lib/breaker';
import { DRAFT_CONCURRENCY, draftQuestion } from '@/lib/draftStream';
import type { DraftOpenAnswersInput, DraftOpenAnswersOutput } from '@/lib/prompts/draft_open_answers';
import type { FillDecision } from '@/lib/matcher';
import type { PinnedJd, Profile, ScannedField, Settings } from '@/lib/types';
import { bankCandidates, matchFromBank, questionTexts, usableAnswer, type BankResult, type PastAnswer } from '@/lib/bank';
import { APP_NAME, CLASSIFY_TIMEOUT_MS, EMBEDDING_MODEL, FILL_COMMAND } from '@/lib/constants';
import { embeddingsReady, embedLabels } from '@/lib/embed';
import { planAnswerChanges, type CapturedField } from '@/lib/answers';
import { db, getProfile } from '@/lib/db';
import { debug } from '@/lib/debug';
import { isConfigured, runTask, testConnection, type TaskResult } from '@/lib/llm';
import { countDecisions, isWritten, matchByRules, summarizeCounts, type FillCounts } from '@/lib/matcher';
import {
  AI_OFF_NOTE,
  applyKey,
  fillStateKey,
  isMessage,
  progressKey,
  stageKey,
  type EditAction,
  type EditResult,
  type FillReportItem,
  type FlushTrigger,
  type FrameFillResult,
  type Message,
  type MessageType,
  type PageReport,
  type ProgressMark,
  type PinResult,
  type ContentApi,
  type ResponseOf,
  type SaveAnswersResult,
  type TabFillState,
} from '@/lib/messages';
import type { JobInfo } from '@/lib/jobInfo';
import { belongsTo, buildApplication, formKey, SESSION_IDLE_MS, startSession, withPage, type ApplySession } from '@/lib/metrics';
import { answerFromFactsPrompt, classifyFieldsPrompt, extractJdPrompt, parseResumePrompt, rewriteBulletPrompt } from '@/lib/prompts';
import { EMPTY_RESUME, keepCopied } from '@/lib/prompts/parse_resume';
import { identityForRedaction, parseIdentity } from '@/lib/resume';
import { draftContext, pinApplies, scoreFor, withJd } from '@/lib/jdUse';
import { applyRewrites, defaultEntries, keepChoices, planRewrites, resumeFileName } from '@/lib/tailor';
import { guessTrack } from '@/lib/validator';
import { makeRedactor, removeCompany } from '@/lib/redact';
import { formRef, pinRef, type FormRef } from '@/lib/sentLog';
import { getSettings } from '@/lib/settings';
import { siteKey } from '@/lib/sites';
import type { Application } from '@/lib/types';
import { newId } from '@/lib/utils';

const BREAKER_KEY = 'breaker';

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
  // A fill cut off by a reload still finishes its AI step here: its late steps must not look like a running fill.
  else if (progress.has(tabId)) await browser.storage.session.set({ [stageKey(tabId)]: text });
}

/** The form strip of fills that are running, by tab. Only written while that fill runs, so a late message changes nothing. */
const progress = new Map<number, Map<string, ProgressMark>>();

async function endProgress(tabId: number): Promise<void> {
  progress.delete(tabId);
  await setStage(tabId, null);
  await browser.storage.session.remove(progressKey(tabId));
}

/** Drafts being written per form fill. In memory: a restarted worker loses them, and the page says so. */
const draftJobs = new Map<string, { progress: DraftProgress; earlier: string[] }>();
const DRAFT_JOB_TTL_MS = 5 * 60_000;

/** Skips models that keep failing; state in chrome.storage.session so it survives worker restarts. */
const breaker = new CircuitBreaker({
  get: async () => ((await browser.storage.session.get(BREAKER_KEY))[BREAKER_KEY] as BreakerState | undefined) ?? {},
  set: (s) => browser.storage.session.set({ [BREAKER_KEY]: s }),
});
/** At most 3 draft requests at once, across all tabs. */
const draftSlots = createLimiter(DRAFT_CONCURRENCY);

function startDraft(input: DraftOpenAnswersInput, ctx: { settings: Settings; identity: Profile['identity']; about?: FormRef }) {
  return draftSlots(() => keepAlive(() => draftQuestion(input, ctx, { breaker })));
}

/**
 * Drafts started right after the rules ran (section 8 step 1), before the answer bank and classification,
 * for questions the rules already know are open. matchRest picks them up instead of asking again.
 */
const prefetched = new Map<string, Promise<TaskResult<DraftOpenAnswersOutput>>>();
const PREFETCH_TTL_MS = 2 * 60_000;
const prefetchKey = (tabId: number | undefined, q: { fieldId: string; label: string }) => `${tabId}|${q.fieldId}|${q.label}`;

function takePrefetched(tabId: number | undefined, q: { fieldId: string; label: string }) {
  const key = prefetchKey(tabId, q);
  const p = prefetched.get(key);
  prefetched.delete(key);
  return p;
}

function prefetchDrafts(
  tabId: number | undefined,
  fields: ScannedField[],
  decisions: FillDecision[],
  profile: Profile,
  settings: Settings,
  context: DraftContext,
  about: FormRef,
): void {
  if (tabId === undefined || !isConfigured(settings)) return;
  const open = knownOpenQuestions(fields, decisions).filter((f) => !prefetched.has(prefetchKey(tabId, f)));
  if (!open.length) return;
  // Past open answers (bank context) for these questions only; a failure just means no context.
  const past = keepAlive(async () => {
    if (!(await db.answers.count())) return new Map<string, PastAnswer[]>();
    const emb = await embedLabels(open.map((f) => f.label));
    const vectors = emb.ok ? new Map(open.map((f, i) => [f.fieldId, emb.vectors[i]!])) : undefined;
    const t = { autoFill: settings.autoFillThreshold, suggest: settings.suggestThreshold };
    return matchFromBank(open, decisions, vectors, await db.answers.toArray(), t).pastAnswers;
  }).catch(() => new Map<string, PastAnswer[]>());
  const ctx = { settings, identity: profile.identity, about };
  for (const f of open) {
    const key = prefetchKey(tabId, f);
    prefetched.set(key, past.then((p) => startDraft(draftInputFor(draftQuestionFor(f, p.get(f.fieldId)), profile, context), ctx)));
    setTimeout(() => prefetched.delete(key), PREFETCH_TTL_MS);
  }
}

function dropPrefetched(tabId: number): void {
  for (const k of prefetched.keys()) if (k.startsWith(`${tabId}|`)) prefetched.delete(k);
}

/** Embeds answers saved without an embedding, or from another model (all = every answer). Batches of 64. */
async function embedStaleAnswers(all: boolean): Promise<{ ok: true; embedded: number } | { ok: false; error: string }> {
  const stale = (await db.answers.toArray()).filter((a) => all || !usableAnswer(a));
  let embedded = 0;
  for (let i = 0; i < stale.length; i += 64) {
    const batch = stale.slice(i, i + 64);
    // Each answer's question and its other wordings (merged answers), in one call.
    const emb = await embedLabels(batch.flatMap(questionTexts));
    if (!emb.ok) return emb;
    let k = 0;
    await db.answers.bulkPut(
      batch.map((a) => ({
        ...a,
        embedding: emb.vectors[k++]!,
        ...(a.variants ? { variants: a.variants.map((v) => ({ question: v.question, embedding: emb.vectors[k++]! })) } : {}),
        embeddingModel: EMBEDDING_MODEL,
      })),
    );
    embedded += batch.length;
  }
  return { ok: true, embedded };
}

async function markUsed(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const now = Date.now();
  await db.transaction('rw', db.answers, async () => {
    for (const id of ids) await db.answers.where('id').equals(id).modify((a) => {
      a.timesUsed += 1;
      a.lastUsed = now;
    });
  });
}

// ---------- Application log (sections 8.5, 12) ----------

/** Session updates run one at a time: several frames and a click + submit pair can report at once. */
let applyQueue: Promise<unknown> = Promise.resolve();

function updateSession<T>(tabId: number, work: (s: ApplySession | undefined) => Promise<{ next?: ApplySession; result: T }>): Promise<T> {
  const run = async () => {
    const key = applyKey(tabId);
    const { next, result } = await work((await browser.storage.session.get(key))[key] as ApplySession | undefined);
    if (next) await browser.storage.session.set({ [key]: next });
    return result;
  };
  const p = applyQueue.then(run, run);
  applyQueue = p.catch(() => undefined);
  return p;
}

/** What the page itself says wins over the AI's reading of the questions. */
function withNames(s: ApplySession, page?: JobInfo & { jd?: string }, ai?: JobInfo): ApplySession {
  const company = page?.company ?? s.company ?? ai?.company;
  const role = page?.role ?? s.role ?? ai?.role;
  // Another job on the same page (no reload): its JD replaces the earlier one.
  const switched = [[page?.company, s.company], [page?.role, s.role]].some(([a, b]) => a && b && a !== b);
  const jdText = (switched ? page?.jd : undefined) ?? s.jdText ?? page?.jd;
  return { ...s, ...(company ? { company } : {}), ...(role ? { role } : {}), ...(jdText ? { jdText } : {}) };
}

async function logApplication(session: ApplySession, now: number): Promise<Application> {
  // All of them, not only this site's: one added by hand may name another source for the same link.
  const built = buildApplication(session, await db.applications.toArray(), now, newId());
  // JD text, match score and track from the page or the pinned JD (section 11), never overwriting edits.
  const app = withJd(built, session.jdText, await db.pinnedJd.get('current'), await getProfile(), now);
  await db.applications.put(app);
  if (app.resumeVersionId && app.resumeVersionId !== built.resumeVersionId) await db.resumeVersions.update(app.resumeVersionId, { applicationId: app.id });
  return app;
}

// ---------- JD pinning and analysis (section 11.1–11.3) ----------

const JD_MAX_CHARS = 12_000;
/** A whole resume is a long answer: more time than a form question. */
const RESUME_TIMEOUT_MS = 60_000;

/** Runs extract_jd on the pinned JD and stores the result (or the error) on it. */
async function analysePinned(): Promise<PinResult> {
  const pin = await db.pinnedJd.get('current');
  if (!pin) return { ok: false, error: 'No job description is pinned.' };
  const [profile, settings] = await Promise.all([getProfile(), getSettings()]);
  if (!profile) return { ok: false, error: NO_PROFILE };
  if (!isConfigured(settings)) {
    const next: PinnedJd = { ...pin, analysisError: 'AI is not set up (Settings), so the skills were not read. The JD is still used as draft context.' };
    await db.pinnedJd.put(next);
    return { ok: true, pinned: next };
  }
  // The JD is public text; emails, phone numbers and links are removed all the same (section 9.2).
  const res = await keepAlive(() =>
    runTask(extractJdPrompt, { text: pin.text.slice(0, JD_MAX_CHARS) }, { settings, identity: profile.identity, about: pinRef(pin), deps: { breaker } }),
  );
  const latest = await db.pinnedJd.get('current');
  if (!latest || latest.pinnedAt !== pin.pinnedAt) return { ok: false, error: 'Another JD was pinned meanwhile.' };
  const { analysisError: _old, ...rest } = latest;
  const next: PinnedJd = res.ok
    ? {
        ...rest,
        extracted: res.output,
        ...(!rest.company && res.output.company ? { company: res.output.company } : {}),
        ...(!rest.role && res.output.role ? { role: res.output.role } : {}),
        ...(rest.track ? {} : guessTrack(res.output) ? { track: guessTrack(res.output) } : {}),
      }
    : { ...rest, analysisError: res.error };
  await db.pinnedJd.put(next);
  return { ok: true, pinned: next };
}

async function pin(jd: Omit<PinnedJd, 'id' | 'pinnedAt'>): Promise<PinResult> {
  const text = jd.text.trim();
  if (text.length < 80) return { ok: false, error: 'That is too short to be a job description.' };
  await db.pinnedJd.put({ ...jd, text: text.slice(0, JD_MAX_CHARS), id: 'current', pinnedAt: Date.now() });
  return analysePinned();
}

/** Adds a page's counts to the tab's session; a submit also logs the application. Only after a Fill. */
async function recordFlush(tabId: number, url: string, page: PageReport, trigger: FlushTrigger): Promise<void> {
  await updateSession(tabId, async (s) => {
    if (!s || !belongsTo(s, page.pageId, url)) return { result: undefined };
    const now = Date.now();
    const next = withNames(withPage(s, page.pageId, page.metrics, now, page.marks), { ...page.job, ...(page.jd ? { jd: page.jd } : {}) });
    if (trigger === 'submit') await logApplication(next, now);
    return { next, result: undefined };
  });
}

/** What still needs the user, on the toolbar icon of this tab. */
async function setBadge(tabId: number, counts: FillCounts | null, problem?: string): Promise<void> {
  const text = problem ? '!' : !counts?.total ? '' : counts.needsYou ? String(counts.needsYou) : '✓';
  const title = problem ?? (counts?.total ? `${APP_NAME}: ${summarizeCounts(counts)}` : APP_NAME);
  try {
    await browser.action.setBadgeText({ tabId, text });
    await browser.action.setBadgeBackgroundColor({ tabId, color: text === '✓' ? '#1c7a4d' : '#c2342c' });
    await browser.action.setTitle({ tabId, title });
  } catch (e) {
    debug('badge', e); // the tab was closed meanwhile
  }
}

/** Stores a fill's results for the side panel and its counts for the metrics. `add` keeps the tab's earlier results (Assist mode). */
async function recordFill(tabId: number, url: string, startedAt: number, frames: Array<Extract<FrameFillResult, { ok: true }>>, add: boolean): Promise<TabFillState> {
  const session = await updateSession(tabId, async (s) => {
    let next = s ?? startSession(undefined, url, startedAt);
    // Filled again on the same page: what it says now replaces the job description read before.
    const reread = frames.flatMap((f) => (f.page.jd && f.page.pageId in next.pages ? [f.page.jd] : [])).sort((a, b) => b.length - a.length)[0];
    if (reread) next = { ...next, jdText: reread };
    for (const f of frames) {
      if (f.items.length) next = withPage(next, f.page.pageId, f.page.metrics, Date.now(), f.page.marks);
      next = withNames(next, { ...f.page.job, ...(f.page.jd ? { jd: f.page.jd } : {}) }, f);
    }
    return { next, result: next };
  });
  const key = fillStateKey(tabId);
  const last = (await browser.storage.session.get(key))[key] as TabFillState | undefined;
  const prev = add ? last : undefined;
  const before = new Map(last?.items.map((i) => [i.fieldId, i]));
  // Fill again leaves filled fields alone: they keep their mark while they still hold what ApplyMind put there.
  const fresh = frames.flatMap((f) => f.items).map((i) => {
    const b = before.get(i.fieldId);
    return i.status === 'skipped' && b && (b.status === 'filled' || b.status === 'suggested') && b.value?.trim() === i.value ? b : i;
  });
  const byId = new Map(fresh.map((i) => [i.fieldId, i]));
  const old = prev?.items ?? [];
  const items = [...old.map((i) => byId.get(i.fieldId) ?? i), ...fresh.filter((i) => !old.some((o) => o.fieldId === i.fieldId))];
  const aiNote = frames.find((f) => f.aiNote)?.aiNote;
  const state: TabFillState = {
    url,
    startedAt: prev?.startedAt ?? startedAt,
    finishedAt: Date.now(),
    items,
    counts: countDecisions(items),
    ...(session.company ? { company: session.company } : {}),
    ...(session.role ? { role: session.role } : {}),
    ...(aiNote ? { aiNote } : {}),
  };
  await browser.storage.session.set({ [key]: state });
  await setBadge(tabId, state.counts);
  return state;
}

async function fillStateOf(tabId: number): Promise<TabFillState | undefined> {
  const key = fillStateKey(tabId);
  return (await browser.storage.session.get(key))[key] as TabFillState | undefined;
}

/** Changes one field in the tab's stored results, and the counts with it. */
async function updateItem(tabId: number, fieldId: string, change: (i: FillReportItem) => FillReportItem): Promise<void> {
  const state = await fillStateOf(tabId);
  if (!state) return;
  const items = state.items.map((i) => (i.fieldId === fieldId ? change(i) : i));
  const next: TabFillState = { ...state, items, counts: countDecisions(items) };
  await browser.storage.session.set({ [fillStateKey(tabId)]: next });
  await setBadge(tabId, next.counts);
}

/** Runs an edit in the frame that has the field. */
async function editOnPage(tabId: number, fieldId: string, action: EditAction, value?: string, was?: string): Promise<EditResult> {
  try {
    const results = await browser.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (id: string, act: EditAction, v: string | null, w: string | null) =>
        window.__applymind?.edit(id, act, v ?? undefined, w ?? undefined) ?? Promise.resolve({ ok: false as const, error: 'not loaded', missing: true }),
      args: [fieldId, action, value ?? null, was ?? null],
    });
    const found = results.map((r) => r.result as EditResult | undefined).find((r) => r && (r.ok || !r.missing));
    return found ?? { ok: false, error: 'Field not found on this page — fill again.' };
  } catch (e) {
    debug('editField failed', e);
    return { ok: false, error: UNREACHABLE };
  }
}

async function readJdIn(tabId: number): Promise<Array<ReturnType<ContentApi['readJd']>>> {
  const results = await browser.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => window.__applymind?.readJd() });
  return results.map((x) => x.result as ReturnType<ContentApi['readJd']> | undefined).filter((x) => !!x);
}
const longestJd = (found: Array<ReturnType<ContentApi['readJd']>>) => found.filter((f) => f.jd).sort((a, b) => b.jd!.text.length - a.jd!.text.length)[0];

async function saveAnswers(url: string, entries: CapturedField[], tabId?: number): Promise<SaveAnswersResult> {
  const profile = await getProfile();
  if (!profile) return { ok: false, error: NO_PROFILE };
  if (!entries.length) return { ok: true, created: 0, updated: 0, skipped: 0 };
  let company: string | undefined;
  if (tabId !== undefined) {
    const key = fillStateKey(tabId);
    const stored = await browser.storage.session.get([key, applyKey(tabId)]);
    // The fill state is cleared when the next page loads; the session still knows the company.
    company = (stored[key] as TabFillState | undefined)?.company ?? (stored[applyKey(tabId)] as ApplySession | undefined)?.company;
  }
  // Embed the questions locally so paraphrases update the same answer; on failure, save now and embed later.
  const emb = await keepAlive(() => embedLabels(entries.map((e) => e.label)));
  const vectors = emb.ok ? new Map(entries.map((e, i) => [e.fieldId, emb.vectors[i]!])) : undefined;
  const changes = planAnswerChanges(entries, await db.answers.toArray(), {
    site: siteKey(url),
    company,
    redactor: makeRedactor(profile.identity),
    now: Date.now(),
    ...(vectors ? { vectors } : {}),
  });
  await db.answers.bulkPut([...changes.create, ...changes.update]);
  debug('answers saved', changes.create.length, changes.update.length, changes.skipped.length);
  return { ok: true, created: changes.create.length, updated: changes.update.length, skipped: changes.skipped.length };
}

/** Loads the matching model early. Only one that is already on this computer: opening the popup must not start a download. */
async function warmUp(): Promise<void> {
  if ((await embeddingsReady()) && (await db.answers.count())) await keepAlive(() => embedLabels(['warm up']));
}

interface BankStep {
  decisions: FillDecision[];
  pastAnswers?: BankResult['pastAnswers'];
  notes: string[];
}
const bankJobs = new Map<string, BankStep>();

/** Steps 2–3: answer bank with local embeddings + guard. Skipped (no model load) when the bank is empty. */
async function bankStep(fields: ScannedField[], decisions: FillDecision[], tabId: number | undefined): Promise<BankStep> {
  const candidates = bankCandidates(fields, decisions);
  if (!candidates.length || !(await db.answers.count())) return { decisions, notes: [] };
  const settings = await getSettings();
  await setStage(tabId, (await embeddingsReady()) ? 'Matching your answer bank…' : 'Loading local embeddings (first time only)…');
  const bank = await keepAlive(async () => {
    await embedStaleAnswers(false);
    const emb = await embedLabels(candidates.map((f) => f.label));
    const vectors = emb.ok ? new Map(candidates.map((f, i) => [f.fieldId, emb.vectors[i]!])) : undefined;
    return { ...(emb.ok ? {} : { problem: emb.error }), ...matchFromBank(fields, decisions, vectors, await db.answers.toArray(), { autoFill: settings.autoFillThreshold, suggest: settings.suggestThreshold }) };
  });
  await markUsed(bank.usedAnswerIds);
  return {
    decisions: bank.decisions,
    pastAnswers: bank.pastAnswers,
    notes: bank.problem ? [`The matching model could not load, so saved answers were used only for questions worded the same. (${bank.problem})`] : [],
  };
}

const handlers: { [K in MessageType]?: Handler<K> } = {
  ping: async () => ({ ok: true, from: 'background' }),

  testConnection: async () => {
    const res = await keepAlive(async () => testConnection(await getSettings()));
    if (res.ok) await breaker.reset(); // the user fixed something: give every model a fresh start
    return res;
  },

  openDashboard: async () => {
    await browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html') });
    return { ok: true };
  },

  pinJdTab: async ({ tabId }) => {
    const tab = await resolveTab(tabId);
    if (!tab?.id || isRestrictedUrl(tab.url)) return { ok: false, error: 'Open the job page first.' };
    let found: Array<ReturnType<ContentApi['readJd']>> = [];
    try {
      await ensureContent(tab.id);
      found = await readJdIn(tab.id);
    } catch (e) {
      debug('pinJdTab failed', e);
      return { ok: false, error: UNREACHABLE };
    }
    const best = longestJd(found);
    if (!best?.jd) return { ok: false, error: 'No job description found on this page. Copy it and use “Paste JD” instead.' };
    const job = found.find((f) => f.job.company || f.job.role)?.job ?? {};
    return pin({ text: best.jd.text, url: tab.url!, source: best.jd.source, ...(job.company ? { company: job.company } : {}), ...(job.role ? { role: job.role } : {}) });
  },

  pinJdText: async ({ text, url }) => pin({ text, url: url ?? '', source: 'pasted' }),

  analyzeJd: async () => analysePinned(),

  tailorResume: async () => {
    const pin = await db.pinnedJd.get('current');
    if (!pin?.extracted) return { ok: false, error: 'Pin a job description first, so ApplyMind knows which skills it asks for.' };
    const [profile, settings] = await Promise.all([getProfile(), getSettings()]);
    if (!profile) return { ok: false, error: NO_PROFILE };
    const track = pin.track;
    // Entries the user ticked stay ticked, unless the track changed.
    const included = pin.tailoring && pin.tailoring.track === track ? pin.tailoring.included : defaultEntries(profile, track);
    const plan = planRewrites(profile, scoreFor(pin.extracted, profile, track), track, included, pin.company);
    const answers = await keepAlive(() =>
      Promise.all(
        plan.requests.map((input) =>
          draftSlots(() => runTask(rewriteBulletPrompt, input, { settings, identity: profile.identity, about: pinRef(pin), deps: { breaker } })),
        ),
      ),
    );
    const reviews = applyRewrites(plan, answers);
    const saved = await db.transaction('rw', db.pinnedJd, async () => {
      const latest = await db.pinnedJd.get('current');
      if (!latest || latest.pinnedAt !== pin.pinnedAt || latest.track !== track) return false;
      const bullets = keepChoices(reviews, latest.tailoring?.bullets);
      await db.pinnedJd.put({ ...latest, tailoring: { ...(track ? { track } : {}), createdAt: Date.now(), included, bullets } });
      return true;
    });
    if (!saved) return { ok: false, error: 'The pinned JD or track changed meanwhile. Tailor again.' };
    const failed = answers.find((a) => !a.ok);
    return {
      ok: true,
      proposed: reviews.filter((r) => r.proposed).length,
      rejected: reviews.filter((r) => r.rejected).length,
      ...(failed && !failed.ok ? { failed: failed.error } : {}),
    };
  },

  parseResume: async ({ text }) => {
    const settings = await getSettings();
    const identity = parseIdentity(text);
    // Name and contact details do not need the AI, so they are offered even without it.
    const contactOnly = (aiError: string) => ({ ok: true as const, identity, parsed: EMPTY_RESUME, dropped: 0, aiError });
    if (!isConfigured(settings)) return contactOnly('AI reads the other sections, and it is not set up yet. Add a key in Settings, then import the resume again, or type them in.');
    // Redact with everything known about the user: the profile and the resume header (rule 3).
    const redactWith = identityForRedaction(await getProfile(), identity);
    const res = await keepAlive(() =>
      runTask(parseResumePrompt, { text: text.slice(0, 20_000) }, {
        settings,
        identity: redactWith,
        timeoutMs: RESUME_TIMEOUT_MS,
        deps: { breaker },
      }),
    );
    if (!res.ok) return contactOnly(res.error);
    // The AI saw the redacted text; entries must be copied from it.
    const kept = keepCopied(text, res.output);
    return { ok: true, identity, parsed: kept.output, dropped: kept.dropped };
  },

  matchFields: async ({ fields, url, jd, job }, sender) => {
    const profile = await getProfile();
    if (!profile) return { ok: false, error: NO_PROFILE };
    const settings = await getSettings();
    const disabledFieldIds = new Set(settings.disabledFields[siteKey(url)] ?? []);
    const pinned = await db.pinnedJd.get('current');
    const made = pinApplies(pinned, jd, url, Date.now());
    const resumeFile = made?.resumeVersionId ? resumeFileName(profile.identity.fullName, { company: made.company ?? '', role: made.role ?? '' }) : undefined;
    const decisions = matchByRules(fields, profile, { disabledFieldIds, ...(resumeFile ? { resumeFile } : {}) });
    prefetchDrafts(sender.tab?.id, fields, decisions, profile, settings, draftContext(pinned, jd, url, Date.now()), formRef(sender.tab?.url ?? url, job));
    return { ok: true, decisions };
  },

  warmUp: async () => {
    void warmUp();
    return { ok: true };
  },

  matchBank: async ({ fields, decisions }, sender) => {
    const bank = await bankStep(fields, decisions, sender.tab?.id);
    const bankJob = newId();
    bankJobs.set(bankJob, bank);
    setTimeout(() => bankJobs.delete(bankJob), DRAFT_JOB_TTL_MS);
    return { ok: true, decisions: bank.decisions, bankJob, ...(bank.notes.length ? { aiNote: bank.notes.join(' ') } : {}) };
  },

  matchRest: async ({ fields, decisions: before, url, jd, job, bankJob }, sender) => {
    const profile = await getProfile();
    if (!profile) return { ok: false, error: NO_PROFILE };
    const settings = await getSettings();
    const tabId = sender.tab?.id;
    // Kept in memory: when Chrome restarted the worker in between, the bank is simply asked again.
    const bank = (bankJob ? bankJobs.get(bankJob) : undefined) ?? (await bankStep(fields, before, tabId));
    if (bankJob) bankJobs.delete(bankJob);
    const { decisions, pastAnswers } = bank;
    const notes = [...bank.notes];

    // Step 4: two batched AI requests in parallel — classify (15 s) and drafts (30 s). Classification goes back
    // to the page as soon as it arrives; drafts are collected with `collectDrafts`.
    const context = draftContext(await db.pinnedJd.get('current'), jd, url, Date.now());
    const plan = planAiStep(fields, decisions, profile, { ...(pastAnswers ? { pastAnswers } : {}), ...context });
    const note = () => (notes.length ? { aiNote: notes.join(' ') } : {});
    if (!plan) return { ok: true, decisions, ...note() };
    if (!isConfigured(settings)) {
      notes.push(AI_OFF_NOTE);
      return { ok: true, decisions, ...note() };
    }
    const done = decisions.filter((d) => d.status === 'filled' || d.status === 'suggested').length;
    const n = plan.classify?.fields.length ?? 0;
    const q = plan.drafts?.questions.length ?? 0;
    await setStage(tabId, `${done} field${done === 1 ? '' : 's'} matched locally → ${n ? `Classifying ${n} field${n === 1 ? '' : 's'}` : ''}${n && q ? ' and ' : ''}${q ? `drafting ${q} answer${q === 1 ? '' : 's'}` : ''}…`);

    const ctx = { settings, identity: profile.identity, about: formRef(sender.tab?.url ?? url, job) };
    const step = await runAiStep(fields, decisions, plan, profile, settings, {
      classify: (input) => keepAlive(() => runTask(classifyFieldsPrompt, input, { ...ctx, timeoutMs: CLASSIFY_TIMEOUT_MS, deps: { breaker } })),
      answer: (input) => keepAlive(() => runTask(answerFromFactsPrompt, input, { ...ctx, timeoutMs: CLASSIFY_TIMEOUT_MS, deps: { breaker } })),
      draft: (input) => takePrefetched(tabId, input.questions[0]!) ?? startDraft(input, ctx),
    }, makeRedactor(profile.identity).restore);
    notes.push(...step.notes);
    if (!step.drafts) return { ok: true, decisions: step.decisions, ...note() };

    if (q) await setStage(tabId, `Drafting ${q} answer${q === 1 ? '' : 's'}…`);
    const jobId = newId();
    draftJobs.set(jobId, { progress: step.drafts, earlier: notes.slice(0, notes.length - step.notes.length) });
    setTimeout(() => draftJobs.delete(jobId), DRAFT_JOB_TTL_MS);
    return { ok: true, decisions: step.decisions, draftsJob: jobId, ...note() };
  },

  collectDrafts: async ({ jobId, seen }) => {
    const job = draftJobs.get(jobId);
    if (!job) return { ok: false, error: 'The drafts were lost (Chrome restarted ApplyMind) — click Fill again for drafts.' };
    const snap = await keepAlive(() => job.progress.wait(seen));
    if (snap.done) draftJobs.delete(jobId);
    const aiNote = [...job.earlier, ...snap.notes].join(' ');
    return {
      ok: true,
      decisions: snap.decisions,
      settled: snap.settled,
      done: snap.done,
      ...(snap.company ? { company: snap.company } : {}),
      ...(snap.role ? { role: snap.role } : {}),
      ...(aiNote ? { aiNote } : {}),
    };
  },

  reembedAnswers: async ({ all }) => {
    const res = await keepAlive(() => embedStaleAnswers(all));
    return res.ok ? { ok: true, embedded: res.embedded } : res;
  },

  assistStatus: async ({ url, afterFill }, sender) => {
    const tabId = sender.tab?.id;
    const settings = await getSettings();
    if (tabId === undefined || !settings.assistMode || (await isSiteDisabled(sender.tab?.url ?? url))) return { ok: true, active: false };
    if (afterFill) return { ok: true, active: true };
    const session = (await browser.storage.session.get(applyKey(tabId)))[applyKey(tabId)] as ApplySession | undefined;
    return { ok: true, active: !!session && session.formKey === formKey(url) && Date.now() - session.lastActivity < SESSION_IDLE_MS };
  },

  assistFilled: async ({ result }, sender) => {
    const tab = sender.tab;
    if (tab?.id === undefined || !tab.url) return { ok: false, error: 'No tab' };
    await setStage(tab.id, null);
    await recordFill(tab.id, tab.url, Date.now(), [result], true);
    return { ok: true };
  },

  // In memory on purpose: when Chrome restarts this worker, the fill it was running is gone too.
  fillRunning: async ({ tabId }) => ({ ok: true, running: progress.has(tabId) }),

  fillProgress: async ({ marks }, sender) => {
    const tabId = sender.tab?.id;
    const all = tabId === undefined ? undefined : progress.get(tabId);
    if (tabId === undefined || !all) return { ok: true };
    for (const m of marks) all.set(m.id, m);
    await browser.storage.session.set({ [progressKey(tabId)]: [...all.values()] });
    return { ok: true };
  },

  redraftField: async ({ tabId, fieldId, change }) => {
    const [profile, settings, state] = await Promise.all([getProfile(), getSettings(), fillStateOf(tabId)]);
    if (!profile) return { ok: false, error: NO_PROFILE };
    const item = state?.items.find((i) => i.fieldId === fieldId);
    if (!state || !item) return { ok: false, error: 'Field not found on this page — fill again.' };
    if (!isWritten(item)) return { ok: false, error: 'Only written answers can be drafted.' };
    const here = await handlers.locateField!({ type: 'locateField', tabId, fieldId, focus: false }, {} as Sender);
    if (!here.ok) return here;

    // The user's own wording goes out like a past answer: redacted, and without the company's name.
    const redactor = makeRedactor(profile.identity);
    const current = removeCompany(redactor.redact(here.value.trim()), state.company);
    const jd = longestJd(await readJdIn(tabId).catch(() => []))?.jd?.text;
    const context = draftContext(await db.pinnedJd.get('current'), jd, state.url, Date.now());
    const question = draftQuestionFor({ fieldId, kind: 'textarea', label: item.label, required: false, currentValue: '', ...(item.maxLength ? { maxLength: item.maxLength } : {}) });
    const res = await startDraft(draftInputFor({ ...question, ...(current ? { current, change } : {}) }, profile, context), { settings, identity: profile.identity, about: formRef(state.url, state) });
    if (!res.ok) return { ok: false, error: res.detail ? `The new draft was not used: ${res.detail}. Your text is unchanged.` : res.error };
    const draft = res.output.drafts[0];
    if (!draft?.text.trim() || draft.confidence <= 0) return { ok: false, error: 'Your profile says too little about this for a draft. Your text is unchanged.' };
    const text = fillPlaceholders(redactor.restore(draft.text.trim()), state.company ?? res.output.company ?? undefined, state.role ?? res.output.role ?? undefined);
    if (item.maxLength && text.length > item.maxLength) return { ok: false, error: `The new draft was longer than ${item.maxLength} characters. Your text is unchanged.` };

    const done = await editOnPage(tabId, fieldId, 'redraft', text, here.value);
    if (!done.ok) return done;
    await updateItem(tabId, fieldId, (i) => ({
      ...i, status: 'suggested', value: done.value, source: 'ai', confidence: draft.confidence,
      usedFacts: draft.usedFacts.map(redactor.restore), note: `AI draft (${draft.confidence.toFixed(2)}) — review before submitting`,
    }));
    return done;
  },

  locateField: async ({ tabId, fieldId, focus = true }) => {
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: (id: string, f: boolean) => window.__applymind?.locate(id, f) ?? null,
        args: [fieldId, focus],
      });
      const here = results.map((r) => r.result as { value: string } | null | undefined).find((r) => !!r);
      return here ? { ok: true, value: here.value } : { ok: false, error: 'This field is no longer on the page. Click Fill again.' };
    } catch (e) {
      debug('locateField failed', e);
      return { ok: false, error: UNREACHABLE };
    }
  },

  fillTab: async ({ tabId }) => {
    const tab = await resolveTab(tabId);
    if (!tab?.id || isRestrictedUrl(tab.url)) return { ok: false, error: 'Open a job application page first.' };
    if (await isSiteDisabled(tab.url!)) return { ok: false, error: 'ApplyMind is turned off on this site. Turn it on again in the popup or the side panel.' };
    if (!(await getProfile())) return { ok: false, error: NO_PROFILE };

    const startedAt = Date.now();
    const id = tab.id;
    void warmUp();
    await updateSession(id, async (s) => ({ next: startSession(s, tab.url!, startedAt), result: undefined }));
    progress.set(id, new Map());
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
      await endProgress(id);
      return { ok: false, error: UNREACHABLE };
    }
    await endProgress(id);

    const frames = results.map((r) => r.result as FrameFillResult | undefined).filter((r): r is FrameFillResult => !!r);
    const ok = frames.filter((f): f is Extract<FrameFillResult, { ok: true }> => f.ok);
    const items: FillReportItem[] = ok.flatMap((f) => f.items);
    const firstError = frames.find((f): f is { ok: false; error: string } => !f.ok)?.error;
    if (!items.length && firstError) return { ok: false, error: firstError };

    const { counts, aiNote } = await recordFill(id, tab.url!, startedAt, ok, false);
    return { ok: true, counts, ...(aiNote ? { aiNote } : {}) };
  },

  revertTab: async ({ tabId }) => {
    const tab = await resolveTab(tabId);
    if (!tab?.id || isRestrictedUrl(tab.url)) return { ok: false, error: 'Open a job application page first.' };
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: () => window.__applymind?.revert() ?? Promise.resolve({ reverted: 0, stuck: [] as string[] }),
      });
      const parts = results.map((r) => r.result as Awaited<ReturnType<ContentApi['revert']>> | undefined).filter((r) => !!r);
      await browser.storage.session.remove(fillStateKey(tab.id));
      await setBadge(tab.id, null);
      return { ok: true, reverted: parts.reduce((n, r) => n + r.reverted, 0), stuck: parts.flatMap((r) => r.stuck) };
    } catch (e) {
      debug('revertTab failed', e);
      return { ok: false, error: UNREACHABLE };
    }
  },

  saveAnswers: async ({ url, entries, trigger, page }, sender) => {
    // Log first: embedding the questions can take seconds and the page is usually closing.
    if (sender.tab?.id !== undefined) await recordFlush(sender.tab.id, url, page, trigger);
    return saveAnswers(url, entries, sender.tab?.id);
  },

  logApplicationTab: async ({ tabId }) => {
    const tab = await resolveTab(tabId);
    if (!tab?.id || isRestrictedUrl(tab.url)) return { ok: false, error: 'Open a job application page first.' };
    let reports: Array<PageReport & { url: string }> = [];
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: () => window.__applymind?.report(),
      });
      reports = results.map((r) => r.result as (PageReport & { url: string }) | undefined).filter((r): r is PageReport & { url: string } => !!r);
    } catch (e) {
      debug('logApplicationTab: page not reachable, using the last known counts', e);
    }
    return updateSession<ResponseOf<'logApplicationTab'>>(tab.id, async (s) => {
      if (!s) return { result: { ok: false, error: 'Click Fill on the application form first, then mark it as applied.' } };
      const now = Date.now();
      let next = s;
      for (const r of reports) {
        if (belongsTo(next, r.pageId, r.url) && r.metrics.fieldsTotal) next = withNames(withPage(next, r.pageId, r.metrics, now, r.marks), { ...r.job, ...(r.jd ? { jd: r.jd } : {}) });
      }
      const app = await logApplication(next, now);
      // Done with this job: the application has its JD, score and resume now, so the pin makes room for the next one.
      const unpinned = (await db.pinnedJd.get('current')) !== undefined;
      if (unpinned) await db.pinnedJd.delete('current');
      return { next, result: { ok: true, company: app.company, role: app.role, unpinned } };
    });
  },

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
    const item = (await fillStateOf(tabId))?.items.find((i) => i.fieldId === fieldId);
    // Uploads and consent are the user's own act on the page, never a value set from here.
    if (action === 'set' && (item?.kind === 'file' || item?.fieldType === 'consent_checkbox')) return { ok: false, error: 'Do this one on the page yourself.' };
    const result = await editOnPage(tabId, fieldId, action, value);
    if (!result.ok) return result;
    await updateItem(tabId, fieldId, (i) => {
      if (action === 'clear') return { ...i, status: 'needs_you', value: undefined, usedFacts: undefined, note: 'Cleared by you' };
      return { ...i, status: 'filled', value: result.value, note: action === 'accept' ? 'Accepted by you' : 'Edited by you' };
    });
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

  // The API key is in storage.local, which content scripts can read by default. They never need it.
  void browser.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });

  // Keyboard shortcut (chrome://extensions/shortcuts): the same as the Fill button.
  browser.commands?.onCommand.addListener((command, tab) => {
    if (command !== FILL_COMMAND || tab?.id === undefined) return;
    const tabId = tab.id;
    void handlers.fillTab!({ type: 'fillTab', tabId }, {} as Sender)
      .then((res) => (res.ok ? undefined : setBadge(tabId, null, res.error)))
      .catch((e: unknown) => debug('shortcut fill failed', e));
  });

  // Fill state belongs to one page load.
  browser.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status !== 'loading') return;
    dropPrefetched(tabId);
    progress.delete(tabId);
    void browser.storage.session.remove([fillStateKey(tabId), stageKey(tabId), progressKey(tabId)]);
  });
  browser.tabs.onRemoved.addListener((tabId) => dropPrefetched(tabId));
  browser.tabs.onRemoved.addListener((tabId) => void browser.storage.session.remove([fillStateKey(tabId), stageKey(tabId), progressKey(tabId), applyKey(tabId)]));
});
