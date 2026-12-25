# Goosh shared workspaces (Phase 8a)

Shared workspaces are the permission and membership foundation for Goosh
collaboration: a cloud-subscription host (or any authenticated user on a
self-hosted backend) can create a shared workspace, invite people by expiring
single-use links with a role, manage members and roles, and let invited
accounts join even on the free tier.

This first Phase 8 slice deliberately ships **membership and permissions
only**. Shared-note co-editing (Yjs CRDT), comments, materialized shared
notes/search, and live co-reading rooms are the next Phase 8 tasks and are not
part of this schema or UI. Personal libraries, sync, Goosh Ask / Cloud Graph
RAG, hosted publishing, and local-only use are unchanged.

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
| Read shared content (next Phase 8 slice) | Yes | Yes | Yes | Yes |
| Edit shared notes/content (next slice) | Yes | Yes | No | No |
| Comment on shared notes (next slice) | Yes | Yes | Yes | No |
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

## Deferred to the next Phase 8 tasks

Yjs shared-note co-editing, comments, materialized shared notes/search,
co-reading rooms and anonymous guest links, custom domains, analytics,
Obsidian interop, and Flutter are intentionally out of scope here. The role
helpers (`is_workspace_editor`, `is_workspace_commenter`) and membership/RLS
foundation are ready for those slices to consume.
