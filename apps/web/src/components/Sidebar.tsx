import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Book } from '../types';
import { useAppStore } from '../state/store';
import { BookCover } from './BookCover';
import { Icon } from './Icons';
import { ActionMenu, type MenuAction } from './ui';
import { BookMetadataDialog } from './BookMetadataDialog';

type FilterKey = 'all' | 'reading' | 'listening' | 'collections';
type SortKey = 'recent' | 'title' | 'author' | 'progress';

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'reading', label: 'Reading' },
  { key: 'listening', label: 'Listening' },
  { key: 'collections', label: 'Collections' },
];

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: 'recent', label: 'Recently opened' },
  { key: 'title', label: 'Title A–Z' },
  { key: 'author', label: 'Author A–Z' },
  { key: 'progress', label: 'Progress' },
];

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
  const location = useLocation();
  const navigate = useNavigate();

  const [filter, setFilter] = useState<FilterKey>('all');
  const [sort, setSort] = useState<SortKey>('recent');
  const [query, setQuery] = useState('');
  const [editingBook, setEditingBook] = useState<Book | null>(null);

  const homeActive = location.pathname === '/' && location.hash !== '#queue';
  const queueActive = location.pathname === '/' && location.hash === '#queue';
  const libraryActive = location.pathname === '/library';

  const visibleBooks = useMemo(() => {
    const needle = query.trim().toLowerCase();
    let list = books.filter((book) => {
      if (needle) {
        const haystack = `${book.title} ${book.author} ${book.tags.join(' ')} ${book.collection ?? ''}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      if (filter === 'reading') return book.progressPercent > 0;
      if (filter === 'listening') {
        return book.listenedAt !== null || narration.bookId === book.id;
      }
      if (filter === 'collections') {
        return book.tags.length > 0 || Boolean(book.collection);
      }
      return true;
    });
    const recent = (book: Book) => book.lastOpenedAt ?? book.updatedAt;
    list = [...list].sort((a, b) => {
      if (sort === 'title') return a.title.localeCompare(b.title);
      if (sort === 'author') return a.author.localeCompare(b.author);
      if (sort === 'progress') return b.progressPercent - a.progressPercent;
      return recent(b) - recent(a) || b.createdAt - a.createdAt;
    });
    return list;
  }, [books, filter, query, sort, narration.bookId]);

  const groups = useMemo(() => {
    if (filter !== 'collections') return null;
    const map = new Map<string, Book[]>();
    for (const book of visibleBooks) {
      const key = book.collection ?? 'Uncategorised';
      const list = map.get(key) ?? [];
      list.push(book);
      map.set(key, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [filter, visibleBooks]);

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
    const playingThis =
      narration.playing && narration.bookId === book.id;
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
          aria-label={collapsed ? `${book.title} by ${book.author}` : undefined}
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
            <span className="book-row-sub">{book.author}</span>
            {isCurrent ? (
              <span className="book-row-status">
                <Icon name="check" size={12} />
                Current{percent > 0 ? ` · ${percent}% read` : ''}
              </span>
            ) : null}
          </span>
        </Link>
        <div className="book-row-actions">
          <button
            type="button"
            className="icon-btn has-tooltip"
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
            <Icon name={playingThis ? 'pause' : 'play'} size={18} />
          </button>
          <ActionMenu
            actions={actionsFor(book)}
            label={`More actions for ${book.title}`}
            tooltip="More"
            className="icon-btn has-tooltip"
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
        <Link
          to="/"
          className={`nav-link ${homeActive ? 'active' : ''}`}
          aria-current={homeActive ? 'page' : undefined}
          aria-label="Home"
          onClick={onNavigate}
        >
          <Icon name="home" />
          <span className="nav-label">Home</span>
        </Link>
        <Link
          to="/library"
          className={`nav-link ${libraryActive ? 'active' : ''}`}
          aria-current={libraryActive ? 'page' : undefined}
          aria-label="Library"
          onClick={onNavigate}
        >
          <Icon name="library" />
          <span className="nav-label">Library</span>
        </Link>
        <Link
          to="/#queue"
          className={`nav-link ${queueActive ? 'active' : ''}`}
          aria-current={queueActive ? 'page' : undefined}
          aria-label="Reading queue"
          onClick={onNavigate}
        >
          <Icon name="queue" />
          <span className="nav-label">Reading queue</span>
        </Link>
      </nav>

      {!collapsed ? (
        <>
          <div className="sidebar-chips" role="group" aria-label="Filter your library">
            {FILTERS.map((item) => (
              <button
                key={item.key}
                type="button"
                className="chip"
                aria-pressed={filter === item.key}
                onClick={() => setFilter(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="sidebar-tools">
            <div className="field sidebar-search">
              <Icon name="search" size={16} />
              <input
                type="search"
                name="filter-library"
                placeholder="Filter library"
                aria-label="Filter library"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="icon-btn flat sidebar-sort has-tooltip" data-tooltip="Sort library" style={{ position: 'relative' }}>
              <Icon name="sort" />
              <select
                id="sidebar-sort"
                name="sidebar-sort"
                className="sidebar-sort-select"
                aria-label="Sort library"
                value={sort}
                onChange={(event) => setSort(event.target.value as SortKey)}
              >
                {SORTS.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </>
      ) : (
        <div className="sidebar-divider" />
      )}

      <div className="sidebar-list" role="list" aria-label="Books in your library">
        {visibleBooks.length === 0 ? (
          <p className="sidebar-empty">
            {books.length === 0
              ? 'Your library is empty. Import a PDF to start reading.'
              : 'No books match this filter.'}
          </p>
        ) : groups ? (
          groups.map(([groupName, groupBooks]) => (
            <div key={groupName}>
              {!collapsed ? (
                <div className="sidebar-list-heading">{groupName}</div>
              ) : null}
              {groupBooks.map(renderRow)}
            </div>
          ))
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
