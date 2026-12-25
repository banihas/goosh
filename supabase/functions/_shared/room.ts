// Pure helpers and configuration for Goosh live co-reading rooms (Phase 8c):
// env/limit parsing, sanitizers, error mapping, and room cap/rate constants.
// Snapshot validation lives in `room_snapshot.ts`; crypto in `room_crypto.ts`.

export const ROOM_HIGHLIGHT_COLORS = ['amber', 'rose', 'teal', 'violet'] as const;
export type RoomHighlightColor = (typeof ROOM_HIGHLIGHT_COLORS)[number];

export const DEFAULT_ROOM_LIMITS = {
  maxBodyBytes: 3 * 1024 * 1024,
  maxSnapshotBytes: 2 * 1024 * 1024,
  maxBlocks: 5000,
  maxWords: 100000,
  maxChapters: 500,
  maxBlockChars: 12000,
  maxTitleLength: 200,
  maxSourceLabelLength: 200,
  maxDisplayNameLength: 40,
  maxGuestsPerRoom: 25,
  maxOpenRoomsPerHost: 5,
  maxHighlightsPerRoom: 500,
  maxCommentsPerRoom: 500,
  highlightRateLimit: 20,
  highlightRateWindowSeconds: 60,
  commentRateLimit: 10,
  commentRateWindowSeconds: 60,
  joinRateLimit: 40,
  joinRateWindowSeconds: 600,
  stateRateLimit: 240,
  stateRateWindowSeconds: 60,
  defaultRoomTtlHours: 12,
  minRoomTtlHours: 1,
  maxRoomTtlHours: 48,
  guestTokenTtlHours: 4,
  maxQuoteLength: 2000,
  maxNoteLength: 1000,
  maxCommentLength: 2000,
  maxCommentQuoteLength: 1000,
} as const;

export interface RoomConfig {
  supabaseUrl: string;
  supabaseAnonKey?: string;
  supabaseServiceRoleKey: string;
  tokenSecret: string;
  channelSecret: string;
  maxBodyBytes: number;
  maxSnapshotBytes: number;
  maxBlocks: number;
  maxWords: number;
  maxChapters: number;
  maxBlockChars: number;
  maxTitleLength: number;
  maxSourceLabelLength: number;
  maxDisplayNameLength: number;
  maxGuestsPerRoom: number;
  maxOpenRoomsPerHost: number;
  maxHighlightsPerRoom: number;
  maxCommentsPerRoom: number;
  highlightRateLimit: number;
  highlightRateWindowSeconds: number;
  commentRateLimit: number;
  commentRateWindowSeconds: number;
  joinRateLimit: number;
  joinRateWindowSeconds: number;
  stateRateLimit: number;
  stateRateWindowSeconds: number;
  defaultRoomTtlHours: number;
  guestTokenTtlHours: number;
  maxQuoteLength: number;
  maxNoteLength: number;
  maxCommentLength: number;
  maxCommentQuoteLength: number;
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

export function parseRoomConfig(
  env: Record<string, string | undefined>,
): RoomConfig {
  const minTtl = DEFAULT_ROOM_LIMITS.minRoomTtlHours;
  const maxTtl = readIntEnv(
    env,
    'GOOSH_ROOM_MAX_TTL_HOURS',
    DEFAULT_ROOM_LIMITS.maxRoomTtlHours,
    minTtl,
    7 * 24,
  );
  const defaultTtl = readIntEnv(
    env,
    'GOOSH_ROOM_DEFAULT_TTL_HOURS',
    DEFAULT_ROOM_LIMITS.defaultRoomTtlHours,
    minTtl,
    maxTtl,
  );
  return {
    supabaseUrl: readEnv(env, 'SUPABASE_URL').replace(/\/+$/, ''),
    supabaseAnonKey: readEnv(env, 'SUPABASE_ANON_KEY') || undefined,
    supabaseServiceRoleKey: readEnv(env, 'SUPABASE_SERVICE_ROLE_KEY'),
    tokenSecret: readEnv(env, 'GOOSH_ROOM_TOKEN_SECRET'),
    channelSecret: readEnv(env, 'GOOSH_ROOM_CHANNEL_SECRET'),
    maxBodyBytes: readIntEnv(
      env,
      'GOOSH_ROOM_MAX_BODY_BYTES',
      DEFAULT_ROOM_LIMITS.maxBodyBytes,
      1024,
      8 * 1024 * 1024,
    ),
    maxSnapshotBytes: readIntEnv(
      env,
      'GOOSH_ROOM_MAX_SNAPSHOT_BYTES',
      DEFAULT_ROOM_LIMITS.maxSnapshotBytes,
      1024,
      2097152,
    ),
    maxBlocks: readIntEnv(
      env,
      'GOOSH_ROOM_MAX_BLOCKS',
      DEFAULT_ROOM_LIMITS.maxBlocks,
      1,
      5000,
    ),
    maxWords: readIntEnv(
      env,
      'GOOSH_ROOM_MAX_WORDS',
      DEFAULT_ROOM_LIMITS.maxWords,
      1,
      200000,
    ),
    maxChapters: DEFAULT_ROOM_LIMITS.maxChapters,
    maxBlockChars: DEFAULT_ROOM_LIMITS.maxBlockChars,
    maxTitleLength: DEFAULT_ROOM_LIMITS.maxTitleLength,
    maxSourceLabelLength: DEFAULT_ROOM_LIMITS.maxSourceLabelLength,
    maxDisplayNameLength: DEFAULT_ROOM_LIMITS.maxDisplayNameLength,
    maxGuestsPerRoom: readIntEnv(
      env,
      'GOOSH_ROOM_MAX_GUESTS',
      DEFAULT_ROOM_LIMITS.maxGuestsPerRoom,
      1,
      100,
    ),
    maxOpenRoomsPerHost: readIntEnv(
      env,
      'GOOSH_ROOM_MAX_OPEN_PER_HOST',
      DEFAULT_ROOM_LIMITS.maxOpenRoomsPerHost,
      1,
      50,
    ),
    maxHighlightsPerRoom: readIntEnv(
      env,
      'GOOSH_ROOM_MAX_HIGHLIGHTS',
      DEFAULT_ROOM_LIMITS.maxHighlightsPerRoom,
      1,
      5000,
    ),
    maxCommentsPerRoom: readIntEnv(
      env,
      'GOOSH_ROOM_MAX_COMMENTS',
      DEFAULT_ROOM_LIMITS.maxCommentsPerRoom,
      1,
      5000,
    ),
    highlightRateLimit: readIntEnv(
      env,
      'GOOSH_ROOM_HIGHLIGHT_RATE_LIMIT',
      DEFAULT_ROOM_LIMITS.highlightRateLimit,
      1,
      500,
    ),
    highlightRateWindowSeconds: DEFAULT_ROOM_LIMITS.highlightRateWindowSeconds,
    commentRateLimit: readIntEnv(
      env,
      'GOOSH_ROOM_COMMENT_RATE_LIMIT',
      DEFAULT_ROOM_LIMITS.commentRateLimit,
      1,
      200,
    ),
    commentRateWindowSeconds: DEFAULT_ROOM_LIMITS.commentRateWindowSeconds,
    joinRateLimit: readIntEnv(
      env,
      'GOOSH_ROOM_JOIN_RATE_LIMIT',
      DEFAULT_ROOM_LIMITS.joinRateLimit,
      1,
      500,
    ),
    joinRateWindowSeconds: DEFAULT_ROOM_LIMITS.joinRateWindowSeconds,
    stateRateLimit: readIntEnv(
      env,
      'GOOSH_ROOM_STATE_RATE_LIMIT',
      DEFAULT_ROOM_LIMITS.stateRateLimit,
      1,
      2000,
    ),
    stateRateWindowSeconds: DEFAULT_ROOM_LIMITS.stateRateWindowSeconds,
    defaultRoomTtlHours: defaultTtl,
    guestTokenTtlHours: readIntEnv(
      env,
      'GOOSH_ROOM_GUEST_TOKEN_TTL_HOURS',
      DEFAULT_ROOM_LIMITS.guestTokenTtlHours,
      1,
      12,
    ),
    maxQuoteLength: DEFAULT_ROOM_LIMITS.maxQuoteLength,
    maxNoteLength: DEFAULT_ROOM_LIMITS.maxNoteLength,
    maxCommentLength: DEFAULT_ROOM_LIMITS.maxCommentLength,
    maxCommentQuoteLength: DEFAULT_ROOM_LIMITS.maxCommentQuoteLength,
  };
}

export function roomSecretsConfigured(config: RoomConfig): boolean {
  return Boolean(config.tokenSecret && config.channelSecret);
}

// ---------------------------------------------------------------------------
// Error codes + HTTP status mapping
// ---------------------------------------------------------------------------

export type RoomErrorCode =
  | 'unauthorized'
  | 'guest_required'
  | 'guest_revoked'
  | 'host_required'
  | 'not_member'
  | 'forbidden'
  | 'invite_invalid'
  | 'invite_expired'
  | 'room_closed'
  | 'room_expired'
  | 'host_inactive'
  | 'view_only'
  | 'rate_limited'
  | 'room_full'
  | 'cap_reached'
  | 'invalid_input'
  | 'invalid_display_name'
  | 'invalid_snapshot'
  | 'invalid_title'
  | 'invalid_source'
  | 'payload_too_large'
  | 'not_found'
  | 'not_configured'
  | 'storage_error';

export function roomErrorStatus(code: RoomErrorCode): number {
  switch (code) {
    case 'unauthorized':
    case 'guest_required':
      return 401;
    case 'guest_revoked':
    case 'host_required':
    case 'not_member':
    case 'forbidden':
    case 'host_inactive':
    case 'view_only':
      return 403;
    case 'invite_invalid':
    case 'not_found':
      return 404;
    case 'invite_expired':
    case 'room_closed':
    case 'room_expired':
      return 410;
    case 'room_full':
    case 'cap_reached':
      return 409;
    case 'rate_limited':
      return 429;
    case 'payload_too_large':
      return 413;
    case 'not_configured':
      return 500;
    case 'storage_error':
      return 503;
    default:
      return 400;
  }
}

const SQL_ERROR_MAP: Record<string, RoomErrorCode> = {
  invalid_parent: 'invalid_input',
  invalid_input: 'invalid_input',
  room_full: 'room_full',
  cap_reached: 'cap_reached',
  rate_limited: 'rate_limited',
  check_violation: 'invalid_input',
};

export function mapRoomSqlError(raw: string): RoomErrorCode | null {
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  return SQL_ERROR_MAP[key] ?? null;
}

// ---------------------------------------------------------------------------
// Sanitizers (plain text; rendering escapes)
// ---------------------------------------------------------------------------

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Mirrors `public.sanitize_display_name`: strip tags/brackets and controls. */
export function sanitizeDisplayName(raw: string): string {
  return collapseWhitespace(
    raw
      .replace(/<[^>]*>/g, '')
      .replace(/[<>]/g, '')
      .replace(/[\u0000-\u001f\u007f]/g, ' '),
  );
}

export function normalizeDisplayName(
  raw: unknown,
  maxLength: number = DEFAULT_ROOM_LIMITS.maxDisplayNameLength,
): { ok: true; name: string } | { ok: false } {
  if (typeof raw !== 'string') return { ok: false };
  if (raw.length === 0 || raw.length > 200) return { ok: false };
  // Reject rather than strip control characters (newlines, NUL, etc.).
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false };
  const name = sanitizeDisplayName(raw);
  if (name.length < 1 || name.length > maxLength) return { ok: false };
  return { ok: true, name };
}

export function sanitizeRoomTitle(
  raw: unknown,
  maxLength: number = DEFAULT_ROOM_LIMITS.maxTitleLength,
): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length > maxLength * 4) return null;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) return null;
  const title = collapseWhitespace(
    raw
      .replace(/<[^>]*>/g, '')
      .replace(/[<>]/g, '')
      .replace(/[\u0000-\u001f\u007f]/g, ' '),
  );
  if (title.length < 1 || title.length > maxLength) return null;
  return title;
}

/**
 * A safe display-only source label. Rejects path separators/control chars so
 * local filesystem paths are never uploaded to a room.
 */
export function sanitizeSourceLabel(
  raw: unknown,
  maxLength: number = DEFAULT_ROOM_LIMITS.maxSourceLabelLength,
): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > maxLength * 4) return null;
  if (/[\\/]/.test(raw) || /\.\./.test(raw)) return null;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  const label = collapseWhitespace(
    raw.replace(/<[^>]*>/g, '').replace(/[<>]/g, ''),
  );
  if (label.length < 1 || label.length > maxLength) return null;
  return label;
}

export function isValidBlockId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 120 &&
    !/\s/.test(value) &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function hasExactKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(record);
  const allowed = new Set([...required, ...optional]);
  for (const key of keys) {
    if (!allowed.has(key)) return false;
  }
  for (const key of required) {
    if (!(key in record)) return false;
  }
  return true;
}

export function isValidHighlightColor(value: unknown): value is RoomHighlightColor {
  return (
    typeof value === 'string' &&
    (ROOM_HIGHLIGHT_COLORS as readonly string[]).includes(value)
  );
}

export function cleanMultilineText(
  raw: unknown,
  opts: { maxLength: number; minLength?: number; allowEmpty?: boolean },
): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.replace(/\r\n?/g, '\n');
  if (
    normalized.length > opts.maxLength * 4 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalized)
  ) {
    return null;
  }
  const trimmed = normalized.trim();
  const min = opts.allowEmpty ? 0 : (opts.minLength ?? 1);
  if (trimmed.length < min || trimmed.length > opts.maxLength) return null;
  return trimmed;
}

export function normalizeCommentBody(
  raw: unknown,
  maxLength: number = DEFAULT_ROOM_LIMITS.maxCommentLength,
): string | null {
  return cleanMultilineText(raw, { maxLength, minLength: 1 });
}

export function normalizeOptionalText(
  raw: unknown,
  maxLength: number,
): { ok: true; value: string } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: '' };
  if (typeof raw !== 'string') return { ok: false };
  const normalized = raw.replace(/\r\n?/g, '\n');
  if (
    normalized.length > maxLength ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalized)
  ) {
    return { ok: false };
  }
  return { ok: true, value: normalized };
}

// ---------------------------------------------------------------------------
// Rate-limit actor keys
// ---------------------------------------------------------------------------

export function userActorKey(userId: string): string {
  return `user:${userId}`;
}

export function guestActorKey(guestId: string): string {
  return `guest:${guestId}`;
}

export function roomActorKey(roomId: string): string {
  return `room:${roomId}`;
}

export function inviteActorKey(tokenHash: string): string {
  return `invite:${tokenHash.slice(0, 32)}`;
}
