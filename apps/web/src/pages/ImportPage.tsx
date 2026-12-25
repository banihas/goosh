import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type {
  DocumentFormat,
  ImportErrorInfo,
  ImportSummary,
} from '../types';
import { useAppStore } from '../state/store';
import { Icon } from '../components/Icons';
import { newId } from '../lib/hash';
import {
  consumePendingPdfDrop,
  isTauriRuntime,
  onNativePdfDrop,
  pickImportFiles,
} from '../lib/platform';
import type { ImportEntryResult } from '../lib/import/types';

const ACCEPT =
  '.pdf,.md,.markdown,.txt,.text,.log,.html,.htm,.xhtml,.epub,.docx,.png,.jpg,.jpeg,.webp,.gif,' +
  'application/pdf,text/markdown,text/plain,text/html,application/xhtml+xml,application/epub+zip,' +
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/png,image/jpeg,image/webp,image/gif';

type QueueStatus = 'queued' | 'running' | 'success' | 'error' | 'cancelled';

interface QueueItem {
  id: string;
  fileName: string;
  file: File;
  status: QueueStatus;
  format: DocumentFormat | null;
  summary: ImportSummary | null;
  error: ImportErrorInfo | null;
  documentId: string | null;
}

function routeFor(format: DocumentFormat | null, documentId: string): string {
  return format === 'markdown' ? `/note/${documentId}` : `/reader/${documentId}`;
}

function summaryLine(summary: ImportSummary): string {
  const parts = [
    `${summary.chapters} chapter${summary.chapters === 1 ? '' : 's'}`,
    `${summary.paragraphs} block${summary.paragraphs === 1 ? '' : 's'}`,
  ];
  if (summary.figures > 0) {
    parts.push(`${summary.figures} image${summary.figures === 1 ? '' : 's'}`);
  }
  if (summary.words > 0) parts.push(`${summary.words.toLocaleString()} words`);
  if (summary.ocr === 'empty') parts.push('no text recognized — image kept');
  else if (summary.ocr === 'text') parts.push('on-device OCR text');
  if (summary.sourceUrl) parts.push('clipped from URL');
  return parts.join(' · ');
}

export function ImportPage() {
  const importUi = useAppStore((s) => s.importUi);
  const importFileEntry = useAppStore((s) => s.importFileEntry);
  const importPasted = useAppStore((s) => s.importPasted);
  const clipUrl = useAppStore((s) => s.clipUrl);
  const importSample = useAppStore((s) => s.importSample);
  const retryImport = useAppStore((s) => s.retryImport);
  const importFileWithOcr = useAppStore((s) => s.importFileWithOcr);
  const cancelImport = useAppStore((s) => s.cancelImport);
  const clearImportError = useAppStore((s) => s.clearImportError);
  const documents = useAppStore((s) => s.documents);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [pasteText, setPasteText] = useState('');
  const [pasteHtml, setPasteHtml] = useState('');
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteMode, setPasteMode] = useState<'auto' | 'markdown' | 'html'>('auto');
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteError, setPasteError] = useState<ImportErrorInfo | null>(null);
  const [clipInput, setClipInput] = useState('');
  const [clipBusy, setClipBusy] = useState(false);
  const [clipError, setClipError] = useState<ImportErrorInfo | null>(null);
  const cancelledIds = useRef(new Set<string>());
  const runningItemRef = useRef<string | null>(null);
  const navigate = useNavigate();
  const desktop = isTauriRuntime();

  const updateItem = (id: string, patch: Partial<QueueItem>) => {
    setQueue((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  };

  const openPicker = async () => {
    if (!desktop) {
      inputRef.current?.click();
      return;
    }
    try {
      const files = await pickImportFiles();
      await handleFiles(files);
    } catch {
      useAppStore.getState().toast('Could not open the file picker.', {
        tone: 'error',
      });
    }
  };

  const handleFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    const items: QueueItem[] = list.map((file) => ({
      id: newId('imp'),
      fileName: file.name || 'Untitled file',
      file,
      status: 'queued',
      format: null,
      summary: null,
      error: null,
      documentId: null,
    }));
    setQueue((current) => [...items, ...current].slice(0, 20));
    let lastSuccess: ImportEntryResult | null = null;
    for (const item of items) {
      if (cancelledIds.current.has(item.id)) {
        updateItem(item.id, { status: 'cancelled' });
        continue;
      }
      runningItemRef.current = item.id;
      updateItem(item.id, { status: 'running' });
      const result = await importFileEntry(item.file, {});
      runningItemRef.current = null;
      if (result.cancelled) {
        updateItem(item.id, { status: 'cancelled' });
      } else if (result.documentId) {
        updateItem(item.id, {
          status: 'success',
          documentId: result.documentId,
          format: result.format,
          summary: result.summary,
          error: null,
        });
        lastSuccess = result;
      } else {
        updateItem(item.id, {
          status: 'error',
          format: result.format,
          error: result.error,
        });
      }
    }
    if (list.length === 1 && lastSuccess?.documentId) {
      navigate(routeFor(lastSuccess.format, lastSuccess.documentId));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  };

  const cancelRow = (item: QueueItem) => {
    if (item.status === 'running' && runningItemRef.current === item.id) {
      cancelImport();
      updateItem(item.id, { status: 'cancelled' });
      return;
    }
    cancelledIds.current.add(item.id);
    updateItem(item.id, { status: 'cancelled' });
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
    const documentId = await importSample();
    if (documentId) navigate(`/reader/${documentId}`);
  };

  const runOcrAndOpen = async () => {
    const documentId = await importFileWithOcr();
    if (documentId) navigate(`/reader/${documentId}`);
  };

  const submitPaste = async (event: FormEvent) => {
    event.preventDefault();
    if (pasteBusy) return;
    const htmlArg =
      pasteMode === 'markdown'
        ? undefined
        : pasteHtml.trim() || undefined;
    if (!pasteText.trim() && !htmlArg) {
      setPasteError({
        code: 'empty',
        title: 'Nothing to capture',
        message: 'Paste some Markdown or HTML first.',
        actions: ['choose'],
      });
      return;
    }
    setPasteBusy(true);
    setPasteError(null);
    try {
      const result = await importPasted({
        text: pasteText,
        html: htmlArg,
        title: pasteTitle,
      });
      if (result.documentId) {
        setPasteText('');
        setPasteHtml('');
        setPasteTitle('');
        setPasteMode('auto');
        navigate(routeFor(result.format, result.documentId));
      } else if (result.error) {
        setPasteError(result.error);
      }
    } finally {
      setPasteBusy(false);
    }
  };

  const submitClip = async (event: FormEvent) => {
    event.preventDefault();
    if (clipBusy) return;
    setClipBusy(true);
    setClipError(null);
    try {
      const result = await clipUrl(clipInput);
      if (result.documentId) {
        setClipInput('');
        navigate(routeFor(result.format, result.documentId));
      } else if (result.error) {
        setClipError(result.error);
      }
    } finally {
      setClipBusy(false);
    }
  };

  const error = importUi.error;
  const activeItem = queue.find((item) => item.status === 'running') ?? null;
  const percent =
    activeItem && importUi.total > 0
      ? Math.round((importUi.current / importUi.total) * 100)
      : importUi.stage === 'Ready'
        ? 100
        : 12;
  const existingErrorDoc = error?.existingDocumentId
    ? documents.find((item) => item.id === error.existingDocumentId)
    : undefined;

  return (
    <div className="page import-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Import &amp; capture</h1>
          <p className="page-subtitle">
            Bring PDFs, Markdown notes, text, HTML pages, EPUB, DOCX and images
            (with on-device OCR) into your local knowledge room. Everything is
            parsed and stored on this device; nothing uploads.
          </p>
        </div>
      </div>

      <input
        ref={inputRef}
        id="import-files-input"
        name="import-files"
        type="file"
        accept={ACCEPT}
        multiple
        className="sr-only"
        aria-label="Choose files to import"
        onChange={(event) => {
          void handleFiles(event.target.files);
          event.target.value = '';
        }}
      />

      <section
        className="dropzone"
        data-dragover={dragOver ? 'true' : 'false'}
        aria-label="Drop files here or choose files to import"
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
        <h2>Drop files here</h2>
        <p>
          PDF, Markdown (.md), plain text, HTML, EPUB, DOCX, PNG, JPEG, WebP and
          GIF. Extracted chapters, images and OCR text stay in your local
          library.
        </p>
        <div className="import-options">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void openPicker()}
          >
            <Icon name="upload" size={18} />
            Choose files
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

      {queue.length > 0 ? (
        <section className="import-queue" aria-label="Import queue">
          <div className="import-queue-head">
            <h2>Import queue</h2>
            <button
              type="button"
              className="link-btn"
              onClick={() =>
                setQueue((current) =>
                  current.filter(
                    (item) => item.status === 'running' || item.status === 'queued',
                  ),
                )
              }
            >
              Clear finished
            </button>
          </div>
          <ul className="import-queue-list" role="list">
            {queue.map((item) => {
              const isRunning = item.status === 'running';
              const activePercent = isRunning ? Math.max(4, percent) : 100;
              return (
                <li
                  key={item.id}
                  className="import-queue-row"
                  data-status={item.status}
                  role="listitem"
                >
                  <div className="import-queue-main">
                    <div className="import-queue-title">
                      <Icon name="file-text" size={16} />
                      <span className="import-queue-name">{item.fileName}</span>
                      {item.format ? (
                        <span className="format-badge">
                          {item.format.toUpperCase()}
                        </span>
                      ) : null}
                      <span className="import-queue-status" role="status">
                        {isRunning
                          ? importUi.stage || 'Importing…'
                          : item.status === 'queued'
                            ? 'Queued'
                            : item.status === 'success'
                              ? 'Imported'
                              : item.status === 'cancelled'
                                ? 'Cancelled'
                                : 'Failed'}
                      </span>
                    </div>
                    {isRunning ? (
                      <div
                        className="import-progress"
                        role="progressbar"
                        aria-label={`Import progress for ${item.fileName}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.min(100, Math.max(0, activePercent))}
                      >
                        <div
                          className="import-progress-fill"
                          style={{ width: `${Math.min(100, Math.max(0, activePercent))}%` }}
                        />
                      </div>
                    ) : null}
                    {item.status === 'success' && item.summary ? (
                      <p className="import-queue-detail muted small">
                        {summaryLine(item.summary)}
                      </p>
                    ) : null}
                    {item.status === 'error' && item.error ? (
                      <p className="import-queue-error small" role="alert">
                        <strong>{item.error.title}.</strong> {item.error.message}
                      </p>
                    ) : null}
                  </div>
                  <div className="import-queue-actions">
                    {isRunning || item.status === 'queued' ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => cancelRow(item)}
                      >
                        {isRunning ? 'Cancel' : 'Remove'}
                      </button>
                    ) : null}
                    {item.status === 'success' && item.documentId ? (
                      <Link
                        to={routeFor(item.format, item.documentId)}
                        className="btn btn-tonal btn-sm"
                      >
                        Open
                      </Link>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {importUi.active && !activeItem ? (
        <div className="card import-active-card" role="status" aria-live="polite">
          <strong>
            Importing {importUi.fileName || 'file'}
            {importUi.stage ? ` — ${importUi.stage}` : ''}
          </strong>
          <div className="import-cancel-row">
            <button type="button" className="btn btn-ghost btn-sm" onClick={cancelImport}>
              Cancel import
            </button>
            <span>Nothing partial is kept if you cancel.</span>
          </div>
        </div>
      ) : null}

      {error && !importUi.active ? (
        <div className="import-error" role="alert">
          <h2>{error.title}</h2>
          <p>{error.message}</p>
          <div className="import-error-actions">
            {error.existingDocumentId ? (
              <Link
                to={
                  existingErrorDoc
                    ? routeFor(existingErrorDoc.format, existingErrorDoc.id)
                    : `/reader/${error.existingDocumentId}`
                }
                className="btn btn-primary btn-sm"
                onClick={clearImportError}
              >
                Open document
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

      <div className="capture-grid">
        <section className="capture-card" aria-labelledby="capture-paste-title">
          <div className="capture-card-head">
            <h2 id="capture-paste-title">Paste Markdown or HTML</h2>
            <span className="format-badge">Works on web + desktop</span>
          </div>
          <p className="muted small">
            Markdown becomes an editable local note. HTML goes through the
            article extractor (scripts, styles and page chrome are stripped).
            Pasting from a web page also captures its rich HTML when the
            clipboard provides it.
          </p>
          <form className="capture-form" onSubmit={(event) => void submitPaste(event)}>
            <label className="capture-field" htmlFor="paste-title">
              <span>Title (optional)</span>
              <input
                id="paste-title"
                name="paste-title"
                type="text"
                value={pasteTitle}
                maxLength={200}
                placeholder="e.g. Notes on local-first knowledge"
                onChange={(event) => setPasteTitle(event.target.value)}
              />
            </label>
            <label className="capture-field" htmlFor="paste-content">
              <span>Pasted content</span>
              <textarea
                id="paste-content"
                name="paste-content"
                rows={7}
                value={pasteText}
                placeholder="# Heading&#10;&#10;Paste Markdown or HTML here…"
                onChange={(event) => setPasteText(event.target.value)}
                onPaste={(event) => {
                  const html = event.clipboardData?.getData('text/html');
                  setPasteHtml(html && html.trim() ? html : '');
                }}
              />
            </label>
            <div className="capture-form-row">
              <label className="capture-field capture-field-inline" htmlFor="paste-mode">
                <span>Interpret as</span>
                <select
                  id="paste-mode"
                  name="paste-mode"
                  value={pasteMode}
                  onChange={(event) =>
                    setPasteMode(event.target.value as 'auto' | 'markdown' | 'html')
                  }
                >
                  <option value="auto">Auto-detect</option>
                  <option value="markdown">Markdown note</option>
                  <option value="html">HTML page</option>
                </select>
              </label>
              {pasteHtml && pasteMode !== 'markdown' ? (
                <span className="capture-clipboard-hint muted small" role="status">
                  Rich HTML captured from clipboard — it will be extracted.
                </span>
              ) : null}
            </div>
            <div className="capture-actions">
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={pasteBusy}
              >
                <Icon name="note" size={16} />
                {pasteBusy ? 'Capture in progress…' : 'Capture paste'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setPasteText('');
                  setPasteHtml('');
                  setPasteTitle('');
                  setPasteError(null);
                }}
              >
                Clear
              </button>
            </div>
          </form>
          {pasteError ? (
            <p className="import-queue-error small" role="alert">
              <strong>{pasteError.title}.</strong> {pasteError.message}
            </p>
          ) : null}
        </section>

        <section className="capture-card" aria-labelledby="capture-url-title">
          <div className="capture-card-head">
            <h2 id="capture-url-title">Clip a web page URL</h2>
            <span className="format-badge">Desktop only</span>
          </div>
          {desktop ? (
            <>
              <p className="muted small">
                Fetch a page only when you ask, extract its article text and
                images locally, and keep the source URL with the document.
                Scripts and remote content are never run or kept.
              </p>
              <form className="capture-form" onSubmit={(event) => void submitClip(event)}>
                <label className="capture-field" htmlFor="clip-url">
                  <span>Page URL</span>
                  <input
                    id="clip-url"
                    name="clip-url"
                    type="url"
                    inputMode="url"
                    value={clipInput}
                    placeholder="https://example.com/article"
                    onChange={(event) => setClipInput(event.target.value)}
                  />
                </label>
                <div className="capture-actions">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={clipBusy}
                  >
                    <Icon name="install" size={16} />
                    {clipBusy ? 'Fetching page…' : 'Clip page'}
                  </button>
                  {clipBusy ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        cancelImport();
                        setClipBusy(false);
                      }}
                    >
                      Cancel
                    </button>
                  ) : null}
                </div>
              </form>
              {clipError ? (
                <p className="import-queue-error small" role="alert">
                  <strong>{clipError.title}.</strong> {clipError.message}
                </p>
              ) : null}
            </>
          ) : (
            <div className="capture-url-web-hint" role="note">
              <p>
                URL clipping is available in the Goosh desktop app. In the
                browser, paste the page content in the panel on the left — that
                works on both web and desktop.
              </p>
              <p className="muted small">
                Use the Goosh Web Clipper extension to clip the current page or
                selection, or{" "}
                <Link to="/import/clip" className="link-btn">
                  paste a sent clip manually
                </Link>
                .
              </p>
            </div>
          )}
        </section>
      </div>

      <div className="import-notes">
        <div className="import-note">
          <h3>What gets extracted</h3>
          <p>
            PDFs: chapters, figures, code blocks, captions and a contents tree
            (plus on-device OCR for scans). EPUB: spine chapters, TOC, cover and
            inline images. DOCX and HTML: sanitized article blocks and local
            images. Images: on-device OCR text with the original image kept.
          </p>
        </div>
        <div className="import-note">
          <h3>Stays on this device</h3>
          <p>
            Source files, extracted chapters, images, highlights and reading
            position live in this browser's local IndexedDB or the desktop app
            data store. Backups include the extracted text and figures.
          </p>
        </div>
        <div className="import-note">
          <h3>Fail-closed imports</h3>
          <p>
            Corrupt, password-protected, oversized or unsupported files report a
            clear per-file error and leave no partial document, chapter,
            figure, search entry or stored file behind.
          </p>
        </div>
      </div>
    </div>
  );
}
