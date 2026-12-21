import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Book } from '../types';
import { useAppStore } from '../state/store';
import { BookCover } from './BookCover';
import { Icon, type IconName } from './Icons';
import { ActionMenu, type MenuAction } from './ui';
import { BookMetadataDialog } from './BookMetadataDialog';
import { askNavigationVisible } from '../lib/rag/citations';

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
  const collectionBooks = useAppStore((s) => s.collectionBooks);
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

  const [filter, setFilter] = useState<FilterKey>('all');
  const [sort, setSort] = useState<SortKey>('recent');
  const [query, setQuery] = useState('');
  const [editingBook, setEditingBook] = useState<Book | null>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const [chipOverflow, setChipOverflow] = useState(false);
  const [chipsAtEnd, setChipsAtEnd] = useState(false);

  const params = new URLSearchParams(location.search);
  const collectionsRoute =
    location.pathname === '/library' && params.get('collections') === '1';
  const homeActive = location.pathname === '/' && location.hash !== '#queue';
  const queueActive = location.pathname === '/' && location.hash === '#queue';
  const libraryActive = location.pathname === '/library' && !collectionsRoute;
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
        return (
          book.tags.length > 0 ||
          Boolean(book.collection) ||
          collectionBooks.some((entry) => entry.bookId === book.id)
        );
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
  }, [books, collectionBooks, filter, query, sort, narration.bookId]);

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

  useEffect(() => {
    if (collapsed) return;
    const element = chipsRef.current;
    if (!element) return;
    const update = () => {
      const overflow = element.scrollWidth > element.clientWidth + 2;
      setChipOverflow(overflow);
      setChipsAtEnd(
        !overflow ||
          element.scrollLeft + element.clientWidth >= element.scrollWidth - 4,
      );
    };
    update();
    element.addEventListener('scroll', update, { passive: true });
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(update)
        : null;
    observer?.observe(element);
    window.addEventListener('resize', update);
    return () => {
      element.removeEventListener('scroll', update);
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [collapsed, variant, visibleBooks.length, books.length]);

  const scrollChips = () => {
    const element = chipsRef.current;
    if (!element) return;
    const target = chipsAtEnd
      ? 0
      : Math.min(
          element.scrollWidth - element.clientWidth,
          element.scrollLeft + Math.max(element.clientWidth * 0.7, 120),
        );
    if (typeof element.scrollTo === 'function') {
      element.scrollTo({ left: target, behavior: 'smooth' });
    } else {
      element.scrollLeft = target;
    }
    setChipsAtEnd(target >= element.scrollWidth - element.clientWidth - 4);
  };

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
                Current{percent > 0 ? ` · ${percent}% read` : ''}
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

  const sortLabel =
    SORTS.find((option) => option.key === sort)?.label ?? 'Recently opened';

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

      {!collapsed ? (
        <>
          <div className="sidebar-chip-row">
            <div
              className="sidebar-chips"
              role="group"
              aria-label="Filter your library"
              ref={chipsRef}
            >
              {FILTERS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="chip chip-sm"
                  aria-pressed={filter === item.key}
                  onClick={() => setFilter(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {chipOverflow ? (
              <button
                type="button"
                className="icon-btn sidebar-chips-more has-tooltip"
                aria-label={chipsAtEnd ? 'Show first filters' : 'Show more filters'}
                data-tooltip={chipsAtEnd ? 'First filters' : 'More filters'}
                onClick={scrollChips}
              >
                <Icon
                  name={chipsAtEnd ? 'chevron-left' : 'chevron-right'}
                  size={16}
                />
              </button>
            ) : null}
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
              {query ? (
                <button
                  type="button"
                  className="icon-btn sidebar-search-clear"
                  aria-label="Clear library filter"
                  onClick={() => setQuery('')}
                >
                  <Icon name="close" size={14} />
                </button>
              ) : null}
            </div>
            <div
              className="icon-btn flat sidebar-sort has-tooltip"
              data-tooltip={`Sort: ${sortLabel}`}
              style={{ position: 'relative' }}
            >
              <Icon name="sort" />
              <select
                id="sidebar-sort"
                name="sidebar-sort"
                className="sidebar-sort-select"
                aria-label={`Sort library: ${sortLabel}`}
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

      <div
        className="sidebar-list"
        role="list"
        aria-label="Books in your library"
      >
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
