import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { BookCard, BookRow } from '../components/BookItems';
import { Icon } from '../components/Icons';
import { BookMetadataDialog } from '../components/BookMetadataDialog';
import { BrandMark } from '../components/BookCover';
import { Modal, ShowMore } from '../components/ui';
import {
  CollectionsManagerDialog,
  QueueDialog,
} from '../components/CollectionsDialogs';
import {
  LIBRARY_SORT_LABELS,
  filterAndSortLibrary,
} from '../lib/library';
import type { LibrarySortKey } from '../types';

type FilterKey = 'all' | 'reading' | 'listening' | 'finished';

const LIBRARY_PAGE_SIZE = 48;

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'reading', label: 'Reading' },
  { key: 'listening', label: 'Listening' },
  { key: 'finished', label: 'Completed' },
];

export function LibraryPage() {
  const documents = useAppStore((s) => s.documents);
  const importSample = useAppStore((s) => s.importSample);
  const createNote = useAppStore((s) => s.createNote);
  const deleteDocument = useAppStore((s) => s.deleteDocument);
  const libraryPrefs = useAppStore((s) => s.libraryPrefs);
  const setLibraryPrefs = useAppStore((s) => s.setLibraryPrefs);
  const collections = useAppStore((s) => s.collections);
  const collectionDocuments = useAppStore((s) => s.collectionDocuments);
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = new URLSearchParams(location.search);

  const urlQuery = searchParams.get('q') ?? '';
  const [filter, setFilter] = useState<FilterKey>('all');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [editingBook, setEditingBook] = useState<(typeof documents)[number] | null>(null);
  const [deletingDocument, setDeletingDocument] = useState<
    (typeof documents)[number] | null
  >(null);
  const [collectionsOpen, setCollectionsOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(LIBRARY_PAGE_SIZE);

  useEffect(() => {
    if (searchParams.get('collections') === '1') setCollectionsOpen(true);
    if (searchParams.get('queue') === '1') setQueueOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search, location.key]);

  const allTags = useMemo(() => {
    const tags = new Set<string>();
    for (const book of documents) {
      if (book.collection) tags.add(book.collection);
      for (const tag of book.tags) tags.add(tag);
    }
    return [...tags].sort((a, b) => a.localeCompare(b));
  }, [documents]);

  const activeCollection = collections.find(
    (collection) => collection.id === libraryPrefs.collectionId,
  );
  const activeCollectionIds = useMemo(() => {
    if (!activeCollection) return null;
    return new Set(
      collectionDocuments
        .filter((entry) => entry.collectionId === activeCollection.id)
        .map((entry) => entry.documentId),
    );
  }, [activeCollection, collectionDocuments]);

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
    let list = filterAndSortLibrary(documents, {
      prefs: basePrefs,
      query: urlQuery,
      collectionDocumentIds: activeCollectionIds,
      tag: activeTag,
    });
    if (filter === 'listening') {
      list = list.filter(
        (book) =>
          book.listenedAt !== null ||
          useAppStore.getState().narration.documentId === book.id,
      );
    }
    return list;
  }, [documents, libraryPrefs, filter, urlQuery, activeCollectionIds, activeTag]);

  useEffect(() => {
    setVisibleCount(LIBRARY_PAGE_SIZE);
  }, [
    documents.length,
    libraryPrefs.sort,
    libraryPrefs.filter,
    libraryPrefs.collectionId,
    activeTag,
    filter,
    urlQuery,
    view,
  ]);

  const visiblePage = visibleBooks.slice(0, visibleCount);

  const hasActiveFilters =
    urlQuery.trim().length > 0 ||
    filter !== 'all' ||
    libraryPrefs.sort !== 'lastRead' ||
    libraryPrefs.collectionId !== null ||
    activeTag !== null;

  const handleNewNote = async () => {
    const id = await createNote({});
    navigate(`/note/${id}`);
  };

  const clearFilters = () => {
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
            {documents.length} document{documents.length === 1 ? '' : 's'} · stored on
            this device
          </p>
        </div>
        <div className="empty-actions">
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => void handleNewNote()}
          >
            <Icon name="note" size={16} />
            New note
          </button>
          <Link to="/publish" className="btn btn-tonal btn-sm">
            <Icon name="upload" size={16} />
            Publish
          </Link>
          <Link to="/import" className="btn btn-primary btn-sm">
            <Icon name="plus" size={16} />
            Import &amp; capture
          </Link>
        </div>
      </div>

      {documents.length === 0 ? (
        <div className="empty-state">
          <BrandMark />
          <h2>No documents yet</h2>
          <p>
            Import PDF, Markdown, text, HTML, EPUB, DOCX or images (with OCR),
            create a Markdown note, or open the bundled sample to build your
            local knowledge library.
          </p>
          <div className="empty-actions">
            <button
              type="button"
              className="btn btn-tonal"
              onClick={() => void handleNewNote()}
            >
              <Icon name="note" size={16} />
              New note
            </button>
            <Link to="/import" className="btn btn-primary">
              Import or capture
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
            <div className="segmented" role="group" aria-label="Sort library">
              <label className="sr-only" htmlFor="library-sort">
                Sort by
              </label>
              <select
                id="library-sort"
                className="library-sort-select"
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

          <div className="library-meta-line" aria-live="polite">
            <span>
              {hasActiveFilters
                ? `${visibleBooks.length} of ${documents.length} documents`
                : `Showing ${visibleBooks.length} of ${documents.length} document${documents.length === 1 ? '' : 's'}`}
            </span>
            <div className="library-meta-actions">
              {hasActiveFilters ? (
                <button type="button" className="link-btn" onClick={clearFilters}>
                  Clear filters
                </button>
              ) : null}
            </div>
          </div>

          {visibleBooks.length === 0 ? (
            <div className="empty-state">
              <h2>
                {urlQuery.trim()
                  ? `No documents match “${urlQuery.trim()}”`
                  : activeCollection
                    ? 'No documents match the selected collection and filter'
                    : `No documents match the ${filter} filter`}
              </h2>
              <p>
                Try a different title or author, or clear the search and filter
                to see every document.
              </p>
              <div className="empty-actions">
                <button type="button" className="btn btn-primary" onClick={clearFilters}>
                  Clear search and filters
                </button>
              </div>
            </div>
          ) : view === 'grid' ? (
            <>
              <div className="book-grid">
                {visiblePage.map((book) => (
                  <BookCard
                    key={book.id}
                    book={book}
                    onEdit={setEditingBook}
                    onDelete={setDeletingDocument}
                  />
                ))}
              </div>
              <ShowMore
                shown={visiblePage.length}
                total={visibleBooks.length}
                noun={visibleBooks.length === 1 ? 'document' : 'documents'}
                onMore={() =>
                  setVisibleCount((count) =>
                    Math.min(visibleBooks.length, count + LIBRARY_PAGE_SIZE),
                  )
                }
              />
            </>
          ) : (
            <>
              <div className="book-list library-list" role="list">
                {visiblePage.map((book, index) => (
                  <BookRow
                    key={book.id}
                    book={book}
                    index={index}
                    mode="library"
                    onEdit={setEditingBook}
                    onDelete={setDeletingDocument}
                  />
                ))}
              </div>
              <ShowMore
                shown={visiblePage.length}
                total={visibleBooks.length}
                noun={visibleBooks.length === 1 ? 'document' : 'documents'}
                onMore={() =>
                  setVisibleCount((count) =>
                    Math.min(visibleBooks.length, count + LIBRARY_PAGE_SIZE),
                  )
                }
              />
            </>
          )}
        </>
      )}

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
