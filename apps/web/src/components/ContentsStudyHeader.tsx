import { useId, useState } from 'react';
import type { Figure, StoredChapter, TocEntry } from '../types';
import { isStudyableChapter } from '../lib/study/material';
import { StudySetupDialog } from './StudySetupDialog';
import { Icon } from './Icons';

export interface ContentsStudyHeaderProps {
  title?: string;
  countLabel: string;
  documentId: string;
  contentHash: string;
  chapters: StoredChapter[];
  figures: Figure[];
  tocItems?: TocEntry[];
  currentChapter: StoredChapter | null;
}

/**
 * Compact study entry point for a Contents panel. Study is scoped to the
 * current substantive chapter; the setup dialog lets the reader choose
 * "This chapter" or "Everything up to here".
 */
export function ContentsStudyHeader({
  title = 'Contents',
  countLabel,
  documentId,
  contentHash,
  chapters,
  figures,
  tocItems,
  currentChapter,
}: ContentsStudyHeaderProps) {
  const noteId = useId();
  const [setupOpen, setSetupOpen] = useState(false);
  const studyable = currentChapter ? isStudyableChapter(currentChapter) : false;

  return (
    <>
      <div className="context-section-head context-section-head-contents">
        <h3>{title}</h3>
        <div className="context-section-tools">
          <span className="section-count">{countLabel}</span>
          {currentChapter && studyable ? (
            <button
              type="button"
              className="btn btn-tonal btn-sm contents-study-btn"
              aria-label={`Study ${currentChapter.title}`}
              title={`Start a chapter check on “${currentChapter.title}”`}
              onClick={() => setSetupOpen(true)}
            >
              <Icon name="book-open" size={16} />
              Study
            </button>
          ) : currentChapter ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm contents-study-btn"
              disabled
              aria-label={`Study ${currentChapter.title}`}
              aria-describedby={noteId}
              title="Front matter is not studyable"
            >
              <Icon name="book-open" size={16} />
              Study
            </button>
          ) : null}
        </div>
      </div>
      {currentChapter && !studyable ? (
        <p id={noteId} className="context-study-note muted small">
          Front matter isn’t studyable. Open a chapter to start a check.
        </p>
      ) : null}
      {currentChapter && studyable && setupOpen ? (
        <StudySetupDialog
          open
          onClose={() => setSetupOpen(false)}
          documentId={documentId}
          contentHash={contentHash}
          chapters={chapters}
          figures={figures}
          toc={tocItems}
          chapter={currentChapter}
          initialScope="chapter"
        />
      ) : null}
    </>
  );
}
