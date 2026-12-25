import { useEffect, useState } from 'react';
import {
  isTauriRuntime,
  quickCaptureResetShortcutNative,
  quickCaptureSetShortcutNative,
  quickCaptureStatusNative,
  quickCaptureShowNative,
  type QuickCaptureNativeStatus,
} from '../lib/platform';

const PRESET_ACCELERATORS = [
  'CommandOrControl+Shift+Space',
  'CommandOrControl+Shift+N',
  'Alt+Shift+Space',
  'Ctrl+Shift+Space',
];

function displayAccelerator(accelerator: string, platform: string): string {
  return accelerator
    .split('+')
    .map((token) => {
      const lower = token.trim().toLowerCase();
      if (lower === 'commandorcontrol' || lower === 'cmdorctrl' || lower === 'cmdorcontrol' || lower === 'commandorctrl') {
        return platform === 'macos' ? 'Cmd' : 'Ctrl';
      }
      if (lower === 'command' || lower === 'cmd' || lower === 'super') {
        return platform === 'macos' ? 'Cmd' : 'Super';
      }
      if (lower === 'control' || lower === 'ctrl') return 'Ctrl';
      if (lower === 'option' || lower === 'alt') return platform === 'macos' ? 'Option' : 'Alt';
      if (lower === 'shift') return 'Shift';
      return token.trim();
    })
    .join(' + ');
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return 'Could not update the global shortcut.';
}

export function QuickCaptureSettings() {
  const desktop = isTauriRuntime();
  const [status, setStatus] = useState<QuickCaptureNativeStatus | null>(null);
  const [loading, setLoading] = useState(desktop);
  const [accelerator, setAccelerator] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preset, setPreset] = useState('');

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    void quickCaptureStatusNative()
      .then((next) => {
        if (cancelled || !next) return;
        setStatus(next);
        setAccelerator(next.accelerator);
      })
      .catch((loadError) => {
        if (!cancelled) setError(errorText(loadError));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [desktop]);

  if (!desktop) {
    return (
      <section className="reader-panel-section" aria-labelledby="quick-capture-settings-title">
        <h2 id="quick-capture-settings-title" className="settings-h2">
          Quick capture
        </h2>
        <p className="muted small">
          Global quick capture is desktop-only: a system-wide keyboard shortcut opens a small
          note window from anywhere. On the web, open the command palette and choose{' '}
          <strong>Quick capture</strong> to capture a note in this tab. Captured notes are saved
          offline to your personal library with the <code>quick-capture</code> tag.
        </p>
      </section>
    );
  }

  const apply = async () => {
    if (busy) return;
    const next = accelerator.trim();
    if (!next) {
      setError('Enter a shortcut such as Ctrl+Shift+Space.');
      setMessage(null);
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await quickCaptureSetShortcutNative(next);
      setStatus(updated);
      setAccelerator(updated.accelerator);
      setMessage(`Global shortcut saved: ${displayAccelerator(updated.accelerator, updated.platform)}`);
      if (updated.error) setError(updated.error);
    } catch (applyError) {
      setError(errorText(applyError));
      try {
        const current = await quickCaptureStatusNative();
        if (current) {
          setStatus(current);
          setAccelerator(current.accelerator);
        }
      } catch {
        // Keep the inline error from the failed update.
      }
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await quickCaptureResetShortcutNative();
      setStatus(updated);
      setAccelerator(updated.accelerator);
      setMessage(`Global shortcut reset to ${displayAccelerator(updated.defaultAccelerator, updated.platform)}`);
      if (updated.error) setError(updated.error);
    } catch (resetError) {
      setError(errorText(resetError));
    } finally {
      setBusy(false);
    }
  };

  const statusText = loading
    ? 'Checking shortcut registration…'
    : status?.registered
      ? `Global shortcut active: ${displayAccelerator(status.accelerator, status.platform)}`
      : status?.error
        ? `Shortcut unavailable: ${status.error}`
        : 'Global shortcut is not registered. In-app Quick capture still works.';

  return (
    <section className="reader-panel-section" aria-labelledby="quick-capture-settings-title">
      <h2 id="quick-capture-settings-title" className="settings-h2">
        Quick capture
      </h2>
      <p className="muted small">
        Desktop only and system-wide: the global shortcut opens a small always-on-top Quick
        capture window while Goosh stays in the background. Notes save offline to your personal
        library with the <code>quick-capture</code> tag. If the shortcut is unavailable, the
        in-app <strong>Quick capture</strong> command still works.
      </p>
      <div
        className={`quick-capture-status${status && !status.registered && status.error ? ' is-error' : ''}`}
        role="status"
      >
        <span>{statusText}</span>
        {status?.registered ? (
          <span className="tag">
            {displayAccelerator(status.accelerator, status.platform)}
          </span>
        ) : null}
      </div>
      <div className="quick-capture-settings-row">
        <div className="field">
          <label className="field-label" htmlFor="quick-capture-shortcut">
            Global shortcut
          </label>
          <input
            id="quick-capture-shortcut"
            name="quickCaptureShortcut"
            type="text"
            value={accelerator}
            spellCheck={false}
            autoComplete="off"
            placeholder="Ctrl+Shift+Space"
            onChange={(event) => setAccelerator(event.target.value)}
            aria-describedby="quick-capture-shortcut-hint"
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="quick-capture-preset">
            Preset
          </label>
          <select
            id="quick-capture-preset"
            name="quickCapturePreset"
            value={preset}
            onChange={(event) => {
              const value = event.target.value;
              setPreset(value);
              if (value) setAccelerator(value);
            }}
          >
            <option value="">Choose a preset…</option>
            {PRESET_ACCELERATORS.map((presetValue) => (
              <option key={presetValue} value={presetValue}>
                {displayAccelerator(presetValue, status?.platform ?? (navigator.platform.toLowerCase().includes('mac') ? 'macos' : 'windows'))}
              </option>
            ))}
          </select>
        </div>
        <div className="quick-capture-settings-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => void apply()}
          >
            {busy ? 'Applying…' : 'Apply shortcut'}
          </button>
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            disabled={busy}
            onClick={() => void reset()}
          >
            Reset to default
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() => void quickCaptureShowNative().catch(() => setError('Could not open the Quick capture window.'))}
          >
            Open Quick capture
          </button>
        </div>
      </div>
      <p id="quick-capture-shortcut-hint" className="muted small">
        Use modifiers plus one key, for example <kbd className="keycap">Ctrl</kbd>{' '}
        <kbd className="keycap">Shift</kbd> <kbd className="keycap">Space</kbd>. The shortcut must
        include Ctrl/Cmd, Alt, or Super; changes are validated before replacing the active
        shortcut.
      </p>
      {message ? (
        <p className="quick-capture-settings-message" role="status">
          {message}
        </p>
      ) : null}
      {error ? (
        <p className="quick-capture-settings-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
