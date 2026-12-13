// Provider setup, runTask and the Test connection call (section 9.1).
// Only background.ts imports this file. The API key is used only as its provider's auth header.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createOpenAI } from '@ai-sdk/openai';
import { APICallError, generateObject, generateText, NoObjectGeneratedError, type JSONValue, type LanguageModel } from 'ai';
import { LLM_MAX_RETRIES, LLM_TIMEOUT_MS, PROVIDER_LABELS } from './constants';
import { db } from './db';
import type { TestConnectionResult } from './messages';
import type { PromptSpec } from './prompts/types';
import { assertNoPII, makeRedactor, PIILeakError } from './redact';
import type { Profile, PromptTaskId, RequestLogEntry, Settings } from './types';
import { newId } from './utils';

/** OpenRouter: ask only for providers that do not store or train on prompts (zero data retention). */
function zdrFetch(): typeof fetch {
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
    return fetch(input, init);
  };
}

export function getModel(s: Settings): LanguageModel {
  switch (s.provider) {
    case 'gemini':
      return createGoogleGenerativeAI({ apiKey: s.apiKey })(s.model);
    case 'openai':
      return createOpenAI({ apiKey: s.apiKey })(s.model);
    case 'anthropic':
      return createAnthropic({
        apiKey: s.apiKey,
        headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
      })(s.model);
    case 'groq':
      return createGroq({ apiKey: s.apiKey })(s.model);
    case 'openrouter':
      return createOpenAI({
        apiKey: s.apiKey,
        baseURL: 'https://openrouter.ai/api/v1',
        ...(s.zdrOnly ? { fetch: zdrFetch() } : {}),
      }).chat(s.model);
  }
}

/**
 * Keeps "thinking" models short: our tasks are small classification/drafting jobs with strict schemas, and
 * default thinking makes Gemini miss the 30 s timeout. Only set for model families known to accept the value.
 */
export function speedOptions(s: Pick<Settings, 'provider' | 'model'>): Record<string, Record<string, JSONValue>> | undefined {
  if (s.provider !== 'gemini') return undefined;
  const m = s.model.toLowerCase().replace(/^models\//, '');
  if (/^gemini-2\.5-flash/.test(m)) return { google: { thinkingConfig: { thinkingBudget: 0 } } };
  if (/^gemini-2\.5-pro/.test(m)) return { google: { thinkingConfig: { thinkingBudget: 128 } } };
  if (/^gemini-(3|4)/.test(m) && !/image|banana/.test(m)) return { google: { thinkingConfig: { thinkingLevel: 'low' } } };
  return undefined;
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
function isThinkingRejection(err: unknown): boolean {
  return APICallError.isInstance(err) && err.statusCode === 400 && /thinking/i.test(`${err.message} ${err.responseBody ?? ''}`);
}

export function isConfigured(s: Settings): boolean {
  return s.apiKey.trim() !== '' && s.model.trim() !== '';
}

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
export function describeLlmError(err: unknown, s: Pick<Settings, 'provider' | 'model'>, opts: { timedOut?: boolean } = {}): string {
  const name = PROVIDER_LABELS[s.provider];
  if (err instanceof PIILeakError) return err.message;
  if (APICallError.isInstance(err)) {
    const status = err.statusCode;
    if (status === 401 || status === 403) return `Your API key was rejected by ${name} — check it in Settings.`;
    if (status === 404) return `${name} does not know the model "${s.model}" — check the model id in Settings.`;
    if (status === 429) return `${name} says you hit a rate or quota limit. Wait a minute or check your plan.`;
    if (status === 400) {
      const body = (err.responseBody ?? '').toLowerCase();
      if (body.includes('api key') || body.includes('api_key')) {
        return `Your API key was rejected by ${name} — check it in Settings.`;
      }
      return `${name} rejected the request (400). Check the model id in Settings.`;
    }
    if (status && status >= 500) return `${name} had a server error (${status}). Try again shortly.`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (opts.timedOut) {
    return `${name} did not answer within ${LLM_TIMEOUT_MS / 1000} seconds, so unknown questions were left for you. A faster model (a "Flash" or "Lite" one) usually answers in a few seconds.`;
  }
  if (/failed to fetch|network/i.test(msg)) return `Could not reach ${name}. Check your internet connection.`;
  if (/abort/i.test(msg)) return `The request to ${name} was cancelled before it finished (${msg.slice(0, 120)}).`;
  return `${name} request failed: ${msg.slice(0, 200)}`;
}

export async function logRequest(entry: Omit<RequestLogEntry, 'id' | 'timestamp'>): Promise<void> {
  await db.requestLog.add({ id: newId(), timestamp: Date.now(), ...entry });
}

export type TaskResult<O> =
  | { ok: true; output: O; /** swaps {NAME} back locally */ restore: (text: string) => string }
  | { ok: false; error: string; reason: 'not_configured' | 'pii' | 'provider' | 'invalid' };

/** Errors worth one retry with the problem appended: the model answered, but not in the right shape. */
function isShapeError(err: unknown): boolean {
  return NoObjectGeneratedError.isInstance(err) || (err instanceof Error && /type validation|json/i.test(err.message));
}

/**
 * Runs one fixed, versioned prompt (rule 2): redact → assertNoPII → generateObject (temperature 0, 30 s timeout)
 * → deterministic validation → at most one retry with the problems appended → typed failure for the caller's fallback.
 * Every attempt is written to requestLog with the redacted prompt exactly as sent.
 */
export async function runTask<I, O>(
  spec: PromptSpec<I, O>,
  input: I,
  ctx: { settings: Settings; identity: Profile['identity']; /** tests only */ model?: LanguageModel },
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

  const model = ctx.model ?? getModel(settings);
  let prompt = basePrompt;
  let lastError = '';
  let providerOptions = speedOptions(settings);
  for (let attempt = 0; attempt <= LLM_MAX_RETRIES; attempt++) {
    const started = Date.now();
    const { signal, clear } = timeoutSignal();
    const log = { provider: settings.provider, model: settings.model, task: spec.id, promptVersion: spec.version, promptText: `${spec.system}\n\n---\n\n${prompt}` };
    try {
      const res = await generateObject({
        model,
        schema: spec.schema,
        system: spec.system,
        prompt,
        ...(temperatureFor(settings) !== undefined ? { temperature: temperatureFor(settings) } : {}),
        maxRetries: 0,
        abortSignal: signal,
        ...(providerOptions ? { providerOptions } : {}),
      });
      const output = res.object as O;
      const problems = spec.validate?.(input, output) ?? [];
      await logRequest({
        ...log,
        responseText: JSON.stringify(output),
        durationMs: Date.now() - started,
        ok: problems.length === 0,
        ...(problems.length ? { error: problems.join('; ') } : {}),
      });
      if (!problems.length) return { ok: true, output, restore: redactor.restore };
      lastError = problems.join('; ');
    } catch (err) {
      const shape = isShapeError(err);
      const message = shape ? (err as Error).message : describeLlmError(err, settings, { timedOut: signal.aborted });
      await logRequest({
        ...log,
        responseText: NoObjectGeneratedError.isInstance(err) ? (err.text ?? '') : '',
        durationMs: Date.now() - started,
        ok: false,
        error: `${message}\n[${rawError(err)}]${providerOptions ? `\n[options: ${JSON.stringify(providerOptions)}]` : ''}`,
      });
      if (providerOptions && isThinkingRejection(err)) {
        providerOptions = undefined; // this model does not take the speed setting: try once without it
        continue;
      }
      if (!shape) return { ok: false, error: message, reason: 'provider' };
      lastError = message.slice(0, 500);
    } finally {
      clear();
    }
    prompt = `${basePrompt}\n\nYour previous answer was not accepted:\n- ${lastError}\nReturn a corrected JSON object in the exact output format.`;
  }
  return { ok: false, error: `The AI answer did not pass checks: ${lastError}`, reason: 'invalid' };
}

const TEST_PROMPT = 'Reply with the single word: ok';

/** Runs a tiny fixed prompt to check provider, model and key. Logged to requestLog like any call. */
export async function testConnection(s: Settings): Promise<TestConnectionResult> {
  if (!s.apiKey) return { ok: false, error: 'Add your API key in Settings first.' };
  if (!s.model.trim()) return { ok: false, error: 'Enter a model id in Settings first.' };
  const started = Date.now();
  const { signal, clear } = timeoutSignal();
  const base = {
    provider: s.provider,
    model: s.model,
    task: 'test_connection' as PromptTaskId,
    promptVersion: '1.0.0',
    promptText: TEST_PROMPT,
  };
  try {
    const providerOptions = speedOptions(s);
    const res = await generateText({
      model: getModel(s),
      prompt: TEST_PROMPT,
      ...(temperatureFor(s) !== undefined ? { temperature: temperatureFor(s) } : {}),
      maxRetries: 0,
      abortSignal: signal,
      ...(providerOptions ? { providerOptions } : {}),
    });
    const durationMs = Date.now() - started;
    await logRequest({ ...base, responseText: res.text, durationMs, ok: true });
    return { ok: true, durationMs, reply: res.text.trim().slice(0, 50) };
  } catch (err) {
    const durationMs = Date.now() - started;
    const error = describeLlmError(err, s, { timedOut: signal.aborted });
    await logRequest({ ...base, responseText: '', durationMs, ok: false, error: `${error}\n[${rawError(err)}]` });
    return { ok: false, error: `${error} (after ${(durationMs / 1000).toFixed(1)} s)` };
  } finally {
    clear();
  }
}
