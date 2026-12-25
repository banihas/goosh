import type { DocumentFormat } from '../../types';

export type CloudIndexStatus = 'idle' | 'indexing' | 'ready' | 'error';
export type CloudDocumentStatus = 'not_indexed' | 'pending' | 'indexing' | 'indexed' | 'error';
export type CloudRetrieveMode = 'local' | 'global' | 'auto';

export interface CloudUsage {
  used: number;
  limit: number;
  remaining: number;
  periodStart: string;
}

export interface CloudIndexMeta {
  workspaceId: string;
  status: CloudIndexStatus;
  indexVersion: number;
  chunkerVersion: number;
  embeddingModel: string;
  embeddingDim: number;
  extractionModel: string;
  communityModel: string;
  rerankerModel: string;
  documentCount: number;
  chunkCount: number;
  entityCount: number;
  relationCount: number;
  communityCount: number;
  builtAt: number | null;
  updatedAt: number | null;
  error: string | null;
}

export interface CloudDocumentState {
  documentHash: string;
  format: DocumentFormat;
  title: string;
  author: string;
  tags: string[];
  status: CloudDocumentStatus;
  enabled: boolean;
  chunkCount: number;
  consentedAt: number | null;
  indexedAt: number | null;
  error: string | null;
}

export interface CloudIngestChunk {
  chunkIndex: number;
  content: string;
  contentHash?: string;
  tokenCount?: number;
  pageStart?: number;
  pageEnd?: number;
  chapterId?: string;
  chapterTitle?: string;
  paragraphId?: string;
  blockId?: string;
  section?: string;
  anchor?: Record<string, unknown>;
}

export interface CloudIngestRequest {
  workspaceId: string;
  documentHash: string;
  format: DocumentFormat;
  title: string;
  author: string;
  tags: string[];
  contentHash: string;
  content?: string;
  chunks: CloudIngestChunk[];
  totalChunks: number;
  reset: boolean;
  final: boolean;
}

export interface CloudIngestResponse {
  status: 'indexed' | 'indexing' | 'deleted';
  documentHash: string;
  chunkCount: number;
  embeddedChunks: number;
  entityCount: number;
  relationCount: number;
  communityCount: number;
  skipped: boolean;
  indexedAt: number | null;
  removed?: boolean;
  warnings: string[];
  document: CloudDocumentState | null;
  index: CloudIndexMeta | null;
}

export interface CloudStatusResponse {
  workspaceId: string;
  index: CloudIndexMeta | null;
  documents: CloudDocumentState[];
  usage: CloudUsage | null;
}

export interface CloudRetrieveFilters {
  format?: string;
  tag?: string;
  collection?: string;
  documentHashes?: string[];
}

export interface CloudRetrieveRequest {
  workspaceId: string;
  query: string;
  mode: CloudRetrieveMode;
  limit?: number;
  filters?: CloudRetrieveFilters;
  rerank?: boolean;
}

export interface CloudRetrieveSignals {
  lexicalRank: number | null;
  vectorRank: number | null;
  graphRank: number | null;
  communityRank: number | null;
  lexicalScore: number;
  vectorScore: number;
  graphScore: number;
  communityScore: number;
}

export interface CloudAnchor {
  documentHash: string;
  chapterId: string | null;
  paragraphId: string | null;
  blockId: string | null;
  page: number | null;
}

export interface CloudRetrieveResult {
  chunkId: string;
  documentHash: string;
  title: string;
  format: DocumentFormat;
  tags: string[];
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  blockId: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  snippet: string;
  score: number;
  rrfScore: number;
  signals: CloudRetrieveSignals;
  anchor: CloudAnchor;
  url: string;
}

export interface CloudRelatedEntity {
  id: string;
  name: string;
  kind: string;
  score: number;
  occurrences: number;
  documentHashes: string[];
}

export interface CloudRelationEvidence {
  chunkId: string | null;
  documentHash: string | null;
  snippet: string | null;
  anchor: CloudAnchor | null;
}

export interface CloudRelation {
  id: string;
  fromEntityId: string;
  fromEntityName: string;
  toEntityId: string;
  toEntityName: string;
  kind: string;
  weight: number;
  evidence: CloudRelationEvidence[];
}

export interface CloudCommunity {
  id: string;
  level: number;
  title: string;
  summary: string;
  memberCount: number;
  score: number;
  model: string;
  modelVersion: string;
}

export interface CloudGraphPath {
  id: string;
  seedEntityId: string;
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
    evidence: CloudRelationEvidence[];
  }>;
}

export interface CloudRetrieveCapabilities {
  lexical: boolean;
  vector: boolean;
  graph: boolean;
  community: boolean;
  rerank: boolean;
  answers: boolean;
}

export interface CloudRetrieveResponse {
  query: string;
  mode: 'local' | 'global';
  results: CloudRetrieveResult[];
  relatedEntities: CloudRelatedEntity[];
  relations: CloudRelation[];
  communities: CloudCommunity[];
  graphPaths: CloudGraphPath[];
  capabilities: CloudRetrieveCapabilities;
  warnings: string[];
  index: CloudIndexMeta | null;
  usage: CloudUsage | null;
  timings: { totalMs: number; embeddingMs: number; retrievalMs: number; rerankMs: number };
  reranker: 'provider' | 'local' | 'none';
}

export interface CloudAskRequest {
  workspaceId: string;
  question: string;
  mode: CloudRetrieveMode;
  filters?: CloudRetrieveFilters;
  limit?: number;
}

export interface CloudCitation {
  number: number;
  label: string;
  documentHash: string;
  title: string;
  format: DocumentFormat;
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  blockId: string | null;
  page: number | null;
  section: string | null;
  anchor: CloudAnchor;
  url: string;
}

export interface CloudAskResponse {
  answer: string;
  grounded: boolean;
  refusal: boolean;
  reason?: string;
  citations: CloudCitation[];
  usage: CloudUsage | null;
  mode: 'local' | 'global';
  timings: { totalMs: number; embeddingMs: number; retrievalMs: number; providerMs: number };
  index: CloudIndexMeta | null;
  capabilities: CloudRetrieveCapabilities | null;
  warnings: string[];
}
