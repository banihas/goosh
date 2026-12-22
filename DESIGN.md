# Goosh — Design System ("Margin")

## Direction

**Margin — the private reading room.** Paper belongs to the reader; ink belongs
to the tool. Brand chrome is an editorial Ink & Chalk surface, while the three
reading themes stay warm and functional. One graphic system: the **voice
ribbon** (a 3 px bookmark ribbon with a notched end) paired with a bookplate
page and monogram. No mascots, no glassmorphism, no texture behind running
text.

**Web shell.** Three quiet panels on the chrome backdrop: the library rail
(280 px, collapses to 72 px), the main reading/library surface, and a compact
book context panel (304 px, collapses to 56 px; collapsed by default on Home
and Reader so the page and hero lead). Surfaces are flat and hairline-separated
— no nested cards, no one-sided accent stripes, no radial hero glows. Home
leads with one featured book, its resume/read action, and a compact chapter
list; repeated "continue listening"/shelf blocks and competing header buttons
stay out. The bottom narration transport is 76 px high with speed, voice
source, and one overflow menu for narration settings, fullscreen, and stop.
Reader uses a single-row top bar (Contents, Appearance, Search, Bookmark,
Listen, More tools) with labels shown only when the pane is wide enough.

## Source of truth

The Flutter client's tokens live in `lib/ui/theme.dart` (`PageVoiceBrand`,
`PageVoiceTokens`, `ReaderPalette`, `PageVoiceType`, `PageVoiceSpace`,
`PageVoiceRadii`, `PageVoiceMotion`, `PageVoiceTargets`,
`PageVoiceBookplates`); the React web lead ports the same Margin tokens to
`apps/web/src/styles/tokens.css` and adds the web type scale (`--text-xs`
through `--text-3xl`) and shell geometry (`--topbar-h`, `--player-h`,
`--sidebar-w`, `--right-w`). The Tauri desktop app embeds the React web build
and shares those tokens. Widgets/components use the semantic roles; raw color
literals and ad-hoc font sizes belong nowhere else.

Goosh was formerly PageVoice: internal Dart class names (`PageVoice*`) are kept
to avoid churning the Flutter client and tests; user-visible names are Goosh.
See the technical identity table in `README.md`.

### Color — brand chrome (Ink & Chalk)

| Role | Light | Dark |
| --- | --- | --- |
| Ink (text/brand) | `#1B2430` | `#F0F1EC` (chalk on ink) |
| Scaffold | `#F0F1EC` (chalk) | `#111214` |
| Surface | `#F9FAF7` | `#1B2430` (ink) |
| Accent text / selected | `#A8341C` | `#E39A62` |
| Accent fill / `onPrimary` | `#B83C22` / `#FFFFFF` | `#E39A62` / `#1B2430` |
| Bright vermilion (large/bold/non-text fills only) | `#D4532E` | `#D4532E` |
| Muted text | `#5A5F66` | `#B4BBC4` |
| Success / offline | `#2F6F6A` | `#7CC4BC` |
| Hairline / divider | `#D5DAD2` | `#34404E` |
| Selected tint | `#F1E3DD` | `#3B3738` |
| Spine rail | `#F0F1EC` | `#1B2430` |

`#B83C22` passes 4.5:1 on chalk/surface and white `onPrimary` passes on it;
selected/tinted rows use the deeper `#A8341C` (or dark `#E39A62`) so normal
text stays above 4.5:1. State is never conveyed by color alone: selected rows
and current items use the tinted selected surface with weight, a check glyph
or accent icon, and `aria-current`/`aria-pressed` plus `Semantics.selected`;
no one-sided stripe is used as a selection marker.

### Color — reading themes

| Theme | Background | Ink | Surface | Accent | onAccent | Muted | Success |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Paper | `#FAF8F3` | `#1D1D1F` | `#FFFFFF` | `#A8341C` | `#FFFFFF` | `#6E6A62` | `#2F6F6A` |
| Sepia | `#F3EAD8` | `#3A2F24` | `#FBF3E4` | `#964016` | `#FFFFFF` | `#655543` | `#2F6F6A` |
| Night | `#111214` | `#E8E6E1` | `#1B1D21` | `#E39A62` | `#1B2430` | `#9A9892` | `#7CC4BC` |

Every ink/muted/accent/onAccent pair, plus active TOC text on an
accent-tinted row, highlight backgrounds, and narration highlights, is
asserted at >= 4.5:1 in `test/theme_tokens_test.dart`.

### Bookplates

Missing covers use `BookplateCover`: deterministic FNV-1a seed from the book id
selects a chalk (`#F0F1EC`/`#1B2430`) or ink (`#1B2430`/`#F0F1EC`) plate with a
Literata monogram, title, author, accent rule, and the voice ribbon on the
end edge (RTL-ready). Both palettes pass 4.5:1 in light and dark app themes.
Rendered page-1 covers remain preferred.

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
- Surface style: flat paper surfaces with one level of elevation — panels and
  cards use a 1 px hairline with no wide shadow; popovers, menus, and toasts
  carry `--shadow-pop`; covers carry `--cover-shadow`. No hairline-border +
  wide-shadow cliché and no card inside a card. The desktop sidebar is an
  opaque spine rail (ink or chalk by theme) separated by a 1 px hairline; no
  `BackdropFilter`; it collapses to a 72 px icon rail whose toggle is
  keyboard-focusable, 44 pt, subtle at rest, emphasized on hover/focus, and
  labelled (`Collapse sidebar` / `Expand sidebar`).
- The right context panel is a compact flat summary (72×96 cover, title,
  author, progress, plain meta line, Resume/Listen/queue actions, expandable
  description) followed by hairline-separated Contents and Annotations
  sections; it uses no nested cards or pill clusters.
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

- Minimum pointer target: **48 dp Android**, **44 pt web pointer**; ~8 dp
  spacing. Enforced on compact mini-player controls, speed control, book-tile
  actions, theme swatches, sidebar rows, TOC rows, segmented controls, and all
  new controls. Compact mode never shrinks targets.
- Custom interactive widgets carry explicit `Semantics`: sidebar destinations
  (button + selected), book covers (`Open <title> by <author>`, button +
  hint), grouped title/author/progress, theme swatches (button + selected +
  label), TOC rows (button + selected + label), page navigation (button +
  enabled/disabled), and reader transport controls.
- Keyboard in the reader: arrows/PageUp/PageDown, Escape (closes contents /
  fixed TOC), and Space play/pause when focus is not inside editable or
  selection text (`EditableText`), preserving arrow navigation and copy.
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
  close on Escape and Android back, exclude background controls from pointer
  and semantics, and restore focus to the invoking control on close.
- Flutter web semantics are enabled at app startup; there is no accessibility
  placeholder step. The React web lead (`apps/web`) exposes native HTML/ARIA
  semantics and keyboard focus across its shell, reader, and dialogs.

### Layout and text scaling

- Top bar and footer use intrinsic/min-height layouts with wrapped footer runs
  at large text scale; segmented controls and settings rows wrap instead of
  clipping. Verified at 200% text scale and 320 px width on shell, speech,
  sync, reader, appearance sheet, contents, fixed TOC, search, export, Text
  Filter, library dialogs, and ribbon transport.
- Library book tiles mark the current reading/listening book with an accent
  edge, `Current · N% read` label, and list-item semantics, and expose a
  per-item listen/resume control beside the book actions menu.
- Reader surfaces set system bar icon brightness from the active reading
  palette so Android status/navigation icons stay legible when Paper/Sepia
  reading differs from the app's dark chrome.
- Unsupported options (Two-page spread on Android/narrow web, or while
  Original page is visible) are disabled in place with an explanation.
- Start/end directional spacing, positioning, text alignment, timeline
  mapping, ribbon anchoring, and directional icon mirroring are used for RTL
  readiness; widget tests force `TextDirection.rtl` across key screens.

## Audio depth

- **Word-level progress:** when cached alignment sidecars or platform boundary
  events provide reliable timing, the active sentence keeps its accent 0.26
  tint while the active word adds an accent 0.46 tint plus a solid accent
  underline (contrast asserted at >= 4.5:1 for Paper/Sepia/Night in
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
- **Transport:** the narration transport shows a plain-language
  `transport-voice-cast` line when a cast is alternating, while the existing
  voice-source chip, speed, sleep/repeat, timeline, and Retry/Use device voice
  error actions keep working. Offline uncached cloud text surfaces the
  existing error actions with clear offline copy.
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
`apps/web/public/favicon.png`, `apps/web/public/icons/`, `web/favicon.png`,
`web/icons/Icon-192.png`,
`Icon-512.png`, `Icon-maskable-192.png`, `Icon-maskable-512.png`, Android
legacy mipmaps (mdpi–xxxhdpi), adaptive icons
(`mipmap-anydpi-v26/ic_launcher.xml` with foreground, background, and
monochrome vector layers), and the dark-aware launch screen
(`drawable*/launch_background.xml`, `drawable-night/`, `values-night/colors.xml`
and `values-night/styles.xml`). PWA maskable icons keep the mark inside the
central safe zone.

## Accessibility commitments

- WCAG 2.2 AA on web: 4.5:1 normal text / 3:1 large text and non-text
  affordances, 200% zoom/reflow, 44 pt pointer targets, visible focus,
  non-color-only state, reduced motion, explicit control labels and states.
- Android: TalkBack labels/states/actions, 48 dp targets, 200% font scale,
  no clipped bars, and dark-aware launch.
- Automated coverage lives in `test/theme_tokens_test.dart`,
  `test/accessibility_ui_test.dart`, and web tests under
  `apps/web/src/test/` (contrast/tokens, storage, extraction, TTS, sync,
  backup, OCR helpers, and export); runtime checks are captured in the ship's
  Chrome and emulator proof. Placeholders use `--muted` (never UA gray) so
  every input passes 4.5:1 in Ink and Chalk chrome.
- Web reader toolbar: one row at wide widths with Contents, Appearance,
  Search, Bookmark, Listen, and a More tools menu (Text Filter, Original page,
  Reading ruler); labels appear when the reader pane is at least 1080 px wide
  and icon-only tools keep tooltips, 44 px targets, and `aria-pressed` state.
  The reading sheet and its next-section divider inherit the active reader
  theme tokens.
- The static docs site (`site/`) follows the same Ink & Chalk palette, bundled
  Literata/Atkinson Hyperlegible fonts, 44 px targets, visible focus rings, and
  reduced-motion handling, with no external requests or scripts.
