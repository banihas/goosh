// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  StudyAssessment,
  StudyCodingQuestion,
  StudyCodingResult,
  StudyLongAnswerQuestion,
  StudyMultipleChoiceQuestion,
  StudyShortAnswerQuestion,
  StudyTrueFalseQuestion,
} from '../types';
import { StudyPage } from '../pages/StudyPage';
import { StudyCodingWorkspace } from '../components/StudyCodingWorkspace';
import type {
  SqlInspectionSnapshot,
  StudyCodingWorkspaceProps,
} from '../components/StudyCodingWorkspace';
import {
  createStudyAttempt,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
} from '../lib/study/grading';
import type {
  StudyCodeRunOptions,
  StudyCodeRunOutcome,
  StudyCodeRunRequest,
} from '../lib/study/coding/protocol';
import {
  getAssessmentAttempt,
  listAttemptsForAssessment,
  putAssessment,
  putAssessmentAttempt,
  resetGooshDb,
} from '../lib/storage';

const runnerHarness = vi.hoisted(() => ({
  calls: [] as Array<{ request: StudyCodeRunRequest; options?: StudyCodeRunOptions }>,
  runImpl: null as
    | null
    | ((
        request: StudyCodeRunRequest,
        options?: StudyCodeRunOptions,
      ) => Promise<StudyCodeRunOutcome>),
}));

vi.mock('../components/StudyCodeMirrorEditor', async () => {
  const React = await import('react');
  return {
    default: (props: {
      value: string;
      onChange: (value: string) => void;
      label: string;
    }) =>
      React.createElement('textarea', {
        'aria-label': props.label,
        value: props.value,
        onChange: (event: { target: { value: string } }) =>
          props.onChange(event.target.value),
      }),
  };
});

vi.mock('../lib/study/coding/runner', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../lib/study/coding/runner')
  >();
  return {
    ...actual,
    createStudyCodeRunner: () => ({
      run: (request: StudyCodeRunRequest, options?: StudyCodeRunOptions) => {
        runnerHarness.calls.push({ request, options });
        if (!runnerHarness.runImpl) {
          return Promise.reject(new Error('No fake runner configured.'));
        }
        return runnerHarness.runImpl(request, options);
      },
      createSession: () => {
        throw new Error('Not used in workspace tests.');
      },
      dispose: () => undefined,
    }),
  };
});

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function assessmentFixture(): StudyAssessment {
  const coding: StudyCodingQuestion = {
    id: 'q1',
    type: 'coding',
    language: 'typescript',
    title: 'Uppercase the input',
    prompt: 'Read one line and print it in uppercase.',
    starterCode: 'const input = "";\n',
    referenceSolution: 'console.log(input.trim().toUpperCase());',
    tests: [
      {
        id: 'q1-t1',
        name: 'Sample lowercase',
        hidden: false,
        input: 'hello\n',
        expectedOutput: 'HELLO\n',
      },
      {
        id: 'q1-t2',
        name: 'Hidden mixed case',
        hidden: true,
        input: 'MiXeD\n',
        expectedOutput: 'MIXED\n',
      },
    ],
    explanation: 'Normalize case with toUpperCase after trimming.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Typed Functions',
      paragraphId: 'c1p2',
      excerpt: 'console.log',
    },
  };
  const objective: StudyMultipleChoiceQuestion = {
    id: 'q2',
    type: 'multiple-choice',
    prompt: 'What does the type annotation describe?',
    options: ['The expected value shape', 'The file name', 'The runtime speed'],
    correctOptionIndex: 0,
    explanation: 'Type annotations describe the shape of values.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Typed Functions',
      paragraphId: 'c1p1',
      excerpt: 'Typed records make function contracts explicit.',
    },
  };
  return {
    id: 'study-workspace',
    documentId: 'b-coding',
    contentHash: 'hash-b-coding',
    scope: 'chapter',
    targetChapterId: 'c1',
    targetChapterTitle: 'Typed Functions',
    questions: [coding, objective],
    generator: { providerBaseUrl: 'https://mock.test/v1', model: 'mock-model' },
    generatorVersion: 'study-foundation-3',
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

describe('StudyPage coding workspace', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(async () => {
    await resetGooshDb();
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
  });

  it('renders the coding workspace with public samples for a coding question', async () => {
    await putAssessment(assessmentFixture());
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    await act(async () => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/study/study-workspace'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/study/:assessmentId',
              element: createElement(StudyPage),
            }),
          ),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (container.querySelector('.study-coding-workspace')) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }

    expect(
      container.querySelector('.study-coding-workspace'),
      container.textContent ?? '',
    ).toBeTruthy();
    expect(container.textContent).toContain('Uppercase the input');
    expect(container.textContent).toContain('Read one line and print it in uppercase.');
    expect(container.textContent).toContain('TypeScript');
    expect(container.textContent).toContain('Sample lowercase');
    expect(container.textContent).not.toContain('Hidden mixed case');
    expect(container.textContent).not.toContain(
      'console.log(input.trim().toUpperCase());',
    );
    expect(container.textContent).not.toContain(
      'Normalize case with toUpperCase after trimming.',
    );
  });

  it('expands every solution automatically in submitted results', async () => {
    const coding: StudyCodingQuestion = {
      id: 'q1',
      type: 'coding',
      language: 'typescript',
      title: 'Uppercase the input',
      prompt: 'Read one line and print it in uppercase.',
      starterCode: 'const input = "";\n',
      referenceSolution: 'console.log(input.trim().toUpperCase());',
      tests: [
        {
          id: 'q1-t1',
          name: 'Sample lowercase',
          hidden: false,
          input: 'hello\n',
          expectedOutput: 'HELLO\n',
        },
      ],
      explanation: 'Normalize case with toUpperCase after trimming.',
      commonMistake: 'Forgetting to trim the input.',
      sourceAnchor: {
        chapterId: 'c1',
        chapterTitle: 'Typed Functions',
        paragraphId: 'c1p2',
        excerpt: 'console.log',
      },
    };
    const objective: StudyMultipleChoiceQuestion = {
      id: 'q2',
      type: 'multiple-choice',
      prompt: 'What does the type annotation describe?',
      options: ['The expected value shape', 'The file name', 'The runtime speed'],
      correctOptionIndex: 0,
      explanation: 'Type annotations describe the shape of values.',
      commonMistake: 'Mistaking types for runtime checks.',
      sourceAnchor: {
        chapterId: 'c1',
        chapterTitle: 'Typed Functions',
        paragraphId: 'c1p1',
        excerpt: 'Typed records make function contracts explicit.',
      },
    };
    const trueFalse: StudyTrueFalseQuestion = {
      id: 'q3',
      type: 'true-false',
      prompt: 'Type annotations describe the shape of values.',
      correctAnswer: true,
      explanation: 'Annotations document the expected value shape.',
      sourceAnchor: {
        chapterId: 'c1',
        chapterTitle: 'Typed Functions',
        paragraphId: 'c1p1',
        excerpt: 'Typed records make function contracts explicit.',
      },
    };
    const shortAnswer: StudyShortAnswerQuestion = {
      id: 'q4',
      type: 'short-answer',
      prompt: 'Why use a typed interface?',
      referenceAnswer: 'It wraps work in a reusable name.',
      keyPoints: ['Names a reusable block', 'Checks value shapes'],
      explanation: 'A short answer explanation.',
      sourceAnchor: {
        chapterId: 'c1',
        chapterTitle: 'Typed Functions',
        paragraphId: 'c1p1',
        excerpt: 'Typed records make function contracts explicit.',
      },
    };
    const assessment: StudyAssessment = {
      ...assessmentFixture(),
      id: 'study-results',
      questions: [coding, objective, trueFalse, shortAnswer],
    };
    let attempt = createStudyAttempt(assessment, { now: 1 });
    attempt = updateStudyAttemptAnswer(attempt, {
      questionId: 'q2',
      selectedOptionIndex: 0,
      trueFalseAnswer: null,
      shortAnswerText: '',
    }, 2);
    attempt = updateStudyAttemptAnswer(attempt, {
      questionId: 'q3',
      selectedOptionIndex: null,
      trueFalseAnswer: false,
      shortAnswerText: '',
    }, 3);
    const submitted = submitStudyAttempt(assessment, attempt, 4);
    await putAssessment(assessment);
    await putAssessmentAttempt(submitted);
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    await act(async () => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/study/study-results'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/study/:assessmentId',
              element: createElement(StudyPage),
            }),
          ),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    for (let attemptIndex = 0; attemptIndex < 25; attemptIndex += 1) {
      if (container.querySelector('.study-results')) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    const text = container.textContent ?? '';
    expect(container.querySelector('.study-results')).toBeTruthy();
    expect(text).toContain('mock-model');
    expect(text).toContain('https://mock.test/v1');
    expect(text).toContain('configured Study LLM');

    expect(text).toContain('Reference solution');
    expect(text).toContain('console.log(input.trim().toUpperCase());');
    expect(text).toContain('Normalize case with toUpperCase after trimming.');
    expect(text).toContain('Forgetting to trim the input.');
    expect(text).toContain('The expected value shape');
    expect(text).toContain('Type annotations describe the shape of values.');
    expect(text).toContain('Mistaking types for runtime checks.');
    expect(text).toContain('Annotations document the expected value shape.');
    expect(text).toContain('It wraps work in a reusable name.');
    expect(text).toContain('Names a reusable block');
    expect(text).toContain('A short answer explanation.');
    expect(text).toContain('Open this passage');
    expect(text).toContain('Not answered');

    expect(text).not.toContain('Explain answer');
    expect(text).not.toContain('Show reference answer');
    expect(text).not.toContain('Hide explanation');
    const buttonLabels = [
      ...container.querySelectorAll('button'),
    ].map((button) => button.textContent ?? '');
    expect(
      buttonLabels.some((label) => label.includes('Review my solution')),
    ).toBe(true);
    expect(buttonLabels.some((label) => label.includes('Get feedback'))).toBe(
      true,
    );
    expect(
      container.querySelectorAll('.study-solution-title').length,
    ).toBeGreaterThanOrEqual(4);
  });

  it('renders the extended-response editor for a long-answer question', async () => {
    const longAnswer: StudyLongAnswerQuestion = {
      id: 'q-long-editor',
      type: 'long-answer',
      prompt: 'Explain how evidence supports an argument and note one limitation.',
      referenceAnswer:
        'Evidence supports an argument when it is relevant, sufficient, and reliable.',
      keyPoints: [
        'States relevance',
        'States sufficiency',
        'Notes reliability',
      ],
      explanation: 'The chapter defines strong evidence through these criteria.',
      sourceAnchor: {
        chapterId: 'c1',
        chapterTitle: 'Typed Functions',
        paragraphId: 'c1p1',
        excerpt: 'Typed records make function contracts explicit.',
      },
    };
    const assessment: StudyAssessment = {
      ...assessmentFixture(),
      id: 'study-long-editor',
      questions: [longAnswer],
    };
    await putAssessment(assessment);
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    await act(async () => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/study/study-long-editor'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/study/:assessmentId',
              element: createElement(StudyPage),
            }),
          ),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (container.querySelector('.study-question')) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    const textarea = container.querySelector<HTMLTextAreaElement>(
      '.study-question textarea',
    );
    expect(textarea).toBeTruthy();
    expect(textarea?.getAttribute('rows')).toBe('12');
    expect(textarea?.getAttribute('placeholder')).toBe('Write your response…');
    expect(container.textContent).toContain(
      'Write an extended response in your own words.',
    );
    expect(container.textContent).toContain(
      'Explain how evidence supports an argument and note one limitation.',
    );
  });

  it('shows the reference answer and rubric for a submitted long answer', async () => {
    const longAnswer: StudyLongAnswerQuestion = {
      id: 'q-long-results',
      type: 'long-answer',
      prompt: 'Explain how evidence supports an argument and note one limitation.',
      referenceAnswer:
        'Evidence supports an argument when it is relevant, sufficient, and reliable.',
      keyPoints: [
        'States relevance',
        'States sufficiency',
        'Notes reliability',
        'Mentions counterexamples',
      ],
      explanation: 'The chapter defines strong evidence through these criteria.',
      sourceAnchor: {
        chapterId: 'c1',
        chapterTitle: 'Typed Functions',
        paragraphId: 'c1p1',
        excerpt: 'Typed records make function contracts explicit.',
      },
    };
    const assessment: StudyAssessment = {
      ...assessmentFixture(),
      id: 'study-long-results',
      questions: [longAnswer],
    };
    let attempt = createStudyAttempt(assessment, { now: 1 });
    attempt = updateStudyAttemptAnswer(
      attempt,
      {
        questionId: longAnswer.id,
        selectedOptionIndex: null,
        trueFalseAnswer: null,
        shortAnswerText:
          'Relevant and reliable evidence supports the claim, while a counterexample limits it.',
      },
      2,
    );
    const submitted = submitStudyAttempt(assessment, attempt, 3);
    await putAssessment(assessment);
    await putAssessmentAttempt(submitted);
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    await act(async () => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/study/study-long-results'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/study/:assessmentId',
              element: createElement(StudyPage),
            }),
          ),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    for (let attemptIndex = 0; attemptIndex < 25; attemptIndex += 1) {
      if (container.querySelector('.study-results')) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    const text = container.textContent ?? '';
    expect(container.querySelector('.study-results')).toBeTruthy();
    expect(text).toContain('Long answer');
    expect(text).toContain('One long answer is ready to review yourself.');
    expect(text).toContain(
      'Relevant and reliable evidence supports the claim, while a counterexample limits it.',
    );
    expect(text).toContain('Reference answer:');
    expect(text).toContain(
      'Evidence supports an argument when it is relevant, sufficient, and reliable.',
    );
    expect(text).toContain('Rubric / key points');
    expect(text).toContain('Mentions counterexamples');
    expect(text).toContain('Explanation:');
    expect(text).toContain('Get feedback');
    expect(text).toContain('Open this passage');
  });
});

function codingQuestionFixture(): StudyCodingQuestion {
  return {
    id: 'q1',
    type: 'coding',
    language: 'typescript',
    title: 'Uppercase the input',
    prompt: 'Read one line and print it in uppercase.',
    starterCode: 'const input = "";\n',
    referenceSolution: 'console.log(input.trim().toUpperCase());',
    tests: [
      {
        id: 'q1-t1',
        name: 'Sample lowercase',
        hidden: false,
        input: 'hello\n',
        expectedOutput: 'HELLO\n',
      },
      {
        id: 'q1-t2',
        name: 'Hidden mixed case',
        hidden: true,
        input: 'MiXeD\n',
        expectedOutput: 'MIXED\n',
      },
    ],
    explanation: 'Normalize case with toUpperCase after trimming.',
    commonMistake: 'Forgetting to trim the input.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Typed Functions',
      paragraphId: 'c1p2',
      excerpt: 'console.log',
    },
  };
}

function sqlQuestionFixture(): StudyCodingQuestion {
  return {
    id: 'q-sql',
    type: 'coding',
    language: 'sql',
    title: 'Summarizing Population by State',
    prompt: 'Write a SQLite query that returns `state` and `total_population`.',
    starterCode: '-- Write one SQLite query here\n',
    referenceSolution:
      'SELECT state, total_population FROM city_populations ORDER BY state;',
    tests: [{ id: 'q-sql-t1', name: 'Sample', hidden: false }],
    sql: {
      schemaSql:
        "CREATE TABLE city_populations (state TEXT, total_population INTEGER);\nINSERT INTO city_populations VALUES ('NY', 8);",
      referenceQuery:
        'SELECT state, total_population FROM city_populations ORDER BY state;',
    },
    explanation: 'Select both required columns from the table.',
    commonMistake: 'Returning every column instead of the two requested.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Tables',
      paragraphId: 'c1p1',
      excerpt: 'city_populations',
    },
  };
}

function sqlInspectionFixture(): SqlInspectionSnapshot {
  return {
    loading: false,
    error: null,
    data: {
      preview: {
        tables: [
          {
            name: 'city_populations',
            columns: [
              { name: 'state', type: 'TEXT' },
              { name: 'total_population', type: 'INTEGER' },
            ],
            rowCount: 200,
            sampleRows: [
              ['NY', 8],
              ['CA', 39],
            ],
            truncated: true,
          },
        ],
      },
      expected: {
        columns: ['state', 'total_population'],
        rows: [
          ['NY', 8],
          ['CA', 39],
        ],
        truncated: false,
      },
    },
  };
}

function submittedResultFixture(
  question: StudyCodingQuestion,
  passed = true,
): StudyCodingResult {
  return {
    questionId: question.id,
    language: question.language,
    passed,
    results: question.tests.map((test) => ({
      testId: test.id,
      name: test.name,
      hidden: test.hidden,
      passed,
      stdout: passed ? test.expectedOutput ?? '' : 'wrong',
      stderr: '',
      input: test.input ?? '',
      expectedOutput: test.expectedOutput ?? '',
      durationMs: 2,
    })),
    ranAt: 10,
  };
}

function fakeOutcome(request: StudyCodeRunRequest): StudyCodeRunOutcome {
  return {
    language: request.language,
    passed: true,
    results: request.tests.map((test) => ({
      testId: test.id,
      name: test.name,
      hidden: test.hidden,
      passed: true,
      stdout: test.expectedOutput ?? '',
      stderr: '',
      input: test.input ?? '',
      expectedOutput: test.expectedOutput ?? '',
      durationMs: 1,
      ...(request.language === 'sql'
        ? { columns: ['x'], rows: [[1]] }
        : {}),
    })),
  };
}

describe('Study coding workspace redesign', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(async () => {
    await resetGooshDb();
    runnerHarness.calls = [];
    runnerHarness.runImpl = null;
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
  });

  async function flush(ms = 20) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, ms);
      await promise;
    });
  }

  async function waitFor(predicate: () => boolean, label = 'condition') {
    for (let index = 0; index < 50; index += 1) {
      if (predicate()) return;
      await flush();
    }
    throw new Error(
      `Timed out waiting for ${label}. Text: ${container.textContent ?? ''}`,
    );
  }

  function mount(element: ReactElement) {
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    act(() => {
      mounted.render(element);
    });
    return mounted;
  }

  function buttonByText(label: string): HTMLButtonElement | undefined {
    return [...container.querySelectorAll('button')].find(
      (button) => (button.textContent ?? '').replace(/\s+/g, ' ').trim() === label,
    ) as HTMLButtonElement | undefined;
  }

  async function clickButton(label: string) {
    const button = buttonByText(label);
    expect(button, `button “${label}” in: ${container.textContent}`).toBeTruthy();
    await act(async () => {
      button!.click();
    });
    await flush();
  }

  async function typeCode(value: string) {
    const textarea = container.querySelector(
      'textarea[aria-label^="Code answer"]',
    ) as HTMLTextAreaElement | null;
    expect(textarea, 'code editor textarea').toBeTruthy();
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )?.set;
    await act(async () => {
      setter?.call(textarea, value);
      textarea!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
  }

  function workspaceProps(
    question: StudyCodingQuestion,
    overrides: Partial<StudyCodingWorkspaceProps> = {},
  ): StudyCodingWorkspaceProps {
    return {
      question,
      documentId: 'b-coding',
      codeText: question.starterCode,
      onChangeCode: vi.fn(),
      preview: null,
      submitted: null,
      running: false,
      progressMessage: null,
      runError: null,
      onRunSample: vi.fn(),
      onSubmitQuestion: vi.fn(),
      onCancelRun: vi.fn(),
      questionNumber: 1,
      questionTotal: 2,
      canPrevious: false,
      canNext: true,
      onPrevious: vi.fn(),
      onNext: vi.fn(),
      isLastQuestion: false,
      onSubmitCheck: vi.fn(),
      ...overrides,
    };
  }

  async function renderAssessment(assessment: StudyAssessment) {
    await putAssessment(assessment);
    mount(
      <MemoryRouter initialEntries={[`/study/${assessment.id}`]}>
        <Routes>
          <Route
            path="/study/:assessmentId"
            element={<StudyPage />}
          />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(
      () =>
        container.querySelector('.study-coding-workspace') !== null &&
        container.querySelector('textarea[aria-label^="Code answer"]') !== null,
      'coding workspace and editor',
    );
  }

  it('removes tabs and plain-text toggles and shows example input and expected output', async () => {
    mount(
      <StudyCodingWorkspace
        {...workspaceProps(codingQuestionFixture())}
      />,
    );
    await waitFor(
      () => container.querySelector('textarea[aria-label^="Code answer"]') !== null,
      'editor',
    );
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.querySelector('[role="tab"]')).toBeNull();
    expect(container.textContent).not.toContain('Notebook');
    expect(buttonByText('Plain text editor')).toBeUndefined();
    expect(buttonByText('Use syntax editor')).toBeUndefined();
    expect(container.textContent).toContain('Write TypeScript');
    expect(container.textContent).toContain('Input');
    expect(container.textContent).toContain('Expected output');
    expect(container.textContent).toContain('hello');
    expect(container.textContent).toContain('HELLO');
    expect(container.textContent).not.toContain('Hidden mixed case');
    expect(container.textContent).toContain('1 / 2');
    expect(buttonByText('Previous')).toBeTruthy();
    expect(buttonByText('Next')).toBeTruthy();
    expect(buttonByText('Format')).toBeTruthy();
    expect(buttonByText('Reset')).toBeTruthy();
    expect(buttonByText('Run')).toBeTruthy();
    expect(buttonByText('Submit')).toBeTruthy();
  });

  it('shows SQLite tables, expected output, and a collapsed schema by default', async () => {
    mount(
      <StudyCodingWorkspace
        {...workspaceProps(sqlQuestionFixture(), {
          sqlInspection: sqlInspectionFixture(),
        })}
      />,
    );
    await flush();
    expect(container.textContent).toContain('Write SQL');
    expect(container.textContent).toContain('SQLite');
    expect(container.textContent).toContain('200 rows');
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.textContent).not.toContain('Notebook');
    expect(buttonByText('Plain text editor')).toBeUndefined();

    expect(
      container.querySelector('table[aria-label="Expected SQL output"]'),
    ).toBeTruthy();
    expect(container.textContent).toContain('total_population');
    await clickButton('Expected output');
    expect(
      container.querySelector('table[aria-label="Expected SQL output"]'),
    ).toBeNull();
    expect(buttonByText('Expected output')?.getAttribute('aria-expanded')).toBe(
      'false',
    );
    await clickButton('Expected output');
    expect(
      container.querySelector('table[aria-label="Expected SQL output"]'),
    ).toBeTruthy();

    const tableToggle = container.querySelector(
      '.study-coding-table-toggle',
    ) as HTMLButtonElement;
    expect(tableToggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      tableToggle.click();
    });
    expect(tableToggle.getAttribute('aria-expanded')).toBe('true');
    const detail = container.querySelector('.study-coding-table-detail');
    expect(detail?.textContent).toContain('state');
    expect(detail?.textContent).toContain('TEXT');
    expect(detail?.textContent).toContain('NY');
    expect(detail?.textContent).toContain('Showing 2 of 200 rows.');

    expect(buttonByText('Show database schema')).toBeTruthy();
    expect(
      buttonByText('Show database schema')?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(container.textContent).not.toContain('CREATE TABLE city_populations');
    expect(container.textContent).toContain('fresh in-memory copy');
    await clickButton('Show database schema');
    expect(container.textContent).toContain('CREATE TABLE city_populations');
    expect(buttonByText('Hide schema')?.getAttribute('aria-expanded')).toBe('true');
    await clickButton('Hide schema');
    expect(container.textContent).not.toContain('CREATE TABLE city_populations');
  });

  it('shows the solution toggle only after submit and resets when the result clears', async () => {
    const question = codingQuestionFixture();
    const mounted = mount(
      <MemoryRouter>
        <StudyCodingWorkspace {...workspaceProps(question)} />
      </MemoryRouter>,
    );
    await waitFor(
      () => container.querySelector('textarea[aria-label^="Code answer"]') !== null,
      'editor',
    );
    expect(buttonByText('Solution')).toBeUndefined();
    expect(container.textContent).not.toContain(question.referenceSolution);
    expect(container.textContent).not.toContain('SOLVED');

    act(() => {
      mounted.render(
        <MemoryRouter>
          <StudyCodingWorkspace
            {...workspaceProps(question, {
              submitted: submittedResultFixture(question),
            })}
          />
        </MemoryRouter>,
      );
    });
    await flush();
    expect(container.textContent).toContain('SOLVED');
    expect(container.textContent).toContain('2/2 tests');
    expect(buttonByText('Solution')).toBeTruthy();
    await clickButton('Solution');
    expect(container.textContent).toContain('Reference solution');
    expect(container.textContent).toContain(question.referenceSolution);
    expect(container.textContent).toContain(question.explanation);
    expect(container.textContent).toContain('Forgetting to trim the input.');
    expect(container.textContent).toContain('Open this passage');

    await clickButton('Your work');
    expect(container.textContent).not.toContain(question.referenceSolution);

    await clickButton('Solution');
    act(() => {
      mounted.render(
        <MemoryRouter>
          <StudyCodingWorkspace
            {...workspaceProps(question, { submitted: null })}
          />
        </MemoryRouter>,
      );
    });
    await flush();
    expect(container.textContent).not.toContain('SOLVED');
    expect(buttonByText('Solution')).toBeUndefined();
    expect(container.textContent).not.toContain(question.referenceSolution);
  });

  it('formats code in place, reports failures, and disables while empty or running', async () => {
    const question = codingQuestionFixture();
    const onChangeCode = vi.fn();
    const mounted = mount(
      <StudyCodingWorkspace
        {...workspaceProps(question, {
          codeText: 'const x={a:1};',
          onChangeCode,
        })}
      />,
    );
    await waitFor(
      () => container.querySelector('textarea[aria-label^="Code answer"]') !== null,
      'editor',
    );
    expect((buttonByText('Format') as HTMLButtonElement).disabled).toBe(false);
    await clickButton('Format');
    await waitFor(
      () => onChangeCode.mock.calls.length > 0,
      'formatting to apply',
    );
    expect(onChangeCode).toHaveBeenCalledWith('const x = { a: 1 };\n');

    onChangeCode.mockClear();
    act(() => {
      mounted.render(
        <StudyCodingWorkspace
          {...workspaceProps(question, {
            codeText: 'const = ;',
            onChangeCode,
          })}
        />,
      );
    });
    await flush();
    await clickButton('Format');
    await waitFor(
      () => container.textContent?.includes('Could not format:') ?? false,
      'formatter error',
    );
    expect(onChangeCode).not.toHaveBeenCalled();

    act(() => {
      mounted.render(
        <StudyCodingWorkspace
          {...workspaceProps(question, { codeText: '   ', onChangeCode })}
        />,
      );
    });
    await flush();
    expect((buttonByText('Format') as HTMLButtonElement).disabled).toBe(true);

    act(() => {
      mounted.render(
        <StudyCodingWorkspace
          {...workspaceProps(question, {
            codeText: 'const x = 1;',
            running: true,
            onChangeCode,
          })}
        />,
      );
    });
    await flush();
    expect((buttonByText('Format') as HTMLButtonElement).disabled).toBe(true);
  });

  it('runs public samples, submits all tests per question, and invalidates on edit', async () => {
    runnerHarness.runImpl = async (request) => fakeOutcome(request);
    await renderAssessment(assessmentFixture());

    await typeCode('console.log(input.trim().toUpperCase());\n');
    await clickButton('Run');
    await waitFor(
      () => container.textContent?.includes('1 of 1 sample test passed.') ?? false,
      'sample result',
    );
    expect(runnerHarness.calls).toHaveLength(1);
    expect(runnerHarness.calls[0].request.tests.map((test) => test.hidden)).toEqual([
      false,
    ]);
    expect(container.textContent).toContain('1/1 sample');
    expect(container.textContent).not.toContain('SOLVED');
    expect(buttonByText('Solution')).toBeUndefined();

    await clickButton('Submit');
    await waitFor(
      () => container.textContent?.includes('SOLVED') ?? false,
      'solved status',
    );
    expect(runnerHarness.calls).toHaveLength(2);
    expect(runnerHarness.calls[1].request.tests.map((test) => test.hidden)).toEqual([
      false,
      true,
    ]);
    expect(container.textContent).toContain('2 of 2 tests passed.');
    expect(buttonByText('Solution')).toBeTruthy();

    const attempts = await listAttemptsForAssessment('study-workspace');
    expect(attempts[0]?.codingResults?.q1?.passed).toBe(true);
    expect(attempts[0]?.codingResults?.q1?.results).toHaveLength(2);

    await typeCode('console.log("changed");\n');
    await waitFor(
      () => !(container.textContent?.includes('SOLVED') ?? false),
      'solved status to clear',
    );
    await flush(220);
    expect(buttonByText('Solution')).toBeUndefined();
    expect(container.textContent).not.toContain('2 of 2 tests passed.');
    const cleared = await listAttemptsForAssessment('study-workspace');
    expect(cleared[0]?.codingResults?.q1).toBeUndefined();
    expect(cleared[0]?.answers.q1?.codeText).toBe('console.log("changed");\n');
  });

  it('keeps the final Submit answers flow and shows solutions on the results page', async () => {
    runnerHarness.runImpl = async (request) => fakeOutcome(request);
    const question = codingQuestionFixture();
    const assessment: StudyAssessment = {
      ...assessmentFixture(),
      id: 'study-single-coding',
      questions: [question],
    };
    await renderAssessment(assessment);
    await typeCode('console.log(input.trim().toUpperCase());\n');
    await clickButton('Submit answers');
    await waitFor(
      () => container.querySelector('.study-results') !== null,
      'results page',
    );
    expect(runnerHarness.calls[0].request.tests).toHaveLength(2);
    expect(container.textContent).toContain('Reference solution');
    expect(container.textContent).toContain(question.referenceSolution);
    expect(container.textContent).toContain('1 of 1 hands-on solved.');
    const attempts = await listAttemptsForAssessment('study-single-coding');
    expect(attempts[0]?.status).toBe('submitted');
    const reloaded = await getAssessmentAttempt(attempts[0].id);
    expect(reloaded?.codingResults?.q1?.passed).toBe(true);
  });
});
