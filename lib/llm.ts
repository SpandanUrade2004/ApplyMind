// Provider setup and the Test connection call (section 9.1).
// Only background.ts imports this file. The API key is used only as its provider's auth header.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createOpenAI } from '@ai-sdk/openai';
import { APICallError, generateText, type LanguageModel } from 'ai';
import { LLM_TIMEOUT_MS, PROVIDER_LABELS } from './constants';
import { db } from './db';
import type { TestConnectionResult } from './messages';
import type { PromptTaskId, RequestLogEntry, Settings } from './types';
import { newId } from './utils';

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
      return createOpenAI({ apiKey: s.apiKey, baseURL: 'https://openrouter.ai/api/v1' })(s.model);
  }
}

/** Abort signal that fires after `ms`; call `clear()` when the request settles. */
export function timeoutSignal(ms: number = LLM_TIMEOUT_MS): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

/** Plain-words error for the user (section 20). Never includes the key. */
export function describeLlmError(err: unknown, s: Pick<Settings, 'provider' | 'model'>): string {
  const name = PROVIDER_LABELS[s.provider];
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
  if (/timeout|aborted/i.test(msg)) return `${name} did not answer within ${LLM_TIMEOUT_MS / 1000} seconds.`;
  if (/failed to fetch|network/i.test(msg)) return `Could not reach ${name}. Check your internet connection.`;
  return `${name} request failed: ${msg.slice(0, 200)}`;
}

export async function logRequest(entry: Omit<RequestLogEntry, 'id' | 'timestamp'>): Promise<void> {
  await db.requestLog.add({ id: newId(), timestamp: Date.now(), ...entry });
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
    const res = await generateText({
      model: getModel(s),
      prompt: TEST_PROMPT,
      temperature: 0,
      maxRetries: 0,
      abortSignal: signal,
    });
    const durationMs = Date.now() - started;
    await logRequest({ ...base, responseText: res.text, durationMs, ok: true });
    return { ok: true, durationMs, reply: res.text.trim().slice(0, 50) };
  } catch (err) {
    const error = describeLlmError(err, s);
    await logRequest({ ...base, responseText: '', durationMs: Date.now() - started, ok: false, error });
    return { ok: false, error };
  } finally {
    clear();
  }
}
