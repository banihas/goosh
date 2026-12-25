# Goosh Web Clipper (`apps/extension`)

Manifest V3 (Chrome/Chromium/Edge) extension that clips the active page
selection or a clean article view into Markdown with safe frontmatter, then
sends it to Goosh through a URL-fragment payload (`/import#clip=…`) or as a
downloaded/copied `.md` fallback.

```sh
pnpm -C apps/extension typecheck
pnpm -C apps/extension test
pnpm -C apps/extension build
```

Load `apps/extension/dist` unpacked from `chrome://extensions` with Developer
mode enabled. Permissions are limited to `activeTab`, `scripting`, and
`storage`; there are no host permissions, content scripts, background workers,
remote scripts, analytics, or network calls.

See [`docs/extension.md`](../../docs/extension.md) for install steps, privacy
notes, clip modes, payload caps, `/import` review flow, and limitations.
