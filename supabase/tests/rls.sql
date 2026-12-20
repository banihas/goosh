-- PageVoice sync RLS verification.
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

rollback;
