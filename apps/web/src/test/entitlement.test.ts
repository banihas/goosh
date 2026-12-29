import { describe, expect, it } from 'vitest';
import {
  entitlementStatusLine,
  hostedFreeEntitlement,
  parseEntitlement,
  planLabel,
  selfHostedEntitlement,
  syncAccessDescription,
  syncAccessLabel,
  syncPausedMessage,
} from '../lib/sync/entitlement';
import { resolveSupabaseConfig, supabaseEnvExample } from '../lib/sync/config';

describe('entitlement parsing and display', () => {
  it('parses the SQL get_my_entitlement payload for an active Sync plan', () => {
    const parsed = parseEntitlement({
      hosted: true,
      hosted_mode: true,
      tier: 'sync',
      status: 'active',
      sync_enabled: true,
      ask_enabled: false,
      current_period_end: '2027-01-21T12:00:00.000Z',
      grace_until: null,
      canceled_at: null,
      has_billing_account: true,
      paddle_subscription_id: 'linked',
      updated_at: '2026-12-21T12:00:00.000Z',
    });
    expect(parsed).toEqual({
      hosted: true,
      tier: 'sync',
      status: 'active',
      syncEnabled: true,
      askEnabled: false,
      inviteRequired: false,
      isAdmin: false,
      syncAccess: 'active',
      currentPeriodEnd: Date.parse('2027-01-21T12:00:00.000Z'),
      graceUntil: null,
      canceledAt: null,
      hasBillingAccount: true,
      hasSubscription: true,
      updatedAt: Date.parse('2026-12-21T12:00:00.000Z'),
    });
    expect(planLabel(parsed)).toBe('Goosh Sync');
    expect(entitlementStatusLine(parsed)).toContain('renews 2027-01-21');
  });

  it('parses Ask, free hosted, and self-hosted states', () => {
    const ask = parseEntitlement({
      hosted: true,
      tier: 'ask',
      status: 'trialing',
      sync_enabled: true,
      ask_enabled: true,
      has_billing_account: true,
      paddle_subscription_id: 'linked',
    });
    expect(planLabel(ask)).toBe('Goosh Ask');
    expect(ask.askEnabled).toBe(true);
    expect(entitlementStatusLine(ask)).toBe('Trialing.');

    const freeHosted = parseEntitlement({
      hosted: true,
      tier: 'free',
      status: 'active',
      sync_enabled: false,
      ask_enabled: false,
    });
    expect(freeHosted.syncEnabled).toBe(false);
    expect(planLabel(freeHosted)).toBe('Free');
    expect(syncPausedMessage(freeHosted)).toContain('not active');

    const selfHosted = parseEntitlement({
      hosted: false,
      tier: 'free',
      status: 'active',
      sync_enabled: true,
      ask_enabled: false,
    });
    expect(selfHosted.syncEnabled).toBe(true);
    expect(planLabel(selfHosted)).toBe('Self-hosted sync (free)');

    const invited = parseEntitlement({
      hosted: false,
      tier: 'free',
      status: 'active',
      sync_enabled: true,
      invite_required: false,
      is_admin: false,
      sync_access: 'active',
      ask_enabled: false,
    });
    expect(invited).toMatchObject({
      syncEnabled: true,
      inviteRequired: false,
      isAdmin: false,
      syncAccess: 'active',
    });
    const inviteRequired = parseEntitlement({
      hosted: false,
      tier: 'free',
      status: 'active',
      sync_enabled: false,
      invite_required: true,
      is_admin: false,
      sync_access: 'invite_required',
      ask_enabled: false,
    });
    expect(inviteRequired).toMatchObject({
      syncEnabled: false,
      inviteRequired: true,
      syncAccess: 'invite_required',
    });
    expect(entitlementStatusLine(inviteRequired)).toContain('invite');
    expect(syncPausedMessage(inviteRequired)).toContain('invite-only');
    expect(syncAccessLabel(inviteRequired)).toBe('Invite required');
    const admin = parseEntitlement({
      hosted: false,
      sync_enabled: true,
      invite_required: false,
      is_admin: true,
      sync_access: 'active',
    });
    expect(syncAccessLabel(admin)).toContain('Admin');
    expect(syncAccessDescription(admin, 'admin@example.com')).toContain('admin');
    expect(syncAccessDescription(inviteRequired, 'reader@example.com')).toContain(
      'invite-only',
    );

    expect(selfHostedEntitlement()).toMatchObject({
      hosted: false,
      syncEnabled: true,
    });
    expect(hostedFreeEntitlement()).toMatchObject({
      hosted: true,
      syncEnabled: false,
    });
  });

  it('reports past-due grace windows and expired grace', () => {
    const grace = parseEntitlement({
      hosted: true,
      tier: 'sync',
      status: 'past_due',
      sync_enabled: true,
      grace_until: '2027-01-01T00:00:00.000Z',
      current_period_end: '2027-01-05T00:00:00.000Z',
    });
    expect(
      entitlementStatusLine(grace, Date.parse('2026-12-28T00:00:00.000Z')),
    ).toContain('Sync stays on until 2027-01-01');
    expect(
      entitlementStatusLine(grace, Date.parse('2027-01-02T00:00:00.000Z')),
    ).toContain('grace period has ended');
    expect(syncPausedMessage(grace)).toContain('grace period has ended');

    const cancelled = parseEntitlement({
      hosted: true,
      tier: 'sync',
      status: 'cancelled',
      sync_enabled: false,
    });
    expect(entitlementStatusLine(cancelled)).toContain('Subscription cancelled');
    expect(entitlementStatusLine(cancelled)).toContain('retained');
  });

  it('falls back safely for malformed payloads', () => {
    const fallback = parseEntitlement(null);
    expect(fallback).toMatchObject({
      hosted: true,
      tier: 'free',
      status: 'active',
      syncEnabled: false,
    });
    const weird = parseEntitlement({
      hosted: 'yes',
      tier: 'enterprise',
      status: 'mystery',
      sync_enabled: true,
    });
    expect(weird.tier).toBe('free');
    expect(weird.status).toBe('active');
  });
});

describe('hosted cloud client config', () => {
  it('enables billing UI only when VITE_GOOSH_HOSTED is true and sync is configured', () => {
    expect(
      resolveSupabaseConfig({
        VITE_SUPABASE_URL: 'https://project.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'anon-key',
        VITE_GOOSH_HOSTED: 'true',
      }),
    ).toEqual({
      url: 'https://project.supabase.co',
      anonKey: 'anon-key',
      configured: true,
      hostedCloud: true,
      askSelfHosted: false,
    });
    expect(
      resolveSupabaseConfig({
        VITE_SUPABASE_URL: 'https://project.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'anon-key',
        VITE_GOOSH_ASK_ENABLED: 'true',
      }),
    ).toMatchObject({ askSelfHosted: true, hostedCloud: false });
    expect(
      resolveSupabaseConfig({
        VITE_SUPABASE_URL: 'https://project.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'anon-key',
        VITE_GOOSH_HOSTED: 'false',
      }).hostedCloud,
    ).toBe(false);
    expect(
      resolveSupabaseConfig({
        VITE_SUPABASE_URL: '',
        VITE_SUPABASE_ANON_KEY: '',
        VITE_GOOSH_HOSTED: 'true',
      }),
    ).toMatchObject({ configured: false, hostedCloud: true });
  });

  it('documents the hosted flag in the generated env example', () => {
    expect(supabaseEnvExample()).toContain('VITE_GOOSH_HOSTED=false');
    expect(supabaseEnvExample()).toContain('VITE_GOOSH_ASK_ENABLED=false');
  });
});
