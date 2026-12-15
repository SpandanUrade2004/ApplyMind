// Custom OpenAI-compatible provider (FreeLLMAPI, Ollama, LM Studio), with a mocked fetch.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkCustomBaseUrl } from '@/lib/customServer';
import { db } from '@/lib/db';
import { getModel, isConfigured, runTask, testConnection, type LlmDeps } from '@/lib/llm';
import { parseProfileJson } from '@/lib/profile';
import { classifyFieldsPrompt } from '@/lib/prompts';
import { DEFAULT_SETTINGS } from '@/lib/schemas';
import type { Settings } from '@/lib/types';
import { generateText } from 'ai';

const profile = (() => {
  const r = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.profile;
})();

const custom: Settings = { ...DEFAULT_SETTINGS, provider: 'custom', model: 'llama-3.3-70b', apiKey: '', customBaseUrl: 'http://localhost:3001/v1/' };

function chatReply(content: string) {
  return new Response(
    JSON.stringify({
      id: 'x',
      object: 'chat.completion',
      created: 0,
      model: 'llama-3.3-70b',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

const instant: LlmDeps = { sleep: async () => {}, random: () => 0 };

describe('custom OpenAI-compatible provider', () => {
  beforeEach(async () => {
    await db.requestLog.clear();
  });

  it('getModel sends Chat Completions to the given base URL, with no key needed', async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
      return chatReply('ok');
    }) as unknown as typeof fetch;
    const r = await generateText({ model: getModel(custom, fetchImpl), prompt: 'Reply ok', maxRetries: 0 });
    expect(r.text).toBe('ok');
    expect(seen[0]!.url).toBe('http://localhost:3001/v1/chat/completions');
    expect(isConfigured(custom)).toBe(true); // key is optional for this provider
  });

  it('runs a task end to end against the custom server', async () => {
    const fetchImpl = (async () => chatReply(JSON.stringify({ fields: [] }))) as unknown as typeof fetch;
    const res = await runTask(classifyFieldsPrompt, { fields: [], allowedTypes: ['unknown'] }, { settings: custom, identity: profile.identity, deps: { ...instant, fetch: fetchImpl } });
    expect(res.ok).toBe(true);
  });

  it('an unreachable server gives the friendly error, once, so the form falls back to rules and the bank', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const res = await runTask(classifyFieldsPrompt, { fields: [], allowedTypes: ['unknown'] }, { settings: custom, identity: profile.identity, deps: { ...instant, fetch: fetchImpl } });
    expect(res).toMatchObject({ ok: false, reason: 'provider' });
    if (!res.ok) expect(res.error).toBe("Can't reach your custom AI server at http://localhost:3001/v1 — is FreeLLMAPI running?");
    expect(calls).toBe(1); // not retried: a server that refuses connections is not running

    const t = await testConnection(custom, { ...instant, fetch: fetchImpl });
    expect(t.ok).toBe(false);
    if (!t.ok) expect(t.error).toMatch(/^Can't reach your custom AI server at http:\/\/localhost:3001\/v1/);
  });
});

describe('checkCustomBaseUrl', () => {
  it('local servers need no extra permission; others ask for their host', () => {
    expect(checkCustomBaseUrl('http://localhost:11434/v1')).toEqual({ ok: true, origin: 'http://localhost/*', needsPermission: false });
    expect(checkCustomBaseUrl('http://127.0.0.1:1234/v1')).toMatchObject({ ok: true, needsPermission: false });
    expect(checkCustomBaseUrl('https://llm.example.net/v1')).toEqual({ ok: true, origin: 'https://llm.example.net/*', needsPermission: true });
    expect(checkCustomBaseUrl('')).toMatchObject({ ok: true, origin: 'http://localhost/*' });
    expect(checkCustomBaseUrl('localhost:3001')).toMatchObject({ ok: false });
    expect(checkCustomBaseUrl('ftp://x/v1')).toMatchObject({ ok: false });
  });
});
