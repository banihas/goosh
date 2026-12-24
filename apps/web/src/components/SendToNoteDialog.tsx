import { useEffect, useState, type FormEvent } from 'react';
import type { Document, Highlight } from '../types';
import { useAppStore } from '../state/store';
import { Modal } from './ui';
import { Icon } from './Icons';

export function SendToNoteDialog({
  open,
  sourceTitle,
  documentId,
  highlight,
  onClose,
  onSent,
}: {
  open: boolean;
  sourceTitle: string;
  documentId: string;
  highlight: Highlight | null;
  onClose: () => void;
  onSent: (noteDocumentId: string) => void;
}) {
  const documents = useAppStore((s) => s.documents);
  const sendHighlightToNote = useAppStore((s) => s.sendHighlightToNote);
  const notes = documents.filter(
    (item) => item.format === 'markdown' && item.id !== documentId,
  );
  const [target, setTarget] = useState('new');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (open) {
      setTarget('new');
      setSending(false);
    }
  }, [open, highlight?.id]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!highlight || sending) return;
    setSending(true);
    try {
      const noteId = await sendHighlightToNote({
        documentId,
        highlight,
        targetNoteId: target === 'new' ? null : target,
      });
      onSent(noteId);
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Send to note">
      <form className="modal-form" onSubmit={submit}>
        <p className="muted small">
          Add “{highlight?.text.slice(0, 120) ?? ''}” from {sourceTitle} as a
          blockquote with a source reference. The note stays on this device.
        </p>
        <fieldset className="note-target-options">
          <legend className="field-label">Destination</legend>
          <label className="note-target-option">
            <input
              type="radio"
              name="note-target"
              value="new"
              checked={target === 'new'}
              onChange={() => setTarget('new')}
            />
            <span>New note</span>
          </label>
          {notes.map((note: Document) => (
            <label key={note.id} className="note-target-option">
              <input
                type="radio"
                name="note-target"
                value={note.id}
                checked={target === note.id}
                onChange={() => setTarget(note.id)}
              />
              <span>Append to “{note.title || 'Untitled note'}”</span>
            </label>
          ))}
        </fieldset>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!highlight || sending}
            data-autofocus
          >
            <Icon name="note" size={16} />
            {target === 'new' ? 'Create note' : 'Append to note'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default SendToNoteDialog;
