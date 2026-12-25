import { describe, expect, it } from 'vitest';
import type { EntitlementSummary } from '../lib/sync/entitlement';
import {
  buildJoinPath,
  buildJoinUrl,
  SupabaseWorkspacesGateway,
  workspaceErrorCode,
  workspacesAvailability,
  workspacesErrorMessage,
  WorkspacesException,
} from '../lib/workspaces';
import type { SupabaseRuntimeConfig } from '../lib/sync/config';

const NOW = Date.parse('2026-12-26T12:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TOKEN = 'A'.repeat(43);

const CONFIG: SupabaseRuntimeConfig = {
  url: 'https://project.supabase.test',
  anonKey: 'anon-key',
  configured: true,
  hostedCloud: true,
  askSelfHosted: false,
};

function entitlement(
  overrides: Partial<EntitlementSummary> = {},
): EntitlementSummary {
  return {
    hosted: true,
    tier: 'sync',
    status: 'active',
    syncEnabled: true,
    askEnabled: false,
    currentPeriodEnd: NOW + 86_400_000,
    graceUntil: null,
    canceledAt: null,
    hasBillingAccount: true,
    hasSubscription: true,
    updatedAt: NOW,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function fakeFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function gatewayWith(
  fetchImpl: typeof fetch,
  options: {
    config?: SupabaseRuntimeConfig;
    token?: string | null;
  } = {},
) {
  return new SupabaseWorkspacesGateway({
    fetchImpl,
    getConfig: () => options.config ?? CONFIG,
    getSessionToken: async () => (options.token === undefined ? 'session-token' : options.token),
  });
}

const SUMMARY = {
  id: WS_ID,
  name: 'Team Notes',
  kind: 'shared',
  ownerId: '11111111-1111-4111-8111-111111111111',
  role: 'owner',
  isOwner: true,
  hostActive: true,
  memberCount: 3,
  createdAt: NOW_ISO,
  updatedAt: NOW_ISO,
};

describe('workspace client capability and helpers', () => {
  it('gates shared workspaces by configuration, sign-in, and hosted entitlement', () => {
    expect(
      workspacesAvailability({
        configured: false,
        hostedCloud: true,
        signedIn: false,
        entitlement: null,
      }),
    ).toMatchObject({
      available: false,
      reason: 'not_configured',
      actionHref: null,
    });

    const signedOut = workspacesAvailability({
      configured: true,
      hostedCloud: true,
      signedIn: false,
      entitlement: null,
    });
    expect(signedOut).toMatchObject({
      available: false,
      reason: 'signed_out',
      actionHref: '/settings?section=sync',
    });
    expect(signedOut.message).toContain('Free accounts can join');

    const selfHost = workspacesAvailability({
      configured: true,
      hostedCloud: false,
      signedIn: true,
      entitlement: null,
    });
    expect(selfHost).toMatchObject({ available: true, reason: 'available' });

    const hostedFree = workspacesAvailability({
      configured: true,
      hostedCloud: true,
      signedIn: true,
      entitlement: entitlement({ tier: 'free', syncEnabled: false }),
    });
    expect(hostedFree).toMatchObject({
      available: false,
      reason: 'collab_required',
      actionHref: '/settings?section=account',
    });
    expect(hostedFree.message).toContain('Local libraries stay free');

    for (const tier of ['sync', 'ask'] as const) {
      expect(
        workspacesAvailability({
          configured: true,
          hostedCloud: true,
          signedIn: true,
          entitlement: entitlement({ tier, syncEnabled: true }),
        }),
      ).toMatchObject({ available: true, reason: 'available' });
    }
  });

  it('maps server and fallback error codes to stable codes and friendly messages', () => {
    expect(workspaceErrorCode(403, 'sync_required')).toBe('collab_required');
    expect(workspaceErrorCode(403, 'not_owner')).toBe('owner_required');
    expect(workspaceErrorCode(403, 'host_inactive')).toBe('host_inactive');
    expect(workspaceErrorCode(429, 'whatever')).toBe('rate_limited');
    expect(workspaceErrorCode(500, 'boom')).toBe('storage_error');
    expect(workspaceErrorCode(401, '')).toBe('unauthorized');
    expect(workspaceErrorCode(404, '')).toBe('not_found');
    expect(workspaceErrorCode(400, 'unexpected')).toBe('request_failed');

    const messages: Array<[Parameters<typeof workspacesErrorMessage>[0], string]> = [
      [new WorkspacesException('', 'host_inactive'), 'paused'],
      [new WorkspacesException('', 'last_owner'), 'needs at least one owner'],
      [new WorkspacesException('', 'publications_exist'), 'Unpublish'],
      [new WorkspacesException('', 'invite_expired'), 'expired'],
      [new WorkspacesException('', 'email_mismatch'), 'different email address'],
      [new WorkspacesException('', 'collab_required'), 'Goosh Sync and Goosh Ask'],
      [new WorkspacesException('', 'rate_limited'), 'Too many requests'],
      [new WorkspacesException('', 'not_configured'), 'Local libraries'],
    ];
    for (const [error, fragment] of messages) {
      expect(workspacesErrorMessage(error)).toContain(fragment);
    }
    expect(workspacesErrorMessage(new Error('raw'))).not.toContain('raw');
  });

  it('builds encoded join paths and absolute invite links', () => {
    expect(buildJoinPath(TOKEN)).toBe(`/join/${TOKEN}`);
    expect(buildJoinPath('a b/c')).toBe('/join/a%20b%2Fc');
    expect(buildJoinUrl(TOKEN, 'https://goosh.example/')).toBe(
      `https://goosh.example/join/${TOKEN}`,
    );
  });
});

describe('SupabaseWorkspacesGateway', () => {
  it('invokes edge functions with the session bearer token and parses workspaces', async () => {
    const { fetchImpl, calls } = fakeFetch((url) => {
      if (url.endsWith('/workspace-list')) {
        return jsonResponse(200, {
          ok: true,
          workspaces: [
            SUMMARY,
            {
              ...SUMMARY,
              id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              name: 'Personal workspace',
              kind: 'personal',
              role: 'owner',
              memberCount: 1,
              hostActive: true,
            },
          ],
        });
      }
      if (url.endsWith('/workspace-create')) {
        return jsonResponse(200, { ok: true, workspace: SUMMARY, role: 'owner' });
      }
      return jsonResponse(404, { error: 'not_found' });
    });
    const gateway = gatewayWith(fetchImpl);

    const listed = await gateway.listWorkspaces();
    expect(listed).toHaveLength(2);
    expect(listed[0]).toEqual({
      id: WS_ID,
      name: 'Team Notes',
      kind: 'shared',
      ownerId: '11111111-1111-4111-8111-111111111111',
      role: 'owner',
      isOwner: true,
      hostActive: true,
      memberCount: 3,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const call = calls[0];
    expect(call.url).toBe('https://project.supabase.test/functions/v1/workspace-list');
    expect(call.init.method).toBe('POST');
    const headers = call.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer session-token');
    expect(headers.apikey).toBe('anon-key');

    const created = await gateway.createWorkspace('Team Notes');
    expect(created.id).toBe(WS_ID);
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ name: 'Team Notes' });
  });

  it('parses workspace detail, members, invitations, and one-time invite links', async () => {
    const { fetchImpl, calls } = fakeFetch((url) => {
      if (url.endsWith('/workspace-detail')) {
        return jsonResponse(200, {
          ok: true,
          workspace: SUMMARY,
          members: [
            {
              userId: '11111111-1111-4111-8111-111111111111',
              displayName: 'Alice Host',
              role: 'owner',
              isYou: true,
              joinedAt: NOW_ISO,
            },
            {
              userId: '22222222-2222-4222-8222-222222222222',
              displayName: 'Bob Builder',
              role: 'editor',
              isYou: false,
              joinedAt: NOW_ISO,
            },
          ],
          invitations: [
            {
              id: '10000000-0000-4000-8000-000000000001',
              role: 'viewer',
              email: 'guest@example.com',
              createdAt: NOW_ISO,
              expiresAt: NOW_ISO,
              revokedAt: null,
              acceptedAt: null,
              status: 'pending',
            },
          ],
        });
      }
      if (url.endsWith('/workspace-invite-create')) {
        return jsonResponse(200, {
          ok: true,
          invitation: {
            id: '10000000-0000-4000-8000-000000000001',
            role: 'editor',
            email: null,
            createdAt: NOW_ISO,
            expiresAt: NOW_ISO,
            revokedAt: null,
            acceptedAt: null,
            status: 'pending',
          },
          token: TOKEN,
          joinPath: `/join/${TOKEN}`,
        });
      }
      if (url.endsWith('/profile-update')) {
        return jsonResponse(200, { ok: true, displayName: 'Bob Builder' });
      }
      return jsonResponse(404, { error: 'not_found' });
    });
    const gateway = gatewayWith(fetchImpl);

    const detail = await gateway.getWorkspace(WS_ID);
    expect(detail.workspace.name).toBe('Team Notes');
    expect(detail.members).toHaveLength(2);
    expect(detail.members[1]).toMatchObject({
      displayName: 'Bob Builder',
      role: 'editor',
      isYou: false,
    });
    expect(detail.invitations[0]).toMatchObject({
      role: 'viewer',
      email: 'guest@example.com',
      status: 'pending',
    });

    const created = await gateway.createInvitation({
      workspaceId: WS_ID,
      role: 'editor',
      email: '  guest@example.com ',
      expiresInHours: 24,
    });
    expect(created.token).toBe(TOKEN);
    expect(created.joinPath).toBe(`/join/${TOKEN}`);
    expect(created.joinUrl.endsWith(`/join/${TOKEN}`)).toBe(true);
    expect(created.invitation.role).toBe('editor');
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      workspaceId: WS_ID,
      role: 'editor',
      email: 'guest@example.com',
      expiresInHours: 24,
    });

    await expect(gateway.updateDisplayName('Bob Builder')).resolves.toBe('Bob Builder');
    expect(JSON.parse(String(calls[2].init.body))).toEqual({
      displayName: 'Bob Builder',
    });
  });

  it('parses invitation acceptance and role/member mutation responses', async () => {
    const { fetchImpl, calls } = fakeFetch((url) => {
      if (url.endsWith('/workspace-invite-accept')) {
        return jsonResponse(200, {
          ok: true,
          workspace: { id: WS_ID, name: 'Team Notes', kind: 'shared' },
          role: 'editor',
          alreadyMember: false,
        });
      }
      if (url.endsWith('/workspace-member-role')) {
        return jsonResponse(200, {
          ok: true,
          member: {
            workspaceId: WS_ID,
            userId: '22222222-2222-4222-8222-222222222222',
            role: 'owner',
            isYou: false,
            updatedAt: NOW_ISO,
          },
        });
      }
      return jsonResponse(200, { ok: true, removed: true, deleted: true });
    });
    const gateway = gatewayWith(fetchImpl);

    await expect(gateway.acceptInvitation(TOKEN)).resolves.toEqual({
      workspace: { id: WS_ID, name: 'Team Notes', kind: 'shared' },
      role: 'editor',
      alreadyMember: false,
    });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ token: TOKEN });

    const member = await gateway.updateMemberRole(
      WS_ID,
      '22222222-2222-4222-8222-222222222222',
      'owner',
    );
    expect(member).toMatchObject({
      userId: '22222222-2222-4222-8222-222222222222',
      role: 'owner',
      isYou: false,
    });

    await expect(
      gateway.removeMember(WS_ID, '22222222-2222-4222-8222-222222222222'),
    ).resolves.toBeUndefined();
    await expect(gateway.deleteWorkspace(WS_ID)).resolves.toBeUndefined();
  });

  it('maps server errors, offline failures, auth, configuration, and invalid responses', async () => {
    const cases: Array<{
      status?: number;
      body?: unknown;
      throwNetwork?: boolean;
      expectedCode: string;
      expectedStatus: number;
      token?: string | null;
      config?: SupabaseRuntimeConfig;
    }> = [
      {
        status: 403,
        body: { error: 'owner_required' },
        expectedCode: 'owner_required',
        expectedStatus: 403,
      },
      {
        status: 403,
        body: { error: 'sync_required' },
        expectedCode: 'collab_required',
        expectedStatus: 403,
      },
      {
        status: 400,
        body: { error: 'invite_invalid' },
        expectedCode: 'invite_invalid',
        expectedStatus: 400,
      },
      {
        status: 429,
        body: { error: 'rate_limited' },
        expectedCode: 'rate_limited',
        expectedStatus: 429,
      },
      {
        throwNetwork: true,
        expectedCode: 'offline',
        expectedStatus: 0,
      },
      {
        token: null,
        expectedCode: 'unauthorized',
        expectedStatus: 401,
      },
      {
        config: { ...CONFIG, configured: false },
        expectedCode: 'not_configured',
        expectedStatus: 0,
      },
    ];

    for (const testCase of cases) {
      const gateway = gatewayWith(
        (async () => {
          if (testCase.throwNetwork) throw new Error('network');
          return jsonResponse(testCase.status ?? 200, testCase.body ?? {});
        }) as typeof fetch,
        { token: testCase.token, config: testCase.config },
      );
      const error = await gateway.createWorkspace('Team').catch((caught) => caught);
      expect(error).toBeInstanceOf(WorkspacesException);
      const exception = error as WorkspacesException;
      expect(exception.code).toBe(testCase.expectedCode);
      expect(exception.status).toBe(testCase.expectedStatus);
      expect(exception.message).not.toContain(TOKEN);
    }

    // Invalid JSON body on a 200 response is an invalid_response.
    const invalid = gatewayWith(
      (async () => new Response('not-json', { status: 200 })) as typeof fetch,
    );
    await expect(invalid.listWorkspaces()).rejects.toMatchObject({
      code: 'invalid_response',
    });

    // Invalid response shape for workspace detail.
    const badShape = gatewayWith(
      (async () => jsonResponse(200, { ok: true, workspace: { id: '' } })) as typeof fetch,
    );
    await expect(badShape.getWorkspace(WS_ID)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });
});
