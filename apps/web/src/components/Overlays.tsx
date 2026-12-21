import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { Icon } from './Icons';

function ToastItem({
  id,
  message,
  actionLabel,
  onAction,
  tone,
  durationMs,
}: {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  tone?: 'default' | 'error' | 'success';
  durationMs?: number;
}) {
  const dismissToast = useAppStore((s) => s.dismissToast);
  useEffect(() => {
    const timer = setTimeout(() => dismissToast(id), durationMs ?? 5000);
    return () => clearTimeout(timer);
  }, [id, durationMs, dismissToast]);

  return (
    <div className="toast" data-tone={tone ?? 'default'} role={tone === 'error' ? 'alert' : 'status'}>
      <span className="toast-message">{message}</span>
      {actionLabel && onAction ? (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            dismissToast(id);
            onAction();
          }}
        >
          {actionLabel}
        </button>
      ) : null}
      <button
        type="button"
        className="toast-close"
        aria-label="Dismiss notification"
        onClick={() => dismissToast(id)}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

export function Toasts() {
  const toasts = useAppStore((s) => s.toasts);
  return (
    <div className="toast-region" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} {...toast} />
      ))}
    </div>
  );
}

export function ImportBanner() {
  const importUi = useAppStore((s) => s.importUi);
  const cancelImport = useAppStore((s) => s.cancelImport);
  const clearImportError = useAppStore((s) => s.clearImportError);
  const location = useLocation();
  const onImportPage = location.pathname === '/import';

  if (importUi.active && !onImportPage) {
    const percent =
      importUi.total > 1
        ? Math.round((importUi.current / importUi.total) * 100)
        : importUi.stage === 'Ready'
          ? 100
          : Math.min(80, Math.max(15, importUi.stage.length * 3));
    return (
      <div className="import-banner" role="status" aria-live="polite">
        <div className="import-banner-text">
          <span>
            Importing {importUi.fileName || 'PDF'}
            {importUi.stage ? ` — ${importUi.stage}` : ''}
          </span>
          <span className="import-banner-sub">
            {importUi.total > 1
              ? `Step ${Math.min(importUi.current, importUi.total)} of ${importUi.total}`
              : 'Reading the file on this device'}
          </span>
          <div
            className="import-progress"
            role="progressbar"
            aria-label="Import progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div className="import-progress-fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={cancelImport}
        >
          Cancel
        </button>
      </div>
    );
  }

  if (importUi.error && !onImportPage) {
    return (
      <div className="import-banner" role="alert">
        <Icon name="alert" size={20} />
        <div className="import-banner-text">
          <span>{importUi.error.title}</span>
          <span className="import-banner-sub">{importUi.error.message}</span>
        </div>
        <Link to="/import" className="btn btn-primary btn-sm" onClick={clearImportError}>
          Import options
        </Link>
        <button
          type="button"
          className="icon-btn"
          aria-label="Dismiss import error"
          onClick={clearImportError}
        >
          <Icon name="close" size={18} />
        </button>
      </div>
    );
  }

  return null;
}
