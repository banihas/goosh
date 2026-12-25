import type { Document, StoredChapter } from '../types';
import type {
  RetrievalChunk,
  RetrievalMeta,
  RetrievalVectorRow,
} from '../lib/retrieval/types';
import { RETRIEVAL_INDEX_VERSION, RETRIEVAL_CHUNKER_VERSION } from '../lib/retrieval/types';

export function makeRetrievalDoc(
  id: string,
  overrides: Partial<Document> = {},
): Document {
  return {
    id,
    format: 'pdf',
    title: `Document ${id}`,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `doc-hash-${id}`,
    pageCount: 2,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 10,
    updatedAt: 20,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    ...overrides,
  };
}

export function makeRetrievalChapter(
  documentId: string,
  chapterId: string,
  paragraphs: Array<{ id: string; text: string; page?: number; blockId?: string }>,
  title = `Chapter ${chapterId}`,
  orderIndex = 0,
): StoredChapter {
  return {
    id: chapterId,
    documentId,
    title,
    orderIndex,
    startPage: paragraphs[0]?.page ?? 1,
    paragraphs: paragraphs.map((paragraph, index) => ({
      id: paragraph.id,
      documentId,
      chapterId,
      orderIndex: index,
      kind: 'body' as const,
      text: paragraph.text,
      sourcePage: paragraph.page ?? 1,
      ...(paragraph.blockId ? { blockId: paragraph.blockId } : {}),
    })),
  };
}

export function makeChunk(
  partial: Partial<RetrievalChunk> & { id: string; documentId: string },
): RetrievalChunk {
  const heading = partial.chapterTitle ?? 'Chapter 1';
  return {
    chapterId: 'c1',
    chapterTitle: heading,
    paragraphId: 'p1',
    paragraphIds: ['p1'],
    orderIndex: 0,
    pageStart: 1,
    pageEnd: 1,
    startOffset: 0,
    endOffset: 10,
    text: 'Sample passage text.',
    contentHash: `hash-${partial.id}`,
    tokenCount: 4,
    charCount: 20,
    chunkerVersion: RETRIEVAL_CHUNKER_VERSION,
    ...partial,
  };
}

export function makeVectorRow(
  chunk: Pick<RetrievalChunk, 'id' | 'documentId' | 'contentHash'>,
  values: number[] = [127, 0, -127, 0],
  scale = 0.01,
  model: { id?: string; version?: string } = {},
): RetrievalVectorRow {
  return {
    chunkId: chunk.id,
    documentId: chunk.documentId,
    contentHash: chunk.contentHash,
    modelId: model.id ?? 'Xenova/all-MiniLM-L6-v2',
    modelVersion: model.version ?? 'minilm-l6-v2-q8-384',
    dim: values.length,
    scale,
    vector: Int8Array.from(values),
  };
}

export function makeMeta(
  overrides: Partial<RetrievalMeta> = {},
): RetrievalMeta {
  return {
    version: RETRIEVAL_INDEX_VERSION,
    chunkerVersion: RETRIEVAL_CHUNKER_VERSION,
    modelId: null,
    modelDim: null,
    modelVersion: null,
    builtAt: 10,
    updatedAt: 20,
    counts: { documents: 0, chunks: 0, embeddedChunks: 0 },
    docSignatures: {},
    ...overrides,
  };
}
