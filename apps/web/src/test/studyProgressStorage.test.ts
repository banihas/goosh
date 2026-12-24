import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Book, StudyAttempt } from '../types';
import {
  deleteBookCascade,
  listAllAssessmentAttempts,
  putAssessmentAttempt,
  putBook,
  resetGooshDb,
} from '../lib/storage';

function makeBook(id: string): Book {
  const now = Date.UTC(2026, 0, 1);
  return {
    id,
    title: `Book ${id}`,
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
  bookId: string,
  createdAt: number,
): StudyAttempt {
  return {
    id,
    assessmentId: `assessment-${bookId}`,
    bookId,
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
  it('returns attempts across books newest first and follows cascade deletes', async () => {
    await putBook(makeBook('b1'));
    await putBook(makeBook('b2'));
    await putAssessmentAttempt(makeAttempt('attempt-1', 'b1', 10));
    await putAssessmentAttempt(makeAttempt('attempt-2', 'b2', 20));
    await putAssessmentAttempt(makeAttempt('attempt-3', 'b1', 30));

    const all = await listAllAssessmentAttempts();
    expect(all.map((attempt) => attempt.id)).toEqual([
      'attempt-3',
      'attempt-2',
      'attempt-1',
    ]);

    await deleteBookCascade('b1');
    expect(await listAllAssessmentAttempts()).toEqual([
      expect.objectContaining({ id: 'attempt-2', bookId: 'b2' }),
    ]);

    await resetGooshDb();
    expect(await listAllAssessmentAttempts()).toEqual([]);
  });
});
