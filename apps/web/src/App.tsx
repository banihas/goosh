import { useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAppStore } from './state/store';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { RightPanel } from './components/RightPanel';
import { PlayerBar } from './components/PlayerBar';
import { Toasts, ImportBanner } from './components/Overlays';
import { BrandMark } from './components/BookCover';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { ImportPage } from './pages/ImportPage';
import { ReaderPage } from './pages/ReaderPage';
import { SettingsPage } from './pages/SettingsPage';
import { CommandPalette, ShortcutsDialog } from './components/CommandPalette';
import { MediaSessionController } from './lib/tts/mediaSession';
import {
  isTauriRuntime,
  onNativePdfDrop,
  stashPendingPdfDrop,
} from './lib/platform';

export default function App() {
  const ready = useAppStore((s) => s.ready);
  const chromeTheme = useAppStore((s) => s.settings.chromeTheme);
  const sidebarCollapsed = useAppStore((s) => s.settings.sidebarCollapsed);
  const init = useAppStore((s) => s.init);
  const location = useLocation();
  const navigate = useNavigate();
  const mainRef = useRef<HTMLElement>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    document.documentElement.dataset.chromeTheme = chromeTheme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', chromeTheme === 'dark' ? '#111214' : '#F0F1EC');
    }
  }, [chromeTheme]);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    setDrawerOpen(false);
  }, [location.pathname]);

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
        state.books.find((item) => item.id === state.narration.bookId) ??
        state.books.find((item) => item.id === state.settings.activeBookId);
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
      <div className="app-loading" role="status">
        <BrandMark className="brand-mark" />
        <p>Opening your reading room…</p>
      </div>
    );
  }

  return (
    <div
      className="app"
      data-chrome-theme={chromeTheme}
      data-sidebar={sidebarCollapsed ? 'collapsed' : 'expanded'}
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
            <Route path="/import" element={<ImportPage />} />
            <Route path="/reader/:bookId" element={<ReaderPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
        <RightPanel />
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
