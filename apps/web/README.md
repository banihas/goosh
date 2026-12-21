# Goosh web (`apps/web`)

The TypeScript + React web lead for Goosh: a Spotify-style desktop shell around
Goosh's Ink & Chalk ("Margin") reading room. Local-first storage, reflowed PDF
chapters, highlights, bookmarks, Text Filter and on-device narration (Web Speech
API) run in the browser; the Flutter app remains the Android client.

## Requirements

- Node 22+
- pnpm 10+ (workspace root `pnpm-workspace.yaml`)

## Commands

Run from the repository root:

```sh
pnpm install
pnpm -C apps/web dev        # local dev server
pnpm -C apps/web build      # production build (Vite + PWA service worker)
pnpm -C apps/web preview    # preview the production build
pnpm -C apps/web typecheck  # strict TypeScript check
pnpm -C apps/web test       # Vitest unit tests
```

## What is inside

- `src/styles/tokens.css` — Margin tokens ported from `DESIGN.md` and
  `lib/ui/theme.dart`: Ink & Chalk light/dark brand chrome, Paper/Sepia/Night
  reading palettes, spacing, radii, motion (reduced-motion aware), 44 px targets.
- `src/lib/` — IndexedDB persistence (`storage.ts`), pdf.js extraction
  (`pdfExtract.ts`, `extraction.ts`), code detection, narration Text Filter,
  device speech engine, contrast audit.
- `src/state/store.ts` — Zustand app store (library, import queue, reader
  details, narration, toasts, undo delete).
- `src/components/` — shell (top bar, collapsible library sidebar, right
  context panel, persistent bottom player bar) and shared UI primitives.
- `src/pages/` — Home, Library, Import, Reader, Settings.
- `public/` — bundled fonts (Literata, Atkinson Hyperlegible, Roboto Mono),
  Goosh icons, and `sample.pdf` (auto-imported on first run, bypassable).

No runtime network requests are made: fonts, icons, the pdf.js worker, the
sample PDF and the PWA app shell are all local. Cloud TTS providers, sync and
offline audio downloads are intentionally out of scope for this first ship.
