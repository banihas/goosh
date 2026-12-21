# Goosh — Product

## Audience

Goosh is for readers who want a private, calm PDF reading room on their own
devices: people who read long documents, need a reflowed mobile-friendly
edition, highlight passages, and want text-synced narration without handing a
library or an API key to a hosted service. It is designed for desktop web as
the lead surface and Android as a fully supported target, with a WCAG 2.2 AA
commitment on web and TalkBack plus 200% text support on Android per release.

## Local-first product truth

- PDFs, extracted chapters, figures, covers, highlights, reading progress, and
  the narration cache live on the device. The optional sync path matches PDFs
  by content hash and never uploads the PDF files themselves.
- Reading progress and the listening position are stored separately so reading
  ahead and listening ahead do not overwrite each other. The listening position
  is device-local (not synced); an existing reading bookmark seeds it once on
  first open without moving or losing reading progress.
- Reader bookmarks and notes (anchored to paragraph/sentence offsets) are
  device-local and never uploaded to Supabase; exported annotation files
  (Markdown/JSON) are generated on device and saved locally with no server
  upload.
- Narration is bring-your-own-key or device/browser speech. There is no hosted
  Goosh voice, no account requirement, and no runtime network fetch for
  fonts or brand assets.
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
- API keys are stored only in platform secure storage. They never enter the
  database, sync payloads, logs, or the UI.
- Existing local data, schema, and sync compatibility are preserved: legacy
  `Inter` reader preferences decode to the bundled Atkinson Hyperlegible UI
  face, and device-local layout preferences remain stripped from sync.
- Goosh is a reading tool first: the generous reading column, original-page
  view, pagination, Text Filter, highlights, and sentence bookmark remain the
  core artifacts. Chrome furniture (sidebar, contents leaf, transport) stays
  quiet around the page.

## Platform

- **Web (lead):** Flutter web with an opaque desktop spine rail at wide widths
  (>= 1000 logical px), instant Home/Library/Settings switching, drag-and-drop
  import feedback, and keyboard reading (arrows/PageUp/PageDown/Escape/Space).
  Web accessibility semantics are exposed through Flutter's accessibility
  layer and validated in Chrome.
- **Android (fully supported):** compact app bar + bottom navigation, adaptive
  and legacy launcher icons, dark-aware launch screen, Device speech
  (`TextToSpeech`), background media controls, and 48 dp pointer targets. Test
  at 200% font scale and narrow widths.
- **Not in scope for this ship:** macOS delivery, full localization, hosted
  narration voices, OCR, and the separately approved P1/P2 program items.

## Terminology

- **Reading room / library:** the reader's local collection of books.
- **Bookplate:** deterministic typographic fallback cover (monogram + title +
  author on chalk or ink) used when no rendered page-1 cover exists.
- **Contents leaf:** the contents/highlights/bookmarks/notes panel styled as a
  paper leaf with an active notch; fixed TOC opens it as a docked column on
  wide web and a modal drawer on narrow layouts.
- **Reading depth:** reading mode (paginated or continuous scroll), reading
  spacing/width controls, and the optional reading ruler are device-local
  preferences; continuous scroll tracks paragraph/charOffset position while
  keeping listening ribbon, highlights, search, bookmarks, and notes aligned.
- **Listening ribbon / Clear desk:** the page-edge voice ribbon marks the
  persisted listening anchor and opens a compact transport; Clear desk hides
  chrome until the top/bottom edge, Esc, or F reveals it.
- **Voice source:** the active narration engine, shown as a chip:
  `Device voice · offline`, `Chrome · online`, `ElevenLabs · online`, or
  `OpenRouter · online`.
- **Paragraph / chapter:** narration progress uses human chapter/paragraph
  wording instead of the internal "segment" term.
- **Import:** picking or dropping a text-based PDF. Scanned and
  password-protected PDFs are explicitly unsupported for now.
- **Pronunciation dictionary:** user-managed whole-word (case-insensitive)
  spoken substitutions; multi-word phrases match words separated by spaces
  and punctuation around a match is kept.
- **Voice cast / pitch / pauses:** optional second voice alternation by
  paragraph or chapter, engine-supported speech pitch (Device/Chrome), and
  playback-time sentence/paragraph pauses (off, 250 ms, 500 ms, 1 s).
- **Offline audio download:** confirmed pre-synthesis of cloud-voice clips into
  the local narration cache for offline playback, with per-book cache controls.

## Product commitments

- No control is a no-op: unsupported layouts (for example Two-page spread on
  Android or narrow web) are disabled with a short explanation.
- Import is cancellable and leaves no partial book, asset, or cache behind;
  errors offer Choose another file / Back / Retry.
- Errors and offline states are plain-spoken and recoverable (inline Retry and
  Use device voice fallback for cloud narration failures).
- Nothing leaves the device without the reader choosing a cloud voice source
  and seeing what that source means in the voice-source info dialog.
