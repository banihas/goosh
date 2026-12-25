/**
 * Desktop platform adapter.
 *
 * In a Tauri build this routes native capabilities (file pickers, drag-drop,
 * save dialogs, OS keychain, native speech) through the Rust backend. In a
 * regular browser or the PWA it stays out of the way: `isTauriRuntime()` is
 * false and callers keep their existing web behavior.
 */
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import type { KnowledgeState, TtsVoice } from '../types';
import type {
  SearchFilters,
  SearchIndexStatus,
  SearchResponse,
} from './search/types';
import {
  exportStaticSiteFiles as tauriExportStaticSiteFiles,
  kbClearState as tauriKbClearState,
  kbLoadState as tauriKbLoadState,
  kbReplaceState as tauriKbReplaceState,
  retrievalApplyDocument as tauriRetrievalApplyDocument,
  retrievalClearIndex as tauriRetrievalClearIndex,
  retrievalLoadIndex as tauriRetrievalLoadIndex,
  retrievalRemoveDocument as tauriRetrievalRemoveDocument,
  retrievalReplaceIndex as tauriRetrievalReplaceIndex,
  searchIndexDocument as tauriSearchIndexDocument,
  searchIndexStatus as tauriSearchIndexStatus,
  searchLibrary as tauriSearchLibrary,
  searchRebuildIndex as tauriSearchRebuildIndex,
  searchRemoveDocument as tauriSearchRemoveDocument,
  type StaticSiteFilePayload,
} from './storageTauri';
import type { RetrievalChunk, RetrievalMeta } from './retrieval/types';
import type { RetrievalWireIndex, RetrievalWireVector } from './retrieval/storage';

export async function searchLibraryNative(
  query: string,
  filters?: SearchFilters,
  limit?: number,
): Promise<SearchResponse> {
  if (!isTauriRuntime()) {
    throw new Error('Native search is only available in the desktop app.');
  }
  return tauriSearchLibrary(query, filters, limit);
}

export async function searchIndexStatusNative(): Promise<SearchIndexStatus | null> {
  if (!isTauriRuntime()) return null;
  return tauriSearchIndexStatus();
}

export async function searchIndexDocumentNative(documentId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriSearchIndexDocument(documentId);
}

export async function searchRemoveDocumentNative(documentId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriSearchRemoveDocument(documentId);
}

export async function searchRebuildIndexNative(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriSearchRebuildIndex();
}

export async function knowledgeLoadStateNative(): Promise<KnowledgeState | null> {
  if (!isTauriRuntime()) return null;
  return tauriKbLoadState();
}

export async function knowledgeReplaceStateNative(
  state: KnowledgeState,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriKbReplaceState(state);
}

export async function knowledgeClearStateNative(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriKbClearState();
}

export async function retrievalLoadIndexNative(): Promise<{
  meta: RetrievalMeta | null;
  chunks: RetrievalChunk[];
  vectors: RetrievalWireVector[];
} | null> {
  if (!isTauriRuntime()) return null;
  return tauriRetrievalLoadIndex();
}

export async function retrievalReplaceIndexNative(
  index: RetrievalWireIndex,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriRetrievalReplaceIndex(index);
}

export async function retrievalApplyDocumentNative(
  documentId: string,
  update: {
    chunks?: RetrievalChunk[];
    upsertVectors?: RetrievalWireVector[];
    deleteVectorIds?: string[];
    meta: RetrievalMeta;
  },
): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriRetrievalApplyDocument(documentId, update);
}

export async function retrievalRemoveDocumentNative(
  documentId: string,
  meta: RetrievalMeta,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriRetrievalRemoveDocument(documentId, meta);
}

export async function retrievalClearIndexNative(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriRetrievalClearIndex();
}

export type SaveTextOutcome = 'saved' | 'cancelled' | 'unsupported';

export type StaticSiteFolderOutcome =
  | {
      status: 'saved';
      directory: string;
      fileCount: number;
      totalBytes: number;
      files: string[];
    }
  | { status: 'cancelled' }
  | { status: 'unsupported' };

/**
 * Desktop-only: asks for an output folder and writes the static site's file
 * map there through the guarded Rust command. Web returns `unsupported`.
 */
export async function exportStaticSiteToFolderNative(
  files: StaticSiteFilePayload[],
): Promise<StaticSiteFolderOutcome> {
  if (!isTauriRuntime()) return { status: 'unsupported' };
  const result = await tauriExportStaticSiteFiles(files);
  if (!result) return { status: 'cancelled' };
  return {
    status: 'saved',
    directory: result.directory,
    fileCount: result.fileCount,
    totalBytes: result.totalBytes,
    files: result.files,
  };
}

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  if ('__TAURI_INTERNALS__' in window) return true;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'isTauri');
  return Boolean(descriptor?.value);
}

/* ---------- File reading, pickers & drag-drop ---------- */

const sourcePaths = new WeakMap<File, string>();

/** Original filesystem path for files imported from a native picker or drop. */
export function sourcePathForFile(file: File): string | undefined {
  return sourcePaths.get(file);
}

async function invokeBytes(cmd: string, args?: Record<string, unknown>): Promise<ArrayBuffer> {
  const result = await invoke<ArrayBuffer | ArrayBufferView | number[]>(cmd, args);
  if (result instanceof ArrayBuffer) return result;
  const view = ArrayBuffer.isView(result)
    ? new Uint8Array(result.buffer, result.byteOffset, result.byteLength)
    : new Uint8Array(result);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

export function mimeTypeForFileName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown';
  if (lower.endsWith('.txt') || lower.endsWith('.text') || lower.endsWith('.log')) {
    return 'text/plain';
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html';
  if (lower.endsWith('.xhtml')) return 'application/xhtml+xml';
  if (lower.endsWith('.epub')) return 'application/epub+zip';
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'application/octet-stream';
}

const IMPORTABLE_EXTENSION = /\.(pdf|md|markdown|txt|text|log|html?|xhtml|epub|docx|png|jpe?g|webp|gif)$/i;

export async function fileFromPath(path: string, mimeType?: string): Promise<File> {
  const [bytes, name] = await Promise.all([
    invokeBytes('fs_read_file', { path }),
    invoke<string>('fs_file_name', { path }),
  ]);
  const file = new File([bytes], name, { type: mimeType ?? mimeTypeForFileName(name) });
  sourcePaths.set(file, path);
  return file;
}

export async function pickPdfFiles(): Promise<File[]> {
  if (!isTauriRuntime()) return [];
  const path = await invoke<string | null>('dialog_pick_pdf');
  if (!path) return [];
  return [await fileFromPath(path, 'application/pdf')];
}

/** Native multi-file picker covering every importable document format. */
export async function pickImportFiles(): Promise<File[]> {
  if (!isTauriRuntime()) return [];
  const paths = await invoke<string[]>('dialog_pick_import_files');
  if (!paths || paths.length === 0) return [];
  const files = await Promise.all(
    paths.map((path) => fileFromPath(path).catch(() => null)),
  );
  return files.filter((file): file is File => file !== null);
}

/** Stores original bytes for an imported (non-PDF) document on desktop. */
export async function storeImportedBytes(
  documentId: string,
  bytes: ArrayBuffer,
  fileName: string,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('pdf_store_bytes', {
    documentId,
    fileName,
    bytesBase64: arrayBufferToBase64(bytes),
  });
}

export interface FetchedUrlResponse {
  finalUrl: string;
  contentType: string;
  bytes: ArrayBuffer;
}

/** Desktop-only user-initiated page fetch for URL clipping. */
export async function fetchUrlForClip(url: string): Promise<FetchedUrlResponse> {
  if (!isTauriRuntime()) {
    throw new Error('URL clipping is only available in the desktop app.');
  }
  const response = await invoke<{
    finalUrl: string;
    contentType: string;
    bodyBase64: string;
  }>('fetch_url', { url });
  return {
    finalUrl: response.finalUrl,
    contentType: response.contentType,
    bytes: base64ToArrayBuffer(response.bodyBase64),
  };
}

export async function pickBackupFile(): Promise<File | null> {
  if (!isTauriRuntime()) return null;
  const path = await invoke<string | null>('dialog_pick_backup');
  if (!path) return null;
  const [text, name] = await Promise.all([
    invoke<string>('fs_read_text_file', { path }),
    invoke<string>('fs_file_name', { path }),
  ]);
  return new File([text], name, { type: 'application/json' });
}

function kindForMime(mimeType: string): string {
  const mime = mimeType.toLowerCase();
  if (mime.includes('markdown')) return 'markdown';
  if (mime.includes('html')) return 'html';
  if (mime.includes('json')) return 'json';
  return 'text';
}

/** Native save dialog + write. Returns `unsupported` outside Tauri so the
 * caller can fall back to the anchor-download path. */
export async function saveTextFileNative(
  fileName: string,
  content: string,
  mimeType: string,
): Promise<SaveTextOutcome> {
  if (!isTauriRuntime()) return 'unsupported';
  const path = await invoke<string | null>('dialog_save_file', {
    kind: kindForMime(mimeType),
    defaultName: fileName,
  });
  if (!path) return 'cancelled';
  await invoke('fs_write_text_file', { path, content });
  return 'saved';
}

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
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Stores imported PDF bytes in the desktop app data PDF store. Files that
 * came from a native picker/drop are copied by path; bundled or blob-backed
 * files (the sample PDF) are sent as base64 bytes.
 */
export async function storeImportedPdf(documentId: string, file: File): Promise<void> {
  if (!isTauriRuntime()) return;
  const path = sourcePaths.get(file);
  if (path) {
    await invoke('pdf_store_from_path', { documentId, sourcePath: path });
    return;
  }
  const bytes = await file.arrayBuffer();
  await invoke('pdf_store_bytes', {
    documentId,
    fileName: file.name,
    bytesBase64: arrayBufferToBase64(bytes),
  });
}

/** Loads the original PDF bytes from the desktop app data PDF store. */
export async function loadStoredPdf(documentId: string): Promise<ArrayBuffer> {
  return invokeBytes('pdf_load', { documentId });
}

type DropListener = (files: File[]) => void;
const dropListeners = new Set<DropListener>();
let dropListenerReady: Promise<void> | null = null;
let pendingDroppedFiles: File[] | null = null;

export function stashPendingPdfDrop(files: File[]): void {
  pendingDroppedFiles = files;
}

export function consumePendingPdfDrop(): File[] | null {
  const files = pendingDroppedFiles;
  pendingDroppedFiles = null;
  return files;
}

export function onNativePdfDrop(listener: DropListener): () => void {
  dropListeners.add(listener);
  if (pendingDroppedFiles) {
    const files = pendingDroppedFiles;
    pendingDroppedFiles = null;
    queueMicrotask(() => listener(files));
  }
  if (isTauriRuntime() && !dropListenerReady) {
    dropListenerReady = import('@tauri-apps/api/webview')
      .then(async ({ getCurrentWebview }) => {
        await getCurrentWebview().onDragDropEvent((event) => {
          if (event.payload.type !== 'drop') return;
          const paths = event.payload.paths.filter((path) =>
            IMPORTABLE_EXTENSION.test(path),
          );
          if (paths.length === 0) return;
          void Promise.all(
            paths.map((path) => fileFromPath(path).catch(() => null)),
          ).then((files) => {
            const ready = files.filter((file): file is File => file !== null);
            if (ready.length === 0) return;
            if (dropListeners.size === 0) {
              pendingDroppedFiles = ready;
              return;
            }
            for (const active of dropListeners) active(ready);
          });
        });
      })
      .catch(() => {
        dropListenerReady = null;
      });
  }
  return () => {
    dropListeners.delete(listener);
  };
}

/* ---------- OS keychain ---------- */

export async function keychainGet(account: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>('keychain_get', { account });
}

export async function keychainSet(account: string, secret: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('keychain_set', { account, secret });
}

export async function keychainDelete(account: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('keychain_delete', { account });
}

/* ---------- Native text-to-speech ---------- */

export async function nativeListVoices(): Promise<TtsVoice[]> {
  const voices = await invoke<Array<{ id: string; name: string }>>('tts_list_voices');
  return voices.map((voice) => ({ id: voice.id, name: voice.name }));
}

export interface NativeSpeechCallbacks {
  onStart: () => void;
  onBoundary: (charIndex: number) => void;
  onEnd: () => void;
  onError: (message: string) => void;
}

export interface NativeSpeechHandle {
  cancel: () => void;
}

export interface NativeSpeechOptions {
  voiceId: string;
  rate: number;
  pitch: number;
}

interface TtsClipInfo {
  cacheKey: string;
  path: string;
  mimeType: string;
  format: string;
  cached: boolean;
}

/**
 * Synthesizes a speech clip through the Rust backend (`say` on macOS, SAPI on
 * Windows), plays it with an audio element over the Tauri asset protocol and
 * reports approximate word progress via time-proportional boundary callbacks.
 */
export async function nativeSpeakText(
  text: string,
  options: NativeSpeechOptions,
  callbacks: NativeSpeechCallbacks,
): Promise<NativeSpeechHandle> {
  const clip = await invoke<TtsClipInfo>('tts_synthesize', {
    request: {
      text,
      voiceId: options.voiceId || null,
      rate: options.rate,
      pitch: options.pitch,
    },
  });
  const audio = new Audio(convertFileSrc(clip.path));
  let cancelled = false;
  let boundaryTimer: number | null = null;
  let lastChar = -1;

  const stopTimer = () => {
    if (boundaryTimer !== null) {
      window.clearInterval(boundaryTimer);
      boundaryTimer = null;
    }
  };
  const cleanup = () => {
    stopTimer();
    audio.onplaying = null;
    audio.onended = null;
    audio.onerror = null;
    try {
      audio.pause();
    } catch {
      // Ignore.
    }
  };
  const startBoundaryTimer = () => {
    stopTimer();
    const totalChars = text.length;
    if (totalChars === 0) return;
    boundaryTimer = window.setInterval(() => {
      if (cancelled) return;
      const duration = Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : Math.max(0.6, (totalChars / 14) / Math.max(0.5, options.rate));
      const ratio = Math.min(1, Math.max(0, audio.currentTime / duration));
      const charIndex = Math.min(totalChars, Math.floor(ratio * totalChars));
      if (charIndex !== lastChar) {
        lastChar = charIndex;
        callbacks.onBoundary(charIndex);
      }
    }, 120);
  };

  audio.onplaying = () => {
    if (cancelled) return;
    callbacks.onStart();
    startBoundaryTimer();
  };
  audio.onended = () => {
    if (cancelled) return;
    cleanup();
    callbacks.onEnd();
  };
  audio.onerror = () => {
    if (cancelled) return;
    cleanup();
    callbacks.onError('Native speech playback failed.');
  };

  try {
    await audio.play();
  } catch {
    if (!cancelled) {
      cleanup();
      callbacks.onError('Native speech playback could not start.');
    }
  }

  return {
    cancel: () => {
      cancelled = true;
      cleanup();
    },
  };
}

/* ---------- App paths / diagnostics ---------- */

export async function appDataPaths(): Promise<Record<string, string> | null> {
  if (!isTauriRuntime()) return null;
  return invoke<Record<string, string>>('app_data_paths');
}

/* ---------- Obsidian vault folder interop (desktop) ---------- */

export interface VaultFolderEntry {
  path: string;
  size: number;
}

export interface VaultFolderListing {
  files: VaultFolderEntry[];
  skipped: Array<{ path: string; reason: string }>;
}

export interface VaultExportFilePayload {
  path: string;
  encoding: 'utf8' | 'base64';
  data: string;
}

export interface VaultFolderWriteOutcome {
  status: 'saved';
  directory: string;
  folderName: string;
  fileCount: number;
  totalBytes: number;
  files: string[];
}

export async function pickVaultFolderNative(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>('dialog_pick_vault_folder');
}

export async function listVaultFilesNative(root: string): Promise<VaultFolderListing> {
  if (!isTauriRuntime()) {
    throw new Error('Vault folder reading is only available in the desktop app.');
  }
  return invoke<VaultFolderListing>('vault_list_files', { root });
}

export async function readVaultFileNative(
  root: string,
  path: string,
): Promise<Uint8Array> {
  if (!isTauriRuntime()) {
    throw new Error('Vault folder reading is only available in the desktop app.');
  }
  const buffer = await invokeBytes('vault_read_file', { root, path });
  return new Uint8Array(buffer);
}

export async function exportVaultToFolderNative(
  files: VaultExportFilePayload[],
): Promise<VaultFolderWriteOutcome | { status: 'cancelled' } | { status: 'unsupported' }> {
  if (!isTauriRuntime()) return { status: 'unsupported' };
  const result = await invoke<{
    directory: string;
    folderName: string;
    fileCount: number;
    totalBytes: number;
    files: string[];
  } | null>('export_vault_folder', { filesInput: files });
  if (!result) return { status: 'cancelled' };
  return { status: 'saved', ...result };
}

/* ---------- Desktop quick capture bridge ---------- */

export interface QuickCaptureNativeStatus {
  accelerator: string;
  defaultAccelerator: string;
  registered: boolean;
  error: string | null;
  platform: string;
  available: boolean;
}

export async function quickCaptureStatusNative(): Promise<QuickCaptureNativeStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<QuickCaptureNativeStatus>('quick_capture_status');
}

export async function quickCaptureSetShortcutNative(
  accelerator: string,
): Promise<QuickCaptureNativeStatus> {
  if (!isTauriRuntime()) {
    throw new Error('Global shortcuts are only available in the desktop app.');
  }
  return invoke<QuickCaptureNativeStatus>('quick_capture_set_shortcut', { accelerator });
}

export async function quickCaptureResetShortcutNative(): Promise<QuickCaptureNativeStatus> {
  if (!isTauriRuntime()) {
    throw new Error('Global shortcuts are only available in the desktop app.');
  }
  return invoke<QuickCaptureNativeStatus>('quick_capture_reset_shortcut');
}

export async function quickCaptureShowNative(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('quick_capture_show');
}

export async function quickCaptureHideNative(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('quick_capture_hide');
}

export function emitQuickCaptureSaved(documentId: string): void {
  if (!isTauriRuntime()) return;
  void emit('quick-capture:saved', { documentId }).catch(() => undefined);
}

export function onQuickCaptureSaved(
  listener: (documentId: string) => void,
): () => void {
  if (!isTauriRuntime()) return () => undefined;
  let disposed = false;
  let unlisten: (() => void) | null = null;
  void listen<{ documentId?: string }>('quick-capture:saved', (event) => {
    const id = event.payload?.documentId;
    if (typeof id === 'string' && id) listener(id);
  })
    .then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    })
    .catch(() => undefined);
  return () => {
    disposed = true;
    unlisten?.();
  };
}
