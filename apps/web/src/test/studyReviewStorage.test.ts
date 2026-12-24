import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type Document,
  type StudyAssessment,
  type StudyAttempt,
  type StudyQuestion,
} from '../types';
import {
  createStudyAttempt,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
} from '../lib/study/grading';
import {
  createReviewCardsForAttempt,
  getReviewSummary,
  loadReviewSession,
  rateReviewCard,
} from '../lib/study/review';
import {
  DEFAULT_REVIEW_EASE,
  type StudyReviewCard,
} from '../lib/study/srs';
import {
  deleteDocumentCascade,
  deleteReviewCard,
  dueReviewCards,
  getReviewCard,
  listReviewCards,
  listReviewEvents,
  putDocument,
  putReviewCard,
  putReviewEvent,
  removeAllLocalData,
  resetGooshDb,
  restoreDocumentSnapshot,
} from '../lib/storage';
import {
  exportBackupJson,
  parseBackupJson,
  restoreBackup,
} from '../lib/backup';
import { DEFAULT_LIBRARY_PREFS } from '../types';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 2, 1, 9, 0, 0);

function question(id = 'q1'): StudyQuestion {
  return {
    id,
    type: 'multiple-choice',
    prompt: `Question ${id}?`,
    options: ['Alpha', 'Beta', 'Gamma'],
    correctOptionIndex: 1,
    explanation: 'Beta is correct.',
    commonMistake: 'Choosing Alpha.',
    sourceAnchor: {
      chapterId: 'c1',
      chapterTitle: 'Chapter One',
      paragraphId: 'p1',
      excerpt: 'Beta is the right choice.',
      page: 3,
    },
  };
}

function assessment(
  questions: StudyQuestion[] = [
    question('q1'),
    {
      id: 'q2',
      type: 'true-false',
      prompt: 'True or false?',
      correctAnswer: true,
      explanation: 'It is true.',
      sourceAnchor: {
        chapterId: 'c1',
        chapterTitle: 'Chapter One',
        paragraphId: 'p2',
        excerpt: 'It is true.',
      },
    },
  ],
): StudyAssessment {
  return {
    id: 'assessment-1',
    documentId: 'book-1',
    contentHash: 'hash-book-1',
    scope: 'chapter',
    targetChapterId: 'c1',
    targetChapterTitle: 'Chapter One',
    questions,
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
}

function submittedAttempt(
  test: StudyAssessment,
  answers: Record<string, Parameters<typeof updateStudyAttemptAnswer>[1]>,
  now = 1000,
): StudyAttempt {
  let attempt = createStudyAttempt(test, { now: 1, id: 'attempt-1' });
  let tick = 2;
  for (const answer of Object.values(answers)) {
    attempt = updateStudyAttemptAnswer(attempt, answer, tick);
    tick += 1;
  }
  return submitStudyAttempt(test, attempt, now);
}

function makeCard(overrides: Partial<StudyReviewCard> = {}): StudyReviewCard {
  return {
    id: 'review:a:q1',
    documentId: 'book-1',
    assessmentId: 'a',
    questionId: 'q1',
    chapterId: 'c1',
    chapterTitle: 'Chapter One',
    topicLabel: 'Chapter One · Multiple choice',
    questionType: 'multiple-choice',
    question: question(),
    state: 'review',
    dueAt: NOW + DAY,
    intervalDays: 2,
    ease: DEFAULT_REVIEW_EASE,
    repetitions: 1,
    lapses: 0,
    lastReviewedAt: NOW - DAY,
    createdAt: NOW - DAY,
    updatedAt: NOW - DAY,
    ...overrides,
  };
}

function makeBook(id: string, overrides: Partial<Document> = {}): Document {
  const now = Date.now();
  return {
    id,
    format: 'pdf',
    title: `Document ${id}`,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `hash-${id}`,
    pageCount: 4,
    coverDataUrl: null,
    description: 'A local-first test book.',
    tags: ['test'],
    collection: 'Tests',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 1234,
    pdfBytes: new Uint8Array([37, 80, 68, 70]).buffer,
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    ...overrides,
  };
}

beforeEach(async () => {
  await resetGooshDb();
});

describe('review card creation from chapter checks', () => {
  it('is idempotent per assessment and question across repeat submits', async () => {
    const test = assessment();
    const attempt = submittedAttempt(test, {
      q1: {
        questionId: 'q1',
        selectedOptionIndex: 1,
        trueFalseAnswer: null,
        shortAnswerText: '',
      },
      q2: {
        questionId: 'q2',
        selectedOptionIndex: null,
        trueFalseAnswer: false,
        shortAnswerText: '',
      },
    });

    const first = await createReviewCardsForAttempt(test, attempt, { now: NOW });
    expect(first.added).toBe(2);
    expect(first.cards).toHaveLength(2);
    const stored = await listReviewCards({ assessmentId: test.id });
    expect(stored).toHaveLength(2);
    expect(stored.map((card) => card.questionId).sort()).toEqual(['q1', 'q2']);
    expect(stored.find((card) => card.questionId === 'q1')).toMatchObject({
      id: 'review:assessment-1:q1',
      state: 'review',
      intervalDays: 2,
      dueAt: NOW + 2 * DAY,
    });
    expect(stored.find((card) => card.questionId === 'q2')).toMatchObject({
      state: 'learning',
      intervalDays: 0,
      dueAt: NOW,
    });

    const second = await createReviewCardsForAttempt(test, attempt, {
      now: NOW + 10 * DAY,
    });
    expect(second.added).toBe(0);
    expect(second.cards).toHaveLength(2);
    expect(await listReviewCards({ assessmentId: test.id })).toHaveLength(2);
    // Repeat submits do not move due dates.
    expect(
      (await getReviewCard('review:assessment-1:q1'))?.dueAt,
    ).toBe(NOW + 2 * DAY);
  });

  it('preserves scheduling progress when a check is retaken and resubmitted', async () => {
    const test = assessment();
    const attempt = submittedAttempt(test, {
      q1: {
        questionId: 'q1',
        selectedOptionIndex: 1,
        trueFalseAnswer: null,
        shortAnswerText: '',
      },
      q2: {
        questionId: 'q2',
        selectedOptionIndex: null,
        trueFalseAnswer: true,
        shortAnswerText: '',
      },
    });
    await createReviewCardsForAttempt(test, attempt, { now: NOW });
    const rated = await rateReviewCard({
      cardId: 'review:assessment-1:q1',
      rating: 'good',
      now: NOW + 1,
      eventId: 'event-1',
    });
    expect(rated.card.intervalDays).toBe(5);

    // A retake creates a new attempt and submits again.
    const retake = submittedAttempt(test, {
      q1: {
        questionId: 'q1',
        selectedOptionIndex: 0,
        trueFalseAnswer: null,
        shortAnswerText: '',
      },
      q2: {
        questionId: 'q2',
        selectedOptionIndex: null,
        trueFalseAnswer: false,
        shortAnswerText: '',
      },
    }, 5000);
    const result = await createReviewCardsForAttempt(test, retake, {
      now: NOW + 2,
    });
    expect(result.added).toBe(0);
    const card = await getReviewCard('review:assessment-1:q1');
    expect(card).toMatchObject({
      intervalDays: 5,
      dueAt: NOW + 1 + 5 * DAY,
      repetitions: 1,
      lastReviewedAt: NOW + 1,
    });
    expect(await listReviewEvents()).toHaveLength(1);
  });

  it('does nothing for attempts that are not submitted', async () => {
    const test = assessment();
    const attempt = createStudyAttempt(test, { now: 1, id: 'attempt-2' });
    const result = await createReviewCardsForAttempt(test, attempt, { now: NOW });
    expect(result).toEqual({ cards: [], added: 0 });
    expect(await listReviewCards()).toEqual([]);
  });
});

describe('review storage roundtrip and due queries', () => {
  it('filters cards and events by book, assessment, card, and due time', async () => {
    const cards = [
      makeCard({
        id: 'card-1',
        documentId: 'book-1',
        assessmentId: 'a1',
        dueAt: NOW + 3 * DAY,
        createdAt: NOW,
      }),
      makeCard({
        id: 'card-2',
        documentId: 'book-1',
        assessmentId: 'a2',
        dueAt: NOW - 1,
        createdAt: NOW + 1,
      }),
      makeCard({
        id: 'card-3',
        documentId: 'book-2',
        assessmentId: 'a1',
        dueAt: NOW,
        createdAt: NOW + 2,
      }),
      makeCard({
        id: 'card-4',
        documentId: 'book-2',
        assessmentId: 'a3',
        dueAt: NOW + 5 * DAY,
        createdAt: NOW + 3,
      }),
    ];
    for (const card of cards) await putReviewCard(card);
    expect(await getReviewCard('card-2')).toEqual(cards[1]);
    expect(await getReviewCard('missing')).toBeUndefined();

    expect((await listReviewCards()).map((card) => card.id)).toEqual([
      'card-2',
      'card-3',
      'card-1',
      'card-4',
    ]);
    expect((await listReviewCards({ documentId: 'book-1' })).map((c) => c.id)).toEqual([
      'card-2',
      'card-1',
    ]);
    expect(
      (await listReviewCards({ assessmentId: 'a1' })).map((c) => c.id),
    ).toEqual(['card-3', 'card-1']);
    expect(
      (await listReviewCards({ documentId: 'book-1', assessmentId: 'a1' })).map(
        (c) => c.id,
      ),
    ).toEqual(['card-1']);
    expect((await dueReviewCards(NOW)).map((card) => card.id)).toEqual([
      'card-2',
      'card-3',
    ]);
    expect(await dueReviewCards(NOW - 10)).toEqual([]);

    const events = [
      {
        id: 'ev-1',
        cardId: 'card-1',
        documentId: 'book-1',
        chapterId: 'c1',
        questionType: 'multiple-choice' as const,
        rating: 'good' as const,
        previousState: 'new' as const,
        nextState: 'review' as const,
        previousIntervalDays: 0,
        nextIntervalDays: 2,
        createdAt: NOW + 20,
      },
      {
        id: 'ev-2',
        cardId: 'card-1',
        documentId: 'book-1',
        chapterId: 'c1',
        questionType: 'multiple-choice' as const,
        rating: 'hard' as const,
        previousState: 'review' as const,
        nextState: 'review' as const,
        previousIntervalDays: 2,
        nextIntervalDays: 2,
        reviewDurationMs: 900,
        createdAt: NOW + 10,
      },
      {
        id: 'ev-3',
        cardId: 'card-3',
        documentId: 'book-2',
        chapterId: 'c2',
        questionType: 'true-false' as const,
        rating: 'again' as const,
        previousState: 'review' as const,
        nextState: 'relearning' as const,
        previousIntervalDays: 3,
        nextIntervalDays: 0,
        createdAt: NOW + 15,
      },
    ];
    for (const event of events) await putReviewEvent(event);
    expect((await listReviewEvents()).map((event) => event.id)).toEqual([
      'ev-2',
      'ev-3',
      'ev-1',
    ]);
    expect(
      (await listReviewEvents({ documentId: 'book-1' })).map((event) => event.id),
    ).toEqual(['ev-2', 'ev-1']);
    expect(
      (await listReviewEvents({ cardId: 'card-1' })).map((event) => event.id),
    ).toEqual(['ev-2', 'ev-1']);
    expect(
      (await listReviewEvents({ documentId: 'book-2', cardId: 'card-1' })).length,
    ).toBe(0);

    await deleteReviewCard('card-2');
    expect(await getReviewCard('card-2')).toBeUndefined();
    expect(await dueReviewCards(NOW)).toHaveLength(1);
  });

  it('rates cards, persists scheduling and logs review events', async () => {
    const card = makeCard({
      id: 'review:assessment-1:q1',
      state: 'review',
      intervalDays: 2,
      ease: 2.5,
      repetitions: 3,
      dueAt: NOW - 1000,
    });
    await putReviewCard(card);

    const result = await rateReviewCard({
      cardId: card.id,
      rating: 'good',
      now: NOW,
      reviewDurationMs: 4567.4,
      eventId: 'event-good',
    });
    expect(result.card).toMatchObject({
      state: 'review',
      intervalDays: 5,
      ease: 2.5,
      repetitions: 4,
      dueAt: NOW + 5 * DAY,
      lastReviewedAt: NOW,
      updatedAt: NOW,
    });
    expect(result.event).toEqual({
      id: 'event-good',
      cardId: card.id,
      documentId: 'book-1',
      chapterId: 'c1',
      questionType: 'multiple-choice',
      rating: 'good',
      previousState: 'review',
      nextState: 'review',
      previousIntervalDays: 2,
      nextIntervalDays: 5,
      reviewDurationMs: 4567,
      createdAt: NOW,
    });
    expect(await getReviewCard(card.id)).toEqual(result.card);
    expect(await listReviewEvents({ cardId: card.id })).toEqual([result.event]);
    expect(await dueReviewCards(NOW)).toEqual([]);

    const again = await rateReviewCard({
      cardId: card.id,
      rating: 'again',
      now: NOW + 10,
      eventId: 'event-again',
    });
    expect(again.card).toMatchObject({
      state: 'relearning',
      intervalDays: 0,
      lapses: 1,
      repetitions: 0,
      dueAt: NOW + 10 + 10 * 60_000,
    });
    expect(again.event.previousState).toBe('review');
    expect(again.event.nextState).toBe('relearning');
    expect(again.event.previousIntervalDays).toBe(5);
    expect(again.event.nextIntervalDays).toBe(0);
    expect(await listReviewEvents({ cardId: card.id })).toHaveLength(2);
    expect((await getReviewSummary(NOW + 10)).dueCount).toBe(0);
    expect((await getReviewSummary(NOW + 10)).nextDueAt).toBe(
      NOW + 10 + 10 * 60_000,
    );
  });

  it('reports a clear error when rating a missing card', async () => {
    await expect(
      rateReviewCard({ cardId: 'missing', rating: 'good', now: NOW }),
    ).rejects.toMatchObject({
      code: 'review-missing',
      message: 'This review card is no longer available.',
    });
  });

  it('loads due sessions and summaries', async () => {
    await putReviewCard(
      makeCard({ id: 'due-1', dueAt: NOW - 5, questionId: 'q1' }),
    );
    await putReviewCard(
      makeCard({ id: 'due-2', dueAt: NOW - 1, questionId: 'q2' }),
    );
    await putReviewCard(
      makeCard({ id: 'later', dueAt: NOW + DAY, questionId: 'q3' }),
    );
    const loaded = await loadReviewSession(NOW);
    expect(loaded.due.map((card) => card.id)).toEqual(['due-1', 'due-2']);
    expect(loaded.summary).toEqual({
      dueCount: 2,
      totalCards: 3,
      nextDueAt: NOW - 5,
    });
    expect(await getReviewSummary(NOW)).toEqual(loaded.summary);
  });
});

describe('review cascade, wipe, and backup', () => {
  it('deletes and restores cards and events with their book', async () => {
    const book = makeBook('book-1');
    const other = makeBook('book-2');
    await putDocument(book);
    await putDocument(other);
    await putReviewCard(makeCard({ id: 'card-1', documentId: 'book-1' }));
    await putReviewCard(makeCard({ id: 'card-2', documentId: 'book-2' }));
    await putReviewEvent({
      id: 'ev-1',
      cardId: 'card-1',
      documentId: 'book-1',
      chapterId: 'c1',
      questionType: 'multiple-choice',
      rating: 'good',
      previousState: 'new',
      nextState: 'review',
      previousIntervalDays: 0,
      nextIntervalDays: 2,
      createdAt: NOW,
    });
    await putReviewEvent({
      id: 'ev-2',
      cardId: 'card-2',
      documentId: 'book-2',
      chapterId: 'c1',
      questionType: 'multiple-choice',
      rating: 'good',
      previousState: 'new',
      nextState: 'review',
      previousIntervalDays: 0,
      nextIntervalDays: 2,
      createdAt: NOW,
    });

    const snapshot = await deleteDocumentCascade('book-1');
    expect(snapshot?.reviewCards).toHaveLength(1);
    expect(snapshot?.reviewEvents).toHaveLength(1);
    expect(await getReviewCard('card-1')).toBeUndefined();
    expect(await listReviewEvents({ documentId: 'book-1' })).toEqual([]);
    expect(await getReviewCard('card-2')).toBeDefined();
    expect(await listReviewEvents({ documentId: 'book-2' })).toHaveLength(1);

    await restoreDocumentSnapshot(snapshot!);
    expect(await getReviewCard('card-1')).toBeDefined();
    expect(await listReviewEvents({ documentId: 'book-1' })).toHaveLength(1);

    await removeAllLocalData();
    expect(await listReviewCards()).toEqual([]);
    expect(await listReviewEvents()).toEqual([]);
  });

  it('exports and restores review cards and events in backup version 2', async () => {
    await putDocument(makeBook('book-1'));
    const test = assessment();
    const attempt = submittedAttempt(test, {
      q1: {
        questionId: 'q1',
        selectedOptionIndex: 0,
        trueFalseAnswer: null,
        shortAnswerText: '',
      },
      q2: {
        questionId: 'q2',
        selectedOptionIndex: null,
        trueFalseAnswer: true,
        shortAnswerText: '',
      },
    });
    await createReviewCardsForAttempt(test, attempt, { now: NOW });
    await rateReviewCard({
      cardId: 'review:assessment-1:q1',
      rating: 'hard',
      now: NOW + 20,
      reviewDurationMs: 1200,
      eventId: 'backup-event',
    });

    const json = await exportBackupJson(
      DEFAULT_APP_SETTINGS,
      DEFAULT_LIBRARY_PREFS,
      new Date('2026-03-02T00:00:00Z'),
    );
    const raw = JSON.parse(json) as {
      version: number;
      data: { reviewCards: unknown[]; reviewEvents: unknown[] };
    };
    expect(raw.version).toBe(3);
    expect(raw.data.reviewCards).toHaveLength(2);
    expect(raw.data.reviewEvents).toHaveLength(1);
    expect(JSON.stringify(raw)).not.toContain('pdfBytes');
    expect(JSON.stringify(raw)).not.toContain('apiKey');

    const parsed = parseBackupJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.backup.data.reviewCards).toHaveLength(2);
    expect(parsed.backup.data.reviewEvents[0]).toMatchObject({
      id: 'backup-event',
      rating: 'hard',
      reviewDurationMs: 1200,
    });

    await resetGooshDb();
    expect(await listReviewCards()).toEqual([]);
    const restored = await restoreBackup(parsed.backup);
    expect(restored.summary.reviewCards).toBe(2);
    expect(restored.summary.reviewEvents).toBe(1);
    const cards = await listReviewCards();
    expect(cards).toHaveLength(2);
    expect(cards.find((card) => card.questionId === 'q1')).toMatchObject({
      state: 'review',
      ease: 2.35,
      intervalDays: 1,
      lastReviewedAt: NOW + 20,
      question: question('q1'),
    });
    expect(await listReviewEvents()).toHaveLength(1);
  });

  it('accepts version 1 backups without review records', () => {
    const parsed = parseBackupJson(
      JSON.stringify({
        format: 'goosh.backup',
        version: 1,
        data: { documents: [] },
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.backup.data.reviewCards).toEqual([]);
    expect(parsed.backup.data.reviewEvents).toEqual([]);
  });
});

