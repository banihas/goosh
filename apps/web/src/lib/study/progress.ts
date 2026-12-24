import {
  STUDY_CODING_LANGUAGES,
  type Document,
  type StudyAssessment,
  type StudyAttempt,
  type StudyCodingLanguage,
  type StudyQuestionType,
} from '../../types';
import { gradeStudyAttempt } from './grading';
import {
  studyCodingLanguageLabel,
  studyQuestionTypeLabel,
} from './labels';
import {
  reviewRatingLabel,
  type StudyReviewCard,
  type StudyReviewEvent,
  type StudyReviewRating,
  type StudyReviewState,
} from './srs';

/**
 * Pure progress selectors for the Study profile page.
 *
 * Everything here is derived from locally stored chapter checks
 * (`StudyAssessment` + `StudyAttempt`), SRS cards/events, and book metadata.
 * No fabricated activity, social counts, or network data is added.
 */

export const PROGRESS_DAY_MS = 86_400_000;
export const HEATMAP_WEEKS = 26;
export const HEATMAP_DAY_COUNT = HEATMAP_WEEKS * 7;
export const DEFAULT_RECENT_LIMIT = 8;

export const XP_PER_ANSWER = 10;
export const XP_PER_CODING_SOLVE = 20;
export const XP_PER_REVIEW = 5;

export interface ProgressLevelDefinition {
  level: number;
  rank: string;
  minXp: number;
}

/** Deterministic rank ladder derived from real study XP. */
export const PROGRESS_LEVELS: readonly ProgressLevelDefinition[] = [
  { level: 1, rank: 'Curious', minXp: 0 },
  { level: 2, rank: 'Apprentice', minXp: 100 },
  { level: 3, rank: 'Practitioner', minXp: 250 },
  { level: 4, rank: 'Scholar', minXp: 500 },
  { level: 5, rank: 'Sage', minXp: 900 },
  { level: 6, rank: 'Master', minXp: 1500 },
  { level: 7, rank: 'Luminary', minXp: 2500 },
];

/** Mastery credit per question. Wrong attempts alone earn no mastery. */
const MASTERY_SOLVED = 1;
const MASTERY_REVIEWED = 0.75;
const MASTERY_SELF_REVIEW = 0.5;

const MONTH_LABELS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const MONTH_LABELS_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const WEEKDAY_LABELS_FULL = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export const HEATMAP_WEEKDAY_LABELS = [
  'Sun',
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
] as const;

const dayFormatterCache = new Map<string, Intl.DateTimeFormat>();

function timeZoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dayFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dayFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * Local calendar day key (`YYYY-MM-DD`). Uses the device timezone when
 * `timeZone` is omitted, so midnight boundaries are respected.
 */
export function localDateKey(timestamp: number, timeZone?: string): string {
  if (!timeZone) {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }
  const parts = timeZoneFormatter(timeZone).formatToParts(new Date(timestamp));
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/** Calendar-day index (days since 1970-01-01 in the local calendar). */
export function dayNumberFromKey(dateKey: string): number {
  const [year, month, day] = dateKey.split('-').map(Number);
  return Math.floor(Date.UTC(year, (month || 1) - 1, day || 1) / PROGRESS_DAY_MS);
}

export function dateKeyFromDayNumber(dayNumber: number): string {
  const date = new Date(dayNumber * PROGRESS_DAY_MS);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function localDayNumber(timestamp: number, timeZone?: string): number {
  return dayNumberFromKey(localDateKey(timestamp, timeZone));
}

export function weekdayFromDayNumber(dayNumber: number): number {
  return new Date(dayNumber * PROGRESS_DAY_MS).getUTCDay();
}

function dateLabelFromDayNumber(dayNumber: number): string {
  const date = new Date(dayNumber * PROGRESS_DAY_MS);
  return `${WEEKDAY_LABELS_FULL[date.getUTCDay()]}, ${
    MONTH_LABELS_FULL[date.getUTCMonth()]
  } ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

export function heatmapLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

export type HeatmapLevel = 0 | 1 | 2 | 3 | 4;

export interface ProgressDay {
  day: number;
  dateKey: string;
  weekday: number;
  dateLabel: string;
  label: string;
  count: number;
  level: HeatmapLevel;
  future: boolean;
  checks: number;
  coding: number;
  reviews: number;
}

export interface HeatmapMonthLabel {
  weekIndex: number;
  label: string;
}

export interface ActivityHeatmap {
  weeks: ProgressDay[][];
  monthLabels: HeatmapMonthLabel[];
  startDay: number;
  endDay: number;
  rangeStart: string;
  rangeEnd: string;
  totalActions: number;
  activeDaysInRange: number;
  maxCount: number;
}

export interface StreakSummary {
  current: number;
  longest: number;
  activeDays: number;
  activeToday: boolean;
}

export interface MasterySummary {
  /** Questions with full (1.0) mastery. */
  mastered: number;
  total: number;
  /** Exact average mastery in [0, 1]. */
  mastery: number;
  /** Rounded percentage in [0, 100]. */
  percent: number;
}

export interface ChapterMastery extends MasterySummary {
  chapterId: string;
  title: string;
}

export interface BookMastery extends MasterySummary {
  documentId: string;
  title: string;
  chapters: ChapterMastery[];
}

export interface SkillProgress extends MasterySummary {
  key: string;
  label: string;
  documentId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  sectionLabel?: string;
}

export interface LanguageProgress {
  language: StudyCodingLanguage;
  label: string;
  total: number;
  submitted: number;
  solved: number;
  /** Solved / total coding questions for this language. */
  mastery: number;
  percent: number;
  /** Solved / submitted, or null when nothing was submitted. */
  successRate: number | null;
}

export interface SolvedSegment {
  language: StudyCodingLanguage;
  label: string;
  solved: number;
  submitted: number;
  total: number;
  /** Share of all solved coding exercises, in [0, 1]. */
  share: number;
}

export interface QuestionBreakdown {
  total: number;
  answered: number;
  solved: number;
  objective: { total: number; answered: number; solved: number; rate: number | null };
  written: { total: number; answered: number };
  coding: { total: number; submitted: number; solved: number; rate: number | null };
  /** Auto-graded correctness rate in [0, 1], or null with no graded answers. */
  correctnessRate: number | null;
}

export interface ProgressLevel {
  xp: number;
  breakdown: { answers: number; coding: number; reviews: number };
  level: number;
  rank: string;
  minXp: number;
  next: {
    level: number;
    rank: string;
    minXp: number;
    remaining: number;
    progress: number;
  } | null;
}

export type MilestoneId =
  | 'first-check'
  | 'questions-10'
  | 'questions-50'
  | 'questions-100'
  | 'streak-3'
  | 'streak-7'
  | 'streak-30'
  | 'first-coding-solve'
  | 'coding-10'
  | 'first-review';

export type MilestoneCategory = 'check' | 'questions' | 'streak' | 'coding' | 'review';

export interface Milestone {
  id: MilestoneId;
  category: MilestoneCategory;
  label: string;
  description: string;
  target: number;
  value: number;
  progress: number;
  earned: boolean;
  earnedAt: number | null;
}

export type RecentActivityKind = 'check' | 'coding' | 'review';

export interface RecentActivity {
  id: string;
  kind: RecentActivityKind;
  at: number;
  documentId: string;
  bookTitle: string;
  chapterId?: string;
  chapterTitle: string;
  assessmentId?: string;
  title: string;
  detail: string;
  href: string;
  passed?: boolean;
  language?: StudyCodingLanguage;
  rating?: StudyReviewRating;
}

export interface ProgressActivityCounts {
  checks: number;
  codingSubmissions: number;
  reviewRatings: number;
  total: number;
}

export interface StudyProgress {
  now: number;
  hasActivity: boolean;
  hasCoding: boolean;
  dueCount: number;
  streak: StreakSummary;
  heatmap: ActivityHeatmap;
  questions: QuestionBreakdown;
  languages: LanguageProgress[];
  solvedSummary: string | null;
  solvedBreakdown: SolvedSegment[];
  mastery: MasterySummary;
  documents: BookMastery[];
  skills: SkillProgress[];
  level: ProgressLevel;
  milestones: Milestone[];
  recentActivity: RecentActivity[];
  activity: ProgressActivityCounts;
}

export interface StudyProgressInput {
  now?: number;
  /** IANA timezone for day bucketing; defaults to the device timezone. */
  timeZone?: string;
  documents?: readonly Document[];
  assessments?: readonly StudyAssessment[];
  attempts?: readonly StudyAttempt[];
  reviewCards?: readonly StudyReviewCard[];
  reviewEvents?: readonly StudyReviewEvent[];
  recentLimit?: number;
}

interface QuestionState {
  key: string;
  assessmentId: string;
  questionId: string;
  documentId: string;
  chapterId: string;
  chapterTitle: string;
  sectionLabel?: string;
  type: StudyQuestionType;
  language?: StudyCodingLanguage;
  topicLabel?: string;
  title: string;
  objectiveAnswered: boolean;
  objectiveCorrect: boolean;
  writtenAnswered: boolean;
  codingSubmitted: boolean;
  codingPassed: boolean;
  cardState?: StudyReviewState;
  cardRepetitions: number;
  cardUpdatedAt: number;
}

interface DayBucket {
  checks: number;
  coding: number;
  reviews: number;
}

interface AnswerEvent {
  at: number;
  key: string;
}

function questionKey(assessmentId: string, questionId: string): string {
  return `${assessmentId}::${questionId}`;
}

function isObjectiveType(type: StudyQuestionType): boolean {
  return type === 'multiple-choice' || type === 'true-false';
}

function isWrittenType(type: StudyQuestionType): boolean {
  return type === 'short-answer' || type === 'long-answer';
}

function masteryForQuestion(question: QuestionState): number {
  if (question.objectiveCorrect || question.codingPassed) {
    return MASTERY_SOLVED;
  }
  const srs =
    question.cardState === 'review' && question.cardRepetitions > 0
      ? MASTERY_REVIEWED
      : 0;
  const written = question.writtenAnswered ? MASTERY_SELF_REVIEW : 0;
  return Math.max(srs, written);
}

function summarizeMastery(list: readonly QuestionState[]): MasterySummary {
  const total = list.length;
  if (total === 0) {
    return { mastered: 0, total: 0, mastery: 0, percent: 0 };
  }
  let sum = 0;
  let mastered = 0;
  for (const question of list) {
    const value = masteryForQuestion(question);
    sum += value;
    if (value >= MASTERY_SOLVED) mastered += 1;
  }
  const mastery = sum / total;
  return {
    mastered,
    total,
    mastery,
    percent: Math.round(mastery * 100),
  };
}

function buildHeatmap(
  now: number,
  timeZone: string | undefined,
  dayBuckets: ReadonlyMap<number, DayBucket>,
): ActivityHeatmap {
  const today = localDayNumber(now, timeZone);
  const todayWeekday = weekdayFromDayNumber(today);
  const currentWeekStart = today - todayWeekday;
  const startDay = currentWeekStart - (HEATMAP_WEEKS - 1) * 7;
  const endDay = startDay + HEATMAP_DAY_COUNT - 1;
  const weeks: ProgressDay[][] = [];
  const rawMonthLabels: HeatmapMonthLabel[] = [];
  let previousWeekMonth = -1;
  let totalActions = 0;
  let activeDaysInRange = 0;
  let maxCount = 0;

  for (let weekIndex = 0; weekIndex < HEATMAP_WEEKS; weekIndex += 1) {
    const week: ProgressDay[] = [];
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const day = startDay + weekIndex * 7 + weekday;
      const future = day > today;
      const bucket = future ? undefined : dayBuckets.get(day);
      const checks = bucket?.checks ?? 0;
      const coding = bucket?.coding ?? 0;
      const reviews = bucket?.reviews ?? 0;
      const count = checks + coding + reviews;
      const dateLabel = dateLabelFromDayNumber(day);
      if (count > 0) {
        totalActions += count;
        activeDaysInRange += 1;
        if (count > maxCount) maxCount = count;
      }
      const label = future
        ? `${dateLabel} — upcoming`
        : count === 0
          ? `${dateLabel} — no activity`
          : `${dateLabel} — ${count} study ${
              count === 1 ? 'action' : 'actions'
            }`;
      week.push({
        day,
        dateKey: dateKeyFromDayNumber(day),
        weekday,
        dateLabel,
        label,
        count,
        level: heatmapLevel(count),
        future,
        checks,
        coding,
        reviews,
      });
    }
    weeks.push(week);

    const weekStartDay = startDay + weekIndex * 7;
    const weekMonth = new Date(weekStartDay * PROGRESS_DAY_MS).getUTCMonth();
    if (weekIndex === 0 || weekMonth !== previousWeekMonth) {
      rawMonthLabels.push({
        weekIndex,
        label: MONTH_LABELS_SHORT[weekMonth],
      });
      previousWeekMonth = weekMonth;
    }
  }
  // A partial first month directly before the next month label would overlap
  // at the 12px cell pitch; drop it so every label has room.
  const monthLabels =
    rawMonthLabels.length > 1 &&
    rawMonthLabels[1].weekIndex - rawMonthLabels[0].weekIndex < 2
      ? rawMonthLabels.slice(1)
      : rawMonthLabels;

  return {
    weeks,
    monthLabels,
    startDay,
    endDay,
    rangeStart: dateKeyFromDayNumber(startDay),
    rangeEnd: dateKeyFromDayNumber(endDay),
    totalActions,
    activeDaysInRange,
    maxCount,
  };
}

function buildStreak(
  now: number,
  timeZone: string | undefined,
  dayBuckets: ReadonlyMap<number, DayBucket>,
): StreakSummary {
  const activeDaysSorted = [...dayBuckets.keys()].sort((a, b) => a - b);
  const activeSet = new Set(activeDaysSorted);
  const today = localDayNumber(now, timeZone);
  const activeToday = activeSet.has(today);
  let current = 0;
  let cursor: number | null = activeToday
    ? today
    : activeSet.has(today - 1)
      ? today - 1
      : null;
  while (cursor !== null && activeSet.has(cursor)) {
    current += 1;
    cursor -= 1;
  }

  let longest = 0;
  let run = 0;
  let previous: number | null = null;
  for (const day of activeDaysSorted) {
    run = previous !== null && day === previous + 1 ? run + 1 : 1;
    if (run > longest) longest = run;
    previous = day;
  }

  return {
    current,
    longest,
    activeDays: activeDaysSorted.length,
    activeToday,
  };
}

function earliest(values: readonly number[]): number | null {
  let result: number | null = null;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (result === null || value < result) result = value;
  }
  return result;
}

function buildLevel(
  answersAnswered: number,
  codingSolved: number,
  reviewRatings: number,
): ProgressLevel {
  const breakdown = {
    answers: answersAnswered * XP_PER_ANSWER,
    coding: codingSolved * XP_PER_CODING_SOLVE,
    reviews: reviewRatings * XP_PER_REVIEW,
  };
  const xp = breakdown.answers + breakdown.coding + breakdown.reviews;
  let current = PROGRESS_LEVELS[0];
  let next: ProgressLevelDefinition | null = null;
  for (let index = 0; index < PROGRESS_LEVELS.length; index += 1) {
    const definition = PROGRESS_LEVELS[index];
    if (xp >= definition.minXp) {
      current = definition;
      next = PROGRESS_LEVELS[index + 1] ?? null;
    } else {
      break;
    }
  }
  let nextProgress = 1;
  if (next) {
    const span = next.minXp - current.minXp;
    nextProgress =
      span > 0 ? Math.min(1, Math.max(0, (xp - current.minXp) / span)) : 0;
  }
  return {
    xp,
    breakdown,
    level: current.level,
    rank: current.rank,
    minXp: current.minXp,
    next: next
      ? {
          level: next.level,
          rank: next.rank,
          minXp: next.minXp,
          remaining: Math.max(0, next.minXp - xp),
          progress: nextProgress,
        }
      : null,
  };
}

function buildMilestones(input: {
  checkTimes: readonly number[];
  reviewTimes: readonly number[];
  answeredEvents: readonly AnswerEvent[];
  answeredCount: number;
  activeDaysSorted: readonly number[];
  longestStreak: number;
  dayLastAt: ReadonlyMap<number, number>;
  codingSolvedAt: ReadonlyMap<string, number>;
  codingSolvedCount: number;
}): Milestone[] {
  const sortedAnswerEvents = [...input.answeredEvents].sort(
    (a, b) => a.at - b.at || a.key.localeCompare(b.key),
  );
  const answerEarnedAt: number[] = [];
  const seenAnswers = new Set<string>();
  for (const event of sortedAnswerEvents) {
    if (seenAnswers.has(event.key)) continue;
    seenAnswers.add(event.key);
    answerEarnedAt.push(event.at);
  }
  const questionEarnedAt = (target: number): number | null =>
    answerEarnedAt.length >= target ? answerEarnedAt[target - 1] ?? null : null;

  const streakEarnedAt = (target: number): number | null => {
    let run = 0;
    let previous: number | null = null;
    for (const day of input.activeDaysSorted) {
      run = previous !== null && day === previous + 1 ? run + 1 : 1;
      previous = day;
      if (run >= target) {
        return input.dayLastAt.get(day) ?? day * PROGRESS_DAY_MS;
      }
    }
    return null;
  };

  const codingTimes = [...input.codingSolvedAt.values()].sort((a, b) => a - b);
  const codingEarnedAt = (target: number): number | null =>
    codingTimes.length >= target ? codingTimes[target - 1] ?? null : null;

  const firstCheckAt = earliest(input.checkTimes);
  const firstReviewAt = earliest(input.reviewTimes);

  const definitions: Array<{
    id: MilestoneId;
    category: MilestoneCategory;
    label: string;
    description: string;
    target: number;
    value: number;
    earnedAt: number | null;
  }> = [
    {
      id: 'first-check',
      category: 'check',
      label: 'First chapter check',
      description: 'Submit your first chapter check.',
      target: 1,
      value: input.checkTimes.length,
      earnedAt: firstCheckAt,
    },
    {
      id: 'questions-10',
      category: 'questions',
      label: '10 questions',
      description: 'Answer 10 questions.',
      target: 10,
      value: input.answeredCount,
      earnedAt: questionEarnedAt(10),
    },
    {
      id: 'questions-50',
      category: 'questions',
      label: '50 questions',
      description: 'Answer 50 questions.',
      target: 50,
      value: input.answeredCount,
      earnedAt: questionEarnedAt(50),
    },
    {
      id: 'questions-100',
      category: 'questions',
      label: '100 questions',
      description: 'Answer 100 questions.',
      target: 100,
      value: input.answeredCount,
      earnedAt: questionEarnedAt(100),
    },
    {
      id: 'streak-3',
      category: 'streak',
      label: '3-day streak',
      description: 'Study 3 days in a row.',
      target: 3,
      value: input.longestStreak,
      earnedAt: streakEarnedAt(3),
    },
    {
      id: 'streak-7',
      category: 'streak',
      label: '7-day streak',
      description: 'Study 7 days in a row.',
      target: 7,
      value: input.longestStreak,
      earnedAt: streakEarnedAt(7),
    },
    {
      id: 'streak-30',
      category: 'streak',
      label: '30-day streak',
      description: 'Study 30 days in a row.',
      target: 30,
      value: input.longestStreak,
      earnedAt: streakEarnedAt(30),
    },
    {
      id: 'first-coding-solve',
      category: 'coding',
      label: 'First coding solve',
      description: 'Solve your first coding exercise.',
      target: 1,
      value: input.codingSolvedCount,
      earnedAt: codingEarnedAt(1),
    },
    {
      id: 'coding-10',
      category: 'coding',
      label: '10 coding solves',
      description: 'Solve 10 coding exercises.',
      target: 10,
      value: input.codingSolvedCount,
      earnedAt: codingEarnedAt(10),
    },
    {
      id: 'first-review',
      category: 'review',
      label: 'First review',
      description: 'Rate your first review card.',
      target: 1,
      value: input.reviewTimes.length,
      earnedAt: firstReviewAt,
    },
  ];

  return definitions.map((definition) => ({
    ...definition,
    earned: definition.earnedAt !== null,
    progress: Math.min(1, definition.value / definition.target),
  }));
}

export function buildStudyProgress(
  input: StudyProgressInput = {},
): StudyProgress {
  const now = input.now ?? Date.now();
  const timeZone = input.timeZone;
  const documents = input.documents ?? [];
  const assessments = input.assessments ?? [];
  const attempts = input.attempts ?? [];
  const reviewCards = input.reviewCards ?? [];
  const reviewEvents = input.reviewEvents ?? [];
  const recentLimit = Math.max(0, input.recentLimit ?? DEFAULT_RECENT_LIMIT);

  const bookTitleById = new Map<string, string>();
  for (const book of documents) bookTitleById.set(book.id, book.title);
  const bookTitle = (documentId: string): string =>
    bookTitleById.get(documentId) ?? 'Unknown book';

  const assessmentById = new Map<string, StudyAssessment>();
  const questions = new Map<string, QuestionState>();
  for (const assessment of assessments) {
    assessmentById.set(assessment.id, assessment);
    for (const question of assessment.questions) {
      const key = questionKey(assessment.id, question.id);
      if (questions.has(key)) continue;
      const chapterId =
        question.sourceAnchor.chapterId || assessment.targetChapterId;
      const chapterTitle =
        question.sourceAnchor.chapterTitle ||
        assessment.targetChapterTitle ||
        'Untitled chapter';
      const sectionCandidate = assessment.targetTitle?.trim();
      const sectionLabel =
        sectionCandidate &&
        sectionCandidate !== assessment.targetChapterTitle &&
        sectionCandidate !== chapterTitle
          ? sectionCandidate
          : undefined;
      const language =
        question.type === 'coding' ? question.language : undefined;
      questions.set(key, {
        key,
        assessmentId: assessment.id,
        questionId: question.id,
        documentId: assessment.documentId,
        chapterId,
        chapterTitle,
        ...(sectionLabel ? { sectionLabel } : {}),
        type: question.type,
        ...(language ? { language } : {}),
        title: question.type === 'coding' ? question.title : '',
        objectiveAnswered: false,
        objectiveCorrect: false,
        writtenAnswered: false,
        codingSubmitted: false,
        codingPassed: false,
        cardRepetitions: 0,
        cardUpdatedAt: Number.NEGATIVE_INFINITY,
      });
    }
  }

  const cardById = new Map<string, StudyReviewCard>();
  for (const card of reviewCards) {
    cardById.set(card.id, card);
    const key = questionKey(card.assessmentId, card.questionId);
    let state = questions.get(key);
    if (!state) {
      const language = card.questionType === 'coding' ? card.language : undefined;
      state = {
        key,
        assessmentId: card.assessmentId,
        questionId: card.questionId,
        documentId: card.documentId,
        chapterId: card.chapterId,
        chapterTitle: card.chapterTitle || 'Untitled chapter',
        ...(card.sectionLabel ? { sectionLabel: card.sectionLabel } : {}),
        type: card.questionType,
        ...(language ? { language } : {}),
        topicLabel: card.topicLabel,
        title:
          card.question.type === 'coding'
            ? card.question.title
            : studyQuestionTypeLabel(card.questionType),
        objectiveAnswered: false,
        objectiveCorrect: false,
        writtenAnswered: false,
        codingSubmitted: false,
        codingPassed: false,
        cardRepetitions: 0,
        cardUpdatedAt: Number.NEGATIVE_INFINITY,
      };
      questions.set(key, state);
    } else {
      if (!state.sectionLabel && card.sectionLabel) {
        state.sectionLabel = card.sectionLabel;
      }
      if (!state.topicLabel) state.topicLabel = card.topicLabel;
      if (!state.chapterTitle) state.chapterTitle = card.chapterTitle;
    }
    if (card.updatedAt >= state.cardUpdatedAt) {
      state.cardState = card.state;
      state.cardRepetitions = card.repetitions;
      state.cardUpdatedAt = card.updatedAt;
    }
  }

  const dayBuckets = new Map<number, DayBucket>();
  const dayLastAt = new Map<number, number>();
  const registerAction = (
    timestamp: number,
    kind: keyof DayBucket,
  ): number | null => {
    if (!Number.isFinite(timestamp)) return null;
    const day = localDayNumber(timestamp, timeZone);
    let bucket = dayBuckets.get(day);
    if (!bucket) {
      bucket = { checks: 0, coding: 0, reviews: 0 };
      dayBuckets.set(day, bucket);
    }
    bucket[kind] += 1;
    const previous = dayLastAt.get(day);
    if (previous === undefined || timestamp > previous) {
      dayLastAt.set(day, timestamp);
    }
    return day;
  };

  const checkTimes: number[] = [];
  const answeredEvents: AnswerEvent[] = [];
  const codingSolvedAt = new Map<string, number>();
  const recent: RecentActivity[] = [];

  for (const attempt of attempts) {
    const assessment = assessmentById.get(attempt.assessmentId);
    const attemptBookId = assessment?.documentId ?? attempt.documentId;

    // Coding exercise results can be persisted before a chapter check is
    // submitted (StudyPage saves a solved exercise on its own), so include
    // results from every stored attempt, submitted or in progress.
    for (const [questionId, result] of Object.entries(
      attempt.codingResults ?? {},
    )) {
      if (!result) continue;
      const key = questionKey(attempt.assessmentId, questionId);
      let state = questions.get(key);
      if (!state) {
        const sourceQuestion = assessment?.questions.find(
          (question) => question.id === questionId,
        );
        const fallbackTitle =
          sourceQuestion && sourceQuestion.type === 'coding'
            ? sourceQuestion.title
            : 'Coding exercise';
        const language = result.language;
        state = {
          key,
          assessmentId: attempt.assessmentId,
          questionId,
          documentId: attemptBookId,
          chapterId:
            sourceQuestion?.sourceAnchor.chapterId ||
            assessment?.targetChapterId ||
            '',
          chapterTitle:
            sourceQuestion?.sourceAnchor.chapterTitle ||
            assessment?.targetChapterTitle ||
            'Coding exercise',
          type: 'coding',
          language,
          title: fallbackTitle,
          objectiveAnswered: false,
          objectiveCorrect: false,
          writtenAnswered: false,
          codingSubmitted: false,
          codingPassed: false,
          cardRepetitions: 0,
          cardUpdatedAt: Number.NEGATIVE_INFINITY,
        };
        questions.set(key, state);
      }

      const at = Number.isFinite(result.ranAt)
        ? result.ranAt
        : attempt.updatedAt ?? attempt.createdAt;
      state.codingSubmitted = true;
      if (result.passed) {
        state.codingPassed = true;
        const previous = codingSolvedAt.get(key);
        if (previous === undefined || at < previous) {
          codingSolvedAt.set(key, at);
        }
      }
      answeredEvents.push({ at, key });
      registerAction(at, 'coding');

      const languageLabel = studyCodingLanguageLabel(result.language);
      recent.push({
        id: `coding:${attempt.id}:${questionId}`,
        kind: 'coding',
        at,
        documentId: state.documentId,
        bookTitle: bookTitle(state.documentId),
        ...(state.chapterId ? { chapterId: state.chapterId } : {}),
        chapterTitle: state.chapterTitle,
        assessmentId: attempt.assessmentId,
        title: result.passed
          ? 'Coding exercise solved'
          : 'Coding exercise attempted',
        detail: `${languageLabel} · ${state.title || 'Coding exercise'}`,
        href: `/study/${attempt.assessmentId}`,
        passed: result.passed,
        language: result.language,
      });
    }

    if (attempt.status !== 'submitted') continue;
    const submittedAt =
      attempt.submittedAt ?? attempt.updatedAt ?? attempt.createdAt;
    checkTimes.push(submittedAt);
    registerAction(submittedAt, 'checks');

    if (assessment) {
      const grade = gradeStudyAttempt(assessment, attempt);
      for (const result of grade.results) {
        if (!result.answered) continue;
        const key = questionKey(assessment.id, result.questionId);
        const state = questions.get(key);
        if (!state || state.type === 'coding') continue;
        if (isObjectiveType(state.type)) {
          state.objectiveAnswered = true;
          if (result.status === 'correct') state.objectiveCorrect = true;
        } else if (isWrittenType(state.type)) {
          state.writtenAnswered = true;
        }
        answeredEvents.push({ at: submittedAt, key });
      }
    }

    const objectiveScore = attempt.objectiveScore ?? 0;
    const objectiveTotal = attempt.objectiveTotal ?? 0;
    const codingTotal = attempt.codingTotal ?? 0;
    const codingSolved = attempt.codingSolved ?? 0;
    const detailParts: string[] = [];
    if (objectiveTotal > 0) {
      detailParts.push(`${objectiveScore}/${objectiveTotal} objective`);
    }
    if (codingTotal > 0) {
      detailParts.push(`${codingSolved}/${codingTotal} coding`);
    }
    const chapterTitle = assessment
      ? assessment.targetTitle?.trim() ||
        assessment.targetChapterTitle ||
        'Chapter check'
      : 'Chapter check';
    const chapterId = assessment?.targetChapterId ?? '';
    recent.push({
      id: `check:${attempt.id}`,
      kind: 'check',
      at: submittedAt,
      documentId: attemptBookId,
      bookTitle: bookTitle(attemptBookId),
      ...(chapterId ? { chapterId } : {}),
      chapterTitle,
      assessmentId: attempt.assessmentId,
      title: 'Chapter check submitted',
      detail: detailParts.length > 0 ? detailParts.join(' · ') : 'Submitted',
      href: `/study/${attempt.assessmentId}`,
    });
  }

  const reviewTimes: number[] = [];
  for (const event of reviewEvents) {
    const at = event.createdAt;
    reviewTimes.push(at);
    registerAction(at, 'reviews');
    const card = cardById.get(event.cardId);
    const language = event.language ?? card?.language;
    const topicLabel =
      card?.topicLabel ?? studyQuestionTypeLabel(event.questionType);
    const chapterTitle = card?.chapterTitle || 'Review';
    const languageLabel =
      language && event.questionType === 'coding'
        ? ` (${studyCodingLanguageLabel(language)})`
        : '';
    recent.push({
      id: `review:${event.id}`,
      kind: 'review',
      at,
      documentId: event.documentId,
      bookTitle: bookTitle(event.documentId),
      chapterId: event.chapterId || card?.chapterId || undefined,
      chapterTitle,
      title: 'Reviewed a question',
      detail: `${reviewRatingLabel(event.rating)} · ${topicLabel}${languageLabel}`,
      href: '/review',
      rating: event.rating,
      ...(language ? { language } : {}),
    });
  }

  const questionStates = [...questions.values()];
  const objectiveStates = questionStates.filter((question) =>
    isObjectiveType(question.type),
  );
  const writtenStates = questionStates.filter((question) =>
    isWrittenType(question.type),
  );
  const codingStates = questionStates.filter(
    (question) => question.type === 'coding',
  );

  const objectiveAnswered = objectiveStates.filter(
    (question) => question.objectiveAnswered,
  ).length;
  const objectiveSolved = objectiveStates.filter(
    (question) => question.objectiveCorrect,
  ).length;
  const writtenAnswered = writtenStates.filter(
    (question) => question.writtenAnswered,
  ).length;
  const codingSubmitted = codingStates.filter(
    (question) => question.codingSubmitted,
  ).length;
  const codingSolved = codingStates.filter(
    (question) => question.codingPassed,
  ).length;
  const questionsAnswered = questionStates.filter(
    (question) =>
      question.objectiveAnswered ||
      question.writtenAnswered ||
      question.codingSubmitted,
  ).length;
  const questionsSolved = objectiveSolved + codingSolved;
  const autoAnswered = objectiveAnswered + codingSubmitted;

  const languages: LanguageProgress[] = STUDY_CODING_LANGUAGES.map(
    (language) => {
      const list = codingStates.filter(
        (question) => question.language === language,
      );
      const total = list.length;
      const submitted = list.filter(
        (question) => question.codingSubmitted,
      ).length;
      const solved = list.filter((question) => question.codingPassed).length;
      const mastery = total > 0 ? solved / total : 0;
      return {
        language,
        label: studyCodingLanguageLabel(language),
        total,
        submitted,
        solved,
        mastery,
        percent: Math.round(mastery * 100),
        successRate: submitted > 0 ? solved / submitted : null,
      };
    },
  );
  const hasCoding =
    codingStates.length > 0 ||
    languages.some(
      (language) =>
        language.total > 0 ||
        language.submitted > 0 ||
        language.solved > 0,
    );
  const solvedSegmentsTotal = languages.reduce(
    (sum, language) => sum + language.solved,
    0,
  );
  const solvedBreakdown: SolvedSegment[] = languages
    .filter((language) => language.solved > 0)
    .map((language) => ({
      language: language.language,
      label: language.label,
      solved: language.solved,
      submitted: language.submitted,
      total: language.total,
      share:
        solvedSegmentsTotal > 0 ? language.solved / solvedSegmentsTotal : 0,
    }));
  const solvedSummary = hasCoding
    ? solvedBreakdown.length > 0
      ? `Solved: ${solvedBreakdown
          .map((segment) => `${segment.label} ${segment.solved}`)
          .join(', ')}`
      : 'Solved: none yet'
    : null;

  const mastery = summarizeMastery(questionStates);

  const questionsByBook = new Map<string, QuestionState[]>();
  for (const question of questionStates) {
    const list = questionsByBook.get(question.documentId);
    if (list) list.push(question);
    else questionsByBook.set(question.documentId, [question]);
  }
  const bookMastery: BookMastery[] = [...questionsByBook.entries()]
    .map(([documentId, list]) => {
      const byChapter = new Map<string, QuestionState[]>();
      for (const question of list) {
        const chapterKey = question.chapterId || '';
        const chapterList = byChapter.get(chapterKey);
        if (chapterList) chapterList.push(question);
        else byChapter.set(chapterKey, [question]);
      }
      const chapters: ChapterMastery[] = [...byChapter.entries()]
        .map(([chapterId, chapterList]) => ({
          chapterId,
          title: chapterList[0]?.chapterTitle || 'Untitled chapter',
          ...summarizeMastery(chapterList),
        }))
        .sort(
          (a, b) =>
            a.title.localeCompare(b.title) ||
            a.chapterId.localeCompare(b.chapterId),
        );
      return {
        documentId,
        title: bookTitle(documentId),
        ...summarizeMastery(list),
        chapters,
      };
    })
    .sort(
      (a, b) => a.title.localeCompare(b.title) || a.documentId.localeCompare(b.documentId),
    );

  const skillGroups = new Map<
    string,
    {
      documentId: string;
      chapterId: string;
      chapterTitle: string;
      sectionLabel?: string;
      list: QuestionState[];
    }
  >();
  for (const question of questionStates) {
    const sectionLabel = question.sectionLabel?.trim() || undefined;
    const chapterId = question.chapterId || '';
    const key = `${question.documentId}::${chapterId}::${sectionLabel ?? ''}`;
    let group = skillGroups.get(key);
    if (!group) {
      group = {
        documentId: question.documentId,
        chapterId,
        chapterTitle: question.chapterTitle || 'Untitled chapter',
        ...(sectionLabel ? { sectionLabel } : {}),
        list: [],
      };
      skillGroups.set(key, group);
    }
    group.list.push(question);
  }
  const skills: SkillProgress[] = [...skillGroups.entries()]
    .map(([key, group]) => {
      const label = group.sectionLabel
        ? `${group.chapterTitle} · ${group.sectionLabel}`
        : group.chapterTitle;
      return {
        key,
        label,
        documentId: group.documentId,
        bookTitle: bookTitle(group.documentId),
        chapterId: group.chapterId,
        chapterTitle: group.chapterTitle,
        ...(group.sectionLabel
          ? { sectionLabel: group.sectionLabel }
          : {}),
        ...summarizeMastery(group.list),
      };
    })
    .sort(
      (a, b) =>
        b.mastery - a.mastery ||
        b.total - a.total ||
        a.label.localeCompare(b.label) ||
        a.bookTitle.localeCompare(b.bookTitle),
    );

  const activityBuckets = [...dayBuckets.values()];
  const activity: ProgressActivityCounts = {
    checks: activityBuckets.reduce((sum, bucket) => sum + bucket.checks, 0),
    codingSubmissions: activityBuckets.reduce(
      (sum, bucket) => sum + bucket.coding,
      0,
    ),
    reviewRatings: activityBuckets.reduce(
      (sum, bucket) => sum + bucket.reviews,
      0,
    ),
    total: 0,
  };
  activity.total =
    activity.checks + activity.codingSubmissions + activity.reviewRatings;

  const streak = buildStreak(now, timeZone, dayBuckets);
  const heatmap = buildHeatmap(now, timeZone, dayBuckets);
  const level = buildLevel(
    objectiveAnswered + writtenAnswered,
    codingSolved,
    reviewEvents.length,
  );

  const activeDaysSorted = [...dayBuckets.keys()].sort((a, b) => a - b);
  const milestones = buildMilestones({
    checkTimes,
    reviewTimes,
    answeredEvents,
    answeredCount: questionsAnswered,
    activeDaysSorted,
    longestStreak: streak.longest,
    dayLastAt,
    codingSolvedAt,
    codingSolvedCount: codingSolved,
  });

  recent.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));

  let dueCount = 0;
  for (const card of reviewCards) {
    if (card.dueAt <= now) dueCount += 1;
  }

  return {
    now,
    hasActivity: activity.total > 0,
    hasCoding,
    dueCount,
    streak,
    heatmap,
    questions: {
      total: questionStates.length,
      answered: questionsAnswered,
      solved: questionsSolved,
      objective: {
        total: objectiveStates.length,
        answered: objectiveAnswered,
        solved: objectiveSolved,
        rate: objectiveAnswered > 0 ? objectiveSolved / objectiveAnswered : null,
      },
      written: {
        total: writtenStates.length,
        answered: writtenAnswered,
      },
      coding: {
        total: codingStates.length,
        submitted: codingSubmitted,
        solved: codingSolved,
        rate: codingSubmitted > 0 ? codingSolved / codingSubmitted : null,
      },
      correctnessRate:
        autoAnswered > 0 ? (objectiveSolved + codingSolved) / autoAnswered : null,
    },
    languages,
    solvedSummary,
    solvedBreakdown,
    mastery,
    documents: bookMastery,
    skills,
    level,
    milestones,
    recentActivity: recent.slice(0, recentLimit),
    activity,
  };
}
