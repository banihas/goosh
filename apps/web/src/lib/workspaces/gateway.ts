import type { EntitlementSummary } from '../sync/entitlement';
import { getSupabaseConfig, type SupabaseRuntimeConfig } from '../sync/config';
import { getSupabaseClient } from '../sync/gateway';
import type {
  AcceptInvitationResult,
  CreatedInvitation,
  InvitableRole,
  InvitationStatus,
  WorkspaceDetail,
  WorkspaceInvitation,
  WorkspaceKind,
  WorkspaceMember,
  WorkspaceRole,
  WorkspaceSummary,
} from './types';

export type { WorkspaceDetail, WorkspaceInvitation, WorkspaceMember, WorkspaceSummary };

export type WorkspacesErrorCode =
  | 'unauthorized'
  | 'collab_required'
  | 'host_inactive'
  | 'not_member'
  | 'owner_required'
  | 'not_found'
  | 'member_not_found'
  | 'invite_invalid'
  | 'invite_expired'
  | 'invite_revoked'
  | 'invite_used'
  | 'email_mismatch'
  | 'member_cap_reached'
  | 'pending_invite_cap_reached'
  | 'workspace_cap_reached'
  | 'last_owner'
  | 'personal_workspace'
  | 'publications_exist'
  | 'rate_limited'
  | 'invalid_name'
  | 'invalid_role'
  | 'invalid_email'
  | 'invalid_expiry'
  | 'invalid_token'
  | 'invalid_display_name'
  | 'invalid_payload'
  | 'invalid_workspace'
  | 'invalid_user'
  | 'payload_too_large'
  | 'storage_error'
  | 'not_configured'
  | 'offline'
  | 'invalid_response'
  | 'request_failed';

export class WorkspacesException extends Error {
  readonly code: WorkspacesErrorCode;
  readonly status: number;

  constructor(message: string, code: WorkspacesErrorCode, status = 0) {
    super(message);
    this.name = 'WorkspacesException';
    this.code = code;
    this.status = status;
  }
}

const KNOWN_ERROR_CODES: Record<string, true> = {
  unauthorized: true,
  collab_required: true,
  host_inactive: true,
  not_member: true,
  owner_required: true,
  not_found: true,
  member_not_found: true,
  invite_invalid: true,
  invite_expired: true,
  invite_revoked: true,
  invite_used: true,
  email_mismatch: true,
  member_cap_reached: true,
  pending_invite_cap_reached: true,
  workspace_cap_reached: true,
  last_owner: true,
  personal_workspace: true,
  publications_exist: true,
  rate_limited: true,
  invalid_name: true,
  invalid_role: true,
  invalid_email: true,
  invalid_expiry: true,
  invalid_token: true,
  invalid_display_name: true,
  invalid_payload: true,
  invalid_workspace: true,
  invalid_user: true,
  payload_too_large: true,
  storage_error: true,
};

export function workspaceErrorCode(
  status: number,
  rawCode: string,
): WorkspacesErrorCode {
  const code = rawCode.trim().toLowerCase();
  if (code === 'sync_required' || code === 'ask_required') return 'collab_required';
  if (code === 'not_owner' || code === 'forbidden') return 'owner_required';
  if (KNOWN_ERROR_CODES[code] === true) return code as WorkspacesErrorCode;
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'collab_required';
  if (status === 404) return 'not_found';
  if (status === 413) return 'payload_too_large';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'storage_error';
  return 'request_failed';
}

export function workspacesErrorMessage(error: unknown): string {
  if (error instanceof WorkspacesException) {
    switch (error.code) {
      case 'unauthorized':
        return 'Sign in under Sync & Account to use shared workspaces.';
      case 'collab_required':
        return 'Shared workspaces on Goosh Cloud are included with Goosh Sync and Goosh Ask. Upgrade in Settings → Account & Billing; local libraries stay free.';
      case 'host_inactive':
        return 'This shared workspace is paused because the host’s cloud subscription isn’t active. Local libraries stay intact, and access resumes when an owner renews.';
      case 'not_member':
        return 'You’re not a member of this shared workspace. Ask an owner for an invite link.';
      case 'owner_required':
        return 'Only workspace owners can do that.';
      case 'not_found':
        return 'That shared workspace doesn’t exist or was deleted.';
      case 'member_not_found':
        return 'That member is no longer in this workspace. Refresh and try again.';
      case 'invite_invalid':
        return 'This invite link isn’t valid. Ask an owner for a new link.';
      case 'invite_expired':
        return 'This invite link has expired. Ask an owner for a new link.';
      case 'invite_revoked':
        return 'This invite link was revoked by a workspace owner.';
      case 'invite_used':
        return 'This invite link has already been used.';
      case 'email_mismatch':
        return 'This invite was sent to a different email address. Sign in with that account or ask for a new invite.';
      case 'member_cap_reached':
        return 'This shared workspace has reached its 50-member limit.';
      case 'pending_invite_cap_reached':
        return 'This workspace already has 20 pending invitations. Revoke one or wait for it to expire.';
      case 'workspace_cap_reached':
        return 'You can own up to 10 shared workspaces. Delete one you no longer need.';
      case 'last_owner':
        return 'A shared workspace needs at least one owner. Promote another member before changing or leaving.';
      case 'personal_workspace':
        return 'Personal workspaces can’t be managed as shared workspaces.';
      case 'publications_exist':
        return 'Unpublish and remove this workspace’s hosted publications before deleting it.';
      case 'rate_limited':
        return 'Too many requests. Wait a moment and try again.';
      case 'invalid_name':
        return 'Use 1–80 characters for the workspace name.';
      case 'invalid_role':
        return 'Choose a valid workspace role.';
      case 'invalid_email':
        return 'Enter a valid email address, or leave it blank.';
      case 'invalid_expiry':
        return 'Choose an invite expiry between 1 hour and 30 days.';
      case 'invalid_display_name':
        return 'Use 1–60 characters for your display name.';
      case 'payload_too_large':
        return 'That request was too large. Try again with shorter text.';
      case 'not_configured':
        return 'Shared workspaces need an optional Supabase backend. Local libraries stay free and work offline.';
      case 'offline':
        return 'Could not reach Goosh Cloud. Check your connection and try again.';
      case 'invalid_response':
        return 'Goosh Cloud returned an unexpected response. Try again.';
      case 'storage_error':
        return 'Goosh Cloud couldn’t complete that request right now. Try again in a moment.';
      case 'invalid_payload':
      case 'invalid_workspace':
      case 'invalid_user':
      case 'invalid_token':
      case 'request_failed':
      default:
        return 'Shared workspace request failed. Refresh and try again.';
    }
  }
  return 'Shared workspace request failed. Refresh and try again.';
}

export interface WorkspacesAvailabilityInput {
  configured: boolean;
  hostedCloud: boolean;
  signedIn: boolean;
  entitlement: EntitlementSummary | null;
}

export interface WorkspacesAvailability {
  available: boolean;
  reason: 'available' | 'not_configured' | 'signed_out' | 'collab_required';
  message: string;
  actionHref: string | null;
  actionLabel: string | null;
}

export function workspacesAvailability(
  input: WorkspacesAvailabilityInput,
): WorkspacesAvailability {
  if (!input.configured) {
    return {
      available: false,
      reason: 'not_configured',
      message:
        'Shared workspaces need an optional Supabase backend. Your local library stays free and private on this device.',
      actionHref: null,
      actionLabel: null,
    };
  }
  if (!input.signedIn) {
    return {
      available: false,
      reason: 'signed_out',
      message:
        'Sign in under Sync & Account to create shared workspaces or accept an invite. Free accounts can join when invited.',
      actionHref: '/settings?section=sync',
      actionLabel: 'Sign in to collaborate',
    };
  }
  if (!input.hostedCloud) {
    return {
      available: true,
      reason: 'available',
      message: 'Shared workspaces are available on this self-hosted backend.',
      actionHref: null,
      actionLabel: null,
    };
  }
  if (input.entitlement?.syncEnabled) {
    return {
      available: true,
      reason: 'available',
      message: 'Shared workspaces are included with your Goosh Sync or Goosh Ask plan.',
      actionHref: null,
      actionLabel: null,
    };
  }
  return {
    available: false,
    reason: 'collab_required',
    message:
      'Shared workspaces on Goosh Cloud are included with Goosh Sync and Goosh Ask. Local libraries stay free; invited free accounts can join once a host invites them.',
    actionHref: '/settings?section=account',
    actionLabel: 'See plans in Account & Billing',
  };
}

export function buildJoinPath(token: string): string {
  return `/join/${encodeURIComponent(token)}`;
}

export function buildJoinUrl(token: string, origin?: string): string {
  const path = buildJoinPath(token);
  const base =
    origin ?? (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : '');
  return base ? `${base.replace(/\/+$/, '')}${path}` : path;
}

export interface WorkspacesGateway {
  createWorkspace(name: string): Promise<WorkspaceSummary>;
  listWorkspaces(): Promise<WorkspaceSummary[]>;
  getWorkspace(workspaceId: string): Promise<WorkspaceDetail>;
  listMembers(workspaceId: string): Promise<WorkspaceDetail>;
  createInvitation(request: {
    workspaceId: string;
    role: InvitableRole;
    email?: string;
    expiresInHours?: number;
  }): Promise<CreatedInvitation>;
  listInvitations(workspaceId: string): Promise<WorkspaceInvitation[]>;
  revokeInvitation(workspaceId: string, invitationId: string): Promise<WorkspaceInvitation>;
  acceptInvitation(token: string): Promise<AcceptInvitationResult>;
  updateMemberRole(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember>;
  removeMember(workspaceId: string, userId: string): Promise<void>;
  renameWorkspace(workspaceId: string, name: string): Promise<WorkspaceSummary>;
  deleteWorkspace(workspaceId: string): Promise<void>;
  updateDisplayName(displayName: string): Promise<string>;
}

export interface WorkspacesGatewayDeps {
  fetchImpl?: typeof fetch;
  getConfig?: () => SupabaseRuntimeConfig;
  getSessionToken?: () => Promise<string | null>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asDateMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function asRole(value: unknown): WorkspaceRole | null {
  return value === 'owner' ||
    value === 'editor' ||
    value === 'commenter' ||
    value === 'viewer'
    ? value
    : null;
}

function asInvitableRole(value: unknown): InvitableRole | null {
  return value === 'editor' || value === 'commenter' || value === 'viewer'
    ? value
    : null;
}

function asInvitationStatus(value: unknown): InvitationStatus {
  return value === 'revoked' || value === 'expired' || value === 'accepted'
    ? value
    : 'pending';
}

function asKind(value: unknown): WorkspaceKind {
  return value === 'shared' ? 'shared' : 'personal';
}

export function parseWorkspaceSummary(raw: unknown): WorkspaceSummary | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const name = asString(record.name);
  const role = asRole(record.role);
  if (!id || !name || !role) return null;
  return {
    id,
    name,
    kind: asKind(record.kind),
    ownerId: asNullableString(record.ownerId),
    role,
    isOwner: record.isOwner === true || role === 'owner',
    hostActive: record.hostActive !== false,
    memberCount: Math.max(1, asNumber(record.memberCount, 1)),
    createdAt: asDateMs(record.createdAt) ?? 0,
    updatedAt: asDateMs(record.updatedAt) ?? 0,
  };
}

function parseMember(raw: unknown): WorkspaceMember | null {
  const record = asRecord(raw);
  if (!record) return null;
  const userId = asString(record.userId);
  const role = asRole(record.role);
  if (!userId || !role) return null;
  return {
    userId,
    displayName: asString(record.displayName) || 'Member',
    role,
    isYou: record.isYou === true,
    joinedAt: asDateMs(record.joinedAt) ?? 0,
  };
}

function parseInvitation(raw: unknown): WorkspaceInvitation | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const role = asInvitableRole(record.role);
  if (!id || !role) return null;
  return {
    id,
    role,
    email: asNullableString(record.email),
    createdAt: asDateMs(record.createdAt) ?? 0,
    expiresAt: asDateMs(record.expiresAt) ?? 0,
    revokedAt: asDateMs(record.revokedAt),
    acceptedAt: asDateMs(record.acceptedAt),
    status: asInvitationStatus(record.status),
  };
}

function invalidResponse(): WorkspacesException {
  return new WorkspacesException(
    workspacesErrorMessage(
      new WorkspacesException('', 'invalid_response', 502),
    ),
    'invalid_response',
    502,
  );
}

export class SupabaseWorkspacesGateway implements WorkspacesGateway {
  private readonly deps: WorkspacesGatewayDeps;

  constructor(deps: WorkspacesGatewayDeps = {}) {
    this.deps = deps;
  }

  private config(): SupabaseRuntimeConfig {
    return (this.deps.getConfig ?? getSupabaseConfig)();
  }

  private async sessionToken(): Promise<string | null> {
    if (this.deps.getSessionToken) return this.deps.getSessionToken();
    const client = getSupabaseClient();
    if (!client) return null;
    try {
      const { data } = await client.auth.getSession();
      return data.session?.access_token ?? null;
    } catch {
      return null;
    }
  }

  private async invoke(
    functionName: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const config = this.config();
    if (!config.configured) {
      throw new WorkspacesException(
        workspacesErrorMessage(new WorkspacesException('', 'not_configured')),
        'not_configured',
      );
    }
    const token = await this.sessionToken();
    if (!token) {
      throw new WorkspacesException(
        workspacesErrorMessage(new WorkspacesException('', 'unauthorized')),
        'unauthorized',
        401,
      );
    }
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${config.url}/functions/v1/${functionName}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          apikey: config.anonKey,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new WorkspacesException(
        workspacesErrorMessage(new WorkspacesException('', 'offline')),
        'offline',
      );
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = asRecord(await response.json());
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const code = workspaceErrorCode(response.status, asString(parsed?.error));
      throw new WorkspacesException(
        workspacesErrorMessage(new WorkspacesException('', code)),
        code,
        response.status,
      );
    }
    if (!parsed) throw invalidResponse();
    return parsed;
  }

  private parseWorkspaceOrThrow(raw: unknown): WorkspaceSummary {
    const workspace = parseWorkspaceSummary(raw);
    if (!workspace) throw invalidResponse();
    return workspace;
  }

  private parseMemberOrThrow(raw: unknown): WorkspaceMember {
    const member = parseMember(raw);
    if (!member) throw invalidResponse();
    return member;
  }

  private parseInvitationOrThrow(raw: unknown): WorkspaceInvitation {
    const invitation = parseInvitation(raw);
    if (!invitation) throw invalidResponse();
    return invitation;
  }

  async createWorkspace(name: string): Promise<WorkspaceSummary> {
    const data = await this.invoke('workspace-create', { name });
    return this.parseWorkspaceOrThrow(data.workspace);
  }

  async listWorkspaces(): Promise<WorkspaceSummary[]> {
    const data = await this.invoke('workspace-list', {});
    const rows = Array.isArray(data.workspaces) ? data.workspaces : [];
    return rows
      .map(parseWorkspaceSummary)
      .filter((row): row is WorkspaceSummary => row !== null);
  }

  private parseDetail(data: Record<string, unknown>): WorkspaceDetail {
    const workspace = this.parseWorkspaceOrThrow(data.workspace);
    const members = (Array.isArray(data.members) ? data.members : [])
      .map(parseMember)
      .filter((row): row is WorkspaceMember => row !== null);
    const invitations = (Array.isArray(data.invitations) ? data.invitations : [])
      .map(parseInvitation)
      .filter((row): row is WorkspaceInvitation => row !== null);
    return { workspace, members, invitations };
  }

  async getWorkspace(workspaceId: string): Promise<WorkspaceDetail> {
    const data = await this.invoke('workspace-detail', { workspaceId });
    return this.parseDetail(data);
  }

  async listMembers(workspaceId: string): Promise<WorkspaceDetail> {
    const data = await this.invoke('workspace-members-list', { workspaceId });
    return this.parseDetail(data);
  }

  async createInvitation(request: {
    workspaceId: string;
    role: InvitableRole;
    email?: string;
    expiresInHours?: number;
  }): Promise<CreatedInvitation> {
    const payload: Record<string, unknown> = {
      workspaceId: request.workspaceId,
      role: request.role,
    };
    if (request.email && request.email.trim()) payload.email = request.email.trim();
    if (request.expiresInHours !== undefined) {
      payload.expiresInHours = request.expiresInHours;
    }
    const data = await this.invoke('workspace-invite-create', payload);
    const invitation = this.parseInvitationOrThrow(data.invitation);
    const token = asString(data.token);
    if (!token) throw invalidResponse();
    const joinPath = asString(data.joinPath) || buildJoinPath(token);
    return {
      invitation,
      token,
      joinPath,
      joinUrl: buildJoinUrl(token),
    };
  }

  async listInvitations(workspaceId: string): Promise<WorkspaceInvitation[]> {
    const data = await this.invoke('workspace-invite-list', { workspaceId });
    return (Array.isArray(data.invitations) ? data.invitations : [])
      .map(parseInvitation)
      .filter((row): row is WorkspaceInvitation => row !== null);
  }

  async revokeInvitation(
    workspaceId: string,
    invitationId: string,
  ): Promise<WorkspaceInvitation> {
    const data = await this.invoke('workspace-invite-revoke', {
      workspaceId,
      invitationId,
    });
    return this.parseInvitationOrThrow(data.invitation);
  }

  async acceptInvitation(token: string): Promise<AcceptInvitationResult> {
    const data = await this.invoke('workspace-invite-accept', { token });
    const workspace = asRecord(data.workspace);
    const role = asRole(data.role);
    const id = asString(workspace?.id);
    const name = asString(workspace?.name);
    if (!workspace || !id || !name || !role) throw invalidResponse();
    return {
      workspace: { id, name, kind: asKind(workspace.kind) },
      role,
      alreadyMember: data.alreadyMember === true,
    };
  }

  async updateMemberRole(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    const data = await this.invoke('workspace-member-role', {
      workspaceId,
      userId,
      role,
    });
    return this.parseMemberOrThrow(data.member);
  }

  async removeMember(workspaceId: string, userId: string): Promise<void> {
    await this.invoke('workspace-member-remove', { workspaceId, userId });
  }

  async renameWorkspace(workspaceId: string, name: string): Promise<WorkspaceSummary> {
    const data = await this.invoke('workspace-update', { workspaceId, name });
    return this.parseWorkspaceOrThrow(data.workspace);
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    await this.invoke('workspace-delete', { workspaceId });
  }

  async updateDisplayName(displayName: string): Promise<string> {
    const data = await this.invoke('profile-update', { displayName });
    const name = asString(data.displayName);
    if (!name) throw invalidResponse();
    return name;
  }
}

let workspacesGateway: WorkspacesGateway | null = null;

export function getWorkspacesGateway(): WorkspacesGateway {
  if (!workspacesGateway) workspacesGateway = new SupabaseWorkspacesGateway();
  return workspacesGateway;
}

/** Test seam for the shared-workspace transport. */
export function setWorkspacesGatewayForTests(gateway: WorkspacesGateway | null): void {
  workspacesGateway = gateway;
}

export function resetWorkspacesGatewayForTests(): void {
  workspacesGateway = null;
}
