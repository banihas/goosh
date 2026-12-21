import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  Book,
  Bookmark,
  Figure,
  Highlight,
  ReadingPosition,
  StoredChapter,
} from '../types';

export const DB_NAME = 'goosh-web';
export const DB_VERSION = 1;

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
}

export type GooshDb = IDBPDatabase<GooshDbSchema>;

let dbPromise: Promise<GooshDb> | null = null;

export function openGooshDb(): Promise<GooshDb> {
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
      },
    });
  }
  return dbPromise;
}

/** Test helper: closes and deletes the database. */
export async function resetGooshDb(): Promise<void> {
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
  const db = await openGooshDb();
  const books = await db.getAll('books');
  return books.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getBook(id: string): Promise<Book | undefined> {
  const db = await openGooshDb();
  return db.get('books', id);
}

export async function putBook(book: Book): Promise<void> {
  const db = await openGooshDb();
  await db.put('books', book);
}

export async function putBookDetails(
  book: Book,
  chapters: StoredChapter[],
  figures: Figure[],
): Promise<void> {
  const db = await openGooshDb();
  const tx = db.transaction(['books', 'chapters', 'figures'], 'readwrite');
  await tx.objectStore('books').put(book);
  for (const chapter of chapters) {
    await tx.objectStore('chapters').put(chapter);
  }
  for (const figure of figures) {
    await tx.objectStore('figures').put(figure);
  }
  await tx.done;
}

export async function getChapters(bookId: string): Promise<StoredChapter[]> {
  const db = await openGooshDb();
  const chapters = await db.getAllFromIndex('chapters', 'byBook', bookId);
  return chapters.sort((a, b) => a.orderIndex - b.orderIndex);
}

export async function getFigures(bookId: string): Promise<Figure[]> {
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
  const db = await openGooshDb();
  return (await db.get('positions', positionId(bookId, kind))) ?? null;
}

export async function putPosition(position: ReadingPosition): Promise<void> {
  const db = await openGooshDb();
  await db.put('positions', position);
}

export async function listBookmarks(bookId: string): Promise<Bookmark[]> {
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex('bookmarks', 'byBook', bookId);
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function putBookmark(bookmark: Bookmark): Promise<void> {
  const db = await openGooshDb();
  await db.put('bookmarks', bookmark);
}

export async function deleteBookmark(id: string): Promise<void> {
  const db = await openGooshDb();
  await db.delete('bookmarks', id);
}

export async function listHighlights(bookId: string): Promise<Highlight[]> {
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex('highlights', 'byBook', bookId);
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function putHighlight(highlight: Highlight): Promise<void> {
  const db = await openGooshDb();
  await db.put('highlights', highlight);
}

export async function deleteHighlight(id: string): Promise<void> {
  const db = await openGooshDb();
  await db.delete('highlights', id);
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const db = await openGooshDb();
  const row = await db.get('settings', key);
  return row === undefined ? fallback : (row.value as T);
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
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
}

/** Deletes a book and all of its device-local data, returning a snapshot so
 * the caller can offer an undo action. */
export async function deleteBookCascade(
  bookId: string,
): Promise<DeletedBookSnapshot | null> {
  const db = await openGooshDb();
  const book = await db.get('books', bookId);
  if (!book) return null;
  const tx = db.transaction(
    ['books', 'chapters', 'figures', 'positions', 'bookmarks', 'highlights'],
    'readwrite',
  );
  const chapters = await tx.objectStore('chapters').index('byBook').getAll(bookId);
  const figures = await tx.objectStore('figures').index('byBook').getAll(bookId);
  const positions = await tx.objectStore('positions').index('byBook').getAll(bookId);
  const bookmarks = await tx.objectStore('bookmarks').index('byBook').getAll(bookId);
  const highlights = await tx.objectStore('highlights').index('byBook').getAll(bookId);
  await tx.objectStore('books').delete(bookId);
  for (const row of chapters) await tx.objectStore('chapters').delete(row.id);
  for (const row of figures) await tx.objectStore('figures').delete(row.id);
  for (const row of positions) await tx.objectStore('positions').delete(row.id);
  for (const row of bookmarks) await tx.objectStore('bookmarks').delete(row.id);
  for (const row of highlights) await tx.objectStore('highlights').delete(row.id);
  await tx.done;
  return { book, chapters, figures, positions, bookmarks, highlights };
}

export async function restoreBookSnapshot(
  snapshot: DeletedBookSnapshot,
): Promise<void> {
  const db = await openGooshDb();
  const tx = db.transaction(
    ['books', 'chapters', 'figures', 'positions', 'bookmarks', 'highlights'],
    'readwrite',
  );
  await tx.objectStore('books').put(snapshot.book);
  for (const row of snapshot.chapters) await tx.objectStore('chapters').put(row);
  for (const row of snapshot.figures) await tx.objectStore('figures').put(row);
  for (const row of snapshot.positions) await tx.objectStore('positions').put(row);
  for (const row of snapshot.bookmarks) await tx.objectStore('bookmarks').put(row);
  for (const row of snapshot.highlights) await tx.objectStore('highlights').put(row);
  await tx.done;
}
