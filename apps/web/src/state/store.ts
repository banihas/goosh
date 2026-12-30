import { create } from 'zustand';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_LIBRARY_PREFS,
  DEFAULT_READER_SETTINGS,
  DEFAULT_TEXT_FILTER,
  type AppSettings,
  type Document,
  type DocumentDetails,
  type DocumentFormat,
  type Bookmark,
  type Collection,
  type CollectionDocument,
  type Highlight,
  type ImportErrorInfo,
  type ImportProgress,
  type ImportSummary,
  type LibraryPrefs,
  type NarrationStartTarget,
  type NarrationState,
  type NoteSourceRef,
  type ReaderSettings,
  type ReadingPosition,
  type ReadingQueueItem,
  type TextFilterSettings,
  type Toast,
  type TtsModel,
  type TtsProviderId,
  type TtsSettings,
  type TtsVoice,
} from '../types';
import {
  addDocumentToCollection,
  addToReadingQueue,
  deleteDocumentCascade,
  deleteBookmark,
  deleteCollection as storageDeleteCollection,
  deleteHighlight,
  getDocument,
  getChapters,
  getFigures,
  getPosition,
  getSetting,
  listBookmarks,
  listDocuments,
  listDocumentMetadata,
  listCollectionDocuments,
  listCollections,
  listHighlights,
  listReadingQueue,
  moveReadingQueueItem,
  putDocument,
  putDocumentDetails,
  putBookmark,
  putCollection,
  putHighlight,
  putPosition,
  removeAllLocalData,
  removeDocumentFromCollection,
  removeFromReadingQueue,
  replaceDocumentCollections,
  restoreDocumentSnapshot,
  setSetting,
  positionId,
  type DeletedDocumentSnapshot,
} from '../lib/storage';
import { newId } from '../lib/hash';
import { purgeAllSharedLocalData } from '../lib/collab/cache';
import {
  appendExcerptToNoteContent,
  countNoteWords,
  createNoteDocument,
  deriveNoteChapters,
  highlightExcerptMarkdown,
  highlightSourceRef,
  sourceRefKey,
} from '../lib/notes';
import {
  isTauriRuntime,
  storeImportedBytes,
  storeImportedPdf,
} from '../lib/platform';
import {
  clearSearchIndex,
  ensureSearchIndex,
  indexDocument,
  rebuildIndex,
  removeDocument as removeDocumentFromSearch,
} from '../lib/search/api';
import {
  clearKnowledge,
  ensureGraphReady,
  removeDocumentKnowledge,
  requestKnowledgeRebuild,
  requestKnowledgeReconcile,
  rewriteInboundWikilinks,
  updateDocumentKnowledge,
} from '../lib/knowledge';
import {
  clearRetrievalData,
  ensureRetrievalIndex,
  rebuildRetrievalIndex,
  removeDocumentRetrieval,
  updateRetrievalDocument,
} from '../lib/retrieval/api';
import { extractPdfDocument, ImportError, isAbortError } from '../lib/pdfExtract';
import { extractPdfWithOcr, disposeOcrWorker } from '../lib/ocrExtract';
import { ImportError as ImportPipelineError } from '../lib/importErrors';
import {
  detectImportKind,
  importMarkdownText,
  parseNonPdfFile,
} from '../lib/import';
import {
  attachExtractedToPlaceholder,
  remapExtractedToExisting,
} from '../lib/import/attach';
import { parsePastedHtml } from '../lib/import/htmlImport';
import { clipUrlToParsedDocument, validateClipUrl } from '../lib/import/urlClip';
import type {
  ImportEntryResult,
  ImportRunOptions,
  ParsedImport,
  PasteImportInput,
} from '../lib/import/types';
import { normalizeTextFilter } from '../lib/textFilter';
import { normalizeStudySettings } from '../lib/study/settings';
import { normalizeReaderTheme } from '../lib/theme';
import { buildNarrationUnits } from '../lib/core';
import { NarrationEngine, type NarrationLocation } from '../lib/tts/engine';
import {
  clearNarrationCache,
  narrationCacheTotalBytes,
  narrationCacheUsage,
  pruneNarrationCache,
  removeDocumentNarrationCache,
  synthesizeAndStore,
  lookupNarration,
} from '../lib/tts/audioCache';
import {
  getApiKey,
  hasApiKey,
  removeApiKey,
  clearAllApiKeys,
  saveApiKey,
} from '../lib/tts/credentials';
import { TtsError, loadModels, loadVoices } from '../lib/tts/providers';
import {
  effectivePitchFor,
  normalizeTtsSettings,
  normalizeTtsSettings as normalizeSpeechSettings,
  snapSpeed,
  ttsProviderLabel,
  validatePronunciation,
} from '../lib/tts/settings';
import { pronounceText } from '../lib/tts/pronunciation';
import { ttsCacheKey } from '../lib/tts/chunking';
import {
  loadSystemVoices,
  speechSupported,
} from '../lib/tts/systemSpeech';
import {
  estimateOfflineCharacters,
  narrationSegmentsForBook,
  offlineJobScopeLabel,
  type OfflineDownloadJob,
} from '../lib/tts/offlineDownloads';
import {
  decodeLibraryPrefs,
  encodeLibraryPrefs,
  validateCollectionName,
} from '../lib/library';
import {
  backupFileName,
  exportBackupJson,
  restoreBackup,
  type BackupFile,
  type BackupRestoreResult,
} from '../lib/backup';
import { getSupabaseConfig } from '../lib/sync/config';
import {
  inviteRequiredMessage,
  selfHostedEntitlement,
  syncPausedMessage,
  type EntitlementSummary,
} from '../lib/sync/entitlement';
import {
  SupabaseAuthGateway,
  SupabaseSyncGateway,
  type SyncAuthGateway,
  type SyncGateway,
  type SyncInvite,
} from '../lib/sync/gateway';
import { SyncEngine } from '../lib/sync/engine';
import { SyncAutoPoller } from '../lib/sync/autoSync';
import { hydrateMetadataOnlyDocument } from '../lib/sync/hydration';
import {
  SyncAccountMismatchException,
  SyncAuthException,
  SyncEntitlementException,
  SyncException,
  type RemoteSyncedIndexMeta,
  type SyncResult,
  type SyncUser,
} from '../lib/sync/models';
import {
  normalizeDisplayName,
  normalizeEmail,
  normalizeInviteEmail,
  validateDisplayName,
  validateEmail,
  validatePassword,
} from '../lib/sync/validation';
import { IndexedDbSyncRepository } from '../lib/sync/repository';
import { askAvailable } from '../lib/rag/citations';
import { buildBookChunks } from '../lib/rag/chunk';
import {
  createRagGateway,
  ragErrorMessage,
  RagException,
  type RagGateway,
} from '../lib/rag/gateway';
import type {
  RagAskAnswer,
  RagBookIndexState,
  RagSearchResult,
  RagUsage,
} from '../lib/rag/types';
import {
  cloudDocumentHash,
  cloudDocumentIdHashes,
  cloudKnowledgeAvailability,
  cloudKnowledgeErrorMessage,
  CloudKnowledgeException,
  buildCloudIngestRequest,
  createCloudKnowledgeGateway,
  type CloudAskResponse,
  type CloudDocumentState,
  type CloudIndexMeta,
  type CloudKnowledgeGateway,
  type CloudRetrieveMode,
  type CloudRetrieveResponse,
  type CloudUsage,
} from '../lib/cloudKnowledge';
import {
  hostedPublishingAvailability,
  syncHostedPublications,
} from '../lib/publish';

export interface ImportUiState {
  active: boolean;
  fileName: string;
  stage: string;
  current: number;
  total: number;
  error: ImportErrorInfo | null;
  isSample: boolean;
}

export interface RagUiState {
  documents: Record<string, RagBookIndexState>;
  usage: RagUsage | null;
  usageLoading: boolean;
  searchQuery: string;
  searching: boolean;
  results: RagSearchResult[];
  searchError: string | null;
  question: string;
  asking: boolean;
  answer: RagAskAnswer | null;
  askError: string | null;
}

export interface SyncUiState {
  configured: boolean;
  hostedCloud: boolean;
  askSelfHosted: boolean;
  loading: boolean;
  signedIn: boolean;
  email: string | null;
  boundEmail: string;
  codeSent: boolean;
  pendingEmail: string | null;
  sendingCode: boolean;
  verifying: boolean;
  syncing: boolean;
  lastSyncedAt: number | null;
  error: string | null;
  message: string | null;
  offline: boolean;
  pendingChanges: number;
  lastConflictCount: number;
  entitlement: EntitlementSummary | null;
  entitlementLoading: boolean;
  billingBusy: 'checkout' | 'portal' | 'delete' | null;
  billingError: string | null;
  workspaceId: string | null;
  knowledgeCounts: {
    documents: number;
    links: number;
    annotations: number;
    collections: number;
  };
  remoteIndexMeta: RemoteSyncedIndexMeta | null;
  authBusy: 'password' | 'resetRequest' | 'resetComplete' | null;
  accountBusy:
    | 'displayName'
    | 'emailChange'
    | 'emailConfirm'
    | 'passwordUpdate'
    | 'invites'
    | null;
  accountError: string | null;
  accountMessage: string | null;
  displayName: string;
  profileLoading: boolean;
  pendingEmailChange: string | null;
  passwordResetEmail: string | null;
  syncAdminLoading: boolean;
  syncAdminLoaded: boolean;
  syncAdminError: string | null;
  syncAdminAdmins: string[];
  syncAdminInvites: SyncInvite[];
}

export interface CloudKnowledgeUiState {
  workspaceId: string | null;
  statusLoading: boolean;
  statusError: string | null;
  documents: Record<string, CloudDocumentState>;
  index: CloudIndexMeta | null;
  usage: CloudUsage | null;
  busyDocumentId: string | null;
  mode: 'local' | 'cloud';
  searchMode: CloudRetrieveMode;
  query: string;
  retrieving: boolean;
  retrieveError: string | null;
  retrieveResult: CloudRetrieveResponse | null;
  question: string;
  asking: boolean;
  askError: string | null;
  answer: CloudAskResponse | null;
}

export interface SpeechUiState {
  loading: boolean;
  hasKey: boolean;
  models: TtsModel[];
  voices: TtsVoice[];
  systemVoices: TtsVoice[];
  testing: boolean;
  loadingVoices: boolean;
  error: string | null;
  message: string | null;
  cacheBytes: number;
  cacheByBook: Array<{
    documentId: string;
    bookTitle: string;
    clipCount: number;
    bytes: number;
  }>;
  systemSpeechAvailable: boolean;
}

export interface DocumentHydrationState {
  status: 'loading' | 'ready' | 'error';
  stage: string | null;
  error: ImportErrorInfo | null;
}

interface AppState {
  ready: boolean;
  documents: Document[];
  hydrations: Record<string, DocumentHydrationState>;
  details: DocumentDetails | null;
  detailsLoading: boolean;
  settings: AppSettings;
  libraryPrefs: LibraryPrefs;
  collections: Collection[];
  collectionDocuments: CollectionDocument[];
  queue: ReadingQueueItem[];
  narration: NarrationState;
  speech: SpeechUiState;
  syncUi: SyncUiState;
  ragUi: RagUiState;
  cloudUi: CloudKnowledgeUiState;
  offlineJob: OfflineDownloadJob | null;
  toasts: Toast[];
  importUi: ImportUiState;
  selectedDocumentId: string | null;
  zenMode: boolean;
  init: () => Promise<void>;
  applySettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  toggleSidebar: () => Promise<void>;
  setSidebarCollapsed: (collapsed: boolean) => Promise<void>;
  setZenMode: (enabled: boolean) => void;
  updateReaderSettings: (patch: Partial<ReaderSettings>) => Promise<void>;
  updateTextFilter: (patch: Partial<TextFilterSettings>) => Promise<void>;
  resetTextFilter: () => Promise<void>;
  updateNarrationSettings: (patch: Partial<TtsSettings>) => Promise<void>;
  setNarrationProvider: (providerId: TtsProviderId) => Promise<void>;
  saveSpeechKey: (key: string) => Promise<boolean>;
  removeSpeechKey: () => Promise<void>;
  testSpeechConnection: (typedKey?: string) => Promise<void>;
  selectSpeechModel: (modelId: string) => Promise<void>;
  selectSpeechVoice: (voiceId: string) => Promise<void>;
  selectSpeechSecondaryVoice: (voiceId: string) => Promise<void>;
  addPronunciation: (source: string, replacement: string) => Promise<string | null>;
  updatePronunciation: (
    id: string,
    source: string,
    replacement: string,
  ) => Promise<string | null>;
  deletePronunciation: (id: string) => Promise<void>;
  togglePronunciation: (id: string, enabled: boolean) => Promise<void>;
  refreshSpeechCache: (prune?: boolean) => Promise<void>;
  clearNarrationCacheAction: () => Promise<void>;
  removeDocumentNarrationCacheAction: (documentId: string) => Promise<void>;
  pruneNarrationCacheAction: () => Promise<void>;
  startOfflineDownload: (documentId: string, chapterId?: string | null) => Promise<void>;
  cancelOfflineDownload: () => void;
  retryOfflineDownload: () => Promise<void>;
  dismissOfflineDownload: () => void;
  refreshDocuments: () => Promise<Document[]>;
  refreshLibraryData: () => Promise<void>;
  setLibraryPrefs: (patch: Partial<LibraryPrefs>) => Promise<void>;
  createCollection: (name: string) => Promise<string | null>;
  renameCollection: (id: string, name: string) => Promise<string | null>;
  deleteCollection: (id: string) => Promise<void>;
  toggleCollectionBook: (collectionId: string, documentId: string) => Promise<void>;
  setBookCollections: (documentId: string, collectionIds: string[]) => Promise<void>;
  addQueueItem: (documentId: string) => Promise<void>;
  removeQueueItem: (documentId: string) => Promise<void>;
  moveQueueItem: (documentId: string, delta: number) => Promise<void>;
  setActiveDocument: (documentId: string) => Promise<void>;
  hydrateDocument: (documentId: string) => Promise<boolean>;
  loadDocumentDetails: (documentId: string) => Promise<DocumentDetails | null>;
  importFile: (file: File, options?: { sample?: boolean }) => Promise<string | null>;
  importFileEntry: (file: File, options?: ImportRunOptions) => Promise<ImportEntryResult>;
  importPdfEntry: (file: File, options?: { sample?: boolean }) => Promise<ImportEntryResult>;
  importPasted: (input: PasteImportInput) => Promise<ImportEntryResult>;
  clipUrl: (url: string) => Promise<ImportEntryResult>;
  importSample: () => Promise<string | null>;
  retryImport: () => Promise<string | null>;
  importFileWithOcr: () => Promise<string | null>;
  cancelImport: () => void;
  clearImportError: () => void;
  deleteDocument: (documentId: string) => Promise<void>;
  undoDelete: () => Promise<void>;
  updateDocumentMetadata: (
    documentId: string,
    patch: Partial<Pick<Document, 'title' | 'author' | 'description' | 'tags' | 'collection'>>,
  ) => Promise<void>;
  createNote: (input?: {
    title?: string;
    content?: string;
    tags?: string[];
    aliases?: string[];
    author?: string;
    description?: string;
    sourceUrl?: string;
    language?: string;
    sourceRefs?: NoteSourceRef[];
  }) => Promise<string>;
  saveNote: (
    documentId: string,
    patch: {
      content?: string;
      title?: string;
      tags?: string[];
      sourceRefs?: NoteSourceRef[];
    },
  ) => Promise<void>;
  sendHighlightToNote: (input: {
    documentId: string;
    highlight: Highlight;
    targetNoteId?: string | null;
  }) => Promise<string>;
  saveReadingPosition: (position: ReadingPosition) => Promise<void>;
  saveListeningPosition: (location: NarrationLocation) => Promise<void>;
  addBookmark: (input: {
    documentId: string;
    chapterId: string;
    paragraphId: string;
    label: string;
    chapterTitle: string;
  }) => Promise<void>;
  removeBookmark: (id: string) => Promise<void>;
  addHighlight: (input: {
    documentId: string;
    chapterId: string;
    paragraphId: string;
    start: number;
    end: number;
    text: string;
    color: Highlight['color'];
    note: string;
  }) => Promise<void>;
  updateHighlight: (highlight: Highlight) => Promise<void>;
  removeHighlight: (id: string) => Promise<void>;
  startListening: (
    documentId: string,
    chapterId?: string | null,
    target?: NarrationStartTarget,
  ) => Promise<void>;
  togglePlay: () => Promise<void>;
  pauseNarration: () => void;
  nextSentence: () => void;
  prevSentence: () => void;
  setRate: (rate: number) => Promise<void>;
  seekTo: (positionMs: number) => void;
  seekBy: (offsetMs: number) => void;
  setSleepTimer: (mode: NarrationState['sleepTimer']) => void;
  setRepeatMode: (mode: NarrationState['repeatMode']) => void;
  retryNarration: () => void;
  useDeviceVoice: () => Promise<void>;
  stopListening: () => void;
  exportBackup: () => Promise<{ json: string; fileName: string }>;
  applyBackup: (backup: BackupFile) => Promise<BackupRestoreResult>;
  removeAllData: () => Promise<void>;
  initSync: () => Promise<void>;
  handleSyncUser: (user: SyncUser | null) => Promise<void>;
  sendSyncCode: (email: string) => Promise<void>;
  resendSyncCode: () => Promise<void>;
  resetSyncSignIn: () => void;
  verifySyncCode: (code: string) => Promise<void>;
  signInWithSyncPassword: (email: string, password: string) => Promise<void>;
  requestSyncPasswordReset: (email: string) => Promise<void>;
  completeSyncPasswordReset: (
    email: string,
    code: string,
    newPassword: string,
  ) => Promise<void>;
  updateSyncPassword: (newPassword: string) => Promise<boolean>;
  changeSyncEmail: (newEmail: string) => Promise<boolean>;
  confirmSyncEmailChange: (code: string) => Promise<boolean>;
  cancelSyncEmailChange: () => void;
  refreshSyncProfile: () => Promise<void>;
  updateSyncDisplayName: (displayName: string) => Promise<boolean>;
  refreshSyncAdminInvites: () => Promise<void>;
  addSyncInvite: (email: string) => Promise<boolean>;
  revokeSyncInvite: (email: string) => Promise<boolean>;
  clearAccountMessages: () => void;
  signOutSync: () => Promise<void>;
  syncNow: () => Promise<void>;
  refreshEntitlement: (options?: { silent?: boolean }) => Promise<void>;
  createCheckout: (
    plan: 'sync' | 'ask',
    interval: 'month' | 'year',
  ) => Promise<void>;
  openBillingPortal: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  refreshRagUsage: () => Promise<void>;
  indexDocumentForAsk: (documentId: string) => Promise<void>;
  removeDocumentFromAsk: (
    documentId: string,
    options?: { silent?: boolean },
  ) => Promise<void>;
  setRagSearchQuery: (query: string) => void;
  searchLibraryRag: (rawQuery?: string) => Promise<void>;
  setRagQuestion: (question: string) => void;
  askLibraryRag: (rawQuestion?: string) => Promise<void>;
  refreshCloudKnowledgeStatus: () => Promise<void>;
  indexDocumentForCloud: (documentId: string) => Promise<void>;
  removeDocumentFromCloud: (documentId: string) => Promise<void>;
  setCloudRetrieveMode: (mode: 'local' | 'cloud') => void;
  setCloudSearchMode: (mode: CloudRetrieveMode) => void;
  setCloudQuery: (query: string) => void;
  retrieveCloud: (
    rawQuery?: string,
    filters?: { format?: string; tag?: string; collection?: string },
  ) => Promise<void>;
  clearCloudRetrieve: () => void;
  setCloudQuestion: (question: string) => void;
  askCloud: (
    rawQuestion?: string,
    filters?: { format?: string; tag?: string; collection?: string },
  ) => Promise<void>;
  clearCloudAnswer: () => void;
  refreshPendingChanges: () => Promise<void>;
  noteLocalMutation: () => void;
  toast: (
    message: string,
    options?: {
      actionLabel?: string;
      onAction?: () => void;
      tone?: Toast['tone'];
      durationMs?: number;
    },
  ) => void;
  dismissToast: (id: string) => void;
}

const UNCONFIGURED_NARRATION: NarrationState = {
  supported: false,
  configured: false,
  statusMessage: "Device voice isn't available in this browser.",
  documentId: null,
  bookTitle: null,
  chapterId: null,
  chapterTitle: null,
  paragraphId: null,
  unitIndex: 0,
  unitCount: 0,
  playing: false,
  started: false,
  rate: 1,
  activeText: '',
  activeChapterTitle: '',
  status: 'idle',
  providerId: null,
  modelId: null,
  modelName: null,
  voiceId: null,
  voiceName: null,
  voiceModelLabel: 'Narration',
  speakingVoiceLabel: null,
  segmentIndex: 0,
  segmentCount: 0,
  sentenceIndex: 0,
  sentenceCount: 0,
  sentenceText: '',
  activeRange: null,
  activeRanges: [],
  activeWordRange: null,
  durationMs: null,
  positionMs: 0,
  estimatedTotalMs: 0,
  estimatedElapsedMs: 0,
  sleepTimer: 'off',
  repeatMode: 'off',
  completed: false,
  error: null,
};

const EMPTY_IMPORT_UI: ImportUiState = {
  active: false,
  fileName: '',
  stage: '',
  current: 0,
  total: 0,
  error: null,
  isSample: false,
};

const EMPTY_SPEECH: SpeechUiState = {
  loading: true,
  hasKey: false,
  models: [],
  voices: [],
  systemVoices: [],
  testing: false,
  loadingVoices: false,
  error: null,
  message: null,
  cacheBytes: 0,
  cacheByBook: [],
  systemSpeechAvailable: false,
};

const INITIAL_SUPABASE_CONFIG = getSupabaseConfig();
const INITIAL_SYNC: SyncUiState = {
  configured: INITIAL_SUPABASE_CONFIG.configured,
  hostedCloud: INITIAL_SUPABASE_CONFIG.hostedCloud,
  askSelfHosted: INITIAL_SUPABASE_CONFIG.configured && INITIAL_SUPABASE_CONFIG.askSelfHosted,
  loading: INITIAL_SUPABASE_CONFIG.configured,
  signedIn: false,
  email: null,
  boundEmail: '',
  codeSent: false,
  pendingEmail: null,
  sendingCode: false,
  verifying: false,
  syncing: false,
  lastSyncedAt: null,
  error: null,
  message: null,
  offline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
  pendingChanges: 0,
  lastConflictCount: 0,
  entitlement:
    INITIAL_SUPABASE_CONFIG.configured && !INITIAL_SUPABASE_CONFIG.hostedCloud
      ? selfHostedEntitlement()
      : null,
  entitlementLoading: false,
  billingBusy: null,
  billingError: null,
  workspaceId: null,
  knowledgeCounts: { documents: 0, links: 0, annotations: 0, collections: 0 },
  remoteIndexMeta: null,
  authBusy: null,
  accountBusy: null,
  accountError: null,
  accountMessage: null,
  displayName: '',
  profileLoading: false,
  pendingEmailChange: null,
  passwordResetEmail: null,
  syncAdminLoading: false,
  syncAdminLoaded: false,
  syncAdminError: null,
  syncAdminAdmins: [],
  syncAdminInvites: [],
};

const INITIAL_RAG: RagUiState = {
  documents: {},
  usage: null,
  usageLoading: false,
  searchQuery: '',
  searching: false,
  results: [],
  searchError: null,
  question: '',
  asking: false,
  answer: null,
  askError: null,
};

const INITIAL_CLOUD: CloudKnowledgeUiState = {
  workspaceId: null,
  statusLoading: false,
  statusError: null,
  documents: {},
  index: null,
  usage: null,
  busyDocumentId: null,
  mode: 'local',
  searchMode: 'local',
  query: '',
  retrieving: false,
  retrieveError: null,
  retrieveResult: null,
  question: '',
  asking: false,
  askError: null,
  answer: null,
};

function isRagBookStatus(value: unknown): value is RagBookIndexState['status'] {
  return (
    value === 'queued' ||
    value === 'indexing' ||
    value === 'indexed' ||
    value === 'error'
  );
}

function decodeRagBooks(raw: unknown): Record<string, RagBookIndexState> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const documents: Record<string, RagBookIndexState> = {};
  for (const [documentId, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    if (!isRagBookStatus(record.status)) continue;
    const indexedAt =
      typeof record.indexedAt === 'number' || record.indexedAt === null
        ? record.indexedAt
        : undefined;
    const error =
      typeof record.error === 'string' || record.error === null
        ? record.error
        : undefined;
    documents[documentId] = {
      status: record.status,
      ...(typeof record.chunkCount === 'number' ? { chunkCount: record.chunkCount } : {}),
      ...(indexedAt !== undefined ? { indexedAt } : {}),
      ...(error !== undefined ? { error } : {}),
    };
  }
  return documents;
}

function canUseAsk(state: { syncUi: SyncUiState }): boolean {
  return askAvailable({
    configured: state.syncUi.configured,
    hostedCloud: state.syncUi.hostedCloud,
    askSelfHosted: state.syncUi.askSelfHosted,
    signedIn: state.syncUi.signedIn,
    entitlement: state.syncUi.entitlement,
  });
}

function cloudAvailabilityFor(ui: SyncUiState) {
  return cloudKnowledgeAvailability({
    configured: ui.configured,
    hostedCloud: ui.hostedCloud,
    askSelfHosted: ui.askSelfHosted,
    signedIn: ui.signedIn,
    entitlement: ui.entitlement,
  });
}

function cloudFiltersFor(
  state: {
    documents: Document[];
    collections: Collection[];
    collectionDocuments: CollectionDocument[];
  },
  filters?: { format?: string; tag?: string; collection?: string },
): { format?: string; tag?: string; documentHashes?: string[] } {
  const out: { format?: string; tag?: string; documentHashes?: string[] } = {};
  if (filters?.format) out.format = filters.format;
  if (filters?.tag) out.tag = filters.tag;
  if (filters?.collection) {
    out.documentHashes = cloudDocumentIdHashes(
      state.documents,
      state.collections,
      state.collectionDocuments,
      { collection: filters.collection },
    );
  }
  return out;
}

let cloudGateway: CloudKnowledgeGateway | null = null;
let cloudWorkspaceId: string | null = null;

function getCloudKnowledgeGateway(): CloudKnowledgeGateway {
  if (!cloudGateway) cloudGateway = createCloudKnowledgeGateway();
  return cloudGateway;
}

/** Test seam for the cloud Graph RAG gateway. */
export function setCloudKnowledgeGatewayForTests(
  gateway: CloudKnowledgeGateway | null,
): void {
  cloudGateway = gateway;
  cloudWorkspaceId = null;
}

/** Test seam for the sync gateway used by metadata-only hydration. */
export function setSyncGatewayForTests(gateway: SyncGateway | null): void {
  syncGateway = gateway;
  hydrationInFlight.clear();
}

export interface SyncRuntimeTestOverrides {
  auth?: SyncAuthGateway | null;
  gateway?: SyncGateway | null;
  repository?: IndexedDbSyncRepository | null;
  engine?: SyncEngine | null;
}

/** Test seam for the store sync orchestration (without Supabase setup). */
export function setSyncRuntimeForTests(
  overrides: SyncRuntimeTestOverrides,
): void {
  syncAuth = overrides.auth ?? null;
  syncGateway = overrides.gateway ?? null;
  syncRepository = overrides.repository ?? null;
  syncEngine = overrides.engine ?? null;
  hydrationInFlight.clear();
}

let ragGateway: RagGateway | null = null;

function getRagGateway(): RagGateway {
  if (!ragGateway) ragGateway = createRagGateway();
  return ragGateway;
}

async function persistRagBooks(
  documents: Record<string, RagBookIndexState>,
): Promise<void> {
  try {
    await setSetting('ragBooks', documents);
  } catch {
    // Local index status is a convenience; server state is authoritative.
  }
}

let initStarted = false;
let detailsLoadSeq = 0;
let currentAbort: AbortController | null = null;
let lastAttemptedFile: File | null = null;
let lastImportWasSample = false;
let engineInstance: NarrationEngine | null = null;
let lastDeletedSnapshot: DeletedDocumentSnapshot | null = null;

let syncAuth: SupabaseAuthGateway | SyncAuthGateway | null = null;
let syncGateway: SyncGateway | null = null;
let syncRepository: IndexedDbSyncRepository | null = null;
let syncEngine: SyncEngine | null = null;
const hydrationInFlight = new Map<string, Promise<boolean>>();
let syncAuthUnsubscribe: (() => void) | null = null;
let syncDebounce: ReturnType<typeof setTimeout> | null = null;
let syncPoller: SyncAutoPoller | null = null;
let verifyInProgress = false;
let refusedUserId: string | null = null;

let offlineToken = 0;
let offlineCancelled = false;
let offlineLastRequest: { documentId: string; chapterId?: string | null } | null = null;

const speechCatalogs: Record<
  'openrouter' | 'elevenlabs',
  { models: TtsModel[]; voices: TtsVoice[] }
> = {
  openrouter: { models: [], voices: [] },
  elevenlabs: { models: [], voices: [] },
};

function mergeSettings(stored: Partial<AppSettings> | undefined): AppSettings {
  const source = { ...(stored ?? {}) } as Record<string, unknown>;
  // The old separate chrome theme toggle was removed; chrome now follows the
  // selected Rosé Pine reading theme. Drop any legacy stored key.
  delete source.chromeTheme;
  const patch = source as Partial<AppSettings>;
  return {
    ...DEFAULT_APP_SETTINGS,
    ...patch,
    reader: {
      ...DEFAULT_READER_SETTINGS,
      ...(patch.reader ?? {}),
      theme: normalizeReaderTheme(patch.reader?.theme),
      showNarrationHighlight: patch.reader?.showNarrationHighlight !== false,
    },
    textFilter: normalizeTextFilter({
      ...DEFAULT_TEXT_FILTER,
      ...(patch.textFilter ?? {}),
    }),
    tts: normalizeSpeechSettings(patch.tts ?? DEFAULT_APP_SETTINGS.tts),
    study: normalizeStudySettings(patch.study),
    syncDirty: patch.syncDirty === true,
  };
}

export function computePercent(
  details: DocumentDetails,
  chapterId: string,
  paragraphId: string,
): number {
  const total = details.chapters.reduce((sum, c) => sum + c.paragraphs.length, 0);
  if (total <= 0) return 0;
  let seen = 0;
  for (const chapter of details.chapters) {
    for (const paragraph of chapter.paragraphs) {
      if (paragraph.id === paragraphId && chapter.id === chapterId) {
        return Math.round(((seen + 1) / total) * 100);
      }
      seen++;
    }
  }
  return 0;
}

function getEngine(): NarrationEngine {
  if (!engineInstance) {
    engineInstance = new NarrationEngine({
      onChange: (state) => {
        useAppStore.setState({ narration: state });
      },
      onLocation: (location) => {
        void useAppStore.getState().saveListeningPosition(location);
      },
    });
  }
  return engineInstance;
}

function loadEngineForBook(
  book: Document,
  details: DocumentDetails,
  settings: AppSettings,
  resume?:
    | ({
        chapterId?: string | null;
        paragraphId?: string | null;
      } & NarrationStartTarget)
    | null,
): void {
  const engine = getEngine();
  engine.setSettings(settings.tts);
  engine.load({
    documentId: book.id,
    bookTitle: book.title,
    chapters: details.chapters,
    textFilter: settings.textFilter,
    settings: settings.tts,
    resume: resume ?? null,
  });
}

async function refreshLibraryData(): Promise<void> {
  const [collections, collectionDocuments, queue] = await Promise.all([
    listCollections(),
    listCollectionDocuments(),
    listReadingQueue(),
  ]);
  useAppStore.setState({ collections, collectionDocuments, queue });
}

async function computePendingChanges(): Promise<number> {
  if (!syncRepository) return 0;
  const [dirtyBooks, dirtyPositions, dirtyHighlights, settingsDirty] =
    await Promise.all([
      syncRepository.getDirtyBooks(),
      syncRepository.getDirtyReadingPositions(),
      syncRepository.getDirtyHighlights(),
      syncRepository.isSettingsDirty(),
    ]);
  return (
    dirtyBooks.length +
    dirtyPositions.length +
    dirtyHighlights.length +
    (settingsDirty ? 1 : 0)
  );
}

function importFailureInfo(
  error: unknown,
  fallbackTitle: string,
  fallbackMessage: string,
): ImportErrorInfo {
  if (error instanceof ImportPipelineError) return error.info;
  const message = error instanceof Error ? error.message : '';
  if (/password|encrypted|drm/i.test(message)) {
    return {
      code: 'encrypted',
      title: 'Encrypted document',
      message:
        'This file is encrypted or password-protected and cannot be imported.',
      actions: ['choose'],
    };
  }
  if (/too large|exceed|limit/i.test(message)) {
    return {
      code: 'too-large',
      title: 'File is too large',
      message: message || fallbackMessage,
      actions: ['choose'],
    };
  }
  console.error('Import failed', error);
  return {
    code: 'failed',
    title: fallbackTitle,
    message: fallbackMessage,
    actions: ['choose', 'retry'],
  };
}

function summaryForParsed(parsed: ParsedImport): ImportSummary {
  const paragraphs = parsed.chapters.reduce(
    (sum, chapter) => sum + chapter.paragraphs.length,
    0,
  );
  return {
    ...parsed.summary,
    format: parsed.document.format,
    chapters: parsed.chapters.length,
    paragraphs,
    figures: parsed.figures.length,
  };
}

/**
 * Persists a parsed import atomically-ish: rows first, then desktop original
 * bytes (rolling back the document on failure), then immediate search index.
 * Throws so callers fail closed with a per-file error and no partial document.
 */
async function saveParsedImport(
  parsed: ParsedImport,
  originalBytes: ArrayBuffer | null,
): Promise<{ documentId: string; summary: ImportSummary }> {
  const state = useAppStore.getState();
  let document = parsed.document;
  let chapters = parsed.chapters;
  let figures = parsed.figures;
  let attachedExisting = false;
  if (document.contentHash) {
    const existing = state.documents.find(
      (item) =>
        item.contentHash === document.contentHash &&
        (item.deletedAt ?? null) === null,
    );
    if (existing) {
      const attachable =
        document.format !== 'markdown' && existing.hasLocalPdf === false;
      if (!attachable) {
        throw new ImportPipelineError({
          code: 'duplicate',
          title: `${existing.title} is already in your library`,
          message:
            'This file is already imported. Open it from your library, or choose a different file.',
          actions: ['open', 'choose'],
          existingDocumentId: existing.id,
        });
      }
      const attached = attachExtractedToPlaceholder(existing, {
        book: document,
        chapters,
        figures,
      });
      document = {
        ...attached.book,
        dirty: true,
        lastOpenedAt: Date.now(),
        updatedAt: Date.now(),
      };
      chapters = attached.chapters;
      figures = attached.figures;
      attachedExisting = true;
    }
  }
  if (!isTauriRuntime() && originalBytes && document.pdfBytes.byteLength === 0) {
    document.pdfBytes = originalBytes;
  }
  if (attachedExisting && isTauriRuntime() && originalBytes) {
    try {
      await storeImportedBytes(document.id, originalBytes, document.fileName);
    } catch (error) {
      console.warn('Could not store the imported source file', error);
      throw new ImportPipelineError({
        code: 'failed',
        title: "Couldn't save this file",
        message:
          'The extracted text could not be saved with its source file. Check disk space and try again.',
        actions: ['choose', 'retry'],
      });
    }
  }
  await putDocumentDetails(document, chapters, figures);
  if (!attachedExisting && isTauriRuntime() && originalBytes) {
    try {
      await storeImportedBytes(document.id, originalBytes, document.fileName);
    } catch (error) {
      console.warn('Could not store the imported source file', error);
      await deleteDocumentCascade(document.id).catch(() => null);
      await removeDocumentFromSearch(document.id).catch(() => undefined);
      throw new ImportPipelineError({
        code: 'failed',
        title: "Couldn't save this file",
        message:
          'The extracted text could not be saved with its source file. Check disk space and try again.',
        actions: ['choose', 'retry'],
      });
    }
  }
  await indexDocument(document.id).catch((error) => {
    console.warn('Could not index imported document', error);
  });
  await updateDocumentKnowledge(document.id);
  void updateRetrievalDocument(document.id);
  await state.refreshDocuments();
  return { documentId: document.id, summary: summaryForParsed(parsed) };
}

/**
 * Rewrites inbound wikilinks after a document title change and persists the
 * updated notes. Returns the updated source documents keyed by id.
 */
async function rewriteInboundLinksForRename(
  oldTitle: string,
  newTitle: string,
  documents: Document[],
): Promise<Map<string, Document>> {
  const updated = new Map<string, Document>();
  const previous = oldTitle.trim();
  const next = newTitle.trim();
  if (!previous || !next || previous === next) return updated;
  let candidates = documents.filter(
    (document) =>
      document.format === 'markdown' && (document.deletedAt ?? null) === null,
  );
  if (candidates.some((document) => document.content === undefined)) {
    // Store listings are metadata-only; wikilink rewrites need note bodies.
    const fullDocuments = await listDocuments();
    candidates = fullDocuments.filter(
      (document) =>
        document.format === 'markdown' && (document.deletedAt ?? null) === null,
    );
  }
  const rewrites = rewriteInboundWikilinks(candidates, previous, next);
  for (const rewrite of rewrites) {
    const existing = candidates.find((document) => document.id === rewrite.documentId);
    if (!existing) continue;
    const updatedDocument: Document = {
      ...existing,
      content: rewrite.content,
      wordCount: countNoteWords(rewrite.content),
      sizeBytes: rewrite.content.length,
      updatedAt: Date.now(),
      dirty: true,
    };
    await putDocumentDetails(
      updatedDocument,
      deriveNoteChapters(
        updatedDocument.id,
        rewrite.content,
        updatedDocument.title,
      ),
      [],
    );
    await indexDocument(updatedDocument.id);
    await updateDocumentKnowledge(updatedDocument.id);
    void updateRetrievalDocument(updatedDocument.id);
    updated.set(updatedDocument.id, updatedDocument);
  }
  return updated;
}

export const useAppStore = create<AppState>((set, get) => ({
  ready: false,
  documents: [],
  hydrations: {},
  details: null,
  detailsLoading: false,
  settings: DEFAULT_APP_SETTINGS,
  libraryPrefs: DEFAULT_LIBRARY_PREFS,
  collections: [],
  collectionDocuments: [],
  queue: [],
  narration: UNCONFIGURED_NARRATION,
  speech: EMPTY_SPEECH,
  syncUi: INITIAL_SYNC,
  ragUi: INITIAL_RAG,
  cloudUi: INITIAL_CLOUD,
  offlineJob: null,
  toasts: [],
  importUi: EMPTY_IMPORT_UI,
  selectedDocumentId: null,
  zenMode: false,

  async init() {
    if (initStarted) return;
    initStarted = true;
    try {
      const [
        storedSettings,
        rawPrefs,
        documents,
        collections,
        collectionDocuments,
        queue,
        storedRagBooks,
      ] = await Promise.all([
        getSetting<Partial<AppSettings> | undefined>('appSettings', undefined),
        getSetting<unknown>('libraryPrefs', undefined),
        listDocumentMetadata(),
        listCollections(),
        listCollectionDocuments(),
        listReadingQueue(),
        getSetting<unknown>('ragBooks', {}),
      ]);
      const settings = mergeSettings(storedSettings);
      const libraryPrefs = decodeLibraryPrefs(rawPrefs);
      const engine = getEngine();
      engine.setSettings(settings.tts);
      const [systemVoices, openRouterKey, elevenLabsKey] = await Promise.all([
        loadSystemVoices(),
        hasApiKey('openrouter'),
        hasApiKey('elevenlabs'),
      ]);
      engine.setCredentialStatus({
        system: speechSupported(),
        openrouter: openRouterKey,
        elevenlabs: elevenLabsKey,
      });
      engine.setCatalog('system', [], systemVoices);
      const provider = settings.tts.providerId;
      const cachedCatalog =
        provider === 'system'
          ? { models: [], voices: systemVoices }
          : speechCatalogs[provider];
      engine.setCatalog(provider, cachedCatalog.models, cachedCatalog.voices);
      set({
        ready: true,
        settings,
        libraryPrefs,
        documents,
        collections,
        collectionDocuments,
        queue,
        ragUi: { ...INITIAL_RAG, documents: decodeRagBooks(storedRagBooks) },
        narration: engine.state(),
        speech: {
          ...EMPTY_SPEECH,
          loading: false,
          hasKey:
            provider === 'system'
              ? false
              : provider === 'elevenlabs'
                ? elevenLabsKey
                : openRouterKey,
          models: cachedCatalog.models,
          voices: cachedCatalog.voices,
          systemVoices,
          systemSpeechAvailable: speechSupported(),
        },
      });
      if (!storedSettings) {
        await setSetting('appSettings', settings);
      }
      // Cache summary: prune orphaned clips, then summarize.
      try {
        await pruneNarrationCache();
        const [usage, totalBytes] = await Promise.all([
          narrationCacheUsage(),
          narrationCacheTotalBytes(),
        ]);
        set({
          speech: { ...get().speech, cacheBytes: totalBytes, cacheByBook: usage },
        });
      } catch {
        // Cache is best effort.
      }
      const activeId =
        settings.activeDocumentId && documents.some((b) => b.id === settings.activeDocumentId)
          ? settings.activeDocumentId
          : null;
      if (activeId) {
        const details = await get().loadDocumentDetails(activeId);
        const book = documents.find((b) => b.id === activeId);
        if (details && book && details.documentId === activeId) {
          loadEngineForBook(book, details, settings, {
            chapterId:
              details.listeningPosition?.chapterId ??
              details.readingPosition?.chapterId ??
              null,
            paragraphId:
              details.listeningPosition?.paragraphId ??
              details.readingPosition?.paragraphId ??
              null,
          });
        }
      } else if (documents.length > 0) {
        set({ selectedDocumentId: documents[0].id });
        await get().loadDocumentDetails(documents[0].id);
        const details = get().details;
        if (details) {
          loadEngineForBook(documents[0], details, settings, null);
        }
      }
      if (documents.length === 0 && !settings.sampleSeeded && !settings.sampleBypassed) {
        await get().importSample();
      }
      void ensureGraphReady();
      void ensureSearchIndex();
      void ensureRetrievalIndex();
      void get().initSync();
    } catch (error) {
      console.error('Failed to initialise Goosh', error);
      set({ ready: true });
    }
  },

  async applySettings(patch) {
    const current = get().settings;
    const touchesSync =
      'reader' in patch || 'textFilter' in patch || 'tts' in patch;
    const next: AppSettings = {
      ...current,
      ...patch,
      reader: patch.reader
        ? {
            ...current.reader,
            ...patch.reader,
            ...(patch.reader.theme !== undefined
              ? { theme: normalizeReaderTheme(patch.reader.theme) }
              : {}),
          }
        : current.reader,
      textFilter: patch.textFilter
        ? normalizeTextFilter({ ...current.textFilter, ...patch.textFilter })
        : current.textFilter,
      tts: patch.tts ? normalizeSpeechSettings(patch.tts) : current.tts,
      study: patch.study ? normalizeStudySettings(patch.study) : current.study,
      syncDirty:
        patch.syncDirty !== undefined
          ? patch.syncDirty
          : touchesSync
            ? true
            : current.syncDirty,
    };
    set({ settings: next });
    await setSetting('appSettings', next);
    if (touchesSync) get().noteLocalMutation();
    return next;
  },

  async toggleSidebar() {
    await get().applySettings({
      sidebarCollapsed: !get().settings.sidebarCollapsed,
    });
  },

  async setSidebarCollapsed(collapsed) {
    await get().applySettings({ sidebarCollapsed: collapsed });
  },

  setZenMode(enabled) {
    set({ zenMode: enabled });
  },

  async updateReaderSettings(patch) {
    await get().applySettings({
      reader: { ...get().settings.reader, ...patch },
    });
  },

  async updateTextFilter(patch) {
    const engine = getEngine();
    const previousLocation = engine.currentLocation();
    const textFilter = normalizeTextFilter({
      ...get().settings.textFilter,
      ...patch,
    });
    const settings = await get().applySettings({ textFilter });
    const documentId = get().settings.activeDocumentId;
    const book = documentId ? get().documents.find((b) => b.id === documentId) : null;
    const details = get().details;
    if (book && details && details.documentId === book.id) {
      loadEngineForBook(book, details, settings, {
        chapterId: previousLocation?.chapterId ?? details.readingPosition?.chapterId ?? null,
        paragraphId:
          previousLocation?.paragraphId ?? details.readingPosition?.paragraphId ?? null,
      });
    }
  },

  async resetTextFilter() {
    await get().updateTextFilter({ ...DEFAULT_TEXT_FILTER });
  },

  async updateNarrationSettings(patch) {
    const next = normalizeTtsSettings({ ...get().settings.tts, ...patch });
    const settings = await get().applySettings({ tts: next });
    getEngine().setSettings(next);
    const provider = settings.tts.providerId;
    if (provider !== 'system') {
      const keyPresent = await hasApiKey(provider);
      set({ speech: { ...get().speech, hasKey: keyPresent } });
    } else {
      const voices = await loadSystemVoices();
      getEngine().setCatalog('system', [], voices);
      set({ speech: { ...get().speech, hasKey: false, systemVoices: voices } });
    }
  },

  async setNarrationProvider(providerId) {
    const current = get().settings.tts;
    if (current.providerId === providerId) return;
    const next = normalizeTtsSettings({
      ...current,
      providerId,
      modelId: '',
      voiceId: '',
      secondaryVoiceId: '',
    });
    await get().applySettings({ tts: next });
    const engine = getEngine();
    engine.setSettings(next);
    if (providerId === 'system') {
      const voices = await loadSystemVoices();
      engine.setCatalog('system', [], voices);
      set({
        speech: {
          ...get().speech,
          hasKey: false,
          models: [],
          voices,
          systemVoices: voices,
          error: null,
          message: null,
          loadingVoices: false,
          systemSpeechAvailable: speechSupported(),
        },
      });
    } else {
      const catalog = speechCatalogs[providerId];
      engine.setCatalog(providerId, catalog.models, catalog.voices);
      const keyPresent = await hasApiKey(providerId);
      set({
        speech: {
          ...get().speech,
          hasKey: keyPresent,
          models: catalog.models,
          voices: catalog.voices,
          error: null,
          message: null,
          loadingVoices: false,
        },
      });
    }
  },

  async saveSpeechKey(key) {
    const provider = get().settings.tts.providerId;
    if (provider === 'system') return false;
    const trimmed = key.trim();
    if (!trimmed) {
      set({ speech: { ...get().speech, error: 'Enter an API key to save.', message: null } });
      return false;
    }
    const ok = await saveApiKey(provider, trimmed);
    if (!ok) {
      set({
        speech: {
          ...get().speech,
          error: 'Could not save the API key in secure storage.',
          message: null,
        },
      });
      return false;
    }
    getEngine().setCredentialStatus({
      system: speechSupported(),
      openrouter: await hasApiKey('openrouter'),
      elevenlabs: await hasApiKey('elevenlabs'),
    });
    set({
      speech: {
        ...get().speech,
        hasKey: true,
        error: null,
        message: `API key saved on this device for ${ttsProviderLabel(provider)}.`,
      },
    });
    return true;
  },

  async removeSpeechKey() {
    const provider = get().settings.tts.providerId;
    if (provider === 'system') return;
    await removeApiKey(provider);
    getEngine().setCredentialStatus({
      system: speechSupported(),
      openrouter: await hasApiKey('openrouter'),
      elevenlabs: await hasApiKey('elevenlabs'),
    });
    set({
      speech: {
        ...get().speech,
        hasKey: false,
        error: null,
        message: 'API key removed from this device.',
      },
    });
  },

  async testSpeechConnection(typedKey) {
    const state = get();
    const speech = state.speech;
    const settings = state.settings.tts;
    const provider = settings.providerId;
    if (provider === 'system') return;
    if (speech.testing || speech.loading) return;
    const resolvedKey =
      typedKey?.trim() || (await getApiKey(provider))?.trim() || '';
    if (!resolvedKey) {
      set({ speech: { ...speech, error: 'Enter an API key first.', message: null } });
      return;
    }
    set({
      speech: { ...speech, testing: true, error: null, message: 'Testing connection…' },
    });
    const label = ttsProviderLabel(provider);
    try {
      const models = await loadModels(provider, resolvedKey);
      speechCatalogs[provider].models = models;
      let next = get().settings.tts;
      let voices: TtsVoice[] = [];
      if (models.length > 0) {
        const selected = models.find((model) => model.id === next.modelId) ?? models[0];
        if (selected.id !== next.modelId) {
          next = normalizeTtsSettings({
            ...next,
            modelId: selected.id,
            voiceId: '',
            secondaryVoiceId: '',
          });
        }
        voices = await loadVoices(provider, resolvedKey, selected);
        if (voices.length > 0) {
          if (!voices.some((voice) => voice.id === next.voiceId)) {
            next = normalizeTtsSettings({ ...next, voiceId: voices[0].id });
          }
          if (
            next.secondaryVoiceId &&
            (next.secondaryVoiceId === next.voiceId ||
              !voices.some((voice) => voice.id === next.secondaryVoiceId))
          ) {
            next = normalizeTtsSettings({ ...next, secondaryVoiceId: '' });
          }
        }
      }
      speechCatalogs[provider].voices = voices;
      getEngine().setCatalog(provider, models, voices);
      getEngine().setSettings(next);
      if (next !== get().settings.tts) {
        await get().applySettings({ tts: next });
      }
      const storedKey = await hasApiKey(provider);
      set({
        speech: {
          ...get().speech,
          testing: false,
          loadingVoices: false,
          hasKey: storedKey,
          models,
          voices,
          error: null,
          message:
            models.length === 0
              ? 'Connected, but no speech models with MP3 support were returned.'
              : `Connected to ${label}. ${models.length} model${models.length === 1 ? '' : 's'} available.`,
        },
      });
    } catch (error) {
      set({
        speech: {
          ...get().speech,
          testing: false,
          error:
            error instanceof TtsError
              ? error.message
              : `Could not connect to ${label}. Check your connection and API key.`,
          message: null,
        },
      });
    }
  },

  async selectSpeechModel(modelId) {
    const provider = get().settings.tts.providerId;
    if (provider === 'system') return;
    const model = get().speech.models.find((item) => item.id === modelId);
    if (!model) return;
    const next = normalizeTtsSettings({
      ...get().settings.tts,
      modelId,
      voiceId: '',
      secondaryVoiceId: '',
    });
    await get().applySettings({ tts: next });
    getEngine().setSettings(next);
    set({
      speech: {
        ...get().speech,
        voices: [],
        loadingVoices: true,
        error: null,
        message: null,
      },
    });
    const providerId = provider;
    try {
      const key = (await getApiKey(providerId))?.trim() ?? '';
      if (providerId === 'elevenlabs' && !key) {
        set({
          speech: {
            ...get().speech,
            loadingVoices: false,
            voices: [],
            error: 'Enter an API key and test the connection to load voices.',
          },
        });
        return;
      }
      const voices = await loadVoices(providerId, key, model);
      speechCatalogs[providerId].voices = voices;
      let latest = get().settings.tts;
      if (voices.length > 0 && !voices.some((voice) => voice.id === latest.voiceId)) {
        latest = normalizeTtsSettings({ ...latest, voiceId: voices[0].id });
        await get().applySettings({ tts: latest });
        getEngine().setSettings(latest);
      }
      getEngine().setCatalog(providerId, get().speech.models, voices);
      set({
        speech: {
          ...get().speech,
          loadingVoices: false,
          voices,
          error: null,
        },
      });
    } catch (error) {
      set({
        speech: {
          ...get().speech,
          loadingVoices: false,
          voices: [],
          error:
            error instanceof TtsError
              ? error.message
              : `Could not load voices for ${ttsProviderLabel(providerId)}.`,
        },
      });
    }
  },

  async selectSpeechVoice(voiceId) {
    const current = get().settings.tts;
    const next = normalizeTtsSettings({
      ...current,
      voiceId,
      secondaryVoiceId:
        current.secondaryVoiceId === voiceId ? '' : current.secondaryVoiceId,
    });
    await get().applySettings({ tts: next });
    getEngine().setSettings(next);
    set({ speech: { ...get().speech, error: null, message: null } });
  },

  async selectSpeechSecondaryVoice(voiceId) {
    const current = get().settings.tts;
    const next = normalizeTtsSettings({
      ...current,
      secondaryVoiceId: voiceId === current.voiceId ? '' : voiceId,
    });
    await get().applySettings({ tts: next });
    getEngine().setSettings(next);
  },

  async addPronunciation(source, replacement) {
    const current = get().settings.tts.pronunciations;
    const result = validatePronunciation(current, source, replacement);
    if (result.error) return result.error;
    const entry = {
      id: `pron-${Date.now()}-${current.length}`,
      source: result.trimmedSource,
      replacement: result.trimmedReplacement,
      enabled: true,
    };
    await get().updateNarrationSettings({
      pronunciations: [...current, entry],
    });
    return null;
  },

  async updatePronunciation(id, source, replacement) {
    const current = get().settings.tts.pronunciations;
    const result = validatePronunciation(current, source, replacement, id);
    if (result.error) return result.error;
    await get().updateNarrationSettings({
      pronunciations: current.map((entry) =>
        entry.id === id
          ? {
              ...entry,
              source: result.trimmedSource,
              replacement: result.trimmedReplacement,
            }
          : entry,
      ),
    });
    return null;
  },

  async deletePronunciation(id) {
    await get().updateNarrationSettings({
      pronunciations: get().settings.tts.pronunciations.filter(
        (entry) => entry.id !== id,
      ),
    });
  },

  async togglePronunciation(id, enabled) {
    await get().updateNarrationSettings({
      pronunciations: get().settings.tts.pronunciations.map((entry) =>
        entry.id === id ? { ...entry, enabled } : entry,
      ),
    });
  },

  async refreshSpeechCache(prune = false) {
    try {
      if (prune) await pruneNarrationCache();
      const [usage, total] = await Promise.all([
        narrationCacheUsage(),
        narrationCacheTotalBytes(),
      ]);
      set({
        speech: { ...get().speech, cacheBytes: total, cacheByBook: usage },
      });
    } catch {
      // Keep previous summary.
    }
  },

  async clearNarrationCacheAction() {
    try {
      await clearNarrationCache();
      await get().refreshSpeechCache();
      get().toast('Narration cache cleared.', { tone: 'success' });
    } catch {
      get().toast('Could not clear the narration cache.', { tone: 'error' });
    }
  },

  async removeDocumentNarrationCacheAction(documentId) {
    try {
      await removeDocumentNarrationCache(documentId);
      await get().refreshSpeechCache(true);
      get().toast('Removed downloaded narration audio for this book.', {
        tone: 'success',
      });
    } catch {
      get().toast('Could not remove downloaded narration audio for this book.', {
        tone: 'error',
      });
    }
  },

  async pruneNarrationCacheAction() {
    try {
      const removed = await pruneNarrationCache();
      await get().refreshSpeechCache();
      get().toast(
        removed === 0
          ? 'Narration cache is already tidy.'
          : `Cleaned up ${removed} orphaned narration ${removed === 1 ? 'item' : 'items'}.`,
        { tone: 'success' },
      );
    } catch {
      get().toast('Could not clean up the narration cache.', { tone: 'error' });
    }
  },

  async startOfflineDownload(documentId, chapterId = null) {
    if (get().offlineJob?.status === 'running') return;
    const state = get();
    const settings = state.settings.tts;
    const provider = settings.providerId;
    const label = ttsProviderLabel(provider);
    const book = state.documents.find((item) => item.id === documentId);
    if (!book) return;
    const chapters = await getChapters(documentId);
    const segments = narrationSegmentsForBook(
      documentId,
      chapters,
      state.settings.textFilter,
      chapterId,
    );
    const totalCharacters = estimateOfflineCharacters(
      segments,
      settings.pronunciations,
    );
    const model =
      state.speech.models.find((item) => item.id === settings.modelId) ??
      (settings.modelId.trim()
        ? {
            id: settings.modelId,
            name: settings.modelId,
            supportedVoices: [],
            supportedFormats: ['mp3'],
          }
        : null);
    const baseJob: OfflineDownloadJob = {
      documentId,
      bookTitle: book.title,
      scopeLabel: offlineJobScopeLabel(chapters, chapterId),
      providerId: provider,
      providerLabel: label,
      status: 'running',
      totalClips: segments.length,
      totalCharacters,
      processedClips: 0,
      synthesizedClips: 0,
      cachedClips: 0,
      errorMessage: null,
    };
    const failJob = (message: string) => {
      set({ offlineJob: { ...baseJob, status: 'failed', errorMessage: message } });
    };
    if (provider === 'system') {
      failJob('Device and Chrome voices already work offline; offline downloads are for cloud voices.');
      return;
    }
    if (segments.length === 0) {
      failJob('No narratable text was found for this selection.');
      return;
    }
    if (!model || !model.id.trim()) {
      failJob('Choose a cloud model and voice in Speech settings before downloading audio.');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      failJob('Connect to the internet to download cloud audio for offline listening.');
      return;
    }
    const apiKey = (await getApiKey(provider))?.trim() ?? '';
    if (!apiKey) {
      failJob(`Add your ${label} API key in Settings → Speech before downloading audio.`);
      return;
    }
    offlineLastRequest = { documentId, chapterId };
    offlineCancelled = false;
    const token = ++offlineToken;
    set({ offlineJob: { ...baseJob, totalClips: segments.length, totalCharacters } });

    // Voice cast plan matches narration playback.
    const paragraphOrder = new Map<string, number>();
    const chapterOrder = new Map<string, number>();
    for (const segment of segments) {
      if (!paragraphOrder.has(segment.paragraphId)) {
        paragraphOrder.set(segment.paragraphId, paragraphOrder.size);
      }
      if (!chapterOrder.has(segment.chapterId)) {
        chapterOrder.set(segment.chapterId, chapterOrder.size);
      }
    }
    const voices = state.speech.voices;
    const primaryVoice: TtsVoice | null = settings.voiceId
      ? voices.find((voice) => voice.id === settings.voiceId) ?? {
          id: settings.voiceId,
          name: settings.voiceId,
        }
      : voices[0] ?? null;
    const secondaryId = settings.secondaryVoiceId.trim();
    const secondaryVoice: TtsVoice | null =
      settings.voiceCastMode !== 'off' &&
      secondaryId &&
      secondaryId !== (primaryVoice?.id ?? '')
        ? voices.find((voice) => voice.id === secondaryId) ?? {
            id: secondaryId,
            name: secondaryId,
          }
        : null;
    const voiceFor = (segment: (typeof segments)[number]): TtsVoice | null => {
      if (!secondaryVoice || settings.voiceCastMode === 'off') return primaryVoice;
      const order =
        settings.voiceCastMode === 'paragraph'
          ? paragraphOrder.get(segment.paragraphId)
          : chapterOrder.get(segment.chapterId);
      return order !== undefined && order % 2 === 1 ? secondaryVoice : primaryVoice;
    };
    const enabledPronunciations = settings.pronunciations.filter(
      (entry) => entry.enabled,
    );
    const pitch = effectivePitchFor(provider, settings.pitch);
    let processed = 0;
    let synthesized = 0;
    let cached = 0;
    try {
      for (const segment of segments) {
        if (offlineCancelled || token !== offlineToken) return;
        const spoken = pronounceText(segment.text, enabledPronunciations).text;
        const voice = voiceFor(segment);
        const cacheKey = await ttsCacheKey({
          providerId: provider,
          modelId: model.id,
          voiceId: voice?.id ?? '',
          speed: settings.speed,
          pitch,
          text: spoken,
        });
        const hit = await lookupNarration(cacheKey);
        if (hit) {
          cached++;
        } else {
          await synthesizeAndStore({
            documentId,
            providerId: provider,
            apiKey,
            model,
            voice,
            segment,
            cacheKey,
            spokenText: spoken,
            speed: settings.speed,
            pitch,
          });
          synthesized++;
        }
        if (offlineCancelled || token !== offlineToken) return;
        processed++;
        set({
          offlineJob: {
            ...baseJob,
            status: 'running',
            totalClips: segments.length,
            totalCharacters,
            processedClips: processed,
            synthesizedClips: synthesized,
            cachedClips: cached,
          },
        });
      }
      set({
        offlineJob: {
          ...baseJob,
          status: 'completed',
          totalClips: segments.length,
          totalCharacters,
          processedClips: processed,
          synthesizedClips: synthesized,
          cachedClips: cached,
        },
      });
      await get().refreshSpeechCache();
    } catch (error) {
      if (offlineCancelled || token !== offlineToken) return;
      set({
        offlineJob: {
          ...baseJob,
          status: 'failed',
          totalClips: segments.length,
          totalCharacters,
          processedClips: processed,
          synthesizedClips: synthesized,
          cachedClips: cached,
          errorMessage:
            error instanceof TtsError
              ? error.message
              : 'Download failed. Check your connection and try again.',
        },
      });
    }
  },

  cancelOfflineDownload() {
    const job = get().offlineJob;
    if (!job || job.status !== 'running') return;
    offlineCancelled = true;
    offlineToken++;
    set({
      offlineJob: {
        ...job,
        status: 'cancelled',
      },
    });
  },

  async retryOfflineDownload() {
    const request = offlineLastRequest;
    if (!request) return;
    await get().startOfflineDownload(request.documentId, request.chapterId ?? null);
  },

  dismissOfflineDownload() {
    if (get().offlineJob?.status === 'running') return;
    offlineLastRequest = null;
    set({ offlineJob: null });
  },

  async refreshDocuments() {
    const documents = await listDocumentMetadata();
    set({ documents });
    return documents;
  },

  async refreshLibraryData() {
    await refreshLibraryData();
  },

  async setLibraryPrefs(patch) {
    const next = { ...get().libraryPrefs, ...patch };
    set({ libraryPrefs: next });
    await setSetting('libraryPrefs', encodeLibraryPrefs(next));
  },

  async createCollection(name) {
    const check = validateCollectionName(get().collections, name);
    if (check.error) return check.error;
    const now = Date.now();
    const collection: Collection = {
      id: newId('col'),
      name: check.name,
      createdAt: now,
      updatedAt: now,
    };
    await putCollection(collection);
    await refreshLibraryData();
    get().toast(`Created ${collection.name}.`, { tone: 'success' });
    return null;
  },

  async renameCollection(id, name) {
    const existing = get().collections.find((item) => item.id === id);
    if (!existing) return 'Could not rename the collection.';
    const check = validateCollectionName(get().collections, name, id);
    if (check.error) return check.error;
    const memberIds = get()
      .collectionDocuments.filter((item) => item.collectionId === id)
      .map((item) => item.documentId);
    await putCollection({
      ...existing,
      name: check.name,
      updatedAt: Date.now(),
    });
    await refreshLibraryData();
    await Promise.all(memberIds.map((documentId) => indexDocument(documentId)));
    get().toast('Renamed collection.', { tone: 'success' });
    return null;
  },

  async deleteCollection(id) {
    const memberIds = get()
      .collectionDocuments.filter((item) => item.collectionId === id)
      .map((item) => item.documentId);
    await storageDeleteCollection(id);
    if (get().libraryPrefs.collectionId === id) {
      await get().setLibraryPrefs({ collectionId: null });
    }
    await refreshLibraryData();
    await Promise.all(memberIds.map((documentId) => indexDocument(documentId)));
    get().toast('Collection deleted.', { tone: 'success' });
  },

  async toggleCollectionBook(collectionId, documentId) {
    const exists = get().collectionDocuments.some(
      (item) => item.collectionId === collectionId && item.documentId === documentId,
    );
    if (exists) await removeDocumentFromCollection(collectionId, documentId);
    else await addDocumentToCollection(collectionId, documentId);
    await refreshLibraryData();
    await indexDocument(documentId);
  },

  async setBookCollections(documentId, collectionIds) {
    await replaceDocumentCollections(documentId, collectionIds);
    await refreshLibraryData();
    await indexDocument(documentId);
  },

  async addQueueItem(documentId) {
    await addToReadingQueue(documentId);
    await refreshLibraryData();
  },

  async removeQueueItem(documentId) {
    await removeFromReadingQueue(documentId);
    await refreshLibraryData();
  },

  async moveQueueItem(documentId, delta) {
    await moveReadingQueueItem(documentId, delta);
    await refreshLibraryData();
  },

  async loadDocumentDetails(documentId) {
    const seq = ++detailsLoadSeq;
    set({ detailsLoading: true });
    try {
      const [chapters, figures, readingPosition, listeningPosition, bookmarks, highlights] =
        await Promise.all([
          getChapters(documentId),
          getFigures(documentId),
          getPosition(documentId, 'reading'),
          getPosition(documentId, 'listening'),
          listBookmarks(documentId),
          listHighlights(documentId),
        ]);
      const details: DocumentDetails = {
        documentId,
        chapters,
        figures,
        readingPosition,
        listeningPosition,
        bookmarks,
        highlights,
      };
      // A newer request (for example switching documents while init is still
      // loading) wins; stale loads must never overwrite the active document.
      if (seq === detailsLoadSeq) {
        set({ details, selectedDocumentId: documentId, detailsLoading: false });
      }
      return details;
    } catch (error) {
      console.error('Failed to load book details', error);
      if (seq === detailsLoadSeq) set({ detailsLoading: false });
      return null;
    }
  },

  async setActiveDocument(documentId) {
    const book = get().documents.find((b) => b.id === documentId);
    if (!book) return;
    const sameBook = get().settings.activeDocumentId === documentId;
    await get().applySettings({ activeDocumentId: documentId });
    const details = await get().loadDocumentDetails(documentId);
    if (!details || details.documentId !== documentId) return;
    const engine = getEngine();
    if (!sameBook || engine.state().documentId !== documentId || engine.state().sentenceCount === 0) {
      loadEngineForBook(book, details, get().settings, {
        chapterId:
          details.listeningPosition?.chapterId ??
          details.readingPosition?.chapterId ??
          null,
        paragraphId:
          details.listeningPosition?.paragraphId ??
          details.readingPosition?.paragraphId ??
          null,
      });
    }
  },

  async hydrateDocument(documentId) {
    const existing = get().documents.find((book) => book.id === documentId);
    if (!existing) return false;
    if (existing.format === 'markdown' || existing.hasLocalPdf !== false) return true;
    const inFlight = hydrationInFlight.get(documentId);
    if (inFlight) return inFlight;
    const gateway = syncGateway;
    const run = (async () => {
      const setHydration = (patch: DocumentHydrationState) => {
        set((state) => ({
          hydrations: { ...state.hydrations, [documentId]: patch },
        }));
      };
      if (!gateway) {
        setHydration({
          status: 'error',
          stage: null,
          error: {
            code: 'source-download-failed',
            title: 'Goosh Sync isn’t available on this device',
            message:
              'This book isn’t stored on this device and cloud sync isn’t configured. Import the original file to read it here.',
            actions: ['choose'],
          },
        });
        return false;
      }
      setHydration({
        status: 'loading',
        stage: 'Downloading source file from Goosh Sync…',
        error: null,
      });
      const result = await hydrateMetadataOnlyDocument(documentId, {
        downloadSource: (bookHash) => gateway.downloadSource(bookHash),
        markSourceUploaded: async (bookHash) => {
          await syncRepository?.markSourceUploaded(bookHash);
        },
        onProgress: (progress) => {
          const current = get().hydrations[documentId];
          if (!current || current.status !== 'loading') return;
          setHydration({ ...current, stage: progress.stage || current.stage });
        },
      });
      if (result.status === 'error') {
        setHydration({ status: 'error', stage: null, error: result.error });
        return false;
      }
      await get().setActiveDocument(documentId);
      await get().refreshDocuments();
      setHydration({ status: 'ready', stage: null, error: null });
      await indexDocument(documentId).catch(() => undefined);
      await updateDocumentKnowledge(documentId).catch(() => undefined);
      void updateRetrievalDocument(documentId);
      return true;
    })().finally(() => {
      hydrationInFlight.delete(documentId);
    });
    hydrationInFlight.set(documentId, run);
    return run;
  },

  async importFile(file, options = {}) {
    const result = await get().importFileEntry(file, options);
    return result.documentId;
  },

  async importPdfEntry(file, options = {}) {
    const isSample = Boolean(options.sample);
    lastAttemptedFile = file;
    lastImportWasSample = isSample;
    currentAbort?.abort();
    const controller = new AbortController();
    currentAbort = controller;
    set({
      importUi: {
        active: true,
        fileName: file.name,
        stage: 'Reading file',
        current: 0,
        total: 1,
        error: null,
        isSample,
      },
    });
    const onProgress = (progress: ImportProgress) => {
      if (currentAbort !== controller) return;
      set({
        importUi: {
          ...get().importUi,
          active: true,
          stage: progress.stage,
          current: progress.current,
          total: progress.total,
        },
      });
    };
    try {
      const extractedRaw = await extractPdfDocument(file, {
        sample: isSample,
        signal: controller.signal,
        onProgress,
      });
      const extracted = {
        ...extractedRaw,
        book: { ...extractedRaw.book, dirty: true },
      };
      const existing = get().documents.find(
        (b) => b.contentHash === extracted.book.contentHash,
      );
      if (existing && existing.hasLocalPdf !== false) {
        const info: ImportErrorInfo = {
          code: 'duplicate',
          title: `${existing.title} is already in your library`,
          message:
            'This PDF is already imported. Open it from your library, or choose a different file.',
          actions: ['open', 'choose'],
          existingDocumentId: existing.id,
        };
        set({ importUi: { ...EMPTY_IMPORT_UI, error: info } });
        return {
          documentId: null,
          format: 'pdf',
          cancelled: false,
          error: info,
          summary: null,
        };
      }
      if (existing && existing.hasLocalPdf === false) {
        const remapped = remapExtractedToExisting(extracted, existing);
        const attachedBook: Document = {
          ...remapped.book,
          id: existing.id,
          title: existing.title,
          author: existing.author,
          description: existing.description || remapped.book.description,
          tags: existing.tags,
          collection: existing.collection,
          createdAt: existing.createdAt,
          lastOpenedAt: Date.now(),
          listenedAt: existing.listenedAt,
          progressPercent: existing.progressPercent,
          progressChapterTitle: existing.progressChapterTitle,
          finished: existing.finished,
          hasLocalPdf: true,
          sizeBytes: remapped.book.sizeBytes,
          dirty: true,
          deletedAt: null,
        };
        await putDocumentDetails(attachedBook, remapped.chapters, remapped.figures);
      } else {
        await putDocumentDetails(extracted.book, extracted.chapters, extracted.figures);
      }
      if (isSample) {
        await get().applySettings({ sampleSeeded: true });
      }
      const importedBookId = existing ? existing.id : extracted.book.id;
      try {
        await storeImportedPdf(importedBookId, file);
      } catch (error) {
        // The extracted text is already saved; PDF byte storage is best effort.
        console.warn('Could not store the imported PDF file', error);
      }
      await get().refreshDocuments();
      void indexDocument(importedBookId);
      await updateDocumentKnowledge(importedBookId);
      void updateRetrievalDocument(importedBookId);
      await get().setActiveDocument(importedBookId);
      set({ importUi: EMPTY_IMPORT_UI });
      get().noteLocalMutation();
      get().toast(
        `Imported “${existing ? existing.title : extracted.book.title}”`,
        { tone: 'success' },
      );
      return {
        documentId: importedBookId,
        format: 'pdf',
        cancelled: false,
        error: null,
        summary: {
          format: 'pdf',
          chapters: extracted.chapters.length,
          paragraphs: extracted.chapters.reduce(
            (sum, chapter) => sum + chapter.paragraphs.length,
            0,
          ),
          figures: extracted.figures.length,
          words: 0,
        },
      };
    } catch (error) {
      if (isAbortError(error)) {
        set({ importUi: EMPTY_IMPORT_UI });
        return {
          documentId: null,
          format: 'pdf',
          cancelled: true,
          error: null,
          summary: null,
        };
      }
      let info: ImportErrorInfo;
      if (error instanceof ImportError) {
        info = error.info;
      } else {
        console.error('Import failed', error);
        info = {
          code: 'failed',
          title: "Couldn't read this PDF",
          message:
            'Something went wrong while importing this file. Try again or choose another PDF.',
          actions: ['choose', 'retry'],
        };
      }
      if (isSample) {
        await get().applySettings({ sampleSeeded: true });
      }
      set({ importUi: { ...EMPTY_IMPORT_UI, fileName: file.name, error: info } });
      return {
        documentId: null,
        format: 'pdf',
        cancelled: false,
        error: info,
        summary: null,
      };
    } finally {
      if (currentAbort === controller) currentAbort = null;
    }
  },

  async importFileEntry(file, options = {}) {
    let kind: DocumentFormat;
    try {
      kind = await detectImportKind(file);
    } catch (error) {
      const info = importFailureInfo(
        error,
        "Couldn't read this file",
        'The file type could not be determined. Choose another file.',
      );
      return {
        documentId: null,
        format: null,
        cancelled: false,
        error: info,
        summary: null,
      };
    }
    if (kind === 'pdf') {
      return get().importPdfEntry(file, { sample: options.sample });
    }
    lastAttemptedFile = file;
    lastImportWasSample = false;
    currentAbort?.abort();
    const controller = new AbortController();
    currentAbort = controller;
    set({
      importUi: {
        active: true,
        fileName: file.name,
        stage: 'Reading file',
        current: 0,
        total: 1,
        error: null,
        isSample: false,
      },
    });
    const onProgress = (progress: ImportProgress) => {
      if (currentAbort !== controller) return;
      set({
        importUi: {
          ...get().importUi,
          active: true,
          stage: progress.stage,
          current: progress.current,
          total: progress.total,
        },
      });
    };
    try {
      const parsed = await parseNonPdfFile(kind, file, {
        signal: controller.signal,
        onProgress,
        now: Date.now(),
        recognizeImage: options.recognizeImage,
      });
      if (controller.signal.aborted) {
        set({ importUi: EMPTY_IMPORT_UI });
        return {
          documentId: null,
          format: kind,
          cancelled: true,
          error: null,
          summary: null,
        };
      }
      const { documentId, summary } = await saveParsedImport(
        parsed,
        parsed.originalBytes,
      );
      set({ importUi: EMPTY_IMPORT_UI });
      if (parsed.document.format !== 'markdown') {
        await get().setActiveDocument(documentId);
      }
      get().noteLocalMutation();
      const ocrNote =
        summary.ocr === 'empty'
          ? ' — no text recognized; image kept'
          : summary.ocr === 'text'
            ? ' with OCR text'
            : '';
      get().toast(`Imported “${parsed.document.title}”${ocrNote}`, {
        tone: 'success',
      });
      return {
        documentId,
        format: parsed.document.format,
        cancelled: false,
        error: null,
        summary,
      };
    } catch (error) {
      if (isAbortError(error)) {
        set({ importUi: EMPTY_IMPORT_UI });
        return {
          documentId: null,
          format: kind,
          cancelled: true,
          error: null,
          summary: null,
        };
      }
      const info = importFailureInfo(
        error,
        "Couldn't import this file",
        'The file could not be read. Check that it is a supported format and try again.',
      );
      set({ importUi: { ...EMPTY_IMPORT_UI, fileName: file.name, error: info } });
      return {
        documentId: null,
        format: kind,
        cancelled: false,
        error: info,
        summary: null,
      };
    } finally {
      if (currentAbort === controller) currentAbort = null;
    }
  },

  async importPasted(input) {
    const text = input.text ?? '';
    const html = (input.html ?? '').trim();
    const trimmedText = text.trim();
    const looksHtml =
      html.length > 0 ||
      /^\s*<(!doctype html|html|body|article|main|section|div|p|h[1-6]|table|ul|ol|blockquote|pre|figure)\b/i.test(
        text,
      );
    if (!trimmedText && !html) {
      const info: ImportErrorInfo = {
        code: 'empty',
        title: 'Nothing to capture',
        message: 'Paste some Markdown or HTML, or choose a file to import.',
        actions: ['choose'],
      };
      return {
        documentId: null,
        format: null,
        cancelled: false,
        error: info,
        summary: null,
      };
    }
    try {
      let parsed: ParsedImport;
      if (looksHtml) {
        const sourceHtml = html || text;
        const result = await parsePastedHtml(sourceHtml, {
          title: input.title?.trim() || undefined,
          now: Date.now(),
        });
        if (result.chapters.every((chapter) => chapter.paragraphs.length === 0)) {
          throw new ImportPipelineError({
            code: 'empty',
            title: 'No article text found',
            message: 'The pasted HTML had no readable article text. Try pasting the visible text instead.',
            actions: ['choose'],
          });
        }
        parsed = {
          document: result.document,
          chapters: result.chapters,
          figures: result.figures,
          originalBytes: result.originalBytes,
          summary: {
            format: 'html',
            chapters: result.chapters.length,
            paragraphs: result.chapters.reduce(
              (sum, chapter) => sum + chapter.paragraphs.length,
              0,
            ),
            figures: result.figures.length,
            words: result.wordCount,
          },
        };
      } else {
        parsed = await importMarkdownText(text, {
          title: input.title?.trim() || undefined,
          fileName: 'pasted-note.md',
          now: Date.now(),
        });
      }
      const { documentId, summary } = await saveParsedImport(
        parsed,
        parsed.originalBytes,
      );
      if (parsed.document.format !== 'markdown') {
        await get().setActiveDocument(documentId);
      }
      get().noteLocalMutation();
      get().toast(
        parsed.document.format === 'markdown'
          ? `Created note “${parsed.document.title}”`
          : `Saved “${parsed.document.title}” from pasted HTML`,
        { tone: 'success' },
      );
      return {
        documentId,
        format: parsed.document.format,
        cancelled: false,
        error: null,
        summary,
      };
    } catch (error) {
      const info = importFailureInfo(
        error,
        "Couldn't capture pasted content",
        'Try pasting again or paste plain text instead.',
      );
      return {
        documentId: null,
        format: looksHtml ? 'html' : 'markdown',
        cancelled: false,
        error: info,
        summary: null,
      };
    }
  },

  async clipUrl(url) {
    try {
      validateClipUrl(url);
    } catch (error) {
      const info =
        error instanceof ImportPipelineError
          ? error.info
          : importFailureInfo(error, 'Enter a valid URL', 'Use an http:// or https:// page address.');
      return {
        documentId: null,
        format: null,
        cancelled: false,
        error: info,
        summary: null,
      };
    }
    currentAbort?.abort();
    const controller = new AbortController();
    currentAbort = controller;
    set({
      importUi: {
        active: true,
        fileName: url.trim(),
        stage: 'Fetching page',
        current: 0,
        total: 1,
        error: null,
        isSample: false,
      },
    });
    try {
      const clipped = await clipUrlToParsedDocument(url, {
        signal: controller.signal,
        now: Date.now(),
      });
      if (controller.signal.aborted) {
        set({ importUi: EMPTY_IMPORT_UI });
        return {
          documentId: null,
          format: clipped.document.format,
          cancelled: true,
          error: null,
          summary: null,
        };
      }
      set({
        importUi: {
          ...get().importUi,
          stage: 'Saving clipped page',
          current: 1,
          total: 1,
        },
      });
      const parsed: ParsedImport = {
        document: clipped.document,
        chapters: clipped.chapters,
        figures: clipped.figures,
        originalBytes: clipped.originalBytes,
        summary: clipped.summary,
      };
      const { documentId, summary } = await saveParsedImport(
        parsed,
        parsed.originalBytes,
      );
      set({ importUi: EMPTY_IMPORT_UI });
      await get().setActiveDocument(documentId);
      get().noteLocalMutation();
      get().toast(`Clipped “${parsed.document.title}”`, { tone: 'success' });
      return {
        documentId,
        format: parsed.document.format,
        cancelled: false,
        error: null,
        summary: { ...summary, sourceUrl: clipped.summary.sourceUrl },
      };
    } catch (error) {
      if (isAbortError(error)) {
        set({ importUi: EMPTY_IMPORT_UI });
        return {
          documentId: null,
          format: null,
          cancelled: true,
          error: null,
          summary: null,
        };
      }
      const info =
        error instanceof ImportPipelineError
          ? error.info
          : importFailureInfo(
              error,
              "Couldn't fetch this page",
              'Check the address and your connection, or paste the page content instead.',
            );
      set({ importUi: { ...EMPTY_IMPORT_UI, fileName: url.trim(), error: info } });
      return {
        documentId: null,
        format: null,
        cancelled: false,
        error: info,
        summary: null,
      };
    } finally {
      if (currentAbort === controller) currentAbort = null;
    }
  },

  async importSample() {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}sample.pdf`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const file = new File([blob], 'sample.pdf', { type: 'application/pdf' });
      return await get().importFile(file, { sample: true });
    } catch (error) {
      console.error('Sample PDF unavailable', error);
      set({ importUi: EMPTY_IMPORT_UI });
      get().toast('The sample PDF could not be loaded. Try importing your own PDF.', {
        tone: 'error',
      });
      return null;
    }
  },

  async retryImport() {
    if (lastAttemptedFile) {
      return get().importFile(lastAttemptedFile, { sample: lastImportWasSample });
    }
    return get().importSample();
  },

  async importFileWithOcr() {
    const file = lastAttemptedFile;
    if (!file) {
      get().toast('Choose a scanned PDF first.', { tone: 'error' });
      return null;
    }
    const isSample = lastImportWasSample;
    currentAbort?.abort();
    const controller = new AbortController();
    currentAbort = controller;
    set({
      importUi: {
        active: true,
        fileName: file.name,
        stage: 'Running on-device OCR',
        current: 0,
        total: 1,
        error: null,
        isSample,
      },
    });
    try {
      const extracted = await extractPdfWithOcr(file, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (currentAbort !== controller) return;
          set({
            importUi: {
              ...get().importUi,
              active: true,
              stage: progress.stage,
              current: progress.current,
              total: progress.total,
            },
          });
        },
      });
      if (controller.signal.aborted) {
        set({ importUi: EMPTY_IMPORT_UI });
        return null;
      }
      // OCR builds a book with a local PDF copy; keep the bytes so the reader
      // can open original pages later.
      extracted.book.pdfBytes = await file.arrayBuffer();
      extracted.book.sizeBytes = file.size;
      const existing = get().documents.find(
        (b) => b.contentHash === extracted.book.contentHash,
      );
      if (existing && existing.hasLocalPdf !== false) {
        set({
          importUi: {
            ...EMPTY_IMPORT_UI,
            error: {
              code: 'duplicate',
              title: `${existing.title} is already in your library`,
              message:
                'This PDF is already imported. Open it from your library, or choose a different file.',
              actions: ['open', 'choose'],
              existingDocumentId: existing.id,
            },
          },
        });
        return null;
      }
      const targetBook = existing
        ? {
            ...extracted.book,
            id: existing.id,
            title: existing.title,
            author: existing.author,
            tags: existing.tags,
            collection: existing.collection,
            dirty: true,
          }
        : { ...extracted.book, dirty: true };
      const remapped = existing
        ? remapExtractedToExisting(
            { ...extracted, book: targetBook },
            existing,
          )
        : { ...extracted, book: targetBook };
      await putDocumentDetails(remapped.book, remapped.chapters, remapped.figures);
      if (isSample) await get().applySettings({ sampleSeeded: true });
      try {
        await storeImportedPdf(remapped.book.id, file);
      } catch (error) {
        console.warn('Could not store the OCR-imported PDF file', error);
      }
      await get().refreshDocuments();
      void indexDocument(remapped.book.id);
      await updateDocumentKnowledge(remapped.book.id);
      void updateRetrievalDocument(remapped.book.id);
      await get().setActiveDocument(remapped.book.id);
      set({ importUi: EMPTY_IMPORT_UI });
      get().noteLocalMutation();
      get().toast(`Imported “${remapped.book.title}” with on-device OCR`, {
        tone: 'success',
      });
      return remapped.book.id;
    } catch (error) {
      if (isAbortError(error)) {
        await disposeOcrWorker();
        set({ importUi: EMPTY_IMPORT_UI });
        return null;
      }
      let info: ImportErrorInfo;
      if (error instanceof ImportError) {
        info = error.info;
      } else {
        console.error('OCR import failed', error);
        info = {
          code: 'ocr-failed',
          title: "OCR couldn't read this PDF",
          message: "On-device OCR couldn't read this PDF. Try a clearer scan, retry, or choose another file.",
          actions: ['choose', 'retry'],
        };
      }
      set({ importUi: { ...EMPTY_IMPORT_UI, fileName: file.name, error: info } });
      return null;
    } finally {
      if (currentAbort === controller) currentAbort = null;
    }
  },

  cancelImport() {
    const ui = get().importUi;
    if (!ui.active) return;
    currentAbort?.abort();
    currentAbort = null;
    set({ importUi: EMPTY_IMPORT_UI });
    void disposeOcrWorker();
    if (ui.isSample) {
      if (!get().settings.sampleSeeded) {
        void get().applySettings({ sampleBypassed: true, sampleSeeded: true });
      }
      get().toast('Sample import cancelled. You can try it anytime from Import.');
    } else {
      get().toast('Import cancelled.');
    }
  },

  clearImportError() {
    set({ importUi: { ...get().importUi, error: null } });
  },

  async deleteDocument(documentId) {
    const snapshot = await deleteDocumentCascade(documentId);
    if (!snapshot) return;
    await removeDocumentFromSearch(documentId);
    await removeDocumentKnowledge(documentId);
    void removeDocumentRetrieval(documentId);
    if (get().ragUi.documents[documentId]) {
      void get().removeDocumentFromAsk(documentId, { silent: true });
    }
    // When linked to an account, keep a tombstone so the next sync deletes
    // remote rows and covers (delete-everywhere).
    if (syncRepository) {
      const syncState = await syncRepository.getSyncState();
      if (syncState.userId) {
        await putDocument({
          ...snapshot.document,
          deletedAt: Date.now(),
          dirty: true,
          pdfBytes: new ArrayBuffer(0),
          coverDataUrl: null,
          hasLocalPdf: false,
        });
      }
    }
    const documents = await get().refreshDocuments();
    const settings = get().settings;
    let activeDocumentId = settings.activeDocumentId;
    if (activeDocumentId === documentId) {
      activeDocumentId = documents[0]?.id ?? null;
      await get().applySettings({ activeDocumentId });
    }
    if (activeDocumentId) {
      await get().loadDocumentDetails(activeDocumentId);
      const book = documents.find((b) => b.id === activeDocumentId);
      if (book) {
        const details = get().details;
        if (details) {
          loadEngineForBook(book, details, settings, {
            chapterId: details.listeningPosition?.chapterId ?? null,
            paragraphId: details.listeningPosition?.paragraphId ?? null,
          });
        }
      }
    } else {
      getEngine().stop();
      set({ details: null, selectedDocumentId: null });
    }
    lastDeletedSnapshot = snapshot;
    get().noteLocalMutation();
    get().toast(`Deleted “${snapshot.document.title}”`, {
      actionLabel: 'Undo',
      onAction: () => {
        void get().undoDelete();
      },
      durationMs: 9000,
    });
  },

  async undoDelete() {
    if (!lastDeletedSnapshot) return;
    const snapshot = lastDeletedSnapshot;
    lastDeletedSnapshot = null;
    await restoreDocumentSnapshot(snapshot);
    await get().refreshDocuments();
    await indexDocument(snapshot.document.id);
    await updateDocumentKnowledge(snapshot.document.id);
    void updateRetrievalDocument(snapshot.document.id);
    await get().setActiveDocument(snapshot.document.id);
    get().noteLocalMutation();
    get().toast(`Restored “${snapshot.document.title}”`, { tone: 'success' });
  },

  async updateDocumentMetadata(documentId, patch) {
    const existing = await getDocument(documentId);
    if (!existing) return;
    const updated: Document = {
      ...existing,
      ...patch,
      tags: patch.tags ? patch.tags.map((t) => t.trim()).filter(Boolean) : existing.tags,
      collection:
        patch.collection !== undefined
          ? patch.collection?.trim()
            ? patch.collection.trim()
            : null
          : existing.collection,
      updatedAt: Date.now(),
      dirty: true,
    };
    await putDocument(updated);
    if (existing.title !== updated.title) {
      const currentDocuments = get().documents.some((item) => item.id === updated.id)
        ? get().documents.map((item) => (item.id === updated.id ? updated : item))
        : [...get().documents, updated];
      await rewriteInboundLinksForRename(
        existing.title,
        updated.title,
        currentDocuments,
      );
    }
    await get().refreshDocuments();
    await indexDocument(documentId);
    await updateDocumentKnowledge(documentId);
    void updateRetrievalDocument(documentId);
    get().noteLocalMutation();
    get().toast('Details saved', { tone: 'success' });
  },

  async createNote(input = {}) {
    const document = createNoteDocument(input);
    await putDocumentDetails(
      document,
      deriveNoteChapters(document.id, document.content ?? '', document.title),
      [],
    );
    await indexDocument(document.id);
    await updateDocumentKnowledge(document.id);
    void updateRetrievalDocument(document.id);
    set({
      documents: [
        document,
        ...get().documents.filter((item) => item.id !== document.id),
      ],
    });
    get().noteLocalMutation();
    return document.id;
  },

  async saveNote(documentId, patch) {
    let existing =
      get().documents.find((item) => item.id === documentId) ??
      (await getDocument(documentId));
    if (existing && existing.format === 'markdown' && existing.content === undefined) {
      existing = (await getDocument(documentId)) ?? existing;
    }
    if (!existing || existing.format !== 'markdown') return;
    const content = patch.content ?? existing.content ?? '';
    const title =
      patch.title !== undefined
        ? patch.title.trim() || 'Untitled note'
        : existing.title;
    const tags = patch.tags
      ? patch.tags.map((tag) => tag.trim()).filter(Boolean)
      : existing.tags;
    const updated: Document = {
      ...existing,
      title,
      tags,
      content,
      wordCount: countNoteWords(content),
      sizeBytes: content.length,
      sourceRefs: patch.sourceRefs ?? existing.sourceRefs,
      updatedAt: Date.now(),
      dirty: true,
    };
    await putDocumentDetails(
      updated,
      deriveNoteChapters(updated.id, content, title),
      [],
    );
    // Source content is saved synchronously; derived indexes refresh in the
    // background so a first edit on a 10k library never waits for index load.
    void indexDocument(updated.id);
    let finalUpdated = updated;
    const rewrittenDocs = new Map<string, Document>();
    if (existing.title !== title) {
      const currentDocuments = get().documents.some((item) => item.id === updated.id)
        ? get().documents.map((item) => (item.id === updated.id ? updated : item))
        : [...get().documents, updated];
      const rewritten = await rewriteInboundLinksForRename(
        existing.title,
        title,
        currentDocuments,
      );
      for (const [id, document] of rewritten) rewrittenDocs.set(id, document);
      const rewrittenSelf = rewritten.get(updated.id);
      if (rewrittenSelf) finalUpdated = rewrittenSelf;
    }
    // Graph and retrieval are derived data; refresh them in the background.
    void updateDocumentKnowledge(finalUpdated.id);
    void updateRetrievalDocument(finalUpdated.id);
    for (const rewrittenId of rewrittenDocs.keys()) {
      if (rewrittenId !== finalUpdated.id) {
        void updateRetrievalDocument(rewrittenId);
      }
    }
    set({
      documents: get().documents.map((item) => {
        if (item.id === finalUpdated.id) return finalUpdated;
        return rewrittenDocs.get(item.id) ?? item;
      }),
    });
    get().noteLocalMutation();
  },

  async sendHighlightToNote(input) {
    const source =
      get().documents.find((item) => item.id === input.documentId) ??
      (await getDocument(input.documentId));
    const currentDetails = get().details;
    const cachedChapters =
      currentDetails && currentDetails.documentId === input.documentId
        ? currentDetails.chapters
        : null;
    const chapters = cachedChapters ?? (await getChapters(input.documentId));
    const chapter = chapters.find(
      (item) => item.id === input.highlight.chapterId,
    );
    const paragraph = chapter?.paragraphs.find(
      (item) => item.id === input.highlight.paragraphId,
    );
    const page =
      paragraph?.sourcePage && paragraph.sourcePage > 0
        ? paragraph.sourcePage
        : undefined;
    const ref = highlightSourceRef(input.highlight, page);
    const excerpt = highlightExcerptMarkdown(
      source?.title ?? 'Untitled',
      input.highlight.text,
      chapter?.title,
      page,
    );

    if (input.targetNoteId) {
      let target =
        get().documents.find((item) => item.id === input.targetNoteId) ??
        (await getDocument(input.targetNoteId));
      if (target && target.format === 'markdown' && target.content === undefined) {
        target = (await getDocument(target.id)) ?? target;
      }
      if (target && target.format === 'markdown') {
        const existingRefs = target.sourceRefs ?? [];
        const alreadyLinked = existingRefs.some(
          (item) => sourceRefKey(item) === sourceRefKey(ref),
        );
        const existingContent = target.content ?? '';
        const nextContent = appendExcerptToNoteContent(
          existingContent,
          excerpt,
          !existingContent.trim(),
        );
        await get().saveNote(target.id, {
          content: nextContent,
          sourceRefs: alreadyLinked ? existingRefs : [...existingRefs, ref],
        });
        return target.id;
      }
    }

    const title = source ? `${source.title} — notes` : 'Reading notes';
    const content = `# ${title}\n\n${excerpt}`;
    return get().createNote({ title, content, sourceRefs: [ref] });
  },

  async saveReadingPosition(position) {
    const finished = position.finished === true || position.percent >= 100;
    const stored: ReadingPosition = {
      ...position,
      percent: finished ? 100 : position.percent,
      finished,
      dirty: true,
    };
    await putPosition(stored);
    const book = get().documents.find((b) => b.id === position.documentId);
    if (book) {
      const details = get().details?.documentId === position.documentId ? get().details : null;
      const chapterTitle =
        details?.chapters.find((c) => c.id === position.chapterId)?.title ?? null;
      const changes: Partial<Document> = {
        progressPercent: stored.percent,
        progressChapterTitle: chapterTitle,
        finished,
        lastOpenedAt: Date.now(),
        dirty: true,
      };
      const full = (await getDocument(book.id)) ?? book;
      await putDocument({ ...full, ...changes });
      const currentDetails = get().details;
      set({
        documents: get().documents.map((b) =>
          b.id === book.id ? { ...b, ...changes } : b,
        ),
        details:
          currentDetails && currentDetails.documentId === position.documentId
            ? { ...currentDetails, readingPosition: stored }
            : currentDetails,
      });
    }
    get().noteLocalMutation();
  },

  async saveListeningPosition(location) {
    const book = get().documents.find((b) => b.id === location.documentId);
    const details = get().details?.documentId === location.documentId ? get().details : null;
    const percent =
      details && details.chapters.length > 0
        ? computePercent(details, location.chapterId, location.paragraphId)
        : 0;
    const position: ReadingPosition = {
      id: positionId(location.documentId, 'listening'),
      documentId: location.documentId,
      kind: 'listening',
      chapterId: location.chapterId,
      paragraphId: location.paragraphId,
      pageIndex: location.index,
      percent,
      updatedAt: Date.now(),
      finished: false,
      dirty: false,
    };
    await putPosition(position);
    if (book) {
      const changes: Partial<Document> = { listenedAt: Date.now() };
      const full = (await getDocument(book.id)) ?? book;
      await putDocument({ ...full, ...changes });
      const currentDetails = get().details;
      set({
        documents: get().documents.map((b) =>
          b.id === book.id ? { ...b, ...changes } : b,
        ),
        details:
          currentDetails && currentDetails.documentId === location.documentId
            ? { ...currentDetails, listeningPosition: position }
            : currentDetails,
      });
    }
  },

  async addBookmark(input) {
    const bookmark: Bookmark = {
      id: newId('bm'),
      documentId: input.documentId,
      chapterId: input.chapterId,
      paragraphId: input.paragraphId,
      label: input.label,
      chapterTitle: input.chapterTitle,
      createdAt: Date.now(),
    };
    await putBookmark(bookmark);
    const details = get().details;
    if (details && details.documentId === input.documentId) {
      set({ details: { ...details, bookmarks: [bookmark, ...details.bookmarks] } });
    }
    get().toast('Bookmark added', { tone: 'success' });
  },

  async removeBookmark(id) {
    await deleteBookmark(id);
    const details = get().details;
    if (details) {
      set({
        details: {
          ...details,
          bookmarks: details.bookmarks.filter((b) => b.id !== id),
        },
      });
    }
  },

  async addHighlight(input) {
    const highlight: Highlight = {
      id: newId('hl'),
      documentId: input.documentId,
      chapterId: input.chapterId,
      paragraphId: input.paragraphId,
      start: input.start,
      end: input.end,
      text: input.text,
      color: input.color,
      note: input.note,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      deletedAt: null,
      dirty: true,
    };
    await putHighlight(highlight);
    const details = get().details;
    if (details && details.documentId === input.documentId) {
      set({ details: { ...details, highlights: [...details.highlights, highlight] } });
    }
    get().noteLocalMutation();
  },

  async updateHighlight(highlight) {
    const updated = {
      ...highlight,
      updatedAt: Date.now(),
      dirty: true,
    };
    await putHighlight(updated);
    const details = get().details;
    if (details && details.documentId === highlight.documentId) {
      set({
        details: {
          ...details,
          highlights: details.highlights.map((h) =>
            h.id === highlight.id ? updated : h,
          ),
        },
      });
    }
    get().noteLocalMutation();
  },

  async removeHighlight(id) {
    const details = get().details;
    const existing = details?.highlights.find((h) => h.id === id) ?? null;
    let tombstoned = false;
    if (existing && syncRepository) {
      const syncState = await syncRepository.getSyncState();
      if (syncState.userId) {
        await putHighlight({
          ...existing,
          deletedAt: Date.now(),
          updatedAt: Date.now(),
          dirty: true,
        });
        tombstoned = true;
      }
    }
    if (!tombstoned) await deleteHighlight(id);
    if (details) {
      set({
        details: {
          ...details,
          highlights: details.highlights.filter((h) => h.id !== id),
        },
      });
    }
    get().noteLocalMutation();
  },

  async startListening(documentId, chapterId, target) {
    const book = get().documents.find((b) => b.id === documentId);
    if (!book) return;
    if (book.hasLocalPdf === false) return;
    if (
      get().settings.activeDocumentId !== documentId ||
      get().details?.documentId !== documentId
    ) {
      await get().setActiveDocument(documentId);
    }
    const details = get().details;
    if (!details) return;
    const engine = getEngine();
    const targetChapterId =
      chapterId ??
      (target?.paragraphId
        ? details.chapters.find((chapter) =>
            chapter.paragraphs.some(
              (paragraph) => paragraph.id === target.paragraphId,
            ),
          )?.id ?? null
        : null);
    const hasTarget = Boolean(
      target &&
        (target.paragraphId ||
          target.sentenceIndex !== undefined ||
          target.characterOffset !== undefined),
    );
    if (targetChapterId || hasTarget) {
      loadEngineForBook(book, details, get().settings, {
        chapterId: targetChapterId,
        paragraphId: target?.paragraphId ?? null,
        ...(target?.sentenceIndex !== undefined
          ? { sentenceIndex: target.sentenceIndex }
          : {}),
        ...(target?.characterOffset !== undefined
          ? { characterOffset: target.characterOffset }
          : {}),
      });
    } else if (engine.state().documentId !== documentId || engine.state().sentenceCount === 0) {
      loadEngineForBook(book, details, get().settings, {
        chapterId:
          details.listeningPosition?.chapterId ??
          details.readingPosition?.chapterId ??
          null,
        paragraphId:
          details.listeningPosition?.paragraphId ??
          details.readingPosition?.paragraphId ??
          null,
      });
    }
    engine.play();
  },

  async togglePlay() {
    const state = get();
    const engine = getEngine();
    if (
      state.narration.documentId &&
      state.narration.documentId === state.settings.activeDocumentId &&
      engine.state().sentenceCount > 0
    ) {
      engine.toggle();
      return;
    }
    const targetId = state.settings.activeDocumentId ?? state.selectedDocumentId ?? state.documents[0]?.id;
    if (targetId) await state.startListening(targetId);
  },

  pauseNarration() {
    const engine = getEngine();
    const status = engine.state().status;
    if (status === 'playing' || status === 'buffering') engine.pause();
  },

  nextSentence() {
    getEngine().nextSentence();
  },

  prevSentence() {
    getEngine().previousSentence();
  },

  async setRate(rate) {
    const clamped = snapSpeed(get().settings.tts.providerId, rate);
    getEngine().setSpeed(clamped);
    const next = normalizeTtsSettings({ ...get().settings.tts, speed: clamped });
    await get().applySettings({ tts: next });
  },

  seekTo(positionMs) {
    getEngine().seekTo(positionMs);
  },

  seekBy(offsetMs) {
    const state = get().narration;
    getEngine().seekTo(Math.max(0, state.positionMs + offsetMs));
  },

  setSleepTimer(mode) {
    getEngine().setSleepTimer(mode);
  },

  setRepeatMode(mode) {
    getEngine().setRepeatMode(mode);
  },

  retryNarration() {
    getEngine().retry();
  },

  async useDeviceVoice() {
    await get().applySettings({
      tts: normalizeTtsSettings({
        ...get().settings.tts,
        providerId: 'system',
        modelId: '',
        voiceId: '',
      }),
    });
    const voices = await loadSystemVoices();
    const engine = getEngine();
    engine.setSettings(get().settings.tts);
    engine.setCatalog('system', [], voices);
    set({
      speech: {
        ...get().speech,
        hasKey: false,
        models: [],
        voices,
        systemVoices: voices,
      },
    });
    engine.switchToSystemVoice();
  },

  stopListening() {
    getEngine().stop();
  },

  async exportBackup() {
    const json = await exportBackupJson(get().settings, get().libraryPrefs);
    return { json, fileName: backupFileName() };
  },

  async applyBackup(backup) {
    const result = await restoreBackup(backup);
    const state = get();
    const nextSettings: AppSettings = {
      ...state.settings,
      ...(result.settings ?? {}),
      syncDirty: true,
    };
    set({ settings: nextSettings });
    await setSetting('appSettings', nextSettings);
    if (result.libraryPrefs) {
      set({ libraryPrefs: result.libraryPrefs });
      await setSetting('libraryPrefs', encodeLibraryPrefs(result.libraryPrefs));
    }
    const documents = await get().refreshDocuments();
    await refreshLibraryData();
    void rebuildIndex();
    requestKnowledgeRebuild();
    void rebuildRetrievalIndex();
    const activeId = nextSettings.activeDocumentId;
    if (activeId && documents.some((b) => b.id === activeId)) {
      await get().loadDocumentDetails(activeId);
    } else if (documents.length > 0) {
      await get().setActiveDocument(documents[0].id);
    }
    const engine = getEngine();
    engine.setSettings(nextSettings.tts);
    get().noteLocalMutation();
    return result;
  },

  async removeAllData() {
    getEngine().stop();
    if (get().syncUi.signedIn) {
      await get().signOutSync();
    }
    await clearAllApiKeys();
    refusedUserId = null;
    await removeAllLocalData();
    await clearSearchIndex();
    await clearKnowledge();
    await clearRetrievalData();
    const fresh: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      sampleSeeded: true,
      sampleBypassed: true,
      syncDirty: false,
    };
    set({
      documents: [],
      details: null,
      selectedDocumentId: null,
      settings: fresh,
      libraryPrefs: DEFAULT_LIBRARY_PREFS,
      collections: [],
      collectionDocuments: [],
      queue: [],
      speech: { ...EMPTY_SPEECH, loading: false },
      syncUi: {
        ...INITIAL_SYNC,
        configured: INITIAL_SYNC.configured,
        loading: false,
        boundEmail: '',
      },
      ragUi: INITIAL_RAG,
      cloudUi: INITIAL_CLOUD,
      offlineJob: null,
      narration: { ...UNCONFIGURED_NARRATION },
    });
    await setSetting('appSettings', fresh);
    await setSetting('libraryPrefs', encodeLibraryPrefs(DEFAULT_LIBRARY_PREFS));
    await setSetting('ragBooks', {});
    get().toast('All local data removed from this device. Synced cloud data was not deleted.', {
      tone: 'success',
    });
  },

  /* ---------- Sync ---------- */

  async initSync() {
    if (syncAuth !== null) return;
    const config = getSupabaseConfig();
    if (!config.configured) {
      set({
        syncUi: {
          ...get().syncUi,
          configured: false,
          hostedCloud: false,
          askSelfHosted: false,
          entitlement: null,
          entitlementLoading: false,
          loading: false,
        },
      });
      return;
    }
    let setupComplete = false;
    try {
      syncAuth = new SupabaseAuthGateway();
      syncRepository = new IndexedDbSyncRepository();
      const auth = syncAuth;
      const repository = syncRepository;
      const gateway = new SupabaseSyncGateway(async () => {
        const user = await auth.currentUser();
        return user?.id ?? null;
      });
      syncGateway = gateway;
      syncEngine = new SyncEngine({
        auth,
        gateway,
        repository,
        entitlement: async () => {
          const entitlement = get().syncUi.entitlement;
          if (!entitlement) return null;
          return {
            hosted: entitlement.hosted,
            syncEnabled: entitlement.syncEnabled,
            status: entitlement.status,
            inviteRequired:
              entitlement.inviteRequired === true ||
              (!entitlement.hosted && !entitlement.syncEnabled),
          };
        },
        onRemoteDocumentsApplied: async (documentIds) => {
          for (const documentId of documentIds) {
            await indexDocument(documentId);
            await updateDocumentKnowledge(documentId);
            await updateRetrievalDocument(documentId);
          }
          await requestKnowledgeReconcile();
        },
        onSyncComplete: async () => {
          const ui = get().syncUi;
          const availability = hostedPublishingAvailability({
            configured: ui.configured,
            hostedCloud: ui.hostedCloud,
            signedIn: ui.signedIn,
            entitlement: ui.entitlement,
          });
          if (!availability.available) return;
          const [documents, collections, collectionDocuments] = await Promise.all([
            listDocuments(),
            listCollections(),
            listCollectionDocuments(),
          ]);
          await syncHostedPublications({
            documents,
            collections,
            collectionDocuments,
          });
        },
      });
      if (!syncPoller) {
        syncPoller = new SyncAutoPoller({
          isActive: () => {
            const state = get().syncUi;
            return state.configured && state.signedIn && syncEngine !== null;
          },
          isOnline: () =>
            typeof navigator === 'undefined' || navigator.onLine !== false,
          isVisible: () =>
            typeof document === 'undefined' ||
            document.visibilityState !== 'hidden',
          syncNow: () => get().syncNow(),
          onOnline: () => {
            set({ syncUi: { ...get().syncUi, offline: false } });
          },
          onOffline: () => {
            set({ syncUi: { ...get().syncUi, offline: true } });
          },
        });
      }
      syncPoller.start();
      syncAuthUnsubscribe = auth.authStateChanges((user) => {
        if (verifyInProgress) return;
        void get().handleSyncUser(user);
      });
      setupComplete = true;
      const state = await repository.getSyncState();
      const pending = await computePendingChanges();
      const [workspaceId, remoteIndexMeta] = await Promise.all([
        repository.getWorkspaceId(),
        repository.getSyncedIndexMeta(),
      ]);
      set({
        syncUi: {
          ...get().syncUi,
          hostedCloud: config.hostedCloud,
          askSelfHosted: config.askSelfHosted,
          entitlement: config.hostedCloud ? null : selfHostedEntitlement(),
          loading: true,
          boundEmail: state.boundEmail,
          lastSyncedAt: state.lastSyncedAt,
          pendingChanges: pending,
          workspaceId,
          remoteIndexMeta,
        },
      });
      const user = await auth.currentUser();
      await get().handleSyncUser(user);
    } catch (error) {
      if (!setupComplete) {
        try {
          syncAuthUnsubscribe?.();
        } catch {
          // Ignore cleanup failures after a setup error.
        }
        syncAuthUnsubscribe = null;
        syncPoller?.stop();
        syncPoller = null;
        syncAuth = null;
        syncGateway = null;
        syncRepository = null;
        syncEngine = null;
      }
      console.error('Failed to initialize sync', error);
      set({
        syncUi: {
          ...get().syncUi,
          loading: false,
          error: 'Sync failed. Check your connection and try again.',
        },
      });
    }
  },

  async handleSyncUser(user) {
    const repository = syncRepository;
    const auth = syncAuth;
    if (!repository || !auth) return;
    if (!user) {
      const state = await repository.getSyncState();
      const pending = await computePendingChanges();
      set({
        syncUi: {
          ...get().syncUi,
          loading: false,
          signedIn: false,
          email: null,
          boundEmail: state.boundEmail,
          lastSyncedAt: state.lastSyncedAt,
          pendingEmail: null,
          codeSent: false,
          pendingChanges: pending,
          entitlement: get().syncUi.hostedCloud ? null : selfHostedEntitlement(),
          entitlementLoading: false,
          billingBusy: null,
          billingError: null,
          authBusy: null,
          accountBusy: null,
          accountError: null,
          accountMessage: null,
          displayName: '',
          profileLoading: false,
          pendingEmailChange: null,
          passwordResetEmail: null,
          syncAdminLoading: false,
          syncAdminLoaded: false,
          syncAdminError: null,
          syncAdminAdmins: [],
          syncAdminInvites: [],
        },
        cloudUi: INITIAL_CLOUD,
      });
      cloudWorkspaceId = null;
      syncPoller?.refresh();
      await purgeAllSharedLocalData().catch(() => undefined);
      return;
    }
    if (refusedUserId === user.id) return;
    const state = await repository.getSyncState();
    if (state.userId !== null && state.userId !== user.id) {
      const linked = state.boundEmail || user.email;
      refusedUserId = user.id;
      try {
        await auth.signOut();
      } catch {
        // Sign-out remains best effort.
      }
      set({
        syncUi: {
          ...get().syncUi,
          loading: false,
          signedIn: false,
          email: null,
          boundEmail: state.boundEmail,
          pendingEmail: null,
          codeSent: false,
          entitlement: get().syncUi.hostedCloud ? null : selfHostedEntitlement(),
          error: `Goosh is linked to ${linked}. Remove local app data to use another account.`,
          message: null,
          pendingEmailChange: null,
          displayName: '',
          profileLoading: false,
          syncAdminLoaded: false,
          syncAdminAdmins: [],
          syncAdminInvites: [],
        },
      });
      return;
    }
    if (state.userId === null) {
      try {
        // First account on this device: push existing local library,
        // progress, highlights, and settings before the initial sync.
        await repository.markAllSyncableDirty();
        await repository.bindSyncUser(user.id, user.email);
      } catch {
        set({
          syncUi: {
            ...get().syncUi,
            loading: false,
            error: 'Could not link this device to your account.',
          },
        });
        return;
      }
    }
    const pending = await computePendingChanges();
    set({
      syncUi: {
        ...get().syncUi,
        loading: false,
        signedIn: true,
        email: user.email,
        boundEmail: state.boundEmail || user.email,
        codeSent: false,
        pendingEmail: null,
        error: null,
        message: `Signed in as ${user.email}.`,
        pendingChanges: pending,
        lastConflictCount: 0,
        billingError: null,
        pendingEmailChange: null,
        accountError: null,
        syncAdminLoaded: false,
        syncAdminError: null,
      },
    });
    syncPoller?.refresh();
    void get().refreshSyncProfile();
    void (async () => {
      await get().refreshEntitlement();
      const entitlement = get().syncUi.entitlement;
      if (entitlement?.isAdmin) void get().refreshSyncAdminInvites();
      if (entitlement?.syncEnabled === false) {
        await get().refreshPendingChanges();
      } else {
        void get().syncNow();
      }
    })();
  },

  async sendSyncCode(rawEmail) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || state.sendingCode || state.verifying) return;
    const email = rawEmail.trim().toLowerCase();
    const validEmail =
      email.length > 0 &&
      !/\s/.test(email) &&
      email.indexOf('@') > 0 &&
      email.indexOf('@') === email.lastIndexOf('@') &&
      email.slice(email.indexOf('@') + 1).includes('.') &&
      !email.startsWith('.', email.indexOf('@') + 1) &&
      !email.endsWith('.');
    if (!validEmail) {
      set({
        syncUi: { ...get().syncUi, error: 'Enter a valid email address.', message: null },
      });
      return;
    }
    set({
      syncUi: { ...state, sendingCode: true, error: null, message: null },
    });
    try {
      await auth.sendOtp(email);
      set({
        syncUi: {
          ...get().syncUi,
          sendingCode: false,
          codeSent: true,
          pendingEmail: email,
          error: null,
          message: `We sent a sign-in code to ${email}.`,
        },
      });
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          sendingCode: false,
          error:
            error instanceof SyncAuthException
              ? error.message
              : 'Could not send a sign-in code. Check your connection and try again.',
          message: null,
        },
      });
    }
  },

  async resendSyncCode() {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.pendingEmail || state.sendingCode || state.verifying) return;
    const email = state.pendingEmail;
    set({ syncUi: { ...state, sendingCode: true, error: null, message: null } });
    try {
      await auth.sendOtp(email);
      set({
        syncUi: {
          ...get().syncUi,
          sendingCode: false,
          error: null,
          message: `We sent a new sign-in code to ${email}.`,
        },
      });
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          sendingCode: false,
          error:
            error instanceof SyncAuthException
              ? error.message
              : 'Could not send a sign-in code. Check your connection and try again.',
          message: null,
        },
      });
    }
  },

  resetSyncSignIn() {
    const state = get().syncUi;
    if (state.sendingCode || state.verifying) return;
    set({
      syncUi: {
        ...state,
        codeSent: false,
        pendingEmail: null,
        error: null,
        message: null,
      },
    });
  },

  async verifySyncCode(rawCode) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || state.verifying) return;
    if (!state.pendingEmail) {
      set({
        syncUi: {
          ...get().syncUi,
          error: 'Request a sign-in code first.',
          message: null,
        },
      });
      return;
    }
    const code = rawCode.trim();
    if (!code) {
      set({
        syncUi: {
          ...get().syncUi,
          error: 'Enter the sign-in code from your email.',
          message: null,
        },
      });
      return;
    }
    set({
      syncUi: {
        ...get().syncUi,
        verifying: true,
        error: null,
        message: null,
      },
    });
    verifyInProgress = true;
    try {
      const user = await auth.verifyOtp(state.pendingEmail, code);
      await get().handleSyncUser(user);
      set({
        syncUi: {
          ...get().syncUi,
          verifying: false,
          codeSent: false,
          pendingEmail: null,
        },
      });
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          verifying: false,
          error:
            error instanceof SyncAuthException
              ? error.message
              : 'Could not verify that code. Check your connection and try again.',
          message: null,
        },
      });
    } finally {
      verifyInProgress = false;
    }
  },

  async signOutSync() {
    cloudWorkspaceId = null;
    set({ cloudUi: INITIAL_CLOUD });
    if (syncDebounce) {
      clearTimeout(syncDebounce);
      syncDebounce = null;
    }
    try {
      await syncAuth?.signOut();
    } catch {
      // Local state still signs out.
    }
    await purgeAllSharedLocalData().catch(() => undefined);
    set({
      syncUi: {
        ...get().syncUi,
        signedIn: false,
        email: null,
        codeSent: false,
        pendingEmail: null,
        error: null,
        message: 'Signed out. Local documents and progress stay on this device.',
        syncing: false,
        entitlement: get().syncUi.hostedCloud ? null : selfHostedEntitlement(),
        billingBusy: null,
        billingError: null,
        authBusy: null,
        accountBusy: null,
        accountError: null,
        accountMessage: null,
        displayName: '',
        profileLoading: false,
        pendingEmailChange: null,
        passwordResetEmail: null,
        syncAdminLoading: false,
        syncAdminLoaded: false,
        syncAdminError: null,
        syncAdminAdmins: [],
        syncAdminInvites: [],
      },
      ragUi: {
        ...get().ragUi,
        usage: null,
        usageLoading: false,
        results: [],
        searchError: null,
        answer: null,
        askError: null,
        searching: false,
        asking: false,
      },
    });
    syncPoller?.refresh();
    await get().refreshPendingChanges();
  },

  async syncNow() {
    const state = get().syncUi;
    if (!state.configured || !state.signedIn || !syncEngine) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const pending = await computePendingChanges();
      set({
        syncUi: { ...get().syncUi, offline: true, pendingChanges: pending },
      });
      return;
    }
    if (get().syncUi.syncing) return;
    set({
      syncUi: { ...get().syncUi, syncing: true, error: null, message: null },
    });
    try {
      if (syncAuth) {
        await get().refreshEntitlement({ silent: true });
        const entitlement = get().syncUi.entitlement;
        if (entitlement && !entitlement.syncEnabled) {
          const pending = await computePendingChanges();
          set({
            syncUi: {
              ...get().syncUi,
              syncing: false,
              pendingChanges: pending,
              error:
                entitlement.inviteRequired || !entitlement.hosted
                  ? inviteRequiredMessage()
                  : syncPausedMessage(entitlement),
            },
          });
          return;
        }
      }
      const result: SyncResult = await syncEngine.enqueue();
      if (result.outcome === 'notSignedIn') {
        set({
          syncUi: {
            ...get().syncUi,
            syncing: false,
            signedIn: false,
            email: null,
            error: 'Your sync session ended. Sign in again to sync.',
          },
        });
        syncPoller?.refresh();
        return;
      }
      const pending = await computePendingChanges();
      const conflicts = result.conflicts;
      set({
        syncUi: {
          ...get().syncUi,
          syncing: false,
          lastSyncedAt: result.lastSyncedAt,
          pendingChanges: pending,
          lastConflictCount: conflicts,
          offline: false,
          error: null,
          workspaceId: result.workspaceId ?? get().syncUi.workspaceId,
          remoteIndexMeta: result.remoteIndexMeta ?? get().syncUi.remoteIndexMeta,
          knowledgeCounts: {
            documents: result.pushedDocuments + result.pulledDocuments,
            links: result.pushedLinks + result.pulledLinks,
            annotations: result.pushedAnnotations + result.pulledAnnotations,
            collections:
              result.pushedCollections +
              result.pulledCollections +
              result.pushedCollectionDocuments +
              result.pulledCollectionDocuments,
          },
          message:
            conflicts > 0
              ? `Sync complete. ${conflicts} remote change${conflicts === 1 ? ' was' : 's were'} kept as local edits and will push on the next sync.`
              : result.sourceWarnings.length > 0
                ? `Sync complete. ${result.sourceWarnings[0]}${result.sourceWarnings.length > 1 ? ` (${result.sourceWarnings.length - 1} more)` : ''}`
                : 'Sync complete.',
        },
      });
      // Refresh local views because pull may have changed documents/details/settings.
      const documents = await get().refreshDocuments();
      void requestKnowledgeReconcile();
      const stored = await getSetting<Partial<AppSettings> | undefined>(
        'appSettings',
        undefined,
      );
      const freshSettings = mergeSettings(stored);
      set({ settings: freshSettings });
      const engine = getEngine();
      engine.setSettings(freshSettings.tts);
      const liveIds = new Set(documents.map((book) => book.id));
      const hydrations = get().hydrations;
      const staleHydrationIds = Object.keys(hydrations).filter(
        (id) => !liveIds.has(id),
      );
      if (staleHydrationIds.length > 0) {
        const nextHydrations = { ...hydrations };
        for (const id of staleHydrationIds) delete nextHydrations[id];
        set({ hydrations: nextHydrations });
      }
      const activeId = freshSettings.activeDocumentId;
      const activeDisappeared = activeId !== null && !liveIds.has(activeId);
      const currentDetails = get().details;
      if (activeDisappeared) {
        const replacementId = documents[0]?.id ?? null;
        if (replacementId) {
          await get().setActiveDocument(replacementId);
        } else {
          await get().applySettings({ activeDocumentId: null });
          engine.stop();
          set({ details: null, selectedDocumentId: null });
        }
      } else if (activeId && liveIds.has(activeId)) {
        await get().loadDocumentDetails(activeId);
      } else if (currentDetails && !liveIds.has(currentDetails.documentId)) {
        if (documents.length > 0) {
          await get().setActiveDocument(documents[0].id);
        } else {
          engine.stop();
          set({ details: null, selectedDocumentId: null });
        }
      } else if (documents.length > 0 && get().details === null) {
        await get().setActiveDocument(documents[0].id);
      }
    } catch (error) {
      if (error instanceof SyncAccountMismatchException) {
        try {
          await syncAuth?.signOut();
        } catch {
          // Ignore.
        }
        set({
          syncUi: {
            ...get().syncUi,
            syncing: false,
            signedIn: false,
            email: null,
            error: error.message,
          },
        });
        return;
      }
      if (error instanceof SyncEntitlementException) {
        const pending = await computePendingChanges();
        set({
          syncUi: {
            ...get().syncUi,
            syncing: false,
            pendingChanges: pending,
            offline: false,
            error: error.message,
          },
        });
        return;
      }
      set({
        syncUi: {
          ...get().syncUi,
          syncing: false,
          offline: true,
          error: 'Sync failed. Check your connection and try again.',
        },
      });
    }
  },

  async refreshEntitlement(options) {
    const silent = options?.silent === true;
    const state = get().syncUi;
    if (!state.configured) {
      set({
        syncUi: { ...state, entitlement: null, entitlementLoading: false },
      });
      return;
    }
    if (!state.signedIn || !syncAuth) {
      set({
        syncUi: {
          ...state,
          entitlement: state.hostedCloud ? null : selfHostedEntitlement(),
          entitlementLoading: false,
        },
      });
      return;
    }
    set({
      syncUi: {
        ...state,
        entitlementLoading: !silent,
        billingError: silent ? state.billingError : null,
      },
    });
    try {
      const entitlement = await syncAuth.getEntitlement();
      set({
        syncUi: {
          ...get().syncUi,
          entitlement,
          entitlementLoading: false,
        },
      });
      if (entitlement?.isAdmin && !get().syncUi.syncAdminLoaded) {
        void get().refreshSyncAdminInvites();
      }
    } catch (error) {
      const message =
        error instanceof SyncException
          ? error.message
          : 'Could not load your plan and sync status.';
      set({
        syncUi: {
          ...get().syncUi,
          entitlementLoading: false,
          billingError:
            silent || !get().syncUi.hostedCloud
              ? get().syncUi.billingError
              : message,
          error: silent ? get().syncUi.error : message,
        },
      });
    }
  },

  async createCheckout(plan, interval) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.hostedCloud) return;
    if (!state.signedIn) {
      set({
        syncUi: {
          ...state,
          billingError: 'Sign in under Sync & Account before upgrading.',
        },
      });
      return;
    }
    if (state.billingBusy) return;
    set({
      syncUi: { ...state, billingBusy: 'checkout', billingError: null },
    });
    try {
      const url = await auth.createCheckout(plan, interval);
      set({ syncUi: { ...get().syncUi, billingBusy: null } });
      if (typeof window !== 'undefined') window.location.assign(url);
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          billingBusy: null,
          billingError:
            error instanceof SyncException
              ? error.message
              : 'Could not start checkout. Try again.',
        },
      });
    }
  },

  async openBillingPortal() {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.hostedCloud) return;
    if (!state.signedIn) return;
    if (state.billingBusy) return;
    set({
      syncUi: { ...state, billingBusy: 'portal', billingError: null },
    });
    try {
      const url = await auth.createPortalSession();
      set({ syncUi: { ...get().syncUi, billingBusy: null } });
      if (typeof window !== 'undefined') window.location.assign(url);
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          billingBusy: null,
          billingError:
            error instanceof SyncException
              ? error.message
              : 'Could not open the subscription portal. Try again.',
        },
      });
    }
  },

  async deleteAccount() {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.signedIn) {
      return;
    }
    if (state.billingBusy || state.accountBusy) return;
    set({
      syncUi: {
        ...state,
        billingBusy: 'delete',
        billingError: null,
        accountBusy: null,
        accountError: null,
        accountMessage: null,
      },
    });
    try {
      await auth.deleteAccount();
      try {
        await auth.signOut();
      } catch {
        // The auth user is already gone; local sign-out is best effort.
      }
      await syncRepository?.resetSyncBinding();
      const pending = await computePendingChanges();
      set({
        syncUi: {
          ...get().syncUi,
          billingBusy: null,
          accountBusy: null,
          accountError: null,
          accountMessage: null,
          signedIn: false,
          email: null,
          codeSent: false,
          pendingEmail: null,
          pendingEmailChange: null,
          displayName: '',
          profileLoading: false,
          syncAdminLoading: false,
          syncAdminLoaded: false,
          syncAdminError: null,
          syncAdminAdmins: [],
          syncAdminInvites: [],
          error: null,
          entitlement: null,
          pendingChanges: pending,
          message:
            'Your Goosh account and synced cloud data were deleted. Local documents on this device stay until you remove them under Settings → Data.',
        },
        ragUi: INITIAL_RAG,
        cloudUi: INITIAL_CLOUD,
      });
      cloudWorkspaceId = null;
      try {
        await setSetting('ragBooks', {});
      } catch {
        // Local index status is best effort after account deletion.
      }
    } catch (error) {
      const message =
        error instanceof SyncException
          ? error.message
          : 'Could not delete your account. Try again.';
      set({
        syncUi: {
          ...get().syncUi,
          billingBusy: null,
          billingError: message,
          accountError: message,
        },
      });
    }
  },

  async signInWithSyncPassword(rawEmail, password) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || state.authBusy) return;
    const emailError = validateEmail(rawEmail);
    if (emailError) {
      set({ syncUi: { ...get().syncUi, error: emailError, message: null } });
      return;
    }
    if (!password) {
      set({
        syncUi: {
          ...get().syncUi,
          error: 'Enter your password.',
          message: null,
        },
      });
      return;
    }
    const email = normalizeEmail(rawEmail);
    set({
      syncUi: {
        ...get().syncUi,
        authBusy: 'password',
        error: null,
        message: null,
      },
    });
    verifyInProgress = true;
    try {
      const user = await auth.signInWithPassword(email, password);
      await get().handleSyncUser(user);
      set({ syncUi: { ...get().syncUi, authBusy: null } });
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          authBusy: null,
          error:
            error instanceof SyncException
              ? error.message
              : 'Could not sign in. Check your connection and try again.',
          message: null,
        },
      });
    } finally {
      verifyInProgress = false;
    }
  },

  async requestSyncPasswordReset(rawEmail) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || state.authBusy) return;
    const emailError = validateEmail(rawEmail);
    if (emailError) {
      set({ syncUi: { ...get().syncUi, error: emailError, message: null } });
      return;
    }
    const email = normalizeEmail(rawEmail);
    set({
      syncUi: {
        ...get().syncUi,
        authBusy: 'resetRequest',
        error: null,
        message: null,
      },
    });
    try {
      await auth.requestPasswordReset(email);
      set({
        syncUi: {
          ...get().syncUi,
          authBusy: null,
          passwordResetEmail: email,
          error: null,
          message: `We sent a password reset code to ${email}.`,
        },
      });
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          authBusy: null,
          error:
            error instanceof SyncException
              ? error.message
              : 'Could not send a password reset code. Check your connection and try again.',
          message: null,
        },
      });
    }
  },

  async completeSyncPasswordReset(rawEmail, rawCode, newPassword) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || state.authBusy) return;
    const emailError = validateEmail(rawEmail);
    if (emailError) {
      set({ syncUi: { ...get().syncUi, error: emailError, message: null } });
      return;
    }
    const code = rawCode.trim();
    if (!code) {
      set({
        syncUi: {
          ...get().syncUi,
          error: 'Enter the recovery code from your email.',
          message: null,
        },
      });
      return;
    }
    const passwordError = validatePassword(newPassword);
    if (passwordError) {
      set({ syncUi: { ...get().syncUi, error: passwordError, message: null } });
      return;
    }
    const email = normalizeEmail(rawEmail);
    set({
      syncUi: {
        ...get().syncUi,
        authBusy: 'resetComplete',
        error: null,
        message: null,
      },
    });
    verifyInProgress = true;
    try {
      const user = await auth.completePasswordReset(email, code, newPassword);
      await get().handleSyncUser(user);
      set({
        syncUi: {
          ...get().syncUi,
          authBusy: null,
          passwordResetEmail: null,
          codeSent: false,
          pendingEmail: null,
          error: null,
          message: 'Password reset. You are signed in.',
        },
      });
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          authBusy: null,
          error:
            error instanceof SyncException
              ? error.message
              : 'Could not reset your password. Check your connection and try again.',
          message: null,
        },
      });
    } finally {
      verifyInProgress = false;
    }
  },

  async updateSyncPassword(newPassword) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.signedIn || state.accountBusy) {
      return false;
    }
    const passwordError = validatePassword(newPassword);
    if (passwordError) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: passwordError,
          accountMessage: null,
        },
      });
      return false;
    }
    set({
      syncUi: {
        ...get().syncUi,
        accountBusy: 'passwordUpdate',
        accountError: null,
        accountMessage: null,
      },
    });
    verifyInProgress = true;
    try {
      await auth.updatePassword(newPassword);
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          accountMessage: 'Password updated.',
        },
      });
      return true;
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          accountError:
            error instanceof SyncException
              ? error.message
              : 'Could not update your password. Try again.',
          accountMessage: null,
        },
      });
      return false;
    } finally {
      verifyInProgress = false;
    }
  },

  async changeSyncEmail(rawNewEmail) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.signedIn || state.accountBusy) {
      return false;
    }
    const emailError = validateEmail(rawNewEmail);
    if (emailError) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: emailError,
          accountMessage: null,
        },
      });
      return false;
    }
    const newEmail = normalizeEmail(rawNewEmail);
    if (state.email && newEmail === state.email.toLowerCase()) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: 'Use a different email address.',
          accountMessage: null,
        },
      });
      return false;
    }
    set({
      syncUi: {
        ...get().syncUi,
        accountBusy: 'emailChange',
        accountError: null,
        accountMessage: null,
      },
    });
    verifyInProgress = true;
    try {
      const step = await auth.changeEmail(newEmail);
      if (step.user && !step.pending) {
        await get().handleSyncUser(step.user);
        set({
          syncUi: {
            ...get().syncUi,
            accountBusy: null,
            pendingEmailChange: null,
            accountMessage: `Email changed to ${step.user.email}.`,
          },
        });
      } else {
        set({
          syncUi: {
            ...get().syncUi,
            accountBusy: null,
            pendingEmailChange: newEmail,
            accountMessage: `We sent a confirmation code to ${newEmail}. Enter the code to finish changing your email.`,
          },
        });
      }
      return true;
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          accountError:
            error instanceof SyncException
              ? error.message
              : 'Could not change your email. Try again.',
          accountMessage: null,
        },
      });
      return false;
    } finally {
      verifyInProgress = false;
    }
  },

  async confirmSyncEmailChange(rawCode) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.signedIn || state.accountBusy) {
      return false;
    }
    const pending = state.pendingEmailChange;
    if (!pending) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: 'Start an email change first.',
          accountMessage: null,
        },
      });
      return false;
    }
    const code = rawCode.trim();
    if (!code) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: 'Enter the confirmation code from your email.',
          accountMessage: null,
        },
      });
      return false;
    }
    set({
      syncUi: {
        ...get().syncUi,
        accountBusy: 'emailConfirm',
        accountError: null,
        accountMessage: null,
      },
    });
    verifyInProgress = true;
    try {
      const step = await auth.confirmEmailChange(pending, code);
      if (step.pending) {
        set({
          syncUi: {
            ...get().syncUi,
            accountBusy: null,
            accountMessage:
              'Code accepted. Enter the other confirmation code sent to your current or new email address.',
          },
        });
        return true;
      }
      if (!step.user) {
        set({
          syncUi: {
            ...get().syncUi,
            accountBusy: null,
            accountError: 'Could not confirm your email change. Try again.',
            accountMessage: null,
          },
        });
        return false;
      }
      await get().handleSyncUser(step.user);
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          pendingEmailChange: null,
          accountMessage: `Email changed to ${step.user.email}.`,
        },
      });
      return true;
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          accountError:
            error instanceof SyncException
              ? error.message
              : 'Could not confirm your email change. Try again.',
          accountMessage: null,
        },
      });
      return false;
    } finally {
      verifyInProgress = false;
    }
  },

  cancelSyncEmailChange() {
    set({
      syncUi: {
        ...get().syncUi,
        pendingEmailChange: null,
        accountError: null,
        accountMessage: null,
      },
    });
  },

  async refreshSyncProfile() {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.signedIn) {
      if (state.displayName || state.profileLoading) {
        set({
          syncUi: { ...get().syncUi, displayName: '', profileLoading: false },
        });
      }
      return;
    }
    set({ syncUi: { ...get().syncUi, profileLoading: true } });
    try {
      const name = await auth.getDisplayName();
      const email = get().syncUi.email ?? '';
      const fallback = email ? email.split('@')[0] : '';
      set({
        syncUi: {
          ...get().syncUi,
          profileLoading: false,
          displayName: name || fallback,
        },
      });
    } catch (error) {
      const email = get().syncUi.email ?? '';
      set({
        syncUi: {
          ...get().syncUi,
          profileLoading: false,
          displayName: get().syncUi.displayName || (email ? email.split('@')[0] : ''),
          accountError:
            error instanceof SyncException
              ? error.message
              : 'Could not load your profile. Try again.',
        },
      });
    }
  },

  async updateSyncDisplayName(rawDisplayName) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.signedIn || state.accountBusy) {
      return false;
    }
    const displayError = validateDisplayName(rawDisplayName);
    if (displayError) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: displayError,
          accountMessage: null,
        },
      });
      return false;
    }
    const displayName = normalizeDisplayName(rawDisplayName);
    set({
      syncUi: {
        ...get().syncUi,
        accountBusy: 'displayName',
        accountError: null,
        accountMessage: null,
      },
    });
    try {
      const saved = await auth.updateDisplayName(displayName);
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          displayName: saved,
          accountMessage: 'Display name saved.',
        },
      });
      return true;
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          accountError:
            error instanceof SyncException
              ? error.message
              : 'Could not save your display name. Try again.',
          accountMessage: null,
        },
      });
      return false;
    }
  },

  async refreshSyncAdminInvites() {
    const auth = syncAuth;
    const state = get().syncUi;
    if (
      !auth ||
      !state.configured ||
      !state.signedIn ||
      state.entitlement?.isAdmin !== true
    ) {
      set({
        syncUi: {
          ...get().syncUi,
          syncAdminLoading: false,
          syncAdminLoaded: false,
          syncAdminError: null,
          syncAdminAdmins: [],
          syncAdminInvites: [],
        },
      });
      return;
    }
    set({
      syncUi: {
        ...get().syncUi,
        syncAdminLoading: true,
        syncAdminError: null,
      },
    });
    try {
      const result = await auth.listSyncInvites();
      set({
        syncUi: {
          ...get().syncUi,
          syncAdminLoading: false,
          syncAdminLoaded: true,
          syncAdminError: null,
          syncAdminAdmins: result.admins,
          syncAdminInvites: result.invites,
        },
      });
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          syncAdminLoading: false,
          syncAdminLoaded: true,
          syncAdminError:
            error instanceof SyncException
              ? error.message
              : 'Could not load cloud-sync invites. Try again.',
        },
      });
    }
  },

  async addSyncInvite(rawEmail) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.signedIn) return false;
    if (state.entitlement?.isAdmin !== true) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: 'Only cloud-sync admins can manage invites.',
          accountMessage: null,
        },
      });
      return false;
    }
    if (state.accountBusy) return false;
    const email = normalizeInviteEmail(rawEmail);
    if (!email) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: 'Enter a valid email address.',
          accountMessage: null,
        },
      });
      return false;
    }
    set({
      syncUi: {
        ...get().syncUi,
        accountBusy: 'invites',
        accountError: null,
        accountMessage: null,
      },
    });
    try {
      await auth.addSyncInvite(email);
      await get().refreshSyncAdminInvites();
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          accountMessage: `Invited ${email}. They can now use cloud sync for free.`,
        },
      });
      return true;
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          accountError:
            error instanceof SyncException
              ? error.message
              : 'Could not add that invite. Try again.',
          accountMessage: null,
        },
      });
      return false;
    }
  },

  async revokeSyncInvite(email) {
    const auth = syncAuth;
    const state = get().syncUi;
    if (!auth || !state.configured || !state.signedIn) return false;
    if (state.entitlement?.isAdmin !== true) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: 'Only cloud-sync admins can manage invites.',
          accountMessage: null,
        },
      });
      return false;
    }
    if (state.accountBusy) return false;
    const normalized = normalizeInviteEmail(email);
    if (!normalized) {
      set({
        syncUi: {
          ...get().syncUi,
          accountError: 'Enter a valid email address.',
          accountMessage: null,
        },
      });
      return false;
    }
    set({
      syncUi: {
        ...get().syncUi,
        accountBusy: 'invites',
        accountError: null,
        accountMessage: null,
      },
    });
    try {
      await auth.revokeSyncInvite(normalized);
      await get().refreshSyncAdminInvites();
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          accountMessage: `Revoked invite for ${normalized}.`,
        },
      });
      return true;
    } catch (error) {
      set({
        syncUi: {
          ...get().syncUi,
          accountBusy: null,
          accountError:
            error instanceof SyncException
              ? error.message
              : 'Could not revoke that invite. Try again.',
          accountMessage: null,
        },
      });
      return false;
    }
  },

  clearAccountMessages() {
    set({
      syncUi: {
        ...get().syncUi,
        accountError: null,
        accountMessage: null,
      },
    });
  },

  async refreshRagUsage() {
    if (!canUseAsk(get()) || get().ragUi.usageLoading) return;
    set({ ragUi: { ...get().ragUi, usageLoading: true } });
    try {
      const usage = await getRagGateway().getUsage();
      set({
        ragUi: {
          ...get().ragUi,
          usageLoading: false,
          usage: usage ?? get().ragUi.usage,
        },
      });
    } catch (error) {
      if (error instanceof RagException && error.code === 'ask_required') {
        void get().refreshEntitlement({ silent: true });
      }
      set({ ragUi: { ...get().ragUi, usageLoading: false } });
    }
  },

  async indexDocumentForAsk(documentId) {
    if (!canUseAsk(get())) {
      get().toast('Goosh Ask is not active for this account.', { tone: 'error' });
      return;
    }
    const book =
      (await getDocument(documentId)) ??
      get().documents.find((item) => item.id === documentId);
    if (!book) return;
    const setBookState = async (state: RagBookIndexState) => {
      const documents = { ...get().ragUi.documents, [documentId]: state };
      set({ ragUi: { ...get().ragUi, documents } });
      await persistRagBooks(documents);
    };
    await setBookState({ status: 'queued', error: null });
    try {
      const chapters = await getChapters(documentId);
      const plan = await buildBookChunks(book, chapters);
      if (plan.chunks.length === 0) {
        await setBookState({
          status: 'error',
          error: 'This book has no extracted text on this device to index.',
        });
        get().toast('There is no extracted text to index for this book.', {
          tone: 'error',
        });
        return;
      }
      const gateway = getRagGateway();
      const total = plan.chunks.length;
      const batchSize = 100;
      let indexedAt: number | null = null;
      let skipped = false;
      for (let start = 0; start < total; start += batchSize) {
        await setBookState({ status: 'indexing', chunkCount: total });
        const batch = plan.chunks.slice(start, start + batchSize);
        const result = await gateway.ingestBook({
          bookId: book.id,
          bookHash: book.contentHash || book.id,
          title: book.title,
          contentHash: plan.contentHash,
          chunks: batch,
          totalChunks: total,
          reset: start === 0,
          final: start + batch.length >= total,
        });
        indexedAt = result.indexedAt ?? indexedAt;
        if (result.skipped) {
          skipped = true;
          break;
        }
      }
      await setBookState({
        status: 'indexed',
        chunkCount: total,
        indexedAt,
        error: null,
      });
      get().toast(
        skipped
          ? `“${book.title}” is already indexed for Ask.`
          : `Indexed “${book.title}” for Ask (${total} chunk${total === 1 ? '' : 's'}).`,
        { tone: 'success' },
      );
    } catch (error) {
      if (error instanceof RagException && error.code === 'ask_required') {
        void get().refreshEntitlement({ silent: true });
      }
      const message = ragErrorMessage(error);
      await setBookState({ status: 'error', error: message });
      get().toast(message, { tone: 'error' });
    }
  },

  async removeDocumentFromAsk(documentId, options) {
    const existing = get().ragUi.documents[documentId];
    if (!existing) return;
    try {
      await getRagGateway().deleteBookIndex(documentId);
      const documents = { ...get().ragUi.documents };
      delete documents[documentId];
      set({ ragUi: { ...get().ragUi, documents } });
      await persistRagBooks(documents);
      if (!options?.silent) {
        get().toast('Removed the book from the Ask index.', { tone: 'success' });
      }
    } catch (error) {
      const message = ragErrorMessage(error);
      const documents = {
        ...get().ragUi.documents,
        [documentId]: { ...existing, status: 'error' as const, error: message },
      };
      set({ ragUi: { ...get().ragUi, documents } });
      await persistRagBooks(documents);
      get().toast(
        options?.silent
          ? 'Could not remove this book from the Ask index. Try again from Ask.'
          : message,
        { tone: 'error' },
      );
    }
  },

  setRagSearchQuery(query) {
    set({ ragUi: { ...get().ragUi, searchQuery: query, searchError: null } });
  },

  async searchLibraryRag(rawQuery) {
    if (!canUseAsk(get())) return;
    const query = (rawQuery ?? get().ragUi.searchQuery).trim();
    if (!query) {
      set({
        ragUi: {
          ...get().ragUi,
          searchError: 'Enter a word or phrase to search your indexed documents.',
        },
      });
      return;
    }
    set({
      ragUi: {
        ...get().ragUi,
        searchQuery: query,
        searching: true,
        searchError: null,
      },
    });
    try {
      const response = await getRagGateway().search({ query });
      set({
        ragUi: {
          ...get().ragUi,
          searching: false,
          results: response.results,
          usage: response.usage ?? get().ragUi.usage,
        },
      });
    } catch (error) {
      if (error instanceof RagException && error.code === 'ask_required') {
        void get().refreshEntitlement({ silent: true });
      }
      set({
        ragUi: {
          ...get().ragUi,
          searching: false,
          searchError: ragErrorMessage(error),
          usage:
            (error instanceof RagException ? error.usage : null) ??
            get().ragUi.usage,
        },
      });
    }
  },

  setRagQuestion(question) {
    set({ ragUi: { ...get().ragUi, question, askError: null } });
  },

  async askLibraryRag(rawQuestion) {
    if (!canUseAsk(get())) return;
    const question = (rawQuestion ?? get().ragUi.question).trim();
    if (!question) {
      set({
        ragUi: {
          ...get().ragUi,
          askError: 'Enter a question about your indexed documents.',
        },
      });
      return;
    }
    set({
      ragUi: {
        ...get().ragUi,
        question,
        asking: true,
        askError: null,
      },
    });
    try {
      const answer = await getRagGateway().ask({ question });
      set({
        ragUi: {
          ...get().ragUi,
          asking: false,
          answer,
          usage: answer.usage ?? get().ragUi.usage,
        },
      });
    } catch (error) {
      if (error instanceof RagException && error.code === 'ask_required') {
        void get().refreshEntitlement({ silent: true });
      }
      set({
        ragUi: {
          ...get().ragUi,
          asking: false,
          askError: ragErrorMessage(error),
          usage:
            (error instanceof RagException ? error.usage : null) ??
            get().ragUi.usage,
        },
      });
    }
  },

  async refreshCloudKnowledgeStatus() {
    const ui = get();
    const availability = cloudAvailabilityFor(ui.syncUi);
    if (!availability.available) {
      set({
        cloudUi: {
          ...ui.cloudUi,
          workspaceId: null,
          statusLoading: false,
          statusError: null,
          documents: {},
          index: null,
          usage: null,
        },
      });
      return;
    }
    if (ui.cloudUi.statusLoading) return;
    set({
      cloudUi: { ...ui.cloudUi, statusLoading: true, statusError: null },
    });
    try {
      const gateway = getCloudKnowledgeGateway();
      const workspaceId =
        cloudWorkspaceId ??
        (cloudWorkspaceId = await gateway.ensureWorkspace());
      const status = await gateway.status(workspaceId);
      const documents: Record<string, CloudDocumentState> = {};
      for (const document of status.documents) {
        documents[document.documentHash] = document;
      }
      set({
        cloudUi: {
          ...get().cloudUi,
          workspaceId,
          statusLoading: false,
          statusError: null,
          documents,
          index: status.index ?? get().cloudUi.index,
          usage: status.usage ?? get().cloudUi.usage,
        },
      });
    } catch (error) {
      if (error instanceof CloudKnowledgeException && error.code === 'ask_required') {
        void get().refreshEntitlement({ silent: true });
      }
      set({
        cloudUi: {
          ...get().cloudUi,
          statusLoading: false,
          statusError: cloudKnowledgeErrorMessage(error),
        },
      });
    }
  },

  async indexDocumentForCloud(documentId) {
    const ui = get();
    const availability = cloudAvailabilityFor(ui.syncUi);
    if (!availability.available) {
      ui.toast(availability.message, { tone: 'error' });
      return;
    }
    if (ui.cloudUi.busyDocumentId) return;
    const document =
      (await getDocument(documentId)) ??
      ui.documents.find((item) => item.id === documentId);
    if (!document) return;
    const documentHash = cloudDocumentHash(document);
    const existing = ui.cloudUi.documents[documentHash];
    const baseState: CloudDocumentState = {
      documentHash,
      format: document.format,
      title: document.title,
      author: document.author,
      tags: [...(document.tags ?? [])],
      status: 'pending',
      enabled: true,
      chunkCount: existing?.chunkCount ?? 0,
      consentedAt: Date.now(),
      indexedAt: existing?.indexedAt ?? null,
      error: null,
    };
    const setDocumentState = (state: CloudDocumentState) => {
      set({
        cloudUi: {
          ...get().cloudUi,
          documents: { ...get().cloudUi.documents, [documentHash]: state },
        },
      });
    };
    set({
      cloudUi: {
        ...get().cloudUi,
        busyDocumentId: documentId,
      },
    });
    setDocumentState(baseState);
    try {
      const chapters = await getChapters(documentId);
      const gateway = getCloudKnowledgeGateway();
      const workspaceId =
        cloudWorkspaceId ??
        (cloudWorkspaceId = await gateway.ensureWorkspace());
      const request = await buildCloudIngestRequest(
        document,
        chapters,
        workspaceId,
      );
      if (!request) {
        const message =
          'This document has no extracted text on this device to index. Open or import it here first.';
        setDocumentState({ ...baseState, status: 'error', error: message });
        get().toast(message, { tone: 'error' });
        return;
      }
      setDocumentState({ ...baseState, status: 'indexing' });
      const result = await gateway.ingest(request);
      const nextDocument: CloudDocumentState = result.document ?? {
        ...baseState,
        status: result.status === 'indexed' ? 'indexed' : 'indexing',
        enabled: true,
        chunkCount: result.chunkCount,
        consentedAt: baseState.consentedAt,
        indexedAt: result.indexedAt ?? Date.now(),
        error: null,
      };
      setDocumentState(nextDocument);
      set({
        cloudUi: {
          ...get().cloudUi,
          busyDocumentId: null,
          index: result.index ?? get().cloudUi.index,
        },
      });
      get().toast(
        result.skipped
          ? `“${document.title}” is already indexed for Cloud Graph RAG.`
          : `Indexed “${document.title}” for Cloud Graph RAG (${result.chunkCount} chunk${result.chunkCount === 1 ? '' : 's'}).`,
        { tone: 'success' },
      );
      void get().refreshCloudKnowledgeStatus();
    } catch (error) {
      if (error instanceof CloudKnowledgeException && error.code === 'ask_required') {
        void get().refreshEntitlement({ silent: true });
      }
      const message = cloudKnowledgeErrorMessage(error);
      setDocumentState({ ...baseState, status: 'error', error: message });
      set({ cloudUi: { ...get().cloudUi, busyDocumentId: null } });
      get().toast(message, { tone: 'error' });
    }
  },

  async removeDocumentFromCloud(documentId) {
    const ui = get();
    const availability = cloudAvailabilityFor(ui.syncUi);
    if (!availability.available) return;
    const document =
      ui.documents.find((item) => item.id === documentId) ??
      (await getDocument(documentId));
    if (!document) return;
    const documentHash = cloudDocumentHash(document);
    set({ cloudUi: { ...get().cloudUi, busyDocumentId: documentId } });
    try {
      const gateway = getCloudKnowledgeGateway();
      const workspaceId =
        cloudWorkspaceId ??
        (cloudWorkspaceId = await gateway.ensureWorkspace());
      await gateway.remove(workspaceId, documentHash);
      const documents = { ...get().cloudUi.documents };
      delete documents[documentHash];
      set({
        cloudUi: {
          ...get().cloudUi,
          busyDocumentId: null,
          documents,
        },
      });
      get().toast(`Removed “${document.title}” from the cloud index.`, {
        tone: 'success',
      });
    } catch (error) {
      if (error instanceof CloudKnowledgeException && error.code === 'ask_required') {
        void get().refreshEntitlement({ silent: true });
      }
      const message = cloudKnowledgeErrorMessage(error);
      const existing = get().cloudUi.documents[documentHash];
      set({
        cloudUi: {
          ...get().cloudUi,
          busyDocumentId: null,
          documents: existing
            ? {
                ...get().cloudUi.documents,
                [documentHash]: { ...existing, status: 'error', error: message },
              }
            : get().cloudUi.documents,
        },
      });
      get().toast(message, { tone: 'error' });
    }
  },

  setCloudRetrieveMode(mode) {
    set({ cloudUi: { ...get().cloudUi, mode } });
  },

  setCloudSearchMode(searchMode) {
    set({ cloudUi: { ...get().cloudUi, searchMode, retrieveError: null } });
  },

  setCloudQuery(query) {
    set({ cloudUi: { ...get().cloudUi, query, retrieveError: null } });
  },

  async retrieveCloud(rawQuery, filters) {
    const ui = get();
    const availability = cloudAvailabilityFor(ui.syncUi);
    if (!availability.available) {
      set({
        cloudUi: {
          ...ui.cloudUi,
          retrieveError: availability.message,
          retrieveResult: null,
        },
      });
      return;
    }
    if (ui.syncUi.offline) {
      set({
        cloudUi: {
          ...ui.cloudUi,
          retrieveError:
            'You’re offline. Local retrieval still works on this device; cloud Graph RAG resumes when you reconnect.',
          retrieveResult: null,
        },
      });
      return;
    }
    const query = (rawQuery ?? ui.cloudUi.query).trim();
    if (!query) {
      set({
        cloudUi: {
          ...ui.cloudUi,
          retrieveError: 'Enter a word, question, or topic to retrieve from the cloud index.',
        },
      });
      return;
    }
    if (ui.cloudUi.retrieving) return;
    set({
      cloudUi: {
        ...ui.cloudUi,
        query,
        retrieving: true,
        retrieveError: null,
        answer: null,
        askError: null,
      },
    });
    try {
      const gateway = getCloudKnowledgeGateway();
      const workspaceId =
        cloudWorkspaceId ??
        (cloudWorkspaceId = await gateway.ensureWorkspace());
      const response = await gateway.retrieve({
        workspaceId,
        query,
        mode: ui.cloudUi.searchMode,
        limit: 10,
        filters: cloudFiltersFor(ui, filters),
      });
      set({
        cloudUi: {
          ...get().cloudUi,
          retrieving: false,
          retrieveError: null,
          retrieveResult: response,
          workspaceId,
          index: response.index ?? get().cloudUi.index,
          usage: response.usage ?? get().cloudUi.usage,
        },
      });
    } catch (error) {
      if (error instanceof CloudKnowledgeException && error.code === 'ask_required') {
        void get().refreshEntitlement({ silent: true });
      }
      const usage =
        error instanceof CloudKnowledgeException && error.usage
          ? error.usage
          : null;
      set({
        cloudUi: {
          ...get().cloudUi,
          retrieving: false,
          retrieveError: cloudKnowledgeErrorMessage(error),
          usage: usage ?? get().cloudUi.usage,
        },
      });
    }
  },

  clearCloudRetrieve() {
    set({
      cloudUi: {
        ...get().cloudUi,
        query: '',
        retrieveResult: null,
        retrieveError: null,
        answer: null,
        askError: null,
      },
    });
  },

  setCloudQuestion(question) {
    set({ cloudUi: { ...get().cloudUi, question, askError: null } });
  },

  async askCloud(rawQuestion, filters) {
    const ui = get();
    const availability = cloudAvailabilityFor(ui.syncUi);
    if (!availability.available) {
      set({
        cloudUi: { ...ui.cloudUi, askError: availability.message, answer: null },
      });
      return;
    }
    if (ui.syncUi.offline) {
      set({
        cloudUi: {
          ...ui.cloudUi,
          askError:
            'You’re offline. Local retrieval still works; cloud cited Ask resumes when you reconnect.',
          answer: null,
        },
      });
      return;
    }
    const question = (rawQuestion ?? ui.cloudUi.question).trim();
    if (!question) {
      set({
        cloudUi: {
          ...ui.cloudUi,
          askError: 'Enter a question about your cloud-indexed documents.',
        },
      });
      return;
    }
    if (ui.cloudUi.asking) return;
    set({
      cloudUi: {
        ...ui.cloudUi,
        question,
        asking: true,
        askError: null,
        answer: null,
      },
    });
    try {
      const gateway = getCloudKnowledgeGateway();
      const workspaceId =
        cloudWorkspaceId ??
        (cloudWorkspaceId = await gateway.ensureWorkspace());
      const answer = await gateway.ask({
        workspaceId,
        question,
        mode: ui.cloudUi.searchMode,
        filters: cloudFiltersFor(ui, filters),
      });
      set({
        cloudUi: {
          ...get().cloudUi,
          asking: false,
          askError: null,
          answer,
          workspaceId,
          usage: answer.usage ?? get().cloudUi.usage,
          index: answer.index ?? get().cloudUi.index,
        },
      });
    } catch (error) {
      if (error instanceof CloudKnowledgeException && error.code === 'ask_required') {
        void get().refreshEntitlement({ silent: true });
      }
      const usage =
        error instanceof CloudKnowledgeException && error.usage
          ? error.usage
          : null;
      set({
        cloudUi: {
          ...get().cloudUi,
          asking: false,
          askError: cloudKnowledgeErrorMessage(error),
          usage: usage ?? get().cloudUi.usage,
        },
      });
    }
  },

  clearCloudAnswer() {
    set({
      cloudUi: { ...get().cloudUi, answer: null, askError: null },
    });
  },

  async refreshPendingChanges() {
    try {
      const pending = await computePendingChanges();
      set({ syncUi: { ...get().syncUi, pendingChanges: pending } });
    } catch {
      // Ignore pending-count failures.
    }
  },

  noteLocalMutation() {
    void get().refreshPendingChanges();
    if (!get().syncUi.configured || !get().syncUi.signedIn) return;
    if (syncDebounce) clearTimeout(syncDebounce);
    syncDebounce = setTimeout(() => {
      syncDebounce = null;
      void get().syncNow();
    }, 3000);
  },

  toast(message, options = {}) {
    const toast: Toast = {
      id: newId('toast'),
      message,
      actionLabel: options.actionLabel,
      onAction: options.onAction,
      tone: options.tone ?? 'default',
      durationMs: options.durationMs ?? 5000,
    };
    set({ toasts: [...get().toasts.slice(-3), toast] });
  },

  dismissToast(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
}));

// Keep the old helper import referenced for tests and text-filter previews.
export const buildUnitsForBook = buildNarrationUnits;

function disposeSyncRuntime(): void {
  if (syncDebounce) {
    clearTimeout(syncDebounce);
    syncDebounce = null;
  }
  syncPoller?.stop();
  syncPoller = null;
  if (syncAuthUnsubscribe) {
    syncAuthUnsubscribe();
    syncAuthUnsubscribe = null;
  }
}

// AbortController cleanup for tests / hot reload.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    currentAbort?.abort();
    if (engineInstance) {
      engineInstance.stop();
    }
    disposeSyncRuntime();
  });
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disposeSyncRuntime();
  });
}
