/**
 * Safe YAML frontmatter for clipped Markdown. Matches the Obsidian interop
 * convention: all strings are JSON double-quoted (valid YAML), keys are fixed,
 * and unknown frontmatter is never emitted.
 */

import {
  MAX_CLIP_META_CHARS,
  MAX_CLIP_TITLE_CHARS,
  normalizeClipTags,
  safeHttpUrl,
} from './payload';

export interface ClipMarkdownInput {
  title: string;
  markdown: string;
  clippedAt?: string;
  url?: string;
  source?: string;
  tags?: string[];
  author?: string;
  publishedAt?: string;
}

function scalar(value: string, maxChars: number): string {
  const cleaned = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const capped = cleaned.length > maxChars ? cleaned.slice(0, maxChars).trimEnd() : cleaned;
  return JSON.stringify(capped);
}

function isoOrNow(value: string | undefined): string {
  if (value) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}

/** Serializes clip frontmatter with a deterministic key order. */
export function serializeClipFrontmatter(input: ClipMarkdownInput): string {
  const lines: string[] = ['---'];
  lines.push(`title: ${scalar(input.title || 'Untitled clip', MAX_CLIP_TITLE_CHARS)}`);
  const sourceUrl = safeHttpUrl(input.url ?? input.source);
  if (sourceUrl) lines.push(`source: ${JSON.stringify(sourceUrl)}`);
  lines.push(`clipped: ${JSON.stringify(isoOrNow(input.clippedAt))}`);
  const tags = normalizeClipTags(input.tags);
  if (tags.length > 0) {
    lines.push('tags:');
    for (const tag of tags) lines.push(`  - ${JSON.stringify(tag)}`);
  } else {
    lines.push('tags: []');
  }
  if (input.author?.trim()) {
    lines.push(`author: ${scalar(input.author, MAX_CLIP_META_CHARS)}`);
  }
  if (input.publishedAt?.trim()) {
    lines.push(`publishedAt: ${scalar(input.publishedAt, 64)}`);
  }
  lines.push('---');
  return `${lines.join('\n')}\n`;
}

/**
 * Builds the downloadable/copyable Markdown file for a clip: safe frontmatter
 * followed by the clean Markdown body (with a single blank line separator).
 */
export function renderClipMarkdown(input: ClipMarkdownInput): string {
  const frontmatter = serializeClipFrontmatter(input);
  const body = input.markdown.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
  return body ? `${frontmatter}\n${body}\n` : frontmatter;
}
