import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Document, StudyAttempt } from '../types';
import {
  deleteDocumentCascade,
  listAllAssessmentAttempts,
  putAssessmentAttempt,
  putDocument,
  resetGooshDb,
} from '../lib/storage';

function makeBook(id: string): Document {
  const now = Date.UTC(2026, 0, 1);
  return {
    id,
    format: 'pdf',
    title: `Document ${id}`,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `hash-${id}`,
    pageCount: 4,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
  };
}

function makeAttempt(
  id: string,
  documentId: string,
  createdAt: number,
): StudyAttempt {
  return {
    id,
    assessmentId: `assessment-${documentId}`,
    documentId,
    answers: {},
    status: 'submitted',
    objectiveScore: 0,
    objectiveTotal: 0,
    objectiveAnswered: 0,
    feedback: [],
    createdAt,
    updatedAt: createdAt,
    submittedAt: createdAt,
  };
}

beforeEach(async () => {
  await resetGooshDb();
});

describe('listAllAssessmentAttempts', () => {
  it('returns attempts across documents newest first and follows cascade deletes', async () => {
    await putDocument(makeBook('b1'));
    await putDocument(makeBook('b2'));
    await putAssessmentAttempt(makeAttempt('attempt-1', 'b1', 10));
    await putAssessmentAttempt(makeAttempt('attempt-2', 'b2', 20));
    await putAssessmentAttempt(makeAttempt('attempt-3', 'b1', 30));

    const all = await listAllAssessmentAttempts();
    expect(all.map((attempt) => attempt.id)).toEqual([
      'attempt-3',
      'attempt-2',
      'attempt-1',
    ]);

    await deleteDocumentCascade('b1');
    expect(await listAllAssessmentAttempts()).toEqual([
      expect.objectContaining({ id: 'attempt-2', documentId: 'b2' }),
    ]);

    await resetGooshDb();
    expect(await listAllAssessmentAttempts()).toEqual([]);
  });
});
