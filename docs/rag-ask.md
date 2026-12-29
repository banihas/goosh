# Goosh Ask (RAG): search and cited answers

Goosh Ask is the paid hosted tier (`ask`, $9.99/month or $99/year) that adds
library-wide semantic search and grounded, cited answers on top of Goosh Sync.
It is built on the same open-source schema and edge functions as the rest of
Goosh Cloud, and self-hosters can run the same backend with their own
OpenAI-compatible AI provider key.

The design rule is simple: **Ask content leaves the device only when a paying
user (or an opted-in self-host user) explicitly indexes a book.** Ask uploads
nothing at import, sync, or sign-in time; optional cloud sync separately
uploads non-Markdown source files to its private per-user bucket when a user
signs in. Ask never uploads source files: the client extracts chapter text on
device and sends only opted-in chunk text.

- Hosted operator setup: this guide plus
  [`hosted-cloud.md`](hosted-cloud.md)
- Self-hosting: [`self-hosting.md`](self-hosting.md) and
  [`self-hosting.md#7-self-hosting-goosh-ask-rag`](self-hosting.md#7-self-hosting-goosh-ask-rag)
- Schema: [`supabase/migrations/20261222000001_rag_ask.sql`](../supabase/migrations/20261222000001_rag_ask.sql)
- Tests: [`apps/web/src/test/rag.test.ts`](../apps/web/src/test/rag.test.ts),
  [`supabase/tests/rag.sql`](../supabase/tests/rag.sql)
- Cloud knowledge sync + stronger server Graph RAG (workspaces, synced
  notes/links/annotations, `kg-ingest`/`kg-retrieve`/`kg-ask`, community
  summaries, optional reranker, consent/indexing UI): [`cloud-knowledge.md`](cloud-knowledge.md)

## 1. Plans, quota, and cost controls

| Plan | Price | Ask included? | Monthly question quota (default) |
| --- | --- | --- | --- |
| Free / self-host | $0 | Hosted Ask: no. Self-hosted Ask: yes, when the operator enables it and pays their own AI provider. | Self-host: `GOOSH_ASK_MONTHLY_QUOTA` (default `500`) |
| Goosh Sync | $3.99/month or $39/year | No (Sync features only) | — |
| Goosh Ask | $9.99/month or $99/year | Yes: everything in Sync plus library-wide search/ask with citations. | **500 grounded questions per user per UTC calendar month** |

- The quota is enforced server-side by `rag-ask` using `rag_usage` and the
  atomic `public.rag_consume_question(p_user_id, p_period_start, p_quota)`
  function. Override it with `GOOSH_ASK_MONTHLY_QUOTA` in the edge-function env.
- The billing period starts on the 1st of each UTC month (`period_start date`).
- Search (`rag-query`) does not consume questions. Refusals (no context or
  ungrounded model output) and provider errors do not consume questions. A
  grounded answer consumes exactly one question at the end of the response, so
  a failed provider call never costs a question.
- Per-user rate limits are enforced in `rag_rate_limits` through
  `public.rag_check_rate`: defaults are 20 ingest calls/minute, 60 searches/minute,
  and 20 ask calls/minute (all overridable).
- Cost-control limits (defaults, overridable in env): 500 chunks per request,
  4,000 characters per chunk, 1 MB request body, 500-character queries,
  2,000-character questions, embedding batches of 64, top 12 retrieved chunks,
  and a 2,500-token context budget for the chat model. The client batches a
  large book into 100-chunk requests.
- Customer data is isolated by `auth.users` keys and RLS; the AI provider sees
  only the question/search text and the retrieved or indexed excerpts needed for
  that request. Choose a provider and model whose retention terms match your
  published privacy policy.

## 2. Data flow and privacy

**What leaves the device (only after explicit opt-in):**

1. When the reader clicks **Index for Ask** and confirms the consent dialog
   ("This sends text of this book to the AI provider…"), the web client reads
   the book's already-extracted chapters from local storage, chunks paragraphs
   with page/chapter/paragraph anchors, and sends chunk text to `rag-ingest`.
2. `rag-ingest` sends chunk text to the configured OpenAI-compatible
   **embeddings** provider and stores the returned vectors plus chunk text and
   anchors in `rag_chunks` (with a document status row in `rag_documents`).
3. Searching (`rag-query`) sends the search query to the backend (and to the
   embeddings provider when configured); the backend returns ranked snippets.
4. Asking (`rag-ask`) sends the question to the backend; the backend embeds it,
   retrieves the top chunks within the token budget, sends those excerpts plus
   the question to the configured **chat** provider, validates that the answer
   cites at least one retrieved excerpt, and returns the answer, citations, and
   reader deep-link anchors.

**What never leaves the device via Ask:** PDF files, full books for unindexed
books, highlights, notes, bookmarks, collections, reading queue, listening
positions, narration caches, local settings, and API keys. Ask does not upload
PDFs; a deleted or unindexed book has no server chunks.

**Server storage:** `rag_documents` (one opted-in document per user/book),
`rag_chunks` (text, token count, page/section/anchor metadata, 1536-dim
embedding, content hash), `rag_usage` (per-user monthly question/ingestion
counts), and `rag_rate_limits` (short-lived fixed-window counters). No raw PDFs
or original files are stored in RAG tables; cloud sync source files live only
in the separate private `book-sources` bucket.

**Consent:** the client requires a confirmation dialog before indexing any
book, and `rag-ingest` rejects index requests that do not include
`"consent": true`. Removing a book from Ask calls `rag-ingest` with
`"action": "delete"`; deleting a book locally triggers the same call when it
was opted in.

## 3. Entitlement, RLS, and retention

- All three edge functions authenticate the caller's Supabase access token via
  `/auth/v1/user`. They never trust a user id from the request body.
- Hosted mode (`billing_settings.hosted_mode = true`): the edge functions look
  up the caller's `user_entitlements` row and require `tier = 'ask'` with
  `active`/`trialing` status (or `past_due` inside `grace_until`), matching
  `has_ask_access()`. Sync-only, free, cancelled, and expired accounts get
  `403 {"error":"ask_required"}`.
- Self-hosted mode (`hosted_mode = false`): edge functions allow authenticated
  callers only when `GOOSH_RAG_ALLOW_SELF_HOSTED=true`. RLS still requires
  `has_ask_access()` (hosted-only), so direct client table reads stay closed;
  the edge functions use the service role for reads/writes.
- RLS on every RAG table:
  - `rag_documents`: authenticated `select` only for `user_id = auth.uid()`,
    `enabled = true`, and `public.has_ask_access()`.
  - `rag_chunks`: same owner + `has_ask_access()` gate, plus the parent
    document must be `enabled`.
  - `rag_usage`: own row only, while `has_ask_access()`.
  - `rag_rate_limits`: RLS enabled with no client grants or policies.
  - Clients have **no** insert/update/delete grants on any RAG table; only
    `service_role` writes.
- `rag_search_chunks` is `security invoker`; authenticated direct callers are
  filtered to `auth.uid()` regardless of any `p_user_id` argument. Service-role
  callers (edge functions) pass the authenticated `p_user_id`.
- Losing Ask entitlement makes all RAG rows unreadable immediately (RLS and
  edge-function gates), while rows are retained for the 30-day retention window
  so renewal does not require re-indexing. `purge_expired_sync_data()` now also
  deletes `rag_chunks`, `rag_documents`, `rag_usage`, and `rag_rate_limits` for
  lapsed accounts past the window.
- Synced book deletion/tombstone triggers remove the matching RAG document
  (chunks cascade). Account deletion removes `auth.users`, cascading all RAG
  rows through foreign keys.

## 4. Edge function API boundary

Base URL on hosted Supabase:
`https://<project-ref>.supabase.co/functions/v1`. Self-hosted: your project's
functions URL. All endpoints are `POST`, accept/return JSON, require
`Authorization: Bearer <Supabase user access token>`, and return CORS headers
for browser clients. Provider keys and the service-role key never appear in
requests or responses.

Error bodies are `{"error": "<code>"}`. Codes:

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_payload`, `invalid_action`, `invalid_book_id`, `consent_required`, `missing_chunks`, `invalid_chunks`, `chunk_too_large`, `too_many_chunks`, `invalid_total_chunks`, `invalid_query`, `invalid_question`, `invalid_book_ids` | Validation failure |
| 401 | `unauthorized` | Missing/invalid Supabase JWT |
| 403 | `ask_required` | No active Ask entitlement (hosted) or self-host Ask disabled |
| 413 | `payload_too_large` | Request body over `GOOSH_RAG_MAX_BODY_BYTES` |
| 429 | `rate_limited` | Per-user fixed-window rate limit exceeded |
| 429 | `quota_exceeded` | Monthly question quota exhausted (includes `usage`) |
| 500 | `storage_error` | Backend database/storage failure |
| 502 | `provider_error` | AI provider returned an error or malformed data |
| 503 | `provider_not_configured` | Missing `GOOSH_AI_API_KEY` (or chat/embedding model) |
| 504 | `provider_timeout` | AI provider timed out (`GOOSH_AI_TIMEOUT_MS`) |

### `POST /rag-ingest`

Index one book, or delete its index.

**Index with client chunks** (how the web client calls it; first batch of a
book sets `reset: true` and only the last batch sets `final: true`; default
`final` is `true`, default `reset` is `false`):

```json
{
  "action": "index",
  "consent": true,
  "bookId": "bk_abc123",
  "bookHash": "content-hash-of-pdf",
  "title": "The Quiet Page",
  "contentHash": "overall-plan-hash",
  "totalChunks": 120,
  "reset": true,
  "final": false,
  "chunks": [
    {
      "chunkIndex": 0,
      "content": "Extracted chapter text...",
      "contentHash": "sha256-of-content",
      "tokenCount": 280,
      "pageStart": 12,
      "pageEnd": 13,
      "chapterId": "ch_1",
      "chapterTitle": "Light on paper",
      "paragraphId": "p_4",
      "section": "Light on paper"
    }
  ]
}
```

**Index plain text** (small API clients/tests; server chunks on boundaries):

```json
{
  "action": "index",
  "consent": true,
  "bookId": "bk_abc123",
  "title": "Imported notes",
  "text": "Long plain text..."
}
```

Response (`status` is `indexed` or `indexing`):

```json
{
  "ok": true,
  "status": "indexed",
  "bookId": "bk_abc123",
  "chunkCount": 120,
  "embeddedChunks": 20,
  "skipped": false,
  "indexedAt": "2026-12-21T12:00:00.000Z"
}
```

- Idempotent by content hash: if the stored document has the same
  `contentHash`, book hash, and `chunkCount` and is already indexed, the call
  returns `{"skipped": true, "embeddedChunks": 0}` without embedding.
- Within a batch, chunk hashes already stored for the book skip re-embedding.
- Embeddings are requested from `${GOOSH_AI_BASE_URL}/embeddings` in batches; all
  embedding calls happen before any chunk deletion/upsert, so provider failures
  leave the previous index intact.
- `reset: true` replaces the book's chunks after embeddings succeed (used for
  the first batch of a fresh index or retry).

**Delete:**

```json
{ "action": "delete", "bookId": "bk_abc123" }
```

Response: `{"ok": true, "status": "deleted", "bookId": "bk_abc123"}`. Deletes
the chunks and the document row for that user/book.

### `POST /rag-query`

Hybrid semantic + keyword search over the caller's enabled documents.

```json
{ "query": "light across the margin", "bookIds": ["bk_abc123"], "limit": 8 }
```

`bookIds` and `limit` are optional (`limit` 1–20, default 8). Response:

```json
{
  "ok": true,
  "query": "light across the margin",
  "results": [
    {
      "chunkId": "uuid",
      "bookId": "bk_abc123",
      "bookHash": "content-hash-of-pdf",
      "title": "The Quiet Page",
      "chapterId": "ch_1",
      "chapterTitle": "Light on paper",
      "paragraphId": "p_4",
      "pageStart": 12,
      "pageEnd": 13,
      "section": "Light on paper",
      "snippet": "…morning light lay across the margin…",
      "score": 0.84,
      "vectorScore": 0.91,
      "keywordScore": 0.42,
      "anchor": {
        "bookId": "bk_abc123",
        "chapterId": "ch_1",
        "paragraphId": "p_4",
        "page": 12
      },
      "url": "/reader/bk_abc123?chapter=ch_1&paragraph=p_4"
    }
  ],
  "usage": { "used": 12, "limit": 500, "remaining": 488, "periodStart": "2026-12-01" }
}
```

Ranking is computed by `public.rag_search_chunks`: 75% cosine similarity
(pgvector HNSW), 25% PostgreSQL full-text rank (`plainto_tsquery`), plus a
phrase-match boost. If no embedding provider is configured, search degrades to
keyword-only with `p_query_embedding = null`. Usage only (no query/embedding):

```json
{ "usageOnly": true }
```

Response: `{"ok": true, "usage": {"used": 12, "limit": 500, "remaining": 488, "periodStart": "2026-12-01"}}`.

### `POST /rag-ask`

```json
{ "question": "What does the book say about morning light?", "bookIds": ["bk_abc123"] }
```

Response (grounded):

```json
{
  "ok": true,
  "answer": "Morning light lay across the margin [1].",
  "grounded": true,
  "refusal": false,
  "citations": [
    {
      "number": 1,
      "label": "\"The Quiet Page\" — Light on paper, p. 12",
      "bookId": "bk_abc123",
      "bookHash": "content-hash-of-pdf",
      "title": "The Quiet Page",
      "chapterId": "ch_1",
      "chapterTitle": "Light on paper",
      "paragraphId": "p_4",
      "page": 12,
      "section": "Light on paper",
      "anchor": { "bookId": "bk_abc123", "chapterId": "ch_1", "paragraphId": "p_4", "page": 12 },
      "url": "/reader/bk_abc123?chapter=ch_1&paragraph=p_4"
    }
  ],
  "usage": { "used": 13, "limit": 500, "remaining": 487, "periodStart": "2026-12-01" }
}
```

- The chat model receives a system prompt that requires answers **only** from
  numbered excerpts (with page/section labels) and inline `[n]` markers.
- No retrieved context → `200` with `grounded: false`, `refusal: true`,
  `reason: "no_context"`, `citations: []`, and the refusal message; the model is
  not called and no quota is consumed.
- Model output without a valid citation to a retrieved excerpt → `200` with
  `grounded: false`, `refusal: true`, `reason: "ungrounded"` and the same
  refusal message; this prevents ungrounded general chat from reaching the
  reader, and no quota is consumed.
- Quota is peeked before the provider calls and consumed atomically after a
  grounded answer. A concurrent quota race returns
  `429 {"error":"quota_exceeded","usage":{...}}` without returning the answer.
- The client turns citation markers into clickable links and opens
  `/reader/<bookId>?chapter=<chapterId>&paragraph=<paragraphId>`, which the
  reader already supports for deep links.

## 5. Provider configuration

All provider settings are server-side edge-function secrets/env; never put them
in `VITE_*` client variables or commit them. Copy placeholders from
[`supabase/functions/.env.example`](../supabase/functions/.env.example).

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `GOOSH_AI_BASE_URL` (or `OPENAI_BASE_URL`) | No | `https://api.openai.com/v1` | OpenAI-compatible API base for chat and embeddings |
| `GOOSH_AI_API_KEY` (or `OPENAI_API_KEY`) | For Ask | — | Server-only provider API key |
| `GOOSH_EMBEDDING_MODEL` | No | `text-embedding-3-small` | Embeddings model id |
| `GOOSH_CHAT_MODEL` | No | `gpt-4o-mini` | Chat model id |
| `GOOSH_EMBEDDING_DIM` | No | `1536` | Must match the `rag_chunks.embedding` vector dimension |
| `GOOSH_ASK_MONTHLY_QUOTA` | No | `500` | Grounded questions per user per UTC month |
| `GOOSH_RAG_ALLOW_SELF_HOSTED` | No | `false` | Allow authenticated Ask on `hosted_mode = false` deployments |
| `GOOSH_RAG_MAX_CHUNKS` | No | `500` | Max chunks per ingest request (and per book) |
| `GOOSH_RAG_MAX_CHUNK_CHARS` | No | `4000` | Max characters per chunk |
| `GOOSH_RAG_MAX_BODY_BYTES` | No | `1000000` | Max request body bytes |
| `GOOSH_RAG_MAX_QUERY_CHARS` | No | `500` | Max search query length |
| `GOOSH_RAG_MAX_QUESTION_CHARS` | No | `2000` | Max ask question length |
| `GOOSH_RAG_EMBED_BATCH` | No | `64` | Embedding inputs per provider call |
| `GOOSH_RAG_RETRIEVAL_LIMIT` | No | `12` | Top chunks retrieved for ask |
| `GOOSH_RAG_MAX_CONTEXT_TOKENS` | No | `2500` | Retrieved excerpt token budget |
| `GOOSH_RAG_INGEST_RATE_LIMIT` / `_WINDOW_SECONDS` | No | `20` / `60` | Ingest rate limit per user/window |
| `GOOSH_RAG_QUERY_RATE_LIMIT` / `_WINDOW_SECONDS` | No | `60` / `60` | Search rate limit |
| `GOOSH_RAG_ASK_RATE_LIMIT` / `_WINDOW_SECONDS` | No | `20` / `60` | Ask rate limit |
| `GOOSH_AI_TIMEOUT_MS` | No | `30000` | Provider request timeout |

If you change embedding models with a different dimension, alter the
`rag_chunks.embedding` column (and the casts in `rag_search_chunks`) to the new
dimension in a new migration and set `GOOSH_EMBEDDING_DIM` to match. OpenAI,
Azure OpenAI-compatible gateways, OpenRouter, local llama.cpp/vLLM/Ollama
OpenAI-compatible servers all work when they implement `POST /embeddings` and
`POST /chat/completions`.

The captain/operator creates the production AI provider account and key later;
the repository ships placeholders and local mock tests so everything verifies
without production credentials.

## 6. Web client behavior

- **Ask entry:** sidebar and command palette show **Ask** when Supabase is
  configured on a hosted build (`VITE_GOOSH_HOSTED=true`) or a self-hosted
  build with `VITE_GOOSH_ASK_ENABLED=true`. Pure local builds are unchanged.
  Ask also hosts the Cloud Graph RAG consent/indexing panel
  (`CloudIndexPanel`); `/retrieve` offers **On this device** vs **Cloud Graph
  RAG (subscription)** with cited cloud answers. See
  [`cloud-knowledge.md`](cloud-knowledge.md).
- **Entitlement:** hosted Ask requires a signed-in account with `ask_enabled`;
  otherwise the Ask page shows a graceful upgrade prompt linking to Account &
  Billing. Self-hosted Ask requires `VITE_GOOSH_ASK_ENABLED=true` on the client
  and `GOOSH_RAG_ALLOW_SELF_HOSTED=true` on the functions.
- **Indexing controls:** Ask lists local books with status (Not indexed /
  Queued / Indexing / Indexed + chunk count + date / Error) and explicit
  per-book consent dialog ("This sends text of this book to the AI provider…").
  Remove from Ask deletes chunks; deleting a local book also removes its index
  when it was opted in.
- **Search/Ask:** ranked snippets with book/page/section links, and cited
  answers with clickable inline `[n]` markers and a Sources list that jumps
  back to the reader's chapter/paragraph/page. Quota usage is shown and
  refreshed from the backend.
- **Account & Billing:** the Goosh Ask card is now purchasable (monthly/annual)
  and displays "Current plan" when active. The hosted operator must set
  `PADDLE_ASK_CHECKOUT_ENABLED=true` in the edge-function env.

### Frozen Flutter sources

The Flutter/Android client is frozen and out of current scope. Ask is wired in
the supported browser and desktop client only. The JSON endpoints in section 4
remain client-agnostic if a future surface is ever revived.

## 7. Self-hosted deployment

See the step-by-step section in
[`self-hosting.md#7-self-hosting-goosh-ask-rag`](self-hosting.md#7-self-hosting-goosh-ask-rag).
In short:

1. Apply all three migrations (pgvector is enabled by `20261222000001_rag_ask.sql`).
2. Deploy `rag-ingest`, `rag-query`, and `rag-ask` with `supabase functions deploy`.
3. Set `GOOSH_AI_BASE_URL`, `GOOSH_AI_API_KEY`, models, and
   `GOOSH_RAG_ALLOW_SELF_HOSTED=true` in function secrets; keep
   `billing_settings.hosted_mode = false` for free self-hosted sync.
4. Build the web client with `VITE_GOOSH_ASK_ENABLED=true` and point it at your
   Supabase URL/anon key. Never expose the service-role or provider keys.
5. Optional: enable the rate/quota/retention settings above and schedule
   `select public.purge_expired_sync_data();` if you later enable billing.

## 8. Local verification

```sh
pnpm install --frozen-lockfile
pnpm -C apps/web typecheck
pnpm -C apps/web test          # includes apps/web/src/test/rag.test.ts mock provider tests
pnpm -C apps/web build

# SQL/RLS/pgvector/quota/deletion tests (Docker + Supabase CLI)
supabase start
supabase db reset --no-seed
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rag.sql

scripts/secret-scan.sh
```

For a local functions check with a mock OpenAI-compatible server:

```sh
supabase functions serve rag-ingest rag-query rag-ask \
  --env-file supabase/functions/.env
```

Point `GOOSH_AI_BASE_URL` at a local mock that implements `/embeddings` and
`/chat/completions`, insert an `ask` entitlement row for your test user (with
`hosted_mode = true`) or set `GOOSH_RAG_ALLOW_SELF_HOSTED=true`, then call the
three functions with the user's Supabase JWT. An end-to-end run against local
Supabase with a small mock OpenAI-compatible server exercises ingest (with
idempotent skip), hybrid search, cited ask, delete/refusal, quota usage, and
account-deletion cascade without any production keys.
