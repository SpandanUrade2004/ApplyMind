// A streaming mock model for draft tests. It honours the abort signal like a real fetch does.
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

export interface StreamPlan {
  /** Wait before the first chunk. */
  delayMs?: number;
  /** Full JSON text of the answer, sent in two chunks. */
  text?: string;
  /** Pause between the two chunks (to test the idle timeout). */
  gapMs?: number;
  /** Fail before streaming with this HTTP status (and response body). */
  status?: number;
  body?: string;
}

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

export function streamModel(plan: (prompt: string) => StreamPlan): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async (opts) => {
      const p = plan(JSON.stringify(opts.prompt));
      if (p.status) {
        throw new APICallError({ message: `mock ${p.status}`, url: 'mock', requestBodyValues: {}, statusCode: p.status, isRetryable: p.status >= 500, ...(p.body ? { responseBody: p.body } : {}) });
      }
      const signal = opts.abortSignal;
      const sleep = (ms: number) =>
        new Promise<void>((resolve, reject) => {
          if (signal?.aborted) return reject(signal.reason);
          const t = setTimeout(resolve, ms);
          signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(signal.reason);
          });
        });
      const text = p.text ?? '';
      const half = Math.ceil(text.length / 2);
      const stream = new ReadableStream({
        async start(c) {
          try {
            c.enqueue({ type: 'stream-start', warnings: [] });
            await sleep(p.delayMs ?? 0);
            c.enqueue({ type: 'text-start', id: 't' });
            c.enqueue({ type: 'text-delta', id: 't', delta: text.slice(0, half) });
            await sleep(p.gapMs ?? 0);
            c.enqueue({ type: 'text-delta', id: 't', delta: text.slice(half) });
            c.enqueue({ type: 'text-end', id: 't' });
            c.enqueue({ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage });
            c.close();
          } catch (e) {
            c.error(e);
          }
        },
      });
      return { stream } as Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
    },
  });
}
