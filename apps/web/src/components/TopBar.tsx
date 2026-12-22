import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { useUpdatesStore } from '../state/updates';
import { BrandMark } from './BookCover';
import { Icon } from './Icons';
import { ActionMenu } from './ui';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function useInstallPrompt() {
  const [deferred, setDeferred] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(display-mode: standalone)').matches
      : false,
  );

  useEffect(() => {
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
  }, []);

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
  const chromeTheme = useAppStore((s) => s.settings.chromeTheme);
  const setChromeTheme = useAppStore((s) => s.setChromeTheme);
  const activeBookId = useAppStore((s) => s.settings.activeBookId);
  const updateSupported = useUpdatesStore((s) => s.supported);
  const updateStatus = useUpdatesStore((s) => s.status);
  const dismissedUpdateVersion = useUpdatesStore((s) => s.dismissedVersion);
  const dismissUpdateBadge = useUpdatesStore((s) => s.dismissBadge);
  const { deferred, installed, setDeferred, setInstalled } = useInstallPrompt();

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
  useEffect(() => {
    if (location.pathname === '/library') {
      setQuery(new URLSearchParams(location.search).get('q') ?? '');
    }
  }, [location.pathname, location.search]);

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
      key: 'settings',
      label: 'Settings',
      icon: 'settings' as const,
      onSelect: () => navigate('/settings'),
    },
    {
      key: 'theme',
      label:
        chromeTheme === 'dark'
          ? 'Switch to light chrome'
          : 'Switch to dark chrome',
      icon: 'type' as const,
      onSelect: () => {
        void setChromeTheme(chromeTheme === 'dark' ? 'light' : 'dark');
      },
    },
    {
      key: 'import',
      label: 'Import PDF',
      icon: 'upload' as const,
      onSelect: () => navigate('/import'),
    },
    {
      key: 'reader',
      label: activeBookId ? 'Continue reading' : 'Browse library',
      icon: activeBookId ? 'book-open' as const : 'library' as const,
      onSelect: () =>
        navigate(activeBookId ? `/reader/${activeBookId}` : '/library'),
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
        <Link
          to="/"
          className="icon-btn home-btn has-tooltip"
          data-tooltip="Home"
          aria-label="Home"
        >
          <Icon name="home" />
        </Link>
        <form className="search-form" role="search" onSubmit={submitSearch}>
          <Icon name="search" size={18} />
          <input
            className="search-input"
            type="search"
            name="library-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search library"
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
          ) : (
            <span className="search-hint" aria-hidden="true">
              Ctrl K
            </span>
          )}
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
        <button
          type="button"
          className="install-control has-tooltip"
          data-installed={installed ? 'true' : 'false'}
          data-tooltip={
            installed
              ? 'Goosh is installed and works offline'
              : 'Install Goosh as an app'
          }
          aria-label={
            installed
              ? 'Goosh app is installed'
              : 'Install Goosh app'
          }
          onClick={() => void handleInstall()}
        >
          {installed ? (
            <span className="status-dot" aria-hidden="true" />
          ) : (
            <Icon name="install" size={18} />
          )}
          <span className="install-label">
            {installed ? 'Installed' : 'Install app'}
          </span>
        </button>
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
