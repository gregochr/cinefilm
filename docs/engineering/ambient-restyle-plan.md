# Ambient restyle plan

> **Built.** The handover (`docs/design/handover/README.md`) is the spec again; this records the decisions and how the
> work was split. Several phases came out as more than one PR.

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
| D0 | The design bundle, this plan, and the brief's rules in `CLAUDE.md` and `AGENTS.md` | none |
| B1 | Backend: the film tint | D0 |
| T1 | Tokens, Archivo, the CSS sweep, `<Meta>` | D0 |
| W1 | Words: browse, film page, search | T1 |
| W2 | Words: Admin playback, health, journeys | T1 |
| W3 | Words: the rest of Admin, dialogs, the player; the middot guard | W1, W2 |
| C1 | Components: buttons, ratings, cards, filters, toasts | W1, W2 |
| H1 | Wordmark, header, icons | C1 |
| H2 | The player's exits, then history, labels and the back button | H1, W3 |
| H3 | Scroll | H2 |
| F1 | Home | H2, B1 |
| F2 | Film page | H2, B1 |
| P1 | Player: top bar, clock, scrubber, one panel | H2 |
| P2 | Player: buffering, the step-down message | P1 |
| L1 | Library, Collections, Person, Search | F1 |
| A1 | Admin shell, To do, Subtitles, Library | L1 |
| A2 | Admin Playback, charts and journeys | A1 |
| A3 | Admin Christmas films, Edit editions, Fix match, the subtitle dialogs | A1 |
| A4 | Admin People, Settings, End credits | A1 |
| A5 | A poster on every Admin row about a film (backend and frontend) | A4 |
| Z0 | What the screen phases left: pickers, the last lines and dashed boxes, older Admin rows, unused tokens | A2, A5 |
| Z1 | Docs: handover §2 to §5, the retired tokens and screens | all |

B1 runs beside everything. W1 and W2 are built together, W3 beside C1, and F2, P1 and H3 beside F1, only while their
diffs share no file; the later one to merge moves onto `main` first. A phase that comes out over the limit is split.

### B1: the film tint

- Migration `V49__film_tint.sql`: nullable `film.backdrop_tint VARCHAR(7)` and `film.backdrop_tint_path VARCHAR(255)`
  (the backdrop the tint was made from). Expand only.
- `BackdropTint` (pure): from an image, the dominant hue, made dark and quiet. Scale to at most 64 px wide; ignore
  near-black, near-white and grey pixels; weigh the rest by saturation in 24 hue bins; take the winning bin's mean hue.
  Output saturation at most 0.35 and lightness 0.14, as `#RRGGBB`. When under 5% of pixels have a colour, the answer
  is `#141416`. White at 66% on any output is at least 4.5:1: tested over the whole range of hues.
- `TintService`: films with a `backdrop_path` whose `backdrop_tint_path` is null or differs from it, paged by id through
  the whole list on each run, so that no film can block those after it. Stored artwork is read through `ArtworkStore`.
  A TMDB path must match `/[A-Za-z0-9]+\.(jpg|png)`; only then is `https://image.tmdb.org/t/p/w300{path}` fetched, with
  no token, no redirects, timeouts, a 2 MB cap and the resizer's pixel limits before decoding. The fetch is outside any
  transaction; the write happens only if the film's backdrop is still the one read.
- **Nothing is fetched for ever.** A 404 or 410, a path that fails the pattern, and an image that can't be decoded or
  is over the limits are settled: `#141416` is stored with the path. A timeout, 429 or 5xx is not settled and ends the
  run (as `LanguagesRefresher` does). A stored file that is missing is not settled either, but the run carries on: it
  may come back, and looking costs no request. Logs hold no more than the film id.
- It runs shortly after start-up and on `ScanFinished`, `PlexImportFinished` and `FilmMatchFixed`, with
  `LanguagesRefresher`'s running and pending pair: one run at a time, and a request during a run is not lost. Off in
  tests.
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

Every ` · `, `&middot;` and separator arrow ("Library →", "← Playback") in the phase's own files goes.
A helper that joined with " · " returns an array and its callers draw `<Meta>`; a missing part leaves no gap. Tests
change with it and assert the parts, not a loosened match. Middots in comments that quote copy are updated; in maths
they become "×". W3's guard fails on `&middot;` and on any `·` not between two letters, over tests too.

- **W1:** `state/titles.js`, `fileLine.js`, `searchIndex.js`, the Home, Library, Film, Person
  and Collection screens, `Poster`, `CollectionTile`, `ContinueMenu`, `SearchResults`.
- **W2:** `healthFormat`, `playbackLog`, `playingNowFormat`, `journeysFormat`, `adminSummaryFormat`,
  `transcodingFormat`, `SelectedSession`, `SelectedPart`, `RememberedNetworksPanel` and their screens.
- **W3:** `adminCopy`, `adminTodo`, `adminSubtitles`, `subtitleAdmin`, `editEditions`, `fixMatch`, `scanFormat`,
  `plexFormat`, `plexCreditsFormat`, `creditsAdmin`, `ratings`, `viewers`, `christmas`, `player/*` and theirs.

`ratings.js` words that `RatingsRow` uses belong to C1.

### C1: components

The brief's §3 for buttons, ratings tags, cards and groups, filter buttons, progress, toasts and panels, in the shared
CSS and components. No outline or pill buttons are left. `Segmented` becomes filter buttons (`aria-pressed` kept).
Focus uses the new ring; a focused poster lifts by 1.04 with the shadow. Where a screen shows two primary buttons, the
lesser one becomes secondary in that screen's own phase; a dialog counts as its own screen.

### H1: wordmark, header, icons

- `Wordmark`: "CineFilm" in wide Archivo 800 beside a rounded-rectangle outline (3px white). `LogoMark` goes
  everywhere, the sign-in card and "Nothing here" included. `favicon.svg` and the PNG icons are redrawn from it.
- The header: 80px tall, 1320px, 40px gutters, the segmented nav, icon buttons on `--cf-chip`. Solid `--cf-bg` except
  over a hero, where it is transparent and lies on the artwork, with a darkening gradient from the top behind it (the
  brief's `--cf-chip` alone gives white text about 2.4:1 on a white backdrop). A page says it has a hero;
  Home without one doesn't. H1 builds and tests this, but no page asks for it yet: F1 and F2 turn it on with their
  full-bleed heroes, so the header never lies over the old boxed ones.
- Phone: 16px gutters, wordmark, then the icons. Admin on phone uses this header.

### H2: the player's exits, history, labels and the back button

First, in the same PR, the player's exits, or the new button would reopen a film just finished. Every way from the
player to its film page ("Details", "Mark as watched", the end-of-film fade) uses one rule behind one latch that fires
once: when the entry before the player is that film's page, go back to it, otherwise replace the player's entry. A
second press while the last progress report is being sent does nothing. The latch is released when a leave does not
happen (the watched request fails, or Admin stops the playback during the fade) and by "Play again". Tested: a failed
"Mark as watched", then Details; a stop during the fade, then Details. "Back to library" keeps its push.

- `state/navHistory.js` (pure, no DOM): a list of entries `{ key, pathname, search, label }` and the current index.
  PUSH drops what is ahead and adds; REPLACE swaps the current one; POP moves to a known key, or starts afresh for an
  unknown one. `previous()` gives the nearest earlier entry that is not the player and not the same screen, and **how
  many steps back it is**; the button goes back exactly that many, so its label and destination agree. A screen is its
  pathname, except that the Library with a `q` (search results) and without one are two screens; `search=1` (the phone
  sheet) is ignored. Tested: Library, search sheet, Enter, then Back reads "Library".
- `state/backTarget.js` (pure): whether a path has a back button, and its label. Films, people, collections, search
  results, the player and Admin's sub-pages have one; Home, Library, Collections and the Admin rail sections don't.
  "Search results" is the Library with a search (`/library?q=`).
- Labels, by where you came from: "Home", "Library", "Collections", "Search" (the Library with a search), the Admin
  section's name, a person's short name, a collection's name; "Back" from another film or when a name is over 18
  characters. With no history the label is "Library" and the button opens `/library` in place of the current entry.
- Admin's sub-pages always name their section. They go back when `previous()` is that section, otherwise replace.
- `BackButton` replaces `.backlink`, `.admin__back` and the Christmas page's `.xmas-head__back`. On phone it takes the
  wordmark's place. Enter, Space, a double press (goes back once) and focus are tested.
- A different person signing in clears the history to the entry they are on.

### H3: scroll

- `history.scrollRestoration = 'manual'`. Positions are kept in `sessionStorage` per history key as `{ pathname, y }`
  and restored only when the pathname matches. An entry opened by address has the key `default`; a reloaded one keeps
  its own. On page load a position is restored only when the browser's navigation type is `reload` or `back_forward`;
  otherwise the page starts at the top and the `default` position is dropped.
- A position is saved while scrolling and before the next route renders, never after. A REPLACE that keeps the pathname
  copies it to the new key (the Library's filters replace the entry, which changes its key).
- A PUSH **or REPLACE** to another pathname starts at the top (the phone's search sheet opens films with a replace);
  one that keeps the pathname leaves the page alone. One exception: a new search from the sheet or header (the Library
  to search results, or one search to another) starts at the top; the Library's own filters, sort and search box don't.
- The top comes before the page's own effects, so `#scan` and `#plex-import` on Admin's Library then scroll to their
  card. When a saved position is being restored (Back, Forward or a reload) it wins and those two do not scroll; with
  none to restore, an address opened directly included, they do. Other hashes (`/admin/subtitles#forced` picks a
  tab) don't scroll.
- A POP restores as soon as the page is tall enough, and gives up after 2 s or when the viewer scrolls, taps or presses
  a key. Cleared when a different person signs in.
- Tested: Home scrolled, search sheet, film (at the top), back (where it was); Library scrolled, a filter changed, film,
  back; reload; an address typed in the same tab; `/admin/library#scan` opened directly scrolls to its card.

### F1: Home. F2: the film page

The brief's §4 and §5, boards 01, 01p, 02 and 02p. The hero is full-bleed, behind the header. F2 sets `--film-tint` on
the page from `film.tint`, accepted only as `#RRGGBB`, `#141416` otherwise. Contrast is worked out in a test for
white and muted text over the darkening gradient on a pure white backdrop, at the text's far edge; where the brief's
gradient falls short of 4.5:1 (3:1 for the title) it is strengthened, and the PR says so. The same test covers the back
button, nav, search field, wordmark and icons, on desktop and phone. Long titles wrap.
The edition chooser is a fieldset of `aria-pressed` buttons. The collection row comes from the existing collection
request and shows only owned films; the page does not wait for it, and a failure leaves the row out.

### P1, P2: the player

Boards 03, 03b, 03p; decisions 4 to 7. The top bar uses the header's container. The clock reads "1:12:04 of 2:44:00".
The buffering mark is the frame outline with a white arc going round it, still under reduced motion. P1 and P2 change
no streaming logic: `useStream` hands over the rung left and the rung joined, nothing else. If the focus is inside the
step-down message when it goes, it returns to the player, or its keys stop working. When the slow-connection card opens
on the same step down, the card shows and the message doesn't.

### L1, A1 to A4

The brief's §5 and boards 04, 04p, 05, 05p. Eight columns at 1320px, three on phone, with sensible steps between
(measured at 601, 768, 900 and 1180px). Admin rows, groups, buttons and tags are one set of classes for every section.
Chart colours as the brief, each line also told apart by its label or key.

### Z1: docs

The rest of the brief's §6, and the wording of handover decisions 6, 7 and 15. The old Projection Booth screens and tokens are marked retired, not deleted.

## How each phase is built and checked

Built in a cloud session by a Sonnet subagent, gates run there, on a pushed branch. The planner reads the diff, a fresh
Claude reviewer reads it cold, then the PR, CI and Codex as `CLAUDE.md` says. PRs are opened one at a time, each moved
onto the current `main` first, so that none needs a second Codex review only because another one merged.

A phase that changes a screen is looked at in a real browser before its PR, on the fixture data, at 390, 768, 1180 and
1440px, beside its board: focus ring, long titles, empty and error states. What was not looked at is said. Safari's
handling of Archivo's width axis can't be checked in a cloud session; the owner checks it once after T1.

### Rules for a builder

- Read `CLAUDE.md`, `AGENTS.md`, `test-standards.md`, this plan's decisions and your phase, the brief and your boards.
  Build only your phase. Where the plan and the code disagree, stop and report rather than guess.
- Go through "Self-check in every Sonnet brief" in `dev-and-testing.md` against your own diff before finishing.
- Never weaken, skip or delete a test to get a gate green. A changed assertion checks the new words just as exactly.
- 1,500 changed lines at most, tests included (`git diff --shortstat origin/main...HEAD`). If it goes over, stop at a
  natural seam and push the parts as separate branches.
- One changelog entry. Conventional commits. Push your own branch only: no PR, no tag, no push to `main`, no
  force-push of anyone else's branch.
- The last thing you push is a commit whose gates passed. Then report: the head commit, each gate's exit code, the
  changed line count, what you looked at in a browser, and what you could not check.

## Done when

The brief's "Done when" list holds, with the differences recorded above.
