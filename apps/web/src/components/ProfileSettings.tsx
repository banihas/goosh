import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAppStore } from '../state/store';
import {
  syncAccessDescription,
  syncAccessLabel,
} from '../lib/sync/entitlement';
import {
  validatePassword,
  validatePasswordConfirmation,
} from '../lib/sync/validation';
import { PasswordResetForm } from './PasswordResetForm';
import { Modal } from './ui';

function formatDate(raw: string | null): string {
  if (!raw) return '';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function ProfileSettings() {
  const sync = useAppStore((s) => s.syncUi);
  const refreshSyncProfile = useAppStore((s) => s.refreshSyncProfile);
  const updateSyncDisplayName = useAppStore((s) => s.updateSyncDisplayName);
  const updateSyncPassword = useAppStore((s) => s.updateSyncPassword);
  const changeSyncEmail = useAppStore((s) => s.changeSyncEmail);
  const confirmSyncEmailChange = useAppStore((s) => s.confirmSyncEmailChange);
  const cancelSyncEmailChange = useAppStore((s) => s.cancelSyncEmailChange);
  const refreshSyncAdminInvites = useAppStore((s) => s.refreshSyncAdminInvites);
  const addSyncInvite = useAppStore((s) => s.addSyncInvite);
  const revokeSyncInvite = useAppStore((s) => s.revokeSyncInvite);
  const signOutSync = useAppStore((s) => s.signOutSync);
  const deleteAccount = useAppStore((s) => s.deleteAccount);
  const clearAccountMessages = useAppStore((s) => s.clearAccountMessages);

  const [displayNameInput, setDisplayNameInput] = useState(sync.displayName);
  const [emailInput, setEmailInput] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [passwordLocalError, setPasswordLocalError] = useState<string | null>(null);
  const [showResetForm, setShowResetForm] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);

  const isAdmin = sync.entitlement?.isAdmin === true;
  const deleting = sync.billingBusy === 'delete';
  const inviteBusy = sync.syncAdminLoading || sync.accountBusy === 'invites';

  useEffect(() => {
    clearAccountMessages();
    // Clear stale action messages when the Profile section mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setDisplayNameInput(sync.displayName);
  }, [sync.displayName]);

  useEffect(() => {
    if (!sync.configured || !sync.signedIn) return;
    void refreshSyncProfile();
    if (isAdmin) void refreshSyncAdminInvites();
  }, [
    sync.configured,
    sync.signedIn,
    sync.email,
    isAdmin,
    refreshSyncProfile,
    refreshSyncAdminInvites,
  ]);

  const submitDisplayName = (event: FormEvent) => {
    event.preventDefault();
    setPasswordLocalError(null);
    void updateSyncDisplayName(displayNameInput);
  };

  const submitEmail = (event: FormEvent) => {
    event.preventDefault();
    setPasswordLocalError(null);
    void changeSyncEmail(emailInput).then((ok) => {
      if (ok) setEmailInput('');
    });
  };

  const submitEmailCode = (event: FormEvent) => {
    event.preventDefault();
    void confirmSyncEmailChange(emailCode).then((ok) => {
      if (ok && !useAppStore.getState().syncUi.pendingEmailChange) {
        setEmailCode('');
      } else if (ok) {
        setEmailCode('');
      }
    });
  };

  const submitPassword = async (event: FormEvent) => {
    event.preventDefault();
    setPasswordLocalError(null);
    const passwordError = validatePassword(password);
    if (passwordError) {
      setPasswordLocalError(passwordError);
      return;
    }
    const confirmationError = validatePasswordConfirmation(
      password,
      passwordConfirmation,
    );
    if (confirmationError) {
      setPasswordLocalError(confirmationError);
      return;
    }
    const ok = await updateSyncPassword(password);
    if (ok) {
      setPassword('');
      setPasswordConfirmation('');
    }
  };

  const submitInvite = (event: FormEvent) => {
    event.preventDefault();
    void addSyncInvite(inviteEmail).then((ok) => {
      if (ok) setInviteEmail('');
    });
  };

  const confirmDelete = async () => {
    await deleteAccount();
    setDeleteOpen(false);
  };

  if (!sync.configured) {
    return (
      <div className="settings-grid profile-settings">
        <section className="settings-section" aria-labelledby="profile-unconfigured-title">
          <h2 id="profile-unconfigured-title">Profile</h2>
          <p>
            Cloud accounts aren’t configured in this build. Goosh runs fully on
            this device; add <code>VITE_SUPABASE_URL</code> and{' '}
            <code>VITE_SUPABASE_ANON_KEY</code> at build time to enable
            sign-in, cloud sync, and account management.
          </p>
        </section>
      </div>
    );
  }

  if (!sync.signedIn) {
    return (
      <div className="settings-grid profile-settings">
        <section className="settings-section" aria-labelledby="profile-signed-out-title">
          <h2 id="profile-signed-out-title">Profile</h2>
          <p>
            Sign in to manage your Goosh account: display name, email, password,
            cloud sync access, and account deletion. You can sign in with an
            email code or a password, or reset a forgotten password.
          </p>
          <p className="muted small">
            Local documents and reading data on this device stay available
            without an account.
          </p>
          <div className="settings-inline">
            <Link className="btn btn-primary btn-sm" to="/settings?section=sync">
              Go to sign in
            </Link>
          </div>
        </section>
      </div>
    );
  }

  const actionError = sync.accountError ?? passwordLocalError;
  const actionMessage = sync.accountMessage;
  const adminEmails = sync.syncAdminAdmins;
  const invites = sync.syncAdminInvites;

  return (
    <div className="settings-grid profile-settings">
      {actionError ? (
        <p className="sync-banner sync-error" role="alert">
          {actionError}
        </p>
      ) : null}
      {actionMessage ? (
        <p className="sync-banner sync-message" role="status" aria-live="polite">
          {actionMessage}
        </p>
      ) : null}

      <section className="settings-section" aria-labelledby="profile-identity-title">
        <h2 id="profile-identity-title">Profile</h2>
        <p>
          The account signed in on this device. Cloud sync keeps library and
          reading data — metadata, progress, highlights, notes, collections,
          preferences, and covers — in sync; original PDF/EPUB bytes stay on
          each device.
        </p>
        <div className="settings-row">
          <div className="settings-row-label">
            <strong>{sync.displayName || sync.email || 'Signed in'}</strong>
            <span>{sync.email}</span>
          </div>
          <span
            className="tag"
            data-sync-access={sync.entitlement?.syncAccess ?? 'checking'}
          >
            {syncAccessLabel(sync.entitlement)}
          </span>
        </div>
        <p className="muted small">
          {syncAccessDescription(sync.entitlement, sync.email)}
        </p>
        {sync.entitlement?.isAdmin ? (
          <p className="muted small">
            This account is a cloud-sync admin and can manage invite emails.
          </p>
        ) : null}
        <div className="settings-inline">
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            disabled={sync.syncing}
            onClick={() => void signOutSync()}
          >
            Sign out
          </button>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="profile-name-title">
        <h2 id="profile-name-title">Display name</h2>
        <p>
          Shown to collaborators in shared workspaces. 1–60 characters; HTML
          and control characters are stripped.
        </p>
        <form className="modal-form" onSubmit={submitDisplayName}>
          <label className="field-label">
            Display name
            <span className="field">
              <input
                type="text"
                name="profile-display-name"
                value={displayNameInput}
                maxLength={60}
                onChange={(event) => setDisplayNameInput(event.target.value)}
                placeholder="Your name"
                disabled={sync.profileLoading || sync.accountBusy !== null}
                required
              />
            </span>
          </label>
          <div className="settings-inline">
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={
                sync.accountBusy !== null ||
                sync.profileLoading ||
                displayNameInput.trim().length === 0
              }
            >
              {sync.accountBusy === 'displayName'
                ? 'Saving…'
                : 'Save display name'}
            </button>
            {sync.profileLoading ? (
              <span className="muted small" role="status">
                Loading profile…
              </span>
            ) : null}
          </div>
        </form>
      </section>

      <section className="settings-section" aria-labelledby="profile-email-title">
        <h2 id="profile-email-title">Email address</h2>
        <p>
          Supabase sends a confirmation code before changing your sign-in email.
          If Secure Email Change is enabled, confirm codes from both your
          current and new addresses (enter them one at a time). Invite access
          follows your account through the change.
        </p>
        {sync.pendingEmailChange ? (
          <form className="modal-form" onSubmit={submitEmailCode}>
            <p role="status">
              Confirming change to <strong>{sync.pendingEmailChange}</strong>.
              Enter the confirmation code sent to your email.
            </p>
            <label className="field-label">
              Email confirmation code
              <span className="field">
                <input
                  type="text"
                  name="email-change-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={emailCode}
                  onChange={(event) => setEmailCode(event.target.value)}
                  placeholder="6-digit code"
                  required
                />
              </span>
            </label>
            <div className="settings-inline">
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={
                  sync.accountBusy !== null || emailCode.trim().length === 0
                }
              >
                {sync.accountBusy === 'emailConfirm'
                  ? 'Confirming…'
                  : 'Confirm email change'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={sync.accountBusy !== null}
                onClick={() => {
                  setEmailCode('');
                  cancelSyncEmailChange();
                }}
              >
                Cancel email change
              </button>
            </div>
          </form>
        ) : (
          <form className="modal-form" onSubmit={submitEmail}>
            <label className="field-label">
              New email address
              <span className="field">
                <input
                  type="email"
                  name="profile-new-email"
                  value={emailInput}
                  onChange={(event) => setEmailInput(event.target.value)}
                  placeholder="new@example.com"
                  autoComplete="email"
                  disabled={sync.accountBusy !== null}
                  required
                />
              </span>
            </label>
            <div className="settings-inline">
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={
                  sync.accountBusy !== null || emailInput.trim().length === 0
                }
              >
                {sync.accountBusy === 'emailChange'
                  ? 'Sending confirmation…'
                  : 'Change email'}
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="settings-section" aria-labelledby="profile-password-title">
        <h2 id="profile-password-title">Password</h2>
        <p>
          Set a password for this account (including email-code-only accounts),
          change your password, or use an emailed reset code. Passwords are sent
          only to Supabase Auth and are never stored by Goosh.
        </p>
        <form className="modal-form" onSubmit={(event) => void submitPassword(event)}>
          <label className="field-label">
            New password
            <span className="field">
              <input
                type="password"
                name="profile-password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={sync.accountBusy !== null}
                required
              />
            </span>
          </label>
          <label className="field-label">
            Confirm new password
            <span className="field">
              <input
                type="password"
                name="profile-password-confirm"
                autoComplete="new-password"
                value={passwordConfirmation}
                onChange={(event) => setPasswordConfirmation(event.target.value)}
                disabled={sync.accountBusy !== null}
                required
              />
            </span>
          </label>
          <p className="muted small">Use at least 8 characters.</p>
          <div className="settings-inline">
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={
                sync.accountBusy !== null ||
                password.length === 0 ||
                passwordConfirmation.length === 0
              }
            >
              {sync.accountBusy === 'passwordUpdate'
                ? 'Updating…'
                : 'Update password'}
            </button>
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              disabled={sync.accountBusy !== null}
              onClick={() => setShowResetForm((open) => !open)}
            >
              {showResetForm ? 'Hide password reset' : 'Reset password by email'}
            </button>
          </div>
        </form>
        {showResetForm ? (
          <PasswordResetForm
            defaultEmail={sync.email ?? ''}
            onDone={() => setShowResetForm(false)}
            onCancel={() => setShowResetForm(false)}
          />
        ) : null}
      </section>

      {isAdmin ? (
        <section className="settings-section" aria-labelledby="profile-invites-title">
          <h2 id="profile-invites-title">Cloud sync invites</h2>
          <p>
            Invite emails allow those accounts to use cloud sync for free. Only
            invited accounts and admins can sync; everyone else keeps working
            locally. Admins can’t be revoked from here.
          </p>
          {sync.syncAdminError ? (
            <p className="sync-banner sync-error" role="alert">
              {sync.syncAdminError}
            </p>
          ) : null}
          <div className="settings-row">
            <div className="settings-row-label">
              <strong>Admins</strong>
              <span>{adminEmails.length} account{adminEmails.length === 1 ? '' : 's'}</span>
            </div>
            <div className="settings-inline">
              {adminEmails.length > 0 ? (
                adminEmails.map((email) => (
                  <span className="tag" key={email}>
                    {email} · Admin
                  </span>
                ))
              ) : (
                <span className="muted small">Loading…</span>
              )}
            </div>
          </div>
          <form className="modal-form" onSubmit={submitInvite}>
            <label className="field-label">
              Invite email
              <span className="field">
                <input
                  type="email"
                  name="sync-invite-email"
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  placeholder="reader@example.com"
                  autoComplete="off"
                  disabled={sync.accountBusy !== null}
                  required
                />
              </span>
            </label>
            <div className="settings-inline">
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={inviteBusy || inviteEmail.trim().length === 0}
              >
                {sync.accountBusy === 'invites' ? 'Saving…' : 'Add invite'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={inviteBusy}
                onClick={() => void refreshSyncAdminInvites()}
              >
                {sync.syncAdminLoading ? 'Refreshing…' : 'Refresh invites'}
              </button>
            </div>
          </form>
          <div className="sync-invite-list" aria-live="polite">
            {sync.syncAdminLoading && !sync.syncAdminLoaded ? (
              <p className="muted small" role="status">
                Loading invites…
              </p>
            ) : invites.length === 0 ? (
              <p className="muted small">No active invites yet.</p>
            ) : (
              invites.map((invite) => (
                <div className="settings-row" key={invite.email}>
                  <div className="settings-row-label">
                    <strong>{invite.email}</strong>
                    <span>
                      Invited{invite.createdAt ? ` ${formatDate(invite.createdAt)}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={inviteBusy}
                    aria-label={`Revoke invite for ${invite.email}`}
                    onClick={() => void revokeSyncInvite(invite.email)}
                  >
                    Revoke
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      ) : null}

      <section className="settings-section billing-danger" aria-labelledby="profile-delete-title">
        <h2 id="profile-delete-title">Delete account</h2>
        <p className="muted small">
          Permanently deletes your Goosh account and synced cloud data
          (metadata, progress, highlights, notes, covers, preferences, and
          account records). Local documents and data on this device are not
          deleted. This cannot be undone.
        </p>
        <p className="muted small">
          Export a copy of your local data under{' '}
          <Link to="/settings?section=data">Settings → Data</Link> first if you
          want a backup.
        </p>
        <button
          type="button"
          className="btn btn-danger btn-sm"
          disabled={deleting || sync.accountBusy !== null}
          onClick={() => setDeleteOpen(true)}
        >
          Delete account…
        </button>
      </section>

      <Modal
        open={deleteOpen}
        onClose={() => {
          if (!deleting) setDeleteOpen(false);
        }}
        title="Delete Goosh account?"
      >
        <div className="modal-form">
          <p>
            This permanently deletes <strong>{sync.email}</strong> and all data
            synced to this Goosh backend, including book metadata, progress,
            highlights, notes, covers, preferences, and cloud knowledge rows.
            Any active subscription is cancelled immediately.
          </p>
          <p>
            Documents, PDFs, annotations, and settings stored on this device stay
            here. Remove them separately under{' '}
            <Link to="/settings?section=data">Settings → Data</Link> if you want
            them gone too. This cannot be undone.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={deleting}
              onClick={() => setDeleteOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              {deleting ? 'Deleting…' : 'Delete account and cloud data'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
