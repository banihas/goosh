import type {
  Collection,
  CollectionDocument,
  Figure,
  StoredChapter,
} from '../../types';
import type { Document } from '../../types';
import {
  getChapters,
  getDocument,
  getFigures,
  listCollectionDocuments,
  listCollections,
  listDocuments,
} from '../storage';
import type { StaticSiteInput, StaticSiteSharedNote } from './types';

export interface LoadStaticSiteInputOptions {
  selectedDocumentIds: string[];
  selectedCollectionIds?: string[];
  selectedSharedNoteIds?: string[];
  sharedNotes?: StaticSiteSharedNote[];
  siteTitle?: string;
  description?: string;
  /** Library metadata already in memory; loaded from storage when omitted. */
  documents?: Document[];
  collections?: Collection[];
  collectionDocuments?: CollectionDocument[];
  maxAssetBytes?: number;
  maxTotalAssetBytes?: number;
  maxAssetsPerDocument?: number;
  maxAssets?: number;
  onProgress?: (loaded: number, total: number) => void;
}

/**
 * Loads only the selected local data needed to build an export: document
 * metadata from the library index plus chapters (non-Markdown) and figures for
 * selected documents. Unselected documents' chapters/figures are never read.
 * No network calls are made.
 */
export async function loadStaticSiteInput(
  options: LoadStaticSiteInputOptions,
): Promise<StaticSiteInput> {
  const [documents, collections, collectionDocuments] = await Promise.all([
    options.documents ? Promise.resolve(options.documents) : listDocuments(),
    options.collections ? Promise.resolve(options.collections) : listCollections(),
    options.collectionDocuments
      ? Promise.resolve(options.collectionDocuments)
      : listCollectionDocuments(),
  ]);

  const selectedIds = [...new Set(options.selectedDocumentIds)];
  const selectedSet = new Set(selectedIds);
  const selectedDocs = documents.filter(
    (document) =>
      selectedSet.has(document.id) && (document.deletedAt ?? null) === null,
  );

  const chapters: Record<string, StoredChapter[]> = {};
  const figures: Record<string, Figure[]> = {};
  const fullSelected = new Map<string, Document>();
  let loaded = 0;
  for (const document of selectedDocs) {
    const needsSource =
      document.format === 'markdown' && document.content === undefined;
    const [documentChapters, documentFigures, sourceDocument] = await Promise.all([
      document.format === 'markdown'
        ? Promise.resolve([] as StoredChapter[])
        : getChapters(document.id),
      getFigures(document.id),
      needsSource ? getDocument(document.id) : Promise.resolve(undefined),
    ]);
    if (document.format !== 'markdown') chapters[document.id] = documentChapters;
    figures[document.id] = documentFigures;
    if (sourceDocument) {
      fullSelected.set(document.id, sourceDocument);
    }
    loaded += 1;
    options.onProgress?.(loaded, selectedDocs.length);
  }

  const mergedDocuments = fullSelected.size
    ? documents.map((document) => fullSelected.get(document.id) ?? document)
    : documents;

  return {
    selectedDocumentIds: options.selectedDocumentIds,
    selectedCollectionIds: options.selectedCollectionIds ?? [],
    selectedSharedNoteIds: options.selectedSharedNoteIds ?? [],
    sharedNotes: options.sharedNotes ?? [],
    documents: mergedDocuments,
    chapters,
    figures,
    collections,
    collectionDocuments,
    options: {
      siteTitle: options.siteTitle,
      description: options.description,
      maxAssetBytes: options.maxAssetBytes,
      maxTotalAssetBytes: options.maxTotalAssetBytes,
      maxAssetsPerDocument: options.maxAssetsPerDocument,
      maxAssets: options.maxAssets,
    },
  };
}
