import { useMemo, type ReactNode } from 'react';
import type { SearchMatchRange } from '../lib/search/types';

/** Renders a plain-text snippet with safely merged `<mark>` highlight ranges. */
export function HighlightedSnippet({
  snippet,
  matches,
}: {
  snippet: string;
  matches: SearchMatchRange[];
}) {
  const ranges = useMemo(() => {
    const clamped = matches
      .map((match) => ({
        start: Math.max(0, Math.min(snippet.length, match.start)),
        end: Math.max(0, Math.min(snippet.length, match.end)),
      }))
      .filter((match) => match.end > match.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: SearchMatchRange[] = [];
    for (const range of clamped) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) {
        last.end = Math.max(last.end, range.end);
      } else {
        merged.push({ ...range });
      }
    }
    return merged;
  }, [snippet, matches]);

  if (ranges.length === 0) return <>{snippet}</>;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) nodes.push(snippet.slice(cursor, range.start));
    nodes.push(
      <mark key={`mark-${index}`}>{snippet.slice(range.start, range.end)}</mark>,
    );
    cursor = range.end;
  });
  if (cursor < snippet.length) nodes.push(snippet.slice(cursor));
  return <>{nodes}</>;
}
