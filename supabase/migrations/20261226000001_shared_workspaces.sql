-- Goosh shared workspaces (Phase 8a): shared workspace kind, role-based
-- membership (owner/editor/commenter/viewer), expiring single-use invitation
-- links (SHA-256 hashes only), display-name profiles, collaboration hosting
-- entitlement helpers, rate limits, and service-role atomic RPCs.
--
-- Security model:
--   * Personal workspaces keep the Phase 6 behavior (auto-provisioned, one per
--     owner); shared workspaces are created and managed only through
--     service-role edge handlers (`workspace-*`) calling the RPCs below.
--   * Invitation tokens are 256-bit random values generated in the edge
--     runtime; only their SHA-256 hex digest is stored, and the table has no
--     client policies or grants.
--   * Hosted shared workspaces require an active `sync`/`ask` (or past-due
--     grace) entitlement for at least one owner (`workspace_host_active`);
--     self-hosted deployments (`hosted_mode = false`) never pause. Invited
--     free-tier accounts can join and use shared workspaces while the host is
--     active.
--   * Direct client writes to memberships, invitations, profiles (other
--     users), and shared workspace metadata are blocked; personal workspace
--     owner metadata updates remain allowed.

-- ---------------------------------------------------------------------------
-- Workspaces: kind, created_by, one personal workspace per owner
-- ---------------------------------------------------------------------------

alter table public.workspaces
  add column if not exists kind text not null default 'personal';
alter table public.workspaces
  add column if not exists created_by uuid
    references auth.users (id) on delete set null;

-- Backfill: earliest workspace per owner stays/is personal; any older extra
-- workspace rows become shared so the one-personal-per-owner index holds.
with ranked as (
  select id,
         row_number() over (
           partition by owner_id
           order by created_at asc, id asc
         ) as rn
  from public.workspaces
)
update public.workspaces w
   set kind = case when r.rn = 1 then 'personal' else 'shared' end
  from ranked r
 where w.id = r.id;

update public.workspaces
   set created_by = owner_id
 where created_by is null;

alter table public.workspaces
  drop constraint if exists workspaces_kind_check;
alter table public.workspaces
  add constraint workspaces_kind_check
  check (kind in ('personal', 'shared'));

alter table public.workspaces
  drop constraint if exists workspaces_name_length_check;
alter table public.workspaces
  add constraint workspaces_name_length_check
  check (char_length(btrim(name)) between 1 and 80);

drop index if exists public.workspaces_one_personal_per_owner_idx;
create unique index workspaces_one_personal_per_owner_idx
  on public.workspaces (owner_id)
  where kind = 'personal';

create index if not exists workspaces_kind_owner_idx
  on public.workspaces (kind, owner_id);

-- ---------------------------------------------------------------------------
-- Workspace membership roles: owner/editor/commenter/viewer
-- ---------------------------------------------------------------------------

alter table public.workspace_members
  drop constraint if exists workspace_members_role_check;

update public.workspace_members
   set role = 'editor'
 where role = 'member';

alter table public.workspace_members
  alter column role set default 'viewer';

alter table public.workspace_members
  add constraint workspace_members_role_check
  check (role in ('owner', 'editor', 'commenter', 'viewer'));

-- ---------------------------------------------------------------------------
-- Personal workspace auto-provision (keeps creating kind = 'personal')
-- ---------------------------------------------------------------------------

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
     and w.kind = 'personal'
   order by w.created_at asc, w.id asc
   limit 1;

  if v_workspace_id is null then
    insert into public.workspaces (name, owner_id, kind, created_by)
    values ('Personal workspace', p_user_id, 'personal', p_user_id)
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

-- ---------------------------------------------------------------------------
-- Role helpers (security definer, pinned search_path)
-- ---------------------------------------------------------------------------

-- Effective role of p_user_id in p_workspace_id. Workspace.owner_id always
-- counts as owner; otherwise the membership row role. Returns null when the
-- user is not a member (or inputs are null). Authenticated callers can only
-- read their own role; service-role/server callers can pass any user id.
create or replace function public.workspace_role(
  p_workspace_id uuid,
  p_user_id uuid default auth.uid()
)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_workspace_id is null or p_user_id is null then null
    when auth.uid() is not null and p_user_id <> auth.uid() then null
    else (
      select case
        when w.owner_id = p_user_id then 'owner'
        else m.role
      end
      from public.workspaces w
      left join public.workspace_members m
        on m.workspace_id = w.id and m.user_id = p_user_id
      where w.id = p_workspace_id
      limit 1
    )
  end;
$$;

revoke all on function public.workspace_role(uuid, uuid) from public, anon;
grant execute on function public.workspace_role(uuid, uuid)
  to authenticated, service_role;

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
    else (
      exists (
        select 1
        from public.workspace_members m
        where m.workspace_id = p_workspace_id
          and m.user_id = p_user_id
      )
      or exists (
        select 1
        from public.workspaces w
        where w.id = p_workspace_id
          and w.owner_id = p_user_id
      )
    )
  end;
$$;

revoke all on function public.is_workspace_member(uuid, uuid) from public, anon;
grant execute on function public.is_workspace_member(uuid, uuid)
  to authenticated, service_role;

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
    else (
      exists (
        select 1
        from public.workspaces w
        where w.id = p_workspace_id
          and w.owner_id = p_user_id
      )
      or exists (
        select 1
        from public.workspace_members m
        where m.workspace_id = p_workspace_id
          and m.user_id = p_user_id
          and m.role = 'owner'
      )
    )
  end;
$$;

revoke all on function public.is_workspace_owner(uuid, uuid) from public, anon;
grant execute on function public.is_workspace_owner(uuid, uuid)
  to authenticated, service_role;

create or replace function public.is_workspace_editor(
  p_workspace_id uuid,
  p_user_id uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    public.workspace_role(p_workspace_id, p_user_id) in ('owner', 'editor'),
    false
  );
$$;

revoke all on function public.is_workspace_editor(uuid, uuid) from public, anon;
grant execute on function public.is_workspace_editor(uuid, uuid)
  to authenticated, service_role;

create or replace function public.is_workspace_commenter(
  p_workspace_id uuid,
  p_user_id uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    public.workspace_role(p_workspace_id, p_user_id)
      in ('owner', 'editor', 'commenter'),
    false
  );
$$;

revoke all on function public.is_workspace_commenter(uuid, uuid) from public, anon;
grant execute on function public.is_workspace_commenter(uuid, uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Shared workspace invitations (hashed tokens only; no client policies)
-- ---------------------------------------------------------------------------

create table public.workspace_invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null
    references public.workspaces (id) on delete cascade,
  token_hash text not null unique
    check (token_hash ~ '^[0-9a-f]{64}$'),
  role text not null
    check (role in ('editor', 'commenter', 'viewer')),
  email text
    check (
      email is null
      or (
        email = lower(email)
        and char_length(email) between 3 and 254
        and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      )
    ),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null
);

create index workspace_invitations_workspace_idx
  on public.workspace_invitations (workspace_id, created_at desc);
create index workspace_invitations_pending_idx
  on public.workspace_invitations (workspace_id, expires_at)
  where accepted_at is null and revoked_at is null;
create index workspace_invitations_accepted_by_idx
  on public.workspace_invitations (accepted_by)
  where accepted_by is not null;

alter table public.workspace_invitations enable row level security;
-- Intentionally no policies for anon/authenticated: service-role edge
-- functions are the only readers/writers.

revoke all on table public.workspace_invitations from public, anon, authenticated;
grant all on table public.workspace_invitations to service_role;

-- ---------------------------------------------------------------------------
-- Profiles (display names only; no emails exposed cross-user)
-- ---------------------------------------------------------------------------

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Member'
    check (char_length(display_name) between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists set_profiles_updated_at on public.profiles;
create trigger set_profiles_updated_at
before insert or update on public.profiles
for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;

create policy profiles_select_own on public.profiles
  for select to authenticated
  using (user_id = auth.uid());
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

revoke all on table public.profiles from public, anon, authenticated;
grant select, update on table public.profiles to authenticated;
grant all on table public.profiles to service_role;

-- ---------------------------------------------------------------------------
-- Fixed-window collaboration rate limits (service-role managed)
-- ---------------------------------------------------------------------------

create table public.collab_rate_limits (
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null check (char_length(action) between 1 and 64),
  window_start timestamptz not null,
  count integer not null default 0 check (count >= 0),
  primary key (user_id, action, window_start)
);

create index collab_rate_limits_window_idx
  on public.collab_rate_limits (window_start);

alter table public.collab_rate_limits enable row level security;

revoke all on table public.collab_rate_limits from public, anon, authenticated;
grant all on table public.collab_rate_limits to service_role;

-- ---------------------------------------------------------------------------
-- Display-name sanitization + profile provisioning
-- ---------------------------------------------------------------------------

-- Trim, drop HTML tags/angle brackets, replace control characters and collapse
-- whitespace. Does not truncate or apply the empty fallback (callers validate).
create or replace function public.sanitize_display_name(p_raw text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select btrim(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(coalesce(p_raw, ''), '<[^>]*>', '', 'g'),
          '[<>]', '', 'g'
        ),
        '[[:cntrl:]]', ' ', 'g'
      ),
      '[[:space:]]+', ' ', 'g'
    )
  );
$$;

create or replace function public.safe_display_name(
  p_raw text,
  p_email text default null
)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_name text;
begin
  v_name := public.sanitize_display_name(p_raw);
  if v_name = '' and p_email is not null and p_email <> '' then
    v_name := public.sanitize_display_name(split_part(p_email, '@', 1));
  end if;
  if v_name = '' then
    v_name := 'Member';
  end if;
  return left(v_name, 60);
end;
$$;

revoke all on function public.sanitize_display_name(text) from public, anon;
revoke all on function public.safe_display_name(text, text) from public, anon;
grant execute on function public.sanitize_display_name(text)
  to authenticated, service_role;
grant execute on function public.safe_display_name(text, text)
  to authenticated, service_role;

create or replace function public.profiles_sanitize_display_name()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.display_name := public.sanitize_display_name(new.display_name);
  return new;
end;
$$;

revoke all on function public.profiles_sanitize_display_name()
  from public, anon, authenticated;

drop trigger if exists profiles_sanitize_display_name on public.profiles;
create trigger profiles_sanitize_display_name
before insert or update on public.profiles
for each row execute function public.profiles_sanitize_display_name();

create or replace function public.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_raw text;
begin
  v_raw := coalesce(
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'name',
    new.raw_user_meta_data ->> 'display_name',
    ''
  );
  insert into public.profiles (user_id, display_name)
  values (new.id, public.safe_display_name(v_raw, new.email))
  on conflict (user_id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user_profile()
  from public, anon, authenticated;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute function public.handle_new_user_profile();

-- Backfill existing users (and profile rows).
insert into public.profiles (user_id, display_name)
select u.id, public.safe_display_name(
  coalesce(
    u.raw_user_meta_data ->> 'full_name',
    u.raw_user_meta_data ->> 'name',
    u.raw_user_meta_data ->> 'display_name',
    ''
  ),
  u.email
)
from auth.users u
on conflict (user_id) do nothing;

-- Set a user's display name (service-role edge handler path). Validates
-- 1–60 characters after trimming/HTML/control-character sanitization and
-- returns the stored name.
create or replace function public.update_display_name_for_user(
  p_user_id uuid,
  p_name text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text;
begin
  if p_user_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_name is null then
    raise exception 'invalid_display_name' using errcode = 'P0001';
  end if;
  v_name := public.sanitize_display_name(p_name);
  if char_length(v_name) < 1 or char_length(v_name) > 60 then
    raise exception 'invalid_display_name' using errcode = 'P0001';
  end if;

  insert into public.profiles (user_id, display_name)
  values (p_user_id, v_name)
  on conflict (user_id) do update
    set display_name = excluded.display_name;

  return v_name;
end;
$$;

revoke all on function public.update_display_name_for_user(uuid, text)
  from public, anon, authenticated;
grant execute on function public.update_display_name_for_user(uuid, text)
  to service_role;

-- Update only the caller's own display name. Validates 1–60 characters after
-- trimming/HTML/control-character sanitization and returns the stored name.
create or replace function public.update_my_display_name(p_name text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  return public.update_display_name_for_user(v_uid, p_name);
end;
$$;

revoke all on function public.update_my_display_name(text)
  from public, anon;
grant execute on function public.update_my_display_name(text)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Collaboration hosting entitlement helpers
-- ---------------------------------------------------------------------------

-- Internal entitlement check without the caller-identity guard (used by RPCs
-- and workspace_host_active). Self-hosted deployments grant access to any
-- non-null user; hosted mode requires active/trialing or past-due grace on a
-- sync/ask entitlement.
create or replace function public.collab_entitlement_active(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_user_id is null then false
    when not exists (
      select 1 from public.billing_settings
      where id = true and hosted_mode = true
    ) then true
    else exists (
      select 1
      from public.user_entitlements e
      where e.user_id = p_user_id
        and e.tier in ('sync', 'ask')
        and (
          e.status in ('active', 'trialing')
          or (
            e.status = 'past_due'
            and e.grace_until is not null
            and e.grace_until > now()
          )
        )
    )
  end;
$$;

revoke all on function public.collab_entitlement_active(uuid)
  from public, anon, authenticated;
grant execute on function public.collab_entitlement_active(uuid)
  to service_role;

-- Public capability check for the caller's own account. Service-role/server
-- callers (auth.uid() is null) may inspect another user id; authenticated
-- callers can only check themselves.
create or replace function public.has_collab_access(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_user_id is null then false
    when auth.uid() is not null and p_user_id <> auth.uid() then false
    else public.collab_entitlement_active(p_user_id)
  end;
$$;

create or replace function public.has_collab_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.has_collab_access(auth.uid());
$$;

revoke all on function public.has_collab_access(uuid) from public, anon;
revoke all on function public.has_collab_access() from public, anon;
grant execute on function public.has_collab_access(uuid)
  to authenticated, service_role;
grant execute on function public.has_collab_access()
  to authenticated, service_role;

-- True while a workspace is reachable. Self-hosted deployments never pause.
-- Hosted: at least one owner (workspaces.owner_id or a member with role
-- 'owner') must have an active collaboration entitlement. Personal workspaces
-- keep their existing per-user sync gating on synced_* tables; this helper is
-- used for shared workspace metadata and member access.
create or replace function public.workspace_host_active(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_workspace_id is null then false
    when not exists (
      select 1 from public.billing_settings
      where id = true and hosted_mode = true
    ) then exists (
      select 1 from public.workspaces w where w.id = p_workspace_id
    )
    else (
      exists (
        select 1
        from public.workspaces w
        where w.id = p_workspace_id
          and public.collab_entitlement_active(w.owner_id)
      )
      or exists (
        select 1
        from public.workspace_members m
        where m.workspace_id = p_workspace_id
          and m.role = 'owner'
          and public.collab_entitlement_active(m.user_id)
      )
    )
  end;
$$;

revoke all on function public.workspace_host_active(uuid) from public, anon;
grant execute on function public.workspace_host_active(uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Fixed-window rate limiter (service-role only)
-- ---------------------------------------------------------------------------

create or replace function public.collab_check_rate(
  p_user_id uuid,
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
  v_window_start timestamptz;
  v_count integer;
begin
  if p_user_id is null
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

  delete from public.collab_rate_limits
   where user_id = p_user_id
     and action = p_action
     and window_start < v_window_start - interval '1 day';

  insert into public.collab_rate_limits (user_id, action, window_start, count)
  values (p_user_id, p_action, v_window_start, 1)
  on conflict (user_id, action, window_start)
  do update set count = public.collab_rate_limits.count + 1
  returning count into v_count;

  return v_count <= p_limit;
end;
$$;

revoke all on function public.collab_check_rate(uuid, text, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.collab_check_rate(uuid, text, integer, integer, timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- Atomic service-role RPCs for shared workspace operations
-- ---------------------------------------------------------------------------

create or replace function public.create_shared_workspace(
  p_user_id uuid,
  p_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text;
  v_row public.workspaces%rowtype;
  v_owned integer;
begin
  if p_user_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  v_name := public.sanitize_display_name(p_name);
  if char_length(v_name) < 1 or char_length(v_name) > 80 then
    raise exception 'invalid_name' using errcode = 'P0001';
  end if;

  if not public.collab_entitlement_active(p_user_id) then
    raise exception 'collab_required' using errcode = 'P0001';
  end if;

  if not public.collab_check_rate(
    p_user_id, 'workspace_create', 30, 3600, now()
  ) then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  select count(*) into v_owned
    from public.workspaces w
   where w.owner_id = p_user_id
     and w.kind = 'shared';
  if v_owned >= 10 then
    raise exception 'workspace_cap_reached' using errcode = 'P0001';
  end if;

  insert into public.workspaces (name, owner_id, kind, created_by)
  values (v_name, p_user_id, 'shared', p_user_id)
  returning * into v_row;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_row.id, p_user_id, 'owner')
  on conflict (workspace_id, user_id) do update set role = 'owner';

  return jsonb_build_object(
    'id', v_row.id,
    'name', v_row.name,
    'kind', v_row.kind,
    'owner_id', v_row.owner_id,
    'created_by', v_row.created_by,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

revoke all on function public.create_shared_workspace(uuid, text)
  from public, anon, authenticated;
grant execute on function public.create_shared_workspace(uuid, text)
  to service_role;

create or replace function public.rename_shared_workspace(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ws public.workspaces%rowtype;
  v_name text;
begin
  if p_workspace_id is null or p_actor_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into v_ws
    from public.workspaces
   where id = p_workspace_id
   for update;
  if not found then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;
  if v_ws.kind <> 'shared' then
    raise exception 'personal_workspace' using errcode = 'P0001';
  end if;
  if not public.is_workspace_owner(p_workspace_id, p_actor_id) then
    raise exception 'not_owner' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(p_workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  v_name := public.sanitize_display_name(p_name);
  if char_length(v_name) < 1 or char_length(v_name) > 80 then
    raise exception 'invalid_name' using errcode = 'P0001';
  end if;

  if not public.collab_check_rate(
    p_actor_id, 'member_change', 120, 3600, now()
  ) then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  update public.workspaces
     set name = v_name
   where id = p_workspace_id
   returning * into v_ws;

  return jsonb_build_object(
    'id', v_ws.id,
    'name', v_ws.name,
    'kind', v_ws.kind,
    'owner_id', v_ws.owner_id,
    'created_by', v_ws.created_by,
    'created_at', v_ws.created_at,
    'updated_at', v_ws.updated_at
  );
end;
$$;

revoke all on function public.rename_shared_workspace(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.rename_shared_workspace(uuid, uuid, text)
  to service_role;

create or replace function public.create_workspace_invitation(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_token_hash text,
  p_role text,
  p_email text default null,
  p_expires_at timestamptz default null,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_ws public.workspaces%rowtype;
  v_email text;
  v_pending integer;
  v_inv public.workspace_invitations%rowtype;
begin
  if p_workspace_id is null or p_actor_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  if p_role is null or p_role not in ('editor', 'commenter', 'viewer') then
    raise exception 'invalid_role' using errcode = 'P0001';
  end if;

  v_email := nullif(btrim(lower(coalesce(p_email, ''))), '');
  if v_email is not null and (
    char_length(v_email) < 3
    or char_length(v_email) > 254
    or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ) then
    raise exception 'invalid_email' using errcode = 'P0001';
  end if;

  if p_expires_at is null
     or p_expires_at <= v_now
     or p_expires_at > v_now + interval '30 days' then
    raise exception 'invalid_expiry' using errcode = 'P0001';
  end if;

  select * into v_ws
    from public.workspaces
   where id = p_workspace_id
   for update;
  if not found then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;
  if v_ws.kind <> 'shared' then
    raise exception 'personal_workspace' using errcode = 'P0001';
  end if;
  if not public.is_workspace_owner(p_workspace_id, p_actor_id) then
    raise exception 'not_owner' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(p_workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  select count(*) into v_pending
    from public.workspace_invitations i
   where i.workspace_id = p_workspace_id
     and i.accepted_at is null
     and i.revoked_at is null
     and i.expires_at > v_now;
  if v_pending >= 20 then
    raise exception 'pending_invite_cap_reached' using errcode = 'P0001';
  end if;

  insert into public.workspace_invitations
    (workspace_id, token_hash, role, email, created_by, created_at, expires_at)
  values
    (p_workspace_id, p_token_hash, p_role, v_email, p_actor_id, v_now, p_expires_at)
  returning * into v_inv;

  return jsonb_build_object(
    'id', v_inv.id,
    'workspace_id', v_inv.workspace_id,
    'role', v_inv.role,
    'email', v_inv.email,
    'created_at', v_inv.created_at,
    'expires_at', v_inv.expires_at,
    'status', 'pending'
  );
end;
$$;

revoke all on function public.create_workspace_invitation(
  uuid, uuid, text, text, text, timestamptz, timestamptz
) from public, anon, authenticated;
grant execute on function public.create_workspace_invitation(
  uuid, uuid, text, text, text, timestamptz, timestamptz
) to service_role;

create or replace function public.revoke_workspace_invitation(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_invitation_id uuid,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_ws public.workspaces%rowtype;
  v_inv public.workspace_invitations%rowtype;
  v_status text;
begin
  if p_workspace_id is null or p_actor_id is null or p_invitation_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into v_ws
    from public.workspaces
   where id = p_workspace_id
   for update;
  if not found then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;
  if v_ws.kind <> 'shared' then
    raise exception 'personal_workspace' using errcode = 'P0001';
  end if;
  if not public.is_workspace_owner(p_workspace_id, p_actor_id) then
    raise exception 'not_owner' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(p_workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  select * into v_inv
    from public.workspace_invitations
   where id = p_invitation_id
     and workspace_id = p_workspace_id
   for update;
  if not found then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'invite_used' using errcode = 'P0001';
  end if;

  if v_inv.revoked_at is null then
    update public.workspace_invitations
       set revoked_at = v_now
     where id = v_inv.id
     returning * into v_inv;
  end if;

  v_status := case
    when v_inv.accepted_at is not null then 'accepted'
    when v_inv.revoked_at is not null then 'revoked'
    when v_inv.expires_at <= v_now then 'expired'
    else 'pending'
  end;

  return jsonb_build_object(
    'id', v_inv.id,
    'workspace_id', v_inv.workspace_id,
    'role', v_inv.role,
    'email', v_inv.email,
    'created_at', v_inv.created_at,
    'expires_at', v_inv.expires_at,
    'revoked_at', v_inv.revoked_at,
    'status', v_status
  );
end;
$$;

revoke all on function public.revoke_workspace_invitation(
  uuid, uuid, uuid, timestamptz
) from public, anon, authenticated;
grant execute on function public.revoke_workspace_invitation(
  uuid, uuid, uuid, timestamptz
) to service_role;

create or replace function public.redeem_workspace_invitation(
  p_token_hash text,
  p_user_id uuid,
  p_user_email text,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_inv public.workspace_invitations%rowtype;
  v_ws public.workspaces%rowtype;
  v_existing text;
  v_members integer;
  v_email text := lower(btrim(coalesce(p_user_email, '')));
begin
  if p_user_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;

  select * into v_inv
    from public.workspace_invitations
   where token_hash = p_token_hash
   for update;
  if not found then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;

  select * into v_ws
    from public.workspaces
   where id = v_inv.workspace_id;
  if not found or v_ws.kind <> 'shared' then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;

  if not public.workspace_host_active(v_inv.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  -- Idempotent for existing members: return their current role without
  -- failing on an already-consumed invite.
  select m.role into v_existing
    from public.workspace_members m
   where m.workspace_id = v_inv.workspace_id
     and m.user_id = p_user_id;
  if v_existing is not null then
    return jsonb_build_object(
      'workspace_id', v_ws.id,
      'workspace_name', v_ws.name,
      'role', v_existing,
      'already_member', true
    );
  end if;

  if v_inv.revoked_at is not null then
    raise exception 'invite_revoked' using errcode = 'P0001';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'invite_used' using errcode = 'P0001';
  end if;
  if v_inv.expires_at <= v_now then
    raise exception 'invite_expired' using errcode = 'P0001';
  end if;

  if v_inv.email is not null and lower(v_inv.email) <> v_email then
    raise exception 'email_mismatch' using errcode = 'P0001';
  end if;

  select count(*) into v_members
    from public.workspace_members m
   where m.workspace_id = v_inv.workspace_id;
  if v_members >= 50 then
    raise exception 'member_cap_reached' using errcode = 'P0001';
  end if;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_inv.workspace_id, p_user_id, v_inv.role);

  update public.workspace_invitations
     set accepted_at = v_now,
         accepted_by = p_user_id
   where id = v_inv.id;

  return jsonb_build_object(
    'workspace_id', v_ws.id,
    'workspace_name', v_ws.name,
    'role', v_inv.role,
    'already_member', false
  );
end;
$$;

revoke all on function public.redeem_workspace_invitation(
  text, uuid, text, timestamptz
) from public, anon, authenticated;
grant execute on function public.redeem_workspace_invitation(
  text, uuid, text, timestamptz
) to service_role;

create or replace function public.update_workspace_member_role(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_target_id uuid,
  p_role text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ws public.workspaces%rowtype;
  v_target public.workspace_members%rowtype;
  v_owners integer;
  v_new_owner uuid;
begin
  if p_workspace_id is null or p_actor_id is null or p_target_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_role is null
     or p_role not in ('owner', 'editor', 'commenter', 'viewer') then
    raise exception 'invalid_role' using errcode = 'P0001';
  end if;

  select * into v_ws
    from public.workspaces
   where id = p_workspace_id
   for update;
  if not found then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;
  if v_ws.kind <> 'shared' then
    raise exception 'personal_workspace' using errcode = 'P0001';
  end if;
  if not public.is_workspace_owner(p_workspace_id, p_actor_id) then
    raise exception 'not_owner' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(p_workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;
  if not public.collab_check_rate(
    p_actor_id, 'member_change', 120, 3600, now()
  ) then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  select * into v_target
    from public.workspace_members
   where workspace_id = p_workspace_id
     and user_id = p_target_id
   for update;
  if not found then
    raise exception 'member_not_found' using errcode = 'P0001';
  end if;

  if v_target.role = 'owner' and p_role <> 'owner' then
    select count(*) into v_owners
      from public.workspace_members m
     where m.workspace_id = p_workspace_id
       and m.role = 'owner';
    if v_owners <= 1 then
      raise exception 'last_owner' using errcode = 'P0001';
    end if;

    if v_ws.owner_id = p_target_id then
      select m.user_id into v_new_owner
        from public.workspace_members m
       where m.workspace_id = p_workspace_id
         and m.role = 'owner'
         and m.user_id <> p_target_id
       order by m.created_at asc, m.user_id asc
       limit 1;
      if v_new_owner is null then
        raise exception 'last_owner' using errcode = 'P0001';
      end if;
      update public.workspaces
         set owner_id = v_new_owner
       where id = p_workspace_id;
    end if;
  end if;

  update public.workspace_members
     set role = p_role
   where workspace_id = p_workspace_id
     and user_id = p_target_id
   returning * into v_target;

  return jsonb_build_object(
    'workspace_id', v_target.workspace_id,
    'user_id', v_target.user_id,
    'role', v_target.role,
    'updated_at', v_target.updated_at
  );
end;
$$;

revoke all on function public.update_workspace_member_role(uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.update_workspace_member_role(uuid, uuid, uuid, text)
  to service_role;

create or replace function public.remove_workspace_member(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_target_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ws public.workspaces%rowtype;
  v_target public.workspace_members%rowtype;
  v_owners integer;
  v_new_owner uuid;
begin
  if p_workspace_id is null or p_actor_id is null or p_target_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into v_ws
    from public.workspaces
   where id = p_workspace_id
   for update;
  if not found then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;
  if v_ws.kind <> 'shared' then
    raise exception 'personal_workspace' using errcode = 'P0001';
  end if;

  if p_actor_id <> p_target_id
     and not public.is_workspace_owner(p_workspace_id, p_actor_id) then
    raise exception 'not_owner' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(p_workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;
  if not public.collab_check_rate(
    p_actor_id, 'member_change', 120, 3600, now()
  ) then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  select * into v_target
    from public.workspace_members
   where workspace_id = p_workspace_id
     and user_id = p_target_id
   for update;
  if not found then
    raise exception 'member_not_found' using errcode = 'P0001';
  end if;

  if v_target.role = 'owner' then
    select count(*) into v_owners
      from public.workspace_members m
     where m.workspace_id = p_workspace_id
       and m.role = 'owner';
    if v_owners <= 1 then
      raise exception 'last_owner' using errcode = 'P0001';
    end if;
    if v_ws.owner_id = p_target_id then
      select m.user_id into v_new_owner
        from public.workspace_members m
       where m.workspace_id = p_workspace_id
         and m.role = 'owner'
         and m.user_id <> p_target_id
       order by m.created_at asc, m.user_id asc
       limit 1;
      if v_new_owner is null then
        raise exception 'last_owner' using errcode = 'P0001';
      end if;
      update public.workspaces
         set owner_id = v_new_owner
       where id = p_workspace_id;
    end if;
  end if;

  delete from public.workspace_members
   where workspace_id = p_workspace_id
     and user_id = p_target_id;

  return jsonb_build_object(
    'workspace_id', p_workspace_id,
    'user_id', p_target_id,
    'removed', true,
    'owner_id', coalesce(v_new_owner, v_ws.owner_id)
  );
end;
$$;

revoke all on function public.remove_workspace_member(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.remove_workspace_member(uuid, uuid, uuid)
  to service_role;

create or replace function public.delete_shared_workspace(
  p_workspace_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ws public.workspaces%rowtype;
begin
  if p_workspace_id is null or p_actor_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into v_ws
    from public.workspaces
   where id = p_workspace_id
   for update;
  if not found then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;
  if v_ws.kind <> 'shared' then
    raise exception 'personal_workspace' using errcode = 'P0001';
  end if;
  if not public.is_workspace_owner(p_workspace_id, p_actor_id) then
    raise exception 'not_owner' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(p_workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.publications p where p.workspace_id = p_workspace_id
  ) then
    raise exception 'publications_exist' using errcode = 'P0001';
  end if;

  if not public.collab_check_rate(
    p_actor_id, 'member_change', 120, 3600, now()
  ) then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  delete from public.workspaces where id = p_workspace_id;

  return jsonb_build_object(
    'workspace_id', p_workspace_id,
    'deleted', true
  );
end;
$$;

revoke all on function public.delete_shared_workspace(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.delete_shared_workspace(uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- RLS tightening for workspaces, memberships, and access visibility
-- ---------------------------------------------------------------------------

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;

drop policy if exists workspaces_select_member on public.workspaces;
create policy workspaces_select_member on public.workspaces
  for select to authenticated
  using (
    public.is_workspace_member(id)
    and (
      kind = 'personal'
      or public.workspace_host_active(id)
    )
  );

drop policy if exists workspaces_update_owner on public.workspaces;
create policy workspaces_update_personal_owner on public.workspaces
  for update to authenticated
  using (kind = 'personal' and public.is_workspace_owner(id))
  with check (
    kind = 'personal'
    and owner_id = auth.uid()
    and public.is_workspace_owner(id)
  );

-- No direct insert/delete policies or grants for workspaces; shared metadata
-- writes happen only through service-role workspace-* handlers/RPCs.

drop policy if exists workspace_members_select_member on public.workspace_members;
create policy workspace_members_select_member on public.workspace_members
  for select to authenticated
  using (
    user_id = auth.uid()
    or (
      public.is_workspace_member(workspace_id)
      and (
        exists (
          select 1
          from public.workspaces w
          where w.id = workspace_id
            and w.kind = 'personal'
        )
        or public.workspace_host_active(workspace_id)
      )
    )
  );

drop policy if exists workspace_members_insert_owner on public.workspace_members;
drop policy if exists workspace_members_update_owner on public.workspace_members;
drop policy if exists workspace_members_delete_owner on public.workspace_members;

-- Table privileges: clients may read their visible rows only; all writes go
-- through service-role edge RPCs.

revoke all on table public.workspaces from public, anon, authenticated;
grant select, update on table public.workspaces to authenticated;
grant all on table public.workspaces to service_role;

revoke all on table public.workspace_members from public, anon, authenticated;
grant select on table public.workspace_members to authenticated;
grant all on table public.workspace_members to service_role;

-- Profiles: update own display_name only (no insert/delete); invites/rate
-- tables are service-role only (revoked above).
revoke all on table public.profiles from public, anon;
grant select, update on table public.profiles to authenticated;
grant all on table public.profiles to service_role;
