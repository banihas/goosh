import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_READER_SETTINGS,
  DEFAULT_TEXT_FILTER,
  DEFAULT_TTS_SETTINGS,
  type AppSettings,
  type Document,
  type Highlight,
  type HighlightColor,
  type ReaderSettings,
  type ReadingPosition,
  type SyncState,
} from '../../types';
import {
  addDocumentToCollection,
  deleteBookmark,
  deleteCollection as deleteCollectionStorage,
  deleteDocumentCascade,
  getChapters,
  getCollection,
  getHighlight,
  getPosition,
  getSetting,
  getSyncState,
  listAllHighlights,
  listBookmarks,
  listCollectionDocuments,
  listCollections,
  listDocumentsIncludingDeleted,
  listPositions,
  putBookmark,
  putCollection,
  putDocument,
  putDocumentDetails,
  putHighlight,
  putPosition,
  removeDocumentFromCollection,
  setSetting,
  setSyncState,
} from '../storage';
import { resolveDocumentFormat } from '../bookSource';
import { normalizeTextFilter } from '../textFilter';
import { countNoteWords, deriveNoteChapters } from '../notes';
import { defaultKnowledgeStorage } from '../knowledge/storage';
import { getGraphStatusSnapshot } from '../knowledge';
import { emptyKnowledgeState } from '../knowledge/derive';
import { getRetrievalStatus } from '../retrieval/api';
import { RETRIEVAL_CHUNKER_VERSION, RETRIEVAL_INDEX_VERSION } from '../retrieval/types';
import type { Link } from '../../types';
import { normalizeStudySettings } from '../study/settings';
import { normalizeReaderTheme, parseReaderTheme } from '../theme';
import { normalizeTtsSettings, ttsSettingsFromJson, ttsSettingsToJson } from '../tts/settings';
import type {
  RemoteBook,
  RemoteHighlight,
  RemoteReadingPosition,
  RemoteSettings,
  RemoteSyncedAnnotation,
  RemoteSyncedCollection,
  RemoteSyncedCollectionDocument,
  RemoteSyncedDocument,
  RemoteSyncedIndexMeta,
  RemoteSyncedLink,
} from './models';

export type ApplyRemoteBookStatus =
  | 'applied'
  | 'skippedDirty'
  | 'tombstoned'
  | 'unchanged';
export type ApplyRemoteDocumentStatus =
  | 'applied'
  | 'skippedDirty'
  | 'tombstoned'
  | 'unchanged';

export interface SyncRepository {
  getSyncState(): Promise<SyncState>;
  bindSyncUser(userId: string, email: string): Promise<void>;
  resetSyncBinding(): Promise<void>;
  findBookByHash(bookHash: string): Promise<Document | undefined>;
  markAllSyncableDirty(): Promise<void>;
  setLastSyncedAt(timestamp: number): Promise<void>;
  getDirtyBooks(): Promise<Document[]>;
  clearBooksDirty(ids: string[]): Promise<void>;
  getSourceUploadCandidates(): Promise<Document[]>;
  getUploadedSourceHashes(): Promise<string[]>;
  markSourceUploaded(bookHash: string): Promise<void>;
  unmarkSourceUploaded(bookHash: string): Promise<void>;
  applyRemoteBook(remote: RemoteBook): Promise<ApplyRemoteBookStatus>;
  isMetadataOnlyBook(bookHash: string): Promise<boolean>;
  applyRemoteCover(bookHash: string, coverDataUrl: string): Promise<void>;
  getDirtyReadingPositions(): Promise<Array<{ position: ReadingPosition; book: Document }>>;
  clearReadingPositionsDirty(ids: string[]): Promise<void>;
  applyRemoteReadingPosition(remote: RemoteReadingPosition): Promise<boolean>;
  isReadingPositionDirty(bookHash: string): Promise<boolean>;
  getDirtyHighlights(): Promise<Array<{ highlight: Highlight; book: Document }>>;
  clearHighlightsDirty(ids: string[]): Promise<void>;
  applyRemoteHighlight(remote: RemoteHighlight): Promise<boolean>;
  isHighlightDirty(id: string): Promise<boolean>;
  getSettingsForPush(): Promise<AppSettings>;
  isSettingsDirty(): Promise<boolean>;
  clearSettingsDirty(): Promise<void>;
  applyRemoteSettings(remote: RemoteSettings): Promise<boolean>;
  getWorkspaceId(): Promise<string | null>;
  setWorkspaceId(workspaceId: string | null): Promise<void>;
  getDirtySyncedDocuments(): Promise<RemoteSyncedDocument[]>;
  applyRemoteSyncedDocument(
    remote: RemoteSyncedDocument,
  ): Promise<ApplyRemoteDocumentStatus>;
  getDirtySyncedAnnotations(): Promise<RemoteSyncedAnnotation[]>;
  commitSyncedAnnotations(rows: RemoteSyncedAnnotation[]): Promise<void>;
  applyRemoteSyncedAnnotation(remote: RemoteSyncedAnnotation): Promise<boolean>;
  getDirtySyncedLinks(): Promise<RemoteSyncedLink[]>;
  commitSyncedLinks(rows: RemoteSyncedLink[]): Promise<void>;
  applyRemoteSyncedLink(remote: RemoteSyncedLink): Promise<boolean>;
  getDirtySyncedCollections(): Promise<{
    collections: RemoteSyncedCollection[];
    collectionDocuments: RemoteSyncedCollectionDocument[];
  }>;
  commitSyncedCollections(
    collections: RemoteSyncedCollection[],
    collectionDocuments: RemoteSyncedCollectionDocument[],
  ): Promise<void>;
  applyRemoteSyncedCollection(remote: RemoteSyncedCollection): Promise<boolean>;
  applyRemoteSyncedCollectionDocument(
    remote: RemoteSyncedCollectionDocument,
  ): Promise<boolean>;
  getLocalIndexMeta(workspaceId: string): Promise<RemoteSyncedIndexMeta>;
  applyRemoteSyncedIndexMeta(remote: RemoteSyncedIndexMeta): Promise<void>;
  getSyncedIndexMeta(): Promise<RemoteSyncedIndexMeta | null>;
}

export function remoteBookHash(book: Pick<Document, 'id' | 'contentHash'>): string {
  return book.contentHash || book.id;
}

export function localBookIdForHash(hash: string): string {
  return `bk_${hash.slice(0, 20)}`;
}

function mergeSettings(raw: Partial<AppSettings> | undefined): AppSettings {
  const source = { ...(raw ?? {}) } as Record<string, unknown>;
  delete source.chromeTheme;
  const patch = source as Partial<AppSettings>;
  return {
    ...DEFAULT_APP_SETTINGS,
    ...patch,
    reader: {
      ...DEFAULT_READER_SETTINGS,
      ...(patch.reader ?? {}),
      theme: normalizeReaderTheme(patch.reader?.theme),
      showNarrationHighlight: patch.reader?.showNarrationHighlight !== false,
    },
    textFilter: normalizeTextFilter({
      ...DEFAULT_TEXT_FILTER,
      ...(patch.textFilter ?? {}),
    }),
    tts: normalizeTtsSettings(patch.tts ?? DEFAULT_TTS_SETTINGS),
    study: normalizeStudySettings(patch.study),
  };
}

export function stripLocalOnlyReaderSettings(reader: ReaderSettings): string {
  return JSON.stringify({
    fontFamily: 'Atkinson Hyperlegible',
    fontSize: reader.fontSize,
    lineHeight: reader.lineHeight,
    theme: reader.theme,
  });
}

export function mergeLocalReaderSettings(
  remoteJson: string,
  local: ReaderSettings,
): ReaderSettings {
  let remote: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(remoteJson) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      remote = parsed as Record<string, unknown>;
    }
  } catch {
    remote = {};
  }
  // Legacy synced values (night/paper/sepia) migrate on pull; invalid or
  // missing values keep this device's current theme.
  const theme = parseReaderTheme(remote.theme) ?? local.theme;
  const fontSize =
    typeof remote.fontSize === 'number' && Number.isFinite(remote.fontSize)
      ? Math.min(34, Math.max(14, remote.fontSize))
      : local.fontSize;
  const lineHeight =
    typeof remote.lineHeight === 'number' && Number.isFinite(remote.lineHeight)
      ? Math.min(2.4, Math.max(1.2, remote.lineHeight))
      : local.lineHeight;
  return {
    ...local,
    theme,
    fontSize,
    lineHeight,
    measure:
      typeof remote.measureChars === 'number'
        ? remote.measureChars
        : local.measure,
  };
}

function mapRemoteHighlightColor(color: string): HighlightColor {
  if (color === 'amber' || color === 'yellow') return 'amber';
  if (color === 'rose' || color === 'pink' || color === 'red') return 'rose';
  if (color === 'teal' || color === 'blue' || color === 'green') return 'teal';
  if (color === 'violet' || color === 'purple') return 'violet';
  return 'amber';
}

export class IndexedDbSyncRepository implements SyncRepository {
  async getSyncState(): Promise<SyncState> {
    return getSyncState();
  }

  async bindSyncUser(userId: string, email: string): Promise<void> {
    const state = await getSyncState();
    await setSyncState({ ...state, userId, boundEmail: email });
  }

  async resetSyncBinding(): Promise<void> {
    await setSyncState({ userId: null, boundEmail: '', lastSyncedAt: null });
    await setSetting(SYNC_UPLOADED_SOURCES_KEY, []);
  }

  async markAllSyncableDirty(): Promise<void> {
    const documents = await listDocumentsIncludingDeleted();
    for (const book of documents) {
      if ((book.deletedAt ?? null) === null && book.dirty !== true) {
        await putDocument({ ...book, dirty: true });
      }
    }
    const positions = await listPositions();
    for (const position of positions) {
      if (position.kind === 'reading' && position.dirty !== true) {
        await putPosition({ ...position, dirty: true });
      }
    }
    const highlights = await listAllHighlights();
    for (const highlight of highlights) {
      if ((highlight.deletedAt ?? null) === null && highlight.dirty !== true) {
        await putHighlight({ ...highlight, dirty: true });
      }
    }
    const stored = await getSetting<Partial<AppSettings> | undefined>(
      'appSettings',
      undefined,
    );
    await setSetting('appSettings', {
      ...mergeSettings(stored),
      syncDirty: true,
    });
  }

  async setLastSyncedAt(timestamp: number): Promise<void> {
    const state = await getSyncState();
    await setSyncState({ ...state, lastSyncedAt: timestamp });
  }

  async findBookByHash(
    bookHash: string,
  ): Promise<Document | undefined> {
    const documents = await listDocumentsIncludingDeleted();
    return documents.find(
      (book) =>
        (book.contentHash && book.contentHash === bookHash) ||
        book.id === bookHash ||
        book.id === localBookIdForHash(bookHash),
    );
  }

  async getDirtyBooks(): Promise<Document[]> {
    const documents = await listDocumentsIncludingDeleted();
    return documents.filter((book) => book.dirty === true);
  }

  async clearBooksDirty(ids: string[]): Promise<void> {
    const documents = await listDocumentsIncludingDeleted();
    const byId = new Map(documents.map((book) => [book.id, book]));
    for (const id of ids) {
      const book = byId.get(id);
      if (book) await putDocument({ ...book, dirty: false });
    }
  }

  async getSourceUploadCandidates(): Promise<Document[]> {
    const documents = await listDocumentsIncludingDeleted();
    return documents.filter(
      (book) =>
        (book.deletedAt ?? null) === null &&
        book.format !== 'markdown' &&
        book.hasLocalPdf !== false,
    );
  }

  async getUploadedSourceHashes(): Promise<string[]> {
    const stored = await getSetting<string[]>(SYNC_UPLOADED_SOURCES_KEY, []);
    return Array.isArray(stored)
      ? stored.filter((hash): hash is string => typeof hash === 'string')
      : [];
  }

  async markSourceUploaded(bookHash: string): Promise<void> {
    const hashes = await this.getUploadedSourceHashes();
    if (hashes.includes(bookHash)) return;
    await setSetting(SYNC_UPLOADED_SOURCES_KEY, [...hashes, bookHash]);
  }

  async unmarkSourceUploaded(bookHash: string): Promise<void> {
    const hashes = await this.getUploadedSourceHashes();
    if (!hashes.includes(bookHash)) return;
    await setSetting(
      SYNC_UPLOADED_SOURCES_KEY,
      hashes.filter((hash) => hash !== bookHash),
    );
  }

  async applyRemoteBook(remote: RemoteBook): Promise<ApplyRemoteBookStatus> {
    const format = resolveDocumentFormat(remote.format, remote.sourceFileName);
    const local = await this.findBookByHash(remote.bookHash);
    if (local) {
      if (local.dirty === true) return 'skippedDirty';
      if (remote.deletedAt !== null) {
        await deleteDocumentCascade(local.id);
        return 'tombstoned';
      }
      // Metadata-only placeholders adopt the remote format (fixes older
      // placeholders wrongly created as PDF); local documents keep theirs.
      const nextFormat =
        local.hasLocalPdf === false ? format : local.format;
      const nextTitle = remote.title || 'Untitled';
      const nextFileName = remote.sourceFileName || local.fileName;
      const nextLastOpenedAt = remote.lastOpenedAt ?? local.lastOpenedAt;
      if (
        local.format === nextFormat &&
        local.title === nextTitle &&
        local.author === remote.author &&
        local.pageCount === remote.pageCount &&
        local.fileName === nextFileName &&
        (local.lastOpenedAt ?? null) === (nextLastOpenedAt ?? null) &&
        (local.deletedAt ?? null) === null
      ) {
        return 'unchanged';
      }
      const updated: Document = {
        ...local,
        format: nextFormat,
        title: nextTitle,
        author: remote.author,
        pageCount: remote.pageCount,
        fileName: nextFileName,
        lastOpenedAt: nextLastOpenedAt,
        updatedAt: Date.now(),
        deletedAt: null,
        dirty: false,
      };
      if (
        nextFormat === 'markdown' &&
        local.format !== 'markdown' &&
        local.hasLocalPdf === false
      ) {
        await putDocumentDetails(
          updated,
          deriveNoteChapters(
            updated.id,
            updated.content ?? '',
            updated.title,
          ),
          [],
        );
      } else {
        await putDocument(updated);
      }
      return 'applied';
    }
    if (remote.deletedAt !== null) return 'tombstoned';
    const id = localBookIdForHash(remote.bookHash);
    const created: Document = {
      id,
      format,
      title: remote.title || 'Untitled',
      author: remote.author,
      fileName: remote.sourceFileName,
      contentHash: remote.bookHash,
      pageCount: remote.pageCount,
      coverDataUrl: null,
      description: '',
      tags: [],
      collection: null,
      createdAt: remote.addedAt,
      updatedAt: Date.now(),
      lastOpenedAt: remote.lastOpenedAt,
      listenedAt: null,
      sizeBytes: 0,
      pdfBytes: new ArrayBuffer(0),
      toc: [],
      progressPercent: 0,
      progressChapterTitle: null,
      finished: false,
      sample: false,
      hasLocalPdf: false,
      dirty: false,
      deletedAt: null,
      ...(format === 'markdown' ? { content: '', wordCount: 0 } : {}),
    };
    if (format === 'markdown') {
      await putDocumentDetails(
        created,
        deriveNoteChapters(created.id, '', created.title),
        [],
      );
    } else {
      await putDocument(created);
    }
    return 'applied';
  }

  async isMetadataOnlyBook(bookHash: string): Promise<boolean> {
    const book = await this.findBookByHash(bookHash);
    return Boolean(book && book.hasLocalPdf === false);
  }

  async applyRemoteCover(bookHash: string, coverDataUrl: string): Promise<void> {
    const book = await this.findBookByHash(bookHash);
    if (!book) return;
    await putDocument({ ...book, coverDataUrl });
  }

  async getDirtyReadingPositions(): Promise<
    Array<{ position: ReadingPosition; book: Document }>
  > {
    const rows = await listPositions();
    const documents = await listDocumentsIncludingDeleted();
    const byId = new Map(documents.map((book) => [book.id, book]));
    const out: Array<{ position: ReadingPosition; book: Document }> = [];
    for (const position of rows) {
      if (position.dirty !== true) continue;
      if (position.kind !== 'reading' && position.kind !== 'listening') continue;
      // Flutter syncs the reading position only; listening stays device-local.
      if (position.kind === 'listening') continue;
      const book = byId.get(position.documentId);
      if (book) out.push({ position, book });
    }
    return out;
  }

  async clearReadingPositionsDirty(ids: string[]): Promise<void> {
    const rows = await listPositions();
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of ids) {
      const row = byId.get(id);
      if (row) await putPosition({ ...row, dirty: false });
    }
  }

  async applyRemoteReadingPosition(remote: RemoteReadingPosition): Promise<boolean> {
    const book = await this.findBookByHash(remote.bookHash);
    if (!book || (book.deletedAt ?? null) !== null) return false;
    const existing = await getPosition(book.id, 'reading');
    if (existing?.dirty === true) return false;
    const percent = Math.min(100, Math.max(0, remote.percent * 100));
    if (
      existing &&
      existing.chapterId === remote.chapterId &&
      existing.paragraphId === remote.paragraphId &&
      existing.charOffset === remote.charOffset &&
      existing.percent === percent &&
      existing.finished === remote.finished
    ) {
      return false;
    }
    const position: ReadingPosition = {
      id: `${book.id}:reading`,
      documentId: book.id,
      kind: 'reading',
      chapterId: remote.chapterId,
      paragraphId: remote.paragraphId,
      pageIndex: existing?.pageIndex ?? 0,
      percent,
      charOffset: remote.charOffset,
      finished: remote.finished,
      updatedAt: Date.now(),
      dirty: false,
    };
    await putPosition(position);
    const chapters = await getChapters(book.id);
    const chapterTitle =
      chapters.find((chapter) => chapter.id === remote.chapterId)?.title ?? null;
    await putDocument({
      ...book,
      progressPercent: position.percent,
      progressChapterTitle: chapterTitle,
      finished: remote.finished,
    });
    return true;
  }

  async isReadingPositionDirty(bookHash: string): Promise<boolean> {
    const book = await this.findBookByHash(bookHash);
    if (!book) return false;
    const position = await getPosition(book.id, 'reading');
    return position?.dirty === true;
  }

  async getDirtyHighlights(): Promise<
    Array<{ highlight: Highlight; book: Document }>
  > {
    const rows = await listAllHighlights();
    const documents = await listDocumentsIncludingDeleted();
    const byId = new Map(documents.map((book) => [book.id, book]));
    const out: Array<{ highlight: Highlight; book: Document }> = [];
    for (const highlight of rows) {
      if (highlight.dirty !== true) continue;
      const book = byId.get(highlight.documentId);
      if (book) out.push({ highlight, book });
    }
    return out;
  }

  async clearHighlightsDirty(ids: string[]): Promise<void> {
    const rows = await listAllHighlights();
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of ids) {
      const row = byId.get(id);
      if (row) await putHighlight({ ...row, dirty: false });
    }
  }

  async applyRemoteHighlight(remote: RemoteHighlight): Promise<boolean> {
    const book = await this.findBookByHash(remote.bookHash);
    if (!book || (book.deletedAt ?? null) !== null) return false;
    const existing = await getHighlight(remote.id);
    if (existing?.dirty === true) return false;
    const start = remote.startOffset;
    const end = Math.max(remote.startOffset + 1, remote.endOffset);
    const color = mapRemoteHighlightColor(remote.color);
    if (
      existing &&
      existing.documentId === book.id &&
      existing.chapterId === remote.chapterId &&
      existing.paragraphId === remote.paragraphId &&
      existing.start === start &&
      existing.end === end &&
      existing.color === color &&
      existing.createdAt === remote.createdAt &&
      (existing.deletedAt ?? null) === (remote.deletedAt ?? null)
    ) {
      return false;
    }
    const highlight: Highlight = {
      id: remote.id,
      documentId: book.id,
      chapterId: remote.chapterId,
      paragraphId: remote.paragraphId,
      start,
      end,
      text: existing?.text ?? '',
      color,
      note: existing?.note ?? '',
      createdAt: remote.createdAt,
      updatedAt: Date.now(),
      deletedAt: remote.deletedAt,
      dirty: false,
    };
    await putHighlight(highlight);
    return true;
  }

  async isHighlightDirty(id: string): Promise<boolean> {
    const row = await getHighlight(id);
    return row?.dirty === true;
  }

  async getSettingsForPush(): Promise<AppSettings> {
    const stored = await getSetting<Partial<AppSettings> | undefined>(
      'appSettings',
      undefined,
    );
    return mergeSettings(stored);
  }

  async isSettingsDirty(): Promise<boolean> {
    const settings = await this.getSettingsForPush();
    return settings.syncDirty === true;
  }

  async clearSettingsDirty(): Promise<void> {
    const stored = await getSetting<Partial<AppSettings> | undefined>(
      'appSettings',
      undefined,
    );
    await setSetting('appSettings', { ...mergeSettings(stored), syncDirty: false });
  }

  async applyRemoteSettings(remote: RemoteSettings): Promise<boolean> {
    const stored = await getSetting<Partial<AppSettings> | undefined>(
      'appSettings',
      undefined,
    );
    const current = mergeSettings(stored);
    if (current.syncDirty === true) return false;
    const reader = mergeLocalReaderSettings(remote.readerJson, current.reader);
    const tts = normalizeTtsSettings(ttsSettingsFromJson(remote.ttsJson));
    if (
      JSON.stringify(reader) === JSON.stringify(current.reader) &&
      JSON.stringify(tts) === JSON.stringify(current.tts)
    ) {
      return false;
    }
    const next: AppSettings = {
      ...current,
      reader,
      tts,
      syncDirty: false,
    };
    await setSetting('appSettings', next);
    return true;
  }

  /* ---------- Workspace-scoped knowledge sync ---------- */

  async getWorkspaceId(): Promise<string | null> {
    return getSetting<string | null>(SYNC_WORKSPACE_KEY, null);
  }

  async setWorkspaceId(workspaceId: string | null): Promise<void> {
    await setSetting(SYNC_WORKSPACE_KEY, workspaceId);
  }

  private async loadKnowledgeBaseline(): Promise<KnowledgeBaseline> {
    const workspaceId = await this.getWorkspaceId();
    const stored = await getSetting<KnowledgeBaseline | undefined>(
      SYNC_KNOWLEDGE_BASELINE_KEY,
      undefined,
    );
    if (
      stored &&
      typeof stored === 'object' &&
      stored.workspaceId === workspaceId &&
      stored.links &&
      stored.bookmarks &&
      stored.collections &&
      stored.collectionDocuments
    ) {
      return stored;
    }
    return {
      workspaceId,
      links: {},
      bookmarks: {},
      collections: {},
      collectionDocuments: {},
    };
  }

  private async saveKnowledgeBaseline(baseline: KnowledgeBaseline): Promise<void> {
    await setSetting(SYNC_KNOWLEDGE_BASELINE_KEY, baseline);
  }

  async getDirtySyncedDocuments(): Promise<RemoteSyncedDocument[]> {
    const documents = await listDocumentsIncludingDeleted();
    return documents
      .filter((document) => document.dirty === true)
      .map(documentToRemoteSyncedDocument);
  }

  async applyRemoteSyncedDocument(
    remote: RemoteSyncedDocument,
  ): Promise<ApplyRemoteDocumentStatus> {
    let local = await this.findBookByHash(remote.documentHash);
    if (local) {
      if (local.dirty === true) return 'skippedDirty';
      if (remote.deletedAt !== null) {
        await deleteDocumentCascade(local.id);
        return 'tombstoned';
      }
      const metadata = parseDocumentSyncMetadata(remote.metadata);
      const nextContent =
        remote.format === 'markdown' ? remote.content ?? local.content ?? '' : local.content;
      const next: Document = {
        ...local,
        format: remote.format,
        title: remote.title || 'Untitled',
        author: remote.author,
        tags: [...remote.tags],
        content: nextContent,
        wordCount:
          metadata.wordCount ??
          (remote.format === 'markdown'
            ? countNoteWords(nextContent ?? '')
            : local.wordCount),
        pageCount: metadata.pageCount ?? local.pageCount,
        language: metadata.language ?? local.language,
        ocrStatus: metadata.ocrStatus ?? local.ocrStatus,
        fileName: metadata.sourceFileName || local.fileName,
        contentHash: remote.documentHash,
        createdAt: remote.addedAt || local.createdAt,
        lastOpenedAt: maxNullable(local.lastOpenedAt, remote.lastOpenedAt),
        updatedAt: remote.updatedAt ?? Date.now(),
        deletedAt: null,
        dirty: false,
      };
      const changed =
        next.title !== local.title ||
        next.author !== local.author ||
        next.format !== local.format ||
        next.tags.join('\u0000') !== local.tags.join('\u0000') ||
        next.content !== local.content ||
        next.updatedAt !== local.updatedAt ||
        next.fileName !== local.fileName;
      if (!changed) return 'unchanged';
      if (next.format === 'markdown' && next.content !== local.content) {
        await putDocumentDetails(
          next,
          deriveNoteChapters(next.id, next.content ?? '', next.title),
          [],
        );
      } else {
        await putDocument(next);
      }
      return 'applied';
    }
    if (remote.deletedAt !== null) return 'tombstoned';
    const metadata = parseDocumentSyncMetadata(remote.metadata);
    const id = localBookIdForHash(remote.documentHash);
    const content = remote.format === 'markdown' ? remote.content ?? '' : undefined;
    const created: Document = {
      id,
      format: remote.format,
      title: remote.title || 'Untitled',
      author: remote.author,
      fileName: metadata.sourceFileName || '',
      contentHash: remote.documentHash,
      pageCount: metadata.pageCount ?? 0,
      coverDataUrl: null,
      description: '',
      tags: [...remote.tags],
      collection: null,
      createdAt: remote.addedAt || Date.now(),
      updatedAt: remote.updatedAt ?? Date.now(),
      lastOpenedAt: remote.lastOpenedAt,
      listenedAt: null,
      sizeBytes: 0,
      pdfBytes: new ArrayBuffer(0),
      toc: [],
      progressPercent: 0,
      progressChapterTitle: null,
      finished: false,
      sample: false,
      hasLocalPdf: false,
      dirty: false,
      deletedAt: null,
      ...(remote.format === 'markdown'
        ? {
            content,
            wordCount: metadata.wordCount ?? countNoteWords(content ?? ''),
          }
        : {}),
      ...(metadata.pageCount !== undefined ? { pageCount: metadata.pageCount } : {}),
      ...(metadata.language ? { language: metadata.language } : {}),
      ...(metadata.ocrStatus ? { ocrStatus: metadata.ocrStatus } : {}),
    };
    if (created.format === 'markdown') {
      await putDocumentDetails(
        created,
        deriveNoteChapters(created.id, created.content ?? '', created.title),
        [],
      );
    } else {
      await putDocument(created);
    }
    return 'applied';
  }

  async getDirtySyncedAnnotations(): Promise<RemoteSyncedAnnotation[]> {
    const documents = await listDocumentsIncludingDeleted();
    const byId = new Map(documents.map((document) => [document.id, document]));
    const rows = new Map<string, RemoteSyncedAnnotation>();

    for (const highlight of await listAllHighlights()) {
      if (highlight.dirty !== true) continue;
      const document = byId.get(highlight.documentId);
      if (!document) continue;
      rows.set(highlight.id, {
        id: highlight.id,
        documentHash: remoteBookHash(document),
        kind: 'highlight',
        chapterId: highlight.chapterId,
        paragraphId: highlight.paragraphId,
        startOffset: highlight.start,
        endOffset: highlight.end,
        color: highlight.color,
        text: highlight.text,
        note: highlight.note,
        anchor: {},
        createdAt: highlight.createdAt,
        deletedAt: highlight.deletedAt ?? null,
      });
    }

    for (const position of await listPositions()) {
      if (position.dirty !== true) continue;
      const document = byId.get(position.documentId);
      if (!document) continue;
      const kind =
        position.kind === 'listening' ? 'listening_position' : 'reading_position';
      const id = `${remoteBookHash(document)}:${kind}`;
      rows.set(id, {
        id,
        documentHash: remoteBookHash(document),
        kind,
        chapterId: position.chapterId,
        paragraphId: position.paragraphId,
        pageIndex: position.pageIndex,
        percent: Math.min(1, Math.max(0, position.percent / 100)),
        finished: position.finished === true,
        charOffset: position.charOffset ?? 0,
        anchor: {},
        createdAt: position.updatedAt,
        deletedAt: null,
      });
    }

    const baseline = await this.loadKnowledgeBaseline();
    const seenBookmarks = new Set<string>();
    for (const document of documents) {
      if ((document.deletedAt ?? null) !== null) continue;
      for (const bookmark of await listBookmarks(document.id)) {
        const row = remoteAnnotationFromBookmark(bookmark, document);
        seenBookmarks.add(row.id);
        const signature = annotationSignature(row);
        if (baseline.bookmarks[row.id]?.signature !== signature) {
          rows.set(row.id, row);
        }
      }
    }
    for (const [id, entry] of Object.entries(baseline.bookmarks)) {
      if (!seenBookmarks.has(id)) {
        rows.set(id, { ...entry.row, deletedAt: Date.now() });
      }
    }
    return [...rows.values()];
  }

  async commitSyncedAnnotations(rows: RemoteSyncedAnnotation[]): Promise<void> {
    const baseline = await this.loadKnowledgeBaseline();
    const documents = await listDocumentsIncludingDeleted();
    const byHash = new Map(documents.map((document) => [remoteBookHash(document), document]));
    let baselineChanged = false;
    for (const row of rows) {
      if (row.kind === 'highlight') {
        const existing = await getHighlight(row.id);
        if (existing?.dirty === true) {
          await putHighlight({ ...existing, dirty: false });
        }
      } else if (row.kind === 'reading_position' || row.kind === 'listening_position') {
        const document = byHash.get(row.documentHash);
        if (!document) continue;
        const kind = row.kind === 'listening_position' ? 'listening' : 'reading';
        const existing = await getPosition(document.id, kind);
        if (existing?.dirty === true) {
          await putPosition({ ...existing, dirty: false });
        }
      } else if (row.kind === 'bookmark') {
        if (row.deletedAt !== null) {
          if (baseline.bookmarks[row.id]) {
            delete baseline.bookmarks[row.id];
            baselineChanged = true;
          }
        } else {
          baseline.bookmarks[row.id] = {
            signature: annotationSignature(row),
            row: { ...row, deletedAt: null },
          };
          baselineChanged = true;
        }
      }
    }
    if (baselineChanged) await this.saveKnowledgeBaseline(baseline);
  }

  async applyRemoteSyncedAnnotation(
    remote: RemoteSyncedAnnotation,
  ): Promise<boolean> {
    const documents = await listDocumentsIncludingDeleted();
    const document = documents.find(
      (item) => remoteBookHash(item) === remote.documentHash,
    );
    if (!document) return false;
    if (remote.kind === 'highlight') {
      const existing = await getHighlight(remote.id);
      if (existing?.dirty === true) return false;
      if (remote.deletedAt !== null) {
        if (!existing) return false;
        await putHighlight({
          ...existing,
          deletedAt: remote.deletedAt,
          updatedAt: Date.now(),
          dirty: false,
        });
        return true;
      }
      const start = remote.startOffset ?? 0;
      const end = Math.max(start + 1, remote.endOffset ?? start + 1);
      await putHighlight({
        id: remote.id,
        documentId: document.id,
        chapterId: remote.chapterId ?? '',
        paragraphId: remote.paragraphId ?? '',
        start,
        end,
        text: remote.text ?? existing?.text ?? '',
        color: mapRemoteHighlightColor(remote.color ?? 'yellow'),
        note: remote.note ?? existing?.note ?? '',
        createdAt: remote.createdAt,
        updatedAt: Date.now(),
        deletedAt: null,
        dirty: false,
      });
      return true;
    }
    if (remote.kind === 'bookmark') {
      const baseline = await this.loadKnowledgeBaseline();
      if (remote.deletedAt !== null) {
        const existing = (await listBookmarks(document.id)).find(
          (bookmark) => bookmark.id === remote.id,
        );
        if (baseline.bookmarks[remote.id]) {
          delete baseline.bookmarks[remote.id];
          await this.saveKnowledgeBaseline(baseline);
        }
        if (!existing) return false;
        await deleteBookmark(remote.id);
        return true;
      }
      const anchorChapterTitle =
        remote.anchor && typeof remote.anchor.chapterTitle === 'string'
          ? remote.anchor.chapterTitle
          : '';
      await putBookmark({
        id: remote.id,
        documentId: document.id,
        chapterId: remote.chapterId ?? '',
        paragraphId: remote.paragraphId ?? '',
        label: remote.label ?? '',
        chapterTitle: anchorChapterTitle,
        createdAt: remote.createdAt,
      });
      baseline.bookmarks[remote.id] = {
        signature: annotationSignature(remote),
        row: { ...remote, deletedAt: null },
      };
      await this.saveKnowledgeBaseline(baseline);
      return true;
    }
    const kind = remote.kind === 'listening_position' ? 'listening' : 'reading';
    const existing = await getPosition(document.id, kind);
    if (existing?.dirty === true) return false;
    if (remote.deletedAt !== null) return false;
    const percent = Math.min(100, Math.max(0, (remote.percent ?? 0) * 100));
    const position: ReadingPosition = {
      id: `${document.id}:${kind}`,
      documentId: document.id,
      kind,
      chapterId: remote.chapterId ?? '',
      paragraphId: remote.paragraphId ?? '',
      pageIndex: remote.pageIndex ?? existing?.pageIndex ?? 0,
      percent,
      charOffset: remote.charOffset ?? 0,
      finished: remote.finished === true,
      updatedAt: Date.now(),
      dirty: false,
    };
    await putPosition(position);
    if (kind === 'reading') {
      const chapters = await getChapters(document.id);
      const chapterTitle =
        chapters.find((chapter) => chapter.id === position.chapterId)?.title ?? null;
      await putDocument({
        ...document,
        progressPercent: position.percent,
        progressChapterTitle: chapterTitle,
        finished: position.finished,
      });
    }
    return true;
  }

  async getDirtySyncedLinks(): Promise<RemoteSyncedLink[]> {
    const documents = await listDocumentsIncludingDeleted();
    const byId = new Map(documents.map((document) => [document.id, document]));
    const state = await defaultKnowledgeStorage().loadState();
    const links = state?.links ?? [];
    const baseline = await this.loadKnowledgeBaseline();
    const rows = new Map<string, RemoteSyncedLink>();
    const seen = new Set<string>();
    for (const link of links) {
      const row = remoteLinkFromLocal(link, byId);
      if (!row) continue;
      seen.add(row.id);
      if (baseline.links[row.id]?.signature !== linkSignature(row)) {
        rows.set(row.id, row);
      }
    }
    for (const [id, entry] of Object.entries(baseline.links)) {
      if (!seen.has(id)) rows.set(id, { ...entry.row, deletedAt: Date.now() });
    }
    return [...rows.values()];
  }

  async commitSyncedLinks(rows: RemoteSyncedLink[]): Promise<void> {
    const baseline = await this.loadKnowledgeBaseline();
    for (const row of rows) {
      if (row.deletedAt !== null) {
        delete baseline.links[row.id];
      } else {
        baseline.links[row.id] = {
          signature: linkSignature(row),
          row: { ...row, deletedAt: null },
        };
      }
    }
    await this.saveKnowledgeBaseline(baseline);
  }

  async applyRemoteSyncedLink(remote: RemoteSyncedLink): Promise<boolean> {
    const documents = await listDocumentsIncludingDeleted();
    const byHash = new Map(documents.map((document) => [remoteBookHash(document), document]));
    const fromDocument = byHash.get(remote.fromDocumentHash);
    if (!fromDocument) return false;
    const targetDocument = remote.targetDocumentHash
      ? byHash.get(remote.targetDocumentHash)
      : undefined;
    const baseline = await this.loadKnowledgeBaseline();
    if (remote.deletedAt !== null) {
      delete baseline.links[remote.id];
      await this.saveKnowledgeBaseline(baseline);
      const state = await defaultKnowledgeStorage().loadState();
      if (state) {
        const nextLinks = state.links.filter((link) => link.id !== remote.id);
        if (nextLinks.length !== state.links.length) {
          await defaultKnowledgeStorage().saveState({
            ...state,
            links: nextLinks,
            meta: { ...state.meta, links: nextLinks.length },
          });
          return true;
        }
      }
      return true;
    }
    const link: Link = {
      id: remote.id,
      fromDocumentId: fromDocument.id,
      ...(remote.fromChapterId ? { fromChapterId: remote.fromChapterId } : {}),
      ...(remote.fromParagraphId ? { fromParagraphId: remote.fromParagraphId } : {}),
      ...(remote.fromBlockId ? { fromBlockId: remote.fromBlockId } : {}),
      ...(targetDocument ? { targetDocumentId: targetDocument.id } : {}),
      targetTitle: remote.targetTitle,
      ...(remote.targetHeading ? { targetHeading: remote.targetHeading } : {}),
      ...(remote.targetBlockId ? { targetBlockId: remote.targetBlockId } : {}),
      ...(remote.anchor ? { anchor: remote.anchor } : {}),
      ...(remote.label ? { label: remote.label } : {}),
      kind: remote.kind,
      ...(remote.contextSnippet ? { contextSnippet: remote.contextSnippet } : {}),
      targetKey: remote.targetTitle.trim().toLowerCase(),
      ...(remote.fromOffset != null ? { fromOffset: remote.fromOffset } : {}),
      ...(remote.targetChapterId ? { targetChapterId: remote.targetChapterId } : {}),
      ...(remote.targetParagraphId
        ? { targetParagraphId: remote.targetParagraphId }
        : {}),
      ...(remote.startOffset != null ? { start: remote.startOffset } : {}),
      ...(remote.endOffset != null ? { end: remote.endOffset } : {}),
      ...(remote.page != null ? { page: remote.page } : {}),
      createdAt: remote.createdAt,
      updatedAt: remote.updatedAt ?? Date.now(),
    };
    const state = (await defaultKnowledgeStorage().loadState()) ?? emptyKnowledgeState();
    const existingIndex = state.links.findIndex((item) => item.id === link.id);
    const nextLinks =
      existingIndex >= 0
        ? state.links.map((item, index) => (index === existingIndex ? link : item))
        : [...state.links, link];
    await defaultKnowledgeStorage().saveState({
      ...state,
      links: nextLinks,
      meta: { ...state.meta, links: nextLinks.length },
    });
    baseline.links[remote.id] = {
      signature: linkSignature(remote),
      row: { ...remote, deletedAt: null },
    };
    await this.saveKnowledgeBaseline(baseline);
    return true;
  }

  async getDirtySyncedCollections(): Promise<{
    collections: RemoteSyncedCollection[];
    collectionDocuments: RemoteSyncedCollectionDocument[];
  }> {
    const documents = await listDocumentsIncludingDeleted();
    const byId = new Map(documents.map((document) => [document.id, document]));
    const baseline = await this.loadKnowledgeBaseline();
    const collections: RemoteSyncedCollection[] = [];
    const collectionDocuments: RemoteSyncedCollectionDocument[] = [];
    const localCollections = await listCollections();
    const seenCollections = new Set<string>();
    for (const collection of localCollections) {
      const row: RemoteSyncedCollection = {
        id: collection.id,
        name: collection.name,
        createdAt: collection.createdAt,
        deletedAt: null,
        updatedAt: collection.updatedAt,
      };
      seenCollections.add(row.id);
      if (baseline.collections[row.id]?.signature !== collectionSignature(row)) {
        collections.push(row);
      }
    }
    for (const [id, entry] of Object.entries(baseline.collections)) {
      if (!seenCollections.has(id)) {
        collections.push({ ...entry.row, deletedAt: Date.now() });
      }
    }
    const seenCollectionDocuments = new Set<string>();
    for (const member of await listCollectionDocuments()) {
      const document = byId.get(member.documentId);
      if (!document || (document.deletedAt ?? null) !== null) continue;
      const documentHash = remoteBookHash(document);
      const id = `${member.collectionId}:${documentHash}`;
      const row: RemoteSyncedCollectionDocument = {
        id,
        collectionId: member.collectionId,
        documentHash,
        addedAt: member.addedAt,
        deletedAt: null,
        updatedAt: member.addedAt,
      };
      seenCollectionDocuments.add(id);
      if (
        baseline.collectionDocuments[id]?.signature !==
        collectionDocumentSignature(row)
      ) {
        collectionDocuments.push(row);
      }
    }
    for (const [id, entry] of Object.entries(baseline.collectionDocuments)) {
      if (!seenCollectionDocuments.has(id)) {
        collectionDocuments.push({ ...entry.row, deletedAt: Date.now() });
      }
    }
    return { collections, collectionDocuments };
  }

  async commitSyncedCollections(
    collections: RemoteSyncedCollection[],
    collectionDocuments: RemoteSyncedCollectionDocument[],
  ): Promise<void> {
    const baseline = await this.loadKnowledgeBaseline();
    for (const row of collections) {
      if (row.deletedAt !== null) delete baseline.collections[row.id];
      else {
        baseline.collections[row.id] = {
          signature: collectionSignature(row),
          row: { ...row, deletedAt: null },
        };
      }
    }
    for (const row of collectionDocuments) {
      if (row.deletedAt !== null) delete baseline.collectionDocuments[row.id];
      else {
        baseline.collectionDocuments[row.id] = {
          signature: collectionDocumentSignature(row),
          row: { ...row, deletedAt: null },
        };
      }
    }
    await this.saveKnowledgeBaseline(baseline);
  }

  async applyRemoteSyncedCollection(
    remote: RemoteSyncedCollection,
  ): Promise<boolean> {
    const baseline = await this.loadKnowledgeBaseline();
    if (remote.deletedAt !== null) {
      const existing = await getCollection(remote.id);
      if (baseline.collections[remote.id]) {
        delete baseline.collections[remote.id];
        await this.saveKnowledgeBaseline(baseline);
      }
      if (!existing) return false;
      await deleteCollectionStorage(remote.id);
      return true;
    }
    const existing = await getCollection(remote.id);
    await putCollection({
      id: remote.id,
      name: remote.name,
      createdAt: remote.createdAt,
      updatedAt: remote.updatedAt ?? Date.now(),
    });
    baseline.collections[remote.id] = {
      signature: collectionSignature(remote),
      row: { ...remote, deletedAt: null },
    };
    await this.saveKnowledgeBaseline(baseline);
    return !existing || existing.name !== remote.name;
  }

  async applyRemoteSyncedCollectionDocument(
    remote: RemoteSyncedCollectionDocument,
  ): Promise<boolean> {
    const documents = await listDocumentsIncludingDeleted();
    const document = documents.find(
      (item) => remoteBookHash(item) === remote.documentHash,
    );
    if (!document) return false;
    const baseline = await this.loadKnowledgeBaseline();
    if (remote.deletedAt !== null) {
      if (baseline.collectionDocuments[remote.id]) {
        delete baseline.collectionDocuments[remote.id];
        await this.saveKnowledgeBaseline(baseline);
      }
      await removeDocumentFromCollection(remote.collectionId, document.id);
      return true;
    }
    const collection = await getCollection(remote.collectionId);
    if (!collection) return false;
    await addDocumentToCollection(remote.collectionId, document.id);
    baseline.collectionDocuments[remote.id] = {
      signature: collectionDocumentSignature(remote),
      row: { ...remote, deletedAt: null },
    };
    await this.saveKnowledgeBaseline(baseline);
    return true;
  }

  async getLocalIndexMeta(workspaceId: string): Promise<RemoteSyncedIndexMeta> {
    const status = getRetrievalStatus();
    const graph = getGraphStatusSnapshot();
    const state = status.index.state;
    const metaStatus: RemoteSyncedIndexMeta['status'] =
      state === 'error'
        ? 'error'
        : state === 'ready'
          ? 'ready'
          : state === 'idle'
            ? 'idle'
            : 'indexing';
    return {
      workspaceId,
      indexVersion: RETRIEVAL_INDEX_VERSION,
      chunkerVersion: RETRIEVAL_CHUNKER_VERSION,
      embeddingModel: status.model?.id ?? status.semantic.model.id ?? '',
      embeddingDim: status.model?.dim ?? status.semantic.model.dim ?? 0,
      extractionModel: 'local-deterministic',
      communityModel: 'local-deterministic',
      documentCount: status.index.documents,
      chunkCount: status.index.chunks,
      entityCount: graph.entities,
      relationCount: graph.relations,
      communityCount: 0,
      status: metaStatus,
      error: status.index.error ?? graph.error ?? null,
      builtAt: status.index.updatedAt,
      updatedAt: Date.now(),
    };
  }

  async applyRemoteSyncedIndexMeta(remote: RemoteSyncedIndexMeta): Promise<void> {
    await setSetting(SYNC_INDEX_META_KEY, remote);
  }

  async getSyncedIndexMeta(): Promise<RemoteSyncedIndexMeta | null> {
    return getSetting<RemoteSyncedIndexMeta | null>(SYNC_INDEX_META_KEY, null);
  }
}

export function remoteSettingsForPush(settings: AppSettings): {
  readerJson: string;
  ttsJson: string;
} {
  return {
    readerJson: stripLocalOnlyReaderSettings(settings.reader),
    ttsJson: ttsSettingsToJson(settings.tts),
  };
}

const SYNC_KNOWLEDGE_BASELINE_KEY = 'syncKnowledgeBaselines';
const SYNC_WORKSPACE_KEY = 'syncWorkspaceId';
const SYNC_INDEX_META_KEY = 'syncedIndexMeta';
const SYNC_UPLOADED_SOURCES_KEY = 'syncUploadedSourceHashes';

interface KnowledgeBaseline {
  workspaceId: string | null;
  links: Record<string, { signature: string; row: RemoteSyncedLink }>;
  bookmarks: Record<string, { signature: string; row: RemoteSyncedAnnotation }>;
  collections: Record<string, { signature: string; row: RemoteSyncedCollection }>;
  collectionDocuments: Record<
    string,
    { signature: string; row: RemoteSyncedCollectionDocument }
  >;
}

function maxNullable(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

function parseDocumentSyncMetadata(metadata: Record<string, unknown>): {
  wordCount?: number;
  pageCount?: number;
  language?: string;
  ocrStatus?: 'text' | 'empty';
  sourceFileName?: string;
} {
  const out: {
    wordCount?: number;
    pageCount?: number;
    language?: string;
    ocrStatus?: 'text' | 'empty';
    sourceFileName?: string;
  } = {};
  if (typeof metadata.wordCount === 'number' && Number.isFinite(metadata.wordCount)) {
    out.wordCount = Math.max(0, Math.round(metadata.wordCount));
  }
  if (typeof metadata.pageCount === 'number' && Number.isFinite(metadata.pageCount)) {
    out.pageCount = Math.max(0, Math.round(metadata.pageCount));
  }
  if (typeof metadata.language === 'string' && metadata.language.trim()) {
    out.language = metadata.language.trim();
  }
  if (metadata.ocrStatus === 'text' || metadata.ocrStatus === 'empty') {
    out.ocrStatus = metadata.ocrStatus;
  }
  if (typeof metadata.sourceFileName === 'string' && metadata.sourceFileName.trim()) {
    out.sourceFileName = metadata.sourceFileName
      .trim()
      .split(/[\\/]/)
      .filter(Boolean)
      .pop() ?? '';
  }
  return out;
}

function documentToRemoteSyncedDocument(document: Document): RemoteSyncedDocument {
  const metadata: Record<string, unknown> = {};
  if (typeof document.wordCount === 'number') metadata.wordCount = document.wordCount;
  if (document.pageCount > 0) metadata.pageCount = document.pageCount;
  if (document.language) metadata.language = document.language;
  if (document.ocrStatus) metadata.ocrStatus = document.ocrStatus;
  const baseName = document.fileName
    ? document.fileName.split(/[\\/]/).filter(Boolean).pop()
    : '';
  if (baseName) metadata.sourceFileName = baseName;
  return {
    documentHash: remoteBookHash(document),
    format: document.format,
    title: document.title,
    author: document.author,
    tags: [...(document.tags ?? [])],
    content: document.format === 'markdown' ? document.content ?? '' : null,
    metadata,
    addedAt: document.createdAt,
    lastOpenedAt: document.lastOpenedAt,
    deletedAt: document.deletedAt ?? null,
    updatedAt: document.updatedAt,
  };
}

function linkSignature(row: RemoteSyncedLink): string {
  return JSON.stringify([
    row.id,
    row.fromDocumentHash,
    row.fromChapterId ?? null,
    row.fromParagraphId ?? null,
    row.fromBlockId ?? null,
    row.targetDocumentHash ?? null,
    row.targetTitle,
    row.targetHeading ?? null,
    row.targetBlockId ?? null,
    row.anchor ?? null,
    row.label ?? null,
    row.kind,
    row.contextSnippet ?? null,
    row.fromOffset ?? null,
    row.targetChapterId ?? null,
    row.targetParagraphId ?? null,
    row.startOffset ?? null,
    row.endOffset ?? null,
    row.page ?? null,
  ]);
}

function remoteLinkId(
  link: Link,
  byId: Map<string, Document>,
): string {
  const fromDocument = byId.get(link.fromDocumentId);
  const fromHash = fromDocument ? remoteBookHash(fromDocument) : link.fromDocumentId;
  let id = link.id.split(link.fromDocumentId).join(fromHash);
  if (link.targetDocumentId) {
    const targetDocument = byId.get(link.targetDocumentId);
    const targetHash = targetDocument
      ? remoteBookHash(targetDocument)
      : link.targetDocumentId;
    id = id.split(link.targetDocumentId).join(targetHash);
  }
  return id;
}

function remoteLinkFromLocal(
  link: Link,
  byId: Map<string, Document>,
): RemoteSyncedLink | null {
  const fromDocument = byId.get(link.fromDocumentId);
  if (!fromDocument) return null;
  const targetDocument = link.targetDocumentId
    ? byId.get(link.targetDocumentId)
    : undefined;
  return {
    id: remoteLinkId(link, byId),
    fromDocumentHash: remoteBookHash(fromDocument),
    fromChapterId: link.fromChapterId ?? null,
    fromParagraphId: link.fromParagraphId ?? null,
    fromBlockId: link.fromBlockId ?? null,
    targetDocumentHash: targetDocument ? remoteBookHash(targetDocument) : null,
    targetTitle: link.targetTitle,
    targetHeading: link.targetHeading ?? null,
    targetBlockId: link.targetBlockId ?? null,
    anchor: link.anchor ?? null,
    label: link.label ?? null,
    kind: link.kind,
    contextSnippet: link.contextSnippet ?? null,
    fromOffset: link.fromOffset ?? null,
    targetChapterId: link.targetChapterId ?? null,
    targetParagraphId: link.targetParagraphId ?? null,
    startOffset: link.start ?? null,
    endOffset: link.end ?? null,
    page: link.page ?? null,
    createdAt: link.createdAt,
    deletedAt: null,
    updatedAt: link.updatedAt,
  };
}

function remoteAnnotationFromBookmark(
  bookmark: {
    id: string;
    documentId: string;
    chapterId: string;
    paragraphId: string;
    label: string;
    chapterTitle: string;
    createdAt: number;
  },
  document: Document,
): RemoteSyncedAnnotation {
  return {
    id: bookmark.id,
    documentHash: remoteBookHash(document),
    kind: 'bookmark',
    chapterId: bookmark.chapterId,
    paragraphId: bookmark.paragraphId,
    label: bookmark.label,
    anchor: { chapterTitle: bookmark.chapterTitle },
    createdAt: bookmark.createdAt,
    deletedAt: null,
  };
}

function annotationSignature(row: RemoteSyncedAnnotation): string {
  return JSON.stringify([
    row.id,
    row.documentHash,
    row.kind,
    row.chapterId ?? null,
    row.paragraphId ?? null,
    row.label ?? null,
    row.anchor ?? null,
  ]);
}

function collectionSignature(row: RemoteSyncedCollection): string {
  return JSON.stringify([row.id, row.name, row.createdAt]);
}

function collectionDocumentSignature(
  row: RemoteSyncedCollectionDocument,
): string {
  return JSON.stringify([row.id, row.collectionId, row.documentHash]);
}
