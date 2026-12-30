import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import {
  HIGHLIGHT_COLORS,
  type Document,
  type Figure,
  type Highlight,
  type HighlightColor,
  type StoredChapter,
  type TocEntry,
} from '../types';
import { useAppStore, type DocumentHydrationState } from '../state/store';
import { useMediaQuery } from '../lib/useMediaQuery';
import { EMPTY_SEARCH_RESULT, searchParagraphs } from '../lib/bookSearch';
import {
  buildChapterEntries,
  computeLinesPerPage,
  pageContainsParagraph,
  paginateEntries,
  type ReaderEntry,
} from '../lib/readerLayout';
import { pdfjsLib } from '../lib/pdf';
import { getDocument, positionId } from '../lib/storage';
import { isTauriRuntime, loadStoredPdf } from '../lib/platform';
import { ReaderParagraph } from '../components/ReaderParagraph';
import { TextDocumentReader } from '../components/TextDocumentReader';
import { ReaderSettingsControls } from '../components/ReaderSettingsControls';
import { TextFilterControls } from '../components/TextFilterControls';
import { AnnotationExportDialog } from '../components/AnnotationExportDialog';
import { SendToNoteDialog } from '../components/SendToNoteDialog';
import { LinkedNotesPanel } from '../components/LinkedNotesPanel';
import { StudyLauncher } from '../components/StudyLauncher';
import { ContentsToc } from '../components/ContentsToc';
import { ContentsStudyHeader } from '../components/ContentsStudyHeader';
import { Icon } from '../components/Icons';
import { ActionMenu, Modal, type MenuAction } from '../components/ui';
import { contentsPresentationFor } from '../lib/readerContents';
import { deriveReaderToc } from '../lib/readerToc';
import {
  clearReaderCommandHandlers,
  setReaderCommandHandlers,
} from '../lib/readerCommands';

const EMPTY_CHAPTERS: StoredChapter[] = [];
const EMPTY_FIGURES: Figure[] = [];
const EMPTY_HIGHLIGHTS: Highlight[] = [];

const SWATCH_VAR: Record<HighlightColor, string> = {
  amber: 'var(--highlight-amber)',
  rose: 'var(--highlight-rose)',
  teal: 'var(--highlight-teal)',
  violet: 'var(--highlight-violet)',
};

type PanelKind = 'appearance' | 'filter' | 'search';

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

function percentFor(
  chapters: StoredChapter[],
  chapterId: string,
  paragraphId: string,
): number {
  let seen = 0;
  let total = 0;
  for (const chapter of chapters) total += chapter.paragraphs.length;
  if (total === 0) return 0;
  for (const chapter of chapters) {
    for (const paragraph of chapter.paragraphs) {
      if (chapter.id === chapterId && paragraph.id === paragraphId) {
        return Math.round(((seen + 1) / total) * 100);
      }
      seen++;
    }
  }
  return 0;
}


function getAppStorePrevSentence(): void {
  useAppStore.getState().prevSentence();
}

function getAppStoreNextSentence(): void {
  useAppStore.getState().nextSentence();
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

function HydrationLoadingState({ title, stage }: { title: string; stage: string | null }) {
  return (
    <div className="reader-page">
      <div className="reader-loading" role="status">
        Preparing “{title}”… {stage ?? 'Downloading source file from Goosh Sync…'}
      </div>
    </div>
  );
}

function HydrationErrorState({
  book,
  state,
  onRetry,
}: {
  book: Document;
  state: DocumentHydrationState;
  onRetry: () => void;
}) {
  const error = state.error;
  if (!error) return null;
  return (
    <div className="page">
      <div className="empty-state" role="alert">
        <h2>{error.title}</h2>
        <p>{error.message}</p>
        <p className="muted small">“{book.title}” stays in your library with its saved progress and highlights.</p>
        <div className="empty-actions">
          {error.actions.includes('retry') ? (
            <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>
              <Icon name="refresh" size={16} />
              Try again
            </button>
          ) : null}
          <Link
            to="/import"
            className={error.actions.includes('retry') ? 'btn btn-tonal btn-sm' : 'btn btn-primary btn-sm'}
          >
            <Icon name="upload" size={16} />
            Import the original file
          </Link>
          <Link to="/library" className="btn btn-ghost btn-sm">
            Back to library
          </Link>
        </div>
      </div>
    </div>
  );
}

/**
 * Reader route entry: PDF documents use the paginated PDF reader; every other
 * local text/image format reflows through the shared text reader. Synced
 * metadata-only placeholders hydrate from Goosh Sync before mounting the
 * format reader so opening never stalls or shows an empty chapter list.
 */
export function ReaderPage() {
  const { documentId } = useParams<{ documentId: string }>();
  const book = useAppStore((s) =>
    s.documents.find((item) => item.id === documentId),
  );
  const hydration = useAppStore((s) =>
    documentId ? s.hydrations[documentId] : undefined,
  );
  const hydrateDocument = useAppStore((s) => s.hydrateDocument);
  const metadataOnly = Boolean(
    book && book.format !== 'markdown' && book.hasLocalPdf === false,
  );

  useEffect(() => {
    if (!documentId || !metadataOnly) return;
    if (hydration?.status === 'loading' || hydration?.status === 'error') return;
    void hydrateDocument(documentId);
  }, [documentId, metadataOnly, hydration?.status, hydrateDocument]);

  if (book && metadataOnly) {
    if (hydration?.status === 'error' && hydration.error) {
      return (
        <HydrationErrorState
          book={book}
          state={hydration}
          onRetry={() => void hydrateDocument(book.id)}
        />
      );
    }
    return (
      <HydrationLoadingState
        title={book.title}
        stage={hydration?.stage ?? null}
      />
    );
  }
  if (book && book.format !== 'pdf') {
    return <TextDocumentReader book={book} />;
  }
  return <PdfReaderPage />;
}

function PdfReaderPage() {
  const { documentId } = useParams<{ documentId: string }>();
  const [searchParams] = useSearchParams();
  const searchString = searchParams.toString();
  const navigate = useNavigate();

  const documents = useAppStore((s) => s.documents);
  const details = useAppStore((s) => s.details);
  const settings = useAppStore((s) => s.settings);
  const narration = useAppStore((s) => s.narration);
  const zenMode = useAppStore((s) => s.zenMode);
  const setZenMode = useAppStore((s) => s.setZenMode);
  const setActiveDocument = useAppStore((s) => s.setActiveDocument);
  const updateReaderSettings = useAppStore((s) => s.updateReaderSettings);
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

  const book = documents.find((b) => b.id === documentId) ?? null;
  const bookDetails = details && details.documentId === documentId ? details : null;
  const chapters = bookDetails?.chapters ?? EMPTY_CHAPTERS;
  const figures = bookDetails?.figures ?? EMPTY_FIGURES;
  const reader = settings.reader;
  const showNarrationHighlight = reader.showNarrationHighlight !== false;

  const [chapterId, setChapterId] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [pendingParagraphId, setPendingParagraphId] = useState<string | null>(null);
  const [currentParagraphId, setCurrentParagraphId] = useState<string | null>(null);
  const [chapterReady, setChapterReady] = useState(false);
  const [openPanel, setOpenPanel] = useState<PanelKind | null>(null);
  const [contentsOpen, setContentsOpen] = useState(() => reader.fixedContents);
  const [readerWidth, setReaderWidth] = useState(() =>
    typeof window === 'undefined' ? 1280 : window.innerWidth,
  );
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenuState | null>(null);
  const [highlightMenu, setHighlightMenu] = useState<HighlightMenuState | null>(null);
  const [highlightColor, setHighlightColor] = useState<HighlightColor>('amber');
  const [selectionNote, setSelectionNote] = useState('');
  const [highlightNote, setHighlightNote] = useState('');
  const [sendToNoteHighlight, setSendToNoteHighlight] = useState<Highlight | null>(
    null,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const previousSearchQueryRef = useRef('');
  const [searchActive, setSearchActive] = useState(-1);
  const [searchHighlight, setSearchHighlight] = useState<{
    paragraphId: string;
    start: number;
    end: number;
  } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [linkedNotesOpen, setLinkedNotesOpen] = useState(false);
  const [rulerY, setRulerY] = useState<number | null>(null);
  const [rulerBox, setRulerBox] = useState({ left: 0, width: 0 });
  const [originalPage, setOriginalPage] = useState(1);
  const [originalLoading, setOriginalLoading] = useState(false);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const contentsRef = useRef<HTMLElement>(null);
  const readerPageRef = useRef<HTMLDivElement>(null);
  const contentsWasOpenRef = useRef(contentsOpen);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const wheelTurnRef = useRef(0);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredRef = useRef<string | null>(null);
  const lastQueryRef = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const contentsMode = contentsPresentationFor(readerWidth, reader.showOriginal);
  const canDockContents = contentsMode === 'docked';

  const activeChapter =
    chapters.find((c) => c.id === chapterId) ?? chapters[0] ?? null;
  const activeChapterIndex = activeChapter
    ? Math.max(
        0,
        chapters.findIndex((c) => c.id === activeChapter.id),
      )
    : 0;
  const nextChapter = chapters[activeChapterIndex + 1] ?? null;

  const effectiveLayout =
    reader.layout === 'two-page' && (isNarrow || reader.showOriginal)
      ? 'single'
      : reader.layout;

  const entries = useMemo(
    () => (activeChapter ? buildChapterEntries(activeChapter, figures) : []),
    [activeChapter, figures],
  );
  const linesPerPage = computeLinesPerPage(reader);
  const pages = useMemo(
    () =>
      effectiveLayout === 'continuous'
        ? [entries]
        : paginateEntries(entries, reader, linesPerPage),
    [entries, effectiveLayout, reader, linesPerPage],
  );
  const pageCount =
    effectiveLayout === 'two-page'
      ? Math.max(1, Math.ceil(pages.length / 2))
      : Math.max(1, pages.length);
  const safePageIndex = Math.min(Math.max(0, pageIndex), pageCount - 1);

  const tocItems = useMemo<TocEntry[]>(() => {
    if (!book) return [];
    return deriveReaderToc(book.toc, chapters, book.format);
  }, [book, chapters]);

  const activeTocId = useMemo(() => {
    if (!activeChapter) return null;
    const currentId = currentParagraphId ?? activeChapter.paragraphs[0]?.id ?? '';
    const currentIdx = Math.max(
      0,
      activeChapter.paragraphs.findIndex((p) => p.id === currentId),
    );
    let best: TocEntry | null = null;
    let bestIdx = -1;
    for (const entry of tocItems) {
      if (entry.targetChapterId !== activeChapter.id) continue;
      const idx = activeChapter.paragraphs.findIndex(
        (p) => p.id === entry.targetParagraphId,
      );
      if (idx < 0 || idx > currentIdx) continue;
      if (idx >= bestIdx) {
        best = entry;
        bestIdx = idx;
      }
    }
    if (!best) {
      best =
        tocItems.find((entry) => entry.targetChapterId === activeChapter.id) ??
        null;
    }
    return best?.id ?? null;
  }, [activeChapter, tocItems, currentParagraphId]);

  const currentParagraph =
    activeChapter?.paragraphs.find((p) => p.id === currentParagraphId) ??
    activeChapter?.paragraphs[0] ??
    null;
  const allParagraphs = useMemo(
    () => chapters.flatMap((chapter) => chapter.paragraphs),
    [chapters],
  );
  const chapterTitlesById = useMemo(
    () => new Map(chapters.map((chapter) => [chapter.id, chapter.title])),
    [chapters],
  );
  const searchResult = useMemo(
    () =>
      searchQuery.trim()
        ? searchParagraphs({
            paragraphs: allParagraphs,
            query: searchQuery,
            chapterTitles: chapterTitlesById,
          })
        : EMPTY_SEARCH_RESULT,
    [allParagraphs, chapterTitlesById, searchQuery],
  );
  const groupedSearch = useMemo(() => {
    const groups: Array<{
      chapterId: string;
      chapterTitle: string;
      matches: Array<{ match: (typeof searchResult.matches)[number]; index: number }>;
    }> = [];
    searchResult.matches.forEach((match, index) => {
      const last = groups[groups.length - 1];
      if (last && last.chapterId === match.chapterId) {
        last.matches.push({ match, index });
      } else {
        groups.push({
          chapterId: match.chapterId,
          chapterTitle: match.chapterTitle,
          matches: [{ match, index }],
        });
      }
    });
    return groups;
  }, [searchResult.matches]);
  const currentHighlight = highlightMenu
    ? bookDetails?.highlights.find((h) => h.id === highlightMenu.highlightId) ??
      null
    : null;

  const isBookmarked = useMemo(() => {
    if (!activeChapter) return false;
    const paraId = currentParagraphId ?? activeChapter.paragraphs[0]?.id;
    return (
      bookDetails?.bookmarks.some(
        (bookmark) =>
          bookmark.chapterId === activeChapter.id &&
          bookmark.paragraphId === paraId,
      ) ?? false
    );
  }, [activeChapter, currentParagraphId, bookDetails?.bookmarks]);

  // Load details and activate the book.
  useEffect(() => {
    if (!documentId || !book) return;
    if (details?.documentId !== documentId || settings.activeDocumentId !== documentId) {
      void setActiveDocument(documentId);
    }
  }, [documentId, book, details?.documentId, settings.activeDocumentId, setActiveDocument]);

  // Reset local reader state when switching documents.
  useEffect(() => {
    restoredRef.current = null;
    setChapterId(null);
    setPageIndex(0);
    setPendingParagraphId(null);
    setCurrentParagraphId(null);
    setChapterReady(false);
    setOpenPanel(null);
    setContentsOpen(useAppStore.getState().settings.reader.fixedContents);
    setSelectionMenu(null);
    setHighlightMenu(null);
    setRulerY(null);
    lastQueryRef.current = null;
  }, [documentId]);

  // Leave Zen mode whenever the reader closes or switches documents.
  useEffect(
    () => () => {
      setZenMode(false);
    },
    [documentId, setZenMode],
  );

  // Track the reader container's width so Contents can dock only when the
  // reading surface still has room; narrow widths use a dedicated view.
  useEffect(() => {
    const element = readerPageRef.current;
    if (!element) return;
    const update = () => {
      const width = element.clientWidth || window.innerWidth;
      setReaderWidth((previous) => (previous === width ? previous : width));
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [documentId, chapterReady]);

  // Keep the on-demand Contents state in sync with the pinned preference.
  useEffect(() => {
    setContentsOpen(reader.fixedContents);
  }, [reader.fixedContents]);

  // Focus the Contents view when it opens, and return focus on close.
  useEffect(() => {
    const wasOpen = contentsWasOpenRef.current;
    contentsWasOpenRef.current = contentsOpen;
    if (contentsOpen && !wasOpen) {
      const raf = requestAnimationFrame(() => contentsRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [contentsOpen]);

  // Restore saved position (or deep-link query) once details are available.
  useEffect(() => {
    if (!documentId || !bookDetails || bookDetails.documentId !== documentId) return;
    if (restoredRef.current === documentId) return;
    if (bookDetails.chapters.length === 0) return;
    restoredRef.current = documentId;
    const qChapter = searchParams.get('chapter');
    const qParagraph = searchParams.get('paragraph');
    const position = bookDetails.readingPosition;
    const chosenChapter =
      (qChapter && bookDetails.chapters.find((c) => c.id === qChapter)) ||
      (position && bookDetails.chapters.find((c) => c.id === position.chapterId)) ||
      bookDetails.chapters[0];
    const hasQueryChapter = Boolean(
      qChapter && bookDetails.chapters.some((c) => c.id === qChapter),
    );
    const chosenParagraph = qParagraph &&
      chosenChapter.paragraphs.some((p) => p.id === qParagraph)
      ? qParagraph
      : !hasQueryChapter &&
          position &&
          position.chapterId === chosenChapter.id &&
          chosenChapter.paragraphs.some((p) => p.id === position.paragraphId)
        ? position.paragraphId
        : chosenChapter.paragraphs[0]?.id ?? null;
    const initialPage =
      !hasQueryChapter &&
      position &&
      position.chapterId === chosenChapter.id
        ? Math.max(0, position.pageIndex)
        : 0;
    setChapterId(chosenChapter.id);
    setPageIndex(initialPage);
    setPendingParagraphId(chosenParagraph);
    setCurrentParagraphId(chosenParagraph);
    setOriginalPage(chosenChapter.startPage);
    setChapterReady(true);
    const qStart = searchParams.get('start');
    const qEnd = searchParams.get('end');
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
        setSearchHighlight({ paragraphId: qParagraph, start, end });
      }
    }
  }, [documentId, bookDetails, searchParams]);

  const syncUrl = useCallback(
    (targetChapterId: string, paragraphId: string | null) => {
      if (!documentId) return;
      const params = new URLSearchParams();
      params.set('chapter', targetChapterId);
      if (paragraphId) params.set('paragraph', paragraphId);
      navigate(
        { pathname: `/reader/${documentId}`, search: `?${params.toString()}` },
        { replace: true },
      );
    },
    [documentId, navigate],
  );

  const applyJump = useCallback(
    (targetChapterId: string, paragraphId: string | null) => {
      const targetChapter = chapters.find((c) => c.id === targetChapterId);
      if (!targetChapter) return;
      const para =
        paragraphId &&
        targetChapter.paragraphs.some((p) => p.id === paragraphId)
          ? paragraphId
          : targetChapter.paragraphs[0]?.id ?? null;
      setChapterId(targetChapter.id);
      setPageIndex(0);
      setPendingParagraphId(para);
      setCurrentParagraphId(para);
      setOriginalPage(targetChapter.startPage);
      setOpenPanel(null);
      setSelectionMenu(null);
      setHighlightMenu(null);
      syncUrl(targetChapter.id, para);
    },
    [chapters, syncUrl],
  );

  const goToChapter = useCallback(
    (delta: number) => {
      if (!activeChapter) return;
      const index = chapters.findIndex((c) => c.id === activeChapter.id);
      const next = chapters[index + delta];
      if (!next) return;
      applyJump(next.id, next.paragraphs[0]?.id ?? null);
    },
    [activeChapter, applyJump, chapters],
  );

  // Follow external deep-link changes (for example Right panel contents).
  // Only a changed URL search string triggers a jump; internal navigation
  // (page/chapter state changes) never re-applies a stale query parameter.
  useEffect(() => {
    if (!bookDetails || !chapterReady || !activeChapter) return;
    if (lastQueryRef.current === null) {
      lastQueryRef.current = searchString;
      return;
    }
    if (lastQueryRef.current === searchString) return;
    lastQueryRef.current = searchString;
    const qChapter = searchParams.get('chapter');
    const qParagraph = searchParams.get('paragraph');
    if (!qChapter) return;
    if (!bookDetails.chapters.some((c) => c.id === qChapter)) return;
    if (
      qChapter === activeChapter.id &&
      (!qParagraph ||
        qParagraph === currentParagraphId ||
        qParagraph === pendingParagraphId)
    ) {
      return;
    }
    applyJump(qChapter, qParagraph);
    const qStartRaw = searchParams.get('start');
    const qEndRaw = searchParams.get('end');
    const qStart = qStartRaw === null ? NaN : Number(qStartRaw);
    const qEnd = qEndRaw === null ? NaN : Number(qEndRaw);
    if (
      qParagraph &&
      Number.isFinite(qStart) &&
      Number.isFinite(qEnd) &&
      qStart >= 0 &&
      qEnd > qStart
    ) {
      setSearchHighlight({ paragraphId: qParagraph, start: qStart, end: qEnd });
    } else {
      setSearchHighlight(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchString, chapterReady, bookDetails]);

  useEffect(() => {
    if (pageIndex > pageCount - 1) setPageIndex(pageCount - 1);
  }, [pageIndex, pageCount]);

  const scrollToParagraph = useCallback(
    (id: string) => {
      const container = scrollRef.current;
      if (!container) return;
      const escaped =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(id)
          : id.replace(/"/g, '\\"');
      const element = container.querySelector<HTMLElement>(
        `[data-para-id="${escaped}"]`,
      );
      if (element) {
        element.scrollIntoView({
          block: 'start',
          behavior: prefersReduced ? 'auto' : 'smooth',
        });
        setCurrentParagraphId(id);
      }
      setPendingParagraphId(null);
    },
    [prefersReduced],
  );

  useEffect(() => {
    if (!pendingParagraphId || !activeChapter) return;
    if (effectiveLayout === 'continuous') {
      const raf = requestAnimationFrame(() => scrollToParagraph(pendingParagraphId));
      return () => cancelAnimationFrame(raf);
    }
    const flatIndex = pages.findIndex((page) =>
      pageContainsParagraph(page, pendingParagraphId),
    );
    if (flatIndex >= 0) {
      const targetPage =
        effectiveLayout === 'two-page' ? Math.floor(flatIndex / 2) : flatIndex;
      if (targetPage !== safePageIndex) {
        setPageIndex(targetPage);
        return;
      }
    }
    const raf = requestAnimationFrame(() => scrollToParagraph(pendingParagraphId));
    return () => cancelAnimationFrame(raf);
  }, [
    pendingParagraphId,
    effectiveLayout,
    pages,
    safePageIndex,
    activeChapter,
    scrollToParagraph,
  ]);

  const goToPage = useCallback(
    (nextIndex: number) => {
      if (nextIndex < 0 || nextIndex >= pageCount) return;
      setPageIndex(nextIndex);
      setPendingParagraphId(null);
      const pageEntries =
        effectiveLayout === 'two-page'
          ? [
              ...(pages[nextIndex * 2] ?? []),
              ...(pages[nextIndex * 2 + 1] ?? []),
            ]
          : pages[nextIndex] ?? [];
      const firstParagraph = pageEntries.find(
        (entry) => entry.type === 'paragraph',
      );
      if (firstParagraph && firstParagraph.type === 'paragraph') {
        setCurrentParagraphId(firstParagraph.paragraph.id);
      }
    },
    [effectiveLayout, pageCount, pages],
  );

  const canPrevPage = effectiveLayout !== 'continuous' && safePageIndex > 0;
  const canNextPage =
    effectiveLayout !== 'continuous' && safePageIndex < pageCount - 1;
  const canPrev = canPrevPage || activeChapterIndex > 0;
  const canNext =
    canNextPage || activeChapterIndex < chapters.length - 1;

  const goPrev = useCallback(() => {
    if (canPrevPage) goToPage(safePageIndex - 1);
    else if (activeChapterIndex > 0) goToChapter(-1);
  }, [canPrevPage, goToPage, safePageIndex, activeChapterIndex, goToChapter]);

  const goNext = useCallback(() => {
    if (canNextPage) goToPage(safePageIndex + 1);
    else if (activeChapterIndex < chapters.length - 1) goToChapter(1);
  }, [
    canNextPage,
    goToPage,
    safePageIndex,
    activeChapterIndex,
    chapters.length,
    goToChapter,
  ]);

  // Persist reading position (debounced).
  useEffect(() => {
    if (!book || !chapterReady || !activeChapter) return;
    if (restoredRef.current !== documentId) return;
    const paraId = currentParagraphId ?? activeChapter.paragraphs[0]?.id ?? '';
    if (!paraId) return;
    const lastChapter = chapters[chapters.length - 1];
    const lastParagraph = lastChapter?.paragraphs[lastChapter.paragraphs.length - 1];
    const atEnd =
      effectiveLayout === 'continuous'
        ? activeChapter.id === lastChapter?.id && paraId === lastParagraph?.id
        : activeChapter.id === lastChapter?.id && safePageIndex === pageCount - 1;
    const wasFinished = bookDetails?.readingPosition?.finished === true;
    const finished = atEnd || wasFinished;
    const percent = finished ? 100 : percentFor(chapters, activeChapter.id, paraId);
    const pageToStore = safePageIndex;
    const timer = setTimeout(() => {
      void saveReadingPosition({
        id: positionId(book.id, 'reading'),
        documentId: book.id,
        kind: 'reading',
        chapterId: activeChapter.id,
        paragraphId: paraId,
        pageIndex: pageToStore,
        percent,
        finished,
        updatedAt: Date.now(),
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [
    documentId,
    book,
    bookDetails?.readingPosition?.finished,
    chapterReady,
    activeChapter,
    currentParagraphId,
    safePageIndex,
    pageCount,
    effectiveLayout,
    chapters,
    saveReadingPosition,
  ]);

  // Auto-follow active narration sentence.
  useEffect(() => {
    if (
      !narration.playing ||
      !narration.started ||
      narration.documentId !== documentId ||
      !narration.chapterId ||
      !narration.paragraphId
    ) {
      return;
    }
    if (activeChapter?.id !== narration.chapterId) {
      applyJump(narration.chapterId, narration.paragraphId);
      return;
    }
    if (effectiveLayout === 'continuous') {
      scrollToParagraph(narration.paragraphId);
    } else {
      const flatIndex = pages.findIndex((page) =>
        pageContainsParagraph(page, narration.paragraphId ?? ''),
      );
      if (flatIndex >= 0) {
        const targetPage =
          effectiveLayout === 'two-page' ? Math.floor(flatIndex / 2) : flatIndex;
        if (targetPage !== safePageIndex) goToPage(targetPage);
        setCurrentParagraphId(narration.paragraphId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    narration.playing,
    narration.started,
    narration.documentId,
    narration.chapterId,
    narration.paragraphId,
  ]);

  useEffect(() => {
    if (!searchQuery.trim() && previousSearchQueryRef.current.trim()) {
      setSearchHighlight(null);
    }
    previousSearchQueryRef.current = searchQuery;
  }, [searchQuery]);

  // Continuous scroll position tracking.
  const handleScroll = () => {
    if (effectiveLayout !== 'continuous') return;
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(() => {
      const container = scrollRef.current;
      if (!container) return;
      const threshold = container.getBoundingClientRect().top + 72;
      const nodes = container.querySelectorAll<HTMLElement>('[data-para-id]');
      let found: string | null = null;
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.bottom > threshold) {
          found = node.getAttribute('data-para-id');
          break;
        }
      }
      if (found && found !== currentParagraphId) setCurrentParagraphId(found);
    }, 180);
  };

  useEffect(
    () => () => {
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    },
    [],
  );

  // Original PDF document + page rendering.
  useEffect(() => {
    if (!book || book.format !== 'pdf') return;
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;
    setPdfDoc(null);
    setPdfError(null);
    const fail = () => {
      if (cancelled) return;
      setPdfError(
        "Couldn't render the original PDF page. The extracted text is still available.",
      );
    };
    const openDocument = async () => {
      let data: Uint8Array;
      let bytes = book.pdfBytes;
      const hasLocalBytes =
        bytes instanceof ArrayBuffer && bytes.byteLength > 0;
      if (isTauriRuntime() && !hasLocalBytes && book.hasLocalPdf !== false) {
        try {
          data = new Uint8Array(await loadStoredPdf(book.id));
        } catch {
          fail();
          return;
        }
      } else if (!hasLocalBytes && !isTauriRuntime()) {
        try {
          const full = await getDocument(book.id);
          if (full?.pdfBytes instanceof ArrayBuffer && full.pdfBytes.byteLength > 0) {
            bytes = full.pdfBytes;
          }
        } catch {
          // Fall through to the extracted-text-only state below.
        }
        if (cancelled) return;
        data =
          bytes instanceof ArrayBuffer && bytes.byteLength > 0
            ? new Uint8Array(bytes.slice(0))
            : new Uint8Array(0);
      } else if (hasLocalBytes) {
        data = new Uint8Array(bytes.slice(0));
      } else {
        data = new Uint8Array(0);
      }
      if (cancelled) return;
      loadingTask = pdfjsLib.getDocument({
        data,
        isEvalSupported: false,
        verbosity: 0,
      });
      loadingTask.promise
        .then((doc) => {
          if (cancelled) {
            void doc.destroy();
            return;
          }
          setPdfDoc(doc);
        })
        .catch(fail);
    };
    void openDocument();
    return () => {
      cancelled = true;
      void loadingTask?.destroy();
    };
  }, [book?.id]);

  useEffect(() => {
    if (!reader.showOriginal || !pdfDoc) return;
    let cancelled = false;
    let cancelRender: (() => void) | null = null;
    const pageNumber = Math.min(
      Math.max(1, originalPage),
      book?.pageCount ?? 1,
    );
    setOriginalLoading(true);
    pdfDoc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rotation = reader.orientation === 'landscape' ? 90 : 0;
        const viewport = page.getViewport({ scale: 1.4, rotation });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setOriginalLoading(false);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const task = page.render({ canvasContext: ctx, viewport });
        cancelRender = () => {
          try {
            task.cancel();
          } catch {
            // Render already finished.
          }
        };
        task.promise
          .then(() => {
            if (!cancelled) setOriginalLoading(false);
          })
          .catch((error: unknown) => {
            if (cancelled) return;
            if (error instanceof Error && error.name === 'RenderingCancelledException') {
              return;
            }
            setOriginalLoading(false);
          });
      })
      .catch(() => {
        if (!cancelled) setOriginalLoading(false);
      });
    return () => {
      cancelled = true;
      cancelRender?.();
    };
  }, [reader.showOriginal, pdfDoc, originalPage, reader.orientation, book?.pageCount]);

  // Reading ruler geometry.
  useEffect(() => {
    if (!reader.ruler || reader.showOriginal) {
      setRulerY(null);
      return;
    }
    const update = () => {
      const sheet = sheetRef.current;
      if (!sheet) return;
      const rect = sheet.getBoundingClientRect();
      const pad = isNarrow ? 20 : 40;
      const left = Math.max(0, rect.left + pad);
      const width = Math.max(
        0,
        Math.min(rect.width - pad * 2, window.innerWidth - left - 8),
      );
      setRulerBox({ left, width });
      setRulerY((previous) => previous ?? Math.round(window.innerHeight / 2));
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [
    reader.ruler,
    reader.showOriginal,
    activeChapter?.id,
    safePageIndex,
    effectiveLayout,
    reader.theme,
    isNarrow,
  ]);

  const closePanel = () => {
    setOpenPanel(null);
    requestAnimationFrame(() => lastTriggerRef.current?.focus());
  };

  const closeContents = useCallback(
    (restoreFocus = true) => {
      setContentsOpen(false);
      if (useAppStore.getState().settings.reader.fixedContents) {
        void updateReaderSettings({ fixedContents: false });
      }
      if (restoreFocus) {
        requestAnimationFrame(() => lastTriggerRef.current?.focus());
      }
    },
    [updateReaderSettings],
  );

  const toggleContents = useCallback(
    (trigger?: HTMLButtonElement | null) => {
      if (trigger) lastTriggerRef.current = trigger;
      setSelectionMenu(null);
      setHighlightMenu(null);
      if (contentsOpen) {
        closeContents();
      } else {
        setOpenPanel(null);
        setContentsOpen(true);
      }
    },
    [closeContents, contentsOpen],
  );

  const enterZen = useCallback(() => {
    setOpenPanel(null);
    setContentsOpen(false);
    setSelectionMenu(null);
    setHighlightMenu(null);
    setZenMode(true);
  }, [setZenMode]);

  const exitZen = useCallback(() => {
    setZenMode(false);
    if (useAppStore.getState().settings.reader.fixedContents) {
      setContentsOpen(true);
    }
    requestAnimationFrame(() => lastTriggerRef.current?.focus());
  }, [setZenMode]);

  const toggleZenMode = useCallback(() => {
    if (useAppStore.getState().zenMode) exitZen();
    else enterZen();
  }, [enterZen, exitZen]);

  useEffect(() => {
    if (!openPanel) return;
    const raf = requestAnimationFrame(() => panelRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [openPanel]);

  const togglePanel = (
    kind: PanelKind,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => {
    lastTriggerRef.current = event.currentTarget;
    if (openPanel === kind) {
      setOpenPanel(null);
    } else {
      setOpenPanel(kind);
      setSelectionMenu(null);
      setHighlightMenu(null);
    }
  };

  const openContentsTarget = useCallback(
    (chapterId: string, paragraphId: string) => {
      applyJump(chapterId, paragraphId);
      if (!canDockContents) closeContents();
    },
    [applyJump, canDockContents, closeContents],
  );

  // Selection menu + highlight menu outside click / escape.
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

  const captureSelection = () => {
    if (highlightMenu || !activeChapter) return;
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
    const paraId = startEl.getAttribute('data-para-id');
    if (!paraId) return;
    let paragraph = activeChapter.paragraphs.find((p) => p.id === paraId);
    let chapterOfPara = activeChapter;
    if (!paragraph) {
      for (const chapter of chapters) {
        const candidate = chapter.paragraphs.find((p) => p.id === paraId);
        if (candidate) {
          paragraph = candidate;
          chapterOfPara = chapter;
          break;
        }
      }
    }
    if (!paragraph) return;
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
      paraId,
      chapterId: chapterOfPara.id,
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
      const highlight = currentDetails?.highlights.find((h) => h.id === id);
      if (!highlight) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const menuWidth = 328;
      const left = Math.max(
        8,
        Math.min(rect.left, window.innerWidth - menuWidth - 8),
      );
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
    if (!book || !selectionMenu) return;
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
    if (!book || !selectionMenu) return;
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
    if (!book || !activeChapter) return;
    const paraId = currentParagraphId ?? activeChapter.paragraphs[0]?.id;
    if (!paraId) return;
    const existing = bookDetails?.bookmarks.find(
      (bookmark) =>
        bookmark.chapterId === activeChapter.id &&
        bookmark.paragraphId === paraId,
    );
    if (existing) {
      await removeBookmark(existing.id);
      toast('Bookmark removed');
      return;
    }
    const paragraph = activeChapter.paragraphs.find((p) => p.id === paraId);
    const label = paragraph
      ? paragraph.text.length > 64
        ? `${paragraph.text.slice(0, 64).trim()}…`
        : paragraph.text.trim()
      : activeChapter.title;
    await addBookmark({
      documentId: book.id,
      chapterId: activeChapter.id,
      paragraphId: paraId,
      label: label || activeChapter.title,
      chapterTitle: activeChapter.title,
    });
  };

  const listenToChapter = () => {
    if (!book || !activeChapter) return;
    if (
      narration.documentId === book.id &&
      narration.playing &&
      narration.chapterId === activeChapter.id
    ) {
      void togglePlay();
    } else {
      void startListening(book.id, activeChapter.id);
    }
  };

  const jumpToSearchMatch = useCallback(
    (index: number) => {
      const match = searchResult.matches[index];
      if (!match) return;
      setSearchActive(index);
      setSearchHighlight({
        paragraphId: match.paragraphId,
        start: match.startOffset,
        end: match.endOffset,
      });
      setOpenPanel(null);
      applyJump(match.chapterId, match.paragraphId);
    },
    [applyJump, searchResult.matches],
  );

  const stepSearchMatch = (delta: number) => {
    const total = searchResult.matches.length;
    if (total === 0) return;
    const next =
      searchActive < 0
        ? delta > 0
          ? 0
          : total - 1
        : (searchActive + delta + total) % total;
    jumpToSearchMatch(next);
  };

  const togglePanelKind = useCallback((kind: PanelKind) => {
    setOpenPanel((current) => (current === kind ? null : kind));
    setSelectionMenu(null);
    setHighlightMenu(null);
  }, []);

  const toggleZenShortcut = useCallback(() => {
    toggleZenMode();
  }, [toggleZenMode]);

  // Register reader commands for the command palette.
  useEffect(() => {
    const handlers = {
      openContents: () => toggleContents(),
      openSearch: () => togglePanelKind('search'),
      openAppearance: () => togglePanelKind('appearance'),
      openTextFilter: () => togglePanelKind('filter'),
      togglePlay: () => void togglePlay(),
      toggleZenMode,
      openBookmarks: () => {
        setOpenPanel(null);
        setContentsOpen(true);
      },
      openNotes: () => {
        setOpenPanel(null);
        setContentsOpen(true);
      },
      openExport: () => setExportOpen(true),
      nextPage: () => goNext(),
      previousPage: () => goPrev(),
      toggleOriginalPage: () =>
        void updateReaderSettings({ showOriginal: !reader.showOriginal }),
      addBookmark: () => void toggleBookmark(),
    };
    setReaderCommandHandlers(handlers);
    return () => clearReaderCommandHandlers(handlers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    toggleContents,
    togglePanelKind,
    togglePlay,
    toggleZenMode,
    goNext,
    goPrev,
    updateReaderSettings,
    reader.showOriginal,
    toggleBookmark,
  ]);

  // Keyboard navigation and reader shortcuts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        if (zenMode) {
          event.preventDefault();
          exitZen();
          return;
        }
        if (selectionMenu || highlightMenu) {
          event.preventDefault();
          setSelectionMenu(null);
          setHighlightMenu(null);
          return;
        }
        if (openPanel) {
          event.preventDefault();
          setOpenPanel(null);
          requestAnimationFrame(() => lastTriggerRef.current?.focus());
          return;
        }
        if (contentsOpen) {
          event.preventDefault();
          closeContents();
          return;
        }
        return;
      }
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          'input, textarea, select, button, a, [contenteditable="true"], [role="slider"], [role="switch"], .reader-panel, .selection-menu, .highlight-menu',
        )
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!chapterReady || !activeChapter) return;
      if (event.key === ' ' || event.code === 'Space') {
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) return;
        event.preventDefault();
        void togglePlay();
        return;
      }
      const key = event.key;
      const lower = key.toLowerCase();
      if (lower === 't') {
        event.preventDefault();
        toggleContents();
      } else if (lower === 'a') {
        event.preventDefault();
        togglePanelKind('appearance');
      } else if (key === '/' && !event.shiftKey) {
        event.preventDefault();
        togglePanelKind('search');
      } else if (lower === 'f') {
        event.preventDefault();
        toggleZenShortcut();
      } else if (lower === 'j') {
        event.preventDefault();
        getAppStorePrevSentence();
      } else if (lower === 'k') {
        event.preventDefault();
        getAppStoreNextSentence();
      } else if (key === '+' || key === '=') {
        event.preventDefault();
        void updateReaderSettings({
          fontSize: Math.min(34, reader.fontSize + 1),
        });
      } else if (key === '-') {
        event.preventDefault();
        void updateReaderSettings({
          fontSize: Math.max(14, reader.fontSize - 1),
        });
      } else if (key === 'ArrowLeft') {
        event.preventDefault();
        goPrev();
      } else if (key === 'ArrowRight') {
        event.preventDefault();
        goNext();
      } else if (key === 'PageUp') {
        event.preventDefault();
        if (effectiveLayout === 'continuous') {
          const container = scrollRef.current;
          container?.scrollBy({
            top: -Math.round((container.clientHeight || 600) * 0.85),
            behavior: prefersReduced ? 'auto' : 'smooth',
          });
        } else {
          goPrev();
        }
      } else if (key === 'PageDown') {
        event.preventDefault();
        if (effectiveLayout === 'continuous') {
          const container = scrollRef.current;
          container?.scrollBy({
            top: Math.round((container.clientHeight || 600) * 0.85),
            behavior: prefersReduced ? 'auto' : 'smooth',
          });
        } else {
          goNext();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!reader.ruler || reader.showOriginal) return;
    const sheet = sheetRef.current;
    if (!sheet) return;
    const rect = sheet.getBoundingClientRect();
    const pad = isNarrow ? 20 : 40;
    const left = Math.max(0, rect.left + pad);
    const width = Math.max(
      0,
      Math.min(rect.width - pad * 2, window.innerWidth - left - 8),
    );
    setRulerBox({ left, width });
    setRulerY(event.clientY);
  };

  // Horizontal trackpad wheel turns pages in paged layouts (and Zen mode).
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || effectiveLayout === 'continuous') return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      let direction = 0;
      if (
        Math.abs(event.deltaX) > Math.abs(event.deltaY) &&
        Math.abs(event.deltaX) >= 18
      ) {
        direction = event.deltaX > 0 ? 1 : -1;
      } else if (Math.abs(event.deltaY) >= 18) {
        const atTop = element.scrollTop <= 1;
        const atBottom =
          element.scrollTop + element.clientHeight >= element.scrollHeight - 1;
        if (event.deltaY > 0 && atBottom) direction = 1;
        else if (event.deltaY < 0 && atTop) direction = -1;
      }
      if (direction === 0) return;
      event.preventDefault();
      const now = Date.now();
      if (now - wheelTurnRef.current < 500) return;
      wheelTurnRef.current = now;
      if (direction > 0) goNext();
      else goPrev();
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [chapterReady, effectiveLayout, goNext, goPrev]);

  const handleTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (effectiveLayout === 'continuous') {
      touchStartRef.current = null;
      return;
    }
    const touch = event.touches[0];
    if (!touch) return;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = (event: ReactTouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || effectiveLayout === 'continuous') return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 56 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
    if (dx < 0) goNext();
    else goPrev();
  };

  if (!book) {
    return (
      <div className="page">
        <div className="empty-state">
          <h2>Document not found</h2>
          <p>This book isn't in your local library anymore.</p>
          <div className="empty-actions">
            <Link to="/library" className="btn btn-primary">
              Open library
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!bookDetails || !chapterReady) {
    return (
      <div className="reader-page">
        <div className="reader-loading" role="status">
          Opening your book…
        </div>
      </div>
    );
  }

  if (!activeChapter) {
    return (
      <div className="reader-page">
        <div className="reader-loading">This book has no readable chapters.</div>
      </div>
    );
  }

  const hasChapterHeadingParagraph =
    activeChapter.paragraphs[0]?.kind === 'heading';

  const renderEntry = (entry: ReaderEntry, prefix: string) => {
    if (entry.type === 'figure') {
      const showCaption =
        entry.figure.caption.length > 0 &&
        !activeChapter.paragraphs.some((p) => p.text === entry.figure.caption);
      return (
        <figure className="reader-figure" key={`${prefix}-${entry.figure.id}`}>
          <img
            src={entry.figure.dataUrl}
            alt={
              entry.figure.caption ||
              `Figure from page ${entry.figure.sourcePage}`
            }
            loading="lazy"
          />
          {showCaption ? <figcaption>{entry.figure.caption}</figcaption> : null}
        </figure>
      );
    }
    const paragraph = entry.paragraph;
    const paragraphHighlights =
      bookDetails.highlights.length > 0
        ? bookDetails.highlights.filter((h) => h.paragraphId === paragraph.id)
        : EMPTY_HIGHLIGHTS;
    const narrationActive =
      narration.started &&
      narration.documentId === documentId &&
      narration.chapterId === activeChapter.id;
    const activeRanges =
      showNarrationHighlight && narrationActive
        ? narration.activeRanges.filter((range) => range.paragraphId === paragraph.id)
        : [];
    const activeWordRange =
      showNarrationHighlight &&
      narrationActive &&
      narration.activeWordRange?.paragraphId === paragraph.id
        ? narration.activeWordRange
        : null;
    const localSearchHighlight =
      searchHighlight?.paragraphId === paragraph.id
        ? { start: searchHighlight.start, end: searchHighlight.end }
        : null;
    return (
      <ReaderParagraph
        key={paragraph.id}
        paragraph={paragraph}
        highlights={paragraphHighlights}
        activeRanges={activeRanges}
        activeWordRange={activeWordRange}
        searchHighlight={localSearchHighlight}
        onHighlightClick={openHighlightMenu}
        chapterHeading={
          hasChapterHeadingParagraph &&
          paragraph.id === activeChapter.paragraphs[0]?.id
        }
        onReadFromHere={
          book
            ? (target) => {
                void startListening(
                  book.id,
                  target.chapterId || activeChapter.id,
                  { paragraphId: target.id, characterOffset: 0 },
                );
              }
            : undefined
        }
      />
    );
  };

  const readFromChapterStart = () => {
    if (!book) return;
    void startListening(book.id, activeChapter.id, {
      paragraphId: activeChapter.paragraphs[0]?.id ?? null,
      characterOffset: 0,
    });
  };

  const manualHeading = !hasChapterHeadingParagraph ? (
    <h1 className="reader-chapter-heading">
      {activeChapter.title}
      <button
        type="button"
        className="reader-heading-listen"
        aria-label={`Read from ${activeChapter.title}`}
        title="Read from here"
        onClick={readFromChapterStart}
      >
        <Icon name="headphones" size={14} />
      </button>
    </h1>
  ) : null;

  const flatStart =
    effectiveLayout === 'two-page' ? safePageIndex * 2 : safePageIndex;
  const spreadPages =
    effectiveLayout === 'two-page'
      ? [pages[flatStart] ?? [], pages[flatStart + 1] ?? []]
      : [pages[flatStart] ?? []];
  const twoColumns =
    effectiveLayout === 'two-page' && spreadPages[1].length > 0;

  const contentsBody = (
    <>
      <ContentsStudyHeader
        countLabel={`${tocItems.length} entries`}
        documentId={book?.id ?? ''}
        contentHash={book?.contentHash ?? ''}
        chapters={chapters}
        figures={figures}
        tocItems={tocItems}
        currentChapter={activeChapter}
      />
      <ContentsToc
        tocItems={tocItems}
        activeTocId={activeTocId}
        onNavigate={(entry) =>
          openContentsTarget(entry.targetChapterId, entry.targetParagraphId)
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
                  openContentsTarget(bookmark.chapterId, bookmark.paragraphId)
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
                  openContentsTarget(highlight.chapterId, highlight.paragraphId)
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
    </>
  );

  const rulerHeight = reader.fontSize * reader.lineHeight + 12;
  const sheetStyle = {
    '--reader-font-size': `${reader.fontSize}px`,
    '--reader-line-height': `${reader.lineHeight}`,
    '--reader-measure': `${reader.measure}ch`,
  } as CSSProperties;

  const readerMoreActions: MenuAction[] = [
    {
      key: 'filter',
      label: 'Text Filter',
      icon: 'filter',
      onSelect: () => togglePanelKind('filter'),
    },
    {
      key: 'zen',
      label: 'Enter Zen mode',
      icon: 'maximize',
      onSelect: enterZen,
    },
    {
      key: 'original',
      label: reader.showOriginal ? 'Hide original page' : 'Show original page',
      icon: reader.showOriginal ? 'check' : 'file-text',
      onSelect: () =>
        void updateReaderSettings({ showOriginal: !reader.showOriginal }),
    },
    {
      key: 'ruler',
      label: reader.ruler ? 'Turn off reading ruler' : 'Reading ruler',
      icon: reader.ruler ? 'check' : 'ruler',
      onSelect: () => void updateReaderSettings({ ruler: !reader.ruler }),
    },
  ];

  return (
    <div
      className="reader-page"
      ref={readerPageRef}
      data-zen={zenMode ? 'true' : 'false'}
      data-contents-mode={contentsMode}
    >
      {zenMode ? (
        <div className="reader-zen-bar">
          <span className="reader-zen-status">
            {effectiveLayout === 'continuous'
              ? `${activeChapter.title} · Section ${activeChapterIndex + 1} of ${chapters.length}`
              : `Page ${safePageIndex + 1} of ${pageCount}${effectiveLayout === 'two-page' ? ' · two-page spread' : ''}`}
          </span>
          <button
            type="button"
            className="reader-zen-exit"
            aria-label="Exit Zen mode"
            title="Exit Zen mode (Esc)"
            onClick={exitZen}
          >
            <Icon name="close" size={16} />
            <span>Exit Zen</span>
            <kbd className="keycap">Esc</kbd>
          </button>
        </div>
      ) : null}
      <header className="reader-topbar">
        <div className="reader-title-group">
          <h1 className="reader-chapter-title">{activeChapter.title}</h1>
          <p className="reader-book-sub">
            {book.title}
            <span aria-hidden="true"> · </span>
            {book.author}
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
            className="reader-tool has-tooltip"
            aria-pressed={contentsOpen}
            aria-label="Contents"
            data-tooltip="Contents (T)"
            onClick={(event) => toggleContents(event.currentTarget)}
          >
            <Icon name="list" size={18} />
            <span className="tool-label">Contents</span>
          </button>
          <button
            type="button"
            className="reader-tool has-tooltip"
            aria-pressed={openPanel === 'appearance'}
            aria-label="Appearance"
            data-tooltip="Appearance"
            onClick={(event) => togglePanel('appearance', event)}
          >
            <Icon name="type" size={18} />
            <span className="tool-label">Appearance</span>
          </button>
          <button
            type="button"
            className="reader-tool has-tooltip"
            aria-pressed={openPanel === 'search'}
            aria-label="Search in book"
            data-tooltip="Search in book"
            onClick={(event) => togglePanel('search', event)}
          >
            <Icon name="search" size={18} />
            <span className="tool-label">Search</span>
          </button>
          <button
            type="button"
            className="reader-tool has-tooltip"
            aria-haspopup="dialog"
            aria-label="Linked notes"
            data-tooltip="Linked notes from your notes"
            onClick={() => setLinkedNotesOpen(true)}
          >
            <Icon name="note" size={18} />
            <span className="tool-label">Notes</span>
          </button>
          <span className="reader-tool-divider" aria-hidden="true" />
          <button
            type="button"
            className="reader-tool has-tooltip"
            aria-pressed={isBookmarked}
            aria-label={isBookmarked ? 'Remove bookmark' : 'Bookmark this section'}
            data-tooltip={isBookmarked ? 'Remove bookmark' : 'Bookmark'}
            onClick={() => void toggleBookmark()}
          >
            <Icon name="bookmark" size={18} />
            <span className="tool-label">
              {isBookmarked ? 'Bookmarked' : 'Bookmark'}
            </span>
          </button>
          <button
            type="button"
            className="reader-tool has-tooltip"
            aria-pressed={narration.playing && narration.documentId === book.id}
            aria-label="Listen to chapter"
            data-tooltip="Listen to chapter"
            onClick={listenToChapter}
            disabled={!narration.configured}
            title={narration.configured ? undefined : narration.statusMessage}
          >
            <Icon
              name={
                narration.playing && narration.documentId === book.id
                  ? 'pause'
                  : 'headphones'
              }
              size={18}
            />
            <span className="tool-label">Listen</span>
          </button>
          <ActionMenu
            actions={readerMoreActions}
            label="More reading tools"
            tooltip="More tools"
            className="reader-tool has-tooltip"
            align="end"
          >
            <Icon name="more" size={18} />
          </ActionMenu>
          <button
            type="button"
            className="reader-tool has-tooltip"
            aria-label="Enter Zen mode"
            data-tooltip="Zen mode (F)"
            onClick={enterZen}
          >
            <Icon name="maximize" size={18} />
            <span className="tool-label">Zen</span>
          </button>
          <span className="reader-tool-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-btn has-tooltip"
            data-tooltip={effectiveLayout === 'continuous' ? 'Previous chapter' : 'Previous page'}
            aria-label={
              effectiveLayout === 'continuous' ? 'Previous chapter' : 'Previous page'
            }
            disabled={!canPrev}
            onClick={goPrev}
          >
            <Icon name="back" size={18} />
          </button>
          <button
            type="button"
            className="icon-btn has-tooltip"
            data-tooltip={effectiveLayout === 'continuous' ? 'Next chapter' : 'Next page'}
            aria-label={
              effectiveLayout === 'continuous' ? 'Next chapter' : 'Next page'
            }
            disabled={!canNext}
            onClick={goNext}
          >
            <Icon name="forward" size={18} />
          </button>
        </div>
      </header>

      <div
        className="reader-body"
        data-contents={contentsOpen ? 'open' : 'closed'}
        data-contents-mode={contentsMode}
        data-original={reader.showOriginal ? 'true' : 'false'}
        data-reader-theme={reader.theme}
      >
        {contentsOpen ? (
          <aside
            className="reader-contents-pane"
            aria-label="Contents"
            ref={contentsRef}
            tabIndex={-1}
          >
            <div className="reader-contents-head">
              <h2>Contents</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close contents"
                onClick={() => closeContents()}
              >
                <Icon name="close" />
              </button>
            </div>
            <div className="reader-docked-panel">{contentsBody}</div>
          </aside>
        ) : null}

        <div
          className="reader-main-scroll"
          ref={scrollRef}
          tabIndex={0}
          role="region"
          aria-label="Reading surface"
          onMouseUp={captureSelection}
          onKeyUp={(event: ReactKeyboardEvent<HTMLDivElement>) => {
            if (event.shiftKey || event.key.startsWith('Arrow')) captureSelection();
          }}
          onScroll={handleScroll}
          onPointerMove={handlePointerMove}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <article
            className="reader-sheet"
            ref={sheetRef}
            data-layout={effectiveLayout}
            data-reader-theme={reader.theme}
            data-narration-highlight={
              showNarrationHighlight ? 'true' : 'false'
            }
            style={sheetStyle}
          >
            <span
              className="reader-resume-ribbon"
              role="img"
              aria-label={`Resume bookmark: ${activeChapter.title}, ${Math.round(book.progressPercent)}% read`}
            />
            <div className="reader-book-line">
              <span>{book.title}</span>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <span>{book.author}</span>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <span>
                Chapter {activeChapterIndex + 1} of {chapters.length}
              </span>
            </div>

            {effectiveLayout === 'continuous' ? (
              <div className="reader-sheet-inner">
                {manualHeading}
                {entries.map((entry, index) => renderEntry(entry, `c${index}`))}
                {book && activeChapter ? (
                  <StudyLauncher
                    documentId={book.id}
                    contentHash={book.contentHash}
                    chapters={chapters}
                    figures={figures}
                    toc={tocItems}
                    chapter={activeChapter}
                  />
                ) : null}
                {nextChapter ? (
                  <div className="next-chapter-card">
                    <h3>{nextChapter.title}</h3>
                    <button
                      type="button"
                      className="btn btn-tonal btn-sm"
                      onClick={() => goToChapter(1)}
                    >
                      Next section
                      <Icon name="arrow-right" size={16} />
                    </button>
                  </div>
                ) : null}
              </div>
            ) : twoColumns ? (
              <>
                {safePageIndex === 0 ? manualHeading : null}
                <div className="reader-columns" data-columns="2">
                  <div>
                    {spreadPages[0].map((entry, index) =>
                      renderEntry(entry, `l${index}`),
                    )}
                  </div>
                  <div>
                    {spreadPages[1].map((entry, index) =>
                      renderEntry(entry, `r${index}`),
                    )}
                  </div>
                </div>
                {safePageIndex === pageCount - 1 && book && activeChapter ? (
                  <StudyLauncher
                    documentId={book.id}
                    contentHash={book.contentHash}
                    chapters={chapters}
                    figures={figures}
                    toc={tocItems}
                    chapter={activeChapter}
                  />
                ) : null}
              </>
            ) : (
              <div className="reader-sheet-inner">
                {safePageIndex === 0 ? manualHeading : null}
                {spreadPages[0].map((entry, index) =>
                  renderEntry(entry, `s${index}`),
                )}
                {spreadPages[0].length === 0 ? (
                  <p className="reader-p">
                    This chapter has no extracted paragraphs.
                  </p>
                ) : null}
                {safePageIndex === pageCount - 1 && book && activeChapter ? (
                  <StudyLauncher
                    documentId={book.id}
                    contentHash={book.contentHash}
                    chapters={chapters}
                    figures={figures}
                    toc={tocItems}
                    chapter={activeChapter}
                  />
                ) : null}
              </div>
            )}
          </article>

          {effectiveLayout !== 'continuous' ? (
            <div className="reader-page-nav">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={goPrev}
                disabled={!canPrev}
              >
                <Icon name="back" size={16} />
                {safePageIndex > 0 ? 'Previous page' : 'Previous chapter'}
              </button>
              <span className="reader-page-indicator" role="status">
                Page {safePageIndex + 1} of {pageCount}
                {effectiveLayout === 'two-page' ? ' · two-page spread' : ''}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={goNext}
                disabled={!canNext}
              >
                {safePageIndex < pageCount - 1 ? 'Next page' : 'Next chapter'}
                <Icon name="forward" size={16} />
              </button>
            </div>
          ) : null}

          <div className="reader-chapter-nav">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => goToChapter(-1)}
              disabled={activeChapterIndex <= 0}
            >
              <Icon name="back" size={16} />
              Previous chapter
            </button>
            <span className="muted small">
              Section {activeChapterIndex + 1} of {chapters.length}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => goToChapter(1)}
              disabled={activeChapterIndex >= chapters.length - 1}
            >
              Next chapter
              <Icon name="forward" size={16} />
            </button>
          </div>

          {reader.ruler && rulerY !== null && !reader.showOriginal ? (
            <div
              className="reading-ruler"
              aria-hidden="true"
              style={{
                top: Math.max(0, rulerY - rulerHeight / 2),
                left: rulerBox.left,
                width: rulerBox.width,
                height: rulerHeight,
              }}
            />
          ) : null}
        </div>

        {reader.showOriginal ? (
          <aside className="reader-original" aria-label="Original PDF page">
            <div className="original-toolbar">
              <button
                type="button"
                className="icon-btn"
                aria-label="Previous PDF page"
                disabled={originalPage <= 1}
                onClick={() => setOriginalPage((p) => Math.max(1, p - 1))}
              >
                <Icon name="back" size={18} />
              </button>
              <span>
                Original page {originalPage} of {book.pageCount}
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Next PDF page"
                disabled={originalPage >= book.pageCount}
                onClick={() =>
                  setOriginalPage((p) => Math.min(book.pageCount, p + 1))
                }
              >
                <Icon name="forward" size={18} />
              </button>
            </div>
            <div className="original-canvas-wrap">
              {pdfError ? (
                <p className="original-status">{pdfError}</p>
              ) : (
                <>
                  {!pdfDoc ? (
                    <p className="original-status">Loading original PDF…</p>
                  ) : originalLoading ? (
                    <p className="original-status">Rendering page…</p>
                  ) : null}
                  <canvas
                    ref={canvasRef}
                    role="img"
                    aria-label={`Original PDF page ${originalPage}`}
                  />
                </>
              )}
            </div>
          </aside>
        ) : null}

        {openPanel === 'appearance' ? (
          <div
            className="reader-panel"
            role="dialog"
            aria-modal="false"
            aria-label="Appearance"
            ref={panelRef}
            tabIndex={-1}
          >
            <div className="reader-panel-head">
              <h2>Appearance</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close appearance"
                onClick={closePanel}
              >
                <Icon name="close" />
              </button>
            </div>
            <ReaderSettingsControls />
          </div>
        ) : null}

        {openPanel === 'filter' ? (
          <div
            className="reader-panel"
            role="dialog"
            aria-modal="false"
            aria-label="Text Filter"
            ref={panelRef}
            tabIndex={-1}
          >
            <div className="reader-panel-head">
              <h2>Text Filter</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close Text Filter"
                onClick={closePanel}
              >
                <Icon name="close" />
              </button>
            </div>
            <TextFilterControls previewParagraph={currentParagraph} />
          </div>
        ) : null}

        {openPanel === 'search' ? (
          <div
            className="reader-panel reader-search-panel"
            role="dialog"
            aria-modal="false"
            aria-label="Search in book"
            ref={panelRef}
            tabIndex={-1}
          >
            <div className="reader-panel-head">
              <h2>Search in book</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close search"
                onClick={closePanel}
              >
                <Icon name="close" />
              </button>
            </div>
            <label className="field-label" htmlFor="in-book-search-field">
              Search in this book
              <span className="field">
                <input
                  id="in-book-search-field"
                  autoFocus
                  type="search"
                  value={searchQuery}
                  placeholder="Find a word or phrase"
                  onChange={(event) => {
                    setSearchQuery(event.target.value);
                    setSearchActive(-1);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      stepSearchMatch(event.shiftKey ? -1 : 1);
                    }
                  }}
                />
              </span>
            </label>
            {!searchQuery.trim() ? (
              <p className="muted small">
                Type a word or phrase to search the extracted text of this book.
              </p>
            ) : searchResult.matches.length === 0 ? (
              <div role="status">
                <p className="small">
                  <strong>No matches for “{searchQuery.trim()}”.</strong>
                </p>
                <p className="muted small">
                  Check the spelling or try a shorter phrase.
                </p>
              </div>
            ) : (
              <>
                <div className="search-nav-row">
                  <span className="muted small" role="status" aria-live="polite">
                    {searchActive >= 0
                      ? `${searchActive + 1} of ${searchResult.totalCount}`
                      : `${searchResult.totalCount} match${searchResult.totalCount === 1 ? '' : 'es'}`}
                  </span>
                  <div className="settings-inline">
                    <button
                      type="button"
                      className="btn btn-tonal btn-sm"
                      onClick={() => stepSearchMatch(-1)}
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      className="btn btn-tonal btn-sm"
                      onClick={() => stepSearchMatch(1)}
                    >
                      Next
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setSearchQuery('');
                        setSearchActive(-1);
                        setSearchHighlight(null);
                      }}
                    >
                      Clear
                    </button>
                  </div>
                </div>
                {searchResult.truncated ? (
                  <p className="muted small">
                    Showing the first {searchResult.matches.length} matches.
                    Narrow your search for better precision.
                  </p>
                ) : null}
                <div className="search-result-list">
                  {groupedSearch.map((group) => (
                    <div key={group.chapterId} className="search-result-group">
                      {group.chapterTitle.trim() ? (
                        <h3>{group.chapterTitle}</h3>
                      ) : null}
                      {group.matches.map(({ match, index }) => (
                        <button
                          key={`${match.paragraphId}-${match.startOffset}`}
                          type="button"
                          className={`search-result-row ${index === searchActive ? 'is-active' : ''}`}
                          aria-label={`Match ${index + 1}${match.chapterTitle.trim() ? ` in ${match.chapterTitle.trim()}` : ''}: ${match.snippet}`}
                          onClick={() => jumpToSearchMatch(index)}
                        >
                          {match.snippet}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : null}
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
            id="selection-note-input"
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
            id="highlight-note-input"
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
                if (!currentHighlight) return;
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
        initialBookId={book?.id ?? null}
      />
      {book ? (
        <Modal
          open={linkedNotesOpen}
          onClose={() => setLinkedNotesOpen(false)}
          title="Linked notes"
        >
          <LinkedNotesPanel
            documentId={book.id}
            chapterId={activeChapter?.id ?? null}
            paragraphId={currentParagraphId}
          />
        </Modal>
      ) : null}
      {book ? (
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
      ) : null}
    </div>
  );
}
