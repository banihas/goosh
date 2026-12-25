import type {
  Document,
  GraphEntity,
  GraphRelation,
  GraphStatus,
  KnowledgeState,
  Link,
  LinkKind,
  StoredChapter,
  UnlinkedMention,
  WikilinkNeighborhood,
} from '../../types';
import {
  getChapters as getStoredChapters,
  getDocument as getStoredDocument,
  listDocumentMetadata as listStoredMetadata,
  listDocuments as listStoredDocuments,
} from '../storage';
import {
  deriveDocumentLinks,
  deriveDocumentSnapshot,
  documentSignature,
  emptyKnowledgeState,
  KNOWLEDGE_GRAPH_VERSION,
  materializeKnowledgeState,
  resolveLinks,
} from './derive';
import { findUnlinkedMentions, type MentionScanOptions } from './mentions';
import { normalizeKnowledgeKey } from './normalize';
import {
  defaultKnowledgeStorage,
  isValidKnowledgeState,
  type KnowledgeStorage,
} from './storage';
import { deriveNoteChapterLayout } from '../notes';
import { buildDocumentNameIndex } from './wikilinks';

export interface KnowledgeDocumentSource {
  listDocuments(): Promise<Document[]>;
  /** Lightweight metadata listing; falls back to `listDocuments`. */
  listDocumentMetadata?(): Promise<Document[]>;
  getDocument?(documentId: string): Promise<Document | undefined>;
  getChapters(documentId: string): Promise<StoredChapter[]>;
}

const DEFAULT_SOURCE: KnowledgeDocumentSource = {
  listDocuments: listStoredDocuments,
  listDocumentMetadata: listStoredMetadata,
  getDocument: getStoredDocument,
  getChapters: getStoredChapters,
};

const LINK_KIND_ORDER: Record<LinkKind, number> = {
  wikilink: 0,
  extract: 1,
  mention: 2,
};

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'The local knowledge graph couldn’t be updated.';
}

function sortDocuments(documents: Document[]): Document[] {
  return [...documents].sort((a, b) => a.id.localeCompare(b.id));
}

interface PreparedDocument {
  chapters: StoredChapter[];
  layout?: ReturnType<typeof deriveNoteChapterLayout>;
}

export class KnowledgeService {
  private state: KnowledgeState | null = null;
  private loaded = false;
  private loading: Promise<KnowledgeState | null> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private rebuildRequested = false;
  private status: GraphStatus = {
    state: 'idle',
    version: KNOWLEDGE_GRAPH_VERSION,
    indexedDocuments: 0,
    totalDocuments: 0,
    entities: 0,
    relations: 0,
    links: 0,
    tags: 0,
    builtAt: null,
    error: null,
  };
  private revision = 0;
  private listeners = new Set<() => void>();

  constructor(
    private readonly storage: KnowledgeStorage,
    private readonly source: KnowledgeDocumentSource = DEFAULT_SOURCE,
  ) {}

  /* ---------- Status & subscriptions ---------- */

  getGraphStatusSnapshot(): GraphStatus {
    return { ...this.status };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getRevision(): number {
    return this.revision;
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private setStatus(patch: Partial<GraphStatus>): void {
    this.status = { ...this.status, ...patch };
    this.notify();
  }

  private bumpRevision(): void {
    this.revision += 1;
    this.notify();
  }

  private publishReady(state: KnowledgeState): void {
    this.setStatus({
      state: 'ready',
      version: state.version,
      indexedDocuments: state.meta.indexedDocuments,
      totalDocuments: state.meta.totalDocuments,
      entities: state.meta.entities,
      relations: state.meta.relations,
      links: state.meta.links,
      tags: state.meta.tags,
      builtAt: state.meta.builtAt,
      error: null,
      progress: 1,
    });
    this.bumpRevision();
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /* ---------- Derivation helpers ---------- */

  private async listMetadata(): Promise<Document[]> {
    return this.source.listDocumentMetadata
      ? this.source.listDocumentMetadata()
      : this.source.listDocuments();
  }

  private async ensureFullDocument(document: Document): Promise<Document> {
    if (document.format !== 'markdown' || document.content !== undefined) {
      return document;
    }
    if (this.source.getDocument) {
      return (await this.source.getDocument(document.id)) ?? document;
    }
    // Custom sources may expose only a metadata listing backed by storage.
    const stored = await getStoredDocument(document.id).catch(() => undefined);
    return stored ?? document;
  }

  private async prepareDocument(document: Document): Promise<PreparedDocument> {
    if (document.format === 'markdown') {
      const layout = deriveNoteChapterLayout(
        document.id,
        document.content ?? '',
        document.title || 'Note',
      );
      return { chapters: layout.chapters, layout };
    }
    return { chapters: await this.source.getChapters(document.id) };
  }

  private async deriveFullState(documents: Document[]): Promise<KnowledgeState> {
    const ordered = sortDocuments(documents);
    const index = buildDocumentNameIndex(ordered);
    const links: Link[] = [];
    const snapshots: KnowledgeState['docs'] = [];
    for (const metadata of ordered) {
      const document = await this.ensureFullDocument(metadata);
      const prepared = await this.prepareDocument(document);
      const documentLinks = deriveDocumentLinks(
        document,
        prepared.chapters,
        ordered,
        index,
        prepared.layout,
      );
      links.push(...documentLinks);
      snapshots.push(
        deriveDocumentSnapshot(
          document,
          prepared.chapters,
          ordered,
          index,
          documentLinks,
          prepared.layout,
        ),
      );
    }
    return materializeKnowledgeState({
      documents: ordered,
      snapshots,
      links: resolveLinks(links, ordered, index),
    });
  }

  private async persistWithRetry(
    state: KnowledgeState,
    options?: {
      previous?: KnowledgeState | null;
      changedDocumentIds?: string[];
    },
  ): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.storage.saveState(state, options);
        return;
      } catch (error) {
        lastError = error;
        if (attempt === 0) {
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, 10);
          await promise;
        }
      }
    }
    throw lastError;
  }

  private async rebuildWithinTask(documents?: Document[]): Promise<void> {
    this.setStatus({ state: 'building', error: null, progress: 0 });
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const live = sortDocuments(documents ?? (await this.source.listDocuments()));
        const next = await this.deriveFullState(live);
        await this.storage.saveState(next);
        this.state = next;
        this.loaded = true;
        this.publishReady(next);
        return;
      } catch (error) {
        lastError = error;
        if (attempt === 0) {
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, 10);
          await promise;
        }
      }
    }
    console.warn('Could not rebuild the knowledge graph', lastError);
    this.setStatus({
      state: 'error',
      error: errorMessage(lastError),
      progress: undefined,
    });
  }

  private requestRebuildInternal(): void {
    if (this.rebuildRequested) return;
    this.rebuildRequested = true;
    void this.enqueue(async () => {
      this.rebuildRequested = false;
      await this.rebuildWithinTask();
    });
  }

  private isStaleAgainst(state: KnowledgeState, documents: Document[]): boolean {
    if (state.docs.length !== documents.length) return true;
    const snapshots = new Map(
      state.docs.map((snapshot) => [snapshot.documentId, snapshot]),
    );
    for (const document of documents) {
      const snapshot = snapshots.get(document.id);
      if (!snapshot) return true;
      if (snapshot.contentHash !== documentSignature(document)) return true;
      if (snapshot.title !== document.title) return true;
    }
    return false;
  }

  private async loadPersisted(): Promise<KnowledgeState | null> {
    if (this.loaded) return this.state;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const stored = await this.storage.loadState();
        if (
          stored &&
          isValidKnowledgeState(stored) &&
          stored.version === KNOWLEDGE_GRAPH_VERSION
        ) {
          this.state = stored;
          this.loaded = true;
          this.setStatus({
            state: 'ready',
            version: stored.version,
            indexedDocuments: stored.meta.indexedDocuments,
            totalDocuments: stored.meta.totalDocuments,
            entities: stored.meta.entities,
            relations: stored.meta.relations,
            links: stored.meta.links,
            tags: stored.meta.tags,
            builtAt: stored.meta.builtAt,
            error: null,
            progress: 1,
          });
          return stored;
        }
        if (stored !== null) {
          this.setStatus({ state: 'stale', error: null });
          this.requestRebuildInternal();
        }
        return null;
      } catch (error) {
        console.warn('Could not read the local knowledge graph', error);
        this.setStatus({ state: 'error', error: errorMessage(error) });
        this.requestRebuildInternal();
        return null;
      }
    })();
    try {
      return await this.loading;
    } finally {
      this.loading = null;
    }
  }

  private async queryState(): Promise<KnowledgeState> {
    if (!this.loaded) await this.loadPersisted();
    return this.state ?? emptyKnowledgeState();
  }

  /* ---------- Lifecycle operations ---------- */

  async ensureReady(): Promise<void> {
    return this.enqueue(async () => {
      let documents: Document[];
      try {
        documents = sortDocuments(await this.listMetadata());
      } catch (error) {
        this.setStatus({ state: 'error', error: errorMessage(error) });
        return;
      }
      let stored: KnowledgeState | null = null;
      let needsRebuild = false;
      try {
        stored = this.loaded ? this.state : await this.storage.loadState();
        if (
          !stored ||
          !isValidKnowledgeState(stored) ||
          stored.version !== KNOWLEDGE_GRAPH_VERSION ||
          this.isStaleAgainst(stored, documents)
        ) {
          needsRebuild = true;
        }
      } catch (error) {
        console.warn('Could not read the local knowledge graph', error);
        needsRebuild = true;
      }
      if (needsRebuild) {
        await this.rebuildWithinTask();
        return;
      }
      if (stored) {
        this.state = stored;
        this.loaded = true;
        this.setStatus({
          state: 'ready',
          version: stored.version,
          indexedDocuments: stored.meta.indexedDocuments,
          totalDocuments: stored.meta.totalDocuments,
          entities: stored.meta.entities,
          relations: stored.meta.relations,
          links: stored.meta.links,
          tags: stored.meta.tags,
          builtAt: stored.meta.builtAt,
          error: null,
          progress: 1,
        });
      }
    });
  }

  async rebuildGraph(): Promise<GraphStatus> {
    await this.enqueue(async () => {
      await this.rebuildWithinTask();
    });
    return this.getGraphStatusSnapshot();
  }

  private async updateWithinTask(documentId: string): Promise<void> {
    const metadata = sortDocuments(await this.listMetadata());
    const metadataDocument = metadata.find((item) => item.id === documentId);
    if (!metadataDocument || (metadataDocument.deletedAt ?? null) !== null) {
      await this.removeWithinTask(documentId, metadata);
      return;
    }
    const document = await this.ensureFullDocument(metadataDocument);
    const documents = metadata.map((item) =>
      item.id === documentId ? document : item,
    );
    const previous = this.loaded ? this.state : await this.loadStateForMutation();
    const previousDocs = previous?.docs ?? [];
    const knownSnapshot = previousDocs.find(
      (snapshot) => snapshot.documentId === documentId,
    );
    const previousSnapshotIds = new Set(
      previousDocs.map((snapshot) => snapshot.documentId),
    );
    const allSnapshotsPresent =
      previous !== null &&
      previousDocs.length === documents.length &&
      documents.every((item) => previousSnapshotIds.has(item.id));
    if (!previous || !allSnapshotsPresent) {
      await this.rebuildWithinTask(documents);
      return;
    }

    const liveIds = new Set(documents.map((item) => item.id));
    const snapshots = new Map(
      previousDocs
        .filter((snapshot) => liveIds.has(snapshot.documentId))
        .map((snapshot) => [snapshot.documentId, snapshot]),
    );
    const links = new Map<string, Link>();
    for (const link of previous.links) {
      if (!liveIds.has(link.fromDocumentId)) continue;
      links.set(link.id, link);
    }

    const index = buildDocumentNameIndex(documents);
    const prepared = await this.prepareDocument(document);
    const documentLinks = deriveDocumentLinks(
      document,
      prepared.chapters,
      documents,
      index,
      prepared.layout,
    );
    for (const [id, link] of [...links]) {
      if (link.fromDocumentId === documentId) links.delete(id);
    }
    for (const link of documentLinks) links.set(link.id, link);
    snapshots.set(
      documentId,
      deriveDocumentSnapshot(
        document,
        prepared.chapters,
        documents,
        index,
        documentLinks,
        prepared.layout,
      ),
    );

    const extraIds = new Set<string>();
    const snapshotChanged = !knownSnapshot;
    const titleChanged = Boolean(
      knownSnapshot && knownSnapshot.title !== document.title,
    );
    if (snapshotChanged || titleChanged) {
      const targetKeys = new Set<string>([
        normalizeKnowledgeKey(document.title),
        ...(document.aliases ?? []).map(normalizeKnowledgeKey),
      ]);
      for (const link of links.values()) {
        if (link.fromDocumentId === documentId) continue;
        if (
          link.targetDocumentId === documentId ||
          (link.kind !== 'extract' &&
            targetKeys.has(normalizeKnowledgeKey(link.targetTitle)))
        ) {
          extraIds.add(link.fromDocumentId);
        }
      }
      for (const other of documents) {
        if (other.id === documentId) continue;
        if (
          (other.sourceRefs ?? []).some((ref) => ref.documentId === documentId)
        ) {
          extraIds.add(other.id);
        }
      }
    }

    // Resolution changes on any link may add structural edges in its source.
    const resolved = resolveLinks([...links.values()], documents, index);
    const previousLinks = new Map(previous.links.map((link) => [link.id, link]));
    for (const link of resolved) {
      if (link.fromDocumentId === documentId) continue;
      const old = previousLinks.get(link.id);
      if (
        !old ||
        old.targetDocumentId !== link.targetDocumentId ||
        Boolean(old.ambiguous) !== Boolean(link.ambiguous) ||
        old.targetTitle !== link.targetTitle
      ) {
        extraIds.add(link.fromDocumentId);
      }
    }

    const orderedExtras = [...extraIds]
      .filter((id) => id !== documentId && liveIds.has(id))
      .sort();
    for (const extraId of orderedExtras) {
      const extraMeta = documents.find((item) => item.id === extraId);
      if (!extraMeta) continue;
      const extraDoc = await this.ensureFullDocument(extraMeta);
      const extraPrepared = await this.prepareDocument(extraDoc);
      const extraLinks = deriveDocumentLinks(
        extraDoc,
        extraPrepared.chapters,
        documents,
        index,
        extraPrepared.layout,
      );
      for (const [id, link] of [...links]) {
        if (link.fromDocumentId === extraId) links.delete(id);
      }
      for (const link of extraLinks) links.set(link.id, link);
      snapshots.set(
        extraId,
        deriveDocumentSnapshot(
          extraDoc,
          extraPrepared.chapters,
          documents,
          index,
          extraLinks,
          extraPrepared.layout,
        ),
      );
    }

    const next = materializeKnowledgeState({
      documents,
      snapshots: [...snapshots.values()],
      links: resolveLinks([...links.values()], documents, index),
    });
    await this.persistWithRetry(next, {
      previous,
      changedDocumentIds: [documentId, ...orderedExtras],
    });
    this.state = next;
    this.loaded = true;
    this.publishReady(next);
  }

  private async loadStateForMutation(): Promise<KnowledgeState | null> {
    if (this.loaded) return this.state;
    try {
      const stored = await this.storage.loadState();
      if (
        stored &&
        isValidKnowledgeState(stored) &&
        stored.version === KNOWLEDGE_GRAPH_VERSION
      ) {
        this.state = stored;
        this.loaded = true;
        return stored;
      }
    } catch (error) {
      console.warn('Could not read the local knowledge graph', error);
    }
    return null;
  }

  private async removeWithinTask(
    documentId: string,
    documentsInput?: Document[],
  ): Promise<void> {
    const documents = sortDocuments(documentsInput ?? (await this.listMetadata()));
    const previous = await this.loadStateForMutation();
    if (!previous) {
      await this.rebuildWithinTask(documents);
      return;
    }
    const liveIds = new Set(documents.map((item) => item.id));
    const snapshots = new Map(
      previous.docs
        .filter(
          (snapshot) =>
            snapshot.documentId !== documentId &&
            liveIds.has(snapshot.documentId),
        )
        .map((snapshot) => [snapshot.documentId, snapshot]),
    );
    const links = new Map<string, Link>();
    const affected = new Set<string>();
    for (const link of previous.links) {
      if (link.fromDocumentId === documentId) continue;
      if (!liveIds.has(link.fromDocumentId)) continue;
      if (link.targetDocumentId === documentId) affected.add(link.fromDocumentId);
      links.set(link.id, { ...link });
    }
    for (const document of documents) {
      if ((document.sourceRefs ?? []).some((ref) => ref.documentId === documentId)) {
        affected.add(document.id);
      }
    }
    const index = buildDocumentNameIndex(documents);
    for (const affectedId of [...affected].sort()) {
      if (!liveIds.has(affectedId)) continue;
      const docMeta = documents.find((item) => item.id === affectedId);
      if (!docMeta) continue;
      const doc = await this.ensureFullDocument(docMeta);
      const prepared = await this.prepareDocument(doc);
      const docLinks = deriveDocumentLinks(
        doc,
        prepared.chapters,
        documents,
        index,
        prepared.layout,
      );
      for (const [id, link] of [...links]) {
        if (link.fromDocumentId === affectedId) links.delete(id);
      }
      for (const link of docLinks) links.set(link.id, link);
      snapshots.set(
        affectedId,
        deriveDocumentSnapshot(
          doc,
          prepared.chapters,
          documents,
          index,
          docLinks,
          prepared.layout,
        ),
      );
    }
    const resolved = resolveLinks([...links.values()], documents, index);
    const next = materializeKnowledgeState({
      documents,
      snapshots: [...snapshots.values()],
      links: resolved,
    });
    await this.persistWithRetry(next, {
      previous,
      changedDocumentIds: [documentId, ...affected],
    });
    this.state = next;
    this.loaded = true;
    this.publishReady(next);
  }

  updateDocument(documentId: string): Promise<void> {
    return this.enqueue(async () => {
      try {
        await this.updateWithinTask(documentId);
      } catch (error) {
        console.warn('Could not update knowledge rows for document', error);
        this.setStatus({ state: 'error', error: errorMessage(error) });
      }
    });
  }

  removeDocument(documentId: string): Promise<void> {
    return this.enqueue(async () => {
      try {
        await this.removeWithinTask(documentId);
      } catch (error) {
        console.warn('Could not remove knowledge rows for document', error);
        this.setStatus({ state: 'error', error: errorMessage(error) });
      }
    });
  }

  requestDocumentUpdate(documentId: string): void {
    void this.updateDocument(documentId);
  }

  requestDocumentRemoval(documentId: string): void {
    void this.removeDocument(documentId);
  }

  requestRebuild(): void {
    this.requestRebuildInternal();
  }

  async flush(): Promise<void> {
    await this.queue;
    if (this.loading) await this.loading;
  }

  async clear(): Promise<void> {
    await this.enqueue(async () => {
      try {
        await this.storage.clear();
      } catch (error) {
        console.warn('Could not clear the knowledge graph', error);
      }
      this.state = null;
      this.loaded = false;
      this.setStatus({
        state: 'idle',
        version: KNOWLEDGE_GRAPH_VERSION,
        indexedDocuments: 0,
        totalDocuments: 0,
        entities: 0,
        relations: 0,
        links: 0,
        tags: 0,
        builtAt: null,
        error: null,
        progress: undefined,
      });
      this.bumpRevision();
    });
  }

  async resetForTests(): Promise<void> {
    await this.flush();
    await this.clear();
    this.queue = Promise.resolve();
    this.rebuildRequested = false;
    this.listeners.clear();
  }

  /* ---------- Query API ---------- */

  async getBacklinks(documentId: string): Promise<Link[]> {
    const state = await this.queryState();
    return state.links
      .filter((link) => link.targetDocumentId === documentId)
      .sort(
        (a, b) =>
          a.fromDocumentId.localeCompare(b.fromDocumentId) ||
          LINK_KIND_ORDER[a.kind] - LINK_KIND_ORDER[b.kind] ||
          (a.fromOffset ?? Number.MAX_SAFE_INTEGER) -
            (b.fromOffset ?? Number.MAX_SAFE_INTEGER) ||
          a.id.localeCompare(b.id),
      );
  }

  async getLinks(documentId: string): Promise<Link[]> {
    const state = await this.queryState();
    return state.links
      .filter((link) => link.fromDocumentId === documentId)
      .sort(
        (a, b) =>
          (a.fromOffset ?? Number.MAX_SAFE_INTEGER) -
            (b.fromOffset ?? Number.MAX_SAFE_INTEGER) ||
          a.id.localeCompare(b.id),
      );
  }

  async listTags() {
    const state = await this.queryState();
    return state.tags;
  }

  async searchEntities(query: string): Promise<GraphEntity[]> {
    const state = await this.queryState();
    const folded = normalizeKnowledgeKey(query);
    if (!folded) {
      return [...state.entities]
        .sort((a, b) => b.occurrences - a.occurrences || a.id.localeCompare(b.id))
        .slice(0, 20);
    }
    const matches: Array<{ entity: GraphEntity; score: number }> = [];
    for (const entity of state.entities) {
      const name = entity.normalizedName;
      let score: number | null = null;
      if (name === folded) score = 0;
      else if (name.startsWith(folded)) score = 1;
      else if (name.includes(folded)) score = 2;
      else if (
        (entity.aliases ?? []).some((alias) => {
          const key = normalizeKnowledgeKey(alias);
          return key === folded || key.startsWith(folded) || key.includes(folded);
        })
      ) {
        score = 3;
      }
      if (score === null) continue;
      matches.push({ entity, score });
    }
    matches.sort(
      (a, b) =>
        a.score - b.score ||
        b.entity.occurrences - a.entity.occurrences ||
        a.entity.id.localeCompare(b.entity.id),
    );
    return matches.slice(0, 50).map((entry) => entry.entity);
  }

  async getEntity(id: string): Promise<GraphEntity | undefined> {
    const state = await this.queryState();
    return state.entities.find((entity) => entity.id === id);
  }

  async getRelations(entityId: string): Promise<GraphRelation[]> {
    const state = await this.queryState();
    return state.relations
      .filter(
        (relation) =>
          relation.fromEntityId === entityId || relation.toEntityId === entityId,
      )
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async getNeighborhood(entityId: string): Promise<WikilinkNeighborhood | null> {
    const state = await this.queryState();
    const entity = state.entities.find((item) => item.id === entityId);
    if (!entity) return null;
    const relations = state.relations
      .filter(
        (relation) =>
          relation.fromEntityId === entityId || relation.toEntityId === entityId,
      )
      .sort((a, b) => a.id.localeCompare(b.id));
    const ids = new Set<string>([entityId]);
    for (const relation of relations) {
      ids.add(relation.fromEntityId);
      ids.add(relation.toEntityId);
    }
    const entities = state.entities
      .filter((item) => ids.has(item.id))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { entity, relations, entities };
  }

  async graphStatus(): Promise<GraphStatus> {
    if (this.status.state === 'idle' && !this.loaded) {
      await this.loadPersisted();
    }
    return this.getGraphStatusSnapshot();
  }

  async getUnlinkedMentions(
    documentId: string,
    options?: MentionScanOptions,
  ): Promise<UnlinkedMention[]> {
    const documents = await this.source.listDocuments();
    const target = documents.find((document) => document.id === documentId);
    if (!target) return [];
    return findUnlinkedMentions(target, documents, options);
  }

  /** Current in-memory state; mainly for tests and parity checks. */
  async getState(): Promise<KnowledgeState | null> {
    if (!this.loaded) await this.loadPersisted();
    return this.state;
  }
}

export function createKnowledgeService(
  storage: KnowledgeStorage,
  source: KnowledgeDocumentSource = DEFAULT_SOURCE,
): KnowledgeService {
  return new KnowledgeService(storage, source);
}

const defaultService = new KnowledgeService(
  defaultKnowledgeStorage(),
  DEFAULT_SOURCE,
);

export function getDefaultKnowledgeService(): KnowledgeService {
  return defaultService;
}

export function subscribeKnowledge(listener: () => void): () => void {
  return defaultService.subscribe(listener);
}

export function getKnowledgeRevision(): number {
  return defaultService.getRevision();
}

export function getGraphStatusSnapshot(): GraphStatus {
  return defaultService.getGraphStatusSnapshot();
}

export function getBacklinks(documentId: string): Promise<Link[]> {
  return defaultService.getBacklinks(documentId);
}

export function getLinks(documentId: string): Promise<Link[]> {
  return defaultService.getLinks(documentId);
}

export function listTags() {
  return defaultService.listTags();
}

export function searchEntities(query: string): Promise<GraphEntity[]> {
  return defaultService.searchEntities(query);
}

export function getEntity(id: string): Promise<GraphEntity | undefined> {
  return defaultService.getEntity(id);
}

export function getRelations(entityId: string): Promise<GraphRelation[]> {
  return defaultService.getRelations(entityId);
}

export function getNeighborhood(entityId: string): Promise<WikilinkNeighborhood | null> {
  return defaultService.getNeighborhood(entityId);
}

export function graphStatus(): Promise<GraphStatus> {
  return defaultService.graphStatus();
}

export function rebuildGraph(): Promise<GraphStatus> {
  return defaultService.rebuildGraph();
}

export function ensureGraphReady(): Promise<void> {
  return defaultService.ensureReady();
}

export function updateDocumentKnowledge(documentId: string): Promise<void> {
  return defaultService.updateDocument(documentId);
}

export function removeDocumentKnowledge(documentId: string): Promise<void> {
  return defaultService.removeDocument(documentId);
}

export function requestDocumentKnowledgeUpdate(documentId: string): void {
  defaultService.requestDocumentUpdate(documentId);
}

export function requestDocumentKnowledgeRemoval(documentId: string): void {
  defaultService.requestDocumentRemoval(documentId);
}

export function requestKnowledgeRebuild(): void {
  defaultService.requestRebuild();
}

export function requestKnowledgeReconcile(): Promise<void> {
  return defaultService.ensureReady();
}

export function getUnlinkedMentions(
  documentId: string,
  options?: MentionScanOptions,
): Promise<UnlinkedMention[]> {
  return defaultService.getUnlinkedMentions(documentId, options);
}

export function flushKnowledgeUpdates(): Promise<void> {
  return defaultService.flush();
}

export function clearKnowledge(): Promise<void> {
  return defaultService.clear();
}

export function clearKnowledgeForTests(): Promise<void> {
  return defaultService.resetForTests();
}
