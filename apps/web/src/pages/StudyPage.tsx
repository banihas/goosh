import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type {
  StudyAnswerDraft,
  StudyAssessment,
  StudyAttempt,
  StudyCodingQuestion,
  StudyCodingResult,
  StudyQuestion,
  StudyShortAnswerFeedback,
  StudyWrittenResponseQuestion,
} from '../types';
import {
  clearCodingOutcome,
  codingCodeForQuestion,
  codingPreviewForQuestion,
  codingResultForQuestion,
  createStudyAttempt,
  emptyStudyAnswerDraft,
  feedbackForQuestion,
  gradeStudyAttempt,
  isObjectiveQuestion,
  isWrittenResponseQuestion,
  latestStudyAttempt,
  requestShortAnswerFeedback,
  studyAnswerDraft,
  studyQuestionCorrectAnswerText,
  studyUserAnswerText,
  submitStudyAttempt,
  updateStudyAttemptAnswer,
  upsertShortAnswerFeedback,
  withCodingPreview,
  withCodingResults,
} from '../lib/study/grading';
import { useAppStore } from '../state/store';
import { getStudyApiKey } from '../lib/study/credentials';
import {
  studyQuestionTypeLabel,
  studyScopeLabel,
  studyVerdictLabel,
} from '../lib/study/labels';
import { studySetupIssue } from '../lib/study/settings';
import { createReviewCardsForAttempt } from '../lib/study/review';
import { StudyError, studyErrorMessage } from '../lib/study/provider';
import { createStudyCodeRunner } from '../lib/study/coding/runner';
import {
  codingResultFromOutcome,
  failedCodingResult,
  type StudyCodeRunner,
} from '../lib/study/coding/protocol';
import {
  codingReviewForQuestion,
  requestCodingReview,
  upsertCodingReview,
} from '../lib/study/coding/review';
import {
  getAssessment,
  getDocument,
  getChapters,
  listAttemptsForAssessment,
  putAssessmentAttempt,
} from '../lib/storage';
import { Icon } from '../components/Icons';
import { StudySourceLink } from '../components/StudySourceLink';
import { StudyCodingWorkspace } from '../components/StudyCodingWorkspace';
import { StudyCodingResultDetails } from '../components/StudyCodingResultDetails';
import {
  StudyCodingReviewPanel,
  type StudyCodingReviewError,
} from '../components/StudyCodingReviewPanel';

interface FeedbackErrorState {
  message: string;
  settingsLink: boolean;
}

function statusLabel(status: string): string {
  if (status === 'correct') return 'Correct';
  if (status === 'incorrect') return 'Not quite';
  if (status === 'self-review') return 'Review yourself';
  return 'Not answered';
}

function ShortAnswerReview({
  question,
  attempt,
  documentId,
  feedback,
  loading,
  error,
  onRequestFeedback,
}: {
  question: StudyWrittenResponseQuestion;
  attempt: StudyAttempt;
  documentId: string;
  feedback: StudyShortAnswerFeedback | null;
  loading: boolean;
  error: FeedbackErrorState | undefined;
  onRequestFeedback: () => void;
}) {
  const draft = studyAnswerDraft(attempt, question.id);
  const hasResponse = draft.shortAnswerText.trim().length > 0;
  const helpId = `study-short-help-${question.id}`;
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
        </div>
      ) : null}
      <section className="study-reference" aria-label="Solution">
        <h4 className="study-solution-title">Solution</h4>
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
        <StudySourceLink documentId={documentId} anchor={question.sourceAnchor} />
      </section>
    </div>
  );
}

type DraftPatch = Partial<
  Pick<
    StudyAnswerDraft,
    | 'selectedOptionIndex'
    | 'trueFalseAnswer'
    | 'shortAnswerText'
    | 'codeText'
  >
>;

export function StudyPage() {
  const { assessmentId } = useParams<{ assessmentId: string }>();
  const navigate = useNavigate();
  const [assessment, setAssessment] = useState<StudyAssessment | null>(null);
  const [attempt, setAttemptState] = useState<StudyAttempt | null>(null);
  const [bookTitle, setBookTitle] = useState('');
  const [chapterEndParagraphId, setChapterEndParagraphId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [feedbackLoading, setFeedbackLoading] = useState<string | null>(null);
  const [feedbackErrors, setFeedbackErrors] = useState<Record<string, FeedbackErrorState>>({});
  const [codingRunning, setCodingRunning] = useState<Record<string, boolean>>({});
  const [codingSubmitting, setCodingSubmitting] = useState<Record<string, boolean>>({});
  const [codingProgress, setCodingProgress] = useState<Record<string, string | null>>({});
  const [codingErrors, setCodingErrors] = useState<Record<string, string | null>>({});
  const [reviewLoading, setReviewLoading] = useState<string | null>(null);
  const [reviewErrors, setReviewErrors] = useState<Record<string, StudyCodingReviewError>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [reviewAdded, setReviewAdded] = useState<number | null>(null);
  const [reviewSyncError, setReviewSyncError] = useState<string | null>(null);

  const attemptRef = useRef<StudyAttempt | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackControllersRef = useRef<Map<string, AbortController>>(new Map());
  const previewControllersRef = useRef<Map<string, AbortController>>(new Map());
  const codingSubmitControllersRef = useRef<Map<string, AbortController>>(new Map());
  const reviewControllersRef = useRef<Map<string, AbortController>>(new Map());
  const submitControllerRef = useRef<AbortController | null>(null);
  const runnerRef = useRef<StudyCodeRunner | null>(null);
  const mountedRef = useRef(true);

  const getRunner = useCallback((): StudyCodeRunner => {
    if (!runnerRef.current) runnerRef.current = createStudyCodeRunner();
    return runnerRef.current;
  }, []);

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
      for (const controller of feedbackControllersRef.current.values()) controller.abort();
      for (const controller of previewControllersRef.current.values()) controller.abort();
      for (const controller of codingSubmitControllersRef.current.values()) controller.abort();
      for (const controller of reviewControllersRef.current.values()) controller.abort();
      submitControllerRef.current?.abort();
      feedbackControllersRef.current.clear();
      previewControllersRef.current.clear();
      codingSubmitControllersRef.current.clear();
      reviewControllersRef.current.clear();
      runnerRef.current?.dispose();
      runnerRef.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    for (const controller of feedbackControllersRef.current.values()) controller.abort();
    for (const controller of previewControllersRef.current.values()) controller.abort();
    for (const controller of codingSubmitControllersRef.current.values()) controller.abort();
    for (const controller of reviewControllersRef.current.values()) controller.abort();
    submitControllerRef.current?.abort();
    feedbackControllersRef.current.clear();
    previewControllersRef.current.clear();
    codingSubmitControllersRef.current.clear();
    reviewControllersRef.current.clear();
    setLoading(true);
    setLoadError(null);
    setAssessment(null);
    setAttemptState(null);
    attemptRef.current = null;
    setBookTitle('');
    setChapterEndParagraphId(null);
    setQuestionIndex(0);
    setFeedbackLoading(null);
    setFeedbackErrors({});
    setCodingRunning({});
    setCodingSubmitting({});
    setCodingProgress({});
    setCodingErrors({});
    setReviewLoading(null);
    setReviewErrors({});
    setSubmitting(false);
    setSubmitError(null);
    setReviewAdded(null);
    setReviewSyncError(null);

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
          getChapters(found.documentId).catch(() => []),
          getDocument(found.documentId).catch(() => undefined),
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
  const longAnswerCount = assessment.questions.filter(
    (question) => question.type === 'long-answer',
  ).length;
  const writtenAnswerCount = shortAnswerCount + longAnswerCount;
  const codingCount = assessment.questions.filter(
    (question) => question.type === 'coding',
  ).length;
  const readerChapterPath = `/reader/${encodeURIComponent(
    assessment.documentId,
  )}?chapter=${encodeURIComponent(assessment.targetChapterId)}`;
  const newQuestionsPath = chapterEndParagraphId
    ? `${readerChapterPath}&paragraph=${encodeURIComponent(chapterEndParagraphId)}`
    : readerChapterPath;
  const contextNote = assessment.contextSummary.omittedEarlierMaterial
    ? 'To keep the check focused, material is sampled across every chapter in scope and some earlier passages were left out.'
    : assessment.contextSummary.truncated
      ? 'This chapter is long, so the questions use a sample of its material rather than every passage.'
      : null;

  const question: StudyQuestion | undefined = assessment.questions[questionIndex];
  const draft: StudyAnswerDraft | undefined = question
    ? studyAnswerDraft(attempt, question.id)
    : undefined;

  const updateCurrentAnswer = (patch: DraftPatch) => {
    if (!question || !attemptRef.current) return;
    const existing =
      attemptRef.current.answers[question.id] ?? emptyStudyAnswerDraft(question.id);
    const nextDraft: StudyAnswerDraft = {
      ...existing,
      ...patch,
      questionId: question.id,
    };
    let next = updateStudyAttemptAnswer(
      attemptRef.current,
      nextDraft,
      Date.now(),
    );
    if (question.type === 'coding' && patch.codeText !== undefined) {
      const previousCode = existing.codeText ?? question.starterCode;
      if (patch.codeText !== previousCode) {
        next = clearCodingOutcome(next, question.id, Date.now());
        previewControllersRef.current.get(question.id)?.abort();
        codingSubmitControllersRef.current.get(question.id)?.abort();
        setCodingErrors((previous) =>
          previous[question.id] ? { ...previous, [question.id]: null } : previous,
        );
      }
    }
    persistAttempt(next);
  };

  const goToQuestion = async (nextIndex: number) => {
    await flushAttempt();
    setQuestionIndex(
      Math.max(0, Math.min(assessment.questions.length - 1, nextIndex)),
    );
  };

  const handleRunSample = async (codingQuestion: StudyCodingQuestion) => {
    const currentAttempt = attemptRef.current;
    if (!currentAttempt || !mountedRef.current) return;
    const questionId = codingQuestion.id;
    previewControllersRef.current.get(questionId)?.abort();
    const controller = new AbortController();
    previewControllersRef.current.set(questionId, controller);
    setCodingErrors((previous) => ({ ...previous, [questionId]: null }));
    setCodingRunning((previous) => ({ ...previous, [questionId]: true }));
    setCodingProgress((previous) => ({
      ...previous,
      [questionId]: 'Starting the local runner…',
    }));
    try {
      const draftForRun = studyAnswerDraft(currentAttempt, questionId);
      const code = codingCodeForQuestion(codingQuestion, draftForRun);
      const publicTests = codingQuestion.tests.filter((test) => !test.hidden);
      const outcome = await getRunner().run(
        {
          language: codingQuestion.language,
          code,
          tests: publicTests,
          ...(codingQuestion.sql ? { sql: codingQuestion.sql } : {}),
        },
        {
          signal: controller.signal,
          onProgress: (progress) => {
            if (!mountedRef.current || controller.signal.aborted) return;
            setCodingProgress((previous) => ({
              ...previous,
              [questionId]: progress.message,
            }));
          },
        },
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      const result = codingResultFromOutcome(codingQuestion, outcome, true);
      if (attemptRef.current) {
        persistAttempt(withCodingPreview(attemptRef.current, result));
      }
    } catch (caught) {
      if (caught instanceof StudyError && caught.code === 'cancelled') return;
      if (!mountedRef.current || controller.signal.aborted) return;
      setCodingErrors((previous) => ({
        ...previous,
        [questionId]: studyErrorMessage(caught),
      }));
    } finally {
      if (previewControllersRef.current.get(questionId) === controller) {
        previewControllersRef.current.delete(questionId);
      }
      if (mountedRef.current) {
        setCodingRunning((previous) => ({ ...previous, [questionId]: false }));
        setCodingProgress((previous) => ({ ...previous, [questionId]: null }));
      }
    }
  };

  const handleSubmitQuestion = async (codingQuestion: StudyCodingQuestion) => {
    const currentAttempt = attemptRef.current;
    if (!currentAttempt || !mountedRef.current) return;
    const questionId = codingQuestion.id;
    previewControllersRef.current.get(questionId)?.abort();
    codingSubmitControllersRef.current.get(questionId)?.abort();
    const controller = new AbortController();
    codingSubmitControllersRef.current.set(questionId, controller);
    setCodingErrors((previous) => ({ ...previous, [questionId]: null }));
    setCodingSubmitting((previous) => ({ ...previous, [questionId]: true }));
    setCodingRunning((previous) => ({ ...previous, [questionId]: true }));
    setCodingProgress((previous) => ({
      ...previous,
      [questionId]: 'Running all tests…',
    }));
    try {
      const draftForRun = studyAnswerDraft(currentAttempt, questionId);
      const code = codingCodeForQuestion(codingQuestion, draftForRun);
      const outcome = await getRunner().run(
        {
          language: codingQuestion.language,
          code,
          tests: codingQuestion.tests,
          ...(codingQuestion.sql ? { sql: codingQuestion.sql } : {}),
        },
        {
          signal: controller.signal,
          onProgress: (progress) => {
            if (!mountedRef.current || controller.signal.aborted) return;
            setCodingProgress((previous) => ({
              ...previous,
              [questionId]: progress.message,
            }));
          },
        },
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      const result = codingResultFromOutcome(codingQuestion, outcome, false);
      if (attemptRef.current) {
        persistAttempt(
          withCodingResults(
            attemptRef.current,
            { [questionId]: result },
            Date.now(),
          ),
          true,
        );
      }
    } catch (caught) {
      if (caught instanceof StudyError && caught.code === 'cancelled') return;
      if (!mountedRef.current || controller.signal.aborted) return;
      setCodingErrors((previous) => ({
        ...previous,
        [questionId]: studyErrorMessage(caught),
      }));
    } finally {
      if (codingSubmitControllersRef.current.get(questionId) === controller) {
        codingSubmitControllersRef.current.delete(questionId);
      }
      if (mountedRef.current) {
        setCodingSubmitting((previous) => ({ ...previous, [questionId]: false }));
        setCodingRunning((previous) => ({ ...previous, [questionId]: false }));
        setCodingProgress((previous) => ({ ...previous, [questionId]: null }));
      }
    }
  };

  const handleCancelRun = (questionId: string) => {
    previewControllersRef.current.get(questionId)?.abort();
    codingSubmitControllersRef.current.get(questionId)?.abort();
    submitControllerRef.current?.abort();
  };

  const handleSubmit = async () => {
    if (!attemptRef.current || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    for (const controller of previewControllersRef.current.values()) controller.abort();
    previewControllersRef.current.clear();
    for (const controller of codingSubmitControllersRef.current.values()) controller.abort();
    codingSubmitControllersRef.current.clear();
    setCodingSubmitting({});
    const controller = new AbortController();
    submitControllerRef.current = controller;
    let working = attemptRef.current;
    const codingQuestions = assessment.questions.filter(
      (item): item is StudyCodingQuestion => item.type === 'coding',
    );
    try {
      if (codingQuestions.length > 0) {
        const runner = getRunner();
        const results: Record<string, StudyCodingResult> = {};
        for (const codingQuestion of codingQuestions) {
          if (controller.signal.aborted) {
            throw new StudyError('cancelled', 'Submission cancelled.');
          }
          const questionId = codingQuestion.id;
          const questionDraft = studyAnswerDraft(working, questionId);
          const code = codingCodeForQuestion(codingQuestion, questionDraft);
          setCodingRunning((previous) => ({ ...previous, [questionId]: true }));
          setCodingProgress((previous) => ({
            ...previous,
            [questionId]: 'Running all tests…',
          }));
          setCodingErrors((previous) => ({ ...previous, [questionId]: null }));
          try {
            const outcome = await runner.run(
              {
                language: codingQuestion.language,
                code,
                tests: codingQuestion.tests,
                ...(codingQuestion.sql ? { sql: codingQuestion.sql } : {}),
              },
              {
                signal: controller.signal,
                onProgress: (progress) => {
                  if (!mountedRef.current || controller.signal.aborted) return;
                  setCodingProgress((previous) => ({
                    ...previous,
                    [questionId]: progress.message,
                  }));
                },
              },
            );
            results[questionId] = codingResultFromOutcome(
              codingQuestion,
              outcome,
              false,
            );
          } catch (caught) {
            if (caught instanceof StudyError && caught.code === 'cancelled') {
              throw caught;
            }
            results[questionId] = failedCodingResult(
              codingQuestion,
              studyErrorMessage(caught),
            );
          } finally {
            if (mountedRef.current) {
              setCodingRunning((previous) => ({ ...previous, [questionId]: false }));
              setCodingProgress((previous) => ({ ...previous, [questionId]: null }));
            }
          }
        }
        if (controller.signal.aborted) {
          throw new StudyError('cancelled', 'Submission cancelled.');
        }
        working = withCodingResults(working, results, Date.now());
      }
      const submittedAttempt = submitStudyAttempt(assessment, working, Date.now());
      attemptRef.current = submittedAttempt;
      setAttemptState(submittedAttempt);
      try {
        await putAssessmentAttempt(submittedAttempt);
      } catch {
        if (mountedRef.current) {
          setSubmitError('Your answers were graded but could not be saved. Try again.');
        }
      }
      try {
        const review = await createReviewCardsForAttempt(
          assessment,
          submittedAttempt,
          { now: Date.now() },
        );
        if (mountedRef.current) {
          setReviewAdded(review.added);
          setReviewSyncError(null);
          if (review.added > 0) {
            const label = `${review.added} question${review.added === 1 ? '' : 's'}`;
            useAppStore.getState().toast(
              `Added ${label} to your review queue`,
              {
                tone: 'success',
                actionLabel: 'Review',
                onAction: () => navigate('/review'),
              },
            );
          }
        }
      } catch (caught) {
        if (mountedRef.current) {
          setReviewSyncError(studyErrorMessage(caught));
        }
      }
      if (mountedRef.current) {
        setQuestionIndex(0);
      }
    } catch (caught) {
      if (caught instanceof StudyError && caught.code === 'cancelled') {
        if (mountedRef.current) {
          setSubmitError('Submission cancelled. Your answers are still here.');
        }
      } else if (mountedRef.current) {
        setSubmitError(studyErrorMessage(caught));
      }
    } finally {
      if (submitControllerRef.current === controller) {
        submitControllerRef.current = null;
      }
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleRequestFeedback = async (
    shortQuestion: StudyWrittenResponseQuestion,
  ) => {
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

  const handleRequestReview = async (codingQuestion: StudyCodingQuestion) => {
    if (!attemptRef.current) return;
    const questionId = codingQuestion.id;
    setReviewErrors((previous) => {
      const next = { ...previous };
      delete next[questionId];
      return next;
    });
    const currentDraft = studyAnswerDraft(attemptRef.current, questionId);
    const userCode = codingCodeForQuestion(codingQuestion, currentDraft);
    if (!userCode.trim()) {
      setReviewErrors((previous) => ({
        ...previous,
        [questionId]: {
          message: 'Write some code before asking for a review.',
          settingsLink: false,
        },
      }));
      return;
    }
    const settings = useAppStore.getState().settings.study;
    const apiKey = await getStudyApiKey();
    const issue = studySetupIssue(settings, Boolean(apiKey));
    if (!apiKey || issue) {
      setReviewErrors((previous) => ({
        ...previous,
        [questionId]: {
          message:
            issue ?? 'Add an API key in Settings → Study to review your solution.',
          settingsLink: true,
        },
      }));
      return;
    }
    const controller = new AbortController();
    reviewControllersRef.current.get(questionId)?.abort();
    reviewControllersRef.current.set(questionId, controller);
    setReviewLoading(questionId);
    try {
      const review = await requestCodingReview({
        question: codingQuestion,
        userCode,
        settings,
        apiKey,
        signal: controller.signal,
      });
      if (!mountedRef.current) return;
      const latestAttempt = attemptRef.current;
      if (!latestAttempt) return;
      const next = upsertCodingReview(latestAttempt, review);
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
      setReviewErrors((previous) => ({
        ...previous,
        [questionId]: {
          message: studyErrorMessage(caught),
          settingsLink,
        },
      }));
    } finally {
      if (reviewControllersRef.current.get(questionId) === controller) {
        reviewControllersRef.current.delete(questionId);
      }
      if (mountedRef.current) {
        setReviewLoading((current) => (current === questionId ? null : current));
      }
    }
  };

  const handleRetake = async () => {
    if (!assessment) return;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    for (const controller of previewControllersRef.current.values()) controller.abort();
    for (const controller of codingSubmitControllersRef.current.values()) controller.abort();
    for (const controller of reviewControllersRef.current.values()) controller.abort();
    submitControllerRef.current?.abort();
    previewControllersRef.current.clear();
    codingSubmitControllersRef.current.clear();
    reviewControllersRef.current.clear();
    const fresh = createStudyAttempt(assessment, { now: Date.now() });
    attemptRef.current = fresh;
    setAttemptState(fresh);
    setQuestionIndex(0);
    setFeedbackErrors({});
    setFeedbackLoading(null);
    setCodingRunning({});
    setCodingSubmitting({});
    setCodingProgress({});
    setCodingErrors({});
    setReviewLoading(null);
    setReviewErrors({});
    setSubmitError(null);
    setReviewAdded(null);
    setReviewSyncError(null);
    await putAssessmentAttempt(fresh);
  };

  return (
    <div className="page study-page">
      <div className="page-head">
        <div>
          <p className="study-eyebrow">
            {studyScopeLabel(assessment.scope, {
              section: Boolean(assessment.targetParagraphId),
            })}
          </p>
          <h1 className="page-title">Chapter check</h1>
          <p className="page-subtitle">
            {assessment.targetTitle &&
            assessment.targetTitle !== assessment.targetChapterTitle
              ? `${assessment.targetTitle} — ${assessment.targetChapterTitle}`
              : assessment.targetChapterTitle}
            {bookTitle ? ` · ${bookTitle}` : ''}
          </p>
          <p className="muted small study-provider-note">
            Questions written by the configured Study LLM provider
            {assessment.generator.model
              ? ` (${assessment.generator.model} at ${assessment.generator.providerBaseUrl})`
              : ` at ${assessment.generator.providerBaseUrl}`}
            .
          </p>
        </div>
        <Link to={readerChapterPath} className="btn btn-ghost btn-sm">
          <Icon name="back" size={16} />
          Back to chapter
        </Link>
      </div>

      {contextNote ? <p className="study-context-note">{contextNote}</p> : null}

      {!submitted && question && draft ? (
        <section
          className={`study-quiz${question.type === 'coding' ? ' is-coding' : ''}`}
          aria-label="Chapter check questions"
        >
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

          {question.type === 'coding' ? (
            <StudyCodingWorkspace
              key={question.id}
              question={question}
              documentId={assessment.documentId}
              codeText={codingCodeForQuestion(question, draft)}
              onChangeCode={(code) => updateCurrentAnswer({ codeText: code })}
              preview={codingPreviewForQuestion(attempt, question.id)}
              submitted={codingResultForQuestion(attempt, question.id)}
              running={Boolean(codingRunning[question.id])}
              submitting={Boolean(codingSubmitting[question.id])}
              progressMessage={codingProgress[question.id] ?? null}
              runError={codingErrors[question.id] ?? null}
              onRunSample={() => void handleRunSample(question)}
              onSubmitQuestion={() => void handleSubmitQuestion(question)}
              onCancelRun={() => handleCancelRun(question.id)}
              disabled={submitting}
              questionNumber={questionIndex + 1}
              questionTotal={assessment.questions.length}
              canPrevious={questionIndex > 0}
              canNext={questionIndex < assessment.questions.length - 1}
              onPrevious={() => void goToQuestion(questionIndex - 1)}
              onNext={() => void goToQuestion(questionIndex + 1)}
              isLastQuestion={questionIndex === assessment.questions.length - 1}
              onSubmitCheck={() => void handleSubmit()}
              checkSubmitting={submitting}
            />
          ) : isWrittenResponseQuestion(question) ? (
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
                {question.type === 'long-answer'
                  ? 'Write an extended response in your own words. You can ask for feedback after submitting.'
                  : 'Answer in your own words. You can ask for feedback after submitting.'}
              </p>
              <span
                className={`field ${
                  question.type === 'long-answer'
                    ? 'study-long-answer-field'
                    : 'study-short-answer-field'
                }`}
              >
                <textarea
                  id={`study-answer-${question.id}`}
                  name={`study-answer-${question.id}`}
                  rows={question.type === 'long-answer' ? 12 : 5}
                  value={draft.shortAnswerText}
                  placeholder={
                    question.type === 'long-answer'
                      ? 'Write your response…'
                      : 'Write your answer…'
                  }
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
                  : question.type === 'multiple-choice'
                    ? question.options.map((option, index) => {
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
                      })
                    : null}
              </div>
            </fieldset>
          )}

          {question.type === 'coding' ? null : (
            <div className="study-quiz-nav">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={questionIndex === 0 || submitting}
                onClick={() => void goToQuestion(questionIndex - 1)}
              >
                <Icon name="back" size={16} />
                Back
              </button>
              <div className="study-quiz-nav-actions">
                {submitting && codingCount > 0 ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => submitControllerRef.current?.abort()}
                  >
                    Cancel
                  </button>
                ) : null}
                {questionIndex === assessment.questions.length - 1 ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={submitting}
                    onClick={() => void handleSubmit()}
                  >
                    {submitting ? 'Running tests…' : 'Submit answers'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-tonal btn-sm"
                    disabled={submitting}
                    onClick={() => void goToQuestion(questionIndex + 1)}
                  >
                    Next
                    <Icon name="forward" size={16} />
                  </button>
                )}
              </div>
            </div>
          )}
          {submitError ? (
            <div className="study-error" role="alert">
              <p>{submitError}</p>
            </div>
          ) : null}
          {question.type === 'coding' ? null : (
            <p className="muted small study-quiz-hint">
              {codingCount > 0
                ? 'You can move back and change any answer before submitting. Coding answers run all tests, including hidden tests, when you submit.'
                : 'You can move back and change any answer before submitting.'}
            </p>
          )}
        </section>
      ) : null}

      {submitted && grade ? (
        <section className="study-results" aria-labelledby="study-results-title">
          <div className="study-score-card">
            <h2 id="study-results-title">Your check</h2>
            {grade.objectiveTotal > 0 ? (
              <p className="study-score" role="status">
                You got {grade.objectiveScore} of {grade.objectiveTotal}{' '}
                multiple-choice and true/false questions right.
              </p>
            ) : null}
            {grade.codingTotal > 0 ? (
              <p className="study-score">
                {grade.codingSolved} of {grade.codingTotal} hands-on solved.
              </p>
            ) : null}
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
            {longAnswerCount > 0 ? (
              <p className="muted small">
                {longAnswerCount === 1
                  ? 'One long answer is ready to review yourself.'
                  : `${longAnswerCount} long answers are ready to review yourself.`}
              </p>
            ) : null}
            {grade.objectiveTotal === 0 &&
            writtenAnswerCount === 0 &&
            codingCount > 0 ? (
              <p className="muted small">
                Hands-on exercises are checked by their public and hidden tests.
              </p>
            ) : null}
            {reviewAdded !== null && reviewAdded > 0 ? (
              <p className="study-review-notice" role="status">
                Added {reviewAdded} question
                {reviewAdded === 1 ? '' : 's'} to your review queue.{' '}
                <Link to="/review" className="study-review-link">
                  Open review
                </Link>
              </p>
            ) : null}
            {reviewAdded === 0 ? (
              <p className="study-review-notice muted small" role="status">
                Your review queue already has these questions.{' '}
                <Link to="/review" className="study-review-link">
                  Open review
                </Link>
              </p>
            ) : null}
            {reviewSyncError ? (
              <p className="study-message" data-tone="error" role="alert">
                {reviewSyncError}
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
                    className={`study-result-card${item.type === 'coding' ? ' is-coding' : ''}`}
                    aria-labelledby={`study-result-${item.id}`}
                  >
                    <div className="study-result-head">
                      <span className="study-result-index">Question {index + 1}</span>
                      <span className="study-result-type muted small">
                        {studyQuestionTypeLabel(item.type)}
                      </span>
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
                      {item.type === 'coding' ? item.title : item.prompt}
                    </h3>
                    {item.type === 'coding' ? (
                      <>
                        <div className="study-answer-review">
                          <span className="study-answer-label">Your code</span>
                          <pre className="study-code-block">
                            <code>
                              {studyUserAnswerText(item, attempt.answers[item.id])}
                            </code>
                          </pre>
                        </div>
                        {(() => {
                          const codingResult = codingResultForQuestion(attempt, item.id);
                          return codingResult ? (
                            <StudyCodingResultDetails
                              result={codingResult}
                              mode="final"
                            />
                          ) : (
                            <p className="muted small">
                              No test results were recorded for this exercise.
                            </p>
                          );
                        })()}
                        <StudyCodingReviewPanel
                          question={item}
                          documentId={assessment.documentId}
                          review={codingReviewForQuestion(attempt, item.id)}
                          loading={reviewLoading === item.id}
                          error={reviewErrors[item.id]}
                          onRequestReview={() => void handleRequestReview(item)}
                        />
                      </>
                    ) : (
                      <>
                        <div className="study-answer-review">
                          <span className="study-answer-label">Your answer</span>
                          <p>{studyUserAnswerText(item, attempt.answers[item.id])}</p>
                        </div>
                        {isObjectiveQuestion(item) ? (
                          <section
                            className="study-explanation"
                            aria-label="Solution"
                          >
                            <h4 className="study-solution-title">Solution</h4>
                            <p>
                              <strong>Correct answer:</strong>{' '}
                              {studyQuestionCorrectAnswerText(item)}
                            </p>
                            <p>
                              <strong>Explanation:</strong> {item.explanation}
                            </p>
                            {item.commonMistake ? (
                              <p>
                                <strong>Common mistake:</strong>{' '}
                                {item.commonMistake}
                              </p>
                            ) : null}
                            <StudySourceLink
                              documentId={assessment.documentId}
                              anchor={item.sourceAnchor}
                            />
                          </section>
                        ) : isWrittenResponseQuestion(item) ? (
                          <ShortAnswerReview
                            question={item}
                            attempt={attempt}
                            documentId={assessment.documentId}
                            feedback={feedback}
                            loading={feedbackLoading === item.id}
                            error={feedbackErrors[item.id]}
                            onRequestFeedback={() => void handleRequestFeedback(item)}
                          />
                        ) : null}
                      </>
                    )}
                  </article>
                </li>
              );
            })}
          </ol>

          <div className="study-results-actions">
            <Link to="/review" className="btn btn-tonal btn-sm">
              <Icon name="repeat" size={16} />
              Review queue
            </Link>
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
