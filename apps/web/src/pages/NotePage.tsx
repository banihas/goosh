import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import type { Document, NoteSourceRef } from '../types';
import { useAppStore } from '../state/store';
import {
  countNoteWords,
  deriveNoteTitle,
  noteSourceHref,
} from '../lib/notes';
import { getChapters, getDocument } from '../lib/storage';
import { normalizeKnowledgeKey } from '../lib/knowledge/normalize';
import { inlineTagsForDocument } from '../lib/knowledge/tags';
import { useMediaQuery } from '../lib/useMediaQuery';
import { Icon } from '../components/Icons';
import {
  MarkdownPreview,
  type WikilinkOpenEvent,
} from '../components/MarkdownPreview';
import { NoteMarkdownEditor } from '../components/NoteMarkdownEditor';
import { BacklinksPanel } from '../components/BacklinksPanel';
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
  const [searchParams] = useSearchParams();
  const anchorBlock = searchParams.get('block');
  const anchorHeading = searchParams.get('heading');
  const previewPaneRef = useRef<HTMLElement>(null);
  const [anchorNotice, setAnchorNotice] = useState<string | null>(null);
  const noteDocument = documents.find((item) => item.id === documentId) ?? null;
  const [loadedNote, setLoadedNote] = useState<Document | null>(null);
  const metadataNoteId = noteDocument?.id;
  const metadataNoteFormat = noteDocument?.format;
  const metadataNoteUpdatedAt = noteDocument?.updatedAt;
  const metadataNoteHasContent = noteDocument?.content !== undefined;

  useEffect(() => {
    if (!metadataNoteId || metadataNoteFormat !== 'markdown') {
      setLoadedNote(null);
      return;
    }
    if (metadataNoteHasContent && noteDocument) {
      setLoadedNote(noteDocument);
      return;
    }
    let cancelled = false;
    void getDocument(metadataNoteId).then((full) => {
      if (!cancelled) setLoadedNote(full ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [
    metadataNoteId,
    metadataNoteFormat,
    metadataNoteUpdatedAt,
    metadataNoteHasContent,
    noteDocument,
  ]);

  const note: Document | null =
    noteDocument && noteDocument.format === 'markdown'
      ? noteDocument.content !== undefined
        ? noteDocument
        : loadedNote && loadedNote.id === noteDocument.id
          ? loadedNote
          : null
      : null;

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
  const inlineTags = useMemo(
    () => inlineTagsForDocument({ format: 'markdown', content }),
    [content],
  );
  const sourceRefs: NoteSourceRef[] = note?.sourceRefs ?? [];

  useEffect(() => {
    if ((anchorBlock || anchorHeading) && mode === 'edit') {
      setMode('preview');
    }
  }, [anchorBlock, anchorHeading, mode]);

  useEffect(() => {
    if (!anchorBlock && !anchorHeading) {
      setAnchorNotice(null);
      return;
    }
    if (mode === 'edit') return;
    const pane = previewPaneRef.current;
    if (!pane) return;
    const frame = window.requestAnimationFrame(() => {
      for (const previous of pane.querySelectorAll('.md-anchor-target')) {
        previous.classList.remove('md-anchor-target');
      }
      let target: HTMLElement | null = null;
      if (anchorBlock) {
        target =
          Array.from(pane.querySelectorAll<HTMLElement>('[data-block-id]')).find(
            (element) => element.getAttribute('data-block-id') === anchorBlock,
          ) ?? null;
      } else if (anchorHeading) {
        const wanted = normalizeKnowledgeKey(anchorHeading);
        target =
          Array.from(
            pane.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'),
          ).find(
            (element) =>
              normalizeKnowledgeKey(element.textContent ?? '') === wanted,
          ) ?? null;
      }
      if (!target) {
        setAnchorNotice(
          anchorBlock
            ? `Block “${anchorBlock}” wasn’t found in this note.`
            : `Heading “${anchorHeading}” wasn’t found in this note.`,
        );
        return;
      }
      setAnchorNotice(null);
      target.classList.add('md-anchor-target');
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({
        block: 'center',
        behavior: reduceMotion ? 'auto' : 'smooth',
      });
      target.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [anchorBlock, anchorHeading, mode, content, loadedId]);

  const handleOpenWikilink = useCallback(
    async (event: WikilinkOpenEvent) => {
      const { token, resolution, anchorFound } = event;
      const target = resolution.documentId
        ? documents.find((item) => item.id === resolution.documentId)
        : undefined;
      if (!target) return;
      if (!anchorFound) {
        useAppStore.getState().toast(
          `Anchor not found in “${target.title}”`,
        );
      }
      const params = new URLSearchParams();
      if (token.heading) params.set('heading', token.heading);
      if (token.blockId) params.set('block', token.blockId);
      if (target.format === 'markdown') {
        const query = params.toString();
        navigate(
          `/note/${encodeURIComponent(target.id)}${query ? `?${query}` : ''}`,
        );
        return;
      }
      if (token.heading || token.blockId) {
        const chapters = await getChapters(target.id).catch(() => []);
        const chapter = token.heading
          ? chapters.find(
              (item) =>
                normalizeKnowledgeKey(item.title) ===
                normalizeKnowledgeKey(token.heading ?? ''),
            )
          : undefined;
        const paragraphMatch = token.blockId
          ? chapters
              .flatMap((chapterItem) =>
                chapterItem.paragraphs.map((paragraph) => ({
                  paragraph,
                  chapter: chapterItem,
                })),
              )
              .find(({ paragraph }) => paragraph.blockId === token.blockId)
          : undefined;
        const targetChapter = chapter ?? paragraphMatch?.chapter;
        if (targetChapter) {
          params.delete('heading');
          params.delete('block');
          params.set('chapter', targetChapter.id);
          if (paragraphMatch) params.set('paragraph', paragraphMatch.paragraph.id);
          navigate(`/reader/${encodeURIComponent(target.id)}?${params.toString()}`);
          return;
        }
      }
      navigate(`/reader/${encodeURIComponent(target.id)}`);
    },
    [documents, navigate],
  );

  const handleCreateWikilink = useCallback(
    async (target: string) => {
      const createdId = await useAppStore
        .getState()
        .createNote({ title: target });
      navigate(`/note/${encodeURIComponent(createdId)}`);
    },
    [navigate],
  );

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
    if (noteDocument.format === 'markdown') {
      return (
        <div className="page note-page">
          <div className="empty-state" role="status" aria-live="polite">
            <Icon name="note" size={28} />
            <h1>Opening note…</h1>
            <p>Loading the note from this device.</p>
          </div>
        </div>
      );
    }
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
          {inlineTags.length > 0 ? (
            <span className="note-inline-tags" aria-label="Inline tags in note">
              {inlineTags.map((tag) => (
                <span key={tag} className="note-inline-tag">
                  #{tag}
                </span>
              ))}
            </span>
          ) : null}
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

      {anchorNotice ? (
        <p className="note-anchor-notice" role="status">
          {anchorNotice}
        </p>
      ) : null}
      <div className={`note-workspace mode-${mode}`} data-mode={mode}>
        {mode !== 'preview' ? (
          <section className="note-pane note-pane-editor" aria-label="Markdown editor">
            <h2 className="sr-only">Edit note</h2>
            <NoteMarkdownEditor
              value={content}
              onChange={setContent}
              label={`Markdown editor for ${title || 'note'}`}
              documents={documents}
            />
          </section>
        ) : null}
        {mode !== 'edit' ? (
          <section
            ref={previewPaneRef}
            className="note-pane note-pane-preview"
            aria-label="Rendered preview"
          >
            <h2 className="sr-only">Preview</h2>
            <MarkdownPreview
              markdown={content}
              documents={documents}
              onOpenWikilink={(event) => void handleOpenWikilink(event)}
              onCreateWikilink={(target) => void handleCreateWikilink(target)}
            />
          </section>
        ) : null}
      </div>

      <BacklinksPanel documentId={note.id} />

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
