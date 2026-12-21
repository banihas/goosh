-- Goosh Ask (hosted RAG) schema: opted-in book documents, chunks with pgvector
-- embeddings, monthly question quota usage, and per-user rate limits.
--
-- Privacy model: only book text the reader explicitly opts in to index is
-- stored here as chunks (never PDFs). Rows are owned by auth.users and are
-- only readable by the owner while they hold an effective `ask` entitlement
-- (has_ask_access()) and the document is enabled. All writes go through the
-- service-role edge functions (rag-ingest / rag-query / rag-ask).
--
-- Self-hosters can run the same schema and edge functions with
-- GOOSH_RAG_ALLOW_SELF_HOSTED=true; the RLS policies still require hosted
-- has_ask_access(), so direct client table access remains hosted-only.

create schema if not exists extensions;
create extension if not exists vector with schema extensions;
set search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- Opted-in book documents (one per user + local book id)
-- ---------------------------------------------------------------------------

create table public.rag_documents (
  user_id uuid not null references auth.users (id) on delete cascade,
  book_id text not null check (char_length(book_id) between 1 and 200),
  book_hash text not null default '' check (char_length(book_hash) <= 200),
  title text not null default '' check (char_length(title) <= 500),
  content_hash text not null default '' check (char_length(content_hash) <= 128),
  chunk_count integer not null default 0 check (chunk_count >= 0),
  enabled boolean not null default false,
  status text not null default 'pending'
    check (status in ('pending', 'indexing', 'indexed', 'error')),
  error text check (error is null or char_length(error) <= 500),
  consented_at timestamptz,
  last_indexed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, book_id)
);

create index rag_documents_user_enabled_idx
  on public.rag_documents (user_id, enabled);
create index rag_documents_book_hash_idx
  on public.rag_documents (user_id, book_hash);

drop trigger if exists set_rag_documents_updated_at on public.rag_documents;
create trigger set_rag_documents_updated_at
before insert or update on public.rag_documents
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Indexed chunks with page/section anchors and 1536-dim embeddings
-- (OpenAI text-embedding-3-small default; override GOOSH_EMBEDDING_MODEL /
-- GOOSH_EMBEDDING_DIM and alter the vector dimension if you change models).
-- ---------------------------------------------------------------------------

create table public.rag_chunks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  book_id text not null,
  chunk_index integer not null default 0 check (chunk_index >= 0),
  content_hash text not null check (char_length(content_hash) between 1 and 128),
  content text not null check (char_length(content) between 1 and 8000),
  token_count integer not null default 0 check (token_count >= 0),
  embedding vector(1536),
  page_start integer,
  page_end integer,
  chapter_id text,
  chapter_title text,
  paragraph_id text,
  section text,
  anchor jsonb not null default '{}'::jsonb,
  search_vector tsvector generated always as (to_tsvector('english', content)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (user_id, book_id)
    references public.rag_documents (user_id, book_id) on delete cascade,
  unique (user_id, book_id, content_hash)
);

create index rag_chunks_user_book_idx
  on public.rag_chunks (user_id, book_id);
create index rag_chunks_search_vector_idx
  on public.rag_chunks using gin (search_vector);
create index rag_chunks_embedding_idx
  on public.rag_chunks using hnsw (embedding vector_cosine_ops);

drop trigger if exists set_rag_chunks_updated_at on public.rag_chunks;
create trigger set_rag_chunks_updated_at
before insert or update on public.rag_chunks
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Monthly question quota usage, keyed by auth.users + UTC calendar month
-- ---------------------------------------------------------------------------

create table public.rag_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  period_start date not null,
  questions_count integer not null default 0 check (questions_count >= 0),
  ingestions_count integer not null default 0 check (ingestions_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, period_start)
);

drop trigger if exists set_rag_usage_updated_at on public.rag_usage;
create trigger set_rag_usage_updated_at
before insert or update on public.rag_usage
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Fixed-window rate limits for ingest/query/ask (service-role managed)
-- ---------------------------------------------------------------------------

create table public.rag_rate_limits (
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null check (action in ('ingest', 'query', 'ask')),
  window_start timestamptz not null,
  count integer not null default 0 check (count >= 0),
  primary key (user_id, action, window_start)
);

-- ---------------------------------------------------------------------------
-- Row-level security: owner-only reads, ask entitlement required, and only
-- enabled (opted-in) books are visible. Clients never write RAG rows.
-- ---------------------------------------------------------------------------

alter table public.rag_documents enable row level security;
alter table public.rag_chunks enable row level security;
alter table public.rag_usage enable row level security;
alter table public.rag_rate_limits enable row level security;

revoke all on table public.rag_documents from public, anon, authenticated;
revoke all on table public.rag_chunks from public, anon, authenticated;
revoke all on table public.rag_usage from public, anon, authenticated;
revoke all on table public.rag_rate_limits from public, anon, authenticated;

grant select on table public.rag_documents to authenticated;
grant select on table public.rag_chunks to authenticated;
grant select on table public.rag_usage to authenticated;
grant all on table public.rag_documents to service_role;
grant all on table public.rag_chunks to service_role;
grant all on table public.rag_usage to service_role;
grant all on table public.rag_rate_limits to service_role;

drop policy if exists rag_documents_select_own on public.rag_documents;
create policy rag_documents_select_own on public.rag_documents
  for select to authenticated
  using (
    user_id = auth.uid()
    and enabled
    and public.has_ask_access()
  );

drop policy if exists rag_chunks_select_own on public.rag_chunks;
create policy rag_chunks_select_own on public.rag_chunks
  for select to authenticated
  using (
    user_id = auth.uid()
    and public.has_ask_access()
    and exists (
      select 1
      from public.rag_documents d
      where d.user_id = rag_chunks.user_id
        and d.book_id = rag_chunks.book_id
        and d.enabled
    )
  );

drop policy if exists rag_usage_select_own on public.rag_usage;
create policy rag_usage_select_own on public.rag_usage
  for select to authenticated
  using (user_id = auth.uid() and public.has_ask_access());

-- rag_rate_limits has RLS enabled and no client grants/policies.

-- ---------------------------------------------------------------------------
-- Hybrid retrieval: vector similarity + full-text keyword rank + exact
-- phrase boost. Security invoker, so authenticated callers stay under RLS.
-- Service-role callers (edge functions) must pass p_user_id; authenticated
-- callers can only ever read auth.uid() rows regardless of p_user_id.
-- Embedding is passed as a JSON vector text to keep PostgREST RPC simple.
-- ---------------------------------------------------------------------------

create or replace function public.rag_search_chunks(
  p_query_embedding text,
  p_query_text text,
  p_user_id uuid default null,
  p_book_ids text[] default null,
  p_limit integer default 8
)
returns table (
  chunk_id uuid,
  book_id text,
  book_hash text,
  book_title text,
  chapter_id text,
  chapter_title text,
  paragraph_id text,
  page_start integer,
  page_end integer,
  section text,
  content text,
  content_hash text,
  token_count integer,
  anchor jsonb,
  vector_score double precision,
  keyword_score double precision,
  score double precision
)
language sql
stable
security invoker
set search_path = public, extensions, pg_temp
as $$
  with q as (
    select
      case
        when p_query_embedding is null or btrim(p_query_embedding) = '' then null
        else p_query_embedding::vector(1536)
      end as emb,
      nullif(btrim(coalesce(p_query_text, '')), '') as qtext
  ),
  base as (
    select
      c.id as chunk_id,
      c.book_id,
      d.book_hash,
      d.title as book_title,
      c.chapter_id,
      c.chapter_title,
      c.paragraph_id,
      c.page_start,
      c.page_end,
      c.section,
      c.content,
      c.content_hash,
      c.token_count,
      c.anchor,
      c.updated_at,
      case
        when q.emb is null or c.embedding is null then 0::double precision
        else greatest(0::double precision, 1 - (c.embedding <=> q.emb))
      end as vector_score,
      case
        when q.qtext is null then 0::double precision
        else ts_rank_cd(c.search_vector, plainto_tsquery('english', q.qtext))::double precision
      end as keyword_score,
      case
        when q.qtext is not null and position(lower(q.qtext) in lower(c.content)) > 0
          then 1::double precision
        else 0::double precision
      end as phrase_hit
    from public.rag_chunks c
    join public.rag_documents d
      on d.user_id = c.user_id
     and d.book_id = c.book_id
     and d.enabled
    cross join q
    where c.user_id = coalesce(auth.uid(), p_user_id)
      and (p_book_ids is null or c.book_id = any (p_book_ids))
  )
  select
    chunk_id,
    book_id,
    book_hash,
    book_title,
    chapter_id,
    chapter_title,
    paragraph_id,
    page_start,
    page_end,
    section,
    content,
    content_hash,
    token_count,
    anchor,
    vector_score,
    keyword_score,
    (vector_score * 0.75 + least(keyword_score, 1) * 0.25 + phrase_hit * 0.10) as score
  from base
  where vector_score > 0 or keyword_score > 0 or phrase_hit > 0
  order by score desc, updated_at desc
  limit greatest(1, least(coalesce(p_limit, 8), 50));
$$;

revoke all on function public.rag_search_chunks(text, text, uuid, text[], integer) from public, anon;
grant execute on function public.rag_search_chunks(text, text, uuid, text[], integer)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Service-role quota/rate helpers (never executable by clients)
-- ---------------------------------------------------------------------------

-- Atomically consume one Ask question if the caller is below p_quota.
create or replace function public.rag_consume_question(
  p_user_id uuid,
  p_period_start date,
  p_quota integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit integer := greatest(coalesce(p_quota, 0), 0);
  v_count integer;
begin
  if p_user_id is null or p_period_start is null then
    return jsonb_build_object('allowed', false, 'used', 0, 'limit', v_limit);
  end if;

  -- Fast path: increment an existing row while still under the quota.
  update public.rag_usage
     set questions_count = questions_count + 1,
         updated_at = now()
   where user_id = p_user_id
     and period_start = p_period_start
     and questions_count < v_limit
  returning questions_count into v_count;

  if v_count is not null then
    return jsonb_build_object(
      'allowed', true,
      'used', v_count,
      'limit', v_limit,
      'remaining', greatest(v_limit - v_count, 0),
      'period_start', p_period_start
    );
  end if;

  -- No row yet (quota > 0): create the row with the first question.
  if v_limit > 0 then
    insert into public.rag_usage (user_id, period_start, questions_count)
    values (p_user_id, p_period_start, 1)
    on conflict (user_id, period_start) do nothing
    returning questions_count into v_count;

    if v_count is not null then
      return jsonb_build_object(
        'allowed', true,
        'used', v_count,
        'limit', v_limit,
        'remaining', greatest(v_limit - v_count, 0),
        'period_start', p_period_start
      );
    end if;
  end if;

  -- Row exists at/over quota (or quota is zero): report without incrementing.
  select coalesce(max(questions_count), 0)
    into v_count
    from public.rag_usage
   where user_id = p_user_id
     and period_start = p_period_start;

  return jsonb_build_object(
    'allowed', false,
    'used', v_count,
    'limit', v_limit,
    'remaining', 0,
    'period_start', p_period_start
  );
end;
$$;

revoke all on function public.rag_consume_question(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.rag_consume_question(uuid, date, integer) to service_role;

-- Record ingestion activity for the current billing period.
create or replace function public.rag_note_ingestion(
  p_user_id uuid,
  p_period_start date
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer;
begin
  if p_user_id is null or p_period_start is null then
    return 0;
  end if;
  insert into public.rag_usage (user_id, period_start, ingestions_count)
  values (p_user_id, p_period_start, 1)
  on conflict (user_id, period_start) do update
    set ingestions_count = public.rag_usage.ingestions_count + 1,
        updated_at = now()
  returning ingestions_count into v_count;
  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.rag_note_ingestion(uuid, date) from public, anon, authenticated;
grant execute on function public.rag_note_ingestion(uuid, date) to service_role;

-- Fixed-window rate limit: returns true while count <= p_limit.
create or replace function public.rag_check_rate(
  p_user_id uuid,
  p_action text,
  p_window_seconds integer,
  p_limit integer,
  p_now timestamptz default now()
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_window integer := greatest(coalesce(p_window_seconds, 60), 1);
  v_limit integer := greatest(coalesce(p_limit, 0), 0);
  v_start timestamptz;
  v_count integer;
begin
  if p_user_id is null or p_action not in ('ingest', 'query', 'ask') then
    return false;
  end if;
  if v_limit <= 0 then
    return false;
  end if;

  v_start := to_timestamp(
    floor(extract(epoch from coalesce(p_now, now())) / v_window) * v_window
  );

  insert into public.rag_rate_limits (user_id, action, window_start, count)
  values (p_user_id, p_action, v_start, 1)
  on conflict (user_id, action, window_start) do update
    set count = public.rag_rate_limits.count + 1
  returning count into v_count;

  -- Opportunistic cleanup of old windows for this user (best effort).
  delete from public.rag_rate_limits
   where user_id = p_user_id
     and action = p_action
     and window_start < v_start - interval '1 day';

  return coalesce(v_count, 0) <= v_limit;
end;
$$;

revoke all on function public.rag_check_rate(uuid, text, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.rag_check_rate(uuid, text, integer, integer, timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- Deletion hooks
-- ---------------------------------------------------------------------------

-- Removing or tombstoning a synced book removes its RAG document (chunks
-- cascade). Edges also call rag-ingest delete when a book is removed locally.
create or replace function public.rag_delete_book_on_remove()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.rag_documents
   where user_id = old.user_id
     and book_hash = old.book_hash;
  return old;
end;
$$;

revoke all on function public.rag_delete_book_on_remove() from public, anon, authenticated;

drop trigger if exists rag_books_delete_cleanup on public.books;
create trigger rag_books_delete_cleanup
after delete on public.books
for each row execute function public.rag_delete_book_on_remove();

drop trigger if exists rag_books_tombstone_cleanup on public.books;
create trigger rag_books_tombstone_cleanup
after update of deleted_at on public.books
for each row
when (new.deleted_at is not null and old.deleted_at is null)
execute function public.rag_delete_book_on_remove();

-- ---------------------------------------------------------------------------
-- Retention purge: replace the sync purge so lapsed hosted accounts also
-- lose RAG documents, chunks, quota usage, and rate-limit rows after the
-- retention window. Account deletion cascades through auth.users FKs.
-- ---------------------------------------------------------------------------

create or replace function public.purge_expired_sync_data(
  p_retention interval default interval '30 days'
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_hosted boolean := false;
  v_purged integer := 0;
  r record;
  v_cutoff timestamptz;
begin
  select coalesce(hosted_mode, false)
    into v_hosted
    from public.billing_settings
    where id = true;
  if not coalesce(v_hosted, false) then
    return 0;
  end if;

  v_cutoff := now() - p_retention;

  for r in
    select e.user_id
    from public.user_entitlements e
    where not (
        e.tier in ('sync', 'ask')
        and (
          e.status in ('active', 'trialing')
          or (
            e.status = 'past_due'
            and e.grace_until is not null
            and e.grace_until > now()
          )
        )
      )
      and coalesce(e.grace_until, e.canceled_at, e.updated_at) < v_cutoff
  loop
    delete from public.rag_chunks where user_id = r.user_id;
    delete from public.rag_documents where user_id = r.user_id;
    delete from public.rag_usage where user_id = r.user_id;
    delete from public.rag_rate_limits where user_id = r.user_id;
    delete from public.books where user_id = r.user_id;
    delete from public.reading_progress where user_id = r.user_id;
    delete from public.highlights where user_id = r.user_id;
    delete from public.user_settings where user_id = r.user_id;
    delete from storage.objects
      where bucket_id = 'book-covers'
        and (storage.foldername(name))[1] = r.user_id::text;
    v_purged := v_purged + 1;
  end loop;

  return v_purged;
end;
$$;

revoke all on function public.purge_expired_sync_data(interval) from public, anon, authenticated;
grant execute on function public.purge_expired_sync_data(interval) to service_role;

reset search_path;
