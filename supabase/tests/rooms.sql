-- Goosh live co-reading rooms (Phase 8c) verification.
--
-- Run after `supabase db reset --no-seed`:
--   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rooms.sql
--
-- The whole script runs in one transaction and rolls back. It proves:
--   * reading_rooms schema constraints (title/kind/status/size/block caps),
--     snapshot size + JSON shape checks, active-invite uniqueness,
--     guest display-name bounds, highlight/comment author exclusivity,
--     highlight color/offset/quote bounds, and single-level reply trigger;
--   * service-role-only rate-limit helper (windowed counts, invalid args),
--     active guest count helper, snapshot block helper, and expired/closed
--     room purge helper;
--   * RLS: members read open, non-expired rooms and live highlights/comments
--     while the workspace host is active; expired/closed/cross-workspace/
--     lapsed-host rows are hidden; direct client writes are denied; anon and
--     guests have no table access or grants;
--   * cascades from workspace -> room -> invites/guests/highlights/comments.

\set ON_ERROR_STOP on
begin;
set search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- Fixtures: users, profiles, workspaces + memberships
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data) values
  ('a1000000-0000-4000-8000-000000000001', 'alice-host@example.com', '{}'),
  ('b2000000-0000-4000-8000-000000000002', 'bob-editor@example.com', '{}'),
  ('c3000000-0000-4000-8000-000000000003', 'carol-viewer@example.com', '{}'),
  ('d4000000-0000-4000-8000-000000000004', 'dave-commenter@example.com', '{}'),
  ('e5000000-0000-4000-8000-000000000005', 'erin-outside@example.com', '{}'),
  ('f6000000-0000-4000-8000-000000000006', 'frank-lapsed@example.com', '{}');

do $$
begin
  perform public.update_display_name_for_user(
    'a1000000-0000-4000-8000-000000000001', 'Alice Host');
  perform public.update_display_name_for_user(
    'b2000000-0000-4000-8000-000000000002', 'Bob Editor');
  perform public.update_display_name_for_user(
    'c3000000-0000-4000-8000-000000000003', 'Carol Viewer');
  perform public.update_display_name_for_user(
    'd4000000-0000-4000-8000-000000000004', 'Dave Commenter');
  perform public.update_display_name_for_user(
    'e5000000-0000-4000-8000-000000000005', 'Erin Outside');
  perform public.update_display_name_for_user(
    'f6000000-0000-4000-8000-000000000006', 'Frank Lapsed');
end;
$$;

update public.billing_settings set hosted_mode = false where id = true;

insert into public.workspaces (id, name, owner_id, kind, created_by) values
  ('c0000000-0000-4000-8000-000000000001', 'Room Team', 'a1000000-0000-4000-8000-000000000001', 'shared', 'a1000000-0000-4000-8000-000000000001'),
  ('c0000000-0000-4000-8000-000000000002', 'Room Other', 'e5000000-0000-4000-8000-000000000005', 'shared', 'e5000000-0000-4000-8000-000000000005'),
  ('c0000000-0000-4000-8000-000000000003', 'Room Lapsed', 'f6000000-0000-4000-8000-000000000006', 'shared', 'f6000000-0000-4000-8000-000000000006'),
  ('c0000000-0000-4000-8000-000000000004', 'Room Cascade', 'a1000000-0000-4000-8000-000000000001', 'shared', 'a1000000-0000-4000-8000-000000000001');

insert into public.workspace_members (workspace_id, user_id, role) values
  ('c0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 'owner'),
  ('c0000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000002', 'editor'),
  ('c0000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000004', 'commenter'),
  ('c0000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000003', 'viewer'),
  ('c0000000-0000-4000-8000-000000000002', 'e5000000-0000-4000-8000-000000000005', 'owner'),
  ('c0000000-0000-4000-8000-000000000003', 'f6000000-0000-4000-8000-000000000006', 'owner'),
  ('c0000000-0000-4000-8000-000000000004', 'a1000000-0000-4000-8000-000000000001', 'owner');

-- ---------------------------------------------------------------------------
-- Valid fixtures: snapshots, rooms, invites, guests, highlights, comments
-- ---------------------------------------------------------------------------

create temp table room_ids (key text primary key, id uuid) on commit drop;
grant select on room_ids to authenticated, service_role;

do $$
declare
  v_snapshot jsonb := jsonb_build_object(
    'version', 1,
    'title', 'Launch Plan',
    'chapters', jsonb_build_array(
      jsonb_build_object(
        'id', 'ch-1',
        'title', 'Opening',
        'blocks', jsonb_build_array(
          jsonb_build_object(
            'id', 'b-1',
            'kind', 'heading',
            'text', 'Opening'
          ),
          jsonb_build_object(
            'id', 'b-2',
            'kind', 'paragraph',
            'text', 'Shared reading text.',
            'page', 1
          )
        )
      )
    ),
    'blockCount', 2,
    'wordCount', 4
  );
  v_hash text := repeat('a', 64);
  v_room uuid;
  v_guest uuid;
  v_guest2 uuid;
begin
  -- main room in shared workspace (host Alice)
  insert into public.reading_rooms
    (workspace_id, host_id, title, content_kind, source_label, snapshot,
     snapshot_hash, block_count, follow_default, guest_access_enabled,
     max_guests, expires_at)
  values
    ('c0000000-0000-4000-8000-000000000001',
     'a1000000-0000-4000-8000-000000000001',
     'Launch Plan Room', 'document', 'Launch Plan', v_snapshot,
     v_hash, 2, true, true, 25, now() + interval '6 hours')
  returning id into v_room;
  insert into room_ids values ('main', v_room);

  -- expired room
  insert into public.reading_rooms
    (workspace_id, host_id, title, content_kind, source_label, snapshot,
     snapshot_hash, block_count, expires_at)
  values
    ('c0000000-0000-4000-8000-000000000001',
     'a1000000-0000-4000-8000-000000000001',
     'Expired Room', 'document', 'Launch Plan', v_snapshot,
     v_hash, 2, now() - interval '1 hour')
  returning id into v_room;
  insert into room_ids values ('expired', v_room);

  -- closed room (status closed + closed_at)
  insert into public.reading_rooms
    (workspace_id, host_id, title, content_kind, source_label, snapshot,
     snapshot_hash, block_count, status, closed_at)
  values
    ('c0000000-0000-4000-8000-000000000001',
     'a1000000-0000-4000-8000-000000000001',
     'Closed Room', 'document', 'Launch Plan', v_snapshot,
     v_hash, 2, 'closed', now())
  returning id into v_room;
  insert into room_ids values ('closed', v_room);

  -- room in another workspace (owned by Erin)
  insert into public.reading_rooms
    (workspace_id, host_id, title, content_kind, source_label, snapshot,
     snapshot_hash, block_count)
  values
    ('c0000000-0000-4000-8000-000000000002',
     'e5000000-0000-4000-8000-000000000005',
     'Other Room', 'shared_note', 'Other note', v_snapshot, v_hash, 2)
  returning id into v_room;
  insert into room_ids values ('other', v_room);

  -- room in lapsed-host workspace (owned by Frank)
  insert into public.reading_rooms
    (workspace_id, host_id, title, content_kind, source_label, snapshot,
     snapshot_hash, block_count)
  values
    ('c0000000-0000-4000-8000-000000000003',
     'f6000000-0000-4000-8000-000000000006',
     'Lapsed Room', 'document', 'Launch Plan', v_snapshot, v_hash, 2)
  returning id into v_room;
  insert into room_ids values ('lapsed', v_room);

  -- room in cascade workspace
  insert into public.reading_rooms
    (workspace_id, host_id, title, content_kind, source_label, snapshot,
     snapshot_hash, block_count)
  values
    ('c0000000-0000-4000-8000-000000000004',
     'a1000000-0000-4000-8000-000000000001',
     'Cascade Room', 'document', 'Launch Plan', v_snapshot, v_hash, 2)
  returning id into v_room;
  insert into room_ids values ('cascade', v_room);

  -- guests on main room: one active, one revoked, one expired
  insert into public.room_guests
    (room_id, display_name, expires_at)
  values ((select id from room_ids where key = 'main'), 'Guest Active', now() + interval '2 hours')
  returning id into v_guest;
  insert into public.room_guests
    (room_id, display_name, revoked_at, expires_at)
  values ((select id from room_ids where key = 'main'), 'Guest Revoked', now(), now() + interval '2 hours')
  returning id into v_guest2;
  insert into public.room_guests
    (room_id, display_name, expires_at)
  values ((select id from room_ids where key = 'main'), 'Guest Expired', now() - interval '1 hour');

  insert into public.room_invites (room_id, token_hash, created_by, expires_at)
  values (
    (select id from room_ids where key = 'main'),
    repeat('b', 64),
    'a1000000-0000-4000-8000-000000000001',
    now() + interval '6 hours'
  );

  -- highlights: live + deleted on main; live on expired and other
  insert into public.room_highlights
    (room_id, block_id, quote, start_offset, end_offset, color, note,
     author_user_id, author_name)
  values
    ((select id from room_ids where key = 'main'), 'b-2', 'Shared reading', 0, 14,
     'amber', 'Live highlight', 'b2000000-0000-4000-8000-000000000002', 'Bob Editor');
  insert into public.room_highlights
    (room_id, block_id, quote, start_offset, end_offset, color, note,
     author_guest_id, author_name)
  values
    ((select id from room_ids where key = 'main'), 'b-2', 'text.', 15, 20,
     'rose', '', v_guest, 'Guest Active');
  insert into public.room_highlights
    (room_id, block_id, quote, color, author_user_id, author_name, deleted_at)
  values
    ((select id from room_ids where key = 'main'), 'b-2', 'reading text', 'teal',
     'b2000000-0000-4000-8000-000000000002', 'Bob Editor', now());
  insert into public.room_highlights
    (room_id, block_id, quote, color, author_user_id, author_name)
  values
    ((select id from room_ids where key = 'expired'), 'b-2', 'Shared', 'amber',
     'b2000000-0000-4000-8000-000000000002', 'Bob Editor'),
    ((select id from room_ids where key = 'other'), 'b-2', 'Shared', 'amber',
     'e5000000-0000-4000-8000-000000000005', 'Erin Outside');

  -- comments: live root + reply on main; deleted on main; live on expired
  insert into public.room_comments
    (room_id, block_id, quote, body, author_user_id, author_name)
  values
    ((select id from room_ids where key = 'main'), 'b-2', 'Shared reading',
     'Root comment', 'd4000000-0000-4000-8000-000000000004', 'Dave Commenter');
  insert into public.room_comments
    (room_id, block_id, parent_id, body, author_guest_id, author_name)
  values
    ((select id from room_ids where key = 'main'), 'b-2',
     (select id from public.room_comments where body = 'Root comment' limit 1),
     'Guest reply', v_guest, 'Guest Active');
  insert into public.room_comments
    (room_id, body, author_user_id, author_name, deleted_at)
  values
    ((select id from room_ids where key = 'main'), 'Deleted comment',
     'd4000000-0000-4000-8000-000000000004', 'Dave Commenter', now());
  insert into public.room_comments
    (room_id, body, author_user_id, author_name)
  values
    ((select id from room_ids where key = 'expired'), 'Expired comment',
     'b2000000-0000-4000-8000-000000000002', 'Bob Editor');
  insert into public.room_comments
    (room_id, body, author_guest_id, author_name)
  values
    ((select id from room_ids where key = 'main'), 'For cascade', v_guest2, 'Guest Revoked');
end;
$$;

-- ---------------------------------------------------------------------------
-- Schema constraints
-- ---------------------------------------------------------------------------

do $$
declare
  v_main uuid := (select id from room_ids where key = 'main');
  v_snapshot jsonb := (select snapshot from public.reading_rooms where id = v_main);
  v_hash text := repeat('c', 64);
  v_parent uuid;
  v_reply uuid;
begin
  -- title bounds
  begin
    insert into public.reading_rooms
      (workspace_id, host_id, title, content_kind, source_label, snapshot, snapshot_hash, block_count)
    values ('c0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
            '', 'document', 'x', v_snapshot, v_hash, 2);
    raise exception 'ROOM failed: empty title accepted';
  exception when check_violation then null;
  end;

  -- content kind allowlist
  begin
    insert into public.reading_rooms
      (workspace_id, host_id, title, content_kind, source_label, snapshot, snapshot_hash, block_count)
    values ('c0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
            'Bad kind', 'video', 'x', v_snapshot, v_hash, 2);
    raise exception 'ROOM failed: bad content_kind accepted';
  exception when check_violation then null;
  end;

  -- block count caps
  begin
    insert into public.reading_rooms
      (workspace_id, host_id, title, content_kind, source_label, snapshot, snapshot_hash, block_count)
    values ('c0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
            'Too many', 'document', 'x', v_snapshot, v_hash, 5001);
    raise exception 'ROOM failed: block_count 5001 accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.reading_rooms
      (workspace_id, host_id, title, content_kind, source_label, snapshot, snapshot_hash, block_count)
    values ('c0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
            'No blocks', 'document', 'x', v_snapshot, v_hash, 0);
    raise exception 'ROOM failed: block_count 0 accepted';
  exception when check_violation then null;
  end;

  -- snapshot must be a JSON object
  begin
    insert into public.reading_rooms
      (workspace_id, host_id, title, content_kind, source_label, snapshot, snapshot_hash, block_count)
    values ('c0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
            'Array snapshot', 'document', 'x', '[]'::jsonb, v_hash, 1);
    raise exception 'ROOM failed: array snapshot accepted';
  exception when check_violation then null;
  end;

  -- snapshot size cap (> 2 MiB) and max_guests bounds
  begin
    insert into public.reading_rooms
      (workspace_id, host_id, title, content_kind, source_label, snapshot, snapshot_hash, block_count)
    values ('c0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
            'Huge', 'document', 'x',
            jsonb_build_object('version', 1, 'title', 'Huge',
              'chapters', '[]'::jsonb, 'blockCount', 0, 'wordCount', 0,
              'blob', repeat('x', 2097200)),
            v_hash, 1);
    raise exception 'ROOM failed: oversized snapshot accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.reading_rooms
      (workspace_id, host_id, title, content_kind, source_label, snapshot, snapshot_hash, block_count, max_guests)
    values ('c0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
            'Too many guests', 'document', 'x', v_snapshot, v_hash, 2, 101);
    raise exception 'ROOM failed: max_guests 101 accepted';
  exception when check_violation then null;
  end;

  -- closed room requires closed_at
  begin
    insert into public.reading_rooms
      (workspace_id, host_id, title, content_kind, source_label, snapshot, snapshot_hash, block_count, status)
    values ('c0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
            'Closed without stamp', 'document', 'x', v_snapshot, v_hash, 2, 'closed');
    raise exception 'ROOM failed: closed room without closed_at accepted';
  exception when check_violation then null;
  end;

  -- active invite uniqueness: second non-revoked invite fails; revoking allows one
  begin
    insert into public.room_invites (room_id, token_hash, expires_at)
    values (v_main, repeat('d', 64), now() + interval '1 hour');
    raise exception 'ROOM failed: second active invite accepted';
  exception when unique_violation then null;
  end;
  update public.room_invites set revoked_at = now()
   where room_id = v_main and token_hash = repeat('b', 64);
  insert into public.room_invites (room_id, token_hash, expires_at)
  values (v_main, repeat('d', 64), now() + interval '1 hour');

  -- invite token hash format
  begin
    insert into public.room_invites (room_id, token_hash, expires_at)
    values (v_main, 'not-a-hash', now() + interval '1 hour');
    raise exception 'ROOM failed: malformed token hash accepted';
  exception when check_violation or unique_violation then null;
  end;

  -- guest display name bounds
  begin
    insert into public.room_guests (room_id, display_name, expires_at)
    values (v_main, repeat('x', 41), now() + interval '1 hour');
    raise exception 'ROOM failed: 41-char guest name accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.room_guests (room_id, display_name, expires_at)
    values (v_main, '', now() + interval '1 hour');
    raise exception 'ROOM failed: empty guest name accepted';
  exception when check_violation then null;
  end;

  -- highlight bounds/color/author exclusivity
  begin
    insert into public.room_highlights
      (room_id, block_id, quote, color, author_user_id, author_name)
    values (v_main, 'b-2', 'Shared', 'blue', 'b2000000-0000-4000-8000-000000000002', 'Bob');
    raise exception 'ROOM failed: bad highlight color accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.room_highlights
      (room_id, block_id, quote, author_name)
    values (v_main, 'b-2', 'Shared', 'Nobody');
    raise exception 'ROOM failed: highlight without author accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.room_highlights
      (room_id, block_id, quote, author_user_id, author_guest_id, author_name)
    values (v_main, 'b-2', 'Shared', 'b2000000-0000-4000-8000-000000000002',
            (select id from public.room_guests where display_name = 'Guest Active' limit 1), 'Both');
    raise exception 'ROOM failed: highlight with two authors accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.room_highlights
      (room_id, block_id, quote, start_offset, end_offset, author_user_id, author_name)
    values (v_main, 'b-2', '', 0, 1, 'b2000000-0000-4000-8000-000000000002', 'Bob');
    raise exception 'ROOM failed: empty highlight quote accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.room_highlights
      (room_id, block_id, quote, start_offset, end_offset, author_user_id, author_name)
    values (v_main, 'b-2', 'Shared', 10, 5, 'b2000000-0000-4000-8000-000000000002', 'Bob');
    raise exception 'ROOM failed: inverted highlight offsets accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.room_highlights
      (room_id, block_id, quote, author_user_id, author_name)
    values (v_main, 'b-2', repeat('q', 2001), 'b2000000-0000-4000-8000-000000000002', 'Bob');
    raise exception 'ROOM failed: overlong highlight quote accepted';
  exception when check_violation then null;
  end;

  -- comments: author exclusivity + body bounds + single-level replies
  begin
    insert into public.room_comments (room_id, body, author_name)
    values (v_main, 'No author', 'Nobody');
    raise exception 'ROOM failed: comment without author accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.room_comments (room_id, body, author_user_id, author_name)
    values (v_main, repeat('c', 2001), 'd4000000-0000-4000-8000-000000000004', 'Dave');
    raise exception 'ROOM failed: overlong comment body accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.room_comments (room_id, body, author_user_id, author_name)
    values (v_main, '', 'd4000000-0000-4000-8000-000000000004', 'Dave');
    raise exception 'ROOM failed: empty comment body accepted';
  exception when check_violation then null;
  end;

  v_parent := (select id from public.room_comments where body = 'Root comment' limit 1);
  insert into public.room_comments (room_id, parent_id, body, author_user_id, author_name)
  values (v_main, v_parent, 'Nested reply ok', 'b2000000-0000-4000-8000-000000000002', 'Bob Editor')
  returning id into v_reply;
  begin
    insert into public.room_comments (room_id, parent_id, body, author_user_id, author_name)
    values (v_main, v_reply, 'Reply to reply', 'b2000000-0000-4000-8000-000000000002', 'Bob');
    raise exception 'ROOM failed: reply to reply accepted';
  exception when others then
    if sqlerrm <> 'invalid_parent' then raise; end if;
  end;
  delete from public.room_comments where body = 'Nested reply ok';
  -- Reply to a soft-deleted root is rejected.
  update public.room_comments set deleted_at = now() where id = v_parent;
  begin
    insert into public.room_comments (room_id, parent_id, body, author_user_id, author_name)
    values (v_main, v_parent, 'Reply to deleted root', 'b2000000-0000-4000-8000-000000000002', 'Bob');
    raise exception 'ROOM failed: reply to deleted parent accepted';
  exception when others then
    if sqlerrm <> 'invalid_parent' then raise; end if;
  end;
  update public.room_comments set deleted_at = null where id = v_parent;
  -- Cleanup for later count assertions.
  delete from public.room_highlights where author_name = 'Both';
end;
$$;

-- ---------------------------------------------------------------------------
-- Service-role helpers: snapshot block, active guest count, rate limits, purge
-- ---------------------------------------------------------------------------

do $$
declare
  v_main uuid := (select id from room_ids where key = 'main');
  v_snapshot jsonb := (select snapshot from public.reading_rooms where id = v_main);
  v_count int;
begin
  if not public.room_snapshot_has_block(v_snapshot, 'b-2') then
    raise exception 'ROOM failed: snapshot helper missed known block';
  end if;
  if public.room_snapshot_has_block(v_snapshot, 'missing') then
    raise exception 'ROOM failed: snapshot helper accepted unknown block';
  end if;
  if public.room_snapshot_has_block('[]'::jsonb, 'b-2') then
    raise exception 'ROOM failed: snapshot helper accepted non-object snapshot';
  end if;

  -- main has 1 active guest (revoked + expired excluded)
  v_count := public.room_active_guest_count(v_main, now());
  if v_count <> 1 then
    raise exception 'ROOM failed: active guest count %', v_count;
  end if;

  -- rate limits: fixed windows, per actor/action, and invalid args
  if not public.room_actor_check_rate('guest:g1', 'comment', 2, 60,
        timestamptz '2026-12-28T12:00:00Z') then
    raise exception 'ROOM failed: first rate call denied';
  end if;
  if not public.room_actor_check_rate('guest:g1', 'comment', 2, 60,
        timestamptz '2026-12-28T12:00:10Z') then
    raise exception 'ROOM failed: second rate call denied';
  end if;
  if public.room_actor_check_rate('guest:g1', 'comment', 2, 60,
        timestamptz '2026-12-28T12:00:20Z') then
    raise exception 'ROOM failed: third rate call allowed';
  end if;
  if not public.room_actor_check_rate('guest:g1', 'comment', 2, 60,
        timestamptz '2026-12-28T12:01:00Z') then
    raise exception 'ROOM failed: next window denied';
  end if;
  if not public.room_actor_check_rate('guest:g2', 'comment', 2, 60,
        timestamptz '2026-12-28T12:00:00Z') then
    raise exception 'ROOM failed: separate actor denied';
  end if;
  if public.room_actor_check_rate('', 'comment', 2, 60,
        timestamptz '2026-12-28T12:00:00Z') then
    raise exception 'ROOM failed: empty actor allowed';
  end if;
  if public.room_actor_check_rate('guest:g1', 'comment', 0, 60,
        timestamptz '2026-12-28T12:00:00Z') then
    raise exception 'ROOM failed: zero limit allowed';
  end if;

  -- purge: expired + closed rooms are deleted with all children.
  v_count := public.room_purge_expired(now());
  if v_count < 2 then
    raise exception 'ROOM failed: purge removed only % rooms', v_count;
  end if;
  if exists (select 1 from public.reading_rooms
             where id in (select id from room_ids where key in ('expired', 'closed')))
     or exists (select 1 from public.room_comments where body = 'Expired comment')
     or exists (select 1 from public.room_highlights
                where room_id = (select id from room_ids where key = 'expired')) then
    raise exception 'ROOM failed: purge left expired/closed room data';
  end if;
  if not exists (select 1 from public.reading_rooms
                 where id = (select id from room_ids where key = 'main')) then
    raise exception 'ROOM failed: purge removed live room';
  end if;
end;
$$;

-- Helper execute grants are service-role only.
do $$
begin
  if has_function_privilege('authenticated',
       'public.room_actor_check_rate(text,text,integer,integer,timestamptz)', 'execute')
     or has_function_privilege('anon',
       'public.room_actor_check_rate(text,text,integer,integer,timestamptz)', 'execute')
     or has_function_privilege('authenticated',
       'public.room_active_guest_count(uuid,timestamptz)', 'execute')
     or has_function_privilege('authenticated',
       'public.room_purge_expired(timestamptz)', 'execute')
     or has_function_privilege('authenticated',
       'public.room_snapshot_has_block(jsonb,text)', 'execute') then
    raise exception 'ROOM failed: room helper exposed to client roles';
  end if;
  if not has_function_privilege('service_role',
       'public.room_actor_check_rate(text,text,integer,integer,timestamptz)', 'execute')
     or not has_function_privilege('service_role',
       'public.room_active_guest_count(uuid,timestamptz)', 'execute')
     or not has_function_privilege('service_role',
       'public.room_purge_expired(timestamptz)', 'execute') then
    raise exception 'ROOM failed: room helper missing service_role grant';
  end if;
end;
$$;

-- Recreate expired/closed fixtures after purge for RLS checks.
do $$
declare
  v_snapshot jsonb := (select snapshot from public.reading_rooms where id = (select id from room_ids where key = 'main'));
  v_room uuid;
begin
  insert into public.reading_rooms
    (workspace_id, host_id, title, content_kind, source_label, snapshot,
     snapshot_hash, block_count, expires_at)
  values
    ('c0000000-0000-4000-8000-000000000001',
     'a1000000-0000-4000-8000-000000000001',
     'Expired Room', 'document', 'Launch Plan', v_snapshot,
     repeat('a', 64), 2, now() - interval '1 hour')
  returning id into v_room;
  insert into room_ids values ('expired2', v_room);
  insert into public.room_comments (room_id, body, author_user_id, author_name)
  values (v_room, 'Expired comment', 'b2000000-0000-4000-8000-000000000002', 'Bob Editor');

  insert into public.reading_rooms
    (workspace_id, host_id, title, content_kind, source_label, snapshot,
     snapshot_hash, block_count, status, closed_at)
  values
    ('c0000000-0000-4000-8000-000000000001',
     'a1000000-0000-4000-8000-000000000001',
     'Closed Room', 'document', 'Launch Plan', v_snapshot,
     repeat('a', 64), 2, 'closed', now())
  returning id into v_room;
  insert into room_ids values ('closed2', v_room);
  insert into public.room_highlights
    (room_id, block_id, quote, color, author_user_id, author_name)
  values (v_room, 'b-2', 'Shared', 'teal', 'b2000000-0000-4000-8000-000000000002', 'Bob Editor');
end;
$$;

-- ---------------------------------------------------------------------------
-- RLS: self-host member reads, hidden rows, denied direct writes
-- ---------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  '{"sub":"b2000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_main uuid := (select id from room_ids where key = 'main');
  v_other uuid := (select id from room_ids where key = 'other');
  v_lapsed uuid := (select id from room_ids where key = 'lapsed');
  v_expired uuid := (select id from room_ids where key = 'expired2');
  v_closed uuid := (select id from room_ids where key = 'closed2');
  v_count int;
begin
  -- Only the live open room in the caller's active workspace is visible.
  if not exists (select 1 from public.reading_rooms where id = v_main) then
    raise exception 'ROOM failed: RLS hid member live room';
  end if;
  if exists (select 1 from public.reading_rooms where id in (v_other, v_lapsed, v_expired, v_closed)) then
    raise exception 'ROOM failed: RLS exposed other/lapsed/expired/closed room';
  end if;
  select count(*) into v_count from public.reading_rooms
   where workspace_id = 'c0000000-0000-4000-8000-000000000002';
  if v_count <> 0 then
    raise exception 'ROOM failed: RLS exposed other workspace rooms';
  end if;

  -- Highlights: only live rows of visible open rooms (deleted hidden).
  if not exists (select 1 from public.room_highlights
                 where room_id = v_main and quote = 'Shared reading') then
    raise exception 'ROOM failed: RLS hid live highlight';
  end if;
  if exists (select 1 from public.room_highlights where room_id = v_main and deleted_at is not null) then
    raise exception 'ROOM failed: RLS exposed deleted highlight';
  end if;
  if exists (select 1 from public.room_highlights where room_id in (v_other, v_expired)) then
    raise exception 'ROOM failed: RLS exposed other/expired highlights';
  end if;

  -- Comments: live rows of visible open rooms only.
  if not exists (select 1 from public.room_comments where room_id = v_main and body = 'Root comment') then
    raise exception 'ROOM failed: RLS hid live comment';
  end if;
  if exists (select 1 from public.room_comments where room_id = v_main and deleted_at is not null) then
    raise exception 'ROOM failed: RLS exposed deleted comment';
  end if;
  if exists (select 1 from public.room_comments where room_id in (v_other, v_expired)) then
    raise exception 'ROOM failed: RLS exposed other/expired comments';
  end if;

  -- Invites/guests have no client access at all.
  begin
    perform 1 from public.room_invites limit 1;
    raise exception 'ROOM failed: authenticated read room_invites';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.room_guests limit 1;
    raise exception 'ROOM failed: authenticated read room_guests';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.room_rate_limits limit 1;
    raise exception 'ROOM failed: authenticated read room_rate_limits';
  exception when insufficient_privilege then null;
  end;

  -- Direct writes denied on readable tables.
  begin
    insert into public.reading_rooms
      (workspace_id, host_id, title, content_kind, source_label, snapshot, snapshot_hash, block_count)
    values ('c0000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000002',
            'Direct', 'document', 'x', '{}'::jsonb, repeat('a', 64), 1);
    raise exception 'ROOM failed: direct room insert allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.reading_rooms set title = 'Hacked' where id = v_main;
    raise exception 'ROOM failed: direct room update allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.reading_rooms where id = v_main;
    raise exception 'ROOM failed: direct room delete allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.room_highlights (room_id, block_id, quote, author_user_id, author_name)
    values (v_main, 'b-2', 'Direct', 'b2000000-0000-4000-8000-000000000002', 'Bob');
    raise exception 'ROOM failed: direct highlight insert allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.room_highlights set quote = 'Hacked' where room_id = v_main;
    raise exception 'ROOM failed: direct highlight update allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.room_highlights where room_id = v_main;
    raise exception 'ROOM failed: direct highlight delete allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.room_comments (room_id, body, author_user_id, author_name)
    values (v_main, 'Direct', 'b2000000-0000-4000-8000-000000000002', 'Bob');
    raise exception 'ROOM failed: direct comment insert allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.room_comments set body = 'Hacked' where room_id = v_main;
    raise exception 'ROOM failed: direct comment update allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.room_comments where room_id = v_main;
    raise exception 'ROOM failed: direct comment delete allowed';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Viewer can read same visible rows; direct writes still denied.
select set_config('request.jwt.claim.sub', 'c3000000-0000-4000-8000-000000000003', true);
select set_config('request.jwt.claims',
  '{"sub":"c3000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
declare
  v_main uuid := (select id from room_ids where key = 'main');
begin
  if not exists (select 1 from public.reading_rooms where id = v_main) then
    raise exception 'ROOM failed: viewer could not read live room';
  end if;
  begin
    insert into public.room_comments (room_id, body, author_user_id, author_name)
    values (v_main, 'Viewer direct', 'c3000000-0000-4000-8000-000000000003', 'Carol');
    raise exception 'ROOM failed: viewer direct comment insert allowed';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Hosted mode: active host (Alice) keeps the room visible to members;
-- non-member/lapsed hosts see nothing.
reset role;
update public.billing_settings set hosted_mode = true where id = true;
insert into public.user_entitlements
  (user_id, tier, status, grace_until, current_period_end, canceled_at, updated_at)
values
  ('a1000000-0000-4000-8000-000000000001', 'sync', 'active', null,
   now() + interval '20 days', null, now());

set local role authenticated;
select set_config('request.jwt.claim.sub', 'd4000000-0000-4000-8000-000000000004', true);
select set_config('request.jwt.claims',
  '{"sub":"d4000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.reading_rooms
                 where id = (select id from room_ids where key = 'main')) then
    raise exception 'ROOM failed: member lost access with active hosted host';
  end if;
  if exists (select 1 from public.reading_rooms
             where workspace_id in ('c0000000-0000-4000-8000-000000000002',
                                    'c0000000-0000-4000-8000-000000000003')) then
    raise exception 'ROOM failed: hosted mode exposed cross/lapsed workspace rooms';
  end if;
end;
$$;

-- Non-member Erin sees nothing (her own workspace host is inactive).
select set_config('request.jwt.claim.sub', 'e5000000-0000-4000-8000-000000000005', true);
select set_config('request.jwt.claims',
  '{"sub":"e5000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
do $$
declare
  v_count int;
begin
  select count(*) into v_count from public.reading_rooms;
  if v_count <> 0 then
    raise exception 'ROOM failed: outsider/lapsed host saw % rooms', v_count;
  end if;
  select count(*) into v_count from public.room_highlights;
  if v_count <> 0 then
    raise exception 'ROOM failed: outsider/lapsed host saw % highlights', v_count;
  end if;
  select count(*) into v_count from public.room_comments;
  if v_count <> 0 then
    raise exception 'ROOM failed: outsider/lapsed host saw % comments', v_count;
  end if;
end;
$$;

-- Anon has no grants at all.
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
do $$
declare
  v_table text;
  v_tables text[] := array[
    'reading_rooms', 'room_invites', 'room_guests', 'room_highlights',
    'room_comments', 'room_rate_limits'
  ];
begin
  foreach v_table in array v_tables loop
    if has_table_privilege('anon', 'public.' || v_table, 'select')
       or has_table_privilege('anon', 'public.' || v_table, 'insert')
       or has_table_privilege('anon', 'public.' || v_table, 'update')
       or has_table_privilege('anon', 'public.' || v_table, 'delete') then
      raise exception 'ROOM failed: anon has grant on %', v_table;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.room_invites', 'select')
     or has_table_privilege('authenticated', 'public.room_guests', 'select')
     or has_table_privilege('authenticated', 'public.room_rate_limits', 'select')
     or has_table_privilege('authenticated', 'public.room_invites', 'insert')
     or has_table_privilege('authenticated', 'public.room_guests', 'insert')
     or has_table_privilege('authenticated', 'public.reading_rooms', 'insert')
     or has_table_privilege('authenticated', 'public.room_highlights', 'insert')
     or has_table_privilege('authenticated', 'public.room_comments', 'insert') then
    raise exception 'ROOM failed: unexpected authenticated grant';
  end if;
  if not has_table_privilege('authenticated', 'public.reading_rooms', 'select')
     or not has_table_privilege('authenticated', 'public.room_highlights', 'select')
     or not has_table_privilege('authenticated', 'public.room_comments', 'select') then
    raise exception 'ROOM failed: member select grants missing';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cascades: workspace -> rooms -> invites/guests/highlights/comments
-- ---------------------------------------------------------------------------

do $$
declare
  v_cascade uuid := (select id from room_ids where key = 'cascade');
  v_guest uuid;
  v_count int;
begin
  insert into public.room_guests (room_id, display_name, expires_at)
  values (v_cascade, 'Cascade Guest', now() + interval '1 hour')
  returning id into v_guest;
  insert into public.room_invites (room_id, token_hash, expires_at)
  values (v_cascade, repeat('e', 64), now() + interval '1 hour');
  insert into public.room_highlights
    (room_id, block_id, quote, author_user_id, author_name)
  values (v_cascade, 'b-2', 'Cascade highlight', 'a1000000-0000-4000-8000-000000000001', 'Alice Host');
  insert into public.room_highlights
    (room_id, block_id, quote, author_guest_id, author_name)
  values (v_cascade, 'b-2', 'Cascade guest highlight', v_guest, 'Cascade Guest');
  insert into public.room_comments
    (room_id, body, author_user_id, author_name)
  values (v_cascade, 'Cascade comment', 'a1000000-0000-4000-8000-000000000001', 'Alice Host');
  insert into public.room_comments
    (room_id, body, author_guest_id, author_name)
  values (v_cascade, 'Cascade guest comment', v_guest, 'Cascade Guest');

  delete from public.workspaces where id = 'c0000000-0000-4000-8000-000000000004';

  if exists (select 1 from public.reading_rooms where id = v_cascade) then
    raise exception 'ROOM failed: workspace delete left room';
  end if;
  select count(*) into v_count from public.room_invites where room_id = v_cascade;
  if v_count <> 0 then raise exception 'ROOM failed: workspace delete left invites'; end if;
  select count(*) into v_count from public.room_guests where room_id = v_cascade;
  if v_count <> 0 then raise exception 'ROOM failed: workspace delete left guests'; end if;
  select count(*) into v_count from public.room_highlights where room_id = v_cascade;
  if v_count <> 0 then raise exception 'ROOM failed: workspace delete left highlights'; end if;
  select count(*) into v_count from public.room_comments where room_id = v_cascade;
  if v_count <> 0 then raise exception 'ROOM failed: workspace delete left comments'; end if;

  -- Direct room delete cascades child rows too.
  delete from public.reading_rooms where id = (select id from room_ids where key = 'main');
  select count(*) into v_count from public.room_guests
   where room_id = (select id from room_ids where key = 'main');
  if v_count <> 0 then raise exception 'ROOM failed: room delete left guests'; end if;
  select count(*) into v_count from public.room_highlights
   where room_id = (select id from room_ids where key = 'main');
  if v_count <> 0 then raise exception 'ROOM failed: room delete left highlights'; end if;
  select count(*) into v_count from public.room_comments
   where room_id = (select id from room_ids where key = 'main');
  if v_count <> 0 then raise exception 'ROOM failed: room delete left comments'; end if;
end;
$$;

rollback;
