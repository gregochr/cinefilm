# Task: restyle CineFilm in the "Ambient" look

Restyle CineFilm in a new visual identity called **Ambient**. Keep the app's structure, behaviour and copy. Change only the look, plus the one new behaviour below (a back button).

**Why:** the current look ("Projection Booth") came out of Claude Design, and people recognise it straight away as "a Claude design". Its giveaways are:
- the warm black background with cream text and one amber accent
- the serif titles
- small spaced-out capital labels
- monospace metadata
- outlined pill buttons
- hairline-bordered cards
- middots used as separators

Ambient removes all of them.

**In one line:** black and white, with no accent colour. The films supply the colour. Titles use a wide grotesque type.

Plan it in `docs/engineering/ambient-restyle-plan.md`, following CLAUDE.md, and deliver it as small PRs (suggested split at the end).

## What's in this bundle

| File | Shows |
|---|---|
| `screens/01-home.png`, `01p-home-phone.png` | Home: the resume hero tinted by the film, then the rows |
| `screens/02-film-detail.png`, `02p-…` | Film detail (The Two Towers): the back button, the tinted top, ratings, the edition chooser, story, cast, details and collection |
| `screens/03-player.png` | Player controls with the quality, audio and subtitles panel open |
| `screens/03b-player-buffering.png` | Buffering, plus the step-down message with "Keep 1080p" |
| `screens/03p-player-phone.png` | Phone player, landscape |
| `screens/04-library.png`, `04p-…` | Library: grid, filters and sort, one poster focused, static skeletons below |
| `screens/05-admin-todo.png`, `05p-…` | Admin To do: the left rail, groups and one action per row (on phone the sections become tabs) |
| `reference/AM*.dc.html` | Static source of each board, with exact values and copy |

The reference files use a design-tool format. Read them for values and rules, then build idiomatic React with tokens. Don't port the format.

The posters and backdrops are flat placeholder art. Real artwork goes where they sit.

**Keep the app's existing structure where the boards simplify it:**
- Collections stays a Library tab. The boards put it in the header; ignore that.
- The header keeps its search field.
- Admin keeps its current sections.

## 1. Tokens (`frontend/src/styles/tokens.css`)

Replace the palette and type, and keep the token names wherever the meaning holds, so most CSS changes for free. Then sweep the CSS for hard-coded colours.

| Token | New value | Note |
|---|---|---|
| `--cf-bg` | `#0B0B0C` | Neutral black, not warm |
| `--cf-bg-deep` | `#000000` | Player |
| `--cf-surface` | `rgba(255,255,255,.06)` | Cards and groups. **No borders.** |
| `--cf-surface-2` | `rgba(255,255,255,.08)` | Inputs, filter buttons, skeletons |
| `--cf-surface-3` | `rgba(255,255,255,.14)` | Selected row, selected edition, current nav |
| `--cf-line` | `rgba(255,255,255,.10)` | Use rarely. Separate things by surface tone and spacing, not lines. |
| `--cf-overlay` | `rgba(20,20,22,.92)` + `backdrop-filter: blur(16px)` | Player panel, toasts |
| `--cf-chip` | `rgba(0,0,0,.34)` + `blur(8px)` | Buttons over artwork (header icons, back button) |
| `--cf-text` | `#FFFFFF` | |
| `--cf-text-2` | `rgba(255,255,255,.86)` | Plot, body |
| `--cf-text-muted` | `rgba(255,255,255,.66)` | Meta and labels. Check 4.5:1 on `#0B0B0C` and over tinted heroes. |
| `--cf-text-hint` | `rgba(255,255,255,.62)` | Hint line under an Admin button |
| `--cf-amber`, `--cf-on-amber` | **Remove** | No accent colour anywhere |
| `--cf-primary` (new) | `#FFFFFF` on `#0B0B0C` text | The main button and progress fills |
| `--cf-problem` | `#F0876A` | Unchanged; problems only |
| `--cf-font-display` | `'Archivo', system-ui, sans-serif` with `font-stretch: 125%` | Titles and headings, weight 700–800 |
| `--cf-font-ui` | `'Archivo', system-ui, sans-serif` (`font-stretch: 100%`) | Everything else |
| `--cf-font-mono` | **Remove** | Use `font-variant-numeric: tabular-nums` for the player clock |
| `--cf-radius-poster` | `10px` | |
| `--cf-radius-panel` | `14px` | |
| `--cf-radius-control` (new) | `12px` | Buttons |
| `--cf-radius-pill` | **Remove** | No pills |
| `--cf-focus-ring` | `0 0 0 3px var(--cf-bg), 0 0 0 6px #FFFFFF` | Visible from the sofa |
| `--cf-focus-scale` | `1.04` | A focused poster lifts, adding `0 18px 40px rgba(0,0,0,.6)` |

**Fonts:** replace the `@fontsource` packages for Instrument Serif, Inter and IBM Plex Mono with `@fontsource-variable/archivo`, including the width axis (`wdth`), so `font-stretch: 125%` works. Remove the old packages.

## 2. Type and copy rules
- **Sentence case everywhere.** Remove every `text-transform: uppercase` and the letter-spaced label style; there are 18 in `styles/` today. Labels become 15px, weight 600, `--cf-text-muted`.
- **No middots or inline arrows as separators.** Metadata is separate items in a row with an 18px column gap (`.mrow`), so "2017 · Denis Villeneuve · 2h 44m" becomes three spans. Update the formatting helpers in `state/` that join with " · ", and their tests.
- **No monospace.** The 34 uses of `--cf-font-mono` (file names, counts, timecodes) become Archivo. Timecodes use tabular numbers.
- **Sizes:**
  - **Wide titles (`font-stretch: 125%`):**
    - Home hero title: 76px, weight 800, letter-spacing −0.035em, line-height 0.95.
    - Film title: the same; it wraps, never truncates.
    - Page titles (Library, To do): 44–48px.
    - Row headings: 26px, weight 700.
    - Section headings (Story, Cast): 20px.
  - **Regular width:** body 17px, meta 17px muted, captions 14–15px.
  - **Phone:** hero 42px, film title 34px, row headings 22px.

## 3. Components
- **Buttons:**
  - Primary: solid white with `#0B0B0C` text, 52px tall (48px in rows), radius 12, weight 700. **One per screen.**
  - Secondary: `rgba(255,255,255,.16)` fill, white text, no border.
  - Icon buttons: 48px square, `rgba(255,255,255,.12)`.
  - No outlines, no pills.
- **Back button (new, shared component):**
  - **Where it goes:** a 44px button at the **top-left corner, always in the same place**. On desktop it's the first thing in the header (the wordmark and nav move right). On phone it **replaces** the wordmark.
  - **Look:** `--cf-chip` background, a chevron icon and a label.
  - **Rule:** every screen *inside* a main section has one: film, person, collection, search results, the player. The main screens (Home, Library and its Collections tab, and the Admin sections in the rail) don't; the wordmark sits there instead.
  - **The label names where it goes:**
    - "Home", "Library", "Collections" or "Search", by where you came from
    - a person's short name, or a collection
    - "Back" when coming from another film or when a name is long
    - "Details" in the player, which goes to the film page
  - **With no history** (deep link or reload), it falls back to "Library".
  - **Going back** restores the previous screen's scroll position and filters.
  - **The player's top bar** uses the header's exact container (max 1320px, 40px gutters, 80px tall) so its back button lines up with the header's.
  - Dialogs (Edit editions, Fix match) keep × and Esc.
- **Header:**
  - Transparent over a hero. Solid `--cf-bg` elsewhere.
  - The nav is a segmented group (`rgba(0,0,0,.28)`, padding 4px, radius 12). The current item is `rgba(255,255,255,.18)`.
  - **Wordmark:** "CineFilm" in wide Archivo 800, beside a simple rounded-rectangle frame outline (3px white stroke). This replaces the amber Gate `LogoMark`, and is a stand-in until a proper logo is designed.
- **Ratings:** one tag each, the same everywhere: `rgba(255,255,255,.12)`, radius 8, 30px tall, source name muted, then the value bold, as in "IMDb **8.8**" and "Rotten Tomatoes **95%**". No icons, no stars.
- **Edition chooser (film page):**
  - **Layout:** a fieldset with the legend "Edition" and one large button per edition (`aria-pressed`), two columns on desktop and stacked on phone.
  - **Each button:** name in wide 19px, a "Default" tag (white fill, dark text, radius 7), the runtime and parts, and resume state on the right ("Part 2: 1h 30m left", "Not started").
  - **Selected:** `rgba(255,255,255,.14)` plus a 2px white ring.
  - **Behaviour:** choosing one changes what the main button plays and its label. This replaces any edition dropdown.
- **Cards and groups:** `--cf-surface`, radius 14, no border. A row inside a group has no dividers, just 14px vertical padding.
- **Filter buttons:** 44px tall, radius 10, `rgba(255,255,255,.08)`. On is white with dark text. On phone they scroll sideways.
- **Progress:** 4px tall, white fill on `rgba(255,255,255,.24)`.
- **Toasts and player panels:** `--cf-overlay` with blur, radius 14–16. No borders.

## 4. The film's colour
- **Home hero and film page:** full-bleed backdrop. On top of it:
  - a left-to-right darkening gradient for the text: `linear-gradient(90deg, rgba(11,11,12,.78) 0%, rgba(11,11,12,.3) 50%, transparent 75%)`
  - a bottom fade into the page
  - on phone, the fade comes from the bottom only and is stronger
- **Film page tint:** the page background under the hero is tinted from the film, `linear-gradient(180deg, <tint> 0, #0B0B0C 900px)`.
- **Where the tint comes from:** a dark, low-saturation version of the backdrop's dominant colour. Work it out once on the server when artwork is fetched, and store it with the film (check whether artwork processing already extracts colours). Fall back to `#141416`.
- **Text on the tint:** never put text straight on the raw tint. It always sits on the darkened gradient. Test contrast on light backdrops (e.g. snow, sky).

## 5. Screen notes (beyond the components)
- **Home:**
  - Hero: the "Continue watching" label, the title, meta, progress, "1h 12m left", and Resume (primary) plus Details.
  - Rows: Continue watching (16:9 frames with progress), This week's theme (title plus the existing "A new theme every Monday" caption), Recently added. "See all {n}" stays plain text, with no arrow.
- **Film page:**
  - Back button, then the hero with the title, meta and ratings.
  - Then the progress line, "Resume part 2" (primary) and "Play from the start".
  - Then the edition chooser, Story, Cast (initials on a 56px circle when there's no photo) and an aside with a details list and the collection row.
- **Player:**
  - **Top bar:** back button ("Details"), the title, and the quality line under it.
  - **Bottom:** the scrubber (6px, white played, lighter buffered, 18px knob), then pause / back 10 / forward 10 / volume, the clock "1:12:04 of 2:44:00", then "Audio and subtitles" and full screen.
  - **The panel:** three columns (Quality, Audio, Subtitles) of 48px rows, with a tick and a `.14` fill on the current one.
  - **Buffering:** the frame outline with a white arc going round it (static under reduced motion), then "Loading at 720p".
  - **Step-down message:** at the top, "The connection is slow, so the picture dropped to 720p to keep playing." with a "Keep 1080p" button.
  - **Phone (landscape):** icon buttons only.
- **Library:** the title with "{n} films" beside it. Filter buttons on the left, the sort button on the right. An 8-column grid on desktop and 3 on phone.
- **Admin:**
  - **Rail:** 240px wide. The current item is `rgba(255,255,255,.14)` with a 3px white inset bar on the left.
  - **Groups:** a wide title with the count beside it in muted text. Rows show poster, title and a plain-language reason line. The action button is 48px, secondary, with its hint line under it where the copy table gives one. A "Show all {n}" footer.
  - File names are regular text (middle truncation stays).
  - **Phone:** sections become 44px tabs that scroll sideways, and each row's action is full width under its text.
  - **Every other Admin section** (including Subtitles, Library, Christmas films, Playback, Settings, end credits and journeys) uses these same group, row, button and tag styles.
  - The sections in the rail are tabs and get no back button. A page opened *from* a section, such as one of the Library lists, does get one, labelled with that section.
  - **Playback charts:** white for Original, then `rgba(255,255,255,.7 / .45 / .25)` for lower qualities, and `--cf-problem` dots for stalls.
- **Screens not drawn** (Collections, Person, Search, Edit editions, Fix match, Christmas films, States): apply the tokens and components above. Nothing else about them changes.

## 6. Docs to update in the same work
- **`docs/design/handover/README.md`:** it's the spec. Rewrite §2 (visual language) for Ambient, add these screens under `screens/ambient/`, and note that Projection Booth is retired.
- **`CLAUDE.md` invariants:**
  - Replace "**Amber is rare** (…)" with "**No accent colour.** White is the only emphasis (the primary button, progress, current nav). The films supply the colour. Never remove a focus outline without the `--cf-focus-ring` replacement."
  - Add: "**Sentence case, no middots, no monospace.**"
- **`AGENTS.md`:** make the same two rules review checks.

## Done when
- No amber, no uppercase labels, no monospace, no middot separators and no pill or outline buttons remain. Add a lint or test that fails on `text-transform: uppercase`, `--cf-amber`, `--cf-font-mono` or `' · '` in `frontend/src`.
- Every screen in `screens/` matches on desktop and phone.
- The back button sits in the same corner on every inner screen, with the right label and the fallback, and returns you with scroll and filters kept. Test the labels and the fallback.
- The Home hero and film page take the film's tint, with text contrast passing AA on light and dark backdrops.
- Focus is clearly visible on every control and poster, and a focused poster lifts.
- The old fonts are gone from `package.json` and Archivo's width axis works in Safari.

## Suggested PRs
1. **Tokens and fonts:** the new palette and Archivo, old tokens removed. The site turns black and white with the old layout.
2. **Copy and type sweep:** sentence case, no middots (`state/` helpers and their tests), no mono, plus the lint rule.
3. **Components:** buttons, ratings, cards, filter buttons and toasts.
4. **Header and back button:** the shared component, its history and fallback rules, and the stand-in wordmark replacing `LogoMark`.
5. **Home and film page:** the hero, the tint (server colour extraction, with a fallback) and the edition chooser.
6. **Player:** the top bar alignment, the panel, buffering and the step-down message.
7. **Library and Admin,** including the other Admin sections and the charts.
8. **Docs:** the handover README, CLAUDE.md and AGENTS.md.
