import type { Document, UnlinkedMention } from '../../types';
import { foldTextWithOffsets, normalizeKnowledgeKey } from './normalize';
import { computeMarkdownMask } from './tags';
import { parseWikilinks } from './wikilinks';

export interface MentionScanOptions {
  /** Maximum number of mentions returned (default 40). */
  limit?: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function contextAround(text: string, start: number, end: number): string {
  const radius = 48;
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  const slice = text.slice(from, to).replace(/\s+/g, ' ').trim();
  return `${from > 0 ? '…' : ''}${slice}${to < text.length ? '…' : ''}`;
}

function isBoundaryChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_]/u.test(char);
}

/**
 * Finds occurrences of a document's title/aliases inside other Markdown notes
 * that are not already wikilinked. Code fences/spans, URLs and existing
 * wikilinks are skipped; the document itself is excluded.
 */
export function findUnlinkedMentions(
  target: Pick<Document, 'id' | 'title' | 'aliases'>,
  documents: Document[],
  options: MentionScanOptions = {},
): UnlinkedMention[] {
  const limit = Math.max(1, options.limit ?? 40);
  const names = [target.title, ...(target.aliases ?? [])]
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length === 0) return [];
  const uniqueNames = [...new Set(names)].sort((a, b) => b.length - a.length);

  const mentions: UnlinkedMention[] = [];
  const sources = documents
    .filter(
      (document) =>
        document.id !== target.id &&
        document.format === 'markdown' &&
        (document.deletedAt ?? null) === null &&
        (document.content ?? '').trim().length > 0,
    )
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));

  for (const source of sources) {
    if (mentions.length >= limit) break;
    const content = source.content ?? '';
    const maskedFlags = computeMarkdownMask(content, { maskUrls: true });
    const folded = foldTextWithOffsets(content);
    const wikilinkRanges = parseWikilinks(content).map((link) => [link.start, link.end]);
    const taken: Array<[number, number]> = [];

    const matches: Array<{
      start: number;
      end: number;
      name: string;
      matchedText: string;
    }> = [];

    for (const name of uniqueNames) {
      const key = normalizeKnowledgeKey(name);
      if (!key) continue;
      const pattern = key
        .split(' ')
        .map((part) => escapeRegExp(part))
        .join('\\s+');
      let regex: RegExp;
      try {
        regex = new RegExp(pattern, 'gu');
      } catch {
        continue;
      }
      let match: RegExpExecArray | null;
      while ((match = regex.exec(folded.folded)) !== null) {
        const foldedStart = match.index;
        const foldedEnd = foldedStart + match[0].length;
        if (foldedStart >= folded.starts.length || foldedEnd <= foldedStart) continue;
        const start = folded.starts[foldedStart];
        const end = folded.ends[foldedEnd - 1];
        if (end <= start) continue;
        // Word boundaries in the folded text.
        if (isBoundaryChar(folded.folded[foldedStart - 1])) continue;
        if (isBoundaryChar(folded.folded[foldedEnd])) continue;
        // Skip anything inside code/URLs.
        let masked = false;
        for (let i = start; i < end; i += 1) {
          if (maskedFlags[i]) {
            masked = true;
            break;
          }
        }
        if (masked) continue;
        // Skip existing wikilink spans.
        if (wikilinkRanges.some(([from, to]) => start < to && end > from)) continue;
        matches.push({
          start,
          end,
          name,
          matchedText: content.slice(start, end),
        });
      }
    }

    matches.sort(
      (a, b) => a.start - b.start || b.end - b.start - (a.end - a.start),
    );
    for (const candidate of matches) {
      if (mentions.length >= limit) break;
      if (taken.some(([from, to]) => candidate.start < to && candidate.end > from)) {
        continue;
      }
      taken.push([candidate.start, candidate.end]);
      mentions.push({
        id: `um:${source.id}:${candidate.start}:${candidate.end}`,
        documentId: source.id,
        documentTitle: source.title,
        targetDocumentId: target.id,
        targetName: candidate.name,
        start: candidate.start,
        end: candidate.end,
        matchedText: candidate.matchedText,
        contextSnippet: contextAround(content, candidate.start, candidate.end),
      });
    }
  }
  return mentions;
}

/** Replaces one unlinked mention with a resolved `[[Target]]` / `[[Target|Label]]`. */
export function replaceMentionWithWikilink(
  content: string,
  mention: Pick<UnlinkedMention, 'start' | 'end' | 'matchedText'>,
  targetTitle: string,
): { content: string; changed: boolean } {
  const title = targetTitle.trim();
  if (!title) return { content, changed: false };
  if (
    mention.start < 0 ||
    mention.end > content.length ||
    mention.start >= mention.end
  ) {
    return { content, changed: false };
  }
  const actual = content.slice(mention.start, mention.end);
  if (actual !== mention.matchedText) {
    return { content, changed: false };
  }
  // Already part of a wikilink: do not double-wrap.
  const before = content.slice(0, mention.start);
  const after = content.slice(mention.end);
  if (before.endsWith('[[') || after.startsWith(']]')) {
    return { content, changed: false };
  }
  const replacement =
    actual === title ? `[[${title}]]` : `[[${title}|${actual}]]`;
  return {
    content: `${before}${replacement}${after}`,
    changed: true,
  };
}
