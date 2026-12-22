import { useUpdatesStore } from '../state/updates';
import {
  RELEASES_LATEST_URL,
  downloadPercent,
  formatBytes,
} from '../lib/updates';

export function UpdatesSettings() {
  const supported = useUpdatesStore((s) => s.supported);
  const currentVersion = useUpdatesStore((s) => s.currentVersion);
  const status = useUpdatesStore((s) => s.status);
  const pendingUpdate = useUpdatesStore((s) => s.pendingUpdate);
  const checkForUpdates = useUpdatesStore((s) => s.checkForUpdates);
  const installAvailableUpdate = useUpdatesStore((s) => s.installAvailableUpdate);
  const restartToUpdate = useUpdatesStore((s) => s.restartToUpdate);

  const busy =
    status.kind === 'checking' ||
    status.kind === 'downloading' ||
    status.kind === 'ready';

  return (
    <section className="settings-section" aria-labelledby="updates-title">
      <h2 id="updates-title">Updates</h2>
      <p>
        {supported
          ? 'Goosh checks GitHub Releases for a newer desktop build, verifies its signature, and installs it in place.'
          : 'Goosh runs in your browser and updates automatically with the site or installed PWA. Download the desktop or Android app for in-app updates.'}
      </p>
      <div className="settings-row">
        <div className="settings-row-label">
          <strong>Current version</strong>
          <span data-testid="updates-current-version">Goosh {currentVersion}</span>
        </div>
        {supported ? (
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            data-testid="updates-check-button"
            disabled={busy}
            onClick={() => void checkForUpdates()}
          >
            <span>
              {status.kind === 'checking' ? 'Checking…' : 'Check for updates'}
            </span>
          </button>
        ) : (
          <a
            className="btn btn-tonal btn-sm"
            data-testid="updates-manual-link"
            href={RELEASES_LATEST_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Latest release
          </a>
        )}
      </div>

      <div
        className="updates-status"
        data-testid="updates-status"
        role="status"
        aria-live="polite"
      >
        {status.kind === 'checking' ? (
          <p className="muted small">Checking GitHub Releases for updates…</p>
        ) : null}

        {status.kind === 'up-to-date' ? (
          <p className="muted small">
            Goosh is up to date (v{currentVersion}).
          </p>
        ) : null}

        {status.kind === 'available' ? (
          <div className="updates-card" data-testid="updates-available">
            <strong>Update available: v{status.version}</strong>
            {status.notes ? (
              <pre className="updates-notes" data-testid="updates-notes">
                {status.notes}
              </pre>
            ) : (
              <p className="muted small">A newer version is ready to install.</p>
            )}
            <div className="updates-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="updates-install-button"
                onClick={() => void installAvailableUpdate()}
              >
                Update &amp; restart
              </button>
              <a
                className="text-link"
                href={RELEASES_LATEST_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                Release notes on GitHub
              </a>
            </div>
          </div>
        ) : null}

        {status.kind === 'downloading' ? (
          <div className="updates-card" data-testid="updates-downloading">
            <strong>Downloading v{status.version}…</strong>
            {(() => {
              const percent = downloadPercent({
                downloadedBytes: status.downloadedBytes,
                totalBytes: status.totalBytes,
              });
              return (
                <>
                  <progress
                    className="updates-progress"
                    data-testid="updates-progress"
                    max={status.totalBytes && status.totalBytes > 0 ? status.totalBytes : undefined}
                    value={
                      status.totalBytes && status.totalBytes > 0
                        ? status.downloadedBytes
                        : undefined
                    }
                    aria-label={`Downloading Goosh v${status.version}`}
                  />
                  <p className="muted small">
                    {percent !== null
                      ? `${percent}% · ${formatBytes(status.downloadedBytes)} of ${formatBytes(status.totalBytes ?? 0)}`
                      : `${formatBytes(status.downloadedBytes)} downloaded`}
                  </p>
                </>
              );
            })()}
          </div>
        ) : null}

        {status.kind === 'ready' ? (
          <div className="updates-card" data-testid="updates-ready">
            <strong>Goosh v{status.version} is ready to restart.</strong>
            <div className="updates-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="updates-restart-button"
                onClick={() => void restartToUpdate()}
              >
                Restart now
              </button>
            </div>
          </div>
        ) : null}

        {status.kind === 'error' ? (
          <div className="updates-card updates-error" data-testid="updates-error">
            <strong>
              {status.context === 'install'
                ? 'Could not install the update.'
                : 'Could not check for updates.'}
            </strong>
            <p className="muted small">{status.message}</p>
            <div className="updates-actions">
              {status.context === 'install' && pendingUpdate ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  data-testid="updates-install-button"
                  onClick={() => void installAvailableUpdate()}
                >
                  Retry update
                </button>
              ) : null}
              <a
                className="text-link"
                data-testid="updates-manual-link"
                href={RELEASES_LATEST_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                Download the latest release manually
              </a>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
