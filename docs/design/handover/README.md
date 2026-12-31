# CineFilm: UX handover (the Ambient look)

> **The look is Ambient** (2026-12-26), which replaced the first one, "Projection Booth". This document says how
> CineFilm looks and behaves now. The Ambient boards are in `screens/ambient/`, the task they came from is
> `docs/design/ambient/PROMPT.md`, and the decisions made while building it are in
> `docs/engineering/ambient-restyle-plan.md`.
>
> **Retired, kept for the record:** `screens/01` to `16`, `design/`, `reference-markup/` and `logo/`. They still show
> layout and behaviour for screens Ambient has no board for; never take a colour, font, shape or separator from them.
> `edit-editions/`, `../admin-redesign/`, `../christmas-films/`, `../library-collections/` and `../search/` were written
> for the old look too: their behaviour and copy stand, but their pictures, and any colour, font, shape, separator or
> capitals their text asks for, are retired. §2 wins.

CineFilm is a private, Plex-style movie server for a few hundred self-ripped films. It's the companion to CineLight, which dims the Philips Hue lights when a film starts. There is one owner, plus viewer accounts the owner adds (`docs/engineering/second-user-plan.md`), no social features and no "content provider" feel: it should feel like **my own cinema**.

This bundle is the design handover for the **web front end** (React). It contains:

| Path | What it is |
|---|---|
| `README.md` | This spec: visual language, screens, behaviour rules and decisions |
| `screens/ambient/*.png` | The visual target: Home, film page, player, Library and Admin To do, on desktop and phone |
| `../ambient/reference/*.dc.html` | Those boards' source, for exact values |
| `screens/iphone-duo/*.png`, `../iphone-duo/reference/*.dc.html` | The same for iPhone Duo (§4b) |
| `frontend/src/styles/tokens.css` | The tokens in use: colours, type, radii, spacing and focus ring |
| `screens/01` to `16`, `design/`, `reference-markup/`, `logo/` | Retired (above) |
| `edit-editions/` | The Edit editions panel (Admin and Film detail): `README.md` is its full spec, with `screens/` and `reference/edit-editions.dc.html` (validation logic in `renderVals()`) |

> **About the `.dc.html` files.** They are design-tool comps written in a small templating format (`{{hole}}`, `<sc-for>`, `<sc-if>`, a `renderVals()` class). Use them to look up exact values and copy. Don't port the format: build idiomatic React components. Inline styles in the comps should become tokens and components. Poster and backdrop colour blocks are placeholders for TMDB images. Film data in the comps is sample data.

---

## 1. Targets

- **Primary:** Safari on a MacBook, at home and away (hotel or office Wi-Fi over VPN).
- **Must work:** iPhone Safari (responsive; browse and watch).
- **Later, don't block:** Apple TV (10-foot, remote-driven focus UI) and a native iPhone app. Keep a real focus model and keep data and UI logic separable so these can reuse it.

## 2. Visual language

- **Black and white, with no accent colour. The films supply the colour;** the chrome recedes.
- **White is the only emphasis:** the primary button (one per screen), progress fills, the current item in a menu or a
  row of filters. `--cf-problem` (`#F0876A`) marks problems and is the only colour in the chrome. A state is told by
  its words, never by a colour alone.
- **Type:** Archivo, one variable font. Titles and headings are wide (`font-stretch: 125%`, weight 700 to 800);
  everything else is regular width. Clocks and columns of numbers use `font-variant-numeric: tabular-nums`. No
  monospace, no serif, no italics.
- **Sentence case everywhere.** No capitals styling and no spaced-out labels: a label is 15px, 600, muted.
- **No middots or arrows as separators.** Facts in a line are separate items 18px apart (`<Meta>`). Where one string is
  needed, such as an accessible name or an `<option>`, they join with a comma.
- **Surfaces, not lines.** Cards and groups are a lighter fill (`--cf-surface`) with rounded corners and no visible
  border; rows in a group are told apart by space. In forced colours every field and group still shows an edge.
- **Buttons:** primary is solid white with dark text; secondary a quiet white fill; icon buttons are square. No
  outlines and no pills. Filter buttons turn white when on.
- **Over artwork,** text sits on a darkening gradient, never straight on the picture, and is at least 4.5:1 (3:1 for
  the large title) even over a pure white one. Tests work this out.
- **The film's tint:** the server takes a dark, quiet version of the backdrop's main colour, once per backdrop. The
  film page's ground runs from it down to `--cf-bg`; `#141416` when the film has none.
- **Wordmark:** "CineFilm" in wide Archivo 800 beside a rounded-rectangle outline.
- **Focus ring** (keyboard, and later the TV remote): `--cf-focus-ring`, 3px of ground then 3px of white. Posters and
  cards also scale 1.04 and gain a shadow. Never remove an outline without this replacement.
- Any nod to old cinema stays subtle: the frame in the wordmark, the weekly theme and the "house lights" copy. No
  film-strip graphics.
- **Fast and quiet:** no autoplaying trailers, no carousels that move on their own, no video backgrounds on browse
  pages.

`frontend/src/themeGuard.test.js` fails on capitals styling, monospace, the removed tokens and fonts, and middots used
as separators.

## 3. Screens

| Board (`screens/ambient/`) | Screen | Notes |
|---|---|---|
| `01-home.png`, `01p-home-phone.png` | Home | See "Home" below |
| `02-film-detail.png`, `02p-film-detail-phone.png` | Film page | See "Film page" below; editions in §6b |
| `03-player.png`, `03p-player-phone.png` | Player, with its panel open | See §4 |
| `03b-player-buffering.png` | Player, buffering, with the step-down message | See §4 |
| `04-library.png`, `04p-library-phone.png` | Library | See "Library" below |
| `05-admin-todo.png`, `05p-admin-todo-phone.png` | Admin, To do | See "Admin" below |

**With no Ambient board** (the retired picture still shows the layout):

- **Person** (`04`): reached from any cast or director name. Shows only films **in my library**, with the role played
  ("as Neil McCauley"). It's not a full filmography.
- **Collection** (`05`): every film in release order, a missing one in its place as a dashed "Not in your library"
  tile; see §6b.
- **Player:** the scrub preview (`09`) and the end of the film (`11`), both in §4.
- **States** (`13`): see §5.

**The back button.** Every screen inside a main section has one, always in the top-left corner: a film, a person, a
collection, search results, the player and the pages under an Admin section. Under 1200px it takes the wordmark's place.
Home, Library, Collections and the Admin sections don't have one.
- Its label says where it goes: "Home", "Library", "Collections", "Search", an Admin section, a person's short name or
  a collection; "Back" from another film or when the name is long; "Details" in the player.
- With no history it reads "Library" and goes there. Two kinds of page always go to the same place: one under an
  Admin section to that section, the player to its film.
- Going back restores the filters and the scroll position.

**Home**
- Hero: the most recent in-progress film over its full-width backdrop, with the header lying on it: the label
  "Continue watching", the title, its facts, the progress, then Resume and Details. On the closed screen (see
  "Responsive") the backdrop is a strip and the words are under it.
- Rows: "Continue watching", a weekly theme with its caption, "Recently added" and "Not watched in years". Collections
  live in Library, not on Home (decision 16).
- The rows are static grids with a "See all" link, not carousels.
- From 441px to 760px the hero is 430px with a 46px title, "Continue watching" is 2 across and every poster row 4
  across. From 761px to 1199px it is 3 frames and 6 posters. From 441px to 1199px, in a window 620px tall or less,
  the hero is lower, with the words still on the picture. With a one-line title, the next row's heading is then on the
  first screen from about 370px tall.

**Film page**
- The backdrop fills the window's width with the header on it, then the title, facts and ratings. The page below takes
  the film's tint. No poster. At Medium it is two columns instead, and on the closed screen the backdrop is a strip
  under the header (see "Responsive").
- Progress bar with time left, then the primary button "Resume from 1:04:31" ("Play" with no progress) and the
  secondary "Play from the start". A "Mark as watched" icon button, then the "Dim the lights" switch (CineLight).
- An edition chooser when there's more than one edition (§6b).
- Quality, Audio (only with more than one track) and Subtitles pickers, with "Fix…" under Subtitles for the owner.
- Story, then the cast with their characters (initials when there's no photograph), each linking to their Person page.
- Beside the page from 1200px, below it under that: a list of director, runtime, genre, audio and subtitles,
  then the films of its collection that I own, this one included.
- The file line ("Original file", "1080p HEVC", "5.1", "added March 2024") and, for the owner, "Edit editions…" and
  "Fix match…" side by side (they wrap when there is no room).

**Library**
- Poster grid: eight across from 1200px, six from 761px, four from 441px and three on a phone. "24 films" sits beside the title; the
  order is on the sort button. A person's films and a collection use the same grid. Collection cards are two across
  from 441px and four from 761px; on a phone and from 1200px as many as fit.
- Search matches title, actor and director, live as you type.
- Sort: one button on the right (Title, Year, Recently added, Last watched, IMDb rating, Rotten Tomatoes). Title sort ignores a leading "The".
- Filter buttons: Show (All / In progress / Unwatched / Watched), then Genre and Decade.
- Two tabs beside the heading, each its own URL: **Films** (`/library`) and **Collections** (`/library/collections`),
  with counts. A "Group collections" switch (off by default) folds each collection into one tile in the Films grid.
  See `docs/design/library-collections/` for the target screens and rules.
- Watched films get a check badge.
- No-results state: "Nothing on the shelf", with a "Clear search and filters" button.
- Shortcut hints sit along the bottom.

**Admin** (only I see it). A rail of sections from 1200px, tabs under that (one line that scrolls sideways on a phone): To do, Subtitles,
Library, Christmas films, Playback, People and Settings. What each holds is in `docs/design/admin-redesign/README.md`,
`docs/design/christmas-films/README.md` and `docs/engineering/second-user-plan.md`.
- **People** also has, on each viewer, **Activity** (after "Sign-ins"): the 50 editions they last played or marked
  watched, with how far and when. "Other refused tries" has **Clear…** beside its title, which asks first and never
  touches a viewer's own sign-ins.
- **Every section is built from the same groups and rows:** a wide title with its count, a plain sentence saying why
  the group is there where it needs one, then rows of poster, title, a plain-language reason and the actions, with a
  hint under an action that needs one. On phone the actions go full width below the text.
- **Playback** (owner, 2026-11-10; `docs/engineering/playback-health-plan.md`): what is playing now, the chart, the log,
  Conversion, Train journeys and "Remembered networks", each network this browser has an answer for (decision 18) with **Forget**. In the chart,
  quality is a shade of white, brightest for Original, and stalls are dots in the problem colour; the legend and the
  selected film's words say the same.
- **Fix match:** search TMDB, then radio-pick from results showing poster, year, director, cast and **runtime**. The runtime is often what tells same-titled films apart, e.g. The Wicker Man 1973 vs 2006. It opens for any film, from Admin and from the film page. The current match reads "Matched to this now" and cannot be picked. A result the library already has reads "Already in your library"; picking it shows "You already have this film. The two become one film with separate editions, and watch progress is kept." and the button reads "Join the films". After a change the film page says "Match changed"; after a join it shows the surviving film.

### Responsive

- **Four tiers** by window width: Compact (440px and under, "phone" here), Medium (441 to 760), Wide (761 to 1199)
  and Desktop (1200 and over). `frontend/src/state/tiers.js` names them and their queries.
- **Desktop:** content `max-width: 1320px`, 40px side padding. Gutters are 24px at Wide and 20px at Medium.
- **Header:** 80px tall; 64px at Medium and on a phone, and on a phone held sideways; 56px on the closed screen. The
  player's top bar is the same height, so that the back button does not move.
- **Sides:** whatever touches a side keeps the gutter, or 8px past a camera or other cut-out there if that is more;
  the header also keeps below one at the top.
- **Touch screens:** text fields are 16px or more at every width, so that iOS does not zoom the page.
- **Phone (≤ 440px):**
  - 16px gutters
  - the hero's words sit at the bottom of the picture (except on the closed screen)
  - rows become horizontal scrollers with scroll-snap (the weekly theme is a grid of three columns instead)
  - the header nav becomes a bottom tab bar: Home, Library and Search, which opens a full-screen sheet. Admin has none
  - the film page's settings become one group of rows
- **The closed screen** (the iPhone Duo's outer one: any window from 376px to 440px wide and up to 620px tall; boards
  `screens/iphone-duo/01` and `02`. A phone 375px wide or narrower keeps the phone layout at any height): the header
  lies above the page, not on the picture. The picture is a rounded 16:8 strip under it, and the words are under the
  strip.
  - Home: "Continue watching", the title (30px), the progress bar with the time left under it, then Resume and Details
    as two equal 48px buttons. The Continue watching row (200px cards) starts on the first screen.
  - Film page: the title (28px, wrapping), facts and ratings, progress, then "Resume" (or "Play") and "From the start"
    side by side. Only here are the words that short; the buttons are still named in full. Then "Mark as watched" and
    "Dim the lights", two edition tiles side by side, the pickers, Story, and the cast in two columns.
- **Film page at Medium** (in a window over 620px tall): two equal columns, 24px apart, on the film's tint, which the
  header lies on too. Left: the backdrop as a rounded 5:3 picture, the title (28px) under it, facts, ratings, progress,
  the buttons one over the other, "Mark as watched" and "Dim the lights". Right, its top level with the picture: the
  edition chooser and everything read after it. Reading and Tab order are the same as in one column. A short window
  (a phone on its side) keeps the words on the picture and one column.

### Images and data (remote use matters)

- All posters and backdrops are `loading="lazy"`, sized to need. Suggested TMDB sizes: posters `w342`; backdrops `w1280` desktop or `w780` phone.
- Artwork the server stores (imported from Plex) is served at the widths each screen asks for (342, 500, 780, 1280), resized on first request and never upscaled.
- Reserve the aspect ratio (2:3 posters, 16:9 stills) so nothing shifts while loading.
- Skeletons are **static** (no shimmer).

## 4. Player

Custom controls over HTML5 `<video>`.

Folded like a laptop, an iPhone Duo shows its own controls instead: §4b says what differs.

**Layout**
- Top-left: the back button ("Details"), the title and year, and the quality line under them.
- Bottom, scrubber row: the scrubber, which shows the buffered range.
- Bottom, button row: play/pause, −10 s, +10 s, volume, the clock ("1:12:04 of 2:44:00"), then on the right "Audio and
  subtitles" and Fullscreen. Under 1200px the buttons are icons only.

**Scrubber preview** (retired picture `09`). The time is built; the frame is not yet (§8).
- On hover or drag, a 256px-wide 16:9 frame preview appears above the pointer, with the time underneath. A thin marker on the track shows the hover point.
- Previews come from a **sprite sheet generated at scan time**, one frame every 10 s.
- If a film has no sprite yet, show just the time.

**Keyboard** (scoped to the player only, never global):

| Key | Action |
|---|---|
| Space | Play/pause |
| ← / → | −10 s / +10 s |
| ↑ / ↓ | Volume |
| F | Fullscreen |
| C | Cycle captions: Off → English (full) → English → English (forced), those the film has |
| A | Open the panel, at the audio track in use |
| Q | Open the panel, at the quality in use |
| Esc | Close the panel, then the network question if it is showing (decision 18), then exit fullscreen |

**Auto-hide.** Controls hide after **3 s** without mouse or keyboard input while playing. Any movement or key brings them back. They never hide while paused or while the panel is open. When hidden, only a thin progress bar remains at the bottom.

**The quality line,** under the title.
- "Quality Auto (1080p)", then "Remote" and "Slow" as separate items when they apply.
- It is the **only** "you're remote" cue (decision 7). The network question of decision 18 is a question, asked
  once per network, and not a cue.

**The panel.** One panel with three columns, Quality, Audio and Subtitles, opened by "Audio and subtitles", A or Q. The
current choice in each has a tick and a lighter fill.

**Quality**
- Options: Auto (default), Original, 1080p, 720p, 480p. Below them, 360p and 352p for the worst links: every film
  above about 361 lines lists both; a film of about 241 to 353 lines ends at a 240p floor instead (owner,
  2026-11-12; `docs/engineering/train-link-plan.md`). A film lists only the qualities below its own height.
- Each row shows its bitrate. Auto shows what it's currently using ("now Original").
- **Worker offline:** Auto and any lower quality that **isn't pre-made** are disabled. A footer reads "Lower qualities unavailable right now — the transcode worker is offline. Pre-made versions still play."
- Pre-made versions are marked "pre-made" beside the bitrate (§6b).

**Audio and subtitles**
- **Audio:** each track with its codec or source, e.g. English 5.1 (DTS), English Stereo (AAC), Commentary.
- **Subtitles:** Off (note: "forced if needed"), English (full), English, English (forced): those the film has.
- The choice is remembered per film (decision 2).
- If Safari can't decode a track, e.g. TrueHD, the server transcodes the audio only; the video can still direct-play.

**Buffering:** the wordmark's frame with a white arc going round it (still under reduced motion), then "Loading at 720p",
naming the quality now playing. Controls stay hidden unless the user interacts.
While a film is starting or resuming (before its first frame plays) it reads "Preparing"; "Loading" is only for a stall
after playback has begun (owner, 2026-11-10). A lost connection reads "Reconnecting…". The clock shows the resume point
from the moment the player opens, never 0:00.

When resuming, the frame at the resume point is shown behind the startup indicator until the film plays.

**Auto step-down:** a message at the top centre reads "The connection is slow, so the picture dropped to 720p to keep
playing.", with a button that keeps the quality it left ("Keep 1080p"). The button does what choosing that quality in the
panel does, and is remembered for the film. The message shows for 8 s (starting again
once focus has left it, or a pointer moving or pressing on it has left or been still for 3 s), never takes focus and plays no sound. It goes at once when another change, a choice in the
panel or Admin's stop arrives, and gives way to the panel, the slow-connection card and the network question. The button
is left out when that quality isn't available. On a phone held upright a toast sits just under the top bar.

**End of film**
- Appears when playback reaches the credits marker, or **97%** of runtime if there's no marker (owner, 2026-11-12:
  92% interrupted climaxes). Watched still follows decision 1.
- Shows "The end", the title, the year and the director.
- Primary: **Mark as watched**, focused by default.
- Secondary: **Back to library**.
- Text link: "Keep watching the credits". Esc does the same.
- After "Keep watching the credits", when the film ends the picture fades out (about 1 s) and the film's page opens; Esc goes at once, reduced motion skips the fade (owner, 2026-12-10).
- No "Up next".

## 4b. iPhone Duo

Apple's folding iPhone, in the six ways it is held. The boards are in `screens/iphone-duo/`, exact values are in
`docs/design/iphone-duo/reference/`, and `docs/engineering/iphone-duo-plan.md` says why each thing is as it is. Where a
board and this section differ, this section wins. Sizes are the page's, with Safari's bars showing.

| Pose | Size | Layout | Board |
|---|---|---|---|
| Closed, upright | 382 × 580 | The closed screen (§3, Responsive) | `01`, `02` |
| Closed, on its side | 594 × 368 | Medium, short | |
| Open, upright | 669 × 867 | Medium | `03` |
| Open, on its side | 951 × 585 | Wide, short | `06` |
| Folded like a book | 669 × 867 | Medium, in two halves | `04` |
| Folded like a laptop | 951 × 585 | The player in two halves; every other page as when open, but with the sign-in card in the lower half | `05` |

Folding, opening and turning the phone never reload anything: the film plays on, and scroll position, an open dialog,
what was typed and focus are kept. If the browser does not report a fold, the page is laid out as when open.

**Folded like a book.** Nothing to read or press is across the fold or within 16px of it.
- **Film page:** the two columns snap to the halves, so only the gap moves.
- **Home, Library and collections:** posters 2 and 2; Continue watching and the collections 1 and 1. The hero's words,
  the headings and the counts stay in the left half, and the hero's and pages' titles are smaller so that long words
  stay whole.
- **Admin:** the sections are a rail in the left half, with the content in the right.
- **Header:** the wordmark or back button and the nav end before the fold; the buttons come after it. A search button,
  which "/" presses too, opens the search sheet in place of the field.
- **Dialogs, sheets, toasts and the sign-in card** take the right half, in their phone layout. The dimmed backdrop still
  covers the window. A card's menu opens in its card's half.
- The player is the exception: it keeps its usual layout, across the fold, and so do its messages and the sign-in card
  over it.

**Folded like a laptop, the player.** The film fills the top half, on black, with nothing over it. The controls are in
the lower half and never hide:
- the back button, the title and the quality line, with the clock on the right and "Unmute" while the film is muted;
- the scrubber, then −10 s, play/pause and +10 s;
- quality, audio and subtitles as rows of buttons, the current one pressed. There is no panel: folding closes it and
  moves focus to the matching row, and A and Q move focus to a row.

"Preparing", "Loading" and "Reconnecting…" are words beside the title. The step-down message, the toasts and every
card lie in the lower half, the sign-in card included. Volume and Fullscreen are not shown. The page's own fullscreen is
not entered in this pose, and folding leaves it; Safari's own video player still opens with F or a double tap on the
film. Esc has no panel to close; the rest of its order is unchanged.

## 5. States

| State | Copy and behaviour |
|---|---|
| Loading | Static skeleton blocks at the real layout's sizes; no shimmer |
| Empty library (first run) | "The house lights are up", then "Nothing in the library yet. Bring your films, posters and watch history across from Plex, or point CineFilm at a folder." Buttons: **Import from Plex** (primary) / Scan a folder |
| No search results | In Library: "Nothing on the shelf", then "No films match "…" with these filters…", with a **Clear search and filters** button |
| Film has no subtitles | The Subtitles field reads "None for this film" (quiet, no arrow, inert). The player's Subtitles column reads the same, and C does nothing. Link: "Find subtitles in Admin" |
| Transcode worker offline | See "Quality" above |
| Remote on a slow connection | The quality line reads "Quality Auto (480p)", "Remote", "Slow", plus a one-off card per session (decision 11): "You're on a slow connection", then "Playing at 480p to avoid stalls. Auto will step up if things improve." Buttons: OK / Choose quality |
| A network CineFilm hasn't seen, away from home | A one-off card in the player, in the slow-connection card's place (decision 18): "Where are you watching?", then "CineFilm hasn't seen this network before: Virgin Media Limited. It will remember your answer on this device." Buttons: On a train / Hotel or away / Not now. When the network can't be named: "CineFilm can't tell which network this is, so it will ask again next time." |
| Session expired while away | Sign-in card: "You've been signed out while you were away. Sign in again and you'll be back where you were." Name field (optional: blank is the owner), Password field and **Sign in**. After sign-in, return to the exact route and playback position; a sign-in by someone else starts at Home instead. A viewer, who has no Admin, has **Sign out** in the header where the owner has the settings icon |
| First visit, nobody signed in | The same card, titled "Sign in": "Sign in to start watching." For a page load that has never known a signed-in person |

## 6. Decisions (agreed with Chris, 8 Nov 2026)

1. **Watched:** a film is marked watched automatically when playback reaches the **end-credits marker**, or **92%** of runtime if there's no marker. **Resume rewinds 10 s** from the saved position; the button label still shows the saved position.
2. **Quality and subtitles:** both the detail page and the player have them. The last choice is **remembered per film**, and the detail page pre-selects it.
3. **Auto step-up:** after a step-down, Auto may step back **up one level at a time** after about **60 s** of healthy throughput. A step down shows the message in §4; a step up shows a quiet toast, e.g. "Back to 1080p". (Since `docs/engineering/train-link-plan.md`, owner 2026-11-12: Auto has a 352p floor, and once seven minutes of film are buffered it holds 360p and does not step down to 352p until fewer than four are left. The step-up toast is unchanged.)
4. **Weekly Home row:** one theme (a decade, genre or director drawn from the library) is chosen **each Monday**. It never changes while the page is open. Two weeks a year the theme is a holiday instead: horror in Halloween week (the Monday on or before 24 Oct, to Sunday) and Christmas films in Christmas week (the Monday on or before 18 Dec), falling back to the usual theme when fewer than 5 films match.
5. **Search:** **live as you type** across title, actor and director. The header dropdown is undebounced and client-side (no request per keystroke); the Library page keeps its debounced server search. The header dropdown's design and rules are in `docs/design/search/`. Names everywhere link to a **Person page** listing only owned films.
6. **Forced subtitles:** when Subtitles is **Off** and the film has an English (forced) track, the forced track plays automatically. Choosing full English replaces it. The UI shows "Off, forced when needed".
7. **Remote cue:** only the quality line under the player's title. Nothing on browse pages. (The network question of
   decision 18 is in the player only, and is a question, not a cue.)
8. **CineLight:** a **"Dim the lights"** switch next to Play on Film detail, **on by default**. Turning it off skips the Hue dimming for that playback only. CineFilm needs to tell CineLight about the skip, e.g. a flag on the play event. There's no CineLight indicator in the player.
9. **Admin access:** through the settings icon in the header (the owner only; a viewer has "Sign out" there).
10. **iPhone fullscreen:** custom controls inline. **Fullscreen hands off to Safari's native player**, which gives AirPlay, picture-in-picture and lock-screen controls. The custom quality menu isn't available while in native fullscreen, which is accepted.
11. **Slow-connection message:** the card in §5 shows **once per session**; after that, only the quality line. It
    waits its turn behind the network question (decision 18) and does not count as shown while it waits.

## 6b. Additions agreed afterwards (from comparing with Plex, Jellyfin and Netflix)

12. **Editions.** One film can have several files. Examples: The Final Cut, Director's Cut, Theatrical Cut.
    - **Data model:** `Film` 1—n `Edition` 1—n `MediaFile`. Each edition has a name, a year, a runtime, and a note ("No voice-over").
    - **Film detail:** an edition chooser that only appears when there's more than one. Large buttons, two across at most, each with its length and where I am in it; "Default" marks the one that plays unless another is chosen. The Play button names the edition ("Play The Final Cut") and the runtime in the details list follows the choice.
    - **Remembered:** the default edition, and the last one played, per film.
    - **Kept per edition:** resume position and watched status. Library and Home still show one poster per film.
    - **Admin:** scanning flags several files matching one TMDB id; the owner sorts them out from To do ("Sort out editions…").
13. **Audio track choice.** Via the player's panel (§4) and an Audio picker on Film detail. Every audio stream needs its language, channels, codec and title (e.g. "Commentary — Michael Mann").
14. **Scrubber previews** (not built yet). A sprite sheet and an index (WebVTT thumbnails or JSON) are made at scan time, with a frame every 10 s at about 256px wide. They're lazy-loaded when the player opens.
15. **Pre-made versions (travel copies)** (not built yet, beyond the words in the quality lists).
    - 720p and 480p copies are encoded ahead of time and stored beside the original.
    - **Played directly:** they need no transcode worker, so they still play when it's offline.
    - **Auto:** prefers a pre-made version whenever one matches the target quality.
    - **Automatic queue:** films in Continue watching are prepared automatically (the switch is on by default). The admin can also queue any film by hand.
    - **In the UI:** marked "pre-made" in both quality lists, and the Admin card shows status and storage used.
16. **Collections.**
    - **Source:** TMDB collections (e.g. Alien, Blade Runner).
    - **Two films make a collection** (owner, 2026-11-09). A TMDB collection counts only once at least two of
      its films are in the library. With one, that film looks like any other: no Collections tab card, no
      grouped tile, no link on Film detail. TMDB puts any film with a sequel in a collection, and a "collection" of
      one owned film plus a "Not in your library" tile is noise.
    - **Display name:** a trailing " Collection" is dropped from TMDB's name everywhere ("Harry Potter Collection"
      shows as "Harry Potter").
    - **Collection page:** every part in release order, missing ones in their place as dashed "Not in your library" tiles. (Hiding the missing tiles from Admin is not built yet.)
    - **Elsewhere:** the Collections tab in Library, the optional "Group collections" tiles in the Films grid, and a
      link to the film's collection on Film detail. Home has no Collections row and Library no Collection filter
      (owner, 2026-11-09; `docs/design/library-collections/`).
17. **Continue watching: one row, and a minimum watch time** (owner, 2026-11-10; plan in
    `docs/engineering/continue-watching-row-plan.md`).
    - **In progress:** the film's last played edition has a saved position at or above the minimum watch time (and
      above 0). Watched status doesn't matter: a rewatch is in progress, and the position is 0 once a film is watched.
    - **Minimum watch time:** set in Admin, 0–30 minutes, default 5. It applies at query time, so no progress is
      changed. A film below it keeps its resume position (Film detail still offers "Resume from …") but counts as
      unwatched, or as watched if it was watched before.
    - **Home:** the hero (newest in progress) and **at most 4** cards (3 from 761px to 1199px, so that the iPhone
      Duo's fold cuts none; two rows of 2 from 441px to 760px); films removed from Continue watching are left out. The
      caption is "{total} in progress" (the hero included). "See all" (to Library, In progress, Last watched) shows
      only when there are more films than the hero and the cards shown. Removing a card or marking it watched slides
      the next film in; Undo puts it back. Turning the phone slides no card in, and focus on a card that goes moves to
      the last one still shown.
    - **Library Show:** All / In progress / Unwatched / Watched, mutually exclusive. **In progress includes films
      removed from Continue watching** (the filter is about state, not the Home row), so its count can be higher than
      Home's. **Watched** is watched and not in progress; **Unwatched** is the rest.
    - **Library Sort:** adds **Last watched**; choosing In progress switches to it. In-progress posters show the
      progress bar, "{time} left" and the Continue watching menu.
    - A "+N more" tile as a fifth card was considered and rejected.

18. **Where a film is watched: the network question** (owner, 2026-11-10; `docs/engineering/playback-health-plan.md`).
    - **Why:** every viewing is recorded with where it happened (Home, Train, Away), so playback can later be
      tuned for the place and not only for the moment.
    - **Home is recognised silently** (the server answers within 20 ms). Nothing is asked and nothing is looked up.
    - **Away from home** the player looks up the name of the network's operator. A network this browser already
      has an answer for is recognised silently.
    - **A network it hasn't seen** gets one quiet card in the player, in the slow-connection card's place and
      style: "Where are you watching?", then "CineFilm hasn't seen this network before: Virgin Media Limited. It
      will remember your answer on this device." Buttons: **On a train** / **Hotel or away** / **Not now**. (Until
      2026-11-12 it asked "Are you on a train?" with Yes / No, which read oddly in a hotel; the stored answers,
      `train` and `away`, did not change.) None of the three
      is the primary button: neither answer is the one CineFilm wants. A stored answer is confirmed by a toast,
      "Remembered for Virgin Media Limited".
    - **When the network can't be named** (the lookup failed, or it went out through a relay) the text is
      "CineFilm can't tell which network this is, so it will ask again next time." and nothing is stored.
    - **It never interrupts.** The film starts behind it. It does not take focus, so Space still pauses. Esc and
      **Not now** close it for this viewing and remember nothing. Closing it, by any of the four ways, returns
      the keyboard to the player.
    - **One card at a time.** It shows before the slow-connection card when both are due, hides while a menu is
      open, and never shows over the end card or the "can't be played" card. On a narrow upright screen the
      startup indicator moves into the upper half while a card shows, so the two never overlap.
    - **Remembered per browser,** not on the server, and for one person: when somebody else signs in on that browser
      the answers are cleared. Admin lists the remembered networks under Playback, each with **Forget**.
    - **No location** is asked for or stored: a laptop has no GPS, and the lookup's own guess at the place was
      40 miles out.

## 7. Accessibility

- Use real elements: `<button>`, `<a href>`, `<input>` with a `<label>`, `<select>`. Icon-only buttons get an `aria-label` (Back, Settings, Mark as watched, Fullscreen…).
- Filter buttons (Show) are button groups with `aria-pressed`; Genre, Decade and Sort are native selects drawn as buttons. Player menus use `role="menu"` with `menuitemradio` and `aria-checked`.
- The scrubber is `role="slider"`, with `aria-valuetext` in words ("1 hour 4 minutes 31 seconds").
- Status messages (toast, buffering, the quality line) are `role="status"` (polite). The step-down message and the
  network question (decision 18) take no focus, so they are spoken through a polite live region the player keeps
  mounted; the question's card is a group named by the question and described by its text.
- Text contrast is at least 4.5:1, over artwork too. `--cf-text-muted` on `--cf-bg` passes, so don't go dimmer for body
  text.
- Touch targets are at least 44px.

## 8. Not yet designed / left to implementation

- Person, Collection, Search, the dialogs and the states have no Ambient board: they follow §2 and the shared
  components.
- A proper logo: the wordmark is a stand-in.
- Agreed but not built: scrub preview frames (decision 14), pre-made versions (15) and hiding missing collection
  tiles (16).
- Apple TV: build the focus model now (§2 ring and scale) so it can carry over.
