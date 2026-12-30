import { Option, Schema } from 'effect';
import {
  DEFAULT_LIBRARY_PREFS,
  DEFAULT_READER_SETTINGS,
  DEFAULT_TEXT_FILTER,
  type AppSettings,
  type Document,
  type DocumentFormat,
  type Highlight,
  type HighlightColor,
  type LibraryPrefs,
  type ParagraphKind,
  type ReaderSettings,
  type TextFilterSettings,
  type TtsSettings,
} from '../types';
import {
  listBookmarks,
  listDocuments,
  listCollectionDocuments,
  listCollections,
  listHighlights,
  listReadingQueue,
  listReviewCards,
  listReviewEvents,
  openGooshDb,
  getPosition,
  getChapters,
  getFigures,
} from './storage';
import { isTauriRuntime, storeImportedBytes } from './platform';
import { documentMetadataFromDocument } from './documentMetadata';
import {
  MAX_REVIEW_EASE,
  MIN_REVIEW_EASE,
  type StudyReviewCard,
  type StudyReviewEvent,
} from './study/srs';
import { STUDY_CODING_LANGUAGES } from '../types';
import { decodeLibraryPrefs, encodeLibraryPrefs } from './library';
import { normalizeReaderTheme, parseReaderTheme } from './theme';
import { normalizeTextFilter } from './textFilter';
import { normalizeTtsSettings, ttsSettingsFromJson, ttsSettingsToJson } from './tts/settings';
import { parseJsonOption } from './effect/schema';

export const BACKUP_FORMAT = 'goosh.backup';
export const BACKUP_VERSION = 3;
/**
 * Older files stay importable: v1 carries no review records, v2 carries no
 * note formats/content. Documents without a `format` import as PDFs.
 */
export const SUPPORTED_BACKUP_VERSIONS = [1, 2, 3] as const;
export const BACKUP_NOTE =
  'Local library metadata, Markdown notes, annotations, collections, reading queue, chapter-check review progress, and settings. PDF files, caches, and API keys are never included.';

const SENSITIVE_KEYS = new Set([
  'apikey',
  'api_key',
  'key',
  'token',
  'secret',
  'password',
  'authorization',
  'credential',
  'credentials',
]);

export interface BackupBook {
  id: string;
  /** New in v3; older backups omit it and import as PDF documents. */
  format?: DocumentFormat;
  title: string;
  author: string;
  pageCount: number;
  sourceFileName: string;
  addedAt: number;
  lastOpenedAt: number | null;
  contentHash?: string;
  description?: string;
  tags?: string[];
  collection?: string | null;
  sample?: boolean;
  hasLocalPdf?: boolean;
  /** Inline Markdown source for note documents (v3+). */
  content?: string;
  wordCount?: number;
  sourceRefs?: Array<{
    documentId: string;
    chapterId: string;
    paragraphId: string;
    start: number;
    end: number;
    page?: number;
  }>;
  /** Phase 3 multi-format metadata (optional; older backups omit). */
  sourceUrl?: string;
  aliases?: string[];
  language?: string;
  ocrStatus?: 'text' | 'empty';
  coverDataUrl?: string | null;
  /** Original bytes (base64) for non-PDF formats when available locally. */
  sourceBase64?: string;
  chapters?: BackupChapter[];
  figures?: BackupFigure[];
}

export interface BackupChapterParagraph {
  id: string;
  documentId: string;
  chapterId: string;
  orderIndex: number;
  kind: ParagraphKind;
  text: string;
  sourcePage: number;
  blockId?: string;
}

export interface BackupChapter {
  id: string;
  documentId: string;
  title: string;
  orderIndex: number;
  startPage: number;
  paragraphs: BackupChapterParagraph[];
}

export interface BackupFigure {
  id: string;
  documentId: string;
  chapterId: string;
  orderIndex: number;
  beforeParagraphId: string | null;
  sourcePage: number;
  caption: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface BackupPosition {
  bookId: string;
  chapterId: string;
  paragraphId: string;
  charOffset: number;
  percent: number;
  updatedAt: number;
  finished?: boolean;
}

export interface BackupHighlight {
  id: string;
  bookId: string;
  chapterId: string;
  paragraphId: string;
  startOffset: number;
  endOffset: number;
  color: string;
  createdAt: number;
  updatedAt: number;
  text?: string;
  note?: string;
}

export interface BackupBookmark {
  id: string;
  bookId: string;
  chapterId: string;
  paragraphId: string;
  charOffset: number;
  createdAt: number;
  label?: string;
  chapterTitle?: string;
}

export interface BackupNote {
  id: string;
  bookId: string;
  chapterId: string;
  paragraphId: string;
  startOffset: number;
  endOffset: number;
  content: string;
  createdAt: number;
  updatedAt: number;
  highlightId?: string;
}

export interface BackupImageHighlight {
  id: string;
  bookId: string;
  targetKind: 'figure' | 'page';
  figureId: string | null;
  pageNumber: number;
  left: number;
  top: number;
  width: number;
  height: number;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface BackupCollection {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface BackupCollectionBook {
  collectionId: string;
  bookId: string;
  addedAt: number;
}

export interface BackupQueueItem {
  bookId: string;
  position: number;
  addedAt: number;
}

export interface BackupSettings {
  readerJson: string | null;
  ttsJson: string | null;
  textFilterJson: string | null;
  libraryJson: string | null;
}

/** Review wire records keep the legacy `bookId` key used by backup files. */
export type BackupReviewCard = Omit<StudyReviewCard, 'documentId'> & {
  bookId: string;
};
export type BackupReviewEvent = Omit<StudyReviewEvent, 'documentId'> & {
  bookId: string;
};

export interface BackupData {
  books: BackupBook[];
  readingPositions: BackupPosition[];
  listeningPositions: BackupPosition[];
  highlights: BackupHighlight[];
  bookmarks: BackupBookmark[];
  notes: BackupNote[];
  imageHighlights: BackupImageHighlight[];
  collections: BackupCollection[];
  collectionBooks: BackupCollectionBook[];
  readingQueue: BackupQueueItem[];
  reviewCards: BackupReviewCard[];
  reviewEvents: BackupReviewEvent[];
  settings: BackupSettings;
}

export interface BackupFile {
  format: string;
  version: number;
  exportedAt?: string;
  app?: string;
  note?: string;
  data: BackupData;
}

export type BackupParseResult =
  | { ok: true; backup: BackupFile }
  | { ok: false; errors: string[] };

export interface BackupRestoreSummary {
  booksAdded: number;
  booksUpdated: number;
  readingPositions: number;
  listeningPositions: number;
  highlights: number;
  notes: number;
  bookmarks: number;
  collections: number;
  collectionMemberships: number;
  queueEntries: number;
  reviewCards: number;
  reviewEvents: number;
  settingsUpdated: boolean;
}

export interface BackupRestoreResult {
  summary: BackupRestoreSummary;
  settings: Partial<AppSettings> | null;
  libraryPrefs: LibraryPrefs | null;
}

function arrayBufferToBase64(buffer: ArrayBufferLike): string {
  const bytes = new Uint8Array(buffer as ArrayBuffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(value: string): ArrayBuffer | null {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  } catch {
    return null;
  }
}

function iso(timestamp: number | null | undefined): string {
  return new Date(timestamp ?? 0).toISOString();
}

function isoNullable(timestamp: number | null | undefined): string | null {
  if (timestamp === null || timestamp === undefined) return null;
  return new Date(timestamp).toISOString();
}

function serializeBackupData(data: BackupData): Record<string, unknown> {
  return {
    books: data.books.map((book) => ({
      ...book,
      addedAt: iso(book.addedAt),
      lastOpenedAt: isoNullable(book.lastOpenedAt),
    })),
    readingPositions: data.readingPositions.map((position) => ({
      ...position,
      updatedAt: iso(position.updatedAt),
    })),
    listeningPositions: data.listeningPositions.map((position) => ({
      ...position,
      updatedAt: iso(position.updatedAt),
    })),
    highlights: data.highlights.map((highlight) => ({
      ...highlight,
      createdAt: iso(highlight.createdAt),
      updatedAt: iso(highlight.updatedAt),
    })),
    bookmarks: data.bookmarks.map((bookmark) => ({
      ...bookmark,
      createdAt: iso(bookmark.createdAt),
    })),
    notes: data.notes.map((note) => ({
      ...note,
      createdAt: iso(note.createdAt),
      updatedAt: iso(note.updatedAt),
    })),
    imageHighlights: data.imageHighlights.map((highlight) => ({
      ...highlight,
      createdAt: iso(highlight.createdAt),
      updatedAt: iso(highlight.updatedAt),
    })),
    collections: data.collections.map((collection) => ({
      ...collection,
      createdAt: iso(collection.createdAt),
      updatedAt: iso(collection.updatedAt),
    })),
    collectionBooks: data.collectionBooks.map((entry) => ({
      ...entry,
      addedAt: iso(entry.addedAt),
    })),
    readingQueue: data.readingQueue.map((item) => ({
      ...item,
      addedAt: iso(item.addedAt),
    })),
    reviewCards: data.reviewCards.map((card) => ({
      ...card,
      dueAt: iso(card.dueAt),
      lastReviewedAt: isoNullable(card.lastReviewedAt),
      createdAt: iso(card.createdAt),
      updatedAt: iso(card.updatedAt),
    })),
    reviewEvents: data.reviewEvents.map((event) => ({
      ...event,
      createdAt: iso(event.createdAt),
    })),
    settings: data.settings,
  };
}

export function stripSensitiveKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSensitiveKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) continue;
      out[key] = stripSensitiveKeys(item);
    }
    return out;
  }
  return value;
}

function sanitizeJsonString(raw: string | null, fallback: unknown): string {
  if (!raw) return JSON.stringify(fallback);
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return JSON.stringify(fallback);
    return JSON.stringify(stripSensitiveKeys(parsed));
  } catch {
    return JSON.stringify(fallback);
  }
}

function readerSettingsForBackup(reader: ReaderSettings): string {
  const raw = JSON.stringify({
    fontFamily: 'Atkinson Hyperlegible',
    fontSize: reader.fontSize,
    lineHeight: reader.lineHeight,
    theme: reader.theme,
    measureChars: reader.measure,
    readingMode: reader.layout,
    orientation: reader.orientation,
    fixedToc: reader.fixedContents,
    readingRuler: reader.ruler,
    pageLayout: reader.layout,
    showOriginal: reader.showOriginal,
    showNarrationHighlight: reader.showNarrationHighlight,
  });
  return sanitizeJsonString(raw, DEFAULT_READER_SETTINGS);
}

export async function buildBackupData(
  settings: AppSettings,
  prefs: LibraryPrefs = DEFAULT_LIBRARY_PREFS,
): Promise<BackupData> {
  const [
    allBooks,
    collections,
    collectionDocuments,
    queue,
    reviewCards,
    reviewEvents,
  ] = await Promise.all([
    listDocuments(),
    listCollections(),
    listCollectionDocuments(),
    listReadingQueue(),
    listReviewCards(),
    listReviewEvents(),
  ]);
  const activeDocuments = allBooks.filter((book) => (book.deletedAt ?? null) === null);
  const activeIds = new Set(activeDocuments.map((book) => book.id));
  const collectionIds = new Set(collections.map((collection) => collection.id));

  const readingPositions: BackupPosition[] = [];
  const listeningPositions: BackupPosition[] = [];
  const highlights: BackupHighlight[] = [];
  const bookmarks: BackupBookmark[] = [];
  const notes: BackupNote[] = [];
  const chaptersByBook = new Map<string, BackupChapter[]>();
  const figuresByBook = new Map<string, BackupFigure[]>();

  for (const book of activeDocuments) {
    const [reading, listening, bookHighlights, bookBookmarks, chapters, figures] =
      await Promise.all([
        getPosition(book.id, 'reading'),
        getPosition(book.id, 'listening'),
        listHighlights(book.id),
        listBookmarks(book.id),
        book.format === 'pdf' ? Promise.resolve([]) : getChapters(book.id),
        book.format === 'pdf' ? Promise.resolve([]) : getFigures(book.id),
      ]);
    if (chapters.length > 0) {
      chaptersByBook.set(
        book.id,
        chapters.map((chapter) => ({
          id: chapter.id,
          documentId: chapter.documentId,
          title: chapter.title,
          orderIndex: chapter.orderIndex,
          startPage: chapter.startPage,
          paragraphs: chapter.paragraphs.map((paragraph) => ({
            id: paragraph.id,
            documentId: paragraph.documentId,
            chapterId: paragraph.chapterId,
            orderIndex: paragraph.orderIndex,
            kind: paragraph.kind as ParagraphKind,
            text: paragraph.text,
            sourcePage: paragraph.sourcePage,
            ...(paragraph.blockId ? { blockId: paragraph.blockId } : {}),
          })),
        })),
      );
    }
    if (figures.length > 0) {
      figuresByBook.set(
        book.id,
        figures.map((figure) => ({
          id: figure.id,
          documentId: figure.documentId,
          chapterId: figure.chapterId,
          orderIndex: figure.orderIndex,
          beforeParagraphId: figure.beforeParagraphId,
          sourcePage: figure.sourcePage,
          caption: figure.caption,
          dataUrl: figure.dataUrl,
          width: figure.width,
          height: figure.height,
        })),
      );
    }
    if (reading) {
      readingPositions.push({
        bookId: book.id,
        chapterId: reading.chapterId,
        paragraphId: reading.paragraphId,
        charOffset: reading.charOffset ?? 0,
        percent: Math.min(1, Math.max(0, reading.percent / 100)),
        finished: reading.finished === true,
        updatedAt: reading.updatedAt,
      });
    }
    if (listening) {
      listeningPositions.push({
        bookId: book.id,
        chapterId: listening.chapterId,
        paragraphId: listening.paragraphId,
        charOffset: listening.charOffset ?? 0,
        percent: Math.min(1, Math.max(0, listening.percent / 100)),
        updatedAt: listening.updatedAt,
      });
    }
    for (const highlight of bookHighlights) {
      if ((highlight.deletedAt ?? null) !== null) continue;
      const updatedAt = highlight.updatedAt ?? highlight.createdAt;
      highlights.push({
        id: highlight.id,
        bookId: book.id,
        chapterId: highlight.chapterId,
        paragraphId: highlight.paragraphId,
        startOffset: highlight.start,
        endOffset: highlight.end,
        color: highlight.color,
        createdAt: highlight.createdAt,
        updatedAt,
        text: highlight.text,
        ...(highlight.note.trim() ? { note: highlight.note.trim() } : {}),
      });
      if (highlight.note.trim()) {
        notes.push({
          id: `note-${highlight.id}`,
          bookId: book.id,
          chapterId: highlight.chapterId,
          paragraphId: highlight.paragraphId,
          startOffset: highlight.start,
          endOffset: highlight.end,
          content: highlight.note.trim(),
          createdAt: highlight.createdAt,
          updatedAt,
          highlightId: highlight.id,
        });
      }
    }
    for (const bookmark of bookBookmarks) {
      bookmarks.push({
        id: bookmark.id,
        bookId: book.id,
        chapterId: bookmark.chapterId,
        paragraphId: bookmark.paragraphId,
        charOffset: 0,
        createdAt: bookmark.createdAt,
        label: bookmark.label,
        chapterTitle: bookmark.chapterTitle,
      });
    }
  }

  return {
    books: activeDocuments.map((book) => {
      const sourceBytes =
        book.format !== 'pdf' &&
        book.pdfBytes &&
        typeof book.pdfBytes.byteLength === 'number' &&
        book.pdfBytes.byteLength > 0
          ? arrayBufferToBase64(book.pdfBytes)
          : undefined;
      const chapters = chaptersByBook.get(book.id);
      const figures = figuresByBook.get(book.id);
      return {
        id: book.id,
        format: book.format,
        title: book.title,
        author: book.author,
        pageCount: book.pageCount,
        sourceFileName: book.fileName,
        addedAt: book.createdAt,
        lastOpenedAt: book.lastOpenedAt,
        contentHash: book.contentHash,
        description: book.description,
        tags: [...book.tags],
        collection: book.collection,
        sample: book.sample,
        hasLocalPdf: book.hasLocalPdf !== false,
        ...(book.content !== undefined ? { content: book.content } : {}),
        ...(book.wordCount !== undefined ? { wordCount: book.wordCount } : {}),
        ...(book.sourceRefs !== undefined ? { sourceRefs: book.sourceRefs } : {}),
        ...(book.sourceUrl ? { sourceUrl: book.sourceUrl } : {}),
        ...(book.aliases && book.aliases.length > 0
          ? { aliases: book.aliases }
          : {}),
        ...(book.language ? { language: book.language } : {}),
        ...(book.ocrStatus ? { ocrStatus: book.ocrStatus } : {}),
        ...(book.format !== 'pdf' &&
        book.coverDataUrl !== null &&
        book.coverDataUrl !== undefined
          ? { coverDataUrl: book.coverDataUrl }
          : {}),
        ...(sourceBytes ? { sourceBase64: sourceBytes } : {}),
        ...(chapters ? { chapters } : {}),
        ...(figures ? { figures } : {}),
      };
    }),
    readingPositions,
    listeningPositions,
    highlights,
    bookmarks,
    notes,
    imageHighlights: [],
    collections: collections.map((collection) => ({
      id: collection.id,
      name: collection.name,
      createdAt: collection.createdAt,
      updatedAt: collection.updatedAt,
    })),
    collectionBooks: collectionDocuments
      .filter(
        (entry) =>
          activeIds.has(entry.documentId) && collectionIds.has(entry.collectionId),
      )
      .map((entry) => ({
        collectionId: entry.collectionId,
        bookId: entry.documentId,
        addedAt: entry.addedAt,
      })),
    readingQueue: queue
      .filter((item) => activeIds.has(item.documentId))
      .map((item) => ({
        bookId: item.documentId,
        position: item.position,
        addedAt: item.addedAt,
      })),
    reviewCards: reviewCards
      .filter((card) => activeIds.has(card.documentId))
      .map(({ documentId, ...rest }) => ({ ...rest, bookId: documentId })),
    reviewEvents: reviewEvents
      .filter((event) => activeIds.has(event.documentId))
      .map(({ documentId, ...rest }) => ({ ...rest, bookId: documentId })),
    settings: {
      readerJson: readerSettingsForBackup(settings.reader),
      ttsJson: ttsSettingsToJson(settings.tts),
      textFilterJson: JSON.stringify(settings.textFilter),
      libraryJson: encodeLibraryPrefs(prefs),
    },
  };
}

export async function exportBackupJson(
  settings: AppSettings,
  prefs: LibraryPrefs = DEFAULT_LIBRARY_PREFS,
  now = new Date(),
): Promise<string> {
  const data = await buildBackupData(settings, prefs);
  return JSON.stringify(
    {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: now.toISOString(),
      app: 'Goosh',
      note: BACKUP_NOTE,
      data: serializeBackupData(data),
    },
    null,
    2,
  );
}

export function backupFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `goosh-backup-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`;
}

/* ---------- Validation ---------- */

class ValidationContext {
  errors: string[] = [];
  add(message: string): void {
    this.errors.push(message);
  }
}

function parseDate(
  ctx: ValidationContext,
  value: unknown,
  field: string,
  options?: { nullable?: false; required?: boolean },
): number | undefined;
function parseDate(
  ctx: ValidationContext,
  value: unknown,
  field: string,
  options: { nullable: true; required?: boolean },
): number | null | undefined;
function parseDate(
  ctx: ValidationContext,
  value: unknown,
  field: string,
  options: { nullable?: boolean; required?: boolean } = {},
): number | null | undefined {
  const { nullable = false, required = true } = options;
  if (value === null || value === undefined) {
    if (nullable) return null;
    if (required) ctx.add(`${field} is missing.`);
    return undefined;
  }
  if (typeof value !== 'string') {
    ctx.add(`${field} is invalid.`);
    return undefined;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    ctx.add(`${field} is not a valid date.`);
    return undefined;
  }
  return parsed;
}

function parseString(
  ctx: ValidationContext,
  value: unknown,
  field: string,
  allowEmpty = false,
): string | undefined {
  if (value === undefined || value === null) {
    ctx.add(`${field} is missing.`);
    return undefined;
  }
  if (typeof value !== 'string') {
    ctx.add(`${field} is invalid.`);
    return undefined;
  }
  if (!allowEmpty && value.trim().length === 0) {
    ctx.add(`${field} is invalid.`);
    return undefined;
  }
  return value;
}

function parseInteger(
  ctx: ValidationContext,
  value: unknown,
  field: string,
  bounds?: { min?: number; max?: number },
): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    ctx.add(`${field} must be a whole number.`);
    return undefined;
  }
  if (
    (bounds?.min !== undefined && value < bounds.min) ||
    (bounds?.max !== undefined && value > bounds.max)
  ) {
    ctx.add(`${field} is out of range.`);
    return undefined;
  }
  return value;
}

function parseNumber(
  ctx: ValidationContext,
  value: unknown,
  field: string,
  bounds?: { min?: number; max?: number },
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    ctx.add(`${field} must be a number.`);
    return undefined;
  }
  if (
    (bounds?.min !== undefined && value < bounds.min) ||
    (bounds?.max !== undefined && value > bounds.max)
  ) {
    ctx.add(`${field} is out of range.`);
    return undefined;
  }
  return value;
}

function parseList(
  ctx: ValidationContext,
  raw: unknown,
  key: string,
): Array<Record<string, unknown>> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    ctx.add(`data.${key} must be a list.`);
    return [];
  }
  const out: Array<Record<string, unknown>> = [];
  raw.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      ctx.add(`data.${key}[${index}] is invalid.`);
      return;
    }
    out.push(item as Record<string, unknown>);
  });
  return out;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

function parseBackupSourceRefs(
  ctx: ValidationContext,
  value: unknown,
  context: string,
): BackupBook['sourceRefs'] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    ctx.add(`${context} is invalid.`);
    return undefined;
  }
  const refs: NonNullable<BackupBook['sourceRefs']> = [];
  for (let index = 0; index < value.length; index += 1) {
    const raw = value[index];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      ctx.add(`${context}[${index}] is invalid.`);
      continue;
    }
    const record = raw as Record<string, unknown>;
    const documentId = parseString(
      ctx,
      record.documentId,
      `${context}[${index}].documentId`,
    );
    const chapterId = parseString(
      ctx,
      record.chapterId,
      `${context}[${index}].chapterId`,
      true,
    );
    const paragraphId = parseString(
      ctx,
      record.paragraphId,
      `${context}[${index}].paragraphId`,
      true,
    );
    const start = parseInteger(
      ctx,
      record.start,
      `${context}[${index}].start`,
      { min: 0 },
    );
    const end = parseInteger(
      ctx,
      record.end,
      `${context}[${index}].end`,
      { min: 0 },
    );
    const page =
      record.page === undefined
        ? undefined
        : parseInteger(ctx, record.page, `${context}[${index}].page`, {
            min: 1,
          });
    if (
      !documentId ||
      chapterId === undefined ||
      paragraphId === undefined ||
      start === undefined ||
      end === undefined ||
      (record.page !== undefined && page === undefined)
    ) {
      continue;
    }
    refs.push({
      documentId,
      chapterId,
      paragraphId,
      start,
      end: Math.max(start, end),
      ...(page !== undefined ? { page } : {}),
    });
  }
  return refs;
}

const PARAGRAPH_KINDS = new Set([
  'body',
  'heading',
  'quote',
  'listItem',
  'code',
  'pagePlaceholder',
]);

function parseBackupChapters(raw: unknown): BackupChapter[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const chapters: BackupChapter[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const chapter = entry as Record<string, unknown>;
    if (
      typeof chapter.id !== 'string' ||
      typeof chapter.documentId !== 'string' ||
      typeof chapter.title !== 'string' ||
      typeof chapter.orderIndex !== 'number'
    ) {
      continue;
    }
    const paragraphs: BackupChapterParagraph[] = [];
    if (Array.isArray(chapter.paragraphs)) {
      for (const item of chapter.paragraphs) {
        if (!item || typeof item !== 'object') continue;
        const paragraph = item as Record<string, unknown>;
        if (
          typeof paragraph.id !== 'string' ||
          typeof paragraph.documentId !== 'string' ||
          typeof paragraph.chapterId !== 'string' ||
          typeof paragraph.text !== 'string' ||
          typeof paragraph.kind !== 'string' ||
          !PARAGRAPH_KINDS.has(paragraph.kind)
        ) {
          continue;
        }
        paragraphs.push({
          id: paragraph.id,
          documentId: paragraph.documentId,
          chapterId: paragraph.chapterId,
          orderIndex:
            typeof paragraph.orderIndex === 'number' ? paragraph.orderIndex : paragraphs.length,
          kind: paragraph.kind as ParagraphKind,
          text: paragraph.text,
          sourcePage:
            typeof paragraph.sourcePage === 'number' ? paragraph.sourcePage : 0,
          ...(typeof paragraph.blockId === 'string'
            ? { blockId: paragraph.blockId }
            : {}),
        });
      }
    }
    chapters.push({
      id: chapter.id,
      documentId: chapter.documentId,
      title: chapter.title,
      orderIndex: chapter.orderIndex,
      startPage: typeof chapter.startPage === 'number' ? chapter.startPage : 0,
      paragraphs,
    });
  }
  return chapters;
}

function parseBackupFigures(raw: unknown): BackupFigure[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return undefined;
  const figures: BackupFigure[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const figure = entry as Record<string, unknown>;
    if (
      typeof figure.id !== 'string' ||
      typeof figure.documentId !== 'string' ||
      typeof figure.chapterId !== 'string' ||
      typeof figure.dataUrl !== 'string' ||
      !figure.dataUrl.startsWith('data:image/')
    ) {
      continue;
    }
    figures.push({
      id: figure.id,
      documentId: figure.documentId,
      chapterId: figure.chapterId,
      orderIndex: typeof figure.orderIndex === 'number' ? figure.orderIndex : figures.length,
      beforeParagraphId:
        typeof figure.beforeParagraphId === 'string'
          ? figure.beforeParagraphId
          : null,
      sourcePage: typeof figure.sourcePage === 'number' ? figure.sourcePage : 0,
      caption: typeof figure.caption === 'string' ? figure.caption : '',
      dataUrl: figure.dataUrl,
      width: typeof figure.width === 'number' ? figure.width : 0,
      height: typeof figure.height === 'number' ? figure.height : 0,
    });
  }
  return figures;
}

const BackupEnvelopeSchema = Schema.Struct({
  format: Schema.optional(Schema.Unknown),
  version: Schema.optional(Schema.Unknown),
  data: Schema.optional(Schema.Unknown),
  exportedAt: Schema.optional(Schema.Unknown),
  app: Schema.optional(Schema.Unknown),
  note: Schema.optional(Schema.Unknown),
});

const BackupDataSchema = Schema.Record(Schema.String, Schema.Unknown);

export function parseBackupJson(raw: string): BackupParseResult {
  const parsed = parseJsonOption(raw);
  if (parsed === undefined) {
    return {
      ok: false,
      errors: ['This file is not valid JSON. Choose a Goosh backup file.'],
    };
  }
  const envelope = Schema.decodeUnknownOption(BackupEnvelopeSchema)(parsed);
  if (Option.isNone(envelope)) {
    return { ok: false, errors: ['This file is not a Goosh backup.'] };
  }
  const top = envelope.value;
  if (top.format !== BACKUP_FORMAT) {
    return { ok: false, errors: ['This file is not a Goosh backup file.'] };
  }
  if (typeof top.version !== 'number' || !Number.isInteger(top.version)) {
    return { ok: false, errors: ['The backup version is missing or invalid.'] };
  }
  if (
    !SUPPORTED_BACKUP_VERSIONS.includes(
      top.version as (typeof SUPPORTED_BACKUP_VERSIONS)[number],
    )
  ) {
    return {
      ok: false,
      errors: [
        `This backup uses version ${top.version}. This version of Goosh supports backup versions ${SUPPORTED_BACKUP_VERSIONS.join(', ')}.`,
      ],
    };
  }
  const decodedData = Schema.decodeUnknownOption(BackupDataSchema)(top.data);
  if (Option.isNone(decodedData)) {
    return { ok: false, errors: ['The backup is missing its data section.'] };
  }
  const data = decodedData.value;
  const ctx = new ValidationContext();

  let exportedAt: string | undefined;
  if (top.exportedAt !== undefined) {
    const parsedDate = parseDate(ctx, top.exportedAt, 'exportedAt', { required: false });
    if (typeof parsedDate === 'number') exportedAt = new Date(parsedDate).toISOString();
  }

  const books: BackupBook[] = [];
  for (const item of parseList(ctx, data.books, 'books')) {
    const index = books.length;
    const context = `data.books[${index}]`;
    const id = parseString(ctx, item.id, `${context}.id`);
    if (!id) continue;
    const titleRaw = parseString(ctx, item.title, `${context}.title`, true);
    const authorRaw = parseString(ctx, item.author, `${context}.author`, true);
    const sourceRaw = parseString(ctx, item.sourceFileName, `${context}.sourceFileName`, true);
    const pageCount = parseInteger(ctx, item.pageCount, `${context}.pageCount`, { min: 0 });
    const addedAt = parseDate(ctx, item.addedAt, `${context}.addedAt`);
    const lastOpenedAt = parseDate(ctx, item.lastOpenedAt, `${context}.lastOpenedAt`, {
      nullable: true,
      required: false,
    });
    if (
      titleRaw === undefined ||
      authorRaw === undefined ||
      sourceRaw === undefined ||
      pageCount === undefined ||
      addedAt === undefined ||
      lastOpenedAt === undefined
    ) {
      continue;
    }
    const rawFormat = item.format;
    if (
      rawFormat !== undefined &&
      (typeof rawFormat !== 'string' ||
        ![
          'pdf',
          'epub',
          'markdown',
          'html',
          'docx',
          'text',
          'image',
        ].includes(rawFormat))
    ) {
      ctx.add(`${context}.format is invalid.`);
    }
    const format =
      typeof rawFormat === 'string' &&
      ['pdf', 'epub', 'markdown', 'html', 'docx', 'text', 'image'].includes(
        rawFormat,
      )
        ? (rawFormat as DocumentFormat)
        : undefined;
    const content =
      typeof item.content === 'string' ? item.content : undefined;
    const wordCount =
      typeof item.wordCount === 'number' && Number.isFinite(item.wordCount)
        ? Math.max(0, Math.floor(item.wordCount))
        : undefined;
    const sourceRefs = parseBackupSourceRefs(ctx, item.sourceRefs, `${context}.sourceRefs`);
    books.push({
      id,
      ...(format ? { format } : {}),
      title: titleRaw.trim() || 'Untitled',
      author: authorRaw,
      pageCount,
      sourceFileName: sourceRaw,
      addedAt,
      lastOpenedAt,
      contentHash: typeof item.contentHash === 'string' ? item.contentHash : undefined,
      description: typeof item.description === 'string' ? item.description : undefined,
      tags: optionalStringArray(item.tags),
      collection:
        typeof item.collection === 'string'
          ? item.collection
          : item.collection === null
            ? null
            : undefined,
      sample: item.sample === true,
      hasLocalPdf: item.hasLocalPdf !== false,
      ...(content !== undefined ? { content } : {}),
      ...(wordCount !== undefined ? { wordCount } : {}),
      ...(sourceRefs !== undefined ? { sourceRefs } : {}),
      ...(typeof item.sourceUrl === 'string' && item.sourceUrl.trim()
        ? { sourceUrl: item.sourceUrl.trim() }
        : {}),
      ...(optionalStringArray(item.aliases)
        ? { aliases: optionalStringArray(item.aliases) }
        : {}),
      ...(typeof item.language === 'string' && item.language.trim()
        ? { language: item.language.trim() }
        : {}),
      ...(item.ocrStatus === 'text' || item.ocrStatus === 'empty'
        ? { ocrStatus: item.ocrStatus }
        : {}),
      ...(typeof item.coverDataUrl === 'string'
        ? { coverDataUrl: item.coverDataUrl }
        : item.coverDataUrl === null
          ? { coverDataUrl: null }
          : {}),
      ...(typeof item.sourceBase64 === 'string'
        ? { sourceBase64: item.sourceBase64 }
        : {}),
      ...(parseBackupChapters(item.chapters) !== undefined
        ? { chapters: parseBackupChapters(item.chapters) }
        : {}),
      ...(parseBackupFigures(item.figures) !== undefined
        ? { figures: parseBackupFigures(item.figures) }
        : {}),
    });
  }

  const parsePositions = (
    key: 'readingPositions' | 'listeningPositions',
    withFinished: boolean,
  ): BackupPosition[] => {
    const list: BackupPosition[] = [];
    for (const item of parseList(ctx, data[key], key)) {
      const index = list.length;
      const context = `data.${key}[${index}]`;
      const bookId = parseString(ctx, item.bookId, `${context}.bookId`);
      const chapterId = parseString(ctx, item.chapterId, `${context}.chapterId`, true);
      const paragraphId = parseString(ctx, item.paragraphId, `${context}.paragraphId`, true);
      const charOffset = parseInteger(ctx, item.charOffset, `${context}.charOffset`, { min: 0 });
      const percent = parseNumber(ctx, item.percent, `${context}.percent`, { min: 0, max: 1 });
      const updatedAt = parseDate(ctx, item.updatedAt, `${context}.updatedAt`);
      let finished: boolean | undefined;
      if (withFinished) {
        if (typeof item.finished !== 'boolean') {
          ctx.add(`${key}.finished is invalid.`);
        } else {
          finished = item.finished;
        }
      }
      if (
        !bookId ||
        chapterId === undefined ||
        paragraphId === undefined ||
        charOffset === undefined ||
        percent === undefined ||
        updatedAt === undefined ||
        (withFinished && finished === undefined)
      ) {
        continue;
      }
      list.push({
        bookId,
        chapterId,
        paragraphId,
        charOffset,
        percent,
        updatedAt,
        ...(withFinished ? { finished } : {}),
      });
    }
    return list;
  };

  const readingPositions = parsePositions('readingPositions', true);
  const listeningPositions = parsePositions('listeningPositions', false);

  const highlights: BackupHighlight[] = [];
  for (const item of parseList(ctx, data.highlights, 'highlights')) {
    const index = highlights.length;
    const context = `data.highlights[${index}]`;
    const id = parseString(ctx, item.id, `${context}.id`);
    const bookId = parseString(ctx, item.bookId, `${context}.bookId`);
    const chapterId = parseString(ctx, item.chapterId, `${context}.chapterId`, true);
    const paragraphId = parseString(ctx, item.paragraphId, `${context}.paragraphId`, true);
    const startOffset = parseInteger(ctx, item.startOffset, `${context}.startOffset`);
    const endOffset = parseInteger(ctx, item.endOffset, `${context}.endOffset`);
    const color = parseString(ctx, item.color, `${context}.color`, true);
    const createdAt = parseDate(ctx, item.createdAt, `${context}.createdAt`);
    const updatedAt = parseDate(ctx, item.updatedAt, `${context}.updatedAt`);
    if (startOffset !== undefined && endOffset !== undefined && endOffset < startOffset) {
      ctx.add('highlights range is invalid.');
      continue;
    }
    if (
      !id ||
      !bookId ||
      chapterId === undefined ||
      paragraphId === undefined ||
      startOffset === undefined ||
      endOffset === undefined ||
      color === undefined ||
      createdAt === undefined ||
      updatedAt === undefined
    ) {
      continue;
    }
    highlights.push({
      id,
      bookId,
      chapterId,
      paragraphId,
      startOffset,
      endOffset,
      color: color.trim() || 'yellow',
      createdAt,
      updatedAt,
      text: typeof item.text === 'string' ? item.text : '',
      note: typeof item.note === 'string' ? item.note : undefined,
    });
  }

  const bookmarks: BackupBookmark[] = [];
  for (const item of parseList(ctx, data.bookmarks, 'bookmarks')) {
    const index = bookmarks.length;
    const context = `data.bookmarks[${index}]`;
    const id = parseString(ctx, item.id, `${context}.id`);
    const bookId = parseString(ctx, item.bookId, `${context}.bookId`);
    const chapterId = parseString(ctx, item.chapterId, `${context}.chapterId`, true);
    const paragraphId = parseString(ctx, item.paragraphId, `${context}.paragraphId`, true);
    const charOffset = parseInteger(ctx, item.charOffset, `${context}.charOffset`, { min: 0 });
    const createdAt = parseDate(ctx, item.createdAt, `${context}.createdAt`);
    if (
      !id ||
      !bookId ||
      chapterId === undefined ||
      paragraphId === undefined ||
      charOffset === undefined ||
      createdAt === undefined
    ) {
      continue;
    }
    bookmarks.push({
      id,
      bookId,
      chapterId,
      paragraphId,
      charOffset,
      createdAt,
      label: typeof item.label === 'string' ? item.label : undefined,
      chapterTitle: typeof item.chapterTitle === 'string' ? item.chapterTitle : undefined,
    });
  }

  const notes: BackupNote[] = [];
  for (const item of parseList(ctx, data.notes, 'notes')) {
    const index = notes.length;
    const context = `data.notes[${index}]`;
    const id = parseString(ctx, item.id, `${context}.id`);
    const bookId = parseString(ctx, item.bookId, `${context}.bookId`);
    const chapterId = parseString(ctx, item.chapterId, `${context}.chapterId`, true);
    const paragraphId = parseString(ctx, item.paragraphId, `${context}.paragraphId`, true);
    const startOffset = parseInteger(ctx, item.startOffset, `${context}.startOffset`);
    const endOffset = parseInteger(ctx, item.endOffset, `${context}.endOffset`);
    const content = parseString(ctx, item.content, `${context}.content`);
    const createdAt = parseDate(ctx, item.createdAt, `${context}.createdAt`);
    const updatedAt = parseDate(ctx, item.updatedAt, `${context}.updatedAt`);
    if (
      !id ||
      !bookId ||
      chapterId === undefined ||
      paragraphId === undefined ||
      startOffset === undefined ||
      endOffset === undefined ||
      content === undefined ||
      createdAt === undefined ||
      updatedAt === undefined
    ) {
      continue;
    }
    notes.push({
      id,
      bookId,
      chapterId,
      paragraphId,
      startOffset,
      endOffset,
      content,
      createdAt,
      updatedAt,
      highlightId: typeof item.highlightId === 'string' ? item.highlightId : undefined,
    });
  }

  const imageHighlights: BackupImageHighlight[] = [];
  for (const item of parseList(ctx, data.imageHighlights, 'imageHighlights')) {
    const index = imageHighlights.length;
    const context = `data.imageHighlights[${index}]`;
    const id = parseString(ctx, item.id, `${context}.id`);
    const bookId = parseString(ctx, item.bookId, `${context}.bookId`);
    const targetKind = item.targetKind;
    if (targetKind !== 'figure' && targetKind !== 'page') {
      ctx.add('imageHighlights.targetKind is invalid.');
      continue;
    }
    const figureId =
      item.figureId === null || item.figureId === undefined
        ? null
        : typeof item.figureId === 'string'
          ? item.figureId
          : undefined;
    if (figureId === undefined) {
      ctx.add(`${context}.figureId is invalid.`);
      continue;
    }
    const pageNumber = parseInteger(ctx, item.pageNumber, `${context}.pageNumber`, { min: 1 });
    const left = parseNumber(ctx, item.left, `${context}.left`, { min: 0, max: 1 });
    const top = parseNumber(ctx, item.top, `${context}.top`, { min: 0, max: 1 });
    const width = parseNumber(ctx, item.width, `${context}.width`, { min: 0, max: 1 });
    const height = parseNumber(ctx, item.height, `${context}.height`, { min: 0, max: 1 });
    const note =
      item.note === null || item.note === undefined
        ? null
        : typeof item.note === 'string'
          ? item.note
          : undefined;
    if (note === undefined) {
      ctx.add('imageHighlights.note is invalid.');
      continue;
    }
    const createdAt = parseDate(ctx, item.createdAt, `${context}.createdAt`);
    const updatedAt = parseDate(ctx, item.updatedAt, `${context}.updatedAt`);
    if (
      !id ||
      !bookId ||
      pageNumber === undefined ||
      left === undefined ||
      top === undefined ||
      width === undefined ||
      height === undefined ||
      createdAt === undefined ||
      updatedAt === undefined
    ) {
      continue;
    }
    if (width <= 0 || height <= 0) {
      ctx.add('imageHighlights rectangle is invalid.');
      continue;
    }
    imageHighlights.push({
      id,
      bookId,
      targetKind,
      figureId,
      pageNumber,
      left,
      top,
      width,
      height,
      note,
      createdAt,
      updatedAt,
    });
  }

  const collections: BackupCollection[] = [];
  for (const item of parseList(ctx, data.collections, 'collections')) {
    const index = collections.length;
    const context = `data.collections[${index}]`;
    const id = parseString(ctx, item.id, `${context}.id`);
    const name = parseString(ctx, item.name, `${context}.name`);
    const createdAt = parseDate(ctx, item.createdAt, `${context}.createdAt`);
    const updatedAt = parseDate(ctx, item.updatedAt, `${context}.updatedAt`);
    if (
      !id ||
      !name ||
      createdAt === undefined ||
      updatedAt === undefined
    ) {
      continue;
    }
    collections.push({ id, name, createdAt, updatedAt });
  }

  const collectionBooks: BackupCollectionBook[] = [];
  for (const item of parseList(ctx, data.collectionBooks, 'collectionBooks')) {
    const index = collectionBooks.length;
    const context = `data.collectionBooks[${index}]`;
    const collectionId = parseString(ctx, item.collectionId, `${context}.collectionId`);
    const bookId = parseString(ctx, item.bookId, `${context}.bookId`);
    const addedAt = parseDate(ctx, item.addedAt, `${context}.addedAt`);
    if (!collectionId || !bookId || addedAt === undefined) continue;
    collectionBooks.push({ collectionId, bookId, addedAt });
  }

  const readingQueue: BackupQueueItem[] = [];
  for (const item of parseList(ctx, data.readingQueue, 'readingQueue')) {
    const index = readingQueue.length;
    const context = `data.readingQueue[${index}]`;
    const bookId = parseString(ctx, item.bookId, `${context}.bookId`);
    const position = parseInteger(ctx, item.position, `${context}.position`, { min: 0 });
    const addedAt = parseDate(ctx, item.addedAt, `${context}.addedAt`);
    if (!bookId || position === undefined || addedAt === undefined) continue;
    readingQueue.push({ bookId, position, addedAt });
  }

  const isReviewState = (value: unknown): value is StudyReviewCard['state'] =>
    value === 'new' ||
    value === 'learning' ||
    value === 'review' ||
    value === 'relearning';
  const isReviewRating = (
    value: unknown,
  ): value is StudyReviewEvent['rating'] =>
    value === 'again' ||
    value === 'hard' ||
    value === 'good' ||
    value === 'easy';
  const isQuestionType = (
    value: unknown,
  ): value is StudyReviewCard['questionType'] =>
    value === 'multiple-choice' ||
    value === 'true-false' ||
    value === 'short-answer' ||
    value === 'long-answer' ||
    value === 'coding';
  const parseReviewLanguage = (
    context: string,
    value: unknown,
  ): StudyReviewCard['language'] | undefined => {
    if (value === undefined || value === null) return undefined;
    if (
      typeof value !== 'string' ||
      !(STUDY_CODING_LANGUAGES as string[]).includes(value)
    ) {
      ctx.add(`${context}.language is invalid.`);
      return undefined;
    }
    return value as StudyReviewCard['language'];
  };

  const reviewCards: BackupReviewCard[] = [];
  for (const item of parseList(ctx, data.reviewCards, 'reviewCards')) {
    const index = reviewCards.length;
    const context = `data.reviewCards[${index}]`;
    const id = parseString(ctx, item.id, `${context}.id`);
    const bookId = parseString(ctx, item.bookId, `${context}.bookId`);
    const assessmentId = parseString(
      ctx,
      item.assessmentId,
      `${context}.assessmentId`,
    );
    const questionId = parseString(ctx, item.questionId, `${context}.questionId`);
    const chapterId = parseString(ctx, item.chapterId, `${context}.chapterId`, true);
    const chapterTitle = parseString(
      ctx,
      item.chapterTitle,
      `${context}.chapterTitle`,
    );
    const topicLabel = parseString(ctx, item.topicLabel, `${context}.topicLabel`);
    const questionType = item.questionType;
    if (!isQuestionType(questionType)) {
      ctx.add(`${context}.questionType is invalid.`);
      continue;
    }
    const language = parseReviewLanguage(context, item.language);
    if (item.language !== undefined && item.language !== null && !language) {
      continue;
    }
    const questionRaw = item.question;
    if (
      !questionRaw ||
      typeof questionRaw !== 'object' ||
      Array.isArray(questionRaw)
    ) {
      ctx.add(`${context}.question is invalid.`);
      continue;
    }
    const rawQuestion = questionRaw as Record<string, unknown>;
    const rawQuestionId = parseString(
      ctx,
      rawQuestion.id,
      `${context}.question.id`,
    );
    const rawQuestionPrompt = parseString(
      ctx,
      rawQuestion.prompt,
      `${context}.question.prompt`,
      true,
    );
    const rawQuestionType = rawQuestion.type;
    if (!isQuestionType(rawQuestionType)) {
      ctx.add(`${context}.question.type is invalid.`);
      continue;
    }
    const anchorRaw = rawQuestion.sourceAnchor;
    if (!anchorRaw || typeof anchorRaw !== 'object' || Array.isArray(anchorRaw)) {
      ctx.add(`${context}.question.sourceAnchor is invalid.`);
      continue;
    }
    const rawAnchor = anchorRaw as Record<string, unknown>;
    const anchorChapterId = parseString(
      ctx,
      rawAnchor.chapterId,
      `${context}.question.sourceAnchor.chapterId`,
      true,
    );
    const anchorChapterTitle = parseString(
      ctx,
      rawAnchor.chapterTitle,
      `${context}.question.sourceAnchor.chapterTitle`,
      true,
    );
    const anchorParagraphId = parseString(
      ctx,
      rawAnchor.paragraphId,
      `${context}.question.sourceAnchor.paragraphId`,
      true,
    );
    const anchorExcerpt = parseString(
      ctx,
      rawAnchor.excerpt,
      `${context}.question.sourceAnchor.excerpt`,
      true,
    );
    const state = item.state;
    if (!isReviewState(state)) {
      ctx.add(`${context}.state is invalid.`);
      continue;
    }
    const dueAt = parseDate(ctx, item.dueAt, `${context}.dueAt`);
    const intervalDays = parseNumber(
      ctx,
      item.intervalDays,
      `${context}.intervalDays`,
      { min: 0 },
    );
    const ease = parseNumber(ctx, item.ease, `${context}.ease`, {
      min: MIN_REVIEW_EASE,
      max: MAX_REVIEW_EASE,
    });
    const repetitions = parseInteger(
      ctx,
      item.repetitions,
      `${context}.repetitions`,
      { min: 0 },
    );
    const lapses = parseInteger(ctx, item.lapses, `${context}.lapses`, {
      min: 0,
    });
    const lastReviewedAt = parseDate(
      ctx,
      item.lastReviewedAt,
      `${context}.lastReviewedAt`,
      { nullable: true },
    );
    const createdAt = parseDate(ctx, item.createdAt, `${context}.createdAt`);
    const updatedAt = parseDate(ctx, item.updatedAt, `${context}.updatedAt`);
    if (
      !id ||
      !bookId ||
      !assessmentId ||
      !questionId ||
      chapterId === undefined ||
      !chapterTitle ||
      !topicLabel ||
      !rawQuestionId ||
      rawQuestionPrompt === undefined ||
      anchorChapterId === undefined ||
      anchorChapterTitle === undefined ||
      anchorParagraphId === undefined ||
      anchorExcerpt === undefined ||
      dueAt === undefined ||
      intervalDays === undefined ||
      ease === undefined ||
      repetitions === undefined ||
      lapses === undefined ||
      lastReviewedAt === undefined ||
      createdAt === undefined ||
      updatedAt === undefined
    ) {
      continue;
    }
    const sectionLabel =
      typeof item.sectionLabel === 'string' && item.sectionLabel.trim()
        ? item.sectionLabel
        : undefined;
    reviewCards.push({
      id,
      bookId,
      assessmentId,
      questionId,
      chapterId,
      chapterTitle,
      ...(sectionLabel ? { sectionLabel } : {}),
      topicLabel,
      questionType,
      ...(language ? { language } : {}),
      question: questionRaw as unknown as StudyReviewCard['question'],
      state,
      dueAt,
      intervalDays,
      ease,
      repetitions,
      lapses,
      lastReviewedAt,
      createdAt,
      updatedAt,
    });
  }

  const reviewEvents: BackupReviewEvent[] = [];
  for (const item of parseList(ctx, data.reviewEvents, 'reviewEvents')) {
    const index = reviewEvents.length;
    const context = `data.reviewEvents[${index}]`;
    const id = parseString(ctx, item.id, `${context}.id`);
    const cardId = parseString(ctx, item.cardId, `${context}.cardId`);
    const bookId = parseString(ctx, item.bookId, `${context}.bookId`);
    const chapterId = parseString(ctx, item.chapterId, `${context}.chapterId`, true);
    const questionType = item.questionType;
    if (!isQuestionType(questionType)) {
      ctx.add(`${context}.questionType is invalid.`);
      continue;
    }
    const language = parseReviewLanguage(context, item.language);
    if (item.language !== undefined && item.language !== null && !language) {
      continue;
    }
    const rating = item.rating;
    if (!isReviewRating(rating)) {
      ctx.add(`${context}.rating is invalid.`);
      continue;
    }
    const previousState = item.previousState;
    const nextState = item.nextState;
    if (!isReviewState(previousState) || !isReviewState(nextState)) {
      ctx.add(`${context}.state is invalid.`);
      continue;
    }
    const previousIntervalDays = parseNumber(
      ctx,
      item.previousIntervalDays,
      `${context}.previousIntervalDays`,
      { min: 0 },
    );
    const nextIntervalDays = parseNumber(
      ctx,
      item.nextIntervalDays,
      `${context}.nextIntervalDays`,
      { min: 0 },
    );
    let reviewDurationMs: number | undefined;
    if (item.reviewDurationMs !== undefined && item.reviewDurationMs !== null) {
      const parsed = parseNumber(
        ctx,
        item.reviewDurationMs,
        `${context}.reviewDurationMs`,
        { min: 0 },
      );
      if (parsed === undefined) continue;
      reviewDurationMs = parsed;
    }
    const createdAt = parseDate(ctx, item.createdAt, `${context}.createdAt`);
    if (
      !id ||
      !cardId ||
      !bookId ||
      chapterId === undefined ||
      previousIntervalDays === undefined ||
      nextIntervalDays === undefined ||
      createdAt === undefined
    ) {
      continue;
    }
    reviewEvents.push({
      id,
      cardId,
      bookId,
      chapterId,
      questionType,
      ...(language ? { language } : {}),
      rating,
      previousState,
      nextState,
      previousIntervalDays,
      nextIntervalDays,
      ...(reviewDurationMs !== undefined ? { reviewDurationMs } : {}),
      createdAt,
    });
  }

  const settings: BackupSettings = {
    readerJson: null,
    ttsJson: null,
    textFilterJson: null,
    libraryJson: null,
  };
  if (data.settings !== undefined && data.settings !== null) {
    if (typeof data.settings !== 'object' || Array.isArray(data.settings)) {
      ctx.add('data.settings must be an object.');
    } else {
      const rawSettings = data.settings as Record<string, unknown>;
      const keys: Array<keyof BackupSettings> = [
        'readerJson',
        'ttsJson',
        'textFilterJson',
        'libraryJson',
      ];
      for (const key of keys) {
        const value = rawSettings[key];
        if (value === undefined || value === null) continue;
        if (typeof value !== 'string') {
          ctx.add(`settings.${key} is invalid.`);
          continue;
        }
        let decoded: unknown;
        try {
          decoded = JSON.parse(value);
        } catch {
          ctx.add(`settings.${key} is not valid JSON.`);
          continue;
        }
        if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
          ctx.add(`settings.${key} must be a JSON object.`);
          continue;
        }
        let normalized = stripSensitiveKeys(decoded) as Record<string, unknown>;
        if (key === 'readerJson') {
          // Validate and migrate legacy night/paper/sepia theme keys while
          // preserving every other reader preference and reading position.
          normalized = {
            ...normalized,
            theme: normalizeReaderTheme(normalized.theme),
          };
        }
        settings[key] = JSON.stringify(normalized);
      }
    }
  }

  if (ctx.errors.length > 0) return { ok: false, errors: ctx.errors };

  return {
    ok: true,
    backup: {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      ...(exportedAt ? { exportedAt } : {}),
      ...(typeof top.app === 'string' ? { app: top.app } : {}),
      ...(typeof top.note === 'string' ? { note: top.note } : {}),
      data: {
        books,
        readingPositions,
        listeningPositions,
        highlights,
        bookmarks,
        notes,
        imageHighlights,
        collections,
        collectionBooks,
        readingQueue,
        reviewCards,
        reviewEvents,
        settings,
      },
    },
  };
}

function mapHighlightColor(color: string): HighlightColor {
  if (color === 'amber' || color === 'yellow') return 'amber';
  if (color === 'rose' || color === 'pink' || color === 'red') return 'rose';
  if (color === 'teal' || color === 'blue' || color === 'green') return 'teal';
  if (color === 'violet' || color === 'purple') return 'violet';
  return 'amber';
}

function parseReaderSettingsString(raw: string | null): ReaderSettings | null {
  if (!raw) return null;
  try {
    const map = JSON.parse(raw) as Record<string, unknown>;
    // Legacy night/paper/sepia values migrate to Rosé Pine themes; missing or
    // unknown values fall back to the default main theme.
    const theme = parseReaderTheme(map.theme) ?? DEFAULT_READER_SETTINGS.theme;
    const layoutRaw = map.readingMode ?? map.pageLayout ?? map.layout;
    const layout =
      layoutRaw === 'single' || layoutRaw === 'two-page' || layoutRaw === 'continuous'
        ? layoutRaw
        : DEFAULT_READER_SETTINGS.layout;
    const orientation =
      map.orientation === 'auto' ||
      map.orientation === 'portrait' ||
      map.orientation === 'landscape'
        ? map.orientation
        : DEFAULT_READER_SETTINGS.orientation;
    return {
      theme,
      fontSize:
        typeof map.fontSize === 'number' && Number.isFinite(map.fontSize)
          ? Math.min(34, Math.max(14, map.fontSize))
          : DEFAULT_READER_SETTINGS.fontSize,
      lineHeight:
        typeof map.lineHeight === 'number' && Number.isFinite(map.lineHeight)
          ? Math.min(2.4, Math.max(1.2, map.lineHeight))
          : DEFAULT_READER_SETTINGS.lineHeight,
      measure:
        typeof map.measureChars === 'number'
          ? map.measureChars
          : typeof map.measure === 'number'
            ? map.measure
            : DEFAULT_READER_SETTINGS.measure,
      layout,
      orientation,
      fixedContents: map.fixedToc === true || map.fixedContents === true,
      ruler: map.readingRuler === true || map.ruler === true,
      showOriginal: map.showOriginal === true,
      showNarrationHighlight: map.showNarrationHighlight !== false,
    };
  } catch {
    return null;
  }
}

function parseTextFilterString(raw: string | null): TextFilterSettings | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<TextFilterSettings>;
    return normalizeTextFilter({ ...DEFAULT_TEXT_FILTER, ...parsed });
  } catch {
    return null;
  }
}

function parseTtsString(raw: string | null): TtsSettings | null {
  if (!raw) return null;
  try {
    return normalizeTtsSettings(ttsSettingsFromJson(raw));
  } catch {
    return null;
  }
}

function parseLibraryPrefsString(raw: string | null): LibraryPrefs | null {
  if (!raw) return null;
  try {
    return decodeLibraryPrefs(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Validates and applies a parsed backup in a single IndexedDB transaction. */
export async function restoreBackup(
  backup: BackupFile,
): Promise<BackupRestoreResult> {
  const data = backup.data;
  const db = await openGooshDb();
  const tx = db.transaction(
    [
      'documents',
      'documentMeta',
      'chapters',
      'figures',
      'positions',
      'highlights',
      'bookmarks',
      'collections',
      'collectionDocuments',
      'readingQueue',
      'studyReviewCards',
      'studyReviewEvents',
    ],
    'readwrite',
  );
  const booksStore = tx.objectStore('documents');
  // The Tauri shim projects metadata from documents on read; only the web
  // IndexedDB path maintains the separate metadata store.
  const metaStore = isTauriRuntime() ? null : tx.objectStore('documentMeta');
  const chaptersStore = tx.objectStore('chapters');
  const figuresStore = tx.objectStore('figures');
  const positionsStore = tx.objectStore('positions');
  const highlightsStore = tx.objectStore('highlights');
  const bookmarksStore = tx.objectStore('bookmarks');
  const collectionsStore = tx.objectStore('collections');
  const collectionBooksStore = tx.objectStore('collectionDocuments');
  const queueStore = tx.objectStore('readingQueue');
  const reviewCardsStore = tx.objectStore('studyReviewCards');
  const reviewEventsStore = tx.objectStore('studyReviewEvents');

  const existingDocuments = await booksStore.getAll();
  const existingById = new Map(existingDocuments.map((book) => [book.id, book]));
  const existingByHash = new Map(
    existingDocuments.map((book) => [book.contentHash, book]),
  );
  const now = Date.now();
  const localIdByBackupId = new Map<string, string>();
  let booksAdded = 0;
  let booksUpdated = 0;

  for (const backupDocument of data.books) {
    const existing =
      existingById.get(backupDocument.id) ??
      (backupDocument.contentHash
        ? existingByHash.get(backupDocument.contentHash)
        : undefined);
    if (existing) {
      const updated: Document = {
        ...existing,
        ...(backupDocument.format ? { format: backupDocument.format } : {}),
        title: backupDocument.title,
        author: backupDocument.author,
        fileName: backupDocument.sourceFileName || existing.fileName,
        pageCount: backupDocument.pageCount,
        lastOpenedAt: backupDocument.lastOpenedAt ?? existing.lastOpenedAt,
        updatedAt: now,
        deletedAt: null,
        dirty: true,
        ...(backupDocument.description !== undefined
          ? { description: backupDocument.description }
          : {}),
        ...(backupDocument.tags !== undefined ? { tags: backupDocument.tags } : {}),
        ...(backupDocument.collection !== undefined
          ? { collection: backupDocument.collection }
          : {}),
        ...(backupDocument.content !== undefined
          ? { content: backupDocument.content }
          : {}),
        ...(backupDocument.wordCount !== undefined
          ? { wordCount: backupDocument.wordCount }
          : {}),
        ...(backupDocument.sourceRefs !== undefined
          ? { sourceRefs: backupDocument.sourceRefs }
          : {}),
        ...(backupDocument.sourceUrl !== undefined
          ? { sourceUrl: backupDocument.sourceUrl }
          : {}),
        ...(backupDocument.aliases !== undefined
          ? { aliases: backupDocument.aliases }
          : {}),
        ...(backupDocument.language !== undefined
          ? { language: backupDocument.language }
          : {}),
        ...(backupDocument.ocrStatus !== undefined
          ? { ocrStatus: backupDocument.ocrStatus }
          : {}),
        ...(backupDocument.coverDataUrl !== undefined
          ? { coverDataUrl: backupDocument.coverDataUrl }
          : {}),
        ...(backupDocument.sourceBase64
          ? { pdfBytes: base64ToArrayBuffer(backupDocument.sourceBase64) ?? existing.pdfBytes }
          : {}),
        ...(backupDocument.chapters && backupDocument.chapters.length > 0
          ? { hasLocalPdf: true }
          : {}),
      };
      await booksStore.put(updated);
      if (metaStore) await metaStore.put(documentMetadataFromDocument(updated));
      existingById.set(updated.id, updated);
      existingByHash.set(updated.contentHash, updated);
      localIdByBackupId.set(backupDocument.id, updated.id);
      booksUpdated++;
    } else {
      const contentHash = backupDocument.contentHash ?? backupDocument.id;
      let id = backupDocument.id;
      if (existingById.has(id)) id = `bk_${contentHash.slice(0, 20)}`;
      const sourceBytes = backupDocument.sourceBase64
        ? base64ToArrayBuffer(backupDocument.sourceBase64)
        : null;
      const created: Document = {
        id,
        format: backupDocument.format ?? 'pdf',
        title: backupDocument.title,
        author: backupDocument.author,
        fileName: backupDocument.sourceFileName,
        contentHash,
        pageCount: backupDocument.pageCount,
        coverDataUrl: backupDocument.coverDataUrl ?? null,
        description: backupDocument.description ?? '',
        tags: backupDocument.tags ?? [],
        collection: backupDocument.collection ?? null,
        createdAt: backupDocument.addedAt,
        updatedAt: now,
        lastOpenedAt: backupDocument.lastOpenedAt,
        listenedAt: null,
        sizeBytes: sourceBytes?.byteLength ?? 0,
        pdfBytes: sourceBytes ?? new ArrayBuffer(0),
        toc: [],
        progressPercent: 0,
        progressChapterTitle: null,
        finished: false,
        sample: backupDocument.sample === true,
        hasLocalPdf:
          (backupDocument.chapters?.length ?? 0) > 0 ||
          backupDocument.format === 'markdown',
        dirty: true,
        deletedAt: null,
        ...(backupDocument.content !== undefined
          ? { content: backupDocument.content }
          : {}),
        ...(backupDocument.wordCount !== undefined
          ? { wordCount: backupDocument.wordCount }
          : {}),
        ...(backupDocument.sourceRefs !== undefined
          ? { sourceRefs: backupDocument.sourceRefs }
          : {}),
        ...(backupDocument.sourceUrl !== undefined
          ? { sourceUrl: backupDocument.sourceUrl }
          : {}),
        ...(backupDocument.aliases !== undefined
          ? { aliases: backupDocument.aliases }
          : {}),
        ...(backupDocument.language !== undefined
          ? { language: backupDocument.language }
          : {}),
        ...(backupDocument.ocrStatus !== undefined
          ? { ocrStatus: backupDocument.ocrStatus }
          : {}),
      };
      await booksStore.put(created);
      if (metaStore) await metaStore.put(documentMetadataFromDocument(created));
      existingById.set(created.id, created);
      existingByHash.set(created.contentHash, created);
      localIdByBackupId.set(backupDocument.id, created.id);
      booksAdded++;
    }
  }

  const backupWithContent = data.books.filter(
    (item) => (item.chapters && item.chapters.length > 0) || (item.figures && item.figures.length > 0),
  );
  for (const backupDocument of backupWithContent) {
    const localId = localIdByBackupId.get(backupDocument.id) ?? backupDocument.id;
    const localDoc = existingById.get(localId);
    if (!localDoc) continue;
    if (backupDocument.chapters) {
      const oldChapters = await chaptersStore.index('byDocument').getAll(localId);
      for (const row of oldChapters) await chaptersStore.delete(row.id);
      for (const chapter of backupDocument.chapters) {
        await chaptersStore.put({
          ...chapter,
          documentId: localId,
          paragraphs: chapter.paragraphs.map((paragraph) => ({
            ...paragraph,
            documentId: localId,
          })),
        });
      }
    }
    if (backupDocument.figures) {
      const oldFigures = await figuresStore.index('byDocument').getAll(localId);
      for (const row of oldFigures) await figuresStore.delete(row.id);
      for (const figure of backupDocument.figures) {
        await figuresStore.put({ ...figure, documentId: localId });
      }
    }
  }

  const localBook = (backupBookId: string): Document | undefined => {
    const id = localIdByBackupId.get(backupBookId) ?? backupBookId;
    const book = existingById.get(id);
    return book && (book.deletedAt ?? null) === null ? book : undefined;
  };

  const parseAll = (
    positions: BackupPosition[],
    kind: 'reading' | 'listening',
  ): number => {
    let count = 0;
    for (const item of positions) {
      const book = localBook(item.bookId);
      if (!book) continue;
      const row = {
        id: `${book.id}:${kind}`,
        documentId: book.id,
        kind,
        chapterId: item.chapterId,
        paragraphId: item.paragraphId,
        pageIndex: 0,
        percent: Math.min(100, Math.max(0, item.percent * 100)),
        charOffset: item.charOffset,
        ...(kind === 'reading' ? { finished: item.finished === true } : {}),
        updatedAt: item.updatedAt,
        dirty: true,
      };
      positionsStore.put(row);
      count++;
    }
    return count;
  };

  const readingPositions = parseAll(data.readingPositions, 'reading');
  const listeningPositions = parseAll(data.listeningPositions, 'listening');

  const notesByHighlight = new Map<string, BackupNote>();
  const unmatchedNotes: BackupNote[] = [];
  for (const note of data.notes) {
    if (note.highlightId) notesByHighlight.set(note.highlightId, note);
    else unmatchedNotes.push(note);
  }

  let highlightCount = 0;
  let noteCount = 0;
  for (const item of data.highlights) {
    const book = localBook(item.bookId);
    if (!book) continue;
    const note = notesByHighlight.get(item.id);
    const highlight: Highlight = {
      id: item.id,
      documentId: book.id,
      chapterId: item.chapterId,
      paragraphId: item.paragraphId,
      start: item.startOffset,
      end: Math.max(item.startOffset + 1, item.endOffset),
      text: item.text ?? '',
      color: mapHighlightColor(item.color),
      note: note?.content ?? item.note ?? '',
      createdAt: item.createdAt,
      updatedAt: Math.max(item.updatedAt, note?.updatedAt ?? 0),
      deletedAt: null,
      dirty: true,
    };
    await highlightsStore.put(highlight);
    if (note) noteCount++;
    notesByHighlight.delete(item.id);
    highlightCount++;
  }
  for (const note of [...notesByHighlight.values(), ...unmatchedNotes]) {
    const book = localBook(note.bookId);
    if (!book) continue;
    const existingHighlights = await highlightsStore.index('byDocument').getAll(book.id);
    const matching = existingHighlights.find(
      (highlight) =>
        highlight.id === note.highlightId ||
        highlight.paragraphId === note.paragraphId &&
          highlight.start === note.startOffset &&
          highlight.end === note.endOffset,
    );
    if (matching) {
      await highlightsStore.put({
        ...matching,
        note: note.content,
        updatedAt: Math.max(matching.updatedAt ?? matching.createdAt, note.updatedAt),
        deletedAt: null,
        dirty: true,
      });
    } else {
      await highlightsStore.put({
        id: note.id,
        documentId: book.id,
        chapterId: note.chapterId,
        paragraphId: note.paragraphId,
        start: note.startOffset,
        end: Math.max(note.startOffset + 1, note.endOffset),
        text: '',
        color: 'amber' as HighlightColor,
        note: note.content,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
        deletedAt: null,
        dirty: true,
      });
    }
    noteCount++;
  }

  let bookmarkCount = 0;
  for (const item of data.bookmarks) {
    const book = localBook(item.bookId);
    if (!book) continue;
    await bookmarksStore.put({
      id: item.id,
      documentId: book.id,
      chapterId: item.chapterId,
      paragraphId: item.paragraphId,
      label: item.label?.trim() || 'Bookmark',
      chapterTitle: item.chapterTitle ?? '',
      createdAt: item.createdAt,
    });
    bookmarkCount++;
  }

  const existingCollections = await collectionsStore.getAll();
  const collectionById = new Map(existingCollections.map((c) => [c.id, c]));
  const collectionByName = new Map(
    existingCollections.map((c) => [c.name.trim().toLowerCase(), c]),
  );
  let collectionCount = 0;
  for (const item of data.collections) {
    const byName = collectionByName.get(item.name.trim().toLowerCase());
    const existing = collectionById.get(item.id) ?? byName;
    const collection = existing
      ? {
          ...existing,
          name: item.name,
          updatedAt: Math.max(existing.updatedAt, item.updatedAt),
        }
      : { ...item };
    await collectionsStore.put(collection);
    collectionById.set(collection.id, collection);
    collectionByName.set(collection.name.trim().toLowerCase(), collection);
    collectionCount++;
  }

  let membershipCount = 0;
  for (const item of data.collectionBooks) {
    const book = localBook(item.bookId);
    const collection =
      collectionById.get(item.collectionId) ??
      [...collectionById.values()].find(
        (c) => c.name.toLowerCase() === item.collectionId.toLowerCase(),
      );
    if (!book || !collection) continue;
    const id = `${collection.id}:${book.id}`;
    const existing = await collectionBooksStore.get(id);
    if (!existing) {
      await collectionBooksStore.put({
        id,
        collectionId: collection.id,
        documentId: book.id,
        addedAt: item.addedAt,
      });
      membershipCount++;
    }
  }

  const existingQueue = (await queueStore.getAll()).sort(
    (a, b) => a.position - b.position,
  );
  const backupOrdered = [...data.readingQueue]
    .sort((a, b) => a.position - b.position)
    .map((item) => localBook(item.bookId))
    .filter((book): book is Document => Boolean(book));
  const seen = new Set<string>();
  const newQueue: Array<{ documentId: string; position: number; addedAt: number }> = [];
  for (const book of backupOrdered) {
    if (seen.has(book.id)) continue;
    seen.add(book.id);
    const backupItem = data.readingQueue.find((item) => item.bookId === book.id);
    newQueue.push({
      documentId: book.id,
      position: newQueue.length,
      addedAt: backupItem?.addedAt ?? now,
    });
  }
  for (const item of existingQueue) {
    if (seen.has(item.documentId)) continue;
    const book = existingById.get(item.documentId);
    if (!book || (book.deletedAt ?? null) !== null) continue;
    seen.add(item.documentId);
    newQueue.push({
      documentId: item.documentId,
      position: newQueue.length,
      addedAt: item.addedAt,
    });
  }
  await queueStore.clear();
  for (const item of newQueue) await queueStore.put(item);

  let reviewCardCount = 0;
  for (const card of data.reviewCards ?? []) {
    const book = localBook(card.bookId);
    if (!book) continue;
    const { bookId: _bookId, ...rest } = card;
    await reviewCardsStore.put({ ...rest, documentId: book.id });
    reviewCardCount++;
  }
  let reviewEventCount = 0;
  for (const event of data.reviewEvents ?? []) {
    const book = localBook(event.bookId);
    if (!book) continue;
    const { bookId: _bookId, ...rest } = event;
    await reviewEventsStore.put({ ...rest, documentId: book.id });
    reviewEventCount++;
  }

  await tx.done;

  if (isTauriRuntime()) {
    for (const backupDocument of data.books) {
      if (!backupDocument.sourceBase64) continue;
      const localId = localIdByBackupId.get(backupDocument.id) ?? backupDocument.id;
      const localDoc = existingById.get(localId);
      const bytes = base64ToArrayBuffer(backupDocument.sourceBase64);
      if (!localDoc || !bytes) continue;
      try {
        await storeImportedBytes(localId, bytes, localDoc.fileName);
      } catch (error) {
        console.warn('Could not restore original source bytes', error);
      }
    }
  }

  const reader = parseReaderSettingsString(data.settings.readerJson);
  const tts = parseTtsString(data.settings.ttsJson);
  const textFilter = parseTextFilterString(data.settings.textFilterJson);
  const libraryPrefs = parseLibraryPrefsString(data.settings.libraryJson);
  const settingsPatch: Partial<AppSettings> = {};
  if (reader) settingsPatch.reader = reader;
  if (tts) settingsPatch.tts = tts;
  if (textFilter) settingsPatch.textFilter = textFilter;
  if (Object.keys(settingsPatch).length > 0) settingsPatch.syncDirty = true;
  const settingsUpdated = Object.keys(settingsPatch).length > 0;

  return {
    summary: {
      booksAdded,
      booksUpdated,
      readingPositions,
      listeningPositions,
      highlights: highlightCount,
      notes: noteCount,
      bookmarks: bookmarkCount,
      collections: collectionCount,
      collectionMemberships: membershipCount,
      queueEntries: newQueue.length,
      reviewCards: reviewCardCount,
      reviewEvents: reviewEventCount,
      settingsUpdated,
    },
    settings: settingsUpdated ? settingsPatch : null,
    libraryPrefs,
  };
}
