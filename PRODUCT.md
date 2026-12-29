# Goosh — Product

<!-- impeccable:product-schema 1 -->

## Users

Goosh is for readers and writers who want a private, calm knowledge workspace
on their own device: people who read long documents, keep Markdown notes,
highlight passages, and want text-synced narration without handing a library or
an API key to a hosted service. It is open source under `AGPL-3.0-only` and
supports **browser (web/PWA)** and **desktop (Tauri 2, macOS and Windows)**,
with a WCAG 2.2 AA commitment on both surfaces. The Flutter Android app and
Flutter web preview are frozen and not part of current scope.

## Product Purpose

Give readers a private, local-first knowledge workspace: reflowed chapters,
Markdown notes, highlights, bookmarks, Text Filter, in-book search,
library-wide local search across notes and PDF passages, reading queue and
collections, and text-synced narration stored in a local library on their own
device, with optional sync and grounded Ask only when explicitly configured.

## Positioning

A local-first knowledge and reading workspace for browser and desktop: PDFs
and Markdown notes stored locally, with reflowed reading, on-device authoring,
device or BYO-key narration, and optional content-hash sync. Documents and
notes never leave the device unless explicitly synced; there is no hosted
Goosh voice and no account requirement for local use.

## Operating Context

Readers use Goosh at a desk or in the browser: reading ahead in a chapter,
listening sentence by sentence, writing and tagging Markdown notes, sending a
highlight into a note and returning to the passage, and keeping annotations and
notes across sessions. Browser and desktop share the three-pane shell, note
editor, and bottom narration transport.

## Knowledge-workspace direction

Goosh is moving from a PDF reading room to a local-first knowledge workspace:
store documents and Markdown notes on device, then search and retrieve across
them. Current releases deliver the unified `Document` model (PDF and other
formats), first-class Markdown notes with local storage and backup,
highlight-to-note passage links, multi-format import, wikilinks/backlinks,
local Graph RAG/hybrid retrieval, cloud knowledge sync, local static site
export (`/publish`) of selected notes, documents and collections as a ZIP or
desktop folder with offline search, backlinks and images, and hosted web
 publishing of selected snapshots (public, unlisted, password-protected, or
workspace members only, with versions/rollback, auto-rebuild, and unpublish
purge; subscription on hosted cloud, free on self-hosted backends), and shared
workspaces with owner/editor/commenter/viewer roles, expiring single-use
invite links, and member management. Phase 8b adds shared-note co-editing
(Yjs CRDT with offline persistence and reconnect merge), live presence/cursors,
block-anchored comments with replies/resolve/tombstones, and materialized
shared notes in local lexical search and static export. Shared notes stay out
of personal libraries/backups/sync/hosted publishing, and cached shared data is
cleared on sign-out or access loss. Phase 8c adds live co-reading rooms: an
entitled host explicitly shares one text-only reading snapshot; workspace
members join by room link and anyone with the guest link joins anonymously
with a display name. Presence, host-followed reading/listening position, and
shared highlights/comments live only while the room is open; rotating or
revoking the guest link, removing guests, or closing the room immediately
revokes access, and closing/expiry purges all room data. Phase 9a adds desktop
quick capture (a configurable system-wide shortcut opening a small offline
capture window with draft recovery and a `quick-capture` tag) and
Obsidian-compatible vault import/export (web ZIP, desktop guarded folder
read/write; explicit selection, conflict policy, attachments, frontmatter,
wikilinks, and folder paths; hidden config, unsafe paths, symlinks, and
unselected/private data excluded). Phase 9b adds web clipping: a separate
Manifest V3 Chrome/Chromium/Edge extension (Goosh Web Clipper) that clips the
current selection or clean article view to conservative Markdown with safe
frontmatter, and a local `/import` clip review receiver in the web/desktop app
that decodes fragment payloads, previews safely without fetching images,
warns on duplicate titles, and imports a normal personal Markdown note. See
`docs/extension.md`.

## Local-first product truth

- PDFs, extracted chapters, figures, covers, highlights, reading progress, and
  the narration cache live on the device. Optional sync matches each book by
  content hash and uploads non-Markdown source files (PDF/EPUB/DOCX/HTML/text/
  image, up to 50 MB) to a private per-user Storage bucket under RLS so another
  signed-in device can download and extract the same book.
- Goosh Ask (RAG) is opt-in per book and only exists on the hosted Ask tier or
  an operator-enabled self-hosted backend. Indexing a book sends only that
  book's extracted chunk text (never the PDF, highlights, notes, positions,
  caches, or keys) to the configured OpenAI-compatible AI provider and RAG
  tables; the reader confirms an explicit consent dialog and can remove a book
  from the index, which deletes its chunks. Cloud Graph RAG adds workspace
  sync plus per-document consent for all formats and Markdown notes (`kg-*`
  schema/functions: pgvector + tsvector + graph/community retrieval, cited
  cloud Ask, quota/rate limits, self-host parity); that indexing flow never
  uploads original files (source-file sync uses its own private per-user
  bucket). Answers use only retrieved excerpts with inline citations that
  jump back to the book, page, and section; when no context is retrieved or
  the model does not cite it, Goosh refuses rather than answering from general
  knowledge. Unindexed/local-only builds never call Ask or cloud Graph RAG
  endpoints, and `/retrieve` defaults to on-device retrieval.
- Web stores data in IndexedDB (`goosh-web`); the Tauri desktop app stores it in
  SQLite (`goosh.sqlite3`) with original PDFs in app data. Markdown notes live
  in the same local store alongside books; storage schemas migrate forward
  without losing existing libraries, annotations, or settings.
- Reading progress and the listening position are stored separately so reading
  ahead and listening ahead do not overwrite each other. Positions, highlights,
  and bookmarks can sync across the signed-in user's personal workspace via
  `synced_annotations`; narration state/caches stay device-local. An existing
  reading bookmark seeds listening once on first open without moving or losing
  reading progress.
 - Shared workspaces (Phase 8a) are explicit membership only: a hosted host
  needs an active Sync/Ask entitlement (free on self-hosted backends), while
  invited accounts can join on the free tier. Invite links are 256-bit random
  tokens shown once and stored only as SHA-256 hashes; they expire by default
  after 7 days, are single-use, optionally email-bound, and owner-revocable.
  Member lists show sanitized display names and never expose emails or other
  users' personal workspaces. If a hosted host's entitlement lapses, shared
  access pauses for everyone (local libraries remain intact).
 - Shared-note co-editing (Phase 8b) keeps content in shared tables and a
  separate local cache: members with owner/editor roles edit, commenters post
  comments without editing, and viewers read only. Yjs updates are bounded and
  validated server-side, retried idempotently, compacted with conflict-safe
  sequence checks, and synced over private Realtime topics authorized by
  membership + host-active + live-note RLS. Shared notes are never written to
  personal libraries, backups, sync payloads, or hosted publishing; static
  export includes only explicitly selected shared notes in isolated read-only
  pages. Removing a member, lapsing a host, signing out, or deleting a note
  clears local shared caches, pending queues, Yjs IndexedDB state, and search
  entries.
 - Hosted live co-reading rooms (Phase 8c) share only an explicitly selected,
  server-validated plain-text snapshot (headings/paragraphs/quotes/lists/code/
  page markers; no original files, images, annotations, or settings). Guest
  access is capability-only: 256-bit link tokens stored as SHA-256 hashes and
  HMAC-signed guest sessions bound to one room/guest/expiry, revocable by the
  host or on close. All room reads/writes go through service-role edge
  handlers with caps, rate limits, and moderation; realtime uses a public
  capability-keyed channel carrying only ephemeral presence/positions/pings
  (never durable content or tokens). Hosted hosting/joining requires the
  host's Sync/Ask entitlement and pauses with clear notices when it lapses
  (host close still works); self-host backends include rooms. Closing or
  expiring a room deletes the snapshot and all room rows. Voice/video,
  recording, and persistent room chat are out of scope.
 - Hosted web publishing is explicit selection only: publishing uploads the
  rendered static-site files for the selected notes/documents/collections
  (plus selection ids for rebuilds) to the workspace's private publication
  bucket, served through `pub-site` with strict CSP/security headers and
  visibility gates (public, unlisted, password, members-only member links).
  Unselected content, original files, highlights/positions, settings, backups,
  and keys are never uploaded; passwords are bcrypt-hashed server-side and
  never returned. Static ZIP/folder export stays free, local, and offline, and
  unpublishing purges every version and file.
- Synced knowledge covers document metadata, Markdown note content, tags,
  links, annotations/positions, and collections in the workspace. Synced
  non-Markdown source files (PDF/EPUB/DOCX/HTML/text/image, up to 50 MB) live in
  the private `book-sources` bucket under `<user_id>/` with the same per-user
  RLS and sync-access gating as covers; opening a metadata-only book on another
  signed-in device downloads and extracts it into the same document id.
  Extracted text/embeddings, narration caches, the reading queue, and API keys
  stay device-local; exported annotation files (Markdown/JSON) are generated on
  device. Cloud Graph RAG indexing is a separate explicit per-document consent:
  opted-in extracted chunks/note source go to the `kg_*` workspace index and
  configured AI provider, never the original files, and removal prunes
  chunks/graph data.
- Narration is bring-your-own-key or device/browser speech. There is no hosted
  Goosh voice, no account requirement, and no runtime network fetch for fonts or
  brand assets.
- Static site export runs entirely on device. Only explicitly selected notes,
  documents and collections are rendered; highlights, annotations, reading
  positions, study data, settings, backups, API keys and local paths are never
  included. Exported pages escape untrusted source text, use a strict CSP and
  load no remote scripts, fonts, analytics or images, so the folder works
  offline and on ordinary static hosts.
- Web clipping (Phase 9b) is local-first and account-free: the separate
  Chrome/Chromium/Edge Manifest V3 **Goosh Web Clipper** extension
  (`apps/extension`, sharing `packages/clip-format`) requests only
  `activeTab`, `scripting`, and `storage`—no host permissions, no content
  scripts, no remote code, no telemetry—and reads the active tab only on an
  explicit click. Extraction converts the selection or clean article view to
  conservative Markdown/metadata, strips scripts/styles/iframes/forms/hidden
  and sensitive elements, resolves links/images to http(s) only, escapes
  Markdown control syntax, and caps clips at 500,000 Markdown characters /
  1,000,000 encoded payload characters (truncating with a notice or directing
  users to Download `.md` / Copy Markdown). **Save to Goosh** opens
  `<gooshAppUrl>/import#clip=…` with a gzip+base64url payload in the URL
  fragment (uncompressed `&z=0` fallback), never sent to a server; the
  extension has no network calls and its options persist in
  `chrome.storage.sync`/`local`. The `/import` clip receiver decodes locally
  with a bounded inflate/decompression-bomb cap, clears the fragment from the
  address bar after reading, previews through the existing safe Markdown
  renderer with remote images left as inert placeholders (no automatic
  fetch), warns on duplicate personal-note titles and imports as a `(2)` copy
  instead of overwriting, and creates a normal personal Markdown note through
  the existing store path (search, tags, links/graph, retrieval indexes, and
  backups included; clean body + `sourceUrl`/`author`/tags on the model).
  Malformed, oversized, or missing payloads show clear errors and a manual
  paste-Markdown fallback (`/import/clip`); no backend, schema, sync, or edge
  function changes are involved. See `docs/extension.md`.
- Quick capture is desktop-first but local and offline on both surfaces:
  captures write only to personal notes, never to shared/cloud/room caches,
  settings, or keys, and add the visible `quick-capture` tag (the note model
  has no separate source field). A failed global-shortcut registration is a
  non-blocking status message; the in-app command palette Quick capture keeps
  working. Vault interop is explicit user action only: import reads just the
  chosen ZIP/folder (skipping `.obsidian/`, `.trash/`, dotfiles, OS junk, and
  symlinks, with entry/size expansion caps and per-item errors); export writes
  only selected personal Markdown notes and images they reference (no
  highlights, annotations, positions, study data, settings, backups, API keys,
  shared/workspace/room data, or unselected notes). Unknown frontmatter fields
  are dropped with a warning; non-image attachments stay as references with a
  warning; import never fetches remote image URLs (they stay as references with
  a warning). See `docs/interop.md`.
- Narration shows word-level progress inside the active sentence when the
  engine supplies alignment timings or platform boundary events, and falls
  back to the existing sentence-range highlight when timings are absent,
  partial, or malformed.
- Pronunciation dictionary entries replace only the synthesized/spoken text
  for cloud, Device, and Chrome voices. Displayed text, highlights, bookmarks,
  notes, positions, and sync annotations never contain the replacement. Edits
  change the narration cache key so new audio is generated. Entries, speech
  pitch, pause length, and voice-cast selections are saved with the synced
  speech preferences (`ttsJson`); pitch applies to Device and Chrome voices
  while cloud voices keep their natural pitch, and pauses are applied at
  playback time (sentence utterances on device/browser speech) so baked cloud
  audio is reused.
- Voice cast alternates a primary and optional secondary voice by paragraph or
  chapter using the current provider's voices. Single-voice playback remains
  the default; a missing or invalid secondary voice falls back to the primary
  with an explicit explanation, and the transport names the voice speaking.
- Explicit offline cloud-audio downloads pre-synthesize a book or chapter
  through the user's BYO provider key only after showing clip/character
  estimates and requiring confirmation of network use and provider charges.
  Clips are stored in the local narration cache (never with keys), accounted
  per book, and removable or clearable in Settings → Speech. Offline playback
  reuses downloaded clips; uncached cloud text offline shows a clear
  unavailable state with a Use device voice fallback, and the app never calls
  a cloud provider while offline or without an explicit user action.
- On-device OCR can turn scanned PDFs into normal reflowed books using
  Tesseract.js in the browser and desktop webview. OCR stays on device, is
  cancellable, and leaves no partial book behind. Password-protected PDFs are
  rejected before OCR with recovery copy.
- API keys are stored only in platform secure storage (OS keychain on desktop;
  AES-GCM-encrypted local storage in the browser, with an obfuscated fallback
  where WebCrypto is unavailable). They never enter the database, sync
  payloads, logs, or the UI.
- Existing local data, schema, and sync compatibility are preserved: legacy
  `Inter` reader preferences decode to the bundled Atkinson Hyperlegible UI
  face, and device-local layout preferences remain stripped from sync.
- Goosh is a reading tool first: the generous reading column, original-page
  view, pagination, Text Filter and margins, highlights, and sentence bookmark
  remain the core artifacts. Chrome furniture (sidebar, contents leaf,
  transport) stays quiet around the page.

## Platform

browser (web/PWA), desktop (Tauri 2, macOS and Windows)

### Platform details

- **Browser / web (lead):** React + TypeScript + Vite PWA in `apps/web`. Quiet
  shelved shell around the Rosé Pine reading room with an opaque spine rail at
  wide widths, instant Home/Library/Settings switching, drag-and-drop import
  feedback, Markdown note authoring with preview, keyboard reading, and a
  persistent bottom narration transport. Client-side IndexedDB storage, pdf.js
  extraction, Tesseract.js OCR, Web Audio/HTMLAudio narration, Media Session
  integration, and optional Supabase sync. Builds static assets deployable
  anywhere over HTTPS.
- **Desktop (macOS and Windows):** Tauri 2 shell in `apps/desktop` embedding the
  production `apps/web` build, with a Rust backend for local SQLite storage,
  OS keychain secrets, native file dialogs/drag-drop, original PDF storage in
  app data, and native text-to-speech (macOS `say`, Windows SAPI) through the
  shared `crates/goosh-core` crate. It also hosts the configurable global
  quick-capture shortcut (Tauri global-shortcut plugin, persisted local config,
  non-blocking failure status) and guarded native Obsidian vault folder
  import/export. macOS build is verified; Windows bundles are configured and
  covered by CI.
- **Shared core:** `crates/goosh-core` provides deterministic text filtering,
  code detection, layout extraction, narration chunking, search, hashing, sync
  diffing, and export formatting for the WASM browser client and native desktop.
- **Frozen and not supported:** the Flutter Android app and Flutter web preview
  under `lib/`, `android/`, `test/`, `web/`, and `pubspec.yaml` are out of
  current scope. They remain in the repository until a separate archive
  decision and are not built or tested by CI.
- **Hosted cloud vs. self-host:** local use and self-hosted Supabase sync are
  free; there is no free hosted-sync tier. The separate paid Goosh hosted cloud
  service funds development: Goosh Sync ($3.99/month or $39/year) adds hosted
  Supabase sync of metadata, annotations, positions, and settings with email
  one-time-code sign-in; Goosh Ask ($9.99/month or $99/year) includes Sync plus
  library-wide search and grounded, cited answers over opted-in books with a
  monthly question quota (default 500 grounded questions). Paddle is merchant
  of record. The pgvector schema, RAG edge functions, web Ask UI, entitlement
  and RLS enforcement, mock provider tests, self-host API boundary, and
  operator docs ship in this repository; production accounts/AI keys are
  supplied by the operator. The open-source client and self-host path stay
  fully usable and AGPL-3.0-only, and self-hosters can run the same RAG
  functions with their own provider key.
- **Not in scope for the open-source release:** hosted narration voices,
  production Paddle/Supabase/email/AI-provider accounts and keys, full
  localization, Linux desktop packaging, Android/Flutter targets, and the later
  knowledge-workspace phases listed above.

## Brand Commitments

- **Margin — the private reading room:** official Rosé Pine tokens across
  chrome and the Rosé Pine, Rosé Pine Moon, and Rosé Pine Dawn reading themes
  (the selected theme styles both page and chrome); flat editorial surfaces, no
  gradients, no heavy shadows, no texture behind running text, no glassmorphism,
  no mascots.
- **One graphic system:** the voice ribbon paired with a bookplate page and
  monogram; rendered page-1 covers stay preferred when present.
- **Bundled type:** Literata for display, Atkinson Hyperlegible for UI,
  Roboto Mono for code and measurements; no runtime network font fetches.
- **Voice:** plain-spoken, reader-facing labels in product language
  ("chapters", "paragraphs", "listening position") rather than internal terms.

## Product Principles

1. The page comes first; chrome stays quiet around the text.
2. Local by default — nothing leaves the device without an explicit choice.
3. One control, one job; unsupported options explain themselves in place.
4. Preserve local data, keys, reading positions, and listening positions.

## Accessibility & Inclusion

- Browser and desktop aim at WCAG 2.2 AA: 4.5:1 normal text, 3:1 large text and
  non-text affordances, 44 px pointer targets, visible focus rings, state not
  conveyed by color alone, reduced-motion support, and 200% zoom/reflow.
- The note editor and Markdown preview follow the same commitments: labelled
  controls, focus rings, keyboard access, reduced motion, and responsive
  layouts at narrow and wide widths.
- Conformance approach, automated axe/contrast coverage, manual checks and
  known limitations are documented in [`docs/accessibility.md`](docs/accessibility.md).
- Scale targets and measured 10k-document results (library/sidebar rendering,
  search, knowledge/retrieval indexes, note save, desktop FTS5) are documented
  in [`docs/performance.md`](docs/performance.md); this is local benchmark
  evidence, not a claim about every device.

## Terminology

- **Reading room / library:** the reader's local collection of documents and
  Markdown notes.
- **Document:** one unified local entity (`id`, `format`, metadata, optional
  inline Markdown `content`) covering PDF books and Markdown notes.
- **Note:** a first-class Markdown document stored locally, editable with
  rendered preview and tags; notes are not narrated or chapter-checked.
- **Bookplate:** deterministic typographic fallback cover (monogram + title +
  author on chalk or ink) used when no rendered page-1 cover exists.
- **Contents leaf:** the contents/highlights/bookmarks/notes panel styled as a
  paper leaf with an active notch; it docks in-flow beside the page on wide
  web and opens as a dedicated full-width view on narrow layouts so it never
  covers reading content.
- **Reading depth:** reading mode (paginated or continuous scroll), reading
  spacing/width controls, and the optional reading ruler are device-local
  preferences; continuous scroll tracks paragraph/charOffset position while
  keeping listening ribbon, highlights, search, bookmarks, and notes aligned.
- **Listening ribbon / Zen mode:** the page-edge voice ribbon marks the
  persisted listening anchor and opens a compact transport; Zen mode hides the
  app shell and reader chrome around the page, and exits with Esc, F, the exit
  control, or the command palette.
- **Voice source:** the active narration engine (`Device voice · offline`,
  `Chrome · online`, `ElevenLabs · online`, or `OpenRouter · online`), shown
  inside the transport’s More menu and voice-source info dialog instead of a
  chip in the player bar.
- **Paragraph / chapter:** narration progress uses human chapter/paragraph
  wording instead of the internal "segment" term.
- **Import:** picking or dropping a PDF. Text-based PDFs extract directly;
  scanned PDFs can use the optional on-device OCR path. Password-protected PDFs
  are rejected with recovery copy.
- **Pronunciation dictionary:** user-managed whole-word (case-insensitive)
  spoken substitutions; multi-word phrases match words separated by spaces
  and punctuation around a match is kept.
- **Voice cast / pitch / pauses:** optional second voice alternation by
  paragraph or chapter, engine-supported speech pitch (Device/Chrome), and
  playback-time sentence/paragraph pauses (off, 250 ms, 500 ms, 1 s).
- **Offline audio download:** confirmed pre-synthesis of cloud-voice clips into
  the local narration cache for offline playback, with per-book cache controls.
- **Goosh Ask / index:** optional library-wide semantic search and cited Q&A
  over books the reader explicitly opts in to indexing on the hosted Ask tier
  or a self-hosted RAG backend; includes per-book consent and removal, monthly
  question quota, privacy disclosure, and reader deep links from citations.
  The browser and desktop client is wired.

## Evidence on Hand

- Bundled sample PDF: `apps/web/public/sample.pdf` and the "Try sample PDF"
  path in the app.
- Automated web checks under `apps/web/src/test` (contrast/tokens, storage
  migrations, Markdown rendering and notes, extraction, TTS, sync, backup, OCR
  helpers, and export) plus Rust desktop/core tests. Frozen Flutter tests under
  `test/` are not part of active CI.
- Brand assets under `apps/web/public/` and `assets/fonts/`.

## Product commitments

- No control is a no-op: unsupported layouts (for example Two-page spread on
  narrow web) are disabled with a short explanation.
- Import is cancellable and leaves no partial book, asset, or cache behind;
  errors offer Choose another file / Back / Retry.
- Errors and offline states are plain-spoken and recoverable (inline Retry and
  Use device voice fallback for cloud narration failures).
- Nothing leaves the device without the reader choosing a cloud voice source
  and seeing what that source means in the voice-source info dialog.
- Open source, self-hosting, and privacy behavior are documented in the README,
  `docs/self-hosting.md`, and `SECURITY.md`; no telemetry is bundled.
