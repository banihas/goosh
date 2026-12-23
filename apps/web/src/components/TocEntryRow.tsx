import type { StudyScope } from '../types';

export interface TocEntryRowProps {
  title: string;
  depth: number;
  active?: boolean;
  onNavigate: () => void;
  /** Resolved chapter title used in labels and tooltips. */
  studyTargetTitle?: string;
  onStudy?: (scope: StudyScope) => void;
  canStudyUpToHere?: boolean;
}

export function TocEntryRow({
  title,
  depth,
  active = false,
  onNavigate,
  studyTargetTitle,
  onStudy,
  canStudyUpToHere = false,
}: TocEntryRowProps) {
  const targetLabel = studyTargetTitle ?? title;
  return (
    <div className="toc-row">
      <button
        type="button"
        className={`toc-link ${active ? 'active' : ''}`}
        data-depth={Math.min(2, depth)}
        aria-current={active ? 'location' : undefined}
        onClick={onNavigate}
      >
        {title}
      </button>
      {onStudy ? (
        <div className="toc-study-actions">
          <button
            type="button"
            className="toc-study-btn"
            aria-label={`Study ${targetLabel}`}
            title={`Study “${targetLabel}”`}
            onClick={(event) => {
              event.stopPropagation();
              onStudy('chapter');
            }}
          >
            Study
          </button>
          {canStudyUpToHere ? (
            <button
              type="button"
              className="toc-study-btn"
              aria-label={`Study everything up to ${targetLabel}`}
              title={`Study everything up to “${targetLabel}”`}
              onClick={(event) => {
                event.stopPropagation();
                onStudy('upToChapter');
              }}
            >
              Up to here
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
