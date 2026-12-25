import { describe, expect, it } from 'vitest';
import {
  QUICK_CAPTURE_DRAFT_KEY,
  QUICK_CAPTURE_TAG,
  QuickCaptureValidationError,
  clearQuickCaptureDraft,
  loadQuickCaptureDraft,
  parseQuickCaptureTags,
  prepareQuickCapture,
  saveQuickCaptureDraft,
  saveQuickCaptureNote,
  saveQuickCapturePrepared,
  type QuickCaptureRuntime,
} from '../lib/quickCapture';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

function makeRuntime() {
  const calls = {
    saved: [] as Array<{ title: string; content: string; tags: string[]; fileName: string }>,
    indexed: [] as string[],
    knowledge: [] as string[],
    retrieval: [] as string[],
    chapters: 0,
  };
  const runtime: QuickCaptureRuntime = {
    async putDocumentDetails(document, chapters) {
      calls.saved.push({
        title: document.title,
        content: document.content ?? '',
        tags: document.tags,
        fileName: document.fileName,
      });
      calls.chapters = chapters.length;
    },
    async indexDocument(id) {
      calls.indexed.push(id);
    },
    async updateDocumentKnowledge(id) {
      calls.knowledge.push(id);
    },
    async updateRetrievalDocument(id) {
      calls.retrieval.push(id);
    },
  };
  return { runtime, calls };
}

describe('quick capture logic', () => {
  it('derives title, tags, and validates empty input', () => {
    const prepared = prepareQuickCapture(
      { title: '', body: '# Heading line\n\nBody text.', tags: '#ideas, reading ideas' },
      1000,
    );
    expect(prepared.title).toBe('Heading line');
    expect(prepared.content).toBe('# Heading line\n\nBody text.');
    expect(prepared.tags).toEqual(['ideas', 'reading', QUICK_CAPTURE_TAG]);
    expect(parseQuickCaptureTags('one, two three #one')).toEqual(['one', 'two', 'three']);

    const explicit = prepareQuickCapture(
      { title: '  My title  ', body: 'Body', tags: '' },
      1000,
    );
    expect(explicit.title).toBe('My title');
    expect(explicit.tags).toEqual([QUICK_CAPTURE_TAG]);

    expect(() =>
      prepareQuickCapture({ title: '', body: '   ', tags: '' }, 1000),
    ).toThrow(QuickCaptureValidationError);
    expect(() => prepareQuickCapture({ title: '', body: '', tags: '' }, 1000)).toThrow(
      /Add a title or some text/i,
    );
    const emptyBodyWithTitle = prepareQuickCapture(
      { title: 'Only a title', body: '   ', tags: '' },
      1000,
    );
    expect(emptyBodyWithTitle.content).toBe('');
    expect(
      prepareQuickCapture(
        { title: '', body: '---', tags: '' },
        new Date(2026, 0, 2, 3, 4).getTime(),
      ).title,
    ).toBe('---');
  });

  it('falls back to a dated filename-like title when the body has no text line', () => {
    const stamp = new Date(2026, 0, 2, 3, 4).getTime();
    expect(
      prepareQuickCapture({ title: '', body: '\n>\n', tags: '' }, stamp).title,
    ).toBe('Quick capture 2026-01-02 03:04');
  });

  it('persists, restores and clears drafts safely', () => {
    const storage = memoryStorage();
    expect(loadQuickCaptureDraft(storage)).toEqual({ title: '', body: '', tags: '' });
    saveQuickCaptureDraft({ title: 'T', body: 'B', tags: 'a, b' }, storage);
    expect(storage.values.get(QUICK_CAPTURE_DRAFT_KEY)).toContain('"title":"T"');
    expect(loadQuickCaptureDraft(storage)).toEqual({ title: 'T', body: 'B', tags: 'a, b' });
    storage.values.set(QUICK_CAPTURE_DRAFT_KEY, '{broken');
    expect(loadQuickCaptureDraft(storage)).toEqual({ title: '', body: '', tags: '' });
    saveQuickCaptureDraft({ title: 'T', body: 'B', tags: '' }, storage);
    clearQuickCaptureDraft(storage);
    expect(storage.values.has(QUICK_CAPTURE_DRAFT_KEY)).toBe(false);
    saveQuickCaptureDraft({ title: '', body: '', tags: '' }, storage);
    expect(storage.values.has(QUICK_CAPTURE_DRAFT_KEY)).toBe(false);
  });

  it('saves through the note path with the quick-capture tag and indexes it', async () => {
    const { runtime, calls } = makeRuntime();
    const saved = await saveQuickCaptureNote(
      { title: '', body: 'First line\n\nBody', tags: 'ideas' },
      { now: 12345, runtime },
    );
    expect(saved.documentId).toMatch(/^note_/);
    expect(saved.title).toBe('First line');
    expect(calls.saved).toEqual([
      {
        title: 'First line',
        content: 'First line\n\nBody',
        tags: ['ideas', QUICK_CAPTURE_TAG],
        fileName: 'first-line.md',
      },
    ]);
    expect(calls.chapters).toBeGreaterThan(0);
    expect(calls.indexed).toEqual([saved.documentId]);
    expect(calls.knowledge).toEqual([saved.documentId]);
    expect(calls.retrieval).toEqual([saved.documentId]);
    expect(saved.document.format).toBe('markdown');
    expect(saved.document.dirty).toBe(true);

    const prepared = prepareQuickCapture(
      { title: 'Prepared', body: 'Text', tags: '' },
      2222,
    );
    const second = await saveQuickCapturePrepared(prepared, { now: 2222, runtime });
    expect(second.title).toBe('Prepared');
    expect(calls.saved).toHaveLength(2);
  });

  it('does not call the runtime when validation fails', async () => {
    const { runtime, calls } = makeRuntime();
    await expect(
      saveQuickCaptureNote({ title: '', body: '  ', tags: '' }, { runtime }),
    ).rejects.toThrow(QuickCaptureValidationError);
    expect(calls.saved).toEqual([]);
  });
});
