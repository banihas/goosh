import type {
  Document,
  Highlight,
  DocumentFormat,
  NoteSourceRef,
  Paragraph,
  ParagraphKind,
  StoredChapter,
} from '../types';
import { newId } from './hash';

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
 * document pipeline (anchors, future search). Headings become chapters; blocks
 * become paragraphs, preserving Obsidian-style trailing `^block-id` markers.
 */
export function deriveNoteChapters(
  documentId: string,
  markdown: string,
  fallbackTitle = 'Note',
): StoredChapter[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const chapters: Array<{ title: string; blockId?: string; blocks: RawBlock[] }> = [];
  let current: { title: string; blockId?: string; blocks: RawBlock[] } = {
    title: fallbackTitle.trim() || 'Note',
    blocks: [],
  };
  chapters.push(current);

  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const raw = paragraphLines.join('\n').trim();
    paragraphLines = [];
    if (!raw) return;
    current.blocks.push({ kind: kindForLine(raw), text: raw });
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fence = line.match(FENCE_PATTERN);
    if (fence) {
      flushParagraph();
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
      const quoteLines: string[] = [quote[1]];
      while (index + 1 < lines.length) {
        const next = lines[index + 1].match(QUOTE_PATTERN);
        if (!next) break;
        quoteLines.push(next[1]);
        index += 1;
      }
      current.blocks.push({ kind: 'quote', text: quoteLines.join('\n').trim() });
      continue;
    }

    if (LIST_ITEM_PATTERN.test(line)) {
      flushParagraph();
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
      current.blocks.push({ kind: 'listItem', text: itemLines.join('\n').trim() });
      continue;
    }

    paragraphLines.push(line);
  }
  flushParagraph();

  const nonEmptyChapters = chapters.filter(
    (chapter) => chapter.blocks.length > 0 || chapters.length === 1,
  );
  const ordered = nonEmptyChapters.length > 0 ? nonEmptyChapters : [current];
  let paragraphIndex = 0;
  return ordered.map((chapter, chapterIndex) => {
    const chapterId = chapter.blockId
      ? `${documentId}:c:${chapter.blockId}`
      : `${documentId}-c${chapterIndex}`;
    const paragraphs: Paragraph[] = chapter.blocks.map((block, orderIndex) => {
      const { text, blockId } = extractBlockId(block.text);
      const id = blockId ? `${documentId}:${blockId}` : `${documentId}-p${paragraphIndex}`;
      paragraphIndex += 1;
      return {
        id,
        documentId,
        chapterId,
        orderIndex,
        kind: block.kind,
        text: block.kind === 'code' ? block.text : text,
        sourcePage: 0,
        ...(blockId ? { blockId } : {}),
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
