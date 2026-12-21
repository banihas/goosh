// Minimal Supabase REST helpers for the Goosh hosted-cloud edge functions.
// Service-role credentials stay server-side; user requests are authenticated
// by verifying their access token with Supabase Auth.

import type { BillingConfig, EntitlementPatch, EntitlementRow } from './paddle.ts';

export interface SupabaseRestConfig {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  supabaseAnonKey?: string;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
}

export interface RestResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
}

export function serviceHeaders(
  config: SupabaseRestConfig,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    apikey: config.supabaseServiceRoleKey,
    Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...extra,
  };
}

export async function readJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export async function authenticateRequest(
  authorizationHeader: string | null,
  config: SupabaseRestConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<AuthenticatedUser | null> {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  if (!match) return null;
  const token = match[1].trim();
  if (!token) return null;
  if (!config.supabaseUrl) return null;
  const apikey = config.supabaseAnonKey || config.supabaseServiceRoleKey;
  const response = await fetchImpl(`${config.supabaseUrl}/auth/v1/user`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      apikey,
      Accept: 'application/json',
    },
  });
  if (!response.ok) return null;
  const data = await readJson<{ id?: unknown; email?: unknown }>(response);
  if (!data || typeof data.id !== 'string' || !data.id) return null;
  return {
    id: data.id,
    email: typeof data.email === 'string' ? data.email : '',
  };
}

export async function fetchEntitlementByUserId(
  config: SupabaseRestConfig,
  userId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<EntitlementRow | null> {
  const url = `${config.supabaseUrl}/rest/v1/user_entitlements?user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`;
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: serviceHeaders(config),
  });
  if (!response.ok) {
    throw new Error(`Could not read entitlement (${response.status}).`);
  }
  const rows = await readJson<EntitlementRow[]>(response);
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
}

export async function findEntitlementByPaddleIds(
  config: BillingConfig,
  ids: { subscriptionId?: string | null; customerId?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<EntitlementRow | null> {
  const lookups: string[] = [];
  if (ids.subscriptionId) {
    lookups.push(`paddle_subscription_id=eq.${encodeURIComponent(ids.subscriptionId)}`);
  }
  if (ids.customerId) {
    lookups.push(`paddle_customer_id=eq.${encodeURIComponent(ids.customerId)}`);
  }
  for (const filter of lookups) {
    const url = `${config.supabaseUrl}/rest/v1/user_entitlements?${filter}&select=*&limit=1`;
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: serviceHeaders(config),
    });
    if (!response.ok) {
      throw new Error(`Could not look up entitlement (${response.status}).`);
    }
    const rows = await readJson<EntitlementRow[]>(response);
    if (Array.isArray(rows) && rows.length > 0) return rows[0];
  }
  return null;
}

export async function upsertEntitlement(
  config: BillingConfig,
  patch: Partial<EntitlementPatch> & { user_id: string },
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchImpl(
    `${config.supabaseUrl}/rest/v1/user_entitlements?on_conflict=user_id`,
    {
      method: 'POST',
      headers: serviceHeaders(config, {
        Prefer: 'resolution=merge-duplicates,return=minimal',
      }),
      body: JSON.stringify(patch),
    },
  );
  if (!response.ok) {
    throw new Error(`Could not store entitlement (${response.status}).`);
  }
}

export async function savePaddleCustomerForUser(
  config: BillingConfig,
  userId: string,
  customerId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await upsertEntitlement(
    config,
    { user_id: userId, paddle_customer_id: customerId },
    fetchImpl,
  );
}

export async function deleteUserCoverObjects(
  config: BillingConfig,
  userId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const prefix = `${userId}/`;
  const listResponse = await fetchImpl(
    `${config.supabaseUrl}/storage/v1/object/list/book-covers`,
    {
      method: 'POST',
      headers: serviceHeaders(config, { Accept: 'application/json' }),
      body: JSON.stringify({ prefix, limit: 1000, offset: 0 }),
    },
  );
  if (!listResponse.ok && listResponse.status !== 404) {
    throw new Error(`Could not list cover objects (${listResponse.status}).`);
  }
  if (listResponse.ok) {
    const entries = await readJson<Array<{ name?: unknown }>>(listResponse);
    const prefixes = (Array.isArray(entries) ? entries : [])
      .map((entry) => (typeof entry?.name === 'string' && entry.name ? `${prefix}${entry.name}` : null))
      .filter((name): name is string => Boolean(name));
    if (prefixes.length > 0) {
      const removeResponse = await fetchImpl(
        `${config.supabaseUrl}/storage/v1/object/book-covers`,
        {
          method: 'DELETE',
          headers: serviceHeaders(config, { Accept: 'application/json' }),
          body: JSON.stringify({ prefixes }),
        },
      );
      if (!removeResponse.ok && removeResponse.status !== 404) {
        throw new Error(`Could not delete cover objects (${removeResponse.status}).`);
      }
    }
  }
}

export async function deleteAuthUser(
  config: BillingConfig,
  userId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchImpl(
    `${config.supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
    {
      method: 'DELETE',
      headers: serviceHeaders(config),
    },
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(`Could not delete account (${response.status}).`);
  }
}
