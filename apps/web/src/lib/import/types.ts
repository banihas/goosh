import type {
  Document,
  DocumentFormat,
  Figure,
  ImportErrorInfo,
  ImportProgress,
  ImportSummary,
  StoredChapter,
} from '../../types';

export interface RecognizedImage {
  text: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface ImportOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ImportProgress) => void;
  now?: number;
  /** Base URL used to resolve relative links/images (URL clips). */
  baseUrl?: string;
  /** Injected fetch for tests; defaults to global fetch when available. */
  fetchImpl?: typeof fetch;
  /** Injected OCR recognizer for image imports. */
  recognizeImage?: (file: File) => Promise<string>;
}

export interface ParsedImport {
  document: Document;
  chapters: StoredChapter[];
  figures: Figure[];
  /** Original bytes to keep for re-parse/backup, when applicable. */
  originalBytes: ArrayBuffer | null;
  summary: ImportSummary;
}

export interface ImportEntryResult {
  documentId: string | null;
  format: DocumentFormat | null;
  cancelled: boolean;
  error: ImportErrorInfo | null;
  summary: ImportSummary | null;
}

export interface PasteImportInput {
  text: string;
  html?: string;
  title?: string;
}

export interface ImportRunOptions {
  sample?: boolean;
  recognizeImage?: (file: File) => Promise<string>;
  fetchImpl?: typeof fetch;
}
