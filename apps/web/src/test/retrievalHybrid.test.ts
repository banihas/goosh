import { describe, expect, it } from 'vitest';
import type {
  GraphEntity,
  GraphRelation,
  KnowledgeState,
  Link,
} from '../types';
import {
  DEFAULT_RRF_K,
  DEFAULT_RRF_WEIGHTS,
  createLocalRetrievalBackend,
  resolveGraphSeeds,
  resolveRelationHints,
  retrieveLocalHybrid,
  runGraphCandidates,
  type GraphSignalState,
  type HybridRetrievalDeps,
} from '../lib/retrieval/hybrid';
import { VectorMatrix } from '../lib/retrieval/vectors';
import { emptySearchFilters, type SearchResponse, type SearchResultItem } from '../lib/search/types';
import type {
  GraphPath,
  RelatedEntity,
  RetrievalCapabilityReason,
  RelatedNote,
  RetrievalChunk,
  RetrievalDocumentMeta,
  RetrievalVectorRow,
} from '../lib/retrieval/types';
import { EMBEDDING_MODEL_SPEC } from '../lib/retrieval/modelSpec';

const MODEL_ID = EMBEDDING_MODEL_SPEC.id;
const MODEL_VERSION = EMBEDDING_MODEL_SPEC.version;

function chunk(
  id: string,
  documentId: string,
  paragraphId: string,
  text: string,
  options: {
    chapterId?: string;
    chapterTitle?: string;
    blockId?: string;
    pageStart?: number;
    pageEnd?: number;
    orderIndex?: number;
  } = {},
): RetrievalChunk {
  return {
    id,
    documentId,
    chapterId: options.chapterId ?? 'c1',
    chapterTitle: options.chapterTitle ?? 'Chapter One',
    paragraphId,
    paragraphIds: [paragraphId],
    ...(options.blockId ? { blockId: options.blockId } : {}),
    orderIndex: options.orderIndex ?? 0,
    pageStart: options.pageStart ?? 1,
    pageEnd: options.pageEnd ?? options.pageStart ?? 1,
    startOffset: 0,
    endOffset: text.length,
    text,
    contentHash: `hash-${id}`,
    tokenCount: Math.max(1, Math.ceil(text.length / 4)),
    charCount: text.length,
    chunkerVersion: 1,
  };
}

const CHUNKS: RetrievalChunk[] = [
  chunk(
    'note-1:c1:note-1:p1:0',
    'note-1',
    'note-1:p1',
    'graph retrieval passage about cafés and reading rooms.',
    { chapterId: 'note-1-c1', chapterTitle: 'Reading Notes', orderIndex: 0 },
  ),
  chunk(
    'note-1:c1:note-1:p2:0',
    'note-1',
    'note-1:p2',
    'second passage about libraries and knowledge graphs.',
    { chapterId: 'note-1-c1', chapterTitle: 'Reading Notes', orderIndex: 1 },
  ),
  chunk(
    'pdf-1:c1:pdf-1:p1:0',
    'pdf-1',
    'pdf-1:p1',
    'A quiet reading room with a café menu and retrieval notes.',
    { chapterId: 'c1', chapterTitle: 'Field Notes', pageStart: 1, orderIndex: 0 },
  ),
  chunk(
    'pdf-1:c1:pdf-1:p2:0',
    'pdf-1',
    'pdf-1:p2',
    'Cafeteria words and resume examples.',
    { chapterId: 'c1', chapterTitle: 'Field Notes', pageStart: 2, orderIndex: 1 },
  ),
  chunk(
    'pdf-1:c2:pdf-1:p3:0',
    'pdf-1',
    'pdf-1:p3',
    'Unrelated passage about astronomy and stars.',
    { chapterId: 'c2', chapterTitle: 'Night Sky', pageStart: 3, orderIndex: 2 },
  ),
  chunk(
    'pdf-2:c1:pdf-2:p1:0',
    'pdf-2',
    'pdf-2:p1',
    'History passage about retrieval systems.',
    { chapterId: 'h1', chapterTitle: 'History', pageStart: 4, orderIndex: 0 },
  ),
];

const DOCUMENTS_META: RetrievalDocumentMeta[] = [
  {
    id: 'note-1',
    title: 'Reading Notes',
    format: 'markdown',
    tags: ['ideas'],
    collections: ['Reading Room'],
    updatedAt: 10,
  },
  {
    id: 'pdf-1',
    title: 'Field Guide',
    format: 'pdf',
    tags: ['research'],
    collections: ['Archive', 'Reading Room'],
    updatedAt: 10,
  },
  {
    id: 'pdf-2',
    title: 'History Book',
    format: 'pdf',
    tags: ['history'],
    collections: ['Archive'],
    updatedAt: 10,
  },
];

function makeEntities(): GraphEntity[] {
  return [
    {
      id: 'e-retrieval',
      normalizedName: 'retrieval',
      displayName: 'Retrieval',
      kind: 'concept',
      aliases: ['passage retrieval'],
      documentIds: ['note-1', 'pdf-1'],
      occurrences: 4,
      evidence: [
        {
          documentId: 'pdf-1',
          chapterId: 'c1',
          paragraphId: 'pdf-1:p1',
          snippet: 'retrieval notes',
        },
      ],
    },
    {
      id: 'e-cafe',
      normalizedName: 'cafe',
      displayName: 'Café',
      kind: 'concept',
      aliases: ['cafeteria'],
      documentIds: ['pdf-1'],
      occurrences: 2,
      evidence: [
        {
          documentId: 'pdf-1',
          chapterId: 'c1',
          paragraphId: 'pdf-1:p2',
          snippet: 'Cafeteria words',
        },
      ],
    },
    {
      id: 'e-note',
      normalizedName: 'reading notes',
      displayName: 'Reading Notes',
      kind: 'document',
      documentIds: ['note-1'],
      occurrences: 2,
      evidence: [
        {
          documentId: 'note-1',
          paragraphId: 'note-1:p1',
          snippet: 'graph retrieval passage',
        },
      ],
    },
    {
      id: 'e-graph',
      normalizedName: 'knowledge graph',
      displayName: 'Knowledge Graph',
      kind: 'concept',
      documentIds: ['note-1', 'pdf-2'],
      occurrences: 2,
      evidence: [
        {
          documentId: 'note-1',
          paragraphId: 'note-1:p2',
          snippet: 'knowledge graphs',
        },
      ],
    },
    {
      id: 'e-history',
      normalizedName: 'history book',
      displayName: 'History Book',
      kind: 'document',
      documentIds: ['pdf-2'],
      occurrences: 1,
      evidence: [
        {
          documentId: 'pdf-2',
          paragraphId: 'pdf-2:p1',
          snippet: 'History passage',
        },
      ],
    },
  ];
}

function makeRelations(): GraphRelation[] {
  return [
    {
      id: 'rel-retrieval-note',
      fromEntityId: 'e-retrieval',
      toEntityId: 'e-note',
      kind: 'described_in',
      weight: 2,
      evidence: [
        {
          documentId: 'note-1',
          paragraphId: 'note-1:p1',
          snippet: 'graph retrieval passage',
        },
      ],
    },
    {
      id: 'rel-retrieval-cafe',
      fromEntityId: 'e-retrieval',
      toEntityId: 'e-cafe',
      kind: 'co_occurs_with',
      weight: 1.5,
      evidence: [
        {
          documentId: 'pdf-1',
          chapterId: 'c1',
          paragraphId: 'pdf-1:p1',
          snippet: 'retrieval notes',
        },
      ],
    },
    {
      id: 'rel-note-history',
      fromEntityId: 'e-note',
      toEntityId: 'e-history',
      kind: 'links_to',
      weight: 1.5,
      evidence: [
        {
          documentId: 'note-1',
          paragraphId: 'note-1:p2',
          snippet: '[[History Book]]',
        },
      ],
    },
    {
      id: 'rel-cafe-history',
      fromEntityId: 'e-cafe',
      toEntityId: 'e-history',
      kind: 'refers_to',
      weight: 1,
      evidence: [
        {
          documentId: 'pdf-1',
          paragraphId: 'pdf-1:p2',
          snippet: 'Cafeteria words',
        },
      ],
    },
    {
      id: 'rel-history-graph',
      fromEntityId: 'e-history',
      toEntityId: 'e-graph',
      kind: 'co_occurs_with',
      weight: 1,
      evidence: [
        {
          documentId: 'pdf-2',
          paragraphId: 'pdf-2:p1',
          snippet: 'History passage',
        },
      ],
    },
  ];
}

function makeLinks(): Link[] {
  return [
    {
      id: 'link-1',
      fromDocumentId: 'note-1',
      fromParagraphId: 'note-1:p2',
      targetDocumentId: 'pdf-2',
      targetTitle: 'History Book',
      targetKey: 'history book',
      kind: 'wikilink',
      contextSnippet: '[[History Book]]',
      createdAt: 1,
      updatedAt: 1,
    },
  ];
}

function makeGraphState(overrides: Partial<KnowledgeState> = {}): KnowledgeState {
  const entities = makeEntities();
  const relations = makeRelations();
  return {
    version: 1,
    links: makeLinks(),
    entities,
    relations,
    evidence: [],
    tags: [],
    docs: [],
    meta: {
      version: 1,
      indexedDocuments: 3,
      totalDocuments: 3,
      entities: entities.length,
      relations: relations.length,
      links: 1,
      tags: 0,
      builtAt: 10,
    },
    ...overrides,
  };
}

function vectorRows(
  entries: Array<{ chunk: RetrievalChunk; values: number[]; scale?: number }>,
  modelId = MODEL_ID,
  modelVersion = MODEL_VERSION,
): RetrievalVectorRow[] {
  return entries.map((entry) => ({
    chunkId: entry.chunk.id,
    documentId: entry.chunk.documentId,
    contentHash: entry.chunk.contentHash,
    modelId,
    modelVersion,
    dim: entry.values.length,
    scale: entry.scale ?? 0.01,
    vector: Int8Array.from(entry.values),
  }));
}

function searchItem(
  chunkValue: RetrievalChunk,
  score: number,
  overrides: Partial<SearchResultItem> = {},
): SearchResultItem {
  const meta = DOCUMENTS_META.find((doc) => doc.id === chunkValue.documentId) ?? {
    id: chunkValue.documentId,
    title: `Long ${chunkValue.documentId}`,
    format: 'text' as const,
    tags: [] as string[],
    collections: [] as string[],
    updatedAt: 1,
  };
  return {
    documentId: chunkValue.documentId,
    format: meta.format,
    group: 'passage',
    title: meta.title,
    chapterId: chunkValue.chapterId,
    chapterTitle: chunkValue.chapterTitle,
    paragraphId: chunkValue.paragraphId,
    snippet: chunkValue.text.slice(0, 80),
    matches: [],
    score,
    href:
      meta.format === 'markdown'
        ? `/note/${meta.id}`
        : `/reader/${meta.id}?chapter=${chunkValue.chapterId}&paragraph=${chunkValue.paragraphId}`,
    tags: meta.tags,
    collection: meta.collections[0] ?? null,
    ...overrides,
  };
}

function lexicalResponse(
  items: SearchResultItem[],
  query = 'retrieval',
): SearchResponse {
  return {
    query,
    normalizedTerms: [query.toLowerCase()],
    filters: emptySearchFilters(),
    idle: false,
    groups: {
      notes: items.filter((item) => item.group === 'note'),
      documents: items.filter((item) => item.group === 'document'),
      passages: items.filter((item) => item.group === 'passage'),
    },
    items,
    total: items.length,
    truncated: false,
  };
}

interface HarnessOptions {
  chunks?: RetrievalChunk[];
  docs?: RetrievalDocumentMeta[];
  entities?: GraphEntity[];
  graphState?: KnowledgeState;
  lexicalItems?: SearchResultItem[] | (() => Promise<SearchResponse>);
  vectors?: RetrievalVectorRow[];
  queryVector?: Float32Array | null;
  semanticReason?: { available: boolean; reason: RetrievalCapabilityReason };
  graph?: GraphSignalState;
  answersConfigured?: boolean;
  embedError?: string;
  extra?: Partial<HybridRetrievalDeps>;
}

function createHarness(options: HarnessOptions = {}) {
  const chunks = options.chunks ?? CHUNKS;
  const docs = options.docs ?? DOCUMENTS_META;
  const byId = new Map(chunks.map((entry) => [entry.id, entry]));
  const byDoc = new Map<string, RetrievalChunk[]>();
  for (const entry of chunks) {
    const list = byDoc.get(entry.documentId) ?? [];
    list.push(entry);
    byDoc.set(entry.documentId, list);
  }
  const byParagraph = new Map<string, RetrievalChunk>();
  const byBlock = new Map<string, RetrievalChunk>();
  const byChapter = new Map<string, RetrievalChunk>();
  const firstByDoc = new Map<string, RetrievalChunk>();
  for (const entry of chunks) {
    if (!firstByDoc.has(entry.documentId)) firstByDoc.set(entry.documentId, entry);
    if (!byChapter.has(`${entry.documentId}\u0000${entry.chapterId}`)) {
      byChapter.set(`${entry.documentId}\u0000${entry.chapterId}`, entry);
    }
    for (const paragraphId of entry.paragraphIds) {
      const key = `${entry.documentId}\u0000${paragraphId}`;
      if (!byParagraph.has(key)) byParagraph.set(key, entry);
    }
    if (entry.blockId) {
      const key = `${entry.documentId}\u0000${entry.blockId}`;
      if (!byBlock.has(key)) byBlock.set(key, entry);
    }
  }
  const graphState = options.graphState ?? makeGraphState();
  const vectors = options.vectors ?? [];
  const matrix = vectors.length > 0 ? VectorMatrix.fromRows(vectors, 4, MODEL_ID, MODEL_VERSION) : null;
  let lexicalCalls = 0;
  const deps: HybridRetrievalDeps = {
    getChunk: (chunkId) => byId.get(chunkId),
    getChunksForDocument: (documentId) => byDoc.get(documentId) ?? [],
    findChunkForAnchor: (documentId, anchor) => {
      if (anchor.paragraphId) {
        const found = byParagraph.get(`${documentId}\u0000${anchor.paragraphId}`);
        if (found) return found;
      }
      if (anchor.blockId) {
        const found = byBlock.get(`${documentId}\u0000${anchor.blockId}`);
        if (found) return found;
      }
      if (anchor.chapterId) {
        const found = byChapter.get(`${documentId}\u0000${anchor.chapterId}`);
        if (found) return found;
      }
      return firstByDoc.get(documentId);
    },
    getVectorMatrix: () => matrix,
    getIndexSnapshot: () => ({
      state: 'ready',
      chunks: chunks.length,
      vectors: vectors.length,
      pendingChunks: 0,
      semanticState: matrix ? 'enabled' : 'disabled',
    }),
    semanticCapability: () =>
      (options.semanticReason as { available: boolean; reason: RetrievalCapabilityReason } | undefined) ?? {
        available: Boolean(matrix),
        reason: matrix ? 'available' : 'model-not-enabled',
      },
    embedQuery: async () => {
      if (options.embedError) throw new Error(options.embedError);
      return options.queryVector === undefined
        ? new Float32Array([1, 0, 0, 0])
        : options.queryVector;
    },
    lexicalSearch: async (_query, _filters, _options) => {
      lexicalCalls += 1;
      if (typeof options.lexicalItems === 'function') return options.lexicalItems();
      if (options.lexicalItems) return lexicalResponse(options.lexicalItems);
      return lexicalResponse([
        searchItem(chunks.find((c) => c.id === 'pdf-1:c1:pdf-1:p1:0')!, 9),
        searchItem(chunks.find((c) => c.id === 'note-1:c1:note-1:p1:0')!, 7),
      ]);
    },
    getDocumentsMeta: async () => docs,
    getGraph: async () => options.graph ?? { status: 'ready', state: graphState },
    answersConfigured: async () => options.answersConfigured ?? false,
    ...options.extra,
  };
  return {
    deps,
    chunks,
    graphState,
    getLexicalCalls: () => lexicalCalls,
  };
}

function standardVectors() {
  return vectorRows([
    { chunk: CHUNKS[2], values: [80, 10, 0, 0], scale: 0.01 }, // pdf-1 p1
    { chunk: CHUNKS[0], values: [120, 0, 0, 0], scale: 0.01 }, // note-1 p1 (strongest)
    { chunk: CHUNKS[5], values: [40, 0, 0, 0], scale: 0.01 }, // pdf-2 p1
  ]);
}

describe('hybrid local Graph RAG retrieval', () => {
  it('fuses lexical, vector, and graph candidates with weighted RRF deterministically', async () => {
    const harness = createHarness({ vectors: standardVectors() });
    const first = await retrieveLocalHybrid(
      { query: 'retrieval', limit: 10 },
      harness.deps,
    );
    const second = await retrieveLocalHybrid(
      { query: 'retrieval', limit: 10 },
      harness.deps,
    );
    expect(second.results).toEqual(first.results);
    expect(second.relatedEntities).toEqual(first.relatedEntities);
    expect(second.graphPaths).toEqual(first.graphPaths);

    expect(first.idle).toBe(false);
    expect(first.capabilities).toEqual({
      lexical: true,
      semantic: true,
      graph: true,
      answers: false,
      reasons: {
        lexical: 'available',
        semantic: 'available',
        graph: 'available',
        answers: 'answers-not-configured',
      },
    });
    expect(first.results.length).toBeGreaterThan(0);
    const top = first.results[0];
    expect(top.documentId).toBe('pdf-1');
    expect(top.href).toContain('/reader/pdf-1?');
    expect(top.signals.lexicalRank).toBe(1);
    expect(top.signals.vectorRank).toBe(2);
    expect(top.signals.graphRank).toBe(1);
    const expectedRrf =
      DEFAULT_RRF_WEIGHTS.lexical / (DEFAULT_RRF_K + 1) +
      DEFAULT_RRF_WEIGHTS.vector / (DEFAULT_RRF_K + 2) +
      DEFAULT_RRF_WEIGHTS.graph / (DEFAULT_RRF_K + 1);
    expect(top.rrfScore).toBeCloseTo(expectedRrf, 10);
    expect(top.signals.entityBoost).toBeGreaterThan(1);
    expect(top.signals.entityBoost).toBeLessThanOrEqual(1.15);
    expect(top.score).toBeCloseTo(top.rrfScore * (top.signals.entityBoost ?? 1), 10);
    const pdfUrl = new URL(top.href, 'https://goosh.local');
    expect(pdfUrl.pathname).toBe('/reader/pdf-1');
    expect(pdfUrl.searchParams.get('chapter')).toBe('c1');
    expect(pdfUrl.searchParams.get('paragraph')).toBe('pdf-1:p1');

    const noteResult = first.results.find((result) => result.documentId === 'note-1');
    expect(noteResult).toBeTruthy();
    expect(noteResult?.href).toBe('/note/note-1');
    expect(noteResult?.signals.lexicalRank).toBe(2);
    expect(noteResult?.signals.vectorRank).toBe(1);
    expect(noteResult?.signals.graphRank).toBe(2);

    // Diagnostics report candidate signal counts and timing.
    expect(first.diagnostics.candidates.lexical).toBe(2);
    expect(first.diagnostics.candidates.vector).toBe(3);
    expect(first.diagnostics.candidates.graph).toBeGreaterThan(0);
    expect(first.diagnostics.rrf).toEqual({
      weights: DEFAULT_RRF_WEIGHTS,
      k: DEFAULT_RRF_K,
    });
    expect(first.diagnostics.timingMs.total).toBeGreaterThanOrEqual(0);
    expect(first.diagnostics.index.chunks).toBe(CHUNKS.length);

    expect(first.relatedEntities.some((entity) => entity.name === 'Café')).toBe(true);
    expect(first.graphPaths.length).toBeGreaterThan(0);
    const path = first.graphPaths[0];
    expect(path.seedEntityId).toBe('e-retrieval');
    expect(path.entities.length).toBeGreaterThanOrEqual(2);
    expect(path.relations[0].label).toBeTruthy();
    expect(path.relations[0].evidenceHrefs.length).toBeGreaterThan(0);
    for (const href of path.relations[0].evidenceHrefs) {
      expect(href.startsWith('/reader/') || href.startsWith('/note/')).toBe(true);
    }

    // Custom weights and k are configurable and reflected in diagnostics.
    const custom = createHarness({
      vectors: standardVectors(),
      extra: { weights: { lexical: 5, vector: 0.1, graph: 0.1 }, rrfK: 10 },
    });
    const weighted = await retrieveLocalHybrid({ query: 'retrieval' }, custom.deps);
    expect(weighted.results[0].documentId).toBe('pdf-1');
    expect(weighted.diagnostics.rrf).toEqual({
      weights: { lexical: 5, vector: 0.1, graph: 0.1 },
      k: 10,
    });
  });

  it('dedupes chunks, caps per document, respects limits/budget/filters, and sanitizes text', async () => {
    const htmlChunk = chunk(
      'note-1:c1:note-1:p3:0',
      'note-1',
      'note-1:p3',
      '<script>alert(1)</script>Safe <b>bold</b> retrieval text.',
      { chapterId: 'note-1-c1', chapterTitle: 'Reading Notes', orderIndex: 2 },
    );
    const chunks = [...CHUNKS, htmlChunk];
    const harness = createHarness({
      chunks,
      vectors: vectorRows([
        { chunk: CHUNKS[2], values: [120, 0, 0, 0] },
        { chunk: CHUNKS[3], values: [110, 0, 0, 0] },
        { chunk: CHUNKS[4], values: [100, 0, 0, 0] },
        { chunk: CHUNKS[5], values: [90, 0, 0, 0] },
        { chunk: CHUNKS[0], values: [80, 0, 0, 0] },
      ]),
      lexicalItems: [
        searchItem(CHUNKS[2], 10),
        searchItem(CHUNKS[2], 9), // duplicate lexical hit for same chunk
        searchItem(CHUNKS[3], 8),
        searchItem(CHUNKS[4], 7),
        searchItem(CHUNKS[5], 6),
        searchItem(htmlChunk, 5, { format: 'markdown', title: 'Reading Notes' }),
      ],
      extra: { maxPerDocument: 2 },
    });
    const response = await retrieveLocalHybrid(
      { query: 'retrieval', limit: 20 },
      harness.deps,
    );
    const counts = new Map<string, number>();
    for (const result of response.results) {
      counts.set(result.documentId, (counts.get(result.documentId) ?? 0) + 1);
    }
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
    expect(response.diagnostics.candidates.droppedByPerDocumentCap).toBeGreaterThan(0);
    // HTML is stripped from returned passage text and snippets.
    const sanitized = response.results.find((result) => result.chunkId === htmlChunk.id);
    if (sanitized) {
      expect(sanitized.text).not.toContain('<script');
      expect(sanitized.text).not.toContain('<b>');
      expect(sanitized.text).toContain('Safe bold retrieval text.');
      expect(sanitized.snippet).not.toContain('<script');
    } else {
      // Even if ranked out, no result carries raw HTML.
      expect(response.results.every((result) => !result.text.includes('<script'))).toBe(true);
    }

    const limited = await retrieveLocalHybrid(
      { query: 'retrieval', limit: 1 },
      createHarness({ vectors: standardVectors() }).deps,
    );
    expect(limited.results).toHaveLength(1);
    expect(limited.truncated).toBe(true);
    expect(limited.diagnostics.candidates.droppedByLimit).toBeGreaterThan(0);

    // Context budget: only as many long passages as fit under the cap.
    const longText = (label: string) => `${label} ${'retrieval context '.repeat(50)}`;
    const longDocA = chunk('long-a:1', 'long-a', 'long-a:p1', longText('alpha'), {
      chapterId: 'la',
    });
    const longDocB = chunk('long-b:1', 'long-b', 'long-b:p1', longText('beta'), {
      chapterId: 'lb',
    });
    const longDocC = chunk('long-c:1', 'long-c', 'long-c:p1', longText('gamma'), {
      chapterId: 'lc',
    });
    const longDocs: RetrievalDocumentMeta[] = ['long-a', 'long-b', 'long-c'].map(
      (id) => ({
        id,
        title: `Long ${id}`,
        format: 'text' as const,
        tags: [],
        collections: [],
        updatedAt: 1,
      }),
    );
    const budgetHarness = createHarness({
      chunks: [longDocA, longDocB, longDocC],
      docs: longDocs,
      vectors: [],
      semanticReason: { available: false, reason: 'model-not-enabled' },
      graph: { status: 'rebuilding', state: null },
      lexicalItems: [
        searchItem(longDocA, 10, { format: 'text', title: 'Long long-a' }),
        searchItem(longDocB, 9, { format: 'text', title: 'Long long-b' }),
        searchItem(longDocC, 8, { format: 'text', title: 'Long long-c' }),
      ],
      extra: { maxContextChars: 1000 },
    });
    const budget = await retrieveLocalHybrid(
      { query: 'retrieval', limit: 10 },
      budgetHarness.deps,
    );
    expect(budget.results).toHaveLength(1);
    expect(budget.contextChars).toBeLessThanOrEqual(1000);
    expect(budget.diagnostics.candidates.droppedByBudget).toBe(2);
    expect(budget.truncated).toBe(true);

    // Filters: format, tag, collection, documentId, and inline query filters.
    const noteOnly = await retrieveLocalHybrid(
      { query: 'retrieval', filters: { format: 'markdown' } },
      createHarness({ vectors: standardVectors() }).deps,
    );
    expect(noteOnly.results.every((result) => result.documentId === 'note-1')).toBe(true);
    expect(noteOnly.results.length).toBeGreaterThan(0);
    expect(noteOnly.diagnostics.candidates.droppedByFilters).toBeGreaterThan(0);

    const tagOnly = await retrieveLocalHybrid(
      { query: 'retrieval', filters: { tag: 'history' } },
      createHarness({ vectors: standardVectors() }).deps,
    );
    expect(tagOnly.results).toHaveLength(1);
    expect(tagOnly.results[0].documentId).toBe('pdf-2');

    const collectionOnly = await retrieveLocalHybrid(
      { query: 'retrieval', filters: { collection: 'Archive', format: 'pdf' } },
      createHarness({ vectors: standardVectors() }).deps,
    );
    expect(collectionOnly.results.every((result) => result.documentId.startsWith('pdf-'))).toBe(true);

    const docOnly = await retrieveLocalHybrid(
      { query: 'retrieval', filters: { documentId: 'pdf-2' } },
      createHarness({ vectors: standardVectors() }).deps,
    );
    expect(docOnly.results.map((result) => result.documentId)).toEqual(['pdf-2']);

    const inlineTag = await retrieveLocalHybrid(
      { query: 'retrieval tag:ideas' },
      createHarness({ vectors: standardVectors() }).deps,
    );
    expect(inlineTag.results.every((result) => result.documentId === 'note-1')).toBe(true);
  });

  it('reports answers capability when an endpoint is configured', async () => {
    const harness = createHarness({
      vectors: standardVectors(),
      answersConfigured: true,
    });
    const response = await retrieveLocalHybrid({ query: 'retrieval' }, harness.deps);
    expect(response.capabilities.answers).toBe(true);
    expect(response.capabilities.reasons.answers).toBe('available');
  });

  it('falls back cleanly for every missing or failing signal', async () => {
    // Model absent: lexical + graph only.
    const noModel = createHarness({ semanticReason: { available: false, reason: 'model-not-enabled' } });
    const lexicalGraph = await retrieveLocalHybrid({ query: 'retrieval' }, noModel.deps);
    expect(lexicalGraph.capabilities.semantic).toBe(false);
    expect(lexicalGraph.capabilities.graph).toBe(true);
    expect(lexicalGraph.capabilities.reasons.semantic).toBe('model-not-enabled');
    expect(lexicalGraph.results.some((result) => result.signals.lexicalRank !== undefined)).toBe(true);
    expect(lexicalGraph.results.some((result) => result.signals.graphRank !== undefined)).toBe(true);
    expect(lexicalGraph.results.every((result) => result.signals.vectorRank === undefined)).toBe(true);

    // Graph rebuilding: lexical + vector only.
    const rebuilding = createHarness({
      vectors: standardVectors(),
      graph: { status: 'rebuilding', state: null },
    });
    const lexicalVector = await retrieveLocalHybrid({ query: 'retrieval' }, rebuilding.deps);
    expect(lexicalVector.capabilities).toMatchObject({
      lexical: true,
      semantic: true,
      graph: false,
      reasons: { graph: 'graph-rebuilding' },
    });
    expect(lexicalVector.results.some((result) => result.signals.vectorRank !== undefined)).toBe(true);
    expect(lexicalVector.results.every((result) => result.signals.graphRank === undefined)).toBe(true);
    expect(lexicalVector.graphPaths).toEqual([]);
    expect(lexicalVector.relatedEntities).toEqual([]);
    expect(lexicalVector.relatedNotes).toEqual([]);

    // No vectors and missing graph: lexical only.
    const lexicalOnly = createHarness({
      semanticReason: { available: false, reason: 'no-vectors' },
      graph: { status: 'missing', state: null },
    });
    const onlyLexical = await retrieveLocalHybrid({ query: 'retrieval' }, lexicalOnly.deps);
    expect(onlyLexical.capabilities).toMatchObject({
      lexical: true,
      semantic: false,
      graph: false,
      reasons: { semantic: 'no-vectors', graph: 'graph-not-ready' },
    });
    expect(onlyLexical.results.every((result) => result.signals.vectorRank === undefined)).toBe(true);
    expect(onlyLexical.results.every((result) => result.signals.graphRank === undefined)).toBe(true);

    // Lexical failure: vector + graph still answer.
    const lexicalError = createHarness({
      vectors: standardVectors(),
      lexicalItems: async () => {
        throw new Error('fts5 unavailable');
      },
    });
    const withoutLexical = await retrieveLocalHybrid({ query: 'retrieval' }, lexicalError.deps);
    expect(withoutLexical.capabilities.lexical).toBe(false);
    expect(withoutLexical.capabilities.reasons.lexical).toBe('lexical-error');
    expect(withoutLexical.results.length).toBeGreaterThan(0);
    expect(withoutLexical.results.some((result) => result.signals.vectorRank !== undefined)).toBe(true);

    // Query embedding failure: lexical + graph.
    const embedError = createHarness({
      vectors: standardVectors(),
      embedError: 'worker crashed',
    });
    const noEmbedding = await retrieveLocalHybrid({ query: 'retrieval' }, embedError.deps);
    expect(noEmbedding.capabilities.semantic).toBe(false);
    expect(noEmbedding.capabilities.reasons.semantic).toBe('embedding-error');
    expect(noEmbedding.capabilities.graph).toBe(true);
    expect(noEmbedding.results.some((result) => result.signals.graphRank !== undefined)).toBe(true);

    // Dimension mismatch degrades like an embedding failure.
    const wrongDim = createHarness({
      vectors: standardVectors(),
      queryVector: new Float32Array([1, 0]),
    });
    const mismatch = await retrieveLocalHybrid({ query: 'retrieval' }, wrongDim.deps);
    expect(mismatch.capabilities.semantic).toBe(false);
    expect(mismatch.capabilities.reasons.semantic).toBe('embedding-error');

    // Graph error only removes graph signal.
    const graphError = createHarness({
      vectors: standardVectors(),
      graph: { status: 'error', state: null },
    });
    const graphFailed = await retrieveLocalHybrid({ query: 'retrieval' }, graphError.deps);
    expect(graphFailed.capabilities.graph).toBe(false);
    expect(graphFailed.capabilities.reasons.graph).toBe('graph-error');
    expect(graphFailed.capabilities.semantic).toBe(true);

    // Empty query is idle and never calls any candidate source.
    const idleHarness = createHarness({ vectors: standardVectors() });
    const idle = await retrieveLocalHybrid({ query: '   ' }, idleHarness.deps);
    expect(idle.idle).toBe(true);
    expect(idle.results).toEqual([]);
    expect(idle.capabilities.semantic).toBe(true);
    expect(idleHarness.getLexicalCalls()).toBe(0);

    // No matches across all signals returns an empty response without throwing.
    const none = await retrieveLocalHybrid(
      { query: 'zzzz-unmatched' },
      createHarness({
        vectors: standardVectors(),
        queryVector: new Float32Array([0, 0, 0, 0]),
        lexicalItems: [],
        graph: { status: 'ready', state: makeGraphState() },
      }).deps,
    );
    expect(none.results).toEqual([]);
    expect(none.total).toBe(0);
    expect(none.capabilities.lexical).toBe(true);
  });
});

describe('knowledge graph query resolution', () => {
  it('resolves folded names and aliases to seed entities', () => {
    const state = makeGraphState();
    expect(resolveGraphSeeds(state, 'retrieval', ['retrieval']).map((entity) => entity.id)).toContain(
      'e-retrieval',
    );
    expect(resolveGraphSeeds(state, 'CAFÉ', ['cafe']).map((entity) => entity.id)).toContain('e-cafe');
    expect(
      resolveGraphSeeds(state, 'cafeteria menu', ['cafeteria', 'menu']).map((entity) => entity.id),
    ).toContain('e-cafe');
    expect(
      resolveGraphSeeds(state, 'Reading Notes', ['reading', 'notes']).map((entity) => entity.id),
    ).toContain('e-note');
    expect(resolveGraphSeeds(state, 'passage retrieval', ['passage', 'retrieval'])).not.toHaveLength(0);
    expect(resolveGraphSeeds(state, 'completely unrelated words', ['completely', 'unrelated'])).toEqual(
      [],
    );
  });

  it('detects relation label hints in the query', () => {
    expect([...resolveRelationHints('what links to history', ['links', 'history'])]).toContain(
      'links_to',
    );
    expect([...resolveRelationHints('is a concept', ['concept'])]).toContain('is_a');
    expect([...resolveRelationHints('extracts from a source', ['extracts', 'source'])]).toContain(
      'extracts_from',
    );
    expect(resolveRelationHints('reading room notes', ['reading', 'room']).size).toBe(0);
  });

  it('expands 1–2 hops, maps evidence anchors to chunks, and returns related entities/notes and paths', () => {
    const harness = createHarness();
    const docsMeta = new Map(DOCUMENTS_META.map((meta) => [meta.id, meta]));
    const output = runGraphCandidates({
      state: harness.graphState,
      query: 'retrieval',
      normalizedTerms: ['retrieval'],
      allowedDocuments: null,
      documentsMeta: docsMeta,
      findChunkForAnchor: (documentId, anchor) =>
        harness.deps.findChunkForAnchor(documentId, anchor),
      graphLimit: 20,
      maxSeeds: 4,
    });
    const chunkIds = output.candidates.map((candidate) => candidate.chunk.id);
    // 1-hop: described_in note evidence + co_occurs_with cafe evidence.
    expect(chunkIds).toContain('note-1:c1:note-1:p1:0');
    expect(chunkIds).toContain('pdf-1:c1:pdf-1:p1:0');
    // 2-hop: note -> history links_to evidence on note-1 p2.
    expect(chunkIds).toContain('note-1:c1:note-1:p2:0');
    const ranks = output.candidates.map((candidate) => candidate.rank);
    expect(ranks).toEqual(ranks.map((_, index) => index + 1));

    const relatedIds = output.relatedEntities.map((entity) => entity.id);
    expect(relatedIds).toContain('e-cafe');
    expect(relatedIds).toContain('e-note');
    expect(relatedIds.length).toBeLessThanOrEqual(8);
    for (const entity of output.relatedEntities as RelatedEntity[]) {
      expect(entity.name).toBeTruthy();
      expect(entity.kind).toBeTruthy();
    }

    const historyNote = output.relatedNotes.find((note) => note.documentId === 'pdf-2');
    expect(historyNote).toBeTruthy();
    expect(historyNote?.reason).toMatch(/link|related|entity/);
    expect(historyNote?.href).toContain('/reader/pdf-2');
    expect(output.matchedNames).toContain('retrieval');
    expect(output.matchedNames).toContain('cafe');

    expect(output.graphPaths.length).toBeGreaterThan(0);
    expect(output.graphPaths.length).toBeLessThanOrEqual(6);
    const twoHop = output.graphPaths.find((path) => path.relations.length >= 2);
    expect(twoHop).toBeTruthy();
    for (const path of output.graphPaths as GraphPath[]) {
      expect(path.seedEntityId).toBeTruthy();
      expect(path.relations.every((relation) => relation.label.length > 0)).toBe(true);
      for (const href of path.relations.flatMap((relation) => relation.evidenceHrefs)) {
        expect(href.startsWith('/reader/') || href.startsWith('/note/')).toBe(true);
      }
      expect(Array.isArray(path.resultChunkIds)).toBe(true);
    }

    // Filtering limits evidence mapping to allowed documents.
    const filtered = runGraphCandidates({
      state: harness.graphState,
      query: 'retrieval',
      normalizedTerms: ['retrieval'],
      allowedDocuments: new Set(['pdf-2']),
      documentsMeta: docsMeta,
      findChunkForAnchor: (documentId, anchor) =>
        harness.deps.findChunkForAnchor(documentId, anchor),
      graphLimit: 20,
    });
    expect(filtered.candidates.every((candidate) => candidate.chunk.documentId === 'pdf-2')).toBe(true);
    expect(filtered.relatedNotes.every((note: RelatedNote) => note.documentId === 'pdf-2')).toBe(true);
  });

  it('reads block ids and chapter anchors when evidence carries them', () => {
    const blockChunk: RetrievalChunk = chunk(
      'pdf-9:c1:pdf-9:p1:0',
      'pdf-9',
      'pdf-9:p1',
      'Block anchored passage.',
      { chapterId: 'c1', blockId: 'block-x', pageStart: 1 },
    );
    const chapterChunk: RetrievalChunk = chunk(
      'pdf-9:c2:pdf-9:p2:0',
      'pdf-9',
      'pdf-9:p2',
      'Chapter anchored passage.',
      { chapterId: 'c2', pageStart: 2 },
    );
    const state = makeGraphState({
      entities: [
        {
          id: 'e-block',
          normalizedName: 'block term',
          displayName: 'Block Term',
          kind: 'term',
          occurrences: 1,
          evidence: [
            { documentId: 'pdf-9', blockId: 'block-x', snippet: 'Block anchored' },
            { documentId: 'pdf-9', chapterId: 'c2', snippet: 'Chapter anchored' },
          ],
        },
      ],
      relations: [],
    });
    const output = runGraphCandidates({
      state,
      query: 'block term',
      normalizedTerms: ['block', 'term'],
      allowedDocuments: null,
      documentsMeta: new Map([
        [
          'pdf-9',
          {
            id: 'pdf-9',
            title: 'Block Doc',
            format: 'pdf',
            tags: [],
            collections: [],
            updatedAt: 1,
          },
        ],
      ]),
      findChunkForAnchor: (documentId, anchor) => {
        if (documentId !== 'pdf-9') return undefined;
        if (anchor.blockId === 'block-x' || anchor.paragraphId === 'pdf-9:p1') return blockChunk;
        if (anchor.chapterId === 'c2') return chapterChunk;
        return blockChunk;
      },
      graphLimit: 10,
    });
    expect(output.candidates.map((candidate) => candidate.chunk.id)).toEqual([
      blockChunk.id,
      chapterChunk.id,
    ]);
  });
});

describe('local RetrievalBackend contract', () => {
  it('exposes retrieve() with typed response and diagnostics', async () => {
    const harness = createHarness({ vectors: standardVectors() });
    const backend = createLocalRetrievalBackend(harness.deps);
    expect(backend.id).toBe('local');
    const response = await backend.retrieve({ query: 'retrieval', limit: 5 });
    expect(response.results.length).toBeLessThanOrEqual(5);
    expect(response.diagnostics.timingMs).toBeTruthy();
    for (const result of response.results) {
      expect(result.chunkId).toBeTruthy();
      expect(result.title).toBeTruthy();
      expect(result.snippet.length).toBeGreaterThan(0);
      expect(result.signals.lexicalRank ?? result.signals.vectorRank ?? result.signals.graphRank).toBeDefined();
      expect(result.href).toMatch(/^\/(reader|note)\//);
    }
  });
});
