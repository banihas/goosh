-- Goosh Cloud knowledge graph / Graph RAG schema.
--
-- Per-workspace knowledge documents, chunks (pgvector + full text), entities,
-- relations, evidence, communities, index metadata, usage accounting, and
-- rate limits. All writes are service-role only (edge functions); clients can
-- only SELECT rows they are allowed to see while holding an effective `ask`
-- entitlement. Every retrieval RPC enforces workspace membership.

set search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- Documents
-- ---------------------------------------------------------------------------

create table public.kg_documents (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  document_hash text not null check (char_length(document_hash) between 1 and 200),
  format text not null
    check (format in ('pdf', 'epub', 'markdown', 'html', 'docx', 'text', 'image')),
  title text not null default '',
  author text not null default '',
  tags text[] not null default '{}',
  content_hash text not null default '',
  enabled boolean not null default false,
  consented_at timestamptz,
  status text not null default 'pending'
    check (status in ('pending', 'indexing', 'indexed', 'error')),
  error text,
  chunk_count integer not null default 0 check (chunk_count >= 0),
  indexed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, document_hash)
);

create index kg_documents_workspace_enabled_idx
  on public.kg_documents (workspace_id, enabled);
create index kg_documents_workspace_status_idx
  on public.kg_documents (workspace_id, status);

drop trigger if exists set_kg_documents_updated_at on public.kg_documents;
create trigger set_kg_documents_updated_at
before insert or update on public.kg_documents
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Chunks (1536-dim embedding default aligned with GOOSH_EMBEDDING_DIM)
-- ---------------------------------------------------------------------------

create table public.kg_chunks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  document_hash text not null,
  chunk_index integer not null default 0,
  content text not null check (char_length(content) between 1 and 8000),
  content_hash text not null check (char_length(content_hash) between 1 and 128),
  token_count integer not null default 0,
  embedding vector(1536),
  embedding_model text not null default '',
  search_vector tsvector generated always as (to_tsvector('english', content)) stored,
  chapter_id text,
  chapter_title text,
  paragraph_id text,
  block_id text,
  page_start integer,
  page_end integer,
  section text,
  anchor jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, document_hash)
    references public.kg_documents (workspace_id, document_hash) on delete cascade,
  unique (workspace_id, id),
  unique (workspace_id, document_hash, content_hash)
);

create index kg_chunks_workspace_document_idx
  on public.kg_chunks (workspace_id, document_hash);
create index kg_chunks_search_vector_idx
  on public.kg_chunks using gin (search_vector);
create index kg_chunks_embedding_idx
  on public.kg_chunks using hnsw (embedding vector_cosine_ops);

drop trigger if exists set_kg_chunks_updated_at on public.kg_chunks;
create trigger set_kg_chunks_updated_at
before insert or update on public.kg_chunks
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Entities, relations, mentions, evidence
-- ---------------------------------------------------------------------------

create table public.kg_entities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  normalized_name text not null check (char_length(normalized_name) between 1 and 300),
  display_name text not null default '',
  kind text not null default 'concept',
  aliases text[] not null default '{}',
  canonical_id uuid references public.kg_entities (id) on delete set null,
  mention_count integer not null default 0 check (mention_count >= 0),
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, normalized_name),
  unique (workspace_id, id)
);

create index kg_entities_workspace_idx
  on public.kg_entities (workspace_id);

drop trigger if exists set_kg_entities_updated_at on public.kg_entities;
create trigger set_kg_entities_updated_at
before insert or update on public.kg_entities
for each row execute function public.set_updated_at();

create table public.kg_relations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  from_entity_id uuid not null,
  to_entity_id uuid not null,
  kind text not null check (kind ~ '^[a-z][a-z0-9_]{0,39}$'),
  weight double precision not null default 1 check (weight >= 0),
  evidence jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, from_entity_id, to_entity_id, kind),
  unique (workspace_id, id),
  foreign key (workspace_id, from_entity_id)
    references public.kg_entities (workspace_id, id) on delete cascade,
  foreign key (workspace_id, to_entity_id)
    references public.kg_entities (workspace_id, id) on delete cascade
);

create index kg_relations_workspace_idx
  on public.kg_relations (workspace_id);

drop trigger if exists set_kg_relations_updated_at on public.kg_relations;
create trigger set_kg_relations_updated_at
before insert or update on public.kg_relations
for each row execute function public.set_updated_at();

create table public.kg_entity_mentions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  chunk_id uuid not null,
  entity_id uuid not null,
  document_hash text not null,
  snippet text,
  anchor jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, chunk_id, entity_id),
  foreign key (workspace_id, chunk_id)
    references public.kg_chunks (workspace_id, id) on delete cascade,
  foreign key (workspace_id, entity_id)
    references public.kg_entities (workspace_id, id) on delete cascade
);

create index kg_entity_mentions_workspace_doc_idx
  on public.kg_entity_mentions (workspace_id, document_hash);
create index kg_entity_mentions_workspace_entity_idx
  on public.kg_entity_mentions (workspace_id, entity_id);

drop trigger if exists set_kg_entity_mentions_updated_at on public.kg_entity_mentions;
create trigger set_kg_entity_mentions_updated_at
before insert or update on public.kg_entity_mentions
for each row execute function public.set_updated_at();

create table public.kg_evidence (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  chunk_id uuid not null,
  entity_id uuid,
  relation_id uuid,
  document_hash text,
  snippet text,
  anchor jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (num_nonnulls(entity_id, relation_id) >= 1),
  foreign key (workspace_id, chunk_id)
    references public.kg_chunks (workspace_id, id) on delete cascade,
  foreign key (workspace_id, entity_id)
    references public.kg_entities (workspace_id, id) on delete cascade,
  foreign key (workspace_id, relation_id)
    references public.kg_relations (workspace_id, id) on delete cascade
);

create index kg_evidence_workspace_relation_idx
  on public.kg_evidence (workspace_id, relation_id);
create index kg_evidence_workspace_entity_idx
  on public.kg_evidence (workspace_id, entity_id);
create index kg_evidence_workspace_chunk_idx
  on public.kg_evidence (workspace_id, chunk_id);

drop trigger if exists set_kg_evidence_updated_at on public.kg_evidence;
create trigger set_kg_evidence_updated_at
before insert or update on public.kg_evidence
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Communities
-- ---------------------------------------------------------------------------

create table public.kg_communities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  level integer not null default 0 check (level >= 0),
  key text not null,
  title text not null default '',
  summary text not null default '',
  member_count integer not null default 0 check (member_count >= 0),
  model text,
  model_version text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, level, key),
  unique (workspace_id, id)
);

create index kg_communities_workspace_idx
  on public.kg_communities (workspace_id);

drop trigger if exists set_kg_communities_updated_at on public.kg_communities;
create trigger set_kg_communities_updated_at
before insert or update on public.kg_communities
for each row execute function public.set_updated_at();

create table public.kg_community_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  community_id uuid not null,
  entity_id uuid,
  chunk_id uuid,
  weight double precision not null default 1,
  created_at timestamptz not null default now(),
  check (num_nonnulls(entity_id, chunk_id) >= 1),
  foreign key (workspace_id, community_id)
    references public.kg_communities (workspace_id, id) on delete cascade,
  foreign key (workspace_id, entity_id)
    references public.kg_entities (workspace_id, id) on delete cascade,
  foreign key (workspace_id, chunk_id)
    references public.kg_chunks (workspace_id, id) on delete cascade
);

create unique index kg_community_members_entity_uidx
  on public.kg_community_members (community_id, entity_id)
  where entity_id is not null;
create unique index kg_community_members_chunk_uidx
  on public.kg_community_members (community_id, chunk_id)
  where chunk_id is not null;
create index kg_community_members_workspace_idx
  on public.kg_community_members (workspace_id);

-- ---------------------------------------------------------------------------
-- Index metadata, usage, and rate limits
-- ---------------------------------------------------------------------------

create table public.kg_index_meta (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  schema_version integer not null default 1,
  index_version integer not null default 1,
  chunker_version integer not null default 1,
  embedding_model text,
  embedding_dim integer,
  extraction_model text,
  community_model text,
  reranker_model text,
  status text not null default 'idle'
    check (status in ('idle', 'indexing', 'ready', 'error')),
  error text,
  document_count integer not null default 0,
  chunk_count integer not null default 0,
  entity_count integer not null default 0,
  relation_count integer not null default 0,
  community_count integer not null default 0,
  built_at timestamptz,
  updated_at timestamptz not null default now()
);

drop trigger if exists set_kg_index_meta_updated_at on public.kg_index_meta;
create trigger set_kg_index_meta_updated_at
before insert or update on public.kg_index_meta
for each row execute function public.set_updated_at();

create table public.kg_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  period_start date not null,
  questions_count integer not null default 0 check (questions_count >= 0),
  retrieve_count integer not null default 0 check (retrieve_count >= 0),
  ingest_count integer not null default 0 check (ingest_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, workspace_id, period_start)
);

create index kg_usage_workspace_period_idx
  on public.kg_usage (workspace_id, period_start);

drop trigger if exists set_kg_usage_updated_at on public.kg_usage;
create trigger set_kg_usage_updated_at
before insert or update on public.kg_usage
for each row execute function public.set_updated_at();

create table public.kg_rate_limits (
  user_id uuid not null references auth.users (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  action text not null check (action in ('ingest', 'retrieve', 'ask', 'remove')),
  window_start timestamptz not null,
  count integer not null default 0 check (count >= 0),
  primary key (user_id, workspace_id, action, window_start)
);

-- ---------------------------------------------------------------------------
-- Row-level security: clients read only enabled owned/workspace-visible rows
-- while holding an effective `ask` entitlement. No client writes.
-- ---------------------------------------------------------------------------

alter table public.kg_documents enable row level security;
alter table public.kg_chunks enable row level security;
alter table public.kg_entities enable row level security;
alter table public.kg_relations enable row level security;
alter table public.kg_entity_mentions enable row level security;
alter table public.kg_evidence enable row level security;
alter table public.kg_communities enable row level security;
alter table public.kg_community_members enable row level security;
alter table public.kg_index_meta enable row level security;
alter table public.kg_usage enable row level security;
alter table public.kg_rate_limits enable row level security;

revoke all on table public.kg_documents from public, anon, authenticated;
revoke all on table public.kg_chunks from public, anon, authenticated;
revoke all on table public.kg_entities from public, anon, authenticated;
revoke all on table public.kg_relations from public, anon, authenticated;
revoke all on table public.kg_entity_mentions from public, anon, authenticated;
revoke all on table public.kg_evidence from public, anon, authenticated;
revoke all on table public.kg_communities from public, anon, authenticated;
revoke all on table public.kg_community_members from public, anon, authenticated;
revoke all on table public.kg_index_meta from public, anon, authenticated;
revoke all on table public.kg_usage from public, anon, authenticated;
revoke all on table public.kg_rate_limits from public, anon, authenticated;

grant select on table public.kg_documents to authenticated;
grant select on table public.kg_chunks to authenticated;
grant select on table public.kg_entities to authenticated;
grant select on table public.kg_relations to authenticated;
grant select on table public.kg_entity_mentions to authenticated;
grant select on table public.kg_evidence to authenticated;
grant select on table public.kg_communities to authenticated;
grant select on table public.kg_community_members to authenticated;
grant select on table public.kg_index_meta to authenticated;
grant select on table public.kg_usage to authenticated;

grant all on table public.kg_documents to service_role;
grant all on table public.kg_chunks to service_role;
grant all on table public.kg_entities to service_role;
grant all on table public.kg_relations to service_role;
grant all on table public.kg_entity_mentions to service_role;
grant all on table public.kg_evidence to service_role;
grant all on table public.kg_communities to service_role;
grant all on table public.kg_community_members to service_role;
grant all on table public.kg_index_meta to service_role;
grant all on table public.kg_usage to service_role;
grant all on table public.kg_rate_limits to service_role;

drop policy if exists kg_documents_select_member on public.kg_documents;
create policy kg_documents_select_member on public.kg_documents
  for select to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_ask_access());

drop policy if exists kg_chunks_select_member on public.kg_chunks;
create policy kg_chunks_select_member on public.kg_chunks
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and public.has_ask_access()
    and exists (
      select 1 from public.kg_documents d
      where d.workspace_id = kg_chunks.workspace_id
        and d.document_hash = kg_chunks.document_hash
        and d.enabled
    )
  );

drop policy if exists kg_entities_select_member on public.kg_entities;
create policy kg_entities_select_member on public.kg_entities
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and public.has_ask_access()
    and exists (
      select 1 from public.kg_documents d
      where d.workspace_id = kg_entities.workspace_id and d.enabled
    )
  );

drop policy if exists kg_relations_select_member on public.kg_relations;
create policy kg_relations_select_member on public.kg_relations
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and public.has_ask_access()
    and exists (
      select 1 from public.kg_documents d
      where d.workspace_id = kg_relations.workspace_id and d.enabled
    )
  );

drop policy if exists kg_entity_mentions_select_member on public.kg_entity_mentions;
create policy kg_entity_mentions_select_member on public.kg_entity_mentions
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and public.has_ask_access()
    and exists (
      select 1 from public.kg_documents d
      where d.workspace_id = kg_entity_mentions.workspace_id
        and d.document_hash = kg_entity_mentions.document_hash
        and d.enabled
    )
  );

drop policy if exists kg_evidence_select_member on public.kg_evidence;
create policy kg_evidence_select_member on public.kg_evidence
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and public.has_ask_access()
    and exists (
      select 1 from public.kg_documents d
      where d.workspace_id = kg_evidence.workspace_id
        and d.document_hash = kg_evidence.document_hash
        and d.enabled
    )
  );

drop policy if exists kg_communities_select_member on public.kg_communities;
create policy kg_communities_select_member on public.kg_communities
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and public.has_ask_access()
    and exists (
      select 1 from public.kg_documents d
      where d.workspace_id = kg_communities.workspace_id and d.enabled
    )
  );

drop policy if exists kg_community_members_select_member on public.kg_community_members;
create policy kg_community_members_select_member on public.kg_community_members
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and public.has_ask_access()
    and exists (
      select 1 from public.kg_documents d
      where d.workspace_id = kg_community_members.workspace_id and d.enabled
    )
  );

drop policy if exists kg_index_meta_select_member on public.kg_index_meta;
create policy kg_index_meta_select_member on public.kg_index_meta
  for select to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_ask_access());

drop policy if exists kg_usage_select_member on public.kg_usage;
create policy kg_usage_select_member on public.kg_usage
  for select to authenticated
  using (
    user_id = auth.uid()
    and public.is_workspace_member(workspace_id)
    and public.has_ask_access()
  );

-- kg_rate_limits has RLS enabled and no client grants/policies.

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- Parse a vector literal safely; invalid text or wrong dimensions yield null
-- instead of raising, so retrieval degrades to vector-less search.
create or replace function public.kg_embedding_from_text(p_text text)
returns vector(1536)
language plpgsql
immutable
set search_path = public, extensions, pg_temp
as $$
begin
  if p_text is null or btrim(p_text) = '' then
    return null;
  end if;
  return p_text::vector(1536);
exception when others then
  return null;
end;
$$;

revoke all on function public.kg_embedding_from_text(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Hybrid candidates for an explicit user (service role only)
-- ---------------------------------------------------------------------------

create or replace function public.kg_hybrid_candidates_for_user(
  p_user_id uuid,
  p_workspace_id uuid,
  p_query_text text,
  p_query_embedding text default null,
  p_mode text default 'local',
  p_limit integer default 12,
  p_format text default null,
  p_tag text default null,
  p_document_hashes text[] default null
)
returns table (
  chunk_id uuid,
  document_hash text,
  title text,
  format text,
  tags text[],
  chunk_index integer,
  content text,
  content_hash text,
  token_count integer,
  chapter_id text,
  chapter_title text,
  paragraph_id text,
  block_id text,
  page_start integer,
  page_end integer,
  section text,
  anchor jsonb,
  lexical_rank integer,
  vector_rank integer,
  graph_rank integer,
  community_rank integer,
  lexical_score double precision,
  vector_score double precision,
  graph_score double precision,
  community_score double precision,
  hybrid_score double precision,
  matched_entities jsonb,
  graph_path jsonb,
  community_id uuid,
  community_title text,
  community_summary text
)
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
with recursive guard as (
  select (
    p_user_id is not null
    and p_workspace_id is not null
    and exists (
      select 1
      from public.workspace_members m
      where m.workspace_id = p_workspace_id
        and m.user_id = p_user_id
    )
  ) as ok
),
query_terms as (
  select
    greatest(1, least(coalesce(p_limit, 12), 50)) as lim,
    greatest(1, least(coalesce(p_limit, 12), 50)) * 4 as max_rows,
    lower(coalesce(p_mode, 'local')) <> 'local' as use_community,
    nullif(btrim(left(coalesce(p_query_text, ''), 500)), '') as qtext,
    public.kg_embedding_from_text(p_query_embedding) as qvec,
    case
      when nullif(btrim(left(coalesce(p_query_text, ''), 500)), '') is null then null
      else plainto_tsquery('english', btrim(left(coalesce(p_query_text, ''), 500)))
    end as tsq
),
tokens as (
  select distinct tok
  from query_terms qt
  cross join lateral regexp_split_to_table(lower(qt.qtext), '[^a-z0-9]+') as tok
  where qt.qtext is not null
    and tok <> ''
),
docs as (
  select d.*
  from public.kg_documents d
  cross join guard g
  where g.ok
    and d.workspace_id = p_workspace_id
    and d.enabled
    and (p_format is null or d.format = p_format)
    and (p_tag is null or d.tags @> array[p_tag])
    and (p_document_hashes is null or d.document_hash = any (p_document_hashes))
),
chunks as (
  select
    c.id,
    c.workspace_id,
    c.document_hash,
    c.chunk_index,
    c.content,
    c.content_hash,
    c.token_count,
    c.embedding,
    c.search_vector,
    c.chapter_id,
    c.chapter_title,
    c.paragraph_id,
    c.block_id,
    c.page_start,
    c.page_end,
    c.section,
    c.anchor,
    d.title,
    d.format,
    d.tags
  from public.kg_chunks c
  join docs d
    on d.workspace_id = c.workspace_id
   and d.document_hash = c.document_hash
),
lexical_scores as (
  select
    c.id as chunk_id,
    ts_rank_cd(c.search_vector, qt.tsq)::double precision as score,
    row_number() over (
      order by ts_rank_cd(c.search_vector, qt.tsq) desc,
               c.content_hash asc,
               c.id asc
    )::integer as rn
  from chunks c
  cross join query_terms qt
  where qt.tsq is not null
    and c.search_vector @@ qt.tsq
),
vector_scores as (
  select
    c.id as chunk_id,
    (1 - (c.embedding <=> qt.qvec))::double precision as score,
    row_number() over (
      order by (c.embedding <=> qt.qvec) asc,
               c.content_hash asc,
               c.id asc
    )::integer as rn
  from chunks c
  cross join query_terms qt
  where qt.qvec is not null
    and c.embedding is not null
),
seed_entities as (
  select e.id, e.display_name, e.normalized_name
  from public.kg_entities e
  cross join query_terms qt
  where e.workspace_id = p_workspace_id
    and qt.qtext is not null
    and exists (select 1 from docs)
    and (
      e.normalized_name in (select tok from tokens)
      or lower(btrim(coalesce(e.display_name, ''))) in (select tok from tokens)
      or exists (
        select 1
        from unnest(e.aliases) a
        where lower(btrim(a)) in (select tok from tokens)
      )
      or (
        char_length(e.normalized_name) >= 3
        and position(e.normalized_name in lower(qt.qtext)) > 0
      )
    )
),
entity_walk as (
  select se.id, 0 as depth
  from seed_entities se
  union
  select
    case
      when r.from_entity_id = w.id then r.to_entity_id
      else r.from_entity_id
    end as id,
    w.depth + 1 as depth
  from entity_walk w
  join public.kg_relations r
    on r.workspace_id = p_workspace_id
   and (r.from_entity_id = w.id or r.to_entity_id = w.id)
  where w.depth < 2
),
entity_walk_min as (
  select id, min(depth) as depth
  from entity_walk
  group by id
),
relation_walk as (
  select
    r.id,
    r.from_entity_id,
    r.to_entity_id,
    r.kind,
    r.weight,
    least(w.depth + 1, 2) as depth
  from entity_walk_min w
  join public.kg_relations r
    on r.workspace_id = p_workspace_id
   and (r.from_entity_id = w.id or r.to_entity_id = w.id)
  where w.depth < 2
),
relation_walk_min as (
  select
    id, from_entity_id, to_entity_id, kind, weight, min(depth) as depth
  from relation_walk
  group by id, from_entity_id, to_entity_id, kind, weight
),
graph_chunks_raw as (
  select
    m.chunk_id,
    power(0.5, least(w.depth, 3)) / greatest(e.mention_count, 1) as score
  from entity_walk_min w
  join public.kg_entities e
    on e.workspace_id = p_workspace_id and e.id = w.id
  join public.kg_entity_mentions m
    on m.workspace_id = p_workspace_id and m.entity_id = w.id
  union all
  select
    ev.chunk_id,
    power(0.5, least(rw.depth, 3)) * greatest(rw.weight, 0) as score
  from relation_walk_min rw
  join public.kg_evidence ev
    on ev.workspace_id = p_workspace_id
   and ev.relation_id = rw.id
  where ev.chunk_id is not null
),
graph_scores as (
  select chunk_id, sum(score)::double precision as score
  from graph_chunks_raw
  group by chunk_id
),
graph_ranked as (
  select
    gs.chunk_id,
    gs.score,
    row_number() over (
      order by gs.score desc, c.content_hash asc, gs.chunk_id asc
    )::integer as rn
  from graph_scores gs
  join chunks c on c.id = gs.chunk_id
),
me_agg as (
  select jsonb_agg(
    jsonb_build_object(
      'id', e.id,
      'name', case when coalesce(e.display_name, '') <> '' then e.display_name else e.normalized_name end,
      'kind', e.kind,
      'score', power(0.5, least(w.depth, 3))::double precision
    )
    order by w.depth asc, e.normalized_name asc
  ) as value
  from entity_walk_min w
  join public.kg_entities e
    on e.workspace_id = p_workspace_id and e.id = w.id
),
gp_agg as (
  select jsonb_agg(
    jsonb_build_object(
      'fromEntityId', rw.from_entity_id,
      'fromEntityName', coalesce(nullif(fe.display_name, ''), fe.normalized_name),
      'toEntityId', rw.to_entity_id,
      'toEntityName', coalesce(nullif(te.display_name, ''), te.normalized_name),
      'kind', rw.kind,
      'weight', rw.weight
    )
    order by rw.weight desc, rw.kind asc, rw.id asc
  ) as value
  from relation_walk_min rw
  join public.kg_entities fe
    on fe.workspace_id = p_workspace_id and fe.id = rw.from_entity_id
  join public.kg_entities te
    on te.workspace_id = p_workspace_id and te.id = rw.to_entity_id
),
community_matches as (
  select
    cm.id,
    cm.title,
    cm.summary,
    cm.member_count,
    (
      case
        when qt.tsq is not null
          and to_tsvector('english', coalesce(cm.title, '') || ' ' || coalesce(cm.summary, '')) @@ qt.tsq
        then 1.0::double precision
        else 0.0::double precision
      end
      + case
          when exists (
            select 1
            from tokens tok
            where length(tok) >= 2
              and (
                lower(coalesce(cm.title, '')) like '%' || tok || '%'
                or lower(coalesce(cm.summary, '')) like '%' || tok || '%'
              )
          ) then 0.5::double precision
          else 0.0::double precision
        end
      + 0.5::double precision * coalesce((
          select count(distinct w.id)
          from public.kg_community_members cme
          join entity_walk_min w on w.id = cme.entity_id
          where cme.workspace_id = p_workspace_id
            and cme.community_id = cm.id
        ), 0)
    ) as score
  from public.kg_communities cm
  cross join query_terms qt
  where cm.workspace_id = p_workspace_id
    and qt.use_community
    and exists (select 1 from docs)
),
community_hits as (
  select *
  from community_matches
  where score > 0
),
community_chunks_raw as (
  select
    ch.chunk_id,
    cm.id as community_id,
    cm.title,
    cm.summary,
    cm.score
  from community_hits cm
  join lateral (
    select m.chunk_id
    from public.kg_community_members cme
    join public.kg_entity_mentions m
      on m.workspace_id = cme.workspace_id
     and m.entity_id = cme.entity_id
    where cme.workspace_id = p_workspace_id
      and cme.community_id = cm.id
      and cme.entity_id is not null
    union
    select cme.chunk_id
    from public.kg_community_members cme
    where cme.workspace_id = p_workspace_id
      and cme.community_id = cm.id
      and cme.chunk_id is not null
  ) ch on true
),
community_per_chunk as (
  select
    ccr.chunk_id,
    ccr.community_id,
    ccr.title,
    ccr.summary,
    sum(ccr.score)::double precision as score
  from community_chunks_raw ccr
  group by ccr.chunk_id, ccr.community_id, ccr.title, ccr.summary
),
community_pick as (
  select distinct on (cpc.chunk_id)
    cpc.chunk_id,
    cpc.community_id,
    cpc.title,
    cpc.summary,
    cpc.score
  from community_per_chunk cpc
  order by cpc.chunk_id, cpc.score desc, cpc.community_id asc
),
community_ranked as (
  select
    cp.*,
    row_number() over (
      order by cp.score desc, c.content_hash asc, cp.chunk_id asc
    )::integer as rn
  from community_pick cp
  join chunks c on c.id = cp.chunk_id
),
scored as (
  select
    c.id as chunk_id,
    c.document_hash,
    c.title,
    c.format,
    c.tags,
    c.chunk_index,
    c.content,
    c.content_hash,
    c.token_count,
    c.chapter_id,
    c.chapter_title,
    c.paragraph_id,
    c.block_id,
    c.page_start,
    c.page_end,
    c.section,
    c.anchor,
    l.rn as lexical_rank,
    v.rn as vector_rank,
    gr.rn as graph_rank,
    cr.rn as community_rank,
    l.score as lexical_score,
    v.score as vector_score,
    gr.score as graph_score,
    cr.score as community_score,
    (
      coalesce(case when l.rn is not null then 1.0::double precision / (60 + l.rn) end, 0)
      + coalesce(case when v.rn is not null then 1.0::double precision / (60 + v.rn) end, 0)
      + coalesce(case when gr.rn is not null then 1.0::double precision / (60 + gr.rn) end, 0)
      + coalesce(case when cr.rn is not null then 1.0::double precision / (60 + cr.rn) end, 0)
    )::double precision as hybrid_score,
    case when gr.rn is not null then coalesce(me.value, '[]'::jsonb) else '[]'::jsonb end as matched_entities,
    case when gr.rn is not null then coalesce(gp.value, '[]'::jsonb) else '[]'::jsonb end as graph_path,
    cr.community_id,
    cr.title as community_title,
    cr.summary as community_summary
  from chunks c
  left join lexical_scores l on l.chunk_id = c.id
  left join vector_scores v on v.chunk_id = c.id
  left join graph_ranked gr on gr.chunk_id = c.id
  left join community_ranked cr on cr.chunk_id = c.id
  left join me_agg me on true
  left join gp_agg gp on true
  where l.rn is not null
     or v.rn is not null
     or gr.rn is not null
     or cr.rn is not null
)
select
  s.chunk_id,
  s.document_hash,
  s.title,
  s.format,
  s.tags,
  s.chunk_index,
  s.content,
  s.content_hash,
  s.token_count,
  s.chapter_id,
  s.chapter_title,
  s.paragraph_id,
  s.block_id,
  s.page_start,
  s.page_end,
  s.section,
  s.anchor,
  s.lexical_rank,
  s.vector_rank,
  s.graph_rank,
  s.community_rank,
  s.lexical_score,
  s.vector_score,
  s.graph_score,
  s.community_score,
  s.hybrid_score,
  s.matched_entities,
  s.graph_path,
  s.community_id,
  s.community_title,
  s.community_summary
from scored s
cross join query_terms qt
order by s.hybrid_score desc, s.content_hash asc, s.chunk_id asc
limit (select max_rows from query_terms);
$$;

revoke all on function public.kg_hybrid_candidates_for_user(
  uuid, uuid, text, text, text, integer, text, text, text[]
) from public, anon, authenticated;
grant execute on function public.kg_hybrid_candidates_for_user(
  uuid, uuid, text, text, text, integer, text, text, text[]
) to service_role;

create or replace function public.kg_hybrid_candidates(
  p_workspace_id uuid,
  p_query_text text,
  p_query_embedding text default null,
  p_mode text default 'local',
  p_limit integer default 12,
  p_format text default null,
  p_tag text default null,
  p_document_hashes text[] default null
)
returns table (
  chunk_id uuid,
  document_hash text,
  title text,
  format text,
  tags text[],
  chunk_index integer,
  content text,
  content_hash text,
  token_count integer,
  chapter_id text,
  chapter_title text,
  paragraph_id text,
  block_id text,
  page_start integer,
  page_end integer,
  section text,
  anchor jsonb,
  lexical_rank integer,
  vector_rank integer,
  graph_rank integer,
  community_rank integer,
  lexical_score double precision,
  vector_score double precision,
  graph_score double precision,
  community_score double precision,
  hybrid_score double precision,
  matched_entities jsonb,
  graph_path jsonb,
  community_id uuid,
  community_title text,
  community_summary text
)
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select *
  from public.kg_hybrid_candidates_for_user(
    auth.uid(),
    p_workspace_id,
    p_query_text,
    p_query_embedding,
    p_mode,
    p_limit,
    p_format,
    p_tag,
    p_document_hashes
  )
  where auth.uid() is not null
    and public.is_workspace_member(p_workspace_id)
    and public.has_ask_access();
$$;

revoke all on function public.kg_hybrid_candidates(
  uuid, text, text, text, integer, text, text, text[]
) from public, anon;
grant execute on function public.kg_hybrid_candidates(
  uuid, text, text, text, integer, text, text, text[]
) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Community summaries
-- ---------------------------------------------------------------------------

create or replace function public.kg_community_summaries_for_user(
  p_user_id uuid,
  p_workspace_id uuid,
  p_query_text text,
  p_limit integer default 5
)
returns table (
  id uuid,
  level integer,
  title text,
  summary text,
  member_count integer,
  score double precision,
  model text,
  model_version text,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
with guard as (
  select (
    p_user_id is not null
    and p_workspace_id is not null
    and exists (
      select 1
      from public.workspace_members m
      where m.workspace_id = p_workspace_id
        and m.user_id = p_user_id
    )
  ) as ok
),
q as (
  select
    greatest(1, least(coalesce(p_limit, 5), 50)) as lim,
    nullif(btrim(left(coalesce(p_query_text, ''), 500)), '') as qtext,
    case
      when nullif(btrim(left(coalesce(p_query_text, ''), 500)), '') is null then null
      else plainto_tsquery('english', btrim(left(coalesce(p_query_text, ''), 500)))
    end as tsq
),
tokens as (
  select distinct tok
  from q
  cross join lateral regexp_split_to_table(lower(q.qtext), '[^a-z0-9]+') as tok
  where q.qtext is not null
    and tok <> ''
),
matches as (
  select
    c.id,
    c.level,
    c.title,
    c.summary,
    c.member_count,
    c.model,
    c.model_version,
    c.updated_at,
    (
      case
        when qt.tsq is not null
          and to_tsvector('english', coalesce(c.title, '') || ' ' || coalesce(c.summary, '')) @@ qt.tsq
        then ts_rank_cd(
          to_tsvector('english', coalesce(c.title, '') || ' ' || coalesce(c.summary, '')),
          qt.tsq
        )::double precision
        else 0.0::double precision
      end
      + (
        select count(*)::double precision * 0.25
        from tokens tok
        where length(tok) >= 2
          and (
            lower(coalesce(c.title, '')) like '%' || tok || '%'
            or lower(coalesce(c.summary, '')) like '%' || tok || '%'
          )
      )
    ) as score
  from public.kg_communities c
  cross join q qt
  cross join guard g
  where g.ok
    and c.workspace_id = p_workspace_id
    and exists (
      select 1
      from public.kg_documents d
      where d.workspace_id = p_workspace_id
        and d.enabled
    )
)
select
  m.id,
  m.level,
  m.title,
  m.summary,
  m.member_count,
  m.score,
  m.model,
  m.model_version,
  m.updated_at
from matches m
cross join q
where m.score > 0
order by m.score desc, m.member_count desc, m.id asc
limit (select lim from q);
$$;

revoke all on function public.kg_community_summaries_for_user(uuid, uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.kg_community_summaries_for_user(uuid, uuid, text, integer)
  to service_role;

create or replace function public.kg_community_summaries(
  p_workspace_id uuid,
  p_query_text text,
  p_limit integer default 5
)
returns table (
  id uuid,
  level integer,
  title text,
  summary text,
  member_count integer,
  score double precision,
  model text,
  model_version text,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select *
  from public.kg_community_summaries_for_user(
    auth.uid(),
    p_workspace_id,
    p_query_text,
    p_limit
  )
  where auth.uid() is not null
    and public.is_workspace_member(p_workspace_id)
    and public.has_ask_access();
$$;

revoke all on function public.kg_community_summaries(uuid, text, integer) from public, anon;
grant execute on function public.kg_community_summaries(uuid, text, integer)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Quota and rate helpers (service role only)
-- ---------------------------------------------------------------------------

create or replace function public.kg_consume_question(
  p_user_id uuid,
  p_workspace_id uuid,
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
  if p_user_id is null or p_workspace_id is null or p_period_start is null then
    return jsonb_build_object(
      'allowed', false,
      'used', 0,
      'limit', v_limit,
      'remaining', 0,
      'period_start', p_period_start,
      'workspace_id', p_workspace_id
    );
  end if;

  if v_limit > 0 then
    insert into public.kg_usage (user_id, workspace_id, period_start, questions_count)
    values (p_user_id, p_workspace_id, p_period_start, 1)
    on conflict (user_id, workspace_id, period_start) do update
      set questions_count = public.kg_usage.questions_count + 1,
          updated_at = now()
      where public.kg_usage.questions_count < v_limit
    returning questions_count into v_count;

    if v_count is not null then
      return jsonb_build_object(
        'allowed', true,
        'used', v_count,
        'limit', v_limit,
        'remaining', greatest(v_limit - v_count, 0),
        'period_start', p_period_start,
        'workspace_id', p_workspace_id
      );
    end if;
  end if;

  select coalesce(max(questions_count), 0)
    into v_count
    from public.kg_usage
   where user_id = p_user_id
     and workspace_id = p_workspace_id
     and period_start = p_period_start;

  return jsonb_build_object(
    'allowed', false,
    'used', v_count,
    'limit', v_limit,
    'remaining', 0,
    'period_start', p_period_start,
    'workspace_id', p_workspace_id
  );
end;
$$;

revoke all on function public.kg_consume_question(uuid, uuid, date, integer)
  from public, anon, authenticated;
grant execute on function public.kg_consume_question(uuid, uuid, date, integer)
  to service_role;

create or replace function public.kg_note_retrieval(
  p_user_id uuid,
  p_workspace_id uuid,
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
  if p_user_id is null or p_workspace_id is null or p_period_start is null then
    return 0;
  end if;
  insert into public.kg_usage (user_id, workspace_id, period_start, retrieve_count)
  values (p_user_id, p_workspace_id, p_period_start, 1)
  on conflict (user_id, workspace_id, period_start) do update
    set retrieve_count = public.kg_usage.retrieve_count + 1,
        updated_at = now()
  returning retrieve_count into v_count;
  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.kg_note_retrieval(uuid, uuid, date)
  from public, anon, authenticated;
grant execute on function public.kg_note_retrieval(uuid, uuid, date) to service_role;

create or replace function public.kg_note_ingestion(
  p_user_id uuid,
  p_workspace_id uuid,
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
  if p_user_id is null or p_workspace_id is null or p_period_start is null then
    return 0;
  end if;
  insert into public.kg_usage (user_id, workspace_id, period_start, ingest_count)
  values (p_user_id, p_workspace_id, p_period_start, 1)
  on conflict (user_id, workspace_id, period_start) do update
    set ingest_count = public.kg_usage.ingest_count + 1,
        updated_at = now()
  returning ingest_count into v_count;
  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.kg_note_ingestion(uuid, uuid, date)
  from public, anon, authenticated;
grant execute on function public.kg_note_ingestion(uuid, uuid, date) to service_role;

create or replace function public.kg_check_rate(
  p_user_id uuid,
  p_workspace_id uuid,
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
  if p_user_id is null
     or p_workspace_id is null
     or p_action not in ('ingest', 'retrieve', 'ask', 'remove') then
    return false;
  end if;
  if v_limit <= 0 then
    return false;
  end if;

  v_start := to_timestamp(
    floor(extract(epoch from coalesce(p_now, now())) / v_window) * v_window
  );

  insert into public.kg_rate_limits (user_id, workspace_id, action, window_start, count)
  values (p_user_id, p_workspace_id, p_action, v_start, 1)
  on conflict (user_id, workspace_id, action, window_start) do update
    set count = public.kg_rate_limits.count + 1
  returning count into v_count;

  -- Opportunistic cleanup of old windows for this user/workspace/action.
  delete from public.kg_rate_limits
   where user_id = p_user_id
     and workspace_id = p_workspace_id
     and action = p_action
     and window_start < v_start - interval '1 day';

  return coalesce(v_count, 0) <= v_limit;
end;
$$;

revoke all on function public.kg_check_rate(uuid, uuid, text, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.kg_check_rate(uuid, uuid, text, integer, integer, timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- Pruning and removal
-- ---------------------------------------------------------------------------

create or replace function public.kg_prune_workspace(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_workspace_id is null then
    return;
  end if;
  if not exists (select 1 from public.workspaces w where w.id = p_workspace_id) then
    return;
  end if;

  -- Relations must have at least one backing kg_evidence row. When a document
  -- or chunk is removed, its evidence rows cascade; delete now-orphan relations
  -- regardless of stale evidence jsonb snapshots.
  delete from public.kg_relations r
   where r.workspace_id = p_workspace_id
     and not exists (
       select 1
       from public.kg_evidence e
       where e.workspace_id = r.workspace_id
         and e.relation_id = r.id
     );

  -- Drop stale JSON evidence entries for removed chunks from remaining
  -- relations so deleted document text does not linger in graph snapshots.
  update public.kg_relations r
     set evidence = coalesce(
       (
         select jsonb_agg(entry order by ord)
         from jsonb_array_elements(
           case
             when jsonb_typeof(r.evidence) = 'array' then r.evidence
             else '[]'::jsonb
           end
         ) with ordinality as t(entry, ord)
         where exists (
           select 1
           from public.kg_evidence e
           where e.workspace_id = r.workspace_id
             and e.relation_id = r.id
             and e.chunk_id::text = (entry->>'chunkId')
         )
       ),
       '[]'::jsonb
     )
   where r.workspace_id = p_workspace_id
     and jsonb_typeof(r.evidence) = 'array'
     and exists (
       select 1
       from jsonb_array_elements(
         case
           when jsonb_typeof(r.evidence) = 'array' then r.evidence
           else '[]'::jsonb
         end
       ) as stale(entry)
       where stale.entry->>'chunkId' is null
          or not exists (
            select 1
            from public.kg_evidence e
            where e.workspace_id = r.workspace_id
              and e.relation_id = r.id
              and e.chunk_id::text = stale.entry->>'chunkId'
          )
     );

  -- Entities with no mentions, no evidence, and no relations.
  delete from public.kg_entities ent
   where ent.workspace_id = p_workspace_id
     and not exists (
       select 1
       from public.kg_entity_mentions m
       where m.workspace_id = ent.workspace_id
         and m.entity_id = ent.id
     )
     and not exists (
       select 1
       from public.kg_evidence e
       where e.workspace_id = ent.workspace_id
         and e.entity_id = ent.id
     )
     and not exists (
       select 1
       from public.kg_relations r
       where r.workspace_id = ent.workspace_id
         and (r.from_entity_id = ent.id or r.to_entity_id = ent.id)
     );

  -- Community members referencing missing entities/chunks.
  delete from public.kg_community_members cm
   where cm.workspace_id = p_workspace_id
     and (
       (
         cm.entity_id is not null
         and not exists (
           select 1
           from public.kg_entities e
           where e.workspace_id = cm.workspace_id
             and e.id = cm.entity_id
         )
       )
       or (
         cm.chunk_id is not null
         and not exists (
           select 1
           from public.kg_chunks c
           where c.workspace_id = cm.workspace_id
             and c.id = cm.chunk_id
         )
       )
     );

  -- Communities with no members left.
  delete from public.kg_communities c
   where c.workspace_id = p_workspace_id
     and not exists (
       select 1
       from public.kg_community_members cm
       where cm.workspace_id = c.workspace_id
         and cm.community_id = c.id
     );

  -- Refresh index metadata counts.
  insert into public.kg_index_meta (
    workspace_id,
    document_count,
    chunk_count,
    entity_count,
    relation_count,
    community_count,
    updated_at
  )
  select
    p_workspace_id,
    (select count(*) from public.kg_documents where workspace_id = p_workspace_id),
    (select count(*) from public.kg_chunks where workspace_id = p_workspace_id),
    (select count(*) from public.kg_entities where workspace_id = p_workspace_id),
    (select count(*) from public.kg_relations where workspace_id = p_workspace_id),
    (select count(*) from public.kg_communities where workspace_id = p_workspace_id),
    now()
  on conflict (workspace_id) do update
    set document_count = excluded.document_count,
        chunk_count = excluded.chunk_count,
        entity_count = excluded.entity_count,
        relation_count = excluded.relation_count,
        community_count = excluded.community_count,
        updated_at = now();
end;
$$;

revoke all on function public.kg_prune_workspace(uuid) from public, anon, authenticated;
grant execute on function public.kg_prune_workspace(uuid) to service_role;

create or replace function public.kg_remove_document(
  p_workspace_id uuid,
  p_document_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows integer := 0;
begin
  if p_workspace_id is not null and p_document_hash is not null then
    delete from public.kg_documents
     where workspace_id = p_workspace_id
       and document_hash = p_document_hash;
    get diagnostics v_rows = row_count;
  end if;

  return jsonb_build_object(
    'ok', true,
    'removed', v_rows > 0,
    'document_hash', p_document_hash
  );
end;
$$;

revoke all on function public.kg_remove_document(uuid, text) from public, anon, authenticated;
grant execute on function public.kg_remove_document(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- Deletion hooks
-- ---------------------------------------------------------------------------

create or replace function public.kg_prune_on_document_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
    -- Remove the document's evidence/mentions/chunks explicitly before
    -- pruning. FK cascade triggers are queued after this AFTER DELETE trigger,
    -- so relying on them alone would let prune run against stale rows.
    delete from public.kg_evidence e
     where e.workspace_id = old.workspace_id
       and (
         e.document_hash = old.document_hash
         or e.chunk_id in (
           select c.id
           from public.kg_chunks c
           where c.workspace_id = old.workspace_id
             and c.document_hash = old.document_hash
         )
       );
    delete from public.kg_entity_mentions m
     where m.workspace_id = old.workspace_id
       and (
         m.document_hash = old.document_hash
         or m.chunk_id in (
           select c.id
           from public.kg_chunks c
           where c.workspace_id = old.workspace_id
             and c.document_hash = old.document_hash
         )
       );
    delete from public.kg_chunks c
     where c.workspace_id = old.workspace_id
       and c.document_hash = old.document_hash;
    perform public.kg_prune_workspace(old.workspace_id);
  end if;
  return old;
end;
$$;

revoke all on function public.kg_prune_on_document_delete() from public, anon, authenticated;

drop trigger if exists kg_documents_delete_prune on public.kg_documents;
create trigger kg_documents_delete_prune
after delete on public.kg_documents
for each row execute function public.kg_prune_on_document_delete();

create or replace function public.synced_documents_kg_cleanup()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.kg_documents
   where workspace_id = old.workspace_id
     and document_hash = old.document_hash;
  return old;
end;
$$;

revoke all on function public.synced_documents_kg_cleanup() from public, anon, authenticated;

drop trigger if exists synced_documents_kg_delete_cleanup on public.synced_documents;
create trigger synced_documents_kg_delete_cleanup
after delete on public.synced_documents
for each row execute function public.synced_documents_kg_cleanup();

drop trigger if exists synced_documents_kg_tombstone_cleanup on public.synced_documents;
create trigger synced_documents_kg_tombstone_cleanup
after update of deleted_at on public.synced_documents
for each row
when (new.deleted_at is not null and old.deleted_at is null)
execute function public.synced_documents_kg_cleanup();

-- ---------------------------------------------------------------------------
-- Retention purge: preserve old sync/RAG behavior and also purge workspace /
-- knowledge-graph data for lapsed hosted accounts. Self-hosted mode is a no-op.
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

    delete from public.synced_collection_documents where user_id = r.user_id;
    delete from public.synced_collections where user_id = r.user_id;
    delete from public.synced_annotations where user_id = r.user_id;
    delete from public.synced_links where user_id = r.user_id;
    delete from public.synced_documents where user_id = r.user_id;
    delete from public.synced_index_meta where user_id = r.user_id;

    delete from public.kg_usage where user_id = r.user_id;
    delete from public.kg_rate_limits where user_id = r.user_id;
    delete from public.workspace_members where user_id = r.user_id;
    delete from public.workspaces where owner_id = r.user_id;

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
