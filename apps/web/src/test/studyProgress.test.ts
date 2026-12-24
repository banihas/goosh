import { describe, expect, it } from 'vitest';
import {
  type Document,
  type StudyAnswerDraft,
  type StudyAssessment,
  type StudyAttempt,
  type StudyCodingLanguage,
  type StudyCodingQuestion,
  type StudyCodingResult,
  type StudyMultipleChoiceQuestion,
  type StudyQuestion,
  type StudyShortAnswerQuestion,
  type StudyTrueFalseQuestion,
} from '../types';
import {
  createStudyAttempt,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
  withCodingResults,
} from '../lib/study/grading';
import {
  buildStudyProgress,
  heatmapLevel,
  localDateKey,
  HEATMAP_DAY_COUNT,
  HEATMAP_WEEKS,
  PROGRESS_LEVELS,
  type Milestone,
  type ProgressDay,
  type StudyProgress,
} from '../lib/study/progress';
import {
  DEFAULT_REVIEW_EASE,
  type StudyReviewCard,
  type StudyReviewEvent,
} from '../lib/study/srs';

const DAY = 86_400_000;
const HOUR = 3_600_000;

function book(id: string, title: string): Document {
  const now = Date.UTC(2026, 0, 1);
  return {
    id,
    format: 'pdf',
    title,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `hash-${id}`,
    pageCount: 10,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
  };
}

function anchor(chapterId = 'c1', chapterTitle = 'Graphs') {
  return {
    chapterId,
    chapterTitle,
    paragraphId: `p-${chapterId}`,
    excerpt: 'Excerpt.',
    page: 1,
  };
}

function mc(
  id: string,
  overrides: Partial<StudyMultipleChoiceQuestion> = {},
): StudyMultipleChoiceQuestion {
  return {
    id,
    type: 'multiple-choice',
    prompt: `Question ${id}?`,
    options: ['Alpha', 'Beta', 'Gamma'],
    correctOptionIndex: 1,
    explanation: 'Beta is correct.',
    sourceAnchor: anchor(),
    ...overrides,
  };
}

function tf(id: string): StudyTrueFalseQuestion {
  return {
    id,
    type: 'true-false',
    prompt: `True or false ${id}?`,
    correctAnswer: true,
    explanation: 'It is true.',
    sourceAnchor: anchor(),
  };
}

function shortAnswer(id: string): StudyShortAnswerQuestion {
  return {
    id,
    type: 'short-answer',
    prompt: `Explain ${id}.`,
    referenceAnswer: 'A reference answer.',
    keyPoints: ['Point one'],
    explanation: 'Because.',
    sourceAnchor: anchor(),
  };
}

function coding(
  id: string,
  language: StudyCodingLanguage,
  overrides: Partial<StudyCodingQuestion> = {},
): StudyCodingQuestion {
  return {
    id,
    type: 'coding',
    language,
    title: `${language} exercise ${id}`,
    prompt: `Write ${id}.`,
    starterCode: '',
    referenceSolution: 'return 1',
    tests: [],
    explanation: 'A solution.',
    sourceAnchor: anchor(),
    ...overrides,
  };
}

function assessment(input: {
  id: string;
  documentId: string;
  questions: StudyQuestion[];
  targetChapterId?: string;
  targetChapterTitle?: string;
  targetTitle?: string;
}): StudyAssessment {
  const targetChapterId = input.targetChapterId ?? 'c1';
  const targetChapterTitle = input.targetChapterTitle ?? 'Graphs';
  return {
    id: input.id,
    documentId: input.documentId,
    contentHash: `hash-${input.documentId}`,
    scope: 'chapter',
    targetChapterId,
    targetChapterTitle,
    ...(input.targetTitle ? { targetTitle: input.targetTitle } : {}),
    questions: input.questions,
    generator: { providerBaseUrl: 'https://mock.test/v1', model: 'mock' },
    generatorVersion: 'test',
    contextSummary: {
      charBudget: null,
      includedCharacters: 10,
      includedChapterIds: [targetChapterId],
      omittedChapterIds: [],
      omittedEarlierMaterial: false,
      truncated: false,
    },
    createdAt: 1,
  };
}

function answerFor(question: StudyQuestion, correct: boolean): StudyAnswerDraft {
  if (question.type === 'multiple-choice') {
    return {
      questionId: question.id,
      selectedOptionIndex: correct
        ? question.correctOptionIndex
        : (question.correctOptionIndex + 1) % question.options.length,
      trueFalseAnswer: null,
      shortAnswerText: '',
    };
  }
  if (question.type === 'true-false') {
    return {
      questionId: question.id,
      selectedOptionIndex: null,
      trueFalseAnswer: correct
        ? question.correctAnswer
        : !question.correctAnswer,
      shortAnswerText: '',
    };
  }
  if (question.type === 'short-answer' || question.type === 'long-answer') {
    return {
      questionId: question.id,
      selectedOptionIndex: null,
      trueFalseAnswer: null,
      shortAnswerText: 'Written response.',
    };
  }
  return {
    questionId: question.id,
    selectedOptionIndex: null,
    trueFalseAnswer: null,
    shortAnswerText: '',
    codeText: 'return 1',
  };
}

function codingResult(
  question: StudyCodingQuestion,
  passed: boolean,
  ranAt: number,
): StudyCodingResult {
  return {
    questionId: question.id,
    language: question.language,
    passed,
    results: [],
    ranAt,
  };
}

function submittedAttempt(
  test: StudyAssessment,
  input: {
    id?: string;
    submittedAt: number;
    answers?: Record<string, StudyAnswerDraft>;
    codingResults?: Record<string, StudyCodingResult>;
  },
): StudyAttempt {
  let attempt = createStudyAttempt(test, {
    now: input.submittedAt - 2 * HOUR,
    id: input.id,
  });
  for (const draft of Object.values(input.answers ?? {})) {
    attempt = updateStudyAttemptAnswer(
      attempt,
      draft,
      input.submittedAt - HOUR,
    );
  }
  if (input.codingResults) {
    attempt = withCodingResults(
      attempt,
      input.codingResults,
      input.submittedAt - 30 * 60_000,
    );
  }
  return submitStudyAttempt(test, attempt, input.submittedAt);
}

function inProgressAttempt(
  test: StudyAssessment,
  input: {
    id?: string;
    createdAt: number;
    codingResults?: Record<string, StudyCodingResult>;
  },
): StudyAttempt {
  let attempt = createStudyAttempt(test, {
    now: input.createdAt,
    id: input.id,
  });
  if (input.codingResults) {
    attempt = withCodingResults(attempt, input.codingResults, input.createdAt);
  }
  return attempt;
}

function makeCard(overrides: Partial<StudyReviewCard> = {}): StudyReviewCard {
  const question = overrides.question ?? mc('q-card');
  return {
    id: `review:${overrides.assessmentId ?? 'a1'}:${overrides.questionId ?? question.id}`,
    documentId: 'b1',
    assessmentId: 'a1',
    questionId: question.id,
    chapterId: 'c1',
    chapterTitle: 'Graphs',
    topicLabel: 'Graphs · Multiple choice',
    questionType: question.type,
    ...(question.type === 'coding' ? { language: question.language } : {}),
    question,
    state: 'learning',
    dueAt: 0,
    intervalDays: 0,
    ease: DEFAULT_REVIEW_EASE,
    repetitions: 0,
    lapses: 0,
    lastReviewedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function reviewEvent(
  id: string,
  createdAt: number,
  overrides: Partial<StudyReviewEvent> = {},
): StudyReviewEvent {
  return {
    id,
    cardId: 'review:a1:q1',
    documentId: 'b1',
    chapterId: 'c1',
    questionType: 'multiple-choice',
    rating: 'good',
    previousState: 'learning',
    nextState: 'review',
    previousIntervalDays: 0,
    nextIntervalDays: 2,
    createdAt,
    ...overrides,
  };
}

function cellAt(
  progress: StudyProgress,
  dateKey: string,
): ProgressDay | undefined {
  return progress.heatmap.weeks
    .flat()
    .find((day) => day.dateKey === dateKey);
}

function milestone(
  milestones: readonly Milestone[],
  id: Milestone['id'],
): Milestone {
  const found = milestones.find((item) => item.id === id);
  if (!found) throw new Error(`Missing milestone ${id}`);
  return found;
}

describe('buildStudyProgress empty state', () => {
  it('returns honest zeroes and an aligned 26-week grid with no data', () => {
    const now = Date.UTC(2026, 2, 15, 12, 0, 0);
    const progress = buildStudyProgress({ now, timeZone: 'UTC' });

    expect(progress.hasActivity).toBe(false);
    expect(progress.hasCoding).toBe(false);
    expect(progress.dueCount).toBe(0);
    expect(progress.streak).toEqual({
      current: 0,
      longest: 0,
      activeDays: 0,
      activeToday: false,
    });
    expect(progress.heatmap.weeks).toHaveLength(HEATMAP_WEEKS);
    expect(progress.heatmap.weeks.every((week) => week.length === 7)).toBe(
      true,
    );
    const days = progress.heatmap.weeks.flat();
    expect(days).toHaveLength(HEATMAP_DAY_COUNT);
    expect(progress.heatmap.rangeStart).toBe('2025-09-21');
    expect(progress.heatmap.rangeEnd).toBe('2026-03-21');
    expect(days[0]).toMatchObject({
      dateKey: '2025-09-21',
      weekday: 0,
      future: false,
    });
    expect(days[days.length - 1]).toMatchObject({
      dateKey: '2026-03-21',
      weekday: 6,
    });
    expect(days.filter((day) => day.future)).toHaveLength(6);
    expect(days.every((day) => day.count === 0 && day.level === 0)).toBe(true);
    expect(progress.heatmap.monthLabels).toEqual([
      { weekIndex: 0, label: 'Sep' },
      { weekIndex: 2, label: 'Oct' },
      { weekIndex: 6, label: 'Nov' },
      { weekIndex: 11, label: 'Dec' },
      { weekIndex: 15, label: 'Jan' },
      { weekIndex: 19, label: 'Feb' },
      { weekIndex: 23, label: 'Mar' },
    ]);
    expect(progress.questions).toEqual({
      total: 0,
      answered: 0,
      solved: 0,
      objective: { total: 0, answered: 0, solved: 0, rate: null },
      written: { total: 0, answered: 0 },
      coding: { total: 0, submitted: 0, solved: 0, rate: null },
      correctnessRate: null,
    });
    expect(progress.languages.map((language) => language.label)).toEqual([
      'JavaScript',
      'TypeScript',
      'Python',
      'Go',
      'Rust',
      'SQL',
    ]);
    expect(progress.languages.every((language) => language.total === 0)).toBe(
      true,
    );
    expect(progress.solvedSummary).toBeNull();
    expect(progress.solvedBreakdown).toEqual([]);
    expect(progress.mastery).toEqual({
      mastered: 0,
      total: 0,
      mastery: 0,
      percent: 0,
    });
    expect(progress.documents).toEqual([]);
    expect(progress.skills).toEqual([]);
    expect(progress.level).toMatchObject({
      xp: 0,
      level: 1,
      rank: 'Curious',
      minXp: 0,
      next: {
        level: 2,
        rank: 'Apprentice',
        minXp: 100,
        remaining: 100,
        progress: 0,
      },
    });
    expect(progress.milestones.every((item) => !item.earned)).toBe(true);
    expect(progress.milestones.every((item) => item.earnedAt === null)).toBe(
      true,
    );
    expect(progress.recentActivity).toEqual([]);
    expect(progress.activity).toEqual({
      checks: 0,
      codingSubmissions: 0,
      reviewRatings: 0,
      total: 0,
    });
  });
});

describe('streak computation', () => {
  const now = Date.UTC(2026, 2, 10, 12, 0, 0);
  const activeDates = [
    '2026-03-01',
    '2026-03-02',
    '2026-03-03',
    '2026-03-04',
    '2026-03-08',
    '2026-03-09',
    '2026-03-10',
  ];
  const events = activeDates.map((dateKey, index) =>
    reviewEvent(
      `ev-${index}`,
      new Date(`${dateKey}T12:00:00Z`).getTime(),
    ),
  );

  it('counts today and yesterday, tracks current/longest, and resets after a gap', () => {
    const today = buildStudyProgress({
      now,
      timeZone: 'UTC',
      reviewEvents: events,
    });
    expect(today.streak).toEqual({
      current: 3,
      longest: 4,
      activeDays: 7,
      activeToday: true,
    });

    const yesterday = buildStudyProgress({
      now: now + DAY,
      timeZone: 'UTC',
      reviewEvents: events,
    });
    expect(yesterday.streak).toEqual({
      current: 3,
      longest: 4,
      activeDays: 7,
      activeToday: false,
    });

    const gap = buildStudyProgress({
      now: now + 2 * DAY,
      timeZone: 'UTC',
      reviewEvents: events,
    });
    expect(gap.streak).toEqual({
      current: 0,
      longest: 4,
      activeDays: 7,
      activeToday: false,
    });
  });

  it('counts submitted checks and coding exercise results as active days', () => {
    const q1 = mc('q1');
    const q2 = coding('q2', 'python');
    const test = assessment({ id: 'a1', documentId: 'b1', questions: [q1, q2] });
    const checkDay = Date.UTC(2026, 2, 20, 12, 0, 0);
    const codingDay = Date.UTC(2026, 2, 22, 12, 0, 0);
    const submitted = submittedAttempt(test, {
      submittedAt: checkDay,
      answers: { q1: answerFor(q1, true) },
      codingResults: {
        [q2.id]: codingResult(q2, true, checkDay - HOUR),
      },
    });
    const inProgress = inProgressAttempt(test, {
      id: 'attempt-coding',
      createdAt: Date.UTC(2026, 2, 19, 9, 0, 0),
      codingResults: {
        [q2.id]: codingResult(q2, false, codingDay),
      },
    });
    const progress = buildStudyProgress({
      now: codingDay + HOUR,
      timeZone: 'UTC',
      documents: [book('b1', 'Document One')],
      assessments: [test],
      attempts: [submitted, inProgress],
    });
    expect(progress.streak.activeDays).toBe(2);
    expect(progress.streak.longest).toBe(1);
    expect(progress.streak.current).toBe(1);
    expect(progress.activity).toEqual({
      checks: 1,
      codingSubmissions: 2,
      reviewRatings: 0,
      total: 3,
    });
  });

  it('buckets local days across timezone midnight boundaries', () => {
    const boundaryNow = Date.UTC(2026, 0, 15, 20, 0, 0);
    const beforeMidnight = Date.UTC(2026, 0, 15, 7, 59, 0);
    const afterMidnight = Date.UTC(2026, 0, 15, 8, 1, 0);

    expect(localDateKey(beforeMidnight, 'America/Los_Angeles')).toBe(
      '2026-01-14',
    );
    expect(localDateKey(afterMidnight, 'America/Los_Angeles')).toBe(
      '2026-01-15',
    );
    expect(localDateKey(beforeMidnight, 'UTC')).toBe('2026-01-15');

    const events = [
      reviewEvent('ev-local-1', beforeMidnight),
      reviewEvent('ev-local-2', afterMidnight),
    ];
    const local = buildStudyProgress({
      now: boundaryNow,
      timeZone: 'America/Los_Angeles',
      reviewEvents: events,
    });
    expect(local.streak.current).toBe(2);
    expect(local.streak.activeToday).toBe(true);
    expect(cellAt(local, '2026-01-14')?.count).toBe(1);
    expect(cellAt(local, '2026-01-15')?.count).toBe(1);

    const utc = buildStudyProgress({
      now: boundaryNow,
      timeZone: 'UTC',
      reviewEvents: events,
    });
    expect(utc.streak.current).toBe(1);
    expect(cellAt(utc, '2026-01-15')?.count).toBe(2);
  });
});

describe('activity heatmap binning', () => {
  it('assigns counts, levels, accessible labels, and month labels', () => {
    const now = Date.UTC(2026, 2, 15, 12, 0, 0);
    const dailyCounts: Array<[string, number]> = [
      ['2026-03-10', 1],
      ['2026-03-11', 2],
      ['2026-03-12', 4],
      ['2026-03-13', 7],
      ['2026-03-15', 3],
    ];
    const events: StudyReviewEvent[] = [];
    for (const [dateKey, count] of dailyCounts) {
      const at = new Date(`${dateKey}T12:00:00Z`).getTime();
      for (let index = 0; index < count; index += 1) {
        events.push(
          reviewEvent(`ev-${dateKey}-${index}`, at + index * 1000),
        );
      }
    }
    const progress = buildStudyProgress({
      now,
      timeZone: 'UTC',
      reviewEvents: events,
    });

    expect(heatmapLevel(0)).toBe(0);
    expect(heatmapLevel(1)).toBe(1);
    expect(heatmapLevel(2)).toBe(2);
    expect(heatmapLevel(3)).toBe(2);
    expect(heatmapLevel(4)).toBe(3);
    expect(heatmapLevel(6)).toBe(3);
    expect(heatmapLevel(7)).toBe(4);

    expect(cellAt(progress, '2026-03-10')).toMatchObject({
      count: 1,
      level: 1,
      checks: 0,
      coding: 0,
      reviews: 1,
      future: false,
      label: 'Tuesday, March 10, 2026 — 1 study action',
    });
    expect(cellAt(progress, '2026-03-11')).toMatchObject({
      count: 2,
      level: 2,
      label: 'Wednesday, March 11, 2026 — 2 study actions',
    });
    expect(cellAt(progress, '2026-03-12')).toMatchObject({
      count: 4,
      level: 3,
    });
    expect(cellAt(progress, '2026-03-13')).toMatchObject({
      count: 7,
      level: 4,
    });
    expect(cellAt(progress, '2026-03-14')).toMatchObject({
      count: 0,
      level: 0,
      label: 'Saturday, March 14, 2026 — no activity',
    });
    expect(cellAt(progress, '2026-03-15')).toMatchObject({
      count: 3,
      level: 2,
    });
    expect(cellAt(progress, '2026-03-16')).toMatchObject({
      count: 0,
      level: 0,
      future: true,
    });

    expect(progress.heatmap.totalActions).toBe(17);
    expect(progress.heatmap.activeDaysInRange).toBe(5);
    expect(progress.heatmap.maxCount).toBe(7);
    expect(progress.heatmap.monthLabels).toEqual([
      { weekIndex: 0, label: 'Sep' },
      { weekIndex: 2, label: 'Oct' },
      { weekIndex: 6, label: 'Nov' },
      { weekIndex: 11, label: 'Dec' },
      { weekIndex: 15, label: 'Jan' },
      { weekIndex: 19, label: 'Feb' },
      { weekIndex: 23, label: 'Mar' },
    ]);
  });

  it('drops a partial first month label that would collide with the next', () => {
    const progress = buildStudyProgress({
      now: Date.UTC(2026, 11, 24, 12, 0, 0),
      timeZone: 'UTC',
    });
    expect(progress.heatmap.rangeStart).toBe('2026-06-28');
    expect(progress.heatmap.monthLabels[0]).toEqual({
      weekIndex: 1,
      label: 'Jul',
    });
    expect(progress.heatmap.monthLabels.map((month) => month.label)).toEqual([
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ]);
  });
});

describe('level, XP, and milestones', () => {
  it('derives level and next-rank progress from real activity', () => {
    const questions = Array.from({ length: 10 }, (_, index) => mc(`q${index}`));
    const test = assessment({ id: 'a1', documentId: 'b1', questions });
    const submittedAt = Date.UTC(2026, 2, 1, 12, 0, 0);
    const attempt = submittedAttempt(test, {
      submittedAt,
      answers: Object.fromEntries(
        questions.map((question) => [
          question.id,
          answerFor(question, true),
        ]),
      ),
    });
    const progress = buildStudyProgress({
      now: submittedAt + HOUR,
      timeZone: 'UTC',
      documents: [book('b1', 'Document One')],
      assessments: [test],
      attempts: [attempt],
    });

    expect(progress.level.xp).toBe(100);
    expect(progress.level.breakdown).toEqual({
      answers: 100,
      coding: 0,
      reviews: 0,
    });
    expect(progress.level).toMatchObject({
      level: 2,
      rank: 'Apprentice',
      minXp: 100,
      next: {
        level: 3,
        rank: 'Practitioner',
        minXp: 250,
        remaining: 150,
        progress: 0,
      },
    });
    expect(PROGRESS_LEVELS[0]).toEqual({
      level: 1,
      rank: 'Curious',
      minXp: 0,
    });

    const firstCheck = milestone(progress.milestones, 'first-check');
    expect(firstCheck).toMatchObject({
      earned: true,
      earnedAt: submittedAt,
      value: 1,
      target: 1,
    });
    const ten = milestone(progress.milestones, 'questions-10');
    expect(ten).toMatchObject({
      earned: true,
      earnedAt: submittedAt,
      value: 10,
      target: 10,
      progress: 1,
    });
    const fifty = milestone(progress.milestones, 'questions-50');
    expect(fifty).toMatchObject({
      earned: false,
      earnedAt: null,
      value: 10,
      target: 50,
      progress: 0.2,
    });
    const hundred = milestone(progress.milestones, 'questions-100');
    expect(hundred).toMatchObject({
      earned: false,
      earnedAt: null,
      value: 10,
      target: 100,
      progress: 0.1,
    });
    expect(milestone(progress.milestones, 'first-review').earned).toBe(false);
  });

  it('earns 10/50/100 question milestones at the attempt that crosses each threshold', () => {
    const t1 = Date.UTC(2026, 2, 1, 12, 0, 0);
    const t2 = t1 + DAY;
    const t3 = t1 + 2 * DAY;
    const specs = [
      { id: 'a1', count: 10, at: t1 },
      { id: 'a2', count: 40, at: t2 },
      { id: 'a3', count: 50, at: t3 },
    ];
    const assessments: StudyAssessment[] = [];
    const attempts: StudyAttempt[] = [];
    for (const spec of specs) {
      const questions = Array.from({ length: spec.count }, (_, index) =>
        mc(`${spec.id}-q${index}`),
      );
      const test = assessment({ id: spec.id, documentId: 'b1', questions });
      assessments.push(test);
      attempts.push(
        submittedAttempt(test, {
          submittedAt: spec.at,
          answers: Object.fromEntries(
            questions.map((question) => [
              question.id,
              answerFor(question, false),
            ]),
          ),
        }),
      );
    }
    const progress = buildStudyProgress({
      now: t3 + HOUR,
      timeZone: 'UTC',
      documents: [book('b1', 'Document One')],
      assessments,
      attempts,
    });

    expect(progress.questions.answered).toBe(100);
    expect(progress.questions.solved).toBe(0);
    expect(progress.level.xp).toBe(1000);
    expect(progress.level).toMatchObject({
      level: 5,
      rank: 'Sage',
      minXp: 900,
      next: {
        level: 6,
        rank: 'Master',
        minXp: 1500,
        remaining: 500,
      },
    });
    expect(progress.level.next?.progress).toBeCloseTo(100 / 600, 5);
    expect(milestone(progress.milestones, 'first-check').earnedAt).toBe(t1);
    expect(milestone(progress.milestones, 'questions-10').earnedAt).toBe(t1);
    expect(milestone(progress.milestones, 'questions-50').earnedAt).toBe(t2);
    expect(milestone(progress.milestones, 'questions-100').earnedAt).toBe(t3);
    expect(progress.streak).toMatchObject({
      current: 3,
      longest: 3,
      activeDays: 3,
      activeToday: true,
    });
    expect(milestone(progress.milestones, 'streak-3')).toMatchObject({
      earned: true,
      earnedAt: t3,
      value: 3,
      progress: 1,
    });
    expect(milestone(progress.milestones, 'streak-7')).toMatchObject({
      earned: false,
      value: 3,
      progress: 3 / 7,
    });
  });

  it('earns streak, coding, and review milestones with real dates', () => {
    const start = Date.UTC(2026, 0, 1, 12, 0, 0);
    const events = Array.from({ length: 30 }, (_, index) =>
      reviewEvent(`ev-${index}`, start + index * DAY, {
        documentId: 'b1',
      }),
    );
    const streakProgress = buildStudyProgress({
      now: start + 29 * DAY + HOUR,
      timeZone: 'UTC',
      reviewEvents: events,
    });
    expect(streakProgress.streak).toEqual({
      current: 30,
      longest: 30,
      activeDays: 30,
      activeToday: true,
    });
    expect(milestone(streakProgress.milestones, 'streak-3')).toMatchObject({
      earned: true,
      earnedAt: start + 2 * DAY,
      value: 30,
      progress: 1,
    });
    expect(milestone(streakProgress.milestones, 'streak-7')).toMatchObject({
      earned: true,
      earnedAt: start + 6 * DAY,
    });
    expect(milestone(streakProgress.milestones, 'streak-30')).toMatchObject({
      earned: true,
      earnedAt: start + 29 * DAY,
    });
    expect(milestone(streakProgress.milestones, 'first-review')).toMatchObject({
      earned: true,
      earnedAt: start,
      value: 30,
    });

    const codingQuestion = coding('code-1', 'python');
    const test = assessment({
      id: 'a-code',
      documentId: 'b1',
      questions: [codingQuestion],
    });
    const solvedAt = start + 2 * DAY;
    const codingAttempt = submittedAttempt(test, {
      submittedAt: solvedAt + HOUR,
      codingResults: {
        [codingQuestion.id]: codingResult(codingQuestion, true, solvedAt),
      },
    });
    const codingProgress = buildStudyProgress({
      now: solvedAt + 2 * HOUR,
      timeZone: 'UTC',
      documents: [book('b1', 'Document One')],
      assessments: [test],
      attempts: [codingAttempt],
      reviewEvents: [reviewEvent('rev-1', solvedAt - HOUR)],
    });
    expect(codingProgress.level).toMatchObject({
      xp: 25,
      breakdown: { answers: 0, coding: 20, reviews: 5 },
      level: 1,
      next: { level: 2, remaining: 75 },
    });
    expect(
      milestone(codingProgress.milestones, 'first-coding-solve'),
    ).toMatchObject({
      earned: true,
      earnedAt: solvedAt,
      value: 1,
    });
    expect(milestone(codingProgress.milestones, 'coding-10')).toMatchObject({
      earned: false,
      earnedAt: null,
      value: 1,
      progress: 0.1,
    });
    expect(milestone(codingProgress.milestones, 'first-review')).toMatchObject(
      {
        earned: true,
        earnedAt: solvedAt - HOUR,
      },
    );
  });

  it('earns 10 coding solves and counts solved exercises per language', () => {
    const start = Date.UTC(2026, 0, 1, 12, 0, 0);
    const languages: StudyCodingLanguage[] = [
      'python',
      'python',
      'python',
      'python',
      'python',
      'go',
      'go',
      'sql',
      'sql',
      'sql',
    ];
    const questions = languages.map((language, index) =>
      coding(`code-${index}`, language),
    );
    const test = assessment({
      id: 'a-coding',
      documentId: 'b1',
      questions,
    });
    const results = Object.fromEntries(
      questions.map((question, index) => [
        question.id,
        codingResult(question, true, start + index * DAY),
      ]),
    );
    const attempt = submittedAttempt(test, {
      submittedAt: start + 10 * DAY,
      codingResults: results,
    });
    const progress = buildStudyProgress({
      now: start + 10 * DAY + HOUR,
      timeZone: 'UTC',
      documents: [book('b1', 'Document One')],
      assessments: [test],
      attempts: [attempt],
    });

    expect(progress.questions.coding).toEqual({
      total: 10,
      submitted: 10,
      solved: 10,
      rate: 1,
    });
    expect(progress.languages).toMatchObject([
      { language: 'javascript', total: 0, submitted: 0, solved: 0 },
      { language: 'typescript', total: 0, submitted: 0, solved: 0 },
      {
        language: 'python',
        total: 5,
        submitted: 5,
        solved: 5,
        percent: 100,
        successRate: 1,
      },
      {
        language: 'go',
        total: 2,
        submitted: 2,
        solved: 2,
        percent: 100,
        successRate: 1,
      },
      { language: 'rust', total: 0, submitted: 0, solved: 0 },
      {
        language: 'sql',
        total: 3,
        submitted: 3,
        solved: 3,
        percent: 100,
        successRate: 1,
      },
    ]);
    expect(progress.solvedSummary).toBe(
      'Solved: Python 5, Go 2, SQL 3',
    );
    expect(progress.solvedBreakdown.map((segment) => segment.share)).toEqual([
      0.5,
      0.2,
      0.3,
    ]);
    expect(progress.level).toMatchObject({
      xp: 200,
      breakdown: { answers: 0, coding: 200, reviews: 0 },
      level: 2,
      next: { level: 3, minXp: 250, remaining: 50 },
    });
    expect(milestone(progress.milestones, 'first-coding-solve')).toMatchObject(
      {
        earned: true,
        earnedAt: start,
      },
    );
    expect(milestone(progress.milestones, 'coding-10')).toMatchObject({
      earned: true,
      earnedAt: start + 9 * DAY,
      value: 10,
      target: 10,
    });
  });
});

describe('mastery, skills, and language breakdown', () => {
  it('aggregates mastery from graded answers, coding results, and SRS cards', () => {
    const q1 = mc('q1');
    const q2 = tf('q2');
    const q3 = shortAnswer('q3');
    const q4 = coding('q4', 'python');
    const q5 = coding('q5', 'python');
    const q6 = mc('q6', { sourceAnchor: anchor('c2', 'Memory') });
    const a1 = assessment({
      id: 'a1',
      documentId: 'b1',
      questions: [q1, q2, q3, q4, q5],
      targetTitle: 'BFS Section',
    });
    const a2 = assessment({
      id: 'a2',
      documentId: 'b2',
      questions: [q6],
      targetChapterId: 'c2',
      targetChapterTitle: 'Memory',
    });
    const submittedAt = Date.UTC(2026, 1, 1, 12, 0, 0);
    const attempt = submittedAttempt(a1, {
      submittedAt,
      answers: {
        q1: answerFor(q1, true),
        q2: answerFor(q2, false),
        q3: answerFor(q3, true),
      },
      codingResults: {
        q4: codingResult(q4, true, submittedAt - HOUR),
        q5: codingResult(q5, false, submittedAt - HOUR),
      },
    });
    const cards = [
      makeCard({
        assessmentId: 'a1',
        questionId: q2.id,
        question: q2,
        questionType: 'true-false',
        state: 'review',
        repetitions: 1,
        lastReviewedAt: submittedAt + 2 * HOUR,
        updatedAt: submittedAt + 2 * HOUR,
      }),
      makeCard({
        assessmentId: 'a1',
        questionId: q5.id,
        question: q5,
        questionType: 'coding',
        language: 'python',
        state: 'learning',
        repetitions: 0,
        updatedAt: submittedAt,
      }),
    ];
    const reviewEventAt = submittedAt + 3 * HOUR;
    const progress = buildStudyProgress({
      now: reviewEventAt + HOUR,
      timeZone: 'UTC',
      documents: [book('b1', 'Algorithms'), book('b2', 'Systems')],
      assessments: [a1, a2],
      attempts: [attempt],
      reviewCards: cards,
      reviewEvents: [
        reviewEvent('ev-1', reviewEventAt, {
          cardId: cards[0].id,
          documentId: 'b1',
        }),
      ],
    });

    expect(progress.questions).toEqual({
      total: 6,
      answered: 5,
      solved: 2,
      objective: { total: 3, answered: 2, solved: 1, rate: 0.5 },
      written: { total: 1, answered: 1 },
      coding: { total: 2, submitted: 2, solved: 1, rate: 0.5 },
      correctnessRate: 0.5,
    });
    expect(progress.mastery.mastered).toBe(2);
    expect(progress.mastery.total).toBe(6);
    expect(progress.mastery.mastery).toBeCloseTo(3.25 / 6, 5);
    expect(progress.mastery.percent).toBe(54);

    expect(progress.documents).toHaveLength(2);
    const algorithms = progress.documents.find((item) => item.documentId === 'b1')!;
    expect(algorithms).toMatchObject({
      title: 'Algorithms',
      mastered: 2,
      total: 5,
      percent: 65,
    });
    expect(algorithms.mastery).toBeCloseTo(3.25 / 5, 5);
    expect(algorithms.chapters).toHaveLength(1);
    expect(algorithms.chapters[0]).toMatchObject({
      chapterId: 'c1',
      title: 'Graphs',
      mastered: 2,
      total: 5,
      percent: 65,
    });
    expect(algorithms.chapters[0].mastery).toBeCloseTo(0.65, 5);
    const systems = progress.documents.find((item) => item.documentId === 'b2')!;
    expect(systems).toMatchObject({
      title: 'Systems',
      mastered: 0,
      total: 1,
      mastery: 0,
      percent: 0,
    });
    expect(systems.chapters[0]).toMatchObject({
      chapterId: 'c2',
      title: 'Memory',
      percent: 0,
    });

    expect(progress.skills).toHaveLength(2);
    expect(progress.skills[0]).toMatchObject({
      label: 'Graphs · BFS Section',
      bookTitle: 'Algorithms',
      mastered: 2,
      total: 5,
      percent: 65,
      sectionLabel: 'BFS Section',
      chapterId: 'c1',
    });
    expect(progress.skills[1]).toMatchObject({
      label: 'Memory',
      bookTitle: 'Systems',
      mastered: 0,
      total: 1,
      percent: 0,
    });

    const python = progress.languages.find(
      (language) => language.language === 'python',
    )!;
    expect(python).toMatchObject({
      total: 2,
      submitted: 2,
      solved: 1,
      percent: 50,
      successRate: 0.5,
    });
    expect(progress.solvedSummary).toBe('Solved: Python 1');
    expect(progress.solvedBreakdown).toEqual([
      {
        language: 'python',
        label: 'Python',
        solved: 1,
        submitted: 2,
        total: 2,
        share: 1,
      },
    ]);
    expect(progress.level).toMatchObject({
      xp: 55,
      breakdown: { answers: 30, coding: 20, reviews: 5 },
      level: 1,
      next: { level: 2, remaining: 45 },
    });
    expect(progress.activity).toEqual({
      checks: 1,
      codingSubmissions: 2,
      reviewRatings: 1,
      total: 4,
    });
  });

  it('keeps partial and failed languages out of the solved summary', () => {
    const js = coding('js-1', 'javascript');
    const sql = coding('sql-1', 'sql');
    const python = coding('py-1', 'python');
    const test = assessment({
      id: 'a1',
      documentId: 'b1',
      questions: [js, sql, python],
    });
    const submittedAt = Date.UTC(2026, 1, 5, 12, 0, 0);
    const attempt = submittedAttempt(test, {
      submittedAt,
      codingResults: {
        [js.id]: codingResult(js, false, submittedAt - HOUR),
        [python.id]: codingResult(python, true, submittedAt - HOUR),
      },
    });
    const progress = buildStudyProgress({
      now: submittedAt + HOUR,
      timeZone: 'UTC',
      documents: [book('b1', 'Document One')],
      assessments: [test],
      attempts: [attempt],
    });

    expect(progress.questions.coding).toEqual({
      total: 3,
      submitted: 2,
      solved: 1,
      rate: 0.5,
    });
    expect(progress.solvedSummary).toBe('Solved: Python 1');
    expect(progress.solvedBreakdown).toHaveLength(1);
    expect(progress.solvedBreakdown[0]).toMatchObject({
      language: 'python',
      share: 1,
    });
    const sqlStats = progress.languages.find(
      (language) => language.language === 'sql',
    )!;
    expect(sqlStats).toMatchObject({
      total: 1,
      submitted: 0,
      solved: 0,
      percent: 0,
      successRate: null,
    });
    const jsStats = progress.languages.find(
      (language) => language.language === 'javascript',
    )!;
    expect(jsStats).toMatchObject({
      total: 1,
      submitted: 1,
      solved: 0,
      percent: 0,
      successRate: 0,
    });
  });

  it('does not fabricate coding output when only objective answers exist', () => {
    const q1 = mc('q1');
    const test = assessment({ id: 'a1', documentId: 'b1', questions: [q1] });
    const submittedAt = Date.UTC(2026, 1, 5, 12, 0, 0);
    const progress = buildStudyProgress({
      now: submittedAt + HOUR,
      timeZone: 'UTC',
      documents: [book('b1', 'Document One')],
      assessments: [test],
      attempts: [
        submittedAttempt(test, {
          submittedAt,
          answers: { q1: answerFor(q1, true) },
        }),
      ],
    });
    expect(progress.hasCoding).toBe(false);
    expect(progress.solvedSummary).toBeNull();
    expect(progress.solvedBreakdown).toEqual([]);
  });
});

describe('recent activity', () => {
  it('orders checks, coding results, and review ratings newest first and honors the limit', () => {
    const q1 = mc('q1');
    const q2 = coding('q2', 'python');
    const q3 = coding('q3', 'sql', {
      sourceAnchor: anchor('c2', 'Memory'),
    });
    const a1 = assessment({
      id: 'a1',
      documentId: 'b1',
      questions: [q1, q2],
    });
    const a2 = assessment({
      id: 'a2',
      documentId: 'b1',
      questions: [q3],
      targetChapterId: 'c2',
      targetChapterTitle: 'Memory',
    });
    const t1 = Date.UTC(2026, 1, 1, 10, 0, 0);
    const submitted = submittedAttempt(a1, {
      submittedAt: t1,
      answers: { q1: answerFor(q1, true) },
      codingResults: {
        [q2.id]: codingResult(q2, true, t1 - 60_000),
      },
    });
    const inProgress = inProgressAttempt(a2, {
      id: 'attempt-in-progress',
      createdAt: t1 + HOUR,
      codingResults: {
        [q3.id]: codingResult(q3, false, t1 + 2 * HOUR),
      },
    });
    const card = makeCard({
      assessmentId: 'a1',
      questionId: q1.id,
      question: q1,
      chapterTitle: 'Graphs',
      topicLabel: 'Graphs · Multiple choice',
    });
    const events = [
      reviewEvent('ev-review', t1 + 3 * HOUR, {
        cardId: card.id,
        documentId: 'b1',
      }),
    ];
    const input = {
      now: t1 + 3 * HOUR + 30 * 60_000,
      timeZone: 'UTC',
      documents: [book('b1', 'Document One')],
      assessments: [a1, a2],
      attempts: [submitted, inProgress],
      reviewCards: [card],
      reviewEvents: events,
    };
    const limited = buildStudyProgress({ ...input, recentLimit: 3 });

    expect(limited.recentActivity.map((item) => item.kind)).toEqual([
      'review',
      'coding',
      'check',
    ]);
    expect(limited.recentActivity[0]).toMatchObject({
      title: 'Reviewed a question',
      detail: 'Good · Graphs · Multiple choice',
      bookTitle: 'Document One',
      chapterTitle: 'Graphs',
      href: '/review',
      rating: 'good',
    });
    expect(limited.recentActivity[1]).toMatchObject({
      title: 'Coding exercise attempted',
      detail: 'SQL · sql exercise q3',
      href: '/study/a2',
      passed: false,
      language: 'sql',
      chapterTitle: 'Memory',
    });
    expect(limited.recentActivity[2]).toMatchObject({
      title: 'Chapter check submitted',
      detail: '1/1 objective · 1/1 coding',
      href: '/study/a1',
      chapterTitle: 'Graphs',
      bookTitle: 'Document One',
    });
    expect(limited.activity).toEqual({
      checks: 1,
      codingSubmissions: 2,
      reviewRatings: 1,
      total: 4,
    });
    expect(limited.heatmap.totalActions).toBe(4);
    const activityDay = cellAt(limited, '2026-02-01');
    expect(activityDay).toMatchObject({
      count: 4,
      level: 3,
      checks: 1,
      coding: 2,
      reviews: 1,
    });

    const all = buildStudyProgress({ ...input, recentLimit: 10 });
    expect(all.recentActivity).toHaveLength(4);
    expect(all.recentActivity[3]).toMatchObject({
      title: 'Coding exercise solved',
      detail: 'Python · python exercise q2',
      href: '/study/a1',
      passed: true,
      language: 'python',
    });
  });

  it('reports due cards from SRS state without changing stored data', () => {
    const now = Date.UTC(2026, 2, 1, 12, 0, 0);
    const due = makeCard({
      id: 'review:a1:due',
      questionId: 'due',
      dueAt: now - DAY,
    });
    const later = makeCard({
      id: 'review:a1:later',
      questionId: 'later',
      dueAt: now + DAY,
    });
    const progress = buildStudyProgress({
      now,
      timeZone: 'UTC',
      reviewCards: [due, later],
    });
    expect(progress.dueCount).toBe(1);
    expect(progress.hasActivity).toBe(false);
    expect(progress.recentActivity).toEqual([]);
  });
});

