import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { TocEntry } from '../types';
import { Icon } from './Icons';
import { TocEntryRow } from './TocEntryRow';

export interface ContentsTocProps {
  tocItems: TocEntry[];
  activeTocId: string | null;
  onNavigate: (entry: TocEntry) => void;
}

interface TocNode {
  entry: TocEntry;
  children: TocNode[];
}

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase();
}

function buildTocTree(tocItems: TocEntry[]): {
  roots: TocNode[];
  byId: Map<string, TocEntry>;
} {
  const byId = new Map(tocItems.map((entry) => [entry.id, entry]));
  const nodes = new Map<string, TocNode>(
    tocItems.map((entry) => [entry.id, { entry, children: [] }]),
  );
  const roots: TocNode[] = [];
  // Legacy EPUB TOCs store depth without parentId; infer parents from the
  // depth sequence when no explicit parent links exist.
  const inferFromDepth = tocItems.every((entry) => entry.parentId === null);
  const depthStack: TocEntry[] = [];
  for (const entry of tocItems) {
    const node = nodes.get(entry.id);
    if (!node) continue;
    let parent = entry.parentId ? nodes.get(entry.parentId) : undefined;
    if (!parent && inferFromDepth && entry.depth > 0) {
      while (
        depthStack.length > 0 &&
        depthStack[depthStack.length - 1].depth >= entry.depth
      ) {
        depthStack.pop();
      }
      const candidate = depthStack[depthStack.length - 1];
      if (candidate && candidate.id !== entry.id) {
        parent = nodes.get(candidate.id);
      }
    }
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
    depthStack.push(entry);
  }
  return { roots, byId };
}

export function ContentsToc({
  tocItems,
  activeTocId,
  onNavigate,
}: ContentsTocProps) {
  const inputId = useId();
  const groupIdPrefix = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [expandedOverrides, setExpandedOverrides] = useState<
    Record<string, boolean>
  >({});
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
  const { roots, byId } = useMemo(() => buildTocTree(tocItems), [tocItems]);
  const activeAncestorIds = useMemo(() => {
    const ids = new Set<string>();
    let cursor = activeTocId ? byId.get(activeTocId) : undefined;
    while (cursor && !ids.has(cursor.id)) {
      ids.add(cursor.id);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return ids;
  }, [activeTocId, byId]);
  const activeAncestorKey = useMemo(
    () => [...activeAncestorIds].sort().join('|'),
    [activeAncestorIds],
  );

  // A manual collapse of the active group is respected until the active entry
  // changes; then the new active path returns to its default expanded state.
  useEffect(() => {
    if (!activeTocId) return;
    setExpandedOverrides((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const id of activeAncestorKey ? activeAncestorKey.split('|') : []) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [activeTocId, activeAncestorKey]);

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

  const toggleGroup = (id: string, expanded: boolean) => {
    setExpandedOverrides((previous) => ({ ...previous, [id]: !expanded }));
  };

  const renderNode = (node: TocNode): ReactNode => {
    const { entry, children } = node;
    const active = entry.id === activeTocId;
    if (children.length === 0) {
      return (
        <TocEntryRow
          key={entry.id}
          title={entry.title}
          depth={entry.depth}
          active={active}
          onNavigate={() => onNavigate(entry)}
        />
      );
    }
    const expanded =
      expandedOverrides[entry.id] ?? activeAncestorIds.has(entry.id);
    const controlsId = `${groupIdPrefix}-${entry.id}`;
    return (
      <div className="toc-group" key={entry.id}>
        <div className="toc-row toc-group-row">
          <button
            type="button"
            className="toc-disclosure"
            aria-expanded={expanded}
            aria-controls={controlsId}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${entry.title}`}
            title={`${expanded ? 'Collapse' : 'Expand'} ${entry.title}`}
            onClick={() => toggleGroup(entry.id, expanded)}
          >
            <Icon
              name={expanded ? 'chevron-down' : 'chevron-right'}
              size={14}
            />
          </button>
          <button
            type="button"
            className={`toc-link ${active ? 'active' : ''}`}
            data-depth={Math.min(2, entry.depth)}
            aria-current={active ? 'location' : undefined}
            onClick={() => onNavigate(entry)}
          >
            {entry.title}
          </button>
        </div>
        {expanded ? (
          <div
            className="toc-children"
            id={controlsId}
            role="group"
            aria-label={entry.title}
          >
            {children.map(renderNode)}
          </div>
        ) : null}
      </div>
    );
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
        filtering ? (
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
          <div className="context-toc">
            {roots.map(renderNode)}
          </div>
        )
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
