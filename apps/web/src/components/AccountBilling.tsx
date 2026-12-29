import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { downloadTextFile } from '../lib/annotations';
import {
  entitlementStatusLine,
  planLabel,
} from '../lib/sync/entitlement';
import { Icon } from './Icons';
import { Modal } from './ui';

export function AccountBilling() {
  const sync = useAppStore((s) => s.syncUi);
  const refreshEntitlement = useAppStore((s) => s.refreshEntitlement);
  const createCheckout = useAppStore((s) => s.createCheckout);
  const openBillingPortal = useAppStore((s) => s.openBillingPortal);
  const deleteAccount = useAppStore((s) => s.deleteAccount);
  const signOutSync = useAppStore((s) => s.signOutSync);
  const exportBackup = useAppStore((s) => s.exportBackup);
  const toast = useAppStore((s) => s.toast);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const hosted = sync.configured && sync.hostedCloud;
  const entitlement = sync.entitlement;
  const plan = planLabel(entitlement);
  const busy = sync.billingBusy !== null;
  const askActive = entitlement?.askEnabled === true;

  const doExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { json, fileName } = await exportBackup();
      const saved = await downloadTextFile(fileName, json, 'application/json');
      if (saved) {
        toast(`Exported ${fileName}. It contains no PDFs or API keys.`, {
          tone: 'success',
        });
      }
    } catch {
      toast('Could not save the export. Try again.', { tone: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const confirmDelete = async () => {
    await deleteAccount();
    setDeleteOpen(false);
  };

  return (
    <div className="settings-grid account-billing">
      <section className="settings-section" aria-labelledby="billing-free-title">
        <h2 id="billing-free-title">Account &amp; billing</h2>
        <p>
          Goosh is free and open source under AGPL-3.0. Local use and self-hosted
          Supabase sync cost nothing — see <code>docs/self-hosting.md</code> for
          the self-hosting guide. Paid Goosh hosted cloud plans fund development;
          billing is handled by Paddle as merchant of record.
        </p>
        {!sync.configured ? (
          <p className="muted small">
            Sync and billing aren’t configured in this build. Goosh runs fully
            on this device; add <code>VITE_SUPABASE_URL</code> and{' '}
            <code>VITE_SUPABASE_ANON_KEY</code> to enable optional sync.
          </p>
        ) : null}
        {hosted ? (
          <p className="muted small">
            Goosh Ask (library-wide search with cited answers) is available on
            the Ask plan and includes Goosh Sync. You choose which documents to
            index from Ask; only opted-in book text is sent to the AI provider.
          </p>
        ) : null}
      </section>

      {sync.message && !sync.signedIn ? (
        <p className="sync-banner sync-message" role="status" aria-live="polite">
          {sync.message}
        </p>
      ) : null}

      {sync.configured ? (
        <section className="settings-section" aria-labelledby="plan-title">
          <h2 id="plan-title">Current plan</h2>
          {!hosted ? (
            <>
              <div className="settings-row">
                <div className="settings-row-label">
                  <strong>Self-hosted sync (free)</strong>
                  <span>
                    Connected to your own Supabase project. No billing account
                    or paywall.
                  </span>
                </div>
                <span className="tag">Free</span>
              </div>
              {sync.signedIn ? (
                <div className="settings-row">
                  <div className="settings-row-label">
                    <strong>{sync.email}</strong>
                    <span>Signed in on this device.</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-tonal btn-sm"
                    disabled={sync.syncing}
                    onClick={() => void signOutSync()}
                  >
                    Sign out
                  </button>
                </div>
              ) : (
                <p className="muted small">
                  Sign in under{' '}
                  <Link to="/settings?section=sync">Sync &amp; Account</Link> to
                  sync this device.
                </p>
              )}
            </>
          ) : (
            <>
              <div className="settings-row">
                <div className="settings-row-label">
                  <strong>{plan}</strong>
                  {entitlement ? (
                    <span role="status">{entitlementStatusLine(entitlement)}</span>
                  ) : sync.entitlementLoading ? (
                    <span>Checking your plan…</span>
                  ) : sync.signedIn ? (
                    <span>Plan details are unavailable right now.</span>
                  ) : (
                    <span>Sign in to sync or subscribe.</span>
                  )}
                  {sync.signedIn ? (
                    <span>{sync.email}</span>
                  ) : (
                    <span>
                      Local use stays free. Sign in under{' '}
                      <Link to="/settings?section=sync">Sync &amp; Account</Link>{' '}
                      to upgrade.
                    </span>
                  )}
                </div>
                <div className="settings-inline">
                  {sync.signedIn ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={sync.entitlementLoading}
                      onClick={() => void refreshEntitlement()}
                    >
                      {sync.entitlementLoading ? 'Refreshing…' : 'Refresh status'}
                    </button>
                  ) : null}
                  {sync.signedIn ? (
                    <button
                      type="button"
                      className="btn btn-tonal btn-sm"
                      disabled={sync.syncing}
                      onClick={() => void signOutSync()}
                    >
                      Sign out
                    </button>
                  ) : null}
                </div>
              </div>
              {entitlement &&
              entitlement.hosted &&
              !entitlement.syncEnabled &&
              entitlement.tier !== 'free' ? (
                <p className="sync-banner sync-error" role="alert">
                  Sync is paused for this account. Your local library stays on
                  this device; synced cloud rows are retained for a limited
                  window. Renew or manage billing below.
                </p>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      {hosted ? (
        <section className="settings-section" aria-labelledby="plans-title">
          <h2 id="plans-title">Goosh Cloud plans</h2>
          <p>
            Goosh Sync includes hosted Supabase sync of library metadata,
            reading progress, highlights, cover thumbnails, and syncable
            preferences across devices, with email one-time-code or password
            sign-in. Invited accounts sync free; paid hosted plans also include
            sync. Cancel anytime.
          </p>
          {!sync.signedIn ? (
            <p className="muted small">
              Sign in under <Link to="/settings?section=sync">Sync &amp; Account</Link>{' '}
              before choosing a paid plan.
            </p>
          ) : null}
          {sync.billingError ? (
            <p className="sync-banner sync-error" role="alert">
              {sync.billingError}
            </p>
          ) : null}
          <div className="plan-grid">
            <article className="plan-card" aria-labelledby="plan-sync-title">
              <div className="plan-card-head">
                <h3 id="plan-sync-title">Goosh Sync</h3>
                <span className="tag tag-accent">$3.99 / month</span>
              </div>
              <p className="plan-price">or $39 / year</p>
              <ul className="about-list">
                <li>Hosted sync across web, desktop, and Android</li>
                <li>Email one-time-code or password sign-in</li>
                <li>Cancel anytime from the Paddle portal</li>
              </ul>
              <div className="settings-inline plan-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!sync.signedIn || busy}
                  onClick={() => void createCheckout('sync', 'month')}
                >
                  {sync.billingBusy === 'checkout'
                    ? 'Starting checkout…'
                    : 'Upgrade — $3.99/mo'}
                </button>
                <button
                  type="button"
                  className="btn btn-tonal btn-sm"
                  disabled={!sync.signedIn || busy}
                  onClick={() => void createCheckout('sync', 'year')}
                >
                  $39/yr
                </button>
              </div>
            </article>

            <article className="plan-card" aria-labelledby="plan-ask-title">
              <div className="plan-card-head">
                <h3 id="plan-ask-title">Goosh Ask</h3>
                <span className="tag tag-accent">
                  {askActive ? 'Current plan' : '$9.99 / month'}
                </span>
              </div>
              <p className="plan-price">or $99 / year</p>
              <ul className="about-list">
                <li>Includes everything in Goosh Sync</li>
                <li>Library-wide search and cited answers</li>
                <li>Opt-in indexing across documents you choose</li>
                <li>Includes a monthly question quota</li>
              </ul>
              <div className="settings-inline plan-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!sync.signedIn || busy || askActive}
                  onClick={() => void createCheckout('ask', 'month')}
                >
                  {askActive
                    ? 'Ask active'
                    : sync.billingBusy === 'checkout'
                      ? 'Starting checkout…'
                      : 'Upgrade — $9.99/mo'}
                </button>
                <button
                  type="button"
                  className="btn btn-tonal btn-sm"
                  disabled={!sync.signedIn || busy || askActive}
                  onClick={() => void createCheckout('ask', 'year')}
                >
                  $99/yr
                </button>
              </div>
            </article>
          </div>
          {sync.signedIn &&
          entitlement &&
          (entitlement.hasBillingAccount || entitlement.hasSubscription) ? (
            <div className="settings-inline">
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                disabled={busy}
                onClick={() => void openBillingPortal()}
              >
                <Icon name="settings" size={16} />
                {sync.billingBusy === 'portal'
                  ? 'Opening portal…'
                  : 'Manage subscription'}
              </button>
              <span className="muted small">
                Update payment details, invoices, or cancel in the Paddle
                customer portal.
              </span>
            </div>
          ) : null}
          <p className="muted small">
            Prices are in USD. Paddle, our merchant of record, calculates and
            collects applicable VAT/sales tax at checkout. If a renewal fails,
            sync stays on during a short grace period before pausing; your local
            library is never locked and synced data is retained for a limited
            window before purge.
          </p>
        </section>
      ) : null}

      <section className="settings-section" aria-labelledby="account-data-title">
        <h2 id="account-data-title">Your data</h2>
        <p>
          Export a versioned JSON copy of your library metadata, annotations,
          collections, reading queue, and settings. PDFs, narration caches, and
          API keys are never included. Restore it from{' '}
          <Link to="/settings?section=data">Data</Link>.
        </p>
        <div className="settings-inline">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={exporting}
            onClick={() => void doExport()}
          >
            <Icon name="upload" size={16} />
            {exporting ? 'Preparing export…' : 'Export data'}
          </button>
        </div>
        {hosted && sync.signedIn ? (
          <div className="billing-danger">
            <h3>Delete account</h3>
            <p className="muted small">
              Permanently deletes your hosted Goosh account and synced cloud
              data (metadata, progress, highlights, covers, preferences, Ask
              index chunks, quota usage, and billing link). An active
              subscription is cancelled immediately.
              Local documents and data on this device are not deleted.
            </p>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy}
              onClick={() => setDeleteOpen(true)}
            >
              Delete account…
            </button>
          </div>
        ) : null}
      </section>

      <Modal
        open={deleteOpen}
        onClose={() => {
          if (sync.billingBusy !== 'delete') setDeleteOpen(false);
        }}
        title="Delete Goosh account?"
      >
        <div className="modal-form">
          <p>
            This permanently deletes <strong>{sync.email}</strong> and all data
            synced to Goosh Cloud: book metadata, reading progress, highlights,
            cover thumbnails, preferences, Ask index chunks, and quota usage.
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
              disabled={sync.billingBusy === 'delete'}
              onClick={() => setDeleteOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={sync.billingBusy === 'delete'}
              onClick={() => void confirmDelete()}
            >
              {sync.billingBusy === 'delete'
                ? 'Deleting…'
                : 'Delete account and cloud data'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
