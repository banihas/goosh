import type { ImportErrorInfo } from '../types';

/** Error carrying a user-facing, fail-closed import message. */
export class ImportError extends Error {
  readonly info: ImportErrorInfo;

  constructor(info: ImportErrorInfo) {
    super(info.message);
    this.name = 'ImportError';
    this.info = info;
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' &&
      error instanceof DOMException &&
      error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Import cancelled', 'AbortError');
  }
}
