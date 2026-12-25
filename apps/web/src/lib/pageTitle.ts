import type { Document } from '../types';

const SUFFIX = 'Goosh';

const STATIC_TITLES: Array<[RegExp, string]> = [
  [/^\/$/, 'Home'],
  [/^\/library$/, 'Library'],
  [/^\/import\/clip$/, 'Import clip'],
  [/^\/import$/, 'Import & capture'],
  [/^\/search$/, 'Search'],
  [/^\/retrieve$/, 'Retrieve'],
  [/^\/publish$/, 'Publish'],
  [/^\/workspaces$/, 'Workspaces'],
  [/^\/workspaces\/[^/]+\/notes\/[^/]+$/, 'Shared note'],
  [/^\/workspaces\/[^/]+$/, 'Workspace'],
  [/^\/join\/[^/]+$/, 'Join workspace'],
  [/^\/rooms$/, 'Live rooms'],
  [/^\/room\/[^/]+$/, 'Live room'],
  [/^\/rooms\/[^/]+$/, 'Live room'],
  [/^\/study\/[^/]+$/, 'Study'],
  [/^\/review$/, 'Review'],
  [/^\/progress$/, 'Progress'],
  [/^\/ask$/, 'Ask'],
  [/^\/settings$/, 'Settings'],
];

/** Route-aware document title for browser tabs, history, and screen readers. */
export function pageTitleFor(pathname: string, documents: Document[] = []): string {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  const noteMatch = normalized.match(/^\/note\/([^/]+)$/);
  if (noteMatch) {
    const id = decodeURIComponent(noteMatch[1]);
    const title = documents.find((document) => document.id === id)?.title?.trim();
    return `${title || 'Note'} · ${SUFFIX}`;
  }
  const readerMatch = normalized.match(/^\/reader\/([^/]+)$/);
  if (readerMatch) {
    const id = decodeURIComponent(readerMatch[1]);
    const title = documents.find((document) => document.id === id)?.title?.trim();
    return `${title || 'Reader'} · ${SUFFIX}`;
  }
  for (const [pattern, title] of STATIC_TITLES) {
    if (pattern.test(normalized)) return `${title} · ${SUFFIX}`;
  }
  return SUFFIX;
}
