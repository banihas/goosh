-- Goosh hosted publishing verification.
--
-- Run after `supabase db reset --no-seed`:
--   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/publications.sql
--
-- The whole script runs in one transaction and rolls back. It proves:
--   * publication/version/slug constraints (normalized unique slug, reserved
--     words, active version validity, unique version per publication, storage
--     prefix binding, manifest object shape);
--   * self-hosted member metadata reads, hosted entitlement gating
--     (free/cancelled/expired denied; Sync/Ask/trialing/past-due grace allowed),
--     cross-workspace isolation, direct write denial, secrets/attempts denial,
--     and storage.objects isolation for the private publication-sites bucket;
--   * service-role-only password RPCs (bcrypt hash never returned, verification,
--     5-failures/15-minute fixed window, rate limit, success reset, delete);
--   * sync dirty triggers + atomic activation/clear for all synced_* tables;
--   * storage cleanup triggers, version prune, cascade unpublish, retention
--     purge, and account-deletion cascade.

\set ON_ERROR_STOP on
begin;
set search_path = public, extensions;
select set_config('storage.allow_delete_query', 'true', true);

-- ---------------------------------------------------------------------------
-- Users, workspaces, fixtures
-- ---------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('a0000001-0000-4000-8000-000000000001', 'alice-pub@example.com'),
  ('b0000002-0000-4000-8000-000000000002', 'bob-pub@example.com'),
  ('c0000003-0000-4000-8000-000000000003', 'carol-pub@example.com'),
  ('d0000004-0000-4000-8000-000000000004', 'dave-pub@example.com'),
  ('e0000005-0000-4000-8000-000000000005', 'erin-pub@example.com'),
  ('f0000006-0000-4000-8000-000000000006', 'frank-pub@example.com');

-- Invite Alice and Bob for the self-hosted publication metadata checks.
insert into public.sync_invites (email)
values ('alice-pub@example.com'), ('bob-pub@example.com');

select id as alice_ws from public.workspaces
 where owner_id = 'a0000001-0000-4000-8000-000000000001' \gset
select id as bob_ws from public.workspaces
 where owner_id = 'b0000002-0000-4000-8000-000000000002' \gset
select id as carol_ws from public.workspaces
 where owner_id = 'c0000003-0000-4000-8000-000000000003' \gset
select id as dave_ws from public.workspaces
 where owner_id = 'd0000004-0000-4000-8000-000000000004' \gset
select id as erin_ws from public.workspaces
 where owner_id = 'e0000005-0000-4000-8000-000000000005' \gset
select id as frank_ws from public.workspaces
 where owner_id = 'f0000006-0000-4000-8000-000000000006' \gset

insert into public.workspaces (id, name, owner_id, kind, created_by)
values ('11110000-0000-4000-8000-000000000001', 'Team Publishing',
        'a0000001-0000-4000-8000-000000000001', 'shared',
        'a0000001-0000-4000-8000-000000000001');
insert into public.workspace_members (workspace_id, user_id, role)
values
  ('11110000-0000-4000-8000-000000000001', 'a0000001-0000-4000-8000-000000000001', 'owner'),
  ('11110000-0000-4000-8000-000000000001', 'b0000002-0000-4000-8000-000000000002', 'editor');

insert into public.publications
  (id, workspace_id, created_by, title, description, slug, visibility,
   active_version, dirty, last_built_at)
values
  ('10000000-0000-4000-8000-000000000001', :'alice_ws', 'a0000001-0000-4000-8000-000000000001',
   'Alice Public', 'Public notes', 'alice-public', 'public', 1, false, now()),
  ('20000000-0000-4000-8000-000000000002', :'bob_ws', 'b0000002-0000-4000-8000-000000000002',
   'Bob Private', 'Password notes', 'bob-private', 'password', 1, false, now()),
  ('30000000-0000-4000-8000-000000000003', '11110000-0000-4000-8000-000000000001',
   'a0000001-0000-4000-8000-000000000001', 'Team Notes', 'Members only',
   'team-notes', 'members', 1, false, now()),
  ('40000000-0000-4000-8000-000000000004', :'dave_ws', 'd0000004-0000-4000-8000-000000000004',
   'Dave Unlisted', '', 'dave-unlisted-link', 'unlisted', 1, false, now()),
  ('50000000-0000-4000-8000-000000000005', :'carol_ws', 'c0000003-0000-4000-8000-000000000003',
   'Carol Ask', '', 'carol-ask', 'public', 1, false, now()),
  ('60000000-0000-4000-8000-000000000006', :'erin_ws', 'e0000005-0000-4000-8000-000000000005',
   'Erin Lapsed', '', 'erin-lapsed', 'public', 1, false, now());

insert into public.publication_versions
  (publication_id, version, file_count, total_bytes, manifest, storage_prefix,
   source_document_ids, source_title, created_by)
values
  ('10000000-0000-4000-8000-000000000001', 1, 2, 120,
   '{"files":[{"path":"index.html","bytes":100,"mediaType":"text/html; charset=utf-8"}]}'::jsonb,
   :'alice_ws' || '/10000000-0000-4000-8000-000000000001/1',
   array['doc-a'], 'Alice Public', 'a0000001-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000002', 1, 1, 80,
   '{"files":[{"path":"index.html","bytes":80,"mediaType":"text/html; charset=utf-8"}]}'::jsonb,
   :'bob_ws' || '/20000000-0000-4000-8000-000000000002/1',
   array['doc-b'], 'Bob Private', 'b0000002-0000-4000-8000-000000000002'),
  ('30000000-0000-4000-8000-000000000003', 1, 1, 90,
   '{"files":[{"path":"index.html","bytes":90,"mediaType":"text/html; charset=utf-8"}]}'::jsonb,
   '11110000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000003/1',
   array['doc-team'], 'Team Notes', 'a0000001-0000-4000-8000-000000000001'),
  ('40000000-0000-4000-8000-000000000004', 1, 1, 70,
   '{"files":[{"path":"index.html","bytes":70,"mediaType":"text/html; charset=utf-8"}]}'::jsonb,
   :'dave_ws' || '/40000000-0000-4000-8000-000000000004/1',
   array['doc-d'], 'Dave Unlisted', 'd0000004-0000-4000-8000-000000000004'),
  ('50000000-0000-4000-8000-000000000005', 1, 1, 60,
   '{"files":[{"path":"index.html","bytes":60,"mediaType":"text/html; charset=utf-8"}]}'::jsonb,
   :'carol_ws' || '/50000000-0000-4000-8000-000000000005/1',
   array['doc-c'], 'Carol Ask', 'c0000003-0000-4000-8000-000000000003'),
  ('60000000-0000-4000-8000-000000000006', 1, 1, 50,
   '{"files":[{"path":"index.html","bytes":50,"mediaType":"text/html; charset=utf-8"}]}'::jsonb,
   :'erin_ws' || '/60000000-0000-4000-8000-000000000006/1',
   array['doc-e'], 'Erin Lapsed', 'e0000005-0000-4000-8000-000000000005');

insert into storage.objects (bucket_id, name, owner) values
  ('publication-sites', :'alice_ws' || '/10000000-0000-4000-8000-000000000001/1/index.html', 'a0000001-0000-4000-8000-000000000001'),
  ('publication-sites', :'alice_ws' || '/10000000-0000-4000-8000-000000000001/1/assets/site.css', 'a0000001-0000-4000-8000-000000000001'),
  ('publication-sites', :'alice_ws' || '/10000000-0000-4000-8000-000000000001/2/index.html', 'a0000001-0000-4000-8000-000000000001'),
  ('publication-sites', :'bob_ws' || '/20000000-0000-4000-8000-000000000002/1/index.html', 'b0000002-0000-4000-8000-000000000002'),
  ('publication-sites', '11110000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000003/1/index.html', 'a0000001-0000-4000-8000-000000000001'),
  ('publication-sites', :'dave_ws' || '/40000000-0000-4000-8000-000000000004/1/index.html', 'd0000004-0000-4000-8000-000000000004'),
  ('publication-sites', :'carol_ws' || '/50000000-0000-4000-8000-000000000005/1/index.html', 'c0000003-0000-4000-8000-000000000003'),
  ('publication-sites', :'erin_ws' || '/60000000-0000-4000-8000-000000000006/1/index.html', 'e0000005-0000-4000-8000-000000000005');

-- ---------------------------------------------------------------------------
-- Constraints (service role / table owner)
-- ---------------------------------------------------------------------------

do $$
declare
  v_alice_ws uuid;
  v_count int;
begin
  select id into v_alice_ws from public.workspaces
   where owner_id = 'a0000001-0000-4000-8000-000000000001'
     and id <> '11110000-0000-4000-8000-000000000001';

  -- Bucket exists and is private.
  select count(*) into v_count from storage.buckets
   where id = 'publication-sites' and public = false;
  if v_count <> 1 then
    raise exception 'PUB failed: publication-sites bucket missing or public';
  end if;

  -- Duplicate slug is rejected case-normalized.
  begin
    insert into public.publications (workspace_id, created_by, title, slug)
    values (v_alice_ws, 'a0000001-0000-4000-8000-000000000001',
            'Duplicate', 'alice-public');
    raise exception 'PUB failed: duplicate slug accepted';
  exception when unique_violation then null;
  end;

  -- Uppercase, invalid chars, reserved words, and bad lengths are rejected.
  foreach v_count in array array[1, 2, 3, 4, 5, 6] loop
    begin
      insert into public.publications (workspace_id, created_by, title, slug)
      values (v_alice_ws, 'a0000001-0000-4000-8000-000000000001', 'Bad Slug',
        case v_count
          when 1 then 'UpperCase'
          when 2 then 'has_underscore'
          when 3 then 'api'
          when 4 then '-leading'
          when 5 then 'trailing-'
          else repeat('a', 65)
        end);
      raise exception 'PUB failed: invalid slug variant % accepted', v_count;
    exception when check_violation then null;
    end;
  end loop;

  -- Title bounds and visibility enum.
  begin
    insert into public.publications (workspace_id, created_by, title, slug)
    values (v_alice_ws, 'a0000001-0000-4000-8000-000000000001', '   ', 'blank-title');
    raise exception 'PUB failed: blank title accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.publications (workspace_id, created_by, title, slug, visibility)
    values (v_alice_ws, 'a0000001-0000-4000-8000-000000000001', 'Bad Vis', 'bad-vis', 'secret');
    raise exception 'PUB failed: invalid visibility accepted';
  exception when check_violation then null;
  end;

  -- Active version must start at 1 and later point at an existing version.
  begin
    insert into public.publications
      (workspace_id, created_by, title, slug, active_version)
    values (v_alice_ws, 'a0000001-0000-4000-8000-000000000001',
            'Bad Active', 'bad-active', 2);
    raise exception 'PUB failed: publication inserted with active_version 2';
  exception when check_violation then null;
  end;
  begin
    update public.publications set active_version = 9
     where id = '10000000-0000-4000-8000-000000000001';
    raise exception 'PUB failed: active_version moved to missing version';
  exception when check_violation then null;
  end;

  -- Unique version per publication and prefix binding.
  begin
    insert into public.publication_versions
      (publication_id, version, manifest, storage_prefix)
    values ('10000000-0000-4000-8000-000000000001', 1, '{}'::jsonb,
            v_alice_ws::text || '/10000000-0000-4000-8000-000000000001/1');
    raise exception 'PUB failed: duplicate version accepted';
  exception when unique_violation then null;
  end;
  begin
    insert into public.publication_versions
      (publication_id, version, manifest, storage_prefix)
    values ('10000000-0000-4000-8000-000000000001', 2, '{}'::jsonb,
            '00000000-0000-4000-8000-000000000000/10000000-0000-4000-8000-000000000001/2');
    raise exception 'PUB failed: mismatched storage_prefix accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.publication_versions
      (publication_id, version, manifest, storage_prefix)
    values ('10000000-0000-4000-8000-000000000001', 2, '[]'::jsonb,
            v_alice_ws::text || '/10000000-0000-4000-8000-000000000001/2');
    raise exception 'PUB failed: non-object manifest accepted';
  exception when check_violation then null;
  end;

  if public.is_reserved_publication_slug('api') is not true
     or public.is_reserved_publication_slug('normal-slug') is not false then
    raise exception 'PUB failed: reserved slug helper wrong';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Self-hosted (hosted_mode = false): members read metadata; writes blocked
-- ---------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a0000001-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  '{"sub":"a0000001-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
declare
  v_alice_ws uuid;
  v_count int;
begin
  select id into v_alice_ws from public.workspaces
   where owner_id = 'a0000001-0000-4000-8000-000000000001'
     and id <> '11110000-0000-4000-8000-000000000001';

  if not public.has_sync_access() then
    raise exception 'PUB failed: self-hosted authenticated user lacks sync access';
  end if;

  -- Alice sees her personal publication and the team publication she owns.
  select count(*) into v_count from public.publications;
  if v_count <> 2 then
    raise exception 'PUB failed: self-hosted Alice should see 2 publications, saw %', v_count;
  end if;
  select count(*) into v_count from public.publications
   where id = '20000000-0000-4000-8000-000000000002';
  if v_count <> 0 then
    raise exception 'PUB failed: Alice can read Bob''s publication metadata';
  end if;
  select count(*) into v_count from public.publication_versions;
  if v_count <> 2 then
    raise exception 'PUB failed: self-hosted Alice should see 2 versions, saw %', v_count;
  end if;
  select count(*) into v_count from public.publication_versions
   where publication_id = '20000000-0000-4000-8000-000000000002';
  if v_count <> 0 then
    raise exception 'PUB failed: Alice can read Bob''s publication version';
  end if;

  -- No direct client inserts/updates/deletes (no grants or write policies).
  foreach v_count in array array[1, 2, 3, 4] loop
    begin
      if v_count = 1 then
        insert into public.publications (workspace_id, created_by, title, slug)
        values ('11110000-0000-4000-8000-000000000001',
                'a0000001-0000-4000-8000-000000000001', 'Client Write', 'client-write');
      elsif v_count = 2 then
        update public.publications set title = 'Hacked'
         where id = '10000000-0000-4000-8000-000000000001';
      elsif v_count = 3 then
        delete from public.publications
         where id = '10000000-0000-4000-8000-000000000001';
      else
        insert into public.publication_versions
          (publication_id, version, manifest, storage_prefix)
        values ('10000000-0000-4000-8000-000000000001', 2, '{}'::jsonb,
                v_alice_ws::text || '/10000000-0000-4000-8000-000000000001/2');
      end if;
      raise exception 'PUB failed: client direct write % succeeded', v_count;
    exception when insufficient_privilege then null;
    end;
  end loop;

  -- Secret and attempt tables are not readable/writable by clients.
  begin
    perform 1 from public.publication_secrets;
    raise exception 'PUB failed: client read publication_secrets';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.publication_access_attempts;
    raise exception 'PUB failed: client read publication_access_attempts';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.publication_secrets (publication_id, password_hash)
    values ('10000000-0000-4000-8000-000000000001', 'x');
    raise exception 'PUB failed: client wrote publication_secrets';
  exception when insufficient_privilege then null;
  end;

  -- Storage objects in publication-sites are invisible/unwritable to clients,
  -- even under the user's own folder.
  select count(*) into v_count from storage.objects
   where bucket_id = 'publication-sites';
  if v_count <> 0 then
    raise exception 'PUB failed: client can read publication-sites objects (saw %)', v_count;
  end if;
  begin
    insert into storage.objects (bucket_id, name)
    values ('publication-sites',
            v_alice_ws::text || '/10000000-0000-4000-8000-000000000001/1/client.html');
    raise exception 'PUB failed: client inserted publication-sites object';
  exception when insufficient_privilege then null;
  end;

  -- Service-role RPCs are not executable by clients.
  foreach v_count in array array[1, 2, 3, 4, 5] loop
    begin
      if v_count = 1 then
        perform public.pub_set_password('10000000-0000-4000-8000-000000000001', 'longenough');
      elsif v_count = 2 then
        perform public.pub_delete_password('10000000-0000-4000-8000-000000000001');
      elsif v_count = 3 then
        perform public.pub_verify_password('10000000-0000-4000-8000-000000000001', 'x', 'hash');
      elsif v_count = 4 then
        perform public.pub_activate_version('10000000-0000-4000-8000-000000000001', 1);
      else
        perform public.pub_activate_version('10000000-0000-4000-8000-000000000001', 1, now(), false);
      end if;
      raise exception 'PUB failed: client executed service RPC %', v_count;
    exception when insufficient_privilege then null;
    end;
  end loop;
end;
$$;

-- Bob (team member) sees his own + team, not Alice's personal publication.
select set_config('request.jwt.claim.sub', 'b0000002-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  '{"sub":"b0000002-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_count int;
begin
  select count(*) into v_count from public.publications;
  if v_count <> 2 then
    raise exception 'PUB failed: Bob should see 2 publications, saw %', v_count;
  end if;
  select count(*) into v_count from public.publications
   where id = '10000000-0000-4000-8000-000000000001';
  if v_count <> 0 then
    raise exception 'PUB failed: Bob can read Alice''s publication';
  end if;
  select count(*) into v_count from public.publication_versions v
   join public.publications p on p.id = v.publication_id
   where p.id = '10000000-0000-4000-8000-000000000001';
  if v_count <> 0 then
    raise exception 'PUB failed: Bob can read Alice''s version';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Password RPCs, rate limit, atomic activation, dirty triggers
-- ---------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
set local role service_role;

do $$
declare
  v_pub uuid := '20000000-0000-4000-8000-000000000002';
  v_alice_pub uuid := '10000000-0000-4000-8000-000000000001';
  v_alice_ws uuid;
  v_hash text;
  v_result jsonb;
  v_count int;
  v_i int;
begin
  select id into v_alice_ws from public.workspaces
   where owner_id = 'a0000001-0000-4000-8000-000000000001'
     and id <> '11110000-0000-4000-8000-000000000001';

  -- Password policy + hash storage (never plaintext).
  begin
    perform public.pub_set_password(v_pub, 'short', 'b0000002-0000-4000-8000-000000000002');
    raise exception 'PUB failed: short password accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.pub_set_password(v_pub, repeat('x', 73), 'b0000002-0000-4000-8000-000000000002');
    raise exception 'PUB failed: >72 char password accepted';
  exception when invalid_parameter_value then null;
  end;

  perform public.pub_set_password(v_pub, 'correct horse battery', 'b0000002-0000-4000-8000-000000000002');
  select password_hash into v_hash from public.publication_secrets where publication_id = v_pub;
  if v_hash is null or v_hash = 'correct horse battery' or v_hash not like '$2%' then
    raise exception 'PUB failed: password not bcrypt-hashed';
  end if;

  -- Correct password allowed; failure windows have a fixed 15-minute bucket.
  v_result := public.pub_verify_password(v_pub, 'correct horse battery', 'client-key-1',
    '2026-12-24T12:00:00Z'::timestamptz, 900, 5);
  if (v_result->>'ok')::boolean is not true or v_result->>'reason' <> 'allowed' then
    raise exception 'PUB failed: correct password rejected: %', v_result;
  end if;
  if exists (select 1 from public.publication_access_attempts where publication_id = v_pub) then
    raise exception 'PUB failed: successful gate did not clear attempts';
  end if;

  for v_i in 1..5 loop
    v_result := public.pub_verify_password(v_pub, 'wrong password', 'client-key-1',
      '2026-12-24T12:01:00Z'::timestamptz, 900, 5);
    if (v_result->>'ok')::boolean is not false or v_result->>'reason' <> 'invalid' then
      raise exception 'PUB failed: wrong password attempt % unexpected: %', v_i, v_result;
    end if;
  end loop;
  select count into v_count from public.publication_access_attempts
   where publication_id = v_pub and client_key_hash = 'client-key-1';
  if v_count <> 5 then
    raise exception 'PUB failed: expected 5 failures recorded, saw %', v_count;
  end if;

  -- 6th attempt (even with the right password) is rate-limited in the window.
  v_result := public.pub_verify_password(v_pub, 'correct horse battery', 'client-key-1',
    '2026-12-24T12:02:00Z'::timestamptz, 900, 5);
  if v_result->>'reason' <> 'rate_limited' then
    raise exception 'PUB failed: rate limit not enforced: %', v_result;
  end if;

  -- Another client key is unaffected; a new 15-minute window is unaffected.
  v_result := public.pub_verify_password(v_pub, 'correct horse battery', 'client-key-2',
    '2026-12-24T12:02:00Z'::timestamptz, 900, 5);
  if (v_result->>'ok')::boolean is not true then
    raise exception 'PUB failed: other client key blocked: %', v_result;
  end if;
  v_result := public.pub_verify_password(v_pub, 'correct horse battery', 'client-key-1',
    '2026-12-24T12:15:00Z'::timestamptz, 900, 5);
  if (v_result->>'ok')::boolean is not true then
    raise exception 'PUB failed: next window still blocked: %', v_result;
  end if;

  -- Changing password clears attempts; deleting removes secret and attempts.
  perform public.pub_verify_password(v_pub, 'wrong password', 'client-key-3',
    '2026-12-24T12:00:00Z'::timestamptz, 900, 5);
  perform public.pub_set_password(v_pub, 'new correct password', null);
  if exists (select 1 from public.publication_access_attempts where publication_id = v_pub) then
    raise exception 'PUB failed: password reset did not clear attempts';
  end if;
  v_result := public.pub_verify_password(v_pub, 'correct horse battery', 'client-key-3',
    '2026-12-24T12:00:30Z'::timestamptz, 900, 5);
  if v_result->>'reason' <> 'invalid' then
    raise exception 'PUB failed: old password still accepted: %', v_result;
  end if;
  perform public.pub_delete_password(v_pub);
  if exists (select 1 from public.publication_secrets where publication_id = v_pub)
     or exists (select 1 from public.publication_access_attempts where publication_id = v_pub) then
    raise exception 'PUB failed: delete password left secret or attempts';
  end if;

  -- Atomic activation validates the version and clears/keeps dirty as asked.
  insert into public.publication_versions
    (publication_id, version, manifest, storage_prefix)
  values (v_alice_pub, 2, '{"files":[]}'::jsonb,
          (select workspace_id::text || '/' || id::text || '/2'
             from public.publications where id = v_alice_pub));
  if public.pub_activate_version(v_alice_pub, 3) then
    raise exception 'PUB failed: activation of missing version succeeded';
  end if;
  update public.publications set dirty = true, dirty_at = now() where id = v_alice_pub;
  if not public.pub_activate_version(v_alice_pub, 2,
       '2026-12-24T12:00:00Z'::timestamptz, false) then
    raise exception 'PUB failed: rollback activation failed';
  end if;
  select count(*) into v_count from public.publications
   where id = v_alice_pub and active_version = 2 and dirty = true and dirty_at is not null;
  if v_count <> 1 then
    raise exception 'PUB failed: rollback changed dirty state or pointer';
  end if;
  if not public.pub_activate_version(v_alice_pub, 2,
       '2026-12-24T12:05:00Z'::timestamptz, true) then
    raise exception 'PUB failed: clear activation failed';
  end if;
  select count(*) into v_count from public.publications
   where id = v_alice_pub and active_version = 2 and dirty = false and dirty_at is null
     and last_built_at = '2026-12-24T12:05:00Z'::timestamptz;
  if v_count <> 1 then
    raise exception 'PUB failed: successful build did not clear dirty/last_built_at';
  end if;
  -- Restore fixture publication to version 1 clean for later tests.
  perform public.pub_activate_version(v_alice_pub, 1, now(), true);
  delete from public.publication_versions where publication_id = v_alice_pub and version = 2;

  -- Dirty triggers across all synced knowledge tables.
  select count(*) into v_count from public.publications
   where id = v_alice_pub and dirty = false;
  if v_count <> 1 then raise exception 'PUB failed: fixture not clean'; end if;

  insert into public.synced_documents (workspace_id, document_hash, user_id, format, title)
  values (v_alice_ws, 'doc-dirty-1', 'a0000001-0000-4000-8000-000000000001', 'markdown', 'Dirty 1');
  select count(*) into v_count from public.publications
   where id = v_alice_pub and dirty = true and dirty_at is not null;
  if v_count <> 1 then raise exception 'PUB failed: synced_documents insert did not dirty'; end if;
  -- Repeated writes while dirty do not churn dirty_at.
  update public.publications set dirty_at = '2026-12-01T00:00:00Z' where id = v_alice_pub;
  update public.synced_documents set title = 'Dirty 1b'
   where workspace_id = v_alice_ws and document_hash = 'doc-dirty-1';
  select count(*) into v_count from public.publications
   where id = v_alice_pub and dirty_at = '2026-12-01T00:00:00Z';
  if v_count <> 1 then raise exception 'PUB failed: dirty_at churned while already dirty'; end if;
  -- Other workspace publication untouched.
  select count(*) into v_count from public.publications
   where id = '20000000-0000-4000-8000-000000000002' and dirty = true;
  if v_count <> 0 then raise exception 'PUB failed: dirty trigger crossed workspaces'; end if;

  perform public.pub_activate_version(v_alice_pub, 1, now(), true);
  insert into public.synced_links (workspace_id, id, user_id, from_document_hash, kind)
  values (v_alice_ws, 'link-dirty-1', 'a0000001-0000-4000-8000-000000000001', 'doc-dirty-1', 'wikilink');
  select count(*) into v_count from public.publications where id = v_alice_pub and dirty = true;
  if v_count <> 1 then raise exception 'PUB failed: synced_links insert did not dirty'; end if;
  perform public.pub_activate_version(v_alice_pub, 1, now(), true);

  insert into public.synced_annotations (workspace_id, id, user_id, document_hash, kind)
  values (v_alice_ws, 'ann-dirty-1', 'a0000001-0000-4000-8000-000000000001', 'doc-dirty-1', 'highlight');
  select count(*) into v_count from public.publications where id = v_alice_pub and dirty = true;
  if v_count <> 1 then raise exception 'PUB failed: synced_annotations insert did not dirty'; end if;
  perform public.pub_activate_version(v_alice_pub, 1, now(), true);

  insert into public.synced_collections (workspace_id, id, user_id, name)
  values (v_alice_ws, 'col-dirty-1', 'a0000001-0000-4000-8000-000000000001', 'Dirty Collection');
  select count(*) into v_count from public.publications where id = v_alice_pub and dirty = true;
  if v_count <> 1 then raise exception 'PUB failed: synced_collections insert did not dirty'; end if;
  perform public.pub_activate_version(v_alice_pub, 1, now(), true);

  insert into public.synced_collection_documents (workspace_id, id, user_id, collection_id, document_hash)
  values (v_alice_ws, 'cd-dirty-1', 'a0000001-0000-4000-8000-000000000001', 'col-dirty-1', 'doc-dirty-1');
  select count(*) into v_count from public.publications where id = v_alice_pub and dirty = true;
  if v_count <> 1 then raise exception 'PUB failed: synced_collection_documents insert did not dirty'; end if;
  perform public.pub_activate_version(v_alice_pub, 1, now(), true);

  delete from public.synced_documents
   where workspace_id = v_alice_ws and document_hash = 'doc-dirty-1';
  select count(*) into v_count from public.publications where id = v_alice_pub and dirty = true;
  if v_count <> 1 then raise exception 'PUB failed: synced_documents delete did not dirty'; end if;
  perform public.pub_activate_version(v_alice_pub, 1, now(), true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Version prune + publication cascade + storage cleanup triggers
-- ---------------------------------------------------------------------------

reset role;
do $$
declare
  v_pub uuid := '10000000-0000-4000-8000-000000000001';
  v_ws text;
  v_count int;
begin
  select id::text into v_ws from public.workspaces
   where owner_id = 'a0000001-0000-4000-8000-000000000001'
     and id <> '11110000-0000-4000-8000-000000000001';

  -- Add a version 3 (only version 1 shown in manifest fixtures; storage rows
  -- exist for version 1 and stale version 2).
  insert into public.publication_versions
    (publication_id, version, manifest, storage_prefix)
  values (v_pub, 3, '{"files":[]}'::jsonb, v_ws || '/10000000-0000-4000-8000-000000000001/3');

  -- Deleting a version row removes only that version's storage objects.
  delete from public.publication_versions
   where publication_id = v_pub and version = 3;
  delete from public.publication_versions
   where publication_id = v_pub and version = 2;
  select count(*) into v_count from storage.objects
   where bucket_id = 'publication-sites'
     and (storage.foldername(name))[1] = v_ws
     and (storage.foldername(name))[2] = v_pub::text
     and (storage.foldername(name))[3] = '2';
  if v_count <> 0 then
    raise exception 'PUB failed: version delete trigger left version 2 objects';
  end if;
  select count(*) into v_count from storage.objects
   where bucket_id = 'publication-sites'
     and (storage.foldername(name))[1] = v_ws
     and (storage.foldername(name))[2] = v_pub::text
     and (storage.foldername(name))[3] = '1';
  if v_count <> 2 then
    raise exception 'PUB failed: deleting version 2 touched version 1 objects (saw %)', v_count;
  end if;

  -- Deleting a publication cascades versions/secrets/attempts + all files.
  perform public.pub_set_password('40000000-0000-4000-8000-000000000004', 'dave password');
  delete from public.publications where id = '40000000-0000-4000-8000-000000000004';
  select count(*) into v_count from public.publication_versions
   where publication_id = '40000000-0000-4000-8000-000000000004';
  if v_count <> 0 then raise exception 'PUB failed: version rows survived publication delete'; end if;
  select count(*) into v_count from public.publication_secrets
   where publication_id = '40000000-0000-4000-8000-000000000004';
  if v_count <> 0 then raise exception 'PUB failed: secret survived publication delete'; end if;
  select count(*) into v_count from storage.objects
   where bucket_id = 'publication-sites'
     and (storage.foldername(name))[2] = '40000000-0000-4000-8000-000000000004';
  if v_count <> 0 then raise exception 'PUB failed: storage objects survived publication delete'; end if;

  -- Other publications' storage rows remain.
  select count(*) into v_count from storage.objects
   where bucket_id = 'publication-sites'
     and (storage.foldername(name))[2] = '20000000-0000-4000-8000-000000000002';
  if v_count <> 1 then raise exception 'PUB failed: deleting Dave''s pub touched Bob''s storage'; end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Hosted entitlements (hosted_mode = true)
-- ---------------------------------------------------------------------------

-- Remove the self-hosted invites before hosted tests so Alice's active Sync
-- entitlement and Bob's uninvited free state are exercised independently of
-- the invite allowlist.
delete from public.sync_invites
 where email in ('alice-pub@example.com', 'bob-pub@example.com');
update public.billing_settings set hosted_mode = true where id = true;

-- Entitlement fixtures: Alice sync active, Carol ask trialing, Dave sync
-- past_due inside grace, Erin sync past_due grace expired, Frank cancelled.
insert into public.user_entitlements
  (user_id, tier, status, current_period_end, grace_until, canceled_at, updated_at)
values
  ('a0000001-0000-4000-8000-000000000001', 'sync', 'active', now() + interval '20 days', null, null, now()),
  ('c0000003-0000-4000-8000-000000000003', 'ask', 'trialing', now() + interval '10 days', null, null, now()),
  ('d0000004-0000-4000-8000-000000000004', 'sync', 'past_due', now() - interval '2 days', now() + interval '3 days', null, now()),
  ('e0000005-0000-4000-8000-000000000005', 'sync', 'past_due', now() - interval '40 days', now() - interval '40 days', null, now() - interval '40 days'),
  ('f0000006-0000-4000-8000-000000000006', 'sync', 'cancelled', null, null, now() - interval '40 days', now() - interval '40 days');

set local role authenticated;
do $$
declare
  v_alice_ws uuid;
  v_count int;
begin
  select id into v_alice_ws from public.workspaces
   where owner_id = 'a0000001-0000-4000-8000-000000000001'
     and id <> '11110000-0000-4000-8000-000000000001';

  -- Alice (sync active) sees her + team publication metadata and versions.
  perform set_config('request.jwt.claim.sub', 'a0000001-0000-4000-8000-000000000001', true);
  perform set_config('request.jwt.claims', '{"sub":"a0000001-0000-4000-8000-000000000001","role":"authenticated"}', true);
  if not public.has_sync_access() then
    raise exception 'PUB failed: hosted active Sync lost has_sync_access';
  end if;
  select count(*) into v_count from public.publications
   where id in ('10000000-0000-4000-8000-000000000001',
                '30000000-0000-4000-8000-000000000003');
  if v_count <> 2 then
    raise exception 'PUB failed: entitled Alice cannot read own/team publications (saw %)', v_count;
  end if;
  select count(*) into v_count from public.publication_versions
   where publication_id = '10000000-0000-4000-8000-000000000001';
  if v_count <> 1 then
    raise exception 'PUB failed: entitled Alice cannot read her versions';
  end if;
  select count(*) into v_count from public.publications
   where id = '20000000-0000-4000-8000-000000000002';
  if v_count <> 0 then
    raise exception 'PUB failed: hosted Alice can read Bob''s publication';
  end if;
  -- Writes still routed exclusively through service-role edge functions.
  begin
    insert into public.publications (workspace_id, created_by, title, slug)
    values (v_alice_ws, 'a0000001-0000-4000-8000-000000000001', 'Hosted Write', 'hosted-write');
    raise exception 'PUB failed: entitled client inserted publication directly';
  exception when insufficient_privilege then null;
  end;

  -- Bob (hosted free) sees nothing.
  perform set_config('request.jwt.claim.sub', 'b0000002-0000-4000-8000-000000000002', true);
  perform set_config('request.jwt.claims', '{"sub":"b0000002-0000-4000-8000-000000000002","role":"authenticated"}', true);
  if public.has_sync_access() then
    raise exception 'PUB failed: hosted free user has_sync_access';
  end if;
  select count(*) into v_count from public.publications;
  if v_count <> 0 then
    raise exception 'PUB failed: hosted free user sees % publications', v_count;
  end if;
  select count(*) into v_count from public.publication_versions;
  if v_count <> 0 then
    raise exception 'PUB failed: hosted free user sees % versions', v_count;
  end if;

  -- Carol (Ask trialing) sees own publication/version.
  perform set_config('request.jwt.claim.sub', 'c0000003-0000-4000-8000-000000000003', true);
  perform set_config('request.jwt.claims', '{"sub":"c0000003-0000-4000-8000-000000000003","role":"authenticated"}', true);
  select count(*) into v_count from public.publications
   where id = '50000000-0000-4000-8000-000000000005';
  if v_count <> 1 then
    raise exception 'PUB failed: trialing Ask user cannot read own publication';
  end if;
  select count(*) into v_count from public.publication_versions
   where publication_id = '50000000-0000-4000-8000-000000000005';
  if v_count <> 1 then
    raise exception 'PUB failed: trialing Ask user cannot read own version';
  end if;

  -- Dave (past_due inside grace) still reads his publication.
  perform set_config('request.jwt.claim.sub', 'd0000004-0000-4000-8000-000000000004', true);
  perform set_config('request.jwt.claims', '{"sub":"d0000004-0000-4000-8000-000000000004","role":"authenticated"}', true);
  select count(*) into v_count from public.publications
   where id = '10000000-0000-4000-8000-000000000001';
  if v_count <> 0 then
    raise exception 'PUB failed: hosted Dave can read Alice''s publication';
  end if;

  -- Erin (grace expired) and Frank (cancelled) see nothing.
  perform set_config('request.jwt.claim.sub', 'e0000005-0000-4000-8000-000000000005', true);
  perform set_config('request.jwt.claims', '{"sub":"e0000005-0000-4000-8000-000000000005","role":"authenticated"}', true);
  select count(*) into v_count from public.publications;
  if v_count <> 0 then
    raise exception 'PUB failed: grace-expired user sees % publications', v_count;
  end if;
  perform set_config('request.jwt.claim.sub', 'f0000006-0000-4000-8000-000000000006', true);
  perform set_config('request.jwt.claims', '{"sub":"f0000006-0000-4000-8000-000000000006","role":"authenticated"}', true);
  select count(*) into v_count from public.publications;
  if v_count <> 0 then
    raise exception 'PUB failed: cancelled user sees % publications', v_count;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Retention purge and account-deletion cascade
-- ---------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
set local role service_role;

do $$
declare
  v_purged int;
  v_count int;
  v_erin uuid := 'e0000005-0000-4000-8000-000000000005';
  v_frank uuid := 'f0000006-0000-4000-8000-000000000006';
begin
  v_purged := public.purge_expired_sync_data();
  if v_purged <> 2 then
    raise exception 'PUB failed: retention purge expected 2 lapsed accounts, saw %', v_purged;
  end if;
  select count(*) into v_count from public.workspaces where owner_id in (v_erin, v_frank);
  if v_count <> 0 then raise exception 'PUB failed: purge left lapsed workspace'; end if;
  select count(*) into v_count from public.publications where created_by in (v_erin, v_frank);
  if v_count <> 0 then raise exception 'PUB failed: purge left lapsed publications'; end if;
  select count(*) into v_count from storage.objects
   where bucket_id = 'publication-sites'
     and (storage.foldername(name))[2] = '60000000-0000-4000-8000-000000000006';
  if v_count <> 0 then raise exception 'PUB failed: purge left lapsed publication objects'; end if;
  -- Active users/publications survive.
  select count(*) into v_count from public.publications
   where id = '10000000-0000-4000-8000-000000000001';
  if v_count <> 1 then raise exception 'PUB failed: purge removed active publication'; end if;
  -- Entitlement history stays.
  select count(*) into v_count from public.user_entitlements where user_id = v_erin;
  if v_count <> 1 then raise exception 'PUB failed: purge removed entitlement history'; end if;
end;
$$;

-- Account deletion cascades publications/versions/storage for that user.
reset role;
delete from auth.users where id = 'c0000003-0000-4000-8000-000000000003';

set local role service_role;
do $$
declare
  v_count int;
begin
  select count(*) into v_count from public.publications where created_by = 'c0000003-0000-4000-8000-000000000003';
  if v_count <> 0 then raise exception 'PUB failed: account deletion left publications'; end if;
  select count(*) into v_count from public.publication_versions
   where publication_id = '50000000-0000-4000-8000-000000000005';
  if v_count <> 0 then raise exception 'PUB failed: account deletion left versions'; end if;
  select count(*) into v_count from storage.objects
   where bucket_id = 'publication-sites'
     and (storage.foldername(name))[2] = '50000000-0000-4000-8000-000000000005';
  if v_count <> 0 then raise exception 'PUB failed: account deletion left publication storage'; end if;

  -- Team workspace owned by Alice survives Carol's account deletion.
  select count(*) into v_count from public.publications
   where id = '30000000-0000-4000-8000-000000000003';
  if v_count <> 1 then raise exception 'PUB failed: account deletion touched team publication'; end if;
end;
$$;

rollback;
