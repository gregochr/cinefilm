# Ambient restyle plan

Restyle CineFilm in the Ambient look: black and white, no accent colour, wide Archivo titles, and one new behaviour, a
back button. The brief is `docs/design/ambient/PROMPT.md` (called "the brief" here), the boards are
`docs/design/handover/screens/ambient/*.png`, and exact values are in `docs/design/ambient/reference/*.dc.html` (read
them for values; never port the format). Where this plan and the brief differ, this plan wins, and says why.

## Decisions (planner)

1. **Structure, behaviour and copy stay** unless the brief's §3 to §5 or a board names a change. Every control on a
   screen today is still there afterwards, unless a decision below moves it.
2. **No part numbers.** The boards show "Resume part 2" and "Part 2: 1h 30m left". A split film plays as one film with
   one position, the API has no part position, and `FilmDtos.EditionDto` says it shows no part numbers. So: the button
   keeps today's words ("Resume Extended Edition from 2:25:00"), the progress line reads "1h 30m left", and an
   edition's facts read "2 parts, 3h 55m in all". The second button becomes "Play from the start".
3. **Home.** The hero label is "Continue watching" and its button "Resume" ("Play" with no progress). Row order:
   Continue watching, the weekly theme, Recently added, Not watched in years (kept). The theme's title and caption come
   from the API as they are. "See all {n}" appears only where the page knows the number; otherwise "See all".
4. **The player's quality line** under the title replaces the top-right indicator (brief §5) and stays the only remote
   cue (handover decision 7): "Quality Auto (1080p)", then "Remote" and "Slow" as separate items when they apply. No
   coloured dot. The spoken "Connection is limited" stays for screen readers.
5. **One player panel** holds Quality, Audio and Subtitles; the separate Quality button goes. A opens it with focus on
   the checked audio track, Q on the checked quality, the button as A does. Esc, the arrow keys, `menuitemradio`, the
   offline and stopped footers, subtitle timing and "Subtitles are wrong" all keep working.
6. **"Keep 1080p"** on the step-down message does exactly what choosing that quality in the panel does, including
   being remembered for the film. It names the rung left ("Keep Original" from Original). It shows only for an
   automatic step down, for 8 s (a message with a button needs longer than 4 s), and never takes focus. If another
   change, a menu choice or Admin's stop arrives first, the message goes. Stepping up keeps its toast.
7. **Buffering** reads "Loading at 720p" (the rung now playing, "Loading" when unknown). Starting keeps "Preparing",
   and a lost connection keeps "Reconnecting…". It still waits 400 ms before showing.
8. **Library.** Show becomes filter buttons with today's words (All, In progress, Unwatched, Watched), Genre and Decade
   sit beside them, and Sort is one button on the right. All stay native controls with labels. Search and Group
   collections stay. The count reads "{n} films" ("{n} films in {m} tiles" when grouped); the sort is on its button.
9. **Header.** Collections stays a Library tab and the header keeps its search field. On phone, Admin gets the shared
   header (wordmark) in place of its own "Home" link; it still has no tab bar.
10. **Film page** keeps Dim the lights, Mark as watched, the Quality, Audio and Subtitles pickers, "Fix…", the file
    line and "Edit editions…". The aside's details list holds what the page has: Director, Runtime, Genre, Audio,
    Subtitles. The poster goes (it isn't on the boards). The "Default" tag marks the edition that plays when nothing is
    chosen on the page.
11. **`--cf-ok` goes** with the amber: a state is told by its words. `--cf-problem` is the only colour in the chrome.
    Placeholder artwork keeps its muted blocks: they stand in for posters.
12. **Tint needs a server fetch.** TMDB backdrops are loaded by the browser, so the server has no pixels for them. The
    backend fetches the small `w300` copy from the fixed host `image.tmdb.org`, or reads the stored file, once per
    backdrop (B1).
13. **Middots leave the words, not the data.** State helpers return arrays of parts and the UI draws them with
    `<Meta>`. Where one string is needed (an accessible name, an `<option>`), parts join with a comma. A film's own
    title ("WALL·E") is data and stays.

## Phases

Each is one PR of 1,500 changed lines or fewer, aimed at 1,200, with its own changelog entry. "Files" is what decides
whether two may be built at once (`CLAUDE.md` step 7).

| Phase | What | Needs |
|---|---|---|
| D0 | This plan and the design bundle | none |
| B1 | Backend: the film tint | D0 |
| T1 | Tokens, Archivo, the CSS sweep, `<Meta>` | D0 |
| W1 | Words: browse, film page, search | T1 |
| W2 | Words: Admin playback, health, journeys | T1 |
| W3 | Words: the rest of Admin, dialogs, the player; the middot guard | W1, W2 merged |
| C1 | Components: buttons, ratings, cards, filters, toasts | T1 |
| H1 | Wordmark, header, icons | C1 |
| H2 | Back button, history, scroll | H1, W1 |
| F1 | Home | H2, B1 |
| F2 | Film page | H2, B1, W1 |
| P1 | Player: top bar, clock, scrubber, one panel | H2, W3 |
| P2 | Player: buffering, the step-down message | P1 |
| L1 | Library, Collections, Person, Search | F1 |
| A1 | Admin shell, To do, Subtitles, Library | L1 |
| A2 | Admin Playback and charts, Christmas, People, Settings, credits, journeys, dialogs | A1 |
| Z1 | Docs: handover §2 to §5, `CLAUDE.md`, `AGENTS.md` | all |

B1 runs beside everything. W1, W2 and C1 are built together, and F2 and P1 beside F1, provided their diffs share no
file; the later one to merge moves onto `main` first. A phase that comes out over the limit is split, not trimmed.

### B1: the film tint

- Migration `V49__film_tint.sql`: nullable `film.backdrop_tint VARCHAR(7)` and `film.backdrop_tint_path VARCHAR(255)`
  (the backdrop the tint was made from). Expand only.
- `BackdropTint` (pure): from an image, the dominant hue, made dark and quiet. Scale to at most 64 px wide; ignore
  near-black, near-white and grey pixels; weigh the rest by saturation in 24 hue bins; take the winning bin's mean hue.
  Output saturation at most 0.35 and lightness 0.14, as `#RRGGBB`. When under 5% of pixels have a colour, the answer
  is `#141416`. White at 66% on any output is at least 4.5:1: tested over the whole range of hues.
- `TintService`: films whose `backdrop_path` is set and differs from `backdrop_tint_path`, in small batches. Stored
  artwork is read through `ArtworkStore`. A TMDB path must match `/[A-Za-z0-9]+\.(jpg|png)`; only then is
  `https://image.tmdb.org/t/p/w300{path}` fetched, with no token, no redirects, timeouts, a 2 MB cap and the resizer's
  pixel limits before decoding. The fetch happens outside any transaction; the write happens only if the film's
  backdrop is still the one read. A failure leaves the film for the next run and logs no more than the film id. An
  image that arrives but cannot be decoded is stored as `#141416`, so it is not fetched for ever.
- A scheduler runs it after the scan and shortly after start-up, one run at a time, paced; off in tests.
- `FilmCard` (Home needs it for the hero) and `FilmDetail` gain `tint`: the stored colour only when it belongs to the
  current backdrop, else null. `LibraryCard` does not. `foundation-plan.md`, the HTTP contract tests, `SECURITY.md`
  (the new outbound host) and the frontend fixture change in the same PR.

### T1: tokens, fonts and the CSS sweep

- `tokens.css` as the brief's §1 table. `--cf-line-strong` and every token with a warm value become neutral.
  `--cf-radius-card` becomes 14px and `--cf-content-max` 1320px. `--cf-amber`, `--cf-on-amber`, `--cf-dust`, `--cf-ok`,
  `--cf-font-mono` and `--cf-radius-pill` are removed, along with every use.
- `@fontsource-variable/archivo` with both axes; the three old packages go. Check the family name the package declares
  (`Archivo Variable`) and that its `@font-face` has a `font-stretch` range reaching 125%; put that name first in the
  font tokens. Italics go.
- Every `text-transform: uppercase` and its letter-spacing goes; labels are 15px, 600, muted. Copy typed in capitals
  becomes sentence case. Timecodes get `font-variant-numeric: tabular-nums`.
- Hard-coded colours in `styles/` move to tokens or neutral values. `theme-color` and the manifest become `#0B0B0C`.
- `components/Meta.jsx`: a flex row (`.mrow`, 18px column gap) with one span per part, empty parts left out, and a
  space between spans so the text reads and tests as "2017 Denis Villeneuve 2h 44m".
- A guard test reads the files under `frontend/src` and fails on `text-transform: uppercase`, `--cf-amber`,
  `--cf-font-mono`, `--cf-radius-pill`, the old font names and `monospace`. It names the file and line.
- `LogoMark` and the buffering mark turn white here and are redrawn in H1 and P2.

### W1, W2, W3: words

Every ` · `, `&middot;` and separator arrow ("Library →", "← Playback", "See stream →") in the phase's own files goes.
A helper that joined with " · " returns an array and its callers draw `<Meta>`; a missing part leaves no gap. Tests
change with it and assert the parts, not a loosened match. Middots in comments that quote copy are updated; in maths
they become "×". W3 adds ` · ` and `&middot;` to the guard, over tests too.

- **W1:** `state/titles.js`, `fileLine.js`, `searchIndex.js`, `christmas.js` (`yearSuffix` only if unshared), the Home,
  Library, Film, Person and Collection screens, `Poster`, `CollectionTile`, `ContinueMenu`, `SearchResults`.
- **W2:** `healthFormat`, `playbackLog`, `playingNowFormat`, `journeysFormat`, `adminSummaryFormat`,
  `transcodingFormat`, `SelectedSession`, `SelectedPart`, `RememberedNetworksPanel` and their screens.
- **W3:** `adminCopy`, `adminTodo`, `adminSubtitles`, `subtitleAdmin`, `editEditions`, `fixMatch`, `scanFormat`,
  `plexFormat`, `plexCreditsFormat`, `creditsAdmin`, `ratings`, `viewers`, `christmas`, `player/*` and theirs.

`ratings.js` words that `RatingsRow` uses belong to C1.

### C1: components

The brief's §3 for buttons, ratings tags, cards and groups, filter buttons, progress, toasts and panels, in the shared
CSS and components. No outline or pill buttons are left. `Segmented` becomes filter buttons (`aria-pressed` kept).
Focus uses the new ring; a focused poster lifts by 1.04 with the shadow. Where a screen shows two primary buttons, the
lesser one becomes secondary; a dialog counts as its own screen.

### H1: wordmark, header, icons

- `Wordmark`: "CineFilm" in wide Archivo 800 beside a rounded-rectangle outline (3px white). `LogoMark` goes
  everywhere, the sign-in card and "Nothing here" included. `favicon.svg` and the PNG icons are redrawn from it.
- The header: 80px tall, 1320px, 40px gutters, the segmented nav, icon buttons on `--cf-chip`. Solid `--cf-bg` except
  over a hero, where it is transparent and lies on the artwork. A page says it has a hero; Home without one doesn't.
- Phone: 16px gutters, wordmark, then the icons. Admin on phone uses this header.

### H2: back button, history, scroll

- `state/navHistory.js` (pure, no DOM): a list of entries `{ key, pathname, search, label }` and the current index.
  PUSH drops what is ahead and adds; REPLACE swaps the current one; POP moves to a known key, or starts afresh for an
  unknown one. `previous()` skips entries that are the search sheet over the same page.
- `state/backTarget.js` (pure): whether a path has a back button, and its label. Home, Library, Collections and the
  Admin rail sections have none; films, people, collections, the player and Admin's sub-pages do. From Home "Home",
  the Library "Library", its tab "Collections", search results "Search", a person their short name, a collection its
  name; "Back" from another film or when a name is over 18 characters. With no history the label is "Library".
  Admin's sub-pages always name and open their section.
- `BackButton`: pressing it goes back one real history step when there is one (filters are in the URL), else opens
  `/library` in place of the current entry. It replaces `.backlink` and `.admin__back`. Enter, Space, a double press
  (goes back once) and focus are tested. On phone it takes the wordmark's place.
- **The player's "Details"** always ends on the film page and never leaves two film pages in a row: when the entry
  before the player is that film's page it goes back, otherwise it replaces the player's entry. The film page's own
  back button then still names Home or the Library. The player's other exits keep their behaviour.
- **Scroll:** `history.scrollRestoration = 'manual'`. The position is kept per history key in `sessionStorage`. A PUSH
  to another path starts at the top; one that changes only the query, and every REPLACE, leaves the page alone; a POP
  restores the position as soon as the page is tall enough, and gives up after 2 s or when the viewer scrolls, taps or
  presses a key.
- A different person signing in clears the history and the positions.

### F1: Home. F2: the film page

The brief's §4 and §5, boards 01, 01p, 02 and 02p. The hero is full-bleed, behind the header. F2 sets `--film-tint` on
the page from `film.tint`, accepted only as `#RRGGBB`, `#141416` otherwise. Contrast is worked out in a test for
white and muted text over the darkening gradient on a pure white backdrop, at the text's far edge; where the brief's
gradient falls short of 4.5:1 (3:1 for the title) it is strengthened, and the PR says so. Long titles wrap.
The edition chooser is a fieldset of `aria-pressed` buttons. The collection row comes from the existing collection
request and shows only owned films; the page does not wait for it, and a failure leaves the row out.

### P1, P2: the player

Boards 03, 03b, 03p; decisions 4 to 7. The top bar uses the header's container. The clock reads "1:12:04 of 2:44:00".
The buffering mark is the frame outline with a white arc going round it, still under reduced motion. P1 and P2 change
no streaming logic: `useStream` hands over the rung left and the rung joined, nothing else.

### L1, A1, A2

The brief's §5 and boards 04, 04p, 05, 05p. Eight columns at 1320px, three on phone, with sensible steps between
(measured at 601, 768, 900 and 1180px). Admin rows, groups, buttons and tags are one set of classes for every section.
Chart colours as the brief, each line also told apart by its label or key.

### Z1: docs

The brief's §6. The old Projection Booth screens and tokens are marked retired, not deleted.

## How each phase is built and checked

Built in a cloud session by a Sonnet subagent, gates run there, on a pushed branch. The planner reads the diff, a fresh
Claude reviewer reads it cold, then the PR, CI and Codex as `CLAUDE.md` says. PRs are opened one at a time, each moved
onto the current `main` first, so that none needs a second Codex review only because another one merged.

A phase that changes a screen is looked at in a real browser before its PR, on the fixture data, at 390, 768, 1180 and
1440px, beside its board: focus ring, long titles, empty and error states. What was not looked at is said. Safari's
handling of Archivo's width axis can't be checked in a cloud session; the owner checks it once after T1.

## Done when

The brief's "Done when" list holds, with the differences recorded above.
