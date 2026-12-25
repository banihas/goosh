import { getSupabaseConfig, type SupabaseRuntimeConfig } from '../sync/config';
import { getSupabaseClient } from '../sync/gateway';
import type { DocumentFormat } from '../../types';
import type {
  CloudAnchor,
  CloudAskRequest,
  CloudAskResponse,
  CloudCitation,
  CloudCommunity,
  CloudDocumentState,
  CloudGraphPath,
  CloudIndexMeta,
  CloudIndexStatus,
  CloudIngestRequest,
  CloudIngestResponse,
  CloudRelatedEntity,
  CloudRelation,
  CloudRelationEvidence,
  CloudRetrieveCapabilities,
  CloudRetrieveRequest,
  CloudRetrieveResponse,
  CloudRetrieveResult,
  CloudRetrieveSignals,
  CloudStatusResponse,
  CloudUsage,
} from './types';

export class CloudKnowledgeException extends Error {
  readonly code: string;
  readonly status: number;
  readonly usage: CloudUsage | null;

  constructor(
    message: string,
    code: string,
    status = 0,
    usage: CloudUsage | null = null,
  ) {
    super(message);
    this.name = 'CloudKnowledgeException';
    this.code = code;
    this.status = status;
    this.usage = usage;
  }
}

export function cloudKnowledgeErrorMessage(error: unknown): string {
  if (error instanceof CloudKnowledgeException) {
    switch (error.code) {
      case 'ask_required':
        return 'Cloud Graph RAG needs Goosh Ask for this account. Upgrade under Account & Billing; local retrieval stays available.';
      case 'workspace_forbidden':
      case 'invalid_workspace_id':
        return 'This workspace isn’t available for your account. Sign out and back in, then retry.';
      case 'quota_exceeded':
        return 'You have used all of this month’s cloud Ask questions. The quota resets on the first of next month; retrieval still works.';
      case 'rate_limited':
        return 'Too many cloud Graph RAG requests. Wait a moment and try again; local retrieval is unaffected.';
      case 'provider_not_configured':
        return 'The AI provider for Cloud Graph RAG isn’t configured on this backend yet.';
      case 'provider_error':
      case 'provider_timeout':
        return 'The AI provider didn’t respond in time. Try again, or keep using local retrieval.';
      case 'unauthorized':
        return 'Sign in under Sync & Account to use Cloud Graph RAG.';
      case 'not_configured':
        return 'Cloud Graph RAG isn’t configured in this build. Local retrieval still works.';
      case 'payload_too_large':
      case 'too_many_chunks':
      case 'chunk_too_large':
      case 'invalid_total_chunks':
        return 'This document is too large for one cloud indexing request.';
      case 'consent_required':
        return 'Confirm consent before indexing this document in the cloud workspace.';
      case 'invalid_query':
        return 'Enter a cloud search query (up to 500 characters).';
      case 'invalid_question':
        return 'Enter a question (up to 2,000 characters).';
      case 'invalid_mode':
      case 'invalid_filters':
      case 'invalid_limit':
        return 'Those cloud retrieval options aren’t valid. Try resetting the filters.';
      default:
        return 'Cloud Graph RAG request failed. Check your connection and try again.';
    }
  }
  return 'Cloud Graph RAG request failed. Check your connection and try again.';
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

function asDateMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function asFormat(value: unknown): DocumentFormat {
  return (
    ['pdf', 'epub', 'markdown', 'html', 'docx', 'text', 'image'].includes(
      typeof value === 'string' ? value : '',
    )
      ? value
      : 'pdf'
  ) as DocumentFormat;
}

function asIndexStatus(value: unknown): CloudIndexStatus {
  return value === 'indexing' || value === 'ready' || value === 'error'
    ? value
    : 'idle';
}

export function parseCloudUsage(raw: unknown): CloudUsage | null {
  const record = asRecord(raw);
  if (!record) return null;
  const used = asNullableNumber(record.used);
  const limit = asNullableNumber(record.limit);
  const remaining = asNullableNumber(record.remaining);
  const periodStart = asString(record.periodStart ?? record.period_start);
  if (used === null || limit === null || remaining === null || !periodStart) {
    return null;
  }
  return { used, limit, remaining, periodStart };
}

export function parseCloudIndexMeta(raw: unknown): CloudIndexMeta | null {
  const record = asRecord(raw);
  if (!record) return null;
  const workspaceId = asString(record.workspaceId ?? record.workspace_id);
  if (!workspaceId) return null;
  return {
    workspaceId,
    status: asIndexStatus(record.status),
    indexVersion: asNumber(record.indexVersion ?? record.index_version, 1),
    chunkerVersion: asNumber(record.chunkerVersion ?? record.chunker_version, 1),
    embeddingModel: asString(record.embeddingModel ?? record.embedding_model),
    embeddingDim: asNumber(record.embeddingDim ?? record.embedding_dim),
    extractionModel: asString(record.extractionModel ?? record.extraction_model),
    communityModel: asString(record.communityModel ?? record.community_model),
    rerankerModel: asString(record.rerankerModel ?? record.reranker_model),
    documentCount: asNumber(record.documentCount ?? record.document_count),
    chunkCount: asNumber(record.chunkCount ?? record.chunk_count),
    entityCount: asNumber(record.entityCount ?? record.entity_count),
    relationCount: asNumber(record.relationCount ?? record.relation_count),
    communityCount: asNumber(record.communityCount ?? record.community_count),
    builtAt: asDateMs(record.builtAt ?? record.built_at),
    updatedAt: asDateMs(record.updatedAt ?? record.updated_at),
    error: asNullableString(record.error),
  };
}

function parseCloudDocumentState(raw: unknown): CloudDocumentState | null {
  const record = asRecord(raw);
  if (!record) return null;
  const documentHash = asString(record.documentHash ?? record.document_hash);
  if (!documentHash) return null;
  const rawStatus = asString(record.status);
  const status =
    rawStatus === 'pending' ||
    rawStatus === 'indexing' ||
    rawStatus === 'indexed' ||
    rawStatus === 'error'
      ? rawStatus
      : 'not_indexed';
  return {
    documentHash,
    format: asFormat(record.format),
    title: asString(record.title),
    author: asString(record.author),
    tags: Array.isArray(record.tags)
      ? record.tags.filter((tag): tag is string => typeof tag === 'string')
      : [],
    status,
    enabled: asBool(record.enabled),
    chunkCount: asNumber(record.chunkCount ?? record.chunk_count),
    consentedAt: asDateMs(record.consentedAt ?? record.consented_at),
    indexedAt: asDateMs(record.indexedAt ?? record.indexed_at),
    error: asNullableString(record.error),
  };
}

function parseAnchor(raw: unknown, fallbackDocumentHash: string): CloudAnchor {
  const record = asRecord(raw);
  return {
    documentHash: asString(record?.documentHash ?? record?.document_hash, fallbackDocumentHash),
    chapterId: asNullableString(record?.chapterId ?? record?.chapter_id),
    paragraphId: asNullableString(record?.paragraphId ?? record?.paragraph_id),
    blockId: asNullableString(record?.blockId ?? record?.block_id),
    page: asNullableNumber(record?.page),
  };
}

function parseSignals(
  raw: unknown,
  nestedRanks?: unknown,
  nestedScores?: unknown,
): CloudRetrieveSignals {
  const record = asRecord(raw);
  const ranks = asRecord(nestedRanks);
  const scores = asRecord(nestedScores);
  return {
    lexicalRank: asNullableNumber(
      record?.lexicalRank ?? record?.lexical_rank ?? ranks?.lexical,
    ),
    vectorRank: asNullableNumber(
      record?.vectorRank ?? record?.vector_rank ?? ranks?.vector,
    ),
    graphRank: asNullableNumber(
      record?.graphRank ?? record?.graph_rank ?? ranks?.graph,
    ),
    communityRank: asNullableNumber(
      record?.communityRank ?? record?.community_rank ?? ranks?.community,
    ),
    lexicalScore: asNumber(
      record?.lexicalScore ?? record?.lexical_score ?? scores?.lexical,
    ),
    vectorScore: asNumber(
      record?.vectorScore ?? record?.vector_score ?? scores?.vector,
    ),
    graphScore: asNumber(
      record?.graphScore ?? record?.graph_score ?? scores?.graph,
    ),
    communityScore: asNumber(
      record?.communityScore ?? record?.community_score ?? scores?.community,
    ),
  };
}

function parseRetrieveResult(raw: unknown): CloudRetrieveResult | null {
  const record = asRecord(raw);
  if (!record) return null;
  const documentHash = asString(record.documentHash ?? record.document_hash);
  if (!documentHash) return null;
  const chapterId = asNullableString(record.chapterId ?? record.chapter_id);
  const paragraphId = asNullableString(record.paragraphId ?? record.paragraph_id);
  const blockId = asNullableString(record.blockId ?? record.block_id);
  const pageStart = asNullableNumber(record.pageStart ?? record.page_start);
  const pageEnd = asNullableNumber(record.pageEnd ?? record.page_end);
  const anchor = parseAnchor(record.anchor, documentHash);
  return {
    chunkId: asString(record.chunkId ?? record.chunk_id),
    documentHash,
    title: asString(record.title, 'Untitled'),
    format: asFormat(record.format),
    tags: Array.isArray(record.tags)
      ? record.tags.filter((tag): tag is string => typeof tag === 'string')
      : [],
    chapterId,
    chapterTitle: asNullableString(record.chapterTitle ?? record.chapter_title),
    paragraphId,
    blockId,
    pageStart,
    pageEnd,
    section: asNullableString(record.section),
    snippet: asString(record.snippet),
    score: asNumber(record.score),
    rrfScore: asNumber(record.rrfScore ?? record.rrf_score),
    signals: parseSignals(record.signals, record.ranks, record.scores),
    anchor: {
      documentHash: anchor.documentHash || documentHash,
      chapterId: anchor.chapterId ?? chapterId,
      paragraphId: anchor.paragraphId ?? paragraphId,
      blockId: anchor.blockId ?? blockId,
      page: anchor.page ?? pageStart,
    },
    url: asString(record.url),
  };
}

function parseRelatedEntity(raw: unknown): CloudRelatedEntity | null {
  const record = asRecord(raw);
  if (!record) return null;
  const name = asString(record.name);
  const id = asString(record.id) || name;
  if (!id || !name) return null;
  return {
    id,
    name,
    kind: asString(record.kind, 'concept'),
    score: asNumber(record.score),
    occurrences: asNumber(record.occurrences ?? record.mentionCount ?? record.mention_count),
    documentHashes: Array.isArray(record.documentHashes ?? record.document_hashes)
      ? ((record.documentHashes ?? record.document_hashes) as unknown[]).filter(
          (item): item is string => typeof item === 'string',
        )
      : [],
  };
}

function parseEvidence(raw: unknown): CloudRelationEvidence {
  const record = asRecord(raw);
  return {
    chunkId: asNullableString(record?.chunkId ?? record?.chunk_id),
    documentHash: asNullableString(record?.documentHash ?? record?.document_hash),
    snippet: asNullableString(record?.snippet),
    anchor: record?.anchor
      ? parseAnchor(record.anchor, asString(record?.documentHash ?? record?.document_hash))
      : null,
  };
}

function parseRelation(raw: unknown): CloudRelation | null {
  const record = asRecord(raw);
  if (!record) return null;
  const fromEntityId = asString(record.fromEntityId ?? record.from_entity_id);
  const toEntityId = asString(record.toEntityId ?? record.to_entity_id);
  const fromEntityName = asString(record.fromEntityName ?? record.from_entity_name);
  const toEntityName = asString(record.toEntityName ?? record.to_entity_name);
  const kind = asString(record.kind, 'related_to');
  const id =
    asString(record.id) ||
    `${fromEntityId || fromEntityName}|${kind}|${toEntityId || toEntityName}`;
  if (!fromEntityId && !fromEntityName && !toEntityId && !toEntityName) return null;
  return {
    id,
    fromEntityId,
    fromEntityName,
    toEntityId,
    toEntityName,
    kind,
    weight: asNumber(record.weight, 1),
    evidence: Array.isArray(record.evidence)
      ? record.evidence.map(parseEvidence)
      : [],
  };
}

function parseCommunity(raw: unknown): CloudCommunity | null {
  const record = asRecord(raw);
  if (!record) return null;
  const title = asString(record.title || record.key);
  const id = asString(record.id) || `community:${asString(record.key) || title}`;
  if (!id) return null;
  return {
    id,
    level: asNumber(record.level),
    title: asString(record.title || record.key),
    summary: asString(record.summary),
    memberCount: asNumber(record.memberCount ?? record.member_count),
    score: asNumber(record.score),
    model: asString(record.model),
    modelVersion: asString(record.modelVersion ?? record.model_version),
  };
}

function parseGraphPath(raw: unknown): CloudGraphPath | null {
  const record = asRecord(raw);
  if (!record) return null;
  const seedEntityId = asString(record.seedEntityId ?? record.seed_entity_id);
  const seedName = asString(record.seedName ?? record.seed_name);
  const fallbackId = `path:${asString(record.chunkId ?? record.chunk_id)}:${seedEntityId || seedName}`;
  const steps = Array.isArray(record.steps) ? record.steps : null;
  if (steps) {
    const relations = steps
      .map((entry) => {
        const item = asRecord(entry);
        if (!item) return null;
        const fromEntityId = asString(item.fromEntityId ?? item.from_entity_id);
        const toEntityId = asString(item.toEntityId ?? item.to_entity_id);
        const fromName = asString(item.fromEntityName ?? item.from_entity_name);
        const toName = asString(item.toEntityName ?? item.to_entity_name);
        const kind = asString(item.kind, 'related_to');
        return {
          id: `${fromEntityId || fromName}|${kind}|${toEntityId || toName}`,
          kind,
          label: asString(item.label || kind, kind.replace(/_/g, ' ')),
          fromEntityId,
          toEntityId,
          fromName,
          toName,
          evidence: Array.isArray(item.evidence)
            ? item.evidence.map(parseEvidence)
            : [],
        };
      })
      .filter(
        (item): item is CloudGraphPath['relations'][number] => item !== null,
      );
    const entityMap = new Map<string, { id: string; name: string; kind: string }>();
    for (const relation of relations) {
      const fromKey = relation.fromEntityId || relation.fromName;
      if (fromKey && !entityMap.has(fromKey)) {
        entityMap.set(fromKey, {
          id: relation.fromEntityId,
          name: relation.fromName || relation.fromEntityId,
          kind: 'concept',
        });
      }
      const toKey = relation.toEntityId || relation.toName;
      if (toKey && !entityMap.has(toKey)) {
        entityMap.set(toKey, {
          id: relation.toEntityId,
          name: relation.toName || relation.toEntityId,
          kind: 'concept',
        });
      }
    }
    const entities = [...entityMap.values()];
    return {
      id: asString(record.id) || fallbackId,
      seedEntityId: seedEntityId || relations[0]?.fromEntityId || '',
      seedName: seedName || relations[0]?.fromName || entities[0]?.name || '',
      entities,
      relations,
    };
  }
  const entities = Array.isArray(record.entities)
    ? record.entities
        .map((entry) => {
          const item = asRecord(entry);
          const entityId = asString(item?.id);
          if (!entityId) return null;
          return {
            id: entityId,
            name: asString(item?.name),
            kind: asString(item?.kind, 'concept'),
          };
        })
        .filter((item): item is { id: string; name: string; kind: string } => item !== null)
    : [];
  const relations = Array.isArray(record.relations)
    ? record.relations
        .map((entry) => {
          const item = asRecord(entry);
          const relationId = asString(item?.id);
          if (!relationId) return null;
          return {
            id: relationId,
            kind: asString(item?.kind, 'related_to'),
            label: asString(item?.label || item?.kind, 'related to'),
            fromEntityId: asString(item?.fromEntityId ?? item?.from_entity_id),
            toEntityId: asString(item?.toEntityId ?? item?.to_entity_id),
            fromName: asString(item?.fromName ?? item?.from_name),
            toName: asString(item?.toName ?? item?.to_name),
            evidence: Array.isArray(item?.evidence)
              ? item.evidence.map(parseEvidence)
              : [],
          };
        })
        .filter(
          (
            item,
          ): item is CloudGraphPath['relations'][number] => item !== null,
        )
    : [];
  return {
    id: asString(record.id) || fallbackId,
    seedEntityId,
    seedName,
    entities,
    relations,
  };
}

function parseCapabilities(raw: unknown): CloudRetrieveCapabilities {
  const record = asRecord(raw);
  return {
    lexical: record ? asBool(record.lexical) : true,
    vector: record ? asBool(record.vector) : false,
    graph: record ? asBool(record.graph) : false,
    community: record ? asBool(record.community) : false,
    rerank: record ? asBool(record.rerank) : false,
    answers: record ? asBool(record.answers) : false,
  };
}

function parseTimings(raw: unknown): CloudRetrieveResponse['timings'] {
  const record = asRecord(raw);
  return {
    totalMs: asNumber(record?.totalMs ?? record?.total_ms),
    embeddingMs: asNumber(
      record?.embeddingMs ?? record?.embedding_ms ?? record?.embedMs ?? record?.embed_ms,
    ),
    retrievalMs: asNumber(
      record?.retrievalMs ?? record?.retrieval_ms ?? record?.retrieveMs ?? record?.retrieve_ms,
    ),
    rerankMs: asNumber(record?.rerankMs ?? record?.rerank_ms),
  };
}

export function parseCloudRetrieveResponse(raw: unknown): CloudRetrieveResponse {
  const record = asRecord(raw) ?? {};
  const results = Array.isArray(record.results)
    ? record.results
        .map(parseRetrieveResult)
        .filter((item): item is CloudRetrieveResult => item !== null)
    : [];
  return {
    query: asString(record.query),
    mode: record.mode === 'global' ? 'global' : 'local',
    results,
    relatedEntities: Array.isArray(record.relatedEntities ?? record.related_entities)
      ? ((record.relatedEntities ?? record.related_entities) as unknown[])
          .map(parseRelatedEntity)
          .filter((item): item is CloudRelatedEntity => item !== null)
      : [],
    relations: Array.isArray(record.relations)
      ? record.relations
          .map(parseRelation)
          .filter((item): item is CloudRelation => item !== null)
      : [],
    communities: Array.isArray(record.communities)
      ? record.communities
          .map(parseCommunity)
          .filter((item): item is CloudCommunity => item !== null)
      : [],
    graphPaths: Array.isArray(record.graphPaths ?? record.graph_paths)
      ? ((record.graphPaths ?? record.graph_paths) as unknown[])
          .map(parseGraphPath)
          .filter((item): item is CloudGraphPath => item !== null)
      : [],
    capabilities: parseCapabilities(record.capabilities),
    warnings: Array.isArray(record.warnings)
      ? record.warnings.filter((item): item is string => typeof item === 'string')
      : [],
    index: parseCloudIndexMeta(record.index ?? record.meta),
    usage: parseCloudUsage(record.usage),
    timings: parseTimings(record.timings),
    reranker: record.reranker === 'provider' ? 'provider' : record.reranker === 'local' ? 'local' : 'none',
  };
}

function parseCitation(raw: unknown): CloudCitation | null {
  const record = asRecord(raw);
  if (!record) return null;
  const documentHash = asString(record.documentHash ?? record.document_hash);
  const number = asNumber(record.number);
  if (!documentHash || number <= 0) return null;
  return {
    number,
    label: asString(record.label),
    documentHash,
    title: asString(record.title, 'Untitled'),
    format: asFormat(record.format),
    chapterId: asNullableString(record.chapterId ?? record.chapter_id),
    chapterTitle: asNullableString(record.chapterTitle ?? record.chapter_title),
    paragraphId: asNullableString(record.paragraphId ?? record.paragraph_id),
    blockId: asNullableString(record.blockId ?? record.block_id),
    page: asNullableNumber(record.page),
    section: asNullableString(record.section),
    anchor: parseAnchor(record.anchor, documentHash),
    url: asString(record.url),
  };
}

export function parseCloudAskResponse(raw: unknown): CloudAskResponse {
  const record = asRecord(raw) ?? {};
  return {
    answer: asString(record.answer),
    grounded: asBool(record.grounded),
    refusal: asBool(record.refusal),
    ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
    citations: Array.isArray(record.citations)
      ? record.citations
          .map(parseCitation)
          .filter((item): item is CloudCitation => item !== null)
      : [],
    usage: parseCloudUsage(record.usage),
    mode: record.mode === 'global' ? 'global' : 'local',
    timings: {
      totalMs: asNumber(asRecord(record.timings)?.totalMs ?? asRecord(record.timings)?.total_ms),
      embeddingMs: asNumber(
        asRecord(record.timings)?.embeddingMs ??
          asRecord(record.timings)?.embedding_ms ??
          asRecord(record.timings)?.embedMs ??
          asRecord(record.timings)?.embed_ms,
      ),
      retrievalMs: asNumber(
        asRecord(record.timings)?.retrievalMs ??
          asRecord(record.timings)?.retrieval_ms ??
          asRecord(record.timings)?.retrieveMs ??
          asRecord(record.timings)?.retrieve_ms,
      ),
      providerMs: asNumber(
        asRecord(record.timings)?.providerMs ??
          asRecord(record.timings)?.provider_ms ??
          asRecord(record.timings)?.chatMs ??
          asRecord(record.timings)?.chat_ms,
      ),
    },
    index: parseCloudIndexMeta(record.index ?? record.meta),
    capabilities: record.capabilities ? parseCapabilities(record.capabilities) : null,
    warnings: Array.isArray(record.warnings)
      ? record.warnings.filter((item): item is string => typeof item === 'string')
      : [],
  };
}

function parseIngestResponse(raw: unknown, request: CloudIngestRequest): CloudIngestResponse {
  const record = asRecord(raw) ?? {};
  const statusRaw = asString(record.status);
  const status: CloudIngestResponse['status'] =
    statusRaw === 'deleted' || statusRaw === 'indexing' ? statusRaw : 'indexed';
  const warnings = Array.isArray(record.warnings)
    ? record.warnings.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    status,
    documentHash: asString(record.documentHash ?? record.document_hash, request.documentHash),
    chunkCount: asNumber(record.chunkCount ?? record.chunk_count, request.totalChunks),
    embeddedChunks: asNumber(record.embeddedChunks ?? record.embedded_chunks),
    entityCount: asNumber(record.entityCount ?? record.entity_count),
    relationCount: asNumber(record.relationCount ?? record.relation_count),
    communityCount: asNumber(record.communityCount ?? record.community_count),
    skipped: asBool(record.skipped),
    indexedAt: asDateMs(record.indexedAt ?? record.indexed_at),
    ...(record.removed === true ? { removed: true } : {}),
    warnings,
    document: parseCloudDocumentState(record.document),
    index: parseCloudIndexMeta(record.index ?? record.meta),
  };
}

export interface CloudKnowledgeGatewayDeps {
  fetchImpl?: typeof fetch;
  getSessionToken?: () => Promise<string | null>;
  getConfig?: () => SupabaseRuntimeConfig;
  ensureWorkspace?: () => Promise<string>;
}

export interface CloudKnowledgeGateway {
  ensureWorkspace(): Promise<string>;
  status(workspaceId: string): Promise<CloudStatusResponse>;
  ingest(request: CloudIngestRequest): Promise<CloudIngestResponse>;
  remove(workspaceId: string, documentHash: string): Promise<CloudIngestResponse>;
  retrieve(request: CloudRetrieveRequest): Promise<CloudRetrieveResponse>;
  ask(request: CloudAskRequest): Promise<CloudAskResponse>;
}

export class SupabaseCloudKnowledgeGateway implements CloudKnowledgeGateway {
  private readonly deps: CloudKnowledgeGatewayDeps;

  constructor(deps: CloudKnowledgeGatewayDeps = {}) {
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

  async ensureWorkspace(): Promise<string> {
    if (this.deps.ensureWorkspace) return this.deps.ensureWorkspace();
    const client = getSupabaseClient();
    if (!client) {
      throw new CloudKnowledgeException(
        'Cloud Graph RAG is not configured in this build.',
        'not_configured',
      );
    }
    try {
      const { data, error } = await client.rpc('ensure_personal_workspace');
      if (!error && typeof data === 'string' && data.length > 0) return data;
      const { data: rows, error: listError } = await client
        .from('workspaces')
        .select('id')
        .limit(1);
      if (listError) throw listError;
      const first = Array.isArray(rows) ? asRecord(rows[0] ?? null) : null;
      const id = asString(first?.id);
      if (id) return id;
      throw new Error('workspace_missing');
    } catch (error) {
      if (error instanceof CloudKnowledgeException) throw error;
      throw new CloudKnowledgeException(
        'Could not resolve your cloud workspace. Check your connection and try again.',
        'network_error',
      );
    }
  }

  private async invoke(
    functionName: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const config = this.config();
    if (!config.configured) {
      throw new CloudKnowledgeException(
        'Cloud Graph RAG is not configured in this build.',
        'not_configured',
      );
    }
    const token = await this.sessionToken();
    if (!token) {
      throw new CloudKnowledgeException(
        'Sign in under Sync & Account to use Cloud Graph RAG.',
        'unauthorized',
        401,
      );
    }
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${config.url}/functions/v1/${functionName}`, {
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
      throw new CloudKnowledgeException(
        'Cloud Graph RAG request failed. Check your connection and try again.',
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
      const usage = parseCloudUsage(parsed?.usage);
      throw new CloudKnowledgeException(
        cloudKnowledgeErrorMessage(
          new CloudKnowledgeException('', code, response.status, usage),
        ),
        code,
        response.status,
        usage,
      );
    }
    if (!parsed) {
      throw new CloudKnowledgeException(
        'The cloud Graph RAG service returned an invalid response.',
        'invalid_response',
        502,
      );
    }
    return parsed;
  }

  async status(workspaceId: string): Promise<CloudStatusResponse> {
    const data = await this.invoke('kg-ingest', {
      action: 'status',
      workspaceId,
    });
    const documents = Array.isArray(data.documents)
      ? data.documents
          .map(parseCloudDocumentState)
          .filter((item): item is CloudDocumentState => item !== null)
      : [];
    return {
      workspaceId,
      index: parseCloudIndexMeta(data.index),
      documents,
      usage: parseCloudUsage(data.usage),
    };
  }

  async ingest(request: CloudIngestRequest): Promise<CloudIngestResponse> {
    const data = await this.invoke('kg-ingest', {
      action: 'index',
      consent: true,
      workspaceId: request.workspaceId,
      documentHash: request.documentHash,
      format: request.format,
      title: request.title,
      author: request.author,
      tags: request.tags,
      contentHash: request.contentHash,
      ...(request.content !== undefined ? { content: request.content } : {}),
      chunks: request.chunks,
      totalChunks: request.totalChunks,
      reset: request.reset,
      final: request.final,
    });
    return parseIngestResponse(data, request);
  }

  async remove(
    workspaceId: string,
    documentHash: string,
  ): Promise<CloudIngestResponse> {
    const data = await this.invoke('kg-ingest', {
      action: 'delete',
      workspaceId,
      documentHash,
    });
    return parseIngestResponse(data, {
      workspaceId,
      documentHash,
      format: 'pdf',
      title: '',
      author: '',
      tags: [],
      contentHash: '',
      chunks: [],
      totalChunks: 0,
      reset: false,
      final: true,
    });
  }

  async retrieve(request: CloudRetrieveRequest): Promise<CloudRetrieveResponse> {
    const filters: Record<string, unknown> = {};
    if (request.filters?.format) filters.format = request.filters.format;
    if (request.filters?.tag) filters.tag = request.filters.tag;
    if (request.filters?.documentHashes) {
      filters.documentHashes = request.filters.documentHashes;
    }
    const data = await this.invoke('kg-retrieve', {
      workspaceId: request.workspaceId,
      query: request.query,
      mode: request.mode,
      ...(request.limit ? { limit: request.limit } : {}),
      ...(Object.keys(filters).length > 0 ? { filters } : {}),
      ...(request.rerank !== undefined ? { rerank: request.rerank } : {}),
    });
    return parseCloudRetrieveResponse(data);
  }

  async ask(request: CloudAskRequest): Promise<CloudAskResponse> {
    const filters: Record<string, unknown> = {};
    if (request.filters?.format) filters.format = request.filters.format;
    if (request.filters?.tag) filters.tag = request.filters.tag;
    if (request.filters?.documentHashes) {
      filters.documentHashes = request.filters.documentHashes;
    }
    const data = await this.invoke('kg-ask', {
      workspaceId: request.workspaceId,
      question: request.question,
      mode: request.mode,
      ...(request.limit ? { limit: request.limit } : {}),
      ...(Object.keys(filters).length > 0 ? { filters } : {}),
    });
    return parseCloudAskResponse(data);
  }
}

export function createCloudKnowledgeGateway(
  deps: CloudKnowledgeGatewayDeps = {},
): CloudKnowledgeGateway {
  return new SupabaseCloudKnowledgeGateway(deps);
}
