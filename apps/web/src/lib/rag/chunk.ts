import type { Document, Paragraph, StoredChapter } from '../../types';
import { sha256Hex } from '../hash';

export interface RagChunkDraft {
  chunkIndex: number;
  content: string;
  contentHash: string;
  tokenCount: number;
  pageStart: number;
  pageEnd: number;
  chapterId: string;
  chapterTitle: string;
  paragraphId: string;
  section: string;
}

export interface BookChunkPlan {
  contentHash: string;
  chunks: RagChunkDraft[];
}

export interface ChunkOptions {
  maxChars?: number;
  minChars?: number;
}

const DEFAULT_MAX_CHARS = 1200;

export function approximateTokenCount(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

/** Splits an oversized paragraph at a word/sentence boundary into pieces no
 * longer than maxChars. */
export function splitLongParagraph(text: string, maxChars: number): string[] {
  const limit = Math.max(200, maxChars);
  const pieces: string[] = [];
  let remaining = text.replace(/\s+/g, ' ').trim();
  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf(' ', limit);
    if (cut < limit * 0.5) {
      const sentence = remaining.slice(0, limit).search(/[.!?]\s[^.!?]*$/);
      cut = sentence > 0 ? sentence + 1 : limit;
    }
    const piece = remaining.slice(0, cut).trim();
    if (piece) pieces.push(piece);
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) pieces.push(remaining);
  return pieces;
}

function hashText(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return sha256Hex(buffer);
}

interface GroupedParagraph {
  text: string;
  paragraphId: string;
  page: number;
}

function groupChapterParagraphs(
  chapter: StoredChapter,
  maxChars: number,
): GroupedParagraph[][] {
  const groups: GroupedParagraph[][] = [];
  let current: GroupedParagraph[] = [];
  let currentLength = 0;

  const flush = () => {
    if (current.length > 0) groups.push(current);
    current = [];
    currentLength = 0;
  };

  const pushParagraph = (paragraph: Paragraph, text: string) => {
    const pieces = text.length > maxChars ? splitLongParagraph(text, maxChars) : [text];
    for (const piece of pieces) {
      const trimmed = piece.trim();
      if (!trimmed) continue;
      const cost = trimmed.length + (current.length > 0 ? 2 : 0);
      if (current.length > 0 && currentLength + cost > maxChars) {
        flush();
      }
      current.push({
        text: trimmed,
        paragraphId: paragraph.id,
        page: paragraph.sourcePage,
      });
      currentLength += trimmed.length + (current.length > 1 ? 2 : 0);
      if (trimmed.length >= maxChars) flush();
    }
  };

  for (const paragraph of chapter.paragraphs) {
    if (paragraph.kind === 'pagePlaceholder') continue;
    const text = paragraph.text.trim();
    if (!text) continue;
    pushParagraph(paragraph, text);
  }
  flush();
  return groups;
}

/** Builds deterministic, metadata-annotated chunks from a book's extracted
 * chapters. Only paragraphs the reader explicitly chose to index are included;
 * every chunk keeps the chapter/paragraph/page anchor the reader jumps to. */
export async function buildBookChunks(
  book: Pick<Document, 'id' | 'title' | 'contentHash'>,
  chapters: StoredChapter[],
  options: ChunkOptions = {},
): Promise<BookChunkPlan> {
  const maxChars = Math.max(200, options.maxChars ?? DEFAULT_MAX_CHARS);
  const drafts: Omit<RagChunkDraft, 'chunkIndex'>[] = [];

  for (const chapter of chapters) {
    const chapterTitle = chapter.title.trim() || `Chapter ${chapter.orderIndex + 1}`;
    const groups = groupChapterParagraphs(chapter, maxChars);
    for (const group of groups) {
      const content = group
        .map((entry) => entry.text)
        .join('\n\n')
        .trim();
      if (!content) continue;
      const pages = group.map((entry) => entry.page).filter((page) => page > 0);
      const pageStart = pages.length > 0 ? Math.min(...pages) : chapter.startPage;
      const pageEnd = pages.length > 0 ? Math.max(...pages) : chapter.startPage;
      const first = group[0];
      drafts.push({
        content,
        contentHash: await hashText(content),
        tokenCount: approximateTokenCount(content),
        pageStart,
        pageEnd,
        chapterId: chapter.id,
        chapterTitle,
        paragraphId: first.paragraphId,
        section: chapterTitle,
      });
    }
  }

  const chunks: RagChunkDraft[] = drafts.map((draft, index) => ({
    ...draft,
    chunkIndex: index,
  }));

  if (chunks.length === 0) return { contentHash: '', chunks: [] };

  const contentHash = await hashText(
    JSON.stringify({
      bookId: book.id,
      bookHash: book.contentHash || book.id,
      title: book.title,
      chunks: chunks.map((chunk) => ({
        chunkIndex: chunk.chunkIndex,
        chapterId: chunk.chapterId,
        chapterTitle: chunk.chapterTitle,
        paragraphId: chunk.paragraphId,
        pageStart: chunk.pageStart,
        pageEnd: chunk.pageEnd,
        contentHash: chunk.contentHash,
      })),
    }),
  );

  return { contentHash, chunks };
}
