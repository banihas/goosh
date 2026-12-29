-- Private per-user Storage bucket for synced source book files.
--
-- Goosh Sync uploads original non-Markdown source files (PDF, EPUB, DOCX,
-- HTML, text, image) so another signed-in device can download and extract the
-- same readable content. Objects live at <user_id>/<book_hash>; each user is
-- confined to their own top-level folder and needs active sync access, matching
-- the existing book-covers bucket policies.

insert into storage.buckets (id, name, public, file_size_limit)
values ('book-sources', 'book-sources', false, 52428800)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit;

drop policy if exists book_sources_select_own on storage.objects;
create policy book_sources_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'book-sources'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  );

drop policy if exists book_sources_insert_own on storage.objects;
create policy book_sources_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'book-sources'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  );

drop policy if exists book_sources_update_own on storage.objects;
create policy book_sources_update_own on storage.objects
  for update to authenticated
  using (
    bucket_id = 'book-sources'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  )
  with check (
    bucket_id = 'book-sources'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  );

drop policy if exists book_sources_delete_own on storage.objects;
create policy book_sources_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'book-sources'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.has_sync_access()
  );

-- Keep the lapsed-account retention purge removing source files alongside
-- covers. Function body mirrors 20261229000001_cloud_sync_invites.sql with the
-- book-sources bucket added.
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
      where bucket_id in ('book-covers', 'book-sources')
        and (storage.foldername(name))[1] = r.user_id::text;
    v_purged := v_purged + 1;
  end loop;

  return v_purged;
end;
$$;

revoke all on function public.purge_expired_sync_data(interval)
  from public, anon, authenticated;
grant execute on function public.purge_expired_sync_data(interval) to service_role;
