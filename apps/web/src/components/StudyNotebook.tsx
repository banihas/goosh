import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { StudyCodingQuestion, StudyNotebookCell } from '../types';
import {
  addNotebookCell,
  executeNotebookCells,
  moveNotebookCell,
  removeNotebookCell,
  updateNotebookCell,
} from '../lib/study/coding/notebook';
import {
  defaultNotebookCells,
  displaySqlValue,
  type StudyCodeNotebookRunResult,
  type StudyCodeNotebookSession,
  type StudyCodeRunner,
} from '../lib/study/coding/protocol';
import { StudyCodeEditor } from './StudyCodeEditor';
import { Icon } from './Icons';
import { StudyPromptMarkdown } from './StudyPromptMarkdown';

function NotebookSqlResult({
  result,
}: {
  result: NonNullable<StudyCodeNotebookRunResult['sqlResults']>[number];
}) {
  return (
    <div className="study-sql-result">
      <div className="study-sql-scroll">
        <table className="study-sql-table">
          <thead>
            <tr>
              {result.columns.map((column, index) => (
                <th key={`${column}-${index}`} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.length === 0 ? (
              <tr>
                <td colSpan={result.columns.length || 1} className="muted">
                  No rows returned.
                </td>
              </tr>
            ) : (
              result.rows.map((row, rowIndex) => (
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
      {result.truncated ? (
        <p className="muted small">Only the first rows are shown.</p>
      ) : null}
    </div>
  );
}

function NotebookOutput({ result }: { result: StudyCodeNotebookRunResult }) {
  return (
    <div className="study-notebook-output-body">
      <div className="study-test-meta">
        <span>{result.durationMs} ms</span>
        {result.timedOut ? <span>Timed out</span> : null}
        {result.truncated ? <span>Output truncated</span> : null}
      </div>
      {result.compileError ? (
        <div className="study-error" role="alert">
          <p>
            <strong>Compile error</strong>
          </p>
          <pre className="study-code-block">
            <code>{result.compileError}</code>
          </pre>
        </div>
      ) : null}
      {result.error ? (
        <p className="study-test-error" role="alert">
          {result.error}
        </p>
      ) : null}
      {result.stdout ? (
        <div className="study-test-output">
          <span className="study-answer-label">Output</span>
          <pre className="study-code-block">
            <code>{result.stdout}</code>
          </pre>
        </div>
      ) : null}
      {result.stderr ? (
        <div className="study-test-output">
          <span className="study-answer-label">Error output</span>
          <pre className="study-code-block">
            <code>{result.stderr}</code>
          </pre>
        </div>
      ) : null}
      {result.sqlResults?.map((sqlResult, index) =>
        sqlResult.columns.length > 0 ? (
          <NotebookSqlResult key={index} result={sqlResult} />
        ) : (
          <p key={index} className="muted small">
            Statement completed.
          </p>
        ),
      )}
      {!result.error &&
      !result.compileError &&
      !result.stdout &&
      !result.stderr &&
      (result.sqlResults?.length ?? 0) === 0 ? (
        <p className="muted small">Cell ran with no output.</p>
      ) : null}
    </div>
  );
}

export interface StudyNotebookProps {
  question: StudyCodingQuestion;
  cells: StudyNotebookCell[];
  onChangeCells: (cells: StudyNotebookCell[]) => void;
  runner: StudyCodeRunner;
  disabled?: boolean;
}

/**
 * Scratchpad notebook beside the graded editor. Cells share one interpreter
 * namespace (or one in-memory SQLite database) for JS/TS/Python/SQL. Go and
 * Rust cells run as independent programs and say so in the UI.
 */
export function StudyNotebook({
  question,
  cells,
  onChangeCells,
  runner,
  disabled = false,
}: StudyNotebookProps) {
  const [outputs, setOutputs] = useState<Record<string, StudyCodeNotebookRunResult>>({});
  const [runningCellId, setRunningCellId] = useState<string | null>(null);
  const [runningAll, setRunningAll] = useState(false);
  const [reactive, setReactive] = useState(false);
  const sessionRef = useRef<StudyCodeNotebookSession | null>(null);
  const controllersRef = useRef<Set<AbortController>>(new Set());
  const runTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const cellsRef = useRef(cells);
  cellsRef.current = cells;
  const questionIdRef = useRef(question.id);
  questionIdRef.current = question.id;

  const ensureSession = useCallback(() => {
    if (!sessionRef.current) {
      sessionRef.current = runner.createSession(question.language, {
        ...(question.sql ? { sqlSchema: question.sql.schemaSql } : {}),
      });
    }
    return sessionRef.current;
  }, [question.language, question.sql, runner]);

  const closeSession = useCallback(() => {
    sessionRef.current?.close();
    sessionRef.current = null;
  }, []);

  const cancelActiveRuns = useCallback(() => {
    runTokenRef.current += 1;
    for (const controller of controllersRef.current) controller.abort();
    controllersRef.current.clear();
    setRunningAll(false);
    setRunningCellId(null);
  }, []);

  const beginRun = useCallback(() => {
    for (const controller of controllersRef.current) controller.abort();
    controllersRef.current.clear();
    runTokenRef.current += 1;
    const controller = new AbortController();
    controllersRef.current.add(controller);
    return { controller, token: runTokenRef.current, questionId: question.id };
  }, [question.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runTokenRef.current += 1;
      for (const controller of controllersRef.current) controller.abort();
      controllersRef.current.clear();
      closeSession();
    };
  }, [closeSession]);

  const runCell = async (cell: StudyNotebookCell) => {
    if (disabled || cell.kind !== 'code') return;
    const { controller, token, questionId } = beginRun();
    setRunningAll(false);
    setRunningCellId(cell.id);
    setOutputs((previous) => {
      const next = { ...previous };
      delete next[cell.id];
      return next;
    });
    try {
      const session = ensureSession();
      const result = await session.run(cell.content, { signal: controller.signal });
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        runTokenRef.current !== token ||
        questionIdRef.current !== questionId
      ) {
        return;
      }
      setOutputs((previous) => ({ ...previous, [cell.id]: result }));
    } catch (error) {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        runTokenRef.current !== token
      ) {
        return;
      }
      setOutputs((previous) => ({
        ...previous,
        [cell.id]: {
          stdout: '',
          stderr: '',
          error: error instanceof Error ? error.message : 'This cell could not run.',
          durationMs: 0,
        },
      }));
    } finally {
      controllersRef.current.delete(controller);
      if (mountedRef.current && runTokenRef.current === token) {
        setRunningCellId(null);
      }
    }
  };

  const runAll = useCallback(async () => {
    if (disabled) return;
    const currentCells = cellsRef.current;
    if (!currentCells.some((cell) => cell.kind === 'code')) return;
    const { controller, token, questionId } = beginRun();
    setRunningAll(true);
    setRunningCellId(null);
    setOutputs((previous) => {
      const next = { ...previous };
      for (const cell of currentCells) {
        if (cell.kind === 'code') delete next[cell.id];
      }
      return next;
    });
    try {
      const session = ensureSession();
      await executeNotebookCells({
        cells: currentCells,
        session,
        signal: controller.signal,
        onCellStart: (cell) => {
          if (
            mountedRef.current &&
            runTokenRef.current === token &&
            questionIdRef.current === questionId
          ) {
            setRunningCellId(cell.id);
          }
        },
        onCellResult: (cell, result) => {
          if (
            mountedRef.current &&
            runTokenRef.current === token &&
            questionIdRef.current === questionId
          ) {
            setOutputs((previous) => ({ ...previous, [cell.id]: result }));
          }
        },
      });
    } finally {
      controllersRef.current.delete(controller);
      if (mountedRef.current && runTokenRef.current === token) {
        setRunningAll(false);
        setRunningCellId(null);
      }
    }
  }, [beginRun, disabled, ensureSession]);

  useEffect(() => {
    if (!reactive || disabled) return;
    const timer = setTimeout(() => {
      void runAll();
    }, 600);
    return () => clearTimeout(timer);
  }, [cells, reactive, disabled, runAll]);

  const handleReset = () => {
    cancelActiveRuns();
    closeSession();
    setOutputs({});
    onChangeCells(defaultNotebookCells(question.starterCode));
  };

  const handleRemove = (cellId: string) => {
    cancelActiveRuns();
    setOutputs((previous) => {
      if (!(cellId in previous)) return previous;
      const next = { ...previous };
      delete next[cellId];
      return next;
    });
    onChangeCells(removeNotebookCell(cells, cellId));
  };

  const sharedNamespace = question.language !== 'go' && question.language !== 'rust';
  const sessionNote =
    question.language === 'sql'
      ? 'SQL cells share one in-memory database built from the exercise schema. Reset restarts it.'
      : sharedNamespace
        ? 'Code cells share one session namespace while this notebook is open. Notebooks are scratch work and are not graded.'
        : 'Go and Rust cells compile and run one at a time; variables do not carry between cells. Notebooks are scratch work and are not graded.';

  return (
    <div className="study-notebook">
      <div className="study-notebook-toolbar">
        <div className="study-notebook-toolbar-group">
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            disabled={disabled || runningAll}
            onClick={() => void runAll()}
          >
            <Icon name="play" size={14} />
            {runningAll ? 'Running cells…' : 'Run all'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={disabled}
            onClick={() => onChangeCells(addNotebookCell(cells, 'code', ''))}
          >
            <Icon name="plus" size={14} />
            Code cell
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={disabled}
            onClick={() => onChangeCells(addNotebookCell(cells, 'markdown', ''))}
          >
            <Icon name="plus" size={14} />
            Note
          </button>
        </div>
        <div className="study-notebook-toolbar-group">
          <label className="study-notebook-option">
            <input
              type="checkbox"
              checked={reactive}
              disabled={disabled}
              onChange={(event) => setReactive(event.target.checked)}
            />
            <span>Reactive: rerun after edits</span>
          </label>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={disabled}
            onClick={handleReset}
          >
            Reset notebook
          </button>
        </div>
      </div>
      <p className="muted small">{sessionNote}</p>
      <ol className="study-notebook-cells">
        {cells.map((cell, index) => {
          const cellRunning = runningCellId === cell.id;
          const output = outputs[cell.id];
          return (
            <li key={cell.id} className="study-notebook-cell">
              <div className="study-notebook-cell-head">
                <span className="study-notebook-cell-label">
                  {cell.kind === 'code' ? `Code cell ${index + 1}` : `Note ${index + 1}`}
                </span>
                <div className="study-notebook-cell-actions">
                  {cell.kind === 'code' ? (
                    <button
                      type="button"
                      className="btn btn-tonal btn-sm"
                      disabled={disabled || cellRunning}
                      onClick={() => void runCell(cell)}
                    >
                      {cellRunning ? 'Running…' : 'Run'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Move ${cell.kind === 'code' ? 'code cell' : 'note'} ${index + 1} up`}
                    disabled={disabled || index === 0}
                    onClick={() => onChangeCells(moveNotebookCell(cells, cell.id, -1))}
                  >
                    <Icon name="arrow-up" size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Move ${cell.kind === 'code' ? 'code cell' : 'note'} ${index + 1} down`}
                    disabled={disabled || index === cells.length - 1}
                    onClick={() => onChangeCells(moveNotebookCell(cells, cell.id, 1))}
                  >
                    <Icon name="arrow-down" size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${cell.kind === 'code' ? 'code cell' : 'note'} ${index + 1}`}
                    disabled={disabled || cells.length <= 1}
                    onClick={() => handleRemove(cell.id)}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </div>
              {cell.kind === 'code' ? (
                <StudyCodeEditor
                  value={cell.content}
                  onChange={(content) =>
                    onChangeCells(updateNotebookCell(cells, cell.id, content))
                  }
                  language={question.language}
                  label={`Notebook code cell ${index + 1}`}
                  compact
                />
              ) : (
                <>
                  <textarea
                    className="study-notebook-note"
                    aria-label={`Notebook note ${index + 1}`}
                    rows={3}
                    value={cell.content}
                    placeholder="Write a Markdown note…"
                    disabled={disabled}
                    onChange={(event) =>
                      onChangeCells(updateNotebookCell(cells, cell.id, event.target.value))
                    }
                  />
                  {cell.content.trim() ? (
                    <div className="study-notebook-preview">
                      <StudyPromptMarkdown content={cell.content} />
                    </div>
                  ) : null}
                </>
              )}
              {cell.kind === 'code' && (output || cellRunning) ? (
                <div className="study-notebook-output">
                  {cellRunning && !output ? (
                    <p className="muted small" role="status">
                      Running…
                    </p>
                  ) : output ? (
                    <NotebookOutput result={output} />
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
