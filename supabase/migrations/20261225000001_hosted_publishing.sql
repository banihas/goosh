-- Goosh hosted web publishing (Phase 7b).
--
-- Signed-in workspace members publish an explicit, pre-rendered static-site
-- snapshot to a Goosh URL. The schema stores only publication metadata,
-- immutable version manifests (file paths, media types, sizes, hashes — never
-- file contents), password hashes (service-role only), and hashed password
-- gate attempt windows. Snapshot files live in the private `publication-sites`
-- Storage bucket at <workspace_id>/<publication_id>/<version>/<path>; all
-- serving and mutation goes through edge functions using the service role.
--
-- Hosted entitlements (`has_sync_access()`, i.e. active Sync or Ask) gate
-- member metadata reads and edge mutations. Self-hosted deployments keep
-- publishing free for authenticated workspace members.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Slug rules (also mirrored in supabase/functions/_shared/publish.ts)
-- ---------------------------------------------------------------------------

create or replace function public.is_reserved_publication_slug(p_slug text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(
    p_slug = any (
      array[
        'api', 'admin', 'auth', 'assets', 'functions', 'storage', 'site',
        'sites', 'publish', 'publications', 'publication', 'public', 'login',
        'signup', 'signout', 'settings', 'account', 'billing', 'gate',
        'members', 'password', 'draft', 'new', 'edit', 'versions',
        'rollback', 'unpublish', 'robots', 'favicon', 'index', 'search',
        '__gate'
      ]::text[]
    ),
    false
  );
$$;

revoke all on function public.is_reserved_publication_slug(text)
  from public, anon, authenticated;
grant execute on function public.is_reserved_publication_slug(text)
  to service_role;

-- ---------------------------------------------------------------------------
-- Publications, immutable versions, secrets, password gate attempts
-- ---------------------------------------------------------------------------

create table public.publications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  created_by uuid not null references auth.users (id) on delete cascade,
  title text not null
    check (char_length(btrim(title)) between 1 and 160),
  description text not null default ''
    check (char_length(description) <= 1000),
  slug text not null
    check (
      slug = lower(slug)
      and char_length(slug) between 1 and 64
      and slug ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'
      and not public.is_reserved_publication_slug(slug)
    ),
  visibility text not null default 'unlisted'
    check (visibility in ('public', 'unlisted', 'password', 'members')),
  active_version integer not null default 1
    check (active_version >= 1),
  dirty boolean not null default false,
  dirty_at timestamptz,
  last_built_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint publications_slug_key unique (slug)
);

create index publications_workspace_updated_idx
  on public.publications (workspace_id, updated_at desc);
create index publications_workspace_dirty_idx
  on public.publications (workspace_id)
  where dirty;

create table public.publication_versions (
  id uuid primary key default gen_random_uuid(),
  publication_id uuid not null
    references public.publications (id) on delete cascade,
  version integer not null check (version >= 1),
  file_count integer not null default 0 check (file_count >= 0),
  total_bytes bigint not null default 0 check (total_bytes >= 0),
  manifest jsonb not null default '{}'::jsonb
    check (jsonb_typeof(manifest) = 'object'),
  storage_prefix text not null
    check (
      char_length(storage_prefix) between 1 and 200
      and storage_prefix !~ '(\.\.|\\|//)'
    ),
  source_document_ids text[] not null default '{}'::text[],
  source_collection_ids text[] not null default '{}'::text[],
  source_title text not null default ''
    check (char_length(source_title) <= 160),
  source_description text not null default ''
    check (char_length(source_description) <= 1000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint publication_versions_publication_version_key
    unique (publication_id, version)
);

create index publication_versions_publication_idx
  on public.publication_versions (publication_id, version desc);

create table public.publication_secrets (
  publication_id uuid primary key
    references public.publications (id) on delete cascade,
  password_hash text not null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.publication_access_attempts (
  publication_id uuid not null
    references public.publications (id) on delete cascade,
  client_key_hash text not null
    check (char_length(client_key_hash) between 1 and 128),
  window_start timestamptz not null,
  count integer not null default 0 check (count >= 0),
  updated_at timestamptz not null default now(),
  primary key (publication_id, client_key_hash, window_start)
);

create index publication_access_attempts_window_idx
  on public.publication_access_attempts (publication_id, window_start);

drop trigger if exists set_publications_updated_at on public.publications;
create trigger set_publications_updated_at
before insert or update on public.publications
for each row execute function public.set_updated_at();

drop trigger if exists set_publication_secrets_updated_at on public.publication_secrets;
create trigger set_publication_secrets_updated_at
before insert or update on public.publication_secrets
for each row execute function public.set_updated_at();

drop trigger if exists set_publication_access_attempts_updated_at
  on public.publication_access_attempts;
create trigger set_publication_access_attempts_updated_at
before insert or update on public.publication_access_attempts
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Integrity triggers
-- ---------------------------------------------------------------------------

create or replace function public.validate_publication_active_version()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.active_version <> 1 then
      raise exception 'publication active_version must start at 1'
        using errcode = '23514';
    end if;
    return new;
  end if;
  if new.active_version is distinct from old.active_version then
    if not exists (
      select 1 from public.publication_versions v
      where v.publication_id = new.id
        and v.version = new.active_version
    ) then
      raise exception 'publication version % does not exist', new.active_version
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.validate_publication_active_version()
  from public, anon, authenticated;

drop trigger if exists publications_validate_active_version on public.publications;
create trigger publications_validate_active_version
before insert or update of active_version on public.publications
for each row execute function public.validate_publication_active_version();

create or replace function public.validate_publication_version_prefix()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_workspace_id uuid;
begin
  select p.workspace_id into v_workspace_id
    from public.publications p
   where p.id = new.publication_id;
  if v_workspace_id is null then
    raise exception 'publication % does not exist', new.publication_id
      using errcode = '23503';
  end if;
  if new.storage_prefix <> v_workspace_id::text || '/' || new.publication_id::text || '/' || new.version::text then
    raise exception 'invalid publication storage_prefix'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.validate_publication_version_prefix()
  from public, anon, authenticated;

drop trigger if exists publication_versions_validate_prefix
  on public.publication_versions;
create trigger publication_versions_validate_prefix
before insert or update of storage_prefix, publication_id, version
on public.publication_versions
for each row execute function public.validate_publication_version_prefix();

-- ---------------------------------------------------------------------------
-- Dirty tracking from synced knowledge changes
-- ---------------------------------------------------------------------------

-- Any insert/update/delete on a workspace's synced knowledge rows marks that
-- workspace's publications dirty once (repeated writes while already dirty do
-- not churn dirty_at). Publications are only updated here, so the trigger
-- cannot loop.
create or replace function public.mark_workspace_publications_dirty()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_workspace_id uuid;
begin
  v_workspace_id := case when tg_op = 'DELETE' then old.workspace_id else new.workspace_id end;
  if v_workspace_id is null then
    return null;
  end if;
  update public.publications
     set dirty = true,
         dirty_at = coalesce(dirty_at, now())
   where workspace_id = v_workspace_id
     and dirty = false;
  return null;
end;
$$;

revoke all on function public.mark_workspace_publications_dirty()
  from public, anon, authenticated;

drop trigger if exists synced_documents_mark_publications_dirty on public.synced_documents;
create trigger synced_documents_mark_publications_dirty
after insert or update or delete on public.synced_documents
for each row execute function public.mark_workspace_publications_dirty();

drop trigger if exists synced_links_mark_publications_dirty on public.synced_links;
create trigger synced_links_mark_publications_dirty
after insert or update or delete on public.synced_links
for each row execute function public.mark_workspace_publications_dirty();

drop trigger if exists synced_annotations_mark_publications_dirty on public.synced_annotations;
create trigger synced_annotations_mark_publications_dirty
after insert or update or delete on public.synced_annotations
for each row execute function public.mark_workspace_publications_dirty();

drop trigger if exists synced_collections_mark_publications_dirty on public.synced_collections;
create trigger synced_collections_mark_publications_dirty
after insert or update or delete on public.synced_collections
for each row execute function public.mark_workspace_publications_dirty();

drop trigger if exists synced_collection_documents_mark_publications_dirty on public.synced_collection_documents;
create trigger synced_collection_documents_mark_publications_dirty
after insert or update or delete on public.synced_collection_documents
for each row execute function public.mark_workspace_publications_dirty();

-- ---------------------------------------------------------------------------
-- Private Storage bucket + restrictive storage.objects policy
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('publication-sites', 'publication-sites', false)
on conflict (id) do update set public = false;

-- No direct anon/authenticated reads or writes for publication-sites. This
-- restrictive policy subtracts the bucket even if a future permissive policy
-- is added; the service role bypasses RLS for edge functions only.
drop policy if exists publication_sites_deny_clients on storage.objects;
create policy publication_sites_deny_clients on storage.objects
  as restrictive
  for all
  to anon, authenticated
  using (bucket_id <> 'publication-sites')
  with check (bucket_id <> 'publication-sites');

-- ---------------------------------------------------------------------------
-- Row-level security + grants
-- ---------------------------------------------------------------------------

alter table public.publications enable row level security;
alter table public.publication_versions enable row level security;
alter table public.publication_secrets enable row level security;
alter table public.publication_access_attempts enable row level security;

create or replace function public.can_read_publication(p_publication_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.publications p
    where p.id = p_publication_id
      and public.is_workspace_member(p.workspace_id)
      and public.has_sync_access()
  );
$$;

revoke all on function public.can_read_publication(uuid) from public, anon;
grant execute on function public.can_read_publication(uuid)
  to authenticated, service_role;

drop policy if exists publications_select_member on public.publications;
create policy publications_select_member on public.publications
  for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and public.has_sync_access()
  );

drop policy if exists publication_versions_select_member on public.publication_versions;
create policy publication_versions_select_member on public.publication_versions
  for select to authenticated
  using (public.can_read_publication(publication_id));

-- publication_secrets and publication_access_attempts have RLS enabled with
-- no policies: only the service role can read or write them.

revoke all on table public.publications from public, anon, authenticated;
revoke all on table public.publication_versions from public, anon, authenticated;
revoke all on table public.publication_secrets from public, anon, authenticated;
revoke all on table public.publication_access_attempts from public, anon, authenticated;

grant select on table public.publications to authenticated;
grant select on table public.publication_versions to authenticated;

grant all on table public.publications to service_role;
grant all on table public.publication_versions to service_role;
grant all on table public.publication_secrets to service_role;
grant all on table public.publication_access_attempts to service_role;

-- ---------------------------------------------------------------------------
-- Service-role password / gate / version RPCs
-- ---------------------------------------------------------------------------

-- Hashes and stores a publication password (bcrypt via pgcrypto). Never
-- returns the hash; clears outstanding gate attempts for the publication.
create or replace function public.pub_set_password(
  p_publication_id uuid,
  p_password text,
  p_user_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if p_publication_id is null then
    raise exception 'publication_not_found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.publications p where p.id = p_publication_id) then
    raise exception 'publication_not_found' using errcode = 'P0002';
  end if;
  if p_password is null or char_length(p_password) < 8 or char_length(p_password) > 72 then
    raise exception 'invalid_password' using errcode = '22023';
  end if;

  insert into public.publication_secrets (publication_id, password_hash, updated_by)
  values (
    p_publication_id,
    extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
    p_user_id
  )
  on conflict (publication_id) do update
    set password_hash = excluded.password_hash,
        updated_by = excluded.updated_by,
        updated_at = now();

  delete from public.publication_access_attempts
   where publication_id = p_publication_id;
end;
$$;

revoke all on function public.pub_set_password(uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.pub_set_password(uuid, text, uuid) to service_role;

-- Removes a publication's password and any gate attempts.
create or replace function public.pub_delete_password(p_publication_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_publication_id is null then
    return;
  end if;
  delete from public.publication_secrets where publication_id = p_publication_id;
  delete from public.publication_access_attempts where publication_id = p_publication_id;
end;
$$;

revoke all on function public.pub_delete_password(uuid)
  from public, anon, authenticated;
grant execute on function public.pub_delete_password(uuid) to service_role;

-- Verifies a password gate attempt in a fixed window. Returns only
-- {ok, reason:'allowed'|'invalid'|'rate_limited'}; never the hash. After
-- p_max_failures failures in the current window, further attempts return
-- rate_limited without comparing the password. A successful attempt clears
-- the client key's failure counter.
create or replace function public.pub_verify_password(
  p_publication_id uuid,
  p_password text,
  p_client_key_hash text,
  p_now timestamptz default now(),
  p_window_seconds integer default 900,
  p_max_failures integer default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_window integer := greatest(coalesce(p_window_seconds, 900), 1);
  v_max integer := greatest(coalesce(p_max_failures, 5), 1);
  v_now timestamptz := coalesce(p_now, now());
  v_start timestamptz;
  v_count integer := 0;
  v_hash text;
  v_valid boolean := false;
begin
  if p_publication_id is null
     or p_client_key_hash is null
     or char_length(p_client_key_hash) < 1
     or char_length(p_client_key_hash) > 128 then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;

  v_start := to_timestamp(
    floor(extract(epoch from v_now) / v_window) * v_window
  );

  select a.count into v_count
    from public.publication_access_attempts a
   where a.publication_id = p_publication_id
     and a.client_key_hash = p_client_key_hash
     and a.window_start = v_start;
  if coalesce(v_count, 0) >= v_max then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;

  select s.password_hash into v_hash
    from public.publication_secrets s
   where s.publication_id = p_publication_id;

  if v_hash is not null and p_password is not null then
    v_valid := extensions.crypt(p_password, v_hash) = v_hash;
  end if;

  if v_valid then
    delete from public.publication_access_attempts a
     where a.publication_id = p_publication_id
       and a.client_key_hash = p_client_key_hash;
    return jsonb_build_object('ok', true, 'reason', 'allowed');
  end if;

  if exists (select 1 from public.publications p where p.id = p_publication_id) then
    insert into public.publication_access_attempts
      (publication_id, client_key_hash, window_start, count)
    values (p_publication_id, p_client_key_hash, v_start, 1)
    on conflict (publication_id, client_key_hash, window_start) do update
      set count = public.publication_access_attempts.count + 1,
          updated_at = now();

    delete from public.publication_access_attempts a
     where a.publication_id = p_publication_id
       and a.window_start < v_start - interval '1 day';
  end if;

  return jsonb_build_object('ok', false, 'reason', 'invalid');
end;
$$;

revoke all on function public.pub_verify_password(uuid, text, text, timestamptz, integer, integer)
  from public, anon, authenticated;
grant execute on function public.pub_verify_password(uuid, text, text, timestamptz, integer, integer)
  to service_role;

-- Atomically switches a publication's active version. When p_clear_dirty is
-- true (publish/rebuild) it also clears dirty and records last_built_at; when
-- false (rollback) only the pointer moves. Returns false when the publication
-- or version does not exist.
create or replace function public.pub_activate_version(
  p_publication_id uuid,
  p_version integer,
  p_now timestamptz default now(),
  p_clear_dirty boolean default true
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_rows integer := 0;
begin
  if p_publication_id is null or p_version is null or p_version < 1 then
    return false;
  end if;
  if not exists (
    select 1 from public.publication_versions v
    where v.publication_id = p_publication_id
      and v.version = p_version
  ) then
    return false;
  end if;

  update public.publications p
     set active_version = p_version,
         dirty = case when coalesce(p_clear_dirty, true) then false else p.dirty end,
         dirty_at = case when coalesce(p_clear_dirty, true) then null else p.dirty_at end,
         last_built_at = case
           when coalesce(p_clear_dirty, true) then v_now
           else p.last_built_at
         end,
         updated_at = v_now
   where p.id = p_publication_id;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

revoke all on function public.pub_activate_version(uuid, integer, timestamptz, boolean)
  from public, anon, authenticated;
grant execute on function public.pub_activate_version(uuid, integer, timestamptz, boolean)
  to service_role;

-- ---------------------------------------------------------------------------
-- Storage cleanup triggers + retention purge
-- ---------------------------------------------------------------------------

create or replace function public.publication_versions_storage_cleanup()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_workspace_id uuid;
begin
  select p.workspace_id into v_workspace_id
    from public.publications p
   where p.id = old.publication_id;
  if v_workspace_id is not null then
    perform set_config('storage.allow_delete_query', 'true', true);
    delete from storage.objects
     where bucket_id = 'publication-sites'
       and (storage.foldername(name))[1] = v_workspace_id::text
       and (storage.foldername(name))[2] = old.publication_id::text
       and (storage.foldername(name))[3] = old.version::text;
  end if;
  return old;
end;
$$;

revoke all on function public.publication_versions_storage_cleanup()
  from public, anon, authenticated;

drop trigger if exists publication_versions_delete_storage
  on public.publication_versions;
create trigger publication_versions_delete_storage
after delete on public.publication_versions
for each row execute function public.publication_versions_storage_cleanup();

create or replace function public.publications_storage_cleanup()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects
   where bucket_id = 'publication-sites'
     and (storage.foldername(name))[1] = old.workspace_id::text
     and (storage.foldername(name))[2] = old.id::text;
  return old;
end;
$$;

revoke all on function public.publications_storage_cleanup()
  from public, anon, authenticated;

drop trigger if exists publications_delete_storage on public.publications;
create trigger publications_delete_storage
after delete on public.publications
for each row execute function public.publications_storage_cleanup();

-- Retention purge: preserve the Phase 6 workspace/KG cleanup and also remove
-- publication storage objects/rows for lapsed hosted accounts. Self-hosted
-- mode remains a no-op.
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
  perform set_config('storage.allow_delete_query', 'true', true);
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

    delete from storage.objects
      where bucket_id = 'publication-sites'
        and (
          (storage.foldername(name))[1] in (
            select w.id::text from public.workspaces w where w.owner_id = r.user_id
          )
          or (storage.foldername(name))[2] in (
            select p.id::text from public.publications p where p.created_by = r.user_id
          )
        );
    delete from public.publications where created_by = r.user_id;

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

revoke all on function public.purge_expired_sync_data(interval)
  from public, anon, authenticated;
grant execute on function public.purge_expired_sync_data(interval) to service_role;
