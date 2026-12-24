import { useId, useState } from 'react';
import type { Figure, StoredChapter, StudyScope, TocEntry } from '../types';
import { isStudyableChapter } from '../lib/study/material';
import { StudySetupDialog } from './StudySetupDialog';

export interface StudyLauncherProps {
  documentId: string;
  contentHash: string;
  chapters: StoredChapter[];
  figures: Figure[];
  toc?: TocEntry[];
  chapter: StoredChapter;
}

export function StudyLauncher({
  documentId,
  contentHash,
  chapters,
  figures,
  toc,
  chapter,
}: StudyLauncherProps) {
  const titleId = useId();
  const [setupOpen, setSetupOpen] = useState(false);
  const [initialScope, setInitialScope] = useState<StudyScope>('chapter');
  const chapterIndex = chapters.findIndex((item) => item.id === chapter.id);
  const hasPriorChapters =
    chapterIndex > 0 &&
    chapters.slice(0, chapterIndex).some(isStudyableChapter);

  if (!isStudyableChapter(chapter)) return null;

  const openSetup = (nextScope: StudyScope) => {
    setInitialScope(
      nextScope === 'upToChapter' && !hasPriorChapters ? 'chapter' : nextScope,
    );
    setSetupOpen(true);
  };

  return (
    <>
      <section className="study-check-card" aria-labelledby={titleId}>
        <div className="study-check-copy">
          <p className="study-eyebrow">Chapter check</p>
          <h2 id={titleId}>Check yourself</h2>
          <p>
            Answer a few questions on what you just read. Questions are written
            by your configured Study LLM provider from this chapter.
          </p>
        </div>
        <div className="study-check-actions">
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => openSetup('chapter')}
          >
            This chapter
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!hasPriorChapters}
            aria-describedby={!hasPriorChapters ? `${titleId}-first` : undefined}
            onClick={() => openSetup('upToChapter')}
          >
            Everything up to here
          </button>
        </div>
        {!hasPriorChapters ? (
          <p id={`${titleId}-first`} className="study-check-note">
            This is the first studyable chapter, so there is no earlier material yet.
          </p>
        ) : null}
      </section>

      <StudySetupDialog
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        documentId={documentId}
        contentHash={contentHash}
        chapters={chapters}
        figures={figures}
        toc={toc}
        chapter={chapter}
        initialScope={initialScope}
      />
    </>
  );
}
