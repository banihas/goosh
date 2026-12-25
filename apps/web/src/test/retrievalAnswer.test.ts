// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetGooshDb, getSetting } from '../lib/storage';
import type { RetrievalResultItem } from '../lib/retrieval/types';
import {
  ANSWER_PASSAGE_CHAR_LIMIT,
  ANSWER_SETTINGS_KEY,
  INSUFFICIENT_EVIDENCE_MESSAGE,
  AnswerGenerationError,
  answerDisclosureText,
  answerErrorMessage,
  answerSettingsIssue,
  disableAnswerSettings,
  generateGroundedAnswer,
  getAnswerApiKey,
  hasAnswerApiKey,
  isAnswerConfigured,
  isAnswerSettingsConfigured,
  loadAnswerSettings,
  normalizeAnswerSettings,
  parseAnswerSegments,
  removeAnswerApiKey,
  saveAnswerApiKey,
  saveAnswerSettings,
  selectAnswerPassages,
  testAnswerConnection,
  validateAnswerBaseUrl,
  type AnswerCitationSegment,
  type AnswerProviderSettings,
} from '../lib/retrieval/answer';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeResult(index: number, overrides: Partial<RetrievalResultItem> = {}): RetrievalResultItem {
  return {
    chunkId: `chunk-${index}`,
    documentId: `doc-${index}`,
    title: `Document ${index}`,
    format: 'pdf',
    chapterId: `c${index}`,
    chapterTitle: `Chapter ${index}`,
    paragraphId: `p${index}`,
    paragraphIds: [`p${index}`],
    pageStart: index,
    pageEnd: index,
    text: `Passage ${index} evidence text about the reading room.`,
    snippet: `Passage ${index} evidence text.`,
    matches: [],
    signals: { lexicalRank: index + 1 },
    rrfScore: 0.02,
    score: 0.02,
    href: `/reader/doc-${index}?chapter=c${index}&paragraph=p${index}`,
    tags: [],
    ...overrides,
  };
}

const CONFIGURED: AnswerProviderSettings = {
  kind: 'local',
  baseUrl: 'http://localhost:11434/v1',
  model: 'llama3.2',
  enabled: true,
};

const RESULTS = Array.from({ length: 8 }, (_, index) => makeResult(index));

describe('answer provider settings and key storage', () => {
  beforeEach(async () => {
    await resetGooshDb();
    window.localStorage.clear();
  });
  afterEach(async () => {
    await removeAnswerApiKey();
    window.localStorage.clear();
    await resetGooshDb();
  });

  it('validates endpoint URLs and configuration gating', () => {
    expect(validateAnswerBaseUrl('')).toContain('Enter the endpoint base URL');
    expect(validateAnswerBaseUrl('not a url')).toContain('valid endpoint URL');
    expect(validateAnswerBaseUrl('ftp://localhost/v1')).toContain('http:// or https://');
    expect(validateAnswerBaseUrl('http://localhost:11434/v1')).toBeNull();
    expect(validateAnswerBaseUrl('http://127.0.0.1:8080/v1')).toBeNull();
    expect(validateAnswerBaseUrl('http://model.local/v1')).toBeNull();
    expect(validateAnswerBaseUrl('http://example.com/v1')).toContain('https://');
    expect(validateAnswerBaseUrl('https://api.openai.com/v1')).toBeNull();
    expect(validateAnswerBaseUrl('https://user:pass@api.openai.com/v1')).toContain(
      'not inside the URL',
    );
    expect(validateAnswerBaseUrl('http://user:pass@localhost:11434/v1')).toContain(
      'not inside the URL',
    );

    expect(normalizeAnswerSettings(null)).toEqual({
      kind: 'local',
      baseUrl: '',
      model: '',
      enabled: false,
    });
    expect(
      normalizeAnswerSettings({
        kind: 'hosted',
        baseUrl: ' https://api.example.test/v1/ ',
        model: ' gpt-x ',
        enabled: 'yes',
      }),
    ).toEqual({
      kind: 'hosted',
      baseUrl: 'https://api.example.test/v1',
      model: 'gpt-x',
      enabled: false,
    });
    expect(answerSettingsIssue({ ...CONFIGURED, model: ' ' })).toContain('model name');
    expect(isAnswerSettingsConfigured({ ...CONFIGURED, enabled: false })).toBe(false);
    expect(isAnswerSettingsConfigured(CONFIGURED)).toBe(true);
  });

  it('saves settings, encrypts keys separately, and never writes keys into settings', async () => {
    expect(await loadAnswerSettings()).toEqual({
      kind: 'local',
      baseUrl: '',
      model: '',
      enabled: false,
    });
    expect(await isAnswerConfigured()).toBe(false);

    const saved = await saveAnswerSettings({
      kind: 'hosted',
      baseUrl: ' https://api.example.test/v1/ ',
      model: ' gpt-x ',
      enabled: true,
    });
    expect(saved).toEqual({
      kind: 'hosted',
      baseUrl: 'https://api.example.test/v1',
      model: 'gpt-x',
      enabled: true,
    });
    expect(await loadAnswerSettings()).toEqual(saved);
    expect(await isAnswerConfigured()).toBe(true);

    expect(await saveAnswerApiKey('sk-super-secret-key')).toBe(true);
    expect(await hasAnswerApiKey()).toBe(true);
    expect(await getAnswerApiKey()).toBe('sk-super-secret-key');
    const storedSettings = await getSetting<unknown>(ANSWER_SETTINGS_KEY, null);
    expect(JSON.stringify(storedSettings)).not.toContain('sk-super-secret-key');
    const localDump = JSON.stringify({ ...window.localStorage });
    expect(localDump).not.toContain('sk-super-secret-key');

    await removeAnswerApiKey();
    expect(await hasAnswerApiKey()).toBe(false);
    expect(await getAnswerApiKey()).toBeNull();

    await disableAnswerSettings();
    expect((await loadAnswerSettings()).enabled).toBe(false);
    expect(await isAnswerConfigured()).toBe(false);
  });
});

describe('answer passage selection and disclosure', () => {
  it('selects the top six passages, truncates long text, and builds the disclosure', () => {
    const longResult = makeResult(0, { text: 'x'.repeat(ANSWER_PASSAGE_CHAR_LIMIT + 50) });
    const sources = selectAnswerPassages([longResult, ...RESULTS.slice(1)]);
    expect(sources).toHaveLength(6);
    expect(sources.map((source) => source.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(sources.map((source) => source.resultIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(sources[0].text.length).toBe(ANSWER_PASSAGE_CHAR_LIMIT + 1);
    expect(sources[0].text.endsWith('…')).toBe(true);
    expect(sources[0].href).toBe('/reader/doc-0?chapter=c0&paragraph=p0');
    expect(selectAnswerPassages(RESULTS, 2)).toHaveLength(2);

    const disclosure = answerDisclosureText(sources, CONFIGURED);
    expect(disclosure).toContain('Sends your question');
    expect(disclosure).toContain('top 6 retrieved passages');
    expect(disclosure).toContain('localhost:11434');
    expect(disclosure).toContain('llama3.2');
    expect(disclosure).toContain('Nothing is sent until you click Generate answer');
  });
});

describe('grounded answer generation', () => {
  it('refuses to send anything unless configured and explicitly called', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { choices: [{ message: { content: 'ok [1]' } }] }),
    );
    await expect(
      generateGroundedAnswer(
        {
          question: 'What is in the reading room?',
          results: RESULTS,
          settings: { ...CONFIGURED, enabled: false },
        },
        { fetchImpl: fetchImpl as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({ code: 'not-configured' });
    expect(fetchImpl).not.toHaveBeenCalled();

    const result = await generateGroundedAnswer(
      { question: 'q', results: RESULTS, settings: CONFIGURED },
      { fetchImpl: fetchImpl as unknown as typeof fetch, timeoutMs: 50 },
    );
    expect(result.insufficientEvidence).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('posts only the question and selected passages, maps citations, and keeps out-of-range markers literal', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return jsonResponse(200, {
        choices: [{ message: { content: 'Grounded answer [1] and [3], plus bad [9] and [2][3].' } }],
      });
    };
    const result = await generateGroundedAnswer(
      {
        question: 'How does the reading room work?',
        results: RESULTS,
        settings: CONFIGURED,
        apiKey: 'sk-test-key',
      },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(call.url).not.toContain('sk-test-key');
    expect(call.init.method).toBe('POST');
    const headers = call.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-test-key');
    expect(headers['content-type']).toBe('application/json');
    const bodyText = String(call.init.body);
    expect(bodyText).not.toContain('sk-test-key');
    const body = JSON.parse(bodyText) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
      stream: boolean;
      temperature: number;
    };
    expect(body.model).toBe('llama3.2');
    expect(body.stream).toBe(false);
    expect(body.temperature).toBe(0);
    expect(body.messages).toHaveLength(2);
    expect(body.messages[1]).toEqual({
      role: 'user',
      content: 'How does the reading room work?',
    });
    const system = body.messages[0].content;
    expect(system).toContain('ONLY');
    expect(system).toContain('[1] Document 0 — Chapter 0');
    expect(system).toContain('[6] Document 5 — Chapter 5');
    expect(system).not.toContain('[7] Document 6');
    expect(system).toContain('Passage 0 evidence text');
    expect(system).toContain('NOT_ENOUGH_EVIDENCE');

    expect(result.insufficientEvidence).toBe(false);
    expect(result.text).toContain('Grounded answer');
    const citationSegments = result.segments.filter(
      (segment): segment is AnswerCitationSegment => segment.type === 'citation',
    );
    expect(result.citations.map((source) => source.index)).toEqual([1, 3, 2]);
    expect(citationSegments.map((segment) => segment.citation.index)).toEqual([1, 3, 2, 3]);
    expect(citationSegments[0].citation.href).toBe(RESULTS[0].href);
    expect(citationSegments[1].citation.href).toBe(RESULTS[2].href);
    expect(citationSegments[2].citation.href).toBe(RESULTS[1].href);
    // [9] is outside the passage list and remains plain text, never a link.
    const literalSegment = result.segments.find(
      (segment) => segment.type === 'text' && segment.text.includes('[9]'),
    );
    expect(literalSegment).toBeTruthy();
    expect(result.usedResultIndexes).toEqual([0, 1, 2]);
    expect(result.sentPassageCount).toBe(6);
    expect(result.destinationHost).toBe('localhost:11434');
    expect(result.destinationBaseUrl).toBe('http://localhost:11434/v1');
    expect(result.model).toBe('llama3.2');
    expect(result.sources).toHaveLength(6);
  });

  it('parses citations safely without mapping unknown numbers', () => {
    const sources = selectAnswerPassages(RESULTS, 2);
    const parsed = parseAnswerSegments('A [1] B [7] C [2] D [0]', sources);
    expect(parsed.citations.map((source) => source.index)).toEqual([1, 2]);
    const texts = parsed.segments
      .filter((segment) => segment.type === 'text')
      .map((segment) => (segment.type === 'text' ? segment.text : ''))
      .join('');
    expect(texts).toContain('[7]');
    expect(texts).toContain('[0]');
    expect(texts).not.toContain('[1]');
    expect(texts).not.toContain('[2]');
  });

  it('returns a clear not-enough-evidence path', async () => {
    const result = await generateGroundedAnswer(
      { question: 'Unanswerable?', results: RESULTS, settings: CONFIGURED },
      {
        fetchImpl: (async () =>
          jsonResponse(200, {
            choices: [{ message: { content: '  NOT_ENOUGH_EVIDENCE  ' } }],
          })) as unknown as typeof fetch,
      },
    );
    expect(result.insufficientEvidence).toBe(true);
    expect(result.message).toBe(INSUFFICIENT_EVIDENCE_MESSAGE);
    expect(result.segments).toEqual([]);
    expect(result.citations).toEqual([]);
    expect(result.text).toBe('');
    expect(result.sentPassageCount).toBe(6);
  });

  it('reports HTTP, malformed, network, timeout, cancel, and empty-input failures without leaking keys', async () => {
    const secret = 'sk-do-not-leak-me';
    const errorOf = async (
      promise: Promise<unknown>,
    ): Promise<AnswerGenerationError> => {
      try {
        await promise;
      } catch (error) {
        expect(error).toBeInstanceOf(AnswerGenerationError);
        return error as AnswerGenerationError;
      }
      throw new Error('expected rejection');
    };

    const unauthorized = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED, apiKey: secret },
        {
          fetchImpl: (async () =>
            jsonResponse(401, { error: { message: `bad key ${secret}` } })) as unknown as typeof fetch,
        },
      ),
    );
    expect(unauthorized.code).toBe('http');
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.message).toContain('rejected the API key');
    expect(unauthorized.message).not.toContain(secret);

    const badRequest = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED, apiKey: secret },
        {
          fetchImpl: (async () =>
            jsonResponse(400, {
              error: { message: `request failed for key ${secret} because model missing` },
            })) as unknown as typeof fetch,
        },
      ),
    );
    expect(badRequest.code).toBe('http');
    expect(badRequest.message).not.toContain(secret);
    expect(badRequest.message).toContain('[redacted]');

    const notFound = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED },
        {
          fetchImpl: (async () => jsonResponse(404, {})) as unknown as typeof fetch,
        },
      ),
    );
    expect(notFound.message).toContain('404');
    expect(notFound.message).toContain('/v1');

    const serverError = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED },
        {
          fetchImpl: (async () => jsonResponse(500, {})) as unknown as typeof fetch,
        },
      ),
    );
    expect(serverError.message).toContain('server error (500)');

    const malformedJson = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED },
        {
          fetchImpl: (async () =>
            new Response('<html>oops</html>', { status: 200 })) as unknown as typeof fetch,
        },
      ),
    );
    expect(malformedJson.code).toBe('malformed');

    const malformedShape = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED },
        {
          fetchImpl: (async () => jsonResponse(200, { choices: [] })) as unknown as typeof fetch,
        },
      ),
    );
    expect(malformedShape.code).toBe('malformed');

    const emptyAnswer = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED },
        {
          fetchImpl: (async () =>
            jsonResponse(200, { choices: [{ message: { content: '  ' } }] })) as unknown as typeof fetch,
        },
      ),
    );
    expect(emptyAnswer.code).toBe('malformed');

    const network = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED },
        {
          fetchImpl: (async () => {
            throw new TypeError('fetch failed');
          }) as unknown as typeof fetch,
        },
      ),
    );
    expect(network.code).toBe('network');
    expect(network.message).toContain('localhost:11434');

    const hangingFetch = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        const abort = () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
      })) as unknown as typeof fetch;

    const timeout = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED },
        { fetchImpl: hangingFetch, timeoutMs: 15 },
      ),
    );
    expect(timeout.code).toBe('timeout');
    expect(timeout.message).toContain('timed out');

    const controller = new AbortController();
    const cancelledPromise = generateGroundedAnswer(
      { question: 'q', results: RESULTS, settings: CONFIGURED },
      { fetchImpl: hangingFetch, signal: controller.signal, timeoutMs: 5000 },
    );
    controller.abort();
    const cancelled = await errorOf(cancelledPromise);
    expect(cancelled.code).toBe('cancelled');

    const preAborted = new AbortController();
    preAborted.abort();
    const cancelledBeforeFetch = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: RESULTS, settings: CONFIGURED },
        {
          fetchImpl: (async () => {
            throw new Error('must not be called');
          }) as unknown as typeof fetch,
          signal: preAborted.signal,
        },
      ),
    );
    expect(cancelledBeforeFetch.code).toBe('cancelled');

    const noPassages = await errorOf(
      generateGroundedAnswer(
        { question: 'q', results: [], settings: CONFIGURED },
        { fetchImpl: (async () => jsonResponse(200, {})) as unknown as typeof fetch },
      ),
    );
    expect(noPassages.code).toBe('no-passages');

    const emptyQuestion = await errorOf(
      generateGroundedAnswer(
        { question: '   ', results: RESULTS, settings: CONFIGURED },
        { fetchImpl: (async () => jsonResponse(200, {})) as unknown as typeof fetch },
      ),
    );
    expect(emptyQuestion.code).toBe('invalid-config');

    expect(answerErrorMessage(network)).toBe(network.message);
    expect(answerErrorMessage('weird')).toContain('failed');
  });
});

describe('answer connection test', () => {
  it('tests /models with auth, reports models, and surfaces errors without keys', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return jsonResponse(200, { data: [{ id: 'llama3.2' }, { id: 'mistral' }] });
    };
    const result = await testAnswerConnection(
      CONFIGURED,
      'sk-connection-key',
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(result.ok).toBe(true);
    expect(result.message).toContain('localhost:11434');
    expect(result.message).toContain('2 models available');
    expect(result.message).toContain('llama3.2');
    expect(calls[0].url).toBe('http://localhost:11434/v1/models');
    expect(calls[0].init.method).toBe('GET');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(
      'Bearer sk-connection-key',
    );

    const rejected = await testAnswerConnection(CONFIGURED, 'sk-bad', {
      fetchImpl: (async () =>
        jsonResponse(401, { error: 'bad key sk-bad' })) as unknown as typeof fetch,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.message).toContain('rejected the API key');
    expect(rejected.message).not.toContain('sk-bad');

    const unreachable = await testAnswerConnection(CONFIGURED, undefined, {
      fetchImpl: (async () => {
        throw new TypeError('refused');
      }) as unknown as typeof fetch,
    });
    expect(unreachable.ok).toBe(false);
    expect(unreachable.message).toContain('Couldn’t reach');

    const hangingFetch = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      })) as unknown as typeof fetch;
    const timedOut = await testAnswerConnection(CONFIGURED, undefined, {
      fetchImpl: hangingFetch,
      timeoutMs: 15,
    });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.message).toContain('timed out');

    const invalid = await testAnswerConnection({ ...CONFIGURED, baseUrl: '' });
    expect(invalid.ok).toBe(false);
    expect(invalid.message).toContain('Enter the endpoint base URL');
  });
});
