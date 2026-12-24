import { useEffect, useRef, useState } from 'react';
import type {
  StudyCodingQuestion,
  StudyCodingResult,
} from '../types';
import { STUDY_CODING_LANGUAGE_META } from '../lib/study/coding/languages';
import { formatCode } from '../lib/study/coding/format';
import { displaySqlValue, errorMessage } from '../lib/study/coding/protocol';
import { inspectSqlExercise } from '../lib/study/coding/runner';
import type {
  SqlExerciseInspection,
  SqlPreviewTable,
  SqlReferenceResult,
} from '../lib/study/coding/sqlSandbox';
import { StudyCodingResultDetails } from './StudyCodingResultDetails';
import { StudyCodeEditor } from './StudyCodeEditor';
import { StudyPromptMarkdown } from './StudyPromptMarkdown';
import { StudySourceLink } from './StudySourceLink';
import { Icon } from './Icons';

export interface SqlInspectionSnapshot {
  loading: boolean;
  data: SqlExerciseInspection | null;
  error: string | null;
}

export interface StudyCodingWorkspaceProps {
  question: StudyCodingQuestion;
  documentId: string;
  codeText: string;
  onChangeCode: (code: string) => void;
  preview: StudyCodingResult | null;
  submitted: StudyCodingResult | null;
  running: boolean;
  submitting?: boolean;
  progressMessage: string | null;
  runError: string | null;
  onRunSample: () => void;
  onSubmitQuestion: () => void;
  onCancelRun: () => void;
  disabled?: boolean;
  questionNumber: number;
  questionTotal: number;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  isLastQuestion: boolean;
  onSubmitCheck: () => void;
  checkSubmitting?: boolean;
  /** Optional precomputed SQL inspection (tests or shared caching). */
  sqlInspection?: SqlInspectionSnapshot;
}

function SqlTable({
  columns,
  rows,
  truncated,
  label,
}: {
  columns: string[];
  rows: unknown[][];
  truncated?: boolean;
  label: string;
}) {
  if (columns.length === 0) {
    return <p className="muted small">The query returned no columns.</p>;
  }
  return (
    <div className="study-sql-result">
      <div className="study-sql-scroll">
        <table className="study-sql-table" aria-label={label}>
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th key={`${column}-${index}`} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="muted">
                  No rows returned.
                </td>
              </tr>
            ) : (
              rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((value, columnIndex) => (
                    <td key={columnIndex}>{displaySqlValue(value)}</td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {truncated ? (
        <p className="muted small">Only the first rows are shown.</p>
      ) : null}
    </div>
  );
}

function SqlTablesPanel({
  inspection,
  questionId,
}: {
  inspection: SqlInspectionSnapshot;
  questionId: string;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const toggle = (name: string) =>
    setExpanded((previous) => ({ ...previous, [name]: !previous[name] }));

  return (
    <section className="study-coding-tables" aria-label="Tables">
      <div className="study-coding-section-head">
        <h3>Tables</h3>
        <span className="study-coding-dialect">SQLite</span>
      </div>
      {inspection.loading ? (
        <p className="muted small" role="status">
          Loading tables from a fresh database…
        </p>
      ) : inspection.error ? (
        <p className="study-test-error" role="alert">
          Could not load the database preview: {inspection.error}
        </p>
      ) : inspection.data && inspection.data.preview.tables.length > 0 ? (
        <ul className="study-coding-table-list">
          {inspection.data.preview.tables.map((table, index) => (
            <SqlTableEntry
              key={table.name}
              table={table}
              index={index}
              questionId={questionId}
              open={Boolean(expanded[table.name])}
              onToggle={() => toggle(table.name)}
            />
          ))}
        </ul>
      ) : (
        <p className="muted small">No tables in this exercise database.</p>
      )}
    </section>
  );
}

function SqlTableEntry({
  table,
  index,
  questionId,
  open,
  onToggle,
}: {
  table: SqlPreviewTable;
  index: number;
  questionId: string;
  open: boolean;
  onToggle: () => void;
}) {
  const panelId = `study-sql-table-${questionId}-${index}`;
  return (
    <li className="study-coding-table-item">
      <button
        type="button"
        className="study-coding-table-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
      >
        <span className="study-coding-table-name">{table.name}</span>
        <span className="study-coding-table-count">
          {table.rowCount} {table.rowCount === 1 ? 'row' : 'rows'}
        </span>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
      </button>
      {open ? (
        <div id={panelId} className="study-coding-table-detail">
          <p className="study-answer-label">Columns</p>
          <ul className="study-coding-column-list">
            {table.columns.map((column) => (
              <li key={column.name}>
                <span className="study-coding-column-name">{column.name}</span>
                <span className="study-coding-column-type">
                  {column.type || 'ANY'}
                </span>
              </li>
            ))}
          </ul>
          <p className="study-answer-label">Sample rows</p>
          {table.sampleRows.length > 0 ? (
            <>
              <SqlTable
                columns={table.columns.map((column) => column.name)}
                rows={table.sampleRows}
                truncated={table.truncated}
                label={`Sample rows from ${table.name}`}
              />
              {table.truncated ? (
                <p className="muted small">
                  Showing {table.sampleRows.length} of {table.rowCount} rows.
                </p>
              ) : null}
            </>
          ) : (
            <p className="muted small">This table is empty.</p>
          )}
        </div>
      ) : null}
    </li>
  );
}

function SqlExpectedOutput({
  inspection,
  questionId,
}: {
  inspection: SqlInspectionSnapshot;
  questionId: string;
}) {
  const [open, setOpen] = useState(true);
  const panelId = `study-expected-output-${questionId}`;
  const expected: SqlReferenceResult | undefined = inspection.data?.expected;
  return (
    <section className="study-coding-expected" aria-label="Expected output">
      <div className="study-coding-section-head">
        <h3>Expected output</h3>
        <div className="study-coding-expected-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}
          >
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
            Expected output
          </button>
        </div>
      </div>
      {open ? (
        <div id={panelId} className="study-coding-expected-body">
          {inspection.loading ? (
            <p className="muted small" role="status">
              Running the reference query on a fresh database…
            </p>
          ) : inspection.error ? (
            <p className="study-test-error" role="alert">
              Expected output is unavailable: {inspection.error}
            </p>
          ) : expected?.error ? (
            <p className="study-test-error" role="alert">
              Expected output is unavailable: {expected.error}
            </p>
          ) : expected ? (
            <SqlTable
              columns={expected.columns}
              rows={expected.rows}
              truncated={expected.truncated}
              label="Expected SQL output"
            />
          ) : (
            <p className="muted small">Expected output could not be computed.</p>
          )}
        </div>
      ) : null}
    </section>
  );
}

function SqlSchemaDisclosure({ question }: { question: StudyCodingQuestion }) {
  const [open, setOpen] = useState(false);
  const panelId = `study-sql-schema-${question.id}`;
  if (!question.sql) return null;
  return (
    <section className="study-coding-schema" aria-label="Database schema">
      <div className="study-coding-section-head">
        <h3>Database</h3>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
        >
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
          {open ? 'Hide schema' : 'Show database schema'}
        </button>
      </div>
      <p className="muted small">
        Each run starts from a fresh in-memory copy of this schema and seed
        data.
      </p>
      {open ? (
        <pre id={panelId} className="study-code-block">
          <code>{question.sql.schemaSql}</code>
        </pre>
      ) : null}
    </section>
  );
}

function OutputPreview({ label, text }: { label: string; text: string }) {
  return (
    <div className="study-test-output">
      <span className="study-answer-label">{label}</span>
      <pre className="study-code-block">
        <code>{text.length > 0 ? text : '(empty)'}</code>
      </pre>
    </div>
  );
}

export function StudyCodingSolutionPanel({
  question,
  documentId,
}: {
  question: StudyCodingQuestion;
  documentId: string;
}) {
  return (
    <section className="study-coding-solution" aria-label="Solution">
      <div className="study-answer-review">
        <span className="study-answer-label">Reference solution</span>
        <pre className="study-code-block">
          <code>{question.referenceSolution}</code>
        </pre>
      </div>
      <div className="study-coding-solution-notes">
        <p>
          <strong>Explanation:</strong> {question.explanation}
        </p>
        {question.commonMistake ? (
          <p>
            <strong>Common mistake:</strong> {question.commonMistake}
          </p>
        ) : null}
      </div>
      <StudySourceLink documentId={documentId} anchor={question.sourceAnchor} />
    </section>
  );
}

/**
 * DataDriven-style coding exercise workspace: task statement on top, examples
 * and database material on the left, one code editor on the right, and one
 * action bar with navigation, Format, Reset, Run, Submit, and the Your work /
 * Solution view toggle. Hidden tests never render before submission.
 */
export function StudyCodingWorkspace({
  question,
  documentId,
  codeText,
  onChangeCode,
  preview,
  submitted,
  running,
  submitting = false,
  progressMessage,
  runError,
  onRunSample,
  onSubmitQuestion,
  onCancelRun,
  disabled = false,
  questionNumber,
  questionTotal,
  canPrevious,
  canNext,
  onPrevious,
  onNext,
  isLastQuestion,
  onSubmitCheck,
  checkSubmitting = false,
  sqlInspection,
}: StudyCodingWorkspaceProps) {
  const meta = STUDY_CODING_LANGUAGE_META[question.language];
  const publicTests = question.tests.filter((test) => !test.hidden);
  const sqlSchema = question.language === 'sql' ? question.sql?.schemaSql : undefined;
  const sqlReference =
    question.language === 'sql' ? question.sql?.referenceQuery : undefined;
  const [internalInspection, setInternalInspection] = useState<SqlInspectionSnapshot>({
    loading: Boolean(sqlSchema && !sqlInspection),
    data: null,
    error: null,
  });
  const [view, setView] = useState<'work' | 'solution'>('work');
  const [formatting, setFormatting] = useState(false);
  const [formatError, setFormatError] = useState<string | null>(null);
  const latestCodeRef = useRef(codeText);
  latestCodeRef.current = codeText;

  useEffect(() => {
    if (sqlInspection || !sqlSchema || !sqlReference) return;
    const controller = new AbortController();
    setInternalInspection({ loading: true, data: null, error: null });
    void inspectSqlExercise(
      { schemaSql: sqlSchema, referenceQuery: sqlReference },
      { signal: controller.signal },
    )
      .then((data) => {
        if (!controller.signal.aborted) {
          setInternalInspection({ loading: false, data, error: null });
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setInternalInspection({
          loading: false,
          data: null,
          error: errorMessage(error),
        });
      });
    return () => controller.abort();
  }, [sqlInspection, sqlSchema, sqlReference]);

  useEffect(() => {
    if (!submitted && view === 'solution') setView('work');
  }, [submitted, view]);

  const inspection: SqlInspectionSnapshot | null =
    question.language === 'sql'
      ? sqlInspection ?? internalInspection
      : null;
  const showSolution = view === 'solution' && submitted !== null;
  const samplePassed = preview
    ? preview.results.filter((outcome) => !outcome.hidden && outcome.passed).length
    : 0;
  const submittedVisible = submitted?.results ?? [];
  const submittedPassed = submittedVisible.filter((outcome) => outcome.passed).length;
  const solved = Boolean(submitted?.passed);
  const busy = disabled || running || checkSubmitting;
  const formatDisabled =
    busy || formatting || codeText.trim().length === 0;

  const handleFormat = async () => {
    if (formatDisabled) return;
    const startingCode = codeText;
    setFormatting(true);
    setFormatError(null);
    try {
      const formatted = await formatCode(question.language, startingCode);
      if (latestCodeRef.current === startingCode && formatted !== startingCode) {
        onChangeCode(formatted);
      }
    } catch (error) {
      setFormatError(errorMessage(error));
    } finally {
      setFormatting(false);
    }
  };

  const result = submitted ?? preview;
  const resultMode = submitted ? 'final' : 'sample';

  return (
    <div className="study-coding-workspace">
      <header className="study-coding-header">
        <span className="study-coding-mode">Write {meta.label}</span>
        <div
          className="study-coding-indicators"
          aria-label="Exercise status"
          aria-live="polite"
        >
          {preview ? (
            <span
              className="study-coding-indicator"
              data-state={
                samplePassed === publicTests.length && publicTests.length > 0
                  ? 'passed'
                  : 'failed'
              }
            >
              <Icon name="check" size={14} />
              {samplePassed}/{publicTests.length} sample
            </span>
          ) : publicTests.length > 0 ? (
            <span className="study-coding-indicator is-muted">
              {publicTests.length} sample {publicTests.length === 1 ? 'test' : 'tests'}
            </span>
          ) : null}
          {submitted ? (
            <>
              <span
                className="study-coding-indicator"
                data-state={solved ? 'passed' : 'failed'}
              >
                <Icon name={solved ? 'check' : 'alert'} size={14} />
                {submittedPassed}/{submittedVisible.length} tests
              </span>
              <span className="study-coding-solved" data-solved={solved}>
                {solved ? 'SOLVED' : 'Not solved'}
              </span>
            </>
          ) : null}
        </div>
      </header>

      <section className="study-coding-task" aria-labelledby={`study-coding-title-${question.id}`}>
        <h2 id={`study-coding-title-${question.id}`} className="study-coding-title">
          {question.title}
        </h2>
        <StudyPromptMarkdown content={question.prompt} />
        <div className="study-coding-editor-hint">
          <StudyPromptMarkdown content={meta.editorHint} />
        </div>
      </section>

      <div className="study-coding-columns">
        <aside className="study-coding-side" aria-label="Exercise details">
          {question.language === 'sql' && inspection ? (
            <>
              <SqlTablesPanel inspection={inspection} questionId={question.id} />
              <SqlExpectedOutput inspection={inspection} questionId={question.id} />
              <SqlSchemaDisclosure question={question} />
            </>
          ) : null}
          {publicTests.length > 0 ? (
            <section className="study-coding-examples" aria-label="Public examples">
              <div className="study-coding-section-head">
                <h3>Examples</h3>
              </div>
              <ol className="study-coding-example-list">
                {publicTests.map((test) => (
                  <li key={test.id}>
                    <p className="study-coding-example-name">{test.name}</p>
                    {question.language === 'sql' ? (
                      <p className="muted small">
                        Run your query to compare its rows with the expected
                        output.
                      </p>
                    ) : (
                      <>
                        <OutputPreview label="Input" text={test.input ?? ''} />
                        <OutputPreview
                          label="Expected output"
                          text={test.expectedOutput ?? ''}
                        />
                      </>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </aside>

        <section className="study-coding-workbench" aria-label="Hands-on workbench">
          {showSolution ? (
            <StudyCodingSolutionPanel question={question} documentId={documentId} />
          ) : (
            <>
              <StudyCodeEditor
                value={codeText}
                onChange={onChangeCode}
                language={question.language}
                label={`Code answer for ${question.title}`}
              />
              <div className="study-coding-feedback">
                {running ? (
                  <p className="study-coding-status" role="status" aria-live="polite">
                    {progressMessage ??
                      (submitting ? 'Running all tests…' : 'Running sample tests…')}
                  </p>
                ) : null}
                {runError ? (
                  <div className="study-error" role="alert">
                    <p>{runError}</p>
                  </div>
                ) : null}
                {formatError ? (
                  <p className="study-test-error" role="alert">
                    Could not format: {formatError}
                  </p>
                ) : null}
                {result ? (
                  <section
                    className="study-coding-preview"
                    aria-label={
                      submitted ? 'Submitted test results' : 'Sample test results'
                    }
                  >
                    <StudyCodingResultDetails result={result} mode={resultMode} />
                  </section>
                ) : null}
              </div>
            </>
          )}
        </section>
      </div>

      <footer className="study-coding-actionbar">
        <div className="study-coding-nav">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!canPrevious || busy}
            onClick={onPrevious}
          >
            <Icon name="back" size={16} />
            Previous
          </button>
          <span
            className="study-coding-counter"
            aria-label={`Question ${questionNumber} of ${questionTotal}`}
          >
            {questionNumber} / {questionTotal}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!canNext || busy}
            onClick={onNext}
          >
            Next
            <Icon name="forward" size={16} />
          </button>
        </div>

        <div className="study-coding-toolbar">
          <div className="study-coding-view-toggle" role="group" aria-label="Solution view">
            <button
              type="button"
              className="study-coding-toggle-button"
              aria-pressed={!showSolution}
              onClick={() => setView('work')}
            >
              Your work
            </button>
            {submitted ? (
              <button
                type="button"
                className="study-coding-toggle-button"
                aria-pressed={showSolution}
                onClick={() => setView('solution')}
              >
                <Icon name="check" size={14} />
                Solution
              </button>
            ) : null}
          </div>
          <div className="study-coding-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={formatDisabled}
              onClick={() => void handleFormat()}
            >
              {formatting ? 'Formatting…' : 'Format'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy || formatting}
              onClick={() => {
                setFormatError(null);
                onChangeCode(question.starterCode);
              }}
            >
              <Icon name="refresh" size={14} />
              Reset
            </button>
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              disabled={busy || formatting || submitting}
              onClick={onRunSample}
            >
              <Icon name="play" size={14} />
              {running && !submitting && !checkSubmitting ? 'Running…' : 'Run'}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || formatting || submitting}
              onClick={onSubmitQuestion}
            >
              {submitting ? 'Submitting…' : 'Submit'}
            </button>
            {isLastQuestion ? (
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                disabled={busy || formatting || submitting}
                onClick={onSubmitCheck}
              >
                {checkSubmitting ? 'Submitting answers…' : 'Submit answers'}
              </button>
            ) : null}
            {running || checkSubmitting ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={onCancelRun}
              >
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      </footer>
      <p className="muted small study-coding-sample-note">
        Run checks the public examples. Submit runs every test, including hidden
        ones, and unlocks the solution.
      </p>
    </div>
  );
}
