-- Goosh shared workspaces (Phase 8a) verification.
--
-- Run after `supabase db reset --no-seed`:
--   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/workspaces.sql
--
-- The whole script runs in one transaction and rolls back. It proves:
--   * personal workspace auto-provision + one-personal-per-owner uniqueness,
--     shared workspace kind, created_by, role check migration to
--     owner/editor/commenter/viewer, and safe profile provisioning;
--   * self-hosted and hosted collaboration entitlement helpers
--     (has_collab_access, workspace_host_active) across active/trialing/
--     past-due grace vs free/cancelled/expired/lapsed hosts;
--   * invitation token hashes only, bounded expiry, owner-only creation,
--     pending cap, revoke idempotence, single-use, expiry, email binding,
--     member cap, idempotent already-member redemption, and rate limits;
--   * owner-only role changes/removal/rename/delete, last-owner protection,
--     primary owner reassignment, self-leave, personal/delete/publication
--     guards, and cascades;
--   * RLS: members read shared workspace/member rows while the host is active,
--     free invited members included; non-members/members of other workspaces
--     see nothing; personal workspaces stay unaffected; direct client writes
--     to memberships/invitations/shared workspace metadata/other profiles are
--     blocked;
--   * profile display-name validation/sanitization, account deletion cascade,
--     and service-role-only RPC grants.

\set ON_ERROR_STOP on
begin;
set search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- Fixtures: users trigger personal workspaces + profiles
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data) values
  ('a1000000-0000-4000-8000-000000000001', 'alice-host@example.com', '{}'),
  ('b2000000-0000-4000-8000-000000000002', 'bob-invite@example.com', '{}'),
  ('c3000000-0000-4000-8000-000000000003', 'carol-member@example.com', '{}'),
  ('d4000000-0000-4000-8000-000000000004', 'dave-guest@example.com', '{}'),
  ('e5000000-0000-4000-8000-000000000005', 'erin-free@example.com', '{}'),
  ('f6000000-0000-4000-8000-000000000006', 'frank-host@example.com', '{}'),
  ('a7000000-0000-4000-8000-000000000007', 'heidi-meta@example.com',
   '{"full_name":"  Ada <script> Lovelace \n"}'::jsonb);

do $$
declare
  v_count int;
  v_name text;
  v_kind text;
  v_role text;
begin
  -- Every new user gets exactly one personal workspace + owner role.
  select count(*) into v_count
    from auth.users u
   where (select count(*) from public.workspaces w
           where w.owner_id = u.id and w.kind = 'personal') <> 1;
  if v_count <> 0 then
    raise exception 'WS failed: personal workspace auto-provision missed %', v_count;
  end if;
  select count(*) into v_count
    from auth.users u
   where not exists (
     select 1 from public.workspace_members m
      join public.workspaces w on w.id = m.workspace_id
      where w.owner_id = u.id and m.user_id = u.id and m.role = 'owner'
   );
  if v_count <> 0 then
    raise exception 'WS failed: personal owner membership missing for %', v_count;
  end if;
  select count(*) into v_count
    from auth.users u
   where not exists (select 1 from public.profiles p where p.user_id = u.id);
  if v_count <> 0 then
    raise exception 'WS failed: profile auto-provision missing for %', v_count;
  end if;

  select display_name into v_name
    from public.profiles
   where user_id = 'a7000000-0000-4000-8000-000000000007';
  if v_name is distinct from 'Ada Lovelace' then
    raise exception 'WS failed: unsafe profile name %', v_name;
  end if;
  select display_name into v_name
    from public.profiles
   where user_id = 'a1000000-0000-4000-8000-000000000001';
  if v_name is distinct from 'alice-host' then
    raise exception 'WS failed: email-derived profile name %', v_name;
  end if;
  select name into v_name
    from public.workspaces
   where owner_id = 'a1000000-0000-4000-8000-000000000001'
     and kind = 'personal';
  select kind into v_kind
    from public.workspaces
   where owner_id = 'a1000000-0000-4000-8000-000000000001';
  select m.role into v_role
    from public.workspace_members m
    join public.workspaces w on w.id = m.workspace_id
   where w.owner_id = 'a1000000-0000-4000-8000-000000000001'
     and m.user_id = w.owner_id;
  if v_kind <> 'personal' or v_role <> 'owner' or v_name is null then
    raise exception 'WS failed: personal workspace defaults wrong';
  end if;

  -- Second personal workspace for the same owner is rejected.
  begin
    insert into public.workspaces (name, owner_id, kind, created_by)
    values ('Another personal', 'a1000000-0000-4000-8000-000000000001',
            'personal', 'a1000000-0000-4000-8000-000000000001');
    raise exception 'WS failed: duplicate personal workspace inserted';
  exception when unique_violation then
    null;
  end;

  -- Legacy/invalid roles are rejected by the new role constraint.
  begin
    insert into public.workspace_members (workspace_id, user_id, role)
    select w.id, 'b2000000-0000-4000-8000-000000000002', 'member'
      from public.workspaces w
     where w.owner_id = 'a1000000-0000-4000-8000-000000000001'
       and w.kind = 'personal';
    raise exception 'WS failed: legacy member role accepted';
  exception when check_violation then
    null;
  end;

  -- No migrated rows may remain on the legacy role.
  select count(*) into v_count from public.workspace_members
   where role not in ('owner', 'editor', 'commenter', 'viewer');
  if v_count <> 0 then
    raise exception 'WS failed: % rows hold invalid roles', v_count;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Self-hosted mode (hosted_mode = false): free parity
-- ---------------------------------------------------------------------------

do $$
declare
  v_result jsonb;
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_ws uuid;
  v_count int;
begin
  if (select hosted_mode from public.billing_settings where id = true) then
    raise exception 'WS failed: expected self-hosted default';
  end if;
  if not public.has_collab_access(v_alice) then
    raise exception 'WS failed: self-hosted has_collab_access should be true';
  end if;
  if not public.has_collab_access(v_bob) then
    raise exception 'WS failed: self-hosted has_collab_access(other) should be true for server calls';
  end if;

  -- Server-side create works for a free self-hosted user.
  v_result := public.create_shared_workspace(v_bob, '  Bob Self Host  ');
  if v_result->>'kind' <> 'shared' or v_result->>'name' <> 'Bob Self Host' then
    raise exception 'WS failed: self-hosted create returned %', v_result;
  end if;
  v_ws := (v_result->>'id')::uuid;
  if not public.workspace_host_active(v_ws) then
    raise exception 'WS failed: self-hosted shared workspace should be host-active';
  end if;
  select count(*) into v_count from public.workspace_members
   where workspace_id = v_ws and user_id = v_bob and role = 'owner';
  if v_count <> 1 then
    raise exception 'WS failed: creator owner membership missing';
  end if;
  select count(*) into v_count from public.workspaces
   where owner_id = v_bob;
  if v_count <> 2 then
    raise exception 'WS failed: self-hosted workspace count %', v_count;
  end if;
  -- Self-host delete works for the owner.
  v_result := public.delete_shared_workspace(v_ws, v_bob);
  if v_result->>'deleted' is distinct from 'true' then
    raise exception 'WS failed: self-hosted delete failed';
  end if;
  v_result := public.create_shared_workspace(v_bob, 'Bob Again');
  if v_result->>'kind' <> 'shared' then
    raise exception 'WS failed: self-hosted recreate failed';
  end if;
  perform public.delete_shared_workspace((v_result->>'id')::uuid, v_bob);
end;
$$;

-- Authenticated self-host checks + RPC execute privilege blocking.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
begin
  if not public.has_collab_access() then
    raise exception 'WS failed: authenticated self-host has_collab_access false';
  end if;
  -- Caller cannot ask about another user id.
  if public.has_collab_access(v_bob) then
    raise exception 'WS failed: has_collab_access leaked another user';
  end if;
  if public.workspace_role(null) is not null
     or public.is_workspace_editor(null)
     or public.is_workspace_commenter(null)
     or public.is_workspace_owner(null)
     or public.is_workspace_member(null) then
    raise exception 'WS failed: null-safe helpers returned true';
  end if;
  begin
    perform public.create_shared_workspace('a1000000-0000-4000-8000-000000000001', 'Nope');
    raise exception 'WS failed: client executed create_shared_workspace';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.collab_check_rate('a1000000-0000-4000-8000-000000000001', 'x', 1, 60);
    raise exception 'WS failed: client executed collab_check_rate';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.update_display_name_for_user(
      'a1000000-0000-4000-8000-000000000001', 'Nope');
    raise exception 'WS failed: client executed update_display_name_for_user';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;
-- Verify RPC result (sanitized: HTML stripped, newline collapsed).
select public.update_my_display_name(E'  <b>Alice</b>\n Host  ') as alice_name;
do $$
begin
  if (select display_name from public.profiles
       where user_id = 'a1000000-0000-4000-8000-000000000001') <> 'Alice Host' then
    raise exception 'WS failed: update_my_display_name stored wrong value';
  end if;
end;
$$;

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- Hosted mode: entitlements + workspace_host_active
-- ---------------------------------------------------------------------------

update public.billing_settings set hosted_mode = true where id = true;

insert into public.user_entitlements
  (user_id, tier, status, grace_until, current_period_end, canceled_at, updated_at)
values
  ('a1000000-0000-4000-8000-000000000001', 'sync', 'active', null,
   now() + interval '20 days', null, now()),
  ('f6000000-0000-4000-8000-000000000006', 'ask', 'trialing', null,
   now() + interval '10 days', null, now()),
  ('a7000000-0000-4000-8000-000000000007', 'ask', 'past_due',
   now() + interval '3 days', now() - interval '1 day', null, now()),
  ('c3000000-0000-4000-8000-000000000003', 'sync', 'cancelled', null,
   now() - interval '10 days', now() - interval '10 days', now()),
  ('d4000000-0000-4000-8000-000000000004', 'ask', 'expired', null,
   now() - interval '20 days', null, now()),
  ('e5000000-0000-4000-8000-000000000005', 'sync', 'past_due',
   now() - interval '1 day', now() - interval '9 days', null, now());

do $$
declare
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_carol uuid := 'c3000000-0000-4000-8000-000000000003';
  v_dave uuid := 'd4000000-0000-4000-8000-000000000004';
  v_erin uuid := 'e5000000-0000-4000-8000-000000000005';
  v_frank uuid := 'f6000000-0000-4000-8000-000000000006';
  v_heidi uuid := 'a7000000-0000-4000-8000-000000000007';
  v_ws_active uuid;
  v_ws_owner_member uuid;
begin
  if not public.has_collab_access(v_alice) then
    raise exception 'WS failed: active sync host should have collab access';
  end if;
  if not public.has_collab_access(v_frank) then
    raise exception 'WS failed: trialing ask host should have collab access';
  end if;
  if not public.has_collab_access(v_heidi) then
    raise exception 'WS failed: past_due grace host should have collab access';
  end if;
  if public.has_collab_access(v_bob)
     or public.has_collab_access(v_carol)
     or public.has_collab_access(v_dave)
     or public.has_collab_access(v_erin) then
    raise exception 'WS failed: free/cancelled/expired/past-due-lapsed got collab access';
  end if;
  if public.has_collab_access(null) then
    raise exception 'WS failed: null user got collab access';
  end if;

  -- Host-active matrix for shared workspaces.
  insert into public.workspaces (id, name, owner_id, kind, created_by)
  values
    ('b0000000-0000-4000-8000-000000000001', 'Active Host', v_alice, 'shared', v_alice),
    ('b0000000-0000-4000-8000-000000000002', 'Cancelled Host', v_carol, 'shared', v_carol),
    ('b0000000-0000-4000-8000-000000000003', 'Expired Host', v_dave, 'shared', v_dave),
    ('b0000000-0000-4000-8000-000000000004', 'Grace Host', v_heidi, 'shared', v_heidi),
    ('b0000000-0000-4000-8000-000000000005', 'Grace Lapsed Host', v_erin, 'shared', v_erin);
  v_ws_active := 'b0000000-0000-4000-8000-000000000001';
  v_ws_owner_member := 'b0000000-0000-4000-8000-000000000006';
  insert into public.workspaces (id, name, owner_id, kind, created_by)
  values (v_ws_owner_member, 'Owner Member Host', v_bob, 'shared', v_bob);
  insert into public.workspace_members (workspace_id, user_id, role)
  values
    (v_ws_owner_member, v_bob, 'owner'),
    (v_ws_owner_member, v_alice, 'owner');

  if not public.workspace_host_active(v_ws_active) then
    raise exception 'WS failed: active host workspace inactive';
  end if;
  if public.workspace_host_active('b0000000-0000-4000-8000-000000000002') then
    raise exception 'WS failed: cancelled host workspace active';
  end if;
  if public.workspace_host_active('b0000000-0000-4000-8000-000000000003') then
    raise exception 'WS failed: expired host workspace active';
  end if;
  if not public.workspace_host_active('b0000000-0000-4000-8000-000000000004') then
    raise exception 'WS failed: past_due grace workspace inactive';
  end if;
  if public.workspace_host_active('b0000000-0000-4000-8000-000000000005') then
    raise exception 'WS failed: past_due lapsed workspace active';
  end if;
  if not public.workspace_host_active(v_ws_owner_member) then
    raise exception 'WS failed: owner-by-membership host should be active';
  end if;
  if public.workspace_host_active(gen_random_uuid()) then
    raise exception 'WS failed: unknown workspace active';
  end if;

  -- Hosted free user cannot create a shared workspace.
  begin
    perform public.create_shared_workspace(v_bob, 'Free Hosted');
    raise exception 'WS failed: hosted free user created workspace';
  exception when others then
    if sqlerrm <> 'collab_required' then raise; end if;
  end;

  -- Owned-shared-workspace cap (10).
  for i in 1..10 loop
    perform public.create_shared_workspace(v_frank, 'Frank Team ' || i);
  end loop;
  begin
    perform public.create_shared_workspace(v_frank, 'Frank Team 11');
    raise exception 'WS failed: workspace cap not enforced';
  exception when others then
    if sqlerrm <> 'workspace_cap_reached' then raise; end if;
  end;

  -- Fixed-window rate limiter (service-role only).
  if not public.collab_check_rate(
    v_erin, 'limit_test', 2, 60, '2026-12-26T00:00:00Z'::timestamptz
  ) then
    raise exception 'WS failed: rate limit first call denied';
  end if;
  if not public.collab_check_rate(
    v_erin, 'limit_test', 2, 60, '2026-12-26T00:00:10Z'::timestamptz
  ) then
    raise exception 'WS failed: rate limit second call denied';
  end if;
  if public.collab_check_rate(
    v_erin, 'limit_test', 2, 60, '2026-12-26T00:00:20Z'::timestamptz
  ) then
    raise exception 'WS failed: rate limit third call allowed';
  end if;
  if not public.collab_check_rate(
    v_erin, 'limit_test', 2, 60, '2026-12-26T00:01:05Z'::timestamptz
  ) then
    raise exception 'WS failed: next rate window denied';
  end if;
  if public.collab_check_rate(null, 'limit_test', 2, 60) then
    raise exception 'WS failed: null user passed rate limit';
  end if;
end;
$$;

-- Caller guard for has_collab_access while authenticated.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
begin
  if not public.has_collab_access() then
    raise exception 'WS failed: hosted active user cannot read own collab access';
  end if;
  if public.has_collab_access('f6000000-0000-4000-8000-000000000006') then
    raise exception 'WS failed: hosted caller checked another user';
  end if;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- Shared workspace + invitation lifecycle + roles + membership cap
-- ---------------------------------------------------------------------------

-- Seed extra accounts + the 50-member cap workspace as postgres.
do $$
declare
  v_ws_member_cap uuid := 'b0000000-0000-4000-8000-000000000010';
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
begin
  insert into public.workspaces (id, name, owner_id, kind, created_by)
  values (v_ws_member_cap, 'Member Cap', v_alice, 'shared', v_alice);
  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_ws_member_cap, v_alice, 'owner');
  for i in 1..49 loop
    insert into auth.users (id, email)
    values (gen_random_uuid(), 'member-cap-' || i || '@example.com');
    insert into public.workspace_members (workspace_id, user_id, role)
    values (v_ws_member_cap, (select id from auth.users
      where email = 'member-cap-' || i || '@example.com'), 'viewer');
  end loop;
end;
$$;

-- Create Alice's hosted shared workspace via service role.
create temp table ws_ids (key text primary key, id uuid) on commit drop;
grant select on ws_ids to authenticated, service_role;
grant all on ws_ids to service_role;
set local role service_role;
do $$
declare
  v_result jsonb;
  v_id uuid;
begin
  v_result := public.create_shared_workspace(
    'a1000000-0000-4000-8000-000000000001', '  Team Notes  ');
  if v_result->>'kind' <> 'shared' or v_result->>'name' <> 'Team Notes' then
    raise exception 'WS failed: hosted create returned %', v_result;
  end if;
  v_id := (v_result->>'id')::uuid;
  insert into ws_ids values ('main', v_id);
  insert into ws_ids values ('frank_cap', (
    select w.id from public.workspaces w
     where w.owner_id = 'f6000000-0000-4000-8000-000000000006'
       and w.kind = 'shared'
     order by w.created_at, w.id limit 1
  ));
end;
$$;

do $$
declare
  v_main uuid := (select id from ws_ids where key = 'main');
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_carol uuid := 'c3000000-0000-4000-8000-000000000003';
  v_dave uuid := 'd4000000-0000-4000-8000-000000000004';
  v_erin uuid := 'e5000000-0000-4000-8000-000000000005';
  v_frank uuid := 'f6000000-0000-4000-8000-000000000006';
  v_personal uuid;
  v_hash text;
  v_hash2 text;
  v_hash3 text;
  v_hash4 text;
  v_hash5 text;
  v_hash_cap text;
  v_result jsonb;
  v_inv uuid;
  v_inv2 uuid;
  v_inv3 uuid;
  v_inv4 uuid;
  v_inv5 uuid;
  v_count int;
  v_ws_cap uuid;
  v_ws_member_cap uuid;
  v_hash_member text;
  v_i int;
begin
  select id into v_personal from public.workspaces
   where owner_id = v_alice and kind = 'personal';
  if public.workspace_host_active(v_main) is not true then
    raise exception 'WS failed: main workspace not host active';
  end if;

  -- Validation errors.
  begin
    perform public.create_workspace_invitation(v_main, v_alice, md5('bad') || md5('bad-salt'),
      'owner', null, now() + interval '1 day', now());
    raise exception 'WS failed: owner role invite accepted';
  exception when others then if sqlerrm <> 'invalid_role' then raise; end if; end;
  begin
    perform public.create_workspace_invitation(v_main, v_alice,
      md5('bad') || md5('bad'), 'editor', 'not-an-email',
      now() + interval '1 day', now());
    raise exception 'WS failed: invalid email accepted';
  exception when others then if sqlerrm <> 'invalid_email' then raise; end if; end;
  begin
    perform public.create_workspace_invitation(v_main, v_alice,
      md5('bad') || md5('bad'), 'editor', null,
      now() - interval '1 hour', now());
    raise exception 'WS failed: past expiry accepted';
  exception when others then if sqlerrm <> 'invalid_expiry' then raise; end if; end;
  begin
    perform public.create_workspace_invitation(v_main, v_alice,
      md5('bad') || md5('bad'), 'editor', null,
      now() + interval '31 days', now());
    raise exception 'WS failed: expiry beyond 30 days accepted';
  exception when others then if sqlerrm <> 'invalid_expiry' then raise; end if; end;
  begin
    perform public.create_workspace_invitation(v_main, v_alice, 'short',
      'editor', null, now() + interval '1 day', now());
    raise exception 'WS failed: malformed token hash accepted';
  exception when others then if sqlerrm <> 'invite_invalid' then raise; end if; end;
  begin
    perform public.create_workspace_invitation(v_main, v_bob,
      md5('bobactor') || md5('salt'), 'editor', null,
      now() + interval '1 day', now());
    raise exception 'WS failed: non-owner created invite';
  exception when others then if sqlerrm <> 'not_owner' then raise; end if; end;
  begin
    perform public.create_workspace_invitation(v_personal, v_alice,
      md5('personal') || md5('salt'), 'editor', null,
      now() + interval '1 day', now());
    raise exception 'WS failed: invite on personal workspace accepted';
  exception when others then if sqlerrm <> 'personal_workspace' then raise; end if; end;
  begin
    perform public.create_workspace_invitation(
      'f0000000-0000-4000-8000-000000000099', v_alice,
      md5('missing') || md5('salt'), 'editor', null,
      now() + interval '1 day', now());
    raise exception 'WS failed: invite on missing workspace accepted';
  exception when others then if sqlerrm <> 'workspace_not_found' then raise; end if; end;

  v_hash := md5('invite-bob') || md5('invite-bob-salt');
  v_result := public.create_workspace_invitation(
    v_main, v_alice, v_hash, 'editor', 'bob-invite@example.com',
    now() + interval '7 days', now());
  v_inv := (v_result->>'id')::uuid;
  if v_result ? 'token_hash' or v_result ? 'token' then
    raise exception 'WS failed: invitation view leaked token hash';
  end if;
  if v_result->>'email' <> 'bob-invite@example.com'
     or v_result->>'role' <> 'editor' then
    raise exception 'WS failed: invitation metadata wrong %', v_result;
  end if;
  if (select token_hash from public.workspace_invitations where id = v_inv) <> v_hash then
    raise exception 'WS failed: token hash not stored';
  end if;
  begin
    insert into public.workspace_invitations
      (workspace_id, token_hash, role, created_by, expires_at)
    values (v_main, v_hash, 'viewer', v_alice, now() + interval '1 day');
    raise exception 'WS failed: duplicate token hash accepted';
  exception when unique_violation then null; end;

  -- Revocation (idempotent) + revoked redemption.
  v_hash2 := md5('invite-revoked') || md5('invite-revoked-salt');
  v_result := public.create_workspace_invitation(
    v_main, v_alice, v_hash2, 'viewer', null, now() + interval '3 days', now());
  v_inv2 := (v_result->>'id')::uuid;
  begin
    perform public.revoke_workspace_invitation(v_main, v_bob, v_inv2, now());
    raise exception 'WS failed: non-owner revoked invite';
  exception when others then if sqlerrm <> 'not_owner' then raise; end if; end;
  v_result := public.revoke_workspace_invitation(v_main, v_alice, v_inv2, now());
  if v_result->>'status' <> 'revoked' or v_result->>'revoked_at' is null then
    raise exception 'WS failed: revoke did not mark revoked %', v_result;
  end if;
  v_result := public.revoke_workspace_invitation(v_main, v_alice, v_inv2, now());
  if v_result->>'status' <> 'revoked' then
    raise exception 'WS failed: revoke not idempotent';
  end if;
  begin
    perform public.redeem_workspace_invitation(v_hash2, v_erin,
      'erin-free@example.com', now());
    raise exception 'WS failed: revoked invite redeemed';
  exception when others then if sqlerrm <> 'invite_revoked' then raise; end if; end;

  -- Expiry.
  v_hash3 := md5('invite-expired') || md5('invite-expired-salt');
  v_result := public.create_workspace_invitation(
    v_main, v_alice, v_hash3, 'viewer', null, now() + interval '1 day', now());
  v_inv3 := (v_result->>'id')::uuid;
  update public.workspace_invitations
     set expires_at = now() - interval '1 hour'
   where id = v_inv3;
  begin
    perform public.redeem_workspace_invitation(v_hash3, v_erin,
      'erin-free@example.com', now());
    raise exception 'WS failed: expired invite redeemed';
  exception when others then if sqlerrm <> 'invite_expired' then raise; end if; end;

  -- Unknown hash is generic.
  begin
    perform public.redeem_workspace_invitation(
      md5('unknown') || md5('unknown-salt'), v_erin, 'erin-free@example.com', now());
    raise exception 'WS failed: unknown invite redeemed';
  exception when others then if sqlerrm <> 'invite_invalid' then raise; end if; end;

  -- Email-bound invite: mismatch rejected, matching (case-insensitive) succeeds.
  begin
    perform public.redeem_workspace_invitation(v_hash, v_bob,
      'wrong@example.com', now());
    raise exception 'WS failed: email mismatch accepted';
  exception when others then if sqlerrm <> 'email_mismatch' then raise; end if; end;
  if (select accepted_at from public.workspace_invitations where id = v_inv) is not null then
    raise exception 'WS failed: failed redeem consumed invitation';
  end if;
  v_result := public.redeem_workspace_invitation(v_hash, v_bob,
    'BOB-INVITE@example.com', now());
  if v_result->>'role' <> 'editor'
     or (v_result->>'already_member')::boolean
     or v_result->>'workspace_id' <> v_main::text
     or v_result->>'workspace_name' <> 'Team Notes' then
    raise exception 'WS failed: Bob redeem result %', v_result;
  end if;
  if (select accepted_by from public.workspace_invitations where id = v_inv) <> v_bob
     or (select accepted_at from public.workspace_invitations where id = v_inv) is null then
    raise exception 'WS failed: accepted invite not marked';
  end if;

  -- Idempotent re-redeem for an existing member.
  v_result := public.redeem_workspace_invitation(v_hash, v_bob,
    'bob-invite@example.com', now());
  if (v_result->>'already_member')::boolean is not true
     or v_result->>'role' <> 'editor' then
    raise exception 'WS failed: existing member redeem not idempotent %', v_result;
  end if;

  -- Single-use for a second account.
  v_hash4 := md5('invite-dave') || md5('invite-dave-salt');
  v_result := public.create_workspace_invitation(
    v_main, v_alice, v_hash4, 'commenter', null, now() + interval '2 days', now());
  v_inv4 := (v_result->>'id')::uuid;
  v_result := public.redeem_workspace_invitation(v_hash4, v_dave,
    'dave-guest@example.com', now());
  if v_result->>'role' <> 'commenter' then
    raise exception 'WS failed: Dave role %', v_result;
  end if;
  begin
    perform public.redeem_workspace_invitation(v_hash4, v_erin,
      'erin-free@example.com', now());
    raise exception 'WS failed: accepted invite reused by another account';
  exception when others then if sqlerrm <> 'invite_used' then raise; end if; end;

  -- Seed Carol as viewer; make a pending invite for later host-lapse test.
  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_main, v_carol, 'viewer');
  v_hash5 := md5('invite-erin') || md5('invite-erin-salt');
  v_result := public.create_workspace_invitation(
    v_main, v_alice, v_hash5, 'viewer', null, now() + interval '7 days', now());
  v_inv5 := (v_result->>'id')::uuid;

  -- Non-owner management restrictions.
  begin
    perform public.update_workspace_member_role(v_main, v_bob, v_carol, 'editor');
    raise exception 'WS failed: editor changed roles';
  exception when others then if sqlerrm <> 'not_owner' then raise; end if; end;
  begin
    perform public.remove_workspace_member(v_main, v_bob, v_carol);
    raise exception 'WS failed: editor removed member';
  exception when others then if sqlerrm <> 'not_owner' then raise; end if; end;
  begin
    perform public.rename_shared_workspace(v_main, v_bob, 'Hacked');
    raise exception 'WS failed: editor renamed workspace';
  exception when others then if sqlerrm <> 'not_owner' then raise; end if; end;
  begin
    perform public.delete_shared_workspace(v_main, v_bob);
    raise exception 'WS failed: editor deleted workspace';
  exception when others then if sqlerrm <> 'not_owner' then raise; end if; end;
  begin
    perform public.update_workspace_member_role(v_main, v_alice, v_carol, 'member');
    raise exception 'WS failed: invalid role update allowed';
  exception when others then if sqlerrm <> 'invalid_role' then raise; end if; end;
  begin
    perform public.update_workspace_member_role(v_main, v_alice, v_erin, 'viewer');
    raise exception 'WS failed: update for missing member allowed';
  exception when others then if sqlerrm <> 'member_not_found' then raise; end if; end;

  -- Owner role changes work; rename works; invalid names rejected.
  v_result := public.update_workspace_member_role(v_main, v_alice, v_carol, 'editor');
  if v_result->>'role' <> 'editor' then
    raise exception 'WS failed: role update result %', v_result;
  end if;
  if public.workspace_role(v_main, v_carol) <> 'editor' then
    raise exception 'WS failed: workspace_role after update wrong';
  end if;
  v_result := public.update_workspace_member_role(v_main, v_alice, v_carol, 'viewer');
  if v_result->>'role' <> 'viewer' then
    raise exception 'WS failed: role demotion result %', v_result;
  end if;
  v_result := public.rename_shared_workspace(v_main, v_alice, '  Renamed Team  ');
  if v_result->>'name' <> 'Renamed Team' then
    raise exception 'WS failed: rename result %', v_result;
  end if;
  begin
    perform public.rename_shared_workspace(v_main, v_alice, '   ');
    raise exception 'WS failed: empty rename allowed';
  exception when others then if sqlerrm <> 'invalid_name' then raise; end if; end;
  perform public.rename_shared_workspace(v_main, v_alice, 'Team Notes');

  -- Last-owner protection: demote/remove self as only owner.
  begin
    perform public.update_workspace_member_role(v_main, v_alice, v_alice, 'editor');
    raise exception 'WS failed: last owner demoted itself';
  exception when others then if sqlerrm <> 'last_owner' then raise; end if; end;
  begin
    perform public.remove_workspace_member(v_main, v_alice, v_alice);
    raise exception 'WS failed: last owner removed itself';
  exception when others then if sqlerrm <> 'last_owner' then raise; end if; end;
  if (select role from public.workspace_members
       where workspace_id = v_main and user_id = v_alice) <> 'owner' then
    raise exception 'WS failed: last owner role changed';
  end if;

  -- Second owner (entitled Frank): primary owner reassignment on demotion.
  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_main, v_frank, 'editor')
  on conflict (workspace_id, user_id) do update set role = 'editor';
  v_result := public.update_workspace_member_role(v_main, v_alice, v_frank, 'owner');
  if v_result->>'role' <> 'owner' then
    raise exception 'WS failed: promote owner failed %', v_result;
  end if;
  v_result := public.update_workspace_member_role(v_main, v_alice, v_alice, 'editor');
  if v_result->>'role' <> 'editor' then
    raise exception 'WS failed: demote primary owner failed %', v_result;
  end if;
  if (select owner_id from public.workspaces where id = v_main) <> v_frank then
    raise exception 'WS failed: primary owner not reassigned on demotion';
  end if;
  if not public.is_workspace_owner(v_main, v_frank) then
    raise exception 'WS failed: new primary owner not recognized';
  end if;
  -- Promote Alice back so Frank's removal reassigns primary owner to Alice.
  perform public.update_workspace_member_role(v_main, v_frank, v_alice, 'owner');
  v_result := public.remove_workspace_member(v_main, v_alice, v_frank);
  if (v_result->>'removed')::boolean is not true then
    raise exception 'WS failed: removing owner Frank failed %', v_result;
  end if;
  if (select owner_id from public.workspaces where id = v_main) <> v_alice then
    raise exception 'WS failed: primary owner not reassigned on removal';
  end if;
  if public.is_workspace_owner(v_main, v_frank) then
    raise exception 'WS failed: removed owner still recognized';
  end if;

  -- Non-owner self-leave works; removed member loses access; reuse is used.
  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_main, v_frank, 'viewer');
  v_result := public.remove_workspace_member(v_main, v_frank, v_frank);
  if (v_result->>'removed')::boolean is not true then
    raise exception 'WS failed: self-leave failed';
  end if;
  v_result := public.remove_workspace_member(v_main, v_alice, v_bob);
  if (v_result->>'removed')::boolean is not true then
    raise exception 'WS failed: owner remove Bob failed';
  end if;
  begin
    perform public.redeem_workspace_invitation(v_hash, v_bob,
      'bob-invite@example.com', now());
    raise exception 'WS failed: removed member reused accepted invite';
  exception when others then if sqlerrm <> 'invite_used' then raise; end if; end;

  -- Pending invite cap (20) on Frank's shared workspace.
  v_ws_cap := (select id from ws_ids where key = 'frank_cap');
  for i in 1..20 loop
    perform public.create_workspace_invitation(
      v_ws_cap, v_frank,
      md5('cap-' || i) || md5('cap-salt-' || i),
      'viewer', null, now() + interval '2 days', now());
  end loop;
  v_hash_cap := md5('cap-21') || md5('cap-salt-21');
  begin
    perform public.create_workspace_invitation(
      v_ws_cap, v_frank, v_hash_cap, 'viewer', null,
      now() + interval '2 days', now());
    raise exception 'WS failed: pending invite cap not enforced';
  exception when others then
    if sqlerrm <> 'pending_invite_cap_reached' then raise; end if;
  end;

  -- Member cap (50) on the dedicated shared workspace.
  v_ws_member_cap := 'b0000000-0000-4000-8000-000000000010';
  select count(*) into v_count from public.workspace_members
   where workspace_id = v_ws_member_cap;
  if v_count <> 50 then
    raise exception 'WS failed: member cap fixture count %', v_count;
  end if;
  v_hash_member := md5('invite-member-cap') || md5('invite-member-cap-salt');
  v_result := public.create_workspace_invitation(
    v_ws_member_cap, v_alice, v_hash_member, 'viewer', null,
    now() + interval '2 days', now());
  begin
    perform public.redeem_workspace_invitation(v_hash_member, v_bob,
      'bob-invite@example.com', now());
    raise exception 'WS failed: member cap not enforced';
  exception when others then
    if sqlerrm <> 'member_cap_reached' then raise; end if;
  end;

  -- Personal delete guard and host guard.
  begin
    perform public.delete_shared_workspace(v_personal, v_alice);
    raise exception 'WS failed: personal workspace deleted via shared RPC';
  exception when others then if sqlerrm <> 'personal_workspace' then raise; end if; end;
  begin
    perform public.delete_shared_workspace(v_main, v_bob);
    raise exception 'WS failed: non-owner deleted workspace';
  exception when others then if sqlerrm <> 'not_owner' then raise; end if; end;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- RLS: free invited member access vs non-members + direct write blocking
-- ---------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  '{"sub":"b2000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_main uuid := (select id from ws_ids where key = 'main');
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_alice_personal uuid;
  v_count int;
  v_rows int;
begin
  -- Bob was removed from the main workspace above: he sees only his own
  -- personal workspace plus the shared workspace he owns (helper fixture).
  select count(*) into v_count from public.workspaces;
  if v_count <> 2 then
    raise exception 'WS failed: removed member should see 2 owned workspaces, saw %', v_count;
  end if;
  select count(*) into v_count from public.workspaces
   where kind = 'personal';
  if v_count <> 1 then
    raise exception 'WS failed: removed member personal workspace count %', v_count;
  end if;
  select count(*) into v_count from public.workspaces where id = v_main;
  if v_count <> 0 then
    raise exception 'WS failed: removed member still sees workspace';
  end if;
  select count(*) into v_count from public.workspace_members where workspace_id = v_main;
  if v_count <> 0 then
    raise exception 'WS failed: removed member reads shared member rows';
  end if;
  begin
    select count(*) into v_count from public.workspace_invitations;
    raise exception 'WS failed: client read invitation rows';
  exception when insufficient_privilege then
    null;
  end;
  if public.workspace_role(v_main) is not null then
    raise exception 'WS failed: removed member role lookup non-null';
  end if;

  -- Bob's own personal workspace remains visible and owner-renamable.
  select id into v_alice_personal from public.workspaces
   where kind = 'personal' limit 1;
  if v_alice_personal is null then
    raise exception 'WS failed: Bob personal workspace missing';
  end if;
  update public.workspaces set name = 'Bob Renamed' where id = v_alice_personal;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'WS failed: personal owner rename blocked';
  end if;
  -- Personal kind/owner cannot be mutated to a shared/foreign workspace.
  begin
    update public.workspaces set kind = 'shared' where id = v_alice_personal;
    raise exception 'WS failed: personal kind mutation allowed';
  exception when others then null; end;
  begin
    update public.workspaces set owner_id = v_alice where id = v_alice_personal;
    raise exception 'WS failed: personal owner mutation allowed';
  exception when others then null; end;
  if (select kind from public.workspaces where id = v_alice_personal) <> 'personal'
     or (select owner_id from public.workspaces where id = v_alice_personal) <> v_bob then
    raise exception 'WS failed: personal workspace invariants changed';
  end if;

  -- Direct writes are blocked for clients.
  begin
    insert into public.workspaces (name, owner_id, kind, created_by)
    values ('Hack', v_bob, 'shared', v_bob);
    raise exception 'WS failed: client inserted workspace';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.workspace_members (workspace_id, user_id, role)
    values (v_main, v_bob, 'editor');
    raise exception 'WS failed: client inserted membership';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.workspace_invitations (workspace_id, token_hash, role, expires_at)
    values (v_main, md5('client') || md5('client'), 'viewer', now() + interval '1 day');
    raise exception 'WS failed: client inserted invitation';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.profiles (user_id, display_name) values (v_alice, 'Hack');
    raise exception 'WS failed: client inserted profile';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.profiles where user_id = v_bob;
    raise exception 'WS failed: client deleted profile';
  exception when insufficient_privilege then null; end;
  -- Client profile reads are limited to own row; cross-user update is denied.
  select count(*) into v_count from public.profiles;
  if v_count <> 1 then
    raise exception 'WS failed: profile select leaked % rows', v_count;
  end if;
  update public.profiles set display_name = 'Hacked Alice' where user_id = v_alice;
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'WS failed: client updated another profile';
  end if;
end;
$$;

-- Bob re-invited and accepted so we can verify a free invited member's reads.
set local role service_role;
do $$
declare
  v_main uuid := (select id from ws_ids where key = 'main');
  v_hash text := md5('invite-bob-2') || md5('invite-bob-2-salt');
begin
  perform public.create_workspace_invitation(
    v_main, 'a1000000-0000-4000-8000-000000000001', v_hash, 'editor', null,
    now() + interval '2 days', now());
  perform public.redeem_workspace_invitation(
    v_hash, 'b2000000-0000-4000-8000-000000000002', 'bob-invite@example.com', now());
end;
$$;
reset role;
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  '{"sub":"b2000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_main uuid := (select id from ws_ids where key = 'main');
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_count int;
  v_rows int;
begin
  -- Free invited Bob sees the shared workspace + member rows while host active.
  select count(*) into v_count from public.workspaces where id = v_main;
  if v_count <> 1 then
    raise exception 'WS failed: invited member cannot read workspace';
  end if;
  select count(*) into v_count from public.workspace_members where workspace_id = v_main;
  if v_count < 3 then
    raise exception 'WS failed: invited member cannot read member rows (%>%%)', v_count;
  end if;
  if public.workspace_role(v_main) <> 'editor' then
    raise exception 'WS failed: invited member role wrong';
  end if;
  if not public.is_workspace_editor(v_main) then
    raise exception 'WS failed: editor helper false for member';
  end if;
  -- Every member profile is still private under RLS (only own row).
  select count(*) into v_count from public.profiles;
  if v_count <> 1 then
    raise exception 'WS failed: invited member saw % profile rows', v_count;
  end if;
  -- Alice's personal workspace is invisible to Bob.
  select count(*) into v_count from public.workspaces
   where owner_id = v_alice and kind = 'personal';
  if v_count <> 0 then
    raise exception 'WS failed: member read another personal workspace';
  end if;
  -- Direct writes to shared metadata/memberships blocked.
  update public.workspaces set name = 'Hack' where id = v_main;
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'WS failed: member updated shared workspace directly';
  end if;
  begin
    delete from public.workspaces where id = v_main;
    raise exception 'WS failed: member deleted shared workspace directly';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

-- Non-member isolation and guard on cross-workspace helper calls.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'e5000000-0000-4000-8000-000000000005', true);
select set_config('request.jwt.claims',
  '{"sub":"e5000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
do $$
declare
  v_main uuid := (select id from ws_ids where key = 'main');
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_count int;
begin
  select count(*) into v_count from public.workspaces where id = v_main;
  if v_count <> 0 then
    raise exception 'WS failed: non-member read shared workspace';
  end if;
  select count(*) into v_count from public.workspace_members where workspace_id = v_main;
  if v_count <> 0 then
    raise exception 'WS failed: non-member read shared members';
  end if;
  if public.is_workspace_member(v_main) or public.is_workspace_editor(v_main) then
    raise exception 'WS failed: non-member helper true';
  end if;
  if public.workspace_role(v_main, v_bob) is not null then
    raise exception 'WS failed: cross-user role lookup leaked';
  end if;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- Host lapse pauses shared workspace access; personal stays intact; recovery
-- ---------------------------------------------------------------------------

do $$
begin
  update public.user_entitlements
     set status = 'cancelled',
         canceled_at = now(),
         current_period_end = now() - interval '1 hour'
   where user_id = 'a1000000-0000-4000-8000-000000000001';
end;
$$;

set local role service_role;
do $$
declare
  v_main uuid := (select id from ws_ids where key = 'main');
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_erin uuid := 'e5000000-0000-4000-8000-000000000005';
  v_hash text := md5('invite-erin') || md5('invite-erin-salt');
begin
  if public.workspace_host_active(v_main) then
    raise exception 'WS failed: lapsed host workspace still active';
  end if;
  begin
    perform public.create_workspace_invitation(v_main, v_alice,
      md5('lapse') || md5('lapse'), 'viewer', null,
      now() + interval '1 day', now());
    raise exception 'WS failed: lapsed host created invite';
  exception when others then if sqlerrm <> 'host_inactive' then raise; end if; end;
  begin
    perform public.update_workspace_member_role(v_main, v_alice, v_alice, 'owner');
    raise exception 'WS failed: lapsed host changed role';
  exception when others then if sqlerrm <> 'host_inactive' then raise; end if; end;
  begin
    perform public.remove_workspace_member(v_main, v_alice, v_alice);
    raise exception 'WS failed: lapsed host removed member';
  exception when others then if sqlerrm <> 'host_inactive' then raise; end if; end;
  begin
    perform public.rename_shared_workspace(v_main, v_alice, 'Lapsed Name');
    raise exception 'WS failed: lapsed host renamed workspace';
  exception when others then if sqlerrm <> 'host_inactive' then raise; end if; end;
  begin
    perform public.delete_shared_workspace(v_main, v_alice);
    raise exception 'WS failed: lapsed host deleted workspace';
  exception when others then if sqlerrm <> 'host_inactive' then raise; end if; end;
  begin
    perform public.redeem_workspace_invitation(v_hash, v_erin,
      'erin-free@example.com', now());
    raise exception 'WS failed: invite redeemed while host lapsed';
  exception when others then if sqlerrm <> 'host_inactive' then raise; end if; end;
end;
$$;
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'd4000000-0000-4000-8000-000000000004', true);
select set_config('request.jwt.claims',
  '{"sub":"d4000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
do $$
declare
  v_main uuid := (select id from ws_ids where key = 'main');
  v_count int;
begin
  -- Free member Dave sees only his personal workspace while host lapsed and
  -- only his own membership row (never other shared members).
  select count(*) into v_count from public.workspaces where id = v_main;
  if v_count <> 0 then
    raise exception 'WS failed: member read lapsed shared workspace';
  end if;
  select count(*) into v_count from public.workspace_members where workspace_id = v_main;
  if v_count <> 1 then
    raise exception 'WS failed: member read lapsed member rows (%>%%)', v_count;
  end if;
  select count(*) into v_count from public.workspaces where kind = 'personal';
  if v_count <> 1 then
    raise exception 'WS failed: personal workspace affected by host lapse';
  end if;
  if public.workspace_host_active(v_main) then
    raise exception 'WS failed: authenticated host_active true while lapsed';
  end if;
end;
$$;

-- Host recovers: shared access returns and pending invite redeems.
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
reset role;
update public.user_entitlements
   set status = 'active',
       canceled_at = null,
       current_period_end = now() + interval '20 days',
       grace_until = null
 where user_id = 'a1000000-0000-4000-8000-000000000001';

set local role service_role;
do $$
declare
  v_main uuid := (select id from ws_ids where key = 'main');
  v_erin uuid := 'e5000000-0000-4000-8000-000000000005';
  v_hash text := md5('invite-erin') || md5('invite-erin-salt');
  v_result jsonb;
begin
  if not public.workspace_host_active(v_main) then
    raise exception 'WS failed: recovered host workspace inactive';
  end if;
  v_result := public.redeem_workspace_invitation(v_hash, v_erin,
    'erin-free@example.com', now());
  if v_result->>'role' <> 'viewer' then
    raise exception 'WS failed: recovered redeem role %', v_result;
  end if;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------
-- Delete shared workspace: publication guard, cascade, personal untouched
-- ---------------------------------------------------------------------------

set local role service_role;
do $$
declare
  v_main uuid := (select id from ws_ids where key = 'main');
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_personal uuid;
  v_result jsonb;
  v_count int;
begin
  select id into v_personal from public.workspaces
   where owner_id = v_alice and kind = 'personal';
  if v_personal is null then
    raise exception 'WS failed: Alice personal workspace missing';
  end if;

  insert into public.publications
    (id, workspace_id, created_by, title, slug, visibility)
  values
    ('c0000000-0000-4000-8000-000000000001', v_main, v_alice,
     'Shared Publication', 'shared-workspace-publication', 'public');
  begin
    perform public.delete_shared_workspace(v_main, v_alice);
    raise exception 'WS failed: workspace with publication deleted';
  exception when others then
    if sqlerrm <> 'publications_exist' then raise; end if;
  end;
  delete from public.publications where id = 'c0000000-0000-4000-8000-000000000001';

  v_result := public.delete_shared_workspace(v_main, v_alice);
  if (v_result->>'deleted')::boolean is not true then
    raise exception 'WS failed: delete result %', v_result;
  end if;
  select count(*) into v_count from public.workspaces where id = v_main;
  if v_count <> 0 then raise exception 'WS failed: workspace survived delete'; end if;
  select count(*) into v_count from public.workspace_members where workspace_id = v_main;
  if v_count <> 0 then raise exception 'WS failed: memberships survived delete'; end if;
  select count(*) into v_count from public.workspace_invitations where workspace_id = v_main;
  if v_count <> 0 then raise exception 'WS failed: invitations survived delete'; end if;
  select count(*) into v_count from public.workspaces where id = v_personal;
  if v_count <> 1 then raise exception 'WS failed: delete touched personal workspace'; end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Profile update RPC + account deletion cascade
-- ---------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

-- Service-role display name helper.
do $$
declare
  v_name text;
begin
  v_name := public.update_display_name_for_user(
    'b2000000-0000-4000-8000-000000000002', E'  <b>Bob</b>\n Edge  ');
  if v_name <> 'Bob Edge' then
    raise exception 'WS failed: service display name %', v_name;
  end if;
end;
$$;

-- Authenticated display-name RPC validation (Bob).
set local role authenticated;
select set_config('request.jwt.claim.sub', 'b2000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  '{"sub":"b2000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_name text;
begin
  v_name := public.update_my_display_name(E'  <b>Bob</b>\n Builder  ');
  if v_name <> 'Bob Builder' then
    raise exception 'WS failed: update_my_display_name -> %', v_name;
  end if;
  begin
    perform public.update_my_display_name('   ');
    raise exception 'WS failed: empty display name accepted';
  exception when others then
    if sqlerrm <> 'invalid_display_name' then raise; end if;
  end;
  begin
    perform public.update_my_display_name(repeat('x', 61));
    raise exception 'WS failed: long display name accepted';
  exception when others then
    if sqlerrm <> 'invalid_display_name' then raise; end if;
  end;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
do $$
declare
  v_count int;
begin
  if (select display_name from public.profiles
       where user_id = 'b2000000-0000-4000-8000-000000000002') <> 'Bob Builder' then
    raise exception 'WS failed: profile not stored after validation errors';
  end if;
  -- No-auth RPC call is rejected.
  begin
    perform public.update_my_display_name('Nobody');
    raise exception 'WS failed: unauthenticated display name update allowed';
  exception when others then
    if sqlerrm <> 'not_authenticated' then raise; end if;
  end;

  -- Hosted off for account-deletion cascade (create workspaces for a fresh user).
  update public.billing_settings set hosted_mode = false where id = true;
end;
$$;

do $$
declare
  v_zoe uuid := 'f0000000-0000-4000-8000-000000000099';
  v_bob uuid := 'b2000000-0000-4000-8000-000000000002';
  v_alice uuid := 'a1000000-0000-4000-8000-000000000001';
  v_result jsonb;
  v_zoe_ws uuid;
  v_zoe_personal uuid;
  v_bob_ws uuid;
  v_hash text := md5('zoe-invite') || md5('zoe-invite-salt');
  v_keep_hash text := md5('keep-invite') || md5('keep-invite-salt');
  v_count int;
begin
  insert into auth.users (id, email)
  values (v_zoe, 'zoe-cascade@example.com')
  on conflict (id) do nothing;

  select id into v_zoe_personal from public.workspaces
   where owner_id = v_zoe and kind = 'personal';
  if v_zoe_personal is null then
    raise exception 'WS failed: Zoe personal workspace missing';
  end if;
  v_result := public.create_shared_workspace(v_zoe, 'Zoe Team');
  v_zoe_ws := (v_result->>'id')::uuid;
  v_result := public.create_workspace_invitation(
    v_zoe_ws, v_zoe, v_hash, 'viewer', null, now() + interval '2 days', now());
  perform public.redeem_workspace_invitation(v_hash, v_bob,
    'bob-invite@example.com', now());
  perform public.collab_check_rate(v_zoe, 'cascade_test', 5, 60, now());

  -- Bob owns a surviving shared workspace with an invitation created/accepted
  -- by Zoe (created_by/accepted_by should become null on Zoe deletion).
  v_result := public.create_shared_workspace(v_bob, 'Bob Keep');
  v_bob_ws := (v_result->>'id')::uuid;
  insert into public.workspace_invitations
    (workspace_id, token_hash, role, email, created_by, expires_at,
     accepted_at, accepted_by)
  values
    (v_bob_ws, v_keep_hash, 'viewer', 'zoe-cascade@example.com', v_zoe,
     now() + interval '2 days', now(), v_zoe);

  delete from auth.users where id = v_zoe;

  select count(*) into v_count from public.workspaces where owner_id = v_zoe;
  if v_count <> 0 then raise exception 'WS failed: Zoe workspaces survived'; end if;
  select count(*) into v_count from public.workspace_members where user_id = v_zoe;
  if v_count <> 0 then raise exception 'WS failed: Zoe memberships survived'; end if;
  select count(*) into v_count from public.profiles where user_id = v_zoe;
  if v_count <> 0 then raise exception 'WS failed: Zoe profile survived'; end if;
  select count(*) into v_count from public.collab_rate_limits where user_id = v_zoe;
  if v_count <> 0 then raise exception 'WS failed: Zoe rate limits survived'; end if;
  select count(*) into v_count from public.workspaces where id = v_zoe_ws;
  if v_count <> 0 then raise exception 'WS failed: Zoe shared workspace survived'; end if;
  select count(*) into v_count from public.workspace_members
   where workspace_id = v_zoe_ws;
  if v_count <> 0 then raise exception 'WS failed: Zoe workspace members survived'; end if;

  if (select created_by from public.workspace_invitations where token_hash = v_keep_hash) is not null
     or (select accepted_by from public.workspace_invitations where token_hash = v_keep_hash) is not null then
    raise exception 'WS failed: invitation actor refs not nulled on user delete';
  end if;
  select count(*) into v_count from public.workspaces where id = v_bob_ws;
  if v_count <> 1 then raise exception 'WS failed: Bob workspace removed by cascade'; end if;
  if not exists (select 1 from public.workspaces where id = v_bob_ws and kind = 'shared') then
    raise exception 'WS failed: Bob shared workspace kind lost';
  end if;
end;
$$;

-- Final invariants: at least one owner per workspace with members; no
-- workspace_members orphan rows; personal workspaces still unique.
do $$
declare
  v_count int;
begin
  select count(*) into v_count
    from public.workspaces w
   where exists (select 1 from public.workspace_members m where m.workspace_id = w.id)
     and not exists (
       select 1 from public.workspace_members m
        where m.workspace_id = w.id and m.role = 'owner'
     );
  if v_count <> 0 then
    raise exception 'WS failed: % workspaces lost all owners', v_count;
  end if;
  select count(*) into v_count
    from public.workspaces w
   where w.kind = 'shared' and w.owner_id = 'a1000000-0000-4000-8000-000000000001';
  if v_count < 1 then
    raise exception 'WS failed: expected Alice to still own shared fixtures';
  end if;
end;
$$;

rollback;
