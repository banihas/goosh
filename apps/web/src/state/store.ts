import { create } from 'zustand';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_READER_SETTINGS,
  DEFAULT_TEXT_FILTER,
  type AppSettings,
  type Book,
  type BookDetails,
  type Bookmark,
  type ChromeTheme,
  type Highlight,
  type ImportErrorInfo,
  type ImportProgress,
  type NarrationState,
  type NarrationUnit,
  type ReaderSettings,
  type ReadingPosition,
  type TextFilterSettings,
  type Toast,
} from '../types';
import {
  deleteBookCascade,
  deleteBookmark,
  deleteHighlight,
  getBook,
  getChapters,
  getFigures,
  getPosition,
  getSetting,
  listBookmarks,
  listBooks,
  listHighlights,
  putBook,
  putBookDetails,
  putBookmark,
  putHighlight,
  putPosition,
  restoreBookSnapshot,
  setSetting,
  positionId,
  type DeletedBookSnapshot,
} from '../lib/storage';
import { newId } from '../lib/hash';
import { extractPdfDocument, ImportError, isAbortError } from '../lib/pdfExtract';
import { normalizeTextFilter } from '../lib/textFilter';
import { buildNarrationUnits } from '../lib/narration';
import { SpeechEngine } from '../lib/speech';

export interface ImportUiState {
  active: boolean;
  fileName: string;
  stage: string;
  current: number;
  total: number;
  error: ImportErrorInfo | null;
  isSample: boolean;
}

interface AppState {
  ready: boolean;
  books: Book[];
  details: BookDetails | null;
  detailsLoading: boolean;
  settings: AppSettings;
  narration: NarrationState;
  toasts: Toast[];
  importUi: ImportUiState;
  selectedBookId: string | null;
  init: () => Promise<void>;
  applySettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  setChromeTheme: (theme: ChromeTheme) => Promise<void>;
  toggleSidebar: () => Promise<void>;
  setSidebarCollapsed: (collapsed: boolean) => Promise<void>;
  updateReaderSettings: (patch: Partial<ReaderSettings>) => Promise<void>;
  updateTextFilter: (patch: Partial<TextFilterSettings>) => Promise<void>;
  resetTextFilter: () => Promise<void>;
  refreshBooks: () => Promise<Book[]>;
  setActiveBook: (bookId: string) => Promise<void>;
  loadBookDetails: (bookId: string) => Promise<BookDetails | null>;
  importFile: (file: File, options?: { sample?: boolean }) => Promise<string | null>;
  importSample: () => Promise<string | null>;
  retryImport: () => Promise<string | null>;
  cancelImport: () => void;
  clearImportError: () => void;
  deleteBook: (bookId: string) => Promise<void>;
  undoDelete: () => Promise<void>;
  updateBookMetadata: (
    bookId: string,
    patch: Partial<Pick<Book, 'title' | 'author' | 'description' | 'tags' | 'collection'>>,
  ) => Promise<void>;
  saveReadingPosition: (position: ReadingPosition) => Promise<void>;
  saveListeningPosition: (unit: NarrationUnit) => Promise<void>;
  addBookmark: (input: {
    bookId: string;
    chapterId: string;
    paragraphId: string;
    label: string;
    chapterTitle: string;
  }) => Promise<void>;
  removeBookmark: (id: string) => Promise<void>;
  addHighlight: (input: {
    bookId: string;
    chapterId: string;
    paragraphId: string;
    start: number;
    end: number;
    text: string;
    color: Highlight['color'];
    note: string;
  }) => Promise<void>;
  updateHighlight: (highlight: Highlight) => Promise<void>;
  removeHighlight: (id: string) => Promise<void>;
  startListening: (bookId: string, chapterId?: string) => Promise<void>;
  togglePlay: () => Promise<void>;
  nextSentence: () => void;
  prevSentence: () => void;
  setRate: (rate: number) => void;
  stopListening: () => void;
  toast: (
    message: string,
    options?: { actionLabel?: string; onAction?: () => void; tone?: Toast['tone']; durationMs?: number },
  ) => void;
  dismissToast: (id: string) => void;
}

const UNCONFIGURED_NARRATION: NarrationState = {
  supported: false,
  configured: false,
  statusMessage: "Device voice isn't available in this browser.",
  bookId: null,
  bookTitle: null,
  chapterId: null,
  chapterTitle: null,
  unitIndex: 0,
  unitCount: 0,
  playing: false,
  started: false,
  rate: 1,
  activeText: '',
  activeChapterTitle: '',
};

const EMPTY_IMPORT_UI: ImportUiState = {
  active: false,
  fileName: '',
  stage: '',
  current: 0,
  total: 0,
  error: null,
  isSample: false,
};

let initStarted = false;
let currentAbort: AbortController | null = null;
let lastAttemptedFile: File | null = null;
let lastImportWasSample = false;
let engineInstance: SpeechEngine | null = null;
let lastListeningKey = '';

function mergeSettings(stored: Partial<AppSettings> | undefined): AppSettings {
  const source = stored ?? {};
  return {
    ...DEFAULT_APP_SETTINGS,
    ...source,
    reader: { ...DEFAULT_READER_SETTINGS, ...(source.reader ?? {}) },
    textFilter: normalizeTextFilter({
      ...DEFAULT_TEXT_FILTER,
      ...(source.textFilter ?? {}),
    }),
  };
}

export function computePercent(details: BookDetails, chapterId: string, paragraphId: string): number {
  const total = details.chapters.reduce((sum, c) => sum + c.paragraphs.length, 0);
  if (total <= 0) return 0;
  let seen = 0;
  for (const chapter of details.chapters) {
    for (const paragraph of chapter.paragraphs) {
      if (paragraph.id === paragraphId && chapter.id === chapterId) {
        return Math.round(((seen + 1) / total) * 100);
      }
      seen++;
    }
  }
  return 0;
}

function getEngine(): SpeechEngine {
  if (!engineInstance) {
    engineInstance = new SpeechEngine((state) => {
      useAppStore.setState({ narration: state });
      if (state.bookId && state.unitCount > 0 && state.started) {
        const unit = engineInstance?.currentUnit();
        if (unit) {
          const key = `${state.bookId}:${unit.index}`;
          if (key !== lastListeningKey) {
            lastListeningKey = key;
            void useAppStore.getState().saveListeningPosition(unit);
          }
        }
      }
    });
  }
  return engineInstance;
}

function unitsForBook(
  bookId: string,
  chapters: BookDetails['chapters'],
  settings: AppSettings,
): NarrationUnit[] {
  return buildNarrationUnits(bookId, chapters, settings.textFilter);
}

function findUnitIndex(
  units: NarrationUnit[],
  chapterId: string | null,
  paragraphId: string | null,
): number {
  if (!chapterId) return -1;
  const exact = units.findIndex(
    (u) => u.chapterId === chapterId && u.paragraphId === paragraphId,
  );
  if (exact >= 0) return exact;
  return units.findIndex((u) => u.chapterId === chapterId);
}

export const useAppStore = create<AppState>((set, get) => ({
  ready: false,
  books: [],
  details: null,
  detailsLoading: false,
  settings: DEFAULT_APP_SETTINGS,
  narration: UNCONFIGURED_NARRATION,
  toasts: [],
  importUi: EMPTY_IMPORT_UI,
  selectedBookId: null,

  async init() {
    if (initStarted) return;
    initStarted = true;
    try {
      const stored = await getSetting<Partial<AppSettings> | undefined>(
        'appSettings',
        undefined,
      );
      const settings = mergeSettings(stored);
      const books = await listBooks();
      const engine = getEngine();
      set({
        ready: true,
        settings,
        books,
        narration: engine.state(),
      });
      if (!stored) {
        await setSetting('appSettings', settings);
      }
      const activeId =
        settings.activeBookId && books.some((b) => b.id === settings.activeBookId)
          ? settings.activeBookId
          : null;
      if (activeId) {
        await get().loadBookDetails(activeId);
        const details = get().details;
        const book = books.find((b) => b.id === activeId);
        if (details && book) {
          const units = unitsForBook(book.id, details.chapters, settings);
          let startIndex = findUnitIndex(
            units,
            details.listeningPosition?.chapterId ?? null,
            details.listeningPosition?.paragraphId ?? null,
          );
          if (startIndex < 0) startIndex = 0;
          engine.load(units, book.id, book.title, startIndex);
          lastListeningKey = '';
        }
      } else if (books.length > 0) {
        set({ selectedBookId: books[0].id });
        await get().loadBookDetails(books[0].id);
      }
      if (
        books.length === 0 &&
        !settings.sampleSeeded &&
        !settings.sampleBypassed
      ) {
        await get().importSample();
      }
    } catch (error) {
      console.error('Failed to initialise Goosh', error);
      set({ ready: true });
    }
  },

  async applySettings(patch) {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    await setSetting('appSettings', next);
    return next;
  },

  async setChromeTheme(theme) {
    await get().applySettings({ chromeTheme: theme });
  },

  async toggleSidebar() {
    await get().applySettings({
      sidebarCollapsed: !get().settings.sidebarCollapsed,
    });
  },

  async setSidebarCollapsed(collapsed) {
    await get().applySettings({ sidebarCollapsed: collapsed });
  },

  async updateReaderSettings(patch) {
    await get().applySettings({
      reader: { ...get().settings.reader, ...patch },
    });
  },

  async updateTextFilter(patch) {
    const previousUnit = engineInstance?.currentUnit() ?? null;
    const wasLoadedBook = get().narration.bookId;
    const textFilter = normalizeTextFilter({ ...get().settings.textFilter, ...patch });
    const settings = await get().applySettings({ textFilter });
    if (wasLoadedBook) {
      const details = get().details;
      const book = get().books.find((b) => b.id === wasLoadedBook);
      if (details && details.bookId === wasLoadedBook && book) {
        const units = unitsForBook(book.id, details.chapters, settings);
        const idx =
          previousUnit !== null
            ? findUnitIndex(units, previousUnit.chapterId, previousUnit.paragraphId)
            : 0;
        getEngine().load(units, book.id, book.title, idx < 0 ? 0 : idx);
        lastListeningKey = '';
      }
    }
  },

  async resetTextFilter() {
    await get().updateTextFilter({ ...DEFAULT_TEXT_FILTER });
  },

  async refreshBooks() {
    const books = await listBooks();
    set({ books });
    return books;
  },

  async loadBookDetails(bookId) {
    set({ detailsLoading: true });
    try {
      const [chapters, figures, readingPosition, listeningPosition, bookmarks, highlights] =
        await Promise.all([
          getChapters(bookId),
          getFigures(bookId),
          getPosition(bookId, 'reading'),
          getPosition(bookId, 'listening'),
          listBookmarks(bookId),
          listHighlights(bookId),
        ]);
      const details: BookDetails = {
        bookId,
        chapters,
        figures,
        readingPosition,
        listeningPosition,
        bookmarks,
        highlights,
      };
      set({ details, selectedBookId: bookId, detailsLoading: false });
      return details;
    } catch (error) {
      console.error('Failed to load book details', error);
      set({ detailsLoading: false });
      return null;
    }
  },

  async setActiveBook(bookId) {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    const sameBook = get().settings.activeBookId === bookId;
    await get().applySettings({ activeBookId: bookId });
    const details = await get().loadBookDetails(bookId);
    if (!details) return;
    if (!sameBook || get().narration.bookId !== bookId) {
      const units = unitsForBook(bookId, details.chapters, get().settings);
      let startIndex = findUnitIndex(
        units,
        details.listeningPosition?.chapterId ?? null,
        details.listeningPosition?.paragraphId ?? null,
      );
      if (startIndex < 0) {
        startIndex = findUnitIndex(
          units,
          details.readingPosition?.chapterId ?? null,
          details.readingPosition?.paragraphId ?? null,
        );
      }
      getEngine().load(units, bookId, book.title, startIndex < 0 ? 0 : startIndex);
      lastListeningKey = '';
    }
  },

  async importFile(file, options = {}) {
    const isSample = Boolean(options.sample);
    lastAttemptedFile = file;
    lastImportWasSample = isSample;
    currentAbort?.abort();
    const controller = new AbortController();
    currentAbort = controller;
    set({
      importUi: {
        active: true,
        fileName: file.name,
        stage: 'Reading file',
        current: 0,
        total: 1,
        error: null,
        isSample,
      },
    });
    const onProgress = (progress: ImportProgress) => {
      if (currentAbort !== controller) return;
      set({
        importUi: {
          ...get().importUi,
          active: true,
          stage: progress.stage,
          current: progress.current,
          total: progress.total,
        },
      });
    };
    try {
      const extracted = await extractPdfDocument(file, {
        sample: isSample,
        signal: controller.signal,
        onProgress,
      });
      const existing = get().books.find(
        (b) => b.contentHash === extracted.book.contentHash,
      );
      if (existing) {
        const info: ImportErrorInfo = {
          code: 'duplicate',
          title: `${existing.title} is already in your library`,
          message:
            'This PDF is already imported. Open it from your library, or choose a different file.',
          actions: ['open', 'choose'],
          existingBookId: existing.id,
        };
        set({ importUi: { ...EMPTY_IMPORT_UI, error: info } });
        return null;
      }
      await putBookDetails(extracted.book, extracted.chapters, extracted.figures);
      if (isSample) {
        await get().applySettings({ sampleSeeded: true });
      }
      await get().refreshBooks();
      await get().setActiveBook(extracted.book.id);
      set({ importUi: EMPTY_IMPORT_UI });
      get().toast(`Imported “${extracted.book.title}”`, { tone: 'success' });
      return extracted.book.id;
    } catch (error) {
      if (isAbortError(error)) {
        set({ importUi: EMPTY_IMPORT_UI });
        return null;
      }
      let info: ImportErrorInfo;
      if (error instanceof ImportError) {
        info = error.info;
      } else {
        console.error('Import failed', error);
        info = {
          code: 'failed',
          title: "Couldn't read this PDF",
          message:
            'Something went wrong while importing this file. Try again or choose another PDF.',
          actions: ['choose', 'retry'],
        };
      }
      if (isSample) {
        await get().applySettings({ sampleSeeded: true });
      }
      set({ importUi: { ...EMPTY_IMPORT_UI, fileName: file.name, error: info } });
      return null;
    } finally {
      if (currentAbort === controller) currentAbort = null;
    }
  },

  async importSample() {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}sample.pdf`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const file = new File([blob], 'sample.pdf', { type: 'application/pdf' });
      return await get().importFile(file, { sample: true });
    } catch (error) {
      console.error('Sample PDF unavailable', error);
      set({ importUi: EMPTY_IMPORT_UI });
      get().toast('The sample PDF could not be loaded. Try importing your own PDF.', {
        tone: 'error',
      });
      return null;
    }
  },

  async retryImport() {
    if (lastAttemptedFile) {
      return get().importFile(lastAttemptedFile, { sample: lastImportWasSample });
    }
    return get().importSample();
  },

  cancelImport() {
    const ui = get().importUi;
    if (!ui.active) return;
    currentAbort?.abort();
    currentAbort = null;
    set({ importUi: EMPTY_IMPORT_UI });
    if (ui.isSample) {
      if (!get().settings.sampleSeeded) {
        void get().applySettings({ sampleBypassed: true, sampleSeeded: true });
      }
      get().toast('Sample import cancelled. You can try it anytime from Import.');
    }
  },

  clearImportError() {
    set({ importUi: { ...get().importUi, error: null } });
  },

  async deleteBook(bookId) {
    const snapshot = await deleteBookCascade(bookId);
    if (!snapshot) return;
    const books = await get().refreshBooks();
    const settings = get().settings;
    let activeBookId = settings.activeBookId;
    if (activeBookId === bookId) {
      activeBookId = books[0]?.id ?? null;
      await get().applySettings({ activeBookId });
    }
    if (activeBookId) {
      await get().loadBookDetails(activeBookId);
      const book = books.find((b) => b.id === activeBookId);
      if (book) {
        const details = get().details;
        if (details) {
          const units = unitsForBook(book.id, details.chapters, settings);
          const idx = findUnitIndex(
            units,
            details.listeningPosition?.chapterId ?? null,
            details.listeningPosition?.paragraphId ?? null,
          );
          getEngine().load(units, book.id, book.title, idx < 0 ? 0 : idx);
        }
      }
    } else {
      getEngine().clear();
      set({ details: null, selectedBookId: null });
    }
    // Keep the snapshot in module scope so undo works even if the toast is
    // re-rendered or multiple deletes happen quickly.
    lastDeletedSnapshot = snapshot;
    get().toast(`Deleted “${snapshot.book.title}”`, {
      actionLabel: 'Undo',
      onAction: () => {
        void get().undoDelete();
      },
      durationMs: 9000,
    });
  },

  async undoDelete() {
    if (!lastDeletedSnapshot) return;
    const snapshot = lastDeletedSnapshot;
    lastDeletedSnapshot = null;
    await restoreBookSnapshot(snapshot);
    await get().refreshBooks();
    await get().setActiveBook(snapshot.book.id);
    get().toast(`Restored “${snapshot.book.title}”`, { tone: 'success' });
  },

  async updateBookMetadata(bookId, patch) {
    const existing = await getBook(bookId);
    if (!existing) return;
    const updated: Book = {
      ...existing,
      ...patch,
      tags: patch.tags ? patch.tags.map((t) => t.trim()).filter(Boolean) : existing.tags,
      collection:
        patch.collection !== undefined
          ? patch.collection?.trim() ? patch.collection.trim() : null
          : existing.collection,
      updatedAt: Date.now(),
    };
    await putBook(updated);
    await get().refreshBooks();
    get().toast('Details saved', { tone: 'success' });
  },

  async saveReadingPosition(position) {
    await putPosition(position);
    const book = get().books.find((b) => b.id === position.bookId);
    if (book) {
      const details = get().details?.bookId === position.bookId ? get().details : null;
      const chapterTitle =
        details?.chapters.find((c) => c.id === position.chapterId)?.title ?? null;
      const updated: Book = {
        ...book,
        progressPercent: position.percent,
        progressChapterTitle: chapterTitle,
        lastOpenedAt: Date.now(),
      };
      await putBook(updated);
      const currentDetails = get().details;
      set({
        books: get().books.map((b) => (b.id === book.id ? updated : b)),
        details:
          currentDetails && currentDetails.bookId === position.bookId
            ? { ...currentDetails, readingPosition: position }
            : currentDetails,
      });
    }
  },

  async saveListeningPosition(unit) {
    const book = get().books.find((b) => b.id === unit.bookId);
    const details = get().details?.bookId === unit.bookId ? get().details : null;
    const percent =
      details && details.chapters.length > 0
        ? computePercent(details, unit.chapterId, unit.paragraphId)
        : 0;
    const position: ReadingPosition = {
      id: positionId(unit.bookId, 'listening'),
      bookId: unit.bookId,
      kind: 'listening',
      chapterId: unit.chapterId,
      paragraphId: unit.paragraphId,
      pageIndex: unit.index,
      percent,
      updatedAt: Date.now(),
    };
    await putPosition(position);
    if (book) {
      const updated: Book = { ...book, listenedAt: Date.now() };
      await putBook(updated);
      const currentDetails = get().details;
      set({
        books: get().books.map((b) => (b.id === book.id ? updated : b)),
        details:
          currentDetails && currentDetails.bookId === unit.bookId
            ? { ...currentDetails, listeningPosition: position }
            : currentDetails,
      });
    }
  },

  async addBookmark(input) {
    const bookmark: Bookmark = {
      id: newId('bm'),
      bookId: input.bookId,
      chapterId: input.chapterId,
      paragraphId: input.paragraphId,
      label: input.label,
      chapterTitle: input.chapterTitle,
      createdAt: Date.now(),
    };
    await putBookmark(bookmark);
    const details = get().details;
    if (details && details.bookId === input.bookId) {
      set({ details: { ...details, bookmarks: [bookmark, ...details.bookmarks] } });
    }
    get().toast('Bookmark added', { tone: 'success' });
  },

  async removeBookmark(id) {
    await deleteBookmark(id);
    const details = get().details;
    if (details) {
      set({
        details: {
          ...details,
          bookmarks: details.bookmarks.filter((b) => b.id !== id),
        },
      });
    }
  },

  async addHighlight(input) {
    const highlight: Highlight = {
      id: newId('hl'),
      bookId: input.bookId,
      chapterId: input.chapterId,
      paragraphId: input.paragraphId,
      start: input.start,
      end: input.end,
      text: input.text,
      color: input.color,
      note: input.note,
      createdAt: Date.now(),
    };
    await putHighlight(highlight);
    const details = get().details;
    if (details && details.bookId === input.bookId) {
      set({ details: { ...details, highlights: [...details.highlights, highlight] } });
    }
  },

  async updateHighlight(highlight) {
    await putHighlight(highlight);
    const details = get().details;
    if (details && details.bookId === highlight.bookId) {
      set({
        details: {
          ...details,
          highlights: details.highlights.map((h) =>
            h.id === highlight.id ? highlight : h,
          ),
        },
      });
    }
  },

  async removeHighlight(id) {
    await deleteHighlight(id);
    const details = get().details;
    if (details) {
      set({
        details: {
          ...details,
          highlights: details.highlights.filter((h) => h.id !== id),
        },
      });
    }
  },

  async startListening(bookId, chapterId) {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    if (
      get().settings.activeBookId !== bookId ||
      get().narration.bookId !== bookId ||
      get().details?.bookId !== bookId
    ) {
      await get().setActiveBook(bookId);
    }
    const engine = getEngine();
    if (engine.state().unitCount === 0) {
      const details = get().details;
      if (!details) return;
      const units = unitsForBook(bookId, details.chapters, get().settings);
      const startIndex = findUnitIndex(units, chapterId ?? null, null);
      engine.load(units, bookId, book.title, startIndex < 0 ? 0 : startIndex);
    }
    if (chapterId) {
      const units = unitsForBook(
        bookId,
        get().details?.chapters ?? [],
        get().settings,
      );
      const idx = findUnitIndex(units, chapterId, null);
      if (idx >= 0) engine.goTo(idx, true);
    } else {
      engine.play();
    }
  },

  async togglePlay() {
    const state = get();
    const engine = getEngine();
    if (
      state.narration.bookId &&
      state.narration.bookId === state.settings.activeBookId &&
      engine.state().unitCount > 0
    ) {
      engine.toggle();
      return;
    }
    const targetId = state.settings.activeBookId ?? state.selectedBookId ?? state.books[0]?.id;
    if (targetId) await state.startListening(targetId);
  },

  nextSentence() {
    getEngine().next();
  },

  prevSentence() {
    getEngine().prev();
  },

  setRate(rate) {
    getEngine().setRate(rate);
  },

  stopListening() {
    getEngine().stop();
  },

  toast(message, options = {}) {
    const toast: Toast = {
      id: newId('toast'),
      message,
      actionLabel: options.actionLabel,
      onAction: options.onAction,
      tone: options.tone ?? 'default',
      durationMs: options.durationMs ?? 5000,
    };
    set({ toasts: [...get().toasts.slice(-3), toast] });
  },

  dismissToast(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
}));

let lastDeletedSnapshot: DeletedBookSnapshot | null = null;

// AbortController cleanup for tests / hot reload.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    currentAbort?.abort();
    if (engineInstance) {
      engineInstance.stop();
    }
  });
}
