import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { BookCard, BookRow } from '../components/BookItems';
import { Icon } from '../components/Icons';
import { BookMetadataDialog } from '../components/BookMetadataDialog';
import { BrandMark } from '../components/BookCover';
import {
  CollectionsManagerDialog,
  QueueDialog,
} from '../components/CollectionsDialogs';
import {
  LIBRARY_SORT_LABELS,
  filterAndSortLibrary,
} from '../lib/library';
import type { LibrarySortKey } from '../types';

type FilterKey = 'all' | 'reading' | 'listening' | 'finished' | 'collections';

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'reading', label: 'Reading' },
  { key: 'listening', label: 'Listening' },
  { key: 'finished', label: 'Completed' },
  { key: 'collections', label: 'Collections' },
];

export function LibraryPage() {
  const books = useAppStore((s) => s.books);
  const importSample = useAppStore((s) => s.importSample);
  const libraryPrefs = useAppStore((s) => s.libraryPrefs);
  const setLibraryPrefs = useAppStore((s) => s.setLibraryPrefs);
  const collections = useAppStore((s) => s.collections);
  const collectionBooks = useAppStore((s) => s.collectionBooks);
  const queue = useAppStore((s) => s.queue);
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = new URLSearchParams(location.search);

  const urlQuery = searchParams.get('q') ?? '';
  const [search, setSearch] = useState(urlQuery);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [editingBook, setEditingBook] = useState<(typeof books)[number] | null>(null);
  const [collectionsOpen, setCollectionsOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSearch(urlQuery);
  }, [urlQuery]);

  useEffect(() => {
    if (searchParams.get('collections') === '1') setCollectionsOpen(true);
    if (searchParams.get('queue') === '1') setQueueOpen(true);
    if (searchParams.get('focus') === '1') {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search, location.key]);

  const allTags = useMemo(() => {
    const tags = new Set<string>();
    for (const book of books) {
      if (book.collection) tags.add(book.collection);
      for (const tag of book.tags) tags.add(tag);
    }
    return [...tags].sort((a, b) => a.localeCompare(b));
  }, [books]);

  const activeCollection = collections.find(
    (collection) => collection.id === libraryPrefs.collectionId,
  );
  const activeCollectionIds = useMemo(() => {
    if (!activeCollection) return null;
    return new Set(
      collectionBooks
        .filter((entry) => entry.collectionId === activeCollection.id)
        .map((entry) => entry.bookId),
    );
  }, [activeCollection, collectionBooks]);

  const visibleBooks = useMemo(() => {
    const basePrefs = {
      ...libraryPrefs,
      filter:
        filter === 'reading'
          ? ('reading' as const)
          : filter === 'finished'
            ? ('finished' as const)
            : ('all' as const),
    };
    let list = filterAndSortLibrary(books, {
      prefs: basePrefs,
      query: search,
      collectionBookIds: activeCollectionIds,
      tag: activeTag,
    });
    if (filter === 'listening') {
      list = list.filter(
        (book) =>
          book.listenedAt !== null ||
          useAppStore.getState().narration.bookId === book.id,
      );
    } else if (filter === 'collections') {
      const collected = new Set(collectionBooks.map((entry) => entry.bookId));
      list = list.filter(
        (book) =>
          book.tags.length > 0 ||
          Boolean(book.collection) ||
          collected.has(book.id),
      );
    }
    return list;
  }, [books, libraryPrefs, filter, search, activeCollectionIds, activeTag, collectionBooks]);

  const hasActiveFilters =
    search.trim().length > 0 ||
    filter !== 'all' ||
    libraryPrefs.sort !== 'lastRead' ||
    libraryPrefs.collectionId !== null ||
    activeTag !== null;

  const clearFilters = () => {
    setSearch('');
    setFilter('all');
    setActiveTag(null);
    void setLibraryPrefs({ sort: 'lastRead', filter: 'all', collectionId: null });
    if (urlQuery) navigate('/library', { replace: true });
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Your Library</h1>
          <p className="page-subtitle">
            {books.length} book{books.length === 1 ? '' : 's'} · stored on this
            device
          </p>
        </div>
        <div className="empty-actions">
          <Link to="/import" className="btn btn-primary btn-sm">
            <Icon name="plus" size={16} />
            Import PDF
          </Link>
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => void importSample()}
          >
            Try sample PDF
          </button>
        </div>
      </div>

      {books.length === 0 ? (
        <div className="empty-state">
          <BrandMark />
          <h2>No books yet</h2>
          <p>
            Import a text-based or scanned PDF or open the bundled sample to
            build your local reading room.
          </p>
          <div className="empty-actions">
            <Link to="/import" className="btn btn-primary">
              Import a PDF
            </Link>
            <button
              type="button"
              className="btn btn-tonal"
              onClick={() => void importSample()}
            >
              Try sample PDF
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="library-toolbar">
            <div className="field library-search">
              <Icon name="search" size={18} />
              <input
                ref={searchRef}
                type="search"
                name="library-page-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search by title or author"
                aria-label="Search library"
              />
              {search ? (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Clear library search"
                  onClick={() => setSearch('')}
                >
                  <Icon name="close" size={16} />
                </button>
              ) : null}
            </div>
            <div className="segmented" role="group" aria-label="Sort library">
              <label className="sr-only" htmlFor="library-sort">
                Sort by
              </label>
              <select
                id="library-sort"
                className="library-sort-select"
                style={{
                  minHeight: 44,
                  padding: '0 12px',
                  border: 0,
                  background: 'transparent',
                  color: 'var(--text)',
                  fontWeight: 700,
                  fontSize: 13,
                  borderRadius: 8,
                }}
                value={libraryPrefs.sort}
                onChange={(event) =>
                  void setLibraryPrefs({
                    sort: event.target.value as LibrarySortKey,
                  })
                }
              >
                {(Object.keys(LIBRARY_SORT_LABELS) as LibrarySortKey[]).map(
                  (key) => (
                    <option key={key} value={key}>
                      Sort: {LIBRARY_SORT_LABELS[key]}
                    </option>
                  ),
                )}
              </select>
            </div>
            {collections.length > 0 ? (
              <div className="segmented" role="group" aria-label="Filter by collection">
                <label className="sr-only" htmlFor="library-collection">
                  Filter by collection
                </label>
                <select
                  id="library-collection"
                  className="library-sort-select"
                  style={{
                    minHeight: 44,
                    padding: '0 12px',
                    border: 0,
                    background: 'transparent',
                    color: 'var(--text)',
                    fontWeight: 700,
                    fontSize: 13,
                    borderRadius: 8,
                  }}
                  value={libraryPrefs.collectionId ?? ''}
                  onChange={(event) =>
                    void setLibraryPrefs({
                      collectionId: event.target.value || null,
                    })
                  }
                >
                  <option value="">All collections</option>
                  {collections.map((collection) => (
                    <option key={collection.id} value={collection.id}>
                      {collection.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <div className="library-view-toggle" role="group" aria-label="Library view">
              <button
                type="button"
                aria-label="Grid view"
                aria-pressed={view === 'grid'}
                onClick={() => setView('grid')}
              >
                <Icon name="grid" size={18} />
              </button>
              <button
                type="button"
                aria-label="List view"
                aria-pressed={view === 'list'}
                onClick={() => setView('list')}
              >
                <Icon name="list" size={18} />
              </button>
            </div>
          </div>

          <div className="library-filter-row">
            <div
              className="library-filter-chips"
              role="group"
              aria-label="Filter library"
              style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}
            >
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
              <button
                type="button"
                className="chip"
                onClick={() => setCollectionsOpen(true)}
              >
                <Icon name="library" size={14} />
                Manage collections
              </button>
              <button
                type="button"
                className="chip"
                onClick={() => setQueueOpen(true)}
              >
                <Icon name="queue" size={14} />
                Reading queue{queue.length > 0 ? ` (${queue.length})` : ''}
              </button>
            </div>
          </div>

          {allTags.length > 0 ? (
            <div className="tag-filter-row" role="group" aria-label="Filter by tag">
              <span className="muted small">Tags:</span>
              <button
                type="button"
                className="chip chip-sm"
                aria-pressed={activeTag === null}
                onClick={() => setActiveTag(null)}
              >
                All tags
              </button>
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="chip chip-sm"
                  aria-pressed={activeTag === tag}
                  onClick={() => setActiveTag(activeTag === tag ? null : tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          ) : null}

          <div className="library-meta-line">
            <span>
              {hasActiveFilters
                ? `${visibleBooks.length} of ${books.length} books`
                : `Showing ${visibleBooks.length} of ${books.length} book${books.length === 1 ? '' : 's'}`}
            </span>
            {hasActiveFilters ? (
              <button type="button" className="link-btn" onClick={clearFilters}>
                Clear filters
              </button>
            ) : null}
          </div>

          {visibleBooks.length === 0 ? (
            <div className="empty-state">
              <h2>
                {search.trim()
                  ? `No books match “${search.trim()}”`
                  : activeCollection
                    ? 'No books match the selected collection and filter'
                    : `No books match the ${filter} filter`}
              </h2>
              <p>
                Try a different title or author, or clear the search and filter
                to see every book.
              </p>
              <div className="empty-actions">
                <button type="button" className="btn btn-primary" onClick={clearFilters}>
                  Clear search and filters
                </button>
              </div>
            </div>
          ) : view === 'grid' ? (
            <div className="book-grid">
              {visibleBooks.map((book) => (
                <BookCard key={book.id} book={book} onEdit={setEditingBook} />
              ))}
            </div>
          ) : (
            <div className="book-list library-list" role="list">
              {visibleBooks.map((book, index) => (
                <BookRow
                  key={book.id}
                  book={book}
                  index={index}
                  mode="library"
                  onEdit={setEditingBook}
                />
              ))}
            </div>
          )}
        </>
      )}

      <BookMetadataDialog
        book={editingBook}
        open={editingBook !== null}
        onClose={() => setEditingBook(null)}
      />
      <CollectionsManagerDialog
        open={collectionsOpen}
        onClose={() => {
          setCollectionsOpen(false);
          if (searchParams.get('collections') === '1') {
            navigate('/library', { replace: true });
          }
        }}
        onSelectCollection={(collectionId) =>
          void setLibraryPrefs({ collectionId })
        }
      />
      <QueueDialog open={queueOpen} onClose={() => setQueueOpen(false)} />
    </div>
  );
}
