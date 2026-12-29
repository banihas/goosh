-- Invite-only cloud sync allowlist, admins, and profile/account support.
--
-- Cloud sync is invite-only by default in every deployment:
--   * public.sync_invites is an allowlist of normalized emails (admins have
--     is_admin = true). Revoking an invite sets revoked_at.
--   * public.sync_admins records admin user ids. Admin identity is keyed by
--     user_id so it survives an auth email change; an admin invite row follows
--     the admin's email change and the seed admin is protected from accidental
--     revocation/deletion.
--   * Invited/admin users sync for free in both self-hosted and hosted mode.
--     Hosted mode keeps its existing paid Sync/Ask entitlement behavior as an
--     additional way to access sync. Self-hosted mode requires an invite/admin
--     allowlist entry.
--   * The captain account nodeautomate@gmail.com is seeded as the bootstrap
--     admin and is the only allowed account initially.
--   * Invite management RPCs are service-role only; edge functions authenticate
--     the caller and verify they are an admin before calling them.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.sync_normalize_email(p_email text)
returns text
language sql
immutable
as $$
  select lower(btrim(coalesce(p_email, '')));
$$;

create or replace function public.sync_valid_email(p_email text)
returns boolean
language sql
immutable
as $$
  select p_email = public.sync_normalize_email(p_email)
    and char_length(p_email) between 3 and 254
    and p_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$';
$$;

revoke all on function public.sync_normalize_email(text) from public, anon, authenticated;
revoke all on function public.sync_valid_email(text) from public, anon, authenticated;
grant execute on function public.sync_normalize_email(text) to service_role;
grant execute on function public.sync_valid_email(text) to service_role;

-- ---------------------------------------------------------------------------
-- Allowlist and admin tables
-- ---------------------------------------------------------------------------

create table public.sync_invites (
  email text primary key,
  is_admin boolean not null default false,
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint sync_invites_email_valid check (
    email = public.sync_normalize_email(email)
    and public.sync_valid_email(email)
  )
);

create index sync_invites_active_idx
  on public.sync_invites (email)
  where revoked_at is null;

create table public.sync_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null default ''
    check (email = public.sync_normalize_email(email)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists set_sync_invites_updated_at on public.sync_invites;
create trigger set_sync_invites_updated_at
before insert or update on public.sync_invites
for each row execute function public.set_updated_at();

drop trigger if exists set_sync_admins_updated_at on public.sync_admins;
create trigger set_sync_admins_updated_at
before insert or update on public.sync_admins
for each row execute function public.set_updated_at();

alter table public.sync_invites enable row level security;
alter table public.sync_admins enable row level security;

revoke all on table public.sync_invites from public, anon, authenticated;
revoke all on table public.sync_admins from public, anon, authenticated;
grant all on table public.sync_invites to service_role;
grant all on table public.sync_admins to service_role;

-- Seed the captain account as bootstrap admin (allowed before first sign-in).
insert into public.sync_invites (email, is_admin)
values ('nodeautomate@gmail.com', true)
on conflict (email) do update
  set is_admin = true, revoked_at = null, updated_at = now();

-- ---------------------------------------------------------------------------
-- Bootstrapping trigger: keep admin/invite access attached to accounts across
-- email changes and promote accounts that match the seeded admin email.
-- ---------------------------------------------------------------------------

create or replace function public.protect_sync_admin_seed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if old.is_admin
       and not exists (
         select 1 from public.sync_invites
          where email <> old.email
            and is_admin = true
            and revoked_at is null
       ) then
      raise exception 'last_sync_admin' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if old.is_admin
       and old.revoked_at is null
       and (new.is_admin = false or new.revoked_at is not null)
       and not exists (
         select 1 from public.sync_invites
          where email <> old.email
            and is_admin = true
            and revoked_at is null
       ) then
      raise exception 'last_sync_admin' using errcode = 'P0001';
    end if;
    return new;
  end if;

  return new;
end;
$$;

revoke all on function public.protect_sync_admin_seed() from public, anon, authenticated;

drop trigger if exists protect_sync_admin_seed on public.sync_invites;
create trigger protect_sync_admin_seed
before update or delete on public.sync_invites
for each row execute function public.protect_sync_admin_seed();

create or replace function public.handle_sync_access_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old text := '';
  v_new text := public.sync_normalize_email(new.email);
  v_is_admin boolean := false;
begin
  if v_new = '' then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    v_old := public.sync_normalize_email(old.email);
  end if;

  v_is_admin := exists (
    select 1 from public.sync_admins a where a.user_id = new.id
  );

  if tg_op = 'UPDATE' and v_old <> '' and v_old <> v_new then
    if v_is_admin then
      -- Admins stay admins independent of email.
      update public.sync_admins
         set email = v_new
       where user_id = new.id;

      -- Move the seed/admin invite row so the old email is not left as an
      -- admin invite target.
      if exists (
        select 1 from public.sync_invites
         where email = v_old and is_admin = true
      ) then
        insert into public.sync_invites
          (email, is_admin, invited_by, created_at, updated_at, revoked_at)
        select v_new, true, invited_by, created_at, now(), null
          from public.sync_invites
         where email = v_old and is_admin = true
         limit 1
        on conflict (email) do update
          set is_admin = true, revoked_at = null, updated_at = now();
        delete from public.sync_invites
         where email = v_old and is_admin = true;
      end if;
    else
      -- Invited accounts keep their active invite when they change email.
      if exists (
        select 1 from public.sync_invites
         where email = v_old
           and is_admin = false
           and revoked_at is null
      ) then
        insert into public.sync_invites
          (email, is_admin, invited_by, created_at, updated_at, revoked_at)
        select v_new, false, invited_by, created_at, now(), null
          from public.sync_invites
         where email = v_old
           and is_admin = false
           and revoked_at is null
         limit 1
        on conflict (email) do update
          set revoked_at = null, updated_at = now();
        delete from public.sync_invites
         where email = v_old
           and is_admin = false
           and revoked_at is null;
      end if;
    end if;
  end if;

  -- Promote accounts whose current email matches an active admin invite.
  if exists (
    select 1 from public.sync_invites
     where email = v_new and is_admin = true and revoked_at is null
  ) then
    insert into public.sync_admins (user_id, email)
    values (new.id, v_new)
    on conflict (user_id) do update
      set email = excluded.email;
  end if;

  return new;
end;
$$;

revoke all on function public.handle_sync_access_auth_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_sync_access on auth.users;
create trigger on_auth_user_sync_access
after insert or update of email on auth.users
for each row execute function public.handle_sync_access_auth_user();

-- Backfill existing accounts: promote any auth user matching an active admin
-- invite (including nodeautomate@gmail.com).
insert into public.sync_admins (user_id, email)
select u.id, public.sync_normalize_email(u.email)
from auth.users u
join public.sync_invites i
  on i.email = public.sync_normalize_email(u.email)
 and i.is_admin = true
 and i.revoked_at is null
where public.sync_normalize_email(u.email) <> ''
on conflict (user_id) do update
  set email = excluded.email;

-- ---------------------------------------------------------------------------
-- Access helpers
-- ---------------------------------------------------------------------------

create or replace function public.is_sync_admin_user(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_user_id is not null and (
    exists (
      select 1 from public.sync_admins a where a.user_id = p_user_id
    )
    or exists (
      select 1
      from auth.users u
      join public.sync_invites i
        on i.email = public.sync_normalize_email(u.email)
      where u.id = p_user_id
        and i.is_admin = true
        and i.revoked_at is null
    )
  );
$$;

revoke all on function public.is_sync_admin_user(uuid)
  from public, anon, authenticated;
grant execute on function public.is_sync_admin_user(uuid) to service_role;

-- Internal allowlist check: admin user OR active invite email (self-hosted
-- invite-only sync and the free invited/admin path on hosted).
create or replace function public.sync_user_allowed(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_user_id is not null and (
    public.is_sync_admin_user(p_user_id)
    or exists (
      select 1
      from auth.users u
      join public.sync_invites i
        on i.email = public.sync_normalize_email(u.email)
      where u.id = p_user_id
        and i.revoked_at is null
    )
  );
$$;

revoke all on function public.sync_user_allowed(uuid)
  from public, anon, authenticated;
grant execute on function public.sync_user_allowed(uuid) to service_role;

create or replace function public.is_sync_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.is_sync_admin_user(auth.uid());
$$;

revoke all on function public.is_sync_admin() from public, anon;
grant execute on function public.is_sync_admin() to authenticated, service_role;

-- Sync access:
--   * invited/admin accounts always allowed for free (both modes);
--   * hosted_mode = true preserves the existing paid Sync/Ask entitlement
--     behavior as an additional path;
--   * self-hosted mode (hosted_mode = false) is invite-only.
create or replace function public.has_sync_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when auth.uid() is null then false
    when public.sync_user_allowed(auth.uid()) then true
    when not exists (
      select 1 from public.billing_settings
      where id = true and hosted_mode = true
    ) then false
    else exists (
      select 1
      from public.user_entitlements e
      where e.user_id = auth.uid()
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

-- ---------------------------------------------------------------------------
-- Safe client-facing entitlement summary, including cloud-sync access state
-- ---------------------------------------------------------------------------

create or replace function public.get_my_entitlement()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_hosted boolean := false;
  v_row public.user_entitlements%rowtype;
  v_sync_enabled boolean := false;
  v_admin boolean := false;
begin
  select coalesce(hosted_mode, false)
    into v_hosted
    from public.billing_settings
    where id = true;
  v_hosted := coalesce(v_hosted, false);

  if v_uid is not null then
    select * into v_row
      from public.user_entitlements
      where user_id = v_uid;
  end if;

  v_sync_enabled := public.has_sync_access();
  v_admin := public.is_sync_admin();

  return jsonb_build_object(
    'hosted', v_hosted,
    'hosted_mode', v_hosted,
    'tier', coalesce(v_row.tier, 'free'),
    'status', coalesce(v_row.status, 'active'),
    'sync_enabled', v_sync_enabled,
    'invite_required', v_uid is not null and not v_sync_enabled,
    'is_admin', v_admin,
    'sync_access', case
      when v_uid is null then 'signed_out'
      when v_sync_enabled then 'active'
      else 'invite_required'
    end,
    'ask_enabled', public.has_ask_access(),
    'current_period_end', v_row.current_period_end,
    'grace_until', v_row.grace_until,
    'canceled_at', v_row.canceled_at,
    'has_billing_account', v_row.paddle_customer_id is not null,
    'paddle_subscription_id', case
      when v_row.paddle_subscription_id is null then null
      else 'linked'
    end,
    'updated_at', v_row.updated_at
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Invite management RPCs (service-role only). The edge functions authenticate
-- the caller, pass the authenticated user id as p_actor_id, and re-check
-- admin status inside each RPC.
-- ---------------------------------------------------------------------------

create or replace function public.sync_admin_list(p_actor_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_sync_admin_user(p_actor_id) then
    raise exception 'admin_required' using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'admins', coalesce((
      select jsonb_agg(distinct email order by email)
      from (
        select a.email
          from public.sync_admins a
         where a.email <> ''
        union
        select i.email
          from public.sync_invites i
         where i.is_admin = true and i.revoked_at is null
      ) s
    ), '[]'::jsonb),
    'invites', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'email', i.email,
          'createdAt', i.created_at
        )
        order by i.created_at, i.email
      )
      from public.sync_invites i
      where i.revoked_at is null
        and i.is_admin = false
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.sync_admin_add_invite(
  p_actor_id uuid,
  p_email text,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := public.sync_normalize_email(p_email);
  v_now timestamptz := coalesce(p_now, now());
  v_created_at timestamptz;
begin
  if not public.is_sync_admin_user(p_actor_id) then
    raise exception 'admin_required' using errcode = 'P0001';
  end if;
  if not public.sync_valid_email(v_email) then
    raise exception 'invalid_email' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.sync_invites
     where email = v_email and is_admin = true
  ) or exists (
    select 1 from public.sync_admins where email = v_email
  ) then
    raise exception 'admin_protected' using errcode = 'P0001';
  end if;

  insert into public.sync_invites
    (email, is_admin, invited_by, created_at, updated_at, revoked_at)
  values (v_email, false, p_actor_id, v_now, v_now, null)
  on conflict (email) do update
    set invited_by = excluded.invited_by,
        revoked_at = null,
        updated_at = excluded.updated_at;

  select created_at into v_created_at
    from public.sync_invites
   where email = v_email;

  return jsonb_build_object('email', v_email, 'createdAt', v_created_at);
end;
$$;

create or replace function public.sync_admin_revoke_invite(
  p_actor_id uuid,
  p_email text,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := public.sync_normalize_email(p_email);
  v_now timestamptz := coalesce(p_now, now());
  v_row public.sync_invites%rowtype;
begin
  if not public.is_sync_admin_user(p_actor_id) then
    raise exception 'admin_required' using errcode = 'P0001';
  end if;
  if not public.sync_valid_email(v_email) then
    raise exception 'invalid_email' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.sync_invites
   where email = v_email
   for update;
  if not found or v_row.revoked_at is not null then
    raise exception 'invite_not_found' using errcode = 'P0001';
  end if;
  if v_row.is_admin
     or exists (select 1 from public.sync_admins where email = v_email) then
    raise exception 'admin_protected' using errcode = 'P0001';
  end if;

  update public.sync_invites
     set revoked_at = v_now
   where email = v_email;

  return jsonb_build_object('email', v_email, 'revokedAt', v_now);
end;
$$;

revoke all on function public.sync_admin_list(uuid)
  from public, anon, authenticated;
revoke all on function public.sync_admin_add_invite(uuid, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.sync_admin_revoke_invite(uuid, text, timestamptz)
  from public, anon, authenticated;

grant execute on function public.sync_admin_list(uuid) to service_role;
grant execute on function public.sync_admin_add_invite(uuid, text, timestamptz)
  to service_role;
grant execute on function public.sync_admin_revoke_invite(uuid, text, timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- Retention purge: invited/admin accounts sync free and must not be purged
-- when a paid entitlement lapses. Lapsed non-invited hosted accounts retain
-- the existing 30-day purge behavior.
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
    where not public.sync_user_allowed(e.user_id)
      and not (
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
