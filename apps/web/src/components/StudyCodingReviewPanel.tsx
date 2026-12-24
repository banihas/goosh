import { Link } from 'react-router-dom';
import type {
  StudyCodingQuestion,
  StudyCodingReview,
} from '../types';
import { studyVerdictLabel } from '../lib/study/labels';
import { StudySourceLink } from './StudySourceLink';

export interface StudyCodingReviewError {
  message: string;
  settingsLink: boolean;
}

export function StudyCodingReviewPanel({
  question,
  documentId,
  review,
  loading,
  error,
  onRequestReview,
}: {
  question: StudyCodingQuestion;
  documentId: string;
  review: StudyCodingReview | null;
  loading: boolean;
  error: StudyCodingReviewError | undefined;
  onRequestReview: () => void;
}) {
  const solutionId = `study-coding-solution-${question.id}`;
  return (
    <div className="study-review-block study-coding-review">
      <div className="study-review-actions">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={loading}
          onClick={onRequestReview}
        >
          {loading
            ? 'Reviewing your solution…'
            : review
              ? 'Review again'
              : 'Review my solution'}
        </button>
      </div>
      <section
        id={solutionId}
        className="study-explanation"
        aria-label="Solution"
      >
        <h4 className="study-solution-title">Solution</h4>
        <div>
          <p className="study-answer-label">Reference solution</p>
          <pre className="study-code-block">
            <code>{question.referenceSolution}</code>
          </pre>
        </div>
        <p>
          <strong>Explanation:</strong> {question.explanation}
        </p>
        {question.commonMistake ? (
          <p>
            <strong>Common mistake:</strong> {question.commonMistake}
          </p>
        ) : null}
        <StudySourceLink documentId={documentId} anchor={question.sourceAnchor} />
      </section>
      {loading ? (
        <p className="small study-feedback-status" role="status" aria-live="polite">
          Reading your solution against the tests and reference…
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
      {review ? (
        <div className="study-feedback">
          <p className="study-feedback-verdict">
            {studyVerdictLabel(review.verdict)}
          </p>
          <p>{review.feedback}</p>
          {review.whatWorks.length > 0 ? (
            <>
              <p className="study-feedback-list-title">What works</p>
              <ul className="study-feedback-list">
                {review.whatWorks.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}
          {review.whatToFix.length > 0 ? (
            <>
              <p className="study-feedback-list-title">What to fix next</p>
              <ul className="study-feedback-list">
                {review.whatToFix.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}
          {review.approach ? (
            <p>
              <strong>Approach:</strong> {review.approach}
            </p>
          ) : null}
          {review.complexity ? (
            <p>
              <strong>Complexity:</strong> {review.complexity}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
