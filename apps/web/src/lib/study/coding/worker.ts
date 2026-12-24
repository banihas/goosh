import { Effect } from 'effect';
import type { StudyCodingLanguage, StudyCodingSqlDetails } from '../../../types';
import { failureMessage, OperationFailure } from '../../effect/errors';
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
  loadSqlEngineEffect,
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

function attemptSync<T>(
  run: () => T,
): Effect.Effect<T, OperationFailure> {
  return Effect.try({
    try: run,
    catch: (cause) =>
      new OperationFailure({ message: failureMessage(cause), cause }),
  });
}

function attemptAsync<T>(
  run: () => PromiseLike<T>,
): Effect.Effect<T, OperationFailure> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new OperationFailure({ message: failureMessage(cause), cause }),
  });
}

function prepareRuntime(
  language: StudyCodingLanguage,
  session: boolean,
  sqlSchema: string | undefined,
): Effect.Effect<void, OperationFailure> {
  return Effect.gen(function* () {
    if (
      language === 'javascript' ||
      language === 'typescript' ||
      language === 'python'
    ) {
      state.sandbox = createJsSandbox();
    }
    if (language === 'typescript') {
      // Load the local compiler chunk before hardening the global fetch handle.
      yield* attemptAsync(() =>
        transpileTypeScript('const __gooshReady: number = 1;'),
      );
    }
    if (language === 'python') {
      const moduleUrl = studyAssetUrl('study-runtimes/pyodide/pyodide.mjs');
      const module = yield* attemptAsync(
        () =>
          import(/* @vite-ignore */ moduleUrl) as Promise<{
            loadPyodide: (
              options: Record<string, unknown>,
            ) => Promise<PyodideLike>;
          }>,
      );
      const indexURL = studyAssetUrl('study-runtimes/pyodide/');
      const pyodide = yield* attemptAsync(() =>
        module.loadPyodide({
          indexURL,
          stdout: () => undefined,
          stderr: () => undefined,
        }),
      );
      state.pyodide = pyodide;
      yield* attemptSync(() => pyodide.runPython(PYTHON_SANDBOX_INIT));
    }
    if (language === 'sql') {
      const sql = yield* loadSqlEngineEffect((file) =>
        studyAssetUrl(`study-runtimes/sql/${file}`),
      );
      state.sql = sql;
      if (session) {
        const sqlSessionDb = yield* attemptSync(() =>
          createSqlSessionDatabase(sql, sqlSchema ?? ''),
        );
        state.sqlSessionDb = sqlSessionDb;
      }
    }
    state.language = language;
    state.session = session;
    yield* Effect.sync(() => hardenWorkerGlobals());
  });
}

function compileIfNeeded(
  language: StudyCodingLanguage,
  code: string,
): Effect.Effect<string, OperationFailure> {
  if (language === 'typescript') {
    return attemptAsync(() => transpileTypeScript(code));
  }
  return Effect.succeed(code);
}

function runTest(
  message: Extract<MainToWorker, { type: 'run-test' }>,
): Effect.Effect<WorkerExecutionResult, OperationFailure> {
  return Effect.gen(function* () {
    const startedAt = performance.now();
    const { language, code, test, sql } = message;
    if (language === 'javascript' || language === 'typescript') {
      const sandbox = state.sandbox;
      if (!sandbox) {
        return yield* Effect.fail(
          new OperationFailure({ message: 'JavaScript runtime is not ready.' }),
        );
      }
      const js = yield* compileIfNeeded(language, code);
      return yield* attemptSync(() => sandbox.runFresh(js, test.input));
    }
    if (language === 'python') {
      const pyodide = state.pyodide;
      if (!pyodide) {
        return yield* Effect.fail(
          new OperationFailure({ message: 'Python runtime is not ready.' }),
        );
      }
      const raw = yield* attemptSync(() =>
        pyodide.runPython(buildPythonTestProgram(code, test.input)),
      );
      const parsed = yield* attemptSync(() => parsePythonProgramOutput(raw));
      if (!parsed) {
        return yield* Effect.fail(
          new OperationFailure({
            message: 'Python runtime returned an unreadable result.',
          }),
        );
      }
      return capExecution(parsed, performance.now() - startedAt);
    }
    if (language === 'sql') {
      if (!state.sql) {
        return yield* Effect.fail(
          new OperationFailure({ message: 'SQL runtime is not ready.' }),
        );
      }
      if (!sql) {
        return yield* Effect.fail(
          new OperationFailure({
            message: 'This SQL exercise is missing its database schema.',
          }),
        );
      }
      const activeSql = state.sql;
      const run = yield* attemptSync(() =>
        runSqlTestCase(activeSql, {
          schemaSql: sql.schemaSql,
          referenceQuery: sql.referenceQuery,
          userQuery: code,
        }),
      );
      return {
        stdout:
          run.rows.length > 0 ? formatSqlRows(run.columns, run.rows) : '',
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
    return yield* Effect.fail(
      new OperationFailure({
        message: `${language} does not run in the browser worker.`,
      }),
    );
  });
}

function runSession(
  message: Extract<MainToWorker, { type: 'session-run' }>,
): Effect.Effect<WorkerExecutionResult, OperationFailure> {
  return Effect.gen(function* () {
    const startedAt = performance.now();
    const { language, code } = message;
    if (language === 'javascript' || language === 'typescript') {
      const sandbox = state.sandbox;
      if (!sandbox) {
        return yield* Effect.fail(
          new OperationFailure({ message: 'JavaScript runtime is not ready.' }),
        );
      }
      const js = yield* compileIfNeeded(language, code);
      return yield* attemptSync(() => sandbox.runSession(js));
    }
    if (language === 'python') {
      const pyodide = state.pyodide;
      if (!pyodide) {
        return yield* Effect.fail(
          new OperationFailure({ message: 'Python runtime is not ready.' }),
        );
      }
      const raw = yield* attemptSync(() =>
        pyodide.runPython(buildPythonSessionProgram(code)),
      );
      const parsed = yield* attemptSync(() => parsePythonProgramOutput(raw));
      if (!parsed) {
        return yield* Effect.fail(
          new OperationFailure({
            message: 'Python runtime returned an unreadable result.',
          }),
        );
      }
      return capExecution(parsed, performance.now() - startedAt);
    }
    if (language === 'sql') {
      const { sql: activeSql, sqlSessionDb } = state;
      if (!activeSql || !sqlSessionDb) {
        return yield* Effect.fail(
          new OperationFailure({
            message: 'SQL notebook database is not ready.',
          }),
        );
      }
      const script = yield* attemptSync(() =>
        runSqlScript(sqlSessionDb, code),
      );
      return {
        stdout: '',
        stderr: '',
        truncated: script.results.some((result) => result.truncated),
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        sqlResults: script.results,
      };
    }
    return yield* Effect.fail(
      new OperationFailure({
        message: `${language} does not run in the browser worker.`,
      }),
    );
  });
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

function handleMessage(
  message: MainToWorker,
): Effect.Effect<WorkerToMain, OperationFailure> {
  return Effect.gen(function* () {
    if (message.type === 'prepare') {
      yield* prepareRuntime(
        message.language,
        message.session,
        message.sqlSchema,
      );
      return { type: 'ready', id: message.id };
    }
    if (message.type === 'run-test') {
      const result = yield* runTest(message);
      return { type: 'result', id: message.id, result };
    }
    if (message.type === 'session-run') {
      const result = yield* runSession(message);
      return { type: 'result', id: message.id, result };
    }
    if (!state.sql) {
      state.sql = yield* loadSqlEngineEffect((file) =>
        studyAssetUrl(`study-runtimes/sql/${file}`),
      );
    }
    const activeSql = state.sql;
    const inspection = yield* attemptSync(() =>
      inspectSqlDatabase(activeSql, message.sql),
    );
    return { type: 'inspection', id: message.id, inspection };
  });
}

listen('message', (event) => {
  const message = event.data;
  void Effect.runPromise(handleMessage(message)).then(
    (reply) => sendToMain(reply),
    (error: unknown) =>
      sendToMain({
        type: 'fatal',
        id: message.id,
        error: errorMessage(error),
      }),
  );
});
