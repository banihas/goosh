# goosh-core

Pure, deterministic, UTF-16-offset-compatible plumbing for Goosh, shared by the
browser web app (WASM) and the Tauri desktop app (native). No I/O, no globals,
no platform dependencies outside the optional `wasm` feature.

## Modules

| Module | Contents |
| --- | --- |
| `text_filter` | Text Filter settings decode/normalize/summarize, bracket/URL/superscript/vertical/margin filtering, filtered↔original offset maps, AI Filter structural exclusion |
| `code_detection` | Line scoring, code-block classification, page-spanning continuation, inline code runs (UTF-16 offsets) |
| `chunking` | Web `narration.ts` sentence units and ranges; Dart `splitTextOffsets` (1200 chars), `splitSpeechUtterances` (180 chars), `sentenceSpans` / `sentenceBoundsAt`, `buildTtsSegments` with filtered offset spans and trimming, reader pagination measurement, reading-time/speech-duration estimates |
| `extraction` | Fragment→line clustering, two-column reading order, running header/footer removal, heading/code detection, indentation-preserving code blocks, paragraph assembly with de-hyphenation, structural classification (layouts + figure rects), chapter/TOC construction, outline flattening, description generation |
| `search` | Dart-parity case-insensitive paragraph search + snippets, Unicode/diacritic/whitespace-normalized search with original offset map, stable `bookId:kind` position keys and comparison |
| `sync` | Flutter sync engine rules: dirty/tombstone merge, local-wins conflicts, remote book/position/highlight/bookmark/settings pull application, push batch + dirty clearing, reader-settings local-only key strip/merge, change-set computation and metadata diffs |
| `hash` | SHA-256 hex, web FNV-1a 32-bit/fallback, Flutter `v1` TTS cache key, extended `v2` narration cache key (speed/pitch), content hashes |
| `export` | Annotation Markdown/JSON/plain-text/HTML rendering (Dart `annotation_export.dart` parity), backup JSON validation and serialization with sensitive-key stripping |

All offsets (`FilteredTextRun`, `TextRange`, `NarrationUnit`, layout spans/runs,
`TtsSegment`) are UTF-16 code units, matching JavaScript and Dart string
indexing so stored highlights, bookmarks and positions stay aligned.

## Build and test

```sh
cargo test
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy --workspace --all-targets --features goosh-core/wasm -- -D warnings
cargo fmt --check
```

Parity fixtures live in `crates/goosh-core/tests/fixtures/` and are generated
from the TypeScript web client at commit `b502ed4` with
`apps/web/scripts/gen-core-fixtures.ts` (run via `vite-node`; see command in
the script header). `tests/parity.rs` asserts byte/field parity for
`text_filter`, `code_detection`, `narration`, `extraction`, pagination and
`hash`. `tests/edge_cases.rs` covers empty/Unicode/CJK/RTL/surrogate-length
inputs, malformed layouts/settings, and the Dart-only sync/export/backup
behavior (there is no TypeScript reference for those modules yet).

### Known parity notes

- `extraction` de-hyphenates paragraph lines correctly (Dart behavior: `appro-`
  + `priate` → `appropriate`). The current web `extraction.ts` duplicates the
  continuation line (`appropriate priate`); fixtures avoid that case and the
  fix belongs in the TS client before wiring web extraction layout to WASM.
- Dart `ParagraphLayout` uses different JSON keys (`superSub`, `vertical`,
  `inlineCode`, `verticalBlock`); the Rust struct serializes the web JSON shape
  and accepts the Dart aliases on deserialization.
- Backup reader/TTS settings normalization: sensitive keys are stripped and
  JSON is recompacted; full Flutter `ReaderSettings.fromJson`/`TtsSettings`
  normalization is not ported yet (validation/error messages match).

## WASM build

Generated artifacts are committed in `apps/web/src/wasm/goosh-core/` so
`pnpm build` works without Rust installed.

```sh
rustup target add wasm32-unknown-unknown
cargo build -p goosh-core --release --target wasm32-unknown-unknown --features wasm
wasm-bindgen target/wasm32-unknown-unknown/release/goosh_core.wasm \
  --target web --out-dir crates/goosh-core/pkg --out-name goosh_core
cp crates/goosh-core/pkg/goosh_core{.js,.d.ts} \
   crates/goosh-core/pkg/goosh_core_bg.wasm \
   crates/goosh-core/pkg/goosh_core_bg.wasm.d.ts \
   apps/web/src/wasm/goosh-core/
```

Requires `wasm-bindgen-cli` matching the `wasm-bindgen` crate version in
`Cargo.lock` (currently `0.2.130`). The generated glue fetches
`goosh_core_bg.wasm` relative to its own URL; Vite emits it as a local asset
and the PWA precache glob includes `wasm`.

## Web integration

`apps/web/src/lib/core.ts` lazily imports the WASM module (`initCore()` starts
it after first render in `main.tsx`). Every wrapper falls back to the existing
TypeScript path if WASM is unavailable, still loading, or errors.

Wired hot paths (benchmark wins):

1. **Text Filter batch summary** (`ReaderPage` filter stats + preview):
   `filterParagraphTextsBatch` uses `filterParagraphsTextBatchJson` — returns
   only filtered strings, avoiding the large offset-run serialization.
2. **Filtered narration units** (`store.ts` + `ReaderPage.tsx`):
   `buildNarrationUnits` uses WASM when any Text Filter toggle is active; the
   default all-off filter stays in TS where it is faster.
3. **Single-paragraph filter preview** (`ReaderPage` current paragraph):
   `filterParagraphTextOnly` uses the direct WASM call.

Left in TypeScript after measurement: extraction layout/classification/
structure and pagination (JSON/direct boundary or regex overhead made WASM
slower in the benchmark), default-filter narration (TS faster), and anything
not on an active web hot path (in-book search UI, sync UI, export download UI).
`hash.ts` SHA-256 remains browser SubtleCrypto; WASM `contentHashHex` is
available for the desktop app and tests.

## Benchmarks

```sh
cargo run --release -p goosh-core --example bench
# TS vs WASM (including boundary overhead), from apps/web:
node ../../node_modules/.pnpm/vite-node@*/node_modules/vite-node/vite-node.mjs scripts/bench-core.ts
```

The synthetic workload is 8 chapters / 320 paragraphs and 12 pages / 432 lines.
Run both commands locally to compare timings on your machine.

## License

`goosh-core` is part of Goosh and licensed under `AGPL-3.0-only` (inherited from
the workspace); see [`LICENSE`](../../LICENSE).
