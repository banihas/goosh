// Server-side request handlers for Goosh Cloud billing and account controls.
// Edge function entrypoints are thin wrappers around these; the Vitest mock
// suite exercises them with a fake fetch and signed webhook payloads.

import {
  PaddleApiError,
  cancelPaddleSubscription,
  createPaddleCheckout,
  createPaddleCustomer,
  createPaddlePortalUrl,
  mapPaddleEventToEntitlement,
  parseBillingConfig,
  priceIdFor,
  verifyPaddleWebhookSignature,
  type BillingConfig,
  type BillingInterval,
  type EntitlementRow,
  type PaddleWebhookEvent,
  type PaidTier,
} from './paddle.ts';
import {
  authenticateRequest,
  deleteAuthUser,
  deleteUserCoverObjects,
  deleteUserPublicationObjects,
  deleteUserSourceObjects,
  fetchEntitlementByUserId,
  findEntitlementByPaddleIds,
  savePaddleCustomerForUser,
  upsertEntitlement,
} from './supabase_rest.ts';

export { parseBillingConfig };

export interface HttpResult {
  status: number;
  body: Record<string, unknown>;
}

export interface HandlerInput {
  authorization: string | null;
  bodyText: string;
  config: BillingConfig;
  nowMs?: number;
  fetchImpl?: typeof fetch;
}

function jsonBody(bodyText: string): Record<string, unknown> | null {
  if (!bodyText.trim()) return null;
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function handlePaddleWebhook(
  input: Omit<HandlerInput, 'authorization'> & {
    signatureHeader: string | null;
  },
): Promise<HttpResult> {
  const { config, signatureHeader } = input;
  const rawBody = input.bodyText;
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();

  if (!config.paddleWebhookSecret) {
    return { status: 500, body: { error: 'webhook_not_configured' } };
  }
  const valid = await verifyPaddleWebhookSignature(
    rawBody,
    signatureHeader,
    config.paddleWebhookSecret,
    { nowMs },
  );
  if (!valid) {
    return { status: 401, body: { error: 'invalid_signature' } };
  }

  const event = jsonBody(rawBody) as PaddleWebhookEvent | null;
  if (!event || typeof event.event_type !== 'string') {
    return { status: 400, body: { error: 'invalid_payload' } };
  }
  const eventType = event.event_type;
  if (!eventType.startsWith('subscription.')) {
    return { status: 200, body: { ignored: true, reason: 'unsupported_event' } };
  }

  const data = event.data ?? {};
  let existing: EntitlementRow | null = null;
  const custom = data.custom_data;
  const hintedUserId =
    custom && typeof custom === 'object' && typeof custom.user_id === 'string'
      ? custom.user_id.trim()
      : '';
  try {
    if (hintedUserId) {
      existing = await fetchEntitlementByUserId(config, hintedUserId, fetchImpl);
    } else {
      existing = await findEntitlementByPaddleIds(
        config,
        {
          subscriptionId: typeof data.id === 'string' ? data.id : null,
          customerId: typeof data.customer_id === 'string' ? data.customer_id : null,
        },
        fetchImpl,
      );
    }
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }

  const patch = mapPaddleEventToEntitlement(event, config, { existing, nowMs });
  if (!patch) {
    return {
      status: 200,
      body: { ignored: true, reason: 'unsupported_or_unmapped_event' },
    };
  }

  try {
    await upsertEntitlement(config, patch, fetchImpl);
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }

  return {
    status: 200,
    body: {
      ok: true,
      event_type: eventType,
      user_id: patch.user_id,
      tier: patch.tier,
      status: patch.status,
      grace_until: patch.grace_until,
    },
  };
}

export async function handleCreateCheckout(
  input: HandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const user = await authenticateRequest(
    input.authorization,
    input.config,
    fetchImpl,
  );
  if (!user) return { status: 401, body: { error: 'unauthorized' } };

  const payload = jsonBody(input.bodyText);
  if (!payload) return { status: 400, body: { error: 'invalid_payload' } };
  const plan = payload.plan;
  const interval = payload.interval;
  if (plan !== 'sync' && plan !== 'ask') {
    return { status: 400, body: { error: 'invalid_plan' } };
  }
  if (interval !== 'month' && interval !== 'year') {
    return { status: 400, body: { error: 'invalid_interval' } };
  }
  if (plan === 'ask' && !input.config.askCheckoutEnabled) {
    return { status: 400, body: { error: 'ask_not_available' } };
  }
  const priceId = priceIdFor(
    input.config,
    plan as PaidTier,
    interval as BillingInterval,
  );
  if (!priceId) {
    return { status: 500, body: { error: 'billing_not_configured' } };
  }
  if (!user.email) {
    return { status: 400, body: { error: 'missing_email' } };
  }

  try {
    const existing = await fetchEntitlementByUserId(input.config, user.id, fetchImpl);
    let customerId = existing?.paddle_customer_id ?? null;
    if (!customerId) {
      const customer = await createPaddleCustomer(
        input.config,
        { email: user.email, userId: user.id },
        fetchImpl,
      );
      customerId = customer.id;
      await savePaddleCustomerForUser(input.config, user.id, customerId, fetchImpl);
    }
    const url = await createPaddleCheckout(
      input.config,
      {
        priceId,
        customerId,
        userId: user.id,
        plan,
        interval,
      },
      fetchImpl,
    );
    return { status: 200, body: { url } };
  } catch (error) {
    if (error instanceof PaddleApiError) {
      return { status: 502, body: { error: 'billing_provider_error' } };
    }
    return { status: 500, body: { error: 'checkout_failed' } };
  }
}

export async function handleCustomerPortal(
  input: HandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const user = await authenticateRequest(
    input.authorization,
    input.config,
    fetchImpl,
  );
  if (!user) return { status: 401, body: { error: 'unauthorized' } };

  try {
    const existing = await fetchEntitlementByUserId(input.config, user.id, fetchImpl);
    if (!existing?.paddle_customer_id) {
      return { status: 404, body: { error: 'no_billing_account' } };
    }
    const url = await createPaddlePortalUrl(
      input.config,
      {
        customerId: existing.paddle_customer_id,
        subscriptionId: existing.paddle_subscription_id,
      },
      fetchImpl,
    );
    return { status: 200, body: { url } };
  } catch (error) {
    if (error instanceof PaddleApiError) {
      return { status: 502, body: { error: 'billing_provider_error' } };
    }
    return { status: 500, body: { error: 'portal_failed' } };
  }
}

export async function handleDeleteAccount(
  input: HandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const user = await authenticateRequest(
    input.authorization,
    input.config,
    fetchImpl,
  );
  if (!user) return { status: 401, body: { error: 'unauthorized' } };

  let existing: EntitlementRow | null = null;
  try {
    existing = await fetchEntitlementByUserId(input.config, user.id, fetchImpl);
  } catch {
    return { status: 500, body: { error: 'account_delete_failed' } };
  }

  if (existing?.paddle_subscription_id && existing.status !== 'cancelled') {
    try {
      await cancelPaddleSubscription(
        input.config,
        existing.paddle_subscription_id,
        fetchImpl,
      );
    } catch (error) {
      if (error instanceof PaddleApiError) {
        return { status: 502, body: { error: 'subscription_cancel_failed' } };
      }
      return { status: 500, body: { error: 'subscription_cancel_failed' } };
    }
  }

  try {
    await deleteUserCoverObjects(input.config, user.id, fetchImpl);
    await deleteUserSourceObjects(input.config, user.id, fetchImpl);
    await deleteUserPublicationObjects(input.config, user.id, fetchImpl);
    await deleteAuthUser(input.config, user.id, fetchImpl);
  } catch {
    return { status: 500, body: { error: 'account_delete_failed' } };
  }

  return { status: 200, body: { ok: true } };
}
