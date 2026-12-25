import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { Modal, ShowMore } from './ui';
import { Icon } from './Icons';

export function CollectionsManagerDialog({
  open,
  onClose,
  onSelectCollection,
}: {
  open: boolean;
  onClose: () => void;
  onSelectCollection?: (collectionId: string) => void;
}) {
  const collections = useAppStore((s) => s.collections);
  const collectionDocuments = useAppStore((s) => s.collectionDocuments);
  const documents = useAppStore((s) => s.documents);
  const createCollection = useAppStore((s) => s.createCollection);
  const renameCollection = useAppStore((s) => s.renameCollection);
  const deleteCollection = useAppStore((s) => s.deleteCollection);
  const toggleCollectionBook = useAppStore((s) => s.toggleCollectionBook);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [manageId, setManageId] = useState<string | null>(null);
  const [manageVisible, setManageVisible] = useState(50);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of collectionDocuments) {
      map.set(item.collectionId, (map.get(item.collectionId) ?? 0) + 1);
    }
    return map;
  }, [collectionDocuments]);

  const managedCollection =
    collections.find((collection) => collection.id === manageId) ?? null;

  useEffect(() => {
    setManageVisible(50);
  }, [manageId, documents.length]);

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setStatus(null);
    const result = await createCollection(newName);
    if (result) {
      setError(result || 'Could not create the collection.');
      return;
    }
    setStatus(`Created ${newName.trim()}.`);
    setNewName('');
  };

  const submitRename = async (event: FormEvent) => {
    event.preventDefault();
    if (!renamingId) return;
    setError(null);
    setStatus(null);
    const result = await renameCollection(renamingId, renameValue);
    if (result) {
      setError(result || 'Could not rename the collection.');
      return;
    }
    setStatus('Renamed collection.');
    setRenamingId(null);
    setRenameValue('');
  };

  return (
    <Modal open={open} onClose={onClose} title="Collections">
      <div className="modal-form">
        <p className="muted small">
          Organize documents into collections. Collections stay on this device and
          are not synced.
        </p>
        {status ? (
          <p className="small" role="status" aria-live="polite">
            {status}
          </p>
        ) : null}
        {error ? (
          <p className="small speech-error" role="alert">
            {error}
          </p>
        ) : null}

        {collections.length === 0 ? (
          <p className="muted small">
            No collections yet. Create one below, then add documents from a book’s
            menu or this dialog.
          </p>
        ) : (
          <div className="collection-list">
            {collections.map((collection) => {
              const count = counts.get(collection.id) ?? 0;
              const isRenaming = renamingId === collection.id;
              const isDeleting = deleteTarget === collection.id;
              return (
                <div className="collection-row" key={collection.id}>
                  {isRenaming ? (
                    <form className="inline-form" onSubmit={submitRename}>
                      <label className="sr-only" htmlFor={`rename-${collection.id}`}>
                        Collection name
                      </label>
                      <input
                        id={`rename-${collection.id}`}
                        data-autofocus
                        value={renameValue}
                        maxLength={60}
                        onChange={(event) => setRenameValue(event.target.value)}
                      />
                      <button type="submit" className="btn btn-primary btn-sm">
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setRenamingId(null)}
                      >
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <>
                      <div className="collection-row-text">
                        <strong>{collection.name}</strong>
                        <span className="muted small">
                          {count} document{count === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="collection-row-actions">
                        {onSelectCollection ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              onSelectCollection(collection.id);
                              onClose();
                            }}
                          >
                            Show {count} document{count === 1 ? '' : 's'}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          aria-label={`Manage documents in ${collection.name}`}
                          onClick={() =>
                            setManageId(manageId === collection.id ? null : collection.id)
                          }
                        >
                          Documents
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          aria-label={`Rename ${collection.name}`}
                          onClick={() => {
                            setRenamingId(collection.id);
                            setRenameValue(collection.name);
                            setError(null);
                          }}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          aria-label={`Delete ${collection.name}`}
                          onClick={() => setDeleteTarget(collection.id)}
                        >
                          Delete
                        </button>
                      </div>
                    </>
                  )}
                  {isDeleting ? (
                    <div className="collection-confirm" role="alertdialog" aria-label={`Delete ${collection.name}?`}>
                      <p className="small">
                        <strong>Delete “{collection.name}”?</strong> The collection
                        is removed from this device. Its documents stay in your
                        library with their progress and annotations unchanged.
                      </p>
                      <div className="menu-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setDeleteTarget(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => {
                            setDeleteTarget(null);
                            void deleteCollection(collection.id);
                            setStatus('Collection deleted.');
                          }}
                        >
                          Delete collection
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {managedCollection ? (
          <div className="collection-manage">
            <h3>Documents in {managedCollection.name}</h3>
            <p className="muted small">
              Check documents to add them to this collection. Membership stays on
              this device and is not synced.
            </p>
            {documents.length === 0 ? (
              <p className="muted small">Your library is empty. Import a book first.</p>
            ) : (
              <>
                <div className="collection-book-list">
                  {documents.slice(0, manageVisible).map((book) => {
                    const checked = collectionDocuments.some(
                      (item) =>
                        item.collectionId === managedCollection.id &&
                        item.documentId === book.id,
                    );
                    return (
                      <label className="checkbox-row" key={book.id}>
                        <input
                          type="checkbox"
                          name={`collection-book-${book.id}`}
                          checked={checked}
                          onChange={() =>
                            void toggleCollectionBook(managedCollection.id, book.id)
                          }
                        />
                        <span>
                          {book.title}
                          <br />
                          <span className="muted small">
                            {book.author?.trim() || 'Unknown author'}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <ShowMore
                  shown={Math.min(manageVisible, documents.length)}
                  total={documents.length}
                  onMore={() =>
                    setManageVisible((count) =>
                      Math.min(documents.length, count + 50),
                    )
                  }
                />
              </>
            )}
          </div>
        ) : null}

        <form className="modal-form" onSubmit={(event) => void submitCreate(event)}>
          <label className="field-label">
            New collection name
            <span className="field">
              <input
                id="new-collection-name"
                name="new-collection-name"
                value={newName}
                maxLength={60}
                placeholder="For example: Research, To reread"
                onChange={(event) => setNewName(event.target.value)}
              />
            </span>
          </label>
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Close
            </button>
            <button type="submit" className="btn btn-primary">
              Create collection
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}

export function QueueDialog({
  open,
  onClose,
  onOpenBook,
}: {
  open: boolean;
  onClose: () => void;
  onOpenBook?: (documentId: string) => void;
}) {
  const documents = useAppStore((s) => s.documents);
  const queue = useAppStore((s) => s.queue);
  const addQueueItem = useAppStore((s) => s.addQueueItem);
  const removeQueueItem = useAppStore((s) => s.removeQueueItem);
  const moveQueueItem = useAppStore((s) => s.moveQueueItem);
  const toast = useAppStore((s) => s.toast);
  const navigate = useNavigate();
  const [addOpen, setAddOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [addVisible, setAddVisible] = useState(50);

  const bookById = useMemo(
    () => new Map(documents.map((book) => [book.id, book])),
    [documents],
  );
  const queued = queue
    .map((item) => ({ item, book: bookById.get(item.documentId) }))
    .filter((entry): entry is { item: typeof entry.item; book: (typeof documents)[number] } =>
      Boolean(entry.book),
    );
  const sortedBooks = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return [...documents]
      .filter((book) =>
        needle
          ? `${book.title} ${book.author}`.toLowerCase().includes(needle)
          : true,
      )
      .sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()));
  }, [documents, search]);

  useEffect(() => {
    setAddVisible(50);
  }, [search, addOpen]);

  const openBook = (documentId: string) => {
    const book = bookById.get(documentId);
    if (!book) return;
    if (book.hasLocalPdf === false) {
      toast('The PDF for this book isn’t on this device. Import it from Library.', {
        tone: 'error',
      });
      return;
    }
    if (onOpenBook) {
      onClose();
      onOpenBook(documentId);
    } else {
      onClose();
      navigate(`/reader/${documentId}`);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Reading queue">
      <div className="modal-form">
        <p className="muted small">
          Up next, in order. Reorder with the up and down buttons. The queue
          stays on this device and is not synced.
        </p>
        <div className="settings-inline">
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => setAddOpen((value) => !value)}
          >
            {addOpen ? 'Done adding' : 'Add documents to queue'}
          </button>
        </div>
        {addOpen ? (
          <div className="queue-add">
            <p className="muted small">
              Check documents to add them to the end of your reading queue.
            </p>
            <label className="field-label">
              Filter documents
              <span className="field">
                <input
                  id="queue-filter-documents"
                  name="queue-filter-documents"
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search library"
                />
              </span>
            </label>
            {documents.length === 0 ? (
              <p className="muted small">Your library is empty. Import a book first.</p>
            ) : (
              <>
                <div className="collection-book-list">
                  {sortedBooks.slice(0, addVisible).map((book) => {
                    const checked = queue.some((item) => item.documentId === book.id);
                    return (
                      <label className="checkbox-row" key={book.id}>
                        <input
                          type="checkbox"
                          name={`queue-book-${book.id}`}
                          checked={checked}
                          onChange={() => {
                            if (checked) void removeQueueItem(book.id);
                            else void addQueueItem(book.id);
                          }}
                        />
                        <span>{book.title}</span>
                      </label>
                    );
                  })}
                </div>
                <ShowMore
                  shown={Math.min(addVisible, sortedBooks.length)}
                  total={sortedBooks.length}
                  onMore={() =>
                    setAddVisible((count) =>
                      Math.min(sortedBooks.length, count + 50),
                    )
                  }
                />
              </>
            )}
          </div>
        ) : null}

        {queued.length === 0 ? (
          <p className="muted small">
            Your queue is empty. Add documents from a book’s menu in Library or Home
            to plan what to read next.
          </p>
        ) : (
          <div className="queue-list">
            {queued.map(({ book }, index) => (
              <div className="queue-row" key={book.id}>
                <span className="queue-index">#{index + 1}</span>
                <div className="queue-row-text">
                  <strong>{book.title}</strong>
                  <span className="muted small">
                    {book.author?.trim() || 'Unknown author'}
                  </span>
                </div>
                <div className="queue-row-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Resume ${book.title}`}
                    onClick={() => openBook(book.id)}
                  >
                    <Icon name="book-open" size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Move ${book.title} up`}
                    disabled={index === 0}
                    onClick={() => void moveQueueItem(book.id, -1)}
                  >
                    <Icon name="back" size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn rotate-180"
                    aria-label={`Move ${book.title} down`}
                    disabled={index === queued.length - 1}
                    onClick={() => void moveQueueItem(book.id, 1)}
                  >
                    <Icon name="back" size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${book.title} from queue`}
                    onClick={() => void removeQueueItem(book.id)}
                  >
                    <Icon name="close" size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={queued.length === 0}
            onClick={() => {
              if (queued[0]) openBook(queued[0].book.id);
            }}
          >
            Resume next
          </button>
        </div>
      </div>
    </Modal>
  );
}
