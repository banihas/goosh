-- Goosh shared note co-editing (Phase 8b): Yjs CRDT state for shared notes,
-- an append-only update log with server-side compaction, block-anchored
-- comment threads, per-note advisory-lock RPCs, RLS membership/role/host
-- gating, and Supabase Realtime private-topic authorization.
--
-- Security model:
--   * Shared note content lives only in shared workspaces. Rows are scoped by
--     workspace_id and every RPC re-validates membership, role and
--     workspace_host_active() from `auth.uid()` / the (server-side) actor id.
--     An authenticated caller can never pass another user's actor id.
--   * Direct client reads are limited by RLS to live rows of workspaces the
--     caller belongs to while the host is active; direct inserts/updates/
--     deletes are not granted. All mutations go through the atomic
--     security-definer RPCs below.
--   * CRDT updates, titles, Markdown, comment bodies and anchors are bounded
--     and validated server-side. Update hashes are SHA-256 computed by the
--     server and used with (note_id, client_id, update_hash) for idempotent
--     retries.
--   * Appends and compaction take a per-note transaction-scoped advisory lock
--     so sequence numbers never collide and compaction conflicts instead of
--     losing concurrent appends.
--   * Realtime channels use exact private topics
--     `workspace:<workspace uuid>:note:<note uuid>`. Policies on
--     realtime.messages authorize select/insert only for broadcast/presence
--     when the caller is a member of the note's workspace, the host is
--     active, and the note is live.

-- ---------------------------------------------------------------------------
-- Shared notes, CRDT update log, and block-anchored comments
-- ---------------------------------------------------------------------------

create table public.shared_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  markdown text not null default ''
    check (octet_length(markdown) <= 2097152),
  snapshot bytea
    check (snapshot is null or octet_length(snapshot) <= 2097152),
  snapshot_seq bigint not null default 0 check (snapshot_seq >= 0),
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index shared_notes_workspace_updated_idx
  on public.shared_notes (workspace_id, updated_at desc)
  where deleted_at is null;
create index shared_notes_workspace_idx
  on public.shared_notes (workspace_id);
create index shared_notes_created_by_idx
  on public.shared_notes (created_by)
  where created_by is not null;
create index shared_notes_updated_by_idx
  on public.shared_notes (updated_by)
  where updated_by is not null;

drop trigger if exists set_shared_notes_updated_at on public.shared_notes;
create trigger set_shared_notes_updated_at
before update on public.shared_notes
for each row execute function public.set_updated_at();

create table public.shared_note_updates (
  id bigserial primary key,
  note_id uuid not null references public.shared_notes (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  seq bigint not null check (seq >= 1),
  update_data bytea not null
    check (octet_length(update_data) between 1 and 262144),
  client_id text not null check (char_length(client_id) between 1 and 80),
  update_hash text not null check (update_hash ~ '^[0-9a-f]{64}$'),
  author_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (note_id, seq),
  unique (note_id, client_id, update_hash)
);

create index shared_note_updates_note_seq_idx
  on public.shared_note_updates (note_id, seq);
create index shared_note_updates_workspace_idx
  on public.shared_note_updates (workspace_id);
create index shared_note_updates_author_idx
  on public.shared_note_updates (author_id)
  where author_id is not null;

create table public.shared_note_comments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  note_id uuid not null references public.shared_notes (id) on delete cascade,
  parent_id uuid references public.shared_note_comments (id) on delete cascade,
  block_id text
    check (block_id is null or char_length(block_id) between 1 and 120),
  quote text
    check (quote is null or char_length(quote) <= 1000),
  body text not null check (char_length(body) <= 4000),
  author_id uuid references auth.users (id) on delete set null,
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (parent_id is null or parent_id <> id)
);

create index shared_note_comments_note_created_idx
  on public.shared_note_comments (note_id, created_at);
create index shared_note_comments_workspace_idx
  on public.shared_note_comments (workspace_id);
create index shared_note_comments_parent_idx
  on public.shared_note_comments (parent_id)
  where parent_id is not null;
create index shared_note_comments_author_idx
  on public.shared_note_comments (author_id)
  where author_id is not null;

drop trigger if exists set_shared_note_comments_updated_at
  on public.shared_note_comments;
create trigger set_shared_note_comments_updated_at
before update on public.shared_note_comments
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Sanitization / normalization helpers (internal, immutable)
-- ---------------------------------------------------------------------------

create or replace function public.shared_note_normalize_title(p_title text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(
    regexp_replace(
      regexp_replace(coalesce(p_title, ''), '[[:cntrl:]]', ' ', 'g'),
      '[[:space:]]+',
      ' ',
      'g'
    )
  );
$$;

-- Plain text for comment bodies: normalize newlines, strip control characters
-- except newline/tab, and collapse runs of blank lines.
create or replace function public.shared_note_normalize_body(p_body text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(
    regexp_replace(
      regexp_replace(
        replace(replace(coalesce(p_body, ''), E'\r\n', E'\n'), E'\r', E'\n'),
        E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]',
        '',
        'g'
      ),
      E'\n{3,}',
      E'\n\n',
      'g'
    )
  );
$$;

create or replace function public.shared_note_normalize_quote(p_quote text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(
    regexp_replace(
      replace(replace(coalesce(p_quote, ''), E'\r\n', E'\n'), E'\r', E'\n'),
      E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]',
      '',
      'g'
    )
  );
$$;

create or replace function public.shared_note_normalize_block_id(p_block_id text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(regexp_replace(coalesce(p_block_id, ''), '[[:cntrl:]]', '', 'g'));
$$;

create or replace function public.shared_note_normalize_client_id(p_client_id text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(regexp_replace(coalesce(p_client_id, ''), '[[:cntrl:]]', '', 'g'));
$$;

revoke all on function public.shared_note_normalize_title(text)
  from public, anon, authenticated;
revoke all on function public.shared_note_normalize_body(text)
  from public, anon, authenticated;
revoke all on function public.shared_note_normalize_quote(text)
  from public, anon, authenticated;
revoke all on function public.shared_note_normalize_block_id(text)
  from public, anon, authenticated;
revoke all on function public.shared_note_normalize_client_id(text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Actor guard + comment parent visibility helper
-- ---------------------------------------------------------------------------

-- Authenticated callers may only act as themselves; service-role/server
-- callers (auth.uid() is null) may pass any actor id.
create or replace function public.shared_note_actor_allowed(p_actor_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_actor_id is not null
    and (auth.uid() is null or auth.uid() = p_actor_id);
$$;

revoke all on function public.shared_note_actor_allowed(uuid)
  from public, anon, authenticated;

-- True only when p_parent_id is a live root comment in a note the caller can
-- read (used by the comments RLS policy to keep replies hidden when their
-- root is tombstoned/deleted). Never leaks existence across workspaces.
create or replace function public.shared_note_comment_parent_live(p_parent_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_parent_id is null or auth.uid() is null then false
    else exists (
      select 1
      from public.shared_note_comments p
      join public.shared_notes n on n.id = p.note_id
      where p.id = p_parent_id
        and p.parent_id is null
        and p.deleted_at is null
        and n.deleted_at is null
        and public.is_workspace_member(n.workspace_id, auth.uid())
        and public.workspace_host_active(n.workspace_id)
    )
  end;
$$;

revoke all on function public.shared_note_comment_parent_live(uuid)
  from public, anon;
grant execute on function public.shared_note_comment_parent_live(uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Atomic RPCs (client-callable via Supabase RPC; actor is self-checked)
-- ---------------------------------------------------------------------------

-- Create a shared note in a shared workspace (owner/editor + active host),
-- storing the initial Yjs update as sequence 1. Returns safe note metadata.
create or replace function public.create_shared_note(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_title text,
  p_initial_update bytea,
  p_initial_markdown text,
  p_client_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_note public.shared_notes%rowtype;
  v_title text;
  v_markdown text;
  v_client_id text;
  v_update_hash text;
  v_count integer;
  v_role text;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_workspace_id is null then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;

  select * into v_ws
    from public.workspaces w
   where w.id = p_workspace_id
   for update;
  if not found then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;
  if v_ws.kind <> 'shared' then
    raise exception 'personal_workspace' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(p_workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.is_workspace_editor(p_workspace_id, p_actor_id) then
    raise exception 'editor_required' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(p_workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;
  v_role := public.workspace_role(p_workspace_id, p_actor_id);

  v_title := public.shared_note_normalize_title(p_title);
  if char_length(v_title) < 1 or char_length(v_title) > 200 then
    raise exception 'invalid_title' using errcode = 'P0001';
  end if;

  if p_initial_update is null
     or octet_length(p_initial_update) < 1
     or octet_length(p_initial_update) > 262144 then
    raise exception 'invalid_update' using errcode = 'P0001';
  end if;

  v_markdown := coalesce(p_initial_markdown, '');
  if octet_length(v_markdown) > 2097152 then
    raise exception 'invalid_markdown' using errcode = 'P0001';
  end if;

  v_client_id := public.shared_note_normalize_client_id(p_client_id);
  if v_client_id = '' then
    v_client_id := 'create';
  end if;
  if char_length(v_client_id) > 80 then
    raise exception 'invalid_client_id' using errcode = 'P0001';
  end if;

  select count(*) into v_count
    from public.shared_notes n
   where n.workspace_id = p_workspace_id
     and n.deleted_at is null;
  if v_count >= 200 then
    raise exception 'note_cap_reached' using errcode = 'P0001';
  end if;

  if not public.collab_check_rate(
    p_actor_id, 'shared_note_create', 60, 3600, now()
  ) then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  v_update_hash := encode(extensions.digest(p_initial_update, 'sha256'), 'hex');

  insert into public.shared_notes
    (workspace_id, title, markdown, snapshot, snapshot_seq,
     created_by, updated_by)
  values
    (p_workspace_id, v_title, v_markdown, null, 0, p_actor_id, p_actor_id)
  returning * into v_note;

  insert into public.shared_note_updates
    (note_id, workspace_id, seq, update_data, client_id, update_hash, author_id)
  values
    (v_note.id, p_workspace_id, 1, p_initial_update, v_client_id,
     v_update_hash, p_actor_id);

  return jsonb_build_object(
    'id', v_note.id,
    'workspace_id', v_note.workspace_id,
    'title', v_note.title,
    'markdown', v_note.markdown,
    'snapshot_seq', v_note.snapshot_seq,
    'latest_seq', 1,
    'seq', 1,
    'created_by', v_note.created_by,
    'updated_by', v_note.updated_by,
    'created_at', v_note.created_at,
    'updated_at', v_note.updated_at,
    'role', v_role,
    'can_edit', v_role in ('owner', 'editor'),
    'can_comment', v_role in ('owner', 'editor', 'commenter')
  );
end;
$$;

revoke all on function public.create_shared_note(
  uuid, uuid, text, bytea, text, text
) from public, anon;
grant execute on function public.create_shared_note(
  uuid, uuid, text, bytea, text, text
) to authenticated, service_role;

-- Append one Yjs update to a live note. Idempotent on (client_id, hash);
-- serializes sequence assignment and rejects once the uncompacted log reaches
-- 500 rows (clients compact first).
create or replace function public.append_shared_note_update(
  p_note_id uuid,
  p_actor_id uuid,
  p_client_id text,
  p_update bytea
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note public.shared_notes%rowtype;
  v_existing public.shared_note_updates%rowtype;
  v_client_id text;
  v_hash text;
  v_latest bigint;
  v_pending integer;
  v_seq bigint;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_note_id is null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;

  v_client_id := public.shared_note_normalize_client_id(p_client_id);
  if char_length(v_client_id) < 1 or char_length(v_client_id) > 80 then
    raise exception 'invalid_client_id' using errcode = 'P0001';
  end if;

  if p_update is null
     or octet_length(p_update) < 1
     or octet_length(p_update) > 262144 then
    raise exception 'invalid_update' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_note_id::text, 0));

  select * into v_note
    from public.shared_notes n
   where n.id = p_note_id
   for update;
  if not found or v_note.deleted_at is not null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(v_note.workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.is_workspace_editor(v_note.workspace_id, p_actor_id) then
    raise exception 'editor_required' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(v_note.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  v_hash := encode(extensions.digest(p_update, 'sha256'), 'hex');

  select * into v_existing
    from public.shared_note_updates u
   where u.note_id = p_note_id
     and u.client_id = v_client_id
     and u.update_hash = v_hash;
  if found then
    select greatest(v_note.snapshot_seq, coalesce(max(u.seq), 0))
      into v_latest
      from public.shared_note_updates u
     where u.note_id = p_note_id;
    return jsonb_build_object(
      'seq', v_existing.seq,
      'duplicate', true,
      'latest_seq', v_latest
    );
  end if;

  select count(*) into v_pending
    from public.shared_note_updates u
   where u.note_id = p_note_id;
  if v_pending >= 500 then
    raise exception 'compaction_required' using errcode = 'P0001';
  end if;

  select greatest(v_note.snapshot_seq, coalesce(max(u.seq), 0))
    into v_latest
    from public.shared_note_updates u
   where u.note_id = p_note_id;
  v_seq := v_latest + 1;

  insert into public.shared_note_updates
    (note_id, workspace_id, seq, update_data, client_id, update_hash, author_id)
  values
    (p_note_id, v_note.workspace_id, v_seq, p_update, v_client_id,
     v_hash, p_actor_id);

  update public.shared_notes
     set updated_by = p_actor_id
   where id = p_note_id;

  return jsonb_build_object(
    'seq', v_seq,
    'duplicate', false,
    'latest_seq', v_seq
  );
end;
$$;

revoke all on function public.append_shared_note_update(uuid, uuid, text, bytea)
  from public, anon;
grant execute on function public.append_shared_note_update(uuid, uuid, text, bytea)
  to authenticated, service_role;

-- Read note metadata + snapshot + missed updates after p_after_seq. The
-- snapshot is returned only when the caller is behind it (or has none yet);
-- updates are always restricted to seq > max(p_after_seq, snapshot_seq).
create or replace function public.get_shared_note_state(
  p_note_id uuid,
  p_actor_id uuid,
  p_after_seq bigint default 0,
  p_limit integer default 300
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_note public.shared_notes%rowtype;
  v_role text;
  v_after bigint;
  v_limit integer;
  v_latest bigint;
  v_count integer;
  v_updates jsonb;
  v_snapshot text;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_note_id is null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;

  v_after := greatest(coalesce(p_after_seq, 0), 0);
  v_limit := least(greatest(coalesce(p_limit, 300), 1), 500);

  select * into v_note
    from public.shared_notes n
   where n.id = p_note_id;
  if not found or v_note.deleted_at is not null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;

  v_role := public.workspace_role(v_note.workspace_id, p_actor_id);
  if v_role is null then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(v_note.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  select greatest(v_note.snapshot_seq, coalesce(max(u.seq), 0))
    into v_latest
    from public.shared_note_updates u
   where u.note_id = p_note_id;

  select count(*) into v_count
    from (
      select 1
      from public.shared_note_updates u
      where u.note_id = p_note_id
        and u.seq > greatest(v_after, v_note.snapshot_seq)
      order by u.seq asc
      limit v_limit + 1
    ) x;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'seq', t.seq,
        'data', encode(t.update_data, 'base64'),
        'client_id', t.client_id,
        'author_id', t.author_id,
        'created_at', t.created_at
      )
      order by t.seq asc
    ),
    '[]'::jsonb
  )
    into v_updates
    from (
      select u.*
      from public.shared_note_updates u
      where u.note_id = p_note_id
        and u.seq > greatest(v_after, v_note.snapshot_seq)
      order by u.seq asc
      limit v_limit
    ) t;

  v_snapshot := case
    when v_note.snapshot is not null and v_after < v_note.snapshot_seq
      then encode(v_note.snapshot, 'base64')
    else null
  end;

  return jsonb_build_object(
    'id', v_note.id,
    'workspace_id', v_note.workspace_id,
    'title', v_note.title,
    'markdown', v_note.markdown,
    'snapshot', v_snapshot,
    'snapshot_seq', v_note.snapshot_seq,
    'latest_seq', v_latest,
    'updates', v_updates,
    'has_more', v_count > v_limit,
    'created_by', v_note.created_by,
    'updated_by', v_note.updated_by,
    'created_at', v_note.created_at,
    'updated_at', v_note.updated_at,
    'role', v_role,
    'can_edit', v_role in ('owner', 'editor'),
    'can_comment', v_role in ('owner', 'editor', 'commenter')
  );
end;
$$;

revoke all on function public.get_shared_note_state(uuid, uuid, bigint, integer)
  from public, anon;
grant execute on function public.get_shared_note_state(uuid, uuid, bigint, integer)
  to authenticated, service_role;

-- List visible shared note metadata for a workspace (never snapshot/update
-- bytes and never emails).
create or replace function public.list_shared_notes(
  p_workspace_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_role text;
  v_notes jsonb;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_workspace_id is null then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;

  select * into v_ws
    from public.workspaces w
   where w.id = p_workspace_id;
  if not found then
    raise exception 'workspace_not_found' using errcode = 'P0001';
  end if;
  if v_ws.kind <> 'shared' then
    raise exception 'personal_workspace' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(p_workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(p_workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  v_role := public.workspace_role(p_workspace_id, p_actor_id);

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'workspace_id', t.workspace_id,
        'title', t.title,
        'created_by', t.created_by,
        'created_by_name', t.created_by_name,
        'updated_by', t.updated_by,
        'updated_by_name', t.updated_by_name,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'role', v_role,
        'can_edit', v_role in ('owner', 'editor'),
        'can_comment', v_role in ('owner', 'editor', 'commenter')
      )
      order by t.updated_at desc, t.id asc
    ),
    '[]'::jsonb
  )
    into v_notes
    from (
      select n.id, n.workspace_id, n.title, n.created_by, n.updated_by,
             n.created_at, n.updated_at,
             case when cp.display_name is null then null
                  else cp.display_name end as created_by_name,
             case when up.display_name is null then null
                  else up.display_name end as updated_by_name
      from public.shared_notes n
      left join public.profiles cp on cp.user_id = n.created_by
      left join public.profiles up on up.user_id = n.updated_by
      where n.workspace_id = p_workspace_id
        and n.deleted_at is null
    ) t;

  return jsonb_build_object(
    'workspace_id', p_workspace_id,
    'role', v_role,
    'can_edit', v_role in ('owner', 'editor'),
    'can_comment', v_role in ('owner', 'editor', 'commenter'),
    'notes', v_notes
  );
end;
$$;

revoke all on function public.list_shared_notes(uuid, uuid)
  from public, anon;
grant execute on function public.list_shared_notes(uuid, uuid)
  to authenticated, service_role;

-- Replace the durable snapshot at the exact latest sequence, materialize
-- Markdown, and prune updates through that sequence. Any concurrent append
-- that advanced latest_seq makes this a no-op conflict the client retries.
create or replace function public.compact_shared_note(
  p_note_id uuid,
  p_actor_id uuid,
  p_title text,
  p_markdown text,
  p_state bytea,
  p_through_seq bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note public.shared_notes%rowtype;
  v_latest bigint;
  v_title text;
  v_markdown text;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_note_id is null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;
  if p_through_seq is null or p_through_seq < 0 then
    raise exception 'invalid_through_seq' using errcode = 'P0001';
  end if;
  if p_state is null
     or octet_length(p_state) < 1
     or octet_length(p_state) > 2097152 then
    raise exception 'invalid_state' using errcode = 'P0001';
  end if;

  v_markdown := coalesce(p_markdown, '');
  if octet_length(v_markdown) > 2097152 then
    raise exception 'invalid_markdown' using errcode = 'P0001';
  end if;

  v_title := public.shared_note_normalize_title(p_title);
  if char_length(v_title) > 200 then
    raise exception 'invalid_title' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_note_id::text, 0));

  select * into v_note
    from public.shared_notes n
   where n.id = p_note_id
   for update;
  if not found or v_note.deleted_at is not null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(v_note.workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.is_workspace_editor(v_note.workspace_id, p_actor_id) then
    raise exception 'editor_required' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(v_note.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  select greatest(v_note.snapshot_seq, coalesce(max(u.seq), 0))
    into v_latest
    from public.shared_note_updates u
   where u.note_id = p_note_id;

  if p_through_seq <> v_latest then
    return jsonb_build_object(
      'ok', false,
      'error', 'conflict',
      'conflict', true,
      'latest_seq', v_latest,
      'snapshot_seq', v_note.snapshot_seq
    );
  end if;

  if v_title = '' then
    v_title := v_note.title;
  end if;

  update public.shared_notes
     set title = v_title,
         markdown = v_markdown,
         snapshot = p_state,
         snapshot_seq = p_through_seq,
         updated_by = p_actor_id
   where id = p_note_id
   returning * into v_note;

  delete from public.shared_note_updates u
   where u.note_id = p_note_id
     and u.seq <= p_through_seq;

  return jsonb_build_object(
    'ok', true,
    'conflict', false,
    'snapshot_seq', v_note.snapshot_seq,
    'latest_seq', v_latest,
    'markdown', v_note.markdown,
    'title', v_note.title,
    'updated_at', v_note.updated_at,
    'updated_by', v_note.updated_by
  );
end;
$$;

revoke all on function public.compact_shared_note(
  uuid, uuid, text, text, bytea, bigint
) from public, anon;
grant execute on function public.compact_shared_note(
  uuid, uuid, text, text, bytea, bigint
) to authenticated, service_role;

-- Rename a live shared note (owner/editor + active host).
create or replace function public.update_shared_note_title(
  p_note_id uuid,
  p_actor_id uuid,
  p_title text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note public.shared_notes%rowtype;
  v_title text;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_note_id is null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;

  v_title := public.shared_note_normalize_title(p_title);
  if char_length(v_title) < 1 or char_length(v_title) > 200 then
    raise exception 'invalid_title' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_note_id::text, 0));

  select * into v_note
    from public.shared_notes n
   where n.id = p_note_id
   for update;
  if not found or v_note.deleted_at is not null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(v_note.workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.is_workspace_editor(v_note.workspace_id, p_actor_id) then
    raise exception 'editor_required' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(v_note.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  update public.shared_notes
     set title = v_title,
         updated_by = p_actor_id
   where id = p_note_id
   returning * into v_note;

  return jsonb_build_object(
    'id', v_note.id,
    'workspace_id', v_note.workspace_id,
    'title', v_note.title,
    'updated_at', v_note.updated_at,
    'updated_by', v_note.updated_by
  );
end;
$$;

revoke all on function public.update_shared_note_title(uuid, uuid, text)
  from public, anon;
grant execute on function public.update_shared_note_title(uuid, uuid, text)
  to authenticated, service_role;

-- Soft-delete a shared note (owner/editor + active host). Idempotent for an
-- already-deleted note; hidden from lists/reads immediately.
create or replace function public.delete_shared_note(
  p_note_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note public.shared_notes%rowtype;
  v_already boolean;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_note_id is null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_note_id::text, 0));

  select * into v_note
    from public.shared_notes n
   where n.id = p_note_id
   for update;
  if not found then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(v_note.workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.is_workspace_editor(v_note.workspace_id, p_actor_id) then
    raise exception 'editor_required' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(v_note.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  v_already := v_note.deleted_at is not null;
  if not v_already then
    update public.shared_notes
       set deleted_at = now(),
           updated_by = p_actor_id
     where id = p_note_id;
  end if;

  return jsonb_build_object(
    'note_id', p_note_id,
    'workspace_id', v_note.workspace_id,
    'deleted', true,
    'already_deleted', v_already
  );
end;
$$;

revoke all on function public.delete_shared_note(uuid, uuid)
  from public, anon;
grant execute on function public.delete_shared_note(uuid, uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Comment RPCs
-- ---------------------------------------------------------------------------

-- Create a root comment (anchored to a block id + quote) or a one-level
-- reply. Replies inherit the root's anchor/quote. Commenter+ only, active
-- host, live note, rate-limited per user/note.
create or replace function public.create_shared_note_comment(
  p_note_id uuid,
  p_actor_id uuid,
  p_body text,
  p_block_id text default null,
  p_quote text default null,
  p_parent_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note public.shared_notes%rowtype;
  v_parent public.shared_note_comments%rowtype;
  v_comment public.shared_note_comments%rowtype;
  v_body text;
  v_block_id text;
  v_quote text;
  v_author_name text;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_note_id is null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_note_id::text, 0));

  select * into v_note
    from public.shared_notes n
   where n.id = p_note_id
   for update;
  if not found or v_note.deleted_at is not null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(v_note.workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.is_workspace_commenter(v_note.workspace_id, p_actor_id) then
    raise exception 'commenter_required' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(v_note.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  v_body := public.shared_note_normalize_body(p_body);
  if char_length(v_body) < 1 or char_length(v_body) > 4000 then
    raise exception 'invalid_body' using errcode = 'P0001';
  end if;

  v_block_id := nullif(public.shared_note_normalize_block_id(p_block_id), '');
  if v_block_id is not null then
    if char_length(v_block_id) > 120
       or v_block_id !~ '^[A-Za-z0-9][A-Za-z0-9_-]*$' then
      raise exception 'invalid_anchor' using errcode = 'P0001';
    end if;
  end if;

  v_quote := nullif(public.shared_note_normalize_quote(p_quote), '');
  if v_quote is not null and char_length(v_quote) > 1000 then
    raise exception 'invalid_quote' using errcode = 'P0001';
  end if;

  if p_parent_id is not null then
    select * into v_parent
      from public.shared_note_comments c
     where c.id = p_parent_id
       and c.note_id = p_note_id
       and c.workspace_id = v_note.workspace_id
       and c.deleted_at is null;
    if not found or v_parent.parent_id is not null then
      raise exception 'invalid_parent' using errcode = 'P0001';
    end if;
    v_block_id := v_parent.block_id;
    v_quote := v_parent.quote;
  end if;

  if not public.collab_check_rate(
    p_actor_id, 'shared_comment:' || p_note_id::text, 10, 60, now()
  ) then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  insert into public.shared_note_comments
    (workspace_id, note_id, parent_id, block_id, quote, body, author_id)
  values
    (v_note.workspace_id, p_note_id, p_parent_id, v_block_id, v_quote,
     v_body, p_actor_id)
  returning * into v_comment;

  select p.display_name into v_author_name
    from public.profiles p
   where p.user_id = p_actor_id;

  return jsonb_build_object(
    'id', v_comment.id,
    'note_id', v_comment.note_id,
    'parent_id', v_comment.parent_id,
    'block_id', v_comment.block_id,
    'quote', v_comment.quote,
    'body', v_comment.body,
    'author_id', v_comment.author_id,
    'author_name', coalesce(v_author_name, 'Member'),
    'is_you', true,
    'resolved', false,
    'resolved_at', null,
    'resolved_by', null,
    'created_at', v_comment.created_at,
    'updated_at', v_comment.updated_at
  );
end;
$$;

revoke all on function public.create_shared_note_comment(
  uuid, uuid, text, text, text, uuid
) from public, anon;
grant execute on function public.create_shared_note_comment(
  uuid, uuid, text, text, text, uuid
) to authenticated, service_role;

-- Resolve or reopen a root thread (any commenter+).
create or replace function public.resolve_shared_note_comment(
  p_comment_id uuid,
  p_actor_id uuid,
  p_resolved boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_comment public.shared_note_comments%rowtype;
  v_note public.shared_notes%rowtype;
  v_now timestamptz := now();
  v_changed boolean;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_comment_id is null then
    raise exception 'comment_not_found' using errcode = 'P0001';
  end if;
  if p_resolved is null then
    raise exception 'invalid_resolved' using errcode = 'P0001';
  end if;

  select * into v_comment
    from public.shared_note_comments c
   where c.id = p_comment_id;
  if not found or v_comment.deleted_at is not null then
    raise exception 'comment_not_found' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_comment.note_id::text, 0));

  select * into v_comment
    from public.shared_note_comments c
   where c.id = p_comment_id
   for update;
  if not found or v_comment.deleted_at is not null then
    raise exception 'comment_not_found' using errcode = 'P0001';
  end if;

  select * into v_note
    from public.shared_notes n
   where n.id = v_comment.note_id;
  if not found or v_note.deleted_at is not null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(v_note.workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.is_workspace_commenter(v_note.workspace_id, p_actor_id) then
    raise exception 'commenter_required' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(v_note.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;
  if v_comment.parent_id is not null then
    raise exception 'invalid_comment' using errcode = 'P0001';
  end if;

  v_changed := (v_comment.resolved_at is not null) <> p_resolved;
  if v_changed then
    update public.shared_note_comments
       set resolved_at = case when p_resolved then v_now else null end,
           resolved_by = case when p_resolved then p_actor_id else null end
     where id = p_comment_id
     returning * into v_comment;
  end if;

  return jsonb_build_object(
    'id', v_comment.id,
    'note_id', v_comment.note_id,
    'resolved', v_comment.resolved_at is not null,
    'resolved_at', v_comment.resolved_at,
    'resolved_by', v_comment.resolved_by
  );
end;
$$;

revoke all on function public.resolve_shared_note_comment(uuid, uuid, boolean)
  from public, anon;
grant execute on function public.resolve_shared_note_comment(uuid, uuid, boolean)
  to authenticated, service_role;

-- Tombstone a comment (body cleared, deleted_at set). Authors may delete
-- their own comments; owners/editors may delete any. Deleting a root also
-- tombstones its replies.
create or replace function public.delete_shared_note_comment(
  p_comment_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_comment public.shared_note_comments%rowtype;
  v_note public.shared_notes%rowtype;
  v_already boolean;
  v_replies integer := 0;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_comment_id is null then
    raise exception 'comment_not_found' using errcode = 'P0001';
  end if;

  select * into v_comment
    from public.shared_note_comments c
   where c.id = p_comment_id;
  if not found then
    raise exception 'comment_not_found' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_comment.note_id::text, 0));

  select * into v_comment
    from public.shared_note_comments c
   where c.id = p_comment_id
   for update;
  if not found then
    raise exception 'comment_not_found' using errcode = 'P0001';
  end if;

  select * into v_note
    from public.shared_notes n
   where n.id = v_comment.note_id;
  if not found or v_note.deleted_at is not null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(v_note.workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(v_note.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;
  if v_comment.author_id is distinct from p_actor_id
     and not public.is_workspace_editor(v_note.workspace_id, p_actor_id) then
    raise exception 'forbidden' using errcode = 'P0001';
  end if;

  v_already := v_comment.deleted_at is not null;
  if not v_already then
    update public.shared_note_comments
       set body = '',
           deleted_at = now()
     where id = p_comment_id;
    if v_comment.parent_id is null then
      update public.shared_note_comments
         set body = '',
             deleted_at = now()
       where parent_id = p_comment_id
         and deleted_at is null;
      get diagnostics v_replies = row_count;
    end if;
  end if;

  return jsonb_build_object(
    'comment_id', p_comment_id,
    'note_id', v_comment.note_id,
    'deleted', true,
    'already_deleted', v_already,
    'deleted_replies', v_replies
  );
end;
$$;

revoke all on function public.delete_shared_note_comment(uuid, uuid)
  from public, anon;
grant execute on function public.delete_shared_note_comment(uuid, uuid)
  to authenticated, service_role;

-- List live comment threads (roots with replies, grouped) for any member of
-- the workspace while the host is active. Display names only; never emails.
create or replace function public.list_shared_note_comments(
  p_note_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_note public.shared_notes%rowtype;
  v_threads jsonb;
begin
  if not public.shared_note_actor_allowed(p_actor_id) then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_note_id is null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;

  select * into v_note
    from public.shared_notes n
   where n.id = p_note_id;
  if not found or v_note.deleted_at is not null then
    raise exception 'note_not_found' using errcode = 'P0001';
  end if;
  if not public.is_workspace_member(v_note.workspace_id, p_actor_id) then
    raise exception 'not_member' using errcode = 'P0001';
  end if;
  if not public.workspace_host_active(v_note.workspace_id) then
    raise exception 'host_inactive' using errcode = 'P0001';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'note_id', r.note_id,
        'block_id', r.block_id,
        'quote', r.quote,
        'body', r.body,
        'author_id', r.author_id,
        'author_name', coalesce(rp.display_name, 'Member'),
        'is_you', r.author_id = p_actor_id,
        'resolved', r.resolved_at is not null,
        'resolved_at', r.resolved_at,
        'resolved_by', r.resolved_by,
        'resolved_by_name', case
          when r.resolved_by is null then null
          else coalesce(rrp.display_name, 'Member')
        end,
        'created_at', r.created_at,
        'updated_at', r.updated_at,
        'replies', coalesce(r.replies, '[]'::jsonb)
      )
      order by r.created_at asc, r.id asc
    ),
    '[]'::jsonb
  )
    into v_threads
    from (
      select root.*,
             (
               select jsonb_agg(
                 jsonb_build_object(
                   'id', c.id,
                   'note_id', c.note_id,
                   'parent_id', c.parent_id,
                   'body', c.body,
                   'author_id', c.author_id,
                   'author_name', coalesce(cp.display_name, 'Member'),
                   'is_you', c.author_id = p_actor_id,
                   'created_at', c.created_at,
                   'updated_at', c.updated_at
                 )
                 order by c.created_at asc, c.id asc
               )
               from public.shared_note_comments c
               left join public.profiles cp on cp.user_id = c.author_id
               where c.parent_id = root.id
                 and c.note_id = p_note_id
                 and c.deleted_at is null
             ) as replies
      from public.shared_note_comments root
      where root.note_id = p_note_id
        and root.parent_id is null
        and root.deleted_at is null
    ) r
    left join public.profiles rp on rp.user_id = r.author_id
    left join public.profiles rrp on rrp.user_id = r.resolved_by;

  return jsonb_build_object(
    'note_id', p_note_id,
    'threads', v_threads
  );
end;
$$;

revoke all on function public.list_shared_note_comments(uuid, uuid)
  from public, anon;
grant execute on function public.list_shared_note_comments(uuid, uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Realtime topic authorization
-- ---------------------------------------------------------------------------

-- Exact private topic `workspace:<uuid>:note:<uuid>` for a live shared note in
-- a shared workspace the caller belongs to while the host is active.
create or replace function public.can_access_realtime_topic(p_topic text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws uuid;
  v_note uuid;
begin
  if p_topic is null or v_uid is null then
    return false;
  end if;
  if p_topic !~ '^workspace:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}:note:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return false;
  end if;
  begin
    v_ws := split_part(p_topic, ':', 2)::uuid;
    v_note := split_part(p_topic, ':', 4)::uuid;
  exception when others then
    return false;
  end;

  return exists (
    select 1
    from public.shared_notes n
    join public.workspaces w on w.id = n.workspace_id
    where n.id = v_note
      and n.workspace_id = v_ws
      and n.deleted_at is null
      and w.kind = 'shared'
      and public.is_workspace_member(v_ws, v_uid)
      and public.workspace_host_active(v_ws)
  );
end;
$$;

revoke all on function public.can_access_realtime_topic(text)
  from public, anon;
grant execute on function public.can_access_realtime_topic(text)
  to authenticated, service_role;

-- Supabase Realtime Authorization policies for private broadcast/presence
-- channels. Guarded so deployments without the realtime schema still apply
-- this migration cleanly (self-hosted realtime is optional).
do $$
begin
  if to_regclass('realtime.messages') is null then
    raise notice 'realtime.messages not found; skipping shared note realtime policies';
    return;
  end if;

  -- RLS is already enabled on realtime.messages; do not ALTER it (the table
  -- is owned by supabase_realtime_admin and postgres may only manage its
  -- policies via supautils). Just (re)create the two policies.

  begin
    execute 'drop policy if exists shared_note_realtime_read on realtime.messages';
    execute $p$
      create policy shared_note_realtime_read on realtime.messages
        for select to authenticated
        using (
          extension in ('broadcast', 'presence')
          and public.can_access_realtime_topic(topic)
        )
    $p$;

    execute 'drop policy if exists shared_note_realtime_write on realtime.messages';
    execute $p$
      create policy shared_note_realtime_write on realtime.messages
        for insert to authenticated
        with check (
          extension in ('broadcast', 'presence')
          and public.can_access_realtime_topic(topic)
        )
    $p$;

    execute 'grant select, insert on table realtime.messages to authenticated';
  exception when insufficient_privilege then
    -- Self-host deployments without Supabase's supautils role bridge may not
    -- let the migration role manage realtime.messages. The helper function is
    -- still installed; apply the two policies as the realtime table owner.
    raise notice 'shared note realtime policies skipped (insufficient privilege); apply them as the realtime table owner';
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- RLS + table grants: read-only for members while the host is active;
-- all writes go through the RPCs above.
-- ---------------------------------------------------------------------------

alter table public.shared_notes enable row level security;
alter table public.shared_note_updates enable row level security;
alter table public.shared_note_comments enable row level security;

drop policy if exists shared_notes_select_member on public.shared_notes;
create policy shared_notes_select_member on public.shared_notes
  for select to authenticated
  using (
    deleted_at is null
    and public.is_workspace_member(workspace_id)
    and public.workspace_host_active(workspace_id)
    and exists (
      select 1
      from public.workspaces w
      where w.id = workspace_id
        and w.kind = 'shared'
    )
  );

drop policy if exists shared_note_updates_select_member on public.shared_note_updates;
create policy shared_note_updates_select_member on public.shared_note_updates
  for select to authenticated
  using (
    exists (
      select 1
      from public.shared_notes n
      join public.workspaces w on w.id = n.workspace_id
      where n.id = note_id
        and n.workspace_id = workspace_id
        and n.deleted_at is null
        and w.kind = 'shared'
        and public.is_workspace_member(n.workspace_id)
        and public.workspace_host_active(n.workspace_id)
    )
  );

drop policy if exists shared_note_comments_select_member on public.shared_note_comments;
create policy shared_note_comments_select_member on public.shared_note_comments
  for select to authenticated
  using (
    deleted_at is null
    and exists (
      select 1
      from public.shared_notes n
      join public.workspaces w on w.id = n.workspace_id
      where n.id = note_id
        and n.workspace_id = workspace_id
        and n.deleted_at is null
        and w.kind = 'shared'
        and public.is_workspace_member(n.workspace_id)
        and public.workspace_host_active(n.workspace_id)
    )
    and (
      parent_id is null
      or public.shared_note_comment_parent_live(parent_id)
    )
  );

-- No insert/update/delete policies or grants for clients.
revoke all on table public.shared_notes from public, anon, authenticated;
revoke all on table public.shared_note_updates from public, anon, authenticated;
revoke all on table public.shared_note_comments from public, anon, authenticated;
grant select on table public.shared_notes to authenticated;
grant select on table public.shared_note_updates to authenticated;
grant select on table public.shared_note_comments to authenticated;
grant all on table public.shared_notes to service_role;
grant all on table public.shared_note_updates to service_role;
grant all on table public.shared_note_comments to service_role;
grant usage, select on sequence public.shared_note_updates_id_seq to service_role;
