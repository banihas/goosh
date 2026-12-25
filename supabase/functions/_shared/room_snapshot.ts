// Validated reading-snapshot model for Goosh co-reading rooms (Phase 8c).
// A snapshot contains only rendered plain-text blocks (no original file
// bytes, images, private annotations, settings, or secrets). Every field is
// validated and bounded server-side; unknown fields are rejected.

import {
  cleanMultilineText,
  hasExactKeys,
  isPlainRecord,
  isValidBlockId,
  isValidHighlightColor,
  normalizeOptionalText,
  sanitizeRoomTitle,
  type RoomHighlightColor,
} from './room.ts';

export const ROOM_SNAPSHOT_VERSION = 1 as const;

export const ROOM_BLOCK_KINDS = [
  'heading',
  'paragraph',
  'quote',
  'list',
  'code',
  'page',
] as const;
export type RoomBlockKind = (typeof ROOM_BLOCK_KINDS)[number];

export interface RoomSnapshotBlock {
  id: string;
  kind: RoomBlockKind;
  text: string;
  page?: number;
}

export interface RoomSnapshotChapter {
  id: string;
  title: string;
  blocks: RoomSnapshotBlock[];
}

export interface RoomSnapshot {
  version: 1;
  title: string;
  chapters: RoomSnapshotChapter[];
  blockCount: number;
  wordCount: number;
}

export interface RoomSnapshotLimits {
  maxSnapshotBytes: number;
  maxBlocks: number;
  maxWords: number;
  maxChapters: number;
  maxBlockChars: number;
  maxTitleLength: number;
}

export type SnapshotValidationResult =
  | {
      ok: true;
      snapshot: RoomSnapshot;
      blockIds: string[];
      blockCount: number;
      wordCount: number;
    }
  | { ok: false; reason: string };

const textEncoder = new TextEncoder();

export function countSnapshotWords(snapshot: RoomSnapshot): number {
  let count = 0;
  for (const chapter of snapshot.chapters) {
    for (const block of chapter.blocks) {
      if (block.kind === 'page') continue;
      const words = block.text.match(/[\p{L}\p{N}]+/gu);
      if (words) count += words.length;
    }
  }
  return count;
}

export function snapshotJsonBytes(snapshot: RoomSnapshot): number {
  return textEncoder.encode(JSON.stringify(snapshot)).byteLength;
}

function normalizeBlockText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.replace(/\r\n?/g, '\n');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalized)) {
    return null;
  }
  return normalized;
}

function isBlockKind(value: unknown): value is RoomBlockKind {
  return (
    typeof value === 'string' &&
    (ROOM_BLOCK_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Validate an untrusted snapshot payload against strict shape and size bounds.
 * Server-computed `blockCount`/`wordCount` replace client-provided counts;
 * the client's `blockCount` must match the actual block count.
 */
export function validateRoomSnapshot(
  raw: unknown,
  limits: RoomSnapshotLimits,
): SnapshotValidationResult {
  if (!isPlainRecord(raw)) return { ok: false, reason: 'snapshot_object' };
  if (
    !hasExactKeys(raw, ['version', 'title', 'chapters', 'blockCount', 'wordCount'])
  ) {
    return { ok: false, reason: 'snapshot_fields' };
  }
  if (raw.version !== ROOM_SNAPSHOT_VERSION) {
    return { ok: false, reason: 'snapshot_version' };
  }
  const title = sanitizeRoomTitle(raw.title, limits.maxTitleLength);
  if (!title) return { ok: false, reason: 'snapshot_title' };
  if (!Array.isArray(raw.chapters)) {
    return { ok: false, reason: 'snapshot_chapters' };
  }
  if (raw.chapters.length < 1 || raw.chapters.length > limits.maxChapters) {
    return { ok: false, reason: 'snapshot_chapter_count' };
  }
  if (
    typeof raw.blockCount !== 'number' ||
    !Number.isInteger(raw.blockCount) ||
    raw.blockCount < 0
  ) {
    return { ok: false, reason: 'snapshot_block_count' };
  }
  if (
    typeof raw.wordCount !== 'number' ||
    !Number.isInteger(raw.wordCount) ||
    raw.wordCount < 0 ||
    raw.wordCount > limits.maxWords
  ) {
    return { ok: false, reason: 'snapshot_word_count' };
  }

  const chapterIds = new Set<string>();
  const blockIds: string[] = [];
  const seenBlocks = new Set<string>();
  const chapters: RoomSnapshotChapter[] = [];
  let blockCount = 0;
  let wordCount = 0;

  for (const rawChapter of raw.chapters) {
    if (!isPlainRecord(rawChapter)) {
      return { ok: false, reason: 'chapter_object' };
    }
    if (!hasExactKeys(rawChapter, ['id', 'title', 'blocks'])) {
      return { ok: false, reason: 'chapter_fields' };
    }
    if (!isValidBlockId(rawChapter.id) || chapterIds.has(rawChapter.id)) {
      return { ok: false, reason: 'chapter_id' };
    }
    const chapterTitle = cleanMultilineText(rawChapter.title, {
      maxLength: limits.maxTitleLength,
      minLength: 1,
    });
    if (!chapterTitle) return { ok: false, reason: 'chapter_title' };
    chapterIds.add(rawChapter.id);

    if (!Array.isArray(rawChapter.blocks)) {
      return { ok: false, reason: 'chapter_blocks' };
    }
    if (rawChapter.blocks.length > limits.maxBlocks) {
      return { ok: false, reason: 'too_many_blocks' };
    }
    const blocks: RoomSnapshotBlock[] = [];
    for (const rawBlock of rawChapter.blocks) {
      if (!isPlainRecord(rawBlock)) {
        return { ok: false, reason: 'block_object' };
      }
      if (
        !hasExactKeys(rawBlock, ['id', 'kind', 'text'], ['page'])
      ) {
        return { ok: false, reason: 'block_fields' };
      }
      if (!isValidBlockId(rawBlock.id) || seenBlocks.has(rawBlock.id)) {
        return { ok: false, reason: 'block_id' };
      }
      if (!isBlockKind(rawBlock.kind)) {
        return { ok: false, reason: 'block_kind' };
      }
      const text = normalizeBlockText(rawBlock.text);
      if (text === null) return { ok: false, reason: 'block_text' };
      if (text.length > limits.maxBlockChars) {
        return { ok: false, reason: 'block_too_long' };
      }
      if (rawBlock.kind !== 'page' && text.trim().length === 0) {
        return { ok: false, reason: 'block_empty' };
      }
      if (rawBlock.kind === 'page' && text.trim().length === 0) {
        // Page markers may be generated from the page number at render time.
      }
      let page: number | undefined;
      if (rawBlock.page !== undefined) {
        if (
          typeof rawBlock.page !== 'number' ||
          !Number.isInteger(rawBlock.page) ||
          rawBlock.page < 1 ||
          rawBlock.page > 100000
        ) {
          return { ok: false, reason: 'block_page' };
        }
        page = rawBlock.page;
      }
      const block: RoomSnapshotBlock = {
        id: rawBlock.id,
        kind: rawBlock.kind,
        text: rawBlock.kind === 'code' ? text : text.trim(),
        ...(page !== undefined ? { page } : {}),
      };
      blocks.push(block);
      seenBlocks.add(block.id);
      blockIds.push(block.id);
      blockCount += 1;
      if (blockCount > limits.maxBlocks) {
        return { ok: false, reason: 'too_many_blocks' };
      }
      if (block.kind !== 'page') {
        const words = block.text.match(/[\p{L}\p{N}]+/gu);
        if (words) wordCount += words.length;
        if (wordCount > limits.maxWords) {
          return { ok: false, reason: 'too_many_words' };
        }
      }
    }
    chapters.push({ id: rawChapter.id, title: chapterTitle, blocks });
  }

  if (blockCount < 1) return { ok: false, reason: 'snapshot_empty' };
  if (raw.blockCount !== blockCount) {
    return { ok: false, reason: 'snapshot_block_count_mismatch' };
  }

  const snapshot: RoomSnapshot = {
    version: ROOM_SNAPSHOT_VERSION,
    title,
    chapters,
    blockCount,
    wordCount,
  };
  if (snapshotJsonBytes(snapshot) > limits.maxSnapshotBytes) {
    return { ok: false, reason: 'snapshot_too_large' };
  }
  return { ok: true, snapshot, blockIds, blockCount, wordCount };
}

export function findSnapshotBlock(
  snapshot: RoomSnapshot,
  blockId: string,
): RoomSnapshotBlock | null {
  for (const chapter of snapshot.chapters ?? []) {
    for (const block of chapter.blocks ?? []) {
      if (block.id === blockId) return block;
    }
  }
  return null;
}

export function flattenSnapshotBlocks(
  snapshot: RoomSnapshot,
): RoomSnapshotBlock[] {
  const blocks: RoomSnapshotBlock[] = [];
  for (const chapter of snapshot.chapters ?? []) {
    for (const block of chapter.blocks ?? []) blocks.push(block);
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// Highlight / comment payload validation
// ---------------------------------------------------------------------------

export interface ValidatedHighlightInput {
  blockId: string;
  quote: string;
  startOffset: number | null;
  endOffset: number | null;
  color: RoomHighlightColor;
  note: string;
}

export function validateHighlightInput(
  raw: unknown,
  snapshot: RoomSnapshot,
  limits: { maxQuoteLength: number; maxNoteLength: number },
): { ok: true; value: ValidatedHighlightInput } | { ok: false; reason: string } {
  if (!isPlainRecord(raw)) return { ok: false, reason: 'highlight_object' };
  if (
    !hasExactKeys(
      raw,
      ['blockId', 'quote'],
      ['startOffset', 'endOffset', 'color', 'note'],
    )
  ) {
    return { ok: false, reason: 'highlight_fields' };
  }
  if (!isValidBlockId(raw.blockId)) {
    return { ok: false, reason: 'highlight_block_id' };
  }
  const block = findSnapshotBlock(snapshot, raw.blockId);
  if (!block) return { ok: false, reason: 'highlight_block_missing' };

  const quote = normalizeOptionalText(raw.quote, limits.maxQuoteLength);
  if (!quote.ok || quote.value.trim().length === 0) {
    return { ok: false, reason: 'highlight_quote' };
  }
  const note = normalizeOptionalText(raw.note, limits.maxNoteLength);
  if (!note.ok) return { ok: false, reason: 'highlight_note' };
  const color = raw.color === undefined ? 'amber' : raw.color;
  if (!isValidHighlightColor(color)) {
    return { ok: false, reason: 'highlight_color' };
  }

  const hasStart = raw.startOffset !== undefined && raw.startOffset !== null;
  const hasEnd = raw.endOffset !== undefined && raw.endOffset !== null;
  if (hasStart !== hasEnd) {
    return { ok: false, reason: 'highlight_offsets' };
  }
  let startOffset: number | null = null;
  let endOffset: number | null = null;
  if (hasStart && hasEnd) {
    if (
      typeof raw.startOffset !== 'number' ||
      typeof raw.endOffset !== 'number' ||
      !Number.isInteger(raw.startOffset) ||
      !Number.isInteger(raw.endOffset)
    ) {
      return { ok: false, reason: 'highlight_offsets' };
    }
    startOffset = raw.startOffset;
    endOffset = raw.endOffset;
    if (
      startOffset < 0 ||
      endOffset <= startOffset ||
      endOffset > block.text.length
    ) {
      return { ok: false, reason: 'highlight_offsets_bounds' };
    }
    if (block.text.slice(startOffset, endOffset) !== quote.value) {
      return { ok: false, reason: 'highlight_quote_mismatch' };
    }
  } else if (!block.text.includes(quote.value)) {
    return { ok: false, reason: 'highlight_quote_missing' };
  }

  return {
    ok: true,
    value: {
      blockId: raw.blockId,
      quote: quote.value,
      startOffset,
      endOffset,
      color,
      note: note.value,
    },
  };
}

export interface ValidatedCommentInput {
  blockId: string | null;
  quote: string | null;
  parentId: string | null;
  body: string;
}

export function validateCommentInput(
  raw: unknown,
  snapshot: RoomSnapshot,
  limits: { maxCommentLength: number; maxCommentQuoteLength: number },
): { ok: true; value: ValidatedCommentInput } | { ok: false; reason: string } {
  if (!isPlainRecord(raw)) return { ok: false, reason: 'comment_object' };
  if (
    !hasExactKeys(raw, ['body'], ['blockId', 'quote', 'parentId'])
  ) {
    return { ok: false, reason: 'comment_fields' };
  }
  const body = cleanMultilineText(raw.body, {
    maxLength: limits.maxCommentLength,
    minLength: 1,
  });
  if (!body) return { ok: false, reason: 'comment_body' };

  let blockId: string | null = null;
  if (raw.blockId !== undefined && raw.blockId !== null) {
    if (!isValidBlockId(raw.blockId)) {
      return { ok: false, reason: 'comment_block_id' };
    }
    if (!findSnapshotBlock(snapshot, raw.blockId)) {
      return { ok: false, reason: 'comment_block_missing' };
    }
    blockId = raw.blockId;
  }

  let quote: string | null = null;
  if (raw.quote !== undefined && raw.quote !== null) {
    const cleaned = cleanMultilineText(raw.quote, {
      maxLength: limits.maxCommentQuoteLength,
      minLength: 1,
    });
    if (cleaned === null) return { ok: false, reason: 'comment_quote' };
    quote = cleaned;
  }

  let parentId: string | null = null;
  if (raw.parentId !== undefined && raw.parentId !== null) {
    if (
      typeof raw.parentId !== 'string' ||
      !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
        raw.parentId,
      )
    ) {
      return { ok: false, reason: 'comment_parent' };
    }
    parentId = raw.parentId;
  }

  return { ok: true, value: { blockId, quote, parentId, body } };
}

/** Validate a reply's parent row (same room, root, not deleted). */
export function validateCommentParent(
  parent: Record<string, unknown> | null,
  roomId: string,
): boolean {
  if (!parent) return false;
  if (parent.room_id !== roomId) return false;
  if (parent.parent_id !== null && parent.parent_id !== undefined) return false;
  if (parent.deleted_at !== null && parent.deleted_at !== undefined) return false;
  return true;
}
