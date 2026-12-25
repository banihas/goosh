import type { EntitlementSummary } from '../sync/entitlement';

export interface CloudAvailabilityInput {
  configured: boolean;
  hostedCloud: boolean;
  askSelfHosted: boolean;
  signedIn: boolean;
  entitlement: EntitlementSummary | null;
}

export type CloudAvailabilityReason =
  | 'available'
  | 'not_configured'
  | 'signed_out'
  | 'upgrade'
  | 'self_host_disabled';

export interface CloudAvailability {
  available: boolean;
  reason: CloudAvailabilityReason;
  message: string;
  actionHref: string | null;
  actionLabel: string | null;
}

export function cloudKnowledgeAvailable(input: CloudAvailabilityInput): boolean {
  if (!input.configured || !input.signedIn) return false;
  if (input.hostedCloud) return input.entitlement?.askEnabled === true;
  return input.askSelfHosted;
}

export function cloudKnowledgeAvailability(
  input: CloudAvailabilityInput,
): CloudAvailability {
  if (!input.configured) {
    return {
      available: false,
      reason: 'not_configured',
      message:
        'Cloud Graph RAG needs an optional Supabase backend. This build is local-only — on-device retrieval, notes, and search keep working offline.',
      actionHref: null,
      actionLabel: null,
    };
  }
  if (!input.signedIn) {
    return {
      available: false,
      reason: 'signed_out',
      message:
        'Sign in under Sync & Account to use Cloud Graph RAG across your devices. Local retrieval stays free and offline.',
      actionHref: '/settings?section=sync',
      actionLabel: 'Sign in to sync',
    };
  }
  if (input.hostedCloud) {
    if (input.entitlement?.askEnabled) {
      return {
        available: true,
        reason: 'available',
        message: 'Cloud Graph RAG is active for this workspace.',
        actionHref: null,
        actionLabel: null,
      };
    }
    return {
      available: false,
      reason: 'upgrade',
      message:
        input.entitlement?.syncEnabled
          ? 'Sync is active, but Cloud Graph RAG and hosted cited Ask are included with Goosh Ask. On-device retrieval stays unchanged.'
          : 'Cloud Graph RAG and hosted cited Ask are included with Goosh Ask. Local retrieval stays free and offline.',
      actionHref: '/settings?section=account',
      actionLabel: 'See plans in Account & Billing',
    };
  }
  if (!input.askSelfHosted) {
    return {
      available: false,
      reason: 'self_host_disabled',
      message:
        'This self-hosted backend has sync configured, but Cloud Graph RAG is not enabled yet. Local retrieval stays available.',
      actionHref: '/settings?section=sync',
      actionLabel: 'Sync settings',
    };
  }
  return {
    available: true,
    reason: 'available',
    message: 'Cloud Graph RAG is active on this self-hosted backend.',
    actionHref: null,
    actionLabel: null,
  };
}
