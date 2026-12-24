import {
  DEFAULT_LIBRARY_PREFS,
  type Document,
  type Collection,
  type LibraryPrefs,
  type LibraryFilterKey,
  type LibrarySortKey,
  type ReadingQueueItem,
} from '../types';

export const LIBRARY_SORT_LABELS: Record<LibrarySortKey, string> = {
  lastRead: 'Last read',
  added: 'Recently added',
  title: 'Title A-Z',
  author: 'Author A-Z',
  unfinished: 'Unfinished first',
};

export const LIBRARY_FILTER_LABELS: Record<LibraryFilterKey, string> = {
  all: 'All',
  reading: 'Reading',
  finished: 'Completed',
};

const SORT_KEYS: LibrarySortKey[] = [
  'lastRead',
  'added',
  'title',
  'author',
  'unfinished',
];
const FILTER_KEYS: LibraryFilterKey[] = ['all', 'reading', 'finished'];

export function decodeLibraryPrefs(raw: unknown): LibraryPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_LIBRARY_PREFS };
  const map = raw as Record<string, unknown>;
  const sort = SORT_KEYS.includes(map.sort as LibrarySortKey)
    ? (map.sort as LibrarySortKey)
    : DEFAULT_LIBRARY_PREFS.sort;
  const filter = FILTER_KEYS.includes(map.filter as LibraryFilterKey)
    ? (map.filter as LibraryFilterKey)
    : DEFAULT_LIBRARY_PREFS.filter;
  const collectionId =
    typeof map.collectionId === 'string' && map.collectionId.length > 0
      ? map.collectionId
      : null;
  return { sort, filter, collectionId };
}

export function encodeLibraryPrefs(prefs: LibraryPrefs): string {
  const normalized: LibraryPrefs = {
    sort: prefs.sort ?? 'lastRead',
    filter: prefs.filter ?? 'all',
    collectionId: prefs.collectionId || null,
  };
  if (
    normalized.sort === 'lastRead' &&
    normalized.filter === 'all' &&
    normalized.collectionId === null
  ) {
    return '{}';
  }
  return JSON.stringify({
    sort: normalized.sort,
    filter: normalized.filter,
    ...(normalized.collectionId ? { collectionId: normalized.collectionId } : {}),
  });
}

export interface LibraryQueryOptions {
  prefs: LibraryPrefs;
  query?: string;
  /** Collection id -> book ids, or a Set of book ids for the active collection. */
  collectionDocumentIds?: Set<string> | null;
  tag?: string | null;
}

export function filterAndSortLibrary(
  documents: Document[],
  options: LibraryQueryOptions,
): Document[] {
  const { prefs, collectionDocumentIds = null, tag = null } = options;
  const needle = (options.query ?? '').trim().toLowerCase();
  const filtered = documents.filter((book) => {
    if ((book.deletedAt ?? null) !== null) return false;
    if (collectionDocumentIds && !collectionDocumentIds.has(book.id)) return false;
    if (tag) {
      if (book.collection !== tag && !book.tags.includes(tag)) return false;
    }
    const finished = book.finished === true || book.progressPercent >= 100;
    if (prefs.filter === 'reading') {
      if (finished || book.progressPercent <= 0) return false;
    } else if (prefs.filter === 'finished') {
      if (!finished) return false;
    }
    if (needle) {
      const haystack =
        `${book.title} ${book.author} ${book.description} ${book.tags.join(' ')} ${book.collection ?? ''} ${book.content ?? ''}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  });

  const titleCompare = (a: Document, b: Document) =>
    a.title.toLowerCase().localeCompare(b.title.toLowerCase()) ||
    a.createdAt - b.createdAt;
  const recent = (book: Document) => book.lastOpenedAt ?? book.createdAt;

  return [...filtered].sort((a, b) => {
    switch (prefs.sort) {
      case 'added':
        return b.createdAt - a.createdAt;
      case 'title':
        return titleCompare(a, b);
      case 'author':
        return (
          a.author.toLowerCase().localeCompare(b.author.toLowerCase()) ||
          titleCompare(a, b)
        );
      case 'unfinished': {
        const aFinished = a.finished === true || a.progressPercent >= 100;
        const bFinished = b.finished === true || b.progressPercent >= 100;
        if (aFinished !== bFinished) return aFinished ? 1 : -1;
        return recent(b) - recent(a);
      }
      case 'lastRead':
      default:
        return recent(b) - recent(a) || b.createdAt - a.createdAt;
    }
  });
}

export function validateCollectionName(
  collections: Collection[],
  rawName: string,
  editingId?: string,
): { error: string | null; name: string } {
  const name = rawName.trim();
  if (!name) return { error: 'Name cannot be empty', name };
  const duplicate = collections.some(
    (collection) =>
      collection.id !== editingId &&
      collection.name.trim().toLowerCase() === name.toLowerCase(),
  );
  if (duplicate) {
    return { error: 'A collection with this name already exists', name };
  }
  return { error: null, name };
}

export function normalizeQueueOrder(
  items: ReadingQueueItem[],
  orderedIds?: string[],
): ReadingQueueItem[] {
  const existing = new Map(items.map((item) => [item.documentId, item]));
  const seen = new Set<string>();
  const ordered: ReadingQueueItem[] = [];
  if (orderedIds) {
    for (const id of orderedIds) {
      const item = existing.get(id);
      if (!item || seen.has(id)) continue;
      seen.add(id);
      ordered.push(item);
    }
  }
  for (const item of [...items].sort((a, b) => a.position - b.position)) {
    if (seen.has(item.documentId)) continue;
    seen.add(item.documentId);
    ordered.push(item);
  }
  return ordered.map((item, index) => ({ ...item, position: index }));
}
