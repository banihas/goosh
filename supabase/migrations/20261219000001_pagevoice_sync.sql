-- PageVoice cloud sync schema, row-level security, and private cover bucket.
-- Syncable tables mirror the local SQLite records that are safe to sync:
-- book metadata, reading progress, highlights, and reader/TTS preferences.
-- Device-local paths, extraction artifacts, narration caches, and API keys are
-- intentionally never represented here.

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Syncable tables
-- ---------------------------------------------------------------------------

create table public.books (
  user_id uuid not null references auth.users (id) on delete cascade,
  book_hash text not null check (char_length(book_hash) > 0),
  title text not null,
  author text not null,
  page_count integer not null default 0,
  source_file_name text not null default '',
  added_at timestamptz not null default now(),
  last_opened_at timestamptz,
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, book_hash)
);

create table public.reading_progress (
  user_id uuid not null references auth.users (id) on delete cascade,
  book_hash text not null check (char_length(book_hash) > 0),
  chapter_id text not null,
  paragraph_id text not null,
  char_offset integer not null default 0,
  percent double precision not null default 0 check (percent >= 0 and percent <= 1),
  finished boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, book_hash)
);

create table public.highlights (
  user_id uuid not null references auth.users (id) on delete cascade,
  id text not null check (char_length(id) > 0),
  book_hash text not null check (char_length(book_hash) > 0),
  chapter_id text not null,
  paragraph_id text not null,
  start_offset integer not null,
  end_offset integer not null,
  color text not null default 'yellow',
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table public.user_settings (
  user_id uuid not null primary key references auth.users (id) on delete cascade,
  reader_json text not null default '{}',
  tts_json text not null default '{}',
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Server-controlled updated_at timestamps
-- ---------------------------------------------------------------------------

drop trigger if exists set_books_updated_at on public.books;
create trigger set_books_updated_at
before insert or update on public.books
for each row execute function public.set_updated_at();

drop trigger if exists set_reading_progress_updated_at on public.reading_progress;
create trigger set_reading_progress_updated_at
before insert or update on public.reading_progress
for each row execute function public.set_updated_at();

drop trigger if exists set_highlights_updated_at on public.highlights;
create trigger set_highlights_updated_at
before insert or update on public.highlights
for each row execute function public.set_updated_at();

drop trigger if exists set_user_settings_updated_at on public.user_settings;
create trigger set_user_settings_updated_at
before insert or update on public.user_settings
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Indexes for incremental pulls ordered by (user_id, updated_at)
-- ---------------------------------------------------------------------------

create index books_user_updated_idx
  on public.books (user_id, updated_at);
create index reading_progress_user_updated_idx
  on public.reading_progress (user_id, updated_at);
create index highlights_user_updated_idx
  on public.highlights (user_id, updated_at);
create index user_settings_user_updated_idx
  on public.user_settings (user_id, updated_at);

-- ---------------------------------------------------------------------------
-- Row-level security: each authenticated user only sees and writes own rows
-- ---------------------------------------------------------------------------

alter table public.books enable row level security;
alter table public.reading_progress enable row level security;
alter table public.highlights enable row level security;
alter table public.user_settings enable row level security;

create policy books_select_own on public.books
  for select to authenticated
  using (user_id = auth.uid());
create policy books_insert_own on public.books
  for insert to authenticated
  with check (user_id = auth.uid());
create policy books_update_own on public.books
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy books_delete_own on public.books
  for delete to authenticated
  using (user_id = auth.uid());

create policy reading_progress_select_own on public.reading_progress
  for select to authenticated
  using (user_id = auth.uid());
create policy reading_progress_insert_own on public.reading_progress
  for insert to authenticated
  with check (user_id = auth.uid());
create policy reading_progress_update_own on public.reading_progress
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy reading_progress_delete_own on public.reading_progress
  for delete to authenticated
  using (user_id = auth.uid());

create policy highlights_select_own on public.highlights
  for select to authenticated
  using (user_id = auth.uid());
create policy highlights_insert_own on public.highlights
  for insert to authenticated
  with check (user_id = auth.uid());
create policy highlights_update_own on public.highlights
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy highlights_delete_own on public.highlights
  for delete to authenticated
  using (user_id = auth.uid());

create policy user_settings_select_own on public.user_settings
  for select to authenticated
  using (user_id = auth.uid());
create policy user_settings_insert_own on public.user_settings
  for insert to authenticated
  with check (user_id = auth.uid());
create policy user_settings_update_own on public.user_settings
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy user_settings_delete_own on public.user_settings
  for delete to authenticated
  using (user_id = auth.uid());

revoke all on table public.books from anon;
revoke all on table public.reading_progress from anon;
revoke all on table public.highlights from anon;
revoke all on table public.user_settings from anon;

grant select, insert, update, delete on table public.books to authenticated;
grant select, insert, update, delete on table public.reading_progress to authenticated;
grant select, insert, update, delete on table public.highlights to authenticated;
grant select, insert, update, delete on table public.user_settings to authenticated;

-- ---------------------------------------------------------------------------
-- Private Storage bucket for book cover thumbnails
-- Objects live at <user_id>/<book_hash>.jpg; each user is confined to their
-- own top-level folder.
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('book-covers', 'book-covers', false)
on conflict (id) do update set public = false;

-- storage.objects already has row-level security enabled by the Supabase
-- platform (and is owned by the storage admin role, so migrations do not
-- toggle it); these policies add per-user folder isolation for book-covers.

drop policy if exists book_covers_select_own on storage.objects;
create policy book_covers_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists book_covers_insert_own on storage.objects;
create policy book_covers_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists book_covers_update_own on storage.objects;
create policy book_covers_update_own on storage.objects
  for update to authenticated
  using (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists book_covers_delete_own on storage.objects;
create policy book_covers_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'book-covers'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
