// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  StudyAssessment,
  StudyCodingQuestion,
  StudyLongAnswerQuestion,
  StudyMultipleChoiceQuestion,
  StudyShortAnswerQuestion,
  StudyTrueFalseQuestion,
} from '../types';
import { ReviewPage } from '../pages/ReviewPage';
import { StudyPage } from '../pages/StudyPage';
import { ReviewDueCard } from '../components/ReviewDueCard';
import {
  DEFAULT_REVIEW_EASE,
  formatReviewDueLabel,
  studyReviewTopicLabel,
  type StudyReviewCard,
} from '../lib/study/srs';
import {
  getReviewCard,
  listReviewCards,
  listReviewEvents,
  putAssessment,
  putReviewCard,
  resetGooshDb,
} from '../lib/storage';
import type {
  StudyCodeRunOptions,
  StudyCodeRunOutcome,
  StudyCodeRunRequest,
} from '../lib/study/coding/protocol';

const runnerHarness = vi.hoisted(() => ({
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
        if (!runnerHarness.runImpl) {
          return Promise.reject(new Error('No fake runner configured.'));
        }
        return runnerHarness.runImpl(request, options);
      },
      createSession: () => {
        throw new Error('Not used in review tests.');
      },
      dispose: () => undefined,
    }),
  };
});

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 3, 2, 10, 0, 0);

function multipleChoice(overrides: Partial<StudyMultipleChoiceQuestion> = {}): StudyMultipleChoiceQuestion {
  return {
    id: 'q-mc',
    type: 'multiple-choice',
    prompt: 'Which keyword declares a block-scoped binding?',
    options: ['var', 'let', 'function'],
    correctOptionIndex: 1,
    explanation: 'let and const are block scoped.',
    commonMistake: 'Choosing var for block scope.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Core Bindings',
      paragraphId: 'p1',
      excerpt: 'Use let for block-scoped bindings.',
    },
    ...overrides,
  };
}

function trueFalse(): StudyTrueFalseQuestion {
  return {
    id: 'q-tf',
    type: 'true-false',
    prompt: 'const bindings can be reassigned.',
    correctAnswer: false,
    explanation: 'const bindings cannot be reassigned.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Core Bindings',
      paragraphId: 'p2',
      excerpt: 'const prevents reassignment.',
    },
  };
}

function shortAnswer(): StudyShortAnswerQuestion {
  return {
    id: 'q-short',
    type: 'short-answer',
    prompt: 'What does TDZ stand for?',
    referenceAnswer: 'Temporal Dead Zone',
    keyPoints: ['Temporal Dead Zone'],
    explanation: 'let and const are in a temporal dead zone until initialized.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Core Bindings',
      paragraphId: 'p3',
      excerpt: 'Temporal Dead Zone.',
    },
  };
}

function longAnswer(): StudyLongAnswerQuestion {
  return {
    id: 'q-long',
    type: 'long-answer',
    prompt: 'Explain hoisting for var versus let.',
    referenceAnswer:
      'var is hoisted and initialized undefined; let is hoisted but uninitialized.',
    keyPoints: ['var hoisted with undefined', 'let in TDZ'],
    explanation: 'Hoisting depends on the declaration kind.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Core Bindings',
      paragraphId: 'p4',
      excerpt: 'var versus let hoisting.',
    },
  };
}

function coding(overrides: Partial<StudyCodingQuestion> = {}): StudyCodingQuestion {
  return {
    id: 'q-code',
    type: 'coding',
    language: 'typescript',
    title: 'Uppercase input',
    prompt: 'Read one line and print it in uppercase.',
    starterCode: 'const input = "";\n',
    referenceSolution: 'console.log(input.trim().toUpperCase());',
    tests: [
      {
        id: 'q-code-t1',
        name: 'Sample lowercase',
        hidden: false,
        input: 'hello\n',
        expectedOutput: 'HELLO\n',
      },
      {
        id: 'q-code-t2',
        name: 'Hidden mixed case',
        hidden: true,
        input: 'MiXeD\n',
        expectedOutput: 'MIXED\n',
      },
    ],
    explanation: 'Normalize case with toUpperCase after trimming.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Core Bindings',
      paragraphId: 'p5',
      excerpt: 'Strings can change case.',
    },
    ...overrides,
  };
}

function makeCard(
  question: StudyReviewCard['question'],
  overrides: Partial<StudyReviewCard> = {},
): StudyReviewCard {
  const language = question.type === 'coding' ? question.language : undefined;
  return {
    id: `review:assessment-1:${question.id}`,
    documentId: 'book-1',
    assessmentId: 'assessment-1',
    questionId: question.id,
    chapterId: question.sourceAnchor.chapterId,
    chapterTitle: question.sourceAnchor.chapterTitle,
    topicLabel: studyReviewTopicLabel({
      chapterTitle: question.sourceAnchor.chapterTitle,
      questionType: question.type,
      ...(language ? { language } : {}),
    }),
    questionType: question.type,
    ...(language ? { language } : {}),
    question,
    state: 'new',
    dueAt: NOW - 1000,
    intervalDays: 0,
    ease: DEFAULT_REVIEW_EASE,
    repetitions: 0,
    lapses: 0,
    lastReviewedAt: null,
    createdAt: NOW - DAY,
    updatedAt: NOW - DAY,
    ...overrides,
  };
}

function outcomeFor(
  request: StudyCodeRunRequest,
  passed: boolean,
): StudyCodeRunOutcome {
  return {
    language: request.language,
    passed,
    results: request.tests.map((test) => ({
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
  };
}

let container: HTMLDivElement;
let root: Root | null = null;

function renderInRouter(element: ReactElement, path = '/review') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const mounted = root;
  act(() => {
    mounted.render(
      createElement(MemoryRouter, { initialEntries: [path] }, element),
    );
  });
  return mounted;
}

async function flush(ms = 20) {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    await promise;
  });
}

async function waitFor(predicate: () => boolean, tries = 50) {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(`Timed out waiting. Current text: ${container?.textContent}`);
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...(container?.querySelectorAll('button') ?? [])].find(
    (button) =>
      (button.textContent ?? '').replace(/\s+/g, ' ').trim() === text,
  ) as HTMLButtonElement | undefined;
}

async function clickButton(text: string) {
  const button = buttonByText(text);
  expect(button, `button “${text}” in: ${container.textContent}`).toBeTruthy();
  await act(async () => {
    button!.click();
  });
  await flush();
}

async function chooseRadio(text: string) {
  const label = [...container.querySelectorAll('label')].find(
    (item) => (item.textContent ?? '').trim() === text,
  );
  expect(label, `radio “${text}”`).toBeTruthy();
  const input = label!.querySelector<HTMLInputElement>('input[type="radio"]');
  expect(input).toBeTruthy();
  await act(async () => {
    input!.click();
  });
  await flush();
}

async function typeInto(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value',
  )?.set;
  await act(async () => {
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();
}

async function clickRating(rating: 'again' | 'hard' | 'good' | 'easy') {
  const button = container.querySelector<HTMLButtonElement>(
    `.review-rating-${rating}`,
  );
  expect(button, `rating ${rating} in: ${container.textContent}`).toBeTruthy();
  await act(async () => {
    button!.click();
  });
  await flush();
}

function unmount() {
  if (root) {
    const mounted = root;
    root = null;
    act(() => mounted.unmount());
  }
  container?.remove();
}

beforeEach(async () => {
  await resetGooshDb();
  runnerHarness.runImpl = null;
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  unmount();
  vi.restoreAllMocks();
});

describe('Review page session flow', () => {
  it('reveals a multiple-choice answer, schedules Good, and shows summary plus caught-up state after reload', async () => {
    const card = makeCard(multipleChoice(), {
      state: 'review',
      intervalDays: 2,
      dueAt: NOW - 1000,
      repetitions: 3,
    });
    await putReviewCard(card);
    renderInRouter(createElement(ReviewPage));

    await waitFor(() =>
      (container.textContent ?? '').includes(
        'Which keyword declares a block-scoped binding?',
      ),
    );
    expect(container.textContent).toContain('Question 1 of 1');
    expect(container.textContent).toContain(
      'Core Bindings · Multiple choice',
    );
    const showAnswer = buttonByText('Show answer')!;
    expect(showAnswer).toBeTruthy();
    expect(showAnswer.disabled).toBe(true);
    expect(container.querySelector('.review-rating-button')).toBeNull();

    await chooseRadio('let');
    expect(showAnswer.disabled).toBe(false);
    await clickButton('Show answer');

    expect(container.textContent).toContain('Correct answer: let');
    expect(container.textContent).toContain(
      'Explanation: let and const are block scoped.',
    );
    expect(container.textContent).toContain(
      'Common mistake: Choosing var for block scope.',
    );
    expect(container.textContent).toContain('Your answer: let');
    expect(container.querySelector('.review-rating-good')?.textContent).toContain(
      'in 5 days',
    );
    expect(container.querySelector('.review-rating-easy')?.textContent).toContain(
      'in 7 days',
    );

    await clickRating('good');
    await waitFor(() =>
      (container.textContent ?? '').includes('You reviewed 1 question.'),
    );
    expect(container.textContent).toContain('Next review in 5 days.');
    const stats = [...container.querySelectorAll('.review-summary-stat')].map(
      (stat) => (stat.textContent ?? '').replace(/\s+/g, ' ').trim(),
    );
    expect(stats).toEqual([
      'Again0',
      'Hard0',
      'Good1',
      'Easy0',
    ]);

    const stored = await getReviewCard(card.id);
    expect(stored).toMatchObject({
      state: 'review',
      intervalDays: 5,
      dueAt: NOW + 5 * DAY,
      repetitions: 4,
      ease: 2.5,
      lastReviewedAt: NOW,
    });
    const events = await listReviewEvents({ cardId: card.id });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      rating: 'good',
      previousState: 'review',
      nextState: 'review',
      previousIntervalDays: 2,
      nextIntervalDays: 5,
      reviewDurationMs: 0,
    });

    unmount();
    renderInRouter(createElement(ReviewPage));
    await waitFor(() =>
      (container.textContent ?? '').includes('All caught up'),
    );
    expect(container.textContent).toContain(
      'Nothing is due right now. Next due in 5 days.',
    );
    expect(container.querySelector('.review-rating-button')).toBeNull();
  });

  it('handles true/false questions and schedules Again into relearning', async () => {
    const card = makeCard(trueFalse(), {
      state: 'review',
      intervalDays: 2,
      dueAt: NOW - 1000,
      repetitions: 2,
      lapses: 1,
    });
    await putReviewCard(card);
    renderInRouter(createElement(ReviewPage));
    await waitFor(() =>
      (container.textContent ?? '').includes('const bindings can be reassigned.'),
    );

    await chooseRadio('False');
    await clickButton('Show answer');
    expect(container.textContent).toContain('Correct answer: False');
    expect(container.textContent).toContain(
      'Explanation: const bindings cannot be reassigned.',
    );
    expect(container.querySelector('.review-rating-again')?.textContent).toContain(
      'in 10 minutes',
    );
    await clickRating('again');
    await waitFor(() =>
      (container.textContent ?? '').includes('You reviewed 1 question.'),
    );
    const stored = await getReviewCard(card.id);
    expect(stored).toMatchObject({
      state: 'relearning',
      intervalDays: 0,
      lapses: 2,
      repetitions: 0,
      dueAt: NOW + 10 * 60_000,
      ease: 2.3,
    });
    expect((await listReviewEvents({ cardId: card.id }))[0]).toMatchObject({
      rating: 'again',
      previousState: 'review',
      nextState: 'relearning',
      previousIntervalDays: 2,
      nextIntervalDays: 0,
    });
  });

  it('supports short-answer and long-answer text input with reference answers', async () => {
    const short = makeCard(shortAnswer(), {
      id: 'review:assessment-1:q-short',
      dueAt: NOW - 2000,
      createdAt: NOW - 2000,
    });
    const long = makeCard(longAnswer(), {
      id: 'review:assessment-1:q-long',
      dueAt: NOW - 2000,
      createdAt: NOW - 1000,
    });
    await putReviewCard(short);
    await putReviewCard(long);
    renderInRouter(createElement(ReviewPage));

    await waitFor(() =>
      (container.textContent ?? '').includes('What does TDZ stand for?'),
    );
    const shortInput = container.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(buttonByText('Show answer')!.disabled).toBe(true);
    await typeInto(shortInput, 'Temporal Dead Zone');
    expect(buttonByText('Show answer')!.disabled).toBe(false);
    await clickButton('Show answer');
    expect(container.textContent).toContain(
      'Reference answer: Temporal Dead Zone',
    );
    expect(container.textContent).toContain('Key points');
    await clickRating('hard');

    await waitFor(() =>
      (container.textContent ?? '').includes(
        'Explain hoisting for var versus let.',
      ),
    );
    expect(container.textContent).toContain('Question 2 of 2');
    const longInput = container.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(longInput.rows).toBe(12);
    await typeInto(longInput, 'var is hoisted; let stays in the TDZ.');
    await clickButton('Show answer');
    expect(container.textContent).toContain('Rubric / key points');
    expect(container.textContent).toContain('let in TDZ');
    await clickRating('easy');

    await waitFor(() =>
      (container.textContent ?? '').includes('You reviewed 2 questions.'),
    );
    expect((await getReviewCard(short.id))?.intervalDays).toBe(1);
    expect((await getReviewCard(long.id))?.intervalDays).toBe(4);
    const events = await listReviewEvents();
    expect(events.map((event) => event.rating).sort()).toEqual([
      'easy',
      'hard',
    ]);
  });

  it('keeps rated cards scheduled when a session is abandoned', async () => {
    const first = makeCard(multipleChoice({ id: 'q-first', prompt: 'First prompt?' }), {
      id: 'review:assessment-1:q-first',
      state: 'review',
      intervalDays: 2,
      dueAt: NOW - 2000,
      createdAt: NOW - 2000,
    });
    const second = makeCard(multipleChoice({ id: 'q-second', prompt: 'Second prompt?' }), {
      id: 'review:assessment-1:q-second',
      dueAt: NOW - 1000,
      createdAt: NOW - 1000,
    });
    await putReviewCard(first);
    await putReviewCard(second);
    renderInRouter(createElement(ReviewPage));

    await waitFor(() =>
      (container.textContent ?? '').includes('First prompt?'),
    );
    await chooseRadio('let');
    await clickButton('Show answer');
    await clickRating('hard');

    // Leave mid-session before rating the second card.
    unmount();
    expect(await getReviewCard(first.id)).toMatchObject({
      state: 'review',
      intervalDays: 2,
      dueAt: NOW + 2 * DAY,
    });
    expect((await getReviewCard(second.id))?.dueAt).toBe(NOW - 1000);
    expect((await listReviewEvents({ cardId: first.id })).length).toBe(1);

    renderInRouter(createElement(ReviewPage));
    await waitFor(() =>
      (container.textContent ?? '').includes('Second prompt?'),
    );
    expect(container.textContent).toContain('Question 1 of 1');
    expect(container.textContent).not.toContain('First prompt?');
  });

  it('shows the empty state with no cards and with a scheduled future card', async () => {
    renderInRouter(createElement(ReviewPage));
    await waitFor(() =>
      (container.textContent ?? '').includes('All caught up'),
    );
    expect(container.textContent).toContain('No review cards yet.');
    expect(container.querySelector('a[href="/library"]')).toBeTruthy();

    unmount();
    await putReviewCard(
      makeCard(multipleChoice(), {
        dueAt: NOW + 2 * DAY,
        createdAt: NOW,
      }),
    );
    renderInRouter(createElement(ReviewPage));
    await waitFor(() =>
      (container.textContent ?? '').includes('All caught up'),
    );
    expect(container.textContent).toContain('Next due in 2 days.');
  });

  it('reviews coding cards with workspace tests, solution reveal, and pass/fail suggestions', async () => {
    const failCard = makeCard(
      coding({
        id: 'q-fail',
        title: 'Fail task',
        prompt: 'Print uppercase for fail task.',
      }),
      {
        id: 'review:assessment-1:q-fail',
        state: 'review',
        intervalDays: 2,
        dueAt: NOW - 2000,
        createdAt: NOW - 2000,
      },
    );
    const passCard = makeCard(
      coding({
        id: 'q-pass',
        title: 'Pass task',
        prompt: 'Print uppercase for pass task.',
        referenceSolution: 'console.log("PASS");',
      }),
      {
        id: 'review:assessment-1:q-pass',
        state: 'review',
        intervalDays: 2,
        dueAt: NOW - 1000,
        createdAt: NOW - 1000,
      },
    );
    await putReviewCard(failCard);
    await putReviewCard(passCard);
    renderInRouter(createElement(ReviewPage));

    await waitFor(() =>
      (container.textContent ?? '').includes('Fail task'),
    );
    expect(container.querySelector('.study-coding-workspace')).toBeTruthy();
    expect(container.textContent).toContain('Sample lowercase');
    expect(container.textContent).toContain('HELLO');
    expect(container.textContent).not.toContain('Hidden mixed case');
    expect(container.textContent).not.toContain(
      'console.log(input.trim().toUpperCase());',
    );
    expect(container.querySelector('.review-rating-button')).toBeNull();

    runnerHarness.runImpl = async (request) => outcomeFor(request, false);
    await clickButton('Submit');
    await waitFor(() =>
      (container.textContent ?? '').includes('Reference solution'),
    );
    expect(container.textContent).toContain(
      'Not every test passed — Again fits.',
    );
    expect(
      container.querySelector('.review-rating-again')?.className,
    ).toContain('is-suggested');
    expect(
      container.querySelector('.review-rating-again')?.textContent,
    ).toContain('Suggested');
    await clickRating('again');

    await waitFor(() =>
      (container.textContent ?? '').includes('Pass task'),
    );
    runnerHarness.runImpl = async (request) => outcomeFor(request, true);
    await clickButton('Submit');
    await waitFor(() =>
      (container.textContent ?? '').includes('All tests passed — Good or Easy fits.'),
    );
    expect(
      container.querySelector('.review-rating-good')?.className,
    ).toContain('is-suggested');
    expect(container.textContent).toContain('console.log("PASS");');
    await clickRating('easy');

    await waitFor(() =>
      (container.textContent ?? '').includes('You reviewed 2 questions.'),
    );
    expect(await getReviewCard(failCard.id)).toMatchObject({
      state: 'relearning',
      lapses: 1,
      dueAt: NOW + 10 * 60_000,
    });
    expect(await getReviewCard(passCard.id)).toMatchObject({
      state: 'review',
      intervalDays: 7,
      dueAt: NOW + 7 * DAY,
      ease: 2.65,
    });
    const events = await listReviewEvents();
    expect(events.map((event) => event.rating).sort()).toEqual([
      'again',
      'easy',
    ]);
    expect(events.every((event) => event.questionType === 'coding')).toBe(true);
    expect(events.every((event) => event.language === 'typescript')).toBe(true);
  });
});

describe('Home review entry and chapter-check integration', () => {
  it('shows due counts or an all-caught-up next due time on Home', async () => {
    await putReviewCard(makeCard(multipleChoice(), { dueAt: NOW - 1000 }));
    renderInRouter(createElement(ReviewDueCard), '/');
    await waitFor(() =>
      (container.textContent ?? '').includes('1 question ready to review'),
    );
    const link = container.querySelector<HTMLAnchorElement>(
      'a[href="/review"]',
    )!;
    expect(link).toBeTruthy();
    expect(link.getAttribute('aria-label')).toBe('Review 1 due question');
    expect(link.textContent).toContain('Review 1 due');

    unmount();
    await resetGooshDb();
    await putReviewCard(
      makeCard(multipleChoice(), { dueAt: NOW + 2 * DAY, createdAt: NOW }),
    );
    renderInRouter(createElement(ReviewDueCard), '/');
    await waitFor(() =>
      (container.textContent ?? '').includes('All caught up'),
    );
    expect(container.textContent).toContain(
      `All caught up · Next due ${formatReviewDueLabel(NOW + 2 * DAY, NOW)}`,
    );
  });

  it('creates review cards and confirms when a chapter check is submitted', async () => {
    const question = trueFalse();
    const assessment: StudyAssessment = {
      id: 'assessment-submit',
      documentId: 'book-1',
      contentHash: 'hash-book-1',
      scope: 'chapter',
      targetChapterId: 'c1',
      targetChapterTitle: 'Core Bindings',
      questions: [question],
      generator: { providerBaseUrl: 'https://mock.test/v1', model: 'mock' },
      generatorVersion: 'study-test',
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
    await putAssessment(assessment);
    renderInRouter(
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/study/:assessmentId',
          element: createElement(StudyPage),
        }),
      ),
      '/study/assessment-submit',
    );
    await waitFor(() =>
      (container.textContent ?? '').includes(
        'const bindings can be reassigned.',
      ),
    );
    await chooseRadio('True');
    await clickButton('Submit answers');
    await waitFor(() =>
      (container.textContent ?? '').includes(
        'Added 1 question to your review queue.',
      ),
    );
    const cards = await listReviewCards({ assessmentId: 'assessment-submit' });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      questionId: 'q-tf',
      state: 'learning',
      dueAt: NOW,
    });
    expect(container.querySelector('a[href="/review"]')).toBeTruthy();
  });
});
