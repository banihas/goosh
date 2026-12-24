export interface TocEntryRowProps {
  title: string;
  depth: number;
  active?: boolean;
  onNavigate: () => void;
}

export function TocEntryRow({
  title,
  depth,
  active = false,
  onNavigate,
}: TocEntryRowProps) {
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
    </div>
  );
}
