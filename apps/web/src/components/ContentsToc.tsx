import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { TocEntry } from '../types';
import { Icon } from './Icons';
import { TocEntryRow } from './TocEntryRow';

export interface ContentsTocProps {
  tocItems: TocEntry[];
  activeTocId: string | null;
  onNavigate: (entry: TocEntry) => void;
}

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase();
}

export function ContentsToc({
  tocItems,
  activeTocId,
  onNavigate,
}: ContentsTocProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const normalizedQuery = normalizeSearchText(query.trim());
  const filtering = normalizedQuery.length > 0;
  const filteredItems = useMemo(
    () =>
      filtering
        ? tocItems.filter((entry) =>
            normalizeSearchText(entry.title).includes(normalizedQuery),
          )
        : tocItems,
    [filtering, normalizedQuery, tocItems],
  );
  const countLabel = filtering
    ? `${filteredItems.length} of ${tocItems.length} entries`
    : `${tocItems.length} entries`;

  const clearSearch = () => {
    setQuery('');
    inputRef.current?.focus();
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && query.length > 0) {
      event.preventDefault();
      clearSearch();
    }
  };

  return (
    <div className="contents-toc">
      <div className="contents-search">
        <label className="sr-only" htmlFor={inputId}>
          Search contents
        </label>
        <div className="contents-search-field">
          <Icon name="search" size={16} />
          <input
            id={inputId}
            ref={inputRef}
            type="search"
            className="contents-search-input"
            name="contents-search"
            value={query}
            placeholder="Search contents"
            aria-label="Search contents"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
          />
          {query.length > 0 ? (
            <button
              type="button"
              className="icon-btn contents-search-clear"
              aria-label="Clear contents search"
              onClick={clearSearch}
            >
              <Icon name="close" size={16} />
            </button>
          ) : null}
        </div>
        <span
          className="contents-search-count"
          role="status"
          aria-live="polite"
        >
          {countLabel}
        </span>
      </div>
      {filteredItems.length > 0 ? (
        <div className="context-toc">
          {filteredItems.map((entry) => (
            <TocEntryRow
              key={entry.id}
              title={entry.title}
              depth={entry.depth}
              active={entry.id === activeTocId}
              onNavigate={() => onNavigate(entry)}
            />
          ))}
        </div>
      ) : (
        <p className="contents-search-empty muted small" role="status">
          {tocItems.length === 0
            ? 'No contents entries.'
            : `No entries match “${query.trim()}”.`}
        </p>
      )}
    </div>
  );
}
