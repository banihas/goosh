import { useEffect, useState, type FormEvent } from 'react';
import type { Book } from '../types';
import { useAppStore } from '../state/store';
import { Modal } from './ui';

export function BookMetadataDialog({
  book,
  open,
  onClose,
}: {
  book: Book | null;
  open: boolean;
  onClose: () => void;
}) {
  const updateBookMetadata = useAppStore((s) => s.updateBookMetadata);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [collection, setCollection] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!book || !open) return;
    setTitle(book.title);
    setAuthor(book.author);
    setDescription(book.description);
    setTags(book.tags.join(', '));
    setCollection(book.collection ?? '');
  }, [book, open]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!book || saving) return;
    setSaving(true);
    try {
      await updateBookMetadata(book.id, {
        title: title.trim() || book.title,
        author: author.trim() || 'Unknown author',
        description: description.trim(),
        tags: tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        collection: collection.trim() ? collection.trim() : null,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Edit book details">
      <form className="modal-form" onSubmit={submit}>
        <label className="field-label">
          Title
          <span className="field">
            <input
              data-autofocus
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
              maxLength={200}
            />
          </span>
        </label>
        <label className="field-label">
          Author
          <span className="field">
            <input
              value={author}
              onChange={(event) => setAuthor(event.target.value)}
              maxLength={200}
            />
          </span>
        </label>
        <label className="field-label">
          Description
          <span className="field">
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={3}
              maxLength={1200}
            />
          </span>
        </label>
        <label className="field-label">
          Tags
          <span className="field-hint">Comma separated, e.g. research, essays</span>
          <span className="field">
            <input
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              placeholder="research, essays"
            />
          </span>
        </label>
        <label className="field-label">
          Collection
          <span className="field">
            <input
              value={collection}
              onChange={(event) => setCollection(event.target.value)}
              placeholder="Reading room"
              maxLength={120}
            />
          </span>
        </label>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save details'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
