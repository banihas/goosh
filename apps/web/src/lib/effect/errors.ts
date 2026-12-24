import { Data } from 'effect';

/**
 * Reusable typed failures for Effect workflows. Study-specific errors keep
 * their public `StudyError` hierarchy; these tagged errors cover generic
 * runtime/service failures that cross module boundaries.
 */
export class CancelledFailure extends Data.TaggedError('CancelledFailure')<{
  readonly message: string;
}> {}

export class OperationFailure extends Data.TaggedError('OperationFailure')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class ValidationFailure extends Data.TaggedError('ValidationFailure')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class FormatFailure extends Data.TaggedError('FormatFailure')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class WorkerTimeoutFailure extends Data.TaggedError('WorkerTimeoutFailure')<{
  readonly message: string;
}> {}

export class WorkerProtocolFailure extends Data.TaggedError('WorkerProtocolFailure')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class NativeRunFailure extends Data.TaggedError('NativeRunFailure')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** Extract a human-readable message from any thrown value. */
export function failureMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object' && 'message' in error) {
    const { message } = error;
    if (typeof message === 'string' && message) return message;
  }
  return 'Something went wrong.';
}

