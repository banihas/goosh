import { useEffect, useMemo, useRef, useState } from 'react';
import type { Document } from '../types';
import { useAppStore } from '../state/store';
import { listDocuments } from '../lib/storage';
import { listSharedNoteCaches } from '../lib/collab/localStore';
import { formatLabel } from '../lib/notes';
import { isAbortError } from '../lib/importErrors';
import {
  executeVaultImport,
  prepareVaultImport,
  type VaultConflictPolicy,
  type VaultImportPlan,
  type VaultImportProgress,
  type VaultImportSummary,
} from '../lib/interop/obsidianImport';
import {
  buildObsidianVault,
  downloadObsidianVaultZip,
  obsidianVaultToFilePayloads,
  type ObsidianVault,
} from '../lib/interop/obsidianExport';
import {
  createListedVaultSource,
  createZipVaultSource,
  type VaultSource,
} from '../lib/interop/vaultSource';
import {
  exportVaultToFolderNative,
  isTauriRuntime,
  listVaultFilesNative,
  pickVaultFolderNative,
  readVaultFileNative,
} from '../lib/platform';
import { Modal } from './ui';
import { QuickCaptureSettings } from './QuickCaptureSettings';

type VaultPhase = 'idle' | 'preparing' | 'importing';

type ExportPhase = 'idle' | 'building' | 'saving';

interface ExportResult {
  vault: ObsidianVault;
  fileName?: string;
  destination?: string;
  folderName?: string;
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return 'Something went wrong. Try again.';
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sortByTitle(documents: Document[]): Document[] {
  return [...documents].sort(
    (a, b) =>
      (a.title || 'Untitled').localeCompare(b.title || 'Untitled') ||
      a.id.localeCompare(b.id),
  );
}

export function InteropSettings() {
  const documents = useAppStore((s) => s.documents);
  const refreshDocuments = useAppStore((s) => s.refreshDocuments);
  const desktop = isTauriRuntime();

  const liveDocuments = useMemo(
    () => documents.filter((document) => (document.deletedAt ?? null) === null),
    [documents],
  );

  /* ---------- Vault import state ---------- */
  const zipInputRef = useRef<HTMLInputElement>(null);
  const importAbortRef = useRef<AbortController | null>(null);
  const [vaultPhase, setVaultPhase] = useState<VaultPhase>('idle');
  const [vaultProgressText, setVaultProgressText] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<VaultImportProgress | null>(null);
  const [cancellingImport, setCancellingImport] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [plan, setPlan] = useState<VaultImportPlan | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [policy, setPolicy] = useState<VaultConflictPolicy>('skip');
  const [emptyPlan, setEmptyPlan] = useState<VaultImportPlan | null>(null);
  const [summary, setSummary] = useState<VaultImportSummary | null>(null);

  /* ---------- Vault export state ---------- */
  const exportAbortRef = useRef<AbortController | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectionTouched, setSelectionTouched] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [exportPhase, setExportPhase] = useState<ExportPhase>('idle');
  const [exportProgressText, setExportProgressText] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);

  useEffect(() => {
    const liveIds = new Set(liveDocuments.map((document) => document.id));
    setSelectedIds((previous) => {
      if (!selectionTouched) {
        return new Set(
          liveDocuments
            .filter((document) => document.format === 'markdown')
            .map((document) => document.id),
        );
      }
      return new Set([...previous].filter((id) => liveIds.has(id)));
    });
  }, [liveDocuments, selectionTouched]);

  useEffect(
    () => () => {
      importAbortRef.current?.abort();
      exportAbortRef.current?.abort();
    },
    [],
  );

  const clearImportMessages = () => {
    setVaultError(null);
    setSummary(null);
    setEmptyPlan(null);
    setPlan(null);
    setPlanOpen(false);
    setPolicy('skip');
  };

  const openPlanForSource = async (source: VaultSource, signal: AbortSignal) => {
    const [storedDocuments, sharedNotes] = await Promise.all([
      listDocuments(),
      listSharedNoteCaches().catch(() => []),
    ]);
    if (signal.aborted) return;
    const prepared = await prepareVaultImport(source, {
      existingDocuments: storedDocuments,
      sharedNoteTitles: sharedNotes.map((note) => note.title),
      signal,
    });
    if (signal.aborted) return;
    if (prepared.notesFound === 0) {
      setEmptyPlan(prepared);
      const bits: string[] = [];
      if (prepared.errors.length > 0) bits.push(`${prepared.errors.length} file(s) failed`);
      if (prepared.skipped.length > 0) bits.push(`${prepared.skipped.length} skipped`);
      setVaultError(
        `No Markdown notes found in this vault${bits.length > 0 ? ` (${bits.join(', ')})` : ''}.`,
      );
      return;
    }
    setPlan(prepared);
    setPolicy('skip');
    setPlanOpen(true);
  };

  const runPreparation = async (createSource: (signal: AbortSignal) => Promise<VaultSource>) => {
    if (vaultPhase !== 'idle') return;
    clearImportMessages();
    setExportError(null);
    setExportResult(null);
    const controller = new AbortController();
    importAbortRef.current = controller;
    setVaultPhase('preparing');
    setVaultProgressText('Reading vault…');
    try {
      const source = await createSource(controller.signal);
      if (controller.signal.aborted) return;
      setVaultProgressText('Checking notes, attachments, and conflicts…');
      await openPlanForSource(source, controller.signal);
    } catch (error) {
      if (!isAbortError(error)) setVaultError(describeError(error));
    } finally {
      if (importAbortRef.current === controller) importAbortRef.current = null;
      setVaultPhase('idle');
      setVaultProgressText(null);
    }
  };

  const handleZipFile = async (file: File | null) => {
    if (!file) return;
    await runPreparation(async (signal) => {
      const buffer = await file.arrayBuffer();
      if (signal.aborted) throw new DOMException('Import cancelled', 'AbortError');
      return createZipVaultSource(new Uint8Array(buffer));
    });
  };

  const chooseDesktopVault = async () => {
    if (vaultPhase !== 'idle') return;
    let root: string | null = null;
    try {
      root = await pickVaultFolderNative();
    } catch (error) {
      setVaultError(describeError(error));
      return;
    }
    if (!root) return;
    const selectedRoot = root;
    await runPreparation(async () => {
      const listing = await listVaultFilesNative(selectedRoot);
      return createListedVaultSource({
        entries: listing.files,
        skipped: listing.skipped,
        readBytes: (path) => readVaultFileNative(selectedRoot, path),
      });
    });
  };

  const chooseImport = () => {
    if (desktop) {
      void chooseDesktopVault();
      return;
    }
    zipInputRef.current?.click();
  };

  const cancelPreparation = () => {
    importAbortRef.current?.abort();
  };

  const confirmImport = async () => {
    if (!plan) return;
    const activePlan = plan;
    const activePolicy = policy;
    setPlanOpen(false);
    setPlan(null);
    setVaultPhase('importing');
    setVaultProgressText('Starting import…');
    setCancellingImport(false);
    const controller = new AbortController();
    importAbortRef.current = controller;
    setImportProgress({ phase: 'writing', current: 0, total: activePlan.notes.length });
    try {
      const result = await executeVaultImport(activePlan, {
        policy: activePolicy,
        signal: controller.signal,
        onProgress: (progress) => {
          setImportProgress(progress);
          setVaultProgressText(
            progress.phase === 'indexing'
              ? 'Updating search, links, and graph indexes…'
              : `Saving ${progress.title ?? 'note'} (${progress.current} of ${progress.total})`,
          );
        },
      });
      setSummary(result);
      await refreshDocuments().catch(() => undefined);
    } catch (error) {
      if (isAbortError(error)) setVaultError('Import cancelled.');
      else setVaultError(describeError(error));
    } finally {
      if (importAbortRef.current === controller) importAbortRef.current = null;
      setVaultPhase('idle');
      setVaultProgressText(null);
      setImportProgress(null);
      setCancellingImport(false);
    }
  };

  const cancelImport = () => {
    setCancellingImport(true);
    importAbortRef.current?.abort();
  };

  /* ---------- Export handlers ---------- */
  const sortedDocuments = useMemo(() => sortByTitle(liveDocuments), [liveDocuments]);
  const visibleDocuments = useMemo(() => {
    const query = filterQuery.trim().toLowerCase();
    if (!query) return sortedDocuments;
    return sortedDocuments.filter((document) =>
      `${document.title} ${document.tags.join(' ')} ${document.format}`.toLowerCase().includes(query),
    );
  }, [sortedDocuments, filterQuery]);

  const selectedMarkdownCount = useMemo(
    () =>
      liveDocuments.filter(
        (document) => selectedIds.has(document.id) && document.format === 'markdown',
      ).length,
    [liveDocuments, selectedIds],
  );

  const toggleSelected = (id: string, checked: boolean) => {
    setSelectionTouched(true);
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectAllMarkdown = () => {
    setSelectionTouched(true);
    setSelectedIds(
      new Set(
        liveDocuments
          .filter((document) => document.format === 'markdown')
          .map((document) => document.id),
      ),
    );
  };

  const clearSelection = () => {
    setSelectionTouched(true);
    setSelectedIds(new Set());
  };

  const exportVault = async () => {
    if (exportPhase !== 'idle' || selectedIds.size === 0) return;
    setExportError(null);
    setExportResult(null);
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportPhase('building');
    setExportProgressText('Building vault…');
    try {
      const vault = await buildObsidianVault({
        selectedDocumentIds: [...selectedIds],
        documents: liveDocuments,
        signal: controller.signal,
        onProgress: (current, total, title) => {
          setExportProgressText(`Building vault: ${current} of ${total} — ${title}`);
        },
      });
      if (controller.signal.aborted) {
        throw new DOMException('Vault export cancelled', 'AbortError');
      }
      setExportPhase('saving');
      if (desktop) {
        setExportProgressText('Saving vault folder…');
        const payloads = obsidianVaultToFilePayloads(vault);
        const outcome = await exportVaultToFolderNative(payloads);
        if (outcome.status === 'cancelled') return;
        if (outcome.status === 'unsupported') {
          throw new Error('Folder export is only available in the desktop app.');
        }
        setExportResult({
          vault,
          destination: outcome.directory,
          folderName: outcome.folderName,
        });
      } else {
        setExportProgressText('Packaging vault ZIP…');
        const fileName = await downloadObsidianVaultZip(vault);
        setExportResult({ vault, fileName });
      }
    } catch (error) {
      if (isAbortError(error)) setExportError('Export cancelled.');
      else setExportError(describeError(error));
    } finally {
      if (exportAbortRef.current === controller) exportAbortRef.current = null;
      setExportPhase('idle');
      setExportProgressText(null);
    }
  };

  const cancelExport = () => {
    exportAbortRef.current?.abort();
  };

  const conflictPersonalCount = plan?.conflicts.filter((item) => item.kind === 'personal').length ?? 0;
  const conflictSharedCount = plan?.conflicts.filter((item) => item.kind === 'shared').length ?? 0;

  return (
    <div className="interop-settings">
      <p className="panel-note">
        Obsidian-compatible Markdown interop is local and offline. Import reads only the chosen
        ZIP or folder; export writes only the notes and referenced images you select. Nothing is
        uploaded, and no plugin or script content runs.
      </p>

      <QuickCaptureSettings />

      <section className="reader-panel-section" aria-labelledby="vault-import-title">
        <h2 id="vault-import-title" className="settings-h2">
          Import Obsidian vault
        </h2>
        <p className="muted small">
          Import a Markdown vault with folders, YAML frontmatter, wikilinks, inline #tags, and
          referenced images. Hidden configuration folders (<code>.obsidian/</code>,{' '}
          <code>.trash/</code>) and OS junk are skipped. Conflicts never overwrite silently:
          choose skip, import as copy, or explicitly overwrite personal notes. Shared notes are
          never overwritten.
        </p>
        <div className="settings-inline">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={vaultPhase !== 'idle'}
            onClick={chooseImport}
          >
            {desktop ? 'Import Obsidian vault folder' : 'Import Obsidian vault (ZIP)'}
          </button>
          {!desktop ? (
            <input
              ref={zipInputRef}
              id="vault-import-file"
              name="vaultImportFile"
              type="file"
              accept=".zip,application/zip"
              className="sr-only"
              aria-label="Choose an Obsidian vault ZIP file"
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null;
                event.target.value = '';
                void handleZipFile(file);
              }}
            />
          ) : null}
        </div>
        {vaultPhase === 'preparing' ? (
          <div className="vault-progress" role="status">
            <span>{vaultProgressText ?? 'Reading vault…'}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={cancelPreparation}
            >
              Cancel
            </button>
          </div>
        ) : null}
        {vaultPhase === 'importing' ? (
          <div className="vault-progress" role="status">
            <span>{vaultProgressText ?? 'Importing…'}</span>
            {importProgress ? (
              <progress
                max={Math.max(1, importProgress.total)}
                value={importProgress.current}
                aria-label="Vault import progress"
              />
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={cancellingImport}
              onClick={cancelImport}
            >
              {cancellingImport ? 'Cancelling…' : 'Cancel import'}
            </button>
          </div>
        ) : null}
        {vaultError ? (
          <div className="vault-error" role="alert">
            <p>{vaultError}</p>
            {emptyPlan ? (
              <details>
                <summary>Files not imported</summary>
                <ul>
                  {[...emptyPlan.errors.map((item) => ({ ...item, kind: 'Error' })), ...emptyPlan.skipped.map((item) => ({ path: item.path, message: item.reason, kind: 'Skipped' }))].slice(0, 30).map((item, index) => (
                    <li key={`${item.kind}-${item.path}-${index}`}>
                      <strong>{item.kind}:</strong> {item.path} — {item.message}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}
        {summary ? (
          <div className="vault-summary" role="status">
            <h3>{summary.cancelled ? 'Import cancelled' : 'Import complete'}</h3>
            <ul className="vault-summary-stats">
              <li>
                <strong>{summary.notesImported}</strong> note{summary.notesImported === 1 ? '' : 's'}{' '}
                imported ({summary.notesCreated} new, {summary.notesCopied} as copy,{' '}
                {summary.notesOverwritten} overwritten)
              </li>
              <li>
                <strong>{summary.notesSkipped}</strong> conflict{summary.notesSkipped === 1 ? '' : 's'} skipped
              </li>
              <li>
                <strong>{summary.attachmentsImported}</strong> referenced image
                {summary.attachmentsImported === 1 ? '' : 's'} attached
              </li>
              <li>
                <strong>{summary.skippedFiles.length}</strong> file
                {summary.skippedFiles.length === 1 ? '' : 's'} skipped ·{' '}
                <strong>{summary.errors.length}</strong> error
                {summary.errors.length === 1 ? '' : 's'} ·{' '}
                <strong>{summary.warnings.length}</strong> warning
                {summary.warnings.length === 1 ? '' : 's'}
              </li>
            </ul>
            {summary.errors.length > 0 ? (
              <details open>
                <summary>Errors ({summary.errors.length})</summary>
                <ul>
                  {summary.errors.slice(0, 30).map((item, index) => (
                    <li key={`${item.path}-${index}`}>
                      {item.path}: {item.message}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {summary.warnings.length > 0 ? (
              <details>
                <summary>Warnings ({summary.warnings.length})</summary>
                <ul>
                  {summary.warnings.slice(0, 30).map((item, index) => (
                    <li key={`${item.path}-${index}`}>
                      {item.path ? `${item.path}: ` : ''}
                      {item.message}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {summary.skippedFiles.length > 0 ? (
              <details>
                <summary>Skipped files ({summary.skippedFiles.length})</summary>
                <ul>
                  {summary.skippedFiles.slice(0, 30).map((item, index) => (
                    <li key={`${item.path}-${index}`}>
                      {item.path}: {item.reason}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="reader-panel-section" aria-labelledby="vault-export-title">
        <h2 id="vault-export-title" className="settings-h2">
          Export Obsidian vault
        </h2>
        <p className="muted small">
          Choose which personal notes and Markdown documents to export. Only selected Markdown
          notes and images they reference are written, with frontmatter, wikilinks, tags, and
          folder paths. Highlights, annotations, positions, study data, settings, API keys,
          backups, shared/workspace/room data, and unselected items are never included.
        </p>
        <div className="vault-export-toolbar">
          <label className="field-label" htmlFor="vault-export-filter">
            Filter notes
          </label>
          <input
            id="vault-export-filter"
            name="vaultExportFilter"
            type="search"
            value={filterQuery}
            placeholder="Filter by title, tag, or format"
            onChange={(event) => setFilterQuery(event.target.value)}
          />
          <div className="settings-inline">
            <button type="button" className="btn btn-ghost btn-sm" onClick={selectAllMarkdown}>
              Select all Markdown
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearSelection}>
              Clear selection
            </button>
          </div>
        </div>
        {sortedDocuments.length === 0 ? (
          <p className="muted small">No personal documents yet. Create or import notes first.</p>
        ) : visibleDocuments.length === 0 ? (
          <p className="muted small">No notes match that filter.</p>
        ) : (
          <ul className="vault-export-list" aria-label="Personal documents to export">
            {visibleDocuments.map((document) => (
              <li key={document.id}>
                <label className="vault-export-check">
                  <input
                    type="checkbox"
                    checked={selectedIds.has(document.id)}
                    onChange={(event) => toggleSelected(document.id, event.target.checked)}
                  />
                  <span className="vault-export-title">{document.title || 'Untitled'}</span>
                  <span className="format-badge">{formatLabel(document.format)}</span>
                  {document.format !== 'markdown' ? (
                    <span className="vault-export-skip-note">not exported — binary/other format</span>
                  ) : null}
                  {document.tags.length > 0 ? (
                    <span className="vault-export-tags">
                      {document.tags.slice(0, 4).map((tag) => `#${tag}`).join(' ')}
                    </span>
                  ) : null}
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="vault-export-footer">
          <p className="muted small">
            {selectedIds.size} selected · {selectedMarkdownCount} Markdown note
            {selectedMarkdownCount === 1 ? '' : 's'} will be exported
            {selectedIds.size > selectedMarkdownCount
              ? ` · ${selectedIds.size - selectedMarkdownCount} non-Markdown selection${
                  selectedIds.size - selectedMarkdownCount === 1 ? '' : 's'
                } will be skipped`
              : ''}
            .
          </p>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={selectedIds.size === 0 || exportPhase !== 'idle'}
            onClick={() => void exportVault()}
          >
            {desktop ? 'Export Obsidian vault to folder' : 'Export Obsidian vault (ZIP)'}
          </button>
        </div>
        {exportPhase !== 'idle' ? (
          <div className="vault-progress" role="status">
            <span>{exportProgressText ?? 'Exporting…'}</span>
            {exportPhase === 'building' ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={cancelExport}>
                Cancel export
              </button>
            ) : null}
          </div>
        ) : null}
        {exportError ? (
          <p className="vault-error" role="alert">
            {exportError}
          </p>
        ) : null}
        {exportResult ? (
          <div className="vault-summary" role="status">
            <h3>Vault exported</h3>
            <ul className="vault-summary-stats">
              <li>
                <strong>{exportResult.vault.summary.noteCount}</strong> note
                {exportResult.vault.summary.noteCount === 1 ? '' : 's'}
              </li>
              <li>
                <strong>{exportResult.vault.summary.attachmentCount}</strong> attachment
                {exportResult.vault.summary.attachmentCount === 1 ? '' : 's'}
              </li>
              <li>
                <strong>{exportResult.vault.summary.fileCount}</strong> file
                {exportResult.vault.summary.fileCount === 1 ? '' : 's'} ·{' '}
                {formatBytes(exportResult.vault.summary.totalBytes)}
              </li>
              <li>
                <strong>{exportResult.vault.summary.skippedCount}</strong> skipped
              </li>
            </ul>
            {exportResult.destination ? (
              <p className="muted small">
                Saved to <code>{exportResult.destination}</code>
              </p>
            ) : exportResult.fileName ? (
              <p className="muted small">
                Downloaded <code>{exportResult.fileName}</code>
              </p>
            ) : null}
            {exportResult.vault.summary.skipped.length > 0 ? (
              <details open>
                <summary>Skipped ({exportResult.vault.summary.skipped.length})</summary>
                <ul>
                  {exportResult.vault.summary.skipped.slice(0, 20).map((item, index) => (
                    <li key={`${item.title}-${index}`}>
                      {item.title} ({item.format.toUpperCase()}): {item.reason}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {exportResult.vault.summary.warnings.length > 0 ? (
              <details>
                <summary>Warnings ({exportResult.vault.summary.warnings.length})</summary>
                <ul>
                  {exportResult.vault.summary.warnings.slice(0, 30).map((item, index) => (
                    <li key={`${item.code}-${index}`}>
                      {item.path ? `${item.path}: ` : ''}
                      {item.message}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            <details>
              <summary>Exported files ({exportResult.vault.summary.files.length})</summary>
              <ul>
                {exportResult.vault.summary.files.slice(0, 100).map((file) => (
                  <li key={file.path}>
                    <code>{file.path}</code> · {formatBytes(file.bytes)}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        ) : null}
      </section>

      <Modal
        open={planOpen && plan !== null}
        onClose={() => {
          setPlanOpen(false);
          setPlan(null);
        }}
        title="Import Obsidian vault?"
      >
        {plan ? (
          <div className="modal-form vault-plan">
            <ul className="vault-plan-summary">
              <li>
                <strong>{plan.notesFound}</strong> Markdown note
                {plan.notesFound === 1 ? '' : 's'} found
              </li>
              <li>
                <strong>{plan.attachmentsFound.length}</strong> referenced image
                {plan.attachmentsFound.length === 1 ? '' : 's'} found
              </li>
              <li>
                <strong>{plan.conflicts.length}</strong> conflict
                {plan.conflicts.length === 1 ? '' : 's'} with existing notes
                {plan.conflicts.length > 0
                  ? ` (${conflictPersonalCount} personal, ${conflictSharedCount} shared)`
                  : ''}
              </li>
              <li>
                <strong>{plan.errors.length}</strong> malformed/error file
                {plan.errors.length === 1 ? '' : 's'} ·{' '}
                <strong>{plan.skipped.length}</strong> skipped
              </li>
            </ul>
            {plan.conflicts.length > 0 ? (
              <div className="vault-conflict-block">
                <h3>Would-be conflicts</h3>
                <ul className="vault-conflict-list">
                  {plan.conflicts.slice(0, 40).map((conflict, index) => (
                    <li key={`${conflict.path}-${index}`}>
                      <span className="vault-conflict-title">{conflict.title}</span>{' '}
                      <code>{conflict.path}</code>
                      <span className="vault-conflict-reason">
                        {conflict.kind === 'shared' ? 'Shared note' : 'Existing note'}:{' '}
                        {conflict.existingTitle || conflict.title} — {conflict.reason}
                      </span>
                    </li>
                  ))}
                </ul>
                {plan.conflicts.length > 40 ? (
                  <p className="muted small">
                    Showing the first 40 of {plan.conflicts.length} conflicts.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="muted small">No conflicts with existing personal or shared notes.</p>
            )}
            <fieldset className="vault-policy">
              <legend>Conflict policy</legend>
              <label>
                <input
                  type="radio"
                  name="vault-conflict-policy"
                  value="skip"
                  checked={policy === 'skip'}
                  onChange={() => setPolicy('skip')}
                />
                <span>
                  <strong>Skip existing</strong> (default) — leave conflicting notes untouched.
                </span>
              </label>
              <label>
                <input
                  type="radio"
                  name="vault-conflict-policy"
                  value="copy"
                  checked={policy === 'copy'}
                  onChange={() => setPolicy('copy')}
                />
                <span>
                  <strong>Import as copy</strong> — keep existing notes and add a numbered copy
                  (for example “Note (2)”).
                </span>
              </label>
              <label>
                <input
                  type="radio"
                  name="vault-conflict-policy"
                  value="overwrite"
                  checked={policy === 'overwrite'}
                  onChange={() => setPolicy('overwrite')}
                />
                <span>
                  <strong>Overwrite existing</strong> — explicit opt-in; replaces matching
                  personal Markdown notes only. Shared notes and non-Markdown documents are
                  never overwritten (imported as copies instead).
                </span>
              </label>
            </fieldset>
            {plan.errors.length > 0 ? (
              <details>
                <summary>Malformed files ({plan.errors.length})</summary>
                <ul>
                  {plan.errors.slice(0, 30).map((item, index) => (
                    <li key={`${item.path}-${index}`}>
                      {item.path}: {item.message}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {plan.warnings.length > 0 ? (
              <details>
                <summary>Warnings ({plan.warnings.length})</summary>
                <ul>
                  {plan.warnings.slice(0, 30).map((item, index) => (
                    <li key={`${item.path}-${index}`}>
                      {item.path ? `${item.path}: ` : ''}
                      {item.message}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setPlanOpen(false);
                  setPlan(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-autofocus
                onClick={() => void confirmImport()}
              >
                Import {plan.notesFound} note{plan.notesFound === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
