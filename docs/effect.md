# Effect conventions for web TypeScript

Goosh uses [Effect](https://effect.website/) (`effect` v4) as the standard
library for effectful TypeScript service code in `apps/web`. The **Study**
subsystem is the reference adoption: provider requests, assessment generation,
the coding runner, SQL inspection, and formatting all use Effect workflows.

React components stay thin. They call the existing promise-returning functions
and own view state; they do not create runtimes, layers, scopes, or Effects.

## Where the foundation lives

| Module | Purpose |
| --- | --- |
| `apps/web/src/lib/effect/runtime.ts` | Shared `BrowserServices` layer and `ManagedRuntime`, plus `runEffect`, `runBrowserEffect`, `runEffectTracked`, `exitToPromise`, and `interruptFiber` adapters. |
| `apps/web/src/lib/effect/errors.ts` | Reusable `Data.TaggedError` failures (`CancelledFailure`, `OperationFailure`, `ValidationFailure`, `FormatFailure`, worker/native failures) and message helpers. |
| `apps/web/src/lib/effect/schema.ts` | Schema helpers for untrusted JSON (`decodeJsonEffect`, `decodeJsonOption`, `parseJsonOption`). |
| `apps/web/src/lib/effect/retry.ts` | Exponential backoff schedule and `transientRetry` policy options for `Effect.retry`. |

## The boundary rule

- **Services return Effects** (or a promise/fiber adapter over an Effect).
- **Public UI-facing functions keep their promise APIs and error codes.**
  For example `chatCompletion`, `generateStudyAssessment`, `formatCode`,
  `runWorkerSuite`, `inspectSqlExercise`, and `createStudyCodeRunner` still
  return promises and reject with the same errors (`StudyError` codes,
  user-readable messages). `createStudyCodeRunner` still exposes
  `StudyCodeRunner`/`StudyCodeNotebookSession` interfaces.
- Convert at the boundary with `runEffect` / `runBrowserEffect`:

  ```ts
  export async function sampleOperation(
    input: SampleInput,
  ): Promise<SampleResult> {
    return runBrowserEffect(sampleOperationEffect(input), {
      signal: input.signal,
      onInterrupt: () => new StudyError('cancelled', 'Check cancelled.'),
    });
  }
  ```

  Passing `signal` to the runtime interrupts the root fiber (and its children)
  when the `AbortSignal` fires; `onInterrupt` preserves the caller's cancelled
  error. Do not manually wire `AbortController` / `addEventListener('abort')`
  around Effect code.

- Inside an Effect, a promise-based API should be wrapped with
  `Effect.tryPromise` (or `Effect.callback` when cancellation/cleanup needs a
  signal). The `try` thunk can declare a `signal` parameter to receive the
  interruption signal. Effects compose with `yield*` and inherit interruption.

- Use `runEffectTracked` + `interruptFiber` when an imperative owner (such as
  `StudyCodeRunner.dispose()`) must interrupt work it started.

## Typed errors

Use `Data.TaggedError` for reusable effect failures (or `Schema.TaggedError`
when the failure itself needs schema validation). Study-specific errors keep
their public `StudyError` / `StudyProviderError` / `StudyGenerationError`
classes so UI copy and `code` checks do not change; Effect error channels are
typed with those classes or the tagged failures in `lib/effect/errors.ts`.

Map low-level failures near the boundary where provider HTTP details,
`TypeError`s, and worker protocol errors become short user-facing messages.
Never put API keys or prompt content into an error message or log line.

## Timeouts, retries, and concurrency

- Use `Effect.timeoutOrElse` when a timeout should become a typed failure
  (see `chatCompletionEffect`). Interruption propagates cancellation; a
  timeout interrupts the source and runs its finalizers.
- Use `Effect.retry` with `transientRetry(...)` from `lib/effect/retry.ts` for
  transient failures that need exponential backoff and a bounded attempt
  count. Keep fatal errors (auth/config/cancelled) out of the retry predicate.
- Use `Effect.forEach(..., { concurrency: N })` for bounded fan-out instead of
  hand-rolled worker pools. A failing branch interrupts its siblings when the
  effect fails or is interrupted.

## Resources and scopes

Manage workers and other disposable resources with `Effect.acquireRelease`
inside `Effect.scoped` (or an explicitly held `Scope` for long-lived notebook
sessions). Finalizers run on success, typed failure, timeout, and interruption;
for a Web Worker the finalizer calls `terminate()`. Do not layer new Effect
code over old promise/AbortController resource cleanup—replace it.

## Schema at untrusted boundaries

Validate JSON at provider and backup import boundaries with the helpers in
`lib/effect/schema.ts` (backed by `Schema.decodeUnknownEffect` /
`Schema.decodeUnknownOption`). Use schemas that only require the fields the
boundary depends on when the upstream payload may carry extra fields, and keep
the existing user-facing error messages when validation fails.

## Pure helpers stay pure

Chunking, prompt building, question parsing, SQL result comparison, output
truncation, and other synchronous transformations do not need Effect. Keep
them as plain functions and call them from Effects when orchestration needs
them. Rewrite only the effectful orchestration—I/O, timeouts, retries,
concurrency, resource lifetimes, and cancellation.

## Lazy loading

Heavy formatters (Prettier, `sql-formatter`, Ruff WASM) and language runtimes
must stay behind dynamic `import()` inside the Effect workflow so Vite keeps
them out of the main bundle. Do not import them statically from `format.ts` or
the runner.

## Tests

Test Effect services through their public promise adapters for behavior, and
test the Effect foundation directly for error mapping, timeout, interruption,
retry/backoff, concurrency bounds, and worker termination. Existing Study and
Chapter Check tests remain the compatibility contract for public behavior.
