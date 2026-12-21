// Server-side handlers for Goosh Ask (RAG): ingest/delete, hybrid search,
// and grounded question answering with citations and quota enforcement.
// Edge function entrypoints are thin wrappers; the Vitest mock suite exercises
// these handlers with a fake fetch so no production keys are needed.

import { isEntitlementActive } from './paddle.ts';
import {
  authenticateRequest,
  fetchEntitlementByUserId,
  serviceHeaders,
} from './supabase_rest.ts';
import {
  NO_ANSWER_MESSAGE,
  RagProviderError,
  buildAskMessages,
  buildCitation,
  buildContextChunks,
  buildSnippet,
  chatConfigured,
  createChatCompletion,
  createEmbeddings,
  embeddingConfigured,
  estimateTokens,
  parseCitationNumbers,
  parseRagConfig,
  periodStartUtc,
  readerDeepLink,
  sha256Hex,
  splitTextChunks,
  type ContextChunk,
  type RagCitation,
  type RagConfig,
  type RetrievedChunk,
} from './rag.ts';

export { parseRagConfig };

export interface HttpResult {
  status: number;
  body: Record<string, unknown>;
}

export interface RagHandlerInput {
  authorization: string | null;
  bodyText: string;
  config: RagConfig;
  nowMs?: number;
  fetchImpl?: typeof fetch;
}

interface UsageView {
  used: number;
  limit: number;
  remaining: number;
  periodStart: string;
}

class RagRestError extends Error {}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(record: Record<string, unknown> | null, key: string): string {
  if (!record) return '';
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

function readNumber(record: Record<string, unknown> | null, key: string): number | null {
  if (!record) return null;
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readBool(record: Record<string, unknown> | null, key: string): boolean {
  return Boolean(record && record[key] === true);
}

function jsonBody(bodyText: string): Record<string, unknown> | null {
  if (!bodyText.trim()) return null;
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    return asRecord(parsed);
  } catch {
    return null;
  }
}

function truncateText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function optionalInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.floor(value);
  return rounded >= 0 ? rounded : null;
}

function boundedPositiveInt(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.floor(value);
}

async function readResponseJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T | null;
  } catch {
    return null;
  }
}

async function restGet<T>(
  config: RagConfig,
  path: string,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(`${config.supabaseUrl}/rest/v1/${path}`, {
    method: 'GET',
    headers: serviceHeaders(config),
  });
  if (!response.ok) throw new RagRestError(`rest_get_${response.status}`);
  const data = await readResponseJson<T>(response);
  if (data === null) throw new RagRestError('rest_get_body');
  return data;
}

async function restWrite(
  config: RagConfig,
  method: 'POST' | 'DELETE',
  path: string,
  body: unknown,
  prefer: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const response = await fetchImpl(`${config.supabaseUrl}/rest/v1/${path}`, {
    method,
    headers: serviceHeaders(config, { Prefer: prefer }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new RagRestError(`rest_${method.toLowerCase()}_${response.status}`);
}

async function rpcCall<T>(
  config: RagConfig,
  name: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(`${config.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: serviceHeaders(config),
    body: JSON.stringify(args),
  });
  if (!response.ok) throw new RagRestError(`rpc_${name}_${response.status}`);
  const data = await readResponseJson<T>(response);
  if (data === null) throw new RagRestError(`rpc_${name}_body`);
  return data;
}

async function fetchHostedMode(
  config: RagConfig,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const rows = await restGet<unknown[]>(
    config,
    'billing_settings?id=eq.true&select=hosted_mode&limit=1',
    fetchImpl,
  );
  if (!Array.isArray(rows) || rows.length === 0) return false;
  return readBool(asRecord(rows[0]), 'hosted_mode');
}

async function fetchUsageRow(
  config: RagConfig,
  userId: string,
  periodStart: string,
  fetchImpl: typeof fetch,
): Promise<{ questions: number; ingestions: number }> {
  const rows = await restGet<unknown[]>(
    config,
    `rag_usage?user_id=eq.${encodeURIComponent(userId)}&period_start=eq.${encodeURIComponent(periodStart)}&select=questions_count,ingestions_count&limit=1`,
    fetchImpl,
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    return { questions: 0, ingestions: 0 };
  }
  const row = asRecord(rows[0]);
  return {
    questions: Math.max(0, readNumber(row, 'questions_count') ?? 0),
    ingestions: Math.max(0, readNumber(row, 'ingestions_count') ?? 0),
  };
}

export function usageView(used: number, limit: number, periodStart: string): UsageView {
  const safeUsed = Math.max(0, used);
  const safeLimit = Math.max(0, limit);
  return {
    used: safeUsed,
    limit: safeLimit,
    remaining: Math.max(safeLimit - safeUsed, 0),
    periodStart,
  };
}

interface GateSuccess {
  userId: string;
  hosted: boolean;
}

async function requireAskAccess(
  input: RagHandlerInput,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; gate: GateSuccess } | { ok: false; response: HttpResult }> {
  const { config, nowMs = Date.now() } = input;
  const user = await authenticateRequest(input.authorization, config, fetchImpl);
  if (!user) {
    return { ok: false, response: { status: 401, body: { error: 'unauthorized' } } };
  }
  let hosted: boolean;
  try {
    hosted = await fetchHostedMode(config, fetchImpl);
  } catch {
    return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
  }
  if (hosted) {
    let entitlement;
    try {
      entitlement = await fetchEntitlementByUserId(config, user.id, fetchImpl);
    } catch {
      return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
    }
    if (
      !entitlement ||
      entitlement.tier !== 'ask' ||
      !isEntitlementActive(entitlement, nowMs)
    ) {
      return {
        ok: false,
        response: {
          status: 403,
          body: {
            error: 'ask_required',
            message: 'Goosh Ask is not active for this account.',
          },
        },
      };
    }
  } else if (!config.allowSelfHosted) {
    return {
      ok: false,
      response: {
        status: 403,
        body: {
          error: 'ask_required',
          message: 'Goosh Ask is not enabled for this deployment.',
        },
      },
    };
  }
  return { ok: true, gate: { userId: user.id, hosted } };
}

async function enforceRateLimit(
  config: RagConfig,
  userId: string,
  action: 'ingest' | 'query' | 'ask',
  limit: number,
  windowSeconds: number,
  nowMs: number,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const allowed = await rpcCall<unknown>(
    config,
    'rag_check_rate',
    {
      p_user_id: userId,
      p_action: action,
      p_window_seconds: windowSeconds,
      p_limit: limit,
      p_now: new Date(nowMs).toISOString(),
    },
    fetchImpl,
  );
  return allowed === true;
}

function providerErrorResult(error: unknown): HttpResult | null {
  if (error instanceof RagProviderError) {
    return { status: error.status, body: { error: error.code } };
  }
  return null;
}

function payloadTooLarge(input: RagHandlerInput): boolean {
  return input.bodyText.length > input.config.maxBodyBytes;
}

function validateBookId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value.length === 0 || value.length > 200) return null;
  return value;
}

interface NormalizedChunk {
  chunkIndex: number;
  content: string;
  contentHash: string;
  tokenCount: number;
  pageStart: number | null;
  pageEnd: number | null;
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  section: string | null;
  anchor: Record<string, unknown>;
}

async function normalizeChunks(
  config: RagConfig,
  rawChunks: unknown[],
  defaultAnchor: { title: string },
): Promise<{ ok: true; chunks: NormalizedChunk[] } | { ok: false; error: string }> {
  if (rawChunks.length === 0) return { ok: false, error: 'invalid_chunks' };
  if (rawChunks.length > config.maxIngestChunks) {
    return { ok: false, error: 'too_many_chunks' };
  }
  const chunks: NormalizedChunk[] = [];
  const seenHashes = new Set<string>();
  for (let i = 0; i < rawChunks.length; i += 1) {
    const record = asRecord(rawChunks[i]);
    if (!record) return { ok: false, error: 'invalid_chunks' };
    const rawContent =
      typeof record.content === 'string'
        ? record.content
        : typeof record.text === 'string'
          ? record.text
          : '';
    const content = rawContent.trim();
    if (content.length === 0) return { ok: false, error: 'invalid_chunks' };
    if (content.length > config.maxChunkChars) {
      return { ok: false, error: 'chunk_too_large' };
    }
    const providedHash = truncateText(record.contentHash, 128);
    const contentHash = providedHash || (await sha256Hex(content));
    if (seenHashes.has(contentHash)) continue;
    seenHashes.add(contentHash);
    const pageStart = optionalInt(record.pageStart) ?? optionalInt(record.page);
    const pageEnd = optionalInt(record.pageEnd) ?? pageStart;
    const chapterId = truncateText(record.chapterId, 200) || null;
    const chapterTitle = truncateText(record.chapterTitle, 500) || null;
    const paragraphId = truncateText(record.paragraphId, 200) || null;
    const section = truncateText(record.section, 500) || chapterTitle || defaultAnchor.title || null;
    const chunkIndex = optionalInt(record.chunkIndex) ?? i;
    const tokenCount =
      optionalInt(record.tokenCount) ?? estimateTokens(content);
    chunks.push({
      chunkIndex,
      content,
      contentHash,
      tokenCount,
      pageStart,
      pageEnd,
      chapterId,
      chapterTitle,
      paragraphId,
      section,
      anchor: {
        page: pageStart,
        chapterId,
        paragraphId,
      },
    });
  }
  if (chunks.length === 0) return { ok: false, error: 'invalid_chunks' };
  return { ok: true, chunks };
}

async function chunksFromText(
  config: RagConfig,
  text: string,
  title: string,
): Promise<{ ok: true; chunks: NormalizedChunk[] } | { ok: false; error: string }> {
  const pieces = splitTextChunks(text, Math.min(1200, config.maxChunkChars));
  if (pieces.length === 0) return { ok: false, error: 'invalid_chunks' };
  if (pieces.length > config.maxIngestChunks) return { ok: false, error: 'too_many_chunks' };
  const section = title || 'Book';
  const chunks: NormalizedChunk[] = [];
  for (let i = 0; i < pieces.length; i += 1) {
    const content = pieces[i];
    chunks.push({
      chunkIndex: i,
      content,
      contentHash: await sha256Hex(content),
      tokenCount: estimateTokens(content),
      pageStart: 1,
      pageEnd: 1,
      chapterId: 'text',
      chapterTitle: section,
      paragraphId: `chunk-${i}`,
      section,
      anchor: { page: 1, chapterId: 'text', paragraphId: `chunk-${i}` },
    });
  }
  return { ok: true, chunks };
}

function serializeVector(vector: number[]): string {
  return JSON.stringify(vector);
}

// ---------------------------------------------------------------------------
// rag-ingest
// ---------------------------------------------------------------------------

export async function handleRagIngest(input: RagHandlerInput): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  const { config } = input;

  const gated = await requireAskAccess(input, fetchImpl);
  if (!gated.ok) return gated.response;
  const userId = gated.gate.userId;

  if (payloadTooLarge(input)) {
    return { status: 413, body: { error: 'payload_too_large' } };
  }
  const payload = jsonBody(input.bodyText);
  if (!payload) return { status: 400, body: { error: 'invalid_payload' } };

  const action = payload.action === undefined ? 'index' : payload.action;
  if (action !== 'index' && action !== 'delete') {
    return { status: 400, body: { error: 'invalid_action' } };
  }
  const bookId = validateBookId(payload.bookId);
  if (!bookId) return { status: 400, body: { error: 'invalid_book_id' } };
  if (action === 'index' && payload.consent !== true) {
    return { status: 400, body: { error: 'consent_required' } };
  }

  const nowIso = new Date(nowMs).toISOString();

  try {
    const allowed = await enforceRateLimit(
      config,
      userId,
      'ingest',
      config.ingestRateLimit,
      config.ingestRateWindowSeconds,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return { status: 429, body: { error: 'rate_limited' } };

    if (action === 'delete') {
      await restWrite(
        config,
        'DELETE',
        `rag_chunks?user_id=eq.${encodeURIComponent(userId)}&book_id=eq.${encodeURIComponent(bookId)}`,
        undefined,
        'return=minimal',
        fetchImpl,
      );
      await restWrite(
        config,
        'DELETE',
        `rag_documents?user_id=eq.${encodeURIComponent(userId)}&book_id=eq.${encodeURIComponent(bookId)}`,
        undefined,
        'return=minimal',
        fetchImpl,
      );
      return { status: 200, body: { ok: true, status: 'deleted', bookId } };
    }

    const bookHash = truncateText(payload.bookHash, 200) || bookId;
    const title = truncateText(payload.title, 500);

    let normalized: { ok: true; chunks: NormalizedChunk[] } | { ok: false; error: string };
    if (Array.isArray(payload.chunks)) {
      normalized = await normalizeChunks(config, payload.chunks, { title: title || bookId });
    } else if (typeof payload.text === 'string' && payload.text.trim()) {
      normalized = await chunksFromText(config, payload.text, title || bookId);
    } else {
      return { status: 400, body: { error: 'missing_chunks' } };
    }
    if (!normalized.ok) return { status: 400, body: { error: normalized.error } };
    const chunks = normalized.chunks;

    const totalChunks = boundedPositiveInt(payload.totalChunks, chunks.length);
    if (totalChunks < chunks.length || totalChunks > config.maxIngestChunks) {
      return { status: 400, body: { error: 'invalid_total_chunks' } };
    }
    const final = payload.final !== false;
    const reset = payload.reset === true;
    const overallHash =
      truncateText(payload.contentHash, 128) ||
      (await sha256Hex(
        `${bookHash}|${title}|${chunks
          .map((chunk) => `${chunk.chunkIndex}:${chunk.contentHash}`)
          .join('|')}`,
      ));

    const existingDocs = await restGet<unknown[]>(
      config,
      `rag_documents?user_id=eq.${encodeURIComponent(userId)}&book_id=eq.${encodeURIComponent(bookId)}&select=*&limit=1`,
      fetchImpl,
    );
    const existingDoc = Array.isArray(existingDocs) && existingDocs.length > 0
      ? asRecord(existingDocs[0])
      : null;

    if (
      existingDoc &&
      readBool(existingDoc, 'enabled') &&
      readString(existingDoc, 'status') === 'indexed' &&
      readString(existingDoc, 'content_hash') === overallHash &&
      readString(existingDoc, 'book_hash') === bookHash &&
      readNumber(existingDoc, 'chunk_count') === totalChunks
    ) {
      return {
        status: 200,
        body: {
          ok: true,
          status: 'indexed',
          bookId,
          chunkCount: totalChunks,
          embeddedChunks: 0,
          skipped: true,
          indexedAt: readString(existingDoc, 'last_indexed_at') || nowIso,
        },
      };
    }

    let existingHashes = new Set<string>();
    if (!reset) {
      const rows = await restGet<unknown[]>(
        config,
        `rag_chunks?user_id=eq.${encodeURIComponent(userId)}&book_id=eq.${encodeURIComponent(bookId)}&select=content_hash`,
        fetchImpl,
      );
      if (Array.isArray(rows)) {
        existingHashes = new Set(
          rows
            .map((row) => readString(asRecord(row), 'content_hash'))
            .filter(Boolean),
        );
      }
    }

    const toEmbed = chunks.filter((chunk) => !existingHashes.has(chunk.contentHash));
    const vectors = new Map<string, string>();
    if (toEmbed.length > 0) {
      if (!embeddingConfigured(config)) {
        return { status: 503, body: { error: 'provider_not_configured' } };
      }
      try {
        for (let start = 0; start < toEmbed.length; start += config.embeddingBatchSize) {
          const batch = toEmbed.slice(start, start + config.embeddingBatchSize);
          const embeddings = await createEmbeddings(
            config,
            batch.map((chunk) => chunk.content),
            fetchImpl,
          );
          for (let i = 0; i < batch.length; i += 1) {
            vectors.set(batch[i].contentHash, serializeVector(embeddings[i]));
          }
        }
      } catch (error) {
        const result = providerErrorResult(error);
        if (result) return result;
        return { status: 502, body: { error: 'provider_error' } };
      }
    }

    // The composite FK requires the parent rag_documents row to exist before
    // any rag_chunks insert/upsert. Upsert it as indexing first, then finalize
    // after chunks are written.
    const documentBase = {
      user_id: userId,
      book_id: bookId,
      book_hash: bookHash,
      title: title || bookId,
      content_hash: overallHash,
      enabled: true,
      error: null,
      consented_at: readString(existingDoc, 'consented_at') || nowIso,
    };
    await restWrite(
      config,
      'POST',
      'rag_documents?on_conflict=user_id,book_id',
      {
        ...documentBase,
        chunk_count: existingDoc ? readNumber(existingDoc, 'chunk_count') ?? 0 : 0,
        status: 'indexing',
        last_indexed_at: readString(existingDoc, 'last_indexed_at') || null,
      },
      'resolution=merge-duplicates,return=minimal',
      fetchImpl,
    );

    if (reset) {
      await restWrite(
        config,
        'DELETE',
        `rag_chunks?user_id=eq.${encodeURIComponent(userId)}&book_id=eq.${encodeURIComponent(bookId)}`,
        undefined,
        'return=minimal',
        fetchImpl,
      );
    }

    const rows = chunks.map((chunk) => {
      const vector = vectors.get(chunk.contentHash);
      return {
        user_id: userId,
        book_id: bookId,
        chunk_index: chunk.chunkIndex,
        content_hash: chunk.contentHash,
        content: chunk.content,
        token_count: chunk.tokenCount,
        ...(vector ? { embedding: vector } : {}),
        page_start: chunk.pageStart,
        page_end: chunk.pageEnd,
        chapter_id: chunk.chapterId,
        chapter_title: chunk.chapterTitle,
        paragraph_id: chunk.paragraphId,
        section: chunk.section,
        anchor: chunk.anchor,
      };
    });
    for (let start = 0; start < rows.length; start += 100) {
      const batch = rows.slice(start, start + 100);
      await restWrite(
        config,
        'POST',
        'rag_chunks?on_conflict=user_id,book_id,content_hash',
        batch,
        'resolution=merge-duplicates,return=minimal',
        fetchImpl,
      );
    }

    await restWrite(
      config,
      'POST',
      'rag_documents?on_conflict=user_id,book_id',
      {
        ...documentBase,
        chunk_count: final ? totalChunks : chunks.length,
        status: final ? 'indexed' : 'indexing',
        last_indexed_at: final ? nowIso : readString(existingDoc, 'last_indexed_at') || null,
      },
      'resolution=merge-duplicates,return=minimal',
      fetchImpl,
    );

    await rpcCall<unknown>(
      config,
      'rag_note_ingestion',
      { p_user_id: userId, p_period_start: periodStartUtc(nowMs) },
      fetchImpl,
    );

    return {
      status: 200,
      body: {
        ok: true,
        status: final ? 'indexed' : 'indexing',
        bookId,
        chunkCount: totalChunks,
        embeddedChunks: toEmbed.length,
        skipped: false,
        indexedAt: final ? nowIso : null,
      },
    };
  } catch (error) {
    if (error instanceof RagRestError) {
      return { status: 500, body: { error: 'storage_error' } };
    }
    return { status: 500, body: { error: 'storage_error' } };
  }
}

// ---------------------------------------------------------------------------
// rag-query (hybrid library search)
// ---------------------------------------------------------------------------

interface SearchRow {
  chunk_id?: unknown;
  book_id?: unknown;
  book_hash?: unknown;
  book_title?: unknown;
  chapter_id?: unknown;
  chapter_title?: unknown;
  paragraph_id?: unknown;
  page_start?: unknown;
  page_end?: unknown;
  section?: unknown;
  content?: unknown;
  content_hash?: unknown;
  token_count?: unknown;
  anchor?: unknown;
  vector_score?: unknown;
  keyword_score?: unknown;
  score?: unknown;
}

function chunkFromRow(row: SearchRow): RetrievedChunk {
  const record = asRecord(row);
  return {
    chunkId: readString(record, 'chunk_id'),
    bookId: readString(record, 'book_id'),
    bookHash: readString(record, 'book_hash'),
    title: readString(record, 'book_title') || 'Untitled',
    chapterId: readString(record, 'chapter_id') || null,
    chapterTitle: readString(record, 'chapter_title') || null,
    paragraphId: readString(record, 'paragraph_id') || null,
    pageStart: readNumber(record, 'page_start'),
    pageEnd: readNumber(record, 'page_end'),
    section: readString(record, 'section') || null,
    content: readString(record, 'content'),
    score: readNumber(record, 'score') ?? 0,
  };
}

function validateBookIds(raw: unknown): { ok: true; bookIds: string[] | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, bookIds: null };
  if (!Array.isArray(raw)) return { ok: false };
  if (raw.length > 100) return { ok: false };
  const bookIds: string[] = [];
  for (const entry of raw) {
    const id = validateBookId(entry);
    if (!id) return { ok: false };
    if (!bookIds.includes(id)) bookIds.push(id);
  }
  return { ok: true, bookIds };
}

export async function handleRagQuery(input: RagHandlerInput): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  const { config } = input;

  const gated = await requireAskAccess(input, fetchImpl);
  if (!gated.ok) return gated.response;
  const userId = gated.gate.userId;

  if (payloadTooLarge(input)) {
    return { status: 413, body: { error: 'payload_too_large' } };
  }
  const payload = jsonBody(input.bodyText);
  if (!payload) return { status: 400, body: { error: 'invalid_payload' } };

  if (payload.usageOnly === true) {
    try {
      const periodStart = periodStartUtc(nowMs);
      const usageRow = await fetchUsageRow(config, userId, periodStart, fetchImpl);
      return {
        status: 200,
        body: {
          ok: true,
          usage: usageView(usageRow.questions, config.monthlyQuestionQuota, periodStart),
        },
      };
    } catch {
      return { status: 500, body: { error: 'storage_error' } };
    }
  }

  const query = typeof payload.query === 'string' ? payload.query.trim() : '';
  if (query.length === 0 || query.length > config.maxQueryChars) {
    return { status: 400, body: { error: 'invalid_query' } };
  }
  const bookIdCheck = validateBookIds(payload.bookIds);
  if (!bookIdCheck.ok) return { status: 400, body: { error: 'invalid_book_ids' } };
  const limit = Math.min(Math.max(boundedPositiveInt(payload.limit, 8), 1), 20);

  try {
    const allowed = await enforceRateLimit(
      config,
      userId,
      'query',
      config.queryRateLimit,
      config.queryRateWindowSeconds,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return { status: 429, body: { error: 'rate_limited' } };

    let vector: number[] | null = null;
    if (embeddingConfigured(config)) {
      try {
        const embeddings = await createEmbeddings(config, [query], fetchImpl);
        vector = embeddings[0] ?? null;
      } catch (error) {
        const result = providerErrorResult(error);
        if (result) return result;
        return { status: 502, body: { error: 'provider_error' } };
      }
    }

    const rows = await rpcCall<unknown[]>(
      config,
      'rag_search_chunks',
      {
        p_query_embedding: vector ? serializeVector(vector) : null,
        p_query_text: query,
        p_user_id: userId,
        p_book_ids: bookIdCheck.bookIds,
        p_limit: limit,
      },
      fetchImpl,
    );
    const results = (Array.isArray(rows) ? rows : [])
      .map((row) => asRecord(row))
      .filter((row): row is Record<string, unknown> => row !== null)
      .map((row) => {
        const chunk = chunkFromRow(row);
        const anchor = {
          bookId: chunk.bookId,
          chapterId: chunk.chapterId ?? null,
          paragraphId: chunk.paragraphId ?? null,
          page: chunk.pageStart ?? null,
        };
        const record = asRecord(row);
        return {
          chunkId: chunk.chunkId ?? '',
          bookId: chunk.bookId,
          bookHash: chunk.bookHash ?? '',
          title: chunk.title,
          chapterId: chunk.chapterId ?? null,
          chapterTitle: chunk.chapterTitle ?? null,
          paragraphId: chunk.paragraphId ?? null,
          pageStart: chunk.pageStart ?? null,
          pageEnd: chunk.pageEnd ?? null,
          section: chunk.section ?? null,
          snippet: buildSnippet(chunk.content, query),
          score: Number(readNumber(record, 'score') ?? chunk.score ?? 0),
          vectorScore: Number(readNumber(record, 'vector_score') ?? 0),
          keywordScore: Number(readNumber(record, 'keyword_score') ?? 0),
          anchor,
          url: readerDeepLink(anchor),
        };
      });

    const periodStart = periodStartUtc(nowMs);
    const usageRow = await fetchUsageRow(config, userId, periodStart, fetchImpl);
    const usage = usageView(
      usageRow.questions,
      config.monthlyQuestionQuota,
      periodStart,
    );

    return { status: 200, body: { ok: true, query, results, usage } };
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }
}

// ---------------------------------------------------------------------------
// rag-ask (grounded answer + citations + quota)
// ---------------------------------------------------------------------------

function citationsFromNumbers(
  numbers: number[],
  context: ContextChunk[],
): RagCitation[] {
  const citations: RagCitation[] = [];
  for (const number of numbers) {
    const chunk = context[number - 1];
    if (chunk) citations.push(buildCitation(number, chunk));
  }
  return citations;
}

export async function handleRagAsk(input: RagHandlerInput): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  const { config } = input;

  const gated = await requireAskAccess(input, fetchImpl);
  if (!gated.ok) return gated.response;
  const userId = gated.gate.userId;

  if (payloadTooLarge(input)) {
    return { status: 413, body: { error: 'payload_too_large' } };
  }
  const payload = jsonBody(input.bodyText);
  if (!payload) return { status: 400, body: { error: 'invalid_payload' } };

  const question = typeof payload.question === 'string' ? payload.question.trim() : '';
  if (question.length === 0 || question.length > config.maxQuestionChars) {
    return { status: 400, body: { error: 'invalid_question' } };
  }
  const bookIdCheck = validateBookIds(payload.bookIds);
  if (!bookIdCheck.ok) return { status: 400, body: { error: 'invalid_book_ids' } };

  const periodStart = periodStartUtc(nowMs);
  try {
    const allowed = await enforceRateLimit(
      config,
      userId,
      'ask',
      config.askRateLimit,
      config.askRateWindowSeconds,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return { status: 429, body: { error: 'rate_limited' } };

    const usageRow = await fetchUsageRow(config, userId, periodStart, fetchImpl);
    const beforeUsage = usageView(
      usageRow.questions,
      config.monthlyQuestionQuota,
      periodStart,
    );
    if (beforeUsage.remaining <= 0) {
      return {
        status: 429,
        body: { error: 'quota_exceeded', usage: beforeUsage },
      };
    }

    if (!embeddingConfigured(config) || !chatConfigured(config)) {
      return { status: 503, body: { error: 'provider_not_configured' } };
    }

    let queryVector: number[];
    try {
      const embeddings = await createEmbeddings(config, [question], fetchImpl);
      queryVector = embeddings[0];
    } catch (error) {
      const result = providerErrorResult(error);
      if (result) return result;
      return { status: 502, body: { error: 'provider_error' } };
    }

    const rows = await rpcCall<unknown[]>(
      config,
      'rag_search_chunks',
      {
        p_query_embedding: serializeVector(queryVector),
        p_query_text: question,
        p_user_id: userId,
        p_book_ids: bookIdCheck.bookIds,
        p_limit: config.retrievalLimit,
      },
      fetchImpl,
    );
    const retrieved = (Array.isArray(rows) ? rows : [])
      .map((row) => asRecord(row))
      .filter((row): row is Record<string, unknown> => row !== null)
      .map((row) => {
        const chunk = chunkFromRow(row);
        const record = asRecord(row);
        return { ...chunk, score: readNumber(record, 'score') ?? chunk.score ?? 0 };
      });
    const context = buildContextChunks(retrieved, config.maxContextTokens);
    if (context.length === 0) {
      return {
        status: 200,
        body: {
          ok: true,
          answer: NO_ANSWER_MESSAGE,
          grounded: false,
          refusal: true,
          reason: 'no_context',
          citations: [],
          usage: beforeUsage,
        },
      };
    }

    let answer: string;
    try {
      answer = await createChatCompletion(
        config,
        buildAskMessages(question, context),
        fetchImpl,
      );
    } catch (error) {
      const result = providerErrorResult(error);
      if (result) return result;
      return { status: 502, body: { error: 'provider_error' } };
    }

    const citedNumbers = parseCitationNumbers(answer, context.length);
    if (citedNumbers.length === 0) {
      return {
        status: 200,
        body: {
          ok: true,
          answer: NO_ANSWER_MESSAGE,
          grounded: false,
          refusal: true,
          reason: 'ungrounded',
          citations: [],
          usage: beforeUsage,
        },
      };
    }

    const consumedRaw = await rpcCall<unknown>(
      config,
      'rag_consume_question',
      {
        p_user_id: userId,
        p_period_start: periodStart,
        p_quota: config.monthlyQuestionQuota,
      },
      fetchImpl,
    );
    const consumed = asRecord(consumedRaw);
    if (!readBool(consumed, 'allowed')) {
      const used = Math.max(0, readNumber(consumed, 'used') ?? beforeUsage.used);
      return {
        status: 429,
        body: {
          error: 'quota_exceeded',
          usage: usageView(used, config.monthlyQuestionQuota, periodStart),
        },
      };
    }
    const used = Math.max(0, readNumber(consumed, 'used') ?? beforeUsage.used + 1);
    const usage = usageView(used, config.monthlyQuestionQuota, periodStart);
    const citations = citationsFromNumbers(citedNumbers, context);

    return {
      status: 200,
      body: {
        ok: true,
        answer,
        grounded: true,
        refusal: false,
        citations,
        usage,
      },
    };
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }
}
