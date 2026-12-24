import {
  SEARCH_INDEX_VERSION,
  type SearchIndexStatus,
} from './types';

let status: SearchIndexStatus = {
  state: 'idle',
  indexedDocuments: 0,
  totalDocuments: 0,
  version: SEARCH_INDEX_VERSION,
  error: null,
};

const listeners = new Set<() => void>();

export function getSearchIndexStatus(): SearchIndexStatus {
  return status;
}

export function subscribeSearchIndexStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setSearchIndexStatus(
  patch: Partial<SearchIndexStatus>,
): void {
  const next: SearchIndexStatus = { ...status, ...patch };
  if (
    next.state === status.state &&
    next.indexedDocuments === status.indexedDocuments &&
    next.totalDocuments === status.totalDocuments &&
    next.progress === status.progress &&
    next.version === status.version &&
    next.error === status.error
  ) {
    return;
  }
  status = next;
  for (const listener of [...listeners]) listener();
}

export function resetSearchIndexStatus(): void {
  setSearchIndexStatus({
    state: 'idle',
    indexedDocuments: 0,
    totalDocuments: 0,
    progress: undefined,
    version: SEARCH_INDEX_VERSION,
    error: null,
  });
}

export function searchStatusError(error: unknown): string {
  const detail =
    error instanceof Error && error.message.trim()
      ? error.message
      : typeof error === 'string' && error.trim()
        ? error
        : '';
  return detail
    ? `The local search index couldn’t be saved (${detail}). Free space or check storage permissions, then retry.`
    : 'The local search index couldn’t be saved. Free space or check storage permissions, then retry.';
}
