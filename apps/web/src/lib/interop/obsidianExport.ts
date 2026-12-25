/**
 * Obsidian-compatible vault export.
 *
 * Builds a portable Markdown tree from explicitly selected personal notes:
 * frontmatter (title, aliases, tags, dates, author/language/description),
 * original folder/source paths where stored, Phase 4 wikilinks/tags unchanged,
 * and only attachments referenced by selected notes. Highlights, annotations,
 * positions, study data, settings, keys, shared/workspace/room data and
 * non-selected notes are never read.
 */

import JSZip from 'jszip';
import type { Document } from '../../types';
import { sha256Hex } from '../hash';
import { normalizeKnowledgeKey } from '../knowledge/normalize';
import { computeMaskedMarkdown } from '../knowledge/tags';
import { bytesToBase64, decodeDataUrl } from '../publish/assets';
import { downloadBytes } from '../publish/zip';
import { serializeVaultFrontmatter } from './frontmatter';
import { parseMarkdownImageAt } from './obsidianImport';
import {
  baseName,
  foldVaultPathKey,
  imageExtensionForMime,
  isMarkdownPath,
  isSafeVaultExportPath,
  isSupportedImagePath,
  markdownLinkTargetForPath,
  normalizeVaultImportPath,
  relativeVaultPath,
  reserveVaultPath,
  sanitizeVaultExportPath,
  sanitizeVaultNoteFileName,
} from './vaultPaths';

export const DEFAULT_VAULT_ZIP_NAME = 'goosh-vault.zip';
export const DEFAULT_VAULT_FOLDER_NAME = 'Goosh Vault';
export const MAX_VAULT_EXPORT_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_VAULT_EXPORT_ATTACHMENT_TOTAL_BYTES = 200 * 1024 * 1024;
export const MAX_VAULT_EXPORT_ATTACHMENTS = 500;

export type ObsidianExportWarningCode =
  | 'unsupported-format'
  | 'missing-document'
  | 'duplicate-selection'
  | 'empty-note'
  | 'invalid-image'
  | 'image-too-large'
  | 'image-limit'
  | 'image-invalid-path'
  | 'path-sanitized';

export interface ObsidianExportWarning {
  code: ObsidianExportWarningCode;
  message: string;
  itemTitle?: string;
  path?: string;
}

export interface ObsidianVaultFileSummary {
  path: string;
  kind: 'note' | 'attachment';
  bytes: number;
}

export interface ObsidianExportSkip {
  title: string;
  format: string;
  reason: string;
}

export interface ObsidianVaultSummary {
  noteCount: number;
  attachmentCount: number;
  skippedCount: number;
  fileCount: number;
  totalBytes: number;
  files: ObsidianVaultFileSummary[];
  skipped: ObsidianExportSkip[];
  warnings: ObsidianExportWarning[];
}

export interface ObsidianVault {
  files: Map<string, Uint8Array>;
  summary: ObsidianVaultSummary;
}

export interface BuildObsidianVaultInput {
  selectedDocumentIds: string[];
  documents: Document[];
  signal?: AbortSignal;
  onProgress?: (current: number, total: number, title: string) => void;
}

function throwIfExportCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Vault export cancelled', 'AbortError');
  }
}

export class ObsidianVaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ObsidianVaultError';
  }
}

const ZIP_DATE = new Date(Date.UTC(2000, 0, 1, 0, 0, 0));

function uniqueValues(values: string[] | undefined, stripHash = false): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values ?? []) {
    const value = (stripHash ? raw.trim().replace(/^#+/, '') : raw.trim());
    if (!value) continue;
    const key = normalizeKnowledgeKey(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

function desiredNotePath(document: Document): string {
  const fileName = (document.fileName ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const hasFolder = fileName.includes('/');
  const preserveSourceName =
    Boolean(fileName) &&
    (hasFolder || (Boolean(document.contentHash) && isMarkdownPath(fileName)));
  if (preserveSourceName) {
    const sanitized = sanitizeVaultExportPath(
      fileName,
      sanitizeVaultNoteFileName(document.title || 'Untitled'),
    );
    return isMarkdownPath(sanitized) ? sanitized : `${sanitized}.md`;
  }
  return sanitizeVaultExportPath(
    sanitizeVaultNoteFileName(document.title || 'Untitled'),
    'Untitled.md',
  );
}

interface ExportedNote {
  document: Document;
  path: string;
  content: string;
}

function dataImageReplacement(input: {
  url: string;
  title?: string;
}): { ok: true; bytes: Uint8Array; mime: string; preferredPath: string | null } | { ok: false; message: string } {
  const decoded = decodeDataUrl(input.url);
  if (!decoded) return { ok: false, message: 'Embedded image is not a valid base64 data URL.' };
  const extension = imageExtensionForMime(decoded.mimeType);
  if (!extension || decoded.bytes.byteLength === 0) {
    return { ok: false, message: 'Embedded image type is not a supported raster image.' };
  }
  if (decoded.bytes.byteLength > MAX_VAULT_EXPORT_ATTACHMENT_BYTES) {
    return { ok: false, message: 'Embedded image is larger than the 10 MB export limit.' };
  }
  let preferredPath: string | null = null;
  if (input.title) {
    const normalized = normalizeVaultImportPath(input.title);
    if (
      normalized &&
      isSupportedImagePath(normalized) &&
      !normalized.split('/').some((segment) => segment.startsWith('.'))
    ) {
      // Keep the original attachment folder/name when its extension matches.
      const titleExt = normalized.split('.').pop()?.toLowerCase() ?? '';
      const mimeExt = extension === 'jpg' ? 'jpeg' : extension;
      const matches =
        titleExt === mimeExt ||
        (mimeExt === 'jpeg' && titleExt === 'jpg') ||
        titleExt === extension;
      if (matches) preferredPath = sanitizeVaultExportPath(normalized);
    }
  }
  return { ok: true, bytes: decoded.bytes, mime: decoded.mimeType, preferredPath };
}

interface ExportAttachmentState {
  bytesByKey: Map<string, { path: string; bytes: Uint8Array }>;
  totalBytes: number;
  usedPaths: Set<string>;
  warnings: ObsidianExportWarning[];
}

async function rewriteExportNoteAttachments(input: {
  notePath: string;
  content: string;
  document: Document;
  state: ExportAttachmentState;
}): Promise<string> {
  const { notePath, content, document, state } = input;
  if (!content.includes('![')) return content;
  const masked = computeMaskedMarkdown(content, { maskUrls: false });
  const replacements: Array<{ start: number; end: number; replacement: string }> = [];
  let index = 0;
  while (index < masked.length) {
    const open = masked.indexOf('![', index);
    if (open < 0) break;
    if (masked[open + 2] === '[') {
      index = open + 2;
      continue;
    }
    const token = parseMarkdownImageAt(content, open);
    if (!token) {
      index = open + 2;
      continue;
    }
    index = token.end;
    if (!/^data:image\//i.test(token.url.trim())) continue;
    const result = dataImageReplacement({
      url: token.url,
      title: token.title,
    });
    if (!result.ok) {
      state.warnings.push({
        code: 'invalid-image',
        message: result.message,
        itemTitle: document.title,
        path: notePath,
      });
      continue;
    }
    let desiredPath = result.preferredPath;
    if (!desiredPath) {
      const digest = await sha256Hex(
        result.bytes.buffer.slice(
          result.bytes.byteOffset,
          result.bytes.byteOffset + result.bytes.byteLength,
        ) as ArrayBuffer,
      );
      const ext = imageExtensionForMime(result.mime) ?? 'png';
      desiredPath = `attachments/${digest.slice(0, 16)}.${ext}`;
    }
    const existing = state.bytesByKey.get(foldVaultPathKey(desiredPath));
    let attachmentPath: string;
    if (existing) {
      if (existing.bytes.length === result.bytes.length && existing.bytes.every((byte, i) => byte === result.bytes[i])) {
        attachmentPath = existing.path;
      } else {
        attachmentPath = reserveVaultPath(desiredPath, state.usedPaths);
        state.bytesByKey.set(foldVaultPathKey(attachmentPath), {
          path: attachmentPath,
          bytes: result.bytes,
        });
        state.totalBytes += result.bytes.byteLength;
      }
    } else {
      if (state.bytesByKey.size >= MAX_VAULT_EXPORT_ATTACHMENTS) {
        state.warnings.push({
          code: 'image-limit',
          message: `Skipped an image beyond the ${MAX_VAULT_EXPORT_ATTACHMENTS}-attachment export limit.`,
          itemTitle: document.title,
          path: notePath,
        });
        continue;
      }
      if (state.totalBytes + result.bytes.byteLength > MAX_VAULT_EXPORT_ATTACHMENT_TOTAL_BYTES) {
        state.warnings.push({
          code: 'image-limit',
          message: 'Skipped an image that would exceed the 200 MB attachment export limit.',
          itemTitle: document.title,
          path: notePath,
        });
        continue;
      }
      attachmentPath = reserveVaultPath(desiredPath, state.usedPaths);
      state.bytesByKey.set(foldVaultPathKey(attachmentPath), {
        path: attachmentPath,
        bytes: result.bytes,
      });
      state.totalBytes += result.bytes.byteLength;
    }
    const relative = relativeVaultPath(notePath, attachmentPath);
    const alt = token.alt.trim() || baseName(attachmentPath);
    replacements.push({
      start: open,
      end: token.end,
      replacement: `![${alt}](${markdownLinkTargetForPath(relative)})`,
    });
  }
  let rewritten = content;
  for (const item of replacements.sort((a, b) => b.start - a.start)) {
    rewritten = rewritten.slice(0, item.start) + item.replacement + rewritten.slice(item.end);
  }
  return rewritten;
}

/**
 * Builds the deterministic vault file map for the explicitly selected
 * personal notes. Only Markdown notes are emitted; other selected personal
 * formats are reported in `summary.skipped` and `warnings`.
 */
export async function buildObsidianVault(
  input: BuildObsidianVaultInput,
): Promise<ObsidianVault> {
  const warnings: ObsidianExportWarning[] = [];
  const skipped: ObsidianExportSkip[] = [];
  const byId = new Map<string, Document>();
  for (const document of input.documents) {
    if ((document.deletedAt ?? null) !== null) continue;
    if (!byId.has(document.id)) byId.set(document.id, document);
  }
  const seenSelection = new Set<string>();
  const selected: Document[] = [];
  for (const id of input.selectedDocumentIds) {
    if (!id || seenSelection.has(id)) {
      if (id && seenSelection.has(id)) {
        warnings.push({
          code: 'duplicate-selection',
          message: 'Ignored a duplicate selected note identifier.',
        });
      }
      continue;
    }
    seenSelection.add(id);
    const document = byId.get(id);
    if (!document) {
      warnings.push({
        code: 'missing-document',
        message: 'Skipped a selected item that is no longer in the personal library.',
      });
      continue;
    }
    if (document.format !== 'markdown') {
      skipped.push({
        title: document.title || 'Untitled',
        format: document.format,
        reason: `Only Markdown notes export to an Obsidian vault; ${document.format.toUpperCase()} stays local.`,
      });
      warnings.push({
        code: 'unsupported-format',
        message: `Skipped “${document.title || 'Untitled'}” (${document.format.toUpperCase()}): only Markdown notes are exported to an Obsidian vault.`,
        itemTitle: document.title,
      });
      continue;
    }
    selected.push(document);
  }
  if (selected.length === 0) {
    throw new ObsidianVaultError(
      'Select at least one personal Markdown note to export. PDFs, EPUBs, images and other binary formats are not exported.');
  }

  const withDesired = selected
    .map((document) => ({ document, desired: desiredNotePath(document) }))
    .sort(
      (a, b) =>
        a.desired.localeCompare(b.desired) ||
        (a.document.title || '').localeCompare(b.document.title || '') ||
        a.document.id.localeCompare(b.document.id),
    );
  const usedPaths = new Set<string>();
  const notes: ExportedNote[] = [];
  for (const item of withDesired) {
    const original = item.desired;
    const path = reserveVaultPath(original, usedPaths);
    if (path !== original) {
      warnings.push({
        code: 'path-sanitized',
        message: `Export path “${original}” collided with another file; saved as “${path}”.`,
        itemTitle: item.document.title,
        path,
      });
    }
    if (!isSafeVaultExportPath(path)) {
      throw new ObsidianVaultError(`Refusing to export an unsafe vault path: ${path}`);
    }
    notes.push({
      document: item.document,
      path,
      content: item.document.content ?? '',
    });
  }

  const attachmentState: ExportAttachmentState = {
    bytesByKey: new Map(),
    totalBytes: 0,
    usedPaths,
    warnings,
  };
  const files = new Map<string, Uint8Array>();
  const fileKinds = new Map<string, 'note' | 'attachment'>();
  let noteIndex = 0;
  for (const note of notes) {
    const document = note.document;
    throwIfExportCancelled(input.signal);
    noteIndex += 1;
    input.onProgress?.(noteIndex, notes.length, document.title || 'Untitled');
    const rewritten = await rewriteExportNoteAttachments({
      notePath: note.path,
      content: note.content,
      document,
      state: attachmentState,
    });
    if (!note.content.trim()) {
      warnings.push({
        code: 'empty-note',
        message: `Exported “${document.title || 'Untitled'}” with an empty body.`,
        itemTitle: document.title,
        path: note.path,
      });
    }
    const frontmatter = serializeVaultFrontmatter({
      title: document.title || 'Untitled',
      aliases: uniqueValues(document.aliases),
      tags: uniqueValues(document.tags, true),
      created: document.createdAt,
      updated: document.updatedAt,
      author: document.author,
      language: document.language,
      description: document.description,
    });
    const markdown = `${frontmatter}\n${rewritten}`;
    files.set(note.path, new TextEncoder().encode(markdown));
    fileKinds.set(note.path, 'note');
  }
  for (const attachment of attachmentState.bytesByKey.values()) {
    if (!isSafeVaultExportPath(attachment.path)) {
      throw new ObsidianVaultError(`Refusing to export an unsafe attachment path: ${attachment.path}`);
    }
    files.set(attachment.path, attachment.bytes);
    fileKinds.set(attachment.path, 'attachment');
  }

  const sortedPaths = [...files.keys()].sort((a, b) => a.localeCompare(b));
  const sortedFiles = new Map<string, Uint8Array>();
  const fileSummaries: ObsidianVaultFileSummary[] = [];
  let totalBytes = 0;
  for (const path of sortedPaths) {
    const bytes = files.get(path);
    if (!bytes) continue;
    sortedFiles.set(path, bytes);
    totalBytes += bytes.byteLength;
    fileSummaries.push({
      path,
      kind: fileKinds.get(path) ?? 'note',
      bytes: bytes.byteLength,
    });
  }
  const noteCount = notes.length;
  const attachmentCount = attachmentState.bytesByKey.size;
  return {
    files: sortedFiles,
    summary: {
      noteCount,
      attachmentCount,
      skippedCount: skipped.length,
      fileCount: fileSummaries.length,
      totalBytes,
      files: fileSummaries,
      skipped,
      warnings,
    },
  };
}

/** Packs a built vault into a deterministic ZIP with fixed timestamps. */
export async function createObsidianVaultZip(vault: ObsidianVault): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, bytes] of vault.files) {
    if (!isSafeVaultExportPath(path)) {
      throw new ObsidianVaultError(`Refusing to package an unsafe vault path: ${path}`);
    }
    zip.file(path, bytes, {
      binary: true,
      date: ZIP_DATE,
      createFolders: false,
    });
  }
  return zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    platform: 'UNIX',
  });
}

/** Browser download helper; returns the ZIP file name. */
export async function downloadObsidianVaultZip(
  vault: ObsidianVault,
  fileName = DEFAULT_VAULT_ZIP_NAME,
): Promise<string> {
  const bytes = await createObsidianVaultZip(vault);
  downloadBytes(bytes, fileName, 'application/zip');
  return fileName;
}

export interface VaultFilePayload {
  path: string;
  encoding: 'utf8' | 'base64';
  data: string;
}

/** Converts a built vault into the guarded desktop folder writer payload. */
export function obsidianVaultToFilePayloads(vault: ObsidianVault): VaultFilePayload[] {
  const kinds = new Map(vault.summary.files.map((file) => [file.path, file.kind]));
  const payloads: VaultFilePayload[] = [];
  for (const [path, bytes] of vault.files) {
    if (!isSafeVaultExportPath(path)) {
      throw new ObsidianVaultError(`Refusing to export an unsafe vault path: ${path}`);
    }
    if (kinds.get(path) === 'note') {
      payloads.push({
        path,
        encoding: 'utf8',
        data: new TextDecoder().decode(bytes),
      });
    } else {
      payloads.push({
        path,
        encoding: 'base64',
        data: bytesToBase64(bytes),
      });
    }
  }
  return payloads;
}

