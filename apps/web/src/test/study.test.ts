import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_STUDY_PROVIDER_BASE_URL,
  DEFAULT_STUDY_SETTINGS,
  type Document,
  type Figure,
  type Paragraph,
  type StoredChapter,
  type StudyAssessment,
  type StudyQuestion,
  type StudyShortAnswerQuestion,
} from '../types';
import {
  STUDY_API_KEY_STORAGE_KEY,
  STUDY_DEVICE_KEY_STORAGE_KEY,
  STUDY_KEY_PREFIX,
  getStudyApiKey,
  hasStudyApiKey,
  removeStudyApiKey,
  saveStudyApiKey,
} from '../lib/study/credentials';
import {
  chatCompletion,
  redactSecret,
  StudyProviderError,
} from '../lib/study/provider';
import {
  buildStudyContext,
  formatStudyContextForPrompt,
  STUDY_DEFAULT_CHAR_BUDGET,
} from '../lib/study/context';
import {
  buildStudyGenerationMessages,
  generateStudyAssessment,
  parseStudyQuestions,
  StudyGenerationError,
} from '../lib/study/generation';
import { createIdGenerator } from '../lib/study/ids';
import {
  createStudyAttempt,
  emptyStudyAnswerDraft,
  feedbackForQuestion,
  gradeStudyAttempt,
  isQuestionAnswered,
  latestStudyAttempt,
  parseShortAnswerFeedback,
  requestShortAnswerFeedback,
  studyQuestionCorrectAnswerText,
  studyUserAnswerText,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
  upsertShortAnswerFeedback,
} from '../lib/study/grading';
import {
  normalizeStudySettings,
  studySetupIssue,
  validateStudyBaseUrl,
} from '../lib/study/settings';
import {
  getApiKey as getTtsApiKey,
  removeApiKey as removeTtsApiKey,
  saveApiKey as saveTtsApiKey,
} from '../lib/tts/credentials';
import {
  DB_VERSION,
  deleteDocumentCascade,
  getAssessment,
  getAssessmentAttempt,
  getDocument,
  getSetting,
  listAssessmentAttempts,
  listAssessments,
  listAttemptsForAssessment,
  openGooshDb,
  putAssessment,
  putAssessmentAttempt,
  putDocument,
  removeAllLocalData,
  resetGooshDb,
  restoreDocumentSnapshot,
  setSetting,
} from '../lib/storage';

function para(
  chapterId: string,
  id: string,
  text: string,
  kind: Paragraph['kind'] = 'body',
  sourcePage = 1,
): Paragraph {
  return {
    id,
    documentId: 'b1',
    chapterId,
    orderIndex: 0,
    kind,
    text,
    sourcePage,
  };
}

function chapter(
  id: string,
  title: string,
  orderIndex: number,
  paragraphs: Paragraph[],
): StoredChapter {
  return {
    id,
    documentId: 'b1',
    title,
    orderIndex,
    startPage: orderIndex + 1,
    paragraphs: paragraphs.map((item, index) => ({ ...item, orderIndex: index })),
  };
}

function makeBook(id: string): Document {
  const now = Date.now();
  return {
    id,
    format: 'pdf',
    title: `Document ${id}`,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `hash-${id}`,
    pageCount: 3,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
  };
}

function makeFigure(): Figure {
  return {
    id: 'f1',
    documentId: 'b1',
    chapterId: 'c2',
    orderIndex: 0,
    beforeParagraphId: 'c2p1',
    sourcePage: 3,
    caption: 'Figure 1: A caption',
    dataUrl: 'data:image/jpeg;base64,AAAA',
    width: 10,
    height: 10,
  };
}

function sampleChapters(): StoredChapter[] {
  return [
    chapter('c1', 'Beginnings', 0, [
      para('c1', 'c1p1', 'Alpha one.', 'body', 1),
      para('c1', 'c1p2', 'Page 1', 'pagePlaceholder', 1),
      para('c1', 'c1p3', 'A heading', 'heading', 2),
    ]),
    chapter('c2', 'Second Steps', 1, [
      para('c2', 'c2p0', 'Page 3', 'pagePlaceholder', 3),
      para('c2', 'c2p1', 'Current paragraph one.', 'body', 3),
      para('c2', 'c2p2', 'const x = 1;', 'code', 3),
      para('c2', 'c2p3', 'A quoted line.', 'quote', 4),
    ]),
    chapter('c3', 'Later Steps', 2, [
      para('c3', 'c3p1', 'Future material.', 'body', 5),
    ]),
  ];
}

function budgetChapters(): StoredChapter[] {
  return [
    chapter('c1', 'Oldest', 0, [para('c1', 'c1p1', 'Oldest fact.')]),
    chapter('c2', 'Near', 1, [
      para('c2', 'c2p1', 'Near fact one.'),
      para('c2', 'c2p2', 'Near fact two.'),
    ]),
    chapter('c3', 'Current', 2, [
      para('c3', 'c3p1', 'Current idea.'),
      para('c3', 'c3p2', 'Current detail.'),
    ]),
  ];
}

function sampleAssessment(): StudyAssessment {
  const questions: StudyQuestion[] = [
    {
      id: 'q-mc1',
      type: 'multiple-choice',
      prompt: 'Which idea appears in the chapter?',
      options: ['First choice', 'Second choice', 'Third choice'],
      correctOptionIndex: 1,
      explanation: 'The chapter states the second choice.',
      sourceAnchor: {
        chapterId: 'c2',
        chapterTitle: 'Second Steps',
        paragraphId: 'c2p1',
        excerpt: 'Current paragraph one.',
        page: 3,
      },
    },
    {
      id: 'q-tf1',
      type: 'true-false',
      prompt: 'The chapter includes code.',
      correctAnswer: true,
      explanation: 'A code paragraph is part of the chapter.',
      sourceAnchor: {
        chapterId: 'c2',
        chapterTitle: 'Second Steps',
        paragraphId: 'c2p2',
        excerpt: 'const x = 1;',
        page: 3,
      },
    },
    {
      id: 'q-sa1',
      type: 'short-answer',
      prompt: 'Explain the quoted line.',
      referenceAnswer: 'It emphasizes the main idea.',
      keyPoints: ['Names the main idea', 'Uses the quote'],
      explanation: 'The quote reinforces the chapter argument.',
      sourceAnchor: {
        chapterId: 'c2',
        chapterTitle: 'Second Steps',
        paragraphId: 'c2p3',
        excerpt: 'A quoted line.',
        page: 4,
      },
    },
    {
      id: 'q-mc2',
      type: 'multiple-choice',
      prompt: 'What is the paragraph about?',
      options: ['Reading', 'Writing'],
      correctOptionIndex: 0,
      explanation: 'The paragraph is about reading.',
      sourceAnchor: {
        chapterId: 'c2',
        chapterTitle: 'Second Steps',
        paragraphId: 'c2p1',
        excerpt: 'Current paragraph one.',
      },
    },
  ];
  return {
    id: 'study-seed',
    documentId: 'b1',
    contentHash: 'hash-b1',
    scope: 'chapter',
    targetChapterId: 'c2',
    targetChapterTitle: 'Second Steps',
    questions,
    generator: {
      providerBaseUrl: DEFAULT_STUDY_PROVIDER_BASE_URL,
      model: 'openai/gpt-4o-mini',
    },
    generatorVersion: 'study-foundation-1',
    contextSummary: {
      charBudget: null,
      includedCharacters: 100,
      includedChapterIds: ['c2'],
      omittedChapterIds: [],
      omittedEarlierMaterial: false,
      truncated: false,
    },
    createdAt: 1000,
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function completion(content: string, model = 'served-model'): Response {
  return jsonResponse({
    model,
    choices: [{ message: { content } }],
  });
}

function headerValue(init: RequestInit | undefined, name: string): string | null {
  const headers = new Headers(init?.headers);
  return headers.get(name);
}

interface LocalStorageHarness {
  data: Map<string, string>;
  restore: () => void;
}

let storageHarness: LocalStorageHarness | null = null;
const originalLocalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  'localStorage',
);

function installLocalStorage(): LocalStorageHarness {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => (data.has(key) ? (data.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      data.set(key, String(value));
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  } as Storage;
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  const harness: LocalStorageHarness = {
    data,
    restore: () => {
      if (originalLocalStorage) {
        Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
      } else {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      }
    },
  };
  storageHarness = harness;
  return harness;
}

afterEach(() => {
  storageHarness?.restore();
  storageHarness = null;
  vi.restoreAllMocks();
});

describe('study provider client', () => {
  it('normalizes the base URL and posts an authenticated chat completion', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return completion('{"ok":true}', 'served-model');
    }) as unknown as typeof fetch;

    const result = await chatCompletion({
      baseUrl: 'http://localhost:11434/v1///',
      model: 'local-model',
      apiKey: 'sk-secret-123',
      messages: [{ role: 'user', content: 'Say hello' }],
      fetchImpl: fetchMock,
    });

    expect(capturedUrl).toBe('http://localhost:11434/v1/chat/completions');
    expect(headerValue(capturedInit, 'Authorization')).toBe('Bearer sk-secret-123');
    expect(headerValue(capturedInit, 'Content-Type')).toBe('application/json');
    const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'local-model',
      stream: false,
      messages: [{ role: 'user', content: 'Say hello' }],
    });
    expect(result).toEqual({ content: '{"ok":true}', model: 'served-model' });
  });

  it('blocks a request without a key or model before touching the network', async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch;
    await expect(
      chatCompletion({
        baseUrl: 'https://example.test/v1',
        model: 'm',
        apiKey: '   ',
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'missing-key' });
    await expect(
      chatCompletion({
        baseUrl: 'https://example.test/v1',
        model: '',
        apiKey: 'secret',
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'invalid-config' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [429, 'rate-limited'],
    [500, 'server'],
    [400, 'http'],
  ])('maps HTTP %i to %s without leaking the key', async (status, code) => {
    const secret = 'sk-super-secret-value';
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { message: `bad key ${secret}` } }, status),
    ) as unknown as typeof fetch;

    let thrown: unknown;
    try {
      await chatCompletion({
        baseUrl: 'https://provider.test/v1',
        model: 'm',
        apiKey: secret,
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl: fetchMock,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(StudyProviderError);
    expect((thrown as StudyProviderError).code).toBe(code);
    expect((thrown as Error).message).not.toContain(secret);
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleLog).not.toHaveBeenCalled();
  });

  it('maps network, malformed responses, timeouts, and cancellation', async () => {
    const networkFetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(
      chatCompletion({
        baseUrl: 'https://provider.test/v1',
        model: 'm',
        apiKey: 'secret',
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl: networkFetch,
      }),
    ).rejects.toMatchObject({ code: 'network', retryable: true });

    const malformedFetch = vi.fn(async () => new Response('not json', { status: 200 })) as unknown as typeof fetch;
    await expect(
      chatCompletion({
        baseUrl: 'https://provider.test/v1',
        model: 'm',
        apiKey: 'secret',
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl: malformedFetch,
      }),
    ).rejects.toMatchObject({ code: 'malformed-response' });

    const emptyChoicesFetch = vi.fn(async () => jsonResponse({ choices: [] })) as unknown as typeof fetch;
    await expect(
      chatCompletion({
        baseUrl: 'https://provider.test/v1',
        model: 'm',
        apiKey: 'secret',
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl: emptyChoicesFetch,
      }),
    ).rejects.toMatchObject({ code: 'malformed-response' });

    const hangingFetch = vi.fn((_url: string, init?: RequestInit) => {
      const { promise, reject } = Promise.withResolvers<Response>();
      init?.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
      return promise;
    }) as unknown as typeof fetch;

    await expect(
      chatCompletion({
        baseUrl: 'https://provider.test/v1',
        model: 'm',
        apiKey: 'secret',
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl: hangingFetch,
        timeoutMs: 5,
      }),
    ).rejects.toMatchObject({ code: 'timeout', retryable: true });

    const controller = new AbortController();
    const pending = chatCompletion({
      baseUrl: 'https://provider.test/v1',
      model: 'm',
      apiKey: 'secret',
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl: hangingFetch,
      signal: controller.signal,
      timeoutMs: 1000,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('redacts secrets in echoed provider messages', () => {
    expect(redactSecret('token sk-abc failed', 'sk-abc')).toBe(
      'token [redacted] failed',
    );
  });
});

describe('study credentials and settings privacy', () => {
  it('stores study keys encrypted under a separate namespace from narration keys', async () => {
    const { data } = installLocalStorage();
    expect(await hasStudyApiKey()).toBe(false);
    expect(await saveStudyApiKey('  sk-study-secret-xyz  ')).toBe(true);
    expect(await hasStudyApiKey()).toBe(true);
    expect(await getStudyApiKey()).toBe('sk-study-secret-xyz');
    expect(data.has(STUDY_API_KEY_STORAGE_KEY)).toBe(true);
    expect(STUDY_API_KEY_STORAGE_KEY.startsWith('goosh.study.')).toBe(true);
    expect(STUDY_DEVICE_KEY_STORAGE_KEY.startsWith('goosh.study.')).toBe(true);

    for (const [key, value] of data) {
      expect(value).not.toContain('sk-study-secret-xyz');
      expect(key.startsWith('goosh.tts.')).toBe(false);
    }

    expect(await saveTtsApiKey('openrouter', 'sk-tts-secret-abc')).toBe(true);
    expect(await getTtsApiKey('openrouter')).toBe('sk-tts-secret-abc');
    expect(await getStudyApiKey()).toBe('sk-study-secret-xyz');
    for (const [, value] of data) {
      expect(value).not.toContain('sk-study-secret-xyz');
      expect(value).not.toContain('sk-tts-secret-abc');
    }

    await removeStudyApiKey();
    expect(await hasStudyApiKey()).toBe(false);
    expect(await getTtsApiKey('openrouter')).toBe('sk-tts-secret-abc');
    await removeTtsApiKey('openrouter');
    expect(await getTtsApiKey('openrouter')).toBeNull();
    expect([...data.keys()].some((key) => key.startsWith(STUDY_KEY_PREFIX))).toBe(
      true,
    );
  });

  it('keeps the study key out of app settings storage', async () => {
    installLocalStorage();
    await resetGooshDb();
    const secret = 'sk-never-in-settings-42';
    await saveStudyApiKey(secret);
    const settings = {
      ...DEFAULT_APP_SETTINGS,
      study: {
        providerBaseUrl: 'https://provider.example/v1',
        model: 'openai/gpt-4o-mini',
      },
    };
    await setSetting('appSettings', settings);
    const stored = await getSetting<typeof settings>('appSettings', settings);
    expect(stored.study).toEqual(settings.study);
    expect(JSON.stringify(stored)).not.toContain(secret);
  });

  it('normalizes study settings and explains missing prerequisites', () => {
    expect(normalizeStudySettings(undefined)).toEqual(DEFAULT_STUDY_SETTINGS);
    expect(
      normalizeStudySettings({
        providerBaseUrl: ' https://example.test/v1/// ',
        model: '  model-a  ',
      }),
    ).toEqual({ providerBaseUrl: 'https://example.test/v1', model: 'model-a' });
    expect(normalizeStudySettings({ providerBaseUrl: '' }).providerBaseUrl).toBe(
      DEFAULT_STUDY_PROVIDER_BASE_URL,
    );
    expect(validateStudyBaseUrl('ftp://example.test')).toContain('http://');
    expect(validateStudyBaseUrl('https://openrouter.ai/api/v1')).toBeNull();
    expect(
      studySetupIssue({ providerBaseUrl: 'https://x.test/v1', model: 'm' }, false),
    ).toContain('API key');
    expect(
      studySetupIssue({ providerBaseUrl: 'https://x.test/v1', model: ' ' }, true),
    ).toContain('model');
    expect(
      studySetupIssue({ providerBaseUrl: 'https://x.test/v1', model: 'm' }, true),
    ).toBeNull();
  });
});

describe('study context builder', () => {
  it('collects readable chapter paragraphs and captions with stable ids', () => {
    const context = buildStudyContext({
      chapters: sampleChapters(),
      figures: [makeFigure()],
      targetChapterId: 'c2',
      scope: 'chapter',
    });
    expect(context.charBudget).toBeNull();
    expect(context.items.map((item) => item.id)).toEqual([
      's1',
      's2',
      's3',
      's4',
    ]);
    expect(context.items.map((item) => item.sourceId)).toEqual([
      'c2p1',
      'f1',
      'c2p2',
      'c2p3',
    ]);
    expect(context.items[0]).toMatchObject({
      id: 's1',
      sourceId: 'c2p1',
      paragraphId: 'c2p1',
      chapterId: 'c2',
      chapterTitle: 'Second Steps',
      kind: 'body',
      page: 3,
    });
    expect(context.items[1]).toMatchObject({
      id: 's2',
      sourceId: 'f1',
      paragraphId: 'c2p1',
      kind: 'figure-caption',
      text: 'Figure 1: A caption',
    });
    expect(context.items.map((item) => item.kind)).toContain('code');
    expect(context.items.map((item) => item.kind)).toContain('quote');
    expect(context.items.some((item) => item.sourceId === 'c2p0')).toBe(false);
    expect(context.chapters.map((item) => item.title)).toEqual(['Second Steps']);
    expect(context.includedChapterIds).toEqual(['c2']);
    expect(context.omittedEarlierMaterial).toBe(false);
  });

  it('balances the budget across chapters and emits material in chronological order', () => {
    const chapters = budgetChapters();
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c3',
      scope: 'upToChapter',
      charBudget: 50,
    });
    expect(context.charBudget).toBe(50);
    expect(context.items.map((item) => item.sourceId)).toEqual([
      'c1p1',
      'c2p1',
      'c3p1',
    ]);
    expect(context.items.map((item) => item.id)).toEqual(['s1', 's2', 's3']);
    expect(context.includedCharacters).toBe(39);
    expect(context.currentChapterTruncated).toBe(true);
    expect(context.omittedEarlierMaterial).toBe(true);
    expect(context.chapters.map((item) => item.title)).toEqual([
      'Oldest',
      'Near',
      'Current',
    ]);
    expect(context.chapters.map((item) => item.included)).toEqual([
      true,
      true,
      true,
    ]);
    expect(context.chapters.map((item) => item.truncated)).toEqual([
      false,
      true,
      true,
    ]);
    expect(context.includedChapterIds).toEqual(['c1', 'c2', 'c3']);
    expect(context.omittedChapterIds).toEqual([]);

    // Every kept item is a complete paragraph, never a partial string.
    for (const item of context.items) {
      const original = chapters
        .flatMap((entry) => entry.paragraphs)
        .find((paragraph) => paragraph.id === item.sourceId);
      expect(item.text).toBe(original?.text);
    }

    const formatted = formatStudyContextForPrompt(context);
    const oldestIndex = formatted.indexOf('=== EARLIER CHAPTER: Oldest ===');
    const nearIndex = formatted.indexOf('=== EARLIER CHAPTER: Near ===');
    const currentIndex = formatted.indexOf('=== CURRENT CHAPTER: Current ===');
    expect(oldestIndex).toBeGreaterThan(-1);
    expect(nearIndex).toBeGreaterThan(oldestIndex);
    expect(currentIndex).toBeGreaterThan(nearIndex);
    expect(formatted).toContain('left out');
    expect(formatted).toContain('s1 = paragraph c1p1');
    expect(formatted).toContain('[s1] Oldest fact.');
    expect(formatted).toContain('[s2] Near fact one.');
    expect(formatted).toContain('[s3] Current idea.');
    expect(formatted).not.toContain('Near fact two.');

    const again = buildStudyContext({
      chapters,
      targetChapterId: 'c3',
      scope: 'upToChapter',
      charBudget: 50,
    });
    expect(again).toEqual(context);
  });

  it('includes a late target chapter alongside earlier chapters when budget allows', () => {
    const chapters = Array.from({ length: 20 }, (_, index) =>
      chapter(`c${index + 1}`, `Chapter ${index + 1}`, index, [
        para(
          `c${index + 1}`,
          `c${index + 1}p1`,
          `Chapter ${index + 1} opening idea.`,
        ),
        para(
          `c${index + 1}`,
          `c${index + 1}p2`,
          `Chapter ${index + 1} closing detail.`,
        ),
      ]),
    );
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c20',
      scope: 'upToChapter',
      charBudget: 600,
    });
    expect(context.includedChapterIds).toEqual(
      chapters.map((entry) => entry.id),
    );
    expect(context.omittedChapterIds).toEqual([]);
    expect(context.items[0].chapterId).toBe('c1');
    expect(context.items[context.items.length - 1].chapterId).toBe('c20');
    expect(context.includedCharacters).toBeLessThanOrEqual(600);
  });

  it('samples paragraphs evenly across a long chapter instead of only its start', () => {
    const paragraphs = Array.from({ length: 30 }, (_, index) =>
      para(
        'c3',
        `c3p${index + 1}`,
        `Current section ${index + 1} has a compact idea.`,
      ),
    );
    const chapters = [
      chapter('c1', 'Oldest', 0, [para('c1', 'c1p1', 'Oldest fact.')]),
      chapter('c2', 'Near', 1, [para('c2', 'c2p1', 'Near fact.')]),
      chapter('c3', 'Current', 2, paragraphs),
    ];
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c3',
      scope: 'upToChapter',
      charBudget: 500,
    });
    const currentItems = context.items.filter(
      (item) => item.chapterId === 'c3',
    );
    expect(currentItems.length).toBeGreaterThanOrEqual(3);
    const orderIndexes = currentItems.map((item) => item.orderIndex);
    expect(Math.min(...orderIndexes)).toBe(0);
    expect(Math.max(...orderIndexes)).toBeGreaterThanOrEqual(20);
    const sorted = [...orderIndexes].sort((a, b) => a - b);
    expect(orderIndexes).toEqual(sorted);
    expect(new Set(currentItems.map((item) => item.kind)).size).toBe(1);
    expect(currentItems.length).toBeLessThan(30);
    expect(context.currentChapterTruncated).toBe(true);
    expect(context.omittedEarlierMaterial).toBe(false);
  });

  it('uses the default cumulative budget when none is supplied', () => {
    const context = buildStudyContext({
      chapters: sampleChapters(),
      figures: [makeFigure()],
      targetChapterId: 'c2',
      scope: 'upToChapter',
    });
    expect(context.charBudget).toBe(STUDY_DEFAULT_CHAR_BUDGET);
    expect(context.includedChapterIds).toEqual(['c1', 'c2']);
    expect(context.omittedChapterIds).toEqual([]);
    expect(context.chapters.map((item) => item.id)).toEqual(['c1', 'c2']);
    expect(context.items[0].chapterId).toBe('c1');
    expect(context.items[context.items.length - 1].chapterId).toBe('c2');
    expect(context.items.some((item) => item.chapterId === 'c2')).toBe(true);
  });

  it('cuts only at paragraph boundaries even when the budget is very tight', () => {
    const context = buildStudyContext({
      chapters: budgetChapters(),
      targetChapterId: 'c3',
      scope: 'upToChapter',
      charBudget: 15,
    });
    expect(context.items.map((item) => item.sourceId)).toEqual(['c1p1']);
    expect(context.currentChapterTruncated).toBe(true);
    expect(context.omittedEarlierMaterial).toBe(true);
    expect(context.includedCharacters).toBe(12);
    expect(context.truncated).toBe(true);
    expect(context.items.every((item) => !item.text.endsWith('…'))).toBe(true);
  });

  it('rejects an unknown target chapter', () => {
    expect(() =>
      buildStudyContext({
        chapters: sampleChapters(),
        targetChapterId: 'missing',
        scope: 'chapter',
      }),
    ).toThrow('not available');
  });
});

describe('study generation and response validation', () => {
  const context = () =>
    buildStudyContext({
      chapters: sampleChapters(),
      figures: [makeFigure()],
      targetChapterId: 'c2',
      scope: 'chapter',
    });

  function sampleModelResponse(questions: unknown[]): string {
    return JSON.stringify({ questions });
  }

  const validMc = {
    type: 'multiple-choice',
    prompt: 'Which line is quoted?',
    options: ['A quoted line.', 'Current paragraph one.', 'const x = 1;'],
    correctOptionIndex: 0,
    explanation: 'The quoted paragraph says it directly.',
    sourceParagraphId: 'c2p3',
  };
  const validTf = {
    type: 'true-false',
    prompt: 'The chapter includes code.',
    correctAnswer: true,
    explanation: 'There is a code paragraph.',
    commonMistake: 'Skipping the code paragraph.',
    sourceParagraphId: 'c2p2',
  };
  const validSa = {
    type: 'short-answer',
    prompt: 'Describe what the figure shows.',
    referenceAnswer: 'A caption for the first paragraph.',
    keyPoints: ['Mentions the caption', 'Connects it to paragraph one'],
    explanation: 'The caption is attached to the first paragraph.',
    sourceParagraphId: 'f1',
  };

  it('validates a mixed set and assigns local ids and anchors', () => {
    const parsed = parseStudyQuestions(
      sampleModelResponse([
        validMc,
        validTf,
        validSa,
        { ...validMc, prompt: 'Second multiple choice?', correctOptionIndex: 1 },
        { ...validTf, prompt: 'Code is optional.', correctAnswer: false },
      ]),
      context(),
      { nextQuestionId: createIdGenerator('seed', 'q'), limit: 5 },
    );
    expect(parsed.droppedCount).toBe(0);
    expect(parsed.questions.map((question) => question.id)).toEqual([
      'q-seed-1',
      'q-seed-2',
      'q-seed-3',
      'q-seed-4',
      'q-seed-5',
    ]);
    expect(parsed.questions.map((question) => question.type)).toEqual([
      'multiple-choice',
      'true-false',
      'short-answer',
      'multiple-choice',
      'true-false',
    ]);
    expect(parsed.questions[0]).toMatchObject({
      options: validMc.options,
      correctOptionIndex: 0,
      explanation: validMc.explanation,
      sourceAnchor: {
        chapterId: 'c2',
        chapterTitle: 'Second Steps',
        paragraphId: 'c2p3',
        excerpt: 'A quoted line.',
        page: 4,
      },
    });
    expect(parsed.questions[1]).toMatchObject({
      correctAnswer: true,
      commonMistake: 'Skipping the code paragraph.',
    });
    expect(parsed.questions[2]).toMatchObject({
      referenceAnswer: validSa.referenceAnswer,
      keyPoints: validSa.keyPoints,
      sourceAnchor: {
        paragraphId: 'c2p1',
        excerpt: 'Figure 1: A caption',
        page: 3,
      },
    });
  });

  it('accepts a fenced JSON response', () => {
    const content = `\`\`\`json\n${sampleModelResponse([validMc, validTf])}\n\`\`\``;
    const parsed = parseStudyQuestions(content, context(), {
      nextQuestionId: createIdGenerator('fence', 'q'),
    });
    expect(parsed.questions).toHaveLength(2);
  });

  it('rejects malformed JSON and wrong top-level shapes', () => {
    expect(() =>
      parseStudyQuestions('not json at all', context(), {
        nextQuestionId: createIdGenerator('x', 'q'),
      }),
    ).toThrow(StudyGenerationError);
    try {
      parseStudyQuestions('not json at all', context(), {
        nextQuestionId: createIdGenerator('x', 'q'),
      });
    } catch (error) {
      expect((error as StudyGenerationError).code).toBe('malformed-json');
      expect((error as StudyGenerationError).retryable).toBe(true);
    }
    try {
      parseStudyQuestions(JSON.stringify({ items: [] }), context(), {
        nextQuestionId: createIdGenerator('x', 'q'),
      });
    } catch (error) {
      expect((error as StudyGenerationError).code).toBe('malformed-response');
    }
  });

  it('drops invalid items instead of guessing answers or sources', () => {
    const response = sampleModelResponse([
      validMc,
      validTf,
      { ...validMc, prompt: 'Out of range', correctOptionIndex: 9 },
      { ...validMc, prompt: 'Missing source', sourceParagraphId: 'nope' },
      { ...validMc, prompt: 'One option', options: ['Only'], correctOptionIndex: 0 },
      { ...validMc, prompt: 'Duplicate options', options: ['Same', 'same'], correctOptionIndex: 0 },
      { ...validTf, prompt: 'Not a boolean', correctAnswer: 'yes' },
      { ...validSa, prompt: 'Missing reference', referenceAnswer: '   ' },
      { ...validSa, prompt: 'Missing key points', keyPoints: [] },
      { ...validSa, prompt: 'No explanation', explanation: '' },
      { ...validMc, prompt: 'Coding exercise', type: 'coding' },
      { ...validSa, prompt: 'Second valid short answer', sourceParagraphId: 'c2p1' },
    ]);
    const parsed = parseStudyQuestions(response, context(), {
      nextQuestionId: createIdGenerator('drop', 'q'),
      limit: 10,
    });
    expect(parsed.questions).toHaveLength(3);
    expect(parsed.droppedCount).toBe(9);
    expect(parsed.questions.map((question) => question.prompt)).toEqual([
      'Which line is quoted?',
      'The chapter includes code.',
      'Second valid short answer',
    ]);
    expect(parsed.questions.map((question) => question.id)).toEqual([
      'q-drop-1',
      'q-drop-2',
      'q-drop-3',
    ]);
    expect(parsed.questions[2].sourceAnchor.paragraphId).toBe('c2p1');
    expect(
      parsed.questions.some(
        (question) =>
          question.type === 'multiple-choice' &&
          (question.prompt === 'Coding exercise' || question.prompt === 'Out of range'),
      ),
    ).toBe(false);
  });

  it('rejects responses with fewer than two valid questions', () => {
    const response = sampleModelResponse([
      validMc,
      { ...validTf, correctAnswer: 'maybe' },
      { ...validSa, sourceParagraphId: 'unknown' },
    ]);
    try {
      parseStudyQuestions(response, context(), {
        nextQuestionId: createIdGenerator('few', 'q'),
      });
      throw new Error('expected parseStudyQuestions to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(StudyGenerationError);
      expect((error as StudyGenerationError).code).toBe('insufficient-questions');
      expect((error as StudyGenerationError).retryable).toBe(true);
    }
  });

  it('respects the requested question limit', () => {
    const parsed = parseStudyQuestions(
      sampleModelResponse([validMc, validTf, validSa]),
      context(),
      { nextQuestionId: createIdGenerator('limit', 'q'), limit: 2 },
    );
    expect(parsed.questions).toHaveLength(2);
  });

  it('builds a grounded prompt for mixed non-coding questions', () => {
    const cumulative = buildStudyContext({
      chapters: budgetChapters(),
      targetChapterId: 'c3',
      scope: 'upToChapter',
      charBudget: 50,
    });
    const messages = buildStudyGenerationMessages(cumulative, 5);
    expect(messages[0].role).toBe('system');
    const prompt = messages[1].content;
    expect(prompt).toContain('Write 5 questions');
    expect(prompt).toContain('multiple-choice');
    expect(prompt).toContain('true-false');
    expect(prompt).toContain('short-answer');
    expect(prompt).toContain('Never write coding exercises');
    expect(prompt).toContain('long-answer');
    expect(prompt).toContain('roughly 40% multiple-choice, 25% true-false, 20% short-answer, and 15% long-answer');
    expect(prompt).toContain('sourceParagraphId must be one of the short ids');
    expect(prompt).toContain('citation legend');
    expect(prompt).toContain('Fit the chapter');
    expect(prompt).toContain('left out');
    expect(prompt).toContain('[s3] Current idea.');
    expect(prompt).toContain('s1 = paragraph c1p1');
    expect(prompt).toContain('Oldest');
    expect(prompt).toContain('Near');
    expect(prompt).not.toContain('sk-');
  });

  it('generates and stores metadata through the deterministic seam', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        model: string;
        messages: Array<{ content: string }>;
      };
      expect(body.model).toBe('test-model');
      expect(body.messages[1].content).toContain('Current paragraph one.');
      return completion(
        sampleModelResponse([validMc, validTf, validSa]),
        'served-model',
      );
    }) as unknown as typeof fetch;

    const assessment = await generateStudyAssessment({
      documentId: 'b1',
      contentHash: 'hash-b1',
      chapters: sampleChapters(),
      figures: [makeFigure()],
      targetChapterId: 'c2',
      scope: 'chapter',
      count: 3,
      settings: { providerBaseUrl: 'https://provider.test/v1/', model: 'test-model' },
      apiKey: 'sk-generation-secret',
      fetchImpl: fetchMock,
      includeCoding: false,
      now: 1234,
      idSeed: 'fixed',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(assessment).toMatchObject({
      id: 'study-fixed',
      documentId: 'b1',
      contentHash: 'hash-b1',
      scope: 'chapter',
      targetChapterId: 'c2',
      targetChapterTitle: 'Second Steps',
      generator: {
        providerBaseUrl: 'https://provider.test/v1',
        model: 'test-model',
      },
      generatorVersion: 'study-foundation-3',
      createdAt: 1234,
      contextSummary: {
        charBudget: null,
        includedChapterIds: ['c2'],
        omittedChapterIds: [],
        omittedEarlierMaterial: false,
        truncated: false,
      },
    });
    expect(assessment.questions.map((question) => question.id)).toEqual([
      'q-fixed-1',
      'q-fixed-2',
      'q-fixed-3',
    ]);
    expect(JSON.stringify(assessment)).not.toContain('sk-generation-secret');
  });

  it('does not call the network when the key or model is missing', async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch;
    await expect(
      generateStudyAssessment({
        documentId: 'b1',
        contentHash: 'hash-b1',
        chapters: sampleChapters(),
        targetChapterId: 'c2',
        scope: 'chapter',
        count: 5,
        settings: DEFAULT_STUDY_SETTINGS,
        apiKey: '',
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'missing-key' });
    await expect(
      generateStudyAssessment({
        documentId: 'b1',
        contentHash: 'hash-b1',
        chapters: sampleChapters(),
        targetChapterId: 'c2',
        scope: 'chapter',
        count: 5,
        settings: { providerBaseUrl: DEFAULT_STUDY_PROVIDER_BASE_URL, model: '' },
        apiKey: 'secret',
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'invalid-config' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('study grading and attempts', () => {
  const assessment = sampleAssessment();

  it('grades objective questions, keeps short answers for review, and records unanswered items', () => {
    const created = createStudyAttempt(assessment, { now: 100, id: 'attempt-fixed' });
    expect(created).toMatchObject({
      id: 'attempt-fixed',
      assessmentId: 'study-seed',
      documentId: 'b1',
      status: 'in-progress',
      objectiveTotal: 3,
      objectiveScore: 0,
      objectiveAnswered: 0,
      feedback: [],
      createdAt: 100,
      updatedAt: 100,
      submittedAt: null,
    });

    let attempt = updateStudyAttemptAnswer(
      created,
      { ...emptyStudyAnswerDraft('q-mc1'), selectedOptionIndex: 1 },
      110,
    );
    attempt = updateStudyAttemptAnswer(
      attempt,
      { ...emptyStudyAnswerDraft('q-tf1'), trueFalseAnswer: true },
      120,
    );
    attempt = updateStudyAttemptAnswer(
      attempt,
      { ...emptyStudyAnswerDraft('q-sa1'), shortAnswerText: '  It makes the point.  ' },
      130,
    );
    expect(attempt.updatedAt).toBe(130);
    expect(attempt.answers['q-sa1'].shortAnswerText).toBe('  It makes the point.  ');

    const submitted = submitStudyAttempt(assessment, attempt, 200);
    expect(submitted).toMatchObject({
      status: 'submitted',
      objectiveScore: 2,
      objectiveTotal: 3,
      objectiveAnswered: 2,
      submittedAt: 200,
      updatedAt: 200,
    });
    const grade = gradeStudyAttempt(assessment, submitted);
    expect(grade).toMatchObject({
      objectiveScore: 2,
      objectiveTotal: 3,
      objectiveAnswered: 2,
    });
    expect(grade.results.map((result) => result.status)).toEqual([
      'correct',
      'correct',
      'self-review',
      'unanswered',
    ]);
    expect(studyQuestionCorrectAnswerText(assessment.questions[0])).toBe('Second choice');
    expect(studyQuestionCorrectAnswerText(assessment.questions[1])).toBe('True');
    expect(
      studyUserAnswerText(assessment.questions[0], submitted.answers['q-mc1']),
    ).toBe('Second choice');
    expect(
      studyUserAnswerText(assessment.questions[1], submitted.answers['q-tf1']),
    ).toBe('True');
    expect(
      studyUserAnswerText(assessment.questions[2], submitted.answers['q-sa1']),
    ).toBe('It makes the point.');
    expect(studyUserAnswerText(assessment.questions[3], undefined)).toBe('No answer');
    expect(isQuestionAnswered(assessment.questions[2], undefined)).toBe(false);
  });

  it('marks wrong objective answers as incorrect', () => {
    const attempt = createStudyAttempt(assessment, { now: 1, id: 'attempt-wrong' });
    let next = updateStudyAttemptAnswer(
      attempt,
      { ...emptyStudyAnswerDraft('q-mc1'), selectedOptionIndex: 0 },
    );
    next = updateStudyAttemptAnswer(next, {
      ...emptyStudyAnswerDraft('q-tf1'),
      trueFalseAnswer: false,
    });
    next = updateStudyAttemptAnswer(next, {
      ...emptyStudyAnswerDraft('q-mc2'),
      selectedOptionIndex: 0,
    });
    const submitted = submitStudyAttempt(assessment, next, 5);
    expect(submitted.objectiveScore).toBe(1);
    expect(submitted.objectiveAnswered).toBe(3);
    expect(gradeStudyAttempt(assessment, submitted).results[0].status).toBe(
      'incorrect',
    );
    expect(gradeStudyAttempt(assessment, submitted).results[1].status).toBe(
      'incorrect',
    );
    expect(gradeStudyAttempt(assessment, submitted).results[2].status).toBe(
      'unanswered',
    );
    expect(gradeStudyAttempt(assessment, submitted).results[3].status).toBe(
      'correct',
    );
  });

  it('serializes attempts and resumes them after reload', async () => {
    await resetGooshDb();
    installLocalStorage();
    const secret = 'sk-storage-never';
    await saveStudyApiKey(secret);
    await putDocument(makeBook('b1'));
    await putAssessment(assessment);
    const created = createStudyAttempt(assessment, { now: 10, id: 'attempt-resume' });
    let attempt = updateStudyAttemptAnswer(
      created,
      { ...emptyStudyAnswerDraft('q-mc1'), selectedOptionIndex: 1 },
      11,
    );
    attempt = updateStudyAttemptAnswer(
      attempt,
      { ...emptyStudyAnswerDraft('q-sa1'), shortAnswerText: 'Draft in progress' },
      12,
    );
    await putAssessmentAttempt(attempt);

    // Simulate leaving and reloading the page from storage.
    const reloadedAssessment = await getAssessment(assessment.id);
    expect(reloadedAssessment).toEqual(assessment);
    expect(await listAssessments('b1')).toEqual([assessment]);
    expect(await listAssessments('other')).toEqual([]);
    const attempts = await listAttemptsForAssessment(assessment.id);
    expect(attempts).toHaveLength(1);
    expect(latestStudyAttempt(attempts)?.id).toBe('attempt-resume');
    expect(await listAssessmentAttempts('b1')).toHaveLength(1);
    const reloaded = await getAssessmentAttempt('attempt-resume');
    expect(reloaded?.status).toBe('in-progress');
    expect(reloaded?.answers['q-mc1'].selectedOptionIndex).toBe(1);
    expect(reloaded?.answers['q-sa1'].shortAnswerText).toBe('Draft in progress');

    // Resume, finish, and persist a second attempt after a retake.
    let resumed = updateStudyAttemptAnswer(
      reloaded as NonNullable<typeof reloaded>,
      { ...emptyStudyAnswerDraft('q-tf1'), trueFalseAnswer: true },
      20,
    );
    resumed = submitStudyAttempt(assessment, resumed, 30);
    await putAssessmentAttempt(resumed);
    const retake = createStudyAttempt(assessment, { now: 40, id: 'attempt-retake' });
    await putAssessmentAttempt(retake);
    const afterRetake = await listAttemptsForAssessment(assessment.id);
    expect(afterRetake.map((item) => item.id)).toEqual([
      'attempt-retake',
      'attempt-resume',
    ]);
    expect(latestStudyAttempt(afterRetake)?.id).toBe('attempt-retake');
    expect((await getAssessmentAttempt('attempt-resume'))?.status).toBe('submitted');
    expect((await getAssessmentAttempt('attempt-resume'))?.objectiveScore).toBe(2);

    // Feedback is stored with the attempt.
    const feedback = {
      questionId: 'q-sa1',
      requestedText: 'Draft in progress',
      verdict: 'partial' as const,
      feedback: 'Close, add the second key point.',
      criteriaMet: ['Names the main idea'],
      criteriaMissed: ['Uses the quote'],
      referenceAnswer: 'It emphasizes the main idea.',
      createdAt: 50,
    };
    const withFeedback = upsertShortAnswerFeedback(resumed, feedback);
    await putAssessmentAttempt(withFeedback);
    const reloadedWithFeedback = await getAssessmentAttempt('attempt-resume');
    expect(reloadedWithFeedback).toBeDefined();
    if (!reloadedWithFeedback) throw new Error('attempt should exist');
    expect(feedbackForQuestion(reloadedWithFeedback, 'q-sa1')).toEqual(feedback);

    // Nothing in the database contains the study key.
    const db = await openGooshDb();
    const rows = [
      ...(await db.getAll('assessments')),
      ...(await db.getAll('assessmentAttempts')),
    ];
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(JSON.stringify(await getSetting('appSettings', null))).not.toContain(
      secret,
    );
    expect(DB_VERSION).toBeGreaterThanOrEqual(3);
  });

  it('removes related assessments and attempts with book deletion and data wipe', async () => {
    await resetGooshDb();
    await putDocument(makeBook('b1'));
    await putDocument(makeBook('b2'));
    await putAssessment(assessment);
    await putAssessmentAttempt(
      createStudyAttempt(assessment, { now: 1, id: 'attempt-b1' }),
    );
    const other = { ...assessment, id: 'study-other', documentId: 'b2' };
    await putAssessment(other);
    await putAssessmentAttempt(
      createStudyAttempt(other, { now: 2, id: 'attempt-b2' }),
    );

    const snapshot = await deleteDocumentCascade('b1');
    expect(snapshot).not.toBeNull();
    expect(snapshot?.assessments.map((item) => item.id)).toEqual([assessment.id]);
    expect(snapshot?.assessmentAttempts.map((item) => item.id)).toEqual([
      'attempt-b1',
    ]);
    expect(await getDocument('b1')).toBeUndefined();
    expect(await getAssessment(assessment.id)).toBeUndefined();
    expect(await getAssessmentAttempt('attempt-b1')).toBeUndefined();
    expect(await getAssessment('study-other')).toEqual(other);
    expect(await getAssessmentAttempt('attempt-b2')).toBeDefined();

    await restoreDocumentSnapshot(snapshot as NonNullable<typeof snapshot>);
    expect(await getDocument('b1')).toBeDefined();
    expect(await getAssessment(assessment.id)).toEqual(assessment);
    expect(await getAssessmentAttempt('attempt-b1')).toBeDefined();

    await removeAllLocalData();
    expect(await listAssessments()).toEqual([]);
    expect(await listAssessmentAttempts('b1')).toEqual([]);
    expect(await listAssessmentAttempts('b2')).toEqual([]);
  });
});

describe('short-answer feedback', () => {
  const question = sampleAssessment().questions.find(
    (item): item is StudyShortAnswerQuestion => item.type === 'short-answer',
  ) as StudyShortAnswerQuestion;

  it('builds the request with the response, rubric, and reference answer', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return completion(
        JSON.stringify({
          verdict: 'partial',
          feedback: 'You named the main idea; add how the quote supports it.',
          criteriaMet: ['Names the main idea'],
          criteriaMissed: ['Uses the quote'],
        }),
      );
    }) as unknown as typeof fetch;

    const feedback = await requestShortAnswerFeedback({
      question,
      userResponse: 'It is about the main idea.',
      settings: { providerBaseUrl: 'https://provider.test/v1/', model: 'feedback-model' },
      apiKey: 'sk-feedback-secret',
      fetchImpl: fetchMock,
      now: 777,
    });

    expect(capturedUrl).toBe('https://provider.test/v1/chat/completions');
    expect(headerValue(capturedInit, 'Authorization')).toBe('Bearer sk-feedback-secret');
    const body = JSON.parse(String(capturedInit?.body)) as {
      model: string;
      messages: Array<{ content: string }>;
      max_tokens?: number;
    };
    expect(body.model).toBe('feedback-model');
    const prompt = body.messages[1].content;
    expect(prompt).toContain(question.prompt);
    expect(prompt).toContain(question.referenceAnswer);
    expect(prompt).toContain('Names the main idea');
    expect(prompt).toContain('Uses the quote');
    expect(prompt).toContain('It is about the main idea.');
    expect(prompt).not.toContain('sk-feedback-secret');
    expect(feedback).toEqual({
      questionId: question.id,
      requestedText: 'It is about the main idea.',
      verdict: 'partial',
      feedback: 'You named the main idea; add how the quote supports it.',
      criteriaMet: ['Names the main idea'],
      criteriaMissed: ['Uses the quote'],
      referenceAnswer: question.referenceAnswer,
      createdAt: 777,
    });
  });

  it('blocks feedback without a key and rejects unreadable feedback', async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch;
    await expect(
      requestShortAnswerFeedback({
        question,
        userResponse: 'An answer',
        settings: DEFAULT_STUDY_SETTINGS,
        apiKey: '',
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'missing-key' });
    expect(fetchMock).not.toHaveBeenCalled();

    const badFetch = vi.fn(async () => completion('not json')) as unknown as typeof fetch;
    await expect(
      requestShortAnswerFeedback({
        question,
        userResponse: 'An answer',
        settings: { providerBaseUrl: 'https://provider.test/v1', model: 'm' },
        apiKey: 'secret',
        fetchImpl: badFetch,
      }),
    ).rejects.toMatchObject({ code: 'malformed-feedback', retryable: true });

    const emptyFetch = vi.fn(async () =>
      completion(JSON.stringify({ verdict: 'strong', feedback: '  ' })),
    ) as unknown as typeof fetch;
    await expect(
      requestShortAnswerFeedback({
        question,
        userResponse: 'An answer',
        settings: { providerBaseUrl: 'https://provider.test/v1', model: 'm' },
        apiKey: 'secret',
        fetchImpl: emptyFetch,
      }),
    ).rejects.toMatchObject({ code: 'malformed-feedback' });

    expect(parseShortAnswerFeedback(
      '```json\n{"verdict":"STRONG","feedback":"Well done.","criteriaMet":["A"],"criteriaMissed":[]}\n```',
    )).toEqual({
      verdict: 'strong',
      feedback: 'Well done.',
      criteriaMet: ['A'],
      criteriaMissed: [],
    });
  });

  it('stores feedback on the submitted attempt and replaces an earlier response', () => {
    const attempt = submitStudyAttempt(
      sampleAssessment(),
      updateStudyAttemptAnswer(
        createStudyAttempt(sampleAssessment(), { now: 1, id: 'attempt-fb' }),
        { ...emptyStudyAnswerDraft('q-sa1'), shortAnswerText: 'My answer' },
        2,
      ),
      3,
    );
    const first = {
      questionId: 'q-sa1',
      requestedText: 'My answer',
      verdict: 'weak' as const,
      feedback: 'Add more detail.',
      criteriaMet: [],
      criteriaMissed: ['Names the main idea'],
      referenceAnswer: question.referenceAnswer,
      createdAt: 4,
    };
    const second = { ...first, verdict: 'strong' as const, feedback: 'Clear and complete.', createdAt: 5 };
    const once = upsertShortAnswerFeedback(attempt, first);
    const twice = upsertShortAnswerFeedback(once, second);
    expect(twice.feedback).toEqual([second]);
    expect(feedbackForQuestion(twice, 'q-sa1')).toEqual(second);
    expect(feedbackForQuestion(twice, 'missing')).toBeNull();
    expect(once.status).toBe('submitted');
  });
});

beforeEach(async () => {
  await resetGooshDb();
});
