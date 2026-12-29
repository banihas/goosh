-- Goosh invite-only cloud sync verification.
--
-- Run after `supabase db reset --no-seed`:
--   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/sync_invites.sql
--
-- The whole script runs in one transaction and rolls back. It proves:
--   * the seeded nodeautomate@gmail.com admin is the only initially allowed
--     account, and an existing matching auth user is promoted to sync admin;
--   * uninvited authenticated users cannot read/write sync rows, covers, or
--     synced knowledge tables, and get_my_entitlement reports invite_required;
--   * invited users sync for free in self-hosted mode, read/write their own
--     rows, and are reported as active sync;
--   * invite list/add/revoke RPCs normalize and validate emails, require an
--     admin actor, and are service-role only; non-admin authenticated callers
--     cannot list/mutate invites or read the allowlist/admin tables directly;
--   * the seeded admin invite cannot be revoked/deleted (last-admin
--     protection) and adding an admin email as an invite is refused;
--   * admin status follows the account across an auth email change while an
--     invited account's active invite follows its email change too;
--   * hosted mode preserves active paid Sync/Ask access, invite gives free
--     access regardless of entitlement, and invited accounts are not purged
--     when a paid entitlement lapses.

\set ON_ERROR_STOP on
begin;
set search_path = public, extensions;
select set_config('storage.allow_delete_query', 'true', true);

-- ---------------------------------------------------------------------------
-- Fixtures: seeded admin + invited/uninvited/paid users
-- ---------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000001', 'nodeautomate@gmail.com'),
  ('b0000000-0000-4000-8000-000000000002', 'alice@example.com'),
  ('c0000000-0000-4000-8000-000000000003', 'bob@example.com'),
  ('d0000000-0000-4000-8000-000000000004', 'carol-paid@example.com'),
  ('e0000000-0000-4000-8000-000000000005', 'dave-free@example.com');

do $$
declare
  v_count int;
  v_admin_id uuid := 'a0000000-0000-4000-8000-000000000001';
begin
  -- Seed row + promoted admin user exist; nobody else is allowed initially.
  select count(*) into v_count from public.sync_invites
   where email = 'nodeautomate@gmail.com' and is_admin and revoked_at is null;
  if v_count <> 1 then
    raise exception 'SYNC failed: seeded admin invite missing';
  end if;
  select count(*) into v_count from public.sync_admins where user_id = v_admin_id;
  if v_count <> 1 then
    raise exception 'SYNC failed: existing seeded admin auth user was not promoted';
  end if;
  select count(*) into v_count from public.sync_invites
   where not is_admin and revoked_at is null;
  if v_count <> 0 then
    raise exception 'SYNC failed: non-admin invites were seeded initially';
  end if;
  select count(*) into v_count from public.sync_admins;
  if v_count <> 1 then
    raise exception 'SYNC failed: expected only the seed admin, saw %', v_count;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Uninvited users are denied server-side in self-hosted mode
-- ---------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', 'c0000000-0000-4000-8000-000000000003', true);
select set_config('request.jwt.claims',
  '{"sub":"c0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);

do $$
declare
  v_entitlement jsonb;
begin
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'sync_enabled')::boolean is not false
     or (v_entitlement->>'invite_required')::boolean is not true
     or (v_entitlement->>'is_admin')::boolean is not false
     or v_entitlement->>'sync_access' <> 'invite_required' then
    raise exception 'SYNC failed: uninvited summary wrong: %', v_entitlement;
  end if;
  if public.has_sync_access() then
    raise exception 'SYNC failed: uninvited user has sync access';
  end if;

  -- Direct sync table writes are refused by RLS.
  begin
    insert into public.books (user_id, book_hash, title, author)
    values ('c0000000-0000-4000-8000-000000000003', 'bob-book', 'Bob Book', 'Bob');
    raise exception 'SYNC failed: uninvited user inserted a book';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.reading_progress
      (user_id, book_hash, chapter_id, paragraph_id)
    values ('c0000000-0000-4000-8000-000000000003', 'bob-book', 'c1', 'p1');
    raise exception 'SYNC failed: uninvited user inserted reading progress';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.highlights
      (user_id, id, book_hash, chapter_id, paragraph_id, start_offset, end_offset)
    values ('c0000000-0000-4000-8000-000000000003', 'bob-h', 'bob-book', 'c1', 'p1', 0, 2);
    raise exception 'SYNC failed: uninvited user inserted a highlight';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.user_settings (user_id)
    values ('c0000000-0000-4000-8000-000000000003');
    raise exception 'SYNC failed: uninvited user inserted settings';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects (bucket_id, name, owner)
    values ('book-covers',
            'c0000000-0000-4000-8000-000000000003/bob-book.jpg',
            'c0000000-0000-4000-8000-000000000003');
    raise exception 'SYNC failed: uninvited user uploaded a cover';
  exception when insufficient_privilege then null; end;

  -- Allowlist/admin tables and RPCs are not client-accessible.
  begin
    perform 1 from public.sync_invites;
    raise exception 'SYNC failed: authenticated user read sync_invites';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.sync_admins;
    raise exception 'SYNC failed: authenticated user read sync_admins';
  exception when insufficient_privilege then null; end;
  begin
    perform public.sync_admin_list('c0000000-0000-4000-8000-000000000003');
    raise exception 'SYNC failed: authenticated user executed sync_admin_list';
  exception when insufficient_privilege then null; end;
  begin
    perform public.sync_admin_add_invite(
      'c0000000-0000-4000-8000-000000000003', 'evil@example.com');
    raise exception 'SYNC failed: authenticated user executed sync_admin_add_invite';
  exception when insufficient_privilege then null; end;
  begin
    perform public.sync_admin_revoke_invite(
      'c0000000-0000-4000-8000-000000000003', 'alice@example.com');
    raise exception 'SYNC failed: authenticated user executed sync_admin_revoke_invite';
  exception when insufficient_privilege then null; end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin invite management RPCs (service role only)
-- ---------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claim.sub', '', true);

set local role service_role;
do $$
declare
  v_result jsonb;
  v_count int;
  v_admin_id uuid := 'a0000000-0000-4000-8000-000000000001';
  v_bob_id uuid := 'c0000000-0000-4000-8000-000000000003';
begin
  -- Non-admin actor cannot list/add/revoke even through the service-role RPC.
  begin
    perform public.sync_admin_list(v_bob_id);
    raise exception 'SYNC failed: non-admin listed invites';
  exception when others then
    if sqlerrm <> 'admin_required' then raise; end if;
  end;
  begin
    perform public.sync_admin_add_invite(v_bob_id, 'new@example.com');
    raise exception 'SYNC failed: non-admin added an invite';
  exception when others then
    if sqlerrm <> 'admin_required' then raise; end if;
  end;
  begin
    perform public.sync_admin_revoke_invite(v_bob_id, 'alice@example.com');
    raise exception 'SYNC failed: non-admin revoked an invite';
  exception when others then
    if sqlerrm <> 'admin_required' then raise; end if;
  end;

  -- Validation + normalization.
  begin
    perform public.sync_admin_add_invite(v_admin_id, 'not-an-email');
    raise exception 'SYNC failed: invalid email accepted';
  exception when others then
    if sqlerrm <> 'invalid_email' then raise; end if;
  end;
  v_result := public.sync_admin_add_invite(
    v_admin_id, '  Alice@Example.COM ');
  if v_result->>'email' <> 'alice@example.com' then
    raise exception 'SYNC failed: invite email not normalized: %', v_result;
  end if;
  v_result := public.sync_admin_add_invite(v_admin_id, 'alice@example.com');
  select count(*) into v_count from public.sync_invites
   where email = 'alice@example.com' and revoked_at is null;
  if v_count <> 1 then
    raise exception 'SYNC failed: duplicate add broke invite row';
  end if;

  -- Admin email cannot be added as a regular invite or revoked.
  begin
    perform public.sync_admin_add_invite(v_admin_id, 'nodeautomate@gmail.com');
    raise exception 'SYNC failed: admin email accepted as invite';
  exception when others then
    if sqlerrm <> 'admin_protected' then raise; end if;
  end;
  begin
    perform public.sync_admin_revoke_invite(v_admin_id, 'nodeautomate@gmail.com');
    raise exception 'SYNC failed: seed admin invite revoked';
  exception when others then
    if sqlerrm <> 'admin_protected' then raise; end if;
  end;
  begin
    delete from public.sync_invites where email = 'nodeautomate@gmail.com';
    raise exception 'SYNC failed: seed admin invite deleted';
  exception when others then
    if sqlerrm <> 'last_sync_admin' then raise; end if;
  end;

  -- List includes admin + active invite.
  v_result := public.sync_admin_list(v_admin_id);
  if not ((v_result->'admins') ? 'nodeautomate@gmail.com') then
    raise exception 'SYNC failed: admin missing from list: %', v_result;
  end if;
  select count(*) into v_count from jsonb_array_elements(v_result->'invites') i
   where i->>'email' = 'alice@example.com';
  if v_count <> 1 then
    raise exception 'SYNC failed: invited email missing from list: %', v_result;
  end if;

  v_result := public.sync_admin_revoke_invite(v_admin_id, 'alice@example.com');
  if v_result->>'email' <> 'alice@example.com' then
    raise exception 'SYNC failed: revoke returned wrong row: %', v_result;
  end if;
  select count(*) into v_count from public.sync_invites
   where email = 'alice@example.com' and revoked_at is null;
  if v_count <> 0 then
    raise exception 'SYNC failed: revoked invite still active';
  end if;
  begin
    perform public.sync_admin_revoke_invite(v_admin_id, 'alice@example.com');
    raise exception 'SYNC failed: revoking missing invite succeeded';
  exception when others then
    if sqlerrm <> 'invite_not_found' then raise; end if;
  end;

  -- Re-add Alice for the RLS checks below.
  perform public.sync_admin_add_invite(v_admin_id, 'alice@example.com');
end;
$$;

-- ---------------------------------------------------------------------------
-- Seeded admin + invited user can read/write own sync data
-- ---------------------------------------------------------------------------

reset role;
set local role authenticated;

do $$
declare
  v_count int;
  v_entitlement jsonb;
  v_ws uuid;
  v_admin_id uuid := 'a0000000-0000-4000-8000-000000000001';
  v_alice_id uuid := 'b0000000-0000-4000-8000-000000000002';
  v_bob_id uuid := 'c0000000-0000-4000-8000-000000000003';
begin
  -- Seeded admin is allowed and admin.
  perform set_config('request.jwt.claim.sub', v_admin_id::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'sync_enabled')::boolean is not true
     or (v_entitlement->>'is_admin')::boolean is not true
     or v_entitlement->>'sync_access' <> 'active' then
    raise exception 'SYNC failed: admin summary wrong: %', v_entitlement;
  end if;
  if not public.has_sync_access() or not public.is_sync_admin() then
    raise exception 'SYNC failed: seeded admin lacks sync/admin access';
  end if;
  insert into public.books (user_id, book_hash, title, author)
  values (v_admin_id, 'admin-book', 'Admin Book', 'Captain');
  insert into public.reading_progress
    (user_id, book_hash, chapter_id, paragraph_id, percent)
  values (v_admin_id, 'admin-book', 'c1', 'p1', 0.5);
  insert into public.highlights
    (user_id, id, book_hash, chapter_id, paragraph_id, start_offset, end_offset)
  values (v_admin_id, 'admin-h', 'admin-book', 'c1', 'p1', 0, 2);
  insert into public.user_settings (user_id, reader_json)
  values (v_admin_id, '{"theme":"rose-pine"}');
  insert into storage.objects (bucket_id, name, owner)
  values ('book-covers', v_admin_id::text || '/admin-book.jpg', v_admin_id);
  select count(*) into v_count from public.books where book_hash = 'admin-book';
  if v_count <> 1 then raise exception 'SYNC failed: admin could not read own book'; end if;
  select count(*) into v_count from storage.objects
   where bucket_id = 'book-covers' and name = v_admin_id::text || '/admin-book.jpg';
  if v_count <> 1 then raise exception 'SYNC failed: admin could not read own cover'; end if;

  -- Invited free user (self-hosted) gets active sync and can write own rows.
  perform set_config('request.jwt.claim.sub', v_alice_id::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_alice_id, 'role', 'authenticated')::text, true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'sync_enabled')::boolean is not true
     or (v_entitlement->>'invite_required')::boolean is not false
     or (v_entitlement->>'is_admin')::boolean is not false
     or v_entitlement->>'sync_access' <> 'active' then
    raise exception 'SYNC failed: invited summary wrong: %', v_entitlement;
  end if;
  if not public.has_sync_access() then
    raise exception 'SYNC failed: invited user lacks sync access';
  end if;
  insert into public.books (user_id, book_hash, title, author)
  values (v_alice_id, 'alice-book', 'Alice Book', 'Alice');
  insert into public.synced_documents
    (workspace_id, document_hash, user_id, format, title)
  select w.id, 'alice-doc', v_alice_id, 'markdown', 'Alice Note'
    from public.workspaces w
   where w.owner_id = v_alice_id and w.kind = 'personal'
   limit 1
  returning workspace_id into v_ws;
  if v_ws is null then raise exception 'SYNC failed: invited user personal workspace missing'; end if;
  select count(*) into v_count from public.books where book_hash = 'alice-book';
  if v_count <> 1 then raise exception 'SYNC failed: invited user could not read own book'; end if;
  select count(*) into v_count from public.synced_documents where document_hash = 'alice-doc';
  if v_count <> 1 then raise exception 'SYNC failed: invited user could not read own synced note'; end if;

  -- Bob remains denied while Alice is invited.
  perform set_config('request.jwt.claim.sub', v_bob_id::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_bob_id, 'role', 'authenticated')::text, true);
  if public.has_sync_access() then
    raise exception 'SYNC failed: uninvited Bob gained sync access';
  end if;
  select count(*) into v_count from public.books where user_id = v_alice_id;
  if v_count <> 0 then
    raise exception 'SYNC failed: uninvited Bob read Alice''s book';
  end if;
end;
$$;

-- Revoke Alice's invite and prove access disappears immediately.
reset role;
set local role service_role;
select public.sync_admin_revoke_invite(
  'a0000000-0000-4000-8000-000000000001'::uuid, 'alice@example.com');

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'b0000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  '{"sub":"b0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_count int;
  v_entitlement jsonb;
begin
  v_entitlement := public.get_my_entitlement();
  if public.has_sync_access()
     or (v_entitlement->>'sync_enabled')::boolean is not false
     or (v_entitlement->>'invite_required')::boolean is not true then
    raise exception 'SYNC failed: revoked invite still grants access: %', v_entitlement;
  end if;
  select count(*) into v_count from public.books where book_hash = 'alice-book';
  if v_count <> 0 then
    raise exception 'SYNC failed: revoked user still read her book';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin and invite follow auth email changes
-- ---------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role service_role;
select public.sync_admin_add_invite(
  'a0000000-0000-4000-8000-000000000001'::uuid, 'alice@example.com');

reset role;
-- Admin changes email: admin status follows user_id and the seed invite row
-- moves to the new email (old email is no longer an admin invite).
update auth.users
   set email = 'captain-new@example.com'
 where id = 'a0000000-0000-4000-8000-000000000001';
update auth.users
   set email = 'alice-new@example.com'
 where id = 'b0000000-0000-4000-8000-000000000002';

do $$
declare
  v_count int;
begin
  select count(*) into v_count from public.sync_admins
   where user_id = 'a0000000-0000-4000-8000-000000000001'
     and email = 'captain-new@example.com';
  if v_count <> 1 then
    raise exception 'SYNC failed: admin status did not follow email change';
  end if;
  select count(*) into v_count from public.sync_invites
   where email = 'captain-new@example.com' and is_admin and revoked_at is null;
  if v_count <> 1 then
    raise exception 'SYNC failed: admin invite row did not move to new email';
  end if;
  select count(*) into v_count from public.sync_invites
   where email = 'nodeautomate@gmail.com';
  if v_count <> 0 then
    raise exception 'SYNC failed: old admin invite email remained';
  end if;
  select count(*) into v_count from public.sync_invites
   where email = 'alice-new@example.com' and not is_admin and revoked_at is null;
  if v_count <> 1 then
    raise exception 'SYNC failed: invited user invite did not follow email change';
  end if;
  select count(*) into v_count from public.sync_invites
   where email = 'alice@example.com' and revoked_at is null;
  if v_count <> 0 then
    raise exception 'SYNC failed: old invited email remained active';
  end if;
end;
$$;

-- Admin still allowed under the new email; invited user still allowed.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
begin
  if not public.has_sync_access() or not public.is_sync_admin() then
    raise exception 'SYNC failed: admin lost access after email change';
  end if;
end;
$$;
select set_config('request.jwt.claim.sub', 'b0000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  '{"sub":"b0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
begin
  if not public.has_sync_access() then
    raise exception 'SYNC failed: invited user lost access after email change';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Hosted mode: paid behavior preserved; invites free; invited not purged
-- ---------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
update public.billing_settings set hosted_mode = true where id = true;

-- Carol is an uninvited paid active Sync subscriber; Dave is uninvited free.
-- Bob gets an invite; Alice's existing invite remains with a cancelled plan.
insert into public.user_entitlements
  (user_id, tier, status, current_period_end, updated_at)
values
  ('d0000000-0000-4000-8000-000000000004', 'sync', 'active', now() + interval '20 days', now()),
  ('b0000000-0000-4000-8000-000000000002', 'sync', 'cancelled', null, now() - interval '40 days');
insert into public.sync_invites (email) values ('bob@example.com')
on conflict (email) do update set revoked_at = null;

set local role authenticated;
do $$
declare
  v_count int;
  v_entitlement jsonb;
  v_alice_id uuid := 'b0000000-0000-4000-8000-000000000002';
  v_bob_id uuid := 'c0000000-0000-4000-8000-000000000003';
  v_carol_id uuid := 'd0000000-0000-4000-8000-000000000004';
  v_dave_id uuid := 'e0000000-0000-4000-8000-000000000005';
begin
  -- Uninvited paid user preserves hosted paid behavior.
  perform set_config('request.jwt.claim.sub', v_carol_id::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_carol_id, 'role', 'authenticated')::text, true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'hosted')::boolean is not true
     or (v_entitlement->>'sync_enabled')::boolean is not true
     or (v_entitlement->>'invite_required')::boolean is not false
     or (v_entitlement->>'is_admin')::boolean is not false then
    raise exception 'SYNC failed: hosted paid summary wrong: %', v_entitlement;
  end if;
  if not public.has_sync_access() then
    raise exception 'SYNC failed: hosted paid user lost sync access';
  end if;
  insert into public.books (user_id, book_hash, title, author)
  values (v_carol_id, 'carol-book', 'Carol Book', 'Carol');

  -- Uninvited free user is denied and sees invite_required.
  perform set_config('request.jwt.claim.sub', v_dave_id::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_dave_id, 'role', 'authenticated')::text, true);
  v_entitlement := public.get_my_entitlement();
  if public.has_sync_access()
     or (v_entitlement->>'sync_enabled')::boolean is not false
     or (v_entitlement->>'invite_required')::boolean is not true then
    raise exception 'SYNC failed: hosted free summary wrong: %', v_entitlement;
  end if;

  -- Invited free user syncs free in hosted mode.
  perform set_config('request.jwt.claim.sub', v_bob_id::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_bob_id, 'role', 'authenticated')::text, true);
  if not public.has_sync_access() then
    raise exception 'SYNC failed: invited free user denied in hosted mode';
  end if;
  insert into public.books (user_id, book_hash, title, author)
  values (v_bob_id, 'bob-book', 'Bob Book', 'Bob');

  -- Invited user whose paid entitlement is cancelled still syncs free.
  perform set_config('request.jwt.claim.sub', v_alice_id::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_alice_id, 'role', 'authenticated')::text, true);
  if not public.has_sync_access() then
    raise exception 'SYNC failed: invite did not keep cancelled account syncing';
  end if;
  select count(*) into v_count from public.books where user_id = v_alice_id;
  if v_count <> 1 then
    raise exception 'SYNC failed: invited user lost data in hosted mode';
  end if;
end;
$$;

-- Purge: lapsed uninvited accounts are purged, invited accounts are retained.
reset role;
set local role service_role;
do $$
declare
  v_purged int;
  v_count int;
  v_alice_id uuid := 'b0000000-0000-4000-8000-000000000002';
  v_bob_id uuid := 'c0000000-0000-4000-8000-000000000003';
  v_carol_id uuid := 'd0000000-0000-4000-8000-000000000004';
begin
  update public.user_entitlements
     set status = 'cancelled', canceled_at = now() - interval '40 days',
         updated_at = now() - interval '40 days'
   where user_id = v_carol_id;
  v_purged := public.purge_expired_sync_data();
  if v_purged <> 1 then
    raise exception 'SYNC failed: expected 1 uninvited lapsed purge, saw %', v_purged;
  end if;
  select count(*) into v_count from public.books where user_id = v_carol_id;
  if v_count <> 0 then raise exception 'SYNC failed: purge kept lapsed uninvited book'; end if;
  select count(*) into v_count from public.books where user_id = v_alice_id;
  if v_count <> 1 then
    raise exception 'SYNC failed: purge removed invited (cancelled-paid) user data';
  end if;
  select count(*) into v_count from public.books where user_id = v_bob_id;
  if v_count <> 1 then
    raise exception 'SYNC failed: purge removed invited free user data';
  end if;
end;
$$;

rollback;
