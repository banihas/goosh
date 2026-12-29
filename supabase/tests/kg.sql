-- Goosh Cloud knowledge sync + Graph RAG verification.
--
-- Run after `supabase db reset --no-seed`:
--   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/kg.sql
--
-- The whole script runs in one transaction and rolls back. It proves:
--   * workspace auto-provisioning, ensure_personal_workspace idempotence,
--     membership isolation/rules, and self-hosted free sync;
--   * entitlement gating for free/sync/ask/past_due grace/expired/cancelled
--     and self-hosted modes (synced_* use has_sync_access, KG uses ask);
--   * cross-workspace isolation for direct reads and RPCs;
--   * hybrid lexical + vector + graph + community ranking, alias expansion,
--     2-hop graph walk, filters, local/global modes, and malicious query text;
--   * consent/removal cascades, prune/meta refresh, synced tombstone/delete
--     cleanup, disabled-doc hiding, and client write restrictions;
--   * service-role-only quota/rate RPCs (atomic consume, deny without
--     incrementing, fixed windows);
--   * retention purge (with self-host no-op) and auth account-deletion cascade.

\set ON_ERROR_STOP on
begin;
set search_path = public, extensions;
select set_config('storage.allow_delete_query', 'true', true);

-- ---------------------------------------------------------------------------
-- Users + workspace auto-provisioning
-- ---------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('a1111111-1111-1111-1111-111111111111', 'alice-kg@example.com'),
  ('b2222222-2222-2222-2222-222222222222', 'bob-kg@example.com'),
  ('c3333333-3333-3333-3333-333333333333', 'carol-kg@example.com'),
  ('d4444444-4444-4444-4444-444444444444', 'dave-kg@example.com'),
  ('e5555555-5555-5555-5555-555555555555', 'erin-kg@example.com'),
  ('f6666666-6666-6666-6666-666666666666', 'frank-kg@example.com'),
  ('77777777-7777-7777-7777-777777777777', 'grace-kg@example.com'),
  ('88888888-8888-8888-8888-888888888888', 'heidi-kg@example.com');

-- Invite Alice for the self-hosted cloud-knowledge sync checks.
insert into public.sync_invites (email) values ('alice-kg@example.com');

do $$
declare
  v_count int;
begin
  -- Every new auth user gets exactly one personal workspace + owner membership.
  select count(*) into v_count
  from auth.users u
  where (select count(*) from public.workspaces w where w.owner_id = u.id) <> 1;
  if v_count <> 0 then
    raise exception 'KG failed: workspace auto-provisioning missed % users', v_count;
  end if;
  select count(*) into v_count
  from auth.users u
  where not exists (
    select 1 from public.workspace_members m
    join public.workspaces w on w.id = m.workspace_id
    where w.owner_id = u.id and m.user_id = u.id and m.role = 'owner'
  );
  if v_count <> 0 then
    raise exception 'KG failed: owner membership missing for % users', v_count;
  end if;
end;
$$;

select id as alice_ws from public.workspaces
 where owner_id = 'a1111111-1111-1111-1111-111111111111' \gset
select id as bob_ws from public.workspaces
 where owner_id = 'b2222222-2222-2222-2222-222222222222' \gset
select id as carol_ws from public.workspaces
 where owner_id = 'c3333333-3333-3333-3333-333333333333' \gset
select id as dave_ws from public.workspaces
 where owner_id = 'd4444444-4444-4444-4444-444444444444' \gset
select id as erin_ws from public.workspaces
 where owner_id = 'e5555555-5555-5555-5555-555555555555' \gset
select id as frank_ws from public.workspaces
 where owner_id = 'f6666666-6666-6666-6666-666666666666' \gset
select id as grace_ws from public.workspaces
 where owner_id = '77777777-7777-7777-7777-777777777777' \gset
select id as heidi_ws from public.workspaces
 where owner_id = '88888888-8888-8888-8888-888888888888' \gset

-- A team workspace owned by Alice for membership-rule tests (created after
-- her auto-provisioned personal workspace so ensure_personal_workspace reuses
-- the personal one deterministically).
insert into public.workspaces (id, name, owner_id, kind, created_by, created_at)
values ('aaaaaaaa-0000-0000-0000-000000000001', 'Team workspace',
        'a1111111-1111-1111-1111-111111111111', 'shared',
        'a1111111-1111-1111-1111-111111111111', now() + interval '1 minute');
insert into public.workspace_members (workspace_id, user_id, role)
values
  ('aaaaaaaa-0000-0000-0000-000000000001',
   'a1111111-1111-1111-1111-111111111111', 'owner'),
  ('aaaaaaaa-0000-0000-0000-000000000001',
   'b2222222-2222-2222-2222-222222222222', 'editor');

-- ---------------------------------------------------------------------------
-- Self-hosted default + workspace helper/membership behavior
-- ---------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

do $$
declare
  v_count int;
  v_rows int;
  v_ws uuid;
  v_ws2 uuid;
  v_team uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  v_bob uuid := 'b2222222-2222-2222-2222-222222222222';
  v_dave uuid := 'd4444444-4444-4444-4444-444444444444';
begin
  if not public.has_sync_access() then
    raise exception 'KG failed: self-hosted sync access should be free';
  end if;
  if public.has_ask_access() then
    raise exception 'KG failed: self-hosted ask access should be off';
  end if;

  select id into v_ws from public.workspaces
   where owner_id = 'a1111111-1111-1111-1111-111111111111'
     and id <> v_team;
  v_ws2 := public.ensure_personal_workspace();
  if v_ws2 is null or v_ws2 <> v_ws then
    raise exception 'KG failed: ensure_personal_workspace not idempotent (% vs %)', v_ws, v_ws2;
  end if;
  select count(*) into v_count from public.workspaces
   where owner_id = 'a1111111-1111-1111-1111-111111111111';
  if v_count <> 2 then
    raise exception 'KG failed: ensure_personal_workspace created a duplicate workspace';
  end if;

  -- Self-hosted free sync works for workspace members.
  insert into public.synced_documents
    (workspace_id, document_hash, user_id, format, title, author)
  values (v_ws, 'self-host-doc', 'a1111111-1111-1111-1111-111111111111',
          'markdown', 'Self Hosted', 'Author');
  select count(*) into v_count from public.synced_documents
   where workspace_id = v_ws and document_hash = 'self-host-doc';
  if v_count <> 1 then
    raise exception 'KG failed: self-hosted sync write/read failed';
  end if;
  delete from public.synced_documents
   where workspace_id = v_ws and document_hash = 'self-host-doc';

  -- Workspace membership writes are service-role only (Phase 8a): direct
  -- client inserts/updates/deletes are blocked; reads still follow membership.
  begin
    insert into public.workspace_members (workspace_id, user_id, role)
    values (v_team, v_dave, 'editor');
    raise exception 'KG failed: owner inserted member row directly';
  exception when insufficient_privilege then
    null;
  end;
  update public.workspaces set name = 'Team renamed' where id = v_team;
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'KG failed: owner updated shared workspace directly';
  end if;

  begin
    perform public.create_personal_workspace('a1111111-1111-1111-1111-111111111111');
    raise exception 'KG failed: client executed create_personal_workspace';
  exception when insufficient_privilege then
    null;
  end;

  -- Bob (member, not owner) sees team + own personal workspace only.
  perform set_config('request.jwt.claim.sub', v_bob::text, true);
  perform set_config('request.jwt.claims',
    '{"sub":"' || v_bob::text || '","role":"authenticated"}', true);
  if not public.is_workspace_member(v_team) then
    raise exception 'KG failed: member not recognized by is_workspace_member';
  end if;
  if public.is_workspace_owner(v_team) then
    raise exception 'KG failed: member incorrectly recognized as owner';
  end if;
  if not public.is_workspace_editor(v_team) then
    raise exception 'KG failed: editor not recognized by is_workspace_editor';
  end if;
  if not public.is_workspace_commenter(v_team) then
    raise exception 'KG failed: editor not recognized by is_workspace_commenter';
  end if;
  if public.workspace_role(v_team) <> 'editor' then
    raise exception 'KG failed: editor role lookup returned %', public.workspace_role(v_team);
  end if;
  select count(*) into v_count from public.workspaces;
  if v_count <> 2 then
    raise exception 'KG failed: Bob should see 2 workspaces, saw %', v_count;
  end if;
  select count(*) into v_count from public.workspaces where id = v_ws;
  if v_count <> 0 then
    raise exception 'KG failed: Bob can read Alice''s personal workspace';
  end if;
  select count(*) into v_count from public.workspace_members
   where workspace_id = v_team and user_id = v_bob;
  if v_count <> 1 then
    raise exception 'KG failed: member cannot select own membership';
  end if;
  update public.workspaces set name = 'Bob Hack' where id = v_team;
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'KG failed: non-owner updated workspace';
  end if;
  begin
    insert into public.workspace_members (workspace_id, user_id, role)
    values (v_team, 'd4444444-4444-4444-4444-444444444444', 'editor');
    raise exception 'KG failed: non-owner inserted member';
  exception when insufficient_privilege then
    null;
  end;
  begin
    delete from public.workspace_members where workspace_id = v_team
      and user_id = 'a1111111-1111-1111-1111-111111111111';
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      raise exception 'KG failed: non-owner deleted owner membership';
    end if;
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Hosted mode + entitlements + seed data
-- ---------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
update public.billing_settings set hosted_mode = true where id = true;

insert into public.user_entitlements
  (user_id, tier, status, current_period_end, grace_until, canceled_at, updated_at)
values
  ('a1111111-1111-1111-1111-111111111111', 'ask', 'active', now() + interval '20 days', null, null, now()),
  ('b2222222-2222-2222-2222-222222222222', 'ask', 'active', now() + interval '20 days', null, null, now()),
  ('c3333333-3333-3333-3333-333333333333', 'sync', 'active', now() + interval '20 days', null, null, now()),
  ('e5555555-5555-5555-5555-555555555555', 'ask', 'past_due', now() - interval '1 day', now() + interval '3 days', null, now()),
  ('f6666666-6666-6666-6666-666666666666', 'ask', 'past_due', now() - interval '8 days', now() - interval '2 days', null, now()),
  ('77777777-7777-7777-7777-777777777777', 'ask', 'cancelled', now() - interval '40 days', null, now() - interval '40 days', now()),
  ('88888888-8888-8888-8888-888888888888', 'ask', 'expired', now() - interval '5 days', null, null, now());

-- Alice's seeded sync docs (beta is pdf for filter tests).
insert into public.synced_documents
  (workspace_id, document_hash, user_id, format, title, author, tags, content)
values
  (:'alice_ws'::uuid, 'doc-alpha', 'a1111111-1111-1111-1111-111111111111', 'markdown',
   'Alpha Book', 'Author A', array['philosophy','light'], '# Alpha'),
  (:'alice_ws'::uuid, 'doc-beta', 'a1111111-1111-1111-1111-111111111111', 'pdf',
   'Beta Book', 'Author B', array['science'], null);

insert into public.synced_index_meta
  (workspace_id, user_id, embedding_model, embedding_dim, status, document_count, chunk_count)
values (:'alice_ws'::uuid, 'a1111111-1111-1111-1111-111111111111', 'test-embed', 1536, 'ready', 2, 4);

insert into public.synced_documents
  (workspace_id, document_hash, user_id, format, title)
values
  (:'bob_ws'::uuid, 'doc-bob', 'b2222222-2222-2222-2222-222222222222', 'markdown', 'Bob Book'),
  (:'carol_ws'::uuid, 'doc-carol', 'c3333333-3333-3333-3333-333333333333', 'markdown', 'Carol Book'),
  (:'dave_ws'::uuid, 'doc-dave', 'd4444444-4444-4444-4444-444444444444', 'markdown', 'Dave Book'),
  (:'erin_ws'::uuid, 'doc-erin', 'e5555555-5555-5555-5555-555555555555', 'markdown', 'Erin Book'),
  (:'frank_ws'::uuid, 'doc-frank', 'f6666666-6666-6666-6666-666666666666', 'markdown', 'Frank Book'),
  (:'grace_ws'::uuid, 'doc-grace', '77777777-7777-7777-7777-777777777777', 'markdown', 'Grace Book'),
  (:'heidi_ws'::uuid, 'doc-heidi', '88888888-8888-8888-8888-888888888888', 'markdown', 'Heidi Book');

-- KG documents.
insert into public.kg_documents
  (workspace_id, document_hash, format, title, author, tags, content_hash,
   enabled, consented_at, status, chunk_count, indexed_at)
values
  (:'alice_ws'::uuid, 'doc-alpha', 'markdown', 'Alpha Book', 'Author A',
   array['philosophy','light'], 'content-alpha', true, now(), 'indexed', 3, now()),
  (:'alice_ws'::uuid, 'doc-beta', 'pdf', 'Beta Book', 'Author B',
   array['science'], 'content-beta', true, now(), 'indexed', 1, now()),
  (:'alice_ws'::uuid, 'doc-disabled', 'markdown', 'Disabled Book', 'Author D',
   '{}', 'content-disabled', false, null, 'indexed', 1, now()),
  (:'bob_ws'::uuid, 'doc-bob', 'markdown', 'Bob Book', 'Author B',
   '{}', 'content-bob', true, now(), 'indexed', 1, now()),
  (:'carol_ws'::uuid, 'doc-carol', 'markdown', 'Carol Book', 'Author C',
   '{}', 'content-carol', true, now(), 'indexed', 1, now()),
  (:'erin_ws'::uuid, 'doc-erin', 'markdown', 'Erin Book', 'Author E',
   '{}', 'content-erin', true, now(), 'indexed', 1, now()),
  (:'grace_ws'::uuid, 'doc-grace', 'markdown', 'Grace Book', 'Author G',
   '{}', 'content-grace', true, now(), 'indexed', 1, now());

insert into public.kg_chunks
  (id, workspace_id, document_hash, chunk_index, content, content_hash,
   token_count, embedding, chapter_id, chapter_title, paragraph_id, block_id,
   page_start, page_end, section, anchor)
values
  ('10000000-0000-0000-0000-000000000001', :'alice_ws'::uuid, 'doc-alpha', 0,
   'The quiet margin reveals morning light across the page.', 'alpha-c1', 9,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   'c1', 'Light on Paper', 'p1', 'b1', 12, 12, 'Light',
   '{"page":12,"chapterId":"c1","paragraphId":"p1"}'::jsonb),
  ('10000000-0000-0000-0000-000000000002', :'alice_ws'::uuid, 'doc-alpha', 1,
   'Shelves and geometry describe a library at dawn.', 'alpha-c2', 8,
   ('[' || '0,1' || repeat(',0', 1534) || ']')::vector(1536),
   'c2', 'Shelves', 'p2', 'b2', 40, 40, 'Shelves',
   '{"page":40,"chapterId":"c2","paragraphId":"p2"}'::jsonb),
  ('10000000-0000-0000-0000-000000000003', :'alice_ws'::uuid, 'doc-alpha', 2,
   'A hidden margin note about the lantern.', 'alpha-c3', 7,
   ('[' || '0,0,1' || repeat(',0', 1533) || ']')::vector(1536),
   'c3', 'Lantern', 'p3', 'b3', 55, 55, 'Lantern',
   '{"page":55,"chapterId":"c3","paragraphId":"p3"}'::jsonb),
  ('10000000-0000-0000-0000-000000000004', :'alice_ws'::uuid, 'doc-beta', 0,
   'Beta discusses quiet margins and the lantern light.', 'beta-c1', 8,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   'b1', 'Beta Chapter', 'p1', 'b1', 5, 5, 'Beta',
   '{"page":5,"chapterId":"b1","paragraphId":"p1"}'::jsonb),
  ('10000000-0000-0000-0000-000000000005', :'alice_ws'::uuid, 'doc-disabled', 0,
   'quiet margin secret hidden passage', 'hidden-c1', 5,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   'h1', 'Hidden', 'p1', 'b1', 1, 1, 'Hidden', '{}'::jsonb),
  ('20000000-0000-0000-0000-000000000001', :'bob_ws'::uuid, 'doc-bob', 0,
   'quiet margin morning light from Bob.', 'bob-c1', 7,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   'c1', 'Bob Chapter', 'p1', 'b1', 7, 7, 'Bob', '{}'::jsonb),
  ('30000000-0000-0000-0000-000000000001', :'carol_ws'::uuid, 'doc-carol', 0,
   'quiet margin carol.', 'carol-c1', 4,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   'c1', 'Carol Chapter', 'p1', 'b1', 3, 3, 'Carol', '{}'::jsonb),
  ('40000000-0000-0000-0000-000000000001', :'erin_ws'::uuid, 'doc-erin', 0,
   'quiet margin erin.', 'erin-c1', 4,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   'c1', 'Erin Chapter', 'p1', 'b1', 4, 4, 'Erin', '{}'::jsonb),
  ('50000000-0000-0000-0000-000000000001', :'grace_ws'::uuid, 'doc-grace', 0,
   'quiet margin grace.', 'grace-c1', 4,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   'c1', 'Grace Chapter', 'p1', 'b1', 4, 4, 'Grace', '{}'::jsonb);

-- Entities, relations, mentions, evidence, communities in Alice's workspace.
insert into public.kg_entities
  (id, workspace_id, normalized_name, display_name, kind, aliases, mention_count)
values
  ('60000000-0000-0000-0000-000000000001', :'alice_ws'::uuid, 'lantern', 'Lantern', 'object',
   array['lamp','beacon'], 1),
  ('60000000-0000-0000-0000-000000000002', :'alice_ws'::uuid, 'archive', 'The Archive', 'place',
   array['library'], 1),
  ('60000000-0000-0000-0000-000000000003', :'alice_ws'::uuid, 'dawn', 'Dawn', 'concept',
   array['sunrise'], 1),
  ('90000000-0000-0000-0000-000000000001', :'bob_ws'::uuid, 'bobonly', 'Bob Only', 'concept',
   '{}', 0),
  ('e0000000-0000-0000-0000-000000000001', :'grace_ws'::uuid, 'graceonly', 'Grace Only', 'concept',
   '{}', 0);

insert into public.kg_relations
  (id, workspace_id, from_entity_id, to_entity_id, kind, weight, evidence)
values
  ('70000000-0000-0000-0000-000000000001', :'alice_ws'::uuid,
   '60000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000002',
   'part_of', 2.0,
   '[{"documentHash":"doc-beta","chunkId":"10000000-0000-0000-0000-000000000004"}]'::jsonb),
  ('70000000-0000-0000-0000-000000000002', :'alice_ws'::uuid,
   '60000000-0000-0000-0000-000000000002', '60000000-0000-0000-0000-000000000003',
   'related_to', 1.0,
   '[{"documentHash":"doc-alpha","chunkId":"10000000-0000-0000-0000-000000000002"}]'::jsonb);

insert into public.kg_entity_mentions
  (workspace_id, chunk_id, entity_id, document_hash, snippet, anchor)
values
  (:'alice_ws'::uuid, '10000000-0000-0000-0000-000000000003',
   '60000000-0000-0000-0000-000000000001', 'doc-alpha',
   'A hidden margin note about the lantern.', '{"page":55}'::jsonb),
  (:'alice_ws'::uuid, '10000000-0000-0000-0000-000000000004',
   '60000000-0000-0000-0000-000000000002', 'doc-beta',
   'Beta discusses quiet margins and the lantern light.', '{"page":5}'::jsonb),
  (:'alice_ws'::uuid, '10000000-0000-0000-0000-000000000002',
   '60000000-0000-0000-0000-000000000003', 'doc-alpha',
   'Shelves and geometry describe a library at dawn.', '{"page":40}'::jsonb);

insert into public.kg_evidence
  (workspace_id, chunk_id, entity_id, relation_id, document_hash, snippet, anchor)
values
  (:'alice_ws'::uuid, '10000000-0000-0000-0000-000000000004', null,
   '70000000-0000-0000-0000-000000000001', 'doc-beta',
   'Beta discusses quiet margins and the lantern light.', '{"page":5}'::jsonb),
  (:'alice_ws'::uuid, '10000000-0000-0000-0000-000000000002', null,
   '70000000-0000-0000-0000-000000000002', 'doc-alpha',
   'Shelves and geometry describe a library at dawn.', '{"page":40}'::jsonb);

insert into public.kg_communities
  (id, workspace_id, level, key, title, summary, member_count, model, model_version)
values
  ('80000000-0000-0000-0000-000000000001', :'alice_ws'::uuid, 0,
   'lantern-cluster', 'Lantern Themes',
   'A community about lanterns, archives, and quiet morning light.',
   4, 'test-model', 'v1');

insert into public.kg_community_members
  (workspace_id, community_id, entity_id, chunk_id, weight)
values
  (:'alice_ws'::uuid, '80000000-0000-0000-0000-000000000001',
   '60000000-0000-0000-0000-000000000001', null, 1),
  (:'alice_ws'::uuid, '80000000-0000-0000-0000-000000000001',
   '60000000-0000-0000-0000-000000000002', null, 1),
  (:'alice_ws'::uuid, '80000000-0000-0000-0000-000000000001',
   '60000000-0000-0000-0000-000000000003', null, 1),
  (:'alice_ws'::uuid, '80000000-0000-0000-0000-000000000001',
   null, '10000000-0000-0000-0000-000000000004', 1);

insert into public.kg_index_meta
  (workspace_id, embedding_model, embedding_dim, extraction_model, community_model,
   status, document_count, chunk_count, entity_count, relation_count, community_count, built_at)
values
  (:'alice_ws'::uuid, 'test-embed', 1536, 'test-extract', 'test-model',
   'ready', 3, 5, 3, 2, 1, now());

insert into public.kg_usage
  (user_id, workspace_id, period_start, questions_count, retrieve_count, ingest_count)
values
  ('a1111111-1111-1111-1111-111111111111', :'alice_ws'::uuid, '2026-12-01', 2, 1, 1),
  ('77777777-7777-7777-7777-777777777777', :'grace_ws'::uuid, '2026-12-01', 1, 0, 0);

insert into public.kg_rate_limits (user_id, workspace_id, action, window_start, count)
values
  ('77777777-7777-7777-7777-777777777777', :'grace_ws'::uuid, 'ask',
   '2026-12-01T00:00:00Z'::timestamptz, 1);

-- ---------------------------------------------------------------------------
-- Authenticated entitlement gating + cross-workspace isolation
-- ---------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

do $$
declare
  v_count int;
  v_rows int;
  v_first text;
  v_ws uuid;
  v_bob_ws uuid;
  v_bob uuid := 'b2222222-2222-2222-2222-222222222222';
begin
  select id into v_ws from public.workspaces
   where owner_id = 'a1111111-1111-1111-1111-111111111111'
     and id <> 'aaaaaaaa-0000-0000-0000-000000000001';
  select id into v_bob_ws from public.workspaces where owner_id = v_bob;

  if not public.has_sync_access() or not public.has_ask_access() then
    raise exception 'KG failed: active ask user helper flags wrong';
  end if;

  -- kg_documents is member+ask gated (disabled docs remain listable); chunks
  -- and all retrieval signals hide disabled documents.
  select count(*) into v_count from public.kg_documents;
  if v_count <> 3 then
    raise exception 'KG failed: Alice should see 3 kg_documents, saw %', v_count;
  end if;
  select count(*) into v_count from public.kg_documents where document_hash = 'doc-disabled';
  if v_count <> 1 then
    raise exception 'KG failed: Alice should see her disabled kg_document row';
  end if;
  select count(*) into v_count from public.kg_chunks;
  if v_count <> 4 then
    raise exception 'KG failed: Alice should see 4 kg_chunks, saw %', v_count;
  end if;
  select count(*) into v_count from public.kg_chunks
   where document_hash = 'doc-disabled' or id = '10000000-0000-0000-0000-000000000005';
  if v_count <> 0 then
    raise exception 'KG failed: disabled/bob chunk leaked to Alice';
  end if;
  select count(*) into v_count from public.kg_entities;
  if v_count <> 3 then
    raise exception 'KG failed: Alice should see 3 entities, saw %', v_count;
  end if;
  select count(*) into v_count from public.kg_relations;
  if v_count <> 2 then
    raise exception 'KG failed: Alice should see 2 relations, saw %', v_count;
  end if;
  select count(*) into v_count from public.kg_entity_mentions;
  if v_count <> 3 then
    raise exception 'KG failed: Alice should see 3 mentions, saw %', v_count;
  end if;
  select count(*) into v_count from public.kg_evidence;
  if v_count <> 2 then
    raise exception 'KG failed: Alice should see 2 evidence rows, saw %', v_count;
  end if;
  select count(*) into v_count from public.kg_communities;
  if v_count <> 1 then
    raise exception 'KG failed: Alice should see 1 community, saw %', v_count;
  end if;
  select count(*) into v_count from public.kg_community_members;
  if v_count <> 4 then
    raise exception 'KG failed: Alice should see 4 community members, saw %', v_count;
  end if;
  select count(*) into v_count from public.kg_index_meta;
  if v_count <> 1 then
    raise exception 'KG failed: Alice should see her kg_index_meta';
  end if;
  select count(*) into v_count from public.kg_usage;
  if v_count <> 1 then
    raise exception 'KG failed: Alice should see only her kg_usage row, saw %', v_count;
  end if;
  begin
    perform 1 from public.kg_rate_limits;
    raise exception 'KG failed: client read kg_rate_limits';
  exception when insufficient_privilege then
    null;
  end;

  -- Wrapper RPCs use auth.uid and ignore foreign workspaces.
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'quiet margin morning light', null, 'local', 12);
  if v_count < 1 then
    raise exception 'KG failed: Alice hybrid candidates returned no rows';
  end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'quiet margin morning light', null, 'local', 12)
   where document_hash in ('doc-disabled', 'doc-bob') or chunk_id = '20000000-0000-0000-0000-000000000001';
  if v_count <> 0 then
    raise exception 'KG failed: Alice wrapper leaked disabled/foreign chunks';
  end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_bob_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 0 then
    raise exception 'KG failed: Alice read Bob workspace via wrapper';
  end if;
  select count(*) into v_count
    from public.kg_community_summaries(v_ws, 'lantern', 5);
  if v_count <> 1 then
    raise exception 'KG failed: Alice community summaries did not return her community';
  end if;
  select count(*) into v_count
    from public.kg_community_summaries(v_bob_ws, 'lantern', 5);
  if v_count <> 0 then
    raise exception 'KG failed: Alice read Bob community summaries';
  end if;

  -- Clients cannot write any KG table.
  begin
    insert into public.kg_documents (workspace_id, document_hash, format)
    values (v_ws, 'client-doc', 'markdown');
    raise exception 'KG failed: client inserted kg_documents';
  exception when insufficient_privilege then null; end;
  begin
    update public.kg_documents set title = 'hack';
    raise exception 'KG failed: client updated kg_documents';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.kg_documents;
    raise exception 'KG failed: client deleted kg_documents';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.kg_chunks (workspace_id, document_hash, content_hash, content)
    values (v_ws, 'doc-alpha', 'hack', 'hack');
    raise exception 'KG failed: client inserted kg_chunks';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.kg_entities (workspace_id, normalized_name)
    values (v_ws, 'cliententity');
    raise exception 'KG failed: client inserted kg_entities';
  exception when insufficient_privilege then null; end;
  begin
    update public.kg_entities set display_name = 'hack';
    raise exception 'KG failed: client updated kg_entities';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.kg_relations (workspace_id, from_entity_id, to_entity_id, kind)
    values (v_ws, '60000000-0000-0000-0000-000000000001',
            '60000000-0000-0000-0000-000000000002', 'hack');
    raise exception 'KG failed: client inserted kg_relations';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.kg_entity_mentions (workspace_id, chunk_id, entity_id, document_hash)
    values (v_ws, '10000000-0000-0000-0000-000000000001',
            '60000000-0000-0000-0000-000000000001', 'doc-alpha');
    raise exception 'KG failed: client inserted kg_entity_mentions';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.kg_evidence (workspace_id, chunk_id, relation_id)
    values (v_ws, '10000000-0000-0000-0000-000000000001',
            '70000000-0000-0000-0000-000000000001');
    raise exception 'KG failed: client inserted kg_evidence';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.kg_communities (workspace_id, key)
    values (v_ws, 'client-key');
    raise exception 'KG failed: client inserted kg_communities';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.kg_community_members (workspace_id, community_id, entity_id)
    values (v_ws, '80000000-0000-0000-0000-000000000001',
            '60000000-0000-0000-0000-000000000001');
    raise exception 'KG failed: client inserted kg_community_members';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.kg_usage (user_id, workspace_id, period_start)
    values ('a1111111-1111-1111-1111-111111111111', v_ws, '2030-01-01');
    raise exception 'KG failed: client inserted kg_usage';
  exception when insufficient_privilege then null; end;
  begin
    update public.kg_usage set questions_count = 999;
    raise exception 'KG failed: client updated kg_usage';
  exception when insufficient_privilege then null; end;

  -- Service-only RPCs are not executable by clients.
  begin
    perform * from public.kg_hybrid_candidates_for_user(
      'a1111111-1111-1111-1111-111111111111', v_ws, 'quiet margin');
    raise exception 'KG failed: client executed kg_hybrid_candidates_for_user';
  exception when insufficient_privilege then null; end;
  begin
    perform * from public.kg_community_summaries_for_user(
      'a1111111-1111-1111-1111-111111111111', v_ws, 'lantern');
    raise exception 'KG failed: client executed kg_community_summaries_for_user';
  exception when insufficient_privilege then null; end;
  begin
    perform public.kg_consume_question(
      'a1111111-1111-1111-1111-111111111111', v_ws, '2027-01-01', 5);
    raise exception 'KG failed: client executed kg_consume_question';
  exception when insufficient_privilege then null; end;
  begin
    perform public.kg_note_retrieval(
      'a1111111-1111-1111-1111-111111111111', v_ws, '2027-01-01');
    raise exception 'KG failed: client executed kg_note_retrieval';
  exception when insufficient_privilege then null; end;
  begin
    perform public.kg_note_ingestion(
      'a1111111-1111-1111-1111-111111111111', v_ws, '2027-01-01');
    raise exception 'KG failed: client executed kg_note_ingestion';
  exception when insufficient_privilege then null; end;
  begin
    perform public.kg_check_rate(
      'a1111111-1111-1111-1111-111111111111', v_ws, 'ask', 60, 5, now());
    raise exception 'KG failed: client executed kg_check_rate';
  exception when insufficient_privilege then null; end;
  begin
    perform public.kg_prune_workspace(v_ws);
    raise exception 'KG failed: client executed kg_prune_workspace';
  exception when insufficient_privilege then null; end;
  begin
    perform public.kg_remove_document(v_ws, 'doc-alpha');
    raise exception 'KG failed: client executed kg_remove_document';
  exception when insufficient_privilege then null; end;

  -- Client sync writes: own rows allowed, forged user_id or foreign workspace denied.
  insert into public.synced_documents
    (workspace_id, document_hash, user_id, format, title)
  values (v_ws, 'client-sync', 'a1111111-1111-1111-1111-111111111111', 'markdown', 'Client');
  update public.synced_documents set title = 'Client Updated'
   where workspace_id = v_ws and document_hash = 'client-sync';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'KG failed: client could not update own synced row';
  end if;
  delete from public.synced_documents
   where workspace_id = v_ws and document_hash = 'client-sync';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'KG failed: client could not delete own synced row';
  end if;
  insert into public.synced_annotations
    (workspace_id, id, user_id, document_hash, kind, color)
  values (v_ws, 'client-ann', 'a1111111-1111-1111-1111-111111111111', 'doc-alpha', 'highlight', 'yellow');
  delete from public.synced_annotations
   where workspace_id = v_ws and id = 'client-ann';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'KG failed: client annotation write failed';
  end if;
  begin
    insert into public.synced_documents
      (workspace_id, document_hash, user_id, format, title)
    values (v_ws, 'forged-user', v_bob, 'markdown', 'Forged');
    raise exception 'KG failed: client inserted synced row with another user_id';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.synced_documents
      (workspace_id, document_hash, user_id, format, title)
    values (v_bob_ws, 'foreign-ws', 'a1111111-1111-1111-1111-111111111111', 'markdown', 'Foreign');
    raise exception 'KG failed: client inserted into foreign workspace';
  exception when insufficient_privilege then null; end;
end;
$$;

-- Carol: Sync tier sees sync rows, never KG rows/RPCs.
select set_config('request.jwt.claim.sub', 'c3333333-3333-3333-3333-333333333333', true);
select set_config('request.jwt.claims',
  '{"sub":"c3333333-3333-3333-3333-333333333333","role":"authenticated"}', true);
do $$
declare
  v_count int;
  v_ws uuid;
begin
  if not public.has_sync_access() or public.has_ask_access() then
    raise exception 'KG failed: sync user helper flags wrong';
  end if;
  select id into v_ws from public.workspaces
   where owner_id = 'c3333333-3333-3333-3333-333333333333';
  select count(*) into v_count from public.synced_documents;
  if v_count <> 1 then
    raise exception 'KG failed: sync user should see 1 synced doc, saw %', v_count;
  end if;
  insert into public.synced_documents
    (workspace_id, document_hash, user_id, format, title)
  values (v_ws, 'carol-write', 'c3333333-3333-3333-3333-333333333333', 'markdown', 'Carol Write');
  delete from public.synced_documents
   where workspace_id = v_ws and document_hash = 'carol-write';
  select count(*) into v_count from public.kg_documents;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_documents'; end if;
  select count(*) into v_count from public.kg_chunks;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_chunks'; end if;
  select count(*) into v_count from public.kg_entities;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_entities'; end if;
  select count(*) into v_count from public.kg_relations;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_relations'; end if;
  select count(*) into v_count from public.kg_entity_mentions;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_entity_mentions'; end if;
  select count(*) into v_count from public.kg_evidence;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_evidence'; end if;
  select count(*) into v_count from public.kg_communities;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_communities'; end if;
  select count(*) into v_count from public.kg_community_members;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_community_members'; end if;
  select count(*) into v_count from public.kg_index_meta;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_index_meta'; end if;
  select count(*) into v_count from public.kg_usage;
  if v_count <> 0 then raise exception 'KG failed: sync user read kg_usage'; end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 0 then raise exception 'KG failed: sync user got hybrid candidates'; end if;
  select count(*) into v_count
    from public.kg_community_summaries(v_ws, 'carol', 5);
  if v_count <> 0 then raise exception 'KG failed: sync user got community summaries'; end if;
end;
$$;

-- Dave: free tier denied sync + KG.
select set_config('request.jwt.claim.sub', 'd4444444-4444-4444-4444-444444444444', true);
select set_config('request.jwt.claims',
  '{"sub":"d4444444-4444-4444-4444-444444444444","role":"authenticated"}', true);
do $$
declare
  v_count int;
  v_rows int;
  v_ws uuid;
begin
  if public.has_sync_access() or public.has_ask_access() then
    raise exception 'KG failed: free user helper flags wrong';
  end if;
  select id into v_ws from public.workspaces
   where owner_id = 'd4444444-4444-4444-4444-444444444444';
  select count(*) into v_count from public.synced_documents;
  if v_count <> 0 then raise exception 'KG failed: free user read synced_documents'; end if;
  update public.synced_documents set title = 'hack';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then raise exception 'KG failed: free user updated synced_documents'; end if;
  delete from public.synced_documents;
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then raise exception 'KG failed: free user deleted synced_documents'; end if;
  begin
    insert into public.synced_documents
      (workspace_id, document_hash, user_id, format, title)
    values (v_ws, 'dave-write', 'd4444444-4444-4444-4444-444444444444', 'markdown', 'Dave');
    raise exception 'KG failed: free user inserted synced_documents';
  exception when insufficient_privilege then null; end;
  select count(*) into v_count from public.kg_documents;
  if v_count <> 0 then raise exception 'KG failed: free user read kg_documents'; end if;
  select count(*) into v_count from public.kg_chunks;
  if v_count <> 0 then raise exception 'KG failed: free user read kg_chunks'; end if;
  select count(*) into v_count from public.kg_usage;
  if v_count <> 0 then raise exception 'KG failed: free user read kg_usage'; end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 0 then raise exception 'KG failed: free user got hybrid candidates'; end if;
end;
$$;

-- Erin: past_due inside grace keeps sync + ask access.
select set_config('request.jwt.claim.sub', 'e5555555-5555-5555-5555-555555555555', true);
select set_config('request.jwt.claims',
  '{"sub":"e5555555-5555-5555-5555-555555555555","role":"authenticated"}', true);
do $$
declare
  v_count int;
  v_ws uuid;
begin
  if not public.has_sync_access() or not public.has_ask_access() then
    raise exception 'KG failed: past_due grace user lost access';
  end if;
  select id into v_ws from public.workspaces
   where owner_id = 'e5555555-5555-5555-5555-555555555555';
  select count(*) into v_count from public.synced_documents;
  if v_count <> 1 then raise exception 'KG failed: grace user cannot read synced doc'; end if;
  select count(*) into v_count from public.kg_documents;
  if v_count <> 1 then raise exception 'KG failed: grace user cannot read kg_documents'; end if;
  select count(*) into v_count from public.kg_chunks;
  if v_count <> 1 then raise exception 'KG failed: grace user cannot read kg_chunks'; end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 1 then raise exception 'KG failed: grace user hybrid search failed'; end if;
end;
$$;

-- Frank: past_due with expired grace denied.
select set_config('request.jwt.claim.sub', 'f6666666-6666-6666-6666-666666666666', true);
select set_config('request.jwt.claims',
  '{"sub":"f6666666-6666-6666-6666-666666666666","role":"authenticated"}', true);
do $$
declare
  v_count int;
  v_ws uuid;
begin
  if public.has_sync_access() or public.has_ask_access() then
    raise exception 'KG failed: grace-expired user has access';
  end if;
  select id into v_ws from public.workspaces
   where owner_id = 'f6666666-6666-6666-6666-666666666666';
  select count(*) into v_count from public.synced_documents;
  if v_count <> 0 then raise exception 'KG failed: grace-expired user read synced_documents'; end if;
  select count(*) into v_count from public.kg_documents;
  if v_count <> 0 then raise exception 'KG failed: grace-expired user read kg_documents'; end if;
  begin
    insert into public.synced_documents
      (workspace_id, document_hash, user_id, format, title)
    values (v_ws, 'frank-write', 'f6666666-6666-6666-6666-666666666666', 'markdown', 'Frank');
    raise exception 'KG failed: grace-expired user inserted synced_documents';
  exception when insufficient_privilege then null; end;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 0 then raise exception 'KG failed: grace-expired user got candidates'; end if;
end;
$$;

-- Grace: cancelled denied immediately.
select set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', true);
select set_config('request.jwt.claims',
  '{"sub":"77777777-7777-7777-7777-777777777777","role":"authenticated"}', true);
do $$
declare
  v_count int;
  v_ws uuid;
begin
  if public.has_sync_access() or public.has_ask_access() then
    raise exception 'KG failed: cancelled user has access';
  end if;
  select id into v_ws from public.workspaces
   where owner_id = '77777777-7777-7777-7777-777777777777';
  select count(*) into v_count from public.synced_documents;
  if v_count <> 0 then raise exception 'KG failed: cancelled user read synced_documents'; end if;
  select count(*) into v_count from public.kg_documents;
  if v_count <> 0 then raise exception 'KG failed: cancelled user read kg_documents'; end if;
  select count(*) into v_count from public.kg_chunks;
  if v_count <> 0 then raise exception 'KG failed: cancelled user read kg_chunks'; end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 0 then raise exception 'KG failed: cancelled user got candidates'; end if;
end;
$$;

-- Heidi: expired denied.
select set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', true);
select set_config('request.jwt.claims',
  '{"sub":"88888888-8888-8888-8888-888888888888","role":"authenticated"}', true);
do $$
declare
  v_count int;
begin
  if public.has_sync_access() or public.has_ask_access() then
    raise exception 'KG failed: expired user has access';
  end if;
  select count(*) into v_count from public.synced_documents;
  if v_count <> 0 then raise exception 'KG failed: expired user read synced_documents'; end if;
  select count(*) into v_count from public.kg_documents;
  if v_count <> 0 then raise exception 'KG failed: expired user read kg_documents'; end if;
end;
$$;

-- Bob: active ask user only sees his own workspace.
select set_config('request.jwt.claim.sub', 'b2222222-2222-2222-2222-222222222222', true);
select set_config('request.jwt.claims',
  '{"sub":"b2222222-2222-2222-2222-222222222222","role":"authenticated"}', true);
do $$
declare
  v_count int;
  v_ws uuid;
  v_alice_ws uuid;
begin
  select id into v_ws from public.workspaces
   where owner_id = 'b2222222-2222-2222-2222-222222222222';
  select id into v_alice_ws from public.workspaces
   where owner_id = 'a1111111-1111-1111-1111-111111111111'
     and id <> 'aaaaaaaa-0000-0000-0000-000000000001';
  select count(*) into v_count from public.kg_documents;
  if v_count <> 1 then raise exception 'KG failed: Bob should see 1 kg doc, saw %', v_count; end if;
  select count(*) into v_count from public.kg_documents where document_hash = 'doc-alpha';
  if v_count <> 0 then raise exception 'KG failed: Bob read Alice kg doc'; end if;
  select count(*) into v_count from public.kg_chunks;
  if v_count <> 1 then raise exception 'KG failed: Bob should see 1 chunk, saw %', v_count; end if;
  select count(*) into v_count from public.kg_entities;
  if v_count <> 1 then raise exception 'KG failed: Bob should see 1 entity, saw %', v_count; end if;
  select count(*) into v_count from public.synced_documents;
  if v_count <> 1 then raise exception 'KG failed: Bob should see 1 synced doc, saw %', v_count; end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 1 then raise exception 'KG failed: Bob own hybrid search failed'; end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_alice_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 0 then raise exception 'KG failed: Bob queried Alice workspace'; end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Service-role hybrid ranking (lexical, vector, graph, community)
-- ---------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
set local role service_role;

do $$
declare
  v_alice uuid := 'a1111111-1111-1111-1111-111111111111';
  v_bob uuid := 'b2222222-2222-2222-2222-222222222222';
  v_ws uuid;
  v_bob_ws uuid;
  v_team uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  v_count int;
  v_first text;
  v_row record;
  v_result jsonb;
  v_int int;
  v_bool boolean;
  v_me boolean;
  v_gp boolean;
  v_bad text;
begin
  select id into v_ws from public.workspaces
   where owner_id = v_alice and id <> v_team;
  select id into v_bob_ws from public.workspaces where owner_id = v_bob;

  -- Membership is enforced for explicit _for_user calls.
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(v_alice, v_bob_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 0 then
    raise exception 'KG failed: _for_user allowed non-member workspace';
  end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(v_bob, v_bob_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 1 then
    raise exception 'KG failed: _for_user Bob workspace returned % rows', v_count;
  end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'quiet margin', null, 'local', 12);
  if v_count <> 0 then
    raise exception 'KG failed: service wrapper without auth.uid returned rows';
  end if;

  -- Lexical query (plainto_tsquery AND semantics): only alpha-c1 has all
  -- tokens; local mode has no community signal.
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, 'quiet margin morning light', null, 'local', 12);
  if v_count <> 1 then
    raise exception 'KG failed: lexical query expected 1 hit, saw %', v_count;
  end if;
  select * into v_row
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, 'quiet margin morning light', null, 'local', 12)
    limit 1;
  if v_row.content_hash <> 'alpha-c1'
     or v_row.lexical_rank <> 1
     or v_row.lexical_score <= 0
     or v_row.vector_rank is not null
     or v_row.graph_rank is not null
     or v_row.community_rank is not null
     or v_row.community_id is not null then
    raise exception 'KG failed: lexical top row wrong: %', v_row;
  end if;

  -- Vector query: coordinate-2 embedding ranks alpha-c2 first (all embedded
  -- visible chunks receive a vector score/rank).
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, '', ('[' || '0,1' || repeat(',0', 1534) || ']'), 'local', 12);
  if v_count <> 4 then
    raise exception 'KG failed: vector query expected 4 hits, saw %', v_count;
  end if;
  select * into v_row
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, '', ('[' || '0,1' || repeat(',0', 1534) || ']'), 'local', 12)
    limit 1;
  if v_row.content_hash <> 'alpha-c2' or v_row.vector_rank <> 1 or v_row.vector_score <= 0.99 then
    raise exception 'KG failed: vector top row wrong: %', v_row;
  end if;

  -- Graph query via alias "lamp" (no lexical/vector match): 2-hop walk.
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(v_alice, v_ws, 'lamp', null, 'local', 12);
  if v_count <> 3 then
    raise exception 'KG failed: graph alias query expected 3 hits, saw %', v_count;
  end if;
  select * into v_row
    from public.kg_hybrid_candidates_for_user(v_alice, v_ws, 'lamp', null, 'local', 12)
    limit 1;
  if v_row.content_hash <> 'beta-c1'
     or v_row.graph_rank <> 1
     or v_row.graph_score < 1.4
     or v_row.lexical_rank is not null
     or v_row.community_rank is not null then
    raise exception 'KG failed: graph top row wrong: %', v_row;
  end if;
  select exists (
    select 1 from jsonb_array_elements(v_row.matched_entities) e
    where e->>'name' = 'Lantern'
  ) into v_me;
  if not v_me then
    raise exception 'KG failed: matched_entities missing Lantern: %', v_row.matched_entities;
  end if;
  select exists (
    select 1 from jsonb_array_elements(v_row.matched_entities) e
    where e->>'name' = 'Dawn'
  ) into v_me;
  if not v_me then
    raise exception 'KG failed: 2-hop matched entity Dawn missing: %', v_row.matched_entities;
  end if;
  select exists (
    select 1 from jsonb_array_elements(v_row.graph_path) p
    where p->>'kind' = 'part_of'
  ) into v_gp;
  if not v_gp then
    raise exception 'KG failed: graph_path missing part_of: %', v_row.graph_path;
  end if;
  select exists (
    select 1 from jsonb_array_elements(v_row.graph_path) p
    where p->>'kind' = 'related_to'
  ) into v_gp;
  if not v_gp then
    raise exception 'KG failed: graph_path missing 2-hop related_to: %', v_row.graph_path;
  end if;

  -- Local mode excludes a query that only matches a community.
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(v_alice, v_ws, 'themes', null, 'local', 12);
  if v_count <> 0 then
    raise exception 'KG failed: local mode returned community-only hits';
  end if;

  -- Global community query returns community fields.
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(v_alice, v_ws, 'themes', null, 'global', 12);
  if v_count <> 3 then
    raise exception 'KG failed: global community query expected 3 hits, saw %', v_count;
  end if;
  select * into v_row
    from public.kg_hybrid_candidates_for_user(v_alice, v_ws, 'themes', null, 'global', 12)
    limit 1;
  if v_row.community_id is null
     or v_row.community_id <> '80000000-0000-0000-0000-000000000001'
     or v_row.community_title <> 'Lantern Themes'
     or v_row.community_summary is null
     or v_row.community_rank is null
     or v_row.community_score <= 0
     or v_row.graph_rank is not null
     or v_row.lexical_rank is not null then
    raise exception 'KG failed: global community top row wrong: %', v_row;
  end if;

  -- Auto mode behaves like global for community signal.
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(v_alice, v_ws, 'themes', null, 'auto', 12);
  if v_count <> 3 then
    raise exception 'KG failed: auto community query expected 3 hits, saw %', v_count;
  end if;

  -- Filters: format, tag, document hash.
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, 'quiet margin', null, 'local', 12, 'pdf', null, null);
  if v_count <> 1 then
    raise exception 'KG failed: format filter returned % rows', v_count;
  end if;
  select content_hash into v_first
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, 'quiet margin', null, 'local', 12, 'pdf', null, null)
    limit 1;
  if v_first <> 'beta-c1' then
    raise exception 'KG failed: format filter leaked %', v_first;
  end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, 'quiet margin', null, 'local', 12, null, 'science', null);
  if v_count <> 1 then
    raise exception 'KG failed: tag filter returned % rows', v_count;
  end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, 'quiet margin', null, 'local', 12, null, null,
      array['doc-alpha']);
  if v_count <> 1 then
    raise exception 'KG failed: document hash filter returned % rows', v_count;
  end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, 'quiet margin', null, 'local', 12, null, null,
      array['does-not-exist']);
  if v_count <> 0 then
    raise exception 'KG failed: unknown document hash filter returned rows';
  end if;

  -- Malicious query text + invalid embedding must not error or lose tables.
  v_bad := 'x''); DROP TABLE public.kg_documents; -- & | ! ( ) < > "' ||
           repeat(' a', 400);
  select count(*) into v_count
    from public.kg_hybrid_candidates_for_user(
      v_alice, v_ws, v_bad, 'not-a-vector', 'local', 12);
  if v_count <> 0 then
    raise exception 'KG failed: malicious query returned unexpected rows';
  end if;
  select count(*) into v_count from public.kg_documents where workspace_id = v_ws;
  if v_count < 1 then
    raise exception 'KG failed: malicious query damaged kg_documents';
  end if;

  -- Community summaries use query text.
  select count(*) into v_count
    from public.kg_community_summaries_for_user(v_alice, v_ws, 'lantern', 5);
  if v_count <> 1 then
    raise exception 'KG failed: summaries expected 1 row, saw %', v_count;
  end if;
  select count(*) into v_count
    from public.kg_community_summaries_for_user(v_alice, v_ws, 'zzzzunknown', 5);
  if v_count <> 0 then
    raise exception 'KG failed: summaries unknown query returned rows';
  end if;
  select count(*) into v_count
    from public.kg_community_summaries_for_user(v_alice, v_bob_ws, 'lantern', 5);
  if v_count <> 0 then
    raise exception 'KG failed: summaries crossed workspace membership';
  end if;

  -- -------------------------------------------------------------------------
  -- Quota + rate RPCs (service role only)
  -- -------------------------------------------------------------------------
  v_result := public.kg_consume_question(v_bob, v_bob_ws, '2027-01-01', 2);
  if (v_result->>'allowed')::boolean is not true
     or (v_result->>'used')::int <> 1
     or (v_result->>'remaining')::int <> 1
     or (v_result->>'limit')::int <> 2
     or (v_result->>'period_start') <> '2027-01-01'
     or (v_result->>'workspace_id') <> v_bob_ws::text then
    raise exception 'KG failed: quota consume 1 wrong: %', v_result;
  end if;
  v_result := public.kg_consume_question(v_bob, v_bob_ws, '2027-01-01', 2);
  if (v_result->>'allowed')::boolean is not true or (v_result->>'used')::int <> 2 then
    raise exception 'KG failed: quota consume 2 wrong: %', v_result;
  end if;
  v_result := public.kg_consume_question(v_bob, v_bob_ws, '2027-01-01', 2);
  if (v_result->>'allowed')::boolean is not false
     or (v_result->>'used')::int <> 2
     or (v_result->>'remaining')::int <> 0 then
    raise exception 'KG failed: quota consume 3 should deny: %', v_result;
  end if;
  select questions_count into v_count from public.kg_usage
   where user_id = v_bob and workspace_id = v_bob_ws and period_start = '2027-01-01';
  if v_count <> 2 then
    raise exception 'KG failed: denied quota call incremented to %', v_count;
  end if;
  v_result := public.kg_consume_question(v_bob, v_bob_ws, '2027-02-01', 0);
  if (v_result->>'allowed')::boolean is not false
     or (v_result->>'used')::int <> 0
     or (v_result->>'remaining')::int <> 0 then
    raise exception 'KG failed: zero quota should deny: %', v_result;
  end if;
  select count(*) into v_count from public.kg_usage
   where user_id = v_bob and workspace_id = v_bob_ws and period_start = '2027-02-01';
  if v_count <> 0 then
    raise exception 'KG failed: zero quota created a usage row';
  end if;
  -- Usage is keyed per workspace too.
  v_result := public.kg_consume_question(v_bob, v_team, '2027-01-01', 1);
  if (v_result->>'allowed')::boolean is not true or (v_result->>'used')::int <> 1 then
    raise exception 'KG failed: workspace-scoped quota wrong: %', v_result;
  end if;

  v_int := public.kg_note_retrieval(v_bob, v_bob_ws, '2027-01-01');
  if v_int <> 1 then raise exception 'KG failed: note_retrieval 1 wrong: %', v_int; end if;
  v_int := public.kg_note_retrieval(v_bob, v_bob_ws, '2027-01-01');
  if v_int <> 2 then raise exception 'KG failed: note_retrieval 2 wrong: %', v_int; end if;
  v_int := public.kg_note_ingestion(v_bob, v_bob_ws, '2027-01-01');
  if v_int <> 1 then raise exception 'KG failed: note_ingestion 1 wrong: %', v_int; end if;
  v_int := public.kg_note_ingestion(v_bob, v_bob_ws, '2027-01-01');
  if v_int <> 2 then raise exception 'KG failed: note_ingestion 2 wrong: %', v_int; end if;
  select questions_count, retrieve_count, ingest_count into v_count, v_int, v_result
    from public.kg_usage
   where user_id = v_bob and workspace_id = v_bob_ws and period_start = '2027-01-01';
  -- (v_result reused; fetch ingest separately for clarity)
  select ingest_count into v_count from public.kg_usage
   where user_id = v_bob and workspace_id = v_bob_ws and period_start = '2027-01-01';
  select count(*) into v_count from public.kg_usage
   where user_id = v_bob and workspace_id = v_bob_ws and period_start = '2027-01-01'
     and questions_count = 2 and retrieve_count = 2 and ingest_count = 2;
  if v_count <> 1 then
    raise exception 'KG failed: usage counters not tracked independently';
  end if;

  v_bool := public.kg_check_rate(v_bob, v_bob_ws, 'ask', 60, 2, '2026-12-21T12:00:05Z'::timestamptz);
  if not v_bool then raise exception 'KG failed: rate limit 1 denied'; end if;
  v_bool := public.kg_check_rate(v_bob, v_bob_ws, 'ask', 60, 2, '2026-12-21T12:00:20Z'::timestamptz);
  if not v_bool then raise exception 'KG failed: rate limit 2 denied'; end if;
  v_bool := public.kg_check_rate(v_bob, v_bob_ws, 'ask', 60, 2, '2026-12-21T12:00:55Z'::timestamptz);
  if v_bool then raise exception 'KG failed: rate limit 3 allowed'; end if;
  if public.kg_check_rate(v_bob, v_bob_ws, 'delete', 60, 2, now()) then
    raise exception 'KG failed: invalid rate action allowed';
  end if;
  if public.kg_check_rate(v_bob, v_bob_ws, 'ask', 60, 0, now()) then
    raise exception 'KG failed: zero rate limit allowed';
  end if;
  if not public.kg_check_rate(v_bob, v_bob_ws, 'remove', 60, 1, '2026-12-21T12:00:05Z'::timestamptz) then
    raise exception 'KG failed: remove action rejected';
  end if;
end;
$$;

-- Also verify authenticated wrapper exposes the same ranking for Alice.
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1111111-1111-1111-1111-111111111111', true);
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
do $$
declare
  v_ws uuid;
  v_bob_ws uuid;
  v_count int;
  v_first text;
begin
  select id into v_ws from public.workspaces
   where owner_id = 'a1111111-1111-1111-1111-111111111111'
     and id <> 'aaaaaaaa-0000-0000-0000-000000000001';
  select id into v_bob_ws from public.workspaces
   where owner_id = 'b2222222-2222-2222-2222-222222222222';
  select content_hash into v_first
    from public.kg_hybrid_candidates(v_ws, 'lamp', null, 'local', 12)
    limit 1;
  if v_first <> 'beta-c1' then
    raise exception 'KG failed: authenticated wrapper graph top was %', v_first;
  end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_ws, 'themes', null, 'global', 12);
  if v_count <> 3 then
    raise exception 'KG failed: authenticated wrapper global count %', v_count;
  end if;
  select count(*) into v_count
    from public.kg_hybrid_candidates(v_bob_ws, 'themes', null, 'global', 12);
  if v_count <> 0 then
    raise exception 'KG failed: authenticated wrapper crossed workspace';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Consent/removal cascades, prune/meta refresh, synced cleanup
-- ---------------------------------------------------------------------------

reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

-- Seed orphan graph rows that prune must remove, plus dedicated docs for
-- synced tombstone/delete cleanup.
insert into public.kg_entities
  (id, workspace_id, normalized_name, display_name, kind, aliases, mention_count)
values
  ('60000000-0000-0000-0000-000000000011', :'alice_ws'::uuid, 'orphan-one', 'Orphan One', 'concept', '{}', 0),
  ('60000000-0000-0000-0000-000000000012', :'alice_ws'::uuid, 'orphan-two', 'Orphan Two', 'concept', '{}', 0);
insert into public.kg_relations
  (id, workspace_id, from_entity_id, to_entity_id, kind, weight, evidence)
values
  ('70000000-0000-0000-0000-000000000011', :'alice_ws'::uuid,
   '60000000-0000-0000-0000-000000000011', '60000000-0000-0000-0000-000000000012',
   'related_to', 1.0, '[]'::jsonb);
insert into public.kg_communities
  (id, workspace_id, level, key, title, summary, member_count)
values
  ('80000000-0000-0000-0000-000000000011', :'alice_ws'::uuid, 0,
   'orphan-cluster', 'Orphan Cluster', '', 1);
insert into public.kg_community_members
  (workspace_id, community_id, entity_id, weight)
values
  (:'alice_ws'::uuid, '80000000-0000-0000-0000-000000000011',
   '60000000-0000-0000-0000-000000000011', 1);

do $$
declare
  v_alice uuid := 'a1111111-1111-1111-1111-111111111111';
  v_bob uuid := 'b2222222-2222-2222-2222-222222222222';
  v_ws uuid;
  v_count int;
begin
  select id into v_ws from public.workspaces
   where owner_id = v_alice
     and id <> 'aaaaaaaa-0000-0000-0000-000000000001';

  -- Deleting a KG document cascades and triggers prune.
  delete from public.kg_documents
   where workspace_id = v_ws and document_hash = 'doc-beta';

  select count(*) into v_count from public.kg_documents
   where workspace_id = v_ws and document_hash = 'doc-beta';
  if v_count <> 0 then raise exception 'KG failed: kg document not deleted'; end if;
  select count(*) into v_count from public.kg_chunks
   where workspace_id = v_ws and document_hash = 'doc-beta';
  if v_count <> 0 then raise exception 'KG failed: chunks not cascaded'; end if;
  select count(*) into v_count from public.kg_entity_mentions
   where workspace_id = v_ws and document_hash = 'doc-beta';
  if v_count <> 0 then raise exception 'KG failed: mentions not cascaded'; end if;
  select count(*) into v_count from public.kg_entities
   where workspace_id = v_ws
     and normalized_name in ('orphan-one', 'orphan-two');
  if v_count <> 0 then raise exception 'KG failed: orphan entities survived prune'; end if;
  select count(*) into v_count from public.kg_relations
   where workspace_id = v_ws
     and id = '70000000-0000-0000-0000-000000000011';
  if v_count <> 0 then raise exception 'KG failed: orphan relation survived prune'; end if;
  select count(*) into v_count from public.kg_communities
   where workspace_id = v_ws
     and id = '80000000-0000-0000-0000-000000000011';
  if v_count <> 0 then raise exception 'KG failed: empty community survived prune'; end if;

  -- The relation whose only evidence came from the removed beta document is
  -- pruned along with its stale JSON evidence; the alpha-backed relation stays.
  select count(*) into v_count from public.kg_relations
   where workspace_id = v_ws
     and id = '70000000-0000-0000-0000-000000000001';
  if v_count <> 0 then
    raise exception 'KG failed: stale beta-only relation survived prune';
  end if;
  select count(*) into v_count from public.kg_relations
   where workspace_id = v_ws
     and id = '70000000-0000-0000-0000-000000000002'
     and jsonb_array_length(evidence) = 1;
  if v_count <> 1 then
    raise exception 'KG failed: alpha relation evidence lost or stale';
  end if;

  -- Meta counts refreshed: alpha + disabled docs remain, 4 chunks, 3 entities,
  -- 1 relation, 1 community.
  select count(*) into v_count from public.kg_index_meta
   where workspace_id = v_ws
     and document_count = 2
     and chunk_count = 4
     and entity_count = 3
     and relation_count = 1
     and community_count = 1
     and updated_at is not null;
  if v_count <> 1 then
    raise exception 'KG failed: kg_index_meta counts not refreshed correctly';
  end if;

  -- kg_remove_document removes and prunes; repeat reports removed=false.
  if (public.kg_remove_document(v_ws, 'doc-disabled') ->> 'removed')::boolean is not true then
    raise exception 'KG failed: remove_document did not report removed=true';
  end if;
  select count(*) into v_count from public.kg_documents
   where workspace_id = v_ws and document_hash = 'doc-disabled';
  if v_count <> 0 then raise exception 'KG failed: remove_document left kg doc'; end if;
  if (public.kg_remove_document(v_ws, 'doc-disabled') ->> 'removed')::boolean is not false then
    raise exception 'KG failed: second remove_document should report removed=false';
  end if;
  select count(*) into v_count from public.kg_index_meta
   where workspace_id = v_ws and document_count = 1 and chunk_count = 3;
  if v_count <> 1 then
    raise exception 'KG failed: remove_document did not refresh meta counts';
  end if;
end;
$$;

-- Synced tombstone and delete cleanup for KG documents.
insert into public.kg_documents
  (workspace_id, document_hash, format, title, content_hash, enabled, consented_at, status, chunk_count, indexed_at)
values
  (:'alice_ws'::uuid, 'doc-tomb', 'markdown', 'Tomb', 'ct', true, now(), 'indexed', 1, now()),
  (:'alice_ws'::uuid, 'doc-del', 'markdown', 'Del', 'cd', true, now(), 'indexed', 1, now());
insert into public.kg_chunks
  (id, workspace_id, document_hash, chunk_index, content, content_hash)
values
  ('a0000000-0000-0000-0000-000000000001', :'alice_ws'::uuid, 'doc-tomb', 0, 'tombstone content', 'tomb-c1'),
  ('a0000000-0000-0000-0000-000000000002', :'alice_ws'::uuid, 'doc-del', 0, 'delete content', 'del-c1');
insert into public.synced_documents
  (workspace_id, document_hash, user_id, format, title)
values
  (:'alice_ws'::uuid, 'doc-tomb', 'a1111111-1111-1111-1111-111111111111', 'markdown', 'Tomb'),
  (:'alice_ws'::uuid, 'doc-del', 'a1111111-1111-1111-1111-111111111111', 'markdown', 'Del');

do $$
declare
  v_alice uuid := 'a1111111-1111-1111-1111-111111111111';
  v_ws uuid;
  v_count int;
begin
  select id into v_ws from public.workspaces
   where owner_id = v_alice
     and id <> 'aaaaaaaa-0000-0000-0000-000000000001';
  update public.synced_documents set deleted_at = now()
   where workspace_id = v_ws and document_hash = 'doc-tomb';
  select count(*) into v_count from public.kg_documents
   where workspace_id = v_ws and document_hash = 'doc-tomb';
  if v_count <> 0 then raise exception 'KG failed: tombstone left kg doc'; end if;
  select count(*) into v_count from public.kg_chunks
   where workspace_id = v_ws and document_hash = 'doc-tomb';
  if v_count <> 0 then raise exception 'KG failed: tombstone left kg chunks'; end if;

  delete from public.synced_documents
   where workspace_id = v_ws and document_hash = 'doc-del';
  select count(*) into v_count from public.kg_documents
   where workspace_id = v_ws and document_hash = 'doc-del';
  if v_count <> 0 then raise exception 'KG failed: synced delete left kg doc'; end if;
  select count(*) into v_count from public.kg_chunks
   where workspace_id = v_ws and document_hash = 'doc-del';
  if v_count <> 0 then raise exception 'KG failed: synced delete left kg chunks'; end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Retention purge (self-host no-op + hosted removal) and account cascade
-- ---------------------------------------------------------------------------

-- Self-hosted mode is a no-op even for lapsed accounts.
update public.billing_settings set hosted_mode = false where id = true;
set local role service_role;
do $$
declare
  v_purged int;
  v_grace_ws uuid;
  v_count int;
begin
  select id into v_grace_ws from public.workspaces
   where owner_id = '77777777-7777-7777-7777-777777777777';
  v_purged := public.purge_expired_sync_data();
  if v_purged <> 0 then
    raise exception 'KG failed: self-hosted purge should be a no-op, saw %', v_purged;
  end if;
  select count(*) into v_count from public.workspaces where id = v_grace_ws;
  if v_count <> 1 then
    raise exception 'KG failed: self-hosted purge removed lapsed workspace';
  end if;
  select count(*) into v_count from public.kg_documents where workspace_id = v_grace_ws;
  if v_count <> 1 then
    raise exception 'KG failed: self-hosted purge removed lapsed kg docs';
  end if;
end;
$$;

reset role;
update public.billing_settings set hosted_mode = true where id = true;
set local role service_role;
do $$
declare
  v_alice uuid := 'a1111111-1111-1111-1111-111111111111';
  v_grace uuid := '77777777-7777-7777-7777-777777777777';
  v_grace_ws uuid;
  v_alice_ws uuid;
  v_purged int;
  v_count int;
begin
  select id into v_grace_ws from public.workspaces where owner_id = v_grace;
  select id into v_alice_ws from public.workspaces
   where owner_id = v_alice and id <> 'aaaaaaaa-0000-0000-0000-000000000001';

  v_purged := public.purge_expired_sync_data();
  if v_purged <> 1 then
    raise exception 'KG failed: purge expected 1 lapsed account, saw %', v_purged;
  end if;

  -- Lapsed user's workspace and workspace-scoped rows are removed.
  select count(*) into v_count from public.workspaces where id = v_grace_ws;
  if v_count <> 0 then raise exception 'KG failed: purge left lapsed workspace'; end if;
  select count(*) into v_count from public.workspace_members where user_id = v_grace;
  if v_count <> 0 then raise exception 'KG failed: purge left lapsed membership'; end if;
  select count(*) into v_count from public.synced_documents where user_id = v_grace;
  if v_count <> 0 then raise exception 'KG failed: purge left lapsed synced docs'; end if;
  select count(*) into v_count from public.kg_documents where workspace_id = v_grace_ws;
  if v_count <> 0 then raise exception 'KG failed: purge left lapsed kg docs'; end if;
  select count(*) into v_count from public.kg_chunks where workspace_id = v_grace_ws;
  if v_count <> 0 then raise exception 'KG failed: purge left lapsed kg chunks'; end if;
  select count(*) into v_count from public.kg_entities where workspace_id = v_grace_ws;
  if v_count <> 0 then raise exception 'KG failed: purge left lapsed kg entities'; end if;
  select count(*) into v_count from public.kg_usage where user_id = v_grace;
  if v_count <> 0 then raise exception 'KG failed: purge left lapsed kg_usage'; end if;
  select count(*) into v_count from public.kg_rate_limits where user_id = v_grace;
  if v_count <> 0 then raise exception 'KG failed: purge left lapsed kg_rate_limits'; end if;

  -- Entitlement history is retained; active accounts untouched.
  select count(*) into v_count from public.user_entitlements where user_id = v_grace;
  if v_count <> 1 then raise exception 'KG failed: purge removed entitlement history'; end if;
  select count(*) into v_count from public.workspaces where id = v_alice_ws;
  if v_count <> 1 then raise exception 'KG failed: purge removed active workspace'; end if;
  select count(*) into v_count from public.kg_documents
   where workspace_id = v_alice_ws and document_hash = 'doc-alpha';
  if v_count <> 1 then raise exception 'KG failed: purge removed active kg doc'; end if;
end;
$$;

-- Account deletion cascades through auth.users (workspace + all child rows).
reset role;
do $$
declare
  v_bob uuid := 'b2222222-2222-2222-2222-222222222222';
  v_alice uuid := 'a1111111-1111-1111-1111-111111111111';
  v_bob_ws uuid;
  v_team uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  v_count int;
begin
  -- The purge did not delete the lapsed auth user itself.
  select count(*) into v_count from auth.users
   where id = '77777777-7777-7777-7777-777777777777';
  if v_count <> 1 then raise exception 'KG failed: purge removed auth user'; end if;

  select id into v_bob_ws from public.workspaces where owner_id = v_bob;

  delete from auth.users where id = v_bob;

  select count(*) into v_count from public.workspaces where owner_id = v_bob;
  if v_count <> 0 then raise exception 'KG failed: account deletion left workspace'; end if;
  select count(*) into v_count from public.workspace_members where user_id = v_bob;
  if v_count <> 0 then raise exception 'KG failed: account deletion left membership'; end if;
  select count(*) into v_count from public.synced_documents where user_id = v_bob;
  if v_count <> 0 then raise exception 'KG failed: account deletion left synced docs'; end if;
  select count(*) into v_count from public.kg_documents where workspace_id = v_bob_ws;
  if v_count <> 0 then raise exception 'KG failed: account deletion left kg docs'; end if;
  select count(*) into v_count from public.kg_chunks where workspace_id = v_bob_ws;
  if v_count <> 0 then raise exception 'KG failed: account deletion left kg chunks'; end if;
  select count(*) into v_count from public.kg_entities where workspace_id = v_bob_ws;
  if v_count <> 0 then raise exception 'KG failed: account deletion left kg entities'; end if;
  select count(*) into v_count from public.kg_usage where user_id = v_bob;
  if v_count <> 0 then raise exception 'KG failed: account deletion left kg_usage'; end if;
  select count(*) into v_count from public.kg_rate_limits where user_id = v_bob;
  if v_count <> 0 then raise exception 'KG failed: account deletion left kg_rate_limits'; end if;

  -- Team workspace owned by Alice survives Bob's account deletion.
  select count(*) into v_count from public.workspaces
   where id = v_team and owner_id = v_alice;
  if v_count <> 1 then raise exception 'KG failed: account deletion removed team workspace'; end if;
  select count(*) into v_count from public.workspace_members
   where workspace_id = v_team and user_id = v_alice and role = 'owner';
  if v_count <> 1 then raise exception 'KG failed: account deletion removed owner membership'; end if;
  select count(*) into v_count from public.kg_documents
   where workspace_id = (select id from public.workspaces
     where owner_id = v_alice and id <> v_team)
     and document_hash = 'doc-alpha';
  if v_count <> 1 then raise exception 'KG failed: account deletion touched Alice data'; end if;
end;
$$;

rollback;
