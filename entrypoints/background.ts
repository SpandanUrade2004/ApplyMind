// Service worker: the hub (section 4). Owns DB writes and is the only place that calls the LLM.
// Never import React, pdfjs-dist or @react-pdf/renderer here (rule 10).
import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { draftInputFor, draftQuestionFor, knownOpenQuestions, planAiStep, runAiStep, type DraftProgress } from '@/lib/aiStep';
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
import { countDecisions, matchByRules, summarizeCounts, type FillCounts } from '@/lib/matcher';
import {
  applyKey,
  fillStateKey,
  isMessage,
  stageKey,
  type EditResult,
  type FillReportItem,
  type FlushTrigger,
  type FrameFillResult,
  type Message,
  type MessageType,
  type PageReport,
  type PinResult,
  type ContentApi,
  type ResponseOf,
  type SaveAnswersResult,
  type TabFillState,
} from '@/lib/messages';
import type { JobInfo } from '@/lib/jobInfo';
import { belongsTo, buildApplication, formKey, SESSION_IDLE_MS, startSession, withPage, type ApplySession } from '@/lib/metrics';
import { classifyFieldsPrompt, extractJdPrompt, parseResumePrompt, rewriteBulletPrompt } from '@/lib/prompts';
import { keepCopied } from '@/lib/prompts/parse_resume';
import { identityForRedaction, parseIdentity } from '@/lib/resume';
import { draftContext, pinApplies, scoreFor, withJd } from '@/lib/jdUse';
import { applyRewrites, defaultEntries, keepChoices, planRewrites, resumeFileName } from '@/lib/tailor';
import { guessTrack } from '@/lib/validator';
import { makeRedactor } from '@/lib/redact';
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
  else await browser.storage.session.set({ [stageKey(tabId)]: text });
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

function startDraft(input: DraftOpenAnswersInput, ctx: { settings: Settings; identity: Profile['identity'] }) {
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
): void {
  if (tabId === undefined || !isConfigured(settings)) return;
  const open = knownOpenQuestions(fields, decisions).filter((f) => !prefetched.has(prefetchKey(tabId, f)));
  if (!open.length) return;
  // Past open answers (bank context) for these questions only; a failure just means no context.
  const past = keepAlive(async () => {
    if (!(await db.answers.count())) return new Map<string, PastAnswer[]>();
    const emb = await embedLabels(open.map((f) => f.label));
    if (!emb.ok) return new Map<string, PastAnswer[]>();
    const vectors = new Map(open.map((f, i) => [f.fieldId, emb.vectors[i]!]));
    const t = { autoFill: settings.autoFillThreshold, suggest: settings.suggestThreshold };
    return matchFromBank(open, decisions, vectors, await db.answers.toArray(), t).pastAnswers;
  }).catch(() => new Map<string, PastAnswer[]>());
  const ctx = { settings, identity: profile.identity };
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
  const built = buildApplication(session, await db.applications.where('site').equals(siteKey(session.url)).toArray(), now, newId());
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
    runTask(extractJdPrompt, { text: pin.text.slice(0, JD_MAX_CHARS) }, { settings, identity: profile.identity, deps: { breaker } }),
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
    const next = withNames(withPage(s, page.pageId, page.metrics, now), { ...page.job, ...(page.jd ? { jd: page.jd } : {}) });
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
    await browser.action.setBadgeBackgroundColor({ tabId, color: text === '✓' ? '#16a34a' : '#dc2626' });
    await browser.action.setTitle({ tabId, title });
  } catch (e) {
    debug('badge', e); // the tab was closed meanwhile
  }
}

/** Stores a fill's results for the side panel and its counts for the metrics. `add` keeps the tab's earlier results (Assist mode). */
async function recordFill(tabId: number, url: string, startedAt: number, frames: Array<Extract<FrameFillResult, { ok: true }>>, add: boolean): Promise<TabFillState> {
  const session = await updateSession(tabId, async (s) => {
    let next = s ?? startSession(undefined, url, startedAt);
    for (const f of frames) {
      if (f.items.length) next = withPage(next, f.page.pageId, f.page.metrics, Date.now());
      next = withNames(next, { ...f.page.job, ...(f.page.jd ? { jd: f.page.jd } : {}) }, f);
    }
    return { next, result: next };
  });
  const key = fillStateKey(tabId);
  const prev = add ? ((await browser.storage.session.get(key))[key] as TabFillState | undefined) : undefined;
  const fresh = frames.flatMap((f) => f.items);
  const ids = new Set(fresh.map((i) => i.fieldId));
  const items = [...(prev?.items ?? []).filter((i) => !ids.has(i.fieldId)), ...fresh];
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
      const results = await browser.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => window.__applymind?.readJd() });
      found = results.map((x) => x.result as ReturnType<ContentApi['readJd']> | undefined).filter((x): x is ReturnType<ContentApi['readJd']> => !!x);
    } catch (e) {
      debug('pinJdTab failed', e);
      return { ok: false, error: UNREACHABLE };
    }
    const best = found.filter((f) => f.jd).sort((a, b) => b.jd!.text.length - a.jd!.text.length)[0];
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
          draftSlots(() => runTask(rewriteBulletPrompt, input, { settings, identity: profile.identity, deps: { breaker } })),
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
    if (!isConfigured(settings)) return { ok: false, error: 'Set up AI in Settings first: it reads the resume sections. Your name and contact details are read locally.' };
    const identity = parseIdentity(text);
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
    if (!res.ok) return { ok: false, error: res.error };
    // The AI saw the redacted text; entries must be copied from it.
    const kept = keepCopied(text, res.output);
    return { ok: true, identity, parsed: kept.output, dropped: kept.dropped };
  },

  matchFields: async ({ fields, url, jd }, sender) => {
    const profile = await getProfile();
    if (!profile) return { ok: false, error: NO_PROFILE };
    const settings = await getSettings();
    const disabledFieldIds = new Set(settings.disabledFields[siteKey(url)] ?? []);
    const pinned = await db.pinnedJd.get('current');
    const made = pinApplies(pinned, jd, url, Date.now());
    const resumeFile = made?.resumeVersionId ? resumeFileName(profile.identity.fullName, { company: made.company ?? '', role: made.role ?? '' }) : undefined;
    const decisions = matchByRules(fields, profile, { disabledFieldIds, ...(resumeFile ? { resumeFile } : {}) });
    prefetchDrafts(sender.tab?.id, fields, decisions, profile, settings, draftContext(pinned, jd, url, Date.now()));
    return { ok: true, decisions };
  },

  matchRest: async ({ fields, decisions: ruleDecisions, url, jd }, sender) => {
    const profile = await getProfile();
    if (!profile) return { ok: false, error: NO_PROFILE };
    const settings = await getSettings();
    const tabId = sender.tab?.id;
    const notes: string[] = [];
    let decisions = ruleDecisions;
    let pastAnswers: BankResult['pastAnswers'] | undefined;

    // Steps 2–3: answer bank with local embeddings + guard. Skipped (no model load) when the bank is empty.
    const candidates = bankCandidates(fields, decisions);
    const answerCount = await db.answers.count();
    if (candidates.length && answerCount) {
      await setStage(tabId, (await embeddingsReady()) ? 'Matching your answer bank…' : 'Loading local embeddings (first time only)…');
      const bank = await keepAlive(async () => {
        await embedStaleAnswers(false);
        const emb = await embedLabels(candidates.map((f) => f.label));
        if (!emb.ok) return emb;
        const vectors = new Map(candidates.map((f, i) => [f.fieldId, emb.vectors[i]!]));
        return { ok: true as const, ...matchFromBank(fields, decisions, vectors, await db.answers.toArray(), { autoFill: settings.autoFillThreshold, suggest: settings.suggestThreshold }) };
      });
      if (bank.ok) {
        decisions = bank.decisions;
        pastAnswers = bank.pastAnswers;
        await markUsed(bank.usedAnswerIds);
      } else {
        notes.push(`${bank.error} The answer bank was skipped this time.`);
      }
    }

    // Step 4: two batched AI requests in parallel — classify (15 s) and drafts (30 s). Classification goes back
    // to the page as soon as it arrives; drafts are collected with `collectDrafts`.
    const context = draftContext(await db.pinnedJd.get('current'), jd, url, Date.now());
    const plan = planAiStep(fields, decisions, profile, { ...(pastAnswers ? { pastAnswers } : {}), ...context });
    const note = () => (notes.length ? { aiNote: notes.join(' ') } : {});
    if (!plan) return { ok: true, decisions, ...note() };
    if (!isConfigured(settings)) {
      notes.push('AI is not set up, so unknown questions were left for you (Settings → provider, model, key).');
      return { ok: true, decisions, ...note() };
    }
    const done = decisions.filter((d) => d.status === 'filled' || d.status === 'suggested').length;
    const n = plan.classify?.fields.length ?? 0;
    const q = plan.drafts?.questions.length ?? 0;
    await setStage(tabId, `${done} field${done === 1 ? '' : 's'} matched locally → ${n ? `Classifying ${n} field${n === 1 ? '' : 's'}` : ''}${n && q ? ' and ' : ''}${q ? `drafting ${q} answer${q === 1 ? '' : 's'}` : ''}…`);

    const ctx = { settings, identity: profile.identity };
    const step = await runAiStep(fields, decisions, plan, profile, settings, {
      classify: (input) => keepAlive(() => runTask(classifyFieldsPrompt, input, { ...ctx, timeoutMs: CLASSIFY_TIMEOUT_MS, deps: { breaker } })),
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

  locateField: async ({ tabId, fieldId }) => {
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: (id: string) => window.__applymind?.locate(id) ?? false,
        args: [fieldId],
      });
      return results.some((r) => r.result === true) ? { ok: true } : { ok: false, error: 'This field is no longer on the page. Click Fill again.' };
    } catch (e) {
      debug('locateField failed', e);
      return { ok: false, error: UNREACHABLE };
    }
  },

  fillTab: async ({ tabId }) => {
    const tab = await resolveTab(tabId);
    if (!tab?.id || isRestrictedUrl(tab.url)) return { ok: false, error: 'Open a job application page first.' };
    if (await isSiteDisabled(tab.url!)) return { ok: false, error: 'ApplyMind is turned off on this site (side panel → Enable on this site).' };
    if (!(await getProfile())) return { ok: false, error: NO_PROFILE };

    const startedAt = Date.now();
    const id = tab.id;
    await updateSession(id, async (s) => ({ next: startSession(s, tab.url!, startedAt), result: undefined }));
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
        if (belongsTo(next, r.pageId, r.url) && r.metrics.fieldsTotal) next = withNames(withPage(next, r.pageId, r.metrics, now), { ...r.job, ...(r.jd ? { jd: r.jd } : {}) });
      }
      const app = await logApplication(next, now);
      return { next, result: { ok: true, company: app.company, role: app.role } };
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
      const next: TabFillState = { ...state, items, counts: countDecisions(items) };
      await browser.storage.session.set({ [key]: next });
      await setBadge(tabId, next.counts);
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
    void browser.storage.session.remove([fillStateKey(tabId), stageKey(tabId)]);
  });
  browser.tabs.onRemoved.addListener((tabId) => dropPrefetched(tabId));
  browser.tabs.onRemoved.addListener((tabId) => void browser.storage.session.remove([fillStateKey(tabId), stageKey(tabId), applyKey(tabId)]));
});
