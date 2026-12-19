// Circuit breaker for AI models: a model with 3 failures in 10 min is skipped for 15 min.
// Failures are timeouts, 429s, 5xx and network errors (not wrong keys or bad answers). One call counts once.
export const BREAKER = { failures: 3, windowMs: 10 * 60_000, openMs: 15 * 60_000 } as const;

export interface BreakerEntry {
  failures: number[];
  openUntil?: number;
}
export type BreakerState = Record<string, BreakerEntry>;

export interface BreakerStore {
  get: () => Promise<BreakerState>;
  set: (s: BreakerState) => Promise<void>;
}

export function memoryStore(initial: BreakerState = {}): BreakerStore {
  let state = initial;
  return { get: async () => state, set: async (s) => void (state = s) };
}

export const breakerKey = (provider: string, model: string) => `${provider}:${model.trim()}`;

export class CircuitBreaker {
  /** Updates run one at a time: several questions can fail at once. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private store: BreakerStore,
    private now: () => number = Date.now,
  ) {}

  private update<T>(fn: (s: BreakerState) => { next?: BreakerState; result: T }): Promise<T> {
    const run = async () => {
      const { next, result } = fn(await this.store.get());
      if (next) await this.store.set(next);
      return result;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  /** Is the model being skipped right now? */
  isOpen(key: string): Promise<boolean> {
    return this.update((s) => ({ result: (s[key]?.openUntil ?? 0) > this.now() }));
  }

  /** Milliseconds until the model is tried again (0 when it is not skipped). */
  openFor(key: string): Promise<number> {
    return this.update((s) => ({ result: Math.max(0, (s[key]?.openUntil ?? 0) - this.now()) }));
  }

  failure(key: string): Promise<void> {
    return this.update((s) => {
      const t = this.now();
      const failures = [...(s[key]?.failures ?? []).filter((x) => t - x < BREAKER.windowMs), t];
      const tripped = failures.length >= BREAKER.failures;
      const entry: BreakerEntry = tripped ? { failures: [], openUntil: t + BREAKER.openMs } : { ...s[key], failures };
      return { next: { ...s, [key]: entry }, result: undefined };
    });
  }

  success(key: string): Promise<void> {
    return this.update((s) => {
      if (!s[key]) return { result: undefined };
      const { [key]: _drop, ...rest } = s;
      return { next: rest, result: undefined };
    });
  }

  reset(): Promise<void> {
    return this.update(() => ({ next: {}, result: undefined }));
  }
}

/** Runs at most `n` tasks at once; the rest wait their turn. */
export function createLimiter(n: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>) => {
    if (active >= n) await new Promise<void>((r) => waiting.push(r));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}
