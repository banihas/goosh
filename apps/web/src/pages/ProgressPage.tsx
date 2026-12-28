import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { StudyCodingLanguage } from '../types';
import { Icon, type IconName } from '../components/Icons';
import {
  listAllAssessmentAttempts,
  listAssessments,
  listDocuments,
  listReviewCards,
  listReviewEvents,
} from '../lib/storage';
import {
  HEATMAP_WEEKDAY_LABELS,
  buildStudyProgress,
  type ProgressDay,
  type RecentActivity,
  type StudyProgress,
} from '../lib/study/progress';
import { studyErrorMessage } from '../lib/study/provider';

type LoadPhase = 'loading' | 'ready' | 'error';

const LANGUAGE_COLORS: Record<StudyCodingLanguage, string> = {
  javascript: 'var(--warning)',
  typescript: 'var(--info)',
  python: 'var(--accent)',
  go: 'var(--focus-ring)',
  rust: 'var(--danger)',
  sql: 'var(--outline)',
};

const RECENT_ICONS: Record<RecentActivity['kind'], IconName> = {
  check: 'check',
  coding: 'type',
  review: 'repeat',
};

const HEATMAP_WEEKDAY_POSITIONS = [0, 1, 2, 3, 4, 5, 6].map((index) =>
  index === 1 || index === 3 || index === 5
    ? HEATMAP_WEEKDAY_LABELS[index]
    : '',
);

function formatRate(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

function formatShortDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatActivityTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function readerHref(documentId: string, chapterId?: string): string {
  const base = `/reader/${encodeURIComponent(documentId)}`;
  return chapterId
    ? `${base}?chapter=${encodeURIComponent(chapterId)}`
    : base;
}

function conicBackground(
  segments: ReadonlyArray<{ color: string; share: number }>,
  rest = 'var(--panel-high)',
): string {
  const stops: string[] = [];
  let total = 0;
  for (const segment of segments) {
    const share = Math.max(0, Math.min(1, segment.share));
    if (share <= 0) continue;
    const start = total * 100;
    total = Math.min(1, total + share);
    stops.push(`${segment.color} ${start}% ${total * 100}%`);
  }
  if (total < 1) stops.push(`${rest} ${total * 100}% 100%`);
  return stops.length > 0 ? `conic-gradient(${stops.join(', ')})` : rest;
}

function ProgressBar({
  percent,
  label,
}: {
  percent: number;
  label: string;
}) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <span
      className="progress-meter"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <span
        className="progress-meter-fill"
        style={{ width: `${value}%` }}
        aria-hidden="true"
      />
    </span>
  );
}

function HeatCell({ day }: { day: ProgressDay }) {
  if (day.future) {
    return (
      <span
        className="progress-heat-cell is-future"
        data-level={0}
        aria-hidden="true"
      />
    );
  }
  return (
    <span
      className="progress-heat-cell"
      data-level={day.level}
      role="img"
      aria-label={day.label}
      title={day.label}
    />
  );
}

function ActivityHeatmap({ progress }: { progress: StudyProgress }) {
  const { heatmap } = progress;
  return (
    <section
      className="progress-section"
      aria-labelledby="progress-activity-title"
    >
      <div className="progress-section-head">
        <div>
          <h2
            id="progress-activity-title"
            className="progress-section-title"
          >
            Activity
          </h2>
          <p className="progress-section-sub">
            Last 26 weeks · {heatmap.totalActions} study{' '}
            {heatmap.totalActions === 1 ? 'action' : 'actions'} across{' '}
            {heatmap.activeDaysInRange} active{' '}
            {heatmap.activeDaysInRange === 1 ? 'day' : 'days'}.
          </p>
        </div>
      </div>
      <div className="progress-heatmap-scroll">
        <div
          className="progress-heatmap-months"
          aria-hidden="true"
        >
          {heatmap.monthLabels.map((month) => (
            <span
              key={`${month.weekIndex}-${month.label}`}
              style={{ gridColumn: month.weekIndex + 1 }}
            >
              {month.label}
            </span>
          ))}
        </div>
        <div className="progress-heatmap-body">
          <div
            className="progress-heatmap-weekdays"
            aria-hidden="true"
          >
            {HEATMAP_WEEKDAY_POSITIONS.map((label, index) => (
              <span key={index}>{label}</span>
            ))}
          </div>
          <div
            className="progress-heatmap-grid"
            role="group"
            aria-label={`Activity heatmap from ${heatmap.rangeStart} to ${heatmap.rangeEnd}`}
          >
            {heatmap.weeks.map((week, weekIndex) => (
              <div
                className="progress-heatmap-week"
                key={weekIndex}
                role="group"
                aria-label={`Week of ${week[0]?.dateLabel ?? ''}`}
              >
                {week.map((day) => (
                  <HeatCell key={day.day} day={day} />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="progress-heatmap-legend" aria-hidden="true">
        <span>Less</span>
        {[0, 1, 2, 3, 4].map((level) => (
          <span
            key={level}
            className="progress-heat-cell"
            data-level={level}
          />
        ))}
        <span>More</span>
      </div>
    </section>
  );
}

function StatTiles({ progress }: { progress: StudyProgress }) {
  const { streak, questions, activity, dueCount } = progress;
  const tiles = [
    {
      label: 'Current streak',
      value: `${streak.current} ${streak.current === 1 ? 'day' : 'days'}`,
      detail: `Longest ${streak.longest} ${
        streak.longest === 1 ? 'day' : 'days'
      } · ${
        streak.activeToday
          ? 'Active today'
          : streak.current > 0
            ? 'Active yesterday'
            : 'No active days yet'
      }`,
    },
    {
      label: 'Active days',
      value: String(streak.activeDays),
      detail: `${activity.checks} chapter ${
        activity.checks === 1 ? 'check' : 'checks'
      } · ${activity.reviewRatings} review ${
        activity.reviewRatings === 1 ? 'rating' : 'ratings'
      }`,
    },
    {
      label: 'Questions answered',
      value: String(questions.answered),
      detail: `${questions.total} across your chapter checks`,
    },
    {
      label: 'Correctness',
      value: formatRate(questions.correctnessRate),
      detail:
        questions.correctnessRate === null
          ? 'No graded answers yet'
          : `${questions.solved} solved · ${questions.objective.answered} objective answered, ${questions.coding.submitted} coding submitted`,
    },
    {
      label: 'Coding solved',
      value: `${questions.coding.solved} / ${questions.coding.total}`,
      detail:
        questions.coding.total > 0
          ? `${questions.coding.submitted} submitted`
          : 'No coding exercises yet',
    },
    {
      label: 'Review ratings',
      value: String(activity.reviewRatings),
      detail: `${dueCount} due now`,
    },
  ];
  return (
    <ul className="progress-tiles" aria-label="Study stats">
      {tiles.map((tile) => (
        <li className="progress-tile" key={tile.label}>
          <span className="progress-tile-label">{tile.label}</span>
          <strong className="progress-tile-value">{tile.value}</strong>
          <span className="progress-tile-detail">{tile.detail}</span>
        </li>
      ))}
    </ul>
  );
}

function SolvedMastery({ progress }: { progress: StudyProgress }) {
  const { questions, mastery, documents, hasCoding, solvedSummary, solvedBreakdown } =
    progress;
  const codingSegments = solvedBreakdown.map((segment) => ({
    color: LANGUAGE_COLORS[segment.language],
    share: segment.share,
  }));
  return (
    <section
      className="progress-section"
      aria-labelledby="progress-solved-title"
    >
      <div className="progress-section-head">
        <div>
          <h2 id="progress-solved-title" className="progress-section-title">
            Solved &amp; mastery
          </h2>
          <p className="progress-section-sub">
            Objective answers, coding exercises, and review progress.
          </p>
        </div>
        {solvedSummary ? (
          <p className="progress-solved-summary">{solvedSummary}</p>
        ) : null}
      </div>
      <div className="progress-solved-grid">
        <div className="progress-donut-wrap">
          {hasCoding ? (
            <>
              <div
                className="progress-donut"
                style={{ background: conicBackground(codingSegments) }}
                role="img"
                aria-label={
                  solvedSummary ??
                  'Coding solved breakdown'
                }
              >
                <span className="progress-donut-center" aria-hidden="true">
                  <strong>{questions.coding.solved}</strong>
                  <span>coding solved</span>
                </span>
              </div>
              {solvedBreakdown.length > 0 ? (
                <ul
                  className="progress-donut-legend"
                  aria-label="Solved coding exercises by language"
                >
                  {solvedBreakdown.map((segment) => (
                    <li key={segment.language}>
                      <span
                        className="progress-swatch"
                        style={{
                          background: LANGUAGE_COLORS[segment.language],
                        }}
                        aria-hidden="true"
                      />
                      <span className="progress-legend-label">
                        {segment.label}
                      </span>
                      <span className="progress-legend-value">
                        {segment.solved}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="progress-donut-note">
                  Solve a coding exercise to start this breakdown.
                </p>
              )}
            </>
          ) : (
            <>
              <div
                className="progress-donut"
                style={{
                  background: conicBackground([
                    { color: 'var(--accent)', share: mastery.mastery },
                  ]),
                }}
                role="img"
                aria-label={`Overall mastery ${mastery.percent}%`}
              >
                <span className="progress-donut-center" aria-hidden="true">
                  <strong>{mastery.percent}%</strong>
                  <span>mastery</span>
                </span>
              </div>
              <p className="progress-donut-note">
                {questions.solved} solved of {questions.answered} answered
                across {questions.total} questions.
              </p>
            </>
          )}
        </div>
        <div className="progress-mastery">
          <p className="progress-overall">
            Overall mastery{' '}
            <strong>{mastery.percent}%</strong> · {mastery.mastered}/
            {mastery.total} questions fully mastered
          </p>
          <h3 className="progress-subtitle">By book</h3>
          {documents.length > 0 ? (
            <ul className="progress-book-list" aria-label="Mastery by book">
              {documents.map((book) => (
                <li key={book.documentId}>
                  <Link
                    to={readerHref(book.documentId)}
                    className="progress-row progress-book-row"
                    aria-label={`Open ${book.title} in the reader — ${book.percent}% mastery`}
                  >
                    <span className="progress-row-head">
                      <span className="progress-row-title">{book.title}</span>
                      <span className="progress-row-value">
                        {book.percent}%
                      </span>
                    </span>
                    <ProgressBar
                      percent={book.percent}
                      label={`${book.title} mastery`}
                    />
                    <span className="progress-row-meta">
                      {book.mastered}/{book.total} mastered
                      {book.chapters.length > 0
                        ? ` · ${book.chapters.length} ${
                            book.chapters.length === 1
                              ? 'chapter'
                              : 'chapters'
                          }`
                        : ''}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="progress-section-sub">
              Complete a chapter check to start tracking per-book mastery.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function Skills({ progress }: { progress: StudyProgress }) {
  const { skills, languages, hasCoding } = progress;
  const activeLanguages = languages.filter(
    (language) =>
      language.total > 0 || language.submitted > 0 || language.solved > 0,
  );
  return (
    <section
      className="progress-section"
      aria-labelledby="progress-skills-title"
    >
      <div className="progress-section-head">
        <div>
          <h2 id="progress-skills-title" className="progress-section-title">
            Skills
          </h2>
          <p className="progress-section-sub">
            Mastery per chapter and section from graded answers, coding
            results, and review progress.
          </p>
        </div>
      </div>
      {skills.length > 0 ? (
        <ul className="progress-skills" aria-label="Skill mastery">
          {skills.map((skill) => (
            <li key={skill.key}>
              <Link
                to={readerHref(skill.documentId, skill.chapterId)}
                className="progress-row progress-skill-row"
                aria-label={`Open ${skill.label} in ${skill.bookTitle} — ${skill.percent}% mastery`}
              >
                <span className="progress-row-head">
                  <span className="progress-row-title">{skill.label}</span>
                  <span className="progress-row-value">{skill.percent}%</span>
                </span>
                <span className="progress-row-meta">{skill.bookTitle}</span>
                <ProgressBar
                  percent={skill.percent}
                  label={`${skill.label} mastery`}
                />
                <span className="progress-row-meta">
                  {skill.mastered}/{skill.total} mastered
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="progress-section-sub">
          Skills appear after you complete a chapter check.
        </p>
      )}
      {hasCoding && activeLanguages.length > 0 ? (
        <div className="progress-language-skills">
          <h3 className="progress-subtitle">Coding languages</h3>
          <ul
            className="progress-skills"
            aria-label="Coding language skills"
          >
            {activeLanguages.map((language) => (
              <li key={language.language}>
                <div className="progress-row progress-skill-row">
                  <span className="progress-row-head">
                    <span className="progress-row-title">
                      {language.label}
                    </span>
                    <span className="progress-row-value">
                      {language.percent}%
                    </span>
                  </span>
                  <span className="progress-row-meta">
                    {language.solved}/{language.total} solved ·{' '}
                    {language.submitted} submitted
                  </span>
                  <ProgressBar
                    percent={language.percent}
                    label={`${language.label} coding mastery`}
                  />
                  <span className="progress-row-meta">
                    {language.successRate !== null
                      ? `${Math.round(language.successRate * 100)}% success on submitted`
                      : 'No submissions yet'}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function Milestones({ progress }: { progress: StudyProgress }) {
  const { milestones } = progress;
  const earnedCount = milestones.filter((milestone) => milestone.earned).length;
  return (
    <section
      className="progress-section"
      aria-labelledby="progress-milestones-title"
    >
      <div className="progress-section-head">
        <div>
          <h2
            id="progress-milestones-title"
            className="progress-section-title"
          >
            Milestones
          </h2>
          <p className="progress-section-sub">
            {earnedCount} of {milestones.length} earned
          </p>
        </div>
      </div>
      <ul className="progress-milestones" aria-label="Milestones">
        {milestones.map((milestone) => (
          <li
            key={milestone.id}
            className={`progress-milestone ${
              milestone.earned ? 'is-earned' : ''
            }`}
            data-earned={milestone.earned ? 'true' : 'false'}
          >
            <span
              className="progress-milestone-icon"
              aria-hidden="true"
            >
              <Icon
                name={milestone.earned ? 'check' : 'clock'}
                size={16}
              />
            </span>
            <span className="progress-milestone-copy">
              <span className="progress-milestone-label">
                {milestone.label}
              </span>
              <span className="progress-milestone-desc">
                {milestone.description}
              </span>
              <span className="progress-milestone-meta">
                {milestone.earned && milestone.earnedAt !== null
                  ? `Earned ${formatShortDate(milestone.earnedAt)}`
                  : `${Math.min(milestone.value, milestone.target)}/${
                      milestone.target
                    }${
                      milestone.category === 'streak' ? ' days' : ''
                    }`}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Recent({ progress }: { progress: StudyProgress }) {
  const { recentActivity } = progress;
  return (
    <section
      className="progress-section"
      aria-labelledby="progress-recent-title"
    >
      <div className="progress-section-head">
        <div>
          <h2 id="progress-recent-title" className="progress-section-title">
            Recent activity
          </h2>
          <p className="progress-section-sub">
            Latest chapter checks, coding exercises, and review ratings.
          </p>
        </div>
      </div>
      {recentActivity.length > 0 ? (
        <ul className="progress-activity" aria-label="Recent study activity">
          {recentActivity.map((item) => (
            <li key={item.id}>
              <Link
                to={item.href}
                className="progress-row progress-activity-row"
                aria-label={`${item.title}: ${item.chapterTitle} in ${item.bookTitle}`}
              >
                <span
                  className={`progress-activity-icon is-${item.kind}`}
                  aria-hidden="true"
                >
                  <Icon name={RECENT_ICONS[item.kind]} size={16} />
                </span>
                <span className="progress-activity-copy">
                  <span className="progress-row-title">{item.title}</span>
                  <span className="progress-row-meta">{item.detail}</span>
                  <span className="progress-row-meta">
                    {item.bookTitle} · {item.chapterTitle} ·{' '}
                    <time dateTime={new Date(item.at).toISOString()}>
                      {formatActivityTime(item.at)}
                    </time>
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="progress-section-sub">No activity yet.</p>
      )}
    </section>
  );
}

function ProfileHeader({ progress }: { progress: StudyProgress }) {
  const { level, streak, activity } = progress;
  const next = level.next;
  return (
    <section
      className="progress-profile"
      aria-labelledby="progress-profile-title"
    >
      <div className="progress-profile-main">
        <span className="progress-rank-badge" aria-hidden="true">
          <Icon name="user" size={22} />
        </span>
        <div>
          <p className="study-eyebrow">Level {level.level}</p>
          <h2 id="progress-profile-title" className="progress-rank">
            {level.rank}
          </h2>
          <p className="progress-profile-meta">
            {streak.activeDays} active{' '}
            {streak.activeDays === 1 ? 'day' : 'days'} · {streak.current}-day
            streak · {level.xp} XP · {activity.total} study{' '}
            {activity.total === 1 ? 'action' : 'actions'}
          </p>
        </div>
      </div>
      <div className="progress-level">
        <div className="progress-level-head">
          <span>
            {next
              ? `${next.remaining} XP to ${next.rank} (Level ${next.level})`
              : 'Top rank reached'}
          </span>
          <span>{level.xp} XP</span>
        </div>
        <ProgressBar
          percent={next ? next.progress * 100 : 100}
          label={
            next
              ? `Level progress to ${next.rank}`
              : 'Top rank reached'
          }
        />
        <p className="progress-level-breakdown">
          XP from {level.breakdown.answers} answers · {level.breakdown.coding}{' '}
          coding · {level.breakdown.reviews} reviews
        </p>
      </div>
    </section>
  );
}

export function ProgressPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [phase, setPhase] = useState<LoadPhase>('loading');
  const [progress, setProgress] = useState<StudyProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadProgress = useCallback(async () => {
    setPhase('loading');
    setError(null);
    try {
      const [documents, assessments, attempts, reviewCards, reviewEvents] =
        await Promise.all([
          listDocuments(),
          listAssessments(),
          listAllAssessmentAttempts(),
          listReviewCards(),
          listReviewEvents(),
        ]);
      if (!mountedRef.current) return;
      setProgress(
        buildStudyProgress({
          documents,
          assessments,
          attempts,
          reviewCards,
          reviewEvents,
          now: Date.now(),
        }),
      );
      setPhase('ready');
    } catch (caught) {
      if (!mountedRef.current) return;
      setError(studyErrorMessage(caught));
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    void loadProgress();
  }, [loadProgress]);

  const dueCount = progress?.dueCount ?? 0;

  return (
    <div className={embedded ? 'progress-page' : 'page progress-page'}>
      <div className="page-head progress-head">
        <div>
          <p className="study-eyebrow">Study profile</p>
          <h1 className="page-title">Progress</h1>
          <p className="page-subtitle">
            Your streak, mastery, skills, and milestones — built only from
            your own chapter checks, coding exercises, and reviews on this
            device.
          </p>
        </div>
        <div className="progress-head-actions">
          <Link
            to="/review"
            className={`btn ${
              dueCount > 0 ? 'btn-primary' : 'btn-tonal'
            } progress-review-cta`}
            aria-label={`Review due (${dueCount}) — ${
              dueCount > 0
                ? `Review ${dueCount} due question${dueCount === 1 ? '' : 's'}`
                : 'Open review queue'
            }`}
          >
            <Icon name="repeat" size={18} />
            Review due ({dueCount})
          </Link>
        </div>
      </div>

      {phase === 'loading' ? (
        <section className="review-panel" aria-busy="true">
          <p role="status" aria-live="polite" className="muted">
            Loading your study progress…
          </p>
        </section>
      ) : null}

      {phase === 'error' ? (
        <section className="review-panel">
          <div className="study-error" role="alert">
            <p>{error ?? 'Could not load your study progress.'}</p>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void loadProgress()}
          >
            Try again
          </button>
        </section>
      ) : null}

      {phase === 'ready' && progress && !progress.hasActivity ? (
        <section className="review-empty progress-empty" aria-labelledby="progress-empty-title">
          <span className="review-empty-icon" aria-hidden="true">
            <Icon name="grid" size={24} />
          </span>
          <h2 id="progress-empty-title">No study activity yet</h2>
          <p>
            Open a book, go to a chapter, and choose <strong>This chapter</strong>{' '}
            in the Chapter check card. Answer questions, solve coding
            exercises, and rate review cards when they come due — your streak,
            activity heatmap, mastery, skills, and milestones will fill in from
            what you actually do.
          </p>
          <div className="empty-actions progress-empty-actions">
            <Link to="/library" className="btn btn-primary">
              <Icon name="book-open" size={18} />
              Start studying
            </Link>
            <Link to="/" className="btn btn-tonal">
              Back to Home
            </Link>
          </div>
        </section>
      ) : null}

      {phase === 'ready' && progress && progress.hasActivity ? (
        <>
          <ProfileHeader progress={progress} />
          <StatTiles progress={progress} />
          <div className="progress-columns">
            <div className="progress-main">
              <ActivityHeatmap progress={progress} />
              <SolvedMastery progress={progress} />
              <Skills progress={progress} />
            </div>
            <aside className="progress-aside" aria-label="Milestones and recent activity">
              <Milestones progress={progress} />
              <Recent progress={progress} />
            </aside>
          </div>
        </>
      ) : null}
    </div>
  );
}
