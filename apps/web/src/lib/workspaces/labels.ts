import type { InvitableRole, WorkspaceRole } from './types';

export const ROLE_LABELS: Record<WorkspaceRole, string> = {
  owner: 'Owner',
  editor: 'Editor',
  commenter: 'Commenter',
  viewer: 'Viewer',
};

export const ROLE_DESCRIPTIONS: Record<WorkspaceRole, string> = {
  owner:
    'Owners manage members, roles, invite links, the workspace name, and deletion. Only owners can change membership.',
  editor:
    'Editors can edit shared notes and workspace content when co-editing arrives in the next step. Only owners manage members and invites.',
  commenter:
    'Commenters can comment on shared notes when comments arrive in the next step. Only owners manage members and invites.',
  viewer:
    'Viewers have read-only access to shared workspace content when it arrives in the next step. Only owners manage members and invites.',
};

export const INVITABLE_ROLE_OPTIONS: Array<{
  value: InvitableRole;
  label: string;
  description: string;
}> = [
  {
    value: 'editor',
    label: 'Editor',
    description: 'Can edit shared notes and content.',
  },
  {
    value: 'commenter',
    label: 'Commenter',
    description: 'Can read and add comments.',
  },
  {
    value: 'viewer',
    label: 'Viewer',
    description: 'Read-only access.',
  },
];

export const EXPIRY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: '1 hour' },
  { value: 24, label: '24 hours' },
  { value: 168, label: '7 days (default)' },
  { value: 720, label: '30 days (maximum)' },
];

export function formatWorkspaceDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function invitationStatusLabel(
  status: 'pending' | 'revoked' | 'expired' | 'accepted',
): string {
  switch (status) {
    case 'revoked':
      return 'Revoked';
    case 'expired':
      return 'Expired';
    case 'accepted':
      return 'Accepted';
    case 'pending':
    default:
      return 'Pending';
  }
}
