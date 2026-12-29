import { useState, type FormEvent } from 'react';
import { useAppStore } from '../state/store';
import {
  validateEmail,
  validatePassword,
  validatePasswordConfirmation,
} from '../lib/sync/validation';

export function PasswordResetForm({
  defaultEmail = '',
  onDone,
  onCancel,
  showMessages = true,
}: {
  defaultEmail?: string;
  onDone?: () => void;
  onCancel?: () => void;
  showMessages?: boolean;
}) {
  const authBusy = useAppStore((s) => s.syncUi.authBusy);
  const storeError = useAppStore((s) => s.syncUi.error);
  const storeMessage = useAppStore((s) => s.syncUi.message);
  const requestReset = useAppStore((s) => s.requestSyncPasswordReset);
  const completeReset = useAppStore((s) => s.completeSyncPasswordReset);
  const [email, setEmail] = useState(defaultEmail);
  const [sentEmail, setSentEmail] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const submitEmail = async (event: FormEvent) => {
    event.preventDefault();
    setLocalError(null);
    const emailError = validateEmail(email);
    if (emailError) {
      setLocalError(emailError);
      return;
    }
    await requestReset(email);
    const state = useAppStore.getState().syncUi;
    if (state.passwordResetEmail && !state.error) {
      setSentEmail(state.passwordResetEmail);
      setCode('');
      setPassword('');
      setConfirmation('');
    }
  };

  const submitReset = async (event: FormEvent) => {
    event.preventDefault();
    setLocalError(null);
    const target = sentEmail;
    if (!target) {
      setLocalError('Request a recovery code first.');
      return;
    }
    if (!code.trim()) {
      setLocalError('Enter the recovery code from your email.');
      return;
    }
    const passwordError = validatePassword(password);
    if (passwordError) {
      setLocalError(passwordError);
      return;
    }
    const confirmError = validatePasswordConfirmation(password, confirmation);
    if (confirmError) {
      setLocalError(confirmError);
      return;
    }
    await completeReset(target, code, password);
    const state = useAppStore.getState().syncUi;
    if (state.signedIn && !state.passwordResetEmail && !state.error) {
      setSentEmail(null);
      setCode('');
      setPassword('');
      setConfirmation('');
      onDone?.();
    }
  };

  const resend = async () => {
    if (!sentEmail) return;
    setLocalError(null);
    await requestReset(sentEmail);
  };

  const errorText = localError ?? (showMessages ? storeError : null);
  const messageText = showMessages && sentEmail ? storeMessage : null;

  if (!sentEmail) {
    return (
      <div className="password-reset-form">
        <h4>Reset your password</h4>
        <p className="muted small">
          We’ll email a one-time recovery code. Enter it with a new password to
          finish resetting — no redirect is needed.
        </p>
        {errorText ? (
          <p className="sync-banner sync-error" role="alert">
            {errorText}
          </p>
        ) : null}
        {messageText ? (
          <p className="sync-banner sync-message" role="status" aria-live="polite">
            {messageText}
          </p>
        ) : null}
        <form className="modal-form" onSubmit={submitEmail}>
          <label className="field-label">
            Account email
            <span className="field">
              <input
                type="email"
                name="reset-email"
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
              disabled={authBusy === 'resetRequest'}
            >
              {authBusy === 'resetRequest' ? 'Sending…' : 'Send reset code'}
            </button>
            {onCancel ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={onCancel}
              >
                Back
              </button>
            ) : null}
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="password-reset-form">
      <h4>Enter your recovery code</h4>
      <p className="muted small">
        Recovery code sent to <strong>{sentEmail}</strong>. Enter the code and
        choose a new password.
      </p>
      {errorText ? (
        <p className="sync-banner sync-error" role="alert">
          {errorText}
        </p>
      ) : null}
      {messageText ? (
        <p className="sync-banner sync-message" role="status" aria-live="polite">
          {messageText}
        </p>
      ) : null}
      <form className="modal-form" onSubmit={submitReset}>
        <label className="field-label">
          Recovery code
          <span className="field">
            <input
              type="text"
              name="reset-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="6-digit code"
              required
            />
          </span>
        </label>
        <label className="field-label">
          New password
          <span className="field">
            <input
              type="password"
              name="reset-password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </span>
        </label>
        <label className="field-label">
          Confirm new password
          <span className="field">
            <input
              type="password"
              name="reset-password-confirm"
              autoComplete="new-password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              required
            />
          </span>
        </label>
        <p className="muted small">
          Use at least 8 characters. Your password is sent only to Supabase Auth
          and is never stored by Goosh.
        </p>
        <div className="settings-inline">
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={authBusy === 'resetComplete'}
          >
            {authBusy === 'resetComplete' ? 'Resetting…' : 'Set new password'}
          </button>
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            disabled={authBusy === 'resetRequest'}
            onClick={() => void resend()}
          >
            {authBusy === 'resetRequest' ? 'Sending…' : 'Send new code'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={authBusy !== null}
            onClick={() => {
              setSentEmail(null);
              setLocalError(null);
            }}
          >
            Use a different email
          </button>
          {onCancel ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={authBusy !== null}
              onClick={onCancel}
            >
              Back
            </button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
