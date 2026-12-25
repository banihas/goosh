# Web clipping extension and `/import` receiver

Goosh Phase 9b adds a Manifest V3 browser extension (**Goosh Web Clipper**, in
`apps/extension`) and a local `/import` clip review receiver in the web/desktop
app. Clip the current page selection or a clean article view into Markdown
with safe frontmatter, then send it to Goosh with one click.

Nothing here adds a backend, account requirement, schema, edge function, sync
change, or telemetry. The extension works offline with no account, and the
shared payload format lives in `packages/clip-format` (imported by the
extension and re-exported for the web app at
`apps/web/src/lib/clip/payload.ts`).

## Install and build

The extension is a separate pnpm workspace package (`apps/extension`), built
locally with Vite. It is **not** published to the Chrome Web Store in this
slice, and no signing/publishing automation is included.

```sh
pnpm install
pnpm -C apps/extension typecheck
pnpm -C apps/extension test
pnpm -C apps/extension build      # writes loadable unpacked dist/
```

Load it unpacked in Chrome, Chromium, or Edge (Chrome 102+):

1. Open `chrome://extensions` (Chrome/Chromium) or `edge://extensions` (Edge).
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select `apps/extension/dist`.
4. Pin **Goosh Web Clipper** to the toolbar, open its options, and set your
   Goosh app URL (default `http://localhost:5173` for local development, or
   your self-hosted/cloud URL).

The build copies only local HTML/CSS/JS/PNG files into `dist/`; the post-build
verification step checks the manifest, permissions, referenced assets, absence
of host permissions/content scripts/background workers, and absence of
inline scripts or remote assets.

### Permissions and privacy

- Manifest permissions are exactly `activeTab`, `scripting`, and `storage`.
  There are **no** `host_permissions`, **no** content scripts running on pages,
  and no background service worker.
- The popup injects the bundled `extractor.js` into the active tab on demand
  with `chrome.scripting.executeScript` only when you open the popup or change
  clip mode. It reads only visible page content and a small allowlist
  of attributes (`href`, `src`, `alt`, `datetime`/meta tags); it never reads
  form values, password fields, cookies, storage, or auth tokens.
- No remote scripts, no CDN, no `eval`/`new Function`, no analytics or
  telemetry, and no network requests to any service. All code is bundled
  locally in `dist/`.
- Options (Goosh app URL, default tags, default clip mode) live in
  `chrome.storage.sync` with `chrome.storage.local` fallback; they stay in the
  user's browser profile and are not sent anywhere.
- The popup footer states: “Reads only this tab when you click; sends nothing
  to a server.”

## Clipping

### Modes

- **Selection** (default): if the active tab has a non-empty selection (and
  it is not inside hidden/chrome content), converts the selected fragment to
  Markdown. If nothing is selected, it falls back to **Article** mode with a
  visible notice (`No text selected — clipped the article instead.`).
- **Article**: prefers `<article>`, then `<main>`/`[role=main]`, then a scored
  candidate block based on paragraph count/length and link density. Full-page
  fallback uses this same root.

Extraction removes `script`, `style`, `noscript`, `iframe`, `object`/`embed`,
`svg`/`math`/`canvas`, `form`/`input`/`select`/`textarea`/`button`, `nav`,
`header`, `footer`, `aside`, `[hidden]`, `[aria-hidden="true"]`,
`contenteditable`, inline `display:none`/`visibility:hidden`, and a
conservative set of share/comment/ad/newsletter/related/sidebar tokens.

### Markdown conversion

- Supported formatting: headings, paragraphs, emphasis/strong/strikethrough,
  inline code, fenced code blocks (language from `language-*` classes),
  blockquotes, ordered/unordered/nested lists, hard line breaks, links, images,
  and best-effort tables.
- Links and images resolve relative URLs against the document base and emit
  only absolute `http:`/`https:` URLs. `javascript:`, `data:`, `vbscript:`,
  `file:`, `mailto:` and other schemes render as plain text; `data:`/unsafe
  images keep only their alt text. Credentials in URLs are rejected.
- Text is Markdown-escaped (`\`, `&`, `<`, `>`, `` ` ``, `*`, `_`, `[`, `]`,
  `#`, `|`, `~`, plus leading list/ordered markers) so Markdown syntax cannot
  be smuggled in from page text. The only HTML-like output is normal Markdown
  syntax and code fences.
- Metadata: title (`og:title`/Twitter title/document `<title>`/`<h1>` fallback),
  canonical URL (`og:url`/canonical/location), site name, author, description,
  and published date (`article:published_time`, `<time datetime>`,
  `datePublished`). Titles/descriptions collapse whitespace and strip control
  characters.
- Caps: Markdown body is capped at **500,000 characters** and payloads at
  **1,000,000 encoded characters**. Extraction truncates when needed and shows
  a truncation notice; oversized Save to Goosh payloads show a clear error and
  direct the user to Download `.md` or Copy Markdown.

### Popup

The popup (about 380 px wide) provides:

- Mode toggle (**Selection** / **Article**), with a hint when no text is
  selected.
- Editable title and comma-separated tags (default tags from options are
  pre-filled).
- Expandable read-only Markdown preview rendered as escaped text with
  character/tag counts.
- **Save to Goosh**: encodes the payload and opens
  `<gooshAppUrl>/import#clip=...` in a new tab, with a sent confirmation.
- **Download .md** and **Copy Markdown** fallbacks. Both produce an
  Obsidian-compatible file: safe JSON-quoted YAML frontmatter (`title`,
  `source`, `clipped`, `tags`, optional `author`/`publishedAt`) plus the clean
  Markdown body. Copy uses the Clipboard API with an `execCommand` fallback.
- **Goosh settings** opens the options page.

Restricted pages (`chrome://`, extension pages, the Web Store, etc.) show a
clear “can't read this page” error with Retry and settings actions. If the
active tab is an HTTP(S) page but extraction finds no readable text, the popup
explains that instead of returning an empty clip.

### Options page

- **Goosh app URL**: required `http://`/`https://` URL. Trailing slashes, query
  and hash are stripped; credentials and non-web schemes (`javascript:`,
  `file:`, `data:`, `ftp:`) are rejected. `localhost`/IP literals default to
  `http://`; other bare hosts default to `https://`. `http://localhost:5173`
  is allowed for local development.
- **Default tags**: added to new clips (comma/space-separated, normalized and
  deduplicated).
- **Default clip mode**: Selection or Article.
- **Save settings** validates and persists; **Reset to defaults** restores the
  form values (save to keep).

## Save to Goosh payload and `/import`

### Payload format v1

`ClipPayloadV1` in `packages/clip-format/src/payload.ts`:

```ts
interface ClipPayloadV1 {
  v: 1;
  title: string;
  markdown: string;
  url?: string;
  source?: string;
  siteName?: string;
  author?: string;
  publishedAt?: string;
  tags?: string[];
  clippedAt: string;      // ISO-8601
  selection?: boolean;
}
```

Encoding is JSON → UTF-8 → gzip via `CompressionStream` → base64url. When
compression streams are unavailable, encoding falls back to uncompressed
base64url and the fragment carries `&z=0`. The fragment format is:

```text
#clip=<base64url>          # gzip-compressed (default)
#clip=<base64url>&z=0      # uncompressed fallback
```

Decoding validates version/types, strips control characters, normalizes tags,
rejects unknown/invalid fields, enforces the Markdown/encoded caps, and bounds
gzip inflation (4 MB decompressed cap, streamed and cancelled early on
overflow) so a decompression bomb cannot exhaust memory. Errors distinguish
empty, malformed base64, invalid JSON, bad timestamp, unsupported version,
oversize, decompression failure, and unsupported compression.

### Address-bar and privacy behavior

- The payload travels only in the **URL fragment** (`#clip=...`), which
  browsers do not send to servers. The receiver never reads clip data from the
  query string or server logs.
- After reading the fragment, `/import` removes it from the address bar with
  `history.replaceState` (and a router replace) so the payload does not linger
  in history or back/forward navigation.
- `/import#clip=...` works signed-out and signed-in; the same route works in
  the Tauri desktop webview when its local web build is opened at `/import`.
- The receiver makes **no network requests**. Markdown preview uses the
  existing safe renderer with images disabled: remote images render as inert
  alt-text placeholders and are not fetched; raw HTML (`<script>`, `<iframe>`,
  `<img onerror>`) stays text; `javascript:`/`data:` links render as blocked
  text. Scripts never execute.

### Review and import flow

- The review page shows editable title and tags, the source URL as a hostname
  link (`target="_blank" rel="noopener noreferrer"`), optional author/date,
  suggested tag chips from the payload (toggleable), character/block/word
  counts, and the inert Markdown preview.
- **Duplicate titles:** if a personal Markdown note with the same title exists
  (case-insensitive), a notice explains that importing will create a copy with
  a ` (2)`/` (3)`… suffix. The import button reads **Import as copy** and never
  overwrites the existing note.
- **Import note** creates a normal personal Markdown note through the existing
  store path (`createNote`), so it appears in the library, local search, tags,
  links/backlinks, the knowledge graph, retrieval indexes, and backups. The
  clean Markdown body is stored (frontmatter is not kept inline, matching
  Obsidian interop imports); `title`, `tags`, `author`, and `sourceUrl` are
  stored on the document model (`Document.sourceUrl`). The note is indexed
  immediately, and double-submit is guarded while the write is in flight.
- Success shows **Open note** (`/note/<id>`) and **Import another**.
- Errors (malformed base64, bad gzip, oversized payload, empty/missing hash)
  show a clear message with steps to open a clip from the extension or paste
  Markdown below.

### Manual fallback

`/import/clip` (also linked from the existing `/import` capture page) and the
error state of `/import#clip=...` expose a paste-Markdown form with optional
title/tags. Pasted Markdown may include simple YAML frontmatter
(`title`, `tags`, `author`); it is parsed fail-closed with the existing
Markdown importer parser, stripped from the stored body, and shown in the same
review UI before import. Manual imports create the same normal personal note
and honor the duplicate-title copy rule.

URL clipping in the desktop app, file import, paste HTML, and the existing
`/import` multi-format queue remain available; the existing `/import` page is
shown unless the URL carries `#clip=...`, or you navigate to `/import/clip`.

## Limitations

- Chrome/Chromium/Edge MV3 is the target. Firefox portability is out of scope
  in this slice.
- No PDF clipping, OCR, or rendering of pages to images; clip the text view.
- JavaScript-rendered or lazy-loaded content only clips if it is already in the
  live DOM (the extractor runs on the current page, not a fresh fetch).
- Images remain remote `http(s)` Markdown URLs; the extension does not download
  them and the receiver does not fetch clip content automatically.
- Selection conversion is best-effort for partial nodes across complex layouts;
  tables are emitted as simple Markdown tables.
- The extension is built and loaded unpacked locally; Chrome Web Store
  publication/signing, performance audits, and signed release automation are
  later slices.
- Media (video/audio), embedded frames, canvas/SVG charts, form controls, and
  hidden/sensitive fields are intentionally omitted.

## Verification

Extension unit tests (Vitest + jsdom) cover payload round-trips, unicode,
oversize/bomb handling, malformed payloads, frontmatter escaping, selection
conversion, article root scoring, chrome/script/hidden/form stripping, URL
scheme filtering, Markdown escaping, caps, empty-page errors, settings URL/
tag validation, storage persistence/fallback, and manifest/page invariants.
Web tests cover receiver decode/hash clearing, inert hostile Markdown, manual
paste, duplicate copies, double-submit guarding, search indexing, desktop
runtime rendering, and responsive CSS. Live Chrome verification of `/import`
(with saved payload fixtures, screenshots, and notes) is recorded under the
task evidence directory.
