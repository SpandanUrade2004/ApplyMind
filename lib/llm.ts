// Provider setup, runTask and the Test connection call (section 9.1).
// Only background.ts imports this file. The API key is used only as its provider's auth header.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createOpenAI } from '@ai-sdk/openai';
import { APICallError, generateObject, generateText, NoObjectGeneratedError, type JSONValue, type LanguageModel } from 'ai';
import { aiReady } from './settings';
import { LLM_MAX_RETRIES, LLM_TIMEOUT_MS, PROVIDER_LABELS, DEFAULT_CUSTOM_BASE_URL, KEY_OPTIONAL_PROVIDERS } from './constants';
import { db } from './db';
import type { TestConnectionResult } from './messages';
import type { PromptSpec } from './prompts/types';
import { breakerKey, type CircuitBreaker } from './breaker';
import { failedGeneration, isJsonRejection, parseWithSchema, TEXT_MODE_NOTE } from './jsonMode';
import { assertNoPII, makeRedactor, PIILeakError } from './redact';
import type { FormRef } from './sentLog';
import type { Profile, PromptTaskId, RequestLogEntry, Settings } from './types';
import { newId } from './utils';

type ProviderOptions = Record<string, Record<string, JSONValue>>;

/** OpenRouter: ask only for providers that do not store or train on prompts (zero data retention). */
function zdrFetch(base: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    if (init?.body && typeof init.body === 'string') {
      try {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        body.provider = { ...(body.provider as object | undefined), data_collection: 'deny' };
        init = { ...init, body: JSON.stringify(body) };
      } catch {
        // not JSON: send as is
      }
    }
    return base(input, init);
  };
}

/** `fetchImpl` is a test seam (mocked fetch); production uses the global fetch. */
export function getModel(s: Settings, fetchImpl?: typeof fetch): LanguageModel {
  const f = fetchImpl ? { fetch: fetchImpl } : {};
  switch (s.provider) {
    case 'gemini':
      return createGoogleGenerativeAI({ apiKey: s.apiKey, ...f })(s.model);
    case 'openai':
      return createOpenAI({ apiKey: s.apiKey, ...f })(s.model);
    case 'anthropic':
      return createAnthropic({
        apiKey: s.apiKey,
        headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
        ...f,
      })(s.model);
    case 'groq':
      return createGroq({ apiKey: s.apiKey, ...f })(s.model);
    case 'openrouter':
      return createOpenAI({
        apiKey: s.apiKey,
        baseURL: 'https://openrouter.ai/api/v1',
        ...(s.zdrOnly ? { fetch: zdrFetch(fetchImpl) } : f),
      }).chat(s.model);
    case 'custom':
      // Chat Completions with a JSON-schema response format: what FreeLLMAPI, Ollama and LM Studio implement.
      // Local servers often need no key; the SDK still wants one, and a dummy bearer token is ignored by them.
      return createOpenAI({
        apiKey: s.apiKey.trim() || 'no-key',
        baseURL: customBaseUrl(s),
        name: 'custom',
        ...f,
      }).chat(s.model);
  }
}

/** The custom server's base URL without a trailing slash. */
export function customBaseUrl(s: Pick<Settings, 'customBaseUrl'>): string {
  return (s.customBaseUrl?.trim() || DEFAULT_CUSTOM_BASE_URL).replace(/\/+$/, '');
}

/**
 * Keeps "thinking" models short: our tasks are small classification/drafting jobs with strict schemas, and
 * default thinking makes Gemini miss the 30 s timeout. Only set for model families known to accept the value.
 */
export function speedOptions(s: Pick<Settings, 'provider' | 'model'>): ProviderOptions | undefined {
  // gpt-oss on Groq: thinking also uses up the small per-minute token limit. 'low' is the least it accepts.
  if (s.provider === 'groq' && /gpt-oss/i.test(s.model)) return { groq: { reasoningEffort: 'low' } };
  if (s.provider !== 'gemini') return undefined;
  const m = s.model.toLowerCase().replace(/^models\//, '');
  if (/^gemini-2\.5-flash/.test(m)) return { google: { thinkingConfig: { thinkingBudget: 0 } } };
  if (/^gemini-2\.5-pro/.test(m)) return { google: { thinkingConfig: { thinkingBudget: 128 } } };
  if (/^gemini-([3-9]|\d{2})/.test(m) && !/image|banana/.test(m)) {
    // Flash and Flash-Lite: the least thinking. Pro (and unnamed tiers): 'low', the lowest Pro accepts.
    const level = /flash/.test(m) && !/pro/.test(m) ? 'minimal' : 'low';
    return { google: { thinkingConfig: { thinkingLevel: level } } };
  }
  return undefined;
}

/** After a model rejects a thinking setting: 'minimal' → 'low', anything else → no setting. */
export function lowerThinking(opts: ProviderOptions | undefined): ProviderOptions | undefined {
  const level = (opts?.google?.thinkingConfig as { thinkingLevel?: string } | undefined)?.thinkingLevel;
  return level === 'minimal' ? { google: { thinkingConfig: { thinkingLevel: 'low' } } } : undefined;
}

/**
 * Temperature 0 everywhere (section 9.1) except Gemini 3 and newer: Google warns that a temperature below the
 * default 1.0 can make these thinking models loop, which shows up as a request that never finishes.
 * Our outputs are still checked by strict schemas and deterministic validators.
 */
export function temperatureFor(s: Pick<Settings, 'provider' | 'model'>): number | undefined {
  const m = s.model.toLowerCase().replace(/^models\//, '').replace(/^google\//, '');
  const gemini = s.provider === 'gemini' || (s.provider === 'openrouter' && s.model.toLowerCase().startsWith('google/'));
  if (gemini && /^gemini-([3-9]|\d{2})/.test(m)) return undefined;
  return 0;
}

/** A 400 caused by the speed options themselves (model rejects the thinking setting): retry without them. */
export function isThinkingRejection(err: unknown): boolean {
  return APICallError.isInstance(err) && err.statusCode === 400 && /thinking|reasoning/i.test(`${err.message} ${err.responseBody ?? ''}`);
}

/** Main model first, then the fallback ids (comma-separated in Settings), without repeats. */
export function modelChain(s: Pick<Settings, 'model' | 'fallbackModel'>): string[] {
  const ids = [s.model, ...(s.fallbackModel ?? '').split(',')].map((m) => m.trim()).filter(Boolean);
  return [...new Set(ids)];
}

export const isConfigured = aiReady;

/** Abort signal that fires after `ms`; call `clear()` when the request settles. */
export function timeoutSignal(ms: number = LLM_TIMEOUT_MS): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

/** Technical detail for the "What was sent" log: error name, HTTP status, message and response body. No key. */
export function rawError(err: unknown): string {
  const e = err as { name?: string; statusCode?: number; message?: string; responseBody?: string; cause?: unknown };
  const cause = e?.cause instanceof Error ? ` (cause: ${e.cause.name}: ${e.cause.message})` : '';
  const parts = [
    e?.name ?? typeof err,
    e?.statusCode !== undefined ? `HTTP ${e.statusCode}` : '',
    (e?.message ?? String(err)) + cause,
    e?.responseBody ? `body: ${e.responseBody}` : '',
  ].filter(Boolean);
  return parts.join(' | ').replace(/([?&]key=)[^&\s"]+/gi, '$1…').slice(0, 1500);
}

/** Plain-words error for the user (section 20). Never includes the key. */
export function describeLlmError(
  err: unknown,
  s: Pick<Settings, 'provider' | 'model'> & Partial<Pick<Settings, 'customBaseUrl'>>,
  opts: { timedOut?: boolean; timeoutMs?: number } = {},
): string {
  const name = PROVIDER_LABELS[s.provider];
  if (err instanceof PIILeakError) return err.message;
  if (s.provider === 'custom' && !opts.timedOut && isNetworkError(err)) {
    return `Can't reach your custom AI server at ${customBaseUrl(s)} — is FreeLLMAPI running?`;
  }
  if (APICallError.isInstance(err)) {
    const status = err.statusCode;
    if (status === 401 || status === 403) return `Your API key was rejected by ${name} — check it in Settings.`;
    if (status === 404) return `${name} does not know the model "${s.model}" — check the model id in Settings.`;
    if (status === 429) return `${name} is busy right now (rate or quota limit). Wait a minute, or check your plan.`;
    if (status === 400) {
      const body = (err.responseBody ?? '').toLowerCase();
      if (body.includes('api key') || body.includes('api_key')) {
        return `Your API key was rejected by ${name} — check it in Settings.`;
      }
      if (/schema|response_format|json/.test(body)) {
        return `The model "${s.model}" on ${name} does not accept the answer format ApplyMind needs (structured JSON). Try another model.`;
      }
      return `${name} rejected the request (400). Check the model id in Settings.`;
    }
    if (status && status >= 500) return `${name} is busy right now (server error ${status}). Try again shortly.`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (opts.timedOut) {
    return `${name} did not answer within ${(opts.timeoutMs ?? LLM_TIMEOUT_MS) / 1000} seconds, so those questions were left for you. A faster model (a "Flash" or "Lite" one) usually answers in a few seconds.`;
  }
  if (/failed to fetch|network/i.test(msg)) return `Could not reach ${name}. Check your internet connection.`;
  if (/abort/i.test(msg)) return `The request to ${name} was cancelled before it finished (${msg.slice(0, 120)}).`;
  return `${name} request failed: ${msg.slice(0, 200)}`;
}

export async function logRequest(entry: Omit<RequestLogEntry, 'id' | 'timestamp'>): Promise<void> {
  await db.requestLog.add({ id: newId(), timestamp: Date.now(), ...entry });
}

/** Every model in the chain is being skipped by the circuit breaker. */
export function pausedMessage(s: Pick<Settings, 'provider'>): string {
  return `${PROVIDER_LABELS[s.provider]} failed several times in the last minutes, so ApplyMind is giving it a 15-minute break — those questions were left for you. Add a fallback model in Settings to keep going.`;
}

export type TaskResult<O> =
  | { ok: true; output: O; /** swaps {NAME} back locally */ restore: (text: string) => string }
  | { ok: false; error: string; reason: 'not_configured' | 'pii' | 'provider' | 'invalid' | 'busy'; /** why a draft was refused, in words for the user */ detail?: string };

/** Errors worth one retry with the problem appended: the model answered, but not in the right shape. */
function isShapeError(err: unknown): boolean {
  return NoObjectGeneratedError.isInstance(err) || (err instanceof Error && /type validation|json/i.test(err.message));
}

// ---------- Transient errors: retries, Retry-After, fallback model ----------

/** HTTP statuses worth retrying: rate limit and temporary server trouble. 400/401/403/404 never are. */
export const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);
export const MAX_TRANSIENT_RETRIES = 2;
const BACKOFF_MS = [1000, 3000];
const JITTER_MS = 250;
const MAX_RETRY_AFTER_MS = 5000;
/** Do not start an attempt (retry or fallback) with less than this left of the 30 s budget. */
const MIN_ATTEMPT_MS = 2000;

/** Test seams: mocked fetch and instant sleeps. Production uses the defaults. */
export interface LlmDeps {
  fetch?: typeof fetch;
  /** Skips models that failed 3 times in 10 min (background passes one backed by chrome.storage.session). */
  breaker?: CircuitBreaker;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export function httpStatusOf(err: unknown): number | undefined {
  return APICallError.isInstance(err) ? err.statusCode : undefined;
}

/** Could not reach the provider at all (no HTTP status), and not our own abort. */
export function isNetworkError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') return false;
  if (APICallError.isInstance(err)) return err.statusCode === undefined && !/abort/i.test(err.message);
  return err instanceof TypeError && /fetch|network|load failed/i.test(err.message);
}

export function isTransientError(err: unknown): boolean {
  const status = httpStatusOf(err);
  return status !== undefined ? TRANSIENT_STATUSES.has(status) : isNetworkError(err);
}

/** Retry-After in ms (seconds or an HTTP date), capped at 5 s. */
export function retryAfterMs(err: unknown, now: number = Date.now()): number | undefined {
  if (!APICallError.isInstance(err)) return undefined;
  const headers = err.responseHeaders ?? {};
  const raw = Object.entries(headers).find(([k]) => k.toLowerCase() === 'retry-after')?.[1];
  if (!raw) return undefined;
  const secs = Number(raw);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(raw) - now;
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

type Attempt = {
  model: LanguageModel;
  modelId: string;
  attempt: number;
  signal: AbortSignal;
  providerOptions: ProviderOptions | undefined;
  /** Problems with the previous answer's shape, to append to the prompt. */
  shapeFeedback: string | undefined;
};
type Outcome<T> = { kind: 'ok'; value: T } | { kind: 'shape'; problem: string };
type FailureLog = { modelId: string; attempt: number; err: unknown; durationMs: number; message: string; providerOptions: ProviderOptions | undefined };
type EngineResult<T> = { ok: true; value: T; modelId: string } | { ok: false; error: string; reason: 'provider' | 'invalid' | 'busy' };

/**
 * One AI call with all its attempts inside the 30 s budget:
 * - shape errors (bad JSON / failed validation): one retry with the problems appended (section 9.1);
 * - 429 / 5xx / network: up to 2 retries after 1 s and 3 s (+ jitter), or Retry-After up to 5 s;
 * - still 429 / 5xx: the optional fallback model once;
 * - anything else (400/401/403/404, our timeout): stop at once.
 * A retry that would not fit in the budget is skipped.
 */
async function callWithRetries<T>(
  settings: Settings,
  deps: LlmDeps & { model?: LanguageModel; budgetMs?: number },
  run: (a: Attempt) => Promise<Outcome<T>>,
  logFailure: (f: FailureLog) => Promise<void>,
): Promise<EngineResult<T>> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = deps.random ?? Math.random;
  const deadline = now() + (deps.budgetMs ?? LLM_TIMEOUT_MS);
  const modelIds: string[] = [];
  for (const id of modelChain(settings)) if (!(await deps.breaker?.isOpen(breakerKey(settings.provider, id)))) modelIds.push(id);
  if (!modelIds.length) return { ok: false, error: pausedMessage(settings), reason: 'busy' };
  const counted = new Set<string>();

  let attempt = 0;
  let shapeRetries = 0;
  let shapeFeedback: string | undefined;
  let last: { error: string; reason: 'provider' | 'invalid' | 'busy' } = { error: 'No answer', reason: 'provider' };

  for (let mi = 0; mi < modelIds.length; mi++) {
    const modelId = modelIds[mi]!;
    const s = { ...settings, model: modelId };
    const model = deps.model && modelId === settings.model.trim() ? deps.model : getModel(s, deps.fetch);
    let providerOptions = speedOptions(s);
    let transientRetries = 0;
    const maxTransient = mi === 0 ? MAX_TRANSIENT_RETRIES : 0; // the fallback model gets one try

    for (;;) {
      const remaining = deadline - now();
      if (attempt > 0 && remaining < MIN_ATTEMPT_MS) return { ok: false, ...last };
      attempt++;
      const { signal, clear } = timeoutSignal(Math.max(remaining, 1));
      const started = now();
      try {
        const out = await run({ model, modelId, attempt, signal, providerOptions, shapeFeedback });
        if (out.kind === 'ok') {
          await deps.breaker?.success(breakerKey(settings.provider, modelId));
          return { ok: true, value: out.value, modelId };
        }
        last = { error: `The AI answer did not pass checks: ${out.problem}`, reason: 'invalid' };
        if (shapeRetries >= LLM_MAX_RETRIES) return { ok: false, ...last };
        shapeRetries++;
        shapeFeedback = out.problem;
        continue;
      } catch (err) {
        const timedOut = signal.aborted;
        const shape = isShapeError(err);
        const message = shape ? (err as Error).message : describeLlmError(err, s, { timedOut, timeoutMs: deps.budgetMs ?? LLM_TIMEOUT_MS });
        await logFailure({ modelId, attempt, err, durationMs: now() - started, message, providerOptions });
        if ((timedOut || isTransientError(err)) && !counted.has(modelId)) {
          counted.add(modelId);
          await deps.breaker?.failure(breakerKey(settings.provider, modelId));
        }
        if (timedOut) return { ok: false, error: message, reason: 'provider' };
        if (providerOptions && isThinkingRejection(err)) {
          providerOptions = lowerThinking(providerOptions); // 'minimal' → 'low' → no setting
          continue;
        }
        if (shape) {
          last = { error: `The AI answer did not pass checks: ${message.slice(0, 500)}`, reason: 'invalid' };
          if (shapeRetries >= LLM_MAX_RETRIES) return { ok: false, ...last };
          shapeRetries++;
          shapeFeedback = message.slice(0, 500);
          continue;
        }
        if (!isTransientError(err)) return { ok: false, error: message, reason: 'provider' };
        // A server on the user's own machine that refuses connections is not running: retrying will not help.
        if (settings.provider === 'custom' && httpStatusOf(err) === undefined) return { ok: false, error: message, reason: 'provider' };
        last = { error: message, reason: 'busy' };
        if (transientRetries < maxTransient) {
          const ra = retryAfterMs(err, now());
          const delay = ra ?? BACKOFF_MS[transientRetries]! + random() * JITTER_MS;
          if (now() + delay + MIN_ATTEMPT_MS <= deadline) {
            transientRetries++;
            await sleep(delay);
            continue;
          }
        }
        // Out of retries (or time): 429/5xx move on to the fallback model; network errors would fail there too.
        if (httpStatusOf(err) !== undefined && mi + 1 < modelIds.length) break;
        return { ok: false, ...last };
      } finally {
        clear();
      }
    }
  }
  return { ok: false, ...last };
}

/**
 * Runs one fixed, versioned prompt (rule 2): redact → assertNoPII → generateObject → deterministic validation,
 * through callWithRetries (shape retry, transient retries, fallback model, 30 s budget) → typed failure for
 * the caller's fallback. Every attempt is written to requestLog with the redacted prompt exactly as sent.
 */
export async function runTask<I, O>(
  spec: PromptSpec<I, O>,
  input: I,
  ctx: {
    settings: Settings;
    identity: Profile['identity'];
    /** For the log only. */
    about?: FormRef;
    /** Whole-call budget (all attempts); default LLM_TIMEOUT_MS. */
    timeoutMs?: number;
    /** tests only */ model?: LanguageModel;
    deps?: LlmDeps;
  },
): Promise<TaskResult<O>> {
  const { settings, identity } = ctx;
  if (!isConfigured(settings)) return { ok: false, error: 'AI is not set up (Settings → provider, model, key).', reason: 'not_configured' };

  const redactor = makeRedactor(identity);
  const basePrompt = redactor.redact(spec.buildPrompt(input));
  try {
    assertNoPII(basePrompt, identity);
  } catch (e) {
    return { ok: false, error: describeLlmError(e, settings), reason: 'pii' };
  }
  const promptFor = (feedback?: string) =>
    feedback
      ? `${basePrompt}\n\nYour previous answer was not accepted:\n- ${feedback}\nReturn a corrected JSON object in the exact output format.`
      : basePrompt;
  const logBase = (modelId: string, attempt: number, feedback?: string) => ({
    provider: settings.provider,
    model: modelId,
    task: spec.id,
    promptVersion: spec.version,
    promptText: `${spec.system}\n\n---\n\n${promptFor(feedback)}`,
    attempt,
    ...ctx.about,
  });
  const now = ctx.deps?.now ?? Date.now;
  let feedbackSent: string | undefined;
  /** Models whose provider rejected their JSON: asked in plain-text JSON for the rest of this call. */
  const textMode = new Set<string>();
  // Best partly valid answer so far: one skipped question must not throw away the rest of the form.
  let partial: { output: O; kept: number } | undefined;

  const res = await callWithRetries<O>(
    settings,
    { ...ctx.deps, ...(ctx.model ? { model: ctx.model } : {}), ...(ctx.timeoutMs ? { budgetMs: ctx.timeoutMs } : {}) },
    async ({ model, modelId, attempt, signal, providerOptions, shapeFeedback }) => {
      feedbackSent = shapeFeedback;
      const started = now();
      const temperature = temperatureFor({ provider: settings.provider, model: modelId });
      const common = {
        model,
        system: spec.system,
        ...(temperature !== undefined ? { temperature } : {}),
        maxRetries: 0,
        abortSignal: signal,
        ...(providerOptions ? { providerOptions } : {}),
      };
      let output: O;
      if (textMode.has(modelId)) {
        const t = await generateText({ ...common, prompt: promptFor(shapeFeedback) + TEXT_MODE_NOTE });
        output = parseWithSchema(t.text, spec.schema);
      } else {
        try {
          output = (await generateObject({ ...common, schema: spec.schema, prompt: promptFor(shapeFeedback) })).object as O;
        } catch (err) {
          if (!isJsonRejection(err)) throw err;
          // The provider rejected the model's JSON: use it if it passes our schema, else switch to plain-text JSON.
          textMode.add(modelId);
          const rejected = failedGeneration(err);
          let rescued: O | undefined;
          if (rejected) {
            try {
              rescued = parseWithSchema(rejected, spec.schema);
            } catch {
              rescued = undefined;
            }
          }
          if (rescued === undefined) {
            const t = await generateText({ ...common, prompt: promptFor(shapeFeedback) + TEXT_MODE_NOTE });
            output = parseWithSchema(t.text, spec.schema);
          } else output = rescued;
        }
      }
      const problems = spec.validate?.(input, output) ?? [];
      const usable = problems.length ? spec.salvage?.(input, output) : undefined;
      if (usable && usable.kept > (partial?.kept ?? 0)) partial = usable;
      await logRequest({
        ...logBase(modelId, attempt, shapeFeedback),
        responseText: JSON.stringify(output),
        durationMs: now() - started,
        ok: problems.length === 0,
        ...(problems.length ? { error: problems.join('; ') } : {}),
      });
      return problems.length ? { kind: 'shape', problem: problems.join('; ') } : { kind: 'ok', value: output };
    },
    async ({ modelId, attempt, err, durationMs, message, providerOptions }) => {
      const status = httpStatusOf(err);
      await logRequest({
        ...logBase(modelId, attempt, feedbackSent),
        responseText: NoObjectGeneratedError.isInstance(err) ? (err.text ?? '') : '',
        durationMs,
        ok: false,
        ...(status !== undefined ? { httpStatus: status } : {}),
        error: `${message}\n[${rawError(err)}]${providerOptions ? `\n[options: ${JSON.stringify(providerOptions)}]` : ''}`,
      });
    },
  );
  if (res.ok) return { ok: true, output: res.value, restore: redactor.restore };
  const best = partial as { output: O; kept: number } | undefined; // assigned inside the closure above
  return best ? { ok: true, output: best.output, restore: redactor.restore } : res;
}

const TEST_PROMPT = 'Reply with the single word: ok';

/** Runs a tiny fixed prompt to check provider, model and key (same retries as runTask). Logged like any call. */
export async function testConnection(s: Settings, deps: LlmDeps = {}): Promise<TestConnectionResult> {
  if (!s.apiKey && !KEY_OPTIONAL_PROVIDERS.has(s.provider)) return { ok: false, error: 'Add your API key in Settings first.' };
  if (!s.model.trim()) return { ok: false, error: 'Enter a model id in Settings first.' };
  const now = deps.now ?? Date.now;
  const started = now();
  const base = (modelId: string, attempt: number) => ({
    provider: s.provider,
    model: modelId,
    task: 'test_connection' as PromptTaskId,
    promptVersion: '1.0.0',
    promptText: TEST_PROMPT,
    attempt,
  });
  const res = await callWithRetries<{ text: string; modelId: string }>(
    s,
    deps,
    async ({ model, modelId, attempt, signal, providerOptions }) => {
      const t0 = now();
      const r = await generateText({
        model,
        prompt: TEST_PROMPT,
        ...(temperatureFor({ provider: s.provider, model: modelId }) !== undefined ? { temperature: temperatureFor({ provider: s.provider, model: modelId }) } : {}),
        maxRetries: 0,
        abortSignal: signal,
        ...(providerOptions ? { providerOptions } : {}),
      });
      await logRequest({ ...base(modelId, attempt), responseText: r.text, durationMs: now() - t0, ok: true });
      return { kind: 'ok', value: { text: r.text, modelId } };
    },
    async ({ modelId, attempt, err, durationMs, message }) => {
      const status = httpStatusOf(err);
      await logRequest({
        ...base(modelId, attempt),
        responseText: '',
        durationMs,
        ok: false,
        ...(status !== undefined ? { httpStatus: status } : {}),
        error: `${message}\n[${rawError(err)}]`,
      });
    },
  );
  const durationMs = now() - started;
  if (!res.ok) return { ok: false, error: `${res.error} (after ${(durationMs / 1000).toFixed(1)} s)` };
  const via = res.value.modelId !== s.model.trim() ? ` (main model busy — answered by the fallback ${res.value.modelId})` : '';
  return { ok: true, durationMs, reply: `${res.value.text.trim().slice(0, 50)}${via}` };
}
