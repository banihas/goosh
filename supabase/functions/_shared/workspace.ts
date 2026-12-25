// Pure helpers and configuration for Goosh shared workspaces (Phase 8a):
// env/limit parsing, names/email validation, invite token generation (raw
// 256-bit base64url token + SHA-256 hex hash only), and SQL error mapping.
// No I/O here; `workspace_handlers.ts` wires Supabase REST/RPCs.

export const WORKSPACE_ROLES = ['owner', 'editor', 'commenter', 'viewer'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const INVITABLE_ROLES = ['editor', 'commenter', 'viewer'] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export const DEFAULT_WORKSPACE_LIMITS = {
  maxBodyBytes: 16 * 1024,
  maxNameLength: 80,
  maxDisplayNameLength: 60,
  defaultInviteExpiryHours: 168,
  minInviteExpiryHours: 1,
  maxInviteExpiryHours: 720,
  maxOwnedSharedWorkspaces: 10,
  maxMembers: 50,
  maxPendingInvites: 20,
} as const;

export interface WorkspaceConfig {
  supabaseUrl: string;
  supabaseAnonKey?: string;
  supabaseServiceRoleKey: string;
  maxBodyBytes: number;
  maxNameLength: number;
  maxDisplayNameLength: number;
  defaultInviteExpiryHours: number;
  minInviteExpiryHours: number;
  maxInviteExpiryHours: number;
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

export function parseWorkspaceConfig(
  env: Record<string, string | undefined>,
): WorkspaceConfig {
  const minExpiry = readIntEnv(
    env,
    'GOOSH_COLLAB_MIN_INVITE_EXPIRY_HOURS',
    DEFAULT_WORKSPACE_LIMITS.minInviteExpiryHours,
    1,
    24 * 30,
  );
  const maxExpiry = readIntEnv(
    env,
    'GOOSH_COLLAB_MAX_INVITE_EXPIRY_HOURS',
    DEFAULT_WORKSPACE_LIMITS.maxInviteExpiryHours,
    minExpiry,
    24 * 90,
  );
  const defaultExpiry = readIntEnv(
    env,
    'GOOSH_COLLAB_DEFAULT_INVITE_EXPIRY_HOURS',
    DEFAULT_WORKSPACE_LIMITS.defaultInviteExpiryHours,
    minExpiry,
    maxExpiry,
  );
  return {
    supabaseUrl: readEnv(env, 'SUPABASE_URL').replace(/\/+$/, ''),
    supabaseAnonKey: readEnv(env, 'SUPABASE_ANON_KEY') || undefined,
    supabaseServiceRoleKey: readEnv(env, 'SUPABASE_SERVICE_ROLE_KEY'),
    maxBodyBytes: readIntEnv(
      env,
      'GOOSH_COLLAB_MAX_BODY_BYTES',
      DEFAULT_WORKSPACE_LIMITS.maxBodyBytes,
      512,
      256 * 1024,
    ),
    maxNameLength: DEFAULT_WORKSPACE_LIMITS.maxNameLength,
    maxDisplayNameLength: DEFAULT_WORKSPACE_LIMITS.maxDisplayNameLength,
    defaultInviteExpiryHours: defaultExpiry,
    minInviteExpiryHours: minExpiry,
    maxInviteExpiryHours: maxExpiry,
  };
}

export type WorkspaceErrorCode =
  | 'unauthorized'
  | 'collab_required'
  | 'host_inactive'
  | 'not_member'
  | 'owner_required'
  | 'not_found'
  | 'member_not_found'
  | 'invite_invalid'
  | 'invite_expired'
  | 'invite_revoked'
  | 'invite_used'
  | 'email_mismatch'
  | 'member_cap_reached'
  | 'pending_invite_cap_reached'
  | 'workspace_cap_reached'
  | 'last_owner'
  | 'personal_workspace'
  | 'publications_exist'
  | 'rate_limited'
  | 'invalid_name'
  | 'invalid_role'
  | 'invalid_email'
  | 'invalid_expiry'
  | 'invalid_token'
  | 'invalid_display_name'
  | 'invalid_payload'
  | 'invalid_workspace'
  | 'invalid_user'
  | 'payload_too_large'
  | 'storage_error';

const SQL_ERROR_MAP: Record<string, WorkspaceErrorCode> = {
  not_authenticated: 'unauthorized',
  invalid_name: 'invalid_name',
  collab_required: 'collab_required',
  workspace_cap_reached: 'workspace_cap_reached',
  rate_limited: 'rate_limited',
  invalid_role: 'invalid_role',
  personal_workspace: 'personal_workspace',
  workspace_not_found: 'not_found',
  not_owner: 'owner_required',
  host_inactive: 'host_inactive',
  member_not_found: 'member_not_found',
  last_owner: 'last_owner',
  invite_invalid: 'invite_invalid',
  invite_revoked: 'invite_revoked',
  invite_used: 'invite_used',
  invite_expired: 'invite_expired',
  email_mismatch: 'email_mismatch',
  member_cap_reached: 'member_cap_reached',
  pending_invite_cap_reached: 'pending_invite_cap_reached',
  publications_exist: 'publications_exist',
  invalid_email: 'invalid_email',
  invalid_expiry: 'invalid_expiry',
  invalid_display_name: 'invalid_display_name',
};

/** Maps whitelisted SQL exception messages to safe API error codes. */
export function mapSqlError(raw: string): WorkspaceErrorCode | null {
  const key = raw.trim();
  if (!key) return null;
  return SQL_ERROR_MAP[key] ?? null;
}

export function errorStatus(code: WorkspaceErrorCode): number {
  switch (code) {
    case 'unauthorized':
      return 401;
    case 'collab_required':
    case 'host_inactive':
    case 'not_member':
    case 'owner_required':
    case 'email_mismatch':
      return 403;
    case 'not_found':
    case 'member_not_found':
      return 404;
    case 'workspace_cap_reached':
    case 'member_cap_reached':
    case 'pending_invite_cap_reached':
    case 'last_owner':
    case 'publications_exist':
    case 'invite_used':
      return 409;
    case 'rate_limited':
      return 429;
    case 'payload_too_large':
      return 413;
    case 'storage_error':
      return 500;
    case 'invite_invalid':
    case 'invite_expired':
    case 'invite_revoked':
    case 'personal_workspace':
    case 'invalid_name':
    case 'invalid_role':
    case 'invalid_email':
    case 'invalid_expiry':
    case 'invalid_token':
    case 'invalid_display_name':
    case 'invalid_payload':
    case 'invalid_workspace':
    case 'invalid_user':
      return 400;
    default:
      return 400;
  }
}

export function isUuid(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.trim())
  );
}

export function isWorkspaceRole(raw: unknown): raw is WorkspaceRole {
  return typeof raw === 'string' && (WORKSPACE_ROLES as readonly string[]).includes(raw);
}

export function isInvitableRole(raw: unknown): raw is InvitableRole {
  return typeof raw === 'string' && (INVITABLE_ROLES as readonly string[]).includes(raw);
}

/** Strip HTML tags/angle brackets and control characters, collapse spaces. */
export function sanitizePlainText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeDisplayName(raw: unknown, maxLength = 60): string | null {
  if (typeof raw !== 'string') return null;
  const clean = sanitizePlainText(raw);
  if (clean.length < 1 || clean.length > maxLength) return null;
  return clean;
}

export function normalizeWorkspaceName(raw: unknown, maxLength = 80): string | null {
  if (typeof raw !== 'string') return null;
  const clean = sanitizePlainText(raw);
  if (clean.length < 1 || clean.length > maxLength) return null;
  return clean;
}

export function normalizeEmail(raw: unknown): { ok: true; email: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, email: null };
  if (typeof raw !== 'string') return { ok: false };
  const email = raw.trim().toLowerCase();
  if (!email) return { ok: true, email: null };
  if (
    email.length < 3 ||
    email.length > 254 ||
    !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)
  ) {
    return { ok: false };
  }
  return { ok: true, email };
}

export function parseExpiryHours(
  raw: unknown,
  config: WorkspaceConfig,
): number | null {
  if (raw === undefined || raw === null) return config.defaultInviteExpiryHours;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (!Number.isInteger(raw)) return null;
  if (raw < config.minInviteExpiryHours || raw > config.maxInviteExpiryHours) {
    return null;
  }
  return raw;
}

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlEncode(bytes: Uint8Array): string {
  let output = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    output += BASE64URL_ALPHABET[(triple >> 18) & 0x3f];
    output += BASE64URL_ALPHABET[(triple >> 12) & 0x3f];
    if (i + 1 < bytes.length) output += BASE64URL_ALPHABET[(triple >> 6) & 0x3f];
    if (i + 2 < bytes.length) output += BASE64URL_ALPHABET[triple & 0x3f];
    i += 3;
  }
  return output;
}

/** 32 random bytes -> 43-character base64url token (256 bits of entropy). */
export function generateInviteToken(
  randomBytes?: (length: number) => Uint8Array,
): { token: string; bytes: Uint8Array } {
  const bytes = randomBytes
    ? randomBytes(32)
    : (() => {
        const out = new Uint8Array(32);
        globalThis.crypto.getRandomValues(out);
        return out;
      })();
  if (bytes.length !== 32) {
    throw new Error('invite token requires 32 random bytes');
  }
  const token = base64UrlEncode(bytes);
  if (!isInviteTokenFormat(token)) {
    throw new Error('generated invite token failed format check');
  }
  return { token, bytes };
}

export function isInviteTokenFormat(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{43}$/.test(raw);
}

const HEX = '0123456789abcdef';

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const value = bytes[i]!;
    out += HEX[value >> 4] + HEX[value & 0x0f];
  }
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function hashInviteToken(token: string): Promise<string> {
  return sha256Hex(token);
}

