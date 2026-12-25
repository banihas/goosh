import 'fake-indexeddb/auto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { it } from 'vitest';
import { performance } from 'node:perf_hooks';
import type { Collection, CollectionDocument, Document, StoredChapter } from '../types';
import * as storage from '../lib/storage';
import * as searchApi from '../lib/search/api';
import * as webIndex from '../lib/search/webIndex';
import * as knowledge from '../lib/knowledge';
import * as notes from '../lib/notes';
import * as retrievalServiceModule from '../lib/retrieval/service';
import * as retrievalApi from '../lib/retrieval/api';
import * as hybrid from '../lib/retrieval/hybrid';
import * as vectors from '../lib/retrieval/vectors';
import * as modelSpec from '../lib/retrieval/modelSpec';
import { useAppStore } from '../state/store';
import { LibraryPage } from '../pages/LibraryPage';
import { Sidebar } from '../components/Sidebar';
import { DB_NAME } from '../lib/storage';

/**
 * Manual scale benchmark (Phase 9c). Run through `scripts/benchmark-scale.mjs`
 * which uses `vitest.bench.config.mjs` so the regular test suite stays fast.
 *
 * Everything runs locally against fake-indexeddb + jsdom on a deterministic
 * synthetic corpus. No network or user content is involved.
 */

const DOC_COUNT = Math.max(100, Number(process.env.GOOSH_BENCH_DOCS ?? 10_000));
const OUT_PATH = process.env.GOOSH_BENCH_OUT ?? '';
const ENFORCE = process.env.GOOSH_BENCH_ENFORCE === '1';

const NOTE_COUNT = Math.round(DOC_COUNT * 0.75);
const TEXT_COUNT = Math.round(DOC_COUNT * 0.19);
const PDF_COUNT = DOC_COUNT - NOTE_COUNT - TEXT_COUNT;

const TARGETS = {
  metadataLoadMs: 500,
  libraryFirstRenderMs: 1500,
  sidebarRenderMs: 1000,
  libraryDomRows: 120,
  sidebarDomRows: 120,
  noteSaveMs: 100,
  searchIncrementalUpdateMs: 100,
  searchQueryP95Ms: 100,
  retrievalLexicalGraphP95Ms: 500,
  retrievalVectorHybridP95Ms: 500,
  // Background builds are reported honestly; targets are generous guards
  // against accidental full-corpus work on the main thread.
  searchIndexBuildMs: 60_000,
  knowledgeGraphBuildMs: 120_000,
  retrievalIndexBuildMs: 120_000,
};

interface ListingApi {
  list: () => Promise<Document[]>;
  name: 'listDocuments' | 'listDocumentMetadata';
}

/** Runtime-selected seam so the same harness measures before and after the
 * metadata-listing optimisation without branching on source text. */
function resolveListingApi(): ListingApi {
  if ('listDocumentMetadata' in storage) {
    const candidate: unknown = Reflect.get(storage, 'listDocumentMetadata');
    if (typeof candidate === 'function') {
      return {
        list: () => (candidate as () => Promise<Document[]>)(),
        name: 'listDocumentMetadata',
      };
    }
  }
  return { list: () => storage.listDocuments(), name: 'listDocuments' };
}

function resolveMetadataProjector(): ((doc: Document) => unknown) | null {
  if (!('documentMetadataFromDocument' in storage)) return null;
  const candidate: unknown = Reflect.get(storage, 'documentMetadataFromDocument');
  return typeof candidate === 'function'
    ? (candidate as (doc: Document) => unknown)
    : null;
}

async function measure<T>(task: () => Promise<T> | T): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await task();
  return { ms: performance.now() - start, value };
}

function summarize(samples: number[]): { p50: number; p95: number; min: number; max: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
  return { p50: at(0.5), p95: at(0.95), min: sorted[0], max: sorted[sorted.length - 1] };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

const TOPICS = [
  'aurora',
  'nebula',
  'harbor',
  'almanac',
  'lantern',
  'meadow',
  'quartz',
  'rivulet',
  'tundra',
  'willow',
  'zephyr',
  'cipher',
  'fjord',
  'glyph',
  'atlas',
  'ember',
  'ochre',
  'saffron',
  'meridian',
  'trilobite',
];
const TAG_POOL = ['research', 'reading', 'project', 'archive', 'idea', 'reference', 'draft'];
const WORDS = [
  'reading',
  'room',
  'knowledge',
  'graph',
  'passage',
  'evidence',
  'retrieval',
  'library',
  'chapter',
  'protocol',
  'notebook',
  'margin',
];

function topicAt(i: number): string {
  return TOPICS[i % TOPICS.length];
}

function sentence(i: number, salt: number): string {
  const a = TOPICS[(i + salt) % TOPICS.length];
  const b = WORDS[(i * 3 + salt) % WORDS.length];
  const c = TOPICS[(i * 5 + salt * 2) % TOPICS.length];
  return `The ${a} ${b} studies ${c} in the quiet ${WORDS[(i + salt) % WORDS.length]} with deterministic evidence ${i}-${salt}.`;
}

function noteContent(i: number): string {
  const linkTarget = `note-${String((i + 37) % Math.max(1, NOTE_COUNT)).padStart(5, '0')}`;
  const tag = TAG_POOL[i % TAG_POOL.length];
  return [
    `# Field note ${i}: ${topicAt(i)} protocols`,
    '',
    sentence(i, 1),
    `#${tag}`,
    '',
    '## Connections',
    '',
    `${sentence(i, 2)} See [[${linkTarget}]] for the related ${topicAt(i + 3)} thread.`,
    '',
    '## Context',
    '',
    sentence(i, 3),
  ].join('\n');
}

function makeDocument(
  id: string,
  index: number,
  format: Document['format'],
  title: string,
  content?: string,
  pdfBytes?: ArrayBuffer,
): Document {
  const createdAt = 1_700_000_000_000 + index * 1000;
  const tags = [TAG_POOL[index % TAG_POOL.length], TAG_POOL[(index + 3) % TAG_POOL.length]];
  return {
    id,
    format,
    title,
    author: index % 4 === 0 ? 'Ada Reader' : 'Grace Writer',
    fileName: `${id}.${format === 'markdown' ? 'md' : format === 'pdf' ? 'pdf' : 'txt'}`,
    contentHash: `hash-${id}`,
    pageCount: format === 'pdf' ? 6 : 0,
    coverDataUrl: null,
    description: `Synthetic ${format} document about ${topicAt(index)}.`,
    tags,
    collection: null,
    createdAt,
    updatedAt: createdAt + 500,
    lastOpenedAt: index % 9 === 0 ? createdAt + 900 : null,
    listenedAt: null,
    sizeBytes: content ? content.length : 1024,
    pdfBytes: pdfBytes ?? new ArrayBuffer(0),
    toc: [],
    progressPercent: index % 11 === 0 ? 100 : index % 7 === 0 ? 42 : 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: format === 'pdf',
    ...(content !== undefined ? { content, wordCount: content.split(/\s+/).length } : {}),
  };
}

function makeChapters(document: Document, index: number): StoredChapter[] {
  const chapters: StoredChapter[] = [];
  let order = 0;
  for (let c = 0; c < 2; c += 1) {
    const paragraphs = [];
    const paragraphCount = document.format === 'pdf' ? 3 : 2;
    for (let p = 0; p < paragraphCount; p += 1) {
      paragraphs.push({
        id: `${document.id}-p-${c}-${p}`,
        documentId: document.id,
        chapterId: `${document.id}-c-${c}`,
        orderIndex: order,
        kind: p === 0 && c === 0 ? ('heading' as const) : ('body' as const),
        text:
          p === 0 && c === 0
            ? `${document.title} overview`
            : `${sentence(index + c * 7, p + 4)} ${sentence(index + p, c + 2)}`,
        sourcePage: c + 1,
      });
      order += 1;
    }
    chapters.push({
      id: `${document.id}-c-${c}`,
      documentId: document.id,
      title: `Chapter ${c + 1}: ${topicAt(index + c)}`,
      orderIndex: c,
      startPage: c + 1,
      paragraphs,
    });
  }
  return chapters;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  return promise;
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  return promise;
}

async function rawDatabase(): Promise<IDBDatabase> {
  await storage.openGooshDb();
  const request = indexedDB.open(DB_NAME);
  return requestResult(request);
}

async function seedCorpus(): Promise<{
  noteIds: string[];
  stores: string[];
}> {
  await storage.resetGooshDb();
  await storage.openGooshDb();
  const db = await rawDatabase();
  const stores = ['documents', 'chapters', 'collections', 'collectionDocuments'];
  if (db.objectStoreNames.contains('documentMeta')) stores.push('documentMeta');
  const projectMetadata = resolveMetadataProjector();
  const tx = db.transaction(stores, 'readwrite');
  const docStore = tx.objectStore('documents');
  const chapterStore = tx.objectStore('chapters');
  const collectionStore = tx.objectStore('collections');
  const membershipStore = tx.objectStore('collectionDocuments');
  const metaStore = db.objectStoreNames.contains('documentMeta')
    ? tx.objectStore('documentMeta')
    : null;

  const collections: Collection[] = Array.from({ length: 20 }, (_, i) => ({
    id: `col-${i}`,
    name: `Collection ${i}`,
    createdAt: 1_700_000_000_000 + i,
    updatedAt: 1_700_000_000_000 + i,
  }));
  for (const collection of collections) collectionStore.put(collection);

  const noteIds: string[] = [];
  const addMembership = (collectionId: string, documentId: string, addedAt: number) => {
    const membership: CollectionDocument = {
      id: `${collectionId}:${documentId}`,
      collectionId,
      documentId,
      addedAt,
    };
    membershipStore.put(membership);
  };
  let index = 0;
  for (let i = 0; i < NOTE_COUNT; i += 1, index += 1) {
    const id = `note-${String(i).padStart(5, '0')}`;
    noteIds.push(id);
    const doc = makeDocument(
      id,
      index,
      'markdown',
      `Field note ${i}: ${topicAt(i)} protocols`,
      noteContent(i),
    );
    docStore.put(doc);
    if (metaStore && projectMetadata) metaStore.put(projectMetadata(doc));
    if (i % 5 === 0) {
      addMembership(collections[i % collections.length].id, id, doc.createdAt);
    }
  }
  for (let i = 0; i < TEXT_COUNT; i += 1, index += 1) {
    const id = `text-${String(i).padStart(5, '0')}`;
    const format = i % 3 === 0 ? 'html' : 'text';
    const doc = makeDocument(id, index, format, `Imported ${i}: ${topicAt(i)} chronicle`);
    docStore.put(doc);
    for (const chapter of makeChapters(doc, index)) chapterStore.put(chapter);
    if (metaStore && projectMetadata) metaStore.put(projectMetadata(doc));
    if (i % 5 === 0) {
      addMembership(collections[i % collections.length].id, id, doc.createdAt);
    }
  }
  for (let i = 0; i < PDF_COUNT; i += 1, index += 1) {
    const id = `pdf-${String(i).padStart(5, '0')}`;
    // 32 KiB body per PDF-like document simulates original bytes that the
    // library listing must not hydrate.
    const pdfBytes = new ArrayBuffer(32 * 1024);
    new Uint8Array(pdfBytes).set([37, 80, 68, 70]);
    const doc = makeDocument(id, index, 'pdf', `Archived volume ${i}: ${topicAt(i)}`, undefined, pdfBytes);
    docStore.put(doc);
    for (const chapter of makeChapters(doc, index)) chapterStore.put(chapter);
    if (metaStore && projectMetadata) metaStore.put(projectMetadata(doc));
    if (i % 5 === 0) {
      addMembership(collections[i % collections.length].id, id, doc.createdAt);
    }
  }
  await transactionDone(tx);
  db.close();
  return { noteIds, stores };
}

async function clearDerivedIndexes(): Promise<void> {
  const db = await rawDatabase();
  const stores = [
    'searchIndex',
    'links',
    'graphEntities',
    'graphRelations',
    'graphEvidence',
    'graphTags',
    'graphDocs',
    'graphMeta',
    'retrievalChunks',
    'retrievalVectors',
    'retrievalMeta',
  ];
  const tx = db.transaction(stores, 'readwrite');
  for (const name of stores) tx.objectStore(name).clear();
  await transactionDone(tx);
  db.close();
}

async function renderLibrary(documents: Document[]): Promise<{ ms: number; rows: number }> {
  const prefs = useAppStore.getState().libraryPrefs;
  useAppStore.setState({
    documents,
    libraryPrefs: { ...prefs, collectionId: null, sort: 'lastRead', filter: 'all' },
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const start = performance.now();
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/library'] },
        createElement(LibraryPage),
      ),
    );
  });
  const ms = performance.now() - start;
  const rows =
    container.querySelectorAll('.book-card').length +
    container.querySelectorAll('.track-row').length;
  await act(async () => {
    root.unmount();
  });
  container.remove();
  return { ms, rows };
}

async function renderSidebar(documents: Document[]): Promise<{ ms: number; rows: number }> {
  useAppStore.setState({ documents });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const start = performance.now();
  await act(async () => {
    root.render(
      createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(Sidebar)),
    );
  });
  const ms = performance.now() - start;
  const rows = container.querySelectorAll('.book-row').length;
  await act(async () => {
    root.unmount();
  });
  container.remove();
  return { ms, rows };
}

const QUERIES = Array.from({ length: 40 }, (_, i) => {
  const a = TOPICS[i % TOPICS.length];
  const b = TOPICS[(i * 3 + 5) % TOPICS.length];
  if (i % 5 === 0) return `tag:${TAG_POOL[i % TAG_POOL.length]} ${a}`;
  if (i % 7 === 0) return `format:markdown ${a}`;
  if (i % 6 === 0) return `${a} ${b}`;
  return `${a} ${b} ${WORDS[i % WORDS.length]}`;
});

it(
  'runs the Goosh scale benchmark',
  async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    if (typeof window !== 'undefined' && !window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        value: () => ({
          matches: false,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
        }),
      });
    }

    const seedStart = performance.now();
    const corpus = await seedCorpus();
    const seedMs = performance.now() - seedStart;

    const listingApi = resolveListingApi();
    const coldListing = await measure(listingApi.list);
    const listingSamples: number[] = [];
    let listing = coldListing.value;
    for (let i = 0; i < 4; i += 1) {
      const measured = await measure(listingApi.list);
      listing = measured.value;
      listingSamples.push(measured.ms);
    }

    const library = await renderLibrary(listing);
    const sidebar = await renderSidebar(listing);

    await clearDerivedIndexes();
    webIndex.resetWebSearchIndexForTests();
    const searchBuild = await measure(() => searchApi.ensureSearchIndex());

    const querySamples: number[] = [];
    let queryHits = 0;
    for (const query of QUERIES) {
      const measured = await measure(() => searchApi.searchLibrary(query));
      querySamples.push(measured.ms);
      queryHits += measured.value.items.length;
    }

    knowledge.clearKnowledgeForTests();
    const knowledgeBuild = await measure(() => knowledge.ensureGraphReady());

    const retrievalService = new retrievalServiceModule.RetrievalIndexService();
    const retrievalBuild = await measure(() => retrievalService.ensureReady());

    const noteId = corpus.noteIds[42];
    const openSamples: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const measured = await measure(async () => {
        const full = await storage.getDocument(noteId);
        if (!full) throw new Error('missing benchmark note');
        return notes.deriveNoteChapters(full.id, full.content ?? '', full.title);
      });
      openSamples.push(measured.ms);
    }

    const saveSamples: number[] = [];
    const storageSaveSamples: number[] = [];
    const searchUpdateSamples: number[] = [];
    const knowledgeUpdateSamples: number[] = [];
    const retrievalUpdateSamples: number[] = [];
    let searchCheckpointMs: number | null = null;
    for (let roundIndex = 0; roundIndex < 3; roundIndex += 1) {
      const existing = await storage.getDocument(noteId);
      if (!existing) throw new Error('missing benchmark note');
      const content = `${existing.content ?? ''}\n\n## Revision ${roundIndex}\n\n${sentence(roundIndex + 100, 9)}`;
      const updated: Document = {
        ...existing,
        content,
        sizeBytes: content.length,
        wordCount: content.split(/\s+/).length,
        updatedAt: Date.now() + roundIndex,
      };
      const totalStart = performance.now();
      const storageWrite = await measure(() =>
        storage.putDocumentDetails(
          updated,
          notes.deriveNoteChapters(updated.id, content, updated.title),
          [],
        ),
      );
      storageSaveSamples.push(storageWrite.ms);
      const searchUpdate = await measure(() => searchApi.indexDocument(noteId));
      searchUpdateSamples.push(searchUpdate.ms);
      // Note save awaits storage + search only; graph and retrieval indexing
      // are derived background work and timed separately below.
      saveSamples.push(performance.now() - totalStart);
      if (roundIndex === 0) {
        // Let the debounced checkpoint run too, so its real cost is reported
        // instead of measuring a no-op flush after the background timer.
        const checkpoint = await measure(() => searchApi.flushSearchIndex());
        searchCheckpointMs = checkpoint.ms;
      }
      const knowledgeUpdate = await measure(() => knowledge.updateDocumentKnowledge(noteId));
      knowledgeUpdateSamples.push(knowledgeUpdate.ms);
      const retrievalUpdate = await measure(() => retrievalService.updateDocument(noteId));
      retrievalUpdateSamples.push(retrievalUpdate.ms);
    }
    await searchApi.flushSearchIndex();

    const localDeps = retrievalApi.createLocalRetrievalDeps(retrievalService);
    const localBackend = hybrid.createLocalRetrievalBackend(localDeps);
    const retrievalQueries = QUERIES.slice(0, 20).map((q) => q.replace(/^[a-z]+:/, ''));
    await localBackend.retrieve({ query: retrievalQueries[0], limit: 10 });
    const lexicalGraphSamples: number[] = [];
    for (const query of retrievalQueries) {
      const measured = await measure(() => localBackend.retrieve({ query, limit: 10 }));
      lexicalGraphSamples.push(measured.ms);
    }

    const chunks = retrievalService.getAllChunks();
    const dim = modelSpec.EMBEDDING_MODEL_SPEC.dim;
    const syntheticRows = chunks.map((chunk, index) => {
      const vector = new Int8Array(dim);
      let state = ((index + 1) * 2654435761) >>> 0;
      for (let d = 0; d < dim; d += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        vector[d] = ((state >>> 24) & 0xff) - 127;
      }
      return {
        chunkId: chunk.id,
        documentId: chunk.documentId,
        contentHash: chunk.contentHash,
        modelId: modelSpec.EMBEDDING_MODEL_SPEC.id,
        modelVersion: modelSpec.EMBEDDING_MODEL_SPEC.version,
        dim,
        scale: 0.0002,
        vector,
      };
    });
    const matrixBuild = await measure(() =>
      vectors.VectorMatrix.fromRows(
        syntheticRows,
        dim,
        modelSpec.EMBEDDING_MODEL_SPEC.id,
        modelSpec.EMBEDDING_MODEL_SPEC.version,
      ),
    );
    const matrix = matrixBuild.value;
    const queryVector = new Float32Array(dim);
    for (let i = 0; i < dim; i += 1) queryVector[i] = Math.sin(i * 0.017) * 0.05;
    const vectorDeps = retrievalApi.createLocalRetrievalDeps(retrievalService, {
      getVectorMatrix: () => matrix,
      semanticCapability: () => ({ available: true, reason: 'available' }),
      embedQuery: async () => queryVector,
      getIndexSnapshot: () => ({
        state: 'ready',
        chunks: chunks.length,
        vectors: matrix.rowCount,
        pendingChunks: 0,
        semanticState: 'enabled',
      }),
    });
    const vectorBackend = hybrid.createLocalRetrievalBackend(vectorDeps);
    await vectorBackend.retrieve({ query: retrievalQueries[0], limit: 10 });
    const vectorHybridSamples: number[] = [];
    for (const query of retrievalQueries) {
      const measured = await measure(() => vectorBackend.retrieve({ query, limit: 10 }));
      vectorHybridSamples.push(measured.ms);
    }

    const queryStats = summarize(querySamples);
    const lexicalGraphStats = summarize(lexicalGraphSamples);
    const vectorHybridStats = summarize(vectorHybridSamples);
    const openStats = summarize(openSamples);
    const saveStats = summarize(saveSamples);
    const storageSaveStats = summarize(storageSaveSamples);
    const searchUpdateStats = summarize(searchUpdateSamples);
    const knowledgeUpdateStats = summarize(knowledgeUpdateSamples);
    const retrievalUpdateStats = summarize(retrievalUpdateSamples);

    const results = {
      listing: {
        api: listingApi.name,
        coldMs: round(coldListing.ms),
        warmP50Ms: round(summarize(listingSamples).p50),
        warmP95Ms: round(summarize(listingSamples).p95),
        documents: listing.length,
        noteBodiesPresent: listing.filter(
          (doc) => typeof doc.content === 'string' && doc.content.length > 0,
        ).length,
      },
      libraryRender: {
        ms: round(library.ms),
        domRows: library.rows,
      },
      sidebarRender: {
        ms: round(sidebar.ms),
        domRows: sidebar.rows,
      },
      searchIndexBuildMs: round(searchBuild.ms),
      searchQueries: {
        count: QUERIES.length,
        p50Ms: round(queryStats.p50),
        p95Ms: round(queryStats.p95),
        totalHits: queryHits,
      },
      searchIncrementalUpdate: {
        p50Ms: round(searchUpdateStats.p50),
        p95Ms: round(searchUpdateStats.p95),
      },
      searchCheckpointMs: round(searchCheckpointMs ?? 0),
      knowledgeGraphBuildMs: round(knowledgeBuild.ms),
      knowledgeIncrementalUpdate: {
        p50Ms: round(knowledgeUpdateStats.p50),
        p95Ms: round(knowledgeUpdateStats.p95),
      },
      retrievalIndexBuildMs: round(retrievalBuild.ms),
      retrievalIncrementalUpdate: {
        p50Ms: round(retrievalUpdateStats.p50),
        p95Ms: round(retrievalUpdateStats.p95),
      },
      noteOpen: {
        p50Ms: round(openStats.p50),
        p95Ms: round(openStats.p95),
      },
      noteSave: {
        p50Ms: round(saveStats.p50),
        p95Ms: round(saveStats.p95),
        storageP50Ms: round(storageSaveStats.p50),
      },
      retrievalWarm: {
        chunks: chunks.length,
        vectors: matrix.rowCount,
        vectorMatrixBuildMs: round(matrixBuild.ms),
        lexicalGraph: {
          p50Ms: round(lexicalGraphStats.p50),
          p95Ms: round(lexicalGraphStats.p95),
        },
        vectorHybrid: {
          p50Ms: round(vectorHybridStats.p50),
          p95Ms: round(vectorHybridStats.p95),
        },
      },
      corpus: {
        documents: DOC_COUNT,
        notes: NOTE_COUNT,
        textOrHtml: TEXT_COUNT,
        pdfLike: PDF_COUNT,
        collections: 20,
        seededInMs: round(seedMs),
        stores: corpus.stores,
        pdfBodyBytesEach: 32 * 1024,
      },
    };

    const checks = [
      { metric: 'listing.coldMs', value: results.listing.coldMs, target: TARGETS.metadataLoadMs },
      { metric: 'listing.warmP95Ms', value: results.listing.warmP95Ms, target: TARGETS.metadataLoadMs },
      { metric: 'libraryRender.ms', value: results.libraryRender.ms, target: TARGETS.libraryFirstRenderMs },
      { metric: 'libraryRender.domRows', value: results.libraryRender.domRows, target: TARGETS.libraryDomRows },
      { metric: 'sidebarRender.ms', value: results.sidebarRender.ms, target: TARGETS.sidebarRenderMs },
      { metric: 'sidebarRender.domRows', value: results.sidebarRender.domRows, target: TARGETS.sidebarDomRows },
      { metric: 'noteSave.p50Ms', value: results.noteSave.p50Ms, target: TARGETS.noteSaveMs },
      { metric: 'searchIncrementalUpdate.p95Ms', value: results.searchIncrementalUpdate.p95Ms, target: TARGETS.searchIncrementalUpdateMs },
      { metric: 'searchQueries.p95Ms', value: results.searchQueries.p95Ms, target: TARGETS.searchQueryP95Ms },
      { metric: 'retrievalWarm.lexicalGraph.p95Ms', value: results.retrievalWarm.lexicalGraph.p95Ms, target: TARGETS.retrievalLexicalGraphP95Ms },
      { metric: 'retrievalWarm.vectorHybrid.p95Ms', value: results.retrievalWarm.vectorHybrid.p95Ms, target: TARGETS.retrievalVectorHybridP95Ms },
      { metric: 'searchIndexBuildMs', value: results.searchIndexBuildMs, target: TARGETS.searchIndexBuildMs },
      { metric: 'knowledgeGraphBuildMs', value: results.knowledgeGraphBuildMs, target: TARGETS.knowledgeGraphBuildMs },
      { metric: 'retrievalIndexBuildMs', value: results.retrievalIndexBuildMs, target: TARGETS.retrievalIndexBuildMs },
    ].map((check) => ({ ...check, pass: check.value <= check.target }));

    const report = {
      meta: {
        timestamp: new Date().toISOString(),
        host: {
          platform: process.platform,
          arch: process.arch,
          release: os.release(),
          cpus: os.cpus().length,
          cpuModel: os.cpus()[0]?.model ?? 'unknown',
          totalMemBytes: os.totalmem(),
        },
        runtime: {
          node: process.version,
          harness: 'vitest (jsdom) + fake-indexeddb',
          note: 'In-process fake IndexedDB; disk IO and browser paint are excluded. Cold = first read after seeding; warm = subsequent reads. noteSave measures the awaited save path (storage + search index); knowledge graph and retrieval updates are derived background work reported separately.',
        },
        corpus: results.corpus,
      },
      targets: TARGETS,
      api: { listing: listingApi.name },
      results,
      checks,
      summary: {
        passed: checks.filter((check) => check.pass).length,
        failed: checks.filter((check) => !check.pass).map((check) => check.metric),
      },
    };

    const readable = [
      `Goosh scale benchmark — ${DOC_COUNT} documents (${NOTE_COUNT} notes, ${TEXT_COUNT} text/html, ${PDF_COUNT} pdf-like)`,
      `listing (${listingApi.name}): cold ${results.listing.coldMs} ms, warm p50 ${results.listing.warmP50Ms} ms, p95 ${results.listing.warmP95Ms} ms`,
      `library render: ${results.libraryRender.ms} ms, DOM rows ${results.libraryRender.domRows}`,
      `sidebar render: ${results.sidebarRender.ms} ms, DOM rows ${results.sidebarRender.domRows}`,
      `search index build: ${results.searchIndexBuildMs} ms; incremental p95 ${results.searchIncrementalUpdate.p95Ms} ms; checkpoint ${results.searchCheckpointMs} ms`,
      `search query: p50 ${results.searchQueries.p50Ms} ms, p95 ${results.searchQueries.p95Ms} ms (${QUERIES.length} queries)`,
      `knowledge graph build: ${results.knowledgeGraphBuildMs} ms; incremental p95 ${results.knowledgeIncrementalUpdate.p95Ms} ms`,
      `retrieval index build: ${results.retrievalIndexBuildMs} ms; incremental p95 ${results.retrievalIncrementalUpdate.p95Ms} ms`,
      `note open: p50 ${results.noteOpen.p50Ms} ms; note save: p50 ${results.noteSave.p50Ms} ms (storage ${results.noteSave.storageP50Ms} ms)`,
      `retrieval warm lexical+graph: p50 ${results.retrievalWarm.lexicalGraph.p50Ms} ms, p95 ${results.retrievalWarm.lexicalGraph.p95Ms} ms`,
      `retrieval warm vector hybrid: p50 ${results.retrievalWarm.vectorHybrid.p50Ms} ms, p95 ${results.retrievalWarm.vectorHybrid.p95Ms} ms`,
      `checks: ${report.summary.passed}/${checks.length} pass${report.summary.failed.length ? `; misses: ${report.summary.failed.join(', ')}` : ''}`,
    ].join('\n');
    // eslint-disable-next-line no-console
    console.log(`\n${readable}\n`);

    if (OUT_PATH) {
      fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
      fs.writeFileSync(OUT_PATH, `${JSON.stringify(report, null, 2)}\n`);
    }

    if (ENFORCE && report.summary.failed.length > 0) {
      throw new Error(`Scale benchmark missed targets: ${report.summary.failed.join(', ')}`);
    }
  },
  900_000,
);
