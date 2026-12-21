# Goosh

Goosh is a private, local-first PDF reading room with reflowed chapters,
highlights, and text-synced narration on web and Android. PDFs, extracted
content, and narration caches stay on the device; optional sync matches PDFs by
content hash and never uploads the PDF files.

Product context: [PRODUCT.md](PRODUCT.md). Design system: [DESIGN.md](DESIGN.md).

The web lead now lives in [`apps/web`](apps/web/README.md) (TypeScript + React,
Vite, pnpm workspace). The Flutter app remains the Android client and its
current web preview stays as-is.
