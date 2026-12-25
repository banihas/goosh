// Availability gate for hosting Goosh co-reading rooms (Phase 8c). Viewing /
// joining rooms by link does not need this gate; only hosting does.

import type { EntitlementSummary } from '../sync/entitlement';

export type RoomsAvailabilityReason =
  | 'not_configured'
  | 'signed_out'
  | 'collab_required'
  | 'available';

export interface RoomsAvailability {
  available: boolean;
  reason: RoomsAvailabilityReason;
  message: string;
  actionHref: string | null;
  actionLabel: string | null;
}

export interface RoomsAvailabilityInput {
  configured: boolean;
  hostedCloud: boolean;
  signedIn: boolean;
  entitlement: EntitlementSummary | null;
}

export function collabEntitlementActive(
  entitlement: EntitlementSummary | null,
): boolean {
  if (!entitlement) return false;
  // Self-hosted backends always allow collaboration; hosted plans require an
  // active Sync/Ask entitlement (grace periods are baked into syncEnabled).
  if (!entitlement.hosted) return true;
  return entitlement.syncEnabled === true;
}

export function roomsAvailability(
  input: RoomsAvailabilityInput,
): RoomsAvailability {
  if (!input.configured) {
    return {
      available: false,
      reason: 'not_configured',
      message:
        'Live co-reading rooms need an optional Supabase backend. Your local library stays free and private on this device.',
      actionHref: null,
      actionLabel: null,
    };
  }
  if (!input.signedIn) {
    return {
      available: false,
      reason: 'signed_out',
      message:
        'Sign in to host a live room. Anyone with a guest link can join without an account.',
      actionHref: '/settings?section=sync',
      actionLabel: 'Sign in to host',
    };
  }
  if (input.hostedCloud && !collabEntitlementActive(input.entitlement)) {
    return {
      available: false,
      reason: 'collab_required',
      message:
        'Hosting a live room needs a Goosh Cloud plan with collaboration (Sync or Ask). Guests can still join rooms you’re invited to by link.',
      actionHref: '/settings?section=sync',
      actionLabel: 'View plans',
    };
  }
  return {
    available: true,
    reason: 'available',
    message: input.hostedCloud
      ? 'Host a live room from a document, note, or shared note.'
      : 'Live rooms are available on this self-hosted backend.',
    actionHref: null,
    actionLabel: null,
  };
}
