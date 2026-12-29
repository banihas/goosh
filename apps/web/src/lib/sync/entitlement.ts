export type EntitlementTier = 'free' | 'sync' | 'ask';
export type EntitlementStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'cancelled'
  | 'expired';

export type SyncAccessState =
  | 'active'
  | 'invite_required'
  | 'signed_out'
  | 'inactive';

export interface EntitlementSummary {
  hosted: boolean;
  tier: EntitlementTier;
  status: EntitlementStatus;
  syncEnabled: boolean;
  askEnabled: boolean;
  inviteRequired?: boolean;
  isAdmin?: boolean;
  syncAccess?: SyncAccessState;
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
    inviteRequired: false,
    isAdmin: false,
    syncAccess: 'active',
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
    inviteRequired: false,
    isAdmin: false,
    syncAccess: 'inactive',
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

function asSyncAccess(value: unknown): SyncAccessState | null {
  return value === 'active' ||
    value === 'invite_required' ||
    value === 'signed_out' ||
    value === 'inactive'
    ? value
    : null;
}

/** Parses the JSON returned by the `get_my_entitlement()` SQL helper. */
export function parseEntitlement(raw: unknown): EntitlementSummary {
  const record = asRecord(raw);
  if (!record) return hostedFreeEntitlement();
  const hosted = record.hosted === true || record.hosted_mode === true;
  const tier = asTier(record.tier);
  const status = asStatus(record.status);
  const syncEnabled =
    typeof record.sync_enabled === 'boolean'
      ? record.sync_enabled
      : !hosted && tier === 'free';
  const inviteRequired =
    typeof record.invite_required === 'boolean'
      ? record.invite_required
      : !syncEnabled && !hosted;
  const syncAccess =
    asSyncAccess(record.sync_access) ??
    (syncEnabled ? 'active' : inviteRequired ? 'invite_required' : 'inactive');
  return {
    hosted,
    tier,
    status,
    syncEnabled,
    askEnabled: record.ask_enabled === true,
    inviteRequired,
    isAdmin: record.is_admin === true,
    syncAccess,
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
    if (entitlement.inviteRequired) {
      return 'Cloud sync is invite-only on this backend; this account needs an invite.';
    }
    return 'Free self-hosted sync — no billing account needed.';
  }
  if (entitlement.tier === 'free') {
    if (entitlement.inviteRequired) {
      return 'Local use is free; cloud sync requires an invite on this account.';
    }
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
  if (entitlement.inviteRequired) return inviteRequiredMessage();
  if (entitlement.status === 'past_due') {
    return 'Your Goosh Sync grace period has ended. Renew in Settings → Account & Billing to resume sync. Your local library is unchanged.';
  }
  return 'Goosh Sync is not active for this account. Your local library is unchanged; see Settings → Account & Billing to upgrade.';
}

export function inviteRequiredMessage(): string {
  return 'Cloud sync is invite-only. This account isn’t invited yet — ask a cloud-sync admin to add your email. Your local library stays on this device and still works offline.';
}

export function syncAccessLabel(entitlement: EntitlementSummary | null): string {
  if (!entitlement) return 'Checking…';
  if (entitlement.isAdmin) return 'Admin · Sync active';
  if (entitlement.syncEnabled) {
    if (entitlement.hosted && (entitlement.tier === 'sync' || entitlement.tier === 'ask')) {
      return `${planLabel(entitlement)} · Sync active`;
    }
    return 'Invited · Sync active';
  }
  if (entitlement.inviteRequired) return 'Invite required';
  return 'Sync inactive';
}

export function syncAccessDescription(
  entitlement: EntitlementSummary | null,
  email: string | null,
): string {
  if (!entitlement) return 'Checking cloud sync access…';
  if (entitlement.syncEnabled) {
    if (entitlement.isAdmin) {
      return 'This account is a cloud-sync admin and can sync and manage invites.';
    }
    if (entitlement.hosted && (entitlement.tier === 'sync' || entitlement.tier === 'ask')) {
      return 'Cloud sync is active for this account.';
    }
    return 'This account was invited to cloud sync and syncs free.';
  }
  if (entitlement.inviteRequired) {
    return email
      ? `Cloud sync is invite-only. ${email} needs an invite from a cloud-sync admin; local use stays free.`
      : inviteRequiredMessage();
  }
  return entitlementStatusLine(entitlement);
}
