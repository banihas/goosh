import type { StudySettings } from '../../types';
import { isRecord } from './json';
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
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function providerBodyMessage(body: string, apiKey: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return '';
  }
  if (!isRecord(parsed)) return '';
  let raw = '';
  if (typeof parsed.error === 'string') raw = parsed.error;
  else if (isRecord(parsed.error) && typeof parsed.error.message === 'string') {
    raw = parsed.error.message;
  } else if (typeof parsed.message === 'string') {
    raw = parsed.message;
  }
  return redactSecret(raw, apiKey).replace(/\s+/g, ' ').trim().slice(0, 180);
}

function parseCompletionPayload(
  payload: unknown,
): { content: string; model: string | null } | null {
  if (!isRecord(payload) || !Array.isArray(payload.choices)) return null;
  const first: unknown = payload.choices[0];
  if (!isRecord(first) || !isRecord(first.message)) return null;
  const content = first.message.content;
  if (typeof content !== 'string' || !content.trim()) return null;
  const model =
    typeof payload.model === 'string' && payload.model.trim()
      ? payload.model
      : null;
  return { content, model };
}

export interface StudyChatCompletionInput {
  baseUrl: string;
  model: string;
  apiKey: string;
  messages: StudyChatMessage[];
  /** Test seam: defaults to global fetch. */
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

/**
 * Posts an OpenAI-compatible chat completion request. Never logs the key or
 * prompt; provider errors are reduced to short, key-redacted messages.
 */
export async function chatCompletion(
  input: StudyChatCompletionInput,
): Promise<StudyChatCompletionResult> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new StudyProviderError(
      'missing-key',
      'Add an API key in Settings → Study to use chapter checks.',
    );
  }
  const model = input.model.trim();
  if (!model) {
    throw new StudyProviderError(
      'invalid-config',
      'Add a model name in Settings → Study to write questions.',
    );
  }
  const baseUrlError = validateStudyBaseUrl(input.baseUrl);
  if (baseUrlError) {
    throw new StudyProviderError('invalid-config', baseUrlError);
  }
  const url = `${normalizeStudyBaseUrl(input.baseUrl)}/chat/completions`;
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new StudyProviderError(
      'network',
      "Couldn't reach the provider. Check your connection and try again.",
      { retryable: true },
    );
  }

  const controller = new AbortController();
  let timedOut = false;
  let cancelled = input.signal?.aborted === true;
  const onAbort = () => {
    cancelled = true;
    controller.abort();
  };
  if (input.signal) {
    if (input.signal.aborted) controller.abort();
    else input.signal.addEventListener('abort', onAbort, { once: true });
  }
  const timeoutMs = Math.max(1, input.timeoutMs ?? 60_000);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const failure = (error: unknown): StudyProviderError => {
    if (cancelled) {
      return new StudyProviderError('cancelled', 'Check cancelled.');
    }
    if (timedOut) {
      return new StudyProviderError(
        'timeout',
        'The provider took too long to answer. Try again.',
        { retryable: true, cause: error },
      );
    }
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
  };

  try {
    let response: Response;
    try {
      response = await fetchImpl(url, {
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
        signal: controller.signal,
      });
    } catch (error) {
      throw failure(error);
    }

    let body = '';
    try {
      body = await response.text();
    } catch (error) {
      throw failure(error);
    }
    if (cancelled) {
      throw new StudyProviderError('cancelled', 'Check cancelled.');
    }
    if (timedOut) {
      throw failure(new Error('timeout'));
    }

    if (!response.ok) {
      if (response.status === 401) {
        throw new StudyProviderError(
          'unauthorized',
          'The provider rejected the API key. Check the key in Settings → Study.',
          { status: 401 },
        );
      }
      if (response.status === 403) {
        throw new StudyProviderError(
          'forbidden',
          'The provider refused this request. Check that the key and model are allowed in Settings → Study.',
          { status: 403 },
        );
      }
      if (response.status === 429) {
        const retryAfter = response.headers?.get?.('retry-after')?.trim();
        throw new StudyProviderError(
          'rate-limited',
          retryAfter
            ? `The provider is limiting requests. Try again in ${retryAfter} seconds.`
            : 'The provider is limiting requests. Wait a moment and try again.',
          { retryable: true, status: 429 },
        );
      }
      if (response.status >= 500) {
        throw new StudyProviderError(
          'server',
          'The provider had a temporary problem. Try again.',
          { retryable: true, status: response.status },
        );
      }
      const detail = providerBodyMessage(body, apiKey);
      throw new StudyProviderError(
        'http',
        detail
          ? `The provider could not complete the request (${response.status}): ${detail}`
          : `The provider could not complete the request (status ${response.status}).`,
        { status: response.status, retryable: response.status >= 408 },
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new StudyProviderError(
        'malformed-response',
        'The provider returned an unreadable answer. Try again.',
        { retryable: true },
      );
    }
    const completion = parseCompletionPayload(payload);
    if (!completion) {
      throw new StudyProviderError(
        'malformed-response',
        'The provider returned an empty answer. Try again.',
        { retryable: true },
      );
    }
    return {
      content: completion.content,
      model: completion.model ?? model,
    };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onAbort);
  }
}

export function studyRequestConfig(settings: StudySettings): StudySettings {
  return {
    providerBaseUrl: normalizeStudyBaseUrl(settings.providerBaseUrl),
    model: settings.model.trim(),
  };
}
