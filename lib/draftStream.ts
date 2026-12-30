// Drafts for open questions: one streamed request per question (Decisions log, 2026-12-19).
// - idle timeout: a request is stopped only when no new chunk arrives for 10 s; hard cap 60 s per question;
// - hedging: if the model has not sent its first chunk within 5 s, the same request starts on the next model in
//   the chain; the first one that streams wins and the other is cancelled;
// - circuit breaker: models that keep failing are skipped for a while.
// Redaction, assertNoPII, the deterministic validator and the request log work exactly as in runTask.
import { streamObject, streamText, type JSONValue, type LanguageModel } from 'ai';
import { failedGeneration, isJsonRejection, parseWithSchema, streamsPlainJson, TEXT_MODE_NOTE } from './jsonMode';
import { breakerKey, type CircuitBreaker } from './breaker';
import { PROVIDER_LABELS } from './constants';
import {
  describeLlmError, getModel, httpStatusOf, isConfigured, isThinkingRejection, isTransientError, logRequest, lowerThinking,
  modelChain, pausedMessage, rawError, retryAfterMs, speedOptions, temperatureFor, type TaskResult,
} from './llm';
import { draftOpenAnswersPrompt as spec, inventedClaims, type DraftOpenAnswersInput, type DraftOpenAnswersOutput } from './prompts/draft_open_answers';
import { assertNoPII, makeRedactor } from './redact';
import type { FormRef } from './sentLog';
import type { Profile, Settings } from './types';

export const DRAFT_TIMING = { hedgeMs: 5_000, idleMs: 10_000, capMs: 60_000 };
export const DRAFT_CONCURRENCY = 3;
/** Do not start a new request with less than this left before the hard cap. */
const MIN_LEFT_MS = 3_000;
/** The model sees this id: short ids are copied back reliably. */
const SHORT_ID = 'q1';

type ProviderOptions = Record<string, Record<string, JSONValue>>;

export interface DraftDeps {
  breaker?: CircuitBreaker;
  /** Tests: a model per model id instead of real providers. */
  models?: Record<string, LanguageModel>;
  fetch?: typeof fetch;
  timing?: Partial<typeof DRAFT_TIMING>;
  now?: () => number;
}

type AttemptEnd =
  | { kind: 'ok'; value: DraftOpenAnswersOutput }
  /** `refused`: the text claims something the facts do not say (in words the user can read). */
  | { kind: 'invalid'; problem: string; refused?: string }
  | { kind: 'cancelled' }
  | { kind: 'error'; err: unknown; message: string; timedOut: boolean };

/** Drafts one open question. `input.questions` must hold exactly one question. */
export async function draftQuestion(
  input: DraftOpenAnswersInput,
  ctx: { settings: Settings; identity: Profile['identity']; /** For the log only. */ about?: FormRef },
  deps: DraftDeps = {},
): Promise<TaskResult<DraftOpenAnswersOutput>> {
  const { settings, identity } = ctx;
  const question = input.questions[0];
  if (!question || input.questions.length !== 1) throw new Error('draftQuestion takes exactly one question');
  if (!isConfigured(settings)) return { ok: false, error: 'AI is not set up (Settings → provider, model, key).', reason: 'not_configured' };

  const sent: DraftOpenAnswersInput = { ...input, questions: [{ ...question, fieldId: SHORT_ID }] };
  const redactor = makeRedactor(identity);
  const basePrompt = redactor.redact(spec.buildPrompt(sent));
  try {
    assertNoPII(basePrompt, identity);
  } catch (e) {
    return { ok: false, error: describeLlmError(e, settings), reason: 'pii' };
  }

  const timing = { ...DRAFT_TIMING, ...deps.timing };
  const now = deps.now ?? Date.now;
  const name = PROVIDER_LABELS[settings.provider];
  const key = (m: string) => breakerKey(settings.provider, m);
  const queue: string[] = [];
  for (const m of modelChain(settings)) if (!(await deps.breaker?.isOpen(key(m)))) queue.push(m);
  if (!queue.length) return { ok: false, error: pausedMessage(settings), reason: 'busy' };

  const promptFor = (feedback?: string) =>
    feedback
      ? `${basePrompt}\n\nYour previous answer was not accepted:\n- ${feedback}\nReturn a corrected JSON object in the exact output format.`
      : basePrompt;
  const deadline = now() + timing.capMs;
  const minLeft = Math.min(MIN_LEFT_MS, timing.capMs / 4);
  const toReal = (out: DraftOpenAnswersOutput): DraftOpenAnswersOutput => ({
    ...out,
    drafts: out.drafts.map((d) => ({ ...d, fieldId: d.fieldId === SHORT_ID ? question.fieldId : d.fieldId })),
  });

  return new Promise((resolve) => {
    let attemptNo = 0;
    let winner: number | undefined;
    let settled = false;
    let shapeRetried = false;
    let sameRetried = false;
    let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
    let last: { error: string; reason: 'provider' | 'invalid' | 'busy'; detail?: string } = { error: `${name} did not draft an answer.`, reason: 'provider' };
    const runs = new Map<number, { cancel: () => void }>();
    const counted = new Set<string>();
    /** Models whose provider rejected their JSON: asked in plain-text JSON from then on. */
    const textMode = new Set<string>(streamsPlainJson(settings.provider) ? modelChain(settings) : []);

    const finish = (r: TaskResult<DraftOpenAnswersOutput>) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedgeTimer);
      for (const r2 of runs.values()) r2.cancel();
      resolve(r);
    };
    const armHedge = () => {
      clearTimeout(hedgeTimer);
      hedgeTimer = setTimeout(() => {
        if (!settled && winner === undefined && queue.length && deadline - now() > minLeft) start(queue.shift()!);
      }, timing.hedgeMs);
    };

    function start(modelId: string, feedback?: string, options: ProviderOptions | undefined = speedOptions({ ...settings, model: modelId })) {
      const id = ++attemptNo;
      const run = attempt(modelId, id, feedback, options, () => {
        if (winner !== undefined || settled) return;
        winner = id;
        clearTimeout(hedgeTimer);
        for (const [other, r] of runs) if (other !== id) r.cancel();
      });
      runs.set(id, run);
      armHedge();
      void run.done.then((end) => onEnd(id, modelId, feedback, options, end));
    }

    async function onEnd(id: number, modelId: string, feedback: string | undefined, options: ProviderOptions | undefined, end: AttemptEnd) {
      runs.delete(id);
      if (winner === id) winner = undefined;
      if (settled || end.kind === 'cancelled') return;
      const left = deadline - now();
      if (end.kind === 'ok') {
        await deps.breaker?.success(key(modelId));
        return finish({ ok: true, output: toReal(end.value), restore: redactor.restore });
      }
      if (end.kind === 'invalid') {
        last = end.refused
          ? { error: 'An AI draft was not used, because it said something your profile does not. The reason is next to that question.', reason: 'invalid', detail: end.refused }
          : { error: `The AI answer did not pass checks: ${end.problem}`, reason: 'invalid' };
        if (!shapeRetried && left > minLeft) {
          shapeRetried = true;
          return start(modelId, end.problem, options);
        }
        // Invented claims get one retry, then the draft is dropped: no other model is asked to try its luck.
        if (end.refused) return finish({ ok: false, ...last });
      } else {
        const transient = end.timedOut || isTransientError(end.err);
        if (transient && !counted.has(modelId)) {
          counted.add(modelId);
          await deps.breaker?.failure(key(modelId));
        }
        if (options && isThinkingRejection(end.err)) return start(modelId, feedback, lowerThinking(options));
        if (isJsonRejection(end.err) && !textMode.has(modelId)) {
          textMode.add(modelId);
          return start(modelId, feedback, options); // same model, plain-text JSON
        }
        last = { error: end.message, reason: transient && !end.timedOut ? 'busy' : 'provider' };
        // Only one model and it is busy: wait as the provider asks (≤ 5 s), then try it once more.
        if (transient && !end.timedOut && !queue.length && !runs.size && !sameRetried) {
          const wait = retryAfterMs(end.err, now()) ?? 1000;
          if (left - wait > minLeft) {
            sameRetried = true;
            await new Promise((r) => setTimeout(r, wait));
            if (!settled) return start(modelId, feedback, options);
          }
        }
      }
      if (settled) return;
      // Nothing else is running: go on to the next model at once instead of waiting for the hedge timer.
      if (!runs.size && queue.length && deadline - now() > minLeft) return start(queue.shift()!, feedback);
      if (!runs.size) finish({ ok: false, ...last });
    }

    function attempt(modelId: string, id: number, feedback: string | undefined, options: ProviderOptions | undefined, onFirst: () => void) {
      const controller = new AbortController();
      let stop: 'idle' | 'cap' | 'cancel' | undefined;
      const s = { ...settings, model: modelId };
      const started = now();
      let firstChunkMs: number | undefined;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const abort = (why: 'idle' | 'cap' | 'cancel') => {
        stop ??= why;
        controller.abort(new Error(why));
      };
      const resetIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => abort('idle'), timing.idleMs);
      };
      const capTimer = setTimeout(() => abort('cap'), Math.max(1, deadline - now()));
      const log = (extra: Partial<Parameters<typeof logRequest>[0]>) =>
        logRequest({
          provider: settings.provider,
          model: modelId,
          task: spec.id,
          promptVersion: spec.version,
          promptText: `${spec.system}\n\n---\n\n${promptFor(feedback)}`,
          responseText: '',
          durationMs: now() - started,
          ok: false,
          attempt: id,
          ...ctx.about,
          ...(firstChunkMs !== undefined ? { firstChunkMs } : {}),
          ...extra,
        });

      const accept = async (output: DraftOpenAnswersOutput): Promise<AttemptEnd> => {
        const problems = spec.validate?.(sent, output) ?? [];
        await log({ responseText: JSON.stringify(output), ok: problems.length === 0, ...(problems.length ? { error: problems.join('; ') } : {}) });
        if (!problems.length) return { kind: 'ok', value: output };
        const refused = inventedClaims(sent, output).join('; ');
        return { kind: 'invalid', problem: problems.join('; '), ...(refused ? { refused } : {}) };
      };
      const done = (async (): Promise<AttemptEnd> => {
        resetIdle();
        try {
          const temperature = temperatureFor(s);
          const model = deps.models?.[modelId] ?? getModel(s, deps.fetch);
          if (textMode.has(modelId)) {
            const t = streamText({
              model,
              system: spec.system,
              prompt: promptFor(feedback) + TEXT_MODE_NOTE,
              ...(temperature !== undefined ? { temperature } : {}),
              maxRetries: 0,
              abortSignal: controller.signal,
              ...(options ? { providerOptions: options } : {}),
              onError: () => undefined,
            });
            let text = '';
            for await (const part of t.fullStream) {
              if (part.type === 'error') throw part.error;
              if (part.type === 'reasoning-delta') resetIdle(); // thinking is not silence
              if (part.type === 'text-delta') {
                if (firstChunkMs === undefined) {
                  firstChunkMs = now() - started;
                  onFirst();
                }
                text += part.text;
                resetIdle();
              }
            }
            if (stop) throw new Error(stop);
            try {
              return await accept(parseWithSchema(text, spec.schema));
            } catch (e) {
              await log({ responseText: text, error: (e as Error).message });
              return { kind: 'invalid', problem: (e as Error).message };
            }
          }
          const result = streamObject({
            model,
            schema: spec.schema,
            system: spec.system,
            prompt: promptFor(feedback),
            ...(temperature !== undefined ? { temperature } : {}),
            maxRetries: 0,
            abortSignal: controller.signal,
            ...(options ? { providerOptions: options } : {}),
            onError: () => undefined, // errors arrive as stream parts below
          });
          for await (const part of result.fullStream) {
            if (part.type === 'error') throw part.error;
            if (part.type === 'text-delta' || part.type === 'object') {
              if (firstChunkMs === undefined) {
                firstChunkMs = now() - started;
                onFirst();
              }
              resetIdle();
            }
          }
          if (stop) throw new Error(stop);
          return await accept(await result.object);
        } catch (err) {
          // The provider rejected the model's JSON: the rejected answer may still pass our own schema.
          const rejected = !stop && isJsonRejection(err) ? failedGeneration(err) : undefined;
          if (rejected) {
            try {
              return await accept(parseWithSchema(rejected, spec.schema));
            } catch {
              // not usable: falls through to plain-text JSON mode below
            }
          }
          if (stop === 'cancel') {
            await log({ cancelled: true, error: 'Stopped: another model answered first.' });
            return { kind: 'cancelled' };
          }
          const timedOut = stop === 'idle' || stop === 'cap';
          const message =
            stop === 'idle'
              ? `${name} (${modelId}) stopped sending text for ${timing.idleMs / 1000} s, so this question was left for you.`
              : stop === 'cap'
                ? `${name} took longer than ${timing.capMs / 1000} s to draft this answer, so it was left for you.`
                : describeLlmError(err, s);
          const status = httpStatusOf(err);
          await log({ error: `${message}\n[${rawError(err)}]`, ...(status !== undefined ? { httpStatus: status } : {}) });
          return { kind: 'error', err, message, timedOut };
        } finally {
          clearTimeout(idleTimer);
          clearTimeout(capTimer);
        }
      })();
      return { done, cancel: () => abort('cancel') };
    }

    start(queue.shift()!);
  });
}
