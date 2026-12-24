import { invoke } from '@tauri-apps/api/core';
import type {
  StudyCodingLanguage,
  StudyCodingSqlDetails,
  StudyCodingTest,
  StudyCodingTestOutcome,
} from '../../../types';
import { isTauriRuntime } from '../../platform';
import { StudyError } from '../provider';
import {
  STUDY_CODE_PREPARE_TIMEOUT_MS,
  STUDY_CODE_TEST_TIMEOUT_MS,
  buildCodeRunPayload,
  compareProgramOutput,
  errorMessage,
  truncateOutput,
  type StudyCodeNotebookSession,
  type StudyCodeRunOptions,
  type StudyCodeRunOutcome,
  type StudyCodeRunRequest,
  type StudyCodeRunner,
} from './protocol';
import type { SqlExerciseInspection } from './sqlSandbox';

export interface WorkerLike {
  postMessage: (message: unknown) => void;
  terminate: () => void;
  addEventListener: (
    type: 'message',
    listener: (event: { data: WorkerMessage }) => void,
  ) => void;
  removeEventListener?: (
    type: 'message',
    listener: (event: { data: WorkerMessage }) => void,
  ) => void;
}

export type WorkerMessage =
  | { type: 'ready'; id: number }
  | { type: 'fatal'; id: number; error: string }
  | { type: 'inspection'; id: number; inspection: SqlExerciseInspection }
  | {
      type: 'result';
      id: number;
      result: {
        stdout?: string;
        stderr?: string;
        error?: string;
        truncated?: boolean;
        durationMs?: number;
        sql?: {
          passed: boolean;
          columns: string[];
          rows: unknown[][];
          truncated: boolean;
          error?: string;
        };
        sqlResults?: Array<{
          columns: string[];
          rows: unknown[][];
          truncated?: boolean;
        }>;
      };
    };

interface WorkerTestPayload {
  id: string;
  name: string;
  hidden: boolean;
  input: string;
  expectedOutput: string;
}

interface WorkerRunPayload {
  language: StudyCodingLanguage;
  code: string;
  tests: WorkerTestPayload[];
  sql: StudyCodingSqlDetails | null;
}

class WorkerTimeoutError extends Error {
  constructor() {
    super('Worker timed out.');
    this.name = 'WorkerTimeoutError';
  }
}

export interface StudyCodeRunnerDeps {
  createWorker?: () => WorkerLike;
  useTauri?: () => boolean;
}

function defaultCreateWorker(): WorkerLike {
  return new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

let nextRequestId = 1;
let nextRunId = 1;

interface PendingRequestOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

function requestWorker(
  worker: WorkerLike,
  message: { id: number } & Record<string, unknown>,
  options: PendingRequestOptions,
): Promise<WorkerMessage> {
  const { promise, resolve, reject } = Promise.withResolvers<WorkerMessage>();
  if (options.signal?.aborted) {
    reject(new StudyError('cancelled', 'Run cancelled.'));
    return promise;
  }
  let settled = false;
  const cleanup = () => {
    clearTimeout(timer);
    worker.removeEventListener?.('message', listener);
    options.signal?.removeEventListener('abort', onAbort);
  };
  const finish = (handler: () => void) => {
    if (settled) return;
    settled = true;
    cleanup();
    handler();
  };
  const listener = (event: { data: WorkerMessage }) => {
    const data = event.data;
    if (!data || data.id !== message.id) return;
    finish(() => resolve(data));
  };
  const onAbort = () => {
    finish(() => reject(new StudyError('cancelled', 'Run cancelled.')));
  };
  const timer = setTimeout(() => {
    finish(() => reject(new WorkerTimeoutError()));
  }, options.timeoutMs);
  worker.addEventListener('message', listener);
  options.signal?.addEventListener('abort', onAbort, { once: true });
  worker.postMessage(message);
  return promise;
}

function runtimePrepMessage(language: StudyCodingLanguage): string {
  if (language === 'python') return 'Loading the local Python runtime…';
  if (language === 'sql') return 'Loading the local SQL runtime…';
  if (language === 'typescript') return 'Loading the local TypeScript compiler…';
  return 'Starting the local JavaScript sandbox…';
}

function toProgramOutcome(
  test: StudyCodingTest,
  result: {
    stdout?: string;
    stderr?: string;
    error?: string;
    truncated?: boolean;
    durationMs?: number;
  },
): StudyCodingTestOutcome {
  const stdout = truncateOutput(result.stdout ?? '');
  const stderr = truncateOutput(result.stderr ?? '');
  return {
    testId: test.id,
    name: test.name,
    hidden: test.hidden,
    passed:
      !result.error &&
      !result.truncated &&
      compareProgramOutput(stdout.text, test.expectedOutput ?? ''),
    stdout: stdout.text,
    stderr: stderr.text,
    input: test.input ?? '',
    expectedOutput: test.expectedOutput ?? '',
    ...(result.error ? { error: result.error } : {}),
    ...(result.truncated || stdout.truncated || stderr.truncated
      ? { truncated: true }
      : {}),
    durationMs: Math.max(0, Math.round(result.durationMs ?? 0)),
  };
}

function toSqlOutcome(
  test: StudyCodingTest,
  result: NonNullable<Extract<WorkerMessage, { type: 'result' }>['result']['sql']>,
): StudyCodingTestOutcome {
  return {
    testId: test.id,
    name: test.name,
    hidden: test.hidden,
    passed: result.passed && !result.error,
    stdout: '',
    stderr: '',
    ...(result.error ? { error: result.error } : {}),
    ...(result.truncated ? { truncated: true } : {}),
    durationMs: 0,
    columns: result.columns,
    rows: result.rows,
    rowsTruncated: result.truncated,
  };
}

interface SuiteContext {
  worker: WorkerLike | null;
  prepareFatal: string | null;
}

async function disposeWorker(context: SuiteContext): Promise<void> {
  if (context.worker) {
    context.worker.terminate();
    context.worker = null;
  }
}

async function ensurePrepared(
  context: SuiteContext,
  language: StudyCodingLanguage,
  createWorker: () => WorkerLike,
  signal: AbortSignal | undefined,
  onProgress?: StudyCodeRunOptions['onProgress'],
): Promise<boolean> {
  if (context.worker) return true;
  if (context.prepareFatal) return false;
  const worker = createWorker();
  context.worker = worker;
  onProgress?.({
    stage: 'preparing',
    language,
    message: runtimePrepMessage(language),
  });
  try {
    const reply = await requestWorker(
      worker,
      { type: 'prepare', id: nextRequestId++, language, session: false },
      { timeoutMs: STUDY_CODE_PREPARE_TIMEOUT_MS, signal },
    );
    if (reply.type === 'fatal') {
      context.prepareFatal = reply.error;
      await disposeWorker(context);
      return false;
    }
    return reply.type === 'ready';
  } catch (error) {
    await disposeWorker(context);
    if (error instanceof StudyError && error.code === 'cancelled') throw error;
    context.prepareFatal =
      error instanceof WorkerTimeoutError
        ? 'The local runner took too long to start.'
        : errorMessage(error);
    return false;
  }
}

/**
 * Runs a suite of tests one at a time inside disposable dedicated workers.
 * A timed-out or crashed worker is terminated and a fresh one takes over the
 * remaining tests, so one bad test cannot wedge the page.
 */
export async function runWorkerSuite(
  payload: WorkerRunPayload,
  options: StudyCodeRunOptions & { createWorker?: () => WorkerLike } = {},
): Promise<StudyCodeRunOutcome> {
  const createWorker = options.createWorker ?? defaultCreateWorker;
  const timeoutMs = options.timeoutMs ?? STUDY_CODE_TEST_TIMEOUT_MS;
  const context: SuiteContext = { worker: null, prepareFatal: null };
  const results: StudyCodingTestOutcome[] = [];
  const total = payload.tests.length;
  try {
    for (let index = 0; index < total; index += 1) {
      if (options.signal?.aborted) {
        throw new StudyError('cancelled', 'Run cancelled.');
      }
      const test = payload.tests[index];
      const prepared = await ensurePrepared(
        context,
        payload.language,
        createWorker,
        options.signal,
        options.onProgress,
      );
      if (!prepared || !context.worker) {
        const reason =
          context.prepareFatal ?? 'The local code runner is not available.';
        for (let rest = index; rest < total; rest += 1) {
          const pending = payload.tests[rest];
          results.push({
            testId: pending.id,
            name: pending.name,
            hidden: pending.hidden,
            passed: false,
            stdout: '',
            stderr: '',
            input: pending.input,
            expectedOutput: pending.expectedOutput,
            error: reason,
            durationMs: 0,
          });
        }
        return {
          language: payload.language,
          passed: false,
          results,
          error: reason,
        };
      }

      options.onProgress?.({
        stage: 'running-test',
        language: payload.language,
        message: test.hidden
          ? 'Running hidden tests…'
          : `Running “${test.name}”…`,
        testIndex: index,
        ...(test.hidden ? { hidden: true } : { testName: test.name }),
      });

      try {
        const reply = await requestWorker(
          context.worker,
          {
            type: 'run-test',
            id: nextRequestId++,
            language: payload.language,
            code: payload.code,
            test,
            sql: payload.sql,
          },
          { timeoutMs, signal: options.signal },
        );
        if (reply.type === 'fatal') {
          throw new Error(reply.error);
        }
        if (reply.type !== 'result') {
          throw new Error('The local runner returned an unexpected reply.');
        }
        if (reply.result.sql) {
          const outcome = toSqlOutcome(test, reply.result.sql);
          outcome.durationMs = Math.max(0, Math.round(reply.result.durationMs ?? 0));
          outcome.stdout = reply.result.stdout ?? '';
          results.push(outcome);
        } else {
          results.push(
            toProgramOutcome(test, {
              ...reply.result,
              stdout: reply.result.stdout ?? '',
              stderr: reply.result.stderr ?? '',
            }),
          );
        }
      } catch (error) {
        if (error instanceof StudyError && error.code === 'cancelled') {
          throw error;
        }
        await disposeWorker(context);
        if (error instanceof WorkerTimeoutError) {
          const seconds = Math.max(1, Math.round(timeoutMs / 1000));
          results.push({
            testId: test.id,
            name: test.name,
            hidden: test.hidden,
            passed: false,
            stdout: '',
            stderr: '',
            input: test.input,
            expectedOutput: test.expectedOutput,
            error: `Time limit exceeded (${seconds}s). The run was stopped.`,
            timedOut: true,
            durationMs: timeoutMs,
          });
        } else {
          results.push({
            testId: test.id,
            name: test.name,
            hidden: test.hidden,
            passed: false,
            stdout: '',
            stderr: '',
            input: test.input,
            expectedOutput: test.expectedOutput,
            error: errorMessage(error),
            durationMs: 0,
          });
        }
      }
    }
  } finally {
    await disposeWorker(context);
  }
  return {
    language: payload.language,
    passed: total > 0 && results.length === total && results.every((result) => result.passed),
    results,
  };
}

interface NativeTestRequest {
  testId: string;
  input: string;
}

interface NativeTestResponse {
  testId: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
  error?: string | null;
}

interface NativeRunResponse {
  language: string;
  compileError?: string | null;
  results?: NativeTestResponse[];
  cancelled?: boolean;
  error?: string | null;
}

function nativeLanguage(language: StudyCodingLanguage): boolean {
  return language === 'go' || language === 'rust';
}

export interface SqlInspectionOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  createWorker?: () => WorkerLike;
}

/**
 * Inspects a SQL exercise's seeded database (table catalog and sample rows)
 * and computes the reference query's expected result. Uses a short-lived web
 * worker and always terminates it afterwards.
 */
export async function inspectSqlExercise(
  sql: StudyCodingSqlDetails,
  options: SqlInspectionOptions = {},
): Promise<SqlExerciseInspection> {
  const createWorker = options.createWorker ?? defaultCreateWorker;
  const worker = createWorker();
  try {
    const reply = await requestWorker(
      worker,
      { type: 'sql-inspect', id: nextRequestId++, sql },
      {
        timeoutMs: options.timeoutMs ?? STUDY_CODE_PREPARE_TIMEOUT_MS,
        signal: options.signal,
      },
    );
    if (reply.type === 'inspection') return reply.inspection;
    if (reply.type === 'fatal') throw new Error(reply.error);
    throw new Error('The SQL preview worker returned an unexpected reply.');
  } finally {
    worker.terminate();
  }
}

function unavailableOutcome(
  language: StudyCodingLanguage,
  tests: StudyCodingTest[],
  message: string,
): StudyCodeRunOutcome {
  return {
    language,
    passed: false,
    error: message,
    results: tests.map((test) => ({
      testId: test.id,
      name: test.name,
      hidden: test.hidden,
      passed: false,
      stdout: '',
      stderr: '',
      input: test.input ?? '',
      expectedOutput: test.expectedOutput ?? '',
      error: message,
      durationMs: 0,
    })),
  };
}

async function invokeNativeRun(
  language: StudyCodingLanguage,
  code: string,
  tests: StudyCodingTest[],
  signal: AbortSignal | undefined,
): Promise<NativeRunResponse> {
  const runId = `run-${Date.now().toString(36)}-${nextRunId++}`;
  const onAbort = () => {
    void invoke('coding_cancel', { runId }).catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await invoke<NativeRunResponse>('coding_run', {
      request: {
        language,
        runId,
        code,
        tests: tests.map<NativeTestRequest>((test) => ({
          testId: test.id,
          input: test.input ?? '',
        })),
      },
    });
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

async function runNativeSuite(
  request: StudyCodeRunRequest,
  options: StudyCodeRunOptions,
  useTauri: () => boolean,
): Promise<StudyCodeRunOutcome> {
  const tests = request.tests;
  if (!useTauri()) {
    return unavailableOutcome(
      request.language,
      tests,
      'Go, Rust, and uv-powered Python run locally in the Goosh desktop app only.',
    );
  }
  if (!nativeLanguage(request.language) && request.language !== 'python') {
    return unavailableOutcome(
      request.language,
      tests,
      `${request.language} does not use the native runner.`,
    );
  }
  options.onProgress?.({
    stage: 'preparing',
    language: request.language,
    message:
      request.language === 'python'
        ? 'Preparing Python with uv…'
        : `Compiling ${request.language === 'go' ? 'Go' : 'Rust'} locally…`,
  });
  let response: NativeRunResponse;
  try {
    response = await invokeNativeRun(request.language, request.code, tests, options.signal);
  } catch (error) {
    if (options.signal?.aborted) {
      throw new StudyError('cancelled', 'Run cancelled.');
    }
    return unavailableOutcome(
      request.language,
      tests,
      errorMessage(error),
    );
  }
  if (options.signal?.aborted || response.cancelled) {
    throw new StudyError('cancelled', 'Run cancelled.');
  }
  const byTest = new Map((response.results ?? []).map((item) => [item.testId, item]));
  const compileError = response.compileError?.trim() || null;
  const results: StudyCodingTestOutcome[] = tests.map((test) => {
    const raw = byTest.get(test.id);
    if (compileError) {
      return {
        testId: test.id,
        name: test.name,
        hidden: test.hidden,
        passed: false,
        stdout: '',
        stderr: '',
        input: test.input ?? '',
        expectedOutput: test.expectedOutput ?? '',
        error: 'The program did not compile.',
        durationMs: Math.max(0, Math.round(raw?.durationMs ?? 0)),
      };
    }
    if (!raw) {
      return {
        testId: test.id,
        name: test.name,
        hidden: test.hidden,
        passed: false,
        stdout: '',
        stderr: '',
        input: test.input ?? '',
        expectedOutput: test.expectedOutput ?? '',
        error: response.error?.trim() || 'The native runner returned no result.',
        durationMs: 0,
      };
    }
    const stdout = truncateOutput(raw.stdout ?? '');
    const stderr = truncateOutput(raw.stderr ?? '');
    const exitFailure =
      raw.exitCode !== null &&
      raw.exitCode !== undefined &&
      raw.exitCode !== 0;
    const passed =
      !raw.timedOut &&
      !raw.truncated &&
      !raw.error &&
      !exitFailure &&
      compareProgramOutput(stdout.text, test.expectedOutput ?? '');
    return {
      testId: test.id,
      name: test.name,
      hidden: test.hidden,
      passed,
      stdout: stdout.text,
      stderr: stderr.text,
      input: test.input ?? '',
      expectedOutput: test.expectedOutput ?? '',
      ...(raw.timedOut
        ? { timedOut: true, error: 'Time limit exceeded. The run was stopped.' }
        : raw.error
          ? { error: raw.error }
          : exitFailure
            ? { error: `The program exited with status ${raw.exitCode}.` }
            : {}),
      ...(raw.truncated || stdout.truncated || stderr.truncated
        ? { truncated: true }
        : {}),
      durationMs: Math.max(0, Math.round(raw.durationMs ?? 0)),
    };
  });
  return {
    language: request.language,
    passed: results.length > 0 && results.every((item) => item.passed),
    results,
    ...(compileError ? { compileError } : {}),
    ...(response.error?.trim() ? { error: response.error.trim() } : {}),
  };
}

function createWorkerSession(
  language: StudyCodingLanguage,
  sqlSchema: string | undefined,
  createWorker: () => WorkerLike,
): StudyCodeNotebookSession {
  let worker: WorkerLike | null = null;
  let prepared = false;
  let closed = false;

  const terminate = () => {
    worker?.terminate();
    worker = null;
    prepared = false;
  };

  const ensureReady = async (signal?: AbortSignal): Promise<void> => {
    if (closed) throw new Error('This notebook session is closed.');
    if (prepared && worker) return;
    if (!worker) worker = createWorker();
    const reply = await requestWorker(
      worker,
      {
        type: 'prepare',
        id: nextRequestId++,
        language,
        session: true,
        ...(language === 'sql' ? { sqlSchema: sqlSchema ?? '' } : {}),
      },
      { timeoutMs: STUDY_CODE_PREPARE_TIMEOUT_MS, signal },
    );
    if (reply.type !== 'ready') {
      terminate();
      throw new Error(
        reply.type === 'fatal' ? reply.error : 'The notebook runtime did not start.',
      );
    }
    prepared = true;
  };

  return {
    language,
    sharedNamespace: true,
    async run(code, options = {}) {
      const startedAt = performance.now();
      const timeoutMs = options.timeoutMs ?? STUDY_CODE_TEST_TIMEOUT_MS;
      try {
        await ensureReady(options.signal);
        if (!worker) throw new Error('The notebook runtime is not ready.');
        const reply = await requestWorker(
          worker,
          { type: 'session-run', id: nextRequestId++, language, code },
          { timeoutMs, signal: options.signal },
        );
        if (reply.type === 'fatal') {
          terminate();
          return {
            stdout: '',
            stderr: '',
            error: reply.error,
            truncated: false,
            durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
          };
        }
        if (reply.type !== 'result') {
          terminate();
          throw new Error('The notebook runtime returned an unexpected reply.');
        }
        const result = reply.result;
        return {
          stdout: result.stdout ?? '',
          stderr: result.stderr ?? '',
          ...(result.error ? { error: result.error } : {}),
          ...(result.truncated ? { truncated: true } : {}),
          durationMs: Math.max(0, Math.round(result.durationMs ?? 0)),
          ...(result.sqlResults ? { sqlResults: result.sqlResults } : {}),
        };
      } catch (error) {
        if (error instanceof StudyError && error.code === 'cancelled') {
          terminate();
          throw error;
        }
        if (error instanceof WorkerTimeoutError) {
          terminate();
          const seconds = Math.max(1, Math.round(timeoutMs / 1000));
          return {
            stdout: '',
            stderr: '',
            error: `Time limit exceeded (${seconds}s). The session was restarted.`,
            timedOut: true,
            truncated: false,
            durationMs: timeoutMs,
          };
        }
        terminate();
        return {
          stdout: '',
          stderr: '',
          error: errorMessage(error),
          truncated: false,
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        };
      }
    },
    close() {
      closed = true;
      terminate();
    },
  };
}

function createNativeSession(
  language: StudyCodingLanguage,
  useTauri: () => boolean,
): StudyCodeNotebookSession {
  let closed = false;
  return {
    language,
    sharedNamespace: false,
    async run(code, options = {}) {
      if (closed) {
        return {
          stdout: '',
          stderr: '',
          error: 'This notebook session is closed.',
          durationMs: 0,
        };
      }
      const test: StudyCodingTest = {
        id: 'notebook-cell',
        name: 'Notebook cell',
        hidden: false,
        input: '',
        expectedOutput: '',
      };
      if (!useTauri()) {
        return {
          stdout: '',
          stderr: '',
          error: 'Go and Rust notebook cells run in the Goosh desktop app only.',
          durationMs: 0,
        };
      }
      try {
        options.signal?.throwIfAborted();
        const response = await invokeNativeRun(language, code, [test], options.signal);
        if (response.cancelled || options.signal?.aborted) {
          throw new StudyError('cancelled', 'Run cancelled.');
        }
        const result = response.results?.[0];
        const compileError = response.compileError?.trim() || undefined;
        return {
          stdout: result?.stdout ?? '',
          stderr: result?.stderr ?? '',
          ...(compileError
            ? { compileError }
            : result?.timedOut
              ? { timedOut: true, error: 'Time limit exceeded. The run was stopped.' }
              : result?.error || response.error
                ? { error: result?.error || response.error || undefined }
                : {}),
          ...(result?.truncated ? { truncated: true } : {}),
          durationMs: Math.max(0, Math.round(result?.durationMs ?? 0)),
        };
      } catch (error) {
        if (error instanceof StudyError) throw error;
        if (options.signal?.aborted) {
          throw new StudyError('cancelled', 'Run cancelled.');
        }
        return {
          stdout: '',
          stderr: '',
          error: errorMessage(error),
          durationMs: 0,
        };
      }
    },
    close() {
      closed = true;
    },
  };
}

/**
 * Browser/desktop study code runner. JS/TS/Python/SQL run in Web Workers; the
 * desktop shell routes Go/Rust to the restricted native command.
 */
export function createStudyCodeRunner(
  deps: StudyCodeRunnerDeps = {},
): StudyCodeRunner {
  const createWorker = deps.createWorker ?? defaultCreateWorker;
  const useTauri = deps.useTauri ?? isTauriRuntime;
  const activeCancels = new Set<() => void>();
  const activeSessions = new Set<StudyCodeNotebookSession>();
  let disposed = false;
  let uvAvailable: Promise<boolean> | null = null;

  const hasNativeUv = (): Promise<boolean> => {
    if (!useTauri()) return Promise.resolve(false);
    if (!uvAvailable) {
      uvAvailable = invoke<{ uv?: { available?: boolean } }>(
        'coding_detect_toolchains',
      )
        .then((status) => status?.uv?.available === true)
        .catch(() => false);
    }
    return uvAvailable;
  };

  const runWithCancel = async <T>(
    signal: AbortSignal | undefined,
    action: (localSignal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    const cancel = () => controller.abort();
    activeCancels.add(cancel);
    try {
      return await action(controller.signal);
    } finally {
      activeCancels.delete(cancel);
      signal?.removeEventListener('abort', onAbort);
    }
  };

  return {
    async run(request, options = {}) {
      if (disposed) throw new StudyError('cancelled', 'Run cancelled.');
      return runWithCancel(options.signal, async (localSignal) => {
        if (nativeLanguage(request.language)) {
          return runNativeSuite(
            request,
            { ...options, signal: localSignal },
            useTauri,
          );
        }
        if (request.language === 'python' && (await hasNativeUv())) {
          return runNativeSuite(
            request,
            { ...options, signal: localSignal },
            useTauri,
          );
        }
        if (
          request.language !== 'javascript' &&
          request.language !== 'typescript' &&
          request.language !== 'python' &&
          request.language !== 'sql'
        ) {
          return unavailableOutcome(
            request.language,
            request.tests,
            'This language is not available in this build.',
          );
        }
        const payload = buildCodeRunPayload(request);
        return runWorkerSuite(
          {
            language: payload.language,
            code: payload.code,
            tests: payload.tests,
            sql: payload.sql,
          },
          { ...options, signal: localSignal, createWorker },
        );
      });
    },
    createSession(language, options = {}) {
      const session = nativeLanguage(language)
        ? createNativeSession(language, useTauri)
        : createWorkerSession(language, options.sqlSchema, createWorker);
      const tracked: StudyCodeNotebookSession = {
        language: session.language,
        sharedNamespace: session.sharedNamespace,
        run: session.run,
        close() {
          activeSessions.delete(tracked);
          session.close();
        },
      };
      activeSessions.add(tracked);
      return tracked;
    },
    dispose() {
      disposed = true;
      for (const cancel of [...activeCancels]) cancel();
      activeCancels.clear();
      for (const session of [...activeSessions]) session.close();
      activeSessions.clear();
    },
  };
}
