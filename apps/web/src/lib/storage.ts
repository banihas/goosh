import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
  type StoreNames,
} from 'idb';
import { isTauriRuntime } from './platform';
import * as tauriDb from './storageTauri';
import type {
  Document,
  Bookmark,
  CachedTtsAudio,
  Collection,
  CollectionDocument,
  DerivedTag,
  Figure,
  GraphEntity,
  GraphEvidenceRecord,
  GraphRelation,
  Highlight,
  KnowledgeDocSnapshot,
  KnowledgeMeta,
  Link,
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
import { documentMetadataFromDocument } from './documentMetadata';
import type {
  RetrievalChunk,
  RetrievalMeta,
  RetrievalVectorRow,
} from './retrieval/types';

export const DB_NAME = 'goosh-web';
export const DB_VERSION = 9;

export { documentMetadataFromDocument } from './documentMetadata';

interface GooshDbSchema extends DBSchema {
  documents: { key: string; value: Document };
  documentMeta: { key: string; value: Document };
  chapters: {
    key: string;
    value: StoredChapter;
    indexes: { byDocument: string };
  };
  figures: {
    key: string;
    value: Figure;
    indexes: { byDocument: string };
  };
  positions: {
    key: string;
    value: ReadingPosition;
    indexes: { byDocument: string };
  };
  bookmarks: {
    key: string;
    value: Bookmark;
    indexes: { byDocument: string };
  };
  highlights: {
    key: string;
    value: Highlight;
    indexes: { byDocument: string };
  };
  settings: { key: string; value: { key: string; value: unknown } };
  audioCache: {
    key: string;
    value: CachedTtsAudio;
    indexes: { byDocument: string };
  };
  collections: { key: string; value: Collection };
  collectionDocuments: {
    key: string;
    value: CollectionDocument;
    indexes: { byDocument: string; byCollection: string };
  };
  readingQueue: { key: string; value: ReadingQueueItem };
  assessments: {
    key: string;
    value: StudyAssessment;
    indexes: { byDocument: string };
  };
  assessmentAttempts: {
    key: string;
    value: StudyAttempt;
    indexes: { byDocument: string; byAssessment: string };
  };
  studyReviewCards: {
    key: string;
    value: StudyReviewCard;
    indexes: { byDocument: string; byAssessment: string; byDue: number };
  };
  studyReviewEvents: {
    key: string;
    value: StudyReviewEvent;
    indexes: { byDocument: string; byCard: string };
  };
  searchIndex: { key: string; value: unknown };
  links: {
    key: string;
    value: Link;
    indexes: {
      byFrom: string;
      byTarget: string;
      byTargetKey: string;
      byKind: string;
    };
  };
  graphEntities: {
    key: string;
    value: GraphEntity;
    indexes: { byNormalizedName: string; byKind: string };
  };
  graphRelations: {
    key: string;
    value: GraphRelation;
    indexes: { byFrom: string; byTo: string; byKind: string };
  };
  graphEvidence: {
    key: string;
    value: GraphEvidenceRecord;
    indexes: { byRelation: string; byDocument: string };
  };
  graphTags: { key: string; value: DerivedTag };
  graphDocs: { key: string; value: KnowledgeDocSnapshot };
  graphMeta: { key: string; value: { key: string; value: KnowledgeMeta } };
  retrievalChunks: {
    key: string;
    value: RetrievalChunk;
    indexes: { byDocument: string };
  };
  retrievalVectors: {
    key: string;
    value: RetrievalVectorRow;
    indexes: { byDocument: string };
  };
  retrievalMeta: {
    key: string;
    value: { key: string; value: RetrievalMeta };
  };
}

export type GooshDb = IDBPDatabase<GooshDbSchema>;

let dbPromise: Promise<GooshDb> | null = null;

function createV5Stores(db: IDBPDatabase<GooshDbSchema>): void {
  if (!db.objectStoreNames.contains('documents')) {
    db.createObjectStore('documents', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('chapters')) {
    const store = db.createObjectStore('chapters', { keyPath: 'id' });
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('figures')) {
    const store = db.createObjectStore('figures', { keyPath: 'id' });
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('positions')) {
    const store = db.createObjectStore('positions', { keyPath: 'id' });
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('bookmarks')) {
    const store = db.createObjectStore('bookmarks', { keyPath: 'id' });
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('highlights')) {
    const store = db.createObjectStore('highlights', { keyPath: 'id' });
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('settings')) {
    db.createObjectStore('settings', { keyPath: 'key' });
  }
  if (!db.objectStoreNames.contains('audioCache')) {
    const store = db.createObjectStore('audioCache', { keyPath: 'cacheKey' });
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('collections')) {
    db.createObjectStore('collections', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('collectionDocuments')) {
    const store = db.createObjectStore('collectionDocuments', { keyPath: 'id' });
    store.createIndex('byDocument', 'documentId');
    store.createIndex('byCollection', 'collectionId');
  }
  if (!db.objectStoreNames.contains('readingQueue')) {
    db.createObjectStore('readingQueue', { keyPath: 'documentId' });
  }
  if (!db.objectStoreNames.contains('assessments')) {
    const store = db.createObjectStore('assessments', { keyPath: 'id' });
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('assessmentAttempts')) {
    const store = db.createObjectStore('assessmentAttempts', {
      keyPath: 'id',
    });
    store.createIndex('byDocument', 'documentId');
    store.createIndex('byAssessment', 'assessmentId');
  }
  if (!db.objectStoreNames.contains('studyReviewCards')) {
    const store = db.createObjectStore('studyReviewCards', {
      keyPath: 'id',
    });
    store.createIndex('byDocument', 'documentId');
    store.createIndex('byAssessment', 'assessmentId');
    store.createIndex('byDue', 'dueAt');
  }
  if (!db.objectStoreNames.contains('studyReviewEvents')) {
    const store = db.createObjectStore('studyReviewEvents', {
      keyPath: 'id',
    });
    store.createIndex('byDocument', 'documentId');
    store.createIndex('byCard', 'cardId');
  }
  if (!db.objectStoreNames.contains('searchIndex')) {
    db.createObjectStore('searchIndex', { keyPath: 'key' });
  }
}

type LegacyRow = Record<string, unknown>;

function createV7Stores(db: IDBPDatabase<GooshDbSchema>): void {
  if (!db.objectStoreNames.contains('links')) {
    const store = db.createObjectStore('links', { keyPath: 'id' });
    store.createIndex('byFrom', 'fromDocumentId');
    store.createIndex('byTarget', 'targetDocumentId');
    store.createIndex('byTargetKey', 'targetKey');
    store.createIndex('byKind', 'kind');
  }
  if (!db.objectStoreNames.contains('graphEntities')) {
    const store = db.createObjectStore('graphEntities', { keyPath: 'id' });
    store.createIndex('byNormalizedName', 'normalizedName');
    store.createIndex('byKind', 'kind');
  }
  if (!db.objectStoreNames.contains('graphRelations')) {
    const store = db.createObjectStore('graphRelations', { keyPath: 'id' });
    store.createIndex('byFrom', 'fromEntityId');
    store.createIndex('byTo', 'toEntityId');
    store.createIndex('byKind', 'kind');
  }
  if (!db.objectStoreNames.contains('graphEvidence')) {
    const store = db.createObjectStore('graphEvidence', { keyPath: 'id' });
    store.createIndex('byRelation', 'relationId');
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('graphTags')) {
    db.createObjectStore('graphTags', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('graphDocs')) {
    db.createObjectStore('graphDocs', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('graphMeta')) {
    db.createObjectStore('graphMeta', { keyPath: 'key' });
  }
}

/**
 * v7 → v8: derived local retrieval indexes. Existing v7 stores and rows stay
 * untouched; the new stores are rebuilt locally from documents when needed.
 */
function createV8Stores(db: IDBPDatabase<GooshDbSchema>): void {
  if (!db.objectStoreNames.contains('retrievalChunks')) {
    const store = db.createObjectStore('retrievalChunks', { keyPath: 'id' });
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('retrievalVectors')) {
    const store = db.createObjectStore('retrievalVectors', {
      keyPath: 'chunkId',
    });
    store.createIndex('byDocument', 'documentId');
  }
  if (!db.objectStoreNames.contains('retrievalMeta')) {
    db.createObjectStore('retrievalMeta', { keyPath: 'key' });
  }
}

/**
 * v8 → v9: lightweight document metadata rows so library/sidebar/search/
 * knowledge/retrieval startup never loads every note body or PDF byte buffer.
 * The `documents` store stays the source of truth; rows are backfilled from it
 * inside the same atomic upgrade transaction.
 */
function createV9Stores(db: IDBPDatabase<GooshDbSchema>): void {
  if (!db.objectStoreNames.contains('documentMeta')) {
    db.createObjectStore('documentMeta', { keyPath: 'id' });
  }
}

async function backfillDocumentMeta(
  tx: IDBPTransaction<GooshDbSchema, StoreNames<GooshDbSchema>[], 'versionchange'>,
): Promise<void> {
  const documents = await tx.objectStore('documents').getAll();
  const metaStore = tx.objectStore('documentMeta');
  for (const document of documents) {
    void metaStore.put(documentMetadataFromDocument(document));
  }
}

function migrateDocumentId(row: LegacyRow): LegacyRow {
  if (!('bookId' in row)) return row;
  const { bookId, ...rest } = row;
  return { ...rest, documentId: bookId };
}

function migrateSettingsRow(row: LegacyRow): LegacyRow {
  if (row.key !== 'appSettings') return row;
  const value = row.value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return row;
  const record = value as LegacyRow;
  if (!('activeBookId' in record)) return row;
  const { activeBookId, ...rest } = record;
  return { ...row, value: { ...rest, activeDocumentId: activeBookId } };
}

/**
 * v4 → v5: books become documents (format: 'pdf'), every document-scoped row
 * maps `bookId` → `documentId`, and stores/indexes are recreated with the
 * unified model. Old stores are dropped in the same atomic upgrade
 * transaction only after all legacy rows have been read.
 */
async function migrateToV5(
  db: IDBPDatabase<GooshDbSchema>,
  tx: IDBPTransaction<GooshDbSchema, StoreNames<GooshDbSchema>[], 'versionchange'>,
): Promise<void> {
  const legacyDb = db as unknown as IDBPDatabase<unknown>;
  const legacyTx = tx as unknown as IDBPTransaction<
    unknown,
    string[],
    'versionchange'
  >;
  const has = (name: string): boolean =>
    legacyDb.objectStoreNames.contains(name);
  const read = async (name: string): Promise<LegacyRow[]> =>
    has(name)
      ? ((await legacyTx.objectStore(name).getAll()) as LegacyRow[])
      : [];

  const [
    books,
    chapters,
    figures,
    positions,
    bookmarks,
    highlights,
    audioRows,
    collectionLinks,
    queue,
    assessments,
    attempts,
    reviewCards,
    reviewEvents,
    settingsRows,
  ] = await Promise.all([
    read('books'),
    read('chapters'),
    read('figures'),
    read('positions'),
    read('bookmarks'),
    read('highlights'),
    read('audioCache'),
    read('collectionBooks'),
    read('readingQueue'),
    read('assessments'),
    read('assessmentAttempts'),
    read('studyReviewCards'),
    read('studyReviewEvents'),
    read('settings'),
  ]);

  const legacyStores = [
    'books',
    'chapters',
    'figures',
    'positions',
    'bookmarks',
    'highlights',
    'audioCache',
    'collectionBooks',
    'readingQueue',
    'assessments',
    'assessmentAttempts',
    'studyReviewCards',
    'studyReviewEvents',
  ];
  for (const name of legacyStores) {
    if (has(name)) legacyDb.deleteObjectStore(name);
  }
  createV5Stores(db);

  const documentsStore = legacyTx.objectStore('documents');
  const chaptersStore = legacyTx.objectStore('chapters');
  const figuresStore = legacyTx.objectStore('figures');
  const positionsStore = legacyTx.objectStore('positions');
  const bookmarksStore = legacyTx.objectStore('bookmarks');
  const highlightsStore = legacyTx.objectStore('highlights');
  const audioStore = legacyTx.objectStore('audioCache');
  const collectionLinksStore = legacyTx.objectStore('collectionDocuments');
  const queueStore = legacyTx.objectStore('readingQueue');
  const assessmentsStore = legacyTx.objectStore('assessments');
  const attemptsStore = legacyTx.objectStore('assessmentAttempts');
  const reviewCardsStore = legacyTx.objectStore('studyReviewCards');
  const reviewEventsStore = legacyTx.objectStore('studyReviewEvents');
  const settingsStore = legacyTx.objectStore('settings');

  const writes: Array<Promise<unknown>> = [];
  for (const row of books) {
    writes.push(
      documentsStore.put({
        ...row,
        format: typeof row.format === 'string' ? row.format : 'pdf',
      }),
    );
  }
  for (const row of chapters) {
    const paragraphs = Array.isArray(row.paragraphs)
      ? row.paragraphs.map((paragraph) =>
          migrateDocumentId(paragraph as LegacyRow),
        )
      : [];
    writes.push(
      chaptersStore.put({ ...migrateDocumentId(row), paragraphs }),
    );
  }
  for (const row of figures) writes.push(figuresStore.put(migrateDocumentId(row)));
  for (const row of positions) writes.push(positionsStore.put(migrateDocumentId(row)));
  for (const row of bookmarks) writes.push(bookmarksStore.put(migrateDocumentId(row)));
  for (const row of highlights) writes.push(highlightsStore.put(migrateDocumentId(row)));
  for (const row of audioRows) writes.push(audioStore.put(migrateDocumentId(row)));
  for (const row of collectionLinks) {
    writes.push(collectionLinksStore.put(migrateDocumentId(row)));
  }
  for (const row of queue) writes.push(queueStore.put(migrateDocumentId(row)));
  for (const row of assessments) writes.push(assessmentsStore.put(migrateDocumentId(row)));
  for (const row of attempts) writes.push(attemptsStore.put(migrateDocumentId(row)));
  for (const row of reviewCards) writes.push(reviewCardsStore.put(migrateDocumentId(row)));
  for (const row of reviewEvents) writes.push(reviewEventsStore.put(migrateDocumentId(row)));
  for (const row of settingsRows) writes.push(settingsStore.put(migrateSettingsRow(row)));
  await Promise.all(writes);
}

export function openGooshDb(): Promise<GooshDb> {
  if (isTauriRuntime()) {
    // SQLite-backed shim implements the IndexedDB transaction subset used by
    // backup restore; regular storage functions dispatch to typed commands.
    return tauriDb.openTauriDbShim() as Promise<GooshDb>;
  }
  if (!dbPromise) {
    dbPromise = openDB<GooshDbSchema>(DB_NAME, DB_VERSION, {
      async upgrade(db, oldVersion, _newVersion, tx) {
        if (oldVersion > 0 && oldVersion < 5) {
          await migrateToV5(db, tx);
          createV7Stores(db);
          createV8Stores(db);
        } else {
          createV5Stores(db);
          createV7Stores(db);
          createV8Stores(db);
        }
        createV9Stores(db);
        if (oldVersion > 0 && oldVersion < 9) {
          await backfillDocumentMeta(tx);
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

export async function listDocuments(): Promise<Document[]> {
  if (isTauriRuntime()) { return tauriDb.listDocuments(); }
  const db = await openGooshDb();
  const documents = await db.getAll('documents');
  return documents
    .filter((book) => (book.deletedAt ?? null) === null)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Lists live document metadata without reading note bodies or PDF bytes.
 * Library, sidebar, and derived-index startup checks use this path; callers
 * that need source content use `getDocument` or `listDocuments`.
 */
export async function listDocumentMetadata(): Promise<Document[]> {
  if (isTauriRuntime()) { return tauriDb.listDocumentMetadata(); }
  const db = await openGooshDb();
  const documents = await db.getAll('documentMeta');
  return documents
    .filter((book) => (book.deletedAt ?? null) === null)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Includes tombstone rows waiting to be pushed to sync. */
export async function listDocumentsIncludingDeleted(): Promise<Document[]> {
  if (isTauriRuntime()) { return tauriDb.listDocumentsIncludingDeleted(); }
  const db = await openGooshDb();
  const documents = await db.getAll('documents');
  return documents.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getDocument(id: string): Promise<Document | undefined> {
  if (isTauriRuntime()) { return tauriDb.getDocument(id); }
  const db = await openGooshDb();
  return db.get('documents', id);
}

export async function putDocument(book: Document): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putDocument(book); return; }
  const db = await openGooshDb();
  const tx = db.transaction(['documents', 'documentMeta'], 'readwrite');
  const writes = [
    tx.objectStore('documents').put(book),
    tx.objectStore('documentMeta').put(documentMetadataFromDocument(book)),
  ];
  await Promise.all(writes);
  await tx.done;
}

export async function putDocumentDetails(
  book: Document,
  chapters: StoredChapter[],
  figures: Figure[],
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putDocumentDetails(book, chapters, figures); return; }
  const db = await openGooshDb();
  const tx = db.transaction(
    ['documents', 'documentMeta', 'chapters', 'figures'],
    'readwrite',
  );
  const bookStore = tx.objectStore('documents');
  const metaStore = tx.objectStore('documentMeta');
  const chapterStore = tx.objectStore('chapters');
  const figureStore = tx.objectStore('figures');
  const existingChapters = await chapterStore
    .index('byDocument')
    .getAll(book.id);
  const existingFigures = await figureStore
    .index('byDocument')
    .getAll(book.id);
  // Queue every write before awaiting so IndexedDB handles them in one
  // pipelined transaction instead of one microtask round-trip per row.
  // Old derived rows are deleted first so note edits do not leave stale chapters.
  const writes: Array<Promise<unknown>> = [
    bookStore.put(book),
    metaStore.put(documentMetadataFromDocument(book)),
  ];
  for (const row of existingChapters) writes.push(chapterStore.delete(row.id));
  for (const row of existingFigures) writes.push(figureStore.delete(row.id));
  for (const chapter of chapters) writes.push(chapterStore.put(chapter));
  for (const figure of figures) writes.push(figureStore.put(figure));
  await Promise.all(writes);
  await tx.done;
}

export async function getChapters(documentId: string): Promise<StoredChapter[]> {
  if (isTauriRuntime()) { return tauriDb.getChapters(documentId); }
  const db = await openGooshDb();
  const chapters = await db.getAllFromIndex('chapters', 'byDocument', documentId);
  return chapters.sort((a, b) => a.orderIndex - b.orderIndex);
}

export async function getFigures(documentId: string): Promise<Figure[]> {
  if (isTauriRuntime()) { return tauriDb.getFigures(documentId); }
  const db = await openGooshDb();
  const figures = await db.getAllFromIndex('figures', 'byDocument', documentId);
  return figures.sort((a, b) => a.orderIndex - b.orderIndex);
}

export function positionId(documentId: string, kind: 'reading' | 'listening'): string {
  return `${documentId}:${kind}`;
}

export async function getPosition(
  documentId: string,
  kind: 'reading' | 'listening',
): Promise<ReadingPosition | null> {
  if (isTauriRuntime()) { return tauriDb.getPosition(documentId, kind); }
  const db = await openGooshDb();
  return (await db.get('positions', positionId(documentId, kind))) ?? null;
}

export async function putPosition(position: ReadingPosition): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.putPosition(position); return; }
  const db = await openGooshDb();
  await db.put('positions', position);
}

export async function listBookmarks(documentId: string): Promise<Bookmark[]> {
  if (isTauriRuntime()) { return tauriDb.listBookmarks(documentId); }
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex('bookmarks', 'byDocument', documentId);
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

export async function listHighlights(documentId: string): Promise<Highlight[]> {
  if (isTauriRuntime()) { return tauriDb.listHighlights(documentId); }
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex('highlights', 'byDocument', documentId);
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

export interface DeletedDocumentSnapshot {
  document: Document;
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
export async function deleteDocumentCascade(
  documentId: string,
): Promise<DeletedDocumentSnapshot | null> {
  if (isTauriRuntime()) { return tauriDb.deleteDocumentCascade(documentId); }
  const db = await openGooshDb();
  const book = await db.get('documents', documentId);
  if (!book) return null;
  const tx = db.transaction(
    [
      'documents',
      'documentMeta',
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
  const chapters = await tx.objectStore('chapters').index('byDocument').getAll(documentId);
  const figures = await tx.objectStore('figures').index('byDocument').getAll(documentId);
  const positions = await tx.objectStore('positions').index('byDocument').getAll(documentId);
  const bookmarks = await tx.objectStore('bookmarks').index('byDocument').getAll(documentId);
  const highlights = await tx.objectStore('highlights').index('byDocument').getAll(documentId);
  const assessments = await tx.objectStore('assessments').index('byDocument').getAll(documentId);
  const assessmentAttempts = await tx
    .objectStore('assessmentAttempts')
    .index('byDocument')
    .getAll(documentId);
  const reviewCards = await tx
    .objectStore('studyReviewCards')
    .index('byDocument')
    .getAll(documentId);
  const reviewEvents = await tx
    .objectStore('studyReviewEvents')
    .index('byDocument')
    .getAll(documentId);
  await tx.objectStore('documents').delete(documentId);
  await tx.objectStore('documentMeta').delete(documentId);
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
    document: book,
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

export async function restoreDocumentSnapshot(
  snapshot: DeletedDocumentSnapshot,
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.restoreDocumentSnapshot(snapshot); return; }
  const db = await openGooshDb();
  const tx = db.transaction(
    [
      'documents',
      'documentMeta',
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
  const restoredDocument = {
    ...snapshot.document,
    deletedAt: null,
    dirty: true,
  };
  await tx.objectStore('documents').put(restoredDocument);
  await tx
    .objectStore('documentMeta')
    .put(documentMetadataFromDocument(restoredDocument));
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

export async function listCachedAudioForDocument(
  documentId: string,
): Promise<CachedTtsAudio[]> {
  if (isTauriRuntime()) { return tauriDb.listCachedAudioForDocument(documentId); }
  const db = await openGooshDb();
  return db.getAllFromIndex('audioCache', 'byDocument', documentId);
}

export async function clearAudioCache(): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.clearAudioCache(); return; }
  const db = await openGooshDb();
  await db.clear('audioCache');
}

export async function deleteAudioCacheForDocument(documentId: string): Promise<number> {
  if (isTauriRuntime()) { return tauriDb.deleteAudioCacheForDocument(documentId); }
  const db = await openGooshDb();
  const tx = db.transaction('audioCache', 'readwrite');
  const rows = await tx.store.index('byDocument').getAll(documentId);
  for (const row of rows) await tx.store.delete(row.cacheKey);
  await tx.done;
  return rows.length;
}

export async function audioCacheUsageRaw(): Promise<
  Array<{ documentId: string; clipCount: number; bytes: number }>
> {
  if (isTauriRuntime()) { return tauriDb.audioCacheUsageRaw(); }
  const db = await openGooshDb();
  const tx = db.transaction('audioCache', 'readonly');
  const usage = new Map<string, { documentId: string; clipCount: number; bytes: number }>();
  let cursor = await tx.store.openCursor();
  while (cursor) {
    const row = cursor.value;
    const current = usage.get(row.documentId) ?? {
      documentId: row.documentId,
      clipCount: 0,
      bytes: 0,
    };
    current.clipCount += 1;
    current.bytes += row.bytes ?? row.audioBytes.byteLength;
    usage.set(row.documentId, current);
    cursor = await cursor.continue();
  }
  await tx.done;
  return [...usage.values()];
}

export async function pruneAudioCache(validDocumentIds: Set<string>): Promise<number> {
  if (isTauriRuntime()) { return tauriDb.pruneAudioCache(validDocumentIds); }
  const db = await openGooshDb();
  const tx = db.transaction('audioCache', 'readwrite');
  let removed = 0;
  let cursor = await tx.store.openCursor();
  while (cursor) {
    if (!validDocumentIds.has(cursor.value.documentId)) {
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
  const tx = db.transaction(['collections', 'collectionDocuments'], 'readwrite');
  const members = await tx
    .objectStore('collectionDocuments')
    .index('byCollection')
    .getAll(id);
  for (const member of members) {
    await tx.objectStore('collectionDocuments').delete(member.id);
  }
  await tx.objectStore('collections').delete(id);
  await tx.done;
}

export function collectionDocumentId(collectionId: string, documentId: string): string {
  return `${collectionId}:${documentId}`;
}

export async function listCollectionDocuments(
  collectionId?: string,
): Promise<CollectionDocument[]> {
  if (isTauriRuntime()) { return tauriDb.listCollectionDocuments(collectionId); }
  const db = await openGooshDb();
  const rows =
    collectionId === undefined
      ? await db.getAll('collectionDocuments')
      : await db.getAllFromIndex('collectionDocuments', 'byCollection', collectionId);
  return rows.sort((a, b) => a.addedAt - b.addedAt);
}

export async function addDocumentToCollection(
  collectionId: string,
  documentId: string,
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.addDocumentToCollection(collectionId, documentId); return; }
  const db = await openGooshDb();
  if (!(await db.get('collections', collectionId))) return;
  const book = await db.get('documents', documentId);
  if (!book || (book.deletedAt ?? null) !== null) return;
  const row: CollectionDocument = {
    id: collectionDocumentId(collectionId, documentId),
    collectionId,
    documentId,
    addedAt: Date.now(),
  };
  const tx = db.transaction('collectionDocuments', 'readwrite');
  const existing = await tx.store.get(row.id);
  if (!existing) await tx.store.put(row);
  await tx.done;
}

export async function removeDocumentFromCollection(
  collectionId: string,
  documentId: string,
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.removeDocumentFromCollection(collectionId, documentId); return; }
  const db = await openGooshDb();
  await db.delete('collectionDocuments', collectionDocumentId(collectionId, documentId));
}

export async function replaceDocumentCollections(
  documentId: string,
  collectionIds: string[],
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.replaceDocumentCollections(documentId, collectionIds); return; }
  const db = await openGooshDb();
  const tx = db.transaction(['collectionDocuments', 'collections'], 'readwrite');
  const existing = await tx
    .objectStore('collectionDocuments')
    .index('byDocument')
    .getAll(documentId);
  const desired = new Set(collectionIds);
  for (const row of existing) {
    if (!desired.has(row.collectionId)) {
      await tx.objectStore('collectionDocuments').delete(row.id);
    }
  }
  for (const cid of desired) {
    const collection = await tx.objectStore('collections').get(cid);
    if (!collection) continue;
    const id = collectionDocumentId(cid, documentId);
    if (!(await tx.objectStore('collectionDocuments').get(id))) {
      await tx.objectStore('collectionDocuments').put({
        id,
        collectionId: cid,
        documentId,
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

export async function addToReadingQueue(documentId: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.addToReadingQueue(documentId); return; }
  const db = await openGooshDb();
  const book = await db.get('documents', documentId);
  if (!book || (book.deletedAt ?? null) !== null) return;
  const existing = await listReadingQueue();
  if (existing.some((item) => item.documentId === documentId)) return;
  await db.put('readingQueue', {
    documentId,
    position: existing.length,
    addedAt: Date.now(),
  });
}

export async function removeFromReadingQueue(documentId: string): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.removeFromReadingQueue(documentId); return; }
  const db = await openGooshDb();
  await db.delete('readingQueue', documentId);
  const remaining = (await listReadingQueue()).filter((i) => i.documentId !== documentId);
  await saveReadingQueue(remaining);
}

export async function moveReadingQueueItem(
  documentId: string,
  delta: number,
): Promise<void> {
  if (isTauriRuntime()) { await tauriDb.moveReadingQueueItem(documentId, delta); return; }
  const items = await listReadingQueue();
  const index = items.findIndex((item) => item.documentId === documentId);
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
  documentId?: string,
): Promise<StudyAssessment[]> {
  if (isTauriRuntime()) { return tauriDb.listAssessments(documentId); }
  const db = await openGooshDb();
  const rows =
    documentId === undefined
      ? await db.getAll('assessments')
      : await db.getAllFromIndex('assessments', 'byDocument', documentId);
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
  documentId: string,
): Promise<StudyAttempt[]> {
  if (isTauriRuntime()) { return tauriDb.listAssessmentAttempts(documentId); }
  const db = await openGooshDb();
  const rows = await db.getAllFromIndex('assessmentAttempts', 'byDocument', documentId);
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

/** Every stored attempt across documents, for library-wide progress selectors. */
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
  documentId?: string;
  assessmentId?: string;
}

export interface ReviewEventFilter {
  documentId?: string;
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
  } else if (filter.documentId !== undefined) {
    rows = await db.getAllFromIndex('studyReviewCards', 'byDocument', filter.documentId);
  } else {
    rows = await db.getAll('studyReviewCards');
  }
  if (filter.assessmentId !== undefined && filter.documentId !== undefined) {
    rows = rows.filter((card) => card.documentId === filter.documentId);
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
  } else if (filter.documentId !== undefined) {
    rows = await db.getAllFromIndex('studyReviewEvents', 'byDocument', filter.documentId);
  } else {
    rows = await db.getAll('studyReviewEvents');
  }
  if (filter.cardId !== undefined && filter.documentId !== undefined) {
    rows = rows.filter((event) => event.documentId === filter.documentId);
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
      'documents',
      'documentMeta',
      'chapters',
      'figures',
      'positions',
      'bookmarks',
      'highlights',
      'settings',
      'audioCache',
      'collections',
      'collectionDocuments',
      'readingQueue',
      'assessments',
      'assessmentAttempts',
      'studyReviewCards',
      'studyReviewEvents',
      'links',
      'graphEntities',
      'graphRelations',
      'graphEvidence',
      'graphTags',
      'graphDocs',
      'graphMeta',
      'retrievalChunks',
      'retrievalVectors',
      'retrievalMeta',
    ],
    'readwrite',
  );
  for (const name of [
    'documents',
    'documentMeta',
    'chapters',
    'figures',
    'positions',
    'bookmarks',
    'highlights',
    'settings',
    'audioCache',
    'collections',
    'collectionDocuments',
    'readingQueue',
    'assessments',
    'assessmentAttempts',
    'studyReviewCards',
    'studyReviewEvents',
    'links',
    'graphEntities',
    'graphRelations',
    'graphEvidence',
    'graphTags',
    'graphDocs',
    'graphMeta',
    'retrievalChunks',
    'retrievalVectors',
    'retrievalMeta',
  ] as const) {
    await tx.objectStore(name).clear();
  }
  await tx.done;
}
