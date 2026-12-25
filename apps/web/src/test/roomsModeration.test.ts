import { describe, expect, it } from 'vitest';
import {
  handleRoomClose,
  handleRoomCommentCreate,
  handleRoomCommentDelete,
  handleRoomGuestRemove,
  handleRoomHighlightCreate,
  handleRoomHighlightDelete,
  handleRoomInviteRevoke,
  handleRoomInviteRotate,
  handleRoomJoin,
  handleRoomState,
} from '../../../../supabase/functions/_shared/room_handlers.ts';
import {
  hashRoomInviteToken,
} from '../../../../supabase/functions/_shared/room_crypto.ts';
import {
  ALICE,
  AUTH_ALICE,
  AUTH_BOB,
  AUTH_CAROL,
  AUTH_DAVE,
  CHANNEL_SECRET,
  INVITE_TOKEN,
  NOW_MS,
  OTHER_RANDOM,
  TOKEN_SECRET,
  WS_TEAM,
  createState,
  handlerInput,
  seedRoom,
  type MockState,
  type Row,
} from './helpers/roomsMock';

const QUOTE = 'Shared reading';
const QUOTE_START = 0;
const QUOTE_END = QUOTE.length;

async function seedWithGuest(state: MockState, name = 'Sam Guest') {
  const seeded = await seedRoom(state);
  const joined = await handleRoomJoin(
    handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: name }),
  );
  if (joined.status !== 200) throw new Error('fixture guest join failed');
  return {
    roomId: seeded.roomId,
    guestToken: joined.body.guestToken as string,
    guestId: joined.body.guestId as string,
  };
}

function withConfig(
  state: MockState,
  overrides: Partial<ReturnType<typeof handlerInput>['config']>,
) {
  const base = handlerInput(state, null, {}).config;
  return { ...base, ...overrides };
}

describe('room highlights', () => {
  it('creates highlights for guests/members, validates input, and enforces view-only', async () => {
    const state = createState();
    const { roomId, guestToken } = await seedWithGuest(state);
    const guestCreate = await handleRoomHighlightCreate({
      ...handlerInput(state, null, {
        roomId,
        blockId: 'b-2',
        quote: QUOTE,
        startOffset: QUOTE_START,
        endOffset: QUOTE_END,
        color: 'teal',
        note: 'Guest note',
      }),
      guestToken,
    });
    expect(guestCreate.status).toBe(200);
    const created = guestCreate.body.highlight as Row;
    expect(created).toMatchObject({
      roomId,
      blockId: 'b-2',
      quote: QUOTE,
      color: 'teal',
      note: 'Guest note',
      authorRole: 'guest',
      isYou: true,
      canDelete: true,
    });
    expect(state.highlights[0].author_guest_id).toBe(state.guests[0].id);
    expect(state.highlights[0].author_user_id).toBeNull();
    expect(JSON.stringify(guestCreate.body)).not.toContain('guestToken');

    // Member (editor) and host attribution.
    const bobCreate = await handleRoomHighlightCreate(
      handlerInput(state, AUTH_BOB, {
        roomId,
        blockId: 'b-2',
        quote: 'reading',
        startOffset: 7,
        endOffset: 14,
      }),
    );
    expect(bobCreate.status).toBe(200);
    expect((bobCreate.body.highlight as Row).authorRole).toBe('member');
    const aliceCreate = await handleRoomHighlightCreate(
      handlerInput(state, AUTH_ALICE, {
        roomId,
        blockId: 'b-2',
        quote: 'Shared reading text',
      }),
    );
    expect((aliceCreate.body.highlight as Row).authorRole).toBe('host');

    // Viewer is read-only.
    const viewer = await handleRoomHighlightCreate(
      handlerInput(state, AUTH_DAVE, { roomId, blockId: 'b-2', quote: QUOTE }),
    );
    expect(viewer.status).toBe(403);
    expect(viewer.body).toEqual({ error: 'view_only' });

    // Unknown block, missing quote, offset mismatch, bad color, overlong note.
    const cases: Array<Row> = [
      { blockId: 'missing', quote: QUOTE },
      { blockId: 'b-2', quote: 'not in block' },
      { blockId: 'b-2', quote: QUOTE, startOffset: 1, endOffset: 5 },
      { blockId: 'b-2', quote: QUOTE, color: 'chartreuse' },
      { blockId: 'b-2', quote: QUOTE, note: 'n'.repeat(1001) },
      { blockId: 'b-2', quote: QUOTE, html: '<b>x</b>' },
    ];
    for (const payload of cases) {
      const res = await handleRoomHighlightCreate(
        handlerInput(state, AUTH_ALICE, { roomId, ...payload }),
      );
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body).toEqual({ error: 'invalid_input' });
    }

    // Revoked guest token can't write.
    state.guests[0].revoked_at = new Date(NOW_MS).toISOString();
    const revoked = await handleRoomHighlightCreate({
      ...handlerInput(state, null, { roomId, blockId: 'b-2', quote: QUOTE }),
      guestToken,
    });
    expect(revoked.status).toBe(403);
    expect(revoked.body).toEqual({ error: 'guest_revoked' });
  });

  it('enforces highlight rate limits, room caps, and delete moderation rules', async () => {
    const state = createState();
    const { roomId, guestToken } = await seedWithGuest(state);
    // Rate limit: 2 highlights per window.
    const config = withConfig(state, { highlightRateLimit: 2 });
    const mk = (quote: string, start: number) =>
      handleRoomHighlightCreate({
        ...handlerInput(state, null, {
          roomId,
          blockId: 'b-2',
          quote,
          startOffset: start,
          endOffset: start + quote.length,
        }, { config }),
        guestToken,
      });
    const firstHighlight = await mk('Shared', 0);
    expect(firstHighlight.status).toBe(200);
    const secondHighlight = await mk('reading', 7);
    expect(secondHighlight.status).toBe(200);
    const limited = await mk('text', 21);
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: 'rate_limited' });

    // Room cap: maxHighlightsPerRoom = 1 on a fresh room.
    const capState = createState();
    const capSeed = await seedWithGuest(capState, 'Cap Guest');
    const capConfig = withConfig(capState, { maxHighlightsPerRoom: 1 });
    const capFirst = await handleRoomHighlightCreate({
      ...handlerInput(capState, null, { roomId: capSeed.roomId, blockId: 'b-2', quote: QUOTE }, { config: capConfig }),
      guestToken: capSeed.guestToken,
    });
    expect(capFirst.status).toBe(200);
    const capSecond = await handleRoomHighlightCreate(
      handlerInput(capState, AUTH_BOB, { roomId: capSeed.roomId, blockId: 'b-2', quote: QUOTE }, { config: capConfig }),
    );
    expect(capSecond.status).toBe(409);
    expect(capSecond.body).toEqual({ error: 'cap_reached' });

    // Delete moderation matrix.
    const h1 = secondHighlight.body.highlight as Row;
    const bobHighlight = await handleRoomHighlightCreate({
      ...handlerInput(state, AUTH_BOB, { roomId, blockId: 'b-2', quote: 'everyone' }),
    });
    const bobId = (bobHighlight.body.highlight as Row).id as string;
    const carolHighlight = await handleRoomHighlightCreate({
      ...handlerInput(state, AUTH_CAROL, { roomId, blockId: 'b-2', quote: 'room.' }),
    });
    const carolId = (carolHighlight.body.highlight as Row).id as string;

    // Another guest (via header) can't delete someone else's highlight.
    const otherGuest = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Other Guest' }),
    );
    const otherToken = otherGuest.body.guestToken as string;
    const otherGuestDelete = await handleRoomHighlightDelete({
      ...handlerInput(state, null, { roomId, highlightId: h1.id as string }),
      guestToken: otherToken,
    });
    expect(otherGuestDelete.status).toBe(403);
    expect(otherGuestDelete.body).toEqual({ error: 'forbidden' });

    // Viewer gets view_only.
    const viewerDelete = await handleRoomHighlightDelete(
      handlerInput(state, AUTH_DAVE, { roomId, highlightId: bobId }),
    );
    expect(viewerDelete.body).toEqual({ error: 'view_only' });

    // Author deletes own.
    const ownDelete = await handleRoomHighlightDelete({
      ...handlerInput(state, null, { roomId, highlightId: h1.id }),
      guestToken,
    });
    expect(ownDelete.body).toEqual({ deleted: true, id: h1.id });
    // Host deletes a member highlight.
    const hostDelete = await handleRoomHighlightDelete(
      handlerInput(state, AUTH_ALICE, { roomId, highlightId: bobId }),
    );
    expect(hostDelete.body).toEqual({ deleted: true, id: bobId });
    // Workspace editor can delete a commenter's member highlight.
    const editorDelete = await handleRoomHighlightDelete(
      handlerInput(state, AUTH_BOB, { roomId, highlightId: carolId }),
    );
    expect(editorDelete.body).toEqual({ deleted: true, id: carolId });
    // Editor deletes another member's (commenter's) highlight too.
    const carolCreate = await handleRoomHighlightCreate(
      handlerInput(state, AUTH_CAROL, { roomId, blockId: 'b-2', quote: 'text' }),
    );
    const carolSecondId = (carolCreate.body.highlight as Row).id as string;
    const editorDeletesSecond = await handleRoomHighlightDelete(
      handlerInput(state, AUTH_BOB, { roomId, highlightId: carolSecondId }),
    );
    expect(editorDeletesSecond.body).toEqual({ deleted: true, id: carolSecondId });
    const hostDeletesFirst = await handleRoomHighlightDelete(
      handlerInput(state, AUTH_ALICE, {
        roomId,
        highlightId: (firstHighlight.body.highlight as Row).id as string,
      }),
    );
    expect(hostDeletesFirst.body).toEqual({ deleted: true, id: (firstHighlight.body.highlight as Row).id });

    // Deleted rows are hidden from state.
    const stateRes = await handleRoomState(handlerInput(state, AUTH_ALICE, { roomId }));
    expect((stateRes.body.highlights as Row[]).length).toBe(0);
    expect(state.highlights.every((row) => row.deleted_at !== null)).toBe(true);
  });
});

describe('room comments', () => {
  it('creates comments/replies, enforces single-level threads, and validates input', async () => {
    const state = createState();
    const { roomId, guestToken } = await seedWithGuest(state);
    const guestComment = await handleRoomCommentCreate({
      ...handlerInput(state, null, {
        roomId,
        blockId: 'b-2',
        quote: 'Shared reading',
        body: '  Guest thoughts\nline two  ',
      }),
      guestToken,
    });
    expect(guestComment.status).toBe(200);
    const root = guestComment.body.comment as Row;
    expect(root).toMatchObject({
      roomId,
      blockId: 'b-2',
      quote: 'Shared reading',
      body: 'Guest thoughts\nline two',
      parentId: null,
      authorRole: 'guest',
      isYou: true,
      canDelete: true,
    });

    // Reply from a member; inherits the parent's block/quote when omitted.
    const reply = await handleRoomCommentCreate(
      handlerInput(state, AUTH_BOB, { roomId, parentId: root.id, body: 'Nice point' }),
    );
    expect(reply.status).toBe(200);
    expect(reply.body.comment).toMatchObject({
      parentId: root.id,
      blockId: 'b-2',
      quote: 'Shared reading',
      authorRole: 'member',
    });

    // Reply to a reply is rejected (single-level).
    const nested = await handleRoomCommentCreate(
      handlerInput(state, AUTH_CAROL, {
        roomId,
        parentId: (reply.body.comment as Row).id,
        body: 'Nested',
      }),
    );
    expect(nested.status).toBe(400);
    expect(nested.body).toEqual({ error: 'invalid_input' });

    // Reply to a soft-deleted root is rejected.
    await handleRoomCommentDelete(
      handlerInput(state, AUTH_ALICE, { roomId, commentId: root.id }),
    );
    const replyToDeleted = await handleRoomCommentCreate(
      handlerInput(state, AUTH_CAROL, { roomId, parentId: root.id, body: 'Too late' }),
    );
    expect(replyToDeleted.status).toBe(400);
    expect(replyToDeleted.body).toEqual({ error: 'invalid_input' });

    // Reply to a parent in another room is rejected.
    const otherSeed = await seedRoom(state, {
      roomId: '88888888-8888-4888-8888-888888888888',
    });
    const foreignComment = await handleRoomCommentCreate(
      handlerInput(state, AUTH_ALICE, { roomId: otherSeed.roomId, body: 'Other room root' }),
    );
    const foreignParentId = (foreignComment.body.comment as Row).id as string;
    const crossRoom = await handleRoomCommentCreate(
      handlerInput(state, AUTH_BOB, { roomId, parentId: foreignParentId, body: 'Cross' }),
    );
    expect(crossRoom.body).toEqual({ error: 'invalid_input' });

    // Viewer is read-only; validation bounds.
    const viewer = await handleRoomCommentCreate(
      handlerInput(state, AUTH_DAVE, { roomId, body: 'Read only' }),
    );
    expect(viewer.body).toEqual({ error: 'view_only' });
    for (const payload of [
      { body: '   ' },
      { body: 'x'.repeat(2001) },
      { body: 'Hi', blockId: 'missing' },
      { body: 'Hi', parentId: 'not-a-uuid' },
      { body: 'Hi', extra: 1 },
    ]) {
      const res = await handleRoomCommentCreate(
        handlerInput(state, AUTH_BOB, { roomId, ...payload }),
      );
      expect(res.status, JSON.stringify(payload)).toBe(400);
    }

    // State keeps the tombstoned root while a live reply remains; the live
    // reply stays visible and its own actions remain available.
    const stateRes = await handleRoomState(handlerInput(state, AUTH_BOB, { roomId }));
    const comments = stateRes.body.comments as Row[];
    const rootView = comments.find((item) => item.id === root.id)!;
    expect(rootView).toMatchObject({
      body: '[deleted]',
      deleted: true,
      authorName: '',
      canDelete: false,
    });
    const replyView = comments.find((item) => item.parentId === root.id)!;
    expect(replyView).toMatchObject({ body: 'Nice point', deleted: false });
  });

  it('enforces comment rate limits, caps, and delete moderation with safe tombstones', async () => {
    const state = createState();
    const { roomId, guestToken } = await seedWithGuest(state);
    const config = withConfig(state, { commentRateLimit: 2 });
    const post = (body: string) =>
      handleRoomCommentCreate({
        ...handlerInput(state, null, { roomId, body }, { config }),
        guestToken,
      });
    expect((await post('one')).status).toBe(200);
    expect((await post('two')).status).toBe(200);
    const limited = await post('three');
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: 'rate_limited' });

    const capState = createState();
    const capSeed = await seedWithGuest(capState, 'Cap Commenter');
    const capConfig = withConfig(capState, { maxCommentsPerRoom: 1 });
    expect(
      (
        await handleRoomCommentCreate({
          ...handlerInput(capState, null, { roomId: capSeed.roomId, body: 'first' }, { config: capConfig }),
          guestToken: capSeed.guestToken,
        })
      ).status,
    ).toBe(200);
    const capped = await handleRoomCommentCreate(
      handlerInput(capState, AUTH_BOB, { roomId: capSeed.roomId, body: 'second' }, { config: capConfig }),
    );
    expect(capped.status).toBe(409);
    expect(capped.body).toEqual({ error: 'cap_reached' });

    const bobComment = await handleRoomCommentCreate(
      handlerInput(state, AUTH_BOB, { roomId, body: 'Bob root' }, { config: { ...withConfig(state, {}), commentRateLimit: 100 } }),
    );
    const bobId = (bobComment.body.comment as Row).id as string;
    const bobReply = await handleRoomCommentCreate(
      handlerInput(state, AUTH_CAROL, { roomId, parentId: bobId, body: 'Carol reply' }, { config: withConfig(state, { commentRateLimit: 100 }) }),
    );
    const replyId = (bobReply.body.comment as Row).id as string;

    // Other guest can't delete Bob's comment.
    const otherGuest = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Third Guest' }),
    );
    const otherToken = otherGuest.body.guestToken as string;
    const otherDelete = await handleRoomCommentDelete({
      ...handlerInput(state, null, { roomId, commentId: bobId }),
      guestToken: otherToken,
    });
    expect(otherDelete.status).toBe(403);
    expect(otherDelete.body).toEqual({ error: 'forbidden' });

    // Viewer can't delete anything.
    const viewerDelete = await handleRoomCommentDelete(
      handlerInput(state, AUTH_DAVE, { roomId, commentId: bobId }),
    );
    expect(viewerDelete.body).toEqual({ error: 'view_only' });

    // Host deletes Bob's root -> tombstone while Carol's reply is live.
    const hostDelete = await handleRoomCommentDelete(
      handlerInput(state, AUTH_ALICE, { roomId, commentId: bobId }),
    );
    expect(hostDelete.body).toEqual({ deleted: true, id: bobId });
    // Idempotent delete.
    const again = await handleRoomCommentDelete(
      handlerInput(state, AUTH_ALICE, { roomId, commentId: bobId }),
    );
    expect(again.body).toEqual({ deleted: true, id: bobId });

    const afterDelete = await handleRoomState(handlerInput(state, AUTH_ALICE, { roomId }));
    const comments = afterDelete.body.comments as Row[];
    expect(comments.find((item) => item.id === bobId)).toMatchObject({
      body: '[deleted]',
      deleted: true,
      canDelete: false,
    });
    expect(comments.find((item) => item.id === replyId)).toMatchObject({
      body: 'Carol reply',
      deleted: false,
    });

    // Deleting the reply removes it and then the root disappears too.
    const replyDelete = await handleRoomCommentDelete(
      handlerInput(state, AUTH_CAROL, { roomId, commentId: replyId }),
    );
    expect(replyDelete.body).toEqual({ deleted: true, id: replyId });
    const finalState = await handleRoomState(handlerInput(state, AUTH_ALICE, { roomId }));
    const ids = (finalState.body.comments as Row[]).map((item) => item.id);
    expect(ids).not.toContain(bobId);
    expect(ids).not.toContain(replyId);
  });
});

describe('invite rotate/revoke, guest removal, and close purge', () => {
  it('rotates the guest link without kicking existing guests', async () => {
    const state = createState();
    const { roomId, guestToken } = await seedWithGuest(state);
    const rotated = await handleRoomInviteRotate(
      handlerInput(state, AUTH_ALICE, { roomId }, { randomBytes: OTHER_RANDOM }),
    );
    expect(rotated.status).toBe(200);
    const newToken = rotated.body.inviteToken as string;
    expect(newToken).not.toBe(INVITE_TOKEN);
    expect(newToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rotated.body.joinPath).toBe(`/room/${newToken}`);
    expect(JSON.stringify(rotated.body)).not.toContain('token_hash');
    const activeInvites = state.invites.filter(
      (row) => row.room_id === roomId && row.revoked_at === null,
    );
    expect(activeInvites).toHaveLength(1);
    expect(activeInvites[0].token_hash).toBe(await hashRoomInviteToken(newToken));

    // Old invite no longer works; new one does.
    const oldJoin = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Old Link' }),
    );
    expect(oldJoin.status).toBe(404);
    expect(oldJoin.body).toEqual({ error: 'invite_invalid' });
    const newJoin = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: newToken, displayName: 'New Link' }),
    );
    expect(newJoin.status).toBe(200);
    // Existing guest still has access.
    const existingState = await handleRoomState({
      ...handlerInput(state, null, { roomId }),
      guestToken,
    });
    expect(existingState.status).toBe(200);

    // Non-host and lapsed host cannot rotate.
    const nonHost = await handleRoomInviteRotate(
      handlerInput(state, AUTH_BOB, { roomId }),
    );
    expect(nonHost.status).toBe(403);
    expect(nonHost.body).toEqual({ error: 'host_required' });
    state.collabActiveByUser[ALICE] = false;
    const lapsed = await handleRoomInviteRotate(
      handlerInput(state, AUTH_ALICE, { roomId }),
    );
    expect(lapsed.status).toBe(403);
    expect(lapsed.body).toEqual({ error: 'host_inactive' });
  });

  it('revokes guest access, kills active guest sessions, and revokes the invite', async () => {
    const state = createState();
    const { roomId, guestToken, guestId } = await seedWithGuest(state);
    const nonHost = await handleRoomInviteRevoke(
      handlerInput(state, AUTH_BOB, { roomId }),
    );
    expect(nonHost.body).toEqual({ error: 'host_required' });

    const revoked = await handleRoomInviteRevoke(
      handlerInput(state, AUTH_ALICE, { roomId }),
    );
    expect(revoked.status).toBe(200);
    expect(revoked.body).toEqual({
      revoked: true,
      roomId,
      guestAccessEnabled: false,
    });
    expect(state.rooms[0].guest_access_enabled).toBe(false);
    expect(state.invites.every((row) => row.revoked_at !== null)).toBe(true);
    const guestRow = state.guests.find((row) => row.id === guestId)!;
    expect(guestRow.revoked_at).not.toBeNull();

    // Existing guest session is dead; link is dead.
    const guestState = await handleRoomState({
      ...handlerInput(state, null, { roomId }),
      guestToken,
    });
    expect(guestState.status).toBe(403);
    expect(guestState.body).toEqual({ error: 'guest_revoked' });
    const closedInvite = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'New Guest' }),
    );
    expect(closedInvite.status).toBe(404);
    expect(closedInvite.body).toEqual({ error: 'invite_invalid' });
    // Members can still use the room by id.
    const memberState = await handleRoomState(handlerInput(state, AUTH_BOB, { roomId }));
    expect(memberState.status).toBe(200);
    expect(JSON.stringify(revoked.body)).not.toContain(TOKEN_SECRET);
  });

  it('removes a single guest immediately and idempotently', async () => {
    const state = createState();
    const { roomId, guestToken, guestId } = await seedWithGuest(state);
    const nonHost = await handleRoomGuestRemove(
      handlerInput(state, AUTH_BOB, { roomId, guestId }),
    );
    expect(nonHost.body).toEqual({ error: 'host_required' });

    const removed = await handleRoomGuestRemove(
      handlerInput(state, AUTH_ALICE, { roomId, guestId }),
    );
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ removed: true, guestId });
    const guestState = await handleRoomState({
      ...handlerInput(state, null, { roomId }),
      guestToken,
    });
    expect(guestState.status).toBe(403);
    expect(guestState.body).toEqual({ error: 'guest_revoked' });
    // Guest writes fail too.
    const guestWrite = await handleRoomHighlightCreate({
      ...handlerInput(state, null, { roomId, blockId: 'b-2', quote: QUOTE }),
      guestToken,
    });
    expect(guestWrite.status).toBe(403);
    expect(guestWrite.body).toEqual({ error: 'guest_revoked' });
    // Idempotent.
    const again = await handleRoomGuestRemove(
      handlerInput(state, AUTH_ALICE, { roomId, guestId }),
    );
    expect(again.status).toBe(200);
    // Removed guests are excluded from the host roster.
    const hostState = await handleRoomState(handlerInput(state, AUTH_ALICE, { roomId }));
    expect(hostState.body.guests).toEqual([]);
  });

  it('closes a room even with a lapsed host entitlement and purges all room data', async () => {
    const state = createState();
    const { roomId, guestToken, guestId } = await seedWithGuest(state);
    await handleRoomHighlightCreate({
      ...handlerInput(state, null, { roomId, blockId: 'b-2', quote: QUOTE }),
      guestToken,
    });
    await handleRoomCommentCreate({
      ...handlerInput(state, null, { roomId, body: 'hello' }),
      guestToken,
    });
    expect(state.invites.length).toBeGreaterThan(0);
    expect(state.guests.length).toBeGreaterThan(0);
    expect(state.highlights.length).toBeGreaterThan(0);
    expect(state.comments.length).toBeGreaterThan(0);

    const nonHost = await handleRoomClose(handlerInput(state, AUTH_BOB, { roomId }));
    expect(nonHost.status).toBe(403);
    expect(nonHost.body).toEqual({ error: 'host_required' });

    state.collabActiveByUser[ALICE] = false;
    const closed = await handleRoomClose(handlerInput(state, AUTH_ALICE, { roomId }));
    expect(closed.status).toBe(200);
    expect(closed.body).toEqual({ closed: true, roomId });
    expect(state.rooms).toHaveLength(0);
    expect(state.invites).toHaveLength(0);
    expect(state.guests).toHaveLength(0);
    expect(state.highlights).toHaveLength(0);
    expect(state.comments).toHaveLength(0);

    // Idempotent for the host after purge; guest token is now unauthorized.
    const again = await handleRoomClose(handlerInput(state, AUTH_ALICE, { roomId }));
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ closed: true, roomId });
    const guestState = await handleRoomState({
      ...handlerInput(state, null, { roomId }),
      guestToken,
    });
    expect(guestState.status).toBe(410);
    expect(guestState.body).toEqual({ error: 'room_closed' });
    void WS_TEAM;
    void CHANNEL_SECRET;
    void guestId;
  });

  it('rejects callers without a member session on host-only mutations', async () => {
    const state = createState();
    const { roomId } = await seedWithGuest(state);
    for (const handler of [
      handleRoomInviteRotate,
      handleRoomInviteRevoke,
      handleRoomClose,
    ]) {
      const res = await handler(handlerInput(state, null, { roomId }));
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'unauthorized' });
    }
    const guestRemove = await handleRoomGuestRemove(
      handlerInput(state, null, { roomId, guestId: '11111111-1111-4111-8111-111111111111' }),
    );
    expect(guestRemove.status).toBe(401);
  });
});
