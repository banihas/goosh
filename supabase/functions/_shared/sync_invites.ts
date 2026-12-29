// Pure helpers and configuration for invite-only cloud sync admin endpoints.
// No I/O here; `sync_invite_handlers.ts` wires Supabase Auth/REST/RPCs.

export const DEFAULT_SYNC_INVITE_LIMITS = {
  maxBodyBytes: 4096,
} as const;

export interface SyncInviteConfig {
  supabaseUrl: string;
  supabaseAnonKey?: string;
  supabaseServiceRoleKey: string;
  maxBodyBytes: number;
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

export function parseSyncInviteConfig(
  env: Record<string, string | undefined>,
): SyncInviteConfig {
  return {
    supabaseUrl: readEnv(env, 'SUPABASE_URL').replace(/\/+$/, ''),
    supabaseAnonKey: readEnv(env, 'SUPABASE_ANON_KEY') || undefined,
    supabaseServiceRoleKey: readEnv(env, 'SUPABASE_SERVICE_ROLE_KEY'),
    maxBodyBytes: readIntEnv(
      env,
      'GOOSH_SYNC_INVITE_MAX_BODY_BYTES',
      DEFAULT_SYNC_INVITE_LIMITS.maxBodyBytes,
      256,
      16 * 1024,
    ),
  };
}

export type SyncInviteErrorCode =
  | 'unauthorized'
  | 'admin_required'
  | 'invalid_email'
  | 'admin_protected'
  | 'invite_not_found'
  | 'last_sync_admin'
  | 'invalid_payload'
  | 'payload_too_large'
  | 'rate_limited'
  | 'storage_error';

const SQL_ERROR_MAP: Record<string, SyncInviteErrorCode> = {
  not_authenticated: 'unauthorized',
  admin_required: 'admin_required',
  invalid_email: 'invalid_email',
  admin_protected: 'admin_protected',
  last_sync_admin: 'last_sync_admin',
  invite_not_found: 'invite_not_found',
  rate_limited: 'rate_limited',
};

export function mapSyncInviteSqlError(raw: string): SyncInviteErrorCode | null {
  const key = raw.trim();
  if (!key) return null;
  return SQL_ERROR_MAP[key] ?? null;
}

export function syncInviteErrorStatus(code: SyncInviteErrorCode): number {
  switch (code) {
    case 'unauthorized':
      return 401;
    case 'admin_required':
      return 403;
    case 'invite_not_found':
      return 404;
    case 'admin_protected':
    case 'last_sync_admin':
      return 409;
    case 'rate_limited':
      return 429;
    case 'payload_too_large':
      return 413;
    case 'storage_error':
      return 500;
    case 'invalid_email':
    case 'invalid_payload':
    default:
      return 400;
  }
}

export function normalizeSyncEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (
    email.length < 3 ||
    email.length > 254 ||
    !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)
  ) {
    return null;
  }
  return email;
}

export function isValidSyncEmail(raw: unknown): raw is string {
  return normalizeSyncEmail(raw) !== null;
}
