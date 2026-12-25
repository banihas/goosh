import type {
  Collection,
  CollectionDocument,
  Document,
  DocumentFormat,
  StoredChapter,
} from '../../types';
import {
  getChapters,
  getDocument,
  listCollectionDocuments,
  listCollections,
  listDocumentMetadata,
  listDocuments,
} from '../storage';
import { effectiveDocumentTags } from '../knowledge/tags';
import { normalizeFilterValue } from '../search/query';
import {
  buildDocumentChunks,
  chaptersForDocument,
  isValidRetrievalChunk,
  retrievalDocumentSignature,
} from './chunks';
import {
  EMBEDDING_MODEL_SPEC,
} from './modelSpec';
import {
  RetrievalModelManager,
  type ModelManagerLike,
  type ModelManagerSnapshot,
} from './model';
import {
  defaultRetrievalStorage,
  isValidRetrievalMeta,
  isValidVectorRow,
  type RetrievalIndexData,
  type RetrievalStorage,
} from './storage';
import {
  normalizeVector,
  quantizeVector,
  VectorMatrix,
} from './vectors';
import {
  RETRIEVAL_CHUNKER_VERSION,
  RETRIEVAL_INDEX_VERSION,
  type EmbeddingModelSpec,
  type RetrievalChunk,
  type RetrievalDocumentMeta,
  type RetrievalIndexState,
  type RetrievalMeta,
  type RetrievalSemanticState,
  type RetrievalStatusSnapshot,
  type RetrievalVectorRow,
} from './types';

export interface RetrievalDocumentSource {
  listDocuments(): Promise<Document[]>;
  /** Lightweight metadata listing; falls back to `listDocuments`. */
  listDocumentMetadata?(): Promise<Document[]>;
  getDocument?(documentId: string): Promise<Document | undefined>;
  getChapters(documentId: string): Promise<StoredChapter[]>;
  listCollections(): Promise<Collection[]>;
  listCollectionDocuments(): Promise<CollectionDocument[]>;
}

const DEFAULT_SOURCE: RetrievalDocumentSource = {
  listDocuments: () => listDocuments(),
  listDocumentMetadata: () => listDocumentMetadata(),
  getDocument: (documentId) => getDocument(documentId),
  getChapters: (documentId) => getChapters(documentId),
  listCollections: () => listCollections(),
  listCollectionDocuments: () => listCollectionDocuments(),
};

export interface RetrievalIndexServiceOptions {
  storage?: RetrievalStorage;
  source?: RetrievalDocumentSource;
  modelManager?: ModelManagerLike;
  modelSpec?: EmbeddingModelSpec;
  chunkerVersion?: number;
  batchSize?: number;
  /** Pending-passage threshold above which status carries a large-library notice. */
  pendingWarningThreshold?: number;
  now?: () => number;
}

interface VectorModel {
  id: string;
  version: string;
  dim: number;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return fallback;
}

function isAbortLike(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || /cancel/i.test(error.message))
  );
}

function chunksEquivalent(a: RetrievalChunk, b: RetrievalChunk): boolean {
  return (
    a.id === b.id &&
    a.contentHash === b.contentHash &&
    a.orderIndex === b.orderIndex &&
    a.chapterId === b.chapterId &&
    a.chapterTitle === b.chapterTitle &&
    a.paragraphId === b.paragraphId &&
    a.blockId === b.blockId &&
    a.pageStart === b.pageStart &&
    a.pageEnd === b.pageEnd &&
    a.startOffset === b.startOffset &&
    a.endOffset === b.endOffset &&
    a.text === b.text &&
    a.tokenCount === b.tokenCount &&
    a.charCount === b.charCount &&
    a.paragraphIds.join('\u0000') === b.paragraphIds.join('\u0000')
  );
}

function chunkListsEqual(a: RetrievalChunk[], b: RetrievalChunk[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!chunksEquivalent(a[i], b[i])) return false;
  }
  return true;
}

export class RetrievalIndexService {
  private readonly storage: RetrievalStorage;
  private readonly source: RetrievalDocumentSource;
  private readonly modelManager: ModelManagerLike;
  private readonly spec: EmbeddingModelSpec;
  private readonly chunkerVersion: number;
  private readonly batchSize: number;
  private readonly pendingWarningThreshold: number;
  private readonly now: () => number;

  private readyPromise: Promise<void> | null = null;
  private ready = false;
  private queue: Promise<void> = Promise.resolve();
  private modelBootstrap: Promise<void> | null = null;

  private chunksByDocument = new Map<string, RetrievalChunk[]>();
  private chunkById = new Map<string, RetrievalChunk>();
  private vectors = new Map<string, RetrievalVectorRow>();
  private docSignatures = new Map<string, string>();
  private embeddedCount = 0;
  private vectorModel: VectorModel | null = null;
  private builtAt: number | null = null;
  private indexUpdatedAt: number | null = null;
  private vectorMatrix: VectorMatrix | null = null;
  private vectorMatrixDirty = true;

  private anchorsDirty = true;
  private paragraphToChunk = new Map<string, RetrievalChunk>();
  private blockToChunk = new Map<string, RetrievalChunk>();
  private chapterFirstChunk = new Map<string, RetrievalChunk>();
  private documentFirstChunk = new Map<string, RetrievalChunk>();

  private chunkIndexing = false;
  private chunkIndexProgress = 0;
  private indexError: string | null = null;
  private embedError: string | null = null;
  private embeddingRunning = false;
  private embeddingPromise: Promise<void> | null = null;
  private embedRerunRequested = false;
  private embedCancelRequested = false;
  private embedGeneration = 0;
  private embedAbort: AbortController | null = null;

  private status: RetrievalStatusSnapshot;
  private listeners = new Set<() => void>();
  private readonly modelUnsubscribe: () => void;

  constructor(options: RetrievalIndexServiceOptions = {}) {
    this.storage = options.storage ?? defaultRetrievalStorage();
    this.source = options.source ?? DEFAULT_SOURCE;
    this.spec = options.modelSpec ?? EMBEDDING_MODEL_SPEC;
    this.modelManager =
      options.modelManager ??
      new RetrievalModelManager({ spec: this.spec });
    this.chunkerVersion = options.chunkerVersion ?? RETRIEVAL_CHUNKER_VERSION;
    this.batchSize = Math.max(1, Math.floor(options.batchSize ?? 8));
    this.pendingWarningThreshold = Math.max(
      1,
      options.pendingWarningThreshold ?? 10_000,
    );
    this.now = options.now ?? (() => Date.now());
    this.status = this.computeStatus();
    this.modelUnsubscribe = this.modelManager.subscribe(() => {
      this.publish();
    });
  }

  /* ---------- Status & subscriptions ---------- */

  getStatus(): RetrievalStatusSnapshot {
    return this.status;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private computeStatus(): RetrievalStatusSnapshot {
    const model: ModelManagerSnapshot = this.modelManager.getSnapshot();
    const totalChunks = this.chunkById.size;
    const embeddedChunks = Math.min(this.embeddedCount, totalChunks);
    const pendingChunks = Math.max(0, totalChunks - embeddedChunks);
    let semanticState: RetrievalSemanticState = 'disabled';
    if (model.state === 'downloading') semanticState = 'downloading';
    else if (model.state === 'loading') semanticState = 'loading';
    else if (model.state === 'error') semanticState = 'error';
    else if (model.state === 'enabled') {
      semanticState = this.embeddingRunning ? 'indexing' : 'enabled';
    }
    let indexState: RetrievalIndexState = 'idle';
    if (this.indexError) indexState = 'error';
    else if (this.chunkIndexing || this.embeddingRunning) indexState = 'indexing';
    else if (this.ready) indexState = 'ready';
    else if (this.readyPromise) indexState = 'loading';
    const indexing = this.chunkIndexing || this.embeddingRunning;
    const cancellable =
      model.state === 'downloading' ||
      model.state === 'loading' ||
      this.embeddingRunning;
    const embedProgress =
      totalChunks > 0 ? embeddedChunks / totalChunks : 1;
    const indexProgress = this.chunkIndexing
      ? Math.max(0, Math.min(1, this.chunkIndexProgress))
      : embedProgress;
    const semanticEngaged = model.state === 'enabled' || model.cached;
    const warning =
      semanticEngaged && pendingChunks > this.pendingWarningThreshold
        ? `Large library: ${pendingChunks} passages are still waiting for semantic indexing.`
        : null;
    return {
      index: {
        state: indexState,
        version: RETRIEVAL_INDEX_VERSION,
        chunkerVersion: this.chunkerVersion,
        documents: this.docSignatures.size,
        indexedDocuments: this.chunksByDocument.size,
        chunks: totalChunks,
        embeddedChunks,
        pendingChunks,
        progress: indexProgress,
        indexing,
        cancellable,
        error: this.indexError,
        updatedAt: this.indexUpdatedAt,
      },
      semantic: {
        state: semanticState,
        modelCached: model.cached,
        model: this.spec,
        download: {
          loadedBytes: model.loadedBytes,
          totalBytes: model.totalBytes || this.spec.sizeBytes,
          progress: Math.max(0, Math.min(1, model.progress)),
        },
        embed: {
          embeddedChunks,
          totalChunks,
          pendingChunks,
          progress: embedProgress,
          indexing: this.embeddingRunning,
        },
        device: model.device,
        error: model.error ?? this.embedError,
        warning,
      },
      model: {
        id: this.spec.id,
        name: this.spec.name,
        dim: this.spec.dim,
        revision: this.spec.revision,
        version: this.spec.version,
        sizeBytes: this.spec.sizeBytes,
        license: this.spec.license,
      },
    };
  }

  private publish(): void {
    this.status = this.computeStatus();
    for (const listener of [...this.listeners]) listener();
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private invalidateAnchors(): void {
    this.anchorsDirty = true;
    this.vectorMatrixDirty = true;
  }

  private rebuildAnchors(): void {
    if (!this.anchorsDirty) return;
    this.paragraphToChunk.clear();
    this.blockToChunk.clear();
    this.chapterFirstChunk.clear();
    this.documentFirstChunk.clear();
    const documentIds = [...this.chunksByDocument.keys()].sort();
    for (const documentId of documentIds) {
      const chunks = this.chunksByDocument.get(documentId) ?? [];
      for (const chunk of chunks) {
        if (!this.documentFirstChunk.has(documentId)) {
          this.documentFirstChunk.set(documentId, chunk);
        }
        const chapterKey = `${documentId}\u0000${chunk.chapterId}`;
        if (!this.chapterFirstChunk.has(chapterKey)) {
          this.chapterFirstChunk.set(chapterKey, chunk);
        }
        for (const paragraphId of chunk.paragraphIds) {
          const key = `${documentId}\u0000${paragraphId}`;
          if (!this.paragraphToChunk.has(key)) {
            this.paragraphToChunk.set(key, chunk);
          }
        }
        if (chunk.blockId) {
          const key = `${documentId}\u0000${chunk.blockId}`;
          if (!this.blockToChunk.has(key)) this.blockToChunk.set(key, chunk);
        }
      }
    }
    this.anchorsDirty = false;
  }

  /* ---------- Read accessors for retrieval ---------- */

  getChunk(chunkId: string): RetrievalChunk | undefined {
    return this.chunkById.get(chunkId);
  }

  getChunksForDocument(documentId: string): RetrievalChunk[] {
    return this.chunksByDocument.get(documentId) ?? [];
  }

  getAllChunks(): RetrievalChunk[] {
    return [...this.chunkById.values()];
  }

  findChunkForAnchor(
    documentId: string,
    anchor: { paragraphId?: string; blockId?: string; chapterId?: string },
  ): RetrievalChunk | undefined {
    this.rebuildAnchors();
    if (anchor.paragraphId) {
      const found = this.paragraphToChunk.get(
        `${documentId}\u0000${anchor.paragraphId}`,
      );
      if (found) return found;
    }
    if (anchor.blockId) {
      const found = this.blockToChunk.get(`${documentId}\u0000${anchor.blockId}`);
      if (found) return found;
    }
    if (anchor.chapterId) {
      const found = this.chapterFirstChunk.get(
        `${documentId}\u0000${anchor.chapterId}`,
      );
      if (found) return found;
    }
    return this.documentFirstChunk.get(documentId);
  }

  getVectorMatrix(): VectorMatrix | null {
    if (this.vectors.size === 0) return null;
    if (!this.vectorMatrix || this.vectorMatrixDirty) {
      this.vectorMatrix = VectorMatrix.fromRows(
        [...this.vectors.values()],
        this.spec.dim,
        this.spec.id,
        this.spec.version,
      );
      this.vectorMatrixDirty = false;
    }
    return this.vectorMatrix;
  }

  getVectorCount(): number {
    return this.vectors.size;
  }

  getModelManager(): ModelManagerLike {
    return this.modelManager;
  }

  /** Model used by the current vector index, if any vectors are stored. */
  getVectorModel(): VectorModel | null {
    return this.vectorModel;
  }

  /**
   * Semantic retrieval is available only when the model is loaded and every
   * current chunk has a valid vector for the pinned model revision.
   */
  semanticCapability(): {
    available: boolean;
    reason:
      | 'available'
      | 'model-not-enabled'
      | 'model-downloading'
      | 'model-error'
      | 'indexing'
      | 'no-vectors';
  } {
    const model = this.modelManager.getSnapshot();
    if (model.state === 'downloading' || model.state === 'loading') {
      return { available: false, reason: 'model-downloading' };
    }
    if (model.state === 'error') {
      return { available: false, reason: 'model-error' };
    }
    if (model.state !== 'enabled' || !this.modelManager.getEmbedder()) {
      return { available: false, reason: 'model-not-enabled' };
    }
    const total = this.chunkById.size;
    if (total > 0 && this.embeddedCount < total) {
      return { available: false, reason: 'indexing' };
    }
    if (this.vectors.size === 0) {
      return { available: false, reason: 'no-vectors' };
    }
    return { available: true, reason: 'available' };
  }

  async embedQuery(text: string): Promise<Float32Array | null> {
    const capability = this.semanticCapability();
    if (!capability.available) return null;
    const embedder = this.modelManager.getEmbedder();
    if (!embedder) return null;
    const vectors = await embedder.embed([text]);
    if (vectors.length === 0 || vectors[0].length !== this.spec.dim) {
      throw new Error('The embedding model returned an unexpected dimension.');
    }
    return normalizeVector(vectors[0]);
  }

  /** Fresh document metadata (tags, collections) for filters & titles. */
  async getDocumentsMeta(): Promise<RetrievalDocumentMeta[]> {
    const [documents, collections, members] = await Promise.all([
      this.listMetadata(),
      this.source.listCollections().catch(() => [] as Collection[]),
      this.source.listCollectionDocuments().catch(() => [] as CollectionDocument[]),
    ]);
    const names = new Map(collections.map((collection) => [collection.id, collection.name]));
    const membership = new Map<string, string[]>();
    for (const member of members) {
      const name = names.get(member.collectionId);
      if (!name) continue;
      const list = membership.get(member.documentId) ?? [];
      list.push(name);
      membership.set(member.documentId, list);
    }
    const metas: RetrievalDocumentMeta[] = [];
    for (const document of documents) {
      if ((document.deletedAt ?? null) !== null) continue;
      const collectionsForDoc: string[] = [];
      const seen = new Set<string>();
      const add = (name: string | null | undefined) => {
        if (!name) return;
        const trimmed = name.trim();
        if (!trimmed) return;
        const key = normalizeFilterValue(trimmed);
        if (!key || seen.has(key)) return;
        seen.add(key);
        collectionsForDoc.push(trimmed);
      };
      add(document.collection ?? null);
      for (const name of membership.get(document.id) ?? []) add(name);
      metas.push({
        id: document.id,
        title: document.title ?? '',
        format: (document.format ?? 'pdf') as DocumentFormat,
        tags: effectiveDocumentTags(document),
        collections: collectionsForDoc,
        updatedAt: document.updatedAt ?? document.createdAt ?? 0,
      });
    }
    return metas;
  }

  /* ---------- Chunk helpers ---------- */

  private async listMetadata(): Promise<Document[]> {
    return this.source.listDocumentMetadata
      ? this.source.listDocumentMetadata()
      : this.source.listDocuments();
  }

  private async ensureFullDocument(document: Document): Promise<Document> {
    if (document.format !== 'markdown' || document.content !== undefined) {
      return document;
    }
    if (!this.source.getDocument) return document;
    return (await this.source.getDocument(document.id)) ?? document;
  }

  private async buildChunksFor(document: Document): Promise<RetrievalChunk[]> {
    const chapters =
      document.format === 'markdown'
        ? undefined
        : await this.source.getChapters(document.id);
    return buildDocumentChunks(
      document,
      chaptersForDocument(document, chapters),
      { chunkerVersion: this.chunkerVersion },
    );
  }

  private hasValidVector(chunk: RetrievalChunk): boolean {
    const row = this.vectors.get(chunk.id);
    return Boolean(
      row &&
        row.contentHash === chunk.contentHash &&
        row.documentId === chunk.documentId &&
        row.modelId === this.spec.id &&
        row.modelVersion === this.spec.version &&
        row.dim === this.spec.dim &&
        row.vector.length === this.spec.dim,
    );
  }

  private recountEmbedded(): void {
    let count = 0;
    for (const chunk of this.chunkById.values()) {
      if (this.hasValidVector(chunk)) count += 1;
    }
    this.embeddedCount = count;
  }

  private computeMeta(): RetrievalMeta {
    return {
      version: RETRIEVAL_INDEX_VERSION,
      chunkerVersion: this.chunkerVersion,
      modelId: this.vectorModel?.id ?? null,
      modelDim: this.vectorModel?.dim ?? null,
      modelVersion: this.vectorModel?.version ?? null,
      builtAt: this.builtAt,
      updatedAt: this.now(),
      counts: {
        documents: this.docSignatures.size,
        chunks: this.chunkById.size,
        embeddedChunks: Math.min(this.embeddedCount, this.chunkById.size),
      },
      docSignatures: Object.fromEntries(this.docSignatures),
    };
  }

  private allVectors(): RetrievalVectorRow[] {
    return [...this.vectors.values()];
  }

  /* ---------- Initialization & reconciliation ---------- */

  async ensureReady(): Promise<void> {
    if (this.ready) return;
    if (!this.readyPromise) {
      this.readyPromise = this.initialize().finally(() => {
        this.readyPromise = null;
      });
    }
    await this.readyPromise;
  }

  private async initialize(): Promise<void> {
    this.publish();
    try {
      await this.enqueue(async () => {
        await this.initializeInternal();
      });
    } catch (error) {
      this.indexError = errorMessage(
        error,
        'The local retrieval index could not be prepared.',
      );
      this.indexUpdatedAt = this.now();
    } finally {
      this.ready = true;
      this.publish();
    }
    this.modelBootstrap = this.bootstrapCachedModel();
  }

  private async initializeInternal(): Promise<void> {
    let stored: RetrievalIndexData | null = null;
    try {
      stored = await this.storage.loadIndex();
    } catch (error) {
      this.indexError = errorMessage(
        error,
        'The local retrieval index could not be read; rebuilding it.',
      );
    }

    const liveDocuments = (await this.listMetadata())
      .filter((document) => (document.deletedAt ?? null) === null)
      .sort((a, b) => a.id.localeCompare(b.id));

    const metaValid = Boolean(
      stored?.meta &&
        isValidRetrievalMeta(stored.meta) &&
        stored.meta.version === RETRIEVAL_INDEX_VERSION &&
        stored.meta.chunkerVersion === this.chunkerVersion,
    );
    const chunksValid = Boolean(
      stored &&
        Array.isArray(stored.chunks) &&
        stored.chunks.every(isValidRetrievalChunk),
    );
    const vectorsValid = Boolean(
      stored &&
        Array.isArray(stored.vectors) &&
        stored.vectors.every(isValidVectorRow),
    );
    const storedMeta = stored?.meta ?? null;
    const storedModelMatches = Boolean(
      storedMeta &&
        storedMeta.modelId === this.spec.id &&
        storedMeta.modelDim === this.spec.dim &&
        storedMeta.modelVersion === this.spec.version,
    );

    if (
      metaValid &&
      chunksValid &&
      vectorsValid &&
      stored &&
      storedMeta
    ) {
      // Adopt the persisted derived index and reconcile only drift.
      this.chunksByDocument.clear();
      this.chunkById.clear();
      this.vectors.clear();
      this.docSignatures.clear();
      for (const chunk of stored.chunks) {
        const list = this.chunksByDocument.get(chunk.documentId) ?? [];
        list.push(chunk);
        this.chunksByDocument.set(chunk.documentId, list);
        this.chunkById.set(chunk.id, chunk);
      }
      for (const list of this.chunksByDocument.values()) {
        list.sort((a, b) => a.orderIndex - b.orderIndex);
      }
      let droppedVectors = false;
      if (storedModelMatches && stored.vectors.length > 0) {
        for (const row of stored.vectors) {
          const chunk = this.chunkById.get(row.chunkId);
          if (chunk && chunk.contentHash === row.contentHash) {
            this.vectors.set(row.chunkId, row);
          } else {
            droppedVectors = true;
          }
        }
      } else if (stored.vectors.length > 0) {
        // Vectors from another model revision or dimension are derived data;
        // drop them locally and re-embed from the same chunk index.
        droppedVectors = true;
      }
      this.vectorModel =
        this.vectors.size > 0
          ? { id: this.spec.id, version: this.spec.version, dim: this.spec.dim }
          : null;
      if (storedMeta.builtAt !== null && storedMeta.builtAt !== undefined) {
        this.builtAt = storedMeta.builtAt;
      }
      this.indexUpdatedAt = storedMeta.updatedAt ?? null;
      // Rebuild per-document signatures from stored meta.
      for (const [documentId, signature] of Object.entries(
        storedMeta.docSignatures ?? {},
      )) {
        if (typeof signature === 'string') {
          this.docSignatures.set(documentId, signature);
        }
      }
      this.recountEmbedded();
      this.invalidateAnchors();

      const liveIds = new Set(liveDocuments.map((document) => document.id));
      let changed = droppedVectors || this.vectors.size !== stored.vectors.length;
      const finalChunksByDocument = new Map<string, RetrievalChunk[]>();
      for (const [documentId, chunks] of this.chunksByDocument) {
        if (liveIds.has(documentId)) finalChunksByDocument.set(documentId, chunks);
        else changed = true;
      }
      const finalSignatures = new Map<string, string>();
      for (const metadataDocument of liveDocuments) {
        const signature = retrievalDocumentSignature(metadataDocument);
        const known = this.docSignatures.get(metadataDocument.id);
        const existingChunks = finalChunksByDocument.get(metadataDocument.id);
        if (known === signature && existingChunks !== undefined) {
          finalSignatures.set(metadataDocument.id, signature);
          continue;
        }
        const document = await this.ensureFullDocument(metadataDocument);
        const chunks = await this.buildChunksFor(document);
        finalChunksByDocument.set(document.id, chunks);
        finalSignatures.set(document.id, signature);
        changed = true;
      }
      // Vectors for changed chunks are no longer valid.
      const validChunkIds = new Map<string, string>();
      for (const chunks of finalChunksByDocument.values()) {
        for (const chunk of chunks) validChunkIds.set(chunk.id, chunk.contentHash);
      }
      for (const [chunkId, row] of [...this.vectors]) {
        if (validChunkIds.get(chunkId) !== row.contentHash) {
          this.vectors.delete(chunkId);
          changed = true;
        }
      }
      if (changed) {
        this.commitChunkState(finalChunksByDocument, finalSignatures);
        this.recountEmbedded();
        this.vectorModel = this.vectors.size > 0
          ? { id: this.spec.id, version: this.spec.version, dim: this.spec.dim }
          : null;
        this.invalidateAnchors();
        await this.persistFullIndex();
      }
      return;
    }

    // Fresh install, corruption, or version/model mismatch: rebuild locally
    // from full source documents (body content is needed to build chunks).
    const wasStored = Boolean(stored && (stored.chunks.length > 0 || stored.meta));
    this.chunksByDocument.clear();
    this.chunkById.clear();
    this.vectors.clear();
    this.docSignatures.clear();
    this.embeddedCount = 0;
    this.vectorModel = null;
    this.invalidateAnchors();
    const fullDocuments = (await this.source.listDocuments())
      .filter((document) => (document.deletedAt ?? null) === null)
      .sort((a, b) => a.id.localeCompare(b.id));
    await this.rebuildChunksInternal(fullDocuments, wasStored);
  }

  private commitChunkState(
    chunksByDocument: Map<string, RetrievalChunk[]>,
    signatures: Map<string, string>,
  ): void {
    this.chunksByDocument = new Map(
      [...chunksByDocument.entries()].map(([documentId, chunks]) => [
        documentId,
        [...chunks].sort((a, b) => a.orderIndex - b.orderIndex),
      ]),
    );
    this.chunkById = new Map();
    for (const chunks of this.chunksByDocument.values()) {
      for (const chunk of chunks) this.chunkById.set(chunk.id, chunk);
    }
    this.docSignatures = new Map(signatures);
  }

  private async rebuildChunksInternal(
    documents: Document[],
    markIndexing: boolean,
  ): Promise<void> {
    if (markIndexing) {
      this.chunkIndexing = true;
      this.chunkIndexProgress = 0;
      this.publish();
    }
    const previousVectors = new Map(this.vectors);
    const nextChunksByDocument = new Map<string, RetrievalChunk[]>();
    const nextSignatures = new Map<string, string>();
    const nextChunksById = new Map<string, RetrievalChunk>();
    try {
      for (let index = 0; index < documents.length; index += 1) {
        const document = documents[index];
        const chunks = await this.buildChunksFor(document);
        nextChunksByDocument.set(document.id, chunks);
        nextSignatures.set(document.id, retrievalDocumentSignature(document));
        for (const chunk of chunks) nextChunksById.set(chunk.id, chunk);
        this.chunkIndexProgress = documents.length > 0 ? (index + 1) / documents.length : 1;
        if (documents.length <= 50 || index % 10 === 0) this.publish();
      }
      // Reuse vectors whose content hash and model revision still match.
      const nextVectors = new Map<string, RetrievalVectorRow>();
      for (const chunk of nextChunksById.values()) {
        const existing = previousVectors.get(chunk.id);
        if (
          existing &&
          existing.contentHash === chunk.contentHash &&
          existing.modelId === this.spec.id &&
          existing.modelVersion === this.spec.version &&
          existing.dim === this.spec.dim &&
          existing.vector.length === this.spec.dim
        ) {
          nextVectors.set(chunk.id, existing);
        }
      }
      const prospective: RetrievalMeta = {
        version: RETRIEVAL_INDEX_VERSION,
        chunkerVersion: this.chunkerVersion,
        modelId: nextVectors.size > 0 ? this.spec.id : null,
        modelDim: nextVectors.size > 0 ? this.spec.dim : null,
        modelVersion: nextVectors.size > 0 ? this.spec.version : null,
        builtAt: this.now(),
        updatedAt: this.now(),
        counts: {
          documents: nextSignatures.size,
          chunks: nextChunksById.size,
          embeddedChunks: nextVectors.size,
        },
        docSignatures: Object.fromEntries(nextSignatures),
      };
      await this.storage.replaceIndex({
        meta: prospective,
        chunks: [...nextChunksById.values()],
        vectors: [...nextVectors.values()],
      });
      this.chunksByDocument = nextChunksByDocument;
      this.chunkById = nextChunksById;
      this.docSignatures = nextSignatures;
      this.vectors = nextVectors;
      this.embeddedCount = nextVectors.size;
      this.vectorModel = nextVectors.size > 0
        ? { id: this.spec.id, version: this.spec.version, dim: this.spec.dim }
        : null;
      this.builtAt = prospective.builtAt;
      this.indexUpdatedAt = prospective.updatedAt;
      this.indexError = null;
      this.vectorMatrix = null;
      this.invalidateAnchors();
    } finally {
      this.chunkIndexing = false;
      this.chunkIndexProgress = 0;
      this.publish();
    }
  }

  private async persistFullIndex(): Promise<void> {
    const meta = this.computeMeta();
    await this.storage.replaceIndex({
      meta,
      chunks: [...this.chunkById.values()],
      vectors: this.allVectors(),
    });
    this.indexUpdatedAt = meta.updatedAt;
    this.indexError = null;
  }

  private async bootstrapCachedModel(): Promise<void> {
    try {
      const cached = await this.modelManager.detectCached();
      if (!cached) return;
      // Cached files only: never download automatically on load.
      const embedder = await this.modelManager.enable({
        allowRemote: false,
        auto: true,
      });
      if (!embedder) return;
      await this.enqueue(async () => {
        await this.prepareVectorsForCurrentModel();
      });
      this.scheduleEmbedding();
    } catch {
      // Model loading errors surface through the model manager snapshot.
    }
  }

  private async prepareVectorsForCurrentModel(): Promise<void> {
    if (this.vectors.size === 0) return;
    let changed = false;
    for (const [chunkId, row] of [...this.vectors]) {
      const chunk = this.chunkById.get(chunkId);
      if (
        !chunk ||
        chunk.contentHash !== row.contentHash ||
        row.modelId !== this.spec.id ||
        row.modelVersion !== this.spec.version ||
        row.dim !== this.spec.dim
      ) {
        this.vectors.delete(chunkId);
        changed = true;
      }
    }
    if (changed) {
      this.recountEmbedded();
      this.vectorModel = this.vectors.size > 0
        ? { id: this.spec.id, version: this.spec.version, dim: this.spec.dim }
        : null;
      this.invalidateAnchors();
      await this.persistFullIndex();
    }
  }

  /* ---------- Lifecycle operations ---------- */

  async updateDocument(documentId: string): Promise<void> {
    await this.ensureReady();
    await this.enqueue(async () => {
      const fetched = this.source.getDocument
        ? await this.source.getDocument(documentId)
        : (await this.source.listDocuments()).find(
            (item) => item.id === documentId,
          );
      if (!fetched || (fetched.deletedAt ?? null) !== null) {
        await this.removeDocumentInternal(documentId);
        return;
      }
      const document = await this.ensureFullDocument(fetched);
      const signature = retrievalDocumentSignature(document);
      const chunks = await this.buildChunksFor(document);
      const existingChunks = this.chunksByDocument.get(documentId) ?? [];
      const previousSignature = this.docSignatures.get(documentId);
      if (
        previousSignature === signature &&
        chunkListsEqual(existingChunks, chunks)
      ) {
        return;
      }
      if (chunkListsEqual(existingChunks, chunks)) {
        // Metadata only (e.g. collection/tags): chunks and vectors stay.
        const previousSignatures = new Map(this.docSignatures);
        const previousUpdatedAt = this.indexUpdatedAt;
        this.docSignatures.set(documentId, signature);
        const meta = this.computeMeta();
        try {
          await this.storage.applyDocumentUpdate(documentId, { meta });
          this.indexUpdatedAt = meta.updatedAt;
          this.indexError = null;
          this.publish();
        } catch (error) {
          this.docSignatures = previousSignatures;
          this.indexUpdatedAt = previousUpdatedAt;
          this.indexError = errorMessage(
            error,
            'The local retrieval index could not be saved.',
          );
          this.publish();
          throw error;
        }
        return;
      }

      const previousChunksByDocument = this.chunksByDocument;
      const previousChunkById = this.chunkById;
      const previousVectors = this.vectors;
      const previousSignatures = this.docSignatures;
      const previousEmbedded = this.embeddedCount;
      const previousVectorModel = this.vectorModel;
      const previousUpdatedAt = this.indexUpdatedAt;

      const nextById = new Map<string, RetrievalChunk>();
      for (const chunk of chunks) nextById.set(chunk.id, chunk);
      const deleteVectorIds: string[] = [];
      for (const oldChunk of existingChunks) {
        const replacement = nextById.get(oldChunk.id);
        if (!replacement || replacement.contentHash !== oldChunk.contentHash) {
          deleteVectorIds.push(oldChunk.id);
        }
      }
      // Chunks that existed under this document but are no longer present.
      for (const oldChunk of existingChunks) {
        if (!nextById.has(oldChunk.id)) deleteVectorIds.push(oldChunk.id);
      }
      const uniqueDeleteIds = [...new Set(deleteVectorIds)];
      const nextVectors = new Map(this.vectors);
      let removedEmbedded = 0;
      for (const id of uniqueDeleteIds) {
        if (nextVectors.delete(id)) removedEmbedded += 1;
      }
      const nextChunksByDocument = new Map(this.chunksByDocument);
      nextChunksByDocument.set(documentId, chunks);
      const nextChunkById = new Map(this.chunkById);
      for (const oldChunk of existingChunks) {
        if (!nextById.has(oldChunk.id) || nextById.get(oldChunk.id)?.contentHash !== oldChunk.contentHash) {
          nextChunkById.delete(oldChunk.id);
        }
      }
      for (const chunk of chunks) nextChunkById.set(chunk.id, chunk);
      const nextSignatures = new Map(this.docSignatures);
      nextSignatures.set(documentId, signature);
      const nextEmbedded = Math.max(0, this.embeddedCount - removedEmbedded);
      const nextVectorModel = nextVectors.size > 0
        ? { id: this.spec.id, version: this.spec.version, dim: this.spec.dim }
        : null;

      const prospectiveMeta: RetrievalMeta = {
        ...this.computeMeta(),
        modelId: nextVectorModel?.id ?? null,
        modelDim: nextVectorModel?.dim ?? null,
        modelVersion: nextVectorModel?.version ?? null,
        updatedAt: this.now(),
        counts: {
          documents: nextSignatures.size,
          chunks: nextChunkById.size,
          embeddedChunks: nextEmbedded,
        },
        docSignatures: Object.fromEntries(nextSignatures),
      };

      this.chunksByDocument = nextChunksByDocument;
      this.chunkById = nextChunkById;
      this.vectors = nextVectors;
      this.docSignatures = nextSignatures;
      this.embeddedCount = nextEmbedded;
      this.vectorModel = nextVectorModel;
      this.invalidateAnchors();
      try {
        await this.storage.applyDocumentUpdate(documentId, {
          chunks,
          deleteVectorIds: uniqueDeleteIds,
          meta: prospectiveMeta,
        });
        this.indexUpdatedAt = prospectiveMeta.updatedAt;
        this.indexError = null;
        this.publish();
      } catch (error) {
        this.chunksByDocument = previousChunksByDocument;
        this.chunkById = previousChunkById;
        this.vectors = previousVectors;
        this.docSignatures = previousSignatures;
        this.embeddedCount = previousEmbedded;
        this.vectorModel = previousVectorModel;
        this.indexUpdatedAt = previousUpdatedAt;
        this.invalidateAnchors();
        this.indexError = errorMessage(
          error,
          'The local retrieval index could not be saved.',
        );
        this.publish();
        throw error;
      }
      this.recountEmbedded();
      if (this.modelManager.getEmbedder()) this.scheduleEmbedding();
    });
  }

  async removeDocument(documentId: string): Promise<void> {
    await this.ensureReady();
    await this.enqueue(async () => {
      await this.removeDocumentInternal(documentId);
    });
  }

  private async removeDocumentInternal(documentId: string): Promise<void> {
    if (!this.chunksByDocument.has(documentId) && !this.docSignatures.has(documentId)) {
      return;
    }
    const previousChunksByDocument = this.chunksByDocument;
    const previousChunkById = this.chunkById;
    const previousVectors = this.vectors;
    const previousSignatures = this.docSignatures;
    const previousEmbedded = this.embeddedCount;
    const previousVectorModel = this.vectorModel;
    const previousUpdatedAt = this.indexUpdatedAt;

    const nextChunksByDocument = new Map(this.chunksByDocument);
    const removedChunks = nextChunksByDocument.get(documentId) ?? [];
    nextChunksByDocument.delete(documentId);
    const nextChunkById = new Map(this.chunkById);
    const nextVectors = new Map(this.vectors);
    let removedEmbedded = 0;
    for (const chunk of removedChunks) {
      nextChunkById.delete(chunk.id);
      if (nextVectors.delete(chunk.id)) removedEmbedded += 1;
    }
    for (const [chunkId, row] of [...nextVectors]) {
      if (row.documentId === documentId) {
        nextVectors.delete(chunkId);
        removedEmbedded += 1;
      }
    }
    const nextSignatures = new Map(this.docSignatures);
    nextSignatures.delete(documentId);
    const nextEmbedded = Math.max(0, this.embeddedCount - removedEmbedded);
    const nextVectorModel = nextVectors.size > 0
      ? { id: this.spec.id, version: this.spec.version, dim: this.spec.dim }
      : null;
    const meta: RetrievalMeta = {
      ...this.computeMeta(),
      modelId: nextVectorModel?.id ?? null,
      modelDim: nextVectorModel?.dim ?? null,
      modelVersion: nextVectorModel?.version ?? null,
      updatedAt: this.now(),
      counts: {
        documents: nextSignatures.size,
        chunks: nextChunkById.size,
        embeddedChunks: nextEmbedded,
      },
      docSignatures: Object.fromEntries(nextSignatures),
    };
    this.chunksByDocument = nextChunksByDocument;
    this.chunkById = nextChunkById;
    this.vectors = nextVectors;
    this.docSignatures = nextSignatures;
    this.embeddedCount = nextEmbedded;
    this.vectorModel = nextVectorModel;
    this.invalidateAnchors();
    try {
      await this.storage.removeDocument(documentId, meta);
      this.indexUpdatedAt = meta.updatedAt;
      this.indexError = null;
      this.publish();
    } catch (error) {
      this.chunksByDocument = previousChunksByDocument;
      this.chunkById = previousChunkById;
      this.vectors = previousVectors;
      this.docSignatures = previousSignatures;
      this.embeddedCount = previousEmbedded;
      this.vectorModel = previousVectorModel;
      this.indexUpdatedAt = previousUpdatedAt;
      this.invalidateAnchors();
      this.indexError = errorMessage(
        error,
        'The local retrieval index could not be updated.',
      );
      this.publish();
      throw error;
    }
  }

  async rebuild(): Promise<void> {
    await this.ensureReady();
    await this.enqueue(async () => {
      this.chunkIndexing = true;
      this.chunkIndexProgress = 0;
      this.indexError = null;
      this.publish();
      try {
        const documents = (await this.source.listDocuments())
          .filter((document) => (document.deletedAt ?? null) === null)
          .sort((a, b) => a.id.localeCompare(b.id));
        const previousVectors = this.vectors;
        const previousChunks = this.chunkById;
        const nextChunksByDocument = new Map<string, RetrievalChunk[]>();
        const nextChunksById = new Map<string, RetrievalChunk>();
        const nextSignatures = new Map<string, string>();
        for (let index = 0; index < documents.length; index += 1) {
          const document = documents[index];
          const chunks = await this.buildChunksFor(document);
          nextChunksByDocument.set(document.id, chunks);
          nextSignatures.set(document.id, retrievalDocumentSignature(document));
          for (const chunk of chunks) nextChunksById.set(chunk.id, chunk);
          this.chunkIndexProgress = documents.length > 0 ? (index + 1) / documents.length : 1;
          if (documents.length <= 50 || index % 10 === 0) this.publish();
        }
        const nextVectors = new Map<string, RetrievalVectorRow>();
        for (const chunk of nextChunksById.values()) {
          const existing = previousVectors.get(chunk.id);
          if (
            existing &&
            existing.contentHash === chunk.contentHash &&
            existing.modelId === this.spec.id &&
            existing.modelVersion === this.spec.version &&
            existing.dim === this.spec.dim &&
            existing.vector.length === this.spec.dim
          ) {
            nextVectors.set(chunk.id, existing);
          }
        }
        void previousChunks;
        const meta: RetrievalMeta = {
          version: RETRIEVAL_INDEX_VERSION,
          chunkerVersion: this.chunkerVersion,
          modelId: nextVectors.size > 0 ? this.spec.id : null,
          modelDim: nextVectors.size > 0 ? this.spec.dim : null,
          modelVersion: nextVectors.size > 0 ? this.spec.version : null,
          builtAt: this.now(),
          updatedAt: this.now(),
          counts: {
            documents: nextSignatures.size,
            chunks: nextChunksById.size,
            embeddedChunks: nextVectors.size,
          },
          docSignatures: Object.fromEntries(nextSignatures),
        };
        await this.storage.replaceIndex({
          meta,
          chunks: [...nextChunksById.values()],
          vectors: [...nextVectors.values()],
        });
        this.chunksByDocument = nextChunksByDocument;
        this.chunkById = nextChunksById;
        this.docSignatures = nextSignatures;
        this.vectors = nextVectors;
        this.embeddedCount = nextVectors.size;
        this.vectorModel = nextVectors.size > 0
          ? { id: this.spec.id, version: this.spec.version, dim: this.spec.dim }
          : null;
        this.builtAt = meta.builtAt;
        this.indexUpdatedAt = meta.updatedAt;
        this.indexError = null;
        this.invalidateAnchors();
      } catch (error) {
        this.indexError = errorMessage(
          error,
          'The local retrieval index could not be rebuilt.',
        );
      } finally {
        this.chunkIndexing = false;
        this.chunkIndexProgress = 0;
        this.publish();
      }
      if (this.modelManager.getEmbedder()) this.scheduleEmbedding();
    });
  }

  async clear(): Promise<void> {
    await this.ensureReady();
    this.cancelEmbeddingInternal();
    await this.enqueue(async () => {
      this.chunksByDocument.clear();
      this.chunkById.clear();
      this.vectors.clear();
      this.docSignatures.clear();
      this.embeddedCount = 0;
      this.vectorModel = null;
      this.builtAt = null;
      this.indexUpdatedAt = null;
      this.indexError = null;
      this.embedError = null;
      this.invalidateAnchors();
      try {
        await this.storage.clear();
      } catch (error) {
        this.indexError = errorMessage(
          error,
          'The local retrieval index could not be cleared.',
        );
      }
      this.publish();
    });
  }

  /* ---------- Semantic model lifecycle ---------- */

  async enableSemantic(): Promise<RetrievalStatusSnapshot> {
    await this.ensureReady();
    this.embedError = null;
    const embedder = await this.modelManager.enable({ allowRemote: true });
    if (!embedder) {
      this.publish();
      return this.status;
    }
    await this.enqueue(async () => {
      await this.prepareVectorsForCurrentModel();
    });
    this.scheduleEmbedding();
    this.publish();
    return this.status;
  }

  cancelSemanticDownload(): void {
    const model = this.modelManager.getSnapshot();
    if (model.state === 'downloading' || model.state === 'loading') {
      this.modelManager.cancel();
    }
    this.publish();
  }

  cancelIndexing(): void {
    this.cancelEmbeddingInternal();
    this.publish();
  }

  private cancelEmbeddingInternal(): void {
    this.embedCancelRequested = true;
    this.embedGeneration += 1;
    this.embedRerunRequested = false;
    if (this.embedAbort) {
      this.embedAbort.abort();
      this.embedAbort = null;
    }
  }

  async removeModel(): Promise<void> {
    await this.ensureReady();
    this.cancelEmbeddingInternal();
    if (this.embeddingPromise) {
      try {
        await this.embeddingPromise;
      } catch {
        // Cancellation errors are expected here.
      }
    }
    await this.modelManager.removeModel();
    await this.enqueue(async () => {
      this.vectors.clear();
      this.embeddedCount = 0;
      this.vectorModel = null;
      this.embedError = null;
      this.invalidateAnchors();
      const meta = this.computeMeta();
      try {
        await this.storage.replaceIndex({
          meta,
          chunks: [...this.chunkById.values()],
          vectors: [],
        });
        this.indexUpdatedAt = meta.updatedAt;
        this.indexError = null;
      } catch (error) {
        this.indexError = errorMessage(
          error,
          'The stored semantic vectors could not be removed.',
        );
      }
      this.publish();
    });
  }

  indexPending(): void {
    if (this.modelManager.getEmbedder()) this.scheduleEmbedding();
  }

  /* ---------- Embedding pipeline ---------- */

  private orderedChunks(): RetrievalChunk[] {
    const documentIds = [...this.chunksByDocument.keys()].sort();
    const ordered: RetrievalChunk[] = [];
    for (const documentId of documentIds) {
      const chunks = this.chunksByDocument.get(documentId) ?? [];
      for (const chunk of chunks) ordered.push(chunk);
    }
    return ordered;
  }

  private scheduleEmbedding(): void {
    if (!this.modelManager.getEmbedder()) return;
    if (this.embeddingPromise) {
      this.embedRerunRequested = true;
      return;
    }
    this.embedCancelRequested = false;
    this.embeddingPromise = this.runEmbedPending().finally(() => {
      this.embeddingPromise = null;
      this.embedAbort = null;
      this.embeddingRunning = false;
      this.publish();
      if (this.embedRerunRequested && !this.embedCancelRequested) {
        this.embedRerunRequested = false;
        this.scheduleEmbedding();
      }
    });
  }

  private async runEmbedPending(): Promise<void> {
    const embedder = this.modelManager.getEmbedder();
    if (!embedder) return;
    const generation = this.embedGeneration;
    const isCancelled = () =>
      this.embedCancelRequested || generation !== this.embedGeneration;
    this.embeddingRunning = true;
    this.embedError = null;
    this.publish();
    try {
      let pendingIds = this.orderedChunks()
        .filter((chunk) => !this.hasValidVector(chunk))
        .map((chunk) => chunk.id);
      while (pendingIds.length > 0 && !isCancelled()) {
        const batch: RetrievalChunk[] = [];
        const cursor = { value: 0 };
        while (cursor.value < pendingIds.length && batch.length < this.batchSize) {
          const id = pendingIds[cursor.value];
          cursor.value += 1;
          const current = this.chunkById.get(id);
          if (!current || this.hasValidVector(current)) continue;
          batch.push(current);
        }
        pendingIds = pendingIds.slice(cursor.value);
        if (batch.length === 0) break;
        const abort = new AbortController();
        this.embedAbort = abort;
        let vectors: Float32Array[];
        try {
          vectors = await embedder.embed(
            batch.map((chunk) => chunk.text),
            { signal: abort.signal, batchSize: this.batchSize },
          );
        } catch (error) {
          if (isCancelled() || isAbortLike(error)) {
            this.embedAbort = null;
            break;
          }
          throw error;
        }
        this.embedAbort = null;
        if (isCancelled()) break;
        if (vectors.length !== batch.length) {
          throw new Error(
            `Embedding returned ${vectors.length} vectors for ${batch.length} passages.`,
          );
        }
        const rows: RetrievalVectorRow[] = [];
        for (let index = 0; index < batch.length; index += 1) {
          const vector = vectors[index];
          if (!vector || vector.length !== this.spec.dim) {
            throw new Error(
              `Embedding dimension mismatch: expected ${this.spec.dim}.`,
            );
          }
          const normalized = normalizeVector(vector);
          const quantized = quantizeVector(normalized);
          const chunk = batch[index];
          rows.push({
            chunkId: chunk.id,
            documentId: chunk.documentId,
            contentHash: chunk.contentHash,
            modelId: this.spec.id,
            modelVersion: this.spec.version,
            dim: this.spec.dim,
            scale: quantized.scale,
            vector: quantized.vector,
          });
        }
        await this.enqueue(async () => {
          if (isCancelled()) return;
          // Re-check chunks against live state in case an edit happened while
          // the batch was computing; stale rows are dropped.
          const liveRows = rows.filter((row) => {
            const current = this.chunkById.get(row.chunkId);
            return current && current.contentHash === row.contentHash;
          });
          if (liveRows.length === 0) return;
          const previousVectors = this.vectors;
          const previousEmbedded = this.embeddedCount;
          const previousVectorModel = this.vectorModel;
          const previousUpdatedAt = this.indexUpdatedAt;
          const nextVectors = new Map(this.vectors);
          let added = 0;
          for (const row of liveRows) {
            const existing = nextVectors.get(row.chunkId);
            if (
              existing &&
              existing.contentHash === row.contentHash &&
              existing.modelId === row.modelId &&
              existing.modelVersion === row.modelVersion &&
              existing.dim === row.dim
            ) {
              continue;
            }
            nextVectors.set(row.chunkId, row);
            added += 1;
          }
          if (added === 0) return;
          const nextEmbedded = previousEmbedded + added;
          const nextModel: VectorModel = {
            id: this.spec.id,
            version: this.spec.version,
            dim: this.spec.dim,
          };
          const meta: RetrievalMeta = {
            ...this.computeMeta(),
            modelId: nextModel.id,
            modelDim: nextModel.dim,
            modelVersion: nextModel.version,
            updatedAt: this.now(),
            counts: {
              documents: this.docSignatures.size,
              chunks: this.chunkById.size,
              embeddedChunks: Math.min(nextEmbedded, this.chunkById.size),
            },
            docSignatures: Object.fromEntries(this.docSignatures),
          };
          const byDocument = new Map<string, RetrievalVectorRow[]>();
          for (const row of liveRows) {
            const list = byDocument.get(row.documentId) ?? [];
            list.push(row);
            byDocument.set(row.documentId, list);
          }
          this.vectors = nextVectors;
          this.embeddedCount = nextEmbedded;
          this.vectorModel = nextModel;
          this.invalidateAnchors();
          try {
            for (const [documentId, documentRows] of byDocument) {
              await this.storage.applyDocumentUpdate(documentId, {
                upsertVectors: documentRows,
                meta,
              });
            }
            this.indexUpdatedAt = meta.updatedAt;
            this.indexError = null;
          } catch (error) {
            this.vectors = previousVectors;
            this.embeddedCount = previousEmbedded;
            this.vectorModel = previousVectorModel;
            this.indexUpdatedAt = previousUpdatedAt;
            this.invalidateAnchors();
            throw error;
          }
          this.publish();
        });
      }
    } catch (error) {
      if (!isCancelled()) {
        const message = errorMessage(
          error,
          'Semantic indexing stopped unexpectedly. Try again.',
        );
        this.embedError = message;
        this.modelManager.reportEmbedError(message);
      }
    }
  }

  /** Test/helper: resolves once initialization, cached-model load, and any
   * scheduled embedding pass have settled. */
  async flush(): Promise<void> {
    await this.ensureReady();
    await this.queue.catch(() => undefined);
    if (this.modelBootstrap) {
      try {
        await this.modelBootstrap;
      } catch {
        // Bootstrap errors surface through status.
      }
    }
    for (let round = 0; round < 4; round += 1) {
      await this.queue.catch(() => undefined);
      if (!this.embeddingPromise) break;
      try {
        await this.embeddingPromise;
      } catch {
        // Embedding errors surface through status.
      }
    }
    await this.queue.catch(() => undefined);
  }

  /** Releases listeners/worker hooks; used when tests replace the service. */
  dispose(): void {
    this.cancelEmbeddingInternal();
    this.modelUnsubscribe();
    this.listeners.clear();
    const embedder = this.modelManager.getEmbedder();
    if (embedder) embedder.dispose();
  }

  /** Exposed for capability diagnostics. */
  getIndexState(): RetrievalIndexState {
    return this.status.index.state;
  }
}
