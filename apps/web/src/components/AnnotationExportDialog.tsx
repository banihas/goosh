import { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../state/store';
import type { Document } from '../types';
import {
  ALL_EXPORT_SECTIONS,
  ANNOTATION_FORMATS,
  annotationExportFileName,
  buildAnnotationExportData,
  downloadTextFile,
  serializeAnnotations,
  type AnnotationExportFormat,
  type AnnotationExportSections,
} from '../lib/annotations';
import { Modal, Switch } from './ui';
import { Icon } from './Icons';

export function AnnotationExportDialog({
  open,
  onClose,
  initialBookId = null,
}: {
  open: boolean;
  onClose: () => void;
  initialBookId?: string | null;
}) {
  const documents = useAppStore((s) => s.documents);
  const details = useAppStore((s) => s.details);
  const loadDocumentDetails = useAppStore((s) => s.loadDocumentDetails);
  const toast = useAppStore((s) => s.toast);
  const [selectedId, setSelectedId] = useState<string | null>(initialBookId);
  const [format, setFormat] = useState<AnnotationExportFormat>('markdown');
  const [sections, setSections] = useState<AnnotationExportSections>({
    ...ALL_EXPORT_SECTIONS,
  });
  const [exportedAt, setExportedAt] = useState(() => Date.now());
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedId(initialBookId ?? null);
    setFormat('markdown');
    setSections({ ...ALL_EXPORT_SECTIONS });
    setExportedAt(Date.now());
    setWorking(false);
  }, [open, initialBookId]);

  const selectedBook: Document | null =
    documents.find((book) => book.id === selectedId) ?? null;

  useEffect(() => {
    if (!open || !selectedBook) return;
    if (details?.documentId !== selectedBook.id) {
      void loadDocumentDetails(selectedBook.id);
    }
  }, [open, selectedBook, details?.documentId, loadDocumentDetails]);

  const bookDetails = selectedBook && details?.documentId === selectedBook.id ? details : null;
  const exportData = useMemo(() => {
    if (!selectedBook || !bookDetails) return null;
    return buildAnnotationExportData(selectedBook, bookDetails, exportedAt);
  }, [selectedBook, bookDetails, exportedAt]);

  const hasSelection =
    sections.includeHighlights ||
    sections.includeNotes ||
    sections.includeBookmarks ||
    sections.includePositions;
  const serialized = exportData
    ? hasSelection
      ? serializeAnnotations(exportData, format, sections)
      : ''
    : '';

  const copy = async () => {
    if (!exportData || !hasSelection) return;
    try {
      await navigator.clipboard.writeText(serialized);
      toast('Annotations copied to clipboard.', { tone: 'success' });
    } catch {
      toast('Could not copy annotations.', { tone: 'error' });
    }
  };

  const save = async () => {
    if (!exportData || !selectedBook || !hasSelection) return;
    setWorking(true);
    try {
      const fileName = annotationExportFileName(exportData.bookTitle, format);
      const saved = await downloadTextFile(
        fileName,
        serialized,
        ANNOTATION_FORMATS[format].mimeType,
      );
      if (saved) toast(`Saved ${fileName}.`, { tone: 'success' });
    } catch {
      toast('Could not save the file. Try Copy to clipboard instead.', {
        tone: 'error',
      });
    } finally {
      setWorking(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Export annotations">
      {!selectedBook ? (
        <div className="modal-form">
          <p className="muted small">
            Choose a book. Exports are created locally as Markdown, plain text,
            HTML, or JSON.
          </p>
          {documents.length === 0 ? (
            <p className="muted small">
              Your library is empty. Import a PDF first.
            </p>
          ) : (
            <div className="export-book-list">
              {documents.map((book) => (
                <button
                  key={book.id}
                  type="button"
                  className="export-book-row"
                  onClick={() => {
                    setSelectedId(book.id);
                    setExportedAt(Date.now());
                  }}
                >
                  <span>
                    <strong>{book.title}</strong>
                    <br />
                    <span className="muted small">
                      {book.author?.trim() || 'Unknown author'}
                    </span>
                  </span>
                  <Icon name="forward" size={16} />
                </button>
              ))}
            </div>
          )}
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      ) : !bookDetails || !exportData ? (
        <div className="modal-form">
          <p className="muted small" role="status">
            Loading annotations…
          </p>
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      ) : (
        <div className="modal-form">
          <p className="muted small">
            {selectedBook.title} · Choose a local export format and sections.
            Nothing is uploaded.
          </p>
          <div className="segmented" role="group" aria-label="Export format">
            {(Object.keys(ANNOTATION_FORMATS) as AnnotationExportFormat[]).map(
              (key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={format === key}
                  onClick={() => setFormat(key)}
                >
                  {ANNOTATION_FORMATS[key].label}
                </button>
              ),
            )}
          </div>
          <div className="export-section-list">
            <Switch
              label={`Highlights (${exportData.highlights.length})`}
              checked={sections.includeHighlights}
              onChange={(checked) =>
                setSections((prev) => ({ ...prev, includeHighlights: checked }))
              }
            />
            <Switch
              label={`Notes (${exportData.notes.length})`}
              checked={sections.includeNotes}
              onChange={(checked) =>
                setSections((prev) => ({ ...prev, includeNotes: checked }))
              }
            />
            <Switch
              label={`Bookmarks (${exportData.bookmarks.length})`}
              checked={sections.includeBookmarks}
              onChange={(checked) =>
                setSections((prev) => ({ ...prev, includeBookmarks: checked }))
              }
            />
            <Switch
              label="Reading & listening positions"
              checked={sections.includePositions}
              onChange={(checked) =>
                setSections((prev) => ({ ...prev, includePositions: checked }))
              }
            />
          </div>
          <div>
            <span className="field-label">Preview</span>
            <pre className="export-preview">
              {hasSelection
                ? serialized
                : 'Choose at least one section to export.'}
            </pre>
          </div>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setSelectedId(null);
              }}
            >
              Choose another book
            </button>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              className="btn btn-tonal"
              disabled={!hasSelection || working}
              onClick={() => void copy()}
            >
              Copy
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!hasSelection || working}
              onClick={save}
            >
              {working ? 'Working…' : 'Save file'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
