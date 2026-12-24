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
} from '../types';
import { StudyPage } from '../pages/StudyPage';
import { putAssessment, resetGooshDb } from '../lib/storage';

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
  });
});
