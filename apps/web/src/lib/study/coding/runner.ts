import { Duration, Effect, Exit, Fiber, Scope } from 'effect';
import { invoke } from '@tauri-apps/api/core';
import type {
  StudyCodingLanguage,
  StudyCodingSqlDetails,
  StudyCodingTest,
  StudyCodingTestOutcome,
} from '../../../types';
import { failureMessage, NativeRunFailure, WorkerProtocolFailure, WorkerTimeoutFailure } from '../../effect/errors';
import { interruptFiber, runEffect, runEffectTracked } from '../../effect/runtime';
import { isTauriRuntime } from '../../platform';
import { StudyError } from '../provider';
import {
  STUDY_CODE_PREPARE_TIMEOUT_MS,
  STUDY_CODE_TEST_TIMEOUT_MS,
  buildCodeRunPayload,
  compareProgramOutput,
  truncateOutput,
  type StudyCodeNotebookRunResult,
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

/**
 * Sends one protocol message and waits for the worker reply. The returned
 * Effect is interruptible; interruption removes the message listener. A
 * timeout fails with `WorkerTimeoutFailure` after interrupting the request.
 */
function requestWorker(
  worker: WorkerLike,
  message: { id: number } & Record<string, unknown>,
  timeoutMs: number,
): Effect.Effect<WorkerMessage, WorkerTimeoutFailure> {
  return Effect.callback<WorkerMessage>((resume, signal) => {
    const listener = (event: { data: WorkerMessage }) => {
      const data = event.data;
      if (!data || data.id !== message.id) return;
      worker.removeEventListener?.('message', listener);
      resume(Effect.succeed(data));
    };
    worker.addEventListener('message', listener);
    if (!signal.aborted) worker.postMessage(message);
    return Effect.sync(() => {
      worker.removeEventListener?.('message', listener);
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () =>
        Effect.fail(new WorkerTimeoutFailure({ message: 'Worker timed out.' })),
    }),
  );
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

function failedTestOutcome(
  test: StudyCodingTest,
  error: string,
  options: { timedOut?: boolean; durationMs?: number } = {},
): StudyCodingTestOutcome {
  return {
    testId: test.id,
    name: test.name,
    hidden: test.hidden,
    passed: false,
    stdout: '',
    stderr: '',
    input: test.input,
    expectedOutput: test.expectedOutput,
    error,
    ...(options.timedOut ? { timedOut: true } : {}),
    durationMs: options.durationMs ?? 0,
  };
}

type AttemptOutcome =
  | {
      readonly kind: 'result';
      readonly reply: Extract<WorkerMessage, { type: 'result' }>;
    }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'error'; readonly message: string };

function runWorkerSuiteEffect(
  payload: WorkerRunPayload,
  options: StudyCodeRunOptions,
  createWorker: () => WorkerLike,
): Effect.Effect<StudyCodeRunOutcome, StudyError> {
  const timeoutMs = options.timeoutMs ?? STUDY_CODE_TEST_TIMEOUT_MS;
  const total = payload.tests.length;

  return Effect.gen(function* () {
    const results: StudyCodingTestOutcome[] = [];

    const runRange = (
      startIndex: number,
    ): Effect.Effect<{ complete: boolean; fatal?: string }, StudyError> =>
      Effect.gen(function* () {
        if (startIndex >= total) return { complete: true };
        if (options.signal?.aborted) {
          return yield* Effect.fail(
            new StudyError('cancelled', 'Run cancelled.'),
          );
        }
        const step = yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* Effect.acquireRelease(
              Effect.sync(() => createWorker()),
              (created) => Effect.sync(() => created.terminate()),
            );
            options.onProgress?.({
              stage: 'preparing',
              language: payload.language,
              message: runtimePrepMessage(payload.language),
            });
            const prepared = yield* requestWorker(
              worker,
              {
                type: 'prepare',
                id: nextRequestId++,
                language: payload.language,
                session: false,
              },
              STUDY_CODE_PREPARE_TIMEOUT_MS,
            ).pipe(
              Effect.map((reply) => ({
                ok: reply.type === 'ready',
                fatal: reply.type === 'fatal' ? reply.error : null,
              })),
              Effect.catch((_error: WorkerTimeoutFailure) =>
                Effect.succeed({
                  ok: false,
                  fatal: 'The local runner took too long to start.',
                }),
              ),
            );
            if (!prepared.ok) {
              return {
                kind: 'fatal' as const,
                reason:
                  prepared.fatal ?? 'The local code runner is not available.',
              };
            }

            let index = startIndex;
            while (index < total) {
              if (options.signal?.aborted) {
                return yield* Effect.fail(
                  new StudyError('cancelled', 'Run cancelled.'),
                );
              }
              const test = payload.tests[index];
              options.onProgress?.({
                stage: 'running-test',
                language: payload.language,
                message: test.hidden
                  ? 'Running hidden tests…'
                  : `Running “${test.name}”…`,
                testIndex: index,
                ...(test.hidden
                  ? { hidden: true }
                  : { testName: test.name }),
              });
              const attempt = yield* Effect.gen(function* () {
                const reply = yield* requestWorker(
                  worker,
                  {
                    type: 'run-test',
                    id: nextRequestId++,
                    language: payload.language,
                    code: payload.code,
                    test,
                    sql: payload.sql,
                  },
                  timeoutMs,
                );
                if (reply.type === 'fatal') {
                  return yield* Effect.fail(
                    new WorkerProtocolFailure({ message: reply.error }),
                  );
                }
                if (reply.type !== 'result') {
                  return yield* Effect.fail(
                    new WorkerProtocolFailure({
                      message: 'The local runner returned an unexpected reply.',
                    }),
                  );
                }
                return { kind: 'result' as const, reply };
              }).pipe(
                Effect.catch(
                  (
                    error: WorkerTimeoutFailure | WorkerProtocolFailure,
                  ): Effect.Effect<AttemptOutcome, never> =>
                    error._tag === 'WorkerTimeoutFailure'
                      ? Effect.succeed<AttemptOutcome>({ kind: 'timeout' })
                      : Effect.succeed<AttemptOutcome>({
                          kind: 'error',
                          message: error.message,
                        }),
                ),
              );
              if (attempt.kind === 'timeout') {
                const seconds = Math.max(1, Math.round(timeoutMs / 1000));
                results.push(
                  failedTestOutcome(
                    test,
                    `Time limit exceeded (${seconds}s). The run was stopped.`,
                    { timedOut: true, durationMs: timeoutMs },
                  ),
                );
                return { kind: 'restart' as const, nextIndex: index + 1 };
              }
              if (attempt.kind === 'error') {
                results.push(failedTestOutcome(test, attempt.message));
                return { kind: 'restart' as const, nextIndex: index + 1 };
              }
              const reply = attempt.reply;
              if (reply.result.sql) {
                const outcome = toSqlOutcome(test, reply.result.sql);
                outcome.durationMs = Math.max(
                  0,
                  Math.round(reply.result.durationMs ?? 0),
                );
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
              index += 1;
            }
            return { kind: 'done' as const };
          }),
        );
        if (step.kind === 'fatal') {
          return { complete: false, fatal: step.reason };
        }
        if (step.kind === 'restart') {
          return yield* runRange(step.nextIndex);
        }
        return { complete: true };
      });

    const outcome = yield* runRange(0);
    if (!outcome.complete) {
      const reason = outcome.fatal ?? 'The local code runner is not available.';
      for (let rest = results.length; rest < total; rest += 1) {
        results.push(failedTestOutcome(payload.tests[rest], reason));
      }
      return {
        language: payload.language,
        passed: false,
        results,
        error: reason,
      };
    }
    return {
      language: payload.language,
      passed:
        total > 0 &&
        results.length === total &&
        results.every((result) => result.passed),
      results,
    };
  });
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
  return runEffect(runWorkerSuiteEffect(payload, options, createWorker), {
    signal: options.signal,
    onInterrupt: () => new StudyError('cancelled', 'Run cancelled.'),
  });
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
 * worker whose scope always terminates it afterwards.
 */
export async function inspectSqlExercise(
  sql: StudyCodingSqlDetails,
  options: SqlInspectionOptions = {},
): Promise<SqlExerciseInspection> {
  const createWorker = options.createWorker ?? defaultCreateWorker;
  const effect = Effect.scoped(
    Effect.gen(function* () {
      const worker = yield* Effect.acquireRelease(
        Effect.sync(() => createWorker()),
        (created) => Effect.sync(() => created.terminate()),
      );
      const reply = yield* requestWorker(
        worker,
        { type: 'sql-inspect', id: nextRequestId++, sql },
        options.timeoutMs ?? STUDY_CODE_PREPARE_TIMEOUT_MS,
      );
      if (reply.type === 'inspection') return reply.inspection;
      if (reply.type === 'fatal') {
        return yield* Effect.fail(
          new WorkerProtocolFailure({ message: reply.error }),
        );
      }
      return yield* Effect.fail(
        new WorkerProtocolFailure({
          message: 'The SQL preview worker returned an unexpected reply.',
        }),
      );
    }),
  );
  return runEffect(effect, {
    signal: options.signal,
    onInterrupt: () => new StudyError('cancelled', 'Run cancelled.'),
  });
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

function invokeNativeRun(
  language: StudyCodingLanguage,
  code: string,
  tests: StudyCodingTest[],
): Effect.Effect<NativeRunResponse, NativeRunFailure> {
  const runId = `run-${Date.now().toString(36)}-${nextRunId++}`;
  return Effect.callback<NativeRunResponse, NativeRunFailure>(
    (resume, signal) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        void invoke('coding_cancel', { runId }).catch(() => undefined);
      };
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        void invoke<NativeRunResponse>('coding_run', {
          request: {
            language,
            runId,
            code,
            tests: tests.map<NativeTestRequest>((test) => ({
              testId: test.id,
              input: test.input ?? '',
            })),
          },
        }).then(
          (value) => {
            settled = true;
            cleanup();
            resume(Effect.succeed(value));
          },
          (cause) => {
            settled = true;
            cleanup();
            resume(
              Effect.fail(
                new NativeRunFailure({
                  message: failureMessage(cause),
                  cause,
                }),
              ),
            );
          },
        );
      } catch (cause) {
        settled = true;
        cleanup();
        resume(
          Effect.fail(
            new NativeRunFailure({ message: failureMessage(cause), cause }),
          ),
        );
      }
      return Effect.sync(cleanup);
    },
  );
}

function runNativeSuiteEffect(
  request: StudyCodeRunRequest,
  options: StudyCodeRunOptions,
  useTauri: () => boolean,
): Effect.Effect<StudyCodeRunOutcome, StudyError> {
  return Effect.gen(function* () {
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
    const response = yield* invokeNativeRun(
      request.language,
      request.code,
      tests,
    ).pipe(
      Effect.catch((error: NativeRunFailure) => {
        if (options.signal?.aborted) {
          return Effect.fail(new StudyError('cancelled', 'Run cancelled.'));
        }
        return Effect.succeed({
          unavailable: error.message,
        } as const);
      }),
    );
    if ('unavailable' in response) {
      return unavailableOutcome(request.language, tests, response.unavailable);
    }
    if (options.signal?.aborted || response.cancelled) {
      return yield* Effect.fail(new StudyError('cancelled', 'Run cancelled.'));
    }
    const byTest = new Map(
      (response.results ?? []).map((item) => [item.testId, item]),
    );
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
          error:
            response.error?.trim() || 'The native runner returned no result.',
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
      passed:
        results.length > 0 && results.every((item) => item.passed),
      results,
      ...(compileError ? { compileError } : {}),
      ...(response.error?.trim() ? { error: response.error.trim() } : {}),
    };
  });
}

function createWorkerSession(
  language: StudyCodingLanguage,
  sqlSchema: string | undefined,
  createWorker: () => WorkerLike,
): StudyCodeNotebookSession {
  let worker: WorkerLike | null = null;
  let scope: Scope.Closeable | null = null;
  let prepared = false;
  let closed = false;

  const terminateSession = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      const currentScope = scope;
      scope = null;
      worker = null;
      prepared = false;
      if (currentScope) yield* Scope.close(currentScope, Exit.void);
    });

  const acquireWorker = (): Effect.Effect<WorkerLike> =>
    Effect.gen(function* () {
      const newScope = yield* Scope.make();
      const created = createWorker();
      yield* Scope.addFinalizer(
        newScope,
        Effect.sync(() => created.terminate()),
      );
      scope = newScope;
      worker = created;
      return created;
    });

  const ensureReady: Effect.Effect<
    void,
    WorkerTimeoutFailure | WorkerProtocolFailure
  > = Effect.gen(function* () {
    if (closed) {
      return yield* Effect.fail(
        new WorkerProtocolFailure({
          message: 'This notebook session is closed.',
        }),
      );
    }
    if (prepared && worker) return yield* Effect.void;
    const activeWorker = worker ?? (yield* acquireWorker());
    const reply = yield* requestWorker(
      activeWorker,
      {
        type: 'prepare',
        id: nextRequestId++,
        language,
        session: true,
        ...(language === 'sql' ? { sqlSchema: sqlSchema ?? '' } : {}),
      },
      STUDY_CODE_PREPARE_TIMEOUT_MS,
    );
    if (reply.type !== 'ready') {
      yield* terminateSession();
      return yield* Effect.fail(
        new WorkerProtocolFailure({
          message:
            reply.type === 'fatal'
              ? reply.error
              : 'The notebook runtime did not start.',
        }),
      );
    }
    prepared = true;
  });

  return {
    language,
    sharedNamespace: true,
    async run(code, options = {}) {
      const startedAt = performance.now();
      const timeoutMs = options.timeoutMs ?? STUDY_CODE_TEST_TIMEOUT_MS;
      const seconds = Math.max(1, Math.round(timeoutMs / 1000));
      const runOnce: Effect.Effect<
        StudyCodeNotebookRunResult,
        WorkerTimeoutFailure | WorkerProtocolFailure
      > = Effect.gen(function* () {
        yield* ensureReady;
        if (!worker) {
          return yield* Effect.fail(
            new WorkerProtocolFailure({
              message: 'The notebook runtime is not ready.',
            }),
          );
        }
        const reply = yield* requestWorker(
          worker,
          { type: 'session-run', id: nextRequestId++, language, code },
          timeoutMs,
        );
        if (reply.type === 'fatal') {
          yield* terminateSession();
          return {
            stdout: '',
            stderr: '',
            error: reply.error,
            truncated: false,
            durationMs: Math.max(
              0,
              Math.round(performance.now() - startedAt),
            ),
          };
        }
        if (reply.type !== 'result') {
          yield* terminateSession();
          return yield* Effect.fail(
            new WorkerProtocolFailure({
              message: 'The notebook runtime returned an unexpected reply.',
            }),
          );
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
      });
      const effect = runOnce.pipe(
        Effect.catch(
          (error: WorkerTimeoutFailure | WorkerProtocolFailure) => {
            if (error._tag === 'WorkerTimeoutFailure') {
              return terminateSession().pipe(
                Effect.andThen(
                  Effect.succeed({
                    stdout: '',
                    stderr: '',
                    error: `Time limit exceeded (${seconds}s). The session was restarted.`,
                    timedOut: true,
                    truncated: false,
                    durationMs: timeoutMs,
                  }),
                ),
              );
            }
            return terminateSession().pipe(
              Effect.andThen(
                Effect.succeed({
                  stdout: '',
                  stderr: '',
                  error: error.message,
                  truncated: false,
                  durationMs: Math.max(
                    0,
                    Math.round(performance.now() - startedAt),
                  ),
                }),
              ),
            );
          },
        ),
        Effect.onInterrupt(() => terminateSession()),
      );
      return runEffect(effect, {
        signal: options.signal,
        onInterrupt: () => new StudyError('cancelled', 'Run cancelled.'),
      });
    },
    close() {
      closed = true;
      prepared = false;
      const currentScope = scope;
      scope = null;
      worker = null;
      if (currentScope) Effect.runSync(Scope.close(currentScope, Exit.void));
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
      const effect = Effect.gen(function* () {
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
        const response = yield* invokeNativeRun(language, code, [test]).pipe(
          Effect.catch((error: NativeRunFailure) => {
            if (options.signal?.aborted) {
              return Effect.fail(new StudyError('cancelled', 'Run cancelled.'));
            }
            return Effect.succeed({ unavailable: error.message } as const);
          }),
        );
        if (typeof response === 'object' && 'unavailable' in response) {
          return {
            stdout: '',
            stderr: '',
            error: response.unavailable,
            durationMs: 0,
          };
        }
        if (response.cancelled || options.signal?.aborted) {
          return yield* Effect.fail(
            new StudyError('cancelled', 'Run cancelled.'),
          );
        }
        const result = response.results?.[0];
        const compileError = response.compileError?.trim() || undefined;
        return {
          stdout: result?.stdout ?? '',
          stderr: result?.stderr ?? '',
          ...(compileError
            ? { compileError }
            : result?.timedOut
              ? {
                  timedOut: true,
                  error: 'Time limit exceeded. The run was stopped.',
                }
              : result?.error || response.error
                ? { error: result?.error || response.error || undefined }
                : {}),
          ...(result?.truncated ? { truncated: true } : {}),
          durationMs: Math.max(0, Math.round(result?.durationMs ?? 0)),
        };
      });
      return runEffect(effect, {
        signal: options.signal,
        onInterrupt: () => new StudyError('cancelled', 'Run cancelled.'),
      });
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
  const activeInterrupts = new Set<() => void>();
  const activeSessions = new Set<StudyCodeNotebookSession>();
  let disposed = false;
  let uvAvailable: boolean | null = null;

  const hasNativeUv: Effect.Effect<boolean> = Effect.gen(function* () {
    if (!useTauri()) return false;
    if (uvAvailable !== null) return uvAvailable;
    const status = yield* Effect.tryPromise({
      try: () =>
        invoke<{ uv?: { available?: boolean } }>('coding_detect_toolchains'),
      catch: (cause) => cause,
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    uvAvailable = status?.uv?.available === true;
    return uvAvailable;
  });

  const runEffect = (
    request: StudyCodeRunRequest,
    options: StudyCodeRunOptions,
  ): Effect.Effect<StudyCodeRunOutcome, StudyError> =>
    Effect.gen(function* () {
      if (disposed) {
        return yield* Effect.fail(
          new StudyError('cancelled', 'Run cancelled.'),
        );
      }
      if (nativeLanguage(request.language)) {
        return yield* runNativeSuiteEffect(request, options, useTauri);
      }
      if (request.language === 'python' && (yield* hasNativeUv)) {
        return yield* runNativeSuiteEffect(request, options, useTauri);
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
      return yield* runWorkerSuiteEffect(
        {
          language: payload.language,
          code: payload.code,
          tests: payload.tests,
          sql: payload.sql,
        },
        options,
        createWorker,
      );
    });

  return {
    run(request, options = {}) {
      let cleanup: (() => void) | null = null;
      const promise = runEffectTracked(runEffect(request, options), {
        signal: options.signal,
        onInterrupt: () => new StudyError('cancelled', 'Run cancelled.'),
        onFiber: (fiber: Fiber.Fiber<StudyCodeRunOutcome, StudyError>) => {
          const cancel = () => interruptFiber(fiber);
          activeInterrupts.add(cancel);
          cleanup = () => activeInterrupts.delete(cancel);
        },
      });
      return promise.finally(() => {
        cleanup?.();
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
      for (const cancel of [...activeInterrupts]) cancel();
      activeInterrupts.clear();
      for (const session of [...activeSessions]) session.close();
      activeSessions.clear();
    },
  };
}
