import { Duration, Effect, Option, Schema } from 'effect';
import type { StudySettings } from '../../types';
import { BrowserServices, runBrowserEffect } from '../effect/runtime';
import { decodeJsonEffect, decodeJsonOption } from '../effect/schema';
import { normalizeStudyBaseUrl, validateStudyBaseUrl } from './settings';

export interface StudyChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type StudyProviderErrorCode =
  | 'missing-key'
  | 'invalid-config'
  | 'unauthorized'
  | 'forbidden'
  | 'rate-limited'
  | 'server'
  | 'http'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'malformed-response';

export class StudyError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(
    code: string,
    message: string,
    options: { retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'StudyError';
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}

export class StudyProviderError extends StudyError {
  readonly status: number | null;

  constructor(
    code: StudyProviderErrorCode,
    message: string,
    options: { retryable?: boolean; status?: number; cause?: unknown } = {},
  ) {
    super(code, message, options);
    this.name = 'StudyProviderError';
    this.status = options.status ?? null;
  }
}

export function studyErrorMessage(error: unknown): string {
  if (error instanceof StudyError) return error.message;
  return 'Something went wrong. Try again.';
}

export function redactSecret(text: string, secret: string): string {
  if (!text || !secret) return text;
  return text.split(secret).join('[redacted]');
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'AbortError'
  );
}

const ProviderErrorBodySchema = Schema.Struct({
  error: Schema.optional(Schema.Unknown),
  message: Schema.optional(Schema.Unknown),
});

function providerBodyMessage(body: string, apiKey: string): string {
  const parsed = decodeJsonOption(ProviderErrorBodySchema, body);
  if (!parsed) return '';
  let raw = '';
  if (typeof parsed.error === 'string') raw = parsed.error;
  else if (
    parsed.error &&
    typeof parsed.error === 'object' &&
    !Array.isArray(parsed.error) &&
    'message' in parsed.error &&
    typeof parsed.error.message === 'string'
  ) {
    raw = parsed.error.message;
  } else if (typeof parsed.message === 'string') {
    raw = parsed.message;
  }
  return redactSecret(raw, apiKey).replace(/\s+/g, ' ').trim().slice(0, 180);
}

const CompletionChoiceSchema = Schema.Struct({
  message: Schema.Struct({ content: Schema.String }),
});

const CompletionPayloadSchema = Schema.Struct({
  choices: Schema.Array(Schema.Unknown),
  model: Schema.optional(Schema.Unknown),
});

function parseCompletionPayload(
  payload: unknown,
): { content: string; model: string | null } | null {
  const decoded = Schema.decodeUnknownOption(CompletionPayloadSchema)(payload);
  if (Option.isNone(decoded)) return null;
  const first = decoded.value.choices[0];
  const choice = Schema.decodeUnknownOption(CompletionChoiceSchema)(first);
  if (Option.isNone(choice)) return null;
  const content = choice.value.message.content;
  if (!content.trim()) return null;
  const model =
    typeof decoded.value.model === 'string' && decoded.value.model.trim()
      ? decoded.value.model
      : null;
  return { content, model };
}

export interface StudyChatCompletionInput {
  baseUrl: string;
  model: string;
  apiKey: string;
  messages: StudyChatMessage[];
  /** Test seam: defaults to the browser fetch service. */
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
}

export interface StudyChatCompletionResult {
  content: string;
  model: string;
}

function failure(error: unknown): StudyProviderError {
  if (isAbortError(error)) {
    return new StudyProviderError(
      'timeout',
      'The provider took too long to answer. Try again.',
      { retryable: true, cause: error },
    );
  }
  return new StudyProviderError(
    'network',
    "Couldn't reach the provider. Check your connection and the provider address in Settings → Study.",
    { retryable: true, cause: error },
  );
}

function responseFailure(
  response: Response,
  body: string,
  apiKey: string,
): StudyProviderError {
  if (response.status === 401) {
    return new StudyProviderError(
      'unauthorized',
      'The provider rejected the API key. Check the key in Settings → Study.',
      { status: 401 },
    );
  }
  if (response.status === 403) {
    return new StudyProviderError(
      'forbidden',
      'The provider refused this request. Check that the key and model are allowed in Settings → Study.',
      { status: 403 },
    );
  }
  if (response.status === 429) {
    const retryAfter = response.headers?.get?.('retry-after')?.trim();
    return new StudyProviderError(
      'rate-limited',
      retryAfter
        ? `The provider is limiting requests. Try again in ${retryAfter} seconds.`
        : 'The provider is limiting requests. Wait a moment and try again.',
      { retryable: true, status: 429 },
    );
  }
  if (response.status >= 500) {
    return new StudyProviderError(
      'server',
      'The provider had a temporary problem. Try again.',
      { retryable: true, status: response.status },
    );
  }
  const detail = providerBodyMessage(body, apiKey);
  return new StudyProviderError(
    'http',
    detail
      ? `The provider could not complete the request (${response.status}): ${detail}`
      : `The provider could not complete the request (status ${response.status}).`,
    { status: response.status, retryable: response.status >= 408 },
  );
}

/**
 * Effect program behind `chatCompletion`. Kept separate so the generation
 * pipeline can compose it without crossing the Promise boundary.
 */
export function chatCompletionEffect(
  input: StudyChatCompletionInput,
): Effect.Effect<StudyChatCompletionResult, StudyProviderError, BrowserServices> {
  return Effect.gen(function* () {
    const apiKey = input.apiKey.trim();
    if (!apiKey) {
      return yield* Effect.fail(
        new StudyProviderError(
          'missing-key',
          'Add an API key in Settings → Study to use chapter checks.',
        ),
      );
    }
    const model = input.model.trim();
    if (!model) {
      return yield* Effect.fail(
        new StudyProviderError(
          'invalid-config',
          'Add a model name in Settings → Study to write questions.',
        ),
      );
    }
    const baseUrlError = validateStudyBaseUrl(input.baseUrl);
    if (baseUrlError) {
      return yield* Effect.fail(
        new StudyProviderError('invalid-config', baseUrlError),
      );
    }
    const url = `${normalizeStudyBaseUrl(input.baseUrl)}/chat/completions`;
    const services = yield* BrowserServices;
    const fetchImpl = input.fetchImpl ?? services.fetch;
    if (typeof fetchImpl !== 'function') {
      return yield* Effect.fail(
        new StudyProviderError(
          'network',
          "Couldn't reach the provider. Check your connection and try again.",
          { retryable: true },
        ),
      );
    }

    const timeoutMs = Math.max(1, input.timeoutMs ?? 60_000);
    const request = Effect.gen(function* () {
      const fetched = yield* Effect.tryPromise({
        try: async (signal) => {
          const response = await fetchImpl(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              messages: input.messages,
              temperature: input.temperature ?? 0.2,
              max_tokens: input.maxTokens,
              stream: false,
            }),
            signal,
          });
          const body = await response.text();
          return { response, body };
        },
        catch: failure,
      });
      const { response, body } = fetched;
      if (!response.ok) {
        return yield* Effect.fail(responseFailure(response, body, apiKey));
      }
      const payload = yield* decodeJsonEffect(Schema.Unknown, body).pipe(
        Effect.mapError(
          () =>
            new StudyProviderError(
              'malformed-response',
              'The provider returned an unreadable answer. Try again.',
              { retryable: true },
            ),
        ),
      );
      const completion = parseCompletionPayload(payload);
      if (!completion) {
        return yield* Effect.fail(
          new StudyProviderError(
            'malformed-response',
            'The provider returned an empty answer. Try again.',
            { retryable: true },
          ),
        );
      }
      return {
        content: completion.content,
        model: completion.model ?? model,
      };
    });

    return yield* request.pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMs),
        orElse: () =>
          Effect.fail(
            new StudyProviderError(
              'timeout',
              'The provider took too long to answer. Try again.',
              { retryable: true },
            ),
          ),
      }),
    );
  });
}

/**
 * Posts an OpenAI-compatible chat completion request. Never logs the key or
 * prompt; provider errors are reduced to short, key-redacted messages.
 */
export async function chatCompletion(
  input: StudyChatCompletionInput,
): Promise<StudyChatCompletionResult> {
  return runBrowserEffect(chatCompletionEffect(input), {
    signal: input.signal,
    onInterrupt: () =>
      new StudyProviderError('cancelled', 'Check cancelled.'),
  });
}

export function studyRequestConfig(settings: StudySettings): StudySettings {
  return {
    providerBaseUrl: normalizeStudyBaseUrl(settings.providerBaseUrl),
    model: settings.model.trim(),
  };
}
