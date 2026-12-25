import { describe, expect, it } from 'vitest';
import {
  base64UrlDecodeBytes,
  base64UrlEncodeBytes,
  buildRoomTopic,
  deriveRoomChannelKey,
  generateRoomInviteToken,
  hashRoomInviteToken,
  isInviteTokenFormat,
  issueRoomGuestToken,
  verifyRoomGuestToken,
} from '../../../../supabase/functions/_shared/room_crypto';
import {
  buildRoomSnapshotFromChapters,
  buildRoomSnapshotFromDocument,
  buildRoomSnapshotFromMarkdown,
  buildRoomSnapshotFromSharedNote,
  flattenRoomBlocks,
  ROOM_SNAPSHOT_LIMITS,
  RoomSnapshotError,
} from '../lib/rooms/snapshot';
import {
  validateCommentInput,
  validateHighlightInput,
  validateRoomSnapshot,
} from '../../../../supabase/functions/_shared/room_snapshot';
import {
  normalizeDisplayName,
  normalizeCommentBody,
  sanitizeRoomTitle,
  sanitizeSourceLabel,
} from '../../../../supabase/functions/_shared/room';
import {
  createThrottle,
  RoomFollowEngine,
  resolveFollowScrollTarget,
} from '../lib/rooms/follow';
import {
  buildRoomChannelTopic,
  parseRoomPresence,
  sanitizeBroadcastPayload,
} from '../lib/rooms/realtime';
import { RoomNarrator, type RoomSpeechAdapter } from '../lib/rooms/narration';
import { materializeSharedNoteMarkdown } from '../lib/rooms/sharedSource';
import type { Document, StoredChapter } from '../types';
import type { SharedNoteState } from '../lib/collab/types';
import * as Y from 'yjs';

const ROOM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GUEST_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SECRET = 'test-room-token-secret-0123456789abcdef';
const CHANNEL_SECRET = 'test-room-channel-secret-0123456789abcdef';
const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
const NOW_SEC = Math.floor(NOW_MS / 1000);

interface SnapshotInputFixture {
  version: number;
  title: string;
  chapters: Array<{
    id: string;
    title: string;
    blocks: Array<Record<string, unknown>>;
  }>;
  blockCount: number;
  wordCount: number;
  [key: string]: unknown;
}

function sampleSnapshotInput(): SnapshotInputFixture {
  return {
    version: 1,
    title: '  <b>Chapter One</b>  ',
    chapters: [
      {
        id: 'ch-1',
        title: 'Opening',
        blocks: [
          { id: 'b-1', kind: 'heading', text: 'A Heading', page: 1 },
          { id: 'b-2', kind: 'paragraph', text: 'Shared reading text.', page: 1 },
          { id: 'b-3', kind: 'page', text: 'Page 2', page: 2 },
        ],
      },
    ],
    blockCount: 3,
    wordCount: 5,
  };
}

const LIMITS = {
  maxSnapshotBytes: 2 * 1024 * 1024,
  maxBlocks: 5000,
  maxWords: 100000,
  maxChapters: 500,
  maxBlockChars: 12000,
  maxTitleLength: 200,
};

describe('room crypto', () => {
  it('generates and hashes invite tokens deterministically', async () => {
    const fixed = (length: number) => new Uint8Array(length).fill(7);
    const token = generateRoomInviteToken(fixed);
    expect(isInviteTokenFormat(token)).toBe(true);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const hash = await hashRoomInviteToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(await hashRoomInviteToken(token));
    expect(hash).not.toContain(token);
    expect(base64UrlDecodeBytes(base64UrlEncodeBytes(new Uint8Array([1, 2, 250])))).toEqual(
      new Uint8Array([1, 2, 250]),
    );
  });

  it('issues and verifies guest tokens bound to room/guest/expiry', async () => {
    const token = await issueRoomGuestToken({
      secret: SECRET,
      nowMs: NOW_MS,
      roomId: ROOM_ID,
      guestId: GUEST_ID,
      expiresAtMs: NOW_MS + 3_600_000,
    });
    expect(token).not.toContain(SECRET);
    const verified = await verifyRoomGuestToken(token, {
      secret: SECRET,
      nowMs: NOW_MS + 1000,
      roomId: ROOM_ID,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.payload.roomId).toBe(ROOM_ID);
      expect(verified.payload.guestId).toBe(GUEST_ID);
      expect(verified.payload.exp).toBe(NOW_SEC + 3600);
    }
    // Tampered signature
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(await verifyRoomGuestToken(tampered, { secret: SECRET, nowMs: NOW_MS })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
    // Tampered payload (different guest id) fails signature
    const [payload, sig] = token.split('.');
    const decoded = JSON.parse(new TextDecoder().decode(base64UrlDecodeBytes(payload)!));
    decoded.guestId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const forgedPayload = base64UrlEncodeBytes(
      new TextEncoder().encode(JSON.stringify(decoded)),
    );
    expect(
      await verifyRoomGuestToken(`${forgedPayload}.${sig}`, { secret: SECRET, nowMs: NOW_MS }),
    ).toEqual({ ok: false, reason: 'bad_signature' });
    // Wrong room binding
    expect(
      await verifyRoomGuestToken(token, {
        secret: SECRET,
        nowMs: NOW_MS,
        roomId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      }),
    ).toEqual({ ok: false, reason: 'wrong_room' });
    // Expired
    expect(
      await verifyRoomGuestToken(token, { secret: SECRET, nowMs: NOW_MS + 3_600_000 }),
    ).toEqual({ ok: false, reason: 'expired' });
    // Secret mismatch and missing secret fail closed
    expect(
      await verifyRoomGuestToken(token, { secret: `${SECRET}-other`, nowMs: NOW_MS }),
    ).toEqual({ ok: false, reason: 'bad_signature' });
    expect(await verifyRoomGuestToken(token, { secret: '', nowMs: NOW_MS })).toEqual({
      ok: false,
      reason: 'missing_secret',
    });
    // Malformed
    expect(await verifyRoomGuestToken('nodot', { secret: SECRET, nowMs: NOW_MS })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    await expect(
      issueRoomGuestToken({
        secret: '',
        nowMs: NOW_MS,
        roomId: ROOM_ID,
        guestId: GUEST_ID,
        expiresAtMs: NOW_MS + 1000,
      }),
    ).rejects.toThrow('missing_token_secret');
  });

  it('derives deterministic room-scoped channel keys', async () => {
    const keyA = await deriveRoomChannelKey(ROOM_ID, CHANNEL_SECRET);
    const keyB = await deriveRoomChannelKey(ROOM_ID, CHANNEL_SECRET);
    const other = await deriveRoomChannelKey(
      'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      CHANNEL_SECRET,
    );
    const otherSecret = await deriveRoomChannelKey(ROOM_ID, `${CHANNEL_SECRET}-x`);
    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(other);
    expect(keyA).not.toBe(otherSecret);
    expect(keyA).not.toContain(CHANNEL_SECRET);
    expect(buildRoomTopic(ROOM_ID, keyA)).toBe(`room:${ROOM_ID}:${keyA}`);
    expect(buildRoomChannelTopic(ROOM_ID, keyA)).toBe(buildRoomTopic(ROOM_ID, keyA));
    await expect(deriveRoomChannelKey(ROOM_ID, '')).rejects.toThrow('missing_channel_secret');
  });
});

describe('snapshot validation', () => {
  it('accepts a valid snapshot and normalizes title', () => {
    const result = validateRoomSnapshot(sampleSnapshotInput(), LIMITS);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.snapshot.title).toBe('Chapter One');
      expect(result.blockIds).toEqual(['b-1', 'b-2', 'b-3']);
      expect(result.blockCount).toBe(3);
      expect(result.wordCount).toBe(5);
      const blocks = flattenRoomBlocks(result.snapshot);
      expect(blocks[2].page).toBe(2);
    }
  });

  it('rejects unknown fields, duplicate ids, bad kinds, oversize, and wrong counts', () => {
    const withUnknown = { ...sampleSnapshotInput(), extra: 'leak' };
    expect(validateRoomSnapshot(withUnknown, LIMITS)).toEqual({
      ok: false,
      reason: 'snapshot_fields',
    });
    const dupChapter = sampleSnapshotInput();
    dupChapter.chapters.push({
      id: 'ch-1',
      title: 'Dup',
      blocks: [{ id: 'b-9', kind: 'paragraph', text: 'hi' }],
    });
    expect(validateRoomSnapshot(dupChapter, LIMITS).ok).toBe(false);
    const dupBlock = sampleSnapshotInput();
    dupBlock.chapters[0].blocks.push({ id: 'b-2', kind: 'paragraph', text: 'dup' });
    dupBlock.blockCount = 4;
    expect(validateRoomSnapshot(dupBlock, LIMITS)).toEqual({
      ok: false,
      reason: 'block_id',
    });
    const badKind = JSON.parse(
      JSON.stringify(sampleSnapshotInput()),
    ) as { chapters: Array<{ blocks: Array<Record<string, unknown>> }> };
    badKind.chapters[0].blocks[0].kind = 'image';
    expect(validateRoomSnapshot(badKind, LIMITS)).toEqual({
      ok: false,
      reason: 'block_kind',
    });
    const mismatch = sampleSnapshotInput();
    mismatch.blockCount = 4;
    expect(validateRoomSnapshot(mismatch, LIMITS)).toEqual({
      ok: false,
      reason: 'snapshot_block_count_mismatch',
    });
    const tooManyWords = sampleSnapshotInput();
    tooManyWords.wordCount = 100_001;
    expect(validateRoomSnapshot(tooManyWords, LIMITS).ok).toBe(false);
    const tooManyBlocks = sampleSnapshotInput();
    tooManyBlocks.chapters[0].blocks = Array.from({ length: 6 }, (_, i) => ({
      id: `b-${i}`,
      kind: 'paragraph',
      text: 'word',
    }));
    tooManyBlocks.blockCount = 6;
    expect(validateRoomSnapshot(tooManyBlocks, { ...LIMITS, maxBlocks: 5 })).toEqual({
      ok: false,
      reason: 'too_many_blocks',
    });
    const hugeText = sampleSnapshotInput();
    hugeText.chapters[0].blocks[1].text = 'x'.repeat(12001);
    expect(validateRoomSnapshot(hugeText, LIMITS)).toEqual({
      ok: false,
      reason: 'block_too_long',
    });
    const controlChars = sampleSnapshotInput();
    controlChars.chapters[0].blocks[1].text = 'bad\u0000text';
    expect(validateRoomSnapshot(controlChars, LIMITS)).toEqual({
      ok: false,
      reason: 'block_text',
    });
    const missingTitle = JSON.parse(
      JSON.stringify(sampleSnapshotInput()),
    ) as Record<string, unknown>;
    missingTitle.title = '<b> </b>';
    expect(validateRoomSnapshot(missingTitle, LIMITS)).toEqual({
      ok: false,
      reason: 'snapshot_title',
    });
    const empty = { ...sampleSnapshotInput(), chapters: [], blockCount: 0 };
    expect(validateRoomSnapshot(empty, LIMITS).ok).toBe(false);
  });

  it('validates highlight inputs against snapshot blocks and offsets', () => {
    const validation = validateRoomSnapshot(sampleSnapshotInput(), LIMITS);
    if (!validation.ok) throw new Error('fixture invalid');
    const snapshot = validation.snapshot;
    const good = validateHighlightInput(
      {
        blockId: 'b-2',
        quote: 'reading',
        startOffset: 7,
        endOffset: 14,
        color: 'teal',
        note: 'Nice',
      },
      snapshot,
      { maxQuoteLength: 2000, maxNoteLength: 1000 },
    );
    expect(good.ok).toBe(true);
    // Quote missing from block
    expect(
      validateHighlightInput({ blockId: 'b-2', quote: 'nowhere' }, snapshot, {
        maxQuoteLength: 2000,
        maxNoteLength: 1000,
      }),
    ).toEqual({ ok: false, reason: 'highlight_quote_missing' });
    // Block not in snapshot
    expect(
      validateHighlightInput({ blockId: 'missing', quote: 'x' }, snapshot, {
        maxQuoteLength: 2000,
        maxNoteLength: 1000,
      }),
    ).toEqual({ ok: false, reason: 'highlight_block_missing' });
    // Offset mismatch
    expect(
      validateHighlightInput(
        { blockId: 'b-2', quote: 'reading', startOffset: 0, endOffset: 7 },
        snapshot,
        { maxQuoteLength: 2000, maxNoteLength: 1000 },
      ),
    ).toEqual({ ok: false, reason: 'highlight_quote_mismatch' });
    // Unknown color / unknown field / overlong note
    expect(
      validateHighlightInput({ blockId: 'b-2', quote: 'reading', color: 'pink' }, snapshot, {
        maxQuoteLength: 2000,
        maxNoteLength: 1000,
      }),
    ).toEqual({ ok: false, reason: 'highlight_color' });
    expect(
      validateHighlightInput({ blockId: 'b-2', quote: 'reading', html: '<b>' }, snapshot, {
        maxQuoteLength: 2000,
        maxNoteLength: 1000,
      }),
    ).toEqual({ ok: false, reason: 'highlight_fields' });
    expect(
      validateHighlightInput(
        { blockId: 'b-2', quote: 'reading', note: 'x'.repeat(1001) },
        snapshot,
        { maxQuoteLength: 2000, maxNoteLength: 1000 },
      ),
    ).toEqual({ ok: false, reason: 'highlight_note' });
  });

  it('validates comment inputs', () => {
    const validation = validateRoomSnapshot(sampleSnapshotInput(), LIMITS);
    if (!validation.ok) throw new Error('fixture invalid');
    const snapshot = validation.snapshot;
    const limits = { maxCommentLength: 2000, maxCommentQuoteLength: 1000 };
    expect(validateCommentInput({ body: 'Hello' }, snapshot, limits).ok).toBe(true);
    expect(
      validateCommentInput({ body: 'x'.repeat(2001) }, snapshot, limits),
    ).toEqual({ ok: false, reason: 'comment_body' });
    expect(validateCommentInput({ body: '   ' }, snapshot, limits)).toEqual({
      ok: false,
      reason: 'comment_body',
    });
    expect(
      validateCommentInput({ body: 'hi', blockId: 'missing' }, snapshot, limits),
    ).toEqual({ ok: false, reason: 'comment_block_missing' });
    expect(
      validateCommentInput({ body: 'hi', blockId: 'b-2' }, snapshot, limits).ok,
    ).toBe(true);
    expect(
      validateCommentInput({ body: 'hi', parentId: 'not-a-uuid' }, snapshot, limits),
    ).toEqual({ ok: false, reason: 'comment_parent' });
    expect(
      validateCommentInput({ body: 'hi', unknown: true }, snapshot, limits),
    ).toEqual({ ok: false, reason: 'comment_fields' });
  });

  it('sanitizes titles, display names, source labels, and comment bodies', () => {
    expect(sanitizeRoomTitle('<b>Hello</b>   world', 200)).toBe('Hello world');
    expect(sanitizeRoomTitle('', 200)).toBeNull();
    expect(sanitizeRoomTitle('x'.repeat(201), 200)).toBeNull();
    expect(sanitizeSourceLabel('Reading/notes.pdf', 200)).toBeNull();
    expect(sanitizeSourceLabel('..\\secret.txt', 200)).toBeNull();
    expect(sanitizeSourceLabel('Chapter 3 — Reading notes', 200)).toBe(
      'Chapter 3 — Reading notes',
    );
    expect(normalizeDisplayName('  Sam   Reader ', 40)).toEqual({
      ok: true,
      name: 'Sam Reader',
    });
    expect(normalizeDisplayName('Sam\nReader', 40)).toEqual({ ok: false });
    expect(normalizeDisplayName('', 40)).toEqual({ ok: false });
    expect(normalizeDisplayName('x'.repeat(41), 40)).toEqual({ ok: false });
    expect(normalizeCommentBody('  line 1\nline 2  ', 2000)).toBe('line 1\nline 2');
    expect(normalizeCommentBody('bad\u0007', 2000)).toBeNull();
  });
});

describe('client snapshot builder', () => {
  it('builds deterministic block ids and limits from stored chapters', () => {
    const chapters: StoredChapter[] = [
      {
        id: 'c1',
        documentId: 'doc-1',
        title: 'One',
        orderIndex: 0,
        startPage: 1,
        paragraphs: [
          {
            id: 'p1',
            documentId: 'doc-1',
            chapterId: 'c1',
            orderIndex: 0,
            kind: 'heading',
            text: 'Opening',
            sourcePage: 1,
            blockId: 'opening',
          },
          {
            id: 'p2',
            documentId: 'doc-1',
            chapterId: 'c1',
            orderIndex: 1,
            kind: 'body',
            text: 'First paragraph.',
            sourcePage: 1,
          },
          {
            id: 'p3',
            documentId: 'doc-1',
            chapterId: 'c1',
            orderIndex: 2,
            kind: 'body',
            text: '   ',
            sourcePage: 1,
          },
          {
            id: 'p4',
            documentId: 'doc-1',
            chapterId: 'c1',
            orderIndex: 3,
            kind: 'code',
            text: 'const x = 1;\nconst y = 2;',
            sourcePage: 2,
          },
        ],
      },
    ];
    const first = buildRoomSnapshotFromChapters('My Book', chapters);
    const second = buildRoomSnapshotFromChapters('My Book', chapters);
    expect(first).toEqual(second);
    expect(first.version).toBe(1);
    expect(first.title).toBe('My Book');
    expect(first.chapters).toHaveLength(1);
    const blocks = flattenRoomBlocks(first);
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toMatchObject({ id: 'opening', kind: 'heading', text: 'Opening', page: 1 });
    // Duplicate anchor gets unique suffix
    expect(new Set(blocks.map((block) => block.id)).size).toBe(3);
    expect(blocks[1].page).toBe(1);
    expect(blocks[2].kind).toBe('code');
    expect(blocks[2].text).toBe('const x = 1;\nconst y = 2;');
    expect(first.wordCount).toBeGreaterThan(0);
    // Validates against server rules
    expect(validateRoomSnapshot(first, ROOM_SNAPSHOT_LIMITS).ok).toBe(true);
  });

  it('handles duplicate explicit anchors and page markers', () => {
    const chapters: StoredChapter[] = [
      {
        id: 'c1',
        documentId: 'doc',
        title: 'One',
        orderIndex: 0,
        startPage: 1,
        paragraphs: [
          { id: 'p1', documentId: 'doc', chapterId: 'c1', orderIndex: 0, kind: 'body', text: 'A', sourcePage: 1, blockId: 'same' },
          { id: 'p2', documentId: 'doc', chapterId: 'c1', orderIndex: 1, kind: 'body', text: 'B', sourcePage: 1, blockId: 'same' },
          { id: 'p3', documentId: 'doc', chapterId: 'c1', orderIndex: 2, kind: 'pagePlaceholder', text: '', sourcePage: 4 },
        ],
      },
    ];
    const snapshot = buildRoomSnapshotFromChapters('Book', chapters);
    const blocks = flattenRoomBlocks(snapshot);
    expect(blocks.map((block) => block.id)).toEqual(['same', 'same-2', blocks[2].id]);
    expect(blocks[2]).toMatchObject({ kind: 'page', text: 'Page 4', page: 4 });
  });

  it('rejects empty, image-without-OCR, and oversized items', () => {
    expect(() =>
      buildRoomSnapshotFromMarkdown('Empty', '   \n\n  '),
    ).toThrow(RoomSnapshotError);
    const imageDoc = {
      id: 'img',
      format: 'image',
      title: 'Scan',
      content: undefined,
    } as unknown as Document;
    expect(() => buildRoomSnapshotFromDocument(imageDoc, [])).toThrow(
      /no OCR text/i,
    );
    const parsedOcr = buildRoomSnapshotFromDocument(imageDoc, [
      {
        id: 'c',
        documentId: 'img',
        title: 'Page 1',
        orderIndex: 0,
        startPage: 1,
        paragraphs: [
          { id: 'p', documentId: 'img', chapterId: 'c', orderIndex: 0, kind: 'body', text: 'OCR text', sourcePage: 1 },
        ],
      },
    ]);
    expect(parsedOcr.blockCount).toBe(1);

    const deletedDoc = {
      id: 'd',
      format: 'markdown',
      title: 'Gone',
      content: 'text',
      deletedAt: 123,
    } as unknown as Document;
    expect(() => buildRoomSnapshotFromDocument(deletedDoc, [])).toThrow(
      /deleted/i,
    );

    const paragraph = Array.from({ length: 2000 }, () => 'word').join(' ');
    const manyWords = Array.from({ length: 60 }, () => paragraph).join('\n\n');
    expect(() => buildRoomSnapshotFromMarkdown('Big', manyWords)).toThrow(
      /100,000 words/,
    );
  });

  it('builds notes from markdown and keeps block text only', () => {
    const snapshot = buildRoomSnapshotFromMarkdown('Lecture notes', [
      '# Part One',
      '',
      'First paragraph with **bold** text.',
      '',
      '> A quoted line.',
      '',
      '- list item',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '',
      '# Part Two',
      '',
      'Second paragraph.',
    ].join('\n'));
    expect(snapshot.chapters).toHaveLength(2);
    expect(snapshot.chapters[0].title).toContain('Part One');
    const kinds = flattenRoomBlocks(snapshot).map((block) => block.kind);
    expect(kinds).toContain('paragraph');
    expect(kinds).toContain('quote');
    expect(kinds).toContain('list');
    expect(kinds).toContain('code');
    const code = flattenRoomBlocks(snapshot).find((block) => block.kind === 'code');
    expect(code?.text).toContain('const a = 1;');
    expect(code?.text).not.toContain('```');
    expect(validateRoomSnapshot(snapshot, ROOM_SNAPSHOT_LIMITS).ok).toBe(true);
  });

  it('materializes shared notes from Yjs state and falls back to compacted markdown', async () => {
    const doc = new Y.Doc();
    doc.getText('markdown').insert(0, '# Shared\n\nLive co-edited text.');
    const snapshotUpdate = Y.encodeStateAsUpdate(doc);
    const state: SharedNoteState = {
      id: 'note-1',
      workspaceId: 'ws-1',
      title: 'Shared Note',
      markdown: '# Shared\n\nOld compacted text.',
      snapshot: snapshotUpdate,
      snapshotSeq: 1,
      latestSeq: 1,
      updates: [],
      hasMore: false,
      createdBy: null,
      updatedBy: null,
      createdAt: NOW_MS,
      updatedAt: NOW_MS,
      role: 'owner',
      canEdit: true,
      canComment: true,
    };
    const markdown = materializeSharedNoteMarkdown(state);
    expect(markdown).toContain('Live co-edited text.');
    const snapshot = buildRoomSnapshotFromSharedNote({
      title: 'Shared Note',
      markdown,
    });
    expect(snapshot.blockCount).toBeGreaterThan(0);
    expect(
      materializeSharedNoteMarkdown({ ...state, snapshot: null, updates: [] }),
    ).toBe('# Shared\n\nOld compacted text.');
  });
});

describe('follow engine and throttle', () => {
  it('throttles host positions with a trailing flush', () => {
    let now = 0;
    const sent: number[] = [];
    const timers: Array<{ fn: () => void; at: number }> = [];
    const throttle = createThrottle<number>((value) => sent.push(value), 200, {
      nowMs: () => now,
      schedule: (fn, ms) => {
        timers.push({ fn, at: now + ms });
        return timers.length;
      },
      cancel: (id) => {
        timers[id - 1] = { fn: () => undefined, at: -1 };
      },
    });
    throttle.push(1);
    expect(sent).toEqual([1]);
    throttle.push(2);
    throttle.push(3);
    expect(sent).toEqual([1]);
    expect(timers).toHaveLength(1);
    now += 200;
    timers[0].fn();
    expect(sent).toEqual([1, 3]);
  });

  it('pauses follow on follower scroll and resumes to latest host position', () => {
    const changes: string[] = [];
    const engine = new RoomFollowEngine({
      isHost: false,
      followDefault: true,
      onFollowChange: (following, reason) => changes.push(`${following}:${reason}`),
      onBroadcastPosition: () => undefined,
    });
    engine.receiveHostPosition({ mode: 'reading', blockId: 'b-2', percent: 10 });
    expect(engine.following).toBe(true);
    engine.handleFollowerScroll();
    expect(engine.following).toBe(false);
    expect(engine.pause).toBe('user-scroll');
    expect(changes).toEqual(['false:paused-by-scroll']);
    engine.receiveHostPosition({ mode: 'reading', blockId: 'b-4', percent: 30 });
    engine.setFollowing(true);
    expect(engine.following).toBe(true);
    expect(engine.pause).toBeNull();
    expect(changes[changes.length - 1]).toBe('true:resumed');
    engine.handleHostLeft();
    expect(engine.following).toBe(false);
    expect(changes[changes.length - 1]).toBe('false:host-left');
  });

  it('broadcasts host positions and respects default follow setting', () => {
    const sent: Array<{ mode: string; blockId: string; percent: number }> = [];
    let now = 0;
    const timers: Array<() => void> = [];
    const host = new RoomFollowEngine({
      isHost: true,
      followDefault: true,
      nowMs: () => now,
      schedule: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      cancel: () => undefined,
      onBroadcastPosition: (position) => sent.push(position),
    });
    host.reportHostPosition({ mode: 'reading', blockId: 'b-1', percent: 0 });
    host.reportHostPosition({ mode: 'listening', blockId: 'b-2', percent: 25 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ mode: 'reading', blockId: 'b-1', percent: 0 });
    now = 250;
    timers[0]?.();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ mode: 'listening', blockId: 'b-2', percent: 25 });

    const follower = new RoomFollowEngine({ isHost: false, followDefault: false });
    follower.receiveHostPosition({ mode: 'reading', blockId: 'b-1', percent: 0 });
    expect(follower.following).toBe(false);
  });

  it('resolves scroll targets from block offsets and percent', () => {
    expect(
      resolveFollowScrollTarget({
        container: { scrollHeight: 2000, clientHeight: 500 },
        blockElement: { offsetTop: 700, offsetHeight: 100 },
        percent: 50,
      }),
    ).toBe(590);
    expect(
      resolveFollowScrollTarget({
        container: { scrollHeight: 2000, clientHeight: 500 },
        blockElement: null,
        percent: 50,
      }),
    ).toBe(750);
    expect(
      resolveFollowScrollTarget({
        container: null,
        blockElement: null,
        percent: 50,
      }),
    ).toBeNull();
  });
});

describe('realtime payload parsing and sanitization', () => {
  it('strips content and tokens from broadcast payloads', () => {
    const sanitized = sanitizeBroadcastPayload({
      roomId: ROOM_ID,
      sessionId: 's1',
      snapshot: { chapters: [] },
      guestToken: 'secret-token',
      body: 'private comment body',
      quote: 'highlighted text',
      highlights: [{ id: 'h1' }],
      position: { mode: 'listening', blockId: 'b-1', percent: 150 },
    });
    expect(sanitized).toEqual({
      roomId: ROOM_ID,
      sessionId: 's1',
      position: { mode: 'listening', blockId: 'b-1', percent: 100 },
    });
    const huge = sanitizeBroadcastPayload({
      roomId: ROOM_ID,
      a: 'x'.repeat(2000),
      b: 'y'.repeat(2000),
      c: 'z'.repeat(2000),
      d: 'w'.repeat(2000),
      e: 'v'.repeat(2000),
    });
    expect(huge).toEqual({ roomId: ROOM_ID, truncated: true });
  });

  it('parses presence with safe color tokens only', () => {
    const parsed = parseRoomPresence({
      sessionId: 's1',
      role: 'guest',
      displayName: 'Sam',
      color: 'red',
      position: { mode: 'reading', blockId: 'b-1', percent: 50 },
      following: true,
    });
    expect(parsed?.color.startsWith('var(--')).toBe(true);
    expect(parseRoomPresence({ sessionId: 's1', role: 'intruder', displayName: 'x' })).toBeNull();
    expect(
      parseRoomPresence({
        sessionId: 's1',
        role: 'host',
        displayName: 'Host',
        color: 'var(--accent-text)',
        position: { mode: 'reading', blockId: 'b-1', percent: 0 },
        following: false,
      })?.color,
    ).toBe('var(--accent-text)');
  });
});

describe('room narrator', () => {
  function fakeSpeech(): RoomSpeechAdapter & {
    spoken: string[];
    stopped: number;
  } {
    const adapter = {
      spoken: [] as string[],
      stopped: 0,
      supported: () => true,
      speak: (utterance: { text: string; onstart?: (() => void) | null; onboundary?: ((e: { charIndex?: number }) => void) | null; onend?: (() => void) | null }) => {
        adapter.spoken.push(utterance.text);
        utterance.onstart?.();
        utterance.onboundary?.({ charIndex: Math.floor(utterance.text.length / 2) });
        utterance.onend?.();
      },
      cancel: () => {
        adapter.stopped += 1;
      },
      pause: () => undefined,
      resume: () => undefined,
      paused: () => false,
      speaking: () => false,
      createUtterance: (text: string) => ({
        text,
        lang: 'en-US',
        rate: 1,
        onstart: null,
        onboundary: null,
        onend: null,
        onerror: null,
      }),
    };
    return adapter;
  }

  it('reads blocks sequentially and reports listening positions', () => {
    const speech = fakeSpeech();
    const progress: Array<{ blockId: string; percent: number; speaking: boolean }> = [];
    let finished = 0;
    const narrator = new RoomNarrator({
      speech,
      onProgress: (item) => progress.push(item),
      onFinished: () => {
        finished += 1;
      },
    });
    const snapshot = buildRoomSnapshotFromMarkdown('N', 'First paragraph.\n\nSecond paragraph.');
    const started = narrator.start(flattenRoomBlocks(snapshot), 0);
    expect(started).toBe(true);
    const reading = progress.filter((item) => item.speaking);
    expect(reading.length).toBeGreaterThanOrEqual(2);
    expect(new Set(reading.map((item) => item.blockId)).size).toBe(2);
    expect(reading.some((item) => item.percent === 50)).toBe(true);
    expect(finished).toBe(1);
    expect(speech.spoken).toEqual(['First paragraph.', 'Second paragraph.']);
  });

  it('reports unsupported speech clearly and stops cleanly', () => {
    const messages: string[] = [];
    const unsupported = new RoomNarrator({
      speech: {
        ...fakeSpeech(),
        supported: () => false,
      },
      onProgress: () => undefined,
      onUnsupported: (message) => messages.push(message),
    });
    expect(unsupported.start([{ id: 'b', kind: 'paragraph', text: 'hi' }], 0)).toBe(false);
    expect(messages[0]).toMatch(/unsupported/i);

    const speech = fakeSpeech();
    const narrator = new RoomNarrator({ speech, onProgress: () => undefined });
    narrator.start([{ id: 'b', kind: 'paragraph', text: 'hello' }], 0);
    narrator.stop();
    expect(speech.stopped).toBeGreaterThan(0);
  });
});
