import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_READER_SETTINGS,
  DEFAULT_TEXT_FILTER,
  DEFAULT_TTS_SETTINGS,
  type AppSettings,
  type Book,
  type Highlight,
  type HighlightColor,
  type ReaderSettings,
  type ReadingPosition,
  type SyncState,
} from '../../types';
import {
  deleteBookCascade,
  getChapters,
  getSetting,
  getSyncState,
  listBooksIncludingDeleted,
  openGooshDb,
  putBook,
  putHighlight,
  putPosition,
  setSetting,
  setSyncState,
} from '../storage';
import { normalizeTextFilter } from '../textFilter';
import { normalizeTtsSettings, ttsSettingsFromJson, ttsSettingsToJson } from '../tts/settings';
import type {
  RemoteBook,
  RemoteHighlight,
  RemoteReadingPosition,
  RemoteSettings,
} from './models';

export type ApplyRemoteBookStatus = 'applied' | 'skippedDirty' | 'tombstoned';

export interface SyncRepository {
  getSyncState(): Promise<SyncState>;
  bindSyncUser(userId: string, email: string): Promise<void>;
  markAllSyncableDirty(): Promise<void>;
  setLastSyncedAt(timestamp: number): Promise<void>;
  getDirtyBooks(): Promise<Book[]>;
  clearBooksDirty(ids: string[]): Promise<void>;
  applyRemoteBook(remote: RemoteBook): Promise<ApplyRemoteBookStatus>;
  isMetadataOnlyBook(bookHash: string): Promise<boolean>;
  applyRemoteCover(bookHash: string, coverDataUrl: string): Promise<void>;
  getDirtyReadingPositions(): Promise<Array<{ position: ReadingPosition; book: Book }>>;
  clearReadingPositionsDirty(ids: string[]): Promise<void>;
  applyRemoteReadingPosition(remote: RemoteReadingPosition): Promise<boolean>;
  isReadingPositionDirty(bookHash: string): Promise<boolean>;
  getDirtyHighlights(): Promise<Array<{ highlight: Highlight; book: Book }>>;
  clearHighlightsDirty(ids: string[]): Promise<void>;
  applyRemoteHighlight(remote: RemoteHighlight): Promise<boolean>;
  isHighlightDirty(id: string): Promise<boolean>;
  getSettingsForPush(): Promise<AppSettings>;
  isSettingsDirty(): Promise<boolean>;
  clearSettingsDirty(): Promise<void>;
  applyRemoteSettings(remote: RemoteSettings): Promise<boolean>;
}

export function remoteBookHash(book: Pick<Book, 'id' | 'contentHash'>): string {
  return book.contentHash || book.id;
}

export function localBookIdForHash(hash: string): string {
  return `bk_${hash.slice(0, 20)}`;
}

function mergeSettings(raw: Partial<AppSettings> | undefined): AppSettings {
  const source = raw ?? {};
  return {
    ...DEFAULT_APP_SETTINGS,
    ...source,
    reader: { ...DEFAULT_READER_SETTINGS, ...(source.reader ?? {}) },
    textFilter: normalizeTextFilter({
      ...DEFAULT_TEXT_FILTER,
      ...(source.textFilter ?? {}),
    }),
    tts: normalizeTtsSettings(source.tts ?? DEFAULT_TTS_SETTINGS),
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
  const theme =
    remote.theme === 'paper' || remote.theme === 'sepia' || remote.theme === 'night'
      ? remote.theme
      : local.theme;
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

  async markAllSyncableDirty(): Promise<void> {
    const db = await openGooshDb();
    const tx = db.transaction(
      ['books', 'positions', 'highlights'],
      'readwrite',
    );
    const books = await tx.objectStore('books').getAll();
    for (const book of books) {
      if ((book.deletedAt ?? null) === null && book.dirty !== true) {
        await tx.objectStore('books').put({ ...book, dirty: true });
      }
    }
    const positions = await tx.objectStore('positions').getAll();
    for (const position of positions) {
      if (position.kind === 'reading' && position.dirty !== true) {
        await tx.objectStore('positions').put({ ...position, dirty: true });
      }
    }
    const highlights = await tx.objectStore('highlights').getAll();
    for (const highlight of highlights) {
      if ((highlight.deletedAt ?? null) === null && highlight.dirty !== true) {
        await tx.objectStore('highlights').put({ ...highlight, dirty: true });
      }
    }
    await tx.done;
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
  ): Promise<Book | undefined> {
    const books = await listBooksIncludingDeleted();
    return books.find(
      (book) =>
        (book.contentHash && book.contentHash === bookHash) ||
        book.id === bookHash ||
        book.id === localBookIdForHash(bookHash),
    );
  }

  async getDirtyBooks(): Promise<Book[]> {
    const books = await listBooksIncludingDeleted();
    return books.filter((book) => book.dirty === true);
  }

  async clearBooksDirty(ids: string[]): Promise<void> {
    const db = await openGooshDb();
    const tx = db.transaction('books', 'readwrite');
    for (const id of ids) {
      const book = await tx.store.get(id);
      if (book) await tx.store.put({ ...book, dirty: false });
    }
    await tx.done;
  }

  async applyRemoteBook(remote: RemoteBook): Promise<ApplyRemoteBookStatus> {
    let local = await this.findBookByHash(remote.bookHash);
    if (local) {
      if (local.dirty === true) return 'skippedDirty';
      if (remote.deletedAt !== null) {
        await deleteBookCascade(local.id);
        return 'tombstoned';
      }
      const updated: Book = {
        ...local,
        title: remote.title || 'Untitled',
        author: remote.author,
        pageCount: remote.pageCount,
        fileName: remote.sourceFileName || local.fileName,
        lastOpenedAt: remote.lastOpenedAt ?? local.lastOpenedAt,
        updatedAt: Date.now(),
        deletedAt: null,
        dirty: false,
      };
      await putBook(updated);
      return 'applied';
    }
    if (remote.deletedAt !== null) return 'tombstoned';
    const id = localBookIdForHash(remote.bookHash);
    local = await listBooksIncludingDeleted().then((books) =>
      books.find((book) => book.id === id),
    );
    if (local) {
      if (local.dirty === true) return 'skippedDirty';
      const updated: Book = {
        ...local,
        title: remote.title || 'Untitled',
        author: remote.author,
        pageCount: remote.pageCount,
        fileName: remote.sourceFileName || local.fileName,
        lastOpenedAt: remote.lastOpenedAt ?? local.lastOpenedAt,
        updatedAt: Date.now(),
        deletedAt: null,
        dirty: false,
      };
      await putBook(updated);
      return 'applied';
    }
    const created: Book = {
      id,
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
    };
    await putBook(created);
    return 'applied';
  }

  async isMetadataOnlyBook(bookHash: string): Promise<boolean> {
    const book = await this.findBookByHash(bookHash);
    return Boolean(book && book.hasLocalPdf === false);
  }

  async applyRemoteCover(bookHash: string, coverDataUrl: string): Promise<void> {
    const book = await this.findBookByHash(bookHash);
    if (!book) return;
    await putBook({ ...book, coverDataUrl });
  }

  async getDirtyReadingPositions(): Promise<
    Array<{ position: ReadingPosition; book: Book }>
  > {
    const db = await openGooshDb();
    const rows = await db.getAll('positions');
    const books = await listBooksIncludingDeleted();
    const byId = new Map(books.map((book) => [book.id, book]));
    const out: Array<{ position: ReadingPosition; book: Book }> = [];
    for (const position of rows) {
      if (position.dirty !== true) continue;
      if (position.kind !== 'reading' && position.kind !== 'listening') continue;
      // Flutter syncs the reading position only; listening stays device-local.
      if (position.kind === 'listening') continue;
      const book = byId.get(position.bookId);
      if (book) out.push({ position, book });
    }
    return out;
  }

  async clearReadingPositionsDirty(ids: string[]): Promise<void> {
    const db = await openGooshDb();
    const tx = db.transaction('positions', 'readwrite');
    for (const id of ids) {
      const row = await tx.store.get(id);
      if (row) await tx.store.put({ ...row, dirty: false });
    }
    await tx.done;
  }

  async applyRemoteReadingPosition(remote: RemoteReadingPosition): Promise<boolean> {
    const book = await this.findBookByHash(remote.bookHash);
    if (!book || (book.deletedAt ?? null) !== null) return false;
    const existing = await openGooshDb().then((db) =>
      db.get('positions', `${book.id}:reading`),
    );
    if (existing?.dirty === true) return false;
    const position: ReadingPosition = {
      id: `${book.id}:reading`,
      bookId: book.id,
      kind: 'reading',
      chapterId: remote.chapterId,
      paragraphId: remote.paragraphId,
      pageIndex: existing?.pageIndex ?? 0,
      percent: Math.min(100, Math.max(0, remote.percent * 100)),
      charOffset: remote.charOffset,
      finished: remote.finished,
      updatedAt: Date.now(),
      dirty: false,
    };
    await putPosition(position);
    const chapters = await getChapters(book.id);
    const chapterTitle =
      chapters.find((chapter) => chapter.id === remote.chapterId)?.title ?? null;
    await putBook({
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
    const db = await openGooshDb();
    const position = await db.get('positions', `${book.id}:reading`);
    return position?.dirty === true;
  }

  async getDirtyHighlights(): Promise<
    Array<{ highlight: Highlight; book: Book }>
  > {
    const db = await openGooshDb();
    const rows = await db.getAll('highlights');
    const books = await listBooksIncludingDeleted();
    const byId = new Map(books.map((book) => [book.id, book]));
    const out: Array<{ highlight: Highlight; book: Book }> = [];
    for (const highlight of rows) {
      if (highlight.dirty !== true) continue;
      const book = byId.get(highlight.bookId);
      if (book) out.push({ highlight, book });
    }
    return out;
  }

  async clearHighlightsDirty(ids: string[]): Promise<void> {
    const db = await openGooshDb();
    const tx = db.transaction('highlights', 'readwrite');
    for (const id of ids) {
      const row = await tx.store.get(id);
      if (row) await tx.store.put({ ...row, dirty: false });
    }
    await tx.done;
  }

  async applyRemoteHighlight(remote: RemoteHighlight): Promise<boolean> {
    const book = await this.findBookByHash(remote.bookHash);
    if (!book || (book.deletedAt ?? null) !== null) return false;
    const db = await openGooshDb();
    const existing = await db.get('highlights', remote.id);
    if (existing?.dirty === true) return false;
    const start = remote.startOffset;
    const end = Math.max(remote.startOffset + 1, remote.endOffset);
    const highlight: Highlight = {
      id: remote.id,
      bookId: book.id,
      chapterId: remote.chapterId,
      paragraphId: remote.paragraphId,
      start,
      end,
      text: existing?.text ?? '',
      color: mapRemoteHighlightColor(remote.color),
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
    const db = await openGooshDb();
    const row = await db.get('highlights', id);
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
    const next: AppSettings = {
      ...current,
      reader,
      tts,
      syncDirty: false,
    };
    await setSetting('appSettings', next);
    return true;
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
