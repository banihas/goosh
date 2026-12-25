import type {
  Collection,
  CollectionDocument,
  Document,
  DocumentFormat,
  Figure,
  StoredChapter,
} from '../../types';

export const PUBLISH_SITE_VERSION = 1;
export const DEFAULT_SITE_TITLE = 'My knowledge site';
export const DEFAULT_SITE_DESCRIPTION =
  'A self-contained static site of selected notes and documents.';

export interface StaticSiteBuildOptions {
  siteTitle?: string;
  description?: string;
  /** Per-image cap; default 5 MiB. */
  maxAssetBytes?: number;
  /** Whole-export media cap; default 24 MiB. */
  maxTotalAssetBytes?: number;
  /** Media referenced by one document; default 60. */
  maxAssetsPerDocument?: number;
  /** Total unique media files; default 300. */
  maxAssets?: number;
}

/**
 * Everything the pure builder needs. Only documents listed in
 * `selectedDocumentIds` are read for content; the rest of `documents` is used
 * solely to distinguish missing/deleted IDs from unselected ones.
 */
export interface StaticSiteSharedNote {
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  markdown: string;
  updatedAt: number;
}

export interface StaticSiteInput {
  selectedDocumentIds: string[];
  selectedCollectionIds?: string[];
  /** Selected accessible shared notes (static export only; never personal data). */
  selectedSharedNoteIds?: string[];
  sharedNotes?: StaticSiteSharedNote[];
  documents: Document[];
  /** Loaded chapters keyed by document id (Markdown notes derive from content). */
  chapters?: Record<string, StoredChapter[]> | Map<string, StoredChapter[]>;
  /** Loaded figures keyed by document id. */
  figures?: Record<string, Figure[]> | Map<string, Figure[]>;
  collections?: Collection[];
  collectionDocuments?: CollectionDocument[];
  options?: StaticSiteBuildOptions;
}

export type StaticSiteWarningCode =
  | 'duplicate-selection'
  | 'missing-document'
  | 'deleted-document'
  | 'missing-collection'
  | 'missing-chapters'
  | 'empty-document'
  | 'empty-collection'
  | 'missing-shared-note'
  | 'missing-image'
  | 'asset-invalid'
  | 'asset-too-large'
  | 'asset-limit'
  | 'remote-image-skipped'
  | 'embedded-image-skipped';

export interface StaticSiteWarning {
  code: StaticSiteWarningCode;
  message: string;
  /** Exported page path when the warning belongs to a page. */
  pagePath?: string;
  /** Title/user-facing label of the affected selection, never a secret. */
  itemTitle?: string;
}

export interface StaticSiteAsset {
  path: string;
  mediaType: string;
  bytes: number;
  sha256: string;
  references: number;
}

export type StaticSitePageKind =
  | 'home'
  | 'document'
  | 'note'
  | 'shared'
  | 'tag'
  | 'collection'
  | 'search'
  | 'not-found';

export interface StaticSiteManifestPage {
  path: string;
  title: string;
  kind: StaticSitePageKind;
  format?: DocumentFormat;
  tags?: string[];
  collections?: string[];
  wordCount?: number;
  /** Shared-note pages are labeled with their workspace. */
  workspaceName?: string;
}

export interface StaticSiteManifestTag {
  name: string;
  normalized: string;
  path: string;
  count: number;
}

export interface StaticSiteManifestCollection {
  name: string;
  path: string;
  selectedCount: number;
}

export interface StaticSiteManifestFile {
  path: string;
  bytes: number;
  mediaType: string;
}

export interface StaticSiteManifest {
  version: number;
  generator: 'goosh-static-export';
  title: string;
  description: string;
  pages: StaticSiteManifestPage[];
  tags: StaticSiteManifestTag[];
  collections: StaticSiteManifestCollection[];
  assets: StaticSiteAsset[];
  files: StaticSiteManifestFile[];
}

export interface StaticSiteStats {
  fileCount: number;
  totalBytes: number;
  pageCount: number;
  documentCount: number;
  noteCount: number;
  sharedNoteCount: number;
  tagCount: number;
  collectionCount: number;
  assetCount: number;
  assetBytes: number;
  searchEntries: number;
  searchChunks: number;
  wordCount: number;
}

export interface StaticSite {
  /** Relative POSIX path -> bytes. Deterministic insertion order. */
  files: Map<string, Uint8Array>;
  manifest: StaticSiteManifest;
  stats: StaticSiteStats;
  warnings: StaticSiteWarning[];
}

export type StaticSiteBuildErrorCode =
  | 'empty-selection'
  | 'no-valid-selection';

export class StaticSiteBuildError extends Error {
  readonly code: StaticSiteBuildErrorCode;

  constructor(code: StaticSiteBuildErrorCode, message: string) {
    super(message);
    this.name = 'StaticSiteBuildError';
    this.code = code;
  }
}

/** One entry written to assets/search-index.js. */
export interface SiteSearchChunk {
  /** Anchor id on the page, without `#`. */
  a: string;
  /** Nearest heading text. */
  h: string;
  /** Plain text of the chunk. */
  t: string;
}

export interface SiteSearchEntry {
  /** Root-relative page URL (safe relative link from search.html). */
  u: string;
  /** Page title. */
  t: string;
  /** Short description. */
  d: string;
  /** Effective tags. */
  g: string[];
  /** Format label. */
  k: string;
  /** Text chunks with stable anchors. */
  c: SiteSearchChunk[];
}

export interface SiteSearchIndex {
  version: number;
  entries: SiteSearchEntry[];
}
