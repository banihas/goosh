import { Effect } from 'effect';
import type { StudyAssessment, StudyAttempt } from '../../types';
import { runEffect } from '../effect/runtime';
import {
  dueReviewCards,
  getReviewCard,
  listReviewCards,
  putReviewCard,
  putReviewEvent,
} from '../storage';
import { StudyError } from './provider';
import {
  buildReviewCards,
  createReviewEvent,
  scheduleReview,
  summarizeReviewCards,
  type ReviewQueueSummary,
  type StudyReviewCard,
  type StudyReviewEvent,
  type StudyReviewRating,
} from './srs';

/**
 * Effect-backed spaced-repetition service boundary. React pages call these
 * promise adapters; pure scheduling and card construction stay in `srs.ts`.
 */

function storageFailure(message: string) {
  return (cause: unknown) => new StudyError('review-storage', message, { cause });
}

export interface CreateReviewCardsResult {
  /** Existing cards for the assessment plus any newly created cards. */
  cards: StudyReviewCard[];
  /** Number of cards created by this call (0 on repeat submits). */
  added: number;
}

export interface CreateReviewCardsOptions {
  now?: number;
}

function createReviewCardsForAttemptEffect(
  assessment: StudyAssessment,
  attempt: StudyAttempt,
  options: CreateReviewCardsOptions,
): Effect.Effect<CreateReviewCardsResult, StudyError> {
  return Effect.gen(function* () {
    if (attempt.status !== 'submitted') {
      return { cards: [], added: 0 };
    }
    const now = options.now ?? Date.now();
    const existing = yield* Effect.tryPromise({
      try: () => listReviewCards({ assessmentId: assessment.id }),
      catch: storageFailure(
        'Could not update your review queue. Try again.',
      ),
    });
    const existingByQuestion = new Set(
      existing.map((card) => card.questionId),
    );
    const candidates = buildReviewCards(assessment, attempt, now);
    const missing = candidates.filter(
      (card) => !existingByQuestion.has(card.questionId),
    );
    if (missing.length > 0) {
      yield* Effect.forEach(
        missing,
        (card) =>
          Effect.tryPromise({
            try: () => putReviewCard(card),
            catch: storageFailure(
              'Could not update your review queue. Try again.',
            ),
          }),
        { concurrency: 4 },
      );
    }
    return { cards: [...existing, ...missing], added: missing.length };
  });
}

/**
 * Creates review cards for a submitted chapter check. Repeat submits and
 * retakes only add cards that do not exist yet, preserving scheduling state.
 */
export async function createReviewCardsForAttempt(
  assessment: StudyAssessment,
  attempt: StudyAttempt,
  options: CreateReviewCardsOptions = {},
): Promise<CreateReviewCardsResult> {
  return runEffect(
    createReviewCardsForAttemptEffect(assessment, attempt, options),
  );
}

export interface RateReviewCardInput {
  cardId: string;
  rating: StudyReviewRating;
  now?: number;
  reviewDurationMs?: number;
  /** Test seam for deterministic event ids. */
  eventId?: string;
}

export interface RateReviewCardResult {
  card: StudyReviewCard;
  event: StudyReviewEvent;
}

function rateReviewCardEffect(
  input: RateReviewCardInput,
): Effect.Effect<RateReviewCardResult, StudyError> {
  return Effect.gen(function* () {
    const now = input.now ?? Date.now();
    const card = yield* Effect.tryPromise({
      try: () => getReviewCard(input.cardId),
      catch: storageFailure('Could not load that review card. Try again.'),
    });
    if (!card) {
      return yield* Effect.fail(
        new StudyError(
          'review-missing',
          'This review card is no longer available.',
        ),
      );
    }
    const next = scheduleReview(card, input.rating, now);
    const event = createReviewEvent(card, next, input.rating, {
      now,
      id: input.eventId,
      reviewDurationMs: input.reviewDurationMs,
    });
    yield* Effect.tryPromise({
      try: () => putReviewCard(next),
      catch: storageFailure('Could not save that review. Try again.'),
    });
    yield* Effect.tryPromise({
      try: () => putReviewEvent(event),
      catch: storageFailure('Could not save that review. Try again.'),
    });
    return { card: next, event };
  });
}

/** Schedules a card, persists the updated card, and appends a review event. */
export async function rateReviewCard(
  input: RateReviewCardInput,
): Promise<RateReviewCardResult> {
  return runEffect(rateReviewCardEffect(input));
}

export type ReviewSummary = ReviewQueueSummary;

function getReviewSummaryEffect(
  now: number,
): Effect.Effect<ReviewSummary, StudyError> {
  return Effect.gen(function* () {
    const cards = yield* Effect.tryPromise({
      try: () => listReviewCards(),
      catch: storageFailure('Could not load your review queue. Try again.'),
    });
    return summarizeReviewCards(cards, now);
  });
}

/** Due count, total cards, and earliest due time for Home and review states. */
export async function getReviewSummary(
  now: number = Date.now(),
): Promise<ReviewSummary> {
  return runEffect(getReviewSummaryEffect(now));
}

export interface ReviewSessionLoad {
  due: StudyReviewCard[];
  summary: ReviewSummary;
}

function loadReviewSessionEffect(
  now: number,
): Effect.Effect<ReviewSessionLoad, StudyError> {
  return Effect.gen(function* () {
    const [due, cards] = yield* Effect.all(
      [
        Effect.tryPromise({
          try: () => dueReviewCards(now),
          catch: storageFailure('Could not load your review queue. Try again.'),
        }),
        Effect.tryPromise({
          try: () => listReviewCards(),
          catch: storageFailure('Could not load your review queue. Try again.'),
        }),
      ],
      { concurrency: 2 },
    );
    return { due, summary: summarizeReviewCards(cards, now) };
  });
}

/** Loads the due queue snapshot plus queue summary for a review session. */
export async function loadReviewSession(
  now: number = Date.now(),
): Promise<ReviewSessionLoad> {
  return runEffect(loadReviewSessionEffect(now));
}
