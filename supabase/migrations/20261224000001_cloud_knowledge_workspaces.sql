-- Goosh cloud knowledge workspaces and per-workspace sync tables.
--
-- Every user owns a personal workspace (auto-provisioned on signup and
-- backfilled for existing users). Workspaces can have members; sync rows are
-- scoped to a workspace and are readable/writable by workspace members while
-- they hold an effective sync entitlement (`has_sync_access()`).
-- Self-hosted deployments keep the free sync default; hosted mode gates all
-- synced_* tables by entitlement.

-- ---------------------------------------------------------------------------
-- Workspaces + membership
-- ---------------------------------------------------------------------------

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Personal workspace',
  owner_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index workspaces_owner_idx
  on public.workspaces (owner_id);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index workspace_members_user_idx
  on public.workspace_members (user_id);

-- ---------------------------------------------------------------------------
-- Per-workspace synced knowledge tables
-- ---------------------------------------------------------------------------

create table public.synced_documents (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  document_hash text not null check (char_length(document_hash) between 1 and 200),
  user_id uuid not null references auth.users (id) on delete cascade,
  format text not null
    check (format in ('pdf', 'epub', 'markdown', 'html', 'docx', 'text', 'image')),
  title text not null default '',
  author text not null default '',
  tags text[] not null default '{}',
  content text,
  metadata jsonb not null default '{}'::jsonb,
  added_at timestamptz not null default now(),
  last_opened_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, document_hash)
);

create index synced_documents_workspace_updated_idx
  on public.synced_documents (workspace_id, updated_at);
create index synced_documents_workspace_deleted_idx
  on public.synced_documents (workspace_id, deleted_at);

create table public.synced_links (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  from_document_hash text not null,
  from_chapter_id text,
  from_paragraph_id text,
  from_block_id text,
  target_document_hash text,
  target_title text not null default '',
  target_heading text,
  target_block_id text,
  anchor text,
  label text,
  kind text not null check (kind in ('wikilink', 'mention', 'extract')),
  context_snippet text,
  from_offset integer,
  target_chapter_id text,
  target_paragraph_id text,
  start_offset integer,
  end_offset integer,
  page integer,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index synced_links_workspace_updated_idx
  on public.synced_links (workspace_id, updated_at);
create index synced_links_workspace_deleted_idx
  on public.synced_links (workspace_id, deleted_at);

create table public.synced_annotations (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  document_hash text not null,
  kind text not null
    check (kind in ('highlight', 'bookmark', 'reading_position', 'listening_position')),
  chapter_id text,
  paragraph_id text,
  page_index integer,
  start_offset integer,
  end_offset integer,
  color text,
  text text,
  note text,
  label text,
  percent double precision
    check (percent is null or (percent >= 0 and percent <= 1)),
  finished boolean not null default false,
  char_offset integer,
  anchor jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index synced_annotations_workspace_updated_idx
  on public.synced_annotations (workspace_id, updated_at);
create index synced_annotations_workspace_deleted_idx
  on public.synced_annotations (workspace_id, deleted_at);

create table public.synced_collections (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index synced_collections_workspace_updated_idx
  on public.synced_collections (workspace_id, updated_at);
create index synced_collections_workspace_deleted_idx
  on public.synced_collections (workspace_id, deleted_at);

create table public.synced_collection_documents (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  collection_id text not null,
  document_hash text not null,
  added_at timestamptz not null default now(),
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index synced_collection_documents_workspace_updated_idx
  on public.synced_collection_documents (workspace_id, updated_at);
create index synced_collection_documents_workspace_deleted_idx
  on public.synced_collection_documents (workspace_id, deleted_at);

create table public.synced_index_meta (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  index_version integer not null default 1,
  chunker_version integer not null default 1,
  embedding_model text,
  embedding_dim integer,
  extraction_model text,
  community_model text,
  document_count integer not null default 0,
  chunk_count integer not null default 0,
  entity_count integer not null default 0,
  relation_count integer not null default 0,
  community_count integer not null default 0,
  status text not null default 'idle'
    check (status in ('idle', 'indexing', 'ready', 'error')),
  error text,
  built_at timestamptz,
  updated_at timestamptz not null default now()
);

create index synced_index_meta_workspace_updated_idx
  on public.synced_index_meta (workspace_id, updated_at);

-- ---------------------------------------------------------------------------
-- Server-controlled updated_at timestamps
-- ---------------------------------------------------------------------------

drop trigger if exists set_workspaces_updated_at on public.workspaces;
create trigger set_workspaces_updated_at
before insert or update on public.workspaces
for each row execute function public.set_updated_at();

drop trigger if exists set_workspace_members_updated_at on public.workspace_members;
create trigger set_workspace_members_updated_at
before insert or update on public.workspace_members
for each row execute function public.set_updated_at();

drop trigger if exists set_synced_documents_updated_at on public.synced_documents;
create trigger set_synced_documents_updated_at
before insert or update on public.synced_documents
for each row execute function public.set_updated_at();

drop trigger if exists set_synced_links_updated_at on public.synced_links;
create trigger set_synced_links_updated_at
before insert or update on public.synced_links
for each row execute function public.set_updated_at();

drop trigger if exists set_synced_annotations_updated_at on public.synced_annotations;
create trigger set_synced_annotations_updated_at
before insert or update on public.synced_annotations
for each row execute function public.set_updated_at();

drop trigger if exists set_synced_collections_updated_at on public.synced_collections;
create trigger set_synced_collections_updated_at
before insert or update on public.synced_collections
for each row execute function public.set_updated_at();

drop trigger if exists set_synced_collection_documents_updated_at on public.synced_collection_documents;
create trigger set_synced_collection_documents_updated_at
before insert or update on public.synced_collection_documents
for each row execute function public.set_updated_at();

drop trigger if exists set_synced_index_meta_updated_at on public.synced_index_meta;
create trigger set_synced_index_meta_updated_at
before insert or update on public.synced_index_meta
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Workspace helpers (security definer, pinned search_path)
-- ---------------------------------------------------------------------------

-- Create or reuse a user's personal workspace and ensure owner membership.
-- Trigger/service only; never directly executable by clients.
create or replace function public.create_personal_workspace(p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_workspace_id uuid;
begin
  if p_user_id is null then
    return null;
  end if;

  select w.id
    into v_workspace_id
    from public.workspaces w
   where w.owner_id = p_user_id
   order by w.created_at asc, w.id asc
   limit 1;

  if v_workspace_id is null then
    insert into public.workspaces (name, owner_id)
    values ('Personal workspace', p_user_id)
    returning id into v_workspace_id;
  end if;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_workspace_id, p_user_id, 'owner')
  on conflict (workspace_id, user_id) do update
    set role = 'owner'
    where public.workspace_members.role <> 'owner';

  return v_workspace_id;
end;
$$;

revoke all on function public.create_personal_workspace(uuid) from public, anon, authenticated;
grant execute on function public.create_personal_workspace(uuid) to service_role;

-- Auto-provision a personal workspace for every new auth user.
create or replace function public.handle_new_user_workspace()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.create_personal_workspace(new.id);
  return new;
end;
$$;

revoke all on function public.handle_new_user_workspace() from public, anon, authenticated;

drop trigger if exists on_auth_user_created_workspace on auth.users;
create trigger on_auth_user_created_workspace
after insert on auth.users
for each row execute function public.handle_new_user_workspace();

-- Backfill existing users.
do $$
declare
  r record;
begin
  for r in select u.id from auth.users u loop
    perform public.create_personal_workspace(r.id);
  end loop;
end;
$$;

-- Client-callable wrapper: resolves the caller's personal workspace.
create or replace function public.ensure_personal_workspace()
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  return public.create_personal_workspace(v_uid);
end;
$$;

revoke all on function public.ensure_personal_workspace() from public, anon;
grant execute on function public.ensure_personal_workspace() to authenticated, service_role;

create or replace function public.is_workspace_member(
  p_workspace_id uuid,
  p_user_id uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_workspace_id is null or p_user_id is null then false
    else exists (
      select 1
      from public.workspace_members m
      where m.workspace_id = p_workspace_id
        and m.user_id = p_user_id
    )
  end;
$$;

revoke all on function public.is_workspace_member(uuid, uuid) from public, anon;
grant execute on function public.is_workspace_member(uuid, uuid) to authenticated, service_role;

create or replace function public.is_workspace_owner(
  p_workspace_id uuid,
  p_user_id uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_workspace_id is null or p_user_id is null then false
    else exists (
      select 1
      from public.workspaces w
      where w.id = p_workspace_id
        and (
          w.owner_id = p_user_id
          or exists (
            select 1
            from public.workspace_members m
            where m.workspace_id = p_workspace_id
              and m.user_id = p_user_id
              and m.role = 'owner'
          )
        )
    )
  end;
$$;

revoke all on function public.is_workspace_owner(uuid, uuid) from public, anon;
grant execute on function public.is_workspace_owner(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.synced_documents enable row level security;
alter table public.synced_links enable row level security;
alter table public.synced_annotations enable row level security;
alter table public.synced_collections enable row level security;
alter table public.synced_collection_documents enable row level security;
alter table public.synced_index_meta enable row level security;

drop policy if exists workspaces_select_member on public.workspaces;
create policy workspaces_select_member on public.workspaces
  for select to authenticated
  using (public.is_workspace_member(id));

drop policy if exists workspaces_update_owner on public.workspaces;
create policy workspaces_update_owner on public.workspaces
  for update to authenticated
  using (public.is_workspace_owner(id))
  with check (public.is_workspace_owner(id));

drop policy if exists workspace_members_select_member on public.workspace_members;
create policy workspace_members_select_member on public.workspace_members
  for select to authenticated
  using (public.is_workspace_member(workspace_id) or user_id = auth.uid());

drop policy if exists workspace_members_insert_owner on public.workspace_members;
create policy workspace_members_insert_owner on public.workspace_members
  for insert to authenticated
  with check (
    public.is_workspace_owner(workspace_id)
    and role = 'member'
  );

drop policy if exists workspace_members_update_owner on public.workspace_members;
create policy workspace_members_update_owner on public.workspace_members
  for update to authenticated
  using (public.is_workspace_owner(workspace_id))
  with check (
    public.is_workspace_owner(workspace_id)
    and role = 'member'
  );

drop policy if exists workspace_members_delete_owner on public.workspace_members;
create policy workspace_members_delete_owner on public.workspace_members
  for delete to authenticated
  using (public.is_workspace_owner(workspace_id));

-- synced_* tables: workspace member + effective sync entitlement, and rows
-- written by a client must carry the caller's own user_id.

drop policy if exists synced_documents_select_member on public.synced_documents;
create policy synced_documents_select_member on public.synced_documents
  for select to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());
drop policy if exists synced_documents_insert_member on public.synced_documents;
create policy synced_documents_insert_member on public.synced_documents
  for insert to authenticated
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_documents_update_member on public.synced_documents;
create policy synced_documents_update_member on public.synced_documents
  for update to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access())
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_documents_delete_member on public.synced_documents;
create policy synced_documents_delete_member on public.synced_documents
  for delete to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());

drop policy if exists synced_links_select_member on public.synced_links;
create policy synced_links_select_member on public.synced_links
  for select to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());
drop policy if exists synced_links_insert_member on public.synced_links;
create policy synced_links_insert_member on public.synced_links
  for insert to authenticated
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_links_update_member on public.synced_links;
create policy synced_links_update_member on public.synced_links
  for update to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access())
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_links_delete_member on public.synced_links;
create policy synced_links_delete_member on public.synced_links
  for delete to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());

drop policy if exists synced_annotations_select_member on public.synced_annotations;
create policy synced_annotations_select_member on public.synced_annotations
  for select to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());
drop policy if exists synced_annotations_insert_member on public.synced_annotations;
create policy synced_annotations_insert_member on public.synced_annotations
  for insert to authenticated
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_annotations_update_member on public.synced_annotations;
create policy synced_annotations_update_member on public.synced_annotations
  for update to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access())
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_annotations_delete_member on public.synced_annotations;
create policy synced_annotations_delete_member on public.synced_annotations
  for delete to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());

drop policy if exists synced_collections_select_member on public.synced_collections;
create policy synced_collections_select_member on public.synced_collections
  for select to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());
drop policy if exists synced_collections_insert_member on public.synced_collections;
create policy synced_collections_insert_member on public.synced_collections
  for insert to authenticated
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_collections_update_member on public.synced_collections;
create policy synced_collections_update_member on public.synced_collections
  for update to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access())
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_collections_delete_member on public.synced_collections;
create policy synced_collections_delete_member on public.synced_collections
  for delete to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());

drop policy if exists synced_collection_documents_select_member on public.synced_collection_documents;
create policy synced_collection_documents_select_member on public.synced_collection_documents
  for select to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());
drop policy if exists synced_collection_documents_insert_member on public.synced_collection_documents;
create policy synced_collection_documents_insert_member on public.synced_collection_documents
  for insert to authenticated
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_collection_documents_update_member on public.synced_collection_documents;
create policy synced_collection_documents_update_member on public.synced_collection_documents
  for update to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access())
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_collection_documents_delete_member on public.synced_collection_documents;
create policy synced_collection_documents_delete_member on public.synced_collection_documents
  for delete to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());

drop policy if exists synced_index_meta_select_member on public.synced_index_meta;
create policy synced_index_meta_select_member on public.synced_index_meta
  for select to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());
drop policy if exists synced_index_meta_insert_member on public.synced_index_meta;
create policy synced_index_meta_insert_member on public.synced_index_meta
  for insert to authenticated
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_index_meta_update_member on public.synced_index_meta;
create policy synced_index_meta_update_member on public.synced_index_meta
  for update to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access())
  with check (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
    and user_id = auth.uid()
  );
drop policy if exists synced_index_meta_delete_member on public.synced_index_meta;
create policy synced_index_meta_delete_member on public.synced_index_meta
  for delete to authenticated
  using (public.is_workspace_member(workspace_id) and public.has_sync_access());

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on table public.workspaces from public, anon, authenticated;
revoke all on table public.workspace_members from public, anon, authenticated;
revoke all on table public.synced_documents from public, anon, authenticated;
revoke all on table public.synced_links from public, anon, authenticated;
revoke all on table public.synced_annotations from public, anon, authenticated;
revoke all on table public.synced_collections from public, anon, authenticated;
revoke all on table public.synced_collection_documents from public, anon, authenticated;
revoke all on table public.synced_index_meta from public, anon, authenticated;

grant select, update on table public.workspaces to authenticated;
grant select, insert, update, delete on table public.workspace_members to authenticated;
grant select, insert, update, delete on table public.synced_documents to authenticated;
grant select, insert, update, delete on table public.synced_links to authenticated;
grant select, insert, update, delete on table public.synced_annotations to authenticated;
grant select, insert, update, delete on table public.synced_collections to authenticated;
grant select, insert, update, delete on table public.synced_collection_documents to authenticated;
grant select, insert, update, delete on table public.synced_index_meta to authenticated;

grant all on table public.workspaces to service_role;
grant all on table public.workspace_members to service_role;
grant all on table public.synced_documents to service_role;
grant all on table public.synced_links to service_role;
grant all on table public.synced_annotations to service_role;
grant all on table public.synced_collections to service_role;
grant all on table public.synced_collection_documents to service_role;
grant all on table public.synced_index_meta to service_role;
