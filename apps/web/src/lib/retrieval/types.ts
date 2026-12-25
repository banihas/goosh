import type {
  DocumentFormat,
  GraphEntityKind,
  GraphEvidenceItem,
  GraphRelationKind,
  StoredChapter,
} from '../../types';
import type { SearchMatchRange, NormalizedSearchFilters } from '../search/types';

/** Bumped whenever derived retrieval chunks change shape or semantics. */
export const RETRIEVAL_INDEX_VERSION = 1;
export const RETRIEVAL_CHUNKER_VERSION = 1;

export interface RetrievalChunk {
  /** Stable within a document+anchor; survives content edits at the same anchor. */
  id: string;
  documentId: string;
  chapterId: string;
  chapterTitle: string;
  /** First paragraph that contributes new text to this chunk. */
  paragraphId: string;
  /** Every paragraph that contributes new text to this chunk, in order. */
  paragraphIds: string[];
  blockId?: string;
  /** Global chunk order within the document (0-based, deterministic). */
  orderIndex: number;
  pageStart: number;
  pageEnd: number;
  /** Character offsets in the document's normalized plain text. */
  startOffset: number;
  endOffset: number;
  text: string;
  contentHash: string;
  tokenCount: number;
  charCount: number;
  chunkerVersion: number;
}

/** Normalized, int8-quantized embedding stored per chunk. */
export interface RetrievalVectorRow {
  chunkId: string;
  documentId: string;
  contentHash: string;
  modelId: string;
  modelVersion: string;
  dim: number;
  /** Dequantization scale: value ≈ vector[i] * scale. */
  scale: number;
  /** Signed 8-bit quantized, unit-normalized embedding. */
  vector: Int8Array;
}

export interface EmbeddingModelFile {
  path: string;
  size: number;
  sha256: string;
}

export interface EmbeddingModelSpec {
  id: string;
  name: string;
  /** Pinned Hugging Face commit revision. */
  revision: string;
  version: string;
  dim: number;
  dtype: 'q8';
  sizeBytes: number;
  license: string;
  /** Files fetched once on explicit opt-in; hashes verified before caching. */
  files: EmbeddingModelFile[];
}

export interface RetrievalMeta {
  version: number;
  chunkerVersion: number;
  modelId: string | null;
  modelDim: number | null;
  modelVersion: string | null;
  builtAt: number | null;
  updatedAt: number;
  counts: {
    documents: number;
    chunks: number;
    embeddedChunks: number;
  };
  /** Per-document content signature used to detect edit/reimport drift. */
  docSignatures: Record<string, string>;
}

export type RetrievalIndexState =
  | 'idle'
  | 'loading'
  | 'indexing'
  | 'ready'
  | 'error';

export type RetrievalSemanticState =
  | 'disabled'
  | 'downloading'
  | 'loading'
  | 'indexing'
  | 'enabled'
  | 'error';

export interface RetrievalSemanticStatus {
  state: RetrievalSemanticState;
  modelCached: boolean;
  model: EmbeddingModelSpec;
  download: {
    loadedBytes: number;
    totalBytes: number;
    progress: number;
  };
  embed: {
    embeddedChunks: number;
    totalChunks: number;
    pendingChunks: number;
    progress: number;
    indexing: boolean;
  };
  device: string | null;
  error: string | null;
  warning: string | null;
}

export interface RetrievalStatusSnapshot {
  index: {
    state: RetrievalIndexState;
    version: number;
    chunkerVersion: number;
    documents: number;
    indexedDocuments: number;
    chunks: number;
    embeddedChunks: number;
    pendingChunks: number;
    progress: number;
    indexing: boolean;
    cancellable: boolean;
    error: string | null;
    updatedAt: number | null;
  };
  semantic: RetrievalSemanticStatus;
  model: {
    id: string;
    name: string;
    dim: number;
    revision: string;
    version: string;
    sizeBytes: number;
    license: string;
  } | null;
}

export interface RetrievalDocumentMeta {
  id: string;
  title: string;
  format: DocumentFormat;
  tags: string[];
  collections: string[];
  updatedAt: number;
}

export interface RetrievalFilters {
  format?: DocumentFormat | string | Array<DocumentFormat | string>;
  tag?: string | string[];
  collection?: string | string[];
  /** Restrict retrieval to one document. */
  documentId?: string;
}

export interface RetrievalRequest {
  query: string;
  filters?: RetrievalFilters;
  limit?: number;
}

export type RetrievalCapabilityReason =
  | 'available'
  | 'model-not-enabled'
  | 'model-downloading'
  | 'model-error'
  | 'embedding-error'
  | 'indexing'
  | 'no-vectors'
  | 'graph-not-ready'
  | 'graph-rebuilding'
  | 'graph-error'
  | 'lexical-error'
  | 'answers-not-configured'
  | 'not-configured';

export interface RetrievalCapabilities {
  lexical: boolean;
  semantic: boolean;
  graph: boolean;
  answers: boolean;
  reasons: {
    lexical: RetrievalCapabilityReason;
    semantic: RetrievalCapabilityReason;
    graph: RetrievalCapabilityReason;
    answers: RetrievalCapabilityReason;
  };
}

export interface RetrievalSignals {
  lexicalRank?: number;
  vectorRank?: number;
  graphRank?: number;
  lexicalScore?: number;
  vectorScore?: number;
  graphScore?: number;
  /** Deterministic entity-overlap multiplier applied on top of RRF. */
  entityBoost?: number;
}

export interface RetrievalResultItem {
  chunkId: string;
  documentId: string;
  title: string;
  format: DocumentFormat;
  chapterId: string;
  chapterTitle: string;
  paragraphId: string;
  paragraphIds: string[];
  blockId?: string;
  pageStart: number;
  pageEnd: number;
  text: string;
  snippet: string;
  matches: SearchMatchRange[];
  signals: RetrievalSignals;
  /** Weighted Reciprocal Rank Fusion score before the entity boost. */
  rrfScore: number;
  /** Final fused score (rrfScore × entityBoost). */
  score: number;
  href: string;
  tags: string[];
}

export interface RelatedEntity {
  id: string;
  name: string;
  kind: GraphEntityKind;
  score: number;
  occurrences: number;
  documentIds: string[];
  evidence: GraphEvidenceItem[];
}

export type RelatedNoteReason =
  | 'entity'
  | 'link'
  | 'backlink'
  | 'extract'
  | 'mention'
  | 'related';

export interface RelatedNote {
  documentId: string;
  title: string;
  format: DocumentFormat | string;
  reason: RelatedNoteReason;
  score: number;
  href: string;
  snippet?: string;
}

export interface GraphPathRelation {
  id: string;
  kind: GraphRelationKind;
  label: string;
  fromEntityId: string;
  toEntityId: string;
  fromName: string;
  toName: string;
  evidence: GraphEvidenceItem[];
  evidenceHrefs: string[];
}

export interface GraphPath {
  id: string;
  seedEntityId: string;
  seedName: string;
  entities: Array<{ id: string; name: string; kind: GraphEntityKind }>;
  relations: GraphPathRelation[];
  resultChunkIds: string[];
}

export interface RrfWeights {
  lexical: number;
  vector: number;
  graph: number;
}

export interface RetrievalDiagnostics {
  timingMs: {
    total: number;
    lexical: number;
    vector: number;
    graph: number;
    fusion: number;
  };
  candidates: {
    lexical: number;
    vector: number;
    graph: number;
    fused: number;
    droppedByFilters: number;
    droppedByPerDocumentCap: number;
    droppedByBudget: number;
    droppedByLimit: number;
  };
  index: {
    state: RetrievalIndexState;
    chunks: number;
    vectors: number;
    pendingChunks: number;
  };
  semanticState: RetrievalSemanticState;
  graphState: string;
  rrf: { weights: RrfWeights; k: number };
}

export interface RetrievalResponse {
  query: string;
  normalizedTerms: string[];
  filters: NormalizedSearchFilters;
  idle: boolean;
  capabilities: RetrievalCapabilities;
  results: RetrievalResultItem[];
  relatedEntities: RelatedEntity[];
  relatedNotes: RelatedNote[];
  graphPaths: GraphPath[];
  total: number;
  truncated: boolean;
  contextChars: number;
  diagnostics: RetrievalDiagnostics;
}

export interface RetrievalBackend {
  readonly id: string;
  retrieve(request: RetrievalRequest): Promise<RetrievalResponse>;
}

export interface RetrievalChunkSource {
  documentId: string;
  chapters: StoredChapter[];
}

export type { SearchMatchRange };
