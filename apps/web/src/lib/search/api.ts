import { isTauriRuntime } from '../platform';
import {
  searchIndexDocumentNative,
  searchIndexStatusNative,
  searchLibraryNative,
  searchRebuildIndexNative,
  searchRemoveDocumentNative,
} from '../platform';
import {
  getSearchIndexStatus,
  resetSearchIndexStatus,
  searchStatusError,
  setSearchIndexStatus,
} from './status';
import {
  ensureWebSearchIndex,
  flushWebSearchIndex,
  resetWebSearchIndexForTests,
  webClearSearchIndex,
  webIndexDocument,
  webRebuildIndex,
  webRemoveDocument,
  webSearchLibrary,
} from './webIndex';
import {
  DEFAULT_SEARCH_LIMIT,
  emptySearchResponse,
  type SearchFilters,
  type SearchIndexStatus,
  type SearchOptions,
  type SearchResponse,
} from './types';
import { clampSearchLimit, parseSearchQuery } from './query';

export type {
  SearchFilters,
  SearchIndexStatus,
  SearchOptions,
  SearchResponse,
  SearchResultItem,
} from './types';
export {
  getSearchIndexStatus,
  subscribeSearchIndexStatus,
} from './status';

export async function ensureSearchIndex(): Promise<void> {
  if (isTauriRuntime()) {
    await refreshSearchIndexStatus();
    return;
  }
  await ensureWebSearchIndex();
}

export async function refreshSearchIndexStatus(): Promise<SearchIndexStatus> {
  if (!isTauriRuntime()) return getSearchIndexStatus();
  try {
    const status = await searchIndexStatusNative();
    if (status) {
      setSearchIndexStatus(status);
    }
  } catch (error) {
    setSearchIndexStatus({
      state: 'error',
      error: searchStatusError(error),
    });
  }
  return getSearchIndexStatus();
}

export async function searchLibrary(
  query: string,
  filters?: SearchFilters,
  options: SearchOptions = {},
): Promise<SearchResponse> {
  const limit = clampSearchLimit(options.limit ?? DEFAULT_SEARCH_LIMIT);
  if (!isTauriRuntime()) {
    return webSearchLibrary(query, filters, { ...options, limit });
  }
  try {
    const response = await searchLibraryNative(query, filters, limit);
    return response;
  } catch (error) {
    console.warn('Library search failed', error);
    setSearchIndexStatus({
      state: 'error',
      error: searchStatusError(error),
    });
    const parsed = parseSearchQuery(query, filters);
    return emptySearchResponse(query, parsed.filters, parsed.isIdle, []);
  }
}

export async function indexDocument(documentId: string): Promise<void> {
  if (!isTauriRuntime()) {
    await webIndexDocument(documentId);
    return;
  }
  try {
    setSearchIndexStatus({ state: 'indexing', error: null });
    await searchIndexDocumentNative(documentId);
    await refreshSearchIndexStatus();
  } catch (error) {
    console.warn('Could not index document', error);
    setSearchIndexStatus({
      state: 'error',
      error: searchStatusError(error),
    });
  }
}

export async function removeDocument(documentId: string): Promise<void> {
  if (!isTauriRuntime()) {
    await webRemoveDocument(documentId);
    return;
  }
  try {
    await searchRemoveDocumentNative(documentId);
    await refreshSearchIndexStatus();
  } catch (error) {
    console.warn('Could not remove document from the search index', error);
    setSearchIndexStatus({
      state: 'error',
      error: searchStatusError(error),
    });
  }
}

export async function rebuildIndex(): Promise<void> {
  if (!isTauriRuntime()) {
    await webRebuildIndex();
    return;
  }
  try {
    setSearchIndexStatus({ state: 'indexing', progress: 0, error: null });
    await searchRebuildIndexNative();
    await refreshSearchIndexStatus();
  } catch (error) {
    console.warn('Could not rebuild the search index', error);
    setSearchIndexStatus({
      state: 'error',
      error: searchStatusError(error),
    });
  }
}

export async function clearSearchIndex(): Promise<void> {
  if (!isTauriRuntime()) {
    await webClearSearchIndex();
    return;
  }
  await rebuildIndex();
}

/** Kick off a rebuild without blocking the current UI flow. */
export function requestSearchIndexRebuild(): void {
  void rebuildIndex();
}

/** Waits for the debounced search-index checkpoint to reach storage. */
export async function flushSearchIndex(): Promise<void> {
  if (isTauriRuntime()) return;
  await flushWebSearchIndex();
}

export function resetSearchIndexForTests(): void {
  resetWebSearchIndexForTests();
  resetSearchIndexStatus();
}

export { parseSearchQuery };
