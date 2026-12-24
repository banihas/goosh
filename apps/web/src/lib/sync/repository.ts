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
  deleteDocumentCascade,
  getChapters,
  getHighlight,
  getPosition,
  getSetting,
  getSyncState,
  listAllHighlights,
  listDocumentsIncludingDeleted,
  listPositions,
  putDocument,
  putHighlight,
  putPosition,
  setSetting,
  setSyncState,
} from '../storage';
import { normalizeTextFilter } from '../textFilter';
import { normalizeStudySettings } from '../study/settings';
import { normalizeReaderTheme, parseReaderTheme } from '../theme';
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
  resetSyncBinding(): Promise<void>;
  markAllSyncableDirty(): Promise<void>;
  setLastSyncedAt(timestamp: number): Promise<void>;
  getDirtyBooks(): Promise<Document[]>;
  clearBooksDirty(ids: string[]): Promise<void>;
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

  async applyRemoteBook(remote: RemoteBook): Promise<ApplyRemoteBookStatus> {
    let local = await this.findBookByHash(remote.bookHash);
    if (local) {
      if (local.dirty === true) return 'skippedDirty';
      if (remote.deletedAt !== null) {
        await deleteDocumentCascade(local.id);
        return 'tombstoned';
      }
      const updated: Document = {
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
      await putDocument(updated);
      return 'applied';
    }
    if (remote.deletedAt !== null) return 'tombstoned';
    const id = localBookIdForHash(remote.bookHash);
    local = await listDocumentsIncludingDeleted().then((documents) =>
      documents.find((book) => book.id === id),
    );
    if (local) {
      if (local.dirty === true) return 'skippedDirty';
      const updated: Document = {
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
      await putDocument(updated);
      return 'applied';
    }
    const created: Document = {
      id,
      format: 'pdf',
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
    await putDocument(created);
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
    const position: ReadingPosition = {
      id: `${book.id}:reading`,
      documentId: book.id,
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
    const highlight: Highlight = {
      id: remote.id,
      documentId: book.id,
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
