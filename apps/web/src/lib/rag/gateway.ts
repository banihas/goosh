import { getSupabaseConfig, type SupabaseRuntimeConfig } from '../sync/config';
import { getSupabaseClient } from '../sync/gateway';
import type { RagChunkDraft } from './chunk';
import type {
  RagAnchor,
  RagAskAnswer,
  RagBookSearchResponse,
  RagCitation,
  RagIngestResult,
  RagSearchResult,
  RagUsage,
} from './types';

export type { RagAskAnswer, RagBookSearchResponse, RagIngestResult, RagSearchResult, RagUsage };

export class RagException extends Error {
  readonly code: string;
  readonly status: number;
  readonly usage: RagUsage | null;

  constructor(
    message: string,
    code: string,
    status = 0,
    usage: RagUsage | null = null,
  ) {
    super(message);
    this.name = 'RagException';
    this.code = code;
    this.status = status;
    this.usage = usage;
  }
}

export function ragErrorMessage(error: unknown): string {
  if (error instanceof RagException) {
    switch (error.code) {
      case 'ask_required':
        return 'Goosh Ask is not active for this account. See Account & Billing to upgrade.';
      case 'quota_exceeded':
        return 'You have used all of this month’s Ask questions. The quota resets on the first of next month.';
      case 'rate_limited':
        return 'Too many Ask requests. Wait a moment and try again.';
      case 'provider_not_configured':
        return 'The Ask AI provider is not configured on this backend yet.';
      case 'provider_error':
      case 'provider_timeout':
        return 'The AI provider did not respond. Try again in a moment.';
      case 'unauthorized':
        return 'Sign in under Sync & Account to use Goosh Ask.';
      case 'not_configured':
        return 'Goosh Ask is not configured in this build.';
      case 'payload_too_large':
      case 'chunk_too_large':
      case 'too_many_chunks':
      case 'invalid_total_chunks':
        return 'This book is too large to index in one request.';
      case 'invalid_query':
        return 'Enter a search query (up to 500 characters).';
      case 'invalid_question':
        return 'Enter a question (up to 2,000 characters).';
      case 'consent_required':
        return 'Confirm consent before indexing this book.';
      default:
        return 'Ask request failed. Check your connection and try again.';
    }
  }
  return 'Ask request failed. Check your connection and try again.';
}

export interface RagIngestRequest {
  bookId: string;
  bookHash: string;
  title: string;
  contentHash: string;
  chunks: RagChunkDraft[];
  totalChunks: number;
  reset: boolean;
  final: boolean;
}

export interface RagSearchRequest {
  query: string;
  bookIds?: string[];
  limit?: number;
}

export interface RagAskRequest {
  question: string;
  bookIds?: string[];
}

export interface RagGateway {
  ingestBook(request: RagIngestRequest): Promise<RagIngestResult>;
  deleteBookIndex(bookId: string): Promise<void>;
  search(request: RagSearchRequest): Promise<RagBookSearchResponse>;
  ask(request: RagAskRequest): Promise<RagAskAnswer>;
  getUsage(): Promise<RagUsage | null>;
}

export interface RagGatewayDeps {
  fetchImpl?: typeof fetch;
  getSessionToken?: () => Promise<string | null>;
  getConfig?: () => SupabaseRuntimeConfig;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asBool(value: unknown): boolean {
  return value === true;
}

export function parseRagUsage(raw: unknown): RagUsage | null {
  const record = asRecord(raw);
  if (!record) return null;
  const used = asNullableNumber(record.used);
  const limit = asNullableNumber(record.limit);
  const remaining = asNullableNumber(record.remaining);
  const periodStart = asString(record.periodStart);
  if (used === null || limit === null || remaining === null || !periodStart) {
    return null;
  }
  return { used, limit, remaining, periodStart };
}

function parseAnchor(raw: unknown, fallback: RagAnchor): RagAnchor {
  const record = asRecord(raw);
  if (!record) return fallback;
  return {
    bookId: asString(record.bookId, fallback.bookId),
    chapterId: asNullableString(record.chapterId),
    paragraphId: asNullableString(record.paragraphId),
    page: asNullableNumber(record.page),
  };
}

function parseSearchResult(raw: unknown): RagSearchResult | null {
  const record = asRecord(raw);
  if (!record) return null;
  const bookId = asString(record.bookId);
  if (!bookId) return null;
  const anchorFallback: RagAnchor = {
    bookId,
    chapterId: asNullableString(record.chapterId),
    paragraphId: asNullableString(record.paragraphId),
    page: asNullableNumber(record.pageStart),
  };
  return {
    chunkId: asString(record.chunkId),
    bookId,
    bookHash: asString(record.bookHash),
    title: asString(record.title, 'Untitled'),
    chapterId: asNullableString(record.chapterId),
    chapterTitle: asNullableString(record.chapterTitle),
    paragraphId: asNullableString(record.paragraphId),
    pageStart: asNullableNumber(record.pageStart),
    pageEnd: asNullableNumber(record.pageEnd),
    section: asNullableString(record.section),
    snippet: asString(record.snippet),
    score: asNumber(record.score),
    vectorScore: asNumber(record.vectorScore),
    keywordScore: asNumber(record.keywordScore),
    anchor: parseAnchor(record.anchor, anchorFallback),
    url: asString(record.url, `/reader/${encodeURIComponent(bookId)}`),
  };
}

function parseCitation(raw: unknown): RagCitation | null {
  const record = asRecord(raw);
  if (!record) return null;
  const bookId = asString(record.bookId);
  const number = asNumber(record.number);
  if (!bookId || number <= 0) return null;
  const anchorFallback: RagAnchor = {
    bookId,
    chapterId: asNullableString(record.chapterId),
    paragraphId: asNullableString(record.paragraphId),
    page: asNullableNumber(record.page),
  };
  return {
    number,
    label: asString(record.label, asString(record.title, 'Source')),
    bookId,
    bookHash: asString(record.bookHash),
    title: asString(record.title, 'Untitled'),
    chapterId: asNullableString(record.chapterId),
    chapterTitle: asNullableString(record.chapterTitle),
    paragraphId: asNullableString(record.paragraphId),
    page: asNullableNumber(record.page),
    section: asNullableString(record.section),
    anchor: parseAnchor(record.anchor, anchorFallback),
    url: asString(record.url, `/reader/${encodeURIComponent(bookId)}`),
  };
}

export class SupabaseRagGateway implements RagGateway {
  private readonly deps: RagGatewayDeps;

  constructor(deps: RagGatewayDeps = {}) {
    this.deps = deps;
  }

  private config(): SupabaseRuntimeConfig {
    return (this.deps.getConfig ?? getSupabaseConfig)();
  }

  private async sessionToken(): Promise<string | null> {
    if (this.deps.getSessionToken) return this.deps.getSessionToken();
    const client = getSupabaseClient();
    if (!client) return null;
    try {
      const { data } = await client.auth.getSession();
      return data.session?.access_token ?? null;
    } catch {
      return null;
    }
  }

  private async invoke(name: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const config = this.config();
    if (!config.configured) {
      throw new RagException('Goosh Ask is not configured in this build.', 'not_configured');
    }
    const token = await this.sessionToken();
    if (!token) {
      throw new RagException('Sign in under Sync & Account to use Goosh Ask.', 'unauthorized', 401);
    }
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${config.url}/functions/v1/${name}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          apikey: config.anonKey,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new RagException(
        'Ask request failed. Check your connection and try again.',
        'network_error',
      );
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = asRecord(await response.json());
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const code = asString(parsed?.error, 'request_failed');
      const usage = parseRagUsage(parsed?.usage);
      throw new RagException(ragErrorMessage(new RagException('', code)), code, response.status, usage);
    }
    if (!parsed) {
      throw new RagException('The Ask service returned an invalid response.', 'invalid_response', 502);
    }
    return parsed;
  }

  async ingestBook(request: RagIngestRequest): Promise<RagIngestResult> {
    const data = await this.invoke('rag-ingest', {
      action: 'index',
      consent: true,
      bookId: request.bookId,
      bookHash: request.bookHash,
      title: request.title,
      contentHash: request.contentHash,
      chunks: request.chunks,
      totalChunks: request.totalChunks,
      reset: request.reset,
      final: request.final,
    });
    const status = asString(data.status);
    if (status !== 'indexed' && status !== 'indexing' && status !== 'deleted') {
      throw new RagException('The Ask service returned an invalid ingest response.', 'invalid_response', 502);
    }
    return {
      status,
      bookId: asString(data.bookId, request.bookId),
      chunkCount: asNumber(data.chunkCount, request.totalChunks),
      embeddedChunks: asNumber(data.embeddedChunks),
      skipped: asBool(data.skipped),
      indexedAt: asNullableNumber(data.indexedAt === null ? null : Date.parse(asString(data.indexedAt))),
    };
  }

  async deleteBookIndex(bookId: string): Promise<void> {
    await this.invoke('rag-ingest', { action: 'delete', bookId });
  }

  async search(request: RagSearchRequest): Promise<RagBookSearchResponse> {
    const data = await this.invoke('rag-query', {
      query: request.query,
      ...(request.bookIds && request.bookIds.length > 0 ? { bookIds: request.bookIds } : {}),
      ...(request.limit ? { limit: request.limit } : {}),
    });
    const rawResults = Array.isArray(data.results) ? data.results : [];
    const results = rawResults
      .map(parseSearchResult)
      .filter((result): result is RagSearchResult => result !== null);
    return {
      query: asString(data.query, request.query),
      results,
      usage: parseRagUsage(data.usage),
    };
  }

  async ask(request: RagAskRequest): Promise<RagAskAnswer> {
    const data = await this.invoke('rag-ask', {
      question: request.question,
      ...(request.bookIds && request.bookIds.length > 0 ? { bookIds: request.bookIds } : {}),
    });
    const rawCitations = Array.isArray(data.citations) ? data.citations : [];
    const citations = rawCitations
      .map(parseCitation)
      .filter((citation): citation is RagCitation => citation !== null);
    return {
      answer: asString(data.answer),
      grounded: asBool(data.grounded),
      refusal: asBool(data.refusal),
      ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
      citations,
      usage: parseRagUsage(data.usage),
    };
  }

  async getUsage(): Promise<RagUsage | null> {
    const data = await this.invoke('rag-query', { usageOnly: true });
    return parseRagUsage(data.usage);
  }
}

export function createRagGateway(deps: RagGatewayDeps = {}): RagGateway {
  return new SupabaseRagGateway(deps);
}
