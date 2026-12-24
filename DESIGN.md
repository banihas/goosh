# Goosh — Design System ("Margin")

## Direction

**Margin — the private reading room.** The page belongs to the reader; the
tool stays quiet around it. Goosh uses the official **Rosé Pine** palette
(`rosepinetheme.com/palette`) across both reading surfaces and app chrome. The
three selectable themes are **Rosé Pine Moon** (default, soft dark), **Rosé
Pine** (dark), and **Rosé Pine Dawn** (warm light); the selected theme styles the
reading page and the surrounding chrome together. One graphic system: the
**voice ribbon** (a 3 px bookmark ribbon with a notched end) paired with a
bookplate page and monogram. No mascots, no glassmorphism, no gradients, no
neon glow, no heavy shadows, no texture behind running text.

**Web shell.** Two quiet panels on the chrome backdrop: the library rail
(280 px, collapses to 72 px) and the main reading/library surface. The reader
shows Contents in-flow beside the page when the container is wide enough, and
as a dedicated full-width view on narrow widths; Contents never covers the
reading sheet. Surfaces are flat and hairline-separated
— no nested cards, no one-sided accent stripes, no radial hero glows. Home
leads with one featured book, its resume/read action, and a compact chapter
list; repeated "continue listening"/shelf blocks and competing header buttons
stay out. The bottom narration transport is 76 px high with speed and one
overflow menu for voice source, narration settings, fullscreen, and stop; its
subtitle reads chapter plus whole-book content percentage.
Reader uses a single-row top bar (Contents, Appearance, Search, Bookmark,
Listen, More tools) with labels shown only when the pane is wide enough.

## Source of truth

The supported surfaces are **browser (web/PWA)** and **desktop (Tauri 2,
macOS + Windows)**. The React client in `apps/web` is the source of truth for
the Margin tokens in `apps/web/src/styles/tokens.css`, including the web type
scale (`--text-xs` through `--text-3xl`) and shell geometry (`--topbar-h`,
`--player-h`, `--sidebar-w`). The Tauri desktop app embeds the React web build
and shares those tokens (including the window background). Components and the
note editor/Markdown preview use the semantic roles; raw color literals and
ad-hoc font sizes belong nowhere else.

The frozen Flutter client's tokens remain in `lib/ui/theme.dart`
(`PageVoiceBrand`, `PageVoiceTokens`, `ReaderPalette`, `PageVoiceType`,
`PageVoiceSpace`, `PageVoiceRadii`, `PageVoiceMotion`, `PageVoiceTargets`,
`PageVoiceBookplates`) until a separate archive decision; Flutter/Android is
not a supported surface and is not developed or documented as one. Goosh was
formerly PageVoice: internal Dart class names (`PageVoice*`) are kept with the
frozen sources; user-visible names are Goosh. See the technical identity table
in `README.md`.

### Color — official Rosé Pine palette

| Token | Rosé Pine (main) | Rosé Pine Moon | Rosé Pine Dawn |
| --- | --- | --- | --- |
| base | `#191724` | `#232136` | `#FAF4ED` |
| surface | `#1F1D2E` | `#2A273F` | `#FFFAF3` |
| overlay | `#26233A` | `#393552` | `#F2E9E1` |
| muted | `#6E6A86` | `#6E6A86` | `#9893A5` |
| subtle | `#908CAA` | `#908CAA` | `#797593` |
| text | `#E0DEF4` | `#E0DEF4` | `#464261` |
| love | `#EB6F92` | `#EB6F92` | `#B4637A` |
| gold | `#F6C177` | `#F6C177` | `#EA9D34` |
| rose | `#EBBCBA` | `#EA9A97` | `#D7827E` |
| pine | `#31748F` | `#3E8FB0` | `#286983` |
| foam | `#9CCFD8` | `#9CCFD8` | `#56949F` |
| iris | `#C4A7E7` | `#C4A7E7` | `#907AA9` |
| highlight-low | `#21202E` | `#2A283E` | `#F4EDE8` |
| highlight-med | `#403D52` | `#44415A` | `#DFDAD9` |
| highlight-high | `#524F67` | `#56526E` | `#CECACD` |

Semantic roles are deliberate: **love = danger**, **gold = warning**,
**rose = accent**, **pine/foam = success/info** (foam in the dark themes, pine
in Dawn for AA), and **iris = focus**. Because several official Dawn accents
fall below 4.5:1 as normal text on its light ground, Dawn derives accessible
text/fill roles by mixing official rose/love/gold/iris toward its text color
(`#79586B`, `#78516C`, `#775D53`, `#6F6189`); Moon lightens love to `#F091AD`
so danger text passes on its overlay. Dark chrome muted text derives from
subtle/text (`#B8B5CD`), and selected/hover surfaces stay dark enough for
danger/love text. Every derived value is asserted in the contrast audits.

### Color — brand chrome (paired with the reading theme)

| Role | Rosé Pine Dawn (light) | Rosé Pine (dark) | Rosé Pine Moon (dark) |
| --- | --- | --- | --- |
| Scaffold / spine | `#FAF4ED` / `#FFFAF3` | `#191724` / `#1F1D2E` | `#232136` / `#2A273F` |
| Panel / panel-high | `#FFFAF3` / `#F2E9E1` | `#1F1D2E` / `#26233A` | `#2A273F` / `#393552` |
| Hover / selected | `#EFE6DE` / `#F2E9E1` | `#302D45` / `#302D45` | `#2F2C44` / `#3A3751` |
| Text / muted | `#464261` / `#6F6189` | `#E0DEF4` / `#B8B5CD` | `#E0DEF4` / `#B8B5CD` |
| Accent text & fill / on-accent | `#79586B` / `#FFFAF3` | `#EBBCBA` / `#191724` | `#EA9A97` / `#232136` |
| Danger / danger-bg | `#78516C` / `#E9DFDD` | `#EB6F92` / `#3B2536` | `#F091AD` / `#3B2A41` |
| Warning | `#775D53` | `#F6C177` | `#F6C177` |
| Success & info | `#286983` | `#9CCFD8` | `#9CCFD8` |
| Focus ring | `#6F6189` | `#C4A7E7` | `#C4A7E7` |
| Outline / hairline | `#797593` / `#DFDAD9` | `#908CAA` / `#403D52` | `#908CAA` / `#44415A` |

The separate dark/light chrome toggle is gone: Rosé Pine and Moon use dark
chrome, Dawn uses light chrome, and the reading page switches with it. State is
never conveyed by color alone: selected rows and current items use the tinted
selected surface with weight, a check glyph or accent icon, and
`aria-current`/`aria-pressed` plus `Semantics.selected`; no one-sided stripe is
used as a selection marker.

### Color — reading themes

| Theme | Background | Ink | Surface | Divider | Accent | onAccent | Muted | Success | Highlight | Narration |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Rosé Pine | `#191724` | `#E0DEF4` | `#1F1D2E` | `#403D52` | `#EBBCBA` | `#191724` | `#908CAA` | `#9CCFD8` | gold `#F6C177` @ 38% | iris `#C4A7E7` @ 18% |
| Rosé Pine Moon | `#232136` | `#E0DEF4` | `#2A273F` | `#44415A` | `#EA9A97` | `#232136` | `#B8B5CD` | `#9CCFD8` | gold `#F6C177` @ 38% | iris `#C4A7E7` @ 18% |
| Rosé Pine Dawn | `#FAF4ED` | `#464261` | `#FFFAF3` | `#DFDAD9` | `#286983` | `#FFFAF3` | `#6F6189` | `#286983` | gold `#F6C177` @ 38% | pine `#286983` @ 18% |

The reading ruler uses the active theme's accent at low alpha with a 1 px
accent edge; user highlight swatches use gold, love, foam, and iris. Every
ink/muted/accent/onAccent pair, chrome role pair, focus ring, outline,
highlight, word narration, and search highlight is asserted at >= 4.5:1 (3:1
for non-text) in `apps/web/src/test/contrast.test.ts` and
`test/theme_tokens_test.dart`.

### Bookplates

Missing covers use `BookplateCover`: deterministic FNV-1a seed from the book id
selects a Rosé Pine Dawn (`#FAF4ED` ground, `#464261` ink, `#286983` accent) or
Rosé Pine main (`#1F1D2E` ground, `#E0DEF4` ink, `#EBBCBA` accent) plate with a
Literata monogram, title, author, accent rule, and the voice ribbon
(`#B4637A` / `#EB6F92`) on the end edge (RTL-ready). Both palettes pass 4.5:1
for text and 3:1 for the ribbon. Rendered page-1 covers remain preferred.

### Typography

- **Product voice / display:** Literata (bundled, SIL OFL), weights 500/600 for
  wordmark, screen/page titles, headings, and bookplate art. No italic-serif
  display cliché.
- **UI face:** Atkinson Hyperlegible (bundled, SIL OFL, Braille Institute),
  replacing Inter in all new/migrated UI. Files:
  `assets/fonts/AtkinsonHyperlegible-*.ttf` and
  `assets/fonts/OFL-AtkinsonHyperlegible.txt`. Legacy persisted `Inter` reader
  settings decode to `Atkinson Hyperlegible`.
- **Code:** Roboto Mono.
- **UI scale:** label 12/13, body 14/15, title 17/20, headline 26/32, exposed
  as `--text-xs` through `--text-3xl` in `apps/web/src/styles/tokens.css`.
  Minimum UI text is 12 px; body roles are 14/15 px; all text meets >= 4.5:1.
  Short functional all-caps labels only (`CONTINUE READING`,
  `PRIVATE READING ROOM`) at 12 px/600 with tracking. Headings use
  `text-wrap: balance` and paragraphs `text-wrap: pretty`; settings prose stays
  near a 52ch measure and the reader column stays at its chosen `ch` measure.

### Spacing, radii, elevation

- Spacing: 2, 4, 8, 12, 16, 24, 32, 48 (`PageVoiceSpace`).
- Radii: 6 (covers/thumbnails), 8 (controls/rows), 12 (panels/cards), 16
  (dialogs), pill (`PageVoiceRadii`).
- Surface style: flat Rosé Pine surfaces with one level of elevation — panels
  and cards use a 1 px hairline with no wide shadow; popovers, menus, and toasts
  carry a restrained `--shadow-pop`; covers carry `--cover-shadow`. No
  gradients, neon glow, or heavy shadows. No hairline-border +
  wide-shadow cliché and no card inside a card. The desktop sidebar is an
  opaque spine rail (Rosé Pine panel token) separated by a 1 px hairline; no
  `BackdropFilter`; it collapses to a 72 px icon rail whose toggle is
  keyboard-focusable, 44 pt, subtle at rest, emphasized on hover/focus, and
  labelled (`Collapse sidebar` / `Expand sidebar`).
- Reader Contents is a flat in-flow column with a header Study action, a
  searchable active-section TOC with a labelled search field, clear control,
  and result count, bookmarks, highlights, and annotation export; the pinned
  Contents preference keeps it docked beside the page on wide windows. On
  narrow windows it becomes a full-width contents view rather than an overlay.
- Zen mode hides the app top bar, library rail, bottom player, reader toolbar,
  and page/chapter navigation while keeping the reading sheet and a minimal
  exit control; Esc, F, the exit control, and the command palette toggle it.
- Segmented controls are borderless groups of 44 px rounded buttons; the
  active segment uses the selected tint and an inset accent ring rather than
  a wrapper card. Settings use underline tabs and flat hairline-separated
  groups.
- Actions use one accent fill per group: the primary action uses the solid
  accent (`FilledButton`) and secondary actions use the tonal
  `primaryContainer` style (`PageVoiceTheme.tonalButtonStyle`); disabled
  labels stay readable (>=3:1 against their disabled surface).

### Motion

- **Page settle** (`140 ms`, fade + 2 px translate) for cards, bookplates, and
  overlays (`PageSettle` in `lib/ui/motion.dart`).
- **Ribbon/paragraph crossfade** (`160 ms`) for narration subtitle changes.
- Page turns remain instant (`jumpToPage`). No bounce, no pulsing dots, no
  auto-playing decorative motion.
- `MediaQuery.disableAnimations` / platform Reduce Motion resolves all
  durations to zero (instant cuts) and disables sheet, dialog, settle, ribbon,
  and crossfade animations.
- Fast local loads use static skeletons instead of whole-screen spinners.

### Touch targets, semantics, keyboard

- Minimum pointer target: **44 px browser/desktop pointer**; ~8 px spacing.
  Enforced on compact mini-player controls, speed control, book-tile actions,
  theme swatches, sidebar rows, TOC rows, segmented controls, note editor
  controls, and all new controls. Compact mode never shrinks targets. The
  frozen Flutter sources retain their 48 dp target constants but are not part of
  current scope.
- Custom interactive widgets carry explicit `Semantics`: sidebar destinations
  (button + selected), book covers (`Open <title> by <author>`, button +
  hint), grouped title/author/progress, theme swatches (button + selected +
  label), TOC rows (button + selected + label), page navigation (button +
  enabled/disabled), and reader transport controls.
- Keyboard in the reader: arrows/PageUp/PageDown, horizontal wheel/swipe page
  turns in paged layouts, Escape (exits Zen mode, closes contents / fixed TOC),
  and Space play/pause when focus is not inside editable or selection text
  (`EditableText`), preserving arrow navigation and copy.
- Screen titles, sheet/dialog titles, and the reader chapter running head carry
  header semantics. Sliders merge a label + visible value + slider role;
  switches pair with labels. Inline errors, import progress, search results,
  save/delete confirmations, and narration state changes use live regions
  (`NarrationStatusAnnouncer` is the single app-wide narration live region).
- Focus indicators use a 2 px token-high-contrast ring (`PageVoiceFocusRing`
  for custom controls; focused `side` borders for Material buttons) meeting
  >=3:1 non-text contrast. Component boundaries use the >=3:1 outline, and
  slider/switch/progress tracks, reading-ruler borders, and ribbon/timeline
  strokes all meet >=3:1.
- Modal overlays (narrow/desktop contents drawers, modal bottom sheets, dialogs,
  and popovers) trap focus while open, expose a labelled scrim where modal,
  close on Escape, exclude background controls from pointer and semantics, and
  restore focus to the invoking control on close.
- `apps/web` exposes native HTML/ARIA semantics and keyboard focus across its
  shell, reader, note editor/preview, and dialogs. Frozen Flutter semantics are
  not part of current supported surface checks.

### Layout and text scaling

- Top bar and footer use intrinsic/min-height layouts with wrapped footer runs
  at large text scale; segmented controls and settings rows wrap instead of
  clipping. Verified at 200% text scale and 320 px width on shell, speech,
  sync, reader, appearance sheet, contents, fixed TOC, search, export, Text
  Filter, library dialogs, and ribbon transport.
- Library book tiles mark the current reading/listening book with an accent
  edge, `Current · N% read` label, and list-item semantics, and expose a
  per-item listen/resume control beside the book actions menu.
- Reader surfaces set system bar icon brightness from the active Rosé Pine
  theme. The selected theme also drives app chrome (Rosé Pine and Moon dark;
  Dawn light), so reading surfaces and shell stay consistent.
- Unsupported options (Two-page spread on narrow web/desktop, or while
  Original page is visible) are disabled in place with an explanation.
- Start/end directional spacing, positioning, text alignment, timeline
  mapping, ribbon anchoring, and directional icon mirroring are used for RTL
  readiness; widget tests force `TextDirection.rtl` across key screens.

## Audio depth

- **Word-level progress:** when cached alignment sidecars or platform boundary
  events provide reliable timing, the active sentence keeps its accent 0.26
  tint while the active word adds an accent 0.36 tint plus a solid accent
  underline (contrast asserted at >= 4.5:1 for Rosé Pine/Moon/Dawn in
  `test/theme_tokens_test.dart`). Providers with missing, partial, or malformed
  timings fall back to the sentence-range/whole-segment highlight; user
  highlights stay yellow, search stays success-tinted with a solid underline,
  and bookmarks stay dashed. Word updates never create extra live-region
  announcements.
- **Speech settings:** Pitch & pauses card (labelled slider with visible value,
  segmented pause options with visible duration, redesigned disabled state for
  cloud pitch with explanation), Voice cast card (segmented Off/By paragraph/
  By chapter with secondary-voice dropdown and fallback summary), Pronunciation
  dictionary card (add/edit/delete, enable switch with text state, search,
  dialogs), Offline audio card (cost/network confirmation checkbox, progress
  with Cancel/Retry/Dismiss), and Narration cache card (total plus per-book
  rows with Remove confirmation and orphan clean-up). All use existing
  spacing/type/target tokens, wrap at 320 px / 200% text scale, and avoid
  fixed-height rows.
- **Transport:** the narration transport shows chapter plus whole-book content
  percentage and a plain-language `transport-voice-cast` line when a cast is
  alternating, while speed, sleep/repeat, timeline, and Retry/Use device voice
  error actions keep working. Voice-source provider, status, and voice/model
  details open from the More menu’s Voice source entry. Offline uncached cloud
  text surfaces the existing error actions with clear offline copy.
- **Data/cache:** pronunciation dictionary lives in synced `ttsJson`; no
  database migration is required. Narration cache keys keep the existing
  `v1` payload and hash the spoken (pronunciation-applied) text plus the active
  cast voice, so unchanged books reuse existing cached clips. Downloaded clips
  are ordinary cache rows with per-book accounting and confirmation-gated
  removal; orphaned rows/files are pruned on load and through the cache
  clean-up action.

## Brand assets

The in-app Goosh mark (`PageVoiceMark`/`PageVoiceWordmark` in
`lib/ui/brand.dart`, and the matching React `BrandMark` in
`apps/web/src/components/BookCover.tsx`) matches the generated assets:
`apps/web/public/favicon.png` and `apps/web/public/icons/` (the supported
browser/desktop assets). PWA maskable icons keep the mark inside the central
safe zone. The frozen Flutter sources also retain `web/favicon.png`,
`web/icons/`, Android legacy mipmaps/adaptive icons, and the dark-aware launch
screen until a separate archive decision.

## Accessibility commitments

- WCAG 2.2 AA on browser and desktop: 4.5:1 normal text / 3:1 large text and
  non-text affordances, 200% zoom/reflow, 44 px pointer targets, visible focus,
  non-color-only state, reduced motion, explicit control labels and states.
  Notes add a labelled title, tags, editor, preview, and source controls with
  keyboard access and responsive layouts at narrow and wide widths.
- Automated coverage lives in web tests under `apps/web/src/test/`
  (contrast/tokens, storage migrations, Markdown rendering, notes, extraction,
  TTS, sync, backup, OCR helpers, and export) plus Rust desktop/core tests;
  runtime checks are captured in browser proof. Placeholders use `--muted`
  (never UA gray) so every input passes 4.5:1 in Rosé Pine chrome. Frozen
  Flutter widget/accessibility tests under `test/` are not part of active CI.
- Web reader toolbar: one row at wide widths with Contents, Appearance,
  Search, Bookmark, Listen, and a More tools menu (Text Filter, Original page,
  Reading ruler); labels appear when the reader pane is at least 1080 px wide
  and icon-only tools keep tooltips, 44 px targets, and `aria-pressed` state.
  The reading sheet and its next-section divider inherit the active reader
  theme tokens.
- The static docs site (`site/`) follows the same Rosé Pine palette, bundled
  Literata/Atkinson Hyperlegible fonts, 44 px targets, visible focus rings, and
  reduced-motion handling, with no external requests or scripts.
