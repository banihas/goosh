import { Link } from 'react-router-dom';
import type { StudySourceAnchor } from '../types';
import { Icon } from './Icons';

export function StudySourceLink({
  documentId,
  anchor,
}: {
  documentId: string;
  anchor: StudySourceAnchor;
}) {
  const to = `/reader/${encodeURIComponent(documentId)}?chapter=${encodeURIComponent(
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
