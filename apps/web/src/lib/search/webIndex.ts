import MiniSearch, { type SearchResult } from 'minisearch';
import {
  SEARCH_INDEX_VERSION,
  DEFAULT_SEARCH_LIMIT,
  emptySearchResponse,
  type ParsedSearchQuery,
  type SearchFilters,
  type SearchOptions,
  type SearchQueryTerm,
  type SearchResponse,
  type SearchResultItem,
} from './types';
import {
  buildSearchSnippet,
  clampSearchLimit,
  filterMatchesDocument,
  findTermMatches,
  noteHref,
  normalizeFilterValue,
  parseSearchQuery,
  readerHref,
  resultHrefFor,
  sortAndLimitItems,
  tokenizeSearchTextWithOffsets,
  type SearchToken,
} from './query';
import {
  getSearchIndexStatus,
  setSearchIndexStatus,
  searchStatusError,
} from './status';
import { deriveNoteChapters } from '../notes';
import { effectiveDocumentTags } from '../knowledge/tags';
import {
  getChapters,
  getDocument,
  listCollectionDocuments,
  listCollections,
  listDocuments,
  openGooshDb,
} from '../storage';
import type { Document, DocumentFormat, StoredChapter } from '../../types';

const STORE_NAME = 'searchIndex';
const RECORD_KEY = 'library';

interface IndexedParagraph {
  id: string;
  chapterId: string;
  chapterTitle: string;
  orderIndex: number;
  text: string;
}

interface PersistedIndexedDocument {
  id: string;
  format: DocumentFormat;
  title: string;
  tags: string[];
  collections: string[];
  description: string;
  updatedAt: number;
  collectionKey: string;
  paragraphs: IndexedParagraph[];
}

interface RuntimeIndexedDocument
  extends Omit<PersistedIndexedDocument, 'paragraphs'> {
  paragraphs: IndexedParagraph[];
  paragraphMap: Map<string, IndexedParagraph>;
}

interface PersistedSearchIndexRecord {
  key: string;
  version: number;
  builtAt: number;
  miniSearch: unknown;
  documents: PersistedIndexedDocument[];
}

interface SearchRecord {
  id: string;
  documentId: string;
  kind: 'document' | 'paragraph';
  paragraphId: string;
  title: string;
  chapterTitle: string;
  tags: string;
  collection: string;
  format: string;
  text: string;
}

type IndexedHit = SearchResult & {
  documentId: string;
  kind: 'document' | 'paragraph';
  paragraphId: string;
};

function miniSearchOptions() {
  return {
    idField: 'id',
    fields: ['title', 'chapterTitle', 'tags', 'collection', 'format', 'text'],
    storeFields: ['documentId', 'kind', 'paragraphId'],
    tokenize: (text: string) => tokenizeSearchTextWithOffsets(text).map((token) => token.value),
    processTerm: (term: string) => term,
    searchOptions: {
      prefix: true,
      combineWith: 'AND' as const,
      fields: ['title', 'chapterTitle', 'tags', 'collection', 'format', 'text'],
      boost: {
        title: 2.5,
        chapterTitle: 1.5,
        tags: 1.5,
        collection: 0.6,
        format: 0.2,
        text: 1,
      },
    },
  };
}

function createMiniSearch(): MiniSearch<SearchRecord> {
  return new MiniSearch<SearchRecord>(miniSearchOptions());
}

function docRecordId(documentId: string): string {
  return `d\u0000${documentId}`;
}

function paragraphRecordId(documentId: string, paragraphId: string): string {
  return `p\u0000${documentId}\u0000${paragraphId}`;
}

let mini: MiniSearch<SearchRecord> | null = null;
let indexedDocuments = new Map<string, RuntimeIndexedDocument>();
let startup: Promise<void> | null = null;
let operationChain: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = operationChain.then(task, task);
  operationChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function yieldToUi(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

function deriveCollectionNames(
  document: Document,
  membership: Map<string, string[]>,
): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (name: string | null | undefined) => {
    if (!name) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    const key = normalizeFilterValue(trimmed);
    if (!key || seen.has(key)) return;
    seen.add(key);
    names.push(trimmed);
  };
  add(document.collection ?? null);
  for (const name of membership.get(document.id) ?? []) add(name);
  return names;
}

async function collectionMembership(): Promise<Map<string, string[]>> {
  const [collections, members] = await Promise.all([
    listCollections(),
    listCollectionDocuments(),
  ]);
  const names = new Map(collections.map((collection) => [collection.id, collection.name]));
  const byDocument = new Map<string, string[]>();
  for (const member of members) {
    const name = names.get(member.collectionId);
    if (!name) continue;
    const list = byDocument.get(member.documentId) ?? [];
    list.push(name);
    byDocument.set(member.documentId, list);
  }
  return byDocument;
}

function collectionKeyFor(collections: string[]): string {
  return collections
    .map((name) => normalizeFilterValue(name))
    .filter(Boolean)
    .sort()
    .join('|');
}

async function buildIndexedDocument(
  document: Document,
  membership: Map<string, string[]>,
  chapters?: StoredChapter[],
): Promise<RuntimeIndexedDocument> {
  const loadedChapters =
    chapters ??
    (document.format === 'markdown'
      ? deriveNoteChapters(
          document.id,
          document.content ?? '',
          document.title || 'Note',
        )
      : await getChapters(document.id));
  const paragraphs: IndexedParagraph[] = [];
  for (const chapter of loadedChapters) {
    for (const paragraph of chapter.paragraphs) {
      if (paragraph.kind === 'pagePlaceholder') continue;
      if (!paragraph.text || !paragraph.text.trim()) continue;
      paragraphs.push({
        id: paragraph.id,
        chapterId: paragraph.chapterId || chapter.id,
        chapterTitle: chapter.title ?? '',
        orderIndex: paragraph.orderIndex,
        text: paragraph.text,
      });
    }
  }
  paragraphs.sort((a, b) => a.orderIndex - b.orderIndex);
  const collections = deriveCollectionNames(document, membership);
  const map = new Map(paragraphs.map((paragraph) => [paragraph.id, paragraph]));
  return {
    id: document.id,
    format: document.format ?? 'pdf',
    title: document.title ?? '',
    tags: effectiveDocumentTags(document),
    collections,
    description: document.description ?? '',
    updatedAt: document.updatedAt ?? document.createdAt ?? 0,
    collectionKey: collectionKeyFor(collections),
    paragraphs,
    paragraphMap: map,
  };
}

function recordsForDocument(document: RuntimeIndexedDocument): SearchRecord[] {
  const shared = {
    documentId: document.id,
    title: document.title,
    tags: document.tags.join(' '),
    collection: document.collections.join(' '),
    format: document.format,
  };
  const records: SearchRecord[] = [
    {
      ...shared,
      id: docRecordId(document.id),
      kind: 'document',
      paragraphId: '',
      chapterTitle: '',
      text: '',
    },
  ];
  for (const paragraph of document.paragraphs) {
    records.push({
      ...shared,
      id: paragraphRecordId(document.id, paragraph.id),
      kind: 'paragraph',
      paragraphId: paragraph.id,
      chapterTitle: paragraph.chapterTitle,
      text: paragraph.text,
    });
  }
  return records;
}

function discardDocument(index: MiniSearch<SearchRecord>, documentId: string): void {
  index.discard(docRecordId(documentId));
  const existing = indexedDocuments.get(documentId);
  if (!existing) return;
  for (const paragraph of existing.paragraphs) {
    index.discard(paragraphRecordId(documentId, paragraph.id));
  }
}

function toPersistedDocument(document: RuntimeIndexedDocument): PersistedIndexedDocument {
  const { paragraphMap: _paragraphMap, ...rest } = document;
  return rest;
}

function serializeDocuments(): PersistedIndexedDocument[] {
  return [...indexedDocuments.values()].map(toPersistedDocument);
}

function hydrateDocument(document: PersistedIndexedDocument): RuntimeIndexedDocument {
  const paragraphs = Array.isArray(document.paragraphs) ? document.paragraphs : [];
  return {
    ...document,
    tags: Array.isArray(document.tags) ? document.tags : [],
    collections: Array.isArray(document.collections) ? document.collections : [],
    paragraphs,
    paragraphMap: new Map(paragraphs.map((paragraph) => [paragraph.id, paragraph])),
  };
}

function validPersistedRecord(
  record: unknown,
): record is PersistedSearchIndexRecord {
  if (!record || typeof record !== 'object') return false;
  const candidate = record as Partial<PersistedSearchIndexRecord>;
  return (
    candidate.version === SEARCH_INDEX_VERSION &&
    typeof candidate.miniSearch === 'object' &&
    candidate.miniSearch !== null &&
    Array.isArray(candidate.documents)
  );
}

async function persistUnlocked(): Promise<boolean> {
  if (!mini) return false;
  try {
    const db = await openGooshDb();
    const record: PersistedSearchIndexRecord = {
      key: RECORD_KEY,
      version: SEARCH_INDEX_VERSION,
      builtAt: Date.now(),
      miniSearch: mini.toJSON(),
      documents: serializeDocuments(),
    };
    await db.put(STORE_NAME, record);
    return true;
  } catch (error) {
    console.warn('Could not persist the local search index', error);
    setSearchIndexStatus({
      state: 'error',
      error: searchStatusError(error),
      indexedDocuments: indexedDocuments.size,
    });
    return false;
  }
}

function publishReadyStatus(): void {
  setSearchIndexStatus({
    state: 'ready',
    indexedDocuments: indexedDocuments.size,
    totalDocuments: indexedDocuments.size,
    progress: 1,
    version: SEARCH_INDEX_VERSION,
    error: null,
  });
}

function replaceInMemoryIndex(
  nextMini: MiniSearch<SearchRecord>,
  nextDocs: Map<string, RuntimeIndexedDocument>,
): void {
  mini = nextMini;
  indexedDocuments = nextDocs;
}

function addDocumentToIndex(
  index: MiniSearch<SearchRecord>,
  document: RuntimeIndexedDocument,
): void {
  index.addAll(recordsForDocument(document));
}

async function reconcileLiveDocumentsUnlocked(): Promise<boolean> {
  if (!mini) return false;
  const [liveDocuments, membership] = await Promise.all([
    listDocuments(),
    collectionMembership(),
  ]);
  const liveById = new Map(liveDocuments.map((document) => [document.id, document]));
  let changed = false;

  for (const id of [...indexedDocuments.keys()]) {
    if (!liveById.has(id)) {
      discardDocument(mini, id);
      indexedDocuments.delete(id);
      changed = true;
    }
  }

  for (const document of liveDocuments) {
    const existing = indexedDocuments.get(document.id);
    const quickCollections = deriveCollectionNames(document, membership);
    const quickCollectionKey = collectionKeyFor(quickCollections);
    if (
      existing &&
      existing.updatedAt === (document.updatedAt ?? document.createdAt ?? 0) &&
      existing.title === (document.title ?? '') &&
      existing.format === (document.format ?? 'pdf') &&
      existing.collectionKey === quickCollectionKey &&
      existing.tags.join('\u0000') === effectiveDocumentTags(document).join('\u0000')
    ) {
      continue;
    }
    if (existing) {
      discardDocument(mini, document.id);
      indexedDocuments.delete(document.id);
    }
    const built = await buildIndexedDocument(document, membership);
    addDocumentToIndex(mini, built);
    indexedDocuments.set(document.id, built);
    changed = true;
  }
  return changed;
}

async function rebuildUnlocked(): Promise<void> {
  setSearchIndexStatus({
    state: 'indexing',
    progress: 0,
    error: null,
    version: SEARCH_INDEX_VERSION,
  });
  try {
    const [liveDocuments, membership] = await Promise.all([
      listDocuments(),
      collectionMembership(),
    ]);
    const nextMini = createMiniSearch();
    const nextDocs = new Map<string, RuntimeIndexedDocument>();
    let processed = 0;
    for (const document of liveDocuments) {
      const built = await buildIndexedDocument(document, membership);
      addDocumentToIndex(nextMini, built);
      nextDocs.set(document.id, built);
      processed += 1;
      if (processed % 10 === 0 || processed === liveDocuments.length) {
        setSearchIndexStatus({
          state: 'indexing',
          indexedDocuments: processed,
          totalDocuments: liveDocuments.length,
          progress: liveDocuments.length ? processed / liveDocuments.length : 1,
          error: null,
        });
        if (processed < liveDocuments.length) await yieldToUi();
      }
    }
    replaceInMemoryIndex(nextMini, nextDocs);
    const persisted = await persistUnlocked();
    if (persisted) publishReadyStatus();
    else {
      setSearchIndexStatus({
        state: 'error',
        indexedDocuments: indexedDocuments.size,
        totalDocuments: liveDocuments.length,
        progress: 1,
      });
    }
  } catch (error) {
    console.warn('Could not rebuild the local search index', error);
    setSearchIndexStatus({
      state: 'error',
      error: searchStatusError(error),
      indexedDocuments: indexedDocuments.size,
    });
  }
}

async function loadOrRebuildUnlocked(): Promise<void> {
  setSearchIndexStatus({ state: 'loading', error: null });
  try {
    const db = await openGooshDb();
    const stored = (await db.get(STORE_NAME, RECORD_KEY)) as unknown;
    if (!validPersistedRecord(stored)) {
      await rebuildUnlocked();
      return;
    }
    let loadedMini: MiniSearch<SearchRecord>;
    try {
      loadedMini = MiniSearch.loadJSON<SearchRecord>(
        JSON.stringify(stored.miniSearch),
        miniSearchOptions(),
      );
    } catch (error) {
      console.warn('Stored search index is unreadable; rebuilding', error);
      await rebuildUnlocked();
      return;
    }
    const loadedDocs = new Map<string, RuntimeIndexedDocument>();
    for (const document of stored.documents) {
      if (!document || typeof document.id !== 'string') continue;
      loadedDocs.set(document.id, hydrateDocument(document));
    }
    replaceInMemoryIndex(loadedMini, loadedDocs);
    const changed = await reconcileLiveDocumentsUnlocked();
    if (changed) {
      const persisted = await persistUnlocked();
      if (!persisted) return;
    }
    publishReadyStatus();
  } catch (error) {
    console.warn('Could not load the local search index', error);
    // The database itself may be readable even if the cached index was not.
    try {
      await rebuildUnlocked();
    } catch {
      setSearchIndexStatus({
        state: 'error',
        error: searchStatusError(error),
      });
    }
  }
}

export function resetWebSearchIndexForTests(): void {
  mini = null;
  indexedDocuments = new Map();
  startup = null;
  operationChain = Promise.resolve();
  setSearchIndexStatus({
    state: 'idle',
    indexedDocuments: 0,
    totalDocuments: 0,
    progress: undefined,
    version: SEARCH_INDEX_VERSION,
    error: null,
  });
}

export function ensureWebSearchIndex(): Promise<void> {
  if (mini) return Promise.resolve();
  if (!startup) {
    startup = enqueue(() => loadOrRebuildUnlocked()).finally(() => {
      startup = null;
    });
  }
  return startup;
}

export function webRebuildIndex(): Promise<void> {
  return enqueue(() => rebuildUnlocked());
}

export function webIndexDocument(documentId: string): Promise<void> {
  return ensureWebSearchIndex().then(() =>
    enqueue(async () => {
      try {
        const [document, membership] = await Promise.all([
          getDocument(documentId),
          collectionMembership(),
        ]);
        if (!document || (document.deletedAt ?? null) !== null) {
          if (mini && indexedDocuments.has(documentId)) {
            discardDocument(mini, documentId);
            indexedDocuments.delete(documentId);
            const persisted = await persistUnlocked();
            if (persisted) publishReadyStatus();
          }
          return;
        }
        if (!mini) mini = createMiniSearch();
        if (indexedDocuments.has(documentId)) {
          discardDocument(mini, documentId);
          indexedDocuments.delete(documentId);
        }
        const built = await buildIndexedDocument(document, membership);
        addDocumentToIndex(mini, built);
        indexedDocuments.set(documentId, built);
        const persisted = await persistUnlocked();
        if (persisted) publishReadyStatus();
      } catch (error) {
        setSearchIndexStatus({
          state: 'error',
          error: searchStatusError(error),
          indexedDocuments: indexedDocuments.size,
        });
      }
    }),
  );
}

export function webRemoveDocument(documentId: string): Promise<void> {
  return ensureWebSearchIndex().then(() =>
    enqueue(async () => {
      if (!mini) return;
      try {
        if (!indexedDocuments.has(documentId)) {
          mini.discard(docRecordId(documentId));
          return;
        }
        discardDocument(mini, documentId);
        indexedDocuments.delete(documentId);
        const persisted = await persistUnlocked();
        if (persisted) publishReadyStatus();
      } catch (error) {
        setSearchIndexStatus({
          state: 'error',
          error: searchStatusError(error),
          indexedDocuments: indexedDocuments.size,
        });
      }
    }),
  );
}

export function webClearSearchIndex(): Promise<void> {
  return enqueue(async () => {
    replaceInMemoryIndex(createMiniSearch(), new Map());
    try {
      const db = await openGooshDb();
      await db.delete(STORE_NAME, RECORD_KEY);
    } catch (error) {
      console.warn('Could not clear the persisted search index', error);
    }
    setSearchIndexStatus({
      state: 'idle',
      indexedDocuments: 0,
      totalDocuments: 0,
      progress: undefined,
      version: SEARCH_INDEX_VERSION,
      error: null,
    });
  });
}

function excerptText(document: RuntimeIndexedDocument): string {
  const description = document.description.trim();
  if (description) return description;
  const first = document.paragraphs[0]?.text ?? '';
  const collapsed = first.replace(/\s+/g, ' ').trim();
  return collapsed.length > 140 ? `${collapsed.slice(0, 140)}…` : collapsed;
}

function filterOnlyItems(parsed: ParsedSearchQuery): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  for (const document of indexedDocuments.values()) {
    if (
      !filterMatchesDocument(
        {
          format: document.format,
          tags: document.tags,
          collections: document.collections,
        },
        parsed.filters,
      )
    ) {
      continue;
    }
    const isNote = document.format === 'markdown';
    items.push({
      documentId: document.id,
      format: document.format,
      group: isNote ? 'note' : 'document',
      title: document.title,
      chapterId: null,
      chapterTitle: null,
      paragraphId: null,
      snippet: excerptText(document),
      matches: [],
      score: 0,
      href: isNote ? noteHref(document.id) : readerHref(document.id, null, null),
      tags: document.tags,
      collection: document.collections[0] ?? null,
    });
  }
  return items;
}

function fieldsMatchAllTerms(
  fields: Array<{ text: string; tokens: SearchToken[] }>,
  terms: SearchQueryTerm[],
): boolean {
  return terms.every((term) =>
    fields.some((field) => findTermMatches(field.tokens, term).length > 0),
  );
}

function metadataSnippet(
  document: RuntimeIndexedDocument,
  terms: SearchQueryTerm[],
): { snippet: string; matches: SearchResultItem['matches'] } {
  const preferred = [
    document.title,
    document.tags.join(', '),
    document.collections.join(', '),
    document.format,
  ];
  for (const text of preferred) {
    if (!text) continue;
    const tokens = tokenizeSearchTextWithOffsets(text);
    if (!terms.every((term) => findTermMatches(tokens, term).length > 0)) continue;
    const result = buildSearchSnippet(text, terms);
    if (result.matches.length > 0) {
      return { snippet: result.snippet, matches: result.matches };
    }
  }
  return { snippet: excerptText(document), matches: [] };
}

function metadataItem(
  document: RuntimeIndexedDocument,
  score: number,
  terms: SearchQueryTerm[],
): SearchResultItem {
  const isNote = document.format === 'markdown';
  const { snippet, matches } = metadataSnippet(document, terms);
  return {
    documentId: document.id,
    format: document.format,
    group: isNote ? 'note' : 'document',
    title: document.title,
    chapterId: null,
    chapterTitle: null,
    paragraphId: null,
    snippet,
    matches,
    score,
    href: resultHrefFor(document.id, document.format, null, null),
    tags: document.tags,
    collection: document.collections[0] ?? null,
  };
}

export async function webSearchLibrary(
  query: string,
  filters?: SearchFilters,
  options: SearchOptions = {},
): Promise<SearchResponse> {
  const parsed = parseSearchQuery(query, filters);
  if (parsed.isIdle) {
    return emptySearchResponse(query, parsed.filters, true, []);
  }
  await ensureWebSearchIndex();
  if (!mini) {
    return emptySearchResponse(query, parsed.filters, false, parsed.normalizedTerms);
  }
  const limit = clampSearchLimit(options.limit ?? DEFAULT_SEARCH_LIMIT);

  if (!parsed.hasText) {
    const hasFilters =
      parsed.filters.format.length > 0 ||
      parsed.filters.tag.length > 0 ||
      parsed.filters.collection.length > 0;
    if (!hasFilters) {
      return emptySearchResponse(query, parsed.filters, false, []);
    }
    const candidates = filterOnlyItems(parsed);
    const { groups, selected, truncated } = sortAndLimitItems(candidates, limit);
    return {
      query,
      normalizedTerms: [],
      filters: parsed.filters,
      idle: false,
      groups,
      items: [...groups.notes, ...groups.documents, ...groups.passages],
      total: selected.length,
      truncated,
    };
  }

  const searchString = parsed.normalizedTerms.join(' ');
  if (!searchString) {
    return emptySearchResponse(query, parsed.filters, false, []);
  }
  let rawHits: SearchResult[];
  try {
    rawHits = mini.search(searchString);
  } catch (error) {
    console.warn('Search query failed', error);
    return emptySearchResponse(query, parsed.filters, false, parsed.normalizedTerms);
  }

  const noteBest = new Map<string, SearchResultItem>();
  const documentBest = new Map<string, SearchResultItem>();
  const passageBest = new Map<string, SearchResultItem>();
  const scanLimit = Math.max(limit * 6, 300);
  const hitsToScan = rawHits.slice(0, scanLimit);
  const stoppedEarly = rawHits.length > hitsToScan.length;

  const keepBest = (
    map: Map<string, SearchResultItem>,
    key: string,
    item: SearchResultItem,
  ) => {
    const existing = map.get(key);
    if (!existing || item.score > existing.score) map.set(key, item);
  };

  for (const raw of hitsToScan) {
    const hit = raw as unknown as IndexedHit;
    if (!hit || typeof hit.documentId !== 'string') continue;
    const document = indexedDocuments.get(hit.documentId);
    if (!document) continue;
    if (
      !filterMatchesDocument(
        {
          format: document.format,
          tags: document.tags,
          collections: document.collections,
        },
        parsed.filters,
      )
    ) {
      continue;
    }
    const fields = [
      document.title,
      document.tags.join(' '),
      document.collections.join(' '),
      document.format,
    ];
    if (hit.kind === 'paragraph') {
      const paragraph = document.paragraphMap.get(hit.paragraphId);
      if (!paragraph) continue;
      const paragraphFields = [
        { text: document.title, tokens: tokenizeSearchTextWithOffsets(document.title) },
        {
          text: paragraph.chapterTitle,
          tokens: tokenizeSearchTextWithOffsets(paragraph.chapterTitle),
        },
        {
          text: document.tags.join(' '),
          tokens: tokenizeSearchTextWithOffsets(document.tags.join(' ')),
        },
        {
          text: document.collections.join(' '),
          tokens: tokenizeSearchTextWithOffsets(document.collections.join(' ')),
        },
        {
          text: document.format,
          tokens: tokenizeSearchTextWithOffsets(document.format),
        },
        {
          text: paragraph.text,
          tokens: tokenizeSearchTextWithOffsets(paragraph.text),
        },
      ];
      if (!fieldsMatchAllTerms(paragraphFields, parsed.terms)) continue;
      const snippetResult = buildSearchSnippet(paragraph.text, parsed.terms);
      if (snippetResult.firstStart !== null && snippetResult.firstEnd !== null) {
        const isNote = document.format === 'markdown';
        if (isNote) {
          const item: SearchResultItem = {
            documentId: document.id,
            format: document.format,
            group: 'note',
            title: document.title,
            chapterId: paragraph.chapterId,
            chapterTitle: paragraph.chapterTitle || null,
            paragraphId: paragraph.id,
            snippet: snippetResult.snippet,
            matches: snippetResult.matches,
            score: hit.score,
            href: noteHref(document.id),
            tags: document.tags,
            collection: document.collections[0] ?? null,
          };
          const existing = noteBest.get(document.id);
          if (!existing || item.score > existing.score) {
            noteBest.set(document.id, item);
          }
        } else {
          const key = `${document.id}\u0000${paragraph.id}`;
          const item: SearchResultItem = {
            documentId: document.id,
            format: document.format,
            group: 'passage',
            title: document.title,
            chapterId: paragraph.chapterId,
            chapterTitle: paragraph.chapterTitle || null,
            paragraphId: paragraph.id,
            snippet: snippetResult.snippet,
            matches: snippetResult.matches,
            score: hit.score,
            href: readerHref(
              document.id,
              paragraph.chapterId,
              paragraph.id,
              snippetResult.firstStart,
              snippetResult.firstEnd,
            ),
            tags: document.tags,
            collection: document.collections[0] ?? null,
          };
          keepBest(passageBest, key, item);
        }
        continue;
      }
      // A metadata-only hit on a paragraph collapses to a document result.
      const metaFields = paragraphFields.slice(0, 5);
      if (!fieldsMatchAllTerms(metaFields, parsed.terms)) continue;
      const item = metadataItem(document, hit.score, parsed.terms);
      if (document.format === 'markdown') keepBest(noteBest, document.id, item);
      else keepBest(documentBest, document.id, item);
      continue;
    }

    const metaFields = fields.map((text) => ({
      text,
      tokens: tokenizeSearchTextWithOffsets(text),
    }));
    if (!fieldsMatchAllTerms(metaFields, parsed.terms)) continue;
    const item = metadataItem(document, hit.score, parsed.terms);
    if (document.format === 'markdown') keepBest(noteBest, document.id, item);
    else keepBest(documentBest, document.id, item);
  }

  const candidates = [
    ...noteBest.values(),
    ...documentBest.values(),
    ...passageBest.values(),
  ];
  const { groups, selected, truncated } = sortAndLimitItems(candidates, limit);
  return {
    query,
    normalizedTerms: parsed.normalizedTerms,
    filters: parsed.filters,
    idle: false,
    groups,
    items: [...groups.notes, ...groups.documents, ...groups.passages],
    total: selected.length,
    truncated: truncated || stoppedEarly,
  };
}

export async function webSearchIndexStatus() {
  return getSearchIndexStatus();
}
