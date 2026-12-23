import type {
  StoredChapter,
  StudyScope,
  TocEntry,
} from '../types';
import { resolveTocStudyChapter } from '../lib/study/tocStudy';
import { TocEntryRow } from './TocEntryRow';

export interface ContentsTocProps {
  tocItems: TocEntry[];
  chapters: StoredChapter[];
  activeTocId: string | null;
  onNavigate: (entry: TocEntry) => void;
  onStudy: (chapter: StoredChapter, scope: StudyScope) => void;
}

export function ContentsToc({
  tocItems,
  chapters,
  activeTocId,
  onNavigate,
  onStudy,
}: ContentsTocProps) {
  return (
    <div className="context-toc">
      {tocItems.map((entry) => {
        const resolved = resolveTocStudyChapter(entry, chapters);
        return (
          <TocEntryRow
            key={entry.id}
            title={entry.title}
            depth={entry.depth}
            active={entry.id === activeTocId}
            onNavigate={() => onNavigate(entry)}
            studyTargetTitle={resolved?.chapter.title}
            canStudyUpToHere={resolved?.hasPriorChapters ?? false}
            onStudy={
              resolved
                ? (scope) => onStudy(resolved.chapter, scope)
                : undefined
            }
          />
        );
      })}
    </div>
  );
}
