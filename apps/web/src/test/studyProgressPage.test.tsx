// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Document,
  StudyAnswerDraft,
  StudyAssessment,
  StudyAttempt,
  StudyCodingQuestion,
  StudyCodingResult,
  StudyMultipleChoiceQuestion,
  StudyQuestion,
} from '../types';
import { ProgressPage } from '../pages/ProgressPage';
import {
  createStudyAttempt,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
  withCodingResults,
} from '../lib/study/grading';
import {
  DEFAULT_REVIEW_EASE,
  type StudyReviewCard,
  type StudyReviewEvent,
} from '../lib/study/srs';
import {
  putAssessment,
  putAssessmentAttempt,
  putDocument,
  putReviewCard,
  putReviewEvent,
  resetGooshDb,
} from '../lib/storage';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 2, 15, 12, 0, 0);

let container: HTMLDivElement;
let root: Root | null = null;

function localNoon(offsetDays: number): number {
  const now = new Date(NOW);
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + offsetDays,
    12,
    0,
    0,
  ).getTime();
}

function anchor() {
  return {
    chapterId: 'c1',
    chapterTitle: 'Consensus',
    paragraphId: 'p1',
    excerpt: 'Excerpt.',
    page: 1,
  };
}

function mc(id: string): StudyMultipleChoiceQuestion {
  return {
    id,
    type: 'multiple-choice',
    prompt: `Question ${id}?`,
    options: ['Alpha', 'Beta'],
    correctOptionIndex: 1,
    explanation: 'Beta is correct.',
    sourceAnchor: anchor(),
  };
}

function coding(
  id: string,
  language: StudyCodingQuestion['language'],
): StudyCodingQuestion {
  return {
    id,
    type: 'coding',
    language,
    title: `${language} task ${id}`,
    prompt: 'Solve it.',
    starterCode: '',
    referenceSolution: 'return 1',
    tests: [],
    explanation: 'Solution.',
    sourceAnchor: anchor(),
  };
}

function assessment(questions: StudyQuestion[]): StudyAssessment {
  return {
    id: 'a1',
    documentId: 'b1',
    contentHash: 'hash-b1',
    scope: 'chapter',
    targetChapterId: 'c1',
    targetChapterTitle: 'Consensus',
    questions,
    generator: { providerBaseUrl: 'https://mock.test/v1', model: 'mock' },
    generatorVersion: 'test',
    contextSummary: {
      charBudget: null,
      includedCharacters: 10,
      includedChapterIds: ['c1'],
      omittedChapterIds: [],
      omittedEarlierMaterial: false,
      truncated: false,
    },
    createdAt: 1,
  };
}

function answer(q: StudyQuestion, correct: boolean): StudyAnswerDraft {
  if (q.type === 'multiple-choice') {
    return {
      questionId: q.id,
      selectedOptionIndex: correct
        ? q.correctOptionIndex
        : (q.correctOptionIndex + 1) % q.options.length,
      trueFalseAnswer: null,
      shortAnswerText: '',
    };
  }
  return {
    questionId: q.id,
    selectedOptionIndex: null,
    trueFalseAnswer: null,
    shortAnswerText: '',
    codeText: 'return 1',
  };
}

function codingResult(
  q: StudyCodingQuestion,
  passed: boolean,
  ranAt: number,
): StudyCodingResult {
  return {
    questionId: q.id,
    language: q.language,
    passed,
    results: [],
    ranAt,
  };
}

function makeBook(): Document {
  return {
    id: 'b1',
    format: 'pdf',
    title: 'Distributed Systems',
    author: 'Ada Reader',
    fileName: 'b1.pdf',
    contentHash: 'hash-b1',
    pageCount: 20,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 25,
    progressChapterTitle: 'Consensus',
    sample: false,
  };
}

function makeCard(input: {
  id: string;
  question: StudyQuestion;
  dueAt: number;
  state?: StudyReviewCard['state'];
  repetitions?: number;
}): StudyReviewCard {
  return {
    id: input.id,
    documentId: 'b1',
    assessmentId: 'a1',
    questionId: input.question.id,
    chapterId: 'c1',
    chapterTitle: 'Consensus',
    topicLabel: 'Consensus · Multiple choice',
    questionType: input.question.type,
    ...(input.question.type === 'coding'
      ? { language: input.question.language }
      : {}),
    question: input.question,
    state: input.state ?? 'review',
    dueAt: input.dueAt,
    intervalDays: 2,
    ease: DEFAULT_REVIEW_EASE,
    repetitions: input.repetitions ?? 1,
    lapses: 0,
    lastReviewedAt: NOW - DAY,
    createdAt: NOW - 2 * DAY,
    updatedAt: NOW - 2 * DAY,
  };
}

function makeEvent(
  id: string,
  cardId: string,
  createdAt: number,
  rating: StudyReviewEvent['rating'],
): StudyReviewEvent {
  return {
    id,
    cardId,
    documentId: 'b1',
    chapterId: 'c1',
    questionType: 'multiple-choice',
    rating,
    previousState: 'learning',
    nextState: 'review',
    previousIntervalDays: 0,
    nextIntervalDays: 2,
    createdAt,
  };
}

function renderPage() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const mounted = root;
  act(() => {
    mounted.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/progress'] },
        createElement(ProgressPage),
      ),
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

async function waitFor(predicate: () => boolean, tries = 60) {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(`Timed out waiting. Current text: ${container?.textContent}`);
}

function unmount() {
  if (root) {
    const mounted = root;
    root = null;
    act(() => mounted.unmount());
  }
  container?.remove();
}

async function seedMixedActivity() {
  const q1 = mc('q1');
  const q2 = coding('q2', 'python');
  const q3 = coding('q3', 'sql');
  const test = assessment([q1, q2, q3]);
  await putDocument(makeBook());
  await putAssessment(test);

  const attemptAt = localNoon(-1);
  let attempt = createStudyAttempt(test, {
    now: attemptAt - 3600_000,
    id: 'attempt-1',
  });
  attempt = updateStudyAttemptAnswer(
    attempt,
    answer(q1, true),
    attemptAt - 1800_000,
  );
  const results: Record<string, StudyCodingResult> = {
    [q2.id]: codingResult(q2, true, attemptAt - 1200_000),
    [q3.id]: codingResult(q3, false, attemptAt - 900_000),
  };
  attempt = withCodingResults(attempt, results, attemptAt - 600_000);
  const submitted: StudyAttempt = submitStudyAttempt(test, attempt, attemptAt);
  await putAssessmentAttempt(submitted);

  const dueCard = makeCard({
    id: 'review:a1:q1',
    question: q1,
    dueAt: NOW - DAY,
  });
  const laterCard = makeCard({
    id: 'review:a1:q2',
    question: q2,
    dueAt: NOW + DAY,
    state: 'learning',
    repetitions: 0,
  });
  await putReviewCard(dueCard);
  await putReviewCard(laterCard);
  await putReviewEvent(makeEvent('ev-1', dueCard.id, NOW - 1000, 'good'));
  await putReviewEvent(makeEvent('ev-2', dueCard.id, NOW, 'easy'));
}

beforeEach(async () => {
  await resetGooshDb();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  unmount();
  vi.restoreAllMocks();
});

describe('ProgressPage states', () => {
  it('renders the empty state with a Start studying link and zeroed review CTA', async () => {
    renderPage();
    await waitFor(() =>
      (container.textContent ?? '').includes('No study activity yet'),
    );
    expect(container.textContent).toContain('Chapter check');
    expect(container.textContent).toContain('activity heatmap');
    const start = container.querySelector<HTMLAnchorElement>(
      'a[href="/library"]',
    );
    expect(start?.textContent).toContain('Start studying');
    const review = container.querySelector<HTMLAnchorElement>(
      'a[href="/review"]',
    );
    expect(review?.textContent).toContain('Review due (0)');
    expect(review?.getAttribute('aria-label')).toContain('Open review queue');
    expect(review?.getAttribute('aria-label')).toContain('Review due (0)');
    expect(container.querySelector('.progress-heatmap-grid')).toBeNull();
    expect(container.querySelector('.progress-tiles')).toBeNull();
  });

  it('renders mixed activity with coding, reviews, mastery, skills, milestones, and recent activity', async () => {
    await seedMixedActivity();
    renderPage();
    await waitFor(() =>
      (container.textContent ?? '').includes('Distributed Systems'),
    );

    // Profile + consistent level and streak numbers.
    expect(container.textContent).toContain('Curious');
    expect(container.textContent).toContain('Level 1');
    expect(container.textContent).toContain('2 active days');
    expect(container.textContent).toContain('40 XP');
    const tiles = [...container.querySelectorAll('.progress-tile')].map(
      (tile) => (tile.textContent ?? '').replace(/\s+/g, ' ').trim(),
    );
    expect(
      tiles.some(
        (tile) => tile.includes('Current streak') && tile.includes('2 days'),
      ),
    ).toBe(true);
    expect(
      tiles.some(
        (tile) => tile.includes('Questions answered') && tile.includes('3'),
      ),
    ).toBe(true);
    expect(
      tiles.some((tile) => tile.includes('Correctness') && tile.includes('67%')),
    ).toBe(true);
    expect(
      tiles.some(
        (tile) => tile.includes('Coding solved') && tile.includes('1 / 2'),
      ),
    ).toBe(true);
    expect(
      tiles.some(
        (tile) =>
          tile.includes('Review ratings') &&
          tile.includes('2') &&
          tile.includes('1 due now'),
      ),
    ).toBe(true);

    // Prominent review CTA.
    const reviewCta = container.querySelector<HTMLAnchorElement>(
      'a[href="/review"].progress-review-cta',
    );
    expect(reviewCta?.textContent).toContain('Review due (1)');
    expect(reviewCta?.getAttribute('aria-label')).toContain('Review 1 due question');
    expect(reviewCta?.getAttribute('aria-label')).toContain('Review due (1)');

    // Heatmap days have accessible labels and real intensity levels.
    const heatCells = [
      ...container.querySelectorAll<HTMLElement>(
        '.progress-heatmap-grid .progress-heat-cell[role="img"]',
      ),
    ];
    expect(heatCells.length).toBeGreaterThan(150);
    expect(
      heatCells.every(
        (cell) => (cell.getAttribute('aria-label') ?? '').length > 0,
      ),
    ).toBe(true);
    expect(
      heatCells.some((cell) => Number(cell.dataset.level) > 0),
    ).toBe(true);
    expect(container.querySelector('.progress-heatmap-legend')).toBeTruthy();

    // Solved/language split and mastery.
    expect(container.textContent).toContain('Solved: Python 1');
    expect(container.textContent).toContain('Coding languages');
    const bookLink = container.querySelector<HTMLAnchorElement>(
      'a[href="/reader/b1"]',
    );
    expect(bookLink?.textContent).toContain('Distributed Systems');
    expect(bookLink?.textContent).toContain('67%');
    expect(
      container.querySelectorAll('.progress-donut-legend li'),
    ).toHaveLength(1);

    // Skill rows are real, clickable, and show a value + label.
    const skillLink = container.querySelector<HTMLAnchorElement>(
      'a[href="/reader/b1?chapter=c1"]',
    );
    expect(skillLink?.textContent).toContain('Consensus');
    expect(skillLink?.textContent).toContain('67%');
    expect(skillLink?.textContent).toContain('2/3 mastered');
    expect(
      skillLink?.querySelector('[role="progressbar"]')?.getAttribute(
        'aria-valuenow',
      ),
    ).toBe('67');

    // Milestones earned from real data and unearned thresholds.
    const milestones = [
      ...container.querySelectorAll<HTMLElement>('.progress-milestone'),
    ];
    expect(milestones).toHaveLength(10);
    const earned = milestones.filter(
      (item) => item.dataset.earned === 'true',
    );
    expect(earned.map((item) => item.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('First chapter check'),
        expect.stringContaining('First coding solve'),
        expect.stringContaining('First review'),
      ]),
    );
    const tenQuestions = milestones.find((item) =>
      (item.textContent ?? '').includes('10 questions'),
    );
    expect(tenQuestions?.dataset.earned).toBe('false');
    expect(tenQuestions?.textContent).toContain('3/10');

    // Recent activity links to the check/review destinations.
    expect(container.textContent).toContain('Chapter check submitted');
    expect(container.textContent).toContain('Coding exercise solved');
    expect(container.textContent).toContain('Coding exercise attempted');
    expect(container.textContent).toContain('Reviewed a question');
    const activityLinks = [
      ...container.querySelectorAll<HTMLAnchorElement>(
        '.progress-activity a.progress-row',
      ),
    ];
    expect(
      activityLinks.some((link) => link.getAttribute('href') === '/study/a1'),
    ).toBe(true);
    expect(
      activityLinks.some((link) => link.getAttribute('href') === '/review'),
    ).toBe(true);
  });
});
