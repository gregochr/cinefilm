# Fix match for any film: plan

Status: in build, 2026-12-31. One PR, 1,500 changed lines or fewer.

## Why

The owner found a film matched to its remake. Fix match only opens from Admin's To do and Christmas films, both for
films with no match, so there is no way to correct a wrong one. `POST /api/admin/films/{id}/match` already takes any
film, but was only used on unmatched ones, so parts of a rematch were never cleaned up.

## Decisions

1. **Entry point:** a "Fix match…" button beside "Edit editions…" on the film page, for every film, only for the owner
   (`useIsOwner`; the routes are already owner-only). No second place in Admin.
2. **The match the film has now** is marked "Matched to this now" in the results, cannot be picked, and is never
   suggested. It is left out before the suggestion rules run, so "the only result as long as the file" can point at the
   right film. It is the film's TMDB id only when its status is `MATCHED`.
3. **Joining is said before it happens.** A result another film already holds is marked "Already in your library". When
   it is picked, the dialog's footer says "You already have this film. The two become one film with separate editions,
   and watch progress is kept." and the button reads "Join the films". This applies wherever the dialog opens.
4. **Afterwards** the film page reads itself again and says "Match changed". After a join its film no longer exists, so
   the page is replaced by the surviving film's. A match that lands after the person left the page moves them nowhere.

## What a rematch does to what the old match left

| Data | Today | Change |
|---|---|---|
| Title, artwork, genres, cast, collection, languages, keywords, tint | Replaced, or cleared and fetched again | None |
| Film year, story | Old value kept when TMDB has none for the new film | Cleared first when the TMDB id changes |
| Edition year (shown by the player and the edition list) | Kept from the old match | An edition that had its film's year follows it to the new one; a join does the same with the survivor's |
| IMDb id, ratings, OpenSubtitles results and downloads | Replaced when the new film has an IMDb id; **all kept when it has none** | Also cleared when the TMDB id changes and the new film has no IMDb id |
| Ratings | Cleared, fetched at 05:30 next morning | `RatingsRefresher` also starts on `FilmMatchFixed` |
| The owner's "no subtitles exist" (`FullNeedChoice.NONE_EXIST`) | Kept | Cleared when the TMDB id changes: it was about searches for the other film. `NEEDED` and `NOT_NEEDED` stay: they are about the file |
| Downloaded subtitles after a join | Kept but never played, as they carry the other IMDb id | Deleted when the joined film's IMDb id differs from the survivor's, as a rematch does |
| Subtitle files on disk and embedded tracks, watch progress, remembered choices, credits markers | Belong to the file or edition: kept | None (tests added) |
| Christmas choice | Stored by TMDB id: the old film's stays with the old id | None |
| Playback log | Keeps the title at the time of the viewing | None, it is a record |

"The TMDB id changes" means the film had one and the new one is different. A film matched for the first time keeps what
its file gave (year, description) where TMDB has nothing.

A later Plex import would still put files back under Plex's own match. That is not handled: Plex is on its way out.

## API

`MatchSearchDto` gains `currentTmdbId | null`; each result gains `inLibrary` (another film has this TMDB id).

## Build

- `FixMatch` (search, `suggest`, `settle`), `LibraryIngest` (a rematch step that owns the clearing), `FilmRepository`
  (one query for the ids already held), `RatingsRefresher`.
- `FixMatchPanel`, `state/fixMatch.js`, `useFixMatch`, `FilmDetail`, the fixture server, `editeditions.css`.
- Docs: `foundation-plan.md` ("Fix match"), handover README (film page, Fix match), `changelog.d/`.

## Tests

Service unit tests with captured values and database tests for each changed row above, the join, and what must be kept.
Frontend: owner sees the button and a viewer does not, current match not pickable, join notice and button, rematch
re-reads the page, join moves to the survivor, a late answer after leaving does not navigate, focus returns.
