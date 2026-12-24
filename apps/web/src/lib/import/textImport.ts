import type { Document, Figure, StoredChapter, TocEntry } from '../../types';
import { sha256Hex } from '../hash';
import { ImportError, throwIfAborted } from '../importErrors';
import {
  cleanText,
  extensionOf,
  finalizeParsedContent,
  makeImportedDocument,
  MAX_TEXT_BYTES,
  type ImportChapter,
  type ParsedContent,
} from './blocks';
import type { ImportOptions, ParsedImport } from './types';

const ATX_HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```+|~~~+)\s*([\w-]*)\s*$/;
const BULLET = /^\s*(?:[-*+•▪◦]|\d+[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const SETEXT_UNDERLINE = /^\s*(=+|-+)\s*$/;

function terminalPunctuation(line: string): boolean {
  return /[.,;:!?)\]"'”’]$/.test(line.trim());
}

function looksLikeHeading(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return false;
  if (BULLET.test(trimmed) || QUOTE.test(trimmed) || FENCE.test(trimmed)) {
    return false;
  }
  if (/^(chapter|part|section|book|appendix|prologue|epilogue)\b/i.test(trimmed)) {
    return true;
  }
  if (terminalPunctuation(trimmed)) return false;
  const letters = trimmed.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 4 && letters === letters.toUpperCase()) return true;
  const words = trimmed.split(/\s+/);
  if (words.length <= 10 && /^[A-Z0-9]/.test(trimmed) && !/[.!?]$/.test(trimmed)) {
    const nextWordsAreLower = words.slice(1).every((word) => /^[A-Z]/.test(word) || /^(a|an|the|and|or|of|in|on|to|for|with|at|by|from)$/i.test(word));
    if (nextWordsAreLower) return true;
  }
  return false;
}

/** Heuristic plain-text layout: headings, paragraphs, lists, quotes, code. */
export function parsePlainTextContent(
  source: string,
  fallbackTitle = 'Text',
): ParsedContent {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const chapters: ImportChapter[] = [];
  let current: ImportChapter = { title: fallbackTitle.trim() || 'Text', blocks: [] };
  chapters.push(current);
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    const joined = paragraph
      .map((line) => line.trim())
      .filter(Boolean)
      .join(' ');
    paragraph = [];
    if (joined) current.blocks.push({ kind: 'body', text: joined });
  };

  const startChapter = (title: string) => {
    flushParagraph();
    current = { title: cleanText(title) || fallbackTitle || 'Text', blocks: [] };
    chapters.push(current);
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();

    const fence = line.match(FENCE);
    if (fence) {
      flushParagraph();
      const marker = fence[1][0];
      const code: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index];
        if (
          candidate.trim().startsWith(marker.repeat(3)) &&
          candidate.trim().replace(/[`~]/g, '') === ''
        ) {
          break;
        }
        code.push(candidate);
        index += 1;
      }
      const content = code.join('\n');
      if (content.trim()) current.blocks.push({ kind: 'code', text: content });
      continue;
    }

    if (!trimmed) {
      flushParagraph();
      continue;
    }

    // Setext heading (Title\n===== or -----).
    if (
      index + 1 < lines.length &&
      SETEXT_UNDERLINE.test(lines[index + 1]) &&
      trimmed.length <= 100 &&
      !BULLET.test(trimmed) &&
      paragraph.length === 0 &&
      lines[index + 1].trim().length >= 2
    ) {
      startChapter(trimmed);
      current.blocks.push({ kind: 'heading', level: 1, text: trimmed });
      index += 1;
      continue;
    }

    const atx = line.match(ATX_HEADING);
    if (atx) {
      flushParagraph();
      const level = atx[1].length;
      const heading = atx[2].trim();
      if (level <= 2) {
        startChapter(heading);
        current.blocks.push({ kind: 'heading', level, text: heading });
      } else {
        if (current.blocks.length === 0 && current.title === (fallbackTitle || 'Text')) {
          current.title = heading;
        }
        current.blocks.push({ kind: 'heading', level, text: heading });
      }
      continue;
    }

    const quote = line.match(QUOTE);
    if (quote) {
      flushParagraph();
      const quoted: string[] = [quote[1]];
      while (index + 1 < lines.length) {
        const next = lines[index + 1].match(QUOTE);
        if (!next) break;
        quoted.push(next[1]);
        index += 1;
      }
      const body = quoted.join('\n').trim();
      if (body) current.blocks.push({ kind: 'quote', text: body });
      continue;
    }

    const bullet = trimmed.match(BULLET);
    if (bullet) {
      flushParagraph();
      current.blocks.push({ kind: 'listItem', text: bullet[1].trim() });
      continue;
    }

    // A heading-like line starts a chapter only when separated from prose.
    const previousBlank = index === 0 || !lines[index - 1].trim();
    const nextBlank = index + 1 >= lines.length || !lines[index + 1].trim();
    if (paragraph.length === 0 && previousBlank && looksLikeHeading(line) && (nextBlank || index === 0)) {
      if (index === 0 || current.blocks.length > 0) startChapter(trimmed);
      current.blocks.push({ kind: 'heading', level: 1, text: trimmed });
      continue;
    }

    paragraph.push(line);
  }
  flushParagraph();

  const nonEmpty = chapters.filter(
    (chapter) => chapter.blocks.length > 0 || chapters.length === 1,
  );
  return {
    chapters: nonEmpty.length > 0 ? nonEmpty : [{ title: fallbackTitle, blocks: [] }],
    figureSpecs: [],
  };
}

function titleFromContent(parsed: ParsedContent, fallback: string): string {
  for (const chapter of parsed.chapters) {
    for (const block of chapter.blocks) {
      if (block.kind === 'heading' && block.text.trim()) return cleanText(block.text);
    }
  }
  return cleanText(fallback) || 'Text';
}

export interface ParsedTextDocument {
  document: Document;
  chapters: StoredChapter[];
  figures: Figure[];
  toc: TocEntry[];
  wordCount: number;
}

export function parseTextDocument(
  source: string,
  options: {
    fileName?: string;
    now?: number;
    contentHash?: string;
    originalBytes?: ArrayBuffer;
    sourceUrl?: string;
    titleOverride?: string;
  } = {},
): ParsedTextDocument {
  const fileName = options.fileName?.trim() || 'document.txt';
  const fallbackTitle = fileName.replace(/\.[^.]+$/, '');
  const parsed = parsePlainTextContent(source, fallbackTitle);
  const id = `bk_${(options.contentHash ?? '').slice(0, 20) || 'text'}`;
  const finalized = finalizeParsedContent(id, parsed);
  const title =
    options.titleOverride?.trim() ||
    titleFromContent(parsed, fallbackTitle) ||
    'Untitled document';
  const document = makeImportedDocument({
    id,
    format: 'text',
    title,
    fileName,
    contentHash: options.contentHash ?? '',
    sizeBytes: options.originalBytes?.byteLength ?? source.length,
    toc: finalized.toc,
    wordCount: finalized.wordCount,
    pdfBytes: options.originalBytes ?? new ArrayBuffer(0),
    sourceUrl: options.sourceUrl,
    now: options.now,
  });
  return { document, ...finalized };
}

export async function importTextFile(
  file: File,
  options: ImportOptions = {},
): Promise<ParsedImport> {
  throwIfAborted(options.signal);
  if (file.size > MAX_TEXT_BYTES) {
    throw new ImportError({
      code: 'too-large',
      title: 'Text file is too large',
      message: 'Plain text imports are limited to 20 MB. Split the file and try again.',
      actions: ['choose'],
    });
  }
  const buffer = await file.arrayBuffer();
  throwIfAborted(options.signal);
  const text = new TextDecoder('utf-8').decode(buffer);
  if (!text.trim()) {
    throw new ImportError({
      code: 'empty',
      title: 'This text file is empty',
      message: 'There is no readable text to import. Choose another file.',
      actions: ['choose'],
    });
  }
  const contentHash = await sha256Hex(buffer);
  const parsed = parseTextDocument(text, {
    fileName: file.name,
    now: options.now,
    contentHash,
    originalBytes: buffer,
  });
  const paragraphs = parsed.chapters.reduce(
    (sum, chapter) => sum + chapter.paragraphs.length,
    0,
  );
  return {
    ...parsed,
    originalBytes: buffer,
    summary: {
      format: 'text',
      chapters: parsed.chapters.length,
      paragraphs,
      figures: 0,
      words: parsed.wordCount,
    },
  };
}

export function isTextLikeExtension(name: string): boolean {
  const ext = extensionOf(name);
  return ext === 'txt' || ext === 'text' || ext === 'log';
}
