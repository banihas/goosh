import { describe, expect, it } from 'vitest';
import {
  isValidSyncEmail,
  mapSyncInviteSqlError,
  normalizeSyncEmail,
  parseSyncInviteConfig,
  syncInviteErrorStatus,
} from '../../../../supabase/functions/_shared/sync_invites.ts';
import {
  handleSyncInviteAdd,
  handleSyncInviteList,
  handleSyncInviteRevoke,
  type SyncInviteHandlerInput,
} from '../../../../supabase/functions/_shared/sync_invite_handlers.ts';
import { runSyncInviteJsonFunction } from '../../../../supabase/functions/_shared/sync_invite_entry.ts';

const ADMIN = 'a0000000-0000-4000-8000-000000000001';
const READER = 'b0000000-0000-4000-8000-000000000002';
const NOW_MS = Date.parse('2026-12-28T12:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();

const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://project.supabase.test',
  SUPABASE_ANON_KEY: 'anon-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  GOOSH_SYNC_INVITE_MAX_BODY_BYTES: '4096',
};
const config = parseSyncInviteConfig(ENV);

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

const USERS: Record<string, { id: string; email: string }> = {
  'token-admin': { id: ADMIN, email: 'nodeautomate@gmail.com' },
  'token-reader': { id: READER, email: 'reader@example.com' },
};

function createMockFetch(options: { adminOnly?: boolean } = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders && !(rawHeaders instanceof Headers) && !Array.isArray(rawHeaders)) {
      for (const [key, value] of Object.entries(rawHeaders)) {
        headers[key.toLowerCase()] = String(value);
      }
    }
    let body: unknown = undefined;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({ url, method, headers, body });
    if (url.endsWith('/auth/v1/user')) {
      const auth = headers.authorization ?? '';
      const token = /^Bearer\s+(.+)$/i.exec(auth)?.[1] ?? '';
      const user = USERS[token];
      if (!user) {
        return new Response(JSON.stringify({ message: 'invalid token' }), { status: 401 });
      }
      return new Response(JSON.stringify(user), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/rest/v1/rpc/')) {
      if (headers.authorization !== 'Bearer service-test-key') {
        return new Response(JSON.stringify({ message: 'unauthorized' }), { status: 401 });
      }
      const bodyRecord = (body ?? {}) as Record<string, unknown>;
      const actor = bodyRecord.p_actor_id;
      const isAdmin = options.adminOnly === false || actor === ADMIN;
      if (!isAdmin) {
        return new Response(JSON.stringify({ message: 'admin_required' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/sync_admin_list')) {
        return new Response(
          JSON.stringify({
            admins: ['nodeautomate@gmail.com'],
            invites: [
              { email: 'reader@example.com', createdAt: NOW_ISO },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/sync_admin_add_invite')) {
        const email = String(bodyRecord.p_email ?? '');
        if (email === 'nodeautomate@gmail.com') {
          return new Response(JSON.stringify({ message: 'admin_protected' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({ email, createdAt: NOW_ISO }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/sync_admin_revoke_invite')) {
        const email = String(bodyRecord.p_email ?? '');
        if (email === 'nodeautomate@gmail.com') {
          return new Response(JSON.stringify({ message: 'admin_protected' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (email === 'missing@example.com') {
          return new Response(JSON.stringify({ message: 'invite_not_found' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({ email, revokedAt: NOW_ISO }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
    }
    return new Response(JSON.stringify({ error: 'unmatched' }), { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function input(
  overrides: Partial<SyncInviteHandlerInput> = {},
): SyncInviteHandlerInput {
  return {
    authorization: 'Bearer token-admin',
    bodyText: '{}',
    config,
    nowMs: NOW_MS,
    ...overrides,
  };
}

describe('sync invite helpers and config', () => {
  it('normalizes and validates invite emails', () => {
    expect(normalizeSyncEmail('  Reader@Example.COM ')).toBe('reader@example.com');
    expect(normalizeSyncEmail('')).toBeNull();
    expect(normalizeSyncEmail('not-an-email')).toBeNull();
    expect(normalizeSyncEmail('a@b')).toBeNull();
    expect(normalizeSyncEmail('a@b.c')).toBe('a@b.c');
    expect(isValidSyncEmail('a@b.c')).toBe(true);
    expect(isValidSyncEmail('a@b')).toBe(false);
  });

  it('parses bounded env config and maps SQL errors', () => {
    const parsed = parseSyncInviteConfig({
      SUPABASE_URL: 'https://project.supabase.test/',
      SUPABASE_ANON_KEY: ' anon ',
      SUPABASE_SERVICE_ROLE_KEY: ' service ',
      GOOSH_SYNC_INVITE_MAX_BODY_BYTES: '2048',
    });
    expect(parsed).toEqual({
      supabaseUrl: 'https://project.supabase.test',
      supabaseAnonKey: 'anon',
      supabaseServiceRoleKey: 'service',
      maxBodyBytes: 2048,
    });
    expect(
      parseSyncInviteConfig({ GOOSH_SYNC_INVITE_MAX_BODY_BYTES: '1' }).maxBodyBytes,
    ).toBe(4096);
    expect(mapSyncInviteSqlError('admin_required')).toBe('admin_required');
    expect(mapSyncInviteSqlError('admin_protected')).toBe('admin_protected');
    expect(mapSyncInviteSqlError('last_sync_admin')).toBe('last_sync_admin');
    expect(mapSyncInviteSqlError('something_else')).toBeNull();
    expect(syncInviteErrorStatus('admin_required')).toBe(403);
    expect(syncInviteErrorStatus('admin_protected')).toBe(409);
    expect(syncInviteErrorStatus('invite_not_found')).toBe(404);
    expect(syncInviteErrorStatus('invalid_email')).toBe(400);
  });
});

describe('sync invite edge handlers', () => {
  it('lists admins and active invites for an admin using service-role RPC', async () => {
    const { fetchImpl, calls } = createMockFetch();
    const result = await handleSyncInviteList(input({ fetchImpl }));
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      ok: true,
      admins: ['nodeautomate@gmail.com'],
      invites: [
        { email: 'reader@example.com', createdAt: NOW_ISO },
      ],
    });
    const rpc = calls.find((call) => call.url.includes('/rpc/sync_admin_list'));
    expect(rpc?.headers.authorization).toBe('Bearer service-test-key');
    expect(rpc?.body).toEqual({ p_actor_id: ADMIN });
  });

  it('denies non-admin list, add, and revoke with 403 admin_required', async () => {
    const { fetchImpl, calls } = createMockFetch();
    const authorization = 'Bearer token-reader';
    expect(
      (
        await handleSyncInviteList(
          input({ fetchImpl, authorization }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handleSyncInviteAdd(
          input({
            fetchImpl,
            authorization,
            bodyText: JSON.stringify({ email: 'new@example.com' }),
          }),
        )
      ).status,
    ).toBe(403);
    const revoke = await handleSyncInviteRevoke(
      input({
        fetchImpl,
        authorization,
        bodyText: JSON.stringify({ email: 'reader@example.com' }),
      }),
    );
    expect(revoke.status).toBe(403);
    expect(revoke.body).toEqual({ error: 'admin_required' });
    const rpcCalls = calls.filter((call) => call.url.includes('/rest/v1/rpc/'));
    expect(rpcCalls).toHaveLength(3);
    expect(
      rpcCalls.every(
        (call) => (call.body as Record<string, unknown>).p_actor_id === READER,
      ),
    ).toBe(true);
  });

  it('normalizes invited emails and validates payloads', async () => {
    const { fetchImpl, calls } = createMockFetch();
    const add = await handleSyncInviteAdd(
      input({
        fetchImpl,
        bodyText: JSON.stringify({ email: '  New.Reader@Example.COM ' }),
      }),
    );
    expect(add.status).toBe(200);
    expect(add.body).toMatchObject({
      ok: true,
      invite: { email: 'new.reader@example.com', createdAt: NOW_ISO },
    });
    const addRpc = calls.find((call) =>
      call.url.endsWith('/rpc/sync_admin_add_invite'),
    );
    expect(addRpc?.body).toEqual({
      p_actor_id: ADMIN,
      p_email: 'new.reader@example.com',
      p_now: NOW_ISO,
    });

    const invalid = await handleSyncInviteAdd(
      input({ fetchImpl, bodyText: JSON.stringify({ email: 'nope' }) }),
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({ error: 'invalid_email' });
    const invalidPayload = await handleSyncInviteAdd(
      input({ fetchImpl, bodyText: 'not json' }),
    );
    expect(invalidPayload.status).toBe(400);
    expect(invalidPayload.body).toEqual({ error: 'invalid_payload' });
    const adminTarget = await handleSyncInviteAdd(
      input({
        fetchImpl,
        bodyText: JSON.stringify({ email: 'nodeautomate@gmail.com' }),
      }),
    );
    expect(adminTarget.status).toBe(409);
    expect(adminTarget.body).toEqual({ error: 'admin_protected' });
    const tooLarge = await handleSyncInviteAdd(
      input({
        fetchImpl,
        config: { ...config, maxBodyBytes: 8 },
        bodyText: JSON.stringify({ email: 'large@example.com' }),
      }),
    );
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body).toEqual({ error: 'payload_too_large' });
  });

  it('revokes invites and reports missing/protected admins', async () => {
    const { fetchImpl } = createMockFetch();
    const revoked = await handleSyncInviteRevoke(
      input({
        fetchImpl,
        bodyText: JSON.stringify({ email: ' Reader@Example.com ' }),
      }),
    );
    expect(revoked.status).toBe(200);
    expect(revoked.body).toEqual({
      ok: true,
      email: 'reader@example.com',
      revokedAt: NOW_ISO,
    });
    const missing = await handleSyncInviteRevoke(
      input({
        fetchImpl,
        bodyText: JSON.stringify({ email: 'missing@example.com' }),
      }),
    );
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'invite_not_found' });
    const admin = await handleSyncInviteRevoke(
      input({
        fetchImpl,
        bodyText: JSON.stringify({ email: 'nodeautomate@gmail.com' }),
      }),
    );
    expect(admin.status).toBe(409);
    expect(admin.body).toEqual({ error: 'admin_protected' });
  });

  it('requires authentication for every handler', async () => {
    const { fetchImpl } = createMockFetch();
    for (const handler of [
      handleSyncInviteList,
      handleSyncInviteAdd,
      handleSyncInviteRevoke,
    ]) {
      const result = await handler(
        input({
          fetchImpl,
          authorization: null,
          bodyText: JSON.stringify({ email: 'reader@example.com' }),
        }),
      );
      expect(result.status).toBe(401);
      expect(result.body).toEqual({ error: 'unauthorized' });
    }
  });

  it('runs through the shared POST/OPTIONS entry wrapper', async () => {
    const { fetchImpl } = createMockFetch();
    const options = await runSyncInviteJsonFunction(
      new Request('https://functions.test/sync-invite-list', { method: 'OPTIONS' }),
      handleSyncInviteList,
      ENV,
    );
    expect(options.status).toBe(200);
    expect(options.headers.get('access-control-allow-methods')).toContain('POST');

    const get = await runSyncInviteJsonFunction(
      new Request('https://functions.test/sync-invite-list', { method: 'GET' }),
      handleSyncInviteList,
      ENV,
    );
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');

    const post = await runSyncInviteJsonFunction(
      new Request('https://functions.test/sync-invite-list', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-admin',
          'Content-Type': 'application/json',
        },
        body: '{}',
      }),
      async (handlerInput) => handleSyncInviteList({ ...handlerInput, fetchImpl }),
      ENV,
    );
    expect(post.status).toBe(200);
    const body = (await post.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });
});
