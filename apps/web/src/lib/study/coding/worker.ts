import type { StudyCodingLanguage, StudyCodingSqlDetails } from '../../../types';
import {
  createJsSandbox,
  transpileTypeScript,
  type JsSandbox,
} from './jsSandbox';
import {
  buildPythonSessionProgram,
  buildPythonTestProgram,
  parsePythonProgramOutput,
  PYTHON_SANDBOX_INIT,
} from './pythonHarness';
import { errorMessage, truncateOutput } from './protocol';
import {
  createSqlSessionDatabase,
  inspectSqlDatabase,
  loadSqlEngine,
  runSqlScript,
  runSqlTestCase,
  type SqlExerciseInspection,
} from './sqlSandbox';
import type { Database, SqlJsStatic } from 'sql.js';

interface WorkerTestInput {
  id: string;
  name: string;
  hidden: boolean;
  input: string;
  expectedOutput: string;
}

type MainToWorker =
  | {
      type: 'prepare';
      id: number;
      language: StudyCodingLanguage;
      session: boolean;
      sqlSchema?: string;
    }
  | {
      type: 'run-test';
      id: number;
      language: StudyCodingLanguage;
      code: string;
      test: WorkerTestInput;
      sql: StudyCodingSqlDetails | null;
    }
  | {
      type: 'session-run';
      id: number;
      language: StudyCodingLanguage;
      code: string;
    }
  | {
      type: 'sql-inspect';
      id: number;
      sql: StudyCodingSqlDetails;
    };

interface WorkerSqlRun {
  passed: boolean;
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
  error?: string;
}

export interface WorkerExecutionResult {
  stdout: string;
  stderr: string;
  error?: string;
  truncated: boolean;
  durationMs: number;
  sql?: WorkerSqlRun;
  sqlResults?: Array<{ columns: string[]; rows: unknown[][]; truncated?: boolean }>;
}

type WorkerToMain =
  | { type: 'ready'; id: number }
  | { type: 'fatal'; id: number; error: string }
  | { type: 'result'; id: number; result: WorkerExecutionResult }
  | { type: 'inspection'; id: number; inspection: SqlExerciseInspection };

interface PyodideLike {
  runPython: (code: string) => unknown;
}

interface WorkerHost {
  postMessage: (message: WorkerToMain) => void;
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<MainToWorker>) => void,
  ) => void;
}

const host = self as unknown as WorkerHost;
const sendToMain = host.postMessage.bind(host);
const listen = host.addEventListener.bind(host);

interface WorkerState {
  language: StudyCodingLanguage | null;
  session: boolean;
  sandbox: JsSandbox | null;
  pyodide: PyodideLike | null;
  sql: SqlJsStatic | null;
  sqlSessionDb: Database | null;
}

const state: WorkerState = {
  language: null,
  session: false,
  sandbox: null,
  pyodide: null,
  sql: null,
  sqlSessionDb: null,
};

function appBaseUrl(): string {
  return new URL(import.meta.env.BASE_URL || '/', self.location.href).toString();
}

function studyAssetUrl(relative: string): string {
  return new URL(relative, appBaseUrl()).toString();
}

/**
 * Removes browser network and storage surfaces from the worker global after
 * trusted runtime assets (Pyodide, sql.js, TypeScript) have loaded. User code
 * then runs with no fetch/XHR/WebSocket/storage handles and no app keys.
 */
function hardenWorkerGlobals(): void {
  const target = globalThis as unknown as Record<string, unknown>;
  const blocked = [
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'importScripts',
    'indexedDB',
    'caches',
    'localStorage',
    'sessionStorage',
    'Worker',
    'SharedWorker',
    'BroadcastChannel',
    'setTimeout',
    'setInterval',
    'setImmediate',
    'queueMicrotask',
    'navigator',
    'postMessage',
    'close',
  ];
  for (const name of blocked) {
    try {
      Object.defineProperty(target, name, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {
      try {
        target[name] = undefined;
      } catch {
        // A read-only host property can remain; user code still cannot reach
        // it through the JS wrapper scope or Python harness.
      }
    }
  }
}

async function prepareRuntime(
  language: StudyCodingLanguage,
  session: boolean,
  sqlSchema: string | undefined,
): Promise<void> {
  if (language === 'javascript' || language === 'typescript' || language === 'python') {
    state.sandbox = createJsSandbox();
  }
  if (language === 'typescript') {
    // Load the local compiler chunk before hardening the global fetch handle.
    await transpileTypeScript('const __gooshReady: number = 1;');
  }
  if (language === 'python') {
    const moduleUrl = studyAssetUrl('study-runtimes/pyodide/pyodide.mjs');
    const module = (await import(/* @vite-ignore */ moduleUrl)) as {
      loadPyodide: (options: Record<string, unknown>) => Promise<PyodideLike>;
    };
    const indexURL = studyAssetUrl('study-runtimes/pyodide/');
    state.pyodide = await module.loadPyodide({
      indexURL,
      stdout: () => undefined,
      stderr: () => undefined,
    });
    state.pyodide.runPython(PYTHON_SANDBOX_INIT);
  }
  if (language === 'sql') {
    state.sql = await loadSqlEngine((file) =>
      studyAssetUrl(`study-runtimes/sql/${file}`),
    );
    if (session) {
      state.sqlSessionDb = createSqlSessionDatabase(state.sql, sqlSchema ?? '');
    }
  }
  state.language = language;
  state.session = session;
  hardenWorkerGlobals();
}

async function compileIfNeeded(
  language: StudyCodingLanguage,
  code: string,
): Promise<string> {
  if (language === 'typescript') return transpileTypeScript(code);
  return code;
}

async function runTest(message: Extract<MainToWorker, { type: 'run-test' }>): Promise<WorkerExecutionResult> {
  const startedAt = performance.now();
  const { language, code, test, sql } = message;
  if (language === 'javascript' || language === 'typescript') {
    if (!state.sandbox) throw new Error('JavaScript runtime is not ready.');
    const js = await compileIfNeeded(language, code);
    const result = state.sandbox.runFresh(js, test.input);
    return result;
  }
  if (language === 'python') {
    if (!state.pyodide) throw new Error('Python runtime is not ready.');
    const raw = state.pyodide.runPython(buildPythonTestProgram(code, test.input));
    const parsed = parsePythonProgramOutput(raw);
    if (!parsed) {
      throw new Error('Python runtime returned an unreadable result.');
    }
    return capExecution(parsed, performance.now() - startedAt);
  }
  if (language === 'sql') {
    if (!state.sql) throw new Error('SQL runtime is not ready.');
    if (!sql) throw new Error('This SQL exercise is missing its database schema.');
    const run = runSqlTestCase(state.sql, {
      schemaSql: sql.schemaSql,
      referenceQuery: sql.referenceQuery,
      userQuery: code,
    });
    return {
      stdout: run.rows.length > 0 ? formatSqlRows(run.columns, run.rows) : '',
      stderr: '',
      ...(run.error ? { error: run.error } : {}),
      truncated: run.truncated,
      durationMs: run.durationMs,
      sql: {
        passed: run.passed,
        columns: run.columns,
        rows: run.rows,
        truncated: run.truncated,
        ...(run.error ? { error: run.error } : {}),
      },
    };
  }
  throw new Error(`${language} does not run in the browser worker.`);
}

async function runSession(
  message: Extract<MainToWorker, { type: 'session-run' }>,
): Promise<WorkerExecutionResult> {
  const startedAt = performance.now();
  const { language, code } = message;
  if (language === 'javascript' || language === 'typescript') {
    if (!state.sandbox) throw new Error('JavaScript runtime is not ready.');
    const js = await compileIfNeeded(language, code);
    return state.sandbox.runSession(js);
  }
  if (language === 'python') {
    if (!state.pyodide) throw new Error('Python runtime is not ready.');
    const raw = state.pyodide.runPython(buildPythonSessionProgram(code));
    const parsed = parsePythonProgramOutput(raw);
    if (!parsed) throw new Error('Python runtime returned an unreadable result.');
    return capExecution(parsed, performance.now() - startedAt);
  }
  if (language === 'sql') {
    if (!state.sql || !state.sqlSessionDb) {
      throw new Error('SQL notebook database is not ready.');
    }
    const script = runSqlScript(state.sqlSessionDb, code);
    return {
      stdout: '',
      stderr: '',
      truncated: script.results.some((result) => result.truncated),
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      sqlResults: script.results,
    };
  }
  throw new Error(`${language} does not run in the browser worker.`);
}

function formatSqlRows(columns: string[], rows: unknown[][]): string {
  return [columns.join(' | '), ...rows.map((row) => row.map(String).join(' | '))].join(
    '\n',
  );
}

function capExecution(
  parsed: { stdout: string; stderr: string; error?: string; truncated?: boolean },
  durationMs: number,
): WorkerExecutionResult {
  const stdout = truncateOutput(parsed.stdout);
  const stderr = truncateOutput(parsed.stderr);
  const error = parsed.error ? truncateOutput(parsed.error, 1_200) : null;
  return {
    stdout: stdout.text,
    stderr: stderr.text,
    ...(error ? { error: error.text } : {}),
    truncated:
      parsed.truncated === true ||
      stdout.truncated ||
      stderr.truncated ||
      Boolean(error?.truncated),
    durationMs: Math.max(0, Math.round(durationMs)),
  };
}

listen('message', (event) => {
  const message = event.data;
  void (async () => {
    try {
      if (message.type === 'prepare') {
        await prepareRuntime(message.language, message.session, message.sqlSchema);
        sendToMain({ type: 'ready', id: message.id });
        return;
      }
      if (message.type === 'run-test') {
        const result = await runTest(message);
        sendToMain({ type: 'result', id: message.id, result });
        return;
      }
      if (message.type === 'session-run') {
        const result = await runSession(message);
        sendToMain({ type: 'result', id: message.id, result });
        return;
      }
      if (message.type === 'sql-inspect') {
        if (!state.sql) {
          state.sql = await loadSqlEngine((file) =>
            studyAssetUrl(`study-runtimes/sql/${file}`),
          );
        }
        const inspection = inspectSqlDatabase(state.sql, message.sql);
        sendToMain({ type: 'inspection', id: message.id, inspection });
      }
    } catch (error) {
      sendToMain({
        type: message.type === 'prepare' ? 'fatal' : 'fatal',
        id: message.id,
        error: errorMessage(error),
      });
    }
  })();
});
