import type { Paragraph } from '../types';

export interface BookSearchMatch {
  paragraphId: string;
  chapterId: string;
  chapterTitle: string;
  startOffset: number;
  endOffset: number;
  snippet: string;
}

export interface BookSearchResult {
  matches: BookSearchMatch[];
  totalCount: number;
  truncated: boolean;
}

export const EMPTY_SEARCH_RESULT: BookSearchResult = {
  matches: [],
  totalCount: 0,
  truncated: false,
};

export function searchSnippet(
  text: string,
  start: number,
  end: number,
  contextBefore = 36,
  contextAfter = 64,
): string {
  const len = text.length;
  const safeStart = Math.max(0, Math.min(len, start));
  const safeEnd = Math.max(safeStart, Math.min(len, end));
  const from = Math.max(0, safeStart - contextBefore);
  const to = Math.min(len, safeEnd + contextAfter);
  const collapsed = text.slice(from, to).replace(/\s+/g, ' ').trim();
  return `${from > 0 ? '…' : ''}${collapsed}${to < len ? '…' : ''}`;
}

export function searchParagraphs(input: {
  paragraphs: Paragraph[];
  query: string;
  chapterTitles: Map<string, string> | Record<string, string>;
  limit?: number;
}): BookSearchResult {
  const needle = input.query.trim().toLowerCase();
  const limit = input.limit ?? 100;
  if (!needle || limit <= 0) return { ...EMPTY_SEARCH_RESULT };
  const matches: BookSearchMatch[] = [];
  let total = 0;
  const titleFor = (chapterId: string): string => {
    if (input.chapterTitles instanceof Map) return input.chapterTitles.get(chapterId) ?? '';
    return input.chapterTitles[chapterId] ?? '';
  };
  for (const paragraph of input.paragraphs) {
    if (paragraph.kind === 'pagePlaceholder') continue;
    const lower = paragraph.text.toLowerCase();
    if (lower.length === 0) continue;
    let from = 0;
    while (from <= lower.length - needle.length) {
      const index = lower.indexOf(needle, from);
      if (index < 0) break;
      const end = index + needle.length;
      total++;
      if (matches.length < limit) {
        matches.push({
          paragraphId: paragraph.id,
          chapterId: paragraph.chapterId,
          chapterTitle: titleFor(paragraph.chapterId),
          startOffset: index,
          endOffset: end,
          snippet: searchSnippet(paragraph.text, index, end),
        });
      }
      from = end;
    }
  }
  return { matches, totalCount: total, truncated: total > matches.length };
}
