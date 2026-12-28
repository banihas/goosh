import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Document } from '../types';
import { useAppStore } from '../state/store';
import { BookCover } from './BookCover';
import { Icon, type IconName } from './Icons';
import { ActionMenu, ShowMore, type MenuAction } from './ui';
import { BookMetadataDialog } from './BookMetadataDialog';
import { askNavigationVisible } from '../lib/rag/citations';
import { formatLabel, isNoteDocument } from '../lib/notes';
import { Modal } from './ui';

const SIDEBAR_PAGE_SIZE = 40;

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
  const documents = useAppStore((s) => s.documents);
  const collapsedSetting = useAppStore((s) => s.settings.sidebarCollapsed);
  const collapsed = variant === 'desktop' ? collapsedSetting : false;
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const activeDocumentId = useAppStore((s) => s.settings.activeDocumentId);
  const narration = useAppStore((s) => s.narration);
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const deleteDocument = useAppStore((s) => s.deleteDocument);
  const createNote = useAppStore((s) => s.createNote);
  const syncUi = useAppStore((s) => s.syncUi);
  const location = useLocation();
  const navigate = useNavigate();

  const [editingBook, setEditingBook] = useState<Document | null>(null);
  const [deletingDocument, setDeletingDocument] = useState<Document | null>(null);
  const [visibleCount, setVisibleCount] = useState(SIDEBAR_PAGE_SIZE);

  const params = new URLSearchParams(location.search);
  const collectionsRoute =
    location.pathname === '/library' && params.get('collections') === '1';
  const homeActive =
    location.pathname === '/' || location.pathname === '/progress';
  const queueActive = location.pathname === '/' && location.hash === '#queue';
  const libraryActive = location.pathname === '/library' && !collectionsRoute;
  const searchActive = location.pathname === '/search';
  const retrieveActive = location.pathname === '/retrieve';
  const publishActive = location.pathname === '/publish';
  const workspacesActive =
    location.pathname.startsWith('/workspaces') ||
    location.pathname.startsWith('/join/');
  const roomsActive =
    location.pathname.startsWith('/rooms') ||
    location.pathname.startsWith('/room/');
  const reviewActive = location.pathname === '/review';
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
      to: '/search',
      label: 'Search',
      icon: 'search',
      active: searchActive,
    },
  ];

  const navigateTo = (to: string) => {
    onNavigate?.();
    navigate(to);
  };

  const secondaryActive =
    retrieveActive ||
    publishActive ||
    workspacesActive ||
    roomsActive ||
    queueActive ||
    collectionsRoute ||
    reviewActive ||
    askActive;

  const secondaryActions: MenuAction[] = [
    {
      key: 'retrieve',
      label: 'Retrieve',
      icon: 'sparkle',
      onSelect: () => navigateTo('/retrieve'),
    },
    {
      key: 'publish',
      label: 'Publish',
      icon: 'upload',
      onSelect: () => navigateTo('/publish'),
    },
    {
      key: 'workspaces',
      label: 'Workspaces',
      icon: 'user',
      onSelect: () => navigateTo('/workspaces'),
    },
    {
      key: 'rooms',
      label: 'Rooms',
      icon: 'book-open',
      onSelect: () => navigateTo('/rooms'),
    },
    {
      key: 'queue',
      label: 'Reading queue',
      icon: 'queue',
      onSelect: () => navigateTo('/#queue'),
    },
    {
      key: 'collections',
      label: 'Collections',
      icon: 'collections',
      onSelect: () => navigateTo('/library?collections=1'),
    },
    {
      key: 'review',
      label: 'Review',
      icon: 'repeat',
      onSelect: () => navigateTo('/review'),
    },
    ...(showAsk
      ? [
          {
            key: 'ask',
            label: 'Ask',
            icon: 'search' as const,
            onSelect: () => navigateTo('/ask'),
          },
        ]
      : []),
  ];

  const visibleBooks = useMemo(
    () =>
      [...documents].sort(
        (a, b) =>
          (b.lastOpenedAt ?? b.updatedAt) -
            (a.lastOpenedAt ?? a.updatedAt) || b.createdAt - a.createdAt,
      ),
    [documents],
  );

  useEffect(() => {
    setVisibleCount(SIDEBAR_PAGE_SIZE);
  }, [documents.length, activeDocumentId]);

  const visibleBooksPage = visibleBooks.slice(0, visibleCount);

  const actionsFor = (book: Document): MenuAction[] => {
    const percent = Math.round(book.progressPercent);
    const isNote = isNoteDocument(book);
    if (isNote) {
      return [
        {
          key: 'open',
          label: 'Open note',
          icon: 'note',
          onSelect: () => {
            onNavigate?.();
            navigate(`/note/${book.id}`);
          },
        },
        {
          key: 'edit',
          label: 'Edit note details',
          icon: 'edit',
          onSelect: () => setEditingBook(book),
        },
        {
          key: 'delete',
          label: 'Delete note',
          icon: 'trash',
          danger: true,
          onSelect: () => setDeletingDocument(book),
        },
      ];
    }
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
          narration.playing && narration.documentId === book.id
            ? 'Pause listening'
            : 'Listen to this book',
        icon: 'headphones',
        onSelect: () => {
          if (narration.playing && narration.documentId === book.id) {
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
        onSelect: () => setDeletingDocument(book),
      },
    ];
  };

  const renderRow = (book: Document) => {
    const isCurrent = book.id === activeDocumentId;
    const isNote = isNoteDocument(book);
    const percent = Math.round(book.progressPercent);
    const playingThis = narration.playing && narration.documentId === book.id;
    const rowLabel = isNote
      ? `${book.title}, ${formatLabel(book.format)}`
      : `${book.title} by ${book.author}`;
    const openHref = isNote ? `/note/${book.id}` : `/reader/${book.id}`;
    return (
      <div
        key={book.id}
        className={`book-row ${isCurrent ? 'is-current' : ''}`}
        role="listitem"
      >
        <Link
          to={openHref}
          className={`book-row-main ${collapsed ? 'has-tooltip' : ''}`}
          data-tooltip={collapsed ? book.title : undefined}
          title={collapsed ? rowLabel : undefined}
          aria-label={collapsed ? rowLabel : undefined}
          onClick={onNavigate}
        >
          <BookCover
            documentId={book.id}
            title={book.title}
            author={book.author}
            coverDataUrl={book.coverDataUrl}
            size="sm"
          />
          <span className="book-row-text">
            <span className="book-row-title">{book.title}</span>
            <span className="book-row-sub">
              {isNote ? formatLabel(book.format) : book.author}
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
          {isNote ? null : (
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
          )}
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
          <button
            type="button"
            key="new-note"
            className="icon-btn has-tooltip"
            data-tooltip="New note"
            aria-label="New note"
            onClick={() => {
              void createNote({}).then((id) => {
                onNavigate?.();
                navigate(`/note/${id}`);
              });
            }}
          >
            <Icon name="note" />
          </button>
          <Link
            to="/import"
            key="import"
            className="icon-btn has-tooltip"
            data-tooltip="Import & capture"
            aria-label="Import & capture"
            onClick={onNavigate}
          >
            <Icon name="plus" />
          </Link>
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
        role={visibleBooks.length > 0 ? 'list' : undefined}
        aria-label={visibleBooks.length > 0 ? 'Documents in your library' : undefined}
      >
        {visibleBooks.length === 0 ? (
          <p className="sidebar-empty">
            Your library is empty. Import a file or create a note to start.
          </p>
        ) : (
          visibleBooksPage.map(renderRow)
        )}
      </div>
      <ShowMore
        shown={visibleBooksPage.length}
        total={visibleBooks.length}
        noun={visibleBooks.length === 1 ? 'document' : 'documents'}
        onMore={() =>
          setVisibleCount((count) =>
            Math.min(visibleBooks.length, count + SIDEBAR_PAGE_SIZE),
          )
        }
      />

      <div className="sidebar-footer">
        <ActionMenu
          actions={secondaryActions}
          label="More destinations"
          tooltip="More"
          className={`nav-link sidebar-more-trigger ${secondaryActive ? 'active' : ''} ${collapsed ? 'has-tooltip' : ''}`}
        >
          <Icon name="more" />
          <span className="nav-label">More</span>
        </ActionMenu>
      </div>

      <BookMetadataDialog
        book={editingBook}
        open={editingBook !== null}
        onClose={() => setEditingBook(null)}
      />
      <Modal
        open={deletingDocument !== null}
        onClose={() => setDeletingDocument(null)}
        title={
          deletingDocument?.format === 'markdown' ? 'Delete note' : 'Delete document'
        }
      >
        <div className="modal-form">
          <p>
            Delete “{deletingDocument?.title ?? 'Untitled'}” from this device?
            Annotations and reading progress for it will be removed too.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setDeletingDocument(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              data-autofocus
              onClick={() => {
                const target = deletingDocument;
                if (!target) return;
                setDeletingDocument(null);
                void deleteDocument(target.id);
              }}
            >
              {deletingDocument?.format === 'markdown'
                ? 'Delete note'
                : 'Delete document'}
            </button>
          </div>
        </div>
      </Modal>
    </aside>
  );
}
