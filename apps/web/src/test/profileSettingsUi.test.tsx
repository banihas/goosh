// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../state/store';
import { ProfileSettings } from '../components/ProfileSettings';
import { SyncSettings } from '../components/SyncSettings';
import { SettingsPage } from '../pages/SettingsPage';
import type { SyncUiState } from '../state/store';
import type { EntitlementSummary } from '../lib/sync/entitlement';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const NOW = Date.parse('2026-12-28T12:00:00.000Z');
const initial = useAppStore.getState();

const INVITED_ENTITLEMENT: EntitlementSummary = {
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
  updatedAt: NOW,
};

const INVITE_REQUIRED_ENTITLEMENT: EntitlementSummary = {
  ...INVITED_ENTITLEMENT,
  syncEnabled: false,
  inviteRequired: true,
  syncAccess: 'invite_required',
};

const ADMIN_ENTITLEMENT: EntitlementSummary = {
  ...INVITED_ENTITLEMENT,
  isAdmin: true,
};

function baseSync(overrides: Partial<SyncUiState> = {}): SyncUiState {
  return {
    ...initial.syncUi,
    configured: true,
    hostedCloud: false,
    signedIn: true,
    loading: false,
    entitlementLoading: false,
    offline: false,
    email: 'reader@example.com',
    displayName: 'Ada Reader',
    entitlement: INVITED_ENTITLEMENT,
    ...overrides,
  };
}

describe('Profile settings UI', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;

  function render(
    component: typeof ProfileSettings | typeof SyncSettings,
    syncOverrides: Partial<SyncUiState> = {},
    actions: Record<string, unknown> = {},
  ) {
    if (root) {
      const previous = root;
      root = null;
      act(() => previous.unmount());
      container?.remove();
    }
    useAppStore.setState({
      ...initial,
      syncUi: baseSync(syncOverrides),
      refreshSyncProfile: vi.fn(async () => undefined),
      refreshSyncAdminInvites: vi.fn(async () => undefined),
      ...actions,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          null,
          createElement(component),
        ),
      );
    });
    return container;
  }

  function text(): string {
    return container.textContent ?? '';
  }

  function buttonByText(pattern: RegExp | string): HTMLButtonElement {
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
    const button = buttons.find((candidate) => {
      const copy = `${candidate.textContent ?? ''} ${candidate.getAttribute('aria-label') ?? ''}`;
      return typeof pattern === 'string' ? copy.includes(pattern) : pattern.test(copy);
    });
    if (!button) throw new Error(`Button not found: ${String(pattern)}`);
    return button;
  }

  function inputByName(name: string): HTMLInputElement {
    const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    if (!input) throw new Error(`Input not found: ${name}`);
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

  async function submit(form: HTMLFormElement) {
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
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
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState(initial, true);
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: originalShowModal,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: originalClose,
    });
  });

  it('is reachable from the Settings sections for self-hosted builds', () => {
    useAppStore.setState({
      ...initial,
      syncUi: baseSync({ configured: false, signedIn: false, entitlement: null }),
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/settings?section=profile'] },
          createElement(SettingsPage),
        ),
      );
    });
    expect(
      [...container.querySelectorAll('.settings-tab')].map((tab) => tab.textContent),
    ).toContain('Profile');
    expect(text()).toContain('Cloud accounts aren’t configured in this build');
  });

  it('is visible when sync is not configured and when signed out', () => {
    render(ProfileSettings, { configured: false, signedIn: false, entitlement: null });
    expect(text()).toContain('Cloud accounts aren’t configured in this build');
    expect(text()).toContain('Profile');

    render(ProfileSettings, { signedIn: false, email: null, entitlement: null });
    expect(text()).toContain('Sign in to manage your Goosh account');
    expect(
      container.querySelector('a[href="/settings?section=sync"]'),
    ).toBeTruthy();
  });

  it('shows the signed-in identity and invite-required state without admin controls', () => {
    render(
      ProfileSettings,
      { entitlement: INVITE_REQUIRED_ENTITLEMENT, displayName: 'Ada Reader' },
      {},
    );
    expect(text()).toContain('reader@example.com');
    expect(text()).toContain('Ada Reader');
    expect(text()).toContain('Invite required');
    expect(text()).toContain('needs an invite from a cloud-sync admin');
    expect(text()).not.toContain('Cloud sync invites');
  });

  it('shows the admin invite panel only for admins and wires add/revoke', async () => {
    const addSyncInvite = vi.fn(async () => true);
    const revokeSyncInvite = vi.fn(async () => true);
    render(
      ProfileSettings,
      {
        entitlement: ADMIN_ENTITLEMENT,
        syncAdminLoaded: true,
        syncAdminAdmins: ['nodeautomate@gmail.com'],
        syncAdminInvites: [
          { email: 'reader@example.com', createdAt: '2026-12-28T12:00:00.000Z' },
        ],
      },
      { addSyncInvite, revokeSyncInvite },
    );
    expect(text()).toContain('Cloud sync invites');
    expect(text()).toContain('nodeautomate@gmail.com · Admin');
    expect(text()).toContain('reader@example.com');

    const emailInput = inputByName('sync-invite-email');
    await setInputValue(emailInput, 'new@example.com');
    const form = emailInput.closest('form')!;
    await submit(form);
    expect(addSyncInvite).toHaveBeenCalledWith('new@example.com');

    click(buttonByText('Revoke invite for reader@example.com'));
    expect(revokeSyncInvite).toHaveBeenCalledWith('reader@example.com');
  });

  it('validates and saves display name, password, and email changes', async () => {
    const updateSyncDisplayName = vi.fn(async () => true);
    const updateSyncPassword = vi.fn(async () => true);
    const changeSyncEmail = vi.fn(async () => true);
    render(
      ProfileSettings,
      { entitlement: INVITED_ENTITLEMENT },
      { updateSyncDisplayName, updateSyncPassword, changeSyncEmail },
    );

    const nameInput = inputByName('profile-display-name');
    await setInputValue(nameInput, '  New Name ');
    await submit(nameInput.closest('form')!);
    expect(updateSyncDisplayName).toHaveBeenCalledWith('  New Name ');

    const passwordInput = inputByName('profile-password');
    const confirmInput = inputByName('profile-password-confirm');
    await setInputValue(passwordInput, 'longenough');
    await setInputValue(confirmInput, 'different');
    await submit(passwordInput.closest('form')!);
    expect(text()).toContain('Passwords don’t match.');
    expect(updateSyncPassword).not.toHaveBeenCalled();

    await setInputValue(confirmInput, 'longenough');
    await submit(passwordInput.closest('form')!);
    expect(updateSyncPassword).toHaveBeenCalledWith('longenough');

    const emailInput = inputByName('profile-new-email');
    await setInputValue(emailInput, 'new@example.com');
    await submit(emailInput.closest('form')!);
    expect(changeSyncEmail).toHaveBeenCalledWith('new@example.com');
  });

  it('renders the email confirmation code step when an email change is pending', async () => {
    const confirmSyncEmailChange = vi.fn(async () => true);
    const cancelSyncEmailChange = vi.fn();
    render(
      ProfileSettings,
      { entitlement: INVITED_ENTITLEMENT, pendingEmailChange: 'new@example.com' },
      { confirmSyncEmailChange, cancelSyncEmailChange },
    );
    expect(text()).toContain('Confirming change to');
    expect(text()).toContain('new@example.com');
    const codeInput = inputByName('email-change-code');
    await setInputValue(codeInput, '123456');
    await submit(codeInput.closest('form')!);
    expect(confirmSyncEmailChange).toHaveBeenCalledWith('123456');
    click(buttonByText('Cancel email change'));
    expect(cancelSyncEmailChange).toHaveBeenCalled();
  });

  it('confirms account deletion through the modal and calls deleteAccount', async () => {
    const deleteAccount = vi.fn(async () => undefined);
    render(
      ProfileSettings,
      { entitlement: INVITED_ENTITLEMENT },
      { deleteAccount },
    );
    click(buttonByText('Delete account…'));
    const dialog = container.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    expect(text()).toContain('Delete Goosh account?');
    await act(async () => {
      buttonByText('Delete account and cloud data').click();
      await Promise.resolve();
    });
    expect(deleteAccount).toHaveBeenCalledTimes(1);
  });
});

describe('Sync settings auth and access UI', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  function renderSync(
    syncOverrides: Partial<SyncUiState> = {},
    actions: Record<string, unknown> = {},
  ) {
    if (root) {
      const previous = root;
      root = null;
      act(() => previous.unmount());
      container?.remove();
    }
    useAppStore.setState({
      ...initial,
      syncUi: baseSync(syncOverrides),
      ...actions,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(MemoryRouter, null, createElement(SyncSettings)));
    });
    return container;
  }

  function inputByName(name: string): HTMLInputElement {
    const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    if (!input) throw new Error(`Input not found: ${name}`);
    return input;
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

  async function submit(form: HTMLFormElement) {
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
  }

  function clickButton(pattern: RegExp | string) {
    const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (candidate) =>
        pattern instanceof RegExp
          ? pattern.test(candidate.textContent ?? '')
          : (candidate.textContent ?? '').includes(pattern),
    );
    if (!button) throw new Error(`Button not found: ${String(pattern)}`);
    act(() => button.click());
  }

  beforeEach(() => {
    useAppStore.setState(initial, true);
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState(initial, true);
  });

  it('keeps email code as the default and adds password sign-in and reset', async () => {
    const signInWithSyncPassword = vi.fn(async () => undefined);
    const requestSyncPasswordReset = vi.fn(async (email: string) => {
      useAppStore.setState({
        syncUi: {
          ...useAppStore.getState().syncUi,
          passwordResetEmail: email,
          message: `We sent a password reset code to ${email}.`,
          error: null,
        },
      });
    });
    renderSync(
      { signedIn: false, email: null, entitlement: null },
      { signInWithSyncPassword, requestSyncPasswordReset },
    );
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
      'Email code',
    );
    expect(container.textContent).toContain('Send sign-in code');

    clickButton('Password');
    const emailInput = inputByName('sync-password-email');
    const passwordInput = inputByName('sync-password');
    await setInputValue(emailInput, 'reader@example.com');
    await setInputValue(passwordInput, 'secret-pass');
    await submit(passwordInput.closest('form')!);
    expect(signInWithSyncPassword).toHaveBeenCalledWith(
      'reader@example.com',
      'secret-pass',
    );

    clickButton('Forgot password?');
    const resetEmail = inputByName('reset-email');
    await setInputValue(resetEmail, 'reader@example.com');
    await submit(resetEmail.closest('form')!);
    expect(requestSyncPasswordReset).toHaveBeenCalledWith('reader@example.com');
    expect(container.textContent).toContain('Enter your recovery code');
    expect(container.textContent).toContain('reader@example.com');
  });

  it('shows active invited/admin and invite-required cloud sync states', () => {
    renderSync({ entitlement: INVITED_ENTITLEMENT });
    expect(container.textContent).toContain('Invited · Sync active');
    expect(container.textContent).toContain('Sync now');

    renderSync({ entitlement: INVITE_REQUIRED_ENTITLEMENT });
    expect(container.textContent).toContain('invite-only');
    expect(container.textContent).toContain('needs an invite from a cloud-sync admin');
    const syncButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => (button.textContent ?? '').includes('Sync now'),
    );
    expect(syncButton?.disabled).toBe(true);

    renderSync({ entitlement: ADMIN_ENTITLEMENT });
    expect(container.textContent).toContain('Admin · Sync active');
  });
});
