import type {
  StudyAssessment,
  StudyAttempt,
  StudyCodingLanguage,
  StudyQuestion,
  StudyQuestionType,
} from '../../types';
import { gradeStudyAttempt, type StudyQuestionResultStatus } from './grading';
import { newLocalSeed } from './ids';
import {
  studyCodingLanguageLabel,
  studyQuestionTypeLabel,
} from './labels';

/**
 * Spaced-repetition model for chapter-check questions.
 *
 * The scheduling rules are a deterministic, modern SM-2 variant:
 *
 * - Ease starts at 2.5 and is bounded to [1.3, 2.8]. Each rating moves ease
 *   by a fixed step: Again -0.20, Hard -0.15, Good 0, Easy +0.15.
 * - Graduated `review` cards grow their interval by rating:
 *     Again: lapses + 1, repetitions -> 0, state -> relearning, 10 min step
 *     Hard:  next = round(max(1, interval * 1.2))
 *     Good:  next = round(max(1, interval * ease'))
 *     Easy:  next = round(max(1, interval * ease' * 1.3))
 *   where `ease'` is the updated ease. All review intervals are at least 1 day.
 * - Cards in `new`, `learning`, or `relearning` graduate on a successful
 *   rating: Hard -> 1 day, Good -> 2 days, Easy -> 4 days (again updating
 *   ease). Again keeps/enters the learning state with a 10 minute step and
 *   resets repetitions to 0.
 * - Due dates are epoch milliseconds: `dueAt = now + intervalDays * DAY` for
 *   graduated cards and `now + 10 * MINUTE` for learning steps.
 *
 * New cards created from a submitted chapter check are seeded without a
 * successful repetition: incorrect, failed coding, and unanswered questions
 * start in `learning` and are due immediately; answered written responses get
 * a 1 day first interval; correct objective questions get 2 days; passed
 * coding questions get 3 days.
 */

export type StudyReviewState = 'new' | 'learning' | 'review' | 'relearning';
export type StudyReviewRating = 'again' | 'hard' | 'good' | 'easy';

export const RATING_ORDER: readonly StudyReviewRating[] = [
  'again',
  'hard',
  'good',
  'easy',
];

export const REVIEW_MINUTE_MS = 60_000;
export const REVIEW_HOUR_MS = 3_600_000;
export const REVIEW_DAY_MS = 86_400_000;
export const DEFAULT_REVIEW_EASE = 2.5;
export const MIN_REVIEW_EASE = 1.3;
export const MAX_REVIEW_EASE = 2.8;
export const AGAIN_STEP_MINUTES = 10;
export const HARD_FIRST_INTERVAL_DAYS = 1;
export const GOOD_FIRST_INTERVAL_DAYS = 2;
export const EASY_FIRST_INTERVAL_DAYS = 4;
export const HARD_REVIEW_MULTIPLIER = 1.2;
export const EASY_REVIEW_BONUS = 1.3;

export interface StudyReviewCard {
  id: string;
  documentId: string;
  assessmentId: string;
  questionId: string;
  chapterId: string;
  chapterTitle: string;
  /** Narrow section / target title when the check was scoped to one. */
  sectionLabel?: string;
  /** Human-readable grouping label for dashboards (chapter · section · type). */
  topicLabel: string;
  questionType: StudyQuestionType;
  /** Coding language for hands-on questions. */
  language?: StudyCodingLanguage;
  /** Self-contained snapshot of the question so reviews never need the source. */
  question: StudyQuestion;
  state: StudyReviewState;
  dueAt: number;
  intervalDays: number;
  ease: number;
  repetitions: number;
  lapses: number;
  lastReviewedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface StudyReviewEvent {
  id: string;
  cardId: string;
  documentId: string;
  chapterId: string;
  questionType: StudyQuestionType;
  language?: StudyCodingLanguage;
  rating: StudyReviewRating;
  previousState: StudyReviewState;
  nextState: StudyReviewState;
  previousIntervalDays: number;
  nextIntervalDays: number;
  reviewDurationMs?: number;
  createdAt: number;
}

export interface ReviewQueueSummary {
  dueCount: number;
  totalCards: number;
  /** Earliest due time across all cards, or null when the queue is empty. */
  nextDueAt: number | null;
}

export function reviewCardId(assessmentId: string, questionId: string): string {
  return `review:${assessmentId}:${questionId}`;
}

export function clampReviewEase(ease: number): number {
  const safe = Number.isFinite(ease) ? ease : DEFAULT_REVIEW_EASE;
  return Math.round(
    Math.min(MAX_REVIEW_EASE, Math.max(MIN_REVIEW_EASE, safe)) * 100,
  ) / 100;
}

function easeDelta(rating: StudyReviewRating): number {
  if (rating === 'again') return -0.2;
  if (rating === 'hard') return -0.15;
  if (rating === 'easy') return 0.15;
  return 0;
}

/**
 * Pure deterministic scheduler. Returns a new card and never mutates the
 * input, so callers can safely preview rating intervals.
 */
export function scheduleReview(
  card: StudyReviewCard,
  rating: StudyReviewRating,
  now: number = Date.now(),
): StudyReviewCard {
  const currentEase = clampReviewEase(card.ease);
  const ease = clampReviewEase(currentEase + easeDelta(rating));
  const base: StudyReviewCard = {
    ...card,
    ease,
    lastReviewedAt: now,
    updatedAt: now,
  };

  if (card.state === 'review') {
    const interval = Math.max(1, card.intervalDays > 0 ? card.intervalDays : 1);
    if (rating === 'again') {
      return {
        ...base,
        state: 'relearning',
        dueAt: now + AGAIN_STEP_MINUTES * REVIEW_MINUTE_MS,
        intervalDays: 0,
        repetitions: 0,
        lapses: card.lapses + 1,
      };
    }
    const multiplier =
      rating === 'hard'
        ? HARD_REVIEW_MULTIPLIER
        : rating === 'easy'
          ? ease * EASY_REVIEW_BONUS
          : ease;
    const intervalDays = Math.max(1, Math.round(interval * multiplier));
    return {
      ...base,
      state: 'review',
      dueAt: now + intervalDays * REVIEW_DAY_MS,
      intervalDays,
      repetitions: card.repetitions + 1,
      lapses: card.lapses,
    };
  }

  // New, learning, and relearning cards move through short learning steps.
  if (rating === 'again') {
    return {
      ...base,
      state: card.state === 'relearning' ? 'relearning' : 'learning',
      dueAt: now + AGAIN_STEP_MINUTES * REVIEW_MINUTE_MS,
      intervalDays: 0,
      repetitions: 0,
      lapses: card.lapses,
    };
  }
  const intervalDays =
    rating === 'hard'
      ? HARD_FIRST_INTERVAL_DAYS
      : rating === 'easy'
        ? EASY_FIRST_INTERVAL_DAYS
        : GOOD_FIRST_INTERVAL_DAYS;
  return {
    ...base,
    state: 'review',
    dueAt: now + intervalDays * REVIEW_DAY_MS,
    intervalDays,
    repetitions: card.repetitions + 1,
    lapses: card.lapses,
  };
}

export function reviewRatingLabel(rating: StudyReviewRating): string {
  if (rating === 'again') return 'Again';
  if (rating === 'hard') return 'Hard';
  if (rating === 'good') return 'Good';
  return 'Easy';
}

/** Concise duration copy such as "10 minutes", "1 day", or "2 days". */
export function formatReviewDuration(ms: number): string {
  const span = Math.max(0, ms);
  if (span < REVIEW_MINUTE_MS) return 'under a minute';
  if (span < REVIEW_HOUR_MS) {
    const minutes = Math.max(1, Math.round(span / REVIEW_MINUTE_MS));
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  if (span < REVIEW_DAY_MS) {
    const hours = Math.max(1, Math.round(span / REVIEW_HOUR_MS));
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  const days = Math.max(1, Math.round(span / REVIEW_DAY_MS));
  return `${days} day${days === 1 ? '' : 's'}`;
}

export function formatReviewDueLabel(
  dueAt: number,
  now: number = Date.now(),
): string {
  if (dueAt <= now) return 'due now';
  return `in ${formatReviewDuration(dueAt - now)}`;
}

export interface ReviewRatingOption {
  rating: StudyReviewRating;
  label: string;
  scheduled: StudyReviewCard;
  dueLabel: string;
}

/** Deterministic preview of all four rating outcomes for button hints. */
export function reviewRatingOptions(
  card: StudyReviewCard,
  now: number = Date.now(),
): ReviewRatingOption[] {
  return RATING_ORDER.map((rating) => {
    const scheduled = scheduleReview(card, rating, now);
    return {
      rating,
      label: reviewRatingLabel(rating),
      scheduled,
      dueLabel: formatReviewDueLabel(scheduled.dueAt, now),
    };
  });
}

export function createReviewEvent(
  previous: StudyReviewCard,
  next: StudyReviewCard,
  rating: StudyReviewRating,
  options: {
    now?: number;
    id?: string;
    reviewDurationMs?: number;
  } = {},
): StudyReviewEvent {
  const createdAt = options.now ?? next.updatedAt;
  const duration =
    options.reviewDurationMs !== undefined &&
    Number.isFinite(options.reviewDurationMs)
      ? Math.max(0, Math.round(options.reviewDurationMs))
      : undefined;
  return {
    id: options.id ?? `review-event-${newLocalSeed()}`,
    cardId: previous.id,
    documentId: previous.documentId,
    chapterId: previous.chapterId,
    questionType: previous.questionType,
    ...(previous.language ? { language: previous.language } : {}),
    rating,
    previousState: previous.state,
    nextState: next.state,
    previousIntervalDays: previous.intervalDays,
    nextIntervalDays: next.intervalDays,
    ...(duration !== undefined ? { reviewDurationMs: duration } : {}),
    createdAt,
  };
}

export function sortReviewCardsByDue(
  cards: readonly StudyReviewCard[],
): StudyReviewCard[] {
  return [...cards].sort(
    (a, b) =>
      a.dueAt - b.dueAt ||
      a.createdAt - b.createdAt ||
      a.id.localeCompare(b.id),
  );
}

export function sortReviewEvents(
  events: readonly StudyReviewEvent[],
): StudyReviewEvent[] {
  return [...events].sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
}

export function summarizeReviewCards(
  cards: readonly StudyReviewCard[],
  now: number = Date.now(),
): ReviewQueueSummary {
  let dueCount = 0;
  let nextDueAt: number | null = null;
  for (const card of cards) {
    if (card.dueAt <= now) dueCount += 1;
    if (nextDueAt === null || card.dueAt < nextDueAt) nextDueAt = card.dueAt;
  }
  return { dueCount, totalCards: cards.length, nextDueAt };
}

function cloneStudyQuestion(question: StudyQuestion): StudyQuestion {
  if (typeof structuredClone === 'function') return structuredClone(question);
  return JSON.parse(JSON.stringify(question)) as StudyQuestion;
}

export function studyReviewTopicLabel(input: {
  chapterTitle: string;
  sectionLabel?: string;
  questionType: StudyQuestionType;
  language?: StudyCodingLanguage;
}): string {
  const typeLabel =
    input.questionType === 'coding'
      ? `Hands-on coding${
          input.language ? ` (${studyCodingLanguageLabel(input.language)})` : ''
        }`
      : studyQuestionTypeLabel(input.questionType);
  const parts: string[] = [];
  for (const part of [input.chapterTitle, input.sectionLabel, typeLabel]) {
    const trimmed = part?.trim();
    if (trimmed && !parts.includes(trimmed)) parts.push(trimmed);
  }
  return parts.join(' · ');
}

interface InitialSchedule {
  state: StudyReviewState;
  dueAt: number;
  intervalDays: number;
}

function initialReviewSchedule(
  question: StudyQuestion,
  status: StudyQuestionResultStatus,
  now: number,
): InitialSchedule {
  if (status === 'correct') {
    const intervalDays = question.type === 'coding' ? 3 : 2;
    return {
      state: 'review',
      dueAt: now + intervalDays * REVIEW_DAY_MS,
      intervalDays,
    };
  }
  if (status === 'self-review') {
    return {
      state: 'review',
      dueAt: now + REVIEW_DAY_MS,
      intervalDays: 1,
    };
  }
  // Incorrect, unanswered, and failed coding checks return immediately.
  return { state: 'learning', dueAt: now, intervalDays: 0 };
}

/**
 * Pure card seeding from a submitted chapter check. Deterministic ids make
 * repeated submits idempotent; the service filters out cards that already
 * exist so re-submits never reset scheduling progress.
 */
export function buildReviewCards(
  assessment: StudyAssessment,
  attempt: StudyAttempt,
  now: number = Date.now(),
): StudyReviewCard[] {
  if (attempt.status !== 'submitted') return [];
  const grade = gradeStudyAttempt(assessment, attempt);
  const statusByQuestion = new Map(
    grade.results.map((result) => [result.questionId, result.status]),
  );
  return assessment.questions.map((question) => {
    const status = statusByQuestion.get(question.id) ?? 'unanswered';
    const schedule = initialReviewSchedule(question, status, now);
    const chapterId =
      question.sourceAnchor.chapterId || assessment.targetChapterId;
    const chapterTitle =
      question.sourceAnchor.chapterTitle || assessment.targetChapterTitle;
    const sectionLabel =
      assessment.targetTitle &&
      assessment.targetTitle !== assessment.targetChapterTitle &&
      assessment.targetTitle !== chapterTitle
        ? assessment.targetTitle
        : undefined;
    const language =
      question.type === 'coding' ? question.language : undefined;
    return {
      id: reviewCardId(assessment.id, question.id),
      documentId: assessment.documentId,
      assessmentId: assessment.id,
      questionId: question.id,
      chapterId,
      chapterTitle,
      ...(sectionLabel ? { sectionLabel } : {}),
      topicLabel: studyReviewTopicLabel({
        chapterTitle,
        ...(sectionLabel ? { sectionLabel } : {}),
        questionType: question.type,
        ...(language ? { language } : {}),
      }),
      questionType: question.type,
      ...(language ? { language } : {}),
      question: cloneStudyQuestion(question),
      ...schedule,
      ease: DEFAULT_REVIEW_EASE,
      repetitions: 0,
      lapses: 0,
      lastReviewedAt: null,
      createdAt: now,
      updatedAt: now,
    };
  });
}
