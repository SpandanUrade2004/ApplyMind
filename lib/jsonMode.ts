// Some providers (Groq, and servers that route to it such as FreeLLMAPI) check the model's JSON on their side and
// reject the whole answer with a 400 ("Failed to validate JSON… failed_generation") when the model slips.
// We then (1) read the rejected answer ourselves — it often passes our own schema — and (2) otherwise ask again
// without the server-side schema and parse the plain-text JSON locally. Our Zod schema and validators still decide.
import { APICallError } from 'ai';
import type { z } from 'zod';

export function isJsonRejection(err: unknown): boolean {
  if (!APICallError.isInstance(err) || err.statusCode !== 400) return false;
  // Also models or servers that do not take a schema at all ("does not support response format `json_schema`").
  return /failed_generation|failed to validate json|json_validate_failed|tool_use_failed|response[_ ]format|json_schema/i.test(`${err.message} ${err.responseBody ?? ''}`);
}

/** The first JSON object in a model's text, ignoring ```json fences and words around it. */
export function extractJson(text: string): unknown {
  const unfenced = text.replace(/```(?:json)?/gi, '');
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The answer contained no JSON object.');
  return JSON.parse(unfenced.slice(start, end + 1));
}

/** The model's own answer that the provider rejected, if it is in the error body. */
export function failedGeneration(err: unknown): string | undefined {
  if (!APICallError.isInstance(err) || !err.responseBody) return undefined;
  try {
    const body = JSON.parse(err.responseBody) as { error?: { failed_generation?: unknown; metadata?: { raw?: unknown } } };
    const g = body.error?.failed_generation;
    if (typeof g === 'string' && g.trim()) return g;
    // OpenRouter / FreeLLMAPI may wrap the upstream body as a string.
    const raw = body.error?.metadata?.raw;
    if (typeof raw === 'string') return failedGeneration(new APICallError({ message: '', url: '', requestBodyValues: {}, statusCode: 400, responseBody: raw }));
  } catch {
    // body is not JSON
  }
  return undefined;
}

/** Parses JSON text with the task's schema; throws a JSON-shape error (caught as a shape problem by callers). */
export function parseWithSchema<O>(text: string, schema: z.ZodType<O>): O {
  let data: unknown;
  try {
    data = extractJson(text);
  } catch (e) {
    throw new Error(`Invalid JSON in the answer: ${(e as Error).message}`);
  }
  const r = schema.safeParse(data);
  if (!r.success) throw new Error(`The JSON answer did not match the format: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  return r.data;
}

/** Groq does not support its schema mode together with streaming, so drafts there are plain-text JSON from the start. */
export const streamsPlainJson = (provider: string) => provider === 'groq';

/** Added to the prompt in plain-text mode, where the provider no longer enforces the format. */
export const TEXT_MODE_NOTE = '\n\nReply with the JSON object only: no code fences, no text before or after it.';
