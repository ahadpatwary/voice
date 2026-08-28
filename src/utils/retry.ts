// ============================================================================
// Generic exponential-backoff-with-jitter retry helper.
// Mirrors the withRetry()/@Retryable() pattern used on the backend.
// ============================================================================

export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Return true to retry for this error, false to fail fast. Defaults to always-retry. */
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  /** Called before each retry sleep — useful for logging/metrics/UI state. */
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
}

const DEFAULT_OPTIONS: Omit<RetryOptions, "shouldRetry" | "onRetry"> = {
  maxAttempts: 5,
  baseDelayMs: 500,
  maxDelayMs: 15_000,
};

function computeBackoffMs(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
  // full jitter — avoids thundering-herd retries across many open tabs/sessions
  return Math.random() * exponential;
}

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: Partial<RetryOptions> = {}
): Promise<T> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  let lastError: unknown;

  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      const canRetry = opts.shouldRetry ? opts.shouldRetry(err, attempt) : true;
      const isLastAttempt = attempt === opts.maxAttempts;

      if (!canRetry || isLastAttempt) {
        throw err;
      }

      const delayMs = computeBackoffMs(attempt, opts.baseDelayMs, opts.maxDelayMs);
      opts.onRetry?.(err, attempt, delayMs);
      await sleep(delayMs);
    }
  }

  // Unreachable, but keeps TS happy.
  throw lastError;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
