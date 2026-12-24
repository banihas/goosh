import { Duration, Schedule } from 'effect';

/** Exponential backoff schedule used for transient provider retries. */
export function exponentialBackoff(
  base: Duration.Input = '25 millis',
  factor = 2,
): Schedule.Schedule<Duration.Duration> {
  return Schedule.exponential(base, factor);
}

export interface TransientRetryOptions<E> {
  readonly maxAttempts: number;
  readonly baseDelay?: Duration.Input;
  readonly factor?: number;
  readonly while?: (error: E) => boolean;
}

/**
 * Builds `Effect.retry` options with exponential backoff capped to a total
 * attempt count (the first run plus `maxAttempts - 1` retries).
 */
export function transientRetry<E>(options: TransientRetryOptions<E>) {
  return {
    schedule: exponentialBackoff(options.baseDelay, options.factor),
    times: Math.max(0, options.maxAttempts - 1),
    ...(options.while ? { while: options.while } : {}),
  };
}
