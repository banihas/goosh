import { describe, expect, it } from 'vitest';
import type {
  StudyAssessment,
  StudyAttempt,
  StudyCodingQuestion,
  StudyLongAnswerQuestion,
  StudyMultipleChoiceQuestion,
  StudyShortAnswerQuestion,
  StudyTrueFalseQuestion,
} from '../types';
import {
  createStudyAttempt,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
  withCodingResults,
} from '../lib/study/grading';
import {
  AGAIN_STEP_MINUTES,
  DEFAULT_REVIEW_EASE,
  EASY_FIRST_INTERVAL_DAYS,
  GOOD_FIRST_INTERVAL_DAYS,
  HARD_FIRST_INTERVAL_DAYS,
  MAX_REVIEW_EASE,
  MIN_REVIEW_EASE,
  RATING_ORDER,
  REVIEW_DAY_MS,
  REVIEW_MINUTE_MS,
  buildReviewCards,
  createReviewEvent,
  formatReviewDueLabel,
  reviewCardId,
  reviewRatingLabel,
  reviewRatingOptions,
  scheduleReview,
  studyReviewTopicLabel,
  summarizeReviewCards,
  type StudyReviewCard,
} from '../lib/study/srs';

const NOW = Date.UTC(2026, 0, 10, 12, 0, 0);

function multipleChoice(): StudyMultipleChoiceQuestion {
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
    referenceAnswer: 'var is hoisted and initialized undefined; let is hoisted but uninitialized.',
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
    prompt: 'Print the input in uppercase.',
    starterCode: 'console.log(input);',
    referenceSolution: 'console.log(input.trim().toUpperCase());',
    tests: [
      {
        id: 'q-code-t1',
        name: 'Lowercase',
        hidden: false,
        input: 'hi\n',
        expectedOutput: 'HI\n',
      },
      {
        id: 'q-code-t2',
        name: 'Hidden mixed case',
        hidden: true,
        input: 'MiXeD\n',
        expectedOutput: 'MIXED\n',
      },
    ],
    explanation: 'Use toUpperCase after trimming.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Core Bindings',
      paragraphId: 'p5',
      excerpt: 'Strings can change case.',
    },
    ...overrides,
  };
}

function assessment(
  questions: StudyAssessment['questions'] = [
    multipleChoice(),
    trueFalse(),
    shortAnswer(),
    longAnswer(),
    coding(),
  ],
  overrides: Partial<StudyAssessment> = {},
): StudyAssessment {
  return {
    id: 'assessment-1',
    documentId: 'book-1',
    contentHash: 'hash-book-1',
    scope: 'chapter',
    targetChapterId: 'c1',
    targetChapterTitle: 'Core Bindings',
    questions,
    generator: { providerBaseUrl: 'https://mock.test/v1', model: 'mock-model' },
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
    ...overrides,
  };
}

function draft(questionId: string, patch: Record<string, unknown>) {
  return {
    questionId,
    selectedOptionIndex: null,
    trueFalseAnswer: null,
    shortAnswerText: '',
    ...patch,
  };
}

function card(overrides: Partial<StudyReviewCard> = {}): StudyReviewCard {
  return {
    id: 'review:assessment-1:q-mc',
    documentId: 'book-1',
    assessmentId: 'assessment-1',
    questionId: 'q-mc',
    chapterId: 'c1',
    chapterTitle: 'Core Bindings',
    topicLabel: 'Core Bindings · Multiple choice',
    questionType: 'multiple-choice',
    question: multipleChoice(),
    state: 'new',
    dueAt: NOW,
    intervalDays: 0,
    ease: DEFAULT_REVIEW_EASE,
    repetitions: 0,
    lapses: 0,
    lastReviewedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('SM-2-style scheduler', () => {
  it('moves a new card through ordered learning outcomes for each rating', () => {
    const base = card();
    const again = scheduleReview(base, 'again', NOW);
    const hard = scheduleReview(base, 'hard', NOW);
    const good = scheduleReview(base, 'good', NOW);
    const easy = scheduleReview(base, 'easy', NOW);

    expect(again).toMatchObject({
      state: 'learning',
      intervalDays: 0,
      repetitions: 0,
      lapses: 0,
      ease: 2.3,
      dueAt: NOW + AGAIN_STEP_MINUTES * REVIEW_MINUTE_MS,
      lastReviewedAt: NOW,
      updatedAt: NOW,
    });
    expect(hard).toMatchObject({
      state: 'review',
      intervalDays: HARD_FIRST_INTERVAL_DAYS,
      repetitions: 1,
      ease: 2.35,
      dueAt: NOW + HARD_FIRST_INTERVAL_DAYS * REVIEW_DAY_MS,
    });
    expect(good).toMatchObject({
      state: 'review',
      intervalDays: GOOD_FIRST_INTERVAL_DAYS,
      repetitions: 1,
      ease: DEFAULT_REVIEW_EASE,
      dueAt: NOW + GOOD_FIRST_INTERVAL_DAYS * REVIEW_DAY_MS,
    });
    expect(easy).toMatchObject({
      state: 'review',
      intervalDays: EASY_FIRST_INTERVAL_DAYS,
      repetitions: 1,
      ease: 2.65,
      dueAt: NOW + EASY_FIRST_INTERVAL_DAYS * REVIEW_DAY_MS,
    });
    expect(again.dueAt).toBeLessThan(hard.dueAt);
    expect(hard.dueAt).toBeLessThan(good.dueAt);
    expect(good.dueAt).toBeLessThan(easy.dueAt);
    // Pure: the input card is untouched.
    expect(base).toEqual(card());
  });

  it('grows graduated review intervals by rating and records lapses', () => {
    const base = card({
      state: 'review',
      intervalDays: 2,
      ease: 2.5,
      repetitions: 3,
      lapses: 0,
    });
    const again = scheduleReview(base, 'again', NOW);
    const hard = scheduleReview(base, 'hard', NOW);
    const good = scheduleReview(base, 'good', NOW);
    const easy = scheduleReview(base, 'easy', NOW);

    expect(again).toMatchObject({
      state: 'relearning',
      intervalDays: 0,
      repetitions: 0,
      lapses: 1,
      ease: 2.3,
      dueAt: NOW + AGAIN_STEP_MINUTES * REVIEW_MINUTE_MS,
    });
    expect(hard).toMatchObject({
      state: 'review',
      intervalDays: 2,
      repetitions: 4,
      lapses: 0,
      ease: 2.35,
      dueAt: NOW + 2 * REVIEW_DAY_MS,
    });
    expect(good).toMatchObject({
      state: 'review',
      intervalDays: 5,
      repetitions: 4,
      lapses: 0,
      ease: 2.5,
      dueAt: NOW + 5 * REVIEW_DAY_MS,
    });
    expect(easy).toMatchObject({
      state: 'review',
      intervalDays: 7,
      repetitions: 4,
      lapses: 0,
      ease: 2.65,
      dueAt: NOW + 7 * REVIEW_DAY_MS,
    });
  });

  it('graduates relearning cards and keeps Again in relearning', () => {
    const base = card({
      state: 'relearning',
      intervalDays: 0,
      ease: 2.3,
      repetitions: 0,
      lapses: 1,
      dueAt: NOW,
    });
    expect(scheduleReview(base, 'again', NOW)).toMatchObject({
      state: 'relearning',
      intervalDays: 0,
      repetitions: 0,
      lapses: 1,
      ease: 2.1,
      dueAt: NOW + AGAIN_STEP_MINUTES * REVIEW_MINUTE_MS,
    });
    expect(scheduleReview(base, 'hard', NOW)).toMatchObject({
      state: 'review',
      intervalDays: HARD_FIRST_INTERVAL_DAYS,
      repetitions: 1,
      lapses: 1,
    });
    expect(scheduleReview(base, 'good', NOW)).toMatchObject({
      state: 'review',
      intervalDays: GOOD_FIRST_INTERVAL_DAYS,
      repetitions: 1,
      lapses: 1,
    });
    expect(scheduleReview(base, 'easy', NOW)).toMatchObject({
      state: 'review',
      intervalDays: EASY_FIRST_INTERVAL_DAYS,
      repetitions: 1,
      lapses: 1,
      ease: 2.45,
    });
  });

  it('clamps ease to the configured bounds and is deterministic', () => {
    let low = card({ state: 'review', intervalDays: 2, ease: MIN_REVIEW_EASE });
    low = scheduleReview(low, 'again', NOW);
    low = scheduleReview({ ...low, state: 'review', intervalDays: 2 }, 'hard', NOW);
    low = scheduleReview(low, 'again', NOW);
    expect(low.ease).toBe(MIN_REVIEW_EASE);

    let high = card({ state: 'review', intervalDays: 2, ease: MAX_REVIEW_EASE });
    for (let index = 0; index < 5; index += 1) {
      high = scheduleReview(high, 'easy', NOW);
    }
    expect(high.ease).toBe(MAX_REVIEW_EASE);

    const base = card({
      state: 'review',
      intervalDays: 3,
      ease: 2.5,
      repetitions: 2,
    });
    expect(scheduleReview(base, 'good', NOW)).toEqual(
      scheduleReview(base, 'good', NOW),
    );
    expect(scheduleReview(base, 'good', NOW).dueAt).toBe(
      NOW + 8 * REVIEW_DAY_MS,
    );
  });

  it('previews rating hints in rating order', () => {
    const options = reviewRatingOptions(
      card({ state: 'review', intervalDays: 2, ease: 2.5 }),
      NOW,
    );
    expect(options.map((option) => option.rating)).toEqual([...RATING_ORDER]);
    expect(options.map((option) => option.label)).toEqual([
      'Again',
      'Hard',
      'Good',
      'Easy',
    ]);
    expect(options[0].dueLabel).toBe('in 10 minutes');
    expect(options[1].dueLabel).toBe('in 2 days');
    expect(options[2].dueLabel).toBe('in 5 days');
    expect(options[3].dueLabel).toBe('in 7 days');
    expect(reviewRatingLabel('again')).toBe('Again');
  });
});

describe('review card seeding', () => {
  it('seeds every question from a submitted chapter check by outcome', () => {
    const test = assessment();
    let attempt: StudyAttempt = createStudyAttempt(test, {
      now: 1,
      id: 'attempt-1',
    });
    attempt = updateStudyAttemptAnswer(
      attempt,
      draft('q-mc', { selectedOptionIndex: 1 }),
      2,
    );
    attempt = updateStudyAttemptAnswer(
      attempt,
      draft('q-tf', { trueFalseAnswer: true }),
      3,
    );
    attempt = updateStudyAttemptAnswer(
      attempt,
      draft('q-short', { shortAnswerText: 'Temporal Dead Zone' }),
      4,
    );
    attempt = updateStudyAttemptAnswer(
      attempt,
      draft('q-code', { codeText: 'console.log(input);' }),
      5,
    );
    attempt = withCodingResults(
      attempt,
      {
        'q-code': {
          questionId: 'q-code',
          language: 'typescript',
          passed: false,
          results: [],
          ranAt: 6,
        },
      },
      6,
    );
    const submitted = submitStudyAttempt(test, attempt, 1000);

    const cards = buildReviewCards(test, submitted, NOW);
    expect(cards).toHaveLength(5);
    const byQuestion = new Map(cards.map((item) => [item.questionId, item]));
    expect(byQuestion.get('q-mc')).toMatchObject({
      id: reviewCardId('assessment-1', 'q-mc'),
      documentId: 'book-1',
      assessmentId: 'assessment-1',
      questionId: 'q-mc',
      chapterId: 'c1',
      chapterTitle: 'Core Bindings',
      topicLabel: 'Core Bindings · Multiple choice',
      questionType: 'multiple-choice',
      state: 'review',
      intervalDays: 2,
      dueAt: NOW + 2 * REVIEW_DAY_MS,
      ease: DEFAULT_REVIEW_EASE,
      repetitions: 0,
      lapses: 0,
      lastReviewedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    // Incorrect and unanswered questions return immediately.
    expect(byQuestion.get('q-tf')).toMatchObject({
      state: 'learning',
      intervalDays: 0,
      dueAt: NOW,
    });
    expect(byQuestion.get('q-long')).toMatchObject({
      state: 'learning',
      intervalDays: 0,
      dueAt: NOW,
    });
    expect(byQuestion.get('q-code')).toMatchObject({
      state: 'learning',
      intervalDays: 0,
      dueAt: NOW,
    });
    // Answered written responses get a one-day first interval.
    expect(byQuestion.get('q-short')).toMatchObject({
      state: 'review',
      intervalDays: 1,
      dueAt: NOW + REVIEW_DAY_MS,
    });
    // Snapshots are self-contained copies.
    const codingCard = byQuestion.get('q-code')!;
    expect(codingCard.language).toBe('typescript');
    expect(codingCard.topicLabel).toBe(
      'Core Bindings · Hands-on coding (TypeScript)',
    );
    expect(codingCard.question).toEqual(coding());
    expect(codingCard.question).not.toBe(test.questions[4]);
  });

  it('gives passed coding questions a three-day first interval', () => {
    const codingQuestion = coding();
    const test = assessment([codingQuestion], {
      scope: 'upToChapter',
      targetTitle: 'Section 2: Bindings',
    });
    let attempt: StudyAttempt = createStudyAttempt(test, {
      now: 1,
      id: 'attempt-2',
    });
    attempt = withCodingResults(
      attempt,
      {
        'q-code': {
          questionId: 'q-code',
          language: 'typescript',
          passed: true,
          results: [],
          ranAt: 2,
        },
      },
      2,
    );
    const submitted = submitStudyAttempt(test, attempt, 1000);
    const [reviewCard] = buildReviewCards(test, submitted, NOW);
    expect(reviewCard).toMatchObject({
      state: 'review',
      intervalDays: 3,
      dueAt: NOW + 3 * REVIEW_DAY_MS,
      sectionLabel: 'Section 2: Bindings',
      topicLabel:
        'Core Bindings · Section 2: Bindings · Hands-on coding (TypeScript)',
      language: 'typescript',
    });
  });

  it('does not create cards for in-progress attempts', () => {
    const test = assessment();
    const attempt = createStudyAttempt(test, { now: 1, id: 'attempt-3' });
    expect(buildReviewCards(test, attempt, NOW)).toEqual([]);
  });

  it('derives topic labels and deterministic card ids', () => {
    expect(
      studyReviewTopicLabel({
        chapterTitle: 'Core Bindings',
        questionType: 'true-false',
      }),
    ).toBe('Core Bindings · True or false');
    expect(
      studyReviewTopicLabel({
        chapterTitle: 'Core Bindings',
        sectionLabel: 'Scopes',
        questionType: 'coding',
        language: 'rust',
      }),
    ).toBe('Core Bindings · Scopes · Hands-on coding (Rust)');
    expect(reviewCardId('a1', 'q1')).toBe('review:a1:q1');
  });
});

describe('review events, summaries, and labels', () => {
  it('records the transition details on a review event', () => {
    const previous = card({
      id: 'review:a1:q1',
      state: 'review',
      intervalDays: 2,
      ease: 2.5,
      repetitions: 3,
    });
    const next = scheduleReview(previous, 'good', NOW);
    const event = createReviewEvent(previous, next, 'good', {
      now: NOW,
      id: 'event-1',
      reviewDurationMs: 1234.6,
    });
    expect(event).toEqual({
      id: 'event-1',
      cardId: 'review:a1:q1',
      documentId: 'book-1',
      chapterId: 'c1',
      questionType: 'multiple-choice',
      rating: 'good',
      previousState: 'review',
      nextState: 'review',
      previousIntervalDays: 2,
      nextIntervalDays: 5,
      reviewDurationMs: 1235,
      createdAt: NOW,
    });
    const codingEvent = createReviewEvent(
      card({
        id: 'review:a1:q5',
        questionType: 'coding',
        language: 'python',
      }),
      card({
        id: 'review:a1:q5',
        questionType: 'coding',
        language: 'python',
        state: 'learning',
      }),
      'again',
      { now: NOW + 5 },
    );
    expect(codingEvent).toMatchObject({
      language: 'python',
      rating: 'again',
      previousState: 'new',
      nextState: 'learning',
      previousIntervalDays: 0,
      nextIntervalDays: 0,
      createdAt: NOW + 5,
    });
    expect(codingEvent.reviewDurationMs).toBeUndefined();
    expect(codingEvent.id).toMatch(/^review-event-/);
  });

  it('summarises due counts and the next due time', () => {
    const cards = [
      card({ id: 'c1', dueAt: NOW - 1000 }),
      card({ id: 'c2', dueAt: NOW }),
      card({ id: 'c3', dueAt: NOW + 2 * REVIEW_DAY_MS }),
      card({ id: 'c4', dueAt: NOW + REVIEW_DAY_MS }),
    ];
    expect(summarizeReviewCards(cards, NOW)).toEqual({
      dueCount: 2,
      totalCards: 4,
      nextDueAt: NOW - 1000,
    });
    expect(summarizeReviewCards([], NOW)).toEqual({
      dueCount: 0,
      totalCards: 0,
      nextDueAt: null,
    });
    expect(
      summarizeReviewCards([cards[2], cards[3]], NOW),
    ).toEqual({
      dueCount: 0,
      totalCards: 2,
      nextDueAt: NOW + REVIEW_DAY_MS,
    });
  });

  it('formats review delays for hints and next-due labels', () => {
    expect(formatReviewDueLabel(NOW - 1, NOW)).toBe('due now');
    expect(formatReviewDueLabel(NOW + 30_000, NOW)).toBe('in under a minute');
    expect(formatReviewDueLabel(NOW + 10 * REVIEW_MINUTE_MS, NOW)).toBe(
      'in 10 minutes',
    );
    expect(formatReviewDueLabel(NOW + 2 * REVIEW_DAY_MS, NOW)).toBe(
      'in 2 days',
    );
    expect(formatReviewDueLabel(NOW + 3_600_000, NOW)).toBe('in 1 hour');
  });
});
