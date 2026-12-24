import type { Document } from '../../types';
import { deriveNoteChapters, formatLabel } from '../notes';
import { normalizeKnowledgeKey } from './normalize';

export interface WikilinkCompletionContext {
  /** Text before `#` (or the whole query when no anchor is present). */
  target: string;
  /** Text after `#` when completing a heading. */
  anchor?: string;
  hasAnchor: boolean;
}

export interface WikilinkCompletionItem {
  /** Text inserted after `[[` (without brackets). */
  insertText: string;
  label: string;
  detail?: string;
  kind: 'document' | 'alias' | 'heading';
}

const COMPLETION_LIMIT = 12;

/**
 * Detects an open `[[...` wikilink immediately before the cursor.
 * Returns null when the cursor is not inside an unclosed wikilink.
 */
export function wikilinkContextAt(textBeforeCursor: string): WikilinkCompletionContext | null {
  const open = textBeforeCursor.lastIndexOf('[[');
  if (open < 0) return null;
  const tail = textBeforeCursor.slice(open + 2);
  if (tail.includes('\n') || tail.includes(']]') || tail.includes('|')) return null;
  const hash = tail.indexOf('#');
  if (hash >= 0) {
    return {
      target: tail.slice(0, hash),
      anchor: tail.slice(hash + 1),
      hasAnchor: true,
    };
  }
  return { target: tail, hasAnchor: false };
}

function matchScore(candidate: string, query: string): number | null {
  if (!query) return 3;
  if (candidate === query) return 0;
  if (candidate.startsWith(query)) return 1;
  const words = candidate.split(/[\s\-_/]+/);
  if (words.some((word) => word.startsWith(query))) return 2;
  if (candidate.includes(query)) return 3;
  return null;
}

/**
 * Completes `[[...` against document titles/aliases, and `[[Target#...`
 * against headings of matching Markdown notes.
 */
export function buildWikilinkCompletions(
  documents: Document[],
  textBeforeCursor: string,
): WikilinkCompletionItem[] {
  const context = wikilinkContextAt(textBeforeCursor);
  if (!context) return [];
  const live = documents.filter((document) => (document.deletedAt ?? null) === null);
  const targetQuery = normalizeKnowledgeKey(context.target ?? '');

  if (context.hasAnchor) {
    const anchorQuery = normalizeKnowledgeKey(context.anchor ?? '');
    const scored: Array<{ item: WikilinkCompletionItem; score: number; order: string }> = [];
    for (const document of live) {
      if (document.format !== 'markdown') continue;
      const names = [document.title, ...(document.aliases ?? [])];
      const nameScore = names.reduce<number | null>((best, name) => {
        const score = matchScore(normalizeKnowledgeKey(name), targetQuery);
        if (score === null) return best;
        return best === null ? score : Math.min(best, score);
      }, null);
      if (nameScore === null) continue;
      const chapters = deriveNoteChapters(
        document.id,
        document.content ?? '',
        document.title || 'Note',
      );
      for (const chapter of chapters) {
        const title = chapter.title.trim();
        if (!title) continue;
        const score = matchScore(normalizeKnowledgeKey(title), anchorQuery);
        if (score === null) continue;
        scored.push({
          item: {
            insertText: `${document.title}#${title}`,
            label: title,
            detail: document.title,
            kind: 'heading',
          },
          score: nameScore * 10 + score,
          order: `${document.title}\u0000${title}`,
        });
      }
    }
    scored.sort((a, b) => a.score - b.score || a.order.localeCompare(b.order));
    return scored.slice(0, COMPLETION_LIMIT).map((entry) => entry.item);
  }

  const seen = new Set<string>();
  const scored: Array<{ item: WikilinkCompletionItem; score: number; order: string }> = [];
  for (const document of live) {
    const title = document.title.trim();
    if (!title) continue;
    const titleKey = normalizeKnowledgeKey(title);
    const score = matchScore(titleKey, targetQuery);
    if (score !== null) {
      const dedupe = titleKey;
      if (!seen.has(dedupe)) {
        seen.add(dedupe);
        scored.push({
          item: {
            insertText: title,
            label: title,
            detail: formatLabel(document.format),
            kind: 'document',
          },
          score,
          order: `${title}\u0000${document.id}`,
        });
      }
    }
    for (const alias of document.aliases ?? []) {
      const cleaned = alias.trim();
      if (!cleaned) continue;
      const aliasKey = normalizeKnowledgeKey(cleaned);
      const aliasScore = matchScore(aliasKey, targetQuery);
      if (aliasScore === null) continue;
      const dedupe = aliasKey;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      scored.push({
        item: {
          insertText: cleaned,
          label: cleaned,
          detail: `alias of ${title}`,
          kind: 'alias',
        },
        score: aliasScore + 0.5,
        order: `${cleaned}\u0000${document.id}`,
      });
    }
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      a.item.label.localeCompare(b.item.label) ||
      a.order.localeCompare(b.order),
  );
  return scored.slice(0, COMPLETION_LIMIT).map((entry) => entry.item);
}
