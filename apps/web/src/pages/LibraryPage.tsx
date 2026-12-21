import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Book } from '../types';
import { useAppStore } from '../state/store';
import { BookCard, BookRow } from '../components/BookItems';
import { Icon } from '../components/Icons';
import { BookMetadataDialog } from '../components/BookMetadataDialog';
import { BrandMark } from '../components/BookCover';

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

export function LibraryPage() {
  const books = useAppStore((s) => s.books);
  const importSample = useAppStore((s) => s.importSample);
  const location = useLocation();
  const navigate = useNavigate();

  const urlQuery = new URLSearchParams(location.search).get('q') ?? '';
  const [search, setSearch] = useState(urlQuery);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [sort, setSort] = useState<SortKey>('recent');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [editingBook, setEditingBook] = useState<Book | null>(null);

  useEffect(() => {
    setSearch(urlQuery);
  }, [urlQuery]);

  const allTags = useMemo(() => {
    const tags = new Set<string>();
    for (const book of books) {
      if (book.collection) tags.add(book.collection);
      for (const tag of book.tags) tags.add(tag);
    }
    return [...tags].sort((a, b) => a.localeCompare(b));
  }, [books]);

  const visibleBooks = useMemo(() => {
    const needle = search.trim().toLowerCase();
    let list = books.filter((book) => {
      if (needle) {
        const haystack = `${book.title} ${book.author} ${book.description} ${book.tags.join(' ')} ${book.collection ?? ''}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      if (activeTag) {
        if (book.collection !== activeTag && !book.tags.includes(activeTag)) {
          return false;
        }
      }
      if (filter === 'reading') return book.progressPercent > 0;
      if (filter === 'listening') return book.listenedAt !== null;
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
  }, [books, search, filter, sort, activeTag]);

  const hasActiveFilters =
    search.trim().length > 0 ||
    filter !== 'all' ||
    sort !== 'recent' ||
    activeTag !== null;

  const clearFilters = () => {
    setSearch('');
    setFilter('all');
    setSort('recent');
    setActiveTag(null);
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
            Import a text-based PDF or open the bundled sample to build your
            local reading room.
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
                type="search"
                name="library-page-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search your library"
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
            <div
              className="segmented"
              role="group"
              aria-label="Sort library"
            >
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
                value={sort}
                onChange={(event) => setSort(event.target.value as SortKey)}
              >
                {SORTS.map((option) => (
                  <option key={option.key} value={option.key}>
                    Sort: {option.label}
                  </option>
                ))}
              </select>
            </div>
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
              Showing {visibleBooks.length} of {books.length} book
              {books.length === 1 ? '' : 's'}
            </span>
            {hasActiveFilters ? (
              <button
                type="button"
                className="link-btn"
                onClick={clearFilters}
              >
                Clear filters
              </button>
            ) : null}
          </div>

          {visibleBooks.length === 0 ? (
            <div className="empty-state">
              <h2>No books match those filters</h2>
              <p>
                Try a different search term or clear your filters to see the
                whole library.
              </p>
              <div className="empty-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={clearFilters}
                >
                  Clear filters
                </button>
              </div>
            </div>
          ) : view === 'grid' ? (
            <div className="book-grid">
              {visibleBooks.map((book) => (
                <BookCard
                  key={book.id}
                  book={book}
                  onEdit={setEditingBook}
                />
              ))}
            </div>
          ) : (
            <div className="library-list" role="list" aria-label="Library list">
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
    </div>
  );
}
