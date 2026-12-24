import type { KnowledgeState } from '../../types';
import {
  isTauriRuntime,
  knowledgeClearStateNative,
  knowledgeLoadStateNative,
  knowledgeReplaceStateNative,
} from '../platform';
import { openGooshDb } from '../storage';

export interface KnowledgeStorage {
  loadState(): Promise<KnowledgeState | null>;
  saveState(state: KnowledgeState): Promise<void>;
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

  async saveState(state) {
    const db = await openGooshDb();
    const tx = db.transaction([...KNOWLEDGE_STORES], 'readwrite');
    for (const name of KNOWLEDGE_STORES) {
      await tx.objectStore(name).clear();
    }
    for (const link of state.links) await tx.objectStore('links').put(link);
    for (const entity of state.entities) {
      await tx.objectStore('graphEntities').put(entity);
    }
    for (const relation of state.relations) {
      await tx.objectStore('graphRelations').put(relation);
    }
    for (const row of state.evidence) {
      await tx.objectStore('graphEvidence').put(row);
    }
    for (const tag of state.tags) await tx.objectStore('graphTags').put(tag);
    for (const snapshot of state.docs) {
      await tx.objectStore('graphDocs').put(snapshot);
    }
    await tx.objectStore('graphMeta').put({ key: 'meta', value: state.meta });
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
