import {
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  ManagedRuntime,
  Option,
} from 'effect';
import { CancelledFailure } from './errors';

/**
 * Browser services shared by effectful web code. Components never touch this
 * directly; promise adapters in the modules below run effects on the shared
 * runtime.
 */
export class BrowserServices extends Context.Service<
  BrowserServices,
  { readonly fetch: typeof fetch }
>()('goosh/web/BrowserServices') {
  static readonly layer = Layer.succeed(
    BrowserServices,
    BrowserServices.of({
      fetch: ((...args: Parameters<typeof fetch>) =>
        globalThis.fetch(...args)) as typeof fetch,
    }),
  );
}

export const browserLayer = BrowserServices.layer;
export const browserRuntime = ManagedRuntime.make(browserLayer);

export interface RunEffectOptions {
  readonly signal?: AbortSignal;
  /** Error thrown when an external AbortSignal interrupts the effect. */
  readonly onInterrupt?: () => unknown;
  readonly onFiberStart?: (fiber: Fiber.Fiber<unknown, unknown>) => void;
}

function runOptions(options: RunEffectOptions): Effect.RunOptions | undefined {
  if (!options.signal && !options.onFiberStart) return undefined;
  return {
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onFiberStart ? { onFiberStart: options.onFiberStart } : {}),
  };
}

/**
 * Rejects a promise from an Effect exit without wrapping typed failures.
 * Interruption maps to the caller's cancellation error so UI code can keep
 * matching `code === 'cancelled'`.
 */
export function exitToPromise<A, E>(
  exit: Exit.Exit<A, E>,
  options: Pick<RunEffectOptions, 'signal' | 'onInterrupt'> = {},
): Promise<A> {
  if (Exit.isSuccess(exit)) return Promise.resolve(exit.value);
  const cause = exit.cause;
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure)) return Promise.reject(failure.value);
  if (options.signal?.aborted || Cause.hasInterrupts(cause)) {
    return Promise.reject(
      options.onInterrupt?.() ??
        new CancelledFailure({ message: 'Operation cancelled.' }),
    );
  }
  return Promise.reject(Cause.squash(cause));
}

/** Run an Effect that needs no services, bridging AbortSignal at the boundary. */
export function runEffect<A, E>(
  effect: Effect.Effect<A, E, never>,
  options: RunEffectOptions = {},
): Promise<A> {
  return Effect.runPromiseExit(effect, runOptions(options)).then((exit) =>
    exitToPromise(exit, options),
  );
}

/** Run an Effect on the shared browser runtime. */
export function runBrowserEffect<A, E>(
  effect: Effect.Effect<A, E, BrowserServices>,
  options: RunEffectOptions = {},
): Promise<A> {
  return browserRuntime
    .runPromiseExit(effect, runOptions(options))
    .then((exit) => exitToPromise(exit, options));
}

/**
 * Run an Effect and report its root fiber so callers (for example a runner's
 * `dispose()`) can interrupt it cooperatively.
 */
export function runEffectTracked<A, E>(
  effect: Effect.Effect<A, E, never>,
  options: RunEffectOptions & {
    readonly onFiber?: (fiber: Fiber.Fiber<A, E>) => void;
  } = {},
): Promise<A> {
  return Effect.runPromiseExit(effect, {
    ...(options.signal ? { signal: options.signal } : {}),
    onFiberStart: (fiber) => {
      options.onFiberStart?.(fiber);
      options.onFiber?.(fiber as Fiber.Fiber<A, E>);
    },
  }).then((exit) => exitToPromise(exit, options));
}

/** Interrupt a tracked fiber; never rejects. */
export function interruptFiber(fiber: Fiber.Fiber<unknown, unknown>): void {
  void Effect.runPromise(Fiber.interrupt(fiber)).catch(() => undefined);
}
