// Server-side handlers for Goosh Graph RAG: knowledge-graph ingest/status/
// removal, hybrid retrieval with RRF fusion + rerank, and grounded answers
// with citations and quota enforcement. Edge entrypoints are thin wrappers.

import { isEntitlementActive } from './paddle.ts';
import {
  authenticateRequest,
  fetchEntitlementByUserId,
  serviceHeaders,
} from './supabase_rest.ts';
import {
  NO_ANSWER_MESSAGE,
  RagProviderError,
  buildSnippet,
  chatConfigured,
  createChatCompletion,
  createEmbeddings,
  embeddingConfigured,
  estimateTokens,
  parseCitationNumbers,
  periodStartUtc,
  sha256Hex,
  splitTextChunks,
} from './rag.ts';
import {
  KG_FORMATS,
  buildCommunitySummaryMessages,
  buildExtractionMessages,
  buildKgAskMessages,
  buildKgCitation,
  buildKgContextChunks,
  canonicalizeEntities,
  detectCommunities,
  extractDeterministic,
  hashEmbedding,
  normalizeEntityKey,
  normalizeRelationKind,
  parseCommunitySummary,
  parseExtractionResponse,
  requestRerank,
  rerankLocalCandidates,
  rrfFuse,
  safeQueryText,
  sanitizeText,
  type KgCandidate,
  type KgCitation,
  type KgCommunity,
  type KgCommunityEntity,
  type KgCommunityRelation,
  type KgConfig,
  type KgExistingEntity,
  type KgExtraction,
  type KgExtractionChunk,
  type KgExtractionCaps,
  type KgExtractedEntity,
  type KgFusedCandidate,
  type KgGraphStep,
  type KgMatchedEntity,
} from './kg.ts';

export { parseKgConfig } from './kg.ts';

export interface HttpResult {
  status: number;
  body: Record<string, unknown>;
}

export interface KgHandlerInput {
  authorization: string | null;
  bodyText: string;
  config: KgConfig;
  nowMs?: number;
  fetchImpl?: typeof fetch;
}

export interface UsageView {
  used: number;
  limit: number;
  remaining: number;
  periodStart: string;
}

class KgRestError extends Error {}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(
  record: Record<string, unknown> | null | undefined,
  key: string,
): string {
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

function readStringArray(record: Record<string, unknown> | null, key: string): string[] {
  if (!record) return [];
  const value = record[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function readJsonArray(record: Record<string, unknown> | null, key: string): unknown[] {
  if (!record) return [];
  let value = record[key];
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value : [];
}

function jsonBody(bodyText: string): Record<string, unknown> | null {
  if (!bodyText.trim()) return null;
  try {
    return asRecord(JSON.parse(bodyText) as unknown);
  } catch {
    return null;
  }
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

function truncateText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function newUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

async function readResponseJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T | null;
  } catch {
    return null;
  }
}

async function restGet<T>(
  config: KgConfig,
  path: string,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(`${config.supabaseUrl}/rest/v1/${path}`, {
    method: 'GET',
    headers: serviceHeaders(config),
  });
  if (!response.ok) throw new KgRestError(`rest_get_${response.status}`);
  const data = await readResponseJson<T>(response);
  if (data === null) throw new KgRestError('rest_get_body');
  return data;
}

async function restWrite(
  config: KgConfig,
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
  if (!response.ok) throw new KgRestError(`rest_${method.toLowerCase()}_${response.status}`);
}

async function rpcCall<T>(
  config: KgConfig,
  name: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(`${config.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: serviceHeaders(config),
    body: JSON.stringify(args),
  });
  if (!response.ok) throw new KgRestError(`rpc_${name}_${response.status}`);
  const data = await readResponseJson<T>(response);
  if (data === null) throw new KgRestError(`rpc_${name}_body`);
  return data;
}

async function rpcCallVoid(
  config: KgConfig,
  name: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<void> {
  const response = await fetchImpl(`${config.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: serviceHeaders(config),
    body: JSON.stringify(args),
  });
  if (!response.ok) throw new KgRestError(`rpc_${name}_${response.status}`);
}

export function usageView(used: number, limit: number, periodStart: string): UsageView {
  const safeUsed = Math.max(0, Math.floor(Number.isFinite(used) ? used : 0));
  const safeLimit = Math.max(0, Math.floor(Number.isFinite(limit) ? limit : 0));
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

async function fetchHostedMode(
  config: KgConfig,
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

async function requireKgAccess(
  input: KgHandlerInput,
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
        response: { status: 403, body: { error: 'ask_required' } },
      };
    }
  } else if (!config.allowSelfHosted) {
    return {
      ok: false,
      response: { status: 403, body: { error: 'ask_required' } },
    };
  }
  return { ok: true, gate: { userId: user.id, hosted } };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateUuid(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  return UUID_PATTERN.test(value) ? value : null;
}

function validateDocumentHash(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value.length === 0 || value.length > 200) return null;
  return value;
}

function validateFormat(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return (KG_FORMATS as readonly string[]).includes(value) ? value : null;
}

async function requireWorkspaceMember(
  config: KgConfig,
  workspaceId: string,
  userId: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; role: string } | { ok: false; response: HttpResult }> {
  if (!validateUuid(workspaceId)) {
    return {
      ok: false,
      response: { status: 400, body: { error: 'invalid_workspace_id' } },
    };
  }
  let rows: unknown[];
  try {
    rows = await restGet<unknown[]>(
      config,
      `workspace_members?workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(userId)}&select=role&limit=1`,
      fetchImpl,
    );
  } catch {
    return {
      ok: false,
      response: { status: 500, body: { error: 'storage_error' } },
    };
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      ok: false,
      response: { status: 403, body: { error: 'workspace_forbidden' } },
    };
  }
  return { ok: true, role: readString(asRecord(rows[0]), 'role') };
}

async function enforceKgRateLimit(
  config: KgConfig,
  userId: string,
  workspaceId: string,
  action: 'ingest' | 'retrieve' | 'ask' | 'remove',
  limit: number,
  windowSeconds: number,
  nowMs: number,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const allowed = await rpcCall<unknown>(
    config,
    'kg_check_rate',
    {
      p_user_id: userId,
      p_workspace_id: workspaceId,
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

function payloadTooLarge(input: KgHandlerInput): boolean {
  return input.bodyText.length > input.config.maxBodyBytes;
}

async function fetchKgUsageRow(
  config: KgConfig,
  userId: string,
  workspaceId: string,
  periodStart: string,
  fetchImpl: typeof fetch,
): Promise<{ questions: number; retrievals: number; ingestions: number }> {
  const rows = await restGet<unknown[]>(
    config,
    `kg_usage?user_id=eq.${encodeURIComponent(userId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}&period_start=eq.${encodeURIComponent(periodStart)}&select=questions_count,retrieve_count,ingest_count&limit=1`,
    fetchImpl,
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    return { questions: 0, retrievals: 0, ingestions: 0 };
  }
  const row = asRecord(rows[0]);
  return {
    questions: Math.max(0, readNumber(row, 'questions_count') ?? 0),
    retrievals: Math.max(0, readNumber(row, 'retrieve_count') ?? 0),
    ingestions: Math.max(0, readNumber(row, 'ingest_count') ?? 0),
  };
}

interface KgDocumentRowView {
  documentHash: string;
  format: string;
  title: string;
  author: string;
  tags: string[];
  status: string;
  chunkCount: number;
  enabled: boolean;
  consentedAt: string | null;
  indexedAt: string | null;
  error: string | null;
}

function mapKgDocumentRow(raw: unknown): KgDocumentRowView {
  const record = asRecord(raw);
  return {
    documentHash: readString(record, 'document_hash'),
    format: readString(record, 'format'),
    title: readString(record, 'title'),
    author: readString(record, 'author'),
    tags: readStringArray(record, 'tags'),
    status: readString(record, 'status'),
    chunkCount: Math.max(0, readNumber(record, 'chunk_count') ?? 0),
    enabled: readBool(record, 'enabled'),
    consentedAt: readString(record, 'consented_at') || null,
    indexedAt: readString(record, 'indexed_at') || null,
    error: readString(record, 'error') || null,
  };
}

function mapKgIndexMetaRow(raw: unknown): Record<string, unknown> | null {
  const record = asRecord(raw);
  if (!record) return null;
  return {
    workspaceId: readString(record, 'workspace_id') || null,
    schemaVersion: readNumber(record, 'schema_version') ?? 1,
    indexVersion: readNumber(record, 'index_version') ?? 1,
    chunkerVersion: readNumber(record, 'chunker_version') ?? 1,
    embeddingModel: readString(record, 'embedding_model') || null,
    embeddingDim: readNumber(record, 'embedding_dim'),
    extractionModel: readString(record, 'extraction_model') || null,
    communityModel: readString(record, 'community_model') || null,
    rerankerModel: readString(record, 'reranker_model') || null,
    status: readString(record, 'status') || 'idle',
    error: readString(record, 'error') || null,
    documentCount: Math.max(0, readNumber(record, 'document_count') ?? 0),
    chunkCount: Math.max(0, readNumber(record, 'chunk_count') ?? 0),
    entityCount: Math.max(0, readNumber(record, 'entity_count') ?? 0),
    relationCount: Math.max(0, readNumber(record, 'relation_count') ?? 0),
    communityCount: Math.max(0, readNumber(record, 'community_count') ?? 0),
    builtAt: readString(record, 'built_at') || null,
    updatedAt: readString(record, 'updated_at') || null,
  };
}

function mapSyncedIndexMetaRow(raw: unknown): Record<string, unknown> | null {
  const record = asRecord(raw);
  if (!record) return null;
  return {
    workspaceId: readString(record, 'workspace_id') || null,
    indexVersion: readNumber(record, 'index_version') ?? 1,
    chunkerVersion: readNumber(record, 'chunker_version') ?? 1,
    embeddingModel: readString(record, 'embedding_model') || null,
    embeddingDim: readNumber(record, 'embedding_dim'),
    extractionModel: readString(record, 'extraction_model') || null,
    communityModel: readString(record, 'community_model') || null,
    status: readString(record, 'status') || 'idle',
    error: readString(record, 'error') || null,
    documentCount: Math.max(0, readNumber(record, 'document_count') ?? 0),
    chunkCount: Math.max(0, readNumber(record, 'chunk_count') ?? 0),
    entityCount: Math.max(0, readNumber(record, 'entity_count') ?? 0),
    relationCount: Math.max(0, readNumber(record, 'relation_count') ?? 0),
    communityCount: Math.max(0, readNumber(record, 'community_count') ?? 0),
    builtAt: readString(record, 'built_at') || null,
    updatedAt: readString(record, 'updated_at') || null,
  };
}

async function fetchKgIndexMeta(
  config: KgConfig,
  workspaceId: string,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown> | null> {
  const rows = await restGet<unknown[]>(
    config,
    `kg_index_meta?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*&limit=1`,
    fetchImpl,
  );
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return mapKgIndexMetaRow(rows[0]);
}

async function fetchSyncedIndexMeta(
  config: KgConfig,
  workspaceId: string,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown> | null> {
  const rows = await restGet<unknown[]>(
    config,
    `synced_index_meta?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*&limit=1`,
    fetchImpl,
  );
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return mapSyncedIndexMetaRow(rows[0]);
}

// ---------------------------------------------------------------------------
// Ingest payload normalization
// ---------------------------------------------------------------------------

interface NormalizedKgChunk {
  id: string;
  chunkIndex: number;
  content: string;
  contentHash: string;
  tokenCount: number;
  pageStart: number | null;
  pageEnd: number | null;
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  blockId: string | null;
  section: string | null;
  anchor: Record<string, unknown>;
}

function parseTagsInput(raw: unknown): { ok: true; tags: string[] } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, tags: [] };
  if (!Array.isArray(raw) || raw.length > 50) return { ok: false };
  const tags: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') return { ok: false };
    const tag = sanitizeText(entry, 60);
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return { ok: true, tags };
}

async function normalizeKgChunks(
  config: KgConfig,
  rawChunks: unknown[],
  defaultAnchor: { title: string },
): Promise<
  { ok: true; chunks: NormalizedKgChunk[] } | { ok: false; error: string }
> {
  if (rawChunks.length === 0) return { ok: false, error: 'invalid_chunks' };
  if (rawChunks.length > config.maxIngestChunks) {
    return { ok: false, error: 'too_many_chunks' };
  }
  const chunks: NormalizedKgChunk[] = [];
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
    const chapterTitle =
      sanitizeText(record.chapterTitle, 300) || null;
    const paragraphId = truncateText(record.paragraphId, 200) || null;
    const blockId = truncateText(record.blockId, 200) || null;
    const section =
      sanitizeText(record.section, 300) ||
      chapterTitle ||
      sanitizeText(defaultAnchor.title, 300) ||
      null;
    const chunkIndex = optionalInt(record.chunkIndex) ?? i;
    const tokenCount = optionalInt(record.tokenCount) ?? estimateTokens(content);
    const rawAnchor = asRecord(record.anchor);
    chunks.push({
      id: newUuid(),
      chunkIndex,
      content,
      contentHash,
      tokenCount,
      pageStart,
      pageEnd,
      chapterId,
      chapterTitle,
      paragraphId,
      blockId,
      section,
      anchor: {
        ...(rawAnchor ?? {}),
        page: pageStart,
        chapterId,
        paragraphId,
        blockId,
        section,
      },
    });
  }
  if (chunks.length === 0) return { ok: false, error: 'invalid_chunks' };
  return { ok: true, chunks };
}

async function kgChunksFromText(
  config: KgConfig,
  text: string,
  title: string,
): Promise<
  { ok: true; chunks: NormalizedKgChunk[] } | { ok: false; error: string }
> {
  const pieces = splitTextChunks(text, Math.min(1200, config.maxChunkChars));
  if (pieces.length === 0) return { ok: false, error: 'invalid_chunks' };
  if (pieces.length > config.maxIngestChunks) {
    return { ok: false, error: 'too_many_chunks' };
  }
  const section = sanitizeText(title, 300) || 'Document';
  const chunks: NormalizedKgChunk[] = [];
  for (let i = 0; i < pieces.length; i += 1) {
    const content = pieces[i];
    chunks.push({
      id: newUuid(),
      chunkIndex: i,
      content,
      contentHash: await sha256Hex(content),
      tokenCount: estimateTokens(content),
      pageStart: 1,
      pageEnd: 1,
      chapterId: 'text',
      chapterTitle: section,
      paragraphId: `chunk-${i}`,
      blockId: null,
      section,
      anchor: {
        page: 1,
        chapterId: 'text',
        paragraphId: `chunk-${i}`,
        section,
      },
    });
  }
  return { ok: true, chunks };
}

function serializeVector(vector: number[]): string {
  return JSON.stringify(vector);
}

// ---------------------------------------------------------------------------
// Retrieval input validation + shared retrieval pipeline
// ---------------------------------------------------------------------------

type KgQueryMode = 'local' | 'global' | 'auto';
type KgEffectiveMode = 'local' | 'global';

interface KgFilters {
  format: string | null;
  tag: string | null;
  documentHashes: string[] | null;
}

function parseModeInput(raw: unknown): KgQueryMode | null {
  if (raw === undefined || raw === null || raw === '') return 'local';
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return value === 'local' || value === 'global' || value === 'auto'
    ? value
    : null;
}

function parseFiltersInput(
  payload: Record<string, unknown>,
): { ok: true; filters: KgFilters; warnings: string[] } | { ok: false } {
  let source = payload;
  if (payload.filters !== undefined && payload.filters !== null) {
    const filterRecord = asRecord(payload.filters);
    if (!filterRecord) return { ok: false };
    source = { ...payload, ...filterRecord };
  }
  let format: string | null = null;
  const rawFormat = source.format;
  if (rawFormat !== undefined && rawFormat !== null && rawFormat !== '') {
    if (typeof rawFormat === 'string') {
      format = validateFormat(rawFormat);
      if (!format) return { ok: false };
    } else if (Array.isArray(rawFormat)) {
      if (rawFormat.length > 0) {
        if (rawFormat.length !== 1) return { ok: false };
        format = validateFormat(rawFormat[0]);
        if (!format) return { ok: false };
      }
    } else {
      return { ok: false };
    }
  }
  let tag: string | null = null;
  if (source.tag !== undefined && source.tag !== null && source.tag !== '') {
    if (typeof source.tag !== 'string') return { ok: false };
    tag = sanitizeText(source.tag, 100) || null;
    if (!tag) return { ok: false };
  }
  let documentHashes: string[] | null = null;
  const rawHashes = source.documentHashes;
  if (rawHashes !== undefined && rawHashes !== null) {
    if (!Array.isArray(rawHashes) || rawHashes.length > 100) return { ok: false };
    if (rawHashes.length > 0) {
      const hashes: string[] = [];
      for (const entry of rawHashes) {
        const hash = validateDocumentHash(entry);
        if (!hash) return { ok: false };
        if (!hashes.includes(hash)) hashes.push(hash);
      }
      documentHashes = hashes;
    }
  }
  if (
    source.collection !== undefined &&
    source.collection !== null &&
    source.collection !== ''
  ) {
    if (typeof source.collection !== 'string') return { ok: false };
  }
  const warnings: string[] = [];
  if (
    typeof source.collection === 'string' &&
    source.collection.trim().length > 0
  ) {
    warnings.push('collection_filter_unsupported');
  }
  return { ok: true, filters: { format, tag, documentHashes }, warnings };
}

function looksBroadQuery(query: string): boolean {
  const normalized = query.toLowerCase().trim();
  if (!normalized) return false;
  return /\b(summarize|summary|overview|themes?|compare|comparison|across|synopsis|big picture|main ideas?|key ideas?|topics?|overall|what are the|what is this (?:book|document) about)\b/.test(
    normalized,
  );
}

function resolveEffectiveMode(mode: KgQueryMode, query: string): KgEffectiveMode {
  if (mode === 'auto') return looksBroadQuery(query) ? 'global' : 'local';
  return mode;
}

interface KgRetrievalOptions {
  query: string;
  mode: KgQueryMode;
  limit: number;
  filters: KgFilters;
  rerank: boolean;
  seedWarnings: string[];
}

interface KgResultView {
  chunkId: string;
  documentHash: string;
  title: string;
  format: string | null;
  tags: string[];
  chunkIndex: number | null;
  snippet: string;
  score: number;
  rrfScore: number;
  rerankScore: number | null;
  ranks: {
    lexical: number | null;
    vector: number | null;
    graph: number | null;
    community: number | null;
  };
  scores: {
    lexical: number;
    vector: number;
    graph: number;
    community: number;
  };
  signals: {
    lexical: number;
    vector: number;
    graph: number;
    community: number;
  };
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  blockId: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  anchor: Record<string, unknown>;
  url: string;
  citation: KgCitation;
  matchedEntities: Array<{
    id: string | null;
    name: string;
    kind: string | null;
    score: number;
  }>;
  graphPath: KgGraphStep[];
  communityId: string | null;
  communityTitle: string | null;
  communitySummary: string | null;
}

interface KgRelatedEntityView {
  id: string | null;
  name: string;
  kind: string | null;
  score: number;
  occurrences: number;
  documentHashes: string[];
}

interface KgRelationView {
  fromEntityId: string;
  fromEntityName: string;
  toEntityId: string;
  toEntityName: string;
  kind: string;
  weight: number;
}

interface KgCommunityView {
  id: string | null;
  level: number | null;
  title: string;
  summary: string;
  memberCount: number | null;
  score: number | null;
  model: string | null;
  modelVersion: string | null;
  updatedAt: string | null;
}

interface KgGraphPathView {
  id: string;
  chunkId: string;
  documentHash: string;
  seedEntityId: string | null;
  seedEntityName: string | null;
  seedName: string;
  entities: Array<{ id: string; name: string; kind: string }>;
  relations: Array<{
    id: string;
    kind: string;
    label: string;
    fromEntityId: string;
    toEntityId: string;
    fromName: string;
    toName: string;
    weight: number;
    evidence: Array<{
      chunkId: string;
      documentHash: string;
      snippet: string | null;
      anchor: Record<string, unknown>;
    }>;
  }>;
  steps: KgGraphStep[];
}

interface KgCapabilities {
  lexical: boolean;
  vector: boolean;
  graph: boolean;
  community: boolean;
  answers: boolean;
  rerank: boolean;
}

interface KgTimings {
  embedMs: number;
  embeddingMs: number;
  retrieveMs: number;
  retrievalMs: number;
  rerankMs: number;
  totalMs: number;
}

interface KgRetrievalOutcome {
  effectiveMode: KgEffectiveMode;
  requestedMode: KgQueryMode;
  items: KgFusedCandidate[];
  results: KgResultView[];
  relatedEntities: KgRelatedEntityView[];
  relations: KgRelationView[];
  graphPaths: KgGraphPathView[];
  communities: KgCommunityView[];
  capabilities: KgCapabilities;
  reranker: 'provider' | 'local' | 'none';
  rerankModel: string | null;
  warnings: string[];
  timings: KgTimings;
}

function sanitizeMatchedEntities(raw: unknown): KgMatchedEntity[] {
  if (!Array.isArray(raw)) return [];
  const entities: KgMatchedEntity[] = [];
  for (const entry of raw) {
    const record = asRecord(entry);
    if (!record) continue;
    const id = readString(record, 'id');
    const name =
      sanitizeText(record.name ?? record.display_name ?? record.displayName ?? '', 120) ||
      sanitizeText(record.display_name ?? record.displayName ?? '', 120);
    if (!id && !name) continue;
    const kind = sanitizeText(record.kind ?? '', 40) || null;
    const score = readNumber(record, 'score');
    entities.push({
      id: id || undefined,
      name: name || id,
      displayName: sanitizeText(record.displayName ?? '', 120) || undefined,
      kind: kind ?? undefined,
      score: score ?? 0,
    });
  }
  return entities;
}

function sanitizeGraphStep(raw: unknown): KgGraphStep | null {
  const record = asRecord(raw);
  if (!record) return null;
  const fromId =
    readString(record, 'fromEntityId') || readString(record, 'from_entity_id');
  const toId =
    readString(record, 'toEntityId') || readString(record, 'to_entity_id');
  const fromName = sanitizeText(
    record.fromEntityName ?? record.from_entity_name ?? '',
    120,
  );
  const toName = sanitizeText(
    record.toEntityName ?? record.to_entity_name ?? '',
    120,
  );
  const kindRaw = readString(record, 'kind');
  const kind = kindRaw ? normalizeRelationKind(kindRaw) : undefined;
  const weight = readNumber(record, 'weight');
  if (!fromId && !toId && !fromName && !toName && !kind) return null;
  return {
    ...(fromId ? { fromEntityId: fromId } : {}),
    ...(fromName ? { fromEntityName: fromName } : {}),
    ...(toId ? { toEntityId: toId } : {}),
    ...(toName ? { toEntityName: toName } : {}),
    ...(kind ? { kind } : {}),
    ...(typeof weight === 'number' && weight >= 0 ? { weight } : {}),
  };
}

function sanitizeGraphPath(raw: unknown): KgGraphStep[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(sanitizeGraphStep)
    .filter((step): step is KgGraphStep => step !== null)
    .slice(0, 8);
}

function mapCandidateRow(raw: unknown): KgCandidate | null {
  const record = asRecord(raw);
  if (!record) return null;
  const chunkId = readString(record, 'chunk_id');
  const documentHash = readString(record, 'document_hash');
  if (!chunkId || !documentHash) return null;
  const rank = (key: string): number | null => {
    const value = readNumber(record, key);
    return value !== null && value > 0 ? Math.floor(value) : null;
  };
  const score = (key: string): number => {
    const value = readNumber(record, key);
    return value !== null && Number.isFinite(value) ? value : 0;
  };
  return {
    chunkId,
    documentHash,
    title: readString(record, 'title'),
    format: readString(record, 'format') || undefined,
    tags: readStringArray(record, 'tags'),
    chunkIndex: readNumber(record, 'chunk_index') ?? undefined,
    content: readString(record, 'content'),
    contentHash: readString(record, 'content_hash') || undefined,
    tokenCount: readNumber(record, 'token_count') ?? undefined,
    chapterId: readString(record, 'chapter_id') || null,
    chapterTitle: readString(record, 'chapter_title') || null,
    paragraphId: readString(record, 'paragraph_id') || null,
    blockId: readString(record, 'block_id') || null,
    pageStart: readNumber(record, 'page_start'),
    pageEnd: readNumber(record, 'page_end'),
    section: readString(record, 'section') || null,
    anchor: asRecord(record.anchor) ?? {},
    lexicalRank: rank('lexical_rank'),
    vectorRank: rank('vector_rank'),
    graphRank: rank('graph_rank'),
    communityRank: rank('community_rank'),
    lexicalScore: score('lexical_score'),
    vectorScore: score('vector_score'),
    graphScore: score('graph_score'),
    communityScore: score('community_score'),
    matchedEntities: sanitizeMatchedEntities(
      readJsonArray(record, 'matched_entities'),
    ),
    graphPath: sanitizeGraphPath(readJsonArray(record, 'graph_path')),
    communityId: readString(record, 'community_id') || null,
    communityTitle: readString(record, 'community_title') || null,
    communitySummary: readString(record, 'community_summary') || null,
  };
}

function buildKgResultView(
  item: KgFusedCandidate,
  query: string,
  index: number,
  maxSummaryChars: number,
): KgResultView {
  const title = sanitizeText(item.title, 300) || 'Untitled';
  const chapterId = sanitizeText(item.chapterId ?? '', 200) || null;
  const chapterTitle = sanitizeText(item.chapterTitle ?? '', 200) || null;
  const paragraphId = sanitizeText(item.paragraphId ?? '', 200) || null;
  const blockId = sanitizeText(item.blockId ?? '', 200) || null;
  const section = sanitizeText(item.section ?? '', 200) || null;
  const rawAnchor = asRecord(item.anchor) ?? {};
  const anchor: Record<string, unknown> = {
    ...rawAnchor,
    documentHash: item.documentHash,
    chapterId,
    paragraphId,
    blockId,
    page: item.pageStart ?? null,
    pageStart: item.pageStart ?? null,
    pageEnd: item.pageEnd ?? null,
    section,
  };
  const citation = buildKgCitation(index + 1, item);
  const content = sanitizeText(item.content, 8000);
  const matchedEntities = sanitizeMatchedEntities(item.matchedEntities).map(
    (entity) => ({
      id: entity.id ?? null,
      name: sanitizeText(entity.name || entity.id || 'Entity', 120),
      kind: entity.kind ? sanitizeText(entity.kind, 40) : null,
      score: typeof entity.score === 'number' && Number.isFinite(entity.score)
        ? entity.score
        : 0,
    }),
  );
  const graphPath = sanitizeGraphPath(item.graphPath);
  const rankOrNull = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : null;
  const finiteOrZero = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return {
    chunkId: item.chunkId,
    documentHash: item.documentHash,
    title,
    format: item.format ? sanitizeText(item.format, 40) : null,
    tags: Array.isArray(item.tags)
      ? item.tags
          .map((tag) => sanitizeText(tag, 60))
          .filter(Boolean)
          .slice(0, 20)
      : [],
    chunkIndex:
      typeof item.chunkIndex === 'number' && Number.isFinite(item.chunkIndex)
        ? Math.floor(item.chunkIndex)
        : null,
    snippet: buildSnippet(content, query, 320),
    score:
      typeof item.rerankScore === 'number' && Number.isFinite(item.rerankScore)
        ? item.rerankScore
        : item.rrfScore,
    rrfScore: item.rrfScore,
    rerankScore:
      typeof item.rerankScore === 'number' && Number.isFinite(item.rerankScore)
        ? item.rerankScore
        : null,
    ranks: {
      lexical: rankOrNull(item.lexicalRank),
      vector: rankOrNull(item.vectorRank),
      graph: rankOrNull(item.graphRank),
      community: rankOrNull(item.communityRank),
    },
    scores: {
      lexical: finiteOrZero(item.lexicalScore),
      vector: finiteOrZero(item.vectorScore),
      graph: finiteOrZero(item.graphScore),
      community: finiteOrZero(item.communityScore),
    },
    signals: {
      lexical: finiteOrZero(item.signals?.lexical),
      vector: finiteOrZero(item.signals?.vector),
      graph: finiteOrZero(item.signals?.graph),
      community: finiteOrZero(item.signals?.community),
    },
    chapterId,
    chapterTitle,
    paragraphId,
    blockId,
    pageStart:
      typeof item.pageStart === 'number' && Number.isFinite(item.pageStart)
        ? Math.floor(item.pageStart)
        : null,
    pageEnd:
      typeof item.pageEnd === 'number' && Number.isFinite(item.pageEnd)
        ? Math.floor(item.pageEnd)
        : null,
    section,
    anchor,
    url: citation.url,
    citation,
    matchedEntities,
    graphPath,
    communityId: item.communityId || null,
    communityTitle: sanitizeText(item.communityTitle ?? '', 200) || null,
    communitySummary:
      sanitizeText(item.communitySummary ?? '', maxSummaryChars) || null,
  };
}

function aggregateRelatedEntities(
  items: KgFusedCandidate[],
): KgRelatedEntityView[] {
  const byKey = new Map<string, KgRelatedEntityView>();
  for (const item of items) {
    for (const entity of sanitizeMatchedEntities(item.matchedEntities)) {
      const name = sanitizeText(entity.name || entity.id || '', 120);
      if (!name) continue;
      const key = entity.id || name.toLowerCase();
      const score =
        typeof entity.score === 'number' && Number.isFinite(entity.score)
          ? entity.score
          : 1;
      const existing = byKey.get(key);
      if (existing) {
        existing.score += score;
        existing.occurrences += 1;
        if (
          item.documentHash &&
          !existing.documentHashes.includes(item.documentHash)
        ) {
          existing.documentHashes.push(item.documentHash);
        }
      } else {
        byKey.set(key, {
          id: entity.id ?? null,
          name,
          kind: entity.kind ? sanitizeText(entity.kind, 40) : null,
          score,
          occurrences: 1,
          documentHashes: item.documentHash ? [item.documentHash] : [],
        });
      }
    }
  }
  return Array.from(byKey.values())
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aKey = a.id || a.name;
      const bKey = b.id || b.name;
      return aKey.localeCompare(bKey);
    })
    .slice(0, 20);
}

function aggregateGraph(
  items: KgFusedCandidate[],
): { relations: KgRelationView[]; graphPaths: KgGraphPathView[] } {
  const relationMap = new Map<string, KgRelationView>();
  const pathGroups = new Map<
    string,
    {
      id: string;
      chunkId: string;
      documentHash: string;
      seedEntityId: string | null;
      seedEntityName: string | null;
      seedName: string;
      entities: Map<string, { id: string; name: string; kind: string }>;
      relations: Map<string, KgGraphPathView['relations'][number]>;
      steps: KgGraphStep[];
    }
  >();
  for (const item of items) {
    const steps = sanitizeGraphPath(item.graphPath);
    if (steps.length === 0) continue;
    const matched = sanitizeMatchedEntities(item.matchedEntities);
    const kindById = new Map<string, string>();
    for (const entity of matched) {
      if (entity.id) kindById.set(entity.id, entity.kind || 'concept');
    }
    const snippet = buildSnippet(sanitizeText(item.content, 2000), '', 280);
    const evidenceAnchor = {
      documentHash: item.documentHash,
      chapterId: item.chapterId ?? null,
      paragraphId: item.paragraphId ?? null,
      blockId: item.blockId ?? null,
      page: item.pageStart ?? null,
    };
    const first = steps[0];
    const seedEntityId = first.fromEntityId ?? null;
    const seedEntityName = first.fromEntityName ?? seedEntityId;
    const seedKey = seedEntityId || seedEntityName || 'seed';
    const seedName = sanitizeText(seedEntityName ?? seedKey, 120) || seedKey;
    let group = pathGroups.get(seedKey);
    if (!group) {
      group = {
        id: `path:${seedKey}`,
        chunkId: item.chunkId,
        documentHash: item.documentHash,
        seedEntityId,
        seedEntityName: seedEntityName ?? null,
        seedName,
        entities: new Map(),
        relations: new Map(),
        steps: [],
      };
      pathGroups.set(seedKey, group);
    }
    const ensureEntity = (id: string, name: string): void => {
      if (!id && !name) return;
      const entityId = id || name;
      if (group.entities.has(entityId)) return;
      group.entities.set(entityId, {
        id: entityId,
        name: sanitizeText(name || id, 120) || entityId,
        kind: kindById.get(id) || 'concept',
      });
    };
    for (const step of steps) {
      const fromId = step.fromEntityId ?? '';
      const toId = step.toEntityId ?? '';
      const fromName = sanitizeText(step.fromEntityName ?? fromId, 120);
      const toName = sanitizeText(step.toEntityName ?? toId, 120);
      const kind = normalizeRelationKind(step.kind ?? 'related_to');
      if (!fromId && !fromName) continue;
      if (!toId && !toName) continue;
      const fromKey = fromId || fromName;
      const toKey = toId || toName;
      ensureEntity(fromId, fromName);
      ensureEntity(toId, toName);
      const weight =
        typeof step.weight === 'number' &&
        Number.isFinite(step.weight) &&
        step.weight >= 0
          ? step.weight
          : 1;
      const key = `${fromKey}|${toKey}|${kind}`;
      let pathRelation = group.relations.get(key);
      if (!pathRelation) {
        pathRelation = {
          id: `rel:${key}`,
          kind,
          label: kind.replace(/_/g, ' '),
          fromEntityId: fromId,
          toEntityId: toId,
          fromName,
          toName,
          weight,
          evidence: [],
        };
        group.relations.set(key, pathRelation);
      }
      if (
        snippet &&
        pathRelation.evidence.length < 4 &&
        !pathRelation.evidence.some(
          (entry) =>
            entry.chunkId === item.chunkId && entry.snippet === snippet,
        )
      ) {
        pathRelation.evidence.push({
          chunkId: item.chunkId,
          documentHash: item.documentHash,
          snippet,
          anchor: evidenceAnchor,
        });
      }
      if (!group.steps.some((existing) => existing === step)) {
        group.steps.push(step);
      }
      const existing = relationMap.get(key);
      if (existing) {
        existing.weight = Math.max(existing.weight, weight);
      } else {
        relationMap.set(key, {
          fromEntityId: fromId,
          fromEntityName: fromName,
          toEntityId: toId,
          toEntityName: toName,
          kind,
          weight,
        });
      }
    }
  }
  const relations = Array.from(relationMap.values())
    .sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      const aKey = `${a.fromEntityId}|${a.toEntityId}|${a.kind}`;
      const bKey = `${b.fromEntityId}|${b.toEntityId}|${b.kind}`;
      return aKey.localeCompare(bKey);
    })
    .slice(0, 40);
  const graphPaths = Array.from(pathGroups.values())
    .map((group) => ({
      id: group.id,
      chunkId: group.chunkId,
      documentHash: group.documentHash,
      seedEntityId: group.seedEntityId,
      seedEntityName: group.seedEntityName,
      seedName: group.seedName,
      entities: Array.from(group.entities.values()).sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
      relations: Array.from(group.relations.values()).sort((a, b) => {
        if (b.weight !== a.weight) return b.weight - a.weight;
        return a.id.localeCompare(b.id);
      }),
      steps: group.steps,
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 20);
  return { relations, graphPaths };
}

function mapCommunitySummaryRow(raw: unknown): KgCommunityView | null {
  const record = asRecord(raw);
  if (!record) return null;
  return {
    id: readString(record, 'id') || null,
    level: readNumber(record, 'level'),
    title: sanitizeText(record.title ?? '', 200) || 'Community',
    summary: sanitizeText(record.summary ?? '', 1200),
    memberCount: readNumber(record, 'member_count'),
    score: readNumber(record, 'score'),
    model: readString(record, 'model') || null,
    modelVersion: readString(record, 'model_version') || null,
    updatedAt: readString(record, 'updated_at') || null,
  };
}

function aggregateCommunities(
  summaryRows: unknown[],
  items: KgFusedCandidate[],
  effectiveMode: KgEffectiveMode,
  config: KgConfig,
): KgCommunityView[] {
  if (effectiveMode === 'local') return [];
  const byId = new Map<string, KgCommunityView>();
  for (const raw of Array.isArray(summaryRows) ? summaryRows : []) {
    const summary = mapCommunitySummaryRow(raw);
    if (!summary) continue;
    if (summary.summary.length > config.maxCommunitySummaryChars) {
      summary.summary = summary.summary.slice(0, config.maxCommunitySummaryChars);
    }
    const key = summary.id || summary.title.toLowerCase();
    if (!byId.has(key)) byId.set(key, summary);
  }
  for (const item of items) {
    if (!item.communityId && !item.communityTitle && !item.communitySummary) {
      continue;
    }
    const key = item.communityId || (item.communityTitle ?? '').toLowerCase();
    if (!key || byId.has(key)) continue;
    byId.set(key, {
      id: item.communityId || null,
      level: null,
      title: sanitizeText(item.communityTitle ?? '', 200) || 'Community',
      summary: sanitizeText(
        item.communitySummary ?? '',
        config.maxCommunitySummaryChars,
      ),
      memberCount: null,
      score: null,
      model: null,
      modelVersion: null,
      updatedAt: null,
    });
  }
  return Array.from(byId.values())
    .sort((a, b) => {
      const aScore = a.score ?? 0;
      const bScore = b.score ?? 0;
      if (bScore !== aScore) return bScore - aScore;
      return (a.id || a.title).localeCompare(b.id || b.title);
    })
    .slice(0, config.maxCommunities);
}

function dedupeWarnings(warnings: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const warning of warnings) {
    if (!warning || seen.has(warning)) continue;
    seen.add(warning);
    result.push(warning);
  }
  return result;
}

function computeCapabilities(
  items: KgFusedCandidate[],
  effectiveMode: KgEffectiveMode,
  communities: KgCommunityView[],
  config: KgConfig,
): KgCapabilities {
  const any = (predicate: (item: KgFusedCandidate) => boolean): boolean =>
    items.some(predicate);
  return {
    lexical: true,
    vector:
      embeddingConfigured(config) ||
      any(
        (item) =>
          (typeof item.vectorRank === 'number' && item.vectorRank > 0) ||
          (typeof item.vectorScore === 'number' && item.vectorScore !== 0),
      ),
    graph: any(
      (item) =>
        (typeof item.graphRank === 'number' && item.graphRank > 0) ||
        (item.matchedEntities?.length ?? 0) > 0 ||
        (item.graphPath?.length ?? 0) > 0,
    ),
    community:
      effectiveMode !== 'local' &&
      (communities.length > 0 ||
        any(
          (item) =>
            typeof item.communityRank === 'number' && item.communityRank > 0,
        )),
    answers: chatConfigured(config),
    rerank: Boolean(config.rerankModel),
  };
}

async function runKgRetrieval(
  config: KgConfig,
  userId: string,
  workspaceId: string,
  options: KgRetrievalOptions,
  fetchImpl: typeof fetch,
): Promise<KgRetrievalOutcome> {
  const startedAt = Date.now();
  const effectiveMode = resolveEffectiveMode(options.mode, options.query);
  const warnings = [...options.seedWarnings];

  const embedStarted = Date.now();
  let queryVector: number[] | null = null;
  if (embeddingConfigured(config)) {
    try {
      const embeddings = await createEmbeddings(
        config,
        [options.query],
        fetchImpl,
      );
      queryVector = embeddings[0] ?? null;
    } catch (error) {
      const timedOut =
        error instanceof RagProviderError && error.code === 'provider_timeout';
      warnings.push(
        timedOut ? 'embedding_provider_timeout' : 'embedding_provider_error',
      );
      queryVector = null;
    }
  } else {
    queryVector = hashEmbedding(options.query, config.embeddingDim);
  }
  const embedMs = Date.now() - embedStarted;

  const retrieveStarted = Date.now();
  const rows = await rpcCall<unknown[]>(
    config,
    'kg_hybrid_candidates_for_user',
    {
      p_user_id: userId,
      p_workspace_id: workspaceId,
      p_query_text: options.query,
      p_query_embedding: queryVector ? serializeVector(queryVector) : null,
      p_mode: effectiveMode,
      p_limit: options.limit,
      p_format: options.filters.format,
      p_tag: options.filters.tag,
      p_document_hashes: options.filters.documentHashes,
    },
    fetchImpl,
  );
  const mappedCandidates = (Array.isArray(rows) ? rows : [])
    .map(mapCandidateRow)
    .filter((candidate): candidate is KgCandidate => candidate !== null);
  const candidates =
    effectiveMode === 'local'
      ? mappedCandidates.map((candidate) => ({
          ...candidate,
          communityRank: null,
          communityScore: 0,
          communityId: null,
          communityTitle: null,
          communitySummary: null,
        }))
      : mappedCandidates;

  let summaryRows: unknown[] = [];
  if (effectiveMode !== 'local') {
    try {
      const summaries = await rpcCall<unknown[]>(
        config,
        'kg_community_summaries_for_user',
        {
          p_user_id: userId,
          p_workspace_id: workspaceId,
          p_query_text: options.query,
          p_limit: 5,
        },
        fetchImpl,
      );
      summaryRows = Array.isArray(summaries) ? summaries : [];
    } catch {
      warnings.push('community_summaries_unavailable');
    }
  }
  const retrieveMs = Date.now() - retrieveStarted;

  const fuseLimit = options.rerank
    ? Math.min(50, Math.max(options.limit, config.rerankTopN))
    : options.limit;
  const fused = rrfFuse(candidates, {
    k: config.rrfK,
    weights: config.rrfWeights,
    limit: fuseLimit,
    maxPerDocument: config.maxPerDocument,
    maxContextChars: Math.max(800, config.maxContextTokens * 4),
  });
  let items = fused.items;

  const rerankStarted = Date.now();
  let reranker: 'provider' | 'local' | 'none' = 'none';
  let rerankModel: string | null = null;
  if (!options.rerank) {
    reranker = 'none';
  } else if (items.length > 0) {
    if (config.rerankModel && config.rerankApiKey && config.rerankBaseUrl) {
      const topNItems = items.slice(
        0,
        Math.min(config.rerankTopN, items.length),
      );
      try {
        const ranked = await requestRerank(
          config,
          options.query,
          topNItems,
          fetchImpl,
        );
        const used = new Set<number>();
        const reordered: KgFusedCandidate[] = [];
        for (const entry of ranked) {
          const source = topNItems[entry.index];
          if (!source || used.has(entry.index)) continue;
          used.add(entry.index);
          reordered.push({ ...source, rerankScore: entry.relevanceScore });
        }
        for (let i = 0; i < topNItems.length; i += 1) {
          if (!used.has(i)) reordered.push(topNItems[i]);
        }
        items = [...reordered, ...items.slice(topNItems.length)];
        reranker = 'provider';
        rerankModel = config.rerankModel;
      } catch {
        items = rerankLocalCandidates(options.query, items, items.length);
        reranker = 'local';
        rerankModel = null;
        warnings.push('reranker_fallback');
      }
    } else {
      items = rerankLocalCandidates(options.query, items, items.length);
      reranker = 'local';
      rerankModel = null;
    }
  }
  const rerankMs = Date.now() - rerankStarted;

  const finalItems = items.slice(0, options.limit);
  const results = finalItems.map((item, index) =>
    buildKgResultView(
      item,
      options.query,
      index,
      config.maxCommunitySummaryChars,
    ),
  );
  const relatedEntities = aggregateRelatedEntities(finalItems);
  const { relations, graphPaths } = aggregateGraph(finalItems);
  const communities = aggregateCommunities(
    summaryRows,
    finalItems,
    effectiveMode,
    config,
  );
  const capabilities = computeCapabilities(
    finalItems,
    effectiveMode,
    communities,
    config,
  );
  return {
    effectiveMode,
    requestedMode: options.mode,
    items: finalItems,
    results,
    relatedEntities,
    relations,
    graphPaths,
    communities,
    capabilities,
    reranker,
    rerankModel,
    warnings: dedupeWarnings(warnings),
    timings: {
      embedMs,
      embeddingMs: embedMs,
      retrieveMs,
      retrievalMs: retrieveMs,
      rerankMs,
      totalMs: Date.now() - startedAt,
    },
  };
}

function parseRetrievalOptions(
  payload: Record<string, unknown>,
  config: KgConfig,
): { ok: true; options: KgRetrievalOptions } | { ok: false; error: string } {
  const rawQuery = payload.query;
  if (typeof rawQuery !== 'string') {
    return { ok: false, error: 'invalid_query' };
  }
  const trimmed = rawQuery.trim();
  if (trimmed.length === 0 || trimmed.length > config.maxQueryChars) {
    return { ok: false, error: 'invalid_query' };
  }
  const query = safeQueryText(trimmed, config.maxQueryChars);
  if (!query) return { ok: false, error: 'invalid_query' };
  const mode = parseModeInput(payload.mode);
  if (!mode) return { ok: false, error: 'invalid_mode' };
  const filterResult = parseFiltersInput(payload);
  if (!filterResult.ok) return { ok: false, error: 'invalid_filters' };
  const limit = Math.min(
    Math.max(boundedPositiveInt(payload.limit, config.retrievalLimit), 1),
    config.retrievalLimit,
  );
  return {
    ok: true,
    options: {
      query,
      mode,
      limit,
      filters: filterResult.filters,
      rerank: payload.rerank !== false,
      seedWarnings: filterResult.warnings,
    },
  };
}

// ---------------------------------------------------------------------------
// kg-retrieve
// ---------------------------------------------------------------------------

export async function handleKgRetrieve(
  input: KgHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  const { config } = input;

  const gated = await requireKgAccess(input, fetchImpl);
  if (!gated.ok) return gated.response;
  const userId = gated.gate.userId;

  if (payloadTooLarge(input)) {
    return { status: 413, body: { error: 'payload_too_large' } };
  }
  const payload = jsonBody(input.bodyText);
  if (!payload) return { status: 400, body: { error: 'invalid_payload' } };

  const workspaceId = validateUuid(payload.workspaceId);
  if (!workspaceId) {
    return { status: 400, body: { error: 'invalid_workspace_id' } };
  }
  const member = await requireWorkspaceMember(
    config,
    workspaceId,
    userId,
    fetchImpl,
  );
  if (!member.ok) return member.response;

  const parsedOptions = parseRetrievalOptions(payload, config);
  if (!parsedOptions.ok) {
    return { status: 400, body: { error: parsedOptions.error } };
  }
  const options = parsedOptions.options;

  try {
    const allowed = await enforceKgRateLimit(
      config,
      userId,
      workspaceId,
      'retrieve',
      config.retrieveRateLimit,
      config.retrieveRateWindowSeconds,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return { status: 429, body: { error: 'rate_limited' } };

    const outcome = await runKgRetrieval(
      config,
      userId,
      workspaceId,
      options,
      fetchImpl,
    );
    const periodStart = periodStartUtc(nowMs);
    await rpcCall<unknown>(
      config,
      'kg_note_retrieval',
      {
        p_user_id: userId,
        p_workspace_id: workspaceId,
        p_period_start: periodStart,
      },
      fetchImpl,
    );
    const index = await fetchKgIndexMeta(config, workspaceId, fetchImpl);
    const usageRow = await fetchKgUsageRow(
      config,
      userId,
      workspaceId,
      periodStart,
      fetchImpl,
    );
    const usage = usageView(
      usageRow.questions,
      config.monthlyQuestionQuota,
      periodStart,
    );
    return {
      status: 200,
      body: {
        ok: true,
        workspaceId,
        query: options.query,
        mode: outcome.effectiveMode,
        requestedMode: outcome.requestedMode,
        filters: {
          format: options.filters.format,
          tag: options.filters.tag,
          documentHashes: options.filters.documentHashes,
        },
        results: outcome.results,
        relatedEntities: outcome.relatedEntities,
        relations: outcome.relations,
        graphPaths: outcome.graphPaths,
        communities: outcome.communities,
        capabilities: outcome.capabilities,
        reranker: outcome.reranker,
        rerankModel: outcome.rerankModel,
        warnings: outcome.warnings,
        timings: outcome.timings,
        index,
        usage,
      },
    };
  } catch (error) {
    const providerResult = providerErrorResult(error);
    if (providerResult) return providerResult;
    return { status: 500, body: { error: 'storage_error' } };
  }
}

// ---------------------------------------------------------------------------
// kg-ask (grounded answer + citations + atomic quota)
// ---------------------------------------------------------------------------

export async function handleKgAsk(input: KgHandlerInput): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  const { config } = input;

  const gated = await requireKgAccess(input, fetchImpl);
  if (!gated.ok) return gated.response;
  const userId = gated.gate.userId;

  if (payloadTooLarge(input)) {
    return { status: 413, body: { error: 'payload_too_large' } };
  }
  const payload = jsonBody(input.bodyText);
  if (!payload) return { status: 400, body: { error: 'invalid_payload' } };

  const workspaceId = validateUuid(payload.workspaceId);
  if (!workspaceId) {
    return { status: 400, body: { error: 'invalid_workspace_id' } };
  }
  const member = await requireWorkspaceMember(
    config,
    workspaceId,
    userId,
    fetchImpl,
  );
  if (!member.ok) return member.response;

  const rawQuestion =
    typeof payload.question === 'string' ? payload.question.trim() : '';
  if (
    rawQuestion.length === 0 ||
    rawQuestion.length > config.maxQuestionChars
  ) {
    return { status: 400, body: { error: 'invalid_question' } };
  }
  const question = sanitizeText(rawQuestion, config.maxQuestionChars);
  if (!question) {
    return { status: 400, body: { error: 'invalid_question' } };
  }
  const mode = parseModeInput(payload.mode);
  if (!mode) return { status: 400, body: { error: 'invalid_mode' } };
  const filterResult = parseFiltersInput(payload);
  if (!filterResult.ok) {
    return { status: 400, body: { error: 'invalid_filters' } };
  }
  const limit = Math.min(
    Math.max(boundedPositiveInt(payload.limit, config.retrievalLimit), 1),
    config.retrievalLimit,
  );
  const options: KgRetrievalOptions = {
    query: question,
    mode,
    limit,
    filters: filterResult.filters,
    rerank: payload.rerank !== false,
    seedWarnings: filterResult.warnings,
  };

  try {
    const allowed = await enforceKgRateLimit(
      config,
      userId,
      workspaceId,
      'ask',
      config.askRateLimit,
      config.askRateWindowSeconds,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return { status: 429, body: { error: 'rate_limited' } };

    const periodStart = periodStartUtc(nowMs);
    const usageRow = await fetchKgUsageRow(
      config,
      userId,
      workspaceId,
      periodStart,
      fetchImpl,
    );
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

    const outcome = await runKgRetrieval(
      config,
      userId,
      workspaceId,
      options,
      fetchImpl,
    );
    const context = buildKgContextChunks(outcome.items, config.maxContextTokens);
    if (context.length === 0) {
      const index = await fetchKgIndexMeta(config, workspaceId, fetchImpl);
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
          mode: outcome.effectiveMode,
          requestedMode: outcome.requestedMode,
          workspaceId,
          warnings: outcome.warnings,
          timings: { ...outcome.timings, chatMs: 0, providerMs: 0 },
          index,
          capabilities: outcome.capabilities,
          relatedEntities: outcome.relatedEntities,
          relations: outcome.relations,
          communities: outcome.communities,
          reranker: outcome.reranker,
          rerankModel: outcome.rerankModel,
        },
      };
    }

    if (!chatConfigured(config)) {
      return { status: 503, body: { error: 'provider_not_configured' } };
    }

    const messages = buildKgAskMessages(question, context, {
      relatedEntities: outcome.relatedEntities,
      communities: outcome.communities,
    });
    const chatStarted = Date.now();
    let rawAnswer: string;
    try {
      rawAnswer = await createChatCompletion(config, messages, fetchImpl);
    } catch (error) {
      const mapped = providerErrorResult(error);
      return mapped ?? { status: 502, body: { error: 'provider_error' } };
    }
    const chatMs = Date.now() - chatStarted;
    const answer = sanitizeText(rawAnswer, 8000);
    const index = await fetchKgIndexMeta(config, workspaceId, fetchImpl);
    const timings = {
      ...outcome.timings,
      chatMs,
      providerMs: chatMs,
      totalMs: outcome.timings.totalMs + chatMs,
    };
    const citedNumbers = answer
      ? parseCitationNumbers(answer, context.length)
      : [];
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
          mode: outcome.effectiveMode,
          requestedMode: outcome.requestedMode,
          workspaceId,
          warnings: outcome.warnings,
          timings,
          index,
          capabilities: outcome.capabilities,
          relatedEntities: outcome.relatedEntities,
          relations: outcome.relations,
          communities: outcome.communities,
          reranker: outcome.reranker,
          rerankModel: outcome.rerankModel,
        },
      };
    }

    const consumedRaw = await rpcCall<unknown>(
      config,
      'kg_consume_question',
      {
        p_user_id: userId,
        p_workspace_id: workspaceId,
        p_period_start: periodStart,
        p_quota: config.monthlyQuestionQuota,
      },
      fetchImpl,
    );
    const consumed = asRecord(consumedRaw);
    const consumedAllowed = readBool(consumed, 'allowed');
    if (!consumedAllowed) {
      const used = Math.max(0, readNumber(consumed, 'used') ?? beforeUsage.used);
      const limit = Math.max(
        0,
        readNumber(consumed, 'limit') ?? config.monthlyQuestionQuota,
      );
      return {
        status: 429,
        body: {
          error: 'quota_exceeded',
          usage: usageView(used, limit, periodStart),
        },
      };
    }
    const used = Math.max(
      0,
      readNumber(consumed, 'used') ?? beforeUsage.used + 1,
    );
    const usage = usageView(
      used,
      config.monthlyQuestionQuota,
      periodStart,
    );
    const citations = citedNumbers
      .map((number) => {
        const chunk = context[number - 1];
        return chunk ? buildKgCitation(number, chunk) : null;
      })
      .filter((citation): citation is KgCitation => citation !== null);

    return {
      status: 200,
      body: {
        ok: true,
        answer,
        grounded: true,
        refusal: false,
        citations,
        usage,
        mode: outcome.effectiveMode,
        requestedMode: outcome.requestedMode,
        workspaceId,
        warnings: outcome.warnings,
        timings,
        index,
        capabilities: outcome.capabilities,
        relatedEntities: outcome.relatedEntities,
        relations: outcome.relations,
        communities: outcome.communities,
        reranker: outcome.reranker,
        rerankModel: outcome.rerankModel,
      },
    };
  } catch (error) {
    const providerResult = providerErrorResult(error);
    if (providerResult) return providerResult;
    return { status: 500, body: { error: 'storage_error' } };
  }
}

// ---------------------------------------------------------------------------
// kg-ingest
// ---------------------------------------------------------------------------

interface PreparedKgIndex {
  documentHash: string;
  format: string;
  title: string;
  author: string;
  tags: string[];
  chunks: NormalizedKgChunk[];
  totalChunks: number;
  reset: boolean;
  final: boolean;
  overallHash: string;
}

async function prepareKgIndex(
  config: KgConfig,
  payload: Record<string, unknown>,
): Promise<{ ok: true; data: PreparedKgIndex } | { ok: false; error: string }> {
  const documentHash = validateDocumentHash(payload.documentHash);
  if (!documentHash) return { ok: false, error: 'invalid_document_hash' };
  const format = validateFormat(payload.format);
  if (!format) return { ok: false, error: 'invalid_format' };
  if (payload.title !== undefined && typeof payload.title !== 'string') {
    return { ok: false, error: 'invalid_title' };
  }
  if (payload.author !== undefined && typeof payload.author !== 'string') {
    return { ok: false, error: 'invalid_author' };
  }
  const title = sanitizeText(payload.title ?? '', 500);
  const author = sanitizeText(payload.author ?? '', 300);
  const tagsResult = parseTagsInput(payload.tags);
  if (!tagsResult.ok) return { ok: false, error: 'invalid_tags' };
  const tags = tagsResult.tags;

  let normalized:
    | { ok: true; chunks: NormalizedKgChunk[] }
    | { ok: false; error: string };
  if (Array.isArray(payload.chunks)) {
    normalized = await normalizeKgChunks(config, payload.chunks, {
      title: title || documentHash,
    });
  } else {
    const text =
      typeof payload.text === 'string' && payload.text.trim()
        ? payload.text
        : typeof payload.content === 'string' && payload.content.trim()
          ? payload.content
          : '';
    if (!text) return { ok: false, error: 'missing_chunks' };
    normalized = await kgChunksFromText(config, text, title || documentHash);
  }
  if (!normalized.ok) return { ok: false, error: normalized.error };
  const chunks = normalized.chunks;

  const totalChunks = boundedPositiveInt(payload.totalChunks, chunks.length);
  if (totalChunks < chunks.length || totalChunks > config.maxIngestChunks) {
    return { ok: false, error: 'invalid_total_chunks' };
  }
  const providedHash =
    typeof payload.contentHash === 'string'
      ? truncateText(payload.contentHash, 128)
      : '';
  const overallHash =
    providedHash ||
    (await sha256Hex(
      `${documentHash}|${format}|${title}|${chunks
        .map((chunk) => `${chunk.chunkIndex}:${chunk.contentHash}`)
        .join('|')}`,
    ));
  return {
    ok: true,
    data: {
      documentHash,
      format,
      title,
      author,
      tags,
      chunks,
      totalChunks,
      reset: payload.reset === true,
      final: payload.final !== false,
      overallHash,
    },
  };
}

function enrichExtractionMentions(
  extraction: KgExtraction,
  chunks: NormalizedKgChunk[],
): KgExtraction {
  const enrichedEntities: KgExtractedEntity[] = extraction.entities.map(
    (entity) => {
      const mentions = [...entity.mentions];
      let mentionCount = entity.mentionCount;
      if (mentions.length === 0 || mentionCount === 0) {
        const terms = [entity.name, ...entity.aliases]
          .map((term) => term.trim().toLowerCase())
          .filter(Boolean);
        let occurrences = 0;
        const added: Array<{ chunkIndex: number; snippet: string }> = [];
        for (let chunkPos = 0; chunkPos < chunks.length; chunkPos += 1) {
          const content = chunks[chunkPos].content;
          const lower = content.toLowerCase();
          let firstPos = -1;
          let matchedTerm = '';
          let chunkOccurrences = 0;
          for (const term of terms) {
            let from = 0;
            while (from < lower.length) {
              const index = lower.indexOf(term, from);
              if (index < 0) break;
              chunkOccurrences += 1;
              if (firstPos < 0 || index < firstPos) {
                firstPos = index;
                matchedTerm = term;
              }
              from = index + Math.max(1, term.length);
            }
          }
          occurrences += chunkOccurrences;
          if (firstPos >= 0 && added.length < 24) {
            const snippet =
              buildSnippet(content, matchedTerm, 280) ||
              sanitizeText(content, 280);
            if (
              !mentions.some(
                (item) =>
                  item.chunkIndex === chunkPos && item.snippet === snippet,
              )
            ) {
              added.push({ chunkIndex: chunkPos, snippet });
            }
          }
        }
        mentions.push(...added);
        if (mentionCount === 0 && occurrences > 0) mentionCount = occurrences;
      }
      return {
        ...entity,
        mentions: mentions.slice(0, 64),
        mentionCount: Math.max(mentionCount, mentions.length),
      };
    },
  );
  return { entities: enrichedEntities, relations: extraction.relations };
}

function resolveCanonicalKey(
  map: Record<string, string>,
  rawName: string,
): string | null {
  const trimmed = rawName.trim();
  if (map[trimmed]) return map[trimmed];
  const normalized = normalizeEntityKey(trimmed);
  if (normalized && map[normalized]) return map[normalized];
  return normalized || null;
}

function parseEvidenceArray(raw: unknown): Array<Record<string, unknown>> {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null);
}

function deterministicCommunitySummary(
  community: KgCommunity,
  entities: KgCommunityEntity[],
  relations: KgCommunityRelation[],
  maxChars: number,
): string {
  const names = entities
    .map((entity) =>
      sanitizeText(
        entity.displayName || entity.name || entity.normalizedName || '',
        100,
      ),
    )
    .filter(Boolean)
    .slice(0, 8);
  const relationPhrases = relations
    .filter((relation) => relation.fromEntityId && relation.toEntityId)
    .slice(0, 4)
    .map((relation) => {
      const from = sanitizeText(relation.fromEntityId ?? '', 80);
      const to = sanitizeText(relation.toEntityId ?? '', 80);
      const kind = normalizeRelationKind(relation.kind).replace(/_/g, ' ');
      return `${from} ${kind} ${to}`;
    });
  const parts = [
    `${sanitizeText(community.title, 160) || 'Community'} connects ${names.join(', ') || 'related entities'}.`,
    relationPhrases.length > 0
      ? `Key links include ${relationPhrases.join('; ')}.`
      : '',
  ].filter(Boolean);
  return sanitizeText(parts.join(' '), maxChars);
}

function mapEntityRowForCommunity(
  id: string,
  name: string,
  kind: string,
  description: string,
): KgCommunityEntity {
  return {
    id,
    name,
    displayName: name,
    normalizedName: normalizeEntityKey(name),
    kind,
    description,
  };
}

export async function handleKgIngest(
  input: KgHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  const { config } = input;

  const gated = await requireKgAccess(input, fetchImpl);
  if (!gated.ok) return gated.response;
  const userId = gated.gate.userId;

  if (payloadTooLarge(input)) {
    return { status: 413, body: { error: 'payload_too_large' } };
  }
  const payload = jsonBody(input.bodyText);
  if (!payload) return { status: 400, body: { error: 'invalid_payload' } };

  const rawAction = payload.action === undefined ? 'index' : payload.action;
  if (
    typeof rawAction !== 'string' ||
    !['index', 'delete', 'remove', 'status'].includes(rawAction)
  ) {
    return { status: 400, body: { error: 'invalid_action' } };
  }
  const action = rawAction === 'remove' ? 'delete' : rawAction;

  const workspaceId = validateUuid(payload.workspaceId);
  if (!workspaceId) {
    return { status: 400, body: { error: 'invalid_workspace_id' } };
  }
  const member = await requireWorkspaceMember(
    config,
    workspaceId,
    userId,
    fetchImpl,
  );
  if (!member.ok) return member.response;

  const nowIso = new Date(nowMs).toISOString();
  const periodStart = periodStartUtc(nowMs);

  try {
    if (action === 'status') {
      const index = await fetchKgIndexMeta(config, workspaceId, fetchImpl);
      const syncedIndex = await fetchSyncedIndexMeta(
        config,
        workspaceId,
        fetchImpl,
      );
      const documentRows = await restGet<unknown[]>(
        config,
        `kg_documents?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=document_hash,format,title,author,tags,status,chunk_count,enabled,consented_at,indexed_at,error&order=document_hash.asc`,
        fetchImpl,
      );
      const documents = (Array.isArray(documentRows) ? documentRows : [])
        .map(mapKgDocumentRow)
        .map((document) => ({ ...document }));
      const usageRow = await fetchKgUsageRow(
        config,
        userId,
        workspaceId,
        periodStart,
        fetchImpl,
      );
      return {
        status: 200,
        body: {
          ok: true,
          workspaceId,
          index,
          syncedIndex,
          documents,
          usage: usageView(
            usageRow.questions,
            config.monthlyQuestionQuota,
            periodStart,
          ),
        },
      };
    }

    if (action === 'delete') {
      const documentHash = validateDocumentHash(payload.documentHash);
      if (!documentHash) {
        return { status: 400, body: { error: 'invalid_document_hash' } };
      }
      const allowed = await enforceKgRateLimit(
        config,
        userId,
        workspaceId,
        'remove',
        config.removeRateLimit,
        config.removeRateWindowSeconds,
        nowMs,
        fetchImpl,
      );
      if (!allowed) return { status: 429, body: { error: 'rate_limited' } };
      const rawRemoved = await rpcCall<unknown>(
        config,
        'kg_remove_document',
        {
          p_workspace_id: workspaceId,
          p_document_hash: documentHash,
        },
        fetchImpl,
      );
      const removedRecord = asRecord(rawRemoved);
      return {
        status: 200,
        body: {
          ok: true,
          status: 'deleted',
          workspaceId,
          documentHash,
          removed: readBool(removedRecord, 'removed'),
        },
      };
    }

    if (payload.consent !== true) {
      return { status: 400, body: { error: 'consent_required' } };
    }
    const prepared = await prepareKgIndex(config, payload);
    if (!prepared.ok) {
      return { status: 400, body: { error: prepared.error } };
    }
    const data = prepared.data;

    const allowed = await enforceKgRateLimit(
      config,
      userId,
      workspaceId,
      'ingest',
      config.ingestRateLimit,
      config.ingestRateWindowSeconds,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return { status: 429, body: { error: 'rate_limited' } };

    const existingDocRows = await restGet<unknown[]>(
      config,
      `kg_documents?workspace_id=eq.${encodeURIComponent(workspaceId)}&document_hash=eq.${encodeURIComponent(data.documentHash)}&select=*&limit=1`,
      fetchImpl,
    );
    const existingDoc =
      Array.isArray(existingDocRows) && existingDocRows.length > 0
        ? asRecord(existingDocRows[0])
        : null;
    if (
      existingDoc &&
      readBool(existingDoc, 'enabled') &&
      readString(existingDoc, 'status') === 'indexed' &&
      readString(existingDoc, 'content_hash') === data.overallHash &&
      readNumber(existingDoc, 'chunk_count') === data.totalChunks
    ) {
      return {
        status: 200,
        body: {
          ok: true,
          status: 'indexed',
          workspaceId,
          documentHash: data.documentHash,
          chunkCount: data.totalChunks,
          embeddedChunks: 0,
          skipped: true,
          warnings: [],
          indexedAt: readString(existingDoc, 'indexed_at') || nowIso,
          document: mapKgDocumentRow(existingDoc),
        },
      };
    }

    const existingChunks = new Map<
      string,
      { id: string; embedding: string | null; embeddingModel: string }
    >();
    if (existingDoc && !data.reset) {
      const chunkRows = await restGet<unknown[]>(
        config,
        `kg_chunks?workspace_id=eq.${encodeURIComponent(workspaceId)}&document_hash=eq.${encodeURIComponent(data.documentHash)}&select=id,content_hash,embedding,embedding_model`,
        fetchImpl,
      );
      for (const rawChunk of Array.isArray(chunkRows) ? chunkRows : []) {
        const record = asRecord(rawChunk);
        if (!record) continue;
        const hash = readString(record, 'content_hash');
        const id = readString(record, 'id');
        if (!hash || !id) continue;
        const rawEmbedding = record.embedding;
        let embedding: string | null = null;
        if (typeof rawEmbedding === 'string' && rawEmbedding.trim()) {
          embedding = rawEmbedding;
        } else if (Array.isArray(rawEmbedding)) {
          embedding = JSON.stringify(rawEmbedding);
        }
        existingChunks.set(hash, {
          id,
          embedding,
          embeddingModel: readString(record, 'embedding_model'),
        });
      }
    }

    const vectors = new Map<string, { vector: string; model: string }>();
    const toEmbed: NormalizedKgChunk[] = [];
    for (const chunk of data.chunks) {
      const existingChunk = !data.reset
        ? existingChunks.get(chunk.contentHash)
        : undefined;
      if (existingChunk) {
        chunk.id = existingChunk.id;
        if (existingChunk.embedding) {
          vectors.set(chunk.contentHash, {
            vector: existingChunk.embedding,
            model:
              existingChunk.embeddingModel ||
              config.embeddingModel ||
              'local-hash',
          });
          continue;
        }
      }
      toEmbed.push(chunk);
    }
    if (toEmbed.length > 0) {
      if (embeddingConfigured(config)) {
        for (
          let start = 0;
          start < toEmbed.length;
          start += config.embeddingBatchSize
        ) {
          const batch = toEmbed.slice(start, start + config.embeddingBatchSize);
          const embedded = await createEmbeddings(
            config,
            batch.map((chunk) => chunk.content),
            fetchImpl,
          );
          for (let i = 0; i < batch.length; i += 1) {
            vectors.set(batch[i].contentHash, {
              vector: serializeVector(embedded[i]),
              model: config.embeddingModel,
            });
          }
        }
      } else {
        for (const chunk of toEmbed) {
          vectors.set(chunk.contentHash, {
            vector: serializeVector(
              hashEmbedding(chunk.content, config.embeddingDim),
            ),
            model: 'local-hash',
          });
        }
      }
    }

    const warnings: string[] = [];
    const extractionChunks: KgExtractionChunk[] = data.chunks.map((chunk) => ({
      content: chunk.content,
      chapterTitle: chunk.chapterTitle,
    }));
    const extractionCaps: Partial<KgExtractionCaps> = {
      maxEntities: config.maxEntities,
      maxRelations: config.maxRelations,
      maxEvidence: config.maxEvidence,
    };
    let extraction: KgExtraction;
    if (chatConfigured(config)) {
      try {
        const rawExtraction = await createChatCompletion(
          { ...config, chatModel: config.extractionModel },
          buildExtractionMessages(
            {
              documentHash: data.documentHash,
              title: data.title,
              author: data.author,
              format: data.format,
              tags: data.tags,
            },
            extractionChunks,
          ),
          fetchImpl,
        );
        const parsed = parseExtractionResponse(
          rawExtraction,
          extractionChunks,
          extractionCaps,
        );
        if (parsed.entities.length === 0 && parsed.relations.length === 0) {
          extraction = extractDeterministic(extractionChunks, extractionCaps);
          warnings.push('extraction_fallback');
        } else {
          extraction = parsed;
        }
      } catch {
        extraction = extractDeterministic(extractionChunks, extractionCaps);
        warnings.push('extraction_fallback');
      }
    } else {
      extraction = extractDeterministic(extractionChunks, extractionCaps);
      warnings.push('extraction_fallback');
    }
    extraction = enrichExtractionMentions(extraction, data.chunks);

    const existingEntitiesRaw = await restGet<unknown[]>(
      config,
      `kg_entities?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=id,normalized_name,display_name,kind,aliases,canonical_id,mention_count,description`,
      fetchImpl,
    );
    const existingRelationsRaw = await restGet<unknown[]>(
      config,
      `kg_relations?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=id,from_entity_id,to_entity_id,kind,weight,evidence`,
      fetchImpl,
    );
    const existingEntityRows = (Array.isArray(existingEntitiesRaw)
      ? existingEntitiesRaw
      : []
    )
      .map(asRecord)
      .filter((row): row is Record<string, unknown> => row !== null);
    const existingRelationRows = (Array.isArray(existingRelationsRaw)
      ? existingRelationsRaw
      : []
    )
      .map(asRecord)
      .filter((row): row is Record<string, unknown> => row !== null);
    const existingEntities: KgExistingEntity[] = existingEntityRows.map(
      (row) => ({
        id: readString(row, 'id') || null,
        normalizedName: readString(row, 'normalized_name'),
        displayName: readString(row, 'display_name'),
        kind: readString(row, 'kind'),
        aliases: readStringArray(row, 'aliases'),
        description: readString(row, 'description') || null,
        mentionCount: readNumber(row, 'mention_count') ?? 0,
        canonicalId: readString(row, 'canonical_id') || null,
      }),
    );
    const existingEntityByNorm = new Map<string, Record<string, unknown>>();
    for (const row of existingEntityRows) {
      const normalized = readString(row, 'normalized_name');
      if (normalized && !existingEntityByNorm.has(normalized)) {
        existingEntityByNorm.set(normalized, row);
      }
    }

    const canonical = canonicalizeEntities(extraction, existingEntities);
    const entityIdByKey = new Map<string, string>();
    const entityRows: Array<Record<string, unknown>> = [];
    for (const entity of canonical.entities) {
      const existingRow = existingEntityByNorm.get(entity.normalizedName);
      const id =
        readString(existingRow, 'id') || entity.existingId || newUuid();
      let kind = normalizeRelationKind(entity.kind || 'concept');
      if (kind === 'related_to' && (entity.kind || '').toLowerCase() !== 'related_to') {
        kind = 'concept';
      }
      const aliases: string[] = [];
      for (const alias of entity.aliases) {
        const clean = sanitizeText(alias, 120);
        const aliasKey = normalizeEntityKey(clean);
        if (
          !clean ||
          !aliasKey ||
          aliasKey === entity.normalizedName ||
          aliases.some((item) => item.toLowerCase() === clean.toLowerCase())
        ) {
          continue;
        }
        aliases.push(clean);
        if (aliases.length >= 24) break;
      }
      const row: Record<string, unknown> = {
        id,
        workspace_id: workspaceId,
        normalized_name: entity.normalizedName,
        display_name: sanitizeText(entity.name, 200) || entity.normalizedName,
        kind,
        aliases,
        canonical_id: readString(existingRow, 'canonical_id') || null,
        mention_count: Math.max(0, Math.floor(entity.mentionCount)),
        description: sanitizeText(entity.description, 1000) || null,
      };
      entityIdByKey.set(entity.normalizedName, id);
      entityRows.push(row);
    }

    const existingRelationByKey = new Map<
      string,
      {
        id: string;
        weight: number;
        evidence: Array<Record<string, unknown>>;
        fromEntityId: string;
        toEntityId: string;
        kind: string;
      }
    >();
    for (const row of existingRelationRows) {
      const id = readString(row, 'id');
      const fromId = readString(row, 'from_entity_id');
      const toId = readString(row, 'to_entity_id');
      const kind = normalizeRelationKind(readString(row, 'kind'));
      if (!id || !fromId || !toId) continue;
      const key = `${fromId}|${toId}|${kind}`;
      if (!existingRelationByKey.has(key)) {
        existingRelationByKey.set(key, {
          id,
          weight: Math.max(0, readNumber(row, 'weight') ?? 1),
          evidence: parseEvidenceArray(row.evidence),
          fromEntityId: fromId,
          toEntityId: toId,
          kind,
        });
      }
    }

    const groupedRelations = new Map<
      string,
      {
        fromId: string;
        toId: string;
        kind: string;
        weight: number;
        evidence: Array<{
          chunkId: string;
          chunkIndex: number;
          snippet: string;
          anchor: Record<string, unknown>;
        }>;
      }
    >();
    for (const relation of extraction.relations) {
      const fromKey = resolveCanonicalKey(canonical.map, relation.from);
      const toKey = resolveCanonicalKey(canonical.map, relation.to);
      if (!fromKey || !toKey) continue;
      const fromId = entityIdByKey.get(fromKey);
      const toId = entityIdByKey.get(toKey);
      if (!fromId || !toId || fromId === toId) continue;
      const kind = normalizeRelationKind(relation.kind);
      const weight =
        typeof relation.weight === 'number' &&
        Number.isFinite(relation.weight) &&
        relation.weight > 0
          ? relation.weight
          : 1;
      const key = `${fromId}|${toId}|${kind}`;
      let grouped = groupedRelations.get(key);
      if (!grouped) {
        grouped = { fromId, toId, kind, weight: 0, evidence: [] };
        groupedRelations.set(key, grouped);
      }
      grouped.weight += weight;
      for (const evidence of relation.evidence) {
        const chunk = data.chunks[evidence.chunkIndex];
        if (!chunk) continue;
        const snippet =
          sanitizeText(evidence.snippet, 280) ||
          sanitizeText(chunk.content, 280);
        if (!snippet) continue;
        if (
          grouped.evidence.length < 24 &&
          !grouped.evidence.some(
            (item) =>
              item.chunkId === chunk.id && item.snippet === snippet,
          )
        ) {
          grouped.evidence.push({
            chunkId: chunk.id,
            chunkIndex: chunk.chunkIndex,
            snippet,
            anchor: chunk.anchor,
          });
        }
      }
    }

    const plannedRelations: Array<Record<string, unknown>> = [];
    const evidenceRows: Array<Record<string, unknown>> = [];
    const entityChunkIds = new Map<string, string[]>();
    const rememberEntityChunk = (entityId: string, chunkId: string) => {
      const existing = entityChunkIds.get(entityId) ?? [];
      if (!existing.includes(chunkId)) existing.push(chunkId);
      entityChunkIds.set(entityId, existing);
    };
    let evidenceBudget = config.maxEvidence;
    for (const [key, group] of groupedRelations) {
      const existing = existingRelationByKey.get(key);
      const existingEvidence = existing
        ? existing.evidence.filter((entry) => {
            const docHash =
              readString(entry, 'documentHash') ||
              readString(entry, 'document_hash');
            return docHash !== data.documentHash;
          })
        : [];
      const newEvidenceEntries = group.evidence.map((entry) => ({
        documentHash: data.documentHash,
        chunkId: entry.chunkId,
        chunkIndex: entry.chunkIndex,
        snippet: entry.snippet,
        anchor: entry.anchor,
      }));
      const evidenceCap = Math.min(config.maxEvidence, 40);
      const mergedEvidence = [...existingEvidence, ...newEvidenceEntries].slice(
        -evidenceCap,
      );
      const relationId = existing?.id || newUuid();
      const weight = (existing?.weight ?? 0) + group.weight;
      plannedRelations.push({
        id: relationId,
        workspace_id: workspaceId,
        from_entity_id: group.fromId,
        to_entity_id: group.toId,
        kind: group.kind,
        weight,
        evidence: mergedEvidence,
      });
      for (const entry of newEvidenceEntries) {
        if (evidenceBudget <= 0) break;
        evidenceRows.push({
          id: newUuid(),
          workspace_id: workspaceId,
          chunk_id: entry.chunkId,
          entity_id: null,
          relation_id: relationId,
          document_hash: data.documentHash,
          snippet: entry.snippet,
          anchor: entry.anchor,
        });
        evidenceBudget -= 1;
        rememberEntityChunk(group.fromId, entry.chunkId);
        rememberEntityChunk(group.toId, entry.chunkId);
      }
    }
    if (data.reset) {
      for (const [key, existing] of existingRelationByKey) {
        if (groupedRelations.has(key)) continue;
        const filteredEvidence = existing.evidence.filter((entry) => {
          const docHash =
            readString(entry, 'documentHash') ||
            readString(entry, 'document_hash');
          return docHash !== data.documentHash;
        });
        if (filteredEvidence.length === existing.evidence.length) continue;
        plannedRelations.push({
          id: existing.id,
          workspace_id: workspaceId,
          from_entity_id: existing.fromEntityId,
          to_entity_id: existing.toEntityId,
          kind: existing.kind,
          weight: existing.weight,
          evidence: filteredEvidence,
        });
      }
    }

    const mentionRows: Array<Record<string, unknown>> = [];
    const seenMentionKeys = new Set<string>();
    let mentionBudget = config.maxEvidence;
    for (const entity of canonical.entities) {
      const entityId = entityIdByKey.get(entity.normalizedName);
      if (!entityId) continue;
      for (const mention of entity.mentions) {
        if (mentionBudget <= 0) break;
        const chunk = data.chunks[mention.chunkIndex];
        if (!chunk) continue;
        const mentionKey = `${entityId}|${chunk.id}`;
        if (seenMentionKeys.has(mentionKey)) continue;
        seenMentionKeys.add(mentionKey);
        const snippet =
          sanitizeText(mention.snippet, 280) ||
          sanitizeText(chunk.content, 280);
        if (!snippet) continue;
        mentionRows.push({
          id: newUuid(),
          workspace_id: workspaceId,
          chunk_id: chunk.id,
          entity_id: entityId,
          document_hash: data.documentHash,
          snippet,
          anchor: chunk.anchor,
        });
        mentionBudget -= 1;
        rememberEntityChunk(entityId, chunk.id);
      }
    }

    const allEntityById = new Map<string, KgCommunityEntity>();
    for (const row of existingEntityRows) {
      const id = readString(row, 'id');
      if (!id) continue;
      allEntityById.set(
        id,
        mapEntityRowForCommunity(
          id,
          readString(row, 'display_name') || readString(row, 'normalized_name'),
          readString(row, 'kind') || 'concept',
          readString(row, 'description'),
        ),
      );
    }
    for (const row of entityRows) {
      const id = readString(row, 'id');
      if (!id) continue;
      allEntityById.set(
        id,
        mapEntityRowForCommunity(
          id,
          readString(row, 'display_name') || readString(row, 'normalized_name'),
          readString(row, 'kind') || 'concept',
          readString(row, 'description'),
        ),
      );
    }
    const allRelationByKey = new Map<string, KgCommunityRelation>();
    for (const row of existingRelationRows) {
      const fromEntityId = readString(row, 'from_entity_id');
      const toEntityId = readString(row, 'to_entity_id');
      const kind = normalizeRelationKind(readString(row, 'kind'));
      if (!fromEntityId || !toEntityId) continue;
      allRelationByKey.set(`${fromEntityId}|${toEntityId}|${kind}`, {
        fromEntityId,
        toEntityId,
        kind,
        weight: Math.max(0, readNumber(row, 'weight') ?? 1),
      });
    }
    for (const row of plannedRelations) {
      const fromEntityId = readString(row, 'from_entity_id');
      const toEntityId = readString(row, 'to_entity_id');
      const kind = normalizeRelationKind(readString(row, 'kind'));
      if (!fromEntityId || !toEntityId) continue;
      allRelationByKey.set(`${fromEntityId}|${toEntityId}|${kind}`, {
        fromEntityId,
        toEntityId,
        kind,
        weight: Math.max(0, readNumber(row, 'weight') ?? 1),
      });
    }
    const allEntities = Array.from(allEntityById.values()).sort((a, b) =>
      (a.id || '').localeCompare(b.id || ''),
    );
    const allRelations = Array.from(allRelationByKey.values());
    const detected = detectCommunities(allEntities, allRelations, {
      maxLevels: 2,
      maxCommunities: config.maxCommunities,
    });
    const uniqueCommunities: KgCommunity[] = [];
    const seenCommunityMembers = new Set<string>();
    for (const community of detected) {
      const signature = [...community.entityIds].sort().join('|');
      if (!signature || seenCommunityMembers.has(signature)) continue;
      seenCommunityMembers.add(signature);
      uniqueCommunities.push(community);
      if (uniqueCommunities.length >= config.maxCommunities) break;
    }
    const communityRows: Array<Record<string, unknown>> = [];
    const communityMemberRows: Array<Record<string, unknown>> = [];
    for (const community of uniqueCommunities) {
      const memberSet = new Set(community.entityIds);
      const memberEntities = community.entityIds
        .map((id) => allEntityById.get(id))
        .filter((entity): entity is KgCommunityEntity => Boolean(entity));
      const memberRelations = allRelations.filter(
        (relation) =>
          relation.fromEntityId &&
          relation.toEntityId &&
          memberSet.has(relation.fromEntityId) &&
          memberSet.has(relation.toEntityId),
      );
      const title =
        sanitizeText(community.title, 200) ||
        sanitizeText(
          memberEntities
            .map(
              (entity) =>
                entity.displayName || entity.name || entity.normalizedName || '',
            )
            .slice(0, 3)
            .join(', '),
          200,
        ) ||
        'Community';
      let summary = '';
      let model = 'deterministic';
      if (chatConfigured(config) && config.communityModel) {
        try {
          const rawSummary = await createChatCompletion(
            { ...config, chatModel: config.communityModel },
            buildCommunitySummaryMessages(
              { ...community, title },
              memberEntities,
              memberRelations,
            ),
            fetchImpl,
          );
          const parsedSummary = parseCommunitySummary(
            rawSummary,
            config.maxCommunitySummaryChars,
          );
          if (parsedSummary) {
            summary = parsedSummary;
            model = config.communityModel;
          } else {
            summary = deterministicCommunitySummary(
              { ...community, title },
              memberEntities,
              memberRelations,
              config.maxCommunitySummaryChars,
            );
            warnings.push('community_summary_fallback');
          }
        } catch {
          summary = deterministicCommunitySummary(
            { ...community, title },
            memberEntities,
            memberRelations,
            config.maxCommunitySummaryChars,
          );
          warnings.push('community_summary_fallback');
        }
      } else {
        summary = deterministicCommunitySummary(
          { ...community, title },
          memberEntities,
          memberRelations,
          config.maxCommunitySummaryChars,
        );
      }
      const communityId = newUuid();
      communityRows.push({
        id: communityId,
        workspace_id: workspaceId,
        level: community.level,
        key: community.key,
        title,
        summary: sanitizeText(summary, config.maxCommunitySummaryChars),
        member_count: community.entityIds.length,
        model,
        model_version: '1',
      });
      for (const entityId of community.entityIds) {
        if (!allEntityById.has(entityId)) continue;
        communityMemberRows.push({
          id: newUuid(),
          workspace_id: workspaceId,
          community_id: communityId,
          entity_id: entityId,
          chunk_id: null,
          weight: 1,
        });
      }
      const chunkIds: string[] = [];
      for (const entityId of community.entityIds) {
        for (const chunkId of entityChunkIds.get(entityId) ?? []) {
          if (!chunkIds.includes(chunkId)) chunkIds.push(chunkId);
        }
      }
      for (const chunkId of chunkIds.slice(0, 5)) {
        communityMemberRows.push({
          id: newUuid(),
          workspace_id: workspaceId,
          community_id: communityId,
          entity_id: null,
          chunk_id: chunkId,
          weight: 1,
        });
      }
    }
    const chunkRows = data.chunks.map((chunk) => {
      const vector = vectors.get(chunk.contentHash);
      return {
        id: chunk.id,
        workspace_id: workspaceId,
        document_hash: data.documentHash,
        chunk_index: chunk.chunkIndex,
        content: chunk.content,
        content_hash: chunk.contentHash,
        token_count: chunk.tokenCount,
        embedding: vector?.vector ?? null,
        embedding_model: vector?.model ?? '',
        chapter_id: chunk.chapterId,
        chapter_title: chunk.chapterTitle,
        paragraph_id: chunk.paragraphId,
        block_id: chunk.blockId,
        page_start: chunk.pageStart,
        page_end: chunk.pageEnd,
        section: chunk.section,
        anchor: chunk.anchor,
      };
    });

    const documentBase: Record<string, unknown> = {
      workspace_id: workspaceId,
      document_hash: data.documentHash,
      format: data.format,
      title: data.title,
      author: data.author,
      tags: data.tags,
      content_hash: data.overallHash,
      enabled: true,
      consented_at:
        readString(existingDoc, 'consented_at') || nowIso,
      status: 'indexing',
      error: null,
    };
    await restWrite(
      config,
      'POST',
      'kg_documents?on_conflict=workspace_id,document_hash',
      documentBase,
      'resolution=merge-duplicates,return=minimal',
      fetchImpl,
    );

    if (data.reset) {
      await restWrite(
        config,
        'DELETE',
        `kg_evidence?workspace_id=eq.${encodeURIComponent(workspaceId)}&document_hash=eq.${encodeURIComponent(data.documentHash)}`,
        undefined,
        'return=minimal',
        fetchImpl,
      );
      await restWrite(
        config,
        'DELETE',
        `kg_entity_mentions?workspace_id=eq.${encodeURIComponent(workspaceId)}&document_hash=eq.${encodeURIComponent(data.documentHash)}`,
        undefined,
        'return=minimal',
        fetchImpl,
      );
      await restWrite(
        config,
        'DELETE',
        `kg_chunks?workspace_id=eq.${encodeURIComponent(workspaceId)}&document_hash=eq.${encodeURIComponent(data.documentHash)}`,
        undefined,
        'return=minimal',
        fetchImpl,
      );
    } else {
      await restWrite(
        config,
        'DELETE',
        `kg_evidence?workspace_id=eq.${encodeURIComponent(workspaceId)}&document_hash=eq.${encodeURIComponent(data.documentHash)}`,
        undefined,
        'return=minimal',
        fetchImpl,
      );
    }

    for (let start = 0; start < chunkRows.length; start += 100) {
      await restWrite(
        config,
        'POST',
        'kg_chunks?on_conflict=workspace_id,document_hash,content_hash',
        chunkRows.slice(start, start + 100),
        'resolution=merge-duplicates,return=minimal',
        fetchImpl,
      );
    }
    for (let start = 0; start < entityRows.length; start += 100) {
      await restWrite(
        config,
        'POST',
        'kg_entities?on_conflict=workspace_id,normalized_name',
        entityRows.slice(start, start + 100),
        'resolution=merge-duplicates,return=minimal',
        fetchImpl,
      );
    }
    for (let start = 0; start < mentionRows.length; start += 100) {
      await restWrite(
        config,
        'POST',
        'kg_entity_mentions?on_conflict=workspace_id,chunk_id,entity_id',
        mentionRows.slice(start, start + 100),
        'resolution=ignore-duplicates,return=minimal',
        fetchImpl,
      );
    }
    for (let start = 0; start < plannedRelations.length; start += 100) {
      await restWrite(
        config,
        'POST',
        'kg_relations?on_conflict=workspace_id,from_entity_id,to_entity_id,kind',
        plannedRelations.slice(start, start + 100),
        'resolution=merge-duplicates,return=minimal',
        fetchImpl,
      );
    }
    for (let start = 0; start < evidenceRows.length; start += 100) {
      await restWrite(
        config,
        'POST',
        'kg_evidence',
        evidenceRows.slice(start, start + 100),
        'return=minimal',
        fetchImpl,
      );
    }

    await restWrite(
      config,
      'DELETE',
      `kg_community_members?workspace_id=eq.${encodeURIComponent(workspaceId)}`,
      undefined,
      'return=minimal',
      fetchImpl,
    );
    await restWrite(
      config,
      'DELETE',
      `kg_communities?workspace_id=eq.${encodeURIComponent(workspaceId)}`,
      undefined,
      'return=minimal',
      fetchImpl,
    );
    for (let start = 0; start < communityRows.length; start += 100) {
      await restWrite(
        config,
        'POST',
        'kg_communities',
        communityRows.slice(start, start + 100),
        'return=minimal',
        fetchImpl,
      );
    }
    for (let start = 0; start < communityMemberRows.length; start += 100) {
      await restWrite(
        config,
        'POST',
        'kg_community_members',
        communityMemberRows.slice(start, start + 100),
        'return=minimal',
        fetchImpl,
      );
    }

    await rpcCallVoid(
      config,
      'kg_prune_workspace',
      { p_workspace_id: workspaceId },
      fetchImpl,
    );

    const docsForCount = await restGet<unknown[]>(
      config,
      `kg_documents?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=document_hash,enabled`,
      fetchImpl,
    );
    const documentCount = (Array.isArray(docsForCount) ? docsForCount : []).filter(
      (row) => readBool(asRecord(row), 'enabled'),
    ).length;
    const chunksForCount = await restGet<unknown[]>(
      config,
      `kg_chunks?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=id`,
      fetchImpl,
    );
    const entitiesForCount = await restGet<unknown[]>(
      config,
      `kg_entities?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=id`,
      fetchImpl,
    );
    const relationsForCount = await restGet<unknown[]>(
      config,
      `kg_relations?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=id`,
      fetchImpl,
    );
    const chunkCount = Array.isArray(chunksForCount) ? chunksForCount.length : 0;
    const entityCount = Array.isArray(entitiesForCount)
      ? entitiesForCount.length
      : 0;
    const relationCount = Array.isArray(relationsForCount)
      ? relationsForCount.length
      : 0;
    const communityCount = communityRows.length;

    const finalDocumentRow: Record<string, unknown> = {
      ...documentBase,
      chunk_count: data.final ? data.totalChunks : data.chunks.length,
      status: data.final ? 'indexed' : 'indexing',
      indexed_at: data.final
        ? nowIso
        : readString(existingDoc, 'indexed_at') || null,
    };
    await restWrite(
      config,
      'POST',
      'kg_documents?on_conflict=workspace_id,document_hash',
      finalDocumentRow,
      'resolution=merge-duplicates,return=minimal',
      fetchImpl,
    );

    const embeddingModelUsed = embeddingConfigured(config)
      ? config.embeddingModel
      : 'local-hash';
    const extractionModelUsed = chatConfigured(config)
      ? config.extractionModel
      : 'deterministic';
    const communityModelUsed = chatConfigured(config)
      ? config.communityModel
      : 'deterministic';
    const metaStatus = data.final ? 'ready' : 'indexing';
    const metaRow: Record<string, unknown> = {
      workspace_id: workspaceId,
      schema_version: 1,
      index_version: 1,
      chunker_version: 1,
      embedding_model: embeddingModelUsed,
      embedding_dim: config.embeddingDim,
      extraction_model: extractionModelUsed,
      community_model: communityModelUsed,
      reranker_model: config.rerankModel || null,
      status: metaStatus,
      error: null,
      document_count: documentCount,
      chunk_count: chunkCount,
      entity_count: entityCount,
      relation_count: relationCount,
      community_count: communityCount,
      built_at: nowIso,
      updated_at: nowIso,
    };
    await restWrite(
      config,
      'POST',
      'kg_index_meta?on_conflict=workspace_id',
      metaRow,
      'resolution=merge-duplicates,return=minimal',
      fetchImpl,
    );
    await restWrite(
      config,
      'POST',
      'synced_index_meta?on_conflict=workspace_id',
      {
        workspace_id: workspaceId,
        user_id: userId,
        index_version: 1,
        chunker_version: 1,
        embedding_model: embeddingModelUsed,
        embedding_dim: config.embeddingDim,
        extraction_model: extractionModelUsed,
        community_model: communityModelUsed,
        document_count: documentCount,
        chunk_count: chunkCount,
        entity_count: entityCount,
        relation_count: relationCount,
        community_count: communityCount,
        status: metaStatus,
        error: null,
        built_at: nowIso,
        updated_at: nowIso,
      },
      'resolution=merge-duplicates,return=minimal',
      fetchImpl,
    );

    await rpcCall<unknown>(
      config,
      'kg_note_ingestion',
      {
        p_user_id: userId,
        p_workspace_id: workspaceId,
        p_period_start: periodStart,
      },
      fetchImpl,
    );

    const metaView = mapKgIndexMetaRow(metaRow);
    return {
      status: 200,
      body: {
        ok: true,
        status: data.final ? 'indexed' : 'indexing',
        workspaceId,
        documentHash: data.documentHash,
        chunkCount: data.final ? data.totalChunks : data.chunks.length,
        embeddedChunks: toEmbed.length,
        documentCount,
        entityCount,
        relationCount,
        communityCount,
        skipped: false,
        warnings: dedupeWarnings(warnings),
        indexedAt: data.final ? nowIso : null,
        document: mapKgDocumentRow(finalDocumentRow),
        meta: metaView,
        index: metaView,
      },
    };
  } catch (error) {
    const providerResult = providerErrorResult(error);
    if (providerResult) return providerResult;
    return { status: 500, body: { error: 'storage_error' } };
  }
}
