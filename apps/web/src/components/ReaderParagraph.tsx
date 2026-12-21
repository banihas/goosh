import { memo, type MouseEvent, type ReactNode } from 'react';
import type { Highlight, Paragraph } from '../types';

interface NarrationRange {
  start: number;
  end: number;
}

function renderSegments(
  paragraph: Paragraph,
  highlights: Highlight[],
  activeNarration: NarrationRange | null,
  onHighlightClick: (id: string, event: MouseEvent<HTMLSpanElement>) => void,
): ReactNode[] {
  const text = paragraph.text;
  if (text.length === 0) return [];
  const nodes: ReactNode[] = [];
  const boundaries = new Set<number>([0, text.length]);

  const ranges = highlights
    .map((highlight) => ({
      ...highlight,
      start: Math.max(0, Math.min(text.length, highlight.start)),
      end: Math.max(0, Math.min(text.length, highlight.end)),
    }))
    .filter((highlight) => highlight.end > highlight.start);
  for (const highlight of ranges) {
    boundaries.add(highlight.start);
    boundaries.add(highlight.end);
  }
  if (activeNarration) {
    const start = Math.max(0, Math.min(text.length, activeNarration.start));
    const end = Math.max(0, Math.min(text.length, activeNarration.end));
    if (end > start) {
      boundaries.add(start);
      boundaries.add(end);
    }
  }
  const codeRuns = (paragraph.layout?.inlineCodeRuns ?? [])
    .map((run) => ({
      start: Math.max(0, Math.min(text.length, run.start)),
      end: Math.max(0, Math.min(text.length, run.end)),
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
    const isNarration =
      activeNarration !== null &&
      Math.max(0, Math.min(text.length, activeNarration.start)) <= start &&
      Math.max(0, Math.min(text.length, activeNarration.end)) >= end;
    const isCode = codeRuns.some(
      (run) => run.start <= start && run.end >= end,
    );
    if (!highlight && !isNarration && !isCode) {
      nodes.push(segment);
      continue;
    }
    const classes = [
      highlight ? 'reader-highlight' : '',
      isNarration ? 'reader-narration' : '',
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
  activeNarration,
  onHighlightClick,
  chapterHeading = false,
}: {
  paragraph: Paragraph;
  highlights: Highlight[];
  activeNarration: NarrationRange | null;
  onHighlightClick: (id: string, event: MouseEvent<HTMLSpanElement>) => void;
  chapterHeading?: boolean;
}) {
  const content = renderSegments(
    paragraph,
    highlights,
    activeNarration,
    onHighlightClick,
  );
  if (chapterHeading) {
    return (
      <h1 className="reader-chapter-heading" data-para-id={paragraph.id}>
        {content}
      </h1>
    );
  }
  if (paragraph.kind === 'heading') {
    return (
      <h2 className="reader-h2" data-para-id={paragraph.id}>
        {content}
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
