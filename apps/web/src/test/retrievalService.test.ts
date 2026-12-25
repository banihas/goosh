import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type {
  Collection,
  CollectionDocument,
  Document,
  StoredChapter,
} from '../types';
import {
  RetrievalIndexService,
  type RetrievalDocumentSource,
} from '../lib/retrieval/service';
import {
  RetrievalModelManager,
  createDeterministicEmbedder,
  type Embedder,
} from '../lib/retrieval/model';
import type { ModelCacheAdapter } from '../lib/retrieval/modelCache';
import {
  createMemoryRetrievalStorage,
  type MemoryRetrievalStorage,
} from '../lib/retrieval/storage';
import { EMBEDDING_MODEL_SPEC } from '../lib/retrieval/modelSpec';
import type { EmbeddingModelSpec } from '../lib/retrieval/types';
import {
  makeRetrievalChapter,
  makeRetrievalDoc,
} from './retrievalFixtures';

function createSource() {
  const docs = new Map<string, Document>();
  const chapters = new Map<string, StoredChapter[]>();
  const collections: Collection[] = [];
  const members: CollectionDocument[] = [];
  const source: RetrievalDocumentSource = {
    listDocuments: async () =>
      [...docs.values()].sort((a, b) => b.createdAt - a.createdAt),
    getChapters: async (documentId) => chapters.get(documentId) ?? [],
    listCollections: async () => collections,
    listCollectionDocuments: async () => members,
  };
  return {
    source,
    docs,
    chapters,
    collections,
    members,
    put(doc: Document, chapterRows: StoredChapter[] = []) {
      docs.set(doc.id, doc);
      chapters.set(doc.id, chapterRows);
    },
    remove(id: string) {
      docs.delete(id);
      chapters.delete(id);
    },
  };
}

function memoryCache(initialCached = false) {
  let cached = initialCached;
  const cache: ModelCacheAdapter & { cleared: number } = {
    cleared: 0,
    hasCompleteModelCache: async () => cached,
    clearModelCache: async () => {
      cached = false;
      cache.cleared += 1;
    },
  };
  return cache;
}

function pdfDoc(id: string, updatedAt = 20): Document {
  return makeRetrievalDoc(id, { title: `PDF ${id}`, updatedAt, createdAt: 10 });
}

function pdfChapters(id: string, secondText = 'Second passage about graphs.'): StoredChapter[] {
  return [
    makeRetrievalChapter(
      id,
      `${id}-c1`,
      [{ id: `${id}-p1`, text: 'First passage about retrieval.', page: 1 }],
      'Chapter One',
      0,
    ),
    makeRetrievalChapter(
      id,
      `${id}-c2`,
      [{ id: `${id}-p2`, text: secondText, page: 2 }],
      'Chapter Two',
      1,
    ),
  ];
}

function noteDoc(id: string, content: string, overrides: Partial<Document> = {}): Document {
  return makeRetrievalDoc(id, {
    format: 'markdown',
    title: `Note ${id}`,
    fileName: `${id}.md`,
    contentHash: '',
    pageCount: 0,
    hasLocalPdf: false,
    content,
    ...overrides,
  });
}

const TINY_SPEC: EmbeddingModelSpec = {
  id: 'test/tiny-embedder',
  name: 'Tiny offline test model',
  revision: 'rev-test',
  version: 'tiny-v1',
  dim: 24,
  dtype: 'q8',
  license: 'MIT',
  sizeBytes: 1024,
  files: [],
};

function createService(options: {
  storage?: MemoryRetrievalStorage;
  source?: ReturnType<typeof createSource>['source'];
  manager?: RetrievalModelManager;
  spec?: EmbeddingModelSpec;
  chunkerVersion?: number;
  pendingWarningThreshold?: number;
}) {
  return new RetrievalIndexService({
    storage: options.storage ?? createMemoryRetrievalStorage(),
    source: options.source,
    modelManager: options.manager,
    modelSpec: options.spec,
    chunkerVersion: options.chunkerVersion,
    pendingWarningThreshold: options.pendingWarningThreshold,
  });
}

function silentManager(cache = memoryCache(false)) {
  return {
    manager: new RetrievalModelManager({
      cache,
      embedderFactory: () => {
        throw new Error('download should not be requested without opt-in');
      },
    }),
    cache,
  };
}

class ControlledEmbedder implements Embedder {
  readonly modelId: string;
  readonly modelVersion: string;
  readonly dim: number;
  hold = false;
  calls = 0;
  private startedResolvers: Array<() => void> = [];
  private readonly inner: Embedder;

  constructor(dim: number) {
    this.inner = createDeterministicEmbedder({ dim });
    this.modelId = 'test-controlled';
    this.modelVersion = `v1-${dim}`;
    this.dim = dim;
  }

  waitForCall(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.startedResolvers.push(resolve);
    return promise;
  }

  async embed(
    texts: string[],
    options?: Parameters<Embedder['embed']>[1],
  ): Promise<Float32Array[]> {
    this.calls += 1;
    for (const resolve of this.startedResolvers.splice(0)) resolve();
    if (this.hold) {
      await new Promise<void>((_resolve, reject) => {
        const onAbort = () => {
          const error = new Error('cancelled');
          error.name = 'AbortError';
          reject(error);
        };
        if (options?.signal?.aborted) onAbort();
        else options?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    return this.inner.embed(texts, options);
  }

  dispose(): void {
    this.inner.dispose();
  }
}

describe('retrieval index service lifecycle', () => {
  it('builds chunks for all document formats and reconciles incremental edits, deletes, and restores', async () => {
    const storage = createMemoryRetrievalStorage();
    const source = createSource();
    const docA = pdfDoc('doc-a');
    source.put(docA, pdfChapters('doc-a'));
    const noteContent = '# Note\n\nA markdown passage about links and tags.';
    const docB = noteDoc('doc-b', noteContent, { tags: ['ideas'] });
    source.put(docB);
    const { manager } = silentManager();
    const service = createService({ storage, source: source.source, manager });

    await service.ensureReady();
    await service.flush();
    let status = service.getStatus();
    expect(status.index.state).toBe('ready');
    expect(status.index.documents).toBe(2);
    expect(status.index.chunks).toBe(3);
    expect(status.index.embeddedChunks).toBe(0);
    expect(status.semantic.state).toBe('disabled');
    expect(status.model?.id).toBe(EMBEDDING_MODEL_SPEC.id);
    expect(storage.peek().chunks).toHaveLength(3);
    expect(storage.peek().meta?.docSignatures['doc-a']).toBeTruthy();
    expect(storage.peek().meta?.docSignatures['doc-b']).toBeTruthy();
    expect(service.findChunkForAnchor('doc-a', { paragraphId: 'doc-a-p2' })?.text).toContain(
      'Second passage',
    );
    expect(service.findChunkForAnchor('doc-a', { chapterId: 'doc-a-c1' })?.id).toBeTruthy();
    expect(service.getChunksForDocument('doc-b')[0].text).toContain('markdown passage');
    expect(service.semanticCapability()).toEqual({
      available: false,
      reason: 'model-not-enabled',
    });

    // Edit one document: only its chunks/vector rows change.
    const signatureBefore = storage.peek().meta?.docSignatures['doc-a'];
    const editedA = pdfDoc('doc-a', 30);
    source.put(editedA, pdfChapters('doc-a', 'Edited second passage.'));
    await service.updateDocument('doc-a');
    await service.flush();
    expect(service.getChunksForDocument('doc-a')[1].text).toContain('Edited second passage');
    expect(storage.peek().chunks).toHaveLength(3);
    expect(storage.peek().meta?.docSignatures['doc-a']).not.toBe(signatureBefore);
    expect(service.getChunksForDocument('doc-b')[0].text).toContain('markdown passage');

    // Metadata-only update keeps chunk ids/text intact.
    const noteSignatureBefore = storage.peek().meta?.docSignatures['doc-b'];
    const retagged = { ...docB, tags: ['ideas', 'research'], updatedAt: 40 };
    source.put(retagged);
    const chunksBefore = service.getChunksForDocument('doc-b').map((c) => c.contentHash);
    await service.updateDocument('doc-b');
    await service.flush();
    expect(service.getChunksForDocument('doc-b').map((c) => c.contentHash)).toEqual(chunksBefore);
    expect(storage.peek().meta?.docSignatures['doc-b']).toBeTruthy();
    expect(storage.peek().meta?.docSignatures['doc-b']).not.toBe(noteSignatureBefore);

    // Delete cleans derived rows; restore re-adds them.
    source.remove('doc-a');
    await service.removeDocument('doc-a');
    expect(service.getChunksForDocument('doc-a')).toEqual([]);
    expect(storage.peek().chunks).toHaveLength(1);
    expect(storage.peek().meta?.counts.documents).toBe(1);
    source.put(editedA, pdfChapters('doc-a', 'Edited second passage.'));
    await service.updateDocument('doc-a');
    await service.flush();
    expect(service.getChunksForDocument('doc-a')).toHaveLength(2);
    expect(storage.peek().chunks).toHaveLength(3);
    status = service.getStatus();
    expect(status.index.documents).toBe(2);
    expect(status.index.error).toBeNull();
    service.dispose();
  });

  it('keeps existing index intact on partial update failure and recovers on retry', async () => {
    const storage = createMemoryRetrievalStorage();
    const source = createSource();
    source.put(pdfDoc('doc-a'), pdfChapters('doc-a'));
    const { manager } = silentManager();
    const service = createService({ storage, source: source.source, manager });
    await service.ensureReady();
    await service.flush();
    const before = service.getChunksForDocument('doc-a').map((chunk) => chunk.text);

    source.put(pdfDoc('doc-a', 50), pdfChapters('doc-a', 'Changed after failure test.'));
    storage.failNextUpdates = 1;
    await expect(service.updateDocument('doc-a')).rejects.toThrow('simulated retrieval update failure');
    expect(service.getStatus().index.error).toContain('simulated retrieval update failure');
    expect(service.getChunksForDocument('doc-a').map((chunk) => chunk.text)).toEqual(before);
    expect(storage.peek().chunks.map((chunk) => chunk.text)).toEqual(before);

    await service.updateDocument('doc-a');
    await service.flush();
    expect(service.getStatus().index.error).toBeNull();
    expect(service.getChunksForDocument('doc-a')[1].text).toContain('Changed after failure');
    expect(storage.peek().chunks.some((chunk) => chunk.text.includes('Changed after failure'))).toBe(
      true,
    );
    service.dispose();
  });

  it('rebuilds on chunker version mismatch and corrupt storage, and reconciles offline drift', async () => {
    const storage = createMemoryRetrievalStorage();
    const source = createSource();
    source.put(pdfDoc('doc-a'), pdfChapters('doc-a'));
    const first = createService({
      storage,
      source: source.source,
      manager: silentManager().manager,
    });
    await first.ensureReady();
    await first.flush();
    expect(storage.peek().chunks).toHaveLength(2);
    first.dispose();

    // Version mismatch triggers a full local rebuild.
    const upgraded = createService({
      storage,
      source: source.source,
      manager: silentManager().manager,
      chunkerVersion: 99,
    });
    await upgraded.ensureReady();
    await upgraded.flush();
    expect(storage.peek().meta?.chunkerVersion).toBe(99);
    expect(storage.peek().chunks.every((chunk) => chunk.chunkerVersion === 99)).toBe(true);
    expect(upgraded.getStatus().index.chunks).toBe(2);
    upgraded.dispose();

    // Corruption: loadIndex returns empty/unusable rows → rebuild from documents.
    storage.replaceRaw({ corrupt: true });
    const recovered = createService({
      storage,
      source: source.source,
      manager: silentManager().manager,
    });
    await recovered.ensureReady();
    await recovered.flush();
    expect(recovered.getStatus().index.chunks).toBe(2);
    expect(storage.peek().chunks).toHaveLength(2);
    expect(recovered.getStatus().index.error).toBeNull();
    recovered.dispose();

    // Offline drift: a document edit while no service was running is picked up
    // on next startup without re-chunking untouched documents.
    source.put(noteDoc('doc-note', '# Drift\n\nNew note added offline.'));
    source.put(pdfDoc('doc-a', 70), pdfChapters('doc-a', 'Edited while closed.'));
    const drifted = createService({
      storage,
      source: source.source,
      manager: silentManager().manager,
    });
    await drifted.ensureReady();
    await drifted.flush();
    expect(drifted.getChunksForDocument('doc-note')).toHaveLength(1);
    expect(drifted.getChunksForDocument('doc-a')[1].text).toContain('Edited while closed');
    expect(storage.peek().meta?.counts.documents).toBe(2);
    drifted.dispose();
  });

  it('embeds chunks on opt-in, reuses unchanged vectors on edits, and removes model + vectors cleanly', async () => {
    const storage = createMemoryRetrievalStorage();
    const source = createSource();
    const docA = pdfDoc('doc-a');
    source.put(docA, pdfChapters('doc-a'));
    const docB = noteDoc('doc-b', '# Note\n\nA note about embeddings.');
    source.put(docB);
    const cache = memoryCache(false);
    const controlled = new ControlledEmbedder(TINY_SPEC.dim);
    const manager = new RetrievalModelManager({
      spec: TINY_SPEC,
      cache,
      staticEmbedder: controlled,
    });
    // staticEmbedder managers start enabled; verify initial bootstrap embeds.
    const service = createService({
      storage,
      source: source.source,
      manager,
      spec: TINY_SPEC,
    });
    await service.ensureReady();
    await service.flush();
    let status = service.getStatus();
    expect(status.semantic.state).toBe('enabled');
    expect(status.index.embeddedChunks).toBe(status.index.chunks);
    expect(status.index.pendingChunks).toBe(0);
    expect(service.semanticCapability()).toEqual({ available: true, reason: 'available' });
    expect(storage.peek().vectors).toHaveLength(3);
    expect(storage.peek().vectors[0]).toMatchObject({
      modelId: TINY_SPEC.id,
      modelVersion: TINY_SPEC.version,
      dim: TINY_SPEC.dim,
    });
    const untouchedVector = storage
      .peek()
      .vectors.find((row) => row.documentId === 'doc-b')!;
    expect(untouchedVector.contentHash).toBeTruthy();

    // Edit doc-a: changed chunk is re-embedded, unchanged chunk keeps vector.
    const editedA = pdfDoc('doc-a', 60);
    source.put(editedA, pdfChapters('doc-a', 'Changed second passage for vectors.'));
    await service.updateDocument('doc-a');
    await service.flush();
    status = service.getStatus();
    expect(status.index.pendingChunks).toBe(0);
    expect(status.index.embeddedChunks).toBe(status.index.chunks);
    const afterEdit = storage.peek().vectors;
    expect(afterEdit).toHaveLength(3);
    expect(afterEdit.filter((row) => row.documentId === 'doc-a')).toHaveLength(2);
    const noteVector = afterEdit.find((row) => row.documentId === 'doc-b')!;
    expect(noteVector.contentHash).toBe(untouchedVector.contentHash);
    expect([...noteVector.vector]).toEqual([...untouchedVector.vector]);
    expect(noteVector.scale).toBe(untouchedVector.scale);

    // Removing the model clears cached model + vectors while keeping chunks.
    await service.removeModel();
    status = service.getStatus();
    expect(status.semantic.state).toBe('disabled');
    expect(status.semantic.modelCached).toBe(false);
    expect(storage.peek().vectors).toEqual([]);
    expect(storage.peek().meta?.modelId).toBeNull();
    expect(storage.peek().chunks).toHaveLength(3);
    expect(service.semanticCapability().available).toBe(false);
    expect(cache.cleared).toBeGreaterThanOrEqual(1);

    // Re-enabling re-embeds all chunks from the same chunk index.
    await service.enableSemantic();
    await service.flush();
    expect(service.getStatus().index.embeddedChunks).toBe(3);
    expect(storage.peek().vectors).toHaveLength(3);
    service.dispose();
  });

  it('cancels embedding safely, persists partial progress, and resumes remaining chunks', async () => {
    const storage = createMemoryRetrievalStorage();
    const source = createSource();
    source.put(pdfDoc('doc-a'), pdfChapters('doc-a'));
    source.put(noteDoc('doc-b', '# Notes\n\nAnother passage to embed.'));
    const controlled = new ControlledEmbedder(TINY_SPEC.dim);
    const manager = new RetrievalModelManager({
      spec: TINY_SPEC,
      cache: memoryCache(true),
      staticEmbedder: controlled,
    });
    const service = createService({
      storage,
      source: source.source,
      manager,
      spec: TINY_SPEC,
    });
    await service.ensureReady();
    await service.flush();
    expect(service.getStatus().index.embeddedChunks).toBe(3);

    // Hold the next batch, then edit a document so two chunks need embedding.
    controlled.hold = true;
    source.put(pdfDoc('doc-a', 80), pdfChapters('doc-a', 'Edited while cancel test runs.'));
    const started = controlled.waitForCall();
    void service.updateDocument('doc-a');
    // updateDocument awaits its own persistence, then schedules embedding.
    await started;
    expect(service.getStatus().index.indexing).toBe(true);
    expect(service.getStatus().semantic.state).toBe('indexing');
    service.cancelIndexing();
    await service.flush();
    const afterCancel = service.getStatus();
    expect(afterCancel.index.indexing).toBe(false);
    expect(afterCancel.semantic.state).toBe('enabled');
    expect(afterCancel.index.pendingChunks).toBe(1);
    expect(afterCancel.index.embeddedChunks).toBe(2);
    expect(storage.peek().vectors.length).toBe(2);

    // Resume: a fresh manager loads the chunk+vector stores and embeds the rest.
    controlled.hold = false;
    const resumed = createService({
      storage,
      source: source.source,
      manager: new RetrievalModelManager({
        spec: TINY_SPEC,
        cache: memoryCache(true),
        staticEmbedder: controlled,
      }),
      spec: TINY_SPEC,
    });
    await resumed.ensureReady();
    await resumed.flush();
    expect(resumed.getStatus().index.pendingChunks).toBe(0);
    expect(resumed.getStatus().index.embeddedChunks).toBe(3);
    expect(storage.peek().vectors).toHaveLength(3);
    service.dispose();
    resumed.dispose();
  });

  it('forces vector rebuild when the stored model version no longer matches', async () => {
    const storage = createMemoryRetrievalStorage();
    const source = createSource();
    source.put(noteDoc('doc-note', '# Model change\n\nEmbeddings depend on the model.'));
    const oldSpec: EmbeddingModelSpec = {
      ...TINY_SPEC,
      id: 'test/old-model',
      version: 'old-v1',
      dim: 24,
    };
    const oldService = createService({
      storage,
      source: source.source,
      spec: oldSpec,
      manager: new RetrievalModelManager({
        spec: oldSpec,
        cache: memoryCache(true),
        staticEmbedder: createDeterministicEmbedder({ dim: 24 }),
      }),
    });
    await oldService.ensureReady();
    await oldService.flush();
    expect(storage.peek().vectors[0].modelId).toBe('test/old-model');
    oldService.dispose();

    const newSpec: EmbeddingModelSpec = {
      ...TINY_SPEC,
      id: 'test/new-model',
      version: 'new-v2',
      dim: 24,
    };
    const newService = createService({
      storage,
      source: source.source,
      spec: newSpec,
      manager: new RetrievalModelManager({
        spec: newSpec,
        cache: memoryCache(true),
        staticEmbedder: createDeterministicEmbedder({ dim: 24 }),
      }),
    });
    await newService.ensureReady();
    await newService.flush();
    const rows = storage.peek().vectors;
    expect(rows).toHaveLength(1);
    expect(rows[0].modelId).toBe('test/new-model');
    expect(rows[0].modelVersion).toBe('new-v2');
    expect(storage.peek().meta?.modelId).toBe('test/new-model');
    newService.dispose();
  });

  it('does not auto-download a model on startup and exposes large-library warnings', async () => {
    const storage = createMemoryRetrievalStorage();
    const source = createSource();
    source.put(pdfDoc('doc-a'), pdfChapters('doc-a'));
    const cache = memoryCache(false);
    const manager = new RetrievalModelManager({
      cache,
      embedderFactory: () => {
        throw new Error('must not download without opt-in');
      },
    });
    const service = createService({
      storage,
      source: source.source,
      manager,
      pendingWarningThreshold: 1,
    });
    await service.ensureReady();
    await service.flush();
    expect(service.getStatus().semantic.state).toBe('disabled');
    expect(service.getStatus().semantic.modelCached).toBe(false);
    expect(service.getStatus().semantic.warning).toBeNull();

    // When a cached model exists, bootstrapping loads it without remote access
    // and flags pending passages for large libraries.
    const cachedManager = new RetrievalModelManager({
      cache: memoryCache(true),
      embedderFactory: () => {
        throw new Error('no worker expected in this simulation');
      },
      staticEmbedder: createDeterministicEmbedder({ dim: EMBEDDING_MODEL_SPEC.dim }),
    });
    const cachedService = createService({
      storage: createMemoryRetrievalStorage(),
      source: source.source,
      manager: cachedManager,
      pendingWarningThreshold: 1,
    });
    cachedManager.cancel();
    await cachedService.ensureReady();
    expect(cachedService.getStatus().semantic.warning).toBeTruthy();
    cachedService.dispose();
    service.dispose();
  });
});
