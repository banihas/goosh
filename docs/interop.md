# Quick capture and Obsidian vault interop

Goosh Phase 9a adds two local-only capture/interop surfaces for the browser/PWA
and Tauri desktop apps. Nothing here adds a server, account, sync table,
telemetry, or network fetch; existing PDFs, notes, search, graph, retrieve,
publishing, workspaces, rooms, backups, and backups keep working unchanged.

## Desktop quick capture

### Global shortcut

- The desktop app registers one configurable system-wide shortcut using the
  official Tauri 2 `tauri-plugin-global-shortcut` plugin
  (`apps/desktop/src-tauri/Cargo.toml`, capability permission
  `global-shortcut:default` in `capabilities/default.json`).
- Defaults: `Command+Shift+Space` on macOS and `Ctrl+Shift+Space` on
  Windows/Linux (validated as a `CommandOrControl`/`Ctrl`/`Alt`/`Super`
  accelerator with one key).
- Configure it in **Settings → Vault & Capture → Quick capture**: type an
  accelerator or choose a preset, apply it (validated before re-registering),
  reset to the default, or open the capture window manually.
- The accelerator is persisted in `quick-capture.json` under the app data
  directory (`app_data_dir`). The Rust side loads it at startup and falls back
  to the default if the file is missing, corrupt, or contains an invalid
  shortcut.
- If registration fails (shortcut conflict, unsupported desktop environment),
  startup never blocks or crashes. Settings shows a non-blocking status/error,
  the previous shortcut is restored when a change fails, and the in-app
  **Quick capture** command (command palette and top-bar settings menu) remains
  available.

### Quick-capture window and form

- The shortcut opens (or focuses) a small `560×380` resizable, always-on-top
  window labeled `quick-capture`, loading the standalone
  `apps/web/quick-capture.html` entry. It has no sidebar or main app chrome;
  `QuickCaptureDialog` reuses the same form for the in-app web modal.
- Fields: optional title, Markdown body (focused), and comma/space-separated
  tags. Empty title + empty body is rejected. With no title, the first
  non-empty body line becomes the title; blank bodies fall back to
  `Quick capture YYYY-MM-DD HH:mm`.
- Tags are de-duplicated and every capture gets the visible `quick-capture` tag
  (the note model has no separate `source` field, so this is the documented
  metadata marker). Captures are saved to the personal library through the
  normal document/note path (`createNote` in the main window, or the standalone
  quick-capture save path that writes the same document + derived chapters and
  updates search, knowledge graph, and retrieval indexes).
- Drafts autosave to `localStorage` (`goosh.quickCaptureDraft.v1`). Escape (or
  Cancel) hides/dismisses the window and keeps the draft; Ctrl/Cmd+Enter saves.
  After a successful save the form clears the draft, shows a brief **Saved**
  state, and hides/resets. Save errors keep the text and draft and offer a
  retryable error.
- The quick-capture window is hidden rather than destroyed when closed, so the
  app keeps running and reopening focuses it. Closing the main window also
  destroys the hidden quick-capture window so the existing main-window close
  behavior is unchanged.
- The standalone window emits a `quick-capture:saved` event; the main window
  refreshes its document list and derived indexes when that arrives.

## Obsidian-compatible vault export

Open **Settings → Vault & Capture → Export Obsidian vault** (also command
palette → **Export Obsidian vault**).

- Web downloads a deterministic ZIP (`goosh-vault.zip`); desktop uses a chosen
  destination folder and writes into a new/empty `Goosh Vault` subfolder. If
  `Goosh Vault` already exists, a numbered sibling (`Goosh Vault (2)`, …) is
  created; existing files are never overwritten. The Rust writer validates
  every relative path, refuses symlinks/traversal/reserved names, and creates
  files with exclusive create semantics.
- Selection is explicit: Markdown notes are checked by default; you can filter,
  check/uncheck individual personal documents, clear, or select all Markdown
  notes. Only selected Markdown notes are exported. Selected non-Markdown
  documents (PDF/EPUB/image/HTML/DOCX/text) are skipped and reported in the
  summary (`skippedCount`/warnings); they are never converted or read for
  export.
- Only Markdown is emitted: `folder/Note.md` for imported vault notes (the
  original vault-relative path is preserved in the existing `Document.fileName`
  field), or a sanitized flat `Title.md` for Goosh-authored notes without a
  stored path. Segments are NFC-normalized, illegal characters replaced,
  trailing dots/spaces stripped, Windows reserved names prefixed, and
  case/diacritic collisions resolved deterministically with ` (2)` suffixes.
- Frontmatter is written deterministically with `title`, `aliases`, `tags`,
  `created`/`updated` (ISO), and optional `author`, `language`, `description`.
  Unknown imported frontmatter keys are not stored in the model (see Import
  below) and are not exported.
- Phase 4 `[[wikilinks]]`, labels, heading/block anchors, inline `#tags`, and
  Markdown body are preserved verbatim.
- Notes imported with images carry those images as inline `data:image/...`
  Markdown images with the source vault path in the link title. Export decodes
  only images referenced by selected notes, writes them under their original
  safe vault path (or `attachments/<hash>.<ext>` when absent), and rewrites the
  note to a relative Markdown link. Unreferenced files are never copied.
- Excluded from export: unselected notes, highlights/annotations/positions,
  study data, settings, API keys, backups, sync metadata, shared workspace
  notes/caches, room data, cloud-only indexes, and internal document IDs.
- Limits: 10 MB per image, 500 attachments, 200 MB attachment total, 5,000
  written files, 64 MB per written file, 512 MB total. Export is cancellable
  while building selected notes and reports files, notes, attachments, skipped
  items, warnings, and bytes.

## Obsidian-compatible vault import

Open **Settings → Vault & Capture → Import Obsidian vault** (also command
palette → **Import Obsidian vault**). Web chooses a `.zip` of the vault;
desktop chooses a folder through the guarded native picker.

### Reading and limits

- ZIP entries are inspected from the central directory before decompression:
  encrypted entries/ZIP64 are rejected, entries are capped at 20,000, each
  entry at 64 MB, and total expansion at 500 MB. Unsafe paths (absolute,
  drive-prefixed, `..` traversal) fail the archive; filesystem symlinks are
  never followed. Desktop folder reads use `vault_list_files` and
  `vault_read_file` Rust commands that reject traversal, symlinks, hidden
  files, and oversize files.
- Skipped automatically: `.obsidian/`, `.trash/`, any hidden dotfile/folder,
  `__MACOSX`, and OS junk (`Thumbs.db`, `desktop.ini`, `ehthumbs.db`). Skipped
  and oversize items are reported in the summary.
- Markdown notes are capped at 5 MB each, 5,000 notes, and 200 MB total;
  attachments at 5 MB each, 200 files, and 64 MB total. Text must be valid
  UTF-8. Malformed YAML, invalid UTF-8, and oversize/unsupported files fail or
  skip per item with no partial record.

### Frontmatter, links, tags and attachments

- YAML frontmatter is parsed with the existing `yaml` dependency (no eval,
  merge keys disabled). Supported fields: `title` (fallback: filename without
  `.md`), `aliases` (string or array), `tags` (string or array; leading `#`
  stripped and de-duplicated with Phase 4 tag normalization), `created` /
  `updated` (valid dates become note timestamps; invalid dates are ignored with
  a warning), plus `author`, `language`/`lang`, and `description`. Other
  frontmatter keys are dropped safely and reported as warnings per note.
- Inline `#tags` and `[[wikilink]]`/label/heading/block syntax are already
  Phase 4 syntax and are preserved. Link resolution uses the existing
  title/alias resolver, extended to also match the note filename/path stem
  case/diacritically, so filename-targeted Obsidian links resolve; missing
  targets remain unresolved.
- `![[image.png]]` and relative Markdown image links are resolved only inside
  the chosen vault, read once, validated by image magic bytes (PNG/JPEG/GIF/
  WebP), and inlined as `data:image/...` Markdown images with the vault-relative
  source path in the link title. The original link is kept with a warning for
  missing/oversized/unsupported attachments. Non-image embeds (PDF/audio/etc.)
  are preserved as-is with a warning; note embeds (`![[Note]]`) become normal
  wikilinks with a warning. Import never fetches remote image URLs; they are
  kept as-is with a warning (existing note rendering still follows external
  image links if viewed online). The current note model has no separate attachment table, so
  inlining is the supported attachment path; export reverses it to relative
  files.
- Duplicate titles inside a vault are resolved deterministically by sorted
  vault path: the first keeps the title and later notes receive ` (2)`, ` (3)`,
  etc. with warnings.

### Conflict handling and atomicity

- Preparation scans personal library titles/aliases and paths, plus locally
  cached shared-note titles, without writing anything. The confirmation dialog
  lists would-be conflicts and the policy (default **Skip existing**):
  - **Skip existing** — leave matching notes untouched.
  - **Import as copy** — keep the existing note and add a numbered copy such as
    `Note (2)`; a colliding vault path also gets a ` (2)` filename.
  - **Overwrite existing** — explicit opt-in; replaces matching personal
    Markdown notes only. Shared-note titles, non-Markdown documents, and
    shared/cloud/room caches are never overwritten (they fall back to copy or
    skip depending on policy).
- Import runs with progress and Cancel. Notes are written one at a time
  through `putDocumentDetails` (IndexedDB transaction / SQLite transaction);
  failures leave no partial note record and are reported with the other
  errors. Already-written notes stay when cancelling. Search indexing runs per
  note and the knowledge graph is rebuilt once at the end; imports flow through
  the same document model so library search, tags, links/backlinks, backup,
  and graph reflect them.

## Documented limitations

- No live vault filesystem sync; interop is explicit import/export.
- Obsidian plugins, `.obsidian/` configuration, themes, CSS snippets, and
  community-plugin data are never read or exported.
- Non-image attachments (audio, PDF embeds, etc.) and unsupported image
  formats (SVG/BMP/TIFF) are not copied or inlined; their references are kept
  with a warning.
- Note transclusion/embed semantics are not rendered; note embeds become
  normal wikilinks.
- Unknown frontmatter keys are dropped with a warning (the current `Document`
  model has no arbitrary frontmatter field).
- Import conflict overwrites replace the existing personal note's title,
  content, tags, aliases, source path, and metadata in place (same document
  id); inbound links to a changed title are not rewritten by the batch import.

## Quick shortcut reference

| Action | Shortcut |
| --- | --- |
| Open desktop quick capture (configurable, system-wide) | `Command+Shift+Space` (macOS) / `Ctrl+Shift+Space` (Windows/Linux) by default |
| In-app Quick capture without the global shortcut | Command palette (`Ctrl/Cmd+K`) → **Quick capture** |
| Save quick-capture note | `Ctrl/Cmd+Enter` |
| Hide quick capture and keep its draft | `Esc` |
