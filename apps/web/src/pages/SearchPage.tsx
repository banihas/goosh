import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  DOCUMENT_FORMATS,
  type DocumentFormat,
} from '../types';
import { useAppStore } from '../state/store';
import { formatLabel } from '../lib/notes';
import { effectiveDocumentTags } from '../lib/knowledge/tags';
import { normalizeFilterValue } from '../lib/search/query';
import {
  ensureSearchIndex,
  getSearchIndexStatus,
  rebuildIndex,
  refreshSearchIndexStatus,
  searchLibrary,
  subscribeSearchIndexStatus,
  type SearchFilters,
  type SearchResponse,
  type SearchResultItem,
} from '../lib/search/api';
import type { SearchMatchRange } from '../lib/search/types';
import { Icon } from '../components/Icons';

const DEBOUNCE_MS = 180;

interface FilterState {
  format: string;
  tag: string;
  collection: string;
}

const EMPTY_FILTERS: FilterState = { format: '', tag: '', collection: '' };

function HighlightedSnippet({
  snippet,
  matches,
}: {
  snippet: string;
  matches: SearchMatchRange[];
}) {
  const ranges = useMemo(() => {
    const clamped = matches
      .map((match) => ({
        start: Math.max(0, Math.min(snippet.length, match.start)),
        end: Math.max(0, Math.min(snippet.length, match.end)),
      }))
      .filter((match) => match.end > match.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: SearchMatchRange[] = [];
    for (const range of clamped) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) {
        last.end = Math.max(last.end, range.end);
      } else {
        merged.push({ ...range });
      }
    }
    return merged;
  }, [snippet, matches]);

  if (ranges.length === 0) return <>{snippet}</>;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) nodes.push(snippet.slice(cursor, range.start));
    nodes.push(<mark key={`mark-${index}`}>{snippet.slice(range.start, range.end)}</mark>);
    cursor = range.end;
  });
  if (cursor < snippet.length) nodes.push(snippet.slice(cursor));
  return <>{nodes}</>;
}

function resultKey(item: SearchResultItem, index: number): string {
  return [
    item.group,
    item.documentId,
    item.paragraphId ?? '',
    item.chapterId ?? '',
    index,
  ].join('|');
}

export function SearchPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const linkRefs = useRef<Array<HTMLAnchorElement | null>>([]);
  const navigate = useNavigate();
  const status = useSyncExternalStore(
    subscribeSearchIndexStatus,
    getSearchIndexStatus,
    getSearchIndexStatus,
  );
  const documents = useAppStore((state) => state.documents);
  const collections = useAppStore((state) => state.collections);

  const [queryInput, setQueryInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    void refreshSearchIndexStatus();
    void ensureSearchIndex();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(queryInput), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  const activeFilters = useMemo<SearchFilters>(() => {
    const next: SearchFilters = {};
    if (filters.format) next.format = filters.format;
    if (filters.tag) next.tag = filters.tag;
    if (filters.collection) next.collection = filters.collection;
    return next;
  }, [filters]);

  const hasFilters = Boolean(filters.format || filters.tag || filters.collection);
  const trimmedDebounced = debouncedQuery.trim();
  const pendingDebounce = queryInput !== debouncedQuery;
  const hasActiveSearch = trimmedDebounced.length > 0 || hasFilters;

  useEffect(() => {
    if (!hasActiveSearch) {
      setResults(null);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let active = true;
    setSearching(true);
    setSearchError(null);
    searchLibrary(debouncedQuery, activeFilters)
      .then((response) => {
        if (!active) return;
        setResults(response);
        setSearching(false);
        setSelected(0);
      })
      .catch((error) => {
        if (!active) return;
        console.warn('Search failed', error);
        setSearching(false);
        setSearchError('Search couldn’t run. Try again.');
      });
    return () => {
      active = false;
    };
  }, [debouncedQuery, activeFilters, hasActiveSearch, retryNonce]);

  const tagOptions = useMemo(() => {
    const tags = new Map<string, string>();
    for (const document of documents) {
      for (const raw of effectiveDocumentTags(document)) {
        const tag = raw.trim();
        if (!tag) continue;
        const key = normalizeFilterValue(tag);
        if (!tags.has(key)) tags.set(key, tag);
      }
    }
    return [...tags.values()].sort((a, b) => a.localeCompare(b));
  }, [documents]);

  const collectionOptions = useMemo(() => {
    const names = new Map<string, string>();
    const add = (raw: string | null | undefined) => {
      const name = raw?.trim();
      if (!name) return;
      const key = name.toLowerCase();
      if (!names.has(key)) names.set(key, name);
    };
    for (const collection of collections) add(collection.name);
    for (const document of documents) add(document.collection);
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  }, [collections, documents]);

  const flatItems = useMemo<SearchResultItem[]>(
    () =>
      results
        ? [
            ...results.groups.notes,
            ...results.groups.documents,
            ...results.groups.passages,
          ]
        : [],
    [results],
  );

  useEffect(() => {
    if (selected >= flatItems.length) {
      setSelected(flatItems.length === 0 ? 0 : flatItems.length - 1);
    }
  }, [flatItems.length, selected]);

  useEffect(() => {
    linkRefs.current[selected]?.scrollIntoView?.({ block: 'nearest' });
  }, [selected, results]);

  const busy = searching || pendingDebounce;
  const countLabel = busy
    ? 'Searching…'
    : results && !results.idle
      ? `${results.total} result${results.total === 1 ? '' : 's'}${
          results.truncated ? ' (showing the top matches)' : ''
        } for “${trimmedDebounced || 'your filters'}”`
      : '';

  const clearQuery = () => {
    setQueryInput('');
    setDebouncedQuery('');
    setSearchError(null);
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (flatItems.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((current) => Math.min(flatItems.length - 1, current + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((current) => Math.max(0, current - 1));
    } else if (event.key === 'Enter') {
      const target = event.target as HTMLElement | null;
      const interactive = target?.closest(
        'a, button, select, textarea, input[type="checkbox"], input[type="radio"]',
      );
      if (target === inputRef.current || !interactive) {
        event.preventDefault();
        const item = flatItems[selected];
        if (item) navigate(item.href);
      }
    }
  };

  const sections = [
    { key: 'notes', title: 'Notes', items: results?.groups.notes ?? [] },
    { key: 'documents', title: 'Documents', items: results?.groups.documents ?? [] },
    { key: 'passages', title: 'Passages', items: results?.groups.passages ?? [] },
  ];
  let flatOffset = 0;
  const sectionOffsets = sections.map((section) => {
    const start = flatOffset;
    flatOffset += section.items.length;
    return { ...section, start };
  });

  return (
    <div className="page search-page" onKeyDown={handleKeyDown}>
      <header className="page-head search-head">
        <div>
          <p className="eyebrow">On this device</p>
          <h1 className="page-title">Search your library</h1>
          <p className="page-subtitle">
            Find notes and PDF passages offline. Search matches ignore case and
            accents, and words match by prefix.
          </p>
        </div>
      </header>

      <section className="search-panel" aria-label="Search the library">
        <div className="search-input-row">
          <label className="field-label search-label" htmlFor="library-search-input">
            Search notes and documents
          </label>
          <div className="search-input-wrap">
            <Icon name="search" size={18} />
            <input
              ref={inputRef}
              id="library-search-input"
              name="library-search"
              className="search-input"
              type="search"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="Try café, “reading room”, or tag:research"
              autoComplete="off"
              spellCheck={false}
              aria-describedby="library-search-hint"
            />
            {queryInput ? (
              <button
                type="button"
                className="icon-btn search-clear"
                aria-label="Clear search query"
                onClick={clearQuery}
              >
                <Icon name="close" size={18} />
              </button>
            ) : null}
          </div>
          <p id="library-search-hint" className="search-hint">
            Quote a phrase (<code>"reading room"</code>) or add filters in the
            query: <code>tag:research</code>, <code>format:markdown</code>,{' '}
            <code>collection:"Reading Room"</code>.
          </p>
        </div>

        <div className="search-filters" role="group" aria-label="Filter results">
          <label className="search-filter">
            <span>Format</span>
            <select
              value={filters.format}
              onChange={(event) =>
                setFilters((current) => ({ ...current, format: event.target.value }))
              }
            >
              <option value="">All formats</option>
              {DOCUMENT_FORMATS.map((format) => (
                <option key={format} value={format}>
                  {formatLabel(format)}
                </option>
              ))}
            </select>
          </label>
          <label className="search-filter">
            <span>Tag</span>
            <select
              value={filters.tag}
              onChange={(event) =>
                setFilters((current) => ({ ...current, tag: event.target.value }))
              }
            >
              <option value="">All tags</option>
              {tagOptions.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </label>
          <label className="search-filter">
            <span>Collection</span>
            <select
              value={filters.collection}
              onChange={(event) =>
                setFilters((current) => ({
                  ...current,
                  collection: event.target.value,
                }))
              }
            >
              <option value="">All collections</option>
              {collectionOptions.map((collection) => (
                <option key={collection} value={collection}>
                  {collection}
                </option>
              ))}
            </select>
          </label>
          {hasFilters ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm search-clear-filters"
              onClick={() => setFilters(EMPTY_FILTERS)}
            >
              Clear filters
            </button>
          ) : null}
        </div>
      </section>

      {status.state === 'indexing' || status.state === 'loading' ? (
        <p className="search-index-status" role="status">
          <Icon name="refresh" size={14} />
          <span>
            Indexing your library
            {status.totalDocuments > 0
              ? ` (${status.indexedDocuments} of ${status.totalDocuments})`
              : ''}
            … Results may update as indexing finishes.
          </span>
        </p>
      ) : null}

      {status.state === 'error' ? (
        <div className="search-index-error" role="alert">
          <div>
            <strong>Local search index needs attention</strong>
            <p>
              {status.error ??
                'The index could not be saved on this device. Free space or check storage permissions, then retry.'}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => {
              void rebuildIndex();
            }}
          >
            Retry indexing
          </button>
        </div>
      ) : null}

      <p className="search-count" role="status" aria-live="polite">
        {countLabel}
      </p>

      {searchError ? (
        <div className="search-inline-error" role="alert">
          <span>{searchError}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              void refreshSearchIndexStatus();
              setRetryNonce((value) => value + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : null}

      {!hasActiveSearch && !pendingDebounce ? (
        <section className="search-empty" aria-labelledby="search-idle-title">
          <Icon name="search" size={28} />
          <h2 id="search-idle-title">Search across every note and PDF</h2>
          <p>
            Everything is indexed on this device. Nothing is uploaded, and no
            account is needed.
          </p>
          <ul className="search-examples">
            <li>
              <code>café</code> finds café and cafe, and <code>caf</code> also
              finds cafeteria.
            </li>
            <li>
              <code>&quot;reading room&quot;</code> finds the exact phrase; words
              outside quotes are combined with AND.
            </li>
            <li>
              <code>tag:research format:markdown</code> narrows to matching
              notes and documents.
            </li>
          </ul>
        </section>
      ) : null}

      {hasActiveSearch && results && results.total === 0 && !busy && !searchError ? (
        <section className="search-empty" aria-labelledby="search-no-results-title">
          <Icon name="file-text" size={28} />
          <h2 id="search-no-results-title">No matches found</h2>
          <p>
            Try fewer words, a shorter prefix, or remove a filter. Check that
            the document is still in your library.
          </p>
        </section>
      ) : null}

      {hasActiveSearch && results && results.total > 0 ? (
        <div className="search-groups" aria-label="Search results">
          {sectionOffsets.map((section) =>
            section.items.length > 0 ? (
              <section
                key={section.key}
                className="search-group"
                aria-labelledby={`search-group-${section.key}`}
              >
                <h2
                  id={`search-group-${section.key}`}
                  className="search-group-title"
                >
                  {section.title}
                  <span className="search-group-count">{section.items.length}</span>
                </h2>
                <ul className="search-results">
                  {section.items.map((item, index) => {
                    const flatIndex = section.start + index;
                    const isSelected = flatIndex === selected;
                    const context =
                      item.chapterTitle ||
                      item.collection ||
                      (item.tags.length > 0 ? item.tags.slice(0, 3).join(' · ') : '');
                    return (
                      <li key={resultKey(item, flatIndex)}>
                        <Link
                          ref={(node) => {
                            linkRefs.current[flatIndex] = node;
                          }}
                          to={item.href}
                          className={`search-result${isSelected ? ' is-selected' : ''}`}
                          aria-current={isSelected ? 'true' : undefined}
                          data-result-index={flatIndex}
                          onMouseEnter={() => setSelected(flatIndex)}
                          onFocus={() => setSelected(flatIndex)}
                        >
                          <span className="search-result-head">
                            <span className="search-result-title">{item.title}</span>
                            <span className="format-badge">
                              {formatLabel(item.format as DocumentFormat) || item.format}
                            </span>
                          </span>
                          {context ? (
                            <span className="search-result-context">{context}</span>
                          ) : null}
                          {item.snippet ? (
                            <span className="search-result-snippet">
                              <HighlightedSnippet
                                snippet={item.snippet}
                                matches={item.matches}
                              />
                            </span>
                          ) : null}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null,
          )}
        </div>
      ) : null}
    </div>
  );
}

export default SearchPage;
