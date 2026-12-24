import type {
  Document,
  Highlight,
  DocumentFormat,
  NoteSourceRef,
  Paragraph,
  ParagraphKind,
  StoredChapter,
} from '../types';
import { fnv1a32, newId } from './hash';

export const FORMAT_LABELS: Record<DocumentFormat, string> = {
  pdf: 'PDF',
  epub: 'EPUB',
  markdown: 'Markdown note',
  html: 'HTML',
  docx: 'Word',
  text: 'Text',
  image: 'Image',
};

export function formatLabel(format: DocumentFormat): string {
  return FORMAT_LABELS[format] ?? format;
}

export function isNoteDocument(document: Pick<Document, 'format'>): boolean {
  return document.format === 'markdown';
}

const BLOCK_ID_PATTERN = /\s+\^([A-Za-z0-9][A-Za-z0-9-]*)\s*$/;
const ATX_HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE_PATTERN = /^\s*(```+|~~~+)\s*([\w-]*)\s*$/;
const LIST_ITEM_PATTERN = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/;
const QUOTE_PATTERN = /^\s*>\s?(.*)$/;
const HR_PATTERN = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

function extractBlockId(text: string): { text: string; blockId?: string } {
  const match = text.match(BLOCK_ID_PATTERN);
  if (!match) return { text: text.trim() };
  return {
    text: text.slice(0, match.index).trim(),
    blockId: match[1],
  };
}

/** Approximate word count for a Markdown note (markdown punctuation ignored). */
export function countNoteWords(markdown: string): number {
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~`|()[\]-]/g, ' ')
    .trim();
  if (!stripped) return 0;
  return stripped.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

/** First ATX heading text in a note, used as the default title. */
export function deriveNoteTitle(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let inFence = false;
  for (const line of lines) {
    if (FENCE_PATTERN.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = line.match(ATX_HEADING_PATTERN);
    if (match) {
      const { text } = extractBlockId(match[2]);
      if (text) return text;
    }
  }
  return '';
}

interface RawBlock {
  kind: ParagraphKind;
  text: string;
  startLine: number;
  endLine: number;
}

export interface NoteBlockSpan {
  chapterIndex: number;
  chapterId: string;
  paragraphId: string;
  blockId: string;
  kind: ParagraphKind;
  text: string;
  startLine: number;
  endLine: number;
}

export interface NoteHeadingSpan {
  chapterIndex: number;
  chapterId: string;
  line: number;
  blockId?: string;
}

export interface NoteChapterLayout {
  chapters: StoredChapter[];
  blocks: NoteBlockSpan[];
  headings: NoteHeadingSpan[];
}

/** Removes a trailing Obsidian `^block-id` marker from a block of text. */
export function stripTrailingBlockId(text: string): { text: string; blockId?: string } {
  return extractBlockId(text);
}

function generatedBlockId(kind: ParagraphKind, text: string): string {
  return `b${fnv1a32(`${kind}:${text}`).toString(16).padStart(8, '0')}`;
}

function kindForLine(line: string): ParagraphKind {
  if (QUOTE_PATTERN.test(line)) return 'quote';
  if (LIST_ITEM_PATTERN.test(line)) return 'listItem';
  return 'body';
}

function stripListMarker(line: string): string {
  const match = line.match(LIST_ITEM_PATTERN);
  if (!match) return line.trim();
  return match[3].replace(/^\[[ xX]\]\s+/, '').trim();
}

/**
 * Derives StoredChapter/Paragraph rows from Markdown source so notes share the
 * document pipeline (anchors, search, links). Headings become chapters; blocks
 * become paragraphs. Explicit Obsidian `^block-id` markers are preserved, and
 * generated block ids are content-addressed so editing or inserting one block
 * never renumbers the others.
 */
export function deriveNoteChapterLayout(
  documentId: string,
  markdown: string,
  fallbackTitle = 'Note',
): NoteChapterLayout {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const chapters: Array<{
    title: string;
    blockId?: string;
    headingLine: number;
    blocks: RawBlock[];
  }> = [];
  let current = {
    title: fallbackTitle.trim() || 'Note',
    blockId: undefined as string | undefined,
    headingLine: -1,
    blocks: [] as RawBlock[],
  };
  chapters.push(current);

  let paragraphLines: string[] = [];
  let paragraphStartLine = 0;

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const endLine = paragraphStartLine + paragraphLines.length - 1;
    const raw = paragraphLines.join('\n').trim();
    paragraphLines = [];
    if (!raw) return;
    current.blocks.push({
      kind: kindForLine(raw),
      text: raw,
      startLine: paragraphStartLine,
      endLine,
    });
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fence = line.match(FENCE_PATTERN);
    if (fence) {
      flushParagraph();
      const fenceStart = index;
      const marker = fence[1][0];
      const language = fence[2];
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index];
        if (
          candidate.trim().startsWith(marker.repeat(3)) &&
          candidate.trim().replace(/[`~]/g, '') === ''
        ) {
          break;
        }
        codeLines.push(candidate);
        index += 1;
      }
      const code = codeLines.join('\n');
      current.blocks.push({
        kind: 'code',
        text: language ? `\`\`\`${language}\n${code}\n\`\`\`` : code,
        startLine: fenceStart,
        endLine: Math.min(index, lines.length - 1),
      });
      continue;
    }

    const heading = line.match(ATX_HEADING_PATTERN);
    if (heading) {
      flushParagraph();
      const { text, blockId } = extractBlockId(heading[2]);
      current = {
        title: text || fallbackTitle.trim() || 'Note',
        blockId,
        headingLine: index,
        blocks: [],
      };
      chapters.push(current);
      continue;
    }

    if (HR_PATTERN.test(line)) {
      flushParagraph();
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    const quote = line.match(QUOTE_PATTERN);
    if (quote) {
      flushParagraph();
      const quoteStart = index;
      const quoteLines: string[] = [quote[1]];
      while (index + 1 < lines.length) {
        const next = lines[index + 1].match(QUOTE_PATTERN);
        if (!next) break;
        quoteLines.push(next[1]);
        index += 1;
      }
      current.blocks.push({
        kind: 'quote',
        text: quoteLines.join('\n').trim(),
        startLine: quoteStart,
        endLine: index,
      });
      continue;
    }

    if (LIST_ITEM_PATTERN.test(line)) {
      flushParagraph();
      const itemStart = index;
      const itemLines: string[] = [];
      const first = stripListMarker(line);
      const baseIndent = (line.match(/^\s*/) ?? [''])[0].length;
      itemLines.push(first);
      while (index + 1 < lines.length) {
        const next = lines[index + 1];
        if (!next.trim() || LIST_ITEM_PATTERN.test(next) || ATX_HEADING_PATTERN.test(next)) {
          break;
        }
        const indent = (next.match(/^\s*/) ?? [''])[0].length;
        if (indent <= baseIndent) break;
        itemLines.push(next.trim());
        index += 1;
      }
      current.blocks.push({
        kind: 'listItem',
        text: itemLines.join('\n').trim(),
        startLine: itemStart,
        endLine: index,
      });
      continue;
    }

    if (paragraphLines.length === 0) paragraphStartLine = index;
    paragraphLines.push(line);
  }
  flushParagraph();

  const nonEmptyChapters = chapters.filter(
    (chapter) =>
      chapter.blocks.length > 0 ||
      chapter.headingLine >= 0 ||
      chapters.length === 1,
  );
  const ordered = nonEmptyChapters.length > 0 ? nonEmptyChapters : [current];
  const usedBlockIds = new Set<string>();
  const headingSpans: NoteHeadingSpan[] = [];
  const blockSpans: NoteBlockSpan[] = [];

  const uniqueBlockId = (base: string): string => {
    let candidate = base;
    let suffix = 2;
    while (usedBlockIds.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    usedBlockIds.add(candidate);
    return candidate;
  };

  const resultChapters: StoredChapter[] = ordered.map((chapter, chapterIndex) => {
    const chapterId = chapter.blockId
      ? `${documentId}:c:${chapter.blockId}`
      : `${documentId}-c${chapterIndex}`;
    if (chapter.headingLine >= 0) {
      headingSpans.push({
        chapterIndex,
        chapterId,
        line: chapter.headingLine,
        ...(chapter.blockId ? { blockId: chapter.blockId } : {}),
      });
    }
    const paragraphs: Paragraph[] = chapter.blocks.map((block, orderIndex) => {
      const explicit = extractBlockId(block.kind === 'code' ? '' : block.text);
      const text = block.kind === 'code' ? block.text : explicit.text;
      const base = explicit.blockId ?? generatedBlockId(block.kind, text);
      const blockId = uniqueBlockId(base);
      const id = `${documentId}:${blockId}`;
      blockSpans.push({
        chapterIndex,
        chapterId,
        paragraphId: id,
        blockId,
        kind: block.kind,
        text,
        startLine: block.startLine,
        endLine: block.endLine,
      });
      return {
        id,
        documentId,
        chapterId,
        orderIndex,
        kind: block.kind,
        text,
        sourcePage: 0,
        blockId,
      };
    });
    return {
      id: chapterId,
      documentId,
      title: chapter.title,
      orderIndex: chapterIndex,
      startPage: 0,
      paragraphs,
    };
  });

  return {
    chapters: resultChapters,
    blocks: blockSpans,
    headings: headingSpans,
  };
}

export function deriveNoteChapters(
  documentId: string,
  markdown: string,
  fallbackTitle = 'Note',
): StoredChapter[] {
  return deriveNoteChapterLayout(documentId, markdown, fallbackTitle).chapters;
}

function slugifyTitle(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'note';
}

export function createNoteDocument(input: {
  title?: string;
  content?: string;
  tags?: string[];
  aliases?: string[];
  author?: string;
  language?: string;
  fileName?: string;
  description?: string;
  contentHash?: string;
  sourceUrl?: string;
  sourceRefs?: NoteSourceRef[];
  now?: number;
}): Document {
  const now = input.now ?? Date.now();
  const content = input.content ?? '';
  const title = input.title?.trim() || deriveNoteTitle(content) || 'Untitled note';
  const id = newId('note');
  return {
    id,
    format: 'markdown',
    title,
    author: input.author?.trim() ?? '',
    fileName: input.fileName?.trim() || `${slugifyTitle(title)}.md`,
    contentHash: input.contentHash ?? '',
    pageCount: 0,
    coverDataUrl: null,
    description: input.description?.trim() ?? '',
    tags: input.tags ?? [],
    collection: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: content.length,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    finished: false,
    sample: false,
    hasLocalPdf: false,
    dirty: true,
    deletedAt: null,
    content,
    wordCount: countNoteWords(content),
    ...(input.aliases && input.aliases.length > 0 ? { aliases: input.aliases } : {}),
    ...(input.language?.trim() ? { language: input.language.trim() } : {}),
    ...(input.sourceUrl?.trim() ? { sourceUrl: input.sourceUrl.trim() } : {}),
    ...(input.sourceRefs && input.sourceRefs.length > 0
      ? { sourceRefs: input.sourceRefs }
      : {}),
  };
}

export function blockquoteMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

export function highlightSourceRef(
  highlight: Pick<
    Highlight,
    'documentId' | 'chapterId' | 'paragraphId' | 'start' | 'end'
  >,
  page?: number,
): NoteSourceRef {
  return {
    documentId: highlight.documentId,
    chapterId: highlight.chapterId,
    paragraphId: highlight.paragraphId,
    start: highlight.start,
    end: highlight.end,
    ...(page && page > 0 ? { page } : {}),
  };
}

/** Markdown block appended by "Send to note": a blockquote + source line. */
export function highlightExcerptMarkdown(
  sourceTitle: string,
  passage: string,
  chapterTitle?: string,
  page?: number,
): string {
  const parts = [sourceTitle.trim() || 'Untitled'];
  if (chapterTitle?.trim()) parts.push(chapterTitle.trim());
  if (page && page > 0) parts.push(`p. ${page}`);
  return `${blockquoteMarkdown(passage)}\n\n— *${parts.join(' · ')}*`;
}

export function appendExcerptToNoteContent(
  existing: string,
  excerpt: string,
  first: boolean,
): string {
  const trimmed = existing.trimEnd();
  if (first || !trimmed) return excerpt;
  return `${trimmed}\n\n---\n\n${excerpt}`;
}

export function sourceRefKey(ref: NoteSourceRef): string {
  return `${ref.documentId}|${ref.chapterId}|${ref.paragraphId}|${ref.start}|${ref.end}`;
}

export function noteSourceHref(ref: NoteSourceRef): string {
  const params = new URLSearchParams();
  params.set('chapter', ref.chapterId);
  params.set('paragraph', ref.paragraphId);
  params.set('start', String(ref.start));
  params.set('end', String(ref.end));
  return `/reader/${encodeURIComponent(ref.documentId)}?${params.toString()}`;
}
