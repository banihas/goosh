import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Document, NoteSourceRef } from '../types';
import { useAppStore } from '../state/store';
import {
  countNoteWords,
  deriveNoteTitle,
  noteSourceHref,
} from '../lib/notes';
import { useMediaQuery } from '../lib/useMediaQuery';
import { Icon } from '../components/Icons';
import { MarkdownPreview } from '../components/MarkdownPreview';
import { NoteMarkdownEditor } from '../components/NoteMarkdownEditor';
import { Modal } from '../components/ui';

type ViewMode = 'edit' | 'split' | 'preview';
type SaveStatus = 'saved' | 'unsaved' | 'saving' | 'error';

interface NoteSnapshot {
  title: string;
  content: string;
  tags: string;
}

function tagsToInput(tags: string[]): string {
  return tags.join(', ');
}

function inputToTags(value: string): string[] {
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function NotePage() {
  const { documentId } = useParams<{ documentId: string }>();
  const documents = useAppStore((s) => s.documents);
  const saveNote = useAppStore((s) => s.saveNote);
  const deleteDocument = useAppStore((s) => s.deleteDocument);
  const wide = useMediaQuery('(min-width: 980px)');

  const navigate = useNavigate();
  const noteDocument = documents.find((item) => item.id === documentId) ?? null;
  const note: Document | null =
    noteDocument && noteDocument.format === 'markdown' ? noteDocument : null;

  const [title, setTitle] = useState(note?.title ?? '');
  const [content, setContent] = useState(note?.content ?? '');
  const [tagsInput, setTagsInput] = useState(tagsToInput(note?.tags ?? []));
  const [mode, setMode] = useState<ViewMode>(() => (wide ? 'split' : 'edit'));
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loadedId, setLoadedId] = useState<string | null>(null);

  const savedRef = useRef<NoteSnapshot>({
    title: note?.title ?? '',
    content: note?.content ?? '',
    tags: tagsToInput(note?.tags ?? []),
  });
  const latestRef = useRef<NoteSnapshot>({
    title,
    content,
    tags: tagsInput,
  });
  latestRef.current = { title, content, tags: tagsInput };
  const savingRef = useRef<Promise<void> | null>(null);
  const deletedRef = useRef(false);

  useEffect(() => {
    if (!note || loadedId === note.id) return;
    const next: NoteSnapshot = {
      title: note.title,
      content: note.content ?? '',
      tags: tagsToInput(note.tags),
    };
    setTitle(next.title);
    setContent(next.content);
    setTagsInput(next.tags);
    savedRef.current = next;
    latestRef.current = next;
    setStatus('saved');
    setLoadedId(note.id);
  }, [note, loadedId]);

  const flushSave = useCallback(async () => {
    if (deletedRef.current || !note || !documentId) return;
    const current = latestRef.current;
    const saved = savedRef.current;
    if (
      current.title === saved.title &&
      current.content === saved.content &&
      current.tags === saved.tags
    ) {
      return;
    }
    if (savingRef.current) {
      await savingRef.current;
    }
    const snapshot = { ...latestRef.current };
    if (
      snapshot.title === savedRef.current.title &&
      snapshot.content === savedRef.current.content &&
      snapshot.tags === savedRef.current.tags
    ) {
      return;
    }
    const nextTitle =
      snapshot.title.trim() ||
      deriveNoteTitle(snapshot.content) ||
      'Untitled note';
    savedRef.current = snapshot;
    setStatus('saving');
    const task = saveNote(documentId, {
      title: nextTitle,
      content: snapshot.content,
      tags: inputToTags(snapshot.tags),
    })
      .then(() => {
        const latest = latestRef.current;
        if (
          latest.title === snapshot.title &&
          latest.content === snapshot.content &&
          latest.tags === snapshot.tags
        ) {
          setStatus('saved');
        } else {
          setStatus('unsaved');
        }
      })
      .catch(() => {
        savedRef.current = saved;
        setStatus('error');
      })
      .finally(() => {
        savingRef.current = null;
      });
    savingRef.current = task;
    await task;
  }, [documentId, note, saveNote]);

  useEffect(() => {
    if (!note || loadedId !== note.id) return;
    const current = { title, content, tags: tagsInput };
    const saved = savedRef.current;
    if (
      current.title === saved.title &&
      current.content === saved.content &&
      current.tags === saved.tags
    ) {
      return;
    }
    setStatus('unsaved');
    const timer = window.setTimeout(() => {
      void flushSave();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [title, content, tagsInput, note, loadedId, flushSave]);

  const dirty = status === 'unsaved' || status === 'saving';

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const onHide = () => {
      if (window.document.visibilityState === 'hidden') void flushSave();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onHide);
    window.document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onHide);
      window.document.removeEventListener('visibilitychange', onHide);
    };
  }, [dirty, flushSave]);

  useEffect(
    () => () => {
      void flushSave();
    },
    [flushSave],
  );

  const wordCount = useMemo(() => countNoteWords(content), [content]);
  const sourceRefs: NoteSourceRef[] = note?.sourceRefs ?? [];

  if (!noteDocument) {
    return (
      <div className="page note-page">
        <div className="empty-state">
          <Icon name="note" size={28} />
          <h1>Note not found</h1>
          <p>This note is not in your local library.</p>
          <div className="empty-actions">
            <Link to="/library" className="btn btn-primary">
              Back to Library
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!note) {
    return (
      <div className="page note-page">
        <div className="empty-state">
          <Icon name="book-open" size={28} />
          <h1>This document is not a note</h1>
          <p>Open it in the reader instead.</p>
          <div className="empty-actions">
            <Link to={`/reader/${noteDocument.id}`} className="btn btn-primary">
              Open document
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const statusLabel =
    status === 'saving'
      ? 'Saving…'
      : status === 'unsaved'
        ? 'Unsaved changes'
        : status === 'error'
          ? 'Could not save — retrying on next edit'
          : 'Saved locally';

  const handleTitleBlur = () => {
    if (title.trim()) return;
    const derived = deriveNoteTitle(content) || 'Untitled note';
    setTitle(derived);
  };

  return (
    <div className="page note-page">
      <header className="note-head">
        <div className="note-head-top">
          <Link to="/library" className="link-btn note-back">
            <Icon name="arrow-left" size={14} />
            Library
          </Link>
          <span className="format-badge">Markdown note</span>
          <span className="note-status" aria-live="polite" data-status={status}>
            {statusLabel}
          </span>
        </div>
        <label className="note-title-label" htmlFor="note-title">
          <span className="sr-only">Note title</span>
          <input
            id="note-title"
            name="note-title"
            className="note-title-input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onBlur={handleTitleBlur}
            placeholder="Untitled note"
            maxLength={200}
          />
        </label>
        <div className="note-meta-row">
          <span className="muted small">
            {wordCount} word{wordCount === 1 ? '' : 's'}
          </span>
          <label className="note-tags-field" htmlFor="note-tags">
            <span className="sr-only">Tags</span>
            <input
              id="note-tags"
              name="note-tags"
              value={tagsInput}
              onChange={(event) => setTagsInput(event.target.value)}
              placeholder="Tags, comma separated"
              maxLength={240}
            />
          </label>
          <div
            className="note-view-toggle segmented"
            role="group"
            aria-label="Note view mode"
          >
            {(
              [
                ['edit', 'Write'],
                ['split', 'Split'],
                ['preview', 'Preview'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="chip"
                aria-pressed={mode === value}
                onClick={() => setMode(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm note-delete-btn"
            onClick={() => setConfirmDelete(true)}
          >
            <Icon name="trash" size={14} />
            Delete
          </button>
        </div>
      </header>

      {sourceRefs.length > 0 ? (
        <section className="note-sources" aria-label="Passage sources">
          <h2 className="note-sources-title">Sources</h2>
          <ul className="note-source-list">
            {sourceRefs.map((ref, index) => {
              const source = documents.find((item) => item.id === ref.documentId);
              return (
                <li key={`${ref.documentId}-${ref.paragraphId}-${index}`} className="note-source-item">
                  <span>
                    {source ? source.title : 'Source document not in library'}
                    {ref.page ? ` · p. ${ref.page}` : ''}
                  </span>
                  {source ? (
                    <Link
                      to={noteSourceHref(ref)}
                      className="btn btn-tonal btn-sm"
                      aria-label={`Open source in ${source.title} at page ${ref.page ?? 'the passage'}`}
                    >
                      <Icon name="book-open" size={14} />
                      Open source
                    </Link>
                  ) : (
                    <span className="muted small">Source unavailable</span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div className={`note-workspace mode-${mode}`} data-mode={mode}>
        {mode !== 'preview' ? (
          <section className="note-pane note-pane-editor" aria-label="Markdown editor">
            <h2 className="sr-only">Edit note</h2>
            <NoteMarkdownEditor
              value={content}
              onChange={setContent}
              label={`Markdown editor for ${title || 'note'}`}
            />
          </section>
        ) : null}
        {mode !== 'edit' ? (
          <section className="note-pane note-pane-preview" aria-label="Rendered preview">
            <h2 className="sr-only">Preview</h2>
            <MarkdownPreview markdown={content} />
          </section>
        ) : null}
      </div>

      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete note"
      >
        <div className="modal-form">
          <p>
            Delete “{note.title || 'Untitled note'}” from this device? This
            removes the note and its saved sources.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setConfirmDelete(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              data-autofocus
              onClick={() => {
                deletedRef.current = true;
                setConfirmDelete(false);
                void deleteDocument(note.id).then(() => {
                  navigate('/library');
                });
              }}
            >
              Delete note
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default NotePage;
