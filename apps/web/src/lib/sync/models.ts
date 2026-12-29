import type { DocumentFormat, LinkKind } from '../../types';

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

export class SyncInviteRequiredException extends SyncEntitlementException {
  constructor(message: string) {
    super(message);
    this.name = 'SyncInviteRequiredException';
  }
}

export interface RemoteBook {
  bookHash: string;
  title: string;
  author: string;
  format: DocumentFormat;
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

export type RemoteAnnotationKind =
  | 'highlight'
  | 'bookmark'
  | 'reading_position'
  | 'listening_position';

export interface RemoteSyncedDocument {
  documentHash: string;
  format: DocumentFormat;
  title: string;
  author: string;
  tags: string[];
  content: string | null;
  metadata: Record<string, unknown>;
  addedAt: number;
  lastOpenedAt: number | null;
  deletedAt: number | null;
  updatedAt?: number;
}

export interface RemoteSyncedLink {
  id: string;
  fromDocumentHash: string;
  fromChapterId?: string | null;
  fromParagraphId?: string | null;
  fromBlockId?: string | null;
  targetDocumentHash?: string | null;
  targetTitle: string;
  targetHeading?: string | null;
  targetBlockId?: string | null;
  anchor?: string | null;
  label?: string | null;
  kind: LinkKind;
  contextSnippet?: string | null;
  fromOffset?: number | null;
  targetChapterId?: string | null;
  targetParagraphId?: string | null;
  startOffset?: number | null;
  endOffset?: number | null;
  page?: number | null;
  createdAt: number;
  deletedAt: number | null;
  updatedAt?: number;
}

export interface RemoteSyncedAnnotation {
  id: string;
  documentHash: string;
  kind: RemoteAnnotationKind;
  chapterId?: string | null;
  paragraphId?: string | null;
  pageIndex?: number | null;
  startOffset?: number | null;
  endOffset?: number | null;
  color?: string | null;
  text?: string | null;
  note?: string | null;
  label?: string | null;
  percent?: number | null;
  finished?: boolean;
  charOffset?: number | null;
  anchor?: Record<string, unknown>;
  createdAt: number;
  deletedAt: number | null;
  updatedAt?: number;
}

export interface RemoteSyncedCollection {
  id: string;
  name: string;
  createdAt: number;
  deletedAt: number | null;
  updatedAt?: number;
}

export interface RemoteSyncedCollectionDocument {
  id: string;
  collectionId: string;
  documentHash: string;
  addedAt: number;
  deletedAt: number | null;
  updatedAt?: number;
}

export interface RemoteSyncedIndexMeta {
  workspaceId: string;
  indexVersion: number;
  chunkerVersion: number;
  embeddingModel: string;
  embeddingDim: number;
  extractionModel: string;
  communityModel: string;
  documentCount: number;
  chunkCount: number;
  entityCount: number;
  relationCount: number;
  communityCount: number;
  status: 'idle' | 'indexing' | 'ready' | 'error';
  error: string | null;
  builtAt: number | null;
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
  pushedSources: number;
  sourceWarnings: string[];
  conflicts: number;
  workspaceId: string | null;
  pushedDocuments: number;
  pushedLinks: number;
  pushedAnnotations: number;
  pushedCollections: number;
  pushedCollectionDocuments: number;
  pulledDocuments: number;
  pulledLinks: number;
  pulledAnnotations: number;
  pulledCollections: number;
  pulledCollectionDocuments: number;
  pulledDocumentIds: string[];
  remoteIndexMeta: RemoteSyncedIndexMeta | null;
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
    pushedSources: 0,
    sourceWarnings: [],
    conflicts: 0,
    workspaceId: null,
    pushedDocuments: 0,
    pushedLinks: 0,
    pushedAnnotations: 0,
    pushedCollections: 0,
    pushedCollectionDocuments: 0,
    pulledDocuments: 0,
    pulledLinks: 0,
    pulledAnnotations: 0,
    pulledCollections: 0,
    pulledCollectionDocuments: 0,
    pulledDocumentIds: [],
    remoteIndexMeta: null,
  };
}
