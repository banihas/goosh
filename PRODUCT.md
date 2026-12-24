# Goosh — Product

<!-- impeccable:product-schema 1 -->

## Users

Goosh is for readers who want a private, calm PDF reading room on their own
devices: people who read long documents, need a reflowed mobile-friendly
edition, highlight passages, and want text-synced narration without handing a
library or an API key to a hosted service. It is open source under
`AGPL-3.0-only` and supports web (the lead surface), macOS and Windows desktop,
and Android, with a WCAG 2.2 AA commitment on web and TalkBack plus 200% text
support on Android per release.

## Product Purpose

Give readers a private, local-first PDF reading room: reflowed chapters,
highlights, bookmarks, notes, Text Filter, in-book search, reading queue and
collections, and text-synced narration on their own device, with optional
sync and grounded Ask only when explicitly configured.

## Positioning

A local-first reading room with reflowed PDF chapters, device or BYO-key
narration, and optional content-hash sync. PDFs never leave the device; there
is no hosted Goosh voice and no account requirement for local use.

## Operating Context

Readers use Goosh on long documents at a desk or on the go: reading ahead in a
chapter, listening sentence by sentence, pausing and resuming later, and
keeping annotations and positions across sessions. Web and desktop share the
three-pane shell and bottom narration transport; Android remains the separate
Flutter client.

## Local-first product truth

- PDFs, extracted chapters, figures, covers, highlights, reading progress, and
  the narration cache live on the device. The optional sync path matches PDFs
  by content hash and never uploads the PDF files themselves.
- Goosh Ask (RAG) is opt-in per book and only exists on the hosted Ask tier or
  an operator-enabled self-hosted backend. Indexing a book sends only that
  book's extracted chunk text (never the PDF, highlights, notes, positions,
  caches, or keys) to the configured OpenAI-compatible AI provider and RAG
  tables; the reader confirms an explicit consent dialog and can remove a book
  from the index, which deletes its chunks. Answers use only retrieved excerpts
  with inline citations that jump back to the book, page, and section; when no
  context is retrieved or the model does not cite it, Goosh refuses rather than
  answering from general knowledge. Unindexed/local-only builds never call Ask
  endpoints.
- Web stores data in IndexedDB (`goosh-web`); the Tauri desktop app stores it in
  SQLite (`goosh.sqlite3`) with original PDFs in app data; Android uses its
  local SQLite/IndexedDB store. Existing storage keys and schemas remain
  compatible.
- Reading progress and the listening position are stored separately so reading
  ahead and listening ahead do not overwrite each other. The listening position
  is device-local (not synced); an existing reading bookmark seeds it once on
  first open without moving or losing reading progress.
- Reader bookmarks and notes (anchored to paragraph/sentence offsets) are
  device-local and never uploaded to Supabase; exported annotation files
  (Markdown/JSON) are generated on device and saved locally with no server
  upload.
- Narration is bring-your-own-key or device/browser speech. There is no hosted
  Goosh voice, no account requirement, and no runtime network fetch for fonts or
  brand assets.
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
  Tesseract.js in the web/desktop webview and ML Kit on Android. OCR stays on
  device, is cancellable, and leaves no partial book behind. Password-protected
  PDFs are rejected before OCR with recovery copy.
- API keys are stored only in platform secure storage (OS keychain on desktop
  and Android secure storage; AES-GCM-encrypted local storage in the browser,
  with an obfuscated fallback where WebCrypto is unavailable). They never
  enter the database, sync payloads, logs, or the UI.
- Existing local data, schema, and sync compatibility are preserved: legacy
  `Inter` reader preferences decode to the bundled Atkinson Hyperlegible UI
  face, and device-local layout preferences remain stripped from sync.
- Goosh is a reading tool first: the generous reading column, original-page
  view, pagination, Text Filter and margins, highlights, and sentence bookmark
  remain the core artifacts. Chrome furniture (sidebar, contents leaf,
  transport) stays quiet around the page.

## Platform

web

### Platform details

- **Web (lead):** React + TypeScript + Vite PWA in `apps/web`. Spotify-style
  desktop shell around the Rosé Pine reading room with an opaque spine rail
  at wide widths, instant Home/Library/Settings switching, drag-and-drop
  import feedback, keyboard reading, and a persistent bottom narration
  transport. Client-side IndexedDB storage, pdf.js extraction, Tesseract.js
  OCR, Web Audio/HTMLAudio narration, Media Session integration, and optional
  Supabase sync. Builds static assets deployable anywhere over HTTPS.
- **Desktop (macOS and Windows):** Tauri 2 shell in `apps/desktop` embedding the
  production `apps/web` build, with a Rust backend for local SQLite storage,
  OS keychain secrets, native file dialogs/drag-drop, original PDF storage in
  app data, and native text-to-speech (macOS `say`, Windows SAPI) through the
  shared `crates/goosh-core` crate. macOS build is verified; Windows bundles
  are configured and covered by CI.
- **Android (fully supported):** Flutter app at the repository root with a
  compact app bar + bottom navigation, adaptive and legacy launcher icons,
  dark-aware launch screen, Device speech (`TextToSpeech`), background media
  controls, ML Kit OCR, and 48 dp pointer targets. Test at 200% font scale and
  narrow widths.
- **Flutter web preview:** the existing `web/` Flutter web output remains as a
  preview of the Flutter client; the React app in `apps/web` is the web lead.
- **Shared core:** `crates/goosh-core` provides deterministic text filtering,
  code detection, layout extraction, narration chunking, search, hashing, sync
  diffing, and export formatting for the WASM web client and native desktop.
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
  production Paddle/Supabase/email/AI-provider accounts and keys, native Ask UI
  on Flutter Android (the web/desktop Ask surface is wired; the JSON API is
  client-agnostic), full localization, and Linux desktop packaging.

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

- Web and desktop aim at WCAG 2.2 AA: 4.5:1 normal text, 3:1 large text and
  non-text affordances, 44 px pointer targets, visible focus rings, state not
  conveyed by color alone, reduced-motion support, and 200% zoom/reflow.
- Android targets TalkBack labels and actions, 48 dp targets, 200% text scale,
  and dark-aware launch.

## Terminology

- **Reading room / library:** the reader's local collection of books.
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
  The web/desktop client is wired; Flutter Android remains a documented gap.

## Evidence on Hand

- Bundled sample PDF: `apps/web/public/sample.pdf` and the "Try sample PDF"
  path in the app.
- Automated web checks under `apps/web/src/test` (contrast/tokens, storage,
  extraction, TTS, sync, backup, OCR helpers, and export); Flutter checks under
  `test/` including `test/theme_tokens_test.dart` and
  `test/accessibility_ui_test.dart`.
- Brand assets under `apps/web/public/` and `assets/fonts/`.

## Product commitments

- No control is a no-op: unsupported layouts (for example Two-page spread on
  Android or narrow web) are disabled with a short explanation.
- Import is cancellable and leaves no partial book, asset, or cache behind;
  errors offer Choose another file / Back / Retry.
- Errors and offline states are plain-spoken and recoverable (inline Retry and
  Use device voice fallback for cloud narration failures).
- Nothing leaves the device without the reader choosing a cloud voice source
  and seeing what that source means in the voice-source info dialog.
- Open source, self-hosting, and privacy behavior are documented in the README,
  `docs/self-hosting.md`, and `SECURITY.md`; no telemetry is bundled.
