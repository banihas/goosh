import { useRef, useState, type KeyboardEvent } from 'react';
import type {
  StudyCodingQuestion,
  StudyCodingResult,
  StudyNotebookCell,
} from '../types';
import { STUDY_CODING_LANGUAGE_META } from '../lib/study/coding/languages';
import type { StudyCodeRunner } from '../lib/study/coding/protocol';
import { StudyCodingResultDetails } from './StudyCodingResultDetails';
import { StudyCodeEditor } from './StudyCodeEditor';
import { StudyNotebook } from './StudyNotebook';
import { StudyPromptMarkdown } from './StudyPromptMarkdown';
import { Icon } from './Icons';

export interface StudyCodingWorkspaceProps {
  question: StudyCodingQuestion;
  codeText: string;
  notebookCells: StudyNotebookCell[];
  onChangeCode: (code: string) => void;
  onChangeNotebookCells: (cells: StudyNotebookCell[]) => void;
  preview: StudyCodingResult | null;
  running: boolean;
  progressMessage: string | null;
  runError: string | null;
  onRunSample: () => void;
  onCancelRun: () => void;
  runner: StudyCodeRunner;
  disabled?: boolean;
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

/**
 * LeetCode-style split workspace: problem statement and public examples on the
 * left, editor / sample tests / scratch notebook on the right. Hidden tests
 * are never rendered here and are not sent to the runner until submission.
 */
export function StudyCodingWorkspace({
  question,
  codeText,
  notebookCells,
  onChangeCode,
  onChangeNotebookCells,
  preview,
  running,
  progressMessage,
  runError,
  onRunSample,
  onCancelRun,
  runner,
  disabled = false,
}: StudyCodingWorkspaceProps) {
  const [tab, setTab] = useState<'code' | 'notebook'>('code');
  const codeTabRef = useRef<HTMLButtonElement>(null);
  const notebookTabRef = useRef<HTMLButtonElement>(null);
  const meta = STUDY_CODING_LANGUAGE_META[question.language];
  const publicTests = question.tests.filter((test) => !test.hidden);
  const codeTabId = `study-code-tab-${question.id}`;
  const notebookTabId = `study-notebook-tab-${question.id}`;
  const codePanelId = `study-code-panel-${question.id}`;
  const notebookPanelId = `study-notebook-panel-${question.id}`;

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: 'code' | 'notebook' | null = null;
    if (event.key === 'ArrowLeft' || event.key === 'Home') next = 'code';
    if (event.key === 'ArrowRight' || event.key === 'End') next = 'notebook';
    if (!next) return;
    event.preventDefault();
    setTab(next);
    (next === 'code' ? codeTabRef : notebookTabRef).current?.focus();
  };

  return (
    <div className="study-coding-workspace">
      <section className="study-coding-problem" aria-labelledby={`study-coding-title-${question.id}`}>
        <div className="study-coding-heading">
          <span className="study-coding-language">{meta.label}</span>
          <h2 id={`study-coding-title-${question.id}`} className="study-coding-title">
            {question.title}
          </h2>
        </div>
        <StudyPromptMarkdown content={question.prompt} />
        <div className="study-coding-editor-hint">
          <StudyPromptMarkdown content={meta.editorHint} />
        </div>
        {question.language === 'sql' && question.sql ? (
          <section className="study-coding-examples" aria-label="Exercise database">
            <h3>Database</h3>
            <p className="muted small">
              Each run starts from a fresh in-memory copy of this schema and seed
              data.
            </p>
            <pre className="study-code-block">
              <code>{question.sql.schemaSql}</code>
            </pre>
          </section>
        ) : null}
        {publicTests.length > 0 ? (
          <section className="study-coding-examples" aria-label="Public examples">
            <h3>Public examples</h3>
            <ol className="study-coding-example-list">
              {publicTests.map((test) => (
                <li key={test.id}>
                  <p className="study-coding-example-name">{test.name}</p>
                  {question.language === 'sql' ? (
                    <p className="muted small">
                      Run your query to compare its rows with the expected result.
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
      </section>

      <section className="study-coding-workbench" aria-label="Hands-on workbench">
        <div className="study-coding-tabs" role="tablist" aria-label="Hands-on workspace" onKeyDown={handleTabKeyDown}>
          <button
            ref={codeTabRef}
            type="button"
            role="tab"
            id={codeTabId}
            className="study-coding-tab"
            aria-selected={tab === 'code'}
            aria-controls={codePanelId}
            tabIndex={tab === 'code' ? 0 : -1}
            onClick={() => setTab('code')}
          >
            Code
          </button>
          <button
            ref={notebookTabRef}
            type="button"
            role="tab"
            id={notebookTabId}
            className="study-coding-tab"
            aria-selected={tab === 'notebook'}
            aria-controls={notebookPanelId}
            tabIndex={tab === 'notebook' ? 0 : -1}
            onClick={() => setTab('notebook')}
          >
            Notebook
          </button>
        </div>

        {tab === 'code' ? (
          <div
            role="tabpanel"
            id={codePanelId}
            aria-labelledby={codeTabId}
            className="study-coding-panel"
          >
            <StudyCodeEditor
              value={codeText}
              onChange={onChangeCode}
              language={question.language}
              label={`Code answer for ${question.title}`}
            />
            <div className="study-coding-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={disabled || running}
                onClick={() => onChangeCode(question.starterCode)}
              >
                <Icon name="refresh" size={14} />
                Reset to starter
              </button>
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                disabled={disabled || running}
                onClick={onRunSample}
              >
                <Icon name="play" size={14} />
                {running ? 'Running sample tests…' : 'Run sample tests'}
              </button>
              {running ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={onCancelRun}
                >
                  Cancel
                </button>
              ) : null}
            </div>
            <p className="muted small study-coding-sample-note">
              Sample tests are the public examples only. Hidden tests run when you
              submit the check.
            </p>
            {running ? (
              <p className="study-coding-status" role="status" aria-live="polite">
                {progressMessage ?? 'Running sample tests…'}
              </p>
            ) : null}
            {runError ? (
              <div className="study-error" role="alert">
                <p>{runError}</p>
              </div>
            ) : null}
            {preview ? (
              <section className="study-coding-preview" aria-label="Sample test results">
                <StudyCodingResultDetails result={preview} mode="sample" />
              </section>
            ) : null}
          </div>
        ) : (
          <div
            role="tabpanel"
            id={notebookPanelId}
            aria-labelledby={notebookTabId}
            className="study-coding-panel"
          >
            <StudyNotebook
              key={question.id}
              question={question}
              cells={notebookCells}
              onChangeCells={onChangeNotebookCells}
              runner={runner}
              disabled={disabled}
            />
          </div>
        )}
      </section>
    </div>
  );
}
