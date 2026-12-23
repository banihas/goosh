import type { StudyCodingResult, StudyCodingTestOutcome } from '../types';
import { displaySqlValue } from '../lib/study/coding/protocol';

function SqlTable({ outcome }: { outcome: StudyCodingTestOutcome }) {
  const columns = outcome.columns ?? [];
  const rows = outcome.rows ?? [];
  if (columns.length === 0) {
    return <p className="muted small">The query returned no columns.</p>;
  }
  return (
    <div className="study-sql-result">
      <div className="study-sql-scroll">
        <table className="study-sql-table">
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
      {outcome.rowsTruncated ? (
        <p className="muted small">Only the first rows are shown.</p>
      ) : null}
    </div>
  );
}

function OutputBlock({ label, text }: { label: string; text: string }) {
  return (
    <div className="study-test-output">
      <span className="study-answer-label">{label}</span>
      <pre className="study-code-block">
        <code>{text.length > 0 ? text : '(empty)'}</code>
      </pre>
    </div>
  );
}

function PublicTestDetails({
  outcome,
  language,
}: {
  outcome: StudyCodingTestOutcome;
  language: StudyCodingResult['language'];
}) {
  if (language === 'sql') {
    return <SqlTable outcome={outcome} />;
  }
  return (
    <div className="study-test-details">
      {outcome.input !== undefined ? (
        <OutputBlock label="Input" text={outcome.input} />
      ) : null}
      {outcome.expectedOutput !== undefined ? (
        <OutputBlock label="Expected output" text={outcome.expectedOutput} />
      ) : null}
      {outcome.stdout || outcome.error ? (
        <OutputBlock label="Your output" text={outcome.stdout} />
      ) : null}
      {outcome.stderr ? (
        <OutputBlock label="Error output" text={outcome.stderr} />
      ) : null}
    </div>
  );
}

export function StudyCodingResultDetails({
  result,
  mode,
}: {
  result: StudyCodingResult;
  mode: 'sample' | 'final';
}) {
  const visible =
    mode === 'sample'
      ? result.results.filter((outcome) => !outcome.hidden)
      : result.results;
  const passedCount = visible.filter((outcome) => outcome.passed).length;
  let hiddenIndex = 0;
  return (
    <div className="study-coding-results">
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
      {visible.length === 0 ? (
        <p className="muted small">No test results were recorded.</p>
      ) : (
        <>
          <p className="study-coding-results-summary" role="status">
            {mode === 'sample'
              ? `${passedCount} of ${visible.length} sample ${visible.length === 1 ? 'test' : 'tests'} passed.`
              : `${passedCount} of ${visible.length} ${visible.length === 1 ? 'test' : 'tests'} passed.`}
          </p>
          <ol className="study-test-list">
            {visible.map((outcome) => {
              const isHiddenFinal = outcome.hidden && mode === 'final';
              if (isHiddenFinal) hiddenIndex += 1;
              return (
                <li
                  key={outcome.testId}
                  className={`study-test-item${outcome.passed ? ' is-passed' : ' is-failed'}`}
                >
                  <div className="study-test-head">
                    <span className="study-test-name">
                      {isHiddenFinal
                        ? `Hidden test ${hiddenIndex}`
                        : outcome.name}
                    </span>
                    <span
                      className="study-status-badge"
                      data-status={outcome.passed ? 'correct' : 'incorrect'}
                    >
                      {outcome.passed ? 'Passed' : 'Failed'}
                    </span>
                  </div>
                  {isHiddenFinal ? null : (
                    <>
                      <div className="study-test-meta">
                        <span>{outcome.durationMs} ms</span>
                        {outcome.timedOut ? <span>Timed out</span> : null}
                        {outcome.truncated ? <span>Output truncated</span> : null}
                      </div>
                      {outcome.error ? (
                        <p className="study-test-error" role="alert">
                          {outcome.error}
                        </p>
                      ) : null}
                      <PublicTestDetails
                        outcome={outcome}
                        language={result.language}
                      />
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
      {mode === 'sample' ? (
        <p className="muted small">
          Sample tests are the public examples. Hidden tests run when you submit.
        </p>
      ) : null}
    </div>
  );
}
