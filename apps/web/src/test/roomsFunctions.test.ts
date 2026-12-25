import { describe, expect, it } from 'vitest';
import {
  handleRoomClose,
  handleRoomCreate,
  handleRoomJoin,
  handleRoomList,
  handleRoomState,
} from '../../../../supabase/functions/_shared/room_handlers.ts';
import {
  deriveRoomChannelKey,
  hashRoomInviteToken,
  verifyRoomGuestToken,
} from '../../../../supabase/functions/_shared/room_crypto.ts';
import { runRoomJsonFunction } from '../../../../supabase/functions/_shared/room_entry.ts';
import {
  ALICE,
  ALICE as ALICE_ID,
  AUTH_ALICE,
  AUTH_BOB,
  AUTH_CAROL,
  AUTH_DAVE,
  AUTH_ERIN,
  AUTH_FRANK,
  BOB,
  CHANNEL_SECRET,
  INVITE_TOKEN,
  NOW_MS,
  TOKEN_SECRET,
  WS_OTHER,
  WS_PERSONAL_ALICE,
  WS_PERSONAL_FRANK,
  WS_TEAM,
  createState,
  handlerInput,
  sampleSnapshot,
  seedRoom,
  type Row,
} from './helpers/roomsMock';

const INVITE_PATH = `/room/${INVITE_TOKEN}`;

async function createRoomFor(
  state: ReturnType<typeof createState>,
  auth: string,
  workspaceId: string,
  overrides: Row = {},
) {
  return handleRoomCreate(
    handlerInput(state, auth, {
      workspaceId,
      title: 'Reading Together',
      contentKind: 'document',
      sourceLabel: 'Reading Together',
      snapshot: sampleSnapshot(),
      followDefault: true,
      ...overrides,
    }),
  );
}

describe('room-create edge handler', () => {
  it('wraps room functions with CORS, OPTIONS, and 405 handling', async () => {
    const options = await runRoomJsonFunction(
      new Request('https://example.test/functions/v1/room-list', {
        method: 'OPTIONS',
      }),
      handleRoomList,
      {
        SUPABASE_URL: 'https://project.supabase.test',
        SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
        GOOSH_ROOM_TOKEN_SECRET: TOKEN_SECRET,
        GOOSH_ROOM_CHANNEL_SECRET: CHANNEL_SECRET,
      },
    );
    expect(options.status).toBe(200);
    expect(options.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(options.headers.get('Access-Control-Allow-Headers')).toContain(
      'x-room-guest-token',
    );
    const get = await runRoomJsonFunction(
      new Request('https://example.test/functions/v1/room-list', { method: 'GET' }),
      handleRoomList,
      {},
    );
    expect(get.status).toBe(405);
    expect(await get.json()).toEqual({ error: 'method_not_allowed' });
    const missingConfig = await runRoomJsonFunction(
      new Request('https://example.test/functions/v1/room-list', {
        method: 'POST',
        body: '{}',
      }),
      handleRoomList,
      {},
    );
    expect(missingConfig.status).toBe(500);
    expect(await missingConfig.json()).toEqual({ error: 'not_configured' });
  });
  it('fails closed without secrets and rejects oversized/unknown payloads', async () => {
    const state = createState();
    const missingSecret = handlerInput(state, AUTH_ALICE, {
      workspaceId: WS_PERSONAL_ALICE,
      title: 'Room',
      contentKind: 'document',
      sourceLabel: 'Src',
      snapshot: sampleSnapshot(),
    }, {
      config: {
        ...handlerInput(state, AUTH_ALICE, {}).config,
        tokenSecret: '',
      },
    });
    const notConfigured = await handleRoomCreate(missingSecret);
    expect(notConfigured.status).toBe(500);
    expect(notConfigured.body).toEqual({ error: 'not_configured' });

    const huge = await handleRoomCreate(
      handlerInput(state, AUTH_ALICE, { pad: 'x'.repeat(70_000) }),
    );
    expect(huge.status).toBe(413);
    expect(huge.body).toEqual({ error: 'payload_too_large' });

    const malformed = await handleRoomCreate(handlerInput(state, AUTH_ALICE, '{bad'));
    expect(malformed.status).toBe(400);
    expect(malformed.body).toEqual({ error: 'invalid_input' });

    const unknownField = await createRoomFor(state, AUTH_ALICE, WS_PERSONAL_ALICE, {
      html: '<b>hi</b>',
    });
    expect(unknownField.body).toEqual({ error: 'invalid_input' });
  });

  it('enforces membership, role, hosted entitlement, and self-host parity', async () => {
    const state = createState();
    // No Authorization header
    const noAuth = await handleRoomCreate(
      handlerInput(state, null, {
        workspaceId: WS_PERSONAL_ALICE,
        title: 'Room',
        contentKind: 'document',
        sourceLabel: 'Src',
        snapshot: sampleSnapshot(),
      }),
    );
    expect(noAuth.status).toBe(401);
    expect(noAuth.body).toEqual({ error: 'unauthorized' });

    const nonMember = await createRoomFor(state, AUTH_ERIN, WS_TEAM);
    expect(nonMember.status).toBe(403);
    expect(nonMember.body).toEqual({ error: 'not_member' });

    const viewer = await createRoomFor(state, AUTH_DAVE, WS_TEAM);
    expect(viewer.body).toEqual({ error: 'host_required' });
    const commenter = await createRoomFor(state, AUTH_CAROL, WS_TEAM);
    expect(commenter.body).toEqual({ error: 'host_required' });

    // Hosted plan lapse blocks hosting.
    state.collabActiveByUser[ALICE] = false;
    const lapsed = await createRoomFor(state, AUTH_ALICE, WS_PERSONAL_ALICE);
    expect(lapsed.status).toBe(403);
    expect(lapsed.body).toEqual({ error: 'host_inactive' });
    // Self-hosted parity: free user can host on self-host.
    state.collabActiveByUser = {};
    const selfHost = await createRoomFor(state, AUTH_FRANK, WS_PERSONAL_FRANK);
    expect(selfHost.status).toBe(200);

    // Paused workspace host blocks creating.
    state.workspaceActive[WS_PERSONAL_ALICE] = false;
    const pausedWs = await createRoomFor(state, AUTH_ALICE, WS_PERSONAL_ALICE);
    expect(pausedWs.body).toEqual({ error: 'host_inactive' });
  });

  it('validates snapshot/title/source and returns metadata, one-time invite, and channel key', async () => {
    const state = createState();
    const badTitle = await createRoomFor(state, AUTH_ALICE, WS_PERSONAL_ALICE, {
      title: '   ',
    });
    expect(badTitle.body).toEqual({ error: 'invalid_title' });
    const badSource = await createRoomFor(state, AUTH_ALICE, WS_PERSONAL_ALICE, {
      sourceLabel: '/Users/alice/private/book.pdf',
    });
    expect(badSource.body).toEqual({ error: 'invalid_source' });
    const badSnapshot = await createRoomFor(state, AUTH_ALICE, WS_PERSONAL_ALICE, {
      snapshot: sampleSnapshot({ blockCount: 99 }),
    });
    expect(badSnapshot.body).toEqual({ error: 'invalid_snapshot' });
    const duplicateBlocks = await createRoomFor(state, AUTH_ALICE, WS_PERSONAL_ALICE, {
      snapshot: sampleSnapshot({
        chapters: [
          {
            id: 'ch-1',
            title: 'One',
            blocks: [
              { id: 'dup', kind: 'paragraph', text: 'a' },
              { id: 'dup', kind: 'paragraph', text: 'b' },
            ],
          },
        ],
        blockCount: 2,
      }),
    });
    expect(duplicateBlocks.body).toEqual({ error: 'invalid_snapshot' });
    const unknownSnapshotField = await createRoomFor(
      state,
      AUTH_ALICE,
      WS_PERSONAL_ALICE,
      { snapshot: { ...sampleSnapshot(), secret: 'nope' } },
    );
    expect(unknownSnapshotField.body).toEqual({ error: 'invalid_snapshot' });
    expect(state.rooms).toHaveLength(0);

    const created = await createRoomFor(state, AUTH_ALICE, WS_PERSONAL_ALICE);
    expect(created.status).toBe(200);
    const body = created.body;
    const room = body.room as Row;
    expect(room).toMatchObject({
      workspaceId: WS_PERSONAL_ALICE,
      hostId: ALICE_ID,
      hostName: 'Alice Host',
      title: 'Reading Together',
      sourceLabel: 'Reading Together',
      status: 'open',
      followDefault: true,
      guestAccessEnabled: true,
    });
    expect(typeof body.inviteToken).toBe('string');
    expect((body.inviteToken as string).length).toBe(43);
    expect(body.joinPath).toBe(INVITE_PATH);
    expect(body.channelKey).toBe(await deriveRoomChannelKey(room.id as string, CHANNEL_SECRET));
    // Response never echoes the snapshot or the stored invite hash.
    expect(JSON.stringify(body)).not.toContain('Shared reading text');
    expect(JSON.stringify(body)).not.toContain('snapshot_hash');
    const storedInvite = state.invites[0];
    expect(storedInvite.token_hash).toBe(await hashRoomInviteToken(body.inviteToken as string));
    expect(storedInvite.token_hash).not.toBe(body.inviteToken);
    expect(storedInvite.expires_at).toBe(state.rooms[0].expires_at);
    expect(String(state.rooms[0].snapshot_hash)).toHaveLength(64);

    // Team editor can host in the shared workspace; commenter cannot.
    const editor = await createRoomFor(state, AUTH_BOB, WS_TEAM, {
      title: 'Team reading',
      contentKind: 'shared_note',
      sourceLabel: 'Team Note',
    });
    expect(editor.status).toBe(200);
  });

  it('caps open rooms per host and purges expired ones first', async () => {
    const state = createState();
    const input = handlerInput(state, AUTH_ALICE, {});
    const cappedConfig = { ...input.config, maxOpenRoomsPerHost: 2 };
    const make = (title: string, nowMs = NOW_MS) =>
      handleRoomCreate({
        ...handlerInput(state, AUTH_ALICE, {
          workspaceId: WS_PERSONAL_ALICE,
          title,
          contentKind: 'document',
          sourceLabel: 'Reading Together',
          snapshot: sampleSnapshot(),
        }, { config: cappedConfig, nowMs }),
      });
    expect((await make('One')).status).toBe(200);
    expect((await make('Two')).status).toBe(200);
    const third = await make('Three');
    expect(third.status).toBe(409);
    expect(third.body).toEqual({ error: 'cap_reached' });
    // An expired room is purged and frees a slot.
    state.rooms[0].expires_at = new Date(NOW_MS - 1000).toISOString();
    const fourth = await make('Four');
    expect(fourth.status).toBe(200);
    expect(state.rooms.some((row) => row.title === 'One')).toBe(false);
  });
});

describe('room-join edge handler', () => {
  it('joins members by room id with role matrix, and denies non-members/viewers-writes', async () => {
    const state = createState();
    const { roomId } = await seedRoom(state);
    const noAuth = await handleRoomJoin(handlerInput(state, null, { roomId }));
    expect(noAuth.status).toBe(401);
    expect(noAuth.body).toEqual({ error: 'unauthorized' });
    const nonMember = await handleRoomJoin(handlerInput(state, AUTH_ERIN, { roomId }));
    expect(nonMember.status).toBe(403);
    expect(nonMember.body).toEqual({ error: 'not_member' });

    const host = await handleRoomJoin(handlerInput(state, AUTH_ALICE, { roomId }));
    expect(host.status).toBe(200);
    expect(host.body).toMatchObject({
      role: 'host',
      canInteract: true,
      guestToken: null,
      guestId: null,
      channelKey: await deriveRoomChannelKey(roomId, CHANNEL_SECRET),
    });
    expect(JSON.stringify(host.body)).not.toContain('token_hash');
    expect((host.body.room as Row).hostName).toBe('Alice Host');

    const editor = await handleRoomJoin(handlerInput(state, AUTH_BOB, { roomId }));
    expect(editor.body).toMatchObject({ role: 'participant', canInteract: true });
    const commenter = await handleRoomJoin(handlerInput(state, AUTH_CAROL, { roomId }));
    expect(commenter.body).toMatchObject({ role: 'participant', canInteract: true });
    const viewer = await handleRoomJoin(handlerInput(state, AUTH_DAVE, { roomId }));
    expect(viewer.body).toMatchObject({ role: 'viewer', canInteract: false });

    // Lapsed hosted entitlement blocks member joins.
    state.collabActiveByUser[ALICE_ID] = false;
    const lapsed = await handleRoomJoin(handlerInput(state, AUTH_BOB, { roomId }));
    expect(lapsed.status).toBe(403);
    expect(lapsed.body).toEqual({ error: 'host_inactive' });
    state.collabActiveByUser = {};

    // Closed/expired rooms are denied and purged.
    state.rooms[0].status = 'closed';
    state.rooms[0].closed_at = new Date(NOW_MS - 1000).toISOString();
    const closed = await handleRoomJoin(handlerInput(state, AUTH_ALICE, { roomId }));
    expect(closed.status).toBe(410);
    expect(closed.body).toEqual({ error: 'room_closed' });
    expect(state.rooms).toHaveLength(0);

    const { roomId: expiredId } = await seedRoom(state, {
      expiresAtMs: NOW_MS - 1000,
    });
    const expired = await handleRoomJoin(handlerInput(state, AUTH_ALICE, { roomId: expiredId }));
    expect(expired.status).toBe(410);
    expect(expired.body).toEqual({ error: 'room_expired' });
    expect(state.rooms).toHaveLength(0);
  });

  it('joins guests by invite with a display name and issues scoped HMAC tokens', async () => {
    const state = createState();
    const { roomId, inviteHash } = await seedRoom(state);
    // Invalid link formats / unknown tokens are generic.
    expect((await handleRoomJoin(handlerInput(state, null, { inviteToken: 'short' }))).body).toEqual({
      error: 'invite_invalid',
    });
    const unknownToken = 'Z'.repeat(43);
    const unknown = await handleRoomJoin(handlerInput(state, null, { inviteToken: unknownToken }));
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ error: 'invite_invalid' });

    // Guest must supply a sanitized display name.
    const noName = await handleRoomJoin(handlerInput(state, null, { inviteToken: INVITE_TOKEN }));
    expect(noName.status).toBe(400);
    expect(noName.body).toEqual({ error: 'invalid_display_name' });
    const badName = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Sam\nBad' }),
    );
    expect(badName.body).toEqual({ error: 'invalid_display_name' });

    const joined = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: '  Sam   Guest ' }),
    );
    expect(joined.status).toBe(200);
    const inviteToken = joined.body.guestToken as string;
    expect(typeof inviteToken).toBe('string');
    expect(joined.body.role).toBe('guest');
    expect(joined.body.canInteract).toBe(true);
    expect(joined.body.guestId).toBe(state.guests[0].id);
    expect(state.guests[0].display_name).toBe('Sam Guest');
    expect(state.guests[0].revoked_at).toBeNull();
    // Guest token is HMAC-bound to the room and guest row; bounded by room TTL.
    const verified = await verifyRoomGuestToken(inviteToken, {
      secret: TOKEN_SECRET,
      nowMs: NOW_MS + 1000,
      roomId,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.payload.guestId).toBe(state.guests[0].id);
      expect(verified.payload.exp * 1000).toBeLessThanOrEqual(
        Date.parse(String(state.rooms[0].expires_at)),
      );
    }
    // No raw invite/token hashes or other secrets leak.
    const serialized = JSON.stringify(joined.body);
    expect(serialized).not.toContain('token_hash');
    expect(serialized).not.toContain(inviteHash as string);
    expect(serialized).not.toContain(INVITE_TOKEN);
    expect(serialized).not.toContain(TOKEN_SECRET);

    // Resuming with the existing guest token does not create a duplicate row.
    const resumed = await handleRoomJoin(
      handlerInput(state, null, {
        inviteToken: INVITE_TOKEN,
        guestToken: inviteToken,
        displayName: 'Another',
      }),
    );
    expect(resumed.status).toBe(200);
    expect(state.guests).toHaveLength(1);
    expect(resumed.body.guestId).toBe(state.guests[0].id);

    // A signed-in workspace member with the invite joins as a member (not guest).
    const memberJoin = await handleRoomJoin(
      handlerInput(state, AUTH_BOB, { inviteToken: INVITE_TOKEN }),
    );
    expect(memberJoin.status).toBe(200);
    expect(memberJoin.body).toMatchObject({
      role: 'participant',
      canInteract: true,
      guestToken: null,
    });
    expect(state.guests).toHaveLength(1);

    // A signed-in non-member with the invite falls into the guest path.
    const nonMemberJoin = await handleRoomJoin(
      handlerInput(state, AUTH_ERIN, { inviteToken: INVITE_TOKEN, displayName: 'Erin Guest' }),
    );
    expect(nonMemberJoin.status).toBe(200);
    expect(nonMemberJoin.body.role).toBe('guest');
    expect(state.guests).toHaveLength(2);
  });

  it('maps revoked/expired invites, guest access toggles, host caps, room full, and rate limits', async () => {
    const state = createState();
    const { inviteHash } = await seedRoom(state, { maxGuests: 1 });
    // Guest cap is enforced (room.max_guests = 1).
    const first = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'First' }),
    );
    expect(first.status).toBe(200);
    const second = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Second' }),
    );
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: 'room_full' });

    // Config guest cap also enforced.
    state.guests = [];
    const cappedInput = handlerInput(state, null, {});
    const capped = await handleRoomJoin({
      ...handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Cap' }, {
        config: { ...cappedInput.config, maxGuestsPerRoom: 1 },
      }),
    });
    expect(capped.status).toBe(200);
    const overCap = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Over' }, {
        config: { ...cappedInput.config, maxGuestsPerRoom: 1 },
      }),
    );
    expect(overCap.body).toEqual({ error: 'room_full' });

    // Join attempts are rate limited per invite (fresh state/window).
    const rateState = createState();
    const { roomId: rateRoomId } = await seedRoom(rateState, { maxGuests: 25 });
    const rateInput = handlerInput(rateState, null, {});
    const rateConfig = { ...rateInput.config, joinRateLimit: 2 };
    const attempt = async (name: string, nowMs = NOW_MS) =>
      handleRoomJoin(
        handlerInput(rateState, null, { inviteToken: INVITE_TOKEN, displayName: name }, {
          config: rateConfig,
          nowMs,
        }),
      );
    expect((await attempt('A')).status).toBe(200);
    expect((await attempt('B')).status).toBe(200);
    const limited = await attempt('C');
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: 'rate_limited' });
    // Next rate window allows joins again.
    expect((await attempt('D', NOW_MS + 10 * 60_000)).status).toBe(200);
    void rateRoomId;

    // Revoked invite → generic invalid.
    state.invites[0].revoked_at = new Date(NOW_MS - 500).toISOString();
    const revoked = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Late' }),
    );
    expect(revoked.status).toBe(404);
    expect(revoked.body).toEqual({ error: 'invite_invalid' });

    // Rotating to a fresh invite then expiring it.
    state.invites[0].revoked_at = null;
    state.invites[0].expires_at = new Date(NOW_MS - 1000).toISOString();
    const expiredInvite = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Late' }),
    );
    expect(expiredInvite.status).toBe(410);
    expect(expiredInvite.body).toEqual({ error: 'invite_expired' });
    state.invites[0].expires_at = new Date(NOW_MS + 3_600_000).toISOString();

    // Guest access disabled kicks the guest path.
    state.rooms[0].guest_access_enabled = false;
    const disabled = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Late' }),
    );
    expect(disabled.status).toBe(403);
    expect(disabled.body).toEqual({ error: 'guest_revoked' });
    state.rooms[0].guest_access_enabled = true;

    // Host entitlement lapse prevents joins but not close.
    state.collabActiveByUser[ALICE_ID] = false;
    const lapsed = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Late' }),
    );
    expect(lapsed.body).toEqual({ error: 'host_inactive' });
    state.collabActiveByUser = {};
    void inviteHash;
  });
});

describe('room-state edge handler', () => {
  it('returns filtered state for members and guests, hides deleted rows, and exposes guests only to the host', async () => {
    const state = createState();
    const { roomId } = await seedRoom(state);
    const joined = await handleRoomJoin(
      handlerInput(state, null, { inviteToken: INVITE_TOKEN, displayName: 'Sam' }),
    );
    const guestToken = joined.body.guestToken as string;
    const guestId = joined.body.guestId as string;

    // Seed highlights/comments directly.
    state.highlights.push(
      {
        id: 'h-live',
        room_id: roomId,
        block_id: 'b-2',
        quote: 'Shared reading',
        start_offset: 0,
        end_offset: 14,
        color: 'amber',
        note: 'Live note',
        author_user_id: ALICE_ID,
        author_guest_id: null,
        author_name: 'Alice Host',
        created_at: NOW_MS,
        updated_at: NOW_MS,
        deleted_at: null,
        deleted_by_user_id: null,
      },
      {
        id: 'h-deleted',
        room_id: roomId,
        block_id: 'b-2',
        quote: 'reading',
        start_offset: 7,
        end_offset: 14,
        color: 'rose',
        note: 'secret',
        author_user_id: ALICE_ID,
        author_guest_id: null,
        author_name: 'Alice Host',
        created_at: NOW_MS,
        updated_at: NOW_MS,
        deleted_at: new Date(NOW_MS - 1000).toISOString(),
        deleted_by_user_id: ALICE_ID,
      },
    );
    state.comments.push(
      {
        id: 'c-root',
        room_id: roomId,
        block_id: 'b-2',
        quote: null,
        parent_id: null,
        body: 'Root deleted but has a live reply',
        author_user_id: ALICE_ID,
        author_guest_id: null,
        author_name: 'Alice Host',
        created_at: NOW_MS,
        updated_at: NOW_MS,
        deleted_at: new Date(NOW_MS - 500).toISOString(),
        deleted_by_user_id: ALICE_ID,
      },
      {
        id: 'c-reply',
        room_id: roomId,
        block_id: 'b-2',
        quote: null,
        parent_id: 'c-root',
        body: 'Still here',
        author_guest_id: guestId,
        author_user_id: null,
        author_name: 'Sam',
        created_at: NOW_MS,
        updated_at: NOW_MS,
        deleted_at: null,
        deleted_by_user_id: null,
      },
      {
        id: 'c-orphan-deleted',
        room_id: roomId,
        block_id: 'b-2',
        quote: null,
        parent_id: null,
        body: 'gone',
        author_user_id: ALICE_ID,
        author_guest_id: null,
        author_name: 'Alice Host',
        created_at: NOW_MS,
        updated_at: NOW_MS,
        deleted_at: new Date(NOW_MS - 1000).toISOString(),
        deleted_by_user_id: ALICE_ID,
      },
    );

    const hostState = await handleRoomState(handlerInput(state, AUTH_ALICE, { roomId }));
    expect(hostState.status).toBe(200);
    expect(hostState.body.role).toBe('host');
    expect(hostState.body.canInteract).toBe(true);
    expect(hostState.body.hostActive).toBe(true);
    const highlights = hostState.body.highlights as Row[];
    expect(highlights.map((item) => item.id)).toEqual(['h-live']);
    expect(highlights[0]).toMatchObject({ color: 'amber', note: 'Live note', authorRole: 'host' });
    expect(highlights[0]).not.toHaveProperty('author_user_id');
    const comments = hostState.body.comments as Row[];
    expect(comments.map((item) => item.id).sort()).toEqual(['c-reply', 'c-root']);
    const root = comments.find((item) => item.id === 'c-root')!;
    expect(root).toMatchObject({ body: '[deleted]', deleted: true, authorName: '', canDelete: false });
    expect(comments.find((item) => item.id === 'c-reply')).toMatchObject({
      body: 'Still here',
      authorRole: 'guest',
    });
    expect((hostState.body.guests as Row[])[0]).toMatchObject({
      id: guestId,
      displayName: 'Sam',
    });
    expect(JSON.stringify(hostState.body)).not.toContain('token_hash');
    expect(JSON.stringify(hostState.body)).not.toContain(TOKEN_SECRET);
    expect(JSON.stringify(hostState.body)).not.toContain('guestToken');

    // Guest state via X-Room-Guest-Token header: no guest roster, can delete own comment.
    const guestState = await handleRoomState({
      ...handlerInput(state, null, { roomId }),
      guestToken,
    });
    expect(guestState.status).toBe(200);
    expect(guestState.body.role).toBe('guest');
    expect(guestState.body.canInteract).toBe(true);
    expect(guestState.body.guests).toBeUndefined();
    const guestComments = guestState.body.comments as Row[];
    expect(guestComments.find((item) => item.id === 'c-reply')).toMatchObject({
      isYou: true,
      canDelete: true,
    });
    // Token in body works too.
    const guestBodyToken = await handleRoomState(
      handlerInput(state, null, { roomId, guestToken }),
    );
    expect(guestBodyToken.status).toBe(200);

    // Tampered token, missing token, wrong room, revoked guest.
    const tampered = `${guestToken.slice(0, -1)}${guestToken.endsWith('A') ? 'B' : 'A'}`;
    const badToken = await handleRoomState({
      ...handlerInput(state, null, { roomId }),
      guestToken: tampered,
    });
    expect(badToken.status).toBe(401);
    expect(badToken.body).toEqual({ error: 'guest_required' });
    const noToken = await handleRoomState(handlerInput(state, null, { roomId }));
    expect(noToken.status).toBe(401);
    expect(noToken.body).toEqual({ error: 'unauthorized' });
    state.guests[0].revoked_at = new Date(NOW_MS).toISOString();
    const revoked = await handleRoomState({ ...handlerInput(state, null, { roomId }), guestToken });
    expect(revoked.status).toBe(403);
    expect(revoked.body).toEqual({ error: 'guest_revoked' });

    // Member viewer gets canInteract false.
    const viewer = await handleRoomState(handlerInput(state, AUTH_DAVE, { roomId }));
    expect(viewer.body).toMatchObject({ role: 'viewer', canInteract: false });

    // State rate limit (stateRateLimit config).
    const stateInput = handlerInput(state, AUTH_ALICE, { roomId });
    const tightConfig = { ...stateInput.config, stateRateLimit: 1 };
    await handleRoomState({ ...stateInput, config: tightConfig });
    const limited = await handleRoomState({ ...stateInput, config: tightConfig });
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: 'rate_limited' });

    // Closed room returns 410 and purges.
    state.rooms[0].status = 'closed';
    state.rooms[0].closed_at = new Date(NOW_MS).toISOString();
    const closed = await handleRoomState(handlerInput(state, AUTH_ALICE, { roomId }));
    expect(closed.status).toBe(410);
    expect(closed.body).toEqual({ error: 'room_closed' });
    expect(state.rooms).toHaveLength(0);
    expect(state.guests).toHaveLength(0);
  });

  it('pauses access when the host entitlement lapses, and expired rooms are purged', async () => {
    const state = createState();
    const { roomId } = await seedRoom(state);
    state.collabActiveByUser[ALICE_ID] = false;
    const paused = await handleRoomState(handlerInput(state, AUTH_BOB, { roomId }));
    expect(paused.status).toBe(403);
    expect(paused.body).toEqual({ error: 'host_inactive' });
    // Host close still works while lapsed.
    const closed = await handleRoomClose(handlerInput(state, AUTH_ALICE, { roomId }));
    expect(closed.status).toBe(200);
    expect(closed.body).toEqual({ closed: true, roomId });

    state.collabActiveByUser = {};
    const expired = await seedRoom(state, { expiresAtMs: NOW_MS - 1 });
    const stateExpired = await handleRoomState(
      handlerInput(state, AUTH_ALICE, { roomId: expired.roomId }),
    );
    expect(stateExpired.status).toBe(410);
    expect(stateExpired.body).toEqual({ error: 'room_expired' });
    expect(state.rooms.some((row) => row.id === expired.roomId)).toBe(false);
  });
});

describe('room-list edge handler', () => {
  it('lists only open rooms in the caller’s active workspaces with safe metadata', async () => {
    const state = createState();
    const team = await seedRoom(state, { workspaceId: WS_TEAM, hostId: ALICE_ID });
    const personal = await seedRoom(state, {
      workspaceId: WS_PERSONAL_ALICE,
      hostId: ALICE_ID,
    });
    const frankPersonal = await seedRoom(state, {
      workspaceId: WS_PERSONAL_FRANK,
      hostId: '66666666-6666-4666-8666-666666666666',
    });
    const other = await seedRoom(state, {
      workspaceId: WS_OTHER,
      hostId: '55555555-5555-4555-8555-555555555555',
    });
    await seedRoom(state, {
      workspaceId: WS_TEAM,
      hostId: ALICE_ID,
      expiresAtMs: NOW_MS - 1,
    });
    await seedRoom(state, {
      workspaceId: WS_TEAM,
      hostId: ALICE_ID,
      status: 'closed',
    });
    // Lapsed host room: excluded while host inactive.
    state.collabActiveByUser[ALICE_ID] = true;
    state.collabActiveByUser[BOB] = false;
    const bobRoom = await seedRoom(state, { workspaceId: WS_TEAM, hostId: BOB });

    const aliceList = await handleRoomList(handlerInput(state, AUTH_ALICE, {}));
    expect(aliceList.status).toBe(200);
    const aliceRooms = aliceList.body.rooms as Row[];
    // Bob's room is hidden while Bob's host entitlement is inactive.
    expect(aliceRooms.map((item) => item.id).sort()).toEqual(
      [team.roomId, personal.roomId].sort(),
    );
    const teamEntry = aliceRooms.find((item) => item.id === team.roomId)!;
    expect(teamEntry).toMatchObject({
      title: 'Reading Together',
      workspaceId: WS_TEAM,
      workspaceName: 'Team Notes',
      hostId: ALICE_ID,
      hostName: 'Alice Host',
      isHost: true,
      role: 'owner',
      contentKind: 'document',
      followDefault: true,
      guestAccessEnabled: true,
    });
    expect(aliceList.body).not.toHaveProperty('snapshot');
    expect(JSON.stringify(aliceList.body)).not.toContain('Shared reading text');
    expect(JSON.stringify(aliceList.body)).not.toContain('token_hash');
    // Expired room was purged during list (closed row remains until cleanup).
    expect(state.rooms).toHaveLength(6);

    // Viewer member sees rooms in their workspace but can't host.
    const daveList = await handleRoomList(handlerInput(state, AUTH_DAVE, {}));
    const daveRooms = daveList.body.rooms as Row[];
    expect(daveRooms.some((item) => item.id === team.roomId)).toBe(true);
    expect(daveRooms.every((item) => item.isHost === false)).toBe(true);
    expect(daveRooms.some((item) => item.id === personal.roomId)).toBe(false);

    // Lapsed host: bob's room disappears once his entitlement lapses.
    state.collabActiveByUser[BOB] = true;
    const withBob = await handleRoomList(handlerInput(state, AUTH_ALICE, {}));
    expect((withBob.body.rooms as Row[]).some((item) => item.id === bobRoom.roomId)).toBe(true);
    state.collabActiveByUser[BOB] = false;

    // Unauthenticated callers cannot list rooms (guests never list).
    const anon = await handleRoomList(handlerInput(state, null, {}));
    expect(anon.status).toBe(401);
    expect(anon.body).toEqual({ error: 'unauthorized' });
    // Frank only sees his own personal room.
    const frankList = await handleRoomList(handlerInput(state, AUTH_FRANK, {}));
    expect((frankList.body.rooms as Row[]).map((item) => item.id)).toEqual([
      frankPersonal.roomId,
    ]);
    void other;
  });
});
