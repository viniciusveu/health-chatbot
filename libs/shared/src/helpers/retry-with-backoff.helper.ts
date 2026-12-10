export interface RetryOptions {
  /** Retries after the first attempt. 0 disables retrying. */
  retries: number;
  /** Delay cap of the first retry, doubled on each following retry. */
  baseDelayMs: number;
  /** Upper bound for any single delay. */
  maxDelayMs: number;
  /** Decides whether an error is worth another attempt. */
  shouldRetry: (error: unknown) => boolean;
  /** Called before waiting for the next attempt (useful for logging). */
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for tests. Must return a number in [0, 1). */
  random?: () => number;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Exponential backoff with "full jitter": each delay is a random value
 * between 0 and min(maxDelayMs, baseDelayMs * 2^(attempt - 1)).
 * Jitter spreads retries from many workers so they do not hit the
 * provider at the same instant after an outage.
 */
export function computeBackoffDelay(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  random: () => number = Math.random,
): number {
  const exponential = baseDelayMs * 2 ** (attempt - 1);
  return Math.floor(random() * Math.min(maxDelayMs, exponential));
}

export async function retryWithBackoff<T>(
  operation: () => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const attemptsLeft = attempt <= options.retries;
      if (!attemptsLeft || !options.shouldRetry(error)) {
        throw error;
      }

      const delayMs = computeBackoffDelay(
        attempt,
        options.baseDelayMs,
        options.maxDelayMs,
        random,
      );
      options.onRetry?.(error, attempt, delayMs);
      await sleep(delayMs);
    }
  }
}
