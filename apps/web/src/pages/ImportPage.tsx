import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { Icon } from '../components/Icons';
import {
  consumePendingPdfDrop,
  isTauriRuntime,
  onNativePdfDrop,
  pickPdfFiles,
} from '../lib/platform';

export function ImportPage() {
  const importUi = useAppStore((s) => s.importUi);
  const importFile = useAppStore((s) => s.importFile);
  const importSample = useAppStore((s) => s.importSample);
  const retryImport = useAppStore((s) => s.retryImport);
  const importFileWithOcr = useAppStore((s) => s.importFileWithOcr);
  const cancelImport = useAppStore((s) => s.cancelImport);
  const clearImportError = useAppStore((s) => s.clearImportError);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const navigate = useNavigate();

  const openPicker = async () => {
    if (!isTauriRuntime()) {
      inputRef.current?.click();
      return;
    }
    try {
      const files = await pickPdfFiles();
      await handleFiles(files);
    } catch {
      useAppStore.getState().toast('Could not open that PDF. Try another file.', {
        tone: 'error',
      });
    }
  };

  const handleFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      const bookId = await importFile(file, {});
      if (bookId) {
        navigate(`/reader/${bookId}`);
        return;
      }
    }
  };

  useEffect(() => {
    const pending = consumePendingPdfDrop();
    if (pending && pending.length > 0) void handleFiles(pending);
    return onNativePdfDrop((files) => {
      void handleFiles(files);
    });
    // Store actions and navigate are stable for the page lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const importSampleAndOpen = async () => {
    const bookId = await importSample();
    if (bookId) navigate(`/reader/${bookId}`);
  };

  const runOcrAndOpen = async () => {
    const bookId = await importFileWithOcr();
    if (bookId) navigate(`/reader/${bookId}`);
  };

  const error = importUi.error;
  const percent =
    importUi.total > 1
      ? Math.round((importUi.current / importUi.total) * 100)
      : importUi.stage === 'Ready'
        ? 100
        : 20;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Import a PDF</h1>
          <p className="page-subtitle">
            Add a text-based PDF to your local reading room. Extraction runs
            entirely on this device; scanned PDFs can use on-device OCR.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-tonal btn-sm"
          onClick={() => void importSampleAndOpen()}
          disabled={importUi.active}
        >
          <Icon name="book-open" size={16} />
          Try sample PDF
        </button>
      </div>

      <input
        ref={inputRef}
        id="pdf-import-file"
        name="pdf-import-file"
        type="file"
        accept=".pdf,application/pdf"
        multiple
        className="sr-only"
        aria-label="Choose a PDF file"
        onChange={(event) => {
          void handleFiles(event.target.files);
          event.target.value = '';
        }}
      />

      {importUi.active ? (
        <div className="card" role="status" aria-live="polite">
          <div className="import-banner-text">
            <strong>
              Importing {importUi.fileName || 'PDF'}
              {importUi.stage ? ` — ${importUi.stage}` : ''}
            </strong>
            <span className="muted small">
              {importUi.stage.toLowerCase().includes('ocr')
                ? `${Math.min(importUi.current, Math.max(1, importUi.total))} of ${importUi.total} pages recognized on this device`
                : importUi.total > 1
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
              <div
                className="import-progress-fill"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
          <div className="import-cancel-row">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={cancelImport}
            >
              Cancel import
            </button>
            <span>Nothing partial is kept if you cancel.</span>
          </div>
        </div>
      ) : (
        <section
          className="dropzone"
          data-dragover={dragOver ? 'true' : 'false'}
          aria-label="Drop a PDF here or choose a file"
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setDragOver(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setDragOver(false);
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragOver(false);
            void handleFiles(event.dataTransfer.files);
          }}
        >
          <Icon name="upload" size={36} />
          <h2>Drop a PDF here</h2>
          <p>
            Or choose a file from your computer. Goosh extracts chapters,
            figures, code blocks, captions and a contents tree locally.
          </p>
          <div className="import-options">
            <button type="button" className="btn btn-primary" onClick={() => void openPicker()}>
              <Icon name="file-text" size={18} />
              Choose a PDF
            </button>
            <button
              type="button"
              className="btn btn-tonal"
              onClick={() => void importSampleAndOpen()}
            >
              Try sample PDF
            </button>
          </div>
        </section>
      )}

      {error ? (
        <div className="import-error" role="alert">
          <h2>{error.title}</h2>
          <p>{error.message}</p>
          <div className="import-error-actions">
            {error.existingBookId ? (
              <Link
                to={`/reader/${error.existingBookId}`}
                className="btn btn-primary btn-sm"
                onClick={clearImportError}
              >
                Open book
              </Link>
            ) : null}
            {error.actions.includes('ocr') ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={importUi.active}
                onClick={() => void runOcrAndOpen()}
              >
                <Icon name="file-text" size={16} />
                Run on-device OCR
              </button>
            ) : null}
            {error.actions.includes('choose') ? (
              <button
                type="button"
                className={
                  error.actions.includes('ocr')
                    ? 'btn btn-tonal btn-sm'
                    : 'btn btn-primary btn-sm'
                }
                onClick={() => void openPicker()}
              >
                Choose another file
              </button>
            ) : null}
            {error.actions.includes('retry') ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void retryImport()}
              >
                <Icon name="refresh" size={16} />
                Retry
              </button>
            ) : null}
            {error.actions.includes('ocr') ? (
              <p className="muted small import-ocr-note">
                Runs Tesseract.js entirely in this browser with bundled assets
                (up to 120 pages, English). Password-protected PDFs are rejected
                and must be unlocked before import.
              </p>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void importSampleAndOpen()}
            >
              Try sample PDF
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                clearImportError();
                navigate('/');
              }}
            >
              Back
            </button>
          </div>
        </div>
      ) : null}

      <div className="import-notes">
        <div className="card import-note">
          <h3>Text-based &amp; scanned PDFs</h3>
          <p>
            Goosh reads selectable text directly. Scanned or image-only PDFs can
            run on-device Tesseract.js OCR to build searchable reflowed text;
            password-protected PDFs are rejected with recovery copy — remove the
            password and try again.
          </p>
        </div>
        <div className="card import-note">
          <h3>Stays on this device</h3>
          <p>
            Your PDF, extracted chapters, figures, highlights and reading
            position are stored in this browser's local IndexedDB. OCR runs
            locally with bundled assets; no runtime network requests are made
            except user-configured cloud TTS and optional Supabase sync.
          </p>
        </div>
        <div className="card import-note">
          <h3>What gets extracted</h3>
          <p>
            Chapters from the PDF outline with heading fallback, reading order
            with two-column detection, running header/footer removal, code
            blocks with indentation, figures, captions and a contents tree.
          </p>
        </div>
      </div>
    </div>
  );
}
