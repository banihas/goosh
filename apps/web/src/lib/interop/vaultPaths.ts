/**
 * Cross-platform vault path helpers shared by Obsidian import/export.
 *
 * Import keeps ordinary folder names, spaces and Unicode, but refuses
 * absolute/drive-prefixed paths, `..` escapes, control characters and hidden
 * configuration folders. Export re-sanitizes every segment for macOS, Windows
 * and Linux before writing or packaging. The Rust folder writer enforces the
 * same rules independently.
 */

import { foldKnowledgeText } from '../knowledge/normalize';

export const MAX_VAULT_PATH_LENGTH = 1024;
export const MAX_VAULT_SEGMENT_LENGTH = 120;
export const MAX_VAULT_SEGMENTS = 16;
export const MAX_VAULT_EXPORT_SEGMENTS = 12;

const WINDOWS_RESERVED = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

const OS_JUNK = new Set(['thumbs.db', 'desktop.ini', 'ehthumbs.db']);

const EXT_TO_IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

export function fileExtension(path: string): string {
  const base = path.replace(/\\/g, '/').split('/').pop() ?? path;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function baseName(path: string): string {
  return path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? path;
}

export function dirName(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  return index <= 0 ? '' : normalized.slice(0, index);
}

export function fileNameStem(path: string): string {
  const base = baseName(path);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

export function isMarkdownPath(path: string): boolean {
  return fileExtension(path) === 'md';
}

export function isSupportedImagePath(path: string): boolean {
  return imageMimeForPath(path) !== null;
}

export function imageMimeForPath(path: string): string | null {
  return EXT_TO_IMAGE_MIME[fileExtension(path)] ?? null;
}

export function imageExtensionForMime(mime: string): string | null {
  const lower = mime.toLowerCase();
  if (lower === 'image/png') return 'png';
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'jpg';
  if (lower === 'image/gif') return 'gif';
  if (lower === 'image/webp') return 'webp';
  return null;
}

export function imageMimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.length >= 8) {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (png.every((value, index) => bytes[index] === value)) return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Normalizes a path read from a vault/ZIP. Returns null for absolute paths,
 * drive prefixes, `..` traversal, control characters, NULs or empty paths.
 * Ordinary folder names, spaces and Unicode are preserved.
 */
export function normalizeVaultImportPath(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/^\uFEFF/, '');
  if (!cleaned || cleaned.includes('\u0000')) return null;
  if (/[\u0000-\u001f\u007f]/.test(cleaned)) return null;
  if (cleaned.startsWith('/') || cleaned.startsWith('\\')) return null;
  if (/^[A-Za-z]:/.test(cleaned)) return null;
  const parts = cleaned.replace(/\\/g, '/').split('/');
  const segments: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') return null;
    if (part.length > 255) return null;
    segments.push(part);
  }
  if (segments.length === 0) return null;
  const path = segments.join('/');
  return path.length > MAX_VAULT_PATH_LENGTH ? null : path;
}

export function hasIgnoredVaultSegment(path: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(path)) return true;
  const segments = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return segments.some((segment) => {
    const lower = segment.toLowerCase();
    return (
      segment.startsWith('.') ||
      segment === '__MACOSX' ||
      OS_JUNK.has(lower)
    );
  });
}

export function isIgnoredVaultPath(path: string): boolean {
  return hasIgnoredVaultSegment(path);
}

/**
 * Resolves a link target relative to the importing note. `..` is allowed while
 * it stays inside the vault root; escaping above the root is refused.
 */
export function resolveVaultLinkPath(
  fromNotePath: string,
  rawTarget: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  let target = rawTarget.trim();
  if (target.startsWith('<') && target.endsWith('>')) {
    target = target.slice(1, -1).trim();
  }
  if (!target) return { ok: false, reason: 'empty link target' };
  if (target.startsWith('/') || target.startsWith('\\')) {
    return { ok: false, reason: 'absolute link path' };
  }
  if (/^[A-Za-z]:/.test(target)) {
    return { ok: false, reason: 'drive-prefixed link path' };
  }
  try {
    target = decodeURIComponent(target);
  } catch {
    // Keep the raw target when it is not percent-encoded.
  }
  if (/[\u0000-\u001f\u007f]/.test(target)) {
    return { ok: false, reason: 'control characters in link path' };
  }
  const baseSegments = dirName(fromNotePath).split('/').filter(Boolean);
  const parts = target.replace(/\\/g, '/').split('/');
  const out = [...baseSegments];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) {
        return { ok: false, reason: 'link path escapes the vault' };
      }
      out.pop();
      continue;
    }
    if (part.length > 255) return { ok: false, reason: 'link path segment too long' };
    out.push(part);
  }
  if (out.length === 0) return { ok: false, reason: 'empty link path' };
  if (out.length > MAX_VAULT_SEGMENTS) {
    return { ok: false, reason: 'link path is too deep' };
  }
  const path = out.join('/');
  if (path.length > MAX_VAULT_PATH_LENGTH) {
    return { ok: false, reason: 'link path is too long' };
  }
  return { ok: true, path };
}

function isReservedWindowsName(segment: string): boolean {
  const stem = segment.split('.')[0]?.trim().toLowerCase() ?? '';
  return WINDOWS_RESERVED.has(stem);
}

function truncateCodePoints(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return chars.slice(0, max).join('');
}

/** Sanitizes one cross-platform folder or file segment for vault export. */
export function sanitizeVaultSegment(
  raw: string,
  fallback = 'Untitled',
): string {
  let value = raw.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ');
  value = value.replace(/[<>:"/\\|?*]/g, '-');
  value = value.replace(/\s+/g, ' ').trim();
  value = value.replace(/^\.+|\.+$/g, '').trim();
  value = truncateCodePoints(value, MAX_VAULT_SEGMENT_LENGTH).trim();
  value = value.replace(/[ .]+$/g, '');
  if (!value || value === '.' || value === '..') value = fallback;
  if (isReservedWindowsName(value)) value = `_${value}`;
  return value;
}

/** Sanitizes a cross-platform export path, preserving parent folders. */
export function sanitizeVaultExportPath(
  rawPath: string,
  fallbackName = 'Untitled.md',
): string {
  const parts = rawPath
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..')
    .map((part) => sanitizeVaultSegment(part, fallbackName));
  const limited = parts.length > MAX_VAULT_EXPORT_SEGMENTS
    ? parts.slice(parts.length - MAX_VAULT_EXPORT_SEGMENTS)
    : parts;
  const joined = limited.join('/');
  const result = joined || fallbackName;
  return result.length > MAX_VAULT_PATH_LENGTH
    ? result.slice(result.length - MAX_VAULT_PATH_LENGTH).replace(/^[^/]*\//, '')
    : result;
}

export function sanitizeVaultNoteFileName(
  titleOrName: string,
  extension = 'md',
): string {
  let name = titleOrName.trim();
  const ext = extension.replace(/^\./, '').toLowerCase();
  if (name.toLowerCase().endsWith(`.${ext}`)) {
    name = name.slice(0, -(ext.length + 1));
  }
  const base = sanitizeVaultSegment(name || 'Untitled', 'Untitled');
  return `${base}.${ext}`;
}

export function isSafeVaultExportPath(path: string): boolean {
  if (!path || path.length > MAX_VAULT_PATH_LENGTH) return false;
  if (path.startsWith('/') || path.includes('\\')) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  const segments = path.split('/');
  if (segments.length === 0 || segments.length > MAX_VAULT_EXPORT_SEGMENTS) {
    return false;
  }
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return false;
    if (segment.length > MAX_VAULT_SEGMENT_LENGTH) return false;
    if (segment !== segment.trim()) return false;
    if (segment.endsWith('.') || segment.endsWith(' ')) return false;
    if (segment.startsWith('.')) return false;
    if (/[<>:"|?*\u0000-\u001f\u007f]/.test(segment)) return false;
    if (isReservedWindowsName(segment)) return false;
  }
  return true;
}

/** Folded comparison key for case/diacritic-insensitive collisions. */
export function foldVaultPathKey(path: string): string {
  return foldKnowledgeText(path.normalize('NFC').replace(/\\/g, '/'));
}

/**
 * Deterministically allocates a collision-free path. Used for case-insensitive
 * filesystems and for copy imports. Returns the allocated path; callers add it
 * to `used` through `reserveVaultPath`.
 */
export function allocateVaultPath(
  desired: string,
  used: Set<string>,
): string {
  if (!used.has(foldVaultPathKey(desired))) return desired;
  const slash = desired.lastIndexOf('/');
  const dir = slash >= 0 ? desired.slice(0, slash + 1) : '';
  const base = slash >= 0 ? desired.slice(slash + 1) : desired;
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${dir}${stem} (${index})${ext}`;
    if (!used.has(foldVaultPathKey(candidate))) return candidate;
  }
  return `${dir}${stem} (${Date.now()})${ext}`;
}

export function reserveVaultPath(path: string, used: Set<string>): string {
  const allocated = allocateVaultPath(path, used);
  used.add(foldVaultPathKey(allocated));
  return allocated;
}

/**
 * Relative POSIX path from one vault file to another (for Markdown image
 * links). Both paths are vault-relative.
 */
export function relativeVaultPath(fromFilePath: string, toPath: string): string {
  const fromParts = dirName(fromFilePath).split('/').filter(Boolean);
  const toParts = toPath.split('/').filter(Boolean);
  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length &&
    fromParts[common] === toParts[common]
  ) {
    common += 1;
  }
  const up = new Array(fromParts.length - common).fill('..') as string[];
  return [...up, ...toParts.slice(common)].join('/');
}

/** Encodes a relative path for a Markdown link when it contains spaces or punctuation. */
export function markdownLinkTargetForPath(path: string): string {
  if (!/[\s()<>]/.test(path)) return path;
  return `<${path.replace(/>/g, '%3E')}>`;
}
