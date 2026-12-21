// Shared Paddle Billing helpers for Goosh hosted-cloud edge functions.
//
// Runs in Supabase Edge Functions (Deno) and in the Vitest mock suite (Node
// 22+): only Web APIs (fetch, crypto.subtle, TextEncoder, atob/btoa) are used.
// Never import this module into client code: it handles API keys and webhook
// secrets.

export type BillingTier = 'free' | 'sync' | 'ask';
export type EntitlementStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'cancelled'
  | 'expired';
export type BillingInterval = 'month' | 'year';
export type PaidTier = 'sync' | 'ask';

export interface PriceConfigEntry {
  tier: PaidTier;
  interval: BillingInterval;
}

export interface BillingConfig {
  paddleApiKey: string;
  paddleApiBaseUrl: string;
  paddleWebhookSecret: string;
  gracePeriodDays: number;
  checkoutSuccessUrl: string;
  askCheckoutEnabled: boolean;
  prices: Record<string, PriceConfigEntry>;
  priceIds: {
    syncMonthly: string;
    syncAnnual: string;
    askMonthly: string;
    askAnnual: string;
  };
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  supabaseAnonKey: string;
}

function envString(env: Record<string, string | undefined>, key: string): string {
  return (env[key] ?? '').trim();
}

function envBool(env: Record<string, string | undefined>, key: string): boolean {
  const value = envString(env, key).toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

function envPositiveInt(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
): number {
  const raw = Number(envString(env, key));
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.floor(raw);
}

export function parseBillingConfig(
  env: Record<string, string | undefined>,
): BillingConfig {
  const priceIds = {
    syncMonthly: envString(env, 'PADDLE_PRICE_SYNC_MONTHLY'),
    syncAnnual: envString(env, 'PADDLE_PRICE_SYNC_ANNUAL'),
    askMonthly: envString(env, 'PADDLE_PRICE_ASK_MONTHLY'),
    askAnnual: envString(env, 'PADDLE_PRICE_ASK_ANNUAL'),
  };
  const prices: Record<string, PriceConfigEntry> = {};
  if (priceIds.syncMonthly) {
    prices[priceIds.syncMonthly] = { tier: 'sync', interval: 'month' };
  }
  if (priceIds.syncAnnual) {
    prices[priceIds.syncAnnual] = { tier: 'sync', interval: 'year' };
  }
  if (priceIds.askMonthly) {
    prices[priceIds.askMonthly] = { tier: 'ask', interval: 'month' };
  }
  if (priceIds.askAnnual) {
    prices[priceIds.askAnnual] = { tier: 'ask', interval: 'year' };
  }
  return {
    paddleApiKey: envString(env, 'PADDLE_API_KEY'),
    paddleApiBaseUrl:
      envString(env, 'PADDLE_API_BASE_URL').replace(/\/+$/, '') ||
      'https://api.paddle.com',
    paddleWebhookSecret: envString(env, 'PADDLE_WEBHOOK_SECRET'),
    gracePeriodDays: envPositiveInt(env, 'PADDLE_GRACE_PERIOD_DAYS', 7),
    checkoutSuccessUrl:
      envString(env, 'PADDLE_CHECKOUT_SUCCESS_URL') ||
      'http://localhost:5173/settings?section=account',
    askCheckoutEnabled: envBool(env, 'PADDLE_ASK_CHECKOUT_ENABLED'),
    prices,
    priceIds,
    supabaseUrl: envString(env, 'SUPABASE_URL').replace(/\/+$/, ''),
    supabaseServiceRoleKey: envString(env, 'SUPABASE_SERVICE_ROLE_KEY'),
    supabaseAnonKey: envString(env, 'SUPABASE_ANON_KEY'),
  };
}

export function priceIdFor(
  config: BillingConfig,
  plan: PaidTier,
  interval: BillingInterval,
): string {
  if (plan === 'sync') {
    return interval === 'month' ? config.priceIds.syncMonthly : config.priceIds.syncAnnual;
  }
  return interval === 'month' ? config.priceIds.askMonthly : config.priceIds.askAnnual;
}

// ---------------------------------------------------------------------------
// Paddle API client
// ---------------------------------------------------------------------------

export class PaddleApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`Paddle API request failed (${status}${code ? ` ${code}` : ''})`);
    this.name = 'PaddleApiError';
    this.status = status;
    this.code = code;
  }
}

interface PaddleEnvelope<T> {
  data?: T;
}

async function paddleRequest<T>(
  config: BillingConfig,
  method: 'POST' | 'GET',
  path: string,
  body: unknown | undefined,
  fetchImpl: typeof fetch,
): Promise<T> {
  if (!config.paddleApiKey) {
    throw new PaddleApiError(500, 'missing_api_key');
  }
  const response = await fetchImpl(`${config.paddleApiBaseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.paddleApiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let parsed: PaddleEnvelope<T> | null = null;
  try {
    parsed = (await response.json()) as PaddleEnvelope<T>;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const error = (parsed as unknown as { error?: { code?: string } } | null)?.error;
    throw new PaddleApiError(response.status, typeof error?.code === 'string' ? error.code : '');
  }
  if (!parsed || parsed.data === undefined) {
    throw new PaddleApiError(response.status, 'missing_data');
  }
  return parsed.data;
}

export interface PaddleCustomer {
  id: string;
  email?: string;
}

export async function createPaddleCustomer(
  config: BillingConfig,
  input: { email: string; userId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<PaddleCustomer> {
  const data = await paddleRequest<{ id?: string; email?: string }>(
    config,
    'POST',
    '/customers',
    {
      email: input.email,
      custom_data: { user_id: input.userId },
    },
    fetchImpl,
  );
  if (typeof data.id !== 'string' || !data.id) {
    throw new PaddleApiError(502, 'missing_customer_id');
  }
  return { id: data.id, email: data.email };
}

export async function createPaddleCheckout(
  config: BillingConfig,
  input: {
    priceId: string;
    customerId: string;
    userId: string;
    plan: PaidTier;
    interval: BillingInterval;
    successUrl?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const data = await paddleRequest<{ checkout?: { url?: string } }>(
    config,
    'POST',
    '/transactions',
    {
      items: [{ price_id: input.priceId, quantity: 1 }],
      customer_id: input.customerId,
      custom_data: {
        user_id: input.userId,
        plan: input.plan,
        interval: input.interval,
      },
      checkout: {
        url: input.successUrl || config.checkoutSuccessUrl,
      },
    },
    fetchImpl,
  );
  const url = data.checkout?.url;
  if (typeof url !== 'string' || !url) {
    throw new PaddleApiError(502, 'missing_checkout_url');
  }
  return url;
}

export async function createPaddlePortalUrl(
  config: BillingConfig,
  input: { customerId: string; subscriptionId: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const body = input.subscriptionId
    ? { subscription_ids: [input.subscriptionId] }
    : {};
  const data = await paddleRequest<{
    urls?: { general?: { overview?: string } };
  }>(
    config,
    'POST',
    `/customers/${encodeURIComponent(input.customerId)}/portal-sessions`,
    body,
    fetchImpl,
  );
  const url = data.urls?.general?.overview;
  if (typeof url !== 'string' || !url) {
    throw new PaddleApiError(502, 'missing_portal_url');
  }
  return url;
}

export async function cancelPaddleSubscription(
  config: BillingConfig,
  subscriptionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await paddleRequest<{ id?: string }>(
    config,
    'POST',
    `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
    { effective_from: 'immediately' },
    fetchImpl,
  );
}

// ---------------------------------------------------------------------------
// Webhook signature verification (Paddle-Signature: ts=...;h1=...)
// ---------------------------------------------------------------------------

export interface ParsedPaddleSignature {
  timestamp: number;
  signatures: string[];
}

export function parsePaddleSignature(header: string): ParsedPaddleSignature | null {
  if (typeof header !== 'string' || !header.trim()) return null;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const index = trimmed.indexOf('=');
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (key === 'ts') {
      if (!/^\d+$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === 'h1') {
      if (/^[0-9a-fA-F]{64}$/.test(value)) signatures.push(value.toLowerCase());
    }
  }
  if (timestamp === null || !Number.isFinite(timestamp) || signatures.length === 0) {
    return null;
  }
  return { timestamp, signatures };
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyPaddleWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
  options: { nowMs?: number; toleranceSeconds?: number } = {},
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;
  const parsed = parsePaddleSignature(signatureHeader);
  if (!parsed) return false;
  const nowMs = options.nowMs ?? Date.now();
  const toleranceSeconds = options.toleranceSeconds ?? 300;
  const nowSeconds = Math.floor(nowMs / 1000);
  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) return false;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signed = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${parsed.timestamp}:${rawBody}`),
  );
  const digest = bytesToHex(new Uint8Array(signed));
  return parsed.signatures.some((candidate) => timingSafeEqualHex(candidate, digest));
}

// Test/helper: produce a Paddle-Signature header for a payload.
export async function signPaddleWebhook(
  rawBody: string,
  secret: string,
  timestampSeconds: number,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signed = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${timestampSeconds}:${rawBody}`),
  );
  return `ts=${timestampSeconds};h1=${bytesToHex(new Uint8Array(signed))}`;
}

// ---------------------------------------------------------------------------
// Event mapping -> entitlement rows
// ---------------------------------------------------------------------------

export const SUBSCRIPTION_EVENT_TYPES: Record<string, true> = {
  'subscription.created': true,
  'subscription.activated': true,
  'subscription.updated': true,
  'subscription.trialing': true,
  'subscription.past_due': true,
  'subscription.canceled': true,
  'subscription.paused': true,
  'subscription.resumed': true,
};

export interface PaddleSubscriptionItem {
  price?: { id?: string };
  price_id?: string;
}

export interface PaddleSubscriptionData {
  id?: string;
  status?: string;
  customer_id?: string;
  custom_data?: Record<string, unknown> | null;
  current_billing_period?: { starts_at?: string; ends_at?: string } | null;
  current_period_end?: string | null;
  items?: PaddleSubscriptionItem[];
  canceled_at?: string | null;
  scheduled_change?: { action?: string; effective_at?: string } | null;
  updated_at?: string;
}

export interface PaddleWebhookEvent {
  event_id?: string;
  event_type?: string;
  occurred_at?: string;
  data?: PaddleSubscriptionData;
}

export interface EntitlementRow {
  user_id: string;
  tier: BillingTier;
  status: EntitlementStatus;
  paddle_customer_id: string | null;
  paddle_subscription_id: string | null;
  paddle_price_id: string | null;
  billing_interval: BillingInterval | null;
  current_period_end: string | null;
  grace_until: string | null;
  canceled_at: string | null;
}

export interface EntitlementPatch {
  user_id: string;
  tier: BillingTier;
  status: EntitlementStatus;
  paddle_customer_id: string | null;
  paddle_subscription_id: string | null;
  paddle_price_id: string | null;
  billing_interval: BillingInterval | null;
  current_period_end: string | null;
  grace_until: string | null;
  canceled_at: string | null;
}

function asIsoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

function mappingStatus(
  eventType: string,
  paddleStatus: string | undefined,
  existing: EntitlementRow | null,
): EntitlementStatus {
  if (eventType === 'subscription.past_due') return 'past_due';
  if (eventType === 'subscription.canceled') return 'cancelled';
  if (eventType === 'subscription.paused') return 'expired';
  if (eventType === 'subscription.resumed') {
    return paddleStatus === 'trialing' ? 'trialing' : 'active';
  }
  switch ((paddleStatus ?? '').toLowerCase()) {
    case 'active':
      return 'active';
    case 'trialing':
      return 'trialing';
    case 'past_due':
      return 'past_due';
    case 'paused':
      return 'expired';
    case 'canceled':
    case 'cancelled':
      return 'cancelled';
    default:
      return existing?.status ?? 'active';
  }
}

function extractPriceId(data: PaddleSubscriptionData): string | null {
  const items = Array.isArray(data.items) ? data.items : [];
  for (const item of items) {
    if (item && typeof item === 'object') {
      if (typeof item.price?.id === 'string' && item.price.id) return item.price.id;
      if (typeof item.price_id === 'string' && item.price_id) return item.price_id;
    }
  }
  return null;
}

function resolveUserHint(
  data: PaddleSubscriptionData,
  existing: EntitlementRow | null,
): string | null {
  const custom = data.custom_data;
  if (custom && typeof custom === 'object') {
    const userId = custom.user_id;
    if (typeof userId === 'string' && userId.trim()) return userId.trim();
  }
  return existing?.user_id ?? null;
}

export interface MapEventOptions {
  existing?: EntitlementRow | null;
  nowMs?: number;
}

/**
 * Maps a Paddle subscription event into a full entitlement row patch.
 * Returns null when the event is unsupported or cannot be linked to a user.
 */
export function mapPaddleEventToEntitlement(
  event: PaddleWebhookEvent,
  config: BillingConfig,
  options: MapEventOptions = {},
): EntitlementPatch | null {
  const eventType = typeof event.event_type === 'string' ? event.event_type : '';
  if (!SUBSCRIPTION_EVENT_TYPES[eventType]) return null;
  const data = event.data ?? {};
  const existing = options.existing ?? null;
  const userId = resolveUserHint(data, existing);
  if (!userId) return null;

  const nowMs = options.nowMs ?? Date.now();
  const occurredMs = (() => {
    const parsed = typeof event.occurred_at === 'string' ? Date.parse(event.occurred_at) : NaN;
    return Number.isNaN(parsed) ? nowMs : parsed;
  })();

  const status = mappingStatus(eventType, data.status, existing);
  const priceId = extractPriceId(data);
  const priceEntry = priceId ? config.prices[priceId] : undefined;

  let tier: BillingTier;
  if (priceEntry) {
    tier = priceEntry.tier;
  } else if (existing && existing.tier !== 'free') {
    tier = existing.tier;
  } else {
    // Unknown/missing price on a paid subscription: grant the lower Sync tier,
    // never Ask.
    tier = 'sync';
  }

  const billingInterval: BillingInterval | null = priceEntry
    ? priceEntry.interval
    : existing?.billing_interval ?? null;

  let graceUntil: string | null = null;
  if (status === 'past_due') {
    if (
      existing &&
      existing.status === 'past_due' &&
      existing.grace_until &&
      Date.parse(existing.grace_until) > nowMs
    ) {
      graceUntil = existing.grace_until;
    } else {
      graceUntil = new Date(
        occurredMs + config.gracePeriodDays * 24 * 60 * 60 * 1000,
      ).toISOString();
    }
  }

  let canceledAt: string | null = null;
  if (status === 'cancelled') {
    canceledAt =
      asIsoOrNull(data.canceled_at) ??
      asIsoOrNull(event.occurred_at) ??
      new Date(nowMs).toISOString();
  }

  const periodEnd =
    asIsoOrNull(data.current_billing_period?.ends_at) ??
    asIsoOrNull(data.current_period_end) ??
    existing?.current_period_end ??
    null;

  return {
    user_id: userId,
    tier,
    status,
    paddle_customer_id:
      (typeof data.customer_id === 'string' && data.customer_id) ||
      existing?.paddle_customer_id ||
      null,
    paddle_subscription_id:
      (typeof data.id === 'string' && data.id) ||
      existing?.paddle_subscription_id ||
      null,
    paddle_price_id: priceId ?? existing?.paddle_price_id ?? null,
    billing_interval: billingInterval,
    current_period_end: periodEnd,
    grace_until: graceUntil,
    canceled_at: canceledAt,
  };
}

// Effective access helpers mirror the database RLS predicates, so server
// handlers can make the same decision before touching rows.
export function isEntitlementActive(
  entitlement: Pick<EntitlementPatch, 'tier' | 'status' | 'grace_until'>,
  nowMs: number = Date.now(),
): boolean {
  if (entitlement.tier !== 'sync' && entitlement.tier !== 'ask') return false;
  if (entitlement.status === 'active' || entitlement.status === 'trialing') return true;
  if (entitlement.status === 'past_due' && entitlement.grace_until) {
    const grace = Date.parse(entitlement.grace_until);
    return !Number.isNaN(grace) && grace > nowMs;
  }
  return false;
}
