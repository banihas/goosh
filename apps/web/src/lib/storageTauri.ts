/**
 * Tauri storage adapter: mirrors `storage.ts` on top of the Rust SQLite
 * backend (`db_*` commands). The browser IndexedDB implementation in
 * `storage.ts` remains the web path; `storage.ts` dispatches here only when
 * running inside Tauri.
 */
import { invoke } from '@tauri-apps/api/core';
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
import type { DeletedBookSnapshot } from './storage';
import {
  sortReviewCardsByDue,
  sortReviewEvents,
  type StudyReviewCard,
  type StudyReviewEvent,
} from './study/srs';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export async function resetGooshDb(): Promise<void> {
  await invoke('db_remove_all_local_data');
}

/**
 * PDF bytes live in the app-data file store on desktop, so books loaded from
 * SQLite carry an empty placeholder; ReaderPage fetches bytes via `pdf_load`
 * when it needs to render original pages.
 */
function normalizeBook(book: Book): Book {
  return { ...book, pdfBytes: new ArrayBuffer(0) };
}

function bookPayload(book: Book): Omit<Book, 'pdfBytes'> {
  const { pdfBytes: pdfBytes, ...rest } = book;
  void pdfBytes;
  return rest;
}

export async function listBooks(): Promise<Book[]> {
  const books = await invoke<Book[]>('db_list_books', { includeDeleted: false });
  return books.map(normalizeBook);
}

export async function listBooksIncludingDeleted(): Promise<Book[]> {
  const books = await invoke<Book[]>('db_list_books', { includeDeleted: true });
  return books.map(normalizeBook);
}

export async function getBook(id: string): Promise<Book | undefined> {
  const book = await invoke<Book | null>('db_get_book', { id });
  return book ? normalizeBook(book) : undefined;
}

export async function putBook(book: Book): Promise<void> {
  await invoke('db_put_book', { book: bookPayload(book) });
}

export async function putBookDetails(
  book: Book,
  chapters: StoredChapter[],
  figures: Figure[],
): Promise<void> {
  await invoke('db_put_book_details', {
    book: bookPayload(book),
    chapters,
    figures,
  });
}

export async function getChapters(bookId: string): Promise<StoredChapter[]> {
  return invoke<StoredChapter[]>('db_get_chapters', { bookId });
}

export async function getFigures(bookId: string): Promise<Figure[]> {
  return invoke<Figure[]>('db_get_figures', { bookId });
}

export async function listPositions(): Promise<ReadingPosition[]> {
  return invoke<ReadingPosition[]>('db_list_positions');
}

export async function getPosition(
  bookId: string,
  kind: 'reading' | 'listening',
): Promise<ReadingPosition | null> {
  const position = await invoke<ReadingPosition | null>('db_get_position', {
    id: `${bookId}:${kind}`,
  });
  return position ?? null;
}

export async function putPosition(position: ReadingPosition): Promise<void> {
  await invoke('db_put_position', { position });
}

export async function listBookmarks(bookId: string): Promise<Bookmark[]> {
  return invoke<Bookmark[]>('db_list_bookmarks', { bookId });
}

export async function putBookmark(bookmark: Bookmark): Promise<void> {
  await invoke('db_put_bookmark', { bookmark });
}

export async function deleteBookmark(id: string): Promise<void> {
  await invoke('db_delete_bookmark', { id });
}

export async function listHighlights(bookId: string): Promise<Highlight[]> {
  return invoke<Highlight[]>('db_list_highlights', { bookId });
}

export async function listAllHighlights(): Promise<Highlight[]> {
  return invoke<Highlight[]>('db_list_all_highlights');
}

export async function getHighlight(id: string): Promise<Highlight | undefined> {
  const highlight = await invoke<Highlight | null>('db_get_highlight', { id });
  return highlight ?? undefined;
}

export async function putHighlight(highlight: Highlight): Promise<void> {
  await invoke('db_put_highlight', { highlight });
}

export async function deleteHighlight(id: string): Promise<void> {
  await invoke('db_delete_highlight', { id });
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const value = await invoke<unknown>('db_get_setting', { key });
  return value === null || value === undefined ? fallback : (value as T);
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
  await invoke('db_set_setting', { key, value });
}

export async function deleteBookCascade(
  bookId: string,
): Promise<DeletedBookSnapshot | null> {
  const snapshot = await invoke<DeletedBookSnapshot | null>(
    'db_delete_book_cascade',
    { bookId },
  );
  return snapshot ? { ...snapshot, book: normalizeBook(snapshot.book) } : null;
}

export async function restoreBookSnapshot(
  snapshot: DeletedBookSnapshot,
): Promise<void> {
  await invoke('db_restore_book_snapshot', { snapshot });
}

/* ---------- Narration audio cache ---------- */

function audioRowToTauri(row: CachedTtsAudio): {
  cacheKey: string;
  bookId: string;
  bytes: number;
  data: Record<string, unknown>;
  audioBase64: string;
} {
  const { audioBytes, ...data } = row;
  return {
    cacheKey: row.cacheKey,
    bookId: row.bookId,
    bytes: row.bytes,
    data,
    audioBase64: arrayBufferToBase64(audioBytes),
  };
}

interface AudioRowWire {
  data: Record<string, unknown>;
  audioBase64: string;
}

function tauriToAudioRow(row: AudioRowWire): CachedTtsAudio {
  return {
    ...(row.data as unknown as CachedTtsAudio),
    audioBytes: base64ToArrayBuffer(row.audioBase64),
  };
}

export async function getCachedAudio(
  cacheKey: string,
): Promise<CachedTtsAudio | undefined> {
  const row = await invoke<AudioRowWire | null>('db_get_audio', { cacheKey });
  return row ? tauriToAudioRow(row) : undefined;
}

export async function putCachedAudio(row: CachedTtsAudio): Promise<void> {
  await invoke('db_put_audio', { row: audioRowToTauri(row) });
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      await navigator.storage.persist();
    }
  } catch {
    // Ignore storage persistence refusals.
  }
}

export async function deleteCachedAudio(cacheKey: string): Promise<void> {
  await invoke('db_delete_audio', { cacheKey });
}

export async function listCachedAudioForBook(
  bookId: string,
): Promise<CachedTtsAudio[]> {
  const rows = await invoke<AudioRowWire[]>('db_list_audio_for_book', { bookId });
  return rows.map(tauriToAudioRow);
}

export async function clearAudioCache(): Promise<void> {
  await invoke('db_clear_audio_cache');
}

export async function deleteAudioCacheForBook(bookId: string): Promise<number> {
  return invoke<number>('db_delete_audio_for_book', { bookId });
}

export async function audioCacheUsageRaw(): Promise<
  Array<{ bookId: string; clipCount: number; bytes: number }>
> {
  return invoke<Array<{ bookId: string; clipCount: number; bytes: number }>>(
    'db_audio_cache_usage',
  );
}

export async function pruneAudioCache(validBookIds: Set<string>): Promise<number> {
  return invoke<number>('db_prune_audio_cache', {
    validBookIds: [...validBookIds],
  });
}

/* ---------- Collections ---------- */

export async function listCollections(): Promise<Collection[]> {
  const rows = await invoke<Collection[]>('db_list_collections');
  return rows.sort(
    (a, b) => a.name.localeCompare(b.name) || a.createdAt - b.createdAt,
  );
}

export async function getCollection(id: string): Promise<Collection | undefined> {
  const collection = await invoke<Collection | null>('db_get_collection', { id });
  return collection ?? undefined;
}

export async function putCollection(collection: Collection): Promise<void> {
  await invoke('db_put_collection', { collection });
}

export async function deleteCollection(id: string): Promise<void> {
  await invoke('db_delete_collection', { id });
}

export function collectionBookId(collectionId: string, bookId: string): string {
  return `${collectionId}:${bookId}`;
}

export async function listCollectionBooks(
  collectionId?: string,
): Promise<CollectionBook[]> {
  return invoke<CollectionBook[]>('db_list_collection_books', {
    collectionId: collectionId ?? null,
  });
}

export async function addBookToCollection(
  collectionId: string,
  bookId: string,
): Promise<void> {
  await invoke('db_add_book_to_collection', { collectionId, bookId });
}

export async function removeBookFromCollection(
  collectionId: string,
  bookId: string,
): Promise<void> {
  await invoke('db_remove_book_from_collection', { collectionId, bookId });
}

export async function replaceBookCollections(
  bookId: string,
  collectionIds: string[],
): Promise<void> {
  await invoke('db_replace_book_collections', { bookId, collectionIds });
}

/* ---------- Reading queue ---------- */

export async function listReadingQueue(): Promise<ReadingQueueItem[]> {
  return invoke<ReadingQueueItem[]>('db_list_reading_queue');
}

export async function saveReadingQueue(items: ReadingQueueItem[]): Promise<void> {
  await invoke('db_save_reading_queue', {
    items: items.map((item, index) => ({ ...item, position: index })),
  });
}

export async function addToReadingQueue(bookId: string): Promise<void> {
  const book = await getBook(bookId);
  if (!book || (book.deletedAt ?? null) !== null) return;
  const existing = await listReadingQueue();
  if (existing.some((item) => item.bookId === bookId)) return;
  await saveReadingQueue([
    ...existing,
    { bookId, position: existing.length, addedAt: Date.now() },
  ]);
}

export async function removeFromReadingQueue(bookId: string): Promise<void> {
  await invoke('db_delete_reading_queue', { bookId });
}

export async function moveReadingQueueItem(
  bookId: string,
  delta: number,
): Promise<void> {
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
  await invoke('db_put_assessment', { assessment });
}

export async function getAssessment(
  id: string,
): Promise<StudyAssessment | undefined> {
  const row = await invoke<StudyAssessment | null>('db_get_assessment', { id });
  return row ?? undefined;
}

export async function listAssessments(
  bookId?: string,
): Promise<StudyAssessment[]> {
  return invoke<StudyAssessment[]>('db_list_assessments', {
    bookId: bookId ?? null,
  });
}

export async function deleteAssessment(id: string): Promise<void> {
  await invoke('db_delete_assessment', { id });
}

export async function putAssessmentAttempt(
  attempt: StudyAttempt,
): Promise<void> {
  await invoke('db_put_assessment_attempt', { attempt });
}

export async function getAssessmentAttempt(
  id: string,
): Promise<StudyAttempt | undefined> {
  const row = await invoke<StudyAttempt | null>('db_get_assessment_attempt', {
    id,
  });
  return row ?? undefined;
}

export async function listAssessmentAttempts(
  bookId: string,
): Promise<StudyAttempt[]> {
  return invoke<StudyAttempt[]>('db_list_assessment_attempts', { bookId });
}

export async function listAttemptsForAssessment(
  assessmentId: string,
): Promise<StudyAttempt[]> {
  return invoke<StudyAttempt[]>('db_list_attempts_for_assessment', {
    assessmentId,
  });
}

export async function listAllAssessmentAttempts(): Promise<StudyAttempt[]> {
  return invoke<StudyAttempt[]>('db_list_all_assessment_attempts');
}

/* ---------- Spaced review ---------- */

export async function listReviewCards(
  filter: { bookId?: string; assessmentId?: string } = {},
): Promise<StudyReviewCard[]> {
  const rows = await invoke<StudyReviewCard[]>('db_list_review_cards', {
    bookId: filter.bookId ?? null,
    assessmentId: filter.assessmentId ?? null,
  });
  return sortReviewCardsByDue(rows);
}

export async function getReviewCard(
  id: string,
): Promise<StudyReviewCard | undefined> {
  const row = await invoke<StudyReviewCard | null>('db_get_review_card', {
    id,
  });
  return row ?? undefined;
}

export async function putReviewCard(card: StudyReviewCard): Promise<void> {
  await invoke('db_put_review_card', { card });
}

export async function deleteReviewCard(id: string): Promise<void> {
  await invoke('db_delete_review_card', { id });
}

export async function dueReviewCards(
  now: number = Date.now(),
): Promise<StudyReviewCard[]> {
  const rows = await invoke<StudyReviewCard[]>('db_due_review_cards', { now });
  return sortReviewCardsByDue(rows);
}

export async function listReviewEvents(
  filter: { bookId?: string; cardId?: string } = {},
): Promise<StudyReviewEvent[]> {
  const rows = await invoke<StudyReviewEvent[]>('db_list_review_events', {
    bookId: filter.bookId ?? null,
    cardId: filter.cardId ?? null,
  });
  return sortReviewEvents(rows);
}

export async function putReviewEvent(event: StudyReviewEvent): Promise<void> {
  await invoke('db_put_review_event', { event });
}

/* ---------- Sync state & full wipe ---------- */

export async function getSyncState(): Promise<SyncState> {
  return getSetting<SyncState>('syncState', {
    userId: null,
    boundEmail: '',
    lastSyncedAt: null,
  });
}

export async function setSyncState(state: SyncState): Promise<void> {
  await setSetting('syncState', state);
}

export async function removeAllLocalData(): Promise<void> {
  await invoke('db_remove_all_local_data');
}

/* ---------- Transactional shim used by backup restore ---------- */

type StoreName =
  | 'books'
  | 'chapters'
  | 'figures'
  | 'positions'
  | 'bookmarks'
  | 'highlights'
  | 'collections'
  | 'collectionBooks'
  | 'readingQueue'
  | 'assessments'
  | 'assessmentAttempts'
  | 'studyReviewCards'
  | 'studyReviewEvents';

type Row = Record<string, unknown>;

interface StorageOp {
  op: 'put' | 'delete' | 'clear';
  store: StoreName;
  value?: Row;
  key?: string;
}

function keyField(store: StoreName): string {
  return store === 'readingQueue' ? 'bookId' : 'id';
}

function rowKey(store: StoreName, row: Row): string {
  const value = row[keyField(store)];
  if (typeof value !== 'string') {
    throw new Error(`Row in ${store} is missing ${keyField(store)}`);
  }
  return value;
}

/**
 * Minimal IndexedDB-compatible transaction façade over the SQLite store so
 * `restoreBackup` can apply its multi-store merge atomically. Reads are served
 * from an in-memory copy of the touched stores; writes are committed in one
 * `db_apply_ops` SQLite transaction on `tx.done`.
 */
export async function openTauriDbShim(): Promise<unknown> {
  const stores = new Map<StoreName, Map<string, Row>>();

  async function loadStore(store: StoreName): Promise<Map<string, Row>> {
    let loaded = stores.get(store);
    if (!loaded) {
      const rows = await invoke<Row[]>('db_get_store_rows', { store });
      loaded = new Map();
      for (const row of rows) loaded.set(rowKey(store, row), row);
      stores.set(store, loaded);
    }
    return loaded;
  }

  function wrapStore(
    store: StoreName,
    ops: StorageOp[],
    pending: Array<Promise<void>>,
  ) {
    const track = <T>(work: () => Promise<T>): Promise<T> => {
      const promise = work();
      pending.push(promise.then(() => undefined));
      return promise;
    };
    return {
      get(key: string) {
        return track(async () => {
          const map = await loadStore(store);
          return map.get(key);
        });
      },
      getAll() {
        return track(async () => {
          const map = await loadStore(store);
          return [...map.values()];
        });
      },
      put(value: Row) {
        return track(async () => {
          const map = await loadStore(store);
          const copy = structuredClone(value);
          map.set(rowKey(store, copy), copy);
          ops.push({ op: 'put', store, value: copy });
        });
      },
      delete(key: string) {
        return track(async () => {
          const map = await loadStore(store);
          map.delete(key);
          ops.push({ op: 'delete', store, key });
        });
      },
      clear() {
        return track(async () => {
          const map = await loadStore(store);
          map.clear();
          ops.push({ op: 'clear', store });
        });
      },
      index(name: string) {
        if (name !== 'byBook' && name !== 'byAssessment') {
          throw new Error(`Unsupported index: ${name}`);
        }
        const indexField = name === 'byBook' ? 'bookId' : 'assessmentId';
        return {
          getAll(key: string) {
            return track(async () => {
              const map = await loadStore(store);
              return [...map.values()]
                .filter((row) => row[indexField] === key)
                .map((row) => structuredClone(row));
            });
          },
        };
      },
    };
  }

  function transaction(input: StoreName | StoreName[]) {
    const names = Array.isArray(input) ? input : [input];
    const ops: StorageOp[] = [];
    const pending: Array<Promise<void>> = [];
    const tx = {
      objectStore(name: StoreName) {
        return wrapStore(name, ops, pending);
      },
      get store() {
        return wrapStore(names[0], ops, pending);
      },
      done: (async () => {
        await Promise.all(pending);
        if (ops.length > 0) {
          await invoke('db_apply_ops', { ops });
        }
      })(),
    };
    return tx;
  }

  const db = {
    async get(store: StoreName, key: string) {
      const map = await loadStore(store);
      return map.get(key);
    },
    async getAll(store: StoreName) {
      const map = await loadStore(store);
      return [...map.values()];
    },
    transaction,
  };
  return db;
}
