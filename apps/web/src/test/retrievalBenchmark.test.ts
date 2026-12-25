import MiniSearch from 'minisearch';
import { describe, expect, it } from 'vitest';
import type {
  GraphEntity,
  GraphRelation,
  KnowledgeState,
} from '../types';
import {
  retrieveLocalHybrid,
  type HybridRetrievalDeps,
} from '../lib/retrieval/hybrid';
import { VectorMatrix } from '../lib/retrieval/vectors';
import { emptySearchFilters, type SearchResponse, type SearchResultItem } from '../lib/search/types';
import type {
  RetrievalChunk,
  RetrievalDocumentMeta,
  RetrievalVectorRow,
} from '../lib/retrieval/types';
import { EMBEDDING_MODEL_SPEC } from '../lib/retrieval/modelSpec';
import { createDeterministicEmbedder, type Embedder } from '../lib/retrieval/model';

const DOC_COUNT = 1000;
const CHUNKS_PER_DOC = 50;
const DIM = EMBEDDING_MODEL_SPEC.dim;
const MODEL_ID = EMBEDDING_MODEL_SPEC.id;
const MODEL_VERSION = EMBEDDING_MODEL_SPEC.version;

interface BenchmarkCorpus {
  chunks: RetrievalChunk[];
  byId: Map<string, RetrievalChunk>;
  byDoc: Map<string, RetrievalChunk[]>;
  byParagraph: Map<string, RetrievalChunk>;
  docs: RetrievalDocumentMeta[];
  matrix: VectorMatrix;
  state: KnowledgeState;
  mini: MiniSearch<{ id: string; text: string; title: string; chunkId: string }>;
}

function buildCorpus(): BenchmarkCorpus {
  const chunks: RetrievalChunk[] = [];
  const byId = new Map<string, RetrievalChunk>();
  const byDoc = new Map<string, RetrievalChunk[]>();
  const byParagraph = new Map<string, RetrievalChunk>();
  const docs: RetrievalDocumentMeta[] = [];
  const texts: Array<{ id: string; text: string; title: string; chunkId: string }> = [];
  const queryWords = ['retrieval', 'graph', 'benchmark', 'local', 'knowledge', 'passage', 'evidence', 'index'];
  const otherWords = ['reading', 'library', 'chapter', 'notes', 'search', 'vector', 'fusion', 'document'];

  for (let docIndex = 0; docIndex < DOC_COUNT; docIndex += 1) {
    const documentId = `doc-${docIndex}`;
    const title = `Document ${docIndex}`;
    docs.push({
      id: documentId,
      title,
      format: docIndex % 4 === 0 ? 'markdown' : 'pdf',
      tags: ['benchmark'],
      collections: ['Benchmark'],
      updatedAt: docIndex,
    });
    const docChunks: RetrievalChunk[] = [];
    for (let chunkIndex = 0; chunkIndex < CHUNKS_PER_DOC; chunkIndex += 1) {
      const paragraphId = `${documentId}:p${chunkIndex}`;
      const id = `${documentId}:c${chunkIndex}`;
      const words = Array.from({ length: 16 }, (_, wordIndex) => {
        const pool = (docIndex + chunkIndex + wordIndex) % 3 === 0 ? queryWords : otherWords;
        return pool[(docIndex * 3 + chunkIndex * 5 + wordIndex) % pool.length];
      });
      const text = `Passage ${chunkIndex} in ${title}: ${words.join(' ')}.`;
      const chunk: RetrievalChunk = {
        id,
        documentId,
        chapterId: `c${chunkIndex % 5}`,
        chapterTitle: `Chapter ${chunkIndex % 5}`,
        paragraphId,
        paragraphIds: [paragraphId],
        orderIndex: chunkIndex,
        pageStart: chunkIndex + 1,
        pageEnd: chunkIndex + 1,
        startOffset: chunkIndex * 200,
        endOffset: chunkIndex * 200 + text.length,
        text,
        contentHash: `hash-${docIndex}-${chunkIndex}`,
        tokenCount: 12,
        charCount: text.length,
        chunkerVersion: 1,
      };
      chunks.push(chunk);
      byId.set(id, chunk);
      byParagraph.set(paragraphId, chunk);
      docChunks.push(chunk);
      texts.push({ id, text, title, chunkId: id });
    }
    byDoc.set(documentId, docChunks);
  }

  // Deterministic quantized vectors (synthetic; no model inference needed).
  const rows: RetrievalVectorRow[] = new Array(chunks.length);
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    const vector = new Int8Array(DIM);
    let state = (index + 1) * 2654435761;
    state >>>= 0;
    for (let d = 0; d < DIM; d += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      vector[d] = ((state >>> 24) & 0xff) - 127;
    }
    rows[index] = {
      chunkId: chunk.id,
      documentId: chunk.documentId,
      contentHash: chunk.contentHash,
      modelId: MODEL_ID,
      modelVersion: MODEL_VERSION,
      dim: DIM,
      scale: 0.0002,
      vector,
    };
  }
  const matrix = VectorMatrix.fromRows(rows, DIM, MODEL_ID, MODEL_VERSION);
  rows.length = 0;

  // Synthetic knowledge graph: 2k entities + 4k relations with chunk evidence.
  const entities: GraphEntity[] = [];
  const names = ['retrieval', 'graph', 'benchmark', 'local knowledge', ...Array.from({ length: 1996 }, (_, i) => `concept ${i}`)];
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index];
    const chunk = chunks[(index * 25) % chunks.length];
    entities.push({
      id: `ge:${index}`,
      normalizedName: name,
      displayName: name,
      kind: index < 4 ? 'concept' : index % 7 === 0 ? 'document' : 'term',
      documentIds: index % 7 === 0 ? [chunk.documentId] : [],
      occurrences: 1 + (index % 5),
      evidence: [
        {
          documentId: chunk.documentId,
          chapterId: chunk.chapterId,
          paragraphId: chunk.paragraphId,
          snippet: chunk.text.slice(0, 60),
        },
      ],
    });
  }
  const relations: GraphRelation[] = [];
  for (let index = 0; index < 4000; index += 1) {
    const from = entities[index % entities.length];
    const to = entities[(index * 7 + 3) % entities.length];
    if (from.id === to.id) continue;
    const chunk = chunks[(index * 13) % chunks.length];
    relations.push({
      id: `rel-${index}`,
      fromEntityId: from.id,
      toEntityId: to.id,
      kind:
        index % 5 === 0
          ? 'links_to'
          : index % 5 === 1
            ? 'co_occurs_with'
            : index % 5 === 2
              ? 'refers_to'
              : index % 5 === 3
                ? 'has_heading'
                : 'described_in',
      weight: 1 + (index % 3) * 0.25,
      evidence: [
        {
          documentId: chunk.documentId,
          chapterId: chunk.chapterId,
          paragraphId: chunk.paragraphId,
          snippet: chunk.text.slice(0, 60),
        },
      ],
    });
  }
  const state: KnowledgeState = {
    version: 1,
    links: [],
    entities,
    relations,
    evidence: [],
    tags: [],
    docs: [],
    meta: {
      version: 1,
      indexedDocuments: DOC_COUNT,
      totalDocuments: DOC_COUNT,
      entities: entities.length,
      relations: relations.length,
      links: 0,
      tags: 0,
      builtAt: 1,
    },
  };

  const mini = new MiniSearch<{ id: string; text: string; title: string; chunkId: string }>({
    idField: 'id',
    fields: ['text', 'title'],
    storeFields: ['chunkId'],
    tokenize: (text) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [],
    processTerm: (term) => term,
    searchOptions: { prefix: true, combineWith: 'AND' },
  });
  mini.addAll(texts);
  texts.length = 0;

  return { chunks, byId, byDoc, byParagraph, docs, matrix, state, mini };
}

function createDeps(
  corpus: BenchmarkCorpus,
  queryEmbedder: Embedder,
): HybridRetrievalDeps {
  const { byId, byDoc, byParagraph, docs, matrix, state, mini } = corpus;
  return {
    getChunk: (chunkId) => byId.get(chunkId),
    getChunksForDocument: (documentId) => byDoc.get(documentId) ?? [],
    findChunkForAnchor: (documentId, anchor) => {
      if (anchor.paragraphId) return byParagraph.get(anchor.paragraphId);
      if (anchor.chapterId) {
        return byDoc.get(documentId)?.find((chunk) => chunk.chapterId === anchor.chapterId);
      }
      return byDoc.get(documentId)?.[0];
    },
    getVectorMatrix: () => matrix,
    getIndexSnapshot: () => ({
      state: 'ready',
      chunks: corpus.chunks.length,
      vectors: matrix.rowCount,
      pendingChunks: 0,
      semanticState: 'enabled',
    }),
    semanticCapability: () => ({ available: true, reason: 'available' }),
    embedQuery: async (text) => (await queryEmbedder.embed([text]))[0],
    lexicalSearch: async (query, _filters, options) => {
      const hits = mini.search(query).slice(0, options.limit);
      const items: SearchResultItem[] = [];
      for (const hit of hits) {
        const chunk = byId.get(String(hit.chunkId)) ?? byId.get(String(hit.id));
        if (!chunk) continue;
        const meta = docs[Number(chunk.documentId.slice(4))];
        items.push({
          documentId: chunk.documentId,
          format: meta.format,
          group: 'passage',
          title: meta.title,
          chapterId: chunk.chapterId,
          chapterTitle: chunk.chapterTitle,
          paragraphId: chunk.paragraphId,
          snippet: chunk.text.slice(0, 80),
          matches: [],
          score: hit.score,
          href:
            meta.format === 'markdown'
              ? `/note/${meta.id}`
              : `/reader/${meta.id}?chapter=${chunk.chapterId}&paragraph=${chunk.paragraphId}`,
          tags: meta.tags,
          collection: meta.collections[0] ?? null,
        });
      }
      return {
        query,
        normalizedTerms: query.toLowerCase().split(/\s+/).filter(Boolean),
        filters: emptySearchFilters(),
        idle: false,
        groups: { notes: [], documents: [], passages: items },
        items,
        total: items.length,
        truncated: false,
      } satisfies SearchResponse;
    },
    getDocumentsMeta: async () => docs,
    getGraph: async () => ({ status: 'ready', state }),
    answersConfigured: async () => false,
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

describe('hybrid retrieval benchmark (~1k documents / ~50k chunks)', () => {
  it(
    'answers warm hybrid queries (lexical + vector + graph + RRF) under 500 ms average',
    async () => {
      const corpus = buildCorpus();
      expect(corpus.docs).toHaveLength(DOC_COUNT);
      expect(corpus.chunks.length).toBe(DOC_COUNT * CHUNKS_PER_DOC);
      expect(corpus.chunks.length).toBeGreaterThanOrEqual(50_000);
      expect(corpus.matrix.rowCount).toBe(corpus.chunks.length);
      const queryEmbedder = createDeterministicEmbedder({ dim: DIM });
      const deps = createDeps(corpus, queryEmbedder);
      const queries = [
        'retrieval graph benchmark',
        'local knowledge retrieval',
        'graph passage evidence',
        'benchmark index fusion',
        'retrieval evidence local',
      ];

      // Warm up JIT, cached graph adjacency, MiniSearch query caches.
      for (const query of queries.slice(0, 3)) {
        const warm = await retrieveLocalHybrid({ query, limit: 10 }, deps);
        expect(warm.results.length).toBeGreaterThan(0);
      }

      const durations: number[] = [];
      let lexicalHits = 0;
      let vectorHits = 0;
      let graphHits = 0;
      let graphPathsTotal = 0;
      const RUNS = 12;
      for (let run = 0; run < RUNS; run += 1) {
        const query = queries[run % queries.length];
        const started = performance.now();
        const response = await retrieveLocalHybrid({ query, limit: 10 }, deps);
        const elapsed = performance.now() - started;
        durations.push(elapsed);
        expect(response.capabilities).toMatchObject({
          lexical: true,
          semantic: true,
          graph: true,
        });
        expect(response.results.length).toBeGreaterThan(0);
        expect(response.results.length).toBeLessThanOrEqual(10);
        expect(
          response.results.some((result) => result.signals.lexicalRank !== undefined),
        ).toBe(true);
        expect(
          response.results.some((result) => result.signals.vectorRank !== undefined),
        ).toBe(true);
        expect(response.diagnostics.candidates.graph).toBeGreaterThan(0);
        graphPathsTotal += response.graphPaths.length;
        lexicalHits += response.diagnostics.candidates.lexical;
        vectorHits += response.diagnostics.candidates.vector;
        graphHits += response.diagnostics.candidates.graph;
      }
      expect(graphPathsTotal).toBeGreaterThan(0);
      const average = durations.reduce((sum, value) => sum + value, 0) / RUNS;
      const report = {
        documents: DOC_COUNT,
        chunks: corpus.chunks.length,
        dim: DIM,
        runs: RUNS,
        averageMs: Number(average.toFixed(2)),
        medianMs: Number(median(durations).toFixed(2)),
        minMs: Number(Math.min(...durations).toFixed(2)),
        maxMs: Number(Math.max(...durations).toFixed(2)),
        averageCandidatesPerQuery: {
          lexical: Number((lexicalHits / RUNS).toFixed(1)),
          vector: Number((vectorHits / RUNS).toFixed(1)),
          graph: Number((graphHits / RUNS).toFixed(1)),
        },
        targetMs: 500,
      };
      console.info(
        `Hybrid retrieval benchmark ${JSON.stringify(report)}`,
      );
      expect(average).toBeLessThan(500);
    },
    60_000,
  );
});
