import 'fake-indexeddb/auto';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STUDY_PROVIDER_BASE_URL,
  type Paragraph,
  type StoredChapter,
  type StudyAssessment,
  type StudyCodingQuestion,
  type StudyCodingResult,
  type StudyQuestion,
  type StudySettings,
} from '../types';
import {
  buildStudyContext,
  type StudyContext,
} from '../lib/study/context';
import { chunkStudyContext } from '../lib/study/chunks';
import {
  buildCodingRepairMessages,
  buildStudyGenerationMessages,
  generateStudyAssessment,
  parseSingleStudyQuestion,
  parseStudyQuestions,
  StudyGenerationError,
  STUDY_GENERATOR_VERSION,
} from '../lib/study/generation';
import {
  BROWSER_STUDY_CODING_LANGUAGES,
  allowedCodingLanguagesForScope,
  analyzeStudyContextCode,
  buildDesktopRuntimeCapabilities,
  codingTargetForCount,
  detectCodingLanguages,
  getStudyRuntimeCapabilities,
  STUDY_CODING_LANGUAGE_META,
} from '../lib/study/coding/languages';
import {
  buildCodeRunPayload,
  codingResultFromOutcome,
  compareProgramOutput,
  defaultNotebookCells,
  errorMessage,
  normalizeProgramOutput,
  sqlRequiresOrdering,
  sqlResultsMatch,
  truncateOutput,
  type StudyCodeNotebookSession,
  type StudyCodeRunOutcome,
  type StudyCodeRunRequest,
  type StudyCodeRunner,
} from '../lib/study/coding/protocol';
import {
  createJsSandbox,
  relaxBlockScopedDeclarations,
  transpileTypeScript,
} from '../lib/study/coding/jsSandbox';
import {
  buildPythonSessionProgram,
  buildPythonTestProgram,
  parsePythonProgramOutput,
} from '../lib/study/coding/pythonHarness';
import {
  createSqlSessionDatabase,
  inspectSqlDatabase,
  loadSqlEngine,
  previewSqlDatabase,
  quoteSqlIdentifier,
  runSqlReference,
  runSqlScript,
  runSqlTestCase,
  validateReferenceSql,
} from '../lib/study/coding/sqlSandbox';
import {
  createStudyCodeRunner,
  inspectSqlExercise,
  runWorkerSuite,
  type WorkerLike,
  type WorkerMessage,
} from '../lib/study/coding/runner';
import {
  addNotebookCell,
  executeNotebookCells,
  moveNotebookCell,
  removeNotebookCell,
  updateNotebookCell,
} from '../lib/study/coding/notebook';
import {
  buildCodingReviewMessages,
  codingReviewForQuestion,
  parseCodingReview,
  requestCodingReview,
  upsertCodingReview,
} from '../lib/study/coding/review';
import {
  clearCodingOutcome,
  codingCodeForQuestion,
  codingPreviewForQuestion,
  codingResultForQuestion,
  createStudyAttempt,
  emptyStudyAnswerDraft,
  gradeStudyAttempt,
  studyUserAnswerText,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
  withCodingPreview,
  withCodingResults,
} from '../lib/study/grading';
import {
  getAssessment,
  getAssessmentAttempt,
  listAttemptsForAssessment,
  openGooshDb,
  putAssessment,
  putAssessmentAttempt,
  resetGooshDb,
} from '../lib/storage';

const require = createRequire(import.meta.url);

function para(
  chapterId: string,
  id: string,
  text: string,
  kind: Paragraph['kind'] = 'body',
  sourcePage = 1,
): Paragraph {
  return {
    id,
    documentId: 'b-coding',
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
    documentId: 'b-coding',
    title,
    orderIndex,
    startPage: orderIndex + 1,
    paragraphs: paragraphs.map((item, index) => ({ ...item, orderIndex: index })),
  };
}

const PYTHON_CODE = `def add(a, b):
    return a + b

print(add(2, 3))
`;

function codeChapters(): StoredChapter[] {
  return [
    chapter('c1', 'Functions in Python', 0, [
      para('c1', 'c1p1', 'Functions group reused work under one name.', 'body', 1),
      para('c1', 'c1p2', PYTHON_CODE, 'code', 1),
      para(
        'c1',
        'c1p3',
        'Call `add(2, 3)` and the function returns the sum of its arguments.',
        'body',
        2,
      ),
    ]),
  ];
}

function proseChapters(): StoredChapter[] {
  return [
    chapter('c1', 'A Narrative Chapter', 0, [
      para(
        'c1',
        'c1p1',
        'The river carried the small boat past the old mill before sunrise.',
        'body',
        1,
      ),
      para(
        'c1',
        'c1p2',
        'Everyone on the bank watched the lanterns fade into the morning mist.',
        'body',
        2,
      ),
    ]),
  ];
}

const GO_CODE = `package main

import "fmt"

func main() {
    fmt.Println("go")
}
`;

function codeContext(): StudyContext {
  return buildStudyContext({
    chapters: codeChapters(),
    targetChapterId: 'c1',
    scope: 'chapter',
  });
}

function proseContext(): StudyContext {
  return buildStudyContext({
    chapters: proseChapters(),
    targetChapterId: 'c1',
    scope: 'chapter',
  });
}

const validCodingRecord = {
  type: 'coding',
  language: 'python',
  title: 'Add two numbers',
  prompt: 'Read two integers and print their sum.',
  starterCode: 'a, b = 0, 0\nprint(a + b)',
  referenceSolution: 'a, b = map(int, input().split())\nprint(a + b)',
  tests: [
    { name: 'Small numbers', input: '2 3\n', expectedOutput: '5\n', hidden: false },
    { name: 'Negative values', input: '-1 1\n', expectedOutput: '0\n', hidden: true },
  ],
  explanation: 'Read both numbers from input and print their sum.',
  commonMistake: 'Forgetting to convert input text to integers.',
  sourceParagraphId: 'c1p2',
};

const validMcRecord = {
  type: 'multiple-choice',
  prompt: 'What does the function add do?',
  options: ['Adds two values', 'Prints a string', 'Reads a file'],
  correctOptionIndex: 0,
  explanation: 'The code returns a + b.',
  sourceParagraphId: 'c1p2',
};

const validTfRecord = {
  type: 'true-false',
  prompt: 'The function add returns the sum of its arguments.',
  correctAnswer: true,
  explanation: 'It computes a + b and returns the result.',
  sourceParagraphId: 'c1p1',
};

const validFillRecord = {
  type: 'short-answer',
  prompt: 'Explain how a function groups reused work.',
  referenceAnswer: 'It gives a reusable name to a block of work.',
  keyPoints: ['Names a reusable block', 'Can be called with arguments'],
  explanation: 'Functions bundle steps under one name.',
  sourceParagraphId: 'c1p1',
};

function completion(content: string, model = 'served-model'): Response {
  return new Response(
    JSON.stringify({ model, choices: [{ message: { content } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function requestCapture(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

function generationPrompt(init?: RequestInit): string {
  const body = JSON.parse(String(init?.body)) as {
    messages?: Array<{ content?: string }>;
  };
  return body.messages?.[1]?.content ?? '';
}

function plainSettings(): StudySettings {
  return {
    providerBaseUrl: 'https://provider.test/v1',
    model: 'coding-model',
  };
}

function outcomeFor(
  request: StudyCodeRunRequest,
  passed: boolean,
): StudyCodeRunOutcome {
  return {
    language: request.language,
    passed,
    ...(passed ? {} : { error: 'One or more tests failed.' }),
    results: request.tests.map((test) => ({
      testId: test.id,
      name: test.name,
      hidden: test.hidden,
      passed,
      stdout: passed ? test.expectedOutput ?? '' : 'wrong output\n',
      stderr: '',
      input: test.input ?? '',
      expectedOutput: test.expectedOutput ?? '',
      ...(passed ? {} : { error: 'Expected output did not match.' }),
      durationMs: 2,
    })),
  };
}

type TestMainMessage =
  | {
      type: 'prepare';
      id: number;
      language: string;
      session: boolean;
      sqlSchema?: string;
    }
  | {
      type: 'run-test';
      id: number;
      language: string;
      code: string;
      test: {
        id: string;
        name: string;
        hidden: boolean;
        input: string;
        expectedOutput: string;
      };
      sql: unknown;
    }
  | { type: 'session-run'; id: number; language: string; code: string };

type FakeWorkerHandler = (worker: FakeWorker, message: TestMainMessage) => void;

class FakeWorker implements WorkerLike {
  listeners = new Set<(event: { data: WorkerMessage }) => void>();
  messages: TestMainMessage[] = [];
  terminated = false;

  constructor(private handler: FakeWorkerHandler) {}

  postMessage(message: unknown) {
    const data = message as TestMainMessage;
    this.messages.push(data);
    queueMicrotask(() => this.handler(this, data));
  }

  terminate() {
    this.terminated = true;
  }

  addEventListener(
    _type: 'message',
    listener: (event: { data: WorkerMessage }) => void,
  ) {
    this.listeners.add(listener);
  }

  removeEventListener(
    _type: 'message',
    listener: (event: { data: WorkerMessage }) => void,
  ) {
    this.listeners.delete(listener);
  }

  emit(data: WorkerMessage) {
    for (const listener of [...this.listeners]) listener({ data });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(async () => {
  await resetGooshDb();
});

describe('coding prompt planning and parsing', () => {
  it('detects code-bearing material, prose, and preferred languages', () => {
    const code = analyzeStudyContextCode(codeContext());
    expect(code.hasCode).toBe(true);
    expect(code.detectedLanguages).toContain('python');
    expect(analyzeStudyContextCode(proseContext()).hasCode).toBe(false);
    expect(detectCodingLanguages(GO_CODE)).toContain('go');
    expect(
      allowedCodingLanguagesForScope(BROWSER_STUDY_CODING_LANGUAGES, code),
    ).toEqual(['python']);
  });

  it('asks for no coding when material has no code or the toggle is off', () => {
    const proseMessages = buildStudyGenerationMessages(proseContext(), 5, {
      includeCoding: true,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
    });
    const prosePrompt = proseMessages[1].content;
    expect(prosePrompt).toContain('Never write coding exercises');
    expect(prosePrompt).not.toContain('"type": "coding"');
    expect(prosePrompt).toContain('roughly 40% multiple-choice');

    const disabled = buildStudyGenerationMessages(codeContext(), 5, {
      includeCoding: false,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
    });
    expect(disabled[1].content).not.toContain('"type": "coding"');
    expect(disabled[1].content).toContain('Never write coding exercises');
  });

  it('requests coding exercises with runtime languages and size limits', () => {
    const messages = buildStudyGenerationMessages(codeContext(), 5, {
      includeCoding: true,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
    });
    const prompt = messages[1].content;
    expect(prompt).toContain('"type": "coding"');
    expect(prompt).toContain('Include 3 coding exercises and 2 objective questions');
    expect(prompt).toContain('Hands-on coding is the priority');
    expect(prompt).toContain('Allowed coding languages for this reader');
    expect(prompt).toContain("Allowed coding languages for this reader's runtime: python.");
    expect(prompt).toContain('Prefer python');
    expect(prompt).toContain('"hidden": true');
    expect(prompt).toContain('schemaSql');
    expect(prompt).toContain('standard input');
    expect(prompt).toContain('sourceParagraphId must be one of the short ids');

    const larger = buildStudyGenerationMessages(codeContext(), 8, {
      includeCoding: true,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
    });
    expect(larger[1].content).toContain('Include 4 coding exercises and 4 objective questions');

    const largest = buildStudyGenerationMessages(codeContext(), 10, {
      includeCoding: true,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
    });
    expect(largest[1].content).toContain('Include 5 coding exercises and 5 objective questions');
  });

  it('keeps coding targets at least half the requested questions', () => {
    expect([2, 3, 5, 8, 10].map(codingTargetForCount)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it('restricts allowed languages to the code and ignores incidental prose mentions', () => {
    const tsCode = `interface User {
  id: number;
  name: string;
}

function greet(user: User): string {
  return 'Hello ' + user.name;
}

console.log(greet({ id: 1, name: 'Ada' }));
`;
    const chapters = [
      chapter('c1', 'Typed Functions', 0, [
        para(
          'c1',
          'c1p1',
          'TypeScript adds static types to JavaScript. Python programmers often reach for print() and def, but this chapter uses interfaces and type annotations.',
          'body',
        ),
        para('c1', 'c1p2', tsCode, 'code'),
      ]),
    ];
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const analysis = analyzeStudyContextCode(context);
    expect(analysis.hasCode).toBe(true);
    expect(analysis.detectedLanguages[0]).toBe('typescript');
    expect(analysis.detectedLanguages).not.toContain('python');
    const allowed = allowedCodingLanguagesForScope(
      BROWSER_STUDY_CODING_LANGUAGES,
      analysis,
    );
    expect(allowed[0]).toBe('typescript');
    expect(allowed).not.toContain('python');

    const prompt = buildStudyGenerationMessages(context, 5, {
      includeCoding: true,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
    })[1].content;
    expect(prompt).toContain(
      "Allowed coding languages for this reader's runtime: typescript",
    );
    expect(prompt).not.toContain(
      "Allowed coding languages for this reader's runtime: python",
    );
    expect(prompt).toContain('Prefer typescript');

    const parsed = parseStudyQuestions(
      JSON.stringify({
        questions: [
          {
            ...validCodingRecord,
            language: 'python',
            prompt: 'Disallowed Python exercise.',
            sourceParagraphId: 'c1p2',
          },
          {
            ...validCodingRecord,
            language: 'javascript',
            prompt: 'JavaScript exercise promoted to TypeScript.',
            sourceParagraphId: 'c1p2',
          },
          {
            ...validCodingRecord,
            language: 'typescript',
            prompt: 'TypeScript exercise for the chapter.',
            sourceParagraphId: 'c1p2',
          },
        ],
      }),
      context,
      {
        nextQuestionId: (() => {
          let index = 0;
          return () => `q-${++index}`;
        })(),
        allowedCodingLanguages: allowed,
        maxCoding: 3,
      },
    );
    expect(parsed.questions.map((question) => question.type)).toEqual([
      'coding',
      'coding',
    ]);
    expect(
      parsed.questions.every(
        (question) =>
          question.type === 'coding' && question.language === 'typescript',
      ),
    ).toBe(true);
    expect(parsed.dropped).toEqual([
      {
        index: 0,
        reason: 'invalid-question',
        type: 'coding',
        sourceParagraphId: 'c1p2',
      },
    ]);

    const proseOnly = buildStudyContext({
      chapters: [
        chapter('c1', 'A Prose Mention', 0, [
          para(
            'c1',
            'c1p1',
            'In Python, print() writes to standard output and def defines a function. This chapter compares several languages in prose.',
            'body',
          ),
        ]),
      ],
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const proseAnalysis = analyzeStudyContextCode(proseOnly);
    expect(proseAnalysis.hasCode).toBe(false);
    expect(
      allowedCodingLanguagesForScope(
        BROWSER_STUDY_CODING_LANGUAGES,
        proseAnalysis,
      ),
    ).toEqual([]);
  });

  it('skips coding when the material language is unavailable in this runtime', () => {
    const chapters = [
      chapter('c1', 'Go Basics', 0, [para('c1', 'c1p1', GO_CODE, 'code', 1)]),
    ];
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const analysis = analyzeStudyContextCode(context);
    expect(analysis.hasCode).toBe(true);
    expect(analysis.detectedLanguages).toContain('go');
    expect(
      allowedCodingLanguagesForScope(BROWSER_STUDY_CODING_LANGUAGES, analysis),
    ).toEqual([]);
    const prompt = buildStudyGenerationMessages(context, 5, {
      includeCoding: true,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
    })[1].content;
    expect(prompt).not.toContain('"type": "coding"');
    expect(prompt).toContain('Never write coding exercises');
  });

  it('validates coding shapes, accepts resilient test/starter shapes, and checks languages and SQL details', () => {
    const context = codeContext();
    const parsed = parseStudyQuestions(
      JSON.stringify({
        questions: [
          validCodingRecord,
          { ...validCodingRecord, prompt: 'No hidden test', tests: [validCodingRecord.tests[0]] },
          { ...validCodingRecord, prompt: 'No public test', tests: [validCodingRecord.tests[1]] },
          { ...validCodingRecord, prompt: 'Unknown language', language: 'cobol' },
          { ...validCodingRecord, prompt: 'Disallowed language', language: 'go' },
          { ...validCodingRecord, prompt: 'Missing starter', starterCode: undefined },
          { ...validCodingRecord, prompt: 'Aliased language and tests', language: 'py', tests: undefined, testCases: [{ name: 'Sample', stdin: '1 2\n', expected: '3\n' }] },
          {
            type: 'coding',
            language: 'sql',
            title: 'Count rows',
            prompt: 'Return the number of rows.',
            starterCode: '-- query',
            schemaSql: 'CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1), (2);',
            referenceSolution: 'SELECT COUNT(*) AS total FROM t;',
            tests: [{ name: 'Sample', hidden: false }],
            explanation: 'COUNT(*) counts every row.',
            sourceParagraphId: 'c1p2',
          },
          { ...validCodingRecord, prompt: 'Missing schema', language: 'sql' },
        ],
      }),
      context,
      {
        nextQuestionId: (() => {
          let index = 0;
          return () => `q-${++index}`;
        })(),
        allowedCodingLanguages: ['javascript', 'typescript', 'python', 'sql'],
        maxCoding: 5,
      },
    );
    expect(parsed.questions).toHaveLength(5);
    expect(parsed.droppedCount).toBe(4);
    expect(parsed.questions[0]).toMatchObject({
      id: 'q-1',
      type: 'coding',
      language: 'python',
      title: 'Add two numbers',
      starterCode: validCodingRecord.starterCode,
      referenceSolution: validCodingRecord.referenceSolution,
      explanation: validCodingRecord.explanation,
      commonMistake: validCodingRecord.commonMistake,
      sourceAnchor: { paragraphId: 'c1p2', chapterId: 'c1' },
    });
    const coding = parsed.questions[0] as StudyCodingQuestion;
    expect(coding.tests.map((test) => test.hidden)).toEqual([false, true]);
    expect(coding.tests.map((test) => test.id)).toEqual(['q-1-t1', 'q-1-t2']);
    const publicOnly = parsed.questions[1] as StudyCodingQuestion;
    expect(publicOnly.prompt).toBe('No hidden test');
    expect(publicOnly.tests.map((test) => test.hidden)).toEqual([false]);
    const missingStarter = parsed.questions[2] as StudyCodingQuestion;
    expect(missingStarter.prompt).toBe('Missing starter');
    expect(missingStarter.starterCode).toBe('');
    const aliased = parsed.questions[3] as StudyCodingQuestion;
    expect(aliased.language).toBe('python');
    expect(aliased.tests[0]).toMatchObject({
      name: 'Sample',
      hidden: false,
      input: '1 2\n',
      expectedOutput: '3\n',
    });
    const sql = parsed.questions[4] as StudyCodingQuestion;
    expect(sql.sql).toEqual({
      schemaSql: 'CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1), (2);',
      referenceQuery: 'SELECT COUNT(*) AS total FROM t;',
    });
    expect(sql.tests).toEqual([{ id: 'q-5-t1', name: 'Sample', hidden: false }]);
    expect(sql.referenceSolution).toBe('SELECT COUNT(*) AS total FROM t;');
  });

  it('drops coding questions after maxCoding and parses a single repair question', () => {
    const context = codeContext();
    const parsed = parseStudyQuestions(
      JSON.stringify({
        questions: [
          validCodingRecord,
          { ...validCodingRecord, prompt: 'Second coding exercise' },
          validMcRecord,
          validTfRecord,
        ],
      }),
      context,
      {
        nextQuestionId: (() => {
          let index = 0;
          return () => `q-${++index}`;
        })(),
        allowedCodingLanguages: ['python'],
        maxCoding: 1,
      },
    );
    expect(parsed.questions.map((question) => question.type)).toEqual([
      'coding',
      'multiple-choice',
      'true-false',
    ]);
    expect(parsed.droppedCount).toBe(1);

    const repaired = parseSingleStudyQuestion(
      { ...validCodingRecord, referenceSolution: 'print(5)' },
      context,
      { nextQuestionId: () => 'q-repaired', allowedCodingLanguages: ['python'] },
    );
    expect(repaired).toMatchObject({
      id: 'q-repaired',
      type: 'coding',
      referenceSolution: 'print(5)',
    });
    expect(
      parseSingleStudyQuestion(validMcRecord, context, {
        nextQuestionId: () => 'q-objective',
      }),
    ).toMatchObject({ id: 'q-objective', type: 'multiple-choice' });
  });
});

describe('coding generation validation, repair, and fill', () => {
  function generationInput(
    fetchImpl: typeof fetch,
    codeRunner: StudyCodeRunner,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      documentId: 'b-coding',
      contentHash: 'hash-b-coding',
      chapters: codeChapters(),
      targetChapterId: 'c1',
      scope: 'chapter' as const,
      count: 3,
      settings: plainSettings(),
      apiKey: 'sk-generation-secret',
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
      fetchImpl,
      codeRunner,
      idSeed: 'coding-seed',
      now: 500,
      ...overrides,
    };
  }

  function fakeRunner(passWhen: (code: string) => boolean) {
    const run = vi.fn(async (request: StudyCodeRunRequest) =>
      outcomeFor(request, passWhen(request.code)),
    );
    const runner: StudyCodeRunner = {
      run,
      createSession: () => {
        throw new Error('not used');
      },
      dispose: () => undefined,
    };
    return { runner, run };
  }

  it('validates the reference and repairs once with the model', async () => {
    const { runner, run } = fakeRunner((code) => code.includes('FIXED'));
    const fixedSecond = {
      ...validCodingRecord,
      title: 'Multiply two numbers',
      prompt: 'Multiply two input integers and print the product.',
      referenceSolution:
        'a, b = map(int, input().split())\nprint(a * b) # FIXED',
    };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = generationPrompt(init);
      expect(prompt).not.toContain('sk-generation-secret');
      if (prompt.includes('failed its local reference-solution check')) {
        return completion(
          JSON.stringify({
            question: {
              ...validCodingRecord,
              referenceSolution:
                'a, b = map(int, input().split())\nprint(a + b) # FIXED',
            },
          }),
        );
      }
      if (prompt.includes('Use only the coding question type')) {
        return completion(
          JSON.stringify({ questions: [validCodingRecord, fixedSecond] }),
        );
      }
      return completion(
        JSON.stringify({ questions: [validMcRecord, validTfRecord] }),
      );
    });

    const assessment = await generateStudyAssessment(
      generationInput(fetchMock as unknown as typeof fetch, runner),
    );
    expect(assessment.generatorVersion).toBe(STUDY_GENERATOR_VERSION);
    expect(STUDY_GENERATOR_VERSION).not.toBe('study-foundation-1');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(run).toHaveBeenCalledTimes(3);
    const coding = assessment.questions.find(
      (question): question is StudyCodingQuestion => question.type === 'coding',
    );
    expect(coding).toBeDefined();
    expect(coding?.referenceSolution).toContain('FIXED');
    expect(assessment.questions).toHaveLength(3);
    expect(assessment.questions[0].type).toBe('coding');
    const prompts = fetchMock.mock.calls.map((call) =>
      generationPrompt(call[1] as RequestInit | undefined),
    );
    const repairPrompt =
      prompts.find((prompt) => prompt.includes('failed its local reference-solution check')) ??
      '';
    expect(repairPrompt).toContain('Expected output did not match');
    expect(repairPrompt).not.toContain('sk-generation-secret');
    expect(prompts.some((prompt) => prompt.includes('Use only the coding question type'))).toBe(true);
    expect(prompts.some((prompt) => prompt.includes('Never write coding exercises'))).toBe(true);
  });

  it('falls back to objective questions when coding stays unrecoverable', async () => {
    const { runner, run } = fakeRunner(() => false);
    const fixedButBroken = {
      ...validCodingRecord,
      referenceSolution: 'a, b = map(int, input().split())\nprint(a + b) # still broken',
    };
    let objectiveCalls = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = generationPrompt(init);
      expect(prompt).not.toContain('sk-generation-secret');
      if (prompt.includes('failed its local reference-solution check')) {
        expect(prompt).toContain('Local validation failure');
        return completion(JSON.stringify({ question: fixedButBroken }));
      }
      if (prompt.includes('Use only the coding question type')) {
        return completion(JSON.stringify({ questions: [validCodingRecord] }));
      }
      objectiveCalls += 1;
      if (objectiveCalls === 1) {
        return completion(
          JSON.stringify({ questions: [validMcRecord, validTfRecord] }),
        );
      }
      return completion(
        JSON.stringify({
          questions: [
            {
              ...validTfRecord,
              prompt: 'Fallback objective statement about functions.',
            },
          ],
        }),
      );
    });

    const assessment = await generateStudyAssessment(
      generationInput(fetchMock as unknown as typeof fetch, runner, {
        count: 2,
      }),
    );
    expect(assessment.questions).toHaveLength(2);
    expect(
      assessment.questions.every((question) => question.type !== 'coding'),
    ).toBe(true);
    // One generation call, two repair attempts, plus objective fill.
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('accepts an objective replacement from repair while keeping a valid coding exercise', async () => {
    const brokenCoding = {
      ...validCodingRecord,
      title: 'Broken second exercise',
      prompt: 'Second exercise with a broken reference.',
    };
    const replacement = { ...validFillRecord, prompt: 'Replacement objective question' };
    const { runner, run } = fakeRunner((code) => !code.includes('BROKEN'));
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = generationPrompt(init);
      const ids = [...prompt.matchAll(/^\[(s\d+)\] /gm)].map((match) => match[1]);
      if (prompt.includes('failed its local reference-solution check')) {
        return completion(JSON.stringify({ question: replacement }));
      }
      if (prompt.includes('Use only the coding question type')) {
        return completion(
          JSON.stringify({
            questions: [
              validCodingRecord,
              {
                ...brokenCoding,
                referenceSolution:
                  'a, b = map(int, input().split())\nprint(a + b) # BROKEN',
              },
              {
                ...validCodingRecord,
                title: 'Third exercise',
                prompt: 'Third exercise with a valid reference.',
              },
              {
                ...validCodingRecord,
                title: 'Fourth exercise',
                prompt: 'Fourth exercise with a valid reference.',
              },
            ],
          }),
        );
      }
      return completion(
        JSON.stringify({
          questions: [
            validMcRecord,
            validTfRecord,
            validFillRecord,
            { ...validMcRecord, prompt: 'Objective question four' },
            { ...validTfRecord, prompt: 'Objective question five' },
            { ...validFillRecord, prompt: 'Objective question six' },
          ].map((record) => ({
            ...record,
            sourceParagraphId: ids[0] ?? 's1',
          })),
        }),
      );
    });
    const assessment = await generateStudyAssessment(
      generationInput(fetchMock as unknown as typeof fetch, runner, { count: 8 }),
    );
    expect(assessment.questions).toHaveLength(8);
    expect(
      assessment.questions.filter((question) => question.type === 'coding'),
    ).toHaveLength(3);
    expect(
      assessment.questions.some(
        (question) =>
          question.type === 'short-answer' &&
          question.prompt === 'Replacement objective question',
      ),
    ).toBe(true);
    expect(
      assessment.questions.some(
        (question) => question.prompt === 'Broken second exercise',
      ),
    ).toBe(false);
    expect(assessment.questions[0].type).toBe('coding');
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('does not run a code runner when coding is disabled', async () => {
    const { runner, run } = fakeRunner(() => true);
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        completion(
          JSON.stringify({
            questions: [validMcRecord, validTfRecord, validFillRecord],
          }),
        ),
    );
    const assessment = await generateStudyAssessment(
      generationInput(
        fetchMock as unknown as typeof fetch,
        runner,
        { includeCoding: false },
      ),
    );
    expect(run).not.toHaveBeenCalled();
    expect(assessment.questions.every((question) => question.type !== 'coding')).toBe(
      true,
    );
    const prompt = (
      requestCapture(fetchMock.mock.calls[0][1]).messages as Array<{
        content: string;
      }>
    )[1].content;
    expect(prompt).toContain('Never write coding exercises');
  });

  it('builds a repair prompt with the original question and allowed languages', () => {
    const question: StudyCodingQuestion = {
      id: 'q-1',
      type: 'coding',
      language: 'python',
      title: validCodingRecord.title,
      prompt: validCodingRecord.prompt,
      starterCode: validCodingRecord.starterCode,
      referenceSolution: validCodingRecord.referenceSolution,
      tests: validCodingRecord.tests.map((test, index) => ({
        id: `q-1-t${index + 1}`,
        ...test,
      })),
      explanation: validCodingRecord.explanation,
      commonMistake: validCodingRecord.commonMistake,
      sourceAnchor: {
        chapterId: 'c1',
        chapterTitle: 'Functions in Python',
        paragraphId: 'c1p2',
        excerpt: 'def add',
      },
    };
    const prompt = buildCodingRepairMessages(
      codeContext(),
      question,
      'Test failed.',
      ['python'],
    )[1].content;
    expect(prompt).toContain('Allowed coding languages: python');
    expect(prompt).toContain('"title": "Add two numbers"');
    expect(prompt).toContain('Test failed.');
    expect(prompt).toContain('replacement multiple-choice');
  });
});

describe('local JavaScript and TypeScript sandbox core', () => {
  it('captures output, input, and errors in fresh isolated scopes', () => {
    const sandbox = createJsSandbox();
    const passed = sandbox.runFresh(
      'console.log(input.trim()); print("done"); console.error("note");',
      'hello\n',
    );
    expect(passed.stdout).toBe('hello\ndone\n');
    expect(passed.stderr).toBe('note\n');
    expect(passed.error).toBeUndefined();
    expect(compareProgramOutput(passed.stdout, 'hello  \ndone\n\n')).toBe(true);
    expect(normalizeProgramOutput('a \r\nb\r\n\r\n')).toBe('a\nb');
    expect(truncateOutput('abcdef', 3)).toEqual({
      text: 'abc\n… output truncated',
      truncated: true,
    });

    const failed = sandbox.runFresh('console.log("before"); throw new Error("boom");');
    expect(failed.stdout).toBe('before\n');
    expect(failed.error).toContain('boom');

    // Each fresh run starts with no state from the previous run.
    expect(sandbox.runFresh('console.log(typeof leaked)').stdout).toBe('undefined\n');
  });

  it('blocks network, storage, worker, and host-secret globals', () => {
    const host = globalThis as Record<string, unknown>;
    host.__GOOSH_TEST_SECRET__ = 'sk-sandbox-secret';
    try {
      const sandbox = createJsSandbox();
      const result = sandbox.runFresh(`
        const names = [
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts',
          'indexedDB', 'caches', 'localStorage', 'sessionStorage', 'navigator',
          'document', 'window', 'process', 'require', 'module', 'Worker', 'Function',
          '__GOOSH_TEST_SECRET__',
        ];
        console.log(names.map((name) => typeof globalThis[name] === 'undefined').join(','));
        let blocked = false;
        try { fetch('https://example.com'); } catch (error) { blocked = true; }
        console.log(blocked);
        console.log(typeof this.fetch, typeof this.__GOOSH_TEST_SECRET__);
      `);
      expect(result.stdout).toBe(
        `${namesOf(18).join(',')}\ntrue\nundefined undefined\n`,
      );
      expect(result.error).toBeUndefined();
      expect(result.stdout).not.toContain('sk-sandbox-secret');
    } finally {
      delete host.__GOOSH_TEST_SECRET__;
    }
  });

  it('caps runaway output with a truncation flag', () => {
    const sandbox = createJsSandbox({ outputLimit: 20 });
    const result = sandbox.runFresh(
      'for (let i = 0; i < 50; i += 1) console.log("abcdefghij");',
    );
    expect(result.truncated).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(20);
  });

  it('shares one namespace across notebook cells and resets cleanly', () => {
    const sandbox = createJsSandbox();
    const first = sandbox.runSession(
      'const base = 10;\nfunction add(n) { return base + n; }',
    );
    expect(first.error).toBeUndefined();
    const second = sandbox.runSession('console.log(add(5));');
    expect(second.stdout).toBe('15\n');
    sandbox.resetSession();
    const third = sandbox.runSession('console.log(typeof base);');
    expect(third.stdout).toBe('undefined\n');
  });

  it('relaxes declarations outside strings and comments', () => {
    const transformed = relaxBlockScopedDeclarations(
      'const value = "const kept = 1"; // let comment\nlet other = 2;',
    );
    expect(transformed).toContain('"const kept = 1"');
    expect(transformed).toContain('// let comment');
    expect(transformed).not.toMatch(/^\s*(?:const|let)\s/);
    expect(transformed).toContain('value =');
    expect(transformed).toContain('other =');
  });

  it('transpiles TypeScript locally without Node APIs', async () => {
    const js = await transpileTypeScript(
      'const add = (a: number, b: number): number => a + b; console.log(add(2, 3));',
    );
    expect(js).not.toContain('number');
    const sandbox = createJsSandbox();
    const result = sandbox.runFresh(js);
    expect(result.stdout).toBe('5\n');
  });
});

function namesOf(count: number): string[] {
  return Array.from({ length: count }, () => 'true');
}

describe('SQL and Python sandbox cores', () => {
  async function loadSql() {
    const wasm = require.resolve('sql.js/dist/sql-wasm.wasm');
    return loadSqlEngine(() => wasm);
  }

  it('compares SQL rows deterministically with an ORDER BY rule', async () => {
    const SQL = await loadSql();
    const schemaSql =
      'CREATE TABLE items (id INTEGER, name TEXT); INSERT INTO items VALUES (1, \'a\'), (2, \'b\'), (3, \'c\');';

    const unorderedRef = await runSqlTestCase(SQL, {
      schemaSql,
      referenceQuery: 'SELECT name FROM items;',
      userQuery: 'SELECT name FROM items ORDER BY name DESC;',
    });
    expect(unorderedRef.passed).toBe(true);
    expect(unorderedRef.columns).toEqual(['name']);
    expect(unorderedRef.rows).toHaveLength(3);

    const orderedFail = await runSqlTestCase(SQL, {
      schemaSql,
      referenceQuery: 'SELECT name FROM items ORDER BY id;',
      userQuery: 'SELECT name FROM items ORDER BY name DESC;',
    });
    expect(orderedFail.passed).toBe(false);

    const wrong = await runSqlTestCase(SQL, {
      schemaSql,
      referenceQuery: 'SELECT name FROM items;',
      userQuery: "SELECT 'x' AS name;",
    });
    expect(wrong.passed).toBe(false);

    const syntax = await runSqlTestCase(SQL, {
      schemaSql,
      referenceQuery: 'SELECT name FROM items;',
      userQuery: 'SELECT FROM;',
    });
    expect(syntax.passed).toBe(false);
    expect(syntax.error).toContain('SQL error');

    const badRef = await runSqlTestCase(SQL, {
      schemaSql,
      referenceQuery: 'SELECT missing FROM items;',
      userQuery: 'SELECT name FROM items;',
    });
    expect(badRef.passed).toBe(false);
    expect(badRef.error).toContain('Reference query failed');
  });

  it('detects top-level ORDER BY outside strings, comments, and subqueries', () => {
    expect(sqlRequiresOrdering('SELECT * FROM t ORDER BY id')).toBe(true);
    expect(sqlRequiresOrdering('SELECT * FROM t order by id DESC')).toBe(true);
    expect(sqlRequiresOrdering('SELECT * FROM t')).toBe(false);
    expect(
      sqlRequiresOrdering('SELECT * FROM (SELECT * FROM t ORDER BY id)'),
    ).toBe(false);
    expect(sqlRequiresOrdering("SELECT 'order by' AS text FROM t")).toBe(false);
    expect(sqlRequiresOrdering('-- order by id\nSELECT * FROM t')).toBe(false);
    expect(
      sqlResultsMatch(
        { columns: ['ID', 'Name'], rows: [[2, 'b'], [1, 'a']] },
        { columns: ['id', 'name'], rows: [[1, 'a'], [2, 'b']] },
        false,
      ),
    ).toBe(true);
    expect(
      sqlResultsMatch(
        { columns: ['id'], rows: [[2], [1]] },
        { columns: ['id'], rows: [[1], [2]] },
        true,
      ),
    ).toBe(false);
  });

  it('shares one in-memory database across notebook cells and caps rows', async () => {
    const SQL = await loadSql();
    const db = createSqlSessionDatabase(
      SQL,
      'CREATE TABLE nums (n INTEGER); INSERT INTO nums VALUES (1), (2), (3), (4), (5);',
    );
    try {
      runSqlScript(db, 'INSERT INTO nums VALUES (6);');
      const all = runSqlScript(db, 'SELECT n FROM nums ORDER BY n;');
      expect(all.results[0].columns).toEqual(['n']);
      expect(all.results[0].rows).toEqual([[1], [2], [3], [4], [5], [6]]);
      const capped = runSqlScript(db, 'SELECT n FROM nums ORDER BY n;', 2);
      expect(capped.results[0].rows).toEqual([[1], [2]]);
      expect(capped.results[0].truncated).toBe(true);
      expect(validateReferenceSql(SQL, 'CREATE TABLE x (id INTEGER);', 'SELECT id FROM x;').ok).toBe(true);
      expect(validateReferenceSql(SQL, 'CREATE TABLE x (id INTEGER);', 'SELECT nope FROM x;').ok).toBe(false);
    } finally {
      db.close();
    }
  });

  it('capitalizes SQL and Python harnesses with base64-safe inputs', () => {
    const python = buildPythonTestProgram('print("café")', 'a\n"b"\n');
    expect(python).toContain('base64.b64decode');
    expect(python).toContain('exec(compile(_goosh_code');
    expect(buildPythonSessionProgram('x = 1')).toContain('__goosh_ns');
    expect(parsePythonProgramOutput('{"stdout":"ok\\n","stderr":"","error":null}')).toEqual({
      stdout: 'ok\n',
      stderr: '',
    });
    expect(parsePythonProgramOutput('not json')).toBeNull();
  });
});

describe('SQL exercise preview and expected output', () => {
  async function loadSql() {
    const wasm = require.resolve('sql.js/dist/sql-wasm.wasm');
    return loadSqlEngine(() => wasm);
  }

  it('previews tables, columns, row counts, sample rows, and expected reference result', async () => {
    const SQL = await loadSql();
    const schemaSql = `
      CREATE TABLE city_populations (state TEXT, total_population INTEGER);
      INSERT INTO city_populations VALUES
        ('NY', 8), ('CA', 39), ('TX', 29), ('FL', 21), ('IL', 12), ('PA', 13), ('OH', 11);
      CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);
      INSERT INTO notes VALUES (1, 'hello');
    `;
    const preview = previewSqlDatabase(SQL, schemaSql);
    expect(preview.tables.map((table) => table.name)).toEqual([
      'city_populations',
      'notes',
    ]);
    const cities = preview.tables.find((table) => table.name === 'city_populations');
    expect(cities?.columns).toEqual([
      { name: 'state', type: 'TEXT' },
      { name: 'total_population', type: 'INTEGER' },
    ]);
    expect(cities?.rowCount).toBe(7);
    expect(cities?.sampleRows).toHaveLength(5);
    expect(cities?.truncated).toBe(true);
    expect(cities?.sampleRows[0]).toEqual(['NY', 8]);
    const notes = preview.tables.find((table) => table.name === 'notes');
    expect(notes?.rowCount).toBe(1);
    expect(notes?.sampleRows).toEqual([[1, 'hello']]);
    expect(notes?.truncated).toBe(false);

    const expected = runSqlReference(
      SQL,
      schemaSql,
      'SELECT state, total_population FROM city_populations ORDER BY state;',
    );
    expect(expected.error).toBeUndefined();
    expect(expected.columns).toEqual(['state', 'total_population']);
    expect(expected.rows).toHaveLength(7);
    const inspection = inspectSqlDatabase(SQL, {
      schemaSql,
      referenceQuery: 'SELECT COUNT(*) AS n FROM notes;',
    });
    expect(inspection.preview.tables).toHaveLength(2);
    expect(inspection.expected.rows).toEqual([[1]]);
  });

  it('excludes SQLite internal tables and handles empty tables and query errors', async () => {
    const SQL = await loadSql();
    const schemaSql = `
      CREATE TABLE auto (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT);
      CREATE TABLE empty (amount REAL);
    `;
    const preview = previewSqlDatabase(SQL, schemaSql);
    expect(preview.tables.map((table) => table.name)).toEqual(['auto', 'empty']);
    const empty = preview.tables.find((table) => table.name === 'empty');
    expect(empty).toMatchObject({
      rowCount: 0,
      sampleRows: [],
      truncated: false,
      columns: [{ name: 'amount', type: 'REAL' }],
    });
    const bad = runSqlReference(SQL, schemaSql, 'SELECT missing FROM empty;');
    expect(bad.error).toContain('no such column');
    const noRows = runSqlReference(SQL, schemaSql, 'SELECT * FROM empty;');
    expect(noRows.error).toBeUndefined();
    expect(noRows.columns).toEqual(['amount']);
    expect(noRows.rows).toEqual([]);
  });

  it('quotes identifiers safely for tables and columns with special characters', async () => {
    expect(quoteSqlIdentifier('plain')).toBe('"plain"');
    expect(quoteSqlIdentifier('weird"name')).toBe('"weird""name"');
    expect(() => quoteSqlIdentifier('')).toThrow();
    expect(() => quoteSqlIdentifier('bad\0name')).toThrow();
    const SQL = await loadSql();
    const schemaSql =
      'CREATE TABLE "weird""name" ("select" TEXT, "col ""x""" INTEGER); ' +
      'INSERT INTO "weird""name" VALUES (\'drop table x;\', 7);';
    const preview = previewSqlDatabase(SQL, schemaSql);
    expect(preview.tables).toHaveLength(1);
    expect(preview.tables[0].name).toBe('weird"name');
    expect(preview.tables[0].columns).toEqual([
      { name: 'select', type: 'TEXT' },
      { name: 'col "x"', type: 'INTEGER' },
    ]);
    expect(preview.tables[0].sampleRows).toEqual([['drop table x;', 7]]);
    expect(preview.tables[0].rowCount).toBe(1);
  });

  it('inspects SQL exercises through the worker protocol', async () => {
    const inspection = {
      preview: { tables: [] },
      expected: { columns: ['n'], rows: [[1]], truncated: false },
    };
    const sent: Array<{ type: string; id: number; sql?: unknown }> = [];
    let listener: ((event: { data: WorkerMessage }) => void) | null = null;
    const terminate = vi.fn();
    const worker: WorkerLike = {
      postMessage(message: unknown) {
        const typed = message as { type: string; id: number; sql?: unknown };
        sent.push(typed);
        listener?.({
          data: { type: 'inspection', id: typed.id, inspection },
        });
      },
      terminate,
      addEventListener(_type, fn) {
        listener = fn;
      },
      removeEventListener() {
        listener = null;
      },
    };
    const sql = {
      schemaSql: 'CREATE TABLE t (n INTEGER);',
      referenceQuery: 'SELECT n FROM t;',
    };
    expect(
      await inspectSqlExercise(sql, { createWorker: () => worker }),
    ).toEqual(inspection);
    expect(sent[0]).toMatchObject({ type: 'sql-inspect', sql });
    expect(terminate).toHaveBeenCalled();

    let fatalListener: ((event: { data: WorkerMessage }) => void) | null = null;
    const fatalTerminate = vi.fn();
    const fatalWorker: WorkerLike = {
      postMessage(message: unknown) {
        const typed = message as { id: number };
        fatalListener?.({
          data: { type: 'fatal', id: typed.id, error: 'schema failed' },
        });
      },
      terminate: fatalTerminate,
      addEventListener(_type, fn) {
        fatalListener = fn;
      },
      removeEventListener() {
        fatalListener = null;
      },
    };
    await expect(
      inspectSqlExercise(sql, { createWorker: () => fatalWorker }),
    ).rejects.toThrow('schema failed');
    expect(fatalTerminate).toHaveBeenCalled();
  });
});

describe('runner manager timeouts, cancellation, and payload isolation', () => {
  const baseTests = [
    {
      id: 't1',
      name: 'Hang',
      hidden: false,
      input: '',
      expectedOutput: 'x',
    },
    {
      id: 't2',
      name: 'Pass',
      hidden: false,
      input: 'hi',
      expectedOutput: 'ok',
    },
  ];

  it('terminates a timed-out worker and restarts for the next test', async () => {
    vi.useFakeTimers();
    const workers: FakeWorker[] = [];
    const createWorker = () => {
      const worker = new FakeWorker((target, message) => {
        if (message.type === 'prepare') {
          target.emit({ type: 'ready', id: message.id });
        } else if (message.type === 'run-test' && message.test.id === 't2') {
          target.emit({
            type: 'result',
            id: message.id,
            result: { stdout: 'ok\n', stderr: '', truncated: false, durationMs: 3 },
          });
        }
      });
      workers.push(worker);
      return worker;
    };
    try {
      const pending = runWorkerSuite(
        { language: 'javascript', code: 'code', tests: baseTests, sql: null },
        { createWorker, timeoutMs: 25 },
      );
      await vi.advanceTimersByTimeAsync(120);
      const outcome = await pending;
      expect(outcome.passed).toBe(false);
      expect(outcome.results[0]).toMatchObject({ timedOut: true, passed: false });
      expect(outcome.results[0].error).toContain('Time limit exceeded');
      expect(outcome.results[1]).toMatchObject({ passed: true });
      expect(workers).toHaveLength(2);
      expect(workers[0].terminated).toBe(true);
      expect(workers[1].terminated).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a fatal runtime error for every pending test', async () => {
    const worker = new FakeWorker((target, message) => {
      if (message.type === 'prepare') {
        target.emit({ type: 'fatal', id: message.id, error: 'runtime missing' });
      }
    });
    const outcome = await runWorkerSuite(
      { language: 'python', code: 'print(1)', tests: baseTests, sql: null },
      { createWorker: () => worker, timeoutMs: 50 },
    );
    expect(outcome.passed).toBe(false);
    expect(outcome.error).toBe('runtime missing');
    expect(outcome.results).toHaveLength(2);
    expect(outcome.results.every((result) => result.error === 'runtime missing')).toBe(
      true,
    );
  });

  it('cancels an active run and terminates its worker', async () => {
    const controller = new AbortController();
    const worker = new FakeWorker((target, message) => {
      if (message.type === 'prepare') target.emit({ type: 'ready', id: message.id });
      if (message.type === 'run-test') controller.abort();
    });
    const runner = createStudyCodeRunner({
      createWorker: () => worker,
      useTauri: () => false,
    });
    const pending = runner.run(
      { language: 'javascript', code: 'while (true) {}', tests: [baseTests[0]] },
      { signal: controller.signal },
    );
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(worker.terminated).toBe(true);
  });

  it('sends only code, tests, and schema to the worker, never keys or settings', async () => {
    const captured: unknown[] = [];
    const worker = new FakeWorker((target, message) => {
      captured.push(message);
      if (message.type === 'prepare') target.emit({ type: 'ready', id: message.id });
      if (message.type === 'run-test') {
        target.emit({
          type: 'result',
          id: message.id,
          result: { stdout: 'ok\n', stderr: '', truncated: false, durationMs: 1 },
        });
      }
    });
    const runner = createStudyCodeRunner({
      createWorker: () => worker,
      useTauri: () => false,
    });
    const contaminated = {
      language: 'javascript',
      code: 'console.log("ok")',
      tests: [baseTests[1]],
      apiKey: 'sk-secret-never-send',
      settings: { providerBaseUrl: 'https://provider.test/v1', apiKey: 'sk-secret-never-send' },
    } as unknown as StudyCodeRunRequest;
    await runner.run(contaminated);
    const serialized = JSON.stringify(captured);
    expect(serialized).not.toContain('sk-secret-never-send');
    expect(serialized).not.toContain('providerBaseUrl');
    const payload = buildCodeRunPayload(contaminated);
    expect(Object.keys(payload).sort()).toEqual(['code', 'language', 'sql', 'tests']);
  });
});

describe('notebook runner orchestration', () => {
  it('adds, moves, updates, and removes cells without losing the last one', () => {
    const initial = defaultNotebookCells('print(1)');
    const withCode = addNotebookCell(initial, 'code', 'x = 1');
    const withNote = addNotebookCell(withCode, 'markdown', '## Note');
    expect(withNote.map((cell) => cell.kind)).toEqual(['code', 'code', 'markdown']);
    const moved = moveNotebookCell(withNote, withNote[2].id, -1);
    expect(moved.map((cell) => cell.kind)).toEqual(['code', 'markdown', 'code']);
    const updated = updateNotebookCell(moved, moved[2].id, 'x = 2');
    expect(updated[2].content).toBe('x = 2');
    let trimmed = updated;
    for (const cell of updated.slice(1)) trimmed = removeNotebookCell(trimmed, cell.id);
    expect(trimmed).toHaveLength(1);
    expect(removeNotebookCell(trimmed, trimmed[0].id)).toHaveLength(1);
  });

  it('runs code cells in order, skips markdown, and suppresses stale results', async () => {
    const calls: string[] = [];
    const emitted: string[] = [];
    const session: Pick<StudyCodeNotebookSession, 'run'> = {
      run: async (code) => {
        calls.push(code);
        return { stdout: code, stderr: '', durationMs: 1 };
      },
    };
    const cells = [
      { id: '1', kind: 'code' as const, content: 'first' },
      { id: '2', kind: 'markdown' as const, content: 'note' },
      { id: '3', kind: 'code' as const, content: 'second' },
    ];
    await executeNotebookCells({
      cells,
      session,
      onCellResult: (cell) => emitted.push(cell.id),
    });
    expect(calls).toEqual(['first', 'second']);
    expect(emitted).toEqual(['1', '3']);

    const controller = new AbortController();
    const cancelledCalls: string[] = [];
    const cancelledEmitted: string[] = [];
    const cancellingSession: Pick<StudyCodeNotebookSession, 'run'> = {
      run: async (code) => {
        cancelledCalls.push(code);
        if (code === 'first') controller.abort();
        return { stdout: code, stderr: '', durationMs: 1 };
      },
    };
    await executeNotebookCells({
      cells,
      session: cancellingSession,
      signal: controller.signal,
      onCellResult: (cell) => cancelledEmitted.push(cell.id),
    });
    expect(cancelledCalls).toEqual(['first']);
    expect(cancelledEmitted).toEqual([]);
  });

  it('builds run results that mark partial failures as not passed', () => {
    const question: StudyCodingQuestion = {
      id: 'q-coding',
      type: 'coding',
      language: 'javascript',
      title: 'Echo',
      prompt: 'Print the input.',
      starterCode: 'console.log(input)',
      referenceSolution: 'console.log(input)',
      tests: [
        { id: 't1', name: 'Public', hidden: false, input: 'a', expectedOutput: 'a' },
        { id: 't2', name: 'Hidden', hidden: true, input: 'b', expectedOutput: 'b' },
      ],
      explanation: 'Print the input.',
      sourceAnchor: {
        chapterId: 'c1',
        chapterTitle: 'Chapter',
        paragraphId: 'c1p1',
        excerpt: 'Text',
      },
    };
    const failed = codingResultFromOutcome(
      question,
      {
        language: 'javascript',
        passed: true,
        results: [
          {
            testId: 't1',
            name: 'Public',
            hidden: false,
            passed: true,
            stdout: 'a',
            stderr: '',
            durationMs: 1,
          },
          {
            testId: 't2',
            name: 'Hidden',
            hidden: true,
            passed: false,
            stdout: 'c',
            stderr: '',
            durationMs: 1,
          },
        ],
      },
      false,
      1234,
    );
    expect(failed.passed).toBe(false);
    expect(failed.ranAt).toBe(1234);
    expect(failed.publicOnly).toBeUndefined();
  });
});

describe('coding AI review client', () => {
  const question: StudyCodingQuestion = {
    id: 'q-review',
    type: 'coding',
    language: 'python',
    title: 'Double a number',
    prompt: 'Read a number and print twice that number.',
    starterCode: 'n = int(input())\n# TODO',
    referenceSolution: 'n = int(input())\nprint(n * 2)',
    tests: [
      { id: 't1', name: 'Sample', hidden: false, input: '4\n', expectedOutput: '8\n' },
      { id: 't2', name: 'Zero', hidden: true, input: '0\n', expectedOutput: '0\n' },
    ],
    explanation: 'Multiply the input by two.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Chapter',
      paragraphId: 'c1p1',
      excerpt: 'Text',
    },
  };

  it('builds a review request with problem, code, tests, and reference only', () => {
    const messages = buildCodingReviewMessages(question, 'print(4)');
    expect(messages[0].role).toBe('system');
    const prompt = messages[1].content;
    expect(prompt).toContain('Double a number');
    expect(prompt).toContain('Read a number and print twice');
    expect(prompt).toContain('print(4)');
    expect(prompt).toContain('print(n * 2)');
    expect(prompt).toContain('Expected output: "8\\n"');
    expect(prompt).toContain('hidden test');
    expect(prompt).toContain('whatToFix');
  });

  it('requests and parses a review from the configured provider', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return completion(
        JSON.stringify({
          verdict: 'partial',
          feedback: 'It prints the answer but ignores the input.',
          whatWorks: ['Uses print'],
          whatToFix: ['Read the input with input()'],
          approach: 'Read the number, then multiply it by two.',
          complexity: 'O(1) time and O(1) space.',
        }),
      );
    }) as unknown as typeof fetch;
    const review = await requestCodingReview({
      question,
      userCode: 'print(4)',
      settings: plainSettings(),
      apiKey: 'sk-review-secret',
      fetchImpl: fetchMock,
      now: 999,
    });
    expect(capturedUrl).toBe('https://provider.test/v1/chat/completions');
    const headers = new Headers(capturedInit?.headers);
    expect(headers.get('Authorization')).toBe('Bearer sk-review-secret');
    const body = requestCapture(capturedInit);
    expect(body.model).toBe('coding-model');
    expect((body.messages as Array<{ content: string }>)[1].content).not.toContain(
      'sk-review-secret',
    );
    expect(review).toEqual({
      questionId: 'q-review',
      code: 'print(4)',
      verdict: 'partial',
      feedback: 'It prints the answer but ignores the input.',
      whatWorks: ['Uses print'],
      whatToFix: ['Read the input with input()'],
      approach: 'Read the number, then multiply it by two.',
      complexity: 'O(1) time and O(1) space.',
      createdAt: 999,
    });
  });

  it('handles missing keys, malformed responses, and replaces persisted reviews', async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch;
    await expect(
      requestCodingReview({
        question,
        userCode: 'print(4)',
        settings: plainSettings(),
        apiKey: '',
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'missing-key' });
    await expect(
      requestCodingReview({
        question,
        userCode: '   ',
        settings: plainSettings(),
        apiKey: 'secret',
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({ code: 'invalid-question' });
    expect(fetchMock).not.toHaveBeenCalled();

    const badFetch = vi.fn(async () => completion('not json')) as unknown as typeof fetch;
    await expect(
      requestCodingReview({
        question,
        userCode: 'print(4)',
        settings: plainSettings(),
        apiKey: 'secret',
        fetchImpl: badFetch,
      }),
    ).rejects.toMatchObject({ code: 'malformed-feedback', retryable: true });

    expect(parseCodingReview('```json\n{"feedback":"Good.","verdict":"STRONG"}\n```', 'q', 'code', 5)).toEqual({
      questionId: 'q',
      code: 'code',
      verdict: 'strong',
      feedback: 'Good.',
      whatWorks: [],
      whatToFix: [],
      createdAt: 5,
    });
    expect(() => parseCodingReview('{"feedback":" "}', 'q', 'code')).toThrow(
      StudyGenerationError,
    );

    const attempt = createStudyAttempt({
      id: 'assessment',
      documentId: 'b',
      contentHash: 'h',
      scope: 'chapter',
      targetChapterId: 'c',
      targetChapterTitle: 'Chapter',
      questions: [question],
      generator: { providerBaseUrl: DEFAULT_STUDY_PROVIDER_BASE_URL, model: 'm' },
      generatorVersion: STUDY_GENERATOR_VERSION,
      contextSummary: {
        charBudget: null,
        includedCharacters: 1,
        includedChapterIds: ['c'],
        omittedChapterIds: [],
        omittedEarlierMaterial: false,
        truncated: false,
      },
      createdAt: 1,
    } as StudyAssessment);
    const first = {
      questionId: 'q-review',
      code: 'old',
      verdict: 'weak' as const,
      feedback: 'Old review',
      whatWorks: [],
      whatToFix: ['Old fix'],
      createdAt: 2,
    };
    const second = { ...first, feedback: 'New review', createdAt: 3 };
    const once = upsertCodingReview(attempt, first);
    const twice = upsertCodingReview(once, second);
    expect(twice.codingReviews).toEqual([second]);
    expect(codingReviewForQuestion(twice, 'q-review')).toEqual(second);
    expect(codingReviewForQuestion(twice, 'missing')).toBeNull();
  });
});

describe('coding grading, drafts, and persistence', () => {
  const codingQuestion: StudyCodingQuestion = {
    id: 'q-code',
    type: 'coding',
    language: 'javascript',
    title: 'Echo input',
    prompt: 'Print the input.',
    starterCode: 'console.log("starter")',
    referenceSolution: 'console.log(input)',
    tests: [
      { id: 'q-code-t1', name: 'Public', hidden: false, input: 'a', expectedOutput: 'a' },
      { id: 'q-code-t2', name: 'Hidden', hidden: true, input: 'b', expectedOutput: 'b' },
    ],
    explanation: 'Print input.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Chapter',
      paragraphId: 'c1p1',
      excerpt: 'Text',
    },
  };

  function codingAssessment(): StudyAssessment {
    const questions: StudyQuestion[] = [
      {
        id: 'q-mc',
        type: 'multiple-choice',
        prompt: 'Pick one.',
        options: ['Right', 'Wrong'],
        correctOptionIndex: 0,
        explanation: 'Right is right.',
        sourceAnchor: codingQuestion.sourceAnchor,
      },
      codingQuestion,
    ];
    return {
      id: 'study-coding-assessment',
      documentId: 'b-coding',
      contentHash: 'hash-coding',
      scope: 'chapter',
      targetChapterId: 'c1',
      targetChapterTitle: 'Functions in Python',
      questions,
      generator: {
        providerBaseUrl: DEFAULT_STUDY_PROVIDER_BASE_URL,
        model: 'coding-model',
      },
      generatorVersion: STUDY_GENERATOR_VERSION,
      contextSummary: {
        charBudget: null,
        includedCharacters: 100,
        includedChapterIds: ['c1'],
        omittedChapterIds: [],
        omittedEarlierMaterial: false,
        truncated: false,
      },
      createdAt: 1,
    };
  }

  function codingResult(passed: boolean): StudyCodingResult {
    return {
      questionId: codingQuestion.id,
      language: 'javascript',
      passed,
      results: codingQuestion.tests.map((test) => ({
        testId: test.id,
        name: test.name,
        hidden: test.hidden,
        passed,
        stdout: passed ? test.expectedOutput ?? '' : 'wrong',
        stderr: '',
        input: test.input ?? '',
        expectedOutput: test.expectedOutput ?? '',
        durationMs: 1,
      })),
      ranAt: 40,
    };
  }

  it('persists code and notebook drafts and resumes them after reload', async () => {
    const assessment = codingAssessment();
    await putAssessment(assessment);
    const created = createStudyAttempt(assessment, { now: 10, id: 'attempt-coding' });
    expect(codingCodeForQuestion(codingQuestion, undefined)).toBe(
      codingQuestion.starterCode,
    );
    expect(studyUserAnswerText(codingQuestion, undefined)).toBe('No answer');
    const cells = [
      { id: 'cell-1', kind: 'code' as const, content: 'console.log(input)' },
      { id: 'cell-2', kind: 'markdown' as const, content: '## Notes' },
    ];
    let attempt = updateStudyAttemptAnswer(
      created,
      {
        ...emptyStudyAnswerDraft(codingQuestion.id),
        codeText: 'console.log(input)',
        notebookCells: cells,
      },
      20,
    );
    attempt = withCodingPreview(attempt, { ...codingResult(true), publicOnly: true });
    await putAssessmentAttempt(attempt);

    expect(await getAssessment(assessment.id)).toEqual(assessment);
    const reloaded = await getAssessmentAttempt('attempt-coding');
    expect(reloaded?.answers[codingQuestion.id]).toMatchObject({
      codeText: 'console.log(input)',
      notebookCells: cells,
    });
    expect(codingCodeForQuestion(codingQuestion, reloaded?.answers[codingQuestion.id])).toBe(
      'console.log(input)',
    );
    expect(codingPreviewForQuestion(reloaded as NonNullable<typeof reloaded>, codingQuestion.id)).toMatchObject({
      passed: true,
      publicOnly: true,
    });
    expect(studyUserAnswerText(codingQuestion, reloaded?.answers[codingQuestion.id])).toBe(
      'console.log(input)',
    );
    const attempts = await listAttemptsForAssessment(assessment.id);
    expect(attempts).toHaveLength(1);
  });

  it('submits with hidden results, grades coding counts, and stores them', async () => {
    const assessment = codingAssessment();
    await putAssessment(assessment);
    let attempt = createStudyAttempt(assessment, { now: 10, id: 'attempt-submit' });
    attempt = updateStudyAttemptAnswer(
      attempt,
      { ...emptyStudyAnswerDraft('q-mc'), selectedOptionIndex: 0 },
      11,
    );
    attempt = updateStudyAttemptAnswer(
      attempt,
      {
        ...emptyStudyAnswerDraft(codingQuestion.id),
        codeText: 'console.log(input)',
      },
      12,
    );
    const first = attempt;
    const graded = withCodingResults(
      attempt,
      { [codingQuestion.id]: codingResult(true) },
      30,
    );
    const submitted = submitStudyAttempt(assessment, graded, 50);
    expect(submitted.status).toBe('submitted');
    expect(submitted.codingTotal).toBe(1);
    expect(submitted.codingSolved).toBe(1);
    expect(submitted.objectiveScore).toBe(1);
    expect(submitted.objectiveTotal).toBe(1);
    const grade = gradeStudyAttempt(assessment, submitted);
    expect(grade).toMatchObject({
      objectiveScore: 1,
      objectiveTotal: 1,
      codingTotal: 1,
      codingSolved: 1,
      codingAttempted: 1,
    });
    expect(grade.results.map((result) => result.status)).toEqual([
      'correct',
      'correct',
    ]);
    expect(grade.results[1].type).toBe('coding');
    await putAssessmentAttempt(submitted);
    const reloaded = await getAssessmentAttempt('attempt-submit');
    expect(reloaded?.codingResults?.[codingQuestion.id]).toMatchObject({
      passed: true,
      results: codingQuestion.tests.map((test) => ({ hidden: test.hidden })),
    });
    expect(codingResultForQuestion(reloaded as NonNullable<typeof reloaded>, codingQuestion.id)?.passed).toBe(true);

    const failedAttempt = withCodingResults(first, {
      [codingQuestion.id]: codingResult(false),
    });
    const failedSubmitted = submitStudyAttempt(assessment, failedAttempt, 60);
    expect(failedSubmitted.codingSolved).toBe(0);
    expect(gradeStudyAttempt(assessment, failedSubmitted).results[1].status).toBe(
      'incorrect',
    );

    // A retake is a fresh attempt: no drafts, previews, results, or reviews.
    const retake = createStudyAttempt(assessment, { now: 70, id: 'attempt-retake' });
    expect(retake.answers).toEqual({});
    expect(retake.codingResults).toBeUndefined();
    expect(retake.codingPreviews).toBeUndefined();
    expect(retake.codingReviews).toBeUndefined();
    expect(codingCodeForQuestion(codingQuestion, undefined)).toBe(
      codingQuestion.starterCode,
    );
  });

  it('keeps coding data and reviews out of unrelated stores and survives storage inspection', async () => {
    const assessment = codingAssessment();
    await putAssessment(assessment);
    let attempt = createStudyAttempt(assessment, { now: 10, id: 'attempt-review' });
    attempt = withCodingResults(attempt, { [codingQuestion.id]: codingResult(true) });
    attempt = upsertCodingReview(attempt, {
      questionId: codingQuestion.id,
      code: 'console.log(input)',
      verdict: 'strong',
      feedback: 'Clear and correct.',
      whatWorks: ['Reads input'],
      whatToFix: [],
      approach: 'Print the input.',
      createdAt: 20,
    });
    await putAssessmentAttempt(submitStudyAttempt(assessment, attempt, 30));
    const reloaded = await getAssessmentAttempt('attempt-review');
    expect(codingReviewForQuestion(reloaded as NonNullable<typeof reloaded>, codingQuestion.id)).toMatchObject({
      verdict: 'strong',
      feedback: 'Clear and correct.',
    });
    const db = await openGooshDb();
    const rows = [
      ...(await db.getAll('assessments')),
      ...(await db.getAll('assessmentAttempts')),
    ];
    expect(JSON.stringify(rows)).not.toContain('sk-');
  });

  it('clears submitted and preview outcomes when code changes', () => {
    const assessment = codingAssessment();
    let attempt = createStudyAttempt(assessment, { now: 10, id: 'attempt-clear' });
    attempt = withCodingPreview(attempt, {
      ...codingResult(true),
      publicOnly: true,
    });
    attempt = withCodingResults(
      attempt,
      { [codingQuestion.id]: codingResult(true) },
      20,
    );
    const cleared = clearCodingOutcome(attempt, codingQuestion.id, 30);
    expect(cleared.codingResults?.[codingQuestion.id]).toBeUndefined();
    expect(cleared.codingPreviews?.[codingQuestion.id]).toBeUndefined();
    expect(cleared.answers).toEqual(attempt.answers);
    expect(clearCodingOutcome(attempt, 'other-question', 35)).toBe(attempt);
  });

  it('reports browser runtime capabilities and detects toolchain gaps', async () => {
    const capabilities = await getStudyRuntimeCapabilities();
    expect(capabilities.platform).toBe('browser');
    expect(capabilities.availableLanguages).toEqual([
      'javascript',
      'typescript',
      'python',
      'sql',
    ]);
    expect(capabilities.languages.go.available).toBe(false);
    expect(capabilities.languages.rust.available).toBe(false);
    expect(capabilities.languages.go.installHint).toContain('Go');
    expect(capabilities.languages.rust.installHint).toContain('Rust');
    expect(STUDY_CODING_LANGUAGE_META.sql.browserSupported).toBe(true);
    expect(errorMessage(new Error('boom'))).toBe('boom');
  });

  it('maps desktop toolchain probes into availability and clear hints', () => {
    const desktop = buildDesktopRuntimeCapabilities({
      go: { available: false, hint: 'Go was not found on your PATH.' },
      rust: { available: true, version: 'rustc 1.80.0 (mock)', hint: null },
    });
    expect(desktop.platform).toBe('desktop');
    expect(desktop.languages.go).toMatchObject({
      available: false,
      reason: 'Go was not found on your PATH.',
    });
    expect(desktop.languages.go.installHint).toContain('Install Go 1.20');
    expect(desktop.languages.rust).toMatchObject({
      available: true,
      version: 'rustc 1.80.0 (mock)',
    });
    expect(desktop.availableLanguages).toEqual([
      'javascript',
      'typescript',
      'python',
      'rust',
      'sql',
    ]);
    const failedProbe = buildDesktopRuntimeCapabilities(
      null,
      'Could not check the local Go and Rust toolchains in this build.',
    );
    expect(failedProbe.languages.go.available).toBe(false);
    expect(failedProbe.languages.rust.available).toBe(false);
    expect(failedProbe.languages.go.reason).toContain('Could not check');
  });

  it('reports uv-backed Python on desktop with a Pyodide fallback and install hint', () => {
    const withUv = buildDesktopRuntimeCapabilities({
      go: { available: false, hint: 'Go was not found on your PATH.' },
      rust: { available: false, hint: 'Rust was not found on your PATH.' },
      uv: { available: true, version: 'uv 0.11.0', hint: null },
    });
    expect(withUv.languages.python).toMatchObject({
      available: true,
      runtime: 'uv',
      version: 'uv 0.11.0',
    });
    expect(withUv.availableLanguages).toContain('python');

    const withoutUv = buildDesktopRuntimeCapabilities({
      go: { available: false, hint: 'Go was not found on your PATH.' },
      rust: { available: false, hint: 'Rust was not found on your PATH.' },
    });
    expect(withoutUv.languages.python).toMatchObject({
      available: true,
      runtime: 'worker',
    });
    expect(withoutUv.languages.python.detail).toContain('uv');
    expect(withoutUv.availableLanguages).toContain('python');
  });
});

describe('coding exercise reliability', () => {
  function generationInput(
    fetchImpl: typeof fetch,
    codeRunner: StudyCodeRunner,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      documentId: 'b-coding',
      contentHash: 'hash-b-coding',
      chapters: codeChapters(),
      targetChapterId: 'c1',
      scope: 'chapter' as const,
      count: 3,
      settings: plainSettings(),
      apiKey: 'sk-reliability-secret',
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
      fetchImpl,
      codeRunner,
      idSeed: 'reliability-seed',
      now: 500,
      ...overrides,
    };
  }

  function fakeRunner() {
    const run = vi.fn(async (request: StudyCodeRunRequest) =>
      outcomeFor(request, true),
    );
    const runner: StudyCodeRunner = {
      run,
      createSession: () => {
        throw new Error('not used');
      },
      dispose: () => undefined,
    };
    return { runner, run };
  }

  function objectiveRecords(count: number, sourceId: string) {
    return Array.from({ length: count }, (_, index) => ({
      ...(index % 2 === 0 ? validMcRecord : validTfRecord),
      prompt: `Objective question ${index + 1} about the material`,
      sourceParagraphId: sourceId,
    }));
  }

  it('prefers TypeScript for TypeScript material and accepts a public-only coding exercise', async () => {
    const TS_CODE = `interface User {
  id: number;
  name: string;
}

function greet(user: User): string {
  return 'Hello ' + user.name;
}

const current: User = { id: 1, name: 'Ada' };
console.log(greet(current));
`;
    expect(detectCodingLanguages(TS_CODE)[0]).toBe('typescript');
    const chapters = [
      chapter('c1', 'Typed Functions', 0, [
        para('c1', 'c1p1', 'Typed records make function contracts explicit.'),
        para('c1', 'c1p2', TS_CODE, 'code'),
        para('c1', 'c1p3', 'Call greet with a User and it returns a greeting.'),
      ]),
    ];
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const analysis = analyzeStudyContextCode(context);
    expect(analysis.hasCode).toBe(true);
    expect(analysis.detectedLanguages[0]).toBe('typescript');
    expect(
      allowedCodingLanguagesForScope(BROWSER_STUDY_CODING_LANGUAGES, analysis)[0],
    ).toBe('typescript');
    const prompt = buildStudyGenerationMessages(context, 5, {
      includeCoding: true,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
    })[1].content;
    expect(prompt).toContain('Prefer typescript');

    const { runner } = fakeRunner();
    const tsCodingRecord = {
      ...validCodingRecord,
      language: 'typescript',
      title: 'Greet a typed user',
      prompt: 'Read a name and print a greeting.',
      starterCode: 'const name = "";',
      referenceSolution: 'console.log("Hello " + name);',
      tests: [
        { name: 'Sample', input: 'Ada\n', expectedOutput: 'Hello Ada\n', hidden: false },
      ],
      sourceParagraphId: 'c1p2',
    };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const requestPrompt = generationPrompt(init);
      const ids = [...requestPrompt.matchAll(/^\[(s\d+)\] /gm)].map(
        (match) => match[1],
      );
      if (requestPrompt.includes('Use only the coding question type')) {
        return completion(
          JSON.stringify({
            questions: [1, 2, 3].map((index) => ({
              ...tsCodingRecord,
              title: `Greet a typed user ${index}`,
              prompt: `Read a name and print greeting ${index}.`,
            })),
          }),
        );
      }
      return completion(
        JSON.stringify({ questions: objectiveRecords(4, ids[0] ?? 's1') }),
      );
    });
    const assessment = await generateStudyAssessment(
      generationInput(fetchMock as unknown as typeof fetch, runner, { chapters, count: 5 }),
    );
    const coding = assessment.questions.find(
      (question): question is StudyCodingQuestion => question.type === 'coding',
    );
    expect(coding).toBeDefined();
    expect(coding?.language).toBe('typescript');
    expect(assessment.questions).toHaveLength(5);
    expect(
      assessment.questions.map((question) => question.type),
    ).toEqual(['coding', 'coding', 'coding', 'multiple-choice', 'true-false']);
    expect(
      assessment.questions
        .filter(
          (question): question is StudyCodingQuestion =>
            question.type === 'coding',
        )
        .every((question) => question.language === 'typescript'),
    ).toBe(true);
  });

  it('retries malformed and objective-only coding output with a focused code prompt and succeeds', async () => {
    const { runner, run } = fakeRunner();
    let codingAttempts = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = generationPrompt(init);
      const ids = [...prompt.matchAll(/^\[(s\d+)\] /gm)].map(
        (match) => match[1],
      );
      if (prompt.includes('Use only the coding question type')) {
        codingAttempts += 1;
        if (codingAttempts === 1) {
          return completion('{"questions":[{"type":"coding"');
        }
        if (codingAttempts === 2) {
          return completion(
            JSON.stringify({
              questions: objectiveRecords(1, ids[0] ?? 's1'),
            }),
          );
        }
        expect(prompt).toContain('Focus on the supplied code-bearing material');
        expect(prompt).toContain('[s2] def add(a, b):');
        return completion(
          JSON.stringify({
            questions: [
              validCodingRecord,
              {
                ...validCodingRecord,
                title: 'Multiply two numbers',
                prompt: 'Multiply two input integers and print the product.',
                referenceSolution:
                  'a, b = map(int, input().split())\nprint(a * b)',
              },
            ],
          }),
        );
      }
      expect(prompt).toContain('Never write coding exercises');
      return completion(
        JSON.stringify({ questions: objectiveRecords(2, ids[0] ?? 's1') }),
      );
    });
    const assessment = await generateStudyAssessment(
      generationInput(fetchMock as unknown as typeof fetch, runner),
    );
    expect(codingAttempts).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(run).toHaveBeenCalledTimes(2);
    expect(assessment.questions).toHaveLength(3);
    expect(assessment.questions[0].type).toBe('coding');
    expect(assessment.questions[1].type).toBe('coding');
  });

  it('generates TypeScript exercises for a TypeScript chapter with an incidental Python mention', async () => {
    const tsCode = `interface User {
  id: number;
  name: string;
}

function greet(user: User): string {
  return 'Hello ' + user.name;
}
console.log(greet({ id: 1, name: 'Ada' }));
`;
    const chapters = [
      chapter('c1', 'Typed Functions', 0, [
        para(
          'c1',
          'c1p1',
          'TypeScript adds static types to JavaScript. Python programmers often reach for print() and def, but this chapter uses interfaces and type annotations.',
          'body',
        ),
        para('c1', 'c1p2', tsCode, 'code'),
        para(
          'c1',
          'c1p3',
          'Call greet with a User and it returns a greeting.',
          'body',
        ),
      ]),
    ];
    const tsCodingRecord = {
      ...validCodingRecord,
      language: 'typescript',
      title: 'Greet a typed user',
      prompt: 'Read a name and print a greeting.',
      starterCode: 'const name = "";',
      referenceSolution: 'console.log("Hello " + name);',
      tests: [
        {
          name: 'Sample',
          input: 'Ada\n',
          expectedOutput: 'Hello Ada\n',
          hidden: false,
        },
      ],
      sourceParagraphId: 'c1p2',
    };
    const pythonCodingRecord = {
      ...validCodingRecord,
      language: 'python',
      title: 'Wrong language exercise',
      prompt: 'Print a greeting from Python.',
      sourceParagraphId: 'c1p2',
    };
    let codingAttempts = 0;
    const prompts: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = generationPrompt(init);
      prompts.push(prompt);
      const ids = [...prompt.matchAll(/^\[(s\d+)\] /gm)].map(
        (match) => match[1],
      );
      if (prompt.includes('Use only the coding question type')) {
        codingAttempts += 1;
        if (codingAttempts === 1) {
          return completion(
            JSON.stringify({ questions: [pythonCodingRecord] }),
          );
        }
        return completion(
          JSON.stringify({
            questions: [1, 2, 3].map((index) => ({
              ...tsCodingRecord,
              title: `Greet a typed user ${index}`,
              prompt: `Read a name and print greeting ${index}.`,
            })),
          }),
        );
      }
      return completion(
        JSON.stringify({ questions: objectiveRecords(4, ids[0] ?? 's1') }),
      );
    });
    const { runner } = fakeRunner();
    const assessment = await generateStudyAssessment(
      generationInput(fetchMock as unknown as typeof fetch, runner, {
        chapters,
        count: 5,
      }),
    );
    expect(codingAttempts).toBe(2);
    const allowedPrompt = prompts.find((prompt) =>
      prompt.includes('Use only the coding question type'),
    );
    expect(allowedPrompt).toContain(
      "Allowed coding languages for this reader's runtime: typescript",
    );
    expect(allowedPrompt).not.toContain(
      "Allowed coding languages for this reader's runtime: python",
    );
    expect(assessment.questions).toHaveLength(5);
    expect(assessment.questions.map((question) => question.type)).toEqual([
      'coding',
      'coding',
      'coding',
      'multiple-choice',
      'true-false',
    ]);
    expect(
      assessment.questions
        .slice(0, 3)
        .every(
          (question) =>
            question.type === 'coding' && question.language === 'typescript',
        ),
    ).toBe(true);
  });

  it('keeps code-bearing items and a coding-eligible chunk in long Everything up to here scopes', () => {
    const prose = (label: string) =>
      `${label} examines the central claim through examples and careful reasoning. `.repeat(8);
    const chapters: StoredChapter[] = [];
    for (let index = 0; index < 8; index += 1) {
      const id = `c${index + 1}`;
      const paragraphs: Paragraph[] = Array.from({ length: 5 }, (_, p) =>
        para(id, `${id}p${p + 1}`, prose(`Chapter ${index + 1} paragraph ${p + 1}`)),
      );
      if (index === 1) {
        paragraphs.push(
          para(
            id,
            'c2-code',
            'const total: number = items.reduce((sum, item) => sum + item, 0);\nconsole.log(total);',
            'code',
          ),
        );
      }
      chapters.push(chapter(id, `Chapter ${index + 1}`, index, paragraphs));
    }
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c8',
      scope: 'upToChapter',
      charBudget: 2_400,
    });
    expect(context.items.some((item) => item.sourceId === 'c2-code')).toBe(true);
    const analysis = analyzeStudyContextCode(context);
    expect(analysis.hasCode).toBe(true);
    const chunks = chunkStudyContext(context, 700);
    expect(chunks.length).toBeGreaterThan(1);
    const codingChunks = chunks.filter(
      (chunk) => analyzeStudyContextCode(chunk.context).hasCode,
    );
    expect(codingChunks.length).toBeGreaterThan(0);
    expect(
      [...codingChunks[0].context.items].some((item) => item.sourceId === 'c2-code'),
    ).toBe(true);
  });
});
