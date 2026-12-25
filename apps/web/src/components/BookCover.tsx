import { fnv1a32 } from '../lib/hash';

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      className={className ?? 'brand-mark'}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="4"
        y="3.5"
        width="24"
        height="25"
        rx="4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M10 12h11M10 17h7.5M10 22h9"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path d="M20.5 3.5h5v10.5l-2.5-2.1-2.5 2.1Z" fill="var(--accent)" />
    </svg>
  );
}

export function coverMonogram(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'G';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase();
}

export type CoverSize = 'sm' | 'md' | 'lg' | 'fill';

const SIZE_CLASS: Record<CoverSize, string> = {
  sm: 'cover-sm',
  md: 'cover-md',
  lg: 'cover-lg',
  fill: 'cover-fill',
};

export function BookCover({
  documentId,
  title,
  author,
  coverDataUrl,
  size = 'md',
  className,
}: {
  documentId: string;
  title: string;
  author: string;
  coverDataUrl?: string | null;
  size?: CoverSize;
  className?: string;
}) {
  const palette = fnv1a32(documentId) % 2 === 0 ? 'dawn' : 'main';
  return (
    <div className={`cover ${SIZE_CLASS[size]} ${className ?? ''}`}>
      {coverDataUrl ? (
        <img src={coverDataUrl} alt="" draggable={false} />
      ) : (
        <div
          className="bookplate"
          data-palette={palette}
          aria-hidden="true"
        >
          <span className="bookplate-ribbon" />
          <span className="bookplate-monogram">{coverMonogram(title)}</span>
          <span className="bookplate-rule" />
          <span className="bookplate-title">{title}</span>
          <span className="bookplate-author">{author}</span>
        </div>
      )}
    </div>
  );
}
