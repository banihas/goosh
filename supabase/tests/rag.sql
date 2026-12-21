-- Goosh Ask (RAG) RLS, entitlement, quota, ranking, and deletion verification.
--
-- Run after `supabase db reset --no-seed`:
--   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rag.sql
--
-- The whole script runs in a transaction and rolls back. It proves:
--   * owner-only RLS on rag_documents/rag_chunks/rag_usage, ask-tier gating
--     (has_ask_access), disabled-book hiding, and cross-user isolation for
--     direct reads and rag_search_chunks (auth.uid always wins over p_user_id);
--   * hybrid search ranking (vector similarity and keyword/phrase);
--   * service-role-only quota and rate-limit RPCs;
--   * book deletion/tombstone cleanup, auth-user cascade, and retention purge.

\set ON_ERROR_STOP on
begin;
set search_path = public, extensions;
-- Lets the retention purge's storage cleanup reach its own admin path during
-- this transaction (same flag as supabase/tests/rls.sql).
select set_config('storage.allow_delete_query', 'true', true);

-- 2026-12-21 is inside the UTC quota period 2026-12-01.
insert into auth.users (id, email) values
  ('a1111111-1111-1111-1111-111111111111', 'alice-ask@example.com'),
  ('b2222222-2222-2222-2222-222222222222', 'bob-ask@example.com'),
  ('c3333333-3333-3333-3333-333333333333', 'carol-sync@example.com'),
  ('d4444444-4444-4444-4444-444444444444', 'dave-cancelled@example.com'),
  ('e5555555-5555-5555-5555-555555555555', 'erin-ask@example.com');

update public.billing_settings set hosted_mode = true where id = true;

insert into public.user_entitlements
  (user_id, tier, status, current_period_end, updated_at)
values
  ('a1111111-1111-1111-1111-111111111111', 'ask', 'active', now() + interval '20 days', now()),
  ('b2222222-2222-2222-2222-222222222222', 'ask', 'active', now() + interval '20 days', now()),
  ('c3333333-3333-3333-3333-333333333333', 'sync', 'active', now() + interval '20 days', now()),
  ('d4444444-4444-4444-4444-444444444444', 'ask', 'cancelled', now() - interval '5 days', now() - interval '40 days'),
  ('e5555555-5555-5555-5555-555555555555', 'ask', 'active', now() + interval '20 days', now());

-- The updated_at trigger stamps now() on write; age canceled_at so the
-- 30-day retention purge can select this lapsed row below.
update public.user_entitlements
   set canceled_at = now() - interval '40 days'
 where user_id = 'd4444444-4444-4444-4444-444444444444';

insert into public.books (user_id, book_hash, title, author) values
  ('a1111111-1111-1111-1111-111111111111', 'book-a', 'Alice Book', 'Alice Author'),
  ('a1111111-1111-1111-1111-111111111111', 'book-hidden', 'Alice Hidden', 'Alice Author'),
  ('b2222222-2222-2222-2222-222222222222', 'book-b', 'Bob Book', 'Bob Author'),
  ('c3333333-3333-3333-3333-333333333333', 'book-c', 'Carol Book', 'Carol Author'),
  ('d4444444-4444-4444-4444-444444444444', 'book-d', 'Dave Book', 'Dave Author'),
  ('e5555555-5555-5555-5555-555555555555', 'book-e', 'Erin Book', 'Erin Author');

insert into public.rag_documents
  (user_id, book_id, book_hash, title, content_hash, chunk_count, enabled, status, last_indexed_at)
values
  ('a1111111-1111-1111-1111-111111111111', 'alice-book', 'book-a', 'Alice Book', 'doc-a', 2, true, 'indexed', now()),
  ('a1111111-1111-1111-1111-111111111111', 'alice-hidden', 'book-hidden', 'Alice Hidden', 'doc-hidden', 1, false, 'indexed', now()),
  ('b2222222-2222-2222-2222-222222222222', 'bob-book', 'book-b', 'Bob Book', 'doc-b', 1, true, 'indexed', now()),
  ('c3333333-3333-3333-3333-333333333333', 'carol-book', 'book-c', 'Carol Book', 'doc-c', 1, true, 'indexed', now()),
  ('d4444444-4444-4444-4444-444444444444', 'dave-book', 'book-d', 'Dave Book', 'doc-d', 1, true, 'indexed', now()),
  ('e5555555-5555-5555-5555-555555555555', 'erin-book', 'book-e', 'Erin Book', 'doc-e', 1, true, 'indexed', now());

-- Embedding 1 lives on the first coordinate, embedding 2 on the second.
insert into public.rag_chunks
  (id, user_id, book_id, chunk_index, content_hash, content, token_count, embedding,
   page_start, page_end, chapter_id, chapter_title, paragraph_id, section, anchor)
values
  ('10000000-0000-0000-0000-000000000001',
   'a1111111-1111-1111-1111-111111111111', 'alice-book', 0, 'chunk-a-1',
   'Alice mentions the quiet margin and morning light in chapter one.',
   12,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   12, 12, 'c1', 'Light on Paper', 'p1', 'Light on Paper',
   '{"page":12,"chapterId":"c1","paragraphId":"p1"}'::jsonb),
  ('10000000-0000-0000-0000-000000000002',
   'a1111111-1111-1111-1111-111111111111', 'alice-book', 1, 'chunk-a-2',
   'A separate passage about geometry and shelves.',
   8,
   ('[' || '0,1' || repeat(',0', 1534) || ']')::vector(1536),
   40, 40, 'c2', 'Shelves', 'p9', 'Shelves',
   '{"page":40,"chapterId":"c2","paragraphId":"p9"}'::jsonb),
  ('10000000-0000-0000-0000-000000000003',
   'a1111111-1111-1111-1111-111111111111', 'alice-hidden', 0, 'chunk-hidden',
   'Hidden disabled passage about the quiet margin.',
   8,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   1, 1, 'c1', 'Hidden', 'p1', 'Hidden',
   '{"page":1,"chapterId":"c1","paragraphId":"p1"}'::jsonb),
  ('20000000-0000-0000-0000-000000000001',
   'b2222222-2222-2222-2222-222222222222', 'bob-book', 0, 'chunk-b-1',
   'Bob mentions the quiet margin and morning light too.',
   9,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   7, 7, 'c1', 'Bob Chapter', 'p1', 'Bob Chapter',
   '{"page":7,"chapterId":"c1","paragraphId":"p1"}'::jsonb),
  ('30000000-0000-0000-0000-000000000001',
   'c3333333-3333-3333-3333-333333333333', 'carol-book', 0, 'chunk-c-1',
   'Carol passage about quiet margins.',
   5,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   3, 3, 'c1', 'Carol Chapter', 'p1', 'Carol Chapter',
   '{"page":3,"chapterId":"c1","paragraphId":"p1"}'::jsonb),
  ('40000000-0000-0000-0000-000000000001',
   'd4444444-4444-4444-4444-444444444444', 'dave-book', 0, 'chunk-d-1',
   'Dave cancelled passage about quiet margins.',
   6,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   2, 2, 'c1', 'Dave Chapter', 'p1', 'Dave Chapter',
   '{"page":2,"chapterId":"c1","paragraphId":"p1"}'::jsonb),
  ('50000000-0000-0000-0000-000000000001',
   'e5555555-5555-5555-5555-555555555555', 'erin-book', 0, 'chunk-e-1',
   'Erin passage about light and paper.',
   5,
   ('[' || '1' || repeat(',0', 1535) || ']')::vector(1536),
   4, 4, 'c1', 'Erin Chapter', 'p1', 'Erin Chapter',
   '{"page":4,"chapterId":"c1","paragraphId":"p1"}'::jsonb);

insert into public.rag_usage (user_id, period_start, questions_count, ingestions_count) values
  ('a1111111-1111-1111-1111-111111111111', '2026-12-01', 3, 2),
  ('b2222222-2222-2222-2222-222222222222', '2026-12-01', 1, 1),
  ('d4444444-4444-4444-4444-444444444444', '2026-12-01', 2, 1);

-- ---------------------------------------------------------------------------
-- Authenticated behavior
-- ---------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1111111-1111-1111-1111-111111111111', true);
select set_config(
  'request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

do $$
declare
  v_count int;
  v_rows int;
  v_first text;
  v_second text;
begin
  if not public.has_ask_access() then
    raise exception 'RAG failed: active Ask user has no ask access';
  end if;

  -- Alice sees only her own enabled document/chunks/usage.
  select count(*) into v_count from public.rag_documents;
  if v_count <> 1 then
    raise exception 'RAG failed: Alice should see 1 enabled document, saw %', v_count;
  end if;
  select count(*) into v_count from public.rag_documents where book_id = 'alice-hidden';
  if v_count <> 0 then
    raise exception 'RAG failed: disabled document is readable';
  end if;
  select count(*) into v_count from public.rag_chunks;
  if v_count <> 2 then
    raise exception 'RAG failed: Alice should see 2 chunks, saw %', v_count;
  end if;
  select count(*) into v_count from public.rag_chunks where book_id = 'bob-book';
  if v_count <> 0 then
    raise exception 'RAG failed: Alice can read Bob chunks';
  end if;
  select count(*) into v_count from public.rag_usage;
  if v_count <> 1 then
    raise exception 'RAG failed: Alice should see only her own usage row, saw %', v_count;
  end if;
  begin
    select count(*) into v_count from public.rag_rate_limits;
    raise exception 'RAG failed: client can read rag_rate_limits';
  exception when insufficient_privilege then
    null;
  end;

  -- Clients cannot write RAG tables.
  begin
    insert into public.rag_documents (user_id, book_id, title, enabled)
    values ('a1111111-1111-1111-1111-111111111111', 'injected', 'Injected', true);
    raise exception 'RAG failed: client inserted a rag_documents row';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into public.rag_chunks (user_id, book_id, content_hash, content)
    values ('a1111111-1111-1111-1111-111111111111', 'alice-book', 'hack', 'injected');
    raise exception 'RAG failed: client inserted a rag_chunks row';
  exception when insufficient_privilege then
    null;
  end;
  begin
    update public.rag_documents set enabled = false;
    get diagnostics v_rows = row_count;
    if v_rows <> 0 then
      raise exception 'RAG failed: client updated rag_documents';
    end if;
  exception when insufficient_privilege then
    null;
  end;
  begin
    delete from public.rag_chunks;
    get diagnostics v_rows = row_count;
    if v_rows <> 0 then
      raise exception 'RAG failed: client deleted rag_chunks';
    end if;
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.rag_consume_question(
      'a1111111-1111-1111-1111-111111111111', '2027-02-01', 5
    );
    raise exception 'RAG failed: client executed rag_consume_question';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.rag_check_rate(
      'a1111111-1111-1111-1111-111111111111', 'ask', 60, 5, now()
    );
    raise exception 'RAG failed: client executed rag_check_rate';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.purge_expired_sync_data();
    raise exception 'RAG failed: client executed retention purge';
  exception when insufficient_privilege then
    null;
  end;

  -- Search as Alice: p_user_id pointing at Bob is ignored (auth.uid wins),
  -- disabled-book chunks are excluded, and Bob's matching chunk is invisible.
  select count(*) into v_count
    from public.rag_search_chunks(
      null,
      'quiet margin',
      'b2222222-2222-2222-2222-222222222222'::uuid,
      null,
      10
    );
  if v_count <> 1 then
    raise exception 'RAG failed: Alice keyword search should return 1 own hit, saw %', v_count;
  end if;
  select book_id into v_first
    from public.rag_search_chunks(
      null, 'quiet margin', 'b2222222-2222-2222-2222-222222222222'::uuid, null, 10
    )
    limit 1;
  if v_first <> 'alice-book' then
    raise exception 'RAG failed: Alice search leaked another book (%)', v_first;
  end if;
  select count(*) into v_count
    from public.rag_search_chunks(null, 'Bob mentions', null, null, 10);
  if v_count <> 0 then
    raise exception 'RAG failed: Alice keyword search found Bob content';
  end if;

  -- Vector ranking: query vector [1,0,...] ranks chunk-a-1 first; [0,1,...]
  -- ranks chunk-a-2 first. Keyword-only query includes exact phrase boost.
  select book_id into v_first
    from public.rag_search_chunks(
      ('[' || '1' || repeat(',0', 1535) || ']'),
      '',
      null,
      null,
      10
    )
    limit 1;
  if v_first is null then
    raise exception 'RAG failed: vector search returned no hits';
  end if;
  select content_hash into v_first
    from public.rag_search_chunks(
      ('[' || '1' || repeat(',0', 1535) || ']'), '', null, null, 10
    )
    limit 1;
  if v_first <> 'chunk-a-1' then
    raise exception 'RAG failed: vector search ranked % first instead of chunk-a-1', v_first;
  end if;
  select content_hash into v_first
    from public.rag_search_chunks(
      ('[' || '0,1' || repeat(',0', 1534) || ']'), '', null, null, 10
    )
    limit 1;
  if v_first <> 'chunk-a-2' then
    raise exception 'RAG failed: vector search ranked % first instead of chunk-a-2', v_first;
  end if;

  -- Hybrid query with matching vector + keywords scores chunk-a-1 above all.
  select content_hash into v_first
    from public.rag_search_chunks(
      ('[' || '1' || repeat(',0', 1535) || ']'),
      'quiet margin morning light',
      null,
      null,
      10
    )
    limit 1;
  if v_first <> 'chunk-a-1' then
    raise exception 'RAG failed: hybrid search ranked % first', v_first;
  end if;
end;
$$;

-- Carol has Sync but not Ask: no RAG reads and no search results.
select set_config('request.jwt.claim.sub', 'c3333333-3333-3333-3333-333333333333', true);
select set_config(
  'request.jwt.claims',
  '{"sub":"c3333333-3333-3333-3333-333333333333","role":"authenticated"}',
  true
);
do $$
declare
  v_count int;
begin
  if public.has_ask_access() then
    raise exception 'RAG failed: Sync-only user has ask access';
  end if;
  select count(*) into v_count from public.rag_documents;
  if v_count <> 0 then
    raise exception 'RAG failed: Sync-only user can read rag_documents';
  end if;
  select count(*) into v_count from public.rag_chunks;
  if v_count <> 0 then
    raise exception 'RAG failed: Sync-only user can read rag_chunks';
  end if;
  select count(*) into v_count from public.rag_usage;
  if v_count <> 0 then
    raise exception 'RAG failed: Sync-only user can read rag_usage';
  end if;
  select count(*) into v_count
    from public.rag_search_chunks(null, 'quiet margin', null, null, 10);
  if v_count <> 0 then
    raise exception 'RAG failed: Sync-only user got search results';
  end if;
end;
$$;

-- Dave's Ask subscription was cancelled: rows stay retained but unreadable.
select set_config('request.jwt.claim.sub', 'd4444444-4444-4444-4444-444444444444', true);
select set_config(
  'request.jwt.claims',
  '{"sub":"d4444444-4444-4444-4444-444444444444","role":"authenticated"}',
  true
);
do $$
declare
  v_count int;
begin
  if public.has_ask_access() then
    raise exception 'RAG failed: cancelled Ask user has ask access';
  end if;
  select count(*) into v_count from public.rag_documents;
  if v_count <> 0 then
    raise exception 'RAG failed: cancelled user can read rag_documents';
  end if;
  select count(*) into v_count from public.rag_chunks;
  if v_count <> 0 then
    raise exception 'RAG failed: cancelled user can read rag_chunks';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Service-role / owner behavior
-- ---------------------------------------------------------------------------

set local role service_role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

do $$
declare
  v_count int;
  v_result jsonb;
  v_allowed boolean;
  v_book_id text;
begin
  -- Service-role retrieval filters by the explicit p_user_id.
  select count(*) into v_count
    from public.rag_search_chunks(
      null,
      'quiet margin',
      'b2222222-2222-2222-2222-222222222222'::uuid,
      null,
      10
    );
  if v_count <> 1 then
    raise exception 'RAG failed: service search for Bob returned % hits', v_count;
  end if;
  select book_id into v_book_id
    from public.rag_search_chunks(
      null,
      'quiet margin',
      'b2222222-2222-2222-2222-222222222222'::uuid,
      null,
      10
    )
    limit 1;
  if v_book_id <> 'bob-book' then
    raise exception 'RAG failed: service search for Bob returned %', v_book_id;
  end if;
  select count(*) into v_count
    from public.rag_search_chunks(null, 'quiet margin', null, null, 10);
  if v_count <> 0 then
    raise exception 'RAG failed: service search without p_user_id returned rows';
  end if;

  -- Book filtering narrows to opted-in books.
  select count(*) into v_count
    from public.rag_search_chunks(
      ('[' || '1' || repeat(',0', 1535) || ']'),
      'quiet margin',
      'a1111111-1111-1111-1111-111111111111'::uuid,
      array['alice-book'],
      10
    );
  if v_count <> 1 then
    raise exception 'RAG failed: book-id filter returned % hits', v_count;
  end if;
  select count(*) into v_count
    from public.rag_search_chunks(
      ('[' || '1' || repeat(',0', 1535) || ']'),
      'quiet margin',
      'a1111111-1111-1111-1111-111111111111'::uuid,
      array['not-indexed'],
      10
    );
  if v_count <> 0 then
    raise exception 'RAG failed: bookmark filter ignored';
  end if;

  -- Atomic quota consumption: 2 allowed, then denied without incrementing.
  v_result := public.rag_consume_question(
    'b2222222-2222-2222-2222-222222222222', '2027-01-01'::date, 2
  );
  if (v_result->>'allowed')::boolean is not true or (v_result->>'used')::int <> 1 then
    raise exception 'RAG failed: quota consume 1 wrong: %', v_result;
  end if;
  v_result := public.rag_consume_question(
    'b2222222-2222-2222-2222-222222222222', '2027-01-01'::date, 2
  );
  if (v_result->>'allowed')::boolean is not true or (v_result->>'used')::int <> 2 then
    raise exception 'RAG failed: quota consume 2 wrong: %', v_result;
  end if;
  v_result := public.rag_consume_question(
    'b2222222-2222-2222-2222-222222222222', '2027-01-01'::date, 2
  );
  if (v_result->>'allowed')::boolean is not false
     or (v_result->>'used')::int <> 2
     or (v_result->>'remaining')::int <> 0 then
    raise exception 'RAG failed: quota consume 3 should deny: %', v_result;
  end if;
  select questions_count into v_count
    from public.rag_usage
    where user_id = 'b2222222-2222-2222-2222-222222222222'
      and period_start = '2027-01-01';
  if v_count <> 2 then
    raise exception 'RAG failed: denied quota call incremented count to %', v_count;
  end if;

  -- Ingestion counter increments independently.
  perform public.rag_note_ingestion(
    'b2222222-2222-2222-2222-222222222222', '2027-01-01'::date
  );
  select ingestions_count into v_count
    from public.rag_usage
    where user_id = 'b2222222-2222-2222-2222-222222222222'
      and period_start = '2027-01-01';
  if v_count <> 1 then
    raise exception 'RAG failed: ingestion count wrong (%)', v_count;
  end if;

  -- Fixed-window rate limit: 2 allowed in the window, 3rd denied.
  v_allowed := public.rag_check_rate(
    'b2222222-2222-2222-2222-222222222222', 'ask', 60, 2,
    '2026-12-21T12:00:05Z'::timestamptz
  );
  if not v_allowed then
    raise exception 'RAG failed: rate limit 1 denied';
  end if;
  v_allowed := public.rag_check_rate(
    'b2222222-2222-2222-2222-222222222222', 'ask', 60, 2,
    '2026-12-21T12:00:20Z'::timestamptz
  );
  if not v_allowed then
    raise exception 'RAG failed: rate limit 2 denied';
  end if;
  v_allowed := public.rag_check_rate(
    'b2222222-2222-2222-2222-222222222222', 'ask', 60, 2,
    '2026-12-21T12:00:55Z'::timestamptz
  );
  if v_allowed then
    raise exception 'RAG failed: rate limit 3 allowed';
  end if;
end;
$$;

-- Owner-level deletion hooks, account cascade, and retention purge.
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

do $$
declare
  v_count int;
begin
  -- Deleting a synced book removes its RAG document and chunks.
  delete from public.books
   where user_id = 'a1111111-1111-1111-1111-111111111111'
     and book_hash = 'book-a';
  select count(*) into v_count from public.rag_documents
   where user_id = 'a1111111-1111-1111-1111-111111111111' and book_id = 'alice-book';
  if v_count <> 0 then
    raise exception 'RAG failed: deleting a book left its rag_document';
  end if;
  select count(*) into v_count from public.rag_chunks
   where user_id = 'a1111111-1111-1111-1111-111111111111' and book_id = 'alice-book';
  if v_count <> 0 then
    raise exception 'RAG failed: deleting a book left its rag_chunks';
  end if;

  -- Tombstoning a synced book also removes its RAG rows.
  update public.books set deleted_at = now()
   where user_id = 'e5555555-5555-5555-5555-555555555555'
     and book_hash = 'book-e';
  select count(*) into v_count from public.rag_documents
   where user_id = 'e5555555-5555-5555-5555-555555555555';
  if v_count <> 0 then
    raise exception 'RAG failed: tombstoning a book left its rag_document';
  end if;

  -- Account deletion cascades RAG rows (auth.users FK ON DELETE CASCADE).
  delete from auth.users where id = 'b2222222-2222-2222-2222-222222222222';
  select count(*) into v_count from public.rag_documents
   where user_id = 'b2222222-2222-2222-2222-222222222222';
  if v_count <> 0 then
    raise exception 'RAG failed: account deletion left rag_documents';
  end if;
  select count(*) into v_count from public.rag_chunks
   where user_id = 'b2222222-2222-2222-2222-222222222222';
  if v_count <> 0 then
    raise exception 'RAG failed: account deletion left rag_chunks';
  end if;
  select count(*) into v_count from public.rag_usage
   where user_id = 'b2222222-2222-2222-2222-222222222222';
  if v_count <> 0 then
    raise exception 'RAG failed: account deletion left rag_usage';
  end if;
  select count(*) into v_count from public.rag_rate_limits
   where user_id = 'b2222222-2222-2222-2222-222222222222';
  if v_count <> 0 then
    raise exception 'RAG failed: account deletion left rag_rate_limits';
  end if;

  -- Retention purge removes RAG rows for lapsed accounts past the window but
  -- keeps active Ask accounts.
  select count(*) into v_count from public.rag_documents
   where user_id = 'd4444444-4444-4444-4444-444444444444';
  if v_count <> 1 then
    raise exception 'RAG failed: lapsed RAG rows should be retained before purge';
  end if;
  perform public.purge_expired_sync_data();
  select count(*) into v_count from public.rag_documents
   where user_id = 'd4444444-4444-4444-4444-444444444444';
  if v_count <> 0 then
    raise exception 'RAG failed: purge left lapsed rag_documents';
  end if;
  select count(*) into v_count from public.rag_chunks
   where user_id = 'd4444444-4444-4444-4444-444444444444';
  if v_count <> 0 then
    raise exception 'RAG failed: purge left lapsed rag_chunks';
  end if;
  select count(*) into v_count from public.rag_usage
   where user_id = 'd4444444-4444-4444-4444-444444444444';
  if v_count <> 0 then
    raise exception 'RAG failed: purge left lapsed rag_usage';
  end if;
  select count(*) into v_count from public.rag_documents
   where user_id = 'a1111111-1111-1111-1111-111111111111'
     and book_id = 'alice-hidden';
  if v_count <> 1 then
    raise exception 'RAG failed: purge removed an active account row';
  end if;
end;
$$;

rollback;
