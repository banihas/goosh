import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type {
  StudyAnswerDraft,
  StudyAssessment,
  StudyAttempt,
  StudyQuestion,
  StudyShortAnswerFeedback,
  StudyShortAnswerQuestion,
  StudySourceAnchor,
} from '../types';
import {
  emptyStudyAnswerDraft,
  feedbackForQuestion,
  gradeStudyAttempt,
  isObjectiveQuestion,
  latestStudyAttempt,
  createStudyAttempt,
  requestShortAnswerFeedback,
  studyAnswerDraft,
  studyQuestionCorrectAnswerText,
  studyUserAnswerText,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
  upsertShortAnswerFeedback,
  type StudyQuestionResultStatus,
} from '../lib/study/grading';
import { useAppStore } from '../state/store';
import { getStudyApiKey } from '../lib/study/credentials';
import { studyVerdictLabel, studyScopeLabel } from '../lib/study/labels';
import { studySetupIssue } from '../lib/study/settings';
import { StudyError, studyErrorMessage } from '../lib/study/provider';
import {
  getAssessment,
  getBook,
  getChapters,
  listAttemptsForAssessment,
  putAssessmentAttempt,
} from '../lib/storage';
import { Icon } from '../components/Icons';

interface FeedbackErrorState {
  message: string;
  settingsLink: boolean;
}

function statusLabel(status: StudyQuestionResultStatus): string {
  if (status === 'correct') return 'Correct';
  if (status === 'incorrect') return 'Not quite';
  if (status === 'self-review') return 'Review yourself';
  return 'Not answered';
}

function SourceLink({
  bookId,
  anchor,
}: {
  bookId: string;
  anchor: StudySourceAnchor;
}) {
  const to = `/reader/${encodeURIComponent(bookId)}?chapter=${encodeURIComponent(
    anchor.chapterId,
  )}&paragraph=${encodeURIComponent(anchor.paragraphId)}`;
  return (
    <div className="study-source">
      <p className="study-source-excerpt">
        <span className="study-source-label">
          From the book{typeof anchor.page === 'number' ? `, page ${anchor.page}` : ''}
        </span>
        “{anchor.excerpt}”
      </p>
      <Link to={to} className="btn btn-ghost btn-sm">
        Open this passage
        <Icon name="arrow-right" size={16} />
      </Link>
    </div>
  );
}

function ShortAnswerReview({
  question,
  attempt,
  bookId,
  feedback,
  loading,
  error,
  referenceShown,
  onRequestFeedback,
  onToggleReference,
}: {
  question: StudyShortAnswerQuestion;
  attempt: StudyAttempt;
  bookId: string;
  feedback: StudyShortAnswerFeedback | null;
  loading: boolean;
  error: FeedbackErrorState | undefined;
  referenceShown: boolean;
  onRequestFeedback: () => void;
  onToggleReference: () => void;
}) {
  const draft = studyAnswerDraft(attempt, question.id);
  const hasResponse = draft.shortAnswerText.trim().length > 0;
  const helpId = `study-short-help-${question.id}`;
  const referenceId = `study-reference-${question.id}`;
  return (
    <div className="study-review-block study-short-review">
      <div className="study-review-actions">
        <button
          type="button"
          className="btn btn-tonal btn-sm"
          disabled={!hasResponse || loading}
          aria-describedby={!hasResponse ? helpId : undefined}
          onClick={onRequestFeedback}
        >
          {loading
            ? 'Checking your answer…'
            : feedback
              ? 'Ask for feedback again'
              : 'Get feedback'}
        </button>
        {!feedback ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={referenceShown}
            aria-controls={referenceId}
            onClick={onToggleReference}
          >
            {referenceShown ? 'Hide reference answer' : 'Show reference answer'}
          </button>
        ) : null}
      </div>
      {!hasResponse ? (
        <p id={helpId} className="muted small">
          Write an answer while taking the check to get feedback on it.
        </p>
      ) : null}
      {loading ? (
        <p className="small study-feedback-status" role="status" aria-live="polite">
          Reading your answer against the key points…
        </p>
      ) : null}
      {error ? (
        <div className="study-error" role="alert">
          <p>{error.message}</p>
          {error.settingsLink ? (
            <Link to="/settings?section=study" className="btn btn-tonal btn-sm">
              Open Settings → Study
            </Link>
          ) : null}
        </div>
      ) : null}
      {feedback ? (
        <div className="study-feedback">
          <p className="study-feedback-verdict">{studyVerdictLabel(feedback.verdict)}</p>
          <p>{feedback.feedback}</p>
          {feedback.criteriaMet.length > 0 ? (
            <>
              <p className="study-feedback-list-title">You covered</p>
              <ul className="study-feedback-list">
                {feedback.criteriaMet.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}
          {feedback.criteriaMissed.length > 0 ? (
            <>
              <p className="study-feedback-list-title">Worth adding</p>
              <ul className="study-feedback-list">
                {feedback.criteriaMissed.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}
          <p>
            <strong>Reference answer:</strong> {feedback.referenceAnswer}
          </p>
          <p>
            <strong>Why:</strong> {question.explanation}
          </p>
          {question.keyPoints.length > 0 ? (
            <>
              <p className="study-feedback-list-title">Key points</p>
              <ul className="study-feedback-list">
                {question.keyPoints.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </>
          ) : null}
          <SourceLink bookId={bookId} anchor={question.sourceAnchor} />
        </div>
      ) : referenceShown ? (
        <div id={referenceId} className="study-reference">
          <p>
            <strong>Reference answer:</strong> {question.referenceAnswer}
          </p>
          {question.keyPoints.length > 0 ? (
            <>
              <p className="study-feedback-list-title">Key points</p>
              <ul className="study-feedback-list">
                {question.keyPoints.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </>
          ) : null}
          <p>
            <strong>Why:</strong> {question.explanation}
          </p>
          <SourceLink bookId={bookId} anchor={question.sourceAnchor} />
        </div>
      ) : null}
    </div>
  );
}

export function StudyPage() {
  const { assessmentId } = useParams<{ assessmentId: string }>();
  const [assessment, setAssessment] = useState<StudyAssessment | null>(null);
  const [attempt, setAttemptState] = useState<StudyAttempt | null>(null);
  const [bookTitle, setBookTitle] = useState('');
  const [chapterEndParagraphId, setChapterEndParagraphId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [referenceShown, setReferenceShown] = useState<Record<string, boolean>>({});
  const [feedbackLoading, setFeedbackLoading] = useState<string | null>(null);
  const [feedbackErrors, setFeedbackErrors] = useState<Record<string, FeedbackErrorState>>({});
  const [submitting, setSubmitting] = useState(false);

  const attemptRef = useRef<StudyAttempt | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackControllersRef = useRef<Map<string, AbortController>>(new Map());
  const mountedRef = useRef(true);

  const persistAttempt = useCallback(
    (next: StudyAttempt, immediate = false) => {
      attemptRef.current = next;
      setAttemptState(next);
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (immediate) {
        void putAssessmentAttempt(next);
        return;
      }
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        const latest = attemptRef.current;
        if (latest) void putAssessmentAttempt(latest);
      }, 150);
    },
    [],
  );

  const flushAttempt = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (attemptRef.current) await putAssessmentAttempt(attemptRef.current);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        const latest = attemptRef.current;
        if (latest) void putAssessmentAttempt(latest);
      }
      for (const controller of feedbackControllersRef.current.values()) {
        controller.abort();
      }
      feedbackControllersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setAssessment(null);
    setAttemptState(null);
    attemptRef.current = null;
    setBookTitle('');
    setChapterEndParagraphId(null);
    setQuestionIndex(0);
    setRevealed({});
    setReferenceShown({});
    setFeedbackLoading(null);
    setFeedbackErrors({});
    setSubmitting(false);

    if (!assessmentId) {
      setLoadError('This chapter check is not available.');
      setLoading(false);
      return;
    }

    void (async () => {
      try {
        const found = await getAssessment(assessmentId);
        if (cancelled) return;
        if (!found) {
          setLoadError('This chapter check is not saved on this device.');
          setLoading(false);
          return;
        }
        const [attempts, chapters, book] = await Promise.all([
          listAttemptsForAssessment(assessmentId),
          getChapters(found.bookId).catch(() => []),
          getBook(found.bookId).catch(() => undefined),
        ]);
        if (cancelled) return;
        let current = latestStudyAttempt(attempts);
        if (!current) {
          current = createStudyAttempt(found, { now: Date.now() });
          await putAssessmentAttempt(current);
          if (cancelled) return;
        }
        const target = chapters.find((chapter) => chapter.id === found.targetChapterId);
        const lastParagraph = target?.paragraphs[target.paragraphs.length - 1];
        attemptRef.current = current;
        setAssessment(found);
        setAttemptState(current);
        setBookTitle(book?.title ?? '');
        setChapterEndParagraphId(lastParagraph?.id ?? null);
        setLoading(false);
      } catch {
        if (!cancelled) {
          setLoadError('Could not open this chapter check. Go back to the chapter and try again.');
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [assessmentId]);

  if (loading) {
    return (
      <div className="page study-page">
        <p role="status" aria-live="polite">
          Loading your chapter check…
        </p>
      </div>
    );
  }

  if (loadError || !assessment || !attempt || assessment.questions.length === 0) {
    return (
      <div className="page study-page">
        <div className="page-head">
          <div>
            <h1 className="page-title">Chapter check</h1>
          </div>
        </div>
        <p role="alert">{loadError ?? 'This chapter check has no questions.'}</p>
        <Link to="/library" className="btn btn-tonal btn-sm">
          Back to library
        </Link>
      </div>
    );
  }

  const submitted = attempt.status === 'submitted';
  const grade = submitted ? gradeStudyAttempt(assessment, attempt) : null;
  const resultById = new Map(
    (grade?.results ?? []).map((result) => [result.questionId, result]),
  );
  const shortAnswerCount = assessment.questions.filter(
    (question) => question.type === 'short-answer',
  ).length;
  const readerChapterPath = `/reader/${encodeURIComponent(
    assessment.bookId,
  )}?chapter=${encodeURIComponent(assessment.targetChapterId)}`;
  const newQuestionsPath = chapterEndParagraphId
    ? `${readerChapterPath}&paragraph=${encodeURIComponent(chapterEndParagraphId)}`
    : readerChapterPath;
  const contextNote = assessment.contextSummary.omittedEarlierMaterial
    ? 'To keep the check focused, questions use this chapter and the closest earlier chapters; older material was left out.'
    : assessment.contextSummary.truncated
      ? 'This chapter is long, so the questions use the first part of it.'
      : null;

  const question: StudyQuestion | undefined = assessment.questions[questionIndex];
  const draft: StudyAnswerDraft | undefined = question
    ? studyAnswerDraft(attempt, question.id)
    : undefined;

  const updateCurrentAnswer = (
    patch: Partial<
      Pick<StudyAnswerDraft, 'selectedOptionIndex' | 'trueFalseAnswer' | 'shortAnswerText'>
    >,
  ) => {
    if (!question || !attemptRef.current) return;
    const existing =
      attemptRef.current.answers[question.id] ?? emptyStudyAnswerDraft(question.id);
    const nextDraft: StudyAnswerDraft = {
      ...existing,
      ...patch,
      questionId: question.id,
    };
    const next = updateStudyAttemptAnswer(
      attemptRef.current,
      nextDraft,
      Date.now(),
    );
    persistAttempt(next);
  };

  const goToQuestion = async (nextIndex: number) => {
    await flushAttempt();
    setQuestionIndex(
      Math.max(0, Math.min(assessment.questions.length - 1, nextIndex)),
    );
  };

  const handleSubmit = async () => {
    if (!attemptRef.current || submitting) return;
    setSubmitting(true);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const submittedAttempt = submitStudyAttempt(
      assessment,
      attemptRef.current,
      Date.now(),
    );
    attemptRef.current = submittedAttempt;
    setAttemptState(submittedAttempt);
    try {
      await putAssessmentAttempt(submittedAttempt);
    } finally {
      setSubmitting(false);
      setQuestionIndex(0);
    }
  };

  const handleRequestFeedback = async (shortQuestion: StudyShortAnswerQuestion) => {
    if (!attemptRef.current) return;
    setFeedbackErrors((previous) => {
      const next = { ...previous };
      delete next[shortQuestion.id];
      return next;
    });
    const currentDraft = studyAnswerDraft(attemptRef.current, shortQuestion.id);
    const userResponse = currentDraft.shortAnswerText.trim();
    if (!userResponse) return;
    const settings = useAppStore.getState().settings.study;
    const apiKey = await getStudyApiKey();
    const issue = studySetupIssue(settings, Boolean(apiKey));
    if (!apiKey || issue) {
      setFeedbackErrors((previous) => ({
        ...previous,
        [shortQuestion.id]: {
          message: issue ?? 'Add an API key in Settings → Study to get feedback.',
          settingsLink: true,
        },
      }));
      return;
    }
    const controller = new AbortController();
    feedbackControllersRef.current.set(shortQuestion.id, controller);
    setFeedbackLoading(shortQuestion.id);
    try {
      const feedback = await requestShortAnswerFeedback({
        question: shortQuestion,
        userResponse,
        settings,
        apiKey,
        signal: controller.signal,
      });
      if (!mountedRef.current) return;
      const latestAttempt = attemptRef.current;
      if (!latestAttempt) return;
      const next = upsertShortAnswerFeedback(latestAttempt, feedback);
      attemptRef.current = next;
      setAttemptState(next);
      await putAssessmentAttempt(next);
    } catch (caught) {
      if (caught instanceof StudyError && caught.code === 'cancelled') return;
      if (!mountedRef.current) return;
      const settingsLink =
        caught instanceof StudyError &&
        (caught.code === 'missing-key' ||
          caught.code === 'invalid-config' ||
          caught.code === 'unauthorized');
      setFeedbackErrors((previous) => ({
        ...previous,
        [shortQuestion.id]: {
          message: studyErrorMessage(caught),
          settingsLink,
        },
      }));
    } finally {
      feedbackControllersRef.current.delete(shortQuestion.id);
      if (mountedRef.current) {
        setFeedbackLoading((current) =>
          current === shortQuestion.id ? null : current,
        );
      }
    }
  };

  const handleRetake = async () => {
    if (!assessment) return;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const fresh = createStudyAttempt(assessment, { now: Date.now() });
    attemptRef.current = fresh;
    setAttemptState(fresh);
    setQuestionIndex(0);
    setRevealed({});
    setReferenceShown({});
    setFeedbackErrors({});
    setFeedbackLoading(null);
    await putAssessmentAttempt(fresh);
  };

  return (
    <div className="page study-page">
      <div className="page-head">
        <div>
          <p className="study-eyebrow">{studyScopeLabel(assessment.scope)}</p>
          <h1 className="page-title">Chapter check</h1>
          <p className="page-subtitle">
            {assessment.targetChapterTitle}
            {bookTitle ? ` · ${bookTitle}` : ''}
          </p>
        </div>
        <Link to={readerChapterPath} className="btn btn-ghost btn-sm">
          <Icon name="back" size={16} />
          Back to chapter
        </Link>
      </div>

      {contextNote ? <p className="study-context-note">{contextNote}</p> : null}

      {!submitted && question && draft ? (
        <section className="study-quiz" aria-label="Chapter check questions">
          <div className="study-quiz-top">
            <p className="study-progress" role="status" aria-live="polite">
              Question {questionIndex + 1} of {assessment.questions.length}
            </p>
            <div className="study-progress-track" aria-hidden="true">
              <span
                style={{
                  width: `${((questionIndex + 1) / assessment.questions.length) * 100}%`,
                }}
              />
            </div>
          </div>

          {question.type === 'short-answer' ? (
            <div className="study-question">
              <label
                className="study-question-prompt"
                htmlFor={`study-answer-${question.id}`}
              >
                {question.prompt}
              </label>
              <p
                className="muted small"
                id={`study-answer-hint-${question.id}`}
              >
                Answer in your own words. You can ask for feedback after
                submitting.
              </p>
              <span className="field study-short-answer-field">
                <textarea
                  id={`study-answer-${question.id}`}
                  name={`study-answer-${question.id}`}
                  rows={5}
                  value={draft.shortAnswerText}
                  placeholder="Write your answer…"
                  aria-describedby={`study-answer-hint-${question.id}`}
                  onChange={(event) =>
                    updateCurrentAnswer({ shortAnswerText: event.target.value })
                  }
                />
              </span>
            </div>
          ) : (
            <fieldset className="study-question">
              <legend className="study-question-prompt">{question.prompt}</legend>
              <div className="study-options">
                {question.type === 'true-false'
                  ? ([true, false] as const).map((value) => {
                      const label = value ? 'True' : 'False';
                      const checked = draft.trueFalseAnswer === value;
                      return (
                        <label
                          key={label}
                          className={`study-option${checked ? ' is-selected' : ''}`}
                        >
                          <input
                            type="radio"
                            name={`study-answer-${question.id}`}
                            value={label}
                            checked={checked}
                            onChange={() =>
                              updateCurrentAnswer({ trueFalseAnswer: value })
                            }
                          />
                          <span>{label}</span>
                        </label>
                      );
                    })
                  : question.options.map((option, index) => {
                      const checked = draft.selectedOptionIndex === index;
                      return (
                        <label
                          key={`${question.id}-${index}`}
                          className={`study-option${checked ? ' is-selected' : ''}`}
                        >
                          <input
                            type="radio"
                            name={`study-answer-${question.id}`}
                            value={String(index)}
                            checked={checked}
                            onChange={() =>
                              updateCurrentAnswer({ selectedOptionIndex: index })
                            }
                          />
                          <span>{option}</span>
                        </label>
                      );
                    })}
              </div>
            </fieldset>
          )}

          <div className="study-quiz-nav">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={questionIndex === 0}
              onClick={() => void goToQuestion(questionIndex - 1)}
            >
              <Icon name="back" size={16} />
              Back
            </button>
            {questionIndex === assessment.questions.length - 1 ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={submitting}
                onClick={() => void handleSubmit()}
              >
                {submitting ? 'Submitting…' : 'Submit answers'}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                onClick={() => void goToQuestion(questionIndex + 1)}
              >
                Next
                <Icon name="forward" size={16} />
              </button>
            )}
          </div>
          <p className="muted small study-quiz-hint">
            You can move back and change any answer before submitting.
          </p>
        </section>
      ) : null}

      {submitted && grade ? (
        <section className="study-results" aria-labelledby="study-results-title">
          <div className="study-score-card">
            <h2 id="study-results-title">Your check</h2>
            <p className="study-score" role="status">
              {grade.objectiveTotal > 0
                ? `You got ${grade.objectiveScore} of ${grade.objectiveTotal} multiple-choice and true/false questions right.`
                : 'This check has short-answer questions to review.'}
            </p>
            {grade.objectiveTotal > 0 &&
            grade.objectiveAnswered < grade.objectiveTotal ? (
              <p className="muted small">
                {grade.objectiveTotal - grade.objectiveAnswered} multiple-choice
                or true/false{' '}
                {grade.objectiveTotal - grade.objectiveAnswered === 1
                  ? 'question was'
                  : 'questions were'}{' '}
                left unanswered.
              </p>
            ) : null}
            {shortAnswerCount > 0 ? (
              <p className="muted small">
                {shortAnswerCount === 1
                  ? 'One short answer is ready to review yourself.'
                  : `${shortAnswerCount} short answers are ready to review yourself.`}
              </p>
            ) : null}
          </div>

          <ol className="study-result-list">
            {assessment.questions.map((item, index) => {
              const result = resultById.get(item.id);
              const status = result?.status ?? 'unanswered';
              const feedback = feedbackForQuestion(attempt, item.id);
              return (
                <li key={item.id}>
                  <article
                    className="study-result-card"
                    aria-labelledby={`study-result-${item.id}`}
                  >
                    <div className="study-result-head">
                      <span className="study-result-index">Question {index + 1}</span>
                      <span
                        className="study-status-badge"
                        data-status={status}
                      >
                        {statusLabel(status)}
                      </span>
                    </div>
                    <h3
                      id={`study-result-${item.id}`}
                      className="study-result-prompt"
                    >
                      {item.prompt}
                    </h3>
                    <div className="study-answer-review">
                      <span className="study-answer-label">Your answer</span>
                      <p>{studyUserAnswerText(item, attempt.answers[item.id])}</p>
                    </div>
                    {isObjectiveQuestion(item) ? (
                      <div className="study-review-block">
                        <button
                          type="button"
                          className="btn btn-tonal btn-sm"
                          aria-expanded={Boolean(revealed[item.id])}
                          aria-controls={`study-explain-${item.id}`}
                          onClick={() =>
                            setRevealed((previous) => ({
                              ...previous,
                              [item.id]: !previous[item.id],
                            }))
                          }
                        >
                          {revealed[item.id] ? 'Hide explanation' : 'Explain answer'}
                        </button>
                        {revealed[item.id] ? (
                          <div
                            id={`study-explain-${item.id}`}
                            className="study-explanation"
                          >
                            <p>
                              <strong>Correct answer:</strong>{' '}
                              {studyQuestionCorrectAnswerText(item)}
                            </p>
                            <p>
                              <strong>Why:</strong> {item.explanation}
                            </p>
                            {item.commonMistake ? (
                              <p>
                                <strong>Common mistake:</strong> {item.commonMistake}
                              </p>
                            ) : null}
                            <SourceLink
                              bookId={assessment.bookId}
                              anchor={item.sourceAnchor}
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <ShortAnswerReview
                        question={item}
                        attempt={attempt}
                        bookId={assessment.bookId}
                        feedback={feedback}
                        loading={feedbackLoading === item.id}
                        error={feedbackErrors[item.id]}
                        referenceShown={Boolean(referenceShown[item.id])}
                        onRequestFeedback={() => void handleRequestFeedback(item)}
                        onToggleReference={() =>
                          setReferenceShown((previous) => ({
                            ...previous,
                            [item.id]: !previous[item.id],
                          }))
                        }
                      />
                    )}
                  </article>
                </li>
              );
            })}
          </ol>

          <div className="study-results-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void handleRetake()}
            >
              Retake this check
            </button>
            <Link to={newQuestionsPath} className="btn btn-tonal btn-sm">
              New questions
            </Link>
            <Link to={readerChapterPath} className="btn btn-ghost btn-sm">
              <Icon name="back" size={16} />
              Back to chapter
            </Link>
          </div>
        </section>
      ) : null}
    </div>
  );
}
