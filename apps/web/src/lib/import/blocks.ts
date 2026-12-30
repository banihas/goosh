import type {
  Document,
  DocumentFormat,
  Figure,
  Paragraph,
  ParagraphKind,
  StoredChapter,
  TocEntry,
} from '../../types';
import { fnv1a32 } from '../hash';
import { ImportError } from '../importErrors';

export const MAX_CHAPTERS = 500;
export const MAX_PARAGRAPHS = 20000;
export const MAX_FIGURES = 40;
export const MAX_FIGURE_BYTES = 4 * 1024 * 1024;
export const MAX_TOTAL_FIGURE_BYTES = 16 * 1024 * 1024;

export const MAX_TEXT_BYTES = 20 * 1024 * 1024;
export const MAX_HTML_BYTES = 20 * 1024 * 1024;
export const MAX_DOCX_BYTES = 40 * 1024 * 1024;
export const MAX_EPUB_BYTES = 80 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 1200;
export const MAX_ZIP_ENTRY_BYTES = 25 * 1024 * 1024;
export const MAX_ZIP_TOTAL_BYTES = 160 * 1024 * 1024;

export type ImportBlockKind =
  | 'heading'
  | 'body'
  | 'quote'
  | 'listItem'
  | 'code'
  | 'table'
  | 'pagePlaceholder';

export interface ImportBlock {
  kind: ImportBlockKind;
  text: string;
  /** Heading level for `heading` blocks (1-6). */
  level?: number;
  /** Explicit stable block id (for example from Obsidian-style markers). */
  blockId?: string;
}

export interface ImportChapter {
  title: string;
  blocks: ImportBlock[];
}

export interface ParsedFigureSpec {
  chapterIndex: number;
  beforeBlockIndex: number | null;
  caption: string;
  dataUrl: string;
  width: number;
  height: number;
  sourcePage?: number;
}

export interface ParsedContent {
  chapters: ImportChapter[];
  figureSpecs: ParsedFigureSpec[];
  toc?: TocEntry[];
}

export interface FinalizedContent {
  chapters: StoredChapter[];
  figures: Figure[];
  toc: TocEntry[];
  wordCount: number;
}

function paragraphKind(kind: ImportBlockKind): ParagraphKind {
  switch (kind) {
    case 'heading':
      return 'heading';
    case 'quote':
      return 'quote';
    case 'listItem':
      return 'listItem';
    case 'code':
      return 'code';
    case 'pagePlaceholder':
      return 'pagePlaceholder';
    default:
      return 'body';
  }
}

function stableBlockId(
  chapterIndex: number,
  blockIndex: number,
  block: ImportBlock,
  used: Set<string>,
): string {
  if (block.blockId && !used.has(block.blockId)) {
    used.add(block.blockId);
    return block.blockId;
  }
  const base =
    block.blockId ??
    `b${fnv1a32(`${chapterIndex}:${blockIndex}:${block.kind}:${block.level ?? 0}:${block.text}`).toString(16).padStart(8, '0')}`;
  let candidate = base;
  let suffix = 1;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Turns parser blocks into the shared StoredChapter/Paragraph/Figure rows.
 * Every paragraph gets a stable `blockId` and id so highlights, bookmarks and
 * note source anchors survive re-imports and edits.
 */
export function finalizeParsedContent(
  documentId: string,
  parsed: ParsedContent,
): FinalizedContent {
  const chaptersInput = parsed.chapters.filter(
    (chapter) => chapter.blocks.length > 0 || chapter.title.trim().length > 0,
  );
  if (chaptersInput.length > MAX_CHAPTERS) {
    throw new ImportError({
      code: 'too-large',
      title: 'Too many chapters',
      message: `This document has more than ${MAX_CHAPTERS} chapters. Split it and import the parts separately.`,
      actions: ['choose'],
    });
  }
  let totalParagraphs = 0;
  for (const chapter of chaptersInput) totalParagraphs += chapter.blocks.length;
  if (totalParagraphs > MAX_PARAGRAPHS) {
    throw new ImportError({
      code: 'too-large',
      title: 'Document is too long',
      message: `This document has more than ${MAX_PARAGRAPHS} text blocks. Split it and import the parts separately.`,
      actions: ['choose'],
    });
  }

  const usedBlockIds = new Set<string>();
  let paragraphIndex = 0;
  const paragraphIdByChapterBlock = new Map<string, string>();
  const chapters: StoredChapter[] = chaptersInput.map((chapter, chapterIndex) => {
    const chapterId = `${documentId}-c${chapterIndex}`;
    const paragraphs: Paragraph[] = chapter.blocks
      .map((block, blockIndex) => {
        const text = block.kind === 'code' ? block.text : block.text.trim();
        if (!text) return null;
        const blockId = stableBlockId(chapterIndex, blockIndex, { ...block, text }, usedBlockIds);
        const id = `${documentId}:${blockId}`;
        paragraphIdByChapterBlock.set(`${chapterIndex}:${blockIndex}`, id);
        const paragraph: Paragraph = {
          id,
          documentId,
          chapterId,
          orderIndex: paragraphIndex++,
          kind: paragraphKind(block.kind),
          text,
          sourcePage: 0,
          blockId,
        };
        return paragraph;
      })
      .filter((paragraph): paragraph is Paragraph => paragraph !== null);
    const title =
      chapter.title.trim() ||
      chapter.blocks.find((block) => block.kind === 'heading')?.text.trim() ||
      `Section ${chapterIndex + 1}`;
    return {
      id: chapterId,
      documentId,
      title,
      orderIndex: chapterIndex,
      startPage: 0,
      paragraphs,
    };
  });

  const figures: Figure[] = [];
  let totalFigureBytes = 0;
  for (const spec of parsed.figureSpecs) {
    if (figures.length >= MAX_FIGURES) break;
    if (spec.dataUrl.length * 0.75 > MAX_FIGURE_BYTES) continue;
    if (totalFigureBytes + spec.dataUrl.length > MAX_TOTAL_FIGURE_BYTES) break;
    const chapter = chapters[spec.chapterIndex];
    if (!chapter) continue;
    totalFigureBytes += spec.dataUrl.length;
    let beforeParagraphId: string | null = null;
    if (spec.beforeBlockIndex !== null) {
      for (
        let index = Math.min(spec.beforeBlockIndex, chaptersInput[spec.chapterIndex].blocks.length - 1);
        index >= 0;
        index -= 1
      ) {
        const candidate = paragraphIdByChapterBlock.get(`${spec.chapterIndex}:${index}`);
        if (candidate) {
          beforeParagraphId = candidate;
          break;
        }
      }
    }
    figures.push({
      id: `${documentId}-f${figures.length + 1}`,
      documentId,
      chapterId: chapter.id,
      orderIndex: figures.length,
      beforeParagraphId,
      sourcePage: spec.sourcePage ?? 0,
      caption: spec.caption.trim(),
      dataUrl: spec.dataUrl,
      width: spec.width,
      height: spec.height,
    });
  }

  const toc: TocEntry[] =
    parsed.toc && parsed.toc.length > 0
      ? parsed.toc
      : buildOutlineToc(
          documentId,
          chaptersInput,
          chapters,
          paragraphIdByChapterBlock,
        );

  const wordCount = countChapterWords(chapters);
  return { chapters, figures, toc, wordCount };
}

function normalizeHeadingTitle(value: string): string {
  return cleanText(value).toLocaleLowerCase();
}

/**
 * Builds a nested table of contents from chapter rows and heading blocks.
 * Each chapter is a top-level entry; heading paragraphs become descendants
 * following their heading levels. The first heading that duplicates the
 * chapter title is represented by the chapter entry itself.
 */
function buildOutlineToc(
  documentId: string,
  chaptersInput: ImportChapter[],
  chapters: StoredChapter[],
  paragraphIdByChapterBlock: Map<string, string>,
): TocEntry[] {
  const entries: TocEntry[] = [];
  let order = 0;
  chaptersInput.forEach((input, chapterIndex) => {
    const chapter = chapters[chapterIndex];
    if (!chapter) return;
    const chapterEntry: TocEntry = {
      id: `${documentId}-t${order + 1}`,
      parentId: null,
      title: chapter.title,
      depth: 0,
      orderIndex: order,
      targetChapterId: chapter.id,
      targetParagraphId: chapter.paragraphs[0]?.id ?? '',
    };
    order += 1;
    entries.push(chapterEntry);
    const stack: Array<{ level: number; id: string; depth: number }> = [
      { level: 0, id: chapterEntry.id, depth: 0 },
    ];
    let matchedChapterHeading = false;
    const chapterTitleKey = normalizeHeadingTitle(chapter.title);
    input.blocks.forEach((block, blockIndex) => {
      if (block.kind !== 'heading') return;
      const paragraphId = paragraphIdByChapterBlock.get(
        `${chapterIndex}:${blockIndex}`,
      );
      if (!paragraphId) return;
      const text = cleanText(block.text);
      if (!text) return;
      const level = Math.max(1, Math.min(6, Math.round(block.level ?? 2)));
      if (
        !matchedChapterHeading &&
        normalizeHeadingTitle(text) === chapterTitleKey
      ) {
        matchedChapterHeading = true;
        chapterEntry.targetParagraphId = paragraphId;
        stack[0].level = level;
        return;
      }
      while (stack.length > 1 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      const parent = stack[stack.length - 1];
      const entry: TocEntry = {
        id: `${documentId}-t${order + 1}`,
        parentId: parent.id,
        title: text,
        depth: parent.depth + 1,
        orderIndex: order,
        targetChapterId: chapter.id,
        targetParagraphId: paragraphId,
      };
      order += 1;
      entries.push(entry);
      stack.push({ level, id: entry.id, depth: entry.depth });
    });
  });
  return entries;
}

export function countChapterWords(chapters: StoredChapter[]): number {
  let count = 0;
  for (const chapter of chapters) {
    for (const paragraph of chapter.paragraphs) {
      if (paragraph.kind === 'pagePlaceholder') continue;
      const words = paragraph.text.match(/[\p{L}\p{N}]+/gu);
      if (words) count += words.length;
    }
  }
  return count;
}

export interface ImportedDocumentInput {
  id?: string;
  format: DocumentFormat;
  title: string;
  author?: string;
  fileName: string;
  contentHash: string;
  coverDataUrl?: string | null;
  description?: string;
  tags?: string[];
  aliases?: string[];
  language?: string;
  sourceUrl?: string;
  pageCount?: number;
  sizeBytes: number;
  toc: TocEntry[];
  wordCount: number;
  pdfBytes: ArrayBuffer;
  now?: number;
  ocrStatus?: 'text' | 'empty';
}

export function makeImportedDocument(input: ImportedDocumentInput): Document {
  const now = input.now ?? Date.now();
  const shortHash = input.contentHash.slice(0, 20) || 'local';
  const id = input.id ?? `bk_${shortHash}`;
  const title = input.title.trim() || 'Untitled';
  return {
    id,
    format: input.format,
    title,
    author: input.author?.trim() ?? '',
    fileName: input.fileName,
    contentHash: input.contentHash,
    pageCount: input.pageCount ?? 0,
    coverDataUrl: input.coverDataUrl ?? null,
    description: input.description?.trim() ?? '',
    tags: input.tags ?? [],
    collection: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: input.sizeBytes,
    pdfBytes: input.pdfBytes,
    toc: input.toc,
    progressPercent: 0,
    progressChapterTitle: null,
    finished: false,
    sample: false,
    hasLocalPdf: true,
    dirty: true,
    deletedAt: null,
    wordCount: input.wordCount,
    ...(input.aliases && input.aliases.length > 0 ? { aliases: input.aliases } : {}),
    ...(input.language?.trim() ? { language: input.language.trim() } : {}),
    ...(input.sourceUrl?.trim() ? { sourceUrl: input.sourceUrl.trim() } : {}),
    ...(input.ocrStatus ? { ocrStatus: input.ocrStatus } : {}),
  };
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

export function mimeTypeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'application/octet-stream';
}

export function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Basic HTML-entity-free plain text cleanup for titles. */
export function cleanText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function parseTagList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .replace(/^\[|\]$/g, '')
      .split(/[,\n]/)
      .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
  }
  return [];
}
