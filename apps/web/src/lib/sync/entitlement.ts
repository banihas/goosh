export type EntitlementTier = 'free' | 'sync' | 'ask';
export type EntitlementStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'cancelled'
  | 'expired';

export interface EntitlementSummary {
  hosted: boolean;
  tier: EntitlementTier;
  status: EntitlementStatus;
  syncEnabled: boolean;
  askEnabled: boolean;
  currentPeriodEnd: number | null;
  graceUntil: number | null;
  canceledAt: number | null;
  hasBillingAccount: boolean;
  hasSubscription: boolean;
  updatedAt: number | null;
}

export function selfHostedEntitlement(): EntitlementSummary {
  return {
    hosted: false,
    tier: 'free',
    status: 'active',
    syncEnabled: true,
    askEnabled: false,
    currentPeriodEnd: null,
    graceUntil: null,
    canceledAt: null,
    hasBillingAccount: false,
    hasSubscription: false,
    updatedAt: null,
  };
}

export function hostedFreeEntitlement(): EntitlementSummary {
  return {
    hosted: true,
    tier: 'free',
    status: 'active',
    syncEnabled: false,
    askEnabled: false,
    currentPeriodEnd: null,
    graceUntil: null,
    canceledAt: null,
    hasBillingAccount: false,
    hasSubscription: false,
    updatedAt: null,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asTier(value: unknown): EntitlementTier {
  return value === 'sync' || value === 'ask' ? value : 'free';
}

function asStatus(value: unknown): EntitlementStatus {
  if (
    value === 'active' ||
    value === 'trialing' ||
    value === 'past_due' ||
    value === 'cancelled' ||
    value === 'expired'
  ) {
    return value;
  }
  return 'active';
}

function asIsoMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Parses the JSON returned by the `get_my_entitlement()` SQL helper. */
export function parseEntitlement(raw: unknown): EntitlementSummary {
  const record = asRecord(raw);
  if (!record) return hostedFreeEntitlement();
  const hosted = record.hosted === true || record.hosted_mode === true;
  const tier = asTier(record.tier);
  const status = asStatus(record.status);
  const syncEnabled =
    record.sync_enabled === true || (!hosted && tier === 'free');
  return {
    hosted,
    tier,
    status,
    syncEnabled,
    askEnabled: record.ask_enabled === true,
    currentPeriodEnd: asIsoMs(record.current_period_end),
    graceUntil: asIsoMs(record.grace_until),
    canceledAt: asIsoMs(record.canceled_at),
    hasBillingAccount: record.has_billing_account === true,
    hasSubscription: Boolean(record.paddle_subscription_id),
    updatedAt: asIsoMs(record.updated_at),
  };
}

export function planLabel(entitlement: EntitlementSummary | null): string {
  if (!entitlement) return 'Free';
  if (!entitlement.hosted) return 'Self-hosted sync (free)';
  if (entitlement.tier === 'ask') return 'Goosh Ask';
  if (entitlement.tier === 'sync') return 'Goosh Sync';
  return 'Free';
}

export function formatPlanDate(timestamp: number | null): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function entitlementStatusLine(
  entitlement: EntitlementSummary,
  nowMs: number = Date.now(),
): string {
  if (!entitlement.hosted) {
    return 'Free self-hosted sync — no billing account needed.';
  }
  if (entitlement.tier === 'free') {
    return 'Local use is free; hosted Goosh Sync is not active on this account.';
  }
  switch (entitlement.status) {
    case 'trialing':
      return entitlement.currentPeriodEnd
        ? `Trialing until ${formatPlanDate(entitlement.currentPeriodEnd)}.`
        : 'Trialing.';
    case 'past_due': {
      if (entitlement.graceUntil && entitlement.graceUntil > nowMs) {
        return `Payment is past due. Sync stays on until ${formatPlanDate(entitlement.graceUntil)}; update billing to keep it running.`;
      }
      return 'Payment is past due and the grace period has ended. Sync is paused; your synced data is retained for a limited window.';
    }
    case 'cancelled':
      return 'Subscription cancelled. Sync is paused; your synced data is retained for a limited window.';
    case 'expired':
      return 'Subscription expired. Sync is paused; your synced data is retained for a limited window.';
    case 'active':
    default:
      return entitlement.currentPeriodEnd
        ? `Active — renews ${formatPlanDate(entitlement.currentPeriodEnd)}.`
        : 'Active.';
  }
}

export function syncPausedMessage(entitlement: EntitlementSummary): string {
  if (entitlement.status === 'past_due') {
    return 'Your Goosh Sync grace period has ended. Renew in Settings → Account & Billing to resume sync. Your local library is unchanged.';
  }
  return 'Goosh Sync is not active for this account. Your local library is unchanged; see Settings → Account & Billing to upgrade.';
}
