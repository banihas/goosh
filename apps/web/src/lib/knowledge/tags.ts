import type { Document } from '../../types';
import { isEscapedAt, normalizeKnowledgeKey } from './normalize';

export interface InlineTagOccurrence {
  /** Display tag without the leading `#`. */
  tag: string;
  normalized: string;
  /** UTF-16 offsets in the original Markdown, including the leading `#`. */
  start: number;
  end: number;
}

export function normalizeTag(tag: string): string {
  return normalizeKnowledgeKey(tag.replace(/^#/, ''));
}

export interface MaskMarkdownOptions {
  /** Mask URLs and Markdown link destinations (default true). */
  maskUrls?: boolean;
}

/**
 * Returns a per-character mask: 1 for fenced/inline code (and optionally
 * URLs), 0 for prose. Offsets are preserved.
 */
export function computeMarkdownMask(
  markdown: string,
  options: MaskMarkdownOptions = {},
): Uint8Array {
  const maskUrls = options.maskUrls !== false;
  const flags = new Uint8Array(markdown.length);
  const mark = (from: number, to: number) => {
    const begin = Math.max(0, from);
    const end = Math.min(markdown.length, to);
    for (let i = begin; i < end; i += 1) {
      if (markdown[i] !== '\n' && markdown[i] !== '\r') flags[i] = 1;
    }
  };

  const lines = markdown.split('\n');
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }

  let fence: { char: string; length: number } | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!fence) {
      const match = line.match(/^\s*(`{3,}|~{3,})/);
      if (match) {
        const marker = match[1];
        fence = { char: marker[0], length: marker.length };
        mark(lineStarts[i], lineStarts[i] + line.length);
      }
      continue;
    }
    mark(lineStarts[i], lineStarts[i] + line.length);
    if (
      trimmed.length >= fence.length &&
      [...trimmed].every((char) => char === fence?.char)
    ) {
      fence = null;
    }
  }

  // Inline code spans (`code`, ``code``), including ones that wrap lines.
  let i = 0;
  while (i < markdown.length) {
    if (flags[i]) {
      i += 1;
      continue;
    }
    if (markdown[i] !== '`') {
      i += 1;
      continue;
    }
    let run = 1;
    while (markdown[i + run] === '`') run += 1;
    let cursor = i + run;
    let close = -1;
    while (cursor < markdown.length) {
      if (flags[cursor]) {
        cursor += 1;
        continue;
      }
      if (markdown[cursor] === '`') {
        let closeRun = 1;
        while (markdown[cursor + closeRun] === '`') closeRun += 1;
        if (closeRun === run) {
          close = cursor;
          break;
        }
        cursor += closeRun;
        continue;
      }
      cursor += 1;
    }
    if (close >= 0) {
      mark(i, close + run);
      i = close + run;
    } else {
      i += run;
    }
  }

  if (maskUrls) {
    const patterns = [
      /https?:\/\/[^\s<>()]+/gi,
      /www\.[^\s<>()]+/gi,
      /\]\([^)\s]*(?:\s+"[^"]*")?\)/g,
    ];
    for (const pattern of patterns) {
      let match: RegExpExecArray | null;
      pattern.lastIndex = 0;
      while ((match = pattern.exec(markdown)) !== null) {
        mark(match.index, match.index + match[0].length);
      }
    }
  }

  return flags;
}

/**
 * Returns a string of the same length as `markdown` with fenced/inline code
 * (and optionally URLs) replaced by spaces, preserving newlines and offsets.
 * Used by tag, mention and wikilink scanners so they never match inside code.
 */
export function computeMaskedMarkdown(
  markdown: string,
  options: MaskMarkdownOptions = {},
): string {
  const flags = computeMarkdownMask(markdown, options);
  let masked = '';
  for (let index = 0; index < markdown.length; index += 1) {
    if (!flags[index]) {
      masked += markdown[index];
    } else {
      masked += markdown[index] === '\n' || markdown[index] === '\r' ? markdown[index] : ' ';
    }
  }
  return masked;
}

const INLINE_TAG_PATTERN = /#([\p{L}_][\p{L}\p{N}_\-/]*)/gu;
const PREVIOUS_BLOCKER = /[\p{L}\p{N}_&/.:#\\-]/u;

/**
 * Extracts inline `#tag` occurrences from Markdown. Ignores fenced and inline
 * code, URLs, escaped `\#`, and `# ` headings / punctuation-only tokens.
 */
export function extractInlineTags(markdown: string): InlineTagOccurrence[] {
  if (!markdown || !markdown.includes('#')) return [];
  const masked = computeMaskedMarkdown(markdown, { maskUrls: true });
  const occurrences: InlineTagOccurrence[] = [];
  INLINE_TAG_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_TAG_PATTERN.exec(masked)) !== null) {
    const start = match.index;
    if (isEscapedAt(markdown, start)) continue;
    const previous = start > 0 ? masked[start - 1] : '';
    if (previous && PREVIOUS_BLOCKER.test(previous)) continue;
    const body = match[1].replace(/[/-]+$/u, '');
    if (!/\p{L}/u.test(body)) continue;
    occurrences.push({
      tag: body,
      normalized: normalizeTag(body),
      start,
      end: start + 1 + body.length,
    });
  }
  return occurrences;
}

/** Unique inline tags for a document, preserving first display spelling. */
export function inlineTagsForDocument(
  document: Pick<Document, 'format' | 'content'>,
): string[] {
  if (document.format !== 'markdown') return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const occurrence of extractInlineTags(document.content ?? '')) {
    if (seen.has(occurrence.normalized)) continue;
    seen.add(occurrence.normalized);
    tags.push(occurrence.tag);
  }
  return tags;
}

/**
 * Effective tags used by search and the derived tag index: document-level
 * tags first, then inline `#tags` from Markdown notes, deduped by folded key.
 */
export function effectiveDocumentTags(
  document: Pick<Document, 'format' | 'content' | 'tags'>,
): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  const add = (raw: string) => {
    const tag = raw.trim();
    if (!tag) return;
    const normalized = normalizeTag(tag);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    tags.push(tag);
  };
  for (const tag of document.tags ?? []) add(tag);
  if (document.format === 'markdown') {
    for (const occurrence of extractInlineTags(document.content ?? '')) {
      add(occurrence.tag);
    }
  }
  return tags;
}
