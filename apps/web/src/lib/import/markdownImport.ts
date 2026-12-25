import { parse as parseYaml } from 'yaml';
import type { Document, StoredChapter } from '../../types';
import { sha256Hex } from '../hash';
import { ImportError, throwIfAborted } from '../importErrors';
import {
  countNoteWords,
  createNoteDocument,
  deriveNoteChapters,
  deriveNoteTitle,
} from '../notes';
import { cleanText, parseTagList, MAX_TEXT_BYTES } from './blocks';
import type { ImportOptions, ParsedImport } from './types';

export interface MarkdownFrontmatter {
  title?: string;
  author?: string;
  tags: string[];
  aliases: string[];
  language?: string;
  description?: string;
}

const FRONTMATTER_OPEN = /^---[ \t]*\r?\n/;

function scalar(value: unknown): string | undefined {
  if (typeof value === 'string') return cleanText(value) || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

export interface ParsedMarkdownFrontmatter {
  body: string;
  frontmatter: MarkdownFrontmatter;
}

/**
 * Splits optional YAML frontmatter from Markdown body. Throws a fail-closed
 * ImportError when frontmatter exists but is not valid YAML.
 */
export function parseMarkdownFrontmatter(source: string): ParsedMarkdownFrontmatter {
  const normalized = source.replace(/^\uFEFF/, '');
  if (!FRONTMATTER_OPEN.test(normalized)) {
    return {
      body: normalized,
      frontmatter: { tags: [], aliases: [] },
    };
  }
  const lines = normalized.replace(/\r\n?/g, '\n').split('\n');
  let closeIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---' || lines[i].trim() === '...') {
      closeIndex = i;
      break;
    }
  }
  if (closeIndex === -1) {
    throw new ImportError({
      code: 'corrupt',
      title: "Couldn't read this Markdown file",
      message: 'The YAML front matter at the top of this file is not closed with ---.',
      actions: ['choose'],
    });
  }
  const rawFrontmatter = lines.slice(1, closeIndex).join('\n');
  let parsed: unknown;
  try {
    parsed = parseYaml(rawFrontmatter);
  } catch {
    throw new ImportError({
      code: 'corrupt',
      title: "Couldn't read this Markdown file",
      message: 'The YAML front matter at the top of this file is invalid.',
      actions: ['choose'],
    });
  }
  const record =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const frontmatter: MarkdownFrontmatter = {
    ...(scalar(record.title) ? { title: scalar(record.title) } : {}),
    ...(scalar(record.author) ? { author: scalar(record.author) } : {}),
    tags: parseTagList(record.tags),
    aliases: parseTagList(record.aliases),
    ...(scalar(record.language) || scalar(record.lang)
      ? { language: scalar(record.language) ?? scalar(record.lang) }
      : {}),
    ...(scalar(record.description)
      ? { description: scalar(record.description) }
      : {}),
  };
  const body = lines.slice(closeIndex + 1).join('\n').replace(/^\n+/, '');
  return { body, frontmatter };
}

export function parseMarkdownDocument(
  markdown: string,
  options: {
    fileName?: string;
    now?: number;
    contentHash?: string;
    sourceUrl?: string;
    titleOverride?: string;
    author?: string;
    language?: string;
    tags?: string[];
  } = {},
): { document: Document; chapters: StoredChapter[]; body: string } {
  const { body, frontmatter } = parseMarkdownFrontmatter(markdown);
  const trimmedBody = body.trim() ? body : body;
  const fileName = options.fileName?.trim() || 'note.md';
  const fallbackTitle = fileName.replace(/\.[^.]+$/, '');
  const title =
    options.titleOverride?.trim() ||
    frontmatter.title ||
    deriveNoteTitle(trimmedBody) ||
    fallbackTitle ||
    'Untitled note';
  const tags = [...new Set([...(options.tags ?? []), ...frontmatter.tags])];
  const document = createNoteDocument({
    title,
    content: trimmedBody,
    tags,
    aliases: frontmatter.aliases,
    author: options.author ?? frontmatter.author ?? '',
    language: options.language ?? frontmatter.language,
    fileName,
    description: frontmatter.description ?? '',
    contentHash: options.contentHash,
    sourceUrl: options.sourceUrl,
    now: options.now,
  });
  const chapters = deriveNoteChapters(document.id, trimmedBody, document.title);
  return { document, chapters, body: trimmedBody };
}

export async function importMarkdownFile(
  file: File,
  options: ImportOptions = {},
): Promise<ParsedImport> {
  throwIfAborted(options.signal);
  if (file.size > MAX_TEXT_BYTES) {
    throw new ImportError({
      code: 'too-large',
      title: 'Markdown file is too large',
      message: 'Markdown imports are limited to 20 MB. Split the file and try again.',
      actions: ['choose'],
    });
  }
  const buffer = await file.arrayBuffer();
  throwIfAborted(options.signal);
  const text = new TextDecoder('utf-8').decode(buffer);
  const contentHash = await sha256Hex(buffer);
  const { document, chapters } = parseMarkdownDocument(text, {
    fileName: file.name,
    now: options.now,
    contentHash,
  });
  document.sizeBytes = buffer.byteLength;
  document.wordCount = countNoteWords(document.content ?? '');
  const paragraphs = chapters.reduce((sum, chapter) => sum + chapter.paragraphs.length, 0);
  return {
    document,
    chapters,
    figures: [],
    originalBytes: null,
    summary: {
      format: 'markdown',
      chapters: chapters.length,
      paragraphs,
      figures: 0,
      words: document.wordCount ?? 0,
    },
  };
}
