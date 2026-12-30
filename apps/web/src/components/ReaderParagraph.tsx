import { memo, type MouseEvent, type ReactNode } from 'react';
import type { Highlight, NarrationRange, Paragraph } from '../types';
import { Icon } from './Icons';

interface TextRange {
  start: number;
  end: number;
}

function clampRange(
  range: TextRange,
  length: number,
): TextRange | null {
  const start = Math.max(0, Math.min(length, range.start));
  const end = Math.max(0, Math.min(length, range.end));
  return end > start ? { start, end } : null;
}

function renderSegments(
  paragraph: Paragraph,
  highlights: Highlight[],
  activeRanges: TextRange[],
  activeWordRange: TextRange | null,
  searchHighlight: TextRange | null,
  onHighlightClick: (id: string, event: MouseEvent<HTMLSpanElement>) => void,
): ReactNode[] {
  const text = paragraph.text;
  const length = text.length;
  if (length === 0) return [];
  const nodes: ReactNode[] = [];
  const boundaries = new Set<number>([0, length]);

  const ranges = highlights
    .map((highlight) => ({
      ...highlight,
      start: Math.max(0, Math.min(length, highlight.start)),
      end: Math.max(0, Math.min(length, highlight.end)),
    }))
    .filter((highlight) => highlight.end > highlight.start);
  for (const highlight of ranges) {
    boundaries.add(highlight.start);
    boundaries.add(highlight.end);
  }
  const narrationRanges = activeRanges
    .map((range) => clampRange(range, length))
    .filter((range): range is TextRange => range !== null);
  for (const range of narrationRanges) {
    boundaries.add(range.start);
    boundaries.add(range.end);
  }
  const wordRange = activeWordRange ? clampRange(activeWordRange, length) : null;
  if (wordRange) {
    boundaries.add(wordRange.start);
    boundaries.add(wordRange.end);
  }
  const searchRange = searchHighlight
    ? clampRange(searchHighlight, length)
    : null;
  if (searchRange) {
    boundaries.add(searchRange.start);
    boundaries.add(searchRange.end);
  }
  const codeRuns = (paragraph.layout?.inlineCodeRuns ?? [])
    .map((run) => ({
      start: Math.max(0, Math.min(length, run.start)),
      end: Math.max(0, Math.min(length, run.end)),
    }))
    .filter((run) => run.end > run.start);
  for (const run of codeRuns) {
    boundaries.add(run.start);
    boundaries.add(run.end);
  }

  const points = [...boundaries].sort((a, b) => a - b);
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    if (end <= start) continue;
    const segment = text.slice(start, end);
    const highlight = [...ranges]
      .reverse()
      .find((item) => item.start <= start && item.end >= end);
    const isNarration = narrationRanges.some(
      (range) => range.start <= start && range.end >= end,
    );
    const isWord = Boolean(
      wordRange && wordRange.start <= start && wordRange.end >= end,
    );
    const isSearch = Boolean(
      searchRange && searchRange.start <= start && searchRange.end >= end,
    );
    const isCode = codeRuns.some(
      (run) => run.start <= start && run.end >= end,
    );
    if (!highlight && !isNarration && !isWord && !isSearch && !isCode) {
      nodes.push(segment);
      continue;
    }
    const classes = [
      highlight ? 'reader-highlight' : '',
      isNarration ? 'reader-narration' : '',
      isWord ? 'reader-narration-word' : '',
      isSearch ? 'reader-search-hit' : '',
      isCode ? 'inline-code' : '',
    ]
      .filter(Boolean)
      .join(' ');
    if (highlight) {
      nodes.push(
        <span
          key={`${start}-${end}`}
          className={classes}
          data-color={highlight.color}
          data-highlight-id={highlight.id}
          onClick={(event) => onHighlightClick(highlight.id, event)}
        >
          {segment}
        </span>,
      );
    } else {
      nodes.push(
        <span key={`${start}-${end}`} className={classes}>
          {segment}
        </span>,
      );
    }
  }
  return nodes;
}

export const ReaderParagraph = memo(function ReaderParagraph({
  paragraph,
  highlights,
  activeRanges = [],
  activeWordRange = null,
  searchHighlight = null,
  onHighlightClick,
  chapterHeading = false,
  onReadFromHere,
}: {
  paragraph: Paragraph;
  highlights: Highlight[];
  activeRanges?: NarrationRange[];
  activeWordRange?: NarrationRange | null;
  searchHighlight?: { start: number; end: number } | null;
  onHighlightClick: (id: string, event: MouseEvent<HTMLSpanElement>) => void;
  chapterHeading?: boolean;
  onReadFromHere?: (paragraph: Paragraph) => void;
}) {
  const content = renderSegments(
    paragraph,
    highlights,
    activeRanges,
    activeWordRange,
    searchHighlight,
    onHighlightClick,
  );
  const readFromHere = onReadFromHere ? (
    <button
      type="button"
      className="reader-heading-listen"
      aria-label={`Read from ${paragraph.text}`}
      title="Read from here"
      onClick={(event) => {
        event.stopPropagation();
        onReadFromHere(paragraph);
      }}
      onMouseUp={(event) => event.stopPropagation()}
    >
      <Icon name="headphones" size={14} />
    </button>
  ) : null;
  if (chapterHeading) {
    return (
      <h1 className="reader-chapter-heading" data-para-id={paragraph.id}>
        {content}
        {readFromHere}
      </h1>
    );
  }
  if (paragraph.kind === 'heading') {
    return (
      <h2 className="reader-h2" data-para-id={paragraph.id}>
        {content}
        {readFromHere}
      </h2>
    );
  }
  if (paragraph.kind === 'code') {
    return (
      <pre className="reader-code" data-para-id={paragraph.id}>
        <code>{content}</code>
      </pre>
    );
  }
  if (paragraph.kind === 'quote') {
    return (
      <blockquote className="reader-quote" data-para-id={paragraph.id}>
        {content}
      </blockquote>
    );
  }
  const structural = paragraph.layout?.structural ?? [];
  const isCaption =
    structural.includes('figureCaption') ||
    structural.includes('tableChartGraphCaption') ||
    structural.includes('tableChartGraph');
  return (
    <p
      className={`reader-p ${paragraph.kind === 'listItem' ? 'reader-list-item' : ''} ${isCaption ? 'reader-caption' : ''}`}
      data-para-id={paragraph.id}
    >
      {content}
    </p>
  );
});
