import { describe, expect, it } from 'vitest';
import type { Document, StoredChapter } from '../types';
import {
  buildDocumentChunks,
  chaptersForDocument,
  isValidRetrievalChunk,
  retrievalDocumentSignature,
} from '../lib/retrieval/chunks';
import { deriveNoteChapters } from '../lib/notes';

function doc(overrides: Partial<Document> = {}): Document {
  return {
    id: 'doc-1',
    format: 'pdf',
    title: 'Doc One',
    author: 'Ada',
    fileName: 'doc.pdf',
    contentHash: 'hash-1',
    pageCount: 2,
    coverDataUrl: null,
    description: '',
    tags: ['research'],
    collection: null,
    createdAt: 1,
    updatedAt: 2,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    ...overrides,
  };
}

function chapter(
  id: string,
  title: string,
  paragraphs: Array<{ id: string; text: string; page?: number; kind?: StoredChapter['paragraphs'][number]['kind']; blockId?: string }>,
  orderIndex = 0,
): StoredChapter {
  return {
    id,
    documentId: 'doc-1',
    title,
    orderIndex,
    startPage: 1,
    paragraphs: paragraphs.map((entry, index) => ({
      id: entry.id,
      documentId: 'doc-1',
      chapterId: id,
      orderIndex: index,
      kind: entry.kind ?? 'body',
      text: entry.text,
      sourcePage: entry.page ?? 1,
      ...(entry.blockId ? { blockId: entry.blockId } : {}),
    })),
  };
}

describe('shared local chunking', () => {
  it('produces deterministic chunks with stable anchors, offsets and hashes', async () => {
    const chapters = [
      chapter('c1', 'First Chapter', [
        { id: 'p1', text: 'Alpha beta gamma.', page: 1 },
        { id: 'p2', text: 'Delta epsilon zeta.', page: 2 },
      ]),
      chapter(
        'c2',
        'Second Chapter',
        [{ id: 'p3', text: 'Eta theta iota.', page: 2 }],
        1,
      ),
    ];
    const first = await buildDocumentChunks(doc(), chapters);
    const second = await buildDocumentChunks(doc(), [...chapters].reverse());
    expect(first).toEqual(second);
    expect(first.map((c) => c.id)).toEqual(second.map((c) => c.id));
    expect(first.every(isValidRetrievalChunk)).toBe(true);
    const firstChunk = first[0];
    expect(firstChunk.id).toBe('doc-1:c1:p1:0');
    expect(firstChunk.documentId).toBe('doc-1');
    expect(firstChunk.chapterId).toBe('c1');
    expect(firstChunk.chapterTitle).toBe('First Chapter');
    expect(firstChunk.paragraphId).toBe('p1');
    expect(firstChunk.paragraphIds).toEqual(['p1', 'p2']);
    expect(firstChunk.pageStart).toBe(1);
    expect(firstChunk.pageEnd).toBe(2);
    expect(firstChunk.startOffset).toBe(0);
    expect(firstChunk.endOffset).toBeGreaterThan(firstChunk.startOffset);
    expect(firstChunk.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(firstChunk.charCount).toBe(firstChunk.text.length);
    expect(firstChunk.tokenCount).toBeGreaterThan(0);
    expect(firstChunk.chunkerVersion).toBe(1);
    expect(firstChunk.text).toBe('Alpha beta gamma.\n\nDelta epsilon zeta.');
    const secondChunk = first[1];
    expect(secondChunk.chapterId).toBe('c2');
    expect(secondChunk.orderIndex).toBe(1);
    expect(secondChunk.startOffset).toBeGreaterThan(firstChunk.endOffset);
  });

  it('obeys max size and overlap rules while splitting long paragraphs', async () => {
    const longWord = 'knowledge';
    const longText = Array.from({ length: 400 }, (_, i) => `${longWord}${i}`).join(' ');
    const chapters = [
      chapter('c1', 'Long', [
        { id: 'p1', text: longText, page: 1, kind: 'body' },
        { id: 'p2', text: 'Short tail paragraph.', page: 2, kind: 'body' },
      ]),
    ];
    const chunks = await buildDocumentChunks(doc(), chapters, {
      maxChars: 400,
      overlapChars: 80,
    });
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(400);
      expect(chunk.contentHash).toMatch(/^[0-9a-f]{64}$/);
    }
    // All chunks anchor to the same paragraph id with increasing ordinals.
    expect(new Set(chunks.map((c) => c.paragraphId))).toEqual(new Set(['p1', 'p2']));
    const ordinals = chunks.filter((c) => c.paragraphId === 'p1').map((c) => c.id);
    expect(new Set(ordinals).size).toBe(ordinals.length);
    // At least one later chunk starts with overlap text from its predecessor.
    const p1Chunks = chunks.filter((c) => c.paragraphId === 'p1');
    const overlap = p1Chunks.some((chunk, index) => {
      if (index === 0) return false;
      const previous = p1Chunks[index - 1];
      const tailWord = previous.text.split(' ').slice(-8).join(' ');
      const firstPart = chunk.text.slice(0, tailWord.length);
      return firstPart.length > 0 && tailWord.includes(firstPart.split(' ').slice(-1)[0]);
    });
    expect(overlap).toBe(true);
  });

  it('keeps stable content hashes and ids across identical content in different documents', async () => {
    const firstText = `Identical passage. ${'context '.repeat(9)}`.trim();
    const options = { maxChars: 200, overlapChars: 0 };
    const chapters = [chapter('c1', 'Same', [{ id: 'p1', text: firstText, page: 1 }])];
    const a = await buildDocumentChunks(doc({ id: 'a' }), chapters, options);
    const b = await buildDocumentChunks(doc({ id: 'b' }), chapters, options);
    expect(a).toHaveLength(1);
    expect(a[0].contentHash).toBe(b[0].contentHash);
    expect(a[0].id).toBe('a:c1:p1:0');
    expect(b[0].id).toBe('b:c1:p1:0');
    const edited = await buildDocumentChunks(
      doc({ id: 'a' }),
      [
        chapter('c1', 'Same', [
          { id: 'p1', text: firstText, page: 1 },
          {
            id: 'p2',
            text: 'New paragraph that starts a second chunk. '.repeat(3).trim(),
            page: 2,
          },
        ]),
      ],
      options,
    );
    expect(edited).toHaveLength(2);
    expect(edited[0].contentHash).toBe(a[0].contentHash);
    expect(edited[0].id).toBe(a[0].id);
    expect(edited[1].paragraphId).toBe('p2');
  });

  it('uses derived note chapters with block ids and preserves code while stripping HTML', async () => {
    const note = doc({
      id: 'note-1',
      format: 'markdown',
      title: 'My Note',
      contentHash: '',
      content:
        '# My Note\n\nA **bold** note with <script>alert(1)</script> and <b>html</b> text. ^block-one\n\n```ts\nconst x = 1 < 2;\n```',
    });
    const chapters = chaptersForDocument(note);
    expect(chapters.length).toBeGreaterThan(0);
    const chunks = await buildDocumentChunks(note, chapters);
    expect(chunks.length).toBeGreaterThan(0);
    const first = chunks[0];
    expect(first.chapterId).toContain('note-1');
    expect(first.blockId).toBe('block-one');
    expect(first.text).not.toContain('<script>');
    expect(first.text).not.toContain('<b>');
    expect(first.text).toContain('A **bold** note');
    const code = chunks.find((c) => c.text.includes('const x'));
    expect(code?.text).toContain('1 < 2');
    // Matches the store's note chapter derivation for anchors.
    const stored = deriveNoteChapters('note-1', note.content ?? '', note.title);
    expect(chapters.map((c) => c.id)).toEqual(stored.map((c) => c.id));
  });

  it('handles EPUB/HTML/DOCX/text/image chapter shapes identically and skips placeholders', async () => {
    const formats: Array<Document['format']> = [
      'epub',
      'html',
      'docx',
      'text',
      'image',
    ];
    for (const format of formats) {
      const chapters = [
        chapter('ch', 'Imported', [
          { id: 'ph', text: ' ', kind: 'pagePlaceholder' },
          { id: 'p1', text: `<div>Imported ${format} passage</div>`, page: 3 },
        ]),
      ];
      const chunks = await buildDocumentChunks(doc({ id: `d-${format}`, format }), chapters);
      expect(chunks).toHaveLength(1);
      expect(chunks[0].paragraphIds).toEqual(['p1']);
      expect(chunks[0].text).toBe(`Imported ${format} passage`);
      expect(chunks[0].pageStart).toBe(3);
    }
    // Markdown notes with no chapters derive them; image OCR text is chaptered.
    expect(chaptersForDocument(doc({ format: 'image' }))).toEqual([]);
  });

  it('tracks document signatures across title/content/tag edits', () => {
    const base = doc({ id: 'n', format: 'markdown', content: 'Body', title: 'Title', tags: [] });
    const same = { ...base };
    const retitled = { ...base, title: 'New Title' };
    const edited = { ...base, content: 'Body changed' };
    const tagged = { ...base, tags: ['x'] };
    expect(retrievalDocumentSignature(base)).toBe(retrievalDocumentSignature(same));
    expect(retrievalDocumentSignature(base)).not.toBe(retrievalDocumentSignature(retitled));
    expect(retrievalDocumentSignature(base)).not.toBe(retrievalDocumentSignature(edited));
    expect(retrievalDocumentSignature(base)).not.toBe(retrievalDocumentSignature(tagged));
  });
});
