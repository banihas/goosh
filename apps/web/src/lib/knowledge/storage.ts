import type {
  DerivedTag,
  GraphEntity,
  GraphEvidenceRecord,
  GraphRelation,
  KnowledgeState,
} from '../../types';
import {
  isTauriRuntime,
  knowledgeClearStateNative,
  knowledgeLoadStateNative,
  knowledgeReplaceStateNative,
} from '../platform';
import { openGooshDb } from '../storage';
import { normalizeKnowledgeKey } from './normalize';

export interface KnowledgeSaveOptions {
  /** Prior in-memory state for targeted incremental persistence. */
  previous?: KnowledgeState | null;
  /** Documents whose snapshots changed in this update. */
  changedDocumentIds?: string[];
}

export interface KnowledgeStorage {
  loadState(): Promise<KnowledgeState | null>;
  saveState(state: KnowledgeState, options?: KnowledgeSaveOptions): Promise<void>;
  clear(): Promise<void>;
}

export interface MemoryKnowledgeStorage extends KnowledgeStorage {
  failNextSaves: number;
  failNextLoads: number;
  peek(): KnowledgeState | null;
  replaceRaw(value: unknown): void;
}

const KNOWLEDGE_STORES = [
  'links',
  'graphEntities',
  'graphRelations',
  'graphEvidence',
  'graphTags',
  'graphDocs',
  'graphMeta',
] as const;

function isIdRowArray(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.every(
    (row) =>
      Boolean(row) &&
      typeof row === 'object' &&
      'id' in row &&
      typeof row.id === 'string',
  );
}

/** Structural check so corrupt/partial derived rows trigger a rebuild. */
export function isValidKnowledgeState(value: unknown): value is KnowledgeState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!('version' in value) || typeof value.version !== 'number') return false;
  if (!('links' in value) || !isIdRowArray(value.links)) return false;
  if (!('entities' in value) || !isIdRowArray(value.entities)) return false;
  if (!('relations' in value) || !isIdRowArray(value.relations)) return false;
  if (!('evidence' in value) || !isIdRowArray(value.evidence)) return false;
  if (!('tags' in value) || !isIdRowArray(value.tags)) return false;
  if (!('docs' in value) || !isIdRowArray(value.docs)) return false;
  if (!('meta' in value)) return false;
  const meta = value.meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false;
  return (
    'version' in meta &&
    typeof meta.version === 'number' &&
    'indexedDocuments' in meta &&
    typeof meta.indexedDocuments === 'number' &&
    'totalDocuments' in meta &&
    typeof meta.totalDocuments === 'number' &&
    'entities' in meta &&
    typeof meta.entities === 'number' &&
    'relations' in meta &&
    typeof meta.relations === 'number' &&
    'links' in meta &&
    typeof meta.links === 'number' &&
    'tags' in meta &&
    typeof meta.tags === 'number'
  );
}

/** Web IndexedDB adapter for derived knowledge rows. */
export const webKnowledgeStorage: KnowledgeStorage = {
  async loadState() {
    const db = await openGooshDb();
    const tx = db.transaction([...KNOWLEDGE_STORES], 'readonly');
    const [links, entities, relations, evidence, tags, docs, metaRow] =
      await Promise.all([
        tx.objectStore('links').getAll(),
        tx.objectStore('graphEntities').getAll(),
        tx.objectStore('graphRelations').getAll(),
        tx.objectStore('graphEvidence').getAll(),
        tx.objectStore('graphTags').getAll(),
        tx.objectStore('graphDocs').getAll(),
        tx.objectStore('graphMeta').get('meta'),
      ]);
    if (!metaRow) return null;
    return {
      version: metaRow.value.version,
      links,
      entities,
      relations,
      evidence,
      tags,
      docs,
      meta: metaRow.value,
    };
  },

  async saveState(state, options) {
    const db = await openGooshDb();
    const tx = db.transaction([...KNOWLEDGE_STORES], 'readwrite');
    const linkStore = tx.objectStore('links');
    const entityStore = tx.objectStore('graphEntities');
    const relationStore = tx.objectStore('graphRelations');
    const evidenceStore = tx.objectStore('graphEvidence');
    const tagStore = tx.objectStore('graphTags');
    const docStore = tx.objectStore('graphDocs');
    const metaStore = tx.objectStore('graphMeta');
    const previous = options?.previous ?? null;
    const changedIds = new Set(options?.changedDocumentIds ?? []);
    if (!previous || changedIds.size === 0) {
      // Full replace: fresh build or explicit rebuild.
      const writes: Array<Promise<unknown>> = [];
      for (const name of KNOWLEDGE_STORES) {
        writes.push(tx.objectStore(name).clear());
      }
      for (const link of state.links) writes.push(linkStore.put(link));
      for (const entity of state.entities) writes.push(entityStore.put(entity));
      for (const relation of state.relations) {
        writes.push(relationStore.put(relation));
      }
      for (const row of state.evidence) writes.push(evidenceStore.put(row));
      for (const tag of state.tags) writes.push(tagStore.put(tag));
      for (const snapshot of state.docs) writes.push(docStore.put(snapshot));
      writes.push(metaStore.put({ key: 'meta', value: state.meta }));
      await Promise.all(writes);
      await tx.done;
      return;
    }

    // Targeted update: rewrite only rows derived from changed snapshots plus
    // a cheap full diff of links. Avoids rewriting 10k-doc graph tables on
    // every note edit.
    const prevDocs = new Map(previous.docs.map((doc) => [doc.documentId, doc]));
    const nextDocs = new Map(state.docs.map((doc) => [doc.documentId, doc]));
    const affectedEntities = new Set<string>();
    const affectedRelations = new Set<string>();
    const affectedTags = new Set<string>();
    for (const docId of changedIds) {
      const prevSnap = prevDocs.get(docId);
      const nextSnap = nextDocs.get(docId);
      for (const entity of prevSnap?.entities ?? []) affectedEntities.add(entity.id);
      for (const entity of nextSnap?.entities ?? []) affectedEntities.add(entity.id);
      for (const relation of prevSnap?.relations ?? []) affectedRelations.add(relation.id);
      for (const relation of nextSnap?.relations ?? []) affectedRelations.add(relation.id);
      for (const tag of prevSnap?.tags ?? []) affectedTags.add(normalizeKnowledgeKey(tag));
      for (const tag of nextSnap?.tags ?? []) affectedTags.add(normalizeKnowledgeKey(tag));
      for (const tag of prevSnap?.inlineTags ?? []) affectedTags.add(normalizeKnowledgeKey(tag));
      for (const tag of nextSnap?.inlineTags ?? []) affectedTags.add(normalizeKnowledgeKey(tag));
    }

    const writes: Array<Promise<unknown>> = [];

    for (const docId of changedIds) {
      const snapshot = nextDocs.get(docId);
      if (snapshot) writes.push(docStore.put(snapshot));
      else writes.push(docStore.delete(docId));
    }

    const prevLinks = new Map(previous.links.map((link) => [link.id, link]));
    const seenLinks = new Set<string>();
    for (const link of state.links) {
      seenLinks.add(link.id);
      const old = prevLinks.get(link.id);
      if (!old || JSON.stringify(old) !== JSON.stringify(link)) {
        writes.push(linkStore.put(link));
      }
    }
    for (const id of prevLinks.keys()) {
      if (!seenLinks.has(id)) writes.push(linkStore.delete(id));
    }

    const prevEntityById = new Map<string, GraphEntity>();
    for (const row of previous.entities) {
      if (affectedEntities.has(row.id)) prevEntityById.set(row.id, row);
    }
    const nextEntityById = new Map<string, GraphEntity>();
    for (const row of state.entities) {
      if (affectedEntities.has(row.id)) nextEntityById.set(row.id, row);
    }
    for (const id of new Set([
      ...prevEntityById.keys(),
      ...nextEntityById.keys(),
    ])) {
      const next = nextEntityById.get(id);
      if (next) writes.push(entityStore.put(next));
      else writes.push(entityStore.delete(id));
    }

    const prevRelationById = new Map<string, GraphRelation>();
    for (const row of previous.relations) {
      if (affectedRelations.has(row.id)) prevRelationById.set(row.id, row);
    }
    const nextRelationById = new Map<string, GraphRelation>();
    for (const row of state.relations) {
      if (affectedRelations.has(row.id)) nextRelationById.set(row.id, row);
    }
    for (const id of new Set([
      ...prevRelationById.keys(),
      ...nextRelationById.keys(),
    ])) {
      const next = nextRelationById.get(id);
      if (next) writes.push(relationStore.put(next));
      else writes.push(relationStore.delete(id));
    }

    const includeEvidence = (row: GraphEvidenceRecord) =>
      (row.entityId !== undefined && affectedEntities.has(row.entityId)) ||
      (row.relationId !== undefined && affectedRelations.has(row.relationId));
    const prevEvidenceById = new Map<string, GraphEvidenceRecord>();
    for (const row of previous.evidence) {
      if (includeEvidence(row)) prevEvidenceById.set(row.id, row);
    }
    const nextEvidenceById = new Map<string, GraphEvidenceRecord>();
    for (const row of state.evidence) {
      if (includeEvidence(row)) nextEvidenceById.set(row.id, row);
    }
    for (const id of new Set([
      ...prevEvidenceById.keys(),
      ...nextEvidenceById.keys(),
    ])) {
      const next = nextEvidenceById.get(id);
      if (next) writes.push(evidenceStore.put(next));
      else writes.push(evidenceStore.delete(id));
    }

    const prevTagById = new Map<string, DerivedTag>();
    for (const row of previous.tags) {
      if (affectedTags.has(row.id)) prevTagById.set(row.id, row);
    }
    const nextTagById = new Map<string, DerivedTag>();
    for (const row of state.tags) {
      if (affectedTags.has(row.id)) nextTagById.set(row.id, row);
    }
    for (const id of new Set([
      ...prevTagById.keys(),
      ...nextTagById.keys(),
    ])) {
      const next = nextTagById.get(id);
      if (next) writes.push(tagStore.put(next));
      else writes.push(tagStore.delete(id));
    }

    writes.push(metaStore.put({ key: 'meta', value: state.meta }));
    await Promise.all(writes);
    await tx.done;
  },

  async clear() {
    const db = await openGooshDb();
    const tx = db.transaction([...KNOWLEDGE_STORES], 'readwrite');
    for (const name of KNOWLEDGE_STORES) {
      await tx.objectStore(name).clear();
    }
    await tx.done;
  },
};

/** Desktop (Tauri SQLite) adapter for the same derived rows. */
export const tauriKnowledgeStorage: KnowledgeStorage = {
  loadState: knowledgeLoadStateNative,
  saveState: knowledgeReplaceStateNative,
  clear: knowledgeClearStateNative,
};

/** In-memory adapter used by tests and parity checks. */
export function createMemoryKnowledgeStorage(
  initial: KnowledgeState | null = null,
): MemoryKnowledgeStorage {
  let stored: unknown = initial ? structuredClone(initial) : null;
  const adapter: MemoryKnowledgeStorage = {
    failNextSaves: 0,
    failNextLoads: 0,
    async loadState() {
      if (adapter.failNextLoads > 0) {
        adapter.failNextLoads -= 1;
        throw new Error('simulated knowledge load failure');
      }
      if (stored === null) return null;
      // Invalid stored data is returned raw so services can exercise the
      // corrupt-state rebuild path.
      return isValidKnowledgeState(stored)
        ? structuredClone(stored)
        : (stored as KnowledgeState);
    },
    async saveState(state) {
      if (adapter.failNextSaves > 0) {
        adapter.failNextSaves -= 1;
        throw new Error('simulated knowledge save failure');
      }
      stored = structuredClone(state);
    },
    async clear() {
      stored = null;
    },
    peek() {
      return stored === null ? null : (stored as KnowledgeState);
    },
    replaceRaw(value) {
      stored = value;
    },
  };
  return adapter;
}

export function defaultKnowledgeStorage(): KnowledgeStorage {
  return isTauriRuntime() ? tauriKnowledgeStorage : webKnowledgeStorage;
}
