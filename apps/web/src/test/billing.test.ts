import { describe, expect, it } from 'vitest';
import {
  isEntitlementActive,
  mapPaddleEventToEntitlement,
  parseBillingConfig,
  parsePaddleSignature,
  signPaddleWebhook,
  verifyPaddleWebhookSignature,
  type BillingConfig,
  type PaddleWebhookEvent,
} from '../../../../supabase/functions/_shared/paddle.ts';
import {
  handleCreateCheckout,
  handleCustomerPortal,
  handleDeleteAccount,
  handlePaddleWebhook,
} from '../../../../supabase/functions/_shared/handlers.ts';

const TEST_ENV: Record<string, string> = {
  SUPABASE_URL: 'https://project.supabase.test',
  SUPABASE_ANON_KEY: 'anon-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
  PADDLE_API_BASE_URL: 'https://sandbox-api.paddle.test',
  PADDLE_WEBHOOK_SECRET: 'whsec_test_goosh',
  PADDLE_PRICE_SYNC_MONTHLY: 'pri_sync_monthly',
  PADDLE_PRICE_SYNC_ANNUAL: 'pri_sync_annual',
  PADDLE_PRICE_ASK_MONTHLY: 'pri_ask_monthly',
  PADDLE_PRICE_ASK_ANNUAL: 'pri_ask_annual',
  PADDLE_CHECKOUT_SUCCESS_URL: 'https://goosh.example/settings?section=account',
  PADDLE_GRACE_PERIOD_DAYS: '7',
};

const config: BillingConfig = parseBillingConfig(TEST_ENV);

interface MockCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type MockHandler = (call: MockCall) => { status: number; body?: unknown };

function createMockFetch(handlers: Array<{ match: string; method?: string; handle: MockHandler }>) {
  const calls: MockCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders) {
      if (rawHeaders instanceof Headers) {
        rawHeaders.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
      } else if (Array.isArray(rawHeaders)) {
        for (const [key, value] of rawHeaders) headers[key.toLowerCase()] = value;
      } else {
        for (const [key, value] of Object.entries(rawHeaders)) {
          headers[key.toLowerCase()] = value;
        }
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
    const call: MockCall = { url, method, headers, body };
    calls.push(call);
    const handler = handlers.find(
      (candidate) =>
        url.includes(candidate.match) &&
        (!candidate.method || candidate.method.toUpperCase() === method),
    );
    if (!handler) {
      return new Response(JSON.stringify({ error: 'unmatched mock route' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    const result = handler.handle(call);
    return new Response(
      result.body === undefined ? null : JSON.stringify(result.body),
      {
        status: result.status,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function subscriptionEvent(
  eventType: string,
  overrides: Partial<NonNullable<PaddleWebhookEvent['data']>> = {},
  occurredAt = '2026-12-21T12:00:00.000Z',
): PaddleWebhookEvent {
  return {
    event_id: 'evt_test',
    event_type: eventType,
    occurred_at: occurredAt,
    data: {
      id: 'sub_test',
      status: 'active',
      customer_id: 'ctm_test',
      custom_data: { user_id: '11111111-1111-1111-1111-111111111111' },
      current_billing_period: { ends_at: '2027-01-21T12:00:00.000Z' },
      items: [{ price: { id: 'pri_sync_monthly' } }],
      ...overrides,
    },
  };
}

const NOW_MS = Date.parse('2026-12-21T12:05:00.000Z');

describe('Paddle webhook signatures', () => {
  it('verifies a valid signature and rejects tampering or stale timestamps', async () => {
    const rawBody = JSON.stringify(subscriptionEvent('subscription.activated'));
    const ts = Math.floor(NOW_MS / 1000);
    const header = await signPaddleWebhook(rawBody, config.paddleWebhookSecret, ts);

    expect(parsePaddleSignature(header)).toEqual({
      timestamp: ts,
      signatures: [expect.stringMatching(/^[0-9a-f]{64}$/)],
    });
    await expect(
      verifyPaddleWebhookSignature(rawBody, header, config.paddleWebhookSecret, {
        nowMs: NOW_MS,
      }),
    ).resolves.toBe(true);
    await expect(
      verifyPaddleWebhookSignature(`${rawBody} `, header, config.paddleWebhookSecret, {
        nowMs: NOW_MS,
      }),
    ).resolves.toBe(false);
    await expect(
      verifyPaddleWebhookSignature(rawBody, header, 'wrong-secret', { nowMs: NOW_MS }),
    ).resolves.toBe(false);
    await expect(
      verifyPaddleWebhookSignature(rawBody, header, config.paddleWebhookSecret, {
        nowMs: NOW_MS + 10 * 60 * 1000,
      }),
    ).resolves.toBe(false);
  });

  it('accepts any matching h1 signature and rejects malformed headers', async () => {
    const rawBody = '{"event_type":"subscription.canceled"}';
    const ts = Math.floor(NOW_MS / 1000);
    const valid = await signPaddleWebhook(rawBody, config.paddleWebhookSecret, ts);
    const digest = valid.split('h1=')[1];
    const multi = `ts=${ts};h1=${'0'.repeat(64)};h1=${digest}`;
    await expect(
      verifyPaddleWebhookSignature(rawBody, multi, config.paddleWebhookSecret, {
        nowMs: NOW_MS,
      }),
    ).resolves.toBe(true);
    expect(parsePaddleSignature('ts=abc;h1=zzzz')).toBeNull();
    expect(parsePaddleSignature('h1=deadbeef')).toBeNull();
    await expect(
      verifyPaddleWebhookSignature(rawBody, null, config.paddleWebhookSecret, {
        nowMs: NOW_MS,
      }),
    ).resolves.toBe(false);
  });
});

describe('Paddle event -> entitlement mapping', () => {
  it('maps created/activated subscriptions by price to Sync or Ask tier', () => {
    const sync = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.created'),
      config,
      { nowMs: NOW_MS },
    );
    expect(sync).toMatchObject({
      user_id: '11111111-1111-1111-1111-111111111111',
      tier: 'sync',
      status: 'active',
      billing_interval: 'month',
      paddle_price_id: 'pri_sync_monthly',
      paddle_customer_id: 'ctm_test',
      paddle_subscription_id: 'sub_test',
      current_period_end: '2027-01-21T12:00:00.000Z',
      grace_until: null,
      canceled_at: null,
    });
    expect(isEntitlementActive(sync!)).toBe(true);

    const ask = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.activated', {
        status: 'trialing',
        items: [{ price: { id: 'pri_ask_annual' } }],
      }),
      config,
      { nowMs: NOW_MS },
    );
    expect(ask).toMatchObject({
      tier: 'ask',
      status: 'trialing',
      billing_interval: 'year',
    });
    expect(isEntitlementActive(ask!)).toBe(true);
  });

  it('gives past_due subscriptions a grace window from occurred_at and keeps it idempotent', () => {
    const pastDue = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.past_due', { status: 'past_due' }),
      config,
      { nowMs: NOW_MS },
    );
    expect(pastDue).toMatchObject({
      tier: 'sync',
      status: 'past_due',
      grace_until: '2026-12-28T12:00:00.000Z',
    });
    expect(isEntitlementActive(pastDue!, NOW_MS)).toBe(true);
    expect(
      isEntitlementActive(pastDue!, Date.parse('2026-12-28T12:00:01.000Z')),
    ).toBe(false);

    const retried = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.past_due', { status: 'past_due' }),
      config,
      {
        existing: {
          user_id: pastDue!.user_id,
          tier: 'sync',
          status: 'past_due',
          paddle_customer_id: 'ctm_test',
          paddle_subscription_id: 'sub_test',
          paddle_price_id: 'pri_sync_monthly',
          billing_interval: 'month',
          current_period_end: pastDue!.current_period_end,
          grace_until: pastDue!.grace_until,
          canceled_at: null,
        },
        nowMs: NOW_MS + 60_000,
      },
    );
    expect(retried?.grace_until).toBe('2026-12-28T12:00:00.000Z');

    const updatedActive = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.updated'),
      config,
      { existing: retried as never, nowMs: NOW_MS + 120_000 },
    );
    expect(updatedActive).toMatchObject({
      status: 'active',
      grace_until: null,
      canceled_at: null,
    });
  });

  it('maps canceled and paused subscriptions to no sync access', () => {
    const canceled = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.canceled', {
        status: 'canceled',
        canceled_at: '2026-12-20T00:00:00.000Z',
      }),
      config,
      { nowMs: NOW_MS },
    );
    expect(canceled).toMatchObject({
      status: 'cancelled',
      canceled_at: '2026-12-20T00:00:00.000Z',
      grace_until: null,
    });
    expect(isEntitlementActive(canceled!, NOW_MS)).toBe(false);

    const paused = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.paused', { status: 'paused' }),
      config,
      { nowMs: NOW_MS },
    );
    expect(paused?.status).toBe('expired');
    expect(isEntitlementActive(paused!, NOW_MS)).toBe(false);

    const resumed = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.resumed', { status: 'active' }),
      config,
      { nowMs: NOW_MS },
    );
    expect(resumed?.status).toBe('active');
    expect(isEntitlementActive(resumed!, NOW_MS)).toBe(true);
  });

  it('falls back to Sync for unknown prices and retains an existing Ask tier', () => {
    const unknown = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.updated', {
        items: [{ price: { id: 'pri_unknown' } }],
      }),
      config,
      { nowMs: NOW_MS },
    );
    expect(unknown?.tier).toBe('sync');

    const askExisting = mapPaddleEventToEntitlement(
      subscriptionEvent('subscription.updated', { items: [] }),
      config,
      {
        existing: {
          user_id: '11111111-1111-1111-1111-111111111111',
          tier: 'ask',
          status: 'active',
          paddle_customer_id: 'ctm_test',
          paddle_subscription_id: 'sub_test',
          paddle_price_id: 'pri_ask_monthly',
          billing_interval: 'month',
          current_period_end: null,
          grace_until: null,
          canceled_at: null,
        },
        nowMs: NOW_MS,
      },
    );
    expect(askExisting?.tier).toBe('ask');
  });

  it('ignores non-subscription events and unlinked events', () => {
    expect(
      mapPaddleEventToEntitlement(
        { event_type: 'transaction.completed', data: {} },
        config,
      ),
    ).toBeNull();
    expect(
      mapPaddleEventToEntitlement(
        subscriptionEvent('subscription.activated', { custom_data: null }),
        config,
      ),
    ).toBeNull();
  });
});

describe('webhook handler', () => {
  it('rejects unsigned and badly signed webhooks without calling storage', async () => {
    const mock = createMockFetch([]);
    const rawBody = JSON.stringify(subscriptionEvent('subscription.activated'));
    const missing = await handlePaddleWebhook({
      bodyText: rawBody,
      signatureHeader: null,
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(missing.status).toBe(401);
    expect(mock.calls).toHaveLength(0);

    const forged = await handlePaddleWebhook({
      bodyText: rawBody,
      signatureHeader: `ts=${Math.floor(NOW_MS / 1000)};h1=${'a'.repeat(64)}`,
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(forged.status).toBe(401);
    expect(mock.calls).toHaveLength(0);
  });

  it('verifies a signed subscription event and upserts the entitlement with service role', async () => {
    const mock = createMockFetch([
      {
        match: '/rest/v1/user_entitlements',
        method: 'GET',
        handle: () => ({ status: 200, body: [] }),
      },
      {
        match: '/rest/v1/user_entitlements?on_conflict=user_id',
        method: 'POST',
        handle: () => ({ status: 201 }),
      },
    ]);
    const rawBody = JSON.stringify(
      subscriptionEvent('subscription.activated', {
        items: [{ price: { id: 'pri_ask_annual' } }],
      }),
    );
    const signatureHeader = await signPaddleWebhook(
      rawBody,
      config.paddleWebhookSecret,
      Math.floor(NOW_MS / 1000),
    );
    const result = await handlePaddleWebhook({
      bodyText: rawBody,
      signatureHeader,
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      event_type: 'subscription.activated',
      tier: 'ask',
      status: 'active',
    });
    const post = mock.calls.find((call) => call.method === 'POST');
    expect(post).toBeDefined();
    expect(post!.url).toContain('/rest/v1/user_entitlements?on_conflict=user_id');
    expect(post!.headers.apikey).toBe('service-test-key');
    expect(post!.headers.prefer).toContain('resolution=merge-duplicates');
    expect(post!.body).toMatchObject({
      user_id: '11111111-1111-1111-1111-111111111111',
      tier: 'ask',
      status: 'active',
      paddle_customer_id: 'ctm_test',
      paddle_subscription_id: 'sub_test',
      billing_interval: 'year',
    });
  });

  it('resolves an existing user by Paddle ids when custom_data is absent', async () => {
    const mock = createMockFetch([
      {
        match: 'paddle_subscription_id=eq.sub_existing',
        method: 'GET',
        handle: () => ({
          status: 200,
          body: [
            {
              user_id: '22222222-2222-2222-2222-222222222222',
              tier: 'sync',
              status: 'active',
              paddle_customer_id: 'ctm_existing',
              paddle_subscription_id: 'sub_existing',
              paddle_price_id: 'pri_sync_monthly',
              billing_interval: 'month',
              current_period_end: null,
              grace_until: null,
              canceled_at: null,
            },
          ],
        }),
      },
      {
        match: 'on_conflict=user_id',
        method: 'POST',
        handle: () => ({ status: 201 }),
      },
    ]);
    const rawBody = JSON.stringify(
      subscriptionEvent('subscription.canceled', {
        id: 'sub_existing',
        customer_id: 'ctm_existing',
        custom_data: null,
        status: 'canceled',
      }),
    );
    const signatureHeader = await signPaddleWebhook(
      rawBody,
      config.paddleWebhookSecret,
      Math.floor(NOW_MS / 1000),
    );
    const result = await handlePaddleWebhook({
      bodyText: rawBody,
      signatureHeader,
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      user_id: '22222222-2222-2222-2222-222222222222',
      status: 'cancelled',
    });
  });

  it('ignores unsupported events and returns 500 on storage failures', async () => {
    const rawBody = JSON.stringify({
      event_type: 'transaction.completed',
      occurred_at: '2026-12-21T12:00:00.000Z',
      data: { id: 'txn_1' },
    });
    const header = await signPaddleWebhook(
      rawBody,
      config.paddleWebhookSecret,
      Math.floor(NOW_MS / 1000),
    );
    const ignored = await handlePaddleWebhook({
      bodyText: rawBody,
      signatureHeader: header,
      config,
      nowMs: NOW_MS,
      fetchImpl: createMockFetch([]).fetchImpl,
    });
    expect(ignored.status).toBe(200);
    expect(ignored.body).toMatchObject({ ignored: true, reason: 'unsupported_event' });

    const failing = createMockFetch([
      { match: '/rest/v1/user_entitlements', method: 'GET', handle: () => ({ status: 200, body: [] }) },
      { match: 'on_conflict=user_id', method: 'POST', handle: () => ({ status: 500 }) },
    ]);
    const subscribed = JSON.stringify(subscriptionEvent('subscription.updated'));
    const subscribedHeader = await signPaddleWebhook(
      subscribed,
      config.paddleWebhookSecret,
      Math.floor(NOW_MS / 1000),
    );
    const failed = await handlePaddleWebhook({
      bodyText: subscribed,
      signatureHeader: subscribedHeader,
      config,
      nowMs: NOW_MS,
      fetchImpl: failing.fetchImpl,
    });
    expect(failed.status).toBe(500);
  });
});

describe('checkout and portal handlers', () => {
  const USER = { id: '33333333-3333-3333-3333-333333333333', email: 'reader@example.com' };

  it('rejects unauthenticated requests', async () => {
    const mock = createMockFetch([
      { match: '/auth/v1/user', method: 'GET', handle: () => ({ status: 401, body: {} }) },
    ]);
    const result = await handleCreateCheckout({
      authorization: 'Bearer expired-token',
      bodyText: JSON.stringify({ plan: 'sync', interval: 'month' }),
      config,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(401);
  });

  it('creates a Paddle customer, stores its id, and returns a hosted checkout URL', async () => {
    const mock = createMockFetch([
      {
        match: '/auth/v1/user',
        method: 'GET',
        handle: () => ({ status: 200, body: USER }),
      },
      {
        match: '/rest/v1/user_entitlements?user_id=eq.',
        method: 'GET',
        handle: () => ({ status: 200, body: [] }),
      },
      {
        match: '/customers',
        method: 'POST',
        handle: () => ({ status: 201, body: { data: { id: 'ctm_new', email: USER.email } } }),
      },
      {
        match: '/rest/v1/user_entitlements?on_conflict=user_id',
        method: 'POST',
        handle: () => ({ status: 201 }),
      },
      {
        match: '/transactions',
        method: 'POST',
        handle: () => ({
          status: 201,
          body: { data: { checkout: { url: 'https://pay.paddle.test/checkout/txn_1' } } },
        }),
      },
    ]);
    const result = await handleCreateCheckout({
      authorization: 'Bearer user-token',
      bodyText: JSON.stringify({ plan: 'sync', interval: 'year' }),
      config,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ url: 'https://pay.paddle.test/checkout/txn_1' });

    const customerPost = mock.calls.find((call) => call.url.endsWith('/customers'));
    expect(customerPost?.body).toMatchObject({
      email: USER.email,
      custom_data: { user_id: USER.id },
    });
    const customerSaved = mock.calls.find(
      (call) => call.method === 'POST' && call.url.includes('user_entitlements'),
    );
    expect(customerSaved?.body).toMatchObject({
      user_id: USER.id,
      paddle_customer_id: 'ctm_new',
    });
    const transaction = mock.calls.find((call) => call.url.endsWith('/transactions'));
    expect(transaction?.headers.authorization).toBe('Bearer pdl_sdbx_apikey_test');
    expect(transaction?.body).toMatchObject({
      customer_id: 'ctm_new',
      items: [{ price_id: 'pri_sync_annual', quantity: 1 }],
      custom_data: { user_id: USER.id, plan: 'sync', interval: 'year' },
      checkout: { url: config.checkoutSuccessUrl },
    });
  });

  it('reuses an existing Paddle customer and blocks Ask checkout until enabled', async () => {
    const mock = createMockFetch([
      { match: '/auth/v1/user', method: 'GET', handle: () => ({ status: 200, body: USER }) },
      {
        match: '/rest/v1/user_entitlements?user_id=eq.',
        method: 'GET',
        handle: () => ({
          status: 200,
          body: [
            {
              user_id: USER.id,
              tier: 'free',
              status: 'active',
              paddle_customer_id: 'ctm_existing',
              paddle_subscription_id: null,
              paddle_price_id: null,
              billing_interval: null,
              current_period_end: null,
              grace_until: null,
              canceled_at: null,
            },
          ],
        }),
      },
      {
        match: '/transactions',
        method: 'POST',
        handle: () => ({
          status: 201,
          body: { data: { checkout: { url: 'https://pay.paddle.test/checkout/txn_2' } } },
        }),
      },
    ]);
    const ok = await handleCreateCheckout({
      authorization: 'Bearer user-token',
      bodyText: JSON.stringify({ plan: 'sync', interval: 'month' }),
      config,
      fetchImpl: mock.fetchImpl,
    });
    expect(ok.status).toBe(200);
    expect(mock.calls.some((call) => call.url.endsWith('/customers'))).toBe(false);
    const transaction = mock.calls.find((call) => call.url.endsWith('/transactions'));
    expect(transaction?.body).toMatchObject({ customer_id: 'ctm_existing' });

    const ask = await handleCreateCheckout({
      authorization: 'Bearer user-token',
      bodyText: JSON.stringify({ plan: 'ask', interval: 'month' }),
      config,
      fetchImpl: mock.fetchImpl,
    });
    expect(ask.status).toBe(400);
    expect(ask.body).toEqual({ error: 'ask_not_available' });

    const invalid = await handleCreateCheckout({
      authorization: 'Bearer user-token',
      bodyText: JSON.stringify({ plan: 'sync', interval: 'week' }),
      config,
      fetchImpl: mock.fetchImpl,
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({ error: 'invalid_interval' });
  });

  it('returns a Paddle portal URL and handles missing billing accounts', async () => {
    const mock = createMockFetch([
      { match: '/auth/v1/user', method: 'GET', handle: () => ({ status: 200, body: USER }) },
      {
        match: '/rest/v1/user_entitlements?user_id=eq.',
        method: 'GET',
        handle: () => ({
          status: 200,
          body: [
            {
              user_id: USER.id,
              tier: 'sync',
              status: 'active',
              paddle_customer_id: 'ctm_existing',
              paddle_subscription_id: 'sub_existing',
              paddle_price_id: 'pri_sync_monthly',
              billing_interval: 'month',
              current_period_end: null,
              grace_until: null,
              canceled_at: null,
            },
          ],
        }),
      },
      {
        match: '/customers/ctm_existing/portal-sessions',
        method: 'POST',
        handle: () => ({
          status: 201,
          body: { data: { urls: { general: { overview: 'https://portal.paddle.test/overview' } } } },
        }),
      },
    ]);
    const result = await handleCustomerPortal({
      authorization: 'Bearer user-token',
      bodyText: '',
      config,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ url: 'https://portal.paddle.test/overview' });
    const portal = mock.calls.find((call) => call.url.includes('/portal-sessions'));
    expect(portal?.body).toEqual({ subscription_ids: ['sub_existing'] });

    const noAccount = createMockFetch([
      { match: '/auth/v1/user', method: 'GET', handle: () => ({ status: 200, body: USER }) },
      { match: '/rest/v1/user_entitlements', method: 'GET', handle: () => ({ status: 200, body: [] }) },
    ]);
    const missing = await handleCustomerPortal({
      authorization: 'Bearer user-token',
      bodyText: '',
      config,
      fetchImpl: noAccount.fetchImpl,
    });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'no_billing_account' });
  });
});

describe('account deletion handler', () => {
  const USER = { id: '44444444-4444-4444-4444-444444444444', email: 'delete@example.com' };

  it('cancels an active subscription, removes covers, and deletes the auth user', async () => {
    const mock = createMockFetch([
      { match: '/auth/v1/user', method: 'GET', handle: () => ({ status: 200, body: USER }) },
      {
        match: '/rest/v1/user_entitlements?user_id=eq.',
        method: 'GET',
        handle: () => ({
          status: 200,
          body: [
            {
              user_id: USER.id,
              tier: 'sync',
              status: 'active',
              paddle_customer_id: 'ctm_delete',
              paddle_subscription_id: 'sub_delete',
              paddle_price_id: 'pri_sync_monthly',
              billing_interval: 'month',
              current_period_end: null,
              grace_until: null,
              canceled_at: null,
            },
          ],
        }),
      },
      {
        match: '/subscriptions/sub_delete/cancel',
        method: 'POST',
        handle: () => ({ status: 200, body: { data: { id: 'sub_delete', status: 'canceled' } } }),
      },
      {
        match: '/storage/v1/object/list/book-covers',
        method: 'POST',
        handle: () => ({ status: 200, body: [{ name: 'hash-1.jpg' }, { name: 'hash-2.jpg' }] }),
      },
      {
        match: '/storage/v1/object/book-covers',
        method: 'DELETE',
        handle: () => ({ status: 200, body: [] }),
      },
      {
        match: '/storage/v1/object/list/book-sources',
        method: 'POST',
        handle: () => ({ status: 200, body: [{ name: 'hash-1' }, { name: 'hash-2' }] }),
      },
      {
        match: '/storage/v1/object/book-sources',
        method: 'DELETE',
        handle: () => ({ status: 200, body: [] }),
      },
      {
        match: `/auth/v1/admin/users/${USER.id}`,
        method: 'DELETE',
        handle: () => ({ status: 204 }),
      },
    ]);
    const result = await handleDeleteAccount({
      authorization: 'Bearer user-token',
      bodyText: '',
      config,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true });
    const cancel = mock.calls.find((call) => call.url.includes('/subscriptions/sub_delete/cancel'));
    expect(cancel?.body).toEqual({ effective_from: 'immediately' });
    const list = mock.calls.find((call) => call.url.includes('/storage/v1/object/list/book-covers'));
    expect(list?.body).toMatchObject({ prefix: `${USER.id}/` });
    const remove = mock.calls.find((call) => call.method === 'DELETE' && call.url.includes('/storage/v1/object/book-covers'));
    expect(remove?.body).toEqual({
      prefixes: [`${USER.id}/hash-1.jpg`, `${USER.id}/hash-2.jpg`],
    });
    const listSources = mock.calls.find((call) => call.url.includes('/storage/v1/object/list/book-sources'));
    expect(listSources?.body).toMatchObject({ prefix: `${USER.id}/` });
    const removeSources = mock.calls.find(
      (call) =>
        call.method === 'DELETE' && call.url.includes('/storage/v1/object/book-sources'),
    );
    expect(removeSources?.body).toEqual({
      prefixes: [`${USER.id}/hash-1`, `${USER.id}/hash-2`],
    });
    const adminDelete = mock.calls.find((call) => call.url.includes('/auth/v1/admin/users/'));
    expect(adminDelete?.method).toBe('DELETE');
    expect(adminDelete?.headers.apikey).toBe('service-test-key');
  });

  it('does not delete the account if Paddle cancellation fails', async () => {
    const mock = createMockFetch([
      { match: '/auth/v1/user', method: 'GET', handle: () => ({ status: 200, body: USER }) },
      {
        match: '/rest/v1/user_entitlements?user_id=eq.',
        method: 'GET',
        handle: () => ({
          status: 200,
          body: [
            {
              user_id: USER.id,
              tier: 'sync',
              status: 'past_due',
              paddle_customer_id: 'ctm_delete',
              paddle_subscription_id: 'sub_delete',
              paddle_price_id: 'pri_sync_monthly',
              billing_interval: 'month',
              current_period_end: null,
              grace_until: null,
              canceled_at: null,
            },
          ],
        }),
      },
      {
        match: '/subscriptions/sub_delete/cancel',
        method: 'POST',
        handle: () => ({ status: 500, body: { error: { code: 'boom' } } }),
      },
    ]);
    const result = await handleDeleteAccount({
      authorization: 'Bearer user-token',
      bodyText: '',
      config,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(502);
    expect(result.body).toEqual({ error: 'subscription_cancel_failed' });
    expect(mock.calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('deletes accounts without a subscription', async () => {
    const mock = createMockFetch([
      { match: '/auth/v1/user', method: 'GET', handle: () => ({ status: 200, body: USER }) },
      { match: '/rest/v1/user_entitlements', method: 'GET', handle: () => ({ status: 200, body: [] }) },
      { match: '/storage/v1/object/list/book-covers', method: 'POST', handle: () => ({ status: 200, body: [] }) },
      { match: `/auth/v1/admin/users/${USER.id}`, method: 'DELETE', handle: () => ({ status: 204 }) },
    ]);
    const result = await handleDeleteAccount({
      authorization: 'Bearer user-token',
      bodyText: '',
      config,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(mock.calls.some((call) => call.url.includes('/cancel'))).toBe(false);
    expect(mock.calls.some((call) => call.method === 'DELETE')).toBe(true);
  });
});
