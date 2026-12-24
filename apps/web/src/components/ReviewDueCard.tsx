import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from './Icons';
import { getReviewSummary, type ReviewSummary } from '../lib/study/review';
import { formatReviewDueLabel } from '../lib/study/srs';
import { studyErrorMessage } from '../lib/study/provider';

/**
 * Compact Home entry point for spaced review: shows the due count or an
 * "All caught up" state with the next due time.
 */
export function ReviewDueCard() {
  const [summary, setSummary] = useState<ReviewSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void getReviewSummary()
      .then((next) => {
        if (cancelled) return;
        setSummary(next);
        setLoading(false);
      })
      .catch((caught) => {
        if (cancelled) return;
        setError(studyErrorMessage(caught));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const dueCount = summary?.dueCount ?? 0;
  const hasCards = (summary?.totalCards ?? 0) > 0;
  const nextDue =
    summary?.nextDueAt != null
      ? formatReviewDueLabel(summary.nextDueAt, Date.now())
      : null;

  let statusLine = 'Complete a chapter check to add questions to your review queue.';
  if (loading) statusLine = 'Checking your review queue…';
  else if (error) statusLine = error;
  else if (dueCount > 0) {
    statusLine = `${dueCount} question${dueCount === 1 ? '' : 's'} ready to review`;
  } else if (hasCards && nextDue) {
    statusLine =
      summary?.nextDueAt != null && summary.nextDueAt <= Date.now()
        ? 'All caught up'
        : `All caught up · Next due ${nextDue}`;
  } else if (hasCards) {
    statusLine = 'All caught up';
  }

  return (
    <section className="review-due-card" aria-labelledby="review-due-title">
      <div className="review-due-copy">
        <p className="study-eyebrow">Spaced repetition</p>
        <h2 id="review-due-title" className="review-due-title">
          Review due
        </h2>
        <p
          className={`review-due-line${error ? ' review-due-error' : ''}`}
          role={error ? 'alert' : loading ? 'status' : undefined}
          aria-live={loading ? 'polite' : undefined}
        >
          {statusLine}
        </p>
      </div>
      <Link
        to="/review"
        className={`btn ${dueCount > 0 ? 'btn-primary' : 'btn-tonal'} btn-sm review-due-action`}
        aria-label={
          dueCount > 0
            ? `Review ${dueCount} due question${dueCount === 1 ? '' : 's'}`
            : 'Open review queue'
        }
      >
        <Icon name="repeat" size={16} />
        {dueCount > 0 ? `Review ${dueCount} due` : 'Open review'}
      </Link>
    </section>
  );
}
