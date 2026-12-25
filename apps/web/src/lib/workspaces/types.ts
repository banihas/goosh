export type WorkspaceRole = 'owner' | 'editor' | 'commenter' | 'viewer';
export type InvitableRole = 'editor' | 'commenter' | 'viewer';
export type WorkspaceKind = 'personal' | 'shared';
export type InvitationStatus = 'pending' | 'revoked' | 'expired' | 'accepted';

export interface WorkspaceSummary {
  id: string;
  name: string;
  kind: WorkspaceKind;
  ownerId: string | null;
  role: WorkspaceRole;
  isOwner: boolean;
  hostActive: boolean;
  memberCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceMember {
  userId: string;
  displayName: string;
  role: WorkspaceRole;
  isYou: boolean;
  joinedAt: number;
}

export interface WorkspaceInvitation {
  id: string;
  role: InvitableRole;
  email: string | null;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  acceptedAt: number | null;
  status: InvitationStatus;
}

export interface WorkspaceDetail {
  workspace: WorkspaceSummary;
  members: WorkspaceMember[];
  invitations: WorkspaceInvitation[];
}

export interface CreatedInvitation {
  invitation: WorkspaceInvitation;
  /** Raw one-time invite token. Never persist or log outside this flow. */
  token: string;
  joinPath: string;
  joinUrl: string;
}

export interface AcceptInvitationResult {
  workspace: {
    id: string;
    name: string;
    kind: WorkspaceKind;
  };
  role: WorkspaceRole;
  alreadyMember: boolean;
}
