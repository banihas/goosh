import type { TocEntry } from '../types';
import { TocEntryRow } from './TocEntryRow';

export interface ContentsTocProps {
  tocItems: TocEntry[];
  activeTocId: string | null;
  onNavigate: (entry: TocEntry) => void;
}

export function ContentsToc({
  tocItems,
  activeTocId,
  onNavigate,
}: ContentsTocProps) {
  return (
    <div className="context-toc">
      {tocItems.map((entry) => (
        <TocEntryRow
          key={entry.id}
          title={entry.title}
          depth={entry.depth}
          active={entry.id === activeTocId}
          onNavigate={() => onNavigate(entry)}
        />
      ))}
    </div>
  );
}
