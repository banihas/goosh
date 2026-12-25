import type { DocumentFormat } from '../../types';

export const SEARCH_INDEX_VERSION = 1;
export const DEFAULT_SEARCH_LIMIT = 50;
export const MAX_SEARCH_LIMIT = 200;

export interface SearchFilters {
  format?: DocumentFormat | string | Array<DocumentFormat | string>;
  tag?: string | string[];
  collection?: string | string[];
}

export interface NormalizedSearchFilters {
  format: string[];
  tag: string[];
  collection: string[];
}

export interface SearchQueryTerm {
  kind: 'term' | 'phrase';
  tokens: string[];
}

export interface ParsedSearchQuery {
  raw: string;
  terms: SearchQueryTerm[];
  filters: NormalizedSearchFilters;
  hasText: boolean;
  isIdle: boolean;
  /** Every token in the query, in order, for display/debugging. */
  normalizedTerms: string[];
}

export interface SearchMatchRange {
  start: number;
  end: number;
}

export interface SearchResultItem {
  documentId: string;
  format: DocumentFormat | string;
  /** Where the hit lives: personal library (default) or a shared workspace. */
  source?: 'personal' | 'shared';
  workspaceId?: string;
  workspaceName?: string;
  group: 'note' | 'document' | 'passage';
  title: string;
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  snippet: string;
  matches: SearchMatchRange[];
  score: number;
  href: string;
  tags: string[];
  collection: string | null;
}

export interface SearchGroups {
  notes: SearchResultItem[];
  documents: SearchResultItem[];
  passages: SearchResultItem[];
}

export interface SearchResponse {
  query: string;
  normalizedTerms: string[];
  filters: NormalizedSearchFilters;
  idle: boolean;
  groups: SearchGroups;
  items: SearchResultItem[];
  total: number;
  truncated: boolean;
}

export type SearchIndexState =
  | 'idle'
  | 'loading'
  | 'indexing'
  | 'ready'
  | 'error';

export interface SearchIndexStatus {
  state: SearchIndexState;
  indexedDocuments: number;
  totalDocuments: number;
  progress?: number;
  version: number;
  error: string | null;
}

export interface SearchOptions {
  limit?: number;
}

export interface SearchIndexInfo {
  version: number;
}

/** Materialized shared note supplied to the local lexical search index. */
export interface SharedSearchNote {
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  markdown: string;
  updatedAt: number;
}

export function emptyGroups(): SearchGroups {
  return { notes: [], documents: [], passages: [] };
}

export function emptySearchFilters(): NormalizedSearchFilters {
  return { format: [], tag: [], collection: [] };
}

export function emptySearchResponse(
  query: string,
  filters: NormalizedSearchFilters = emptySearchFilters(),
  idle = false,
  normalizedTerms: string[] = [],
): SearchResponse {
  return {
    query,
    normalizedTerms,
    filters,
    idle,
    groups: emptyGroups(),
    items: [],
    total: 0,
    truncated: false,
  };
}
