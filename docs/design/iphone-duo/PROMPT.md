# Task: optimise CineFilm for iPhone Duo

I'm getting an iPhone Duo, Apple's folding iPhone. CineFilm runs in Safari on it. Make it work well on both screens and in the folded poses.

This builds on the Ambient restyle (`docs/engineering/ambient-restyle-plan.md`), which has landed. Use its tokens and components; this changes layouts only.

Plan it in `docs/engineering/iphone-duo-plan.md`, following CLAUDE.md, and deliver it as small PRs (suggested split at the end).

## The device (from Apple's Safari 27.1 notes and the HIG)

**Safari viewport sizes, in CSS pixels:**

| Pose | Width | Height, Safari bars shown (`svh`) | Height, bars hidden (`lvh`) |
|---|---|---|---|
| Outer screen (closed), portrait | 382 | 580 | 618 |
| Outer screen, landscape | 594 | 368 | 406 |
| Inner screen (open), portrait | 669 | 867 | 902 |
| Inner screen, landscape | 951 | 585 | 620 |
| Inner screen, two apps side by side | 385 | 571 | 609 |

- **Safari's controls on the outer screen** sit in a strip on the right-hand side, not at the bottom.
  - `index.html` already sets `viewport-fit=cover`, so content can extend under them.
  - Today we only pad for `safe-area-inset-top` and `-bottom`. **Add `env(safe-area-inset-left/right)`** to the page gutters, the header, the player bars and anything fixed, so nothing sits under the side controls.
- **The fold:** Apple doesn't publish its position in pixels. Treat it as the centre of the inner screen and read the real rectangles from the API below.
- **Fold detection is experimental** in Safari 27.1 and off by default. I'll enable it on my phone under Settings > Apps > Safari > Advanced > Feature Flags ("Device Posture API" and "Viewport Segments API").
  - CSS: `@media (device-posture: folded)`, `@media (horizontal-viewport-segments: 2)` (folded like a book, the fold running top to bottom) and `@media (vertical-viewport-segments: 2)` (folded like a laptop, the fold running across).
  - Environment variables: `env(viewport-segment-width 0 0)`, `env(viewport-segment-right 0 0)`, `env(viewport-segment-left 1 0)`, `env(viewport-segment-bottom 0 0)`, `env(viewport-segment-top 0 1)` and so on.
  - JS: `window.viewport?.segments` (an array of DOMRects) and `navigator.devicePosture?.type` with its `change` event.
  - **Everything must work without these.** The folded layouts are progressive enhancement; with the flags off, a folded phone gets the open-flat layout.
- **Apple's guidance to follow:**
  - Avoid big layout changes when the phone folds: move only what's needed.
  - Keep controls in the same relative places across poses.
  - Use an even number of grid columns on the inner screen, so nothing is cut by the fold.
  - Keep important content and controls out of the fold region.

## What's in this bundle

| File | Shows |
|---|---|
| `screens/01-closed-home.png` | Outer screen, 382 × 618: Home |
| `screens/02-closed-film-detail.png` | Outer screen: film page (scrolled in full) |
| `screens/03-open-home.png` | Inner screen, portrait, 669 wide: Home |
| `screens/04-book-film-detail.png` | Inner, portrait, folded like a book: the film page in two halves |
| `screens/05-laptop-player.png` | Inner, landscape, folded like a laptop: the film on top, controls below |
| `screens/06-open-landscape-library.png` | Inner, landscape, 951 wide: Library, six columns |
| `reference/DU*.dc.html` | Static source with exact values. Read it for values; don't port the format. |

## Layout tiers (replace the ad-hoc breakpoints)

The CSS has about a dozen different width breakpoints today (600, 601–719, 601–899, 601–999, 601–1199, 1023, 720…). Consolidate them into named tiers in one place: custom media, or a shared partial plus a `state/` helper for JS. **Width decides the tier; height adjusts within it.**

| Tier | Widths | Covers | Gutters | Poster columns |
|---|---|---|---|---|
| Compact | ≤ 440 | Outer portrait (382), side by side (385), all other iPhones | 16 | 3 |
| Medium | 441–760 | Inner portrait (669), outer landscape (594), small tablets | 20 | 4 |
| Wide | 761–1199 | Inner landscape (951), small laptops | 24 | 6 |
| Desktop | ≥ 1200 | As today | 40 | 8 |

**Short heights** (≤ 640 tall, i.e. the outer screen and any landscape phone): hero panels become a strip, not full height (see 1 below). Keep the existing `max-height: 500px` landscape-phone handling, moved into this system.

## 1 · Closed: outer screen (`01`, `02`)
- **Header:** 56px tall, with the wordmark (or the back button on inner screens) and the search and Admin icons, each 44px. On the right, add `safe-area-inset-right`.
- **Home:**
  - On a short screen the resume panel is **not** full height. It becomes the film's backdrop as a rounded 16:8 strip.
  - Under the strip, in order: "Continue watching", the title (30px wide type), progress with "1h 12m left", then Resume and Details as two equal 48px buttons.
  - Continue watching then starts on the first screen, scrolling sideways.
  - **Check:** at 382 × 580, Resume and the start of the next row are visible without scrolling.
- **Film page:**
  - Back button, then the backdrop strip, then the title (28px, wraps), meta and ratings.
  - Then the progress line, then "Resume part 2" and "From the start" side by side.
  - The editions are two tiles side by side (name, "Default" tag, runtime).
  - Then Story, then Cast in two columns.
- **Other screens:** they use the Compact tier as on any iPhone, with the side inset added.

## 2 · Open flat: inner screen, portrait (`03`)
This is the **Medium** tier.
- **Header:** the wordmark, then Home and Library as a segmented group, then the icons.
- **Home:**
  - The resume panel is full width, 430px tall, with the title at 46px.
  - Continue watching is **2 across**, and theme and Recently added rows are **4 across**, as grids rather than sideways scrollers.
- **Film page:** **two columns**, exactly as in `04`, but with a normal 24px gap.
  - The left column holds what you act on: back, picture, title, meta, ratings, progress, Resume and Play from the start.
  - The right column holds what you read: the edition chooser, Story, Cast and details.
- **Library:** 4 columns.
- **Admin:** the rail collapses to the tab row, as on phone.
- **Player:** the normal player.

## 3 · Folded like a book (`04`)
- **Condition:** `horizontal-viewport-segments: 2`.
- **Film page:**
  - The two columns from section 2 snap to the two segments. Left column: `width: env(viewport-segment-width 0 0)`. Right column: starts at `env(viewport-segment-left 1 0)`.
  - The gap becomes the fold width, so **nothing moves except the gap.**
  - The right column's top lines up with the picture in the left column.
- **Library:** 4 columns snap 2 and 2 to each side of the fold.
- **Home:** the resume panel and the rows split 2 and 2 the same way. The panel's text stays in the left half.
- **Admin:** the rail sits in the left segment and the content in the right. This is the one place the folded layout differs from open flat; it's worth it.
- **Dialogs** (Edit editions, Fix match, search): these become full-screen sheets and never straddle the fold. Put them in the right-hand segment, as iOS moves sheets off the fold.

## 4 · Folded like a laptop: the player (`05`)
- **Condition:** `vertical-viewport-segments: 2` while playing. This is the reason to fold it: stand it on a train table.
- **Top half (segment 0 0):**
  - **Video only:** the film fitted, letterboxed on black, never under the fold. No overlays, and no auto-hiding controls up here.
  - Subtitles render inside the video box.
- **Bottom half (segment 0 1):** the controls, **always visible** (no auto-hide in this pose), on `#0B0B0C`:
  - **Row 1:** the back button ("Details"), the title, then the clock on the right: "1:12:04 of 2:44:00" in tabular numbers.
  - **Row 2:** the scrubber, 8px tall with a 24px knob, the full width.
  - **Row 3, left:** back 10 s, pause and forward 10 s, as 64px buttons, with pause white (primary).
  - **Row 3, right:** Quality, Audio and Subtitles, each a row of one-tap 44px buttons. The current one is white. There's no menu to open.
- **Moving between poses:**
  - Folding or unfolding **never interrupts playback**: no reload, no re-buffer, no seek.
  - A rotation or resize mustn't restart the `<video>` element or the hls.js instance. Lay out around them.
  - Opening flat returns to the normal player with its usual auto-hide.

## 5 · Open in landscape (`06`)
This is the **Wide** tier.
- Header with 24px gutters.
- Library: 6 columns. Home rows: 6 posters and 3 Continue-watching frames.
- Film page: the desktop layout at 951px, with the aside below 1000px wide going under the main column.
- **Player:** normal. Safari's controls may be at the side, so inset the player bars by `safe-area-inset-left/right`.

## 6 · Everywhere
- Grids on Medium and Wide use **even** column counts.
- **Back button:** the same corner and the same rules as before. On the outer screen, check it clears the camera at top left; use `safe-area-inset-top/left`.
- **Fixed or sticky elements** (toasts, the step-down message, the search sheet, the sticky footer in Edit editions) take the side insets.
- **Rotating, folding and unfolding keep state:** scroll position, open dialog, form contents, the playing film. Test on a resize from 382 to 669 to 951 and back.

## Testing
- **Unit-test the tier helper and the segment-reading helper** in `state/` (no JSX), with fake `window.viewport.segments` and `matchMedia`. Cover:
  - a book fold (two side-by-side rects)
  - a laptop fold (two stacked rects)
  - flat (one rect)
  - flags off (`undefined`)
- **Component tests:**
  - The player keeps the same `<video>` element and current time across a simulated posture change.
  - The laptop-fold layout puts the controls in the lower segment and turns auto-hide off.
- **Playwright,** at 382 × 580, 594 × 368, 669 × 867, 385 × 571 and 951 × 585:
  - no horizontal scroll
  - Resume visible without scrolling on Home
  - grids have even columns at Medium and Wide
  - back button positions match across film, person and player
- **Simulator:** `env()` segment variables can't be faked in Playwright, so add a CSS test hook (`data-segments="book|laptop"` on `<html>`, set from the JS helper) and drive the folded layouts through it in tests. Note in the plan that Xcode 27.1's Device Hub can simulate the Duo for a final manual check.

## Done when
- All six screens match on the sizes above.
- The folded layouts work with the Safari flags on and fall back cleanly with them off.
- No content sits under Safari's side controls or the camera.
- Playback survives every fold, unfold and rotation.
- The breakpoints are consolidated into the four tiers.
- `docs/design/handover/README.md` gains an "iPhone Duo" section with these screens.

## Suggested PRs
1. **Tiers:** the four named tiers, migrating the existing breakpoints (no visual change at today's phone and desktop sizes), plus side safe-area insets.
2. **Medium and Wide layouts:** Home, film page in two columns, Library 4/6 columns, Admin tabs.
3. **Short-height Home and film page:** the outer screen (`01`, `02`).
4. **Posture helpers:** `state/` helpers for segments and posture, the `data-segments` hook and their tests.
5. **Book fold:** film page, Library, Home and Admin.
6. **Laptop fold:** the player (`05`), with the playback-continuity tests.
7. **Docs:** the handover README section and the plan doc closed out.
