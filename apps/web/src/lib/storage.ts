import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { isTauriRuntime } from './platform';
import * as tauriDb from './storageTauri';
import type {
  Book,
  Bookmark,
  CachedTtsAudio,
  Collection,
  CollectionBook,
  Figure,
  Highlight,
  ReadingPosition,
  ReadingQueueItem,
  StoredChapter,
  StudyAssessment,
  StudyAttempt,
  SyncState,
} from '../types';
import {
  sortReviewCardsByDue,
  sortReviewEvents,
  type StudyReviewCard,
  type StudyReviewEvent,
} from './study/srs';

export const DB_NAME = 'goosh-web';
export const DB_VERSION = 4;

interface GooshDbSchema extends DBSchema {
  books: { key: string; value: Book };
  chapters: {
    key: string;
    value: StoredChapter;
    indexes: { byBook: string };
  };
  figures: {
    key: string;
    value: Figure;
    indexes: { byBook: string };
  };
  positions: {
    key: string;
    value: ReadingPosition;
    indexes: { byBook: string };
  };
  bookmarks: {
    key: string;
    value: Bookmark;
    indexes: { byBook: string };
  };
  highlights: {
    key: string;
    value: Highlight;
    indexes: { byBook: string };
  };
  settings: { key: string; value: { key: string; value: unknown } };
  audioCache: {
    key: string;
    value: CachedTtsAudio;
    indexes: { byBook: string };
  };
  collections: { key: string; value: Collection };
  collectionBooks: {
    key: string;
    value: CollectionBook;
    indexes: { byBook: string; byCollection: string };
  };
  readingQueue: { key: string; value: ReadingQueueItem };
  assessments: {
    key: string;
    value: StudyAssessment;
    indexes: { byBook: string };
  };
  assessmentAttempts: {
    key: string;
    value: StudyAttempt;
    indexes: { byBook: string; byAssessment: string };
  };
  studyReviewCards: {
    key: string;
    value: StudyReviewCard;
    indexes: { byBook: string; byAssessment: string; byDue: number };
  };
  studyReviewEvents: {
    key: string;
    value: StudyReviewEvent;
    indexes: { byBook: string; byCard: string };
  };
}

export type GooshDb = IDBPDatabase<GooshDbSchema>;

let dbPromise: Promise<GooshDb> | null = null;

export function openGooshDb(): Promise<GooshDb> {
  if (isTauriRuntime()) {
    // SQLite-backed shim implements the IndexedDB transaction subset used by
    // backup restore; regular storage functions dispatch to typed commands.
    return tauriDb.openTauriDbShim() as Promise<GooshDb>;
  }
  if (!dbPromise) {
    dbPromise = openDB<GooshDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('books')) {
          db.createObjectStore('books', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('chapters')) {
          const store = db.createObjectStore('chapters', { keyPath: 'id' });
          store.createIndex('byBook', 'bookId');
        }
        if (!db.objectStoreNames.contains('figures')) {
          const store = db.createObjectStore('figures', { keyPath: 'id' });
          store.createIndex('byBook', 'bookId');
        }
        if (!db.objectStoreNames.contains('positions')) {
          const store = db.createObjectStore('positions', { keyPath: 'id' });
          store.createIndex('byBook', 'bookId');
        }
        if (!db.objectStoreNames.contains('bookmarks')) {
          const store = db.createObjectStore('bookmarks', { keyPath: 'id' });
          store.createIndex('byBook', 'bookId');
        }
        if (!db.objectStoreNames.contains('highlights')) {
          const store = db.createObjectStore('highlights', { keyPath: 'id' });
          store.createIndex('byBook', 'bookId');
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('audioCache')) {
          const store = db.createObjectStore('audioCache', { keyPath: 'cacheKey' });
          store.createIndex('byBook', 'bookId');
        }
        if (!db.objectStoreNames.contains('collections')) {
          db.createObjectStore('collections', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('collectionBooks')) {
          const store = db.createObjectStore('collectionBooks', { keyPath: 'id' });
          store.createIndex('byBook', 'bookId');
          store.createIndex('byCollection', 'collectionId');
        }
        if (!db.objectStoreNames.contains('readingQueue')) {
          db.createObjectStore('readingQueue', { keyPath: 'bookId' });
        }
        if (!db.objectStoreNames.contains('assessments')) {
          const store = db.createObjectStore('assessments', { keyPath: 'id' });
          store.createIndex('byBook', 'bookId');
        }
        if (!db.objectStoreNames.contains('assessmentAttempts')) {
          const store = db.createObjectStore('assessmentAttempts', {
            keyPath: 'id',
          });
          store.createIndex('byBook', 'bookId');
          store.createIndex('byAssessment', 'assessmentId');
        }
        if (!db.objectStoreNames.contains('studyReviewCards')) {
          const store = db.createObjectStore('studyReviewCards', {
            keyPath: 'id',
          });
          store.createIndex('byBook', 'bookId');
          store.createIndex('byAssessment', 'assessmentId');
          store.createIndex('byDue', 'dueAt');
        }
        if (!db.objectStoreNames.contains('studyReviewEvents')) {
          const store = db.createObjectStore('studyReviewEvents', {
            keyPath: 'id',
          });
          store.createIndex('byBook', 'bookId');
          store.createIndex('byCard', 'cardId');
        }
      },
    });
  }
  return dbPromise;
}

/** Test helper: closes and deletes the database. */
export async function resetGooshDb(): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.resetGooshDb(); return; }
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const request = indexedDB.deleteDatabase(DB_NAME);
  request.onsuccess = () => resolve();
  request.onerror = () => reject(request.error);
  request.onblocked = () => resolve();
  await promise;
}

export async function listBooks(): Promise<Book[]> {
  if (isTauriRuntime()) { return tauriDb.listBooks(); }
  const db = await openGooshDb();
  const books = await db.getAll('books');
  return books
    .filter((book) => (book.deletedAt ?? null) === null)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Includes tombstone rows waiting to be pushed to sync. */
export async function listBooksIncludingDeleted(): Promise<Book[]> {
  if (isTauriRuntime()) { return tauriDb.listBooksIncludingDeleted(); }
  const db = await openGooshDb();
  const books = await db.getAll('books');
  return books.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getBook(id: string): Promise<Book | undefined> {
  if (isTauriRuntime()) { return tauriDb.getBook(id); }
  const db = await openGooshDb();
  return db.get('books', id);
}

export async function putBook(book: Book): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putBook(book); return; }
  const db = await openGooshDb();
  await db.put('books', book);
}

export async function putBookDetails(
  book: Book,
  chapters: StoredChapter[],
  figures: Figure[],
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putBookDetails(book, chapters, figures); return; }
  const db = await openGooshDb();
  const tx = db.transaction(['books', 'chapters', 'figures'], 'readwrite');
  const bookStore = tx.objectStore('books');
  const chapterStore = tx.objectStore('chapters');
  const figureStore = tx.objectStore('figures');
  // Queue every write before awaiting so IndexedDB handles them in one
  // pipelined transaction instead of one microtask round-trip per row.
  const writes: Array<Promise<unknown>> = [bookStore.put(book)];
  for (const chapter of chapters) writes.push(chapterStore.put(chapter));
  for (const figure of figures) writes.push(figureStore.put(figure));
  await Promise.all(writes);
  await tx.done;
}

export async function getChapters(bookId: string): Promise<StoredChapter[]> {
  if (isTauriRuntime()) { return tauriDb.getChapters(bookId); }
  const db = await openGooshDb();
  const chapters = await db.getAllFromIndex('chapters', 'byBook', bookId);
  return chapters.sort((a, b) => a.orderIndex - b.orderIndex);
}

export async function getFigures(bookId: string): Promise<Figure[]> {
  if (isTauriRuntime()) { return tauriDb.getFigures(bookId); }
  const db = await openGooshDb();
  const figures = await db.getAllFromIndex('figures', 'byBook', bookId);
  return figures.sort((a, b) => a.orderIndex - b.orderIndex);
}

export function positionId(bookId: string, kind: 'reading' | 'listening'): string {
  return `${bookId}:${kind}`;
}

export async function getPosition(
  bookId: string,
  kind: 'reading' | 'listening',
): Promise<ReadingPosition | null> {
  if (isTauriRuntime()) { return tauriDb.getPosition(bookId, kind); }
  const db = await openGooshDb();
  return (await db.get('positions', positionId(bookId, kind))) ?? null;
}

export async function putPosition(position: ReadingPosition): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putPosition(position); return; }
  const db = await openGooshDb();
  await db.put('positions', position);
}

export async function listBookmarks(bookId: string): Promise<Bookmark[]> {
  if (isTauriRuntime()) { return tauriDb.listBookmarks(bookId); }
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex('bookmarks', 'byBook', bookId);
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function putBookmark(bookmark: Bookmark): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putBookmark(bookmark); return; }
  const db = await openGooshDb();
  await db.put('bookmarks', bookmark);
}

export async function deleteBookmark(id: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.deleteBookmark(id); return; }
  const db = await openGooshDb();
  await db.delete('bookmarks', id);
}

export async function listHighlights(bookId: string): Promise<Highlight[]> {
  if (isTauriRuntime()) { return tauriDb.listHighlights(bookId); }
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex('highlights', 'byBook', bookId);
  return rows
    .filter((row) => (row.deletedAt ?? null) === null)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export async function listPositions(): Promise<ReadingPosition[]> {
  if (isTauriRuntime()) {
    return tauriDb.listPositions();
  }
  const db = await openGooshDb();
  return db.getAll('positions');
}

export async function getHighlight(id: string): Promise<Highlight | undefined> {
  if (isTauriRuntime()) {
    return tauriDb.getHighlight(id);
  }
  const db = await openGooshDb();
  return db.get('highlights', id);
}

export async function listAllHighlights(): Promise<Highlight[]> {
  if (isTauriRuntime()) {
    return tauriDb.listAllHighlights();
  }
  const db = await openGooshDb();
  return db.getAll('highlights');
}

export async function putHighlight(highlight: Highlight): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putHighlight(highlight); return; }
  const db = await openGooshDb();
  await db.put('highlights', highlight);
}

export async function deleteHighlight(id: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.deleteHighlight(id); return; }
  const db = await openGooshDb();
  await db.delete('highlights', id);
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  if (isTauriRuntime()) { return tauriDb.getSetting<T>(key, fallback); }
  const db = await openGooshDb();
  const row = await db.get('settings', key);
  return row === undefined ? fallback : (row.value as T);
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.setSetting<T>(key, value); return; }
  const db = await openGooshDb();
  await db.put('settings', { key, value });
}

export interface DeletedBookSnapshot {
  book: Book;
  chapters: StoredChapter[];
  figures: Figure[];
  positions: ReadingPosition[];
  bookmarks: Bookmark[];
  highlights: Highlight[];
  assessments: StudyAssessment[];
  assessmentAttempts: StudyAttempt[];
  reviewCards: StudyReviewCard[];
  reviewEvents: StudyReviewEvent[];
}

/** Deletes a book and all of its device-local data, returning a snapshot so
 * the caller can offer an undo action. */
export async function deleteBookCascade(
  bookId: string,
): Promise<DeletedBookSnapshot | null> {
  if (isTauriRuntime()) { return tauriDb.deleteBookCascade(bookId); }
  const db = await openGooshDb();
  const book = await db.get('books', bookId);
  if (!book) return null;
  const tx = db.transaction(
    [
      'books',
      'chapters',
      'figures',
      'positions',
      'bookmarks',
      'highlights',
      'assessments',
      'assessmentAttempts',
      'studyReviewCards',
      'studyReviewEvents',
    ],
    'readwrite',
  );
  const chapters = await tx.objectStore('chapters').index('byBook').getAll(bookId);
  const figures = await tx.objectStore('figures').index('byBook').getAll(bookId);
  const positions = await tx.objectStore('positions').index('byBook').getAll(bookId);
  const bookmarks = await tx.objectStore('bookmarks').index('byBook').getAll(bookId);
  const highlights = await tx.objectStore('highlights').index('byBook').getAll(bookId);
  const assessments = await tx.objectStore('assessments').index('byBook').getAll(bookId);
  const assessmentAttempts = await tx
    .objectStore('assessmentAttempts')
    .index('byBook')
    .getAll(bookId);
  const reviewCards = await tx
    .objectStore('studyReviewCards')
    .index('byBook')
    .getAll(bookId);
  const reviewEvents = await tx
    .objectStore('studyReviewEvents')
    .index('byBook')
    .getAll(bookId);
  await tx.objectStore('books').delete(bookId);
  for (const row of chapters) await tx.objectStore('chapters').delete(row.id);
  for (const row of figures) await tx.objectStore('figures').delete(row.id);
  for (const row of positions) await tx.objectStore('positions').delete(row.id);
  for (const row of bookmarks) await tx.objectStore('bookmarks').delete(row.id);
  for (const row of highlights) await tx.objectStore('highlights').delete(row.id);
  for (const row of assessments) await tx.objectStore('assessments').delete(row.id);
  for (const row of assessmentAttempts) {
    await tx.objectStore('assessmentAttempts').delete(row.id);
  }
  for (const row of reviewCards) {
    await tx.objectStore('studyReviewCards').delete(row.id);
  }
  for (const row of reviewEvents) {
    await tx.objectStore('studyReviewEvents').delete(row.id);
  }
  await tx.done;
  return {
    book,
    chapters,
    figures,
    positions,
    bookmarks,
    highlights,
    assessments,
    assessmentAttempts,
    reviewCards,
    reviewEvents,
  };
}

export async function restoreBookSnapshot(
  snapshot: DeletedBookSnapshot,
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.restoreBookSnapshot(snapshot); return; }
  const db = await openGooshDb();
  const tx = db.transaction(
    [
      'books',
      'chapters',
      'figures',
      'positions',
      'bookmarks',
      'highlights',
      'assessments',
      'assessmentAttempts',
      'studyReviewCards',
      'studyReviewEvents',
    ],
    'readwrite',
  );
  await tx.objectStore('books').put({
    ...snapshot.book,
    deletedAt: null,
    dirty: true,
  });
  for (const row of snapshot.chapters) await tx.objectStore('chapters').put(row);
  for (const row of snapshot.figures) await tx.objectStore('figures').put(row);
  for (const row of snapshot.positions) await tx.objectStore('positions').put(row);
  for (const row of snapshot.bookmarks) await tx.objectStore('bookmarks').put(row);
  for (const row of snapshot.highlights) await tx.objectStore('highlights').put(row);
  for (const row of snapshot.assessments ?? []) {
    await tx.objectStore('assessments').put(row);
  }
  for (const row of snapshot.assessmentAttempts ?? []) {
    await tx.objectStore('assessmentAttempts').put(row);
  }
  for (const row of snapshot.reviewCards ?? []) {
    await tx.objectStore('studyReviewCards').put(row);
  }
  for (const row of snapshot.reviewEvents ?? []) {
    await tx.objectStore('studyReviewEvents').put(row);
  }
  await tx.done;
}

/* ---------- Narration audio cache ---------- */

export async function getCachedAudio(
  cacheKey: string,
): Promise<CachedTtsAudio | undefined> {
  if (isTauriRuntime()) { return tauriDb.getCachedAudio(cacheKey); }
  const db = await openGooshDb();
  return db.get('audioCache', cacheKey);
}

export async function putCachedAudio(row: CachedTtsAudio): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putCachedAudio(row); return; }
  const db = await openGooshDb();
  await db.put('audioCache', row);
  // Best-effort persistent storage so downloaded/offline audio survives.
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      await navigator.storage.persist();
    }
  } catch {
    // Ignore storage persistence refusals.
  }
}

export async function deleteCachedAudio(cacheKey: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.deleteCachedAudio(cacheKey); return; }
  const db = await openGooshDb();
  await db.delete('audioCache', cacheKey);
}

export async function listCachedAudioForBook(
  bookId: string,
): Promise<CachedTtsAudio[]> {
  if (isTauriRuntime()) { return tauriDb.listCachedAudioForBook(bookId); }
  const db = await openGooshDb();
  return db.getAllFromIndex('audioCache', 'byBook', bookId);
}

export async function clearAudioCache(): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.clearAudioCache(); return; }
  const db = await openGooshDb();
  await db.clear('audioCache');
}

export async function deleteAudioCacheForBook(bookId: string): Promise<number> {
  if (isTauriRuntime()) { return tauriDb.deleteAudioCacheForBook(bookId); }
  const db = await openGooshDb();
  const tx = db.transaction('audioCache', 'readwrite');
  const rows = await tx.store.index('byBook').getAll(bookId);
  for (const row of rows) await tx.store.delete(row.cacheKey);
  await tx.done;
  return rows.length;
}

export async function audioCacheUsageRaw(): Promise<
  Array<{ bookId: string; clipCount: number; bytes: number }>
> {
  if (isTauriRuntime()) { return tauriDb.audioCacheUsageRaw(); }
  const db = await openGooshDb();
  const tx = db.transaction('audioCache', 'readonly');
  const usage = new Map<string, { bookId: string; clipCount: number; bytes: number }>();
  let cursor = await tx.store.openCursor();
  while (cursor) {
    const row = cursor.value;
    const current = usage.get(row.bookId) ?? {
      bookId: row.bookId,
      clipCount: 0,
      bytes: 0,
    };
    current.clipCount += 1;
    current.bytes += row.bytes ?? row.audioBytes.byteLength;
    usage.set(row.bookId, current);
    cursor = await cursor.continue();
  }
  await tx.done;
  return [...usage.values()];
}

export async function pruneAudioCache(validBookIds: Set<string>): Promise<number> {
  if (isTauriRuntime()) { return tauriDb.pruneAudioCache(validBookIds); }
  const db = await openGooshDb();
  const tx = db.transaction('audioCache', 'readwrite');
  let removed = 0;
  let cursor = await tx.store.openCursor();
  while (cursor) {
    if (!validBookIds.has(cursor.value.bookId)) {
      await cursor.delete();
      removed++;
    }
    cursor = await cursor.continue();
  }
  await tx.done;
  return removed;
}

/* ---------- Collections ---------- */

export async function listCollections(): Promise<Collection[]> {
  if (isTauriRuntime()) { return tauriDb.listCollections(); }
  const db = await openGooshDb();
  const rows = await db.getAll('collections');
  return rows.sort(
    (a, b) => a.name.localeCompare(b.name) || a.createdAt - b.createdAt,
  );
}

export async function getCollection(id: string): Promise<Collection | undefined> {
  if (isTauriRuntime()) { return tauriDb.getCollection(id); }
  const db = await openGooshDb();
  return db.get('collections', id);
}

export async function putCollection(collection: Collection): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putCollection(collection); return; }
  const db = await openGooshDb();
  await db.put('collections', collection);
}

export async function deleteCollection(id: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.deleteCollection(id); return; }
  const db = await openGooshDb();
  const tx = db.transaction(['collections', 'collectionBooks'], 'readwrite');
  const members = await tx
    .objectStore('collectionBooks')
    .index('byCollection')
    .getAll(id);
  for (const member of members) {
    await tx.objectStore('collectionBooks').delete(member.id);
  }
  await tx.objectStore('collections').delete(id);
  await tx.done;
}

export function collectionBookId(collectionId: string, bookId: string): string {
  return `${collectionId}:${bookId}`;
}

export async function listCollectionBooks(
  collectionId?: string,
): Promise<CollectionBook[]> {
  if (isTauriRuntime()) { return tauriDb.listCollectionBooks(collectionId); }
  const db = await openGooshDb();
  const rows =
    collectionId === undefined
      ? await db.getAll('collectionBooks')
      : await db.getAllFromIndex('collectionBooks', 'byCollection', collectionId);
  return rows.sort((a, b) => a.addedAt - b.addedAt);
}

export async function addBookToCollection(
  collectionId: string,
  bookId: string,
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.addBookToCollection(collectionId, bookId); return; }
  const db = await openGooshDb();
  if (!(await db.get('collections', collectionId))) return;
  const book = await db.get('books', bookId);
  if (!book || (book.deletedAt ?? null) !== null) return;
  const row: CollectionBook = {
    id: collectionBookId(collectionId, bookId),
    collectionId,
    bookId,
    addedAt: Date.now(),
  };
  const tx = db.transaction('collectionBooks', 'readwrite');
  const existing = await tx.store.get(row.id);
  if (!existing) await tx.store.put(row);
  await tx.done;
}

export async function removeBookFromCollection(
  collectionId: string,
  bookId: string,
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.removeBookFromCollection(collectionId, bookId); return; }
  const db = await openGooshDb();
  await db.delete('collectionBooks', collectionBookId(collectionId, bookId));
}

export async function replaceBookCollections(
  bookId: string,
  collectionIds: string[],
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.replaceBookCollections(bookId, collectionIds); return; }
  const db = await openGooshDb();
  const tx = db.transaction(['collectionBooks', 'collections'], 'readwrite');
  const existing = await tx
    .objectStore('collectionBooks')
    .index('byBook')
    .getAll(bookId);
  const desired = new Set(collectionIds);
  for (const row of existing) {
    if (!desired.has(row.collectionId)) {
      await tx.objectStore('collectionBooks').delete(row.id);
    }
  }
  for (const cid of desired) {
    const collection = await tx.objectStore('collections').get(cid);
    if (!collection) continue;
    const id = collectionBookId(cid, bookId);
    if (!(await tx.objectStore('collectionBooks').get(id))) {
      await tx.objectStore('collectionBooks').put({
        id,
        collectionId: cid,
        bookId,
        addedAt: Date.now(),
      });
    }
  }
  await tx.done;
}

/* ---------- Reading queue ---------- */

export async function listReadingQueue(): Promise<ReadingQueueItem[]> {
  if (isTauriRuntime()) { return tauriDb.listReadingQueue(); }
  const db = await openGooshDb();
  const rows = await db.getAll('readingQueue');
  return rows.sort((a, b) => a.position - b.position);
}

export async function saveReadingQueue(
  items: ReadingQueueItem[],
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.saveReadingQueue(items); return; }
  const db = await openGooshDb();
  const tx = db.transaction('readingQueue', 'readwrite');
  await tx.store.clear();
  for (let i = 0; i < items.length; i++) {
    await tx.store.put({ ...items[i], position: i });
  }
  await tx.done;
}

export async function addToReadingQueue(bookId: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.addToReadingQueue(bookId); return; }
  const db = await openGooshDb();
  const book = await db.get('books', bookId);
  if (!book || (book.deletedAt ?? null) !== null) return;
  const existing = await listReadingQueue();
  if (existing.some((item) => item.bookId === bookId)) return;
  await db.put('readingQueue', {
    bookId,
    position: existing.length,
    addedAt: Date.now(),
  });
}

export async function removeFromReadingQueue(bookId: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.removeFromReadingQueue(bookId); return; }
  const db = await openGooshDb();
  await db.delete('readingQueue', bookId);
  const remaining = (await listReadingQueue()).filter((i) => i.bookId !== bookId);
  await saveReadingQueue(remaining);
}

export async function moveReadingQueueItem(
  bookId: string,
  delta: number,
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.moveReadingQueueItem(bookId, delta); return; }
  const items = await listReadingQueue();
  const index = items.findIndex((item) => item.bookId === bookId);
  if (index < 0 || delta === 0) return;
  const target = Math.min(items.length - 1, Math.max(0, index + delta));
  if (target === index) return;
  const next = [...items];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  await saveReadingQueue(next);
}

/* ---------- Chapter checks ---------- */

export async function putAssessment(assessment: StudyAssessment): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putAssessment(assessment); return; }
  const db = await openGooshDb();
  await db.put('assessments', assessment);
}

export async function getAssessment(
  id: string,
): Promise<StudyAssessment | undefined> {
  if (isTauriRuntime()) { return tauriDb.getAssessment(id); }
  const db = await openGooshDb();
  return db.get('assessments', id);
}

export async function listAssessments(
  bookId?: string,
): Promise<StudyAssessment[]> {
  if (isTauriRuntime()) { return tauriDb.listAssessments(bookId); }
  const db = await openGooshDb();
  const rows =
    bookId === undefined
      ? await db.getAll('assessments')
      : await db.getAllFromIndex('assessments', 'byBook', bookId);
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteAssessment(id: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.deleteAssessment(id); return; }
  const db = await openGooshDb();
  const tx = db.transaction(['assessments', 'assessmentAttempts'], 'readwrite');
  const attempts = await tx
    .objectStore('assessmentAttempts')
    .index('byAssessment')
    .getAll(id);
  for (const attempt of attempts) {
    await tx.objectStore('assessmentAttempts').delete(attempt.id);
  }
  await tx.objectStore('assessments').delete(id);
  await tx.done;
}

export async function putAssessmentAttempt(
  attempt: StudyAttempt,
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putAssessmentAttempt(attempt); return; }
  const db = await openGooshDb();
  await db.put('assessmentAttempts', attempt);
}

export async function getAssessmentAttempt(
  id: string,
): Promise<StudyAttempt | undefined> {
  if (isTauriRuntime()) { return tauriDb.getAssessmentAttempt(id); }
  const db = await openGooshDb();
  return db.get('assessmentAttempts', id);
}

export async function listAssessmentAttempts(
  bookId: string,
): Promise<StudyAttempt[]> {
  if (isTauriRuntime()) { return tauriDb.listAssessmentAttempts(bookId); }
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex('assessmentAttempts', 'byBook', bookId);
  return rows.sort(
    (a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt,
  );
}

export async function listAttemptsForAssessment(
  assessmentId: string,
): Promise<StudyAttempt[]> {
  if (isTauriRuntime()) {
    return tauriDb.listAttemptsForAssessment(assessmentId);
  }
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex(
    'assessmentAttempts',
    'byAssessment',
    assessmentId,
  );
  return rows.sort(
    (a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt,
  );
}

/** Every stored attempt across books, for library-wide progress selectors. */
export async function listAllAssessmentAttempts(): Promise<StudyAttempt[]> {
  if (isTauriRuntime()) { return tauriDb.listAllAssessmentAttempts(); }
  const db = await openGooshDb();
  const rows = await db.getAll('assessmentAttempts');
  return rows.sort(
    (a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt,
  );
}

/* ---------- Spaced review ---------- */

export interface ReviewCardFilter {
  bookId?: string;
  assessmentId?: string;
}

export interface ReviewEventFilter {
  bookId?: string;
  cardId?: string;
}

export async function listReviewCards(
  filter: ReviewCardFilter = {},
): Promise<StudyReviewCard[]> {
  if (isTauriRuntime()) { return tauriDb.listReviewCards(filter); }
  const db = await openGooshDb();
  let rows: StudyReviewCard[];
  if (filter.assessmentId !== undefined) {
    rows = await db.getAllFromIndex(
      'studyReviewCards',
      'byAssessment',
      filter.assessmentId,
    );
  } else if (filter.bookId !== undefined) {
    rows = await db.getAllFromIndex('studyReviewCards', 'byBook', filter.bookId);
  } else {
    rows = await db.getAll('studyReviewCards');
  }
  if (filter.assessmentId !== undefined && filter.bookId !== undefined) {
    rows = rows.filter((card) => card.bookId === filter.bookId);
  }
  return sortReviewCardsByDue(rows);
}

export async function getReviewCard(
  id: string,
): Promise<StudyReviewCard | undefined> {
  if (isTauriRuntime()) { return tauriDb.getReviewCard(id); }
  const db = await openGooshDb();
  return db.get('studyReviewCards', id);
}

export async function putReviewCard(card: StudyReviewCard): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putReviewCard(card); return; }
  const db = await openGooshDb();
  await db.put('studyReviewCards', card);
}

export async function deleteReviewCard(id: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.deleteReviewCard(id); return; }
  const db = await openGooshDb();
  await db.delete('studyReviewCards', id);
}

export async function dueReviewCards(
  now: number = Date.now(),
): Promise<StudyReviewCard[]> {
  if (isTauriRuntime()) { return tauriDb.dueReviewCards(now); }
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex(
    'studyReviewCards',
    'byDue',
    IDBKeyRange.upperBound(now),
  );
  return sortReviewCardsByDue(rows);
}

export async function listReviewEvents(
  filter: ReviewEventFilter = {},
): Promise<StudyReviewEvent[]> {
  if (isTauriRuntime()) { return tauriDb.listReviewEvents(filter); }
  const db = await openGooshDb();
  let rows: StudyReviewEvent[];
  if (filter.cardId !== undefined) {
    rows = await db.getAllFromIndex(
      'studyReviewEvents',
      'byCard',
      filter.cardId,
    );
  } else if (filter.bookId !== undefined) {
    rows = await db.getAllFromIndex('studyReviewEvents', 'byBook', filter.bookId);
  } else {
    rows = await db.getAll('studyReviewEvents');
  }
  if (filter.cardId !== undefined && filter.bookId !== undefined) {
    rows = rows.filter((event) => event.bookId === filter.bookId);
  }
  return sortReviewEvents(rows);
}

export async function putReviewEvent(event: StudyReviewEvent): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putReviewEvent(event); return; }
  const db = await openGooshDb();
  await db.put('studyReviewEvents', event);
}

/* ---------- Sync state & full wipe ---------- */

export async function getSyncState(): Promise<SyncState> {
  if (isTauriRuntime()) { return tauriDb.getSyncState(); }
  return getSetting<SyncState>('syncState', {
    userId: null,
    boundEmail: '',
    lastSyncedAt: null,
  });
}

export async function setSyncState(state: SyncState): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.setSyncState(state); return; }
  await setSetting('syncState', state);
}

export async function removeAllLocalData(): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.removeAllLocalData(); return; }
  const db = await openGooshDb();
  const tx = db.transaction(
    [
      'books',
      'chapters',
      'figures',
      'positions',
      'bookmarks',
      'highlights',
      'settings',
      'audioCache',
      'collections',
      'collectionBooks',
      'readingQueue',
      'assessments',
      'assessmentAttempts',
      'studyReviewCards',
      'studyReviewEvents',
    ],
    'readwrite',
  );
  for (const name of [
    'books',
    'chapters',
    'figures',
    'positions',
    'bookmarks',
    'highlights',
    'settings',
    'audioCache',
    'collections',
    'collectionBooks',
    'readingQueue',
    'assessments',
    'assessmentAttempts',
    'studyReviewCards',
    'studyReviewEvents',
  ] as const) {
    await tx.objectStore(name).clear();
  }
  await tx.done;
}
