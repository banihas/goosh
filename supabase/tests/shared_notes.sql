-- Goosh shared note co-editing (Phase 8b) verification.
--
-- Run after `supabase db reset --no-seed`:
--   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/shared_notes.sql
--
-- The whole script runs in one transaction and rolls back. It proves:
--   * self-host parity and hosted host-entitlement gating for shared notes;
--   * role matrix (owner/editor edit, commenter comment-only, viewer
--     read-only, non-member and lapsed-host denial) on every RPC;
--   * create/state/list paging, snapshot + missed updates, append
--     monotonicity, idempotent retries, size/format validation,
--     compaction-required cap, compaction conflict/no-data-loss, title
--     rename, soft delete + hide, caps/rate limits;
--   * comments create/reply/anchor/rate/resolve/tombstone/list grouping,
--     display-name safety (no emails), and delete permissions;
--   * RLS: members read only live rows of accessible shared workspaces,
--     cross-workspace/non-member/lapsed-host visibility denied, direct
--     client writes denied, anon has no grants;
--   * Realtime topic helper allow/deny matrix and realtime.messages
--     select/insert policy behavior (when the local realtime schema exists);
--   * workspace delete cascades and account deletion nulls author refs.

\set ON_ERROR_STOP on
begin;
set search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- Fixtures: users, profiles, shared workspaces + memberships
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data) values
  ('a1000000-0000-4000-8000-000000000001', 'alice-host@example.com', '{}'),
  ('b2000000-0000-4000-8000-000000000002', 'bob-editor@example.com', '{}'),
  ('c3000000-0000-4000-8000-000000000003', 'carol-comment@example.com', '{}'),
  ('d4000000-0000-4000-8000-000000000004', 'dave-viewer@example.com', '{}'),
  ('e5000000-0000-4000-8000-000000000005', 'erin-outside@example.com', '{}'),
  ('f6000000-0000-4000-8000-000000000006', 'frank-comment@example.com', '{}'),
  ('11111111-1111-4111-8111-111111111111', 'rate-user@example.com', '{}'),
  ('22222222-2222-4222-8222-222222222222', 'cap-user@example.com', '{}'),
  ('33333333-3333-4333-8333-333333333333', 'rate-commenter@example.com', '{}'),
  ('44444444-4444-4444-8444-444444444444', 'delete-commenter@example.com', '{}');

do $$
begin
  perform public.update_display_name_for_user(
    'a1000000-0000-4000-8000-000000000001', 'Alice Host');
  perform public.update_display_name_for_user(
    'b2000000-0000-4000-8000-000000000002', 'Bob Editor');
  perform public.update_display_name_for_user(
    'c3000000-0000-4000-8000-000000000003', 'Carol Comment');
  perform public.update_display_name_for_user(
    'd4000000-0000-4000-8000-000000000004', 'Dave Viewer');
  perform public.update_display_name_for_user(
    'e5000000-0000-4000-8000-000000000005', 'Erin Outside');
  perform public.update_display_name_for_user(
    'f6000000-0000-4000-8000-000000000006', 'Frank Comment');
  perform public.update_display_name_for_user(
    '33333333-3333-4333-8333-333333333333', 'Rita Commenter');
  perform public.update_display_name_for_user(
    '44444444-4444-4444-8444-444444444444', 'Dana Commenter');
end;
$$;

-- Self-hosted default for the first parity checks.
update public.billing_settings set hosted_mode = false where id = true;

insert into public.workspaces (id, name, owner_id, kind, created_by) values
  ('b0000000-0000-4000-8000-000000000001', 'Main Shared', 'a1000000-0000-4000-8000-000000000001', 'shared', 'a1000000-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-000000000002', 'Other Shared', 'a1000000-0000-4000-8000-000000000001', 'shared', 'a1000000-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-000000000003', 'Lapsed Host', 'e5000000-0000-4000-8000-000000000005', 'shared', 'e5000000-0000-4000-8000-000000000005'),
  ('b0000000-0000-4000-8000-000000000004', 'Cap Shared', 'a1000000-0000-4000-8000-000000000001', 'shared', 'a1000000-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-000000000005', 'Cascade Shared', 'a1000000-0000-4000-8000-000000000001', 'shared', 'a1000000-0000-4000-8000-000000000001');

insert into public.workspace_members (workspace_id, user_id, role) values
  ('b0000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 'owner'),
  ('b0000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000002', 'editor'),
  ('b0000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000003', 'commenter'),
  ('b0000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000004', 'viewer'),
  ('b0000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000006', 'commenter'),
  ('b0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'editor'),
  ('b0000000-0000-4000-8000-000000000001', '33333333-3333-4333-8333-333333333333', 'commenter'),
  ('b0000000-0000-4000-8000-000000000001', '44444444-4444-4444-8444-444444444444', 'commenter'),
  ('b0000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000001', 'owner'),
  ('b0000000-0000-4000-8000-000000000003', 'e5000000-0000-4000-8000-000000000005', 'owner'),
  ('b0000000-0000-4000-8000-000000000003', 'b2000000-0000-4000-8000-000000000002', 'editor'),
  ('b0000000-0000-4000-8000-000000000004', 'a1000000-0000-4000-8000-000000000001', 'owner'),
  ('b0000000-0000-4000-8000-000000000004', '22222222-2222-4222-8222-222222222222', 'editor'),
  ('b0000000-0000-4000-8000-000000000005', 'a1000000-0000-4000-8000-000000000001', 'owner');

create temp table sn_ids (key text primary key, id uuid) on commit drop;
grant select on sn_ids to authenticated, service_role;
grant all on sn_ids to service_role;

-- ---------------------------------------------------------------------------
-- Self-host parity: no entitlement required; editor creates a note
-- ---------------------------------------------------------------------------

do $$
declare
  v_res jsonb;
  v_id uuid;
begin
  if not public.workspace_host_active('b0000000-0000-4000-8000-000000000003') then
    raise exception 'SN failed: self-host lapsed workspace should be active';
  end if;
  v_res := public.create_shared_note(
    'b0000000-0000-4000-8000-000000000001',
    'b2000000-0000-4000-8000-000000000002',
    '  Launch   Plan  ',
    decode('010203', 'hex'),
    '# Launch Plan',
    'create-client'
  );
  if v_res->>'title' <> 'Launch Plan'
     or v_res->>'workspace_id' <> 'b0000000-0000-4000-8000-000000000001'
     or (v_res->>'seq')::bigint <> 1
     or (v_res->>'latest_seq')::bigint <> 1
     or (v_res->>'snapshot_seq')::bigint <> 0
     or v_res->>'role' <> 'editor'
     or not (v_res->>'can_edit')::boolean
     or not (v_res->>'can_comment')::boolean then
    raise exception 'SN failed: self-host create returned %', v_res;
  end if;
  v_id := (v_res->>'id')::uuid;
  insert into sn_ids values ('main_note', v_id);

  -- Self-host note in the lapsed-host workspace (will be inaccessible under
  -- hosted mode until self-host is restored at the end).
  v_res := public.create_shared_note(
    'b0000000-0000-4000-8000-000000000003',
    'e5000000-0000-4000-8000-000000000005',
    'Lapsed Note',
    decode('0a0b', 'hex'),
    'lapsed markdown'
  );
  insert into sn_ids values ('lapsed_note', (v_res->>'id')::uuid);

  -- Self-host owner can also edit an existing note.
  v_res := public.update_shared_note_title(
    v_id, 'a1000000-0000-4000-8000-000000000001', 'Launch Plan Renamed');
  if v_res->>'title' <> 'Launch Plan Renamed' then
    raise exception 'SN failed: self-host title update returned %', v_res;
  end if;
  perform public.update_shared_note_title(
    v_id, 'a1000000-0000-4000-8000-000000000001', 'Launch Plan');
end;
$$;

-- ---------------------------------------------------------------------------
-- Hosted mode: activate Alice's host entitlement; ws_lapsed stays inactive
-- ---------------------------------------------------------------------------

update public.billing_settings set hosted_mode = true where id = true;
insert into public.user_entitlements
  (user_id, tier, status, grace_until, current_period_end, canceled_at, updated_at)
values
  ('a1000000-0000-4000-8000-000000000001', 'sync', 'active', null,
   now() + interval '20 days', null, now());

do $$
begin
  if not public.workspace_host_active('b0000000-0000-4000-8000-000000000001') then
    raise exception 'SN failed: active host workspace inactive';
  end if;
  if public.workspace_host_active('b0000000-0000-4000-8000-000000000003') then
    raise exception 'SN failed: lapsed host workspace active';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Role matrix + validation on create / state / list / append
-- ---------------------------------------------------------------------------

do $$
declare
  v_note uuid := (select id from sn_ids where key = 'main_note');
  v_lapsed uuid := (select id from sn_ids where key = 'lapsed_note');
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_carol uuid := 'c3000000-0000-4000-8000-000000000003';
  v_dave uuid := 'd4000000-0000-4000-8000-000000000004';
  v_erin uuid := 'e5000000-0000-4000-8000-000000000005';
  v_res jsonb;
  v_state jsonb;
  v_count int;
begin
  -- Viewers/commenters/non-members/lapsed hosts cannot create notes.
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_dave, 'Nope',
      decode('01', 'hex'), '');
    raise exception 'SN failed: viewer created a note';
  exception when others then
    if sqlerrm <> 'editor_required' then raise; end if;
  end;
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_carol, 'Nope',
      decode('01', 'hex'), '');
    raise exception 'SN failed: commenter created a note';
  exception when others then
    if sqlerrm <> 'editor_required' then raise; end if;
  end;
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_erin, 'Nope',
      decode('01', 'hex'), '');
    raise exception 'SN failed: non-member created a note';
  exception when others then
    if sqlerrm <> 'not_member' then raise; end if;
  end;
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000003', v_bob, 'Nope',
      decode('01', 'hex'), '');
    raise exception 'SN failed: lapsed host editor created a note';
  exception when others then
    if sqlerrm <> 'host_inactive' then raise; end if;
  end;

  -- Input validation.
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_bob, '   ',
      decode('01', 'hex'), '');
    raise exception 'SN failed: empty title accepted';
  exception when others then
    if sqlerrm <> 'invalid_title' then raise; end if;
  end;
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_bob, repeat('a', 201),
      decode('01', 'hex'), '');
    raise exception 'SN failed: long title accepted';
  exception when others then
    if sqlerrm <> 'invalid_title' then raise; end if;
  end;
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_bob, 'Title',
      decode('', 'hex'), '');
    raise exception 'SN failed: empty initial update accepted';
  exception when others then
    if sqlerrm <> 'invalid_update' then raise; end if;
  end;
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_bob, 'Title',
      '\\x01'::bytea, repeat('x', 2097153));
    raise exception 'SN failed: oversized markdown accepted';
  exception when others then
    if sqlerrm <> 'invalid_markdown' then raise; end if;
  end;
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_bob, 'Title',
      '\\x01'::bytea, '', repeat('c', 81));
    raise exception 'SN failed: oversized client id accepted';
  exception when others then
    if sqlerrm <> 'invalid_client_id' then raise; end if;
  end;

  -- Personal workspace rejected.
  begin
    perform public.create_shared_note(
      (select id from public.workspaces where owner_id = v_bob and kind = 'personal'),
      v_bob, 'Nope', '\\x01'::bytea, '');
    raise exception 'SN failed: personal workspace note accepted';
  exception when others then
    if sqlerrm <> 'personal_workspace' then raise; end if;
  end;

  -- get_shared_note_state role flags.
  v_state := public.get_shared_note_state(v_note, v_dave);
  if v_state->>'role' <> 'viewer'
     or (v_state->>'can_edit')::boolean
     or (v_state->>'can_comment')::boolean
     or v_state->>'snapshot' is not null
     or jsonb_array_length(v_state->'updates') <> 1
     or (v_state->'updates'->0->>'seq')::bigint <> 1
     or (v_state->>'latest_seq')::bigint <> 1
     or (v_state->>'has_more')::boolean then
    raise exception 'SN failed: viewer state unexpected %', v_state;
  end if;
  v_state := public.get_shared_note_state(v_note, v_carol);
  if v_state->>'role' <> 'commenter'
     or (v_state->>'can_edit')::boolean
     or not (v_state->>'can_comment')::boolean then
    raise exception 'SN failed: commenter state flags unexpected %', v_state;
  end if;
  v_state := public.get_shared_note_state(v_note, v_alice);
  if v_state->>'role' <> 'owner'
     or not (v_state->>'can_edit')::boolean
     or not (v_state->>'can_comment')::boolean then
    raise exception 'SN failed: owner state flags unexpected %', v_state;
  end if;
  begin
    perform public.get_shared_note_state(v_note, v_erin);
    raise exception 'SN failed: outsider read state';
  exception when others then
    if sqlerrm <> 'not_member' then raise; end if;
  end;
  begin
    perform public.get_shared_note_state(v_lapsed, v_bob);
    raise exception 'SN failed: lapsed host read state';
  exception when others then
    if sqlerrm <> 'host_inactive' then raise; end if;
  end;
  begin
    perform public.list_shared_notes('b0000000-0000-4000-8000-000000000003', v_bob);
    raise exception 'SN failed: lapsed host listed notes';
  exception when others then
    if sqlerrm <> 'host_inactive' then raise; end if;
  end;
  begin
    perform public.list_shared_notes('b0000000-0000-4000-8000-000000000001', v_erin);
    raise exception 'SN failed: outsider listed notes';
  exception when others then
    if sqlerrm <> 'not_member' then raise; end if;
  end;

  -- list_shared_notes metadata only (no snapshot/update bytes, no emails).
  v_res := public.list_shared_notes('b0000000-0000-4000-8000-000000000001', v_dave);
  if jsonb_array_length(v_res->'notes') <> 1
     or (v_res->>'can_edit')::boolean
     or (v_res->>'can_comment')::boolean
     or v_res->'notes'->0->>'title' <> 'Launch Plan'
     or v_res->'notes'->0 ? 'snapshot'
     or v_res->'notes'->0 ? 'updates'
     or v_res::text ~ '@' then
    raise exception 'SN failed: list_shared_notes leaked or missed metadata %', v_res;
  end if;

  -- Viewer cannot append; non-member cannot append; lapsed cannot append.
  begin
    perform public.append_shared_note_update(v_note, v_dave, 'v1', '\\x02'::bytea);
    raise exception 'SN failed: viewer appended update';
  exception when others then
    if sqlerrm <> 'editor_required' then raise; end if;
  end;
  begin
    perform public.append_shared_note_update(v_note, v_carol, 'c1', '\\x02'::bytea);
    raise exception 'SN failed: commenter appended update';
  exception when others then
    if sqlerrm <> 'editor_required' then raise; end if;
  end;
  begin
    perform public.append_shared_note_update(v_note, v_erin, 'x1', '\\x02'::bytea);
    raise exception 'SN failed: outsider appended update';
  exception when others then
    if sqlerrm <> 'not_member' then raise; end if;
  end;
  begin
    perform public.append_shared_note_update(v_lapsed, v_bob, 'x1', '\\x02'::bytea);
    raise exception 'SN failed: lapsed host appended update';
  exception when others then
    if sqlerrm <> 'host_inactive' then raise; end if;
  end;

  -- Append validation.
  begin
    perform public.append_shared_note_update(v_note, v_bob, 'client-a', decode('', 'hex'));
    raise exception 'SN failed: empty update appended';
  exception when others then
    if sqlerrm <> 'invalid_update' then raise; end if;
  end;
  begin
    perform public.append_shared_note_update(v_note, v_bob, '', '\\x01'::bytea);
    raise exception 'SN failed: empty client id accepted';
  exception when others then
    if sqlerrm <> 'invalid_client_id' then raise; end if;
  end;
  begin
    perform public.append_shared_note_update(v_note, v_bob, repeat('c', 81), '\\x01'::bytea);
    raise exception 'SN failed: long client id accepted';
  exception when others then
    if sqlerrm <> 'invalid_client_id' then raise; end if;
  end;
  begin
    perform public.append_shared_note_update(
      v_note, v_bob, 'too-big', decode(repeat('aa', 262145), 'hex'));
    raise exception 'SN failed: oversized update accepted';
  exception when others then
    if sqlerrm <> 'invalid_update' then raise; end if;
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Append: monotonic sequence, idempotent retries, paging
-- ---------------------------------------------------------------------------

do $$
declare
  v_note uuid := (select id from sn_ids where key = 'main_note');
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_res jsonb;
  v_state jsonb;
  v_count int;
begin
  -- Same bytes + client id retried -> duplicate with original seq.
  select public.append_shared_note_update(v_note, v_bob, 'bob-1', '\\x10'::bytea)
    into v_res;
  if (v_res->>'seq')::bigint <> 2 or (v_res->>'duplicate')::boolean then
    raise exception 'SN failed: first append returned %', v_res;
  end if;
  select public.append_shared_note_update(v_note, v_bob, 'bob-1', '\\x10'::bytea)
    into v_res;
  if (v_res->>'seq')::bigint <> 2 or not (v_res->>'duplicate')::boolean then
    raise exception 'SN failed: retry not idempotent %', v_res;
  end if;
  select count(*) into v_count from public.shared_note_updates where note_id = v_note;
  if v_count <> 2 then
    raise exception 'SN failed: duplicate append inserted a row (% rows)', v_count;
  end if;

  -- Same update, different client id -> new seq.
  select public.append_shared_note_update(v_note, v_bob, 'bob-2', '\\x10'::bytea)
    into v_res;
  if (v_res->>'seq')::bigint <> 3 or (v_res->>'duplicate')::boolean then
    raise exception 'SN failed: different client id did not append %', v_res;
  end if;
  -- Same client id, different bytes -> new seq.
  select public.append_shared_note_update(v_note, v_alice, 'bob-2', '\\x11'::bytea)
    into v_res;
  if (v_res->>'seq')::bigint <> 4 or (v_res->>'duplicate')::boolean then
    raise exception 'SN failed: different bytes did not append %', v_res;
  end if;
  select public.append_shared_note_update(v_note, v_alice, 'alice-1', '\\x12'::bytea)
    into v_res;
  if (v_res->>'seq')::bigint <> 5 then
    raise exception 'SN failed: expected seq 5 got %', v_res;
  end if;

  -- Paging: newest seq 5, snapshot_seq 0; after 0 limit 3 -> 1..3 has_more.
  v_state := public.get_shared_note_state(v_note, v_bob, 0, 3);
  if jsonb_array_length(v_state->'updates') <> 3
     or not (v_state->>'has_more')::boolean
     or (v_state->'updates'->0->>'seq')::bigint <> 1
     or (v_state->'updates'->2->>'seq')::bigint <> 3
     or v_state->'updates'->0->>'data' <> 'AQID'
     or (v_state->>'latest_seq')::bigint <> 5 then
    raise exception 'SN failed: first page unexpected %', v_state;
  end if;
  v_state := public.get_shared_note_state(v_note, v_bob, 3, 3);
  if jsonb_array_length(v_state->'updates') <> 2
     or (v_state->>'has_more')::boolean
     or (v_state->'updates'->0->>'seq')::bigint <> 4
     or (v_state->'updates'->1->>'seq')::bigint <> 5 then
    raise exception 'SN failed: second page unexpected %', v_state;
  end if;
  -- after beyond latest -> empty, no more.
  v_state := public.get_shared_note_state(v_note, v_bob, 5, 10);
  if jsonb_array_length(v_state->'updates') <> 0
     or (v_state->>'has_more')::boolean then
    raise exception 'SN failed: after-latest page unexpected %', v_state;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Compaction: conflict, pruning, no data loss, snapshot fetch semantics
-- ---------------------------------------------------------------------------

do $$
declare
  v_note uuid := (select id from sn_ids where key = 'main_note');
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_dave uuid := 'd4000000-0000-4000-8000-000000000004';
  v_res jsonb;
  v_state jsonb;
  v_count int;
begin
  -- Wrong through_seq -> conflict, no mutation.
  v_res := public.compact_shared_note(
    v_note, v_bob, 'Launch Plan', '# Snapshot', decode('a1a2', 'hex'), 4);
  if not (v_res->>'conflict')::boolean
     or v_res->>'error' <> 'conflict'
     or (v_res->>'latest_seq')::bigint <> 5 then
    raise exception 'SN failed: compact stale seq did not conflict %', v_res;
  end if;
  select count(*) into v_count from public.shared_note_updates where note_id = v_note;
  if v_count <> 5 then
    raise exception 'SN failed: conflict mutated updates (% rows)', v_count;
  end if;
  select count(*) into v_count from public.shared_notes
   where id = v_note and snapshot is null and snapshot_seq = 0;
  if v_count <> 1 then
    raise exception 'SN failed: conflict mutated note snapshot';
  end if;

  -- Viewer cannot compact; invalid inputs rejected.
  begin
    perform public.compact_shared_note(
      v_note, v_dave, 'T', 'M', '\\x01'::bytea, 5);
    raise exception 'SN failed: viewer compacted';
  exception when others then
    if sqlerrm <> 'editor_required' then raise; end if;
  end;
  begin
    perform public.compact_shared_note(
      v_note, v_bob, 'T', 'M', decode('', 'hex'), 5);
    raise exception 'SN failed: empty snapshot accepted';
  exception when others then
    if sqlerrm <> 'invalid_state' then raise; end if;
  end;
  begin
    perform public.compact_shared_note(
      v_note, v_bob, repeat('t', 201), 'M', '\\x01'::bytea, 5);
    raise exception 'SN failed: oversized compact title accepted';
  exception when others then
    if sqlerrm <> 'invalid_title' then raise; end if;
  end;
  begin
    perform public.compact_shared_note(
      v_note, v_bob, 'T', repeat('x', 2097153), '\\x01'::bytea, 5);
    raise exception 'SN failed: oversized compact markdown accepted';
  exception when others then
    if sqlerrm <> 'invalid_markdown' then raise; end if;
  end;

  -- Successful compaction through 5; empty title preserves existing title.
  v_res := public.compact_shared_note(
    v_note, v_bob, '   ', E'# Materialized\n\nHello', decode('cafe', 'hex'), 5);
  if not (v_res->>'ok')::boolean
     or v_res->>'title' <> 'Launch Plan'
     or v_res->>'markdown' <> E'# Materialized\n\nHello'
     or (v_res->>'snapshot_seq')::bigint <> 5
     or (v_res->>'latest_seq')::bigint <> 5 then
    raise exception 'SN failed: compact success returned %', v_res;
  end if;
  select count(*) into v_count from public.shared_note_updates where note_id = v_note;
  if v_count <> 0 then
    raise exception 'SN failed: compaction did not prune updates (% rows)', v_count;
  end if;
  select count(*) into v_count from public.shared_notes
   where id = v_note and octet_length(snapshot) = 2
     and encode(snapshot, 'hex') = 'cafe';
  if v_count <> 1 then
    raise exception 'SN failed: snapshot bytes not stored';
  end if;

  -- Client behind snapshot gets snapshot + no updates; client at/after
  -- snapshot gets no snapshot.
  v_state := public.get_shared_note_state(v_note, v_bob, 0);
  if v_state->>'snapshot' <> encode(decode('cafe', 'hex'), 'base64')
     or jsonb_array_length(v_state->'updates') <> 0
     or (v_state->>'snapshot_seq')::bigint <> 5 then
    raise exception 'SN failed: snapshot fetch unexpected %', v_state;
  end if;
  v_state := public.get_shared_note_state(v_note, v_bob, 5);
  if v_state->>'snapshot' is not null
     or jsonb_array_length(v_state->'updates') <> 0 then
    raise exception 'SN failed: up-to-date fetch unexpected %', v_state;
  end if;

  -- Append after snapshot starts at snapshot_seq + 1, then a stale compaction
  -- (through 5) conflicts; compacting through 6 prunes without data loss.
  select public.append_shared_note_update(v_note, v_bob, 'bob-3', '\\x20'::bytea)
    into v_res;
  if (v_res->>'seq')::bigint <> 6 then
    raise exception 'SN failed: post-compaction append returned %', v_res;
  end if;
  v_state := public.get_shared_note_state(v_note, v_bob, 5);
  if v_state->>'snapshot' is not null
     or jsonb_array_length(v_state->'updates') <> 1
     or (v_state->'updates'->0->>'seq')::bigint <> 6 then
    raise exception 'SN failed: after-snapshot incremental fetch %', v_state;
  end if;
  v_res := public.compact_shared_note(
    v_note, v_bob, 'Launch Plan', '# v2', decode('cafe02', 'hex'), 5);
  if not (v_res->>'conflict')::boolean
     or (v_res->>'latest_seq')::bigint <> 6 then
    raise exception 'SN failed: stale compaction after append did not conflict %', v_res;
  end if;
  v_res := public.compact_shared_note(
    v_note, v_bob, 'Launch Plan v2', '# v2', decode('cafe02', 'hex'), 6);
  if not (v_res->>'ok')::boolean or v_res->>'title' <> 'Launch Plan v2' then
    raise exception 'SN failed: compaction through 6 returned %', v_res;
  end if;
  select count(*) into v_count from public.shared_note_updates where note_id = v_note;
  if v_count <> 0 then
    raise exception 'SN failed: compaction through 6 left updates';
  end if;
  v_state := public.get_shared_note_state(v_note, v_bob, 0);
  if v_state->>'snapshot' <> encode(decode('cafe02', 'hex'), 'base64')
     or v_state->>'markdown' <> '# v2'
     or v_state->>'title' <> 'Launch Plan v2'
     or (v_state->>'snapshot_seq')::bigint <> 6
     or (v_state->>'latest_seq')::bigint <> 6 then
    raise exception 'SN failed: post-6 state unexpected %', v_state;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Compaction-required cap: 500 uncompacted updates
-- ---------------------------------------------------------------------------

do $$
declare
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_cap_note uuid;
  v_res jsonb;
  v_count int;
begin
  v_res := public.create_shared_note(
    'b0000000-0000-4000-8000-000000000001', v_alice, 'Cap Note',
    '\\x01'::bytea, 'cap');
  v_cap_note := (v_res->>'id')::uuid;
  insert into sn_ids values ('cap_note', v_cap_note);

  insert into public.shared_note_updates
    (note_id, workspace_id, seq, update_data, client_id, update_hash, author_id)
  select
    v_cap_note,
    'b0000000-0000-4000-8000-000000000001',
    g,
    decode('01', 'hex'),
    'direct-' || g,
    encode(extensions.digest(decode('01', 'hex') || int4send(g), 'sha256'), 'hex'),
    v_alice
  from generate_series(2, 500) g;
  select count(*) into v_count from public.shared_note_updates where note_id = v_cap_note;
  if v_count <> 500 then
    raise exception 'SN failed: cap fixture has % updates', v_count;
  end if;

  begin
    perform public.append_shared_note_update(v_cap_note, v_bob, 'cap-1', '\\x02'::bytea);
    raise exception 'SN failed: append beyond 500 updates accepted';
  exception when others then
    if sqlerrm <> 'compaction_required' then raise; end if;
  end;

  -- Compacting clears the backlog; appends resume at 501.
  v_res := public.compact_shared_note(
    v_cap_note, v_alice, 'Cap Note', 'compacted', decode('01', 'hex'), 500);
  if not (v_res->>'ok')::boolean then
    raise exception 'SN failed: cap compaction failed %', v_res;
  end if;
  v_res := public.append_shared_note_update(v_cap_note, v_bob, 'cap-2', '\\x03'::bytea);
  if (v_res->>'seq')::bigint <> 501 then
    raise exception 'SN failed: append after compaction returned %', v_res;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Note cap (200/workspace) and create rate limit (60/hour)
-- ---------------------------------------------------------------------------

do $$
declare
  v_cap_user uuid := '22222222-2222-4222-8222-222222222222';
  v_rate_user uuid := '11111111-1111-4111-8111-111111111111';
  v_res jsonb;
  v_i int;
begin
  -- 200 live notes already in ws_cap (direct rows) -> cap reached.
  insert into public.shared_notes (workspace_id, title, markdown, created_by, updated_by)
  select 'b0000000-0000-4000-8000-000000000004', 'Seed ' || g, '', 
         '22222222-2222-4222-8222-222222222222',
         '22222222-2222-4222-8222-222222222222'
  from generate_series(1, 200) g;
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000004', v_cap_user, 'Over Cap',
      '\\x01'::bytea, '');
    raise exception 'SN failed: 200-note cap not enforced';
  exception when others then
    if sqlerrm <> 'note_cap_reached' then raise; end if;
  end;

  -- 60 creates/minute succeed, 61st is rate_limited.
  for v_i in 1..60 loop
    v_res := public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_rate_user,
      'Rate ' || v_i, '\\x01'::bytea, '', 'rate-' || v_i);
    if (v_res->>'seq')::bigint <> 1 then
      raise exception 'SN failed: rate create % returned %', v_i, v_res;
    end if;
  end loop;
  begin
    perform public.create_shared_note(
      'b0000000-0000-4000-8000-000000000001', v_rate_user, 'Rate 61',
      '\\x01'::bytea, '');
    raise exception 'SN failed: create rate limit not enforced';
  exception when others then
    if sqlerrm <> 'rate_limited' then raise; end if;
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Rename + soft delete
-- ---------------------------------------------------------------------------

do $$
declare
  v_note uuid := (select id from sn_ids where key = 'main_note');
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_carol uuid := 'c3000000-0000-4000-8000-000000000003';
  v_dave uuid := 'd4000000-0000-4000-8000-000000000004';
  v_res jsonb;
  v_state jsonb;
  v_count int;
begin
  -- Title normalization collapses control chars/whitespace; role checks.
  v_res := public.update_shared_note_title(v_note, v_bob, E'  Good\x01Title  ');
  if v_res->>'title' <> 'Good Title' then
    raise exception 'SN failed: title normalization %', v_res;
  end if;
  begin
    perform public.update_shared_note_title(v_note, v_dave, 'Viewer');
    raise exception 'SN failed: viewer renamed note';
  exception when others then
    if sqlerrm <> 'editor_required' then raise; end if;
  end;
  begin
    perform public.update_shared_note_title(v_note, v_carol, 'Commenter');
    raise exception 'SN failed: commenter renamed note';
  exception when others then
    if sqlerrm <> 'editor_required' then raise; end if;
  end;
  begin
    perform public.update_shared_note_title(v_note, v_bob, '   ');
    raise exception 'SN failed: blank title accepted';
  exception when others then
    if sqlerrm <> 'invalid_title' then raise; end if;
  end;

  -- Create a disposable note to delete.
  v_res := public.create_shared_note(
    'b0000000-0000-4000-8000-000000000001', v_alice, 'Delete Me',
    '\\x05'::bytea, 'bye');
  insert into sn_ids values ('delete_note', (v_res->>'id')::uuid);

  begin
    perform public.delete_shared_note((select id from sn_ids where key = 'delete_note'), v_dave);
    raise exception 'SN failed: viewer deleted note';
  exception when others then
    if sqlerrm <> 'editor_required' then raise; end if;
  end;
  v_res := public.delete_shared_note((select id from sn_ids where key = 'delete_note'), v_bob);
  if not (v_res->>'deleted')::boolean or (v_res->>'already_deleted')::boolean then
    raise exception 'SN failed: delete returned %', v_res;
  end if;
  v_res := public.delete_shared_note((select id from sn_ids where key = 'delete_note'), v_bob);
  if not (v_res->>'deleted')::boolean or not (v_res->>'already_deleted')::boolean then
    raise exception 'SN failed: repeat delete not idempotent %', v_res;
  end if;

  -- Deleted note is invisible to all reads and rejected by mutations.
  begin
    perform public.get_shared_note_state((select id from sn_ids where key = 'delete_note'), v_bob);
    raise exception 'SN failed: deleted note state readable';
  exception when others then
    if sqlerrm <> 'note_not_found' then raise; end if;
  end;
  begin
    perform public.append_shared_note_update((select id from sn_ids where key = 'delete_note'), v_bob, 'z', '\\x01'::bytea);
    raise exception 'SN failed: deleted note accepted append';
  exception when others then
    if sqlerrm <> 'note_not_found' then raise; end if;
  end;
  begin
    perform public.update_shared_note_title((select id from sn_ids where key = 'delete_note'), v_bob, 'Z');
    raise exception 'SN failed: deleted note renamed';
  exception when others then
    if sqlerrm <> 'note_not_found' then raise; end if;
  end;
  v_res := public.list_shared_notes('b0000000-0000-4000-8000-000000000001', v_bob);
  if exists (
    select 1 from jsonb_array_elements(v_res->'notes') n
    where n->>'id' = (select id::text from sn_ids where key = 'delete_note')
  ) then
    raise exception 'SN failed: deleted note still listed';
  end if;
  select count(*) into v_count from public.shared_notes
   where id = (select id from sn_ids where key = 'delete_note')
     and deleted_at is not null;
  if v_count <> 1 then
    raise exception 'SN failed: delete did not tombstone the row';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Comments: create/reply/anchor/rate/resolve/delete/list
-- ---------------------------------------------------------------------------

do $$
declare
  v_note uuid := (select id from sn_ids where key = 'main_note');
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_carol uuid := 'c3000000-0000-4000-8000-000000000003';
  v_dave uuid := 'd4000000-0000-4000-8000-000000000004';
  v_erin uuid := 'e5000000-0000-4000-8000-000000000005';
  v_frank uuid := 'f6000000-0000-4000-8000-000000000006';
  v_commenter uuid := '33333333-3333-4333-8333-333333333333';
  v_root uuid;
  v_reply uuid;
  v_reply2 uuid;
  v_res jsonb;
  v_list jsonb;
  v_thread jsonb;
  v_count int;
begin
  -- Viewer/outsider/lapsed cannot comment; validation bounds.
  begin
    perform public.create_shared_note_comment(v_note, v_dave, 'Nope');
    raise exception 'SN failed: viewer created comment';
  exception when others then
    if sqlerrm <> 'commenter_required' then raise; end if;
  end;
  begin
    perform public.create_shared_note_comment(v_note, v_erin, 'Nope');
    raise exception 'SN failed: outsider created comment';
  exception when others then
    if sqlerrm <> 'not_member' then raise; end if;
  end;
  begin
    perform public.create_shared_note_comment(
      (select id from sn_ids where key = 'lapsed_note'), v_bob, 'Nope');
    raise exception 'SN failed: lapsed host comment accepted';
  exception when others then
    if sqlerrm <> 'host_inactive' then raise; end if;
  end;
  begin
    perform public.create_shared_note_comment(v_note, v_carol, '   ');
    raise exception 'SN failed: empty comment accepted';
  exception when others then
    if sqlerrm <> 'invalid_body' then raise; end if;
  end;
  begin
    perform public.create_shared_note_comment(v_note, v_carol, repeat('b', 4001));
    raise exception 'SN failed: oversized comment accepted';
  exception when others then
    if sqlerrm <> 'invalid_body' then raise; end if;
  end;
  begin
    perform public.create_shared_note_comment(
      v_note, v_carol, 'Bad anchor', 'bad block id!', 'q');
    raise exception 'SN failed: invalid anchor accepted';
  exception when others then
    if sqlerrm <> 'invalid_anchor' then raise; end if;
  end;
  begin
    perform public.create_shared_note_comment(
      v_note, v_carol, 'Long quote', 'block-1', repeat('q', 1001));
    raise exception 'SN failed: oversized quote accepted';
  exception when others then
    if sqlerrm <> 'invalid_quote' then raise; end if;
  end;
  begin
    perform public.create_shared_note_comment(
      v_note, v_carol, 'No parent', 'block-1', 'q', gen_random_uuid());
    raise exception 'SN failed: missing parent accepted';
  exception when others then
    if sqlerrm <> 'invalid_parent' then raise; end if;
  end;

  -- Root comment normalizes control chars/newlines and returns author name.
  v_res := public.create_shared_note_comment(
    v_note, v_carol, E'  First\x01 line\r\n\r\n\r\nSecond line  ',
    'block-1', E'  Quoted\x01 text  ');
  if v_res->>'body' <> E'First line\n\nSecond line'
     or v_res->>'quote' <> 'Quoted text'
     or v_res->>'block_id' <> 'block-1'
     or v_res->>'author_name' <> 'Carol Comment'
     or not (v_res->>'is_you')::boolean
     or (v_res->>'resolved')::boolean then
    raise exception 'SN failed: root comment returned %', v_res;
  end if;
  v_root := (v_res->>'id')::uuid;
  insert into sn_ids values ('comment_root', v_root);

  -- Editor and owner may also comment.
  select public.create_shared_note_comment(v_note, v_bob, 'Editor note', 'block-2', 'q2')
    into v_res;
  if v_res->>'author_name' <> 'Bob Editor' then
    raise exception 'SN failed: editor comment author %', v_res;
  end if;
end;
$$;

do $$
declare
  v_note uuid := (select id from sn_ids where key = 'main_note');
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_carol uuid := 'c3000000-0000-4000-8000-000000000003';
  v_dave uuid := 'd4000000-0000-4000-8000-000000000004';
  v_frank uuid := 'f6000000-0000-4000-8000-000000000006';
  v_commenter uuid := '33333333-3333-4333-8333-333333333333';
  v_root uuid := (select id from sn_ids where key = 'comment_root');
  v_reply uuid;
  v_reply2 uuid;
  v_res jsonb;
  v_list jsonb;
  v_thread jsonb;
  v_count int;
begin
  -- Viewer reply denied.
  begin
    perform public.create_shared_note_comment(v_note, v_dave, 'Viewer reply');
    raise exception 'SN failed: viewer reply accepted';
  exception when others then
    if sqlerrm <> 'commenter_required' then raise; end if;
  end;

  select public.create_shared_note_comment(
    v_note, v_frank, 'Frank reply', 'ignored-block', 'ignored quote', v_root)
    into v_res;
  if v_res->>'parent_id' <> v_root::text
     or v_res->>'block_id' <> 'block-1'
     or v_res->>'quote' <> 'Quoted text'
     or v_res->>'body' <> 'Frank reply'
     or v_res->>'author_name' <> 'Frank Comment' then
    raise exception 'SN failed: reply inherit/anchor unexpected %', v_res;
  end if;
  v_reply := (v_res->>'id')::uuid;
  insert into sn_ids values ('comment_reply', v_reply);

  -- Reply-to-reply rejected.
  begin
    perform public.create_shared_note_comment(v_note, v_carol, 'Nested', null, null, v_reply);
    raise exception 'SN failed: reply-to-reply accepted';
  exception when others then
    if sqlerrm <> 'invalid_parent' then raise; end if;
  end;

  -- Replies are not listed as roots; list groups with names and no emails.
  v_list := public.list_shared_note_comments(v_note, v_dave);
  if v_list->>'note_id' <> v_note::text
     or jsonb_array_length(v_list->'threads') <> 2
     or v_list::text ~ '@' then
    raise exception 'SN failed: list comments unexpected %', v_list;
  end if;
  select t into v_thread
    from jsonb_array_elements(v_list->'threads') t
   where t->>'id' = v_root::text;
  if v_thread is null
     or not exists (select 1 from jsonb_array_elements(v_thread->'replies') r where r->>'id' = v_reply::text)
     or v_thread->>'author_name' <> 'Carol Comment'
     or (v_thread->>'is_you')::boolean then
    raise exception 'SN failed: thread grouping unexpected %', v_thread;
  end if;

  -- Resolve/reopen via any commenter+; viewer denied; reply resolve rejected.
  begin
    perform public.resolve_shared_note_comment(v_root, v_dave, true);
    raise exception 'SN failed: viewer resolved thread';
  exception when others then
    if sqlerrm <> 'commenter_required' then raise; end if;
  end;
  v_res := public.resolve_shared_note_comment(v_root, v_carol, true);
  if not (v_res->>'resolved')::boolean
     or v_res->>'resolved_by' <> v_carol::text
     or v_res->>'resolved_at' is null then
    raise exception 'SN failed: resolve returned %', v_res;
  end if;
  v_res := public.resolve_shared_note_comment(v_root, v_carol, true);
  if not (v_res->>'resolved')::boolean then
    raise exception 'SN failed: idempotent resolve returned %', v_res;
  end if;
  v_res := public.resolve_shared_note_comment(v_root, v_bob, false);
  if (v_res->>'resolved')::boolean
     or v_res->>'resolved_by' is not null
     or v_res->>'resolved_at' is not null then
    raise exception 'SN failed: reopen returned %', v_res;
  end if;
  begin
    perform public.resolve_shared_note_comment(v_reply, v_carol, true);
    raise exception 'SN failed: resolved a reply';
  exception when others then
    if sqlerrm <> 'invalid_comment' then raise; end if;
  end;
  begin
    perform public.resolve_shared_note_comment(gen_random_uuid(), v_carol, true);
    raise exception 'SN failed: resolved missing comment';
  exception when others then
    if sqlerrm <> 'comment_not_found' then raise; end if;
  end;

  -- Delete permissions: non-author non-editor commenters are forbidden.
  begin
    perform public.delete_shared_note_comment(v_root, v_frank);
    raise exception 'SN failed: other commenter deleted root';
  exception when others then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;
  begin
    perform public.delete_shared_note_comment(v_root, v_dave);
    raise exception 'SN failed: viewer deleted root';
  exception when others then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;
  -- Author deletes own reply -> tombstoned, hidden from list.
  v_res := public.delete_shared_note_comment(v_reply, v_frank);
  if not (v_res->>'deleted')::boolean or (v_res->>'already_deleted')::boolean then
    raise exception 'SN failed: reply delete returned %', v_res;
  end if;
  select count(*) into v_count from public.shared_note_comments
   where id = v_reply and deleted_at is not null and body = '';
  if v_count <> 1 then
    raise exception 'SN failed: reply tombstone not stored';
  end if;
  -- Add a live reply so root deletion has a reply to cascade.
  perform public.create_shared_note_comment(
    v_note, v_carol, 'Second reply', null, null, v_root);
  -- Editor deletes Carol's root -> root + remaining replies tombstoned.
  v_res := public.delete_shared_note_comment(v_root, v_bob);
  if not (v_res->>'deleted')::boolean
     or (v_res->>'already_deleted')::boolean
     or (v_res->>'deleted_replies')::int < 1 then
    raise exception 'SN failed: root delete returned %', v_res;
  end if;
  v_list := public.list_shared_note_comments(v_note, v_dave);
  if exists (
    select 1 from jsonb_array_elements(v_list->'threads') t
    where t->>'id' = v_root::text
  ) then
    raise exception 'SN failed: deleted thread still listed';
  end if;
  select count(*) into v_count from public.shared_note_comments
   where (id = v_root or parent_id = v_root) and (deleted_at is null or body <> '');
  if v_count <> 0 then
    raise exception 'SN failed: root delete left visible children (% rows)', v_count;
  end if;
  v_res := public.delete_shared_note_comment(v_root, v_bob);
  if not (v_res->>'deleted')::boolean or not (v_res->>'already_deleted')::boolean then
    raise exception 'SN failed: repeat root delete not idempotent %', v_res;
  end if;

  -- Per-user/note comment rate limit: 10/min; 11th denied. Use a different
  -- live note so prior comments do not consume this note's window.
  declare
    v_rate_note uuid;
    v_i int;
    v_note_id uuid;
  begin
    select id into v_note_id from sn_ids where key = 'cap_note';
    for v_i in 1..10 loop
      perform public.create_shared_note_comment(v_note_id, v_commenter, 'Rate ' || v_i);
    end loop;
    begin
      perform public.create_shared_note_comment(v_note_id, v_commenter, 'Rate 11');
      raise exception 'SN failed: comment rate limit not enforced';
    exception when others then
      if sqlerrm <> 'rate_limited' then raise; end if;
    end;
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- RLS: visibility, cross-workspace isolation, direct-write denial
-- ---------------------------------------------------------------------------

-- Seed a second note in ws_other (Alice only) and a comment in ws_main that
-- remains live, plus a deleted comment/reply for visibility checks.
do $$
declare
  v_res jsonb;
  v_other uuid;
  v_live_comment uuid;
begin
  v_res := public.create_shared_note(
    'b0000000-0000-4000-8000-000000000002',
    'a1000000-0000-4000-8000-000000000001',
    'Other WS Note', '\\x09'::bytea, 'other');
  insert into sn_ids values ('other_note', (v_res->>'id')::uuid);
  v_other := (v_res->>'id')::uuid;
  perform public.append_shared_note_update(v_other, 'a1000000-0000-4000-8000-000000000001', 'o1', '\\x0a'::bytea);

  -- Live root + reply in main note.
  v_res := public.create_shared_note_comment(
    (select id from sn_ids where key = 'main_note'),
    'a1000000-0000-4000-8000-000000000001',
    'Live root', 'block-live', 'live quote');
  v_live_comment := (v_res->>'id')::uuid;
  insert into sn_ids values ('live_comment', v_live_comment);
  perform public.create_shared_note_comment(
    (select id from sn_ids where key = 'main_note'),
    'b2000000-0000-4000-8000-000000000002',
    'Live reply', null, null, v_live_comment);
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  '{"sub":"b2000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_main uuid := (select id from sn_ids where key = 'main_note');
  v_other uuid := (select id from sn_ids where key = 'other_note');
  v_lapsed uuid := (select id from sn_ids where key = 'lapsed_note');
  v_cap_note uuid := (select id from sn_ids where key = 'cap_note');
  v_count int;
  v_state jsonb;
  v_res jsonb;
begin
  -- Member reads own-workspace live notes only (no ws_other, no ws_lapsed,
  -- no deleted notes).
  if exists (select 1 from public.shared_notes where id = v_other)
     or exists (select 1 from public.shared_notes where id = v_lapsed) then
    raise exception 'SN failed: RLS exposed cross-workspace/lapsed note';
  end if;
  if not exists (select 1 from public.shared_notes where id = v_main) then
    raise exception 'SN failed: RLS hid member note';
  end if;
  select count(*) into v_count from public.shared_notes
   where workspace_id = 'b0000000-0000-4000-8000-000000000002';
  if v_count <> 0 then
    raise exception 'SN failed: RLS exposed other workspace notes';
  end if;
  -- Deleted note hidden.
  if exists (select 1 from public.shared_notes
             where id = (select id from sn_ids where key = 'delete_note')) then
    raise exception 'SN failed: RLS exposed deleted note';
  end if;
  -- Updates: only own-workspace live notes; ws_other update hidden.
  if exists (select 1 from public.shared_note_updates where note_id = v_other) then
    raise exception 'SN failed: RLS exposed other workspace updates';
  end if;
  if not exists (select 1 from public.shared_note_updates where note_id = v_cap_note) then
    raise exception 'SN failed: RLS hid own workspace updates';
  end if;
  -- Comments: live rows visible; deleted/tombstoned rows hidden.
  if not exists (select 1 from public.shared_note_comments where note_id = v_main)
     or exists (select 1 from public.shared_note_comments
                where id = (select id from sn_ids where key = 'comment_root'))
     or exists (select 1 from public.shared_note_comments
                where id = (select id from sn_ids where key = 'comment_reply')) then
    raise exception 'SN failed: RLS comments visibility wrong';
  end if;

  -- Direct client writes denied on all three tables.
  begin
    insert into public.shared_notes (workspace_id, title, markdown, created_by)
    values ('b0000000-0000-4000-8000-000000000001', 'Direct', '', auth.uid());
    raise exception 'SN failed: direct shared_notes insert allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.shared_notes set title = 'Hacked' where id = v_main;
    raise exception 'SN failed: direct shared_notes update allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.shared_notes where id = v_main;
    raise exception 'SN failed: direct shared_notes delete allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.shared_note_updates
      (note_id, workspace_id, seq, update_data, client_id, update_hash)
    values (v_main, 'b0000000-0000-4000-8000-000000000001', 999,
            '\\x01'::bytea, 'direct', repeat('0', 64));
    raise exception 'SN failed: direct update insert allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.shared_note_comments (workspace_id, note_id, body)
    values ('b0000000-0000-4000-8000-000000000001', v_main, 'Direct');
    raise exception 'SN failed: direct comment insert allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.shared_note_comments set body = 'Hacked';
    raise exception 'SN failed: direct comment update allowed';
  exception when insufficient_privilege then null;
  end;

  -- Spoofing another actor's id is rejected.
  begin
    perform public.get_shared_note_state(v_main, 'a1000000-0000-4000-8000-000000000001');
    raise exception 'SN failed: authenticated spoofed actor on get_state';
  exception when others then
    if sqlerrm <> 'not_authenticated' then raise; end if;
  end;
  begin
    perform public.append_shared_note_update(
      v_main, 'a1000000-0000-4000-8000-000000000001', 'spoof', '\\x01'::bytea);
    raise exception 'SN failed: authenticated spoofed actor on append';
  exception when others then
    if sqlerrm <> 'not_authenticated' then raise; end if;
  end;
  begin
    perform public.compact_shared_note(
      v_main, 'a1000000-0000-4000-8000-000000000001', 'T', 'M', '\\x01'::bytea, 0);
    raise exception 'SN failed: authenticated spoofed actor on compact';
  exception when others then
    if sqlerrm <> 'not_authenticated' then raise; end if;
  end;

  -- Authenticated caller can use own actor on granted RPCs.
  v_state := public.get_shared_note_state(v_main, 'b2000000-0000-4000-8000-000000000002');
  if v_state->>'id' <> v_main::text or not (v_state->>'can_edit')::boolean then
    raise exception 'SN failed: authenticated own-actor state failed %', v_state;
  end if;
  v_res := public.append_shared_note_update(
    v_main, 'b2000000-0000-4000-8000-000000000002', 'auth-1', '\\x30'::bytea);
  if (v_res->>'duplicate')::boolean then
    raise exception 'SN failed: authenticated append returned duplicate %', v_res;
  end if;

  -- Cross-workspace note RPC denied.
  begin
    perform public.get_shared_note_state(v_other, 'b2000000-0000-4000-8000-000000000002');
    raise exception 'SN failed: cross-workspace state readable';
  exception when others then
    if sqlerrm <> 'not_member' then raise; end if;
  end;
  begin
    perform public.append_shared_note_update(
      v_other, 'b2000000-0000-4000-8000-000000000002', 'x', '\\x01'::bytea);
    raise exception 'SN failed: cross-workspace append allowed';
  exception when others then
    if sqlerrm <> 'not_member' then raise; end if;
  end;
end;
$$;

-- Viewer authenticated: read-only state/list/comments, no writes.
select set_config('request.jwt.claim.sub', 'd4000000-0000-4000-8000-000000000004', true);
select set_config('request.jwt.claims',
  '{"sub":"d4000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
do $$
declare
  v_main uuid := (select id from sn_ids where key = 'main_note');
  v_state jsonb;
begin
  v_state := public.get_shared_note_state(v_main, 'd4000000-0000-4000-8000-000000000004');
  if (v_state->>'can_edit')::boolean or (v_state->>'can_comment')::boolean then
    raise exception 'SN failed: viewer flags wrong %', v_state;
  end if;
  begin
    perform public.create_shared_note_comment(v_main, 'd4000000-0000-4000-8000-000000000004', 'No');
    raise exception 'SN failed: viewer comment allowed';
  exception when others then
    if sqlerrm <> 'commenter_required' then raise; end if;
  end;
  if jsonb_array_length(public.list_shared_note_comments(
       v_main, 'd4000000-0000-4000-8000-000000000004')->'threads') < 1 then
    raise exception 'SN failed: viewer cannot read comments';
  end if;
end;
$$;

-- Outsider / lapsed-host member authenticated: no visibility at all.
select set_config('request.jwt.claim.sub', 'e5000000-0000-4000-8000-000000000005', true);
select set_config('request.jwt.claims',
  '{"sub":"e5000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
do $$
declare
  v_count int;
begin
  select count(*) into v_count from public.shared_notes;
  if v_count <> 0 then
    raise exception 'SN failed: outsider/lapsed host saw % notes', v_count;
  end if;
  select count(*) into v_count from public.shared_note_updates;
  if v_count <> 0 then
    raise exception 'SN failed: outsider/lapsed host saw % updates', v_count;
  end if;
  select count(*) into v_count from public.shared_note_comments;
  if v_count <> 0 then
    raise exception 'SN failed: outsider/lapsed host saw % comments', v_count;
  end if;
end;
$$;

-- Anon has no table grants and cannot read.
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
do $$
begin
  if has_table_privilege('anon', 'public.shared_notes', 'select')
     or has_table_privilege('anon', 'public.shared_note_updates', 'select')
     or has_table_privilege('anon', 'public.shared_note_comments', 'select') then
    raise exception 'SN failed: anon has shared note table grants';
  end if;
  if has_table_privilege('authenticated', 'public.shared_notes', 'insert')
     or has_table_privilege('authenticated', 'public.shared_notes', 'update')
     or has_table_privilege('authenticated', 'public.shared_notes', 'delete')
     or has_table_privilege('authenticated', 'public.shared_note_updates', 'insert')
     or has_table_privilege('authenticated', 'public.shared_note_comments', 'insert') then
    raise exception 'SN failed: authenticated has direct write grants';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Realtime topic helper + realtime.messages policies
-- ---------------------------------------------------------------------------

do $$
declare
  v_main uuid := (select id from sn_ids where key = 'main_note');
  v_lapsed uuid := (select id from sn_ids where key = 'lapsed_note');
  v_other uuid := (select id from sn_ids where key = 'other_note');
  v_topic text := 'workspace:b0000000-0000-4000-8000-000000000001:note:' || v_main::text;
  v_bad text[] := array[
    '',
    'workspace:b0000000-0000-4000-8000-000000000001:note:not-a-uuid',
    'workspace:b0000000-0000-4000-8000-000000000001:note:' || v_main::text || ':extra',
    'workspace:b0000000-0000-4000-8000-000000000002:note:' || v_main::text,
    'workspace:b0000000-0000-4000-8000-000000000001:note:' || v_lapsed::text,
    'workspace:b0000000-0000-4000-8000-000000000003:note:' || v_lapsed::text,
    'workspace:b0000000-0000-4000-8000-000000000001:note:' || v_other::text,
    'room:abc'
  ];
  v_t text;
begin
  -- Service/postgres has no auth.uid(): helper returns false.
  if public.can_access_realtime_topic(v_topic) then
    raise exception 'SN failed: topic allowed without auth.uid';
  end if;
  foreach v_t in array v_bad loop
    if public.can_access_realtime_topic(v_t) then
      raise exception 'SN failed: bad/unrelated topic allowed: %', v_t;
    end if;
  end loop;
end;
$$;

-- Topic helper as authenticated: members allowed, outsiders/lapsed denied.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd4000000-0000-4000-8000-000000000004', true);
select set_config('request.jwt.claims',
  '{"sub":"d4000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
do $$
declare
  v_main uuid := (select id from sn_ids where key = 'main_note');
  v_lapsed uuid := (select id from sn_ids where key = 'lapsed_note');
  v_other uuid := (select id from sn_ids where key = 'other_note');
  v_topic text := 'workspace:b0000000-0000-4000-8000-000000000001:note:' || v_main::text;
  v_count int;
begin
  if not public.can_access_realtime_topic(v_topic) then
    raise exception 'SN failed: viewer denied realtime topic';
  end if;
  if public.can_access_realtime_topic(
       'workspace:b0000000-0000-4000-8000-000000000002:note:' || v_other::text) then
    raise exception 'SN failed: viewer allowed other workspace topic';
  end if;
  if public.can_access_realtime_topic(
       'workspace:b0000000-0000-4000-8000-000000000003:note:' || v_lapsed::text) then
    raise exception 'SN failed: viewer allowed lapsed workspace topic';
  end if;

  -- realtime.messages policies when the local realtime schema exists.
  if to_regclass('realtime.messages') is not null then
    -- Authorized broadcast insert succeeds and is readable.
    insert into realtime.messages (topic, extension, payload, private)
    values (v_topic, 'broadcast', '{"type":"update"}'::jsonb, true);
    select count(*) into v_count from realtime.messages where topic = v_topic;
    if v_count < 1 then
      raise exception 'SN failed: authorized realtime insert not readable';
    end if;

    -- Unauthorized topic insert is rejected by the policy.
    begin
      insert into realtime.messages (topic, extension, payload, private)
      values ('workspace:b0000000-0000-4000-8000-000000000002:note:' || v_other::text,
              'broadcast', '{"type":"update"}'::jsonb, true);
      raise exception 'SN failed: unauthorized realtime insert allowed';
    exception when insufficient_privilege then null;
    end;

    -- Non-broadcast/presence extensions are rejected even on allowed topics.
    begin
      insert into realtime.messages (topic, extension, payload, private)
      values (v_topic, 'postgres_changes', '{}'::jsonb, true);
      raise exception 'SN failed: postgres_changes realtime insert allowed';
    exception when insufficient_privilege then null;
    end;

    -- Presence is allowed on authorized topics.
    insert into realtime.messages (topic, extension, payload, private)
    values (v_topic, 'presence', '{"type":"presence"}'::jsonb, true);
  end if;
end;
$$;
reset role;

do $$
declare
  v_lapsed uuid := (select id from sn_ids where key = 'lapsed_note');
  v_other uuid := (select id from sn_ids where key = 'other_note');
  v_count int;
begin
  if to_regclass('realtime.messages') is not null then
    -- As postgres (BYPASSRLS) insert unauthorized rows for the deny checks
    -- done by authenticated sessions below.
    insert into realtime.messages (topic, extension, payload, private)
    values ('workspace:b0000000-0000-4000-8000-000000000003:note:' || v_lapsed::text,
            'broadcast', '{"type":"lapsed"}'::jsonb, true);
    insert into realtime.messages (topic, extension, payload, private)
    values ('workspace:b0000000-0000-4000-8000-000000000002:note:' || v_other::text,
            'broadcast', '{"type":"other"}'::jsonb, true);
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'd4000000-0000-4000-8000-000000000004', true);
select set_config('request.jwt.claims',
  '{"sub":"d4000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
do $$
declare
  v_lapsed uuid := (select id from sn_ids where key = 'lapsed_note');
  v_other uuid := (select id from sn_ids where key = 'other_note');
  v_count int;
begin
  if to_regclass('realtime.messages') is not null then
    select count(*) into v_count from realtime.messages
     where topic = 'workspace:b0000000-0000-4000-8000-000000000003:note:' || v_lapsed::text;
    if v_count <> 0 then
      raise exception 'SN failed: realtime select leaked lapsed topic';
    end if;
    select count(*) into v_count from realtime.messages
     where topic = 'workspace:b0000000-0000-4000-8000-000000000002:note:' || v_other::text;
    if v_count <> 0 then
      raise exception 'SN failed: realtime select leaked other workspace topic';
    end if;
  end if;
end;
$$;

-- Outsider authenticated cannot read authorized main topic rows.
select set_config('request.jwt.claim.sub', 'e5000000-0000-4000-8000-000000000005', true);
select set_config('request.jwt.claims',
  '{"sub":"e5000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
do $$
declare
  v_main uuid := (select id from sn_ids where key = 'main_note');
  v_count int;
begin
  if to_regclass('realtime.messages') is not null then
    select count(*) into v_count from realtime.messages
     where topic = 'workspace:b0000000-0000-4000-8000-000000000001:note:' || v_main::text;
    if v_count <> 0 then
      raise exception 'SN failed: outsider realtime select leaked main topic';
    end if;
  end if;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- Workspace delete cascade + account deletion author nulling
-- ---------------------------------------------------------------------------

do $$
declare
  v_ws uuid := 'b0000000-0000-4000-8000-000000000005';
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_note uuid;
  v_comment uuid;
  v_res jsonb;
  v_count int;
begin
  v_res := public.create_shared_note(
    v_ws, v_alice, 'Cascade Note', '\\x01'::bytea, 'cascade');
  v_note := (v_res->>'id')::uuid;
  perform public.append_shared_note_update(v_note, v_alice, 'c1', '\\x02'::bytea);
  v_res := public.create_shared_note_comment(v_note, v_alice, 'Cascade comment', 'block-1', 'q');
  v_comment := (v_res->>'id')::uuid;

  perform public.delete_shared_workspace(v_ws, v_alice);
  select count(*) into v_count from public.shared_notes where workspace_id = v_ws;
  if v_count <> 0 then
    raise exception 'SN failed: workspace delete left % notes', v_count;
  end if;
  select count(*) into v_count from public.shared_note_updates where note_id = v_note;
  if v_count <> 0 then
    raise exception 'SN failed: workspace delete left % updates', v_count;
  end if;
  select count(*) into v_count from public.shared_note_comments where note_id = v_note;
  if v_count <> 0 then
    raise exception 'SN failed: workspace delete left % comments', v_count;
  end if;

  -- Account deletion: profile and memberships cascade; authored notes and
  -- comments survive with author ids nulled (shown as 'Member').
  insert into auth.users (id, email, raw_user_meta_data)
  values ('77777777-7777-4777-8777-777777777777', 'leaver@example.com', '{}');
  insert into public.workspace_members (workspace_id, user_id, role)
  values ('b0000000-0000-4000-8000-000000000001', '77777777-7777-4777-8777-777777777777', 'editor');
  v_res := public.create_shared_note(
    'b0000000-0000-4000-8000-000000000001',
    '77777777-7777-4777-8777-777777777777',
    'Leaver Note', '\\x01'::bytea, 'leaver');
  v_note := (v_res->>'id')::uuid;
  v_res := public.create_shared_note_comment(
    v_note, '77777777-7777-4777-8777-777777777777', 'Leaver comment');
  v_comment := (v_res->>'id')::uuid;

  delete from auth.users where id = '77777777-7777-4777-8777-777777777777';
  select count(*) into v_count from public.profiles
   where user_id = '77777777-7777-4777-8777-777777777777';
  if v_count <> 0 then
    raise exception 'SN failed: deleted user profile remained';
  end if;
  select count(*) into v_count from public.shared_notes
   where id = v_note and created_by is null and updated_by is null;
  if v_count <> 1 then
    raise exception 'SN failed: deleted user note author refs not nulled';
  end if;
  select count(*) into v_count from public.shared_note_comments
   where id = v_comment and author_id is null;
  if v_count <> 1 then
    raise exception 'SN failed: deleted user comment author ref not nulled';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Self-host parity again: lapsed-host workspace becomes reachable without
-- entitlements, including append/comment/compaction.
-- ---------------------------------------------------------------------------

update public.billing_settings set hosted_mode = false where id = true;
do $$
declare
  v_lapsed uuid := (select id from sn_ids where key = 'lapsed_note');
  v_erin uuid := 'e5000000-0000-4000-8000-000000000005';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_res jsonb;
  v_state jsonb;
begin
  if not public.workspace_host_active('b0000000-0000-4000-8000-000000000003') then
    raise exception 'SN failed: self-host lapsed workspace inactive';
  end if;
  v_state := public.get_shared_note_state(v_lapsed, v_bob);
  if v_state->>'id' <> v_lapsed::text then
    raise exception 'SN failed: self-host lapsed state failed';
  end if;
  v_res := public.append_shared_note_update(v_lapsed, v_bob, 'self-1', '\\x04'::bytea);
  if (v_res->>'seq')::bigint <> 2 then
    raise exception 'SN failed: self-host append returned %', v_res;
  end if;
  v_res := public.create_shared_note_comment(v_lapsed, v_erin, 'Self-host comment', 'b1', 'q');
  if v_res->>'author_name' <> 'Erin Outside' then
    raise exception 'SN failed: self-host comment returned %', v_res;
  end if;
  v_res := public.compact_shared_note(
    v_lapsed, v_bob, 'Lapsed Note', 'self-host markdown', '\\x0405'::bytea, 2);
  if not (v_res->>'ok')::boolean or v_res->>'markdown' <> 'self-host markdown' then
    raise exception 'SN failed: self-host compact returned %', v_res;
  end if;
end;
$$;

rollback;
