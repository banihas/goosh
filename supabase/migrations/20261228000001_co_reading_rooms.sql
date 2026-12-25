-- Goosh live co-reading rooms (Phase 8c): ephemeral rooms over an explicit
-- reading snapshot, capability-link guests with HMAC-signed sessions,
-- shared highlights/comments, host moderation, and service-role rate limits.
--
-- Security model:
--   * A room belongs to one workspace and is created only by an owner/editor
--     (personal workspace: the owner) through the service-role `room-create`
--     edge handler. The client uploads a validated text-only reading snapshot;
--     no original files, private annotations, settings, or secrets are stored.
--   * Guests have no Supabase JWT and no direct table grants. Every guest
--     read/write goes through the `room-*` edge handlers, which verify the
--     HMAC guest token and the live `room_guests` row with the service role.
--   * Invite tokens are 256-bit random values returned once by the edge
--     runtime and stored only as SHA-256 hex hashes (`room_invites`). Guest
--     sessions are HMAC-signed tokens; revoking the guest row, rotating/
--     revoking the invite, or closing the room invalidates them.
--   * Signed-in workspace members can read open, non-expired rooms, live
--     highlights, and live comments through RLS while the workspace host is
--     active. All writes go through edge handlers/RPCs; direct client writes
--     are denied. Guests and anon have no table access.
--   * Closing a room deletes the room row; cascades remove the snapshot,
--     invites, guests, highlights, and comments. Expired rooms are detected
--     and purged on access.
--   * Realtime room channels are public Supabase channels whose topic embeds
--     an unguessable server-derived key (`room:<id>:<channelKey>`) returned
--     only after an authorized join. Only ephemeral positions/presence and
--     change pings travel over the channel; durable content is fetched through
--     the edge handlers. Shared-note realtime authorization is unchanged.

-- ---------------------------------------------------------------------------
-- Reading rooms, invites, guests, highlights, comments
-- ---------------------------------------------------------------------------

create table public.reading_rooms (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  host_id uuid not null references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  content_kind text not null check (content_kind in ('document', 'shared_note')),
  source_label text not null check (char_length(source_label) between 1 and 200),
  snapshot jsonb not null,
  snapshot_hash text not null check (snapshot_hash ~ '^[0-9a-f]{64}$'),
  block_count integer not null check (block_count between 1 and 5000),
  status text not null default 'open' check (status in ('open', 'closed')),
  follow_default boolean not null default false,
  guest_access_enabled boolean not null default true,
  max_guests integer not null default 25 check (max_guests between 1 and 100),
  expires_at timestamptz not null default (now() + interval '12 hours'),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(snapshot) = 'object'),
  check (pg_column_size(snapshot) <= 2097152),
  check (octet_length(snapshot::text) <= 2097152),
  check (status = 'open' or closed_at is not null)
);

create index reading_rooms_workspace_status_idx
  on public.reading_rooms (workspace_id, status);
create index reading_rooms_host_status_idx
  on public.reading_rooms (host_id, status);
create index reading_rooms_expires_idx
  on public.reading_rooms (expires_at);

drop trigger if exists set_reading_rooms_updated_at on public.reading_rooms;
create trigger set_reading_rooms_updated_at
before insert or update on public.reading_rooms
for each row execute function public.set_updated_at();

create table public.room_invites (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.reading_rooms (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);

create index room_invites_room_idx
  on public.room_invites (room_id, created_at desc);
create unique index room_invites_one_active_idx
  on public.room_invites (room_id)
  where revoked_at is null;

create table public.room_guests (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.reading_rooms (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  joined_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  expires_at timestamptz not null default (now() + interval '4 hours')
);

create index room_guests_room_revoked_idx
  on public.room_guests (room_id, revoked_at);
create index room_guests_room_expires_idx
  on public.room_guests (room_id, expires_at);

create table public.room_highlights (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.reading_rooms (id) on delete cascade,
  block_id text not null check (char_length(block_id) between 1 and 120),
  quote text not null check (char_length(quote) between 1 and 2000),
  start_offset integer check (start_offset is null or start_offset >= 0),
  end_offset integer check (end_offset is null or end_offset >= 0),
  color text not null default 'amber'
    check (color in ('amber', 'rose', 'teal', 'violet')),
  note text not null default '' check (char_length(note) <= 1000),
  author_user_id uuid references auth.users (id) on delete cascade,
  author_guest_id uuid references public.room_guests (id) on delete cascade,
  author_name text not null check (char_length(author_name) between 1 and 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by_user_id uuid references auth.users (id) on delete set null,
  check (
    (author_user_id is not null and author_guest_id is null)
    or (author_user_id is null and author_guest_id is not null)
  ),
  check (
    start_offset is null
    or end_offset is null
    or end_offset >= start_offset
  )
);

create index room_highlights_room_created_idx
  on public.room_highlights (room_id, created_at);
create index room_highlights_room_block_idx
  on public.room_highlights (room_id, block_id);

drop trigger if exists set_room_highlights_updated_at on public.room_highlights;
create trigger set_room_highlights_updated_at
before insert or update on public.room_highlights
for each row execute function public.set_updated_at();

create table public.room_comments (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.reading_rooms (id) on delete cascade,
  block_id text check (block_id is null or char_length(block_id) between 1 and 120),
  quote text check (quote is null or char_length(quote) <= 1000),
  parent_id uuid references public.room_comments (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  author_user_id uuid references auth.users (id) on delete cascade,
  author_guest_id uuid references public.room_guests (id) on delete cascade,
  author_name text not null check (char_length(author_name) between 1 and 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by_user_id uuid references auth.users (id) on delete set null,
  check (
    (author_user_id is not null and author_guest_id is null)
    or (author_user_id is null and author_guest_id is not null)
  ),
  check (parent_id is null or parent_id <> id)
);

create index room_comments_room_created_idx
  on public.room_comments (room_id, created_at);
create index room_comments_room_block_idx
  on public.room_comments (room_id, block_id);
create index room_comments_parent_idx
  on public.room_comments (parent_id)
  where parent_id is not null;

drop trigger if exists set_room_comments_updated_at on public.room_comments;
create trigger set_room_comments_updated_at
before insert or update on public.room_comments
for each row execute function public.set_updated_at();

-- Single-level replies: a reply must target a live root comment in the same
-- room. Defense in depth; the edge handler validates this too.
create or replace function public.room_comment_enforce_thread()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_parent public.room_comments%rowtype;
begin
  if new.parent_id is null then
    return new;
  end if;
  if new.parent_id = new.id then
    raise exception 'invalid_parent';
  end if;
  select * into v_parent from public.room_comments where id = new.parent_id;
  if not found then
    raise exception 'invalid_parent';
  end if;
  if v_parent.room_id <> new.room_id
     or v_parent.parent_id is not null
     or v_parent.deleted_at is not null then
    raise exception 'invalid_parent';
  end if;
  return new;
end;
$$;

revoke all on function public.room_comment_enforce_thread()
  from public, anon, authenticated;

drop trigger if exists room_comments_enforce_thread on public.room_comments;
create trigger room_comments_enforce_thread
before insert or update of parent_id, room_id on public.room_comments
for each row execute function public.room_comment_enforce_thread();

-- ---------------------------------------------------------------------------
-- Service-role rate limits (keyed by actor string: user:/guest:/room:/invite:)
-- ---------------------------------------------------------------------------

create table public.room_rate_limits (
  actor_key text not null check (char_length(actor_key) between 1 and 120),
  action text not null check (char_length(action) between 1 and 64),
  window_start timestamptz not null,
  count integer not null default 0 check (count >= 0),
  primary key (actor_key, action, window_start)
);

create index room_rate_limits_window_idx
  on public.room_rate_limits (window_start);

alter table public.room_rate_limits enable row level security;

revoke all on table public.room_rate_limits from public, anon, authenticated;
grant all on table public.room_rate_limits to service_role;

create or replace function public.room_actor_check_rate(
  p_actor_key text,
  p_action text,
  p_limit integer,
  p_window_seconds integer,
  p_now timestamptz default now()
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_actor text := btrim(coalesce(p_actor_key, ''));
  v_window_start timestamptz;
  v_count integer;
begin
  if v_actor = ''
     or char_length(v_actor) > 120
     or p_action is null
     or char_length(p_action) < 1
     or char_length(p_action) > 64
     or p_limit is null
     or p_limit <= 0
     or p_window_seconds is null
     or p_window_seconds <= 0 then
    return false;
  end if;

  v_window_start := to_timestamp(
    floor(extract(epoch from v_now) / p_window_seconds) * p_window_seconds
  );

  delete from public.room_rate_limits
   where actor_key = v_actor
     and action = p_action
     and window_start < v_window_start - interval '1 day';

  insert into public.room_rate_limits (actor_key, action, window_start, count)
  values (v_actor, p_action, v_window_start, 1)
  on conflict (actor_key, action, window_start)
  do update set count = public.room_rate_limits.count + 1
  returning count into v_count;

  return v_count <= p_limit;
end;
$$;

revoke all on function public.room_actor_check_rate(text, text, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.room_actor_check_rate(text, text, integer, integer, timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- Room helper functions (service-role only)
-- ---------------------------------------------------------------------------

create or replace function public.room_snapshot_has_block(
  p_snapshot jsonb,
  p_block_id text
)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_snapshot is null
      or jsonb_typeof(p_snapshot) <> 'object'
      or p_block_id is null
      or char_length(p_block_id) not between 1 and 120 then false
    when jsonb_typeof(p_snapshot->'chapters') <> 'array' then false
    else exists (
      select 1
      from jsonb_array_elements(p_snapshot->'chapters') c
      cross join lateral jsonb_array_elements(
        case
          when jsonb_typeof(c->'blocks') = 'array' then c->'blocks'
          else '[]'::jsonb
        end
      ) b
      where b->>'id' = p_block_id
    )
  end;
$$;

revoke all on function public.room_snapshot_has_block(jsonb, text)
  from public, anon, authenticated;
grant execute on function public.room_snapshot_has_block(jsonb, text)
  to service_role;

create or replace function public.room_active_guest_count(
  p_room_id uuid,
  p_now timestamptz default now()
)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_room_id is null then 0
    else (
      select count(*)::integer
      from public.room_guests g
      where g.room_id = p_room_id
        and g.revoked_at is null
        and g.expires_at > coalesce(p_now, now())
    )
  end;
$$;

revoke all on function public.room_active_guest_count(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.room_active_guest_count(uuid, timestamptz)
  to service_role;

-- Purge expired or closed rooms (cascades invite/guest/highlight/comment rows).
create or replace function public.room_purge_expired(
  p_now timestamptz default now()
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_count integer;
begin
  with deleted as (
    delete from public.reading_rooms
    where expires_at <= v_now
       or status = 'closed'
    returning 1
  )
  select count(*)::integer into v_count from deleted;
  return v_count;
end;
$$;

revoke all on function public.room_purge_expired(timestamptz)
  from public, anon, authenticated;
grant execute on function public.room_purge_expired(timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- RLS: members read open rooms + live highlights/comments while the
-- workspace host is active; all writes and guest access use the edge handlers.
-- ---------------------------------------------------------------------------

alter table public.reading_rooms enable row level security;
alter table public.room_invites enable row level security;
alter table public.room_guests enable row level security;
alter table public.room_highlights enable row level security;
alter table public.room_comments enable row level security;

drop policy if exists reading_rooms_select_member on public.reading_rooms;
create policy reading_rooms_select_member on public.reading_rooms
  for select to authenticated
  using (
    status = 'open'
    and expires_at > now()
    and public.is_workspace_member(workspace_id)
    and public.workspace_host_active(workspace_id)
  );

drop policy if exists room_highlights_select_member on public.room_highlights;
create policy room_highlights_select_member on public.room_highlights
  for select to authenticated
  using (
    deleted_at is null
    and exists (
      select 1
      from public.reading_rooms r
      where r.id = room_id
        and r.status = 'open'
        and r.expires_at > now()
        and public.is_workspace_member(r.workspace_id)
        and public.workspace_host_active(r.workspace_id)
    )
  );

drop policy if exists room_comments_select_member on public.room_comments;
create policy room_comments_select_member on public.room_comments
  for select to authenticated
  using (
    deleted_at is null
    and exists (
      select 1
      from public.reading_rooms r
      where r.id = room_id
        and r.status = 'open'
        and r.expires_at > now()
        and public.is_workspace_member(r.workspace_id)
        and public.workspace_host_active(r.workspace_id)
    )
  );

-- No insert/update/delete policies or grants for clients. Invites and guests
-- have no client access at all; their tables are service-role only.
revoke all on table public.reading_rooms from public, anon, authenticated;
revoke all on table public.room_invites from public, anon, authenticated;
revoke all on table public.room_guests from public, anon, authenticated;
revoke all on table public.room_highlights from public, anon, authenticated;
revoke all on table public.room_comments from public, anon, authenticated;

grant select on table public.reading_rooms to authenticated;
grant select on table public.room_highlights to authenticated;
grant select on table public.room_comments to authenticated;

grant all on table public.reading_rooms to service_role;
grant all on table public.room_invites to service_role;
grant all on table public.room_guests to service_role;
grant all on table public.room_highlights to service_role;
grant all on table public.room_comments to service_role;
