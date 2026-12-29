import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAppStore } from '../state/store';
import {
  entitlementStatusLine,
  planLabel,
  syncAccessDescription,
  syncAccessLabel,
} from '../lib/sync/entitlement';
import { PasswordResetForm } from './PasswordResetForm';

function formatLastSynced(timestamp: number | null): string {
  if (!timestamp) return 'Never';
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function SyncSettings() {
  const sync = useAppStore((s) => s.syncUi);
  const sendSyncCode = useAppStore((s) => s.sendSyncCode);
  const resendSyncCode = useAppStore((s) => s.resendSyncCode);
  const resetSyncSignIn = useAppStore((s) => s.resetSyncSignIn);
  const verifySyncCode = useAppStore((s) => s.verifySyncCode);
  const signInWithSyncPassword = useAppStore((s) => s.signInWithSyncPassword);
  const signOutSync = useAppStore((s) => s.signOutSync);
  const syncNow = useAppStore((s) => s.syncNow);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [authMode, setAuthMode] = useState<'code' | 'password' | 'reset'>('code');

  const busy = sync.sendingCode || sync.verifying || sync.syncing;
  const passwordBusy = sync.authBusy !== null;

  if (!sync.configured) {
    return (
      <div className="sync-settings">
        <p className="panel-note">
          Keep reading progress, highlights, document metadata, Markdown notes,
          links, annotations, collections, covers, and preferences in sync
          across your devices. Original PDF/EPUB/DOCX/HTML/text/image files are
          uploaded to your private per-user source-file bucket so another
          signed-in device can download and read the same book.
        </p>
        <section className="reader-panel-section" aria-labelledby="sync-unconfigured-title">
          <h3 id="sync-unconfigured-title">Sync isn’t configured</h3>
          <p className="muted small">
            Goosh runs fully on this device. Add VITE_SUPABASE_URL and
            VITE_SUPABASE_ANON_KEY at build time to enable optional cloud sync
            for progress, highlights, metadata, covers, source files, and
            preferences.
          </p>
          <p className="muted small">
            See <code>apps/web/.env.example</code> and{' '}
            <code>apps/web/README.md</code> for local Supabase setup. No secrets
            are bundled in the app.
          </p>
        </section>
      </div>
    );
  }

  const submitEmail = (event: FormEvent) => {
    event.preventDefault();
    void sendSyncCode(email);
  };
  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    void verifySyncCode(code);
  };
  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    void signInWithSyncPassword(email, password);
  };

  const conflictText =
    sync.lastConflictCount > 0
      ? `${sync.lastConflictCount} remote change${sync.lastConflictCount === 1 ? ' was' : 's were'} kept as your local edits. They will be pushed on the next sync.`
      : null;

  return (
    <div className="sync-settings">
      <p className="panel-note">
        Keep reading progress, highlights, document metadata, Markdown notes,
        links, annotations, collections, covers, and preferences in sync across
        your devices. Original PDF/EPUB/DOCX/HTML/text/image files are uploaded
        to your private per-user source-file bucket so another signed-in device
        can download and read the same book.
      </p>
      <p className="muted small">
        Synced knowledge includes workspace document metadata, Markdown note
        content, tags, links, bookmarks, highlights, reading positions,
        collections, and versioned index status. Synced source files are
        uploaded for non-Markdown documents (up to 50 MB) under your own user
        folder in the private book-sources bucket. Extracted text, embeddings,
        the reading queue, narration caches, page thumbnails, and API keys stay
        on this device. Cloud Graph RAG indexing is a separate explicit
        per-document opt-in under Ask or Retrieve.
      </p>
      <p className="muted small">
        {sync.hostedCloud
          ? 'This build uses Goosh hosted cloud. Plans and billing live under Account & Billing; invited accounts sync free.'
          : 'Cloud sync on this backend is invite-only. Invited accounts sync free; local use is always free.'}{' '}
        See <code>docs/self-hosting.md</code>.
      </p>

      {sync.offline ? (
        <p className="sync-banner" role="status">
          You’re offline. Local changes are saved on this device and will sync
          when you reconnect.
        </p>
      ) : null}

      {sync.error ? (
        <div className="sync-banner sync-error" role="alert">
          <span>{sync.error}</span>
          {sync.signedIn ? (
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              disabled={sync.syncing}
              onClick={() => void syncNow()}
            >
              Retry sync
            </button>
          ) : sync.pendingEmail ? (
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              disabled={sync.sendingCode}
              onClick={() => void resendSyncCode()}
            >
              Resend code
            </button>
          ) : null}
        </div>
      ) : null}

      {sync.message ? (
        <p className="sync-banner sync-message" role="status" aria-live="polite">
          {sync.message}
        </p>
      ) : null}

      {!sync.signedIn && sync.pendingChanges > 0 ? (
        <p className="muted small">
          {sync.pendingChanges} pending change{sync.pendingChanges === 1 ? '' : 's'}{' '}
          saved on this device and will sync after you sign in.
        </p>
      ) : null}

      {sync.loading ? (
        <p className="muted small" role="status">
          Checking account…
        </p>
      ) : sync.signedIn ? (
        <section className="reader-panel-section" aria-labelledby="sync-account-title">
          <h3 id="sync-account-title">Signed in</h3>
          {sync.entitlementLoading && !sync.entitlement ? (
            <p className="muted small" role="status">
              Checking cloud sync access…
            </p>
          ) : sync.entitlement ? (
            sync.entitlement.syncEnabled ? (
              <div className="sync-banner" role="status">
                <span>
                  <strong>{syncAccessLabel(sync.entitlement)}</strong> ·{' '}
                  {syncAccessDescription(sync.entitlement, sync.email)}
                </span>
              </div>
            ) : (
              <div className="sync-banner sync-error" role="alert">
                <span>
                  {syncAccessDescription(sync.entitlement, sync.email)}
                </span>
                {sync.hostedCloud ? (
                  <Link
                    className="btn btn-primary btn-sm"
                    to="/settings?section=account"
                  >
                    See plans
                  </Link>
                ) : null}
              </div>
            )
          ) : null}
          {sync.hostedCloud &&
          sync.entitlement &&
          sync.entitlement.tier !== 'free' ? (
            <div className="sync-banner" role="status">
              <span>
                <strong>{planLabel(sync.entitlement)}</strong> ·{' '}
                {entitlementStatusLine(sync.entitlement)}
              </span>
              {!sync.entitlement.syncEnabled ? (
                <Link
                  className="btn btn-primary btn-sm"
                  to="/settings?section=account"
                >
                  See plans
                </Link>
              ) : null}
            </div>
          ) : null}
          {sync.hostedCloud &&
          sync.entitlement &&
          sync.entitlement.tier === 'free' &&
          !sync.entitlement.syncEnabled ? (
            <div className="sync-banner" role="status">
              <span>
                Hosted sync isn’t active on this account. Local use stays free;
                invited accounts sync free.
              </span>
              <Link
                className="btn btn-primary btn-sm"
                to="/settings?section=account"
              >
                See plans
              </Link>
            </div>
          ) : null}
          <div className="settings-row">
            <div className="settings-row-label">
              <strong>{sync.email}</strong>
              <span>
                {sync.offline ? 'Offline' : 'Online'} ·{' '}
                {sync.pendingChanges === 0
                  ? 'Up to date'
                  : `${sync.pendingChanges} pending change${sync.pendingChanges === 1 ? '' : 's'}`}{' '}
                · Last synced: {formatLastSynced(sync.lastSyncedAt)}
              </span>
            </div>
          </div>
          <p className="muted small">
            This device is linked to {sync.boundEmail || sync.email}.
          </p>
          {sync.workspaceId ? (
            <div className="sync-knowledge-summary" role="status">
              <p className="muted small">
                Knowledge workspace: <code>{sync.workspaceId}</code>
              </p>
              <p className="muted small">
                Last sync knowledge updates: {sync.knowledgeCounts.documents}{' '}
                document{sync.knowledgeCounts.documents === 1 ? '' : 's'},{' '}
                {sync.knowledgeCounts.links} link
                {sync.knowledgeCounts.links === 1 ? '' : 's'},{' '}
                {sync.knowledgeCounts.annotations} annotation
                {sync.knowledgeCounts.annotations === 1 ? '' : 's'},{' '}
                {sync.knowledgeCounts.collections} collection
                {sync.knowledgeCounts.collections === 1 ? '' : 's'}.
              </p>
              {sync.remoteIndexMeta ? (
                <p className="muted small">
                  Shared cloud index: {sync.remoteIndexMeta.status} ·{' '}
                  {sync.remoteIndexMeta.chunkCount} chunk
                  {sync.remoteIndexMeta.chunkCount === 1 ? '' : 's'} ·{' '}
                  {sync.remoteIndexMeta.entityCount} entities ·{' '}
                  {sync.remoteIndexMeta.communityCount} communities
                  {sync.remoteIndexMeta.embeddingModel
                    ? ` · ${sync.remoteIndexMeta.embeddingModel}`
                    : ''}
                </p>
              ) : null}
            </div>
          ) : null}
          {conflictText ? (
            <p className="small" role="status">
              {conflictText}
            </p>
          ) : null}
          <div className="settings-inline">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || sync.entitlement?.syncEnabled === false}
              onClick={() => void syncNow()}
            >
              {sync.syncing ? 'Syncing…' : 'Sync now'}
            </button>
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              disabled={sync.syncing}
              onClick={() => void signOutSync()}
            >
              Sign out
            </button>
            <Link
              className="btn btn-ghost btn-sm"
              to="/settings?section=profile"
            >
              Profile &amp; account
            </Link>
            {sync.hostedCloud ? (
              <Link
                className="btn btn-ghost btn-sm"
                to="/settings?section=account"
              >
                Account &amp; billing
              </Link>
            ) : null}
          </div>
          {sync.syncing ? (
            <p className="muted small" role="status">
              Syncing your reading room…
            </p>
          ) : null}
        </section>
      ) : !sync.codeSent ? (
        <section className="reader-panel-section" aria-labelledby="sync-email-title">
          <h3 id="sync-email-title">Sign in to cloud sync</h3>
          <div
            className="settings-inline sync-auth-tabs"
            role="tablist"
            aria-label="Sign-in method"
          >
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'code'}
              className={`btn btn-sm ${authMode === 'code' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setAuthMode('code')}
            >
              Email code
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'password'}
              className={`btn btn-sm ${authMode === 'password' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setAuthMode('password')}
            >
              Password
            </button>
          </div>

          {authMode === 'code' ? (
            <>
              <p className="muted small">
                We’ll email you a one-time code to verify this device. This is
                the default sign-in method.
              </p>
              <form className="modal-form" onSubmit={submitEmail}>
                <label className="field-label">
                  Email address
                  <span className="field">
                    <input
                      data-autofocus
                      type="email"
                      name="sync-email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="you@example.com"
                      autoComplete="email"
                      required
                    />
                  </span>
                </label>
                <div className="settings-inline">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={sync.sendingCode || sync.verifying}
                  >
                    {sync.sendingCode ? 'Sending…' : 'Send sign-in code'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setAuthMode('password')}
                  >
                    Use password instead
                  </button>
                </div>
              </form>
            </>
          ) : null}

          {authMode === 'password' ? (
            <>
              <p className="muted small">
                Sign in with the password set for your account. Email-code-only
                accounts can set a password in Settings → Profile or use an
                email code.
              </p>
              <form className="modal-form" onSubmit={submitPassword}>
                <label className="field-label">
                  Email address
                  <span className="field">
                    <input
                      data-autofocus
                      type="email"
                      name="sync-password-email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="you@example.com"
                      autoComplete="email"
                      required
                    />
                  </span>
                </label>
                <label className="field-label">
                  Password
                  <span className="field">
                    <input
                      type="password"
                      name="sync-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      autoComplete="current-password"
                      required
                    />
                  </span>
                </label>
                <div className="settings-inline">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={passwordBusy}
                  >
                    {sync.authBusy === 'password'
                      ? 'Signing in…'
                      : 'Sign in with password'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={passwordBusy}
                    onClick={() => setAuthMode('reset')}
                  >
                    Forgot password?
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setAuthMode('code')}
                  >
                    Use email code instead
                  </button>
                </div>
              </form>
            </>
          ) : null}

          {authMode === 'reset' ? (
            <PasswordResetForm
              defaultEmail={email}
              showMessages={false}
              onCancel={() => setAuthMode('password')}
            />
          ) : null}
        </section>
      ) : (
        <section className="reader-panel-section" aria-labelledby="sync-code-title">
          <h3 id="sync-code-title">Enter your sign-in code</h3>
          <p className="muted small">Code sent to {sync.pendingEmail ?? ''}</p>
          <form className="modal-form" onSubmit={submitCode}>
            <label className="field-label">
              Sign-in code
              <span className="field">
                <input
                  data-autofocus
                  type="text"
                  name="sync-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  placeholder="6-digit code"
                />
              </span>
            </label>
            <div className="settings-inline">
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={sync.verifying}
              >
                {sync.verifying ? 'Verifying…' : 'Verify code'}
              </button>
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                disabled={sync.sendingCode}
                onClick={() => void resendSyncCode()}
              >
                Resend code
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                onClick={() => {
                  setCode('');
                  resetSyncSignIn();
                }}
              >
                Use a different email
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                onClick={() => {
                  setCode('');
                  resetSyncSignIn();
                  setAuthMode('password');
                }}
              >
                Use password
              </button>
            </div>
          </form>
        </section>
      )}

      <p className="muted small">
        Sign-in supports an email one-time code (default) or an optional
        password; “Forgot password?” emails a recovery code you verify in
        Goosh. This install stays linked to the first account that signs in;
        signing out keeps your local documents and progress. Removing local app
        data is required to use a different account. Cloud sync is invite-only;
        local use stays free — see <code>docs/self-hosting.md</code>.
      </p>
    </div>
  );
}
