import { useEffect, useState, type FormEvent } from 'react';
import type { Document } from '../types';
import { useAppStore } from '../state/store';
import { Modal } from './ui';

export function BookMetadataDialog({
  book,
  open,
  onClose,
}: {
  book: Document | null;
  open: boolean;
  onClose: () => void;
}) {
  const updateDocumentMetadata = useAppStore((s) => s.updateDocumentMetadata);
  const collections = useAppStore((s) => s.collections);
  const collectionDocuments = useAppStore((s) => s.collectionDocuments);
  const setBookCollections = useAppStore((s) => s.setBookCollections);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [collection, setCollection] = useState('');
  const [collectionIds, setCollectionIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!book || !open) return;
    setTitle(book.title);
    setAuthor(book.author);
    setDescription(book.description);
    setTags(book.tags.join(', '));
    setCollection(book.collection ?? '');
    setCollectionIds(
      collectionDocuments
        .filter((entry) => entry.documentId === book.id)
        .map((entry) => entry.collectionId),
    );
  }, [book, open, collectionDocuments]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!book || saving) return;
    setSaving(true);
    try {
      await updateDocumentMetadata(book.id, {
        title: title.trim() || book.title,
        author:
          author.trim() ||
          (book.format === 'markdown' || book.pageCount === 0
            ? ''
            : 'Unknown author'),
        description: description.trim(),
        tags: tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        collection: collection.trim() ? collection.trim() : null,
      });
      await setBookCollections(book.id, collectionIds);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={
        book?.format === 'markdown'
          ? 'Edit note details'
          : book?.format === 'pdf'
            ? 'Edit book details'
            : 'Edit document details'
      }>
      <form className="modal-form" onSubmit={submit}>
        <label className="field-label">
          Title
          <span className="field">
            <input
              id="book-title"
              name="book-title"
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
              id="book-author"
              name="book-author"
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
              id="book-description"
              name="book-description"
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
              id="book-tags"
              name="book-tags"
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              placeholder="research, essays"
            />
          </span>
        </label>
        <label className="field-label">
          Collection label
          <span className="field-hint">Shown on cards and searchable in Library.</span>
          <span className="field">
            <input
              id="book-collection-label"
              name="book-collection-label"
              value={collection}
              onChange={(event) => setCollection(event.target.value)}
              placeholder="Reading room"
              maxLength={120}
            />
          </span>
        </label>
        {collections.length > 0 ? (
          <fieldset className="collection-picker">
            <legend>Collections</legend>
            <p className="field-hint">
              Collections stay on this device and are not synced.
            </p>
            {collections.map((item) => {
              const checked = collectionIds.includes(item.id);
              return (
                <label className="checkbox-row" key={item.id}>
                  <input
                    type="checkbox"
                    name={`book-collection-${item.id}`}
                    checked={checked}
                    onChange={(event) =>
                      setCollectionIds((prev) =>
                        event.target.checked
                          ? [...prev, item.id]
                          : prev.filter((id) => id !== item.id),
                      )
                    }
                  />
                  <span>{item.name}</span>
                </label>
              );
            })}
          </fieldset>
        ) : null}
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
