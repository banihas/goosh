// Server-side handlers for admin-only cloud sync invite management.
// Edge functions authenticate the caller with their Supabase user JWT and then
// call service-role-only RPCs that re-check admin status. Non-admins can never
// list, add, or revoke invites; allowlist/admin tables are not client-readable.

import {
  authenticateRequest,
  readJson,
  serviceHeaders,
} from './supabase_rest.ts';
import {
  mapSyncInviteSqlError,
  normalizeSyncEmail,
  syncInviteErrorStatus,
  type SyncInviteConfig,
  type SyncInviteErrorCode,
} from './sync_invites.ts';

export interface HttpResult {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

export interface SyncInviteHandlerInput {
  authorization: string | null;
  bodyText: string;
  config: SyncInviteConfig;
  nowMs?: number;
  fetchImpl?: typeof fetch;
}

type JsonRecord = Record<string, unknown>;

class SyncInviteRestError extends Error {
  readonly status: number;
  readonly sqlMessage: string;

  constructor(status: number, sqlMessage = '') {
    super(`sync_invite_rest_${status}`);
    this.name = 'SyncInviteRestError';
    this.status = status;
    this.sqlMessage = sqlMessage;
  }
}

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function errorResult(code: SyncInviteErrorCode): HttpResult {
  return {
    status: syncInviteErrorStatus(code),
    body: { error: code },
  };
}

function resultFromError(error: unknown): HttpResult {
  if (error instanceof SyncInviteRestError) {
    const mapped = mapSyncInviteSqlError(error.sqlMessage);
    if (mapped) return errorResult(mapped);
  }
  return errorResult('storage_error');
}

function payloadTooLarge(input: SyncInviteHandlerInput): boolean {
  return new TextEncoder().encode(input.bodyText).length > input.config.maxBodyBytes;
}

function parseBody(
  bodyText: string,
  allowEmpty: boolean,
): JsonRecord | null {
  if (!bodyText.trim()) return allowEmpty ? {} : null;
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    return asRecord(parsed);
  } catch {
    return null;
  }
}

async function requireUser(
  input: SyncInviteHandlerInput,
  fetchImpl: typeof fetch,
):
  Promise<
    | { ok: true; user: { id: string; email: string } }
    | { ok: false; response: HttpResult }
  > {
  const user = await authenticateRequest(
    input.authorization,
    input.config,
    fetchImpl,
  );
  if (!user) return { ok: false, response: errorResult('unauthorized') };
  return { ok: true, user };
}

async function callRpc<T>(
  config: SyncInviteConfig,
  name: string,
  args: JsonRecord,
  fetchImpl: typeof fetch,
): Promise<T> {
  if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
    throw new SyncInviteRestError(500);
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `${config.supabaseUrl}/rest/v1/rpc/${name}`,
      {
        method: 'POST',
        headers: serviceHeaders(config),
        body: JSON.stringify(args),
      },
    );
  } catch {
    throw new SyncInviteRestError(503);
  }
  if (!response.ok) {
    let message = '';
    try {
      const parsed = asRecord(await response.json());
      message = asString(parsed?.message);
    } catch {
      message = '';
    }
    throw new SyncInviteRestError(response.status, message);
  }
  const data = await readJson<T>(response);
  if (data === null) throw new SyncInviteRestError(502);
  return data;
}

export async function handleSyncInviteList(
  input: SyncInviteHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  if (!parseBody(input.bodyText, true)) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;

  try {
    const raw = await callRpc<unknown>(
      input.config,
      'sync_admin_list',
      { p_actor_id: auth.user.id },
      fetchImpl,
    );
    const record = asRecord(raw);
    if (!record) return errorResult('storage_error');
    const admins = asStringArray(record.admins);
    const invites = (Array.isArray(record.invites) ? record.invites : [])
      .map((row) => {
        const item = asRecord(row);
        if (!item) return null;
        const email = normalizeSyncEmail(item.email);
        if (!email) return null;
        const createdAt = asString(item.createdAt);
        return { email, createdAt: createdAt || null };
      })
      .filter((row): row is { email: string; createdAt: string | null } => row !== null);
    return { status: 200, body: { ok: true, admins, invites } };
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleSyncInviteAdd(
  input: SyncInviteHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  const email = normalizeSyncEmail(body.email);
  if (!email) return errorResult('invalid_email');

  try {
    const raw = await callRpc<unknown>(
      input.config,
      'sync_admin_add_invite',
      {
        p_actor_id: auth.user.id,
        p_email: email,
        p_now: new Date(nowMs).toISOString(),
      },
      fetchImpl,
    );
    const record = asRecord(raw);
    if (!record) return errorResult('storage_error');
    return {
      status: 200,
      body: {
        ok: true,
        invite: {
          email: normalizeSyncEmail(record.email) ?? email,
          createdAt: asString(record.createdAt) || new Date(nowMs).toISOString(),
        },
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleSyncInviteRevoke(
  input: SyncInviteHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  const email = normalizeSyncEmail(body.email);
  if (!email) return errorResult('invalid_email');

  try {
    const raw = await callRpc<unknown>(
      input.config,
      'sync_admin_revoke_invite',
      {
        p_actor_id: auth.user.id,
        p_email: email,
        p_now: new Date(nowMs).toISOString(),
      },
      fetchImpl,
    );
    const record = asRecord(raw);
    if (!record) return errorResult('storage_error');
    return {
      status: 200,
      body: {
        ok: true,
        email: normalizeSyncEmail(record.email) ?? email,
        revokedAt: asString(record.revokedAt) || new Date(nowMs).toISOString(),
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}
