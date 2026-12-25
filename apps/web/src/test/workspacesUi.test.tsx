// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../state/store';
import { WorkspacesPage } from '../pages/WorkspacesPage';
import { WorkspaceDetailPage } from '../pages/WorkspaceDetailPage';
import { JoinWorkspacePage } from '../pages/JoinWorkspacePage';
import {
  resetWorkspacesGatewayForTests,
  setWorkspacesGatewayForTests,
  WorkspacesException,
  type AcceptInvitationResult,
  type CreatedInvitation,
  type InvitableRole,
  type WorkspaceDetail,
  type WorkspaceInvitation,
  type WorkspaceMember,
  type WorkspaceRole,
  type WorkspaceSummary,
  type WorkspacesGateway,
} from '../lib/workspaces';
import type { EntitlementSummary } from '../lib/sync/entitlement';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const NOW = Date.parse('2026-12-26T12:00:00.000Z');
const WS_TEAM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WS_PERSONAL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const CAROL = '33333333-3333-4333-8333-333333333333';
const INVITE_TOKEN = 'A'.repeat(43);

const SYNC_ENTITLEMENT: EntitlementSummary = {
  hosted: true,
  tier: 'sync',
  status: 'active',
  syncEnabled: true,
  askEnabled: false,
  currentPeriodEnd: NOW + 20 * 86_400_000,
  graceUntil: null,
  canceledAt: null,
  hasBillingAccount: true,
  hasSubscription: true,
  updatedAt: NOW,
};

const FREE_ENTITLEMENT: EntitlementSummary = {
  ...SYNC_ENTITLEMENT,
  tier: 'free',
  syncEnabled: false,
  hasBillingAccount: false,
  hasSubscription: false,
};

function cloneSummary(summary: WorkspaceSummary): WorkspaceSummary {
  return { ...summary };
}

function cloneMember(member: WorkspaceMember): WorkspaceMember {
  return { ...member };
}

function cloneInvitation(invitation: WorkspaceInvitation): WorkspaceInvitation {
  return { ...invitation };
}

function cloneDetail(detail: WorkspaceDetail): WorkspaceDetail {
  return {
    workspace: cloneSummary(detail.workspace),
    members: detail.members.map(cloneMember),
    invitations: detail.invitations.map(cloneInvitation),
  };
}

function personalSummary(): WorkspaceSummary {
  return {
    id: WS_PERSONAL,
    name: 'Personal workspace',
    kind: 'personal',
    ownerId: ALICE,
    role: 'owner',
    isOwner: true,
    hostActive: true,
    memberCount: 1,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function teamSummary(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    id: WS_TEAM,
    name: 'Team Notes',
    kind: 'shared',
    ownerId: ALICE,
    role: 'owner',
    isOwner: true,
    hostActive: true,
    memberCount: 3,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function ownerDetail(): WorkspaceDetail {
  return {
    workspace: teamSummary(),
    members: [
      {
        userId: ALICE,
        displayName: 'Alice Host',
        role: 'owner',
        isYou: true,
        joinedAt: NOW,
      },
      {
        userId: BOB,
        displayName: 'Bob Builder',
        role: 'editor',
        isYou: false,
        joinedAt: NOW,
      },
      {
        userId: CAROL,
        displayName: 'Carol Member',
        role: 'viewer',
        isYou: false,
        joinedAt: NOW,
      },
    ],
    invitations: [],
  };
}

function memberDetail(): WorkspaceDetail {
  return {
    workspace: teamSummary({ role: 'editor', isOwner: false }),
    members: [
      {
        userId: ALICE,
        displayName: 'Alice Host',
        role: 'owner',
        isYou: false,
        joinedAt: NOW,
      },
      {
        userId: BOB,
        displayName: 'Bob Builder',
        role: 'editor',
        isYou: true,
        joinedAt: NOW,
      },
    ],
    invitations: [],
  };
}

class UiFakeGateway implements WorkspacesGateway {
  workspaces: WorkspaceSummary[];
  detail: WorkspaceDetail;
  calls: Array<{ method: string; args: unknown[] }> = [];
  listError: unknown = null;
  createError: unknown = null;
  detailError: unknown = null;
  createInvitationError: unknown = null;
  revokeError: unknown = null;
  roleError: unknown = null;
  removeError: unknown = null;
  renameError: unknown = null;
  deleteError: unknown = null;
  acceptError: unknown = null;
  acceptResult: AcceptInvitationResult = {
    workspace: { id: WS_TEAM, name: 'Team Notes', kind: 'shared' },
    role: 'editor',
    alreadyMember: false,
  };
  displayNameResult = 'Bob Builder';
  displayNameError: unknown = null;

  constructor(
    options: {
      workspaces?: WorkspaceSummary[];
      detail?: WorkspaceDetail;
    } = {},
  ) {
    this.workspaces = (options.workspaces ?? [personalSummary(), teamSummary()]).map(
      cloneSummary,
    );
    this.detail = cloneDetail(options.detail ?? ownerDetail());
  }

  private record(method: string, ...args: unknown[]) {
    this.calls.push({ method, args });
  }

  async createWorkspace(name: string): Promise<WorkspaceSummary> {
    this.record('createWorkspace', name);
    if (this.createError) throw this.createError;
    const created = teamSummary({ id: '99999999-9999-4999-8999-999999999999', name });
    this.workspaces = [...this.workspaces, created];
    return cloneSummary(created);
  }

  async listWorkspaces(): Promise<WorkspaceSummary[]> {
    this.record('listWorkspaces');
    if (this.listError) throw this.listError;
    return this.workspaces.map(cloneSummary);
  }

  async getWorkspace(workspaceId: string): Promise<WorkspaceDetail> {
    this.record('getWorkspace', workspaceId);
    if (this.detailError) throw this.detailError;
    return cloneDetail(this.detail);
  }

  async listMembers(workspaceId: string): Promise<WorkspaceDetail> {
    this.record('listMembers', workspaceId);
    if (this.detailError) throw this.detailError;
    return cloneDetail(this.detail);
  }

  async createInvitation(request: {
    workspaceId: string;
    role: InvitableRole;
    email?: string;
    expiresInHours?: number;
  }): Promise<CreatedInvitation> {
    this.record('createInvitation', request);
    if (this.createInvitationError) throw this.createInvitationError;
    const invitation: WorkspaceInvitation = {
      id: '10000000-0000-4000-8000-000000000001',
      role: request.role,
      email: request.email ?? null,
      createdAt: NOW,
      expiresAt: NOW + (request.expiresInHours ?? 168) * 3_600_000,
      revokedAt: null,
      acceptedAt: null,
      status: 'pending',
    };
    this.detail.invitations = [invitation, ...this.detail.invitations];
    return {
      invitation: cloneInvitation(invitation),
      token: INVITE_TOKEN,
      joinPath: `/join/${INVITE_TOKEN}`,
      joinUrl: `http://localhost/join/${INVITE_TOKEN}`,
    };
  }

  async listInvitations(workspaceId: string): Promise<WorkspaceInvitation[]> {
    this.record('listInvitations', workspaceId);
    return this.detail.invitations.map(cloneInvitation);
  }

  async revokeInvitation(
    workspaceId: string,
    invitationId: string,
  ): Promise<WorkspaceInvitation> {
    this.record('revokeInvitation', workspaceId, invitationId);
    if (this.revokeError) throw this.revokeError;
    const invitation = this.detail.invitations.find((item) => item.id === invitationId);
    if (!invitation) throw new WorkspacesException('', 'invite_invalid', 400);
    invitation.status = 'revoked';
    invitation.revokedAt = NOW;
    return cloneInvitation(invitation);
  }

  async acceptInvitation(token: string): Promise<AcceptInvitationResult> {
    this.record('acceptInvitation', token);
    if (this.acceptError) throw this.acceptError;
    return { ...this.acceptResult, workspace: { ...this.acceptResult.workspace } };
  }

  async updateMemberRole(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    this.record('updateMemberRole', workspaceId, userId, role);
    if (this.roleError) throw this.roleError;
    const member = this.detail.members.find((item) => item.userId === userId);
    if (!member) throw new WorkspacesException('', 'member_not_found', 404);
    member.role = role;
    return cloneMember(member);
  }

  async removeMember(workspaceId: string, userId: string): Promise<void> {
    this.record('removeMember', workspaceId, userId);
    if (this.removeError) throw this.removeError;
    this.detail.members = this.detail.members.filter((item) => item.userId !== userId);
  }

  async renameWorkspace(workspaceId: string, name: string): Promise<WorkspaceSummary> {
    this.record('renameWorkspace', workspaceId, name);
    if (this.renameError) throw this.renameError;
    this.detail.workspace = { ...this.detail.workspace, name };
    return cloneSummary(this.detail.workspace);
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    this.record('deleteWorkspace', workspaceId);
    if (this.deleteError) throw this.deleteError;
    this.workspaces = this.workspaces.filter((item) => item.id !== workspaceId);
  }

  async updateDisplayName(displayName: string): Promise<string> {
    this.record('updateDisplayName', displayName);
    if (this.displayNameError) throw this.displayNameError;
    return this.displayNameResult || displayName;
  }
}

type SyncMode = 'available' | 'unconfigured' | 'signed-out' | 'upgrade' | 'self-host';

const initial = useAppStore.getState();

function syncUiFor(mode: SyncMode) {
  const base = initial.syncUi;
  if (mode === 'unconfigured') {
    return {
      ...base,
      configured: false,
      hostedCloud: false,
      signedIn: false,
      entitlement: null,
    };
  }
  if (mode === 'signed-out') {
    return {
      ...base,
      configured: true,
      hostedCloud: true,
      signedIn: false,
      email: null,
      entitlement: null,
    };
  }
  if (mode === 'upgrade') {
    return {
      ...base,
      configured: true,
      hostedCloud: true,
      signedIn: true,
      email: 'free@example.com',
      entitlement: FREE_ENTITLEMENT,
    };
  }
  if (mode === 'self-host') {
    return {
      ...base,
      configured: true,
      hostedCloud: false,
      signedIn: true,
      email: 'self@example.com',
      entitlement: null,
    };
  }
  return {
    ...base,
    configured: true,
    hostedCloud: true,
    signedIn: true,
    email: 'alice@example.com',
    entitlement: SYNC_ENTITLEMENT,
  };
}

describe('shared workspaces UI', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let clipboardCalls: string[] = [];
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  function setupStore(mode: SyncMode = 'available') {
    useAppStore.setState({
      ...initial,
      ready: true,
      syncUi: syncUiFor(mode),
    });
  }

  function renderAt(path: string, mode: SyncMode = 'available') {
    setupStore(mode);
    if (root) {
      const previous = root;
      root = null;
      act(() => previous.unmount());
      container?.remove();
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/workspaces', element: createElement(WorkspacesPage) }),
            createElement(Route, {
              path: '/workspaces/:workspaceId',
              element: createElement(WorkspaceDetailPage),
            }),
            createElement(Route, {
              path: '/join/:token',
              element: createElement(JoinWorkspacePage),
            }),
            createElement(Route, {
              path: '/workspaces-list-stub',
              element: createElement('div', null, 'Workspaces list stub'),
            }),
          ),
        ),
      );
    });
  }

  function text(): string {
    return container.textContent ?? '';
  }

  function buttonByText(pattern: RegExp | string, scope: ParentNode = container): HTMLButtonElement {
    const buttons = [...scope.querySelectorAll<HTMLButtonElement>('button')];
    const button = buttons.find((candidate) => {
      const copy = `${candidate.textContent ?? ''} ${candidate.getAttribute('aria-label') ?? ''}`;
      return typeof pattern === 'string' ? copy.includes(pattern) : pattern.test(copy);
    });
    if (!button) throw new Error(`Button not found: ${String(pattern)}`);
    return button;
  }

  function inputByLabel(label: RegExp | string): HTMLInputElement {
    const labels = [...container.querySelectorAll<HTMLLabelElement>('label')];
    const match = labels.find((candidate) => {
      const copy = candidate.textContent ?? '';
      return typeof label === 'string' ? copy.includes(label) : label.test(copy);
    });
    const input = match?.querySelector<HTMLInputElement>('input');
    if (!input) throw new Error(`Input not found: ${String(label)}`);
    return input;
  }

  function click(element: HTMLElement) {
    act(() => {
      element.click();
    });
  }

  async function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function setSelectValue(select: HTMLSelectElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      'value',
    )?.set;
    await act(async () => {
      setter?.call(select, value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
    await vi.waitFor(
      () => {
        if (!predicate()) throw new Error('waiting for UI state');
      },
      { timeout: timeoutMs, interval: 5 },
    );
  }

  beforeEach(() => {
    useAppStore.setState(initial, true);
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new Event('close'));
      },
    });
    clipboardCalls = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (value: string) => {
          clipboardCalls.push(value);
        }),
      },
    });
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState(initial, true);
    resetWorkspacesGatewayForTests();
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as unknown as Record<string, unknown>).clipboard;
  });

  afterAll(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: originalShowModal,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: originalClose,
    });
  });

  it('gates unconfigured, signed-out, and unentitled hosted accounts, and allows self-host parity', async () => {
    const gateway = new UiFakeGateway();
    setWorkspacesGatewayForTests(gateway);

    renderAt('/workspaces', 'unconfigured');
    await waitFor(() => text().includes('Shared workspaces need a backend'));
    expect(text()).toContain('Your local library stays free');
    expect(text()).not.toContain('Create shared workspace');
    expect(gateway.calls.some((call) => call.method === 'listWorkspaces')).toBe(false);

    renderAt('/workspaces', 'signed-out');
    await waitFor(() => text().includes('Sign in to share workspaces'));
    const signIn = container.querySelector<HTMLAnchorElement>(
      'a[href="/settings?section=sync"]',
    );
    expect(signIn?.textContent).toContain('Sign in to collaborate');
    expect(text()).toContain('Free accounts can join');
    expect(text()).not.toContain('Create shared workspace');

    renderAt('/workspaces', 'upgrade');
    await waitFor(() => text().includes('Cloud subscription needed'));
    const upgrade = container.querySelector<HTMLAnchorElement>(
      'a[href="/settings?section=account"]',
    );
    expect(upgrade?.textContent).toContain('See plans in Account & Billing');
    // Free invited members still see shared workspaces they belong to, but
    // they cannot create or host one.
    await waitFor(() => text().includes('Team Notes'));
    expect(text()).not.toContain('Create shared workspace');
    expect(container.querySelector(`a[href="/workspaces/${WS_TEAM}"]`)).toBeTruthy();
    expect(
      gateway.calls.filter((call) => call.method === 'listWorkspaces').length,
    ).toBe(1);

    renderAt('/workspaces', 'self-host');
    await waitFor(() => text().includes('Create shared workspace'));
    await waitFor(() => text().includes('Team Notes'));
    expect(text()).toContain('Personal workspace');
    expect(
      gateway.calls.filter((call) => call.method === 'listWorkspaces').length,
    ).toBe(2);
  });

  it('creates and lists personal + shared workspaces with role badges and updates display name', async () => {
    const gateway = new UiFakeGateway();
    setWorkspacesGatewayForTests(gateway);
    renderAt('/workspaces', 'available');

    await waitFor(() => text().includes('Team Notes'));
    expect(text()).toContain('Only people you invite can open a shared workspace');
    expect(text()).toContain('Personal');
    expect(text()).toContain('Local and private');
    expect(text()).toContain('Owner');
    expect(text()).toContain('3 members');
    const openLink = container.querySelector<HTMLAnchorElement>(
      `a[href="/workspaces/${WS_TEAM}"]`,
    );
    expect(openLink?.getAttribute('aria-label')).toBe('Open Team Notes');

    const nameInput = inputByLabel('Workspace name');
    await setInputValue(nameInput, '  Research Group  ');
    const form = nameInput.closest('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitFor(() => text().includes('Created “Research Group”'));
    expect(gateway.calls.find((call) => call.method === 'createWorkspace')?.args).toEqual([
      'Research Group',
    ]);
    expect(text()).toContain('Research Group');

    // Create error path.
    gateway.createError = new WorkspacesException('', 'workspace_cap_reached', 409);
    await setInputValue(inputByLabel('Workspace name'), 'Eleventh');
    await act(async () => {
      inputByLabel('Workspace name')
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitFor(() => text().includes('up to 10 shared workspaces'));

    // Display name editor.
    gateway.createError = null;
    const displayInput = inputByLabel('Display name');
    await setInputValue(displayInput, 'Ada Lovelace');
    await act(async () => {
      displayInput
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitFor(() => text().includes('Display name saved'));
    expect(gateway.calls.find((call) => call.method === 'updateDisplayName')?.args).toEqual([
      'Ada Lovelace',
    ]);
  });

  it('shows a host-inactive warning for paused shared workspaces in the list', async () => {
    const gateway = new UiFakeGateway({
      workspaces: [personalSummary(), teamSummary({ hostActive: false })],
    });
    setWorkspacesGatewayForTests(gateway);
    renderAt('/workspaces', 'available');
    await waitFor(() => text().includes('Host subscription paused'));
    expect(text()).toContain('Local libraries stay intact');
    expect(text()).toContain('Open');
  });

  it('creates an invite link shown once, copies it, and revokes pending invites (owner view)', async () => {
    const gateway = new UiFakeGateway();
    setWorkspacesGatewayForTests(gateway);
    renderAt(`/workspaces/${WS_TEAM}`, 'available');

    await waitFor(() => text().includes('Members (3)'));
    expect(text()).toContain('Your role: Owner');
    expect(text()).toContain('Bob Builder');
    expect(text()).toContain('Carol Member');

    const roleSelect = container.querySelector<HTMLSelectElement>('#workspace-invite-role')!;
    await setSelectValue(roleSelect, 'commenter');
    const emailInput = container.querySelector<HTMLInputElement>('#workspace-invite-email')!;
    await setInputValue(emailInput, 'guest@example.com');
    const expirySelect = container.querySelector<HTMLSelectElement>(
      '#workspace-invite-expiry',
    )!;
    await setSelectValue(expirySelect, '24');
    const inviteForm = roleSelect.closest('form')!;
    await act(async () => {
      inviteForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitFor(() => text().includes('This link is shown once'));
    expect(
      gateway.calls.find((call) => call.method === 'createInvitation')?.args[0],
    ).toEqual({
      workspaceId: WS_TEAM,
      role: 'commenter',
      email: 'guest@example.com',
      expiresInHours: 24,
    });
    const linkInput = container.querySelector<HTMLInputElement>(
      '#workspace-created-invite-link',
    );
    expect(linkInput?.value).toBe(`http://localhost/join/${INVITE_TOKEN}`);
    expect(linkInput?.readOnly).toBe(true);
    const copyButton = buttonByText(/Copy invite link/);
    click(copyButton);
    await waitFor(() => text().includes('Copied.'));
    expect(clipboardCalls).toEqual([`http://localhost/join/${INVITE_TOKEN}`]);

    // Pending invitations list shows safe metadata + revoke action.
    expect(text()).toContain('Pending invitations');
    expect(text()).toContain('guest@example.com');
    expect(text()).toContain('Pending');
    const revoke = buttonByText(/Revoke invite for guest@example.com/);
    click(revoke);
    await waitFor(() => text().includes('Invite link revoked'));
    expect(gateway.calls.find((call) => call.method === 'revokeInvitation')?.args).toEqual([
      WS_TEAM,
      '10000000-0000-4000-8000-000000000001',
    ]);
    await waitFor(() => text().includes('Revoked'));
    expect(container.querySelector('button[aria-label^="Revoke invite"]')).toBeNull();
  });

  it('changes roles, removes members, and surfaces last-owner errors inline', async () => {
    const gateway = new UiFakeGateway();
    setWorkspacesGatewayForTests(gateway);
    renderAt(`/workspaces/${WS_TEAM}`, 'available');
    await waitFor(() => text().includes('Members (3)'));

    const bobSelect = container.querySelector<HTMLSelectElement>(
      `select[aria-label="Role for Bob Builder"]`,
    )!;
    await setSelectValue(bobSelect, 'owner');
    await waitFor(() => text().includes('Bob Builder is now owner'));
    expect(gateway.calls.find((call) => call.method === 'updateMemberRole')?.args).toEqual([
      WS_TEAM,
      BOB,
      'owner',
    ]);

    // Remove a member.
    click(buttonByText(/Remove Carol Member/));
    await waitFor(() => text().includes('Removed Carol Member'));
    expect(gateway.calls.find((call) => call.method === 'removeMember')?.args).toEqual([
      WS_TEAM,
      CAROL,
    ]);

    // Last-owner protection error is displayed inline.
    gateway.roleError = new WorkspacesException('', 'last_owner', 409);
    const aliceSelect = container.querySelector<HTMLSelectElement>(
      `select[aria-label="Role for Alice Host"]`,
    )!;
    await setSelectValue(aliceSelect, 'editor');
    await waitFor(() => text().includes('needs at least one owner'));
    gateway.roleError = null;
  });

  it('shows a read-only member view for non-owners with self-leave', async () => {
    const gateway = new UiFakeGateway({ detail: memberDetail() });
    setWorkspacesGatewayForTests(gateway);
    renderAt(`/workspaces/${WS_TEAM}`, 'available');
    await waitFor(() => text().includes('Your role: Editor'));
    expect(text()).toContain('Alice Host');
    expect(text()).toContain('Bob Builder');
    expect(text()).toContain('You');
    expect(text()).toContain('Only workspace owners can change roles');
    expect(container.querySelector('select[aria-label^="Role for"]')).toBeNull();
    expect(container.querySelector('button[aria-label^="Remove"]')).toBeNull();
    expect(container.querySelector('#workspace-invite-role')).toBeNull();
    expect(container.querySelector('#workspace-rename-input')).toBeNull();
    expect(text()).not.toContain('Delete shared workspace');

    const leave = buttonByText('Leave workspace');
    click(leave);
    await waitFor(() => text().includes('Shared with you'));
    expect(gateway.calls.find((call) => call.method === 'removeMember')?.args).toEqual([
      WS_TEAM,
      BOB,
    ]);
  });

  it('confirms deletion in an accessible dialog and reports publication blockers', async () => {
    const gateway = new UiFakeGateway();
    setWorkspacesGatewayForTests(gateway);
    renderAt(`/workspaces/${WS_TEAM}`, 'available');
    await waitFor(() => text().includes('Delete shared workspace'));

    click(buttonByText('Delete shared workspace'));
    await waitFor(() => text().includes('Delete “Team Notes” for everyone?'));
    expect(text()).toContain('revokes every pending invite link');
    expect(text()).toContain('each member’s local library stays');
    const dialog = container.querySelector<HTMLDialogElement>('dialog.modal');
    expect(dialog?.open).toBe(true);
    expect(document.activeElement?.textContent).toContain('Delete workspace');

    click(buttonByText('Cancel'));
    expect(text()).not.toContain('Delete “Team Notes” for everyone?');

    gateway.deleteError = new WorkspacesException('', 'publications_exist', 409);
    click(buttonByText('Delete shared workspace'));
    await waitFor(() => text().includes('Delete “Team Notes” for everyone?'));
    click(buttonByText('Delete workspace'));
    await waitFor(() => text().includes('Unpublish'));
    expect(gateway.calls.some((call) => call.method === 'deleteWorkspace')).toBe(true);
    expect(container.querySelector('dialog.modal')?.hasAttribute('open')).toBe(false);

    gateway.deleteError = null;
    click(buttonByText('Delete shared workspace'));
    await waitFor(() => text().includes('Delete “Team Notes” for everyone?'));
    click(buttonByText('Delete workspace'));
    await waitFor(() => text().includes('No shared workspaces yet'));
    expect(gateway.calls.filter((call) => call.method === 'deleteWorkspace')).toHaveLength(2);
  });

  it('renames a workspace as owner and validates empty names', async () => {
    const gateway = new UiFakeGateway();
    setWorkspacesGatewayForTests(gateway);
    renderAt(`/workspaces/${WS_TEAM}`, 'available');
    await waitFor(() => text().includes('Members (3)'));
    const renameInput = container.querySelector<HTMLInputElement>('#workspace-rename-input')!;
    await setInputValue(renameInput, '  Renamed Team  ');
    await act(async () => {
      renameInput
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitFor(() => text().includes('Workspace renamed'));
    expect(gateway.calls.find((call) => call.method === 'renameWorkspace')?.args).toEqual([
      WS_TEAM,
      'Renamed Team',
    ]);
    await setInputValue(renameInput, '   ');
    const saveButton = buttonByText('Save name');
    expect(saveButton.disabled).toBe(true);
  });

  it('renders paused, non-member, and not-found workspace states without controls', async () => {
    const paused = new UiFakeGateway();
    paused.detailError = new WorkspacesException('', 'host_inactive', 403);
    setWorkspacesGatewayForTests(paused);
    renderAt(`/workspaces/${WS_TEAM}`, 'available');
    await waitFor(() => text().includes('Workspace paused'));
    expect(text()).toContain('Local libraries stay intact');
    expect(container.querySelector('#workspace-invite-role')).toBeNull();
    expect(text()).not.toContain('Delete shared workspace');

    const notMember = new UiFakeGateway();
    notMember.detailError = new WorkspacesException('', 'not_member', 403);
    setWorkspacesGatewayForTests(notMember);
    renderAt(`/workspaces/${WS_TEAM}`, 'available');
    await waitFor(() => text().includes('You don’t have access'));
    expect(text()).toContain('not a member');

    const missing = new UiFakeGateway();
    missing.detailError = new WorkspacesException('', 'not_found', 404);
    setWorkspacesGatewayForTests(missing);
    renderAt(`/workspaces/${WS_TEAM}`, 'available');
    await waitFor(() => text().includes('Workspace not found'));
    expect(text()).toContain('Back to workspaces');
  });

  it('shows signed-out join guidance, then accepts a free-account invite and maps errors', async () => {
    const gateway = new UiFakeGateway();
    gateway.acceptResult = {
      workspace: { id: WS_TEAM, name: 'Team Notes', kind: 'shared' },
      role: 'viewer',
      alreadyMember: false,
    };
    setWorkspacesGatewayForTests(gateway);

    renderAt(`/join/${INVITE_TOKEN}`, 'signed-out');
    await waitFor(() => text().includes('Join a shared workspace'));
    expect(text()).toContain('free Goosh account');
    expect(text()).toContain('reopen this invite link');
    expect(container.querySelector('a[href="/settings?section=sync"]')?.textContent).toContain(
      'Sign in to join',
    );
    expect(gateway.calls.some((call) => call.method === 'acceptInvitation')).toBe(false);
    expect(text()).not.toContain(INVITE_TOKEN);

    renderAt(`/join/${INVITE_TOKEN}`, 'available');
    await waitFor(() => text().includes('You joined Team Notes'));
    expect(text()).toContain('added as Viewer');
    expect(gateway.calls.at(-1)).toEqual({
      method: 'acceptInvitation',
      args: [INVITE_TOKEN],
    });
    const open = container.querySelector<HTMLAnchorElement>(
      `a[href="/workspaces/${WS_TEAM}"]`,
    );
    expect(open?.textContent).toBe('Open workspace');
    expect(text()).not.toContain(INVITE_TOKEN);

    gateway.acceptError = new WorkspacesException('', 'email_mismatch', 403);
    renderAt(`/join/${INVITE_TOKEN}`, 'available');
    await waitFor(() => text().includes('Couldn’t join this workspace'));
    expect(text()).toContain('different email address');
    expect(text()).not.toContain('Team Notes');
    const attemptsBefore = gateway.calls.filter(
      (call) => call.method === 'acceptInvitation',
    ).length;
    gateway.acceptError = null;
    gateway.acceptResult = {
      workspace: { id: WS_TEAM, name: 'Team Notes', kind: 'shared' },
      role: 'editor',
      alreadyMember: true,
    };
    click(buttonByText('Try again'));
    await waitFor(() => text().includes('already in Team Notes'));
    expect(text()).toContain('existing role is Editor');
    expect(
      gateway.calls.filter((call) => call.method === 'acceptInvitation').length,
    ).toBe(attemptsBefore + 1);

    gateway.acceptError = new WorkspacesException('', 'host_inactive', 403);
    renderAt(`/join/${INVITE_TOKEN}`, 'available');
    await waitFor(() => text().includes('host’s cloud subscription isn’t active'));
    expect(text()).toContain('No workspace data was added');
  });
});
