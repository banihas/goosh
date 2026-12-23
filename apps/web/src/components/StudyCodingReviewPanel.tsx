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
  bookId,
  review,
  loading,
  error,
  referenceShown,
  onToggleReference,
  onRequestReview,
}: {
  question: StudyCodingQuestion;
  bookId: string;
  review: StudyCodingReview | null;
  loading: boolean;
  error: StudyCodingReviewError | undefined;
  referenceShown: boolean;
  onToggleReference: () => void;
  onRequestReview: () => void;
}) {
  const explanationId = `study-coding-explain-${question.id}`;
  return (
    <div className="study-review-block study-coding-review">
      <div className="study-review-actions">
        <button
          type="button"
          className="btn btn-tonal btn-sm"
          aria-expanded={referenceShown}
          aria-controls={explanationId}
          onClick={onToggleReference}
        >
          {referenceShown ? 'Hide explanation' : 'Explain answer'}
        </button>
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
      {referenceShown ? (
        <div id={explanationId} className="study-explanation">
          <p>
            <strong>Why:</strong> {question.explanation}
          </p>
          {question.commonMistake ? (
            <p>
              <strong>Common mistake:</strong> {question.commonMistake}
            </p>
          ) : null}
          <div>
            <p className="study-answer-label">Reference solution</p>
            <pre className="study-code-block">
              <code>{question.referenceSolution}</code>
            </pre>
          </div>
          <StudySourceLink bookId={bookId} anchor={question.sourceAnchor} />
        </div>
      ) : null}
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
