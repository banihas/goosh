import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { useUpdatesStore } from '../state/updates';
import { isTauriRuntime, quickCaptureShowNative } from '../lib/platform';
import { BrandMark } from './BookCover';
import { Icon } from './Icons';
import { ActionMenu } from './ui';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function useInstallPrompt(enabled: boolean) {
  const [deferred, setDeferred] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(display-mode: standalone)').matches
      : false,
  );

  useEffect(() => {
    if (!enabled) return;
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferred(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [enabled]);

  return { deferred, installed, setDeferred, setInstalled };
}

export function TopBar({
  onOpenDrawer,
  onOpenPalette,
}: {
  onOpenDrawer: () => void;
  onOpenPalette?: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useAppStore((s) => s.toast);
  const activeDocumentId = useAppStore((s) => s.settings.activeDocumentId);
  const updateSupported = useUpdatesStore((s) => s.supported);
  const updateStatus = useUpdatesStore((s) => s.status);
  const dismissedUpdateVersion = useUpdatesStore((s) => s.dismissedVersion);
  const dismissUpdateBadge = useUpdatesStore((s) => s.dismissBadge);
  const desktopRuntime = isTauriRuntime();
  const { deferred, installed, setDeferred, setInstalled } =
    useInstallPrompt(!desktopRuntime);

  const historyIdx =
    (window.history.state as { idx?: number } | null)?.idx ?? 0;
  const prevIdxRef = useRef(historyIdx);
  const [canForward, setCanForward] = useState(false);
  useEffect(() => {
    const previous = prevIdxRef.current;
    if (historyIdx < previous) setCanForward(true);
    else if (historyIdx > previous) setCanForward(false);
    prevIdxRef.current = historyIdx;
  }, [historyIdx, location.key]);
  const canBack = historyIdx > 0;

  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (location.pathname === '/library') {
      setQuery(new URLSearchParams(location.search).get('q') ?? '');
      if (new URLSearchParams(location.search).get('focus') === '1') {
        requestAnimationFrame(() => searchRef.current?.focus());
      }
    }
  }, [location.pathname, location.search, location.key]);

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    navigate(trimmed ? `/library?q=${encodeURIComponent(trimmed)}` : '/library');
  };

  const clearSearch = () => {
    setQuery('');
    if (location.pathname === '/library') navigate('/library');
  };

  const handleInstall = async () => {
    if (installed) {
      toast('Goosh is installed and ready to open offline.');
      return;
    }
    if (deferred) {
      try {
        await deferred.prompt();
        const choice = await deferred.userChoice;
        if (choice.outcome === 'accepted') {
          setInstalled(true);
        }
        setDeferred(null);
      } catch {
        toast('Install prompt was closed. Use your browser menu to install Goosh.');
      }
      return;
    }
    toast(
      'To install Goosh, open your browser menu and choose “Install app” (or “Add to Home Screen”).',
    );
  };

  const menuActions = [
    ...(onOpenPalette
      ? [
          {
            key: 'commands',
            label: 'Commands (Ctrl/Cmd+K)',
            icon: 'search' as const,
            onSelect: onOpenPalette,
          },
          {
            key: 'shortcuts',
            label: 'Keyboard shortcuts (?)',
            icon: 'info' as const,
            onSelect: () =>
              window.dispatchEvent(
                new KeyboardEvent('keydown', { key: '?', bubbles: true }),
              ),
          },
        ]
      : []),
     {
       key: 'quick-capture',
       label: 'Quick capture',
       icon: 'note' as const,
       onSelect: () => {
         if (desktopRuntime) {
           void quickCaptureShowNative().catch(() =>
             toast('Could not open the Quick capture window.', { tone: 'error' }),
           );
         } else {
           window.dispatchEvent(new Event('goosh:quick-capture'));
         }
       },
     },
     {
       key: 'settings',
       label: 'Settings',
       icon: 'settings' as const,
       onSelect: () => navigate('/settings'),
     },
    {
      key: 'import',
      label: 'Import PDF',
      icon: 'upload' as const,
      onSelect: () => navigate('/import'),
    },
    ...(desktopRuntime
      ? []
      : [
          {
            key: 'install',
            label: installed
              ? 'Goosh is installed and works offline'
              : 'Install app',
            icon: 'install' as const,
            onSelect: () => void handleInstall(),
          },
        ]),
    {
      key: 'reader',
      label: activeDocumentId ? 'Continue reading' : 'Browse library',
      icon: activeDocumentId ? 'book-open' as const : 'library' as const,
      onSelect: () =>
        navigate(activeDocumentId ? `/reader/${activeDocumentId}` : '/library'),
    },
  ];

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn mobile-menu-btn has-tooltip"
          aria-label="Open library sidebar"
          data-tooltip="Library"
          aria-controls="library-sidebar"
          onClick={onOpenDrawer}
        >
          <Icon name="menu" />
        </button>
        <Link to="/" className="brand" aria-label="Goosh home">
          <BrandMark />
          <span className="brand-name">Goosh</span>
        </Link>
        <div className="history-nav">
          <button
            type="button"
            className="icon-btn has-tooltip"
            data-tooltip="Go back"
            aria-label="Go back"
            disabled={!canBack}
            onClick={() => {
              setCanForward(true);
              navigate(-1);
            }}
          >
            <Icon name="back" />
          </button>
          <button
            type="button"
            className="icon-btn has-tooltip"
            data-tooltip="Go forward"
            aria-label="Go forward"
            disabled={!canForward}
            onClick={() => {
              setCanForward(false);
              navigate(1);
            }}
          >
            <Icon name="forward" />
          </button>
        </div>
      </div>

      <div className="topbar-center">
        <form className="search-form" role="search" onSubmit={submitSearch}>
          <Icon name="search" size={18} />
          <input
            ref={searchRef}
            className="search-input"
            type="search"
            name="library-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search your library"
            aria-label="Search your library"
            autoComplete="off"
            enterKeyHint="search"
            spellCheck={false}
          />
          {query.length > 0 ? (
            <button
              type="button"
              className="icon-btn search-clear has-tooltip"
              aria-label="Clear search"
              data-tooltip="Clear search"
              onClick={clearSearch}
            >
              <Icon name="close" size={16} />
            </button>
          ) : null}
        </form>
      </div>

      <div className="topbar-right">
        {updateSupported &&
        updateStatus.kind === 'available' &&
        dismissedUpdateVersion !== updateStatus.version ? (
          <span className="update-indicator">
            <button
              type="button"
              className="update-badge has-tooltip"
              data-tooltip={`Update v${updateStatus.version} available`}
              aria-label={`Update available: version ${updateStatus.version}`}
              onClick={() => navigate('/settings?section=about')}
            >
              <Icon name="arrow-up" size={16} />
              <span className="install-label">Update</span>
            </button>
            <button
              type="button"
              className="update-badge-dismiss"
              aria-label="Dismiss update notification"
              onClick={() => dismissUpdateBadge()}
            >
              <Icon name="close" size={14} />
            </button>
          </span>
        ) : null}
        <ActionMenu
          actions={menuActions}
          label="Settings menu"
          tooltip="Settings"
          className="icon-btn has-tooltip"
        >
          <Icon name="settings" />
        </ActionMenu>
      </div>
    </header>
  );
}
