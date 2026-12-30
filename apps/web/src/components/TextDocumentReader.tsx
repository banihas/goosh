import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  HIGHLIGHT_COLORS,
  type Document,
  type Highlight,
  type HighlightColor,
  type NarrationRange,
  type StoredChapter,
  type TocEntry,
} from '../types';
import { useAppStore, computePercent } from '../state/store';
import { formatLabel } from '../lib/notes';
import { buildChapterEntries } from '../lib/readerLayout';
import { deriveReaderToc } from '../lib/readerToc';
import { positionId } from '../lib/storage';
import { useMediaQuery } from '../lib/useMediaQuery';
import { ReaderParagraph } from './ReaderParagraph';
import { ContentsToc } from './ContentsToc';
import { ContentsStudyHeader } from './ContentsStudyHeader';
import { AnnotationExportDialog } from './AnnotationExportDialog';
import { SendToNoteDialog } from './SendToNoteDialog';
import { LinkedNotesPanel } from './LinkedNotesPanel';
import { Icon } from './Icons';
import { Modal } from './ui';

const EMPTY_HIGHLIGHTS: Highlight[] = [];

const SWATCH_VAR: Record<HighlightColor, string> = {
  amber: 'var(--highlight-amber)',
  rose: 'var(--highlight-rose)',
  teal: 'var(--highlight-teal)',
  violet: 'var(--highlight-violet)',
};

interface SelectionMenuState {
  paraId: string;
  chapterId: string;
  start: number;
  end: number;
  text: string;
  top: number;
  left: number;
}

interface HighlightMenuState {
  highlightId: string;
  top: number;
  left: number;
}

function closestParagraphElement(node: Node): HTMLElement | null {
  const element =
    node.nodeType === Node.TEXT_NODE
      ? node.parentElement
      : node instanceof Element
        ? node
        : null;
  return element?.closest<HTMLElement>('[data-para-id]') ?? null;
}

function chapterOfParagraph(
  chapters: StoredChapter[],
  paragraphId: string | null,
): string | null {
  if (!paragraphId) return chapters[0]?.id ?? null;
  for (const chapter of chapters) {
    if (chapter.paragraphs.some((paragraph) => paragraph.id === paragraphId)) {
      return chapter.id;
    }
  }
  return chapters[0]?.id ?? null;
}

export function TextDocumentReader({ book }: { book: Document }) {
  const [searchParams] = useSearchParams();
  const searchString = searchParams.toString();
  const navigate = useNavigate();

  const details = useAppStore((s) => s.details);
  const settings = useAppStore((s) => s.settings);
  const narration = useAppStore((s) => s.narration);
  const zenMode = useAppStore((s) => s.zenMode);
  const setZenMode = useAppStore((s) => s.setZenMode);
  const setActiveDocument = useAppStore((s) => s.setActiveDocument);
  const saveReadingPosition = useAppStore((s) => s.saveReadingPosition);
  const addBookmark = useAppStore((s) => s.addBookmark);
  const removeBookmark = useAppStore((s) => s.removeBookmark);
  const addHighlight = useAppStore((s) => s.addHighlight);
  const updateHighlight = useAppStore((s) => s.updateHighlight);
  const removeHighlight = useAppStore((s) => s.removeHighlight);
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const toast = useAppStore((s) => s.toast);

  const isNarrow = useMediaQuery('(max-width: 899px)');
  const prefersReduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const reader = settings.reader;
  const showNarrationHighlight = reader.showNarrationHighlight !== false;
  const bookDetails = details && details.documentId === book.id ? details : null;
  const chapters = bookDetails?.chapters ?? [];
  const figures = bookDetails?.figures ?? [];

  const [contentsOpen, setContentsOpen] = useState(() => reader.fixedContents);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [currentParagraphId, setCurrentParagraphId] = useState<string | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenuState | null>(null);
  const [highlightMenu, setHighlightMenu] = useState<HighlightMenuState | null>(null);
  const [highlightColor, setHighlightColor] = useState<HighlightColor>('amber');
  const [selectionNote, setSelectionNote] = useState('');
  const [highlightNote, setHighlightNote] = useState('');
  const [sendToNoteHighlight, setSendToNoteHighlight] = useState<Highlight | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [linkedNotesOpen, setLinkedNotesOpen] = useState(false);
  const [sourceFlash, setSourceFlash] = useState<{
    paragraphId: string;
    start: number;
    end: number;
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentsRef = useRef<HTMLElement>(null);
  const restoredRef = useRef<string | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedRef = useRef<string | null>(null);
  const stateRef = useRef({ activeChapterId, currentParagraphId });
  stateRef.current = { activeChapterId, currentParagraphId };

  // Activate the document and load its details/annotations. Re-runs when a
  // concurrent load (for example init restoring another active document)
  // replaces details, so the reader can never stay on "Opening…".
  useEffect(() => {
    if (
      details?.documentId !== book.id ||
      settings.activeDocumentId !== book.id
    ) {
      void setActiveDocument(book.id);
    }
  }, [book.id, details?.documentId, settings.activeDocumentId, setActiveDocument]);

  useEffect(() => {
    setContentsOpen(useAppStore.getState().settings.reader.fixedContents);
  }, [reader.fixedContents]);

  useEffect(
    () => () => {
      setZenMode(false);
      clearTimeout(scrollTimerRef.current ?? undefined);
      const { activeChapterId: chapterId, currentParagraphId: paragraphId } =
        stateRef.current;
      if (chapterId && paragraphId) {
        const currentDetails = useAppStore.getState().details;
        if (currentDetails && currentDetails.documentId === book.id) {
          const percent = computePercent(currentDetails, chapterId, paragraphId);
          void useAppStore.getState().saveReadingPosition({
            id: positionId(book.id, 'reading'),
            documentId: book.id,
            kind: 'reading',
            chapterId,
            paragraphId,
            pageIndex: 0,
            percent,
            updatedAt: Date.now(),
            dirty: true,
          });
        }
      }
    },
    [book.id, setZenMode],
  );

  const activeChapter =
    chapters.find((chapter) => chapter.id === activeChapterId) ??
    chapters.find((chapter) => chapter.id === chapterOfParagraph(chapters, currentParagraphId)) ??
    chapters[0] ??
    null;

  const tocItems = useMemo<TocEntry[]>(
    () => deriveReaderToc(book.toc, chapters, book.format),
    [book.toc, chapters, book.format],
  );

  const activeTocId = useMemo(() => {
    if (!activeChapter) return null;
    const currentId = currentParagraphId ?? activeChapter.paragraphs[0]?.id ?? '';
    const currentIdx = Math.max(
      0,
      activeChapter.paragraphs.findIndex((paragraph) => paragraph.id === currentId),
    );
    let best: TocEntry | null = null;
    let bestIdx = -1;
    for (const entry of tocItems) {
      if (entry.targetChapterId !== activeChapter.id) continue;
      const index = activeChapter.paragraphs.findIndex(
        (paragraph) => paragraph.id === entry.targetParagraphId,
      );
      if (index < 0 || index > currentIdx) continue;
      if (index >= bestIdx) {
        best = entry;
        bestIdx = index;
      }
    }
    if (!best) {
      best =
        tocItems.find((entry) => entry.targetChapterId === activeChapter.id) ?? null;
    }
    return best?.id ?? null;
  }, [activeChapter, currentParagraphId, tocItems]);

  const currentHighlight = highlightMenu
    ? bookDetails?.highlights.find((item) => item.id === highlightMenu.highlightId) ?? null
    : null;

  const hasReadableText = useMemo(
    () =>
      chapters.some((chapter) =>
        chapter.paragraphs.some(
          (paragraph) =>
            paragraph.kind !== 'pagePlaceholder' && paragraph.text.trim().length > 0,
        ),
      ),
    [chapters],
  );

  const isBookmarked = useMemo(() => {
    if (!activeChapter) return false;
    const paragraphId = currentParagraphId ?? activeChapter.paragraphs[0]?.id;
    return (
      bookDetails?.bookmarks.some(
        (bookmark) =>
          bookmark.chapterId === activeChapter.id &&
          bookmark.paragraphId === paragraphId,
      ) ?? false
    );
  }, [activeChapter, currentParagraphId, bookDetails?.bookmarks]);

  const scrollToParagraph = useCallback(
    (paragraphId: string | null, behavior: ScrollBehavior = 'smooth') => {
      if (!paragraphId) return;
      const container = scrollRef.current;
      if (!container) return;
      const escaped =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(paragraphId)
          : paragraphId.replace(/"/g, '\\"');
      const target = container.querySelector<HTMLElement>(
        `[data-para-id="${escaped}"]`,
      );
      target?.scrollIntoView?.({
        block: 'start',
        behavior: prefersReduced ? 'auto' : behavior,
      });
    },
    [prefersReduced],
  );

  const savePosition = useCallback(
    (chapterId: string, paragraphId: string) => {
      const currentDetails = useAppStore.getState().details;
      if (!currentDetails || currentDetails.documentId !== book.id) return;
      const key = `${chapterId}:${paragraphId}`;
      if (lastSavedRef.current === key) return;
      lastSavedRef.current = key;
      const percent = computePercent(currentDetails, chapterId, paragraphId);
      void saveReadingPosition({
        id: positionId(book.id, 'reading'),
        documentId: book.id,
        kind: 'reading',
        chapterId,
        paragraphId,
        pageIndex: 0,
        percent,
        updatedAt: Date.now(),
        dirty: true,
      });
    },
    [book.id, saveReadingPosition],
  );

  // Auto-follow the paragraph being narrated.
  useEffect(() => {
    if (
      !narration.playing ||
      !narration.started ||
      narration.documentId !== book.id ||
      !narration.paragraphId
    ) {
      return;
    }
    const paragraphId = narration.paragraphId;
    const previous = stateRef.current;
    if (previous.currentParagraphId === paragraphId) return;
    const chapterId =
      narration.chapterId ??
      chapterOfParagraph(chapters, paragraphId) ??
      previous.activeChapterId;
    if (!chapterId) return;
    setActiveChapterId(chapterId);
    setCurrentParagraphId(paragraphId);
    savePosition(chapterId, paragraphId);
    scrollToParagraph(paragraphId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    narration.playing,
    narration.started,
    narration.documentId,
    narration.paragraphId,
    narration.chapterId,
    book.id,
  ]);

  // Restore saved reading position or deep-link target (highlight → Open source).
  useEffect(() => {
    if (!bookDetails) return;
    const chaptersNow = bookDetails.chapters;
    if (chaptersNow.length === 0) return;
    const restoreKey = `${book.id}:${searchString}`;
    if (restoredRef.current === restoreKey) return;
    restoredRef.current = restoreKey;
    const qChapter = searchParams.get('chapter');
    const qParagraph = searchParams.get('paragraph');
    const qStart = searchParams.get('start');
    const qEnd = searchParams.get('end');
    const position = bookDetails.readingPosition;
    const chosenChapter =
      (qChapter && chaptersNow.find((chapter) => chapter.id === qChapter)) ||
      (position && chaptersNow.find((chapter) => chapter.id === position.chapterId)) ||
      chaptersNow[0];
    const chosenParagraph =
      qParagraph &&
      chosenChapter.paragraphs.some((paragraph) => paragraph.id === qParagraph)
        ? qParagraph
        : !qChapter &&
            position &&
            position.chapterId === chosenChapter.id &&
            chosenChapter.paragraphs.some(
              (paragraph) => paragraph.id === position.paragraphId,
            )
          ? position.paragraphId
          : chosenChapter.paragraphs[0]?.id ?? null;
    setActiveChapterId(chosenChapter.id);
    setCurrentParagraphId(chosenParagraph);
    lastSavedRef.current = `${chosenChapter.id}:${chosenParagraph ?? ''}`;
    if (qParagraph && qStart !== null && qEnd !== null) {
      const start = Number(qStart);
      const end = Number(qEnd);
      if (
        chosenParagraph === qParagraph &&
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        start >= 0 &&
        end > start
      ) {
        setSourceFlash({ paragraphId: qParagraph, start, end });
      }
    } else {
      setSourceFlash(null);
    }
    const raf = requestAnimationFrame(() => {
      scrollToParagraph(chosenParagraph, 'auto');
    });
    return () => cancelAnimationFrame(raf);
  }, [book.id, bookDetails, searchParams, searchString, scrollToParagraph]);

  // Deep links inside the same document update the query string.
  useEffect(() => {
    const query = searchParams.get('paragraph');
    if (!query || !bookDetails) return;
    if (!bookDetails.chapters.some((chapter) =>
      chapter.paragraphs.some((paragraph) => paragraph.id === query),
    )) {
      return;
    }
    setCurrentParagraphId(query);
    setActiveChapterId(
      chapterOfParagraph(bookDetails.chapters, query) ?? activeChapterId,
    );
    const raf = requestAnimationFrame(() => scrollToParagraph(query, 'smooth'));
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, scrollToParagraph]);

  // Dismiss menus on outside click.
  useEffect(() => {
    if (!selectionMenu && !highlightMenu) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('.selection-menu, .highlight-menu')) return;
      if (highlightMenu && target?.closest('.reader-highlight')) return;
      setSelectionMenu(null);
      setHighlightMenu(null);
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [selectionMenu, highlightMenu]);

  const onScroll = () => {
    clearTimeout(scrollTimerRef.current ?? undefined);
    scrollTimerRef.current = setTimeout(() => {
      const container = scrollRef.current;
      if (!container) return;
      const threshold = container.getBoundingClientRect().top + 96;
      const nodes = Array.from(
        container.querySelectorAll<HTMLElement>('[data-para-id]'),
      );
      if (nodes.length === 0) return;
      let found: HTMLElement | null = null;
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.bottom > threshold) {
          found = node;
          break;
        }
      }
      found ??= nodes[nodes.length - 1];
      const paragraphId = found?.getAttribute('data-para-id');
      if (!paragraphId) return;
      const chapterElement = found.closest<HTMLElement>('[data-chapter-id]');
      const chapterId =
        chapterElement?.getAttribute('data-chapter-id') ??
        chapterOfParagraph(chapters, paragraphId);
      if (!chapterId) return;
      const prev = stateRef.current;
      if (
        prev.currentParagraphId !== paragraphId ||
        prev.activeChapterId !== chapterId
      ) {
        setCurrentParagraphId(paragraphId);
        setActiveChapterId(chapterId);
        savePosition(chapterId, paragraphId);
      }
    }, 180);
  };

  const openTarget = (chapterId: string, paragraphId: string | null) => {
    const chapter = chapters.find((item) => item.id === chapterId);
    if (!chapter) return;
    const targetParagraph =
      paragraphId &&
      chapter.paragraphs.some((paragraph) => paragraph.id === paragraphId)
        ? paragraphId
        : chapter.paragraphs[0]?.id ?? null;
    setActiveChapterId(chapter.id);
    setCurrentParagraphId(targetParagraph);
    if (targetParagraph) {
      savePosition(chapter.id, targetParagraph);
      scrollToParagraph(targetParagraph, 'smooth');
    }
    if (isNarrow) setContentsOpen(false);
  };

  const captureSelection = () => {
    if (highlightMenu) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setSelectionMenu(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const container = scrollRef.current;
    if (!container || !container.contains(range.commonAncestorContainer)) return;
    const startEl = closestParagraphElement(range.startContainer);
    const endEl = closestParagraphElement(range.endContainer);
    if (!startEl || !endEl || startEl !== endEl) {
      setSelectionMenu(null);
      return;
    }
    const paragraphId = startEl.getAttribute('data-para-id');
    if (!paragraphId) return;
    let paragraph = chapters
      .flatMap((chapter) => chapter.paragraphs)
      .find((item) => item.id === paragraphId);
    const chapterId =
      startEl.closest<HTMLElement>('[data-chapter-id]')?.getAttribute('data-chapter-id') ??
      chapterOfParagraph(chapters, paragraphId);
    if (!paragraph || !chapterId) return;
    const preRange = document.createRange();
    preRange.selectNodeContents(startEl);
    preRange.setEnd(range.startContainer, range.startOffset);
    const start = Math.min(paragraph.text.length, preRange.toString().length);
    const uptoRange = document.createRange();
    uptoRange.selectNodeContents(startEl);
    uptoRange.setEnd(range.endContainer, range.endOffset);
    const end = Math.min(paragraph.text.length, uptoRange.toString().length);
    if (end <= start || !paragraph.text.slice(start, end).trim()) {
      setSelectionMenu(null);
      return;
    }
    const rect =
      typeof range.getBoundingClientRect === 'function'
        ? range.getBoundingClientRect()
        : { left: 0, width: 0, top: 100, bottom: 120 };
    const menuWidth = 328;
    const left = Math.max(
      8,
      Math.min(
        rect.left + rect.width / 2 - menuWidth / 2,
        window.innerWidth - menuWidth - 8,
      ),
    );
    const top =
      rect.top > 250
        ? Math.max(8, rect.top - 190)
        : Math.min(window.innerHeight - 210, rect.bottom + 10);
    setHighlightColor('amber');
    setSelectionNote('');
    setSelectionMenu({
      paraId: paragraphId,
      chapterId,
      start,
      end,
      text: paragraph.text.slice(start, end),
      top,
      left,
    });
    setHighlightMenu(null);
  };

  const openHighlightMenu = useCallback(
    (id: string, event: ReactMouseEvent<HTMLSpanElement>) => {
      event.stopPropagation();
      const currentDetails = useAppStore.getState().details;
      const highlight = currentDetails?.highlights.find((item) => item.id === id);
      if (!highlight) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const menuWidth = 328;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));
      const top =
        rect.bottom + 210 > window.innerHeight
          ? Math.max(8, rect.top - 210)
          : rect.bottom + 8;
      setHighlightColor(highlight.color);
      setHighlightNote(highlight.note ?? '');
      setSelectionMenu(null);
      setHighlightMenu({ highlightId: id, top, left });
      window.getSelection()?.removeAllRanges();
    },
    [],
  );

  const saveSelectionHighlight = async () => {
    if (!selectionMenu) return;
    await addHighlight({
      documentId: book.id,
      chapterId: selectionMenu.chapterId,
      paragraphId: selectionMenu.paraId,
      start: selectionMenu.start,
      end: selectionMenu.end,
      text: selectionMenu.text,
      color: highlightColor,
      note: selectionNote.trim(),
    });
    setSelectionMenu(null);
    window.getSelection()?.removeAllRanges();
    toast('Highlight saved', { tone: 'success' });
  };

  const readFromSelection = () => {
    if (!selectionMenu) return;
    const paragraph = chapters
      .flatMap((chapter) => chapter.paragraphs)
      .find((item) => item.id === selectionMenu.paraId);
    const characterOffset =
      paragraph?.kind === 'heading' ? 0 : selectionMenu.start;
    void startListening(book.id, selectionMenu.chapterId, {
      paragraphId: selectionMenu.paraId,
      characterOffset,
    });
    setSelectionMenu(null);
    window.getSelection()?.removeAllRanges();
  };

  const saveHighlightEdit = async () => {
    if (!currentHighlight) return;
    await updateHighlight({
      ...currentHighlight,
      color: highlightColor,
      note: highlightNote.trim(),
    });
    setHighlightMenu(null);
    toast('Highlight updated', { tone: 'success' });
  };

  const deleteCurrentHighlight = async () => {
    if (!currentHighlight) return;
    await removeHighlight(currentHighlight.id);
    setHighlightMenu(null);
    toast('Highlight removed');
  };

  const toggleBookmark = async () => {
    if (!activeChapter) return;
    const paragraphId = currentParagraphId ?? activeChapter.paragraphs[0]?.id;
    if (!paragraphId) return;
    const existing = bookDetails?.bookmarks.find(
      (bookmark) =>
        bookmark.chapterId === activeChapter.id &&
        bookmark.paragraphId === paragraphId,
    );
    if (existing) {
      await removeBookmark(existing.id);
      toast('Bookmark removed');
      return;
    }
    const paragraph = activeChapter.paragraphs.find((item) => item.id === paragraphId);
    const label = paragraph
      ? paragraph.text.length > 64
        ? `${paragraph.text.slice(0, 64).trim()}…`
        : paragraph.text.trim()
      : activeChapter.title;
    await addBookmark({
      documentId: book.id,
      chapterId: activeChapter.id,
      paragraphId,
      label: label || activeChapter.title,
      chapterTitle: activeChapter.title,
    });
  };

  const narrationActive =
    narration.started && narration.documentId === book.id;
  const playingThis = narrationActive && narration.playing;
  const listen = () => {
    if (!hasReadableText) return;
    if (narrationActive) {
      void togglePlay();
    } else {
      void startListening(book.id, activeChapter?.id ?? null);
    }
  };

  const sheetStyle = {
    '--reader-font-size': `${reader.fontSize}px`,
    '--reader-line-height': `${reader.lineHeight}`,
    '--reader-measure': `${reader.measure}ch`,
  } as CSSProperties;

  if (!bookDetails) {
    return (
      <div className="reader-page text-reader">
        <div className="reader-loading" role="status">
          Opening {book.title}…
        </div>
      </div>
    );
  }

  if (chapters.length === 0) {
    return (
      <div className="reader-page text-reader">
        <div className="reader-loading">
          This document has no readable chapters yet.
        </div>
      </div>
    );
  }

  const ocrEmpty =
    book.format === 'image' &&
    (book.ocrStatus === 'empty' ||
      chapters.every((chapter) =>
        chapter.paragraphs.every(
          (paragraph) =>
            paragraph.kind === 'pagePlaceholder' ||
            /^No text was recognized/i.test(paragraph.text),
        ),
      ));

  return (
    <div
      className="reader-page text-reader"
      data-zen={zenMode ? 'true' : 'false'}
      data-contents-mode={contentsOpen && !isNarrow ? 'docked' : 'full'}
    >
      {zenMode ? (
        <div className="reader-zen-bar">
          <span className="reader-zen-status">
            {activeChapter?.title ?? book.title}
          </span>
          <button
            type="button"
            className="reader-zen-exit"
            aria-label="Exit Zen mode"
            title="Exit Zen mode (Esc)"
            onClick={() => setZenMode(false)}
          >
            <Icon name="close" size={16} />
            <span>Exit Zen</span>
            <kbd className="keycap">Esc</kbd>
          </button>
        </div>
      ) : null}
      <header className="reader-topbar text-reader-topbar">
        <div className="reader-title-group">
          <h1 className="reader-chapter-title">
            {activeChapter?.title ?? book.title}
          </h1>
          <p className="reader-book-sub">
            {book.title}
            <span aria-hidden="true"> · </span>
            <span className="format-badge">{formatLabel(book.format)}</span>
            {book.author ? (
              <>
                <span aria-hidden="true"> · </span>
                {book.author}
              </>
            ) : null}
            {book.wordCount ? (
              <>
                <span aria-hidden="true"> · </span>
                {book.wordCount} words
              </>
            ) : null}
            {book.progressPercent > 0 ? (
              <>
                <span aria-hidden="true"> · </span>
                {Math.round(book.progressPercent)}% read
              </>
            ) : null}
          </p>
        </div>
        <div className="reader-tools" role="toolbar" aria-label="Reader controls">
          <button
            type="button"
            className="reader-tool"
            aria-pressed={contentsOpen}
            aria-label="Contents"
            title="Contents"
            onClick={() => {
              setContentsOpen((open) => !open);
              if (!contentsOpen) {
                requestAnimationFrame(() => contentsRef.current?.focus());
              }
            }}
          >
            <Icon name="list" size={18} />
            <span className="tool-label">Contents</span>
          </button>
          <button
            type="button"
            className="reader-tool"
            aria-label={playingThis ? 'Pause narration' : 'Listen with narration'}
            title={playingThis ? 'Pause narration' : 'Listen with narration'}
            aria-pressed={playingThis}
            disabled={!hasReadableText}
            onClick={listen}
          >
            <Icon name={playingThis ? 'pause' : 'headphones'} size={18} />
            <span className="tool-label">{playingThis ? 'Pause' : 'Listen'}</span>
          </button>
          <button
            type="button"
            className="reader-tool"
            aria-haspopup="dialog"
            aria-label="Linked notes"
            title="Linked notes from your notes"
            onClick={() => setLinkedNotesOpen(true)}
          >
            <Icon name="note" size={18} />
            <span className="tool-label">Notes</span>
          </button>
          <button
            type="button"
            className="reader-tool"
            aria-label={isBookmarked ? 'Remove bookmark' : 'Bookmark this passage'}
            title={isBookmarked ? 'Remove bookmark' : 'Bookmark this passage'}
            aria-pressed={isBookmarked}
            onClick={() => void toggleBookmark()}
          >
            <Icon name="bookmark" size={18} />
            <span className="tool-label">Bookmark</span>
          </button>
          <button
            type="button"
            className="reader-tool"
            aria-label={zenMode ? 'Exit Zen mode' : 'Enter Zen mode'}
            aria-pressed={zenMode}
            onClick={() => setZenMode(!zenMode)}
          >
            <Icon name="maximize" size={18} />
            <span className="tool-label">Zen</span>
          </button>
        </div>
      </header>

      {book.sourceUrl ? (
        <div className="text-reader-source muted small">
          <span>Source: </span>
          <a
            href={book.sourceUrl}
            target="_blank"
            rel="noreferrer noopener"
            title={book.sourceUrl}
          >
            {book.sourceUrl}
          </a>
        </div>
      ) : null}

      {narrationActive && narration.error ? (
        <div className="text-reader-narration-error" role="alert">
          {narration.error}
        </div>
      ) : null}

      <div className="reader-body text-reader-body" data-contents={contentsOpen ? 'open' : 'closed'}>
        {contentsOpen ? (
          <aside
            className="reader-contents-pane text-reader-contents"
            ref={contentsRef}
            tabIndex={-1}
            aria-label="Contents"
          >
            <div className="reader-contents-head">
              <h2>Contents</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close contents"
                onClick={() => setContentsOpen(false)}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
            <ContentsStudyHeader
              countLabel={`${tocItems.length} entries`}
              documentId={book.id}
              contentHash={book.contentHash}
              chapters={chapters}
              figures={figures}
              tocItems={tocItems}
              currentChapter={activeChapter}
            />
            <ContentsToc
              tocItems={tocItems}
              activeTocId={activeTocId}
              onNavigate={(entry) =>
                openTarget(entry.targetChapterId, entry.targetParagraphId)
              }
            />
            {bookDetails.bookmarks.length > 0 ? (
              <div className="reader-panel-section">
                <h3>Bookmarks</h3>
                {bookDetails.bookmarks.map((bookmark) => (
                  <div
                    key={bookmark.id}
                    style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                  >
                    <button
                      type="button"
                      className="toc-link"
                      onClick={() =>
                        openTarget(bookmark.chapterId, bookmark.paragraphId)
                      }
                    >
                      {bookmark.label}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove bookmark ${bookmark.label}`}
                      onClick={() => void removeBookmark(bookmark.id)}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            {bookDetails.highlights.length > 0 ? (
              <div className="reader-panel-section">
                <h3>Highlights</h3>
                <div className="context-annotation-list">
                  {bookDetails.highlights.map((highlight) => (
                    <button
                      key={highlight.id}
                      type="button"
                      className="context-annotation-item"
                      onClick={() =>
                        openTarget(highlight.chapterId, highlight.paragraphId)
                      }
                    >
                      <span
                        className="annotation-swatch"
                        style={{ background: SWATCH_VAR[highlight.color] }}
                        aria-hidden="true"
                      />
                      <span className="annotation-snippet">
                        {highlight.text}
                        {highlight.note ? (
                          <>
                            <br />
                            <em>Note: {highlight.note}</em>
                          </>
                        ) : null}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="reader-panel-section">
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                onClick={() => setExportOpen(true)}
              >
                <Icon name="upload" size={14} />
                Export annotations
              </button>
            </div>
          </aside>
        ) : null}

        <div
          className="reader-main-scroll text-reader-scroll"
          ref={scrollRef}
          tabIndex={-1}
          onScroll={onScroll}
          onMouseUp={captureSelection}
        >
          <article
            className="reader-sheet text-reader-sheet"
            style={sheetStyle}
            data-narration-highlight={
              showNarrationHighlight ? 'true' : 'false'
            }
          >
            {book.format === 'image' && book.coverDataUrl ? (
              <figure className="text-reader-image">
                <img
                  src={book.coverDataUrl}
                  alt={`Original image: ${book.title}`}
                />
              </figure>
            ) : null}
            {ocrEmpty ? (
              <p className="text-reader-empty-ocr" role="status">
                No text was recognized in this image. The original image is kept
                in your library.
              </p>
            ) : null}
            {chapters.map((chapter) => {
              const entries = buildChapterEntries(chapter, figures);
              const firstParagraph = chapter.paragraphs[0];
              const firstIsChapterHeading =
                firstParagraph?.kind === 'heading' &&
                firstParagraph.text.trim().toLowerCase() ===
                  chapter.title.trim().toLowerCase();
              const showManualHeading = !firstIsChapterHeading;
              return (
                <section
                  key={chapter.id}
                  className="text-reader-chapter"
                  data-chapter-id={chapter.id}
                  aria-label={chapter.title}
                >
                  {showManualHeading ? (
                    <h2 className="reader-chapter-heading text-reader-chapter-heading">
                      {chapter.title}
                      <button
                        type="button"
                        className="reader-heading-listen"
                        aria-label={`Read from ${chapter.title}`}
                        title="Read from here"
                        onClick={() =>
                          void startListening(book.id, chapter.id, {
                            paragraphId: chapter.paragraphs[0]?.id ?? null,
                            characterOffset: 0,
                          })
                        }
                      >
                        <Icon name="headphones" size={14} />
                      </button>
                    </h2>
                  ) : null}
                  {entries.map((entry) => {
                    if (entry.type === 'figure') {
                      const showCaption =
                        entry.figure.caption.length > 0 &&
                        !chapter.paragraphs.some(
                          (paragraph) => paragraph.text === entry.figure.caption,
                        );
                      return (
                        <figure
                          className="reader-figure"
                          key={`${chapter.id}-${entry.figure.id}`}
                        >
                          <img
                            src={entry.figure.dataUrl}
                            alt={entry.figure.caption || `Figure from ${book.title}`}
                            loading="lazy"
                          />
                          {showCaption ? (
                            <figcaption>{entry.figure.caption}</figcaption>
                          ) : null}
                        </figure>
                      );
                    }
                    const paragraph = entry.paragraph;
                    const paragraphHighlights =
                      bookDetails.highlights.length > 0
                        ? bookDetails.highlights.filter(
                            (highlight) => highlight.paragraphId === paragraph.id,
                          )
                        : EMPTY_HIGHLIGHTS;
                    const activeRanges: NarrationRange[] =
                      showNarrationHighlight &&
                      narrationActive &&
                      narration.chapterId
                        ? narration.activeRanges.filter(
                            (range) => range.paragraphId === paragraph.id,
                          )
                        : [];
                    const activeWordRange =
                      showNarrationHighlight &&
                      narrationActive &&
                      narration.activeWordRange?.paragraphId === paragraph.id
                        ? narration.activeWordRange
                        : null;
                    const flash =
                      sourceFlash?.paragraphId === paragraph.id
                        ? { start: sourceFlash.start, end: sourceFlash.end }
                        : null;
                    return (
                      <ReaderParagraph
                        key={paragraph.id}
                        paragraph={paragraph}
                        highlights={paragraphHighlights}
                        activeRanges={activeRanges}
                        activeWordRange={activeWordRange}
                        searchHighlight={flash}
                        onHighlightClick={openHighlightMenu}
                        chapterHeading={
                          firstIsChapterHeading &&
                          paragraph.id === firstParagraph?.id
                        }
                        onReadFromHere={(target) => {
                          void startListening(
                            book.id,
                            target.chapterId || chapter.id,
                            { paragraphId: target.id, characterOffset: 0 },
                          );
                        }}
                      />
                    );
                  })}
                </section>
              );
            })}
          </article>
        </div>
      </div>

      {selectionMenu ? (
        <div
          className="selection-menu"
          role="dialog"
          aria-label="Highlight selection"
          style={{ left: selectionMenu.left, top: selectionMenu.top }}
        >
          <div className="menu-excerpt">
            “{selectionMenu.text.length > 140
              ? `${selectionMenu.text.slice(0, 140)}…`
              : selectionMenu.text}”
          </div>
          <div
            className="color-swatches"
            role="group"
            aria-label="Highlight color"
          >
            {HIGHLIGHT_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className="color-swatch"
                aria-label={`Highlighter ${color}`}
                aria-pressed={highlightColor === color}
                onClick={() => setHighlightColor(color)}
              >
                <span style={{ background: SWATCH_VAR[color] }} />
              </button>
            ))}
          </div>
          <textarea
            id="text-reader-selection-note"
            name="selection-note"
            className="selection-note-input"
            rows={2}
            placeholder="Add a note (optional)"
            aria-label="Note for highlight"
            value={selectionNote}
            onChange={(event) => setSelectionNote(event.target.value)}
          />
          <div className="menu-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={readFromSelection}
            >
              <Icon name="headphones" size={16} />
              Read from here
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setSelectionMenu(null);
                window.getSelection()?.removeAllRanges();
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void saveSelectionHighlight()}
            >
              <Icon name="highlighter" size={16} />
              Save highlight
            </button>
          </div>
        </div>
      ) : null}

      {highlightMenu && currentHighlight ? (
        <div
          className="highlight-menu"
          role="dialog"
          aria-label="Edit highlight"
          style={{ left: highlightMenu.left, top: highlightMenu.top }}
        >
          <div className="menu-excerpt">
            “{currentHighlight.text.length > 140
              ? `${currentHighlight.text.slice(0, 140)}…`
              : currentHighlight.text}”
          </div>
          <div
            className="color-swatches"
            role="group"
            aria-label="Highlight color"
          >
            {HIGHLIGHT_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className="color-swatch"
                aria-label={`Highlighter ${color}`}
                aria-pressed={highlightColor === color}
                onClick={() => setHighlightColor(color)}
              >
                <span style={{ background: SWATCH_VAR[color] }} />
              </button>
            ))}
          </div>
          <textarea
            id="text-reader-highlight-note"
            name="highlight-note"
            className="selection-note-input"
            rows={2}
            placeholder="Add a note (optional)"
            aria-label="Note for highlight"
            value={highlightNote}
            onChange={(event) => setHighlightNote(event.target.value)}
          />
          <div className="menu-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                const target = currentHighlight;
                setHighlightMenu(null);
                setSendToNoteHighlight(target);
              }}
            >
              <Icon name="note" size={16} />
              Send to note
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void deleteCurrentHighlight()}
            >
              <Icon name="trash" size={16} />
              Delete
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void saveHighlightEdit()}
            >
              Save note
            </button>
          </div>
        </div>
      ) : null}

      <AnnotationExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        initialBookId={book.id}
      />
      <Modal
        open={linkedNotesOpen}
        onClose={() => setLinkedNotesOpen(false)}
        title="Linked notes"
      >
        <LinkedNotesPanel
          documentId={book.id}
          chapterId={activeChapter?.id ?? activeChapterId}
          paragraphId={currentParagraphId}
        />
      </Modal>
      <SendToNoteDialog
        open={sendToNoteHighlight !== null}
        sourceTitle={book.title}
        documentId={book.id}
        highlight={sendToNoteHighlight}
        onClose={() => setSendToNoteHighlight(null)}
        onSent={(noteId) => {
          setSendToNoteHighlight(null);
          toast('Sent to note', { tone: 'success' });
          navigate(`/note/${noteId}`);
        }}
      />
    </div>
  );
}

export default TextDocumentReader;
