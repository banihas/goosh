import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DB_NAME,
  DB_VERSION,
  listDocuments,
  openGooshDb,
  resetGooshDb,
} from '../lib/storage';
import {
  createMemoryRetrievalStorage,
  decodeVectorBase64,
  encodeVectorBase64,
  isValidRetrievalMeta,
  isValidVectorRow,
  vectorRowFromWire,
  vectorRowToWire,
  webRetrievalStorage,
} from '../lib/retrieval/storage';
import { makeChunk, makeMeta, makeRetrievalDoc, makeVectorRow } from './retrievalFixtures';

describe('retrieval index storage', () => {
  beforeEach(async () => {
    await resetGooshDb();
  });
  afterEach(async () => {
    await resetGooshDb();
  });

  it('v7 → v8 adds retrieval stores without touching existing rows', async () => {
    const v7 = await openDB(DB_NAME, 7, {
      upgrade(db) {
        db.createObjectStore('documents', { keyPath: 'id' });
        db.createObjectStore('settings', { keyPath: 'key' });
        const links = db.createObjectStore('links', { keyPath: 'id' });
        links.createIndex('byFrom', 'fromDocumentId');
        db.createObjectStore('graphMeta', { keyPath: 'key' });
      },
    });
    const legacyDoc = makeRetrievalDoc('legacy-7', { title: 'Preserved v7 Document' });
    await v7.put('documents', legacyDoc);
    await v7.put('settings', { key: 'appSettings', value: { activeDocumentId: 'legacy-7' } });
    await v7.put('links', {
      id: 'link-1',
      fromDocumentId: 'legacy-7',
      targetTitle: 'Target',
      targetKey: 'target',
      kind: 'wikilink',
      createdAt: 1,
      updatedAt: 1,
    });
    await v7.put('graphMeta', { key: 'meta', value: { version: 1 } });
    v7.close();

    expect(DB_VERSION).toBe(8);
    const db = await openGooshDb();
    expect(db.version).toBe(8);
    for (const store of [
      'documents',
      'chapters',
      'graphMeta',
      'retrievalChunks',
      'retrievalVectors',
      'retrievalMeta',
    ] as const) {
      expect(db.objectStoreNames.contains(store)).toBe(true);
    }
    expect((await db.get('documents', 'legacy-7'))?.title).toBe('Preserved v7 Document');
    expect((await db.get('settings', 'appSettings'))?.value).toEqual({
      activeDocumentId: 'legacy-7',
    });
    expect((await db.get('links', 'link-1'))?.targetKey).toBe('target');
    expect(await db.getAll('retrievalChunks')).toEqual([]);
    expect(await db.getAll('retrievalVectors')).toEqual([]);
    expect(await db.getAll('retrievalMeta')).toEqual([]);
    expect((await listDocuments()).map((doc) => doc.id)).toEqual(['legacy-7']);
  });

  it('web adapter persists chunks, quantized vectors and meta atomically', async () => {
    await resetGooshDb();
    expect((await webRetrievalStorage.loadIndex()).meta).toBeNull();
    const chunkA = makeChunk({ id: 'a:c1:p1:0', documentId: 'a', orderIndex: 0 });
    const chunkA2 = makeChunk({
      id: 'a:c1:p2:0',
      documentId: 'a',
      orderIndex: 1,
      paragraphId: 'p2',
      paragraphIds: ['p2'],
      text: 'Second chunk.',
    });
    const chunkB = makeChunk({ id: 'b:c1:p1:0', documentId: 'b', orderIndex: 0 });
    const vectorA = makeVectorRow(chunkA, [100, -50, 25, 0], 0.02);
    const vectorB = makeVectorRow(chunkB, [10, 20, 30, 40], 0.01);
    const meta = makeMeta({
      modelId: vectorA.modelId,
      modelDim: vectorA.dim,
      modelVersion: vectorA.modelVersion,
      counts: { documents: 2, chunks: 3, embeddedChunks: 2 },
      docSignatures: { a: 'sig-a', b: 'sig-b' },
    });
    await webRetrievalStorage.replaceIndex({
      meta,
      chunks: [chunkA, chunkB],
      vectors: [vectorA, vectorB],
    });
    const loaded = await webRetrievalStorage.loadIndex();
    expect(loaded.meta).toEqual(meta);
    expect(loaded.chunks.map((chunk) => chunk.id).sort()).toEqual([chunkA.id, chunkB.id]);
    expect(loaded.vectors.map((row) => row.chunkId).sort()).toEqual([chunkA.id, chunkB.id]);
    const loadedA = loaded.vectors.find((row) => row.chunkId === chunkA.id)!;
    expect(loadedA.vector).toBeInstanceOf(Int8Array);
    expect([...loadedA.vector]).toEqual([100, -50, 25, 0]);
    expect(loadedA.scale).toBe(0.02);
    expect(isValidVectorRow(loadedA)).toBe(true);
    expect(isValidRetrievalMeta(loaded.meta)).toBe(true);

    // Incremental document update replaces that document's chunks only.
    const updatedMeta = { ...meta, counts: { documents: 2, chunks: 3, embeddedChunks: 1 } };
    await webRetrievalStorage.applyDocumentUpdate('a', {
      chunks: [chunkA2],
      deleteVectorIds: [chunkA.id],
      meta: updatedMeta,
    });
    const afterEdit = await webRetrievalStorage.loadIndex();
    expect(afterEdit.chunks.map((chunk) => chunk.id).sort()).toEqual([chunkA2.id, chunkB.id]);
    expect(afterEdit.vectors.map((row) => row.chunkId)).toEqual([chunkB.id]);
    expect(afterEdit.meta).toEqual(updatedMeta);

    // Metadata-only update leaves chunks/vectors intact.
    const metadataOnlyMeta = { ...updatedMeta, updatedAt: 99 };
    await webRetrievalStorage.applyDocumentUpdate('b', { meta: metadataOnlyMeta });
    const afterMeta = await webRetrievalStorage.loadIndex();
    expect(afterMeta.chunks).toHaveLength(2);
    expect(afterMeta.vectors).toHaveLength(1);
    expect(afterMeta.meta?.updatedAt).toBe(99);

    // Vector upsert adds a row without touching chunks.
    const vectorA2 = makeVectorRow(chunkA2, [1, 2, 3, 4], 0.01);
    await webRetrievalStorage.applyDocumentUpdate('a', {
      upsertVectors: [vectorA2],
      meta: metadataOnlyMeta,
    });
    expect((await webRetrievalStorage.loadIndex()).vectors).toHaveLength(2);

    await webRetrievalStorage.removeDocument('a', metadataOnlyMeta);
    const afterRemove = await webRetrievalStorage.loadIndex();
    expect(afterRemove.chunks.map((chunk) => chunk.id)).toEqual([chunkB.id]);
    expect(afterRemove.vectors.map((row) => row.chunkId)).toEqual([chunkB.id]);

    await webRetrievalStorage.clear();
    const cleared = await webRetrievalStorage.loadIndex();
    expect(cleared.chunks).toEqual([]);
    expect(cleared.vectors).toEqual([]);
    expect(cleared.meta).toBeNull();
  });

  it('memory adapter mirrors the web contract and supports failure/corruption injection', async () => {
    const memory = createMemoryRetrievalStorage();
    const chunk = makeChunk({ id: 'm:c1:p1:0', documentId: 'm' });
    const vector = makeVectorRow(chunk, [5, -5, 1, 0]);
    const meta = makeMeta({
      modelId: vector.modelId,
      modelDim: vector.dim,
      modelVersion: vector.modelVersion,
      counts: { documents: 1, chunks: 1, embeddedChunks: 1 },
      docSignatures: { m: 'sig-m' },
    });
    await memory.replaceIndex({ meta, chunks: [chunk], vectors: [vector] });
    const loaded = await memory.loadIndex();
    expect(loaded.meta).toEqual(meta);
    expect(loaded.chunks[0].id).toBe(chunk.id);
    expect([...loaded.vectors[0].vector]).toEqual([5, -5, 1, 0]);

    memory.failNextUpdates = 1;
    await expect(
      memory.applyDocumentUpdate('m', { chunks: [], meta }),
    ).rejects.toThrow('simulated retrieval update failure');
    expect(memory.peek().chunks).toHaveLength(1);

    memory.failNextLoads = 1;
    await expect(memory.loadIndex()).rejects.toThrow('simulated retrieval load failure');

    memory.replaceRaw({ broken: true });
    const corrupt = await memory.loadIndex();
    expect(corrupt.meta).toBeNull();
    expect(corrupt.chunks).toEqual([]);
    // Replacing after corruption repairs the derived store.
    await memory.replaceIndex({ meta, chunks: [chunk], vectors: [vector] });
    expect((await memory.loadIndex()).chunks).toHaveLength(1);

    memory.corruptVectors('m');
    const badVector = (await memory.loadIndex()).vectors[0];
    expect(isValidVectorRow(badVector)).toBe(false);
  });

  it('round-trips quantized vector bytes for the desktop wire format', () => {
    const chunk = makeChunk({ id: 'w:c1:p1:0', documentId: 'w' });
    const row = makeVectorRow(chunk, [-128, -1, 0, 1, 127, 64], 0.015625);
    const encoded = encodeVectorBase64(row.vector);
    const decoded = decodeVectorBase64(encoded, row.dim);
    expect(decoded).not.toBeNull();
    expect([...(decoded as Int8Array)]).toEqual([-128, -1, 0, 1, 127, 64]);
    const wire = vectorRowToWire(row);
    expect(typeof wire.vector).toBe('string');
    expect(wire.vector).toBe(encoded);
    const back = vectorRowFromWire(wire)!;
    expect(back.chunkId).toBe(row.chunkId);
    expect(back.scale).toBe(row.scale);
    expect([...back.vector]).toEqual([...row.vector]);
    expect(vectorRowFromWire({ ...wire, dim: 3 })).toBeNull();
    expect(vectorRowFromWire({ ...wire, vector: 'not-base64!' })).toBeNull();
    expect(decodeVectorBase64(encoded, 4)).toBeNull();
  });
});
