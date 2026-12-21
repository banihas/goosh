-- Goosh hosted-cloud entitlements and server-side sync gating.
--
-- The open-source default is self-hosted: billing_settings.hosted_mode is
-- false, so every authenticated user keeps free sync access without billing.
-- The hosted Goosh Cloud project flips hosted_mode to true (see
-- docs/hosted-cloud.md); from then on sync rows are only readable/writable by
-- users with an effective `sync` or `ask` entitlement.
--
-- Entitlements are written exclusively by the server-side Paddle webhook
-- (service role). Clients may only read their own row; writes are blocked by
-- RLS and revoked privileges.

-- ---------------------------------------------------------------------------
-- Hosted-mode switch (singleton row)
-- ---------------------------------------------------------------------------

create table public.billing_settings (
  id boolean primary key default true check (id),
  hosted_mode boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.billing_settings (id, hosted_mode)
values (true, false)
on conflict (id) do nothing;

drop trigger if exists set_billing_settings_updated_at on public.billing_settings;
create trigger set_billing_settings_updated_at
before insert or update on public.billing_settings
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Per-user entitlement record, keyed to auth.users
-- ---------------------------------------------------------------------------

create table public.user_entitlements (
  user_id uuid not null primary key references auth.users (id) on delete cascade,
  tier text not null default 'free'
    check (tier in ('free', 'sync', 'ask')),
  status text not null default 'active'
    check (status in ('active', 'trialing', 'past_due', 'cancelled', 'expired')),
  paddle_customer_id text,
  paddle_subscription_id text,
  paddle_price_id text,
  billing_interval text
    check (billing_interval is null or billing_interval in ('month', 'year')),
  current_period_end timestamptz,
  grace_until timestamptz,
  canceled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index user_entitlements_paddle_customer_idx
  on public.user_entitlements (paddle_customer_id)
  where paddle_customer_id is not null;
create unique index user_entitlements_paddle_subscription_idx
  on public.user_entitlements (paddle_subscription_id)
  where paddle_subscription_id is not null;
create index user_entitlements_status_idx
  on public.user_entitlements (status, grace_until);

drop trigger if exists set_user_entitlements_updated_at on public.user_entitlements;
create trigger set_user_entitlements_updated_at
before insert or update on public.user_entitlements
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row-level security on billing tables
-- Users read only their own entitlement; only the service role writes.
-- ---------------------------------------------------------------------------

alter table public.billing_settings enable row level security;
alter table public.user_entitlements enable row level security;

revoke all on table public.billing_settings from anon, authenticated;
revoke all on table public.user_entitlements from anon, authenticated;
grant select on table public.user_entitlements to authenticated;
grant all on table public.billing_settings to service_role;
grant all on table public.user_entitlements to service_role;

drop policy if exists user_entitlements_select_own on public.user_entitlements;
create policy user_entitlements_select_own on public.user_entitlements
  for select to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Effective-entitlement helpers (security definer, pinned search_path)
-- ---------------------------------------------------------------------------

-- True when the caller may read/write sync rows.
-- Self-hosted default (hosted_mode = false): always true for authenticated
-- callers, preserving free self-hosted sync. Hosted mode: requires an active
-- or trialing `sync`/`ask` entitlement, or `past_due` within grace_until.
create or replace function public.has_sync_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when not exists (
      select 1 from public.billing_settings
      where id = true and hosted_mode = true
    ) then true
    when auth.uid() is null then false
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

-- True when the caller may use the hosted Goosh Ask (RAG) tier.
-- Future goosh-rag server code calls this helper; self-hosted deployments do
-- not grant the hosted Ask tier.
create or replace function public.has_ask_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when not exists (
      select 1 from public.billing_settings
      where id = true and hosted_mode = true
    ) then false
    when auth.uid() is null then false
    else exists (
      select 1
      from public.user_entitlements e
      where e.user_id = auth.uid()
        and e.tier = 'ask'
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

-- Safe client-facing summary of the caller's own effective entitlement.
-- Never accepts a user id: it always describes auth.uid().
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

  return jsonb_build_object(
    'hosted', v_hosted,
    'hosted_mode', v_hosted,
    'tier', coalesce(v_row.tier, 'free'),
    'status', coalesce(v_row.status, 'active'),
    'sync_enabled', public.has_sync_access(),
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

revoke all on function public.has_sync_access() from public, anon;
revoke all on function public.has_ask_access() from public, anon;
revoke all on function public.get_my_entitlement() from public, anon;
grant execute on function public.has_sync_access() to authenticated, service_role;
grant execute on function public.has_ask_access() to authenticated, service_role;
grant execute on function public.get_my_entitlement() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Gate existing sync tables and cover storage by effective entitlement.
-- Owner isolation (user_id = auth.uid()) stays in place; hosted mode adds the
-- entitlement check so free/cancelled/grace-expired accounts cannot read or
-- write sync rows. Self-hosted mode keeps working without billing.
-- ---------------------------------------------------------------------------

drop policy if exists books_select_own on public.books;
create policy books_select_own on public.books
  for select to authenticated
  using (user_id = auth.uid() and public.has_sync_access());
drop policy if exists books_insert_own on public.books;
create policy books_insert_own on public.books
  for insert to authenticated
  with check (user_id = auth.uid() and public.has_sync_access());
drop policy if exists books_update_own on public.books;
create policy books_update_own on public.books
  for update to authenticated
  using (user_id = auth.uid() and public.has_sync_access())
  with check (user_id = auth.uid() and public.has_sync_access());
drop policy if exists books_delete_own on public.books;
create policy books_delete_own on public.books
  for delete to authenticated
  using (user_id = auth.uid() and public.has_sync_access());

drop policy if exists reading_progress_select_own on public.reading_progress;
create policy reading_progress_select_own on public.reading_progress
  for select to authenticated
  using (user_id = auth.uid() and public.has_sync_access());
drop policy if exists reading_progress_insert_own on public.reading_progress;
create policy reading_progress_insert_own on public.reading_progress
  for insert to authenticated
  with check (user_id = auth.uid() and public.has_sync_access());
drop policy if exists reading_progress_update_own on public.reading_progress;
create policy reading_progress_update_own on public.reading_progress
  for update to authenticated
  using (user_id = auth.uid() and public.has_sync_access())
  with check (user_id = auth.uid() and public.has_sync_access());
drop policy if exists reading_progress_delete_own on public.reading_progress;
create policy reading_progress_delete_own on public.reading_progress
  for delete to authenticated
  using (user_id = auth.uid() and public.has_sync_access());

drop policy if exists highlights_select_own on public.highlights;
create policy highlights_select_own on public.highlights
  for select to authenticated
  using (user_id = auth.uid() and public.has_sync_access());
drop policy if exists highlights_insert_own on public.highlights;
create policy highlights_insert_own on public.highlights
  for insert to authenticated
  with check (user_id = auth.uid() and public.has_sync_access());
drop policy if exists highlights_update_own on public.highlights;
create policy highlights_update_own on public.highlights
  for update to authenticated
  using (user_id = auth.uid() and public.has_sync_access())
  with check (user_id = auth.uid() and public.has_sync_access());
drop policy if exists highlights_delete_own on public.highlights;
create policy highlights_delete_own on public.highlights
  for delete to authenticated
  using (user_id = auth.uid() and public.has_sync_access());

drop policy if exists user_settings_select_own on public.user_settings;
create policy user_settings_select_own on public.user_settings
  for select to authenticated
  using (user_id = auth.uid() and public.has_sync_access());
drop policy if exists user_settings_insert_own on public.user_settings;
create policy user_settings_insert_own on public.user_settings
  for insert to authenticated
  with check (user_id = auth.uid() and public.has_sync_access());
drop policy if exists user_settings_update_own on public.user_settings;
create policy user_settings_update_own on public.user_settings
  for update to authenticated
  using (user_id = auth.uid() and public.has_sync_access())
  with check (user_id = auth.uid() and public.has_sync_access());
drop policy if exists user_settings_delete_own on public.user_settings;
create policy user_settings_delete_own on public.user_settings
  for delete to authenticated
  using (user_id = auth.uid() and public.has_sync_access());

drop policy if exists book_covers_select_own on storage.objects;
create policy book_covers_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  );

drop policy if exists book_covers_insert_own on storage.objects;
create policy book_covers_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  );

drop policy if exists book_covers_update_own on storage.objects;
create policy book_covers_update_own on storage.objects
  for update to authenticated
  using (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  )
  with check (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  );

drop policy if exists book_covers_delete_own on storage.objects;
create policy book_covers_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  );

-- ---------------------------------------------------------------------------
-- Retention purge for lapsed hosted accounts.
-- Sync rows for accounts without sync access are retained for p_retention
-- (default 30 days after grace/cancellation/expiry), then removed. Billing
-- rows are kept for accounting/audit; auth users are untouched. Operators
-- (service_role / SQL editor) call this on a schedule. Self-hosted mode is a
-- no-op.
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
