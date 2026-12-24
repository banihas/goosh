import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  StudyCodingQuestion,
  StudyCodingResult,
  StudyQuestion,
} from '../types';
import { Icon } from '../components/Icons';
import { StudySourceLink } from '../components/StudySourceLink';
import {
  StudyCodingSolutionPanel,
  StudyCodingWorkspace,
} from '../components/StudyCodingWorkspace';
import {
  getReviewSummary,
  loadReviewSession,
  rateReviewCard,
} from '../lib/study/review';
import {
  RATING_ORDER,
  formatReviewDueLabel,
  reviewRatingLabel,
  reviewRatingOptions,
  type ReviewQueueSummary,
  type StudyReviewCard,
  type StudyReviewRating,
} from '../lib/study/srs';
import { studyQuestionTypeLabel } from '../lib/study/labels';
import { studyQuestionCorrectAnswerText } from '../lib/study/grading';
import { createStudyCodeRunner } from '../lib/study/coding/runner';
import {
  codingResultFromOutcome,
  failedCodingResult,
  type StudyCodeRunner,
} from '../lib/study/coding/protocol';
import { StudyError, studyErrorMessage } from '../lib/study/provider';

type ReviewPhase = 'loading' | 'empty' | 'reviewing' | 'summary' | 'error';

interface SessionSummaryState {
  reviewed: number;
  ratings: Record<StudyReviewRating, number>;
  nextDueAt: number | null;
  finishedAt: number;
}

function emptyRatings(): Record<StudyReviewRating, number> {
  return { again: 0, hard: 0, good: 0, easy: 0 };
}

function userAnswerText(
  question: StudyQuestion,
  selectedOptionIndex: number | null,
  trueFalseAnswer: boolean | null,
  shortAnswerText: string,
): string | null {
  if (question.type === 'multiple-choice') {
    return selectedOptionIndex !== null
      ? question.options[selectedOptionIndex] ?? null
      : null;
  }
  if (question.type === 'true-false') {
    return trueFalseAnswer === null ? null : trueFalseAnswer ? 'True' : 'False';
  }
  if (question.type === 'short-answer' || question.type === 'long-answer') {
    return shortAnswerText.trim() || null;
  }
  return null;
}

function ReviewSolutionPanel({
  card,
  question,
  userAnswer,
}: {
  card: StudyReviewCard;
  question: StudyQuestion;
  userAnswer: string | null;
}) {
  if (question.type === 'coding') {
    return <StudyCodingSolutionPanel question={question} documentId={card.documentId} />;
  }
  if (question.type === 'multiple-choice' || question.type === 'true-false') {
    return (
      <section className="study-explanation review-solution" aria-label="Solution">
        <h4 className="study-solution-title">Solution</h4>
        {userAnswer ? (
          <p className="muted small">Your answer: {userAnswer}</p>
        ) : null}
        <p>
          <strong>Correct answer:</strong>{' '}
          {studyQuestionCorrectAnswerText(question)}
        </p>
        <p>
          <strong>Explanation:</strong> {question.explanation}
        </p>
        {question.commonMistake ? (
          <p>
            <strong>Common mistake:</strong> {question.commonMistake}
          </p>
        ) : null}
        <StudySourceLink documentId={card.documentId} anchor={question.sourceAnchor} />
      </section>
    );
  }
  return (
    <section className="study-reference review-solution" aria-label="Solution">
      <h4 className="study-solution-title">Solution</h4>
      {userAnswer ? (
        <p className="muted small">Your answer: {userAnswer}</p>
      ) : null}
      <p>
        <strong>Reference answer:</strong> {question.referenceAnswer}
      </p>
      {question.keyPoints.length > 0 ? (
        <>
          <p className="study-feedback-list-title">
            {question.type === 'long-answer'
              ? 'Rubric / key points'
              : 'Key points'}
          </p>
          <ul className="study-feedback-list">
            {question.keyPoints.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </>
      ) : null}
      <p>
        <strong>Explanation:</strong> {question.explanation}
      </p>
      {question.commonMistake ? (
        <p>
          <strong>Common mistake:</strong> {question.commonMistake}
        </p>
      ) : null}
      <StudySourceLink documentId={card.documentId} anchor={question.sourceAnchor} />
    </section>
  );
}

export function ReviewPage() {
  const [phase, setPhase] = useState<ReviewPhase>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [emptySummary, setEmptySummary] = useState<ReviewQueueSummary | null>(
    null,
  );
  const [queue, setQueue] = useState<StudyReviewCard[]>([]);
  const [index, setIndex] = useState(0);
  const [session, setSession] = useState<SessionSummaryState | null>(null);
  const [selectedOptionIndex, setSelectedOptionIndex] = useState<number | null>(
    null,
  );
  const [trueFalseAnswer, setTrueFalseAnswer] = useState<boolean | null>(null);
  const [shortAnswerText, setShortAnswerText] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [savingRating, setSavingRating] = useState(false);
  const [ratingError, setRatingError] = useState<string | null>(null);
  const [codeText, setCodeText] = useState('');
  const [preview, setPreview] = useState<StudyCodingResult | null>(null);
  const [submittedResult, setSubmittedResult] =
    useState<StudyCodingResult | null>(null);
  const [codingRunning, setCodingRunning] = useState(false);
  const [codingSubmitting, setCodingSubmitting] = useState(false);
  const [codingProgress, setCodingProgress] = useState<string | null>(null);
  const [codingError, setCodingError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const runnerRef = useRef<StudyCodeRunner | null>(null);
  const runControllerRef = useRef<AbortController | null>(null);
  const submitControllerRef = useRef<AbortController | null>(null);
  const startedAtRef = useRef(Date.now());
  const formId = useId();

  const resetQuestionState = useCallback((card: StudyReviewCard | undefined) => {
    runControllerRef.current?.abort();
    runControllerRef.current = null;
    submitControllerRef.current?.abort();
    submitControllerRef.current = null;
    setSelectedOptionIndex(null);
    setTrueFalseAnswer(null);
    setShortAnswerText('');
    setRevealed(false);
    setRatingError(null);
    setSavingRating(false);
    setCodeText(card?.question.type === 'coding' ? card.question.starterCode : '');
    setPreview(null);
    setSubmittedResult(null);
    setCodingRunning(false);
    setCodingSubmitting(false);
    setCodingProgress(null);
    setCodingError(null);
    startedAtRef.current = Date.now();
  }, []);

  const loadSession = useCallback(async () => {
    setPhase('loading');
    setLoadError(null);
    setEmptySummary(null);
    try {
      const loaded = await loadReviewSession(Date.now());
      if (!mountedRef.current) return;
      setEmptySummary(loaded.summary);
      if (loaded.due.length === 0) {
        setQueue([]);
        setIndex(0);
        setSession(null);
        setPhase('empty');
        return;
      }
      setQueue(loaded.due);
      setIndex(0);
      setSession({
        reviewed: 0,
        ratings: emptyRatings(),
        nextDueAt: null,
        finishedAt: 0,
      });
      resetQuestionState(loaded.due[0]);
      setPhase('reviewing');
    } catch (caught) {
      if (!mountedRef.current) return;
      setLoadError(studyErrorMessage(caught));
      setPhase('error');
    }
  }, [resetQuestionState]);

  useEffect(() => {
    mountedRef.current = true;
    void loadSession();
    return () => {
      mountedRef.current = false;
      runControllerRef.current?.abort();
      submitControllerRef.current?.abort();
      runnerRef.current?.dispose();
      runnerRef.current = null;
    };
  }, [loadSession]);

  const getRunner = useCallback((): StudyCodeRunner => {
    if (!runnerRef.current) runnerRef.current = createStudyCodeRunner();
    return runnerRef.current;
  }, []);

  const handleChangeCode = useCallback((code: string) => {
    setCodeText(code);
    setPreview(null);
    setSubmittedResult(null);
    setRevealed(false);
    setCodingError(null);
    runControllerRef.current?.abort();
    submitControllerRef.current?.abort();
  }, []);

  const handleRunSample = async (question: StudyCodingQuestion) => {
    if (codingRunning || codingSubmitting || savingRating) return;
    runControllerRef.current?.abort();
    const controller = new AbortController();
    runControllerRef.current = controller;
    setCodingError(null);
    setCodingRunning(true);
    setCodingProgress('Starting the local runner…');
    try {
      const outcome = await getRunner().run(
        {
          language: question.language,
          code: codeText,
          tests: question.tests.filter((test) => !test.hidden),
          ...(question.sql ? { sql: question.sql } : {}),
        },
        {
          signal: controller.signal,
          onProgress: (progress) => {
            if (!mountedRef.current || controller.signal.aborted) return;
            setCodingProgress(progress.message);
          },
        },
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      setPreview(codingResultFromOutcome(question, outcome, true));
    } catch (caught) {
      if (caught instanceof StudyError && caught.code === 'cancelled') return;
      if (!mountedRef.current || controller.signal.aborted) return;
      setCodingError(studyErrorMessage(caught));
    } finally {
      if (runControllerRef.current === controller) {
        runControllerRef.current = null;
        if (mountedRef.current) {
          setCodingRunning(false);
          setCodingProgress(null);
        }
      }
    }
  };

  const handleSubmitCoding = async (question: StudyCodingQuestion) => {
    if (codingRunning || codingSubmitting || savingRating) return;
    runControllerRef.current?.abort();
    submitControllerRef.current?.abort();
    const controller = new AbortController();
    submitControllerRef.current = controller;
    setCodingError(null);
    setCodingSubmitting(true);
    setCodingRunning(true);
    setCodingProgress('Running all tests…');
    try {
      const outcome = await getRunner().run(
        {
          language: question.language,
          code: codeText,
          tests: question.tests,
          ...(question.sql ? { sql: question.sql } : {}),
        },
        {
          signal: controller.signal,
          onProgress: (progress) => {
            if (!mountedRef.current || controller.signal.aborted) return;
            setCodingProgress(progress.message);
          },
        },
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      setSubmittedResult(codingResultFromOutcome(question, outcome, false));
      setRevealed(true);
    } catch (caught) {
      if (caught instanceof StudyError && caught.code === 'cancelled') return;
      if (!mountedRef.current || controller.signal.aborted) return;
      const message = studyErrorMessage(caught);
      setCodingError(message);
      setSubmittedResult(failedCodingResult(question, message));
      setRevealed(true);
    } finally {
      if (submitControllerRef.current === controller) {
        submitControllerRef.current = null;
        if (mountedRef.current) {
          setCodingSubmitting(false);
          setCodingRunning(false);
          setCodingProgress(null);
        }
      }
    }
  };

  const handleCancelRun = () => {
    runControllerRef.current?.abort();
    submitControllerRef.current?.abort();
  };

  const currentCard = queue[index];
  const question = currentCard?.question;
  const ratingOptions = currentCard
    ? reviewRatingOptions(currentCard, Date.now())
    : [];
  const suggestedRating: StudyReviewRating | null =
    question?.type === 'coding' && submittedResult
      ? submittedResult.passed
        ? 'good'
        : 'again'
      : null;
  const suggestionText =
    suggestedRating === 'good'
      ? 'All tests passed — Good or Easy fits.'
      : suggestedRating === 'again'
        ? 'Not every test passed — Again fits.'
        : null;
  let canReveal = false;
  if (question) {
    if (question.type === 'multiple-choice') {
      canReveal =
        selectedOptionIndex !== null &&
        selectedOptionIndex >= 0 &&
        selectedOptionIndex < question.options.length;
    } else if (question.type === 'true-false') {
      canReveal = trueFalseAnswer !== null;
    } else if (
      question.type === 'short-answer' ||
      question.type === 'long-answer'
    ) {
      canReveal = shortAnswerText.trim().length > 0;
    } else {
      canReveal = submittedResult !== null;
    }
  }
  const answerText =
    currentCard && question
      ? userAnswerText(
          question,
          selectedOptionIndex,
          trueFalseAnswer,
          shortAnswerText,
        )
      : null;

  const handleRate = async (rating: StudyReviewRating) => {
    if (!currentCard || savingRating) return;
    setSavingRating(true);
    setRatingError(null);
    const now = Date.now();
    const reviewDurationMs = Math.max(0, now - startedAtRef.current);
    try {
      const result = await rateReviewCard({
        cardId: currentCard.id,
        rating,
        now,
        reviewDurationMs,
      });
      if (!mountedRef.current) return;
      const base: SessionSummaryState = session ?? {
        reviewed: 0,
        ratings: emptyRatings(),
        nextDueAt: null,
        finishedAt: 0,
      };
      const updated: SessionSummaryState = {
        ...base,
        reviewed: base.reviewed + 1,
        ratings: { ...base.ratings, [rating]: base.ratings[rating] + 1 },
        finishedAt: now,
      };
      if (index + 1 < queue.length) {
        setSession(updated);
        setIndex(index + 1);
        resetQuestionState(queue[index + 1]);
      } else {
        let nextDueAt: number | null = result.card.dueAt;
        try {
          const summary = await getReviewSummary(now);
          nextDueAt = summary.nextDueAt;
        } catch {
          // Keep the reviewed card's due time as a fallback.
        }
        if (!mountedRef.current) return;
        setSession({ ...updated, nextDueAt });
        setPhase('summary');
      }
    } catch (caught) {
      if (mountedRef.current) setRatingError(studyErrorMessage(caught));
    } finally {
      if (mountedRef.current) setSavingRating(false);
    }
  };

  const now = Date.now();
  const emptyNextLabel =
    emptySummary?.nextDueAt != null
      ? formatReviewDueLabel(emptySummary.nextDueAt, now)
      : null;
  const summaryNextLabel =
    session?.nextDueAt != null
      ? session.nextDueAt <= now
        ? 'Next review is due now.'
        : `Next review ${formatReviewDueLabel(session.nextDueAt, now)}.`
      : 'No cards are scheduled yet.';

  return (
    <div className="page review-page">
      <div className="page-head">
        <div>
          <p className="study-eyebrow">Spaced repetition</p>
          <h1 className="page-title">Review</h1>
          <p className="page-subtitle">
            {phase === 'reviewing' && currentCard
              ? `${currentCard.chapterTitle}${
                  currentCard.sectionLabel
                    ? ` — ${currentCard.sectionLabel}`
                    : ''
                }`
              : 'Review due questions from your chapter checks.'}
          </p>
        </div>
        <Link to="/" className="btn btn-ghost btn-sm">
          <Icon name="back" size={16} />
          Back to Home
        </Link>
      </div>

      {phase === 'loading' ? (
        <section className="review-panel" aria-busy="true">
          <p role="status" aria-live="polite" className="muted">
            Loading your review queue…
          </p>
        </section>
      ) : null}

      {phase === 'error' ? (
        <section className="review-panel">
          <div className="study-error" role="alert">
            <p>{loadError ?? 'Could not load your review queue.'}</p>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void loadSession()}
          >
            Try again
          </button>
        </section>
      ) : null}

      {phase === 'empty' ? (
        <section className="review-empty" aria-labelledby="review-empty-title">
          <div className="review-empty-icon" aria-hidden="true">
            <Icon name="check" size={24} />
          </div>
          <h2 id="review-empty-title">All caught up</h2>
          {emptySummary?.totalCards === 0 ? (
            <p>
              No review cards yet. Complete a chapter check and its questions
              will join your review queue.
            </p>
          ) : (
            <p>
              {emptyNextLabel && emptySummary?.nextDueAt != null &&
              emptySummary.nextDueAt > now
                ? `Nothing is due right now. Next due ${emptyNextLabel}.`
                : 'Nothing is due right now.'}
            </p>
          )}
          <div className="empty-actions">
            <Link to="/library" className="btn btn-primary">
              Open library
            </Link>
            <Link to="/" className="btn btn-tonal">
              Back to Home
            </Link>
          </div>
        </section>
      ) : null}

      {phase === 'summary' && session ? (
        <section
          className="review-summary"
          aria-labelledby="review-summary-title"
        >
          <p className="study-eyebrow">Session complete</p>
          <h2 id="review-summary-title" className="review-summary-title">
            You reviewed {session.reviewed} question
            {session.reviewed === 1 ? '' : 's'}.
          </h2>
          <p className="muted">
            Your ratings decide when each question comes back.
          </p>
          <dl className="review-summary-grid">
            {RATING_ORDER.map((rating) => (
              <div className="review-summary-stat" key={rating}>
                <dt>{reviewRatingLabel(rating)}</dt>
                <dd>{session.ratings[rating]}</dd>
              </div>
            ))}
          </dl>
          <p className="review-summary-next" role="status">
            {summaryNextLabel}
          </p>
          <div className="study-results-actions">
            <Link to="/" className="btn btn-primary btn-sm">
              Back to Home
            </Link>
            <Link to="/library" className="btn btn-tonal btn-sm">
              Open library
            </Link>
          </div>
        </section>
      ) : null}

      {phase === 'reviewing' && currentCard && question ? (
        <section
          className="review-session"
          aria-label="Review session"
          aria-describedby={`review-progress-${formId}`}
        >
          <div className="review-card-head">
            <div className="review-card-meta">
              <p className="study-eyebrow">{currentCard.topicLabel}</p>
              <div className="review-progress-row">
                <p
                  id={`review-progress-${formId}`}
                  className="study-progress"
                  role="status"
                  aria-live="polite"
                >
                  Question {index + 1} of {queue.length}
                </p>
                <span className="study-result-type muted small">
                  {studyQuestionTypeLabel(currentCard.questionType)}
                </span>
              </div>
            </div>
            <div className="study-progress-track" aria-hidden="true">
              <span
                style={{
                  width: `${((index + 1) / queue.length) * 100}%`,
                }}
              />
            </div>
          </div>

          <article
            className={`review-question-card${
              question.type === 'coding' ? ' is-coding' : ''
            }`}
            aria-labelledby={`review-question-${formId}`}
          >
            {question.type === 'coding' ? (
              <>
                <h2
                  id={`review-question-${formId}`}
                  className="sr-only"
                >
                  {question.title}
                </h2>
                <StudyCodingWorkspace
                  key={currentCard.id}
                  question={question}
                  documentId={currentCard.documentId}
                  codeText={codeText}
                  onChangeCode={handleChangeCode}
                  preview={preview}
                  submitted={submittedResult}
                  running={codingRunning}
                  submitting={codingSubmitting}
                  progressMessage={codingProgress}
                  runError={codingError}
                  onRunSample={() => void handleRunSample(question)}
                  onSubmitQuestion={() => void handleSubmitCoding(question)}
                  onCancelRun={handleCancelRun}
                  disabled={savingRating}
                  questionNumber={index + 1}
                  questionTotal={queue.length}
                  canPrevious={false}
                  canNext={false}
                  onPrevious={() => undefined}
                  onNext={() => undefined}
                  isLastQuestion={false}
                  onSubmitCheck={() => undefined}
                  checkSubmitting={false}
                />
              </>
            ) : question.type === 'multiple-choice' ||
              question.type === 'true-false' ? (
              <fieldset className="study-question">
                <legend
                  id={`review-question-${formId}`}
                  className="study-question-prompt"
                >
                  {question.prompt}
                </legend>
                <div className="study-options">
                  {question.type === 'true-false'
                    ? ([true, false] as const).map((value) => {
                        const label = value ? 'True' : 'False';
                        const checked = trueFalseAnswer === value;
                        return (
                          <label
                            key={label}
                            className={`study-option${checked ? ' is-selected' : ''}`}
                          >
                            <input
                              type="radio"
                              name={`review-answer-${formId}`}
                              value={label}
                              checked={checked}
                              disabled={revealed || savingRating}
                              onChange={() => setTrueFalseAnswer(value)}
                            />
                            <span>{label}</span>
                          </label>
                        );
                      })
                    : question.options.map((option, optionIndex) => {
                        const checked = selectedOptionIndex === optionIndex;
                        return (
                          <label
                            key={`${currentCard.id}-${optionIndex}`}
                            className={`study-option${checked ? ' is-selected' : ''}`}
                          >
                            <input
                              type="radio"
                              name={`review-answer-${formId}`}
                              value={String(optionIndex)}
                              checked={checked}
                              disabled={revealed || savingRating}
                              onChange={() =>
                                setSelectedOptionIndex(optionIndex)
                              }
                            />
                            <span>{option}</span>
                          </label>
                        );
                      })}
                </div>
              </fieldset>
            ) : (
              <div className="study-question">
                <label
                  id={`review-question-${formId}`}
                  className="study-question-prompt"
                  htmlFor={`review-answer-${formId}`}
                >
                  {question.prompt}
                </label>
                <p className="muted small">
                  {question.type === 'long-answer'
                    ? 'Write an extended response in your own words, then compare it with the reference answer.'
                    : 'Answer in your own words, then compare it with the reference answer.'}
                </p>
                <span
                  className={`field ${
                    question.type === 'long-answer'
                      ? 'study-long-answer-field'
                      : 'study-short-answer-field'
                  }`}
                >
                  <textarea
                    id={`review-answer-${formId}`}
                    name={`review-answer-${formId}`}
                    rows={question.type === 'long-answer' ? 12 : 5}
                    value={shortAnswerText}
                    disabled={revealed || savingRating}
                    placeholder={
                      question.type === 'long-answer'
                        ? 'Write your response…'
                        : 'Write your answer…'
                    }
                    onChange={(event) =>
                      setShortAnswerText(event.target.value)
                    }
                  />
                </span>
              </div>
            )}

            {question.type !== 'coding' && !revealed ? (
              <div className="review-answer-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!canReveal || savingRating}
                  onClick={() => setRevealed(true)}
                >
                  Show answer
                </button>
                <span className="muted small">
                  {canReveal
                    ? 'Compare your answer, then rate your recall.'
                    : 'Answer the question to reveal the reference answer.'}
                </span>
              </div>
            ) : null}

            {question.type === 'coding' && !revealed ? (
              <p className="muted small review-coding-hint">
                Run sample tests while you work, then Submit to check every
                test and reveal the solution.
              </p>
            ) : null}

            {revealed ? (
              <>
                <ReviewSolutionPanel
                  card={currentCard}
                  question={question}
                  userAnswer={answerText}
                />
                <section
                  className="review-rating"
                  aria-labelledby={`review-rating-title-${formId}`}
                >
                  <div className="review-rating-head">
                    <h2
                      id={`review-rating-title-${formId}`}
                      className="review-rating-title"
                    >
                      How well did you recall it?
                    </h2>
                    <p className="muted small">
                      Your rating schedules the next review.
                    </p>
                  </div>
                  {suggestionText ? (
                    <p className="review-suggestion" role="status">
                      {suggestionText}
                    </p>
                  ) : null}
                  <div
                    className="review-rating-grid"
                    role="group"
                    aria-labelledby={`review-rating-title-${formId}`}
                  >
                    {ratingOptions.map((option) => {
                      const suggested = suggestedRating === option.rating;
                      return (
                        <button
                          key={option.rating}
                          type="button"
                          className={`review-rating-button review-rating-${option.rating}${
                            suggested ? ' is-suggested' : ''
                          }`}
                          disabled={savingRating}
                          aria-label={`${option.label} — next review ${option.dueLabel}`}
                          onClick={() => void handleRate(option.rating)}
                        >
                          <span className="review-rating-label">
                            {option.label}
                          </span>
                          <span className="review-rating-hint">
                            {option.dueLabel}
                          </span>
                          {suggested ? (
                            <span className="review-rating-suggested">
                              Suggested
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                  {savingRating ? (
                    <p
                      className="muted small"
                      role="status"
                      aria-live="polite"
                    >
                      Saving your rating…
                    </p>
                  ) : null}
                  {ratingError ? (
                    <div className="study-error" role="alert">
                      <p>{ratingError}</p>
                    </div>
                  ) : null}
                </section>
              </>
            ) : null}
          </article>
        </section>
      ) : null}
    </div>
  );
}
