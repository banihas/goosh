-- Goosh sync RLS verification.
--
-- Run after `supabase db reset`:
--   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
--
-- The whole test runs in a transaction and rolls back. As authenticated user
-- Alice it proves Alice cannot read, update, or delete Bob's sync rows or cover
-- object, while Alice can read/update her own rows and is refused inserts for
-- another user's user_id/folder.

\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email)
values
  ('11111111-1111-1111-1111-111111111111', 'alice@example.com'),
  ('22222222-2222-2222-2222-222222222222', 'bob@example.com');

-- Cloud sync is invite-only in every deployment. Invite Alice so the
-- self-hosted isolation checks prove an allowed account's own-row access while
-- uninvited Bob's data stays protected from Alice.
insert into public.sync_invites (email) values ('alice@example.com');

insert into public.books (user_id, book_hash, title, author, page_count, source_file_name)
values
  ('11111111-1111-1111-1111-111111111111', 'book-a', 'Alice Book', 'Alice Author', 10, 'alice.pdf'),
  ('22222222-2222-2222-2222-222222222222', 'book-b', 'Bob Book', 'Bob Author', 20, 'bob.pdf');

insert into public.reading_progress (user_id, book_hash, chapter_id, paragraph_id, char_offset, percent, finished)
values
  ('11111111-1111-1111-1111-111111111111', 'book-a', 'c1', 'p1', 3, 0.25, false),
  ('22222222-2222-2222-2222-222222222222', 'book-b', 'c2', 'p2', 7, 0.75, true);

insert into public.highlights (user_id, id, book_hash, chapter_id, paragraph_id, start_offset, end_offset, color)
values
  ('11111111-1111-1111-1111-111111111111', 'highlight-a', 'book-a', 'c1', 'p1', 0, 4, 'yellow'),
  ('22222222-2222-2222-2222-222222222222', 'highlight-b', 'book-b', 'c2', 'p2', 2, 8, 'yellow');

insert into public.user_settings (user_id, reader_json, tts_json)
values
  ('11111111-1111-1111-1111-111111111111', '{"theme":"paper"}', '{"providerId":"openrouter"}'),
  ('22222222-2222-2222-2222-222222222222', '{"theme":"night"}', '{"providerId":"elevenlabs"}');

insert into storage.objects (bucket_id, name, owner)
values
  ('book-covers', '11111111-1111-1111-1111-111111111111/book-a.jpg', '11111111-1111-1111-1111-111111111111'),
  ('book-covers', '22222222-2222-2222-2222-222222222222/book-b.jpg', '22222222-2222-2222-2222-222222222222');

-- Act as authenticated Alice for all subsequent checks.
set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
select set_config(
  'request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);
-- Supabase's storage schema blocks direct SQL DELETE unless the Storage API's
-- session flag is set. Enabling it here lets the DELETE below reach RLS so the
-- policy itself is what prevents Alice from deleting Bob's cover object.
select set_config('storage.allow_delete_query', 'true', true);

do $$
declare
  v_count int;
  v_rows int;
begin
  -- Positive controls: Alice sees exactly her own rows and cover.
  select count(*) into v_count from public.books;
  if v_count <> 1 then
    raise exception 'RLS failed: expected Alice to see 1 book, saw %', v_count;
  end if;
  select count(*) into v_count from public.books where book_hash = 'book-a';
  if v_count <> 1 then
    raise exception 'RLS failed: Alice cannot read her own book row';
  end if;
  select count(*) into v_count from public.reading_progress;
  if v_count <> 1 then
    raise exception 'RLS failed: expected Alice to see 1 reading_progress row, saw %', v_count;
  end if;
  select count(*) into v_count from public.highlights;
  if v_count <> 1 then
    raise exception 'RLS failed: expected Alice to see 1 highlight row, saw %', v_count;
  end if;
  select count(*) into v_count from public.user_settings;
  if v_count <> 1 then
    raise exception 'RLS failed: expected Alice to see 1 user_settings row, saw %', v_count;
  end if;
  select count(*) into v_count from storage.objects
  where bucket_id = 'book-covers'
    and name = '11111111-1111-1111-1111-111111111111/book-a.jpg';
  if v_count <> 1 then
    raise exception 'RLS failed: Alice cannot read her own cover object';
  end if;

  -- Alice cannot read any of Bob's rows or cover object.
  select count(*) into v_count from public.books where book_hash = 'book-b';
  if v_count <> 0 then
    raise exception 'RLS failed: Alice can read Bob''s book row';
  end if;
  select count(*) into v_count from public.books
  where user_id = '22222222-2222-2222-2222-222222222222';
  if v_count <> 0 then
    raise exception 'RLS failed: Alice can read a row owned by Bob';
  end if;
  select count(*) into v_count from public.reading_progress
  where book_hash = 'book-b' or user_id = '22222222-2222-2222-2222-222222222222';
  if v_count <> 0 then
    raise exception 'RLS failed: Alice can read Bob''s reading progress';
  end if;
  select count(*) into v_count from public.highlights
  where id = 'highlight-b' or user_id = '22222222-2222-2222-2222-222222222222';
  if v_count <> 0 then
    raise exception 'RLS failed: Alice can read Bob''s highlight';
  end if;
  select count(*) into v_count from public.user_settings
  where user_id = '22222222-2222-2222-2222-222222222222';
  if v_count <> 0 then
    raise exception 'RLS failed: Alice can read Bob''s settings';
  end if;
  select count(*) into v_count from storage.objects
  where bucket_id = 'book-covers'
    and name = '22222222-2222-2222-2222-222222222222/book-b.jpg';
  if v_count <> 0 then
    raise exception 'RLS failed: Alice can read Bob''s cover object';
  end if;

  -- Alice cannot update or delete Bob's rows.
  update public.books set title = 'Hacked' where book_hash = 'book-b';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice updated Bob''s book row';
  end if;
  delete from public.books where book_hash = 'book-b';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice deleted Bob''s book row';
  end if;

  update public.reading_progress set percent = 0.1 where book_hash = 'book-b';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice updated Bob''s reading progress';
  end if;
  delete from public.reading_progress where book_hash = 'book-b';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice deleted Bob''s reading progress';
  end if;

  update public.highlights set end_offset = 99 where id = 'highlight-b';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice updated Bob''s highlight';
  end if;
  delete from public.highlights where id = 'highlight-b';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice deleted Bob''s highlight';
  end if;

  update public.user_settings set reader_json = '{"theme":"hacked"}' where user_id = '22222222-2222-2222-2222-222222222222';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice updated Bob''s settings';
  end if;
  delete from public.user_settings where user_id = '22222222-2222-2222-2222-222222222222';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice deleted Bob''s settings';
  end if;

  -- Alice cannot update, rename, or delete Bob's cover object.
  update storage.objects
  set metadata = '{"tampered":true}'::jsonb
  where bucket_id = 'book-covers'
    and name = '22222222-2222-2222-2222-222222222222/book-b.jpg';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice updated Bob''s cover object';
  end if;
  update storage.objects
  set name = '11111111-1111-1111-1111-111111111111/stolen.jpg'
  where bucket_id = 'book-covers'
    and name = '22222222-2222-2222-2222-222222222222/book-b.jpg';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice renamed Bob''s cover object';
  end if;
  delete from storage.objects
  where bucket_id = 'book-covers'
    and name = '22222222-2222-2222-2222-222222222222/book-b.jpg';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'RLS failed: Alice deleted Bob''s cover object';
  end if;

  -- Alice can update her own rows and cover metadata.
  update public.books set title = 'Alice Updated' where book_hash = 'book-a';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'RLS failed: Alice cannot update her own book row';
  end if;
  update public.user_settings set reader_json = '{"theme":"sepia"}'
  where user_id = '11111111-1111-1111-1111-111111111111';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'RLS failed: Alice cannot update her own settings row';
  end if;

  -- Alice cannot insert rows owned by Bob or write into Bob's folder.
  begin
    insert into public.books (user_id, book_hash, title, author)
    values ('22222222-2222-2222-2222-222222222222', 'book-b2', 'Injected', 'Injected');
    raise exception 'RLS failed: Alice inserted a book row for Bob';
  exception when insufficient_privilege then
    null;
  end;

  begin
    insert into public.reading_progress (user_id, book_hash, chapter_id, paragraph_id)
    values ('22222222-2222-2222-2222-222222222222', 'book-b2', 'c', 'p');
    raise exception 'RLS failed: Alice inserted reading progress for Bob';
  exception when insufficient_privilege then
    null;
  end;

  begin
    insert into public.highlights (user_id, id, book_hash, chapter_id, paragraph_id, start_offset, end_offset)
    values ('22222222-2222-2222-2222-222222222222', 'injected-h', 'book-b2', 'c', 'p', 0, 1);
    raise exception 'RLS failed: Alice inserted a highlight for Bob';
  exception when insufficient_privilege then
    null;
  end;

  begin
    insert into public.user_settings (user_id, reader_json, tts_json)
    values ('22222222-2222-2222-2222-222222222222', '{}', '{}');
    raise exception 'RLS failed: Alice inserted settings for Bob';
  exception when insufficient_privilege then
    null;
  end;

  begin
    insert into storage.objects (bucket_id, name)
    values ('book-covers', '22222222-2222-2222-2222-222222222222/uploaded.jpg');
    raise exception 'RLS failed: Alice uploaded a cover into Bob''s folder';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

-- Verify as the table owner that Bob's data was untouched and Alice's own
-- update applied, then roll everything back.
reset role;

do $$
declare
  v_count int;
begin
  select count(*) into v_count from public.books
  where user_id = '22222222-2222-2222-2222-222222222222'
    and book_hash = 'book-b'
    and title = 'Bob Book';
  if v_count <> 1 then
    raise exception 'RLS failed: Bob''s book row was modified or deleted';
  end if;
  select count(*) into v_count from public.books
  where user_id = '11111111-1111-1111-1111-111111111111'
    and book_hash = 'book-a'
    and title = 'Alice Updated';
  if v_count <> 1 then
    raise exception 'RLS failed: Alice''s allowed book update did not persist';
  end if;
  select count(*) into v_count from public.reading_progress
  where user_id = '22222222-2222-2222-2222-222222222222'
    and book_hash = 'book-b'
    and percent = 0.75
    and finished = true;
  if v_count <> 1 then
    raise exception 'RLS failed: Bob''s reading progress was modified or deleted';
  end if;
  select count(*) into v_count from public.highlights
  where user_id = '22222222-2222-2222-2222-222222222222'
    and id = 'highlight-b'
    and end_offset = 8;
  if v_count <> 1 then
    raise exception 'RLS failed: Bob''s highlight was modified or deleted';
  end if;
  select count(*) into v_count from public.user_settings
  where user_id = '22222222-2222-2222-2222-222222222222'
    and reader_json = '{"theme":"night"}';
  if v_count <> 1 then
    raise exception 'RLS failed: Bob''s settings were modified or deleted';
  end if;
  select count(*) into v_count from storage.objects
  where bucket_id = 'book-covers'
    and name = '22222222-2222-2222-2222-222222222222/book-b.jpg';
  if v_count <> 1 then
    raise exception 'RLS failed: Bob''s cover object was modified or deleted';
  end if;
  select count(*) into v_count from public.books where book_hash = 'book-b2';
  if v_count <> 0 then
    raise exception 'RLS failed: an inserted row for Bob survived';
  end if;
  select count(*) into v_count from storage.objects
  where bucket_id = 'book-covers'
    and name = '22222222-2222-2222-2222-222222222222/uploaded.jpg';
  if v_count <> 0 then
    raise exception 'RLS failed: an injected cover object survived';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Self-hosted default: sync access is free without billing rows.
-- ---------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
select set_config(
  'request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

do $$
declare
  v_entitlement jsonb;
begin
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'hosted')::boolean is not false then
    raise exception 'Entitlement failed: self-hosted database should not report hosted mode';
  end if;
  if (v_entitlement->>'sync_enabled')::boolean is not true then
    raise exception 'Entitlement failed: self-hosted sync should be enabled without billing';
  end if;
  if (v_entitlement->>'tier') <> 'free' then
    raise exception 'Entitlement failed: expected free tier on self-hosted default, saw %', v_entitlement->>'tier';
  end if;
  if not public.has_sync_access() then
    raise exception 'Entitlement failed: has_sync_access should be true in self-hosted mode';
  end if;
  if public.has_ask_access() then
    raise exception 'Entitlement failed: hosted Ask tier should not be granted in self-hosted mode';
  end if;

  -- Clients cannot write their own entitlement row.
  begin
    insert into public.user_entitlements (user_id, tier, status)
    values ('11111111-1111-1111-1111-111111111111', 'ask', 'active');
    raise exception 'Entitlement failed: authenticated user inserted an entitlement row';
  exception when insufficient_privilege then
    null;
  end;

  -- Billing settings are not client-readable.
  begin
    perform 1 from public.billing_settings;
    raise exception 'Entitlement failed: authenticated user read billing_settings';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

reset role;

-- ---------------------------------------------------------------------------
-- Hosted mode: entitlements gate sync rows, covers, and RPC access.
-- ---------------------------------------------------------------------------

insert into auth.users (id, email)
values
  ('33333333-3333-3333-3333-333333333333', 'carol-paid@example.com'),
  ('44444444-4444-4444-4444-444444444444', 'dave-free@example.com'),
  ('55555555-5555-5555-5555-555555555555', 'erin-grace@example.com'),
  ('66666666-6666-6666-6666-666666666666', 'frank-grace-expired@example.com'),
  ('77777777-7777-7777-7777-777777777777', 'grace-cancelled@example.com'),
  ('88888888-8888-8888-8888-888888888888', 'heidi-expired@example.com'),
  ('99999999-9999-9999-9999-999999999999', 'ivan-ask@example.com'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'judy-paid@example.com');

insert into public.user_entitlements
  (user_id, tier, status, paddle_customer_id, paddle_subscription_id, current_period_end, grace_until, canceled_at)
values
  ('33333333-3333-3333-3333-333333333333', 'sync', 'active', 'ctm_carol', 'sub_carol', now() + interval '30 days', null, null),
  ('55555555-5555-5555-5555-555555555555', 'sync', 'past_due', 'ctm_erin', 'sub_erin', now() + interval '5 days', now() + interval '3 days', null),
  ('66666666-6666-6666-6666-666666666666', 'sync', 'past_due', 'ctm_frank', 'sub_frank', now() - interval '8 days', now() - interval '2 days', null),
  ('77777777-7777-7777-7777-777777777777', 'sync', 'cancelled', 'ctm_grace', 'sub_grace', now() - interval '1 day', null, now() - interval '1 day'),
  ('88888888-8888-8888-8888-888888888888', 'sync', 'expired', 'ctm_heidi', 'sub_heidi', now() - interval '5 days', null, null),
  ('99999999-9999-9999-9999-999999999999', 'ask', 'trialing', 'ctm_ivan', 'sub_ivan', now() + interval '10 days', null, null),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'sync', 'active', 'ctm_judy', 'sub_judy', now() + interval '30 days', null, null);

insert into public.books (user_id, book_hash, title, author, page_count, source_file_name)
values
  ('33333333-3333-3333-3333-333333333333', 'carol-book', 'Carol Book', 'Author', 10, 'carol.pdf'),
  ('44444444-4444-4444-4444-444444444444', 'dave-book', 'Dave Book', 'Author', 10, 'dave.pdf'),
  ('55555555-5555-5555-5555-555555555555', 'erin-book', 'Erin Book', 'Author', 10, 'erin.pdf'),
  ('66666666-6666-6666-6666-666666666666', 'frank-book', 'Frank Book', 'Author', 10, 'frank.pdf'),
  ('77777777-7777-7777-7777-777777777777', 'grace-book', 'Grace Book', 'Author', 10, 'grace.pdf'),
  ('88888888-8888-8888-8888-888888888888', 'heidi-book', 'Heidi Book', 'Author', 10, 'heidi.pdf'),
  ('99999999-9999-9999-9999-999999999999', 'ivan-book', 'Ivan Book', 'Author', 10, 'ivan.pdf'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'judy-book', 'Judy Book', 'Author', 10, 'judy.pdf');

insert into public.reading_progress (user_id, book_hash, chapter_id, paragraph_id, percent)
values
  ('33333333-3333-3333-3333-333333333333', 'carol-book', 'c1', 'p1', 0.5),
  ('44444444-4444-4444-4444-444444444444', 'dave-book', 'c1', 'p1', 0.5),
  ('55555555-5555-5555-5555-555555555555', 'erin-book', 'c1', 'p1', 0.5),
  ('66666666-6666-6666-6666-666666666666', 'frank-book', 'c1', 'p1', 0.5),
  ('77777777-7777-7777-7777-777777777777', 'grace-book', 'c1', 'p1', 0.5),
  ('88888888-8888-8888-8888-888888888888', 'heidi-book', 'c1', 'p1', 0.5),
  ('99999999-9999-9999-9999-999999999999', 'ivan-book', 'c1', 'p1', 0.5),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'judy-book', 'c1', 'p1', 0.5);

insert into public.highlights (user_id, id, book_hash, chapter_id, paragraph_id, start_offset, end_offset)
values
  ('33333333-3333-3333-3333-333333333333', 'carol-h', 'carol-book', 'c1', 'p1', 0, 4),
  ('44444444-4444-4444-4444-444444444444', 'dave-h', 'dave-book', 'c1', 'p1', 0, 4),
  ('55555555-5555-5555-5555-555555555555', 'erin-h', 'erin-book', 'c1', 'p1', 0, 4),
  ('66666666-6666-6666-6666-666666666666', 'frank-h', 'frank-book', 'c1', 'p1', 0, 4),
  ('77777777-7777-7777-7777-777777777777', 'grace-h', 'grace-book', 'c1', 'p1', 0, 4),
  ('88888888-8888-8888-8888-888888888888', 'heidi-h', 'heidi-book', 'c1', 'p1', 0, 4),
  ('99999999-9999-9999-9999-999999999999', 'ivan-h', 'ivan-book', 'c1', 'p1', 0, 4),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'judy-h', 'judy-book', 'c1', 'p1', 0, 4);

insert into public.user_settings (user_id, reader_json, tts_json)
values
  ('33333333-3333-3333-3333-333333333333', '{"theme":"paper"}', '{}'),
  ('44444444-4444-4444-4444-444444444444', '{"theme":"paper"}', '{}'),
  ('55555555-5555-5555-5555-555555555555', '{"theme":"paper"}', '{}'),
  ('66666666-6666-6666-6666-666666666666', '{"theme":"paper"}', '{}'),
  ('77777777-7777-7777-7777-777777777777', '{"theme":"paper"}', '{}'),
  ('88888888-8888-8888-8888-888888888888', '{"theme":"paper"}', '{}'),
  ('99999999-9999-9999-9999-999999999999', '{"theme":"paper"}', '{}'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '{"theme":"paper"}', '{}');

insert into storage.objects (bucket_id, name, owner)
values
  ('book-covers', '33333333-3333-3333-3333-333333333333/carol-book.jpg', '33333333-3333-3333-3333-333333333333'),
  ('book-covers', '44444444-4444-4444-4444-444444444444/dave-book.jpg', '44444444-4444-4444-4444-444444444444');

-- Flip the deployment to hosted mode. On Goosh Cloud this operator step is
-- documented in docs/hosted-cloud.md.
update public.billing_settings set hosted_mode = true where id = true;

set local role authenticated;
select set_config('storage.allow_delete_query', 'true', true);

do $$
declare
  v_count int;
  v_rows int;
  v_entitlement jsonb;
  v_uid uuid;
begin
  -- Paid active Sync: full own-row access + Ask tier off.
  perform set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
  perform set_config('request.jwt.claims', '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}', true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'hosted')::boolean is not true
     or (v_entitlement->>'sync_enabled')::boolean is not true
     or (v_entitlement->>'ask_enabled')::boolean is not false
     or (v_entitlement->>'tier') <> 'sync'
     or (v_entitlement->>'status') <> 'active' then
    raise exception 'Entitlement failed: active sync user summary wrong: %', v_entitlement;
  end if;
  if not public.has_sync_access() or public.has_ask_access() then
    raise exception 'Entitlement failed: active sync helper flags wrong';
  end if;
  select count(*) into v_count from public.books where user_id = '33333333-3333-3333-3333-333333333333';
  if v_count <> 1 then
    raise exception 'Entitlement failed: paid user cannot read own books (saw %)', v_count;
  end if;
  select count(*) into v_count from public.reading_progress where user_id = '33333333-3333-3333-3333-333333333333';
  if v_count <> 1 then
    raise exception 'Entitlement failed: paid user cannot read own progress';
  end if;
  select count(*) into v_count from public.highlights where user_id = '33333333-3333-3333-3333-333333333333';
  if v_count <> 1 then
    raise exception 'Entitlement failed: paid user cannot read own highlight';
  end if;
  select count(*) into v_count from public.user_settings where user_id = '33333333-3333-3333-3333-333333333333';
  if v_count <> 1 then
    raise exception 'Entitlement failed: paid user cannot read own settings';
  end if;
  select count(*) into v_count from storage.objects
  where bucket_id = 'book-covers'
    and name = '33333333-3333-3333-3333-333333333333/carol-book.jpg';
  if v_count <> 1 then
    raise exception 'Entitlement failed: paid user cannot read own cover';
  end if;

  -- Paid user can write their own rows.
  insert into public.books (user_id, book_hash, title, author)
  values ('33333333-3333-3333-3333-333333333333', 'carol-book-2', 'Second', 'Author');
  update public.books set title = 'Carol Updated'
    where user_id = '33333333-3333-3333-3333-333333333333' and book_hash = 'carol-book';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'Entitlement failed: paid user cannot update own book';
  end if;
  insert into public.reading_progress (user_id, book_hash, chapter_id, paragraph_id)
  values ('33333333-3333-3333-3333-333333333333', 'carol-book-2', 'c', 'p');
  insert into public.highlights (user_id, id, book_hash, chapter_id, paragraph_id, start_offset, end_offset)
  values ('33333333-3333-3333-3333-333333333333', 'carol-h2', 'carol-book-2', 'c', 'p', 0, 1);
  insert into public.user_settings (user_id, reader_json, tts_json)
  values ('33333333-3333-3333-3333-333333333333', '{}', '{}')
  on conflict (user_id) do update set reader_json = '{"theme":"sepia"}';
  insert into storage.objects (bucket_id, name)
  values ('book-covers', '33333333-3333-3333-3333-333333333333/carol-cover-2.jpg');
  delete from storage.objects
    where bucket_id = 'book-covers'
      and name = '33333333-3333-3333-3333-333333333333/carol-cover-2.jpg';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'Entitlement failed: paid user cannot delete own cover';
  end if;

  -- Cross-user isolation still holds for paid users: Carol cannot see Judy.
  select count(*) into v_count from public.books where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  if v_count <> 0 then
    raise exception 'Entitlement failed: Carol can read Judy''s book';
  end if;
  select count(*) into v_count from public.user_entitlements;
  if v_count <> 1 then
    raise exception 'Entitlement failed: Carol should only read her own entitlement row (saw %)', v_count;
  end if;

  -- Ask trialing user gets both Ask and Sync access.
  perform set_config('request.jwt.claim.sub', '99999999-9999-9999-9999-999999999999', true);
  perform set_config('request.jwt.claims', '{"sub":"99999999-9999-9999-9999-999999999999","role":"authenticated"}', true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'tier') <> 'ask'
     or (v_entitlement->>'status') <> 'trialing'
     or (v_entitlement->>'sync_enabled')::boolean is not true
     or (v_entitlement->>'ask_enabled')::boolean is not true then
    raise exception 'Entitlement failed: ask trialing summary wrong: %', v_entitlement;
  end if;
  if not public.has_sync_access() or not public.has_ask_access() then
    raise exception 'Entitlement failed: ask trialing user helpers should allow sync and ask';
  end if;
  select count(*) into v_count from public.books where user_id = '99999999-9999-9999-9999-999999999999';
  if v_count <> 1 then
    raise exception 'Entitlement failed: ask trialing user cannot read own books';
  end if;

  -- past_due within grace keeps sync access.
  perform set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', true);
  perform set_config('request.jwt.claims', '{"sub":"55555555-5555-5555-5555-555555555555","role":"authenticated"}', true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'status') <> 'past_due'
     or (v_entitlement->>'sync_enabled')::boolean is not true then
    raise exception 'Entitlement failed: past_due grace summary wrong: %', v_entitlement;
  end if;
  select count(*) into v_count from public.books where user_id = '55555555-5555-5555-5555-555555555555';
  if v_count <> 1 then
    raise exception 'Entitlement failed: past_due user inside grace lost read access';
  end if;
  update public.books set title = 'Erin Updated'
    where user_id = '55555555-5555-5555-5555-555555555555' and book_hash = 'erin-book';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'Entitlement failed: past_due user inside grace cannot write';
  end if;

  -- past_due with expired grace is denied.
  perform set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', true);
  perform set_config('request.jwt.claims', '{"sub":"66666666-6666-6666-6666-666666666666","role":"authenticated"}', true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'status') <> 'past_due'
     or (v_entitlement->>'sync_enabled')::boolean is not false then
    raise exception 'Entitlement failed: grace-expired summary wrong: %', v_entitlement;
  end if;
  if public.has_sync_access() then
    raise exception 'Entitlement failed: grace-expired user has sync access';
  end if;
  select count(*) into v_count from public.books where user_id = '66666666-6666-6666-6666-666666666666';
  if v_count <> 0 then
    raise exception 'Entitlement failed: grace-expired user can read books';
  end if;
  select count(*) into v_count from public.reading_progress where user_id = '66666666-6666-6666-6666-666666666666';
  if v_count <> 0 then
    raise exception 'Entitlement failed: grace-expired user can read progress';
  end if;
  select count(*) into v_count from public.highlights where user_id = '66666666-6666-6666-6666-666666666666';
  if v_count <> 0 then
    raise exception 'Entitlement failed: grace-expired user can read highlights';
  end if;
  select count(*) into v_count from public.user_settings where user_id = '66666666-6666-6666-6666-666666666666';
  if v_count <> 0 then
    raise exception 'Entitlement failed: grace-expired user can read settings';
  end if;
  update public.books set title = 'Hacked'
    where user_id = '66666666-6666-6666-6666-666666666666' and book_hash = 'frank-book';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'Entitlement failed: grace-expired user updated a book';
  end if;
  delete from public.books where user_id = '66666666-6666-6666-6666-666666666666';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'Entitlement failed: grace-expired user deleted a book';
  end if;
  begin
    insert into public.books (user_id, book_hash, title, author)
    values ('66666666-6666-6666-6666-666666666666', 'frank-book-2', 'Injected', 'Author');
    raise exception 'Entitlement failed: grace-expired user inserted a book';
  exception when insufficient_privilege then
    null;
  end;

  -- Free user with no entitlement row is denied across all sync tables.
  perform set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', true);
  perform set_config('request.jwt.claims', '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated"}', true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'tier') <> 'free'
     or (v_entitlement->>'sync_enabled')::boolean is not false
     or (v_entitlement->>'status') <> 'active' then
    raise exception 'Entitlement failed: free user summary wrong: %', v_entitlement;
  end if;
  if public.has_sync_access() then
    raise exception 'Entitlement failed: free user has sync access';
  end if;
  select count(*) into v_count from public.books where user_id = '44444444-4444-4444-4444-444444444444';
  if v_count <> 0 then
    raise exception 'Entitlement failed: free user can read books';
  end if;
  select count(*) into v_count from public.reading_progress where user_id = '44444444-4444-4444-4444-444444444444';
  if v_count <> 0 then
    raise exception 'Entitlement failed: free user can read progress';
  end if;
  select count(*) into v_count from public.highlights where user_id = '44444444-4444-4444-4444-444444444444';
  if v_count <> 0 then
    raise exception 'Entitlement failed: free user can read highlights';
  end if;
  select count(*) into v_count from public.user_settings where user_id = '44444444-4444-4444-4444-444444444444';
  if v_count <> 0 then
    raise exception 'Entitlement failed: free user can read settings';
  end if;
  select count(*) into v_count from public.user_entitlements;
  if v_count <> 0 then
    raise exception 'Entitlement failed: free user should see no entitlement rows';
  end if;
  select count(*) into v_count from storage.objects
  where bucket_id = 'book-covers'
    and name = '44444444-4444-4444-4444-444444444444/dave-book.jpg';
  if v_count <> 0 then
    raise exception 'Entitlement failed: free user can read own cover in hosted mode';
  end if;
  begin
    insert into public.books (user_id, book_hash, title, author)
    values ('44444444-4444-4444-4444-444444444444', 'dave-book-2', 'Injected', 'Author');
    raise exception 'Entitlement failed: free user inserted a book';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name)
    values ('book-covers', '44444444-4444-4444-4444-444444444444/upload.jpg');
    raise exception 'Entitlement failed: free user uploaded a cover';
  exception when insufficient_privilege then
    null;
  end;
  update public.books set title = 'Hacked'
    where user_id = '44444444-4444-4444-4444-444444444444' and book_hash = 'dave-book';
  get diagnostics v_rows = row_count;
  if v_rows <> 0 then
    raise exception 'Entitlement failed: free user updated a book';
  end if;

  -- Cancelled user is denied immediately (data retained for the purge window).
  perform set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', true);
  perform set_config('request.jwt.claims', '{"sub":"77777777-7777-7777-7777-777777777777","role":"authenticated"}', true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'status') <> 'cancelled'
     or (v_entitlement->>'sync_enabled')::boolean is not false then
    raise exception 'Entitlement failed: cancelled summary wrong: %', v_entitlement;
  end if;
  select count(*) into v_count from public.books where user_id = '77777777-7777-7777-7777-777777777777';
  if v_count <> 0 then
    raise exception 'Entitlement failed: cancelled user can read books';
  end if;
  begin
    insert into public.books (user_id, book_hash, title, author)
    values ('77777777-7777-7777-7777-777777777777', 'grace-book-2', 'Injected', 'Author');
    raise exception 'Entitlement failed: cancelled user inserted a book';
  exception when insufficient_privilege then
    null;
  end;
  select count(*) into v_count from public.user_entitlements;
  if v_count <> 1 then
    raise exception 'Entitlement failed: cancelled user should still read own entitlement row';
  end if;

  -- Expired user is denied.
  perform set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', true);
  perform set_config('request.jwt.claims', '{"sub":"88888888-8888-8888-8888-888888888888","role":"authenticated"}', true);
  v_entitlement := public.get_my_entitlement();
  if (v_entitlement->>'status') <> 'expired'
     or (v_entitlement->>'sync_enabled')::boolean is not false then
    raise exception 'Entitlement failed: expired summary wrong: %', v_entitlement;
  end if;
  select count(*) into v_count from public.books where user_id = '88888888-8888-8888-8888-888888888888';
  if v_count <> 0 then
    raise exception 'Entitlement failed: expired user can read books';
  end if;

  -- Clients cannot forge/update/delete entitlements.
  perform set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
  perform set_config('request.jwt.claims', '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}', true);
  begin
    update public.user_entitlements set tier = 'ask', status = 'active'
      where user_id = '33333333-3333-3333-3333-333333333333';
    get diagnostics v_rows = row_count;
    if v_rows <> 0 then
      raise exception 'Entitlement failed: client updated own entitlement';
    end if;
  exception when insufficient_privilege then
    null;
  end;
  begin
    delete from public.user_entitlements
      where user_id = '33333333-3333-3333-3333-333333333333';
    get diagnostics v_rows = row_count;
    if v_rows <> 0 then
      raise exception 'Entitlement failed: client deleted own entitlement';
    end if;
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into public.user_entitlements (user_id, tier, status)
    values ('44444444-4444-4444-4444-444444444444', 'ask', 'active');
    raise exception 'Entitlement failed: client inserted an entitlement for another user';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform 1 from public.billing_settings;
    raise exception 'Entitlement failed: client read billing_settings in hosted mode';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

reset role;

-- Owner-level verification: denied rows are retained untouched, paid writes
-- applied, and the retention purge can remove stale lapsed data.
do $$
declare
  v_count int;
  v_purged int;
begin
  select count(*) into v_count from public.books
  where user_id = '44444444-4444-4444-4444-444444444444'
    and book_hash = 'dave-book' and title = 'Dave Book';
  if v_count <> 1 then
    raise exception 'Entitlement failed: free user''s retained book was modified or deleted';
  end if;
  select count(*) into v_count from public.books
  where user_id = '66666666-6666-6666-6666-666666666666'
    and book_hash = 'frank-book' and title = 'Frank Book';
  if v_count <> 1 then
    raise exception 'Entitlement failed: grace-expired user''s retained book was modified or deleted';
  end if;
  select count(*) into v_count from public.books
  where user_id = '33333333-3333-3333-3333-333333333333'
    and book_hash = 'carol-book' and title = 'Carol Updated';
  if v_count <> 1 then
    raise exception 'Entitlement failed: paid user update did not persist';
  end if;
  select count(*) into v_count from public.books
  where user_id = '55555555-5555-5555-5555-555555555555'
    and book_hash = 'erin-book' and title = 'Erin Updated';
  if v_count <> 1 then
    raise exception 'Entitlement failed: grace user update did not persist';
  end if;
  select count(*) into v_count from storage.objects
  where bucket_id = 'book-covers'
    and name = '44444444-4444-4444-4444-444444444444/dave-book.jpg';
  if v_count <> 1 then
    raise exception 'Entitlement failed: free user''s retained cover was deleted';
  end if;

  -- Age the grace-expired account past the retention window, then purge.
  update public.user_entitlements
    set grace_until = now() - interval '40 days',
        updated_at = now() - interval '40 days'
    where user_id = '66666666-6666-6666-6666-666666666666';
  v_purged := public.purge_expired_sync_data();
  if v_purged <> 1 then
    raise exception 'Entitlement failed: expected purge of 1 lapsed account, saw %', v_purged;
  end if;
  select count(*) into v_count from public.books
  where user_id = '66666666-6666-6666-6666-666666666666';
  if v_count <> 0 then
    raise exception 'Entitlement failed: purged account still has books';
  end if;
  select count(*) into v_count from public.books
  where user_id = '44444444-4444-4444-4444-444444444444';
  if v_count <> 1 then
    raise exception 'Entitlement failed: purge removed a recently lapsed account too early';
  end if;
  select count(*) into v_count from public.user_entitlements
  where user_id = '66666666-6666-6666-6666-666666666666';
  if v_count <> 1 then
    raise exception 'Entitlement failed: purge should keep entitlement history';
  end if;
end;
$$;

rollback;
