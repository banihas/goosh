# Accessibility

Goosh targets **WCAG 2.2 AA** on the browser web app and the Tauri desktop app
(which embeds the same React UI). The Flutter Android client and Flutter web
preview are frozen and out of scope. This document describes how the app is
built and tested for accessibility, what was fixed in Phase 9c, and what still
needs manual verification. It is an engineering statement, not a certification.

## Approach

- **Native semantics first.** Use real `<button>`, `<a>`, `<input>`, `<select>`,
  `<textarea>`, `<dialog>`, and landmark elements before reaching for ARIA.
  ARIA is used for composite widgets (menus, combobox/listbox, tabs, switches,
  expanded disclosures) with the expected roles, states, and keyboard model.
- **Rosé Pine tokens only.** All colours come from `apps/web/src/styles/tokens.css`
  (the Margin design system in `DESIGN.md`); no one-off colour literals are added
  for accessibility fixes. Contrast is verified over the tokens in both light
  and dark themes.
- **Shared fixes, not page overrides.** Dialog focus handling, load-more
  controls, sidebar/library paging, tabs, route titles, and reduced-motion
  guards are implemented in shared components/styles.
- **Automated checks supplement live testing.** `axe-core` runs in jsdom on
  representative rendered screens; jsdom cannot compute paint/layout, so
  contrast is also checked mathematically over tokens and verified live in
  Chrome, and keyboard/zoom passes are manual/browser checks.

## Automated coverage

| Suite | What it checks |
| --- | --- |
| `apps/web/src/test/accessibility.test.tsx` | `axe-core` with the WCAG 2.0/2.1/2.2 A+AA rule tags on rendered DOM for the app shell, Library, Sidebar/TopBar, toasts, NotePage (editor + preview + backlinks), SearchPage idle/results, RetrievePage, Settings (Appearance and Vault & Capture), ImportPage, ClipImportPage, PublishPage (static + hosted tabs), Workspaces and Workspace detail gates, Shared note gate, Join workspace gate, Live rooms and Room invite/member gates, RoomSidePanel, CommandPalette, ShortcutsDialog, QuickCaptureDialog, Home, Reader (text document), Ask, Review, Progress and Study routes. Also covers route `document.title` derivation and Modal focus trap/restore with an `h2` dialog title. |
| `apps/web/src/test/contrast.test.ts` | Existing Rosé Pine chrome/reader/bookplate pair audit plus a semantic CSS-variable check over `tokens.css`: text/muted/accent/danger/warning/success/info on every surface ≥ 4.5:1; focus ring and outlines ≥ 3:1 in Rose Pine, Moon and Dawn. |
| Existing interaction tests | Library pagination, note autosave, search navigation, room panels, embedded playback and settings flows are covered by the wider `pnpm -C apps/web test` suite. |

**jsdom / axe limitations:** `color-contrast` is disabled in jsdom because it
cannot compute rendered colours/layout; contrast is covered by the token test
above and by live Chrome `axe.run` results recorded under
`/Users/Banihas/firstmate/data/goosh-scale-a11y/`. Canvas/PDF drawing,
CodeMirror layout/IME, real screen-reader output, and browser zoom rendering are
not faithfully simulated in jsdom and remain manual checks.

**Live Chrome verification (Phase 9c):** on the production build with a
10k-document seeded library, axe-core (WCAG 2.0/2.1/2.2 A+AA tags with
`color-contrast` enabled, injected from local `node_modules`) reported **0
violations across 16 rendered routes**. Keyboard checks confirmed the skip
link is the first Tab stop with a visible 2px focus ring, Tab order reaches the
main controls, the command palette traps Tab/Shift+Tab inside its dialog, and
Escape closes it and restores focus to the invoking button. A 360 CSS px
viewport pass (200% zoom equivalent) found no document/main horizontal
overflow or clipped controls on 13 routes after changing Settings tabs to wrap.
The live pass surfaced and fixed four issues not caught by jsdom: player cover
accessible-name mismatch, Progress review CTA accessible-name mismatch, an
unstyled `.btn-secondary` gray fallback (4.04:1), and the backlink `<mark>`
gold contrast (1.24:1 → ≥5.3:1 with a 30% gold/panel mix). Evidence:
`live-check-notes.md`, `live-axe-final.json`, `live-reflow-400.json`,
`live-reflow-360.json`, screenshots and focus captures under
`/Users/Banihas/firstmate/data/goosh-scale-a11y/`.

## Fixes implemented in Phase 9c

- **Route titles:** `apps/web/src/lib/pageTitle.ts` + `App.tsx` set
  `document.title` per route, including note/reader titles and gates.
- **Landmarks and headings:** skip link + `<main id="main-content">`, `<header>`,
  `<aside>`, `<nav>` landmarks; dialogs use a labelled `h2` heading (`Modal`,
  CommandPalette, ShortcutsDialog).
- **Dialogs and focus management:** `Modal` now uses `aria-modal`, focuses the
  intended control, traps Tab/Shift+Tab, closes on Escape via `onCancel`, and
  restores focus to the invoking control. CommandPalette does the same and
  leaves the listbox option rows out of the Tab order.
- **Command palette semantics:** combobox input with `aria-expanded`,
  `aria-controls`, `aria-autocomplete`, `aria-activedescendant`; listbox/option
  rows with `aria-selected`; Home/End plus existing Arrow/Page/Enter/Escape
  keys.
- **Tabs:** Publish tabs and Room side-panel tabs use `role="tablist"`/`tab`,
  roving `tabIndex`, `aria-selected`, `aria-controls`/`aria-labelledby`, and
  Arrow/Home/End keyboard navigation.
- **Bounded lists:** Library grid/list renders 48 items initially and Sidebar
  40, with a labelled “Show more … (N remaining)” button; collection and queue
  document pickers page at 50. This keeps DOM size and keyboard traversal
  bounded at 10k documents.
- **Visible focus:** global `:focus-visible` ring; CodeMirror note/shared-note
  editors now keep a visible focus ring instead of `outline: none`; icon buttons
  retain the 44px target.
- **Reduced motion:** global reduced-motion token overrides were already in
  `tokens.css`; programmatic smooth scrolling in the text reader and room
  follow/scroll-to-percent now uses instant scrolling when `prefers-reduced-motion`
  is set.
- **Live regions:** existing toast/status/error regions were verified; note
  save status, library count, search/retrieve counts, import progress, room
  connection/state and quick-capture feedback are announced.
- **Labels and states:** verified real labels for inputs/selects, `aria-pressed`
  toggles, accessible names on icon-only buttons, and `aria-current` nav state.

## Manual verification checklist

Run before a release and record results in the task evidence folder:

1. **Keyboard only (browser + desktop webview):** Tab through skip link →
   TopBar → Sidebar → main routes; verify visible focus at each stop. Open
   Command palette (`Ctrl/Cmd+K`) and shortcuts (`?`); verify Arrow/Home/End,
   Enter and Escape, that Tab stays inside the dialog, and focus returns to the
   trigger. Open Library metadata, delete confirmation, Collections/Queue and
   Quick capture dialogs; verify Escape closes and focus returns. In Reader and
   room views, verify all controls are reachable, follow/listen toggles expose
   pressed state, and tab arrow keys switch panels.
2. **200% zoom / reflow:** In Chrome set zoom to 200% (or narrow the viewport to
   ~320–400 CSS px) and check Library, Reader (text and PDF), Notes, Search,
   Retrieve, Publish, Settings, Import, Workspaces, Shared note and Rooms for
   horizontal scrolling, clipped controls, hidden primary buttons, and
   overlapping text. Capture screenshots.
3. **Screen-reader smoke:** With VoiceOver (macOS) or Narrator (Windows), confirm
   page titles, landmarks, heading order, dialog names and focus return, note
   editor label/read-only state on shared notes, live-region announcements for
   saves/import progress/search counts, and room connection/follow state.
4. **Contrast spot checks:** Toggle Rose Pine, Moon and Dawn; inspect focus ring,
   muted text, disabled buttons, placeholder text, selection/tint rows, danger
   banners and graph/search highlights.

## Known limitations

- **Automated coverage is representative, not exhaustive:** axe runs on selected
  rendered states (including gates/empty states and fixtures), not every
  transient UI permutation. Canvas PDF pages, CodeMirror IME/selection
  behaviour, actual screen readers, and live multiplayer presence are not
  exercised by jsdom tests.
- **Inline text controls:** Inline wikilinks and short inline buttons inside
  prose are exempt from the 24×24 pointer-target minimum under WCAG 2.5.8
  (inline exception); primary icon buttons and compact controls use 44px or at
  least 24px targets.
- **Android/Flutter:** frozen and not part of this conformance scope.
- **Cloud/backend-only surfaces:** hosted server pages and Chrome-extension
  popup/options pages have their own tests/styles; this document covers the
  Goosh app surfaces in `apps/web` (browser + desktop webview).
