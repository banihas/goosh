# Goosh Cloud Knowledge: sync + server Graph RAG

Cloud Knowledge is the subscription half of Goosh's knowledge workspace. It
extends the optional Supabase sync to the whole workspace and adds server-side
Graph RAG with cited cloud Ask. The free local tier is unchanged: reading,
Markdown notes, links, tags, annotations, local search, local Graph RAG
(`/retrieve` → **On this device**), and offline use work with no account and no
backend.

Cloud features are explicit opt-ins:

- **Account sync** (Goosh Sync or Goosh Ask) keeps workspace metadata,
  Markdown note content, tags, links, bookmarks/highlights/positions,
  collections, and versioned index status in sync across a single user's
  devices.
- **Cloud Graph RAG indexing** (`kg-ingest`) is a separate per-document
  consent from sync. Indexing sends extracted text chunks and anchors (or
  Markdown note source) to the workspace index and the configured AI provider
  so the backend can embed chunks and build the entity/relation graph and
  community summaries. Sync itself never sends those chunks.
- **Cloud retrieval and Ask** (`kg-retrieve`, `kg-ask`) run only when the
  reader explicitly chooses **Cloud Graph RAG** in `/retrieve` or asks a cloud
  question.

Hosted web publishing of selected notes/documents/collections (public,
unlisted, password-protected, or workspace-members-only URLs with
versions/rollback, auto-rebuild on sync changes, and unpublish purge) is part
of the same workspace subscription and is documented separately in
[`publishing.md`](publishing.md).

## Privacy boundary

| Data | Sync (`synced_*`) | Cloud index (`kg_*`) | Local only |
| --- | --- | --- | --- |
| Document format, title, author, tags, page/word count, basename, timestamps | Yes | Indexed metadata + status | — |
| Standalone Markdown note source (`content`) | Yes | Yes, only after per-document consent | — |
| Extracted text chunks + page/chapter/paragraph/block anchors | No | Yes, only after consent | Local retrieval chunks/vectors |
| Original PDF/EPUB/DOCX/HTML/image bytes, covers | No in `synced_*` (covers use `book-covers`; non-Markdown source files use the separate private per-user `book-sources` bucket for device sync) | Never | Extracted local text, figures, and caches |
| Highlights, bookmarks, reading/listening positions, collections, links | Yes (`synced_annotations`, `synced_collections`, `synced_links`) | No | — |
| Entities, relations, evidence, communities, embeddings | No | Derived server-side from opted-in chunks | Local deterministic graph |
| API keys, provider secrets, local filesystem paths, model caches, narration caches, reading queue | Never | Never | Yes |

Server-side secrets (`SUPABASE_SERVICE_ROLE_KEY`, AI provider keys, Paddle
secrets) stay in edge-function env/secrets. Clients never receive them; error
responses and logs never include them.

## Database schema

Two additive migrations follow the existing sync/entitlement/RAG migrations;
old migrations are never edited:

- [`supabase/migrations/20261224000001_cloud_knowledge_workspaces.sql`](../supabase/migrations/20261224000001_cloud_knowledge_workspaces.sql)
  - `workspaces` and `workspace_members` (Phase 6 foundation, extended by
    Phase 8a shared workspaces/roles/invites in
    [`20261226000001_shared_workspaces.sql`](../supabase/migrations/20261226000001_shared_workspaces.sql);
    see [`collaboration.md`](collaboration.md)). Each auth user gets a
    personal workspace via an `auth.users` insert trigger and an idempotent
    `public.ensure_personal_workspace()` RPC; existing users are backfilled.
  - `synced_documents`, `synced_links`, `synced_annotations` (highlights,
    bookmarks, reading/listening positions), `synced_collections`,
    `synced_collection_documents`, and `synced_index_meta`. All are
    workspace-scoped with `updated_at`, `deleted_at` tombstones, membership +
    `has_sync_access()` RLS, `user_id = auth.uid()` write checks, and service
    role admin access.
  - Workspace RLS (Phase 6 baseline; Phase 8a tightens this):
    `workspace_members` writes, shared workspace metadata, invitations, and
    shared access are now owner/host-gated through service-role RPCs as
    described in [`collaboration.md`](collaboration.md). Personal workspaces
    keep their existing per-user sync gating on `synced_*` tables.
- [`supabase/migrations/20261224000002_kg_graph_rag.sql`](../supabase/migrations/20261224000002_kg_graph_rag.sql)
  - `kg_documents`, `kg_chunks` (tsvector GIN + `vector(1536)` HNSW aligned with
    `GOOSH_EMBEDDING_DIM`; changing dimensions requires a new migration),
    `kg_entities` (aliases + canonical merge), `kg_relations`, `kg_entity_mentions`,
    `kg_evidence`, `kg_communities`, `kg_community_members`, `kg_index_meta`,
    `kg_usage`, and `kg_rate_limits`.
  - RPCs: `kg_hybrid_candidates_for_user` / `kg_hybrid_candidates` (safe
    `plainto_tsquery` lexical + pgvector + 1–2 hop graph evidence + community
    summaries, scoped to enabled documents in a workspace; client wrapper uses
    `auth.uid()` only), `kg_community_summaries_for_user` /
    `kg_community_summaries`, service-role-only `kg_consume_question`,
    `kg_note_retrieval`, `kg_note_ingestion`, `kg_check_rate`,
    `kg_prune_workspace`, and `kg_remove_document`.
  - RLS: workspace members with `has_ask_access()` can read opted-in KG rows;
    clients have SELECT-only grants and no write policies. In self-hosted mode
    (`hosted_mode = false`) direct client reads stay closed exactly like
    `rag_documents`; the edge functions access KG rows with the service role
    when `GOOSH_RAG_ALLOW_SELF_HOSTED=true`.
  - Deletion/retention hooks: `kg_documents` delete cascades chunks/embeddings,
    mentions, and evidence and prunes orphan entities/relations/community
    members and refreshes `kg_index_meta`. Tombstoning or deleting
    `synced_documents` removes the matching cloud document. Account deletion
    cascades through `auth.users` → `workspaces`/`kg_*`. The 30-day
    `purge_expired_sync_data()` also removes workspace-scoped sync rows, KG
    rows, usage, and rate limits for lapsed hosted accounts; self-hosted mode
    remains a no-op.

## Edge functions and API

All endpoints are `POST` JSON under `https://<project-ref>.supabase.co/functions/v1`
(hosted) or the self-hosted functions URL. Each call requires
`Authorization: Bearer <Supabase user access token>`, authenticates the user
via `/auth/v1/user`, requires an active `ask` entitlement when hosted (or
`GOOSH_RAG_ALLOW_SELF_HOSTED=true` when `hosted_mode = false`), validates
`workspaceId` membership, and enforces fixed-window rate limits. Errors return
`{"error":"<code>"}` with the same shape as the RAG endpoints; `quota_exceeded`
also includes `usage`. See [`supabase/functions/.env.example`](../supabase/functions/.env.example)
for every placeholder variable.

### `POST /kg-ingest`

- `{"action":"status","workspaceId":"..."}` → workspace index metadata,
  per-document status/consent/chunk counts, and monthly usage.
- `{"action":"index","consent":true,"workspaceId":"...","documentHash":"...","format":"markdown|pdf|epub|html|docx|text|image","title":"...","author":"...","tags":["..."],"contentHash":"...","content":"optional Markdown source","chunks":[{chunkIndex,content,contentHash?,tokenCount?,pageStart?,pageEnd?,chapterId?,chapterTitle?,paragraphId?,blockId?,section?}],"totalChunks":N,"reset":true,"final":true}`
  - Validates document hash/format/chunks/limits and requires `consent: true`.
  - Idempotent by `contentHash` for an already-indexed enabled document;
    changed hashes re-index.
  - Uses configured embeddings (or deterministic local fallback when no
    provider is configured; provider failures leave existing indexed rows
    untouched), extracts entities/relations with the configured LLM plus a
    deterministic fallback, canonicalizes aliases against existing workspace
    entities, writes bounded mentions/relation evidence, runs deterministic
    community detection with bounded LLM/deterministic summaries, prunes
    orphans, and updates `kg_index_meta` + `synced_index_meta`.
- `{"action":"delete","workspaceId":"...","documentHash":"..."}` → removes the
  cloud document/consent and cascades chunks/embeddings, then prunes orphan
  graph/communities and refreshes metadata.

Only extracted text/chunks (plus Markdown source and metadata) are accepted;
there is no original-file field.

### `POST /kg-retrieve`

`{"workspaceId":"...","query":"...","mode":"local|global|auto","limit":10,"filters":{"format":"...","tag":"...","documentHashes":["..."]},"rerank":true}`

Generates lexical, vector, entity/relation graph, and (in global/auto mode)
community-summary candidates through the SQL RPC, applies configurable weighted
Reciprocal Rank Fusion and per-document/context caps, then runs the optional
reranker provider with deterministic local fallback. Returns sanitized ranked
passages with `snippet`, anchors/deep links, per-signal ranks/scores, related
entities/relations/communities, graph paths, capability flags, warnings,
workspace index metadata, usage, and timings. Provider outages degrade to
available signals with warnings instead of failing retrieval.

### `POST /kg-ask`

`{"workspaceId":"...","question":"...","mode":"local|global|auto","filters":{...}}`

Retrieves the same context server-side, builds a context-only prompt, calls the
configured chat provider, validates `[n]` citations against the supplied
excerpts (unknown markers stay literal), and returns the answer + mapped
citations with local deep-link anchors. No matching context or ungrounded
output returns a refusal without consuming quota. Grounded answers consume one
question atomically through `kg_consume_question`; exhausted quota returns `429
{"error":"quota_exceeded","usage":{...}}`. Rate limits and provider timeout/error
codes match the Ask endpoint conventions (`rate_limited`, `provider_not_configured`,
`provider_error`, `provider_timeout`, `storage_error`, `ask_required`,
`workspace_forbidden`, `unauthorized`).

## Configuration (edge-function env/secrets)

Existing `GOOSH_AI_*`, `GOOSH_EMBEDDING_*`, `GOOSH_CHAT_*`,
`GOOSH_ASK_MONTHLY_QUOTA`, `GOOSH_RAG_ALLOW_SELF_HOSTED`, `GOOSH_AI_TIMEOUT_MS`
and RAG limit variables apply. Cloud Graph RAG adds placeholders in
`supabase/functions/.env.example`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `GOOSH_KG_EXTRACTION_MODEL` | `GOOSH_CHAT_MODEL` | Entity/relation extraction model |
| `GOOSH_KG_COMMUNITY_MODEL` | `GOOSH_CHAT_MODEL` | Community summary model |
| `GOOSH_KG_RERANK_MODEL` | unset (disabled) | Optional reranker model |
| `GOOSH_KG_RERANK_BASE_URL` / `GOOSH_KG_RERANK_API_KEY` | `GOOSH_AI_BASE_URL` / `GOOSH_AI_API_KEY` | Optional separate reranker provider |
| `GOOSH_KG_MONTHLY_QUESTION_QUOTA` | `GOOSH_ASK_MONTHLY_QUOTA` (500) | Cloud Ask questions per user/workspace/month |
| `GOOSH_KG_MAX_ENTITIES` / `_MAX_RELATIONS` / `_MAX_EVIDENCE` / `_MAX_COMMUNITIES` | 80 / 120 / 240 / 24 | Extraction and graph caps |
| `GOOSH_KG_MAX_COMMUNITY_SUMMARY_CHARS` | 1200 | Summary cap |
| `GOOSH_KG_MAX_CONTEXT_TOKENS` | `GOOSH_RAG_MAX_CONTEXT_TOKENS` (2500) | Ask context budget |
| `GOOSH_KG_MAX_PER_DOCUMENT` | 3 | Per-document result cap |
| `GOOSH_KG_RRF_K` / `GOOSH_KG_RRF_LEXICAL` / `_VECTOR` / `_GRAPH` / `_COMMUNITY` | 60 / 1 / 1 / 0.85 / 0.6 | Weighted RRF |
| `GOOSH_KG_RERANK_TOP_N` | 12 | Candidates sent to reranker |
| `GOOSH_KG_INGEST_RATE_LIMIT` / `_WINDOW_SECONDS` | 20 / 60 | Ingest rate limit |
| `GOOSH_KG_RETRIEVE_RATE_LIMIT` / `_WINDOW_SECONDS` | 60 / 60 | Retrieve rate limit |
| `GOOSH_KG_ASK_RATE_LIMIT` / `_WINDOW_SECONDS` | 20 / 60 | Ask rate limit |
| `GOOSH_KG_REMOVE_RATE_LIMIT` / `_WINDOW_SECONDS` | 20 / 60 | Remove rate limit |

No keys are committed. `embeddings` vector dimension defaults to 1536; a
different embedding model dimension needs a new migration altering
`kg_chunks.embedding` and casts in the KG RPCs, plus `GOOSH_EMBEDDING_DIM`.

## Web client

- **`/retrieve` mode switch:** **On this device** remains the default and is
  fully local/offline. **Cloud Graph RAG (subscription)** (shown for configured
  backends) requires a signed-in Ask entitlement on hosted builds, or
  `VITE_GOOSH_ASK_ENABLED=true` + `GOOSH_RAG_ALLOW_SELF_HOSTED=true` on
  self-hosted builds. Unconfigured, signed-out, unentitled, offline, and
  provider/quota/rate errors show plain-language fallbacks with a one-click
  return to local retrieval; local results are never blocked by cloud state.
- **Cloud retrieval UI:** local-vs-global mode, format/tag/collection filters
  mapped to cloud document hashes where needed, ranked cloud passages with
  signal ranks, related entities/relations/communities, expandable graph paths,
  index version/status/counts, quota usage, and cited cloud Ask with clickable
  `[n]` citations. Unknown citation numbers remain literal. Documents without
  local source bytes (metadata-only PDFs or cloud-only docs) are labelled
  **Metadata only** / **Not on this device** instead of rendering broken
  reader/note links.
- **Explicit consent/index controls:** `CloudIndexPanel` (used on Ask and in
  cloud retrieval) lists every format and note with status
  (not indexed/queued/indexing/indexed/error), consent dialog, per-document
  Index/Re-index/Retry/Remove controls, and workspace index status. Removing
  deletes the document's cloud chunks, embeddings, and derived graph evidence.
- **Sync settings:** surfaces workspace id, last sync knowledge counts, and
  the shared cloud index summary. Single-user cross-device sync uses
  last-writer-wins with dirty flags/updated_at/tombstones (documents, links,
  annotations, collections); no CRDT/co-editing or invites yet (later phases).
  Original file bytes, extracted text/embeddings, narration caches, reading
  queue, and API keys never enter sync payloads.

## Self-hosted parity

1. Apply all migrations in order (existing three + the two new migrations).
2. Deploy `rag-*` and `kg-ingest kg-retrieve kg-ask` with
   `supabase functions deploy kg-ingest kg-retrieve kg-ask` (JWT verification
   stays on; functions authenticate users themselves).
3. Set `GOOSH_AI_*` and any `GOOSH_KG_*` provider/limit variables in function
   secrets, plus `GOOSH_RAG_ALLOW_SELF_HOSTED=true`; keep
   `billing_settings.hosted_mode = false` for free self-hosted sync.
4. Build the web app with `VITE_GOOSH_ASK_ENABLED=true` (and `VITE_GOOSH_HOSTED`
   false/unset) so the cloud mode and consent UI light up against your backend.
   Direct client table reads for `kg_*` remain closed in self-hosted mode; all
   reads/writes go through the authenticated edge functions and their service
   role.

## Verification

```sh
supabase db reset --no-seed --workdir <worktree>
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/rag.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/kg.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/publications.sql
pnpm -C apps/web exec vitest run src/test/kgFunctions.test.ts src/test/cloudKnowledge.test.ts src/test/cloudKnowledgeUi.test.tsx src/test/syncKnowledge.test.ts src/test/publishFunctions.test.ts src/test/hostedPublish.test.ts src/test/publishHostedUi.test.tsx
pnpm -C apps/web typecheck && pnpm -C apps/web test && pnpm -C apps/web build
scripts/secret-scan.sh
```

`supabase/tests/kg.sql` runs in a transaction and rolls back. It proves
workspace auto-provision/idempotence, membership and entitlement gating
(free/sync/ask/past-due grace/expired/cancelled/self-host), cross-workspace
isolation for direct reads and RPCs, lexical+vector+graph+community ranking
with safe query input, consent/removal/prune/tombstone/disabled-document
behavior, service-role quota/rate RPC permissions, retention purge, account
cascade deletion, and client write blocking. `kgFunctions.test.ts` exercises
the edge handlers with injected mock fetch/provider gateways (no network).
