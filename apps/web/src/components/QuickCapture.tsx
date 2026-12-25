/**
 * Desktop quick-capture form, in-app dialog and standalone window UI.
 * Minimal state so the Tauri quick-capture window can save a note without
 * loading the full application shell.
 */

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  clearQuickCaptureDraft,
  loadQuickCaptureDraft,
  prepareQuickCapture,
  saveQuickCapturePrepared,
  saveQuickCaptureDraft,
  type PreparedQuickCapture,
} from '../lib/quickCapture';
import {
  emitQuickCaptureSaved,
  isTauriRuntime,
  quickCaptureHideNative,
} from '../lib/platform';
import { Modal } from './ui';

type CaptureStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface QuickCaptureFormProps {
  onSave: (prepared: PreparedQuickCapture) => Promise<void>;
  onDismiss: () => void;
  onSaved?: () => void;
  now?: () => number;
  standalone?: boolean;
}

export function QuickCaptureForm({
  onSave,
  onDismiss,
  onSaved,
  now,
  standalone = false,
}: QuickCaptureFormProps) {
  const initial = loadQuickCaptureDraft();
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [tags, setTags] = useState(initial.tags);
  const [status, setStatus] = useState<CaptureStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const savedTimer = useRef<number | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    saveQuickCaptureDraft({ title, body, tags });
  }, [title, body, tags]);

  useEffect(() => {
    bodyRef.current?.focus();
    return () => {
      if (savedTimer.current !== null) {
        window.clearTimeout(savedTimer.current);
        savedTimer.current = null;
      }
    };
  }, []);

  const dismiss = () => {
    if (savedTimer.current !== null) {
      window.clearTimeout(savedTimer.current);
      savedTimer.current = null;
    }
    saveQuickCaptureDraft({ title, body, tags });
    onDismiss();
  };

  const save = async () => {
    if (status === 'saving' || status === 'saved') return;
    let prepared: PreparedQuickCapture;
    try {
      prepared = prepareQuickCapture(
        { title, body, tags },
        now ? now() : Date.now(),
      );
    } catch (validationError) {
      setStatus('error');
      setError(
        validationError instanceof Error
          ? validationError.message
          : 'Add a title or some text before saving.',
      );
      return;
    }
    setStatus('saving');
    setError(null);
    try {
      await onSave(prepared);
      setTitle('');
      setBody('');
      setTags('');
      clearQuickCaptureDraft();
      setStatus('saved');
      savedTimer.current = window.setTimeout(() => {
        savedTimer.current = null;
        setStatus('idle');
        onSaved?.();
      }, 650);
    } catch (saveError) {
      setStatus('error');
      setError(
        saveError instanceof Error && saveError.message.trim()
          ? `Couldn't save: ${saveError.message}`
          : "Couldn't save your note. Your text is still here — try again.",
      );
    }
  };

  const onKeyDownCapture = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      void save();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
  };

  const busy = status === 'saving';

  return (
    <form
      className={`quick-capture-form${standalone ? ' is-standalone' : ''}`}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDownCapture={onKeyDownCapture}
    >
      <div className="quick-capture-field">
        <label className="field-label" htmlFor="quick-capture-title">
          Title <span className="quick-capture-optional">optional</span>
        </label>
        <input
          id="quick-capture-title"
          name="title"
          type="text"
          className="quick-capture-input"
          value={title}
          maxLength={200}
          placeholder="Defaults to the first line or a dated title"
          disabled={busy || status === 'saved'}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="quick-capture-field quick-capture-body-field">
        <label className="field-label" htmlFor="quick-capture-body">
          Markdown body
        </label>
        <textarea
          ref={bodyRef}
          id="quick-capture-body"
          name="body"
          className="quick-capture-textarea"
          data-autofocus
          value={body}
          rows={standalone ? 9 : 8}
          placeholder="Write in Markdown. [[wikilinks]] and #tags work here."
          disabled={busy || status === 'saved'}
          onChange={(event) => setBody(event.target.value)}
        />
      </div>
      <div className="quick-capture-field">
        <label className="field-label" htmlFor="quick-capture-tags">
          Tags <span className="quick-capture-optional">comma or space separated</span>
        </label>
        <input
          id="quick-capture-tags"
          name="tags"
          type="text"
          className="quick-capture-input"
          value={tags}
          placeholder="ideas, reading"
          disabled={busy || status === 'saved'}
          onChange={(event) => setTags(event.target.value)}
        />
        <p className="quick-capture-hint">
          Saved to your personal library with the <code>quick-capture</code> tag.
        </p>
      </div>
      <div className="quick-capture-feedback" aria-live="polite">
        {status === 'saved' ? (
          <p className="quick-capture-saved" role="status">
            Saved
          </p>
        ) : null}
        {status === 'error' && error ? (
          <p className="quick-capture-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="quick-capture-actions">
        <span className="quick-capture-keys" aria-hidden="true">
          <kbd className="keycap">Ctrl/Cmd</kbd> <kbd className="keycap">Enter</kbd> saves ·{' '}
          <kbd className="keycap">Esc</kbd> keeps draft
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={dismiss}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-primary btn-sm"
          disabled={busy || status === 'saved'}
        >
          {status === 'saving'
            ? 'Saving…'
            : status === 'error'
              ? 'Try again'
              : 'Save note'}
        </button>
      </div>
    </form>
  );
}

export function QuickCaptureDialog({
  open,
  onClose,
  onSave,
  now,
}: {
  open: boolean;
  onClose: () => void;
  onSave: (prepared: PreparedQuickCapture) => Promise<void>;
  now?: () => number;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Quick capture">
      <div className="quick-capture-dialog">
        {open ? (
          <QuickCaptureForm
            onSave={onSave}
            onDismiss={onClose}
            onSaved={onClose}
            now={now}
          />
        ) : null}
      </div>
    </Modal>
  );
}

export function QuickCaptureStandalone({ now }: { now?: () => number } = {}) {
  const dismiss = () => {
    if (isTauriRuntime()) {
      void quickCaptureHideNative().catch(() => undefined);
      return;
    }
    if (window.history.length > 1) window.history.back();
    else window.location.assign('/library');
  };

  return (
    <main className="quick-capture-standalone">
      <header className="quick-capture-head">
        <h1>Quick capture</h1>
        <p>Saved to your personal library, offline.</p>
      </header>
      <QuickCaptureForm
        standalone
        now={now}
        onSave={async (prepared) => {
          const saved = await saveQuickCapturePrepared(prepared, {
            now: now ? now() : Date.now(),
          });
          emitQuickCaptureSaved(saved.documentId);
        }}
        onDismiss={dismiss}
        onSaved={dismiss}
      />
    </main>
  );
}
