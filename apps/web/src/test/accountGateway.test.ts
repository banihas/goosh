import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SupabaseAuthGateway } from '../lib/sync/gateway';
import { SyncAuthException, SyncException } from '../lib/sync/models';
import {
  normalizeDisplayName,
  normalizeEmail,
  normalizeInviteEmail,
  validateDisplayName,
  validateEmail,
  validatePassword,
  validatePasswordConfirmation,
} from '../lib/sync/validation';

const USER = {
  id: 'user-1',
  email: 'reader@example.com',
};

interface AuthResults {
  signIn?: { data: { user: unknown }; error: unknown };
  reset?: { error: unknown };
  verifyOtp?: { data: { user: unknown; session?: unknown }; error: unknown };
  updateUser?: { data: { user: unknown }; error: unknown };
  getSession?: { data: { session?: { access_token?: string; user?: unknown } | null }; error?: unknown };
  profile?: { data: { display_name?: string } | null; error: unknown };
}

const DEFAULT_RESULTS: AuthResults = {
  signIn: { data: { user: USER }, error: null },
  reset: { error: null },
  verifyOtp: { data: { user: USER }, error: null },
  updateUser: { data: { user: USER }, error: null },
  getSession: {
    data: { session: { access_token: 'user-token', user: USER } },
    error: null,
  },
  profile: { data: { display_name: 'Ada Reader' }, error: null },
};

function createFakeClient(overrides: AuthResults = {}) {
  const results = { ...DEFAULT_RESULTS, ...overrides };
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const maybeSingle = vi.fn(async () => results.profile);
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  const client = {
    auth: {
      getSession: vi.fn(async () => {
        calls.push({ method: 'getSession', args: [] });
        return results.getSession;
      }),
      signInWithPassword: vi.fn(async (...args: unknown[]) => {
        calls.push({ method: 'signInWithPassword', args });
        return results.signIn;
      }),
      resetPasswordForEmail: vi.fn(async (...args: unknown[]) => {
        calls.push({ method: 'resetPasswordForEmail', args });
        return results.reset;
      }),
      verifyOtp: vi.fn(async (...args: unknown[]) => {
        calls.push({ method: 'verifyOtp', args });
        return results.verifyOtp;
      }),
      updateUser: vi.fn(async (...args: unknown[]) => {
        calls.push({ method: 'updateUser', args });
        return results.updateUser;
      }),
      signOut: vi.fn(async () => ({ error: null })),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from,
    rpc: vi.fn(),
    functions: { invoke: vi.fn() },
  };
  return {
    client: client as unknown as SupabaseClient,
    raw: client,
    calls,
  };
}

function makeGateway(
  fetchOrResults: typeof fetch | AuthResults = vi.fn() as unknown as typeof fetch,
  resultsArg: AuthResults = {},
) {
  const fetchImpl =
    typeof fetchOrResults === 'function'
      ? fetchOrResults
      : (vi.fn() as unknown as typeof fetch);
  const results =
    typeof fetchOrResults === 'function' ? resultsArg : fetchOrResults;
  const fake = createFakeClient(results);
  const gateway = new SupabaseAuthGateway({
    getClient: () => fake.client,
    config: {
      url: 'https://project.supabase.test',
      anonKey: 'anon-test',
      configured: true,
      hostedCloud: false,
      askSelfHosted: false,
    },
    fetchImpl,
  });
  return { gateway, ...fake };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('account validation helpers', () => {
  it('normalizes and validates emails, passwords, and display names', () => {
    expect(normalizeEmail('  Reader@Example.COM ')).toBe('reader@example.com');
    expect(validateEmail('reader@example.com')).toBeNull();
    expect(validateEmail('bad')).toContain('valid email');
    expect(normalizeInviteEmail('bad')).toBeNull();
    expect(normalizeInviteEmail(' Good@Example.com ')).toBe('good@example.com');

    expect(validatePassword('short')).toContain('at least 8');
    expect(validatePassword('a'.repeat(73))).toContain('at most 72');
    expect(validatePassword('longenough')).toBeNull();
    expect(validatePasswordConfirmation('one', 'two')).toContain('match');
    expect(validatePasswordConfirmation('same', 'same')).toBeNull();

    expect(normalizeDisplayName('  Ada <script>x</script>  Lovelace ')).toBe(
      'Ada x Lovelace',
    );
    expect(validateDisplayName('   ')).toContain('1–60');
    expect(validateDisplayName('a'.repeat(61))).toContain('1–60');
    expect(validateDisplayName('Ada')).toBeNull();
  });
});

describe('SupabaseAuthGateway password and recovery flows', () => {
  it('signs in with email and password and maps auth errors', async () => {
    const { gateway, calls } = makeGateway();
    await expect(
      gateway.signInWithPassword('reader@example.com', 'secret-pass'),
    ).resolves.toEqual({ id: 'user-1', email: 'reader@example.com' });
    expect(calls[0]).toEqual({
      method: 'signInWithPassword',
      args: [{ email: 'reader@example.com', password: 'secret-pass' }],
    });

    const invalid = makeGateway({
      signIn: { data: { user: null }, error: { status: 400, code: 'invalid_credentials' } },
    });
    await expect(
      invalid.gateway.signInWithPassword('reader@example.com', 'wrong'),
    ).rejects.toThrow('Incorrect email or password');

    const rate = makeGateway({
      signIn: { data: { user: null }, error: { status: 429, code: 'over_request_rate_limit' } },
    });
    await expect(
      rate.gateway.signInWithPassword('reader@example.com', 'wrong'),
    ).rejects.toThrow('Too many attempts');
  });

  it('requests a recovery code without a redirect and completes reset with verifyOtp recovery', async () => {
    const { gateway, calls } = makeGateway();
    await gateway.requestPasswordReset('reader@example.com');
    expect(calls[0]).toEqual({
      method: 'resetPasswordForEmail',
      args: ['reader@example.com'],
    });

    await expect(
      gateway.completePasswordReset('reader@example.com', '123456', 'new-password'),
    ).resolves.toEqual({ id: 'user-1', email: 'reader@example.com' });
    expect(calls[1]).toEqual({
      method: 'verifyOtp',
      args: [{ email: 'reader@example.com', token: '123456', type: 'recovery' }],
    });
    expect(calls[2]).toEqual({
      method: 'updateUser',
      args: [{ password: 'new-password' }],
    });

    const badCode = makeGateway({
      verifyOtp: { data: { user: null }, error: { status: 403, code: 'otp_expired' } },
    });
    await expect(
      badCode.gateway.completePasswordReset('reader@example.com', '000000', 'new-password'),
    ).rejects.toThrow('invalid or has expired');
    expect(
      badCode.calls.filter((call) => call.method === 'updateUser'),
    ).toHaveLength(0);

    const weak = makeGateway({
      updateUser: { data: { user: null }, error: { status: 422, code: 'weak_password' } },
    });
    await expect(
      weak.gateway.completePasswordReset('reader@example.com', '123456', 'short'),
    ).rejects.toThrow('stronger password');
  });

  it('updates passwords for signed-in and email-code-only accounts', async () => {
    const { gateway, calls } = makeGateway();
    await gateway.updatePassword('new-password');
    expect(calls).toEqual([
      { method: 'updateUser', args: [{ password: 'new-password' }] },
    ]);

    const needsReauth = makeGateway({
      updateUser: {
        data: { user: null },
        error: { status: 401, code: 'reauthentication_needed' },
      },
    });
    await expect(needsReauth.gateway.updatePassword('new-password')).rejects.toThrow(
      'sign in again',
    );
  });
});

describe('SupabaseAuthGateway email change flow', () => {
  it('starts an email change and reports a pending confirmation', async () => {
    const { gateway, calls } = makeGateway();
    const step = await gateway.changeEmail('new@example.com');
    expect(step).toEqual({ pending: true, user: null });
    expect(calls[0]).toEqual({
      method: 'updateUser',
      args: [{ email: 'new@example.com' }],
    });

    const conflict = makeGateway({
      updateUser: { data: { user: null }, error: { status: 422, code: 'email_exists' } },
    });
    await expect(conflict.gateway.changeEmail('taken@example.com')).rejects.toThrow(
      'already in use',
    );
  });

  it('handles both single and double (Secure Email Change) confirmations', async () => {
    const single = makeGateway({
      verifyOtp: {
        data: { user: { id: 'user-1', email: 'new@example.com' } },
        error: null,
      },
    });
    await expect(
      single.gateway.confirmEmailChange('new@example.com', '111111'),
    ).resolves.toEqual({
      pending: false,
      user: { id: 'user-1', email: 'new@example.com' },
    });
    expect(single.calls[0]).toEqual({
      method: 'verifyOtp',
      args: [
        {
          email: 'new@example.com',
          token: '111111',
          type: 'email_change',
        },
      ],
    });

    const double = makeGateway({
      verifyOtp: { data: { user: null, session: null }, error: null },
    });
    await expect(
      double.gateway.confirmEmailChange('new@example.com', '222222'),
    ).resolves.toEqual({ pending: true, user: null });

    const invalid = makeGateway({
      verifyOtp: {
        data: { user: null },
        error: { status: 403, code: 'otp_expired' },
      },
    });
    await expect(
      invalid.gateway.confirmEmailChange('new@example.com', '000000'),
    ).rejects.toThrow('invalid or has expired');
  });
});

describe('SupabaseAuthGateway profile and invite management', () => {
  it('loads and updates the profile display name through profile-update', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse({ ok: true, displayName: 'New Name' }),
    );
    const fetchImpl = fetchMock as unknown as typeof fetch;
    const { gateway, raw } = makeGateway(fetchImpl);
    await expect(gateway.getDisplayName()).resolves.toBe('Ada Reader');
    expect(raw.from).toHaveBeenCalledWith('profiles');
    expect(raw.auth.getSession).toHaveBeenCalled();

    await expect(gateway.updateDisplayName('New Name')).resolves.toBe('New Name');
    const call = fetchMock.mock.calls[0];
    expect(call[0]).toBe('https://project.supabase.test/functions/v1/profile-update');
    expect(call[1]).toMatchObject({
      method: 'POST',
      headers: {
        Authorization: 'Bearer user-token',
        apikey: 'anon-test',
      },
      body: JSON.stringify({ displayName: 'New Name' }),
    });
  });

  it('lists, adds, and revokes invites through the admin functions', async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/sync-invite-list')) {
        return jsonResponse({
          ok: true,
          admins: ['NodeAutomate@Gmail.com'],
          invites: [{ email: 'Reader@Example.com', createdAt: '2026-12-28T00:00:00.000Z' }],
        });
      }
      if (url.endsWith('/sync-invite-add')) {
        return jsonResponse({
          ok: true,
          invite: { email: 'new@example.com', createdAt: '2026-12-28T00:00:00.000Z' },
        });
      }
      if (url.endsWith('/sync-invite-revoke')) {
        return jsonResponse({ ok: true, email: 'reader@example.com' });
      }
      return jsonResponse({ error: 'not_found' }, 404);
      },
    );
    const fetchImpl = fetchMock as unknown as typeof fetch;
    const { gateway } = makeGateway(fetchImpl);

    await expect(gateway.listSyncInvites()).resolves.toEqual({
      admins: ['nodeautomate@gmail.com'],
      invites: [{ email: 'reader@example.com', createdAt: '2026-12-28T00:00:00.000Z' }],
    });
    await expect(gateway.addSyncInvite('new@example.com')).resolves.toEqual({
      email: 'new@example.com',
      createdAt: '2026-12-28T00:00:00.000Z',
    });
    await expect(gateway.revokeSyncInvite('reader@example.com')).resolves.toBeUndefined();

    const calls = fetchMock.mock.calls;
    expect(calls[1][1]).toMatchObject({
      body: JSON.stringify({ email: 'new@example.com' }),
    });
    expect(calls[2][1]).toMatchObject({
      body: JSON.stringify({ email: 'reader@example.com' }),
    });
  });

  it('maps admin/invite function errors to clear messages', async () => {
    const forbidden = makeGateway(
      vi.fn(async () => jsonResponse({ error: 'admin_required' }, 403)) as unknown as typeof fetch,
    );
    await expect(forbidden.gateway.listSyncInvites()).rejects.toBeInstanceOf(
      SyncException,
    );
    await expect(forbidden.gateway.listSyncInvites()).rejects.toThrow(
      'Only cloud-sync admins',
    );

    const protectedAdmin = makeGateway(
      vi.fn(async () => jsonResponse({ error: 'admin_protected' }, 409)) as unknown as typeof fetch,
    );
    await expect(
      protectedAdmin.gateway.revokeSyncInvite('nodeautomate@gmail.com'),
    ).rejects.toThrow('protected as the cloud-sync admin');

    const missingInvite = makeGateway(
      vi.fn(async () => jsonResponse({ error: 'invite_not_found' }, 404)) as unknown as typeof fetch,
    );
    await expect(missingInvite.gateway.revokeSyncInvite('gone@example.com')).rejects.toThrow(
      'no longer active',
    );

    const invalid = makeGateway(
      vi.fn(async () => jsonResponse({ error: 'invalid_email' }, 400)) as unknown as typeof fetch,
    );
    await expect(invalid.gateway.addSyncInvite('bad')).rejects.toThrow(
      'valid email',
    );

    const noSession = makeGateway(
      vi.fn() as unknown as typeof fetch,
      { getSession: { data: { session: null }, error: null } },
    );
    await expect(noSession.gateway.listSyncInvites()).rejects.toBeInstanceOf(
      SyncAuthException,
    );
  });
});
