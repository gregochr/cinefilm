# iPhone Duo plan

Make CineFilm work well on Apple's folding iPhone: the closed outer screen, the open inner screen both ways up, and
folded like a book or a laptop. The brief is `docs/design/iphone-duo/PROMPT.md` ("the brief"), the boards are
`docs/design/handover/screens/iphone-duo/*.png`, and exact values are in `docs/design/iphone-duo/reference/*.dc.html`
(read them for values; never port the format). Where this plan and the brief differ, this plan wins, and says why.

Thirteen PRs, one after another, frontend only. No API, database or backend change.

**Built on 2026-12-28, not yet seen on a device** (see Risks). How it looks and behaves is in the handover, §4b.

## Decisions (planner)

1. **Layouts only.** Every control, word and behaviour stays unless the brief or a decision below names it. Where a
   board contradicts a settled decision in the handover or `ambient-restyle-plan.md`, the settled one wins:
   - no part numbers ("Resume part 2" on boards 02 and 04 stays "Resume Extended Edition from 2:25:00");
   - "See all" keeps today's words and rule; the row's sub-line keeps the count;
   - the Library's own controls (the boards' "Not watched", "Genre") keep today's words and order;
   - the header keeps its search field at Wide and Desktop. At Medium it is the folded 44px button it is today.
2. **The tiers are literal media queries, held in place by a test.** Plain CSS cannot share a media query between
   files, and `@custom-media` would need a new CSS compiler that the tests' own stylesheet reader does not have. So
   `state/tiers.js` is the one place that names the tiers and their edges, and `styles/tierGuard.test.js` fails on any
   width or height query that is not one of them.

   | Name | Query |
   |---|---|
   | Compact | `(max-width: 440px)` |
   | Medium | `(min-width: 441px) and (max-width: 760px)` |
   | Wide | `(min-width: 761px) and (max-width: 1199px)` |
   | Desktop | `(min-width: 1200px)` |
   | Medium and up, Medium and down, Wide and up, Wide and down | `(min-width: 441px)`, `(max-width: 760px)`, `(min-width: 761px)`, `(max-width: 1199px)` |
   | Short | `(max-height: 620px)`, alone or with a tier |
   | Tall (not short) | `(min-height: 621px)`, with Medium only (the film page's two columns) |
   | Very short (a phone on its side) | `(max-height: 500px)`, alone, with a tier or with `(orientation: landscape)` |
   | Upright, Wide and down | `(max-width: 1199px) and (orientation: portrait)` |
   | Tiny (a zoomed or very old phone) | `(max-width: 360px)` |

   Short is 620, not the brief's 640: the Duo is never taller than 620 where it is short, and some small iPhones have
   windows on both sides of 640 as Safari's bars come and go, which would change the hero while scrolling. An iPhone SE
   may still sit on both sides of 620: the closed screen's lower edge, below, settles that.

   The closed screen's own layout (L5) is narrower than Compact and Short: 376 to 440 wide (`QUERIES.closed`), so
   that no phone 375 wide or less changes layout at 620.

   Tiny is not a tier: it only keeps words from being cut, as today. Container queries are free: they follow a
   component's box, not the screen.
3. **What moves when the old edges go.** Today's phones (440 and under) and desktops (1200 and over) look the same
   after L1, except that the Library is 8 posters across from 1200 rather than from 1320 (the brief's table). Between
   them the brief's tiers apply: 441 to 600 stops being "phone", and from 1000 to 1199 the film page's details go
   under the main column and Admin's sections are tabs, as they are below 1000 today. Old edge to new:

   | Old | New |
   |---|---|
   | 600/601 | 440/441 |
   | 719/720, 767 | 760/761 |
   | 840 (Edit editions' rows), 899 to 1024 (one column, tabs, hero gradients), 960 (player button words) | 1199/1200 |
   | 899 (Continue watching 2 by 2, and the poster grid) | 760 |
   | 900 upright (the slow-connection card) | Upright, Wide and down |
   | 1179/1180, 1319 | 1199/1200 |

   **Inputs are 16px or more on every touch screen**, not only at phone width: under that, iOS zooms the page on focus,
   and the Duo is wider than a phone tier in three of its poses.
4. **Side insets.** `--cf-edge-left` and `--cf-edge-right` are `max(var(--cf-gutter), env(safe-area-inset-*) + 8px)`,
   used by everything that touches a side: page, header, heroes, rows that bleed, player bars, toasts, sheets,
   dialogs, the tab bar. With no inset they are the gutter. The header also takes `env(safe-area-inset-top)`.
5. **"Short" is a strip only at Compact.** At 382 wide the picture is a 16:8 strip with the words under it. A 16:8
   strip 951 wide would fill the 585px window by itself, so at Medium and Wide a short window keeps the words on the
   picture and makes the panel lower, so that the next row's heading shows. Tall phones keep today's hero.
6. **Two short words on the closed film page.** Two equal buttons 170px wide cannot hold "Resume Extended Edition from
   2:25:00". There, and only there, they read "Resume" (or "Play") and "From the start". The time left is on the line
   above and the edition is pressed below.
7. **Where the brief names no place for a film-page control:** Mark as watched and Dim the lights stay with the
   buttons (left column); the Quality, Subtitles and Audio pickers stay after the editions (right column), followed by
   Story, Cast, the file line, "Edit editions…", details and the collection. That is today's order in the page, so the
   reading and Tab order never change with the layout.
8. **Continue watching shows 3 at Wide and 4 elsewhere**, and "See all" appears when the films are more than the hero
   and the cards shown. Three is odd: the brief asks for it, and at Wide the fold runs across, so it cuts no column.
   A turn of the phone animates no card, and focus on the card that goes moves to the last one still shown.
9. **One source for the fold.** `components/usePosture.js` works out `book`, `laptop` or `flat`, and
   `components/PostureAttribute.jsx` writes it to `<html data-segments="book|laptop">` (no attribute when flat). All folded CSS hangs on that attribute, never on the
   media queries directly, so a test drives the same rules the phone does. Where the fold *is* comes from tokens that
   read `env(viewport-segment-*)`, with the middle of the window as the fallback. Pure logic is in `state/posture.js`;
   the hook that touches the window is in `components/`, because `state/` has no DOM access (`AGENTS.md` rule 3).
   Tests may override the fold tokens on `<html>` to give the fold a width.
   - It reads `window.viewport?.segments` first: two rects side by side are a book, two stacked a laptop. Without it,
     it asks the two `viewport-segments` media queries. `navigator.devicePosture?.type === 'continuous'` means flat
     whatever the segments say. Anything missing, empty or odd is flat.
10. **The fold can be faked for real in Chromium.** The brief says it can't: the DevTools protocol's
    `Emulation.setDeviceMetricsOverride` takes a `displayFeature`, which sets the segments, the media queries and the
    `env()` values together, and `Emulation.setSafeAreaInsetsOverride` sets the side insets. The layout checks use
    both, and set `data-segments` by hand only where that is not enough.
11. **Laptop fold, the player.** The `<video>` keeps its place in the tree and only its box changes; the resume still
    and the tap surface take the same box. In the lower half:
    - the choices are rows of buttons with `aria-pressed`, as segmented controls are (`AGENTS.md` rule 2), scrolling
      sideways when there are many. A quality's detail ("pre-made") stays in its accessible name;
    - **no panel is ever open in this pose.** Folding with the panel open closes it and moves focus to the current
      choice in the matching row. A, Q and the slow card's "Choose quality" only move focus to a row, and choosing
      keeps focus on the button pressed. So nothing that waits for the panel to close is held back;
    - an owner's subtitle timing buttons and "Subtitles are wrong" follow the subtitle choices in their row;
    - the quality line ("Quality Auto (1080p)", "Remote", "Slow") stays under the title: it is the only remote cue.
      The timing readout, the two subtitle problems, and the "worker offline" and "stopped" notes share one line
      under the rows, with the roles they have today;
    - mute, volume and Fullscreen are not on the board: fullscreen would undo the pose, and iPhone volume is the side
      buttons. While folded the F key does not enter container fullscreen, and folding leaves it; iPhone's own video
      fullscreen is as it was (the player has no M key);
    - "no overlays up here" covers messages too. Preparing, loading and reconnecting show as words beside the title.
      The toast, the step-down message and every card (end, stopped, unavailable, slow connection, where are you) lie
      in the lower half;
    - with Safari's bars showing the half is about 292px tall. Everything fits, or the lower half scrolls; the title
      row, scrubber and play buttons are never what is scrolled away.
12. **Layout checks in CI.** `frontend/e2e/` holds Playwright checks against the fixtures build, in a CI job of their
    own. They measure (overflow, positions, column counts); they compare no screenshots. The repo pins Playwright, the
    first browser test dependency; it is a dev dependency only. The planner waits for the job on every PR of this series;
    making it a required check is a repository setting, left to the owner.
13. **The handover follows the code.** It says "Phone (≤ 600px)" and "Under 1000px" today: each phase updates the lines
    it makes untrue, and Z0 adds the section.

## Phases

Each is one PR of 1,500 changed lines or fewer with its own changelog entry, branched from the updated `main`.

| Phase | What |
|---|---|
| D0 | This plan and the design bundle |
| L1 | The four tiers, the guard, every breakpoint migrated, side insets (split into a and b if over the limit) |
| L2 | The Playwright layout checks and their CI job |
| L3 | Medium and Wide: Home, header, Library, Admin |
| L4 | Medium: the film page in two columns |
| L5 | The closed screen: Home and the film page at short heights |
| S1 | Posture: `state/posture.js`, `usePosture`, `data-segments`, the fold tokens |
| S2a | Book fold: film page, Library, Home, Admin and the header |
| S2b | Book fold: search, dialogs, sheets, menus and toasts |
| S3a | Laptop fold: `PlayerDesk.jsx` whole (title, scrubber, buttons, choice rows, notes) with its tests, not used yet |
| S3b | Laptop fold: the player switches to it: the video's box, focus, no auto-hide, the cards and messages, continuity |
| S3c | Laptop fold: the audio track already playing restarts nothing, an Unmute on the desk, no container fullscreen while folded, the sign-in card compact and below the fold, Escape on the end card keeps focus |
| Z0 | Handover "iPhone Duo" section, this plan closed out |

### L1: tiers and insets

- `state/tiers.js`: the edges, the queries in decision 2, `tierOf(width)`. `components/useTier.js` follows
  `matchMedia` as `usePhoneLayout` does (Desktop where it is missing). `usePhoneLayout` asks for Compact.
- Every width and height query in `styles/` moves to an allowed one, by the table in decision 3.
- Gutters 16, 20, 24, 40. Library columns 3, 4, 6, 8.
- The header at Medium has less room than it had at 601: at 441, with a back button or the wordmark, the nav, search
  and either Admin or a viewer's "Sign out", nothing overflows and every target stays 44px.
- Proof that nothing moved: screenshots of every screen at 390 × 844 and 1440 × 900 from before the change, compared
  with after.
- Tests that name an old query move with it. The contrast tests' worked widths include 441, 760, 761, 1199 and 1200.

### L2: layout checks

- Sizes: 382 × 580, 594 × 368, 669 × 867, 385 × 571, 951 × 585, and 390 × 844 and 1440 × 900 as the ones that must not
  change. For overflow only, also 441, 760, 761 and 1199 wide.
- On Home, Library, a film, a person, Admin and the player: no sideways scroll; nothing under a faked 60px right inset
  or a 24px left one; the back button in the same place on the film, person and player.
- On a resize 382 → 669 → 951 → 382: scroll position within the page, an open dialog and what was typed in it, and the
  same `<video>` element. What a later phase makes true is added by that phase: Resume above the fold and even
  columns (L3, L5).

### L3: Medium and Wide

- **Home, Medium:** hero 430px, title 46px; Continue watching 2 across; every poster row a grid 4 across. **Wide:** 3
  and 6 across. At short heights the hero is lower (decision 5).
- **Header:** at Medium, wordmark 22px, nav, then the buttons, as board 03; 64px tall. At Wide 24px gutters.
- **Library** 4 and 6 across; Collections tiles an even number. Person and collection pages use the same grid.
- **Admin:** tabs at Medium and Wide.

### L4: the film page at Medium

- `.film` is a grid of two equal columns 24px apart: the picture, title, details, ratings and the play block in the
  left; the rest in the right, its top level with the picture's. The words are under the picture, not on it, and the
  header lies on the film's tint rather than on artwork. Title 28px, breaking inside a word only when it must; at the
  narrow end (188px a column) the buttons stack and their words wrap.
- The page is restructured once, for every tier, without changing the order of anything in it. Compact, Wide and
  Desktop look as they did: `.film__body` holds the play block, the rest and the aside as grid areas, the aside beside
  the first two on Desktop, with `auto 1fr` rows so that a tall aside never stretches the play block. Positions at
  1440 are compared before and after.
- A Medium window that is also short keeps the words on the picture and one column (decision 5).
- The loading skeleton takes the same shape.

### L5: the closed screen

- The closed screen (`QUERIES.closed`: 376 to 440 wide and up to 620 tall), as boards 01 and 02: header 56px, the
  strip, the words under it, two equal 48px buttons. On Home, Resume and the start of the next row are on the first
  screen at 382 × 580 with the tab bar showing.
- Film page: title 28px, two edition tiles side by side, cast in two columns, the words of decision 6.

### S1: posture

- As decision 9. The hook listens to `resize`, both media queries and `devicePosture`'s `change`. `PostureAttribute` is
  mounted once in `App` (the player is outside `Layout`), and removes the attribute when it goes.
- Unit tests: book, laptop, flat, flags off (`undefined`), an empty list, three rects, posture `continuous`, and a
  change while mounted.

### S2a and S2b: book fold

- The two halves are the two segments; content stays 16px clear of the fold. **Film page:** the columns snap to them,
  so only the gap moves. **Grids of 4:** 2 and 2. **Home:** the hero's words stay in the left half.
  **Admin:** the sections in the left half as a rail, the content in the right.
- **The header** ends its left group 16px before the fold and starts its buttons after it. Toasts sit in the right half.
- **Search:** the header shows the button that opens the search sheet, in place of the field and its dropdown, which
  would lie across the fold. Closing a sheet whose opener is gone (opened closed, then unfolded) puts focus on the
  header's search control, or on the Library, whose header has none, on the page's own search field. Opening a result
  from it does not.
- **Dialogs, the search sheet and phone sheets** fill the right-hand half, in their Compact layout. The half is 325px
  wide but the window is not, so `styles/bookFold.css` and `styles/bookSheets.css` repeat the phone rules, and unit
  tests fail if the two copies part. Folding with one open keeps it open, with its focus and what was typed.

### S3a and S3b: laptop fold

- As the brief's §4 and decision 11. The controls are their own component, `components/PlayerDesk.jsx`, in place of
  the two bars, and take the same handlers, so nothing about playback is decided twice.
- `useAutoHide` is told never to hide in this pose. Opening flat shows the bars and starts the usual 3 seconds.
- Tests: the same `<video>` element, no `load()`, no seek and no new session across flat → laptop → flat, and with a
  panel open; choices, keys and disabled qualities as in the panel; focus is not lost when the controls change.

## Risks

- **No device yet.** Sizes and insets are from the brief. Before relying on it, look at it by hand in Xcode 27.1's
  Device Hub, which simulates the Duo, and then on the phone with both Safari flags on and off: the side strip, the
  camera beside the back button, a fold during playback.
- **An iPhone SE's window may cross 620px as Safari's bars hide.** Settled for L5 by the closed screen's 376px lower
  edge: a phone 375 wide or narrower keeps the ordinary layout on both sides of 620.
- **Folding re-lays the page mid-film.** The one thing that must not break is playback, so S3b gets two reviewers.
