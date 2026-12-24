import { describe, expect, it, vi } from 'vitest';
import { Cause, Duration, Effect, Exit, Schema, Schedule } from 'effect';
import type { Paragraph, StoredChapter, StudySettings } from '../types';
import { OperationFailure, ValidationFailure } from '../lib/effect/errors';
import { exponentialBackoff, transientRetry } from '../lib/effect/retry';
import {
  exitToPromise,
  runEffect,
  runBrowserEffect,
} from '../lib/effect/runtime';
import {
  decodeJsonEffect,
  decodeJsonOption,
  parseJsonOption,
} from '../lib/effect/schema';
import { generateStudyAssessment } from '../lib/study/generation';
import {
  createStudyCodeRunner,
  inspectSqlExercise,
  type WorkerLike,
  type WorkerMessage,
} from '../lib/study/coding/runner';

describe('effect runtime and schema foundation', () => {
  it('maps typed failures, defects, and interruption at the promise boundary', async () => {
    await expect(runEffect(Effect.succeed(42))).resolves.toBe(42);

    const typedFailure = new OperationFailure({
      message: 'typed failure',
      cause: new Error('inner'),
    });
    await expect(runEffect(Effect.fail(typedFailure))).rejects.toBe(
      typedFailure,
    );

    await expect(
      runEffect(Effect.die(new Error('unexpected defect'))),
    ).rejects.toThrow('unexpected defect');

    const interrupted = await Effect.runPromiseExit(Effect.interrupt);
    const onInterrupt = vi.fn(
      () => new OperationFailure({ message: 'stop requested' }),
    );
    await expect(
      exitToPromise(interrupted, { onInterrupt }),
    ).rejects.toMatchObject({ message: 'stop requested' });
    expect(onInterrupt).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    controller.abort();
    await expect(
      runEffect(Effect.never, {
        signal: controller.signal,
        onInterrupt: () => new OperationFailure({ message: 'cancelled' }),
      }),
    ).rejects.toMatchObject({ message: 'cancelled' });
  });

  it('validates JSON through schemas with typed failures', async () => {
    const Payload = Schema.Struct({
      choices: Schema.Array(Schema.Struct({ message: Schema.String })),
    });
    const valid = await runEffect(
      decodeJsonEffect(Payload, '{"choices":[{"message":"ok"}],"extra":1}'),
    );
    expect(valid).toEqual({ choices: [{ message: 'ok' }] });

    await expect(
      runEffect(decodeJsonEffect(Payload, 'not json')),
    ).rejects.toBeInstanceOf(ValidationFailure);
    await expect(
      runEffect(decodeJsonEffect(Payload, '{"choices":"nope"}')),
    ).rejects.toBeInstanceOf(ValidationFailure);

    expect(parseJsonOption('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonOption('not json')).toBeUndefined();
    expect(decodeJsonOption(Payload, '{"choices":[]}')).toEqual({
      choices: [],
    });
    expect(decodeJsonOption(Payload, '{"choices":[]')).toBeUndefined();
  });

  it('keeps browser runtime failures in the typed channel', async () => {
    const effect = Effect.gen(function* () {
      yield* Effect.sync(() => undefined);
      return yield* Effect.fail(new OperationFailure({ message: 'browser' }));
    });
    await expect(runBrowserEffect(effect)).rejects.toMatchObject({
      _tag: 'OperationFailure',
      message: 'browser',
    });
    // Ensure a Cause-level check stays available for callers inspecting exits.
    const exit = await Effect.runPromiseExit(Effect.fail('x'));
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.findErrorOption(exit.cause)._tag).toBe('Some');
    }
  });

  it('exposes a deterministic exponential backoff schedule', async () => {
    const policy = transientRetry({ maxAttempts: 3, baseDelay: '10 millis' });
    expect(policy.times).toBe(2);
    expect(policy.schedule).toBeDefined();
    const schedule = exponentialBackoff('10 millis');
    const step = await Effect.runPromise(Schedule.toStep(schedule));
    const first = await Effect.runPromise(step(0, undefined));
    const second = await Effect.runPromise(step(0, undefined));
    const third = await Effect.runPromise(step(0, undefined));
    expect(Duration.toMillis(first[1])).toBe(10);
    expect(Duration.toMillis(second[1])).toBe(20);
    expect(Duration.toMillis(third[1])).toBe(40);
  });
});

function chapter(
  id: string,
  title: string,
  orderIndex: number,
  paragraphs: Paragraph[],
): StoredChapter {
  return {
    id,
    documentId: 'b-effect',
    title,
    orderIndex,
    startPage: orderIndex + 1,
    paragraphs: paragraphs.map((item, index) => ({ ...item, orderIndex: index })),
  };
}

function para(
  chapterId: string,
  id: string,
  text: string,
  orderIndex: number,
): Paragraph {
  return {
    id,
    documentId: 'b-effect',
    chapterId,
    orderIndex,
    kind: 'body',
    text,
    sourcePage: 1,
  };
}

function longChapters(chapterCount: number, paragraphsPerChapter: number) {
  return Array.from({ length: chapterCount }, (_, chapterIndex) => {
    const number = chapterIndex + 1;
    const id = `c${number}`;
    return chapter(
      id,
      `Chapter ${number}`,
      chapterIndex,
      Array.from({ length: paragraphsPerChapter }, (_, paragraphIndex) => {
        const index = paragraphIndex + 1;
        return para(
          id,
          `${id}p${index}`,
          `Chapter ${number} section ${index}. ${'The argument develops through examples and careful reasoning. '.repeat(7)}`,
          paragraphIndex,
        );
      }),
    );
  });
}

function promptFromInit(init?: RequestInit): string {
  const body = JSON.parse(String(init?.body)) as {
    messages?: Array<{ content?: string }>;
  };
  return body.messages?.[1]?.content ?? '';
}

function askFromPrompt(prompt: string): number {
  const match = prompt.match(/^Write (\d+) questions/m);
  return match ? Number(match[1]) : 0;
}

function idsFromPrompt(prompt: string): string[] {
  return [...prompt.matchAll(/^\[(s\d+)\] /gm)].map((match) => match[1]);
}

function mcRecord(promptText: string, sourceParagraphId: string, variant: number) {
  return {
    type: 'multiple-choice',
    prompt: promptText,
    options: [`Choice ${variant}A`, `Choice ${variant}B`],
    correctOptionIndex: 0,
    explanation: 'The supplied passage states this directly.',
    sourceParagraphId,
  };
}

function completion(questions: unknown[]): Response {
  return new Response(
    JSON.stringify({
      model: 'mock-model',
      choices: [
        { message: { content: JSON.stringify({ questions }) } },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function settings(): StudySettings {
  return {
    providerBaseUrl: 'https://mock.test/v1',
    model: 'mock-model',
  } as StudySettings;
}

class HangingWorker implements WorkerLike {
  terminated = false;
  sent: Array<{ type: string; id: number }> = [];
  listener: ((event: { data: WorkerMessage }) => void) | null = null;
  onPost?: (message: { type: string; id: number }) => void;

  postMessage(message: unknown) {
    const typed = message as { type: string; id: number };
    this.sent.push(typed);
    this.onPost?.(typed);
  }

  terminate() {
    this.terminated = true;
  }

  addEventListener(
    _type: 'message',
    listener: (event: { data: WorkerMessage }) => void,
  ) {
    this.listener = listener;
  }

  removeEventListener() {
    this.listener = null;
  }

  emit(message: WorkerMessage) {
    this.listener?.({ data: message });
  }
}

describe('effect study runtime behavior', () => {
  it('retries transient generation failures with exponential backoff', async () => {
    const chapters = [
      chapter('c1', 'Chapter 1', 0, [
        para(
          'c1',
          'c1p1',
          'The argument develops through examples and careful reasoning. '.repeat(12),
          0,
        ),
        para(
          'c1',
          'c1p2',
          'A second paragraph gives more context for the chapter check. '.repeat(12),
          1,
        ),
      ]),
    ];
    let calls = 0;
    let questionNumber = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      const prompt = promptFromInit(init);
      if (calls === 1) {
        return new Response(JSON.stringify({ error: 'temporary' }), {
          status: 500,
        });
      }
      const ask = askFromPrompt(prompt);
      const ids = idsFromPrompt(prompt);
      return completion(
        Array.from({ length: ask }, () => {
          questionNumber += 1;
          return mcRecord(
            `Retry question ${questionNumber}`,
            ids[(questionNumber - 1) % Math.max(1, ids.length)] ?? 's1',
            questionNumber,
          );
        }),
      );
    });
    let assessment;
    try {
      vi.useFakeTimers();
      const pending = generateStudyAssessment({
        documentId: 'b-effect',
        contentHash: 'hash-effect',
        chapters,
        targetChapterId: 'c1',
        scope: 'chapter',
        count: 2,
        settings: settings(),
        apiKey: 'sk-test',
        includeCoding: false,
        fetchImpl: fetchMock as unknown as typeof fetch,
        idSeed: 'backoff',
      });
      await vi.advanceTimersByTimeAsync(100);
      assessment = await pending;
    } finally {
      vi.useRealTimers();
    }
    expect(assessment.questions).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('bounds concurrent generation calls to two and preserves results', async () => {
    const chapters = longChapters(5, 8);
    let active = 0;
    let maxActive = 0;
    let settled = false;
    let wake: (() => void) | null = null;
    const notify = () => {
      const current = wake;
      wake = null;
      current?.();
    };
    const gates: Array<() => void> = [];
    let questionNumber = 0;
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          const prompt = promptFromInit(init);
          const ask = askFromPrompt(prompt);
          const ids = idsFromPrompt(prompt);
          const questions = Array.from({ length: ask }, (_, index) => {
            questionNumber += 1;
            return mcRecord(
              `Concurrent question ${questionNumber}`,
              ids[index % Math.max(1, ids.length)] ?? 's1',
              questionNumber,
            );
          });
          gates.push(() => {
            active -= 1;
            resolve(completion(questions));
            notify();
          });
          notify();
        }),
    );
    const pending = generateStudyAssessment({
      documentId: 'b-effect',
      contentHash: 'hash-effect',
      chapters,
      targetChapterId: 'c5',
      scope: 'upToChapter',
      count: 8,
      settings: settings(),
      apiKey: 'sk-test',
      includeCoding: false,
      fetchImpl: fetchMock as unknown as typeof fetch,
      idSeed: 'concurrency',
    });
    void pending.finally(() => {
      settled = true;
      notify();
    });
    for (let turn = 0; turn < 30 && !settled; turn += 1) {
      if (gates.length === 0 && !settled) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      while (gates.length > 0) gates.shift()?.();
    }
    const assessment = await pending;
    expect(assessment.questions).toHaveLength(8);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(maxActive).toBe(2);
  });

  it('terminates a timed-out SQL inspection worker', async () => {
    vi.useFakeTimers();
    try {
      const worker = new HangingWorker();
      const pending = inspectSqlExercise(
        { schemaSql: 'CREATE TABLE t (n INTEGER);', referenceQuery: 'SELECT n FROM t;' },
        { createWorker: () => worker, timeoutMs: 10 },
      );
      const assertion = expect(pending).rejects.toThrow('Worker timed out.');
      await vi.advanceTimersByTimeAsync(20);
      await assertion;
      expect(worker.terminated).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a SQL inspection and terminates its worker', async () => {
    const controller = new AbortController();
    const worker = new HangingWorker();
    worker.onPost = (message) => {
      if (message.type === 'sql-inspect') controller.abort();
    };
    await expect(
      inspectSqlExercise(
        { schemaSql: 'CREATE TABLE t (n INTEGER);', referenceQuery: 'SELECT n FROM t;' },
        {
          createWorker: () => worker,
          signal: controller.signal,
          timeoutMs: 1000,
        },
      ),
    ).rejects.toMatchObject({ code: 'cancelled' });
    expect(worker.terminated).toBe(true);
  });

  it('keeps a notebook worker session alive across runs and terminates on close', async () => {
    const workers: HangingWorker[] = [];
    const createWorker = () => {
      const worker = new HangingWorker();
      worker.onPost = (message) => {
        if (message.type === 'prepare') {
          worker.emit({ type: 'ready', id: message.id });
        }
        if (message.type === 'session-run') {
          worker.emit({
            type: 'result',
            id: message.id,
            result: { stdout: 'ok\n', stderr: '', truncated: false, durationMs: 1 },
          });
        }
      };
      workers.push(worker);
      return worker;
    };
    const runner = createStudyCodeRunner({
      createWorker,
      useTauri: () => false,
    });
    const session = runner.createSession('javascript');
    expect((await session.run('x = 1')).stdout).toBe('ok\n');
    expect((await session.run('x = 2')).stdout).toBe('ok\n');
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(false);
    session.close();
    expect(workers[0].terminated).toBe(true);
    expect((await session.run('x = 3')).error).toContain('closed');
  });

  it('dispose interrupts an active run and terminates its worker', async () => {
    const worker = new HangingWorker();
    const started = Promise.withResolvers<void>();
    worker.onPost = (message) => {
      if (message.type === 'prepare') {
        worker.emit({ type: 'ready', id: message.id });
      }
      if (message.type === 'run-test') started.resolve();
    };
    const runner = createStudyCodeRunner({
      createWorker: () => worker,
      useTauri: () => false,
    });
    const pending = runner.run({
      language: 'javascript',
      code: 'while (true) {}',
      tests: [
        {
          id: 't1',
          name: 'Hang',
          hidden: false,
          input: '',
          expectedOutput: '',
        },
      ],
    });
    await started.promise;
    runner.dispose();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(worker.terminated).toBe(true);
  });
});
