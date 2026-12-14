// Speed probe: times the real classify_fields request against a live provider in a few variants.
// Runs only with a key in the environment (never committed):
//   read -s TEST_API_KEY && export TEST_API_KEY && pnpm probe:speed
// Optional: PROBE_MODEL (default gemini-3.5-flash). Prints a timing table; nothing is stored.
import { generateObject, generateText } from 'ai';
import { describe, it } from 'vitest';
import { z } from 'zod';
import { getModel, speedOptions, temperatureFor } from '@/lib/llm';
import { classifyFieldsPrompt } from '@/lib/prompts';
import { LLM_CLASSIFIABLE_FIELD_TYPES } from '@/lib/fieldTypes';
import type { Settings } from '@/lib/types';

const key = process.env.TEST_API_KEY;
const modelId = process.env.PROBE_MODEL ?? 'gemini-3.5-flash';
const LIMIT_MS = 60_000;

// A typical form: what usually reaches classify after rules and the answer bank.
const input = {
  allowedTypes: LLM_CLASSIFIABLE_FIELD_TYPES,
  fields: [
    { fieldId: 'f1', label: 'Your package expectation?', kind: 'text' as const },
    { fieldId: 'f2', label: 'Are you okay with a 6-month bond?', kind: 'radio' as const, options: ['Yes', 'No'] },
    { fieldId: 'f3', label: 'Earliest you can begin', kind: 'text' as const },
    { fieldId: 'f4', label: 'Which shift suits you?', kind: 'select' as const, options: ['Day', 'Night', 'Any'] },
    { fieldId: 'f5', label: 'Do you own a laptop?', kind: 'radio' as const, options: ['Yes', 'No'] },
    { fieldId: 'f6', label: 'Years of hands-on Python', kind: 'number' as const },
    { fieldId: 'f7', label: 'Comfortable relocating to Hyderabad?', kind: 'radio' as const, options: ['Yes', 'No', 'Maybe'] },
    { fieldId: 'f8', label: 'Tell us about a product you admire', kind: 'textarea' as const },
    { fieldId: 'f9', label: 'Source of this opening', kind: 'select' as const, options: ['LinkedIn', 'Friend', 'College', 'Other'] },
    { fieldId: 'f10', label: 'Last organisation you worked with', kind: 'text' as const },
  ],
};

const looseSchema = z.object({
  fields: z.array(z.object({ fieldId: z.string(), fieldType: z.string(), option: z.string().optional(), confidence: z.number() })),
});

describe.skipIf(!key)('speed probe (live provider)', () => {
  it('times classify_fields variants', { timeout: 10 * LIMIT_MS }, async () => {
    const settings = {
      provider: 'gemini',
      model: modelId,
      apiKey: key!,
    } as Settings;
    const model = getModel(settings);
    const temp = temperatureFor(settings);
    const base = {
      model,
      system: classifyFieldsPrompt.system,
      prompt: classifyFieldsPrompt.buildPrompt(input),
      maxRetries: 0,
      ...(temp !== undefined ? { temperature: temp } : {}),
    };
    const speed = speedOptions(settings)?.google ?? {};
    const variants: Array<[string, () => Promise<unknown>]> = [
      ['baseline: "ok" text', () => generateText({ model, prompt: 'Reply with the single word: ok', maxRetries: 0, providerOptions: { google: speed } })],
      ['current: schema with type enum, our thinking setting', () => generateObject({ ...base, schema: classifyFieldsPrompt.schema, providerOptions: { google: speed } })],
      ['schema with type enum, model default thinking', () => generateObject({ ...base, schema: classifyFieldsPrompt.schema })],
      ['schema without enum (string type), our thinking', () => generateObject({ ...base, schema: looseSchema, providerOptions: { google: speed } })],
      ['JSON mode, no schema sent, our thinking', () => generateObject({ ...base, schema: looseSchema, providerOptions: { google: { ...speed, structuredOutputs: false } } })],
    ];
    const rows: string[] = [];
    for (const [name, run] of variants) {
      const t0 = Date.now();
      const signal = AbortSignal.timeout(LIMIT_MS);
      try {
        await Promise.race([run(), new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('over 60 s'))))]);
        rows.push(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ok      ${name}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message.slice(0, 120) : String(e);
        rows.push(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  FAILED  ${name} — ${msg}`);
      }
    }
    console.log(`\nSpeed probe — gemini · ${modelId} · ${input.fields.length} fields · thinking ${JSON.stringify(speed)}\n${rows.join('\n')}\n`);
  });
});
