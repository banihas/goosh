-- Persist each synced book's document format so other devices create the right
-- metadata-only placeholder and hydrate it with the matching extractor.
-- Legacy rows are backfilled from their source file extension (default pdf).
alter table public.books
  add column if not exists format text not null default 'pdf';

update public.books
set format = case lower(substring(source_file_name from '\.([^.]+)$'))
  when 'md' then 'markdown'
  when 'markdown' then 'markdown'
  when 'mdx' then 'markdown'
  when 'txt' then 'text'
  when 'text' then 'text'
  when 'log' then 'text'
  when 'html' then 'html'
  when 'htm' then 'html'
  when 'xhtml' then 'html'
  when 'epub' then 'epub'
  when 'docx' then 'docx'
  when 'png' then 'image'
  when 'jpg' then 'image'
  when 'jpeg' then 'image'
  when 'webp' then 'image'
  when 'gif' then 'image'
  when 'pdf' then 'pdf'
  else format
end
where source_file_name ~* '\.[a-z0-9]+$';

alter table public.books
  drop constraint if exists books_format_check;

alter table public.books
  add constraint books_format_check
  check (format in ('pdf', 'epub', 'markdown', 'html', 'docx', 'text', 'image'));
