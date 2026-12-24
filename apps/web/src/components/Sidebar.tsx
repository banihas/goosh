import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Book } from '../types';
import { useAppStore } from '../state/store';
import { BookCover } from './BookCover';
import { Icon, type IconName } from './Icons';
import { ActionMenu, type MenuAction } from './ui';
import { BookMetadataDialog } from './BookMetadataDialog';
import { askNavigationVisible } from '../lib/rag/citations';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  active: boolean;
}

export function Sidebar({
  variant = 'desktop',
  onNavigate,
}: {
  variant?: 'desktop' | 'drawer';
  onNavigate?: () => void;
}) {
  const books = useAppStore((s) => s.books);
  const collapsedSetting = useAppStore((s) => s.settings.sidebarCollapsed);
  const collapsed = variant === 'desktop' ? collapsedSetting : false;
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const activeBookId = useAppStore((s) => s.settings.activeBookId);
  const narration = useAppStore((s) => s.narration);
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const deleteBook = useAppStore((s) => s.deleteBook);
  const syncUi = useAppStore((s) => s.syncUi);
  const location = useLocation();
  const navigate = useNavigate();

  const [editingBook, setEditingBook] = useState<Book | null>(null);

  const params = new URLSearchParams(location.search);
  const collectionsRoute =
    location.pathname === '/library' && params.get('collections') === '1';
  const homeActive = location.pathname === '/' && location.hash !== '#queue';
  const queueActive = location.pathname === '/' && location.hash === '#queue';
  const libraryActive = location.pathname === '/library' && !collectionsRoute;
  const reviewActive = location.pathname === '/review';
  const progressActive = location.pathname === '/progress';
  const askActive = location.pathname === '/ask';
  const showAsk = askNavigationVisible({
    configured: syncUi.configured,
    hostedCloud: syncUi.hostedCloud,
    askSelfHosted: syncUi.askSelfHosted,
  });

  const navItems: NavItem[] = [
    { to: '/', label: 'Home', icon: 'home', active: homeActive },
    {
      to: '/library',
      label: 'Library',
      icon: 'library',
      active: libraryActive,
    },
    {
      to: '/#queue',
      label: 'Reading queue',
      icon: 'queue',
      active: queueActive,
    },
    {
      to: '/library?collections=1',
      label: 'Collections',
      icon: 'collections',
      active: collectionsRoute,
    },
    {
      to: '/review',
      label: 'Review',
      icon: 'repeat',
      active: reviewActive,
    },
    {
      to: '/progress',
      label: 'Progress',
      icon: 'grid',
      active: progressActive,
    },
    ...(showAsk
      ? [
          {
            to: '/ask',
            label: 'Ask',
            icon: 'search' as const,
            active: askActive,
          },
        ]
      : []),
  ];

  const visibleBooks = useMemo(
    () =>
      [...books].sort(
        (a, b) =>
          (b.lastOpenedAt ?? b.updatedAt) -
            (a.lastOpenedAt ?? a.updatedAt) || b.createdAt - a.createdAt,
      ),
    [books],
  );

  const actionsFor = (book: Book): MenuAction[] => {
    const percent = Math.round(book.progressPercent);
    return [
      {
        key: 'open',
        label: percent > 0 ? `Resume · ${percent}%` : 'Start reading',
        icon: 'book-open',
        onSelect: () => {
          onNavigate?.();
          navigate(`/reader/${book.id}`);
        },
      },
      {
        key: 'listen',
        label:
          narration.playing && narration.bookId === book.id
            ? 'Pause listening'
            : 'Listen to this book',
        icon: 'headphones',
        onSelect: () => {
          if (narration.playing && narration.bookId === book.id) {
            void togglePlay();
          } else {
            void startListening(book.id);
          }
        },
      },
      {
        key: 'edit',
        label: 'Edit details',
        icon: 'edit',
        onSelect: () => setEditingBook(book),
      },
      {
        key: 'delete',
        label: 'Delete book',
        icon: 'trash',
        danger: true,
        onSelect: () => void deleteBook(book.id),
      },
    ];
  };

  const renderRow = (book: Book) => {
    const isCurrent = book.id === activeBookId;
    const percent = Math.round(book.progressPercent);
    const playingThis = narration.playing && narration.bookId === book.id;
    const rowLabel = `${book.title} by ${book.author}`;
    return (
      <div
        key={book.id}
        className={`book-row ${isCurrent ? 'is-current' : ''}`}
        role="listitem"
      >
        <Link
          to={`/reader/${book.id}`}
          className={`book-row-main ${collapsed ? 'has-tooltip' : ''}`}
          data-tooltip={collapsed ? book.title : undefined}
          title={collapsed ? rowLabel : undefined}
          aria-label={collapsed ? rowLabel : undefined}
          onClick={onNavigate}
        >
          <BookCover
            bookId={book.id}
            title={book.title}
            author={book.author}
            coverDataUrl={book.coverDataUrl}
            size="sm"
          />
          <span className="book-row-text">
            <span className="book-row-title">{book.title}</span>
            <span className="book-row-sub">
              {book.author}
              {!isCurrent && percent > 0 ? ` · ${percent}%` : ''}
            </span>
            {isCurrent ? (
              <span className="book-row-status">
                <Icon name="check" size={12} />
                <span className="book-row-status-text">
                  Current{percent > 0 ? ` · ${percent}% read` : ''}
                </span>
              </span>
            ) : null}
          </span>
        </Link>
        <div className="book-row-actions">
          <button
            type="button"
            className="icon-btn row-play has-tooltip"
            data-tooltip={playingThis ? 'Pause' : 'Listen'}
            aria-label={
              playingThis
                ? `Pause listening to ${book.title}`
                : `Listen to ${book.title}`
            }
            onClick={() => {
              if (playingThis) void togglePlay();
              else void startListening(book.id);
            }}
          >
            <span className="row-play-disc" aria-hidden="true">
              <Icon name={playingThis ? 'pause' : 'play'} size={14} />
            </span>
          </button>
          <ActionMenu
            actions={actionsFor(book)}
            label={`More actions for ${book.title}`}
            tooltip="More"
            className="icon-btn has-tooltip book-row-more"
          >
            <Icon name="more" size={18} />
          </ActionMenu>
        </div>
      </div>
    );
  };

  return (
    <aside
      id={variant === 'desktop' ? 'library-sidebar' : undefined}
      className={variant === 'drawer' ? 'sidebar drawer-sidebar' : 'sidebar'}
      aria-label="Your Library"
    >
      <div className="sidebar-header">
        {!collapsed ? (
          <h2 className="sidebar-title" key="title">
            Your Library
          </h2>
        ) : null}
        <div className="sidebar-header-actions" key="actions">
          <Link
            to="/import"
            key="import"
            className="icon-btn has-tooltip"
            data-tooltip="Import PDF"
            aria-label="Import PDF"
            onClick={onNavigate}
          >
            <Icon name="plus" />
          </Link>
          <button
            key="toggle"
            type="button"
            className="icon-btn sidebar-toggle has-tooltip"
            data-tooltip={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            aria-controls="library-sidebar"
            onClick={() => {
              if (variant === 'drawer') {
                onNavigate?.();
              } else {
                void toggleSidebar();
              }
            }}
          >
            <Icon name={collapsed ? 'panel-open' : 'panel-close'} />
          </button>
        </div>
      </div>

      <nav className="sidebar-nav" aria-label="Primary">
        {navItems.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            className={`nav-link ${item.active ? 'active' : ''} ${collapsed ? 'has-tooltip' : ''}`}
            data-tooltip={collapsed ? item.label : undefined}
            aria-current={item.active ? 'page' : undefined}
            aria-label={item.label}
            onClick={onNavigate}
          >
            <Icon name={item.icon} />
            <span className="nav-label">{item.label}</span>
          </Link>
        ))}
      </nav>

      {collapsed ? <div className="sidebar-divider" /> : null}

      <div
        className="sidebar-list"
        role="list"
        aria-label="Books in your library"
      >
        {visibleBooks.length === 0 ? (
          <p className="sidebar-empty">
            Your library is empty. Import a PDF to start reading.
          </p>
        ) : (
          visibleBooks.map(renderRow)
        )}
      </div>

      <BookMetadataDialog
        book={editingBook}
        open={editingBook !== null}
        onClose={() => setEditingBook(null)}
      />
    </aside>
  );
}
