export interface ReaderCommandHandlers {
  openContents: () => void;
  openSearch: () => void;
  openAppearance: () => void;
  openTextFilter: () => void;
  togglePlay: () => void;
  toggleClearDesk: () => void;
  openBookmarks: () => void;
  openNotes: () => void;
  openExport: () => void;
  nextPage: () => void;
  previousPage: () => void;
  toggleOriginalPage: () => void;
  addBookmark: () => void;
}

let currentHandlers: ReaderCommandHandlers | null = null;

export function setReaderCommandHandlers(handlers: ReaderCommandHandlers): void {
  currentHandlers = handlers;
}

export function clearReaderCommandHandlers(handlers: ReaderCommandHandlers): void {
  if (currentHandlers === handlers) currentHandlers = null;
}

export function getReaderCommandHandlers(): ReaderCommandHandlers | null {
  return currentHandlers;
}
