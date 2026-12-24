import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../state/store';
import { formatCacheBytes } from '../lib/tts/audioCache';
import {
  parseBackupJson,
  type BackupFile,
  type BackupRestoreResult,
} from '../lib/backup';
import { downloadTextFile } from '../lib/annotations';
import { isTauriRuntime, pickBackupFile } from '../lib/platform';
import { Modal } from './ui';
import { Icon } from './Icons';
import { AnnotationExportDialog } from './AnnotationExportDialog';

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) {
    return `${Math.max(0, Math.round(bytes || 0))} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function DataSettings() {
  const documents = useAppStore((s) => s.documents);
  const speech = useAppStore((s) => s.speech);
  const syncUi = useAppStore((s) => s.syncUi);
  const exportBackup = useAppStore((s) => s.exportBackup);
  const applyBackup = useAppStore((s) => s.applyBackup);
  const removeAllData = useAppStore((s) => s.removeAllData);
  const deleteDocument = useAppStore((s) => s.deleteDocument);
  const clearNarrationCacheAction = useAppStore((s) => s.clearNarrationCacheAction);
  const toast = useAppStore((s) => s.toast);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [storageEstimate, setStorageEstimate] = useState<number | null>(null);
  const [importErrors, setImportErrors] = useState<string[] | null>(null);
  const [pendingBackup, setPendingBackup] = useState<BackupFile | null>(null);
  const [removeAllOpen, setRemoveAllOpen] = useState(false);
  const [removeBooksOpen, setRemoveBooksOpen] = useState(false);
  const [clearCacheOpen, setClearCacheOpen] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return;
    void navigator.storage
      .estimate()
      .then((value) => setStorageEstimate(value.usage ?? null))
      .catch(() => undefined);
  }, [documents.length, speech.cacheBytes]);

  const summary = useMemo(() => {
    const pdfBytes = documents.reduce((sum, book) => sum + (book.sizeBytes || 0), 0);
    const localBooks = documents.filter((book) => book.hasLocalPdf !== false).length;
    const coverBytes = documents.reduce(
      (sum, book) => sum + (book.coverDataUrl?.length ?? 0),
      0,
    );
    const ttsEntries = speech.cacheByBook.reduce(
      (sum, entry) => sum + entry.clipCount,
      0,
    );
    const total = pdfBytes + coverBytes + speech.cacheBytes;
    return {
      booksCount: documents.length,
      localBooks,
      pdfBytes,
      coverBytes,
      ttsEntries,
      total,
    };
  }, [documents, speech.cacheByBook, speech.cacheBytes]);

  const doExport = async () => {
    try {
      const { json, fileName } = await exportBackup();
      const saved = await downloadTextFile(fileName, json, 'application/json');
      if (!saved) return;
      toast(
        `Backup saved as ${fileName}. It contains no PDFs or API keys.`,
        { tone: 'success' },
      );
    } catch {
      toast('Could not save the backup. Try again.', { tone: 'error' });
    }
  };

  const chooseBackupFile = async () => {
    if (!isTauriRuntime()) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const file = await pickBackupFile();
      await handleBackupFile(file);
    } catch {
      setImportErrors(['Could not open that file. Choose a Goosh backup JSON file.']);
    }
  };

  const handleBackupFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseBackupJson(text);
      if (!parsed.ok) {
        setImportErrors(parsed.errors.slice(0, 5));
        setPendingBackup(null);
        return;
      }
      setImportErrors(null);
      setPendingBackup(parsed.backup);
    } catch {
      setImportErrors([
        'Could not read that file. Choose a Goosh backup JSON file.',
      ]);
    }
  };

  const confirmRestore = async () => {
    if (!pendingBackup || working) return;
    setWorking(true);
    try {
      const backup = pendingBackup;
      setPendingBackup(null);
      const result: BackupRestoreResult = await applyBackup(backup);
      const s = result.summary;
      toast(
        `Backup restored: ${s.booksAdded} added, ${s.booksUpdated} updated, ${s.highlights} highlights, ${s.notes} notes, ${s.bookmarks} bookmarks.`,
        { tone: 'success' },
      );
    } catch {
      toast('Could not restore the backup. Your local data was left unchanged.', {
        tone: 'error',
      });
    } finally {
      setWorking(false);
    }
  };

  const backupCounts = useMemo(() => {
    if (!pendingBackup) return null;
    const d = pendingBackup.data;
    return {
      books: d.books.length,
      readingPositions: d.readingPositions.length,
      listeningPositions: d.listeningPositions.length,
      highlights: d.highlights.length,
      notes: d.notes.length,
      bookmarks: d.bookmarks.length,
      collections: d.collections.length,
      collectionDocuments: d.collectionBooks.length,
      queue: d.readingQueue.length,
      settings: Boolean(
        d.settings.readerJson ||
          d.settings.ttsJson ||
          d.settings.textFilterJson ||
          d.settings.libraryJson,
      ),
    };
  }, [pendingBackup]);

  const removeAllBooks = async () => {
    if (working) return;
    setWorking(true);
    try {
      const ids = documents.map((book) => book.id);
      for (const id of ids) {
        await deleteDocument(id);
      }
      toast(
        ids.length === 1 ? 'Document removed.' : 'All documents removed from this device.',
        { tone: 'success' },
      );
    } finally {
      setWorking(false);
      setRemoveBooksOpen(false);
    }
  };

  return (
    <div className="data-settings">
      <p className="panel-note">
        Goosh stores everything on this device. Files, extracted text,
        annotations, collections, queue, and caches stay local unless you
        explicitly sync metadata, progress, highlights, covers, and preferences
        with your own account.
      </p>

      <section className="reader-panel-section" aria-labelledby="storage-summary-title">
        <h2 id="storage-summary-title" className="settings-h2">
          Storage summary
        </h2>
        <div className="storage-rows">
          <div className="storage-row">
            <span>Documents in library</span>
            <strong>{summary.booksCount}</strong>
          </div>
          <div className="storage-row">
            <span>PDFs stored on this device</span>
            <strong>
              {summary.localBooks} · {formatStorageBytes(summary.pdfBytes)}
            </strong>
          </div>
          <div className="storage-row">
            <span>Covers &amp; figures</span>
            <strong>{formatStorageBytes(summary.coverBytes)}</strong>
          </div>
          <div className="storage-row">
            <span>
              Narration cache ({summary.ttsEntries} clip
              {summary.ttsEntries === 1 ? '' : 's'})
            </span>
            <strong>{formatCacheBytes(speech.cacheBytes)}</strong>
          </div>
          <div className="storage-row storage-total">
            <span>Estimated local data</span>
            <strong>{formatStorageBytes(summary.total)}</strong>
          </div>
          {storageEstimate !== null ? (
            <div className="storage-row">
              <span>Browser storage estimate (all sites data)</span>
              <strong>{formatStorageBytes(storageEstimate)}</strong>
            </div>
          ) : null}
        </div>
      </section>

      <section className="reader-panel-section" aria-labelledby="backup-title">
        <h2 id="backup-title" className="settings-h2">
          Backup &amp; restore
        </h2>
        <p className="muted small">
          Backups are versioned JSON with library metadata, annotations,
          collections, queue, and settings. PDF files, caches, and API keys are
          never included.
        </p>
        <div className="settings-inline">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void doExport()}
          >
            <Icon name="upload" size={16} />
            Back up library
          </button>
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => void chooseBackupFile()}
          >
            Restore from backup
          </button>
          <input
            ref={fileInputRef}
            id="backup-restore-file"
            name="backup-restore-file"
            type="file"
            accept=".json,application/json"
            className="sr-only"
            aria-label="Choose a Goosh backup JSON file"
            onChange={(event) => {
              const file = event.target.files?.[0] ?? null;
              event.target.value = '';
              void handleBackupFile(file);
            }}
          />
        </div>
      </section>

      <section className="reader-panel-section" aria-labelledby="export-annotations-title">
        <h2 id="export-annotations-title" className="settings-h2">
          Export annotations
        </h2>
        <p className="muted small">
          Save highlights, notes, bookmarks, and positions as Markdown, plain
          text, HTML, or JSON.
        </p>
        <button
          type="button"
          className="btn btn-tonal btn-sm"
          onClick={() => setExportDialogOpen(true)}
        >
          Export annotations for a book
        </button>
      </section>

      <section className="reader-panel-section" aria-labelledby="cache-controls-title">
        <h2 id="cache-controls-title" className="settings-h2">
          Caches &amp; local data
        </h2>
        <div className="settings-inline">
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            disabled={speech.cacheBytes <= 0}
            onClick={() => setClearCacheOpen(true)}
          >
            Clear narration cache
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={documents.length === 0}
            onClick={() => setRemoveBooksOpen(true)}
          >
            Remove all documents
          </button>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => setRemoveAllOpen(true)}
          >
            Remove all local data
          </button>
        </div>
      </section>

      <Modal
        open={importErrors !== null}
        onClose={() => setImportErrors(null)}
        title="Backup not imported"
      >
        <div className="modal-form">
          <p>This backup could not be imported. Your local data was not changed.</p>
          <ul>
            {(importErrors ?? []).map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setImportErrors(null)}
            >
              Close
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={pendingBackup !== null}
        onClose={() => setPendingBackup(null)}
        title="Restore from backup?"
      >
        {backupCounts ? (
          <div className="modal-form">
            <ul className="restore-summary">
              <li>
                {backupCounts.books} book{backupCounts.books === 1 ? '' : 's'}{' '}
                (PDF files are not included)
              </li>
              <li>
                {backupCounts.readingPositions} reading position
                {backupCounts.readingPositions === 1 ? '' : 's'} ·{' '}
                {backupCounts.listeningPositions} listening position
                {backupCounts.listeningPositions === 1 ? '' : 's'}
              </li>
              <li>
                {backupCounts.highlights} highlight
                {backupCounts.highlights === 1 ? '' : 's'} · {backupCounts.notes}{' '}
                note{backupCounts.notes === 1 ? '' : 's'} ·{' '}
                {backupCounts.bookmarks} bookmark
                {backupCounts.bookmarks === 1 ? '' : 's'}
              </li>
              <li>
                {backupCounts.collections} collection
                {backupCounts.collections === 1 ? '' : 's'} ·{' '}
                {backupCounts.collectionDocuments} membership
                {backupCounts.collectionDocuments === 1 ? '' : 's'}
              </li>
              <li>
                {backupCounts.queue} queue entr{backupCounts.queue === 1 ? 'y' : 'ies'}
              </li>
              <li>Settings: {backupCounts.settings ? 'included' : 'not included'}</li>
            </ul>
            <p>
              Restoring updates matching documents and annotations, adds missing
              ones, and replaces settings and queue order from the backup.
              Existing local PDFs, covers, and caches on this device are kept.
              No API keys are included or changed.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setPendingBackup(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={working}
                onClick={() => void confirmRestore()}
              >
                {working ? 'Restoring…' : 'Restore backup'}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={clearCacheOpen}
        onClose={() => setClearCacheOpen(false)}
        title="Clear narration cache?"
      >
        <div className="modal-form">
          <p>
            This deletes {formatCacheBytes(speech.cacheBytes)} of cached
            narration audio from this device. Documents, highlights, annotations,
            and sync are unchanged. Clips are generated again the next time you
            listen.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setClearCacheOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setClearCacheOpen(false);
                void clearNarrationCacheAction();
              }}
            >
              Clear cache
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={removeBooksOpen}
        onClose={() => setRemoveBooksOpen(false)}
        title="Remove all documents?"
      >
        <div className="modal-form">
          <p>
            This removes all {documents.length} document{documents.length === 1 ? '' : 's'},
            their extracted chapters, figures, reading and listening positions,
            highlights, bookmarks, and notes from this device. Collections,
            settings, and the narration cache stay. This cannot be undone.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setRemoveBooksOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={working}
              onClick={() => void removeAllBooks()}
            >
              {working ? 'Removing…' : 'Remove all documents'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={removeAllOpen}
        onClose={() => setRemoveAllOpen(false)}
        title="Remove all local data?"
      >
        <div className="modal-form">
          <p>
            This deletes everything Goosh stores on this device: PDFs, extracted
            text, covers, figures, narration cache, reading and listening
            positions, highlights, bookmarks, notes, collections, reading queue,
            local settings, and stored API keys.
          </p>
          <p>
            {syncUi.signedIn ? 'You will be signed out on this device. ' : ''}
            Your synced account data in the cloud is not deleted. After this, the
            device can sign in to a different account. This cannot be undone.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setRemoveAllOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={working}
              onClick={() => {
                setRemoveAllOpen(false);
                void removeAllData();
              }}
            >
              Remove all local data
            </button>
          </div>
        </div>
      </Modal>

      <AnnotationExportDialog
        open={exportDialogOpen}
        onClose={() => setExportDialogOpen(false)}
      />
    </div>
  );
}

