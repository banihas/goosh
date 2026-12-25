/**
 * Goosh web-clip payload format v1.
 *
 * The payload travels in a URL fragment (`#clip=<base64url>`, gzip-compressed
 * by default, `&z=0` when uncompressed) or is stored on device; it is never
 * sent to a server by this module. Encoding and decoding are pure, defensive,
 * and enforce hard size caps (including bounded decompression).
 */

export const CLIP_PAYLOAD_VERSION = 1 as const;
export const CLIP_FRAGMENT_KEY = 'clip';
/** Maximum Markdown body length in UTF-16 code units. */
export const MAX_CLIP_MARKDOWN_CHARS = 500_000;
/** Maximum encoded payload (base64url) length in characters. */
export const MAX_CLIP_PAYLOAD_CHARS = 1_000_000;
/** Maximum decompressed JSON size in UTF-8 bytes (decompression-bomb cap). */
export const MAX_CLIP_DECODED_BYTES = 4_000_000;
export const MAX_CLIP_TITLE_CHARS = 300;
export const MAX_CLIP_URL_CHARS = 2048;
export const MAX_CLIP_TAGS = 20;
export const MAX_CLIP_TAG_CHARS = 64;
export const MAX_CLIP_META_CHARS = 200;

export interface ClipPayloadV1 {
  v: 1;
  title: string;
  markdown: string;
  url?: string;
  source?: string;
  siteName?: string;
  author?: string;
  publishedAt?: string;
  tags?: string[];
  /** ISO-8601 timestamp for when the clip was taken. */
  clippedAt: string;
  /** True when the clip came from a page selection rather than an article. */
  selection?: boolean;
}

export type ClipPayloadErrorCode =
  | 'empty'
  | 'invalid-encoding'
  | 'invalid-json'
  | 'invalid-field'
  | 'unsupported-version'
  | 'too-large'
  | 'decompression'
  | 'unsupported-compression';

export class ClipPayloadError extends Error {
  readonly code: ClipPayloadErrorCode;

  constructor(code: ClipPayloadErrorCode, message: string) {
    super(message);
    this.name = 'ClipPayloadError';
    this.code = code;
  }
}

export interface ClipPayloadEncodeOptions {
  /** Default true; falls back to uncompressed when compression is unavailable. */
  compress?: boolean;
}

export interface ClipPayloadDecodeOptions {
  /** Default true for `#clip=` payloads (gzip); set false for `z=0`. */
  compressed?: boolean;
}

export interface ClipFragmentParts {
  encoded: string;
  compressed: boolean;
}

export interface BuiltClipFragment extends ClipFragmentParts {
  fragment: string;
}

export function compressionSupported(): boolean {
  return (
    typeof CompressionStream === 'function' &&
    typeof DecompressionStream === 'function'
  );
}

function cleanControlChars(value: string, keepNewlines: boolean): string {
  if (keepNewlines) {
    return value
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  }
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ');
}

function cleanLine(value: string, maxChars: number): string {
  const cleaned = cleanControlChars(value, false).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, maxChars).trimEnd();
}

/** Returns an absolute http(s) URL without credentials, or null. */
export function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = cleanControlChars(raw, false).trim();
  if (!value || value.length > MAX_CLIP_URL_CHARS) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

function cleanSourceLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = cleanLine(value, 500);
  if (!cleaned) return undefined;
  // Drop anything that looks like a non-http(s) URL scheme or protocol-relative URL.
  if (cleaned.startsWith('//')) return undefined;
  const scheme = cleaned.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (scheme) {
    const protocol = scheme[1].toLowerCase();
    if (protocol !== 'http' && protocol !== 'https') return undefined;
    return safeHttpUrl(cleaned) ?? undefined;
  }
  return cleaned;
}

/** Normalizes tag values: trims, strips leading `#`, dedupes, caps count/length. */
export function normalizeClipTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const cleaned = cleanLine(raw, MAX_CLIP_TAG_CHARS)
      .replace(/^#+/, '')
      .trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= MAX_CLIP_TAGS) break;
  }
  return result;
}

export function splitClipTags(input: string): string[] {
  return normalizeClipTags(
    input
      .split(/[\s,]+/)
      .map((tag) => tag.trim())
      .filter(Boolean),
  );
}

export function formatClipTags(tags: string[]): string {
  return normalizeClipTags(tags).join(', ');
}

function sanitizePublishedAt(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = cleanLine(value, 64);
  if (!cleaned) return undefined;
  const ms = Date.parse(cleaned);
  if (Number.isFinite(ms) && ms > 0) {
    return new Date(ms).toISOString();
  }
  return cleaned;
}

function sanitizeUrlField(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return safeHttpUrl(value) ?? undefined;
}

function optionalString(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = cleanLine(value, maxChars);
  return cleaned || undefined;
}

function normalizeClippedAt(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ClipPayloadError('invalid-field', 'Clip timestamp is missing.');
  }
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new ClipPayloadError('invalid-field', 'Clip timestamp is invalid.');
  }
  return new Date(ms).toISOString();
}

/**
 * Validates and normalizes a payload object. Throws ClipPayloadError for wrong
 * types, unknown versions, empty Markdown, or oversized Markdown.
 */
export function normalizeClipPayload(raw: unknown): ClipPayloadV1 {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ClipPayloadError('invalid-json', 'Clip data is not a valid object.');
  }
  const record = raw as Record<string, unknown>;
  if (record.v !== CLIP_PAYLOAD_VERSION) {
    throw new ClipPayloadError(
      'unsupported-version',
      `Unsupported clip format version. This build reads version ${CLIP_PAYLOAD_VERSION} clips.`,
    );
  }
  if (typeof record.markdown !== 'string') {
    throw new ClipPayloadError('invalid-field', 'Clip Markdown is missing.');
  }
  const markdown = cleanControlChars(record.markdown, true);
  if (!markdown.trim()) {
    throw new ClipPayloadError('empty', 'This clip has no Markdown content.');
  }
  if (markdown.length > MAX_CLIP_MARKDOWN_CHARS) {
    throw new ClipPayloadError(
      'too-large',
      `Clip Markdown is too large (limit ${MAX_CLIP_MARKDOWN_CHARS.toLocaleString('en-US')} characters).`,
    );
  }
  if (record.title !== undefined && typeof record.title !== 'string') {
    throw new ClipPayloadError('invalid-field', 'Clip title must be text.');
  }
  if (record.tags !== undefined) {
    if (!Array.isArray(record.tags) || record.tags.some((tag) => typeof tag !== 'string')) {
      throw new ClipPayloadError('invalid-field', 'Clip tags must be a list of text.');
    }
  }
  if (record.selection !== undefined && typeof record.selection !== 'boolean') {
    throw new ClipPayloadError('invalid-field', 'Clip selection flag must be boolean.');
  }
  const clippedAt = normalizeClippedAt(record.clippedAt);
  const title = optionalString(record.title, MAX_CLIP_TITLE_CHARS) ?? 'Untitled clip';
  const url = sanitizeUrlField(record.url);
  const source = cleanSourceLabel(record.source);
  const siteName = optionalString(record.siteName, MAX_CLIP_META_CHARS);
  const author = optionalString(record.author, MAX_CLIP_META_CHARS);
  const publishedAt = sanitizePublishedAt(record.publishedAt);
  const tags = normalizeClipTags(record.tags);
  const payload: ClipPayloadV1 = {
    v: CLIP_PAYLOAD_VERSION,
    title,
    markdown,
    clippedAt,
    ...(url ? { url } : {}),
    ...(source ? { source } : {}),
    ...(siteName ? { siteName } : {}),
    ...(author ? { author } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(record.selection === true ? { selection: true } : {}),
  };
  return payload;
}

/* ---------- base64url ---------- */

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlToBytes(encoded: string): Uint8Array {
  if (typeof encoded !== 'string') {
    throw new ClipPayloadError('invalid-encoding', 'Clip payload is missing.');
  }
  if (encoded.length === 0) {
    throw new ClipPayloadError('empty', 'Clip payload is empty.');
  }
  if (encoded.length > MAX_CLIP_PAYLOAD_CHARS) {
    throw new ClipPayloadError(
      'too-large',
      `Clip payload is too large (limit ${MAX_CLIP_PAYLOAD_CHARS.toLocaleString('en-US')} characters).`,
    );
  }
  if (!BASE64URL_PATTERN.test(encoded) || encoded.length % 4 === 1) {
    throw new ClipPayloadError('invalid-encoding', 'Clip payload is not valid base64url data.');
  }
  const padded =
    encoded.replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - (encoded.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new ClipPayloadError('invalid-encoding', 'Clip payload is not valid base64url data.');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/* ---------- streaming gzip with a bounded inflate ---------- */

async function runTransform(
  input: Uint8Array,
  stream: CompressionStream | DecompressionStream,
  maxOutputBytes: number,
  label: string,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const writeTask = (async () => {
    try {
      await writer.write(input as unknown as BufferSource);
      await writer.close();
    } catch {
      // The reader may cancel early (bounded inflate); surface that via reader.
    }
  })();
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxOutputBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ClipPayloadError(
          'too-large',
          `${label} expands beyond the safe size limit.`,
        );
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ClipPayloadError) throw error;
    throw new ClipPayloadError('decompression', `${label} could not be read.`);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released.
    }
  }
  await writeTask;
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
  return runTransform(
    input,
    new CompressionStream('gzip'),
    MAX_CLIP_DECODED_BYTES + 1024 * 1024,
    'Clip payload',
  );
}

async function gunzipBounded(input: Uint8Array): Promise<Uint8Array> {
  return runTransform(
    input,
    new DecompressionStream('gzip'),
    MAX_CLIP_DECODED_BYTES,
    'Clip payload',
  );
}

/* ---------- encode / decode ---------- */

function payloadBytes(payload: ClipPayloadV1): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(payload));
}

function parsePayloadBytes(bytes: Uint8Array): ClipPayloadV1 {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ClipPayloadError('invalid-json', 'Clip data is not valid UTF-8 text.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ClipPayloadError('invalid-json', 'Clip data is not valid JSON.');
  }
  return normalizeClipPayload(parsed);
}

/**
 * Encodes a payload to base64url. Compresses with gzip when available unless
 * `compress: false`; falls back to uncompressed output when compression is
 * unavailable. Throws when validation or the encoded size cap fails.
 */
export async function encodeClipPayload(
  payload: ClipPayloadV1,
  options: ClipPayloadEncodeOptions = {},
): Promise<string> {
  const normalized = normalizeClipPayload(payload);
  const json = payloadBytes(normalized);
  const wantCompress = options.compress !== false;
  let bytes = json;
  if (wantCompress) {
    if (!compressionSupported()) {
      bytes = json;
    } else {
      bytes = await gzipBytes(json);
    }
  }
  const encoded = bytesToBase64Url(bytes);
  if (encoded.length > MAX_CLIP_PAYLOAD_CHARS) {
    throw new ClipPayloadError(
      'too-large',
      `Clip payload is too large to send in a link (limit ${MAX_CLIP_PAYLOAD_CHARS.toLocaleString('en-US')} characters).`,
    );
  }
  return encoded;
}

/**
 * Decodes a base64url payload (gzip by default; `compressed: false` for `z=0`
 * payloads) with strict validation, bounded inflate, and size caps.
 */
export async function decodeClipPayload(
  encoded: string,
  options: ClipPayloadDecodeOptions = {},
): Promise<ClipPayloadV1> {
  const compressed = options.compressed !== false;
  const bytes = base64UrlToBytes(encoded.trim());
  if (!compressed) {
    if (bytes.byteLength > MAX_CLIP_DECODED_BYTES) {
      throw new ClipPayloadError(
        'too-large',
        'Clip payload expands beyond the safe size limit.',
      );
    }
    return parsePayloadBytes(bytes);
  }
  if (!compressionSupported()) {
    throw new ClipPayloadError(
      'unsupported-compression',
      'This browser cannot decompress compressed clips. Use Download .md or paste the Markdown manually.',
    );
  }
  const inflated = await gunzipBounded(bytes);
  return parsePayloadBytes(inflated);
}

/** Builds the URL fragment (`#clip=<encoded>` or `#clip=<encoded>&z=0`). */
export async function buildClipFragment(
  payload: ClipPayloadV1,
  options: ClipPayloadEncodeOptions = {},
): Promise<BuiltClipFragment> {
  const compress =
    options.compress !== false && compressionSupported();
  const encoded = await encodeClipPayload(payload, { compress });
  const fragment = compress
    ? `#${CLIP_FRAGMENT_KEY}=${encoded}`
    : `#${CLIP_FRAGMENT_KEY}=${encoded}&z=0`;
  return { fragment, encoded, compressed: compress };
}

/** Parses a clip fragment; returns null when it carries no `clip` parameter. */
export function parseClipFragment(hash: string): ClipFragmentParts | null {
  if (typeof hash !== 'string' || !hash) return null;
  const withoutHash = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!withoutHash) return null;
  const params = new URLSearchParams(withoutHash);
  if (!params.has(CLIP_FRAGMENT_KEY)) return null;
  const encoded = params.get(CLIP_FRAGMENT_KEY) ?? '';
  if (encoded.length > MAX_CLIP_PAYLOAD_CHARS) {
    throw new ClipPayloadError(
      'too-large',
      `Clip payload is too large (limit ${MAX_CLIP_PAYLOAD_CHARS.toLocaleString('en-US')} characters).`,
    );
  }
  const z = params.get('z');
  if (z !== null && z !== '0' && z !== '1') {
    throw new ClipPayloadError('invalid-encoding', 'Clip encoding flag is invalid.');
  }
  if (!encoded) {
    throw new ClipPayloadError('empty', 'Clip link has no payload data.');
  }
  return { encoded, compressed: z !== '0' };
}

/** Reads and decodes a clip payload from a URL fragment or full hash. */
export async function decodeClipFragment(hash: string): Promise<ClipPayloadV1> {
  const parts = parseClipFragment(hash);
  if (!parts) {
    throw new ClipPayloadError('empty', 'No clip data was found in this link.');
  }
  return decodeClipPayload(parts.encoded, { compressed: parts.compressed });
}

/** True when a fragment string appears to carry a clip receiver payload. */
export function hasClipFragment(hash: string): boolean {
  if (typeof hash !== 'string' || !hash) return false;
  const withoutHash = hash.startsWith('#') ? hash.slice(1) : hash;
  try {
    return new URLSearchParams(withoutHash).has(CLIP_FRAGMENT_KEY);
  } catch {
    return false;
  }
}
