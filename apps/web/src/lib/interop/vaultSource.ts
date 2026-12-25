/**
 * Vault byte sources for Obsidian import: web ZIP archives, desktop folders
 * (through guarded Tauri commands), and in-memory sources for tests.
 */

import JSZip from 'jszip';
import {
  hasIgnoredVaultSegment,
  normalizeVaultImportPath,
} from './vaultPaths';

export const MAX_VAULT_ZIP_ENTRIES = 20_000;
export const MAX_VAULT_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_VAULT_ZIP_TOTAL_BYTES = 500 * 1024 * 1024;
export const MAX_VAULT_FILES = 20_000;

export interface VaultFileEntry {
  path: string;
  size: number;
}

export interface VaultSkippedFile {
  path: string;
  reason: string;
}

export interface VaultSource {
  entries: VaultFileEntry[];
  skipped: VaultSkippedFile[];
  read(path: string): Promise<Uint8Array>;
}

export class VaultSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultSourceError';
  }
}

interface ZipCentralEntry {
  rawName: string;
  size: number;
  directory: boolean;
}

/**
 * Reads the ZIP central directory before decompression to enforce entry,
 * per-file and total-expansion caps and reject encrypted/ZIP64 archives.
 */
export function inspectVaultZip(bytes: Uint8Array): {
  entries: ZipCentralEntry[];
  totalUncompressed: number;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEnd = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let index = bytes.length - 22; index >= minEnd; index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new VaultSourceError('The file is not a valid ZIP archive.');
  const totalEntries = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (totalEntries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new VaultSourceError('ZIP64 vault archives are not supported.');
  }
  if (totalEntries > MAX_VAULT_ZIP_ENTRIES) {
    throw new VaultSourceError(
      `This ZIP has ${totalEntries} entries; vault imports are limited to ${MAX_VAULT_ZIP_ENTRIES}.`,
    );
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new VaultSourceError('The ZIP directory is truncated or damaged.');
  }
  const decoder = new TextDecoder('utf-8');
  const entries: ZipCentralEntry[] = [];
  let offset = cdOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) {
      throw new VaultSourceError('The ZIP entry directory is damaged.');
    }
    const flags = view.getUint16(offset + 8, true);
    if (flags & 0x1) {
      throw new VaultSourceError('Encrypted ZIP entries cannot be imported.');
    }
    const uncompressed = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    if (uncompressed === 0xffffffff) {
      throw new VaultSourceError('ZIP64 entry sizes are not supported.');
    }
    if (offset + 46 + nameLength > bytes.length) {
      throw new VaultSourceError('The ZIP entry name is truncated.');
    }
    totalUncompressed += uncompressed;
    if (totalUncompressed > MAX_VAULT_ZIP_TOTAL_BYTES) {
      throw new VaultSourceError(
        'This ZIP expands to more data than vault imports allow (500 MB).',
      );
    }
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const rawName = decoder.decode(nameBytes);
    entries.push({
      rawName,
      size: uncompressed,
      directory: rawName.endsWith('/'),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, totalUncompressed };
}

/** Builds a vault source from a ZIP file; validates traversal and bomb limits. */
export async function createZipVaultSource(bytes: Uint8Array): Promise<VaultSource> {
  const inspected = inspectVaultZip(bytes);
  const normalized = new Map<string, ZipCentralEntry>();
  const skipped: VaultSkippedFile[] = [];
  const entries: VaultFileEntry[] = [];
  for (const entry of inspected.entries) {
    if (entry.directory) continue;
    const path = normalizeVaultImportPath(entry.rawName);
    if (!path) {
      throw new VaultSourceError(
        `The ZIP contains an unsafe path: ${entry.rawName.slice(0, 120)}`,
      );
    }
    if (normalized.has(path)) {
      throw new VaultSourceError(`The ZIP contains a duplicate path: ${path}`);
    }
    normalized.set(path, entry);
    if (hasIgnoredVaultSegment(path)) {
      skipped.push({ path, reason: 'Ignored hidden/configuration file' });
      continue;
    }
    if (entry.size > MAX_VAULT_ENTRY_BYTES) {
      skipped.push({ path, reason: 'File exceeds the 64 MB vault entry limit' });
      continue;
    }
    entries.push({ path, size: entry.size });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  let zip: JSZip | null = null;
  const getZip = async () => {
    if (!zip) {
      zip = await JSZip.loadAsync(bytes, { checkCRC32: false });
    }
    return zip;
  };
  return {
    entries,
    skipped,
    async read(path: string): Promise<Uint8Array> {
      const entry = normalized.get(path);
      if (!entry) throw new VaultSourceError(`Vault entry not found: ${path}`);
      const archive = await getZip();
      const file = archive.file(entry.rawName);
      if (!file || file.dir) throw new VaultSourceError(`Vault entry not found: ${path}`);
      const data = await file.async('uint8array');
      if (data.byteLength > MAX_VAULT_ENTRY_BYTES) {
        throw new VaultSourceError(`Vault entry is too large: ${path}`);
      }
      return data;
    },
  };
}

/** In-memory source used by tests and non-ZIP callers. */
export function createMemoryVaultSource(
  files: Record<string, Uint8Array | string>,
  initialSkipped: VaultSkippedFile[] = [],
): VaultSource {
  const lookup = new Map<string, Uint8Array>();
  const entries: VaultFileEntry[] = [];
  const skipped = [...initialSkipped];
  for (const [rawPath, content] of Object.entries(files)) {
    const path = normalizeVaultImportPath(rawPath);
    if (!path) {
      skipped.push({ path: rawPath, reason: 'Unsafe vault path' });
      continue;
    }
    const bytes =
      typeof content === 'string' ? new TextEncoder().encode(content) : content;
    lookup.set(path, bytes);
    if (hasIgnoredVaultSegment(path)) {
      skipped.push({ path, reason: 'Ignored hidden/configuration file' });
      continue;
    }
    if (bytes.byteLength > MAX_VAULT_ENTRY_BYTES) {
      skipped.push({ path, reason: 'File exceeds the 64 MB vault entry limit' });
      continue;
    }
    entries.push({ path, size: bytes.byteLength });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return {
    entries,
    skipped,
    async read(path: string): Promise<Uint8Array> {
      const bytes = lookup.get(path);
      if (!bytes) throw new VaultSourceError(`Vault entry not found: ${path}`);
      return bytes;
    },
  };
}

/**
 * Builds a source from an already-safe desktop listing and reader callbacks
 * (wired to guarded Tauri commands in platform.ts).
 */
export function createListedVaultSource(input: {
  entries: VaultFileEntry[];
  skipped?: VaultSkippedFile[];
  readBytes: (path: string) => Promise<Uint8Array>;
}): VaultSource {
  const byPath = new Map<string, VaultFileEntry>();
  const skipped = [...(input.skipped ?? [])];
  const entries: VaultFileEntry[] = [];
  for (const entry of input.entries) {
    const path = normalizeVaultImportPath(entry.path);
    if (!path) {
      skipped.push({ path: entry.path, reason: 'Unsafe vault path' });
      continue;
    }
    if (byPath.has(path)) continue;
    byPath.set(path, { path, size: entry.size });
    if (hasIgnoredVaultSegment(path)) {
      skipped.push({ path, reason: 'Ignored hidden/configuration file' });
      continue;
    }
    entries.push({ path, size: entry.size });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return {
    entries,
    skipped,
    async read(path: string): Promise<Uint8Array> {
      if (!byPath.has(path)) throw new VaultSourceError(`Vault entry not found: ${path}`);
      const bytes = await input.readBytes(path);
      if (bytes.byteLength > MAX_VAULT_ENTRY_BYTES) {
        throw new VaultSourceError(`Vault entry is too large: ${path}`);
      }
      return bytes;
    },
  };
}
