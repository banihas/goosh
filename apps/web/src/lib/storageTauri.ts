/**
 * Tauri storage adapter: mirrors `storage.ts` on top of the Rust SQLite
 * backend (`db_*` commands). The browser IndexedDB implementation in
 * `storage.ts` remains the web path; `storage.ts` dispatches here only when
 * running inside Tauri.
 */
import { invoke } from '@tauri-apps/api/core';
import type {
  Document,
  Bookmark,
  CachedTtsAudio,
  Collection,
  CollectionDocument,
  Figure,
  Highlight,
  KnowledgeState,
  ReadingPosition,
  ReadingQueueItem,
  StoredChapter,
  StudyAssessment,
  StudyAttempt,
  SyncState,
} from '../types';
import type { DeletedDocumentSnapshot } from './storage';
import { documentMetadataFromDocument } from './documentMetadata';
import {
  sortReviewCardsByDue,
  sortReviewEvents,
  type StudyReviewCard,
  type StudyReviewEvent,
} from './study/srs';
import type {
  SearchFilters,
  SearchIndexStatus,
  SearchResponse,
} from './search/types';
import type {
  RetrievalChunk,
  RetrievalMeta,
} from './retrieval/types';
import type {
  RetrievalWireIndex,
  RetrievalWireVector,
} from './retrieval/storage';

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
 * PDF bytes live in the app-data file store on desktop, so documents loaded from
 * SQLite carry an empty placeholder; ReaderPage fetches bytes via `pdf_load`
 * when it needs to render original pages.
 */
function normalizeDocument(book: Document): Document {
  return { ...book, pdfBytes: new ArrayBuffer(0) };
}

function documentPayload(book: Document): Omit<Document, 'pdfBytes'> {
  const { pdfBytes: pdfBytes, ...rest } = book;
  void pdfBytes;
  return rest;
}

export async function listDocuments(): Promise<Document[]> {
  const documents = await invoke<Document[]>('db_list_documents', { includeDeleted: false });
  return documents.map(normalizeDocument);
}

/**
 * Desktop metadata listing. SQLite rows keep the Markdown source inline, so
 * this projects bodies away after the command returns; the FTS index and
 * startup checks then work from metadata only.
 */
export async function listDocumentMetadata(): Promise<Document[]> {
  const documents = await invoke<Document[]>('db_list_documents', {
    includeDeleted: false,
  });
  return documents.map((document) =>
    documentMetadataFromDocument(normalizeDocument(document)),
  );
}

export async function listDocumentsIncludingDeleted(): Promise<Document[]> {
  const documents = await invoke<Document[]>('db_list_documents', { includeDeleted: true });
  return documents.map(normalizeDocument);
}

export async function getDocument(id: string): Promise<Document | undefined> {
  const book = await invoke<Document | null>('db_get_document', { id });
  return book ? normalizeDocument(book) : undefined;
}

export async function putDocument(book: Document): Promise<void> {
  await invoke('db_put_document', { document: documentPayload(book) });
}

export async function putDocumentDetails(
  book: Document,
  chapters: StoredChapter[],
  figures: Figure[],
): Promise<void> {
  await invoke('db_put_document_details', {
    document: documentPayload(book),
    chapters,
    figures,
  });
}

export async function getChapters(documentId: string): Promise<StoredChapter[]> {
  return invoke<StoredChapter[]>('db_get_chapters', { documentId });
}

export async function getFigures(documentId: string): Promise<Figure[]> {
  return invoke<Figure[]>('db_get_figures', { documentId });
}

export async function listPositions(): Promise<ReadingPosition[]> {
  return invoke<ReadingPosition[]>('db_list_positions');
}

export async function getPosition(
  documentId: string,
  kind: 'reading' | 'listening',
): Promise<ReadingPosition | null> {
  const position = await invoke<ReadingPosition | null>('db_get_position', {
    id: `${documentId}:${kind}`,
  });
  return position ?? null;
}

export async function putPosition(position: ReadingPosition): Promise<void> {
  await invoke('db_put_position', { position });
}

export async function listBookmarks(documentId: string): Promise<Bookmark[]> {
  return invoke<Bookmark[]>('db_list_bookmarks', { documentId });
}

export async function putBookmark(bookmark: Bookmark): Promise<void> {
  await invoke('db_put_bookmark', { bookmark });
}

export async function deleteBookmark(id: string): Promise<void> {
  await invoke('db_delete_bookmark', { id });
}

export async function listHighlights(documentId: string): Promise<Highlight[]> {
  return invoke<Highlight[]>('db_list_highlights', { documentId });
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

export async function deleteDocumentCascade(
  documentId: string,
): Promise<DeletedDocumentSnapshot | null> {
  const snapshot = await invoke<DeletedDocumentSnapshot | null>(
    'db_delete_document_cascade',
    { documentId },
  );
  return snapshot ? { ...snapshot, document: normalizeDocument(snapshot.document) } : null;
}

export async function restoreDocumentSnapshot(
  snapshot: DeletedDocumentSnapshot,
): Promise<void> {
  await invoke('db_restore_document_snapshot', { snapshot });
}

/* ---------- Narration audio cache ---------- */

function audioRowToTauri(row: CachedTtsAudio): {
  cacheKey: string;
  documentId: string;
  bytes: number;
  data: Record<string, unknown>;
  audioBase64: string;
} {
  const { audioBytes, ...data } = row;
  return {
    cacheKey: row.cacheKey,
    documentId: row.documentId,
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

export async function listCachedAudioForDocument(
  documentId: string,
): Promise<CachedTtsAudio[]> {
  const rows = await invoke<AudioRowWire[]>('db_list_audio_for_document', { documentId });
  return rows.map(tauriToAudioRow);
}

export async function clearAudioCache(): Promise<void> {
  await invoke('db_clear_audio_cache');
}

export async function deleteAudioCacheForDocument(documentId: string): Promise<number> {
  return invoke<number>('db_delete_audio_for_document', { documentId });
}

export async function audioCacheUsageRaw(): Promise<
  Array<{ documentId: string; clipCount: number; bytes: number }>
> {
  return invoke<Array<{ documentId: string; clipCount: number; bytes: number }>>(
    'db_audio_cache_usage',
  );
}

export async function pruneAudioCache(validDocumentIds: Set<string>): Promise<number> {
  return invoke<number>('db_prune_audio_cache', {
    documentIds: [...validDocumentIds],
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

export function collectionDocumentId(collectionId: string, documentId: string): string {
  return `${collectionId}:${documentId}`;
}

export async function listCollectionDocuments(
  collectionId?: string,
): Promise<CollectionDocument[]> {
  return invoke<CollectionDocument[]>('db_list_collection_documents', {
    collectionId: collectionId ?? null,
  });
}

export async function addDocumentToCollection(
  collectionId: string,
  documentId: string,
): Promise<void> {
  await invoke('db_add_document_to_collection', { collectionId, documentId });
}

export async function removeDocumentFromCollection(
  collectionId: string,
  documentId: string,
): Promise<void> {
  await invoke('db_remove_document_from_collection', { collectionId, documentId });
}

export async function replaceDocumentCollections(
  documentId: string,
  collectionIds: string[],
): Promise<void> {
  await invoke('db_replace_document_collections', { documentId, collectionIds });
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

export async function addToReadingQueue(documentId: string): Promise<void> {
  const book = await getDocument(documentId);
  if (!book || (book.deletedAt ?? null) !== null) return;
  const existing = await listReadingQueue();
  if (existing.some((item) => item.documentId === documentId)) return;
  await saveReadingQueue([
    ...existing,
    { documentId, position: existing.length, addedAt: Date.now() },
  ]);
}

export async function removeFromReadingQueue(documentId: string): Promise<void> {
  await invoke('db_delete_reading_queue', { documentId });
}

export async function moveReadingQueueItem(
  documentId: string,
  delta: number,
): Promise<void> {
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
  await invoke('db_put_assessment', { assessment });
}

export async function getAssessment(
  id: string,
): Promise<StudyAssessment | undefined> {
  const row = await invoke<StudyAssessment | null>('db_get_assessment', { id });
  return row ?? undefined;
}

export async function listAssessments(
  documentId?: string,
): Promise<StudyAssessment[]> {
  return invoke<StudyAssessment[]>('db_list_assessments', {
    documentId: documentId ?? null,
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
  documentId: string,
): Promise<StudyAttempt[]> {
  return invoke<StudyAttempt[]>('db_list_assessment_attempts', { documentId });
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
  filter: { documentId?: string; assessmentId?: string } = {},
): Promise<StudyReviewCard[]> {
  const rows = await invoke<StudyReviewCard[]>('db_list_review_cards', {
    documentId: filter.documentId ?? null,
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
  filter: { documentId?: string; cardId?: string } = {},
): Promise<StudyReviewEvent[]> {
  const rows = await invoke<StudyReviewEvent[]>('db_list_review_events', {
    documentId: filter.documentId ?? null,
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

/* ---------- Library search (SQLite FTS5) ---------- */

export async function searchLibrary(
  query: string,
  filters?: SearchFilters,
  limit?: number,
): Promise<SearchResponse> {
  return invoke<SearchResponse>('search_library', {
    query,
    filters: filters ?? null,
    limit: limit ?? null,
  });
}

export async function searchIndexStatus(): Promise<SearchIndexStatus> {
  return invoke<SearchIndexStatus>('search_index_status');
}

export async function searchIndexDocument(documentId: string): Promise<void> {
  await invoke('search_index_document', { documentId });
}

export async function searchRemoveDocument(documentId: string): Promise<void> {
  await invoke('search_remove_document', { documentId });
}

export async function searchRebuildIndex(): Promise<void> {
  await invoke('search_rebuild_index');
}

/* ---------- Local knowledge graph (derived links/entities/relations) ---------- */

export async function kbLoadState(): Promise<KnowledgeState | null> {
  const state = await invoke<KnowledgeState | null>('kb_load_state');
  return state ?? null;
}

export async function kbReplaceState(state: KnowledgeState): Promise<void> {
  await invoke('kb_replace_state', { knowledge: state });
}

export async function kbClearState(): Promise<void> {
  await invoke('kb_clear_state');
}

/* ---------- Local retrieval index (derived, rebuildable) ---------- */

export async function retrievalLoadIndex(): Promise<{
  meta: RetrievalMeta | null;
  chunks: RetrievalChunk[];
  vectors: RetrievalWireVector[];
} | null> {
  const index = await invoke<{
    meta: RetrievalMeta | null;
    chunks: RetrievalChunk[];
    vectors: RetrievalWireVector[];
  } | null>('retrieval_load_index');
  return index ?? null;
}

export async function retrievalReplaceIndex(index: RetrievalWireIndex): Promise<void> {
  await invoke('retrieval_replace_index', { index });
}

export async function retrievalApplyDocument(
  documentId: string,
  update: {
    chunks?: RetrievalChunk[];
    upsertVectors?: RetrievalWireVector[];
    deleteVectorIds?: string[];
    meta: RetrievalMeta;
  },
): Promise<void> {
  await invoke('retrieval_apply_document', { documentId, update });
}

export async function retrievalRemoveDocument(
  documentId: string,
  meta: RetrievalMeta,
): Promise<void> {
  await invoke('retrieval_remove_document', { documentId, meta });
}

export async function retrievalClearIndex(): Promise<void> {
  await invoke('retrieval_clear_index');
}

/* ---------- Static site folder export (desktop only) ---------- */

export interface StaticSiteFilePayload {
  path: string;
  encoding: 'utf8' | 'base64';
  data: string;
}

export interface StaticSiteWriteResult {
  directory: string;
  fileCount: number;
  totalBytes: number;
  files: string[];
}

/** Prompts for a folder and writes the exported site; null means cancelled. */
export async function exportStaticSiteFiles(
  files: StaticSiteFilePayload[],
): Promise<StaticSiteWriteResult | null> {
  return invoke<StaticSiteWriteResult | null>('export_static_site', {
    filesInput: files,
  });
}

/* ---------- Transactional shim used by backup restore ---------- */

type StoreName =
  | 'documents'
  | 'chapters'
  | 'figures'
  | 'positions'
  | 'bookmarks'
  | 'highlights'
  | 'collections'
  | 'collectionDocuments'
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
  return store === 'readingQueue' ? 'documentId' : 'id';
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
        if (name !== 'byDocument' && name !== 'byAssessment') {
          throw new Error(`Unsupported index: ${name}`);
        }
        const indexField = name === 'byDocument' ? 'documentId' : 'assessmentId';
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
