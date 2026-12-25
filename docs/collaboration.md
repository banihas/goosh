# Goosh shared workspaces (Phase 8a–8c)

Shared workspaces are the permission and membership foundation for Goosh
collaboration: a cloud-subscription host (or any authenticated user on a
self-hosted backend) can create a shared workspace, invite people by expiring
single-use links with a role, manage members and roles, and let invited
accounts join even on the free tier.

Phase 8b adds **shared-note co-editing** on top of those roles: Yjs CRDT
edits with offline persistence and merge-on-reconnect, live presence and
cursors over private Supabase Realtime channels, block-anchored comments
(create/reply/resolve/delete), and materialized Markdown that feeds local
search and static export.

Phase 8c adds **live co-reading rooms**: an entitled host explicitly starts a
room from one selected document, note, or shared note; signed-in workspace
members join by room link and anyone with the guest link joins anonymously in
the browser with a display name. Everyone sees presence, can follow the host’s
live reading/listening position, and can share highlights and comments while
the room is open. Voice/video, recording/transcription of rooms, persistent
chat beyond room lifetime, custom domains, hosted publishing of shared notes,
and Flutter/Android remain deferred. Personal libraries, sync, Goosh Ask /
Cloud Graph RAG, hosted publishing, and local-only use are unchanged.

## Hosting and entitlement boundary

- **Hosted Goosh Cloud (`billing_settings.hosted_mode = true`)** requires an
  effective `sync` or `ask` entitlement for the workspace host before anyone
  can create or use a shared workspace. The same rule as sync applies:
  `active`/`trialing`, or `past_due` while `grace_until > now()`. There are no
  new plans, prices, tiers, or Paddle changes: shared workspaces are included
  with Goosh Sync and Goosh Ask.
- **Self-hosted (`hosted_mode = false`)** is free parity: any authenticated
  user can create and manage shared workspaces, and `workspace_host_active()`
  is always true. No billing account is needed.
- **Invited members never need a paid entitlement.** A free-tier account can
  accept an invite and use a shared workspace while the host is active.
- **Host lapse pauses everyone.** If the hosted host's entitlement lapses
  (`cancelled`, `expired`, past-due grace ended, or no active owner), hosted
  shared-workspace access pauses:
  - `workspace_host_active(workspace_id)` returns false.
  - RLS hides the shared workspace and other members' rows; members see only
    their own membership row.
  - `workspace-detail`, `workspace-members-list`, invite create/list/revoke/
    accept, role changes, removal, rename, and delete all return
    `host_inactive` (HTTP 403).
  - `workspace-list` still returns the caller's personal workspace and includes
    lapsed shared workspaces with `hostActive: false` so the client can show a
    paused warning. No member list or invitations are exposed.
  - Local libraries on every device are untouched. Access resumes when an
    owner has an active entitlement again; pending unexpired invites can then
    be redeemed.
- **Personal workspaces keep existing per-user sync gating** on `synced_*`
  tables; this slice does not weaken those policies.

SQL helpers (all `security definer` with pinned `search_path = public, pg_temp`):

| Helper | Purpose |
| --- | --- |
| `public.has_collab_access()` / `has_collab_access(p_user_id)` | Capability check. Self-host: true for any non-null user. Hosted: active/trialing or past-due grace `sync`/`ask`. Authenticated callers can only check themselves; service-role callers may pass another user id. |
| `public.workspace_host_active(p_workspace_id)` | True when a workspace exists and either self-host, or hosted and at least one owner (`workspaces.owner_id` or a member with role `owner`) has active collaboration entitlement. |
| `public.workspace_role(p_workspace_id, p_user_id default auth.uid())` | Effective role (`owner`/`editor`/`commenter`/`viewer`) or null. `workspaces.owner_id` counts as owner; authenticated callers can only read their own role. |
| `public.is_workspace_member/is_workspace_owner/is_workspace_editor/is_workspace_commenter` | Null-safe boolean role/membership checks used by RLS and RPCs. |

## Roles

`workspace_members.role` is one of `owner`, `editor`, `commenter`, `viewer`.
The Phase 6 `member` role was migrated to `editor`; existing personal-workspace
owners remain `owner`.

| Capability | Owner | Editor | Commenter | Viewer |
| --- | --- | --- | --- | --- |
| Read workspace + member list (when host active) | Yes | Yes | Yes | Yes |
| Read shared notes, presence, and comments | Yes | Yes | Yes | Yes |
| Create/rename/delete and edit shared notes | Yes | Yes | No | No |
| Add comments, replies, resolve/reopen threads | Yes | Yes | Yes | No |
| Delete own comments | Yes | Yes | Yes | No |
| Delete any comment (moderation) | Yes | Yes | No | No |
| Rename workspace | Yes | No | No | No |
| Create/list/revoke invite links | Yes | No | No | No |
| Change member roles | Yes | No | No | No |
| Remove members | Yes | No | No | No |
| Leave workspace | Yes (unless last owner) | Yes | Yes | Yes |
| Delete shared workspace | Yes | No | No | No |

Roles are enforced server-side by SQL RPCs and RLS, not only by hiding UI
controls. A shared workspace always has at least one owner: demoting or
removing the last owner fails with `last_owner`. If the primary owner
(`workspaces.owner_id`) is demoted or removed while another owner remains,
`workspaces.owner_id` is reassigned to another owner atomically.

`owner` is only assignable through role changes; invite links may only grant
`editor`, `commenter`, or `viewer`.

## Workspaces model and RLS

`public.workspaces` gained `kind` (`personal` default or `shared`) and
`created_by`. A partial unique index allows exactly one personal workspace per
owner; existing extra workspaces are backfilled as `shared` if they are not the
earliest workspace for their owner. Personal auto-provision
(`create_personal_workspace`, `handle_new_user_workspace`,
`ensure_personal_workspace`) keeps creating `kind = 'personal'`.

- **`workspaces`**: authenticated members can `select` personal workspaces they
  belong to, or shared workspaces while the host is active. Personal owners can
  still update their own personal workspace metadata (RLS keeps it personal and
  owned by `auth.uid()`). There are no insert/delete client policies or grants;
  shared workspace metadata writes happen only through the service-role
  `workspace-update` handler / `rename_shared_workspace` RPC.
- **`workspace_members`**: members can `select` rows of workspaces they belong
  to while the host is active (and always their own row). Direct
  insert/update/delete policies were removed and those privileges revoked;
  all membership mutations go through service-role edge functions/RPCs.
- **`workspace_invitations`**: RLS enabled with **no client policies** and no
  grants for `anon`/`authenticated`; only the service role can read or write.
- **`profiles`**: users can select/update only their own row. No cross-user
  select. Inserts happen through the auth-user trigger / service role; deletes
  are not granted. Display names are sanitized by triggers and RPCs.
- **`collab_rate_limits`**: service-role only.

## Invitations: lifecycle and security

Invite links are designed for link sharing without turning them into durable
secrets:

1. `workspace-invite-create` (owner only, host active) generates **32 random
   bytes** with Web Crypto and encodes them as a 43-character base64url token
   (256 bits of entropy). The raw token is returned exactly once in the
   response as `token` and `joinPath: "/join/<token>"`.
2. Only the **SHA-256 hex digest** is sent to `create_workspace_invitation`
   and stored in `workspace_invitations.token_hash` (unique, 64 lowercase hex
   characters). The raw token is never stored, logged, or echoed in errors.
3. Links expire after 7 days by default; allowed bounds are **1 hour to 30
   days** (`GOOSH_COLLAB_DEFAULT_INVITE_EXPIRY_HOURS`,
   `GOOSH_COLLAB_MIN_INVITE_EXPIRY_HOURS`,
   `GOOSH_COLLAB_MAX_INVITE_EXPIRY_HOURS`). The edge handler validates the
   numeric hours (`expiresInHours`) and the RPC re-validates `expires_at`.
4. Optional **email binding** is normalized to lowercase and validated; the
   accepting account's verified auth email must match case-insensitively, or
   acceptance returns `email_mismatch`. Email addresses are never included in
   member lists.
5. Links are **single-use**: accepting marks `accepted_at`/`accepted_by`.
   Re-clicking as an existing member is idempotent (`already_member: true`,
   existing role returned) and does not error on a consumed invite.
6. Owners can **revoke** a pending invitation at any time (`revoked_at`), and
   revocation is idempotent. Accepted invites cannot be revoked (`invite_used`).
7. Errors are deliberately clear for known states (`invite_expired`,
   `invite_revoked`, `invite_used`, `email_mismatch`, `member_cap_reached`,
   `host_inactive`) but unknown or malformed tokens return the generic
   `invite_invalid` without echoing the token, so link probing gives no oracle.
8. Clients keep the raw token only in page memory for the join flow; the UI
   never logs it or renders it outside the one-time link field. The invite list
   only ever shows safe metadata (`id`, role, optional email, timestamps,
   status), never a token or hash.

### Caps, rate limits, and payload bounds

| Limit | Default | Enforcement |
| --- | --- | --- |
| Shared workspaces owned per user | 10 | `create_shared_workspace` (`workspace_cap_reached`) |
| Members per shared workspace | 50 | `redeem_workspace_invitation` (`member_cap_reached`) |
| Pending (unaccepted, unrevoked, unexpired) invites per workspace | 20 | `create_workspace_invitation` (`pending_invite_cap_reached`) |
| Invite expiry | 1 hour – 30 days (default 7 days) | Edge validation + `create_workspace_invitation` |
| Workspace name / display name | 1–80 / 1–60 characters after sanitization | Edge validation + SQL constraints/RPCs |
| Request body | 16 KiB (`GOOSH_COLLAB_MAX_BODY_BYTES`) | Edge handlers (`payload_too_large`) |
| Rate limits (fixed window, `collab_rate_limits` + `collab_check_rate`) | workspace create 30/hour; invite create 60/hour; invite accept 30/hour; member/rename/delete changes 120/hour | Edge pre-check for invite create/accept (counts failed attempts too); SQL RPCs for create/member changes (`rate_limited`) |

`collab_check_rate(p_user_id, p_action, p_limit, p_window_seconds, p_now
default now())` is service-role only. It stores counts keyed by
`(user_id, action, window_start)` and opportunistically deletes old windows
(older than one day before the current window start). Invite create/accept
call it through a separate RPC transaction before the main mutation so failed
attempts (malformed/expired/revoked/used tokens, validation errors) still
count; the SQL mutation RPCs' own checks would otherwise roll back with their
error. Workspace create and member/rename/delete rate limits are enforced
inside their atomic RPCs (and owned-workspace/pending-invite/member caps bound
repeated attempts).

## Server API and RPCs

Edge functions live under `supabase/functions/workspace-*` and
`supabase/functions/profile-update`, with thin wrappers around injectable
handlers in `_shared/workspace_handlers.ts` and pure helpers/config/token code
in `_shared/workspace.ts`. All require a Supabase user JWT (`Authorization:
Bearer <access token>`), CORS `POST`/`OPTIONS`, bounded JSON bodies, and
return safe `{ "error": "<code>" }` envelopes. A missing/invalid JWT returns
401 `unauthorized`; hosted users without an active entitlement get 403
`collab_required`.

| Function | Who | Request body | Response / notes |
| --- | --- | --- | --- |
| `workspace-create` | Any authenticated user; hosted requires collab entitlement | `{ "name": "…" }` | Creates `kind='shared'` workspace + owner membership; returns `{ ok, workspace, role: "owner" }`. Self-host works for free accounts. |
| `workspace-list` | Authenticated member | `{}` | `{ ok, workspaces }` with role, owner, member count, `hostActive`, timestamps. Includes caller's personal workspace(s) and shared workspaces they belong to (lapsed hosts marked `hostActive:false`). Never includes invite tokens/hashes or other users' personal workspaces. |
| `workspace-detail` | Member | `{ "workspaceId": "…" }` | `{ ok, workspace, members, invitations? }`. Members are `{ userId, displayName, role, isYou, joinedAt }` (no emails). `invitations` (safe metadata only, never token/hash) is present only for owners. Non-members get 403 `not_member`; lapsed host gets 403 `host_inactive`; missing workspace 404 `not_found`. |
| `workspace-members-list` | Member | `{ "workspaceId": "…" }` | Same member list without invitations. |
| `workspace-invite-create` | Owner, host active | `{ workspaceId, role: "editor"\|"commenter"\|"viewer", email?, expiresInHours? }` | `{ ok, invitation, token, joinPath }` where `invitation` is safe metadata and the raw `token`/`joinPath` appear only in this response. |
| `workspace-invite-list` | Owner, host active | `{ workspaceId }` | `{ ok, invitations }` safe metadata for non-accepted invitations, including status (`pending`/`revoked`/`expired`). |
| `workspace-invite-revoke` | Owner, host active | `{ workspaceId, invitationId }` | `{ ok, invitation }` with `revokedAt` and `status: "revoked"`; idempotent. |
| `workspace-invite-accept` | Any authenticated account (free tier allowed), no host entitlement needed | `{ token }` | `{ ok, workspace: { id, name, kind }, role, alreadyMember }`. Validates token format, hashes SHA-256, checks host active, expiry, revocation, use, email binding, member cap, and rate limit. |
| `workspace-member-role` | Owner, host active | `{ workspaceId, userId, role }` | `{ ok, member: { workspaceId, userId, role, isYou, updatedAt } }`; last-owner and primary-owner rules enforced atomically. |
| `workspace-member-remove` | Owner removing another member, or member leaving self (`userId` may be omitted to leave) | `{ workspaceId, userId? }` | `{ ok, workspaceId, userId, removed: true }`; last owner rejected. |
| `workspace-update` | Owner, host active | `{ workspaceId, name }` | Renames a shared workspace; returns `{ ok, workspace }`. Personal workspaces rejected with `personal_workspace`. |
| `workspace-delete` | Owner, host active | `{ workspaceId }` | Rejects personal workspaces (`personal_workspace`) and workspaces with hosted publications (`publications_exist` — unpublish/remove first). Cascades memberships, invitations, and workspace-scoped rows. |
| `profile-update` | Any authenticated user | `{ displayName }` | Updates only the caller's own display name (`{ ok, displayName }`); 1–60 chars after sanitization, otherwise `invalid_display_name`. |

Service-role-only SQL RPCs used by those handlers:
`create_shared_workspace`, `rename_shared_workspace`,
`create_workspace_invitation`, `revoke_workspace_invitation`,
`redeem_workspace_invitation`, `update_workspace_member_role`,
`remove_workspace_member`, `delete_shared_workspace`,
`update_display_name_for_user`, and `collab_check_rate`. Client-executable
helpers are only the capability/role/profile functions documented above
(`has_collab_access`, `workspace_host_active`, `workspace_role`,
`is_workspace_*`, `update_my_display_name`, `ensure_personal_workspace`).

## Profiles and display names

`public.profiles (user_id, display_name, created_at, updated_at)` stores only a
friendly display name. An `auth.users` insert trigger (and migration backfill)
sets it from safe user metadata (`full_name`, then `name`, then
`display_name`), falling back to the email local-part and finally `Member`.
Names strip HTML tags/angle brackets and control characters, collapse
whitespace, and are capped at 60 characters; email addresses are never shown to
other members.

`update_my_display_name(p_name)` (callable by `authenticated`) and
`update_display_name_for_user(p_user_id, p_name)` (service-role edge path)
validate 1–60 characters after the same sanitization. The client exposes a
display-name editor on `/workspaces` when signed in.

## Client and UI

- **`apps/web/src/lib/workspaces/`**: session-aware gateway
  (`SupabaseWorkspacesGateway`) invoking the `workspace-*`/`profile-update`
  edge functions with the current access token; test seam
  `setWorkspacesGatewayForTests`; typed models, error-code mapping and
  user-facing messages (`workspacesErrorMessage`), capability check
  (`workspacesAvailability`), and `buildJoinPath`/`buildJoinUrl`.
- **Gate:** hosted builds need a signed-in account with an active Sync/Ask
  entitlement (`syncEnabled` from the existing entitlement summary, matching
  `has_collab_access()`); self-hosted builds only need a configured backend
  and signed-in user. Signed-out and unentitled states explain the boundary
  and link to Settings → Sync & Account / Account & Billing.
- **`/workspaces`** (sidebar **Workspaces**, command-palette **Shared
  workspaces**): capability notice, create form for entitled hosts/self-host,
  personal workspace info, shared workspace cards with role badge/member
  count/host-paused warning/Open, and display-name editor. Signed-in
  unentitled users (free invitees) still see shared workspaces they belong to
  and can open them; only the create/host form is gated.
- **`/workspaces/:workspaceId`**: owner rename/delete (accessible confirmation
  dialog), member list with role selects/remove for owners and read-only roles
  for members, self-leave (disabled/hidden for the last owner), owner-only
  invite form (role descriptions, optional email, expiry select) that shows the
  one-time link + Copy button with an explicit “shown once” warning, pending
  invite metadata with Revoke (never retrievable raw links), and clear paused/
  not-member/not-found states. All controls are disabled/hidden by role **and**
  enforced server-side.
- **`/join/:token`**: token stays in page memory only; signed-out visitors see
  that a free account is needed and a sign-in link (reopen the invite link
  after signing in); signed-in visitors accept automatically, see the
  workspace/role and an **Open workspace** link, or a clear error with retry
  and no workspace data. Tokens are never logged or displayed.

## Operator setup

Apply migrations (never edit applied ones):

- `20261226000001_shared_workspaces.sql` — workspace `kind`/`created_by` +
  one-personal-per-owner index, role migration, helpers, invitations,
  profiles, collab rate limits, entitlement/host helpers, atomic RPCs, RLS
  tightening, grants.

Deploy the edge functions (all standard JWT verification; no
`--no-verify-jwt`):

```sh
supabase functions deploy workspace-create workspace-list workspace-detail \
  workspace-members-list workspace-invite-create workspace-invite-list \
  workspace-invite-revoke workspace-invite-accept workspace-member-role \
  workspace-member-remove workspace-update workspace-delete profile-update
```

Optional env placeholders (defaults shown in
`supabase/functions/.env.example`):

```sh
# GOOSH_COLLAB_MAX_BODY_BYTES=16384
# GOOSH_COLLAB_DEFAULT_INVITE_EXPIRY_HOURS=168
# GOOSH_COLLAB_MIN_INVITE_EXPIRY_HOURS=1
# GOOSH_COLLAB_MAX_INVITE_EXPIRY_HOURS=720
```

No new secrets are required: invite tokens are random (not signed), and
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are the
existing platform-injected variables. Hosted mode is already controlled by
`billing_settings.hosted_mode`; self-hosting requires no changes.

## Verification

```sh
supabase db reset --no-seed
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/workspaces.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rag.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/kg.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/publications.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/shared_notes.sql

pnpm -C apps/web typecheck
pnpm -C apps/web test
pnpm -C apps/web build
```

`workspaces.sql` covers personal/shared backfill and uniqueness, role
constraint/migration checks, helpers and self-host/hosted entitlement matrix,
free invited member reads vs non-member/cross-workspace isolation, direct
client write blocking, invite lifecycle (hash-only storage, uniqueness,
expiry, revoke idempotence, single-use, email binding, member/pending/owned
caps, rate limits, idempotent already-member redeem), owner-only role/remove/
rename/delete, last-owner and primary-owner rules, self-leave, publication/
personal guards, profile sanitization/RPCs, host-lapse pause/recovery, and
account-deletion cascade. Edge handler tests live in
`apps/web/src/test/workspaceFunctions.test.ts` (mock fetch only, no network),
client gateway tests in `apps/web/src/test/workspaces.test.ts`, and UI tests in
`apps/web/src/test/workspacesUi.test.tsx` (mocked gateway).
`supabase/tests/shared_notes.sql` covers shared-note roles, validation,
paging, idempotent retries, compaction conflict/no-data-loss, caps/rates,
comments/anchor fallback/delete permissions, RLS and direct-write blocking,
realtime topic helper and `realtime.messages` policy behavior, workspace
cascade, and account deletion. Client CRDT/offline/compaction/presence/search
tests live in `apps/web/src/test/sharedCollab.test.ts`; UI tests (mocked
editor/RPC/channel) in `apps/web/src/test/sharedNotesUi.test.tsx`.

## Shared-note co-editing (Phase 8b)

The migration `20261227000001_shared_note_coediting.sql` adds the server
model. No new edge functions are deployed: signed-in clients call the
atomic security-definer RPCs directly with the existing Supabase session, and
every RPC takes a `p_actor_id` that is rejected unless it matches `auth.uid()`
for authenticated callers (service-role/server calls may pass any actor).
All functions use `set search_path = ''` and schema-qualified references.

### Tables and RLS

- **`shared_notes`** (`workspace_id`, `title` 1–200, `markdown` ≤ 2 MB,
  `snapshot bytea`, `snapshot_seq`, `created_by`/`updated_by`, timestamps,
  `deleted_at`) — materialized Markdown plus the latest compacted Yjs
  snapshot. Indexed by `(workspace_id, updated_at desc)` where live.
- **`shared_note_updates`** (`note_id`, `workspace_id`, monotonic `seq`,
  `update_data bytea` 1–262144 bytes, `client_id` 1–80, server-computed
  SHA-256 `update_hash`, `author_id`, `created_at`) — append-only Yjs update
  log. Unique `(note_id, seq)` and `(note_id, client_id, update_hash)` make
  retries idempotent. Rows are pruned only through compaction.
- **`shared_note_comments`** (`note_id`, optional `parent_id`, optional
  `block_id` ≤ 120, `quote` ≤ 1000, `body` ≤ 4000, author, `resolved_*`,
  timestamps, `deleted_at`) — root threads plus one-level replies that inherit
  the root anchor/quote. Deletes are soft tombstones (`body = ''`); deleting a
  root also tombstones its replies.

RLS is enabled on all three tables. Authenticated members can `select` live
rows only while `workspace_host_active(workspace_id)` is true; deleted notes
and tombstones are hidden, and replies require a live root. Insert/update/
delete policies and grants are omitted on purpose — only `select` is granted
to `authenticated`, while all mutations run through the RPCs below. `anon` has
no grants. Workspace deletion cascades notes/updates/comments; account
deletion nulls author references and removes profiles.

### RPCs, limits, and sequencing

| RPC | Who / gating | Behavior |
| --- | --- | --- |
| `create_shared_note(p_workspace_id, p_actor_id, p_title, p_initial_update, p_initial_markdown, p_client_id?)` | Owner/editor, host active, shared workspace | Inserts note + initial update at `seq = 1`; returns safe metadata + seq. Title normalized/trimmed; update/markdown bounded. Cap 200 live notes/workspace; create rate 60/hour. |
| `append_shared_note_update(p_note_id, p_actor_id, p_client_id, p_update)` | Owner/editor, host active, live note | Advisory-lock per note id; hash computed server-side; same `(client_id, hash)` returns `{seq, duplicate:true}`; otherwise assigns `max(snapshot_seq, max seq) + 1`. Rejects once 500 uncompacted updates exist with `compaction_required`. |
| `get_shared_note_state(p_note_id, p_actor_id, p_after_seq = 0, p_limit = 300)` | Any member, host active | Returns metadata, role-derived `can_edit`/`can_comment`, base64 `snapshot` when the caller is behind it, and ordered updates with `seq > max(p_after_seq, snapshot_seq)`, bounded pages and `has_more`. |
| `list_shared_notes(p_workspace_id, p_actor_id)` | Any member, host active | Metadata only (`id, title, author display names, timestamps, can_edit, can_comment`); never returns snapshot/update bytes or emails. |
| `compact_shared_note(p_note_id, p_actor_id, p_title, p_markdown, p_state, p_through_seq)` | Owner/editor, host active | Under the same advisory lock, requires `p_through_seq = latest_seq`; otherwise returns `{conflict:true, latest_seq}` with no mutation. On success stores snapshot, advances `snapshot_seq`, updates materialized markdown/title, deletes updates `<= p_through_seq`. |
| `update_shared_note_title(p_note_id, p_actor_id, p_title)` | Owner/editor, host active | Normalizes 1–200 chars and updates metadata/search title. |
| `delete_shared_note(p_note_id, p_actor_id)` | Owner/editor, host active | Soft-deletes (tombstone) and is idempotent; later reads/mutations return `note_not_found`. |
| `create_shared_note_comment(p_note_id, p_actor_id, p_body, p_block_id?, p_quote?, p_parent_id?)` | Commenter+, host active, live note | Normalizes plain-text body (control chars stripped, newlines normalized), validates anchor and root parent; replies inherit root anchor/quote. Rate limit 10 comments/minute per user per note. |
| `resolve_shared_note_comment(p_comment_id, p_actor_id, p_resolved)` | Commenter+ | Resolves/reopens a root thread; replies rejected with `invalid_comment`. |
| `delete_shared_note_comment(p_comment_id, p_actor_id)` | Author or workspace owner/editor | Tombstones body/`deleted_at`; deleting a root tombstones replies; idempotent. |
| `list_shared_note_comments(p_note_id, p_actor_id)` | Any member, host active | Threads grouped as roots with live replies, display names (never emails), `is_you`, resolved metadata, anchors/quotes, timestamps. |

Errors are stable codes (`not_member`, `editor_required`, `commenter_required`,
`host_inactive`, `note_not_found`, `compaction_required`, `conflict`,
`rate_limited`, validation codes). Error messages never include secrets or
unrelated rows.

### Realtime privacy

Private channels use exact topics
`workspace:<workspace_uuid>:note:<note_uuid>`. The security-definer helper
`can_access_realtime_topic(p_topic)` parses that shape and confirms the
caller (`auth.uid()`) is a member of the workspace, the host is active, the
note is live, and the workspace is shared. When `realtime.messages` exists,
the migration installs `select` and `insert` policies for `authenticated`
allowing only `broadcast`/`presence` rows whose topic passes the helper; anon,
non-members, cross-workspace topics, deleted notes, and lapsed hosts are
denied. The migration intentionally does **not** `alter table
realtime.messages` (it is owned by `supabase_realtime_admin`; RLS is already
enabled and Supabase's `supautils` delegates policy management). Deployments
without the realtime schema skip the policy block with a notice; if a
self-hosted deployment lacks Supabase's `supautils` bridge and the migration
role cannot manage `realtime.messages`, the block raises a notice and the two
policies can be applied manually as the realtime table owner (the
`can_access_realtime_topic` helper and all RPC/offline behavior still work).
Self-host realtime remains optional.

### Client CRDT engine, offline persistence, and merge

- **`apps/web/src/lib/collab/`**:
  - `session.ts` (`SharedNoteSession`) owns one `Y.Doc` with
    `Y.Text('markdown')`. `y-codemirror.next` (`yCollab`) binds the editor
    (read-only for viewers/commenters); our own CodeMirror decoration field
    renders remote selections/carets from presence payloads. Test seam and
    edit-helper support are independent of the DOM.
  - `persistence.ts` wraps `y-indexeddb` per `(workspaceId, noteId)` so the
    Yjs document survives reloads and offline sessions.
  - `localStore.ts` opens IndexedDB `goosh-shared-coediting` with `notes`
    (materialized `SharedNoteCache`) and `pending` (durable per-note update
    queue). `clientId.ts` derives a per-tab client id (sessionStorage with
    localStorage fallback) used for append idempotency and echo filtering.
  - On join/reconnect `get_shared_note_state` pages until `has_more` is false:
    snapshots and missed updates are applied idempotently (`origin = remote`),
    then pending local updates flush in order via
    `append_shared_note_update`; `{duplicate:true}` clears the queue item
    without re-appending. Transient failures keep the queue and retry with
    exponential backoff; permanent access errors or `note_not_found` mark the
    session denied/deleted and purge local data.
  - Compaction runs when server updates since the snapshot reach 80, after an
    idle timer (5 s), or on leave. A `conflict` response refetches missed
    updates (bounded attempts) and retries; `compaction_required` compacts
    the server backlog before retrying the pending append. Local edits are
    never dropped on conflict/offline/errors.
  - Realtime (`realtime.ts`): private channel with `sync-request` (state
    vector), `sync-reply` (differential update), `update`, `title`, and
    `comments-changed` broadcasts, plus presence tracking. Own broadcasts are
    ignored by client id and `self:false`; channel errors/closed statuses
    trigger a backoff reconnect loop that re-requests sync and catches up.
    Leaving untracks presence, unsubscribes, and destroys persistence/doc
    handles without deleting stored state.
  - Presence payloads carry `user_id`, display name, a stable token-derived
    color, and Yjs relative cursor positions (encoded base64) so cursors track
    concurrent edits; cursor tracking is throttled (60 ms by default).
    Untrusted presence payloads are validated client-side (colors map to
    existing theme tokens only).
- **Materialized cache and local search:** `cache.ts` persists
  `SharedNoteCache` (`id, workspaceId, workspaceName, title, markdown,
  updatedAt, canEdit, canComment, role, snapshotSeq, latestSeq, appliedSeq`)
  after state load, debounced local/remote edits, compaction responses, and
  metadata changes. The local search index (`lib/search/webIndex.ts`) indexes
  cached shared notes with a `shared` source marker and workspace label;
  `/search` renders a **Shared** badge, workspace context, and deep link
  `/workspaces/<ws>/notes/<noteId>`. Shared notes are lexical-search only
  (no vector/Graph RAG indexing in this slice) and are removed from the index
  when deleted, inaccessible, or purged.
- **Access cleanup:** `purgeInaccessibleSharedNotes(workspaces)` (called when
  `/workspaces` refreshes its list) and `purgeSharedNotesForWorkspace` delete
  cached notes, pending queues, Yjs IndexedDB databases, and search entries
  for missing, non-shared, or host-inactive workspaces.
  `purgeAllSharedLocalData()` runs on sign-out/account change and on session
  denial/deletion. Removed members and lapsed hosts therefore lose local
  shared-note caches immediately, while personal libraries stay untouched.
- **Static export:** `/publish` lists accessible cached shared notes under
  **Shared notes** and passes only selected shared notes to `buildStaticSite`.
  Shared pages are generated at `shared/<slug>.html`, labeled with
  “Shared note” and the workspace name, rendered with an isolated empty name
  index so `[[wikilinks]]` and links never resolve to personal notes, and
  excluded from the personal backup/sync pipeline. Hosted publishing and
  personal `documents` never include shared notes.
- **UI:** `WorkspaceDetailPage` adds the **Shared notes** section (list with
  Shared badge, updated time/editor display name, create with title + blank/
  meeting/research template, rename/delete confirmations for owner/editor;
  read-only list for commenters/viewers). `SharedNotePage`
  (`/workspaces/:workspaceId/notes/:noteId`) shows the breadcrumb, editable
  title (owner/editor), CodeMirror editor + debounced read-only preview,
  presence avatars/carets, status (`Synced`, `Saving…`, `Offline — edits saved
  locally`, `Reconnecting…`, retry), role badges/read-only explanations, and
  the comments panel (filter All/Open/Resolved, block quote + “Anchor changed”
  fallback, jump/highlight, reply, resolve/reopen, delete with role rules,
  plain-text bodies). Viewer/commenter actions are hidden and rejected
  server-side. A deleted note shows a clear tombstone state; access loss or a
  lapsed host shows a denied state; signed-out routes show a sign-in prompt.

## Live co-reading rooms (Phase 8c)

### Lifecycle and explicit content boundary

- **Explicit, minimal sharing.** Creating a room (`POST /functions/v1/room-create`,
  member JWT + owner/editor in the workspace, personal workspace owner only)
  requires the host to select exactly one source and submit a validated
  **reading snapshot**: `{ version: 1, title, chapters: [{ id, title, blocks:
  [{ id, kind, text, page? }] }], blockCount, wordCount }` built client-side
  from a local document/note or a materialized shared note. Block kinds are
  limited to `heading | paragraph | quote | list | code | page`; text is
  stored as plain text and rendered through React escaping. Server validation
  rejects unknown fields, duplicate chapter/block IDs, empty text, control
  characters, titles over 200 chars, source labels containing path separators
  or `..`, more than 5,000 blocks / 100,000 words / 2 MB JSON, or chapters over
  500. No original PDF/EPUB/DOCX bytes, figures/images (image documents use
  OCR text only or report “not available for rooms”), private annotations,
  highlights, bookmarks, settings, or secrets are uploaded or stored. The
  room privacy copy in `/rooms` and the reader footnote disclose exactly this
  to the host and guests. Shared note snapshots are built from the shared
  note’s current Yjs state (compacted markdown fallback); the host never
  uploads another member’s private library item.
- **Room record.** `reading_rooms` stores metadata, `snapshot jsonb`,
  `snapshot_hash`, `block_count`, `status ('open'|'closed')`,
  `follow_default`, `guest_access_enabled`, `max_guests` (default 25),
  `expires_at` (default 12 h, capped), and timestamps. Tables:
  `reading_rooms`, `room_invites` (SHA-256 `token_hash`, at most one active
  invite per room via partial unique index), `room_guests`, `room_highlights`,
  `room_comments`, and `room_rate_limits`. A room host can keep at most 5 open
  rooms; expired rooms are purged before the cap is counted.
- **Closing and expiry purge everything.** `room-close` deletes the room row;
  `on delete cascade` removes invites, guests, highlights, and comments,
  including the snapshot. Expired/closed rooms encountered by `room-join`,
  `room-state`, host actions, or `room-list` are purged immediately and
  answered with `room_closed` / `room_expired`. The host client also
  broadcasts an ephemeral `room-closed` ping so participants see “ended”
  immediately; clients that miss it learn on the next `room-state` refresh or
  poll. `room_purge_expired(p_now)` exists for scheduled cleanup.

### Guest capability links and HMAC sessions

- **Capability URLs.** `room-create` and `room-invite-rotate` generate a
  256-bit random invite token, return it once (`inviteToken` + `/room/<token>`),
  and store only its SHA-256 hex hash in `room_invites`. Rotating revokes the
  previous invite and creates a fresh one; existing guests stay connected.
  Revoking (`room-invite-revoke`) disables guest access, revokes the invite,
  and revokes every active guest session (kicking all guests); workspace
  members keep using the room.
- **Guest sessions.** Guests have no Supabase account or JWT. `room-join` with
  an invite token validates the invite (not revoked/expired, room open,
  guest access enabled, host entitlement active, invite not expired), checks
  the active guest cap and invite-scoped join rate limit, requires a
  sanitized plain-text display name (1–40 chars, no control characters),
  inserts a `room_guests` row, and issues an HMAC-SHA256 token
  (`base64url(payload).base64url(sig)`) carrying `roomId`, `guestId`, `iat`,
  and `exp` (bounded by the earlier of room expiry and 4 h). The token is
  verified on every guest call together with the live guest row (not revoked,
  not expired), room state, and `guest_access_enabled`. Guest tokens are
  kept only in tab `sessionStorage` keyed by room/hashed invite (never
  `localStorage`, never logged, never rendered) and cleared on close, leave,
  revocation, or fatal state errors.
- **Server-side identity.** Guest-facing functions are deployed with
  `verify_jwt = false` (`room-join`, `room-state`, `room-highlight-create`,
  `room-highlight-delete`, `room-comment-create`, `room-comment-delete`) and
  resolve identity manually: a valid `Authorization: Bearer <Supabase JWT>`
  wins (member/host path), otherwise an `X-Room-Guest-Token` header or body
  `guestToken` is verified. Host/member-only functions (`room-create`,
  `room-invite-rotate`, `room-invite-revoke`, `room-guest-remove`,
  `room-close`, `room-list`) validate the Supabase JWT manually. All durable
  reads/writes go through the service-role edge handlers; guests and anon have
  no direct table grants or policies.
- **Capability channel vs private note channels.** Shared-note co-editing
  (Phase 8b) uses private `realtime.messages` channels authorized by
  `can_access_realtime_topic` for exact `workspace:<uuid>:note:<uuid>` topics.
  Guests in rooms have no Supabase JWT, so room realtime uses a public
  Supabase channel whose topic embeds a server-derived unguessable key:
  `room:<roomId>:<channelKey>` where `channelKey =
  base64url(HMAC-SHA256(GOOSH_ROOM_CHANNEL_SECRET, 'room.channel.<roomId>'))`
  is returned only after an authorized join/state. Only ephemeral presence,
  positions, follow state, and change pings travel over this channel — never
  the snapshot, highlight/comment bodies, notes, or tokens. Change pings
  (`highlights-changed`, `comments-changed`) and `guest-removed` trigger a
  `room-state` refetch; the channel key is capability-equivalent to room
  participation while the room is open and expiring with the room. Phase 8b
  private-note RLS/policies are untouched.
- **Required secrets.** `GOOSH_ROOM_TOKEN_SECRET` (guest HMAC) and
  `GOOSH_ROOM_CHANNEL_SECRET` (channel key derivation) are required; missing
  or empty secrets fail closed with `not_configured`.

### Position, follow, and listening model

- Guests/members join with `role` (`host`, `participant`, `viewer`, `guest`),
  `canInteract` (`false` for workspace `viewer`), the snapshot, the channel
  key, and initial highlights/comments (guests get only safe fields and never
  the guest roster or other tokens). `room-state` returns the same bundle plus
  `hostActive`, `followDefault`, `canInteract`, and the host-only guest list;
  `404`/`410` map closed/expired rooms.
- Presence tracks `{ sessionId, role, displayName, color, position: { mode:
  'reading'|'listening', blockId, percent, page? }, following }` on the room
  channel. Colors are existing design tokens, never literals.
- The host client throttles reading-position broadcasts (~200 ms, trailing
  flush) from the visible block/offset in the reader. With **Listen** the host
  reads snapshot blocks sequentially through browser system speech
  (`speechSynthesis`, same engine family as `systemSpeech.ts`) and broadcasts
  `mode: 'listening'` with per-block percent progress; unsupported speech
  shows a clear message and reading-position sharing continues to work.
- New joiners follow when `follow_default` is set. Followers scroll to the
  host’s block/percent with smooth scrolling unless `prefers-reduced-motion`
  is set, display a distinct host/listening highlight, and show “Following
  host” vs “Follow paused — you’re reading on your own.” Manual follower
  scrolling pauses follow and reveals **Resume following**; a **Jump to host**
  action is offered while paused. Reconnecting re-subscribes, re-announces
  position, and refetches `room-state`; when realtime is unavailable the
  session falls back to polling `room-state` every 15 s.

### Highlights, comments, and moderation

- Members (`owner`/`editor`/`commenter`) and guests can create/delete
  highlights (`amber|rose|teal|violet`, quote 1–2,000 chars, optional
  offsets that must match the block text, optional note ≤1,000 chars) and
  comments/replies (body 1–2,000 chars, optional blockId that must exist in
  the snapshot, optional quote ≤1,000 chars, single-level replies enforced in
  the handler and by a database trigger). Viewers get `view_only`.
- Caps: 500 live highlights and 500 live comments per room; 20 highlights/min
  and 10 comments/min per actor; 40 joins/10 min per invite; 240 state
  refreshes/min per actor; all via the service-role `room_actor_check_rate`
  window table plus active-guest (min of room `max_guests` and configured
  max) and room-count caps.
- Attribution is exactly one of `author_user_id` / `author_guest_id` plus a
  denormalized `author_name`; views expose `authorRole` (`host`/`member`/
  `guest`), `isYou`, and `canDelete` instead of raw ids/tokens. Deletion is
  allowed for the author, the host, or a member workspace owner/editor (for
  member-authored rows); it is a soft delete (`deleted_at`) excluded from
  member RLS and state. Comment tombstones keep a deleted root visible as
  `[deleted]` (author hidden) only while live replies remain, and replies to
  deleted or nested parents are rejected. Highlight/comment bodies never
  appear in realtime broadcasts or logs.

### Hosting entitlement, lapse, and exclusions

- Creating a room requires workspace membership with host permission
  (personal workspace owner; shared workspace owner/editor), `has_collab_access`
  for the host (`collab_entitlement_active`, hosted paid tiers incl. grace;
  self-host true), and an active workspace host. Joins, state, reads, and
  writes require the same host entitlement; if it lapses, new joins and
  mutations/reads are denied with `host_inactive`, existing clients show a
  clear paused notice, workspace rooms are hidden from `room-list`, and
  `room-close` still works for cleanup. Free signed-in users can join as
  members/guests; viewers stay read-only. No Paddle/tier changes were made.
- Out of scope: voice/video, recording/transcription of rooms, persistent
  chat history beyond room lifetime, guest accounts, per-document permissions
  beyond workspace roles, custom domains, analytics, Obsidian interop, and
  Flutter.

## Deferred to later Phase 8 slices

Custom domains, analytics, voice/video, hosted publishing of shared notes
(static export only here), semantic/Graph RAG indexing of shared notes,
Obsidian vault interop, and Flutter/Android remain out of scope. Phase 8c
completes Phase 8 multiplayer: shared workspaces, co-edited shared notes, and
live co-reading rooms all reuse the Phase 8a membership/RLS foundation.
