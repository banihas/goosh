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
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  HIGHLIGHT_COLORS,
  type Figure,
  type Highlight,
  type HighlightColor,
  type StoredChapter,
  type TocEntry,
} from '../types';
import { useAppStore } from '../state/store';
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
import { positionId } from '../lib/storage';
import { ReaderParagraph } from '../components/ReaderParagraph';
import { ReaderSettingsControls } from '../components/ReaderSettingsControls';
import { TextFilterControls } from '../components/TextFilterControls';
import { AnnotationExportDialog } from '../components/AnnotationExportDialog';
import { Icon } from '../components/Icons';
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

type PanelKind = 'contents' | 'appearance' | 'filter' | 'search';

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

export function ReaderPage() {
  const { bookId } = useParams<{ bookId: string }>();
  const [searchParams] = useSearchParams();
  const searchString = searchParams.toString();
  const navigate = useNavigate();

  const books = useAppStore((s) => s.books);
  const details = useAppStore((s) => s.details);
  const settings = useAppStore((s) => s.settings);
  const narration = useAppStore((s) => s.narration);
  const setActiveBook = useAppStore((s) => s.setActiveBook);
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

  const book = books.find((b) => b.id === bookId) ?? null;
  const bookDetails = details && details.bookId === bookId ? details : null;
  const chapters = bookDetails?.chapters ?? EMPTY_CHAPTERS;
  const figures = bookDetails?.figures ?? EMPTY_FIGURES;
  const reader = settings.reader;

  const [chapterId, setChapterId] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [pendingParagraphId, setPendingParagraphId] = useState<string | null>(null);
  const [currentParagraphId, setCurrentParagraphId] = useState<string | null>(null);
  const [chapterReady, setChapterReady] = useState(false);
  const [openPanel, setOpenPanel] = useState<PanelKind | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenuState | null>(null);
  const [highlightMenu, setHighlightMenu] = useState<HighlightMenuState | null>(null);
  const [highlightColor, setHighlightColor] = useState<HighlightColor>('amber');
  const [selectionNote, setSelectionNote] = useState('');
  const [highlightNote, setHighlightNote] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchActive, setSearchActive] = useState(-1);
  const [searchHighlight, setSearchHighlight] = useState<{
    paragraphId: string;
    start: number;
    end: number;
  } | null>(null);
  const [clearDesk, setClearDesk] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [rulerY, setRulerY] = useState<number | null>(null);
  const [rulerBox, setRulerBox] = useState({ left: 0, width: 0 });
  const [originalPage, setOriginalPage] = useState(1);
  const [originalLoading, setOriginalLoading] = useState(false);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredRef = useRef<string | null>(null);
  const lastQueryRef = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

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
    if (book.toc.length > 0) return book.toc;
    return chapters.map((chapter, index) => ({
      id: `fallback-${chapter.id}`,
      parentId: null,
      title: chapter.title,
      depth: 0,
      orderIndex: index,
      targetChapterId: chapter.id,
      targetParagraphId: chapter.paragraphs[0]?.id ?? '',
    }));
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
>>>>>>> 9ce49ef (Bring React web to Flutter parity: narration, sync, OCR, settings, discovery)
