// Providers that reject the model's JSON server-side (Groq: "Failed to validate JSON … failed_generation").
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { draftQuestion } from '@/lib/draftStream';
import { extractJson, failedGeneration, isJsonRejection } from '@/lib/jsonMode';
import { runTask } from '@/lib/llm';
import { parseProfileJson } from '@/lib/profile';
import { classifyFieldsPrompt } from '@/lib/prompts';
import { DEFAULT_SETTINGS } from '@/lib/schemas';
import type { Settings } from '@/lib/types';
import { streamModel } from './streamMock';

const parsed = parseProfileJson(readFileSync('data/profile.example.json', 'utf8'));
if (!parsed.ok) throw new Error('profile');
const identity = parsed.profile.identity;
const settings: Settings = { ...DEFAULT_SETTINGS, provider: 'custom', model: 'llama', apiKey: 'k' };
const input = { fields: [{ fieldId: 'f1', label: 'Desired pay', kind: 'text' as const }], allowedTypes: ['expected_ctc', 'unknown'] };
const good = { fields: [{ fieldId: 'f1', fieldType: 'expected_ctc', option: null, confidence: 0.9 }] };

const groqBody = (generation: string) =>
  JSON.stringify({
    error: {
      message: "Failed to validate JSON. Please adjust your prompt. See 'failed_generation' for more details.",
      type: 'invalid_request_error',
      code: 'json_validate_failed',
      failed_generation: generation,
    },
  });
const rejection = (generation: string) =>
  new APICallError({ message: 'Failed to validate JSON. Please adjust your prompt.', url: 'u', requestBodyValues: {}, statusCode: 400, responseBody: groqBody(generation) });
const reply = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
  warnings: [],
});

describe('classification after a server-side JSON rejection', () => {
  it('uses the rejected answer when it passes our own schema (one request)', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw rejection(`\`\`\`json\n${JSON.stringify(good)}\n\`\`\``);
      },
    });
    const res = await runTask(classifyFieldsPrompt, input, { settings, identity, model });
    expect(res.ok && res.output).toEqual(good);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it('otherwise asks again in plain-text JSON and parses it locally', async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (n++ === 0) throw rejection('{"fields": [ oops');
        return reply(`Here you go:\n${JSON.stringify(good)}`);
      },
    });
    const res = await runTask(classifyFieldsPrompt, input, { settings, identity, model });
    expect(res.ok && res.output).toEqual(good);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(model.doGenerateCalls[1]!.responseFormat?.type).not.toBe('json'); // no server-side schema this time
    expect(JSON.stringify(model.doGenerateCalls[1]!.prompt)).toContain('JSON object only');
  });

  it('our validator still decides in plain-text mode', async () => {
    const bad = { fields: [{ fieldId: 'f1', fieldType: 'email', option: null, confidence: 0.9 }] }; // identity type: not allowed
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (n++ === 0) throw rejection('nope');
        return reply(JSON.stringify(bad));
      },
    });
    const res = await runTask(classifyFieldsPrompt, input, { settings, identity, model });
    expect(res.ok).toBe(false);
  });
});

describe('drafts after a server-side JSON rejection', () => {
  it('retries the same model in plain-text JSON', async () => {
    const draft = JSON.stringify({ company: null, role: null, drafts: [{ fieldId: 'q1', text: 'A draft.', usedFacts: [], confidence: 0.7 }] });
    let n = 0;
    const m = streamModel(() => (n++ === 0 ? { status: 400, body: groqBody('{broken') } : { text: '```json\n' + draft + '\n```' }));
    const res = await draftQuestion(
      { questions: [{ fieldId: 'top|#why', label: 'Why us?' }], facts: [] },
      { settings, identity },
      { models: { llama: m }, timing: { hedgeMs: 1000, idleMs: 1000, capMs: 5000 } },
    );
    expect(res.ok && res.output.drafts[0]).toMatchObject({ fieldId: 'top|#why', text: 'A draft.' });
    expect(m.doStreamCalls).toHaveLength(2);
    expect(m.doStreamCalls[1]!.responseFormat?.type).not.toBe('json');
  });
});

describe('helpers', () => {
  it('recognises the rejection, also when FreeLLMAPI or OpenRouter wrap it', () => {
    expect(isJsonRejection(rejection('x'))).toBe(true);
    expect(isJsonRejection(new APICallError({ message: 'Bad model', url: 'u', requestBodyValues: {}, statusCode: 400 }))).toBe(false);
    const wrapped = new APICallError({
      message: 'Provider returned error', url: 'u', requestBodyValues: {}, statusCode: 400,
      responseBody: JSON.stringify({ error: { message: 'Provider returned error', metadata: { raw: groqBody('{"a":1}') } } }),
    });
    expect(isJsonRejection(wrapped)).toBe(true);
    expect(failedGeneration(wrapped)).toBe('{"a":1}');
  });

  it('finds the JSON object in chatty or fenced text', () => {
    expect(extractJson('Sure! ```json\n{"a": {"b": 1}}\n``` Hope this helps')).toEqual({ a: { b: 1 } });
    expect(() => extractJson('no json here')).toThrow();
  });
});
