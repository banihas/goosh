// Builds the validated, text-only room snapshot from local documents, local
// notes, or materialized shared notes. Uses deterministic block IDs (explicit
// anchors first, otherwise content hashes) and enforces the same bounds as the
// server. No original file bytes, images, bookmarks, highlights, or settings
// ever enter a snapshot.

import type { Document, StoredChapter } from '../../types';
import { fnv1a32 } from '../hash';
import { deriveNoteChapterLayout } from '../notes';
import { getChapters } from '../storage';
import type {
  RoomBlockKind,
  RoomSnapshot,
  RoomSnapshotBlock,
  RoomSnapshotChapter,
} from './types';

export const ROOM_SNAPSHOT_LIMITS = {
  maxSnapshotBytes: 2 * 1024 * 1024,
  maxBlocks: 5000,
  maxWords: 100000,
  maxChapters: 500,
  maxBlockChars: 12000,
  maxTitleLength: 200,
} as const;

export type RoomSnapshotErrorCode = 'empty' | 'too_large' | 'unsupported';

export class RoomSnapshotError extends Error {
  readonly code: RoomSnapshotErrorCode;

  constructor(message: string, code: RoomSnapshotErrorCode) {
    super(message);
    this.name = 'RoomSnapshotError';
    this.code = code;
  }
}

const BLOCK_ID_RE = /^[^\s\u0000-\u001f\u007f]{1,120}$/;
const textEncoder = new TextEncoder();

function hashId(seed: string): string {
  return `b${fnv1a32(seed).toString(16).padStart(8, '0')}`;
}

function uniqueBlockId(desired: string | undefined, seed: string, used: Set<string>): string {
  const base =
    desired && BLOCK_ID_RE.test(desired) ? desired : hashId(seed);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate) || candidate.length > 120) {
    const tail = `-${suffix}`;
    candidate = `${base.slice(0, 120 - tail.length)}${tail}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function cleanTitle(raw: string | undefined): string {
  const title = (raw ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!title) return 'Untitled';
  return title.slice(0, ROOM_SNAPSHOT_LIMITS.maxTitleLength).trim() || 'Untitled';
}

function countWords(text: string): number {
  const words = text.match(/[\p{L}\p{N}]+/gu);
  return words ? words.length : 0;
}

function mapStoredKind(kind: string): RoomBlockKind {
  switch (kind) {
    case 'heading':
      return 'heading';
    case 'quote':
      return 'quote';
    case 'listItem':
      return 'list';
    case 'code':
      return 'code';
    case 'pagePlaceholder':
      return 'page';
    default:
      return 'paragraph';
  }
}

function stripCodeFence(text: string): string {
  const lines = text.split('\n');
  if (
    lines.length >= 2 &&
    /^(```|~~~)/.test(lines[0].trim()) &&
    /^(```|~~~)\s*$/.test(lines[lines.length - 1].trim())
  ) {
    return lines.slice(1, -1).join('\n');
  }
  return text;
}

function finalizeSnapshot(
  rawTitle: string,
  rawChapters: Array<{ id: string; title: string; blocks: RoomSnapshotBlock[] }>,
  emptyMessage: string,
): RoomSnapshot {
  const chapters: RoomSnapshotChapter[] = rawChapters
    .filter((chapter) => chapter.blocks.length > 0)
    .slice(0, ROOM_SNAPSHOT_LIMITS.maxChapters)
    .map((chapter, index) => ({
      id: `ch-${index + 1}`,
      title: cleanTitle(chapter.title),
      blocks: chapter.blocks,
    }));
  const blocks = chapters.flatMap((chapter) => chapter.blocks);
  if (blocks.length === 0) {
    throw new RoomSnapshotError(emptyMessage, 'empty');
  }
  if (blocks.length > ROOM_SNAPSHOT_LIMITS.maxBlocks) {
    throw new RoomSnapshotError(
      'This item is too large to share in a room (max 5,000 text blocks).',
      'too_large',
    );
  }
  let wordCount = 0;
  for (const block of blocks) {
    if (block.kind === 'page') continue;
    if (block.text.length > ROOM_SNAPSHOT_LIMITS.maxBlockChars) {
      throw new RoomSnapshotError(
        'This item has a text block that is too long to share in a room.',
        'too_large',
      );
    }
    wordCount += countWords(block.text);
  }
  if (wordCount > ROOM_SNAPSHOT_LIMITS.maxWords) {
    throw new RoomSnapshotError(
      'This item is too long to share in a room (max 100,000 words).',
      'too_large',
    );
  }
  const snapshot: RoomSnapshot = {
    version: 1,
    title: cleanTitle(rawTitle),
    chapters,
    blockCount: blocks.length,
    wordCount,
  };
  const bytes = textEncoder.encode(JSON.stringify(snapshot)).byteLength;
  if (bytes > ROOM_SNAPSHOT_LIMITS.maxSnapshotBytes) {
    throw new RoomSnapshotError(
      'This item is too large to share in a room (max 2 MB of text).',
      'too_large',
    );
  }
  return snapshot;
}

/** Build a snapshot from stored chapters (PDF/EPUB/DOCX/HTML/text/OCR). */
export function buildRoomSnapshotFromChapters(
  title: string,
  chapters: StoredChapter[],
  options: { image?: boolean } = {},
): RoomSnapshot {
  const used = new Set<string>();
  const out: Array<{ id: string; title: string; blocks: RoomSnapshotBlock[] }> =
    [];
  chapters.forEach((chapter, chapterIndex) => {
    const blocks: RoomSnapshotBlock[] = [];
    chapter.paragraphs.forEach((paragraph, orderIndex) => {
      const kind = mapStoredKind(paragraph.kind);
      const rawText = paragraph.text ?? '';
      let text = kind === 'code' ? rawText : rawText.trim();
      if (kind === 'page') {
        text = text.trim() || (paragraph.sourcePage > 0 ? `Page ${paragraph.sourcePage}` : 'Page break');
      } else if (!text.trim()) {
        return;
      }
      const seed = `${kind}:${rawText}:${chapterIndex}:${orderIndex}`;
      const id = uniqueBlockId(
        paragraph.blockId,
        seed,
        used,
      );
      const block: RoomSnapshotBlock = { id, kind, text };
      if (paragraph.sourcePage > 0) block.page = paragraph.sourcePage;
      blocks.push(block);
    });
    if (blocks.length > 0) {
      out.push({
        id: `ch-${chapterIndex + 1}`,
        title: chapter.title || title || 'Chapter',
        blocks,
      });
    }
  });
  const emptyMessage = options.image
    ? 'This image has no OCR text to share in a room.'
    : 'This item has no readable text to share in a room.';
  return finalizeSnapshot(title, out, emptyMessage);
}

/** Build a snapshot from Markdown (local notes and materialized shared notes). */
export function buildRoomSnapshotFromMarkdown(
  title: string,
  markdown: string,
): RoomSnapshot {
  const layout = deriveNoteChapterLayout('room', markdown ?? '', title || 'Note');
  const used = new Set<string>();
  const out: Array<{ id: string; title: string; blocks: RoomSnapshotBlock[] }> =
    layout.chapters.map((chapter) => {
      const blocks: RoomSnapshotBlock[] = [];
      chapter.paragraphs.forEach((paragraph, orderIndex) => {
        const kind = mapStoredKind(paragraph.kind);
        const rawText = paragraph.text ?? '';
        let text = kind === 'code' ? stripCodeFence(rawText) : rawText.trim();
        if (kind === 'page') {
          text = text.trim() || 'Page break';
        } else if (!text.trim()) {
          return;
        }
        const seed = `${kind}:${rawText}:${chapter.id}:${orderIndex}`;
        const id = uniqueBlockId(paragraph.blockId, seed, used);
        blocks.push({ id, kind, text });
      });
      return { id: chapter.id, title: chapter.title || title || 'Note', blocks };
    });
  return finalizeSnapshot(
    title,
    out,
    'This note has no text to share in a room.',
  );
}

/** Build a snapshot from a note or Markdown-formatted local document. */
export function buildRoomSnapshotFromDocument(
  document: Document,
  chapters?: StoredChapter[],
): RoomSnapshot {
  if (document.deletedAt) {
    throw new RoomSnapshotError(
      'This item was deleted and can’t be shared in a room.',
      'empty',
    );
  }
  if (document.format === 'markdown' || document.content !== undefined) {
    return buildRoomSnapshotFromMarkdown(
      document.title,
      document.content ?? '',
    );
  }
  if (document.format === 'image') {
    return buildRoomSnapshotFromChapters(document.title, chapters ?? [], {
      image: true,
    });
  }
  if (!chapters || chapters.length === 0) {
    throw new RoomSnapshotError(
      'Open this item once so its text is extracted, then try again.',
      'empty',
    );
  }
  return buildRoomSnapshotFromChapters(document.title, chapters);
}

/** Load the local chapters needed for a document snapshot. */
export async function loadRoomSnapshotForDocument(
  document: Document,
): Promise<RoomSnapshot> {
  if (document.format === 'markdown' || document.content !== undefined) {
    return buildRoomSnapshotFromDocument(document);
  }
  const chapters = await getChapters(document.id);
  return buildRoomSnapshotFromDocument(document, chapters);
}

/** Build a snapshot from a materialized shared note's Markdown. */
export function buildRoomSnapshotFromSharedNote(input: {
  title: string;
  markdown: string;
}): RoomSnapshot {
  return buildRoomSnapshotFromMarkdown(input.title, input.markdown);
}

/** Flatten snapshot blocks for narration and navigation. */
export function flattenRoomBlocks(snapshot: RoomSnapshot): RoomSnapshotBlock[] {
  const blocks: RoomSnapshotBlock[] = [];
  for (const chapter of snapshot.chapters) {
    for (const block of chapter.blocks) blocks.push(block);
  }
  return blocks;
}

/** Find the block nearest a given global index. */
export function roomBlockIndex(snapshot: RoomSnapshot, blockId: string): number {
  return flattenRoomBlocks(snapshot).findIndex((block) => block.id === blockId);
}

export { cleanTitle as cleanRoomSnapshotTitle };
