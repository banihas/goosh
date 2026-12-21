import { useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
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

export default function App() {
  const ready = useAppStore((s) => s.ready);
  const chromeTheme = useAppStore((s) => s.settings.chromeTheme);
  const sidebarCollapsed = useAppStore((s) => s.settings.sidebarCollapsed);
  const init = useAppStore((s) => s.init);
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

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

  useEffect(() => {
    const dialog = drawerRef.current;
    if (!dialog) return;
    if (drawerOpen && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
    } else if (!drawerOpen && dialog.open) {
      dialog.close();
    }
  }, [drawerOpen]);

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
      <TopBar onOpenDrawer={() => setDrawerOpen(true)} />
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
