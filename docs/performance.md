# Performance and 10k-document scale

This document records the Phase 9c scale benchmark, the measured targets, the
fixes that came out of it, and the remaining limits. All work runs locally on
deterministic synthetic data; no user content leaves the machine and there is
no telemetry.

## Reproduce

Web / shared UI (fake-indexeddb + jsdom, 10,000 documents):

```sh
pnpm -C apps/web benchmark:scale -- \
  --docs 10000 \
  --out /path/to/benchmark.json
# add --enforce to fail on any target miss
```

The harness lives in `apps/web/src/bench/scale.bench.ts`, is run through
`apps/web/scripts/benchmark-scale.mjs` with
`apps/web/vitest.bench.config.mjs` (so the regular test suite stays fast), and
generates a mixed corpus:

- 7,500 Markdown notes with 3 paragraphs, tags and `[[wikilinks]]`
- 1,900 imported text/HTML documents with stored chapters/paragraphs
- 600 PDF-like documents with chapters plus a 32 KiB simulated original-byte
  buffer each
- 20 collections and collection memberships

Desktop SQLite FTS5 (Rust release build, in-memory SQLite):

```sh
cargo test --manifest-path Cargo.toml -p goosh-desktop --release \
  benchmark_fts5_10k -- --ignored --nocapture
```

The ignored test in `apps/desktop/src-tauri/src/db.rs` seeds the same corpus
shape into `documents`/`chapters`, times `search_rebuild_index`, 40 queries and
one incremental `search_index_document`, and prints
`GOOSH_DESKTOP_FTS_BENCHMARK {...}`.

## Host and methodology notes

- Host for the recorded runs: macOS 15.5 arm64 (darwin 25.5.0), Apple M1 Pro,
  10 CPUs, 16 GiB RAM, Node 22.23.1, pnpm 12.3.4.
- Web numbers are **in-process** fake-indexeddb + jsdom. They exclude real disk
  I/O and browser paint/compositor cost; they capture JS, structured data,
  React render work, and IndexedDB transaction/request overhead as modeled by
  fake-indexeddb. `cold` is the first read after seeding, `warm` is subsequent
  reads.
- `noteSave` measures source write + warm search index update (a conservative
  saved-note pipeline). In the app, note saving awaits the source write and
  refreshes search, knowledge graph and retrieval indexes in the background;
  live Chrome measured the post-edit save pipeline at 49 ms (plus the 600 ms
  autosave debounce before the save starts). Background incremental timings are
  reported separately.
- Raw JSON evidence: `/Users/Banihas/firstmate/data/goosh-scale-a11y/benchmark-before.json`
  and `benchmark-after.json`. Desktop output: `desktop-fts5.txt` and
  `desktop-fts5-after.txt`.

## Targets and results

Targets for the 10k corpus on the reference host (set before the after run;
not lowered to fit):

| Metric | Target | Before | After | Pass |
| --- | --- | --- | --- | --- |
| Metadata listing (`listDocumentMetadata`) cold | ≤ 500 ms | 45.2 ms (`listDocuments`, full records) | 80.68 ms | ✅ |
| Metadata listing warm p95 | ≤ 500 ms | 52.27 ms (full records) | 45.16 ms | ✅ |
| Library first render (jsdom) | ≤ 1,500 ms | 6,550.43 ms | 127.45 ms | ✅ |
| Library DOM rows | ≤ 120 | 10,000 | 48 | ✅ |
| Sidebar render (jsdom) | ≤ 1,000 ms | 6,574.27 ms | 34.11 ms | ✅ |
| Sidebar DOM rows | ≤ 120 | 10,000 | 40 | ✅ |
| Single note save (awaited) p50 | ≤ 100 ms | 24,976.08 ms | 17.48 ms | ✅ |
| Search incremental update p95 | ≤ 100 ms | 3,369.14 ms | 9.55 ms | ✅ |
| Warm search query p95 (40 queries) | ≤ 100 ms | 59.93 ms | 44.86 ms | ✅ |
| Hybrid retrieval lexical+graph warm p95 | ≤ 500 ms | 4,343.3 ms | 206.61 ms | ✅ |
| Hybrid retrieval lexical+vector warm p95 | ≤ 500 ms | 3,011.06 ms | 201.57 ms | ✅ |
| Search full index build (background) | ≤ 60,000 ms | 6,440.53 ms | 4,142.72 ms | ✅ |
| Knowledge graph full build (background) | ≤ 120,000 ms | 24,074.91 ms | 37,659.12 ms | ✅ (see limits) |
| Retrieval index full build (background) | ≤ 120,000 ms | 4,487.49 ms | 2,466.83 ms | ✅ |

Additional reported measurements (not gated targets):

| Metric | Before | After |
| --- | --- | --- |
| Search full-index checkpoint after an edit | every edit (included above) | 546.03 ms, debounced/background |
| Knowledge graph incremental update | 20,484.06 ms | 1,760.74 ms (background) |
| Retrieval index incremental update | 128.66 ms | 48.42 ms (background) |
| Note open (body fetch + chapter derivation) p50 | 0.33 ms | 0.12 ms |
| Retrieval warm lexical+graph p50 / p95 | 525.52 / 4,343.3 ms | 141.3 / 206.61 ms |
| Retrieval warm lexical+vector p50 / p95 | 405.71 / 3,011.06 ms | 151.13 / 201.57 ms |
| Retrieval warm corpus | 27,503 chunks / 27,503 synthetic vectors | same |

### Desktop SQLite FTS5 (10k docs)

| Metric | Before | After |
| --- | --- | --- |
| Full FTS5 rebuild | 39,458.83 ms | 437.42 ms |
| Query p50 / p95 (40 queries, 50-result cap) | 8.27 / 10.82 ms | 8.01 / 10.5 ms |
| Single-document incremental reindex | 8.7 ms | 8.06 ms |
| Seeding time (not measured as app work) | 148.42 ms | 162.63 ms |

## Root causes and fixes

1. **Startup loaded every document body.** `listDocuments()` returned full
   `Document` records (note `content` and PDF `pdfBytes`) to the store, sidebar,
   library, search, knowledge and retrieval services. Added IndexedDB v9
   `documentMeta` rows (`id` keyed) written atomically with every document
   write/delete/restore/backup restore and backfilled from `documents` in the
   upgrade transaction. `listDocumentMetadata()` now feeds the store and derived
   index checks; note/reader/publish/room-selection paths fetch a document body
   on demand via `getDocument`. Desktop's Tauri metadata helper projects bodies
   away on read (see limits).
2. **Library and sidebar rendered all rows.** Added bounded first pages (48
   library cards/rows, 40 sidebar rows) with an accessible “Show more … (N
   remaining)” control; collections and queue document pickers page at 50.
   Search, collections, queue and all-document access remain available through
   paging/search.
3. **Search index persisted the entire index on every edit.** Incremental index
   updates now update in-memory MiniSearch and schedule a debounced full-index
   checkpoint (500 ms). Startup reconciliation reads metadata only and fetches
   just the changed document bodies. The checkpoint cost is measured separately
   instead of being hidden in the edit latency.
4. **Knowledge graph rewrote all derived rows on every edit and had an O(n²)
   check.** Replaced the nested snapshot-presence scan with a `Set`, added
   metadata-first checks, targeted incremental persistence (only rows affected
   by changed snapshots plus a link diff), pipelined full saves, and deferred
   graph refresh after a note save so the awaited save only blocks on source
   storage + search. Backlinks panel refreshes on knowledge revision changes.
5. **Retrieval startup/filter paths loaded every document body and re-read the
   whole library on single-document updates.** Retrieval now checks metadata
   signatures, loads a body only for changed Markdown notes, updates one
   document via `getDocument`, and builds metadata filters from the metadata
   listing. Hybrid retrieval latency dropped accordingly.
6. **Desktop FTS5 rebuild deleted from an UNINDEXED column once per document.**
   `rebuild_index` cleared the FTS tables and then called `reindex_document`
   for each document, which runs `DELETE FROM search_index WHERE document_id = ?`
   against an unindexed column — scanning the growing FTS table every step
   (O(n²)). Added an insert-only path used by the full rebuild; the rebuild is
   now ~90× faster.

## Regression coverage

- `apps/web/src/test/scaleRegression.test.tsx`: metadata listing does not load
  bodies; single-document search updates only touch that document and do not
  scan the library; library/sidebar DOM rows stay bounded with working load-more;
  incremental knowledge persistence reloads identically to an in-memory graph;
  a 1–2k metadata smoke path stays bounded.
- `apps/web/src/test/librarySearch.test.ts` updated for the deferred checkpoint
  contract (flush exposes storage failure status without blocking search).
- Existing storage/migration, search, knowledge, retrieval, backup, publish,
  room and UI suites remain green.

## Known limits and next steps

- **Knowledge graph full rebuild is still heavy at 10k** (~24–38 s in the
  fake-indexeddb harness; gated only by a generous 120 s background guard).
  Incremental graph updates take ~1.8 s in the background at 10k. The next
  structural step is per-document snapshot persistence + lazy/materialized
  global entity/relation aggregation (or a worker-backed build) so a first-run
  10k graph is built incrementally with progress instead of one full write.
- **Search full-index checkpoint is ~0.55 s** at 10k for the serialized
  MiniSearch + document paragraphs. It is debounced/background and does not
  block note saves; a per-document journal/checkpoint split would reduce it.
  Live Chrome also showed the persisted ~32 MB index takes several seconds to
  load/parse at startup in the background; note saves no longer wait for it,
  but the first search query after launch can wait for that startup load.
- **Live Chrome verification** (production build, 10k seeded docs, isolated
  session): library renders 48 cards with `Show more documents (9960
  remaining)` and load-more reaches 96; warm search UI returns 50 results in
  297 ms including the 180 ms input debounce; warm retrieval UI returns 10
  passages in 137 ms (lexical+graph local fallback); note save pipeline 49 ms.
  Full notes and screenshots are under
  `/Users/Banihas/firstmate/data/goosh-scale-a11y/` (`live-check-notes.md`).
- **Benchmark environment is fake-indexeddb + jsdom**: disk I/O, browser paint,
  memory pressure and real IndexedDB deserialization are not modeled. The live
  Chrome check (notes under `/Users/Banihas/firstmate/data/goosh-scale-a11y/`)
  found the real library page bounded and responsive on a seeded corpus; use
  Chrome DevTools Performance for device-specific paint/memory profiling.
- **Desktop metadata listing** projects `content` away in Rust/TS after reading
  the SQLite JSON row; a future schema migration should split source bodies from
  metadata columns/index tables to avoid reading body JSON at startup. Desktop
  FTS5 query/incremental numbers already meet the <100 ms target.
- **Very large single notes or PDFs** remain bounded by their own size; this
  benchmark targets a 10k-document mixed library, not 100k-document archives.
