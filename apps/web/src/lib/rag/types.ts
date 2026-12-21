export interface RagUsage {
  used: number;
  limit: number;
  remaining: number;
  periodStart: string;
}

export interface RagAnchor {
  bookId: string;
  chapterId: string | null;
  paragraphId: string | null;
  page: number | null;
}

export interface RagSearchResult {
  chunkId: string;
  bookId: string;
  bookHash: string;
  title: string;
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  snippet: string;
  score: number;
  vectorScore: number;
  keywordScore: number;
  anchor: RagAnchor;
  url: string;
}

export interface RagCitation {
  number: number;
  label: string;
  bookId: string;
  bookHash: string;
  title: string;
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  page: number | null;
  section: string | null;
  anchor: RagAnchor;
  url: string;
}

export interface RagAskAnswer {
  answer: string;
  grounded: boolean;
  refusal: boolean;
  reason?: string;
  citations: RagCitation[];
  usage: RagUsage | null;
}

export interface RagBookSearchResponse {
  query: string;
  results: RagSearchResult[];
  usage: RagUsage | null;
}

export interface RagIngestResult {
  status: 'indexed' | 'indexing' | 'deleted';
  bookId: string;
  chunkCount: number;
  embeddedChunks: number;
  skipped: boolean;
  indexedAt: number | null;
}

export interface RagBookIndexState {
  status: 'queued' | 'indexing' | 'indexed' | 'error';
  chunkCount?: number;
  indexedAt?: number | null;
  error?: string | null;
}
