import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type {
  RoomHighlight,
  RoomSnapshot,
  RoomSnapshotBlock,
} from '../lib/rooms';

export interface RoomReaderSelection {
  blockId: string;
  quote: string;
  startOffset: number;
  endOffset: number;
}

export interface RoomReaderHandle {
  scrollToBlock(blockId: string, percent?: number, smooth?: boolean): void;
  scrollToPercent(percent: number, smooth?: boolean): void;
  getVisiblePosition(): { blockId: string; percent: number; page?: number } | null;
  getBlockText(blockId: string): string;
}

interface RoomReaderProps {
  snapshot: RoomSnapshot;
  highlights: RoomHighlight[];
  canInteract: boolean;
  listeningBlockId: string | null;
  hostBlockId: string | null;
  activeBlockId: string | null;
  onActiveBlockChange(blockId: string): void;
  onSelection: (selection: RoomReaderSelection | null) => void;
  onUserScroll?: () => void;
}

interface MarkSegment {
  text: string;
  highlight: RoomHighlight | null;
  start: number;
}

const MAX_MARKS_PER_BLOCK = 40;

function computeTextOffset(root: HTMLElement, node: Node, offset: number): number {
  let remaining = offset;
  let total = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    if (current === node) return total + remaining;
    total += (current.textContent ?? '').length;
    current = walker.nextNode();
  }
  return -1;
}

function locateRange(
  block: RoomSnapshotBlock,
  highlight: RoomHighlight,
): { start: number; end: number } | null {
  const text = block.text;
  if (highlight.startOffset !== null && highlight.endOffset !== null) {
    const start = highlight.startOffset;
    const end = highlight.endOffset;
    if (
      start >= 0 &&
      end > start &&
      end <= text.length &&
      text.slice(start, end) === highlight.quote
    ) {
      return { start, end };
    }
  }
  if (highlight.color === 'amber' && highlight.quote.length === 0) return null;
  const index = text.indexOf(highlight.quote);
  if (index < 0) return null;
  return { start: index, end: index + highlight.quote.length };
}

function buildSegments(
  block: RoomSnapshotBlock,
  highlights: RoomHighlight[],
): MarkSegment[] {
  const text = block.text;
  const ranges: Array<{ start: number; end: number; highlight: RoomHighlight }> = [];
  for (const highlight of highlights.slice(0, MAX_MARKS_PER_BLOCK)) {
    const range = locateRange(block, highlight);
    if (!range) continue;
    ranges.push({ ...range, highlight });
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const segments: MarkSegment[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start < cursor) continue;
    if (range.start > cursor) {
      segments.push({ text: text.slice(cursor, range.start), highlight: null, start: cursor });
    }
    segments.push({
      text: text.slice(range.start, range.end),
      highlight: range.highlight,
      start: range.start,
    });
    cursor = range.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), highlight: null, start: cursor });
  }
  return segments;
}

function blockClassName(kind: RoomSnapshotBlock['kind']): string {
  switch (kind) {
    case 'heading':
      return 'room-block room-block-heading';
    case 'quote':
      return 'room-block room-block-quote';
    case 'list':
      return 'room-block room-block-list';
    case 'code':
      return 'room-block room-block-code';
    case 'page':
      return 'room-block room-block-page';
    default:
      return 'room-block room-block-paragraph';
  }
}

export const RoomReader = forwardRef<RoomReaderHandle, RoomReaderProps>(
  function RoomReader(props, ref) {
    const {
      snapshot,
      highlights,
      canInteract,
      listeningBlockId,
      hostBlockId,
      activeBlockId,
      onActiveBlockChange,
      onSelection,
      onUserScroll,
    } = props;
    const scrollRef = useRef<HTMLDivElement>(null);
    const blockRefs = useRef(new Map<string, HTMLElement>());
    const programmaticUntil = useRef(0);

    useEffect(() => {
      blockRefs.current.clear();
    }, [snapshot]);

    useEffect(() => {
      onSelection(null);
    }, [snapshot, onSelection]);

    const highlightsByBlock = useMemo(() => {
      const map = new Map<string, RoomHighlight[]>();
      for (const highlight of highlights) {
        const list = map.get(highlight.blockId) ?? [];
        list.push(highlight);
        map.set(highlight.blockId, list);
      }
      return map;
    }, [highlights]);

    const scrollToBlock = useCallback(
      (blockId: string, percent = 0, smooth = true) => {
        const container = scrollRef.current;
        const element = blockRefs.current.get(blockId);
        if (!container || !element) return;
        const reduced =
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const top =
          element.offsetTop +
          (element.offsetHeight * Math.min(100, Math.max(0, percent))) / 100 -
          container.clientHeight * 0.32;
        const target = Math.max(0, Math.round(top));
        programmaticUntil.current = Date.now() + 700;
        if (typeof container.scrollTo === 'function') {
          container.scrollTo({
            top: target,
            behavior: smooth && !reduced ? 'smooth' : 'auto',
          });
        } else {
          container.scrollTop = target;
        }
      },
      [],
    );

    const scrollToPercent = useCallback((percent: number, smooth = true) => {
      const container = scrollRef.current;
      if (!container) return;
      const reduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const target = Math.round((Math.min(100, Math.max(0, percent)) / 100) * maxScroll);
      programmaticUntil.current = Date.now() + 700;
      if (typeof container.scrollTo === 'function') {
        container.scrollTo({
          top: target,
          behavior: smooth && !reduced ? 'smooth' : 'auto',
        });
      } else {
        container.scrollTop = target;
      }
    }, []);

    const getVisiblePosition = useCallback(() => {
      const container = scrollRef.current;
      if (!container) return null;
      const anchor = container.getBoundingClientRect().top + container.clientHeight * 0.24;
      let best: { blockId: string; top: number; height: number; page?: number } | null =
        null;
      for (const chapter of snapshot.chapters) {
        for (const block of chapter.blocks) {
          const element = blockRefs.current.get(block.id);
          if (!element) continue;
          const rect = element.getBoundingClientRect();
          if (rect.bottom < anchor) {
            best = {
              blockId: block.id,
              top: rect.top,
              height: rect.height,
              ...(block.page ? { page: block.page } : {}),
            };
          } else if (!best) {
            best = {
              blockId: block.id,
              top: rect.top,
              height: rect.height,
              ...(block.page ? { page: block.page } : {}),
            };
            break;
          } else {
            break;
          }
        }
      }
      if (!best) return null;
      const within = Math.max(
        0,
        Math.min(100, Math.round(((anchor - best.top) / Math.max(1, best.height)) * 100)),
      );
      return {
        blockId: best.blockId,
        percent: within,
        page: best.page ?? undefined,
      };
    }, [snapshot]);

    const getBlockText = useCallback(
      (blockId: string) => {
        for (const chapter of snapshot.chapters) {
          for (const block of chapter.blocks) {
            if (block.id === blockId) return block.text;
          }
        }
        return '';
      },
      [snapshot],
    );

    useImperativeHandle(
      ref,
      () => ({
        scrollToBlock,
        scrollToPercent,
        getVisiblePosition,
        getBlockText,
      }),
      [scrollToBlock, scrollToPercent, getVisiblePosition, getBlockText],
    );

    const handleScroll = useCallback(() => {
      const container = scrollRef.current;
      if (!container) return;
      if (Date.now() < programmaticUntil.current) return;
      const position = getVisiblePosition();
      if (position) onActiveBlockChange(position.blockId);
      onUserScroll?.();
    }, [getVisiblePosition, onActiveBlockChange, onUserScroll]);

    const captureSelection = useCallback(
      (block: RoomSnapshotBlock, event: ReactMouseEvent<HTMLElement>) => {
        if (!canInteract) return;
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
          return;
        }
        const range = selection.getRangeAt(0);
        const blockEl = event.currentTarget;
        if (!blockEl.contains(range.startContainer) || !blockEl.contains(range.endContainer)) {
          return;
        }
        const startOffset = computeTextOffset(blockEl, range.startContainer, range.startOffset);
        const endOffset = computeTextOffset(blockEl, range.endContainer, range.endOffset);
        if (startOffset < 0 || endOffset < 0 || endOffset <= startOffset) return;
        const quote = block.text.slice(startOffset, endOffset);
        if (!quote.trim()) return;
        programmaticUntil.current = 0;
        onSelection({ blockId: block.id, quote, startOffset, endOffset });
      },
      [canInteract, onSelection],
    );

    const selectBlock = useCallback(
      (block: RoomSnapshotBlock) => {
        onActiveBlockChange(block.id);
        if (!canInteract || block.kind === 'page') return;
        const quote = block.text.trim();
        if (!quote) return;
        const start = block.text.indexOf(quote);
        onSelection({
          blockId: block.id,
          quote,
          startOffset: start,
          endOffset: start + quote.length,
        });
      },
      [canInteract, onActiveBlockChange, onSelection],
    );

    return (
      <div
        ref={scrollRef}
        className="room-reader-scroll"
        onScroll={handleScroll}
        onWheel={() => onUserScroll?.()}
        onTouchMove={() => onUserScroll?.()}
        tabIndex={0}
        aria-label="Room reading content"
        data-testid="room-reader"
      >
        <article className="room-reader">
          <header className="room-reader-header">
            <p className="room-reader-kicker">Shared reading</p>
            <h2 className="room-reader-title">{snapshot.title}</h2>
            <p className="muted small">
              {snapshot.blockCount} text blocks · {snapshot.wordCount.toLocaleString()} words · shared as text only
            </p>
          </header>
          {snapshot.chapters.map((chapter) => (
            <section
              key={chapter.id}
              id={`room-chapter-${chapter.id}`}
              className="room-chapter"
              aria-label={chapter.title}
            >
              <h3 className="room-chapter-title">{chapter.title}</h3>
              {chapter.blocks.map((block) => {
                if (block.kind === 'page') {
                  return (
                    <div
                      key={block.id}
                      ref={(el) => {
                        if (el) blockRefs.current.set(block.id, el);
                        else blockRefs.current.delete(block.id);
                      }}
                      className="room-block room-block-page"
                      data-block-id={block.id}
                      data-testid={`room-block-${block.id}`}
                    >
                      <span className="room-page-marker">
                        {block.text || (block.page ? `Page ${block.page}` : 'Page break')}
                      </span>
                    </div>
                  );
                }
                const segments = buildSegments(block, highlightsByBlock.get(block.id) ?? []);
                const classes = [
                  blockClassName(block.kind),
                  activeBlockId === block.id ? 'is-active' : '',
                  hostBlockId === block.id ? 'is-host-position' : '',
                  listeningBlockId === block.id ? 'is-listening' : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                const ElementTag =
                  block.kind === 'heading'
                    ? 'h4'
                    : block.kind === 'quote'
                      ? 'blockquote'
                      : block.kind === 'code'
                        ? 'pre'
                        : 'p';
                return (
                  <div
                    key={block.id}
                    ref={(el) => {
                      if (el) blockRefs.current.set(block.id, el);
                      else blockRefs.current.delete(block.id);
                    }}
                    className={classes}
                    data-block-id={block.id}
                    data-block-kind={block.kind}
                    data-page={block.page}
                    data-testid={`room-block-${block.id}`}
                  >
                    <ElementTag
                      className="room-block-text"
                      onMouseUp={(event) => captureSelection(block, event)}
                    >
                      {segments.map((segment) =>
                        segment.highlight ? (
                          <mark
                            key={`${block.id}-${segment.start}`}
                            className={`room-highlight room-highlight-${segment.highlight.color}`}
                            data-highlight-id={segment.highlight.id}
                            title={`${segment.highlight.authorName}${
                              segment.highlight.note ? `: ${segment.highlight.note}` : ''
                            }`}
                          >
                            {segment.text}
                          </mark>
                        ) : (
                          <span key={`${block.id}-plain-${segment.start}`}>{segment.text}</span>
                        ),
                      )}
                    </ElementTag>
                    <div className="room-block-actions">
                      {block.page ? (
                        <span className="room-page-chip">p. {block.page}</span>
                      ) : null}
                      <button
                        type="button"
                        className="room-block-action"
                        onClick={() => selectBlock(block)}
                        aria-label={`Share a highlight from this block in chapter ${chapter.title}`}
                        disabled={!canInteract}
                      >
                        Highlight
                      </button>
                      <button
                        type="button"
                        className="room-block-action"
                        onClick={() => onActiveBlockChange(block.id)}
                        aria-label={`Discuss this block in chapter ${chapter.title}`}
                      >
                        Discuss
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          ))}
          <p className="room-reader-footnote muted small">
            Original files, private highlights, bookmarks, and the rest of the host’s library are not shared in this room.
          </p>
        </article>
      </div>
    );
  },
);
