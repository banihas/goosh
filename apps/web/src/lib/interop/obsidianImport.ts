/**
 * Obsidian-compatible vault import.
 *
 * Pure preparation (reads a vault source, parses frontmatter, rewrites
 * attachment references to self-contained data URLs, detects conflicts) and an
 * explicit execution step that writes notes through the normal document store.
 * Nothing is written until the caller confirms a conflict policy, and each
 * note is saved atomically before moving to the next one.
 */

import type { Document, DocumentFormat, Figure, StoredChapter } from '../../types';
import {
  deleteDocumentCascade,
  getDocument,
  putDocumentDetails,
} from '../storage';
import { indexDocument } from '../search/api';
import { rebuildGraph } from '../knowledge';
import { updateRetrievalDocument } from '../retrieval/api';
import { normalizeKnowledgeKey } from '../knowledge/normalize';
import { computeMaskedMarkdown } from '../knowledge/tags';
import { newId, sha256Hex } from '../hash';
import { bytesToDataUrl } from '../import/blocks';
import {
  countNoteWords,
  createNoteDocument,
  deriveNoteChapters,
} from '../notes';
import { parseVaultFrontmatter, VaultFrontmatterError } from './frontmatter';
import type { VaultFileEntry, VaultSkippedFile, VaultSource } from './vaultSource';
import {
  allocateVaultPath,
  baseName,
  fileNameStem,
  foldVaultPathKey,
  hasIgnoredVaultSegment,
  imageMimeFromBytes,
  isMarkdownPath,
  isSupportedImagePath,
  normalizeVaultImportPath,
  resolveVaultLinkPath,
} from './vaultPaths';

export const MAX_VAULT_NOTE_BYTES = 5 * 1024 * 1024;
export const MAX_VAULT_TOTAL_NOTE_BYTES = 200 * 1024 * 1024;
export const MAX_VAULT_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_VAULT_ATTACHMENTS = 200;
export const MAX_VAULT_ATTACHMENT_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_VAULT_NOTES = 5000;

export type VaultConflictPolicy = 'skip' | 'copy' | 'overwrite';

export interface VaultImportIssue {
  path: string;
  message: string;
}

export interface VaultConflict {
  path: string;
  title: string;
  existingId: string;
  existingTitle: string;
  existingFormat: DocumentFormat | null;
  kind: 'personal' | 'shared';
  reason: string;
  canOverwrite: boolean;
}

export interface VaultPreparedNote {
  sourcePath: string;
  title: string;
  originalTitle: string;
  content: string;
  tags: string[];
  aliases: string[];
  author: string;
  language?: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  contentHash: string;
  attachmentPaths: string[];
  unknownFrontmatterKeys: string[];
  warnings: VaultImportIssue[];
  conflict: VaultConflict | null;
}

interface ExistingIndex {
  byTitle: Map<string, Document>;
  byPath: Map<string, Document>;
  byStem: Map<string, Document>;
  pathOwner: Map<string, string>;
  titleKeys: string[];
  pathKeys: string[];
  sharedKeys: string[];
}

export interface VaultImportPlan {
  notes: VaultPreparedNote[];
  conflicts: VaultConflict[];
  skipped: VaultSkippedFile[];
  errors: VaultImportIssue[];
  warnings: VaultImportIssue[];
  attachmentsFound: string[];
  notesFound: number;
  existing: ExistingIndex;
}

export interface VaultImportProgress {
  phase: 'writing' | 'indexing';
  current: number;
  total: number;
  title?: string;
}

export interface VaultImportRuntime {
  getDocument(id: string): Promise<Document | undefined>;
  putDocumentDetails(
    document: Document,
    chapters: StoredChapter[],
    figures: Figure[],
  ): Promise<void>;
  deleteDocumentCascade?(id: string): Promise<unknown>;
  indexDocument(id: string): Promise<void>;
  rebuildKnowledge(): Promise<void>;
  updateRetrieval?(id: string): Promise<void>;
}

export interface VaultImportSummary {
  cancelled: boolean;
  notesFound: number;
  notesImported: number;
  notesCreated: number;
  notesCopied: number;
  notesOverwritten: number;
  notesSkipped: number;
  conflictsFound: number;
  sharedConflicts: number;
  attachmentsImported: number;
  importedNoteIds: string[];
  skippedFiles: VaultSkippedFile[];
  errors: VaultImportIssue[];
  warnings: VaultImportIssue[];
}

export interface PrepareVaultOptions {
  now?: number;
  existingDocuments: Document[];
  sharedNoteTitles?: string[];
  signal?: AbortSignal;
}

export interface ExecuteVaultOptions {
  policy?: VaultConflictPolicy;
  signal?: AbortSignal;
  onProgress?: (progress: VaultImportProgress) => void;
  runtime?: VaultImportRuntime;
}

export class VaultImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultImportError';
  }
}

const defaultRuntime: VaultImportRuntime = {
  getDocument,
  putDocumentDetails,
  deleteDocumentCascade,
  indexDocument,
  rebuildKnowledge: async () => {
    await rebuildGraph();
  },
  updateRetrieval: async (id) => {
    await updateRetrievalDocument(id);
  },
};

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

function cleanTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function isAborted(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted);
}

function throwIfCanceled(signal?: AbortSignal): void {
  if (isAborted(signal)) {
    throw new DOMException('Vault import cancelled', 'AbortError');
  }
}

function yieldToUi(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

function buildExistingIndex(
  documents: Document[],
  sharedNoteTitles: string[],
): ExistingIndex {
  const byTitle = new Map<string, Document>();
  const byPath = new Map<string, Document>();
  const byStem = new Map<string, Document>();
  const pathOwner = new Map<string, string>();
  const titleKeys: string[] = [];
  const pathKeys: string[] = [];
  const sorted = [...documents]
    .filter((document) => (document.deletedAt ?? null) === null)
    .sort(
      (a, b) =>
        (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id.localeCompare(b.id),
    );
  for (const document of sorted) {
    const keys = new Set<string>();
    const titleKey = normalizeKnowledgeKey(document.title);
    if (titleKey) keys.add(titleKey);
    for (const alias of document.aliases ?? []) {
      const aliasKey = normalizeKnowledgeKey(alias);
      if (aliasKey) keys.add(aliasKey);
    }
    for (const key of keys) {
      if (!byTitle.has(key)) byTitle.set(key, document);
      titleKeys.push(key);
    }
    const fileName = (document.fileName ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!fileName) continue;
    const pathKey = foldVaultPathKey(fileName);
    if (!byPath.has(pathKey)) byPath.set(pathKey, document);
    if (!pathOwner.has(pathKey)) pathOwner.set(pathKey, document.id);
    pathKeys.push(pathKey);
    if (document.format === 'markdown' || isMarkdownPath(fileName)) {
      const stemKey = normalizeKnowledgeKey(fileNameStem(fileName));
      if (stemKey && !byStem.has(stemKey)) byStem.set(stemKey, document);
    }
  }
  const sharedKeys: string[] = [];
  for (const title of sharedNoteTitles) {
    const key = normalizeKnowledgeKey(title);
    if (key) sharedKeys.push(key);
  }
  return {
    byTitle,
    byPath,
    byStem,
    pathOwner,
    titleKeys: [...new Set(titleKeys)],
    pathKeys: [...new Set(pathKeys)],
    sharedKeys: [...new Set(sharedKeys)],
  };
}

function allocateUniqueTitle(title: string, usedKeys: Set<string>): string {
  const base = title.trim() || 'Untitled';
  if (!usedKeys.has(normalizeKnowledgeKey(base))) return base;
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${base} (${index})`;
    if (!usedKeys.has(normalizeKnowledgeKey(candidate))) return candidate;
  }
  return `${base} (${newId('c')})`;
}

interface AttachmentEntryIndex {
  entriesByPath: Map<string, VaultFileEntry>;
  entriesByFoldedPath: Map<string, VaultFileEntry>;
  entriesByBasename: Map<string, VaultFileEntry[]>;
}

function buildAttachmentIndex(entries: VaultFileEntry[]): AttachmentEntryIndex {
  const entriesByPath = new Map<string, VaultFileEntry>();
  const entriesByFoldedPath = new Map<string, VaultFileEntry>();
  const entriesByBasename = new Map<string, VaultFileEntry[]>();
  for (const entry of entries) {
    entriesByPath.set(entry.path, entry);
    const folded = foldVaultPathKey(entry.path);
    if (!entriesByFoldedPath.has(folded)) entriesByFoldedPath.set(folded, entry);
    if (!isMarkdownPath(entry.path)) {
      const baseKey = normalizeKnowledgeKey(baseName(entry.path));
      const list = entriesByBasename.get(baseKey);
      if (list) list.push(entry);
      else entriesByBasename.set(baseKey, [entry]);
    }
  }
  for (const list of entriesByBasename.values()) {
    list.sort((a, b) => a.path.localeCompare(b.path));
  }
  return { entriesByPath, entriesByFoldedPath, entriesByBasename };
}

function findAttachmentEntry(
  index: AttachmentEntryIndex,
  notePath: string,
  target: string,
): VaultFileEntry | null {
  const rootCandidate = normalizeVaultImportPath(target);
  if (rootCandidate) {
    const exact = index.entriesByPath.get(rootCandidate);
    if (exact) return exact;
    const folded = index.entriesByFoldedPath.get(foldVaultPathKey(rootCandidate));
    if (folded) return folded;
  }
  const relative = resolveVaultLinkPath(notePath, target);
  if (relative.ok) {
    const exact = index.entriesByPath.get(relative.path);
    if (exact) return exact;
    const folded = index.entriesByFoldedPath.get(foldVaultPathKey(relative.path));
    if (folded) return folded;
  }
  // A traversal/absolute target must never fall back to a same-basename file.
  if (rootCandidate === null && !relative.ok) return null;
  const baseKey = normalizeKnowledgeKey(baseName(target.replace(/\\/g, '/')));
  const list = index.entriesByBasename.get(baseKey);
  if (list && list.length > 0) return list[0];
  return null;
}

interface AttachmentContext {
  index: AttachmentEntryIndex;
  source: VaultSource;
  cache: Map<string, string>;
  failed: Map<string, string>;
  usedPaths: Set<string>;
  totalBytes: number;
}

type AttachmentResult = { ok: true; path: string; dataUrl: string } | { ok: false; message: string };

async function loadVaultAttachment(
  ctx: AttachmentContext,
  entry: VaultFileEntry,
): Promise<AttachmentResult> {
  const cached = ctx.cache.get(entry.path);
  if (cached) return { ok: true, path: entry.path, dataUrl: cached };
  const failed = ctx.failed.get(entry.path);
  if (failed) return { ok: false, message: failed };
  const fail = (message: string): AttachmentResult => {
    ctx.failed.set(entry.path, message);
    return { ok: false, message };
  };
  if (!isSupportedImagePath(entry.path)) {
    return fail(`Unsupported attachment format for “${entry.path}”; kept as a reference.`);
  }
  if (entry.size > MAX_VAULT_ATTACHMENT_BYTES) {
    return fail(`Attachment “${entry.path}” is larger than 5 MB and was not inlined.`);
  }
  if (ctx.usedPaths.size >= MAX_VAULT_ATTACHMENTS) {
    return fail(`Attachment limit reached (${MAX_VAULT_ATTACHMENTS}); “${entry.path}” was not inlined.`);
  }
  if (ctx.totalBytes + entry.size > MAX_VAULT_ATTACHMENT_TOTAL_BYTES) {
    return fail('Attachment total size limit reached; remaining attachments were not inlined.');
  }
  let bytes: Uint8Array;
  try {
    bytes = await ctx.source.read(entry.path);
  } catch (error) {
    return fail(`Could not read attachment “${entry.path}”: ${error instanceof Error ? error.message : 'read failed'}`);
  }
  if (bytes.byteLength > MAX_VAULT_ATTACHMENT_BYTES) {
    return fail(`Attachment “${entry.path}” is larger than 5 MB and was not inlined.`);
  }
  if (ctx.totalBytes + bytes.byteLength > MAX_VAULT_ATTACHMENT_TOTAL_BYTES) {
    return fail('Attachment total size limit reached; remaining attachments were not inlined.');
  }
  const mime = imageMimeFromBytes(bytes);
  if (!mime) {
    return fail(`Attachment “${entry.path}” is not a supported PNG, JPEG, GIF or WebP image.`);
  }
  ctx.usedPaths.add(entry.path);
  ctx.totalBytes += bytes.byteLength;
  const dataUrl = bytesToDataUrl(bytes, mime);
  ctx.cache.set(entry.path, dataUrl);
  return { ok: true, path: entry.path, dataUrl };
}

function escapeMarkdownAlt(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\]/g, '\\]').trim();
}

function escapeMarkdownTitle(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function imageMarkdown(alt: string, dataUrl: string, vaultPath: string): string {
  return `![${escapeMarkdownAlt(alt)}](${dataUrl} "${escapeMarkdownTitle(vaultPath)}")`;
}

interface MarkdownImageToken {
  alt: string;
  url: string;
  title?: string;
  end: number;
}

export function parseMarkdownImageAt(text: string, start: number): MarkdownImageToken | null {
  if (text[start] !== '!' || text[start + 1] !== '[' || text[start + 2] === '[') {
    return null;
  }
  let depth = 0;
  let close = -1;
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
      continue;
    }
    if (text[index] === '[') depth += 1;
    else if (text[index] === ']') {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close < 0 || text[close + 1] !== '(') return null;
  let index = close + 2;
  while (index < text.length && /\s/.test(text[index])) index += 1;
  let url = '';
  if (text[index] === '<') {
    const end = text.indexOf('>', index + 1);
    if (end < 0) return null;
    url = text.slice(index + 1, end);
    index = end + 1;
  } else {
    const begin = index;
    let parens = 0;
    while (index < text.length) {
      const ch = text[index];
      if (ch === '\\' && index + 1 < text.length) {
        index += 2;
        continue;
      }
      if (ch === '(') parens += 1;
      if (ch === ')') {
        if (parens === 0) break;
        parens -= 1;
      }
      if (/\s/.test(ch) && parens === 0) break;
      index += 1;
    }
    url = text.slice(begin, index);
  }
  while (index < text.length && /\s/.test(text[index])) index += 1;
  let title: string | undefined;
  if (text[index] === '"' || text[index] === "'") {
    const quote = text[index];
    let cursor = index + 1;
    let value = '';
    let closed = false;
    while (cursor < text.length) {
      const ch = text[cursor];
      if (ch === '\\' && cursor + 1 < text.length) {
        value += text[cursor + 1];
        cursor += 2;
        continue;
      }
      if (ch === quote) {
        closed = true;
        break;
      }
      value += ch;
      cursor += 1;
    }
    if (!closed) return null;
    title = value;
    index = cursor + 1;
    while (index < text.length && /\s/.test(text[index])) index += 1;
  }
  if (text[index] !== ')') return null;
  return {
    alt: text.slice(start + 2, close),
    url: url.trim(),
    ...(title !== undefined ? { title } : {}),
    end: index + 1,
  };
}

interface TextReplacement {
  start: number;
  end: number;
  replacement: string;
}

function applyReplacements(text: string, replacements: TextReplacement[]): string {
  const sorted = [...replacements].sort((a, b) => b.start - a.start);
  let result = text;
  for (const item of sorted) {
    result = result.slice(0, item.start) + item.replacement + result.slice(item.end);
  }
  return result;
}

const REMOTE_OR_DATA_URL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

export async function rewriteVaultNoteAttachments(input: {
  notePath: string;
  markdown: string;
  source: VaultSource;
  entries: VaultFileEntry[];
  attachmentPaths: Set<string>;
  cache: Map<string, string>;
  failed: Map<string, string>;
  usedPaths: Set<string>;
  totalBytes: { value: number };
}): Promise<{ content: string; attachmentPaths: string[]; warnings: VaultImportIssue[] }> {
  const { notePath, markdown, source, entries, attachmentPaths } = input;
  if (!markdown.includes('![')) {
    return { content: markdown, attachmentPaths: [], warnings: [] };
  }
  const ctx: AttachmentContext = {
    index: buildAttachmentIndex(entries),
    source,
    cache: input.cache,
    failed: input.failed,
    usedPaths: input.usedPaths,
    totalBytes: input.totalBytes.value,
  };
  const masked = computeMaskedMarkdown(markdown, { maskUrls: false });
  const replacements: TextReplacement[] = [];
  const warnings: VaultImportIssue[] = [];
  const noteAttachments = new Set<string>();
  const warn = (message: string) => {
    warnings.push({ path: notePath, message });
  };
  let index = 0;
  while (index < masked.length) {
    const open = masked.indexOf('![[', index);
    const imageOpen = masked.indexOf('![', index);
    if (open < 0 && imageOpen < 0) break;
    const isEmbed = open >= 0 && (imageOpen < 0 || open <= imageOpen);
    if (isEmbed) {
      const close = masked.indexOf(']]', open + 3);
      if (close < 0) break;
      const inner = markdown.slice(open + 3, close);
      index = close + 2;
      if (inner.includes('\n') || inner.includes('[[')) continue;
      const pipe = inner.indexOf('|');
      const rawTarget = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
      const label = pipe >= 0 ? inner.slice(pipe + 1).trim() : '';
      if (!rawTarget) continue;
      const target = rawTarget.replace(/^#/, '');
      if (!target) continue;
      if (isMarkdownPath(target) || (!isSupportedImagePath(target) && !/\.[A-Za-z0-9]+$/.test(target))) {
        replacements.push({
          start: open,
          end: close + 2,
          replacement: markdown.slice(open + 1, close + 2),
        });
        warn(`Note embed “${rawTarget}” was imported as a wikilink.`);
        continue;
      }
      if (!isSupportedImagePath(target)) {
        warn(`Unsupported attachment embed “${rawTarget}” was kept unchanged.`);
        continue;
      }
      const entry = findAttachmentEntry(ctx.index, notePath, target);
      if (!entry) {
        warn(`Missing attachment “${rawTarget}” was kept as a reference.`);
        continue;
      }
      const loaded = await loadVaultAttachment(ctx, entry);
      if (!loaded.ok) {
        warn(loaded.message);
        continue;
      }
      const altCandidate = label && !/^\d+(?:x\d+)?$/.test(label) ? label : baseName(entry.path);
      replacements.push({
        start: open,
        end: close + 2,
        replacement: imageMarkdown(altCandidate, loaded.dataUrl, entry.path),
      });
      noteAttachments.add(entry.path);
      attachmentPaths.add(entry.path);
      continue;
    }
    if (imageOpen < 0) break;
    const token = parseMarkdownImageAt(markdown, imageOpen);
    if (!token) {
      index = imageOpen + 2;
      continue;
    }
    index = token.end;
    const url = token.url.trim();
    if (!url || url.startsWith('#') || REMOTE_OR_DATA_URL.test(url)) {
      if (/^(?:https?:)?\/\//i.test(url)) {
        warn(`Remote image “${url.slice(0, 120)}” was kept without fetching.`);
      }
      continue;
    }
    const resolved = resolveVaultLinkPath(notePath, url);
    if (!resolved.ok) {
      warn(`Unsafe image path “${url.slice(0, 120)}” (${resolved.reason}) was kept unchanged.`);
      continue;
    }
    const entry = findAttachmentEntry(ctx.index, notePath, resolved.path);
    if (!entry) {
      warn(`Missing image “${resolved.path}” was kept as a reference.`);
      continue;
    }
    if (!isSupportedImagePath(entry.path)) {
      warn(`Unsupported attachment “${entry.path}” was kept as a link.`);
      continue;
    }
    const loaded = await loadVaultAttachment(ctx, entry);
    if (!loaded.ok) {
      warn(loaded.message);
      continue;
    }
    replacements.push({
      start: imageOpen,
      end: token.end,
      replacement: imageMarkdown(token.alt || baseName(entry.path), loaded.dataUrl, entry.path),
    });
    noteAttachments.add(entry.path);
    attachmentPaths.add(entry.path);
  }
  ctx.totalBytes = input.totalBytes.value;
  input.totalBytes.value = ctx.totalBytes;
  const content = applyReplacements(markdown, replacements);
  return {
    content,
    attachmentPaths: [...noteAttachments].sort(),
    warnings,
  };
}

/**
 * Reads and validates a vault without writing anything. Returns parsed notes,
 * conflicts with existing personal/shared notes, skipped files, and per-item
 * errors for malformed YAML, invalid UTF-8, or oversize notes.
 */
export async function prepareVaultImport(
  source: VaultSource,
  options: PrepareVaultOptions,
): Promise<VaultImportPlan> {
  const now = options.now ?? Date.now();
  const existing = buildExistingIndex(
    options.existingDocuments,
    options.sharedNoteTitles ?? [],
  );
  const skipped: VaultSkippedFile[] = [...source.skipped];
  const errors: VaultImportIssue[] = [];
  const warnings: VaultImportIssue[] = [];
  const notes: VaultPreparedNote[] = [];
  const attachmentsFound = new Set<string>();
  const attachmentCache = new Map<string, string>();
  const attachmentFailed = new Map<string, string>();
  const usedAttachmentPaths = new Set<string>();
  const totalAttachmentBytes = { value: 0 };
  const markdownEntries = source.entries
    .filter((entry) => isMarkdownPath(entry.path))
    .sort((a, b) => a.path.localeCompare(b.path));
  let totalNoteBytes = 0;
  let noteCount = 0;
  for (const entry of markdownEntries) {
    throwIfCanceled(options.signal);
    if (hasIgnoredVaultSegment(entry.path)) continue;
    if (entry.size > MAX_VAULT_NOTE_BYTES) {
      skipped.push({ path: entry.path, reason: 'Markdown file exceeds the 5 MB note limit' });
      continue;
    }
    if (noteCount >= MAX_VAULT_NOTES) {
      skipped.push({ path: entry.path, reason: `Exceeds the ${MAX_VAULT_NOTES}-note vault limit` });
      continue;
    }
    if (totalNoteBytes + entry.size > MAX_VAULT_TOTAL_NOTE_BYTES) {
      throw new VaultImportError(
        'This vault has more than 200 MB of Markdown notes; split it before importing.',
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = await source.read(entry.path);
    } catch (error) {
      errors.push({
        path: entry.path,
        message: `Could not read note: ${error instanceof Error ? error.message : 'read failed'}`,
      });
      continue;
    }
    if (bytes.byteLength > MAX_VAULT_NOTE_BYTES) {
      skipped.push({ path: entry.path, reason: 'Markdown file exceeds the 5 MB note limit' });
      continue;
    }
    totalNoteBytes += bytes.byteLength;
    noteCount += 1;
    let raw: string;
    try {
      raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      errors.push({ path: entry.path, message: 'Note is not valid UTF-8 text.' });
      continue;
    }
    let parsed;
    try {
      parsed = parseVaultFrontmatter(raw);
    } catch (error) {
      errors.push({
        path: entry.path,
        message:
          error instanceof VaultFrontmatterError
            ? error.message
            : 'Could not parse YAML frontmatter.',
      });
      continue;
    }
    const fallbackTitle = cleanTitle(fileNameStem(entry.path)) || 'Untitled';
    const originalTitle = cleanTitle(parsed.title ?? '') || fallbackTitle;
    const noteWarnings: VaultImportIssue[] = parsed.warnings.map((message) => ({
      path: entry.path,
      message,
    }));
    if (parsed.unknownKeys.length > 0) {
      noteWarnings.push({
        path: entry.path,
        message: `Dropped unsupported frontmatter field${parsed.unknownKeys.length === 1 ? '' : 's'}: ${parsed.unknownKeys.join(', ')}`,
      });
    }
    const rewritten = await rewriteVaultNoteAttachments({
      notePath: entry.path,
      markdown: parsed.body,
      source,
      entries: source.entries,
      attachmentPaths: attachmentsFound,
      cache: attachmentCache,
      failed: attachmentFailed,
      usedPaths: usedAttachmentPaths,
      totalBytes: totalAttachmentBytes,
    });
    noteWarnings.push(...rewritten.warnings);
    warnings.push(...noteWarnings);
    const content = rewritten.content;
    const createdAt = parsed.created ?? now;
    const updatedAt = parsed.updated ?? createdAt;
    notes.push({
      sourcePath: entry.path,
      title: originalTitle,
      originalTitle,
      content,
      tags: parsed.tags,
      aliases: parsed.aliases,
      author: parsed.author ?? '',
      ...(parsed.language ? { language: parsed.language } : {}),
      description: parsed.description ?? '',
      createdAt,
      updatedAt,
      contentHash: await sha256Hex(toArrayBuffer(bytes)),
      attachmentPaths: rewritten.attachmentPaths,
      unknownFrontmatterKeys: parsed.unknownKeys,
      warnings: noteWarnings,
      conflict: null,
    });
  }

  // Deterministic title dedupe inside the vault.
  const vaultTitleKeys = new Set<string>();
  const ordered = [...notes].sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));
  for (const note of ordered) {
    const unique = allocateUniqueTitle(note.title, vaultTitleKeys);
    if (unique !== note.title) {
      warnings.push({
        path: note.sourcePath,
        message: `Duplicate vault title “${note.title}” imported as “${unique}”.`,
      });
      note.title = unique;
    }
    vaultTitleKeys.add(normalizeKnowledgeKey(note.title));
  }
  notes.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));

  const conflicts: VaultConflict[] = [];
  for (const note of notes) {
    const titleKey = normalizeKnowledgeKey(note.title);
    const originalKey = normalizeKnowledgeKey(note.originalTitle);
    const pathKey = foldVaultPathKey(note.sourcePath);
    const stemKey = normalizeKnowledgeKey(fileNameStem(note.sourcePath));
    const byTitle =
      existing.byTitle.get(titleKey) ??
      (originalKey !== titleKey ? existing.byTitle.get(originalKey) : undefined);
    const byPath = existing.byPath.get(pathKey);
    const byStem = existing.byStem.get(stemKey);
    const shared =
      existing.sharedKeys.includes(titleKey) ||
      existing.sharedKeys.includes(originalKey) ||
      existing.sharedKeys.includes(stemKey);
    let conflict: VaultConflict | null = null;
    if (byTitle || byPath || byStem) {
      const existingDoc = (byTitle ?? byPath ?? byStem) as Document;
      conflict = {
        path: note.sourcePath,
        title: note.title,
        existingId: existingDoc.id,
        existingTitle: existingDoc.title,
        existingFormat: existingDoc.format,
        kind: 'personal',
        reason: byTitle
          ? 'Same title as an existing note'
          : byPath
            ? 'Same vault path as an existing note'
            : 'Same filename as an existing note',
        canOverwrite: existingDoc.format === 'markdown',
      };
    } else if (shared) {
      conflict = {
        path: note.sourcePath,
        title: note.title,
        existingId: '',
        existingTitle: note.title,
        existingFormat: null,
        kind: 'shared',
        reason: 'Same title as a shared note (never overwritten)',
        canOverwrite: false,
      };
    }
    note.conflict = conflict;
    if (conflict) conflicts.push(conflict);
  }

  return {
    notes,
    conflicts,
    skipped,
    errors,
    warnings,
    attachmentsFound: [...attachmentsFound].sort(),
    notesFound: notes.length,
    existing,
  };
}

function cloneDocumentForCreate(
  note: VaultPreparedNote,
  title: string,
  fileName: string,
  now: number,
): Document {
  const document = createNoteDocument({
    title,
    content: note.content,
    tags: note.tags,
    aliases: note.aliases,
    author: note.author,
    language: note.language,
    fileName,
    description: note.description,
    contentHash: note.contentHash,
    now: note.createdAt,
  });
  return {
    ...document,
    title,
    fileName,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt || now,
    sizeBytes: note.content.length,
    wordCount: countNoteWords(note.content),
    dirty: true,
    deletedAt: null,
  };
}

/**
 * Writes a prepared vault according to the explicit conflict policy.
 * Default policy is `skip`. Shared notes and non-Markdown documents are never
 * overwritten. Failures are per note and leave no partial record.
 */
export async function executeVaultImport(
  plan: VaultImportPlan,
  options: ExecuteVaultOptions = {},
): Promise<VaultImportSummary> {
  const policy = options.policy ?? 'skip';
  const runtime = options.runtime ?? defaultRuntime;
  const now = Date.now();
  const errors: VaultImportIssue[] = [...plan.errors];
  const warnings: VaultImportIssue[] = [...plan.warnings];
  const importedNoteIds: string[] = [];
  const importedAttachments = new Set<string>();
  const usedTitleKeys = new Set(plan.existing.titleKeys);
  for (const key of plan.existing.sharedKeys) usedTitleKeys.add(key);
  const usedPathKeys = new Set(plan.existing.pathKeys);
  const total = plan.notes.length;
  let notesCreated = 0;
  let notesCopied = 0;
  let notesOverwritten = 0;
  let notesSkipped = 0;
  let cancelled = false;
  let current = 0;
  const changedIds: string[] = [];

  for (const note of plan.notes) {
    if (isAborted(options.signal)) {
      cancelled = true;
      break;
    }
    current += 1;
    options.onProgress?.({
      phase: 'writing',
      current,
      total,
      title: note.title,
    });
    const conflict = note.conflict;
    let action: 'create' | 'copy' | 'overwrite' | 'skip' = 'create';
    if (conflict) {
      if (conflict.kind === 'shared') {
        if (policy === 'skip') action = 'skip';
        else action = 'copy';
      } else if (policy === 'skip') {
        action = 'skip';
      } else if (policy === 'copy') {
        action = 'copy';
      } else if (conflict.canOverwrite && conflict.existingId) {
        action = 'overwrite';
      } else {
        action = 'copy';
        warnings.push({
          path: note.sourcePath,
          message: `“${note.title}” matched a non-Markdown document and was imported as a copy instead of overwriting.`,
        });
      }
    }
    if (action === 'skip') {
      notesSkipped += 1;
      continue;
    }
    try {
      if (action === 'overwrite') {
        const existing = await runtime.getDocument(conflict?.existingId ?? '');
        if (!existing || existing.format !== 'markdown') {
          action = 'copy';
        } else {
          const pathKey = foldVaultPathKey(note.sourcePath);
          const owner = plan.existing.pathOwner.get(pathKey);
          const fileName =
            (owner && owner !== existing.id) ? existing.fileName : note.sourcePath;
          const updated: Document = {
            ...existing,
            title: note.title,
            content: note.content,
            tags: [...note.tags],
            aliases: [...note.aliases],
            author: note.author,
            fileName,
            description: note.description,
            contentHash: note.contentHash,
            updatedAt: note.updatedAt || now,
            sizeBytes: note.content.length,
            wordCount: countNoteWords(note.content),
            dirty: true,
            deletedAt: null,
            ...(note.language ? { language: note.language } : {}),
          };
          await runtime.putDocumentDetails(
            updated,
            deriveNoteChapters(updated.id, note.content, updated.title),
            [],
          );
          notesOverwritten += 1;
          importedNoteIds.push(updated.id);
          changedIds.push(updated.id);
          for (const attachment of note.attachmentPaths) importedAttachments.add(attachment);
          usedPathKeys.add(foldVaultPathKey(fileName));
          continue;
        }
      }
      let title = note.title;
      let fileName = note.sourcePath;
      if (action === 'copy') {
        title = allocateUniqueTitle(note.title, usedTitleKeys);
        if (usedPathKeys.has(foldVaultPathKey(fileName))) {
          fileName = allocateVaultPath(fileName, usedPathKeys);
        }
        usedTitleKeys.add(normalizeKnowledgeKey(title));
        usedPathKeys.add(foldVaultPathKey(fileName));
        const document = cloneDocumentForCreate(note, title, fileName, now);
        try {
          await runtime.putDocumentDetails(
            document,
            deriveNoteChapters(document.id, note.content, title),
            [],
          );
        } catch (error) {
          await runtime.deleteDocumentCascade?.(document.id).catch(() => undefined);
          throw error;
        }
        notesCopied += 1;
        importedNoteIds.push(document.id);
        changedIds.push(document.id);
        for (const attachment of note.attachmentPaths) importedAttachments.add(attachment);
        continue;
      }
      usedTitleKeys.add(normalizeKnowledgeKey(title));
      usedPathKeys.add(foldVaultPathKey(fileName));
      const document = cloneDocumentForCreate(note, title, fileName, now);
      try {
        await runtime.putDocumentDetails(
          document,
          deriveNoteChapters(document.id, note.content, title),
          [],
        );
      } catch (error) {
        await runtime.deleteDocumentCascade?.(document.id).catch(() => undefined);
        throw error;
      }
      notesCreated += 1;
      importedNoteIds.push(document.id);
      changedIds.push(document.id);
      for (const attachment of note.attachmentPaths) importedAttachments.add(attachment);
    } catch (error) {
      errors.push({
        path: note.sourcePath,
        message: `Could not save note: ${error instanceof Error ? error.message : 'write failed'}`,
      });
    }
    if (current % 8 === 0) await yieldToUi();
  }

  if (changedIds.length > 0 && !cancelled) {
    options.onProgress?.({
      phase: 'indexing',
      current: changedIds.length,
      total: changedIds.length,
    });
    for (const id of changedIds) {
      try {
        await runtime.indexDocument(id);
      } catch (error) {
        warnings.push({
          path: id,
          message: `Search index update failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        });
      }
      if (runtime.updateRetrieval) {
        void runtime.updateRetrieval(id).catch(() => undefined);
      }
    }
    try {
      await runtime.rebuildKnowledge();
    } catch (error) {
      warnings.push({
        path: '',
        message: `Knowledge graph rebuild failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      });
    }
  } else if (changedIds.length > 0) {
    // Cancelled after some notes were written: still keep derived indexes in sync.
    for (const id of changedIds) {
      try {
        await runtime.indexDocument(id);
      } catch {
        // Ignore index errors on cancellation; revision reconcile runs later.
      }
      if (runtime.updateRetrieval) {
        void runtime.updateRetrieval(id).catch(() => undefined);
      }
    }
    try {
      await runtime.rebuildKnowledge();
    } catch {
      // Best effort after cancel.
    }
  }

  return {
    cancelled,
    notesFound: plan.notesFound,
    notesImported: notesCreated + notesCopied + notesOverwritten,
    notesCreated,
    notesCopied,
    notesOverwritten,
    notesSkipped,
    conflictsFound: plan.conflicts.length,
    sharedConflicts: plan.conflicts.filter((item) => item.kind === 'shared').length,
    attachmentsImported: importedAttachments.size,
    importedNoteIds,
    skippedFiles: plan.skipped,
    errors,
    warnings,
  };
}
