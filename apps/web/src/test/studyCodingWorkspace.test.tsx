// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  StudyAssessment,
  StudyCodingQuestion,
  StudyMultipleChoiceQuestion,
  StudyShortAnswerQuestion,
  StudyTrueFalseQuestion,
} from '../types';
import { StudyPage } from '../pages/StudyPage';
import {
  createStudyAttempt,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
} from '../lib/study/grading';
import {
  putAssessment,
  putAssessmentAttempt,
  resetGooshDb,
} from '../lib/storage';

vi.mock('../components/StudyCodeMirrorEditor', () => ({
  default: () => null,
}));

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
    bookId: 'b-coding',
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
});
