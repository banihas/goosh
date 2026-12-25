import type { ReactNode } from 'react';

export type IconName =
  | 'home'
  | 'search'
  | 'back'
  | 'forward'
  | 'close'
  | 'install'
  | 'settings'
  | 'panel-close'
  | 'panel-open'
  | 'panel-close-right'
  | 'panel-open-right'
  | 'plus'
  | 'library'
  | 'queue'
  | 'chevron-down'
  | 'play'
  | 'pause'
  | 'skip-back'
  | 'skip-forward'
  | 'book'
  | 'book-open'
  | 'headphones'
  | 'bookmark'
  | 'highlighter'
  | 'note'
  | 'trash'
  | 'edit'
  | 'more'
  | 'grid'
  | 'list'
  | 'sort'
  | 'filter'
  | 'upload'
  | 'check'
  | 'info'
  | 'menu'
  | 'clock'
  | 'arrow-left'
  | 'arrow-right'
  | 'ruler'
  | 'file-text'
  | 'image'
  | 'type'
  | 'columns'
  | 'rotate'
  | 'alert'
  | 'refresh'
  | 'repeat'
  | 'moon'
  | 'volume'
  | 'maximize'
  | 'stop'
  | 'chevron-right'
  | 'chevron-left'
  | 'grip'
  | 'collections'
  | 'arrow-up'
  | 'arrow-down'
  | 'sparkle'
  | 'user';

const ICONS: Record<IconName, ReactNode> = {
  sparkle: (
    <>
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" />
    </>
  ),
  home: (
    <>
      <path d="M3 11.2 12 3l9 8.2" />
      <path d="M5.5 9.8V20h13V9.8" />
      <path d="M9.8 20v-5.6h4.4V20" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.4-4.4" />
    </>
  ),
  back: <path d="M15 18 9 12l6-6" />,
  forward: <path d="m9 18 6-6-6-6" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  install: (
    <>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M4 20h16" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.7 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.7a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.7a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.3 9c.14.6.68 1.01 1.3 1.03H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15Z" />
    </>
  ),
  'panel-close': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16" />
      <path d="m16 9.5-2.5 2.5L16 14.5" />
    </>
  ),
  'panel-open': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16" />
      <path d="m13.5 9.5 2.5 2.5-2.5 2.5" />
    </>
  ),
  'panel-close-right': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M15 4v16" />
      <path d="m8 9.5 2.5 2.5L8 14.5" />
    </>
  ),
  'panel-open-right': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M15 4v16" />
      <path d="m16 9.5-2.5 2.5 2.5 2.5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  library: (
    <>
      <path d="M4 4h4v16H4z" />
      <path d="M10 4h4v16h-4z" />
      <path d="m16.2 5.4 3.3.9-3 14.2-3.3-.9z" />
    </>
  ),
  queue: (
    <>
      <path d="M4 6h16M4 12h10M4 18h8" />
      <path d="m15 15 5 3-5 3z" />
    </>
  ),
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  play: (
    <path
      d="M8 5.5v13a1 1 0 0 0 1.52.85l10.4-6.5a1 1 0 0 0 0-1.7L9.52 4.65A1 1 0 0 0 8 5.5Z"
      fill="currentColor"
      stroke="none"
    />
  ),
  pause: (
    <>
      <rect x="7" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none" />
      <rect x="13.4" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none" />
    </>
  ),
  'skip-back': (
    <>
      <path d="M19 5.8v12.4a.8.8 0 0 1-1.24.67L9 12.67a.8.8 0 0 1 0-1.34l8.76-6.2A.8.8 0 0 1 19 5.8Z" fill="currentColor" stroke="none" />
      <path d="M5 5v14" strokeWidth="2.2" />
    </>
  ),
  'skip-forward': (
    <>
      <path d="M5 5.8v12.4a.8.8 0 0 0 1.24.67L15 12.67a.8.8 0 0 0 0-1.34L6.24 5.13A.8.8 0 0 0 5 5.8Z" fill="currentColor" stroke="none" />
      <path d="M19 5v14" strokeWidth="2.2" />
    </>
  ),
  book: (
    <>
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" />
    </>
  ),
  'book-open': (
    <>
      <path d="M2 5h7a3 3 0 0 1 3 3v11a2 2 0 0 0-2-2H2Z" />
      <path d="M22 5h-7a3 3 0 0 0-3 3v11a2 2 0 0 1 2-2h8Z" />
    </>
  ),
  headphones: (
    <>
      <path d="M3 14v-2a9 9 0 0 1 18 0v2" />
      <path d="M3 14a2 2 0 0 1 2-2h1v6H5a2 2 0 0 1-2-2Z" />
      <path d="M21 14a2 2 0 0 0-2-2h-1v6h1a2 2 0 0 0 2-2Z" />
    </>
  ),
  bookmark: <path d="M6 3h12v18l-6-4-6 4Z" />,
  highlighter: (
    <>
      <path d="m9 11-6 6v4h4l6-6" />
      <path d="m9 11 4.5-4.5a2.1 2.1 0 0 1 3 0l1 1a2.1 2.1 0 0 1 0 3L13 15Z" />
      <path d="M14.5 5.5 18.5 9.5" />
    </>
  ),
  note: (
    <>
      <path d="M5 3h14a2 2 0 0 1 2 2v10l-5 6H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
      <path d="M8 8h8M8 12h5" />
    </>
  ),
  trash: (
    <>
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="m19 6-1 14H6L5 6" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4L20 8l-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none" />
    </>
  ),
  grid: (
    <>
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.4" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.4" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.4" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.4" />
    </>
  ),
  list: (
    <>
      <path d="M8 6h13M8 12h13M8 18h13" />
      <circle cx="3.6" cy="6" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="3.6" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="3.6" cy="18" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  sort: <path d="M3 6h18M6 12h12M10 18h4" />,
  filter: <path d="M4 5h16l-6.2 8v6l-3.6-2v-4Z" />,
  upload: (
    <>
      <path d="M12 16V4" />
      <path d="m7 9 5-5 5 5" />
      <path d="M4 20h16" />
    </>
  ),
  check: <path d="m5 12 5 5L20 7" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8h.01M11 12h1.2v5" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.2 2" />
    </>
  ),
  'arrow-left': <path d="M19 12H5m6 6-6-6 6-6" />,
  'arrow-right': <path d="M5 12h14m-6 6 6-6-6-6" />,
  ruler: (
    <>
      <path d="M3 8h18v8H3z" />
      <path d="M7 8v3M11 8v4M15 8v3M19 8v4" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m21 16-5-5-8 9" />
    </>
  ),
  'file-text': (
    <>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8M8 17h5" />
    </>
  ),
  type: (
    <>
      <path d="M4 7V4h16v3" />
      <path d="M9 20h6M12 4v16" />
    </>
  ),
  columns: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M12 4v16" />
    </>
  ),
  rotate: (
    <>
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3 2.5 20h19Z" />
      <path d="M12 9v5M12 17h.01" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4.3L4 8.5" />
      <path d="M4 4v4.5h4.5" />
      <path d="M4 13a8 8 0 0 0 14.3 4.3L20 15.5" />
      <path d="M20 20v-4.5h-4.5" />
    </>
  ),
  repeat: (
    <>
      <path d="m17 2 4 4-4 4" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <path d="m7 22-4-4 4-4" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </>
  ),
  moon: <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />,
  volume: (
    <>
      <path d="M11 5 6.5 9H3v6h3.5L11 19Z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9 9 0 0 1 0 13" />
    </>
  ),
  maximize: (
    <>
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M16 3h3a2 2 0 0 1 2 2v3" />
      <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </>
  ),
  stop: <rect x="6" y="6" width="12" height="12" rx="1.6" />,
  'chevron-right': <path d="m9 18 6-6-6-6" />,
  'chevron-left': <path d="m15 18-6-6 6-6" />,
  grip: (
    <>
      <circle cx="9" cy="6" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="15" cy="6" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="9" cy="18" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="15" cy="18" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  collections: (
    <>
      <rect x="3" y="5" width="11" height="14" rx="2" />
      <path d="M17 6.5v11" />
      <path d="M20.5 8v8" />
    </>
  ),
  'arrow-up': <path d="M12 19V5m-6 6 6-6 6 6" />,
  'arrow-down': <path d="M12 5v14m-6-6 6 6 6-6" />,
};

export function Icon({
  name,
  size = 20,
  className,
  title,
}: {
  name: IconName;
  size?: number;
  className?: string;
  title?: string;
}) {
  return (
    <svg
      className={`icon flip-rtl ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      {ICONS[name]}
    </svg>
  );
}
