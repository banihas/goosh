// Pure, injectable helpers for Goosh hosted web publishing (Phase 7b):
// config/limits parsing, slug + path + snapshot validation, strict base64,
// and HMAC-signed member links / password-gate cookies. No I/O here; the
// companion `publish_handlers.ts` wires Supabase REST, Storage and RPCs.

export const PUBLICATION_BUCKET = 'publication-sites';

/** Same CSP as the static export generator (apps/web/src/lib/publish/html.ts). */
export const PUBLISH_SITE_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const PUBLISH_VISIBILITIES = ['public', 'unlisted', 'password', 'members'] as const;
export type PublishVisibility = (typeof PUBLISH_VISIBILITIES)[number];

export const MEMBER_TOKEN_COOKIE = 'goosh_pub_member';
export const GATE_TOKEN_COOKIE = 'goosh_pub_gate';

export const RESERVED_PUBLICATION_SLUGS: readonly string[] = [
  'api', 'admin', 'auth', 'assets', 'functions', 'storage', 'site', 'sites',
  'publish', 'publications', 'publication', 'public', 'login', 'signup',
  'signout', 'settings', 'account', 'billing', 'gate', 'members', 'password',
  'draft', 'new', 'edit', 'versions', 'rollback', 'unpublish', 'robots',
  'favicon', 'index', 'search', '__gate',
];

export const PUBLISH_EXTENSION_MEDIA_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  txt: 'text/plain; charset=utf-8',
};

export const DEFAULT_PUBLISH_LIMITS = {
  maxFiles: 800,
  maxTotalBytes: 40 * 1024 * 1024,
  maxFileBytes: 12 * 1024 * 1024,
  maxBodyBytes: 64 * 1024 * 1024,
  maxVersions: 10,
  memberLinkTtlSeconds: 24 * 60 * 60,
  gateCookieTtlSeconds: 12 * 60 * 60,
  gateMaxFailures: 5,
  gateWindowSeconds: 15 * 60,
  passwordMinLength: 8,
  passwordMaxLength: 72,
  maxSourceDocuments: 2000,
  maxSourceCollections: 200,
} as const;

export interface PublishConfig {
  supabaseUrl: string;
  supabaseAnonKey?: string;
  supabaseServiceRoleKey: string;
  tokenSecret: string;
  publicBaseUrl: string | null;
  maxFiles: number;
  maxTotalBytes: number;
  maxFileBytes: number;
  maxBodyBytes: number;
  maxVersions: number;
  memberLinkTtlSeconds: number;
  gateCookieTtlSeconds: number;
  gateMaxFailures: number;
  gateWindowSeconds: number;
  passwordMinLength: number;
  passwordMaxLength: number;
  maxSourceDocuments: number;
  maxSourceCollections: number;
}

function readEnv(env: Record<string, string | undefined>, key: string): string {
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

function readIntEnv(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = readEnv(env, key);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.floor(parsed);
  if (rounded < min || rounded > max) return fallback;
  return rounded;
}

export function parsePublishConfig(
  env: Record<string, string | undefined>,
): PublishConfig {
  const publicBaseUrl = readEnv(env, 'GOOSH_PUBLISH_PUBLIC_BASE_URL');
  return {
    supabaseUrl: readEnv(env, 'SUPABASE_URL').replace(/\/+$/, ''),
    supabaseAnonKey: readEnv(env, 'SUPABASE_ANON_KEY') || undefined,
    supabaseServiceRoleKey: readEnv(env, 'SUPABASE_SERVICE_ROLE_KEY'),
    tokenSecret: readEnv(env, 'GOOSH_PUBLISH_TOKEN_SECRET'),
    publicBaseUrl: publicBaseUrl ? publicBaseUrl.replace(/\/+$/, '') : null,
    maxFiles: readIntEnv(env, 'GOOSH_PUBLISH_MAX_FILES', DEFAULT_PUBLISH_LIMITS.maxFiles, 1, 10000),
    maxTotalBytes: readIntEnv(
      env,
      'GOOSH_PUBLISH_MAX_TOTAL_BYTES',
      DEFAULT_PUBLISH_LIMITS.maxTotalBytes,
      1024,
      512 * 1024 * 1024,
    ),
    maxFileBytes: readIntEnv(
      env,
      'GOOSH_PUBLISH_MAX_FILE_BYTES',
      DEFAULT_PUBLISH_LIMITS.maxFileBytes,
      1024,
      128 * 1024 * 1024,
    ),
    maxBodyBytes: readIntEnv(
      env,
      'GOOSH_PUBLISH_MAX_BODY_BYTES',
      DEFAULT_PUBLISH_LIMITS.maxBodyBytes,
      2048,
      512 * 1024 * 1024,
    ),
    maxVersions: readIntEnv(env, 'GOOSH_PUBLISH_MAX_VERSIONS', DEFAULT_PUBLISH_LIMITS.maxVersions, 1, 100),
    memberLinkTtlSeconds: readIntEnv(
      env,
      'GOOSH_PUBLISH_MEMBER_LINK_TTL_SECONDS',
      DEFAULT_PUBLISH_LIMITS.memberLinkTtlSeconds,
      60,
      30 * 24 * 60 * 60,
    ),
    gateCookieTtlSeconds: readIntEnv(
      env,
      'GOOSH_PUBLISH_GATE_TTL_SECONDS',
      DEFAULT_PUBLISH_LIMITS.gateCookieTtlSeconds,
      60,
      7 * 24 * 60 * 60,
    ),
    gateMaxFailures: readIntEnv(
      env,
      'GOOSH_PUBLISH_GATE_MAX_FAILURES',
      DEFAULT_PUBLISH_LIMITS.gateMaxFailures,
      1,
      100,
    ),
    gateWindowSeconds: readIntEnv(
      env,
      'GOOSH_PUBLISH_GATE_WINDOW_SECONDS',
      DEFAULT_PUBLISH_LIMITS.gateWindowSeconds,
      60,
      24 * 60 * 60,
    ),
    passwordMinLength: readIntEnv(
      env,
      'GOOSH_PUBLISH_PASSWORD_MIN_LENGTH',
      DEFAULT_PUBLISH_LIMITS.passwordMinLength,
      1,
      72,
    ),
    passwordMaxLength: readIntEnv(
      env,
      'GOOSH_PUBLISH_PASSWORD_MAX_LENGTH',
      DEFAULT_PUBLISH_LIMITS.passwordMaxLength,
      1,
      72,
    ),
    maxSourceDocuments: readIntEnv(
      env,
      'GOOSH_PUBLISH_MAX_SOURCE_DOCUMENTS',
      DEFAULT_PUBLISH_LIMITS.maxSourceDocuments,
      1,
      10000,
    ),
    maxSourceCollections: readIntEnv(
      env,
      'GOOSH_PUBLISH_MAX_SOURCE_COLLECTIONS',
      DEFAULT_PUBLISH_LIMITS.maxSourceCollections,
      1,
      5000,
    ),
  };
}

// ---------------------------------------------------------------------------
// Small parsing helpers
// ---------------------------------------------------------------------------

export type UnknownRecord = Record<string, unknown>;

export function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function asFiniteInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.floor(value);
  return Number.isSafeInteger(n) ? n : null;
}

export function isPublishVisibility(value: unknown): value is PublishVisibility {
  return (
    typeof value === 'string' &&
    (PUBLISH_VISIBILITIES as readonly string[]).includes(value)
  );
}

export function parseJsonRecord(bodyText: string): UnknownRecord | null {
  if (!bodyText.trim()) return null;
  try {
    return asRecord(JSON.parse(bodyText) as unknown);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Slugs
// ---------------------------------------------------------------------------

export function isReservedPublicationSlug(slug: string): boolean {
  return RESERVED_PUBLICATION_SLUGS.includes(slug);
}

const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;

export function isValidPublicationSlug(slug: string): boolean {
  return (
    typeof slug === 'string' &&
    slug.length >= 1 &&
    slug.length <= 64 &&
    SLUG_PATTERN.test(slug) &&
    !slug.includes('--') &&
    !isReservedPublicationSlug(slug)
  );
}

/** Normalizes an explicit user slug (trim + lowercase) before validation. */
export function normalizePublicationSlug(raw: string): string {
  return raw.trim().toLowerCase();
}

export function slugifyTitle(title: string): string {
  const base = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  if (!base) return 'site';
  if (isReservedPublicationSlug(base)) return `${base}-site`.slice(0, 64);
  return base;
}

export function randomAlnum(length: number, randomSource?: () => number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const size = Math.max(1, Math.min(64, Math.floor(length)));
  const out: string[] = [];
  if (randomSource) {
    for (let i = 0; i < size; i += 1) {
      const value = randomSource();
      const index = Math.min(
        alphabet.length - 1,
        Math.max(0, Math.floor((Number.isFinite(value) ? value : 0) * alphabet.length)),
      );
      out.push(alphabet[index]);
    }
    return out.join('');
  }
  const bytes = new Uint8Array(size);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < size; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < size; i += 1) out.push(alphabet[bytes[i] % alphabet.length]);
  return out.join('');
}

/**
 * Generates a slug when the caller did not supply one. Unlisted and
 * password-protected publications always get an unguessable random slug;
 * public/members publications get a title-based slug with a short suffix so
 * simultaneous titles do not collide.
 */
export function generatePublicationSlug(
  title: string,
  visibility: PublishVisibility,
  randomSource?: () => number,
): string {
  if (visibility === 'unlisted' || visibility === 'password') {
    return `s-${randomAlnum(20, randomSource)}`;
  }
  const base = slugifyTitle(title);
  return `${base}-${randomAlnum(6, randomSource)}`.slice(0, 64);
}

// ---------------------------------------------------------------------------
// Site file paths + media types
// ---------------------------------------------------------------------------

export function isSafePublishPath(path: string): boolean {
  if (typeof path !== 'string' || !path || path.length > 240) return false;
  if (path.startsWith('/') || path.includes('\\')) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  const segments = path.split('/');
  if (segments.length === 0 || segments.length > 8) return false;
  for (const segment of segments) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment)) return false;
    if (segment === '.' || segment === '..') return false;
  }
  return true;
}

export function extensionForPublishPath(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function mediaTypeForPublishPath(path: string): string | null {
  return PUBLISH_EXTENSION_MEDIA_TYPES[extensionForPublishPath(path)] ?? null;
}

/**
 * Decodes a raw URL path below the publication slug into a safe relative
 * file path. Returns null for traversal, encoded separators, backslashes,
 * control characters, or any segment outside the safe export-path alphabet.
 * An empty path or trailing slash resolves to `index.html`.
 */
export function resolveSafeSitePath(rawPath: string): string | null {
  if (typeof rawPath !== 'string') return null;
  if (rawPath.length > 512) return null;
  if (rawPath.includes('\\') || rawPath.includes('\0')) return null;
  let raw = rawPath;
  if (raw.startsWith('/')) raw = raw.slice(1);
  if (raw === '') return 'index.html';
  const trailingSlash = raw.endsWith('/');
  if (trailingSlash) raw = raw.slice(0, -1);
  if (raw === '') return 'index.html';
  const segments: string[] = [];
  for (const rawSegment of raw.split('/')) {
    if (!rawSegment) return null;
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    if (!segment || segment === '.' || segment === '..') return null;
    if (segment.includes('/') || segment.includes('\\')) return null;
    if (/[\u0000-\u001f\u007f]/.test(segment)) return null;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment)) return null;
    segments.push(segment);
  }
  const joined = segments.join('/');
  if (!isSafePublishPath(joined)) return null;
  return trailingSlash ? `${joined}/index.html` : joined;
}

// ---------------------------------------------------------------------------
// Bytes / base64 / hashing
// ---------------------------------------------------------------------------

export function utf8Encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

export function decodeBase64Strict(data: string): Uint8Array | null {
  if (typeof data !== 'string') return null;
  if (data.length === 0) return new Uint8Array(0);
  if (data.length % 4 !== 0) return null;
  if (!BASE64_PATTERN.test(data)) return null;
  try {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecodeBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    bytes as unknown as BufferSource,
  );
  const view = new Uint8Array(digest);
  return [...view].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256HexText(text: string): Promise<string> {
  return sha256HexBytes(utf8Encode(text));
}

// ---------------------------------------------------------------------------
// HMAC-SHA256 tokens (member links + password gate cookies)
// ---------------------------------------------------------------------------

function constantTimeEqual(a: string, b: string): boolean {
  const max = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < max; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

async function hmacSign(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    utf8Encode(secret) as unknown as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    utf8Encode(data) as unknown as BufferSource,
  );
  return base64UrlEncodeBytes(new Uint8Array(signature));
}

export interface MemberTokenPayload {
  v: 1;
  typ: 'member';
  pub: string;
  ws: string;
  uid: string;
  iat: number;
  exp: number;
}

export interface GateTokenPayload {
  v: 1;
  typ: 'gate';
  pub: string;
  iat: number;
  exp: number;
}

export interface TokenOptions {
  secret: string;
  nowMs: number;
  ttlSeconds: number;
}

export async function issueMemberToken(
  options: TokenOptions & {
    publicationId: string;
    workspaceId: string;
    userId: string;
  },
): Promise<string> {
  if (!options.secret) throw new Error('missing_token_secret');
  const iat = Math.floor(options.nowMs / 1000);
  const payload: MemberTokenPayload = {
    v: 1,
    typ: 'member',
    pub: options.publicationId,
    ws: options.workspaceId,
    uid: options.userId,
    iat,
    exp: iat + Math.max(1, Math.floor(options.ttlSeconds)),
  };
  const encoded = base64UrlEncodeBytes(utf8Encode(JSON.stringify(payload)));
  const signature = await hmacSign(options.secret, `member.${encoded}`);
  return `${encoded}.${signature}`;
}

export async function verifyMemberToken(
  token: unknown,
  options: { secret: string; nowMs: number; publicationId: string; workspaceId: string },
): Promise<MemberTokenPayload | null> {
  if (!options.secret || typeof token !== 'string' || token.length > 2048) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const encoded = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!encoded || !signature) return null;
  let expected: string;
  try {
    expected = await hmacSign(options.secret, `member.${encoded}`);
  } catch {
    return null;
  }
  if (!constantTimeEqual(signature, expected)) return null;
  const bytes = base64UrlDecodeBytes(encoded);
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(bytes)) as unknown;
  } catch {
    return null;
  }
  const record = asRecord(parsed);
  if (!record) return null;
  if (record.v !== 1 || record.typ !== 'member') return null;
  if (typeof record.pub !== 'string' || typeof record.ws !== 'string') return null;
  if (typeof record.uid !== 'string' || !record.uid) return null;
  if (record.pub !== options.publicationId || record.ws !== options.workspaceId) return null;
  if (typeof record.exp !== 'number' || !Number.isFinite(record.exp)) return null;
  const nowSec = Math.floor(options.nowMs / 1000);
  if (record.exp <= nowSec) return null;
  if (typeof record.iat !== 'number' || !Number.isFinite(record.iat) || record.iat > nowSec + 300) {
    return null;
  }
  return record as unknown as MemberTokenPayload;
}

export async function issueGateToken(
  options: TokenOptions & { publicationId: string },
): Promise<string> {
  if (!options.secret) throw new Error('missing_token_secret');
  const iat = Math.floor(options.nowMs / 1000);
  const payload: GateTokenPayload = {
    v: 1,
    typ: 'gate',
    pub: options.publicationId,
    iat,
    exp: iat + Math.max(1, Math.floor(options.ttlSeconds)),
  };
  const encoded = base64UrlEncodeBytes(utf8Encode(JSON.stringify(payload)));
  const signature = await hmacSign(options.secret, `gate.${encoded}`);
  return `${encoded}.${signature}`;
}

export async function verifyGateToken(
  token: unknown,
  options: { secret: string; nowMs: number; publicationId: string },
): Promise<GateTokenPayload | null> {
  if (!options.secret || typeof token !== 'string' || token.length > 2048) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const encoded = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!encoded || !signature) return null;
  let expected: string;
  try {
    expected = await hmacSign(options.secret, `gate.${encoded}`);
  } catch {
    return null;
  }
  if (!constantTimeEqual(signature, expected)) return null;
  const bytes = base64UrlDecodeBytes(encoded);
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(bytes)) as unknown;
  } catch {
    return null;
  }
  const record = asRecord(parsed);
  if (!record) return null;
  if (record.v !== 1 || record.typ !== 'gate') return null;
  if (record.pub !== options.publicationId) return null;
  if (typeof record.exp !== 'number' || !Number.isFinite(record.exp)) return null;
  const nowSec = Math.floor(options.nowMs / 1000);
  if (record.exp <= nowSec) return null;
  return record as unknown as GateTokenPayload;
}

// ---------------------------------------------------------------------------
// Snapshot validation (server-side manifest/path/content-type enforcement)
// ---------------------------------------------------------------------------

export interface ValidatedPublishFile {
  path: string;
  bytes: Uint8Array;
  byteLength: number;
  mediaType: string;
  sha256: string;
}

export interface CanonicalPublishManifest {
  schema: 1;
  generator: 'goosh-hosted-publish';
  title: string;
  description: string;
  fileCount: number;
  totalBytes: number;
  files: Array<{ path: string; bytes: number; mediaType: string; sha256: string }>;
}

export type SnapshotValidationResult =
  | {
      ok: true;
      files: ValidatedPublishFile[];
      manifest: CanonicalPublishManifest;
      totalBytes: number;
      fileCount: number;
      siteTitle: string;
      description: string;
    }
  | {
      ok: false;
      error: 'invalid_snapshot' | 'too_large';
      reason: string;
    };

export interface SnapshotValidationLimits {
  maxFiles: number;
  maxTotalBytes: number;
  maxFileBytes: number;
}

function fail(
  error: 'invalid_snapshot' | 'too_large',
  reason: string,
): SnapshotValidationResult {
  return { ok: false, error, reason };
}

/**
 * Validates the uploaded snapshot before anything is written. Enforces safe
 * relative paths, an extension/media-type allowlist, exact manifest path
 * agreement (when a static-site manifest is supplied), `index.html`
 * presence, and file/total size caps. Never trusts client media types.
 */
export async function validatePublishSnapshot(
  raw: unknown,
  limits: SnapshotValidationLimits,
  fallbackTitle = '',
  fallbackDescription = '',
): Promise<SnapshotValidationResult> {
  const snapshot = asRecord(raw);
  if (!snapshot) return fail('invalid_snapshot', 'missing_snapshot');
  const rawFiles = snapshot.files;
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    return fail('invalid_snapshot', 'missing_files');
  }
  if (rawFiles.length > limits.maxFiles) {
    return fail('too_large', 'too_many_files');
  }

  let siteTitle = fallbackTitle;
  let description = fallbackDescription;
  if (snapshot.siteTitle !== undefined) {
    if (typeof snapshot.siteTitle !== 'string' || snapshot.siteTitle.length > 160) {
      return fail('invalid_snapshot', 'invalid_site_title');
    }
    siteTitle = snapshot.siteTitle.trim() || siteTitle;
  }
  if (snapshot.description !== undefined) {
    if (typeof snapshot.description !== 'string' || snapshot.description.length > 1000) {
      return fail('invalid_snapshot', 'invalid_description');
    }
    description = snapshot.description.trim() || description;
  }

  const files: ValidatedPublishFile[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  for (const rawFile of rawFiles) {
    const file = asRecord(rawFile);
    if (!file) return fail('invalid_snapshot', 'invalid_file');
    const path = file.path;
    if (typeof path !== 'string' || !isSafePublishPath(path)) {
      return fail('invalid_snapshot', 'unsafe_path');
    }
    if (seen.has(path)) return fail('invalid_snapshot', 'duplicate_path');
    seen.add(path);
    const mediaType = mediaTypeForPublishPath(path);
    if (!mediaType) return fail('invalid_snapshot', 'disallowed_type');
    const encoding = file.encoding;
    const data = file.data;
    if (encoding !== 'utf8' && encoding !== 'base64') {
      return fail('invalid_snapshot', 'invalid_encoding');
    }
    if (typeof data !== 'string') return fail('invalid_snapshot', 'invalid_encoding');
    let bytes: Uint8Array;
    if (encoding === 'utf8') {
      if (data.length > limits.maxFileBytes * 2 + 1024) {
        return fail('too_large', 'file_too_large');
      }
      bytes = utf8Encode(data);
    } else {
      if (data.length > Math.ceil(limits.maxFileBytes / 3) * 4 + 8) {
        return fail('too_large', 'file_too_large');
      }
      const decoded = decodeBase64Strict(data);
      if (!decoded) return fail('invalid_snapshot', 'invalid_encoding');
      bytes = decoded;
    }
    if (bytes.byteLength > limits.maxFileBytes) {
      return fail('too_large', 'file_too_large');
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > limits.maxTotalBytes) {
      return fail('too_large', 'total_too_large');
    }
    files.push({
      path,
      bytes,
      byteLength: bytes.byteLength,
      mediaType,
      sha256: await sha256HexBytes(bytes),
    });
  }
  if (!seen.has('index.html')) return fail('invalid_snapshot', 'missing_index');

  // When the static-site manifest is supplied, its file paths, sizes, and
  // media types must match the uploaded snapshot exactly.
  if (snapshot.manifest !== undefined && snapshot.manifest !== null) {
    const manifest = asRecord(snapshot.manifest);
    if (!manifest || !Array.isArray(manifest.files)) {
      return fail('invalid_snapshot', 'manifest_mismatch');
    }
    const byPath = new Map(files.map((file) => [file.path, file]));
    const manifestPaths = new Set<string>();
    if (manifest.files.length !== files.length) {
      return fail('invalid_snapshot', 'manifest_mismatch');
    }
    for (const rawEntry of manifest.files) {
      const entry = asRecord(rawEntry);
      if (!entry || typeof entry.path !== 'string') {
        return fail('invalid_snapshot', 'manifest_mismatch');
      }
      if (manifestPaths.has(entry.path)) {
        return fail('invalid_snapshot', 'manifest_mismatch');
      }
      manifestPaths.add(entry.path);
      const matched = byPath.get(entry.path);
      if (!matched) return fail('invalid_snapshot', 'manifest_mismatch');
      if (entry.bytes !== undefined && entry.bytes !== matched.byteLength) {
        return fail('invalid_snapshot', 'manifest_mismatch');
      }
      if (entry.mediaType !== undefined && entry.mediaType !== matched.mediaType) {
        return fail('invalid_snapshot', 'manifest_mismatch');
      }
    }
    if (manifestPaths.size !== byPath.size) {
      return fail('invalid_snapshot', 'manifest_mismatch');
    }
    if (typeof manifest.title === 'string' && manifest.title.trim() && !siteTitle) {
      siteTitle = manifest.title.trim().slice(0, 160);
    }
    if (typeof manifest.description === 'string' && manifest.description.trim() && !description) {
      description = manifest.description.trim().slice(0, 1000);
    }
  }

  const sortedFiles = [...files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const manifest: CanonicalPublishManifest = {
    schema: 1,
    generator: 'goosh-hosted-publish',
    title: siteTitle,
    description,
    fileCount: sortedFiles.length,
    totalBytes,
    files: sortedFiles.map((file) => ({
      path: file.path,
      bytes: file.byteLength,
      mediaType: file.mediaType,
      sha256: file.sha256,
    })),
  };
  return {
    ok: true,
    files: sortedFiles,
    manifest,
    totalBytes,
    fileCount: sortedFiles.length,
    siteTitle,
    description,
  };
}

/** Validates and bounds the optional source selection metadata (ids only). */
export function validateSourceIds(
  raw: unknown,
  maxCount: number,
): { ok: true; ids: string[] } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, ids: [] };
  if (!Array.isArray(raw)) return { ok: false };
  if (raw.length > maxCount) return { ok: false };
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') return { ok: false };
    const value = item.trim();
    if (!value || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) {
      return { ok: false };
    }
    if (seen.has(value)) continue;
    seen.add(value);
    ids.push(value);
  }
  return { ok: true, ids };
}

export function publicSiteUrl(config: PublishConfig, slug: string): string {
  if (config.publicBaseUrl) return `${config.publicBaseUrl}/${slug}/`;
  return `${config.supabaseUrl}/functions/v1/pub-site/${slug}/`;
}

export function publicSitePath(slug: string): string {
  return `/functions/v1/pub-site/${slug}/`;
}

/** Cookie Path scoping gate/member cookies to one publication URL subtree. */
export function gateCookiePath(slug: string): string {
  return `/functions/v1/pub-site/${slug}`;
}
