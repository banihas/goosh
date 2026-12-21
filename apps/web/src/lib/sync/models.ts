export interface SyncUser {
  id: string;
  email: string;
}

export class SyncException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncException';
  }
}

export class SyncAccountMismatchException extends SyncException {
  constructor(message: string) {
    super(message);
    this.name = 'SyncAccountMismatchException';
  }
}

export class SyncAuthException extends SyncException {
  constructor(message: string) {
    super(message);
    this.name = 'SyncAuthException';
  }
}

export class SyncEntitlementException extends SyncException {
  constructor(message: string) {
    super(message);
    this.name = 'SyncEntitlementException';
  }
}

export interface RemoteBook {
  bookHash: string;
  title: string;
  author: string;
  pageCount: number;
  sourceFileName: string;
  addedAt: number;
  lastOpenedAt: number | null;
  deletedAt: number | null;
  updatedAt?: number;
}

export interface RemoteReadingPosition {
  bookHash: string;
  chapterId: string;
  paragraphId: string;
  charOffset: number;
  percent: number;
  finished: boolean;
  updatedAt?: number;
}

export interface RemoteHighlight {
  id: string;
  bookHash: string;
  chapterId: string;
  paragraphId: string;
  startOffset: number;
  endOffset: number;
  color: string;
  createdAt: number;
  deletedAt: number | null;
  updatedAt?: number;
}

export interface RemoteSettings {
  readerJson: string;
  ttsJson: string;
  updatedAt?: number;
}

export interface SyncResult {
  outcome: 'synced' | 'notSignedIn';
  lastSyncedAt: number | null;
  pushedBooks: number;
  pushedReadingPositions: number;
  pushedHighlights: number;
  pushedSettings: number;
  pulledBooks: number;
  pulledReadingPositions: number;
  pulledHighlights: number;
  downloadedCovers: number;
  conflicts: number;
}

export function emptySyncResult(
  outcome: 'synced' | 'notSignedIn',
  lastSyncedAt: number | null = null,
): SyncResult {
  return {
    outcome,
    lastSyncedAt,
    pushedBooks: 0,
    pushedReadingPositions: 0,
    pushedHighlights: 0,
    pushedSettings: 0,
    pulledBooks: 0,
    pulledReadingPositions: 0,
    pulledHighlights: 0,
    downloadedCovers: 0,
    conflicts: 0,
  };
}
