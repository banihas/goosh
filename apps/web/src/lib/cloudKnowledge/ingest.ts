import type {
  Collection,
  CollectionDocument,
  Document,
  StoredChapter,
} from '../../types';
import { sha256Hex } from '../hash';
import { buildBookChunks } from '../rag/chunk';
import type { CloudIngestChunk, CloudIngestRequest } from './types';

export function cloudDocumentHash(
  document: Pick<Document, 'id' | 'contentHash'>,
): string {
  return document.contentHash || document.id;
}

async function stableChunkListHash(chunks: CloudIngestChunk[]): Promise<string> {
  const bytes = new TextEncoder().encode(
    chunks.map((chunk) => `${chunk.chunkIndex}:${chunk.contentHash ?? ''}`).join('|'),
  );
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return sha256Hex(buffer);
}

/**
 * Builds the opt-in cloud ingestion payload from on-device extracted chunks.
 * Original file bytes, covers, annotations, and local paths are never included.
 */
export async function buildCloudIngestRequest(
  document: Document,
  chapters: StoredChapter[],
  workspaceId: string,
): Promise<CloudIngestRequest | null> {
  const plan = await buildBookChunks(document, chapters);
  if (plan.chunks.length === 0) return null;
  const chunks: CloudIngestChunk[] = plan.chunks.map((chunk) => ({
    chunkIndex: chunk.chunkIndex,
    content: chunk.content,
    contentHash: chunk.contentHash,
    tokenCount: chunk.tokenCount,
    pageStart: chunk.pageStart,
    pageEnd: chunk.pageEnd,
    chapterId: chunk.chapterId,
    chapterTitle: chunk.chapterTitle,
    paragraphId: chunk.paragraphId,
    section: chunk.section,
  }));
  const contentHash = await stableChunkListHash(chunks);
  return {
    workspaceId,
    documentHash: cloudDocumentHash(document),
    format: document.format,
    title: document.title,
    author: document.author,
    tags: [...(document.tags ?? [])],
    contentHash,
    ...(document.format === 'markdown' ? { content: document.content ?? '' } : {}),
    chunks,
    totalChunks: chunks.length,
    reset: true,
    final: true,
  };
}

export function cloudDocumentMap(
  documents: Document[],
): Map<string, Document> {
  const map = new Map<string, Document>();
  for (const document of documents) {
    map.set(cloudDocumentHash(document), document);
  }
  return map;
}

export function cloudDocumentIdHashes(
  documents: Document[],
  collections: Collection[],
  collectionDocuments: CollectionDocument[],
  filters: { collection?: string; documentId?: string },
): string[] | undefined {
  if (filters.documentId) {
    const document = documents.find((item) => item.id === filters.documentId);
    return document ? [cloudDocumentHash(document)] : [];
  }
  const collectionName = filters.collection?.trim();
  if (!collectionName) return undefined;
  const normalized = collectionName.toLowerCase();
  const collectionIds = new Set(
    collections
      .filter((collection) => collection.name.trim().toLowerCase() === normalized)
      .map((collection) => collection.id),
  );
  const hashes = new Set<string>();
  for (const document of documents) {
    if ((document.collection ?? '').trim().toLowerCase() === normalized) {
      hashes.add(cloudDocumentHash(document));
    }
  }
  for (const membership of collectionDocuments) {
    if (!collectionIds.has(membership.collectionId)) continue;
    const document = documents.find((item) => item.id === membership.documentId);
    if (document) hashes.add(cloudDocumentHash(document));
  }
  return [...hashes].sort();
}

export interface CloudLocalDocumentLink {
  available: boolean;
  href: string | null;
  reason: 'ok' | 'missing' | 'metadata_only';
  documentId: string | null;
}

/** Maps a workspace cloud document hash to a local reader/note link. */
export function cloudLocalDocumentLink(
  documents: Document[],
  documentHash: string,
  anchor: {
    chapterId?: string | null;
    paragraphId?: string | null;
    blockId?: string | null;
  } = {},
): CloudLocalDocumentLink {
  const document = documents.find(
    (item) => cloudDocumentHash(item) === documentHash,
  );
  if (!document) {
    return { available: false, href: null, reason: 'missing', documentId: null };
  }
  if (document.format !== 'markdown' && document.hasLocalPdf === false) {
    return {
      available: false,
      href: null,
      reason: 'metadata_only',
      documentId: document.id,
    };
  }
  if (document.format === 'markdown') {
    return {
      available: true,
      href: `/note/${encodeURIComponent(document.id)}`,
      reason: 'ok',
      documentId: document.id,
    };
  }
  const params = new URLSearchParams();
  if (anchor.chapterId) params.set('chapter', anchor.chapterId);
  if (anchor.paragraphId) params.set('paragraph', anchor.paragraphId);
  const query = params.toString();
  return {
    available: true,
    href: `/reader/${encodeURIComponent(document.id)}${query ? `?${query}` : ''}`,
    reason: 'ok',
    documentId: document.id,
  };
}
