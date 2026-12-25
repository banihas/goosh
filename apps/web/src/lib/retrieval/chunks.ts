import type { Document, StoredChapter } from '../../types';
import { sha256Hex } from '../hash';
import { deriveNoteChapterLayout } from '../notes';
import { approximateTokenCount, splitLongParagraph } from '../rag/chunk';
import { documentSignature } from '../knowledge/derive';
import {
  RETRIEVAL_CHUNKER_VERSION,
  type RetrievalChunk,
} from './types';

export const DEFAULT_CHUNK_MAX_CHARS = 1000;
export const DEFAULT_CHUNK_OVERLAP_CHARS = 120;
export const MAX_CHUNK_OVERLAP_CHARS = 400;

export interface ChunkOptions {
  maxChars?: number;
  overlapChars?: number;
  chunkerVersion?: number;
}

interface ChunkPiece {
  text: string;
  paragraphId: string;
  blockId?: string;
  page: number;
  startOffset: number;
  endOffset: number;
}

interface ChunkDraft {
  text: string;
  chapterId: string;
  chapterTitle: string;
  paragraphId: string;
  paragraphIds: string[];
  blockId?: string;
  pageStart: number;
  pageEnd: number;
  startOffset: number;
  endOffset: number;
  ordinal: number;
}

/** Resolves the chapters a document contributes to local retrieval. */
export function chaptersForDocument(
  document: Pick<Document, 'id' | 'format' | 'title' | 'content'>,
  chapters?: StoredChapter[],
): StoredChapter[] {
  if (document.format === 'markdown') {
    if (chapters && chapters.length > 0) return chapters;
    return deriveNoteChapterLayout(
      document.id,
      document.content ?? '',
      document.title || 'Note',
    ).chapters;
  }
  return chapters ?? [];
}

/**
 * Content signature used to detect document edits between app launches.
 * Includes every field that changes chapter/paragraph text or anchors.
 */
export function retrievalDocumentSignature(
  document: Pick<
    Document,
    | 'id'
    | 'format'
    | 'title'
    | 'content'
    | 'contentDigest'
    | 'contentHash'
    | 'updatedAt'
    | 'tags'
    | 'aliases'
    | 'sourceRefs'
  >,
): string {
  return `${document.format}\u0001${documentSignature(document)}`;
}

/** Collapses runs of whitespace so chunk hashes ignore formatting noise. */
export function normalizeChunkText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const HTML_TAG = /<\/?[a-zA-Z][^>]*>/;
const SCRIPT_STYLE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

/**
 * Keeps chunk text plain: strips HTML markup that imported web content or
 * Markdown notes might carry, so retrieval never returns raw HTML. Code
 * paragraphs are left untouched.
 */
export function stripHtmlForRetrieval(text: string): string {
  if (!HTML_TAG.test(text)) return text;
  return text
    .replace(SCRIPT_STYLE, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function overlapTail(text: string, overlapChars: number): string {
  if (overlapChars <= 0 || text.length === 0) return '';
  if (text.length <= overlapChars) return '';
  const slice = text.slice(text.length - overlapChars);
  const space = slice.indexOf(' ');
  const cut = space >= 0 && space < slice.length - 1 ? slice.slice(space + 1) : slice;
  return cut.trim();
}

function chapterPieces(
  chapter: StoredChapter,
  maxChars: number,
  docOffset: { value: number },
): ChunkPiece[] {
  const pieces: ChunkPiece[] = [];
  for (const paragraph of chapter.paragraphs) {
    if (paragraph.kind === 'pagePlaceholder') continue;
    const raw = normalizeChunkText(paragraph.text ?? '');
    if (!raw) continue;
    const plain =
      paragraph.kind === 'code' ? raw : stripHtmlForRetrieval(raw);
    if (!plain) continue;
    const paragraphOffset = docOffset.value;
    docOffset.value += raw.length + 2;
    const texts =
      plain.length > maxChars ? splitLongParagraph(plain, maxChars) : [plain];
    let pieceOffset = paragraphOffset;
    texts.forEach((text, index) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      pieces.push({
        text: trimmed,
        paragraphId: paragraph.id,
        blockId: index === 0 ? paragraph.blockId : undefined,
        page: paragraph.sourcePage,
        startOffset: pieceOffset,
        endOffset: pieceOffset + trimmed.length,
      });
      pieceOffset += trimmed.length + 1;
    });
  }
  return pieces;
}

function buildChapterDrafts(
  chapter: StoredChapter,
  chapterIndex: number,
  options: { maxChars: number; overlapChars: number },
  docOffset: { value: number },
): ChunkDraft[] {
  const { maxChars, overlapChars } = options;
  const chapterTitle =
    chapter.title?.trim() || `Chapter ${chapterIndex + 1}`;
  const pieces = chapterPieces(chapter, maxChars, docOffset);
  const drafts: ChunkDraft[] = [];
  let current: ChunkPiece[] = [];
  let currentLen = 0;
  let prefixText = '';
  const ordinals = new Map<string, number>();

  const startChunk = (piece: ChunkPiece) => {
    if (prefixText && prefixText.length + 2 + piece.text.length > maxChars) {
      prefixText = '';
    }
    current = [piece];
    currentLen =
      (prefixText ? prefixText.length + 2 : 0) + piece.text.length;
  };

  const flush = () => {
    if (current.length === 0) return;
    const body = current.map((piece) => piece.text).join('\n\n');
    const text = prefixText ? `${prefixText}\n\n${body}` : body;
    if (!text.trim()) {
      current = [];
      currentLen = 0;
      prefixText = '';
      return;
    }
    const first = current[0];
    const paragraphIds: string[] = [];
    for (const piece of current) {
      if (!paragraphIds.includes(piece.paragraphId)) {
        paragraphIds.push(piece.paragraphId);
      }
    }
    const ordinal = ordinals.get(first.paragraphId) ?? 0;
    ordinals.set(first.paragraphId, ordinal + 1);
    const pages = current.map((piece) => piece.page).filter((page) => page > 0);
    const draft: ChunkDraft = {
      text,
      chapterId: chapter.id,
      chapterTitle,
      paragraphId: first.paragraphId,
      paragraphIds,
      pageStart: pages.length > 0 ? Math.min(...pages) : chapter.startPage,
      pageEnd: pages.length > 0 ? Math.max(...pages) : chapter.startPage,
      startOffset: first.startOffset,
      endOffset: current[current.length - 1].endOffset,
      ordinal,
    };
    const firstBlock = current.find((piece) => piece.blockId)?.blockId;
    if (firstBlock) draft.blockId = firstBlock;
    drafts.push(draft);
    prefixText = overlapTail(text, overlapChars);
    current = [];
    currentLen = 0;
  };

  for (const piece of pieces) {
    if (current.length === 0) {
      startChunk(piece);
    } else if (currentLen + 2 + piece.text.length <= maxChars) {
      current.push(piece);
      currentLen += 2 + piece.text.length;
    } else {
      flush();
      startChunk(piece);
    }
    if (current.length === 1 && piece.text.length >= maxChars) flush();
  }
  flush();
  return drafts;
}

/**
 * Builds deterministic, plain-text chunks for any stored document format.
 * Every chunk keeps stable anchors (document/chapter/paragraph/block/page) and
 * a content hash so unchanged chunks keep their embeddings on incremental
 * updates. Output order is document order: chapters by orderIndex, then chunks.
 */
export async function buildDocumentChunks(
  document: Pick<Document, 'id' | 'format' | 'title' | 'content'>,
  chapters: StoredChapter[],
  options: ChunkOptions = {},
): Promise<RetrievalChunk[]> {
  const maxChars = Math.max(
    200,
    Math.floor(options.maxChars ?? DEFAULT_CHUNK_MAX_CHARS),
  );
  const overlapChars = Math.max(
    0,
    Math.min(
      Math.min(MAX_CHUNK_OVERLAP_CHARS, Math.floor(maxChars * 0.25)),
      Math.floor(options.overlapChars ?? DEFAULT_CHUNK_OVERLAP_CHARS),
    ),
  );
  const chunkerVersion =
    options.chunkerVersion ?? RETRIEVAL_CHUNKER_VERSION;
  const ordered = [...chapters].sort((a, b) => a.orderIndex - b.orderIndex);
  const docOffset = { value: 0 };
  const drafts: ChunkDraft[] = [];
  ordered.forEach((chapter, index) => {
    drafts.push(
      ...buildChapterDrafts(
        chapter,
        index,
        { maxChars, overlapChars },
        docOffset,
      ),
    );
  });

  const chunks: RetrievalChunk[] = [];
  for (let orderIndex = 0; orderIndex < drafts.length; orderIndex += 1) {
    const draft = drafts[orderIndex];
    const bytes = new TextEncoder().encode(draft.text);
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    const contentHash = await sha256Hex(buffer);
    const chunk: RetrievalChunk = {
      id: `${document.id}:${draft.chapterId}:${draft.paragraphId}:${draft.ordinal}`,
      documentId: document.id,
      chapterId: draft.chapterId,
      chapterTitle: draft.chapterTitle,
      paragraphId: draft.paragraphId,
      paragraphIds: draft.paragraphIds,
      orderIndex,
      pageStart: draft.pageStart,
      pageEnd: draft.pageEnd,
      startOffset: draft.startOffset,
      endOffset: draft.endOffset,
      text: draft.text,
      contentHash,
      tokenCount: approximateTokenCount(draft.text),
      charCount: draft.text.length,
      chunkerVersion,
    };
    if (draft.blockId) chunk.blockId = draft.blockId;
    chunks.push(chunk);
  }
  return chunks;
}

/** Deterministic structural check so corrupt chunk rows trigger a rebuild. */
export function isValidRetrievalChunk(value: unknown): value is RetrievalChunk {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === 'string' &&
    typeof row.documentId === 'string' &&
    typeof row.chapterId === 'string' &&
    typeof row.chapterTitle === 'string' &&
    typeof row.paragraphId === 'string' &&
    Array.isArray(row.paragraphIds) &&
    row.paragraphIds.every((item) => typeof item === 'string') &&
    (row.blockId === undefined || typeof row.blockId === 'string') &&
    typeof row.orderIndex === 'number' &&
    Number.isFinite(row.orderIndex) &&
    typeof row.pageStart === 'number' &&
    typeof row.pageEnd === 'number' &&
    typeof row.startOffset === 'number' &&
    typeof row.endOffset === 'number' &&
    typeof row.text === 'string' &&
    typeof row.contentHash === 'string' &&
    typeof row.tokenCount === 'number' &&
    typeof row.charCount === 'number' &&
    typeof row.chunkerVersion === 'number'
  );
}

/** Plain text for display, guaranteed free of executable markup. */
export function safeRetrievalText(text: string): string {
  return stripHtmlForRetrieval(
    text
      .replace(SCRIPT_STYLE, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' '),
  );
}
