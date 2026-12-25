import { useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAppStore } from './state/store';
import { useUpdatesStore } from './state/updates';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { PlayerBar } from './components/PlayerBar';
import { Toasts, ImportBanner } from './components/Overlays';
import { BrandMark } from './components/BookCover';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { ClipImportPage, ImportRoute } from './pages/ClipImportPage';
import { ReaderPage } from './pages/ReaderPage';
import { AskPage } from './pages/AskPage';
import { SettingsPage } from './pages/SettingsPage';
import { StudyPage } from './pages/StudyPage';
import { ReviewPage } from './pages/ReviewPage';
import { ProgressPage } from './pages/ProgressPage';
import { NotePage } from './pages/NotePage';
import { SearchPage } from './pages/SearchPage';
import { RetrievePage } from './pages/RetrievePage';
import { PublishPage } from './pages/PublishPage';
import { WorkspacesPage } from './pages/WorkspacesPage';
import { WorkspaceDetailPage } from './pages/WorkspaceDetailPage';
import { SharedNotePage } from './pages/SharedNotePage';
import { JoinWorkspacePage } from './pages/JoinWorkspacePage';
import { RoomsPage } from './pages/RoomsPage';
import { RoomPage } from './pages/RoomPage';
import { CommandPalette, ShortcutsDialog } from './components/CommandPalette';
import { QuickCaptureDialog } from './components/QuickCapture';
import { MediaSessionController } from './lib/tts/mediaSession';
import {
  isTauriRuntime,
  onNativePdfDrop,
  onQuickCaptureSaved,
  stashPendingPdfDrop,
} from './lib/platform';
import { chromeThemeFor, themeColorFor } from './lib/theme';
import { updateDocumentKnowledge } from './lib/knowledge';
import { updateRetrievalDocument } from './lib/retrieval/api';
import { refreshSearchIndexStatus } from './lib/search/api';
import { pageTitleFor } from './lib/pageTitle';

export default function App() {
  const ready = useAppStore((s) => s.ready);
  const readerTheme = useAppStore((s) => s.settings.reader.theme);
  const chromeTheme = chromeThemeFor(readerTheme);
  const sidebarCollapsed = useAppStore((s) => s.settings.sidebarCollapsed);
  const zenMode = useAppStore((s) => s.zenMode);
  const setZenMode = useAppStore((s) => s.setZenMode);
  const documents = useAppStore((s) => s.documents);
  const init = useAppStore((s) => s.init);
  const initUpdates = useUpdatesStore((s) => s.init);
  const location = useLocation();
  const navigate = useNavigate();
  const mainRef = useRef<HTMLElement>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    document.title = pageTitleFor(location.pathname, documents);
  }, [location.pathname, documents]);

  useEffect(() => {
    void initUpdates();
  }, [initUpdates]);

  useEffect(() => {
    document.documentElement.dataset.appTheme = readerTheme;
    document.documentElement.dataset.chromeTheme = chromeTheme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', themeColorFor(readerTheme));
  }, [readerTheme, chromeTheme]);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    setDrawerOpen(false);
    if (!location.pathname.startsWith('/reader/')) {
      setZenMode(false);
    }
  }, [location.pathname, setZenMode]);

  // OS file drops outside the Import page route open Import so the pending
  // PDF can be imported by ImportPage's drop consumer.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    return onNativePdfDrop((files) => {
      if (files.length === 0) return;
      stashPendingPdfDrop(files);
      if (location.pathname !== '/import') navigate('/import');
    });
  }, [location.pathname, navigate]);

  useEffect(() => {
    const dialog = drawerRef.current;
    if (!dialog) return;
    if (drawerOpen && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
    } else if (!drawerOpen && dialog.open) {
      dialog.close();
    }
  }, [drawerOpen]);

  useEffect(() => {
    const openQuickCapture = () => setQuickCaptureOpen(true);
    window.addEventListener('goosh:quick-capture', openQuickCapture);
    return () => window.removeEventListener('goosh:quick-capture', openQuickCapture);
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    return onQuickCaptureSaved((documentId) => {
      void (async () => {
        await useAppStore.getState().refreshDocuments().catch(() => undefined);
        await updateDocumentKnowledge(documentId).catch(() => undefined);
        void updateRetrievalDocument(documentId).catch(() => undefined);
        void refreshSearchIndexStatus().catch(() => undefined);
      })();
    });
  }, []);

  useEffect(() => {
    if (!ready) return;
    const controller = new MediaSessionController({
      handlers: {
        play: () => {
          const state = useAppStore.getState();
          if (!state.narration.playing) void state.togglePlay();
        },
        pause: () => {
          const state = useAppStore.getState();
          if (state.narration.playing) void state.togglePlay();
        },
        stop: () => useAppStore.getState().stopListening(),
        next: () => useAppStore.getState().nextSentence(),
        previous: () => useAppStore.getState().prevSentence(),
        seekTo: (positionMs) => useAppStore.getState().seekTo(positionMs),
        seekBy: (offsetMs) => useAppStore.getState().seekBy(offsetMs),
      },
    });
    let lastCover: string | null | undefined;
    const sync = () => {
      const state = useAppStore.getState();
      const book =
        state.documents.find((item) => item.id === state.narration.documentId) ??
        state.documents.find((item) => item.id === state.settings.activeDocumentId);
      const cover = book?.coverDataUrl ?? null;
      if (cover !== lastCover) {
        controller.setCover(cover);
        lastCover = cover;
      }
      controller.update(state.narration);
    };
    sync();
    const unsubscribe = useAppStore.subscribe(sync);
    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, [ready]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const editing =
        target instanceof Element &&
        Boolean(
          target.closest(
            'input, textarea, select, [contenteditable="true"]',
          ),
        );
      if (editing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (event.repeat) return;
        setPaletteOpen((value) => !value);
        return;
      }
      if (
        event.key === '?' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !document.querySelector('dialog[open]')
      ) {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!ready) {
    return (
      <div className="app app-shell-skeleton" role="status" aria-live="polite">
        <span className="sr-only">Opening your reading room…</span>
        <div className="skeleton-topbar" aria-hidden="true">
          <BrandMark className="brand-mark" />
          <span className="skeleton-bar skeleton-search" />
          <span className="skeleton-bar skeleton-pill" />
        </div>
        <div className="skeleton-workspace" aria-hidden="true">
          <div className="skeleton-panel skeleton-sidebar">
            <span className="skeleton-bar skeleton-title" />
            <span className="skeleton-bar skeleton-row" />
            <span className="skeleton-bar skeleton-row" />
            <span className="skeleton-bar skeleton-row" />
          </div>
          <div className="skeleton-panel skeleton-main">
            <span className="skeleton-bar skeleton-hero" />
            <span className="skeleton-bar skeleton-line" />
            <span className="skeleton-bar skeleton-line short" />
            <span className="skeleton-bar skeleton-line" />
          </div>
        </div>
        <div className="skeleton-player" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div
      className="app"
      data-app-theme={readerTheme}
      data-chrome-theme={chromeTheme}
      data-sidebar={sidebarCollapsed ? 'collapsed' : 'expanded'}
      data-zen={zenMode ? 'true' : 'false'}
    >
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <TopBar
        onOpenDrawer={() => setDrawerOpen(true)}
        onOpenPalette={() => setPaletteOpen(true)}
      />
      <div className="workspace">
        <Sidebar />
        <main
          className="main-panel"
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          aria-label="Main content"
        >
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/library" element={<LibraryPage />} />
            <Route path="/import" element={<ImportRoute />} />
            <Route path="/import/clip" element={<ClipImportPage />} />
            <Route path="/reader/:documentId" element={<ReaderPage />} />
            <Route path="/note/:documentId" element={<NotePage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/retrieve" element={<RetrievePage />} />
            <Route path="/publish" element={<PublishPage />} />
            <Route path="/workspaces" element={<WorkspacesPage />} />
            <Route path="/workspaces/:workspaceId" element={<WorkspaceDetailPage />} />
            <Route
              path="/workspaces/:workspaceId/notes/:noteId"
              element={<SharedNotePage />}
            />
            <Route path="/join/:token" element={<JoinWorkspacePage />} />
            <Route path="/rooms" element={<RoomsPage />} />
            <Route path="/rooms/:roomId" element={<RoomPage mode="member" />} />
            <Route path="/room/:token" element={<RoomPage mode="invite" />} />
            <Route path="/study/:assessmentId" element={<StudyPage />} />
            <Route path="/review" element={<ReviewPage />} />
            <Route path="/progress" element={<ProgressPage />} />
            <Route path="/ask" element={<AskPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
      <PlayerBar />
      <Toasts />
      <ImportBanner />
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onOpenShortcuts={() => {
          setPaletteOpen(false);
          setShortcutsOpen(true);
        }}
      />
      <QuickCaptureDialog
        open={quickCaptureOpen}
        onClose={() => setQuickCaptureOpen(false)}
        onSave={async (prepared) => {
          await useAppStore.getState().createNote({
            title: prepared.title,
            content: prepared.content,
            tags: prepared.tags,
          });
        }}
      />
      <ShortcutsDialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <dialog
        ref={drawerRef}
        className="drawer-dialog"
        aria-label="Library navigation"
        onClose={() => setDrawerOpen(false)}
        onClick={(event) => {
          if (event.target === drawerRef.current) setDrawerOpen(false);
        }}
      >
        {drawerOpen ? (
          <div className="drawer-sheet">
            <Sidebar variant="drawer" onNavigate={() => setDrawerOpen(false)} />
          </div>
        ) : null}
      </dialog>
    </div>
  );
}
